// Keio Music v3 — app integration (original code).
// v3: photographic artwork, SVG line icons, Echo-matched layout polish.
import { Player, EQ_PRESETS } from './player.js';
import { store, loadSettings, saveSettings, buildBackup, parseBackup, DEFAULT_SETTINGS } from './storage.js';
import { DEMO_TRACKS, RADIO_STATIONS } from './radio.js';
import { parseYouTubeId, KEIO_YT_API_KEY } from './youtube.js';
import { CURATED_SECTIONS, fetchBrowseSection, fetchArtist, searchYouTubeCached, fetchSuggestions, QUOTA_RESET_NOTE } from './browse.js';
import { aiAvailable, aiSmartSearch, aiLyricMeaning, aiMoodPlaylist } from './ai.js';
import { fetchLyrics, parseLrc, plainToLines, activeLineIndex, displayLines, makeLyricsCard } from './lyrics.js';
import { summarize, dataUsage, dayKey } from './stats.js';
import { generateOptions, pickQuizTrack, scoreAnswer, quizGrade } from './quiz.js';
import { findDuplicates, duplicateCleanupPlan, searchTracks, parseFilenameMeta, formatTime, makeId, coverArt } from './library.js';
import { icon, hydrateIcons } from './icons.js';

// Version marker set at module load (before boot) so support checks can
// tell which code a failing device actually ran.
const KEIO_VERSION = '3.16';
document.documentElement.dataset.keioVersion = KEIO_VERSION;
{
  const vEl = document.getElementById('appVersion');
  if (vEl) vEl.textContent = `v${KEIO_VERSION}`;
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  const hint = document.getElementById('iosInstallHint');
  if (hint && isIos && !standalone) hint.hidden = false;
}

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let settings;
let userTracks = [];
let playlists = [];
let events = [];
let meta = { fav: {}, counts: {}, recent: [] };
let objectUrls = new Map();
let currentView = 'home';
let searchFilter = 'all';
let searchMode = 'keio'; // keio | youtube
let ytSearchSeq = 0;
let ytDebounce = null;
let openPlaylistId = null;
let lyricsState = { lines: [], synced: false, loadedFor: null, roman: false };
let deferredInstall = null;
let wakeLock = null;
let activeMood = 'all';
let libTab = 'playlists';
let libPill = null;
let statsRangeDays = 7;
let playerSeg = 'song';
let lyricsFollowing = true;
let sleepEndOfSong = false;
let eqEnabled = true;
let optionsTrack = null;
let browseData = null; // sectionId -> results (1-unit browse, cached in browse.js)
let browseLoading = false;
let artistState = { channelId: '', title: '', results: [] };
let selectedLyricLine = -1;
let suggestSeq = 0;
let suggestDebounce = null;
let moodAiState = { picks: [], searches: [] };

const player = new Player({
  onTrack: (track) => onTrackChanged(track),
  onPlayState: (p) => syncPlayButtons(p),
  onTime: (t, d) => onTime(t, d),
  onAd: (isAd) => {
    adPlaying = isAd;
    syncAdSkipButtons();
    if (isAd) toast('Ad playing (muted) — your song starts right after');
    else if (adSkipReturn) {
      adSkipReturn = false;
      if (!$('playerView').hidden && playerSeg === 'video') setPlayerSeg('song');
    }
  },
  onBuffering: (b) => { $('ytWrap').classList.toggle('buffering', !!b); },
  onAutoplayBlocked: () => toast('Tap play to start the song'),
  onQueue: () => { renderQueue(); renderQueueSheet(); },
  onListen: (track, sec) => recordListen(track, sec),
  onError: (err) => toast(err.message || 'Playback error'),
  onClipEnd: () => quizClipEnded(),
  onSleepEnd: () => toast('Sleep timer ended. Good night'),
}, { ytContainerId: 'ytPlayer' });

function allTracks() {
  const decorate = (t) => ({
    ...t,
    favorite: t.source === 'local' || t.source === 'youtube' ? !!t.favorite : !!meta.fav[t.id],
    playCount: t.playCount || meta.counts[t.id] || 0,
    objectUrl: objectUrls.get(t.id) || t.objectUrl || '',
  });
  return [...userTracks.map(decorate), ...DEMO_TRACKS.map(decorate), ...RADIO_STATIONS.map(decorate)];
}
function trackById(id) { return allTracks().find((t) => t.id === id); }
function playableTracks() { return allTracks().filter((t) => t.source !== 'radio' || t.streamUrl); }
function artFor(t) { return t.art || coverArt(t); }
function fbAttrs(t) { return `data-fb="1" data-fb-title="${esc(t.title || 'Keio')}" data-fb-artist="${esc(t.artist || '')}"${t.youtubeId ? ` data-yt="${esc(t.youtubeId)}"` : ''}`; }
// If a remote artwork URL fails, swap in the generated cover (never a broken image).
// YouTube thumbnails: maxresdefault 404s for some videos — try hqdefault first.
document.addEventListener('error', (e) => {
  const el = e.target;
  if (el && el.tagName === 'IMG' && el.dataset && el.dataset.fb) {
    if (el.dataset.yt && !el.dataset.ytTried) {
      el.dataset.ytTried = '1';
      el.src = `https://i.ytimg.com/vi/${el.dataset.yt}/hqdefault.jpg`;
      return;
    }
    el.removeAttribute('data-fb');
    el.src = coverArt({ title: el.dataset.fbTitle || 'Keio', artist: el.dataset.fbArtist || '' });
  }
}, true);
// Artwork fade-in: CSS keeps card art transparent until it loads.
document.addEventListener('load', (e) => {
  const el = e.target;
  if (el && el.tagName === 'IMG') el.classList.add('loaded');
}, true);
function isFav(t) { return t.source === 'local' || t.source === 'youtube' ? !!userTracks.find((x) => x.id === t.id)?.favorite : !!meta.fav[t.id]; }

// ---------- Moods & genres (Keio content mapping) ----------
const byIds = (ids) => ids.map((id) => trackById(id)).filter(Boolean);
const demos = (...n) => byIds(n.map((i) => `demo_${i}`));
const MOODS = [
  { id: 'all', label: 'All', pick: () => [] },
  { id: 'energize', label: 'Energize', pick: () => [...demos(1, 3, 5, 7), ...byIds(['radio_paradise']), ...allTracks().filter((t) => t.source === 'local')] },
  { id: 'workout', label: 'Workout', pick: () => [...demos(2, 4, 6, 8), ...byIds(['radio_secretagent'])] },
  { id: 'feelgood', label: 'Feel good', pick: () => [...allTracks().filter((t) => t.favorite), ...demos(1, 2), ...byIds(['radio_lush'])] },
  { id: 'party', label: 'Party', pick: () => [...demos(3, 6, 8), ...byIds(['radio_groovesalad', 'radio_paradise'])] },
  { id: 'relax', label: 'Relax', pick: () => [...byIds(['radio_lush', 'radio_dronezone', 'radio_deepspaceone']), ...demos(5)] },
  { id: 'commute', label: 'Commute', pick: () => [...byIds(['radio_paradise', 'radio_illinois']), ...demos(4, 7)] },
  { id: 'focus', label: 'Focus', pick: () => byIds(['radio_dronezone', 'radio_deepspaceone', 'radio_sonicuniverse']) },
  { id: 'sleep', label: 'Sleep', pick: () => byIds(['radio_dronezone', 'radio_deepspaceone', 'radio_lush']) },
];
const U = (id) => `https://images.unsplash.com/${id}?w=600&q=80&auto=format&fit=crop`;
const GENRES = [
  ['Hits', U('photo-1459749411175-04bf5292ceea'), () => [...demos(1, 2, 3), ...byIds(['radio_paradise'])]],
  ['Alternative', U('photo-1461784121038-f088ca1e7714'), () => demos(5, 6)],
  ['Pop', U('photo-1506157786151-b8491531f063'), () => demos(1, 4)],
  ['Hip-Hop', U('photo-1487180144351-b8472da7d491'), () => demos(3, 7)],
  ['Country', U('photo-1525201548942-d8732f6617a0'), () => byIds(['radio_illinois'])],
  ['Dance', U('photo-1470229722913-7c0e2dbbafd3'), () => [...demos(6, 8), ...byIds(['radio_groovesalad'])]],
  ['Rock', U('photo-1524368535928-5b5e00ddc76b'), () => demos(2, 5)],
  ['Latin', U('photo-1516450360452-9312f5e86fc7'), () => demos(4, 8)],
  ['R&B', U('photo-1485579149621-3123dd979885'), () => demos(7, 2)],
  ['Indie', U('photo-1571330735066-03aaa9429d89'), () => demos(5, 1)],
  ['Workout', U('photo-1517836357463-d25dfeac3438'), () => demos(2, 4, 6, 8)],
  ['Chill', U('photo-1484704849700-f032a568e944'), () => byIds(['radio_lush', 'radio_groovesalad'])],
  ['Party', U('photo-1533174072545-7a4b6ad7a6c3'), () => [...demos(3, 6), ...byIds(['radio_paradise'])]],
  ['Focus', U('photo-1434030216411-0b793f4b4173'), () => byIds(['radio_dronezone', 'radio_sonicuniverse'])],
  ['Electronic', U('photo-1550745165-9bc0b252726f'), () => [...demos(8), ...byIds(['radio_deepspaceone'])]],
  ['Classical', U('photo-1507838153414-b4b713384a76'), () => byIds(['radio_illinois', 'radio_lush'])],
  ['Jazz', U('photo-1511192336575-5a79af67a629'), () => byIds(['radio_secretagent', 'radio_sonicuniverse'])],
  ['K-Pop', U('photo-1429962714451-bb934ecdc4ec'), () => demos(1, 6)],
  ['Metal', U('photo-1498038432885-c6f3f1b912ee'), () => demos(7)],
  ['Soul', U('photo-1590602847861-f357a9332bbc'), () => byIds(['radio_lush', 'radio_paradise'])],
  ['Bollywood', U('photo-1532375810709-75b1da00537c'), () => allTracks().filter((t) => /bollywood|hindi|desi/i.test(`${t.title} ${t.artist}`))],
  ['Sleep', U('photo-1519681393784-d120267933ba'), () => byIds(['radio_dronezone', 'radio_deepspaceone'])],
  ['Acoustic', U('photo-1510915361894-db8b60106cb1'), () => demos(5)],
  ['My Music', U('photo-1458560871784-56d23406c091'), () => allTracks().filter((t) => t.source === 'local' || t.source === 'youtube')],
];

// ---------- Boot ----------
async function boot() {
  // Register/update the service worker FIRST so a new deploy can always
  // land, even if a later boot step hits bad saved data.
  registerSW();
  hydrateIcons();
  renderSkeletons();
  // Every saved-data load gets a safe fallback: a returning user's old
  // or damaged data must never stop the app from starting.
  const safe = async (p, fallback) => { try { return await p; } catch (e) { console.warn('boot load failed', e); return fallback; } };
  settings = await safe(loadSettings(), { ...DEFAULT_SETTINGS });
  // Coerce saved settings to safe types — a damaged value (e.g. speed
  // stored as text) must never throw during boot.
  settings = { ...DEFAULT_SETTINGS, ...(settings && typeof settings === 'object' ? settings : {}) };
  settings.speed = Number.isFinite(Number(settings.speed)) && Number(settings.speed) >= 0.5 && Number(settings.speed) <= 2 ? Number(settings.speed) : 1;
  settings.crossfadeSeconds = Number.isFinite(Number(settings.crossfadeSeconds)) && Number(settings.crossfadeSeconds) >= 0 ? Number(settings.crossfadeSeconds) : DEFAULT_SETTINGS.crossfadeSeconds;
  settings.eqBands = Array.isArray(settings.eqBands) && settings.eqBands.length === 5 && settings.eqBands.every((n) => Number.isFinite(Number(n))) ? settings.eqBands.map(Number) : [...DEFAULT_SETTINGS.eqBands];
  if (typeof settings.accent !== 'string' || !settings.accent) settings.accent = DEFAULT_SETTINGS.accent;
  settings.normalize = !!settings.normalize;
  settings.keepScreenOn = settings.keepScreenOn !== false;
  userTracks = await safe(store.getAllTracks(), []);
  playlists = await safe(store.getAllPlaylists(), []);
  events = await safe(store.kvGet('events', []), []);
  meta = await safe(store.kvGet('meta', { fav: {}, counts: {}, recent: [] }), { fav: {}, counts: {}, recent: [] });
  if (!Array.isArray(userTracks)) userTracks = [];
  if (!Array.isArray(playlists)) playlists = [];
  if (!Array.isArray(events)) events = [];
  if (!meta || typeof meta !== 'object') meta = { fav: {}, counts: {}, recent: [] };
  if (!meta.fav || typeof meta.fav !== 'object') meta.fav = {};
  if (!meta.counts || typeof meta.counts !== 'object') meta.counts = {};
  if (!Array.isArray(meta.recent)) meta.recent = [];
  for (const t of userTracks) {
    if (t && t.source === 'local') {
      const blob = await safe(store.getBlob(t.id), null);
      if (blob) objectUrls.set(t.id, URL.createObjectURL(blob));
    }
  }
  // No single UI step may kill boot: run each guarded, log and continue.
  const step = (name, fn) => { try { fn(); } catch (e) { console.error(`boot step ${name} failed`, e); } };
  step('applySettingsToPlayer', applySettingsToPlayer);
  step('applyAccent', () => applyAccent(settings.accent));
  step('buildSettingsUI', buildSettingsUI);
  step('buildEqSheet', buildEqSheet);
  step('bindUI', bindUI);
  try { renderAll(); } catch (e) { console.error('renderAll failed', e); try { renderHome(); } catch (e2) { console.error('renderHome failed', e2); } }
  const h = new Date().getHours();
  step('greeting', () => { $('greeting').textContent = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; });
  step('updateQuizBest', updateQuizBest);
  step('positionNavIndicator', positionNavIndicator);
}
function renderSkeletons() {
  $('homeSections').innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div>';
}
function applySettingsToPlayer() {
  player.crossfadeSeconds = settings.crossfadeSeconds;
  player.setSpeed(settings.speed || 1);
  player.setEq(eqEnabled ? (settings.eqBands || [0, 0, 0, 0, 0]) : [0, 0, 0, 0, 0]);
  player.setNormalize(settings.normalize);
  $('speedBtn').textContent = `${settings.speed || 1}×`;
}
function applyAccent(color) {
  document.documentElement.style.setProperty('--accent', color);
}
async function persistMeta() { await store.kvSet('meta', meta); }
async function persistEvents() { if (events.length > 5000) events = events.slice(-5000); await store.kvSet('events', events); }

