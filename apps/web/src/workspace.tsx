import type { Role } from '@sipdes/contracts';

export const roleLabels: Record<Role, string> = { admin: 'Administrator', supervisor: 'Penyelia', employee: 'Pegawai' };
export type WorkspaceLink = { href: string; label: string; action: string; description: string };
export const workspaceLinks: Record<Role, WorkspaceLink[]> = {
  admin: [
    { href: '/dashboard/admin/pegawai', label: 'Data pegawai', action: 'Kelola data pegawai', description: 'Lihat data, status kerja, dan akun pegawai.' },
    { href: '/dashboard/admin/presensi', label: 'QR presensi', action: 'Siapkan QR presensi', description: 'Terbitkan kode masuk atau pulang untuk pegawai.' },
    { href: '/dashboard/admin/izin', label: 'Pengajuan izin', action: 'Tinjau pengajuan izin', description: 'Periksa permohonan dan catat keputusan.' },
    { href: '/dashboard/admin/laporan', label: 'Laporan presensi', action: 'Buka laporan pegawai', description: 'Lihat presensi harian berdasarkan kode pegawai.' },
  ],
  employee: [
    { href: '/dashboard/employee/presensi', label: 'Presensi', action: 'Catat kehadiran', description: 'Pindai QR masuk atau pulang dan lihat riwayat.' },
    { href: '/dashboard/employee/izin', label: 'Pengajuan izin', action: 'Ajukan atau lihat izin', description: 'Kirim pengajuan dan periksa keputusan.' },
    { href: '/dashboard/employee/laporan', label: 'Laporan presensi', action: 'Lihat laporan saya', description: 'Periksa rekap presensi dan izin pribadi.' },
  ],
  supervisor: [],
};

export function Brand() {
  return <div className="workspace-brand">
    <img src="/pwa/sipdes-192.png" alt="" width="44" height="44" />
    <div><strong>SIPDES</strong><span>Ruang Kerja Desa</span></div>
  </div>;
}

export function WorkspaceNav({ role, route, pending, onLogout }: {
  role: Role; route: string; pending: boolean; onLogout: () => void;
}) {
  const home = '/dashboard/' + role;
  return <aside className="workspace-rail">
    <div className="rail-top">
      <Brand />
      <button className="rail-logout" type="button" onClick={onLogout} disabled={pending}>
        {pending ? 'Sedang keluar…' : 'Keluar'}
      </button>
    </div>
    <nav aria-label={'Navigasi ' + roleLabels[role].toLowerCase()}>
      <a href={home} aria-current={route === home ? 'page' : undefined}>Ringkasan</a>
      {workspaceLinks[role].map(({ href, label }) =>
        <a key={href} href={href} aria-current={route === href ? 'page' : undefined}>{label}</a>)}
    </nav>
  </aside>;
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
