# Hasil tahap 0

25 Desember 2026

## Keputusan

**Sementara: lanjut ke tahap 1, desain dasarnya tetap.** Membaca 10 tab dan progres per langkah sudah terbukti.

Tahap 0 **belum selesai**. PRD bagian 13 juga mensyaratkan dua hal yang belum diuji karena menunggu pengguna:

- lampiran CV di draf Gmail,
- Claude dan Codex memanggil alat yang sama dengan akun sungguhan.

Bila salah satunya gagal, keputusan ini ditinjau lagi.

## Hasil per risiko

| Risiko | Hasil | Status |
|---|---|---|
| Progres tampil seketika | Reaksi pertama 12-23 ms setelah `s`. Batasnya 100 ms | Terbukti |
| 10 tab Safari stabil | Dua putaran, 10 situs perusahaan: 9 situs terbaca di keduanya, 1 halaman selalu tanpa teks | Terbukti untuk 10 situs |
| Unggah CV ke formulir | Berhasil di formulir uji lokal, sampai 10 MB | Terbukti di halaman uji |
| Unggah CV ke draf Gmail | Calon selector: `input[type=file][name=Filedata]`. Ini tebakan yang belum diuji | **Belum diuji, menunggu pengguna** |
| Satu kumpulan alat untuk Claude dan Codex | Lulus uji dengan jawaban model tiruan | **Uji dengan akun sungguhan belum dilakukan, menunggu pengguna** |

## Angka

### 10 situs perusahaan

Diambil dari daftar Worldwide. Hanya halaman yang ditautkan yang dibaca, setelah `robots.txt` diperiksa.

| | Putaran 1 | Putaran 2 |
|---|---|---|
| Waktu total | 32,3 dtk | 39,2 dtk |
| Reaksi pertama setelah `s` | 12 ms | 12 ms |
| Situs dengan teks | 9 | 9 |
| Gagal | 0 tercatat, 1 seharusnya gagal | 1 |
| Ditolak (403 atau 429) | 0 | 0 |

- Satu halaman terbuka, tetapi teksnya kosong. Sebabnya belum diselidiki.
- Di putaran 1 halaman itu keliru ditulis "Selesai, 0 karakter". Sesudah itu kodenya diperbaiki: halaman tanpa teks ditunggu, lalu ditandai gagal.
- Putaran 2 memakai kode yang sudah diperbaiki. Waktunya lebih lama karena halaman itu ditunggu sampai batas 30 detik.
- Satu situs lain memberi 3.198 lalu 2.402 karakter. Jadi teks yang terbaca belum tentu lengkap.

### Berhenti dan keluar

Masing-masing dicoba satu kali di Safari, di tengah proses.

| Tombol | Reaksi | Sampai jendela Safari tertutup |
|---|---|---|
| `esc` | 26 ms | 1,6 dtk |
| `q` | 3 ms | 0,6 dtk |

Setelah setiap percobaan, tidak ada jendela milik alat yang tertinggal. Sinyal berhenti dan terminal yang ditutup diuji dengan Safari tiruan yang lambat. Di sana jendelanya juga tertutup.

### 22 situs uji lokal

| | Per putaran |
|---|---|
| Tanpa pemeriksaan tab | sekitar 51 dtk |
| Dengan pemeriksaan tab | sekitar 74 dtk |

Pemeriksaan tab dipertahankan. Tanpa itu, teks satu situs bisa tercatat untuk situs lain bila pengguna menutup atau menambah tab.

### Unggah file ke formulir uji

| Ukuran | Waktu |
|---|---|
| 1 byte | 0,63 dtk |
| 300 KB | 0,65 dtk |
| 10 MB | 1,25 dtk |

### Token

Belum ada angka, karena belum ada panggilan sungguhan ke Claude atau OpenAI.

## Yang berbeda dari rencana

- `codex-sdk` 0.180.0 tidak punya opsi `tools`. Alat diberikan ke Codex lewat server MCP lokal, yang hanya hidup selama proses berjalan. PRD bagian 4 perlu disesuaikan.
- Codex memakai folder pengaturan sementara, supaya server MCP dan skill milik pengguna tidak ikut menjadi alat agen.
- Skrip Safari yang disalin dari `mac-browser-control` tidak lagi sama dengan aslinya. Tahap 1 harus membawa empat perubahan ini, juga saat salinannya diperbarui:
  - perintah baru `attach`, untuk memasang file di formulir,
  - `tabs --window <id>`, yang hanya menghitung tab di satu jendela. Tanpa ini satu putaran uji lokal butuh sekitar 141 detik, bukan 74,
  - pemeriksaan di `makeOwnWindow`: bila tidak jelas jendela baru mana yang milik alat, tidak ada yang dipakai,
  - perbaikan di `pageCall`: halaman yang berpindah saat perintah berjalan kini memberi pesan galat yang jelas.

## Batas yang diketahui

- Perintah Safari berjalan satu per satu, sekitar 0,45 detik per perintah. Menambah tab tidak mempercepat bagian ini.
- Pengguna yang menutup atau menambah tab di jendela milik alat menghentikan seluruh putaran.
- Tab yang dibuka pengguna di jendela milik alat ikut tertutup di akhir.
- Dalam satu uji lokal dengan Safari sungguhan, satu jendela Safari lain hilang dari daftar jendela. Sebabnya belum diketahui. Uji sesudahnya memeriksa bahwa perintah hanya dikirim ke jendela milik alat, dan tidak menemukan pelanggaran.
- Setelah uji lokal, beberapa jendela Safari kosong tertinggal, kemungkinan milik alat. Alat bisa meninggalkan jendela kosong bila tidak yakin jendela mana miliknya.
- Login Codex yang disimpan di keychain macOS kemungkinan tidak ditemukan. Ini belum diuji.
- `maxTurns` menghitung putaran alat untuk Codex, tetapi panggilan model untuk Claude. Jadi Codex bisa berhenti lebih awal.
- Alat tidak mau bekerja bila jendela baru Safari diatur membuka halaman tertentu.
- Keluar paksa, atau aplikasi yang dimatikan paksa, bisa meninggalkan jendela Safari. Keluar paksa dengan `ctrl+c` memberi peringatan. Aplikasi yang dimatikan paksa tidak bisa.
- Proses yang dihentikan juga menulis hasil, dan menimpa hasil sebelumnya.
- CAPTCHA dan halaman penolakan yang panjang belum dikenali.
- Unggahan ke input di dalam iframe atau shadow root belum didukung.
- Baru 10 situs yang dicoba, bukan 397. Pada kecepatan ini 397 situs butuh kira-kira 21-26 menit. Itu perkiraan, bukan hasil ukur.

## Untuk tahap 1

1. Selesaikan dua uji yang menunggu pengguna.
2. Simpan hasil per situs di database, supaya proses bisa dilanjutkan dan hasil lama tidak tertimpa.
3. Cari tahu mengapa sebuah halaman bisa tanpa teks, dan tunggu sampai isi halaman lengkap.
4. Tambahkan pemeriksaan `robots.txt` dan CAPTCHA ke aplikasi. Di tahap ini `robots.txt` diperiksa di luar aplikasi.
5. Pakai API publik Greenhouse, Lever, dan Ashby bila ada, supaya lebih sedikit halaman yang dibuka di Safari.
