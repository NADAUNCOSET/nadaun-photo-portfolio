"""Convert photo.nadaun.co assets to optimized WebP (sRGB, <=500KB) and upload immutably to R2.

Usage examples (run with python3 -B):
  # Local portfolio folder -> R2 prefix (dry-run by default; add --upload to push)
  python3 -B cloudflare/photo_webp_r2.py --src-dir /path/to/photos --r2-prefix photo/portfolio/Corporate/20261218_sample --upload

  # Single logo/graphic with alpha preservation (lossless WebP)
  python3 -B cloudflare/photo_webp_r2.py --file images/nadaun_logo.png --r2-key photo/nadaun_logo.webp --lossless --max-edge 4096 --upload --local-out images/nadaun_logo.webp
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

from PIL import Image, ImageCms, ImageOps

PUBLIC_BASE = "https://media.nadaun.co"
BUCKET = "nadaun-media"
DEFAULT_MAX_EDGE = 1000
DEFAULT_TARGET_BYTES = 200_000
HARD_MAX_BYTES = 500_000
CACHE_CONTROL = "public, max-age=31536000, immutable"
SUPPORTED_EXTS = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".webp"}
CANONICAL_PHOTO_CATEGORIES = (
    "Corporate",
    "Concert & Festival",
    "External Event",
    "Lookbook",
    "Editorial",
    "Collaboration",
    "Magazine",
    "Poster",
    "Portrait",
    "COMPANY PROFILE",
    "Business Profile",
    "Actor Profile",
    "Family",
    "Couple",
)
CANONICAL_PHOTO_CATEGORY_SET = frozenset(CANONICAL_PHOTO_CATEGORIES)


def validate_portfolio_r2_path(
    r2_path: str,
    *,
    expected_category: str = "",
    is_file_key: bool = False,
) -> str:
    """Validate that a photo/portfolio/... R2 prefix or key uses an official category folder.

    Returns the validated folder category (or '' for non-portfolio keys such as photo/nadaun_logo.webp).
    """
    clean = unicodedata.normalize("NFC", str(r2_path or "").strip().strip("/"))
    if not clean.startswith("photo/portfolio/"):
        return ""
    parts = [p for p in clean.split("/") if p]
    min_parts = 5 if is_file_key else 4
    if len(parts) < min_parts:
        expected_fmt = (
            "photo/portfolio/<카테고리>/<프로젝트>/<파일>.webp"
            if is_file_key
            else "photo/portfolio/<카테고리>/<프로젝트>"
        )
        raise ValueError(
            f"포트폴리오 R2 경로에 카테고리/프로젝트 폴더가 누락됨: {r2_path!r} (형식: {expected_fmt})"
        )
    folder_cat = parts[2]
    if folder_cat not in CANONICAL_PHOTO_CATEGORY_SET:
        allowed = ", ".join(CANONICAL_PHOTO_CATEGORIES)
        raise ValueError(
            f"포트폴리오 R2 폴더 카테고리({folder_cat!r})가 공식 카테고리 목록과 불일치합니다. 허용: {allowed}"
        )
    if expected_category:
        exp_norm = unicodedata.normalize("NFC", str(expected_category).strip())
        if exp_norm not in CANONICAL_PHOTO_CATEGORY_SET:
            allowed = ", ".join(CANONICAL_PHOTO_CATEGORIES)
            raise ValueError(
                f"지정 카테고리({exp_norm!r})가 공식 카테고리 목록에 없습니다. 허용: {allowed}"
            )
        if exp_norm != folder_cat:
            raise ValueError(
                f"카테고리·폴더 경로 불일치: 지정 카테고리({exp_norm}) ≠ R2 폴더({folder_cat}) [{r2_path}]"
            )
    return folder_cat


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def md5_bytes(data: bytes) -> str:
    return hashlib.md5(data).hexdigest()


def normalize_etag(raw: str) -> str:
    val = str(raw or "").strip()
    if val.lower().startswith("w/"):
        val = val[2:].strip()
    return val.strip('"').lower()


def extract_index_cover_keys(index_html: Path) -> list[dict]:
    """Extract portfolio cover R2 keys from index.html PROJECTS array."""
    text = index_html.read_text(encoding="utf-8", errors="replace")
    proj_match = re.search(r"const PROJECTS = \[[\s\S]*?\n\s*\];", text)
    block = proj_match.group(0) if proj_match else text
    entries = []
    seen = set()
    for line in block.splitlines():
        if "cover:" not in line:
            continue
        c_match = re.search(r"cover\s*:\s*(['\"])images/portfolio/([^'\"]+)\1", line)
        if not c_match:
            continue
        rel = c_match.group(2).split("?", 1)[0].split("#", 1)[0].strip()
        r2_key = f"photo/portfolio/{rel}"
        norm = unicodedata.normalize("NFC", r2_key).lower()
        if norm in seen:
            continue
        seen.add(norm)
        nm = re.search(r"name\s*:\s*(['\"])((?:\\.|(?!\1).)+)\1", line)
        im = re.search(r"\bid\s*:\s*(\d+)", line)
        entries.append(
            {
                "id": int(im.group(1)) if im else None,
                "name": nm.group(2) if nm else "unnamed",
                "rel": rel,
                "key": r2_key,
                "url": public_url_for_key(r2_key),
            }
        )
    return entries


def fetch_existing_cover_etags(
    index_html: Path,
    *,
    head_fn=None,
    max_workers: int = 16,
) -> dict[str, list[dict]]:
    """Fetch R2 ETags for existing portfolio covers listed in index.html."""
    entries = extract_index_cover_keys(index_html)
    if not entries:
        return {}

    def _default_head(url: str) -> str:
        req = Request(url, method="HEAD", headers={"User-Agent": "nadaun-photo-webp-r2/1.1"})
        try:
            with urlopen(req, timeout=15) as resp:
                if resp.status == 200:
                    return normalize_etag(resp.headers.get("ETag") or "")
        except Exception:
            return ""
        return ""

    probe = head_fn or _default_head
    by_etag: dict[str, list[dict]] = {}
    with ThreadPoolExecutor(max_workers=min(max_workers, max(1, len(entries)))) as ex:
        for entry, etag in zip(entries, ex.map(lambda e: probe(e["url"]), entries)):
            norm = normalize_etag(etag)
            if norm:
                by_etag.setdefault(norm, []).append(entry)
    return by_etag


def find_batch_duplicates(items: list[dict]) -> list[dict]:
    """Detect duplicate encoded WebP or source binaries within a single upload batch."""
    by_webp: dict[str, list[dict]] = {}
    for item in items:
        digest = item.get("sha256") or ""
        if digest:
            by_webp.setdefault(digest, []).append(item)
    dups = []
    for digest, group in by_webp.items():
        if len(group) > 1:
            dups.append(
                {
                    "sha256": digest,
                    "md5": group[0].get("md5", ""),
                    "count": len(group),
                    "sources": [g.get("source", "") for g in group],
                    "targetKeys": [g.get("targetKey", "") for g in group],
                }
            )
    return dups


def find_cover_etag_conflicts(
    items: list[dict],
    existing_by_etag: dict[str, list[dict]],
) -> list[dict]:
    """Detect candidate portfolio covers whose WebP MD5 matches an existing live R2 cover ETag."""
    conflicts = []
    for idx, item in enumerate(items):
        key = str(item.get("targetKey") or "")
        if not key.startswith("photo/portfolio/"):
            continue
        # Check cover candidate (00.webp or first item in a portfolio prefix)
        is_cover = idx == 0 or key.lower().endswith("/00.webp")
        if not is_cover:
            continue
        candidate_etags = []
        for raw_cand in [item.get("md5") or "", *(item.get("altMd5s") or [])]:
            norm = normalize_etag(raw_cand)
            if norm and norm not in candidate_etags:
                candidate_etags.append(norm)
        norm_key = unicodedata.normalize("NFC", key).lower()
        for candidate_etag in candidate_etags:
            if candidate_etag not in existing_by_etag:
                continue
            others = [
                e
                for e in existing_by_etag[candidate_etag]
                if unicodedata.normalize("NFC", e["key"]).lower() != norm_key
            ]
            if others:
                conflicts.append(
                    {
                        "source": item.get("source", ""),
                        "targetKey": key,
                        "md5": candidate_etag,
                        "matches": others,
                    }
                )
                break
    return conflicts


def load_r2_client():
    nas_root = Path(__file__).resolve().parents[3]
    r2_dir = nas_root / "_claude" / "jellyfin_proxy" / "_r2"
    if not r2_dir.is_dir():
        raise RuntimeError(f"Approved R2 client directory not found: {r2_dir}")
    if str(r2_dir) not in sys.path:
        sys.path.insert(0, str(r2_dir))
    import _r2_common

    if _r2_common.BUCKET != BUCKET:
        raise RuntimeError(f"Unexpected R2 bucket: {_r2_common.BUCKET} != {BUCKET}")
    return _r2_common.client()


def deterministic_srgb_icc() -> bytes:
    """Return a deterministic sRGB ICC profile (zeroes LittleCMS wall-clock header timestamp)."""
    raw = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    if len(raw) >= 36:
        raw[24:36] = b"\x00" * 12
    return bytes(raw)


def worker_compat_webp_md5(raw_bytes: bytes, *, max_edge: int = DEFAULT_MAX_EDGE) -> str:
    """Compute MD5 matching _claude/jellyfin_proxy/_r2/_photo_encode.py (no ICC profile)."""
    with Image.open(io.BytesIO(raw_bytes)) as src:
        img = src.convert("RGB")
    w, h = img.size
    if max(w, h) > max_edge:
        ratio = max_edge / float(max(w, h))
        img = img.resize(
            (max(1, round(w * ratio)), max(1, round(h * ratio))),
            Image.Resampling.LANCZOS,
        )
    buf = io.BytesIO()
    img.save(buf, format="WEBP", quality=82, method=6)
    return md5_bytes(buf.getvalue())


def to_srgb_image(img: Image.Image, *, preserve_alpha: bool = True) -> Image.Image:
    img = ImageOps.exif_transpose(img)
    has_alpha = preserve_alpha and (
        img.mode in ("RGBA", "LA")
        or (img.mode == "P" and "transparency" in img.info)
    )
    target_mode = "RGBA" if has_alpha else "RGB"
    icc = img.info.get("icc_profile")
    if icc:
        try:
            src_profile = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            srgb_profile = ImageCms.createProfile("sRGB")
            converted = img.convert(target_mode)
            return ImageCms.profileToProfile(
                converted, src_profile, srgb_profile, outputMode=target_mode
            )
        except Exception:
            pass
    return img.convert(target_mode)


def encode_webp_under_limit(
    raw_bytes: bytes,
    *,
    max_edge: int = DEFAULT_MAX_EDGE,
    target_bytes: int = DEFAULT_TARGET_BYTES,
    hard_max_bytes: int = HARD_MAX_BYTES,
    start_quality: int = 82,
    min_quality: int = 55,
    lossless: bool = False,
):
    if max_edge < 1 or target_bytes <= 0 or hard_max_bytes <= 0:
        raise ValueError("Invalid WebP encoding limits")
    with Image.open(io.BytesIO(raw_bytes)) as src:
        img = to_srgb_image(src, preserve_alpha=True)
        srgb_icc = deterministic_srgb_icc()

        w, h = img.size
        if max(w, h) > max_edge:
            scale = max_edge / float(max(w, h))
            img = img.resize(
                (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                Image.Resampling.LANCZOS,
            )

        if lossless:
            buf = io.BytesIO()
            img.save(buf, format="WEBP", lossless=True, quality=100, method=6, icc_profile=srgb_icc)
            out = buf.getvalue()
            if len(out) <= hard_max_bytes:
                return out, {
                    "width": img.width,
                    "height": img.height,
                    "quality": 100,
                    "lossless": True,
                    "bytes": len(out),
                }

        cur_img = img
        for _ in range(3):
            for quality in range(start_quality, min_quality - 1, -4):
                buf = io.BytesIO()
                cur_img.save(buf, format="WEBP", quality=quality, method=6, icc_profile=srgb_icc)
                out = buf.getvalue()
                if len(out) <= target_bytes:
                    return out, {
                        "width": cur_img.width,
                        "height": cur_img.height,
                        "quality": quality,
                        "lossless": False,
                        "bytes": len(out),
                    }
            buf = io.BytesIO()
            cur_img.save(buf, format="WEBP", quality=min_quality, method=6, icc_profile=srgb_icc)
            out = buf.getvalue()
            if len(out) <= hard_max_bytes:
                return out, {
                    "width": cur_img.width,
                    "height": cur_img.height,
                    "quality": min_quality,
                    "lossless": False,
                    "bytes": len(out),
                }
            nw = max(480, int(round(cur_img.width * 0.85)))
            nh = max(480, int(round(cur_img.height * 0.85)))
            if (nw, nh) == cur_img.size:
                break
            cur_img = cur_img.resize((nw, nh), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        cur_img.save(buf, format="WEBP", quality=min_quality, method=6, icc_profile=srgb_icc)
        out = buf.getvalue()
        if len(out) > hard_max_bytes:
            raise ValueError(
                f"Could not compress WebP below {hard_max_bytes} bytes (got {len(out)} bytes)"
            )
        return out, {
            "width": cur_img.width,
            "height": cur_img.height,
            "quality": min_quality,
            "lossless": False,
            "bytes": len(out),
        }


def public_url_for_key(key: str) -> str:
    clean = key.lstrip("/")
    encoded = "/".join(quote(part, safe="") for part in clean.split("/"))
    return f"{PUBLIC_BASE}/{encoded}"


def verify_public_head(url: str, expected_bytes: int, hard_max_bytes: int = HARD_MAX_BYTES):
    req = Request(url, method="HEAD", headers={"User-Agent": "nadaun-photo-webp-r2/1.0"})
    with urlopen(req, timeout=20) as resp:
        ct = (resp.headers.get("Content-Type") or "").lower()
        cc = (resp.headers.get("Cache-Control") or "").lower()
        cl = int(resp.headers.get("Content-Length") or 0)
        if resp.status != 200 or "image/webp" not in ct or "max-age" not in cc or "no-store" in cc or cl > hard_max_bytes:
            raise ValueError(
                f"Public HEAD check failed for {url}: status={resp.status} ct={ct} cc={cc} bytes={cl}"
            )
        return {
            "status": resp.status,
            "contentType": ct,
            "cacheControl": cc,
            "bytes": cl,
            "matchesLocalSize": cl == expected_bytes,
        }


def upload_immutable_webp(client, key: str, data: bytes):
    from botocore.exceptions import ClientError

    created = True
    try:
        client.put_object(
            Bucket=BUCKET,
            Key=key,
            Body=data,
            ContentType="image/webp",
            CacheControl=CACHE_CONTROL,
            Metadata={"sha256": sha256_bytes(data), "md5": md5_bytes(data)},
            IfNoneMatch="*",
        )
    except ClientError as exc:
        code = str(exc.response.get("Error", {}).get("Code", ""))
        if code not in ("PreconditionFailed", "412"):
            raise
        created = False

    url = public_url_for_key(key)
    head = verify_public_head(url, len(data))
    return {
        "key": key,
        "url": url,
        "created": created,
        "sha256": sha256_bytes(data),
        "head": head,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Convert photo.nadaun.co images to optimized WebP and upload immutably to R2."
    )
    parser.add_argument("--file", type=Path, help="Single source image file to convert.")
    parser.add_argument("--r2-key", default="", help="Destination R2 key for --file (must end with .webp).")
    parser.add_argument("--local-out", type=Path, help="Optional local output path for --file.")
    parser.add_argument("--src-dir", type=Path, help="Local directory containing source images.")
    parser.add_argument("--r2-prefix", default="", help="Destination R2 prefix for --src-dir.")
    parser.add_argument(
        "--category",
        default="",
        help="Optional canonical portfolio category to cross-check against photo/portfolio/<category>/...",
    )
    parser.add_argument("--sequential", action="store_true", help="Rename directory outputs to 00.webp, 01.webp, ...")
    parser.add_argument("--max-edge", type=int, default=DEFAULT_MAX_EDGE)
    parser.add_argument("--target-bytes", type=int, default=DEFAULT_TARGET_BYTES)
    parser.add_argument("--lossless", action="store_true", help="Use lossless WebP when under hard size limit.")
    parser.add_argument("--upload", action="store_true", help="Actually upload to R2 and verify public HEAD.")
    parser.add_argument(
        "--index-html",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "index.html",
        help="Portfolio index.html used to verify existing live cover ETags.",
    )
    parser.add_argument(
        "--check-existing-covers",
        action="store_true",
        help="Check candidate cover MD5 against existing live cover ETags even in dry-run.",
    )
    parser.add_argument(
        "--skip-cover-dup-check",
        action="store_true",
        help="Skip live index.html cover ETag lookup (not recommended for portfolio uploads).",
    )
    parser.add_argument(
        "--allow-duplicate",
        action="store_true",
        help="Allow uploading even when batch or existing cover binary duplicates are detected.",
    )
    parser.add_argument("--receipt", type=Path, help="Optional JSON receipt output path.")
    args = parser.parse_args(argv)

    if not args.file and not args.src_dir:
        parser.error("Provide --file or --src-dir")

    client = load_r2_client() if args.upload else None
    items = []
    encoded_blobs: list[tuple[str, bytes, dict]] = []

    if args.file:
        if args.upload and not args.r2_key.lower().endswith(".webp"):
            parser.error("--r2-key must end with .webp")
        key = args.r2_key or f"photo/{args.file.stem}.webp"
        try:
            folder_category = validate_portfolio_r2_path(
                key,
                expected_category=args.category,
                is_file_key=True,
            )
        except ValueError as exc:
            raise SystemExit(f"카테고리·폴더 경로 검증 실패: {exc}") from exc
        raw = args.file.read_bytes()
        webp_bytes, meta = encode_webp_under_limit(
            raw,
            max_edge=args.max_edge,
            target_bytes=args.target_bytes,
            lossless=args.lossless,
        )
        if args.local_out:
            args.local_out.parent.mkdir(parents=True, exist_ok=True)
            args.local_out.write_bytes(webp_bytes)
        entry = {
            "source": str(args.file),
            "sourceBytes": len(raw),
            "sourceSha256": sha256_bytes(raw),
            "targetKey": key,
            "folderCategory": folder_category,
            "url": public_url_for_key(key),
            "sha256": sha256_bytes(webp_bytes),
            "md5": md5_bytes(webp_bytes),
            "altMd5s": [worker_compat_webp_md5(raw, max_edge=args.max_edge)] if key.startswith("photo/portfolio/") else [],
            **meta,
        }
        items.append(entry)
        encoded_blobs.append((key, webp_bytes, entry))

    if args.src_dir:
        if not args.r2_prefix:
            parser.error("--r2-prefix is required with --src-dir")
        clean_prefix = args.r2_prefix.strip("/")
        try:
            folder_category = validate_portfolio_r2_path(
                clean_prefix,
                expected_category=args.category,
                is_file_key=False,
            )
        except ValueError as exc:
            raise SystemExit(f"카테고리·폴더 경로 검증 실패: {exc}") from exc
        files = sorted(
            p for p in args.src_dir.iterdir()
            if p.is_file() and not p.name.startswith(".") and p.suffix.lower() in SUPPORTED_EXTS
        )
        for idx, fp in enumerate(files):
            raw = fp.read_bytes()
            webp_bytes, meta = encode_webp_under_limit(
                raw,
                max_edge=args.max_edge,
                target_bytes=args.target_bytes,
                lossless=args.lossless,
            )
            stem = f"{idx:02d}" if args.sequential else fp.stem
            key = f"{clean_prefix}/{stem}.webp"
            entry = {
                "source": str(fp),
                "sourceBytes": len(raw),
                "sourceSha256": sha256_bytes(raw),
                "targetKey": key,
                "folderCategory": folder_category,
                "url": public_url_for_key(key),
                "sha256": sha256_bytes(webp_bytes),
                "md5": md5_bytes(webp_bytes),
                "altMd5s": [worker_compat_webp_md5(raw, max_edge=args.max_edge)] if (idx == 0 or stem == "00") and key.startswith("photo/portfolio/") else [],
                **meta,
            }
            items.append(entry)
            encoded_blobs.append((key, webp_bytes, entry))

    batch_dups = find_batch_duplicates(items)
    has_portfolio_target = any(str(x.get("targetKey") or "").startswith("photo/portfolio/") for x in items)
    should_check_covers = (
        has_portfolio_target
        and not args.skip_cover_dup_check
        and args.index_html
        and args.index_html.is_file()
        and (args.upload or args.check_existing_covers)
    )
    cover_conflicts = []
    if should_check_covers:
        existing_etags = fetch_existing_cover_etags(args.index_html)
        cover_conflicts = find_cover_etag_conflicts(items, existing_etags)

    if (batch_dups or cover_conflicts) and not args.allow_duplicate:
        reasons = []
        if batch_dups:
            sample = ", ".join(Path(s).name for s in batch_dups[0]["sources"][:2])
            reasons.append(f"입력 폴더 내 중복 이미지 {len(batch_dups)}건 (예: {sample})")
        if cover_conflicts:
            c0 = cover_conflicts[0]
            m0 = c0["matches"][0]
            reasons.append(
                f"기존 라이브 대표 이미지와 바이너리 중복 ({c0['targetKey']} ↔ {m0['key']})"
            )
        raise SystemExit("대표 이미지/파일 바이너리 중복으로 업로드 차단: " + "; ".join(reasons))

    if args.upload:
        for key, webp_bytes, entry in encoded_blobs:
            entry["upload"] = upload_immutable_webp(client, key, webp_bytes)

    total_src = sum(x["sourceBytes"] for x in items)
    total_out = sum(x["bytes"] for x in items)
    report = {
        "at": datetime.now(timezone.utc).isoformat(),
        "mode": "upload" if args.upload else "dry-run",
        "count": len(items),
        "totalSourceBytes": total_src,
        "totalWebpBytes": total_out,
        "savedPercent": round((1 - total_out / total_src) * 100, 1) if total_src else 0.0,
        "maxWebpKb": max((x["bytes"] // 1024 for x in items), default=0),
        "batchDuplicates": batch_dups,
        "coverConflicts": cover_conflicts,
        "items": items,
    }
    if args.receipt:
        args.receipt.parent.mkdir(parents=True, exist_ok=True)
        args.receipt.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "items"}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
