/**
 * ระบบรับสรุป “ทุกสรุปมีค่า” — คณะกรรมการนักเรียน PCSHSSK
 * ------------------------------------------------------------------
 * โค้ดนี้ทำหน้าที่เป็น “กล่องรับสรุป” ให้เว็บสภานักเรียนบน GitHub Pages
 *
 *  • นักเรียนส่งไฟล์ PDF / รูปภาพ ผ่านหน้า “ทุกสรุปมีค่า” บนเว็บ
 *  • ไฟล์ถูกเก็บในโฟลเดอร์ “PCSHSSK สรุปที่ส่งเข้ามา” ใน Google Drive ของบัญชีที่ Deploy
 *    แบบส่วนตัว — คนทั่วไปมองไม่เห็นและเปิดไม่ได้
 *  • ผู้ดูแลเว็บเปิด “แสดงบนเว็บ” ทีละชิ้น ระบบจึงเปิดแชร์แบบ “ทุกคนที่มีลิงก์ดูได้”
 *    แล้วนำลิงก์ขึ้นคลังความรู้ · ปิดสวิตช์ = กลับเป็นส่วนตัวทันที
 *
 * วิธีติดตั้ง (ดูแบบละเอียดใน README.md ของเว็บ)
 *  1) เปลี่ยน ADMIN_KEY ด้านล่างเป็นรหัสลับยาว ๆ อย่างน้อย 16 ตัวอักษร
 *  2) Deploy → New deployment → Web app
 *       Execute as: Me   ·   Who has access: Anyone
 *  3) คัดลอก Web app URL (ลงท้ายด้วย /exec) ไปใส่ในเว็บ:
 *       จัดการเว็บไซต์ → ทุกสรุปมีค่า: กติกาและรางวัล → ลิงก์ระบบรับสรุป
 *  4) ในเว็บ: จัดการเว็บไซต์ → สรุปที่ส่งเข้ามา → ใส่ ADMIN_KEY เดียวกัน
 *
 * ถ้าแก้โค้ดนี้ภายหลัง ต้อง Deploy → Manage deployments → แก้ไข (ไอคอนดินสอ)
 * → Version: New version → Deploy ทุกครั้ง ลิงก์ /exec จะยังเหมือนเดิม
 */

// ▼▼▼ แก้บรรทัดนี้: รหัสลับสำหรับผู้ดูแล (อย่าบอกใคร อย่าใส่ไว้ใน GitHub) ▼▼▼
const ADMIN_KEY = 'ใส่รหัสลับของคุณตรงนี้';
// ▲▲▲ ------------------------------------------------------------- ▲▲▲

const CONFIG = {
  folderName: 'PCSHSSK สรุปที่ส่งเข้ามา',
  maxFiles: 10,                     // จำนวนไฟล์สูงสุดต่อการส่งหนึ่งครั้ง
  maxBytes: 10 * 1024 * 1024,       // ขนาดไฟล์รวมสูงสุดต่อการส่งหนึ่งครั้ง (10 MB)
  dailyLimit: 200,                  // จำนวนการส่งสูงสุดต่อวัน (กันสแปม)
  timeZone: 'Asia/Bangkok'
};

const VERSION = 1;
const PLACEHOLDER = 'ใส่รหัสลับของคุณตรงนี้';
const TYPES = ['สรุปเนื้อหา', 'แนวข้อสอบ', 'โครงงาน'];
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic' };

/* ---------- จุดเข้า ---------- */
function doGet() {
  return out({ ok: true, app: 'pcshssk-inbox', v: VERSION });
}

function doPost(e) {
  let req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return out(fail('bad-request')); }
  try {
    const action = String(req.action || '');
    if (action === 'submit') return out(submit(req));
    if (action === 'ping' && !req.key) return out({ ok: true, app: 'pcshssk-inbox', v: VERSION });

    const denied = checkKey(req.key);   // ทุกคำสั่งด้านล่างต้องมีรหัสผู้ดูแล
    if (denied) return out(denied);
    if (action === 'ping') return out({ ok: true, app: 'pcshssk-inbox', v: VERSION, admin: true });
    if (action === 'list') return out(list());
    if (action === 'file') return out(getFile(req));
    if (action === 'publish') return out(setVisible(req, true));
    if (action === 'unpublish') return out(setVisible(req, false));
    if (action === 'delete') return out(remove(req));
    return out(fail('bad-action'));
  } catch (err) {
    console.error(err);
    return out(fail('server', String((err && err.message) || err)));
  }
}

