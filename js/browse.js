// Keio Music — 1-unit YouTube browsing (original code).
//
// Why: YouTube search.list costs 100 quota units; playlistItems.list,
// videos.list and channels.list cost 1 unit each. Home/artist browsing
// therefore runs on 1-unit calls, free-text search stays as the last
// step, and everything is cached on-device so repeats cost 0 quota.
// Daily quota is 10,000 units shared by all Keio visitors and resets
// at midnight Pacific (~1:30 PM IST). We never create extra Google
// projects/keys to multiply quota (that breaks YouTube's rules).
import { KEIO_YT_API_KEY, decodeEntities, parseIsoDuration, ytSearchErrorKind, YtSearchError } from './youtube.js';

const YT_API = 'https://www.googleapis.com/youtube/v3';
export const QUOTA_COSTS = { search: 100, playlistItems: 1, videos: 1, channels: 1 };
export const SEARCH_BUDGET_UNITS = 8000; // stop search.list beyond this; browse keeps headroom
export const TOTAL_BUDGET_UNITS = 9500;
export const SEARCH_TTL_MS = 7 * 24 * 3600 * 1000;
export const BROWSE_TTL_MS = 6 * 3600 * 1000;
export const DURATION_TTL_MS = 30 * 24 * 3600 * 1000;
export const QUOTA_RESET_NOTE = 'Search limit reached for today — it resets around 1:30 PM IST. Home browse sections still work.';

// Curated sections verified live 2026-12-04 (playlist loads + embeddable
// share checked; non-embeddable/short items are filtered at runtime).
export const CURATED_SECTIONS = [
  { id: 'trending', eyebrow: '1-unit browse', title: 'Trending Music in India', kind: 'trending' },
  { id: 'tamil', eyebrow: 'T-Series Tamil', title: 'Tamil Hits', kind: 'playlist', playlistId: 'UUAEv0ANkT221wXsTnxFnBsQ', channelId: 'UCAEv0ANkT221wXsTnxFnBsQ', channelTitle: 'T-Series Tamil' },
  { id: 'nusrat', eyebrow: 'Urdu / Qawwali classics', title: 'Nusrat Fateh Ali Khan', kind: 'playlist', playlistId: 'PL3-p4AK-3bWaTuQEEggG4P_4lR-JZbDXe', channelId: 'UCDJeZCc7CbVc-rEK3bBtCBQ', channelTitle: 'Nusrat Fateh Ali Khan' },
  { id: 'anuv', eyebrow: 'Artist spotlight', title: 'Anuv Jain', kind: 'playlist', playlistId: 'UUafUh796DToiY2U3s7X_WTw', channelId: 'UCafUh796DToiY2U3s7X_WTw', channelTitle: 'Anuv Jain' },
  { id: 'arijit', eyebrow: 'Artist spotlight', title: 'Arijit Singh', kind: 'playlist', playlistId: 'UUtFOW7jJXChfFNoucRFqRmw', channelId: 'UCtFOW7jJXChfFNoucRFqRmw', channelTitle: 'Arijit Singh' },
];

export function normalizeQuery(q = '') {
  return String(q).toLowerCase().replace(/\s+/g, ' ').trim();
}
export function searchCacheKey(q) { return `search:${normalizeQuery(q)}`; }
export function browseCacheKey(id) { return `browse:${id}`; }
export function artistCacheKey(channelId) { return `artist:${channelId}`; }

