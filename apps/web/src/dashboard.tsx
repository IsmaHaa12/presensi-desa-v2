import { useEffect, useState } from 'react';
import type { AttendanceHistory, LeaveSummary, Role } from '@sipdes/contracts';
import { attendanceHistory } from './attendance-api';
import { AuthRequestError } from './auth-api';
import { Icon, type IconName } from './icons';
import { readLeavePage } from './leave';
import { EmployeeMenu, useEmployeeIdentity } from './employee-mobile';
import { roleLabels } from './workspace';

type AttendanceDay = Pick<AttendanceHistory['items'][number], 'id' | 'businessDate' | 'status' | 'checkInAt' | 'checkOutAt'>;
const timeZone = 'Asia/Jakarta';
const jakartaDay = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone });
const longDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone });
const shortDate = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone });
const clock = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone });
const dayLabel = (date: string) => shortDate.format(new Date(date + 'T00:00:00Z'));
const attendanceLabel = { present: 'Tepat waktu', late: 'Terlambat' };

function QuickAction({ href, icon, label, detail }: { href: string; icon: IconName; label: string; detail: string }) {
  return <a className="quick-action" href={href}><span className="action-icon"><Icon name={icon} /></span>
    <span><strong>{label}</strong><small>{detail}</small></span><Icon name="chevron" /></a>;
}

function EmployeeOverview({ onExpired }: { onExpired: () => void }) {
  const [rows, setRows] = useState<AttendanceDay[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void attendanceHistory(1, controller.signal).then(({ items }) => {
      if (!controller.signal.aborted) setRows(items.map(({ id, businessDate, status, checkInAt, checkOutAt }) =>
        ({ id, businessDate, status, checkInAt, checkOutAt })));
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof AuthRequestError && error.status === 401) onExpired();
      else setFailed(true);
    });
    return () => controller.abort();
  }, [onExpired, retry]);

  const today = rows?.find(({ businessDate }) => businessDate === jakartaDay.format(new Date()));
  const recent = rows?.slice(0, 3);
  return <div className="overview-grid">
    <div className="overview-column">
      <section className="overview-panel today-panel" aria-labelledby="attendance-today">
        <div className="today-heading">
          <div className="overview-panel-title"><span className="action-icon"><Icon name="scan" /></span><h2 id="attendance-today">Presensi hari ini</h2></div>
          {today && <span className="status-label" data-status={today.status}>{attendanceLabel[today.status]}</span>}
        </div>
        {failed ? <p>Catatan hari ini belum dapat dimuat.</p>
          : !rows ? <p role="status">Memeriksa catatan hari ini…</p>
          : <>
            {!today && <p>Belum ada catatan presensi hari ini.</p>}
            <dl className="today-times">
              <div><dt>Masuk</dt><dd>{today ? clock.format(new Date(today.checkInAt)) + ' WIB' : 'Belum tercatat'}</dd></div>
              <div><dt>Pulang</dt><dd>{today?.checkOutAt ? clock.format(new Date(today.checkOutAt)) + ' WIB' : 'Belum tercatat'}</dd></div>
            </dl>
          </>}
        <a className="action-link" href="/dashboard/employee/presensi">{today ? 'Buka presensi' : 'Mulai presensi'} <Icon name="chevron" /></a>
      </section>
      <EmployeeMenu />
    </div>
    <section className="overview-panel" aria-labelledby="recent-title">
      <div className="overview-panel-title"><Icon name="clock" /><h2 id="recent-title">Aktivitas terbaru</h2></div>
      {failed ? <><p role="alert" className="notice error">Riwayat presensi tidak dapat dimuat.</p>
        <button type="button" className="secondary" onClick={() => { setFailed(false); setRetry((value) => value + 1); }}>Coba lagi</button></>
        : !recent ? <p role="status">Memuat aktivitas…</p>
        : recent.length === 0 ? <p>Belum ada aktivitas presensi.</p>
        : <ul className="overview-list">{recent.map((row) => <li key={row.id}>
          <div><strong>{dayLabel(row.businessDate)}</strong><small>{row.checkOutAt ? 'Masuk dan pulang tercatat' : 'Masuk tercatat'}</small></div>
          <span className="status-label" data-status={row.status}>{attendanceLabel[row.status]}</span>
        </li>)}</ul>}
      <a className="panel-link" href="/dashboard/employee/laporan">Lihat periode lain <Icon name="chevron" /></a>
    </section>
  </div>;
}

