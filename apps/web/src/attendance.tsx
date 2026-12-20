import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import encodeQR from 'qr';
import { qrTokenSchema, type AttendanceEvent, type AttendanceHistory, type AttendanceReceipt, type QrChallenge } from '@sipdes/contracts';
import { AuthRequestError } from './auth-api';
import { attendanceErrorText, attendanceHistory, makeChallenge, revokeChallenge, sendAttendance } from './attendance-api';
import { AttendanceCamera } from './attendance-camera';
import { Icon } from './icons';
import { EmployeePageHeading } from './employee-mobile';
import { AdminPageHeading } from './workspace';
import './attendance.css';

const eventLabels = { check_in: 'Masuk', check_out: 'Pulang' };
const statusLabels = { present: 'Tepat waktu', late: 'Terlambat' };
const time = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Jakarta' });
const date = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' });
const dateText = (day: string) => date.format(new Date(day + 'T00:00:00Z'));
const timeText = (instant: string) => time.format(new Date(instant)) + ' WIB';
type PageProps = { onExpired: () => void; sessionError: string };

function EventSelect({ event, onChange, disabled }: { event: AttendanceEvent; onChange: (event: AttendanceEvent) => void; disabled: boolean }) {
  return <fieldset className="attendance-event-choice" disabled={disabled}>
    <legend>Jenis presensi</legend>
    <div className="attendance-actions">
      <button type="button" className={event === 'check_in' ? '' : 'secondary'} aria-pressed={event === 'check_in'}
        onClick={() => onChange('check_in')}>Masuk</button>
      <button type="button" className={event === 'check_out' ? '' : 'secondary'} aria-pressed={event === 'check_out'}
        onClick={() => onChange('check_out')}>Pulang</button>
    </div>
  </fieldset>;
}

function QrSymbol({ challenge }: { challenge: QrChallenge }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const matrix = encodeQR(challenge.token, 'raw', { border: 4, scale: 1 });
    const node = canvas.current!;
    const context = node.getContext('2d');
    if (!context) return;
    const scale = 8;
    node.width = matrix.length * scale;
    node.height = matrix.length * scale;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, node.width, node.height);
    context.fillStyle = '#101814';
    matrix.forEach((row, y) => row.forEach((dark, x) => {
      if (dark) context.fillRect(x * scale, y * scale, scale, scale);
    }));
  }, [challenge]);
  return <canvas ref={canvas} className="attendance-qr" role="img" aria-label={'QR presensi ' + eventLabels[challenge.purpose]} />;
}

export function AdminAttendance({ onExpired, sessionError }: PageProps) {
  const [event, setEvent] = useState<AttendanceEvent>(() =>
    new URLSearchParams(window.location.search).get('event') === 'check_out' ? 'check_out' : 'check_in');
  const [challenge, setChallenge] = useState<QrChallenge>();
  const [seconds, setSeconds] = useState(0);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    if (!challenge) return;
    const update = () => setSeconds(Math.max(0, Math.ceil((Date.parse(challenge.expiresAt) - Date.now()) / 1_000)));
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [challenge]);

  async function act(make: boolean) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (challenge && seconds > 0) await revokeChallenge(challenge.id);
      setChallenge(undefined);
      if (make) {
        const issued = await makeChallenge(event);
        setSeconds(Math.max(0, Math.ceil((Date.parse(issued.expiresAt) - Date.now()) / 1_000)));
        setChallenge(issued);
      }
    } catch (error) {
      if (error instanceof AuthRequestError && error.status === 401) onExpired();
      else setMessage(attendanceErrorText(error));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <main className="attendance-workspace admin-page">
    <AdminPageHeading title="QR presensi" description="Tampilkan kode di monitor kantor agar pegawai dapat memindainya." />
    {(sessionError || message) && <p role="alert" className="notice error">{sessionError || message}</p>}
    <div className="attendance-admin">
      <section className="attendance-panel" aria-label="Pengaturan QR">
        <EventSelect event={event} onChange={setEvent} disabled={busy} />
        <p>Kode berlaku selama 90 detik setelah dibuat.</p>
        <div className="attendance-actions">
          <button type="button" className="with-icon" onClick={() => void act(true)} disabled={busy}>
            <Icon name="scan" />{busy ? 'Memproses…' : 'Buat QR'}
          </button>
          {challenge && seconds > 0 && <button type="button" className="secondary" onClick={() => void act(false)}
            disabled={busy}>Cabut QR</button>}
        </div>
      </section>
      <section className="attendance-panel attendance-symbol" aria-label="Tampilan QR">
        {challenge && seconds > 0 ? <>
          <h2>QR {eventLabels[challenge.purpose]}</h2>
          <QrSymbol challenge={challenge} />
          <p className="admin-qr-validity">Berlaku hingga <time dateTime={challenge.expiresAt}>{timeText(challenge.expiresAt)}</time>
            <strong>{seconds} detik</strong></p>
          <details><summary>Kode alternatif</summary><code>{challenge.token}</code></details>
        </> : <div className="admin-qr-empty">
          <Icon name="scan" />
          <p role="status">{challenge ? 'QR kedaluwarsa. Buat QR baru.' : 'Belum ada QR aktif.'}</p>
        </div>}
      </section>
    </div>
  </main>;
}

