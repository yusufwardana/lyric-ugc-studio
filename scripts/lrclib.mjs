// LRCLIB-only track search + synced-lyrics matching.
//
// Dipakai oleh server (GET /api/lrclib/search) dan ugc.mjs (langkah 2) supaya
// hasil pencarian, pemilihan lagu, dan lirik memakai SATU aturan penilaian:
//   - hanya track yang punya syncedLyrics yang dianggap "tersedia";
//   - judul/artis dibandingkan dengan token (bukan substring mentah);
//   - durasi track dipakai untuk memilih versi yang benar (studio vs live);
//   - versi live/remix/cover/sped-up diberi penalti bila tidak diminta.
//
// Base URL bisa dioverride lewat LRCLIB_BASE (dipakai test dengan stub lokal).
const DEFAULT_BASE = 'https://lrclib.net';
const USER_AGENT = 'lyric-ugc-studio/1.0 (https://github.com/adityaputrabramasta/vscode-lyric-studio)';
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map();

export function lrclibBase() {
  return (process.env.LRCLIB_BASE || DEFAULT_BASE).replace(/\/+$/, '');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Kata yang tidak membedakan lagu (dibuang dari perbandingan).
const NOISE = new Set([
  'official', 'audio', 'video', 'lyric', 'lyrics', 'visualizer', 'visualiser',
  'mv', 'hq', 'hd', '4k', '8k', 'music', 'full',
]);

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['\u2019`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token && !NOISE.has(token))
    .join(' ');
}

function tokenSet(value) {
  const text = normalizeText(value);
  return new Set(text ? text.split(' ') : []);
}

// F1 dari irisan token query vs kandidat. Contoh:
//   "sinarengan" vs "sinarengan"               -> 1
//   "denny caknan sinarengan" vs "sinarengan"  -> 0.5 (cukup untuk query bebas)
//   "cinta" vs "cinta terlarang"               -> 0.67
export function tokenCoverage(query, candidate) {
  const a = tokenSet(query);
  const b = tokenSet(candidate);
  if (!a.size || !b.size) return 0;
  if (normalizeText(query) === normalizeText(candidate)) return 1;
  let matched = 0;
  for (const token of a) if (b.has(token)) matched++;
  if (!matched) return 0;
  const precision = matched / a.size;
  const recall = matched / b.size;
  return (2 * precision * recall) / (precision + recall);
}

// Presisi token query: berapa persen kata query yang muncul di kandidat.
// Cocok untuk judul video YouTube yang panjang (judul resmi + kanal), di mana
// F1 akan menghukum kandidat yang benar hanya karena banyak kata tambahan.
export function queryPrecision(query, candidate) {
  const a = tokenSet(query);
  const b = tokenSet(candidate);
  if (!a.size || !b.size) return 0;
  let matched = 0;
  for (const token of a) if (b.has(token)) matched++;
  return matched / a.size;
}

const VERSION_MARKERS = [
  ['live', /\blive\b/i],
  ['remix', /\bremix\b|\brmx\b/i],
  ['acoustic', /\bacoustic\b/i],
  ['cover', /\bcover\b/i],
  ['instrumental', /\binstrumental\b|\bkaraoke\b/i],
  ['sped', /\bsped[\s-]*up\b|\bslowed\b|\bnightcore\b|\breverb\b/i],
];

function markers(text) {
  const found = new Set();
  for (const [name, pattern] of VERSION_MARKERS) if (pattern.test(String(text || ''))) found.add(name);
  return found;
}

export function versionPenalty(query, candidate) {
  const wanted = markers(query);
  const got = markers(candidate);
  let penalty = 0;
  // Kandidat versi lain (live/remix/cover) padahal user minta versi studio.
  for (const name of got) if (!wanted.has(name)) penalty -= 40;
  // User mencari versi khusus tapi kandidatnya versi studio.
  for (const name of wanted) if (!got.has(name)) penalty -= 15;
  return penalty;
}

export function splitQuery(query) {
  const text = String(query || '').trim();
  const dash = text.indexOf(' - ');
  if (dash > 0) return { artist: text.slice(0, dash).trim(), title: text.slice(dash + 3).trim() };
  return { artist: '', title: text };
}

function validTrack(track) {
  return !!track && typeof track === 'object' && track.trackName && typeof track.trackName === 'string';
}

// Sebagian entri LRCLIB punya metadata tertukar (trackName = artis,
// artistName = judul video YouTube). Buang yang artistName-nya jelas berisi
// embel-embel video resmi — lebih baik tidak tampil daripada salah pilih.
function plausibleTrack(track) {
  const artist = String(track.artistName || '').trim();
  const title = String(track.trackName || '').trim();
  if (!artist || !title) return false;
  if (!normalizeText(title)) return false;
  if (artist.length > 80) return false;
  if (/official\s+(music\s+)?video|official\s+audio|\(official|\[official|lyric\s+video|visuali[sz]er|remaster(ed)?\s+\d{4}/i.test(artist)) return false;
  return true;
}

// Query bebas tanpa pemisah " - " tidak diketahui mana artis mana judul.
// Coba seluruh kemungkinan pemisahan (artis dulu / judul dulu) dan ambil
// susunan yang paling cocok untuk kandidat ini.
function bestAlignment(query, candidate) {
  const tokens = normalizeText(query).split(' ').filter(Boolean);
  if (!tokens.length) return null;
  let best = null;
  const consider = (artistText, titleText) => {
    if (!titleText) return;
    const titleCoverage = tokenCoverage(titleText, candidate.trackName);
    const artistCoverage = artistText ? tokenCoverage(artistText, candidate.artistName) : null;
    const valid = artistText ? titleCoverage >= 0.5 && artistCoverage >= 0.2 : titleCoverage >= 0.65;
    if (!valid) return;
    const base = artistText ? 60 * titleCoverage + 40 * artistCoverage : 85 * titleCoverage;
    if (!best || base > best.base) best = { titleCoverage, artistCoverage, base };
  };
  consider('', query);
  for (let split = 1; split < tokens.length; split++) {
    const left = tokens.slice(0, split).join(' ');
    const right = tokens.slice(split).join(' ');
    consider(left, right);
    consider(right, left);
  }
  return best;
}

// Urutkan kandidat. Hanya hasil yang acceptable yang boleh dipakai sebagai lirik.
export function rankTracks(tracks, { artist = '', title = '', query = '', expectedDuration = null } = {}) {
  if (!title && query) ({ artist, title } = splitQuery(query));
  const asked = [artist, title].filter(Boolean).join(' ');
  const expected = Number.isFinite(Number(expectedDuration)) && Number(expectedDuration) > 0 ? Number(expectedDuration) : null;
  const ranked = [];

  for (const [index, track] of (Array.isArray(tracks) ? tracks : []).entries()) {
    if (!validTrack(track) || track.instrumental) continue;
    if (!plausibleTrack(track)) continue;
    if (!track.syncedLyrics) continue; // hanya lirik synced yang bisa dipakai

    let titleCoverage;
    let artistCoverage;
    let base;
    if (artist) {
      titleCoverage = tokenCoverage(title, track.trackName);
      artistCoverage = tokenCoverage(artist, track.artistName);
      if (titleCoverage < 0.5 || artistCoverage < 0.2) continue;
      base = 60 * titleCoverage + 40 * artistCoverage;
    } else {
      const alignment = bestAlignment(query || title, track);
      if (!alignment) continue;
      ({ titleCoverage, artistCoverage, base } = alignment);
    }

    const trackDuration = Number(track.duration);
    if (Number.isFinite(trackDuration) && trackDuration > 0 && trackDuration < 20) continue; // metadata rusak / bukan lagu
    let score = base;
    score += 10; // synced
    let durationDelta = null;
    if (expected && Number.isFinite(trackDuration) && trackDuration > 0) {
      durationDelta = Math.abs(trackDuration - expected);
      score += durationDelta <= 2 ? 20 : durationDelta <= 5 ? 14 : durationDelta <= 10 ? 8 : durationDelta <= 20 ? 2 : durationDelta <= 30 ? -10 : -35;
    }
    score += versionPenalty(asked, `${track.trackName} ${track.albumName || ''}`);

    const entry = { track, index, score: Math.round(score), titleCoverage, artistCoverage, durationDelta };
    entry.acceptable = score >= 55 && (!expected || durationDelta === null || durationDelta <= 40);
    ranked.push(entry);
  }

  // Dedupe: entri yang benar-benar sama (album single/kompilasi) digabung.
  // Versi dengan durasi yang berdekatan (selisih <= 12 dtk) dianggap metadata
  // kembar dan diwakili satu entri; versi yang benar-benar berbeda (radio edit,
  // live, extended) tetap muncul supaya user bisa memilih.
  const groups = new Map();
  for (const entry of ranked) {
    const key = normalizeText(entry.track.trackName) + '|' + normalizeText(entry.track.artistName);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const kept = [];
  for (const group of groups.values()) {
    group.sort((a, b) => (Number(a.track.duration) || 0) - (Number(b.track.duration) || 0) || a.index - b.index);
    let cluster = [];
    let anchor = null;
    const flush = () => {
      if (!cluster.length) return;
      const durations = cluster.map((entry) => Number(entry.track.duration)).filter((duration) => duration > 0).sort((a, b) => a - b);
      const median = durations.length ? durations[Math.floor(durations.length / 2)] : 0;
      const representative = [...cluster].sort((a, b) => b.score - a.score
        || Math.abs((Number(a.track.duration) || 0) - median) - Math.abs((Number(b.track.duration) || 0) - median)
        || a.index - b.index)[0];
      representative.clusterSize = cluster.length;
      kept.push(representative);
      cluster = [];
      anchor = null;
    };
    for (const entry of group) {
      const duration = Number(entry.track.duration) || 0;
      if (cluster.length && anchor !== null && Math.abs(duration - anchor) > 12) flush();
      if (!cluster.length) anchor = duration;
      cluster.push(entry);
    }
    flush();
  }
  // Skor sama -> durasi yang paling banyak disepakati entri LRCLIB lebih dulu,
  // lalu urutan relevansi LRCLIB.
  return kept.sort((a, b) => b.score - a.score || (b.clusterSize || 1) - (a.clusterSize || 1) || a.index - b.index);
}

async function getJson(url) {
  const cached = cache.get(url);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 404) {
        cache.set(url, { at: Date.now(), value: null });
        return null;
      }
      if (!res.ok) throw new Error(`LRCLIB HTTP ${res.status}`);
      const value = await res.json();
      cache.set(url, { at: Date.now(), value });
      return value;
    } catch (error) {
      lastError = error;
      if (attempt < 2) await sleep(400 * (attempt + 1));
    }
  }
  throw lastError;
}

export async function searchLrclib(query, { limit = 40 } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const data = await getJson(`${lrclibBase()}/api/search?q=${encodeURIComponent(q)}`);
  if (!Array.isArray(data)) return [];
  return data.filter(validTrack).slice(0, Math.max(1, limit));
}

export async function getTrackById(id) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  const track = await getJson(`${lrclibBase()}/api/get/${numeric}`);
  return validTrack(track) ? track : null;
}