// ---------- Navigation ----------
function go(view) {
  currentView = view;
  const apply = () => {
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
    document.querySelectorAll('.bottom-nav button').forEach((b) => b.classList.toggle('active', b.dataset.go === view));
    if (view === 'stats') renderStats();
    if (view === 'library') renderLibrary();
    if (view === 'search') renderSearch();
    if (view === 'history') renderHistory();
    if (view === 'radio') renderRadioView();
    window.scrollTo({ top: 0 });
    positionNavIndicator();
  };
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(apply);
  else apply();
}
function positionNavIndicator() {
  requestAnimationFrame(() => {
    const active = document.querySelector('.bottom-nav button.active');
    const ind = $('navIndicator');
    if (!active || !ind) return;
    // Slide with transform only; width is set instantly (not animated).
    ind.style.width = `${active.offsetWidth}px`;
    ind.style.transform = `translateX(${active.offsetLeft}px)`;
  });
}
window.addEventListener('resize', positionNavIndicator);

// ---------- Rendering helpers ----------
function eqBars() { return '<span class="eq-bars"><i></i><i></i><i></i></span>'; }
function trackRow(t, list, index, opts = {}) {
  const playing = player.currentTrack && player.currentTrack.id === t.id;
  return `<div class="track-row ${playing ? 'playing' : ''}" data-play="${esc(t.id)}" data-list="${esc(list)}" data-index="${index}" role="button" tabindex="0">
    <img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" loading="lazy" decoding="async">
    <div class="track-meta"><strong>${playing && player.playing ? eqBars() : ''}${esc(t.title)} ${t.needsFile ? '<span class="badge">needs file</span>' : ''}</strong><small>${esc(t.artist)}${t.duration ? ` · ${formatTime(t.duration)}` : ''}</small></div>
    ${opts.badge === false ? '' : `<span class="badge">${{ local: 'My file', demo: 'Demo', radio: 'Radio', youtube: 'YouTube' }[t.source] || t.source}</span>`}
    <div class="track-actions">
      <button class="mini-icon ${t.favorite ? 'liked' : ''}" data-like="${esc(t.id)}" aria-label="Favorite">${icon('heart', { size: 19, filled: !!t.favorite })}</button>
      <button class="mini-icon" data-menu="${esc(t.id)}" aria-label="More">${icon('more-v', { size: 19 })}</button>
    </div></div>`;
}
function songCard(t, list, index) {
  return `<button class="song-card" data-play="${esc(t.id)}" data-list="${esc(list)}" data-index="${index}"><img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" loading="lazy" decoding="async"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></button>`;
}
function sectionHtml(eyebrow, title, tracks, listName, style = 'cards') {
  if (!tracks.length) return `<div class="home-section"><div class="section-head"><div><span class="eyebrow">${esc(eyebrow)}</span><h2>${esc(title)}</h2></div></div><p class="empty-note">Nothing here yet — add music and it will show up.</p></div>`;
  const body = style === 'rows'
    ? `<div class="track-list" data-listwrap="${esc(listName)}">${tracks.map((t, i) => trackRow(t, listName, i)).join('')}</div>`
    : `<div class="card-row" data-listwrap="${esc(listName)}">${tracks.map((t, i) => songCard(t, listName, i)).join('')}</div>`;
  return `<div class="home-section"><div class="section-head"><div><span class="eyebrow">${esc(eyebrow)}</span><h2>${esc(title)}</h2></div><span class="section-arrow">${icon('chevron-right', { size: 18 })}</span></div>${body}</div>`;
}
function bindListTracks(root) {
  root.querySelectorAll('[data-listwrap]').forEach((el) => {
    const name = el.dataset.listwrap;
    el._tracks = listTracksByName(name);
    el.classList.add(el.classList.contains('card-row') ? 'card-grid-host' : 'track-list');
  });
}
function listTracksByName(name) {
  const all = allTracks();
  if (name === 'recent') return meta.recent.map((id) => all.find((t) => t.id === id)).filter(Boolean).slice(0, 10);
  if (name === 'demo') return all.filter((t) => t.source === 'demo');
  if (name === 'radio') return all.filter((t) => t.source === 'radio');
  if (name === 'fav') return all.filter((t) => t.favorite);
  if (name === 'mixes') return mixesTracks();
  if (name === 'throwbacks') return throwbackTracks();
  if (name === 'hero') return heroTracks();
  if (name.startsWith('mood:')) return MOODS.find((m) => m.id === name.slice(5))?.pick() || [];
  if (name === 'search') return searchTracks(all, $('searchInput').value, searchFilter);
  if (name === 'library') return libraryTracks();
  if (name === 'history') return historyTracks();
  if (name === 'playlist') { const pl = playlists.find((p) => p.id === openPlaylistId); return pl ? pl.trackIds.map((id) => trackById(id)).filter(Boolean) : []; }
  if (name === 'genre') return genreTracks || [];
  return all;
}
let genreTracks = [];
let genreActive = false;
function heroTracks() {
  const all = allTracks();
  const seen = new Set(); const out = [];
  const push = (t) => { if (t && !seen.has(t.id)) { seen.add(t.id); out.push(t); } };
  if (activeMood !== 'all') MOODS.find((m) => m.id === activeMood)?.pick().forEach(push);
  meta.recent.map((id) => all.find((t) => t.id === id)).forEach(push);
  all.filter((t) => t.favorite).forEach(push);
  all.filter((t) => t.source === 'demo').forEach(push);
  all.filter((t) => t.source === 'local').forEach(push);
  return out.slice(0, 6);
}
function mixesTracks() {
  const all = allTracks();
  const top = [...all].sort((a, b) => (b.playCount || 0) - (a.playCount || 0)).slice(0, 5);
  return [...top, ...all.filter((t) => t.source === 'demo').slice(0, 3)].filter((t, i, a) => a.findIndex((x) => x.id === t.id) === i).slice(0, 6);
}
function throwbackTracks() {
  return allTracks().filter((t) => t.source === 'local' || t.source === 'demo').slice().reverse().slice(0, 8);
}
function renderHome() {
  $('moodChips').innerHTML = MOODS.map((m) => `<button class="mood-chip ${activeMood === m.id ? 'active' : ''}" data-mood="${m.id}">${activeMood === m.id ? icon('check', { size: 14 }) : ''}${m.label}</button>`).join('');
  const hero = heroTracks();
  // Photo art gets the gradient + title overlay; generated covers
  // already carry their own typography, so overlaying would double it.
  // The generated cover doubles as the loading placeholder behind the photo.
  $('heroCarousel').innerHTML = hero.map((t, i) => {
    const photo = t.art && !t.art.startsWith('data:');
    const ph = photo ? ` style="background-image:url(&quot;${coverArt(t)}&quot;)"` : '';
    return `<button class="hero-card" data-play="${esc(t.id)}" data-list="hero" data-index="${i}" data-hero="1"${ph}><img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" decoding="async">${photo ? `<span class="hero-overlay"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></span>` : ''}</button>`;
  }).join('');
  $('heroCarousel')._tracks = hero;
  hero.slice(0, 3).forEach((t) => { if (t.art && !t.art.startsWith('data:')) { const im = new Image(); im.src = t.art; } });
  const all = allTracks();
  const recent = listTracksByName('recent');
  const favs = all.filter((t) => t.favorite).slice(0, 10);
  let html = '';
  if (activeMood !== 'all') {
    const mood = MOODS.find((m) => m.id === activeMood);
    html += sectionHtml(`For ${mood.label.toLowerCase()}`, `${mood.label} picks`, mood.pick(), `mood:${mood.id}`, 'cards');
  }
  html += sectionHtml('Jump back in', 'Recently played', recent.length ? recent : playableTracks().slice(0, 6), 'recent', 'cards');
  html += sectionHtml('Free forever', 'Free demo library', all.filter((t) => t.source === 'demo'), 'demo', 'cards');
  html += sectionHtml('Live now', 'Live radio', all.filter((t) => t.source === 'radio'), 'radio', 'rows');
  html += sectionHtml('Made for you', 'Song mixes', mixesTracks(), 'mixes', 'rows');
  html += sectionHtml('Classics from your library', 'Throwbacks', throwbackTracks(), 'throwbacks', 'cards');
  html += sectionHtml('Your picks', 'Your favorites', favs, 'fav', 'cards');
  $('homeSections').innerHTML = html;
  bindListTracks($('homeSections'));
  renderBrowse();
  // legacy containers (kept in sync for any external checks)
  $('recentList')._tracks = recent;
  $('demoGrid')._tracks = all.filter((t) => t.source === 'demo');
  $('radioList')._tracks = all.filter((t) => t.source === 'radio');
  $('favList')._tracks = favs;
}
// ---------- 1-unit YouTube browse (Home sections + artist pages) ----------
function browseCard(r, sectionId, i) {
  return `<div class="browse-card"><button class="song-card" data-browse-play="${esc(sectionId)}" data-index="${i}"><img src="${esc(r.thumb)}" data-fb="1" data-fb-title="${esc(r.title)}" data-fb-artist="${esc(r.channel)}" data-yt="${esc(r.youtubeId)}" alt="" loading="lazy" decoding="async"><strong>${esc(r.title)}</strong><small>${esc(r.channel)}${r.duration ? ` · ${formatTime(r.duration)}` : ''}</small></button></div>`;
}
function renderBrowse() {
  const box = $('browseSections');
  if (!box) return;
  if (!KEIO_YT_API_KEY) { box.innerHTML = ''; return; }
  if (browseData) {
    box.innerHTML = CURATED_SECTIONS.map((s) => {
      const results = browseData[s.id] || [];
      if (!results.length) return '';
      const more = results.length > 6 ? `<button class="browse-more" data-browse-more="${esc(s.id)}">Show more</button>` : '';
      return `<div class="home-section"><div class="section-head"><div><span class="eyebrow">${esc(s.eyebrow)}</span><h2>${esc(s.title)}</h2></div>${s.channelId ? `<button class="artist-link" data-artist-channel="${esc(s.channelId)}" data-artist-title="${esc(s.channelTitle || s.title)}">View artist</button>` : ''}</div><div class="browse-grid collapsed" data-browse-grid="${esc(s.id)}">${results.map((r, i) => browseCard(r, s.id, i)).join('')}</div>${more}</div>`;
    }).join('');
    return;
  }
  if (browseLoading) return;
  browseLoading = true;
  box.innerHTML = CURATED_SECTIONS.map((s) => `<div class="home-section"><div class="section-head"><div><span class="eyebrow">${esc(s.eyebrow)}</span><h2>${esc(s.title)}</h2></div></div><div class="skeleton-row"></div></div>`).join('');
  (async () => {
    const data = {};
    for (const s of CURATED_SECTIONS) {
      try { data[s.id] = (await fetchBrowseSection(s)).results; }
      catch { data[s.id] = []; }
    }
    browseData = data;
    browseLoading = false;
    renderBrowse();
  })();
}
async function openArtist(channelId, titleHint = '') {
  if (!channelId) return;
  artistState = { channelId, title: titleHint || 'Artist', results: [] };
  $('artistTitle').textContent = artistState.title;
  $('artistSub').textContent = '';
  $('artistArt').src = coverArt({ title: artistState.title, artist: 'Keio Music' });
  $('artistStatus').textContent = 'Loading songs…';
  $('artistTracks').innerHTML = '';
  go('artist');
  try {
    const artist = await fetchArtist(channelId);
    if (artistState.channelId !== channelId) return;
    artistState = { channelId, title: artist.title, results: artist.results };
    $('artistTitle').textContent = artist.title;
    const subs = Number(artist.subscribers);
    $('artistSub').textContent = subs ? `${subs.toLocaleString('en-IN')} subscribers · YouTube` : 'YouTube artist';
    if (artist.thumb) $('artistArt').src = artist.thumb;
    $('artistStatus').textContent = artist.results.length ? `${artist.results.length} songs · tap to play` : 'No songs found for this artist yet.';
    $('artistTracks').innerHTML = artist.results.map((r, i) => `
      <button class="yt-result" data-artist-result="${i}">
        <img src="${esc(r.thumb)}" data-fb="1" data-fb-title="${esc(r.title)}" data-fb-artist="${esc(r.channel)}" data-yt="${esc(r.youtubeId)}" alt="" loading="lazy" decoding="async">
        <span class="track-meta"><strong>${esc(r.title)}</strong><small>${esc(r.channel)}${r.duration ? ` · ${formatTime(r.duration)}` : ''}</small></span>
        <span class="badge">YouTube</span>
      </button>`).join('');
  } catch (e) {
    $('artistStatus').textContent = e && e.kind === 'quota' ? QUOTA_RESET_NOTE : 'Could not load this artist. Check your connection and try again.';
  }
}
function playBrowseResult(r) {
  if (!r) return;
  addYtSearchResult(r);
}

