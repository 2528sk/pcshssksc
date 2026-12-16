// สร้างเว็บสำหรับ Vercel (รันอัตโนมัติทุกครั้งที่มี commit — ดู vercel.json)
//  - คัดลอกไฟล์ทั้งหมดไปที่ dist/
//  - สร้างไฟล์ HTML แยกทุกหน้า (/news, /leaders, /news/<ข่าว> ...) พร้อมชื่อหน้า คำอธิบาย และลิงก์หลักของหน้านั้น
//    ให้ Google เก็บได้ทีละหน้า และเวลาแชร์ลิงก์ใน LINE/Facebook ขึ้นชื่อข่าวกับรูปข่าว
//  - สร้าง sitemap.xml ใหม่ให้มีทุกหน้าและทุกข่าว
// GitHub Pages ไม่ใช้ไฟล์นี้ (ยังใช้ index.html เดิมแบบ #/news)
import fs from 'node:fs';
import path from 'node:path';

const SITE_URL = 'https://pcshssksc.vercel.app';
const OUT = 'dist';
const BUILD = String(process.env.VERCEL_GIT_COMMIT_SHA || Date.now().toString(36)).slice(0, 12);
const SKIP = new Set(['dist', 'cloudflare', 'node_modules', 'build.mjs', 'vercel.json', 'README.md']);
// หน้าที่ไม่ต้องให้ Google เก็บ
const NO_INDEX = new Set(['article', 'view', 'notfound']);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const strip = s => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const cut = (s, n = 160) => { s = strip(s); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const abs = u => !u ? '' : /^https?:\/\//i.test(u) ? u : SITE_URL + '/' + String(u).replace(/^\.?\//, '');

// ---------- 1) คัดลอกไฟล์ ----------
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT);
for (const name of fs.readdirSync('.')) {
  if (SKIP.has(name) || name.startsWith('.git') || name === '.vercel') continue;
  fs.cpSync(name, path.join(OUT, name), { recursive: true });
}

// ---------- 2) อ่านเนื้อหา ----------
const html = fs.readFileSync('index.html', 'utf8');
const content = JSON.parse(fs.readFileSync('content.json', 'utf8'));
const texts = content.text || {};
const brand = content.shortName || 'สภานักเรียน จภ.สระแก้ว';   // ต้องตรงกับ pageTitle() ใน index.html
const homeTitle = html.match(/<title>([^<]*)<\/title>/)[1];
const homeDesc = html.match(/<meta name="description" content="([^"]*)">/)[1];

// หน้าต่าง ๆ จาก <section class="page" data-page="..." data-title="...">
const pages = [];
const re = /<section class="page" data-page="([a-z-]+)" data-title="([^"]*)"[^>]*>([\s\S]*?)<\/section>/g;
for (let m; (m = re.exec(html));) {
  const [, page, title, body] = m;
  // คำอธิบาย = ย่อหน้าแรกของหน้า (ใช้ข้อความที่แก้ผ่านหน้าเว็บ ถ้ามี)
  const p = body.match(/<p\b([^>]*)>([\s\S]*?)<\/p>/);
  const key = p && (p[1].match(/data-edit="([^"]+)"/) || [])[1];
  const desc = p ? (key && texts[key] ? texts[key] : p[2]) : '';
  pages.push({ page, title, desc: cut(desc) });
}

// ---------- 3) ใส่หัวหน้าเว็บของแต่ละหน้า ----------
function setTag(doc, re, tag) { return re.test(doc) ? doc.replace(re, tag) : doc.replace('</head>', tag + '\n</head>'); }
function render({ urlPath, title, desc, image, type = 'website', noindex = false }) {
  const url = SITE_URL + (urlPath === '/' ? '/' : encodeURI(urlPath));
  let doc = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<base href="/" data-path-routing>\n<meta name="build" content="${BUILD}">`);
  doc = doc.replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  doc = setTag(doc, /<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`);
  doc = setTag(doc, /<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${esc(url)}">`);
  doc = setTag(doc, /<meta property="og:type" content="[^"]*">/, `<meta property="og:type" content="${type}">`);
  doc = setTag(doc, /<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${esc(title)}">`);
  doc = setTag(doc, /<meta property="og:description" content="[^"]*">/, `<meta property="og:description" content="${esc(desc)}">`);
  doc = setTag(doc, /<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${esc(url)}">`);
  if (image) {
    doc = setTag(doc, /<meta property="og:image" content="[^"]*">/, `<meta property="og:image" content="${esc(abs(image))}">`);
    doc = doc.replace(/<meta property="og:image:width" content="[^"]*">\n?/, '').replace(/<meta property="og:image:height" content="[^"]*">\n?/, '');
  }
  if (noindex) doc = doc.replace('</head>', '<meta name="robots" content="noindex">\n</head>');
  return doc;
}
function write(file, doc) {
  const f = path.join(OUT, file);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, doc);
}

const sitemap = [];
for (const p of pages) {
  if (p.page === 'home') {
    write('index.html', render({ urlPath: '/', title: homeTitle, desc: homeDesc }));
    sitemap.push({ loc: SITE_URL + '/', pri: '1.0' });
    continue;
  }
  if (NO_INDEX.has(p.page)) continue;
  if (p.page === 'clean' && content.cleanVisible !== 'แสดง') continue;   // ห้องเรียนสะอาดที่ซ่อนไว้: ไม่สร้างหน้า ไม่ใส่ใน sitemap
  write(p.page + '.html', render({ urlPath: '/' + p.page, title: `${p.title} | ${brand}`, desc: p.desc || `${p.title} — ${homeDesc}` }));
  sitemap.push({ loc: `${SITE_URL}/${p.page}`, pri: '0.7' });
}
// หน้าที่หาไม่เจอ (ใช้กับลิงก์ผิด) ไม่ต้องให้ Google เก็บ
write('404.html', render({ urlPath: '/', title: `ไม่พบหน้า | ${brand}`, desc: homeDesc, noindex: true }));

// ข่าวแต่ละเรื่อง: /news/<id>
let articles = 0;
for (const n of content.news || []) {
  if (!n || !n.id || /[\\/]/.test(n.id)) continue;
  const desc = cut(n.excerpt || n.body || n.title);
  write(`news/${n.id}.html`, render({ urlPath: `/news/${n.id}`, title: `${n.title} | ${brand}`, desc, image: n.image, type: 'article' }));
  sitemap.push({ loc: `${SITE_URL}/news/${encodeURI(n.id)}`, pri: '0.6', lastmod: /^\d{4}-\d{2}-\d{2}$/.test(n.date || '') ? n.date : '' });
  articles++;
}

// ---------- รุ่นของเว็บ: หน้าที่เปิดค้างไว้จะรู้ว่ามีอัปเดตแล้ว ----------
fs.writeFileSync(path.join(OUT, 'version.json'), JSON.stringify({ build: BUILD }));

// ---------- 4) sitemap.xml ----------
fs.writeFileSync(path.join(OUT, 'sitemap.xml'),
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  sitemap.map(u => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}<priority>${u.pri}</priority></url>`).join('\n') +
  '\n</urlset>\n');

console.log(`build: ${pages.length} หน้า, ข่าว ${articles} เรื่อง, sitemap ${sitemap.length} ลิงก์ → ${OUT}/`);
