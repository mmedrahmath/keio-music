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
  _tick() {
    if (!this.ready || !this.cb.onTime) return;
    const d = this.getDuration();
    const t = this.getTime();
    // Ad detection: while an ad plays, getVideoData reports the ad's
    // video id (not the song's) and/or the duration is the ad's.
    // Report song time 0 (not ad time) so progress never runs ahead.
    let curId = '';
    try { curId = this.player.getVideoData ? (this.player.getVideoData().video_id || '') : ''; } catch {}
    const idMismatch = !!(curId && this.loadedId && curId !== this.loadedId);
    const durMismatch = this.expectedDuration > 0 && d > 0 && Math.abs(d - this.expectedDuration) > 3;
    const inAd = idMismatch || durMismatch;
    if (inAd !== this.adState) {
      this.adState = inAd;
      // Auto-mute ads with the official player controls; restore the
      // user's volume the moment the song itself starts.
      try {
        if (inAd) { if (this.player.mute) this.player.mute(); }
        else { if (this.player.unMute) this.player.unMute(); this.setVolume(this.volume01 ?? 1); }
      } catch {}
      if (this.cb.onAd) this.cb.onAd(inAd);
    }
    if (inAd) this.cb.onTime(0, this.expectedDuration);
    else this.cb.onTime(t, d || this.expectedDuration || 0);
  }
  onState(e) {
    const YT = window.YT;
    if (!YT) return;
    if (e.data === YT.PlayerState.ENDED && this.cb.onEnded) this.cb.onEnded();
    if (e.data === YT.PlayerState.PLAYING) {
      this._retries = 0;
      this.clearPlayRetries();
      if (this.cb.onBuffering) this.cb.onBuffering(false);
      if (this.cb.onPlay) this.cb.onPlay();
    }
    if (e.data === YT.PlayerState.BUFFERING && this.cb.onBuffering) this.cb.onBuffering(true);
    if (e.data === YT.PlayerState.PAUSED) {
      if (this.cb.onPause) this.cb.onPause();
      // Ads auto-pause when the player is momentarily non-viewable;
      // if the user still wants playback, resume without a tap.
      if (this.wantAutoplay) this.retryPlay();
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
    if (this._retries <= 8) {
      this._retryTimer = setTimeout(() => {
        if (!this.wantAutoplay || !this.ready) return;
        const st = this.player.getPlayerState ? this.player.getPlayerState() : -1;
        if (st === 1 || st === 3) return; // playing or buffering: fine
        this.retryPlay();
      }, 2000);
    } else if (this.cb.onAutoplayBlocked) {
      this.cb.onAutoplayBlocked();
    }
  }
  load(id, autoplay = true, expectedDuration = 0) {
    this.expectedDuration = Number(expectedDuration) || 0;
    this.loadedId = id;
    this.adState = false;
    try { if (this.player && this.player.unMute) this.player.unMute(); } catch {}
    this.wantAutoplay = !!autoplay;
    this._retries = 0;
    this.clearPlayRetries();
    if (this.cb.onBuffering) this.cb.onBuffering(true);
    if (!this.ready) return;
    if (autoplay) this.player.loadVideoById(id); else this.player.cueVideoById(id);
    if (autoplay) this.retryPlay();
  }
  play() { this.wantAutoplay = true; if (this.ready) this.player.playVideo(); }
  pause() { this.wantAutoplay = false; this.clearPlayRetries(); if (this.ready) this.player.pauseVideo(); }
  stop() { if (this.ready) this.player.stopVideo(); }
  seek(sec) { if (this.ready) this.player.seekTo(sec, true); }
  setRate(rate) { if (this.ready && this.player.setPlaybackRate) this.player.setPlaybackRate(rate); }
  setVolume(v01) { this.volume01 = v01; if (this.ready) this.player.setVolume(Math.round(v01 * 100)); }
  getTime() { return this.ready && this.player.getCurrentTime ? this.player.getCurrentTime() : 0; }
  getDuration() { return this.ready && this.player.getDuration ? this.player.getDuration() : 0; }
  getTitle() {
    try { return this.ready && this.player.getVideoData ? (this.player.getVideoData().title || '') : ''; } catch { return ''; }
  }
}
