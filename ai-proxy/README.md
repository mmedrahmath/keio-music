# Keio Music AI proxy

Free AI for Keio Music (Smart Search, Lyric Meaning, Mood Playlists)
through one small Cloudflare Worker. API keys never enter the app or
GitHub — they live only as Worker secrets on Cloudflare.

Provider chain (automatic fallback): Gemini Flash-Lite → Groq → Cloudflare
Workers AI (no key needed). Guards: Keio origin only, 30 AI answers per
person per day, global daily budget guard, fixed prompts.

## One-time setup (owner only, ~5 minutes, all free)

1. Create a free Cloudflare account at https://dash.cloudflare.com/sign-up
   (email + password; no card needed for Workers free plan).
2. In a terminal in this folder: `npx wrangler login` (opens the browser;
   sign in yourself — never share the password with anyone).
3. Deploy: `npx wrangler deploy`
4. Add your Gemini key as a secret: `npx wrangler secret put GEMINI_API_KEY`
   (paste the key only into that prompt — never in chat or code).
5. Optional, for a stronger fallback: create a free Groq key at
   https://console.groq.com/keys and run `npx wrangler secret put GROQ_API_KEY`.
6. Copy the deployed URL (looks like `https://keio-ai-proxy.<your-name>.workers.dev`)
   into `KEIO_AI_PROXY_URL` in `../js/ai.js`, bump the app version, and push.
   Until then Keio shows "AI coming soon" and everything else works.

Dashboard alternative (no terminal): Workers & Pages → Create Worker →
paste `worker.js` → Deploy → Settings → Variables and Secrets → add
`GEMINI_API_KEY` (and `GROQ_API_KEY`) as secrets → Settings → Bindings →
add Workers AI binding named `AI`.

## Tests

`node tests/ai-proxy.test.mjs` from the repo root (mocked providers,
no real keys). Covers fallback order, origin rejection, rate limits,
input caps and prompt building.
