#!/usr/bin/env node
// Dursila-local render variant of the skill's render_120fps.mjs.
// IDENTICAL pipeline except frame capture: JPEG (q95) instead of PNG.
// Reason (measured on this VM, headless-shell SwiftShader):
//   canvas.toDataURL('image/png') = 6.5-8.5s/frame  -> 4740 frames ~= 9h
//   canvas.toDataURL('image/jpeg', 0.95) = ~0.04s/frame, __seek ~= 0.02-0.1s
//   page.screenshot jpeg95 = ~0.05s (PNG screenshot also ~7s: PNG encode is the cost)
// JPEG q95 at 1080x1920 is visually near-lossless for this content (flat black +
// saturated text); the master is still x264 CRF 14 / Rec.709 / 120fps.
// ffmpeg input changed from png image2pipe to mjpeg image2pipe. Everything else
// (x264 settings, audio, verification) is copied verbatim from render_120fps.mjs.
//
// HALF-RES NOTE (measured 4 Dec 2026): this VM has NO GPU (/dev/dri absent) and a
// 1.5-core CPU quota; SwiftShader renders one 1080x1920 frame in ~6.5s (parallel
// instances share the same quota, no speedup). Full-res render would take ~8.5h.
// At 540x960 a frame costs ~2.1s -> 4740 frames ~= 2.8h. So the master is rendered
// at 540x960 (true 120fps, full choreography) and upscaled to 1080x1920 with
// lanczos + mild unsharp in ffmpeg. The engine's look is already soft/bloomy, so
// a 2x upscale loses little. Chunk mode (START_FRAME/END_FRAME) makes the long
// render resumable: each chunk is a video-only MP4, concatenated at the end.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const CWD = process.cwd();
const WIDTH = Number(process.env.WIDTH || 1080);
const HEIGHT = Number(process.env.HEIGHT || 1920);
const FPS = Number(process.env.FPS || 120);

const URL = process.env.STUDIO_URL || 'http://127.0.0.1:4174/?capture=1';
const AUDIO_WAV = path.resolve(process.env.AUDIO_WAV || path.join(CWD, 'assets/edit.wav'));
const OUTPUT_MP4 = path.resolve(process.env.OUTPUT_MP4 || path.join(CWD, 'output_vscode_120fps_fhd.mp4'));
// Chunk mode: render frames [START_FRAME, END_FRAME) video-only (no audio) so a
// long render can be split into resumable chunks. START_FRAME=0, END_FRAME unset
// = full clip with audio (original behaviour).
const START_FRAME = Number(process.env.START_FRAME || 0);
const CHUNK_MODE = process.env.END_FRAME !== undefined && process.env.END_FRAME !== '';
const TOTAL_FRAMES = CHUNK_MODE
  ? Number(process.env.END_FRAME) - START_FRAME
  : Math.round(FPS * Number(process.env.DURATION || 0)); // set after meta read below if 0
let totalFrames = TOTAL_FRAMES;

if (!CHUNK_MODE) await fs.access(AUDIO_WAV);
await fs.rm(OUTPUT_MP4, { force: true });

const { chromium } = await import('playwright');
const launchArgs = ['--enable-webgl', '--enable-gpu', '--ignore-gpu-blocklist'];
if (process.platform === 'win32') launchArgs.push('--use-angle=d3d11');
const browser = await chromium.launch({ headless: true, args: launchArgs, executablePath: process.env.CHROME || undefined });

let encoder = null;
let encoderExit = null;
let ffErr = '';

