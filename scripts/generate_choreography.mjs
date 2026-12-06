#!/usr/bin/env node
// ============================================================================
// UGC Choreography Generator — deterministic, song-agnostic.
// Input : JSON { slug, title, artist, duration, start, bpm, beatPhase,
//                 lyricsLines: [{src, text}], words: [{word, t0, t1}],
//                 seed?, corrections? }
// Output: choreography.js text (stdout, or --out <file>) that MUST pass the
//         VS Code Lyric Studio Quality Gate v2.2 (lint_choreography.mjs)
//         with 0 errors.
//
// Rules encoded from the skill + the two hand-authored productions
// (dursila, sinarengan) that passed lint with 0 errors:
//  - Every sung word appears exactly once, left-to-right, as a real TS
//    identifier / keyword / string — NEVER wrapped in l("..."), NEVER built
//    with a phrases.map() loop. (The generator itself is a builder, but the
//    EMITTED file contains only hand-shaped literal lines.)
//  - 5-8+ tokens per code line (punctuation counts), <= 42 chars incl indent.
//  - Max 2 dots per identifier chain; camelCase for multi-word verbs.
//  - >= 2 real TS constructs (if / const / await / return / while).
//  - Balanced braces; indent +2 only after '{' (or '(').
//  - Micro-UI quotas: >= 8 hero, >= 2 snapIn, >= 2 ghostText, >= 4 select,
//    >= 2 tooltip, >= 1 autocomplete (+ camera pullback), >= 1 liveReplace,
//    >= 1 squiggle + badge.
//  - Organic camera: shots at line starts + hero words, Terminal Dive in
//    the final 6s, wide flyovers between stanzas.
//  - Token times come from WHISPER clip times (never raw LRCLIB times —
//    YouTube audio can drift seconds away from LRCLIB, e.g. Sinarengan
//    +6.5s). LRCLIB text is ground truth for WORDS; Whisper is ground
//    truth for TIMES.
// ============================================================================
import fs from 'node:fs';

const args = process.argv.slice(2);
let inputPath = null;
let outPath = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--in') inputPath = args[++i];
  else if (args[i] === '--out') outPath = args[++i];
  else if (!inputPath) inputPath = args[i];
}
if (!inputPath) {
  console.error('Usage: node generate_choreography.mjs --in <input.json> [--out <choreography.js>]');
  process.exit(2);
}
const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

