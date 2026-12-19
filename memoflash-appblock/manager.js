/**
 * Chặn app theo giờ – phần server.js quản lý chương trình chạy ngầm (AppBlock.cs).
 * Dịch AppBlock.cs bằng csc.exe có sẵn trong Windows, đặt exe + config.txt vào một thư mục riêng,
 * đăng ký tự chạy cùng Windows (HKCU\...\Run – không cần quyền admin) và ghi lịch chặn mỗi khi app gửi sang.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const WINDIR = process.env.WINDIR || 'C:\\Windows';
const CSC = [
  path.join(WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(WINDIR, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
].find(p => IS_WIN && fs.existsSync(p));
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const SRC = path.join(__dirname, 'AppBlock.cs');
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
// Không cho chọn để chặn (hệ thống, chính MemoFlash)
const HIDDEN = new Set(['system', 'idle', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'svchost', 'dwm',
  'explorer', 'fontdrvhost', 'sihost', 'ctfmon', 'conhost', 'taskmgr', 'memoflashappblock', 'node',
  'applicationframehost', 'textinputhost', 'systemsettings', 'shellexperiencehost', 'searchhost', 'searchapp',
  'startmenuexperiencehost', 'lockapp', 'shellhost', 'widgets', 'windowsterminal', 'openconsole']);

const run = (cmd, args, opts = {}) => new Promise(resolve => {
  execFile(cmd, args, { windowsHide: true, timeout: 60000, ...opts }, (err, stdout, stderr) =>
    resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), err }));
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

function normExe(raw) {
  const n = String(raw || '').trim().split(/[\\/]/).pop().replace(/\.exe$/i, '').trim().toLowerCase();
  return n && n.length <= 60 && !/[<>:"|?*\t\r\n]/.test(n) && !HIDDEN.has(n) ? n : '';
}

function configText(a) {
  const clean = s => String(s || '').replace(/[\r\n\t]+/g, ' ').trim();
  const lines = [`enabled ${a?.enabled ? 1 : 0}`];
  const seen = new Set();
  for (const x of (Array.isArray(a?.apps) ? a.apps : []).slice(0, 50)) {
    const exe = normExe(x?.exe);
    if (!exe || seen.has(exe)) continue;
    seen.add(exe);
    lines.push(`app ${exe}\t${clean(x.label).slice(0, 40) || exe}`);
  }
  for (const e of (Array.isArray(a?.entries) ? a.entries : []).slice(0, 80)) {
    const days = [...new Set((Array.isArray(e?.days) ? e.days : []).map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
    if (!days.length || !TIME.test(e?.from) || !TIME.test(e?.to) || e.from === e.to) continue;
    lines.push(`win ${days.join(',')} ${e.from} ${e.to} ${clean(e.name).slice(0, 30)}`);
  }
  return lines.join('\n') + '\n';
}

module.exports = function createAppBlock({ dir, runName }) {
  const EXE = path.join(dir, 'MemoFlashAppBlock.exe');
  const CONFIG = path.join(dir, 'config.txt');
  const BUILD = path.join(dir, 'build.txt');
  const PID = path.join(dir, 'pid.txt');
  const LOG = path.join(dir, 'log.txt');
  let lastConfig = null; // lịch + danh sách app gần nhất app gửi sang
  let busy = Promise.resolve();
  const serial = fn => (busy = busy.then(fn, fn)); // cài / gỡ / cập nhật lần lượt, không chồng nhau

  const srcHash = () => crypto.createHash('sha1').update(fs.readFileSync(SRC)).digest('hex');

  function writeConfig() {
    if (!lastConfig || !fs.existsSync(dir)) return;
    const txt = configText(lastConfig);
    let cur = '';
    try { cur = fs.readFileSync(CONFIG, 'utf8'); } catch {}
    if (cur !== txt) fs.writeFileSync(CONFIG, txt, 'utf8');
  }

  function setConfig(a) {
    if (!a || typeof a !== 'object') return;
    lastConfig = a;
    try { writeConfig(); } catch {}
  }

  async function processInfo() {
    let pid = 0;
    try { pid = Number(fs.readFileSync(PID, 'utf8').trim()) || 0; } catch {}
    if (!pid || !alive(pid)) return null;
    const r = await run(path.join(WINDIR, 'System32', 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
    const cols = (r.stdout.trim().split(/\r?\n/)[0] || '').split('","').map(s => s.replace(/^"|"$/g, ''));
    if (!/^memoflashappblock\.exe$/i.test(cols[0] || '')) return null; // pid cũ đã bị tiến trình khác dùng lại
    return { pid, memMB: Math.round((Number((cols[4] || '').replace(/\D/g, '')) || 0) / 102.4) / 10 };
  }

  const autostartOn = async () => IS_WIN && (await run(path.join(WINDIR, 'System32', 'reg.exe'), ['query', RUN_KEY, '/v', runName])).ok;

  async function stop() {
    const info = await processInfo();
    if (!info) return;
    try { process.kill(info.pid); } catch {}
    for (let i = 0; i < 40 && alive(info.pid); i++) await sleep(100);
  }

  function start() {
    const child = spawn(EXE, [], { cwd: dir, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  }

  async function build() {
    const hash = srcHash();
    let built = '';
    try { built = fs.readFileSync(BUILD, 'utf8').trim(); } catch {}
    if (fs.existsSync(EXE) && built === hash) return false;
    const tmp = path.join(dir, 'MemoFlashAppBlock.new.exe');
    const r = await run(CSC, ['/nologo', '/target:winexe', '/optimize+', `/out:${tmp}`, SRC]);
    if (!r.ok || !fs.existsSync(tmp)) throw new Error('Không dịch được chương trình chặn app: ' + (r.stdout || r.stderr || r.err?.message || '').trim().slice(-300));
    await stop();
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, EXE); break; } catch (e) { if (i >= 20) throw e; await sleep(150); } // exe cũ vừa tắt, Windows còn giữ file một chút
    }
    fs.writeFileSync(BUILD, hash);
    return true;
  }

  async function status() {
    if (!IS_WIN || !CSC) return { supported: false };
    const [auto, info] = await Promise.all([autostartOn(), processInfo()]);
    let log = [];
    try { log = fs.readFileSync(LOG, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(-5).reverse(); } catch {}
    return { supported: true, installed: auto && fs.existsSync(EXE), running: Boolean(info), memMB: info?.memMB || 0, log };
  }

  const install = () => serial(async () => {
    if (!IS_WIN || !CSC) throw new Error('Máy này không có .NET Framework để chạy phần chặn app');
    fs.mkdirSync(dir, { recursive: true });
    writeConfig();
    await build();
    const r = await run(path.join(WINDIR, 'System32', 'reg.exe'), ['add', RUN_KEY, '/v', runName, '/t', 'REG_SZ', '/d', `"${EXE}"`, '/f']);
    if (!r.ok) throw new Error('Không bật được tự chạy cùng Windows: ' + (r.stderr || r.stdout).trim());
    if (!(await processInfo())) start();
    for (let i = 0; i < 30 && !(await processInfo()); i++) await sleep(100);
  });

  const uninstall = () => serial(async () => {
    if (!IS_WIN) return;
    await run(path.join(WINDIR, 'System32', 'reg.exe'), ['delete', RUN_KEY, '/v', runName, '/f']);
    await stop();
  });

  // Server mở lên: đã bật thì cập nhật bản mới nhất (nếu AppBlock.cs đổi) và chạy lại nếu đang không chạy
  const resume = () => serial(async () => {
    if (!IS_WIN || !CSC || !fs.existsSync(EXE) || !(await autostartOn())) return;
    if (await build()) start();
    else if (!(await processInfo())) start();
  });

  async function runningApps() {
    if (!IS_WIN) return [];
    const ps = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [pscustomobject]@{ n = $_.ProcessName; d = $_.Description; t = $_.MainWindowTitle } } | ConvertTo-Json -Compress';
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { maxBuffer: 4 << 20 });
    let list = [];
    try { list = JSON.parse(r.stdout.trim() || '[]'); } catch {}
    if (!Array.isArray(list)) list = [list];
    const out = new Map();
    for (const p of list) {
      const exe = normExe(p?.n);
      if (!exe || out.has(exe)) continue;
      out.set(exe, { exe, label: String(p.d || p.n || exe).trim().slice(0, 40), title: String(p.t || '').trim().slice(0, 80) });
    }
    return [...out.values()].sort((a, b) => a.label.localeCompare(b.label, 'vi'));
  }

  async function handle(req, res, url, { readBody, sendJson }) {
    try {
      if (req.method === 'GET' && url.pathname === '/api/appblock') { sendJson(res, 200, await status()); return; }
      if (req.method === 'GET' && url.pathname === '/api/appblock/apps') { sendJson(res, 200, { apps: await runningApps() }); return; }
      if (req.method === 'POST' && url.pathname === '/api/appblock') {
        readBody(req, async text => {
          try {
            const body = JSON.parse(text || '{}');
            if (body.config) setConfig(body.config);
            if (body.action === 'install') await install();
            else if (body.action === 'uninstall') await uninstall();
            else { sendJson(res, 400, { error: 'action không hợp lệ' }); return; }
            sendJson(res, 200, await status());
          } catch (e) { sendJson(res, 500, { error: e.message }); }
        });
        return;
      }
      sendJson(res, 404, { error: 'Not found' });
    } catch (e) { sendJson(res, 500, { error: e.message }); }
  }

  return { setConfig, handle, resume, status, install, uninstall };
};
module.exports.normExe = normExe;
module.exports.configText = configText;
