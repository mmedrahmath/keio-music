// Keio Music — lyrics via LRCLIB public API (original code).
import { romanize } from './roman.js';

export function parseLrc(lrc = '') {
  const lines = [];
  for (const raw of String(lrc).split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (!stamps.length) { if (text) lines.push({ time: null, text }); continue; }
    for (const m of stamps) lines.push({ time: Number(m[1]) * 60 + Number(m[2]), text });
  }
  return lines.sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9));
}

export function plainToLines(text = '') {
  return String(text).split(/\r?\n/).map((t) => ({ time: null, text: t.trim() })).filter((l) => l.text);
}

export async function fetchLyrics(track) {
  const artist = encodeURIComponent(track.artist || '');
  const title = encodeURIComponent(track.title || '');
  const album = track.album ? `&album_name=${encodeURIComponent(track.album)}` : '';
  const dur = track.duration ? `&duration=${Math.round(track.duration)}` : '';
  const url = `https://lrclib.net/api/get?artist_name=${artist}&track_name=${title}${album}${dur}`;
  const res = await fetch(url, { headers: { 'Lrclib-Client': 'Keio Music PWA' } });
  if (!res.ok) throw new Error(`LRCLIB ${res.status}`);
  const data = await res.json();
  if (data.syncedLyrics) return { synced: true, lines: parseLrc(data.syncedLyrics), source: 'LRCLIB synced' };
  if (data.plainLyrics) return { synced: false, lines: plainToLines(data.plainLyrics), source: 'LRCLIB plain' };
  throw new Error('No lyrics found');
}

export function activeLineIndex(lines, timeSec) {
  if (!lines || !lines.length || timeSec == null) return -1;
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time != null && lines[i].time <= timeSec) idx = i;
    else if (lines[i].time != null) break;
  }
  return idx;
}

export function displayLines(lines, romanOn) {
  if (!romanOn) return lines;
  return lines.map((l) => ({ ...l, text: romanize(l.text) }));
}

// Draw a shareable lyrics card (1080x1080) and return a PNG blob.
export async function makeLyricsCard({ line, title, artist, artUrl, accent = '#f5c518' }) {
  const size = 1080;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#121212'); grad.addColorStop(1, '#1d1d24');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = accent; ctx.fillRect(0, 0, size, 14);
  let artDrawn = false;
  if (artUrl) {
    try {
      const img = await loadImage(artUrl);
      const s = 420;
      ctx.save();
      roundRect(ctx, (size - s) / 2, 110, s, s, 36); ctx.clip();
      ctx.drawImage(img, (size - s) / 2, 110, s, s);
      ctx.restore(); artDrawn = true;
    } catch {}
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 54px system-ui, sans-serif';
  wrapText(ctx, line || '', size / 2, artDrawn ? 640 : 420, 880, 68, 4);
  ctx.font = '600 40px system-ui, sans-serif';
  ctx.fillStyle = accent;
  wrapText(ctx, title || '', size / 2, 920, 880, 50, 1);
  ctx.font = '400 34px system-ui, sans-serif';
  ctx.fillStyle = '#bdbdc7';
  wrapText(ctx, artist || '', size / 2, 972, 880, 44, 1);
  ctx.font = '700 30px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('KEIO MUSIC', size / 2, 1032);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function wrapText(ctx, text, cx, y, maxWidth, lineHeight, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
    else line = test;
    if (lines.length >= maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  lines.forEach((l, i) => ctx.fillText(l, cx, y + i * lineHeight, maxWidth));
}
