// Shared validation for the web API and CLI before any pipeline side effects.
export const hasValue = value => value !== undefined && value !== null && value !== '';
export function normalizeRenderOptions(data) {
  const result = { ...data };
  for (const [key, min, max] of [['start', 0, Infinity], ['duration', 10, 45], ['res', 540, 1080], ['smoke', 1, Infinity]]) {
    if (!hasValue(data[key])) { delete result[key]; continue; }
    const value = data[key];
    const n = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
    if (!Number.isFinite(n) || n < min || n > max || (key === 'smoke' && !Number.isInteger(n)) || (key === 'res' && ![540,1080].includes(n))) {
      throw new Error(key + ' tidak valid' + (key === 'duration' ? ' (10–45 detik)' : key === 'res' ? ' (540 atau 1080)' : ''));
    }
    result[key] = n;
  }
  for (const key of ['full','outro','allowWhisper']) {
    if (hasValue(data[key]) && typeof data[key] !== 'boolean') throw new Error(key + ' harus boolean');
  }
  if (hasValue(data.trackDuration)) {
    const n = Number(data.trackDuration);
    if (!Number.isFinite(n) || n <= 0 || n > 3600) throw new Error('trackDuration tidak valid');
    result.trackDuration = n;
  }
  if (hasValue(data.lrclibId)) {
    const n = Number(data.lrclibId);
    if (!Number.isInteger(n) || n <= 0) throw new Error('lrclibId tidak valid');
    result.lrclibId = n;
  }
  for (const [key, values] of [['whisperModel',['auto','small','medium']], ['theme',['amber-oled','cyber-cyan','rose-neon','emerald-matrix']]]) {
    if (hasValue(data[key]) && !values.includes(data[key])) throw new Error(key + ' tidak valid');
  }
  for (const key of ['song','url','ts','slug','lyrics','branch','termNote','artist','title']) {
    if (data[key] !== undefined && typeof data[key] !== 'string') throw new Error(key + ' harus teks');
  }
  return result;
}
