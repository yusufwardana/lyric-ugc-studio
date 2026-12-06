import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ugc-pipeline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function generatorInput(overrides = {}) {
  const texts = ['satu dua tiga empat lima enam', 'tujuh delapan sembilan sepuluh cinta kamu', 'aku selalu ingin pulang bersama lagi', 'hari ini esok nanti tetap ada', 'langit biru membawa semua mimpi indah', 'kita jalan tanpa ragu menuju rumah', 'suara hati terus memanggil nama sayang', 'semoga semua cerita menjadi kenangan manis'];
  return { slug: 'example', title: 'Example', artist: 'Singer', duration: 36, start: 10, bpm: 120, beatPhase: 0.1, seed: 123,
    lyricsLines: texts.map((text, i) => ({ src: 10.6 + i * 4, text })),
    words: texts.flatMap((text, i) => text.split(' ').map((word, j) => ({ word, t0: 0.6 + i * 4 + j * 0.45, t1: 0.85 + i * 4 + j * 0.45 }))),
    ...overrides };
}
function generate(t, overrides) {
  const dir = tempDir(t);
  const input = path.join(dir, 'input.json');
  fs.writeFileSync(input, JSON.stringify(generatorInput(overrides)));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/generate_choreography.mjs'), '--in', input], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const script = r.stdout.replace(/^export \{[^\n]*\};?$/m, '');
  const data = vm.runInNewContext(script + '\n({META, PALETTE, EXPLORER_FILES, TERMINAL_LOGS})');
  return JSON.parse(JSON.stringify(data));
}

test('chosen themes control the emitted palette and status bar', t => {
  for (const [theme, accent, kw, status] of [['amber-oled', '#fbbf24', '#ff6b35', '#d4a017'], ['cyber-cyan', '#22d3ee', '#c084fc', '#0891b2'], ['rose-neon', '#fb7185', '#fb923c', '#e11d48'], ['emerald-matrix', '#34d399', '#38bdf8', '#059669']]) {
    const c = generate(t, { theme });
    assert.equal(c.META.accentCol, accent);
    assert.equal(c.PALETTE.kw, kw);
    assert.equal(c.META.statusBarBg, status);
  }
});

test('custom TypeScript name is consistent in editor, explorer and terminal command', t => {
  const c = generate(t, { tsFile: 'Custom.Name.ts' });
  assert.equal(c.META.title, 'Custom.Name.ts');
  assert.equal(c.EXPLORER_FILES.find(x => x.active).name, 'Custom.Name.ts');
  assert.equal(c.TERMINAL_LOGS.find(x => x.text.startsWith('bun run ')).text, 'bun run Custom.Name.ts');
});

test('generator emits terminal and explorer values accepted by the vendored engine', t => {
  const c = generate(t, {});
  assert.equal(c.META.termTabs.length, 4);
  assert.ok(c.META.termTabs.every(x => typeof x === 'string'));
  assert.equal(c.META.termTabs[2], 'TERMINAL');
  for (const entry of c.EXPLORER_FILES) {
    assert.equal(typeof entry.name, 'string');
    assert.equal(typeof entry.indent, 'number');
    assert.equal(typeof entry.col, 'string');
    assert.equal(typeof entry.iconCol, 'string');
  }
});

test('branch and terminal note round-trip quotes, slashes, unicode and line breaks', t => {
  const branch = "release'one\\two\nbaris dua";
  const note = "selesai 'uji' \\ benar\r\nbaris baru ✓";
  const c = generate(t, { branch, termNote: note });
  assert.equal(c.META.statusBranch, branch);
  assert.equal(c.TERMINAL_LOGS.at(-1).text, note);
});

test('multiline song metadata cannot break generated module comments or literals', t => {
  const artist = 'Singer\nSecond\u2028Third', title = 'Example\r\nSecond\u2029Third';
  const c = generate(t, { artist, title });
  assert.equal(c.META.artist, artist);
  assert.equal(c.META.author, title.toUpperCase());
});

test('CLI rejects invalid render options before creating output or starting tools', t => {
  const dir = tempDir(t);
  const env = { ...process.env, PATH: dir, APPDATA: dir, HOME: dir, WHISPER_MODEL: '' };
  for (const [flag, value] of [['--res', '720'], ['--duration', '9'], ['--start', '-1'], ['--whisper-model', 'large'], ['--theme', 'unknown'], ['--full', 'maybe'], ['--outro', 'maybe']]) {
    const out = path.join(dir, flag.slice(2));
    const r = spawnSync(process.execPath, [path.join(ROOT, 'ugc.mjs'), '--song', 'Artist - Demo', '--out', out, flag, value], { env, encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 2, flag + ': ' + r.stderr);
    assert.equal(fs.existsSync(out), false, flag + ' created output before validation');
  }
});

const policy = await import('../scripts/pipeline_cache.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
  throw error;
});

