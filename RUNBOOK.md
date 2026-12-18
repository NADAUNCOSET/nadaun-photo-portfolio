# NADAUN PHOTO PORTFOLIO (`photo.nadaun.co`) 운영 플레이북

## 1. 원본 · 배포 · 미디어 구조

- **NAS 원본**: `\\nadaunproject\nadaunproject\_Site\nadaun-photo-portfolio` (Mac: `/Volumes/NADAUNPROJECT/_Site/nadaun-photo-portfolio`)
- **GitHub 저장소**: `NADAUNCOSET/nadaun-photo-portfolio` (`main`)
- **호스팅**: Cloudflare Worker `nadaun-photo-portfolio` (`https://photo.nadaun.co/`, 설정: `wrangler.jsonc`)
- **공개 사진 저장소(R2)**: `nadaun-media` 버킷 → `https://media.nadaun.co/photo/` (`photo/nadaun_logo.webp`, `photo/portfolio/<카테고리>/<프로젝트>/NN.webp`)
- **자동 사진 동기화(20분 사이클)**: `_사진재생폴더/_원본1000px 사진/<카테고리>/<프로젝트>/`에 원본을 투입하면 `_claude/jellyfin_proxy/_r2/_photo_worker.py`가 긴 변 1000px WebP로 변환해 R2 업로드 후 `_inject_projects.py`가 `index.html`의 `PROJECTS`에 멱등 병합한다. 기존 `PROJECTS` 순서와 수동 구성은 보존한다.

## 2. R2 이미지 WebP 고정 규칙 (2026-12-18 확정)

1. **절대 규칙**: 공개 HTML(`index.html`, `nadaun-portfolio.html`, `services-guide.html`)의 모든 정적 `<img src>`와 `PROJECTS` 배열의 모든 `cover`·`photos` 항목은 반드시 R2(`https://media.nadaun.co/photo/` 또는 Worker 경유 `images/portfolio/`)의 **`.webp`**여야 한다.
   - 브랜드 로고도 `https://media.nadaun.co/photo/nadaun_logo.webp`(알파 무손실 WebP, 2.3KB)를 사용한다. (기존 `photo/nadaun_logo.png`는 하위 호환용으로 R2에 보존)
   - SNS 공유용 `<meta property="og:image">`(`/og-image.jpg`, 1200×630)와 파비콘(`favicon-*.png`, `apple-touch-icon.png`)은 플랫폼 규격상 유지한다.
2. **용량·캐시 기준**: 모든 공개 WebP는 `Content-Type: image/webp`, `Cache-Control: public, max-age=31536000, immutable`, 용량 **목표 200KB 이하 / 절대 상한 500KB 이하**를 지킨다.
3. **수동 변환·R2 업로드 도구 (`cloudflare/photo_webp_r2.py`)**:
   - EXIF 정방향 보정, sRGB 색공간 통일, 알파 보존, 500KB 상한 검증, `IfNoneMatch="*"` 불변 R2 업로드, 공개 `HEAD` 검증까지 일괄 수행한다.
   - 포트폴리오 폴더 업로드 예:
     `python3 -B cloudflare/photo_webp_r2.py --src-dir <사진폴더> --r2-prefix photo/portfolio/<카테고리>/<프로젝트> --sequential --upload --receipt _private/operations/<작업명>/r2-upload-receipt.json`
   - 단일 로고/그래픽 무손실 WebP 업로드 예:
     `python3 -B cloudflare/photo_webp_r2.py --file images/nadaun_logo.png --r2-key photo/nadaun_logo.webp --lossless --max-edge 4096 --local-out images/nadaun_logo.webp --upload`
   - 로컬 압축 보조 도구 `compress_photos.py` 및 `setup_portfolio.py`도 긴 변 1000px·sRGB·EXIF 정방향·500KB 상한·`.webp` 전용으로 통일되어 있으며 `.jpg` 경로를 생성하지 않는다.

## 3. 자동 배포 차단 가드 (`cloudflare/webp-guard.mjs`)

- `cloudflare/prepare-assets.mjs`(빌드·`wrangler deploy` 시 자동 실행)가 실행 시작 시 `assertPhotoPortfolioWebp()`를 호출한다.
- 아래 위반이 **1건이라도** 있으면 `cloudflare/public` 스테이징과 배포를 즉시 중단한다.
  - 공개 HTML(`index.html`, `nadaun-portfolio.html`, `services-guide.html`)에 `.png`/`.jpg` 등 비-WebP `<img src>` 또는 비-R2 외부 이미지가 포함된 경우
  - `PROJECTS` 배열(작은따옴표·큰따옴표·`imgs()`·`imgsSpread()` 전체)에 `.webp`가 아닌 `cover` 또는 `photos`가 포함된 경우

## 4. 배포 전후 필수 검증 절차

1. **스테이징 + WebP 차단 가드 확인**:
   ```bash
   node cloudflare/prepare-assets.mjs
   ```
2. **단위·회귀 테스트 전원 통과 확인 (55건)**:
   ```bash
   node --test cloudflare/webp-guard.test.mjs cloudflare/worker.test.mjs cloudflare/asset-delivery.test.mjs cloudflare/adsense.test.mjs cloudflare/contact-origin.test.mjs cloudflare/photo-cache-version.test.mjs
   ```
3. **GitHub 커밋·push 후 Cloudflare 실배포**:
   - 작성자 계정 `NADAUNCOSET`으로 변경분만 커밋·push(Windows CRLF-only 파일과 `_private/`·`dry-run/` 제외).
   - 배포 명령 (Mac/NAS 루트; Windows는 `Z:\_Site\nadaun-photo-portfolio`에서 실행):
     ```bash
     WRANGLER_LOG_PATH=cloudflare/logs wrangler deploy --config wrangler.jsonc --keep-vars
     ```
4. **배포 후 라이브 R2 전수 점검**:
   - 로고 + 전체 프로젝트 표지 R2 HEAD 검증:
     ```bash
     node cloudflare/webp-guard.mjs --live
     ```
   - 전체 프로젝트(작은따옴표·큰따옴표 모두 포함) 전수 R2 HEAD 점검 리포트:
     ```bash
     python3 -B _private/operations/r2-photo-audit-20261216/r2_photo_audit.py --covers-only
     ```
     (전체 6,386장 점검 시 `--covers-only` 생략)
   - 일일 사이트 점검 회귀 확인:
     ```bash
     python3 -B -c "import sys; sys.path.insert(0, '/Volumes/NADAUNPROJECT/_claude/scripts/staff_board'); import production_lines as pl; s = next(x for x in pl.SITES if x['id']=='site_photo'); print(pl.check_site(s))"
     ```
     `problems: []`, `warn: []`, `images.non_webp: 0`, `images.no_cache: 0`, `images.big: 0` 확인 후 완료로 기록한다.
