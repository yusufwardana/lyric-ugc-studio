// lyric-ugc-studio — web UI server (Node.js, tanpa dependensi).
// Satu halaman form -> antrean job (satu job jalan dalam satu waktu) ->
// polling status.json -> contact sheet + link download master/TikTok.
//   PORT=3000 node server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  const proc = spawn('node', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  // Drain stdout/stderr — tanpa consumer, pipe penuh (64 KB) bisa memblokir
  // child yang banyak print (ugc.mjs menulis log ke console).
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', () => {});
  runningJob = { id, slug, proc };
  proc.on('exit', () => { if (runningJob && runningJob.id === id) runningJob = null; });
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
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 100000) req.destroy(); });
  req.on('end', () => {
    let data = {};
    try { data = JSON.parse(body || '{}'); } catch { return send(res, 400, JSON.stringify({ error: 'JSON tidak valid' })); }
    onData(data);
  });
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type });
  res.end(body);
}
function sendFile(res, file) {
  const mime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const stat = fs.statSync(file);
  res.writeHead(200, { 'Content-Length': stat.size, 'Content-Type': mime, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(file).pipe(res);
}
function listJobs() {
  if (!fs.existsSync(OUTPUT)) return [];
  return fs.readdirSync(OUTPUT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const s = path.join(OUTPUT, d.name, 'status.json');
      if (!fs.existsSync(s)) return { id: d.name, slug: d.name };
      try { return JSON.parse(fs.readFileSync(s, 'utf8')); } catch { return { id: d.name, slug: d.name }; }
    })
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;

  if (p === '/' || p === '/index.html') {
    return sendFile(res, path.join(ROOT, 'public', 'index.html'));
  }
  if (p === '/api/jobs' && req.method === 'GET') {
    return send(res, 200, JSON.stringify({ jobs: listJobs(), running: runningJob ? runningJob.id : null }));
  }
  // Wizard langkah 1: prepare — hanya langkah 1-3 ugc.mjs (audio + lirik +
  // jendela). Balas langsung; progress lewat GET /api/jobs/:slug/status.
  if (p === '/api/prepare' && req.method === 'POST') {
    if (runningJob) return send(res, 409, JSON.stringify({ error: 'Ada job yang sedang berjalan: ' + runningJob.id + '. Tunggu sampai selesai.' }));
    return readJsonBody(req, res, (data) => {
      if (!data.song || !String(data.song).trim()) return send(res, 400, JSON.stringify({ error: 'Judul lagu wajib diisi (mis. "Denny Caknan - Sinarengan").' }));
      const slug = slugifySong(data.song);
      const args = ['ugc.mjs', '--song', String(data.song), '--prepare-only'];
      if (data.url) args.push('--url', String(data.url));
      if (data.ts) args.push('--ts', String(data.ts));
      if (data.start) args.push('--start', String(data.start));
      if (data.duration) args.push('--duration', String(data.duration));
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
        const start = data.start ? String(data.start) : String(prep.winStart);
        const dur = data.duration ? String(data.duration) : String(prep.winDur);
        if (start) args.push('--start', start);
        if (dur) args.push('--duration', dur);
        if (data.res) args.push('--res', String(data.res));
        if (data.full) args.push('--full');
        if (data.smoke) args.push('--smoke', String(data.smoke));
        args.push('--out', path.join(OUTPUT, slug));
        return send(res, 200, JSON.stringify(startJob(args, slug)));
      }
      // Alur lama (langsung generate penuh dari judul lagu) — dipertahankan.
      if (!data.song || !String(data.song).trim()) return send(res, 400, JSON.stringify({ error: 'Judul lagu wajib diisi (mis. "Denny Caknan - Sinarengan").' }));
      const slug = slugifySong(data.song);
      const args = ['ugc.mjs', '--song', String(data.song)];
      if (data.url) args.push('--url', String(data.url));
      if (data.ts) args.push('--ts', String(data.ts));
      if (data.start) args.push('--start', String(data.start));
      if (data.duration) args.push('--duration', String(data.duration));
      if (data.res) args.push('--res', String(data.res));
      if (data.full) args.push('--full');
      if (data.smoke) args.push('--smoke', String(data.smoke));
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
    const full = path.resolve(OUTPUT, rel);
    if (!full.startsWith(OUTPUT) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return send(res, 404, JSON.stringify({ error: 'File tidak ditemukan' }));
    }
    return sendFile(res, full);
  }
  return send(res, 404, JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`lyric-ugc-studio UI: http://127.0.0.1:${PORT}/`);
});