// ---------- AI helpers ----------
function aiComingSoonNote(el) {
  if (!el) return;
  if (aiAvailable()) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = 'AI is coming soon — one small free setup step is left. Everything else in Keio works now.';
}
function aiErrorText(e) {
  if (e && e.kind === 'limit') return 'AI limit reached for today. It resets tomorrow — your music still works.';
  if (e && e.kind === 'unavailable') return 'AI is coming soon — one small free setup step is left.';
  if (e && e.kind === 'offline') return 'Could not reach the AI helper. Check your connection.';
  return 'AI is busy right now. Try again in a minute.';
}
async function runSmartSearch() {
  const q = $('smartSearchInput').value.trim();
  if (q.length < 2) { toast('Describe the song in a few words first'); return; }
  if (!aiAvailable()) { toast(aiErrorText({ kind: 'unavailable' }), 4500); return; }
  const btn = $('smartSearchBtn');
  btn.disabled = true; btn.textContent = 'Thinking…';
  try {
    const out = await aiSmartSearch(q);
    const terms = out.data?.terms || '';
    if (!terms) throw new Error('empty');
    searchMode = 'youtube';
    $('searchModeToggle').querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('active', x.dataset.mode === 'youtube'));
    $('searchInput').value = terms;
    genreActive = false;
    renderSearch();
    renderYtSearch(true);
    toast(out.data.reason ? `AI search: ${terms} — ${out.data.reason}` : `AI search: ${terms}`, 5000);
    $('ytResults').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { toast(aiErrorText(e), 4500); }
  btn.disabled = false; btn.textContent = 'Ask AI';
}
async function runLyricMeaning() {
  const track = player.currentTrack;
  const panel = $('lyricMeaningPanel');
  if (!track) { toast('Play a song first'); return; }
  const idx = selectedLyricLine >= 0 ? selectedLyricLine : activeLineIndex(lyricsState.lines, player.getTime());
  const line = lyricsState.lines[idx]?.text || '';
  if (!line) { toast('Load lyrics and tap a line first'); return; }
  if (!aiAvailable()) { panel.hidden = false; panel.innerHTML = `<p>${esc(aiErrorText({ kind: 'unavailable' }))}</p>`; return; }
  panel.hidden = false;
  panel.innerHTML = '<p class="muted">AI is reading this line…</p>';
  try {
    const out = await aiLyricMeaning({ title: track.title, artist: track.artist, line, language: $('lyricMeaningLang').value });
    panel.innerHTML = `<p class="meaning-line">“${esc(line)}”</p><p>${esc(out.data?.meaning || '')}</p>${out.fromCache ? '<p class="muted">Saved on this device — no AI quota used.</p>' : ''}`;
  } catch (e) { panel.innerHTML = `<p>${esc(aiErrorText(e))}</p>`; }
}
async function runMoodAi() {
  const mood = $('moodAiInput').value.trim();
  if (mood.length < 2) { toast('Type a mood first — like “rainy evening”'); return; }
  const box = $('moodAiResults');
  if (!aiAvailable()) { box.innerHTML = `<p class="empty-note">${esc(aiErrorText({ kind: 'unavailable' }))}</p>`; return; }
  const btn = $('moodAiBtn');
  btn.disabled = true; btn.textContent = 'Building…';
  box.innerHTML = '<p class="empty-note">AI is building your playlist…</p>';
  try {
    const libraryTitles = allTracks().filter((t) => t.source !== 'radio').slice(0, 40).map((t) => t.title);
    const out = await aiMoodPlaylist({ mood, libraryTitles });
    moodAiState = { picks: out.data?.picks || [], searches: out.data?.searches || [] };
    const picksHtml = moodAiState.picks.map((title) => {
      const t = allTracks().find((x) => x.title.toLowerCase() === String(title).toLowerCase());
      return t ? `<button class="yt-result" data-mood-pick="${esc(t.id)}"><img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" loading="lazy"><span class="track-meta"><strong>${esc(t.title)}</strong><small>${esc(t.artist)} · in your library</small></span></button>` : '';
    }).join('');
    const searchesHtml = moodAiState.searches.map((s, i) => `<button class="yt-result" data-mood-search="${i}"><span class="track-meta"><strong>${esc(s)}</strong><small>Tap to find on YouTube</small></span><span class="badge">YouTube</span></button>`).join('');
    box.innerHTML = `${out.data?.note ? `<p class="muted">${esc(out.data.note)}</p>` : ''}${picksHtml}${searchesHtml}${moodAiState.picks.length ? '<button class="btn primary" id="moodAiSaveBtn">Save library picks as playlist</button>' : ''}` || '<p class="empty-note">No matches this time. Try different mood words.</p>';
    const saveBtn = $('moodAiSaveBtn');
    if (saveBtn) saveBtn.onclick = async () => {
      const tracks = moodAiState.picks.map((title) => allTracks().find((x) => x.title.toLowerCase() === String(title).toLowerCase())).filter(Boolean);
      if (!tracks.length) { toast('No library picks to save'); return; }
      const pl = await createPlaylist(`${mood} mix`);
      pl.trackIds = tracks.map((t) => t.id);
      await store.putPlaylist(pl);
      renderLibrary();
      toast(`Saved “${pl.name}” with ${tracks.length} songs`);
    };
  } catch (e) { box.innerHTML = `<p class="empty-note">${esc(aiErrorText(e))}</p>`; }
  btn.disabled = false; btn.textContent = 'Build';
}

function renderRadioView() {
  const stations = allTracks().filter((t) => t.source === 'radio');
  $('radioViewList').innerHTML = stations.map((t, i) => trackRow(t, 'radio', i, { badge: false })).join('');
  $('radioViewList')._tracks = stations;
}
const GENRE_YT_QUERIES = {
  Hits: 'top hits songs', Alternative: 'alternative rock songs', Pop: 'pop songs',
  'Hip-Hop': 'hip hop songs', Country: 'country songs', Dance: 'dance songs',
  Rock: 'rock songs', Latin: 'latin songs', 'R&B': 'r&b songs', Indie: 'indie songs',
  Workout: 'workout songs', Chill: 'chill songs', Party: 'party songs', Focus: 'focus music',
  Electronic: 'electronic dance music', Classical: 'classical music', Jazz: 'jazz music',
  'K-Pop': 'k-pop songs', Metal: 'metal songs', Soul: 'soul music',
  Bollywood: 'bollywood hits', Sleep: 'sleep music', Acoustic: 'acoustic songs', 'My Music': 'trending songs',
};
function renderSearch() {
  const ytMode = searchMode === 'youtube' && !!KEIO_YT_API_KEY;
  $('filterChips').style.display = ytMode ? 'none' : '';
  $('searchResults').style.display = ytMode ? 'none' : '';
  $('ytResults').hidden = !ytMode;
  $('genreGrid').innerHTML = GENRES.map(([name, img], i) => `<button class="genre-tile" data-genre="${i}"><img src="${esc(img)}" data-fb="1" data-fb-title="${esc(name)}" data-fb-artist="Keio Music" alt="" loading="lazy" decoding="async"><span>${name}</span></button>`).join('');
  if (ytMode) { renderYtSearch(); return; }
  const q = $('searchInput').value.trim();
  const showResults = q.length > 0 || searchFilter !== 'all' || genreActive;
  $('searchResults').style.display = showResults ? '' : 'none';
  const results = genreActive ? genreTracks : searchTracks(allTracks(), q, searchFilter);
  $('searchResults').innerHTML = results.length ? results.map((t, i) => trackRow(t, genreActive ? 'genre' : 'search', i)).join('') : '<p class="empty-note">No matches in your Keio library. Try another word, or add music below.</p>';
  $('searchResults')._tracks = results;
}
function renderYtSearch(immediate = false) {
  const q = $('searchInput').value.trim();
  const box = $('ytResults');
  clearTimeout(ytDebounce);
  if (q.length < 2) {
    box.innerHTML = '<p class="empty-note">Search any song on YouTube — tap a result to play it here.</p>';
    box._results = [];
    return;
  }
  const renderResults = (results, note = '') => {
    box._results = results;
    box.innerHTML = `${note ? `<p class="empty-note">${esc(note)}</p>` : ''}` + (results.length ? results.map((r, i) => `
        <div class="yt-result-wrap"><button class="yt-result" data-yt-result="${i}">
          <img src="${esc(r.thumb)}" data-fb="1" data-fb-title="${esc(r.title)}" data-fb-artist="${esc(r.channel)}" data-yt="${esc(r.youtubeId)}" alt="" loading="lazy" decoding="async">
          <span class="track-meta"><strong>${esc(r.title)}</strong><small>${esc(r.channel)}${r.duration ? ` · ${formatTime(r.duration)}` : ''}</small></span>
          <span class="badge">YouTube</span>
        </button>${r.channelId ? `<button class="artist-link" data-artist-channel="${esc(r.channelId)}" data-artist-title="${esc(r.channel)}">View artist</button>` : ''}</div>`).join('') : '<p class="empty-note">No YouTube songs found. Try another word.</p>');
  };
  const run = async () => {
    const seq = ++ytSearchSeq;
    box.innerHTML = '<p class="empty-note">Searching YouTube…</p>';
    try {
      const { results, fromCache } = await searchYouTubeCached(q);
      if (seq !== ytSearchSeq || searchMode !== 'youtube') return;
      renderResults(results, fromCache ? 'Saved results — no search quota used.' : '');
    } catch (e) {
      if (seq !== ytSearchSeq) return;
      if (e && e.kind === 'quota') {
        toast(QUOTA_RESET_NOTE, 5000);
        renderResults(e.cachedResults || [], `${QUOTA_RESET_NOTE} Showing saved results if any.`);
      } else if (e && e.kind === 'key') {
        toast('YouTube search is not available right now — paste a YouTube link instead', 4500);
        box.innerHTML = '<p class="empty-note">YouTube search is not available right now. Paste a YouTube link below to add a song.</p>';
      } else {
        toast('Could not reach YouTube. Check your connection — your Keio library still works.');
        box.innerHTML = '<p class="empty-note">Could not reach YouTube. Check your connection and try again.</p>';
      }
    }
  };
  if (immediate) run(); else ytDebounce = setTimeout(run, 400);
}
async function addYtSearchResult(r) {
  if (!r) return;
  const existing = userTracks.find((t) => t.youtubeId === r.youtubeId);
  player.unlock();
  if (existing) { playList([existing], 0, true); return; }
  const track = { id: makeId('yt'), youtubeId: r.youtubeId, channelId: r.channelId || '', title: r.title, artist: r.channel, album: '', source: 'youtube', art: `https://i.ytimg.com/vi/${r.youtubeId}/maxresdefault.jpg`, duration: r.duration || 0, bitrateKbps: 128, favorite: false, playCount: 0, createdAt: Date.now() };
  userTracks.push(track);
  // Start playback inside the tap's activation window; persist after.
  playList([track], 0, true);
  store.putTrack(track).then(() => { toast('YouTube song added'); renderAll(); }).catch(() => {});
}
function libraryTracks() {
  const all = allTracks();
  let list;
  if (libTab === 'radio') list = all.filter((t) => t.source === 'radio');
  else if (libTab === 'artists') list = all.filter((t) => t.source === 'local' || t.source === 'youtube' || t.source === 'demo');
  else list = all.filter((t) => t.source === 'local' || t.source === 'youtube');
  if (libPill === 'liked') list = all.filter((t) => t.favorite);
  else if (libPill === 'local' || libPill === 'downloaded') list = all.filter((t) => t.source === 'local');
  else if (libPill === 'recent') list = listTracksByName('recent');
  else if (libPill === 'top50') list = [...all].sort((a, b) => (b.playCount || 0) - (a.playCount || 0)).slice(0, 50);
  return list;
}
function renderLibrary() {
  const sorted = [...playlists].sort((a, b) => ($('playlistSort').value === 'name' ? a.name.localeCompare(b.name) : (b.createdAt || 0) - (a.createdAt || 0)));
  $('playlistList').innerHTML = sorted.length ? sorted.map((p) => {
    const first = p.trackIds.map((id) => trackById(id)).find(Boolean);
    return `<button class="song-card" data-playlist="${p.id}"><img src="${esc(first ? artFor(first) : coverArt({ title: p.name, artist: 'Playlist' }))}" ${first ? fbAttrs(first) : ''} alt="" loading="lazy"><strong>${esc(p.name)}</strong><small>${p.trackIds.length} songs</small></button>`;
  }).join('') : '<p class="empty-note">No playlists yet. Tap + to create your first one.</p>';
  document.querySelectorAll('#libTabs .chip').forEach((c) => c.classList.toggle('active', c.dataset.libtab === libTab));
  document.querySelectorAll('#libPills button').forEach((b) => b.classList.toggle('active', b.dataset.libpill === libPill));
  if (libTab === 'artists' && !libPill) {
    const byArtist = new Map();
    allTracks().forEach((t) => { const a = t.artist || 'Unknown'; if (!byArtist.has(a)) byArtist.set(a, []); byArtist.get(a).push(t); });
    $('libraryListTitle').textContent = 'Artists';
    $('libraryCount').textContent = `${byArtist.size} artists`;
    $('libraryList').innerHTML = [...byArtist.entries()].map(([artist, tracks]) => `<div class="track-row" data-artist="${esc(artist)}" role="button"><img src="${esc(artFor(tracks[0]))}" ${fbAttrs(tracks[0])} alt="" loading="lazy"><div class="track-meta"><strong>${esc(artist)}</strong><small>${tracks.length} songs</small></div><span class="section-arrow">${icon('chevron-right', { size: 18 })}</span></div>`).join('');
    $('libraryList')._tracks = [];
  } else {
    const list = libraryTracks();
    $('libraryListTitle').textContent = libPill ? { liked: 'Liked', local: 'Local', recent: 'Recent', top50: 'Top 50', downloaded: 'Downloaded' }[libPill] : (libTab === 'radio' ? 'Radio stations' : 'All songs');
    $('libraryCount').textContent = `${list.length} songs`;
    $('libraryList').innerHTML = list.length ? list.map((t, i) => trackRow(t, 'library', i)).join('') : '<p class="empty-note">Nothing here yet.</p>';
    $('libraryList')._tracks = list;
  }
  renderDuplicates();
}
function renderDuplicates() {
  const mine = allTracks().filter((t) => t.source === 'local' || t.source === 'youtube');
  const groups = findDuplicates(mine);
  const plan = duplicateCleanupPlan(mine);
  $('dupSummary').textContent = groups.length
    ? `Found ${plan.removeIds.length} duplicate cop${plan.removeIds.length === 1 ? 'y' : 'ies'} in ${groups.length} song${groups.length === 1 ? '' : 's'}. Cleanup keeps the first copy.`
    : 'No duplicates found. Your library is clean.';
  $('dupList').innerHTML = groups.map((g) => `<p>• <strong>${esc(g.items[0].title)}</strong> — ${esc(g.items[0].artist)} ×${g.items.length}</p>`).join('');
  $('dupCleanBtn').hidden = !groups.length;
  $('dupCleanBtn')._removeIds = plan.removeIds;
}
function renderPlaylistDetail() {
  const pl = playlists.find((p) => p.id === openPlaylistId);
  if (!pl) { go('library'); return; }
  $('playlistTitle').textContent = pl.name;
  const tracks = pl.trackIds.map((id) => trackById(id)).filter(Boolean);
  $('playlistTracks').innerHTML = tracks.length ? tracks.map((t, i) => `<div class="track-row" data-play="${t.id}" data-list="playlist" data-index="${i}"><img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" loading="lazy"><div class="track-meta"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></div><button class="mini-icon" data-pl-remove="${t.id}" aria-label="Remove">${icon('x', { size: 18 })}</button></div>`).join('') : '<p class="empty-note">This playlist is empty. Use ⋮ on any song to add it.</p>';
  $('playlistTracks')._tracks = tracks;
}
function rangeEvents() {
  if (!statsRangeDays) return events;
  const cutoff = Date.now() - statsRangeDays * 86400000;
  return events.filter((e) => (e.ts || 0) >= cutoff);
}
function renderStats() {
  const s = summarize(events);
  $('statToday').textContent = s.minutesToday;
  $('statWeek').textContent = s.minutesWeek;
  $('statMonth').textContent = s.minutesMonth;
  $('statStreak').textContent = s.streak;
  const du = dataUsage(events);
  $('dataToday').textContent = `${du.todayMB} MB`;
  $('dataMonth').textContent = `${du.monthMB} MB`;
  const limit = settings.dataLimitMB || 500;
  const pct = limit > 0 ? Math.min(100, (du.monthMB / limit) * 100) : 0;
  $('dataProgress').style.transform = `scaleX(${Math.min(1, pct / 100)})`;
  $('dataProgress').classList.toggle('over', du.monthMB >= limit);
  $('dataWarning').textContent = du.monthMB >= limit
    ? `You crossed your ${limit} MB monthly limit (estimate). Local files use no data.`
    : `${Math.max(0, Math.round(limit - du.monthMB))} MB left of your ${limit} MB limit (estimate).`;
  const evs = rangeEvents();
  const songMap = new Map(); const artistMap = new Map();
  evs.forEach((e) => {
    const sk = e.trackId || e.title;
    const cur = songMap.get(sk) || { title: e.title, artist: e.artist, seconds: 0, plays: 0, trackId: e.trackId };
    cur.seconds += e.seconds || 0; cur.plays += 1; songMap.set(sk, cur);
    const ac = artistMap.get(e.artist) || { artist: e.artist, seconds: 0, plays: 0 };
    ac.seconds += e.seconds || 0; ac.plays += 1; artistMap.set(e.artist, ac);
  });
  const topSongs = [...songMap.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 9);
  const topArtists = [...artistMap.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 9);
  $('topSongsTitle').textContent = `${songMap.size} Songs`;
  $('topArtistsTitle').textContent = `${artistMap.size} Artists`;
  $('topSongs').innerHTML = topSongs.length ? topSongs.map((x, i) => {
    const t = trackById(x.trackId) || { title: x.title, artist: x.artist };
    return `<button class="rank-card" data-play="${esc(x.trackId || '')}" data-list="recent" data-index="0"><img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" loading="lazy"><strong>${i + 1}. ${esc(x.title)}</strong><small>${x.plays} plays · ${Math.round(x.seconds / 60)} min</small></button>`;
  }).join('') : '<p class="empty-note">Play some music and your top songs will appear here.</p>';
  $('topArtists').innerHTML = topArtists.length ? topArtists.map((x, i) => {
    const t = allTracks().find((y) => y.artist === x.artist) || { title: x.artist, artist: x.artist };
    return `<button class="rank-card" data-artist="${esc(x.artist)}"><img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" loading="lazy"><strong>${i + 1}. ${esc(x.artist)}</strong><small>${x.plays} plays · ${Math.round(x.seconds / 60)} min</small></button>`;
  }).join('') : '<p class="empty-note">No listening yet.</p>';
}
function historyTracks() {
  const today = dayKey();
  const seen = new Set(); const out = [];
  [...events].reverse().forEach((e) => {
    if (e.day !== today || seen.has(e.trackId)) return;
    seen.add(e.trackId);
    const t = trackById(e.trackId);
    if (t) out.push(t);
  });
  if (!out.length) return listTracksByName('recent');
  return out;
}
function renderHistory() {
  const list = historyTracks();
  $('historyList').innerHTML = list.length ? list.map((t, i) => trackRow(t, 'history', i, { badge: false })).join('') : '<p class="empty-note">Nothing played today yet.</p>';
  $('historyList')._tracks = list;
}
function renderQueue() {
  const el = $('queueList');
  if (!player.queue.length) { el.innerHTML = '<p class="muted">Queue is empty.</p>'; return; }
  el.innerHTML = player.queue.map((t, i) => `<div class="track-row ${i === player.index ? 'playing' : ''}">
    <img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" loading="lazy"><div class="track-meta" data-queue-jump="${i}" role="button"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></div>
    <button class="mini-icon" data-queue-up="${i}" aria-label="Move up">${icon('chevron-up', { size: 18 })}</button>
    <button class="mini-icon" data-queue-down="${i}" aria-label="Move down">${icon('chevron-down', { size: 18 })}</button>
    ${i !== player.index ? `<button class="mini-icon" data-queue-remove="${i}" aria-label="Remove">${icon('x', { size: 18 })}</button>` : ''}
  </div>`).join('');
}
function renderAll() { renderHome(); renderSearch(); renderLibrary(); renderStats(); renderQueue(); renderRadioView(); }

