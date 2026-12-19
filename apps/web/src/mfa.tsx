import { useState, type FormEvent } from 'react';
import type { MfaProof, MfaStage, SessionResponse } from '@sipdes/contracts';
import { AuthRequestError, beginMfaEnrollment, revokeMfa, verifyMfa } from './auth-api';

function errorText(error: unknown) {
  if (error instanceof AuthRequestError && error.status === 429) {
    return 'Terlalu banyak percobaan. Tunggu satu menit sebelum mencoba lagi.';
  }
  return 'Verifikasi gagal. Periksa kode yang terbaru atau mulai masuk kembali.';
}

export function MfaVerification({ stage, onComplete, onCancel }: {
  stage: MfaStage;
  onComplete: (session: SessionResponse, codes?: string[]) => void;
  onCancel: () => void;
}) {
  const [secret, setSecret] = useState<string>();
  const [method, setMethod] = useState<MfaProof['method']>('totp');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const code = String(new FormData(form).get('code') ?? '').trim();
    form.reset();
    setBusy(true);
    setError('');
    try {
      if (stage === 'enrollment' && !secret) setSecret((await beginMfaEnrollment(code)).secret);
      else {
        const result = await verifyMfa({ method, code });
        setSecret(undefined);
        onComplete(result.session, result.recoveryCodes);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const enrolling = stage === 'enrollment' && !secret;
  const label = enrolling ? 'Kode aktivasi MFA' : method === 'totp' ? 'Kode autentikator' : 'Kode pemulihan';
  return (
    <>
      <h1 id="login-title">{stage === 'enrollment' ? 'Aktifkan MFA' : 'Verifikasi MFA'}</h1>
      {secret && <p>Tambahkan kunci ini ke aplikasi autentikator.<br /><code className="secret">{secret}</code></p>}
      {error && <p role="alert" className="notice error">{error}</p>}
      <form onSubmit={submit} aria-busy={busy}>
        <label htmlFor="mfa-code">{label}</label>
        <input id="mfa-code" name="code" autoComplete={enrolling ? 'off' : 'one-time-code'}
          autoCapitalize="none" inputMode={!enrolling && method === 'totp' ? 'numeric' : 'text'}
          required maxLength={enrolling ? 43 : method === 'totp' ? 6 : 22} />
        <button type="submit" disabled={busy}>{enrolling ? 'Siapkan MFA' : 'Verifikasi'}</button>
        {stage === 'mfa' && <button type="button" className="secondary" disabled={busy}
          onClick={() => setMethod((current) => current === 'totp' ? 'recovery' : 'totp')}>
          {method === 'totp' ? 'Gunakan kode pemulihan' : 'Gunakan autentikator'}
        </button>}
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Kembali ke masuk</button>
      </form>
    </>
  );
}

export function MfaRevocation({ onRevoked }: { onRevoked: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    event.currentTarget.reset();
    const method = fields.get('method') === 'recovery' ? 'recovery' : 'totp';
    setBusy(true);
    setError('');
    try {
      await revokeMfa(String(fields.get('password') ?? ''), { method, code: String(fields.get('code') ?? '').trim() });
      onRevoked();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return <details>
    <summary>Cabut MFA</summary>
    <p>Pencabutan mengakhiri semua sesi. Anda memerlukan kode aktivasi baru untuk masuk kembali.</p>
    {error && <p role="alert" className="notice error">{error}</p>}
    <form onSubmit={submit} aria-busy={busy}>
      <label htmlFor="revoke-password">Kata sandi saat ini</label>
      <input id="revoke-password" type="password" name="password" autoComplete="current-password" maxLength={256} required />
      <label htmlFor="revoke-method">Metode verifikasi</label>
      <select id="revoke-method" name="method"><option value="totp">Autentikator</option><option value="recovery">Kode pemulihan</option></select>
      <label htmlFor="revoke-code">Kode verifikasi</label>
      <input id="revoke-code" name="code" autoComplete="one-time-code" autoCapitalize="none" maxLength={22} required />
      <button type="submit" disabled={busy}>Konfirmasi pencabutan</button>
    </form>
  </details>;
}
