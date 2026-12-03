# Keio Music

**Your music, all in one place.**

Keio Music is an installable music app (PWA) for Android phones, built from scratch with plain HTML, CSS and JavaScript. No build step, no paid services, no accounts.

## Features

- **Your files first** — add MP3/M4A/OGG/WAV files; they are stored on the device (IndexedDB) and survive refresh, with title/artist/art read from embedded tags when available.
- **Free demo library** — 8 SoundHelix sample tracks to try the player instantly.
- **Live radio** — public SomaFM and Radio Paradise streams, ready to play.
- **YouTube by link** — paste a YouTube link or ID; it plays in the official YouTube embed player and saves to your library and playlists.
- **Full player** — crossfade, shuffle, repeat, queue reorder, sleep timer with fade-out, playback speed, 5-band equalizer with presets, volume normalization, Media Session controls, and a visualizer player with dynamic accent color from album art.
- **Lyrics** — synced lyrics from LRCLIB with plain fallback and paste-your-own option, line highlighting, a shareable lyrics card, and **Roman lyrics** for Hindi, Tamil, Urdu, Telugu, Bengali and Punjabi so you can sing along in Roman script.
- **Library** — playlists, favorites, recently played, search and filters, a duplicate finder with one-tap cleanup, and JSON backup export/import.
- **Stats** — listening minutes today/week/month, top songs and artists, a daily listening streak, a shareable Keio Wrapped card, and an estimated data-usage tracker with a monthly limit warning.
- **Song Quiz** — hear a 5-second clip, guess the title, build your streak.
- **Car Mode** — big buttons and big text for driving, with screen WakeLock.
- **Installable PWA** — add to home screen; the app shell opens offline.

## Run locally

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Or with Node tests:

```bash
node --test tests/roman.test.mjs tests/logic.test.mjs
```

## Deploy free on GitHub Pages

1. Create a public GitHub repository named `keio-music`.
2. Push this folder to the `main` branch.
3. In the repository, open **Settings → Pages** and set the source to **GitHub Actions** (the included `.github/workflows/pages.yml` deploys on every push to `main`).
4. Your app goes live at `https://<your-username>.github.io/keio-music/`.
5. Open that link on your Android phone in Chrome and tap **Install app / Add to Home screen**.

## Legal music sources

Keio Music plays only: audio files you add from your device, free SoundHelix demo tracks, public internet radio streams, and YouTube videos through the official YouTube embed player. It does not download YouTube audio, block ads, or host copyrighted music. Lyrics come from the LRCLIB public API. Please support artists and respect the terms of the services you use.

## Credit

Keio Music is original code written from scratch. Its UI and feature ideas were inspired by modern music apps, including Echo Music as a reference for what a great music app feels like. No Echo Music code, assets, or text are used.

## License

MIT — see [LICENSE](LICENSE).
