import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Employee, EmployeeListQuery, EmployeePage } from '@sipdes/contracts';
import { AuthRequestError } from './auth-api';
import {
  addEmployee, changeEmployeeStatus, employeeErrorText, listEmployees, provisionEmployee, readEmployee, updateEmployee,
} from './employee-api';
import { Icon } from './icons';
import { PasswordField } from './password-field';
import { AdminPageHeading } from './workspace';
import './employees.css';

type Mode = { kind: 'create' } | { kind: 'detail'; id: string }
  | { kind: 'edit' | 'status' | 'account'; employee: Employee };
type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; page: EmployeePage };
const initialQuery: EmployeeListQuery = { q: '', status: 'all', page: 1, pageSize: 10 };
const time = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta',
});

function EmploymentStatus({ status }: { status: Employee['status'] }) {
  return <span className="employment-status" data-status={status}>{status === 'active' ? 'Aktif' : 'Nonaktif'}</span>;
}

export function EmployeeManagement({ onExpired, sessionError }: { onExpired: () => void; sessionError: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<Mode>();
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ kind: 'loading' });
    void listEmployees(query, controller.signal).then((page) => {
      if (controller.signal.aborted) return;
      const last = Math.max(1, Math.ceil(page.total / page.pageSize));
      if (page.page > last) setQuery((previous) => ({ ...previous, page: last }));
      else setLoad({ kind: 'ready', page });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof AuthRequestError && error.status === 401) onExpired();
      else setLoad({ kind: 'error', message: employeeErrorText(error) });
    });
    return () => controller.abort();
  }, [query, revision, onExpired]);

  const page = load.kind === 'ready' ? load.page : undefined;
  const lastPage = page ? Math.min(1_000, Math.max(1, Math.ceil(page.total / page.pageSize))) : 1;

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const q = String(values.get('q') ?? '').trim();
    setQuery((previous) => ({ ...previous, q, page: 1 }));
  }

  function reload() {
    setRevision((value) => value + 1);
  }

  return <main className="employee-workspace admin-page">
    <AdminPageHeading title="Data pegawai">
      <button type="button" className="with-icon" onClick={() => { setNotice(''); setMode({ kind: 'create' }); }}>
        <Icon name="plus" />Tambah pegawai
      </button>
    </AdminPageHeading>
    {sessionError && <p role="alert" className="notice error">{sessionError}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}

    <section className="employee-panel" aria-label="Daftar pegawai" aria-busy={load.kind === 'loading'}>
      <div className="employee-filters">
        <form role="search" aria-label="Cari pegawai" onSubmit={search}>
          <label htmlFor="employee-search">Cari pegawai</label>
          <div className="employee-search-input">
            <input id="employee-search" name="q" type="search" maxLength={80} placeholder="Nama, nomor, atau jabatan" />
            <button type="submit" className="secondary">Cari</button>
          </div>
        </form>
        <label className="employee-status-filter">
          Status pegawai
          <select value={query.status} onChange={(event) => {
            const status = event.currentTarget.value;
            if (status === 'all' || status === 'active' || status === 'inactive') {
              setQuery((previous) => ({ ...previous, status, page: 1 }));
            }
          }}>
            <option value="all">Semua status</option><option value="active">Aktif</option><option value="inactive">Nonaktif</option>
          </select>
        </label>
      </div>

      {load.kind === 'loading' && <p className="employee-list-message" role="status">Memuat data pegawai…</p>}
      {load.kind === 'error' && <div className="employee-list-message">
        <p role="alert">{load.message}</p>
        <button type="button" className="secondary" onClick={reload}>Coba lagi</button>
      </div>}
      {page?.items.length === 0 && <div className="employee-list-message">
        <h2>{query.q || query.status !== 'all' ? 'Pegawai tidak ditemukan' : 'Belum ada data pegawai'}</h2>
        <p>{query.q || query.status !== 'all'
          ? 'Ubah kata pencarian atau pilih status lain.' : 'Gunakan Tambah pegawai untuk membuat data pertama.'}</p>
      </div>}
      {page && page.items.length > 0 && <>
        <table className="employee-table" aria-label="Data pegawai">
          <thead><tr>
            <th scope="col">Pegawai</th><th scope="col" className="employee-position">Jabatan</th>
            <th scope="col">Status</th><th scope="col" className="employee-account">Akun masuk</th>
            <th scope="col" className="employee-row-action">Tindakan</th>
          </tr></thead>
          <tbody>{page.items.map((employee) => <tr key={employee.id}>
            <th scope="row"><strong>{employee.name}</strong><small>{employee.employeeCode}</small>
              <small className="employee-position-mobile">{employee.position}</small></th>
            <td className="employee-position">{employee.position}</td>
            <td><EmploymentStatus status={employee.status} /></td>
            <td className="employee-account">{employee.accountProvisioned ? 'Terkait' : 'Belum dibuat'}</td>
            <td className="employee-row-action">
              <button type="button" className="secondary" aria-label={'Detail ' + employee.name}
                onClick={() => { setNotice(''); setMode({ kind: 'detail', id: employee.id }); }}>Detail</button>
            </td>
          </tr>)}</tbody>
        </table>
        <nav className="employee-pagination" aria-label="Halaman daftar pegawai">
          <span>{(page.page - 1) * page.pageSize + 1}–{(page.page - 1) * page.pageSize + page.items.length} dari {page.total} pegawai</span>
          <div>
            <button type="button" className="secondary" disabled={page.page === 1}
              onClick={() => setQuery({ ...query, page: page.page - 1 })}>Sebelumnya</button>
            <button type="button" className="secondary" disabled={page.page === lastPage}
              onClick={() => setQuery({ ...query, page: page.page + 1 })}>Berikutnya</button>
          </div>
        </nav>
      </>}
    </section>

    {mode && <EmployeeDialog mode={mode} onChange={setMode} onClose={() => setMode(undefined)} onExpired={onExpired}
      onSaved={(employee, message) => {
        reload();
        setNotice(message);
        setMode({ kind: 'detail', id: employee.id });
      }} />}
  </main>;
}

