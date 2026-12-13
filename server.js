/**
 * MemoFlash Local Server
 * Lưu dữ liệu vào Documents\MemoFlash\memoflash_data.json
 * Hoạt động với mọi trình duyệt (Chrome, Brave, Edge, Firefox...)
 */

const http   = require('http');
const fs     = require('fs');
const path   = require('path');
const os     = require('os');
const crypto = require('crypto');
const { exec } = require('child_process');

// ── Cấu hình ──────────────────────────────────────────────────────
// Các biến môi trường MEMOFLASH_* chỉ dùng khi thử nghiệm (không đụng vào dữ liệu thật)
const PORT         = Number(process.env.MEMOFLASH_PORT) || 7823;
const APP_DIR      = __dirname;
const DATA_DIR     = process.env.MEMOFLASH_DATA_DIR || path.join(os.homedir(), 'Documents', 'MemoFlash');
const DATA_FILE    = path.join(DATA_DIR, 'memoflash_data.json');
const BACKUP_DIR   = path.join(DATA_DIR, 'backups');
const IMAGE_DIR    = path.join(DATA_DIR, 'images'); // ảnh ghi chú lưu riêng (xem phần "ẢNH GHI CHÚ" bên dưới)
const BACKUP_KEEP_DAYS = 14;
const OPEN_BROWSER = process.env.MEMOFLASH_NO_BROWSER !== '1';

// Tạo thư mục lưu trữ nếu chưa có
fs.mkdirSync(BACKUP_DIR, { recursive: true });
fs.mkdirSync(IMAGE_DIR, { recursive: true });

// ── Bảo mật: chỉ app MemoFlash mới được đọc/ghi dữ liệu ─────────────
// Trước đây dùng CORS '*' → bất kỳ trang web nào đang mở cũng đọc/ghi đè được dữ liệu.
const ALLOWED_ORIGINS = new Set([
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  'null', // mở trực tiếp index.html (file://)
]);
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

// ── MIME types ────────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css' : 'text/css; charset=utf-8',
  '.js'  : 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md'  : 'text/markdown; charset=utf-8',
  '.txt' : 'text/plain; charset=utf-8',
  '.png' : 'image/png',
  '.jpg' : 'image/jpeg',
  '.gif' : 'image/gif',
  '.webp': 'image/webp',
  '.bmp' : 'image/bmp',
  '.svg' : 'image/svg+xml',
  '.ico' : 'image/x-icon',
  '.woff2': 'font/woff2', // phông chữ công thức toán (KaTeX)
  '.woff' : 'font/woff',
  '.ttf'  : 'font/ttf',
};

// ── Quản lý Đa Tab & Auto-Shutdown khi người dùng đóng tất cả các tab ──
// Chrome/Edge làm chậm timer của tab chạy nền (tối đa 1 lần/phút) nên heartbeat có thể thưa.
// Server chỉ tự tắt nhanh khi nhận được tín hiệu "tab đã đóng"; còn lại chờ lâu cho an toàn.
const IDLE_TIMEOUT_MS  = 5 * 60 * 1000; // Không có tín hiệu nào trong 5 phút → tắt
const CLOSE_GRACE_MS   = 5000;          // Tab cuối vừa đóng → chờ 5s (phòng khi người dùng nhấn F5)
const STARTUP_GRACE_MS = 60000;         // Chờ trình duyệt mở lên lần đầu
const activeTabs       = new Map();     // tabId -> lastSeen timestamp
let shutdownTimer      = null;
let pendingWrites      = 0;
let focusBlockState    = { active: false, paused: false, strict: false, domains: [], blockOpenTabs: true, label: '', mode: 'pomodoro', phase: 'focus', endsAt: 0, remainingMs: 0, updatedAt: 0 };

function purgeStaleTabs() {
  const now = Date.now();
  for (const [id, lastSeen] of activeTabs) {
    if (now - lastSeen > IDLE_TIMEOUT_MS) activeTabs.delete(id);
  }
}

function scheduleShutdown(delayMs) {
  clearTimeout(shutdownTimer);
  shutdownTimer = setTimeout(() => {
    // Đang nhận dữ liệu để ghi file → chờ ghi xong rồi mới tắt
    if (pendingWrites > 0) { scheduleShutdown(1000); return; }
    purgeStaleTabs();
    if (activeTabs.size === 0) process.exit(0);
    else scheduleShutdown(IDLE_TIMEOUT_MS);
  }, delayMs);
}

