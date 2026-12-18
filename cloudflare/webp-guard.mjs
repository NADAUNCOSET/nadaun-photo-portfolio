import {readFile} from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

export const ALLOWED_MEDIA_ORIGIN = 'https://media.nadaun.co/';
export const PHOTO_MEDIA_PREFIX = 'https://media.nadaun.co/photo/';
export const ALLOWED_IMAGE_EXTS = new Set(['.webp', '.avif', '.svg', '.gif']);
export const MAX_IMAGE_BYTES = 500_000;
export const DEFAULT_HTML_FILES = ['index.html', 'nadaun-portfolio.html', 'services-guide.html'];
export const CANONICAL_PHOTO_CATEGORIES = new Set([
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
]);

const IMG_TAG_RE = /<img\b[^>]*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

function stripQueryHash(url) {
  return String(url || '').split('#')[0].split('?')[0];
}

function normalizeCoverKey(src) {
  return stripQueryHash(src).trim().replace(/^\/+/, '').normalize('NFC').toLowerCase();
}

export function extractPortfolioFolderCategory(src) {
  const clean = stripQueryHash(src).trim().normalize('NFC');
  const marker = 'portfolio/';
  const idx = clean.indexOf(marker);
  if (idx === -1) return '';
  const rel = clean.slice(idx + marker.length).replace(/^\/+/, '');
  const parts = rel.split('/').filter(Boolean);
  if (parts.length < 3) return '';
  try {
    return decodeURIComponent(parts[0]).normalize('NFC');
  } catch {
    return parts[0].normalize('NFC');
  }
}

