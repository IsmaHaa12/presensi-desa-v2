# Cadangan, pemulihan dan serah terima

## Cadangan yang bisa dipulihkan

Petugas teknis dan penanggung jawab data menjalankan prosedur bersama. Jalankan latihan hanya pada lingkungan sintetis. Hasil latihan pada satu komputer tidak membuktikan ketahanan saat komputer hilang atau rusak.

1. Tetapkan waktu pengambilan dan hentikan API, migrasi, penerbitan foto serta pembersih bukti. Verifikasi tidak ada penulis yang tersisa. Catat versi aplikasi, delapan migrasi, konfigurasi yang diperlukan dan peran basis data.
2. Buat dump logis PostgreSQL menggunakan akun cadangan. Ambil berkas bukti yang dirujuk pada batas waktu yang sama. Cocokkan daftar basis data dan folder dua arah, periksa panjang dan SHA-256, serta pisahkan bukti yang ditahan atau dihapus. Sertakan bahan MFA terenkripsi dan informasi versi kunci yang tepat. Catat bahan yang belum tersedia dan hentikan publikasi bila inventaris tidak lengkap.
3. Gunakan bundel terenkripsi dan verifikasi baca balik dengan manifest dan tanda terima autentik. Simpan materi kepercayaan dan kunci secara terpisah dari bundel. Bundel hanya dianggap lengkap setelah penanda selesai terverifikasi. Jangan menimpa bundel sebelumnya. Jadwal cadangan, retensi, lokasi di luar host dan pemegang kunci memerlukan keputusan institusi.
4. Pulihkan ke **cluster baru** dengan direktori bukti terpisah, akses runtime tertutup dan port loopback berbeda. Cocokkan migrasi, peran, ACL, jumlah data, referensi dan hash. Terapkan keputusan setelah titik cadangan, termasuk akun nonaktif, sesi yang dicabut, kode pemulihan yang sudah dipakai serta bukti yang dihapus atau ditahan. Buka akses hanya setelah verifikasi dan persetujuan.
5. Bila bundel rusak, tertinggal, tidak lengkap, bahan kepercayaan salah, atau kunci hilang, isolasi hasil percobaan dan pertahankan sumber. Petugas memilih ulang sumber yang disetujui dan lingkungan pemulihan bersih. Hindari mengembalikan arsip lama tanpa pemeriksaan keputusan terbaru.

Untuk latihan dengan alat yang ada, baca [prosedur pemulihan terkoordinasi](phase-7d-r3c-coordinated-drill.md) dan [rancangan cadangan](phase-7d-r3a-coordinated-recovery.md). Gunakan perintah `python -B scripts/recovery-pilot/drill.py` hanya dari checkout dan engine yang disetujui. Harness tidak menerima target basis data manual dan menggunakan akun serta bahan escrow sintetis sendiri. Periksa hasil cleanup. Jangan mengirim bundel, hash autentikasi, kunci, PIN verifikasi atau foto ke tiket serah terima. Target RPO 24 jam dan RTO 8 jam masih usulan.

## Checklist demo dan serah terima

Isi **LULUS**, **GAGAL**, atau **BELUM DIUJI**, beserta tanggal WIB, baseline, perangkat dan nama penanggung jawab. Gunakan bukti tersensor.

| Penanggung jawab | Langkah | Hasil yang diperiksa |
|---|---|---|
| Petugas teknis | Tunjukkan bahwa demo memakai cluster, akun, folder bukti dan port yang terpisah. Mulai layanan dan buka halaman masuk. | Delapan migrasi selesai, API `ready`, UI dapat dibuka, lingkungan lama tidak dipakai. |
| Petugas teknis dan operator | Petugas menyiapkan jadwal WIB melalui API kebijakan. Operator masuk dengan MFA, cari atau buat pegawai contoh, lalu tampilkan QR masuk. | Jadwal aktif, MFA wajib, pegawai ditemukan, QR bertipe dan berumur sesuai tampilan. |
| Pegawai | Masuk, pindai QR, ambil foto objek simulasi, kirim presensi, lalu buka riwayat dan bukti. Ulangi dengan QR pulang. | Satu catatan untuk hari yang sama, kedua jam terlihat, bukti milik sendiri dapat dibuka. |
| Pegawai dan operator | Ajukan izin sintetis di hari lain, lalu operator putuskan. | Pegawai melihat status akhir dan catatan yang diizinkan. |
| Operator | Tampilkan laporan tanggal uji, pratinjau dan unduh PDF simulasi. | Nilai cocok dengan riwayat dan label simulasi terlihat. |
| Petugas teknis | Hentikan dan mulai ulang API dan web. Setelah demo, keluar dan hentikan lingkungan. | Riwayat masih ada setelah restart, logout berfungsi, hanya sumber daya demo yang dibersihkan. |
| Pemilik dan petugas | Tentukan petugas pendukung, lokasi panduan, cara melaporkan masalah dan siapa yang menyetujui pemulihan. | Daftar kontak tersedia tanpa rahasia. Bukti demo dan keputusan yang belum selesai tercatat. |

**Masih perlu verifikasi fisik:** pemasangan dan pembaruan PWA di perangkat tujuan, izin kamera pada perangkat fisik saat ini, iOS, cetak A4, dan pembaca layar. Gunakan [checklist perangkat](phase-7c-verifikasi-perangkat.md). Issue #6 tetap terbuka. Produksi, kredensial nyata dan data pegawai nyata tetap **NO-GO**.
