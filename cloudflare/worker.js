/**
 * ตัวกลางของเว็บสภานักเรียน PCSHSSK บน Cloudflare Workers
 * ------------------------------------------------------------------
 * • ระบบรับสรุป “ทุกสรุปมีค่า”: รับไฟล์ PDF / รูปภาพ แล้วเก็บลง GitHub repo แบบส่วนตัว (private)
 *   คนทั่วไปมองไม่เห็นไฟล์ จนกว่าผู้ดูแลเว็บจะเปิด “แสดงบนเว็บ”
 * • กล่องข้อเสนอแนะ: รับข้อความ (+ รูปประกอบ) เก็บใน repo ส่วนตัวเดียวกัน
 *   และให้นักเรียนใช้รหัสติดตามเช็กสถานะเรื่องที่ส่งได้
 *
 * ทำไมต้องมีตัวกลาง: การเขียนไฟล์ลง GitHub ต้องใช้โทเคน ถ้าใส่โทเคนไว้ในหน้าเว็บ
 * ใครก็ขโมยไปใช้ได้ ตัวกลางนี้เก็บโทเคนเป็นความลับใน Cloudflare แทน
 *
 * วิธีติดตั้ง (ดูแบบละเอียดใน README.md ของเว็บ)
 *  1) ตรวจสามบรรทัดด้านล่าง (REPO, BRANCH, ALLOWED_ORIGINS)
 *  2) วางโค้ดนี้ใน Cloudflare → Workers & Pages → Worker → Edit code → Deploy
 *  3) Settings → Variables and Secrets → Add → Type: Secret
 *       Name: GITHUB_TOKEN   Value: โทเคน GitHub ที่เข้าได้เฉพาะ repo ด้านล่าง (Contents: Read and write)
 *  4) คัดลอกลิงก์ .workers.dev ไปใส่ในเว็บ: จัดการเว็บไซต์ → ทุกสรุปมีค่า → ลิงก์ระบบรับสรุป
 *
 * Worker นี้เชื่อมกับ GitHub แล้ว (Settings → Builds, Root directory: cloudflare)
 * แก้ไฟล์นี้ใน repo แล้ว Cloudflare จะ Deploy ให้อัตโนมัติ ไม่ต้องคัดลอกไปวางเอง
 */

// ▼▼▼ ตรวจให้ตรงกับของสภา ▼▼▼
const REPO = '2528sk/pcshssksc-inbox';                 // repo ส่วนตัวที่ใช้เก็บสรุป (เจ้าของ/ชื่อ repo)
const BRANCH = 'main';
const ALLOWED_ORIGINS = ['https://2528sk.github.io'];  // เว็บที่อนุญาตให้ส่งไฟล์เข้ามา
// เว็บเดียวกันที่ขึ้นบน Vercel: pcshssksc.vercel.app และลิงก์พรีวิว pcshssksc-xxxx.vercel.app
const ALLOWED_ORIGIN_PATTERNS = [/^https:\/\/pcshssksc(-[a-z0-9-]+)?\.vercel\.app$/];
// ถ้าต่อโดเมนของตัวเองภายหลัง (เช่น https://sc.example.com) ให้เพิ่มลงใน ALLOWED_ORIGINS ด้านบน
// ▲▲▲ ------------------------ ▲▲▲
const isAllowedOrigin = o => ALLOWED_ORIGINS.includes(o) || ALLOWED_ORIGIN_PATTERNS.some(re => re.test(o));