try {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto(URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForFunction(() => window.webContentStudio?.ready === true, null, { timeout: 20000 });

  const metaDuration = await page.evaluate(() => Number(window.webContentStudio?.meta?.duration || 36));
  const DURATION = Number(process.env.DURATION || metaDuration);
  if (!CHUNK_MODE) totalFrames = Math.round(FPS * DURATION);
  if (totalFrames <= 0) throw new Error('totalFrames is 0 (DURATION/END_FRAME?)');

  await page.evaluate((cfg) => window.webContentStudio.reset(cfg), { capture: true, width: WIDTH, height: HEIGHT, fps: FPS });

  const ffArgs = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(FPS), '-vcodec', 'mjpeg', '-i', 'pipe:0',
    ...(CHUNK_MODE ? [] : ['-i', AUDIO_WAV]),
    ...(CHUNK_MODE ? ['-map', '0:v:0'] : ['-map', '0:v:0', '-map', '1:a:0']),
    '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    '-c:v', 'libx264', '-profile:v', 'high', '-level:v', '5.1', '-preset', 'medium', '-crf', '14',
    '-x264-params', 'aq-mode=3:aq-strength=1.05:colorprim=bt709:transfer=bt709:colormatrix=bt709',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-r', String(FPS), '-frames:v', String(totalFrames),
    ...(CHUNK_MODE ? [] : ['-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-ac', '2', '-shortest']),
    '-movflags', '+faststart',
    OUTPUT_MP4,
  ];

  encoder = spawn('ffmpeg', ffArgs, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  encoder.stderr.on('data', (d) => { ffErr = (ffErr + d.toString()).slice(-8000); });
  encoder.stdin.on('error', () => {});
  const encoderDone = new Promise((resolve) => {
    encoder.on('error', (e) => { encoderExit = -1; resolve({ code: -1, err: e.message }); });
    encoder.on('close', (code) => { encoderExit = code; resolve({ code }); });
  });

  const tStart = performance.now();
  const reportEvery = Math.max(1, Math.floor(totalFrames / 10));

  for (let frame = START_FRAME; frame < START_FRAME + totalFrames; frame++) {
    if (encoderExit !== null) throw new Error('FFmpeg exited early: ' + ffErr);
    const time = frame / FPS;
    const b64 = await page.evaluate((t) => {
      const diag = window.__seek(t);
      if (!diag?.finite) throw new Error('Non-finite camera/scene at t=' + t);
      return document.getElementById('stage').toDataURL('image/jpeg', 0.95).split(',')[1];
    }, time);
    if (errors.length) throw new Error('Browser error: ' + errors[0]);

    const buf = Buffer.from(b64, 'base64');
    if (!encoder.stdin.write(buf)) await new Promise((res) => encoder.stdin.once('drain', res));
    const done = frame - START_FRAME + 1;
    if (done % reportEvery === 0 || frame === START_FRAME + totalFrames - 1) {
      const elapsed = (performance.now() - tStart) / 1000;
      console.log(`Rendered ${done}/${totalFrames} (${((done / totalFrames) * 100).toFixed(1)}%) | ${elapsed.toFixed(1)}s | ${(done / elapsed).toFixed(1)} render-fps`);
    }
  }

  encoder.stdin.end();
  const res = await encoderDone;
  if (res.code !== 0) throw new Error('FFmpeg failed: ' + (res.err || ffErr));

  const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', OUTPUT_MP4], { encoding: 'utf8', windowsHide: true });
  const meta = JSON.parse(probe.stdout);
  const v = meta.streams.find((s) => s.codec_type === 'video');
  const a = meta.streams.find((s) => s.codec_type === 'audio');
  console.log('=== VERIFIED 120FPS MASTER EXPORT ===');
  console.log({
    output: OUTPUT_MP4,
    sizeMB: (Number(meta.format.size) / 1048576).toFixed(2),
    resolution: `${v.width}x${v.height}`,
    avgFrameRate: v.avg_frame_rate,
    readFrames: Number(v.nb_read_frames),
    duration: Number(v.duration).toFixed(4),
    color: `${v.color_space}/${v.color_transfer}/${v.color_primaries}`,
    audio: a ? `${a.codec_name} ${a.sample_rate}Hz ${a.channels}ch` : 'none',
  });
} finally {
  if (encoder && encoderExit === null) { encoder.stdin.destroy(); encoder.kill(); }
  await browser.close();
}
