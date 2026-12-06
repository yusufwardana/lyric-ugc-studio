# Lyric //VSCode

Generator video lirik bergaya VS Code untuk konten UGC. Cukup ketik satu judul lagu — aplikasi menjalankan seluruh pipeline, dari pengambilan audio dan lirik tersinkronisasi hingga render video vertikal siap unggah.

**Output:** master 1080×1920 @120 fps dan varian TikTok HD 1080×1920 @60 fps, dengan kartu outro COSMICLABS 2 detik sebagai opsi.

```
Judul lagu → audio YouTube (yt-dlp) → lirik synced LRCLIB → jendela klimaks otomatis
→ transkrip Whisper word-level → choreography.js → lint Quality Gate v2.2 (0 error)
→ contact sheet 12 frame → render → outro opsional → TikTok HD
```

| | |
|---|---|
| Runtime | Node.js 20+ |
| Lisensi | MIT |
| Platform | Windows, macOS, Linux |
| Dependensi eksternal | FFmpeg, yt-dlp, Python + faster-whisper |

## Fitur

- **Pencarian lagu berbasis katalog LRCLIB.** Hanya lagu dengan lirik tersinkronisasi yang ditampilkan. Judul, artis, album, dan durasi terisi otomatis saat track dipilih.
- **Pencocokan lirik yang ketat.** Judul dan artis dibandingkan per token, durasi dipakai untuk membedakan versi studio dari live/remix/cover. Mode ketat (`--lrclib-only`) gagal dengan pesan jelas alih-alih diam-diam memakai hasil yang salah.
- **Pemilihan audio yang sadar durasi.** `yt-dlp` mengambil beberapa kandidat metadata, lalu dipilih video yang judul dan durasinya paling cocok dengan track LRCLIB.
- **Jendela klimaks otomatis.** Skor per baris lirik dari energi vokal dan pengulangan chorus; jendela diakhiri tepat pada batas baris.
- **Wizard 3 langkah di browser.** Pratinjau audio, edit lirik, pengaturan render, progress per langkah dengan heartbeat, serta pembatalan job.
- **Kualitas terjaga.** Choreography harus lolos Quality Gate v2.2 (0 error) sebelum render; lint tidak pernah di-bypass.
- **Reproducible.** Choreography deterministik dengan seed; engine dan template render tidak dimodifikasi.

## Pipeline

| # | Tahap | Komponen |
|---|---|---|
| 1 | Audio | `yt-dlp` — unduh audio YouTube dan pilih kandidat terbaik berdasarkan metadata + durasi |
| 2 | Lirik | `scripts/lrclib.mjs` — pencarian dan peringkat LRCLIB, hanya lirik synced |
| 3 | Jendela | Analisis energi vokal + chorus, jendela 32–45 detik berakhir di akhir baris lirik |
| 4 | Beats | `vendor/extract_audio_beats.mjs` — BPM, beat phase, envelope, fade in/out |
| 5 | Transkripsi | `vendor/transcribe_lyrics.py` — faster-whisper dengan prompt lirik resmi |
| 6 | Choreography | `scripts/generate_choreography.mjs` — generator deterministik dengan alignment dua-pass |
| 7 | QA | `scripts/qa_capture.mjs` — 12 frame, contact sheet 6×2, gagal bila ada error halaman |
| 8 | Render | `vendor/render_120fps_jpeg.mjs` — 120 fps, D3D11 untuk GPU Windows |
| 9 | Outro & TikTok | `scripts/make_outro.mjs` + `vendor/tiktok_prep.mjs` |
| 10 | Verifikasi | `ffprobe` kedua output + frame outro, dirangkum ke `REPORT.md` |

## Struktur repositori

```
ugc.mjs                    CLI utama (seluruh pipeline)
server.mjs                 Server web UI + REST API
public/index.html          Wizard 3 langkah (tanpa framework)
scripts/                   LRCLIB, choreography, QA, outro, validasi opsi
vendor/                    Engine, renderer, modul pihak ketiga (verbatim)
templates/                 Template engine & halaman render
tests/                     Unit, integrasi server, dan UI (Playwright)
examples/sinarengan/       Contoh keluaran: choreography, REPORT
docs/                      Catatan desain
```

## Prasyarat

- **Node.js 20+**
- **FFmpeg** dengan dukungan `drawtext`/`libfreetype`
- **yt-dlp**
- **Python 3** dengan `faster-whisper` dan `av==18.1.1`

> Versi `av` dipatok karena faster-whisper 1.2.1 gagal melakukan decode audio dengan PyAV 19.

## Instalasi

