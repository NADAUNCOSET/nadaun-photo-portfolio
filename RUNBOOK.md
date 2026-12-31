# NADAUN PHOTO PORTFOLIO (`photo.nadaun.co`) 운영 플레이북

## 1. 원본 · 배포 · 미디어 구조

- **NAS 원본**: `\\nadaunproject\nadaunproject\_Site\nadaun-photo-portfolio` (Mac: `/Volumes/NADAUNPROJECT/_Site/nadaun-photo-portfolio`)
- **GitHub 저장소**: `NADAUNCOSET/nadaun-photo-portfolio` (`main`)
- **호스팅**: Cloudflare Worker `nadaun-photo-portfolio` (`https://photo.nadaun.co/`, 설정: `wrangler.jsonc`)
- **공개 사진 저장소(R2)**: `nadaun-media` 버킷 → `https://media.nadaun.co/photo/` (`photo/nadaun_logo.webp`, `photo/portfolio/<카테고리>/<프로젝트>/NN.webp`)
- **자동 사진 동기화(20분 사이클)**: `_사진재생폴더/_원본1000px 사진/<카테고리>/<프로젝트>/`에 원본을 투입하면 `_claude/jellyfin_proxy/_r2/_photo_worker.py`가 긴 변 1000px WebP로 변환해 R2 업로드 후 `_inject_projects.py`가 `index.html`의 `PROJECTS`에 멱등 병합한다. 기존 `PROJECTS` 순서와 수동 구성은 보존한다. 새 카드가 맨 앞에 오도록 이 자동화를 고치지 않는다(2026-12-24 대표님 “안 고쳐도 되는데”). 행사 카드의 장수·색·표지 고르는 기준은 `_claude/.agents/skills/nadaun/SKILL.md`의 ‘행사 사진을 포트폴리오에 올릴 때’를 따른다.

## 2. R2 이미지 WebP 고정 규칙 (2026-12-18 확정)

1. **절대 규칙**: 공개 HTML(`index.html`, `nadaun-portfolio.html`, `services-guide.html`)의 모든 정적 `<img src>`와 `PROJECTS` 배열의 모든 `cover`·`photos` 항목은 반드시 R2(`https://media.nadaun.co/photo/` 또는 Worker 경유 `images/portfolio/`)의 **`.webp`**여야 한다.
   - 브랜드 로고도 `https://media.nadaun.co/photo/nadaun_logo.webp`(알파 무손실 WebP, 2.3KB)를 사용한다. (기존 `photo/nadaun_logo.png`는 하위 호환용으로 R2에 보존)
   - SNS 공유용 `<meta property="og:image">`(`/og-image.jpg`, 1200×630)와 파비콘(`favicon-*.png`, `apple-touch-icon.png`)은 플랫폼 규격상 유지한다.
2. **용량·캐시 기준**: 모든 공개 WebP는 `Content-Type: image/webp`, `Cache-Control: public, max-age=31536000, immutable`, 용량 **목표 200KB 이하 / 절대 상한 500KB 이하**를 지킨다.
3. **수동 변환·R2 업로드 도구 (`cloudflare/photo_webp_r2.py`)**:
   - EXIF 정방향 보정, sRGB 색공간 통일(CMYK/16비트 회색 포함), 알파 보존, 공용 변환기(`_claude/jellyfin_proxy/_r2/_photo_encode.py`, `color_guard=True`) 기반 피부·중성색 치우침 보정, 500KB 상한 검증, `IfNoneMatch="*"` 불변 R2 업로드, 공개 `HEAD` 검증 및 신규 업로드 시 `_state/photo-color/uploads.jsonl` 색 기록까지 일괄 수행한다(2026-12-25 보강).
   - 포트폴리오 폴더 업로드 예:
     `python3 -B cloudflare/photo_webp_r2.py --src-dir <사진폴더> --r2-prefix photo/portfolio/<카테고리>/<프로젝트> --sequential --upload --receipt _private/operations/<작업명>/r2-upload-receipt.json`
   - 단일 로고/그래픽 무손실 WebP 업로드 예:
     `python3 -B cloudflare/photo_webp_r2.py --file images/nadaun_logo.png --r2-key photo/nadaun_logo.webp --lossless --max-edge 4096 --local-out images/nadaun_logo.webp --upload`
   - 로컬 압축 보조 도구 `compress_photos.py`·`setup_portfolio.py` 및 폴더 재싱크 도구 `_claude/jellyfin_proxy/_r2/_sync_folder.py`도 동일한 긴 변 1000px·sRGB·EXIF 정방향·피부·중성색 보정·500KB 상한·`.webp` 전용으로 통일되어 있으며 `.jpg` 경로를 생성하지 않는다.

