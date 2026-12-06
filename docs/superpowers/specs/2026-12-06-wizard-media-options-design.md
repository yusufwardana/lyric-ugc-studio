# Rancangan: Selesaikan opsi wizard dan preview media

Tanggal: 2026-12-06

## Tujuan
Menyelesaikan perubahan lokal pada wizard Lyric //VSCode agar rentang audio, opsi generate, dan preview hasil bekerja utuh dari browser sampai pipeline CLI.

## Cakupan
- Langkah lirik menyediakan pemutar audio sumber dan kontrol untuk menerapkan posisi audio sebagai start atau end jendela klip.
- Opsi resolusi, smoke/full render, model Whisper, outro, tema, nama file TypeScript, status branch, dan catatan terminal diteruskan dengan validasi yang sesuai ke pipeline.
- Langkah hasil menampilkan preview video master/TikTok dan hanya menampilkan frame outro bila outro memang dibuat.
- Server mendukung HTTP byte-range yang dibutuhkan pemutar audio/video, termasuk respons untuk rentang valid, tidak valid, dan suffix-range.
- Perubahan yang sudah ada tetap dipertahankan; verifikasi ditambah untuk jalur yang bisa diuji otomatis.

## Bukan tujuan
- Mengubah pipeline audio, desain choreography, template engine vendored, atau format output selain yang diperlukan untuk opsi tersebut.
- Menjalankan render penuh sebagai bagian dari tes otomatis. Uji integrasi media nyata tetap bergantung pada FFmpeg, Whisper, dan aset audio.
- Mengganti arah visual keseluruhan halaman.

## Pendekatan
1. **Selesaikan alur yang sedang dikerjakan (dipilih):** sambungkan UI, server, dan CLI dalam satu perubahan, lalu uji batas-batas yang bisa dijalankan lokal. Ini mencegah opsi terlihat tersedia tetapi diabaikan backend.
2. **Batasi pada preview media:** selesaikan byte-range dan pemutar audio/video, tunda konfigurasi generate. Risiko opsi yang sudah ditampilkan tetap tidak berfungsi.

## Keputusan teknis
- Tetap gunakan HTML dan Node.js tanpa dependensi runtime baru.
- Pastikan nilai pilihan dipetakan secara eksplisit; pilihan pengguna tidak boleh berubah diam-diam saat langkah wizard berpindah.
- Batasi path preview ke file keluaran aplikasi dan gunakan respons HTTP yang sesuai untuk streaming media.
- Pertahankan default yang saat ini ditampilkan UI, kecuali validasi menunjukkan konflik dengan perilaku CLI yang sudah terdokumentasi; jika ada, selaraskan perilaku dan dokumentasi tanpa mengubah output pipeline lain.

## Kriteria penerimaan
- Kontrol audio menerapkan waktu posisi ke input start/durasi secara konsisten dan mematuhi rentang valid.
- Opsi wizard diteruskan dan dipetakan ke argumen generate yang dimaksud, sementara permintaan lama tetap kompatibel.
- Range request menghasilkan status, header, dan byte yang benar; permintaan normal tetap mendapat seluruh file.
- Hasil wizard memuat preview yang tersedia, menyembunyikan preview/frame opsional yang tidak dihasilkan, dan menyediakan link unduhan yang valid.
- Pemeriksaan sintaks dan tes yang tersedia lulus; perubahan tidak merusak perubahan lokal lain.
