import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {
  assertPhotoPortfolioWebp,
  auditHtmlImages,
  auditLiveUrls,
  auditPhotoPortfolio,
  auditProjectsCatalog,
  extractPortfolioFolderCategory,
  findLiveCoverDuplicates,
} from './webp-guard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

test('current photo.nadaun.co HTML and all PROJECTS pass WebP/R2 guard with zero violations', async () => {
  const report = await auditPhotoPortfolio(root);
  assert.equal(report.ok, true, JSON.stringify(report.violations, null, 2));
  assert.ok(report.projects >= 300, `Expected >=300 projects, got ${report.projects}`);
  assert.ok(report.photos >= 6000, `Expected >=6000 photos, got ${report.photos}`);
  assert.ok(report.staticR2Urls.includes('https://media.nadaun.co/photo/nadaun_logo.webp'));
  assert.equal(report.categoryFolderMismatches.length, 0);
  assert.equal(report.violations.length, 0);
});

test('auditHtmlImages rejects PNG/JPEG <img> tags and external non-R2 hosts', () => {
  const badHtml = `
    <img src="images/nadaun_logo.png" alt="logo">
    <img src="https://media.nadaun.co/photo/portfolio/Corporate/a/00.jpg" alt="jpg">
    <img src="https://example.com/photo/00.webp" alt="external">
    <img src="https://media.nadaun.co/photo/nadaun_logo.webp" alt="ok">
    <img src="" alt="empty placeholder">
    <img src="\${src}" alt="js template">
  `;
  const report = auditHtmlImages(badHtml, 'index.html');
  assert.equal(report.total, 4);
  assert.equal(report.violations.length, 3);
  assert.match(report.violations[0].reason, /WebP 아닌 이미지/);
  assert.match(report.violations[1].reason, /WebP 아닌 이미지/);
  assert.match(report.violations[2].reason, /R2 공개 경로/);
});

test('auditProjectsCatalog validates both single-quoted and double-quoted PROJECTS entries', () => {
  const html = `
<script>
const PROJECTS = [
  { id:1, name:'Single Quote OK', category:'Corporate', year:'2026', cover:'images/portfolio/Corporate/a/00.webp', photos: imgs('Corporate/a', 2) },
  { id:2, name:"Double Quote OK", category:"Portrait", year:'2026', cover:'images/portfolio/Portrait/b/00.webp?v=2', photos: imgs("Portrait/b", 3) },
  { id:3, name:"Bad JPG Cover", category:"Corporate", year:'2026', cover:'images/portfolio/Corporate/c/00.jpg', photos: ['images/portfolio/Corporate/c/01.png'] }
];
</script>`;
  const report = auditProjectsCatalog(html, 'index.html');
  assert.equal(report.projects, 3);
  assert.equal(report.photos, 6);
  assert.equal(report.violations.length, 2);
  assert.match(report.violations[0].reason, /cover가 WebP가 아님/);
  assert.match(report.violations[1].reason, /photos 항목이 WebP가 아님/);
});

test('assertPhotoPortfolioWebp throws on deploy when non-WebP image is introduced', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'photo-webp-guard-'));
  try {
    await writeFile(
      path.join(tmpDir, 'index.html'),
      `<!doctype html><body><img src="images/nadaun_logo.png"><script>const PROJECTS = [\n  { id:1, name:'A', cover:'images/portfolio/Corporate/a/00.webp', photos: imgs('Corporate/a', 1) }\n];</script></body>`,
      'utf8',
    );
    await assert.rejects(
      () => assertPhotoPortfolioWebp(tmpDir),
      /Photo WebP guard failed \(1 violation\(s\)\)/,
    );
  } finally {
    await rm(tmpDir, {recursive: true, force: true});
  }
});