## 3. 자동 배포 차단 가드 및 대표 이미지 중복 · 카테고리·폴더 정합 체계 (`cloudflare/webp-guard.mjs`)

- `cloudflare/prepare-assets.mjs`(빌드·`wrangler deploy` 시 자동 실행)가 실행 시작 시 `assertPhotoPortfolioWebp()`를 호출한다.
- 아래 위반이 **1건이라도** 있으면 `cloudflare/public` 스테이징과 배포를 즉시 중단한다.
  - 공개 HTML(`index.html`, `nadaun-portfolio.html`, `services-guide.html`)에 `.png`/`.jpg` 등 비-WebP `<img src>` 또는 비-R2 외부 이미지가 포함된 경우
  - `PROJECTS` 배열(작은따옴표·큰따옴표·`imgs()`·`imgsSpread()` 전체)에 `.webp`가 아닌 `cover` 또는 `photos`가 포함된 경우
  - `PROJECTS` 배열에 **프로젝트 ID 중복** 또는 **대표 이미지(`cover`) 경로 중복**(NFC/NFD·`?v=` 쿼리 정규화 기준)이 포함된 경우
  - `PROJECTS` 배열에 **비공식 카테고리** 또는 **카테고리·폴더 경로 불일치**(`category` ≠ `cover`/`photos`의 `images/portfolio/<카테고리>/...` 또는 `index.html` 카테고리 폴더 누락)가 포함된 경우