// ---------- Playback UI ----------
async function resolveTrack(t) {
  if (t.source === 'local' && !objectUrls.has(t.id)) {
    const blob = await store.getBlob(t.id);
    if (blob) objectUrls.set(t.id, URL.createObjectURL(blob));
  }
  return { ...t, objectUrl: objectUrls.get(t.id) || '' };
}
async function playList(tracks, index, openPlayerAfter = false) {
  const resolved = [];
  for (const t of tracks) resolved.push(await resolveTrack(t));
  const start = resolved[index];
  if (start && start.source === 'local' && !start.objectUrl) { toast('This song needs its file again. Add the file from Search.'); return; }
  player.setQueue(resolved, index, true);
  if (openPlayerAfter) openPlayer();
}
function tintFromArt(track) {
  const set = (css) => document.documentElement.style.setProperty('--player-tint', css);
  if (!track.art) {
    const seed = `${track.title}|${track.artist}`;
    let h = 0; for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    set(`hsl(${h % 360},48%,15%)`);
    return;
  }
  const img = new Image(); img.crossOrigin = 'anonymous';
  img.onerror = () => { // e.g. YouTube maxresdefault missing — sample hq instead
    if (track.youtubeId && !img.dataset.tried) { img.dataset.tried = '1'; img.src = `https://i.ytimg.com/vi/${track.youtubeId}/hqdefault.jpg`; }
  };
  img.onload = () => {
    try {
      const c = document.createElement('canvas'); c.width = 16; c.height = 16;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 16, 16);
      const d = ctx.getImageData(0, 0, 16, 16).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 16) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
      r = Math.round((r / n) * 0.32); g = Math.round((g / n) * 0.32); b = Math.round((b / n) * 0.32);
      set(`rgb(${r},${g},${b})`);
    } catch {}
  };
  img.src = track.art;
}
function onTrackChanged(track) {
  $('miniPlayer').hidden = false;
  $('miniTitle').textContent = track.title;
  $('miniArtist').textContent = track.artist;
  $('playerTitle').textContent = track.title;
  $('playerArtist').textContent = track.artist;
  $('carTitle').textContent = track.title;
  $('carArtist').textContent = track.artist;
  $('lyricsMiniTitle').textContent = track.title;
  $('lyricsMiniArtist').textContent = track.artist;
  $('queueHeadTitle').textContent = track.title;
  $('queueHeadArtist').textContent = track.artist;
  $('ambientTitle').textContent = track.title;
  $('ambientArtist').textContent = track.artist;
  $('playerSource').textContent = { local: 'My file', demo: 'Demo track', radio: 'Live radio', youtube: 'YouTube' }[track.source] || 'Now playing';
  const art = artFor(track);
  const setArt = (el) => {
    el.dataset.fb = '1'; el.dataset.fbTitle = track.title; el.dataset.fbArtist = track.artist;
    if (track.youtubeId) el.dataset.yt = track.youtubeId; else delete el.dataset.yt;
    delete el.dataset.ytTried;
    el.classList.remove('loaded');
    el.src = art;
  };
  setArt($('miniArt')); setArt($('lyricsMiniArt')); setArt($('queueHeadArt')); setArt($('ambientArt'));
  const pa = $('playerArt');
  setArt(pa);
  pa.style.display = '';
  $('playerArtFallback').style.display = 'none';
  pa.style.animation = 'none'; void pa.offsetWidth; pa.style.animation = '';
  tintFromArt(track);
  syncLikeButtons(track);
  const yt = $('ytWrap');
  yt.hidden = track.source !== 'youtube';
  adPlaying = false;
  adSkipReturn = false;
  lastYtPos = 0;
  $('ytBgNote').hidden = track.source !== 'youtube';
  syncAdSkipButtons();
  syncWakeLock();
  pa.classList.toggle('yt', track.source === 'youtube');
  $('segVideo').disabled = track.source !== 'youtube';
  // Audio-first: every new track starts on the Song view; the video
  // appears only when the user taps the Video tab.
  if (playerSeg === 'video') setPlayerSeg('song');
  yt.classList.toggle('expanded', !$('playerView').hidden && playerSeg === 'video');
  $('downloadBtn').style.display = (track.source === 'local' || track.source === 'demo') ? '' : 'none';
  meta.recent = [track.id, ...meta.recent.filter((id) => id !== track.id)].slice(0, 30);
  meta.counts[track.id] = (meta.counts[track.id] || 0) + 1;
  persistMeta();
  lyricsState = { lines: [], synced: false, loadedFor: null, roman: settings.romanDefault };
  selectedLyricLine = -1;
  $('lyricMeaningPanel').hidden = true;
  lyricsFollowing = true;
  $('romanToggle').checked = settings.romanDefault;
  $('lyricsStatus').textContent = 'Tap Lyrics to load.';
  $('lyricsLines').innerHTML = '';
  $('ambientLine').textContent = 'Now playing';
  renderHome(); renderQueue(); renderQueueSheet();
}
function syncLikeButtons(track) {
  const t = track || player.currentTrack;
  if (!t) return;
  const fav = isFav(t);
  $('likeBtn').innerHTML = icon('heart', { size: 19, filled: fav });
  $('likeBtn').classList.toggle('liked', fav);
  $('queueLikeBtn').innerHTML = icon('heart', { size: 19, filled: fav });
  $('queueLikeBtn').classList.toggle('liked', fav);
  $('carLike').innerHTML = `${icon('heart', { size: 19, filled: fav })} ${fav ? 'Liked' : 'Like'}`;
  $('carLike').classList.toggle('liked', fav);
}
function syncPlayButtons(p) {
  intentPlaying = p;
  document.body.classList.toggle('is-playing', p);
  if (player.currentTrack) $('miniPlayer').hidden = false;
  $('miniThumb').classList.toggle('spinning', p);
  syncWakeLock();
  renderQueueSheet();
}
let seeking = false;
let adPlaying = false;
let adSkipReturn = false;
function syncAdSkipButtons() {
  const show = adPlaying && !!(player.currentTrack && player.currentTrack.youtubeId);
  $('adSkipBtn').hidden = !show;
  $('miniAdSkip').hidden = !show;
}
function showAdForSkip() {
  adSkipReturn = true;
  openPlayer();
  setPlayerSeg('video');
}
function onTime(t, d) {
  if (player.currentTrack && player.currentTrack.source === 'youtube' && !adPlaying && t > 0) lastYtPos = t;
  const finite = Number.isFinite(d) && d > 0;
  if (!seeking) $('seekBar').value = finite ? Math.round((t / d) * 1000) : 0;
  $('seekBar').disabled = !finite || adPlaying;
  $('timeNow').textContent = adPlaying ? 'Ad' : formatTime(t);
  $('timeTotal').textContent = adPlaying ? 'AD' : (finite ? formatTime(d) : 'LIVE');
  $('miniProgressBar').style.transform = `scaleX(${finite ? Math.min(1, t / d) : 1})`;
  updateLyricsHighlight(t);
  if (sleepEndOfSong && finite && d - t < 0.5) {
    sleepEndOfSong = false;
    player.pause();
    toast('Sleep timer ended. Good night');
  }
}
function recordListen(track, sec) {
  const day = dayKey();
  const found = events.find((e) => e.day === day && e.trackId === track.id);
  if (found) found.seconds += sec;
  else events.push({ trackId: track.id, title: track.title, artist: track.artist, seconds: sec, day, ts: Date.now(), source: track.source, bitrateKbps: track.bitrateKbps || 128 });
  persistEvents();
  if (currentView === 'stats') renderStats();
}
// ---------- Player open/segments ----------
function openPlayer() {
  if (!player.currentTrack) return;
  const apply = () => {
    $('playerView').hidden = false;
    $('ytWrap').classList.toggle('expanded', player.currentTrack.source === 'youtube' && playerSeg === 'video');
  };
  // Shared-element morph: mini thumb grows into the player artwork.
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const mini = $('miniArt'); const big = $('playerArt');
    mini.style.viewTransitionName = 'now-art';
    const vt = document.startViewTransition(() => {
      mini.style.viewTransitionName = '';
      big.style.viewTransitionName = 'now-art';
      $('playerView').style.animation = 'none';
      big.style.animation = 'none';
      apply();
    });
    vt.finished.finally(() => { big.style.viewTransitionName = ''; $('playerView').style.animation = ''; big.style.animation = ''; });
  } else apply();
}
function closePlayer() {
  const apply = () => {
    $('playerView').hidden = true;
    $('ytWrap').classList.remove('expanded');
  };
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const mini = $('miniArt'); const big = $('playerArt');
    big.style.viewTransitionName = 'now-art';
    const vt = document.startViewTransition(() => {
      big.style.viewTransitionName = '';
      mini.style.viewTransitionName = 'now-art';
      apply();
    });
    vt.finished.finally(() => { mini.style.viewTransitionName = ''; });
  } else apply();
}
function setPlayerSeg(seg) {
  playerSeg = seg;
  document.querySelectorAll('#playerSegments button').forEach((b) => b.classList.toggle('active', b.dataset.seg === seg));
  $('songPane').hidden = seg !== 'song';
  $('lyricsPane').hidden = seg !== 'lyrics';
  $('videoPane').hidden = seg !== 'video';
  $('lyricsBtn').classList.toggle('active', seg === 'lyrics');
  $('ytWrap').classList.toggle('expanded', seg === 'video' && player.currentTrack?.source === 'youtube');
  if (seg === 'lyrics') loadLyrics();
}

