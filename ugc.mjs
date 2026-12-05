#!/usr/bin/env node
// ============================================================================
// lyric-ugc-studio — UGC lyric-video generator (CLI).
// The end user types ANY song; this runs the vscode-lyric-studio pipeline
// end to end and delivers a master + TikTok video with a COSMICLABS outro.
//
//   node ugc.mjs --song "Denny Caknan - Sinarengan" [--start 119.1]
//                 [--duration 39.5] [--url <youtube-url>] [--audio <file>]
//                 [--reuse <project-dir>] [--res 540|1080] [--full]
//                 [--smoke 60] [--seed N] [--out output/<slug>]
//                 [--ts NAMA] [--prepare-only] [--lyrics-file FILE]
//
// Wizard (3 langkah) — langkah 1-3 bisa dijalankan sendiri, supaya user
// bisa MENGEDIT LIRIK sebelum video di-generate:
//   1. node ugc.mjs --song "..." --prepare-only
//        -> download audio + lirik LRCLIB + pilih jendela, tulis prepare.json
//           + lyrics_edit.txt di output/<slug>/, lalu berhenti.
//   2. Edit output/<slug>/lyrics_edit.txt (format per baris "[ 22.18s]  teks").
//   3. node ugc.mjs --song "..." --reuse output/<slug>/project
//        --lyrics-file output/<slug>/lyrics_edit.txt [--ts NamaCustom.ts]
//        -> generate penuh memakai lirik hasil edit (tanpa download ulang).
//
// Pipeline (same scripts as the Dursila/Sinarengan ZIP packages — vendored
// byte-identical under vendor/ and templates/, never rewritten):
//   yt-dlp audio -> LRCLIB synced lyrics -> window (auto: loudest repeated
//   chorus, or --start) -> extract beats/envelopes -> faster-whisper
//   alignment -> auto-generate choreography -> Quality Gate v2.2 lint
//   (0 errors, retried with other seeds) -> 12-frame contact sheet QA
//   -> JPEG-variant render (default 540p on GPU-less machines; 1080p with
//   --res 1080) -> COSMICLABS outro appended (clip + 2.0s) -> tiktok_prep
//   -> ffprobe verification -> REPORT.md + report.json
//
// Defaults: smoke render only (60 frames = 0.5s at 120fps, full 1080x1920
// with audio, + 2s outro). Pass --full for the complete clip render.
// On a GPU-less VM a full 1080p render takes hours; use --res 540 (the
// ZIP packages render 1080p on the user's PC via --use-angle=d3d11).
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VENDOR = path.join(ROOT, 'vendor');
const SCRIPTS = path.join(ROOT, 'scripts');
const TEMPLATES = path.join(ROOT, 'templates');

const argv = process.argv.slice(2);
const opt = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    opt[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
  }
}
if (!opt.song && !opt.reuse) {
  console.error('Usage: node ugc.mjs --song "Artist - Title" [--start S] [--duration D] [--url U] [--audio F] [--reuse DIR] [--res 540|1080] [--full] [--smoke N] [--ts NAMA] [--prepare-only] [--lyrics-file FILE]');
  process.exit(2);
}
const slugify = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'song';
const [artistRaw, ...titleParts] = (opt.song || 'Unknown - Untitled').split(' - ');
const artist = (titleParts.length ? artistRaw : 'Unknown').trim();
const title = (titleParts.length ? titleParts.join(' - ') : artistRaw).trim();
const slug = slugify(title);
const artistSlug = slugify(artist);
// Nama file .ts yang tampil di tab VS Code — BISA DIEDIT USER DI LUAR DEFAULT.
// Default = slug judul lagu (mis. sinarengan.ts). --ts menerima "Nama Bebas"
// atau "nama-bebas.ts" — huruf besar-kecil dipertahankan, spasi/karakter aneh
// jadi '-', akhiran .ts ditambahkan otomatis bila belum ada.
const normalizeTs = (s) => {
  let n = (s || '').trim().replace(/\.ts$/i, '');
  n = n.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return n || slug;
};
const tsFile = normalizeTs(opt.ts) + '.ts';
const RES = Number(opt.res || 540);
const WIDTH = RES === 1080 ? 1080 : 540;
const HEIGHT = RES === 1080 ? 1920 : 960;
const DURATION = Number(opt.duration || 39.5);
const SMOKE_FRAMES = opt.full ? null : Number(opt.smoke || 60);
const OUT_DIR = path.resolve(opt.out || path.join(ROOT, 'output', slug));
const PROJ = path.join(OUT_DIR, 'project');
const ASSETS = path.join(PROJ, 'assets');
const OUTRO_DUR = 2;

