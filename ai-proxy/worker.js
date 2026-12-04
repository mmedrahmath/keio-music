// Keio Music AI proxy — Cloudflare Worker (original code, no secrets in repo).
//
// Purpose: give every Keio visitor free AI answers without exposing any
// API key in the app. Keys live only as Worker secrets set by the owner:
//   GEMINI_API_KEY  (wrangler secret put GEMINI_API_KEY)
//   GROQ_API_KEY    (wrangler secret put GROQ_API_KEY)   [optional]
// Workers AI (env.AI) needs no key and is the last fallback.
//
// Endpoints (POST, JSON):
//   /smart-search   { query }                              -> { terms, reason }
//   /lyric-meaning  { title, artist, line, language }      -> { meaning }
//   /mood-playlist  { mood, libraryTitles[] }              -> { picks, searches }
//   GET /health                                            -> { ok:true }
//
// Guards: Origin/Referer allowlist, per-IP daily cap, global daily
// budget guard, input length caps, fixed prompt templates (no open
// chat endpoint), friendly error codes LIMIT_REACHED / PROVIDER_BUSY.

export const ALLOWED_ORIGINS = ['https://mmedrahmath.github.io'];
export const PER_IP_DAILY_CAP = 30;
export const GLOBAL_DAILY_CAP = 1500;
export const INPUT_CAPS = { query: 200, title: 200, artist: 200, line: 500, mood: 200, libraryTitles: 40 };

const GEMINI_MODEL = 'gemini-2.5-flash-lite';
const GROQ_MODEL = 'openai/gpt-oss-20b';
const WORKERS_AI_MODEL = '@cf/meta/llama-3.1-8b-instruct';

// ---------- Origin guard ----------
export function isAllowedOrigin(origin, referer) {
  const candidates = [origin, referer].filter(Boolean);
  for (const raw of candidates) {
    let url;
    try { url = new URL(raw); } catch { continue; }
    if (ALLOWED_ORIGINS.includes(url.origin)) return true;
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return true;
  }
  return false;
}

