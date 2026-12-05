#!/usr/bin/env node
// Deterministic Choreography Quality Gate Linter v2.2 for VS Code Lyric Studio
// Blocks timing bugs, flat/robotic cameras, copy-pasted camera/impact arrays, karaoke l("...") spam,
// paraphrased/reordered lyrics, unrealistic dot-chain sentences (a.b.c.d), missing comma spacing,
// broken indentation, missing real TS control flow, 3-token compression, stretched short tokens,
// clipped IntelliSense popups, missing hero bloom, and fake micro-UI quotas.
// Usage:
//   node scripts/lint_choreography.mjs <path/to/choreography.js> [--lyrics <word_timings.json|lyrics.txt>]
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

const args = process.argv.slice(2);
const arg = args.find(a => !a.startsWith('--'));
const lyricsFlagIdx = args.indexOf('--lyrics');
const lyricsPath = lyricsFlagIdx >= 0 ? args[lyricsFlagIdx + 1] : null;

if (!arg) {
  console.error('Usage: node scripts/lint_choreography.mjs <path/to/choreography.js> [--lyrics <word_timings.json|lyrics.txt>]');
  process.exit(2);
}

const fullPath = path.resolve(arg);
const rawSource = fs.readFileSync(fullPath, 'utf8');
const mod = await import(pathToFileURL(fullPath).href);
const {
  META,
  LINES = [],
  CAMERA_SHOTS = [],
  IMPACT_TIMES = [],
  TERMINAL_LOGS = [],
  ERROR_GLITCH_WINDOWS = [],
} = mod;

const errors = [];
const warnings = [];

// 1. Duration & basic META checks
if (!META) errors.push('Missing META export.');
const dur = Number(META?.duration || 0);
if (dur > 45) warnings.push(`Duration is ${dur}s (> 45s). Default TikTok sweet spot is 30-40s.`);
if (!META?.caretFlare) warnings.push('META.caretFlare is not true (misses warm gold caret glow).');

// 2. Line timing, overlap, dead-gap, length, syntax richness, word granularity, hero bloom & micro-UI
let prevLine = null;
let ghostCount = 0, selectCount = 0, tooltipCount = 0, acCount = 0, lrCount = 0, badgeCount = 0;
let heroCount = 0, snapInCount = 0;

const SEMANTIC_COLORS = new Set(['kw', 'fn', 'obj', 'orange', 'danger', 'teal', 'strGold', 'strGreen', 'backing', 'comment']);
const nonBlankLines = [];
const bodySemanticColors = new Set();
const bodyCursorColors = new Set();
const bodyFirstTokens = new Map();
const bodyIndents = new Set();
const heroValues = new Set();
let stringOnlyBodyLines = 0;
let blankLineCount = 0;
let shortSelectCount = 0;
let compressedCodeLines = 0;
let totalCodeTokens = 0;
let codeBodyLineCount = 0;
let stretchedShortTokens = [];

const allHeroAndStartTimes = [];