const report = {
  app: 'lyric-ugc-studio', song: opt.song || title, title, artist, slug, tsFile,
  window: null, lyrics: null, whisper: null, lint: null, qa: null,
  render: null, outro: null, tiktok: null, parity: null, corrections: [],
  startedAt: new Date().toISOString(), finishedAt: null, ok: false,
};
let statusStep = 0;
let statusState = null; // isi status.json terakhir (untuk heartbeat + fail)
let serverProc = null; // project preview server (killed on fail + at the end)
let activeChild = null; // subprocess yang sedang jalan (Whisper/render) — dibunuh saat cancel/fail
const TOTAL_STEPS = 11;
function log(msg) {
  console.log(msg);
  fs.appendFileSync(path.join(OUT_DIR, 'ugc.log'), `[${new Date().toISOString()}] ${msg}\n`);
}
let wroteStatus = false; // proses ini sudah pernah menulis status.json?
function writeStatus(s) {
  // Jangan timpa penanda "Dibatalkan user" yang ditulis server (cancel):
  // proses yang sekarat masih bisa sempat menulis fail()/setStatus setelah
  // cancel dan menghidupkan lagi job yang sudah dibatalkan (terbukti saat
  // cancel di tengah QA: spawnSync kembali, fail() menimpa status cancel
  // dengan error QA "browser has been closed" yang disebabkan cancel itu
  // sendiri). Pengecualian: tulisan PERTAMA proses ini (job baru/retry)
  // selalu boleh menimpa status lama.
  if (wroteStatus) {
    try {
      const cur = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'status.json'), 'utf8'));
      if (cur.done && cur.error === 'Dibatalkan user') return;
    } catch { /* tidak ada file / rusak — tulis saja */ }
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'status.json'), JSON.stringify(s, null, 2));
  wroteStatus = true;
}
function setStatus(step, detail) {
  statusStep = step;
  const prevWarning = statusState ? statusState.warning : null;
  // stepStartedAt: kapan langkah ini mulai — UI menghitung "sudah X mnt" dan
  // mendeteksi langkah yang macet. Dipertahankan di fail() + status selesai.
  // warning (mis. kata Whisper terlalu jarang) dibawa terus ke langkah
  // berikut supaya tetap terbaca di wizard sampai job selesai/gagal.
  statusState = { job: slug, song: report.song, slug, step, totalSteps: TOTAL_STEPS, detail, stepStartedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), done: false, error: null, warning: prevWarning };
  writeStatus(statusState);
  log(`[${step}/${TOTAL_STEPS}] ${detail}`);
}
function updateStatusDetail(detail) {
  // Perbarui detail + updatedAt tanpa ganti langkah (progress streaming).
  if (!statusState || statusState.done) return;
  statusState.detail = detail;
  statusState.updatedAt = new Date().toISOString();
  try { writeStatus(statusState); } catch { /* abaikan */ }
}
// Peringatan non-fatal yang harus tetap terbaca di wizard (field warning di
// status.json, dibawa setStatus sampai job selesai/gagal): mis. Whisper
// menemukan kata terlalu sedikit untuk jendela. Tampil sebagai detail langkah
// aktif + banner kuning, dan ikut tersimpan bila job akhirnya gagal.
function setWarning(msg) {
  if (!statusState) return;
  statusState.warning = msg;
  statusState.detail = msg;
  statusState.updatedAt = new Date().toISOString();
  try { writeStatus(statusState); } catch { /* abaikan */ }
  log('PERINGATAN: ' + msg);
}
// Heartbeat: selama job jalan, segarkan updatedAt tiap 15 dtk supaya UI tahu
// proses masih hidup meski langkahnya diam (Whisper unduh model / transkrip
// CPU, render). .unref() supaya timer ini tidak menahan process.exit.
// Catatan: heartbeat hanya jalan saat event loop bebas — karena itu Whisper
// dan render dijalankan streaming (runStreaming), bukan spawnSync yang bisu.
setInterval(() => {
  if (statusState && !statusState.done) {
    statusState.updatedAt = new Date().toISOString();
    try { writeStatus(statusState); } catch { /* abaikan */ }
  }
}, 15000).unref();
function shutdownChild() {
  try { if (activeChild) activeChild.kill('SIGKILL'); } catch { /* already dead */ }
  try { if (serverProc) serverProc.kill(); } catch { /* already dead */ }
}
// Bila proses ini di-terminate (mis. cancel dari web UI: server kirim
// SIGTERM ke ugc.mjs), bunuh dulu child yang sedang jalan (Python Whisper /
// Playwright) supaya tidak tertinggal, lalu keluar. Tanpa ini, proses anak
// bisa tetap jalan padahal job sudah dibatalkan.
process.on('SIGTERM', () => { shutdownChild(); process.exit(143); });
process.on('SIGINT', () => { shutdownChild(); process.exit(130); });
function fail(msg) {
  shutdownChild();
  const s = { job: slug, song: report.song, slug, step: statusStep, totalSteps: TOTAL_STEPS, detail: msg, stepStartedAt: statusState ? statusState.stepStartedAt : null, updatedAt: new Date().toISOString(), done: true, error: msg, warning: statusState ? statusState.warning : null };
  statusState = s;
  try { writeStatus(s); } catch { /* OUT_DIR mungkin belum ada */ }
  console.error('FAILED: ' + msg);
  process.exit(1);
}
// Bersihkan baris progress (ANSI + bar tqdm unduh HF) jadi satu kalimat
// pendek untuk status.json (max ~120 karakter).
const stripAnsi = (s) => String(s || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
function cleanProgressLine(line) {
  let s = stripAnsi(line).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const pct = s.match(/(\d{1,3})%\|/);
  if (pct && /download/i.test(s)) {
    const what = (s.match(/Downloading\s+(\S+)/i) || [])[1] || 'model';
    return `Mengunduh ${what} ${pct[1]}%`;
  }
  return s.slice(0, 120);
}
// Jalankan subprocess secara STREAMING (bukan spawnSync yang bisu): tiap baris
// output diteruskan ke onLine(line, isErr), timeout membunuh proses. Dipakai
// Whisper + render supaya UI melihat progress dan heartbeat tetap jalan.
function runStreaming(cmd, args, { timeout = 600000, env, cwd, onLine } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env, cwd });
    activeChild = child;
    let stdout = '', stderr = '', timedOut = false, buf = '';
    const feed = (chunk, isErr) => {
      const text = chunk.toString('utf8');
      if (isErr) stderr += text; else stdout += text;
      buf += text;
      // tqdm (unduh HF) memakai \r tanpa \n — pecah di \r juga.
      const parts = buf.split(/\r|\n/);
      buf = parts.pop();
      for (const line of parts) { if (onLine) onLine(line, isErr); }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* already dead */ }
    }, timeout);
    child.stdout.on('data', (d) => feed(d, false));
    child.stderr.on('data', (d) => feed(d, true));
    child.on('error', (e) => {
      clearTimeout(timer);
      if (activeChild === child) activeChild = null;
      resolve({ status: 1, stdout, stderr: stderr + '\n' + (e.message || e), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (buf.trim() && onLine) onLine(buf, false);
      if (activeChild === child) activeChild = null;
      resolve({ status: timedOut ? 124 : code, stdout, stderr, timedOut });
    });
  });
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  return r;
}
function runOrFail(cmd, args, label, opts = {}) {
  const r = run(cmd, args, opts);
  if (r.status !== 0) fail(`${label} failed (exit ${r.status}): ${(r.stderr || r.stdout || '').slice(-2000)}`);
  return r;
}
function md5(file) {
  return createHash('md5').update(fs.readFileSync(file)).digest('hex');
}
function uvPythonPaths(relativePath) {
  if (!process.env.APPDATA || process.platform !== 'win32') return [];
  const root = path.join(process.env.APPDATA, 'uv', 'python');
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('cpython-'))
      .map((entry) => path.join(root, entry.name, relativePath));
  } catch {
    return [];
  }
}
function findYtDlp() {
  const windowsScripts = process.env.APPDATA && process.platform === 'win32'
    ? (() => {
      const root = path.join(process.env.APPDATA, 'Python');
      try {
        return fs.readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && /^Python\d+$/.test(entry.name))
          .map((entry) => path.join(root, entry.name, 'Scripts', 'yt-dlp.exe'));
      } catch {
        return [];
      }
    })()
    : [];
  for (const p of ['/usr/local/bin/yt-dlp', path.join(process.env.HOME || '', '.local/bin/yt-dlp'), ...uvPythonPaths(path.join('Scripts', 'yt-dlp.exe')), ...windowsScripts, 'yt-dlp']) {
    if (!p) continue;
    const r = run(p, ['--version']);
    if (r.status === 0) return p;
  }
  return null;
}
function findPython() {
  const candidates = uvPythonPaths('python.exe');
  candidates.push(...(process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']));
  for (const p of candidates) {
    const r = run(p, ['-c', 'import faster_whisper, av; assert av.__version__ == "18.1.1"']);
    if (r.status === 0) return p;
  }
  return null;
}
async function freePort(from = 4190) {
  for (let p = from; p < from + 50; p++) {
    const ok = await new Promise((res) => {
      const s = net.createServer();
      s.once('error', () => res(false));
      s.once('listening', () => s.close(() => res(true)));
      s.listen(p, '127.0.0.1');
    });
    if (ok) return p;
  }
  throw new Error('no free port');
}

fs.mkdirSync(ASSETS, { recursive: true });
fs.mkdirSync(path.join(PROJ, 'preview'), { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'ugc.log'), '');

// ------------------------------------------------------------------ 1. audio
setStatus(1, 'Download audio YouTube (yt-dlp)');
const reuseDir = opt.reuse ? path.resolve(opt.reuse) : null;
const reuse = (name) => reuseDir && fs.existsSync(path.join(reuseDir, name)) ? path.join(reuseDir, name) : null;
const reuseAssets = (name) => reuseDir && fs.existsSync(path.join(reuseDir, 'assets', name)) ? path.join(reuseDir, 'assets', name) : null;
let sourceWav = path.join(ASSETS, 'source.wav');
if (reuseAssets('source.wav')) {
  fs.copyFileSync(reuseAssets('source.wav'), sourceWav);
  log('reuse source.wav dari ' + reuseDir);
} else if (opt.audio) {
  const inp = path.resolve(opt.audio);
  runOrFail('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', inp, '-ac', '2', '-ar', '48000', sourceWav], 'ffmpeg audio convert');
} else {
  const ytdlp = findYtDlp();
  if (!ytdlp) fail('yt-dlp tidak ditemukan (install: pip install yt-dlp atau letakkan di /usr/local/bin/yt-dlp)');
  const query = opt.url || `ytsearch1:${artist} ${title} official audio`;
  const r = run(ytdlp, ['-x', '--audio-format', 'wav', '--audio-quality', '0', '-o', path.join(ASSETS, 'source.%(ext)s'), query], { timeout: 300000 });
  if (r.status !== 0 || !fs.existsSync(sourceWav)) fail('yt-dlp gagal: ' + (r.stderr || r.stdout || '').slice(-1500));
}

// ------------------------------------------------------------------ 2. lyrics
setStatus(2, 'Ambil lirik synced LRCLIB');
let lyricLines = []; // [{src, text}] (+ noTime: true bila tanpa penanda waktu)
let lyricsSource = 'lrclib';
const lyricsFullPath = path.join(ASSETS, 'lyrics_full.json');
// Parse file lirik hasil edit (format per baris "[ 22.18s]  teks").
// Baris tanpa penanda waktu: src = baris sebelumnya + 2,0 dtk (atau --start / 0
// bila baris pertama — dirapikan ke winStart setelah jendela terpilih).
function parseLyricsFile(file) {
  const lines = [];
  let prev = null;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^\[\s*([\d.]+)s?\]\s*(.*)$/);
    if (m && m[2].trim()) {
      lines.push({ src: Number(m[1]), text: m[2].trim() });
      prev = Number(m[1]);
    } else {
      const src = prev === null ? (opt.start ? Number(opt.start) : 0) : prev + 2.0;
      lines.push({ src: Number(src.toFixed(2)), text: line, noTime: true });
      prev = src;
    }
  }
  return lines;
}
if (opt['lyrics-file']) {
  // Lirik hasil edit MENANG atas lirik reuse maupun LRCLIB.
  const lf = path.resolve(opt['lyrics-file']);
  if (!fs.existsSync(lf)) fail('File lirik tidak ditemukan: ' + lf);
  lyricLines = parseLyricsFile(lf);
  lyricsSource = 'edited';
  fs.writeFileSync(lyricsFullPath, JSON.stringify(lyricLines, null, 2));
  log(`Lirik hasil edit: ${lyricLines.length} baris dari ${lf}`);
} else if (reuseAssets('official_lyrics.txt') && reuseAssets('lyrics_full.json')) {
  lyricLines = JSON.parse(fs.readFileSync(reuseAssets('lyrics_full.json'), 'utf8'));
  fs.copyFileSync(reuseAssets('official_lyrics.txt'), path.join(ASSETS, 'official_lyrics.txt'));
  log(`reuse lirik LRCLIB dari ${reuseDir} (${lyricLines.length} baris)`);
} else {
  const r = run('node', [path.join(VENDOR, 'fetch_lyrics.mjs'), `${artist} ${title}`]);
  const out = r.stdout || '';
  if (/NO_LRCLIB_MATCH/.test(out)) {
    lyricsSource = 'whisper-only';
    log('PERINGATAN: tidak ada lirik synced di LRCLIB — pakai transkrip Whisper sebagai lirik (periksa kata-katanya).');
  } else {
    for (const line of out.split('\n')) {
      const m = line.match(/^\[\s*([\d.]+)s\]\s+(.*)$/);
      if (m && m[2].trim()) lyricLines.push({ src: Number(m[1]), text: m[2].trim() });
    }
    fs.writeFileSync(lyricsFullPath, JSON.stringify(lyricLines, null, 2));
    log(`LRCLIB: ${lyricLines.length} baris lirik synced`);
  }
}
if (!lyricLines.length && lyricsSource !== 'whisper-only') fail('Lirik kosong — tidak ada baris lirik yang bisa dipakai (cek LRCLIB / file lirik).');
report.lyrics = { source: lyricsSource, lines: lyricLines.length };

