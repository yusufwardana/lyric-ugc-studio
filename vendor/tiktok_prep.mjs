#!/usr/bin/env node
// ============================================================================
// CLEAN TIKTOK HD 60FPS PREPARER (100% Local, Zero Watermark, Zero Spoofing)
// Converts high-fps/1080p/4K masters into TikTok's optimal HD ingest spec:
//   1080x1920 (SAR 1:1) | 60.00 fps CFR | H.264 High Level 4.2 | Rec.709
//   Dark-Scene AQ (aq-mode=3) | Optical 2:1 shutter blend for >=100fps inputs
//   Clean ISO-BMFF FastStart (moov before mdat) | Pristine AAC-LC 48kHz stereo
// Usage: node tiktok_prep.mjs <input.mp4> <output.mp4>
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

if (!process.argv[2]) {
  console.error('Usage: node tiktok_prep.mjs <input.mp4> [output.mp4]');
  process.exit(1);
}

const inputPath = path.resolve(process.argv[2]);
const defaultOut = inputPath.replace(/\.mp4$/i, '_TIKTOK_HD_60FPS.mp4');
const outputPath = path.resolve(process.argv[3] || defaultOut);

if (!fs.existsSync(inputPath)) {
  console.error('Input file not found:', inputPath);
  process.exit(1);
}

const probeIn = spawnSync(
  'ffprobe',
  ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'json', inputPath],
  { encoding: 'utf8', windowsHide: true }
);
if (probeIn.status !== 0) {
  console.error('ffprobe failed:', probeIn.stderr);
  process.exit(1);
}
const inStream = JSON.parse(probeIn.stdout).streams[0];
const [num, den] = String(inStream.r_frame_rate || '60/1').split('/').map(Number);
const inFps = den ? num / den : 60;
const isHighFps = inFps >= 100;

const vfChain = [
  ...(isHighFps ? ["tmix=frames=2:weights='2 1'", "select='not(mod(n,2))'", 'setpts=N/60/TB'] : []),
  'scale=1080:1920:flags=lanczos:force_original_aspect_ratio=decrease',
  'pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black',
  'setsar=1:1',
  'unsharp=3:3:0.32:3:3:0.0',
  'format=yuv420p',
  'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
].join(',');

console.log(`Preparing TikTok HD 60fps from ${path.basename(inputPath)} (${inStream.width}x${inStream.height} @ ${inFps.toFixed(2)}fps)...`);

const ffArgs = [
  '-y', '-hide_banner', '-loglevel', 'warning',
  '-i', inputPath,
  '-map', '0:v:0', '-map', '0:a:0?',
  '-map_metadata', '-1', '-map_chapters', '-1',
  '-vf', vfChain,
  '-r', '60', '-fps_mode', 'cfr',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '15',
  '-maxrate', '15M', '-bufsize', '24M',
  '-profile:v', 'high', '-level:v', '4.2',
  '-g', '120', '-keyint_min', '120', '-sc_threshold', '0', '-bf', '2',
  '-x264-params', 'aq-mode=3:aq-strength=1.1:deblock=-1,-1:psy-rd=1.05,0.10:colorprim=bt709:transfer=bt709:colormatrix=bt709',
  '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
  '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2',
  '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact',
  '-movflags', '+faststart', '-brand', 'isom',
  outputPath,
];

const enc = spawnSync('ffmpeg', ffArgs, { stdio: 'inherit', windowsHide: true });
if (enc.status !== 0) process.exit(enc.status || 1);

const fd = fs.openSync(outputPath, 'r');
const fileSize = fs.fstatSync(fd).size;
const atoms = [];
let offset = 0;
const hdr = Buffer.alloc(16);
while (offset + 8 <= fileSize) {
  fs.readSync(fd, hdr, 0, Math.min(16, fileSize - offset), offset);
  let size = hdr.readUInt32BE(0);
  const type = hdr.toString('ascii', 4, 8);
  if (size === 1) size = Number(hdr.readBigUInt64BE(8));
  else if (size === 0) size = fileSize - offset;
  atoms.push({ type, offset, size });
  if (size < 8) break;
  offset += size;
}
fs.closeSync(fd);

const moovIdx = atoms.findIndex((a) => a.type === 'moov');
const mdatIdx = atoms.findIndex((a) => a.type === 'mdat');
const probeOut = spawnSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', outputPath], { encoding: 'utf8', windowsHide: true });
const meta = JSON.parse(probeOut.stdout);
const v = meta.streams.find((s) => s.codec_type === 'video');
const a = meta.streams.find((s) => s.codec_type === 'audio');

console.log('=== VERIFIED CLEAN TIKTOK HD 60FPS ===');
console.log({
  output: outputPath,
  sizeMB: (fileSize / 1048576).toFixed(2),
  atoms: atoms.map((x) => x.type),
  fastStartOk: moovIdx !== -1 && mdatIdx !== -1 && moovIdx < mdatIdx,
  resolution: `${v.width}x${v.height}`,
  sar: v.sample_aspect_ratio,
  fps: v.avg_frame_rate,
  frames: Number(v.nb_frames),
  codec: `${v.codec_name} ${v.profile} L${(v.level / 10).toFixed(1)}`,
  color: `${v.color_space}/${v.color_transfer}/${v.color_primaries} (${v.color_range})`,
  videoMbps: (Number(v.bit_rate) / 1e6).toFixed(2),
  audio: a ? `${a.codec_name} ${a.sample_rate}Hz ${a.channels}ch ${Math.round(Number(a.bit_rate) / 1000)}kbps` : 'none',
  duration: Number(meta.format.duration).toFixed(4),
});
