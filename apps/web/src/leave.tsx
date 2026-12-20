import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  leaveCategories, leaveCreate, leaveDecision, leaveDetail, leaveErrors, leaveId, leavePage, leaveStatuses,
  type LeaveDetail, type LeaveSummary,
} from '@sipdes/contracts';
import { AuthRequestError, csrfToken } from './auth-api';
import { EmployeePageHeading } from './employee-mobile';
import { Icon } from './icons';
import { AdminPageHeading } from './workspace';
import './leave.css';

const labels: Record<string, string> = {
  izin: 'Izin', sakit: 'Sakit', cuti: 'Cuti', dinas_luar: 'Dinas luar',
  pending: 'Menunggu', approved: 'Disetujui', rejected: 'Ditolak', cancelled: 'Dibatalkan',
};
const actions = { approve: 'Setujui', reject: 'Tolak', revoke: 'Cabut persetujuan', cancel: 'Batalkan pengajuan' } as const;
const adminStatus = (status: LeaveSummary['status']) => status === 'cancelled' ? 'Dibatalkan / dicabut' : labels[status];
const leaveDateLabel = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' });
function LeavePeriod({ startDate, endDate }: Pick<LeaveSummary, 'startDate' | 'endDate'>) {
  const label = (date: string) => leaveDateLabel.format(new Date(date + 'T00:00:00Z'));
  return <><time dateTime={startDate}>{label(startDate)}</time>
    {startDate !== endDate && <> – <time dateTime={endDate}>{label(endDate)}</time></>}</>;
}
type Action = keyof typeof actions;
class LeaveError extends AuthRequestError {
  constructor(status: number, readonly text: string) { super(status); }
}

async function request(path: string, body?: unknown, signal?: AbortSignal) {
  const options: RequestInit = { credentials: 'same-origin', cache: 'no-store', signal };
  if (body !== undefined) {
    options.method = 'POST';
    options.body = JSON.stringify(body);
    options.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrfToken() };
  }
  const response = await fetch('/api/leave/' + path, options);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const known = Object.values(leaveErrors).find((message) => message === data?.message);
    throw new LeaveError(response.status, known ?? 'Permintaan gagal. Periksa akses dan coba lagi.');
  }
  return response.json() as Promise<unknown>;
}

export async function readLeavePage(path: string, signal: AbortSignal) {
  return leavePage.parse(await request(path, undefined, signal));
}

function CreateForm({ busy, submit }: { busy: boolean; submit: (form: HTMLFormElement) => void }) {
  return <section className="leave-panel" aria-labelledby="form-title"><h2 id="form-title">Form pengajuan izin</h2>
    <form onSubmit={(event) => { event.preventDefault(); submit(event.currentTarget); }}>
      <label>Jenis izin<select name="category">{leaveCategories.map((v) => <option key={v} value={v}>{labels[v]}</option>)}</select></label>
      <div className="leave-dates"><label>Tanggal mulai<input required type="date" name="startDate" /></label>
        <label>Tanggal selesai<input required type="date" name="endDate" /></label></div>
      <label>Alasan<textarea required name="reason" maxLength={500} rows={3} aria-describedby="leave-privacy" /></label>
      <small id="leave-privacy">Gunakan keterangan singkat. Jangan masukkan diagnosis atau informasi medis.</small>
      <button className="with-icon" disabled={busy}><Icon name="calendar" />Kirim pengajuan</button>
    </form></section>;
}

