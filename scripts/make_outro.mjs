#!/usr/bin/env node
// ============================================================================
// COSMICLABS outro card — reusable FFmpeg helper for Lyric //VSCode.
//
// Founder decision (5 Dec 2026): after the Terminal Dive ends, every video
// carries a 2-second outro card — pure OLED black #000000, "COSMICLABS"
// large in the centre + "cosmiclabs.web.id" small below it, Cascadia Code
// (the same font as the video), white / light grey, no other colours or
// logos. The outro is appended to BOTH the 1080x1920 @120fps master AND
// the TikTok HD 60fps version, so total duration = clip + 2.0s.
//
// Implementation (deliberate): the outro is a separate FFmpeg clip
// (drawtext) concatenated onto the finished video. engine.js and
// choreography.js are NEVER touched, so output parity with the
// Dursila/Sinarengan ZIP packages is preserved.
//
// Usage:
//   Clip only:
//     node scripts/make_outro.mjs --out outro.mp4 --fps 120
//       [--duration 2] [--font <CascadiaCode.ttf>] [--text COSMICLABS]
//       [--sub cosmiclabs.web.id] [--width 1080 --height 1920]
//   Append to a finished video (re-encodes with the matching profile):
//     node scripts/make_outro.mjs --input master.mp4 --output final.mp4
//       --profile master|tiktok [--font ...] [--duration 2]
//   Extract one frame (verification screenshot):
//     node scripts/make_outro.mjs --frame final.mp4 --at 40.5 --out frame.png
//
// Profiles:
//   master : 1080x1920, 120fps CFR, H.264 High L5.1, CRF 14, Rec.709,
//            AAC 320k 48kHz stereo, faststart (same as render_120fps_jpeg)
//   tiktok : 1080x1920, 60fps CFR, H.264 High L4.2, CRF 15, Rec.709,
//            AAC 256k 48kHz stereo, faststart, maxrate 15M
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) opt[args[i].slice(2)] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : 'true';
}
const OUTRO_TEXT = opt.text || 'COSMICLABS';
const OUTRO_SUB = opt.sub || 'cosmiclabs.web.id';
const OUTRO_DUR = Number(opt.duration || 2);
const WIDTH = Number(opt.width || 1080);
const HEIGHT = Number(opt.height || 1920);
const FONT = path.resolve(opt.font || path.join(process.cwd(), 'assets', 'CascadiaCode.ttf'));

function ff(ffArgs, label) {
  const r = spawnSync('ffmpeg', ffArgs, { encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`[${label}] ffmpeg failed:\n${r.stderr || r.stdout || ''}`);
    process.exit(1);
  }
  return r;
}
function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffprobe failed on ' + file + ': ' + r.stderr);
  const meta = JSON.parse(r.stdout);
  const v = meta.streams.find((s) => s.codec_type === 'video');
  const a = meta.streams.find((s) => s.codec_type === 'audio');
  const [num, den] = String(v.r_frame_rate || v.avg_frame_rate || '30/1').split('/').map(Number);
  return {
    duration: Number(meta.format.duration),
    width: v.width, height: v.height,
    fps: den ? num / den : 30,
    codec: v.codec_name, profile: v.profile, level: v.level,
    hasAudio: !!a,
    audioCodec: a ? a.codec_name : null,
  };
}
const escDraw = (s) => s.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%');
const escFont = (p) => p.replace(/\\/g, '/').replace(/:/g, '\\:');

