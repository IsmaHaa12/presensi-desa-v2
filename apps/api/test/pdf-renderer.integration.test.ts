import { inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import type { PdfDay, PdfSnapshot } from '../src/reporting/pdf-data.js';
import { maxPdfBytes, renderAttendancePdf } from '../src/reporting/pdf-renderer.js';

function pages(bytes: Buffer) {
  const source = bytes.toString('latin1');
  const streams = Array.from(source.matchAll(/\/Length \d+\n\/Filter \/FlateDecode\n>>\nstream\n([\s\S]*?)\nendstream/g),
    (match) => inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
  expect(streams.length).toBe(source.match(/\/Type \/Page\b/g)?.length);
  const media = Array.from(source.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g));
  expect(media).toHaveLength(streams.length);
  for (const [, w, h] of media) {
    expect(Number(w)).toBeCloseTo(595.28);
    expect(Number(h)).toBeCloseTo(841.89);
  }
  return streams.map((stream, index) => {
    const text = Array.from(stream.matchAll(/\(((?:\\.|[^()])*)\) Tj/g), (match) => match[1]).join(' ');
    expect(text).toContain('PEMERINTAH KABUPATEN KEBUMEN');
    expect(text).toContain('KECAMATAN AYAH');
    expect(text).toContain('DESA PASIR');
    expect(text).toContain('DOKUMEN SIMULASI');
    expect(text).toContain('Halaman ' + (index + 1) + ' dari ' + streams.length);
    const baselines = Array.from(stream.matchAll(/[-\d.]+ ([-\d.]+) Td/g), (match) => Number(match[1])).filter((y) => y > 0);
    expect(baselines.length).toBeGreaterThan(0);
    expect(baselines.filter((y) => y < 15 * 72 / 25.4)).toHaveLength(2);
    expect(baselines.every((y) => y >= 9 * 72 / 25.4 && y <= 290 * 72 / 25.4)).toBe(true);
    return text;
  });
}

const date = '2024-02-29';
const signal = new AbortController().signal;
const period = { from: date, to: date, generatedAt: new Date(date), total: 1 };
const day: PdfDay = {
  name: 'Pegawai Sintetis', position: 'Jabatan simulasi', employeeCode: 'SIM-1',
  date, checkInAt: '2024-02-28T17:02:00.000Z', checkOutAt: null, status: 'late',
};

it('renders 500 long daily rows on A4 with repeated headers and clear footers', async () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    ...day, name: 'SINTETIS' + (i + 1) + (i % 50 === 49 ? ' Pegawai dengan Nama Panjang untuk Simulasi Pengujian Halaman' : ''),
  }));
  const bytes = await renderAttendancePdf({ ...period, kind: 'daily', total: rows.length, rows }, signal);
  const text = pages(bytes);
  expect(bytes.length).toBeLessThan(maxPdfBytes);
  expect(text.length).toBeGreaterThan(1);
  expect(text.length).toBeLessThanOrEqual(32);
  for (const page of text) expect(page).toContain('Waktu Masuk Tanda Tangan Waktu Pulang Tanda Tangan Keterangan');
  expect(text.at(-1)).toContain('SINTETIS500');
  expect(text.at(-1)).toContain('Ruang pengesahan');
  expect(text[0]).toContain('00.02');
  expect(text[0]).toContain('Terlambat Pulang belum');
});

it('renders monthly exception counts and preserves individual and empty headers', async () => {
  const monthly: PdfSnapshot = { ...period, from: '2024-02-01', kind: 'monthly', rows: [{
    name: day.name, position: day.position, employeeCode: day.employeeCode, hadir: 4,
    izin: 1, sakit: 0, cuti: 0, dinas: 0, absent: 2, assessed: 3, unknown: 2, off: 18, pending: 0, unresolved: 2, missingCheckout: 3,
  }] };
  const monthText = pages(await renderAttendancePdf(monthly, signal))[0];
  expect(monthText).toContain('Hadir Ijin Sakit Cuti Dinas TK Ket.');
  expect(monthText).toContain('Total terverifikasi');
  expect(monthText).toContain('BP 2');
  expect(monthText).toContain('IV 2');
  expect(monthText).toContain('PP 3');
  const individual = pages(await renderAttendancePdf({ ...period, kind: 'individual', rows: [day] }, signal))[0];
  expect(individual).toContain('Tanggal Masuk Pulang Status');
  expect(individual).toContain(day.employeeCode);
  const empty = pages(await renderAttendancePdf({ ...period, kind: 'daily', total: 0, rows: [] }, signal))[0];
  expect(empty).toContain('Tidak ada pegawai dalam cakupan laporan.');
});
