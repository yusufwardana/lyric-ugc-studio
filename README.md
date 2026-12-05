# lyric-ugc-studio

**UGC lyric-video generator.** User akhir ketik lagu apa saja — aplikasi otomatis menjalankan pipeline [vscode-lyric-studio](https://github.com/adityaputrabramasta/vscode-lyric-studio) sampai jadi video lirik VS Code 3D Curved OLED 1080×1920 @120fps + TikTok HD 60fps, lengkap dengan kartu outro COSMICLABS 2 detik di akhir.

```
Ketik lagu → audio YouTube (yt-dlp) → lirik synced LRCLIB → jendela klimaks
otomatis → Whisper word-level → generate choreography.js → lint Quality Gate
v2.2 (0 error) → contact sheet 12 frame → render → outro COSMICLABS → TikTok HD
```

## Hasil = sama persis seperti paket ZIP Dursila/Sinarengan

Parity ini disengaja dan diverifikasi (5 Des 2026, md5):

| File | md5 |
|---|---|
| `templates/engine.js` | `13a83456a2077b8470c3412cc8eed404` |
| `templates/index.html` | `1f78041feb026c9be069b392b96cafd2` |
| `templates/server.mjs` | `089f7a799483da11a8848faaf73ee070` |
| `vendor/render_120fps.mjs` | `f9587779df5ae485e8d0f13732cdfbe9` |
| `vendor/render_120fps_jpeg.mjs` | `6898eca8057b7d760c0d67481672d0ee` (varian Sinarengan, patch `--use-angle=d3d11` untuk GPU Windows) |
| `vendor/tiktok_prep.mjs` | `0453dfca5cff0151a5174cc3c9f51468` |

File-file di atas adalah **copy persis** dari skill — tidak ditulis ulang, tidak diganti. Yang di-generate otomatis hanya `choreography.js` (tetap harus lolos lint 0 error yang sama), dan outro ditempel **setelah** render via FFmpeg concat, jadi engine & choreography tidak disentuh.

Spesifikasi output:

- **Master:** 1080×1920 @120/1 fps, H.264 High L5.1, Rec.709, audio AAC, durasi = klip + 2,0 dtk outro
- **TikTok:** 1080×1920 @60/1 CFR, H.264 High L4.2, Rec.709, fastStart, < 72 MB, durasi = klip + 2,0 dtk outro
- **Outro:** layar hitam OLED #000000, "COSMICLABS" besar + "cosmiclabs.web.id" kecil, font Cascadia Code, putih/abu terang — menempel di kedua output
- **Tampilan:** OLED #000000, TypeScript idiomatik verbatim, hero bloom, micro-UI (ghost text, autocomplete, live replace, tooltip, badge), Terminal Dive

## Install

Butuh: **Node.js 20+**, **FFmpeg** (dengan drawtext/libfreetype), **yt-dlp**, **faster-whisper** (Python).

```bash
git clone https://github.com/yusufwardana/lyric-ugc-studio.git
cd lyric-ugc-studio
npm install                 # playwright
npx playwright install chromium
node scripts/fetch_font.mjs # download font Cascadia Code (sekali saja; ugc.mjs juga otomatis download bila belum ada)
pip install yt-dlp faster-whisper "av==18.1.1"   # pin av WAJIB: faster-whisper 1.2.1 tidak jalan dengan PyAV 19 (decode_audio gagal); atau: pip install --break-system-packages ...
```

## Pakai — CLI

```bash
# Smoke test (default): 60 frame @1080p dengan audio + outro + TikTok — verifikasi cepat
node ugc.mjs --song "Denny Caknan - Sinarengan" --start 119.1 --duration 39.5 --res 1080

# Render penuh (seluruh klip). Di VM tanpa GPU ini lambat (~6,5 dtk/frame di 1080p);
# pakai --res 540 di VM, atau render 1080p di PC bergpu (render pakai D3D11 di Windows).
node ugc.mjs --song "Denny Caknan - Sinarengan" --full --res 1080

# Jendela otomatis (cari chorus berulang + energi vokal tertinggi)
node ugc.mjs --song "Iwan Fals - Tikus-Tikus Kantor"

# Dari URL YouTube tertentu / file audio lokal
node ugc.mjs --song "Denny Caknan - Sinarengan" --url "https://www.youtube.com/watch?v=..."
node ugc.mjs --song "Denny Caknan - Sinarengan" --audio ./lagu.wav

# Nama file .ts di tab VS Code — BISA DIEDIT DI LUAR DEFAULT.
# Default = slug judul lagu (sinarengan.ts). --ts menerima "Nama Bebas" atau
# "nama-bebas.ts" (huruf besar-kecil dipertahankan, .ts ditambahkan otomatis).
node ugc.mjs --song "Denny Caknan - Sinarengan" --ts "NegoroAngin.ts"

# Wizard via CLI: edit lirik SEBELUM generate (langkah 1-3 saja, lalu berhenti)
node ugc.mjs --song "Iwan Fals - Tikus-Tikus Kantor" --prepare-only
# -> output/tikus-tikus-kantor/prepare.json + lyrics_edit.txt
# Edit lyrics_edit.txt (format per baris "[ 22.18s]  teks"), lalu:
node ugc.mjs --song "Iwan Fals - Tikus-Tikus Kantor" \
  --reuse output/tikus-tikus-kantor/project \
  --lyrics-file output/tikus-tikus-kantor/lyrics_edit.txt --ts "NamaCustom.ts"
# --lyrics-file MENANG atas lirik reuse/LRCLIB dan dipakai juga sebagai prompt
# Whisper; REPORT mencatat lirik source 'edited'. Format lyrics_edit.txt:
#   [ 15.49s]  Kisah usang tikus-tikus kantor
#   [ 18.20s]  Baris berikutnya
# Baris tanpa "[detik]" diberi waktu = baris sebelumnya + 2,0 dtk (baris
# pertama tanpa waktu = awal jendela). Baris kosong diabaikan.
```

Hasil di `output/<slug>/`: `project/` (choreography, engine, assets, preview/contact_sheet.jpg, preview/outro_frame.png), master `*_vscode_120fps_fhd*.mp4`, TikTok `*_vscode_TIKTOK_HD_60FPS*.mp4`, `REPORT.md`, `report.json`, `status.json`, plus `prepare.json` + `lyrics_edit.txt` bila lewat wizard/prepare.

## Pakai — Web UI (Wizard 3 langkah)

```bash
npm start   # http://127.0.0.1:3000
```

1. **Langkah 1 — Lagu:** isi judul lagu (+ URL YouTube, nama file .ts, jendela, resolusi — semua opsional kecuali judul) → "Ambil Audio & Lirik". Aplikasi download audio, ambil lirik LRCLIB, dan pilih jendela klimaks; progress langkah 1–3 terlihat.
2. **Langkah 2 — Lirik:** jendela terdeteksi + nama file .ts + lirik tampil dan **bisa diedit** (teks lagunya; biarkan angka `[detik]` apa adanya supaya timing tetap pas) → "Lanjut Generate". Audio dipakai ulang dari langkah 1 (tanpa download ulang), lirik hasil edit jadi ground truth + prompt Whisper.
3. **Langkah 3 — Hasil:** contact sheet + frame outro + link download master/TikTok/REPORT.

Endpoint-nya (bila mau dipakai langsung): `POST /api/prepare` {song, url?, ts?, start?, duration?, res?} → `GET /api/jobs/:slug/prepare` → `POST /api/generate` {slug, lyrics, ts?, start?, duration?, res?, full?}. Endpoint lama `POST /api/generate` {song, ...} (generate langsung tanpa edit lirik) tetap jalan. Batalkan job kapan saja: `POST /api/jobs/:slug/cancel`.

## Bila job macet / gagal

Setiap langkah menampilkan **waktu berjalan** ("sudah X mnt") dan dihitung dari `stepStartedAt` di `status.json`; selama langkah panjang (Whisper, render) status diperbarui tiap ~15 dtk (heartbeat) dan detail progress-nya ikut berubah (mis. "Mengunduh model 45%").

- **Banner kuning "langkah ini sudah berjalan X mnt"** — muncul bila langkah aktif melebihi ambang: Whisper 5 mnt, langkah lain 3 mnt. **Ini belum tentu macet.** Waktu normal: Whisper pertama kali 5–15 mnt (unduh model ~500 MB–1 GB sekali saja, lalu transkrip CPU; pemakaian berikutnya jauh lebih cepat karena model ter-cache), render smoke 540p ~2 mnt, render penuh 1080p di PC bergpu jauh lebih cepat (di VM tanpa GPU jangan render penuh 1080p). Bila lebih dari 15 mnt, cek log atau batalkan.
- **Banner merah "proses job berhenti" (stalled)** — job belum selesai tapi prosesnya tidak terpantau server (server restart / proses mati / dibunuh / PC sleep). Job ini **tidak akan lanjut** — batalkan (tombol "Batalkan job") atau mulai ulang dari langkah 1 (form terisi lagu terakhir).
- **Kartu gagal (merah)** — muncul inline di wizard (bukan popup): "Gagal di langkah N — pesan singkat", error lengkap di dalam `<details>`, link "Lihat log", tombol "Coba lagi" (mengirim ulang request yang sama dengan input form saat ini). Bila lint yang gagal, pesannya menampilkan nama gate yang gagal (dari `lintOut`, mis. "Lint Quality Gate v2.2 TIDAK lolos setelah 3 seed") — dan bila ada peringatan kata-jarang sebelumnya, peringatan itu ikut tampil di atas kartu gagal sebagai konteks.
- **Peringatan "Whisper hanya menemukan N kata untuk D dtk" (kuning)** — kepadatan kata < 1 kata/detik. Kemungkinan jendela banyak instrumental, lirik edit tidak cocok dengan yang dinyanyikan di jendela itu, atau model small kurang menangkap. Ini peringatan, bukan kegagalan: job tetap lanjut dan lint yang memutuskan. Bila lalu lint gagal 3x semua seed, hampir pasti karena kata terlalu sedikit untuk kuota micro-UI generator — periksa jendela & lirik, lalu generate ulang (bukan ulangi seed yang sama).
- **Timeout vs OOM di Whisper** — pesannya dibedakan tegas: timeout 10 menit ditulis "timeout 10 menit (bukan OOM)", exit-error ditulis "gagal (exit N, bukan OOM)" kecuali stderr memang menunjukkan kehabisan memori ("OOM — kehabisan memori"). Timeout 600 dtk per model tidak diubah; bila medium timeout, job gagal langsung (tidak jatuh ke small) karena small dengan kata sedikit biasanya tetap gagal di lint.
- **Cara batalkan** — tombol "Batalkan job" di banner, atau `POST /api/jobs/:slug/cancel` (balas 404 bila job tidak ada, 409 bila job sudah selesai). Status job jadi `done: true, error: 'Dibatalkan user'`; proses Whisper/render ikut dimatikan.
- **Cara lihat log** — link "Lihat log" di banner, atau buka `output/<slug>/ugc.log` (dan `output/<slug>/status.json` untuk status mentah: `step`, `stepStartedAt`, `updatedAt`, `done`, `error`).
- **Crash `UnicodeEncodeError` di transcribe** — sudah diperbaiki di commit `08d846e2` (stdout Python dipaksa UTF-8 + `PYTHONIOENCODING=utf-8`/`PYTHONUTF8=1`). Bila masih menemukannya, checkout-nya lama: `git pull` lalu jalankan ulang.

## Cara kerja (ringkas)

1. **Audio** — `yt-dlp` download audio YouTube (bukan Spotify — DRM).
2. **Lirik** — `vendor/fetch_lyrics.mjs` (LRCLIB, gratis, tanpa key). Kalau tidak ada lirik synced, fallback ke transkrip Whisper (dan REPORT menandainya jelas).
3. **Jendela** — bila `--start` tidak diisi: skor tiap baris lirik dari energi vokal + pengulangan chorus; jendela 32–45 dtk yang berakhir tepat di akhir baris lirik.
4. **Beats** — `vendor/extract_audio_beats.mjs` (BPM, beatPhase, envelope 120 Hz, fade in 0,15 dtk / out 0,45 dtk).
5. **Whisper** — `vendor/transcribe_lyrics.py` (faster-whisper medium, fallback small) dengan `--prompt` lirik resmi; waktu kata Whisper dipakai sebagai waktu token (bukan waktu LRCLIB mentah — audio YouTube bisa meleset, mis. Sinarengan +6,5 dtk).
6. **Choreography** — `scripts/generate_choreography.mjs`: generator deterministik lagu-agnostik (alignment dua-pass dengan estimasi drift, bentuk TS idiomatik, micro-UI quotas, kamera organik, Terminal Dive). Bila lint gagal, coba seed lain (maks. 3x) — lint tidak pernah di-bypass.
7. **QA** — `scripts/qa_capture.mjs`: 12 frame dari choreography lagu itu sendiri → contact sheet 6×2; gagal bila ada console/page error.
8. **Render** — `vendor/render_120fps_jpeg.mjs` (varian JPEG; di Windows pakai `--use-angle=d3d11` untuk GPU).
9. **Outro** — `scripts/make_outro.mjs`: klip hitam 2 dtk (drawtext, Cascadia Code) di-concat ke master, lalu `tiktok_prep.mjs` → TikTok HD 60fps (outro ikut di dalamnya).
10. **Verifikasi** — ffprobe kedua file + frame outro → `REPORT.md`.

## Outro (dipakai ulang di luar aplikasi)

```bash
# Klip outro saja (120fps, 1080x1920)
node scripts/make_outro.mjs --out outro.mp4 --fps 120 --font assets/CascadiaCode.ttf

# Tempel outro ke video yang sudah jadi (master / tiktok)
node scripts/make_outro.mjs --input master.mp4 --output master_final.mp4 --profile master --font assets/CascadiaCode.ttf
node scripts/make_outro.mjs --input tiktok.mp4 --output tiktok_final.mp4 --profile tiktok --font assets/CascadiaCode.ttf

# Ambil 1 frame untuk verifikasi visual
node scripts/make_outro.mjs --frame master_final.mp4 --at 40.5 --out outro_frame.png
```

Dipakai juga untuk retrofit paket PC Dursila/Sinarengan yang sudah ada: jalankan `--input` pada master dan TikTok hasil `RUN-RENDER.bat` mereka (font ada di `assets/CascadiaCode.ttf` di tiap paket).

## Contoh

`examples/sinarengan/` — choreography + contact sheet + REPORT dari lagu "Sinarengan — Denny Caknan" (jendela 119,10–158,60 dtk, lint 0 error). Tanpa file audio/video besar.

## Batasan yang diketahui

- Render penuh 1080p di mesin tanpa GPU sangat lambat (SwiftShader ~6,5 dtk/frame). Di PC bergpu (D3D11) jauh lebih cepat.
- Lagu tanpa lirik synced di LRCLIB memakai transkrip Whisper — kata-kata bisa salah dengar; selalu periksa REPORT.
- Audio dari YouTube; kualitas tergantung sumber yang ditemukan yt-dlp.
- Video final tetap `.mp4`; judul lagu tampil sebagai file `.ts` di dalam video (mis. `sinarengan.ts`) — itu konsep visualnya.

## Troubleshooting Windows

- **Hugging Face (`huggingface_hub`)** — itu pengunduh model Whisper yang dipakai `faster-whisper`: model Whisper (mis. `Systran/faster-whisper-small`) tinggal di Hugging Face Hub dan diunduh sekali saat pertama dipakai, lalu tersimpan di cache (`C:\Users\<nama>\.cache\huggingface`). Bukan virus, bukan layanan tambahan yang kita pasang — dependensi resmi `faster-whisper`.
- **Warning symlink** (`cache-system uses symlinks...`) — hanya warning, bukan error. Windows tidak mengizinkan symlink tanpa Developer Mode / admin. Abaikan saja, atau aktifkan Developer Mode (Settings → System → For developers), atau set `HF_HUB_DISABLE_SYMLINKS_WARNING=1`. `ugc.mjs` sudah menyetel variabel ini otomatis untuk subprocess-nya.
- **Warning `unauthenticated requests to the HF Hub`** — hanya warning soal rate limit; download model tetap jalan tanpa akun. Kalau mau lebih cepat, buat token gratis di huggingface.co lalu set `HF_TOKEN`.
- **`UnicodeEncodeError: 'charmap' codec can't encode character '\u0101'`** — sudah diperbaiki (5 Des 2026): `vendor/transcribe_lyrics.py` kini memaksa stdout UTF-8, dan `ugc.mjs` menyetel `PYTHONIOENCODING=utf-8` + `PYTHONUTF8=1`. Penyebabnya: console Windows default cp1252 tidak bisa menampilkan huruf Jawa seperti ā, padahal transkripnya sendiri berhasil — yang crash hanya `print()`-nya. Update repo (`git pull`) lalu jalankan ulang.

## Atribusi

Pipeline, engine, dan script render dari [vscode-lyric-studio](https://github.com/adityaputrabramasta/vscode-lyric-studio) (MIT). Generator choreography, CLI, web UI, dan script outro adalah karya lyric-ugc-studio (MIT). Lihat `LICENSE`.
