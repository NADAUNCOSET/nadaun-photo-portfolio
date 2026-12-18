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
import sys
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


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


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
        srgb_icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()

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
            Metadata={"sha256": sha256_bytes(data)},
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
    parser.add_argument("--sequential", action="store_true", help="Rename directory outputs to 00.webp, 01.webp, ...")
    parser.add_argument("--max-edge", type=int, default=DEFAULT_MAX_EDGE)
    parser.add_argument("--target-bytes", type=int, default=DEFAULT_TARGET_BYTES)
    parser.add_argument("--lossless", action="store_true", help="Use lossless WebP when under hard size limit.")
    parser.add_argument("--upload", action="store_true", help="Actually upload to R2 and verify public HEAD.")
    parser.add_argument("--receipt", type=Path, help="Optional JSON receipt output path.")
    args = parser.parse_args(argv)

    if not args.file and not args.src_dir:
        parser.error("Provide --file or --src-dir")

    client = load_r2_client() if args.upload else None
    items = []

    if args.file:
        if args.upload and not args.r2_key.lower().endswith(".webp"):
            parser.error("--r2-key must end with .webp")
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
        key = args.r2_key or f"photo/{args.file.stem}.webp"
        entry = {
            "source": str(args.file),
            "sourceBytes": len(raw),
            "targetKey": key,
            "url": public_url_for_key(key),
            "sha256": sha256_bytes(webp_bytes),
            **meta,
        }
        if args.upload:
            entry["upload"] = upload_immutable_webp(client, key, webp_bytes)
        items.append(entry)

    if args.src_dir:
        if not args.r2_prefix:
            parser.error("--r2-prefix is required with --src-dir")
        files = sorted(
            p for p in args.src_dir.iterdir()
            if p.is_file() and not p.name.startswith(".") and p.suffix.lower() in SUPPORTED_EXTS
        )
        clean_prefix = args.r2_prefix.strip("/")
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
                "targetKey": key,
                "url": public_url_for_key(key),
                "sha256": sha256_bytes(webp_bytes),
                **meta,
            }
            if args.upload:
                entry["upload"] = upload_immutable_webp(client, key, webp_bytes)
            items.append(entry)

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
        "items": items,
    }
    if args.receipt:
        args.receipt.parent.mkdir(parents=True, exist_ok=True)
        args.receipt.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in report.items() if k != "items"}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