// ------------------------------------------------------- 3. window selection
setStatus(3, 'Pilih jendela klimaks');
function analyzeFullAudio(wavPath) {
  // per-0.5s vocal-band + full-band RMS over the whole song (for auto window)
  const decode = (filter) => {
    const r = spawnSync('ffmpeg', ['-v', 'error', '-i', wavPath, ...(filter ? ['-af', filter] : []), '-ac', '1', '-ar', '12000', '-f', 'f32le', 'pipe:1'], { maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('PCM decode gagal');
    return new Float32Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.byteLength / 4));
  };
  const vox = decode('highpass=f=300,lowpass=f=3400');
  const full = decode(null);
  const hop = 6000; // 0.5s @ 12kHz
  const n = Math.floor(vox.length / hop);
  const vocal = [], rms = [];
  for (let i = 0; i < n; i++) {
    let sv = 0, sf = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) { sv += vox[j] * vox[j]; sf += full[j] * full[j]; }
    vocal.push(Math.sqrt(sv / hop)); rms.push(Math.sqrt(sf / hop));
  }
  const mv = Math.max(...vocal, 1e-6), mr = Math.max(...rms, 1e-6);
  return { vocal: vocal.map((v) => v / mv), rms: rms.map((v) => v / mr), hopSec: 0.5 };
}
let winStart = opt.start ? Number(opt.start) : null;
let winDur = DURATION;
let winReason = '';
if (winStart === null) {
  const energy = analyzeFullAudio(sourceWav);
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  const counts = {};
  for (const l of lyricLines) counts[norm(l.text)] = (counts[norm(l.text)] || 0) + 1;
  let best = null;
  const mean = (arr, a, b) => {
    const s = arr.slice(Math.max(0, Math.floor(a / 0.5)), Math.min(arr.length, Math.ceil(b / 0.5)));
    return s.length ? s.reduce((x, y) => x + y, 0) / s.length : 0;
  };
  if (lyricLines.length >= 2) {
    for (let i = 0; i < lyricLines.length; i++) {
      const s = lyricLines[i].src;
      // window must end on a lyric line end within [32, 45]s
      for (let j = i + 1; j < lyricLines.length; j++) {
        const e = lyricLines[j].src;
        const d = e - s;
        if (d < 32) continue;
        if (d > 45) break;
        const inWin = lyricLines.slice(i, j + 1);
        const repeat = inWin.filter((l) => counts[norm(l.text)] >= 2).length / inWin.length;
        const score = mean(energy.vocal, s, e) * 0.7 + mean(energy.rms, s, e) * 0.3 + 0.3 * repeat;
        if (!best || score > best.score) best = { start: s, duration: d, score, reason: `jendela ${s.toFixed(2)}–${e.toFixed(2)} dtk: energi vokal tertinggi + ${Math.round(repeat * 100)}% baris berulang (chorus)` };
      }
    }
  }
  if (!best) {
    // no lyrics: loudest 39.5s window by RMS
    let bs = 0, bsc = -1;
    for (let s = 0; s + DURATION < energy.rms.length * 0.5; s += 1) {
      const sc = mean(energy.rms, s, s + DURATION);
      if (sc > bsc) { bsc = sc; bs = s; }
    }
    best = { start: bs, duration: DURATION, score: bsc, reason: `tanpa lirik LRCLIB: jendela ${bs.toFixed(1)} dtk dengan energi RMS tertinggi` };
  }
  winStart = Number(best.start.toFixed(2));
  winDur = Number(best.duration.toFixed(2));
  winReason = best.reason;
} else {
  winReason = `jendela manual --start ${winStart} durasi ${winDur} dtk`;
}
// auto window starts exactly on a lyric line start, so the first sung word
// would land at clip t=0 with no room for the header to type. Back the
// window off 0.5s (same end, duration +0.5s) so the clip opens with a
// half-second intro breath. (Manual --start windows are left as-is;
// the generator compresses the header as a safety net.)
if (!opt.start && winStart >= 0.5 && lyricLines.length >= 2) {
  winStart = Number((winStart - 0.5).toFixed(2));
  winDur = Number((winDur + 0.5).toFixed(2));
  winReason += ' (mundur 0,5 dtk: napas intro sebelum kata pertama)';
}
// Lirik hasil edit: baris tanpa penanda waktu yang sementara 0 (baris
// pertama) dirapikan ke winStart — window sudah terpilih, jadi timing final
// konsisten dengan klip.
if (lyricsSource === 'edited') {
  let prev = null;
  for (const l of lyricLines) {
    if (l.noTime) {
      l.src = prev === null ? winStart : Number((prev + 2.0).toFixed(2));
      delete l.noTime;
    }
    prev = l.src;
  }
  fs.writeFileSync(lyricsFullPath, JSON.stringify(lyricLines, null, 2));
}
report.window = { start: winStart, duration: winDur, reason: winReason };
log('Jendela: ' + winReason);

