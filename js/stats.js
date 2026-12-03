// Keio Music — listening stats pure logic (original code).
// Events: { trackId, title, artist, seconds, day: 'YYYY-MM-DD', ts }

export function dayKey(date = new Date()) {
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function shiftDay(key, delta) {
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  return dayKey(dt);
}

// Current streak: consecutive days ending today (or yesterday if today
// has no listening yet, so the streak is not shown as broken in the morning).
export function streakFromDays(daySet, today = dayKey()) {
  const days = daySet instanceof Set ? daySet : new Set(daySet || []);
  let cursor = today;
  if (!days.has(cursor)) {
    cursor = shiftDay(today, -1);
    if (!days.has(cursor)) return 0;
  }
  let streak = 0;
  while (days.has(cursor)) {
    streak++;
    cursor = shiftDay(cursor, -1);
  }
  return streak;
}

export function longestStreak(daySet) {
  const days = [...(daySet instanceof Set ? daySet : new Set(daySet || []))].sort();
  let best = 0, run = 0, prev = null;
  for (const d of days) {
    run = prev && shiftDay(prev, 1) === d ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

export function summarize(events = [], now = new Date()) {
  const today = dayKey(now);
  const weekStart = shiftDay(today, -6);
  const monthStart = shiftDay(today, -29);
  const totals = { today: 0, week: 0, month: 0, all: 0 };
  const bySong = new Map();
  const byArtist = new Map();
  const days = new Set();
  for (const e of events) {
    const sec = Math.max(0, Number(e.seconds) || 0);
    if (!sec) continue;
    totals.all += sec;
    if (e.day === today) totals.today += sec;
    if (e.day >= weekStart) totals.week += sec;
    if (e.day >= monthStart) totals.month += sec;
    if (e.day) days.add(e.day);
    const sKey = e.trackId || `${e.title}|${e.artist}`;
    const s = bySong.get(sKey) || { trackId: e.trackId, title: e.title || 'Unknown', artist: e.artist || 'Unknown', seconds: 0, plays: 0 };
    s.seconds += sec; s.plays += 1; bySong.set(sKey, s);
    const a = byArtist.get(e.artist || 'Unknown') || { artist: e.artist || 'Unknown', seconds: 0, plays: 0 };
    a.seconds += sec; a.plays += 1; byArtist.set(e.artist || 'Unknown', a);
  }
  const topSongs = [...bySong.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 10);
  const topArtists = [...byArtist.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 10);
  return {
    minutesToday: Math.round(totals.today / 60),
    minutesWeek: Math.round(totals.week / 60),
    minutesMonth: Math.round(totals.month / 60),
    minutesAll: Math.round(totals.all / 60),
    seconds: totals,
    topSongs, topArtists,
    streak: streakFromDays(days, today),
    longestStreak: longestStreak(days),
    activeDays: days.size,
  };
}

// Estimated streamed data. Local files count as 0 MB.
// bitrateKbps * seconds / 8 / 1024 = MB.
export function estimateMB(bitrateKbps, seconds) {
  return (Math.max(0, Number(bitrateKbps) || 0) * Math.max(0, Number(seconds) || 0)) / 8 / 1024;
}

export function dataUsage(events = [], now = new Date()) {
  const today = dayKey(now);
  const monthStart = shiftDay(today, -29);
  let todayMB = 0, monthMB = 0;
  for (const e of events) {
    const mb = e.source === 'local' ? 0 : estimateMB(e.bitrateKbps || 128, e.seconds);
    if (e.day === today) todayMB += mb;
    if (e.day >= monthStart) monthMB += mb;
  }
  return { todayMB: Math.round(todayMB * 10) / 10, monthMB: Math.round(monthMB * 10) / 10 };
}
