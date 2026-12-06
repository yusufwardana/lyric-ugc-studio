// Cache provenance and report policy, kept separate from media subprocesses.
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
const key = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function editCacheKey({ sourceHash, start, duration }) {
  // Includes the extraction recipe: update the version if processing changes.
  return key(['edit-v1', sourceHash, Number(start), Number(duration), 0.15, 0.45, 48000, 2]);
}
export function canReuseEdit(cache, expectedKey, actualAssets) {
  return !!cache && cache.key === expectedKey && ['edit.wav', 'edit.mp3', 'edit_envelopes.json']
    .every(name => typeof actualAssets[name] === 'string' && actualAssets[name] === cache.assets?.[name]);
}
export function transcriptCacheKey({ editHash, prompt, model }) {
  return key(['whisper-v1', editHash, prompt, model]);
}
export function canReuseTranscript(cache, { editHash, prompt, requestedModel }, actualHash) {
  return !!cache && ['small', 'medium'].includes(cache.model)
    && ['auto', cache.model].includes(requestedModel)
    && typeof actualHash === 'string' && actualHash === cache.dataHash
    && cache.key === transcriptCacheKey({ editHash, prompt, model: cache.model });
}
export function selectWhisperModel(requestedModel, cached) {
  if (!['auto', 'small', 'medium'].includes(requestedModel)) throw new Error('Model Whisper tidak valid');
  if (requestedModel !== 'auto') return requestedModel;
  return !cached.medium && cached.small ? 'small' : 'medium';
}
export function shouldFallbackWhisper(requestedModel, model, result) {
  return requestedModel === 'auto' && model !== 'small' && (result.timedOut === true || result.status !== 0);
}

export function withIntroBreath({ start, duration }) {
  const breath = Number(Math.max(0, Math.min(0.5, 45 - duration, start)).toFixed(2));
  return { start: Number((start - breath).toFixed(2)), duration: Number((duration + breath).toFixed(2)), breath };
}

export function buildVideoReport({ masterBefore, masterFinal, tiktok, smokeFrames, clipDuration, withOutro, outroDuration = 2 }) {
  const added = withOutro ? outroDuration : 0;
  const expectedDuration = Number((masterBefore.duration + added).toFixed(3));
  const durationOk = Math.abs(masterFinal.duration - expectedDuration) <= 0.2
    && Math.abs(tiktok.duration - expectedDuration) <= 0.2;
  const [num, den = 1] = String(masterFinal.fps || '120/1').split('/').map(Number);
  const fps = den ? num / den : 120;
  const clipFrames = smokeFrames ?? Math.round(clipDuration * 120);
  const durationText = withOutro ? `klip + ${outroDuration.toFixed(1)} dtk outro` : 'klip (tanpa outro)';
  return {
    render: { ...masterFinal, frames: clipFrames + Math.round(added * fps), clipFrames, smoke: smokeFrames != null },
    tiktok,
    outro: withOutro ? {
      durationSec: outroDuration, text: 'COSMICLABS', sub: 'cosmiclabs.web.id',
      masterBeforeSec: masterBefore.duration, masterAfterSec: masterFinal.duration, tiktokAfterSec: tiktok.duration,
      expectedMasterSec: expectedDuration, expectedTiktokSec: expectedDuration, durationOk,
    } : { skipped: true },
    expected: {
      master: `${masterFinal.resolution || '1080x1920'} @ ${masterFinal.fps || '120/1'}, H.264 High L5.1, Rec.709, audio AAC, durasi = ${durationText}`,
      tiktok: `${tiktok.resolution || '1080x1920'} @ ${tiktok.fps || '60/1'} CFR, H.264 High L4.2, Rec.709, fastStart, < 72 MB, durasi = ${durationText}`,
      durationSec: expectedDuration, outroDurationSec: added,
    },
    ok: durationOk && tiktok.fastStart !== false,
  };
}
