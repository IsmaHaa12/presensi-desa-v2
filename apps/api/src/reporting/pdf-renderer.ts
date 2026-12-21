import { UnprocessableEntityException } from '@nestjs/common';
import { jsPDF } from 'jspdf';
import { setImmediate } from 'node:timers/promises';
import { reportErrors } from '@sipdes/contracts';
import type { PdfDay, PdfMonth, PdfSnapshot } from './pdf-data.js';

export const maxPdfBytes = 2 * 1024 * 1024;
const maxPages = 32;
const left = 15;
const width = 180;
const bodyBottom = 278;
const lineHeight = 3.9;
const institutionalLetterhead = ['PEMERINTAH KABUPATEN KEBUMEN', 'KECAMATAN AYAH', 'DESA PASIR'];
const statusLabels = {
  present: 'Tepat waktu', late: 'Terlambat', leave: 'Izin disetujui',
  absent: 'Tidak hadir', off: 'Di luar kewajiban', pending: 'Belum selesai', unknown: 'Belum pasti',
};
const titles = { daily: 'Laporan Presensi Harian', monthly: 'Rekap Presensi Bulanan', individual: 'Laporan Presensi Perorangan' };
const longDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'long', timeZone: 'Asia/Jakarta' });
const fullDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone: 'Asia/Jakarta' });
const monthTitle = new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
const time = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
const number = new Intl.NumberFormat('id-ID');
const asDate = (day: string) => new Date(day + 'T00:00:00Z');
const checkTime = (value: string | null) => value ? time.format(new Date(value)) : '—';
const safeText = (value: string) => {
  const text = value.normalize('NFC');
  // The approved font is Helvetica/WinAnsi. Reject unsupported real glyphs rather than replacing a name.
  if (!/^[\x20-\x7e\xa0-\xff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u2013\u2014\u2018-\u201e\u2022\u2026\u20ac]*$/u.test(text)) {
    throw new UnprocessableEntityException(reportErrors.limit);
  }
  return text;
};

type Table = { columns: string[]; widths: number[]; rows: string[][]; summary?: string[]; totals?: string[]; signatures?: number[] };
const monthCell = (n: number, unresolved: number) => n || !unresolved ? number.format(n) : '—';
function monthCells(row: PdfMonth) {
  const notes = [
    row.unknown && 'BP ' + number.format(row.unknown), row.off && 'LJ ' + number.format(row.off),
    row.pending && 'BS ' + number.format(row.pending), row.unresolved && 'IV ' + number.format(row.unresolved),
    row.missingCheckout && 'PP ' + number.format(row.missingCheckout),
  ].filter(Boolean).join(' · ');
  return [number.format(row.hadir), ...[row.izin, row.sakit, row.cuti, row.dinas].map((n) => monthCell(n, row.unresolved)),
    row.assessed > 0 ? number.format(row.absent) : '—', notes || '—'];
}
function dayStatus(row: PdfDay) {
  return statusLabels[row.status] + (row.checkInAt && !row.checkOutAt ? '\nPulang belum tercatat' : '');
}
function tableFor(snapshot: PdfSnapshot): Table {
  if (snapshot.kind === 'monthly') {
    const counts = { hadir: 0, izin: 0, sakit: 0, cuti: 0, dinas: 0, absent: 0, assessed: 0,
      unknown: 0, off: 0, pending: 0, unresolved: 0, missingCheckout: 0 };
    for (const row of snapshot.rows) for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] += row[key];
    return {
      columns: ['No.', 'Nama', 'Jabatan', 'Hadir', 'Ijin', 'Sakit', 'Cuti', 'Dinas', 'TK', 'Ket.'],
      widths: [5, 20, 17, 7, 7, 7, 7, 7, 6, 17],
      rows: snapshot.rows.map((row, i) => [String(i + 1), safeText(row.name), safeText(row.position || '—'), ...monthCells(row)]),
      totals: ['Total terverifikasi', '', '', ...monthCells({ name: '', employeeCode: '', position: '', ...counts })],
    };
  }
  const summary = Object.entries(statusLabels).map(([status, label]) =>
    label + '\n' + number.format(snapshot.rows.filter((row) => row.status === status).length));
  if (snapshot.kind === 'individual') return {
    columns: ['Tanggal', 'Masuk', 'Pulang', 'Status'], widths: [35, 16, 16, 33], summary,
    rows: snapshot.rows.map((row) => [longDate.format(asDate(row.date)), checkTime(row.checkInAt), checkTime(row.checkOutAt), dayStatus(row)]),
  };
  return {
    columns: ['No.', 'Nama', 'Jabatan', 'Waktu\nMasuk', 'Tanda\nTangan', 'Waktu\nPulang', 'Tanda\nTangan', 'Keterangan'],
    widths: [5, 17, 15, 10, 11, 10, 11, 21], summary, signatures: [4, 6],
    rows: snapshot.rows.map((row, i) => [String(i + 1), safeText(row.name), safeText(row.position || '—'),
      checkTime(row.checkInAt), '', checkTime(row.checkOutAt), '', dayStatus(row)]),
  };
}

