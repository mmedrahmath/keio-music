// Keio Music — built-in demo tracks and public radio (original code).
// Demo MP3s are SoundHelix public samples. Radio uses public SomaFM streams.

export const DEMO_TRACKS = Array.from({ length: 8 }, (_, i) => ({
  id: `demo_${i + 1}`,
  title: `SoundHelix Song ${i + 1}`,
  artist: 'SoundHelix (Demo)',
  album: 'Free Demo Library',
  source: 'demo',
  url: `https://www.soundhelix.com/examples/mp3/SoundHelix-Song-${i + 1}.mp3`,
  bitrateKbps: 128,
  art: '',
  favorite: false,
  playCount: 0,
  createdAt: 0,
}));

export const RADIO_STATIONS = [
  { id: 'radio_groovesalad', title: 'Groove Salad', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/groovesalad-128-mp3', bitrateKbps: 128, art: '' },
  { id: 'radio_dronezone', title: 'Drone Zone', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/dronezone-128-mp3', bitrateKbps: 128, art: '' },
  { id: 'radio_lush', title: 'Lush', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/lush-128-mp3', bitrateKbps: 128, art: '' },
  { id: 'radio_sonicuniverse', title: 'Sonic Universe', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/sonicuniverse-128-mp3', bitrateKbps: 128, art: '' },
  { id: 'radio_secretagent', title: 'Secret Agent', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/secretagent-128-mp3', bitrateKbps: 128, art: '' },
  { id: 'radio_illinois', title: 'Illinois Street Lounge', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/illstreet-128-mp3', bitrateKbps: 128, art: '' },
  { id: 'radio_deepspaceone', title: 'Deep Space One', artist: 'SomaFM', source: 'radio', streamUrl: 'https://ice1.somafm.com/deepspaceone-128-mp3', bitrateKbps: 128, art: '' },
  { id: 'radio_paradise', title: 'Radio Paradise', artist: 'Radio Paradise', source: 'radio', streamUrl: 'https://stream.radioparadise.com/mp3-192', bitrateKbps: 192, art: '' },
];
