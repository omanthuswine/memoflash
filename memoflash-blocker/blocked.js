(() => {
  const STATE_KEY = 'memoflash_block_state';
  const QUOTES = [
    '“Kỷ luật là cầu nối giữa mục tiêu và thành tựu.” — Jim Rohn',
    '“Có công mài sắt, có ngày nên kim.” — Tục ngữ',
    '“Không có việc gì khó, chỉ sợ lòng không bền.” — Hồ Chí Minh',
    '“Động lực giúp bạn bắt đầu. Thói quen giúp bạn tiếp tục.” — Jim Ryun',
    '“Mỗi phiên tập trung nhỏ tạo nên kết quả lớn.”',
  ];

  const params = new URLSearchParams(location.search);
  const site = params.get('site') || 'trang web này';
  const from = params.get('from') || '';
  const targetUrl = /^https?:\/\//i.test(from) ? from : (site.includes('.') ? `https://${site}` : '');

  const $ = id => document.getElementById(id);
  $('siteBadge').textContent = site;
  $('quoteText').textContent = QUOTES[Math.floor(Math.random() * QUOTES.length)];

  let curState = { active: true, paused: false, strict: false, endsAt: 0, remainingMs: 0, label: '', mode: 'pomodoro' };
  let unlocked = false;

  const pad = n => String(n).padStart(2, '0');
  function renderTimer() {
    if (unlocked) return;
    $('subjText').textContent = curState.label ? `📘 Đang học: ${curState.label}` : '⏱️ Đang trong phiên tập trung';
    if (curState.paused) {
      $('shieldIcon').textContent = '🔒';
      $('heading').textContent = 'Đồng hồ đang tạm dừng — web vẫn bị chặn';
      $('subText').textContent = curState.strict
        ? 'Phiên Pomodoro bắt buộc phải hoàn thành hết giờ mới mở khóa. Quay lại MemoFlash và bấm ▶ Tiếp tục nhé!'
        : 'Tạm dừng vẫn giữ chặn web. Quay lại MemoFlash để tiếp tục học hoặc bấm Kết thúc phiên.';
      if (curState.mode === 'pomodoro' && curState.remainingMs > 0) {
        const left = Math.max(0, Math.ceil(curState.remainingMs / 1000));
        const m = Math.floor(left / 60), s = left % 60;
        $('countdownText').textContent = `⏸ Còn ${pad(m)}:${pad(s)}`;
      } else {
        $('countdownText').textContent = '⏸ Đang tạm dừng';
      }
      return;
    }

    $('shieldIcon').textContent = curState.strict ? '🔒' : '🛡️';
    $('heading').textContent = curState.strict ? 'Đang khóa phiên Pomodoro!' : 'Đang trong giờ tập trung!';
    $('subText').textContent = curState.strict
      ? 'Chế độ Pomodoro: bắt buộc hoàn thành hết phiên tập trung mới mở khóa trang này.'
      : 'Trang này tạm thời bị khóa để bạn giữ sự tập trung. Hết phiên hoặc bấm Kết thúc trang sẽ tự mở lại.';
    if (curState.mode === 'pomodoro' && curState.endsAt > 0) {
      const left = Math.max(0, Math.ceil((curState.endsAt - Date.now()) / 1000));
      const m = Math.floor(left / 60), s = left % 60;
      $('countdownText').textContent = `Còn ${pad(m)}:${pad(s)}`;
    } else {
      $('countdownText').textContent = '⏱️ Đang bấm giờ tự do';
    }
  }

  function handleState(state) {
    if (!state) return;
    curState = state;
    if (!state.active && !unlocked) {
      unlocked = true;
      $('shieldIcon').textContent = '☕';
      $('siteBadge').style.color = '#10d9a0';
      $('siteBadge').style.background = 'rgba(16, 217, 160, 0.14)';
      $('siteBadge').style.borderColor = 'rgba(16, 217, 160, 0.35)';
      $('heading').textContent = 'Đã hết phiên tập trung — đã mở khóa!';
      $('subText').textContent = targetUrl
        ? 'Đang tự động mở lại trang cho bạn…'
        : 'Bạn có thể truy cập lại bình thường.';
      $('timerBox').classList.add('hidden');
      if (targetUrl) {
        $('goSiteBtn').classList.remove('hidden');
        setTimeout(() => { location.replace(targetUrl); }, 900);
      }
      return;
    }
    renderTimer();
  }

  $('backBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'FOCUS_MEMOFLASH' }).catch(() => {});
  });
  $('goSiteBtn').addEventListener('click', () => {
    if (targetUrl) location.replace(targetUrl);
  });

  chrome.runtime.sendMessage({ type: 'GET_STATE' }).then(handleState).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STATE_KEY]) handleState(changes[STATE_KEY].newValue);
  });
  setInterval(() => {
    renderTimer();
    chrome.runtime.sendMessage({ type: 'GET_STATE' }).then(handleState).catch(() => {});
  }, 1500);
})();
