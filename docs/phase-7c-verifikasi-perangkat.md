# Phase 7C — Verifikasi perangkat fisik dan aksesibilitas

Baseline `d9b79dfa964deb5846bc101e61ccc4d842b4639e`. Gunakan data dan akun sintetis. Hasil Android pada penutupan sesi dicatat terpisah dari matriks dan bukti otomatis.

## Persiapan dan persetujuan

Gunakan jaringan privat tepercaya dengan IP tetap selama uji. HTTPS diperlukan untuk kamera dan service worker pada ponsel. Hanya Vite Preview menerima koneksi LAN pada satu IPv4 privat, TCP 8443, dari alamat perangkat yang disetujui. API tetap di `127.0.0.1:3000` dan PostgreSQL di `127.0.0.1:55432`. Gunakan URL HTTPS yang sama pada semua perangkat. [MDN secure contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts) · [Vite Preview](https://vite.dev/config/preview-options)

**Persetujuan pemilik diperlukan sebelum mengaktifkan LAN, memasang sertifikat, mengubah firewall, atau mengubah konfigurasi host.** Gunakan sertifikat server berumur pendek dengan SAN IP LAN yang tepat, ditandatangani CA uji khusus. Simpan PFX server dan kunci CA secara privat di luar direktori web. Hanya sertifikat CA publik yang dipindahkan ke perangkat uji. Cocokkan sidik jari melalui saluran terpisah sebelum mempercayainya. Batasi aturan firewall sementara pada profil hotspot yang disetujui, satu IP lokal, TCP 8443, dan IP perangkat uji. Gunakan hotspot pribadi. Hindari jaringan bersama, penerusan port internet, dan pengabaian peringatan sertifikat. [Kepercayaan sertifikat iOS](https://support.apple.com/en-us/102390) · [Pengelolaan sertifikat Android](https://support.google.com/pixelphone/answer/2844832)

## Aktivasi setelah persetujuan

Untuk sesi hotspot Public yang telah disetujui, gunakan helper firewall lokal `.local/phase-7c/Set-PhoneFirewall.ps1` dari PowerShell administrator. Helper menambahkan hanya aturan sesi Phase 7C dan memeriksa kebijakan efektif sebelum preview boleh berjalan. Gunakan `.local/phase-7c/Start-PhonePreview.ps1` untuk memulai preview setelah API aman siap. Jika firewall belum terverifikasi, jangan membuka listener. Saat selesai, hentikan preview dan API uji terlebih dahulu, lalu jalankan helper firewall dengan `-Remove` dari PowerShell administrator untuk menghapus hanya kedua aturan sesi. Profil hotspot tetap Public.

1. Pastikan DB lokal dan direktori bukti hanya berisi data sintetis. Siapkan pegawai uji, administrator yang sudah terdaftar MFA, jadwal kerja Jakarta, dan objek sintetis untuk foto. Hindari memotret orang. Gunakan URL peran runtime lokal yang sudah disiapkan. Hentikan API lama secara normal. Jalankan `pnpm.cmd build` jika build baseline belum tersedia. Tunda bila schema atau akun belum siap.
2. Di terminal pertama, jalankan launcher dengan IP host yang disetujui. Masukkan URL DB pada prompt privat. Launcher membaca kunci DPAPI yang sudah ada, menggunakan konfigurasi cookie HTTPS dan CSRF aplikasi, dan tidak mengganti pendaftaran MFA.

   ```powershell
   .\scripts\start-device-test-api.ps1 -LanIPv4 192.168.1.20 -ConfirmSynthetic
   ```

3. Di terminal kedua, ganti contoh alamat host, IP perangkat uji dan lokasi PFX. Jalankan tanpa debug atau transkrip terminal.

   ```powershell
   $env:SIPDES_DEVICE_HOST = '192.168.1.20'
   $env:SIPDES_DEVICE_PEERS = '192.168.1.31,192.168.1.32'
   $env:SIPDES_DEVICE_PFX = 'D:\private-test\sipdes-device.pfx'
   $secret = Read-Host 'Frasa sandi PFX' -AsSecureString
   $handle = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
   try {
       $env:SIPDES_DEVICE_PFX_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($handle)
       pnpm.cmd --filter @sipdes/web exec vite preview --config vite.device-preview.config.ts --outDir ../../.local/phase-7c/web-preview
   } finally {
       [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($handle)
       $secret.Dispose()
       Remove-Item Env:SIPDES_DEVICE_PFX_PASSWORD -ErrorAction SilentlyContinue
   }
   ```

   Sebelum menjalankan preview, salin isi `apps/web/dist` ke direktori uji baru `.local/phase-7c/web-preview`. Untuk M03, setelah worker awal aktif, ubah hanya angka versi cache di `sw.js` pada salinan uji tersebut (misalnya `v1` menjadi `v2`). Aset publik dan nilai integritasnya tetap sama. Simpan URL dan sertifikat yang sama. Gunakan pemeriksaan pembaruan service worker di DevTools bila browser belum memeriksa otomatis. Hindari opsi yang memaksa aktivasi.

4. Buka `https://<ip-host>:8443` tanpa peringatan sertifikat. Periksa `/api/health/ready` melalui HTTPS, `window.isSecureContext`, registrasi service worker, dan penolakan dari perangkat di luar daftar. Pastikan API dan DB masih di loopback. Proxy membuat pembatasan berbasis IP API melihat alamat loopback bersama. Jangan gunakan sesi ini untuk mengukur pembatasan per perangkat.
5. Setelah uji, keluar dari kedua akun, tutup tab dan PWA, lalu hentikan kedua proses dengan Ctrl+C. Cabut aturan firewall sementara dan kepercayaan CA uji. Bersihkan hanya data situs dan unduhan sintetis dari profil uji. Gunakan kembali launcher loopback biasa. Pertahankan volume, cadangan, dan konfigurasi MFA.

## Matriks uji manual

Gunakan Windows Chrome atau Edge dengan NVDA, Android Chrome dengan TalkBack, dan iPhone Safari dengan VoiceOver bila tersedia. Ulangi uji PWA dan kamera dalam mode browser dan terpasang. Tandai **Lulus** jika kriteria teramati, **Gagal** jika hasil berbeda, atau **Terblokir** jika perangkat, printer, izin, atau fixture tidak tersedia.

| ID | Langkah | Kriteria lulus |
| --- | --- | --- |
| M01 | Masuk sebagai admin dan pegawai. Coba OTP salah, lalu kode baru yang valid. Keluar dan tekan Back. | MFA wajib untuk admin. Pegawai tidak dapat membuka ruang admin. Setelah keluar, sesi ditolak dan data akun tidak muncul kembali. |
| M02 | Pasang PWA, tutup browser, lalu buka melalui ikon. | Ikon dan label benar, aplikasi terbuka mandiri, dan area aman layar tidak menutup navigasi. |
| M03 | Sajikan versi worker kedua dari salinan build uji dengan versi cache publik berbeda saat halaman versi pertama terbuka. Navigasi ulang online, lalu tutup semua tab dan jendela PWA dan buka kembali. | Pembaruan menunggu selama klien lama terbuka, tidak memaksa form memuat ulang, lalu aktif setelah semua klien ditutup. Tandai Terblokir bila build kedua belum disiapkan. |
| M04 | Tolak lalu izinkan kamera. Pindai QR masuk/pulang dari layar lain, uji QR kedaluwarsa, ambil foto objek sintetis, lalu batalkan atau tutup kamera. | Izin kontekstual, penolakan jelas, QR valid terbaca dan yang kedaluwarsa ditolak. Pratinjau tampil dan indikator kamera padam ketika ditutup. |
| M05 | Cek konfirmasi dan riwayat presensi. Ajukan izin pada hari lain, putuskan sebagai admin, lalu periksa hasil sebagai pegawai. | Presensi tercatat sekali dengan waktu WIB. Status izin sesuai keputusan, dan akses pegawai terbatas pada catatannya sendiri. |
| M06 | Putus jaringan saat presensi atau laporan terbuka. Muat ulang, coba mengirim, lalu sambungkan kembali. | Layar offline hanya berisi informasi publik, kamera berhenti, tidak ada kiriman antre atau terulang, dan sesi diperiksa ulang. Cache Storage hanya berisi empat aset publik. |
| M07 | Pratinjau dan unduh PDF harian, bulanan dan perorangan. Cetak masing-masing pada A4. | Tabel, judul ulang, footer, label simulasi dan tanda tangan kosong terbaca tanpa terpotong. Ketidakpastian dipisahkan dari TK. Tidak ada foto atau alasan izin privat. |
| M08 | Gunakan Tab, Shift+Tab, Enter, Spasi dan Escape. Uji zoom 200% dan orientasi ponsel. | Fokus terlihat dan berurutan. Tautan lewati navigasi bekerja. Dialog mengelola dan mengembalikan fokus. Kontrol tetap dapat dijangkau tanpa tertutup navigasi bawah. |
| M09 | Ukur kontras dan sasaran sentuh. | Teks normal minimal 4,5:1, teks besar 3:1, dan komponen penting 3:1. Sasaran minimal 24×24 piksel CSS atau memenuhi aturan jarak. Status tidak bergantung pada warna. [WCAG 2.2](https://www.w3.org/TR/WCAG22/) |
| M10 | Dengan pembaca layar, periksa nama kontrol, judul, pesan kesalahan, status, dialog, dan urutan baca ketiga PDF. | Makna dan urutan dapat dipahami. Catat kegagalan PDF sebagai temuan. PDF saat ini belum bertag. |

Catat ID uji, model perangkat, versi OS dan browser, mode browser/PWA, pembaca layar, waktu WIB, status, hasil aktual dan bukti tersensor. Jangan lampirkan kata sandi, OTP, QR aktif, token, cookie, isi bukti, atau data pribadi.

## Hasil penutupan sesi Android

| Status | Bukti |
| --- | --- |
| Dikonfirmasi pemilik | Akses HTTPS melalui Android, login pegawai, MFA administrator, pemasangan PWA, pemindaian QR, pengambilan swafoto, alur presensi dan izin, pratinjau dan unduhan PDF, serta alur offline dan sambung kembali. |
| Dikonfirmasi server | Soket ponsel memakai IPv4 `10.47.180.97`, sesuai daftar akses. HTTP/2 masuk dengan `:authority` yang benar tanpa header `Host`. Keputusan gerbang akses adalah diizinkan. |
| Pembersihan terverifikasi | Kedua proses uji dihentikan, TCP 8443 ditutup, dan kedua aturan firewall sementara dihapus. Profil Wi-Fi tetap Public dan aturan yang sudah ada tetap berlaku. Pemilik mengonfirmasi CA uji **SIPDES Phase 7C Temporary Test CA** telah dihapus dari ponsel Android. |
| Belum dikonfirmasi | Cetak fisik A4, pembaca layar, uji aksesibilitas fisik lainnya, perangkat iOS, dan rincian skenario yang tidak dilaporkan secara terpisah seperti pembaruan PWA, penolakan izin kamera, atau verifikasi setiap format PDF pada ponsel. |

HTTP/2 sempat ditolak oleh pemeriksaan `Host` di preview sebelum permintaan mencapai API. Preview kini memeriksa `:authority` untuk HTTP/2 dan `Host` untuk HTTP/1.1. Header yang bertentangan ditolak. Sumber dibaca dari soket dan alamat IPv4 yang terpetakan ke IPv6 dinormalisasi. Header forwarded tidak memengaruhi keputusan akses. Diagnostik opsional dibatasi pada 16 kombinasi dan mencatat hanya metadata koneksi yang diperlukan. Jangan bagikan log mentah.

Pada saat uji, kedua aturan Public aktif hanya pada IP laptop, antarmuka Wi-Fi, dan TCP 8443. Aturan izin mencakup proses Node dan IP ponsel yang disetujui. Aturan blok mencakup sumber IPv4 lain. API dan PostgreSQL SIPDES tetap di loopback. Seluruh bahan TLS, paket cadangan privat di D:, dan log disimpan di direktori lokal yang diabaikan Git. Migrasi aditif diterapkan setelah verifikasi cadangan. Tujuh migrasi siap tanpa drift dan pemeriksaan migrasi tidak menemukan perubahan data pegawai, akun, presensi, izin, ataupun MFA.

Untuk mencabut kepercayaan di Android, buka **Keamanan dan privasi → Pengaturan keamanan lainnya → Enkripsi dan kredensial → Kredensial pengguna**. Pilih dan hapus hanya CA **SIPDES Phase 7C Temporary Test CA**. Nama menu berbeda menurut perangkat. Jangan gunakan opsi menghapus semua kredensial. [Panduan Android](https://support.google.com/pixelphone/answer/2844832)

## Bukti otomatis

CI baseline lulus 97 pemeriksaan Vitest, 16 uji Chromium dan 10 pemeriksaan HTTP. Bukti otomatis mencakup kamera sintetis, PWA, dan unduhan PDF. Uji preview Phase 7C memeriksa otoritas HTTP/2, Host HTTP/1.1, alamat terpetakan, penolakan peer lain dan pengabaian header forwarded. Uji HTTPS langsung memakai sertifikat terverifikasi dan memeriksa halaman awal, service worker, kesiapan, cookie CSRF aman, serta penolakan laporan tanpa sesi. [CI baseline](https://github.com/IsmaHaa12/presensi-desa-v2/actions/runs/50732663964)

Issue #6 tetap terbuka. Produksi, kredensial nyata, dan data pegawai nyata tetap **NO-GO**. [Production readiness issue #6](https://github.com/IsmaHaa12/presensi-desa-v2/issues/6)