- **대표 이미지 바이너리 중복 5중 차단 (2026-12-18 보강)**:
  1. **로컬 압축·셋업(`compress_photos.py`, `setup_portfolio.py`)**: 입력 폴더 내 바이너리 중복 파일과 기존 로컬 프로젝트 표지(`00.webp`) 중복을 변환 단계에서 차단한다.
  2. **수동 R2 업로드(`cloudflare/photo_webp_r2.py`)**: 인코딩된 WebP의 MD5(단일 업로드 R2 ETag)를 계산해 배치 내 중복 및 `index.html` 기존 라이브 대표 이미지 ETag와의 충돌을 업로드 전에 차단한다(`--check-existing-covers`로 dry-run 사전 검증 가능).
  3. **20분 자동 동기화(`_claude/jellyfin_proxy/_r2/_photo_worker.py`, `_photo_once.py`, `_gen_photo_projects.py`, `_inject_projects.py`, `_photo_cover_guard.py`)**:
     - `_photo_worker.py` + `_photo_once.py`: 원본 SHA-256 중복뿐 아니라 인코딩된 신규 표지(`00.webp`)의 MD5가 기존 R2 표지(`00.webp` 및 `index.html`에 게시된 비-`00.webp` 표지 7건 포함 전체 349건) ETag 또는 같은 회차 신규 표지와 일치하면 R2 업로드를 차단한다.
     - `_gen_photo_projects.py`: `list_objects_v2` 응답의 R2 `ETag`를 재사용해, 이미 게시된 표지와 바이너리 중복인 **신규 카드** 생성을 차단한다(기존 큐레이션 카드 및 의도적 `POSTERS` 교차게시는 보존).
     - `_inject_projects.py`: 병합 결과에 신규 대표 이미지 경로 중복이 생기면 `index.html`을 수정하지 않고 중단(exit 2)한다.
  4. **라이브 ETag 점검(`cloudflare/webp-guard.mjs --live`, `_private/operations/r2-photo-audit-20261216/r2_photo_audit.py --covers-only`)**: 전 프로젝트 표지 R2 HEAD 응답의 `ETag`를 수집해 바이너리 중복 쌍(`etagDuplicates` / `cover_etag_dups`)을 리포트한다(`--fail-on-cover-dups` / `--fail-on-dups`로 즉시 실패 처리 가능).
  5. **기존 중복 쌍 안전 정리 절차(원본·R2 임의 삭제 금지)**:
     - 연도 오기 등으로 과거에 이미 게시된 중복 쌍이 발견되면 NAS 원본·R2 파일을 임의로 지우지 않고, 먼저 양쪽 원본의 파일 크기·EXIF 촬영/내보내기 일시(`DateTime`)를 대조한다.
     - 대표님 확인 후 중복 항목만 `_claude/jellyfin_proxy/_r2/_photo_tombstones.json`과 `_gen_photo_projects.py` `EXCLUDE`에 등록하고 `index.html` 노출 카드만 정리한다.
     - 2026-12-18 확인된 기존 잔존 1쌍(`Family/20240301_김성기/00.webp` ↔ `Family/20250301_김성기/00.webp`): 양쪽 원본 `A2.jpg`(127,793B) 완전 동일, 촬영 `DateTimeOriginal=2025:03:01 12:23:02`, 내보내기 `DateTime=2025:03:03 14:00:03` 확인(2025년본이 원본 연도, 2024년 카드는 연도 오기 중복 후보). 비교 화면 `agent.nadaun.co/agents/plans/family-photo-pair/index.html`을 보시고 2026-12-24 11:31 대표님이 2024년 카드 내리기로 결정. `EXCLUDE`(생성기·워커)·tombstone 등록 후 `index.html`의 2024년 카드(1008)만 뺐다(349→348장). 2025년 카드(1019)·NAS·R2 원본 유지. 되돌리기 사본 `_private/operations/family-dup-20261224/`.
- **카테고리·폴더 경로 불일치 5중 차단 (2026-12-19 보강)**:
  1. **로컬 셋업(`setup_portfolio.py`)**: `--category`가 14개 공식 카테고리(`CANONICAL_PHOTO_CATEGORIES`)와 정확히 일치하고 `--slug`에 중첩 `/`가 없는지 검증한다.
  2. **수동 R2 업로드(`cloudflare/photo_webp_r2.py`)**: `photo/portfolio/<카테고리>/<프로젝트>` 경로의 폴더명이 공식 카테고리 목록과 일치하는지 검증하고, `--category` 지정 시 R2 폴더명과 교차 검증해 불일치 업로드를 차단한다.
  3. **20분 자동 동기화(`_claude/jellyfin_proxy/_r2/_photo_worker.py`, `_gen_photo_projects.py`, `_inject_projects.py`, `_photo_cover_guard.py`)**:
     - `_photo_worker.py`: `UPLOAD_CATEGORY_OVERRIDES`의 모든 값이 공식 `KNOWN_CATS`에 속하는지 시작 시 검증한다.
     - `_gen_photo_projects.py`: `_pfx()`가 대표 지정 카테고리(`FORCE_CAT` 포함) R2 경로를 `_folder_category_full.json`보다 우선 선택하고, 신규 카드의 `category`≠R2 폴더 불일치를 `filter_new_category_mismatches()`로 생성 단계에서 차단한다.
     - `_inject_projects.py`: `find_injected_category_mismatches()`가 신규·변경 항목의 카테고리·폴더 경로 불일치를 감지하면 `index.html`을 수정하지 않고 중단(exit 2)한다.
  4. **빌드·배포 차단 및 전수 점검(`cloudflare/webp-guard.mjs`, `_private/operations/r2-photo-audit-20261216/r2_photo_audit.py`)**: `prepare-assets.mjs` 실행 시 `index.html` 전 프로젝트의 `category`와 `cover`·`photos` 폴더 카테고리를 대조해 1건이라도 불일치하면 배포를 차단하고, `r2_photo_audit.py --fail-on-mismatches`로 라이브 불일치 리포트를 출력한다.
  5. **기존 작품 카테고리 재분류 표준 절차(원본·기존 R2 임의 이동·삭제 금지)**:
     - 대표 지시로 작품 카테고리를 바꿀 때는 `FORCE_CAT`만 수정하지 않고 ① 기존 R2 WebP를 신규 카테고리 경로(`photo/portfolio/<신규카테고리>/<폴더>/`)로 비파괴 복사(구 R2·NAS 원본 보존) → ② `_folder_category_full.json`·`_photo_worker.py` `UPLOAD_CATEGORY_OVERRIDES`·`_gen_photo_projects.py` `FORCE_CAT` 동시 반영 → ③ `index.html` 갱신·`webp-guard.mjs` 통과·Cloudflare 배포·`production_lines.py` 검증 순으로 끝까지 맞춘다.
     - 2026-12-19 `#1179 JULIE`(`Actor Profile≠Business Profile`) 1건도 위 절차로 R2 비파괴 복사(4장) 및 동기화 메타·`index.html` 정합화를 완료해 불일치 0건을 달성했다.

