// Keio Music — Song Quiz pure logic (original code).

function shuffle(arr, rng = Math.random) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Build 4 title options (correct + 3 distractors) with unique titles.
export function generateOptions(tracks = [], correctId, rng = Math.random) {
  const playable = tracks.filter((t) => t && t.title);
  const correct = playable.find((t) => t.id === correctId) || playable[0];
  if (!correct) return [];
  const seen = new Set([correct.title.trim().toLowerCase()]);
  const distractors = [];
  for (const t of shuffle(playable.filter((t) => t.id !== correct.id), rng)) {
    const key = t.title.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    distractors.push(t);
    if (distractors.length === 3) break;
  }
  return shuffle([correct, ...distractors], rng).map((t) => ({
    id: t.id, title: t.title, artist: t.artist || '', correct: t.id === correct.id,
  }));
}

export function pickQuizTrack(tracks = [], rng = Math.random, excludeIds = []) {
  const pool = tracks.filter((t) => t && (t.source === 'local' || t.source === 'demo') && !excludeIds.includes(t.id));
  const use = pool.length ? pool : tracks.filter((t) => t && (t.source === 'local' || t.source === 'demo'));
  if (!use.length) return null;
  return use[Math.floor(rng() * use.length)];
}

// Points: base 100, faster answer earns up to +50, streak adds +10 each (max +50).
export function scoreAnswer({ correct, secondsLeft = 0, roundSeconds = 15, streak = 0 }) {
  if (!correct) return 0;
  const speedBonus = Math.round(50 * Math.max(0, Math.min(1, secondsLeft / roundSeconds)));
  const streakBonus = Math.min(50, Math.max(0, streak) * 10);
  return 100 + speedBonus + streakBonus;
}

export function quizGrade(score, rounds) {
  if (!rounds) return '—';
  const avg = score / rounds;
  if (avg >= 160) return 'Music Master';
  if (avg >= 120) return 'Super Listener';
  if (avg >= 80) return 'Good Ear';
  if (avg >= 40) return 'Keep Practising';
  return 'Just Warming Up';
}
