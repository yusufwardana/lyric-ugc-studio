#!/usr/bin/env node
// Official synced lyrics fetcher via LRCLIB (free, no API key, no CAPTCHA).
// Usage: node vendor/fetch_lyrics.mjs "<artist> <song>" [--id N] [--duration S]
//                                      [--start S] [--duration-clip S] [--json]
// Pencarian memakai peringkat yang sama dengan server/ugc.mjs: hanya track
// dengan lirik synced, judul/artis dicocokkan per token, durasi ikut dinilai.
import { resolveLyrics, describeTrack, searchLrclib, rankTracks } from '../scripts/lrclib.mjs';

const args = process.argv.slice(2);
let query = '';
let id = null;
let expectedDuration = null;
let sliceStart = null;
let sliceDur = null;
let asJson = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--start') sliceStart = Number(args[++i]);
  else if (args[i] === '--duration') sliceDur = Number(args[++i]);
  else if (args[i] === '--clip-duration') sliceDur = Number(args[++i]);
  else if (args[i] === '--track-duration') expectedDuration = Number(args[++i]);
  else if (args[i] === '--id') id = Number(args[++i]);
  else if (args[i] === '--json') asJson = true;
  else query += (query ? ' ' : '') + args[i];
}

if (!query && !id) {
  console.error('Usage: node vendor/fetch_lyrics.mjs "<artist> <song>" [--id N] [--track-duration S] [--start S] [--clip-duration S] [--json]');
  process.exit(2);
}

let resolved;
try {
  // Pemisah "Artist - Title" sama seperti ugc.mjs; tanpa pemisah -> seluruh
  // query dianggap judul (artis tidak diwajibkan cocok).
  const dash = query.indexOf(' - ');
  let artist = '', title = query;
  if (dash > 0) { artist = query.slice(0, dash).trim(); title = query.slice(dash + 3).trim(); }
  resolved = await resolveLyrics({ artist, title, id, expectedDuration });
} catch (error) {
  console.error(`LRCLIB error: ${error.message}`);
  process.exit(1);
}

if (asJson) {
  console.log(JSON.stringify({
    ok: resolved.ok,
    track: resolved.track,
    score: resolved.score,
    reason: resolved.reason,
    candidates: resolved.candidates.map((entry) => ({
      id: entry.track.id, trackName: entry.track.trackName, artistName: entry.track.artistName,
      albumName: entry.track.albumName, duration: entry.track.duration, score: entry.score,
    })),
    lyrics: resolved.lines,
  }));
  process.exit(0);
}

if (!resolved.ok) {
  console.log('NO_LRCLIB_MATCH — tidak ada lirik synced yang cocok; fall back to Whisper transcript and verify uncertain words.');
  for (const entry of resolved.candidates.slice(0, 3)) console.log(`  kandidat: ${describeTrack(entry.track)} (skor ${entry.score})`);
  process.exit(0);
}

const { track } = resolved;
console.log('=== OFFICIAL LYRICS (LRCLIB) ===');
console.log(`Track: ${track.trackName} — ${track.artistName} (${track.duration}s) | synced: true${resolved.score != null ? ' | skor: ' + resolved.score : ''}`);
console.log('');

for (const line of resolved.lines) {
  if (sliceStart !== null) {
    const end = sliceStart + (sliceDur ?? 40);
    if (line.src < sliceStart - 2.0 || line.src > end + 1.5) continue;
    const rel = (line.src - sliceStart).toFixed(2).padStart(6, ' ');
    console.log(`[src ${line.src.toFixed(2).padStart(6, ' ')}s | clip ${rel}s]  ${line.text}`);
  } else {
    console.log(`[${line.src.toFixed(2).padStart(6, ' ')}s]  ${line.text}`);
  }
}

// Ekspor daftar kandidat mentah untuk debugging manual.
if (args.includes('--list')) {
  const tracks = await searchLrclib(query);
  const ranked = rankTracks(tracks, { query });
  for (const entry of ranked.slice(0, 10)) {
    console.log(`# ${describeTrack(entry.track)} | skor ${entry.score} | ${entry.acceptable ? 'OK' : 'tolak'}`);
  }
}