```bash
git clone https://github.com/yusufwardana/lyric-ugc-studio.git
cd lyric-ugc-studio

npm install
npx playwright install chromium
node scripts/fetch_font.mjs          # unduh font Cascadia Code (sekali)
pip install yt-dlp faster-whisper "av==18.1.1"
```

Pada sistem dengan Python terkelola (mis. Homebrew), gunakan `pip install --break-system-packages ...` atau virtual environment.

## Mulai cepat — Web UI

```bash
npm start        # http://127.0.0.1:3000
```

1. **Langkah 1 — Lagu.** Ketik judul atau artis, lalu pilih hasil dari daftar LRCLIB (hanya track dengan lirik synced). Pilihan tersebut mengisi judul, artis, durasi, dan id track. Centang **"Lanjut tanpa LRCLIB"** hanya bila lagu memang tidak tersedia di LRCLIB — aplikasi akan memakai transkrip Whisper.
2. **Langkah 2 — Lirik.** Dengarkan pratinjau audio, tentukan awal dan akhir klip (10–45 detik), lalu edit lirik dan nama file `.ts`. Pilih resolusi, mode smoke/full, model Whisper, outro, tema, branch, dan catatan terminal.
3. **Langkah 3 — Hasil.** Pratinjau master dan TikTok, contact sheet, frame outro, serta tautan unduhan.

Port dapat diganti melalui variabel lingkungan `PORT`.

## Penggunaan — CLI

```bash
# Smoke test: 60 frame (0,5 dtk) pada 540p, dengan audio dan TikTok
node ugc.mjs --song "Denny Caknan - Sinarengan"

# Smoke test 1080p pada jendela tertentu
node ugc.mjs --song "Denny Caknan - Sinarengan" --start 119.1 --duration 39.5 --res 1080

# Render penuh
node ugc.mjs --song "Denny Caknan - Sinarengan" --full --res 1080

# Jendela otomatis (chorus berulang + energi vokal tertinggi)
node ugc.mjs --song "Iwan Fals - Tikus-Tikus Kantor"

# Sumber audio eksplisit
node ugc.mjs --song "Denny Caknan - Sinarengan" --url "https://www.youtube.com/watch?v=..."
node ugc.mjs --song "Denny Caknan - Sinarengan" --audio ./lagu.wav

# Track LRCLIB eksplisit, wajib synced
node ugc.mjs --song "Denny Caknan - Sinarengan" --artist "Denny Caknan" \
  --title "Sinarengan" --lrclib-id 36128357 --lrclib-duration 432 --lrclib-only

# Wizard dua tahap: siapkan lalu edit lirik sebelum render
node ugc.mjs --song "Iwan Fals - Tikus-Tikus Kantor" --prepare-only
node ugc.mjs --song "Iwan Fals - Tikus-Tikus Kantor" \
  --reuse output/tikus-tikus-kantor/project \
  --lyrics-file output/tikus-tikus-kantor/lyrics_edit.txt
```

### Opsi CLI

| Opsi | Keterangan |
|---|---|
| `--song "Artist - Title"` | Wajib. Jika tidak memakai `--artist`/`--title`, judul dipecah pada `" - "` pertama. |
| `--artist`, `--title` | Menimpa hasil pemecahan `--song`; menghindari salah pisah pada judul yang mengandung `" - "`. |
| `--lrclib-id N` | Memakai track LRCLIB tertentu langsung dari `/api/get/:id`. |
| `--lrclib-duration S` | Durasi track LRCLIB (detik) untuk memvalidasi versi audio. |
| `--lrclib-only` | Gagal bila tidak ada lirik synced yang cocok; tidak jatuh ke Whisper. |
| `--start S`, `--duration D` | Jendela klip pada audio sumber. Tanpa `--start`, jendela dipilih otomatis. |
| `--url U`, `--audio F` | Sumber audio eksplisit. Melewati pemilihan otomatis YouTube. |
| `--reuse DIR` | Memakai ulang aset dari job sebelumnya (tanpa unduh ulang). |
| `--res 540\|1080` | Resolusi render. Default 540. |
| `--full` | Render seluruh klip. Tanpa flag ini hanya 60 frame. |
| `--smoke N` | Jumlah frame untuk render uji. |
| `--ts NAMA` | Nama file `.ts` yang tampil di editor. Default: slug judul lagu. |
| `--prepare-only` | Menjalankan langkah 1–3 saja, lalu berhenti. |
| `--lyrics-file FILE` | Lirik hasil edit; menimpa lirik reuse/LRCLIB dan dipakai sebagai prompt Whisper. |
| `--whisper-model auto\|small\|medium` | Model transkripsi. `auto` memakai medium dengan fallback small. |
| `--theme amber-oled\|cyber-cyan\|rose-neon\|emerald-matrix` | Tema warna. |
| `--branch`, `--term-note` | Teks dekoratif pada UI terminal di dalam video. |
| `--outro` | Menambahkan kartu COSMICLABS 2 detik. |
| `--seed N`, `--out DIR` | Seed choreography dan direktori keluaran (lanjutan). |

