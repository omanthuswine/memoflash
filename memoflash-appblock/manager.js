/**
 * Chặn app theo giờ – phần server.js quản lý chương trình chạy ngầm (AppBlock.cs).
 * Dịch AppBlock.cs bằng csc.exe có sẵn trong Windows; install.ps1 (Windows hỏi quyền 1 lần) chép exe vào
 * Program Files và tạo tác vụ chạy quyền admin khi đăng nhập. config.txt nằm trong %LOCALAPPDATA%, ghi mỗi khi app gửi lịch sang.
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
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }; // EPERM: đang chạy quyền admin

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

module.exports = function createAppBlock({ dir, binDir, taskName, elevate = true }) {
  const STAGE = path.join(dir, 'MemoFlashAppBlock.exe'); // bản vừa dịch, install.ps1 chép sang binDir
  const EXE = path.join(binDir, 'MemoFlashAppBlock.exe');
  const CONFIG = path.join(dir, 'config.txt');
  const BUILT = path.join(dir, 'build.txt'); // mã nguồn của bản đã dịch
  const INSTALLED = path.join(dir, 'installed.txt'); // mã nguồn của bản đã cài vào binDir
  const PID = path.join(dir, 'pid.txt');
  const LOG = path.join(dir, 'log.txt');
  const SCRIPT = path.join(__dirname, 'install.ps1');
  const REG = path.join(WINDIR, 'System32', 'reg.exe');
  const SCHTASKS = path.join(WINDIR, 'System32', 'schtasks.exe');
  let lastConfig = null; // lịch + danh sách app gần nhất app gửi sang
  let busy = Promise.resolve();
  const serial = fn => (busy = busy.then(fn, fn)); // cài / gỡ / chạy lại lần lượt, không chồng nhau

  const srcHash = () => crypto.createHash('sha1').update(fs.readFileSync(SRC)).update(fs.readFileSync(SCRIPT)).digest('hex');
  const readText = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };

  function writeConfig() {
    if (!lastConfig || !fs.existsSync(dir)) return false;
    const txt = configText(lastConfig);
    if (readText(CONFIG) === txt.trim()) return false;
    fs.writeFileSync(CONFIG, txt, 'utf8');
    return true;
  }

  function setConfig(a) {
    if (!a || typeof a !== 'object') return;
    lastConfig = a;
    let changed = false;
    try { changed = writeConfig(); } catch {}
    if (changed && a.enabled) resume().catch(() => {}); // vừa bật lại / thêm app → chương trình đã thoát thì chạy lại
  }

  async function processInfo() {
    const pid = Number(readText(PID)) || 0;
    if (!pid || !alive(pid)) return null;
    const r = await run(path.join(WINDIR, 'System32', 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
    const cols = (r.stdout.trim().split(/\r?\n/)[0] || '').split('","').map(s => s.replace(/^"|"$/g, ''));
    if (!/^memoflashappblock\.exe$/i.test(cols[0] || '')) return null; // pid cũ đã bị tiến trình khác dùng lại
    return { pid, memMB: Math.round((Number((cols[4] || '').replace(/\D/g, '')) || 0) / 102.4) / 10 };
  }

  const taskExists = async () => IS_WIN && (await run(SCHTASKS, ['/Query', '/TN', taskName])).ok;

  async function build() {
    const hash = srcHash();
    if (fs.existsSync(STAGE) && readText(BUILT) === hash) return hash;
    const tmp = path.join(dir, 'MemoFlashAppBlock.new.exe');
    const r = await run(CSC, ['/nologo', '/target:winexe', '/optimize+', `/out:${tmp}`, SRC]);
    if (!r.ok || !fs.existsSync(tmp)) throw new Error('Không dịch được chương trình chặn app: ' + (r.stdout || r.stderr || r.err?.message || '').trim().slice(-300));
    await stopStaged();
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, STAGE); break; } catch (e) { if (i >= 20) throw e; await sleep(150); } // exe cũ vừa tắt, Windows còn giữ file một chút
    }
    fs.writeFileSync(BUILT, hash);
    return hash;
  }

  // Bản đầu (19/12/2026) chạy bằng quyền thường qua khóa Run → gỡ đi, nay dùng tác vụ quyền admin
  async function stopStaged() {
    const info = await processInfo();
    if (info) { try { process.kill(info.pid); } catch {} for (let i = 0; i < 30 && alive(info.pid); i++) await sleep(100); }
  }
  const dropOldRunKey = () => run(REG, ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', taskName, '/f']);

  // Chạy install.ps1: thật thì qua UAC (Windows hỏi quyền), khi thử nghiệm thì chạy thẳng
  async function setup(extra) {
    const errFile = path.join(dir, 'setup-error.txt');
    try { fs.unlinkSync(errFile); } catch {}
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-BinDir', binDir, '-TaskName', taskName, '-ErrFile', errFile, ...extra];
    let r;
    if (elevate) {
      const q = s => `'${String(s).replace(/'/g, "''")}'`;
      const inner = args.map(a => (/^-[A-Za-z]+$/.test(a) ? a : `"${a}"`)).join(' ');
      r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `try { $p = Start-Process powershell.exe ${process.env.MEMOFLASH_APPBLOCK_NO_RUNAS ? '' : '-Verb RunAs '}-WindowStyle Hidden -Wait -PassThru -ArgumentList ${q(inner)}; exit $p.ExitCode } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 2 }`],
      { timeout: 180000 });
      if (!r.ok && r.err?.code === 2) throw new Error('Chưa được Windows cho phép (bấm "Có" ở bảng hỏi quyền)');
    } else {
      r = await run('powershell.exe', args, { timeout: 120000 });
    }
    if (!r.ok) throw new Error((readText(errFile) || r.stderr || r.stdout || 'cài đặt thất bại').trim().slice(-300));
  }

  async function status() {
    if (!IS_WIN || !CSC) return { supported: false };
    const [task, info] = await Promise.all([taskExists(), processInfo()]);
    const installed = task && fs.existsSync(EXE);
    const log = readText(LOG).split(/\r?\n/).filter(Boolean).slice(-5).reverse();
    return { supported: true, installed, outdated: installed && readText(INSTALLED) !== srcHash(), running: Boolean(info), memMB: info?.memMB || 0, log };
  }

  // Bật: chưa cài hoặc có bản mới → cài (Windows hỏi quyền 1 lần); đã cài → chỉ chạy lại tác vụ
  const install = () => serial(async () => {
    if (!IS_WIN || !CSC) throw new Error('Máy này không có .NET Framework để chạy phần chặn app');
    fs.mkdirSync(dir, { recursive: true });
    writeConfig();
    const hash = await build();
    if (!(await taskExists()) || !fs.existsSync(EXE) || readText(INSTALLED) !== hash) {
      await dropOldRunKey();
      await stopStaged();
      await setup(['-Src', STAGE, '-ConfigDir', dir, ...(elevate ? [] : ['-RunLevel', 'Limited', '-NoTrigger'])]);
      fs.writeFileSync(INSTALLED, hash);
    } else if (!(await processInfo())) {
      await run(SCHTASKS, ['/Run', '/TN', taskName]);
    }
    for (let i = 0; i < 40 && !(await processInfo()); i++) await sleep(100);
  });

  // Tắt: config ghi enabled 0 → chương trình tự thoát (bản quyền admin không tắt từ ngoài được); tác vụ vẫn để,
  // lần đăng nhập sau nó mở lên thấy đang tắt là thoát ngay. Gỡ hẳn = remove().
  const uninstall = () => serial(async () => {
    if (!IS_WIN) return;
    const info = await processInfo();
    if (info) { try { process.kill(info.pid); } catch {} }
  });

  const remove = () => serial(async () => {
    if (!IS_WIN) return;
    if (await taskExists()) await setup(['-Remove']);
    try { fs.unlinkSync(INSTALLED); } catch {}
  });

  // Server mở lên / app vừa bật lại: đã cài + đang bật mà chương trình không chạy → chạy lại tác vụ (không cần hỏi quyền)
  const resume = () => serial(async () => {
    if (!IS_WIN || !CSC || !lastConfigEnabled() || (await processInfo()) || !(await taskExists())) return;
    await run(SCHTASKS, ['/Run', '/TN', taskName]);
  });
  const lastConfigEnabled = () => (lastConfig ? Boolean(lastConfig.enabled) : /^enabled 1$/m.test(readText(CONFIG)));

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
      const title = String(p.t || '').trim();
      // app chạy quyền admin (vd: Genshin) không đọc được mô tả → lấy tiêu đề cửa sổ nếu ngắn
      out.set(exe, { exe, label: String(p.d || (title.length <= 30 ? title : '') || p.n || exe).trim().slice(0, 40), title: title.slice(0, 80) });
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
            else if (body.action === 'remove') await remove();
            else { sendJson(res, 400, { error: 'action không hợp lệ' }); return; }
            sendJson(res, 200, await status());
          } catch (e) { sendJson(res, 500, { error: e.message }); }
        });
        return;
      }
      sendJson(res, 404, { error: 'Not found' });
    } catch (e) { sendJson(res, 500, { error: e.message }); }
  }

  return { setConfig, handle, resume, status, install, uninstall, remove };
};
module.exports.normExe = normExe;
module.exports.configText = configText;
