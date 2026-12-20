import { useEffect, useState } from 'react';
import type { LeaveSummary } from '@sipdes/contracts';
import { AuthRequestError } from './auth-api';
import { Icon, type IconName } from './icons';
import { readLeavePage } from './leave';
import './admin-workspace.css';

const timeZone = 'Asia/Jakarta';
const todayLabel = new Intl.DateTimeFormat('id-ID', { dateStyle: 'long', timeZone });
const leaveDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone });
const dayLabel = (date: string) => leaveDate.format(new Date(date + 'T00:00:00Z'));

const actions: { href: string; label: string; icon: IconName; color: string }[] = [
  { href: '/dashboard/admin/presensi?event=check_in', label: 'Siapkan QR masuk', icon: 'scan', color: 'blue' },
  { href: '/dashboard/admin/presensi?event=check_out', label: 'Siapkan QR pulang', icon: 'scan', color: 'green' },
  { href: '/dashboard/admin/pegawai', label: 'Kelola daftar pegawai', icon: 'people', color: 'slate' },
  { href: '/dashboard/admin/laporan', label: 'Buka laporan pegawai', icon: 'report', color: 'amber' },
];

type PendingLeave = { kind: 'loading' } | { kind: 'unavailable' } | { kind: 'ready'; items: LeaveSummary[] };
const visibleRequests = 3;

export function AdminDashboard({ onExpired }: { onExpired: () => void }) {
  const [pending, setPending] = useState<PendingLeave>({ kind: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    void readLeavePage('admin?status=pending', controller.signal).then(({ items }) => {
      if (!controller.signal.aborted) setPending({ kind: 'ready', items: items.slice(0, visibleRequests) });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof AuthRequestError && error.status === 401) onExpired();
      else setPending({ kind: 'unavailable' });
    });
    return () => controller.abort();
  }, [onExpired]);

  const today = new Date();
  return <div className="admin-dashboard">
    <div className="admin-dashboard-heading">
      <h1>Dasbor Administrator</h1>
      <time dateTime={today.toISOString()}><Icon name="calendar" />{todayLabel.format(today)}<span>WIB</span></time>
    </div>
    <nav className="admin-dashboard-actions" aria-label="Akses cepat administrator">
      {actions.map(({ href, label, icon, color }) => <a href={href} key={href} data-color={color}>
        <span className="admin-dashboard-action-icon"><Icon name={icon} /></span>
        <strong>{label}</strong>
        <span className="admin-dashboard-action-arrow"><Icon name="chevron" /></span>
      </a>)}
    </nav>
    <section className="admin-pending" aria-labelledby="pending-title">
      <div className="admin-pending-heading">
        <span className="admin-dashboard-action-icon"><Icon name="calendar" /></span>
        <h2 id="pending-title">Izin menunggu keputusan</h2>
        <a href="/dashboard/admin/izin">Tinjau antrean izin <Icon name="chevron" /></a>
      </div>
      {pending.kind === 'loading' ? <p role="status">Memeriksa pengajuan…</p>
        : pending.kind === 'unavailable' ? <p role="alert" className="notice error">Daftar pengajuan tidak dapat dimuat.</p>
        : !pending.items.length ? <p>Tidak ada pengajuan yang menunggu keputusan.</p>
        : <ul aria-label="Pengajuan menunggu keputusan">
          {pending.items.map(({ id, name, startDate, endDate }) => <li key={id}>
            <div>
              <strong>{name}</strong>
              <span><time dateTime={startDate}>{dayLabel(startDate)}</time>
                {endDate !== startDate && <> – <time dateTime={endDate}>{dayLabel(endDate)}</time></>}</span>
            </div>
            <span className="admin-pending-status">Menunggu</span>
          </li>)}
        </ul>}
    </section>
  </div>;
}