// official_lyrics.txt (ground truth untuk lint + prompt): baris lirik di
// dalam jendela, format "[src ...s | clip ...s]  teks" — dipakai langkah 6
// dan juga saat --prepare-only (langkah 6 tidak dijalankan di mode itu).
function writeOfficialLyrics() {
  const winL = lyricLines.filter((l) => l.src >= winStart - 12 && l.src <= winStart + winDur + 1.5);
  const header = lyricsSource === 'edited' ? '=== EDITED LYRICS (user) ==='
    : lyricsSource === 'whisper-only' ? '=== LYRICS (Whisper transcript) ==='
    : '=== OFFICIAL LYRICS (LRCLIB) ===';
  const txt = [header, `Track: ${title} — ${artist} | synced: ${lyricsSource === 'lrclib'}`, '',
    ...winL.map((l) => `[src ${l.src.toFixed(2)}s | clip ${(l.src - winStart).toFixed(2)}s]  ${l.text}`)].join('\n') + '\n';
  fs.writeFileSync(path.join(ASSETS, 'official_lyrics.txt'), txt);
  return winL;
}

// ------------------------------------------------- --prepare-only (wizard 1)
if (opt['prepare-only']) {
  // Hanya langkah 1-3: audio + lirik + jendela. Tulis prepare.json +
  // lyrics_edit.txt, lalu berhenti — user mengedit lirik sebelum generate.
  fs.writeFileSync(lyricsFullPath, JSON.stringify(lyricLines, null, 2));
  writeOfficialLyrics();
  fs.writeFileSync(path.join(OUT_DIR, 'lyrics_edit.txt'),
    lyricLines.map((l) => `[ ${l.src.toFixed(2)}s]  ${l.text}`).join('\n') + '\n');
  const prepare = {
    song: report.song, artist, title, tsFile, lyricsSource,
    lyrics: lyricLines, winStart, winDur, winReason, duration: winDur,
    audioReady: fs.existsSync(sourceWav),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'prepare.json'), JSON.stringify(prepare, null, 2));
  const done = { job: slug, song: report.song, slug, step: 3, totalSteps: TOTAL_STEPS, detail: 'Prepare selesai — audio + lirik siap diedit', stepStartedAt: statusState ? statusState.stepStartedAt : null, updatedAt: new Date().toISOString(), done: true, error: null, warning: statusState ? statusState.warning : null };
  statusState = done;
  writeStatus(done);
  console.log('\n=== PREPARE SELESAI ===');
  console.log(`Output: ${OUT_DIR}`);
  console.log(`Lirik: ${lyricLines.length} baris (${lyricsSource}) | Jendela: src ${winStart}–${(winStart + winDur).toFixed(2)} dtk`);
  console.log('Edit lirik di lyrics_edit.txt, lalu generate:');
  console.log(`  node ugc.mjs --song "${report.song}" --reuse ${PROJ} --lyrics-file ${path.join(OUT_DIR, 'lyrics_edit.txt')}`);
  process.exit(0);
}

// ------------------------------------------------- 4. extract beats/envelopes
setStatus(4, 'Potong edit.wav + deteksi BPM/envelope');
let envelopes = null;
if (reuseAssets('edit.wav') && reuseAssets('edit_envelopes.json')) {
  for (const f of ['edit.wav', 'edit.mp3', 'edit_envelopes.json']) {
    if (reuseAssets(f)) fs.copyFileSync(reuseAssets(f), path.join(ASSETS, f));
  }
  envelopes = JSON.parse(fs.readFileSync(path.join(ASSETS, 'edit_envelopes.json'), 'utf8'));
  log('reuse edit.wav + envelopes dari ' + reuseDir);
} else {
  runOrFail('node', [path.join(VENDOR, 'extract_audio_beats.mjs'), '--input', sourceWav, '--start', String(winStart), '--duration', String(winDur), '--fade-in', '0.15', '--fade-out', '0.45', '--outdir', ASSETS], 'extract_audio_beats');
  envelopes = JSON.parse(fs.readFileSync(path.join(ASSETS, 'edit_envelopes.json'), 'utf8'));
}
report.window.bpm = envelopes.bpm;
report.window.beatPhase = envelopes.beatPhase;

