import { useState, type FormEvent } from 'react';
import type { MfaProof, MfaStage, SessionResponse } from '@sipdes/contracts';
import { AuthRequestError, beginMfaEnrollment, revokeMfa, verifyMfa } from './auth-api';
import { PasswordField } from './password-field';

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
  const numeric = !enrolling && method === 'totp';
  const label = enrolling ? 'Kode aktivasi MFA' : numeric ? 'Kode autentikator' : 'Kode pemulihan';
  const instructions = enrolling ? 'Masukkan kode aktivasi dari administrator untuk menyiapkan autentikator.'
    : numeric ? 'Masukkan 6 angka terbaru dari aplikasi autentikator.'
    : 'Masukkan salah satu kode pemulihan yang belum digunakan.';
  return (
    <>
      <h1 id="login-title">{stage === 'enrollment' ? 'Aktifkan MFA' : 'Verifikasi MFA'}</h1>
      {secret && <p>Tambahkan kunci ini secara manual di aplikasi autentikator. Simpan kunci untuk Anda sendiri.
        <code className="secret">{secret}</code></p>}
      {error && <p role="alert" className="notice error">{error}</p>}
      <form onSubmit={submit} aria-busy={busy}>
        <label htmlFor="mfa-code">{label}</label>
        <input key={label} id="mfa-code" name="code" className="otp-input" aria-describedby="mfa-code-hint"
          autoComplete={numeric ? 'one-time-code' : 'off'} autoCapitalize="none" spellCheck={false}
          inputMode={numeric ? 'numeric' : 'text'} pattern={numeric ? '[0-9]{6}' : undefined}
          required maxLength={enrolling ? 43 : numeric ? 6 : 22} />
        <small id="mfa-code-hint" className="field-hint">{instructions}</small>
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
  const [method, setMethod] = useState<MfaProof['method']>('totp');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    event.currentTarget.reset();
    const submittedMethod = method;
    setMethod('totp');
    setBusy(true);
    setError('');
    try {
      await revokeMfa(String(fields.get('password') ?? ''), { method: submittedMethod, code: String(fields.get('code') ?? '').trim() });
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
      <PasswordField id="revoke-password" label="Kata sandi saat ini" busy={busy} maxLength={256}
        guidance="Masukkan kata sandi akun administrator Anda." />
      <label htmlFor="revoke-method">Metode verifikasi</label>
      <select id="revoke-method" name="method" value={method} onChange={(event) =>
        setMethod(event.target.value === 'recovery' ? 'recovery' : 'totp')}>
        <option value="totp">Autentikator</option><option value="recovery">Kode pemulihan</option>
      </select>
      <label htmlFor="revoke-code">Kode verifikasi</label>
      <input key={method} id="revoke-code" name="code" className="otp-input" aria-describedby="revoke-code-hint"
        autoComplete={method === 'totp' ? 'one-time-code' : 'off'} autoCapitalize="none"
        inputMode={method === 'totp' ? 'numeric' : 'text'} pattern={method === 'totp' ? '[0-9]{6}' : undefined}
        maxLength={method === 'totp' ? 6 : 22} required />
      <small id="revoke-code-hint" className="field-hint">{method === 'totp'
        ? 'Masukkan 6 angka terbaru dari aplikasi autentikator.' : 'Gunakan kode pemulihan yang belum dipakai.'}</small>
      <button type="submit" disabled={busy}>Konfirmasi pencabutan</button>
    </form>
  </details>;
}
