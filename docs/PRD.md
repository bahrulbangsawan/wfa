# PRD: wfa, agen pencari kerja di terminal

| | |
|---|---|
| Status | Disetujui, termasuk lima keputusan di bagian 14 |
| Tanggal | 25 Desember 2026 |
| Platform | macOS dengan Safari |
| Pengguna | Satu orang, di Mac miliknya sendiri |

Keputusan utama ada di [bagian 14](#14-keputusan). Tanda **[usulan]** yang tersisa berarti nilai awal yang masih bisa disesuaikan.

## 1. Ringkasan

wfa sekarang adalah skill yang membuat CV dari fakta yang sudah dikonfirmasi. PRD ini menambahkan aplikasi terminal (TUI) yang mengerjakan seluruh prosesnya:

1. Mengumpulkan lowongan dari perusahaan berlabel "Worldwide" di Remote In Tech, memakai Safari Anda, sampai 10 situs sekaligus.
2. Menyimpan semua hasilnya di Mac Anda.
3. Menilai kecocokan tiap lowongan dengan profil Anda.
4. Membuat CV khusus untuk lowongan yang Anda pilih.
5. Melamar lewat Safari mengikuti cara situs itu: mengisi formulir, atau mengirim email lewat Gmail.

Agennya berjalan dengan Claude (Anthropic SDK) atau Codex (Codex SDK), sesuai pilihan Anda.

Skill yang ada tetap bisa dipakai sendiri. TUI memakai file fakta, template, dan skrip pemeriksa yang sama.

## 2. Masalah

Melamar kerja remote berarti mengulang pekerjaan yang sama di ratusan situs: mencari halaman karier, membaca lowongan, menyesuaikan CV, lalu mengetik data yang sama ke formulir yang berbeda-beda. Akibatnya orang melamar ke sedikit tempat, atau mengirim CV yang sama ke semua tempat.

## 3. Tujuan dan batasan

**Tujuan**

- Dari nol sampai daftar lowongan yang cocok tanpa membuka situs satu per satu.
- Setiap lamaran memakai CV khusus yang seluruh isinya bisa ditelusuri ke fakta Anda.
- Anda selalu tahu apa yang dikirim, ke mana, dan dari alamat mana.
- Proses yang terputus bisa dilanjutkan tanpa mengulang dan tanpa melamar dua kali.

**Bukan tujuan versi 1**

- Windows, Linux, atau browser selain Safari.
- Layanan cloud, akun pengguna, atau banyak pengguna.
- Wilayah selain "Worldwide" dan sumber selain Remote In Tech.
- Membalas email rekruter, menjadwalkan wawancara, atau latihan wawancara.
- Membuat akun di situs lowongan atau memecahkan CAPTCHA.

**Dianggap gagal bila**

- Ada lamaran terkirim yang tidak Anda ketahui.
- Ada fakta karangan di CV atau jawaban formulir.
- Perusahaan yang sama menerima lamaran ganda untuk lowongan yang sama.
- Data pribadi masuk ke repo GitHub, yang bersifat publik.

## 4. Temuan yang membentuk desain

Diperiksa pada 25 Desember 2026.

### Sumber lowongan

Halaman Remote In Tech memuat 876 perusahaan. Filter `region=worldwide` bekerja di browser, dan **397** di antaranya berlabel Worldwide. Isi halamannya hanya nama, wilayah, dan satu tautan per perusahaan. Lowongannya sendiri ada di situs masing-masing.

Satu permintaan HTTP biasa ke tiap tautan memberi hasil:

| Hasil | Jumlah |
|---|---|
| Terbuka normal | 307 |
| Gagal tersambung | 54 |
| Ditolak (403) | 22 |
| Tidak ditemukan (404) | 9 |
| Error lain | 5 |
| **Total** | **397** |

Sebagian situs yang menolak permintaan biasa mungkin tetap terbuka di Safari. Temuan lainnya:

- URL dari 126 perusahaan tidak terlihat seperti halaman karier, misalnya hanya beranda. Agen harus mencari sendiri halaman kariernya.
- 64 dari 307 halaman menyebut sistem rekrutmen yang dikenal. Terbanyak Greenhouse (15), Ashby (15), Workable (10), dan Workday (9).
- 22 halaman punya alamat email yang tampak khusus untuk lamaran.
- Greenhouse, Lever, dan Ashby punya API lowongan publik yang merespons tanpa login.

**Dampaknya:** tidak ada satu parser yang cukup untuk semua situs. Agen harus bisa membaca halaman yang belum pernah dilihatnya, dan tautan mati adalah hasil yang wajar, bukan error.

### TUI SDK

`tui` 0.5.3 dari Vercel Labs membutuhkan Node.js 24 ke atas. Aplikasi yang sama bisa dijalankan dengan Node atau dikompilasi menjadi program native lewat `scriptc`. Menurut dokumentasinya, `scriptc` masih eksperimental dan dukungannya untuk paket npm belum lengkap. Belum terbukti bahwa SDK Anthropic dan Codex bisa ikut dikompilasi.

**Dampaknya:** versi 1 berjalan di Node. Program native menjadi eksperimen terpisah.

### Codex SDK

`@openai/codex-sdk` 0.180.0 menjalankan proses Codex dan berkomunikasi lewat stdin/stdout. SDK ini bisa memanggil fungsi TypeScript milik aplikasi, tetapi fitur itu masih berlabel eksperimental, dan beberapa panggilan bisa berjalan bersamaan.

**Dampaknya:** izin dan antrean harus dijaga oleh aplikasi, bukan diserahkan ke agen.

### `mac-browser-control`

Alat ini sudah bisa membuka tab, menunggu halaman, membaca isi, mengisi kolom, dan mengeklik. Batasnya:

- Belum ada perintah untuk mengunggah file, padahal hampir semua lamaran meminta CV.
- Panduannya meminta satu perintah pada satu waktu, dan menyatakan alat ini bukan untuk scraping massal.
- Safari memperlambat tab yang tidak sedang tampil.
- Isi iframe dari domain lain tidak bisa dibaca dari halaman induknya. Formulir lamaran sering dipasang seperti ini.
- Sebagian situs mengabaikan klik buatan.

**Dampaknya:** halaman dimuat bersamaan, tetapi perintah ke Safari diantrekan. Tiap situs cukup dikunjungi secukupnya, dengan jeda.

## 5. Pendekatan

| | A. Satu aplikasi Node | B. TUI native + proses Node | C. Agen memegang kendali penuh |
|---|---|---|---|
| Bentuk | TUI, antrean, dan agen dalam satu program | TUI hasil kompilasi, inti di proses terpisah | Agen memutuskan setiap langkah lewat shell |
| Kelebihan | Paling sederhana, semua SDK didukung | Mulai sangat cepat, layar tetap lancar | Kode paling sedikit |
| Kekurangan | Butuh Node 24 | Dua program yang harus dijaga selaras | Mahal, sulit dilanjutkan, izin mudah terlewati |

**Dipilih: A**, dengan kode layar dan kode inti dipisah agar bisa pindah ke B nanti. C ditolak karena batas "tidak ada yang terkirim tanpa izin" harus dijamin oleh kode.

Prinsipnya: **kode menjalankan proses, AI hanya dipakai saat perlu membaca atau menulis.** Urutan kerja, antrean, penyimpanan, dan izin adalah kode biasa. AI dipakai untuk menemukan halaman karier, membaca lowongan, menilai kecocokan, menulis CV, dan memahami formulir.

```text
┌──────────────────────────────────────────────┐
│ TUI (tui)                                    │
├──────────────────────────────────────────────┤
│ Inti: antrean, status, izin, pencegah ganda  │
├──────────────┬───────────────┬───────────────┤
│ Agen         │ Safari        │ CV            │
│ Claude/Codex │ Apple Events  │ skrip wfa     │
├──────────────┴───────────────┴───────────────┤
│ SQLite dan file di Mac                       │
└──────────────────────────────────────────────┘
```

## 6. Alur pengguna

### 6.1 Pertama kali

1. Jalankan `wfa`.
2. Aplikasi memeriksa Node, Python, LibreOffice, poppler, dan izin Safari. Setiap yang kurang disertai cara memperbaikinya.
3. Pilih Claude atau Codex, lalu masuk.
4. Tunjuk `wfa-master.md` yang ada, atau buat baru dari CV lama atau catatan.
5. Isi preferensi: posisi yang dicari, senioritas, zona waktu, gaji minimum, dan perusahaan yang dihindari.
6. Isi jawaban yang sering ditanyakan formulir, misalnya izin kerja dan kapan bisa mulai. Boleh dilewati.

### 6.2 Mengumpulkan lowongan

1. Tekan `s`. Aplikasi mengambil daftar perusahaan Worldwide.
2. Satu jendela Safari baru terbuka dengan maksimal 10 tab. Satu tab untuk satu situs.
3. Tiap situs: temukan halaman karier, ambil daftar lowongan, buka lowongan yang relevan, simpan.
4. Tab yang selesai langsung dipakai untuk situs berikutnya.
5. Anda bisa menjeda, melanjutkan, atau menutup aplikasi kapan saja.

### 6.3 Memilih

Lowongan muncul berurutan menurut kecocokan, lengkap dengan alasan dan kekurangannya. Tandai yang ingin dilamar.

### 6.4 Melamar

1. Agen membuat CV khusus dan laporan kecocokan.
2. Agen membuka halaman lamaran dan mengenali caranya:
   - **Formulir:** mengisi semua kolom dan mengunggah CV, lalu berhenti sebelum tombol kirim.
   - **Email:** bertanya alamat pengirim, membuka Gmail, menulis email, melampirkan CV, lalu berhenti sebelum kirim.
   - **Perlu login, CAPTCHA, atau verifikasi:** menyerahkan ke Anda, lalu melanjutkan setelah selesai.
3. Anda memeriksa ringkasan di TUI dan formulir asli di Safari.
4. Anda menyetujui, lalu agen mengirim dan menyimpan buktinya.

## 7. Tampilan

Tampilan utama:

```text
 wfa                                    Claude · 214/397 situs · 10 tab
 1 Lowongan   2 Pengumpulan   3 Lamaran   4 Profil
────────────────────────────────────────────────────────────────────────
 Cocok  Posisi                      Perusahaan       Cara      Status
 5/6    Data Analyst                Contoh Satu      Formulir  Baru
>4/5    Reporting Analyst           Contoh Dua       Email     CV siap
 3/5    Operations Analyst          Contoh Tiga      Formulir  Baru
────────────────────────────────────────────────────────────────────────
 Reporting Analyst, Contoh Dua
 Ada      Excel, laporan bulanan, bahasa Inggris
 Sebagian Power BI: pernah dipakai, syaratnya mahir
 Tidak ada SQL
────────────────────────────────────────────────────────────────────────
 enter lihat   spasi pilih   a lamar   / cari   s kumpulkan   ? bantuan
```

Pemeriksaan sebelum mengirim email:

```text
 Periksa lamaran · Reporting Analyst, Contoh Dua

 Dari       nama@example.com        [ganti]
 Kepada     jobs@example.com
 Subjek     Application: Reporting Analyst
 Lampiran   CV_Nama_Contoh-Dua_Reporting-Analyst.pdf
 Isi        142 kata                [lihat]

 Perlu dicek
 ! Pertanyaan gaji dijawab dari profil Anda: USD 2.000 per bulan

 k kirim   e ubah   o lihat di Safari   esc batal
```

Aturan tampilan:

- Angka kecocokan adalah jumlah syarat wajib yang terpenuhi, seperti di skill. Tidak ada persentase buatan AI.
- Semua fungsi bisa dipakai lewat keyboard.
- Status selalu ditulis dengan kata, tidak hanya warna.
- Tetap terbaca di terminal 80×24.

### Progres per langkah

UI bereaksi seketika. Begitu Anda menekan tombol, langkah pertama langsung tampil sebagai "Memulai", tanpa menunggu Safari atau AI. Semua langkah berikutnya sudah terlihat sejak awal, jadi Anda tahu apa yang sedang dan akan terjadi.

Saat melamar:

```text
 Reporting Analyst, Contoh Dua                               1 mnt 12 dtk

 ✓ Tulis CV             1 halaman, 9 fakta dipakai                 24 dtk
 ✓ Periksa fakta        0 error                                     2 dtk
 ✓ Buka formulir        jobs.example.com                            4 dtk
 ⠹ Isi data             7 dari 12: Nomor telepon                    9 dtk
 · Unggah CV
 · Pemeriksaan Anda
 · Kirim
 · Konfirmasi situs

 esc hentikan   o lihat di Safari   l log lengkap
```

Saat mengumpulkan, satu baris per tab:

```text
 Pengumpulan   214 dari 397 situs   1.032 lowongan   21 gagal

 1  Contoh Satu     ✓ Buka  ✓ Halaman karier  ⠹ Daftar lowongan     18
 2  Contoh Dua      ✓ Buka  ⠹ Halaman karier  · Daftar lowongan
 3  Contoh Tiga     ! Butuh Anda: situs meminta verifikasi
 4  Contoh Empat    ⠹ Memulai
```

| Tanda | Kata | Arti |
|---|---|---|
| `·` | Menunggu | Belum mulai |
| spinner | Memulai | Anda sudah meminta, sistem belum mengonfirmasi |
| spinner | Berjalan | Sudah dikonfirmasi berjalan |
| `✓` | Selesai | Hasilnya sudah diperiksa |
| `✗` | Gagal | Disertai alasan dan pilihan berikutnya |
| `!` | Butuh Anda | Menunggu tindakan Anda |
| `?` | Perlu dicek | Hasilnya tidak bisa dipastikan |

**Batas optimistis:** UI boleh mendahului sistem untuk menunjukkan bahwa sesuatu *dimulai*, tetapi tidak pernah untuk menunjukkan bahwa sesuatu *berhasil*. "Terkirim" hanya muncul setelah ada bukti dari situs atau Gmail. Tanpa bukti, statusnya "Perlu dicek".

## 8. Kebutuhan fungsional

**P0** wajib untuk versi 1. **P1** segera setelahnya.

### Pengumpulan

| ID | Kebutuhan | Prioritas |
|---|---|---|
| S1 | Mengambil semua perusahaan berlabel Worldwide dan memperbarui daftar tanpa duplikat | P0 |
| S2 | Bekerja di jendela Safari miliknya sendiri dan tidak menyentuh jendela atau tab Anda | P0 |
| S3 | Maksimal 10 tab, satu situs per tab, dan bisa diatur antara 1 dan 10 | P0 |
| S4 | Mengantrekan perintah ke Safari, dengan jeda acak 2-6 detik antarhalaman di situs yang sama | P0 |
| S5 | Menemukan halaman karier bila tautannya hanya beranda | P0 |
| S6 | Menyimpan jabatan, lokasi, syarat, isi lowongan, URL, cara melamar, dan waktu diambil | P0 |
| S7 | Berhenti di situs yang menjawab 403 atau 429, menampilkan CAPTCHA, atau melarang lewat `robots.txt`, dan mencatat alasannya | P0 |
| S8 | Melanjutkan dari situs terakhir setelah aplikasi ditutup atau Mac tidur | P0 |
| S9 | Menandai lowongan yang sudah hilang saat pengumpulan ulang | P1 |
| S10 | Memakai API publik Greenhouse, Lever, dan Ashby bila tersedia, karena lebih cepat dan lebih akurat | P1 |

### Penilaian

| ID | Kebutuhan | Prioritas |
|---|---|---|
| M1 | Menyaring dengan preferensi (posisi, zona waktu, gaji, perusahaan) sebelum memakai AI | P0 |
| M2 | Mencocokkan tiap syarat dengan ID fakta di `wfa-master.md`: ada, sebagian, atau tidak ada | P0 |
| M3 | Memperingatkan bila lowongan "remote" ternyata membatasi negara | P0 |

### CV

| ID | Kebutuhan | Prioritas |
|---|---|---|
| C1 | Memakai aturan, template, `build_cv.py`, dan `check_cv.py` yang sudah ada | P0 |
| C2 | Tidak bisa lanjut melamar selama pemeriksa masih melaporkan ERROR | P0 |
| C3 | Tidak pernah mengubah CV default | P0 |
| C4 | Menanyakan syarat wajib yang kosong sekali saja, lalu menyimpan jawabannya di file fakta | P0 |

### Melamar

| ID | Kebutuhan | Prioritas |
|---|---|---|
| A1 | Mengenali cara melamar: formulir, email, atau harus manual | P0 |
| A2 | Mengisi formulir satu halaman dan bertahap, termasuk mengunggah CV | P0 |
| A3 | Hanya menjawab dari profil. Pertanyaan yang jawabannya tidak ada ditanyakan ke Anda | P0 |
| A4 | Tidak pernah menebak gaji, izin kerja, disabilitas, etnis, gender, atau pernyataan hukum | P0 |
| A5 | Berhenti sebelum mengirim dan menunggu persetujuan untuk setiap lamaran | P0 |
| A6 | Untuk email, selalu menanyakan alamat pengirim sebelum membuka Gmail | P0 |
| A7 | Memastikan akun Gmail yang terbuka sama dengan alamat pilihan Anda. Bila berbeda, berhenti | P0 |
| A8 | Mengerjakan satu lamaran pada satu waktu | P0 |
| A9 | Menolak lamaran kedua untuk lowongan yang sama | P0 |
| A10 | Menyimpan bukti: waktu, CV, jawaban, dan tangkapan layar konfirmasi | P0 |
| A11 | Bila hasil kirim tidak jelas, statusnya "Perlu dicek" dan tidak dikirim ulang otomatis | P0 |
| A12 | Menyerahkan login, CAPTCHA, dan verifikasi kepada Anda. Tidak pernah mengetik kata sandi | P0 |
| A13 | LinkedIn dan Wellfound hanya dibukakan. Anda yang melamar sendiri **[usulan]** | P0 |

### Progres

| ID | Kebutuhan | Prioritas |
|---|---|---|
| U1 | Menampilkan reaksi dalam 100 ms setelah tombol ditekan, tanpa menunggu proses lain | P0 |
| U2 | Menampilkan semua langkah sejak awal, dengan status, rincian, dan lama tiap langkah | P0 |
| U3 | Bila permintaan ditolak, mengembalikan tampilan ke keadaan semula dan menjelaskan alasannya | P0 |
| U4 | Tidak menulis "Selesai" atau "Terkirim" tanpa konfirmasi. Langkah kirim wajib menyertakan bukti | P0 |
| U5 | Menampilkan rincian nyata, misalnya "7 dari 12", dan bukan persentase perkiraan | P0 |
| U6 | Tetap menerima tombol dan bisa dihentikan selama proses berjalan | P0 |
| U7 | Menyimpan riwayat langkah, sehingga tetap terlihat setelah aplikasi dibuka lagi | P0 |

### Agen

| ID | Kebutuhan | Prioritas |
|---|---|---|
| G1 | Bisa memilih Claude atau Codex, dan menggantinya tanpa kehilangan data | P0 |
| G2 | Kedua agen memakai kumpulan alat dan aturan izin yang sama | P0 |
| G3 | Menampilkan apa yang sedang dikerjakan agen, dan bisa dihentikan dengan `esc` | P0 |
| G4 | Menampilkan pemakaian token dan berhenti di batas yang Anda tetapkan | P0 |
| G5 | Kolom perintah bebas, misalnya "cari yang bisa kerja dari Asia" | P1 |

## 9. Status lamaran

```text
Baru → Dipilih → CV siap → Mengisi → Menunggu persetujuan → Terkirim
                              │                │
                              ├→ Butuh Anda    └→ Dibatalkan
                              ├→ Gagal
                              └→ Perlu dicek
```

Sebelum tombol kirim ditekan, aplikasi menyimpan status "sedang mengirim". Jika aplikasi mati tepat di saat itu, statusnya menjadi "Perlu dicek" saat dibuka lagi.

## 10. Desain teknis

### Komponen

| Bagian | Pilihan |
|---|---|
| Bahasa dan runtime | TypeScript di Node.js 24 ke atas |
| Layar | `tui` |
| Claude | `@anthropic-ai/sdk`, Messages API, dengan loop agen milik aplikasi |
| Codex | `@openai/codex-sdk`, sandbox `read-only` |
| Safari | Kode `mac-browser-control` yang diperluas |
| Data | SQLite bawaan Node |
| CV | Skrip Python yang sudah ada |

Loop agen Claude dijalankan oleh aplikasi, bukan layanan agen terkelola, karena Safari dan persetujuan Anda ada di Mac ini. Model awalnya `claude-opus-5-6`. Membaca ratusan halaman bisa memakai model yang lebih murah (lihat bagian 14).

### Satu antarmuka untuk dua agen

```ts
interface Agent {
  run(task: Task, tools: Tool[], signal: AbortSignal): AsyncIterable<AgentEvent>
}
```

Setiap tugas punya skema hasil, dan aplikasi memvalidasi hasil itu sebelum menyimpannya. Hasil yang tidak valid diulang sekali, lalu ditandai gagal.

### Alat yang diberikan ke agen

| Alat | Izin |
|---|---|
| `page_read`, `page_links`, `form_read` | Bebas, hanya di tab tugas itu |
| `page_open` | Bebas untuk situs perusahaan itu dan sistem rekrutmennya |
| `profile_read` | Bebas, hanya bagian yang dibutuhkan |
| `form_fill`, `file_attach` | Hanya untuk lamaran yang Anda pilih |
| `ask_user` | Bebas |
| `submit` | **Tidak diberikan ke agen** |

Pengiriman dilakukan oleh aplikasi setelah Anda menekan tombol, bukan oleh agen. Jadi teks berbahaya di halaman web tidak bisa membuat lamaran terkirim. Agen juga tidak boleh mengeklik tombol kirim lewat alat lain: aplikasi menolak klik pada tombol kirim dan permintaan tulis ke situs.

`tui` punya fitur agar agen lain bisa mengendalikan aplikasi. Fitur ini dimatikan di versi 1, karena bisa dipakai untuk menekan tombol persetujuan.

### Tambahan untuk kode Safari

- Mengelola kumpulan 10 tab dan mengenali tab walaupun urutannya berubah.
- Mengunggah file ke kolom formulir.
- Membuka iframe formulir di tab sendiri.
- Memastikan domain sebelum setiap aksi, dengan `--expect-host` yang sudah ada.

### Data

Disimpan di `~/Library/Application Support/wfa/`, di luar repo, dan hanya bisa dibaca akun Mac Anda.

| Tabel | Isi utama |
|---|---|
| `companies` | nama, URL, halaman karier, sistem rekrutmen, status terakhir |
| `jobs` | perusahaan, jabatan, lokasi, isi, syarat, URL, cara melamar, pertama dan terakhir terlihat |
| `matches` | lowongan, syarat, hasil, ID fakta |
| `applications` | lowongan, status, file CV, pengirim, waktu, bukti |
| `answers` | pertanyaan, jawaban, kapan Anda mengonfirmasi |
| `runs` | tugas, agen, token, biaya, error |

Kunci API disimpan di Keychain macOS, tidak di database.

## 11. Privasi dan keamanan

- **Data yang keluar dari Mac:** isi halaman lowongan dan bagian profil yang dibutuhkan dikirim ke Anthropic atau OpenAI. Ini dijelaskan saat pertama kali dijalankan. Claude Opus 5.6 mensyaratkan retensi data 30 hari.
- **Teks situs adalah data:** instruksi di dalam halaman lowongan diabaikan dan ditampilkan sebagai peringatan.
- **Izin Safari:** "Allow JavaScript from Apple Events" memungkinkan aplikasi lain yang punya izin Automation menjalankan kode di semua tab Anda. Aplikasi menjelaskan ini dan mengingatkan untuk mematikannya setelah selesai.
- **Repo publik:** profil, CV, database, dan log tidak pernah disimpan di folder repo.
- **Hapus data:** satu perintah menghapus semua data lokal, setelah konfirmasi.

## 12. Risiko

| Risiko | Penanganan |
|---|---|
| Situs berbeda-beda dan sering berubah | Agen membaca halaman, dan kegagalan satu situs tidak menghentikan yang lain |
| Pengunggahan CV tidak bekerja di sebagian situs | Dibuktikan di tahap 0. Cadangannya: Anda memilih file sendiri |
| Akun atau IP diblokir | Satu tab per situs, jeda, batas halaman, dan berhenti saat ditolak |
| Ketentuan situs melarang otomatisasi | Daftar situs khusus manual, dan persetujuan per lamaran |
| Gmail berubah atau membuka akun lain | Memeriksa akun sebelum menulis dan sebelum mengirim |
| `tui`, `scriptc`, dan alat Codex masih baru | Versi dikunci, dan semuanya dibungkus antarmuka sendiri |
| Biaya AI membengkak | Saring dulu dengan kode, simpan hasil, dan batasi pemakaian |
| Lamaran massal menurunkan kualitas | Anda memilih lowongan, dan ada batas harian yang bisa diatur |

## 13. Tahapan

Setiap tahap menghasilkan sesuatu yang bisa dipakai atau diputuskan.

| Tahap | Hasil | Selesai bila |
|---|---|---|
| 0. Pembuktian | Percobaan kecil untuk bagian paling berisiko | 10 tab bisa dibaca dengan stabil, CV bisa diunggah ke formulir uji dan draf Gmail, serta Claude dan Codex bisa memanggil alat yang sama, dan progres per langkah tampil seketika |
| 1. Pengumpulan | TUI, database, dan pengumpulan lowongan | 397 perusahaan selesai diproses, masing-masing dengan hasil atau alasan gagal, dan bisa dilanjutkan setelah aplikasi dimatikan paksa |
| 2. Pencocokan dan CV | Peringkat lowongan dan CV khusus | CV dari 10 lowongan nyata lolos `check_cv.py` tanpa ERROR |
| 3. Formulir | Pengisian formulir dengan persetujuan | Greenhouse, Ashby, Workable, dan 5 formulir buatan sendiri terisi benar sampai sebelum kirim |
| 4. Email | Lamaran lewat Gmail | Email uji ke alamat Anda sendiri terkirim dari akun yang benar dengan lampiran yang benar |
| 5. Rilis | Instalasi, panduan, dan percobaan program native | Pengguna baru bisa sampai ke daftar lowongan dengan mengikuti README |

Pengujian formulir memakai halaman uji lokal atau berhenti sebelum kirim. Tidak ada lamaran palsu ke perusahaan sungguhan.

### Ukuran keberhasilan

Target berikut adalah **[usulan]** dan disesuaikan setelah tahap 1:

| Ukuran | Target |
|---|---|
| Situs yang terbuka dan statusnya terbaca benar (ada lowongan atau memang kosong) | 85% |
| Kolom formulir yang tidak perlu Anda perbaiki | 90% |
| Lamaran terkirim tanpa persetujuan | 0 |
| Fakta tanpa sumber di CV atau jawaban | 0 |
| Lamaran ganda | 0 |

## 14. Keputusan

Disetujui pada 25 Desember 2026.

1. **Persetujuan sebelum mengirim.** Setiap lamaran disetujui dulu. Tidak ada mode otomatis di versi 1.
2. **API publik.** Daftar lowongan dari Greenhouse, Lever, dan Ashby boleh diambil lewat API publiknya. Situs lain dan semua proses melamar lewat Safari.
3. **Model.** Claude Haiku 5.5 untuk membaca halaman, Claude Opus 5.6 untuk mencocokkan, menulis CV, dan mengisi formulir. Dengan asumsi 307 situs, 8.000 token masuk, dan 1.000 token keluar per situs, satu putaran membaca memakan sekitar USD 0,40.
4. **Letak kode.** Di repo ini, dalam folder `app/`. `npx skills add` akan ikut menyalin folder itu.
5. **Kode Safari.** Bagian yang diperlukan disalin dari `mac-browser-control` ke repo ini dan ikut menjadi publik.
6. **Progres.** UI bereaksi seketika dan memperlihatkan setiap langkah, dengan batas di bagian 7.

## 15. Sumber

- [Remote In Tech, perusahaan Worldwide](https://remoteintech.company/companies/?region=worldwide)
- [tui: instalasi](https://tui-sdk.dev/docs/installation), [tui: agen](https://tui-sdk.dev/docs/guides/agents)
- [scriptc](https://github.com/vercel-labs/scriptc)
- [Codex SDK untuk TypeScript](https://github.com/openai/codex/tree/main/sdk/typescript)
- Dokumentasi lokal `mac-browser-control`: `SKILL.md`, `references/commands.md`, `references/troubleshooting.md`
