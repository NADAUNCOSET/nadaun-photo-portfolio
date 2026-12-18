#!/usr/bin/env python3
"""
NADAUN Portfolio 사진 셋업 스크립트 (레거시 보조 도구 — WebP 전용)
- 신규 프로젝트 정식 경로: NAS `_사진재생폴더/_원본1000px 사진/<카테고리>/<프로젝트>` 투입(20분 자동 WebP/R2 동기화)
  또는 `python3 -B cloudflare/photo_webp_r2.py --src-dir <폴더> --r2-prefix photo/portfolio/<카테고리>/<슬러그> --sequential --upload`
- 이 스크립트는 반드시 `.webp`(긴 변 1000px, <=500KB)로 변환해 저장하며 `.jpg` 경로를 생성하지 않는다.
"""

import argparse
import unicodedata
from pathlib import Path
from compress_photos import compress, find_duplicate_files, sha256_file

EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff'}
CANONICAL_PHOTO_CATEGORIES = (
    'Corporate',
    'Concert & Festival',
    'External Event',
    'Lookbook',
    'Editorial',
    'Collaboration',
    'Magazine',
    'Poster',
    'Portrait',
    'COMPANY PROFILE',
    'Business Profile',
    'Actor Profile',
    'Family',
    'Couple',
)
CANONICAL_PHOTO_CATEGORY_SET = frozenset(CANONICAL_PHOTO_CATEGORIES)


def validate_category_and_slug(category: str, slug: str) -> tuple[str, str]:
    cat_norm = unicodedata.normalize('NFC', str(category or '').strip())
    slug_norm = unicodedata.normalize('NFC', str(slug or '').strip())
    if cat_norm not in CANONICAL_PHOTO_CATEGORY_SET:
        raise ValueError(
            f"공식 카테고리가 아닙니다: {cat_norm!r} (허용: {', '.join(CANONICAL_PHOTO_CATEGORIES)})"
        )
    if not slug_norm or '/' in slug_norm or '\\' in slug_norm or slug_norm in ('.', '..'):
        raise ValueError(
            f"프로젝트 슬러그는 단일 폴더명이어야 합니다 (카테고리 경로 중첩 금지): {slug_norm!r}"
        )
    return cat_norm, slug_norm

def get_photos(src_dir: Path):
    return [f for f in sorted(src_dir.rglob('*')) if f.is_file() and not f.name.startswith('.') and f.suffix.lower() in EXTS]

def _find_existing_cover_match(dst_dir: Path, target_dir: Path, cover_sha256: str):
    if not dst_dir.exists():
        return None
    for existing in sorted(dst_dir.glob('*/*/00.webp')):
        if existing.parent.resolve() == target_dir.resolve():
            continue
        if sha256_file(existing) == cover_sha256:
            return existing
    return None

def build_webp_project(src_dir: Path, dst_dir: Path, category: str, slug: str, display: str, year: str, project_id: int, *, allow_duplicates: bool = False):
    category, slug = validate_category_and_slug(category, slug)
    photos = get_photos(src_dir)
    if not photos:
        raise ValueError(f"사진 없음: {src_dir}")
    if not allow_duplicates:
        dups = find_duplicate_files(photos)
        if dups:
            sample = " ↔ ".join(p.name for p in dups[0][:2])
            raise ValueError(f"입력 폴더 내 바이너리 중복 감지 ({len(dups)}쌍, 예: {sample})")
    target_dir = dst_dir / category / slug
    target_dir.mkdir(parents=True, exist_ok=True)
    for i, photo in enumerate(photos):
        out_path = target_dir / f"{i:02d}.webp"
        compress(photo, out_path)
        if i == 0 and not allow_duplicates:
            matched = _find_existing_cover_match(dst_dir, target_dir, sha256_file(out_path))
            if matched is not None:
                out_path.unlink(missing_ok=True)
                raise ValueError(
                    f"기존 로컬 프로젝트 대표 이미지와 바이너리 중복 차단: "
                    f"{category}/{slug}/00.webp ↔ {matched.relative_to(dst_dir)}"
                )
    rel = f"{category}/{slug}"
    return (
        f"  {{ id:{project_id}, name:'{display}', category:'{category}', year:'{year}', "
        f"cover:'images/portfolio/{rel}/00.webp', photos: imgs('{rel}', {len(photos)}) }}"
    ), len(photos)

def main():
    parser = argparse.ArgumentParser(description="단일 포트폴리오 폴더를 WebP(00.webp~)로 변환하고 PROJECTS 항목을 출력합니다.")
    parser.add_argument("--src", type=Path, required=True, help="원본 사진 폴더")
    parser.add_argument("--dst", type=Path, default=Path(__file__).resolve().parent / "images" / "portfolio", help="로컬 WebP 출력 루트")
    parser.add_argument("--category", required=True, help="카테고리 (예: Corporate)")
    parser.add_argument("--slug", required=True, help="프로젝트 폴더 슬러그")
    parser.add_argument("--name", required=True, help="표시 프로젝트명")
    parser.add_argument("--year", default="2026", help="연도")
    parser.add_argument("--id", type=int, default=9999, help="PROJECTS id")
    parser.add_argument("--allow-duplicates", action="store_true", help="중복 차단 예외 허용")
    args = parser.parse_args()
    line, count = build_webp_project(
        args.src.resolve(),
        args.dst.resolve(),
        args.category,
        args.slug,
        args.name,
        args.year,
        args.id,
        allow_duplicates=args.allow_duplicates,
    )
    print(f"\n✅ WebP 변환 완료 ({count}장, 비-WebP 0장)")
    print(line)
    print("\n다음 단계: python3 -B cloudflare/photo_webp_r2.py 로 R2 업로드 후 `node cloudflare/prepare-assets.mjs`로 WebP 가드를 통과시키세요.")

if __name__ == "__main__":
    main()