for (let i = 0; i < LINES.length; i++) {
  const ln = LINES[i];
  if (ln.blank || !ln.tokens || ln.tokens.length === 0) {
    blankLineCount++;
    continue;
  }

  const tStart = Math.min(...ln.tokens.map(tk => tk.t0));
  const tEnd = Math.max(...ln.tokens.map(tk => tk.t1));
  const textLen = (ln.indent || 0) + ln.tokens.reduce((s, tk) => s + (tk.text || '').length, 0);
  const fullText = ln.tokens.map(tk => tk.text || '').join('').trim();
  const isStructuralBrace = /^[\}\)\];,\s]+(\/\/.*)?$/.test(fullText);
  const isCommentOnly = /^\/\//.test(fullText);
  const isHeaderLine = i === 0 && /function\s+/.test(fullText);
  const isBodyLyric = !isHeaderLine && !isStructuralBrace;

  nonBlankLines.push({ ln, tStart, tEnd, textLen, fullText, isBodyLyric, isCommentOnly });

  if (textLen > 42) {
    errors.push(`Line ${ln.num}: length ${textLen} > 42 chars (will collide with Minimap divider).`);
  }

  // Overlap check with previous non-blank line
  if (prevLine && prevLine.tEnd > tStart + 0.12) {
    errors.push(`OVERLAP: Line ${prevLine.num} ends at ${prevLine.tEnd.toFixed(2)}s AFTER Line ${ln.num} starts at ${tStart.toFixed(2)}s! Camera will jump away while Line ${prevLine.num} is still typing.`);
  }

  // Internal dead gap check (> 2.5s silence inside a single line without liveReplace)
  for (let j = 1; j < ln.tokens.length; j++) {
    const gap = ln.tokens[j].t0 - ln.tokens[j - 1].t1;
    if (gap > 2.5 && !ln.liveReplace) {
      errors.push(`DEAD GAP on Line ${ln.num}: ${gap.toFixed(2)}s pause between "${ln.tokens[j - 1].text}" (${ln.tokens[j - 1].t1}s) and "${ln.tokens[j].text}" (${ln.tokens[j].t0}s). Split into separate lines or tighten timing.`);
    }
  }

  // Syntax richness, token granularity, & anti-karaoke metrics on body lyric lines
  if (isBodyLyric) {
    allHeroAndStartTimes.push(tStart);
    if (ln.cursorColor) bodyCursorColors.add(ln.cursorColor.toLowerCase());
    bodyIndents.add(ln.indent || 0);

    if (!isCommentOnly) {
      codeBodyLineCount++;
      totalCodeTokens += ln.tokens.length;
      if (ln.tokens.length <= 3) compressedCodeLines++;
    }

    const firstTokText = (ln.tokens[0]?.text || '').trim();
    if (firstTokText) {
      bodyFirstTokens.set(firstTokText, (bodyFirstTokens.get(firstTokText) || 0) + 1);
    }

    let nonStringSemTokens = 0;
    for (const tk of ln.tokens) {
      const cleanTxt = (tk.text || '').trim();
      const durTok = tk.t1 - tk.t0;
      // Detect stretched 1-2 char tokens (e.g. "i" taking 0.90s while 3 words are sung)
      if (!isCommentOnly && /^[a-zA-Z]{1,2}$/.test(cleanTxt) && durTok > 0.70) {
        stretchedShortTokens.push(`Line ${ln.num} "${cleanTxt}" (${durTok.toFixed(2)}s)`);
      }

      if (SEMANTIC_COLORS.has(tk.color)) {
        bodySemanticColors.add(tk.color);
        if (tk.color !== 'strGold' && tk.color !== 'strGreen' && tk.color !== 'backing' && tk.color !== 'comment') {
          if ((tk.text || '').replace(/[^a-zA-Z0-9_]/g, '').length >= 2) {
            nonStringSemTokens++;
          }
        }
      }
    }
    if (nonStringSemTokens === 0 && !isCommentOnly) {
      stringOnlyBodyLines++;
    }
  }

  // Hero bloom & snapIn tracking
  for (const tk of ln.tokens) {
    if (tk.hero != null && tk.hero >= 1.15) {
      heroCount++;
      heroValues.add(Number(tk.hero).toFixed(2));
      allHeroAndStartTimes.push(tk.t0);
    }
    if (tk.snapIn) snapInCount++;
    if (tk.selectAt != null) {
      selectCount++;
      if (tk.selectUntil != null && (tk.selectUntil - tk.selectAt) < 0.55) {
        shortSelectCount++;
      }
    }
  }

  // Micro-UI craft validation
  if (ln.squiggle && ln.squiggle.tStart < tStart + 0.2) {
    warnings.push(`Line ${ln.num}: squiggle.tStart (${ln.squiggle.tStart}s) is very early.`);
  }
  if (ln.badge) {
    badgeCount++;
    if (ln.badge.tStart < tEnd - 1.5 && ln.tokens.length > 2) {
      errors.push(`EARLY BADGE on Line ${ln.num}: badge.tStart=${ln.badge.tStart}s fires while tokens are still untyped (line ends at ${tEnd.toFixed(2)}s).`);
    }
  }
  if (ln.ghostText) {
    ghostCount++;
    const gt = ln.ghostText;
    if (!gt.text || gt.text.trim().length < 4) {
      errors.push(`WEAK GHOST TEXT on Line ${ln.num}: ghostText.text="${gt.text || ''}" is too short (< 4 chars). Complete a meaningful phrase tail (e.g. '"fast learner");').`);
    }
    if ((gt.tAccept - gt.tGhostStart) < 0.25) {
      errors.push(`BLINKING GHOST TEXT on Line ${ln.num}: visible for only ${(gt.tAccept - gt.tGhostStart).toFixed(2)}s (< 0.25s). Hold >= 0.35s before [Tab] accept.`);
    }
  }
  if (ln.tooltip) {
    tooltipCount++;
    const tt = ln.tooltip;
    if ((tt.t1 - tt.t0) < 1.0) {
      errors.push(`BLINKING TOOLTIP on Line ${ln.num}: duration ${(tt.t1 - tt.t0).toFixed(2)}s (< 1.0s). Hold hover tooltips >= 1.2s so viewers can read them.`);
    }
  }
  if (ln.autocomplete) {
    acCount++;
    const ac = ln.autocomplete;
    if ((ac.anchorChar || 0) > 24) {
      errors.push(`CLIPPED AUTOCOMPLETE on Line ${ln.num}: anchorChar=${ac.anchorChar} (> 24) will clip off the right edge.`);
    }
    if (!Array.isArray(ac.items) || ac.items.length < 3) {
      errors.push(`SPARSE AUTOCOMPLETE on Line ${ln.num}: need >= 3 rich IntelliSense items ({ kind, color, label, sig }).`);
    }
    const hasAcPullback = CAMERA_SHOTS.some(
      s => s.t >= ac.tOpen - 0.8 && s.t <= ac.tAccept + 0.35 && s.dist >= 325 && s.panBiasY <= -18
    );
    if (!hasAcPullback) {
      errors.push(`CLIPPED AUTOCOMPLETE CAMERA on Line ${ln.num} (${ac.tOpen}s-${ac.tAccept}s): No camera shot pulls back to dist 340-390 & panBiasY -28..-40 during IntelliSense! Close macro shots (dist < 280) chop the dropdown off-screen.`);
    }
  }
  if (ln.liveReplace) {
    lrCount++;
    const lr = ln.liveReplace;
    if (!lr.oldText || lr.oldText.trim().length < 3) {
      errors.push(`WEAK LIVE REPLACE on Line ${ln.num}: oldText="${lr.oldText || ''}" (< 3 chars). Use a real contrasting word/string (e.g. '"fine"' -> '"alive"', '"nothing"' -> '"you"').`);
    }
    allHeroAndStartTimes.push(lr.tReplaceAt);
  }

  prevLine = { num: ln.num, tStart, tEnd };
}

