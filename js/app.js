// Keio Music — app integration (original code).
import { Player, EQ_PRESETS } from './player.js';
import { store, loadSettings, saveSettings, buildBackup, parseBackup } from './storage.js';
import { DEMO_TRACKS, RADIO_STATIONS } from './radio.js';
import { parseYouTubeId } from './youtube.js';
import { fetchLyrics, parseLrc, plainToLines, activeLineIndex, displayLines, makeLyricsCard } from './lyrics.js';
import { summarize, dataUsage, dayKey } from './stats.js';
import { generateOptions, pickQuizTrack, scoreAnswer, quizGrade } from './quiz.js';
import { findDuplicates, duplicateCleanupPlan, searchTracks, parseFilenameMeta, formatTime, makeId } from './library.js';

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
let openPlaylistId = null;
let lyricsState = { lines: [], synced: false, loadedFor: null, roman: false };
let deferredInstall = null;
let wakeLock = null;

const player = new Player({
  onTrack: (track) => onTrackChanged(track),
  onPlayState: (p) => syncPlayButtons(p),
  onTime: (t, d) => onTime(t, d),
  onQueue: () => renderQueue(),
  onListen: (track, sec) => recordListen(track, sec),
  onError: (err) => toast(err.message || 'Playback error'),
  onClipEnd: () => quizClipEnded(),
  onSleepEnd: () => toast('Sleep timer ended. Good night 🌙'),
}, { ytContainerId: 'ytPlayer' });

function allTracks() {
  const radio = RADIO_STATIONS;
  const decorate = (t) => ({
    ...t,
    favorite: t.source === 'local' || t.source === 'youtube' ? !!t.favorite : !!meta.fav[t.id],
    playCount: t.playCount || meta.counts[t.id] || 0,
    objectUrl: objectUrls.get(t.id) || t.objectUrl || '',
  });
  return [...userTracks.map(decorate), ...DEMO_TRACKS.map(decorate), ...radio.map(decorate)];
}
function trackById(id) { return allTracks().find((t) => t.id === id); }
function playableTracks() { return allTracks().filter((t) => t.source !== 'radio' || t.streamUrl); }

// ---------- Boot ----------
async function boot() {
  settings = await loadSettings();
  userTracks = await store.getAllTracks();
  playlists = await store.getAllPlaylists();
  events = await store.kvGet('events', []);
  meta = await store.kvGet('meta', { fav: {}, counts: {}, recent: [] });
  for (const t of userTracks) {
    if (t.source === 'local') {
      const blob = await store.getBlob(t.id);
      if (blob) objectUrls.set(t.id, URL.createObjectURL(blob));
    }
  }
  applySettingsToPlayer();
  applyAccent(settings.accent);
  buildSettingsUI();
  bindUI();
  renderAll();
  registerSW();
  startVisualizer();
  const h = new Date().getHours();
  $('greeting').textContent = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  updateQuizBest();
}

function applySettingsToPlayer() {
  player.crossfadeSeconds = settings.crossfadeSeconds;
  player.setSpeed(settings.speed || 1);
  player.setEq(settings.eqBands || [0, 0, 0, 0, 0]);
  player.setNormalize(settings.normalize);
  $('speedBtn').textContent = `${settings.speed || 1}×`;
}
function applyAccent(color) {
  document.documentElement.style.setProperty('--accent', color);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', '#121212');
}
async function persistMeta() { await store.kvSet('meta', meta); }
async function persistEvents() { if (events.length > 5000) events = events.slice(-5000); await store.kvSet('events', events); }

// ---------- Navigation ----------
function go(view) {
  currentView = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  document.querySelectorAll('.bottom-nav button').forEach((b) => b.classList.toggle('active', b.dataset.go === view));
  if (view === 'stats') renderStats();
  if (view === 'library') renderLibrary();
  if (view === 'search') renderSearch();
  window.scrollTo({ top: 0 });
}

