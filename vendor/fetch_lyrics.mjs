#!/usr/bin/env node
// Official Synced & Plain Lyrics Fetcher via LRCLIB (free, no API key, no CAPTCHA)
// Usage: node scripts/fetch_lyrics.mjs "<artist> <song title>" [--start <sec>] [--duration <sec>]
const args = process.argv.slice(2);
let query = '';
let sliceStart = null;
let sliceDur = null;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--start') sliceStart = Number(args[++i]);
  else if (args[i] === '--duration') sliceDur = Number(args[++i]);
  else query += (query ? ' ' : '') + args[i];
}

if (!query) {
  console.error('Usage: node scripts/fetch_lyrics.mjs "<artist> <song>" [--start <sec>] [--duration <sec>]');
  process.exit(2);
}

const url = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
const res = await fetch(url, { headers: { 'User-Agent': 'vscode-lyric-studio/1.0' } });
if (!res.ok) {
  console.error(`LRCLIB HTTP ${res.status}`);
  process.exit(1);
}

const hits = await res.json();
if (!Array.isArray(hits) || hits.length === 0) {
  console.log('NO_LRCLIB_MATCH — fall back to Whisper transcript and verify uncertain words.');
  process.exit(0);
}

// Prefer best synced match
const best = hits.find(h => h.syncedLyrics) || hits[0];
console.log(`=== OFFICIAL LYRICS (LRCLIB) ===`);
console.log(`Track: ${best.trackName} — ${best.artistName} (${best.duration}s) | synced: ${!!best.syncedLyrics}`);
console.log('');

if (best.syncedLyrics) {
  const lines = best.syncedLyrics.split('\n');
  for (const line of lines) {
    const m = line.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
    if (!m) continue;
    const sec = Number(m[1]) * 60 + Number(m[2]);
    const text = m[3].trim();
    if (!text) continue;
    if (sliceStart !== null) {
      const end = sliceStart + (sliceDur ?? 40);
      if (sec < sliceStart - 2.0 || sec > end + 1.5) continue;
      const rel = (sec - sliceStart).toFixed(2).padStart(6, ' ');
      console.log(`[src ${sec.toFixed(2).padStart(6, ' ')}s | clip ${rel}s]  ${text}`);
    } else {
      console.log(`[${sec.toFixed(2).padStart(6, ' ')}s]  ${text}`);
    }
  }
} else if (best.plainLyrics) {
  console.log(best.plainLyrics);
}