const MAX_FILES = 10;
const MAX_BYTES = 10 * 1024 * 1024;   // ขนาดไฟล์รวมต่อการส่งหนึ่งครั้ง (10 MB)
const TYPES = ['สรุปเนื้อหา', 'แนวข้อสอบ', 'โครงงาน', 'นวัตกรรม'];
const LEVELS = ['ม.1', 'ม.2', 'ม.3', 'ม.4', 'ม.5', 'ม.6'];
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic' };
const FB_CATS = ['ไอเดีย', 'แจ้งปัญหา', 'ชื่นชม', 'อื่น ๆ'];
const FB_MAX_FILES = 3;
const VERSION = 7;
const te = new TextEncoder();

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = isAllowedOrigin(origin);
    const cors = allowed ? {
      'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400'
    } : { 'Access-Control-Allow-Origin': '*' };
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors } });
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    if (request.method === 'GET' && url.pathname === '/track') {
      if (!env.GITHUB_TOKEN) return json(fail('not-ready'));
      try { return json(await track(url, env)); } catch (e) { return json(fail(e.code || 'server')); }
    }
    if (request.method === 'GET' && url.pathname === '/clean') {
      try { return json(await cleanFromDoc(url, env)); } catch (e) { return json(fail('doc-format', String((e && e.message) || e))); }
    }
    if (request.method === 'GET') {
      const info = { ok: true, app: 'pcshssk-inbox', v: VERSION, repo: REPO, branch: BRANCH };
      if (url.searchParams.has('check')) info.check = await selfCheck(env);
      return json(info);
    }
    if (request.method !== 'POST') return json(fail('bad-request'), 405);
    if (!allowed) return json(fail('bad-origin'), 403);
    if (!env.GITHUB_TOKEN) return json(fail('not-ready'));
    try {
      if (url.pathname === '/file') return json(await putFile(request, url, env));
      if (url.pathname === '/finish') return json(await finish(request, env));
      if (url.pathname === '/feedback') return json(await feedback(request, env));
      return json(fail('bad-request'), 404);
    } catch (e) {
      return json(fail(e.code || 'server', e.detail || String((e && e.message) || e)));
    }
  }
};

/* ---------- 1) รับไฟล์ทีละไฟล์ (เนื้อไฟล์เป็น base64) แล้วส่งต่อเข้า GitHub แบบไหลผ่าน ---------- */
async function putFile(request, url, env) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (!len || !request.body) return fail('no-files');
  if (len > Math.ceil(MAX_BYTES / 3) * 4 + 8) return fail('too-large');

  // อ่านต้นไฟล์มาตรวจว่าเป็น PDF หรือรูปภาพจริง
  const reader = request.body.getReader();
  let head = new Uint8Array(0);
  while (head.length < 64) {
    const { done, value } = await reader.read();
    if (done) break;
    head = concat(head, value);
  }
  const lead = String.fromCharCode(...head.subarray(0, 64));
  const take = lead.slice(0, lead.length - (lead.length % 4));
  if (take.length < 8 || /[^A-Za-z0-9+/=]/.test(take)) return fail('bad-file');
  let mime;
  try { mime = sniff(atob(take)); } catch (e) { return fail('bad-file'); }
  if (!mime) return fail('bad-file');

  const pre = te.encode('{"encoding":"base64","content":"'), post = te.encode('"}');
  const { readable, writable } = new FixedLengthStream(pre.length + len + post.length);
  const pump = (async () => {
    const w = writable.getWriter();
    await w.write(pre);
    await w.write(head);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      await w.write(value);
    }
    await w.write(post);
    await w.close();
  })();
  pump.catch(() => {});
  let res;
  try { res = await fetch(`https://api.github.com/repos/${REPO}/git/blobs`, { method: 'POST', headers: ghHeaders(env, true), body: readable, duplex: 'half' }); }
  catch (e) { reader.cancel().catch(() => {}); throw err('github-network', String(e)); }
  if (!res.ok) { reader.cancel().catch(() => {}); throw ghErr(res.status, res.status === 422 ? 'bad-file' : null); }
  try { await pump; } catch (e) { return fail('bad-file'); }
  const { sha } = await res.json();
  const size = Math.floor(len * 3 / 4);
  return { ok: true, sha, mime, size, sig: await sign(env, `${sha}|${mime}|${size}`) };
}