function AdminOverview({ onExpired }: { onExpired: () => void }) {
  const [rows, setRows] = useState<LeaveSummary[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readLeavePage('admin?status=pending', controller.signal).then(({ items }) => {
      if (!controller.signal.aborted) setRows(items.slice(0, 3));
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof AuthRequestError && error.status === 401) onExpired();
      else setFailed(true);
    });
    return () => controller.abort();
  }, [onExpired]);

  return <div className="admin-overview">
    <section className="overview-panel qr-operations" aria-labelledby="admin-attendance">
      <span className="action-icon"><Icon name="scan" /></span>
      <div>
        <h2 id="admin-attendance">QR presensi kantor</h2>
        <p>Pilih jenis presensi, lalu buat QR di layar presensi.</p>
      </div>
      <div className="qr-shortcuts">
        <a className="action-link" href="/dashboard/admin/presensi?event=check_in">Siapkan QR masuk <Icon name="chevron" /></a>
        <a className="action-link action-secondary" href="/dashboard/admin/presensi?event=check_out">Siapkan QR pulang <Icon name="chevron" /></a>
      </div>
    </section>
    <section className="overview-panel" aria-labelledby="pending-title">
      <div className="overview-panel-title"><Icon name="calendar" /><h2 id="pending-title">Izin menunggu keputusan</h2></div>
      {failed ? <p role="alert" className="notice error">Daftar pengajuan tidak dapat dimuat.</p>
        : !rows ? <p role="status">Memeriksa pengajuan…</p>
        : rows.length === 0 ? <p>Tidak ada pengajuan yang menunggu keputusan.</p>
        : <table className="pending-table" aria-labelledby="pending-title">
          <thead><tr><th scope="col">Pegawai</th><th scope="col">Tanggal izin</th><th scope="col">Status</th></tr></thead>
          <tbody>{rows.map(({ id, name, startDate, endDate }) => <tr key={id}>
            <th scope="row">{name}</th><td>{dayLabel(startDate)}{endDate !== startDate && ' – ' + dayLabel(endDate)}</td>
            <td><span className="status-label">Menunggu</span></td>
          </tr>)}</tbody>
        </table>}
      <a className="panel-link" href="/dashboard/admin/izin">Tinjau antrean izin <Icon name="chevron" /></a>
    </section>
    <div className="quick-actions admin-shortcuts">
      <QuickAction href="/dashboard/admin/pegawai" icon="people" label="Kelola daftar pegawai" detail="Perbarui data, status kerja, atau akun" />
      <QuickAction href="/dashboard/admin/laporan" icon="report" label="Buka laporan pegawai" detail="Cari laporan harian menurut nomor pegawai" />
    </div>
  </div>;
}

function EmployeeDashboard({ username, onExpired }: { username: string; onExpired: () => void }) {
  const identity = useEmployeeIdentity(onExpired);
  return <>
    <div className="overview-heading employee-greeting">
      <div><h1 className="overview-context">Dasbor Pegawai</h1>
        <p className="overview-greeting">Halo, <strong>{identity.kind === 'ready' ? identity.employee.name : username}</strong></p>
        {identity.kind === 'ready' && <p className="employee-greeting-code">{identity.employee.employeeCode}</p>}
      </div>
      <p className="overview-date"><Icon name="calendar" />{longDate.format(new Date())} <span>WIB</span></p>
    </div>
    <EmployeeOverview onExpired={onExpired} />
  </>;
}

export function DashboardOverview({ role, username, onExpired }: { role: Role; username: string; onExpired: () => void }) {
  if (role === 'employee') return <EmployeeDashboard username={username} onExpired={onExpired} />;
  return <>
    <div className="overview-heading">
      <div><h1 className="overview-context">Dasbor {roleLabels[role]}</h1><p className="overview-greeting">Halo, <strong>{username}</strong></p></div>
      <p className="overview-date"><Icon name="calendar" />{longDate.format(new Date())} <span>WIB</span></p>
    </div>
    {role === 'admin' ? <AdminOverview onExpired={onExpired} />
      : <section className="overview-panel"><div className="overview-panel-title"><Icon name="shield" />
        <h2>Akses penyelia</h2></div><p>Akun penyelia belum memiliki akses untuk memproses pengajuan, mengelola presensi, atau membuka laporan.</p></section>}
  </>;
}
