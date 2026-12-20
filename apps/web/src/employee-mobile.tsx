import { useEffect, useState } from 'react';
import { attendanceReport, type AttendanceReport } from '@sipdes/contracts';
import { AuthRequestError } from './auth-api';
import { Icon, type IconName } from './icons';

const jakartaDate = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Asia/Jakarta' });
export const employeeHome = '/dashboard/employee';

export function EmployeePageHeading({ title, description }: { title: string; description?: string }) {
  return <header className="employee-app-heading">
    <a className="employee-back" href={employeeHome} aria-label="Kembali ke beranda"><Icon name="chevron" /></a>
    <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
  </header>;
}

type Identity = AttendanceReport['employee'];
export function useEmployeeIdentity(onExpired: () => void, retry = 0) {
  const [state, setState] = useState<{ kind: 'loading' | 'unavailable' } | { kind: 'ready'; employee: Identity }>({ kind: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    const day = jakartaDate.format(new Date());
    void fetch('/api/reports/attendance/mine?' + new URLSearchParams({ from: day, to: day }),
      { credentials: 'same-origin', cache: 'no-store', signal: controller.signal }).then(async (response) => {
        if (!response.ok) throw new AuthRequestError(response.status);
        const { employee } = attendanceReport.parse(await response.json());
        if (!controller.signal.aborted) setState({ kind: 'ready', employee });
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof AuthRequestError && error.status === 401) onExpired();
        else setState({ kind: 'unavailable' });
      });
    return () => controller.abort();
  }, [onExpired, retry]);
  return state;
}

const menu: { path: string; label: string; accessibleLabel?: string; icon: IconName }[] = [
  { path: 'presensi', label: 'Presensi', accessibleLabel: 'Isi presensi', icon: 'scan' },
  { path: 'laporan', label: 'Riwayat', icon: 'report' },
  { path: 'izin', label: 'Pengajuan', accessibleLabel: 'Pengajuan izin', icon: 'calendar' },
  { path: 'profil', label: 'Profil', accessibleLabel: 'Profil akun', icon: 'account' },
];
export function EmployeeMenu() {
  return <section className="employee-menu" aria-labelledby="employee-menu-title">
    <h2 id="employee-menu-title">Menu utama</h2>
    <ul>{menu.map(({ path, label, accessibleLabel, icon }) => <li key={path}>
      <a href={employeeHome + '/' + path} aria-label={accessibleLabel}><Icon name={icon} />{label}</a>
    </li>)}</ul>
  </section>;
}

export function EmployeeProfile({ username, pending, onExpired, onLogout, error }: {
  username: string; pending: boolean; onExpired: () => void; onLogout: () => void; error: string;
}) {
  const [retry, setRetry] = useState(0);
  const identity = useEmployeeIdentity(onExpired, retry);
  return <main className="employee-workspace employee-app-page">
    <EmployeePageHeading title="Profil akun" />
    {error && <p role="alert" className="notice error">{error}</p>}
    <div className="employee-profile">
      <section className="employee-profile-identity" aria-labelledby="employee-profile-title">
        <span className="employee-profile-mark"><Icon name="account" /></span>
        <h2 id="employee-profile-title">{identity.kind === 'ready' ? identity.employee.name : username}</h2>
        <p>Pegawai</p>
      </section>
      <section className="employee-profile-details" aria-labelledby="employee-profile-details">
        <h2 id="employee-profile-details">Informasi akun</h2>
        <dl>
          {identity.kind === 'ready' && <div><Icon name="shield" />
            <dt>Nomor pegawai</dt><dd>{identity.employee.employeeCode}</dd></div>}
          <div><Icon name="account" /><dt>Nama pengguna</dt><dd>{username}</dd></div>
        </dl>
        {identity.kind === 'loading' && <p role="status">Memuat informasi pegawai…</p>}
        {identity.kind === 'unavailable' && <>
          <p role="alert">Informasi pegawai belum dapat dimuat.</p>
          <button type="button" className="secondary" onClick={() => setRetry((count) => count + 1)}>Coba lagi</button>
        </>}
      </section>
      <button type="button" className="secondary with-icon employee-logout" onClick={onLogout} disabled={pending}>
        <Icon name="logout" />{pending ? 'Sedang keluar…' : 'Keluar dari akun'}
      </button>
    </div>
  </main>;
}