/* ---------- 2) บันทึกข้อมูลสรุป + ไฟล์ทั้งหมดเป็น commit เดียวใน repo ส่วนตัว ---------- */
async function finish(request, env) {
  if (Number(request.headers.get('Content-Length') || 0) > 64 * 1024) return fail('bad-request');
  let r;
  try { r = JSON.parse(await request.text()); } catch (e) { return fail('bad-request'); }
  if (r.website) return { ok: true, id: 'ok' };   // ช่องลับกันบอต

  const meta = {
    v: VERSION,
    at: new Date().toISOString(),
    name: clean(r.name, 80),
    grade: clean(r.grade, 20),
    title: clean(r.title, 150),
    subject: clean(r.subject, 60),
    type: TYPES.includes(r.type) ? r.type : TYPES[0],
    level: LEVELS.includes(r.level) ? r.level : '',
    note: clean(r.note, 1000, true),
    link: cleanLink(r.link),
    files: []
  };
  if (!meta.name || !meta.title) return fail('missing');
  const files = Array.isArray(r.files) ? r.files : [];
  if (!files.length && !meta.link) return fail('no-files');
  if (files.length > MAX_FILES) return fail('too-many-files');
  let total = 0;
  for (const f of files) {
    if (!f || !/^[0-9a-f]{40,64}$/.test(f.sha) || !EXT[f.mime] || !(f.size > 0)) return fail('bad-file');
    if (!(await verify(env, `${f.sha}|${f.mime}|${f.size}`, f.sig))) return fail('bad-file');
    total += f.size;
  }
  if (total > MAX_BYTES + 16) return fail('too-large');

  const id = stamp() + '-' + rand(6), dir = `submissions/${id}`;
  const tree = files.map((f, i) => {
    const name = fileName(f.name, f.mime, i);
    const path = `${dir}/${String(i + 1).padStart(2, '0')}-${name}`;
    meta.files.push({ name, path, mime: f.mime, size: f.size });
    return { path, mode: '100644', type: 'blob', sha: f.sha };
  });
  tree.push({ path: `${dir}/meta.json`, mode: '100644', type: 'blob', content: JSON.stringify(meta, null, 2) + '\n' });
  await commitTree(env, tree, `สรุปใหม่: ${meta.title} — ${meta.name}`);
  return { ok: true, id };
}

