import { useEffect, useState } from 'react';
import type { AttendanceHistory, LeaveSummary, Role } from '@sipdes/contracts';
import { attendanceHistory } from './attendance-api';
import { AuthRequestError } from './auth-api';
import { Icon, type IconName } from './icons';
import { readLeavePage } from './leave';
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
      <section className="action-panel" aria-labelledby="attendance-today">
        <span className="action-icon"><Icon name="scan" /></span>
        <h2 id="attendance-today">Presensi hari ini</h2>
        {failed ? <p>Catatan belum dapat dimuat.</p>
          : !rows ? <p role="status">Memeriksa catatan hari ini…</p>
          : today ? <div className="today-record">
            <span className="status-label" data-status={today.status}>{attendanceLabel[today.status]}</span>
            <dl>
              <div><dt>Masuk</dt><dd>{clock.format(new Date(today.checkInAt))} WIB</dd></div>
              <div><dt>Pulang</dt><dd>{today.checkOutAt ? clock.format(new Date(today.checkOutAt)) + ' WIB' : 'Belum tercatat'}</dd></div>
            </dl>
          </div> : <p>Belum ada catatan presensi hari ini.</p>}
        <a className="action-link" href="/dashboard/employee/presensi">{today ? 'Buka presensi' : 'Mulai presensi'} <Icon name="chevron" /></a>
      </section>
      <div className="quick-actions">
        <QuickAction href="/dashboard/employee/izin" icon="calendar" label="Ajukan atau lihat izin" detail="Periksa status pengajuan Anda" />
        <QuickAction href="/dashboard/employee/laporan" icon="report" label="Buka laporan saya" detail="Lihat ringkasan berdasarkan tanggal" />
      </div>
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
      <a className="panel-link" href="/dashboard/employee/presensi">Buka riwayat lengkap <Icon name="chevron" /></a>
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

  return <div className="overview-grid">
    <div className="overview-column">
      <section className="action-panel" aria-labelledby="admin-attendance">
        <span className="action-icon"><Icon name="scan" /></span>
        <h2 id="admin-attendance">Buka sesi presensi</h2>
        <p>Terbitkan QR masuk atau pulang untuk dipindai pegawai di lokasi.</p>
        <a className="action-link" href="/dashboard/admin/presensi">Siapkan kode presensi <Icon name="chevron" /></a>
      </section>
      <div className="quick-actions">
        <QuickAction href="/dashboard/admin/pegawai" icon="people" label="Kelola daftar pegawai" detail="Perbarui data, status kerja, atau akun" />
        <QuickAction href="/dashboard/admin/laporan" icon="report" label="Buka laporan pegawai" detail="Cari laporan harian menurut nomor pegawai" />
      </div>
    </div>
    <section className="overview-panel" aria-labelledby="pending-title">
      <div className="overview-panel-title"><Icon name="calendar" /><h2 id="pending-title">Izin menunggu keputusan</h2></div>
      {failed ? <p role="alert" className="notice error">Daftar pengajuan tidak dapat dimuat.</p>
        : !rows ? <p role="status">Memeriksa pengajuan…</p>
        : rows.length === 0 ? <p>Tidak ada pengajuan yang menunggu keputusan.</p>
        : <ul className="overview-list">{rows.map(({ id, name, startDate, endDate }) => <li key={id}>
          <div><strong>{name}</strong><small>{dayLabel(startDate)}{endDate !== startDate && ' – ' + dayLabel(endDate)}</small></div>
          <span className="status-label">Menunggu</span>
        </li>)}</ul>}
      <a className="panel-link" href="/dashboard/admin/izin">Tinjau antrean izin <Icon name="chevron" /></a>
    </section>
  </div>;
}

export function DashboardOverview({ role, username, onExpired }: { role: Role; username: string; onExpired: () => void }) {
  return <>
    <div className="overview-heading">
      <div><h1 className="overview-context">Dasbor {roleLabels[role]}</h1><p className="overview-greeting">Halo, <strong>{username}</strong></p></div>
      <p className="overview-date"><Icon name="calendar" />{longDate.format(new Date())} <span>WIB</span></p>
    </div>
    {role === 'employee' ? <EmployeeOverview onExpired={onExpired} />
      : role === 'admin' ? <AdminOverview onExpired={onExpired} />
      : <section className="overview-panel"><div className="overview-panel-title"><Icon name="shield" />
        <h2>Akses penyelia</h2></div><p>Akun penyelia belum memiliki akses untuk memproses pengajuan, mengelola presensi, atau membuka laporan.</p></section>}
  </>;
}
