# Cloudflare recovery package — nadaun-photo-portfolio

## 현재 상태 — 2026-12-19 (카테고리·폴더 경로 불일치 해소 및 5중 차단 보강)

- `#1179 JULIE`(`Actor Profile`≠`Business Profile`)의 R2 WebP 4장(`00.webp`~`03.webp`)을 기존 `Business Profile/20221022_JULIE/`·NAS 원본을 삭제·이동하지 않고 `photo/portfolio/Actor Profile/20221022_JULIE/`로 비파괴 복사하고 `_folder_category_full.json`·`_photo_worker.py` `UPLOAD_CATEGORY_OVERRIDES`·`index.html`을 일치시켜 라이브 카테고리·폴더 불일치 1건 → **0건**을 달성했다.
- `cloudflare/webp-guard.mjs`(배포 전 빌드 차단), `cloudflare/photo_webp_r2.py`(수동 R2 업로드 경로·`--category` 검증), `setup_portfolio.py`(공식 카테고리·단일 슬러그 검증), `_claude/jellyfin_proxy/_r2/_photo_cover_guard.py`·`_gen_photo_projects.py`·`_inject_projects.py`(20분 자동 동기화 우선 선택 및 불일치 주입 차단), `_private/operations/r2-photo-audit-20261216/r2_photo_audit.py`(--fail-on-mismatches)와 `../RUNBOOK.md`를 5중 차단 체계로 보강했다.

## 현재 상태 — 2026-12-18 (R2 WebP 고정 가드·로고 WebP 전환 + 대표 이미지 중복 차단 보강)

- 공개 HTML(`index.html`, `nadaun-portfolio.html`)의 브랜드 로고 `<img>` 14곳을 `images/nadaun_logo.png`(PNG 13.4KB)에서 R2 알파 무손실 WebP `https://media.nadaun.co/photo/nadaun_logo.webp`(2.3KB, -82.4%, `Cache-Control: public, max-age=31536000, immutable`)로 전환했다. 기존 `photo/nadaun_logo.png`는 하위 호환용으로 유지한다.
- `cloudflare/webp-guard.mjs`를 `cloudflare/prepare-assets.mjs`에 연결해, 배포 전 빌드 단계에서 공개 HTML `<img>` 및 전체 `PROJECTS`(349개 프로젝트 `cover`·`photos`)에 비-WebP·비-R2 경로·프로젝트 ID 중복·대표 이미지 경로 중복이 1건이라도 있으면 배포를 즉시 차단한다. `--live` 실행 시 R2 HEAD `ETag` 기반 대표 이미지 바이너리 중복도 전수 검출한다.
- R2 불변 WebP 업로드 도구 `cloudflare/photo_webp_r2.py`(배치 내 중복·기존 라이브 표지 ETag 충돌 사전 차단 포함), 로컬 압축·셋업 도구(`compress_photos.py`, `setup_portfolio.py`) 중복 차단, 단위·회귀 테스트(`cloudflare/webp-guard.test.mjs`, `cloudflare/test_photo_webp_r2.py`), 20분 자동 동기화 중복 차단(`_claude/jellyfin_proxy/_r2/_photo_cover_guard.py`, `_photo_once.py`, `_gen_photo_projects.py`, `_inject_projects.py`), 전수 점검기(`_private/operations/r2-photo-audit-20261216/r2_photo_audit.py` ETag 중복 리포트)와 운영 플레이북 `../RUNBOOK.md`를 보강했다.

## 현재 상태 — 2026-12-07

배포: NAS 원본 → GitHub `main` 커밋 294566a → Mac에서 `wrangler@4.107.0 deploy --config wrangler.jsonc --keep-vars`(Cloudflare 버전 `67569be3-2c07-4ab1-bd14-673b6badd129`). 사이트 점검 후속 수정(http→https 308·HSTS, 설명 80자 이내, 홈 공유 이미지 `/og-image.jpg` 1200×630, 문의 메일 james@nadaun.co, noscript 작품 목록, Worker가 만드는 작품 sitemap, 작품 페이지 ImageObject) 반영·라이브 확인. `index.html`·`services-guide.html`·`sitemap.xml`은 Worker를 거친다(정적 우회 목록에서 뺌). 자동 사진 동기화(`_auto_sync.py`)는 그대로이며 배포 때 `prepare-assets.mjs`가 sitemap 작품 목록을 다시 만든다. 기록 `_claude/logs/site-audit-20261207/fix_photo_video.md`.

## Current state — 2026-11-02 afternoon