/* ---------- 3) กล่องข้อเสนอแนะ: บันทึกข้อความ (+ รูปที่ส่งผ่าน /file มาก่อน) ---------- */
async function feedback(request, env) {
  if (Number(request.headers.get('Content-Length') || 0) > 64 * 1024) return fail('bad-request');
  let r;
  try { r = JSON.parse(await request.text()); } catch (e) { return fail('bad-request'); }
  if (r.website) return { ok: true, code: 'ABCD-EFGH' };   // ช่องลับกันบอต
  const anon = r.anonymous !== false;
  const meta = {
    v: VERSION, kind: 'feedback', at: new Date().toISOString(),
    cat: FB_CATS.includes(r.cat) ? r.cat : FB_CATS[0],
    message: clean(r.message, 2000, true),
    anonymous: anon,
    name: anon ? '' : clean(r.name, 80),
    grade: anon ? '' : clean(r.grade, 20),
    contact: anon ? '' : clean(r.contact, 120),
    files: []
  };
  if (meta.message.length < 5) return fail('missing');
  const files = Array.isArray(r.files) ? r.files : [];
  if (files.length > FB_MAX_FILES) return fail('too-many-files');
  let total = 0;
  for (const f of files) {
    if (!f || !/^[0-9a-f]{40,64}$/.test(f.sha) || !/^image\//.test(f.mime || '') || !EXT[f.mime] || !(f.size > 0)) return fail('bad-file');
    if (!(await verify(env, `${f.sha}|${f.mime}|${f.size}`, f.sig))) return fail('bad-file');
    total += f.size;
  }
  if (total > MAX_BYTES + 16) return fail('too-large');
  const code = rand(8), dir = `feedback/${stamp()}-${code}`;
  const tree = files.map((f, i) => {
    const name = fileName(f.name, f.mime, i), path = `${dir}/${String(i + 1).padStart(2, '0')}-${name}`;
    meta.files.push({ name, path, mime: f.mime, size: f.size });
    return { path, mode: '100644', type: 'blob', sha: f.sha };
  });
  tree.push({ path: `${dir}/meta.json`, mode: '100644', type: 'blob', content: JSON.stringify(meta, null, 2) + '\n' });
  await commitTree(env, tree, `ข้อเสนอแนะใหม่: ${meta.cat}`);
  return { ok: true, code: fmtCode(code) };
}

/* ---------- 4) ติดตามสถานะด้วยรหัส (ไม่ส่งข้อความเดิมกลับไป) ---------- */
async function track(url, env) {
  const code = String(url.searchParams.get('code') || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!/^[a-hjkmnp-z2-9]{8}$/.test(code)) return fail('not-found');
  const t = await gh(env, `/git/trees/${BRANCH}?recursive=1`);
  const items = t.tree || [];
  const metaEntry = items.find(x => new RegExp(`^feedback/[^/]+-${code}/meta\\.json$`).test(x.path));
  if (!metaEntry) return fail('not-found');
  const dir = metaEntry.path.slice(0, -'/meta.json'.length);
  const meta = await readJson(env, metaEntry.sha);
  const stEntry = items.find(x => x.path === `${dir}/status.json`);
  const st = stEntry ? await readJson(env, stEntry.sha) : {};
  return { ok: true, code: fmtCode(code), cat: meta.cat || '', at: meta.at || '', status: st.status || 'ใหม่', reply: st.reply || '', updatedAt: st.updatedAt || '' };
}
async function readJson(env, sha) {
  const b = await gh(env, `/git/blobs/${sha}`);
  const bin = atob(String(b.content || '').replace(/\s/g, ''));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
}
const fmtCode = c => c.toUpperCase().replace(/^(.{4})(.{4})$/, '$1-$2');

async function commitTree(env, tree, message) {
  for (let attempt = 0; ; attempt++) {
    const ref = await gh(env, `/git/ref/heads/${BRANCH}`);
    const head = ref.object.sha;
    const c = await gh(env, `/git/commits/${head}`);
    const t = await gh(env, '/git/trees', { base_tree: c.tree.sha, tree });
    const nc = await gh(env, '/git/commits', { message, tree: t.sha, parents: [head] });
    try { await gh(env, `/git/refs/heads/${BRANCH}`, { sha: nc.sha }, 'PATCH'); return; }
    catch (e) { if (attempt < 3 && (e.status === 422 || e.status === 409)) continue; throw e; }
  }
}

/* ---------- ตรวจการตั้งค่า (เรียกจากหน้าผู้ดูแล) ---------- */
async function selfCheck(env) {
  if (!env.GITHUB_TOKEN) return 'no-token';
  try {
    const repo = await gh(env, '');
    if (repo.permissions && repo.permissions.push === false) return 'no-write';
    try { await gh(env, `/git/ref/heads/${BRANCH}`); } catch (e) { if (e.status === 409 || e.status === 404) return 'repo-empty'; throw e; }
    return 'ok';
  } catch (e) {
    return e.status === 401 ? 'token-bad' : e.status === 404 || e.status === 403 ? 'repo-missing' : 'github-' + (e.status || 'error');
  }
}

/* ---------- เครื่องมือ ---------- */
function ghHeaders(env, body) {
  const h = { 'Authorization': 'Bearer ' + env.GITHUB_TOKEN, 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'pcshssk-inbox' };
  if (body) h['Content-Type'] = 'application/json';
  return h;
}
async function gh(env, path, body, method) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, { method: method || (body ? 'POST' : 'GET'), headers: ghHeaders(env, !!body), body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw ghErr(res.status);
  return res.json();
}
function ghErr(status, codeOverride) {
  const c = codeOverride || (status === 401 ? 'github-token' : status === 403 || status === 404 ? 'github-access' : status === 409 ? 'repo-empty' : 'github-' + status);
  const e = err(c); e.status = status; return e;
}
function err(c, detail) { const e = new Error(c); e.code = c; if (detail) e.detail = detail; return e; }
function fail(c, detail) { const o = { ok: false, error: c }; if (detail) o.detail = detail; return o; }

function concat(a, b) { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

/* ดูชนิดไฟล์จากไบต์แรก ๆ — รับเฉพาะ PDF และรูปภาพ */
function sniff(s) {
  const b = i => (i < s.length ? s.charCodeAt(i) : -1);
  if (s.startsWith('%PDF')) return 'application/pdf';
  if (b(0) === 0xFF && b(1) === 0xD8 && b(2) === 0xFF) return 'image/jpeg';
  if (b(0) === 0x89 && s.slice(1, 4) === 'PNG') return 'image/png';
  if (s.startsWith('GIF8')) return 'image/gif';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'image/webp';
  if (s.slice(4, 8) === 'ftyp' && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(s.slice(8, 12))) return 'image/heic';
  return '';
}

async function hmacKey(env) {
  return crypto.subtle.importKey('raw', te.encode('pcshssk-inbox|' + env.GITHUB_TOKEN), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function sign(env, msg) {
  const s = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), te.encode(msg)));
  return [...s].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function verify(env, msg, sig) {
  if (typeof sig !== 'string' || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const bytes = new Uint8Array(sig.match(/../g).map(h => parseInt(h, 16)));
  return crypto.subtle.verify('HMAC', await hmacKey(env), bytes, te.encode(msg));
}

function clean(s, max, multiline) {
  let t = String(s == null ? '' : s).replace(/\r\n?/g, '\n');
  t = multiline
    ? t.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n')
    : t.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ');
  return t.trim().slice(0, max);
}
function cleanLink(s) {
  const t = String(s || '').trim();
  return /^https:\/\/[^\s<>"']+$/i.test(t) && t.length <= 500 ? t : '';
}
/* ชื่อไฟล์ที่ปลอดภัยสำหรับใช้เป็นที่อยู่เว็บ: เหลือเฉพาะตัวอักษร ตัวเลข - _ */
function fileName(name, mime, i) {
  let base = String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '').normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!base) base = 'file-' + (i + 1);
  return base + '.' + EXT[mime];
}
function stamp() {
  const d = new Date(Date.now() + 7 * 3600 * 1000).toISOString();   // เวลาไทย
  return d.slice(0, 10).replace(/-/g, '') + '-' + d.slice(11, 19).replace(/:/g, '');
}
function rand(n) {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map(x => a[x % a.length]).join('');
}

/* ---------- ห้องเรียนสะอาด: อ่านตารางคะแนนจาก Google เอกสาร แล้วส่งกลับ "เฉพาะอันดับ" ----------
   เอกสารต้องแชร์แบบ "ทุกคนที่มีลิงก์" · ไม่ส่งคะแนนดิบออกไป · เก็บผลไว้ 60 วินาที ไม่ให้ดึงจาก Google ถี่เกินไป */
const CLEAN_TTL = 60, CLEAN_MEMO = new Map();
async function cleanFromDoc(url, env) {
  const id = String(url.searchParams.get('doc') || ''), ttl = env && env.CLEAN_TTL != null ? +env.CLEAN_TTL : CLEAN_TTL;
  if (!/^[\w-]{20,100}$/.test(id)) return fail('bad-doc');
  const memo = CLEAN_MEMO.get(id);
  if (memo && Date.now() - memo.at < ttl * 1000) return memo.out;
  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;   // ใช้ได้เมื่อมีโดเมนของตัวเอง
  const key = `https://pcshssk-inbox.cache/clean/${id}`;
  if (cache) { const hit = await cache.match(key); if (hit) return hit.json(); }
  let res;
  try { res = await fetch(`https://docs.google.com/document/d/${id}/export?format=html`, { redirect: 'follow' }); }
  catch (e) { return fail('doc-fetch'); }
  if ([401, 403, 404].includes(res.status)) return fail('doc-private');
  if (!res.ok) return fail('doc-fetch', 'HTTP ' + res.status);
  const html = await res.text();
  const out = parseCleanDoc(html);
  if (!out) return fail(/accounts\.google\.com|ServiceLogin|signin/i.test(html) ? 'doc-private' : 'doc-format');
  Object.assign(out, { ok: true, v: VERSION, fetchedAt: new Date().toISOString() });
  CLEAN_MEMO.set(id, { at: Date.now(), out });
  if (cache) await cache.put(key, new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${ttl}` } }));
  return out;
}
// <clean-parser>
const TH_MON_L = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const TH_MON_S = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const TH_WD = ['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์'], TH_WD_S = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.'];
function htmlText(s) {
  return s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .split('\n').map(l => l.replace(/[ \t ​]+/g, ' ').trim()).filter(Boolean).join('\n');
}
/* ตารางทั้งหมดในเอกสาร เป็นตาราง 2 มิติ (ขยายช่องที่ผสานเซลล์ colspan/rowspan ให้ครบ) */
function htmlTables(html) {
  const out = [];
  for (const tm of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const grid = []; let r = 0;
    for (const rm of tm[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      grid[r] = grid[r] || []; let c = 0;
      for (const cm of rm[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
        while (grid[r][c] !== undefined) c++;
        const cs = +((cm[1].match(/colspan="(\d+)"/i) || [])[1] || 1), rs = +((cm[1].match(/rowspan="(\d+)"/i) || [])[1] || 1);
        const t = htmlText(cm[2]);
        for (let i = 0; i < rs; i++) { grid[r + i] = grid[r + i] || []; for (let j = 0; j < cs; j++) grid[r + i][c + j] = { t, merged: i > 0 || j > 0 }; }
        c += cs;
      }
      r++;
    }
    out.push(grid.map(row => Array.from(row, x => x || { t: '', merged: false })));
  }
  return out;
}
/* คอลัมน์ไหนเป็นสัปดาห์ที่เท่าไร และเป็นวันที่กี่ของสัปดาห์ (จากหัวตาราง "สัปดาห์ที่ N") */
function weekColumns(grid) {
  const weekOf = [];
  grid.forEach(row => row.forEach((x, c) => { const m = x.t.match(/สัปดาห์ที่\s*(\d+)/); if (m && weekOf[c] === undefined) weekOf[c] = +m[1]; }));
  const cols = [], seen = {};
  weekOf.forEach((w, c) => { if (w >= 1 && w <= 6) { seen[w] = (seen[w] || 0); cols.push({ c, w, d: seen[w]++ }); } });
  return cols;
}
function parseCleanDoc(html) {
  const tables = htmlTables(html);
  const lvOf = x => { const m = x && x.t.replace(/\s+/g, '').match(/^ม\.?([1-6])$/); return m ? +m[1] : 0; };
  const score = tables.find(g => new Set(g.map(row => lvOf(row[0])).filter(Boolean)).size === 6);
  if (!score) return null;
  const rows = [1, 2, 3, 4, 5, 6].map(n => score.find(row => lvOf(row[0]) === n));
  const cols = weekColumns(score);
  if (!cols.length) return null;
  // เดือน/ปี จากหัวเอกสาร (เช่น "ประจำเดือน ธันวาคม · ปี พ.ศ. 2569") ไม่มีก็ใช้เดือนปัจจุบัน (เวลาไทย)
  let M = -1, Y = 0;
  for (const g of tables) for (const row of g) for (const x of row) {
    if (M < 0) { const i = TH_MON_L.indexOf(x.t.trim()); if (i >= 0) M = i; }
    if (!Y) { const y = x.t.trim().match(/^(?:พ\.ศ\.\s*)?(25\d\d)$/); if (y) Y = +y[1] - 543; }
  }
  const now = new Date(Date.now() + 7 * 3600e3);
  if (M < 0) M = now.getUTCMonth();
  if (!Y) Y = now.getUTCFullYear();
  // สัปดาห์ที่ 1 เริ่มวันจันทร์ที่ครอบวันที่ 1 (ถ้าวันที่ 1 เป็นเสาร์/อาทิตย์ เริ่มวันจันทร์ถัดไป) — ตรงกับหน้าเว็บ
  const wd = new Date(Date.UTC(Y, M, 1)).getUTCDay(), start = wd === 6 ? 3 : wd === 0 ? 2 : 1 - (wd - 1);
  const dateOf = (w, d) => new Date(Date.UTC(Y, M, start + 7 * (w - 1) + d));
  const iso = dt => dt.toISOString().slice(0, 10);
  const num = t => { t = String(t || '').trim(); return /^\d+(\.\d+)?$/.test(t) ? +t : null; };
  const ranks = tot => tot.map(x => 1 + tot.filter(y => y > x).length).join(',');
  const week = {}, month = [0, 0, 0, 0, 0, 0], days = {};
  let last = null, nDays = 0;
  for (const { c, w, d } of cols) {
    const v = rows.map(row => num(row && row[c] && row[c].t));
    if (!v.every(x => x !== null)) continue;            // นับเฉพาะวันที่กรอกครบทั้ง 6 ระดับ (วันหยุดใส่ - จะไม่นับ)
    week[w] = week[w] || [0, 0, 0, 0, 0, 0];
    v.forEach((x, i) => { week[w][i] += x; month[i] += x; });
    days[w] = (days[w] || 0) + 1; nDays++;
    const dt = dateOf(w, d); if (!last || dt > last) last = dt;
  }
  const out = { title: htmlText((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || ''), month: `${Y}-${String(M + 1).padStart(2, '0')}`,
    asOf: last ? iso(last) : '', rank: nDays ? ranks(month) : '', days: [1, 2, 3, 4, 5].map(w => days[w] || 0) };
  [1, 2, 3, 4, 5].forEach(w => { out['w' + w] = week[w] ? ranks(week[w]) : ''; });
  // อันดับสะสมเมื่อจบแต่ละสัปดาห์ (ไว้ดูว่าอันดับรวมของเดือนขึ้นหรือลงจากสัปดาห์ก่อน) — ยังเป็นอันดับ ไม่ใช่คะแนน
  const cum = [0, 0, 0, 0, 0, 0];
  [1, 2, 3, 4, 5].forEach(w => { if (week[w]) week[w].forEach((x, i) => { cum[i] += x; }); out['c' + w] = week[w] ? ranks(cum) : ''; });
  // บันทึกประจำวัน: ตารางที่แถวขึ้นต้นด้วยชื่อวัน (จันทร์–ศุกร์) และหัวตารางเป็นสัปดาห์
  const notes = [];
  for (const g of tables) {
    if (g === score) continue;
    const nc = weekColumns(g); if (!nc.length) continue;
    g.forEach(row => {
      const di = TH_WD.indexOf((row[0] && row[0].t || '').replace(/^วัน/, '').trim()); if (di < 0) return;
      nc.forEach(({ c, w }) => {
        const x = row[c]; if (!x || x.merged || !x.t) return;
        const dt = dateOf(w, di);
        x.t.split('\n').map(l => l.trim()).filter(l => l && !/^[-–—]$/.test(l)).forEach(l =>
          notes.push({ at: iso(dt), line: `${TH_WD_S[di]} ${dt.getUTCDate()} ${TH_MON_S[dt.getUTCMonth()]} — ${l}` }));
      });
    });
  }
  notes.sort((a, b) => a.at.localeCompare(b.at));
  out.notes = notes.map(n => n.line).join('\n');
  return out;
}
// </clean-parser>
