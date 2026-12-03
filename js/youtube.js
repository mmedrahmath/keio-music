// Keio Music — official YouTube IFrame embed player (original code).
// Playback is always the official embed. No downloading, no ad bypass.
// Song search uses the official YouTube Data API v3 with a browser key
// restricted by HTTP referrer to the Keio site + YouTube Data API v3
// only, so embedding the key here is the intended pattern.
export const KEIO_YT_API_KEY = 'AIzaSyC9iBW0pkqurvjkqzVuuM6I7GDjQUYJaOA';

const YT_API = 'https://www.googleapis.com/youtube/v3';

export function decodeEntities(s = '') {
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// ISO 8601 duration (PT1H2M3S) -> seconds.
export function parseIsoDuration(iso = '') {
  const m = String(iso).match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return 0;
  return (Number(m[1]) || 0) * 86400 + (Number(m[2]) || 0) * 3600 + (Number(m[3]) || 0) * 60 + (Number(m[4]) || 0);
}

// Classify a Data API failure so the UI can show the right message.
export function ytSearchErrorKind(status, body) {
  const reasons = (body && body.error && Array.isArray(body.error.errors) ? body.error.errors : []).map((e) => e.reason);
  if (reasons.includes('quotaExceeded') || reasons.includes('dailyLimitExceeded')) return 'quota';
  if (reasons.includes('keyInvalid') || reasons.includes('API_KEY_INVALID') || (body && body.error && body.error.status === 'INVALID_ARGUMENT')) return 'key';
  if (status === 403 && reasons.includes('forbidden')) return 'key';
  return 'http';
}

export class YtSearchError extends Error {
  constructor(kind, message) { super(message || kind); this.kind = kind; }
}

const ytCache = new Map(); // normalized query -> results (saves quota)

// Search music videos. Throws YtSearchError with kind quota|key|network|http.
export async function searchYouTube(query, { fetchImpl = fetch, apiKey = KEIO_YT_API_KEY } = {}) {
  const q = String(query || '').trim();
  if (!apiKey) throw new YtSearchError('key', 'No YouTube API key configured');
  if (q.length < 2) return [];
  const cacheKey = q.toLowerCase();
  if (ytCache.has(cacheKey)) return ytCache.get(cacheKey);
  let res;
  try {
    res = await fetchImpl(`${YT_API}/search?part=snippet&type=video&videoCategoryId=10&maxResults=20&q=${encodeURIComponent(q)}&key=${apiKey}`, { referrerPolicy: 'strict-origin-when-cross-origin' });
  } catch { throw new YtSearchError('network', 'Network error'); }
  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch {}
    throw new YtSearchError(ytSearchErrorKind(res.status, body), `YouTube search failed (${res.status})`);
  }
  const data = await res.json();
  const results = (data.items || []).filter((it) => it.id && it.id.videoId).map((it) => ({
    youtubeId: it.id.videoId,
    title: decodeEntities(it.snippet?.title || 'YouTube Video'),
    channel: decodeEntities(it.snippet?.channelTitle || 'YouTube'),
    thumb: it.snippet?.thumbnails?.high?.url || it.snippet?.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${it.id.videoId}/hqdefault.jpg`,
    duration: 0,
  }));
  // Durations in one batched call (1 quota unit); failure is non-fatal.
  try {
    const ids = results.map((r) => r.youtubeId).join(',');
    if (ids) {
      const vres = await fetchImpl(`${YT_API}/videos?part=contentDetails&id=${ids}&key=${apiKey}`, { referrerPolicy: 'strict-origin-when-cross-origin' });
      if (vres.ok) {
        const vdata = await vres.json();
        const byId = new Map((vdata.items || []).map((v) => [v.id, parseIsoDuration(v.contentDetails?.duration)]));
        results.forEach((r) => { r.duration = byId.get(r.youtubeId) || 0; });
      }
    }
  } catch {}
  ytCache.set(cacheKey, results);
  return results;
}

export function parseYouTubeId(input = '') {
  const s = String(input).trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const patterns = [
    /[?&]v=([A-Za-z0-9_-]{11})/,
    /youtu\.be\/([A-Za-z0-9_-]{11})/,
    /\/shorts\/([A-Za-z0-9_-]{11})/,
    /\/embed\/([A-Za-z0-9_-]{11})/,
    /\/live\/([A-Za-z0-9_-]{11})/,
  ];
  for (const p of patterns) { const m = s.match(p); if (m) return m[1]; }
  return null;
}

let apiPromise = null;
export function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) prev(); resolve(window.YT); };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.onerror = () => reject(new Error('YouTube API failed to load'));
    document.head.appendChild(tag);
    setTimeout(() => reject(new Error('YouTube API timeout')), 15000);
  });
  return apiPromise;
}

export class YouTubeBackend {
  constructor(containerId, callbacks = {}) {
    this.containerId = containerId;
    this.cb = callbacks;
    this.player = null;
    this.ready = false;
    this.timer = null;
  }
  async init() {
    const YT = await loadYouTubeApi();
    await new Promise((resolve) => {
      this.player = new YT.Player(this.containerId, {
        host: 'https://www.youtube-nocookie.com',
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: () => { this.ready = true; resolve(); },
          onStateChange: (e) => this.onState(e),
          onError: (e) => { if (this.cb.onError) this.cb.onError(e); },
        },
      });
    });
    this.timer = setInterval(() => this._tick(), 500);
  }
  // Ad handling (phase model). Live evidence: during ads the IFrame API
  // reports the SONG's id/duration while getCurrentTime counts ad time,
  // and PlayerState PLAYING does not fire for ads (PAUSED fires at ad
  // start while ad audio plays). So: the song is only "confirmed" once
  // PLAYING is observed without ad evidence. Until then we hold 0:00,
  // stay muted, and label it an ad after a short grace. Mid-roll ads
  // re-enter the starting phase via backward time jumps or time
  // advancing while the state is not PLAYING.
  _tick() {
    if (!this.ready || !this.cb.onTime) return;
    const d = this.getDuration();
    const t = this.getTime();
    const state = this.player.getPlayerState ? this.player.getPlayerState() : -1;
    let curId = '';
    try { curId = this.player.getVideoData ? (this.player.getVideoData().video_id || '') : ''; } catch {}
    const idMismatch = !!(curId && this.loadedId && curId !== this.loadedId);
    const durMismatch = this.expectedDuration > 0 && d > 0 && Math.abs(d - this.expectedDuration) > 3;
    const evidenceAd = idMismatch || durMismatch;
    const idOk = !curId || curId === this.loadedId;
    const durOk = !(this.expectedDuration > 0 && d > 0) || Math.abs(d - this.expectedDuration) <= 3;
    const now = Date.now();
    const seeking = now < (this._seekGuardUntil || 0);

    if (this.phase === 'song') {
      const backward = !seeking && this._prevT > 3 && t < this._prevT - 1.5;
      const adAdvancing = this.wantAutoplay && state !== 1 && state !== 3 && t > this._prevT + 0.3;
      if (backward || adAdvancing || evidenceAd) {
        this.phase = 'starting';
        this._startedAt = now;
        this._setAd(true);
        this.cb.onTime(0, this.expectedDuration);
        this._prevT = 0;
        return;
      }
      this.cb.onTime(t, d || this.expectedDuration || 0);
      this._prevT = t;
      return;
    }

    // starting phase
    const confirmed = state === 1 && !evidenceAd && idOk && durOk;
    if (confirmed) {
      this.phase = 'song';
      this._setAd(false);
      this.cb.onTime(t, d || this.expectedDuration || 0);
      this._prevT = t;
      return;
    }
    if (evidenceAd || now - (this._startedAt || now) > 1500) this._setAd(true);
    this.cb.onTime(0, this.expectedDuration);
    this._prevT = 0;
  }
  _setAd(on) {
    if (on === this.adState) return;
    this.adState = on;
    if (on) this._retries = 0; // fresh resume budget for each ad
    // Auto-mute ads with the official player controls; restore the
    // user's volume the moment the song itself starts.
    try {
      if (on) { if (this.player.mute) this.player.mute(); }
      else { if (this.player.unMute) this.player.unMute(); this.setVolume(this.volume01 ?? 1); }
    } catch {}
    if (this.cb.onAd) this.cb.onAd(on);
  }
  onState(e) {
    const YT = window.YT;
    if (!YT) return;
    if (e.data === YT.PlayerState.ENDED) {
      // Ad ends can surface as ENDED before the song ever started;
      // only a confirmed song near its end may advance the queue.
      if (this.phase === 'song' && this.getTime() > 3) { if (this.cb.onEnded) this.cb.onEnded(); }
      else if (this.wantAutoplay) this.retryPlay();
    }
    if (e.data === YT.PlayerState.PLAYING) {
      this._retries = 0;
      this._blockedFired = false;
      this.clearPlayRetries();
      if (this.cb.onBuffering) this.cb.onBuffering(false);
      if (this.cb.onPlay) this.cb.onPlay();
    }
    if (e.data === YT.PlayerState.BUFFERING && this.cb.onBuffering) this.cb.onBuffering(true);
    if (e.data === YT.PlayerState.PAUSED) {
      if (this.wantAutoplay) {
        // System/ad pause (user pauses clear wantAutoplay first):
        // keep the playing UI and resume without a tap.
        this.retryPlay();
      } else if (this.cb.onPause) this.cb.onPause();
    }
    // Mobile autoplay can leave a freshly loaded video CUED instead of
    // playing (the tap's user-activation expires during async setup).
    // Retry playVideo right on the CUED event and a few times after.
    if (e.data === YT.PlayerState.CUED && this.wantAutoplay) this.retryPlay();
  }
  clearPlayRetries() {
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
  }
  retryPlay() {
    if (!this.wantAutoplay || !this.ready) return;
    this._retries = (this._retries || 0) + 1;
    try { this.player.playVideo(); } catch {}
    clearTimeout(this._retryTimer);
    // During a detected ad the player legitimately stays PAUSED for
    // minutes; keep resuming quietly instead of declaring autoplay
    // blocked (which flipped the UI to a paused look mid-ad).
    const inAd = this.phase === 'starting' && this.adState;
    if (this._retries <= 8 || inAd) {
      this._retryTimer = setTimeout(() => {
        if (!this.wantAutoplay || !this.ready) return;
        const st = this.player.getPlayerState ? this.player.getPlayerState() : -1;
        if (st === 1 || st === 3) return; // playing or buffering: fine
        this.retryPlay();
      }, 2000);
    } else if (this.cb.onAutoplayBlocked && !this._blockedFired) {
      this._blockedFired = true;
      this.cb.onAutoplayBlocked();
    }
  }
  load(id, autoplay = true, expectedDuration = 0) {
    this.expectedDuration = Number(expectedDuration) || 0;
    this.loadedId = id;
    this.adState = false;
    this.phase = 'starting';
    this._startedAt = Date.now();
    this._prevT = 0;
    // Muted until the song confirms, so ad audio never slips through;
    // _setAd(false) on confirmation restores volume within a tick.
    try { if (this.player && this.player.mute) this.player.mute(); } catch {}
    this.wantAutoplay = !!autoplay;
    this._retries = 0;
    this._blockedFired = false;
    this.clearPlayRetries();
    if (this.cb.onBuffering) this.cb.onBuffering(true);
    if (!this.ready) return;
    if (autoplay) this.player.loadVideoById(id); else this.player.cueVideoById(id);
    if (autoplay) this.retryPlay();
  }
  play() { this.wantAutoplay = true; if (this.ready) this.player.playVideo(); }
  pause() { this.wantAutoplay = false; this.clearPlayRetries(); if (this.ready) this.player.pauseVideo(); }
  stop() { if (this.ready) this.player.stopVideo(); }
  seek(sec) { this._seekGuardUntil = Date.now() + 2000; if (this.ready) this.player.seekTo(sec, true); }
  setRate(rate) { if (this.ready && this.player.setPlaybackRate) this.player.setPlaybackRate(rate); }
  setVolume(v01) { this.volume01 = v01; if (this.ready) this.player.setVolume(Math.round(v01 * 100)); }
  getTime() { return this.ready && this.player.getCurrentTime ? this.player.getCurrentTime() : 0; }
  getDuration() { return this.ready && this.player.getDuration ? this.player.getDuration() : 0; }
  getTitle() {
    try { return this.ready && this.player.getVideoData ? (this.player.getVideoData().title || '') : ''; } catch { return ''; }
  }
}