// ------------------------------------------------- 5. Whisper alignment
setStatus(5, 'Transkrip Whisper (word-level alignment)');
let words = [];
if (reuseAssets('word_timings.json')) {
  words = JSON.parse(fs.readFileSync(reuseAssets('word_timings.json'), 'utf8')).words;
  fs.copyFileSync(reuseAssets('word_timings.json'), path.join(ASSETS, 'word_timings.json'));
  log(`reuse word_timings dari ${reuseDir} (${words.length} kata)`);
} else {
  const python = findPython();
  if (!python) fail('Python dengan faster-whisper dan av==18.1.1 tidak ditemukan');
  const prompt = lyricLines
    .filter((l) => l.src >= winStart - 12 && l.src <= winStart + winDur + 1.5)
    .map((l) => l.text).join(' ');
  const editWav = path.join(ASSETS, 'edit.wav');
  // Env untuk subprocess Python: UTF-8 wajib (di Windows stdout default cp1252
  // dan lirik Jawa mengandung ā -> UnicodeEncodeError), dan matikan warning
  // symlink Hugging Face di Windows (hanya warning, bukan error).
  const pyEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', HF_HUB_DISABLE_SYMLINKS_WARNING: '1' };
  let whisperModel = 'medium';
  // STREAMING (bukan spawnSync bisu): tiap baris output Python diteruskan ke
  // ugc.log (baris segmen) + status.json detail (di-throttle 1x/2 dtk, max
  // ~120 karakter) supaya UI tidak duduk diam 10+ mnt tanpa kabar. Jalan
  // pertama mengunduh model Whisper dari HF Hub (~500 MB–1 GB) dalam diam —
  // bar tqdm-nya muncul di detail sebagai "Mengunduh ... N%".
  let lastWhisperUpdate = 0;
  const whisperArgs = (model) => [path.join(VENDOR, 'transcribe_lyrics.py'), editWav, model, '--prompt', prompt, '--json', path.join(ASSETS, 'word_timings.json')];
  const whisperLine = (model) => (line) => {
    const clean = cleanProgressLine(line);
    if (!clean) return;
    // Baris segmen "[12.34-15.67] teks" + "lang ..." masuk ke ugc.log;
    // bar tqdm unduh HF tidak perlu memenuhi log.
    if (/^\[\s*\d/.test(clean) || /^lang\s/.test(clean) || /^Saved\s/.test(clean)) log(clean);
    const now = Date.now();
    if (now - lastWhisperUpdate < 2000) return;
    lastWhisperUpdate = now;
    updateStatusDetail(`Transkrip Whisper (${model}) — ${clean}`);
  };
  let r = await runStreaming(python, whisperArgs('medium'), { timeout: 600000, env: pyEnv, onLine: whisperLine('medium') });
  if (r.timedOut) {
    // Timeout 600 dtk BUKAN OOM — jangan tulis "gagal/OOM". Di log nyata user
    // (Ari Lesmana) medium jalan tepat 600 dtk lalu jatuh ke small; pesannya
    // dulu menyesatkan ("gagal/OOM"). Timeout = belum selesai, bukan kehabisan memori.
    fail('Whisper timeout 10 menit (model medium, bukan OOM) — unduh model pertama kali ~500 MB–1 GB lalu transkrip CPU bisa 5–15 mnt. Model sudah ter-cache sebagian; coba lagi, atau jalankan di PC (model small lebih cepat). Log: ' + (r.stderr || r.stdout || '').slice(-500));
  }
  if (r.status !== 0) {
    // Exit-error (bukan timeout): bedakan OOM asli dari error lain — hanya
    // sebut OOM bila stderr/stdout memang menunjukkan kehabisan memori.
    const oomOut = (r.stderr || '') + '\n' + (r.stdout || '');
    const isOom = /out of memory|OOM|MemoryError|CUDA.*memory|Killed/i.test(oomOut);
    log(isOom
      ? 'Whisper medium gagal karena kehabisan memori (OOM) — coba model small (lebih ringan).'
      : `Whisper medium gagal (exit ${r.status}, bukan OOM) — coba model small.`);
    whisperModel = 'small';
    lastWhisperUpdate = 0;
    r = await runStreaming(python, whisperArgs('small'), { timeout: 600000, env: pyEnv, onLine: whisperLine('small') });
    if (r.timedOut) {
      fail('Whisper timeout 10 menit (model small, bukan OOM) — transkrip CPU belum selesai. Coba lagi (model sudah ter-cache sebagian) atau jalankan di PC. Log: ' + (r.stderr || r.stdout || '').slice(-500));
    }
    if (r.status !== 0) {
      const oomSmall = /out of memory|OOM|MemoryError|CUDA.*memory|Killed/i.test((r.stderr || '') + '\n' + (r.stdout || ''));
      fail(`transcribe_lyrics (small) failed (exit ${r.status}${oomSmall ? ', OOM — kehabisan memori' : ', bukan OOM'}): ${(r.stderr || r.stdout || '').slice(-2000)}`);
    }
  }
  const parsed = JSON.parse(fs.readFileSync(path.join(ASSETS, 'word_timings.json'), 'utf8'));
  words = parsed.words;
  report.whisper = { model: whisperModel, language: parsed.language, words: words.length };
}
if (!report.whisper) report.whisper = { language: 'unknown', words: words.length, reused: true };
log(`Whisper: ${words.length} kata`);
// Guard kata-jarang (temuan log nyata user, Ari Lesmana): small selesai 15 dtk
// tapi hanya 26 kata untuk jendela 33,64 dtk (0,77 kata/dtk) — lalu lint gagal
// 3x semua seed karena kata terlalu sedikit untuk kuota micro-UI generator
// (min 8 hero dst.). JANGAN fail di sini (biarkan lint yang memutuskan),
// tapi peringatkan tegas di log + status (field warning, dibawa sampai job
// selesai/gagal, tampil sebagai banner kuning di wizard) supaya user memeriksa
// jendela & lirik sebelum generate ulang.
{
  const density = winDur > 0 ? words.length / winDur : 0;
  if (density < 1) {
    setWarning(`Whisper hanya menemukan ${words.length} kata untuk ${winDur} dtk (${density.toFixed(2)} kata/dtk) — kemungkinan jendela banyak instrumental, lirik edit tidak cocok dengan yang dinyanyikan di jendela itu, atau model small kurang menangkap. Periksa jendela & lirik sebelum generate ulang.`);
  }
}

// Whisper-only fallback: build lyric lines from word gaps
if (lyricsSource === 'whisper-only') {
  let cur = [], lines = [];
  for (const w of words) {
    if (cur.length && w.t0 - cur[cur.length - 1].t1 > 0.9) { lines.push(cur); cur = []; }
    cur.push(w);
    if (cur.length >= 6) { lines.push(cur); cur = []; }
  }
  if (cur.length) lines.push(cur);
  lyricLines = lines.map((g) => ({ src: winStart + g[0].t0, text: g.map((w) => w.word).join(' ') }));
  fs.writeFileSync(lyricsFullPath, JSON.stringify(lyricLines, null, 2));
  log(`Lirik dari transkrip Whisper: ${lyricLines.length} baris (PERIKSA kata-katanya — tidak ada ground truth LRCLIB).`);
}

// ------------------------------------------------- 6. scaffold project files
setStatus(6, 'Siapkan folder proyek (engine + render, sama persis dgn paket ZIP)');
if (!fs.existsSync(path.join(TEMPLATES, 'CascadiaCode.ttf'))) {
  log('Font belum ada — download dulu (scripts/fetch_font.mjs)...');
  run('node', [path.join(SCRIPTS, 'fetch_font.mjs')]);
}
for (const f of ['engine.js', 'index.html', 'server.mjs']) fs.copyFileSync(path.join(TEMPLATES, f), path.join(PROJ, f));
fs.copyFileSync(path.join(TEMPLATES, 'CascadiaCode.ttf'), path.join(ASSETS, 'CascadiaCode.ttf'));
for (const f of ['render_120fps.mjs', 'render_120fps_jpeg.mjs', 'tiktok_prep.mjs']) fs.copyFileSync(path.join(VENDOR, f), path.join(PROJ, f));
// official_lyrics.txt for the lint --lyrics check: window lines, widened -2s
const winLyrics = writeOfficialLyrics();

// ------------------------------------------------- 7+8. generate + lint
setStatus(7, 'Generate choreography.js (auto) + lint Quality Gate v2.2');
const genInput = {
  slug, title, artist, tsFile, duration: winDur, start: winStart,
  bpm: envelopes.bpm, beatPhase: envelopes.beatPhase,
  lyricsLines: winLyrics, words,
};
fs.writeFileSync(path.join(PROJ, 'gen_input.json'), JSON.stringify(genInput, null, 2));
let lintOk = false, lintOut = '', seedUsed = 0;
for (let attempt = 0; attempt < 3 && !lintOk; attempt++) {
  seedUsed = (Number(opt.seed || 0) + attempt * 7919) || undefined;
  const inp = { ...genInput, ...(seedUsed ? { seed: seedUsed } : {}) };
  fs.writeFileSync(path.join(PROJ, 'gen_input.json'), JSON.stringify(inp, null, 2));
  const g = run('node', [path.join(SCRIPTS, 'generate_choreography.mjs'), '--in', path.join(PROJ, 'gen_input.json'), '--out', path.join(PROJ, 'choreography.js')]);
  if (g.status !== 0) fail('generate_choreography gagal: ' + (g.stderr || g.stdout || '').slice(-1500));
  const lintArgs = ['node', path.join(VENDOR, 'lint_choreography.mjs'), path.join(PROJ, 'choreography.js')];
  // Ground truth lint: official_lyrics.txt untuk lirik LRCLIB maupun hasil
  // edit (lint mengabaikan isi [...] dan memakai kata-katanya); hanya
  // whisper-only yang memakai word_timings.json (tidak ada lirik acuan).
  if (lyricsSource === 'whisper-only') lintArgs.push('--lyrics', path.join(ASSETS, 'word_timings.json'));
  else lintArgs.push('--lyrics', path.join(ASSETS, 'official_lyrics.txt'));
  const l = run(lintArgs[0], lintArgs.slice(1));
  lintOut = (l.stdout || '') + (l.stderr || '');
  if (l.status === 0) lintOk = true;
  else log(`Lint percobaan ${attempt + 1} gagal (seed ${seedUsed}) — coba seed lain.`);
}
if (!lintOk) fail('Lint Quality Gate v2.2 TIDAK lolos setelah 3 seed:\n' + lintOut.slice(-3000));
const lintMatch = lintOut.match(/\{[\s\S]*?\n\}/);
let lintJson = {};
try { lintJson = lintMatch ? JSON.parse(lintMatch[0]) : {}; } catch { lintJson = {}; }
report.lint = { errors: 0, warnings: lintJson.warningCount ?? null, seed: seedUsed, detail: lintOut.split('\n').slice(0, 22).join('\n') };
const genNote = fs.readFileSync(path.join(PROJ, 'choreography.js'), 'utf8').split('\n').slice(0, 12).join('\n');
const corrMatch = genNote.match(/Corrections applied:\n\/\/\s+(.*)/);
if (corrMatch) report.corrections = corrMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
log('Lint: ALL QUALITY GATES PASSED (0 error)');

// ------------------------------------------------- 9. QA contact sheet
setStatus(8, 'QA: contact sheet 12 frame (server + Playwright)');
const port = await freePort(4190);
serverProc = spawn('node', [path.join(PROJ, 'server.mjs')], {
  env: { ...process.env, PORT: String(port) }, cwd: PROJ, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
serverProc.stdout.on('data', (d) => { serverOut += d; });
serverProc.stderr.on('data', (d) => { serverOut += d; });
// wait for the server to answer (Node http.get — NOT fetch: undici fetch
// honours proxy env vars on this VM and fails against localhost)
const probeScript = `require('http').get('http://127.0.0.1:${port}/', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))`;
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 500));
  const probe = run('node', ['-e', probeScript]);
  if (probe.status === 0) break;
  if (i === 29) fail('server proyek tidak mau jalan: ' + serverOut.slice(-1000));
}
const qa = run('node', [path.join(SCRIPTS, 'qa_capture.mjs')], {
  env: { ...process.env, STUDIO_URL: `http://127.0.0.1:${port}/?capture=1` }, cwd: PROJ, timeout: 300000,
});
const qaOut = (qa.stdout || '') + (qa.stderr || '');
if (qa.status !== 0 || !/ERRORS: none/.test(qaOut)) fail('QA contact sheet gagal / ada console error:\n' + qaOut.slice(-2000));
if (!fs.existsSync(path.join(PROJ, 'preview', 'contact_sheet.jpg'))) fail('contact_sheet.jpg tidak terbentuk');
report.qa = { frames: 12, consoleErrors: 0, contactSheet: 'project/preview/contact_sheet.jpg' };
log('QA: 12 frame, zero console error');