// Bắt đầu đếm ngược lúc khởi động
scheduleShutdown(STARTUP_GRACE_MS);

// ── Ghi dữ liệu an toàn ────────────────────────────────────────────
const IMAGE_LOSS_BACKUP_KEEP = 10; // số bản sao "trước khi mất ảnh" giữ lại

function hasData(d) {
  return !!d && ((d.cards?.length || 0) + (d.notes?.length || 0) + (d.decks?.length || 0)
    + (d.money?.items?.length || 0) + Object.keys(d.focus?.days || {}).length // cả chi tiêu, giờ học,
    + (d.focus?.tasks?.length || 0) + (d.focus?.goals?.length || 0) + (d.focus?.rules?.length || 0)) > 0; // kế hoạch, nguyên tắc
}

// Số ảnh trong từng ghi chú (id → số ảnh)
function noteImageCounts(d) {
  const m = new Map();
  (d?.notes || []).forEach(n => m.set(n.id, ((n.content || '').match(/<img\b/gi) || []).length));
  return m;
}

function readCurrentFile() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return null; }
}

let lastSavedTs = 0;           // _lastSaved của bản đã ghi gần nhất (trong phiên chạy này)
const initialData = readCurrentFile();
let currentHasData = hasData(initialData);
let currentImageCounts = noteImageCounts(initialData);

// Tổng số ảnh bị mất nếu ghi bản mới đè lên bản hiện tại (ghi chú bị bớt ảnh hoặc bị xóa)
function countLostImages(incoming) {
  const next = noteImageCounts(incoming);
  let lost = 0;
  for (const [id, count] of currentImageCounts) lost += Math.max(0, count - (next.get(id) || 0));
  return lost;
}

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function pruneOldBackups() {
  const daily = fs.readdirSync(BACKUP_DIR).filter(f => /^memoflash_\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  daily.slice(0, Math.max(0, daily.length - BACKUP_KEEP_DAYS)).forEach(f => {
    try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch {}
  });
  const imageLoss = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith('memoflash_truoc_khi_mat_anh_')).sort();
  imageLoss.slice(0, Math.max(0, imageLoss.length - IMAGE_LOSS_BACKUP_KEEP)).forEach(f => {
    try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch {}
  });
}

function timeStamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${localDateStr(d)}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function backupBeforeWrite(incoming, lostImages) {
  if (!fs.existsSync(DATA_FILE)) return;
  try {
    // Ghi chú sắp bị bớt ảnh (Ctrl+Z, xóa nhầm, lỗi...) → giữ bản sao có đủ ảnh.
    // Daily backup không đủ: ảnh dán rồi mất trong cùng 1 ngày sẽ không có trong bản sao nào.
    if (lostImages > 0) {
      fs.copyFileSync(DATA_FILE, path.join(BACKUP_DIR, `memoflash_truoc_khi_mat_anh_${timeStamp()}.json`));
      pruneOldBackups();
    }
    // Mỗi ngày giữ 1 bản (trạng thái trước lần ghi đầu tiên trong ngày), giữ 14 ngày gần nhất.
    // File .bak cũ bị ghi đè sau mỗi lần lưu nên không đủ để cứu dữ liệu khi có sự cố.
    const daily = path.join(BACKUP_DIR, `memoflash_${localDateStr()}.json`);
    if (!fs.existsSync(daily)) {
      fs.copyFileSync(DATA_FILE, daily);
      pruneOldBackups();
    }
    // Dữ liệu sắp bị thay bằng bản rỗng → giữ riêng một bản để có thể khôi phục
    if (currentHasData && !hasData(incoming)) {
      fs.copyFileSync(DATA_FILE, path.join(BACKUP_DIR, `memoflash_truoc_khi_xoa_${Date.now()}.json`));
    }
    fs.copyFileSync(DATA_FILE, DATA_FILE + '.bak');
  } catch (e) {
    console.warn('  ⚠️  Không tạo được bản sao lưu:', e.message);
  }
}

function writeDataFile(text) {
  // Ghi ra file tạm rồi đổi tên → mất điện/tắt máy giữa chừng không làm hỏng file chính
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, DATA_FILE);
  } catch {
    // OneDrive / phần mềm diệt virus có thể đang giữ file → ghi trực tiếp
    fs.writeFileSync(DATA_FILE, text, 'utf8');
    try { fs.unlinkSync(tmp); } catch {}
  }
}