### Format `lyrics_edit.txt`

```
[ 15.49s]  Kisah usang tikus-tikus kantor
[ 18.20s]  Baris berikutnya
```

Baris tanpa penanda waktu diberi waktu = baris sebelumnya + 2,0 detik; baris pertama tanpa waktu dimulai pada awal jendela. Baris kosong diabaikan. Sumber lirik tercatat sebagai `edited` di REPORT.

## Keluaran

Setiap job menulis ke `output/<slug>/`:

| Path | Isi |
|---|---|
| `project/` | Choreography, engine, assets, `preview/contact_sheet.jpg`, `preview/outro_frame.png` |
| `<slug>_vscode_120fps_fhd*.mp4` | Master 1080×1920 @120 fps (varian `_smoke` untuk render uji) |
| `<slug>_vscode_TIKTOK_HD_60FPS*.mp4` | Varian TikTok 60 fps |
| `REPORT.md`, `report.json` | Spesifikasi dan verifikasi hasil render |
| `status.json` | Status job: langkah, waktu mulai, error |
| `prepare.json`, `lyrics_edit.txt` | Hanya untuk alur wizard/prepare |

## API HTTP

| Metode | Endpoint | Keterangan |
|---|---|---|
| `GET` | `/api/lrclib/search?q=` | Pencarian LRCLIB, hanya track synced, sudah diperingkat. Minimal 2 karakter; cache 10 menit. |
| `POST` | `/api/prepare` | `{song, artist?, title?, lrclibId?, trackDuration?, allowWhisper?, url?, ts?, start?, duration?, res?}` |
| `GET` | `/api/jobs/:slug/prepare` | Lirik dan jendela hasil prepare, untuk diedit di langkah 2. |
| `POST` | `/api/generate` | `{slug, lyrics, ts?, start?, duration?, res?, full?, whisperModel?, outro?, theme?, branch?, termNote?}` |
| `GET` | `/api/jobs/:slug/status` | Status job diperkaya: `stepElapsedSec`, `alive`, `stalled`. |
| `POST` | `/api/jobs/:slug/cancel` | Membatalkan job yang berjalan. `404` bila tidak ada, `409` bila sudah selesai. |
| `GET` | `/api/jobs` | Daftar job dan job yang sedang berjalan. |

Tanpa `allowWhisper: true`, prepare gagal bila tidak ada lirik synced yang cocok. Alur lama `POST /api/generate {song, ...}` (render langsung tanpa edit lirik) tetap didukung.

## Memantau dan membatalkan job

Setiap langkah menampilkan waktu berjalan yang dihitung dari `stepStartedAt`; selama proses panjang (Whisper, render) status diperbarui setiap ±15 detik beserta detail progress.

- **Peringatan durasi (kuning)** — langkah aktif melewati ambang: Whisper 5 menit, langkah lain 3 menit. Ini belum tentu macet. Whisper pertama kali membutuhkan 5–15 menit karena mengunduh model (500 MB–1 GB, sekali saja).
- **Job berhenti (merah, `stalled`)** — proses tidak lagi terpantau server (restart, proses mati, atau PC sleep). Job tidak akan dilanjutkan; batalkan atau mulai ulang dari langkah 1.
- **Kartu gagal** — menampilkan langkah dan pesan singkat, error lengkap di dalam `<details>`, tautan log, dan tombol "Coba lagi".
- **Kepadatan kata rendah** — peringatan bila Whisper menemukan kurang dari 1 kata/detik; kemungkinan jendela berisi instrumental atau lirik tidak sesuai. Job tetap berjalan dan Quality Gate yang memutuskan.
- **Timeout vs OOM** — pesan dibedakan secara eksplisit. Batas waktu 600 detik per model; mode `auto` dapat beralih dari medium ke small saat timeout.
- **Log** — `output/<slug>/ugc.log` dan `output/<slug>/status.json`.

## Integritas template