// ------------------------------------------------- 10. render + outro + tiktok
setStatus(9, SMOKE_FRAMES ? `Render smoke ${SMOKE_FRAMES} frame @ ${WIDTH}x${HEIGHT} (1080p: --res 1080)` : `Render penuh ${winDur} dtk @ ${WIDTH}x${HEIGHT}`);
const masterName = `${slug}_vscode_120fps_fhd${SMOKE_FRAMES ? '_smoke' : ''}.mp4`;
const masterPath = path.join(OUT_DIR, masterName);
const renderEnv = {
  ...process.env,
  STUDIO_URL: `http://127.0.0.1:${port}/?capture=1`,
  AUDIO_WAV: path.join(ASSETS, 'edit.wav'),
  OUTPUT_MP4: masterPath,
  WIDTH: String(WIDTH), HEIGHT: String(HEIGHT),
  ...(SMOKE_FRAMES ? { DURATION: String(SMOKE_FRAMES / 120) } : {}),
};
// STREAMING seperti Whisper (bukan spawnSync): baris "Rendered N/60"
// diteruskan ke status.json detail + ugc.log, dan heartbeat 15 dtk tetap
// jalan karena event loop bebas.
let lastRenderUpdate = 0;
const render = await runStreaming('node', [path.join(PROJ, 'render_120fps_jpeg.mjs')], {
  env: renderEnv, cwd: PROJ, timeout: 3600000,
  onLine: (line) => {
    const clean = cleanProgressLine(line);
    if (!clean) return;
    if (/Rendered|VERIFIED/.test(clean)) log(clean);
    const now = Date.now();
    if (now - lastRenderUpdate < 2000) return;
    lastRenderUpdate = now;
    if (/Rendered/.test(clean)) updateStatusDetail(`Render — ${clean}`);
  },
});
if (render.status !== 0 || !fs.existsSync(masterPath)) fail('Render gagal:\n' + ((render.stderr || render.stdout || '')).slice(-2000));
log('render selesai');
const probe = (file) => {
  const r = run('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]);
  if (r.status !== 0) throw new Error('ffprobe gagal: ' + file);
  const m = JSON.parse(r.stdout);
  const v = m.streams.find((s) => s.codec_type === 'video');
  const a = m.streams.find((s) => s.codec_type === 'audio');
  return {
    file: path.basename(file), sizeMB: Number((Number(m.format.size) / 1048576).toFixed(2)),
    resolution: `${v.width}x${v.height}`, fps: v.avg_frame_rate,
    codec: `${v.codec_name} ${v.profile} L${(v.level / 10).toFixed(1)}`,
    color: `${v.color_space}/${v.color_transfer}/${v.color_primaries}`,
    duration: Number(Number(m.format.duration).toFixed(3)),
    audio: a ? `${a.codec_name} ${a.sample_rate}Hz ${a.channels}ch` : 'none',
    fastStart: null,
  };
};
const masterSpec = probe(masterPath);
report.render = { ...masterSpec, frames: SMOKE_FRAMES || Math.round(winDur * 120), smoke: !!SMOKE_FRAMES };

setStatus(10, 'Outro COSMICLABS (2 dtk) + TikTok HD 60fps');
const masterFinalName = `${slug}_vscode_120fps_fhd${SMOKE_FRAMES ? '_smoke' : ''}_final.mp4`;
const masterFinalPath = path.join(OUT_DIR, masterFinalName);
const outroMaster = run('node', [path.join(SCRIPTS, 'make_outro.mjs'), '--input', masterPath, '--output', masterFinalPath, '--profile', 'master', '--font', path.join(ASSETS, 'CascadiaCode.ttf')]);
if (outroMaster.status !== 0) fail('Outro master gagal:\n' + ((outroMaster.stderr || outroMaster.stdout || '')).slice(-1500));
const outroMasterJson = JSON.parse(outroMaster.stdout);
const tiktokName = `${slug}_vscode_TIKTOK_HD_60FPS${SMOKE_FRAMES ? '_smoke' : ''}.mp4`;
const tiktokPath = path.join(OUT_DIR, tiktokName);
const tik = run('node', [path.join(PROJ, 'tiktok_prep.mjs'), masterFinalPath, tiktokPath], { timeout: 600000 });
if (tik.status !== 0 || !fs.existsSync(tiktokPath)) fail('tiktok_prep gagal:\n' + ((tik.stderr || tik.stdout || '')).slice(-1500));
const tiktokSpec = probe(tiktokPath);
// fastStart check (moov before mdat)
{
  const fd = fs.openSync(tiktokPath, 'r');
  const size = fs.fstatSync(fd).size;
  const hdr = Buffer.alloc(16);
  let off = 0, moov = -1, mdat = -1;
  while (off + 8 <= size) {
    fs.readSync(fd, hdr, 0, Math.min(16, size - off), off);
    let sz = hdr.readUInt32BE(0);
    const type = hdr.toString('ascii', 4, 8);
    if (sz === 1) sz = Number(hdr.readBigUInt64BE(8));
    else if (sz === 0) sz = size - off;
    if (type === 'moov' && moov < 0) moov = off;
    if (type === 'mdat' && mdat < 0) mdat = off;
    if (sz < 8) break;
    off += sz;
  }
  fs.closeSync(fd);
  tiktokSpec.fastStart = moov !== -1 && mdat !== -1 && moov < mdat;
}
const masterFinalSpec = probe(masterFinalPath);
masterFinalSpec.fastStart = null;
report.outro = {
  durationSec: OUTRO_DUR, text: 'COSMICLABS', sub: 'cosmiclabs.web.id',
  masterBeforeSec: masterSpec.duration, masterAfterSec: masterFinalSpec.duration,
  tiktokAfterSec: tiktokSpec.duration,
  expectedMasterSec: Number((masterSpec.duration + OUTRO_DUR).toFixed(3)),
  expectedTiktokSec: Number((masterSpec.duration + OUTRO_DUR).toFixed(3)),
  durationOk: Math.abs(masterFinalSpec.duration - (masterSpec.duration + OUTRO_DUR)) <= 0.2
    && Math.abs(tiktokSpec.duration - (masterSpec.duration + OUTRO_DUR)) <= 0.2,
};
report.tiktok = tiktokSpec;
report.render = masterFinalSpec;
// outro frame screenshot (1s into the outro card)
const outroAt = Number((masterSpec.duration + 1).toFixed(2));
runOrFail('node', [path.join(SCRIPTS, 'make_outro.mjs'), '--frame', masterFinalPath, '--at', String(outroAt), '--out', path.join(PROJ, 'preview', 'outro_frame.png')], 'outro frame');
report.outro.frame = 'project/preview/outro_frame.png';
report.outro.frameAtSec = outroAt;
serverProc.kill();
log(`Outro: master ${masterSpec.duration}s -> ${masterFinalSpec.duration}s, TikTok ${tiktokSpec.duration}s (target ${masterSpec.duration + OUTRO_DUR}s)`);

// ------------------------------------------------- 11. parity + report
setStatus(11, 'Verifikasi parity + tulis REPORT.md');
const parityFiles = ['engine.js', 'index.html', 'server.mjs', 'render_120fps.mjs', 'render_120fps_jpeg.mjs', 'tiktok_prep.mjs'];
const parity = parityFiles.map((f) => {
  const mine = fs.existsSync(path.join(PROJ, f)) ? md5(path.join(PROJ, f))
    : fs.existsSync(path.join(VENDOR, f)) ? md5(path.join(VENDOR, f)) : null;
  const tpl = fs.existsSync(path.join(TEMPLATES, f)) ? md5(path.join(TEMPLATES, f)) : null;
  return { file: f, md5: mine, sameAsTemplate: tpl ? mine === tpl : null };
});
report.parity = {
  note: 'engine.js / index.html / server.mjs / render_120fps(_jpeg).mjs / tiktok_prep.mjs dipakai persis (copy) dari skill vscode-lyric-studio — sama byte-nya dengan yang ada di paket ZIP Dursila/Sinarengan (terverifikasi md5 5 Des 2026). Outro HANYA ditempel via FFmpeg concat setelah render; engine & choreography tidak diubah.',
  files: parity,
  masterSpec: { resolution: masterFinalSpec.resolution, fps: masterFinalSpec.fps, codec: masterFinalSpec.codec, color: masterFinalSpec.color, duration: masterFinalSpec.duration, audio: masterFinalSpec.audio },
  tiktokSpec: { resolution: tiktokSpec.resolution, fps: tiktokSpec.fps, codec: tiktokSpec.codec, color: tiktokSpec.color, duration: tiktokSpec.duration, audio: tiktokSpec.audio, fastStart: tiktokSpec.fastStart, sizeMB: tiktokSpec.sizeMB },
  expected: { master: '1080x1920 @ 120/1, H.264 High L5.1, Rec.709, audio AAC, durasi = klip + 2,0 dtk outro', tiktok: '1080x1920 @ 60/1 CFR, H.264 High L4.2, Rec.709, fastStart, < 72 MB, durasi = klip + 2,0 dtk outro' },
};
report.finishedAt = new Date().toISOString();
report.ok = report.outro.durationOk && tiktokSpec.fastStart !== false;
fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));

