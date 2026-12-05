// fetch_font.mjs — download Cascadia Code (OFL) sekali setelah clone.
// Alasan: file font biner tidak ikut push snapshot (hanya file UTF-8).
// Sumber utama: repo skill vscode-lyric-studio (font yang sama persis dengan
// yang dipakai Dursila/Sinarengan, 387.948 byte) — fallback: release resmi
// microsoft/cascadia-code v2407.24 (zip berisi ttf/CascadiaCode.ttf).
// Jalankan: node scripts/fetch_font.mjs  (atau otomatis dipanggil ugc.mjs bila font belum ada)
// Membutuhkan: curl + (unzip / PowerShell / python3) hanya untuk jalur fallback.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEST = path.join(ROOT, 'templates', 'CascadiaCode.ttf');
const DIRECT_URL = 'https://raw.githubusercontent.com/adityaputrabramasta/vscode-lyric-studio/main/templates/assets/CascadiaCode.ttf';
const ZIP_URL = 'https://github.com/microsoft/cascadia-code/releases/download/v2407.24/CascadiaCode-2407.24.zip';
const ZIP_ENTRY = 'ttf/CascadiaCode.ttf';

function main() {
  if (fs.existsSync(DEST) && fs.statSync(DEST).size > 100_000) {
    console.log('Font sudah ada: ' + DEST + ' (' + fs.statSync(DEST).size + ' byte)');
    return;
  }
  // Jalur utama: TTF langsung dari repo skill (byte-identik dengan Dursila/Sinarengan).
  try {
    console.log('Download ' + DIRECT_URL);
    execFileSync('curl', ['-fL', '-o', DEST, DIRECT_URL], { stdio: 'pipe' });
    if (fs.statSync(DEST).size > 100_000) {
      console.log('Font tersimpan: ' + DEST + ' (' + fs.statSync(DEST).size + ' byte, dari repo skill)');
      return;
    }
    fs.rmSync(DEST, { force: true });
  } catch {
    console.log('Download langsung gagal, coba release resmi Microsoft...');
  }
  // Fallback: release zip Microsoft (versi lebih baru, keluarga font sama).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cascadia-'));
  const zipPath = path.join(tmp, 'CascadiaCode.zip');
  try {
    console.log('Download ' + ZIP_URL);
    execFileSync('curl', ['-fL', '-o', zipPath, ZIP_URL], { stdio: 'inherit' });
    let ok = false;
    const tries = [];
    if (process.platform === 'win32') {
      tries.push(() => {
        const outDir = path.join(tmp, 'unzipped');
        execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${outDir}' -Force`], { stdio: 'pipe' });
        fs.copyFileSync(path.join(outDir, 'ttf', 'CascadiaCode.ttf'), DEST);
      });
    }
    tries.push(() => {
      const buf = execFileSync('unzip', ['-p', zipPath, ZIP_ENTRY], { maxBuffer: 8 * 1024 * 1024 });
      fs.writeFileSync(DEST, buf);
    });
    tries.push(() => {
      execFileSync('python3', ['-c', `import zipfile; zipfile.ZipFile(${JSON.stringify(zipPath)}).extract(${JSON.stringify(ZIP_ENTRY)}, ${JSON.stringify(tmp)})`], { stdio: 'pipe' });
      fs.copyFileSync(path.join(tmp, ZIP_ENTRY), DEST);
    });
    let lastErr;
    for (const fn of tries) {
      try { fn(); ok = true; break; } catch (e) { lastErr = e; }
    }
    if (!ok) throw lastErr || new Error('tidak ada extractor yang berhasil (butuh unzip / PowerShell / python3)');
    console.log('Font tersimpan: ' + DEST + ' (' + fs.statSync(DEST).size + ' byte, dari release Microsoft — versi lebih baru dari font skill)');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
