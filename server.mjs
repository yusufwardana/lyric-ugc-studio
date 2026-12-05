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
  if (p === '/api/generate' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 100000) req.destroy(); });
    req.on('end', () => {
      if (runningJob) return send(res, 409, JSON.stringify({ error: 'Ada job yang sedang berjalan: ' + runningJob.id + '. Tunggu sampai selesai.' }));
      let data = {};
      try { data = JSON.parse(body || '{}'); } catch { return send(res, 400, JSON.stringify({ error: 'JSON tidak valid' })); }
      if (!data.song || !String(data.song).trim()) return send(res, 400, JSON.stringify({ error: 'Judul lagu wajib diisi (mis. "Denny Caknan - Sinarengan").' }));
      const slug = String(data.song).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'song';
      const id = `${slug}-${Date.now().toString(36)}`;
      const args = ['ugc.mjs', '--song', String(data.song)];
      if (data.url) args.push('--url', String(data.url));
      if (data.start) args.push('--start', String(data.start));
      if (data.duration) args.push('--duration', String(data.duration));
      if (data.res) args.push('--res', String(data.res));
      if (data.full) args.push('--full');
      if (data.smoke) args.push('--smoke', String(data.smoke));
      args.push('--out', path.join(OUTPUT, slug));
      const proc = spawn('node', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
      runningJob = { id, slug, proc };
      proc.on('exit', () => { if (runningJob && runningJob.id === id) runningJob = null; });
      return send(res, 200, JSON.stringify({ jobId: id, slug }));
    });
    return;
  }
  if (p.startsWith('/api/jobs/') && p.endsWith('/status') && req.method === 'GET') {
    const slug = decodeURIComponent(p.split('/')[3]);
    const f = path.join(OUTPUT, slug, 'status.json');
    if (!fs.existsSync(f)) return send(res, 404, JSON.stringify({ error: 'Job tidak ditemukan' }));
    return send(res, 200, fs.readFileSync(f, 'utf8'));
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
