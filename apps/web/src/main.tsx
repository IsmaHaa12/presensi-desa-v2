import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { MfaStage, Role, SessionResponse } from '@sipdes/contracts';
import { AuthRequestError, checkDashboard, getSession, login, logout } from './auth-api';
import { AdminAttendance, EmployeeAttendance } from './attendance';
import { EmployeeManagement } from './employees';
import { LeaveManagement } from './leave';
import { Reporting } from './reporting';
import { MfaRevocation, MfaVerification } from './mfa';
import { PwaUpdate } from './pwa';
import { AdminPageHeading, adminSecurityRoute, Brand, roleLabels, WorkspaceHeader, WorkspaceNav, WorkspaceOffline } from './workspace';
import { DashboardOverview } from './dashboard';
import { EmployeeProfile } from './employee-mobile';
import { Icon } from './icons';
import './employee-mobile.css';
import { PasswordField } from './password-field';
import './styles.css';
import './admin-pages.css';


const expiredMessage = 'Sesi berakhir. Silakan masuk kembali.';
const employeeRoute = '/dashboard/admin/pegawai';
const qrRoute = '/dashboard/admin/presensi';
const attendanceRoute = '/dashboard/employee/presensi';

function dashboardPage(role: Role) {
  const path = window.location.pathname;
  if ((role === 'admin' || role === 'employee') && ['/izin', '/laporan'].some((page) => path === '/dashboard/' + role + page)) return path;
  if (role === 'admin' && (path === employeeRoute || path === qrRoute || path === adminSecurityRoute)) return path;
  if (role === 'employee' && (path === attendanceRoute || path === '/dashboard/employee/profil')) return path;
  return '/dashboard/' + role;
}

type View =
  | { kind: 'loading' }
  | { kind: 'guest'; message?: string }
  | { kind: 'mfa'; stage: MfaStage }
  | { kind: 'signed-in'; session: SessionResponse; recoveryCodes?: string[] };

