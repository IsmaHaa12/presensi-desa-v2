import { useEffect, useRef, useState, type FormEvent } from 'react';
import { EmployeePageHeading } from './employee-mobile';
import { Icon } from './icons';
import { AuthRequestError } from './auth-api';
import { employeeErrorText, listEmployees } from './employee-api';
import { AdminPageHeading } from './workspace';
import { PdfReportPanel } from './pdf-report';
import {
  adminReportQuery, attendanceReport, ownReportQuery, reportStatuses, type AttendanceReport, type EmployeePage,
} from '@sipdes/contracts';

const labels: Record<AttendanceReport['days'][number]['status'], string> = {
  present: 'Hadir', late: 'Terlambat', leave: 'Izin disetujui', absent: 'Tidak hadir',
  off: 'Di luar kewajiban', pending: 'Belum selesai', unknown: 'Status kerja belum pasti',
};
const clock = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
const jakartaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta', dateStyle: 'short' });
const dayLabel = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'full' });
const showTime = (value: string | null) => value ? clock.format(new Date(value)) : '—';

function ReportEmployeeLookup({ onChoose, onExpired, pdf = false }: { onChoose: (code: string) => void; onExpired: () => void; pdf?: boolean }) {
  const [result, setResult] = useState<EmployeePage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const details = useRef<HTMLDetailsElement>(null);
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = String(new FormData(event.currentTarget).get('q') ?? '').trim();
    if (!q || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setResult(undefined);
    setError('');
    try {
      const employees = await listEmployees({ q, status: 'all', page: 1, pageSize: 6 }, controller.signal);
      if (!controller.signal.aborted) setResult(employees);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof AuthRequestError && failure.status === 401) onExpired();
      else setError(employeeErrorText(failure));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = null;
    }
  }

  return <details ref={details} className="admin-report-lookup">
    <summary>{pdf ? 'Cari kode pegawai PDF' : 'Cari kode pegawai'}</summary>
    <form role="search" aria-label={pdf ? 'Cari pegawai untuk PDF' : 'Cari pegawai untuk laporan'} aria-busy={busy} onSubmit={(event) => void search(event)}>
      <label>Nama atau nomor pegawai<input name="q" type="search" required maxLength={80} /></label>
      <button className="secondary" disabled={busy}>Cari</button>
    </form>
    {busy && <p role="status">Mencari pegawai…</p>}
    {error && <p role="alert" className="notice error">{error}</p>}
    {result && (result.items.length ? <ul aria-label="Hasil pencarian pegawai">
      {result.items.map(({ id, name, employeeCode }) => <li key={id}>
        <button type="button" className="secondary" onClick={() => {
          if (details.current) details.current.open = false;
          onChoose(employeeCode);
        }}><strong>{name}</strong><span>{employeeCode}</span></button>
      </li>)}
    </ul> : <p role="status">Pegawai tidak ditemukan.</p>)}
    {result && result.total > result.items.length && <p>Persempit pencarian untuk menemukan pegawai lainnya.</p>}
  </details>;
}

function AdminReportRecords({ days }: { days: AttendanceReport['days'] }) {
  return <section className="leave-panel admin-report-records" aria-labelledby="admin-report-records">
    <h2 id="admin-report-records">Catatan kehadiran</h2>
    {days.length ? <table className="admin-data-table" aria-label="Rincian presensi harian">
      <thead><tr><th scope="col">Tanggal</th><th scope="col">Masuk</th><th scope="col">Pulang</th><th scope="col">Status</th></tr></thead>
      <tbody>{days.map((day) => <tr key={day.date}>
        <th scope="row"><time dateTime={day.date}>{day.date}</time></th>
        <td>{showTime(day.checkInAt)}</td><td>{showTime(day.checkOutAt)}</td>
        <td><span className="status-label" data-status={day.status}>{labels[day.status]}</span></td>
      </tr>)}</tbody>
    </table> : <p>Tidak ada catatan untuk periode ini.</p>}
  </section>;
}

export function Reporting({ admin, onExpired, sessionError }: { admin: boolean; onExpired: () => void; sessionError: string }) {
  const [today] = useState(() => jakartaDate.format(new Date()));
  const [data, setData] = useState<AttendanceReport>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [employeeCode, setEmployeeCode] = useState('');
  const employeeCodeInput = useRef<HTMLInputElement>(null);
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

  return <main className={admin ? 'employee-workspace leave-workspace admin-page admin-report' : 'employee-workspace leave-workspace employee-app-page'}>
    {admin ? <AdminPageHeading title="Laporan presensi" description="Laporan per pegawai untuk periode hingga 31 hari." />
      : <EmployeePageHeading title="Riwayat presensi" description="Pilih periode hingga 31 hari." />}
    <section className="leave-panel" aria-label="Filter laporan">
      <h2>{admin ? 'Pegawai dan periode' : 'Periode'}</h2>
      <form className="leave-filters" aria-busy={busy} onSubmit={(event) => void submit(event)}>
        {admin && <label>Kode pegawai<input ref={employeeCodeInput} name="employeeCode" value={employeeCode}
          onChange={(event) => setEmployeeCode(event.currentTarget.value)} required maxLength={40} /></label>}
        <label>Tanggal mulai<input type="date" name="from" defaultValue={today.slice(0, 8) + '01'} required /></label>
        <label>Tanggal selesai<input type="date" name="to" defaultValue={today} required /></label>
        <button disabled={busy}>Tampilkan laporan</button>
      </form>
      {admin && <ReportEmployeeLookup onExpired={onExpired} onChoose={(code) => {
        setEmployeeCode(code);
        employeeCodeInput.current?.focus();
      }} />}
    </section>
    {(error || sessionError) && <p role="alert" className="notice error">{error || sessionError}</p>}
    {busy && <p role="status">Memuat laporan…</p>}
    {admin && !busy && !data && !error && !sessionError && <p className="admin-report-empty">Pilih pegawai dan periode untuk melihat laporan.</p>}
    {data && <>
      <section className="leave-panel" aria-labelledby="report-person">
        <h2 id="report-person">{data.employee.name}</h2>
        <p className={admin ? undefined : 'employee-report-identity'}>{data.employee.employeeCode} · Waktu Jakarta</p>
        <dl className="report-totals" aria-label="Jumlah hari per status">
          {reportStatuses.map((status) => <div key={status} data-status={status}><dt>{labels[status]}</dt><dd>{data.counts[status]}</dd></div>)}
        </dl>
      </section>
      {admin && <AdminReportRecords days={data.days} />}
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
    {admin && <PdfReportPanel today={today} selectedEmployee={employeeCode} onExpired={onExpired}
      employeeLookup={(onChoose) => <ReportEmployeeLookup onChoose={onChoose} onExpired={onExpired} pdf />} />}
  </main>;
}