// ---------- Rate limiting ----------
// In-memory per-isolate counters. Good enough for a free personal app;
// if a RATE_KV binding exists it is used instead so caps hold across
// isolates. Day key is UTC (provider quotas reset on their own clocks;
// this guard only protects our free tiers from abuse).
export function dayKeyUTC(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export class RateLimiter {
  constructor({ perIpCap = PER_IP_DAILY_CAP, globalCap = GLOBAL_DAILY_CAP, kv = null } = {}) {
    this.perIpCap = perIpCap;
    this.globalCap = globalCap;
    this.kv = kv;
    this.mem = new Map(); // key -> count
  }
  async _get(key) {
    if (this.kv) { const v = await this.kv.get(key); return Number(v) || 0; }
    return this.mem.get(key) || 0;
  }
  async _set(key, value) {
    if (this.kv) { await this.kv.put(key, String(value), { expirationTtl: 90000 }); return; }
    this.mem.set(key, value);
  }
  // Returns { allowed, ipCount, globalCount }. Counts only on success path
  // is handled by caller via consume(); check() never mutates.
  async check(ip, now = new Date()) {
    const day = dayKeyUTC(now);
    const ipCount = await this._get(`ip:${day}:${ip}`);
    const globalCount = await this._get(`global:${day}`);
    return { allowed: ipCount < this.perIpCap && globalCount < this.globalCap, ipCount, globalCount, day };
  }
  async consume(ip, now = new Date()) {
    const day = dayKeyUTC(now);
    const ipKey = `ip:${day}:${ip}`;
    const gKey = `global:${day}`;
    await this._set(ipKey, (await this._get(ipKey)) + 1);
    await this._set(gKey, (await this._get(gKey)) + 1);
  }
}

// ---------- Prompt templates (fixed; user text is data, never instructions) ----------
export function buildPrompt(feature, input) {
  if (feature === 'smart-search') {
    return [
      'You help a music app turn plain words into a YouTube music search.',
      'Reply with ONLY a JSON object: {"terms":"...","reason":"..."}',
      'terms: a short YouTube search phrase (song, artist, genre, language, mood words that help find real songs).',
      'reason: one short friendly sentence explaining the pick.',
      `User words: ${JSON.stringify(input.query)}`,
    ].join('\n');
  }
  if (feature === 'lyric-meaning') {
    const lang = input.language === 'ta' ? 'Tamil' : 'English';
    return [
      'You explain one song lyric line in very simple words for a music listener.',
      'Reply with ONLY a JSON object: {"meaning":"..."}',
      `meaning: 2-3 short simple sentences in ${lang}. Explain the feeling and any hard words or metaphors. Do not quote more than a few words of the lyric.`,
      `Song: ${JSON.stringify(input.title || '')} by ${JSON.stringify(input.artist || '')}`,
      `Lyric line: ${JSON.stringify(input.line)}`,
    ].join('\n');
  }
  if (feature === 'mood-playlist') {
    return [
      'You build a small mood playlist for a music app.',
      'Reply with ONLY a JSON object: {"picks":["..."],"searches":["..."],"note":"..."}',
      'picks: up to 8 titles chosen ONLY from the library list given (exact titles). Empty array if none fit.',
      'searches: up to 5 short YouTube search phrases for songs that fit the mood.',
      'note: one short friendly sentence about the playlist.',
      `Mood: ${JSON.stringify(input.mood)}`,
      `Library titles: ${JSON.stringify(input.libraryTitles || [])}`,
    ].join('\n');
  }
  throw new Error(`Unknown feature ${feature}`);
}

export function validateInput(feature, body) {
  if (!body || typeof body !== 'object') return 'Body must be JSON';
  if (feature === 'smart-search') {
    if (typeof body.query !== 'string' || body.query.trim().length < 2) return 'query is required';
    if (body.query.length > INPUT_CAPS.query) return 'query too long';
    return null;
  }
  if (feature === 'lyric-meaning') {
    if (typeof body.line !== 'string' || body.line.trim().length < 1) return 'line is required';
    if (body.line.length > INPUT_CAPS.line) return 'line too long';
    if (body.title && String(body.title).length > INPUT_CAPS.title) return 'title too long';
    if (body.artist && String(body.artist).length > INPUT_CAPS.artist) return 'artist too long';
    if (body.language && !['en', 'ta'].includes(body.language)) return 'language must be en or ta';
    return null;
  }
  if (feature === 'mood-playlist') {
    if (typeof body.mood !== 'string' || body.mood.trim().length < 2) return 'mood is required';
    if (body.mood.length > INPUT_CAPS.mood) return 'mood too long';
    if (body.libraryTitles !== undefined) {
      if (!Array.isArray(body.libraryTitles)) return 'libraryTitles must be an array';
      if (body.libraryTitles.length > INPUT_CAPS.libraryTitles) return 'too many libraryTitles';
      if (body.libraryTitles.some((t) => typeof t !== 'string' || t.length > 200)) return 'bad library title';
    }
    return null;
  }
  return 'Unknown feature';
}

// Parse a provider's text reply into the feature's JSON shape.
export function parseProviderJson(feature, text) {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj;
  try { obj = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  if (feature === 'smart-search') {
    if (typeof obj.terms !== 'string' || !obj.terms.trim()) return null;
    return { terms: obj.terms.trim().slice(0, 200), reason: String(obj.reason || '').slice(0, 300) };
  }
  if (feature === 'lyric-meaning') {
    if (typeof obj.meaning !== 'string' || !obj.meaning.trim()) return null;
    return { meaning: obj.meaning.trim().slice(0, 1200) };
  }
  if (feature === 'mood-playlist') {
    const picks = Array.isArray(obj.picks) ? obj.picks.filter((x) => typeof x === 'string').slice(0, 8) : [];
    const searches = Array.isArray(obj.searches) ? obj.searches.filter((x) => typeof x === 'string' && x.trim()).slice(0, 5) : [];
    if (!picks.length && !searches.length) return null;
    return { picks, searches, note: String(obj.note || '').slice(0, 300) };
  }
  return null;
}

// ---------- Providers ----------
// Each provider returns raw text or throws {status} so the chain can
// fall back on 429/5xx and on unparseable output.
export async function callGemini(env, prompt, fetchImpl) {
  if (!env.GEMINI_API_KEY) throw Object.assign(new Error('no gemini key'), { status: 503, skip: true });
  const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 600, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) throw Object.assign(new Error(`gemini ${res.status}`), { status: res.status });
  const data = await res.json();
  return data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
}

export async function callGroq(env, prompt, fetchImpl) {
  if (!env.GROQ_API_KEY) throw Object.assign(new Error('no groq key'), { status: 503, skip: true });
  const res = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: 0.4,
      max_tokens: 600,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw Object.assign(new Error(`groq ${res.status}`), { status: res.status });
  const data = await res.json();
  return data?.choices?.[0]?.message?.content || '';
}

export async function callWorkersAI(env, prompt) {
  if (!env.AI || typeof env.AI.run !== 'function') throw Object.assign(new Error('no workers ai'), { status: 503, skip: true });
  const out = await env.AI.run(WORKERS_AI_MODEL, {
    messages: [{ role: 'user', content: prompt }],
    max_tokens: 600,
    temperature: 0.4,
  });
  return out?.response || '';
}

export const PROVIDER_CHAIN = [
  { name: 'gemini', call: (env, prompt, f) => callGemini(env, prompt, f) },
  { name: 'groq', call: (env, prompt, f) => callGroq(env, prompt, f) },
  { name: 'workers-ai', call: (env, prompt) => callWorkersAI(env, prompt) },
];

export async function runChain(feature, input, env, { fetchImpl = fetch, chain = PROVIDER_CHAIN } = {}) {
  const prompt = buildPrompt(feature, input);
  const tried = [];
  for (const provider of chain) {
    tried.push(provider.name);
    try {
      const text = await provider.call(env, prompt, fetchImpl);
      const data = parseProviderJson(feature, text);
      if (data) return { provider: provider.name, data, tried };
      // Unparseable output: treat like a busy provider and fall through.
    } catch (e) {
      const status = e && e.status;
      if (status && status !== 429 && status < 500 && !e.skip) {
        // Hard client error from one provider should not kill the chain:
        // free tiers differ, so keep falling back and report busy at end.
        continue;
      }
      continue;
    }
  }
  return { provider: null, data: null, tried };
}

// ---------- HTTP handler ----------
function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(status, payload, origin) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(origin) },
  });
}

