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

function preloadUrl(project, isProjectPage = false) {
  if (isProjectPage) {
    const cover = new URL(project.cover, SITE + '/');
    return cover.pathname + cover.search;
  }
  const match = template.match(/const THUMB_VER = '([^']+)'/);
  return match ? `/images/thumbs/${project.id}.webp?v=${encodeURIComponent(match[1])}` : coverUrl(project);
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
const CATEGORY_SEO = {
  Corporate: {
    title: '기업 행사·이벤트 사진 촬영 | Corporate · 나다운 프로젝트',
    description: '기업 행사·세미나·컨퍼런스·종무식·신년회·창립기념식 등 나다운 프로젝트의 기업 전용 사진 포트폴리오를 확인하세요.',
    intro: '나다운 프로젝트(NADAUN PROJECT)의 기업 전용 사진 촬영 포트폴리오입니다. 컨퍼런스, 세미나, 시무식·종무식, 신년회, 창립기념식, VIP 브랜드 이벤트 현장 기록 작업을 확인하세요.',
    keywords: ['기업 전용 사진 촬영', '기업행사 사진 촬영', '기업 이벤트 사진 촬영', '컨퍼런스 사진 촬영', '세미나 사진', '종무식 사진 촬영', '신년회 사진 촬영', '창립기념식 사진', '기업 스케치 사진', '나다운 프로젝트'],
  },
  'External Event': {
    title: '브랜드 행사·팝업·외부 이벤트 사진 촬영 | External Event · 나다운 프로젝트',
    description: '브랜드 팝업, 오프라인 프로모션, VIP·외부 행사 현장 스케치 등 나다운 프로젝트의 이벤트 사진을 확인하세요.',
    intro: '브랜드 팝업 스토어, 공간·오프라인 프로모션, 외부 행사 현장 스케치 포트폴리오입니다.',
    keywords: ['브랜드 행사 사진', '팝업스토어 촬영', '외부 이벤트 사진', '행사 스케치 촬영', '나다운 프로젝트'],
  },
  'Concert & Festival': {
    title: '연예인·콘서트·페스티벌 촬영 전문 | Concert & Festival · 나다운 프로젝트',
    description: '연예인·아티스트 콘서트, 페스티벌, 공연 무대 스케치 등 나다운 프로젝트의 현장 사진 포트폴리오를 확인하세요.',
    intro: '연예인·아티스트 콘서트, 대형 페스티벌, 무대·백스테이지 현장 스케치 사진 포트폴리오입니다.',
    keywords: ['연예인 촬영 전문', '콘서트 촬영', '페스티벌 사진 촬영', '아티스트 공연 스케치', '나다운 프로젝트'],
  },
  Editorial: {
    title: '연예인·브랜드 화보·지면광고 촬영 | Editorial · 나다운 프로젝트',
    description: '연예인·모델 화보, 브랜드 캠페인, 지면광고 등 나다운 프로젝트의 Editorial 사진 포트폴리오를 확인하세요.',
    intro: '연예인·아티스트·모델 화보, 브랜드 캠페인, 지면광고 촬영 포트폴리오입니다.',
    keywords: ['연예인 화보 촬영', '지면광고 촬영', '브랜드 캠페인 사진', '에디토리얼 촬영', '나다운 프로젝트'],
  },
  Collaboration: {
    title: '연예인·브랜드 콜라보레이션 촬영 | Collaboration · 나다운 프로젝트',
    description: '뷰티·패션 브랜드와 아티스트가 함께한 나다운 프로젝트의 콜라보레이션 화보·캠페인 사진을 확인하세요.',
    intro: '뷰티·패션 브랜드와 아티스트 협업 화보 및 캠페인 사진 포트폴리오입니다.',
    keywords: ['브랜드 콜라보 촬영', '뷰티 화보 촬영', '연예인 광고 사진', '캠페인 사진', '나다운 프로젝트'],
  },
  Poster: {
    title: '연예인·광고 포스터 촬영 전문 | Poster · 나다운 프로젝트',
    description: '광고 키비주얼, 캠페인 포스터, 연예인·공연 포스터 등 나다운 프로젝트의 포스터 사진 작업을 확인하세요.',
    intro: '광고 키비주얼, 브랜드 캠페인 포스터, 아티스트·공연 포스터 촬영 포트폴리오입니다.',
    keywords: ['포스터 촬영', '광고 키비주얼 촬영', '연예인 포스터 촬영', '공연 포스터 사진', '나다운 프로젝트'],
  },
  Lookbook: {
    title: '패션 룩북·브랜드 의류 화보 촬영 | Lookbook · 나다운 프로젝트',
    description: '패션 브랜드 시즌 룩북·의류 화보 등 나다운 프로젝트의 Lookbook 사진 포트폴리오를 확인하세요.',
    intro: '패션 브랜드 시즌 룩북 및 의류 컬렉션 촬영 포트폴리오입니다.',
    keywords: ['룩북 촬영', '패션 화보 촬영', '의류 브랜드 촬영', '나다운 프로젝트'],
  },
  Magazine: {
    title: '매거진 화보·인물 에디토리얼 촬영 | Magazine · 나다운 프로젝트',
    description: '매거진 에디토리얼과 인물 화보 등 나다운 프로젝트의 Magazine 사진 포트폴리오를 확인하세요.',
    intro: '매거진 화보와 아티스트·인물 에디토리얼 촬영 포트폴리오입니다.',
    keywords: ['매거진 화보 촬영', '인물 에디토리얼', '연예인 화보', '나다운 프로젝트'],
  },
  Portrait: {
    title: '인물·아티스트 포트레이트 사진 촬영 | Portrait · 나다운 프로젝트',
    description: '인물·아티스트 포트레이트 화보와 스튜디오 촬영 등 나다운 프로젝트의 Portrait 사진을 확인하세요.',
    intro: '인물과 아티스트의 표정·조명 톤을 살린 포트레이트 사진 포트폴리오입니다.',
    keywords: ['인물 사진 촬영', '포트레이트 촬영', '연예인 프로필', '스튜디오 인물 촬영', '나다운 프로젝트'],
  },
  'Actor Profile': {
    title: '배우·연예인 프로필 사진 촬영 전문 | Actor Profile · 나다운 프로젝트',
    description: '배우·연예인·아티스트를 위한 프로필 사진 촬영 포트폴리오를 나다운 프로젝트에서 확인하세요.',
    intro: '배우·연예인·아티스트 오디션과 소속사 프로필용 인물 사진 포트폴리오입니다.',
    keywords: ['배우 프로필 촬영', '연예인 프로필 사진', '아티스트 프로필', '엔터테인먼트 프로필', '나다운 프로젝트'],
  },
  'Business Profile': {
    title: '기업 임원·비즈니스 프로필 사진 촬영 | Business Profile · 나다운 프로젝트',
    description: '기업 임원·대표자·전문직 비즈니스 프로필 사진 촬영 포트폴리오를 나다운 프로젝트에서 확인하세요.',
    intro: '기업 임원, 대표자, 연사, 전문직을 위한 비즈니스 프로필 사진 포트폴리오입니다.',
    keywords: ['비즈니스 프로필 사진', '기업 임원 프로필', '대표자 프로필 촬영', '회사 프로필 사진', '나다운 프로젝트'],
  },
  'COMPANY PROFILE': {
    title: '기업 단체·임직원·회사 프로필 사진 촬영 | COMPANY PROFILE · 나다운 프로젝트',
    description: '기업 단체 사진, 임직원 팀 프로필, 회사 소개용 사진 포트폴리오를 나다운 프로젝트에서 확인하세요.',
    intro: '기업 팀·임직원 단체 프로필과 회사 소개용 사진 촬영 포트폴리오입니다.',
    keywords: ['기업 프로필 촬영', '임직원 단체 사진', '회사 소개 사진', '기업 전용 사진 촬영', '나다운 프로젝트'],
  },
  Couple: {
    title: '커플 스냅·스튜디오 사진 촬영 | Couple · 나다운 프로젝트',
    description: '자연스러운 감정과 구도를 담은 나다운 프로젝트의 커플 스냅·스튜디오 사진 포트폴리오를 확인하세요.',
    intro: '커플 스냅과 스튜디오 인물 사진 포트폴리오입니다.',
    keywords: ['커플 사진 촬영', '커플 스냅', '나다운 프로젝트'],
  },
  Family: {
    title: '가족사진 촬영 포트폴리오 | Family · 나다운 프로젝트',
    description: '세대별 구도와 인물 표정을 살린 나다운 프로젝트의 가족사진 포트폴리오를 확인하세요.',
    intro: '세대별 구도와 표정을 기록한 가족사진 포트폴리오입니다.',
    keywords: ['가족사진 촬영', '스튜디오 가족사진', '나다운 프로젝트'],
  },
};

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
function noscriptWorks(list, heading, intro = '') {
  const lead = intro ? `<p>${escapeHtml(intro)}</p>` : '';
  const items = list.map(item => `<li><a href="${escapeHtml(workUrl(item))}">${escapeHtml(item.name)} · ${escapeHtml(item.category)}</a></li>`).join('');
  return `<noscript><style>#loader{display:none!important}.nd-noscript-works{position:relative;z-index:9999;padding:96px 24px 48px;background:#1a1a1a;color:#F5F4F0;font:14px/1.7 'Pretendard',sans-serif}.nd-noscript-works a{color:inherit}.nd-noscript-works ul{list-style:none;columns:2 280px;margin:16px 0}</style><section class="nd-noscript-works" aria-label="${escapeHtml(heading)}"><h2>${escapeHtml(heading)}</h2>${lead}<ul>${items}</ul><p>촬영 안내 <a href="/services-guide.html">분야별 안내 보기</a> · 문의 <a href="mailto:james@nadaun.co">james@nadaun.co</a></p></section></noscript>`;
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
  const catSeo = category ? CATEGORY_SEO[category] : null;
  const title = project ? `${project.name} · ${project.category} | NADAUN PROJECT` : catSeo ? catSeo.title : category ? `${category} | 나다운 프로젝트 사진 포트폴리오` : template.match(/<title>(.*?)<\/title>/)[1];
  const description = project ? projectDescription(project) : catSeo ? fitDescription(catSeo.description, '') : category ? fitDescription(`나다운 프로젝트의 ${category} 사진 작업을 모았습니다.`, '') : template.match(/<meta name="description" content="([^"]+)"/)[1];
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
  const listed = category ? projects.filter(item => item.category === category) : projects;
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
  } else if (category) {
    extra.push(jsonLd({'@context':'https://schema.org', '@type':'CollectionPage', url:url.href, name:title, description,
      inLanguage:'ko-KR', ...(catSeo ? {keywords:catSeo.keywords} : {}), numberOfItems:listed.length,
      isPartOf:{'@id':SITE + '/#website'}, creator:ORGANIZATION}));
  }
  html = html.replace(/(<link rel="canonical" href=")[^"]*(")/, (_, before, after) => before + escapeHtml(url.href) + after)
    .replace(/\s*<meta property="og:image:(?:width|height|type|alt)"[^>]*>/g, '')
    .replace(/(<link rel="preload" as="image" type="image\/webp" href=")[^"]*(")/, (_, before, after) => before + escapeHtml(preloadUrl(representative, Boolean(project))) + after)
    .replace('</head>', () => '  ' + extra.join('\n  ') + '\n</head>');
  html = html.replace(/<body>/, () => '<body>\n' + noscriptWorks(listed, category ? `${category} 사진 작품` : '사진 작품 목록', catSeo ? catSeo.intro : ''));
  return {html, image, title, url:url.href, representative, category};
}

module.exports = {renderPreview, projectById, coverUrl, sitemapEntries};
