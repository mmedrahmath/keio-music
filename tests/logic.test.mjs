import test from 'node:test';
import assert from 'node:assert/strict';
import { generateOptions, scoreAnswer, quizGrade } from '../js/quiz.js';
import { streakFromDays, summarize, dataUsage, estimateMB } from '../js/stats.js';
import { findDuplicates, duplicateCleanupPlan, normalizeKey, searchTracks } from '../js/library.js';
import { parseYouTubeId, decodeEntities, parseIsoDuration, ytSearchErrorKind, searchYouTube } from '../js/youtube.js';

test('YouTube search helpers: entities, durations, error kinds', () => {
  assert.equal(decodeEntities('Mere Rashke Qamar &amp; More &#39;Live&#39;'), "Mere Rashke Qamar & More 'Live'");
  assert.equal(decodeEntities('A &quot;B&quot; &#x2764;'), 'A "B" ❤');
  assert.equal(parseIsoDuration('PT3M25S'), 205);
  assert.equal(parseIsoDuration('PT1H2M3S'), 3723);
  assert.equal(parseIsoDuration('PT45S'), 45);
  assert.equal(parseIsoDuration(''), 0);
  assert.equal(ytSearchErrorKind(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }), 'quota');
  assert.equal(ytSearchErrorKind(403, { error: { errors: [{ reason: 'dailyLimitExceeded' }] } }), 'quota');
  assert.equal(ytSearchErrorKind(400, { error: { errors: [{ reason: 'keyInvalid' }] } }), 'key');
  assert.equal(ytSearchErrorKind(500, null), 'http');
});

test('YouTube search maps results, batches durations, and surfaces quota errors', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/search?')) return { ok: true, status: 200, json: async () => ({ items: [
      { id: { videoId: 'abc12345678' }, snippet: { title: 'Song &amp; Dance', channelTitle: 'Chan &lt;One&gt;', thumbnails: { high: { url: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg' } } } },
      { id: { videoId: 'xyz98765432' }, snippet: { title: 'Second', channelTitle: 'Two', thumbnails: {} } },
    ] }) };
    return { ok: true, status: 200, json: async () => ({ items: [
      { id: 'abc12345678', contentDetails: { duration: 'PT3M25S' } },
      { id: 'xyz98765432', contentDetails: { duration: 'PT45S' } },
    ] }) };
  };
  const out = await searchYouTube('test query', { fetchImpl, apiKey: 'TESTKEY' });
  assert.equal(out.length, 2);
  assert.equal(out[0].title, 'Song & Dance');
  assert.equal(out[0].channel, 'Chan <One>');
  assert.equal(out[0].duration, 205);
  assert.equal(out[1].duration, 45);
  assert.ok(calls[0].includes('videoCategoryId=10'));
  assert.ok(calls[1].includes('videos?part=contentDetails'));
  // cached: second call makes no new requests
  const before = calls.length;
  await searchYouTube('test query', { fetchImpl, apiKey: 'TESTKEY' });
  assert.equal(calls.length, before);
  // quota path
  const quotaFetch = async () => ({ ok: false, status: 403, json: async () => ({ error: { errors: [{ reason: 'quotaExceeded' }] } }) });
  await assert.rejects(() => searchYouTube('quota query', { fetchImpl: quotaFetch, apiKey: 'TESTKEY' }), (e) => e.kind === 'quota');
  // network path
  const netFetch = async () => { throw new Error('down'); };
  await assert.rejects(() => searchYouTube('net query', { fetchImpl: netFetch, apiKey: 'TESTKEY' }), (e) => e.kind === 'network');
});
import { parseLrc, activeLineIndex } from '../js/lyrics.js';

const tracks = [
  { id: '1', title: 'Alpha', artist: 'Asha', source: 'demo' },
  { id: '2', title: 'Beta', artist: 'Bala', source: 'demo' },
  { id: '3', title: 'Gamma', artist: 'Cira', source: 'local' },
  { id: '4', title: 'Delta', artist: 'Dev', source: 'local' },
  { id: '5', title: 'Alpha', artist: 'Asha', source: 'local' },
];

function seededRng(seed = 42) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

test('quiz options contain correct answer once with unique titles', () => {
  const opts = generateOptions(tracks, '1', seededRng());
  assert.equal(opts.length, 4);
  assert.equal(opts.filter((o) => o.correct).length, 1);
  assert.equal(new Set(opts.map((o) => o.title.toLowerCase())).size, 4);
});

test('quiz scoring rewards speed and streak', () => {
  assert.equal(scoreAnswer({ correct: false, secondsLeft: 10 }), 0);
  assert.ok(scoreAnswer({ correct: true, secondsLeft: 15, streak: 2 }) > scoreAnswer({ correct: true, secondsLeft: 0, streak: 0 }));
  assert.equal(quizGrade(1700, 10), 'Music Master');
});