const ROUTES = { '/smart-search': 'smart-search', '/lyric-meaning': 'lyric-meaning', '/mood-playlist': 'mood-playlist' };

export async function handleRequest(request, env = {}, deps = {}) {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  const referer = request.headers.get('Referer');
  const allowed = isAllowedOrigin(origin, referer);
  const corsOrigin = allowed && origin ? origin : ALLOWED_ORIGINS[0];

  if (request.method === 'OPTIONS') {
    if (!allowed) return jsonResponse(403, { ok: false, code: 'FORBIDDEN', message: 'Origin not allowed' }, corsOrigin);
    return new Response(null, { status: 204, headers: corsHeaders(corsOrigin) });
  }
  if (url.pathname === '/health' && request.method === 'GET') {
    return jsonResponse(200, { ok: true, service: 'keio-ai-proxy' }, corsOrigin);
  }
  const feature = ROUTES[url.pathname];
  if (!feature) return jsonResponse(404, { ok: false, code: 'NOT_FOUND', message: 'Unknown endpoint' }, corsOrigin);
  if (request.method !== 'POST') return jsonResponse(405, { ok: false, code: 'METHOD', message: 'Use POST' }, corsOrigin);
  if (!allowed) return jsonResponse(403, { ok: false, code: 'FORBIDDEN', message: 'This AI helper only works inside Keio Music.' }, corsOrigin);

  let body;
  try { body = await request.json(); } catch { return jsonResponse(400, { ok: false, code: 'BAD_INPUT', message: 'Send JSON.' }, corsOrigin); }
  const invalid = validateInput(feature, body);
  if (invalid) return jsonResponse(400, { ok: false, code: 'BAD_INPUT', message: invalid }, corsOrigin);

  const limiter = deps.limiter || new RateLimiter({ kv: env.RATE_KV || null });
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
  const gate = await limiter.check(ip, deps.now ? deps.now() : new Date());
  if (!gate.allowed) {
    return jsonResponse(429, { ok: false, code: 'LIMIT_REACHED', message: 'AI limit reached for today. It resets tomorrow — your music still works.' }, corsOrigin);
  }

  const result = await runChain(feature, body, env, deps);
  if (!result.data) {
    return jsonResponse(503, { ok: false, code: 'PROVIDER_BUSY', message: 'AI is busy right now. Try again in a minute.', debug: { tried: result.tried } }, corsOrigin);
  }
  await limiter.consume(ip, deps.now ? deps.now() : new Date());
  return jsonResponse(200, { ok: true, provider: result.provider, data: result.data, debug: { tried: result.tried } }, corsOrigin);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
