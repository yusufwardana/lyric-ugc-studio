#!/usr/bin/env node
// ============================================================================
// AUDIO SLICER, BPM DETECTOR & 120Hz ENVELOPE EXTRACTOR (Zero npm deps!)
// Requires: ffmpeg & ffprobe in PATH
// Usage:
//   node extract_audio_beats.mjs --input song.mp3 --start 141.75 --duration 36 --outdir ./assets
// Outputs:
//   <outdir>/edit.wav            (48kHz stereo PCM master for FFmpeg muxing)
//   <outdir>/edit.mp3            (320kbps preview audio for browser studio)
//   <outdir>/edit_envelopes.json (120Hz rms, bass, onset + measured bpm & beatPhase)
// ============================================================================

import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      args[k] = v;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.input) {
  console.error('Usage: node extract_audio_beats.mjs --input <song.mp3|wav> [--start 0] [--duration 36] [--fade-in 0.14] [--fade-out 1.6] [--fps 120] [--outdir ./assets]');
  process.exit(1);
}

const inputPath = path.resolve(args.input);
const startSec = Number(args.start || 0);
const durationSec = Number(args.duration || 36);
const fadeIn = Number(args['fade-in'] || 0.14);
const fadeOut = Number(args['fade-out'] || 1.6);
const fps = Number(args.fps || 120);
const outDir = path.resolve(args.outdir || './assets');

await fs.mkdir(outDir, { recursive: true });
const wavPath = path.join(outDir, 'edit.wav');
const mp3Path = path.join(outDir, 'edit.mp3');
const envPath = path.join(outDir, 'edit_envelopes.json');

const fadeOutStart = Math.max(0, durationSec - fadeOut);
const af = [
  fadeIn > 0 ? `afade=t=in:st=0:d=${fadeIn.toFixed(3)}` : null,
  fadeOut > 0 ? `afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOut.toFixed(3)}` : null,
].filter(Boolean).join(',');

function runFF(ffArgs) {
  const res = spawnSync('ffmpeg', ffArgs, { stdio: 'inherit', windowsHide: true });
  if (res.status !== 0) {
    console.error('FFmpeg exited with status', res.status);
    process.exit(res.status || 1);
  }
}

// 1. Slice clean 48kHz stereo WAV & 320kbps MP3
runFF([
  '-y', '-hide_banner', '-loglevel', 'warning',
  '-ss', String(startSec), '-t', String(durationSec),
  '-i', inputPath,
  ...(af ? ['-af', af] : []),
  '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le',
  wavPath,
]);

runFF([
  '-y', '-hide_banner', '-loglevel', 'warning',
  '-i', wavPath,
  '-c:a', 'libmp3lame', '-b:a', '320k', '-ar', '48000', '-ac', '2',
  mp3Path,
]);

// 2. Decode mono 12kHz PCM (fullband + 150Hz lowpass bass) into memory to compute 120Hz envelopes
function decodeMonoF32(filterStr) {
  const sr = 12000;
  const res = spawnSync('ffmpeg', [
    '-v', 'error', '-i', wavPath,
    ...(filterStr ? ['-af', filterStr] : []),
    '-ac', '1', '-ar', String(sr), '-f', 'f32le', 'pipe:1',
  ], { maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (res.status !== 0) throw new Error('PCM decode failed: ' + res.stderr?.toString());
  const buf = res.stdout;
  return { sr, samples: new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4)) };
}

const full = decodeMonoF32(null);
const low = decodeMonoF32('lowpass=f=150');
const vox = decodeMonoF32('highpass=f=300,lowpass=f=3400');

const totalFrames = Math.round(durationSec * fps);
const hop = full.sr / fps;
const rmsRaw = new Float32Array(totalFrames);
const bassRaw = new Float32Array(totalFrames);
const vocalRaw = new Float32Array(totalFrames);
const onsetRaw = new Float32Array(totalFrames);

let prevRms = 0;
let maxRms = 1e-6;
let maxBass = 1e-6;
let maxVocal = 1e-6;
let maxOnset = 1e-6;

for (let f = 0; f < totalFrames; f++) {
  const s0 = Math.floor(f * hop);
  const s1 = Math.min(full.samples.length, Math.floor((f + 1) * hop) + 1);
  let sumF = 0;
  let sumB = 0;
  let sumV = 0;
  const n = Math.max(1, s1 - s0);
  for (let i = s0; i < s1; i++) {
    const vf = full.samples[i] || 0;
    const vb = low.samples[i] || 0;
    const vv = vox.samples[i] || 0;
    sumF += vf * vf;
    sumB += vb * vb;
    sumV += vv * vv;
  }
  const r = Math.sqrt(sumF / n);
  const b = Math.sqrt(sumB / n);
  const v = Math.sqrt(sumV / n);
  const o = Math.max(0, r - prevRms);
  prevRms = r * 0.72 + prevRms * 0.28;

  rmsRaw[f] = r;
  bassRaw[f] = b;
  vocalRaw[f] = v;
  onsetRaw[f] = o;
  if (r > maxRms) maxRms = r;
  if (b > maxBass) maxBass = b;
  if (v > maxVocal) maxVocal = v;
  if (o > maxOnset) maxOnset = o;
}

const rms = Array.from(rmsRaw, (v) => Number((v / maxRms).toFixed(4)));
const bass = Array.from(bassRaw, (v) => Number((v / maxBass).toFixed(4)));
const vocal = Array.from(vocalRaw, (v) => Number((v / maxVocal).toFixed(4)));
const onset = Array.from(onsetRaw, (v) => Number((v / maxOnset).toFixed(4)));
const kick_120hz = bass.map((b, i) => Number(Math.min(1, b * 0.65 + onset[i] * 0.65).toFixed(4)));
const vocal_120hz = vocal;

// 3. Autocorrelation BPM & Beat Phase estimation (70..165 BPM)
const minLag = Math.round((60 / 165) * fps);
const maxLag = Math.round((60 / 70) * fps);
let bestLag = Math.round((60 / 120) * fps);
let bestScore = -1;

for (let lag = minLag; lag <= maxLag; lag++) {
  let acc = 0;
  const limit = totalFrames - lag;
  for (let i = 0; i < limit; i++) {
    acc += onset[i] * onset[i + lag];
  }
  const score = acc / Math.max(1, limit);
  if (score > bestScore) {
    bestScore = score;
    bestLag = lag;
  }
}

const bpm = Number(((60 * fps) / bestLag).toFixed(2));
let bestPhaseIdx = 0;
let bestPhaseScore = -1;
for (let p = 0; p < bestLag; p++) {
  let acc = 0;
  for (let i = p; i < totalFrames; i += bestLag) acc += onset[i] + bass[i] * 0.5;
  if (acc > bestPhaseScore) {
    bestPhaseScore = acc;
    bestPhaseIdx = p;
  }
}
const beatPhase = Number((bestPhaseIdx / fps).toFixed(4));

const payload = {
  fps,
  duration: durationSec,
  totalFrames,
  bpm,
  beatPhase,
  kick_120hz,
  vocal_120hz,
  rms_120hz: rms,
  rms,
  bass,
  onset,
};

await fs.writeFile(envPath, JSON.stringify(payload));
console.log('=== AUDIO EXTRACTION COMPLETE ===');
console.log({ wavPath, mp3Path, envPath, durationSec, fps, totalFrames, bpm, beatPhase });