// ---------- Rendering ----------
function artHtml(t, cls = 'track-art') {
  return t.art ? `<img src="${esc(t.art)}" alt="">` : `<span class="${cls}">♪</span>`;
}
function sourceBadge(t) {
  const label = { local: 'My file', demo: 'Demo', radio: 'Radio', youtube: 'YouTube' }[t.source] || t.source;
  return `<span class="badge">${label}</span>`;
}
function trackRow(t, list, index) {
  const playing = player.currentTrack && player.currentTrack.id === t.id;
  return `<div class="track-row ${playing ? 'playing' : ''}" data-play="${esc(t.id)}" data-list="${esc(list)}" data-index="${index}" role="button" tabindex="0">
    ${artHtml(t)}
    <div class="track-meta"><strong>${esc(t.title)} ${t.needsFile ? '<span class="badge">needs file</span>' : ''}</strong><small>${esc(t.artist)}${t.duration ? ` · ${formatTime(t.duration)}` : ''}</small></div>
    ${sourceBadge(t)}
    <div class="track-actions">
      <button class="mini-icon ${t.favorite ? 'liked' : ''}" data-like="${esc(t.id)}" aria-label="Favorite">${t.favorite ? '♥' : '♡'}</button>
      <button class="mini-icon" data-menu="${esc(t.id)}" aria-label="More">⋯</button>
    </div></div>`;
}
function renderList(el, tracks, listName) {
  el.innerHTML = tracks.length ? tracks.map((t, i) => trackRow(t, listName, i)).join('') : '<p class="muted">Nothing here yet.</p>';
  el.dataset.listName = listName;
  el._tracks = tracks;
}
function renderHome() {
  const all = allTracks();
  const recent = meta.recent.map((id) => all.find((t) => t.id === id)).filter(Boolean).slice(0, 8);
  renderList($('recentList'), recent.length ? recent : playableTracks().slice(0, 4), 'recent');
  $('demoGrid').innerHTML = DEMO_TRACKS.map((t, i) => `<button class="song-card" data-play="${t.id}" data-list="demo" data-index="${i}"><span class="track-art">♪</span><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></button>`).join('');
  $('demoGrid')._tracks = allTracks().filter((t) => t.source === 'demo');
  renderList($('radioList'), all.filter((t) => t.source === 'radio'), 'radio');
  renderList($('favList'), all.filter((t) => t.favorite).slice(0, 8), 'fav');
}
function renderSearch() {
  renderList($('searchResults'), searchTracks(allTracks(), $('searchInput').value, searchFilter), 'search');
}
function renderLibrary() {
  $('playlistList').innerHTML = playlists.length ? playlists.map((p) => `<button class="song-card" data-playlist="${p.id}"><span class="track-art">▦</span><strong>${esc(p.name)}</strong><small>${p.trackIds.length} songs</small></button>`).join('') : '<p class="muted">No playlists yet. Create your first one.</p>';
  const mine = allTracks().filter((t) => t.source === 'local' || t.source === 'youtube');
  $('libraryCount').textContent = `${mine.length} songs`;
  renderList($('libraryList'), mine, 'library');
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
  $('playlistTracks').innerHTML = tracks.length ? tracks.map((t, i) => `<div class="track-row" data-play="${t.id}" data-list="playlist" data-index="${i}">${artHtml(t)}<div class="track-meta"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></div><button class="mini-icon" data-pl-remove="${t.id}" aria-label="Remove">✕</button></div>`).join('') : '<p class="muted">This playlist is empty. Use ⋯ on any song to add it.</p>';
  $('playlistTracks')._tracks = tracks;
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
  $('dataProgress').style.width = `${pct}%`;
  $('dataProgress').classList.toggle('over', du.monthMB >= limit);
  $('dataWarning').textContent = du.monthMB >= limit
    ? `⚠ You crossed your ${limit} MB monthly limit (estimate). Local files use no data.`
    : `${Math.max(0, Math.round(limit - du.monthMB))} MB left of your ${limit} MB limit (estimate).`;
  $('topSongs').innerHTML = s.topSongs.length ? s.topSongs.map((x, i) => `<div class="track-row"><span class="track-art">${i + 1}</span><div class="track-meta"><strong>${esc(x.title)}</strong><small>${esc(x.artist)} · ${Math.round(x.seconds / 60)} min</small></div></div>`).join('') : '<p class="muted">Play some music and your top songs will appear here.</p>';
  $('topArtists').innerHTML = s.topArtists.length ? s.topArtists.map((x, i) => `<div class="track-row"><span class="track-art">${i + 1}</span><div class="track-meta"><strong>${esc(x.artist)}</strong><small>${Math.round(x.seconds / 60)} min · ${x.plays} plays</small></div></div>`).join('') : '<p class="muted">No listening yet.</p>';
}
function renderQueue() {
  const el = $('queueList');
  if (!player.queue.length) { el.innerHTML = '<p class="muted">Queue is empty.</p>'; return; }
  el.innerHTML = player.queue.map((t, i) => `<div class="track-row ${i === player.index ? 'playing' : ''}">
    ${artHtml(t)}<div class="track-meta" data-queue-jump="${i}" role="button"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></div>
    <button class="mini-icon" data-queue-up="${i}" aria-label="Move up">↑</button>
    <button class="mini-icon" data-queue-down="${i}" aria-label="Move down">↓</button>
    ${i !== player.index ? `<button class="mini-icon" data-queue-remove="${i}" aria-label="Remove">✕</button>` : ''}
  </div>`).join('');
}
function renderAll() { renderHome(); renderSearch(); renderLibrary(); renderStats(); renderQueue(); }