function buildOutroClip(outPath, fps, profile, width = WIDTH, height = HEIGHT) {
  if (!fs.existsSync(FONT)) {
    console.error('Font not found: ' + FONT + ' (pass --font <CascadiaCode.ttf>)');
    process.exit(2);
  }
  const mainSize = Math.round(width * 0.102); // ~110px at 1080 wide
  const subSize = Math.round(width * 0.041);  // ~44px
  const fontArg = escFont(FONT);
  const vf = [
    `drawtext=fontfile='${fontArg}':text='${escDraw(OUTRO_TEXT)}':fontsize=${mainSize}:fontcolor=white:x=(w-text_w)/2:y=(h-text_h)/2-70`,
    `drawtext=fontfile='${fontArg}':text='${escDraw(OUTRO_SUB)}':fontsize=${subSize}:fontcolor=#cbd5e1:x=(w-text_w)/2:y=(h-text_h)/2+90`,
  ].join(',');
  const isTik = profile === 'tiktok';
  ff([
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=black:s=${width}x${height}:r=${fps}:d=${OUTRO_DUR}`,
    '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${OUTRO_DUR}`,
    '-vf', vf,
    '-c:v', 'libx264', '-profile:v', 'high', '-level:v', isTik ? '4.2' : '5.1',
    '-preset', 'medium', '-crf', isTik ? '15' : '14',
    '-x264-params', 'aq-mode=3:aq-strength=1.05:colorprim=bt709:transfer=bt709:colormatrix=bt709',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-r', String(fps), '-fps_mode', 'cfr',
    '-c:a', 'aac', '-b:a', isTik ? '256k' : '320k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart',
    outPath,
  ], 'outro-clip');
  return probe(outPath);
}

function appendOutro(input, output, profile) {
  const meta = probe(input);
  const fps = Math.round(meta.fps);
  const tmpClip = output + '.outro-tmp.mp4';
  buildOutroClip(tmpClip, fps, profile, meta.width, meta.height);
  const isTik = profile === 'tiktok';
  ff([
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', input, '-i', tmpClip,
    '-filter_complex', '[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[vc][a];[vc]scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv[v]',
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-profile:v', 'high', '-level:v', isTik ? '4.2' : '5.1',
    '-preset', 'medium', '-crf', isTik ? '15' : '14',
    ...(isTik ? ['-maxrate', '15M', '-bufsize', '24M', '-g', '120', '-keyint_min', '120', '-sc_threshold', '0', '-bf', '2'] : []),
    '-x264-params', 'aq-mode=3:aq-strength=1.05:colorprim=bt709:transfer=bt709:colormatrix=bt709',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-r', String(fps), '-fps_mode', 'cfr',
    '-c:a', 'aac', '-b:a', isTik ? '256k' : '320k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart',
    output,
  ], 'outro-append');
  fs.rmSync(tmpClip, { force: true });
  const outMeta = probe(output);
  const expected = meta.duration + OUTRO_DUR;
  const ok = Math.abs(outMeta.duration - expected) <= 0.2;
  console.log(JSON.stringify({
    input, output, profile,
    inputDuration: Number(meta.duration.toFixed(3)),
    outroDuration: OUTRO_DUR,
    outputDuration: Number(outMeta.duration.toFixed(3)),
    expectedDuration: Number(expected.toFixed(3)),
    resolution: `${outMeta.width}x${outMeta.height}`,
    fps: outMeta.fps,
    durationOk: ok,
  }, null, 2));
  if (!ok) { console.error('OUTRO DURATION MISMATCH'); process.exit(1); }
  return outMeta;
}

if (opt.frame) {
  const at = Number(opt.at || 1);
  const out = opt.out || 'outro_frame.png';
  ff(['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(at), '-i', opt.frame, '-frames:v', '1', out], 'outro-frame');
  console.log('frame -> ' + out);
} else if (opt.input && opt.output) {
  appendOutro(path.resolve(opt.input), path.resolve(opt.output), opt.profile || 'master');
} else if (opt.out) {
  const fps = Number(opt.fps || 120);
  const meta = buildOutroClip(path.resolve(opt.out), fps, opt.profile || 'master');
  console.log(JSON.stringify({ outroClip: opt.out, ...meta }, null, 2));
} else {
  console.error('Usage: node scripts/make_outro.mjs --out outro.mp4 --fps 120 | --input in.mp4 --output out.mp4 --profile master|tiktok | --frame in.mp4 --at <sec> --out frame.png');
  process.exit(2);
}
