// Lyric //VSCode — web UI server (Node.js, tanpa dependensi).
// Satu halaman form -> antrean job (satu job jalan dalam satu waktu) ->
// polling status.json -> contact sheet + link download master/TikTok.
//   PORT=3000 node server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hasValue, normalizeRenderOptions } from './scripts/render_options.mjs';
import { searchLrclib, rankTracks, cleanAlbum } from './scripts/lrclib.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const OUTPUT = path.join(ROOT, 'output');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ttf': 'font/ttf', '.log': 'text/plain; charset=utf-8',
};

let runningJob = null; // { id, slug, proc }

const slugifySong = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'song';
function startJob(args, slug) {
  const id = `${slug}-${Date.now().toString(36)}`;
  // detached: job jalan sebagai process-group sendiri — cancel bisa kill
  // SELURUH grup (ugc.mjs + preview server + Whisper/Playwright) sekaligus.
  // Tanpa ini, SIGTERM ke node yang sedang spawnSync (QA/yt-dlp/outro)
  // tidak diproses sampai subprocess selesai, dan preview server bisa yatim.
  const dir = path.join(OUTPUT, slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ slug, song: args[args.indexOf('--song') + 1], step: 0, totalSteps: 11, done: false, error: null, detail: 'Memulai job', updatedAt: new Date().toISOString() }));
  const proc = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  // Drain stdout/stderr — tanpa consumer, pipe penuh (64 KB) bisa memblokir
  // child yang banyak print (ugc.mjs menulis log ke console).
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', () => {});
  runningJob = { id, slug, proc };
  proc.on('exit', () => { if (runningJob && runningJob.id === id) runningJob = null; });
  proc.on('error', (error) => {
    if (runningJob && runningJob.id === id) runningJob = null;
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ slug, done: true, error: 'Tidak dapat memulai job: ' + error.message, updatedAt: new Date().toISOString() }));
  });
  return { jobId: id, slug };
}
// Bunuh proses job beserta SEMUA anaknya (grup). Di Windows tidak ada process
// group kill (kill(-pid) tidak berlaku) — fallback ke proc.kill biasa.
function killJobProc(proc, sig) {
  if (process.platform !== 'win32' && proc.pid) {
    try { process.kill(-proc.pid, sig); return; } catch { /* fallback di bawah */ }
  }
  try { proc.kill(sig); } catch { /* already dead */ }
}
function readJsonBody(req, res, onData) {
  let body = '', tooLarge = false;
  req.setEncoding('utf8');
  req.on('data', (c) => {
    if (tooLarge) return;
    body += c;
    if (Buffer.byteLength(body) > 100000) { tooLarge = true; body = ''; send(res, 413, JSON.stringify({ error: 'Request terlalu besar' })); }
  });
  req.on('end', () => {
    if (tooLarge) return;
    let data;
    try {
      data = JSON.parse(body || '{}');
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('JSON harus berupa object');
      data = normalizeRenderOptions(data);
    } catch (error) { return send(res, 400, JSON.stringify({ error: error.message })); }
    // Check after the complete body has arrived; two uploads must not start two jobs.
    if (runningJob) return send(res, 409, JSON.stringify({ error: 'Ada job yang sedang berjalan: ' + runningJob.id + '. Tunggu sampai selesai.' }));
    try { onData(data); } catch { send(res, 500, JSON.stringify({ error: 'Gagal memproses request' })); }
  });
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type });
  res.end(body);
}
function sendFile(req, res, file) {
  const mime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const { size } = fs.statSync(file);
  const headers = { 'Content-Type': mime, 'Content-Length': size, 'Accept-Ranges': 'bytes' };
  // Range applies only to GET. HEAD exposes full representation metadata.
  if (req.method === 'HEAD') { res.writeHead(200, headers); return res.end(); }
  const match = req.method === 'GET' && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = size - 1, status = 200;
  if (match && (match[1] || match[2])) {
    const first = match[1] ? Number(match[1]) : null;
    const last = match[2] ? Number(match[2]) : null;
    // Oversized integers cannot identify a byte accurately; ignore that header.
    if ((first === null || Number.isSafeInteger(first)) && (last === null || Number.isSafeInteger(last))) {
      start = first === null ? Math.max(0, size - last) : first;
      end = first === null || last === null ? size - 1 : Math.min(last, size - 1);
      if (!size || start >= size || start > end) {
        res.writeHead(416, { ...headers, 'Content-Length': 0, 'Content-Range': 'bytes */' + size });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
      headers['Content-Length'] = end - start + 1;
    }
  }
  res.writeHead(status, headers);
  if (!size) return res.end();
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
function inside(base, file) {
  const rel = path.relative(base, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}
function outputFile(rel) {
  const file = path.resolve(OUTPUT, rel);
  if (!inside(OUTPUT, file) || !fs.existsSync(file)) return null;
  const real = fs.realpathSync(file);
  return inside(fs.realpathSync(OUTPUT), real) && fs.statSync(real).isFile() ? real : null;
}
function pushRenderOpts(args, data) {
  if (data.res) args.push('--res', String(data.res));
  if (data.full) args.push('--full');
  if (data.smoke) args.push('--smoke', String(data.smoke));
  if (data.outro) args.push('--outro');
  if (data.whisperModel) args.push('--whisper-model', String(data.whisperModel));
  if (data.theme) args.push('--theme', String(data.theme));
  if (data.branch) args.push('--branch', String(data.branch));
  if (data.termNote) args.push('--term-note', String(data.termNote));
}
function listJobs() {
  if (!fs.existsSync(OUTPUT)) return [];
  return fs.readdirSync(OUTPUT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const s = path.join(OUTPUT, d.name, 'status.json');
      if (!fs.existsSync(s)) return { id: d.name, slug: d.name };
      try { return { ...JSON.parse(fs.readFileSync(s, 'utf8')), slug: d.name }; } catch { return { id: d.name, slug: d.name }; }
    })
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}
// Pencarian lagu: HANYA track dengan lirik synced di LRCLIB yang dikembalikan,
// diurutkan oleh peringkat yang sama dengan ugc.mjs. Cache 10 menit supaya
// mengetik di UI tidak membanjiri lrclib.net.
const lrclibCache = new Map();
const LRCLIB_CACHE_TTL = 10 * 60 * 1000;
async function searchTracks(query) {
  const key = query.toLowerCase();
  const hit = lrclibCache.get(key);
  if (hit && Date.now() - hit.at < LRCLIB_CACHE_TTL) return hit.value;
  const tracks = await searchLrclib(query, { limit: 40 });
  const results = rankTracks(tracks, { query })
    .filter((entry) => entry.acceptable)
    .slice(0, 8)
    .map((entry) => ({
      id: entry.track.id,
      trackName: entry.track.trackName,
      artistName: entry.track.artistName,
      albumName: cleanAlbum(entry.track.albumName),
      duration: Number(entry.track.duration) || null,
      score: entry.score,
      synced: true,
    }));
  lrclibCache.set(key, { at: Date.now(), value: results });
  return results;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  try { decodeURIComponent(p); } catch { return send(res, 400, JSON.stringify({ error: 'URL tidak valid' })); }

  if (p === '/' || p === '/index.html') {
    return sendFile(req, res, path.join(ROOT, 'public', 'index.html'));
  }
  if (p === '/api/jobs' && req.method === 'GET') {
    return send(res, 200, JSON.stringify({ jobs: listJobs(), running: runningJob ? runningJob.id : null }));
  }
  // Pencarian lagu di katalog LRCLIB — hanya track dengan lirik synced.
  if (p === '/api/lrclib/search' && req.method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    if (q.length < 2) return send(res, 400, JSON.stringify({ error: 'Kata kunci minimal 2 karakter' }));
    if (q.length > 120) return send(res, 400, JSON.stringify({ error: 'Kata kunci terlalu panjang' }));
    try {
      return send(res, 200, JSON.stringify({ query: q, results: await searchTracks(q) }));
    } catch (error) {
      return send(res, 502, JSON.stringify({ error: 'Pencarian LRCLIB gagal: ' + error.message }));
    }
  }
  // Wizard langkah 1: prepare — hanya langkah 1-3 ugc.mjs (audio + lirik +
  // jendela). Balas langsung; progress lewat GET /api/jobs/:slug/status.
  if (p === '/api/prepare' && req.method === 'POST') {
    if (runningJob) return send(res, 409, JSON.stringify({ error: 'Ada job yang sedang berjalan: ' + runningJob.id + '. Tunggu sampai selesai.' }));
    return readJsonBody(req, res, (data) => {
      if (!data.song || !String(data.song).trim()) return send(res, 400, JSON.stringify({ error: 'Judul lagu wajib diisi (mis. "Denny Caknan - Sinarengan").' }));
      const slug = slugifySong(data.song);
      const args = ['ugc.mjs', '--song', String(data.song), '--prepare-only'];
      if (data.artist) args.push('--artist', String(data.artist));
      if (data.title) args.push('--title', String(data.title));
      if (data.lrclibId) args.push('--lrclib-id', String(data.lrclibId));
      if (data.trackDuration) args.push('--lrclib-duration', String(data.trackDuration));
      // Default wizard: lirik WAJIB dari LRCLIB (synced). Checkbox
      // "Lanjut tanpa LRCLIB" mengizinkan fallback transkrip Whisper.
      if (data.allowWhisper !== true) args.push('--lrclib-only');
      if (data.url) args.push('--url', String(data.url));
      if (data.ts) args.push('--ts', String(data.ts));
      if (hasValue(data.start)) args.push('--start', String(data.start));
      if (hasValue(data.duration)) args.push('--duration', String(data.duration));
      if (data.res) args.push('--res', String(data.res));
      args.push('--out', path.join(OUTPUT, slug));
      return send(res, 200, JSON.stringify(startJob(args, slug)));
    });
  }
  // Wizard langkah 2: ambil hasil prepare (lirik + jendela) untuk diedit.
  if (p.startsWith('/api/jobs/') && p.endsWith('/prepare') && req.method === 'GET') {
    const slug = decodeURIComponent(p.split('/')[3]);
    if (!/^[a-z0-9-]+$/.test(slug)) return send(res, 400, JSON.stringify({ error: 'Slug tidak valid' }));
    const f = path.join(OUTPUT, slug, 'prepare.json');
    if (!fs.existsSync(f)) return send(res, 404, JSON.stringify({ error: 'Prepare belum selesai / tidak ditemukan — jalankan langkah 1 dulu.' }));
    return send(res, 200, fs.readFileSync(f, 'utf8'));
  }
  if (p === '/api/generate' && req.method === 'POST') {
    if (runningJob) return send(res, 409, JSON.stringify({ error: 'Ada job yang sedang berjalan: ' + runningJob.id + '. Tunggu sampai selesai.' }));
    return readJsonBody(req, res, (data) => {
      // Wizard langkah 3: {slug, lyrics, ts?, start?, duration?, res?, full?}
      // Lirik hasil edit dipakai sebagai ground truth (via --lyrics-file),
      // audio dipakai ulang dari hasil prepare (via --reuse) — tanpa download ulang.
      if (data.slug && data.lyrics !== undefined) {
        const slug = String(data.slug);
        if (!/^[a-z0-9-]+$/.test(slug)) return send(res, 400, JSON.stringify({ error: 'Slug tidak valid' }));
        const prepFile = path.join(OUTPUT, slug, 'prepare.json');
        if (!fs.existsSync(prepFile)) return send(res, 404, JSON.stringify({ error: 'Prepare tidak ditemukan — jalankan langkah 1 dulu.' }));
        let prep;
        try { prep = JSON.parse(fs.readFileSync(prepFile, 'utf8')); } catch { return send(res, 400, JSON.stringify({ error: 'prepare.json rusak' })); }
        const lyricsText = String(data.lyrics);
        const args = ['ugc.mjs', '--song', String(prep.song), '--reuse', path.join(OUTPUT, slug, 'project')];
        // Lirik kosong = tidak ada edit -> pakai lirik asli (LRCLIB/Whisper)
        // dari hasil prepare; lirik berisi -> tulis & pakai sebagai --lyrics-file.
        if (lyricsText.trim()) {
          fs.writeFileSync(path.join(OUTPUT, slug, 'lyrics_edit.txt'), lyricsText.endsWith('\n') ? lyricsText : lyricsText + '\n');
          args.push('--lyrics-file', path.join(OUTPUT, slug, 'lyrics_edit.txt'));
        }
        const ts = data.ts ? String(data.ts) : (prep.tsFile || '');
        if (ts) args.push('--ts', ts);
        const start = hasValue(data.start) ? String(data.start) : String(prep.winStart);
        const dur = hasValue(data.duration) ? String(data.duration) : String(prep.winDur);
        if (start) args.push('--start', start);
        if (dur) args.push('--duration', dur);
        pushRenderOpts(args, data);
        args.push('--out', path.join(OUTPUT, slug));
        return send(res, 200, JSON.stringify(startJob(args, slug)));
      }
      // Alur lama (langsung generate penuh dari judul lagu) — dipertahankan.
      if (!data.song || !String(data.song).trim()) return send(res, 400, JSON.stringify({ error: 'Judul lagu wajib diisi (mis. "Denny Caknan - Sinarengan").' }));
      const slug = slugifySong(data.song);
      const args = ['ugc.mjs', '--song', String(data.song)];
      if (data.url) args.push('--url', String(data.url));
      if (data.ts) args.push('--ts', String(data.ts));
      if (hasValue(data.start)) args.push('--start', String(data.start));
      if (hasValue(data.duration)) args.push('--duration', String(data.duration));
      pushRenderOpts(args, data);
      args.push('--out', path.join(OUTPUT, slug));
      return send(res, 200, JSON.stringify(startJob(args, slug)));
    });
  }
  // Status diperkaya (tanpa mengubah isi file status.json):
  // - stepElapsedSec: detik sejak langkah aktif mulai (dari stepStartedAt,
  //   fallback updatedAt) — UI menampilkan "sudah X mnt" + banner macet.
  // - alive: true bila server masih memantau proses job ini (runningJob).
  // - stalled: true bila job belum selesai TAPI prosesnya tidak terpantau
  //   server (server restart / proses mati / dibunuh / PC sleep) — job ini
  //   tidak akan lanjut; UI menampilkan banner stalled + tombol mulai ulang.
  if (p.startsWith('/api/jobs/') && p.endsWith('/status') && req.method === 'GET') {
    const slug = decodeURIComponent(p.split('/')[3]);
    if (!/^[a-z0-9-]+$/.test(slug)) return send(res, 400, JSON.stringify({ error: 'Slug tidak valid' }));
    const f = path.join(OUTPUT, slug, 'status.json');
    if (!fs.existsSync(f)) return send(res, 404, JSON.stringify({ error: 'Job tidak ditemukan' }));
    let s;
    try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return send(res, 500, JSON.stringify({ error: 'status.json rusak' })); }
    const alive = !!(runningJob && runningJob.slug === slug);
    const since = s.stepStartedAt || s.updatedAt;
    const stepElapsedSec = since ? Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 1000)) : null;
    const stalled = !s.done && !alive;
    return send(res, 200, JSON.stringify({ ...s, stepElapsedSec, alive, stalled }));
  }
  // Batalkan job: kill proses bila masih terpantau server, lalu tandai
  // status.json sebagai dibatalkan supaya UI berhenti polling dan user bisa
  // mulai ulang. Hanya menyentuh job dengan slug ini — job lain aman.
  // - 404: slug/status tidak ada. 409: job sudah selesai (tidak ada yang dibatalkan).
  // - Job stalled (tidak ada proses berjalan tapi belum selesai) BOLEH dibatalkan:
  //   itu justru jalan keluar dari banner stalled.
  if (p.startsWith('/api/jobs/') && p.endsWith('/cancel') && req.method === 'POST') {
    const slug = decodeURIComponent(p.split('/')[3]);
    if (!/^[a-z0-9-]+$/.test(slug)) return send(res, 400, JSON.stringify({ error: 'Slug tidak valid' }));
    const f = path.join(OUTPUT, slug, 'status.json');
    if (!fs.existsSync(f)) return send(res, 404, JSON.stringify({ error: 'Job tidak ditemukan: ' + slug }));
    let s;
    try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return send(res, 500, JSON.stringify({ error: 'status.json rusak' })); }
    if (s.done) return send(res, 409, JSON.stringify({ error: 'Job sudah selesai (' + (s.error ? 'gagal: ' + s.error : 'selesai') + ') — tidak ada yang dibatalkan.' }));
    const job = runningJob && runningJob.slug === slug ? runningJob : null;
    if (job) {
      // Kill grup: SIGTERM ke seluruh grup (node + preview server + anak
      // Whisper/Playwright). Penting saat node sedang spawnSync (QA/yt-dlp):
      // handler SIGTERM-nya tidak bisa jalan selama event loop terblokir,
      // tapi sinyal grup tetap membunuh semua proses sekaligus.
      killJobProc(job.proc, 'SIGTERM');
      // Paksa mati bila 5 dtk kemudian belum keluar (pengaman saja).
      setTimeout(() => { killJobProc(job.proc, 'SIGKILL'); }, 5000);
    }
    const cancelled = { ...s, detail: 'Dibatalkan user', updatedAt: new Date().toISOString(), done: true, error: 'Dibatalkan user' };
    fs.writeFileSync(f, JSON.stringify(cancelled, null, 2));
    return send(res, 200, JSON.stringify({ ok: true, slug, cancelled: true, wasRunning: !!job }));
  }
  if (p.startsWith('/output/')) {
    const rel = decodeURIComponent(p.slice('/output/'.length));
    const full = outputFile(rel);
    if (!full) {
      return send(res, 404, JSON.stringify({ error: 'File tidak ditemukan' }));
    }
    return sendFile(req, res, full);
  }
  return send(res, 404, JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Lyric //VSCode UI: http://127.0.0.1:${PORT}/`);
});
