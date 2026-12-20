import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Role } from '@sipdes/contracts';
import { Icon, type IconName } from './icons';

export const roleLabels: Record<Role, string> = { admin: 'Administrator', supervisor: 'Penyelia', employee: 'Pegawai' };
export const adminSecurityRoute = '/dashboard/admin/akun';
type Destination = { href: string; label: string; short: string; icon: IconName; primary?: boolean };
const destinations: Record<Role, Destination[]> = {
  admin: [
    { href: '/dashboard/admin/presensi', label: 'QR presensi', short: 'Presensi', icon: 'scan' },
    { href: '/dashboard/admin/pegawai', label: 'Data pegawai', short: 'Pegawai', icon: 'people' },
    { href: '/dashboard/admin/izin', label: 'Pengajuan izin', short: 'Izin', icon: 'calendar' },
    { href: '/dashboard/admin/laporan', label: 'Laporan presensi', short: 'Laporan', icon: 'report' },
  ],
  employee: [
    { href: '/dashboard/employee/presensi', label: 'Presensi', short: 'Presensi', icon: 'scan', primary: true },
    { href: '/dashboard/employee/izin', label: 'Pengajuan izin', short: 'Izin', icon: 'calendar' },
    { href: '/dashboard/employee/laporan', label: 'Riwayat presensi', short: 'Riwayat', icon: 'report' },
    { href: '/dashboard/employee/profil', label: 'Profil', short: 'Profil', icon: 'account' },
  ],
  supervisor: [],
};

export function pageTitle(role: Role, route: string) {
  if (role === 'admin' && route === adminSecurityRoute) return 'Keamanan akun';
  return destinations[role].find(({ href }) => href === route)?.label ?? (role === 'admin' ? 'Dasbor' : 'Ringkasan');
}

export function AdminPageHeading({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <header className="admin-page-heading">
    <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
    {children}
  </header>;
}

export function Brand({ subtitle = 'Ruang Kerja Desa', civic = false }: { subtitle?: string; civic?: boolean }) {
  return <div className="workspace-brand">
    {civic ? <span className="admin-brand-mark"><Icon name="village" /></span>
      : <img src="/pwa/sipdes-192.png" alt="" width="40" height="40" />}
    <div><strong>SIPDES</strong><span>{subtitle}</span></div>
  </div>;
}

export function WorkspaceNav({ role, route, username }: { role: Role; route: string; username: string }) {
  const homeLabel = role === 'employee' ? 'Beranda' : role === 'admin' ? 'Dasbor' : 'Ringkasan';
  const home: Destination = { href: '/dashboard/' + role, label: homeLabel, short: homeLabel, icon: 'home' };
  return <nav className="workspace-rail" aria-label={'Navigasi ' + roleLabels[role].toLowerCase()}>
    <div className="rail-brand">{role === 'admin' ? <Brand subtitle="Sistem Presensi Desa" civic /> : <Brand />}</div>
    <ul>
      {[home, ...destinations[role]].map(({ href, label, short, icon, primary }) => <li key={href}>
        <a href={href} aria-label={label} aria-current={route === href ? 'page' : undefined} data-primary={primary}>
          <span className="nav-icon"><Icon name={icon} /></span>
          <span className="nav-long">{label}</span><span className="nav-short" aria-hidden="true">{short}</span>
        </a>
      </li>)}
    </ul>
    {role === 'admin' && <div className="admin-rail-identity">
      <span className="admin-rail-avatar"><Icon name="account" /></span>
      <div><strong>Administrator</strong><span>{username}</span></div>
    </div>}
  </nav>;
}

export function WorkspaceHeader({ role, username, route, pending, onLogout }: {
  role: Role; username: string; route: string; pending: boolean; onLogout: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !control.current?.contains(event.target)) setExpanded(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [expanded]);
  return <header className="workspace-header">
    <div className="header-brand"><Brand civic={role === 'admin'} subtitle={role === 'supervisor' ? undefined : 'Sistem Presensi Desa'} /></div>
    <div className="workspace-context">
      {role === 'admin' && route !== '/dashboard/admin' ? <a href="/dashboard/admin">Ruang kerja</a> : <span>Ruang Kerja Desa</span>}
      <Icon name="chevron" /><strong>{pageTitle(role, route)}</strong>
    </div>
    <div ref={control} className="account-menu" onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
    }} onKeyDown={(event) => {
      if (event.key !== 'Escape' || !expanded) return;
      event.preventDefault();
      setExpanded(false);
      trigger.current?.focus();
    }}>
      <button type="button" ref={trigger} className="account-trigger" aria-label="Menu akun"
        aria-expanded={expanded} aria-controls="workspace-account-panel" onClick={() => setExpanded((value) => !value)}>
        <span className="account-icon"><Icon name="account" /></span>
        <span className="account-role">{roleLabels[role]}</span>
        <Icon name="down" />
      </button>
      <div id="workspace-account-panel" className="account-panel" hidden={!expanded}>
        <strong>{username}</strong>
        <span>{roleLabels[role]} · Lingkungan uji</span>
        {role === 'admin' && <a className="admin-account-link" href={adminSecurityRoute}
          aria-current={route === adminSecurityRoute ? 'page' : undefined}><Icon name="shield" />Keamanan akun</a>}
        <button type="button" className="secondary" onClick={onLogout} disabled={pending}>
          <Icon name="logout" />{pending ? 'Sedang keluar…' : 'Keluar'}
        </button>
      </div>
    </div>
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
