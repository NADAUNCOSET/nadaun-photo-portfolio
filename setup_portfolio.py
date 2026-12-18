#!/usr/bin/env python3
"""
NADAUN Portfolio 사진 셋업 스크립트 (레거시 보조 도구 — WebP 전용)
- 신규 프로젝트 정식 경로: NAS `_사진재생폴더/_원본1000px 사진/<카테고리>/<프로젝트>` 투입(20분 자동 WebP/R2 동기화)
  또는 `python3 -B cloudflare/photo_webp_r2.py --src-dir <폴더> --r2-prefix photo/portfolio/<카테고리>/<슬러그> --sequential --upload`
- 이 스크립트는 반드시 `.webp`(긴 변 1000px, <=500KB)로 변환해 저장하며 `.jpg` 경로를 생성하지 않는다.
"""

import argparse
from pathlib import Path
from compress_photos import compress

EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff'}

def get_photos(src_dir: Path):
    return [f for f in sorted(src_dir.rglob('*')) if f.is_file() and not f.name.startswith('.') and f.suffix.lower() in EXTS]

def build_webp_project(src_dir: Path, dst_dir: Path, category: str, slug: str, display: str, year: str, project_id: int):
    photos = get_photos(src_dir)
    if not photos:
        raise ValueError(f"사진 없음: {src_dir}")
    target_dir = dst_dir / category / slug
    target_dir.mkdir(parents=True, exist_ok=True)
    for i, photo in enumerate(photos):
        compress(photo, target_dir / f"{i:02d}.webp")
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
    args = parser.parse_args()
    line, count = build_webp_project(args.src.resolve(), args.dst.resolve(), args.category, args.slug, args.name, args.year, args.id)
    print(f"\n✅ WebP 변환 완료 ({count}장, 비-WebP 0장)")
    print(line)
    print("\n다음 단계: python3 -B cloudflare/photo_webp_r2.py 로 R2 업로드 후 `node cloudflare/prepare-assets.mjs`로 WebP 가드를 통과시키세요.")

if __name__ == "__main__":
    main()
