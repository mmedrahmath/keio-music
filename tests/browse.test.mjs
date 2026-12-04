// Tests for js/browse.js + js/ai.js (mocked fetch/storage, no real quota).
import {
  normalizeQuery, searchCacheKey, pacificDayKey, cacheGet, cacheSet, cacheGetStale,
  quotaState, quotaSpend, canSpendSearch, filterPlayable, mapPlaylistItems,
  searchYouTubeCached, fetchPlaylistSection, parseSuggestions, QUOTA_COSTS,
} from '../js/browse.js';
import { hashInput, aiCacheKey, aiSmartSearch, AiError } from '../js/ai.js';

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; } else { fail++; console.error(`FAIL: ${name}`); } }

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _map: m };
}
function jsonRes(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body }; }

// Cache keys / normalization
check('normalize', normalizeQuery('  Tamil   Rain  Songs ') === 'tamil rain songs');
check('search key stable', searchCacheKey('Rain Songs') === searchCacheKey(' rain  songs '));

// Pacific day key format
check('pacific day format', /^\d{4}-\d{2}-\d{2}$/.test(pacificDayKey(new Date('2026-12-04T05:00:00Z'))));

// Cache TTL
const st = memStorage();
cacheSet(st, 'k', { v: 1 }, 1000, 10000);
check('cache hit fresh', cacheGet(st, 'k', 10500)?.v === 1);
check('cache miss expired', cacheGet(st, 'k', 12000) === null);
check('stale still readable', cacheGetStale(st, 'k')?.v === 1);

// Quota accounting
const qs = memStorage();
const now = new Date('2026-12-04T10:00:00Z');
check('quota starts 0', quotaState(qs, now).units === 0);
quotaSpend(qs, QUOTA_COSTS.search, now);
quotaSpend(qs, QUOTA_COSTS.videos, now);
check('quota sums', quotaState(qs, now).units === 101);
check('search allowed under budget', canSpendSearch(qs, now));
quotaSpend(qs, 8000, now);
check('search blocked over budget', !canSpendSearch(qs, now));

// Filtering: drop non-embeddable + shorts, keep songs
const filtered = filterPlayable([
  { youtubeId: 'a', duration: 200, embeddable: true },
  { youtubeId: 'b', duration: 20, embeddable: true },
  { youtubeId: 'c', duration: 300, embeddable: false },
  { youtubeId: 'd', duration: 180, embeddable: true },
  { youtubeId: 'e', duration: 190, embeddable: true },
]);
check('filter keeps songs only', filtered.map((r) => r.youtubeId).join(',') === 'a,d,e');

// Playlist mapping skips private videos
const mapped = mapPlaylistItems([
  { contentDetails: { videoId: 'v1' }, snippet: { title: 'Song One', channelTitle: 'Ch', thumbnails: {} } },
  { contentDetails: { videoId: 'v2' }, snippet: { title: 'Private video', thumbnails: {} } },
]);
check('playlist map skips private', mapped.length === 1 && mapped[0].youtubeId === 'v1');

// Search: first call spends quota, second is a 0-quota cache hit
const ss = memStorage();
let fetchCount = 0;
const fakeFetch = async (url) => {
  fetchCount++;
  if (url.includes('/search?')) return jsonRes(200, { items: [{ id: { videoId: 'vid12345678' }, snippet: { title: 'Rain &amp; Song', channelTitle: 'Singer', channelId: 'UCx', thumbnails: { high: { url: 't.jpg' } } } }] });
  if (url.includes('/videos?')) return jsonRes(200, { items: [{ id: 'vid12345678', contentDetails: { duration: 'PT3M20S' }, status: { embeddable: true } }] });
  throw new Error(`unexpected ${url}`);
};
const first = await searchYouTubeCached('rain song', { fetchImpl: fakeFetch, apiKey: 'test', storage: ss, now });
check('search returns decoded', first.results[0].title === 'Rain & Song' && first.results[0].duration === 200);
check('search spent 101 units', quotaState(ss, now).units === 101);
const callsAfterFirst = fetchCount;
const second = await searchYouTubeCached('Rain  Song', { fetchImpl: fakeFetch, apiKey: 'test', storage: ss, now });
check('repeat search cache hit', second.fromCache === true && fetchCount === callsAfterFirst);
check('repeat search 0 new quota', quotaState(ss, now).units === 101);

