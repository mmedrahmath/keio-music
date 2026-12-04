// Tests for ai-proxy/worker.js with mocked providers (no real keys).
import { handleRequest, isAllowedOrigin, buildPrompt, validateInput, parseProviderJson, RateLimiter, runChain } from '../ai-proxy/worker.js';

let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; } else { fail++; console.error(`FAIL: ${name}`); } }
function jsonRes(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body }; }
function req(path, { origin = 'https://mmedrahmath.github.io', body, ip = '1.2.3.4' } = {}) {
  return new Request(`https://proxy.example${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': ip },
    body: JSON.stringify(body || {}),
  });
}

// Origin guard
check('keio origin allowed', isAllowedOrigin('https://mmedrahmath.github.io', null));
check('localhost allowed', isAllowedOrigin('http://localhost:8000', null));
check('foreign origin rejected', !isAllowedOrigin('https://evil.example', null));
check('referer fallback', isAllowedOrigin(null, 'https://mmedrahmath.github.io/keio-music/'));

// Prompts are fixed templates carrying user text as data
check('smart prompt asks JSON', buildPrompt('smart-search', { query: 'rain songs' }).includes('"terms"'));
check('lyric prompt tamil', buildPrompt('lyric-meaning', { title: 'T', artist: 'A', line: 'L', language: 'ta' }).includes('Tamil'));
check('mood prompt lists library', buildPrompt('mood-playlist', { mood: 'calm', libraryTitles: ['X'] }).includes('"X"'));

// Input caps
check('empty query invalid', validateInput('smart-search', { query: ' ' }) !== null);
check('long line invalid', validateInput('lyric-meaning', { line: 'x'.repeat(501) }) !== null);
check('bad language invalid', validateInput('lyric-meaning', { line: 'ok', language: 'fr' }) !== null);
check('valid mood ok', validateInput('mood-playlist', { mood: 'rainy evening', libraryTitles: ['A'] }) === null);

// Provider JSON parsing
check('parse smart', parseProviderJson('smart-search', 'noise {"terms":"tamil rain songs","reason":"fits"} tail')?.terms === 'tamil rain songs');
check('parse garbage null', parseProviderJson('smart-search', 'no json here') === null);
check('parse mood empty null', parseProviderJson('mood-playlist', '{"picks":[],"searches":[]}') === null);

// Fallback order: gemini 429 -> groq ok
const chainFetch = async (url) => {
  if (url.includes('generativelanguage')) return jsonRes(429, {});
  if (url.includes('groq')) return jsonRes(200, { choices: [{ message: { content: '{"terms":"nusrat qawwali night","reason":"sufi mood"}' } }] });
  throw new Error('unexpected url');
};
const chainOut = await runChain('smart-search', { query: 'sufi night' }, { GEMINI_API_KEY: 'test', GROQ_API_KEY: 'test' }, { fetchImpl: chainFetch });
check('fallback to groq', chainOut.provider === 'groq' && chainOut.data.terms.includes('nusrat'));
check('tried order recorded', chainOut.tried.join(',') === 'gemini,groq');

// Workers AI last fallback (no keys)
const waOut = await runChain('lyric-meaning', { title: 'T', artist: 'A', line: 'L', language: 'en' }, { AI: { run: async () => ({ response: '{"meaning":"It is about longing."}' }) } }, { fetchImpl: async () => { throw new Error('no fetch'); } });
check('workers-ai fallback', waOut.provider === 'workers-ai' && waOut.data.meaning.includes('longing'));

// Full handler: foreign origin rejected
const forbidden = await handleRequest(req('/smart-search', { origin: 'https://evil.example', body: { query: 'rain' } }), {}, { fetchImpl: chainFetch });
check('handler 403 foreign', forbidden.status === 403);

// Full handler: happy path with debug provider
const okRes = await handleRequest(req('/smart-search', { body: { query: 'sufi night' } }), { GEMINI_API_KEY: 'test', GROQ_API_KEY: 'test' }, { fetchImpl: chainFetch, limiter: new RateLimiter() });
const okBody = await okRes.json();
check('handler ok', okRes.status === 200 && okBody.ok === true && okBody.provider === 'groq');

// Rate limit: cap 2 per IP
const limiter = new RateLimiter({ perIpCap: 2, globalCap: 100 });
const env = { GEMINI_API_KEY: 'test' };
const geminiOk = async () => jsonRes(200, { candidates: [{ content: { parts: [{ text: '{"terms":"x y","reason":"r"}' }] } }] });
await handleRequest(req('/smart-search', { body: { query: 'one' } }), env, { fetchImpl: geminiOk, limiter });
await handleRequest(req('/smart-search', { body: { query: 'two' } }), env, { fetchImpl: geminiOk, limiter });
const limited = await handleRequest(req('/smart-search', { body: { query: 'three' } }), env, { fetchImpl: geminiOk, limiter });
const limitedBody = await limited.json();
check('rate limit 429 LIMIT_REACHED', limited.status === 429 && limitedBody.code === 'LIMIT_REACHED');

// All providers busy -> PROVIDER_BUSY
const busy = await handleRequest(req('/mood-playlist', { body: { mood: 'calm' } }), {}, { fetchImpl: async () => jsonRes(500, {}), limiter: new RateLimiter() });
const busyBody = await busy.json();
check('provider busy 503', busy.status === 503 && busyBody.code === 'PROVIDER_BUSY');

console.log(`ai-proxy tests: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