// Pacific-day key (quota resets midnight Pacific). Intl gives the
// America/Los_Angeles calendar date without manual DST math.
export function pacificDayKey(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

// ---------- Storage (injectable for tests) ----------
function defaultStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}
function readJson(storage, key, fallback) {
  if (!storage) return fallback;
  try { const v = storage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function writeJson(storage, key, value) {
  if (!storage) return;
  try { storage.setItem(key, JSON.stringify(value)); } catch { /* quota full: caching is best-effort */ }
}

const CACHE_KEY = 'keio_yt_cache_v2';
const QUOTA_KEY = 'keio_yt_quota_v1';

export function cacheGet(storage, key, now = Date.now()) {
  const all = readJson(storage, CACHE_KEY, {});
  const entry = all[key];
  if (!entry) return null;
  if (now - entry.ts > entry.ttl) return null;
  return entry.data;
}
export function cacheGetStale(storage, key) {
  const all = readJson(storage, CACHE_KEY, {});
  return all[key] ? all[key].data : null;
}
export function cacheSet(storage, key, data, ttl, now = Date.now()) {
  const all = readJson(storage, CACHE_KEY, {});
  all[key] = { ts: now, ttl, data };
  // Prune oldest entries when the blob grows past ~1.2 MB.
  let json = JSON.stringify(all);
  if (json.length > 1200000) {
    const keys = Object.keys(all).sort((a, b) => all[a].ts - all[b].ts);
    while (keys.length && json.length > 900000) { delete all[keys.shift()]; json = JSON.stringify(all); }
  }
  writeJson(storage, CACHE_KEY, all);
}

export function quotaState(storage, now = new Date()) {
  const day = pacificDayKey(now);
  const saved = readJson(storage, QUOTA_KEY, null);
  if (!saved || saved.day !== day) return { day, units: 0 };
  return { day, units: Number(saved.units) || 0 };
}
export function quotaSpend(storage, units, now = new Date()) {
  const s = quotaState(storage, now);
  s.units += units;
  writeJson(storage, QUOTA_KEY, s);
  return s;
}
export function canSpendSearch(storage, now = new Date()) {
  return quotaState(storage, now).units + QUOTA_COSTS.search <= SEARCH_BUDGET_UNITS;
}
export function canSpendBrowse(storage, now = new Date()) {
  return quotaState(storage, now).units + 1 <= TOTAL_BUDGET_UNITS;
}

// ---------- API helpers ----------
async function ytGet(path, { fetchImpl, apiKey, storage, cost, now }) {
  let res;
  try {
    res = await fetchImpl(`${YT_API}/${path}${path.includes('?') ? '&' : '?'}key=${apiKey}`, { referrerPolicy: 'strict-origin-when-cross-origin' });
  } catch { throw new YtSearchError('network', 'Network error'); }
  quotaSpend(storage, cost, now);
  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch {}
    throw new YtSearchError(ytSearchErrorKind(res.status, body), `YouTube request failed (${res.status})`);
  }
  return res.json();
}

function thumbFor(snippet, videoId) {
  return snippet?.thumbnails?.high?.url || snippet?.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

export function mapVideoItems(items) {
  return (items || []).filter((it) => it && it.id).map((it) => ({
    youtubeId: typeof it.id === 'string' ? it.id : it.id.videoId,
    title: decodeEntities(it.snippet?.title || 'YouTube Video'),
    channel: decodeEntities(it.snippet?.channelTitle || 'YouTube'),
    channelId: it.snippet?.channelId || '',
    thumb: thumbFor(it.snippet, typeof it.id === 'string' ? it.id : it.id.videoId),
    duration: parseIsoDuration(it.contentDetails?.duration || ''),
    embeddable: it.status ? it.status.embeddable !== false : true,
  })).filter((r) => r.youtubeId);
}

export function mapPlaylistItems(items) {
  return (items || []).map((it) => {
    const videoId = it.contentDetails?.videoId || it.snippet?.resourceId?.videoId;
    if (!videoId) return null;
    const title = decodeEntities(it.snippet?.title || 'YouTube Video');
    if (/^(private|deleted) video$/i.test(title)) return null;
    return {
      youtubeId: videoId,
      title,
      channel: decodeEntities(it.snippet?.videoOwnerChannelTitle || it.snippet?.channelTitle || 'YouTube'),
      channelId: it.snippet?.videoOwnerChannelId || it.snippet?.channelId || '',
      thumb: thumbFor(it.snippet, videoId),
      duration: 0,
      embeddable: true,
    };
  }).filter(Boolean);
}

// Drop non-embeddable videos and very short clips (Shorts/teasers in
// uploads playlists). If filtering would empty the list, keep embeddable ones.
// Also removes repeats: same video id twice, or the same song uploaded as
// both "Full Video" and "Audio" by one channel. maxDuration (seconds, 0 =
// off) drops full-album uploads from song sections.
export function titleKey(r) {
  const core = String(r.title || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(full video|full album|full song|official|audio|video song|lyrical|lyrics|hd|4k|remastered|complete version)\b/g, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\u0b80-\u0bff\u0600-\u06ff ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${r.channelId || r.channel || ''}|${core}`;
}
export function filterPlayable(results, { minDuration = 45, maxDuration = 0 } = {}) {
  const seenIds = new Set();
  const seenTitles = new Set();
  const deduped = (results || []).filter((r) => {
    if (!r || !r.youtubeId || seenIds.has(r.youtubeId)) return false;
    seenIds.add(r.youtubeId);
    const k = titleKey(r);
    if (k.length > 12 && seenTitles.has(k)) return false;
    seenTitles.add(k);
    return true;
  });
  const embeddable = deduped.filter((r) => r.embeddable !== false);
  const notLong = embeddable.filter((r) => !maxDuration || ((!r.duration || r.duration <= maxDuration) && !/\bfull album\b|\bnon ?stop\b|\bjukebox\b/i.test(r.title || '')));
  const inRange = notLong.filter((r) => !r.duration || r.duration >= minDuration);
  if (inRange.length >= 3) return inRange;
  return notLong.length ? notLong : embeddable;
}

// Batch durations+embeddable for up to 50 ids per 1-unit call; cached 30d.
export async function enrichDurations(results, { fetchImpl = fetch, apiKey = KEIO_YT_API_KEY, storage = defaultStorage(), now = new Date() } = {}) {
  const out = results.map((r) => ({ ...r }));
  const missing = [];
  for (const r of out) {
    const cached = cacheGet(storage, `dur:${r.youtubeId}`, now.getTime());
    if (cached && Number.isFinite(cached.duration)) { r.duration = cached.duration; r.embeddable = cached.embeddable !== false; }
    else if (!r.duration) missing.push(r.youtubeId);
  }
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    try {
      const data = await ytGet(`videos?part=contentDetails,status&id=${batch.join(',')}`, { fetchImpl, apiKey, storage, cost: QUOTA_COSTS.videos, now });
      const byId = new Map((data.items || []).map((v) => [v.id, { duration: parseIsoDuration(v.contentDetails?.duration), embeddable: v.status?.embeddable !== false }]));
      for (const r of out) {
        const hit = byId.get(r.youtubeId);
        if (hit) { r.duration = hit.duration; r.embeddable = hit.embeddable; cacheSet(storage, `dur:${r.youtubeId}`, hit, DURATION_TTL_MS, now.getTime()); }
      }
    } catch { /* durations are best-effort; playback still works */ }
  }
  return out;
}

// ---------- Browse (1 unit each) ----------
export async function fetchTrending({ fetchImpl = fetch, apiKey = KEIO_YT_API_KEY, storage = defaultStorage(), now = new Date() } = {}) {
  const key = browseCacheKey('trending');
  const cached = cacheGet(storage, key, now.getTime());
  if (cached) return { results: cached, fromCache: true };
  const data = await ytGet('videos?part=snippet,contentDetails,status&chart=mostPopular&videoCategoryId=10&regionCode=IN&maxResults=20', { fetchImpl, apiKey, storage, cost: QUOTA_COSTS.videos, now });
  const results = filterPlayable(mapVideoItems(data.items), { maxDuration: 900 });
  cacheSet(storage, key, results, BROWSE_TTL_MS, now.getTime());
  return { results, fromCache: false };
}

export async function fetchPlaylistSection(playlistId, { fetchImpl = fetch, apiKey = KEIO_YT_API_KEY, storage = defaultStorage(), now = new Date(), maxDuration = 0 } = {}) {
  const key = browseCacheKey(`pl:${playlistId}`);
  const cached = cacheGet(storage, key, now.getTime());
  if (cached) return { results: cached, fromCache: true };
  const data = await ytGet(`playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(playlistId)}&maxResults=50`, { fetchImpl, apiKey, storage, cost: QUOTA_COSTS.playlistItems, now });
  const enriched = await enrichDurations(mapPlaylistItems(data.items), { fetchImpl, apiKey, storage, now });
  const results = filterPlayable(enriched, { maxDuration }).slice(0, 24);
  cacheSet(storage, key, results, BROWSE_TTL_MS, now.getTime());
  return { results, fromCache: false };
}

export async function fetchArtist(channelId, { fetchImpl = fetch, apiKey = KEIO_YT_API_KEY, storage = defaultStorage(), now = new Date() } = {}) {
  const key = artistCacheKey(channelId);
  const cached = cacheGet(storage, key, now.getTime());
  if (cached) return { ...cached, fromCache: true };
  const chData = await ytGet(`channels?part=snippet,contentDetails,statistics&id=${encodeURIComponent(channelId)}`, { fetchImpl, apiKey, storage, cost: QUOTA_COSTS.channels, now });
  const ch = (chData.items || [])[0];
  if (!ch) throw new YtSearchError('http', 'Artist not found');
  const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
  let results = [];
  if (uploads) {
    const pl = await fetchPlaylistSection(uploads, { fetchImpl, apiKey, storage, now });
    results = pl.results;
  }
  const artist = {
    channelId,
    title: decodeEntities(ch.snippet?.title || 'Artist'),
    thumb: ch.snippet?.thumbnails?.high?.url || ch.snippet?.thumbnails?.medium?.url || '',
    subscribers: ch.statistics?.subscriberCount || '',
    results,
  };
  cacheSet(storage, key, artist, BROWSE_TTL_MS, now.getTime());
  return { ...artist, fromCache: false };
}

export async function fetchBrowseSection(section, deps = {}) {
  if (section.kind === 'trending') return fetchTrending(deps);
  // Song sections drop full-album uploads; qawwali classics keep long tracks.
  return fetchPlaylistSection(section.playlistId, { ...deps, maxDuration: section.id === 'nusrat' ? 0 : 900 });
}

// ---------- Search (100 units, cache-first, quota-guarded) ----------
export async function searchYouTubeCached(query, { fetchImpl = fetch, apiKey = KEIO_YT_API_KEY, storage = defaultStorage(), now = new Date() } = {}) {
  const q = String(query || '').trim();
  if (!apiKey) throw new YtSearchError('key', 'No YouTube API key configured');
  if (q.length < 2) return { results: [], fromCache: false };
  const key = searchCacheKey(q);
  const cached = cacheGet(storage, key, now.getTime());
  if (cached) return { results: cached, fromCache: true };
  if (!canSpendSearch(storage, now)) {
    const stale = cacheGetStale(storage, key);
    const err = new YtSearchError('quota', QUOTA_RESET_NOTE);
    err.cachedResults = stale || [];
    throw err;
  }
  let data;
  try {
    data = await ytGet(`search?part=snippet&type=video&videoCategoryId=10&maxResults=20&q=${encodeURIComponent(q)}`, { fetchImpl, apiKey, storage, cost: QUOTA_COSTS.search, now });
  } catch (e) {
    if (e && e.kind === 'quota') e.cachedResults = cacheGetStale(storage, key) || [];
    throw e;
  }
  const base = (data.items || []).filter((it) => it.id && it.id.videoId).map((it) => ({
    youtubeId: it.id.videoId,
    title: decodeEntities(it.snippet?.title || 'YouTube Video'),
    channel: decodeEntities(it.snippet?.channelTitle || 'YouTube'),
    channelId: it.snippet?.channelId || '',
    thumb: thumbFor(it.snippet, it.id.videoId),
    duration: 0,
    embeddable: true,
  }));
  const results = filterPlayable(await enrichDurations(base, { fetchImpl, apiKey, storage, now }));
  cacheSet(storage, key, results, SEARCH_TTL_MS, now.getTime());
  return { results, fromCache: false };
}

// ---------- Autocomplete (no key, no quota; silent degrade) ----------
export function parseSuggestions(data) {
  if (!Array.isArray(data) || !Array.isArray(data[1])) return [];
  // firefox client returns plain strings; youtube client (JSONP)
  // returns [text, type, ...] pairs — normalize both (live-verified).
  return data[1]
    .map((s) => (Array.isArray(s) ? s[0] : s))
    .filter((s) => typeof s === 'string' && s.trim())
    .slice(0, 8);
}

export async function fetchSuggestions(query, { fetchImpl = fetch } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  try {
    const res = await fetchImpl(`https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(q)}`);
    if (res.ok) {
      const items = parseSuggestions(await res.json());
      if (items.length) return items;
    }
  } catch { /* fall through to JSONP */ }
  // Live check 2026-12-04: the plain fetch is blocked cross-origin in
  // the browser, so fall back to JSONP (script tag, same endpoint).
  return fetchSuggestionsJsonp(q);
}

let jsonpSeq = 0;
export function fetchSuggestionsJsonp(query, { timeoutMs = 4000 } = {}) {
  const q = String(query || '').trim();
  if (q.length < 2 || typeof document === 'undefined') return Promise.resolve([]);
  return new Promise((resolve) => {
    const cbName = `keioSuggest${++jsonpSeq}`;
    const script = document.createElement('script');
    const cleanup = () => { try { delete window[cbName]; } catch { window[cbName] = undefined; } script.remove(); };
    const timer = setTimeout(() => { cleanup(); resolve([]); }, timeoutMs);
    window[cbName] = (data) => { clearTimeout(timer); cleanup(); resolve(parseSuggestions(data)); };
    script.onerror = () => { clearTimeout(timer); cleanup(); resolve([]); };
    script.src = `https://suggestqueries.google.com/complete/search?client=youtube&ds=yt&jsonp=${cbName}&q=${encodeURIComponent(q)}`;
    document.head.appendChild(script);
  });
}
