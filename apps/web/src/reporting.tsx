import { useEffect, useRef, useState, type FormEvent } from 'react';
import { EmployeePageHeading } from './employee-mobile';
import { Icon } from './icons';
import { adminReportQuery, attendanceReport, ownReportQuery, reportStatuses, type AttendanceReport } from '@sipdes/contracts';

const labels: Record<AttendanceReport['days'][number]['status'], string> = {
  present: 'Hadir', late: 'Terlambat', leave: 'Izin disetujui', absent: 'Tidak hadir',
  off: 'Di luar jadwal', pending: 'Belum selesai', unknown: 'Status kerja belum pasti',
};
const clock = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
const jakartaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta', dateStyle: 'short' });
const dayLabel = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'full' });
const showTime = (value: string | null) => value ? clock.format(new Date(value)) : '—';

export function Reporting({ admin, onExpired, sessionError }: { admin: boolean; onExpired: () => void; sessionError: string }) {
  const [today] = useState(() => jakartaDate.format(new Date()));
  const [data, setData] = useState<AttendanceReport>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    inFlight.current?.abort();
    setData(undefined);
    setError('');
    const raw = Object.fromEntries(new FormData(event.currentTarget));
    const parsed = (admin ? adminReportQuery : ownReportQuery).safeParse(raw);
    if (!parsed.success) {
      setBusy(false);
      setError('Periksa tanggal dan kode pegawai. Pilih paling banyak 31 hari.');
      return;
    }
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    try {
      const response = await fetch('/api/reports/attendance/' + (admin ? 'employee' : 'mine') + '?'
        + new URLSearchParams(parsed.data), { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if (response.status === 401) { if (!controller.signal.aborted) onExpired(); return; }
      if (response.status === 404) { if (!controller.signal.aborted) setError('Pegawai untuk laporan tidak ditemukan.'); return; }
      if (!response.ok) throw new Error('Report failed');
      const result = attendanceReport.parse(await response.json());
      if (!controller.signal.aborted) setData(result);
    } catch {
      if (!controller.signal.aborted) setError('Laporan gagal dimuat. Silakan coba lagi.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <main className={admin ? 'employee-workspace leave-workspace' : 'employee-workspace leave-workspace employee-app-page'}>
    {admin ? <h1>Laporan presensi</h1> : <EmployeePageHeading title="Riwayat presensi" description="Pilih periode hingga 31 hari." />}
    <section className="leave-panel" aria-label="Filter laporan">
      {!admin && <h2>Periode</h2>}
      <form className="leave-filters" aria-busy={busy} onSubmit={(event) => void submit(event)}>
        {admin && <label>Kode pegawai<input name="employeeCode" required maxLength={40} /></label>}
        <label>Tanggal mulai<input type="date" name="from" defaultValue={today.slice(0, 8) + '01'} required /></label>
        <label>Tanggal selesai<input type="date" name="to" defaultValue={today} required /></label>
        <button disabled={busy}>Tampilkan laporan</button>
      </form>
    </section>
    {(error || sessionError) && <p role="alert" className="notice error">{error || sessionError}</p>}
    {busy && <p role="status">Memuat laporan…</p>}
    {data && <>
      <section className="leave-panel" aria-labelledby="report-person">
        <h2 id="report-person">{data.employee.name}</h2>
        <p className={admin ? undefined : 'employee-report-identity'}>{data.employee.employeeCode} · Waktu Jakarta</p>
        <dl className="report-totals" aria-label="Jumlah hari per status">
          {reportStatuses.map((status) => <div key={status} data-status={status}><dt>{labels[status]}</dt><dd>{data.counts[status]}</dd></div>)}
        </dl>
        {admin && <ul className="leave-list" aria-label="Rincian presensi harian">
          {data.days.map((day) => <li key={day.date}>
            <div><time dateTime={day.date}>{day.date}</time><strong className="status-label" data-status={day.status}>{labels[day.status]}</strong></div>
            <span>Masuk {showTime(day.checkInAt)}</span><span>Pulang {showTime(day.checkOutAt)}</span>
          </li>)}
        </ul>}
      </section>
      {!admin && <section className="employee-report-records" aria-labelledby="employee-report-records">
        <h2 id="employee-report-records">Catatan kehadiran</h2>
        <ul aria-label="Rincian presensi harian">
          {[...data.days].reverse().map((day) => <li key={day.date}>
            <span className="employee-record-icon" data-status={day.status}><Icon name="calendar" /></span>
            <div>
              <time dateTime={day.date}>{dayLabel.format(new Date(day.date + 'T00:00:00Z'))}</time>
              <strong className="status-label" data-status={day.status}>{labels[day.status]}</strong>
              <div className="employee-record-times"><span>Masuk <b>{showTime(day.checkInAt)}</b></span><span>Pulang <b>{showTime(day.checkOutAt)}</b></span></div>
            </div>
          </li>)}
        </ul>
      </section>}
    </>}
  </main>;
}