/* ---------- นักเรียนส่งสรุป (ไม่ต้องใช้รหัส) ---------- */
function submit(r) {
  if (r.website) return { ok: true, id: 'ok' };   // ช่องลับกันบอต: คนจริงจะไม่เห็นช่องนี้

  const meta = {
    v: VERSION,
    at: new Date().toISOString(),
    status: 'pending',
    name: clean(r.name, 80),
    grade: clean(r.grade, 20),
    title: clean(r.title, 150),
    subject: clean(r.subject, 60),
    type: TYPES.indexOf(r.type) >= 0 ? r.type : TYPES[0],
    note: clean(r.note, 1000, true),
    link: cleanLink(r.link),
    files: []
  };
  if (!meta.name || !meta.title) return fail('missing');

  const files = Array.isArray(r.files) ? r.files : [];
  if (!files.length && !meta.link) return fail('no-files');
  if (files.length > CONFIG.maxFiles) return fail('too-many-files');

  const blobs = [];
  let total = 0;
  for (let i = 0; i < files.length; i++) {
    const data = String((files[i] && files[i].data) || '');
    if (!data || data.length > CONFIG.maxBytes * 1.4 + 64) return fail('too-large');
    let bytes;
    try { bytes = Utilities.base64Decode(data); } catch (err) { return fail('bad-file'); }
    const mime = sniff(bytes);                    // ตรวจจากเนื้อไฟล์จริง ไม่เชื่อนามสกุล
    if (!mime) return fail('bad-file');
    total += bytes.length;
    if (total > CONFIG.maxBytes) return fail('too-large');
    const name = fileName(files[i].name, mime, i);
    blobs.push({ blob: Utilities.newBlob(bytes, mime, name), name: name, mime: mime, size: bytes.length });
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let folder;
  try {
    const props = PropertiesService.getScriptProperties();
    const day = 'count_' + Utilities.formatDate(new Date(), CONFIG.timeZone, 'yyyyMMdd');
    const n = Number(props.getProperty(day) || 0);
    if (n >= CONFIG.dailyLimit) return fail('daily-limit');
    props.setProperty(day, String(n + 1));
    Object.keys(props.getProperties()).forEach(function (k) { if (k.indexOf('count_') === 0 && k !== day) props.deleteProperty(k); });
    folder = rootFolder().createFolder(folderLabel(meta));
  } finally {
    lock.releaseLock();
  }

  try {
    blobs.forEach(function (b) {
      const f = folder.createFile(b.blob);
      meta.files.push({ id: f.getId(), name: b.name, mime: b.mime, size: b.size });
    });
    folder.setDescription(JSON.stringify(meta));
  } catch (err) {
    folder.setTrashed(true);
    throw err;
  }
  return { ok: true, id: folder.getId() };
}

/* ---------- คำสั่งของผู้ดูแล ---------- */
function list() {
  const it = rootFolder().getFolders(), items = [];
  while (it.hasNext()) {
    const f = it.next();
    const m = readMeta(f);
    if (m) items.push(Object.assign({ id: f.getId() }, m));
  }
  items.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
  return { ok: true, items: items.slice(0, 500) };
}

function getFile(r) {
  let file;
  try { file = DriveApp.getFileById(String(r.fileId || '')); } catch (err) { return fail('not-found'); }
  if (file.isTrashed() || !inSubmission(file)) return fail('not-found');
  if (file.getSize() > 30 * 1024 * 1024) return fail('too-large');
  const blob = file.getBlob();
  return { ok: true, name: file.getName(), mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
}

function setVisible(r, on) {
  const folder = submissionFolder(r.id);
  if (!folder) return fail('not-found');
  const meta = readMeta(folder) || { files: [] };
  const access = on ? DriveApp.Access.ANYONE_WITH_LINK : DriveApp.Access.PRIVATE;
  const perm = on ? DriveApp.Permission.VIEW : DriveApp.Permission.NONE;
  try {
    folder.setSharing(access, perm);
    const it = folder.getFiles();
    while (it.hasNext()) it.next().setSharing(access, perm);
  } catch (err) {
    if (on) return fail('share-blocked', String((err && err.message) || err));
    throw err;
  }
  const files = meta.files || [];
  const url = files.length === 1 ? 'https://drive.google.com/file/d/' + files[0].id + '/view'
    : files.length ? folder.getUrl() : (meta.link || '');
  meta.status = on ? 'published' : 'pending';
  meta.url = on ? url : '';
  if (on) meta.publishedAt = new Date().toISOString();
  folder.setDescription(JSON.stringify(meta));
  return { ok: true, id: folder.getId(), status: meta.status, url: url };
}

function remove(r) {
  const folder = submissionFolder(r.id);
  if (!folder) return fail('not-found');
  folder.setTrashed(true);   // ย้ายไปถังขยะของ Drive (กู้คืนได้ภายใน 30 วัน)
  return { ok: true };
}

/* ---------- เครื่องมือ ---------- */
let ROOT = null;
function rootFolder() {
  if (ROOT) return ROOT;
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ROOT_ID');
  if (id) {
    try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return (ROOT = f); } catch (err) { /* สร้างใหม่ */ }
  }
  const f = DriveApp.createFolder(CONFIG.folderName);
  f.setDescription('ไฟล์สรุปที่นักเรียนส่งผ่านเว็บสภานักเรียน — อย่าเปลี่ยนการแชร์ของโฟลเดอร์นี้ และอย่าย้ายโฟลเดอร์ย่อยออก');
  props.setProperty('ROOT_ID', f.getId());
  return (ROOT = f);
}

function submissionFolder(id) {
  let f;
  try { f = DriveApp.getFolderById(String(id || '')); } catch (err) { return null; }
  if (f.isTrashed()) return null;
  const rootId = rootFolder().getId(), ps = f.getParents();
  while (ps.hasNext()) if (ps.next().getId() === rootId) return f;
  return null;
}

function inSubmission(file) {
  const ps = file.getParents();
  while (ps.hasNext()) if (submissionFolder(ps.next().getId())) return true;
  return false;
}

function readMeta(folder) {
  try { const m = JSON.parse(folder.getDescription() || ''); return m && m.v ? m : null; } catch (err) { return null; }
}

function checkKey(key) {
  if (!ADMIN_KEY || ADMIN_KEY === PLACEHOLDER || ADMIN_KEY.length < 16) return fail('key-not-set');
  if (typeof key !== 'string' || !safeEqual(key, ADMIN_KEY)) {
    Utilities.sleep(700);   // ชะลอการเดารหัส
    return fail('unauthorized');
  }
  return null;
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ดูชนิดไฟล์จากไบต์แรก ๆ — รับเฉพาะ PDF และรูปภาพ */
function sniff(bytes) {
  const b = function (i) { return i < bytes.length ? (bytes[i] + 256) % 256 : -1; };
  if (b(0) === 0x25 && b(1) === 0x50 && b(2) === 0x44 && b(3) === 0x46) return 'application/pdf';
  if (b(0) === 0xFF && b(1) === 0xD8 && b(2) === 0xFF) return 'image/jpeg';
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4E && b(3) === 0x47) return 'image/png';
  if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x38) return 'image/gif';
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return 'image/webp';
  if (b(4) === 0x66 && b(5) === 0x74 && b(6) === 0x79 && b(7) === 0x70) {
    const brand = String.fromCharCode(b(8), b(9), b(10), b(11));
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'image/heic';
  }
  return '';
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

function fileName(name, mime, i) {
  let base = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001F]/g, '').replace(/\.[a-z0-9]{1,5}$/i, '').trim().slice(0, 90);
  if (!base) base = 'ไฟล์ ' + (i + 1);
  return base + '.' + EXT[mime];
}

function folderLabel(m) {
  const when = Utilities.formatDate(new Date(), CONFIG.timeZone, 'yyyy-MM-dd HH:mm');
  return (when + ' · ' + m.title + ' · ' + m.name).replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120);
}

function fail(code, detail) {
  const o = { ok: false, error: code };
  if (detail) o.detail = detail;
  return o;
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * (ไม่บังคับ) กด ▶ Run ฟังก์ชันนี้หนึ่งครั้งเพื่อให้สิทธิ์ Google Drive และตรวจการตั้งค่า
 * ผลลัพธ์จะแสดงใน Execution log ด้านล่าง
 */
function setup() {
  const f = rootFolder();
  console.log('โฟลเดอร์เก็บสรุป: ' + f.getUrl());
  console.log(checkKey(ADMIN_KEY) ? '⚠️ ยังไม่ได้ตั้ง ADMIN_KEY (ต้องยาวอย่างน้อย 16 ตัวอักษร)' : '✓ ตั้ง ADMIN_KEY แล้ว');
}