// "[00:12.34] teks" (bisa beberapa timestamp per baris) -> [{src, text}]
export function parseSyncedLyrics(lrc) {
  const lines = [];
  for (const raw of String(lrc || '').split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) continue;
    for (const match of stamps) {
      const fraction = match[3] ? Number('0.' + match[3]) : 0;
      const src = Number((Number(match[1]) * 60 + Number(match[2]) + fraction).toFixed(2));
      lines.push({ src, text });
    }
  }
  return lines.sort((a, b) => a.src - b.src);
}

// LRCLIB kadang menyimpan string "null"/"none" sebagai album.
export function cleanAlbum(value) {
  const text = String(value ?? '').trim();
  return /^(null|undefined|unknown|none|-)$/i.test(text) ? '' : text;
}

export function describeTrack(track) {
  if (!track) return '';
  const album = cleanAlbum(track.albumName);
  const duration = Number(track.duration);
  const clock = Number.isFinite(duration)
    ? Math.floor(duration / 60) + ':' + String(Math.round(duration % 60)).padStart(2, '0')
    : '?';
  return `${track.trackName} — ${track.artistName}${album ? ' (' + album + ')' : ''} · ${clock}`;
}

// Cari lirik synced untuk satu lagu. `id` (hasil pilihan user di UI) menang.
export async function resolveLyrics({ artist = '', title = '', id = null, expectedDuration = null } = {}) {
  if (id) {
    const track = await getTrackById(id);
    if (track && track.syncedLyrics) {
      const lines = parseSyncedLyrics(track.syncedLyrics);
      if (lines.length) return { ok: true, track, lines, score: null, candidates: [], reason: 'LRCLIB id ' + track.id };
    }
  }

  const query = [artist, title].filter(Boolean).join(' ') || title;
  const tracks = query ? await searchLrclib(query) : [];
  const ranked = rankTracks(tracks, { artist, title, expectedDuration });
  const best = ranked.find((entry) => entry.acceptable);
  if (best) {
    return {
      ok: true,
      track: best.track,
      lines: parseSyncedLyrics(best.track.syncedLyrics),
      score: best.score,
      candidates: ranked.slice(0, 5),
      reason: `cocok skor ${best.score}`,
    };
  }
  return {
    ok: false,
    track: null,
    lines: [],
    score: null,
    candidates: ranked.slice(0, 5),
    reason: tracks.length ? 'tidak ada hasil yang cocok' : 'tidak ada hasil di LRCLIB',
  };
}