Engine dan renderer adalah salinan persis dari paket referensi [vscode-lyric-studio](https://github.com/adityaputrabramasta/vscode-lyric-studio). Paritas diverifikasi dengan md5 (5 Desember 2026):

| File | md5 |
|---|---|
| `templates/engine.js` | `13a83456a2077b8470c3412cc8eed404` |
| `templates/index.html` | `1f78041feb026c9be069b392b96cafd2` |
| `templates/server.mjs` | `089f7a799483da11a8848faaf73ee070` |
| `vendor/render_120fps.mjs` | `f9587779df5ae485e8d0f13732cdfbe9` |
| `vendor/render_120fps_jpeg.mjs` | `6898eca8057b7d760c0d67481672d0ee` (varian Sinarengan, patch `--use-angle=d3d11`) |
| `vendor/tiktok_prep.mjs` | `0453dfca5cff0151a5174cc3c9f51468` |

Satu-satunya berkas yang dihasilkan adalah `choreography.js`, dan berkas itu tetap harus lolos lint 0 error yang sama. Outro ditambahkan setelah render melalui FFmpeg concat, sehingga engine dan choreography tidak tersentuh.

## Spesifikasi keluaran

- **Master** — 1080×1920 @120/1 fps, H.264 High L5.1, Rec.709, audio AAC. Durasi = klip (+ 2,0 detik bila outro aktif).
- **TikTok** — 1080×1920 @60/1 CFR, H.264 High L4.2, Rec.709, fastStart, < 72 MB.
- **Tampilan** — latar OLED #000000, TypeScript idiomatik verbatim, hero bloom, micro-UI (ghost text, autocomplete, live replace, tooltip, badge), Terminal Dive.

## Outro — penggunaan ulang

```bash
# Klip outro saja (120 fps, 1080×1920)
node scripts/make_outro.mjs --out outro.mp4 --fps 120 --font assets/CascadiaCode.ttf

# Tempelkan ke video yang sudah ada
node scripts/make_outro.mjs --input master.mp4 --output master_final.mp4 --profile master --font assets/CascadiaCode.ttf
node scripts/make_outro.mjs --input tiktok.mp4 --output tiktok_final.mp4 --profile tiktok --font assets/CascadiaCode.ttf

# Ambil satu frame untuk verifikasi visual
node scripts/make_outro.mjs --frame master_final.mp4 --at 40.5 --out outro_frame.png
```

Cara yang sama dapat dipakai untuk menambahkan outro ke paket render yang sudah ada.

## Contoh

`examples/sinarengan/` berisi choreography dan REPORT untuk lagu "Sinarengan — Denny Caknan" (jendela 119,10–158,60 detik, lint 0 error). Berkas audio dan video besar tidak disertakan.

## Batasan

- Render penuh 1080p pada mesin tanpa GPU sangat lambat (SwiftShader ±6,5 detik/frame). Gunakan `--res 540` atau PC dengan GPU.
- Lagu tanpa lirik synced di LRCLIB hanya dapat diproses melalui transkrip Whisper; hasilnya bisa salah dengar dan perlu diperiksa di REPORT.
- Kualitas audio bergantung pada sumber YouTube yang ditemukan `yt-dlp`.
- Judul lagu ditampilkan sebagai nama file `.ts` di dalam video (mis. `sinarengan.ts`) — bagian dari konsep visualnya.

## Troubleshooting Windows

- **Hugging Face** — pengunduh model Whisper yang dipakai `faster-whisper`. Model disimpan sekali di `%USERPROFILE%\.cache\huggingface`, bukan layanan tambahan.
- **Peringatan symlink** — Windows memerlukan Developer Mode atau hak admin untuk symlink. Peringatan ini aman; `ugc.mjs` sudah menyetel `HF_HUB_DISABLE_SYMLINKS_WARNING=1` untuk subprocess.
- **`unauthenticated requests to the HF Hub`** — hanya peringatan rate limit. Token gratis dapat diset melalui `HF_TOKEN`.
- **`UnicodeEncodeError`** — sudah diperbaiki: stdout Python dipaksa UTF-8 dan `PYTHONIOENCODING=utf-8`/`PYTHONUTF8=1` disetel otomatis. Jalankan `git pull` bila masih terjadi.

## Pengujian

```bash
npm test
```

Tes berjalan di direktori sementara dan mencakup unit LRCLIB, HTTP media, pemetaan opsi render, lifecycle job, serta wizard di Chromium. Tes tidak mengunduh lagu/model maupun merender lagu penuh. Chromium dari `npx playwright install chromium` diperlukan.

## Lisensi dan atribusi

Pipeline, engine, dan script render berasal dari [vscode-lyric-studio](https://github.com/adityaputrabramasta/vscode-lyric-studio) (MIT). Generator choreography, CLI, web UI, dan script outro adalah karya Lyric //VSCode (MIT). Lihat [`LICENSE`](LICENSE).
