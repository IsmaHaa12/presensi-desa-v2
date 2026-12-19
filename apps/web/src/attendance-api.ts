import {
  attendanceErrors, attendanceHistorySchema, qrChallengeSchema, receiptSchema, type AttendanceEvent,
} from '@sipdes/contracts';
import { AuthRequestError, csrfToken } from './auth-api';

const translations: Record<string, string> = {
  [attendanceErrors.invalid]: 'Periksa kode QR dan isian presensi.',
  [attendanceErrors.image]: 'Foto tidak dapat dibaca. Ambil ulang foto.',
  [attendanceErrors.imageSize]: 'Ukuran foto terlalu besar. Ambil ulang foto.',
  [attendanceErrors.busy]: 'Layanan sibuk. Coba kembali sebentar.',
  [attendanceErrors.challenge]: 'QR kedaluwarsa, dicabut, atau tidak sesuai jenis presensi. Pindai QR baru.',
  [attendanceErrors.unavailable]: 'Presensi tersedia untuk akun pegawai aktif yang sudah terkait.',
  [attendanceErrors.holiday]: 'Presensi ditutup untuk tanggal kerja ini.',
  [attendanceErrors.schedule]: 'Belum ada jadwal kerja untuk hari ini.',
  [attendanceErrors.lateWindow]: 'Waktu presensi masuk sudah berakhir.',
  [attendanceErrors.missingCheckIn]: 'Catat presensi masuk sebelum presensi pulang.',
  [attendanceErrors.duplicate]: 'Presensi ini sudah tercatat. Periksa riwayat Anda.',
  [attendanceErrors.replay]: 'QR ini sudah digunakan untuk presensi Anda.',
  [attendanceErrors.idempotency]: 'Percobaan ini sudah digunakan. Periksa riwayat sebelum mengirim ulang.',
  [attendanceErrors.notFound]: 'Bukti atau catatan presensi tidak tersedia.',
};

class AttendanceRequestError extends AuthRequestError {
  constructor(status: number, readonly userMessage: string) { super(status); }
}

export function attendanceErrorText(error: unknown) {
  return error instanceof AttendanceRequestError ? error.userMessage
    : 'Koneksi atau layanan presensi terganggu. Periksa jaringan dan coba lagi.';
}

async function request(path: string, options?: RequestInit) {
  const response = await fetch('/api/attendance' + path, { ...options, credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const message = body && typeof body === 'object' && 'message' in body ? body.message : undefined;
    const translated = typeof message === 'string' && Object.hasOwn(translations, message) ? translations[message] : undefined;
    throw new AttendanceRequestError(response.status, translated ?? (
      response.status === 403 ? 'Akses presensi tidak tersedia. Muat ulang halaman bila sesi telah berubah.'
        : 'Layanan presensi tidak dapat menyelesaikan permintaan. Coba lagi.'
    ));
  }
  return response;
}

export async function makeChallenge(purpose: AttendanceEvent) {
  const response = await request('/challenges', {
    method: 'POST', body: JSON.stringify({ purpose }),
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrfToken() },
  });
  return qrChallengeSchema.parse(await response.json());
}

export async function revokeChallenge(id: string) {
  await request('/challenges/' + encodeURIComponent(id) + '/revoke', {
    method: 'PATCH', headers: { 'X-CSRF-Token': await csrfToken() },
  });
}

export async function sendAttendance(event: AttendanceEvent, token: string, photo: Blob, key: string) {
  const response = await request('/events/' + event, {
    method: 'POST', body: photo,
    signal: AbortSignal.timeout(18_000),
    headers: { 'Content-Type': 'image/jpeg', 'X-CSRF-Token': await csrfToken(), 'X-Sipdes-QR': token, 'Idempotency-Key': key },
  });
  return receiptSchema.parse(await response.json());
}

export async function attendanceHistory(page: number, signal: AbortSignal) {
  const response = await request('/history?page=' + String(page), { signal });
  return attendanceHistorySchema.parse(await response.json());
}