// ---------------------------------------------------------------- utilities
const norm = (w) => (w || '').toLowerCase().replace(/[^a-z0-9']/g, '').replace(/'/g, '');
const display = (w) => (w || '').replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
const cap = (w) => (w ? w[0].toUpperCase() + w.slice(1) : w);
function editDist(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
function wordsMatch(lyricWord, whisperWord) {
  const a = norm(lyricWord), b = norm(whisperWord);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  if (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4)) return true;
  if (a.length >= 4 && b.length >= 4 && editDist(a, b) <= 2) return true;
  return false;
}
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const slugify = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'song';
const camel = (words) => words.map((w, i) => {
  const c = norm(w);
  return i === 0 ? c : cap(c);
}).join('');

// ---------------------------------------------------------------- inputs
const slug = slugify(input.slug || input.title || 'song');
const title = input.title || slug;
const artist = input.artist || 'Unknown';
// Nama file .ts di tab — dari input.tsFile (pilihan user, di luar default),
// atau default slug judul lagu. Disanitasi sama seperti di ugc.mjs.
const tsFile = (() => {
  let n = String(input.tsFile || '').trim().replace(/\.ts$/i, '');
  n = n.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return (n || slug) + '.ts';
})();
const artistSlug = slugify(artist);
const duration = Number(input.duration || 39.5);
const start = Number(input.start || 0);
const bpm = Number(input.bpm || 120);
const beatPhase = Number(input.beatPhase || 0);
const seed = (input.seed ?? hashStr(slug + '|' + title)) >>> 0;
const rnd = mulberry32(seed);
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const range = (lo, hi) => lo + rnd() * (hi - lo);
const lyricLines = (input.lyricsLines || []).filter((l) => l && l.text && l.text.trim());
const whisper = (input.words || []).map((w) => ({ word: display(w.word), t0: Number(w.t0), t1: Number(w.t1) }))
  .filter((w) => w.word && Number.isFinite(w.t0) && Number.isFinite(w.t1) && w.t1 > w.t0);

// ------------------------------------------------- 1. align LRCLIB -> Whisper
// Two passes. Pass 1 estimates the (constant) drift between LRCLIB times
// and the YouTube audio Whisper actually heard (Sinarengan: +6.5s) from
// EXACT word matches only. Pass 2 assigns each lyric word the Whisper word
// nearest its drift-corrected expected time (strict matching only — loose
// edit-distance matching on 4-letter words caused false matches like
// "sing"->"ning" and "liya"->"saya" in early tests). Unmatched lyric words
// interpolate between neighbours. Unmatched Whisper words (artifacts,
// backing-vocal bleed) are skipped.
const corrections = [];
const lineSpan = (i) => {
  const next = lyricLines[i + 1];
  const span = next ? next.src - lyricLines[i].src : 4;
  return Math.min(8, Math.max(1.5, span));
};
const expectedClipNoDrift = (li, wi, wc) =>
  (lyricLines[li].src - start) + ((wi + 0.5) / wc) * lineSpan(li);
let drift = 0;
{
  const offsets = [];
  lyricLines.forEach((line, li) => {
    const words = line.text.split(/\s+/).filter(Boolean).map(display).filter(Boolean);
    words.forEach((lw, wi) => {
      const exp = expectedClipNoDrift(li, wi, words.length);
      for (const ww of whisper) {
        if (norm(ww.word) === norm(lw) && Math.abs(ww.t0 - exp) <= 10) offsets.push(ww.t0 - exp);
      }
    });
  });
  if (offsets.length >= 3) {
    offsets.sort((a, b) => a - b);
    drift = Math.max(-12, Math.min(12, offsets[Math.floor(offsets.length / 2)]));
  }
}
function strictMatch(lw, ww) {
  const a = norm(lw), b = norm(ww);
  if (!a || !b) return -1;
  if (a === b) return 0;
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return 1;
  if (a.length >= 5 && b.length >= 5 && editDist(a, b) <= 1) return 2;
  return -1;
}
let wPtr = 0;
const aligned = []; // per lyric line: [{text, t0, t1, matched}]
for (let li = 0; li < lyricLines.length; li++) {
  const line = lyricLines[li];
  const words = line.text.split(/\s+/).filter(Boolean).map(display).filter(Boolean);
  const out = [];
  for (let wi = 0; wi < words.length; wi++) {
    const lw = words[wi];
    const exp = expectedClipNoDrift(li, wi, words.length) + drift;
    let best = -1, bestScore = 99, bestDt = 99;
    for (let k = wPtr; k < whisper.length; k++) {
      const ww = whisper[k];
      if (ww.t0 > exp + 2.5) break; // Whisper words are time-ordered
      if (ww.t0 < exp - 2.5) continue;
      const sc = strictMatch(lw, ww.word);
      if (sc < 0) continue;
      const dt = Math.abs(ww.t0 - exp);
      if (sc < bestScore || (sc === bestScore && dt < bestDt)) { best = k; bestScore = sc; bestDt = dt; }
    }
    if (best >= 0) {
      const ww = whisper[best];
      if (norm(ww.word) !== norm(lw)) corrections.push(`${ww.word}→${lw}`);
      out.push({ text: lw, t0: ww.t0, t1: ww.t1, matched: true });
      wPtr = best + 1;
    } else {
      out.push({ text: lw, t0: null, t1: null, matched: false, exp: exp });
    }
  }
  // Drop unmatched words whose expected clip time is outside the clip:
  // before the clip (tail of a line that started before the window — the
  // hand-authored Sinarengan does the same: only "seneng" of the Godha
  // line is coded) or after it (a line that starts at/past the window
  // end — without this, the interpolation below has no anchor and parks
  // those words at t=0, overlapping the header/first line). The 0.5s
  // margin at the end absorbs drift noise: a word genuinely sung in the
  // last half-second would have a Whisper match and be kept as matched;
  // an unmatched word expected there is a boundary artifact, and coding
  // it would make it type after the Terminal Dive (dur-4.0).
  // Then distribute remaining unmatched words evenly inside the gap
  // between their matched neighbours (never after the next anchor).
  const kept = out.filter((w) => w.matched || (w.exp >= 0.15 && w.exp <= duration - 0.5));
  for (let i = 0; i < kept.length; i++) {
    if (kept[i].t0 !== null) continue;
    let prev = null, next = null, prevIdx = -1, nextIdx = -1;
    for (let j = i - 1; j >= 0; j--) if (kept[j].t0 !== null) { prev = kept[j]; prevIdx = j; break; }
    for (let j = i + 1; j < kept.length; j++) if (kept[j].t0 !== null) { next = kept[j]; nextIdx = j; break; }
    // No matched neighbour before this run AND none after it: anchor the
    // gap at the word's own expected time (never at t=0 — that is where
    // the header and first line live).
    const noAnchor = !prev && !next;
    const gapStart = prev ? prev.t1 : noAnchor
      ? Math.max(0.05, Math.min(kept[i].exp, duration - 0.1))
      : Math.max(0, next.t0 - 0.5);
    const gapEnd = next ? next.t0 : (prev ? prev.t1 + 0.45 : Math.min(duration, gapStart + 0.5));
    const runLen = (nextIdx >= 0 ? nextIdx : kept.length) - (prevIdx >= 0 ? prevIdx : -1) - 1;
    const slot = Math.max(0.12, (gapEnd - gapStart) / Math.max(1, runLen));
    const pos = i - (prevIdx >= 0 ? prevIdx : -1) - 1;
    kept[i].t0 = Number((gapStart + pos * slot).toFixed(2));
    kept[i].t1 = Number((gapStart + (pos + 1) * slot - 0.02).toFixed(2));
  }
  aligned.push({ src: Number(line.src || 0), words: kept.map(({ text, t0, t1, matched }) => ({ text, t0, t1, matched })) });
}
// keep only words inside the clip window (with small tolerance)
const clipLines = aligned.map((l) => ({
  src: l.src,
  words: l.words.filter((w) => w.t1 > -0.2 && w.t0 < duration + 0.2),
})).filter((l) => l.words.length > 0);
if (clipLines.length === 0) {
  console.error('GENERATOR: no lyric words fall inside the clip window.');
  process.exit(1);
}

// ------------------------------------------- 2. group words into code lines
// Split a lyric line at long pauses (> 2.0s) and when it has > 6 words;
// merge 1-word lines into the next line. Cap at 12 body lines.
let groups = [];
for (let li = 0; li < clipLines.length; li++) {
  const l = clipLines[li];
  let cur = [];
  cur.srcLine = li;
  const flush = () => { if (cur.length) { groups.push(cur); cur = []; cur.srcLine = li; } };
  for (let i = 0; i < l.words.length; i++) {
    if (cur.length && l.words[i].t0 - cur[cur.length - 1].t1 > 2.0) flush();
    cur.push(l.words[i]);
    if (cur.length >= 6) flush();
  }
  flush();
}
const merged = [];
for (const g of groups) {
  if (g.length === 1 && merged.length && merged[merged.length - 1].length < 6) {
    merged[merged.length - 1].push(...g);
  } else merged.push(g);
}
groups = merged;
// a 1-word FIRST group has no previous line to join — merge it forward
if (groups.length > 1 && groups[0].length === 1 && groups[1].length < 6) {
  groups[1].unshift(...groups[0]);
  groups.shift();
}
// merge shortest adjacent pairs until <= 12 body lines (never merge into
// a line whose estimated text would exceed 38 chars)
const estLen = (g) => g.reduce((s, w) => s + w.text.length, 0) + 2 * g.length + 10;
while (groups.length > 12) {
  let best = -1, bestLen = Infinity;
  for (let i = 0; i < groups.length - 1; i++) {
    const len = groups[i].length + groups[i + 1].length;
    if (len <= 6 && estLen([...groups[i], ...groups[i + 1]]) <= 38 && len < bestLen) { best = i; bestLen = len; }
  }
  if (best < 0) break;
  const mg = [...groups[best], ...groups[best + 1]];
  mg.srcLine = groups[best].srcLine;
  groups.splice(best, 2, mg);
}
// split groups whose estimated rendered text would exceed the 42-char
// Minimap limit (lint: line length <= 42 incl indent)
{
  const split = [];
  for (const g of groups) {
    if (estLen(g) <= 38 || g.length <= 2) { split.push(g); continue; }
    // split at the largest MEANINGFUL inter-word gap near the middle
    // (a 0s gap is not a phrase boundary — never move the cut for it),
    // else midpoint
    let cut = Math.ceil(g.length / 2);
    let bestGap = 0.3;
    for (let i = 1; i < g.length; i++) {
      const gap = g[i].t0 - g[i - 1].t1;
      if (Math.abs(i - g.length / 2) <= 1.5 && gap > bestGap) { bestGap = gap; cut = i; }
    }
    const s1 = g.slice(0, cut); s1.srcLine = g.srcLine;
    const s2 = g.slice(cut); s2.srcLine = g.srcLine;
    split.push(s1, s2);
  }
  groups = split;
}
// clamp short (1-2 char) tokens so they never stretch > 0.65s (lint rule)
for (const g of groups) for (const w of g) {
  if (/^[a-zA-Z]{1,2}$/.test(w.text) && w.t1 - w.t0 > 0.65) w.t1 = Number((w.t0 + 0.65).toFixed(2));
}
// drop words that would start before 0.05s (header needs the room)
for (const g of groups) for (const w of g) { if (w.t0 < 0.05) w.t0 = 0.05; }

// ------------------------------------------------- 3. pick climax + fnName
// Climax = the line containing the single longest-held word in the last
// half of the clip (a held note = the emotional peak; e.g. "udan" 1.94s).
// If the LAST line's longest word is within 10% of the max, prefer the
// last line — songs usually peak at the end of the window.
let climaxIdx = groups.length - 1;
{
  let bestDur = -1;
  groups.forEach((g, i) => {
    if (i < Math.floor(groups.length / 2)) return;
    for (const w of g) {
      if (w.t1 - w.t0 > bestDur) { bestDur = w.t1 - w.t0; climaxIdx = i; }
    }
  });
  const lastMax = Math.max(...groups[groups.length - 1].map((w) => w.t1 - w.t0));
  if (lastMax >= 0.9 * bestDur) climaxIdx = groups.length - 1;
}
const climaxWords = groups[climaxIdx].map((w) => w.text);
// fnName from the SOURCE lyric line of the climax group (the "meat" pair,
// words[1]+words[2] when long enough — e.g. "sinau"+"nari" -> sinauNari).
const climaxLyricWords = (lyricLines[groups[climaxIdx].srcLine] || { text: climaxWords.join(' ') }).text
  .split(/\s+/).filter(Boolean).map(display).filter(Boolean);
const fnWords = climaxLyricWords.length >= 4
  ? [climaxLyricWords[1], climaxLyricWords[2]]
  : climaxWords.length >= 2 ? [climaxWords[0], climaxWords[1]] : [climaxWords[0] || 'sing', 'lagu'];
let fnName = camel(fnWords).replace(/[^a-zA-Z0-9]/g, '');
if (!/^[a-zA-Z]/.test(fnName)) fnName = 'sing' + cap(fnName);
const highlightWord = (climaxWords[climaxWords.length - 1] || 'lagu').toLowerCase().replace(/[^a-z0-9]/g, '');
const highlightTok = groups[climaxIdx][groups[climaxIdx].length - 1];
const highlightAt = highlightTok ? highlightTok.t0 : duration * 0.8;

// ------------------------------------------------- 4. compose TS lines
const CURSORS = ['#fbbf24', '#fb7185', '#2dd4bf', '#34d399', '#ff4d6d'];
const ID_COLORS = ['obj', 'fn', 'orange', 'teal', 'danger'];
// token builder: {text, color, t0, t1, opts}
function punctAfter(prev, next) {
  const t0 = Number(prev.t1.toFixed(2));
  // never let t1 fall before t0+0.02 (adjacent sung words can be back-to-back)
  const t1 = Number(Math.max(t0 + 0.02, Math.min(prev.t1 + 0.06, next ? next.t0 - 0.01 : prev.t1 + 0.06)).toFixed(2));
  return [t0, t1];
}
// shapes: each consumes ALL words of the group, returns token specs
// (without leading keyword timing — filled in by the caller).
function shapeCall(ws, opts = {}) {
  const toks = [];
  const n = ws.length;
  const first = ws[0], second = ws[1];
  toks.push({ text: first.text, color: pick(ID_COLORS), t0: first.t0, t1: first.t1 });
  if (n >= 2) {
    const [a, b] = punctAfter(first, second);
    toks.push({ text: '.', color: 'punct', t0: a, t1: b });
    toks.push({ text: second.text, color: 'fn', t0: second.t0, t1: second.t1 });
  }
  const [a, b] = punctAfter(ws[Math.min(1, n - 1)], ws[2] || null);
  toks.push({ text: '(', color: 'brGold', t0: a, t1: b });
  let openParenT1 = b;
  for (let i = 2; i < n; i++) {
    if (i > 2) {
      const [ca, cb] = punctAfter(ws[i - 1], ws[i]);
      toks.push({ text: ', ', color: 'punct', t0: ca, t1: cb });
    }
    const isStr = opts.stringLast && i === n - 1;
    toks.push({
      text: isStr ? `"${ws[i].text}"` : ws[i].text,
      color: isStr ? 'strGold' : pick(ID_COLORS),
      t0: ws[i].t0, t1: ws[i].t1,
      ...(opts.heroWord === ws[i].text ? { hero: opts.heroVal || 1.3 } : {}),
    });
  }
  const last = ws[n - 1];
  const za = Math.max(last.t1, openParenT1);
  toks.push({ text: ');', color: 'brGold', t0: za, t1: Number((za + 0.03).toFixed(2)) });
  return toks;
}
function shapeIf(ws, keyword) {
  const toks = [];
  const kw = keyword || 'if';
  const n = ws.length;
  toks.push({ text: kw, color: 'kw', t0: 0, t1: 0, _kw: true });
  toks.push({ text: ' ', color: 'punct', t0: 0, t1: 0, _kw: true });
  toks.push({ text: '(', color: 'brGold', t0: 0, t1: 0, _kw: true });
  if (n === 2) {
    toks.push({ text: ws[0].text, color: 'obj', t0: ws[0].t0, t1: ws[0].t1 });
    const [a, b] = punctAfter(ws[0], ws[1]);
    toks.push({ text: '.', color: 'punct', t0: a, t1: b });
    toks.push({ text: ws[1].text, color: 'fn', t0: ws[1].t0, t1: ws[1].t1 });
  } else if (n === 3) {
    toks.push({ text: ws[0].text, color: 'obj', t0: ws[0].t0, t1: ws[0].t1 });
    const [a, b] = punctAfter(ws[0], ws[1]);
    toks.push({ text: '.', color: 'punct', t0: a, t1: b });
    toks.push({ text: ws[1].text, color: 'fn', t0: ws[1].t0, t1: ws[1].t1 });
    const [c, d] = punctAfter(ws[1], ws[2]);
    toks.push({ text: '(', color: 'brGold', t0: c, t1: d });
    toks.push({ text: ws[2].text, color: 'orange', t0: ws[2].t0, t1: ws[2].t1 });
    const [e, f] = punctAfter(ws[2], null);
    toks.push({ text: ')', color: 'brGold', t0: e, t1: f });
  } else {
    // n >= 4: a.b && c.d ( ... )
    const mid = Math.min(4, n);
    for (let i = 0; i < mid; i += 2) {
      if (i > 0) {
        const [a, b] = punctAfter(ws[i - 1], ws[i]);
        toks.push({ text: ' ', color: 'punct', t0: a, t1: a + 0.02 });
        toks.push({ text: '&&', color: 'kw', t0: a + 0.02, t1: b });
        toks.push({ text: ' ', color: 'punct', t0: b, t1: b + 0.01 });
      }
      toks.push({ text: ws[i].text, color: i === 0 ? 'obj' : 'teal', t0: ws[i].t0, t1: ws[i].t1 });
      if (i + 1 < mid) {
        const [a, b] = punctAfter(ws[i], ws[i + 1]);
        toks.push({ text: '.', color: 'punct', t0: a, t1: b });
        toks.push({ text: ws[i + 1].text, color: 'fn', t0: ws[i + 1].t0, t1: ws[i + 1].t1 });
      }
    }
    if (n > 4) {
      const [a, b] = punctAfter(ws[3], ws[4]);
      toks.push({ text: '(', color: 'brGold', t0: a, t1: b });
      for (let i = 4; i < n; i++) {
        if (i > 4) {
          const [ca, cb] = punctAfter(ws[i - 1], ws[i]);
          toks.push({ text: ', ', color: 'punct', t0: ca, t1: cb });
        }
        toks.push({ text: ws[i].text, color: pick(ID_COLORS), t0: ws[i].t0, t1: ws[i].t1 });
      }
      const [za, zb] = punctAfter(ws[n - 1], null);
      toks.push({ text: ')', color: 'brGold', t0: za, t1: zb });
    }
  }
  const last = ws[n - 1];
  const [a, b] = punctAfter(last, null);
  toks.push({ text: ')', color: 'brGold', t0: a, t1: b });
  toks.push({ text: ' ', color: 'punct', t0: b, t1: b + 0.01 });
  toks.push({ text: '{', color: 'brViolet', t0: b + 0.01, t1: b + 0.05 });
  return toks;
}
function shapeConst(ws) {
  const toks = [];
  const n = ws.length;
  toks.push({ text: 'const', color: 'kw', t0: 0, t1: 0, _kw: true });
  toks.push({ text: ' ', color: 'punct', t0: 0, t1: 0, _kw: true });
  toks.push({ text: ws[0].text, color: 'obj', t0: ws[0].t0, t1: ws[0].t1 });
  const [a, b] = punctAfter(ws[0], ws[1] || null);
  toks.push({ text: ' ', color: 'punct', t0: a, t1: a + 0.01 });
  toks.push({ text: '=', color: 'punct', t0: a + 0.01, t1: b });
  toks.push({ text: ' ', color: 'punct', t0: b, t1: b + 0.01 });
  if (n === 2) {
    toks.push({ text: ws[1].text, color: 'fn', t0: ws[1].t0, t1: ws[1].t1 });
  } else if (n === 3) {
    toks.push({ text: ws[1].text, color: 'fn', t0: ws[1].t0, t1: ws[1].t1 });
    const [c, d] = punctAfter(ws[1], ws[2]);
    toks.push({ text: '.', color: 'punct', t0: c, t1: d });
    toks.push({ text: ws[2].text, color: 'orange', t0: ws[2].t0, t1: ws[2].t1 });
  } else if (n === 4) {
    toks.push({ text: ws[1].text, color: 'fn', t0: ws[1].t0, t1: ws[1].t1 });
    const [c, d] = punctAfter(ws[1], ws[2]);
    toks.push({ text: '(', color: 'brGold', t0: c, t1: d });
    toks.push({ text: ws[2].text, color: 'orange', t0: ws[2].t0, t1: ws[2].t1 });
    const [e, f] = punctAfter(ws[2], ws[3]);
    toks.push({ text: ', ', color: 'punct', t0: e, t1: f });
    toks.push({ text: ws[3].text, color: 'teal', t0: ws[3].t0, t1: ws[3].t1 });
    const [g, h] = punctAfter(ws[3], null);
    toks.push({ text: ')', color: 'brGold', t0: g, t1: h });
  } else {
    // n >= 5: const a = b.c, d = e;
    toks.push({ text: ws[1].text, color: 'fn', t0: ws[1].t0, t1: ws[1].t1 });
    const [c, d] = punctAfter(ws[1], ws[2]);
    toks.push({ text: '.', color: 'punct', t0: c, t1: d });
    toks.push({ text: ws[2].text, color: 'orange', t0: ws[2].t0, t1: ws[2].t1 });
    const [e, f] = punctAfter(ws[2], ws[3]);
    toks.push({ text: ', ', color: 'punct', t0: e, t1: f });
    toks.push({ text: ws[3].text, color: 'teal', t0: ws[3].t0, t1: ws[3].t1 });
    const [g, h] = punctAfter(ws[3], ws[4]);
    toks.push({ text: ' ', color: 'punct', t0: g, t1: g + 0.01 });
    toks.push({ text: '=', color: 'punct', t0: g + 0.01, t1: h });
    toks.push({ text: ' ', color: 'punct', t0: h, t1: h + 0.01 });
    toks.push({ text: ws[4].text, color: 'danger', t0: ws[4].t0, t1: ws[4].t1 });
    if (n > 5) {
      const [i2, j2] = punctAfter(ws[4], ws[5]);
      toks.push({ text: '.', color: 'punct', t0: i2, t1: j2 });
      toks.push({ text: ws[5].text, color: 'fn', t0: ws[5].t0, t1: ws[5].t1 });
    }
  }
  const last = ws[n - 1];
  const [za, zb] = punctAfter(last, null);
  toks.push({ text: ';', color: 'brGold', t0: za, t1: zb });
  return toks;
}
function shapeAwait(ws) {
  const toks = [];
  const n = ws.length;
  toks.push({ text: 'await', color: 'kw', t0: 0, t1: 0, _kw: true });
  toks.push({ text: ' ', color: 'punct', t0: 0, t1: 0, _kw: true });
  toks.push({ text: ws[0].text, color: 'fn', t0: ws[0].t0, t1: ws[0].t1 });
  const [a, b] = punctAfter(ws[0], ws[1] || null);
  toks.push({ text: '(', color: 'brGold', t0: a, t1: b });
  for (let i = 1; i < n; i++) {
    if (i > 1) {
      const [ca, cb] = punctAfter(ws[i - 1], ws[i]);
      toks.push({ text: ', ', color: 'punct', t0: ca, t1: cb });
    }
    // chain pairs: ws[i].ws[i+1] as one arg when it fits
    if (i + 1 < n && (n - i) >= 2 && i % 2 === 1) {
      toks.push({ text: ws[i].text, color: pick(ID_COLORS), t0: ws[i].t0, t1: ws[i].t1 });
      const [da, db] = punctAfter(ws[i], ws[i + 1]);
      toks.push({ text: '.', color: 'punct', t0: da, t1: db });
      toks.push({ text: ws[i + 1].text, color: 'fn', t0: ws[i + 1].t0, t1: ws[i + 1].t1 });
      i++;
    } else {
      toks.push({ text: ws[i].text, color: pick(ID_COLORS), t0: ws[i].t0, t1: ws[i].t1 });
    }
  }
  const last = ws[n - 1];
  const [za, zb] = punctAfter(last, null);
  toks.push({ text: ');', color: 'brGold', t0: za, t1: zb });
  return toks;
}
function shapeReturn(ws) {
  const toks = [];
  const n = ws.length;
  toks.push({ text: 'return', color: 'kw', t0: 0, t1: 0, _kw: true });
  toks.push({ text: ' ', color: 'punct', t0: 0, t1: 0, _kw: true });
  if (n === 2) {
    toks.push({ text: ws[0].text, color: 'obj', t0: ws[0].t0, t1: ws[0].t1 });
    const [a, b] = punctAfter(ws[0], ws[1]);
    toks.push({ text: '.', color: 'punct', t0: a, t1: b });
    toks.push({ text: ws[1].text, color: 'fn', t0: ws[1].t0, t1: ws[1].t1 });
  } else {
    toks.push({ text: ws[0].text, color: 'obj', t0: ws[0].t0, t1: ws[0].t1 });
    const [a, b] = punctAfter(ws[0], ws[1]);
    toks.push({ text: '.', color: 'punct', t0: a, t1: b });
    toks.push({ text: ws[1].text, color: 'fn', t0: ws[1].t0, t1: ws[1].t1 });
    const [c, d] = punctAfter(ws[1], ws[2]);
    toks.push({ text: '(', color: 'brGold', t0: c, t1: d });
    for (let i = 2; i < n; i++) {
      if (i > 2) {
        const [ca, cb] = punctAfter(ws[i - 1], ws[i]);
        toks.push({ text: ', ', color: 'punct', t0: ca, t1: cb });
      }
      toks.push({ text: ws[i].text, color: pick(ID_COLORS), t0: ws[i].t0, t1: ws[i].t1 });
    }
    const [za, zb] = punctAfter(ws[n - 1], null);
    toks.push({ text: ')', color: 'brGold', t0: za, t1: zb });
  }
  const last = ws[n - 1];
  const [ea, eb] = punctAfter(last, null);
  toks.push({ text: ';', color: 'brGold', t0: ea, t1: eb });
  return toks;
}
// fix leading keyword token times: they sit just before the first word.
// They keep a _kwPrefix marker so the post-pass below can re-time them
// against the previous line (a keyword span must never start before the
// previous line has finished typing).
function fixKeywordTimes(toks, firstWordT0) {
  const kws = toks.filter((t) => t._kw);
  if (!kws.length) return toks;
  const spanStart = Math.max(0.02, firstWordT0 - 0.3);
  const spanEnd = Math.max(spanStart + 0.1, firstWordT0 - 0.03);
  const step = (spanEnd - spanStart) / kws.length;
  kws.forEach((t, i) => {
    t.t0 = Number((spanStart + i * step).toFixed(2));
    t.t1 = Number((spanStart + (i + 1) * step).toFixed(2));
    delete t._kw;
    t._kwPrefix = true;
  });
  return toks;
}

// choose a shape per group (deterministic rotation + seed offset)
const SHAPES = ['call', 'if', 'const', 'await', 'return', 'call', 'if', 'call'];
const bodyLines = [];
{
  let ifUsed = 0;
  groups.forEach((g, gi) => {
    let shape = SHAPES[(gi + (seed % 3)) % SHAPES.length];
    if (g.length < 2) shape = 'call'; // 1-word groups only fit the call shape
    if (gi === 0) shape = 'call'; // first body line: no keyword prefix (no room before the header)
    // guarantee >= 2 real TS constructs early, and exactly one 'if' block
    // opener in the first half + one in the second half
    if (gi === 1) shape = 'if';
    if (gi === Math.max(2, Math.floor(groups.length * 0.6))) shape = g.length >= 2 ? 'const' : 'call';
    if (shape === 'if') ifUsed++;
    if (shape === 'if' && ifUsed > 1) shape = 'call'; // at most ONE if-block
    let toks;
    if (shape === 'if') toks = shapeIf(g, gi % 2 === 0 ? 'if' : 'while');
    else if (shape === 'const') toks = shapeConst(g);
    else if (shape === 'await') toks = shapeAwait(g);
    else if (shape === 'return') toks = shapeReturn(g);
    else toks = shapeCall(g, { stringLast: gi === climaxIdx, heroWord: gi === climaxIdx ? g[g.length - 1].text : null, heroVal: 1.52 });
    toks = fixKeywordTimes(toks, g[0].t0);
    bodyLines.push({ words: g, shape, toks, opensBlock: shape === 'if' });
  });
}
// line text length guard (<= 42 incl indent): if a line is too long, the
// shape already keeps words tight; verify and shorten by turning the last
// arg into a string is NOT needed — report instead (checked by lint).

// ------------------------------------------------- 5. micro-UI assignment
// Deterministic: positions derive from line index + seed, so the same song
// always produces the same file, but different songs differ.
function lineTextLen(line) {
  return (line.indent || 0) + line.toks.reduce((s, t) => s + t.text.length, 0);
}
function colOfToken(line, tokIdx) {
  // column excluding indent (lint counts squiggle/autocomplete cols this way)
  let c = 0;
  for (let i = 0; i < tokIdx; i++) c += line.toks[i].text.length;
  return c;
}
function wordTokIndex(line, wordText) {
  return line.toks.findIndex((t) => t.text === wordText || t.text === `"${wordText}"`);
}
// indent plan: header 0 -> body 2; one 'if' block -> indent 4 inside;
// closers at 2 then 0. Blank line separates the two halves.
const ifLineIdx = bodyLines.findIndex((l) => l.opensBlock);
const lines = [];
const firstT0 = bodyLines[0].words[0].t0;
// header must finish BEFORE the first sung word (lint OVERLAP allows only
// 0.12s slack). When the first word starts almost immediately — e.g. an
// auto window that begins exactly on a lyric line start — the header
// types in a flash instead of overlapping the first body line.
const headerEnd = firstT0 >= 0.35
  ? Math.max(0.25, firstT0 - 0.05)
  : Math.max(0.04, firstT0 - 0.01);
{
  const h = headerEnd;
  const t00 = Math.min(0.02, h * 0.1); // first token starts almost at 0
  const headerToks = [
    { text: 'async', color: 'kw', t0: t00, t1: Number((h * 0.18).toFixed(2)) },
    { text: ' ', color: 'punct', t0: Number((h * 0.18).toFixed(2)), t1: Number((h * 0.22).toFixed(2)) },
    { text: 'function', color: 'kw', t0: Number((h * 0.22).toFixed(2)), t1: Number((h * 0.42).toFixed(2)) },
    { text: ' ', color: 'punct', t0: Number((h * 0.42).toFixed(2)), t1: Number((h * 0.46).toFixed(2)) },
    { text: fnName, color: 'fn', t0: Number((h * 0.46).toFixed(2)), t1: Number((h * 0.72).toFixed(2)), hero: 0.95 },
    { text: '()', color: 'brGold', t0: Number((h * 0.72).toFixed(2)), t1: Number((h * 0.8).toFixed(2)) },
    { text: ' ', color: 'punct', t0: Number((h * 0.8).toFixed(2)), t1: Number((h * 0.84).toFixed(2)) },
    { text: '{', color: 'brViolet', t0: Number((h * 0.84).toFixed(2)), t1: Number(h.toFixed(2)) },
  ];
  lines.push({ num: '01', indent: 0, cursorColor: '#ff6b35', toks: headerToks, header: true });
}
let insideIf = false;
let blankInserted = false;
let ifClosed = false;
bodyLines.forEach((bl, gi) => {
  let indent = 2;
  if (insideIf) indent = 4;
  if (bl.opensBlock && gi === ifLineIdx) indent = 2;
  const line = {
    num: String(lines.length + 1).padStart(2, '0'),
    indent, cursorColor: CURSORS[gi % CURSORS.length],
    toks: bl.toks, shape: bl.shape, words: bl.words, gi,
  };
  lines.push(line);
  if (bl.opensBlock) insideIf = true;
  // close the if-block after 2 lines inside it — but ONLY if there is a
  // real time gap (>= 0.35s) before the next line starts; otherwise the
  // structural '}' has no time slot and the block is closed at the end.
  if (insideIf && gi > ifLineIdx + 1) {
    const prevEnd = Math.max(...line.toks.map((t) => t.t1));
    const nextFirst = bodyLines[gi + 1] ? bodyLines[gi + 1].words[0].t0 : duration;
    if (nextFirst - prevEnd >= 0.35) {
      lines.push({ num: String(lines.length + 1).padStart(2, '0'), indent: 2, cursorColor: '#2dd4bf', toks: [
        { text: '}', color: 'brViolet', t0: 0, t1: 0, _close: true },
        { text: ' // end if', color: 'comment', t0: 0, t1: 0, _close: true, italic: true },
      ], closer: true });
      lines.push({ num: String(lines.length + 1).padStart(2, '0'), blank: true, indent: 0, toks: [] });
      insideIf = false;
      ifClosed = true;
      blankInserted = true;
    }
  }
  // blank stanza break halfway through (only once)
  if (!blankInserted && gi === Math.floor(bodyLines.length / 2) && !insideIf) {
    lines.push({ num: String(lines.length + 1).padStart(2, '0'), blank: true, indent: 0, toks: [] });
    blankInserted = true;
  }
});
// final closers: one '}' closes the function; a second '}' (// end if)
// only when the if-block is still open at the end of the file.
// Times are fixed up AFTER the mid-file closer times (see below) — both
// closers must land after every other line has finished typing.
const lastBody = [...lines].reverse().find((l) => l.words);
if (insideIf) {
  lines.push({ num: String(lines.length + 1).padStart(2, '0'), indent: 2, cursorColor: '#2dd4bf', toks: [
    { text: '}', color: 'brViolet', t0: 0, t1: 0, _finalClose: true },
    { text: ' // end if', color: 'comment', t0: 0, t1: 0, _finalClose: true, italic: true },
  ], closer: true });
}
lines.push({ num: String(lines.length + 1).padStart(2, '0'), indent: 0, cursorColor: '#2dd4bf', toks: [
  { text: '}', color: 'brViolet', t0: 0, t1: 0, _finalClose: true },
], closer: true });
// fix closer times: mid-file '}' first (right after its if-block), then the
// final closers after ALL other lines (incl. the mid-file closer)
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  if (!l.closer || !l.toks.some((t) => t._close)) continue;
  const prev = [...lines.slice(0, i)].reverse().find((x) => x.words);
  const t0 = prev ? Math.max(...prev.toks.map((t) => t.t1)) + 0.05 : 1;
  l.toks[0].t0 = Number(t0.toFixed(2));
  l.toks[0].t1 = Number((t0 + 0.1).toFixed(2));
  l.toks[1].t0 = Number((t0 + 0.1).toFixed(2));
  l.toks[1].t1 = Number((t0 + 0.2).toFixed(2));
  l.toks.forEach((t) => delete t._close);
}
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  if (!l.closer || !l.toks.some((t) => t._finalClose)) continue;
  // max end of everything before this closer (incl. already-fixed closers)
  const before = lines.slice(0, i).filter((x) => x.toks.length);
  const maxEnd = before.length ? Math.max(...before.flatMap((x) => x.toks.map((t) => t.t1))) : duration - 5;
  const t0 = Number((maxEnd + 0.05).toFixed(2));
  // first token of the final closer(s); the '// end if' comment (if any) follows
  l.toks[0].t0 = t0;
  l.toks[0].t1 = Number((t0 + 0.1).toFixed(2));
  if (l.toks[1]) {
    l.toks[1].t0 = Number((t0 + 0.1).toFixed(2));
    l.toks[1].t1 = Number((t0 + 0.2).toFixed(2));
  }
  l.toks.forEach((t) => delete t._finalClose);
}
// renumber + sanitize overlaps between consecutive non-blank lines
lines.forEach((l, i) => { l.num = String(i + 1).padStart(2, '0'); });
const prevNonBlank = (idx) => {
  for (let j = idx - 1; j >= 0; j--) if (lines[j].toks.length) return lines[j];
  return null;
};
// re-time leading keyword prefixes right before the first word of the line
// (never anchored to prevEnd, which creates >2.5s DEAD GAP when there is a
// long instrumental pause between lines).
for (let i = 1; i < lines.length; i++) {
  const l = lines[i];
  if (!l.toks.length || !l.toks.some((t) => t._kwPrefix)) continue;
  const prev = prevNonBlank(i);
  if (!prev) continue;
  const prevEnd = Math.max(...prev.toks.map((t) => t.t1));
  const wordToks = l.toks.filter((t) => !t._kwPrefix);
  if (!wordToks.length) continue;
  const kws = l.toks.filter((t) => t._kwPrefix);
  let firstWordT0 = Math.min(...wordToks.map((t) => t.t0));
  if (firstWordT0 < prevEnd + 0.12) {
    const shift = prevEnd + 0.12 - firstWordT0;
    for (const wt of wordToks) {
      wt.t0 = Number((wt.t0 + shift).toFixed(2));
      wt.t1 = Number((Math.max(wt.t0 + 0.04, wt.t1 + shift)).toFixed(2));
    }
    firstWordT0 = Math.min(...wordToks.map((t) => t.t0));
  }
  const spanEnd = Number((firstWordT0 - 0.01).toFixed(2));
  const spanStart = Number(Math.max(prevEnd + 0.02, spanEnd - 0.30).toFixed(2));
  const step = Math.max(0.02, (spanEnd - spanStart) / kws.length);
  kws.forEach((t, k) => {
    t.t0 = Number((spanStart + k * step).toFixed(2));
    t.t1 = Number((Math.min(spanEnd, spanStart + (k + 1) * step)).toFixed(2));
  });
}
// Enforce monotonic non-overlapping line starts across all non-blank lines
// and clamp any internal token gap > 2.2s (lint DEAD GAP threshold is 2.5s).
for (let i = 1; i < lines.length; i++) {
  const b = lines[i];
  if (!b.toks.length) continue;
  const a = prevNonBlank(i);
  if (a) {
    const aEnd = Math.max(...a.toks.map((t) => t.t1));
    const minStart = Number((aEnd + 0.02).toFixed(2));
    let cursor = minStart;
    for (const t of b.toks) {
      if (t.t0 < cursor) t.t0 = cursor;
      if (t.t1 < t.t0 + 0.02) t.t1 = Number((t.t0 + 0.04).toFixed(2));
      cursor = t.t0;
    }
  }
  for (let j = 1; j < b.toks.length; j++) {
    const prevT = b.toks[j - 1];
    const curT = b.toks[j];
    const gap = curT.t0 - prevT.t1;
    if (gap > 2.2) {
      if (prevT._kwPrefix || /^[\s=.(,;:'"]+$/.test(prevT.text)) {
        prevT.t1 = Number((curT.t0 - 0.05).toFixed(2));
        prevT.t0 = Number(Math.min(prevT.t0, prevT.t1 - 0.04).toFixed(2));
      } else {
        curT.t0 = Number((prevT.t1 + 2.0).toFixed(2));
        if (curT.t1 < curT.t0 + 0.02) curT.t1 = Number((curT.t0 + 0.04).toFixed(2));
      }
    }
  }
}
const body = lines.filter((l) => l.words && !l.header);
// hero: one per body line on its longest word, climax line gets 1.52
let heroCount = 0;
body.forEach((l, bi) => {
  let best = null;
  for (const t of l.toks) {
    if (/^[a-zA-Z]/.test(t.text) && t.text.length >= 3 && (!best || (t.t1 - t.t0) > (best.t1 - best.t0))) best = t;
  }
  if (!best) return;
  const isClimax = l.gi === climaxIdx;
  best.hero = isClimax ? 1.52 : Number((1.2 + (bi % 4) * 0.05).toFixed(2));
  heroCount++;
});
// ghostText on 2 lines (tail word accept with snapIn)
const ghostLines = body.filter((l, i) => i >= 1 && i <= body.length - 2 && l.words.length >= 3).slice(0, 2);
if (ghostLines.length < 2) ghostLines.push(...body.filter((l) => !ghostLines.includes(l)).slice(0, 2 - ghostLines.length));
ghostLines.forEach((l) => {
  const lastW = l.words[l.words.length - 1];
  const ti = wordTokIndex(l, lastW.text);
  const tok = ti >= 0 ? l.toks[ti] : null;
  if (!tok) return;
  const prevTok = l.toks[Math.max(0, ti - 1)];
  l.ghostText = {
    colStart: colOfToken(l, Math.max(0, ti)),
    text: `.${lastW.text}");`,
    tGhostStart: Number(Math.max(0, tok.t0 - 0.5).toFixed(2)),
    tAccept: tok.t0,
  };
  tok.snapIn = true;
  if (!tok.hero) tok.hero = 1.3;
});
// select: 6 tokens across lines, each held ~1.0s
{
  const cands = [];
  body.forEach((l) => l.toks.forEach((t) => {
    if (/^[a-zA-Z]/.test(t.text) && t.text.length >= 3) cands.push({ l, t });
  }));
  const step = Math.max(1, Math.floor(cands.length / 6));
  let n = 0;
  for (let i = 0; i < cands.length && n < 6; i += step) {
    const { t } = cands[i];
    t.selectAt = Number((t.t0 + 0.15).toFixed(2));
    t.selectUntil = Number((t.t0 + 1.15).toFixed(2));
    t.selectCol = '#2dd4bf';
    n++;
  }
}
// tooltip: first two eligible body lines (≥2 words, 2nd word findable),
// scanning in order — fixed indices are fragile when groups split/merge
{
  let assigned = 0;
  for (let i = 1; i < body.length && assigned < 2; i++) {
    const l = body[i];
    if (!l || l.words.length < 2) continue;
    const w0 = l.words[0], w1 = l.words[1];
    const ti = wordTokIndex(l, w1.text);
    if (ti < 0) continue;
    l.tooltip = {
      colStart: Math.min(10, Math.max(4, colOfToken(l, ti))),
      text: `${w0.text.toLowerCase()}: `,
      typeText: cap(w1.text),
      t0: Number(w1.t0.toFixed(2)),
      t1: Number((w1.t0 + 1.8).toFixed(2)),
    };
    assigned++;
  }
}
// autocomplete: one mid line, 3 items from following sung words
let acLine = null, acTok = null;
{
  const mid = body[Math.floor(body.length * 0.6)] || body[body.length - 2];
  if (mid) {
    const lineStart = Math.min(...mid.toks.map((x) => x.t0));
    // word tokens with their REAL token index in mid.toks
    const wordToks = mid.toks.map((t, i) => ({ t, i }))
      .filter(({ t }) => /^[a-zA-Z]/.test(t.text) && t.text.length >= 3);
    const cand = wordToks.find(({ t, i }) => t.t0 - lineStart >= 1.2 && colOfToken(mid, i) <= 24);
    const chosen = cand || wordToks[1] || wordToks[0];
    if (chosen) {
      acLine = mid; acTok = chosen.t;
      const allWords = body.flatMap((l) => l.words.map((w) => w.text));
      const idx = allWords.findIndex((w) => w === acTok.text.replace(/"/g, ''));
      const items = [0, 1, 2].map((k) => {
        const w = allWords[(idx + 1 + k) % allWords.length] || 'lagu';
        const sig = allWords[(idx + 2 + k) % allWords.length] || 'nada';
        return { kind: ['ƒ', '□', '◇'][k], color: ['#fbbf24', '#2dd4bf', '#fb7185'][k], label: w.toLowerCase(), sig: cap(sig) };
      });
      mid.autocomplete = {
        anchorChar: Math.min(24, colOfToken(mid, chosen.i)),
        tOpen: Number((acTok.t0 - 0.5).toFixed(2)),
        tSelect: Number((acTok.t0 - 0.1).toFixed(2)),
        tAccept: acTok.t0,
        items,
      };
      acTok.snapIn = true;
      if (!acTok.hero) acTok.hero = 1.35;
    }
  }
}
// liveReplace + squiggle + badge on the climax line
{
  const cl = body.find((l) => l.gi === climaxIdx) || body[body.length - 1];
  if (cl && cl.words.length >= 2) {
    const heroTok = cl.toks.find((t) => t.hero >= 1.5) || cl.toks[cl.toks.length - 2];
    const oldIdx = Math.max(0, cl.toks.indexOf(heroTok) - 2);
    const oldTok = cl.toks[oldIdx];
    const oldWord = cl.words[Math.min(cl.words.length - 2, 1)].text;
    const tOldEnd = Number(Math.min(oldTok.t1 + 0.4, Math.max(oldTok.t1 + 0.05, heroTok.t0 - 0.08)).toFixed(2));
    const tSelectStart = Number(Math.min(tOldEnd + 0.05, Math.max(oldTok.t1 + 0.06, heroTok.t0 - 0.04)).toFixed(2));
    const tReplaceAt = Number(Math.max(heroTok.t0, tSelectStart + 0.05).toFixed(2));
    cl.liveReplace = {
      colStart: colOfToken(cl, oldIdx),
      oldText: `"${oldWord}"`,
      oldColor: 'orange',
      tOldStart: oldTok.t0,
      tOldEnd,
      tSelectStart,
      tReplaceAt,
    };
    heroTok.snapIn = true;
    // squiggle under a later word on the same line (not the first token —
    // lint warns when squiggle.tStart is within 0.2s of the line start,
    // so require >= 0.25s of room; fall back to the last word on the line)
    const lineStart = Math.min(...cl.toks.map((t) => t.t0));
    let sqIdx = cl.toks.findIndex((t, i) => i >= 2 && /^[a-zA-Z]{4,}/.test(t.text) && t.t0 >= lineStart + 0.25);
    if (sqIdx < 0) {
      for (let i = cl.toks.length - 1; i >= 0; i--) {
        if (/^[a-zA-Z]{4,}/.test(cl.toks[i].text)) { sqIdx = i; break; }
      }
    }
    if (sqIdx >= 0) {
      const sq = cl.toks[sqIdx];
      cl.squiggle = { startChar: colOfToken(cl, sqIdx), endChar: colOfToken(cl, sqIdx) + sq.text.length, tStart: sq.t0, color: '#ff4d6d' };
      const lineEnd = Math.max(...cl.toks.map((t) => t.t1));
      cl.badge = { text: `⊗ error: ${sq.text}?`, tStart: Number(Math.max(sq.t1 + 0.3, lineEnd - 1.0).toFixed(2)), color: '#ff4d6d' };
    }
  }
}
// recount heroes (ghost/autocomplete may have added some)
heroCount = lines.flatMap((l) => l.toks || []).filter((t) => t.hero >= 1.15).length;

// ------------------------------------------------- 6. camera + impacts
const shots = [];
function shot(t, o) {
  shots.push({ t: Number(t.toFixed(2)), dist: o.dist, yaw: Number(o.yaw.toFixed(2)), pitch: Number(o.pitch.toFixed(2)), roll: Number(o.roll.toFixed(2)), fov: o.fov, trackX: o.trackX, panBiasX: o.panBiasX, panBiasY: o.panBiasY, curve: o.curve });
}
const CURVES = ['float', 'zolly', 'whip', 'snapOut'];
shot(0, { dist: 760, yaw: -0.34, pitch: 0.18, roll: -0.06, fov: 44, trackX: 0.28, panBiasX: 18, panBiasY: -40, curve: 'snapOut' });
let yawSign = -1;
body.forEach((l, bi) => {
  const tStart = Math.min(...l.toks.map((t) => t.t0));
  yawSign *= -1;
  shot(tStart, {
    dist: Math.round(range(214, 262)), yaw: yawSign * range(0.24, 0.44),
    pitch: range(-0.08, 0.04), roll: yawSign * range(0.06, 0.1),
    fov: Math.round(range(40, 48)), trackX: range(0.9, 0.96),
    panBiasX: Math.round(range(12, 24)), panBiasY: Math.round(range(-6, 6)),
    curve: l.gi === climaxIdx ? 'zolly' : CURVES[bi % CURVES.length],
  });
  // hero word shot (only if clearly separated from the line start)
  const heroes = l.toks.filter((t) => t.hero >= 1.3);
  for (const h of heroes) {
    if (h.t0 - tStart >= 1.0) {
      yawSign *= -1;
      shot(h.t0, {
        dist: Math.round(range(214, 250)), yaw: yawSign * range(0.26, 0.42),
        pitch: range(-0.09, -0.02), roll: yawSign * range(0.06, 0.1),
        fov: 49, trackX: 0.96, panBiasX: Math.round(range(12, 20)), panBiasY: Math.round(range(2, 8)),
        curve: 'zolly',
      });
    }
  }
});
// wide flyover after the blank stanza break
{
  const blank = lines.find((l) => l.blank);
  if (blank) {
    const prev = [...lines].filter((l) => l.words && lines.indexOf(l) < lines.indexOf(blank)).pop();
    const t = prev ? Math.max(...prev.toks.map((x) => x.t1)) + 0.3 : duration / 2;
    shot(t, { dist: 560, yaw: 0.22, pitch: 0.14, roll: 0.04, fov: 42, trackX: 0.4, panBiasX: 0, panBiasY: -24, curve: 'snapOut' });
  }
}
// autocomplete pullback (must sit inside [tOpen-0.8, tAccept+0.35])
if (acLine && acLine.autocomplete) {
  const ac = acLine.autocomplete;
  shot(ac.tOpen - 0.5, { dist: 365, yaw: -0.22, pitch: 0.04, roll: -0.04, fov: 42, trackX: 0.78, panBiasX: 26, panBiasY: -34, curve: 'float' });
}
// outro: wide breather, terminal dive, snap-out
const lastEnd = Math.max(...body.flatMap((l) => l.toks.map((t) => t.t1)));
shot(Math.min(lastEnd + 0.25, duration - 5.2), { dist: 570, yaw: -0.24, pitch: 0.15, roll: -0.04, fov: 42, trackX: 0.36, panBiasX: 10, panBiasY: -20, curve: 'snapOut' });
shot(duration - 4.0, { dist: 268, yaw: -0.22, pitch: -0.04, roll: -0.05, fov: 40, trackX: 0.2, panBiasX: -48, panBiasY: -215, curve: 'whip' });
shot(duration - 3.1, { dist: 248, yaw: 0.14, pitch: -0.02, roll: 0.03, fov: 42, trackX: 0.15, panBiasX: -28, panBiasY: -220, curve: 'float' });
shot(duration - 1.7, { dist: 690, yaw: -0.14, pitch: 0.12, roll: -0.02, fov: 43, trackX: 0.25, panBiasX: 10, panBiasY: -45, curve: 'snapOut' });
shot(duration, { dist: 790, yaw: -0.22, pitch: 0.16, roll: -0.03, fov: 44, trackX: 0.25, panBiasX: 10, panBiasY: -35, curve: 'float' });
// sort + drop shots closer than 0.35s (keep line-start / pullback / dive priority)
shots.sort((a, b) => a.t - b.t);
{
  const keep = [];
  for (const s of shots) {
    const prev = keep[keep.length - 1];
    if (prev && s.t - prev.t < 0.35) {
      // keep the later one if it is a pullback or dive, else keep the earlier
      const isSpecial = (x) => x.dist >= 325 || x.panBiasY <= -160;
      if (isSpecial(s) && !isSpecial(prev)) keep[keep.length - 1] = s;
      continue;
    }
    keep.push(s);
  }
  shots.length = 0; shots.push(...keep);
}
// fill camera gaps: repeatedly split the largest gap until all gaps <= 2.4s
// (lint caps gaps at ~3.0s; ballads have 5-8s between lyric lines)
{
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < shots.length; i++) {
      const prev = shots[i - 1], cur = shots[i];
      if (cur.t - prev.t > 2.4 && cur.t < duration - 2.0) {
        const mid = (prev.t + cur.t) / 2;
        shots.splice(i, 0, { t: Number(mid.toFixed(2)), dist: 240, yaw: Number((0.3 * (i % 2 === 0 ? 1 : -1)).toFixed(2)), pitch: -0.03, roll: 0.07, fov: 43, trackX: 0.93, panBiasX: 16, panBiasY: 2, curve: 'float' });
        changed = true;
        break;
      }
    }
  }
}
const heroTimes = lines.flatMap((l) => (l.toks || []).filter((t) => t.hero >= 1.15).map((t) => t.t0));
const lineStarts = body.map((l) => Math.min(...l.toks.map((t) => t.t0)));
const impacts = [...new Set([...lineStarts, ...heroTimes])].sort((a, b) => a - b).map((t) => ({
  t: Number(t.toFixed(2)),
  s: Number(Math.min(1.55, 0.95 + (t / duration) * 0.55 + (t === highlightAt ? 0.1 : 0)).toFixed(2)),
}));
const squiggleLine = lines.find((l) => l.squiggle);
const sqT = squiggleLine ? squiggleLine.squiggle.tStart : highlightAt - 7;
const diveT = duration - 4.0;
const termT = duration - 3.5;

// ------------------------------------------------- 7. emit choreography.js
const js = (v) => JSON.stringify(v).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const fmtTok = (t) => {
  const opts = [];
  if (t.hero) opts.push(`hero: ${t.hero}`);
  if (t.snapIn) opts.push('snapIn: true');
  if (t.selectAt != null) opts.push(`selectAt: ${t.selectAt}`, `selectUntil: ${t.selectUntil}`, `selectCol: '#2dd4bf'`);
  if (t.italic) opts.push('italic: true');
  const o = opts.length ? `, { ${opts.join(', ')} }` : '';
  return `tok(${js(t.text)}, ${js(t.color)}, ${t.t0}, ${t.t1}${o})`;
};
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  .replace(/\r/g, '\\r').replace(/\n/g, '\\n')
  .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
let out = '';
out += `// ── GENERATED BY Lyric //VSCode (generate_choreography.mjs, seed ${seed}) ──\n`;
out += `// Title: ${js(tsFile)} — ${js(artist)} ${js(title)}\n`;
out += `// Clip: src ${start.toFixed(2)}s – ${(start + duration).toFixed(2)}s (${duration}s, ${Math.round(duration * 120)} frames @ 120fps, BPM ${bpm})\n`;
out += `// Lyrics: LRCLIB official synced (ground truth for words). All token times\n`;
out += `// are WHISPER clip times, not LRCLIB times (YouTube audio can drift from\n`;
out += `// LRCLIB — e.g. Sinarengan ran ~+6.5s late). Corrections applied:\n`;
out += corrections.length ? `//   ${corrections.join(', ')}\n` : `//   (none — Whisper matched LRCLIB words exactly)\n`;
out += `// ────────────────────────────────────────────────────────────────────────────\n\n`;
out += `const META = {\n`;
out += `  title: '${esc(tsFile)}',\n`;
out += `  artist: '${esc(artist)}',\n`;
out += `  author: '${esc(title.toUpperCase())}',\n`;
out += `  brandTab: '${esc(artistSlug)}.ts',\n`;
out += `  fnName: '${esc(fnName)}',\n`;
out += `  width: 1080,\n`;
out += `  height: 1920,\n`;
out += `  fps: 120,\n`;
out += `  duration: ${duration},\n`;
out += `  totalFrames: ${Math.round(duration * 120)},\n`;
out += `  bpm: ${bpm},\n`;
out += `  beatPhase: ${beatPhase},\n`;
out += `  gitBumpAt: ${Number((highlightAt + 0.76).toFixed(2))},\n`;
out += `  errorTimes: [${Number(sqT.toFixed(2))}, ${Number((diveT + 0.1).toFixed(2))}],\n`;
out += `  clearErrorAt: ${Number((duration - 1.95).toFixed(2))},\n`;
const THEMES = {
  'amber-oled': {
    tabIconCol: '#fbbf24', tab2IconCol: '#fb7185', accentCol: '#fbbf24', statusBarBg: '#d4a017', statusBarDarkText: true,
    kw: '#ff6b35', fn: '#fbbf24', strGold: '#fb7185', strGreen: '#34d399', teal: '#2dd4bf',
    orange: '#fb923c', danger: '#ff4d6d', brGold: '#fbbf24', brViolet: '#c084fc', brCyan: '#22d3ee', comment: '#fbbf24',
  },
  'cyber-cyan': {
    tabIconCol: '#22d3ee', tab2IconCol: '#f472b6', accentCol: '#22d3ee', statusBarBg: '#0891b2', statusBarDarkText: false,
    kw: '#c084fc', fn: '#22d3ee', strGold: '#f472b6', strGreen: '#34d399', teal: '#2dd4bf',
    orange: '#fb923c', danger: '#ff4d6d', brGold: '#22d3ee', brViolet: '#c084fc', brCyan: '#38bdf8', comment: '#22d3ee',
  },
  'rose-neon': {
    tabIconCol: '#fb7185', tab2IconCol: '#a78bfa', accentCol: '#fb7185', statusBarBg: '#e11d48', statusBarDarkText: false,
    kw: '#fb923c', fn: '#fb7185', strGold: '#f472b6', strGreen: '#34d399', teal: '#2dd4bf',
    orange: '#fbbf24', danger: '#ff4d6d', brGold: '#fb7185', brViolet: '#a78bfa', brCyan: '#22d3ee', comment: '#fb7185',
  },
  'emerald-matrix': {
    tabIconCol: '#34d399', tab2IconCol: '#fbbf24', accentCol: '#34d399', statusBarBg: '#059669', statusBarDarkText: false,
    kw: '#38bdf8', fn: '#34d399', strGold: '#fbbf24', strGreen: '#4ade80', teal: '#2dd4bf',
    orange: '#fb923c', danger: '#ff4d6d', brGold: '#34d399', brViolet: '#c084fc', brCyan: '#22d3ee', comment: '#34d399',
  },
};
const theme = THEMES[input.theme] || THEMES['amber-oled'];
const statusBranch = String(input.branch || '').trim() || '⎇ main*';
const termDoneText = String(input.termNote || '').trim() || 'done — 0 errors';

out += `  fileIcon: 'TS',\n`;
out += `  langLabel: 'TypeScript',\n`;
out += `  tabIconCol: '${theme.tabIconCol}',\n`;
out += `  tab2IconCol: '${theme.tab2IconCol}',\n`;
out += `  accentCol: '${theme.accentCol}',\n`;
out += `  caretFlare: true,\n`;
out += `  termTabs: ['PROBLEMS', 'OUTPUT', 'TERMINAL', 'DEBUG CONSOLE'],\n`;
out += `  statusBarBg: '${theme.statusBarBg}',\n`;
out += `  statusBarDarkText: ${theme.statusBarDarkText},\n`;
out += `  statusBranchBg: 'rgba(0,0,0,0.18)',\n`;
out += `  statusBranch: '${esc(statusBranch)}',\n`;
out += `  moodShift: [${Number(Math.max(0, highlightAt - 5.42).toFixed(2))}, ${Number(highlightAt.toFixed(2))}],\n`;
out += `  flareWindow: [${Number(Math.max(0, highlightAt - 3.94).toFixed(2))}, ${Number((highlightAt - 2.56).toFixed(2))}, ${Number(highlightAt.toFixed(2))}, ${Number((highlightAt + 0.76).toFixed(2))}],\n`;
out += `  highlightWord: '${esc(highlightWord)}',\n`;
out += `  highlightAt: ${Number(highlightAt.toFixed(2))},\n`;
out += `  blurAmount: 1.45,\n`;
out += `  monitorFx: 1.0,\n`;
out += `  darkFx: 0.35,\n`;
out += `  darkDesat: 0.0,\n`;
out += `  camBold: 1.65,\n`;
out += `  scrollKeepRow: 14,\n`;
out += `  seed: ${seed},\n`;
out += `};\n\n`;
out += `const PALETTE = {\n`;
out += `  kw: '${theme.kw}',\n  fn: '${theme.fn}',\n  obj: '#f8fafc',\n  strGold: '${theme.strGold}',\n  strGreen: '${theme.strGreen}',\n  teal: '${theme.teal}',\n  orange: '${theme.orange}',\n  danger: '${theme.danger}',\n  white: '#f8fafc',\n  punct: '#94a3b8',\n  brGold: '${theme.brGold}',\n  brViolet: '${theme.brViolet}',\n  brCyan: '${theme.brCyan}',\n  comment: '${theme.comment}',\n  backing: '#94a3b8',\n  gutter: '#6b7280',\n  gutterAct: '#ffffff',\n`;
out += `};\n\n`;
out += `const EXPLORER_FILES = [\n`;
out += `  { name: 'src', indent: 1, icon: '▾', iconCol: '#9ca3af', col: '#cbd5e1' },\n`;
out += `  { name: '${esc(tsFile)}', indent: 2, icon: 'TS', iconCol: '${theme.tabIconCol}', col: '#f0f6fc', active: true, git: 'M' },\n`;
out += `  { name: '${esc(artistSlug)}.ts', indent: 2, icon: 'TS', iconCol: '${theme.tab2IconCol}', col: '#9ca3af' },\n`;
out += `  { name: '${esc(highlightWord)}.d.ts', indent: 2, icon: 'TS', iconCol: '${theme.teal}', col: '#9ca3af' },\n`;
out += `  { name: 'package.json', indent: 1, icon: '{}', iconCol: '#e5c07b', col: '#8b949e' },\n`;
out += `  { name: 'README.md', indent: 1, icon: 'M↓', iconCol: '#61afef', col: '#8b949e' },\n`;
out += `];\n\n`;
out += `const TERMINAL_LOGS = [\n`;
out += `  { t0: ${Number((sqT + 0.05).toFixed(2))}, t1: ${Number((sqT + 0.5).toFixed(2))}, prefix: 'warn  ', pCol: '${theme.fn}', text: 'ln ${squiggleLine ? squiggleLine.num : '06'}: ts(6133): ${esc(highlightWord)} belum terang', col: '#cbd5e1' },\n`;
out += `  { t0: ${Number((sqT + 0.6).toFixed(2))}, t1: ${Number((sqT + 1.05).toFixed(2))}, prefix: 'error ', pCol: '${theme.danger}', text: 'ln ${squiggleLine ? squiggleLine.num : '06'}: ${esc(highlightWord)} is undefined', col: '#fca5a5' },\n`;
out += `  { t0: ${Number(termT.toFixed(2))}, t1: ${Number((termT + 0.65).toFixed(2))}, prefix: '~/' + '${esc(slug)} → ', pCol: '${theme.teal}', text: 'bun run ${esc(tsFile)}', col: '#ffffff' },\n`;
out += `  { t0: ${Number((duration - 1.9).toFixed(2))}, t1: ${Number((duration - 1.5).toFixed(2))}, prefix: '✓ ', pCol: '${theme.strGreen}', text: '${esc(termDoneText)}', col: '${theme.strGreen}' },\n`;
out += `];\n\n`;
out += `const IMPACT_TIMES = [\n${impacts.map((i) => `  { t: ${i.t}, s: ${i.s} },`).join('\n')}\n];\n\n`;
out += `const ERROR_GLITCH_WINDOWS = [\n`;
out += `  { t0: ${Number(sqT.toFixed(2))}, t1: ${Number((sqT + 0.22).toFixed(2))}, strength: 0.85 },\n`;
out += `  { t0: ${Number((highlightAt - 0.05).toFixed(2))}, t1: ${Number((highlightAt + 0.17).toFixed(2))}, strength: 0.82 },\n`;
out += `  { t0: ${Number((diveT + 0.1).toFixed(2))}, t1: ${Number((diveT + 0.32).toFixed(2))}, strength: 0.95 },\n`;
out += `];\n\n`;
out += `const RACK_FOCUS_WINDOWS = [\n`;
out += `  { t0: 0.00, t1: 0.55, shift: 58, mode: 'intro' },\n`;
out += `  { t0: ${Number(Math.max(0, highlightAt - 5).toFixed(2))}, t1: ${Number((highlightAt - 4.2).toFixed(2))}, shift: 64, mode: 'mid' },\n`;
out += `  { t0: ${Number(sqT.toFixed(2))}, t1: ${Number((sqT + 0.8).toFixed(2))}, shift: 60, mode: 'mid' },\n`;
out += `  { t0: ${Number((duration - 1.3).toFixed(2))}, t1: ${duration}, shift: 62, mode: 'outro' },\n`;
out += `];\n\n`;
out += `function tok(text, color, t0, t1, opts = {}) {\n`;
out += `  const t = { text, color, t0, t1 };\n`;
out += `  if (opts.hero) t.hero = opts.hero;\n`;
out += `  if (opts.snapIn) t.snapIn = true;\n`;
out += `  if (opts.selectAt != null) {\n`;
out += `    t.selectAt = opts.selectAt;\n`;
out += `    t.selectUntil = opts.selectUntil;\n`;
out += `  }\n`;
out += `  if (opts.italic) t.italic = true;\n`;
out += `  return t;\n`;
out += `}\n\n`;
out += `const LINES = [\n`;
for (const l of lines) {
  if (l.blank) { out += `  { num: '${l.num}', blank: true, indent: 0, tokens: [] },\n`; continue; }
  out += `  {\n    num: '${l.num}', indent: ${l.indent}, cursorColor: '${l.cursorColor}',\n`;
  if (l.ghostText) out += `    ghostText: { colStart: ${l.ghostText.colStart}, text: ${js(l.ghostText.text)}, tGhostStart: ${l.ghostText.tGhostStart}, tAccept: ${l.ghostText.tAccept} },\n`;
  if (l.tooltip) out += `    tooltip: { colStart: ${l.tooltip.colStart}, text: ${js(l.tooltip.text)}, typeText: ${js(l.tooltip.typeText)}, t0: ${l.tooltip.t0}, t1: ${l.tooltip.t1} },\n`;
  if (l.squiggle) out += `    squiggle: { startChar: ${l.squiggle.startChar}, endChar: ${l.squiggle.endChar}, tStart: ${l.squiggle.tStart}, color: '#ff4d6d' },\n`;
  if (l.badge) out += `    badge: { text: ${js(l.badge.text)}, tStart: ${l.badge.tStart}, color: '#ff4d6d' },\n`;
  if (l.autocomplete) {
    out += `    autocomplete: {\n      anchorChar: ${l.autocomplete.anchorChar}, tOpen: ${l.autocomplete.tOpen}, tSelect: ${l.autocomplete.tSelect}, tAccept: ${l.autocomplete.tAccept},\n      items: [\n`;
    for (const it of l.autocomplete.items) out += `        { kind: ${js(it.kind)}, color: ${js(it.color)}, label: ${js(it.label)}, sig: ${js(it.sig)} },\n`;
    out += `      ],\n    },\n`;
  }
  if (l.liveReplace) {
    const lr = l.liveReplace;
    out += `    liveReplace: { colStart: ${lr.colStart}, oldText: ${js(lr.oldText)}, oldColor: 'orange', tOldStart: ${lr.tOldStart}, tOldEnd: ${lr.tOldEnd}, tSelectStart: ${lr.tSelectStart}, tReplaceAt: ${lr.tReplaceAt} },\n`;
  }
  out += `    tokens: [\n`;
  for (const t of l.toks) out += `      ${fmtTok(t)},\n`;
  out += `    ],\n  },\n`;
}
out += `];\n\n`;
out += `const CAMERA_SHOTS = [\n${shots.map((s) => `  { t: ${s.t}, dist: ${s.dist}, yaw: ${s.yaw}, pitch: ${s.pitch}, roll: ${s.roll}, fov: ${s.fov}, trackX: ${s.trackX}, panBiasX: ${s.panBiasX}, panBiasY: ${s.panBiasY}, curve: '${s.curve}' },`).join('\n')}\n];\n\n`;
out += `export { META, PALETTE, EXPLORER_FILES, TERMINAL_LOGS, IMPACT_TIMES, ERROR_GLITCH_WINDOWS, RACK_FOCUS_WINDOWS, LINES, CAMERA_SHOTS };\n`;

if (outPath) fs.writeFileSync(outPath, out, 'utf8');
else process.stdout.write(out);
console.error(`GENERATOR OK: ${lines.length} lines (${body.length} body), ${heroCount} hero tokens, seed ${seed}, corrections: ${corrections.length}`);