// ---------- Playback UI ----------
async function resolveTrack(t) {
  if (t.source === 'local' && !objectUrls.has(t.id)) {
    const blob = await store.getBlob(t.id);
    if (blob) objectUrls.set(t.id, URL.createObjectURL(blob));
  }
  return { ...t, objectUrl: objectUrls.get(t.id) || '' };
}
async function playList(tracks, index) {
  const resolved = [];
  for (const t of tracks) resolved.push(await resolveTrack(t));
  const start = resolved[index];
  if (start && start.source === 'local' && !start.objectUrl) { toast('This song needs its file again. Add the file from Search.'); return; }
  player.setQueue(resolved, index, true);
}
function onTrackChanged(track) {
  $('miniPlayer').hidden = false;
  $('miniTitle').textContent = track.title;
  $('miniArtist').textContent = track.artist;
  $('playerTitle').textContent = track.title;
  $('playerArtist').textContent = track.artist;
  $('carTitle').textContent = track.title;
  $('carArtist').textContent = track.artist;
  $('playerSource').textContent = { local: 'My file', demo: 'Demo track', radio: 'Live radio', youtube: 'YouTube' }[track.source] || 'Now playing';
  const art = track.art || 'icons/icon-512.svg';
  $('miniArt').src = art;
  $('playerArt').src = art;
  $('playerArt').style.display = track.art ? '' : 'none';
  $('playerArtFallback').style.display = track.art ? 'none' : '';
  syncLikeButtons(track);
  const yt = $('ytWrap');
  yt.hidden = track.source !== 'youtube';
  yt.classList.toggle('expanded', !$('playerView').hidden);
  meta.recent = [track.id, ...meta.recent.filter((id) => id !== track.id)].slice(0, 30);
  meta.counts[track.id] = (meta.counts[track.id] || 0) + 1;
  persistMeta();
  lyricsState = { lines: [], synced: false, loadedFor: null, roman: settings.romanDefault };
  $('romanToggle').checked = settings.romanDefault;
  $('lyricsStatus').textContent = 'Tap Lyrics to load.';
  $('lyricsLines').innerHTML = '';
  if (track.art) extractAccent(track.art); else applyAccent(settings.accent);
  renderHome(); renderQueue();
}
function syncLikeButtons(track) {
  const t = track || player.currentTrack;
  if (!t) return;
  const fav = t.source === 'local' || t.source === 'youtube' ? !!userTracks.find((x) => x.id === t.id)?.favorite : !!meta.fav[t.id];
  $('miniLike').textContent = fav ? '♥' : '♡';
  $('likeBtn').textContent = fav ? '♥ Liked' : '♡ Like';
  $('carLike').textContent = fav ? '♥ Liked' : '♡ Like';
}
function syncPlayButtons(p) {
  const label = p ? '⏸' : '▶';
  $('miniPlay').textContent = label; $('playBtn').textContent = label; $('carPlay').textContent = label;
}
let seeking = false;
function onTime(t, d) {
  const finite = Number.isFinite(d) && d > 0;
  if (!seeking) $('seekBar').value = finite ? Math.round((t / d) * 1000) : 0;
  $('seekBar').disabled = !finite;
  $('timeNow').textContent = formatTime(t);
  $('timeTotal').textContent = finite ? formatTime(d) : 'LIVE';
  $('miniProgressBar').style.width = finite ? `${(t / d) * 100}%` : '100%';
  updateLyricsHighlight(t);
}
function recordListen(track, sec) {
  const day = dayKey();
  const found = events.find((e) => e.day === day && e.trackId === track.id);
  if (found) found.seconds += sec;
  else events.push({ trackId: track.id, title: track.title, artist: track.artist, seconds: sec, day, ts: Date.now(), source: track.source, bitrateKbps: track.bitrateKbps || 128 });
  persistEvents();
  if (currentView === 'stats') renderStats();
}
async function extractAccent(src) {
  try {
    const img = new Image(); img.crossOrigin = 'anonymous';
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = src; });
    const c = document.createElement('canvas'); c.width = 24; c.height = 24;
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < data.length; i += 16) {
      const R = data[i], G = data[i + 1], B = data[i + 2];
      const max = Math.max(R, G, B), min = Math.min(R, G, B);
      if (max - min > 35 && max > 60) { r += R; g += G; b += B; n++; }
    }
    if (n > 3) applyAccent(`rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})`);
  } catch {}
}
function startVisualizer() {
  const canvas = $('vizCanvas');
  const ctx = canvas.getContext('2d');
  const draw = () => {
    requestAnimationFrame(draw);
    if ($('playerView').hidden) return;
    canvas.width = canvas.clientWidth || innerWidth;
    canvas.height = canvas.clientHeight || innerHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const bars = 48;
    const bw = canvas.width / bars;
    const analyser = player.getAnalyser();
    let values;
    if (analyser) {
      const arr = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(arr);
      values = Array.from({ length: bars }, (_, i) => arr[Math.floor((i / bars) * arr.length * 0.7)] / 255);
    } else {
      const t = Date.now() / 500;
      values = Array.from({ length: bars }, (_, i) => player.playing ? 0.25 + 0.55 * Math.abs(Math.sin(t + i * 0.55)) : 0.06);
    }
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent') || '#f5c518';
    ctx.fillStyle = accent;
    values.forEach((v, i) => {
      const h = Math.max(4, v * canvas.height * 0.32);
      ctx.globalAlpha = 0.5;
      ctx.fillRect(i * bw + 2, canvas.height - h, bw - 4, h);
    });
    ctx.globalAlpha = 1;
  };
  draw();
}