function Detail({ data, admin, busy, opener, decide, close }: { data: LeaveDetail; admin: boolean; busy: boolean;
  opener: HTMLButtonElement | null;
  decide: (action: Action, reason: string) => Promise<void>; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [action, setAction] = useState<Action>();
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      node.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [opener]);
  const choices: Action[] = data.status === 'pending' ? (admin ? ['approve', 'reject'] : ['cancel'])
    : admin && data.status === 'approved' ? ['revoke'] : [];
  return <dialog ref={dialog} className="leave-dialog" aria-labelledby="detail-title" onCancel={(e) => {
    e.preventDefault(); if (!busy) close();
  }}>
    <h2 id="detail-title">Detail pengajuan</h2><p>{data.name} · {data.employeeCode}</p>
    <dl><dt>Jenis izin</dt><dd>{labels[data.category] ?? data.category}</dd><dt>Periode</dt><dd>{data.startDate} — {data.endDate}</dd>
      <dt>Status</dt><dd>{admin && data.revokedAt ? 'Dicabut' : labels[data.status]}</dd><dt>Alasan</dt><dd>{data.reason}</dd>
      {data.decisionReason && <><dt>Alasan keputusan</dt><dd>{data.decisionReason}</dd></>}
      {data.days.length > 0 && <><dt>Hari kerja disetujui</dt><dd>{data.days.join(', ')}</dd></>}
      {data.revokedWorkdays.length > 0 && <><dt>Hari kerja yang dicabut</dt><dd>{data.revokedWorkdays.join(', ')}</dd></>}</dl>
    {action ? <form onSubmit={(e) => {
      e.preventDefault(); void decide(action, String(new FormData(e.currentTarget).get('reason') ?? ''));
    }}>
      <strong>Konfirmasi tindakan — {actions[action]}</strong>
      {(action === 'revoke' || action === 'reject') && <label>Alasan keputusan<textarea name="reason" required maxLength={500} rows={2} /></label>}
      <div className="leave-actions"><button disabled={busy}>Konfirmasi</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => setAction(undefined)}>Kembali</button></div>
    </form> : <div className="leave-actions">{choices.map((a) => <button key={a} disabled={busy} onClick={() => setAction(a)}>{actions[a]}</button>)}
      <button className="secondary" disabled={busy} onClick={close}>Tutup</button></div>}
  </dialog>;
}