## 4. 배포 전후 필수 검증 절차

1. **스테이징 + WebP·표지 중복 차단 가드 확인**:
   ```bash
   node cloudflare/prepare-assets.mjs
   ```
2. **단위·회귀 테스트 전원 통과 확인**:
   ```bash
   node --test cloudflare/webp-guard.test.mjs cloudflare/worker.test.mjs cloudflare/asset-delivery.test.mjs cloudflare/adsense.test.mjs cloudflare/contact-origin.test.mjs cloudflare/photo-cache-version.test.mjs
   python3 -B -m unittest discover -s cloudflare -p "test_*.py" -v
   (cd /Volumes/NADAUNPROJECT/_claude/jellyfin_proxy/_r2 && python3 -B -m unittest test_photo_cover_dedup test_inject_projects test_photo_listing test_photo_encode test_media_report_and_brands -v)
   ```
3. **GitHub 커밋·push 후 Cloudflare 실배포**:
   - 작성자 계정 `NADAUNCOSET`으로 변경분만 커밋·push(Windows CRLF-only 파일과 `_private/`·`dry-run/` 제외).
   - 배포 명령 (Mac/NAS 루트; Windows는 `Z:\_Site\nadaun-photo-portfolio`에서 실행):
     ```bash
     WRANGLER_LOG_PATH=cloudflare/logs wrangler deploy --config wrangler.jsonc --keep-vars
     ```
4. **배포 후 라이브 R2 전수 점검**:
   - 로고 + 전체 프로젝트 표지 R2 HEAD 및 ETag 바이너리 중복 검증:
     ```bash
     node cloudflare/webp-guard.mjs --live --fail-on-cover-dups
     ```
   - 전체 프로젝트(작은따옴표·큰따옴표 모두 포함) 전수 R2 HEAD + 표지 중복·카테고리 불일치 점검 리포트:
     ```bash
     python3 -B _private/operations/r2-photo-audit-20261216/r2_photo_audit.py --covers-only --fail-on-mismatches
     ```
     (전체 6,386장 점검 시 `--covers-only` 생략)
   - 일일 사이트 점검 회귀 확인:
     ```bash
     python3 -B -c "import sys; sys.path.insert(0, '/Volumes/NADAUNPROJECT/_claude/scripts/staff_board'); import production_lines as pl; s = next(x for x in pl.SITES if x['id']=='site_photo'); print(pl.check_site(s))"
     ```
     `problems: []`, `images.non_webp: 0`, `images.no_cache: 0`, `images.big: 0`, `photo_covers.category_folder_mismatches: []` 확인 후 완료로 기록한다.

