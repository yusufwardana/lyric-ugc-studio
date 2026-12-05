# REPORT (contoh) — Sinarengan — Denny Caknan

Contoh hasil lyric-ugc-studio untuk lagu "Sinarengan — Denny Caknan" (dihasilkan dari proyek Sinarengan yang sudah ada; file audio/video besar tidak disertakan di repo).

- **Jendela klip:** src 119,10–158,60 dtk (39,5 dtk, 4.740 frame @120fps, BPM 85,71)
- **Isi jendela:** "Tatag mlakune" → "Ning jaba banter tenan angine" → "Saya dewasa ra ngenteni badai terang" → "Nanging, sinau nari ning tengah udan" (fnName `sinauNari`)
- **Lint Quality Gate v2.2:** 0 error
- **QA:** contact sheet 12 frame (`contact_sheet.jpg`) — diperiksa, zero console error
- **Catatan timing:** audio YouTube jalan ~+6,5 detik lebih lambat dari waktu LRCLIB — semua waktu di choreography memakai waktu klip Whisper, bukan LRCLIB
- **Choreography:** `choreography.js` di folder ini (contoh output generator; versi hand-authored ada di proyek Sinarengan asli)

Untuk mereproduksi contoh ini:

```bash
node ugc.mjs --song "Denny Caknan - Sinarengan" --start 119.1 --duration 39.5 --res 1080
```