// ── ẢNH GHI CHÚ ────────────────────────────────────────────────────
// Ghi chú chỉ lưu "mã ảnh" (<img data-img-id="…">), ảnh nằm ở images\<mã>.<đuôi> → file dữ liệu nhẹ,
// mỗi lần tự lưu không phải ghi lại cả mấy MB ảnh. Mã = 32 ký tự đầu SHA-256 của ảnh (data URL):
// ảnh trùng chỉ có 1 file, file đã có không bao giờ bị ghi đè hay sửa.
const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg' };
const IMAGE_ID_RE = /^[a-f0-9]{32}$/;
// Ảnh không còn ghi chú nào (kể cả các bản sao lưu) dùng tới thì mới dọn, và chỉ khi đã cũ hơn 7 ngày
const IMAGE_GC_GRACE_MS = 7 * 24 * 3600 * 1000;
const IMAGE_GC_DELAY_MS = Number(process.env.MEMOFLASH_IMAGE_GC_DELAY_MS) || 60000;

function findImageFile(id) {
  if (!IMAGE_ID_RE.test(id)) return null;
  for (const ext of Object.values(IMAGE_EXT)) {
    const p = path.join(IMAGE_DIR, `${id}.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function saveImage(id, dataUrl) {
  const m = /^data:([a-z+/]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!IMAGE_ID_RE.test(id) || !m || !IMAGE_EXT[m[1]]) throw new Error('Ảnh không hợp lệ');
  // Mã phải đúng là mã băm của ảnh gửi lên → file lưu ra đúng y ảnh trong ghi chú
  if (crypto.createHash('sha256').update(dataUrl).digest('hex').slice(0, 32) !== id) throw new Error('Mã ảnh không khớp nội dung');
  if (findImageFile(id)) return;
  const file = path.join(IMAGE_DIR, `${id}.${IMAGE_EXT[m[1]]}`);
  fs.writeFileSync(file + '.tmp', Buffer.from(m[2], 'base64'));
  fs.renameSync(file + '.tmp', file);
}

// Mã ảnh đang được dùng: trong file dữ liệu hiện tại và MỌI bản sao lưu (để khôi phục bản sao lưu vẫn đủ ảnh)
function referencedImageIds() {
  const files = [DATA_FILE, DATA_FILE + '.bak', ...fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.json')).map(f => path.join(BACKUP_DIR, f))];
  const ids = new Set();
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/data-img-id=\\?"([a-f0-9]{32})/g)) ids.add(m[1]);
  }
  return ids;
}

function cleanupUnusedImages() {
  try {
    const used = referencedImageIds();
    let removed = 0;
    for (const f of fs.readdirSync(IMAGE_DIR)) {
      const id = f.split('.')[0];
      if (used.has(id)) continue;
      const p = path.join(IMAGE_DIR, f);
      if (Date.now() - fs.statSync(p).mtimeMs < IMAGE_GC_GRACE_MS) continue;
      fs.unlinkSync(p);
      removed++;
    }
    if (removed) console.log(`  🧹 Đã dọn ${removed} ảnh không còn ghi chú / bản sao lưu nào dùng`);
  } catch (e) {
    console.warn('  ⚠️  Không dọn được ảnh cũ:', e.message);
  }
}
setTimeout(cleanupUnusedImages, IMAGE_GC_DELAY_MS).unref();
setInterval(cleanupUnusedImages, 24 * 3600 * 1000).unref();

function readBody(req, onText) {
  pendingWrites++;
  let finished = false;
  const done = () => { if (!finished) { finished = true; pendingWrites--; } };
  // Gom Buffer rồi mới giải mã UTF-8 một lần (cộng chuỗi từng chunk làm hỏng ký tự nhiều byte)
  const chunks = [];
  req.on('data', chunk => chunks.push(chunk));
  req.on('error', done);
  req.on('close', done);
  req.on('end', () => { try { onText(Buffer.concat(chunks).toString('utf8')); } finally { done(); } });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// ══════════════════════════════════════════════════════════════════
// BÀI ĐỌC GIỜ GIẢI LAO (Góc học tập): đọc RSS của các báo hộ trình duyệt
// (trang báo không cho trang khác gọi thẳng). Chỉ đọc đúng các nguồn dưới đây – không phải proxy tùy ý.
// Mỗi nguồn giữ đệm 20 phút trong bộ nhớ; nguồn lỗi thì dùng tạm bản cũ.
// ══════════════════════════════════════════════════════════════════
const READ_FEEDS = {
  vi: {
    ai: [
      { url: 'https://genk.vn/rss/ai.rss', source: 'Genk' },
      { url: 'https://tuoitre.vn/rss/nhip-song-so.rss', source: 'Tuổi Trẻ', aiOnly: true },
      { url: 'https://vnexpress.net/rss/khoa-hoc-cong-nghe.rss', source: 'VnExpress', aiOnly: true },
      { url: 'https://dantri.com.vn/rss/cong-nghe.rss', source: 'Dân trí', aiOnly: true },
      { url: 'https://thanhnien.vn/rss/cong-nghe.rss', source: 'Thanh Niên', aiOnly: true },
      { url: 'https://tuoitre.vn/rss/giao-duc.rss', source: 'Tuổi Trẻ', aiOnly: true },
    ],
    other: [
      { url: 'https://tuoitre.vn/rss/khoa-hoc.rss', source: 'Tuổi Trẻ', label: '🔬 Khoa học', noAi: true },
      { url: 'https://vnexpress.net/rss/suc-khoe.rss', source: 'VnExpress', label: '💪 Sức khỏe' },
      { url: 'https://vnexpress.net/rss/giao-duc.rss', source: 'VnExpress', label: '🎓 Giáo dục', noAi: true },
    ],
  },
  en: {
    ai: [
      { url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', source: 'The Verge' },
      { url: 'https://www.technologyreview.com/topic/artificial-intelligence/feed', source: 'MIT Technology Review' },
      { url: 'https://www.sciencedaily.com/rss/computers_math/artificial_intelligence.xml', source: 'ScienceDaily' },
      { url: 'https://news.mit.edu/rss/topic/artificial-intelligence2', source: 'MIT News' },
      { url: 'https://blog.google/technology/ai/rss/', source: 'Google' },
      { url: 'https://feeds.bbci.co.uk/news/technology/rss.xml', source: 'BBC', aiOnly: true },
    ],
    other: [
      { url: 'https://www.sciencedaily.com/rss/top/science.xml', source: 'ScienceDaily', label: '🔬 Science', noAi: true },
      { url: 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml', source: 'BBC', label: '🌍 Science & Environment', noAi: true },
    ],
  },
};
const FEED_TTL_MS = 20 * 60 * 1000;
const feedCache = new Map(); // url → { at, items }
// "AI" viết hoa đứng riêng (tiếng Việt "ai" = người nào) hoặc các từ khóa AI quen thuộc
const AI_RE = /(^|[^\p{L}])(AI|A\.I\.)([^\p{L}]|$)|\bLLMs?\b|\bGPT/u;
const AI_WORDS_RE = /trí tuệ nhân tạo|artificial intelligence|chatgpt|openai|gemini|claude|anthropic|copilot|chatbot|deepseek|học máy|machine learning|deep learning|mô hình ngôn ngữ/i;
const isAi = s => AI_RE.test(s) || AI_WORDS_RE.test(s);

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', middot: '·', deg: '°' };
const ACCENTS = { acute: '́', grave: '̀', circ: '̂', tilde: '̃', uml: '̈' };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, n) => {
    if (n[0] === '#') { const c = n[1] === 'x' || n[1] === 'X' ? parseInt(n.slice(2), 16) : parseInt(n.slice(1), 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; }
    if (NAMED_ENTITIES[n]) return NAMED_ENTITIES[n];
    const a = n.match(/^([a-zA-Z])(acute|grave|circ|tilde|uml)$/); // &aacute; &ecirc;... (báo Thanh Niên dùng nhiều)
    return a ? (a[1] + ACCENTS[a[2]]).normalize('NFC') : m;
  });
}
const unCdata = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
const htmlToText = s => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function parseFeed(xml) {
  return xml.split(/<item[\s>]|<entry[\s>]/).slice(1).map(block => {
    const get = t => { const m = block.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`)); return m ? unCdata(m[1]) : ''; };
    let desc = get('description') || get('summary') || get('content');
    if (/&lt;/.test(desc)) desc = decodeEntities(desc); // mô tả HTML bị mã hóa thành &lt;p&gt;...
    const img = (block.match(/<enclosure[^>]*url="([^"]+)"[^>]*type="image/) || block.match(/<media:(?:content|thumbnail)[^>]*url="([^"]+)"/) || desc.match(/<img[^>]*src="([^"]+)"/) || [])[1] || '';
    const link = get('link').trim() || (block.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '';
    return {
      title: htmlToText(get('title')),
      link: decodeEntities(link),
      summary: htmlToText(desc).replace(/^\(Dân trí\) - /, ''),
      image: /^https:\/\//.test(img) ? decodeEntities(img) : '',
      date: Date.parse(get('pubDate') || get('published') || get('updated')) || 0,
    };
  }).filter(it => it.title && /^https?:\/\//.test(it.link));
}

