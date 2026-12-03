import test from 'node:test';
import assert from 'node:assert/strict';
import { generateOptions, scoreAnswer, quizGrade } from '../js/quiz.js';
import { streakFromDays, summarize, dataUsage, estimateMB } from '../js/stats.js';
import { findDuplicates, duplicateCleanupPlan, normalizeKey, searchTracks } from '../js/library.js';
import { parseYouTubeId } from '../js/youtube.js';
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

import { isRemoteUrl } from '../js/player.js';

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
  assert.ok(decodeURIComponent(a).includes('>A</text>'));
});
