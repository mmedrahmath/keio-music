// Keio Music — on-device storage (original code).
// IndexedDB stores: tracks (metadata), blobs (local audio files),
// playlists, kv (settings, stats events, lyrics cache).
// Falls back to localStorage metadata if IndexedDB is unavailable.

const DB_NAME = 'keio-music';
const DB_VERSION = 1;
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
      if (!db.objectStoreNames.contains('playlists')) db.createObjectStore('playlists', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export const store = {
  async getAllTracks() { try { return await tx('tracks', 'readonly', (s) => s.getAll()); } catch { return JSON.parse(localStorage.getItem('keio_tracks') || '[]'); } },
  async putTrack(track) {
    const { blob, objectUrl, ...meta } = track;
    try { await tx('tracks', 'readwrite', (s) => s.put(meta)); }
    catch { const all = await this.getAllTracks(); const i = all.findIndex((t) => t.id === meta.id); if (i >= 0) all[i] = meta; else all.push(meta); localStorage.setItem('keio_tracks', JSON.stringify(all)); }
  },
  async deleteTrack(id) {
    try { await tx('tracks', 'readwrite', (s) => s.delete(id)); await tx('blobs', 'readwrite', (s) => s.delete(id)); }
    catch { const all = (await this.getAllTracks()).filter((t) => t.id !== id); localStorage.setItem('keio_tracks', JSON.stringify(all)); }
  },
  async putBlob(id, blob) { return tx('blobs', 'readwrite', (s) => s.put(blob, id)); },
  async getBlob(id) { try { return await tx('blobs', 'readonly', (s) => s.get(id)); } catch { return null; } },
  async getAllPlaylists() { try { return await tx('playlists', 'readonly', (s) => s.getAll()); } catch { return JSON.parse(localStorage.getItem('keio_playlists') || '[]'); } },
  async putPlaylist(pl) { try { await tx('playlists', 'readwrite', (s) => s.put(pl)); } catch { const all = await this.getAllPlaylists(); const i = all.findIndex((p) => p.id === pl.id); if (i >= 0) all[i] = pl; else all.push(pl); localStorage.setItem('keio_playlists', JSON.stringify(all)); } },
  async deletePlaylist(id) { try { await tx('playlists', 'readwrite', (s) => s.delete(id)); } catch { localStorage.setItem('keio_playlists', JSON.stringify((await this.getAllPlaylists()).filter((p) => p.id !== id))); } },
  async kvGet(key, fallback = null) {
    try { const v = await tx('kv', 'readonly', (s) => s.get(key)); return v === undefined ? fallback : v; }
    catch { try { const v = localStorage.getItem('keio_' + key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } }
  },
  async kvSet(key, value) {
    try { await tx('kv', 'readwrite', (s) => s.put(value, key)); }
    catch { try { localStorage.setItem('keio_' + key, JSON.stringify(value)); } catch {} }
  },
};

export const DEFAULT_SETTINGS = {
  accent: '#ffffff',
  theme: 'dark',
  crossfadeSeconds: 4,
  sleepDefaultMinutes: 30,
  romanDefault: false,
  dataLimitMB: 500,
  eqPreset: 'Flat',
  eqBands: [0, 0, 0, 0, 0],
  normalize: false,
  speed: 1,
  keepScreenOn: true,
};

export async function loadSettings() {
  const saved = await store.kvGet('settings', {});
  return { ...DEFAULT_SETTINGS, ...(saved || {}) };
}
export async function saveSettings(settings) { await store.kvSet('settings', settings); }

// Backup round-trip: export object <-> import object (local blobs cannot
// travel in JSON; local tracks export metadata and are marked needsFile).
export function buildBackup({ tracks = [], playlists = [], settings = {}, events = [] }) {
  return {
    app: 'keio-music', version: 1, exportedAt: new Date().toISOString(),
    tracks: tracks.map(({ blob, objectUrl, ...t }) => ({ ...t, needsFile: t.source === 'local' })),
    playlists, settings, events,
  };
}
export function parseBackup(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  if (!data || data.app !== 'keio-music') throw new Error('Not a Keio Music backup file');
  return {
    tracks: Array.isArray(data.tracks) ? data.tracks : [],
    playlists: Array.isArray(data.playlists) ? data.playlists : [],
    settings: data.settings || {},
    events: Array.isArray(data.events) ? data.events : [],
  };
}