export function LeaveManagement({ admin, onExpired, sessionError }: { admin: boolean; onExpired: () => void; sessionError: string }) {
  const base = admin ? 'admin' : 'requests';
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState('');
  const [version, refresh] = useState(0);
  const [items, setItems] = useState<LeaveSummary[]>([]);
  const [next, setNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<LeaveDetail>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const detailOpener = useRef<HTMLButtonElement>(null);
  function failed(failure: unknown) {
    if (failure instanceof AuthRequestError && failure.status === 401) onExpired();
    else setError(failure instanceof LeaveError ? failure.text : 'Layanan izin tidak tersedia. Periksa koneksi lalu coba lagi.');
  }
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setItems([]); setNext(false);
    readLeavePage(base + '?page=' + page + filters, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setItems(result.items); setNext(result.hasNext);
    }).catch((e: unknown) => { if (!controller.signal.aborted) failed(e); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [base, filters, page, version, onExpired]);

  async function run(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setNotice(''); setError('');
    try { await work(); } catch (e) { setDetail(undefined); failed(e); refresh((v) => v + 1); }
    finally { pending.current = false; setBusy(false); }
  }
  function create(form: HTMLFormElement) {
    const input = leaveCreate.safeParse(Object.fromEntries(new FormData(form)));
    if (!input.success) { setError(leaveErrors.invalid); return; }
    void run(async () => {
      leaveId.parse(await request(base, input.data)); form.reset(); setNotice('Pengajuan berhasil dikirim.');
      setPage(1); refresh((v) => v + 1);
    });
  }
  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) if (value) query.set(key, String(value));
    setFilters('&' + query.toString()); setPage(1); setError('');
  }
  async function decide(action: Action, reason: string) {
    if (!detail) return;
    await run(async () => {
      const payload = action === 'reject' || action === 'revoke' ? { action, reason } : { action };
      if (admin && !leaveDecision.safeParse(payload).success) throw new LeaveError(400, leaveErrors.invalid);
      leaveId.parse(await request(base + '/' + detail.id + (admin ? '/decision' : '/cancel'), admin ? payload : {}));
      setDetail(undefined); setNotice('Status pengajuan diperbarui.'); refresh((v) => v + 1);
    });
  }
  function showDetail(id: string, opener: HTMLButtonElement) {
    if (pending.current) return;
    detailOpener.current = opener;
    void run(async () => setDetail(leaveDetail.parse(await request(base + '/' + id))));
  }
  return <main className={admin ? 'employee-workspace leave-workspace admin-page' : 'employee-workspace leave-workspace employee-app-page'}>
    {admin ? <AdminPageHeading title="Daftar pengajuan izin" /> : <EmployeePageHeading title="Pengajuan izin" />}
    {(error || sessionError) && <p role="alert" className="notice error">{error || sessionError}</p>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {!admin && <CreateForm busy={busy} submit={create} />}
    <section className="leave-panel" aria-label={admin ? 'Daftar pengajuan' : 'Riwayat pengajuan'}>
      {!admin && <h2>Riwayat pengajuan</h2>}
      {admin && <form className="leave-filters" onSubmit={filter}>
        <label>Cari pegawai<input name="q" type="search" maxLength={80} placeholder="Nama atau kode pegawai" /></label>
        <label><span id="izin-status">Status</span><select aria-labelledby="izin-status" name="status"><option value="">Semua status</option>{leaveStatuses.map((v) =>
          <option key={v} value={v}>{adminStatus(v)}</option>)}</select></label>
        <label>Jenis izin<select name="category"><option value="">Semua jenis</option>{leaveCategories.map((v) =>
          <option key={v} value={v}>{labels[v]}</option>)}</select></label><button>Terapkan</button>
      </form>}
      {loading ? <p role="status">Memuat pengajuan…</p> : items.length > 0 ? (admin
        ? <table className="admin-data-table admin-leave-table" aria-label="Pengajuan izin pegawai">
          <thead><tr><th scope="col">Pegawai</th><th scope="col" className="admin-leave-period">Periode izin</th>
            <th scope="col">Status</th><th scope="col">Tindakan</th></tr></thead>
          <tbody>{items.map((request) => <tr key={request.id}>
            <th scope="row"><strong>{request.name}</strong><small>{request.employeeCode}</small>
              <small className="admin-leave-period-mobile">{labels[request.category] ?? request.category} · <LeavePeriod {...request} /></small></th>
            <td className="admin-leave-period">{labels[request.category] ?? request.category}<small><LeavePeriod {...request} /></small></td>
            <td><span className="status-label" data-status={request.status}>{adminStatus(request.status)}</span></td>
            <td><button type="button" className="secondary" aria-disabled={busy} aria-label={'Detail pengajuan ' + request.id}
              onClick={(event) => showDetail(request.id, event.currentTarget)}>Detail</button></td>
          </tr>)}</tbody>
        </table>
        : <ul className="leave-list employee-leave-list">
        {items.map((r) => <li key={r.id}><span className="employee-record-icon" data-status={r.status}><Icon name="calendar" /></span>
          <div><strong>{labels[r.category] ?? r.category}</strong>
          <span>{r.startDate} — {r.endDate}</span></div>
          <span className="status-label" data-status={r.status}>{labels[r.status]}</span><button className="secondary" aria-disabled={busy} aria-label={'Detail pengajuan ' + r.id}
            onClick={(event) => showDetail(r.id, event.currentTarget)}>Detail</button></li>)}
      </ul>) : !error && <p>Belum ada pengajuan yang sesuai.</p>}
      {(admin || page > 1 || next) && <nav className="leave-actions" aria-label="Halaman pengajuan"><button className="secondary" disabled={loading || page === 1}
        onClick={() => setPage(page - 1)}>Sebelumnya</button><span>Halaman {page}</span>
        <button className="secondary" disabled={loading || !next} onClick={() => setPage(page + 1)}>Berikutnya</button></nav>}
    </section>
    {detail && <Detail data={detail} busy={busy} admin={admin} opener={detailOpener.current} close={() => setDetail(undefined)} decide={decide} />}
  </main>;
}
