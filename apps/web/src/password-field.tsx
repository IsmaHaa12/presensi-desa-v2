import { useEffect, useState } from 'react';
import { Icon, type IconName } from './icons';

export function PasswordField({ id, label, guidance, busy, maxLength, minLength, newPassword = false, leadingIcon }: {
  id: string; label: string; guidance: string; busy: boolean; maxLength: number; minLength?: number; newPassword?: boolean;
  leadingIcon?: IconName;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => { if (busy) setVisible(false); }, [busy]);
  return <>
    <label htmlFor={id}>{label}</label>
    <div className={leadingIcon ? 'password-entry sign-in-field' : 'password-entry'} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setVisible(false);
    }}>
      {leadingIcon && <Icon name={leadingIcon} />}
      <input id={id} name="password" type={visible ? 'text' : 'password'} required minLength={minLength}
        maxLength={maxLength} autoComplete={newPassword ? 'new-password' : 'current-password'} aria-describedby={id + '-hint'} />
      <button type="button" className="icon-button" aria-label={visible ? 'Sembunyikan sandi' : 'Tampilkan sandi'}
        aria-controls={id} disabled={busy} onClick={() => setVisible((value) => !value)}>
        <Icon name={visible ? 'eyeOff' : 'eye'} />
      </button>
    </div>
    <small className="field-hint" id={id + '-hint'}>{guidance}</small>
  </>;
}