test('auditLiveUrls catches non-WebP Content-Type, missing Cache-Control, >500KB, and 404', async () => {
  const fakeResponses = {
    'https://media.nadaun.co/photo/ok.webp': new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Length': '42000',
      },
    }),
    'https://media.nadaun.co/photo/bad.jpg': new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'no-store',
        'Content-Length': '610000',
      },
    }),
    'https://media.nadaun.co/photo/missing.webp': new Response(null, {status: 404}),
  };
  const live = await auditLiveUrls(Object.keys(fakeResponses), {
    fetcher: async (url) => fakeResponses[url],
  });
  assert.equal(live.checked, 3);
  assert.equal(live.ok, false);
  assert.equal(live.failedCount, 2);
  const bad = live.failed.find((x) => x.url.endsWith('/bad.jpg'));
  assert.ok(bad.problems.some((p) => p.includes('Content-Type=image/jpeg')));
  assert.ok(bad.problems.some((p) => p.includes('Cache-Control=no-store')));
  assert.ok(bad.problems.some((p) => /^size=\d+KB>\d+KB$/.test(p)));
});

test('auditProjectsCatalog blocks duplicate project IDs and duplicate cover paths across Unicode/query forms', () => {
  const nfdCover = 'images/portfolio/Family/20250301_김성기/00.webp'.normalize('NFD');
  const html = `
<script>
const PROJECTS = [
  { id:1008, name:'KSG', category:'Family', year:'2024', cover:'images/portfolio/Family/20250301_김성기/00.webp', photos: imgs('Family/20250301_김성기', 1) },
  { id:1019, name:'KSG-DUP', category:'Family', year:'2025', cover:'${nfdCover}?v=2', photos: imgs('Family/20250301_김성기', 1) },
  { id:1008, name:'ID-DUP', category:'Portrait', year:'2025', cover:'images/portfolio/Portrait/a/00.webp', photos: imgs('Portrait/a', 1) }
];
</script>`;
  const report = auditProjectsCatalog(html, 'index.html');
  assert.equal(report.duplicateCoverPaths.length, 1);
  assert.equal(report.duplicateIds.length, 1);
  assert.equal(report.violations.length, 2);
  assert.match(report.violations[0].reason, /cover 경로 중복/);
  assert.match(report.violations[1].reason, /프로젝트 ID 중복/);
});

test('assertPhotoPortfolioWebp throws on deploy when duplicate cover path is introduced', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'photo-cover-dup-guard-'));
  try {
    await writeFile(
      path.join(tmpDir, 'index.html'),
      `<!doctype html><body><img src="https://media.nadaun.co/photo/nadaun_logo.webp"><script>const PROJECTS = [\n` +
        `  { id:1, name:'A', category:'Family', cover:'images/portfolio/Family/a/00.webp', photos: imgs('Family/a', 1) },\n` +
        `  { id:2, name:'B', category:'Family', cover:'images/portfolio/Family/a/00.webp', photos: imgs('Family/a', 1) }\n` +
        `];</script></body>`,
      'utf8',
    );
    await assert.rejects(
      () => assertPhotoPortfolioWebp(tmpDir),
      /cover 경로 중복/,
    );
  } finally {
    await rm(tmpDir, {recursive: true, force: true});
  }
});

test('findLiveCoverDuplicates detects identical R2 ETag across distinct cover URLs', async () => {
  const urlA = 'https://media.nadaun.co/photo/portfolio/Family/20240301_a/00.webp';
  const urlB = 'https://media.nadaun.co/photo/portfolio/Family/20250301_b/00.webp';
  const urlC = 'https://media.nadaun.co/photo/portfolio/Family/20260301_c/00.webp';
  const fakeResponses = {
    [urlA]: new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Length': '25962',
        ETag: '"800d66caf44e7d5ffeaf3708ebffa4bf"',
      },
    }),
    [urlB]: new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Length': '25962',
        ETag: 'W/"800D66CAF44E7D5FFEAF3708EBFFA4BF"',
      },
    }),
    [urlC]: new Response(null, {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Length': '31000',
        ETag: '"11111111111111111111111111111111"',
      },
    }),
  };
  const live = await auditLiveUrls([urlA, urlB, urlC], {
    fetcher: async (url) => fakeResponses[url],
  });
  assert.equal(live.ok, true);
  const dups = findLiveCoverDuplicates(live.results, [
    {id: 1008, name: 'KSG', category: 'Family', cover: 'images/portfolio/Family/20240301_a/00.webp', r2Url: urlA},
    {id: 1019, name: 'KSG', category: 'Family', cover: 'images/portfolio/Family/20250301_b/00.webp', r2Url: urlB},
    {id: 1020, name: 'OTHER', category: 'Family', cover: 'images/portfolio/Family/20260301_c/00.webp', r2Url: urlC},
  ]);
  assert.equal(dups.length, 1);
  assert.equal(dups[0].count, 2);
  assert.deepEqual(
    dups[0].projects.map((p) => p.id),
    [1008, 1019],
  );
});

