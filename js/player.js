// Keio Music — playback engine (original code).
// Local files use two audio elements with a Web Audio graph
// (gain crossfade, 5-band EQ, compressor normalization, analyser).
// Remote http(s) tracks (e.g. demo MP3s) play on a plain element with
// no crossOrigin and no Web Audio routing: hosts without CORS headers
// would otherwise block the load, and a non-CORS cross-origin source
// routed through Web Audio outputs silence.
// Radio uses a plain element. YouTube uses the official embed backend.
import { YouTubeBackend } from './youtube.js';

export const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0],
  'Bass Boost': [6, 4, 1, 0, 0],
  Vocal: [-2, 1, 4, 3, 1],
  Treble: [0, 0, 1, 4, 6],
  Dance: [5, 2, 0, 2, 4],
  Soft: [2, 1, 0, 1, 2],
};
const EQ_FREQS = [60, 230, 910, 3600, 14000];

// True when a track URL is http(s) on a different origin than the page.
// blob:/data:/relative/same-origin URLs return false (local graph path).
// Alternate URL for a one-time radio retry: rotate SomaFM mirror
// hosts (ice1 -> ice2 -> ice3 -> ice1); for other hosts, append a
// cache-busting query so a wedged connection is not reused.
export function alternateRadioUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const m = url.match(/^(https?:\/\/)ice([123])(\.somafm\.com)(.*)$/i);
  if (m) {
    const next = (Number(m[2]) % 3) + 1;
    return `${m[1]}ice${next}${m[3]}${m[4]}`;
  }
  return url + (url.includes('?') ? '&' : '?') + 'keioRetry=1';
}

