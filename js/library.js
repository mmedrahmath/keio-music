// Keio Music — library pure logic (original code).

export function normalizeKey(title = '', artist = '') {
  const norm = (s) => String(s).toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(feat|ft|featuring|remaster(ed)?|official|video|audio|lyrics?)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim().replace(/\s+/g, ' ');
  return `${norm(title)}|${norm(artist)}`;
}

// Groups of tracks sharing the same normalized title+artist (size > 1).
export function findDuplicates(tracks = []) {
  const groups = new Map();
  for (const t of tracks) {
    if (!t || !t.title) continue;
    const key = normalizeKey(t.title, t.artist);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  return [...groups.entries()]
    .filter(([, items]) => items.length > 1)
    .map(([key, items]) => ({ key, items: [...items].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)) }));
}

// Cleanup plan: keep the earliest copy, remove the rest.
export function duplicateCleanupPlan(tracks = []) {
  const keep = new Set();
  const remove = [];
  for (const g of findDuplicates(tracks)) {
    keep.add(g.items[0].id);
    for (const extra of g.items.slice(1)) remove.push(extra.id);
  }
  return { keepIds: [...keep], removeIds: remove };
}

export function searchTracks(tracks = [], query = '', filter = 'all') {
  const q = String(query).trim().toLowerCase();
  return tracks.filter((t) => {
    if (filter === 'favorites' && !t.favorite) return false;
    if (filter !== 'all' && filter !== 'favorites' && t.source !== filter) return false;
    if (!q) return true;
    return `${t.title} ${t.artist} ${t.album || ''}`.toLowerCase().includes(q);
  });
}

export function parseFilenameMeta(filename = '') {
  const base = String(filename).replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
  const parts = base.split(/\s+-\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { artist: 'Unknown Artist', title: base || 'Untitled' };
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m % 60).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function makeId(prefix = 't') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

// Deterministic generated cover art (SVG data URI) for tracks without
// embedded artwork: gradient hue + pattern variant from a title hash,
// with a big initial letter. Pure function — unit-testable.
export function coverArt(track = {}) {
  const seedStr = `${track.title || 'Keio'}|${track.artist || ''}`;
  let h = 0;
  for (let i = 0; i < seedStr.length; i++) h = (h * 31 + seedStr.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  const hue2 = (hue + 40 + (h % 60)) % 360;
  const variant = h % 3;
  const titleStr = String(track.title || 'Keio').trim();
  const numSuffix = titleStr.match(/(\d+)\s*$/);
  const letter = numSuffix ? numSuffix[1] : (titleStr[0] || 'K').toUpperCase();
  const patterns = [
    `<circle cx='78' cy='24' r='30' fill='rgba(255,255,255,0.16)'/><circle cx='88' cy='34' r='18' fill='rgba(255,255,255,0.12)'/><circle cx='16' cy='86' r='22' fill='rgba(0,0,0,0.18)'/>`,
    `<path d='M0 78 Q 25 62 50 78 T 100 78 V100 H0 Z' fill='rgba(255,255,255,0.14)'/><path d='M0 88 Q 25 74 50 88 T 100 88 V100 H0 Z' fill='rgba(0,0,0,0.16)'/>`,
    `<rect x='-10' y='70' width='130' height='10' fill='rgba(255,255,255,0.14)' transform='rotate(-18 50 50)'/><rect x='-10' y='86' width='130' height='6' fill='rgba(0,0,0,0.16)' transform='rotate(-18 50 50)'/>`,
  ];
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='hsl(${hue},72%,46%)'/><stop offset='1' stop-color='hsl(${hue2},78%,30%)'/></linearGradient></defs><rect width='100' height='100' fill='url(#g)'/>${patterns[variant]}<text x='50' y='66' font-family='system-ui,sans-serif' font-size='46' font-weight='800' fill='rgba(255,255,255,0.92)' text-anchor='middle'>${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
