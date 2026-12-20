import { useEffect, useRef, useState, type FormEvent } from 'react';
import { pdfReportRequest, pdfReportResponse, type PdfReportRequest } from '@sipdes/contracts';
import { AuthRequestError, csrfToken } from './auth-api';
import { Icon } from './icons';

type Prepared = ReturnType<typeof pdfReportResponse.parse>;
const path = '/api/reports/attendance/pdf';
function exportError(error: unknown) {
  if (!(error instanceof AuthRequestError)) return 'PDF tidak dapat dimuat. Coba lagi.';
  if (error.status === 404) return 'Pegawai atau PDF tidak tersedia. Siapkan PDF lagi.';
  if (error.status === 422) return 'Laporan melebihi batas atau memuat karakter yang belum didukung.';
  if (error.status === 429 || error.status === 503) return 'Layanan PDF sibuk. Coba lagi sebentar.';
  if (error.status === 400) return 'Periksa tanggal, periode, dan kode pegawai.';
  return 'PDF tidak dapat dimuat. Coba lagi.';
}

export function PdfReportPanel({ today, selectedEmployee, onExpired, employeeLookup }: {
  today: string; selectedEmployee: string; onExpired: () => void;
  employeeLookup: (onChoose: (code: string) => void) => React.ReactNode;
}) {
  const [kind, setKind] = useState<PdfReportRequest['kind']>('daily');
  const [code, setCode] = useState(selectedEmployee);
  const [report, setReport] = useState<Prepared>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController>(null);
  const preview = useRef<{ tab: Window; url?: string }>(null);
  const downloads = useRef(new Map<string, number>());
  const codeInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setCode(selectedEmployee);
    setReport(undefined);
    pending.current?.abort();
  }, [selectedEmployee]);
  useEffect(() => () => {
    pending.current?.abort();
    if (preview.current?.url) URL.revokeObjectURL(preview.current.url);
    preview.current?.tab.close();
    for (const [url, timer] of downloads.current) {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
    }
  }, []);
  useEffect(() => {
    if (!report) return;
    const timer = window.setTimeout(() => {
      setReport(undefined);
      setMessage('PDF kedaluwarsa. Siapkan PDF lagi.');
    }, Math.max(0, Date.parse(report.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [report]);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage('');
    try {
      await action(controller.signal);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof AuthRequestError && failure.status === 401) onExpired();
      else {
        if (failure instanceof AuthRequestError && failure.status === 404) setReport(undefined);
        setMessage(exportError(failure));
      }
    } finally {
      pending.current = null;
      setBusy(false);
    }
  }

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setReport(undefined);
    const parsed = pdfReportRequest.safeParse({ kind, ...Object.fromEntries(new FormData(event.currentTarget)) });
    if (!parsed.success) { setMessage('Periksa tanggal dan kode pegawai. Pilih paling banyak 31 hari.'); return; }
    void run(async (signal) => {
      const response = await fetch(path, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrfToken() },
        body: JSON.stringify(parsed.data),
      });
      if (!response.ok) throw new AuthRequestError(response.status);
      const prepared = pdfReportResponse.parse(await response.json());
      if (!signal.aborted) setReport(prepared);
    });
  }

  function open(mode: 'preview' | 'download') {
    if (!report || pending.current) return;
    const previous = preview.current;
    if (mode === 'preview') {
      const tab = window.open('', '_blank');
      if (!tab) { setMessage('Izinkan tab baru untuk membuka pratinjau.'); return; }
      tab.opener = null;
      if (previous?.url) URL.revokeObjectURL(previous.url);
      previous?.tab.close();
      preview.current = { tab };
    }
    void run(async (signal) => {
      const target = mode === 'preview' ? preview.current : null;
      try {
        const response = await fetch(path + '/' + mode, {
          credentials: 'same-origin', cache: 'no-store', signal, headers: { 'X-Sipdes-Report': report.reportId },
        });
        if (!response.ok) throw new AuthRequestError(response.status);
        if (response.headers.get('content-type') !== 'application/pdf') throw new Error('Invalid PDF response');
        const pdf = await response.blob();
        if (signal.aborted || target?.tab.closed) { target?.tab.close(); return; }
        const url = URL.createObjectURL(pdf);
        if (target) {
          target.url = url;
          target.tab.location.replace(url);
        } else {
          const link = document.createElement('a');
          link.href = url;
          link.download = 'sipdes-simulasi-' + kind + '.pdf';
          link.click();
          downloads.current.set(url, window.setTimeout(() => {
            URL.revokeObjectURL(url);
            downloads.current.delete(url);
          }, 10_000));
        }
      } catch (failure) {
        if (target?.url) URL.revokeObjectURL(target.url);
        target?.tab.close();
        throw failure;
      }
    });
  }

  return <section className="leave-panel" aria-labelledby="admin-pdf-title">
    <h2 id="admin-pdf-title">Dokumen PDF simulasi</h2>
    <form className="leave-filters pdf-filters" aria-busy={busy} onSubmit={prepare} onChange={() => {
      setReport(undefined);
      setMessage('');
    }}>
      <label>Jenis laporan PDF<select value={kind} disabled={busy} onChange={(event) => setKind(event.currentTarget.value as PdfReportRequest['kind'])}>
        <option value="daily">Laporan Harian</option>
        <option value="monthly">Rekap Bulanan</option>
        <option value="individual">Laporan Perorangan</option>
      </select></label>
      {kind === 'daily' && <label>Tanggal laporan PDF<input type="date" name="date" defaultValue={today} max={today} disabled={busy} required /></label>}
      {kind === 'monthly' && <label>Bulan laporan PDF<input type="month" name="month" defaultValue={today.slice(0, 7)} max={today.slice(0, 7)} disabled={busy} required /></label>}
      {kind === 'individual' && <>
        <label>Kode pegawai PDF<input ref={codeInput} name="employeeCode" value={code}
          onChange={(event) => setCode(event.currentTarget.value)} required maxLength={40} disabled={busy} /></label>
        <label>Tanggal mulai PDF<input type="date" name="from" defaultValue={today.slice(0, 8) + '01'} max={today} disabled={busy} required /></label>
        <label>Tanggal selesai PDF<input type="date" name="to" defaultValue={today} max={today} disabled={busy} required /></label>
      </>}
      <button disabled={busy}>Siapkan PDF</button>
    </form>
    {kind === 'individual' && !busy && employeeLookup((value) => {
      setCode(value);
      setReport(undefined);
      setMessage('');
      codeInput.current?.focus();
    })}
    {busy && <p role="status">Memproses dokumen PDF…</p>}
    {message && <p role="alert" className="notice error">{message}</p>}
    {report && <>
      <p role="status">{report.empty ? 'Daftar pegawai kosong. PDF simulasi tetap dapat dibuka.' : 'PDF simulasi siap.'}</p>
      <div className="leave-actions">
        <button type="button" className="secondary with-icon" disabled={busy} onClick={() => open('preview')}><Icon name="eye" />Preview PDF</button>
        <button type="button" disabled={busy} onClick={() => open('download')}>Download PDF</button>
      </div>
    </>}
  </section>;
}