## 5. 이미 게시된 사진을 교체하는 절차 (2026-12-23 확정)

사진은 최초 1회만 올라가고 `media.nadaun.co`는 1년 `immutable` 캐시라, **R2 바이트만 덮어쓰면 화면은 그대로다.**
전체 캐시 비우기나 새 파일명·카드 이동은 필요 없다 — **그 카드의 이미지 주소 `?v=`만 올리면 해당 카드만 다시 받아간다.**

1. **승인**: 게시물 교체는 외부 게시다. 팀장 승인 없이 올리지 않는다.
2. **3자 대조**(올리기 전 필수): NAS 원본 · 현재 R2 파일 · 수정본을 색 프로파일과 영역 평균 Lab까지 나란히 비교해
   **원본 대비 라이브만 틀어졌고 수정본이 원본과 맞을 때만** 진행한다. 의도한 보정과 구분이 안 되면 올리지 말고 비교 이미지를 팀장에게 보낸다.
3. **되돌릴 수 있게**: 덮어쓰기 전 현재 R2 바이트를 작업 폴더에 보관한다(R2는 덮어쓰면 옛 바이트가 사라진다).
4. **업로드**: 같은 키에 `ContentType='image/webp'`, `CacheControl='public, max-age=31536000, immutable'`로 put 한다.
   (`IfNoneMatch='*'`는 신규 전용이므로 교체에는 쓰지 않는다.) 업로드 후 `head_object`의 ETag가 새 파일 MD5와 같은지 확인한다.
5. **캐시 가르기**: `_claude/jellyfin_proxy/_r2/_gen_photo_projects.py`의 `CACHE_VERSIONS`에 `"<폴더>": "<날짜>"` 한 줄만 적는다. **2026-12-25부터 모든 카드(손으로 만든 1000 미만, 옛 카드 포함)에 적용된다.** `index.html`은 손대지 않는다.
   그전에는 생성기가 다시 만드는 79개 카드에만 먹고 나머지 270개는 조용히 무시됐다. 다음 20분 사이클 뒤 `index.html`의 그 카드에 `?v=`가 붙었는지 본다(사이클 로그는 끝부분만 남아 생성기의 `[사진 주소 버전]` 안내가 안 보일 수 있다). 안 붙었으면 폴더 이름 오타이거나 화면에 카드가 없는 것이다.
   아래는 그 결과로 카드에 붙는 모양이다(`cover`와 `photos`에 같은 `?v=<날짜>`).
   `photos`는 선례대로 `imgs("<폴더>", N).map(src => \`${src}?v=<날짜>\`)` 형태를 쓴다(`webp-guard.mjs`가 `?v=`를 정규화하므로 표지 중복 판정은 그대로 동작한다).
   `CACHE_VERSIONS`가 정본이고, 적으면 다음 20분 사이클이 `index.html` 반영·배포까지 한다. 2026-12-23 fflow는 `index.html`에만 적어
   15분 뒤 자동 병합이 지웠다. 2026-12-24부터 `_inject_projects.py`가 빠진 `?v=`를 이어 주고
   `[사진 주소 버전 유지] id:…`를 남기지만 안전장치일 뿐이다.
6. **배포·확인**: 자동 사이클이 한 번 더 돈 뒤에도 `?v=`가 남아 있는지까지 본다. 4절의 가드·테스트·배포를 그대로 거친 뒤, `?v=` 붙인 주소로 받은 바이트의 ETag가 새 파일과 같은지 확인한다.
   (Windows에서 `wrangler`는 UNC 경로에서 실행되지 않는다. `cmd /c 'pushd \\Nadaunproject\nadaunproject\_Site\nadaun-photo-portfolio && npx wrangler deploy ... & popd'`로 임시 드라이브를 붙여 실행한다.)
7. **전역 스위치**: 워커 변수 `PHOTO_CACHE_VERSION`(현재 `20261102-webp-v1`)은 전 사진 주소에 `_r2v`를 붙인다.
   올리면 7,364장이 한꺼번에 다시 받아가므로 **전체를 갈아야 할 때만** 쓴다.

