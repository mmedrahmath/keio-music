// Keio Music — built-in demo tracks and public radio (original code).
// Demo MP3s are SoundHelix public samples. Radio uses public SomaFM streams.
// Artwork: curated Unsplash photos (images.unsplash.com CDN). Every URL was
// verified to return 200; the app falls back to generated covers if one fails.

const U = (id) => `https://images.unsplash.com/${id}?w=600&q=80&auto=format&fit=crop`;

const DEMO_ART = [
  'photo-1493225457124-a3eb161ffa5f', // performer on stage
  'photo-1511671782779-c97d3d27a1d4', // vintage microphone
  'photo-1514525253161-7a46d19cd819', // stage lasers
  'photo-1511379938547-c1f69419868d', // guitars & piano room
  'photo-1483412033650-1015ddeb83d1', // vinyl records
  'photo-1470225620780-dba8ba36b745', // DJ decks
  'photo-1415201364774-f6f0bb35f28f', // saxophone
  'photo-1505740420928-5e560c06d30e', // headphones on yellow
];

export const DEMO_TRACKS = Array.from({ length: 8 }, (_, i) => ({
  id: `demo_${i + 1}`,
  title: `SoundHelix Song ${i + 1}`,
  artist: 'SoundHelix (Demo)',
  album: 'Free Demo Library',
  source: 'demo',
  url: `https://www.soundhelix.com/examples/mp3/SoundHelix-Song-${i + 1}.mp3`,
  bitrateKbps: 128,
  art: U(DEMO_ART[i]),
  favorite: false,
  playCount: 0,
  createdAt: 0,
}));

export const RADIO_STATIONS = [
  { id: 'radio_groovesalad', title: 'Groove Salad', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/groovesalad-128-mp3', bitrateKbps: 128, art: U('photo-1470071459604-3b5ec3a7fe05') },
  { id: 'radio_dronezone', title: 'Drone Zone', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/dronezone-128-mp3', bitrateKbps: 128, art: U('photo-1419242902214-272b3f66ee7a') },
  { id: 'radio_lush', title: 'Lush', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/lush-128-mp3', bitrateKbps: 128, art: U('photo-1490750967868-88aa4486c946') },
  { id: 'radio_sonicuniverse', title: 'Sonic Universe', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/sonicuniverse-128-mp3', bitrateKbps: 128, art: U('photo-1451187580459-43490279c0fa') },
  { id: 'radio_secretagent', title: 'Secret Agent', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/secretagent-128-mp3', bitrateKbps: 128, art: U('photo-1477959858617-67f85cf4f1df') },
  { id: 'radio_illinois', title: 'Illinois Street Lounge', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/illstreet-128-mp3', bitrateKbps: 128, art: U('photo-1514933651103-005eec06c04b') },
  { id: 'radio_deepspaceone', title: 'Deep Space One', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/deepspaceone-128-mp3', bitrateKbps: 128, art: U('photo-1462331940025-496dfbfc7564') },
  { id: 'radio_paradise', title: 'Radio Paradise', artist: 'Radio Paradise', source: 'radio', streamUrl: 'https://stream.radioparadise.com/mp3-192', bitrateKbps: 192, art: U('photo-1507525428034-b723cf961d3e') },
];