Canonical URL: [https://photo.nadaun.co](https://photo.nadaun.co). Source: [NADAUNCOSET/nadaun-photo-portfolio](https://github.com/NADAUNCOSET/nadaun-photo-portfolio) from the existing NAS `_Site/nadaun-photo-portfolio` master. The Worker and canonical domain were deployed; home200 is verified. GitHub automatic deployment linking and each business feature are separate checks.

The current optimization keeps Worker handling as the default (`/*`) and bypasses it only for 22 exact approved static paths using negative patterns. Home `/`, `/index.html`, API, sharing/category queries, metadata, unknown and encoded paths retain Worker handling. The exact list is in [wrangler.jsonc](../wrangler.jsonc). The asset package adds a non-public `_headers` control file with the same nosniff, SAMEORIGIN and no-referrer headers; original payload bytes, media URLs and quality remain unchanged.

Prepare with `node cloudflare/prepare-assets.mjs`; run `node --test cloudflare/worker.test.mjs cloudflare/asset-delivery.test.mjs` (14 checks). `node cloudflare/asset-delivery-smoke.mjs <verified-wrangler-api-entry>` uses the installed Wrangler4.156.1 local runtime and production compatibility date2026-11-02 to test actual asset bypass, headers, private404, method guards and dynamic routes. Its test probe stays in ignored NAS logs and is never the production main. This optimization is awaiting the operator's remote deployment and live verification.

Contact delivery remains incomplete until the authorized sending credential is correctly bound and actual delivery is verified. GET405 and mocked validation tests do not establish a delivered email. Static delivery avoids Worker invocation only for the listed canonical assets; home/dynamic requests still use Worker quota. The actual account plan is unverified, and domain fees do not include unlimited Worker/R2 usage.

## Preparation snapshot — before deployment, preserved history

Prepared 2026-11-02 05:56:50 UTC. **Local package only; deployment and DNS are handled by the root operator.**

1. From the repository root, run `node cloudflare/prepare-assets.mjs` to regenerate the explicit public allowlist and asset hashes from the current NAS source.
2. Run `node --test cloudflare/worker.test.mjs` (currently 9 passed).
3. Use the existing pinned Wrangler **4.107.0** with root `wrangler.jsonc`; direct `WRANGLER_LOG_PATH` into this `cloudflare/logs` directory. The verified dry-run command, run from `cloudflare/`, is `wrangler deploy --config ../wrangler.jsonc --dry-run --outdir ./dry-run`.
4. Review target account/Worker inventory before a workers.dev preview deployment. No account ID, routes or custom domains are declared. Preserve existing Cloudflare resources and auth.
5. Verify the preview's actual navigation, category/query deep links, metadata, HEAD/redirects, original Cloudflare media and all private/source404s, then let the domain operator perform the approved production routing change.

Contact uses the original provider/template/recipient through a native Worker adapter. Bind the existing `RESEND_API_KEY` as a Worker secret using an authorized account workflow; no value belongs in config or frontend. Missing configuration returns503. Tests never sent a real message.

The asset directory is **cloudflare/public only**. Do not deploy the repository root. `asset-proof.json` records source→copy SHA256 and size. The runtime checks the generated public allowlist before asset serving. Existing media URLs stay on Cloudflare; no Vercel fallback is used.

Photo/video prepare scripts transform existing preview helper functions into Worker ESM: fs/vm source extraction occurs at build time only; the runtime includes the same public template/catalog/labels and node:crypto compatibility. Original helper/API files are unchanged by this package.

See `verification.json` for exact checks and remaining live-verification limits. No historical pages.dev/workers.dev frontend was evidenced by the scoped repository search; root account inventory remains authoritative.


## GitHub and Cloudflare Builds

Connect the existing GitHub main branch to the matching Cloudflare Worker. Build command: `node cloudflare/prepare-assets.mjs`. No npm install or frontend dependencies are required for these five static packages; the generator uses Node built-ins only (Node 24 tested). Wrangler root config declares the same build command, so a deployment regenerates the current public files and server-side preview data before bundling. The deployment environment supplies Wrangler.

Track only worker/prepare/contact-adapter source, tests, this README, root wrangler.jsonc and the related existing application source. Generated public files, helper modules, dry-run bundles, proofs, runtime state and logs remain on NAS and are ignored. Existing secret values are never in GitHub/config.

## Explicit HTML URL handling

Keep `assets.html_handling` set to `none`. Cloudflare default HTML handling redirects existing `.html` URLs to extensionless paths, which the closed public allowlist correctly rejects. The Worker maps only approved `/` internally to `/index.html`; it does not open arbitrary extensionless or private paths. After deployment, verify `/`, `/index.html`, and actual navigation such as wedding `/snap.html` and `/film.html` return200 without a redirect to an unapproved route; also recheck private/source404 and HEAD body0. Official behavior: https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/#disable-html-handling
