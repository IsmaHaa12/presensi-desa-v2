# Panduan Presensi Desa V2

Panduan ini untuk **simulasi dengan akun dan data sintetis**. Instalasi dan pekerjaan basis data dilakukan oleh petugas teknis. Operator dan pegawai cukup memakai peramban. Tampilan dan PDF simulasi tidak menjadi dokumen kepegawaian resmi.

## Instalasi dan konfigurasi

1. Gunakan checkout tepercaya di drive D: pada baseline `c4a21737f978f279299959072dbdea20721aaea1`. Gunakan Node 22.24.0, pnpm 10.34.10, Python 3.11, Docker Desktop dengan mesin Linux dan image PostgreSQL yang diizinkan, serta peramban yang sudah tersedia. Jangan buka aplikasi atau basis data ke internet. Uji fisik melalui LAN memerlukan persetujuan dan [prosedur HTTPS terpisah](phase-7c-verifikasi-perangkat.md).
2. Dari PowerShell di checkout, jalankan:

   ```powershell
   pnpm.cmd install --frozen-lockfile --strict-peer-dependencies --engine-strict
   pnpm.cmd build
   ```

3. Siapkan **cluster PostgreSQL kosong dan disposable** dengan port host loopback tersendiri. Periksa identitas container, nama basis data, port dan storage sebelum menulis. Gunakan image Alpine Linux amd64 yang sudah diverifikasi (`sha256:a14efa697bb582f59212a4f2005ba9429e8d5d1211c0473420c5355b81413006`). Pengecualian yang berlaku khusus untuk simulasi berakhir 19 Januari 2027 UTC. Jika image tepercaya tidak tersedia atau pengecualian sudah kedaluwarsa, hentikan langkah ini. Untuk latihan otomatis gunakan harness yang memilih dan membersihkan cluster sendiri. Gunakan [prosedur latihan pemulihan](phase-7d-r3c-coordinated-drill.md) dan [skrip inisialisasi CI](../scripts/ci-database.sh) sebagai rujukan operator. Skrip CI ditujukan untuk runner disposable Linux.
4. Pisahkan akun migrasi dari akses aplikasi. Petugas teknis memasukkan URL migrasi melalui konfigurasi privat proses migrasi. Jalankan `pnpm.cmd db:deploy` dan `pnpm.cmd db:migrate:status` hanya setelah koneksi disposable terverifikasi. Harus ada delapan migrasi selesai, tanpa migrasi tertunda. Terapkan [grant aplikasi dan deployment](../apps/api/prisma/deployment-grants.sql) sebagai pemilik skema dengan peran runtime yang sesuai. Untuk API, set `DATABASE_URL` ke akun runtime terbatas. Hapus URL migrasi dari lingkungan API. Bila basis data lama belum diperbarui, gunakan lingkungan baru. Migrasi delapan tidak disetujui untuk basis data lama dalam fase ini.
5. Pada terminal API, set `NODE_ENV=development`, `AUTH_ALLOW_INSECURE_LOCAL_HTTP=true`, dan `AUTH_ORIGIN=http://127.0.0.1:5173` untuk latihan HTTP loopback. Gunakan `AUTH_MFA_KEY` baru untuk cluster kosong, berupa 32 byte acak dalam base64url, dan simpan secara privat selama latihan jika akun harus bertahan setelah mulai ulang. Untuk penyimpanan lintas sesi ikuti prosedur penyimpanan kunci yang disetujui. Jangan mengganti atau mengambil kunci instalasi yang sudah ada. Mode staging dan production memerlukan HTTPS dan rahasia yang dikonfigurasi resmi serta menolak flag HTTP lokal.
6. Set `ATTENDANCE_EVIDENCE_DIR` ke jalur absolut **anak baru** dari `.local` pada checkout D:, misalnya `.local/evidence-simulasi-<id>`. Biarkan folder anak belum dibuat agar layanan membentuk folder privat yang tepat. Jangan gunakan folder bukti Windows lama. Instalasi harus dijalankan dengan identitas Windows yang akan membaca dan menulis folder baru. Jangan catat kata sandi, URL berkredensial, kode aktivasi, kunci atau token di tiket, Git atau tangkapan layar.
7. Petugas teknis menyiapkan administrator sintetis dan grant MFA sekali pakai melalui prosedur [bootstrap yang tersedia](security-baseline.md). CLI bootstrap hanya menerima database `sipdes`, akun `sipdes` dan port loopback `55432`. Pakai CLI itu **hanya** jika lingkungan latihan baru menguasai endpoint tersebut dan identitasnya sudah diverifikasi. Jika port dipakai instalasi lain atau endpoint berbeda, hentikan penggunaan CLI. Pada port acak, latihan fase ini memakai penyediaan akun/aktivasi oleh operator dalam cluster disposable terverifikasi, lalu login dan MFA melalui API.
8. Jalankan API dan frontend di dua terminal. Gunakan URL dari localhost yang sama dengan `AUTH_ORIGIN`:

   ```powershell
   # Terminal API, dengan konfigurasi privat langkah 4–6
   pnpm.cmd --filter @sipdes/api start

   # Terminal web
   pnpm.cmd --filter @sipdes/web exec vite --host 127.0.0.1 --port 5173 --strictPort
   ```

   Buka `http://127.0.0.1:5173` dan pastikan `/api/health/ready` menampilkan status `ready`. Untuk berhenti, keluar dari akun dan hentikan kedua proses dengan Ctrl+C. Untuk mulai ulang, gunakan basis data, direktori bukti dan kunci MFA latihan yang sama. Setelah demo, petugas teknis menghentikan dan membersihkan hanya sumber daya disposable yang telah diidentifikasi sebagai milik demo.