export async function renderAttendancePdf(snapshot: PdfSnapshot, signal: AbortSignal) {
  const pdf = new jsPDF({ format: 'a4', unit: 'mm', compress: true, putOnlyUsedFonts: true });
  const table = tableFor(snapshot);
  pdf.setProperties({ title: titles[snapshot.kind] + ' - DOKUMEN SIMULASI', subject: 'Presensi Desa Pasir' });
  const dateLabel = snapshot.kind === 'daily' ? fullDate.format(asDate(snapshot.from))
    : (snapshot.kind === 'monthly' ? monthTitle.format(asDate(snapshot.from)) + ' · ' : '') +
      longDate.format(asDate(snapshot.from)) + ' – ' + longDate.format(asDate(snapshot.to));
  const person = snapshot.kind === 'individual' ? snapshot.rows[0] : undefined;
  const employeeDays = snapshot.total * (Math.round((+asDate(snapshot.to) - +asDate(snapshot.from)) / 86_400_000) + 1);
  const context = person ? safeText(person.name) + ' · Kode ' + person.employeeCode
    : number.format(snapshot.total) + ' pegawai' + (snapshot.kind === 'monthly' ? ' · ' + number.format(employeeDays) + ' hari-pegawai' : '');
  const widths = table.widths.map((scale) => scale * width / 100);
  const font = (size: number, bold = false) => pdf.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size).setTextColor('#202020');
  const breakLines = (cells: string[], sizes: number[], size: number, bold = false) => {
    font(size, bold);
    return cells.map((cell, i) => pdf.splitTextToSize(cell, sizes[i] - 2.6) as string[]);
  };
  const measure = (lines: string[][], min: number) => Math.max(min, Math.max(...lines.map((cell) => cell.length)) * lineHeight + 2.5);
  let y = 0;
  function draw(lines: string[][], height: number, size: number, options: { shaded?: boolean; header?: boolean; total?: boolean } = {}) {
    if (options.shaded) pdf.setFillColor('#e9e9e9').rect(left, y, width, height, 'F');
    let x = left;
    for (let i = 0; i < lines.length; i++) {
      font(size, Boolean(options.header || options.total || i === (snapshot.kind === 'individual' ? 0 : 1)));
      if (lines[i].join('').length) pdf.text(lines[i], x + 1.3, y + 1.4, { baseline: 'top', lineHeightFactor: lineHeight * 72 / 25.4 / size });
      if (!options.header && table.signatures?.includes(i)) {
        pdf.setDrawColor(178).setLineWidth(.18).line(x, y, x, y + height).line(x + widths[i], y, x + widths[i], y + height);
      }
      x += widths[i];
    }
    y += height;
    pdf.setDrawColor(options.header ? 110 : 182).setLineWidth(.18).line(left, y, left + width, y);
  }
  const headers = breakLines(table.columns, widths, 8.1, true);
  function startPage(first: boolean) {
    if (!first) {
      if (pdf.getNumberOfPages() >= maxPages) throw new UnprocessableEntityException(reportErrors.limit);
      pdf.addPage();
    }
    pdf.setDrawColor(145).setLineWidth(.2).setLineDashPattern([1, 1], 0).rect(left, 12, 19, 19).setLineDashPattern([], 0);
    institutionalLetterhead.forEach((label, i) => {
      font(i === 2 ? 15 : 10.4, true).text(label, 105, 16 + 4.7 * i, { align: 'center' });
    });
    pdf.setDrawColor(100).rect(167, 16, 28, 11);
    font(7.7, true).text(['DOKUMEN', 'SIMULASI'], 181, 20, { align: 'center' });
    pdf.setDrawColor(34).setLineWidth(.55).line(left, 34, 195, 34);
    font(20, true).text(titles[snapshot.kind], left, 45);
    font(10.5).text(dateLabel + ' · WIB', left, 52);
    const contextLines = font(9.3).splitTextToSize((first ? '' : 'Lanjutan · ') + context, width) as string[];
    pdf.text(contextLines, left, 58);
    y = 63 + (contextLines.length - 1) * 4;
    if (first && table.summary) {
      const sizes = table.summary.map(() => width / table.summary!.length);
      const labels = breakLines(table.summary, sizes, 7.7);
      pdf.setFillColor('#f4f4f4').setDrawColor(170).setLineWidth(.18).rect(left, y, width, 14, 'FD');
      let x = left;
      labels.forEach((cell, i) => {
        font(7.7).text(cell.slice(0, -1), x + 1.3, y + 3.6);
        font(13, true).text(cell.at(-1)!, x + 1.3, y + 11);
        if (i > 0) pdf.line(x, y, x, y + 14);
        x += sizes[i];
      });
      y += 19;
    }
    draw(headers, measure(headers, 7), 8.1, { shaded: true, header: true });
  }

  const monthly = snapshot.kind === 'monthly';
  const closingHeight = monthly ? 47 : 35;
  const rowSize = 8.9;
  const monthlyTotal = table.totals && [
    ['Total terverifikasi'], ...breakLines(table.totals.slice(3), widths.slice(3), 8.1, true),
  ];
  const totalHeight = monthlyTotal ? measure(monthlyTotal, 7) : 0;
  startPage(true);
  if (!table.rows.length) {
    font(9.3).text('Tidak ada pegawai dalam cakupan laporan.', left + 1.4, y + 6);
    y += 11;
  }
  for (const [index, row] of table.rows.entries()) {
    if (index % 16 === 0) {
      await setImmediate();
      signal.throwIfAborted();
    }
    const lines = row.map((cell, i) => {
      font(rowSize, i === (snapshot.kind === 'individual' ? 0 : 1));
      return pdf.splitTextToSize(cell, widths[i] - 2.6) as string[];
    });
    const height = measure(lines, snapshot.kind === 'daily' ? 7.2 : monthly ? 6.65 : 6.4);
    const reserve = index === table.rows.length - 1 ? closingHeight + totalHeight : monthly ? 6 : 0;
    if (y + height + reserve > bodyBottom) {
      if (monthly) legend(pdf, y + 4);
      startPage(false);
    }
    if (y + height + reserve > bodyBottom) throw new UnprocessableEntityException(reportErrors.limit);
    draw(lines, height, rowSize);
  }
  if (monthlyTotal) {
    pdf.setFillColor('#e9e9e9').rect(left, y, width, totalHeight, 'F');
    let x = left;
    monthlyTotal.forEach((lines, index) => {
      font(8.1, true).text(lines, x + 1.3, y + 1.4, { baseline: 'top', lineHeightFactor: lineHeight * 72 / 25.4 / 8.1 });
      x += index === 0 ? widths[0] + widths[1] + widths[2] : widths[index + 2];
    });
    y += totalHeight;
    legend(pdf, y + 4);
    y += 10;
  }
  const note = monthly
    ? 'Hadir mencakup waktu masuk tepat waktu dan terlambat. PP adalah bagian dari Hadir. — berarti tak dapat ditetapkan. BP bukan TK. IV belum dialokasikan; angka izin yang tampil berasal dari kategori terverifikasi.'
    : 'Belum pasti menandai status kerja historis yang belum terverifikasi. Tanda — berarti waktu belum tercatat. Waktu pulang yang belum tercatat tidak mengubah status ketepatan waktu.';
  font(10, true).text('Catatan', left, y + 6).text('Ruang pengesahan', 137, y + 6);
  font(8.15).text(pdf.splitTextToSize(note, 112), left, y + 11);
  pdf.text('Pejabat yang berwenang', 137, y + 11);
  pdf.setDrawColor(115).line(137, y + 24, 195, y + 24);
  pdf.text('Nama dan jabatan diisi setelah verifikasi.', 137, y + 28);
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page).setDrawColor(136).setLineWidth(.18).line(left, 282, 195, 282);
    font(8).text('Data sintetis. Tidak berlaku sebagai dokumen resmi.', left, 287);
    pdf.text('Halaman ' + page + ' dari ' + pages, 195, 287, { align: 'right' });
  }
  signal.throwIfAborted();
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  if (bytes.length > maxPdfBytes) throw new UnprocessableEntityException(reportErrors.limit);
  signal.throwIfAborted();
  return bytes;
}

function legend(pdf: jsPDF, y: number) {
  pdf.setFont('helvetica', 'normal').setFontSize(7.7).setTextColor(40)
    .text('Ket. BP Belum pasti · LJ Di luar kewajiban · BS Belum selesai · IV Izin perlu verifikasi · PP Pulang belum tercatat.',
      left, y);
}