function App() {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const revision = useRef(0);
  const mutating = useRef(false);

  const restore = useCallback(async (fromReturn = false) => {
    if (mutating.current) return;
    const requested = ++revision.current;
    try {
      const session = await getSession();
      if (requested === revision.current) setView((previous) => previous.kind === 'mfa' ? previous : ({
        kind: 'signed-in', session, recoveryCodes: previous.kind === 'signed-in' && previous.session.user.id === session.user.id
          ? previous.recoveryCodes : undefined,
      }));
    } catch (error) {
      if (requested !== revision.current) return;
      const anonymous = error instanceof AuthRequestError && error.status === 401;
      setView((previous) => {
        if (previous.kind === 'mfa' || (anonymous && previous.kind === 'guest')) return previous;
        return { kind: 'guest', message: anonymous
          ? (previous.kind === 'signed-in' || (!fromReturn && window.location.pathname.startsWith('/dashboard'))
            ? expiredMessage : undefined)
          : 'Layanan masuk tidak tersedia. Silakan coba lagi.' };
      });
    }
  }, []);

  useEffect(() => {
    void restore();
    function checkReturningPage(event: PageTransitionEvent) {
      if (event.persisted) {
        setView({ kind: 'loading' });
        void restore(true);
      }
    }
    function checkForeground() {
      if (document.visibilityState === 'visible') void restore(true);
    }
    window.addEventListener('pageshow', checkReturningPage);
    document.addEventListener('visibilitychange', checkForeground);
    return () => {
      revision.current++;
      window.removeEventListener('pageshow', checkReturningPage);
      document.removeEventListener('visibilitychange', checkForeground);
    };
  }, [restore]);

  const session = view.kind === 'signed-in' ? view.session : null;
  useEffect(() => {
    if (view.kind === 'loading') return;
    const route = session ? dashboardPage(session.user.role) : '/masuk';
    if (window.location.pathname !== route) window.history.replaceState(null, '', route);
    document.title = route === employeeRoute ? 'Data pegawai | SIPDES'
      : route === qrRoute ? 'QR presensi | SIPDES'
      : route === adminSecurityRoute ? 'Keamanan akun | SIPDES'
      : route === attendanceRoute ? 'Presensi pegawai | SIPDES'
      : route.endsWith('/izin') ? 'Pengajuan izin | SIPDES'
      : route === '/dashboard/employee/laporan' ? 'Riwayat presensi | SIPDES'
      : route === '/dashboard/employee/profil' ? 'Profil akun | SIPDES'
      : route.endsWith('/laporan') ? 'Laporan presensi | SIPDES'
      : session ? `Dasbor ${roleLabels[session.user.role]} | SIPDES` : 'Masuk | SIPDES';
  }, [session, view.kind]);

  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(() => {
      setView((previous) => previous.kind === 'signed-in' && previous.session === session
        ? { kind: 'guest', message: expiredMessage } : previous);
    }, Math.max(0, Date.parse(session.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [session]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutating.current) return;
    const fields = new FormData(event.currentTarget);
    const passwordField = event.currentTarget.elements.namedItem('password');
    if (passwordField instanceof HTMLInputElement) passwordField.value = '';
    mutating.current = true;
    revision.current++;
    setPending(true);
    setMessage('');
    try {
      const signedIn = await login({
        username: String(fields.get('username') ?? ''), password: String(fields.get('password') ?? ''),
      });
      setView('stage' in signedIn ? { kind: 'mfa', stage: signedIn.stage } : { kind: 'signed-in', session: signedIn });
    } catch (error) {
      const status = error instanceof AuthRequestError ? error.status : 0;
      setMessage(status === 401 ? 'Nama pengguna atau kata sandi salah.'
        : status === 429 ? 'Terlalu banyak percobaan. Coba lagi dalam satu menit.'
        : 'Tidak dapat masuk. Periksa isian dan coba lagi.');
    } finally {
      mutating.current = false;
      setPending(false);
    }
  }

  async function signOut() {
    if (mutating.current) return;
    mutating.current = true;
    revision.current++;
    setPending(true);
    setMessage('');
    try {
      await logout();
      setView({ kind: 'guest', message: 'Anda telah keluar.' });
    } catch (error) {
      if (error instanceof AuthRequestError && error.status === 401) {
        setView({ kind: 'guest', message: expiredMessage });
      } else {
        setMessage('Tidak dapat keluar. Silakan coba lagi.');
      }
    } finally {
      mutating.current = false;
      setPending(false);
    }
  }

  const expireSession = useCallback(() => {
    revision.current++;
    setMessage('');
    setView({ kind: 'guest', message: expiredMessage });
  }, []);

  if (session) {
    const recoveryCodes = view.kind === 'signed-in' ? view.recoveryCodes : undefined;
    return <Dashboard session={session} pending={pending} error={message} onLogout={signOut}
      onExpired={expireSession} recoveryCodes={recoveryCodes}
      onDismissCodes={() => setView((previous) => previous.kind === 'signed-in' ? { ...previous, recoveryCodes: undefined } : previous)}
      onMfaRevoked={() => {
        revision.current++;
        setView({ kind: 'guest', message: 'MFA telah dicabut. Siapkan aktivasi baru sebelum masuk.' });
      }} />;
  }

  return (
    <main className={view.kind === 'mfa' ? 'login-layout login-split' : 'login-layout employee-sign-in'}>
      {view.kind === 'mfa' ? <aside className="login-identity">
        <Brand />
        <p className="login-purpose">Administrasi dan presensi pegawai desa.</p>
        <p className="environment-label">Lingkungan uji · Data sintetis</p>
      </aside> : <div className="sign-in-brand">
        <Icon name="village" />
        <strong>SIPDES</strong>
        <span>Sistem Presensi Desa</span>
      </div>}
      <section className="login-card" aria-labelledby="login-title">
        {view.kind === 'mfa' ? (
          <MfaVerification stage={view.stage}
            onComplete={(verified, recoveryCodes) => {
              revision.current++;
              setView({ kind: 'signed-in', session: verified, recoveryCodes });
            }}
            onCancel={() => { revision.current++; setView({ kind: 'guest' }); }} />
        ) : <>
        <h1 id="login-title">Masuk ke SIPDES</h1>
        {view.kind === 'loading' ? <p role="status">Memeriksa sesi…</p> : (
          <>
            <p className="sign-in-intro">Gunakan akun uji yang diberikan administrator.</p>
            {view.kind === 'guest' && view.message && <p role="status" className="notice">{view.message}</p>}
            {message && <p role="alert" className="notice error">{message}</p>}
            <form onSubmit={submit} aria-busy={pending}>
              <label htmlFor="username">Nama pengguna</label>
              <div className="sign-in-field">
                <Icon name="account" />
                <input id="username" name="username" autoComplete="username" aria-describedby="login-username-hint"
                  required maxLength={128} autoCapitalize="none" spellCheck={false} />
              </div>
              <small id="login-username-hint" className="field-hint">Contoh format akun uji: synthetic-pegawai.</small>
              <PasswordField id="password" label="Kata sandi" busy={pending} maxLength={256}
                leadingIcon="lock" guidance="Kata sandi baru pegawai terdiri dari 16–128 karakter." />
              <button type="submit" disabled={pending}>{pending ? 'Sedang masuk…' : 'Masuk'}</button>
            </form>
          </>
        )}</>}
      </section>
    </main>
  );
}

function Dashboard({ session, pending, error, onLogout, onExpired, recoveryCodes, onDismissCodes, onMfaRevoked }: {
  session: SessionResponse;
  pending: boolean;
  error: string;
  onLogout: () => void;
  onExpired: () => void;
  recoveryCodes?: string[];
  onDismissCodes: () => void;
  onMfaRevoked: () => void;
}) {
  const [access, setAccess] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const { id, role, username } = session.user;
  const route = dashboardPage(role);
  useEffect(() => {
    const controller = new AbortController();
    void checkDashboard(role, controller.signal).then(() => setAccess('ready')).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof AuthRequestError && failure.status === 401) onExpired();
      else setAccess('unavailable');
    });
    return () => controller.abort();
  }, [id, role, onExpired]);

  return (
    <div className="workspace-shell" data-role={role}
      data-admin-home={role === 'admin' && route === '/dashboard/admin'}
      data-employee-home={role === 'employee' && route === '/dashboard/employee' && access === 'ready'}
      data-employee-page={role === 'employee' && route !== '/dashboard/employee'}>
      <a href="#workspace-main" className="skip-link">Lewati ke konten</a>
      <WorkspaceHeader role={role} route={route} username={username} pending={pending} onLogout={onLogout} />
      <WorkspaceNav role={role} route={route} username={username} />
      <div className="workspace-content" id="workspace-main" tabIndex={-1}>
      {route === employeeRoute && access === 'ready' ? <EmployeeManagement onExpired={onExpired} sessionError={error} />
        : route === qrRoute && access === 'ready' ? <AdminAttendance onExpired={onExpired} sessionError={error} />
        : route === adminSecurityRoute && access === 'ready' ? <main className="admin-page">
          <AdminPageHeading title="Keamanan akun" />
          {error && <p role="alert" className="notice error">{error}</p>}
          <section className="admin-panel security-settings admin-security" aria-labelledby="admin-mfa-title">
            <h2 id="admin-mfa-title">Autentikasi multifaktor</h2>
            <MfaRevocation onRevoked={onMfaRevoked} />
          </section>
        </main>
        : route === attendanceRoute && access === 'ready' ? <EmployeeAttendance onExpired={onExpired} sessionError={error} />
        : route === '/dashboard/' + role + '/izin' && access === 'ready' ? <LeaveManagement admin={role === 'admin'} onExpired={onExpired} sessionError={error} />
        : route.endsWith('/laporan') && access === 'ready' ? <Reporting admin={role === 'admin'} onExpired={onExpired} sessionError={error} />
        : route === '/dashboard/employee/profil' && access === 'ready' ? <EmployeeProfile username={username} pending={pending}
          onExpired={onExpired} onLogout={onLogout} error={error} />
        : <main className="dashboard">
        {error && <p role="alert" className="notice error">{error}</p>}
        {access === 'loading' && <p role="status">Memuat dasbor…</p>}
        {access === 'unavailable' && <p role="alert">Dasbor tidak dapat dibuka.</p>}
        {access === 'ready' && (
          <>
            <DashboardOverview role={role} username={username} onExpired={onExpired} />
            {recoveryCodes && <section className="overview-panel security-settings" aria-label="Kode pemulihan MFA">
              <h2>Kode pemulihan MFA</h2>
              <p>Simpan kode ini secara aman. Setiap kode hanya dapat digunakan sekali.</p>
              <ul>{recoveryCodes.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
              <button type="button" onClick={onDismissCodes}>Tutup kode</button>
            </section>}
          </>
        )}
      </main>}
      </div>
    </div>
  );
}

function ConnectionAwareWorkspace() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const refresh = () => setOnline(navigator.onLine);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    refresh();
    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, []);
  return <><PwaUpdate />{online ? <App /> : <WorkspaceOffline />}</>;
}

createRoot(document.getElementById('root')!).render(<ConnectionAwareWorkspace />);