test('auditProjectsCatalog blocks category/folder path mismatches, non-canonical categories, and missing category segments', () => {
  assert.equal(extractPortfolioFolderCategory('images/portfolio/Actor Profile/20221022_JULIE/00.webp'), 'Actor Profile');
  assert.equal(extractPortfolioFolderCategory('images/portfolio/pepsi-festa/00.webp'), '');
  const html = `
<script>
const PROJECTS = [
  { id:1179, name:"JULIE", category:"Actor Profile", year:'2022', cover:'images/portfolio/Business Profile/20221022_JULIE/00.webp', photos: imgs("Business Profile/20221022_JULIE", 4) },
  { id:1180, name:"MIXED", category:"Actor Profile", year:'2026', cover:'images/portfolio/Actor Profile/20260101_ok/00.webp', photos: imgs("Business Profile/20260101_ok", 2) },
  { id:1181, name:"FLAT", category:"Corporate", year:'2026', cover:'images/portfolio/flat-slug/00.webp', photos: imgs("flat-slug", 1) },
  { id:1182, name:"TYPO", category:"actor profile", year:'2026', cover:'images/portfolio/Actor Profile/20260102_typo/00.webp', photos: imgs("Actor Profile/20260102_typo", 1) }
];
</script>`;
  const report = auditProjectsCatalog(html, 'index.html');
  assert.equal(report.categoryFolderMismatches.length, 8);
  assert.ok(report.violations.some((v) => v.project === '1179:JULIE' && /Actor Profile≠Business Profile/.test(v.reason)));
  assert.ok(report.violations.some((v) => v.project === '1180:MIXED' && /photos 카테고리·폴더 경로 불일치/.test(v.reason)));
  assert.ok(report.violations.some((v) => v.project === '1181:FLAT' && /카테고리 폴더 누락/.test(v.reason)));
  assert.ok(report.violations.some((v) => v.project === '1182:TYPO' && /공식 카테고리가 아님/.test(v.reason)));

  // Legacy nadaun-portfolio.html flat slug paths without category folder stay allowed
  const legacyHtml = `<script>const PROJECTS = [\n  { id:0, name:'PEPSI', category:'Concert & Festival', year:'2024', cover:'images/portfolio/pepsi-festa/00.webp', photos: imgs('pepsi-festa', 2) }\n];</script>`;
  const legacyReport = auditProjectsCatalog(legacyHtml, 'nadaun-portfolio.html');
  assert.equal(legacyReport.violations.length, 0);
  assert.equal(legacyReport.categoryFolderMismatches.length, 0);
});

test('assertPhotoPortfolioWebp throws on deploy when category/folder path mismatch is introduced', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'photo-cat-mismatch-guard-'));
  try {
    await writeFile(
      path.join(tmpDir, 'index.html'),
      `<!doctype html><body><img src="https://media.nadaun.co/photo/nadaun_logo.webp"><script>const PROJECTS = [\n` +
        `  { id:1179, name:"JULIE", category:"Actor Profile", year:'2022', cover:'images/portfolio/Business Profile/20221022_JULIE/00.webp', photos: imgs("Business Profile/20221022_JULIE", 4) }\n` +
        `];</script></body>`,
      'utf8',
    );
    await assert.rejects(
      () => assertPhotoPortfolioWebp(tmpDir),
      /카테고리·폴더 경로 불일치 \(Actor Profile≠Business Profile\)/,
    );
  } finally {
    await rm(tmpDir, {recursive: true, force: true});
  }
});