function normalizeEtag(raw) {
  return String(raw || '')
    .trim()
    .replace(/^W\//i, '')
    .replace(/^"+|"+$/g, '')
    .toLowerCase();
}

function encodeR2Path(relPath) {
  return relPath
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

export function resolveR2PhotoUrl(src) {
  const clean = stripQueryHash(src).trim();
  if (clean.startsWith(ALLOWED_MEDIA_ORIGIN)) return clean;
  if (clean.startsWith('/images/')) {
    return PHOTO_MEDIA_PREFIX + encodeR2Path(clean.slice('/images/'.length));
  }
  if (clean.startsWith('images/')) {
    return PHOTO_MEDIA_PREFIX + encodeR2Path(clean.slice('images/'.length));
  }
  return null;
}

export function extractImgSources(html) {
  const sources = [];
  for (const match of String(html || '').matchAll(IMG_TAG_RE)) {
    const tag = match[0];
    const srcMatch = tag.match(SRC_ATTR_RE);
    if (!srcMatch) continue;
    const src = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim();
    if (!src || src.includes('${')) continue;
    sources.push(src);
  }
  return sources;
}

export function auditHtmlImages(html, fileName = 'unknown.html') {
  const sources = extractImgSources(html);
  const violations = [];
  const r2Urls = [];
  for (const src of sources) {
    const clean = stripQueryHash(src);
    const ext = path.posix.extname(clean).toLowerCase();
    const r2Url = resolveR2PhotoUrl(clean);
    if (!r2Url) {
      violations.push({
        file: fileName,
        src,
        reason: `R2 공개 경로(${ALLOWED_MEDIA_ORIGIN} 또는 images/)가 아님`,
      });
      continue;
    }
    if (!ALLOWED_IMAGE_EXTS.has(ext)) {
      violations.push({
        file: fileName,
        src,
        reason: `WebP 아닌 이미지(${ext || '확장자 없음'}) — 모든 <img src>는 .webp여야 함`,
      });
      continue;
    }
    r2Urls.push(r2Url);
  }
  return {file: fileName, total: sources.length, sources, r2Urls, violations};
}

export function parseProjectsFromHtml(html) {
  const match = String(html || '').match(/const PROJECTS = (\[[\s\S]*?\n\s*\]);/);
  if (!match) return null;
  const imgs = (folder, count) =>
    Array.from({length: Number(count) || 0}, (_, i) => `images/portfolio/${folder}/${String(i).padStart(2, '0')}.webp`);
  const imgsSpread = (folder, count) => {
    const n = Number(count) || 0;
    const third = Math.floor(n / 3);
    const order = [];
    for (let i = 0; i < third; i++) {
      order.push(i, i + third, i + third * 2);
    }
    for (let i = third * 3; i < n; i++) order.push(i);
    return order.map((i) => `images/portfolio/${folder}/${String(i).padStart(2, '0')}.webp`);
  };
  return vm.runInNewContext(`(${match[1]})`, {imgs, imgsSpread}, {timeout: 2000});
}

export function auditProjectsCatalog(html, fileName = 'index.html') {
  const projects = parseProjectsFromHtml(html);
  if (!Array.isArray(projects)) {
    return {
      file: fileName,
      projects: 0,
      photos: 0,
      coverUrls: [],
      coverEntries: [],
      photoUrls: [],
      duplicateIds: [],
      duplicateCoverPaths: [],
      categoryFolderMismatches: [],
      violations: [],
    };
  }
  const violations = [];
  const coverUrls = [];
  const coverEntries = [];
  const photoUrls = [];
  const seenIds = new Map();
  const seenCovers = new Map();
  const duplicateIds = [];
  const duplicateCoverPaths = [];
  const categoryFolderMismatches = [];
  const requireCategorizedPath = fileName === 'index.html';
  let photoCount = 0;

  for (const project of projects) {
    const label = `${project?.id ?? '?'}:${project?.name ?? 'unnamed'}`;
    const category = String(project?.category ?? '').trim().normalize('NFC');
    if (category && !CANONICAL_PHOTO_CATEGORIES.has(category)) {
      categoryFolderMismatches.push({
        id: project?.id ?? null,
        name: String(project?.name ?? 'unnamed'),
        category,
        folderCategory: '',
        field: 'category',
        src: category,
      });
      violations.push({
        file: fileName,
        project: label,
        src: category,
        reason: `공식 카테고리가 아님 (${category})`,
      });
    }

    if (project?.id !== undefined && project?.id !== null) {
      const idKey = String(project.id);
      if (seenIds.has(idKey)) {
        const first = seenIds.get(idKey);
        duplicateIds.push({id: project.id, first, duplicate: label});
        violations.push({
          file: fileName,
          project: label,
          src: `id:${project.id}`,
          reason: `프로젝트 ID 중복 (${first} ↔ ${label})`,
        });
      } else {
        seenIds.set(idKey, label);
      }
    }

    const cover = String(project?.cover || '').trim();
    const cleanCover = stripQueryHash(cover);
    const coverExt = path.posix.extname(cleanCover).toLowerCase();
    const coverR2 = resolveR2PhotoUrl(cleanCover);
    if (!coverR2 || !cleanCover.includes('portfolio/')) {
      violations.push({
        file: fileName,
        project: label,
        src: cover,
        reason: '프로젝트 cover가 R2 포트폴리오 경로(images/portfolio/...)가 아님',
      });
    } else if (coverExt !== '.webp') {
      violations.push({
        file: fileName,
        project: label,
        src: cover,
        reason: `프로젝트 cover가 WebP가 아님(${coverExt || '확장자 없음'})`,
      });
    } else {
      const coverFolderCat = extractPortfolioFolderCategory(cleanCover);
      if (category && requireCategorizedPath && !coverFolderCat) {
        categoryFolderMismatches.push({
          id: project?.id ?? null,
          name: String(project?.name ?? 'unnamed'),
          category,
          folderCategory: '',
          field: 'cover',
          src: cleanCover,
        });
        violations.push({
          file: fileName,
          project: label,
          src: cover,
          reason: `카테고리·폴더 경로 불일치 (cover 경로에 카테고리 폴더 누락, 기대: ${category})`,
        });
      } else if (category && coverFolderCat && coverFolderCat !== category) {
        categoryFolderMismatches.push({
          id: project?.id ?? null,
          name: String(project?.name ?? 'unnamed'),
          category,
          folderCategory: coverFolderCat,
          field: 'cover',
          src: cleanCover,
        });
        violations.push({
          file: fileName,
          project: label,
          src: cover,
          reason: `카테고리·폴더 경로 불일치 (${category}≠${coverFolderCat})`,
        });
      }
      const coverKey = normalizeCoverKey(cleanCover);
      if (seenCovers.has(coverKey)) {
        const first = seenCovers.get(coverKey);
        duplicateCoverPaths.push({cover: cleanCover, first: first.label, duplicate: label});
        violations.push({
          file: fileName,
          project: label,
          src: cover,
          reason: `프로젝트 cover 경로 중복 (${first.label} ↔ ${label})`,
        });
      } else {
        seenCovers.set(coverKey, {label, src: cleanCover});
      }
      coverUrls.push(coverR2);
      coverEntries.push({
        id: project?.id ?? null,
        name: String(project?.name ?? 'unnamed'),
        category,
        folderCategory: coverFolderCat,
        cover: cleanCover,
        r2Url: coverR2,
      });
    }

    const photos = Array.isArray(project?.photos) ? project.photos : [];
    photoCount += photos.length;
    const seenPhotoMismatchCats = new Set();
    for (const item of photos) {
      const src = String(item || '').trim();
      const clean = stripQueryHash(src);
      const ext = path.posix.extname(clean).toLowerCase();
      const r2 = resolveR2PhotoUrl(clean);
      if (!r2 || !clean.includes('portfolio/')) {
        violations.push({
          file: fileName,
          project: label,
          src,
          reason: '프로젝트 photos 항목이 R2 포트폴리오 경로가 아님',
        });
      } else if (ext !== '.webp') {
        violations.push({
          file: fileName,
          project: label,
          src,
          reason: `프로젝트 photos 항목이 WebP가 아님(${ext || '확장자 없음'})`,
        });
      } else {
        const photoFolderCat = extractPortfolioFolderCategory(clean);
        if (category && requireCategorizedPath && !photoFolderCat && !seenPhotoMismatchCats.has('__MISSING__')) {
          seenPhotoMismatchCats.add('__MISSING__');
          categoryFolderMismatches.push({
            id: project?.id ?? null,
            name: String(project?.name ?? 'unnamed'),
            category,
            folderCategory: '',
            field: 'photos',
            src: clean,
          });
          violations.push({
            file: fileName,
            project: label,
            src,
            reason: `photos 카테고리·폴더 경로 불일치 (카테고리 폴더 누락, 기대: ${category})`,
          });
        } else if (category && photoFolderCat && photoFolderCat !== category && !seenPhotoMismatchCats.has(photoFolderCat)) {
          seenPhotoMismatchCats.add(photoFolderCat);
          categoryFolderMismatches.push({
            id: project?.id ?? null,
            name: String(project?.name ?? 'unnamed'),
            category,
            folderCategory: photoFolderCat,
            field: 'photos',
            src: clean,
          });
          violations.push({
            file: fileName,
            project: label,
            src,
            reason: `photos 카테고리·폴더 경로 불일치 (${category}≠${photoFolderCat})`,
          });
        }
        photoUrls.push(r2);
      }
    }
  }

  return {
    file: fileName,
    projects: projects.length,
    photos: photoCount,
    coverUrls: [...new Set(coverUrls)],
    coverEntries,
    photoUrls: [...new Set(photoUrls)],
    duplicateIds,
    duplicateCoverPaths,
    categoryFolderMismatches,
    violations,
  };
}

export async function auditPhotoPortfolio(sourceDir, htmlFiles = DEFAULT_HTML_FILES) {
  const pages = [];
  const violations = [];
  const staticR2Urls = new Set();
  const coverUrls = new Set();
  const allPhotoUrls = new Set();
  const categoryFolderMismatches = [];
  let indexCoverEntries = [];
  let indexProjects = 0;
  let indexPhotos = 0;

  for (const name of htmlFiles) {
    const filePath = path.join(sourceDir, name);
    let html;
    try {
      html = await readFile(filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const imgReport = auditHtmlImages(html, name);
    const catalogReport = name === 'index.html' || name === 'nadaun-portfolio.html'
      ? auditProjectsCatalog(html, name)
      : {projects: 0, photos: 0, coverUrls: [], coverEntries: [], photoUrls: [], duplicateIds: [], duplicateCoverPaths: [], categoryFolderMismatches: [], violations: []};

    if (name === 'index.html') {
      indexProjects = catalogReport.projects;
      indexPhotos = catalogReport.photos;
      indexCoverEntries = catalogReport.coverEntries;
      for (const u of catalogReport.coverUrls) coverUrls.add(u);
      for (const u of catalogReport.photoUrls) allPhotoUrls.add(u);
    }
    for (const u of imgReport.r2Urls) staticR2Urls.add(u);
    categoryFolderMismatches.push(...catalogReport.categoryFolderMismatches);

    pages.push({
      file: name,
      imgTags: imgReport.total,
      projects: catalogReport.projects,
      photos: catalogReport.photos,
      duplicateIds: catalogReport.duplicateIds.length,
      duplicateCoverPaths: catalogReport.duplicateCoverPaths.length,
      categoryFolderMismatches: catalogReport.categoryFolderMismatches.length,
      violations: imgReport.violations.length + catalogReport.violations.length,
    });
    violations.push(...imgReport.violations, ...catalogReport.violations);
  }

  if (indexProjects === 0) {
    violations.push({
      file: 'index.html',
      src: 'PROJECTS',
      reason: 'index.html에서 PROJECTS 목록을 찾지 못함',
    });
  }

  return {
    pages,
    projects: indexProjects,
    photos: indexPhotos,
    staticR2Urls: [...staticR2Urls],
    coverUrls: [...coverUrls],
    coverEntries: indexCoverEntries,
    allPhotoUrls: [...new Set([...staticR2Urls, ...coverUrls, ...allPhotoUrls])],
    categoryFolderMismatches,
    violations,
    ok: violations.length === 0,
  };
}

export async function assertPhotoPortfolioWebp(sourceDir, htmlFiles = DEFAULT_HTML_FILES) {
  const result = await auditPhotoPortfolio(sourceDir, htmlFiles);
  if (!result.ok) {
    const preview = result.violations
      .slice(0, 10)
      .map((v) => `${v.file}${v.project ? ` [${v.project}]` : ''}: ${v.src} (${v.reason})`)
      .join('\n  - ');
    throw new Error(
      `Photo WebP guard failed (${result.violations.length} violation(s)):\n  - ${preview}`,
    );
  }
  return result;
}

async function headWithRetry(url, fetcher, retries = 2) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetcher(url, {
        method: 'HEAD',
        redirect: 'follow',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

export async function auditLiveUrls(
  urls,
  {maxBytes = MAX_IMAGE_BYTES, concurrency = 8, fetcher = globalThis.fetch} = {},
) {
  const unique = [...new Set(urls.map(stripQueryHash))];
  const results = new Array(unique.length);
  let cursor = 0;

  async function worker() {
    while (cursor < unique.length) {
      const idx = cursor++;
      const url = unique[idx];
      try {
        const res = await headWithRetry(url, fetcher);
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        const cacheControl = (res.headers.get('cache-control') || '').toLowerCase();
        const etag = normalizeEtag(res.headers.get('etag') || '');
        const bytes = Number.parseInt(res.headers.get('content-length') || '0', 10) || 0;
        const problems = [];
        if (res.status !== 200) problems.push(`HTTP ${res.status}`);
        if (!contentType.startsWith('image/') || !/(webp|avif|svg|gif)/.test(contentType)) {
          problems.push(`Content-Type=${contentType || 'missing'}`);
        }
        if (!cacheControl || cacheControl.includes('no-store') || !cacheControl.includes('max-age')) {
          problems.push(`Cache-Control=${cacheControl || 'missing'}`);
        }
        if (bytes > maxBytes) {
          problems.push(`size=${Math.round(bytes / 1024)}KB>${Math.round(maxBytes / 1024)}KB`);
        }
        results[idx] = {url, status: res.status, contentType, cacheControl, etag, bytes, problems};
      } catch (error) {
        results[idx] = {
          url,
          status: 0,
          contentType: '',
          cacheControl: '',
          etag: '',
          bytes: 0,
          problems: [String(error?.message || error)],
        };
      }
    }
  }

  await Promise.all(Array.from({length: Math.min(concurrency, unique.length || 1)}, () => worker()));
  const failed = results.filter((r) => r.problems.length > 0);
  const maxKb = results.reduce((m, r) => Math.max(m, Math.floor(r.bytes / 1024)), 0);
  return {
    checked: results.length,
    ok: failed.length === 0,
    failedCount: failed.length,
    maxKb,
    failed,
    results,
  };
}

export function findLiveCoverDuplicates(results, coverEntries = []) {
  const byUrl = new Map(results.map((r) => [stripQueryHash(r.url), r]));
  const byEtag = new Map();

  if (Array.isArray(coverEntries) && coverEntries.length > 0) {
    for (const entry of coverEntries) {
      const info = byUrl.get(stripQueryHash(entry.r2Url));
      if (!info || info.status !== 200 || !info.etag) continue;
      if (!byEtag.has(info.etag)) byEtag.set(info.etag, []);
      byEtag.get(info.etag).push({
        id: entry.id,
        name: entry.name,
        category: entry.category,
        cover: entry.cover,
        url: info.url,
        bytes: info.bytes,
      });
    }
  } else {
    for (const info of results) {
      if (!info || info.status !== 200 || !info.etag) continue;
      if (!byEtag.has(info.etag)) byEtag.set(info.etag, []);
      byEtag.get(info.etag).push({url: info.url, bytes: info.bytes});
    }
  }

  const groups = [];
  for (const [etag, items] of byEtag.entries()) {
    if (items.length > 1) {
      groups.push({
        etag,
        bytes: items[0].bytes || 0,
        count: items.length,
        projects: items,
      });
    }
  }
  return groups;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  const dirIdx = process.argv.indexOf('--dir');
  const sourceDir = dirIdx !== -1 && process.argv[dirIdx + 1]
    ? path.resolve(process.argv[dirIdx + 1])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const live = args.has('--live');
  const allPhotos = args.has('--all-photos');
  const failOnCoverDups = args.has('--fail-on-cover-dups');

  const staticReport = await auditPhotoPortfolio(sourceDir);
  let liveReport = null;
  let liveCoverDups = [];
  if (live) {
    const targets = allPhotos
      ? staticReport.allPhotoUrls
      : [...new Set([...staticReport.staticR2Urls, ...staticReport.coverUrls])];
    liveReport = await auditLiveUrls(targets);
    liveCoverDups = findLiveCoverDuplicates(liveReport.results, staticReport.coverEntries);
  }

  const summary = {
    sourceDir,
    staticOk: staticReport.ok,
    pages: staticReport.pages,
    projects: staticReport.projects,
    photos: staticReport.photos,
    staticR2Urls: staticReport.staticR2Urls,
    coverCount: staticReport.coverUrls.length,
    categoryFolderMismatchCount: staticReport.categoryFolderMismatches.length,
    categoryFolderMismatches: staticReport.categoryFolderMismatches,
    violations: staticReport.violations,
    live: liveReport
      ? {
          scope: allPhotos ? 'all-photos' : 'static-and-covers',
          checked: liveReport.checked,
          ok: liveReport.ok && (!failOnCoverDups || liveCoverDups.length === 0),
          failedCount: liveReport.failedCount,
          etagDuplicateCount: liveCoverDups.length,
          etagDuplicates: liveCoverDups,
          maxKb: liveReport.maxKb,
          failed: liveReport.failed.slice(0, 30),
        }
      : null,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!staticReport.ok || (liveReport && (!liveReport.ok || (failOnCoverDups && liveCoverDups.length > 0)))) {
    process.exitCode = 1;
  }
}