// 3. Anti-Karaoke, Token Granularity & Verbatim Lyric Fidelity Gates
const bodyLines = nonBlankLines.filter(x => x.isBodyLyric);
const avgTokensPerCodeLine = codeBodyLineCount > 0 ? totalCodeTokens / codeBodyLineCount : 0;

if (bodyLines.length >= 4) {
  if (bodySemanticColors.size < 5) {
    errors.push(`MONOTONE SYNTAX: Only ${bodySemanticColors.size} semantic syntax colors used across lyric lines ([${[...bodySemanticColors].join(', ')}]). Need >= 5 vivid classes (kw, fn, obj, orange, danger, teal, strGold, strGreen) — write expressive TypeScript code, NOT repetitive string wrappers!`);
  }

  for (const [tokText, count] of bodyFirstTokens.entries()) {
    const ratio = count / bodyLines.length;
    if (ratio >= 0.55 && count >= 4) {
      errors.push(`REPETITIVE WRAPPER SPAM: ${count}/${bodyLines.length} lines (${Math.round(ratio * 100)}%) start with identical token "${tokText}". Hand-author varied TypeScript statements instead of wrapping lyrics in ${tokText}...)!`);
    }
  }

  if (stringOnlyBodyLines / bodyLines.length >= 0.55) {
    errors.push(`KARAOKE STRING SPAM: ${stringOnlyBodyLines}/${bodyLines.length} lyric lines have no real identifiers/keywords (only strings + 1-letter wrapper). Turn actual sung words left-to-right into TS keywords, objects, and methods (e.g. i.dont.wanna("tiptoe"), maybe.i.blame(my.mother)).`);
  }

  if (codeBodyLineCount >= 5 && (avgTokensPerCodeLine < 4.2 || compressedCodeLines / codeBodyLineCount >= 0.55)) {
    errors.push(`COARSE WORD SYNC (3-token compression): avg ${avgTokensPerCodeLine.toFixed(1)} tokens/line (${compressedCodeLines}/${codeBodyLineCount} lines have <= 3 tokens). Split each sung word/syllable group into its own token (5-8 tokens/line) synced strictly left-to-right to Whisper word timestamps!`);
  }

  if (stretchedShortTokens.length >= 2) {
    errors.push(`STRETCHED SHORT TOKENS (sloppy sync): ${stretchedShortTokens.join(', ')} stretch 1-2 char words > 0.70s! Map each sung word to its own tight Whisper [t0, t1] instead of swallowing multiple sung words inside a single short token.`);
  }

  if (bodyCursorColors.size < 3) {
    warnings.push(`Low cursorColor variety (${bodyCursorColors.size} unique colors). Alternate cursorColor across acts/lines (#fbbf24, #2dd4bf, #fb7185, #34d399, #ff4d6d) for vibrant OLED glow.`);
  }
}

