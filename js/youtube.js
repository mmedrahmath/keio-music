// Keio Music — official YouTube IFrame embed player (original code).
// Only pasted links/IDs the user provides. No downloading, no ad bypass.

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
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: () => { this.ready = true; resolve(); },
          onStateChange: (e) => this.onState(e),
          onError: (e) => { if (this.cb.onError) this.cb.onError(e); },
        },
      });
    });
    this.timer = setInterval(() => {
      if (this.ready && this.cb.onTime) this.cb.onTime(this.getTime(), this.getDuration());
    }, 500);
  }
  onState(e) {
    const YT = window.YT;
    if (!YT) return;
    if (e.data === YT.PlayerState.ENDED && this.cb.onEnded) this.cb.onEnded();
    if (e.data === YT.PlayerState.PLAYING && this.cb.onPlay) this.cb.onPlay();
    if (e.data === YT.PlayerState.PAUSED && this.cb.onPause) this.cb.onPause();
  }
  load(id, autoplay = true) {
    if (!this.ready) return;
    if (autoplay) this.player.loadVideoById(id); else this.player.cueVideoById(id);
  }
  play() { if (this.ready) this.player.playVideo(); }
  pause() { if (this.ready) this.player.pauseVideo(); }
  stop() { if (this.ready) this.player.stopVideo(); }
  seek(sec) { if (this.ready) this.player.seekTo(sec, true); }
  setRate(rate) { if (this.ready && this.player.setPlaybackRate) this.player.setPlaybackRate(rate); }
  setVolume(v01) { if (this.ready) this.player.setVolume(Math.round(v01 * 100)); }
  getTime() { return this.ready && this.player.getCurrentTime ? this.player.getCurrentTime() : 0; }
  getDuration() { return this.ready && this.player.getDuration ? this.player.getDuration() : 0; }
  getTitle() {
    try { return this.ready && this.player.getVideoData ? (this.player.getVideoData().title || '') : ''; } catch { return ''; }
  }
}
