import { useEffect, useState } from 'react';
import type { LeaveSummary, Role } from '@sipdes/contracts';
import { AuthRequestError } from './auth-api';
import { Icon, type IconName } from './icons';
import { readLeavePage } from './leave';
import { EmployeeDashboard } from './employee-home';
import { roleLabels } from './workspace';

const timeZone = 'Asia/Jakarta';
const longDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone });
const shortDate = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone });
const dayLabel = (date: string) => shortDate.format(new Date(date + 'T00:00:00Z'));

function QuickAction({ href, icon, label, detail }: { href: string; icon: IconName; label: string; detail: string }) {
  return <a className="quick-action" href={href}><span className="action-icon"><Icon name={icon} /></span>
    <span><strong>{label}</strong><small>{detail}</small></span><Icon name="chevron" /></a>;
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