async function getFeed(url) {
  const c = feedCache.get(url);
  if (c && Date.now() - c.at < FEED_TTL_MS) return c.items;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MemoFlash/1.0' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const items = parseFeed(await r.text()).slice(0, 80);
    feedCache.set(url, { at: Date.now(), items });
    return items;
  } catch (e) {
    return c ? c.items : null; // lỗi mạng → dùng tạm bản cũ nếu có
  }
}

// Gộp các nguồn của 1 nhóm (vd. tiếng Việt – AI), lọc theo chủ đề, bỏ bài trùng, mới nhất lên đầu
async function getReads(lang, topic) {
  const feeds = READ_FEEDS[lang][topic];
  const lists = await Promise.all(feeds.map(f => getFeed(f.url)));
  const seen = new Set(), items = [];
  lists.forEach((list, i) => {
    const f = feeds[i];
    (list || []).forEach(it => {
      const ai = isAi(`${it.title} ${it.summary}`);
      if ((f.aiOnly && !ai) || (f.noAi && ai)) return;
      const key = it.title.toLowerCase();
      if (seen.has(it.link) || seen.has(key)) return;
      seen.add(it.link); seen.add(key);
      items.push({ ...it, source: f.source, label: f.label || '' });
    });
  });
  items.sort((a, b) => b.date - a.date);
  return { items: items.slice(0, 150), failed: lists.filter(l => !l).length, total: feeds.length };
}