색 때문에 교체가 필요한 사진을 찾고 수정본을 만드는 도구는 `_claude/jellyfin_proxy/_r2/_photo_live_color_audit.py`이며,
기록은 같은 폴더의 `photo_live_color_<날짜>.md`에 남긴다.
그 결과를 바로 교체하지 않는다. 피부를 색으로만 골라 음식·나무·옷이 섞이고, 수정본이 얼굴을 오히려 틀어지게 하는 사진도 있다.
`_photo_human_skin.py`(맥)로 실제 사람 피부만 다시 재서 `교체후보`로 나온 사진만 승인에 올린다(2026-12-24 753장 → 137장, `photo_human_skin_20261224.md`).
같은 날 변환기가 얼굴을 구역별로 맞추도록 바뀌어 후보와 수정본을 새로 만들었다. **교체할 때는 `photo_human_skin_localfix_20261224.json`의 `keys`와 `_fix_20261224_localskin/`을 쓰고, 어제 만든 `_fix_20261223_all/`은 쓰지 않는다**(정상 얼굴 57장이 거기서는 기준을 넘는다).
**올리기 직전에는 `_photo_replace_plan.py`로 화면에 나오는 사진과 맞춘다(2026-12-25).** 후보 215장 중 2장은 카드가 없고, 수원 베이블레이드 5장은 화면에 나오는 폴더 이름이 달라 그대로 올리면 화면이 바뀌지 않는다.
실제로 바꿀 것은 `photo_replace_plan_20261225.json`의 `replace` 209장(`key`=덮어쓸 R2 파일, `fix`=수정본 이름)이고, 같은 파일의 `cache_versions` 38줄을 5번 단계에 쓴다(날짜는 올리는 날로). **2026-12-29 수빈 승인으로 209장 모두 교체했다. 다시 올리지 않는다**(결과·되돌리기는 `_claude/jellyfin_proxy/_r2/README.md`의 `209장 교체 완료`).
**올리기는 `_photo_replace_apply.py`로 한다(2026-12-29).** 위 2~4단계(원본·공개본·수정본 대조, 이전 파일 보관, 업로드 확인)를 한 번에 하고 되돌리기도 된다.
같은 폴더에서 `--plan photo_replace_plan_20261229.json --report 결과.json`으로 당일 다시 점검하고, 승인 뒤 `--report 결과.json --upload --approved-by 이름`을 붙인다. 끝나면 출력된 줄을 5번 단계에 적는다.

## 6. 포스터형 썸네일 (`photo/thumbs/`) 및 신규 자동 생성·검수 규칙 (2026-12-31 GO 승인 · 라이브 반영 완료)

대표님 지시(2026-12-31 14:16) 및 **GO 승인(2026-12-31 17:03)**: 기존 349편과 `_사진재생폴더/_원본1000px 사진/` 투입 후 20분 자동 동기화(`_auto_sync.py`)로 올라오는 신규 사진 프로젝트에 `video.nadaun.co`와 같은 브랜드 우선 v03 포스터형 썸네일을 통일 적용·라이브 활성화 완료(`THUMB_VER = '1'`, R2 `photo/thumbs/<id>.webp` 349/349 업로드·ETag 일치 · GitHub `8a22d16` · Cloudflare Worker `8c8721e5-8b91-47d8-84e5-2c254161d1bd`). 상세 실측·390px 전후 비교표·예외는 `_claude/logs/photo-nadaun-thumbnails-20261231/검수_20261231_서하/디자인수정기준.md`와 `_claude/.agents/skills/nadaun/references/thumbnail-by-channel.md`를 따른다.