// ---------- Sheets ----------
function openSheet(id) {
  closeSheets();
  $('sheetBackdrop').hidden = false;
  $(id).hidden = false;
  if (id === 'queueSheet') renderQueueSheet();
  if (id === 'eqSheet') buildEqSheet();
}
function closeSheets() {
  $('sheetBackdrop').hidden = true;
  ['queueSheet', 'sleepSheet', 'optionsSheet', 'eqSheet', 'detailsSheet'].forEach((id) => { $(id).hidden = true; });
}
function renderQueueSheet() {
  const list = $('queueSheetList');
  if (!list) return;
  const totalSec = player.queue.reduce((s, t) => s + (t.duration || 0), 0);
  $('queueCount').textContent = player.queue.length ? `${player.queue.length} songs${totalSec ? ` · ${formatTime(totalSec)}` : ''}` : '';
  $('queueShufflePill').classList.toggle('active', player.shuffle);
  $('queueRepeatPill').classList.toggle('active', player.repeat !== 'off');
  $('queueRepeatPill').innerHTML = `${icon(player.repeat === 'one' ? 'repeat-1' : 'repeat', { size: 16 })} ${player.repeat === 'one' ? 'Repeat one' : 'Repeat'}`;
  list.innerHTML = player.queue.length ? player.queue.map((t, i) => `
    <div class="track-row queue-row ${i === player.index ? 'current playing' : ''}" data-queue-row="${i}">
      <span class="thumb-wrap"><img src="${esc(artFor(t))}" ${fbAttrs(t)} alt="" loading="lazy">${i === player.index ? `<span class="thumb-play">${icon(player.playing ? 'pause' : 'play', { size: 18 })}</span>` : ''}</span>
      <div class="track-meta"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}${t.duration ? ` · ${formatTime(t.duration)}` : ''}</small></div>
      <button class="mini-icon" data-menu="${esc(t.id)}" aria-label="More">${icon('more-v', { size: 19 })}</button>
      <span class="drag-handle" data-drag="${i}" aria-label="Drag to reorder">${icon('grip', { size: 18 })}</span>
    </div>`).join('') : '<p class="empty-note">Queue is empty.</p>';
  list.querySelectorAll('[data-queue-row]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-menu]') || e.target.closest('[data-drag]')) return;
      player.unlock();
      player.index = Number(row.dataset.queueRow);
      player.loadCurrent(true);
    });
  });
  list.querySelectorAll('[data-drag]').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const row = handle.closest('[data-queue-row]');
      const from = Number(handle.dataset.drag);
      row.classList.add('dragging');
      const startY = e.clientY;
      const rowH = row.offsetHeight || 64;
      const move = (ev) => {
        const delta = Math.round((ev.clientY - startY) / rowH);
        row.style.transform = `translateY(${ev.clientY - startY}px)`;
        row.dataset.dropDelta = delta;
      };
      const up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        const delta = Number(row.dataset.dropDelta || 0);
        row.classList.remove('dragging');
        row.style.transform = '';
        if (delta !== 0) player.moveQueue(from, Math.max(0, Math.min(player.queue.length - 1, from + delta)));
        renderQueueSheet();
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
  });
}
function startRadioFrom(track) {
  const all = allTracks();
  const similar = all.filter((t) => t.id !== track.id && (t.source === track.source || t.artist === track.artist || t.favorite));
  const rest = all.filter((t) => t.id !== track.id && !similar.includes(t));
  const shuffled = [...similar, ...rest].sort(() => Math.random() - 0.5);
  player.setShuffle(true);
  playList([track, ...shuffled.slice(0, 19)], 0, true);
  toast('Radio mode: similar songs will keep playing');
}

// ---------- Options sheet ----------
function openOptions(track) {
  if (!track) return;
  optionsTrack = trackById(track.id) || track;
  const t = optionsTrack;
  const downloadable = t.source === 'local' || t.source === 'demo';
  $('optionsList').innerHTML = `
    <button data-opt="artist"><span class="opt-ic">${icon('user', { size: 20 })}</span><div><strong>View artist</strong><small>${esc(t.artist)}</small></div></button>
    <button data-opt="library"><span class="opt-ic">${icon('library', { size: 20 })}</span><div><strong>Add to library</strong><small>${t.source === 'local' || t.source === 'youtube' ? 'Already in your library' : 'Save to your favorites'}</small></div></button>
    <button data-opt="lyrics"><span class="opt-ic">${icon('music', { size: 20 })}</span><div><strong>Show Lyrics</strong></div></button>
    <button data-opt="ambient"><span class="opt-ic">${icon('maximize', { size: 20 })}</span><div><strong>Ambient Mode</strong><small>Full-screen artwork & lyrics</small></div></button>
    <button data-opt="clearqueue"><span class="opt-ic">${icon('list-music', { size: 20 })}</span><div><strong>Clear queue</strong></div></button>
    ${downloadable ? `<button data-opt="download"><span class="opt-ic">${icon('download', { size: 20 })}</span><div><strong>Download</strong></div></button>` : ''}
    <button data-opt="details"><span class="opt-ic">${icon('info', { size: 20 })}</span><div><strong>Details</strong><small>View the song's information</small></div></button>
    <button data-opt="eq"><span class="opt-ic">${icon('sliders', { size: 20 })}</span><div><strong>Equalizer</strong><small>Adjust the audio equalizer</small></div></button>
    <button data-opt="advanced"><span class="opt-ic">${icon('gauge', { size: 20 })}</span><div><strong>Advanced</strong><small>Change the song's tempo and pitch</small></div></button>`;
  $('optionsList').querySelectorAll('[data-opt]').forEach((b) => b.onclick = () => handleOption(b.dataset.opt));
  openSheet('optionsSheet');
}
async function handleOption(opt) {
  const t = optionsTrack;
  if (!t) return;
  if (opt === 'artist') {
    closeSheets(); closePlayer();
    if (t.channelId) openArtist(t.channelId, t.artist);
    else { $('searchInput').value = t.artist; searchFilter = 'all'; go('search'); renderSearch(); }
  }
  if (opt === 'library') {
    if (t.source === 'local' || t.source === 'youtube') toast('Already in your library');
    else if (!isFav(t)) { await toggleFavorite(t.id); toast('Added to your favorites'); }
    else toast('Already in your favorites');
    closeSheets();
  }
  if (opt === 'lyrics') { closeSheets(); if (player.currentTrack?.id !== t.id) await playList([t], 0, true); else openPlayer(); setPlayerSeg('lyrics'); }
  if (opt === 'ambient') { closeSheets(); if (player.currentTrack?.id !== t.id) await playList([t], 0); $('ambientView').hidden = false; }
  if (opt === 'clearqueue') {
    if (player.currentTrack) { const cur = player.queue[player.index]; player.queue = cur ? [cur] : []; player.index = 0; player.emitQueue(); }
    toast('Queue cleared'); closeSheets();
  }
  if (opt === 'download') { downloadTrack(t); closeSheets(); }
  if (opt === 'details') { openDetails(t); }
  if (opt === 'eq') { openSheet('eqSheet'); }
  if (opt === 'advanced') { openAdvanced(t); }
}
function downloadTrack(t) {
  const a = document.createElement('a');
  if (t.source === 'local') {
    const url = objectUrls.get(t.id);
    if (!url) { toast('This song needs its file again.'); return; }
    a.href = url; a.download = `${t.title}.mp3`;
  } else if (t.source === 'demo') {
    a.href = t.url; a.download = `${t.title}.mp3`; a.target = '_blank'; a.rel = 'noopener';
  } else return;
  document.body.appendChild(a); a.click(); a.remove();
  toast('Download started');
}
function openDetails(t) {
  const sourceLabel = { local: 'My file (on this device)', demo: 'Free demo library', radio: 'Live radio stream', youtube: 'YouTube embed' }[t.source] || t.source;
  $('detailsBody').innerHTML = `
    <div><span>Title</span><strong>${esc(t.title)}</strong></div>
    <div><span>Artist</span><strong>${esc(t.artist)}</strong></div>
    <div><span>Source</span><strong>${esc(sourceLabel)}</strong></div>
    <div><span>Duration</span><strong>${t.duration ? formatTime(t.duration) : (t.source === 'radio' ? 'Live stream' : '—')}</strong></div>
    <div><span>Format</span><strong>${t.source === 'local' ? 'Audio file' : t.source === 'demo' ? 'MP3 stream' : t.source === 'radio' ? 'MP3 stream' : 'YouTube video'}</strong></div>
    <div><span>Plays</span><strong>${t.playCount || meta.counts[t.id] || 0}</strong></div>
    <div><span>Favorite</span><strong>${isFav(t) ? 'Yes' : 'No'}</strong></div>`;
  openSheet('detailsSheet');
}
function openAdvanced(t) {
  const speed = settings.speed || 1;
  openModal(`<h2>Advanced</h2>
    <label class="setting-row"><span>Tempo <strong id="advTempoVal">${speed}×</strong></span><input type="range" id="advTempo" min="0.5" max="1.5" step="0.05" value="${speed}"></label>
    <label class="setting-row"><span>Preserve pitch</span><input type="checkbox" id="advPitch" checked></label>
    <div class="row" style="margin-top:12px"><button class="btn primary" id="advDone">Done</button></div>`);
  $('advTempo').addEventListener('input', async (e) => {
    const v = Number(e.target.value);
    $('advTempoVal').textContent = `${v.toFixed(2)}×`;
    settings.speed = v; player.setSpeed(v); $('speedBtn').textContent = `${v}×`;
    await saveSettings(settings);
  });
  $('advPitch').addEventListener('change', (e) => {
    [...player.els, player.remoteEl, player.radioEl].forEach((el) => { try { el.preservesPitch = e.target.checked; } catch {} });
  });
  $('advDone').onclick = closeModal;
}

// ---------- EQ sheet ----------
function buildEqSheet() {
  $('eqEnabled').checked = eqEnabled;
  $('eqProfileLabel').textContent = `Profile: ${settings.eqPreset || 'Flat'}`;
  $('eqSheetPresets').innerHTML = Object.keys(EQ_PRESETS).map((n) => `<button class="chip ${settings.eqPreset === n ? 'active' : ''}" data-eqsheet-preset="${n}">${n}</button>`).join('');
  const labels = ['60Hz', '230Hz', '910Hz', '3.6k', '14k'];
  $('eqSheetSliders').innerHTML = labels.map((l, i) => `<div class="eq-row"><span>${l}</span><input type="range" min="-12" max="12" step="1" value="${(settings.eqBands || [])[i] || 0}" data-eqsheet-band="${i}"><strong>${(settings.eqBands || [])[i] || 0}dB</strong></div>`).join('');
  const cur = player.currentTrack;
  $('eqNote').textContent = cur && cur.source !== 'local'
    ? 'Note: EQ applies to local files. This track (remote demo / radio / YouTube) uses its own audio.'
    : 'EQ applies to local files. Remote demos, radio and YouTube use their own audio.';
}
async function applyEqFromSheet() {
  player.setEq(eqEnabled ? settings.eqBands : [0, 0, 0, 0, 0]);
  buildSettingsUI(); buildEqSheet();
  await saveSettings(settings);
}

// ---------- Favorites / playlists ----------
async function toggleFavorite(id) {
  const ut = userTracks.find((t) => t.id === id);
  if (ut) { ut.favorite = !ut.favorite; await store.putTrack(ut); }
  else { meta.fav[id] = !meta.fav[id]; if (!meta.fav[id]) delete meta.fav[id]; await persistMeta(); }
  const btn = $('likeBtn'); btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop');
  syncLikeButtons(); renderAll();
}
async function createPlaylist(name) {
  const pl = { id: makeId('pl'), name: name || 'My Playlist', trackIds: [], createdAt: Date.now() };
  playlists.push(pl); await store.putPlaylist(pl);
  return pl;
}
async function addToPlaylist(trackId, playlistId) {
  const pl = playlists.find((p) => p.id === playlistId);
  if (!pl) return;
  if (!pl.trackIds.includes(trackId)) pl.trackIds.push(trackId);
  await store.putPlaylist(pl);
  toast(`Added to ${pl.name}`);
  renderLibrary();
}
function playlistPicker(track) {
  openModal(`<h2>Add to playlist</h2><div class="quiz-options">${playlists.map((p) => `<button data-pl="${p.id}">${esc(p.name)} (${p.trackIds.length})</button>`).join('')}<button data-pl="__new">${icon('plus', { size: 16 })} New playlist…</button></div><button class="btn" id="modalCancel">Cancel</button>`);
  $('modalCancel').onclick = closeModal;
  $('modalCard').querySelectorAll('[data-pl]').forEach((pb) => pb.onclick = async () => {
    if (pb.dataset.pl === '__new') { nameModal('New playlist', 'My Playlist', async (name) => { const pl = await createPlaylist(name); await addToPlaylist(track.id, pl.id); }); }
    else { await addToPlaylist(track.id, pb.dataset.pl); closeModal(); }
  });
}

