(() => {
  const $ = id => document.getElementById(id);

  function render(state) {
    const domains = Array.isArray(state?.domains) ? state.domains : [];
    const active = Boolean(state?.active) && domains.length > 0;
    const paused = Boolean(state?.paused);
    const strict = Boolean(state?.strict);
    const box = $('statusBox');
    box.classList.toggle('on', active);
    $('statusTitle').textContent = !active
      ? '⏸ Chưa chặn (ngoài giờ / chưa bấm giờ)'
      : state.mode === 'schedule'
        ? `🕗 Đang chặn theo giờ (${domains.length} trang)`
      : paused
        ? `⏸ Đang tạm dừng — vẫn chặn ${domains.length} trang`
        : strict
          ? `🔒 Đang khóa Pomodoro (${domains.length} trang)`
          : `🛡️ Đang chặn ${domains.length} trang web`;
    $('statusSub').textContent = !active
      ? 'Bấm ▶ Bắt đầu ở Góc học tập để chặn ngay, hoặc đặt lịch chặn theo giờ ở đó.'
      : state.mode === 'schedule'
        ? `${state.label || 'Khung giờ'} · tới ${new Date(state.endsAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`
      : strict
        ? (state.label ? `${state.label} · Hoàn thành hết phiên mới mở khóa` : 'Hoàn thành hết phiên Pomodoro để mở khóa')
        : (state.label ? `Đang học: ${state.label}` : 'Đồng hồ tập trung đang chạy');
    $('siteChips').innerHTML = domains.map(d => `<span class="chip">${d}</span>`).join('');
  }

  chrome.runtime.sendMessage({ type: 'GET_STATE' }).then(render).catch(() => {});
  $('openBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'FOCUS_MEMOFLASH' }).catch(() => {});
    window.close();
  });
  $('syncBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'SYNC_SERVER' }).then(res => {
      if (res?.state) render(res.state);
    }).catch(() => {});
  });
})();
