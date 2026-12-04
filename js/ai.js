// Keio Music — AI client for the free Cloudflare proxy (original code).
// Set KEIO_AI_PROXY_URL after deploying ai-proxy/ (see ai-proxy/README.md).
// While it is empty, AI features show "coming soon" and Keio works as before.
// Answers are cached on-device so repeats cost no provider quota.

export const KEIO_AI_PROXY_URL = ''; // e.g. 'https://keio-ai-proxy.<name>.workers.dev'

export class AiError extends Error {
  constructor(kind, message) { super(message || kind); this.kind = kind; }
}

export function aiAvailable() { return !!KEIO_AI_PROXY_URL; }

// Small stable hash for cache keys (FNV-1a).
export function hashInput(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

export function aiCacheKey(feature, input) {
  return `${feature}:${hashInput(JSON.stringify(input))}`;
}

const AI_CACHE_KEY = 'keio_ai_cache_v1';
const AI_CACHE_MAX = 200;

function defaultStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

export function aiCacheGet(storage, key) {
  if (!storage) return null;
  try {
    const all = JSON.parse(storage.getItem(AI_CACHE_KEY) || '{}');
    return all[key] ? all[key].data : null;
  } catch { return null; }
}

export function aiCacheSet(storage, key, data, now = Date.now()) {
  if (!storage) return;
  try {
    const all = JSON.parse(storage.getItem(AI_CACHE_KEY) || '{}');
    all[key] = { ts: now, data };
    const keys = Object.keys(all);
    if (keys.length > AI_CACHE_MAX) {
      keys.sort((a, b) => all[a].ts - all[b].ts);
      while (keys.length > AI_CACHE_MAX) delete all[keys.shift()];
    }
    storage.setItem(AI_CACHE_KEY, JSON.stringify(all));
  } catch { /* best-effort */ }
}

async function aiCall(feature, path, input, { fetchImpl = fetch, storage = defaultStorage(), proxyUrl = KEIO_AI_PROXY_URL } = {}) {
  if (!proxyUrl) throw new AiError('unavailable', 'AI is coming soon — one small setup step is left.');
  const key = aiCacheKey(feature, input);
  const cached = aiCacheGet(storage, key);
  if (cached) return { ...cached, fromCache: true };
  let res;
  try {
    res = await fetchImpl(`${proxyUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  } catch { throw new AiError('offline', 'Could not reach the AI helper. Check your connection.'); }
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok || !body || body.ok !== true) {
    const code = body && body.code;
    if (code === 'LIMIT_REACHED') throw new AiError('limit', 'AI limit reached for today. It resets tomorrow — your music still works.');
    if (code === 'PROVIDER_BUSY') throw new AiError('busy', 'AI is busy right now. Try again in a minute.');
    throw new AiError('busy', (body && body.message) || 'AI could not answer right now. Try again in a minute.');
  }
  const out = { data: body.data, provider: body.provider || '' };
  aiCacheSet(storage, key, out);
  return { ...out, fromCache: false };
}

export function aiSmartSearch(query, deps = {}) {
  return aiCall('smart-search', '/smart-search', { query: String(query || '').trim() }, deps);
}

export function aiLyricMeaning({ title, artist, line, language = 'en' }, deps = {}) {
  return aiCall('lyric-meaning', '/lyric-meaning', { title: title || '', artist: artist || '', line: String(line || ''), language }, deps);
}

export function aiMoodPlaylist({ mood, libraryTitles = [] }, deps = {}) {
  return aiCall('mood-playlist', '/mood-playlist', { mood: String(mood || '').trim(), libraryTitles: libraryTitles.slice(0, 40) }, deps);
}
