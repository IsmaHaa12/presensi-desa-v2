import type { Role } from '@sipdes/contracts';
import { Icon } from './icons';
import { AdminDashboard } from './admin-dashboard';
import { EmployeeDashboard } from './employee-home';
import { roleLabels } from './workspace';

const timeZone = 'Asia/Jakarta';
const longDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone });
export function DashboardOverview({ role, username, onExpired }: { role: Role; username: string; onExpired: () => void }) {
  if (role === 'employee') return <EmployeeDashboard username={username} onExpired={onExpired} />;
  if (role === 'admin') return <AdminDashboard onExpired={onExpired} />;
  return <>
    <div className="overview-heading">
      <div><h1 className="overview-context">Dasbor {roleLabels[role]}</h1><p className="overview-greeting">Halo, <strong>{username}</strong></p></div>
      <p className="overview-date"><Icon name="calendar" />{longDate.format(new Date())} <span>WIB</span></p>
    </div>
    <section className="overview-panel"><div className="overview-panel-title"><Icon name="shield" />
      <h2>Akses penyelia</h2></div><p>Akun penyelia belum memiliki akses untuk memproses pengajuan, mengelola presensi, atau membuka laporan.</p></section>
  </>;
}
