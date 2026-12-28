# Serah terima akhir Presensi Desa V2

| Penggunaan | Keputusan |
|---|---|
| **Demo kantor desa dengan data sintetis** | **GO.** Gunakan instalasi baru yang terisolasi, folder bukti privat baru dan akun simulasi. Petugas teknis menyiapkan lingkungan dan mendampingi demo. |
| **Operasional nyata** | **NO-GO.** Produksi, kredensial nyata dan data pegawai nyata belum disetujui. Persyaratan operasional di bawah masih berlaku. |

**Baseline aplikasi** `c4a21737f978f279299959072dbdea20721aaea1`. SIPDES membantu petugas mencatat jam masuk dan pulang melalui QR, mengelola pegawai dan izin, serta meninjau riwayat dan mengunduh PDF simulasi. Administrator masuk dengan MFA. Pegawai melihat catatan dan bukti miliknya sendiri. Jam kerja dan hari libur mengikuti kebijakan WIB yang disiapkan petugas teknis.

## Hasil yang sudah diverifikasi

| Pemeriksaan | Hasil |
|---|---|
| Penerimaan fungsi | **LULUS** pada sintetik untuk login/MFA, pegawai, presensi dan bukti, izin, jadwal, laporan, navigasi dan PWA dasar. CI pada baseline mencatat 98 uji PostgreSQL, 16 alur Chromium dan 10 smoke HTTP. [Laporan 7E.1](phase-7e-1-functional-acceptance.md) · [CI baseline](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/52244135544) |
| Instalasi baru | **LULUS** pada Windows dengan cluster disposable, delapan migrasi termasuk deploy ulang, akun runtime terbatas, MFA awal, bukti privat baru, PDF, restart dan cleanup. [Laporan 7E.2](phase-7e-2-verifikasi-instalasi.md) |
| Cadangan dan pemulihan | **LULUS** pada latihan sintetis dengan lingkungan pengganti di host yang sama. Pemulihan pada host fisik pengganti, penyimpanan di luar host, pemegang kunci independen, pemilihan cadangan terbaru dan target pemulihan produksi belum terverifikasi. [Latihan pemulihan](phase-7d-r3c-coordinated-drill.md) |

Phase 7E.3 memeriksa kesesuaian panduan dengan aplikasi dan bukti yang tersedia. Panduan membedakan bukti foto di bagian **Riwayat presensi** pada halaman **Presensi**, laporan periode pada menu **Riwayat**, dan konfigurasi jadwal melalui API petugas teknis. Pengujian yang sudah lulus tidak diulang secara lokal. Kode, lockfile dan delapan migrasi tetap pada baseline. Instalasi lama dan datanya tetap dipertahankan.

## Skenario demo dan checklist akhir

Catat tanggal WIB, baseline, perangkat, penanggung jawab dan hasil setiap langkah (**LULUS**, **GAGAL** atau **BELUM DIUJI**). Gunakan akun dan foto objek simulasi. Jika langkah gagal, catat gejalanya dan hentikan alur yang bergantung pada langkah tersebut.

| Penanggung jawab | Langkah dan kriteria terima |
|---|---|
| Petugas teknis | Siapkan instalasi baru dari baseline, runtime database terbatas, delapan migrasi, rahasia demo, folder bukti privat serta jam kerja WIB melalui API. Periksa halaman masuk dan status `ready`. |
| Administrator | Masuk dengan MFA. Buka **Data pegawai**, cari pegawai contoh dan periksa akun aktif. Buka **QR presensi** dan buat QR **Masuk**. |
| Pegawai | Masuk, buka **Presensi**, pindai QR, ambil foto objek dan tekan **Kirim presensi**. Ulangi dengan QR **Pulang**. Pada bagian **Riwayat presensi**, periksa kedua jam dan buka foto bukti. |
| Pegawai dan administrator | Buat pengajuan izin pada hari kerja lain. Administrator buka **Pengajuan izin** dan putuskan. Pegawai melihat status keputusan. |
| Administrator | Buka **Laporan presensi**, pilih kode pegawai dan periode, lalu cocokkan jam dengan riwayat. Pratinjau dan unduh PDF berlabel **DOKUMEN SIMULASI**. |
| Petugas teknis dan pemilik | Tunjukkan panduan restart dan log keluar. Sepakati siapa menangani gangguan, siapa memeriksa cadangan, siapa menjaga kunci dan siapa mengesahkan pemulihan. Serahkan panduan tanpa rahasia. |

[Panduan instalasi, konfigurasi dan penggunaan](phase-7e-2-panduan-instalasi-dan-pengguna.md) · [Panduan cadangan, pemulihan dan checklist operator](phase-7e-2-cadangan-dan-serah-terima.md)

## Prasyarat sebelum operasional nyata

| Bidang | Yang masih diperlukan |
|---|---|
| Perangkat dan aksesibilitas | Ulangi uji perangkat fisik pada baseline ini, termasuk izin kamera, QR/swafoto, pemasangan dan pembaruan PWA, serta pemulihan koneksi. Hasil Android Phase 7C berasal dari baseline sebelumnya. iOS, cetak fisik A4 dan pembaca layar masih **BELUM DIUJI**. [Checklist perangkat](phase-7c-verifikasi-perangkat.md) |
| Folder bukti Windows lama | Dapatkan persetujuan cutover terpisah. Verifikasi cadangan, hentikan semua penulis, periksa ruang untuk salinan kedua, dan cocokkan inventaris berkas dengan referensi basis data. Salin hanya bukti yang sah untuk disajikan ke direktori privat baru. Verifikasi hash sebelum mengubah konfigurasi. Isolasi salinan yang terputus. Setelah ada penulisan baru, rekonsiliasi perubahan sebelum rollback. [Prosedur cutover](phase-7d-r5-security-remediation.md#operator-procedure-for-a-separately-approved-cutover) |
| Laporan produksi | **Issue #6 tetap terbuka.** Baseline mengimplementasikan interval kerja dan memiliki uji batas Jakarta. Bukti tersebut tetap harus direkonsiliasi dengan checklist Issue #6 pada peninjauan produksi. Hasil 50/100/500 pegawai sintetis tidak menggantikan persetujuan kapasitas dan pengukuran pada lingkungan tujuan. [Issue #6](https://github.com/IsmaHaa12/presensi-desa-v2/issues/6) |
| PostgreSQL | Pengecualian image Alpine khusus sintetis berakhir **19 Januari 2027 UTC**. Trixie tetap ditolak. Setelah kedaluwarsa, hentikan penggunaan yang bergantung pada pengecualian sampai image atau keputusan baru disetujui. |
| Persetujuan institusi dan perlindungan data | Pemilik institusi menetapkan tujuan pengumpulan, penanggung jawab data, hak akses, penerima laporan, ketentuan foto, retensi, penahanan/penghapusan dan penanganan insiden. Catat pemegang kunci utama dan pengganti, prosedur eskalasi serta persetujuan penggunaan data nyata. |
| Deployment dan pemulihan | Setujui topologi, HTTPS, database privat, peran operasi dan pemulihan, penyimpanan bukti, pengelolaan rahasia dan audit, serta cadangan terenkripsi di luar host. Tentukan RPO/RTO institusi, buktikan pemulihan dengan kustodian terpisah dan catat hasil sebelum mengizinkan operasi. |

**Backlog opsional:** uji tampilan saat koneksi lambat, cegah kiriman ganda dengan regresi antarmuka, dan perbaiki panduan bantuan berdasarkan pertanyaan peserta demo. Persetujuan institusi, cutover dan verifikasi fisik tetap dicatat sebagai pekerjaan operasional yang belum selesai.