// ---------- Modal / toast ----------
function toast(msg, ms = 3200) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(el._t); el._t = setTimeout(() => { el.hidden = true; }, ms);
}
function openModal(html) { $('modalCard').innerHTML = html; $('modal').hidden = false; }
function closeModal() { $('modal').hidden = true; }
function nameModal(title, initial, onSave) {
  openModal(`<h2>${esc(title)}</h2><input id="modalName" class="text-input" value="${esc(initial)}" style="width:100%"><div class="row" style="margin-top:14px"><button class="btn primary" id="modalSave">Save</button><button class="btn" id="modalCancel">Cancel</button></div>`);
  $('modalCancel').onclick = closeModal;
  $('modalSave').onclick = async () => { await onSave($('modalName').value.trim()); closeModal(); };
  $('modalName').focus();
}
function trackMenu(track) { openOptions(track); }

// ---------- Add music ----------
let tagReaderPromise = null;
function loadTagReader() {
  if (window.jsmediatags) return Promise.resolve(window.jsmediatags);
  if (tagReaderPromise) return tagReaderPromise;
  tagReaderPromise = new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/jsmediatags@3.9.5/dist/jsmediatags.min.js';
    s.onload = () => resolve(window.jsmediatags || null);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return tagReaderPromise;
}
async function probeDuration(url) {
  return new Promise((resolve) => {
    const a = new Audio(); a.preload = 'metadata';
    a.onloadedmetadata = () => resolve(Number.isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => resolve(0);
    a.src = url;
  });
}
async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('audio/') || /\.(mp3|m4a|ogg|wav|flac|aac|opus)$/i.test(f.name));
  if (!files.length) { toast('No audio files found'); return; }
  toast(`Adding ${files.length} file${files.length === 1 ? '' : 's'}…`);
  const tagReader = await loadTagReader();
  for (const file of files) {
    const id = makeId('local');
    const objectUrl = URL.createObjectURL(file);
    objectUrls.set(id, objectUrl);
    let metaFromName = parseFilenameMeta(file.name);
    let art = '';
    if (tagReader) {
      try {
        const tags = await new Promise((resolve, reject) => tagReader.read(file, { onSuccess: resolve, onError: reject }));
        const t = tags.tags || {};
        if (t.title) metaFromName.title = t.title;
        if (t.artist) metaFromName.artist = t.artist;
        if (t.picture) {
          const bytes = new Uint8Array(t.picture.data);
          const blob = new Blob([bytes], { type: t.picture.format || 'image/jpeg' });
          art = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => res(''); r.readAsDataURL(blob); });
        }
      } catch {}
    }
    const duration = await probeDuration(objectUrl);
    const track = { id, title: metaFromName.title, artist: metaFromName.artist, album: '', source: 'local', duration, art, bitrateKbps: 0, favorite: false, playCount: 0, createdAt: Date.now() };
    await store.putBlob(id, file);
    await store.putTrack(track);
    userTracks.push(track);
  }
  toast('Music added to your library');
  renderAll();
}
async function addYouTube() {
  const id = parseYouTubeId($('ytInput').value);
  if (!id) { toast('Paste a valid YouTube link or video ID'); return; }
  if (userTracks.some((t) => t.youtubeId === id)) { toast('This video is already in your library'); return; }
  let title = 'YouTube Video';
  try {
    const res = await fetch(`https://noembed.com/embed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`);
    if (res.ok) { const d = await res.json(); if (d.title) title = d.title; }
  } catch {}
  const track = { id: makeId('yt'), youtubeId: id, title, artist: 'YouTube', album: '', source: 'youtube', art: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, bitrateKbps: 128, favorite: false, playCount: 0, createdAt: Date.now() };
  userTracks.push(track);
  await store.putTrack(track);
  $('ytInput').value = '';
  toast('YouTube song added');
  renderAll();
  player.unlock();
  playList([track], 0, true);
}

// ---------- Lyrics ----------
async function loadLyrics() {
  const track = player.currentTrack;
  if (!track) return;
  if (lyricsState.loadedFor === track.id && lyricsState.lines.length) { renderLyrics(); return; }
  $('lyricsStatus').textContent = 'Loading lyrics…';
  const cached = await store.kvGet(`lyrics_${track.id}`, null);
  if (cached && cached.lines) {
    lyricsState = { ...lyricsState, lines: cached.lines, synced: cached.synced, loadedFor: track.id };
    $('lyricsStatus').textContent = cached.source || 'Saved lyrics';
    renderLyrics(); return;
  }
  try {
    const result = await fetchLyrics(track);
    lyricsState = { ...lyricsState, lines: result.lines, synced: result.synced, loadedFor: track.id };
    await store.kvSet(`lyrics_${track.id}`, result);
    $('lyricsStatus').textContent = result.synced ? 'Synced lyrics · LRCLIB' : 'Plain lyrics · LRCLIB';
  } catch {
    lyricsState = { ...lyricsState, lines: [], synced: false, loadedFor: track.id };
    $('lyricsStatus').textContent = 'No lyrics found. Tap Paste to add your own.';
  }
  renderLyrics();
}
function renderLyrics() {
  const lines = displayLines(lyricsState.lines, lyricsState.roman);
  $('lyricsLines').innerHTML = lines.length ? lines.map((l, i) => `<p data-line="${i}">${esc(l.text) || '—'}</p>`).join('') : '<p class="muted">No lyrics yet.</p>';
  $('lyricsLines').querySelectorAll('[data-line]').forEach((node) => {
    node.addEventListener('click', () => {
      selectedLyricLine = Number(node.dataset.line);
      $('lyricsLines').querySelectorAll('[data-line]').forEach((n) => n.classList.toggle('selected', n === node));
      const line = lyricsState.lines[selectedLyricLine];
      if (line && Number.isFinite(line.time)) { player.unlock(); player.seek(line.time); lyricsFollowing = true; $('resyncBtn').hidden = true; }
    });
  });
  updateLyricsHighlight(player.getTime(), true);
}
function updateLyricsHighlight(t, force = false) {
  if (!lyricsState.lines.length) return;
  if (lyricsState.synced) {
    const idx = activeLineIndex(lyricsState.lines, t);
    const nodes = $('lyricsLines').children;
    for (let i = 0; i < nodes.length; i++) nodes[i].classList.toggle('active', i === idx);
    if (idx >= 0 && nodes[idx]) {
      $('ambientLine').textContent = displayLines(lyricsState.lines, lyricsState.roman)[idx]?.text || 'Now playing';
      if ((force || lyricsFollowing) && updateLyricsHighlight._last !== idx) {
        updateLyricsHighlight._progScroll = true;
        nodes[idx].scrollIntoView({ block: 'center', behavior: 'smooth' });
        setTimeout(() => { updateLyricsHighlight._progScroll = false; }, 600);
        updateLyricsHighlight._last = idx;
      }
    }
  }
}
async function shareBlob(blob, filename, title) {
  if (!blob) { toast('Could not make the image'); return; }
  const file = new File([blob], filename, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return; } catch {}
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Image downloaded');
}
async function shareLyricsCard() {
  const track = player.currentTrack;
  if (!track) return;
  const idx = activeLineIndex(lyricsState.lines, player.getTime());
  const line = idx >= 0 ? displayLines(lyricsState.lines, lyricsState.roman)[idx].text : (lyricsState.lines[0]?.text || track.title);
  const blob = await makeLyricsCard({ line, title: track.title, artist: track.artist, artUrl: track.art, accent: settings.accent });
  await shareBlob(blob, 'keio-lyrics-card.png', 'Keio Music lyrics');
}
async function shareTrack(t) {
  const text = `${t.title} — ${t.artist} · on Keio Music`;
  const url = t.source === 'youtube' ? `https://www.youtube.com/watch?v=${t.youtubeId}` : location.href;
  if (navigator.share) { try { await navigator.share({ title: t.title, text, url }); return; } catch {} }
  try { await navigator.clipboard.writeText(`${text}\n${url}`); toast('Copied to clipboard'); }
  catch { toast('Sharing is not available here'); }
}

// ---------- Wrapped ----------
function drawWrapped() {
  const s = summarize(events);
  const c = $('wrappedCanvas'); const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 1080, 1080);
  grad.addColorStop(0, '#17171d'); grad.addColorStop(1, '#23232e');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 1080, 1080);
  ctx.fillStyle = settings.accent; ctx.fillRect(0, 0, 1080, 16);
  ctx.textAlign = 'center'; ctx.fillStyle = '#fff';
  ctx.font = '900 84px system-ui'; ctx.fillText('KEIO WRAPPED', 540, 170);
  ctx.font = '700 52px system-ui'; ctx.fillStyle = settings.accent;
  ctx.fillText(`${s.minutesMonth} minutes this month`, 540, 290);
  ctx.fillStyle = '#fff'; ctx.font = '600 44px system-ui';
  ctx.fillText(`${s.streak} day streak`, 540, 380);
  ctx.font = '700 46px system-ui';
  ctx.fillText('Top song', 540, 520);
  ctx.font = '600 42px system-ui'; ctx.fillStyle = '#d9d9e2';
  ctx.fillText((s.topSongs[0]?.title || '—').slice(0, 34), 540, 585, 920);
  ctx.fillStyle = '#fff'; ctx.font = '700 46px system-ui';
  ctx.fillText('Top artist', 540, 710);
  ctx.font = '600 42px system-ui'; ctx.fillStyle = '#d9d9e2';
  ctx.fillText((s.topArtists[0]?.artist || '—').slice(0, 34), 540, 775, 920);
  ctx.font = '700 34px system-ui'; ctx.fillStyle = settings.accent;
  ctx.fillText('KEIO MUSIC · YOUR MUSIC, ALL IN ONE PLACE.', 540, 980, 920);
  $('wrappedShareBtn').hidden = false;
}

// ---------- Quiz ----------
const quiz = { round: 0, score: 0, streak: 0, correctCount: 0, track: null, startAt: 0, timer: null, left: 15, answered: false, usedIds: [] };
function updateQuizBest() {
  const best = Number(localStorage.getItem('keio_quiz_best') || 0);
  $('quizBest').textContent = best ? `Best score: ${best}` : '';
}
function quizStart() {
  player.unlock();
  Object.assign(quiz, { round: 0, score: 0, streak: 0, correctCount: 0, usedIds: [] });
  $('quizHome').hidden = true; $('quizResult').hidden = true; $('quizPlay').hidden = false;
  quizNext();
}
async function quizNext() {
  quiz.round++;
  if (quiz.round > 10) { quizFinish(); return; }
  quiz.answered = false;
  const pool = playableTracks().filter((t) => t.source === 'local' || t.source === 'demo');
  quiz.track = pickQuizTrack(pool, Math.random, quiz.usedIds) || pickQuizTrack(pool);
  if (!quiz.track) { toast('Add music first, then play the quiz'); return; }
  quiz.usedIds.push(quiz.track.id);
  const resolved = await resolveTrack(quiz.track);
  quiz.track = resolved;
  const dur = resolved.duration || 120;
  quiz.startAt = Math.max(0, Math.floor(Math.random() * Math.max(1, Math.min(dur - 8, 90))));
  $('quizRound').textContent = quiz.round;
  $('quizScore').textContent = quiz.score;
  $('quizStreak').textContent = quiz.streak;
  $('quizHint').textContent = 'Listen… which song is this?';
  $('quizEmoji').innerHTML = icon('music', { size: 64 });
  const options = generateOptions(pool, resolved.id);
  $('quizOptions').innerHTML = options.map((o) => `<button data-quiz-opt="${o.id}" data-correct="${o.correct}">${esc(o.title)}</button>`).join('');
  $('quizOptions').querySelectorAll('button').forEach((b) => b.onclick = () => quizAnswer(b));
  player.playClip(resolved, quiz.startAt, 5);
  quiz.left = 15;
  clearInterval(quiz.timer);
  quiz.timer = setInterval(() => {
    quiz.left -= 0.1;
    $('quizTimerBar').style.transform = `scaleX(${Math.max(0, Math.min(1, quiz.left / 15))})`;
    if (quiz.left <= 0 && !quiz.answered) quizAnswer(null);
  }, 100);
}
function quizClipEnded() { if (!$('quizPlay').hidden && !quiz.answered) $('quizHint').textContent = 'Clip finished. Pick your answer!'; }
function quizAnswer(btn) {
  if (quiz.answered) return;
  quiz.answered = true;
  clearInterval(quiz.timer);
  player.pause();
  const correct = btn && btn.dataset.correct === 'true';
  const pts = scoreAnswer({ correct, secondsLeft: Math.max(0, quiz.left), roundSeconds: 15, streak: quiz.streak });
  if (correct) { quiz.score += pts; quiz.streak++; quiz.correctCount++; $('quizHint').textContent = `Correct! +${pts} points`; $('quizEmoji').innerHTML = icon('check', { size: 64 }); }
  else { quiz.streak = 0; $('quizHint').textContent = `It was “${quiz.track.title}”`; $('quizEmoji').innerHTML = icon('x', { size: 64 }); }
  $('quizOptions').querySelectorAll('button').forEach((b) => {
    if (b.dataset.correct === 'true') b.classList.add('correct');
    else if (btn && b === btn) b.classList.add('wrong');
    b.disabled = true;
  });
  $('quizScore').textContent = quiz.score;
  $('quizStreak').textContent = quiz.streak;
  setTimeout(quizNext, 1400);
}
function quizFinish() {
  clearInterval(quiz.timer);
  $('quizPlay').hidden = true; $('quizResult').hidden = false;
  $('quizGrade').textContent = quizGrade(quiz.score, 10);
  $('quizFinalScore').textContent = quiz.score;
  $('quizCorrect').textContent = quiz.correctCount;
  const best = Number(localStorage.getItem('keio_quiz_best') || 0);
  if (quiz.score > best) localStorage.setItem('keio_quiz_best', String(quiz.score));
  updateQuizBest();
}