// ---------- Favorites / playlists ----------
async function toggleFavorite(id) {
  const ut = userTracks.find((t) => t.id === id);
  if (ut) { ut.favorite = !ut.favorite; await store.putTrack(ut); }
  else { meta.fav[id] = !meta.fav[id]; if (!meta.fav[id]) delete meta.fav[id]; await persistMeta(); }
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
function trackMenu(track) {
  openModal(`<h2>${esc(track.title)}</h2><p class="muted">${esc(track.artist)}</p>
    <div class="quiz-options">
      <button data-act="play">▶ Play</button>
      <button data-act="next">⏭ Play next</button>
      <button data-act="queue">＋ Add to queue</button>
      <button data-act="playlist">▦ Add to playlist</button>
      <button data-act="fav">${track.favorite ? '♥ Remove favorite' : '♡ Add favorite'}</button>
      ${track.source === 'local' || track.source === 'youtube' ? '<button data-act="rename">✎ Rename</button><button data-act="delete">🗑 Delete from library</button>' : ''}
    </div><button class="btn" id="modalCancel">Close</button>`);
  $('modalCancel').onclick = closeModal;
  $('modalCard').querySelectorAll('[data-act]').forEach((b) => b.onclick = async () => {
    const act = b.dataset.act;
    if (act === 'play') { closeModal(); playList([track], 0); }
    if (act === 'next') { player.playNext(await resolveTrack(track)); toast('Will play next'); closeModal(); }
    if (act === 'queue') { player.addToQueue(await resolveTrack(track)); toast('Added to queue'); closeModal(); }
    if (act === 'fav') { await toggleFavorite(track.id); closeModal(); }
    if (act === 'playlist') {
      openModal(`<h2>Add to playlist</h2><div class="quiz-options">${playlists.map((p) => `<button data-pl="${p.id}">${esc(p.name)} (${p.trackIds.length})</button>`).join('')}<button data-pl="__new">＋ New playlist…</button></div><button class="btn" id="modalCancel">Cancel</button>`);
      $('modalCancel').onclick = closeModal;
      $('modalCard').querySelectorAll('[data-pl]').forEach((pb) => pb.onclick = async () => {
        if (pb.dataset.pl === '__new') { nameModal('New playlist', 'My Playlist', async (name) => { const pl = await createPlaylist(name); await addToPlaylist(track.id, pl.id); }); }
        else { await addToPlaylist(track.id, pb.dataset.pl); closeModal(); }
      });
    }
    if (act === 'rename') {
      nameModal('Rename song', track.title, async (name) => {
        const ut = userTracks.find((t) => t.id === track.id);
        if (ut && name) { ut.title = name; await store.putTrack(ut); renderAll(); }
      });
    }
    if (act === 'delete') {
      userTracks = userTracks.filter((t) => t.id !== track.id);
      await store.deleteTrack(track.id);
      const url = objectUrls.get(track.id); if (url) URL.revokeObjectURL(url); objectUrls.delete(track.id);
      playlists.forEach(async (p) => { p.trackIds = p.trackIds.filter((id) => id !== track.id); await store.putPlaylist(p); });
      toast('Deleted'); closeModal(); renderAll();
    }
  });
}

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
  toast('Music added to your library 🎵');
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
  const track = { id: makeId('yt'), youtubeId: id, title, artist: 'YouTube', album: '', source: 'youtube', art: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, bitrateKbps: 128, favorite: false, playCount: 0, createdAt: Date.now() };
  userTracks.push(track);
  await store.putTrack(track);
  $('ytInput').value = '';
  toast('YouTube song added');
  renderAll();
  playList([track], 0);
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
  $('lyricsLines').innerHTML = lines.length ? lines.map((l, i) => `<p data-line="${i}">${esc(l.text) || '♪'}</p>`).join('') : '<p class="muted">No lyrics yet.</p>';
  updateLyricsHighlight(player.getTime(), true);
}
function updateLyricsHighlight(t, force = false) {
  if (!lyricsState.lines.length || !lyricsState.synced) return;
  const idx = activeLineIndex(lyricsState.lines, t);
  const nodes = $('lyricsLines').children;
  for (let i = 0; i < nodes.length; i++) nodes[i].classList.toggle('active', i === idx);
  if (idx >= 0 && nodes[idx] && (force || !updateLyricsHighlight._last || updateLyricsHighlight._last !== idx)) {
    nodes[idx].scrollIntoView({ block: 'center', behavior: 'smooth' });
    updateLyricsHighlight._last = idx;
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
  ctx.fillText(`🔥 ${s.streak} day streak`, 540, 380);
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
  $('quizEmoji').textContent = '🎵';
  const options = generateOptions(pool, resolved.id);
  $('quizOptions').innerHTML = options.map((o) => `<button data-quiz-opt="${o.id}" data-correct="${o.correct}">${esc(o.title)}</button>`).join('');
  $('quizOptions').querySelectorAll('button').forEach((b) => b.onclick = () => quizAnswer(b));
  player.playClip(resolved, quiz.startAt, 5);
  quiz.left = 15;
  clearInterval(quiz.timer);
  quiz.timer = setInterval(() => {
    quiz.left -= 0.1;
    $('quizTimerBar').style.width = `${Math.max(0, (quiz.left / 15) * 100)}%`;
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
  if (correct) { quiz.score += pts; quiz.streak++; quiz.correctCount++; $('quizHint').textContent = `Correct! +${pts} points 🎉`; $('quizEmoji').textContent = '✅'; }
  else { quiz.streak = 0; $('quizHint').textContent = `It was “${quiz.track.title}”`; $('quizEmoji').textContent = '❌'; }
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
  settings.speed = Number($('setSpeed').value);
  settings.sleepDefaultMinutes = Number($('setSleepDefault').value);
  settings.dataLimitMB = Number($('setDataLimit').value) || 0;
  await saveSettings(settings);
  applyAccent(settings.accent);
  applySettingsToPlayer();
  renderAll();
  toast('Settings saved');
}

// ---------- Car mode ----------
async function enterCarMode() {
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
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); deferredInstall = e;
  $('installBtn').hidden = false;
});
async function promptInstall() {
  if (deferredInstall) { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; $('installBtn').hidden = true; }
  else toast('In Chrome: tap ⋮ menu → Add to Home screen / Install app');
}

// ---------- Bind ----------
function bindUI() {
  document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
  $('heroAddBtn').onclick = () => $('fileInput').click();
  $('addFilesBtn').onclick = () => $('fileInput').click();
  $('fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  $('ytAddBtn').onclick = addYouTube;
  $('ytInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addYouTube(); });
  $('searchInput').addEventListener('input', renderSearch);
  $('filterChips').querySelectorAll('.chip').forEach((c) => c.onclick = () => {
    searchFilter = c.dataset.filter;
    $('filterChips').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
    renderSearch();
  });
  document.body.addEventListener('click', async (e) => {
    const like = e.target.closest('[data-like]');
    if (like) { e.stopPropagation(); await toggleFavorite(like.dataset.like); return; }
    const menu = e.target.closest('[data-menu]');
    if (menu) { e.stopPropagation(); const t = trackById(menu.dataset.menu); if (t) trackMenu(t); return; }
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
    if (qJump) { player.index = Number(qJump.dataset.queueJump); player.loadCurrent(true); return; }
    const qUp = e.target.closest('[data-queue-up]');
    if (qUp) { const i = Number(qUp.dataset.queueUp); player.moveQueue(i, i - 1); return; }
    const qDown = e.target.closest('[data-queue-down]');
    if (qDown) { const i = Number(qDown.dataset.queueDown); player.moveQueue(i, i + 1); return; }
    const qRem = e.target.closest('[data-queue-remove]');
    if (qRem) { player.removeFromQueue(Number(qRem.dataset.queueRemove)); return; }
    const playEl = e.target.closest('[data-play]');
    if (playEl) {
      const container = playEl.closest('.track-list, .card-grid') || playEl.parentElement;
      const list = container._tracks || [trackById(playEl.dataset.play)].filter(Boolean);
      playList(list, Number(playEl.dataset.index || 0));
    }
  });
  $('newPlaylistBtn').onclick = () => nameModal('New playlist', 'My Playlist', async (name) => { const pl = await createPlaylist(name); openPlaylistId = pl.id; renderLibrary(); renderPlaylistDetail(); go('playlist'); });
  $('playlistPlayBtn').onclick = () => { const tracks = $('playlistTracks')._tracks || []; if (tracks.length) playList(tracks, 0); };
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
  // Player controls
  $('miniPlay').onclick = () => player.toggle();
  $('playBtn').onclick = () => player.toggle();
  $('carPlay').onclick = () => player.toggle();
  $('miniNext').onclick = () => player.next();
  $('nextBtn').onclick = () => player.next();
  $('carNext').onclick = () => player.next();
  $('miniPrev').onclick = () => player.prev();
  $('prevBtn').onclick = () => player.prev();
  $('carPrev').onclick = () => player.prev();
  $('miniLike').onclick = () => player.currentTrack && toggleFavorite(player.currentTrack.id);
  $('likeBtn').onclick = () => player.currentTrack && toggleFavorite(player.currentTrack.id);
  $('carLike').onclick = () => player.currentTrack && toggleFavorite(player.currentTrack.id);
  $('miniMeta').onclick = () => { $('playerView').hidden = false; $('ytWrap').classList.toggle('expanded', player.currentTrack?.source === 'youtube'); };
  $('playerClose').onclick = () => { $('playerView').hidden = true; $('ytWrap').classList.remove('expanded'); };
  $('shuffleBtn').onclick = () => { player.setShuffle(!player.shuffle); $('shuffleBtn').classList.toggle('active', player.shuffle); toast(player.shuffle ? 'Shuffle on' : 'Shuffle off'); };
  $('repeatBtn').onclick = () => { const r = player.cycleRepeat(); $('repeatBtn').classList.toggle('active', r !== 'off'); $('repeatBtn').textContent = r === 'one' ? '🔂' : '🔁'; toast(`Repeat: ${r}`); };
  $('seekBar').addEventListener('pointerdown', () => { seeking = true; });
  $('seekBar').addEventListener('change', () => { seeking = false; const d = player.getDuration(); if (Number.isFinite(d)) player.seek(($('seekBar').value / 1000) * d); });
  $('speedBtn').onclick = async () => {
    const speeds = [0.75, 1, 1.25, 1.5, 2];
    const next = speeds[(speeds.indexOf(settings.speed || 1) + 1) % speeds.length];
    settings.speed = next; player.setSpeed(next); $('speedBtn').textContent = `${next}×`; $('setSpeed').value = String(next);
    await saveSettings(settings);
  };
  $('sleepBtn').onclick = () => {
    const left = player.sleepRemainingSec();
    openModal(`<h2>Sleep timer</h2><p class="muted">${left ? `Music stops in ${Math.ceil(left / 60)} min.` : 'Music will fade out and stop.'}</p><div class="quiz-options">${[15, 30, 45, 60].map((m) => `<button data-sleep="${m}">${m} minutes</button>`).join('')}<button data-sleep="0">Off</button></div><button class="btn" id="modalCancel">Close</button>`);
    $('modalCancel').onclick = closeModal;
    $('modalCard').querySelectorAll('[data-sleep]').forEach((b) => b.onclick = () => {
      const m = Number(b.dataset.sleep);
      player.setSleep(m || null);
      toast(m ? `Sleep timer: ${m} minutes` : 'Sleep timer off');
      closeModal();
    });
  };
  $('lyricsBtn').onclick = async () => {
    const panel = $('lyricsPanel');
    panel.hidden = !panel.hidden;
    $('queuePanel').hidden = true;
    if (!panel.hidden) await loadLyrics();
  };
  $('queueBtn').onclick = () => { $('queuePanel').hidden = !$('queuePanel').hidden; $('lyricsPanel').hidden = true; renderQueue(); };
  $('romanToggle').addEventListener('change', (e) => { lyricsState.roman = e.target.checked; renderLyrics(); });
  $('lyricsCardBtn').onclick = shareLyricsCard;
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
  $('addToPlaylistBtn').onclick = () => { if (player.currentTrack) trackMenu(trackById(player.currentTrack.id) || player.currentTrack); };
  $('heroCarBtn').onclick = enterCarMode;
  $('playerCarBtn').onclick = enterCarMode;
  $('carClose').onclick = exitCarMode;
  // Stats / quiz
  $('wrappedBtn').onclick = drawWrapped;
  $('wrappedShareBtn').onclick = () => $('wrappedCanvas').toBlob((b) => shareBlob(b, 'keio-wrapped.png', 'Keio Wrapped'), 'image/png');
  $('quizStartBtn').onclick = quizStart;
  $('quizAgainBtn').onclick = quizStart;
  $('quizReplayBtn').onclick = () => { if (quiz.track && !quiz.answered) player.playClip(quiz.track, quiz.startAt, 5); };
  // Settings
  $('saveSettingsBtn').onclick = saveSettingsFromUI;
  $('setAccent').addEventListener('input', (e) => applyAccent(e.target.value));
  $('accentPresets').querySelectorAll('[data-accent]').forEach((b) => b.onclick = () => { $('setAccent').value = b.dataset.accent; applyAccent(b.dataset.accent); });
  $('setCrossfade').addEventListener('input', (e) => { $('crossfadeVal').textContent = `${e.target.value}s`; });
  $('eqPresets').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-eq-preset]'); if (!b) return;
    settings.eqPreset = b.dataset.eqPreset;
    settings.eqBands = [...EQ_PRESETS[b.dataset.eqPreset]];
    player.setEq(settings.eqBands);
    buildSettingsUI(); await saveSettings(settings);
  });
  $('eqSliders').addEventListener('input', async (e) => {
    const i = e.target.dataset.eqBand; if (i === undefined) return;
    settings.eqBands[i] = Number(e.target.value);
    settings.eqPreset = 'Custom';
    $(`eqVal${i}`).textContent = `${e.target.value}dB`;
    player.setEq(settings.eqBands);
    await saveSettings(settings);
  });
  $('installBtn').onclick = promptInstall;
  $('installBtn2').onclick = promptInstall;
  $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input,textarea,select')) return;
    if (e.code === 'Space') { e.preventDefault(); player.toggle(); }
    if (e.code === 'ArrowRight') player.next();
    if (e.code === 'ArrowLeft') player.prev();
  });
}

boot().catch((err) => { console.error(err); toast('Keio Music failed to start. Please refresh.'); });