## Panduan administrator

- **Masuk dan MFA.** Masukkan akun simulasi. Pada login pertama, buka **Aktifkan MFA** dan gunakan kode aktivasi privat dari petugas teknis. Masukkan kunci yang ditampilkan ke aplikasi autentikator, lalu verifikasi dengan enam angka terbaru. Simpan delapan kode pemulihan secara privat. Setelah penyiapan, login memerlukan kode autentikator. Gunakan **Menu akun → Keluar** setelah selesai.
- **Data pegawai.** Buka **Data pegawai** dan cari nama atau kode. Tambah pegawai dengan kode unik, nama dan jabatan simulasi. Buka detail untuk mengubah data atau pilih **Buat akun masuk**. Nonaktifkan atau aktifkan kembali dari detail dan konfirmasi tindakan. Periksa hasil di daftar.
- **Jadwal dan presensi.** Sebelum demo, petugas teknis menyiapkan dan memeriksa jam kerja dan hari libur dalam WIB melalui API kebijakan dengan sesi administrator yang telah lolos MFA. Layar **QR presensi** menyediakan penerbitan dan pencabutan QR. Pilih **Masuk** atau **Pulang**, kemudian **Buat QR**. Tampilkan kepada peserta yang hadir, gunakan selama masa berlaku, dan cabut setelah selesai jika perlu. Jangan lampirkan QR aktif di pesan atau bukti demo. [Rujukan presensi dan jadwal](attendance.md)
- **Izin.** Di **Daftar pengajuan izin**, gunakan filter status dan buka detail. Setujui pengajuan yang sesuai atau tolak dengan alasan. Pencabutan persetujuan juga membutuhkan alasan. Pastikan status akhir terlihat oleh pegawai. [Rujukan pengajuan](leave.md)
- **Laporan.** Di **Laporan presensi**, isi kode pegawai dan rentang tanggal hingga 31 hari untuk rincian. Pilih laporan harian, rekap bulanan atau perorangan untuk PDF. Isi periode dan kode bila diminta, periksa pratinjau, lalu unduh. Cek tanggal WIB, kelengkapan jam masuk/pulang, label **DOKUMEN SIMULASI** dan catatan riwayat yang belum diketahui. [Rujukan laporan](reporting.md)

## Panduan pegawai

1. Masuk dengan akun yang diberikan operator. Buka **Presensi**, pilih **Masuk** atau **Pulang**, lalu pindai QR dari operator. Izinkan kamera saat diminta. Ambil foto objek simulasi, cek pratinjau, lalu pilih **Kirim presensi**. Pastikan konfirmasi muncul. Jika koneksi terputus setelah menekan kirim, periksa riwayat dan gunakan alur coba lagi pada formulir yang sama.
2. Di halaman **Presensi**, gulir ke **Riwayat presensi** untuk memeriksa jam dan membuka bukti milik sendiri. Menu **Riwayat** menampilkan laporan kehadiran berdasarkan periode. Lakukan presensi pulang dengan QR pulang. Saat offline, tunggu koneksi kembali sebelum mengirim.
3. Buka **Pengajuan izin**, pilih jenis dan tanggal, tulis alasan singkat tanpa informasi medis atau pribadi, lalu kirim. Pantau status menunggu, disetujui, ditolak atau dibatalkan. Pengajuan yang masih menunggu dapat dibatalkan oleh pengaju.
4. Jika peramban menawarkan **Pasang aplikasi**, ikuti menu peramban. Buka dari ikon dan periksa koneksi sebelum mengisi formulir. Keluar dari akun pada perangkat bersama.

## Pemecahan masalah cepat

| Gejala | Tindakan |
|---|---|
| Halaman kosong atau layanan belum siap | Periksa dua terminal, URL yang sama dengan origin, port aplikasi dan kesehatan database disposable. Jangan mengganti URL secara coba-coba. |
| Login gagal atau MFA tidak valid | Periksa akun, waktu ponsel dan kode terbaru. Jangan mengulang cepat. Hubungi operator bila grant kedaluwarsa atau akses hilang. Jangan mereset faktor secara mandiri. |
| QR ditolak | Minta QR baru dengan jenis yang benar. Periksa jadwal, hari libur dan status pegawai. |
| Kamera tidak terbuka | Izinkan kamera pada situs yang tepat. Gunakan loopback untuk desktop atau sesi HTTPS yang telah disetujui untuk ponsel. Ikuti pilihan input QR alternatif bila tersedia. Foto tetap diperlukan untuk kiriman. |
| Presensi gagal menyimpan atau bukti 404 | Periksa sesi dan kepemilikan bukti. Minta petugas memeriksa jalur dan izin folder baru. Folder dengan ACL turunan tidak bisa dijadikan pengganti folder privat R5. |
| Laporan kosong | Periksa kode atau rentang tanggal dan pastikan ada catatan uji. Riwayat pekerjaan yang belum diketahui tidak berarti absen. |
| PWA menampilkan halaman offline | Sambungkan kembali dan pilih **Coba lagi**. Periksa apakah data benar-benar tersimpan sebelum mengulang. |

Lanjutkan ke [panduan cadangan, pemulihan dan serah terima](phase-7e-2-cadangan-dan-serah-terima.md).
