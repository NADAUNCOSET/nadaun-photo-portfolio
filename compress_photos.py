#!/usr/bin/env python3
"""
NADAUN 포트폴리오 이미지 웹 압축 스크립트 (WebP 전용)
사용법: python3 -B compress_photos.py <입력폴더> [출력폴더]

- JPG/PNG/TIF/HEIC → WebP 변환 (EXIF 정방향, sRGB 통일, 알파 보존)
- 긴 변 최대 1000px 리사이즈 (가로·세로 비율 유지)
- 목표 용량: 200KB 이하 / 절대 상한 500KB 이하 검증
- 원본 파일 유지, 출력 폴더에 .webp로만 저장
"""

import hashlib
import io
import os
import sys
from pathlib import Path

from PIL import Image, ImageCms, ImageOps

# ── 설정 ──────────────────────────────────────────
MAX_EDGE = 1000         # px (긴 변 최대)
WEBP_QUALITY = 82       # 0-100 (품질/용량 균형)
MIN_QUALITY = 55        # 최소 품질 하한
TARGET_KB = 200         # 목표 용량 (초과 시 품질 자동 조정)
HARD_MAX_BYTES = 500_000
EXTS = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp"}
# ─────────────────────────────────────────────────


def _to_srgb(img: Image.Image) -> Image.Image:
    img = ImageOps.exif_transpose(img)
    has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    target_mode = "RGBA" if has_alpha else "RGB"
    icc = img.info.get("icc_profile")
    if icc:
        try:
            src_profile = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            srgb_profile = ImageCms.createProfile("sRGB")
            return ImageCms.profileToProfile(img.convert(target_mode), src_profile, srgb_profile, outputMode=target_mode)
        except Exception:
            pass
    return img.convert(target_mode)


def deterministic_srgb_icc() -> bytes:
    """Return a deterministic sRGB ICC profile (zeroes LittleCMS wall-clock header timestamp)."""
    raw = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    if len(raw) >= 36:
        raw[24:36] = b"\x00" * 12
    return bytes(raw)


def compress(src: Path, dst: Path):
    if dst.suffix.lower() != ".webp":
        dst = dst.with_suffix(".webp")

    with Image.open(src) as opened:
        img = _to_srgb(opened)

    srgb_icc = deterministic_srgb_icc()

    # 긴 변 1000px 초과 시 비율 유지 리사이즈 (가로·세로 모두 대응)
    if max(img.width, img.height) > MAX_EDGE:
        ratio = MAX_EDGE / float(max(img.width, img.height))
        img = img.resize(
            (max(1, round(img.width * ratio)), max(1, round(img.height * ratio))),
            Image.Resampling.LANCZOS,
        )

    quality = WEBP_QUALITY
    dst.parent.mkdir(parents=True, exist_ok=True)
    img.save(dst, "WEBP", quality=quality, method=6, icc_profile=srgb_icc)

    while dst.stat().st_size > TARGET_KB * 1024 and quality > MIN_QUALITY:
        quality = max(MIN_QUALITY, quality - 5)
        img.save(dst, "WEBP", quality=quality, method=6, icc_profile=srgb_icc)

    # 500KB 절대 상한 초과 시 추가 리사이즈
    cur = img
    while dst.stat().st_size > HARD_MAX_BYTES and max(cur.width, cur.height) > 480:
        cur = cur.resize((max(1, round(cur.width * 0.85)), max(1, round(cur.height * 0.85))), Image.Resampling.LANCZOS)
        cur.save(dst, "WEBP", quality=MIN_QUALITY, method=6, icc_profile=srgb_icc)

    final_bytes = dst.stat().st_size
    if final_bytes > HARD_MAX_BYTES:
        raise ValueError(f"500KB 초과 WebP 차단: {dst.name} ({final_bytes} bytes)")

    orig_kb = src.stat().st_size // 1024
    new_kb = final_bytes // 1024
    ratio_pct = int((1 - new_kb / max(orig_kb, 1)) * 100)
    print(f"  ✓ {src.name} → {dst.name}  {orig_kb}KB → {new_kb}KB  (-{ratio_pct}%)  [q={quality}]")
    return new_kb


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def find_duplicate_files(files: list[Path]) -> list[list[Path]]:
    by_sha: dict[str, list[Path]] = {}
    for fp in files:
        by_sha.setdefault(sha256_file(fp), []).append(fp)
    return [group for group in by_sha.values() if len(group) > 1]


def main():
    argv = sys.argv[1:]
    allow_duplicates = "--allow-duplicates" in argv
    positional = [a for a in argv if a != "--allow-duplicates"]
    if len(positional) < 1:
        print("사용법: python3 -B compress_photos.py <입력폴더> [출력폴더] [--allow-duplicates]")
        print("예시:   python3 -B compress_photos.py ./원본사진 ./images/portfolio/pepsi-festa")
        sys.exit(1)

    src_dir = Path(positional[0]).expanduser().resolve()
    dst_dir = Path(positional[1]).expanduser().resolve() if len(positional) > 1 else src_dir.parent / (src_dir.name + "_web")

    if not src_dir.exists():
        print(f"❌ 입력 폴더 없음: {src_dir}")
        sys.exit(1)

    files = sorted([f for f in src_dir.rglob("*") if f.is_file() and not f.name.startswith(".") and f.suffix.lower() in EXTS])
    if not files:
        print(f"❌ 이미지 파일 없음: {src_dir}")
        sys.exit(1)

    dup_groups = find_duplicate_files(files)
    if dup_groups and not allow_duplicates:
        print(f"❌ 입력 폴더 내 바이너리 중복 파일 {len(dup_groups)}쌍 감지 — 변환 중단:")
        for grp in dup_groups[:10]:
            print("   - " + " ↔ ".join(str(p.relative_to(src_dir)) for p in grp))
        print("   중복 파일을 정리한 뒤 다시 실행하세요 (예외 허용 시 --allow-duplicates).")
        sys.exit(2)

    print(f"\n📁 입력: {src_dir}")
    print(f"📁 출력: {dst_dir}")
    print(f"📸 {len(files)}장 WebP 변환 중...\n")

    total_orig = total_new = 0
    errors = 0
    for f in files:
        rel = f.relative_to(src_dir)
        out = dst_dir / rel.with_suffix(".webp")
        try:
            orig_kb = f.stat().st_size // 1024
            new_kb = compress(f, out)
            total_orig += orig_kb
            total_new += new_kb
        except Exception as e:
            errors += 1
            print(f"  ✗ {f.name}: {e}")

    saved = total_orig - total_new
    pct = int(saved / max(total_orig, 1) * 100)
    print(f"\n{'─'*50}")
    print(f"✅ 완료: {len(files) - errors}/{len(files)}장 (오류 {errors}장)")
    print(f"   원본 합계: {total_orig:,} KB")
    print(f"   압축 후:   {total_new:,} KB")
    print(f"   절약:      {saved:,} KB  (-{pct}%)")
    print(f"   출력 위치: {dst_dir}")
    print(f"{'─'*50}\n")
    if errors:
        sys.exit(1)


if __name__ == "__main__":
    main()