1. **원본 사진 100% 보존 · 별도 썸네일 경로 분리:**
   - 기존 `photo/portfolio/<카테고리>/<폴더>/NN.webp`(6,547장)와 `PROJECTS` 배열의 `cover`·`photos`·피부/중성색 장부(`live_ledger.json`)는 수정하지 않고, 별도 R2 키 **`photo/thumbs/<id>.webp`**(`Content-Type: image/webp`, `Cache-Control: public, max-age=31536000, immutable`, 목표 ≤200KB · 상한 ≤480KB)로 분리 생성한다.
   - `cloudflare/worker.mjs`의 `/images/*` → `https://media.nadaun.co/photo/*` 307 리다이렉트를 그대로 사용해 `index.html`은 `images/thumbs/${proj.id}.webp?v=${THUMB_VER}`(로드 실패 시 `proj.cover` 폴백)를 렌더한다.
   - 목록 카드의 중복 호버 텍스트(`.pcard-info`)는 숨기고 `.pcard-img` 기본 밝기 감쇄(`filter: none`)를 해제하되, 클릭 후 갤러리·라이트박스 및 이전/다음 미리보기(`prev.cover`/`next.cover`)는 무문자 원본을 유지한다.
2. **비율·축소 가독성·우측 `#filterWrap` 간섭 차단:**
   - 가로 16:9(`Corporate`·`Concert & Festival`·`External Event`) = `1280×720`, 세로 3:4(나머지 11개 카테고리) = `900×1200`. 상단 사진 노출 `≥ 70%`(프로필 `≥ 78%`, 상단 원본 색 무보정 LANCZOS 리사이즈), 제목·로고 대비 `≥ 3.0:1`, 작은 글 대비 `≥ 4.5:1`, 자간 `-0.02~-0.03em`.
   - `photo.nadaun.co`는 **PC 1440px 6열(`227.3px`) · 모바일 390px 2열(`181.0px`)**이므로 가로 16:9는 1줄 제목(`70px`, PC `9.2px` / 모바일 `7.4px`)을 원칙으로 한다(가로 2줄 `48px`은 PC `6.4px`·모바일 `5.1px`로 매우 작음). 핵심 브랜드명은 반드시 로고·큰 제목 자리에 두고, 좌측 기준선(`x=56` 가로 / `x=52` 세로, 가로 우측 14% 비움)으로 정렬해 우측 고정 `#filterWrap` 간섭을 막는다.
3. **불량 커버·원본 문자 중복·브랜드 표기 검증:**
   - 흑화면(`#1316 MANFROTTO` `00→01`), 잘린 로고(`#1295 JUNG SAEM MOOL Black Cushion` `00→04`), 세로↔가로 극단 비율 불일치, 이미 인쇄 타이틀이 들어간 완성 포스터(`Poster`·`PAP` 등)는 같은 프로젝트의 무문자 클린 컷(`THUMB_SOURCE_OVERRIDES`)을 우선 지정하거나 중복 예외를 기록한다.
   - 동일 브랜드의 카테고리 간 표기(`K2 SAFETY` 등)를 단일화하고, 일반명·약어 등 미확정 브랜드명은 추측하지 않고 대표님 확인을 받는다.
4. **자동화 활성화 및 캐시 갱신·라이브 재검:**
   - `_auto_sync.py`의 `photo-thumb` 단계(`_gen_photo_thumbs.py`)는 `index.html`에 `const THUMB_VER = '1'`이 활성화되어 있으므로, 앞으로 `_사진재생폴더/_원본1000px 사진/`에 신규 프로젝트가 투입되면 `photo-worker` → `photo-gen` → `photo-inject` 직후 R2 `photo/thumbs/<id>.webp`가 없는 신규 프로젝트만 자동 생성·품질 검수·업로드한다(2026-12-31 17:08 `--dry-run` 확인: `total: 349, existing: 349, todo: 0`).
   - 썸네일을 추후 교체할 때는 `immutable` 1년 캐시 때문에 반드시 `THUMB_VER`를 올리고 4절의 `prepare-assets.mjs`·단위 시험·`wrangler deploy` 후 PC 1440px·모바일 390px 라이브 화면에서 새 썸네일 노출과 우측 `#filterWrap` 비간섭을 직접 확인한다.