if (/\bphrases\.map\s*\(/.test(rawSource) || /tok\(\s*['"]l\(['"]/.test(rawSource)) {
  errors.push('AUTO-GENERATED KARAOKE LOOP DETECTED: Never build LINES with a generic phrases.map(l("...")) loop. Hand-craft each line verbatim left-to-right with real TypeScript syntax, hero bloom, and word-synced timestamps.');
}

// 3b. Realistic Idiomatic Code Grammar Gate (v2.2)
const stripStringsAndComments = (code) =>
  code.replace(/\/\/.*$/, '').replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''");

const dotChainOffenders = [];
const commaSpaceOffenders = [];
const brokenIndentOffenders = [];
let realTsConstructLines = 0;
let openBraces = 0, closeBraces = 0;

for (let idx = 0; idx < nonBlankLines.length; idx++) {
  const item = nonBlankLines[idx];
  const stripped = stripStringsAndComments(item.fullText);
  openBraces += (stripped.match(/\{/g) || []).length;
  closeBraces += (stripped.match(/\}/g) || []).length;

  if (item.isBodyLyric && !item.isCommentOnly) {
    // Max 2 dots per identifier chain (block sentence-dot-chains like but.i.dont.wanna.feed)
    const chains = stripped.match(/[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*){3,}/g);
    if (chains) {
      dotChainOffenders.push(`Line ${item.ln.num} (${chains[0]})`);
    }
    // Prettier-clean space after comma outside strings/comments
    if (/,[a-zA-Z0-9_"'\(\[\{]/.test(stripped)) {
      commaSpaceOffenders.push(`Line ${item.ln.num}`);
    }
    // Real TypeScript control flow / declarations / operators (exclude dotted method names like .let())
    if (/(?<!\.)\b(const|let|var|if|else|while|for|await|return|try|catch|throw|new|export)\b|=>|&&|\|\|/.test(stripped)) {
      realTsConstructLines++;
    }
  }

  // Indentation discipline: indent may only increase after '{', '(', '[', '=>', '&&', '||', '?', ':' OR on chained '.method'
  if (idx > 0) {
    const prev = nonBlankLines[idx - 1];
    const prevInd = prev.ln.indent || 0;
    const curInd = item.ln.indent || 0;
    const prevStripped = stripStringsAndComments(prev.fullText).trim();
    const allowsIndentIn = /[\{\(\[\?:]$|(=>|&&|\|\|)$/.test(prevStripped) || item.fullText.startsWith('.');
    if (curInd > prevInd && (!allowsIndentIn || (curInd - prevInd) > 2)) {
      brokenIndentOffenders.push(`Line ${item.ln.num} (indent ${prevInd}->${curInd} after "${prevStripped.slice(-12)}")`);
    }
  }
}

if (dotChainOffenders.length >= 2) {
  errors.push(`UNREALISTIC DOT-CHAIN SENTENCES: ${dotChainOffenders.join(', ')} chain >= 3 dots like English words. Limit to 1-2 dots using camelCase verbs (dontWanna, cantBe, waitFor, idLike) + real TS keywords (if, else, while, await, return, const)!`);
}
if (commaSpaceOffenders.length >= 1) {
  errors.push(`MISSING SPACE AFTER COMMA: ${commaSpaceOffenders.join(', ')}. Keep Prettier-clean spacing (e.g. (papers, pens), NOT (papers,pens)).`);
}
if (brokenIndentOffenders.length >= 2) {
  errors.push(`BROKEN INDENTATION: ${brokenIndentOffenders.join(', ')}. Only indent +2 inside '{' or '(' blocks or on leading '.chainedMethod()' continuations!`);
}
if (codeBodyLineCount >= 6 && realTsConstructLines < 2) {
  errors.push(`NO REAL TS CONTROL FLOW: Only ${realTsConstructLines} body line(s) use real TS constructs (const/let/if/else/while/await/return/&&/=>). Structure lyrics inside authentic TS blocks (need >= 2) so it reads like real production code!`);
}
if (Math.abs(openBraces - closeBraces) > 1) {
  errors.push(`UNBALANCED BRACES: ${openBraces} '{' vs ${closeBraces} '}'. Balance code blocks cleanly.`);
} else if (openBraces !== closeBraces) {
  warnings.push(`Brace balance check: ${openBraces} '{' vs ${closeBraces} '}'.`);
}

// Optional --lyrics ground-truth verbatim fidelity check (checks that code words match actual sung lyrics!)
if (lyricsPath && fs.existsSync(lyricsPath) && bodyLines.length >= 4) {
  const rawLyr = fs.readFileSync(lyricsPath, 'utf8');
  let lyrWords = new Set();
  try {
    const parsed = JSON.parse(rawLyr);
    if (Array.isArray(parsed.words)) {
      parsed.words.forEach(w => {
        (w.word || '').toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean).forEach(x => lyrWords.add(x.replace(/'/g, '')));
      });
    }
  } catch {
    rawLyr.toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean).forEach(x => lyrWords.add(x.replace(/'/g, '')));
  }
  const TS_GLUE = new Set(['const', 'let', 'var', 'if', 'else', 'while', 'for', 'return', 'await', 'async', 'function', 'new', 'try', 'catch', 'echo', 'ask', 'true', 'false', 'null', 'void']);
  let checkedWords = 0, matchedWords = 0;
  const unsungMethods = [];
  for (const bl of bodyLines) {
    if (bl.isCommentOnly) continue;
    const words = bl.fullText.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !TS_GLUE.has(w));
    for (const w of words) {
      checkedWords++;
      if (lyrWords.has(w)) matchedWords++;
    }
    // Catch invented unsung method calls like .decline(), .refuse(), .resolve()
    const methodMatches = bl.fullText.matchAll(/\.([a-zA-Z][a-zA-Z0-9_]{3,})\s*\(/g);
    for (const m of methodMatches) {
      const mParts = m[1].replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/\s+/).filter(p => p.length >= 3);
      if (mParts.length && mParts.every(p => !lyrWords.has(p) && !TS_GLUE.has(p))) {
        unsungMethods.push(`Line ${bl.ln.num} ".${m[1]}()"`);
      }
    }
  }
  if (unsungMethods.length >= 2) {
    errors.push(`INVENTED UNSUNG METHODS: ${unsungMethods.join(', ')} do not appear in the official lyrics! Use the EXACT sung verbs/words left-to-right (e.g. i.dont.wanna("tiptoe"), not i.decline("tiptoe")).`);
  }
  if (checkedWords >= 10) {
    const matchPct = matchedWords / checkedWords;
    if (matchPct < 0.65) {
      errors.push(`PARAPHRASED LYRICS DETECTED: Only ${matchedWords}/${checkedWords} (${Math.round(matchPct * 100)}%) code words appear in the official lyrics (need >= 65%). Never invent unsung verbs like .decline()/.refuse()/.resolve() — keep the EXACT sung words left-to-right!`);
    }
  }
}

// 4. Hero bloom & Micro-UI quota checks
if (heroCount < 4) {
  errors.push(`FLAT OLED LUMINANCE: Only ${heroCount} tokens have hero >= 1.15 (need >= 4 hero tokens with 1.15-1.55 on emotional climax words so WebGL bloom pops!).`);
} else if (heroCount >= 6 && heroValues.size === 1) {
  warnings.push(`All ${heroCount} hero tokens share identical intensity (${[...heroValues][0]}). Vary hero from 1.15-1.25 on verses to 1.40-1.55 on chorus climax for real dynamic bloom.`);
}
if (snapInCount < 2) {
  errors.push(`MISSING SNAP-IN: Only ${snapInCount} tokens use snapIn: true (need >= 2 paired with ghostText / autocomplete / liveReplace accepts).`);
}
if (ghostCount < 2) errors.push(`Micro-UI quota: ghostText=${ghostCount} (need >= 2 Copilot [Tab] completions).`);
if (selectCount < 4) errors.push(`Micro-UI quota: selectAt=${selectCount} (need >= 4 per-token cyan selection boxes).`);
if (shortSelectCount > 0 && shortSelectCount >= Math.ceil(selectCount * 0.5)) {
  errors.push(`BLINKING SELECTIONS: ${shortSelectCount}/${selectCount} selectAt highlights last < 0.55s. Let cyan highlights linger 0.8-1.6s so they read cleanly on screen.`);
}
if (tooltipCount < 2) errors.push(`Micro-UI quota: tooltip=${tooltipCount} (need >= 2 floating hover/signature tooltips).`);
if (acCount < 1) errors.push(`Micro-UI quota: autocomplete=${acCount} (need >= 1 IntelliSense dropdown).`);
if (lrCount < 1) errors.push(`Micro-UI quota: liveReplace=${lrCount} (need >= 1 live selection+replace).`);
if (badgeCount < 1) errors.push(`Micro-UI quota: badge=${badgeCount} (need >= 1 Error Lens inline pill).`);

// 5. Camera macro, pacing, wandering panBiasY, anti-robotic, Terminal Dive, and SONG-SYNC checks
const acWindows = LINES.filter(l => l.autocomplete).map(l => [l.autocomplete.tOpen - 0.8, l.autocomplete.tAccept + 0.5]);
const inAcWindow = (t) => acWindows.some(([a, b]) => t >= a && t <= b);

const lyricMacroShots = [];
let hasTerminalDive = false;

for (let i = 0; i < CAMERA_SHOTS.length; i++) {
  const s = CAMERA_SHOTS[i];
  const isIntroOutro = s.t <= 0.2 || s.t >= dur - 2.2;
  const isWideFlyover = s.dist >= 500;
  const isTermDive = s.panBiasY <= -160;

  if (isTermDive && s.t >= dur - 6.0) hasTerminalDive = true;

  if (!isIntroOutro && !isWideFlyover && !isTermDive && !inAcWindow(s.t)) {
    lyricMacroShots.push(s);
    if (s.dist > 280) {
      errors.push(`FLAT CAMERA at t=${s.t}s: dist=${s.dist} (> 280). Lyric close-ups MUST stay tight macro (dist 212-265).`);
    }
    if (s.panBiasY < -18) {
      errors.push(`WANDERING CAMERA at t=${s.t}s: panBiasY=${s.panBiasY} (< -18) on a lyric shot drifts into empty space below code! Keep panBiasY between -12 and +12 (use -215 ONLY for Terminal Dive).`);
    }
  }

  if (i > 0) {
    const gap = s.t - CAMERA_SHOTS[i - 1].t;
    if (gap > 3.0 && s.t < dur - 2.0) {
      errors.push(`SLOW CAMERA PACING: ${gap.toFixed(2)}s gap between t=${CAMERA_SHOTS[i - 1].t}s and t=${s.t}s (max ~2.5s).`);
    }
    if (gap < 0.28) {
      errors.push(`JERKY CAMERA: ${gap.toFixed(2)}s gap between t=${CAMERA_SHOTS[i - 1].t}s and t=${s.t}s (min 0.30s).`);
    }
  }
}

if (!hasTerminalDive) {
  errors.push(`MISSING TERMINAL DIVE: No camera shot in final 6s dives into Terminal panel (need panBiasY <= -180, dist 240-270 while TERMINAL_LOGS runs 'bun run').`);
}

// Anti-robotic camera gate: reject mechanically looped CAMERA_SHOTS (constant |yaw|, pitch, panBiasX)
if (lyricMacroShots.length >= 8) {
  const absYaws = new Set(lyricMacroShots.map(s => Math.abs(s.yaw || 0).toFixed(2)));
  const pitches = new Set(lyricMacroShots.map(s => Number(s.pitch || 0).toFixed(2)));
  const panXs = new Set(lyricMacroShots.map(s => Number(s.panBiasX || 0).toFixed(0)));
  if (absYaws.size <= 2 || pitches.size <= 1 || panXs.size <= 1) {
    errors.push(`ROBOTIC CAMERA LOOP: Across ${lyricMacroShots.length} lyric shots, unique |yaw|=${absYaws.size}, pitch=${pitches.size}, panBiasX=${panXs.size}. Hand-direct organic angles per phrase (vary |yaw| 0.18-0.46, pitch -0.09..+0.05, panBiasX 10-26) instead of alternating identical numbers!`);
  }
}

// Dynamic impact strength gate: reject flat constant IMPACT_TIMES
if (IMPACT_TIMES.length >= 5) {
  const uniqueS = new Set(IMPACT_TIMES.map(imp => Number(imp.s || 0).toFixed(2)));
  if (uniqueS.size <= 2) {
    errors.push(`FLAT IMPACT DYNAMICS: Only ${uniqueS.size} unique impact strength value(s) across ${IMPACT_TIMES.length} hits ([${[...uniqueS].join(', ')}]). Scale s dynamically from ~0.95-1.20 on verse entries up to 1.40-1.55 on chorus climax!`);
  }
}

// Song-sync gate: detect copy-pasted CAMERA_SHOTS & IMPACT_TIMES that don't match this song's lyrics!
if (bodyLines.length >= 4 && CAMERA_SHOTS.length >= 6) {
  let syncedLines = 0;
  for (const bl of bodyLines) {
    const lineHitTimes = [bl.tStart, ...bl.ln.tokens.filter(t => t.hero >= 1.15).map(t => t.t0)];
    if (CAMERA_SHOTS.some(s => lineHitTimes.some(ht => Math.abs(s.t - ht) <= 0.35))) {
      syncedLines++;
    }
  }
  const syncRatio = syncedLines / bodyLines.length;
  if (syncRatio < 0.5) {
    errors.push(`UNSYNCED CAMERA_SHOTS (possible copy-paste): Only ${syncedLines}/${bodyLines.length} lyric lines (${Math.round(syncRatio * 100)}%) have a camera move within ±0.35s of line start or hero word (need >= 50%). Retime CAMERA_SHOTS to THIS song's exact lyric timestamps!`);
  }
}

if (IMPACT_TIMES.length >= 4 && allHeroAndStartTimes.length >= 4) {
  const termTimes = TERMINAL_LOGS.map(l => l.t0).concat(ERROR_GLITCH_WINDOWS.map(w => w.t0));
  const validTargets = [...allHeroAndStartTimes, ...termTimes];
  const syncedImpacts = IMPACT_TIMES.filter(imp => validTargets.some(vt => Math.abs(imp.t - vt) <= 0.40)).length;
  const impRatio = syncedImpacts / IMPACT_TIMES.length;
  if (impRatio < 0.45) {
    errors.push(`UNSYNCED IMPACT_TIMES (possible copy-paste): Only ${syncedImpacts}/${IMPACT_TIMES.length} impacts (${Math.round(impRatio * 100)}%) align within ±0.40s of lyric starts, hero words, or terminal events (need >= 45%). Retime IMPACT_TIMES to THIS song!`);
  }
}

if (bodyLines.length >= 8 && blankLineCount === 0 && bodyIndents.size <= 1) {
  warnings.push('Visual rhythm tip: Add 1-2 blank stanza lines ({ blank: true, tokens: [] }) or nested indent (2 -> 4 spaces) so the file reads like real structured TypeScript.');
}

console.log('=== CHOREOGRAPHY LINT REPORT (v2.2) ===');
console.log(JSON.stringify({
  file: path.basename(fullPath),
  duration: dur,
  lines: LINES.length,
  avgTokensPerLine: Number(avgTokensPerCodeLine.toFixed(2)),
  cameraShots: CAMERA_SHOTS.length,
  syntaxColors: [...bodySemanticColors],
  heroTokens: heroCount,
  snapInTokens: snapInCount,
  microUI: { ghostText: ghostCount, selectAt: selectCount, tooltip: tooltipCount, autocomplete: acCount, liveReplace: lrCount, badge: badgeCount },
  hasTerminalDive,
  errorCount: errors.length,
  warningCount: warnings.length,
}, null, 2));

if (warnings.length) {
  console.log('\nWARNINGS:');
  warnings.forEach(w => console.log('  ⚠ ' + w));
}
if (errors.length) {
  console.log('\nERRORS (FIX BEFORE PREVIEW/RENDER):');
  errors.forEach(e => console.log('  ❌ ' + e));
  process.exit(1);
}
console.log('\n✅ ALL QUALITY GATES PASSED!');