test('audio cache key changes with source bytes, start or duration', async t => {
  assert.equal(typeof policy.hashFile, 'function', 'source fingerprint policy is missing');
  const dir = tempDir(t), file = path.join(dir, 'source.wav');
  fs.writeFileSync(file, 'abc');
  const sourceHash = await policy.hashFile(file);
  assert.equal(sourceHash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  fs.writeFileSync(file, 'def');
  const changedHash = await policy.hashFile(file);
  const key = policy.editCacheKey({ sourceHash, start: 0, duration: 20 });
  assert.equal(key, policy.editCacheKey({ sourceHash, start: '0', duration: '20' }));
  for (const change of [{ sourceHash: changedHash }, { start: 1 }, { duration: 21 }])
    assert.notEqual(key, policy.editCacheKey({ sourceHash, start: 0, duration: 20, ...change }));
});

test('audio cache rejects legacy, missing and modified derived assets', () => {
  assert.equal(typeof policy.canReuseEdit, 'function', 'edit cache provenance policy is missing');
  const assets = { 'edit.wav': 'wav-hash', 'edit.mp3': 'mp3-hash', 'edit_envelopes.json': 'envelopes-hash' };
  const cached = { key: 'window-key', assets };
  assert.equal(policy.canReuseEdit(cached, 'window-key', assets), true);
  assert.equal(policy.canReuseEdit(undefined, 'window-key', assets), false);
  assert.equal(policy.canReuseEdit(cached, 'other-window', assets), false);
  assert.equal(policy.canReuseEdit(cached, 'window-key', { ...assets, 'edit.mp3': null }), false);
  assert.equal(policy.canReuseEdit(cached, 'window-key', { ...assets, 'edit.wav': 'changed' }), false);
});

test('transcript cache requires matching audio, prompt, effective model and data hash', () => {
  assert.equal(typeof policy.transcriptCacheKey, 'function', 'transcript provenance policy is missing');
  const request = { editHash: 'audio-hash', prompt: 'hello world', requestedModel: 'auto' };
  const cached = { model: 'small', dataHash: 'words-hash', key: policy.transcriptCacheKey({ ...request, model: 'small' }) };
  assert.equal(policy.canReuseTranscript(cached, request, 'words-hash'), true);
  assert.equal(policy.canReuseTranscript(cached, { ...request, requestedModel: 'small' }, 'words-hash'), true);
  for (const change of [{ editHash: 'different-audio' }, { prompt: 'edited lyrics' }, { requestedModel: 'medium' }])
    assert.equal(policy.canReuseTranscript(cached, { ...request, ...change }, 'words-hash'), false);
  assert.equal(policy.canReuseTranscript(cached, request, 'changed-json'), false);
  assert.equal(policy.canReuseTranscript({ ...cached, model: undefined }, request, 'words-hash'), false);
  assert.equal(policy.canReuseTranscript(undefined, request, 'words-hash'), false);
});

test('explicit Whisper selection never falls back; auto can use cached small or retry it', () => {
  assert.equal(typeof policy.selectWhisperModel, 'function', 'Whisper model policy is missing');
  assert.equal(policy.selectWhisperModel('auto', { medium: false, small: true }), 'small');
  assert.equal(policy.selectWhisperModel('auto', { medium: true, small: true }), 'medium');
  assert.equal(policy.selectWhisperModel('auto', { medium: false, small: false }), 'medium');
  assert.equal(policy.selectWhisperModel('medium', { medium: false, small: true }), 'medium');
  assert.equal(policy.selectWhisperModel('small', { medium: true, small: false }), 'small');
  assert.throws(() => policy.selectWhisperModel('large', {}));
  for (const failure of [{ status: 1, timedOut: false }, { status: 124, timedOut: true }]) {
    assert.equal(policy.shouldFallbackWhisper('auto', 'medium', failure), true);
    assert.equal(policy.shouldFallbackWhisper('medium', 'medium', failure), false);
    assert.equal(policy.shouldFallbackWhisper('small', 'small', failure), false);
  }
  assert.equal(policy.shouldFallbackWhisper('auto', 'small', { status: 1 }), false);
  assert.equal(policy.shouldFallbackWhisper('auto', 'medium', { status: 0 }), false);
});

test('optional outro report keeps mode and correct expected durations', () => {
  assert.equal(typeof policy.buildVideoReport, 'function', 'conditional report builder is missing');
  for (const [smokeFrames, beforeDuration, withOutro, finalDuration, frames, clipFrames] of [[60, 0.5, false, 0.5, 60, 60], [60, 0.5, true, 2.5, 300, 60], [null, 20, false, 20, 2400, 2400], [null, 20, true, 22, 2640, 2400]]) {
    const result = policy.buildVideoReport({ masterBefore: { duration: beforeDuration }, masterFinal: { file: 'master.mp4', duration: finalDuration, fps: '120/1' }, tiktok: { file: 'tiktok.mp4', duration: finalDuration, fastStart: true }, smokeFrames, clipDuration: 20, withOutro });
    assert.equal(result.render.file, 'master.mp4');
    assert.equal(result.render.smoke, smokeFrames !== null);
    assert.equal(result.render.frames, frames);
    assert.equal(result.render.clipFrames, clipFrames);
    assert.equal(result.expected.durationSec, finalDuration);
    assert.equal(result.expected.outroDurationSec, withOutro ? 2 : 0);
    assert.equal(result.ok, true);
    if (withOutro) assert.equal(result.outro.durationOk, true);
    else { assert.equal(result.outro.skipped, true); assert.ok(!result.expected.master.includes('+ 2')); }
  }
  const padded = policy.buildVideoReport({ masterBefore: { duration: 0.5 }, masterFinal: { duration: 2.51, fps: '120/1' }, tiktok: { duration: 2.51, fastStart: true }, smokeFrames: 60, clipDuration: 20, withOutro: true });
  assert.equal(padded.render.frames, 300, 'AAC padding must not inflate the rendered video frame count');
  const mismatch = policy.buildVideoReport({ masterBefore: { duration: 20 }, masterFinal: { duration: 20, fps: '120/1' }, tiktok: { duration: 18, fastStart: true }, smokeFrames: null, clipDuration: 20, withOutro: false });
  assert.equal(mismatch.ok, false);
});

async function cachedCli(t, { start = 0, duration = 20, requestedModel = 'small', changedSource = false, changedLyrics = false, changedAsset = false, legacy = false } = {}) {
  const root = tempDir(t), scripts = path.join(root, 'scripts'), templates = path.join(root, 'templates'), vendor = path.join(root, 'vendor'), assets = path.join(root, 'reuse/assets');
  for (const dir of [scripts, templates, vendor, assets]) fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'ugc.mjs'), path.join(root, 'ugc.mjs'));
  for (const name of ['render_options.mjs', 'pipeline_cache.mjs', 'lrclib.mjs']) fs.copyFileSync(path.join(ROOT, 'scripts', name), path.join(scripts, name));
  for (const name of ['engine.js', 'index.html', 'server.mjs', 'CascadiaCode.ttf']) fs.writeFileSync(path.join(templates, name), 'fixture');
  for (const name of ['render_120fps.mjs', 'render_120fps_jpeg.mjs', 'tiktok_prep.mjs']) fs.writeFileSync(path.join(vendor, name), 'fixture');
  const lines = [{ src: 0, text: 'Hello world' }, { src: 10, text: 'Again now' }];
  fs.writeFileSync(path.join(assets, 'source.wav'), 'source bytes');
  fs.writeFileSync(path.join(assets, 'edit.wav'), 'edit bytes');
  fs.writeFileSync(path.join(assets, 'edit.mp3'), 'mp3 bytes');
  fs.writeFileSync(path.join(assets, 'edit_envelopes.json'), JSON.stringify({ duration: 20, bpm: 120, beatPhase: 0.1 }));
  fs.writeFileSync(path.join(assets, 'lyrics_full.json'), JSON.stringify(lines));
  fs.writeFileSync(path.join(assets, 'official_lyrics.txt'), 'Hello world\nAgain now\n');
  fs.writeFileSync(path.join(assets, 'word_timings.json'), JSON.stringify({ language: 'id', words: [{ word: 'Hello', t0: 0.5, t1: 1 }] }));
  const sourceHash = await policy.hashFile(path.join(assets, 'source.wav'));
  const hashes = {};
  for (const name of ['edit.wav', 'edit.mp3', 'edit_envelopes.json']) hashes[name] = await policy.hashFile(path.join(assets, name));
  const manifest = { version: 1, sourceHash, edit: { key: policy.editCacheKey({ sourceHash, start: 0, duration: 20 }), assets: hashes }, whisper: { model: 'small', key: policy.transcriptCacheKey({ editHash: hashes['edit.wav'], prompt: 'Hello world Again now', model: 'small' }), dataHash: await policy.hashFile(path.join(assets, 'word_timings.json')) } };
  if (!legacy) fs.writeFileSync(path.join(assets, 'pipeline_cache.json'), JSON.stringify(manifest));
  if (changedSource) fs.writeFileSync(path.join(assets, 'source.wav'), 'new source bytes');
  if (changedAsset) fs.writeFileSync(path.join(assets, 'edit.wav'), 'externally replaced edit');
  if (changedLyrics) fs.writeFileSync(path.join(assets, 'lyrics_full.json'), JSON.stringify([{ src: 0, text: 'Corrected lyrics' }]));
  const out = path.join(root, 'out');
  const r = spawnSync(process.execPath, [path.join(root, 'ugc.mjs'), '--song', 'Artist - Demo', '--reuse', path.join(root, 'reuse'), '--out', out, '--start', String(start), '--duration', String(duration), '--whisper-model', requestedModel, '--full', 'false', '--outro', 'false'], { env: { ...process.env, PATH: scripts, APPDATA: root, HOME: root, WHISPER_MODEL: '' }, encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 1, r.stderr); // Intentionally stop when an unavailable external tool is needed.
  return { out, status: JSON.parse(fs.readFileSync(path.join(out, 'status.json'), 'utf8')) };
}