// ── HTTP Server ────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  // Chặn DNS-rebinding: chỉ chấp nhận truy cập qua localhost / 127.0.0.1
  if (!ALLOWED_HOSTS.has(req.headers.host)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }

  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Vary', 'Origin');
  }

  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const url = new URL(req.url, `http://localhost:${PORT}`);

  // ── API: GET /api/focus-block → tiện ích Chrome/Edge hỏi trạng thái chặn web ──
  // Xử lý TRƯỚC scheduleShutdown() để extension poll định kỳ không giữ server sống khi đã đóng web.
  if (req.method === 'GET' && url.pathname === '/api/focus-block') {
    const extOrigin = origin && (origin.startsWith('chrome-extension://') || origin.startsWith('extension://') || ALLOWED_ORIGINS.has(origin));
    if (extOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    const expired = focusBlockState.active && !focusBlockState.paused && focusBlockState.endsAt > 0 && Date.now() >= focusBlockState.endsAt + 2000;
    sendJson(res, 200, expired ? { ...focusBlockState, active: false } : focusBlockState);
    return;
  }

  // Trang web lạ vẫn gửi được request (dù không đọc được phản hồi) → không cho ghi/tắt server
  if (url.pathname.startsWith('/api/') && origin && !ALLOWED_ORIGINS.has(origin)) {
    sendJson(res, 403, { error: 'Forbidden origin' }); return;
  }

  const tabId = url.searchParams.get('tabId') || req.headers['x-tab-id'] || 'default_tab';

  // ── API: POST/GET /api/shutdown → một tab vừa đóng ───────────────
  if (url.pathname === '/api/shutdown') {
    activeTabs.delete(tabId);
    purgeStaleTabs();
    if (activeTabs.size === 0 && !(focusBlockState.strict && focusBlockState.active)) {
      focusBlockState = { ...focusBlockState, active: false, paused: false, strict: false, updatedAt: Date.now() };
    }
    // Tab cuối cùng vừa đóng → chờ một chút phòng trường hợp người dùng vừa nhấn F5 (reload)
    scheduleShutdown(activeTabs.size === 0 ? CLOSE_GRACE_MS : IDLE_TIMEOUT_MS);
    sendJson(res, 200, { bye: true, remainingTabs: activeTabs.size });
    return;
  }

  // Mọi request khác (tải trang, heartbeat, đọc/ghi dữ liệu) đều cho thấy app vẫn đang mở.
  // Nhờ vậy nhấn F5 không làm server tự tắt trước khi trang kịp gửi heartbeat.
  scheduleShutdown(IDLE_TIMEOUT_MS);

  // ── API: POST/GET /api/heartbeat → giữ server sống & cập nhật tab ───
  if (url.pathname === '/api/heartbeat') {
    activeTabs.set(tabId, Date.now());
    purgeStaleTabs();
    sendJson(res, 200, { alive: true, activeTabs: activeTabs.size });
    return;
  }

  // ── API: GET /api/data → trả về dữ liệu hiện tại ────────────────
  if (req.method === 'GET' && url.pathname === '/api/data') {
    try {
      const raw = fs.existsSync(DATA_FILE) ? fs.readFileSync(DATA_FILE, 'utf8') : 'null';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(raw);
    } catch (e) {
      sendJson(res, 500, { error: e.message });
    }
    return;
  }

  // ── API: POST /api/data → ghi dữ liệu vào file ──────────────────
  if (req.method === 'POST' && url.pathname === '/api/data') {
    pendingWrites++;
    let finished = false;
    const done = () => { if (!finished) { finished = true; pendingWrites--; } };
    // Gom Buffer rồi mới giải mã UTF-8 một lần. Cộng chuỗi từng chunk sẽ làm hỏng
    // ký tự tiếng Việt (nhiều byte) nằm ngay ranh giới giữa 2 chunk.
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('error', done);
    req.on('close', done);
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = JSON.parse(body); } // validate JSON trước khi ghi
        catch (e) { sendJson(res, 400, { error: 'JSON không hợp lệ: ' + e.message }); return; }

        if (!data || typeof data !== 'object' || !Array.isArray(data.decks) || !Array.isArray(data.cards)) {
          sendJson(res, 400, { error: 'Dữ liệu không đúng định dạng MemoFlash' }); return;
        }

        // Các lần lưu liên tiếp có thể đến server lệch thứ tự → không để bản cũ ghi đè bản mới
        const ts = Number(data._lastSaved) || 0;
        if (ts && ts < lastSavedTs) {
          sendJson(res, 200, { ok: true, skipped: true }); return;
        }

        backupBeforeWrite(data, countLostImages(data));
        writeDataFile(body);
        lastSavedTs = ts || lastSavedTs;
        currentHasData = hasData(data);
        currentImageCounts = noteImageCounts(data);
        sendJson(res, 200, { ok: true });
      } catch (e) {
        sendJson(res, 500, { error: e.message });
      } finally {
        done();
      }
    });
    return;
  }

  // ── API: POST /api/images → lưu ảnh ghi chú { images: [{ id, dataUrl }] } ──
  if (req.method === 'POST' && url.pathname === '/api/images') {
    readBody(req, text => {
      let list;
      try { list = JSON.parse(text).images; } catch { sendJson(res, 400, { error: 'JSON không hợp lệ' }); return; }
      if (!Array.isArray(list)) { sendJson(res, 400, { error: 'Thiếu danh sách ảnh' }); return; }
      const saved = [], failed = [];
      for (const it of list) {
        try { saveImage(it?.id, it?.dataUrl); saved.push(it.id); }
        catch (e) { failed.push({ id: it?.id, error: e.message }); }
      }
      sendJson(res, 200, { ok: true, saved, failed });
    });
    return;
  }

  // ── API: GET /api/images/<mã> → trả về file ảnh ─────────────────
  if (req.method === 'GET' && url.pathname.startsWith('/api/images/')) {
    const file = findImageFile(url.pathname.slice('/api/images/'.length));
    if (!file) { sendJson(res, 404, { error: 'Không có ảnh' }); return; }
    // Ảnh theo mã băm không bao giờ đổi → cho trình duyệt lưu đệm lâu dài
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000, immutable' });
    res.end(fs.readFileSync(file));
    return;
  }

  // ── API: POST /api/backup?reason=… → giữ riêng 1 bản sao của file dữ liệu hiện tại ──
  if (req.method === 'POST' && url.pathname === '/api/backup') {
    const reason = url.searchParams.get('reason') || '';
    if (!/^[a-z_]{1,40}$/.test(reason)) { sendJson(res, 400, { error: 'Lý do không hợp lệ' }); return; }
    try {
      if (fs.existsSync(DATA_FILE)) {
        fs.copyFileSync(DATA_FILE, path.join(BACKUP_DIR, `memoflash_${reason}_${timeStamp()}.json`));
        const same = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith(`memoflash_${reason}_`)).sort();
        same.slice(0, Math.max(0, same.length - 5)).forEach(f => { try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch {} });
      }
      sendJson(res, 200, { ok: true });
    } catch (e) {
      sendJson(res, 500, { error: e.message });
    }
    return;
  }

  // ── API: GET /api/reads?lang=vi|en&topic=ai|other → bài báo mới cho giờ giải lao ──
  if (req.method === 'GET' && url.pathname === '/api/reads') {
    const lang = url.searchParams.get('lang'), topic = url.searchParams.get('topic');
    if (!READ_FEEDS[lang]?.[topic]) { sendJson(res, 400, { error: 'lang/topic không hợp lệ' }); return; }
    getReads(lang, topic).then(r => sendJson(res, 200, r), e => sendJson(res, 500, { error: e.message }));
    return;
  }

  // ── API: POST /api/focus-block → cập nhật trạng thái & danh sách chặn web ──
  if (req.method === 'POST' && url.pathname === '/api/focus-block') {
    readBody(req, text => {
      let body;
      try { body = JSON.parse(text); } catch { sendJson(res, 400, { error: 'JSON không hợp lệ' }); return; }
      const domains = Array.isArray(body?.domains)
        ? body.domains.map(d => String(d || '').trim().toLowerCase()).filter(Boolean).slice(0, 50)
        : [];
      focusBlockState = {
        active: Boolean(body?.active),
        paused: Boolean(body?.paused),
        strict: Boolean(body?.strict),
        domains,
        blockOpenTabs: body?.blockOpenTabs !== false,
        label: String(body?.label || '').slice(0, 60),
        mode: String(body?.mode || 'pomodoro'),
        phase: String(body?.phase || 'focus'),
        endsAt: Number(body?.endsAt) || 0,
        remainingMs: Math.max(0, Number(body?.remainingMs) || 0),
        updatedAt: Date.now(),
      };
      sendJson(res, 200, { ok: true });
    });
    return;
  }

  // ── API: GET /api/info → thông tin đường dẫn file ───────────────
  if (req.method === 'GET' && url.pathname === '/api/info') {
    sendJson(res, 200, { dataFile: DATA_FILE, dataDir: DATA_DIR, backupDir: BACKUP_DIR, extensionDir: path.join(APP_DIR, 'memoflash-blocker'), port: PORT });
    return;
  }

  // ── Static files: phục vụ index.html, style.css, app.js ─────────
  let filePath;
  try { filePath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); }
  catch { res.writeHead(400); res.end('Bad request'); return; }
  const fullPath = path.resolve(path.join(APP_DIR, filePath));

  // Bảo mật: chỉ serve file trong thư mục app
  if (!fullPath.startsWith(APP_DIR + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }

  if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
    const ext = path.extname(fullPath).toLowerCase();
    // no-cache: luôn lấy app.js/style.css mới nhất sau khi cập nhật app
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(fs.readFileSync(fullPath));
  } else {
    res.writeHead(404); res.end('Not found');
  }
});

// ── Start ─────────────────────────────────────────────────────────
server.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log('');
  console.log('  ╔══════════════════════════════════════════╗');
  console.log('  ║        ⚡  MemoFlash đang chạy!          ║');
  console.log('  ╠══════════════════════════════════════════╣');
  console.log(`  ║  🌐  Địa chỉ : ${url}          ║`);
  console.log(`  ║  💾  Lưu tại : Documents\\MemoFlash\\      ║`);
  console.log('  ╠══════════════════════════════════════════╣');
  console.log('  ║  Nhấn Ctrl+C để dừng server             ║');
  console.log('  ╚══════════════════════════════════════════╝');
  console.log('');

  // Tự mở trình duyệt
  if (OPEN_BROWSER) exec(`start ${url}`);
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    console.log('');
    console.log(`  ℹ️  Server đã chạy rồi. Đang mở trình duyệt...`);
    if (OPEN_BROWSER) exec(`start http://localhost:${PORT}`);
    setTimeout(() => process.exit(0), 1000);
  } else {
    console.error('  ❌ Lỗi server:', e.message);
    process.exit(1);
  }
});
