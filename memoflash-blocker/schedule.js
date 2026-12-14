/* Lịch chặn web theo giờ – dùng chung cho tiện ích (background.js) và app (focus.js).
   Lịch: { enabled, entries: [{ id, name, days: [0..6] (0 = Chủ nhật), from: 'HH:MM', to: 'HH:MM' }] }
   Giờ kết thúc nhỏ hơn giờ bắt đầu = qua nửa đêm (vd. 21:00 → 01:00). */
(root => {
  const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

  function normalize(raw) {
    const entries = (Array.isArray(raw?.entries) ? raw.entries : []).slice(0, 20).map(e => ({
      id: String(e?.id || ''),
      name: String(e?.name || '').slice(0, 30),
      days: [...new Set((Array.isArray(e?.days) ? e.days : []).map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
      from: TIME.test(e?.from) ? e.from : '',
      to: TIME.test(e?.to) ? e.to : '',
    }));
    return { enabled: Boolean(raw?.enabled), entries };
  }

  /** Đang trong giờ chặn không, tới lúc nào hết, và lần đổi trạng thái kế tiếp (để hẹn giờ) */
  function status(raw, now = Date.now(), snoozeUntil = 0) {
    const none = { active: false, label: '', endsAt: 0, nextAt: 0 };
    const sched = normalize(raw);
    if (!sched.enabled) return none;
    const today = new Date(now);
    const at = (offset, hm) => {
      const [h, m] = hm.split(':').map(Number);
      return new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset, h, m);
    };
    const windows = [];
    for (const e of sched.entries) {
      if (!e.from || !e.to || e.from === e.to) continue;
      for (let i = -1; i <= 8; i++) {
        const start = at(i, e.from);
        if (!e.days.includes(start.getDay())) continue;
        const end = at(e.to < e.from ? i + 1 : i, e.to);
        if (end.getTime() > now) windows.push({ start: start.getTime(), end: end.getTime(), name: e.name });
      }
    }
    windows.sort((a, b) => a.start - b.start);
    const bounds = windows.flatMap(w => [w.start, w.end]).filter(t => t > now);
    const nextAt = bounds.length ? Math.min(...bounds) : 0;
    const cur = windows.find(w => w.start <= now);
    if (!cur) return { ...none, nextAt };
    // Hai khung giờ nối nhau (8–12 rồi 12–17) → tính là một mạch
    let endsAt = cur.end;
    for (const w of windows) if (w.start <= endsAt && w.end > endsAt) endsAt = w.end;
    if (snoozeUntil > now) return { ...none, nextAt: Math.min(nextAt, snoozeUntil), snoozed: true };
    return { active: true, label: cur.name, endsAt, nextAt };
  }

  root.memoBlockSchedule = { normalize, status };
})(typeof self !== 'undefined' ? self : globalThis);