// Quota guard: over-budget search throws quota with stale cache attached
quotaSpend(ss, 9000, now);
let quotaErr = null;
try { await searchYouTubeCached('brand new query', { fetchImpl: fakeFetch, apiKey: 'test', storage: ss, now }); } catch (e) { quotaErr = e; }
check('over-budget throws quota', quotaErr && quotaErr.kind === 'quota' && Array.isArray(quotaErr.cachedResults));

// Playlist section: 1-unit playlistItems + 1-unit durations, then cached
const ps = memStorage();
let plCalls = 0;
const plFetch = async (url) => {
  plCalls++;
  if (url.includes('/playlistItems?')) return jsonRes(200, { items: [{ contentDetails: { videoId: 'vid12345678' }, snippet: { title: 'Tamil Song', videoOwnerChannelTitle: 'T-Series Tamil', videoOwnerChannelId: 'UCt', thumbnails: {} } }] });
  if (url.includes('/videos?')) return jsonRes(200, { items: [{ id: 'vid12345678', contentDetails: { duration: 'PT4M' }, status: { embeddable: true } }] });
  throw new Error(`unexpected ${url}`);
};
const pl1 = await fetchPlaylistSection('PLtest', { fetchImpl: plFetch, apiKey: 'test', storage: ps, now });
check('playlist section loads', pl1.results.length === 1 && pl1.results[0].duration === 240);
check('playlist spent 2 units', quotaState(ps, now).units === 2);
const plCallsAfter = plCalls;
const pl2 = await fetchPlaylistSection('PLtest', { fetchImpl: plFetch, apiKey: 'test', storage: ps, now });
check('playlist cached 0 quota', pl2.fromCache === true && plCalls === plCallsAfter && quotaState(ps, now).units === 2);

// Suggestions parsing
check('suggestions parse', parseSuggestions(['rain', ['rain songs', 'rain tamil']]).length === 2);
check('suggestions parse youtube pairs', parseSuggestions(['anuv ja', [['anuv jain songs', 0, [512]], ['anuv jain husn', 0]]]).join('|') === 'anuv jain songs|anuv jain husn');
check('suggestions bad shape', parseSuggestions(null).length === 0);

// AI client: hash + cache + limit mapping
check('hash stable', hashInput('abc') === hashInput('abc') && hashInput('abc') !== hashInput('abd'));
check('ai key differs by input', aiCacheKey('smart-search', { query: 'a' }) !== aiCacheKey('smart-search', { query: 'b' }));
const as = memStorage();
let aiCalls = 0;
const aiFetch = async () => { aiCalls++; return jsonRes(200, { ok: true, provider: 'gemini', data: { terms: 'tamil rain songs', reason: 'fits' } }); };
const a1 = await aiSmartSearch('rainy night songs', { fetchImpl: aiFetch, storage: as, proxyUrl: 'https://proxy.example' });
check('ai smart search ok', a1.data.terms === 'tamil rain songs');
const a2 = await aiSmartSearch('rainy night songs', { fetchImpl: aiFetch, storage: as, proxyUrl: 'https://proxy.example' });
check('ai repeat from cache', a2.fromCache === true && aiCalls === 1);
let limitErr = null;
try {
  await aiSmartSearch('other', { fetchImpl: async () => jsonRes(429, { ok: false, code: 'LIMIT_REACHED', message: 'x' }), storage: memStorage(), proxyUrl: 'https://proxy.example' });
} catch (e) { limitErr = e; }
check('ai limit mapped', limitErr instanceof AiError && limitErr.kind === 'limit');
let unsetErr = null;
try { await aiSmartSearch('x', { fetchImpl: aiFetch, storage: memStorage(), proxyUrl: '' }); } catch (e) { unsetErr = e; }
check('ai unset degrades', unsetErr instanceof AiError && unsetErr.kind === 'unavailable');

console.log(`browse+ai tests: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