// ---------- Settings UI ----------
function buildSettingsUI() {
  $('setAccent').value = settings.accent;
  $('setRomanDefault').checked = settings.romanDefault;
  $('setCrossfade').value = settings.crossfadeSeconds;
  $('crossfadeVal').textContent = `${settings.crossfadeSeconds}s`;
  $('setNormalize').checked = settings.normalize;
  $('setKeepScreenOn').checked = settings.keepScreenOn !== false;
  $('setSpeed').value = String(settings.speed || 1);
  $('setSleepDefault').value = String(settings.sleepDefaultMinutes);
  $('setDataLimit').value = settings.dataLimitMB;
  $('eqPresets').innerHTML = Object.keys(EQ_PRESETS).map((n) => `<button class="chip ${settings.eqPreset === n ? 'active' : ''}" data-eq-preset="${n}">${n}</button>`).join('');
  const labels = ['60Hz', '230Hz', '910Hz', '3.6k', '14k'];
  $('eqSliders').innerHTML = labels.map((l, i) => `<div class="eq-row"><span>${l}</span><input type="range" min="-12" max="12" step="1" value="${(settings.eqBands || [])[i] || 0}" data-eq-band="${i}"><strong id="eqVal${i}">${(settings.eqBands || [])[i] || 0}dB</strong></div>`).join('');
}
async function saveSettingsFromUI() {
  settings.accent = $('setAccent').value;
  settings.romanDefault = $('setRomanDefault').checked;
  settings.crossfadeSeconds = Number($('setCrossfade').value);
  settings.normalize = $('setNormalize').checked;
  settings.keepScreenOn = $('setKeepScreenOn').checked;
  syncWakeLock();
  settings.speed = Number($('setSpeed').value);
  settings.sleepDefaultMinutes = Number($('setSleepDefault').value);
  settings.dataLimitMB = Number($('setDataLimit').value) || 0;
  await saveSettings(settings);
  applyAccent(settings.accent);
  applySettingsToPlayer();
  renderAll();
  toast('Settings saved');
}

// ---------- Background playback ----------
// Local files, demos and radio keep playing when Keio is minimized or
// the screen turns off (Media Session drives lock-screen controls).
// YouTube embeds pause when hidden (YouTube's rule, Premium-only
// background play): keep the screen awake during YouTube playback
// (setting, default on) and auto-resume at the saved position on return.
let intentPlaying = false;
let lastYtPos = 0;
async function syncWakeLock() {
  const want = (settings?.keepScreenOn !== false) && intentPlaying
    && player.currentTrack && player.currentTrack.source === 'youtube'
    && document.visibilityState === 'visible';
  try {
    if (want && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!want && wakeLock && $('carMode').hidden) {
      await wakeLock.release(); wakeLock = null;
    }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  syncWakeLock();
  // YouTube auto-resume: if the embed paused while backgrounded and the
  // user still wants playback, resume at the saved position.
  if (intentPlaying && player.currentTrack && player.currentTrack.source === 'youtube') {
    player.play();
    const saved = lastYtPos;
    setTimeout(() => {
      if (intentPlaying && player.currentTrack && player.currentTrack.source === 'youtube'
        && player.getTime() < 1.5 && saved > 5) player.seek(saved);
    }, 900);
  }
});

// ---------- Car mode ----------
async function enterCarMode() {
  player.unlock();
  if (!player.currentTrack) { const t = playableTracks()[0]; if (t) await playList([t], 0); }
  $('carMode').hidden = false;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
async function exitCarMode() {
  $('carMode').hidden = true;
  try { if (wakeLock) await wakeLock.release(); } catch {}
  wakeLock = null;
}

// ---------- PWA ----------
function registerSW() {
  if ('serviceWorker' in navigator) {
    let swReloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (swReloaded) return; swReloaded = true; location.reload();
    });
    navigator.serviceWorker.register('sw.js').then((reg) => reg.update()).catch(() => {});
  }
}
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); deferredInstall = e;
  $('installBtn').hidden = false;
});
async function promptInstall() {
  if (deferredInstall) { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; $('installBtn').hidden = true; }
  else toast('In Chrome: tap the menu, then Add to Home screen / Install app');
}

