const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createHash} = require('node:crypto');

const SITE = 'https://photo.nadaun.co';
const template = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');

// Read the deployed, trusted source only. Request data never enters the VM.
// The existing photo sync keeps PROJECTS current, so there is no second catalog to maintain.
function sourceValue(name, pattern, helpers = {}) {
  const match = template.match(pattern);
  if (!match) throw new Error('Missing photo source: ' + name);
  return vm.runInNewContext('(' + match[1] + ')', helpers, {timeout:1000});
}
const projects = sourceValue('PROJECTS', /const PROJECTS = (\[[\s\S]*?\n\]);/, {imgs:()=>[], imgsSpread:()=>[]});
const slugs = sourceValue('PHOTO_CATEGORY_SLUGS', /const PHOTO_CATEGORY_SLUGS = (\{[\s\S]*?\n\});/);
const categories = new Map(Object.entries(slugs).map(([category, slug]) => [slug, category]));
const byId = new Map(projects.map(project => [String(project.id), project]));

function projectById(id) {
  return typeof id === 'string' && /^\d+$/.test(id) ? byId.get(id) : undefined;
}

function coverUrl(project) {
  const cover = new URL(project.cover, SITE + '/');
  if (cover.origin !== SITE || !cover.pathname.startsWith('/images/portfolio/')) throw new Error('Unexpected photo cover');
  return 'https://media.nadaun.co/photo/' + cover.pathname.slice('/images/'.length)
    .split('/').map(segment => encodeURIComponent(decodeURIComponent(segment))).join('/') + cover.search;
}

function imageUrl(project) {
  const version = createHash('sha256').update(project.cover).digest('hex').slice(0,12);
  return `${SITE}/share-image/${project.id}.webp?v=${version}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}

const HOME_IMAGE = {url:SITE + '/og-image.jpg', width:1200, height:630, type:'image/jpeg', alt:'나다운 프로젝트 사진 포트폴리오'};
const ORGANIZATION = {'@type':'Organization', '@id':'https://collective.nadaun.co/#organization', name:'NADAUN PROJECT', url:'https://collective.nadaun.co/'};

function workUrl(project) {
  return SITE + '/?project=' + project.id;
}

// Keep search descriptions as one natural sentence within 80 characters.
function fitDescription(lead, tail) {
  const limit = 80;
  let text = lead + tail;
  if (text.length <= limit) return text;
  const room = Math.max(8, limit - tail.length - 1);
  return lead.slice(0, room).trimEnd() + '…' + tail;
}

function projectDescription(project) {
  const year = /^\d{4}$/.test(project.year) ? `${project.year}년에 ` : '';
  return fitDescription(project.name, ` — 나다운 프로젝트가 ${year}촬영한 ${project.category} 사진을 포트폴리오에서 확인하세요.`);
}

function jsonLd(value) {
  return '<script type="application/ld+json">' + JSON.stringify(value).replace(/</g, '\\u003c') + '</script>';
}

// The same work names the script shows on screen, for visitors and crawlers without JavaScript.
function noscriptWorks(list, heading) {
  const items = list.map(item => `<li><a href="${escapeHtml(workUrl(item))}">${escapeHtml(item.name)} · ${escapeHtml(item.category)}</a></li>`).join('');
  return `<noscript><style>#loader{display:none!important}.nd-noscript-works{position:relative;z-index:9999;padding:96px 24px 48px;background:#1a1a1a;color:#F5F4F0;font:14px/1.7 'Pretendard',sans-serif}.nd-noscript-works a{color:inherit}.nd-noscript-works ul{list-style:none;columns:2 280px;margin:16px 0}</style><section class="nd-noscript-works" aria-label="${escapeHtml(heading)}"><h2>${escapeHtml(heading)}</h2><ul>${items}</ul><p>문의 <a href="mailto:james@nadaun.co">james@nadaun.co</a></p></section></noscript>`;
}

function sitemapEntries() {
  return projects.map(project => `<url><loc>${escapeHtml(workUrl(project))}</loc></url>`).join('\n');
}

function renderPreview(slug = '', id, revision) {
  if (slug && !categories.has(slug)) return null;
  const category = categories.get(slug);
  const project = projectById(id);
  const representative = project || projects.find(item => !category || item.category === category);
  if (!representative) return null;
  const url = new URL('/' + slug, SITE);
  if (project) url.searchParams.set('project', String(project.id));
  if (revision === '2') url.searchParams.set('s', revision);
  const home = !project && !category;
  const title = project ? `${project.name} · ${project.category} | NADAUN PROJECT` : category ? `${category} | 나다운 프로젝트 사진 포트폴리오` : template.match(/<title>(.*?)<\/title>/)[1];
  const description = project ? projectDescription(project) : category ? fitDescription(`나다운 프로젝트의 ${category} 사진 작업을 모았습니다.`, '') : template.match(/<meta name="description" content="([^"]+)"/)[1];
  const image = home ? HOME_IMAGE.url : imageUrl(representative);
  const alt = home ? HOME_IMAGE.alt : `${representative.name} · ${representative.category} — NADAUN Photography`;
  let html = template.replace(/<title>[\s\S]*?<\/title>/, () => '<title>' + escapeHtml(title) + '</title>');
  const values = {
    description, 'og:title':title, 'og:description':description, 'og:url':url.href, 'og:image':image,
    'twitter:title':title, 'twitter:description':description, 'twitter:image':image,
  };
  for (const [key, value] of Object.entries(values)) {
    const pattern = new RegExp('(<meta (?:name|property)="' + key + '" content=")[^"]*(")');
    html = html.replace(pattern, (_, before, after) => before + escapeHtml(value) + after);
  }
  const extra = [];
  if (home) {
    extra.push(`<meta property="og:image:width" content="${HOME_IMAGE.width}">`, `<meta property="og:image:height" content="${HOME_IMAGE.height}">`, `<meta property="og:image:type" content="${HOME_IMAGE.type}">`);
  } else {
    extra.push('<meta property="og:image:type" content="image/webp">');
  }
  extra.push(`<meta property="og:image:alt" content="${escapeHtml(alt)}">`, `<meta name="twitter:image:alt" content="${escapeHtml(alt)}">`);
  if (project) {
    extra.push(jsonLd({'@context':'https://schema.org', '@type':'ImageObject', name:project.name, contentUrl:imageUrl(project),
      url:workUrl(project), genre:project.category, creator:ORGANIZATION}));
  }
  html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, (_, before, after) => before + escapeHtml(url.href) + after)
    .replace(/\s*<meta property="og:image:(?:width|height|type|alt)"[^>]*>/g, '')
    .replace(/(<link rel="preload" as="image" type="image\/webp" href=")[^"]*(")/, (_, before, after) => before + escapeHtml(coverUrl(representative)) + after)
    .replace('</head>', () => '  ' + extra.join('\n  ') + '\n</head>');
  const listed = category ? projects.filter(item => item.category === category) : projects;
  html = html.replace(/<body>/, () => '<body>\n' + noscriptWorks(listed, category ? `${category} 사진 작품` : '사진 작품 목록'));
  return {html, image, title, url:url.href, representative, category};
}

module.exports = {renderPreview, projectById, coverUrl, sitemapEntries};