export function isRemoteUrl(url, pageOrigin) {
  if (!url || typeof url !== 'string') return false;
  if (/^(blob:|data:)/i.test(url)) return false;
  try {
    const base = pageOrigin || 'http://localhost';
    const u = new URL(url, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.origin !== new URL(base).origin;
  } catch { return false; }
}

export class Player {
  constructor(callbacks = {}, opts = {}) {
    this.cb = callbacks;
    this.ytContainerId = opts.ytContainerId || 'ytPlayer';
    this.queue = [];
    this.index = -1;
    this.shuffle = false;
    this.repeat = 'off'; // off | all | one
    this.playing = false;
    this.speed = 1;
    this.volume = 1;
    this.sleepFade = 1;
    this.crossfadeSeconds = 4;
    this.backend = 'file'; // file | radio | youtube
    this.transitioning = false;
    this.clipEndAt = null;
    this.listenAccum = 0;
    this.currentTrack = null;

    this.els = [0, 1].map(() => {
      const a = new Audio();
      a.crossOrigin = 'anonymous';
      a.preload = 'auto';
      a.style.display = 'none';
      document.body.appendChild(a);
      return a;
    });
    this.activeEl = 0;
    this.remoteActive = false;
    this.remoteEl = new Audio();
    this.remoteEl.preload = 'auto';
    this.remoteEl.style.display = 'none';
    // Some stream hosts (SomaFM's Icecast) reject requests that carry a
    // Referer header; strip it for all remote playback elements.
    this.remoteEl.referrerPolicy = 'no-referrer';
    this.remoteEl.setAttribute('referrerpolicy', 'no-referrer');
    document.body.appendChild(this.remoteEl);
    this.radioEl = new Audio();
    this.radioEl.preload = 'none';
    this.radioEl.style.display = 'none';
    this.radioEl.referrerPolicy = 'no-referrer';
    this.radioEl.setAttribute('referrerpolicy', 'no-referrer');
    document.body.appendChild(this.radioEl);

    this.ctx = null; this.gains = []; this.eqFilters = []; this.compressor = null; this.analyser = null; this.graphOk = false;
    this.yt = null;

    this.els.forEach((el, i) => {
      el.addEventListener('timeupdate', () => { if (i === this.activeEl && !this.remoteActive && this.backend === 'file') this.onTime(el.currentTime, el.duration); });
      el.addEventListener('ended', () => { if (i === this.activeEl && !this.remoteActive && this.backend === 'file') this.onEnded(); });
      el.addEventListener('loadedmetadata', () => { if (i === this.activeEl && !this.remoteActive && this.cb.onTime) this.cb.onTime(el.currentTime, el.duration); });
      el.addEventListener('error', () => { if (i === this.activeEl && !this.remoteActive && this.cb.onError) this.cb.onError(new Error('Audio failed to load')); });
    });
    this.remoteEl.addEventListener('timeupdate', () => { if (this.remoteActive && this.backend === 'file') this.onTime(this.remoteEl.currentTime, this.remoteEl.duration); });
    this.remoteEl.addEventListener('ended', () => { if (this.remoteActive && this.backend === 'file') this.onEnded(); });
    this.remoteEl.addEventListener('loadedmetadata', () => { if (this.remoteActive && this.cb.onTime) this.cb.onTime(this.remoteEl.currentTime, this.remoteEl.duration); });
    this.remoteEl.addEventListener('error', () => { if (this.remoteActive && this.backend === 'file' && this.cb.onError) this.cb.onError(new Error('Audio failed to load')); });
    const stall = (el, isActive) => {
      el.addEventListener('stalled', () => { if (isActive() && !el.paused) this.notifyStall(); });
      el.addEventListener('waiting', () => {
        if (!isActive()) return;
        clearTimeout(this._waitTimer);
        // Key off el.paused, not this.playing: while play() is still
        // pending, paused is already false but this.playing is not yet
        // true — the old guard made a wedged stream fail silently.
        this._waitTimer = setTimeout(() => { if (isActive() && !el.paused && el.readyState < 3) this.notifyStall(); }, 6000);
      });
      el.addEventListener('playing', () => { clearTimeout(this._waitTimer); this._stallNotified = false; });
    };
    this.els.forEach((el, i) => stall(el, () => i === this.activeEl && !this.remoteActive && this.backend === 'file'));
    stall(this.remoteEl, () => this.remoteActive && this.backend === 'file');
    stall(this.radioEl, () => this.backend === 'radio');
    this.radioEl.addEventListener('timeupdate', () => { if (this.backend === 'radio') this.onTime(this.radioEl.currentTime, Infinity); });
    this.radioEl.addEventListener('playing', () => { if (this.backend === 'radio' && this._radioWantPlay) this.setPlaying(true); });
    this.radioEl.addEventListener('error', () => this.radioError());

    this.listenTimer = setInterval(() => {
      if (this.playing && this.currentTrack) {
        this.listenAccum += 1;
        if (this.listenAccum >= 15) this.flushListen();
      }
      this.checkSleep();
    }, 1000);
    this.setupMediaSession();
  }

  // ---------- Web Audio graph ----------
  // Call synchronously inside a user-gesture handler: creates the
  // AudioContext if needed and starts resuming it before any await,
  // so playback is never frozen by a suspended context.
  unlock() {
    this.ensureGraph();
    if (this.ctx && this.ctx.state === 'suspended') this._resumePromise = this.ctx.resume().catch(() => {});
    return this._resumePromise || Promise.resolve();
  }
  async resumeCtx() {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') { try { await this.ctx.resume(); } catch {} }
  }
  notifyStall() {
    if (this._stallNotified) return;
    this._stallNotified = true;
    if (this.cb.onError) this.cb.onError(new Error('Playback stalled — check your connection, then tap play again.'));
  }
  // Confirm time actually advances; if the element stays put with no
  // data, surface a visible error state. Armed BEFORE play() settles:
  // some streams (e.g. certain Icecast mounts) leave the play()
  // promise pending forever, and a watchdog armed only after the
  // await would never fire. A pending play() leaves el.paused false,
  // so pausing stands the watchdog down; this.playing is not used.
  armProgressWatch(el, onStall) {
    clearTimeout(this._watchTimer);
    const armedBackend = this.backend;
    const startT = el.currentTime || 0;
    this._watchTimer = setTimeout(() => {
      // A backend switch (e.g. file -> YouTube) must not let a stale
      // file watch toast over the new backend's playback.
      if (this.backend !== armedBackend) return;
      if (el.paused || el.ended) return;
      if ((el.currentTime || 0) <= startT + 0.05 && el.readyState < 2) {
        this.setPlaying(false);
        if (onStall) onStall();
        else if (this.cb.onError) this.cb.onError(new Error('Playback stalled — check your connection, then tap play again.'));
      }
    }, 8000);
  }
  async playElement(el) {
    this.armProgressWatch(el);
    try {
      await el.play();
      this.setPlaying(true);
      this.armProgressWatch(el);
    } catch (e) {
      clearTimeout(this._watchTimer);
      this.setPlaying(false);
      if (this.cb.onError) this.cb.onError(e && e.name === 'NotAllowedError' ? new Error('Tap play to start playback.') : (e instanceof Error ? e : new Error('Playback failed')));
    }
  }
  ensureGraph() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return this.graphOk; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = 0; this.compressor.ratio.value = 1;
      this.eqFilters = EQ_FREQS.map((f) => {
        const b = this.ctx.createBiquadFilter();
        b.type = 'peaking'; b.frequency.value = f; b.Q.value = 1; b.gain.value = 0;
        return b;
      });
      let node = this.eqFilters[0];
      for (let i = 1; i < this.eqFilters.length; i++) { node.connect(this.eqFilters[i]); node = this.eqFilters[i]; }
      node.connect(this.compressor);
      this.compressor.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      this.gains = this.els.map((el) => {
        const src = this.ctx.createMediaElementSource(el);
        const g = this.ctx.createGain(); g.gain.value = 0;
        src.connect(g); g.connect(this.eqFilters[0]);
        return g;
      });
      this.graphOk = true;
    } catch { this.graphOk = false; }
    return this.graphOk;
  }
  getAnalyser() { return this.graphOk && !this.remoteActive ? this.analyser : null; }
  fileEl() { return this.remoteActive ? this.remoteEl : this.els[this.activeEl]; }
  setEq(bands = [0, 0, 0, 0, 0]) {
    this.eqBands = bands;
    if (!this.graphOk) return;
    bands.forEach((g, i) => { if (this.eqFilters[i]) this.eqFilters[i].gain.value = Math.max(-12, Math.min(12, Number(g) || 0)); });
  }
  setNormalize(on) {
    this.normalize = !!on;
    if (!this.graphOk || !this.compressor) return;
    this.compressor.threshold.value = on ? -18 : 0;
    this.compressor.ratio.value = on ? 4 : 1;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.25;
  }
  applyGain(elIndex, value, rampSec = 0) {
    const v = Math.max(0, Math.min(1, value)) * this.volume * this.sleepFade;
    if (this.graphOk && this.gains[elIndex]) {
      const g = this.gains[elIndex].gain;
      const now = this.ctx.currentTime;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      if (rampSec > 0) g.linearRampToValueAtTime(v, now + rampSec); else g.setValueAtTime(v, now);
      this.els[elIndex].volume = 1;
    } else {
      this.els[elIndex].volume = v;
    }
  }
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.backend === 'file') { if (this.remoteActive) this.remoteEl.volume = this.volume * this.sleepFade; else this.applyGain(this.activeEl, 1); }
    if (this.backend === 'radio') this.radioEl.volume = this.volume * this.sleepFade;
    if (this.backend === 'youtube' && this.yt) this.yt.setVolume(this.volume * this.sleepFade);
  }

  // ---------- Queue ----------
  setQueue(tracks, startIndex = 0, autoplay = true) {
    this.queue = [...tracks];
    this.index = Math.max(0, Math.min(startIndex, this.queue.length - 1));
    this.emitQueue();
    if (this.queue.length) this.loadCurrent(autoplay);
  }
  addToQueue(track) { this.queue.push(track); this.emitQueue(); }
  playNext(track) { this.queue.splice(this.index + 1, 0, track); this.emitQueue(); }
  removeFromQueue(i) {
    if (i === this.index) return;
    this.queue.splice(i, 1);
    if (i < this.index) this.index--;
    this.emitQueue();
  }
  moveQueue(from, to) {
    if (from === to || from < 0 || to < 0 || from >= this.queue.length || to >= this.queue.length) return;
    const [item] = this.queue.splice(from, 1);
    this.queue.splice(to, 0, item);
    if (this.index === from) this.index = to;
    else if (from < this.index && to >= this.index) this.index--;
    else if (from > this.index && to <= this.index) this.index++;
    this.emitQueue();
  }
  emitQueue() { if (this.cb.onQueue) this.cb.onQueue(this.queue, this.index); }
  setShuffle(on) { this.shuffle = !!on; }
  cycleRepeat() { this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off'; return this.repeat; }

  nextIndex(auto = false) {
    if (!this.queue.length) return -1;
    if (auto && this.repeat === 'one') return this.index;
    if (this.shuffle && this.queue.length > 1) {
      let n = this.index;
      while (n === this.index) n = Math.floor(Math.random() * this.queue.length);
      return n;
    }
    const n = this.index + 1;
    if (n >= this.queue.length) return this.repeat === 'all' || !auto ? 0 : -1;
    return n;
  }

  async loadCurrent(autoplay = true, startAt = 0) {
    const track = this.queue[this.index];
    if (!track) return;
    this.flushListen();
    this.currentTrack = track;
    this.clipEndAt = null;
    this.setPlaying(false);
    this.stopBackendsExcept(track.source === 'youtube' ? 'youtube' : track.source === 'radio' ? 'radio' : 'file');
    if (this.cb.onTrack) this.cb.onTrack(track, this.index);
    this.updateMediaSession(track);
    try {
      if (track.source === 'youtube') await this.loadYouTube(track, autoplay, startAt);
      else if (track.source === 'radio') await this.loadRadio(track, autoplay);
      else await this.loadFile(track, autoplay, startAt, this.activeEl);
    } catch (err) { if (this.cb.onError) this.cb.onError(err); }
    this.emitQueue();
  }

  stopBackendsExcept(keep) {
    clearTimeout(this._watchTimer);
    clearTimeout(this._waitTimer);
    this._stallNotified = false;
    if (keep !== 'file') { this.els.forEach((el) => { try { el.pause(); } catch {} }); try { this.remoteEl.pause(); } catch {} }
    if (keep !== 'radio') { this._radioAttempts = 0; this._radioTrack = null; this._radioWantPlay = false; clearInterval(this._radioWatch); try { this.radioEl.pause(); this.radioEl.removeAttribute('src'); this.radioEl.load(); } catch {} }
    if (keep !== 'youtube' && this.yt) this.yt.pause();
  }

  trackUrl(track) { return track.objectUrl || track.url || track.streamUrl || ''; }

  async loadFile(track, autoplay, startAt, elIndex) {
    this.backend = 'file';
    const url = this.trackUrl(track);
    if (isRemoteUrl(url, window.location.origin)) {
      // Remote track: plain element, no crossOrigin, no Web Audio graph.
      this.remoteActive = true;
      this.els.forEach((e) => { try { e.pause(); } catch {} });
      const el = this.remoteEl;
      el.src = url;
      el.playbackRate = this.speed;
      el.volume = this.volume * this.sleepFade;
      const onMeta = () => {
        el.removeEventListener('loadedmetadata', onMeta);
        if (startAt > 0 && Number.isFinite(el.duration)) el.currentTime = Math.min(startAt, Math.max(0, el.duration - 1));
        if (this.cb.onTime) this.cb.onTime(el.currentTime, el.duration);
      };
      el.addEventListener('loadedmetadata', onMeta);
      if (autoplay) await this.playElement(el);
      else this.setPlaying(false);
      return;
    }
    this.remoteActive = false;
    try { this.remoteEl.pause(); this.remoteEl.removeAttribute('src'); this.remoteEl.load(); } catch {}
    this.ensureGraph();
    await this.resumeCtx();
    const el = this.els[elIndex];
    el.src = url;
    el.playbackRate = this.speed;
    const onMeta = () => {
      el.removeEventListener('loadedmetadata', onMeta);
      if (startAt > 0 && Number.isFinite(el.duration)) el.currentTime = Math.min(startAt, Math.max(0, el.duration - 1));
      if (this.cb.onTime) this.cb.onTime(el.currentTime, el.duration);
    };
    el.addEventListener('loadedmetadata', onMeta);
    this.applyGain(elIndex, 1);
    const other = 1 - elIndex;
    this.applyGain(other, 0);
    try { this.els[other].pause(); } catch {}
    if (autoplay) await this.playElement(el);
    else this.setPlaying(false);
  }

  async loadRadio(track, autoplay) {
    this.backend = 'radio';
    if (!track.streamUrl) { if (this.cb.onError) this.cb.onError(new Error('This radio station has no stream URL.')); this.setPlaying(false); return; }
    this._radioTrack = track;
    this._radioAttempts = 0;
    this.startRadioUrl(track.streamUrl, autoplay);
    if (this.cb.onTime) this.cb.onTime(0, Infinity);
  }

  // Clean element reset before pointing at a stream: a stale src/load
  // can leave the element wedged so play() never settles.
  startRadioUrl(url, autoplay) {
    const el = this.radioEl;
    this._radioGen = (this._radioGen || 0) + 1;
    this._radioResetting = true;
    this._radioWantPlay = !!autoplay;
    try { el.pause(); } catch {}
    el.preload = 'auto';
    el.src = url;
    el.volume = this.volume * this.sleepFade;
    el.load();
    // The load() above can queue a stale error event; ignore errors
    // until this task runs so the reset is not mistaken for a failure.
    setTimeout(() => { this._radioResetting = false; }, 0);
    if (autoplay) this.playRadioEl();
    else this.setPlaying(false);
  }

  // Interval watchdog for radio: while the user wants playback, time
  // must keep advancing. Unlike the one-shot file watch it does not
  // stand down just because el.paused is true — a rejected play()
  // leaves paused true, and that silent state is exactly the failure
  // this watch exists to catch. User intent (_radioWantPlay), not
  // el.paused, decides whether a stall counts.
  armRadioWatch(gen) {
    clearInterval(this._radioWatch);
    let lastT = this.radioEl.currentTime || 0;
    let stallSec = 0;
    this._radioWatch = setInterval(() => {
      if (this.backend !== 'radio' || gen !== this._radioGen || !this._radioWantPlay) { clearInterval(this._radioWatch); return; }
      const el = this.radioEl;
      const t = el.currentTime || 0;
      if (t > lastT + 0.05) { lastT = t; stallSec = 0; if (!this.playing) this.setPlaying(true); return; }
      if (el.readyState >= 3 && !el.paused) { stallSec = 0; return; }
      stallSec += 2;
      if (stallSec >= 10) { clearInterval(this._radioWatch); this.radioStalled(); }
    }, 2000);
  }

  async playRadioEl() {
    const el = this.radioEl;
    const gen = this._radioGen;
    this._radioWantPlay = true;
    this.armRadioWatch(gen);
    let abortRetries = 0;
    const attempt = () => {
      let p;
      try { p = el.play(); } catch (e) { handleReject(e); return; }
      if (!p || !p.catch) return;
      p.then(() => {
        if (this.backend !== 'radio' || gen !== this._radioGen) return;
        this.setPlaying(true);
      }).catch(handleReject);
    };
    const handleReject = (e) => {
      if (this.backend !== 'radio' || gen !== this._radioGen || !this._radioWantPlay) return;
      // A load() racing the play request aborts it; retry the play.
      if (e && e.name === 'AbortError' && abortRetries < 3) {
        abortRetries += 1;
        setTimeout(() => { if (gen === this._radioGen && this._radioWantPlay) attempt(); }, 300);
        return;
      }
      clearInterval(this._radioWatch);
      if (e && e.name === 'NotAllowedError') {
        this._radioWantPlay = false;
        this.setPlaying(false);
        if (this.cb.onError) this.cb.onError(new Error('Tap play to start playback.'));
        return;
      }
      this.radioStalled();
    };
    attempt();
  }

  // One automatic retry on an alternate mirror / cache-busted URL,
  // then surface the error.
  radioStalled() {
    if (this.backend !== 'radio' || !this._radioTrack) return;
    this._radioAttempts = (this._radioAttempts || 0) + 1;
    if (this._radioAttempts <= 1) {
      const alt = alternateRadioUrl(this._radioTrack.streamUrl);
      if (alt) { this.startRadioUrl(alt, true); return; }
    }
    this.setPlaying(false);
    this._radioWantPlay = false;
    if (this.cb.onError) this.cb.onError(new Error('Radio stream failed. Check the stream URL and connection.'));
  }

  radioError() {
    // A stale error event queued by the reset load() arrives after the
    // fresh load() has cleared el.error — only act on a live error.
    if (this.backend !== 'radio' || this._radioResetting || !this.radioEl.src || !this.radioEl.error) return;
    clearInterval(this._radioWatch);
    this.radioStalled();
  }

  async loadYouTube(track, autoplay, startAt) {
    this.backend = 'youtube';
    if (!this.yt) {
      this.yt = new YouTubeBackend(this.ytContainerId, {
        onEnded: () => { if (this.backend === 'youtube') this.onEnded(); },
        onPlay: () => { if (this.backend === 'youtube') this.setPlaying(true); },
        onPause: () => { if (this.backend === 'youtube') this.setPlaying(false); },
        onTime: (t, d) => { if (this.backend === 'youtube') this.onTime(t, d); },
        onAd: (isAd) => { if (this.backend === 'youtube' && this.cb.onAd) this.cb.onAd(isAd); },
        onBuffering: (b) => { if (this.backend === 'youtube' && this.cb.onBuffering) this.cb.onBuffering(b); },
        onAutoplayBlocked: () => { if (this.backend === 'youtube' && !(this.yt && this.yt.adState)) { this.setPlaying(false); if (this.cb.onAutoplayBlocked) this.cb.onAutoplayBlocked(); } },
        onError: (e) => { if (this.cb.onError) this.cb.onError(new Error('YouTube playback error. The video may block embedding.')); },
      });
      await this.yt.init();
    }
    this.yt.load(track.youtubeId, autoplay, track.duration || 0);
    if (startAt > 0) setTimeout(() => this.yt.seek(startAt), 800);
    this.yt.setRate(this.speed);
    this.yt.setVolume(this.volume * this.sleepFade);
    this.setPlaying(!!autoplay);
  }

  // Pre-create the YouTube player so the first tap plays without the
  // multi-second API/player setup (which also expires tap activation).
  async warmYouTube() {
    if (this.yt) { if (!this.yt.ready) await this.yt.init(); return; }
    this.yt = new YouTubeBackend(this.ytContainerId, {
      onEnded: () => { if (this.backend === 'youtube') this.onEnded(); },
      onPlay: () => { if (this.backend === 'youtube') this.setPlaying(true); },
      onPause: () => { if (this.backend === 'youtube') this.setPlaying(false); },
      onTime: (t, d) => { if (this.backend === 'youtube') this.onTime(t, d); },
      onAd: (isAd) => { if (this.backend === 'youtube' && this.cb.onAd) this.cb.onAd(isAd); },
      onBuffering: (b) => { if (this.backend === 'youtube' && this.cb.onBuffering) this.cb.onBuffering(b); },
      onAutoplayBlocked: () => { if (this.backend === 'youtube' && !(this.yt && this.yt.adState)) { this.setPlaying(false); if (this.cb.onAutoplayBlocked) this.cb.onAutoplayBlocked(); } },
      onError: (e) => { if (this.cb.onError) this.cb.onError(new Error('YouTube playback error. The video may block embedding.')); },
    });
    await this.yt.init();
  }

  // Play a short clip (Song Quiz). Emits onClipEnd when finished.
  playClip(track, startAt = 0, clipSeconds = 5) {
    this.queue = [track];
    this.index = 0;
    this.emitQueue();
    this.loadCurrent(true, startAt);
    this.clipEndAt = startAt + clipSeconds;
  }

  setPlaying(p) {
    this.playing = p;
    if (!p) this.flushListen();
    if (this.cb.onPlayState) this.cb.onPlayState(p);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = p ? 'playing' : 'paused';
  }

  async toggle() {
    if (!this.currentTrack && this.queue.length) { this.loadCurrent(true); return; }
    if (this.playing) this.pause(); else this.play();
  }
  async play() {
    if (!this.currentTrack) return;
    if (this.backend === 'file') {
      if (!this.remoteActive) { this.ensureGraph(); await this.resumeCtx(); }
      await this.playElement(this.fileEl());
    } else if (this.backend === 'radio') {
      if (!this.radioEl.src) { await this.loadRadio(this.currentTrack, true); return; }
      this._radioTrack = this.currentTrack;
      this._radioAttempts = 0;
      await this.playRadioEl();
    } else if (this.backend === 'youtube' && this.yt) { this.yt.play(); this.setPlaying(true); }
  }
  pause() {
    clearTimeout(this._watchTimer);
    clearInterval(this._radioWatch);
    this._radioWantPlay = false;
    if (this.backend === 'file') this.fileEl().pause();
    else if (this.backend === 'radio') this.radioEl.pause();
    else if (this.backend === 'youtube' && this.yt) this.yt.pause();
    this.setPlaying(false);
  }
  next(auto = false) {
    const n = this.nextIndex(auto);
    if (n < 0) { this.pause(); return; }
    this.index = n;
    this.loadCurrent(true);
  }
  prev() {
    const t = this.getTime();
    if (t > 3) { this.seek(0); return; }
    this.index = this.index - 1 < 0 ? this.queue.length - 1 : this.index - 1;
    this.loadCurrent(true);
  }
  seek(sec) {
    if (this.backend === 'file') { const el = this.fileEl(); if (Number.isFinite(el.duration)) el.currentTime = Math.max(0, Math.min(sec, el.duration)); }
    else if (this.backend === 'youtube' && this.yt) this.yt.seek(sec);
  }
  setSpeed(rate) {
    const r = Number(rate);
    this.speed = Number.isFinite(r) && r >= 0.25 && r <= 4 ? r : 1;
    this.els.forEach((el) => { el.playbackRate = this.speed; });
    this.remoteEl.playbackRate = this.speed;
    if (this.yt) this.yt.setRate(this.speed);
  }
  getTime() {
    if (this.backend === 'file') return this.fileEl().currentTime || 0;
    if (this.backend === 'youtube' && this.yt) return this.yt.getTime();
    return this.radioEl.currentTime || 0;
  }
  getDuration() {
    if (this.backend === 'file') return this.fileEl().duration || 0;
    if (this.backend === 'youtube' && this.yt) return this.yt.getDuration();
    return Infinity;
  }

  onTime(t, d) {
    if (this.cb.onTime) this.cb.onTime(t, d);
    // Lock-screen / notification scrubber position (finite durations).
    if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && Number.isFinite(d) && d > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: d,
          position: Math.min(Math.max(0, t || 0), d),
          playbackRate: this.speed || 1,
        });
      } catch {}
    }
    if (this.clipEndAt != null && t >= this.clipEndAt) {
      this.clipEndAt = null;
      this.pause();
      if (this.cb.onClipEnd) this.cb.onClipEnd();
      return;
    }
    // Crossfade into the next file track.
    if (this.backend === 'file' && !this.remoteActive && this.playing && !this.transitioning && this.crossfadeSeconds > 0
      && Number.isFinite(d) && d > 0 && d - t <= this.crossfadeSeconds && this.repeat !== 'one') {
      const n = this.nextIndex(true);
      const nextTrack = this.queue[n];
      if (n >= 0 && nextTrack && nextTrack.source !== 'youtube' && nextTrack.source !== 'radio'
        && !isRemoteUrl(this.trackUrl(nextTrack), window.location.origin)) this.startCrossfade(n);
    }
  }

  startCrossfade(nextIdx) {
    this.transitioning = true;
    const fromEl = this.activeEl;
    const toEl = 1 - fromEl;
    const cf = Math.max(1, this.crossfadeSeconds);
    const track = this.queue[nextIdx];
    this.flushListen();
    this.index = nextIdx;
    this.currentTrack = track;
    if (this.cb.onTrack) this.cb.onTrack(track, this.index);
    this.updateMediaSession(track);
    const el = this.els[toEl];
    el.src = this.trackUrl(track);
    el.playbackRate = this.speed;
    this.applyGain(toEl, 0);
    this.resumeCtx().then(() => el.play()).then(() => {
      this.applyGain(toEl, 1, cf);
      this.applyGain(fromEl, 0, cf);
      setTimeout(() => {
        try { this.els[fromEl].pause(); } catch {}
        this.activeEl = toEl;
        this.transitioning = false;
        this.emitQueue();
      }, cf * 1000);
      this.activeEl = toEl;
      this.setPlaying(true);
      this.emitQueue();
    }).catch(() => { this.transitioning = false; });
  }

  onEnded() {
    if (this.transitioning) return;
    this.flushListen();
    if (this.repeat === 'one') { this.seek(0); this.play(); return; }
    this.next(true);
  }

  // ---------- Sleep timer ----------
  setSleep(minutes) {
    this.sleepEndsAt = minutes ? Date.now() + minutes * 60000 : null;
    this.sleepFade = 1;
    this.applySleepFade();
    return this.sleepEndsAt;
  }
  sleepRemainingSec() { return this.sleepEndsAt ? Math.max(0, Math.round((this.sleepEndsAt - Date.now()) / 1000)) : null; }
  checkSleep() {
    if (!this.sleepEndsAt) return;
    const left = (this.sleepEndsAt - Date.now()) / 1000;
    if (left <= 0) { this.sleepEndsAt = null; this.sleepFade = 1; this.pause(); if (this.cb.onSleepEnd) this.cb.onSleepEnd(); return; }
    this.sleepFade = left < 10 ? Math.max(0, left / 10) : 1;
    this.applySleepFade();
  }
  applySleepFade() {
    if (this.backend === 'file') { if (this.remoteActive) this.remoteEl.volume = this.volume * this.sleepFade; else this.applyGain(this.activeEl, 1); }
    if (this.backend === 'radio') this.radioEl.volume = this.volume * this.sleepFade;
    if (this.backend === 'youtube' && this.yt) this.yt.setVolume(this.volume * this.sleepFade);
  }

  flushListen() {
    if (this.currentTrack && this.listenAccum > 0 && this.cb.onListen) {
      this.cb.onListen(this.currentTrack, this.listenAccum);
    }
    this.listenAccum = 0;
  }

  // ---------- Media Session ----------
  setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch {} };
    set('play', () => this.play());
    set('pause', () => this.pause());
    set('nexttrack', () => this.next());
    set('previoustrack', () => this.prev());
    set('seekto', (e) => { if (e.seekTime != null) this.seek(e.seekTime); });
    set('seekforward', () => this.seek(this.getTime() + 10));
    set('seekbackward', () => this.seek(this.getTime() - 10));
  }
  updateMediaSession(track) {
    if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Keio Music',
        artist: track.artist || '',
        album: track.album || 'Keio Music',
        artwork: track.art ? [{ src: track.art, sizes: '512x512', type: 'image/png' }] : [{ src: 'icons/icon-512.svg', sizes: '512x512', type: 'image/svg+xml' }],
      });
    } catch {}
  }
}
