import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import {
  parseSyncedLyrics, tokenCoverage, rankTracks, resolveLyrics, normalizeText,
} from '../scripts/lrclib.mjs';

const track = (overrides) => ({
  id: 1, trackName: 'Sinarengan', artistName: 'Denny Caknan', albumName: 'Album',
  duration: 200, instrumental: false, plainLyrics: 'a', syncedLyrics: '[00:10.00] baris satu\n[00:20.50] baris dua',
  ...overrides,
});

test('parseSyncedLyrics reads hundredths, seconds and multiple stamps per line', () => {
  const lines = parseSyncedLyrics('[00:01.50] satu\n[01:02.25][02:03.75] dua\n[00:05:10] tiga\nno stamp');
  assert.deepEqual(lines, [
    { src: 1.5, text: 'satu' },
    { src: 5.1, text: 'tiga' },
    { src: 62.25, text: 'dua' },
    { src: 123.75, text: 'dua' },
  ]);
});

test('tokenCoverage tolerates free text but separates different titles', () => {
  assert.equal(tokenCoverage('Sinarengan', 'Sinarengan'), 1);
  assert.ok(tokenCoverage('Denny Caknan Sinarengan', 'Sinarengan') >= 0.5);
  assert.equal(tokenCoverage('Cinta', 'Benci'), 0);
  assert.equal(normalizeText('Denny Caknan - Sinarengan (Official Audio)'), 'denny caknan sinarengan');
});

test('rankTracks prefers the studio version whose duration matches, and drops plain-only tracks', () => {
  const ranked = rankTracks([
    track({ id: 1, duration: 200 }),
    track({ id: 2, duration: 262, trackName: 'Sinarengan (Live)' }),
    track({ id: 3, artistName: 'Band Lain', duration: 200 }),
    track({ id: 4, syncedLyrics: null }),
  ], { artist: 'Denny Caknan', title: 'Sinarengan', expectedDuration: 200 });
  assert.deepEqual(ranked.filter((entry) => entry.acceptable).map((entry) => entry.track.id), [1]);
  assert.ok(ranked[0].acceptable);
});

test('rankTracks rejects an unrelated artist even when the title matches', () => {
  const ranked = rankTracks([track({ artistName: 'Other Band' })], { artist: 'Denny Caknan', title: 'Sinarengan' });
  assert.equal(ranked.length, 0);
});

test('rankTracks drops LRCLIB entries with swapped YouTube metadata', () => {
  const ranked = rankTracks([
    track({ id: 1, trackName: 'Shakira', artistName: "Hips Don't Lie (Official 4K Video) ft. Wyclef Jean" }),
    track({ id: 2, trackName: "Hips Don't Lie", artistName: 'Shakira' }),
  ], { query: 'shakira hips dont lie' });
  assert.deepEqual(ranked.map((entry) => entry.track.id), [2]);
});

test('rankTracks merges near-identical durations, keeps distinct versions and drops broken durations', () => {
  const ranked = rankTracks([
    track({ id: 1, duration: 218 }),
    track({ id: 2, duration: 219 }),
    track({ id: 3, duration: 250 }),
    track({ id: 4, duration: 2 }),
  ], { query: 'sinarengan' });
  assert.deepEqual(ranked.map((entry) => Math.round(Number(entry.track.duration))), [219, 250]);
});

test('resolveLyrics uses the LRCLIB search result when no id is given', async (t) => {
  const stub = http.createServer((req, res) => {
    assert.match(req.url, /^\/api\/search\?q=/);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify([
      track({ id: 1 }),
      track({ id: 2, artistName: 'Band Lain' }),
      track({ id: 3, syncedLyrics: null }),
    ]));
  });
  stub.listen(0, '127.0.0.1');
  await once(stub, 'listening');
  t.after(() => new Promise((resolve) => stub.close(resolve)));
  process.env.LRCLIB_BASE = 'http://127.0.0.1:' + stub.address().port;

  const resolved = await resolveLyrics({ artist: 'Denny Caknan', title: 'Sinarengan', expectedDuration: 200 });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.track.id, 1);
  assert.equal(resolved.lines.length, 2);
});

test('resolveLyrics returns candidates instead of a wrong match', async (t) => {
  const stub = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify([track({ artistName: 'Band Lain' }), track({ id: 9, syncedLyrics: null })]));
  });
  stub.listen(0, '127.0.0.1');
  await once(stub, 'listening');
  t.after(() => new Promise((resolve) => stub.close(resolve)));
  process.env.LRCLIB_BASE = 'http://127.0.0.1:' + stub.address().port;

  const resolved = await resolveLyrics({ artist: 'Denny Caknan', title: 'Sinarengan', expectedDuration: 200 });
  assert.equal(resolved.ok, false);
  assert.equal(resolved.lines.length, 0);
  assert.equal(resolved.candidates.length, 0);
});
