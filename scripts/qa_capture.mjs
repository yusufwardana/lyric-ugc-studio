#!/usr/bin/env node
// QA capture for lyric-ugc-studio: 12 frames across all acts -> preview/
// seq_NN.png + contact sheet (6x2). Times are derived from the project's
// own choreography.js (line starts, hero words, terminal dive), so the
// sheet always covers this song's moments — never a fixed clock.
// Usage (run inside the project dir):
//   STUDIO_URL=http://127.0.0.1:41xx/?capture=1 node scripts/qa_capture.mjs
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const URL = process.env.STUDIO_URL || 'http://127.0.0.1:4174/?capture=1';
const OUT = process.env.PREVIEW_DIR || 'preview';

let pwMod;
try { pwMod = await import('playwright'); }
catch {
  pwMod = await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_PATH || '/home/hatch/workspace/custom-skills/vscode-lyric-studio/node_modules/playwright/index.mjs')).href);
}
const { chromium } = pwMod;

const choreo = await import(pathToFileURL(path.resolve('choreography.js')).href);
const { META, LINES = [] } = choreo;
const dur = Number(META?.duration || 39.5);
const highlightAt = Number(META?.highlightAt || dur * 0.8);

// pick 12 times spanning the WHOLE clip: intro, line starts, hero climax,
// terminal dive, outro. Anchors are always kept; the remaining slots are
// filled with evenly-spread candidates (NOT the first 12 — that used to
// cut off everything after ~27s, so the climax + Terminal Dive never
// appeared in the sheet).
const ANCHORS = [0.4, highlightAt, dur - 3.6, dur - 1.2]
  .filter((t) => t >= 0.2 && t <= dur - 0.1);
const cands = new Set(ANCHORS);
for (const l of LINES) {
  if (!l.tokens || !l.tokens.length) continue;
  cands.add(Math.min(...l.tokens.map((t) => t.t0)));
  for (const t of l.tokens) if (t.hero >= 1.3) cands.add(t.t0);
}
const sorted = [...cands].filter((t) => t >= 0.2 && t <= dur - 0.1)
  .sort((a, b) => a - b);
const others = sorted.filter((t) => !ANCHORS.includes(t));
const picked = new Set(ANCHORS);
const need = Math.max(0, 12 - picked.size);
if (others.length && need) {
  // evenly-spread picks across the remaining candidates
  for (let k = 0; k < need; k++) {
    const idx = others.length === 1 ? 0 : Math.round((k * (others.length - 1)) / (need - 1 || 1));
    picked.add(others[Math.min(idx, others.length - 1)]);
  }
}
// enforce >=0.8s spacing, anchors win over fillers
const TIMES = [];
for (const t of [...picked].sort((a, b) => a - b)) {
  if (ANCHORS.includes(t) || TIMES.length === 0 || t - TIMES[TIMES.length - 1] >= 0.8) {
    TIMES.push(t);
  }
}
while (TIMES.length < 12) {
  const t = Number(((TIMES.length + 1) * (dur / 13)).toFixed(2));
  if (!TIMES.includes(t)) TIMES.push(t);
  else break;
}
TIMES.sort((a, b) => a - b);

await fs.mkdir(OUT, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: ['--enable-webgl', '--enable-gpu', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForFunction(() => window.webContentStudio?.ready === true, null, { timeout: 20000 });
  await page.evaluate(() => window.webContentStudio.reset({ capture: true, width: 1080, height: 1920, fps: 120 }));
  for (let i = 0; i < TIMES.length; i++) {
    const t = TIMES[i];
    const diag = await page.evaluate((tt) => window.__seek(tt), t);
    if (!diag?.finite) throw new Error('Non-finite scene at t=' + t);
    const b64 = await page.evaluate(() => document.getElementById('stage').toDataURL('image/png').split(',')[1]);
    await fs.writeFile(path.join(OUT, `seq_${String(i + 1).padStart(2, '0')}.png`), Buffer.from(b64, 'base64'));
    console.log(`frame ${i + 1}/12 t=${t}s ok`);
  }
  console.log('ERRORS:', errors.length ? errors : 'none');
  if (errors.length) { console.error(errors.join('\n')); process.exit(2); }
} finally {
  await browser.close();
}
const tile = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.join(OUT, 'seq_%02d.png'), '-vf', 'scale=270:480,tile=6x2', path.join(OUT, 'contact_sheet.jpg')], { encoding: 'utf8' });
if (tile.status !== 0) { console.error(tile.stderr); process.exit(1); }
console.log('contact sheet -> ' + path.join(OUT, 'contact_sheet.jpg'));
