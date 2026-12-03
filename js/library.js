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
// artwork: layered multi-stop gradients, soft shapes, subtle grain and
// album-style typography (artist small-caps over the title) — no giant
// letters. Pure function — unit-testable.
function xmlEsc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
export function coverArt(track = {}) {
  const title = String(track.title || 'Keio').trim() || 'Keio';
  const artist = String(track.artist || '').trim();
  const seedStr = `${title}|${artist}`;
  let h = 0;
  for (let i = 0; i < seedStr.length; i++) h = (h * 31 + seedStr.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  const hue2 = (hue + 35 + (h % 50)) % 360;
  const hue3 = (hue + 80 + (h % 40)) % 360;
  const variant = h % 4;
  const shortTitle = title.length > 24 ? `${title.slice(0, 23)}…` : title;
  const shortArtist = artist.length > 30 ? `${artist.slice(0, 29)}…` : artist;
  const shapes = [
    `<circle cx='158' cy='44' r='52' fill='hsla(${hue2},90%,72%,0.35)' filter='url(#soft)'/><circle cx='178' cy='66' r='30' fill='hsla(${hue3},90%,78%,0.30)' filter='url(#soft)'/><circle cx='30' cy='150' r='40' fill='rgba(0,0,0,0.22)' filter='url(#soft)'/>`,
    `<path d='M0 128 Q 50 104 100 128 T 200 128 V200 H0 Z' fill='rgba(255,255,255,0.13)'/><path d='M0 146 Q 50 124 100 146 T 200 146 V200 H0 Z' fill='rgba(255,255,255,0.09)'/><path d='M0 164 Q 50 144 100 164 T 200 164 V200 H0 Z' fill='rgba(0,0,0,0.18)'/>`,
    `<circle cx='152' cy='58' r='64' fill='none' stroke='rgba(255,255,255,0.20)' stroke-width='10'/><circle cx='152' cy='58' r='42' fill='none' stroke='rgba(255,255,255,0.14)' stroke-width='8'/><circle cx='152' cy='58' r='22' fill='hsla(${hue3},90%,75%,0.30)'/>`,
    `<rect x='-30' y='118' width='270' height='16' fill='rgba(255,255,255,0.13)' transform='rotate(-20 100 100)'/><rect x='-30' y='146' width='270' height='9' fill='rgba(255,255,255,0.09)' transform='rotate(-20 100 100)'/><rect x='-30' y='166' width='270' height='22' fill='rgba(0,0,0,0.16)' transform='rotate(-20 100 100)'/>`,
  ];
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 200'>`
    + `<defs>`
    + `<linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='hsl(${hue},68%,44%)'/><stop offset='0.55' stop-color='hsl(${hue2},72%,32%)'/><stop offset='1' stop-color='hsl(${hue3},76%,20%)'/></linearGradient>`
    + `<radialGradient id='glow' cx='0.22' cy='0.12' r='0.9'><stop offset='0' stop-color='rgba(255,255,255,0.28)'/><stop offset='1' stop-color='rgba(255,255,255,0)'/></radialGradient>`
    + `<linearGradient id='scrim' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='rgba(0,0,0,0)'/><stop offset='1' stop-color='rgba(0,0,0,0.58)'/></linearGradient>`
    + `<filter id='soft' x='-40%' y='-40%' width='180%' height='180%'><feGaussianBlur stdDeviation='10'/></filter>`
    + `<filter id='grain'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix type='matrix' values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.05 0'/></filter>`
    + `</defs>`
    + `<rect width='200' height='200' fill='url(#g)'/>`
    + shapes[variant]
    + `<rect width='200' height='200' fill='url(#glow)'/>`
    + `<rect width='200' height='200' filter='url(#grain)'/>`
    + `<rect y='104' width='200' height='96' fill='url(#scrim)'/>`
    + `<rect x='16' y='150' width='26' height='2' fill='rgba(255,255,255,0.85)'/>`
    + (shortArtist ? `<text x='16' y='168' font-family='system-ui,sans-serif' font-size='9.5' font-weight='600' letter-spacing='2.2' fill='rgba(255,255,255,0.78)'>${xmlEsc(shortArtist.toUpperCase())}</text>` : '')
    + `<text x='16' y='188' font-family='system-ui,sans-serif' font-size='16.5' font-weight='700' letter-spacing='-0.2' fill='rgba(255,255,255,0.97)'>${xmlEsc(shortTitle)}</text>`
    + `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
