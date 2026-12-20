import { useRef } from 'react';
import type { Role } from '@sipdes/contracts';
import { Icon, type IconName } from './icons';

export const roleLabels: Record<Role, string> = { admin: 'Administrator', supervisor: 'Penyelia', employee: 'Pegawai' };
type Destination = { href: string; label: string; short: string; icon: IconName; primary?: boolean };
const destinations: Record<Role, Destination[]> = {
  admin: [
    { href: '/dashboard/admin/pegawai', label: 'Data pegawai', short: 'Pegawai', icon: 'people' },
    { href: '/dashboard/admin/presensi', label: 'QR presensi', short: 'QR', icon: 'scan' },
    { href: '/dashboard/admin/izin', label: 'Pengajuan izin', short: 'Izin', icon: 'calendar' },
    { href: '/dashboard/admin/laporan', label: 'Laporan presensi', short: 'Laporan', icon: 'report' },
  ],
  employee: [
    { href: '/dashboard/employee/presensi', label: 'Presensi', short: 'Presensi', icon: 'scan', primary: true },
    { href: '/dashboard/employee/izin', label: 'Pengajuan izin', short: 'Izin', icon: 'calendar' },
    { href: '/dashboard/employee/laporan', label: 'Laporan presensi', short: 'Laporan', icon: 'report' },
  ],
  supervisor: [],
};

export function pageTitle(role: Role, route: string) {
  return destinations[role].find(({ href }) => href === route)?.label ?? 'Ringkasan';
}

export function Brand() {
  return <div className="workspace-brand">
    <img src="/pwa/sipdes-192.png" alt="" width="40" height="40" />
    <div><strong>SIPDES</strong><span>Ruang Kerja Desa</span></div>
  </div>;
}

export function WorkspaceNav({ role, route }: { role: Role; route: string }) {
  const home: Destination = { href: '/dashboard/' + role, label: 'Ringkasan', short: 'Ringkasan', icon: 'home' };
  return <nav className="workspace-rail" aria-label={'Navigasi ' + roleLabels[role].toLowerCase()}>
    <div className="rail-brand"><Brand /></div>
    <ul>
      {[home, ...destinations[role]].map(({ href, label, short, icon, primary }) => <li key={href}>
        <a href={href} aria-label={label} aria-current={route === href ? 'page' : undefined} data-primary={primary}>
          <span className="nav-icon"><Icon name={icon} /></span>
          <span className="nav-long">{label}</span><span className="nav-short" aria-hidden="true">{short}</span>
        </a>
      </li>)}
    </ul>
  </nav>;
}

export function WorkspaceHeader({ role, username, route, pending, onLogout }: {
  role: Role; username: string; route: string; pending: boolean; onLogout: () => void;
}) {
  const trigger = useRef<HTMLElement>(null);
  return <header className="workspace-header">
    <div className="header-brand"><Brand /></div>
    <div className="workspace-context"><span>Ruang Kerja Desa</span><Icon name="chevron" /><strong>{pageTitle(role, route)}</strong></div>
    <details className="account-menu" onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={(event) => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return;
      event.currentTarget.open = false;
      trigger.current?.focus();
    }}>
      <summary ref={trigger} aria-label="Menu akun">
        <span className="account-icon"><Icon name="account" /></span>
        <span className="account-role">{roleLabels[role]}</span>
        <Icon name="down" />
      </summary>
      <div className="account-panel">
        <strong>{username}</strong>
        <span>{roleLabels[role]} · Lingkungan uji</span>
        <button type="button" className="secondary" onClick={onLogout} disabled={pending}>
          <Icon name="logout" />{pending ? 'Sedang keluar…' : 'Keluar'}
        </button>
      </div>
    </details>
  </header>;
}

export function WorkspaceOffline() {
  return <main className="login-layout">
    <section className="login-card" aria-labelledby="offline-title">
      <Brand />
      <h1 id="offline-title">Tidak ada koneksi</h1>
      <p>Sambungkan kembali jaringan untuk melanjutkan. Data pegawai dan presensi hanya tersedia saat terhubung.</p>
    </section>
  </main>;
}