function PhotoPreview({ photo }: { photo: Blob }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    void createImageBitmap(photo).then((bitmap) => {
      try {
        if (!active) return;
        const node = canvas.current!;
        node.width = bitmap.width;
        node.height = bitmap.height;
        node.getContext('2d')?.drawImage(bitmap, 0, 0);
      } finally { bitmap.close(); }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [photo]);
  return <canvas className="attendance-photo" ref={canvas} role="img" aria-label="Pratinjau swafoto" />;
}

export function EmployeeAttendance({ onExpired, sessionError }: PageProps) {
  const [event, setEvent] = useState<AttendanceEvent>('check_in');
  const [token, setToken] = useState('');
  const [photo, setPhoto] = useState<Blob>();
  const [camera, setCamera] = useState<'qr' | 'selfie'>();
  const [receipt, setReceipt] = useState<AttendanceReceipt>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);
  const requestKey = useRef<string | undefined>(undefined);
  const scanned = useCallback((value: string) => {
    requestKey.current = undefined;
    setToken(value);
    setCamera(undefined);
    setMessage('');
  }, []);

  async function submit(form: FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if (pending.current || !photo) return;
    const challenge = qrTokenSchema.safeParse(token.trim());
    if (!challenge.success) { setMessage('Pindai atau masukkan kode QR SIPDES yang masih berlaku.'); return; }
    pending.current = true;
    setBusy(true);
    setMessage('');
    setReceipt(undefined);
    setCamera(undefined);
    const key = requestKey.current ??= crypto.randomUUID();
    try {
      setReceipt(await sendAttendance(event, challenge.data, photo, key));
      setPhoto(undefined);
      setToken('');
      requestKey.current = undefined;
      setRevision((value) => value + 1);
    } catch (error) {
      if (error instanceof AuthRequestError && error.status === 401) onExpired();
      else setMessage(attendanceErrorText(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const cameraView = camera && <AttendanceCamera key={camera} mode={camera} onQr={scanned} onPhoto={(image) => {
    requestKey.current = undefined;
    setPhoto(image);
    setCamera(undefined);
  }} onClose={() => setCamera(undefined)} />;

  return <main className="attendance-workspace employee-app-page">
    <EmployeePageHeading title="Presensi pegawai" description="Pindai QR kantor, lalu ambil swafoto." />
    {sessionError && <p role="alert" className="notice error">{sessionError}</p>}
    <section className="attendance-panel" aria-labelledby="attendance-record-title">
      <h2 id="attendance-record-title">Catat presensi</h2>
      <EventSelect event={event} onChange={(value) => {
        if (value !== event) { setEvent(value); setToken(''); requestKey.current = undefined; }
      }} disabled={busy} />
      <form className="employee-attendance-form" onSubmit={submit} aria-busy={busy}>
        <div className="employee-scan-stage">
          {camera === 'qr' ? cameraView : <>
            <Icon name="scan" />
            <button type="button" disabled={busy} onClick={() => setCamera('qr')}>Pindai QR</button>
          </>}
        </div>
        <label htmlFor="attendance-qr-input">Kode QR presensi</label>
        <input id="attendance-qr-input" autoComplete="off" spellCheck={false} value={token} maxLength={51}
          disabled={busy} required onChange={(change) => { setToken(change.target.value); requestKey.current = undefined; }} />
        <div className="employee-selfie">
          <div className="employee-selfie-heading"><Icon name="camera" /><h3>Swafoto</h3></div>
          {photo && <PhotoPreview photo={photo} />}
          {camera === 'selfie' ? cameraView : <button type="button" className="secondary" disabled={busy} onClick={() => setCamera('selfie')}>
            {photo ? 'Ambil ulang swafoto' : 'Buka kamera swafoto'}
          </button>}
        </div>
        <button type="submit" disabled={busy || !photo}>{busy ? 'Mengirim…' : 'Kirim presensi'}</button>
      </form>
      {message && <p role="alert" className="notice error">{message}</p>}
      {receipt && <div role="status" className="notice">
        <strong>Presensi {eventLabels[receipt.event].toLowerCase()} tercatat.</strong>
        <div>{dateText(receipt.businessDate)} · {timeText(receipt.happenedAt)} · {statusLabels[receipt.status]}</div>
      </div>}
    </section>
    <History revision={revision} onExpired={onExpired} />
  </main>;
}

function History({ revision, onExpired }: { revision: number; onExpired: () => void }) {
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<AttendanceHistory>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [evidence, setEvidence] = useState<string>();
  const [photoError, setPhotoError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setHistory(undefined);
    setError('');
    setEvidence(undefined);
    void attendanceHistory(page, controller.signal).then((result) => {
      if (!controller.signal.aborted) setHistory(result);
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof AuthRequestError && failure.status === 401) onExpired();
      else setError(attendanceErrorText(failure));
    });
    return () => controller.abort();
  }, [page, revision, retry, onExpired]);
  return <section className="attendance-panel" aria-labelledby="attendance-history-title">
    <h2 id="attendance-history-title">Riwayat presensi</h2>
    {error ? <div>
      <p role="alert" className="notice error">{error}</p>
      <button type="button" className="secondary" onClick={() => setRetry((value) => value + 1)}>Coba lagi</button>
    </div> : !history ? <p role="status">Memuat riwayat…</p>
      : history.items.length === 0 ? <p>Belum ada catatan presensi.</p>
        : <ul className="attendance-history">{history.items.map((item) => <li key={item.id}>
          <strong>{dateText(item.businessDate)}</strong>
          <span>{statusLabels[item.status]}</span>
          <span>Masuk {timeText(item.checkInAt)}</span>
          <span>{item.checkOutAt ? 'Pulang ' + timeText(item.checkOutAt) : 'Belum pulang'}</span>
          <div className="attendance-actions">{item.evidence.map(({ id, event }) =>
            <button type="button" className="secondary" key={id} onClick={() => { setPhotoError(false); setEvidence(id); }}>
              Bukti {eventLabels[event].toLowerCase()}
            </button>)}</div>
        </li>)}</ul>}
    {evidence && <section className="attendance-evidence-preview" aria-label="Bukti presensi">
      {photoError ? <p role="alert" className="notice error">Bukti presensi tidak dapat dimuat.</p>
        : <img className="attendance-photo" src={'/api/attendance/evidence/' + encodeURIComponent(evidence)}
          alt="Bukti swafoto presensi" onError={() => setPhotoError(true)} />}
      <button type="button" className="secondary" onClick={() => setEvidence(undefined)}>Tutup bukti</button>
    </section>}
    {history && (page > 1 || history.hasNext) && <nav className="attendance-actions" aria-label="Halaman riwayat">
      <button type="button" className="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Sebelumnya</button>
      <span>Halaman {page}</span>
      <button type="button" className="secondary" disabled={!history.hasNext} onClick={() => setPage(page + 1)}>Berikutnya</button>
    </nav>}
  </section>;
}