// ---------- Bind ----------
function bindUI() {
  document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { closePlayer(); go(b.dataset.go); }));
  $('heroAddBtn').onclick = () => $('fileInput').click();
  $('addFilesBtn').onclick = () => $('fileInput').click();
  $('fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('ytAddBtn').onclick = addYouTube;
  $('ytInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addYouTube(); });
  $('searchInput').addEventListener('input', () => {
    genreActive = false;
    renderSearch();
    // YouTube autocomplete (no quota): YouTube mode only, debounced.
    clearTimeout(suggestDebounce);
    const q = $('searchInput').value.trim();
    if (searchMode !== 'youtube' || q.length < 2) { $('searchSuggestions').hidden = true; return; }
    suggestDebounce = setTimeout(async () => {
      const seq = ++suggestSeq;
      const items = await fetchSuggestions(q);
      if (seq !== suggestSeq || searchMode !== 'youtube') return;
      const box = $('searchSuggestions');
      box.innerHTML = items.map((s) => `<button data-suggestion="${esc(s)}">${esc(s)}</button>`).join('');
      box.hidden = !items.length;
    }, 250);
  });
  $('searchSuggestions').addEventListener('click', (e) => {
    const b = e.target.closest('[data-suggestion]'); if (!b) return;
    $('searchInput').value = b.dataset.suggestion;
    $('searchSuggestions').hidden = true;
    renderYtSearch(true);
  });
  $('smartSearchBtn').onclick = runSmartSearch;
  $('smartSearchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSmartSearch(); });
  $('moodAiBtn').onclick = runMoodAi;
  $('moodAiInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') runMoodAi(); });
  $('moodAiResults').addEventListener('click', (e) => {
    const pick = e.target.closest('[data-mood-pick]');
    if (pick) { const t = trackById(pick.dataset.moodPick); if (t) { player.unlock(); playList([t], 0, true); } return; }
    const search = e.target.closest('[data-mood-search]');
    if (search) {
      const term = moodAiState.searches[Number(search.dataset.moodSearch)] || '';
      searchMode = 'youtube';
      $('searchModeToggle').querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('active', x.dataset.mode === 'youtube'));
      $('searchInput').value = term;
      go('search'); renderSearch(); renderYtSearch(true);
    }
  });
  $('lyricMeaningBtn').onclick = runLyricMeaning;
  $('artistBackBtn').onclick = () => go('home');
  $('artistPlayBtn').onclick = () => { const r = artistState.results[0]; if (r) { player.unlock(); playBrowseResult(r); } };
  $('artistTracks').addEventListener('click', (e) => {
    const b = e.target.closest('[data-artist-result]'); if (!b) return;
    player.unlock();
    playBrowseResult(artistState.results[Number(b.dataset.artistResult)]);
  });
  aiComingSoonNote($('smartSearchNote'));
  aiComingSoonNote($('moodAiNote'));
  if (KEIO_YT_API_KEY) $('searchModeToggle').hidden = false;
  $('searchModeToggle').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]'); if (!b) return;
    searchMode = b.dataset.mode;
    $('searchModeToggle').querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('active', x === b));
    $('searchInput').placeholder = searchMode === 'youtube' ? 'Search songs on YouTube' : 'Artists, Songs, Lyrics & More';
    if (searchMode === 'youtube') player.warmYouTube().catch(() => {});
    genreActive = false;
    renderSearch();
  });
  $('ytResults').addEventListener('click', (e) => {
    const b = e.target.closest('[data-yt-result]'); if (!b) return;
    addYtSearchResult(($('ytResults')._results || [])[Number(b.dataset.ytResult)]);
  });
  $('filterChips').querySelectorAll('.chip').forEach((c) => c.onclick = () => {
    searchFilter = c.dataset.filter;
    $('filterChips').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
    renderSearch();
  });
  $('genreGrid').addEventListener('click', (e) => {
    const tile = e.target.closest('[data-genre]'); if (!tile) return;
    const [name, , pick] = GENRES[Number(tile.dataset.genre)];
    if (searchMode === 'youtube' && KEIO_YT_API_KEY) {
      $('searchInput').value = GENRE_YT_QUERIES[name] || `${name.toLowerCase()} songs`;
      renderYtSearch(true);
      $('ytResults').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    genreTracks = pick();
    genreActive = true;
    renderSearch();
    if (!genreTracks.length) $('searchResults').innerHTML = `<p class="empty-note">No ${esc(name)} songs in your Keio library yet. Add files or try another genre.</p>`;
    $('searchResults').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('moodChips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-mood]'); if (!chip) return;
    activeMood = chip.dataset.mood;
    renderHome();
  });
  $('libTabs').addEventListener('click', (e) => {
    const c = e.target.closest('[data-libtab]'); if (!c) return;
    libTab = c.dataset.libtab; libPill = null; renderLibrary();
  });
  $('libPills').addEventListener('click', (e) => {
    const b = e.target.closest('[data-libpill]'); if (!b) return;
    const pill = b.dataset.libpill;
    if (pill === 'tastemix') {
      player.unlock();
      const mix = [...allTracks().filter((t) => t.favorite), ...mixesTracks(), ...demos(1, 2, 3)].filter((t, i, a) => a.findIndex((x) => x.id === t.id) === i);
      if (mix.length) { player.setShuffle(true); playList(mix, 0, true); toast('Taste Mix playing'); }
      return;
    }
    libPill = libPill === pill ? null : pill;
    renderLibrary();
  });
  $('playlistSort').addEventListener('change', renderLibrary);
  $('statsRange').addEventListener('click', (e) => {
    const c = e.target.closest('[data-range]'); if (!c) return;
    statsRangeDays = Number(c.dataset.range);
    document.querySelectorAll('#statsRange .chip').forEach((x) => x.classList.toggle('active', x === c));
    renderStats();
  });
  document.body.addEventListener('click', async (e) => {
    const browseMore = e.target.closest('[data-browse-more]');
    if (browseMore) {
      const grid = document.querySelector(`[data-browse-grid="${browseMore.dataset.browseMore}"]`);
      if (grid) {
        const open = grid.classList.toggle('collapsed') === false;
        browseMore.textContent = open ? 'Show less' : 'Show more';
      }
      return;
    }
    const browsePlay = e.target.closest('[data-browse-play]');
    if (browsePlay) {
      player.unlock();
      const results = (browseData || {})[browsePlay.dataset.browsePlay] || [];
      playBrowseResult(results[Number(browsePlay.dataset.index || 0)]);
      return;
    }
    const artistCh = e.target.closest('[data-artist-channel]');
    if (artistCh) { e.stopPropagation(); openArtist(artistCh.dataset.artistChannel, artistCh.dataset.artistTitle || ''); return; }
    const like = e.target.closest('[data-like]');
    if (like) { e.stopPropagation(); await toggleFavorite(like.dataset.like); return; }
    const menu = e.target.closest('[data-menu]');
    if (menu) { e.stopPropagation(); const t = trackById(menu.dataset.menu); if (t) openOptions(t); return; }
    const artistEl = e.target.closest('[data-artist]');
    if (artistEl) { $('searchInput').value = artistEl.dataset.artist; searchFilter = 'all'; go('search'); renderSearch(); return; }
    const plRemove = e.target.closest('[data-pl-remove]');
    if (plRemove) {
      e.stopPropagation();
      const pl = playlists.find((p) => p.id === openPlaylistId);
      if (pl) { pl.trackIds = pl.trackIds.filter((id) => id !== plRemove.dataset.plRemove); await store.putPlaylist(pl); renderPlaylistDetail(); renderLibrary(); }
      return;
    }
    const plCard = e.target.closest('[data-playlist]');
    if (plCard) { openPlaylistId = plCard.dataset.playlist; renderPlaylistDetail(); go('playlist'); return; }
    const qJump = e.target.closest('[data-queue-jump]');
    if (qJump) { player.unlock(); player.index = Number(qJump.dataset.queueJump); player.loadCurrent(true); return; }
    const qUp = e.target.closest('[data-queue-up]');
    if (qUp) { const i = Number(qUp.dataset.queueUp); player.moveQueue(i, i - 1); return; }
    const qDown = e.target.closest('[data-queue-down]');
    if (qDown) { const i = Number(qDown.dataset.queueDown); player.moveQueue(i, i + 1); return; }
    const qRem = e.target.closest('[data-queue-remove]');
    if (qRem) { player.removeFromQueue(Number(qRem.dataset.queueRemove)); return; }
    const playEl = e.target.closest('[data-play]');
    if (playEl) {
      player.unlock(); // synchronous, inside the tap — before any await
      const container = playEl.closest('[data-listwrap], .track-list, .card-grid, .rank-grid') || playEl.parentElement;
      const list = container._tracks || listTracksByName(playEl.dataset.list || '') || [trackById(playEl.dataset.play)].filter(Boolean);
      playList(list, Number(playEl.dataset.index || 0), playEl.dataset.hero === '1');
    }
  });
  const newPlaylistFlow = () => nameModal('New playlist', 'My Playlist', async (name) => { const pl = await createPlaylist(name); openPlaylistId = pl.id; renderLibrary(); renderPlaylistDetail(); go('playlist'); });
  $('newPlaylistBtn').onclick = newPlaylistFlow;
  $('fabPlaylist').onclick = newPlaylistFlow;
  $('playlistPlayBtn').onclick = () => { player.unlock(); const tracks = $('playlistTracks')._tracks || []; if (tracks.length) playList(tracks, 0, true); };
  $('playlistRenameBtn').onclick = () => {
    const pl = playlists.find((p) => p.id === openPlaylistId);
    if (pl) nameModal('Rename playlist', pl.name, async (name) => { if (name) { pl.name = name; await store.putPlaylist(pl); renderPlaylistDetail(); renderLibrary(); } });
  };
  $('playlistDeleteBtn').onclick = async () => {
    playlists = playlists.filter((p) => p.id !== openPlaylistId);
    await store.deletePlaylist(openPlaylistId);
    toast('Playlist deleted'); go('library'); renderLibrary();
  };
  $('dupCleanBtn').onclick = async () => {
    const ids = $('dupCleanBtn')._removeIds || [];
    for (const id of ids) {
      userTracks = userTracks.filter((t) => t.id !== id);
      await store.deleteTrack(id);
      const url = objectUrls.get(id); if (url) URL.revokeObjectURL(url); objectUrls.delete(id);
    }
    for (const p of playlists) { p.trackIds = p.trackIds.filter((id) => !ids.includes(id)); await store.putPlaylist(p); }
    toast(`Cleaned ${ids.length} duplicate${ids.length === 1 ? '' : 's'}`);
    renderAll();
  };
  $('exportBtn').onclick = () => {
    const backup = buildBackup({ tracks: userTracks, playlists, settings, events });
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'keio-music-backup.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Backup exported');
  };
  $('importInput').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try {
      const data = parseBackup(await file.text());
      for (const t of data.tracks) {
        if (!userTracks.some((x) => x.id === t.id)) { userTracks.push(t); await store.putTrack(t); }
      }
      for (const p of data.playlists) {
        const i = playlists.findIndex((x) => x.id === p.id);
        if (i >= 0) playlists[i] = p; else playlists.push(p);
        await store.putPlaylist(p);
      }
      settings = { ...settings, ...data.settings };
      await saveSettings(settings);
      events = data.events; await persistEvents();
      buildSettingsUI(); applySettingsToPlayer(); applyAccent(settings.accent);
      toast('Backup imported'); renderAll();
    } catch (err) { toast(err.message || 'Import failed'); }
  });
  // Player controls — unlock() runs synchronously in each tap handler
  const toggle = () => { player.unlock(); player.toggle(); };
  $('miniPlay').onclick = toggle;
  $('playBtn').onclick = toggle;
  $('carPlay').onclick = toggle;
  $('miniNext').onclick = () => { player.unlock(); player.next(); };
  $('nextBtn').onclick = () => { player.unlock(); player.next(); };
  $('carNext').onclick = () => { player.unlock(); player.next(); };
  $('miniPrev').onclick = () => { player.unlock(); player.prev(); };
  $('prevBtn').onclick = () => { player.unlock(); player.prev(); };
  $('carPrev').onclick = () => { player.unlock(); player.prev(); };
  $('likeBtn').onclick = () => player.currentTrack && toggleFavorite(player.currentTrack.id);
  $('queueLikeBtn').onclick = () => player.currentTrack && toggleFavorite(player.currentTrack.id);
  $('carLike').onclick = () => player.currentTrack && toggleFavorite(player.currentTrack.id);
  $('miniMeta').onclick = openPlayer;
  $('miniThumb').onclick = openPlayer;
  $('playerClose').onclick = closePlayer;
  $('adSkipBtn').onclick = showAdForSkip;
  $('miniAdSkip').onclick = (e) => { e.stopPropagation(); showAdForSkip(); };
  $('playerSegments').addEventListener('click', (e) => {
    const b = e.target.closest('[data-seg]'); if (!b || b.disabled) return;
    if (b.dataset.seg !== 'video') adSkipReturn = false; // manual choice wins
    setPlayerSeg(b.dataset.seg);
  });
  $('lyricsExpandBtn').onclick = () => setPlayerSeg('song');
  $('lyricsMenuBtn').onclick = () => openOptions(player.currentTrack);
  $('playerMenuBtn').onclick = () => openOptions(player.currentTrack);
  $('playerMoreBtn').onclick = () => openOptions(player.currentTrack);
  $('queueMenuBtn').onclick = () => openOptions(player.currentTrack);
  $('downloadBtn').onclick = () => player.currentTrack && downloadTrack(player.currentTrack);
  $('shuffleBtn').onclick = () => { player.setShuffle(!player.shuffle); $('shuffleBtn').classList.toggle('active', player.shuffle); toast(player.shuffle ? 'Shuffle on' : 'Shuffle off'); renderQueueSheet(); };
  $('repeatBtn').onclick = () => { const r = player.cycleRepeat(); $('repeatBtn').classList.toggle('active', r !== 'off'); $('repeatBtn').innerHTML = icon(r === 'one' ? 'repeat-1' : 'repeat', { size: 19 }); toast(`Repeat: ${r}`); renderQueueSheet(); };
  $('seekBar').addEventListener('pointerdown', () => { seeking = true; });
  $('seekBar').addEventListener('change', () => { seeking = false; const d = player.getDuration(); if (Number.isFinite(d)) player.seek(($('seekBar').value / 1000) * d); });
  $('speedBtn').onclick = async () => {
    const speeds = [0.75, 1, 1.25, 1.5, 2];
    const next = speeds[(speeds.indexOf(settings.speed || 1) + 1) % speeds.length];
    settings.speed = next; player.setSpeed(next); $('speedBtn').textContent = `${next}×`; $('setSpeed').value = String(next);
    await saveSettings(settings);
  };
  // Sheets
  $('sheetBackdrop').onclick = closeSheets;
  $('queueBtn').onclick = () => openSheet('queueSheet');
  $('queueShufflePill').onclick = () => { player.setShuffle(!player.shuffle); toast(player.shuffle ? 'Shuffle on' : 'Shuffle off'); $('shuffleBtn').classList.toggle('active', player.shuffle); renderQueueSheet(); };
  $('queueRepeatPill').onclick = () => { const r = player.cycleRepeat(); toast(`Repeat: ${r}`); $('repeatBtn').classList.toggle('active', r !== 'off'); $('repeatBtn').innerHTML = icon(r === 'one' ? 'repeat-1' : 'repeat', { size: 19 }); renderQueueSheet(); };
  $('queueRadioPill').onclick = () => { if (player.currentTrack) { closeSheets(); startRadioFrom(player.currentTrack); } };
  $('optRadio').onclick = () => { closeSheets(); if (optionsTrack) startRadioFrom(optionsTrack); };
  $('optAdd').onclick = () => { closeSheets(); if (optionsTrack) playlistPicker(optionsTrack); };
  $('optShare').onclick = () => { closeSheets(); if (optionsTrack) shareTrack(optionsTrack); };
  $('eqBtn').onclick = () => openSheet('eqSheet');
  $('eqEnabled').addEventListener('change', async (e) => { eqEnabled = e.target.checked; await applyEqFromSheet(); });
  $('eqSheetPresets').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-eqsheet-preset]'); if (!b) return;
    settings.eqPreset = b.dataset.eqsheetPreset;
    settings.eqBands = [...EQ_PRESETS[b.dataset.eqsheetPreset]];
    eqEnabled = true;
    await applyEqFromSheet();
  });
  $('eqSheetSliders').addEventListener('input', async (e) => {
    const i = e.target.dataset.eqsheetBand; if (i === undefined) return;
    settings.eqBands[i] = Number(e.target.value);
    settings.eqPreset = 'Custom';
    e.target.nextElementSibling.textContent = `${e.target.value}dB`;
    player.setEq(eqEnabled ? settings.eqBands : [0, 0, 0, 0, 0]);
    await saveSettings(settings);
  });
  // Sleep sheet
  $('sleepBtn').onclick = () => {
    const left = player.sleepRemainingSec();
    $('sleepRange').value = left ? Math.min(120, Math.max(5, Math.round(left / 60 / 5) * 5)) : (settings.sleepDefaultMinutes || 30);
    $('sleepChosen').textContent = left ? `${Math.ceil(left / 60)} minutes left` : `${$('sleepRange').value} minutes`;
    $('sleepEndSong').classList.toggle('active', sleepEndOfSong);
    openSheet('sleepSheet');
  };
  $('sleepRange').addEventListener('input', (e) => { $('sleepChosen').textContent = `${e.target.value} minutes`; sleepEndOfSong = false; $('sleepEndSong').classList.remove('active'); });
  $('sleepEndSong').onclick = () => { sleepEndOfSong = true; $('sleepEndSong').classList.add('active'); $('sleepChosen').textContent = 'End of song'; };
  $('sleepReset').onclick = () => { player.setSleep(null); sleepEndOfSong = false; $('sleepChosen').textContent = 'Off'; $('sleepEndSong').classList.remove('active'); };
  $('sleepCancel').onclick = closeSheets;
  $('sleepOk').onclick = () => {
    if (sleepEndOfSong) { player.setSleep(null); toast('Sleep timer: end of song'); }
    else { const m = Number($('sleepRange').value); player.setSleep(m); toast(`Sleep timer: ${m} minutes`); }
    closeSheets();
  };
  // Lyrics
  $('lyricsBtn').onclick = () => setPlayerSeg(playerSeg === 'lyrics' ? 'song' : 'lyrics');
  $('romanToggle').addEventListener('change', (e) => { lyricsState.roman = e.target.checked; renderLyrics(); });
  $('lyricsCardBtn').onclick = shareLyricsCard;
  $('resyncBtn').onclick = () => { lyricsFollowing = true; $('resyncBtn').hidden = true; updateLyricsHighlight(player.getTime(), true); };
  $('lyricsLines').addEventListener('scroll', () => {
    if (updateLyricsHighlight._progScroll) return;
    lyricsFollowing = false;
    $('resyncBtn').hidden = false;
  }, { passive: true });
  $('lyricsPasteBtn').onclick = () => {
    openModal(`<h2>Paste lyrics</h2><p class="muted">Paste plain lyrics, or LRC with [mm:ss] timestamps for synced highlighting.</p><textarea id="pasteLyrics" placeholder="[00:12] First line…"></textarea><div class="row" style="margin-top:12px"><button class="btn primary" id="pasteSave">Save lyrics</button><button class="btn" id="modalCancel">Cancel</button></div>`);
    $('modalCancel').onclick = closeModal;
    $('pasteSave').onclick = async () => {
      const text = $('pasteLyrics').value.trim();
      if (!text || !player.currentTrack) { closeModal(); return; }
      const synced = /\[\d+:\d+/.test(text);
      const result = { synced, lines: synced ? parseLrc(text) : plainToLines(text), source: 'Your pasted lyrics' };
      lyricsState = { ...lyricsState, ...result, loadedFor: player.currentTrack.id };
      await store.kvSet(`lyrics_${player.currentTrack.id}`, result);
      $('lyricsStatus').textContent = result.source;
      closeModal(); renderLyrics();
    };
  };
  $('addToPlaylistBtn').onclick = () => { if (player.currentTrack) playlistPicker(player.currentTrack); };
  $('ambientClose').onclick = () => { $('ambientView').hidden = true; };
  $('heroCarBtn').onclick = enterCarMode;
  $('playerCarBtn').onclick = enterCarMode;
  $('moreCarBtn').onclick = enterCarMode;
  $('carClose').onclick = exitCarMode;
  // Player swipe-down to close
  let touchY = null;
  $('playerView').addEventListener('touchstart', (e) => { touchY = e.touches[0].clientY; }, { passive: true });
  $('playerView').addEventListener('touchend', (e) => {
    if (touchY != null && e.changedTouches[0].clientY - touchY > 90 && $('playerView').scrollTop <= 0) closePlayer();
    touchY = null;
  }, { passive: true });
  // Stats / quiz
  $('wrappedBtn').onclick = drawWrapped;
  $('wrappedShareBtn').onclick = () => $('wrappedCanvas').toBlob((b) => shareBlob(b, 'keio-wrapped.png', 'Keio Wrapped'), 'image/png');
  $('quizStartBtn').onclick = quizStart;
  $('quizAgainBtn').onclick = quizStart;
  $('quizReplayBtn').onclick = () => { player.unlock(); if (quiz.track && !quiz.answered) player.playClip(quiz.track, quiz.startAt, 5); };
  // Settings
  $('saveSettingsBtn').onclick = saveSettingsFromUI;
  $('setAccent').addEventListener('input', (e) => applyAccent(e.target.value));
  $('accentPresets').querySelectorAll('[data-accent]').forEach((b) => b.onclick = () => { $('setAccent').value = b.dataset.accent; applyAccent(b.dataset.accent); });
  $('setCrossfade').addEventListener('input', (e) => { $('crossfadeVal').textContent = `${e.target.value}s`; });
  $('eqPresets').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-eq-preset]'); if (!b) return;
    settings.eqPreset = b.dataset.eqPreset;
    settings.eqBands = [...EQ_PRESETS[b.dataset.eqPreset]];
    eqEnabled = true;
    await applyEqFromSheet();
  });
  $('eqSliders').addEventListener('input', async (e) => {
    const i = e.target.dataset.eqBand; if (i === undefined) return;
    settings.eqBands[i] = Number(e.target.value);
    settings.eqPreset = 'Custom';
    $(`eqVal${i}`).textContent = `${e.target.value}dB`;
    player.setEq(eqEnabled ? settings.eqBands : [0, 0, 0, 0, 0]);
    await saveSettings(settings);
  });
  $('installBtn').onclick = promptInstall;
  $('installBtn2').onclick = promptInstall;
  $('installBtn3').onclick = promptInstall;
  $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input,textarea,select')) return;
    if (e.code === 'Space') { e.preventDefault(); player.unlock(); player.toggle(); }
    if (e.code === 'ArrowRight') player.next();
    if (e.code === 'ArrowLeft') player.prev();
  });
}

boot().then(() => { try { sessionStorage.removeItem('keio-boot-retry'); } catch {} }).catch((err) => {
  console.error(err);
  // A service-worker update can briefly mix old/new files and fail the
  // first boot. Retry once with a plain reload, then once more with a
  // cache-busting URL (forces fresh HTML under an old controller).
  let tries = 0;
  try { tries = Number(sessionStorage.getItem('keio-boot-retry') || 0); } catch {}
  try {
    if (tries < 1) { sessionStorage.setItem('keio-boot-retry', '1'); location.reload(); return; }
    if (tries < 2) { sessionStorage.setItem('keio-boot-retry', '2'); location.replace(`${location.pathname}?fresh=${Date.now()}`); return; }
  } catch {}
  toast(`Keio Music failed to start: ${(err && err.message) || err || 'unknown error'}`);
});