function EmployeeDialog({ mode, onChange, onClose, onExpired, onSaved }: {
  mode: Mode; onChange: (mode: Mode) => void; onClose: () => void; onExpired: () => void;
  onSaved: (employee: Employee, message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<Employee>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const detailId = mode.kind === 'detail' ? mode.id : undefined;
  const employee = mode.kind === 'create' || mode.kind === 'detail' ? detail : mode.employee;
  const title = mode.kind === 'create' ? 'Tambah pegawai' : mode.kind === 'edit' ? 'Ubah data pegawai'
    : mode.kind === 'account' ? 'Buat akun masuk' : mode.kind === 'status'
      ? (employee?.status === 'active' ? 'Nonaktifkan pegawai' : 'Aktifkan pegawai') : 'Detail pegawai';

  useEffect(() => {
    const node = dialog.current!;
    const trigger = document.activeElement;
    node.showModal();
    return () => {
      node.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  useEffect(() => {
    heading.current?.focus();
    setError('');
  }, [mode.kind, detailId]);

  useEffect(() => {
    if (!detailId) return;
    const controller = new AbortController();
    setDetail(undefined);
    setError('');
    void readEmployee(detailId, controller.signal).then((result) => {
      if (!controller.signal.aborted) setDetail(result);
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof AuthRequestError && failure.status === 401) onExpired();
      else setError(employeeErrorText(failure));
    });
    return () => controller.abort();
  }, [detailId, refresh, onExpired]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mode.kind === 'detail' || busy.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = form.elements.namedItem('password');
    if (password instanceof HTMLInputElement) password.value = '';
    const identity = {
      employeeCode: String(fields.get('employeeCode') ?? ''), name: String(fields.get('name') ?? ''),
      position: String(fields.get('position') ?? ''),
    };
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      switch (mode.kind) {
        case 'create':
          onSaved(await addEmployee(identity), 'Data pegawai ditambahkan.');
          break;
        case 'edit':
          onSaved(await updateEmployee(mode.employee.id, { ...identity, version: mode.employee.version }), 'Data pegawai disimpan.');
          break;
        case 'status':
          onSaved(await changeEmployeeStatus(mode.employee.id, {
            version: mode.employee.version, status: mode.employee.status === 'active' ? 'inactive' : 'active',
          }), 'Status pegawai diperbarui.');
          break;
        case 'account':
          onSaved(await provisionEmployee(mode.employee.id, {
            version: mode.employee.version, username: String(fields.get('username') ?? ''),
            password: String(fields.get('password') ?? ''),
          }), 'Akun masuk pegawai dibuat.');
          break;
      }
    } catch (failure) {
      if (failure instanceof AuthRequestError && failure.status === 401) onExpired();
      else setError(employeeErrorText(failure));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return <dialog ref={dialog} className="employee-dialog" aria-labelledby={titleId} onCancel={(event) => {
    event.preventDefault();
    if (!busy.current) onClose();
  }}>
    <header className="employee-dialog-heading">
      <h2 id={titleId} ref={heading} tabIndex={-1}>{title}</h2>
      <button type="button" className="secondary" aria-label="Tutup dialog" disabled={saving} onClick={onClose}>Tutup</button>
    </header>
    {error && <p className="notice error" role="alert">{error}</p>}
    {mode.kind === 'detail' ? (detail ? <>
      <dl className="employee-detail">
        <div><dt>Nama lengkap</dt><dd>{detail.name}</dd></div>
        <div><dt>Nomor pegawai</dt><dd>{detail.employeeCode}</dd></div>
        <div><dt>Jabatan</dt><dd>{detail.position}</dd></div>
        <div><dt>Status</dt><dd><EmploymentStatus status={detail.status} /></dd></div>
        <div><dt>Akun masuk</dt><dd>{detail.accountProvisioned ? 'Terkait' : 'Belum dibuat'}</dd></div>
        <div><dt>Terakhir diubah</dt><dd><time dateTime={detail.updatedAt}>{time.format(new Date(detail.updatedAt))} WIB</time></dd></div>
      </dl>
      <div className="employee-dialog-actions">
        <button type="button" onClick={() => onChange({ kind: 'edit', employee: detail })}>Ubah data</button>
        <button type="button" className="secondary" onClick={() => onChange({ kind: 'status', employee: detail })}>
          {detail.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}
        </button>
        {!detail.accountProvisioned && detail.status === 'active' && <button type="button" className="secondary"
          onClick={() => onChange({ kind: 'account', employee: detail })}>Buat akun masuk</button>}
      </div>
    </> : error ? <button type="button" className="secondary" onClick={() => setRefresh((value) => value + 1)}>Coba lagi</button>
      : <p role="status">Memuat detail pegawai…</p>) : <form key={mode.kind} onSubmit={save} aria-busy={saving}>
      {(mode.kind === 'create' || mode.kind === 'edit') && <>
        <label htmlFor="employee-code">Nomor pegawai</label>
        <input id="employee-code" name="employeeCode" defaultValue={employee?.employeeCode} minLength={3}
          maxLength={40} autoComplete="off" autoCapitalize="characters" aria-describedby="employee-code-hint" required />
        <small id="employee-code-hint" className="field-hint">Gunakan 3–40 karakter. Awali dengan huruf atau angka, lalu gunakan huruf, angka, atau tanda hubung. Contoh PEGAWAI-012.</small>
        <label htmlFor="employee-name">Nama lengkap</label>
        <input id="employee-name" name="name" defaultValue={employee?.name} maxLength={120} autoComplete="off" required />
        <label htmlFor="employee-position">Jabatan</label>
        <input id="employee-position" name="position" defaultValue={employee?.position} maxLength={120} autoComplete="off" required />
      </>}
      {mode.kind === 'status' && <p>{mode.employee.status === 'active'
        ? 'Nonaktifkan ' + mode.employee.name + '? Akun masuk akan dinonaktifkan dan sesi yang aktif akan berakhir.'
        : 'Aktifkan kembali ' + mode.employee.name + '? Pegawai harus masuk lagi untuk memulai sesi baru.'}</p>}
      {mode.kind === 'account' && <>
        <p>Akun sintetis untuk {mode.employee.name}. Gunakan kata sandi unik yang dibuat pengelola kata sandi.</p>
        <label htmlFor="employee-username">Nama pengguna</label>
        <input id="employee-username" name="username" placeholder="synthetic-" maxLength={58} autoComplete="off"
          autoCapitalize="none" spellCheck={false} aria-describedby="employee-username-hint" required />
        <small id="employee-username-hint" className="field-hint">Awali dengan synthetic-, lalu 1–48 karakter. Mulai bagian kedua dengan huruf atau angka. Setelahnya boleh memakai titik, garis bawah, atau tanda hubung.</small>
        <PasswordField id="employee-password" label="Kata sandi baru" busy={saving} maxLength={128} minLength={16}
          guidance="Gunakan kata sandi unik sepanjang 16–128 karakter." newPassword />
      </>}
      <div className="employee-dialog-actions">
        <button type="submit" disabled={saving}>{saving ? 'Menyimpan…'
          : mode.kind === 'status' ? 'Konfirmasi' : mode.kind === 'account' ? 'Buat akun' : 'Simpan data'}</button>
        <button type="button" className="secondary" disabled={saving}
          onClick={() => mode.kind === 'create' ? onClose() : onChange({ kind: 'detail', id: mode.employee.id })}>Batal</button>
        {error && mode.kind !== 'create' && <button type="button" className="secondary" disabled={saving}
          onClick={() => onChange({ kind: 'detail', id: mode.employee.id })}>Muat ulang data</button>}
      </div>
    </form>}
  </dialog>;
}