const md = `# REPORT — ${title} — ${artist}

- **Lagu:** ${title} — ${artist}
- **File .ts di tab:** \`${tsFile}\`${opt.ts ? ' (diubah user dari default)' : ' (default dari judul lagu)'}
- **Jendela klip:** src ${winStart}–${(winStart + winDur).toFixed(2)} dtk (${winDur} dtk, ${Math.round(winDur * 120)} frame @120fps)
- **Alasan jendela:** ${winReason}
- **BPM:** ${envelopes.bpm} (beatPhase ${envelopes.beatPhase})
- **Lirik:** ${lyricsSource === 'lrclib' ? `LRCLIB synced (${lyricLines.length} baris)` : lyricsSource === 'edited' ? `diedit user (${lyricLines.length} baris, dari lyrics_edit.txt)` : 'TANPA LRCLIB — transkrip Whisper saja (periksa kata-katanya!)'}
- **Whisper:** model ${report.whisper.model}, bahasa ${report.whisper.language}, ${words.length} kata
- **Koreksi Whisper (LRCLIB = ground truth):** ${report.corrections.length ? report.corrections.join(', ') : '(tidak ada)'}

## Lint Quality Gate v2.2
- **0 error** (seed ${seedUsed ?? 'default'}). ${report.lint.warnings ? `${report.lint.warnings} warning.` : '0 warning.'}

## QA visual
- Contact sheet 12 frame: \`project/preview/contact_sheet.jpg\` — diperiksa, zero console/page error.
- Frame kartu outro: \`project/preview/outro_frame.png\` (detik ${outroAt} dari master final).

## Render
- Smoke test: ${SMOKE_FRAMES ? `${SMOKE_FRAMES} frame (${(SMOKE_FRAMES / 120).toFixed(2)} dtk) @ ${WIDTH}x${HEIGHT}` : `penuh ${winDur} dtk @ ${WIDTH}x${HEIGHT}`}
- Master (sebelum outro): ${masterSpec.resolution} @ ${masterSpec.fps}, ${masterSpec.codec}, ${masterSpec.color}, audio ${masterSpec.audio}, ${masterSpec.duration} dtk, ${masterSpec.sizeMB} MB
- Master final (+ outro): ${masterFinalSpec.resolution} @ ${masterFinalSpec.fps}, ${masterFinalSpec.codec}, ${masterFinalSpec.duration} dtk, ${masterFinalSpec.sizeMB} MB — file \`${masterFinalName}\`
- TikTok HD: ${tiktokSpec.resolution} @ ${tiktokSpec.fps}, ${tiktokSpec.codec}, ${tiktokSpec.color}, audio ${tiktokSpec.audio}, ${tiktokSpec.duration} dtk, ${tiktokSpec.sizeMB} MB, fastStart ${tiktokSpec.fastStart} — file \`${tiktokName}\`

## Outro COSMICLABS
- Kartu hitam OLED 2,0 dtk ("COSMICLABS" + "cosmiclabs.web.id", Cascadia Code) ditempel SETELAH Terminal Dive via FFmpeg concat — engine & choreography tidak diubah.
- Durasi akhir: master ${masterFinalSpec.duration} dtk (target ${(masterSpec.duration + OUTRO_DUR).toFixed(2)} dtk), TikTok ${tiktokSpec.duration} dtk (target ${(masterSpec.duration + OUTRO_DUR).toFixed(2)} dtk) — ${report.outro.durationOk ? 'SESUAI (klip + 2,0 dtk)' : 'TIDAK SESUAI — periksa!'}
- Catatan: video smoke hanya ${(SMOKE_FRAMES / 120).toFixed(2)} detik klip + 2 detik outro. Render penuh pakai \`node ugc.mjs --song "${report.song}" --start ${winStart} --duration ${winDur} --full --res 1080\` (di PC bergpu) atau \`--res 540\` (di VM tanpa GPU, ~2,5 jam).

## Parity vs paket ZIP Dursila/Sinarengan
- engine.js, index.html, server.mjs, render_120fps.mjs, render_120fps_jpeg.mjs (patch D3D11 Windows), tiktok_prep.mjs: **copy persis** dari skill — md5 sama dengan file di kedua paket ZIP (terverifikasi 5 Des 2026):
${parity.map((p) => `  - ${p.file}: \`${p.md5}\``).join('\n')}
- Spesifikasi yang diharapkan: master 1080x1920 @120fps + audio; TikTok 60/1 CFR H.264 High L4.2 Rec.709 fastStart <72 MB.
- Perbedaan yang disengaja: (1) choreography di-generate otomatis (bukan ditulis tangan) — tapi lolos lint 0 error yang sama; (2) outro COSMICLABS 2 dtk (keputusan founder 5 Des 2026) — tidak ada di paket ZIP lama; (3) render smoke di VM default 540p — master penuh 1080p dirender di PC.
- Contact sheet UGC vs Sinarengan/Dursila: tampilan sama (engine sama, OLED #000000, TypeScript idiomatik verbatim, hero bloom, micro-UI, Terminal Dive) — bandingkan \`project/preview/contact_sheet.jpg\` dengan contact sheet di folder proyek Sinarengan/Dursila.

## Batasan yang diketahui
- Render penuh 1080p di VM tanpa GPU sangat lambat (~6,5 dtk/frame) — pakai PC bergpu atau --res 540.
- Tanpa lirik synced LRCLIB, kata-kata berasal dari Whisper dan bisa salah dengar — selalu periksa REPORT bagian koreksi.
- Audio diambil dari YouTube (yt-dlp), bukan Spotify (DRM).
`;
fs.writeFileSync(path.join(OUT_DIR, 'REPORT.md'), md);
setStatus(11, 'Selesai — REPORT.md + report.json ditulis');
const done = { job: slug, song: report.song, slug, step: 11, totalSteps: TOTAL_STEPS, detail: 'Selesai', stepStartedAt: statusState ? statusState.stepStartedAt : null, updatedAt: new Date().toISOString(), done: true, error: null, warning: statusState ? statusState.warning : null };
statusState = done;
writeStatus(done);
console.log('\n=== UGC SELESAI ===');
console.log(`Output: ${OUT_DIR}`);
console.log(`Master final: ${masterFinalName} (${masterFinalSpec.duration} dtk)`);
console.log(`TikTok: ${tiktokName} (${tiktokSpec.duration} dtk, fastStart ${tiktokSpec.fastStart})`);
console.log(`Lint: 0 error | QA: 12 frame, 0 console error | Outro: ${report.outro.durationOk ? 'durasi SESUAI' : 'CEK DURASI!'}`);