test('streak calculation', () => {
  const days = new Set(['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.equal(streakFromDays(days, '2026-12-03'), 3);
  assert.equal(streakFromDays(days, '2026-12-04'), 3); // yesterday keeps streak alive
  assert.equal(streakFromDays(days, '2026-12-06'), 0);
  assert.equal(streakFromDays(new Set(['2026-12-03']), '2026-12-03'), 1);
});

test('stats summary and data usage', () => {
  const events = [
    { trackId: '1', title: 'Alpha', artist: 'Asha', seconds: 600, day: '2026-12-03', source: 'demo', bitrateKbps: 128 },
    { trackId: '3', title: 'Gamma', artist: 'Cira', seconds: 300, day: '2026-12-03', source: 'local', bitrateKbps: 0 },
    { trackId: '1', title: 'Alpha', artist: 'Asha', seconds: 120, day: '2026-12-02', source: 'demo', bitrateKbps: 128 },
  ];
  const s = summarize(events, new Date(2026, 11, 3));
  assert.equal(s.minutesToday, 15);
  assert.equal(s.topSongs[0].title, 'Alpha');
  assert.equal(s.streak, 2);
  assert.equal(estimateMB(128, 60), 0.9375);
  const du = dataUsage(events, new Date(2026, 11, 3));
  assert.equal(du.todayMB, 9.4); // 600s demo only; local counts 0
});

test('duplicate detection and cleanup plan', () => {
  assert.equal(normalizeKey('Alpha (Official Video)', 'Asha'), normalizeKey('alpha', 'asha'));
  const groups = findDuplicates(tracks);
  assert.equal(groups.length, 1);
  const plan = duplicateCleanupPlan(tracks);
  assert.deepEqual(plan.removeIds, ['5']);
});

test('search filter and YouTube ID parsing', () => {
  assert.equal(searchTracks(tracks, 'asha').length, 2);
  assert.equal(searchTracks(tracks, '', 'local').length, 3);
  assert.equal(parseYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('https://youtu.be/dQw4w9WgXcQ?t=4'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeId('not a link'), null);
});

test('LRC parsing and active line', () => {
  const lines = parseLrc('[00:01.00]First\n[00:05.50]Second\nplain');
  assert.equal(lines[0].text, 'First');
  assert.equal(activeLineIndex(lines, 6), 1);
  assert.equal(activeLineIndex(lines, 0), -1);
});

import { isRemoteUrl, alternateRadioUrl } from '../js/player.js';

test('radio retry rotates SomaFM mirrors and cache-busts other hosts', () => {
  assert.equal(alternateRadioUrl('https://ice1.somafm.com/groovesalad-128-mp3'), 'https://ice2.somafm.com/groovesalad-128-mp3');
  assert.equal(alternateRadioUrl('https://ice2.somafm.com/dronezone-128-mp3'), 'https://ice3.somafm.com/dronezone-128-mp3');
  assert.equal(alternateRadioUrl('https://ice3.somafm.com/lush-128-mp3'), 'https://ice1.somafm.com/lush-128-mp3');
  assert.equal(alternateRadioUrl('https://stream.radioparadise.com/mp3-192'), 'https://stream.radioparadise.com/mp3-192?keioRetry=1');
  assert.equal(alternateRadioUrl('https://example.com/s?x=1'), 'https://example.com/s?x=1&keioRetry=1');
  assert.equal(alternateRadioUrl(''), null);
  assert.equal(alternateRadioUrl(null), null);
});

test('remote URL routing: cross-origin http(s) uses plain element path', () => {
  const origin = 'https://mmedrahmath.github.io';
  assert.equal(isRemoteUrl('https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3', origin), true);
  assert.equal(isRemoteUrl('http://example.com/a.mp3', origin), true);
  assert.equal(isRemoteUrl('blob:https://mmedrahmath.github.io/1234', origin), false);
  assert.equal(isRemoteUrl('data:audio/mpeg;base64,AAAA', origin), false);
  assert.equal(isRemoteUrl('https://mmedrahmath.github.io/keio-music/song.mp3', origin), false);
  assert.equal(isRemoteUrl('/keio-music/song.mp3', origin), false);
  assert.equal(isRemoteUrl('', origin), false);
  assert.equal(isRemoteUrl(null, origin), false);
});

import { coverArt } from '../js/library.js';

test('generated cover art is deterministic and track-specific', () => {
  const a = coverArt({ title: 'Alpha', artist: 'Asha' });
  const b = coverArt({ title: 'Alpha', artist: 'Asha' });
  const c = coverArt({ title: 'Beta', artist: 'Bala' });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(a.startsWith('data:image/svg+xml,'));
  assert.ok(decodeURIComponent(a).includes('>Alpha</text>'));
  assert.ok(decodeURIComponent(a).includes('ASHA'));
  assert.ok(!decodeURIComponent(a).includes("font-size='46'"));
});