test('CLI reuses a matching cache and preserves its model, language and zero start', async t => {
  const { out, status } = await cachedCli(t);
  assert.equal(status.step, 7);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'project/assets/pipeline_cache.json'), 'utf8'));
  assert.equal(manifest.whisper.model, 'small');
  assert.equal(manifest.whisper.language, 'id');
  const input = JSON.parse(fs.readFileSync(path.join(out, 'project/gen_input.json'), 'utf8'));
  assert.equal(input.start, 0);
  assert.equal(input.duration, 20);
});

test('CLI invalidates derived audio when source, window, assets or provenance change', async t => {
  for (const options of [{ start: 1 }, { duration: 21 }, { changedSource: true }, { changedAsset: true }, { legacy: true }]) {
    const { status } = await cachedCli(t, options);
    assert.equal(status.step, 4, JSON.stringify(options));
  }
});

test('CLI does not reuse a transcript after a prompt or explicit model change', async t => {
  for (const options of [{ changedLyrics: true }, { requestedModel: 'medium' }]) {
    const { status } = await cachedCli(t, options);
    assert.equal(status.step, 5, JSON.stringify(options));
  }
});

test('report expected resolutions follow actual probed master and TikTok metadata', () => {
  const result = policy.buildVideoReport({ masterBefore: { duration: 20 }, masterFinal: { resolution: '540x960', duration: 20, fps: '120/1' }, tiktok: { resolution: '1080x1920', duration: 20, fastStart: true }, smokeFrames: null, clipDuration: 20, withOutro: false });
  assert.ok(result.expected.master.startsWith('540x960 @ 120/1'));
  assert.ok(result.expected.tiktok.startsWith('1080x1920 @ 60/1'));
});

test('CLI usage lists all supported wizard render options', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'ugc.mjs')], { env: { ...process.env, WHISPER_MODEL: '' }, encoding: 'utf8' });
  assert.equal(r.status, 2);
  for (const flag of ['--whisper-model', '--theme', '--branch', '--term-note', '--outro']) assert.ok(r.stderr.includes(flag), flag + ' is missing from usage');
});

test('automatic intro breath preserves the end and stays within the 45 second limit', () => {
  assert.equal(typeof policy.withIntroBreath, 'function', 'bounded intro-window policy is missing');
  for (const [start, duration, wantStart, wantDuration, breath] of [[10, 44.5, 9.5, 45, 0.5], [10, 45, 10, 45, 0], [10, 44.75, 9.75, 45, 0.25], [0.2, 20, 0, 20.2, 0.2], [0, 20, 0, 20, 0]]) {
    const actual = policy.withIntroBreath({ start, duration });
    assert.deepEqual(actual, { start: wantStart, duration: wantDuration, breath });
    assert.ok(actual.duration <= 45);
    assert.ok(Math.abs((actual.start + actual.duration) - (start + duration)) < 1e-8);
  }
});
