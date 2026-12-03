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
