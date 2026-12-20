import { useEffect, useState } from 'react';
import type { AttendanceHistory } from '@sipdes/contracts';
import { attendanceHistory } from './attendance-api';
import { AuthRequestError } from './auth-api';
import { EmployeeMenu, useEmployeeIdentity } from './employee-mobile';
import { Icon } from './icons';
import './employee-home.css';

type AttendanceDay = Pick<AttendanceHistory['items'][number], 'status' | 'checkInAt' | 'checkOutAt'>;
type AttendanceState = { kind: 'loading' | 'unavailable' } | { kind: 'ready'; today?: AttendanceDay };
const timeZone = 'Asia/Jakarta';
const day = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone });
const date = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone });
const clock = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone });
const status = { present: 'Tepat waktu', late: 'Terlambat' };

function AttendanceTime({ label, value }: { label: string; value?: string | null }) {
  return <div className="employee-home-time">
    <dt>{label}</dt>
    <dd>{value ? <time dateTime={value}>{clock.format(new Date(value))}</time>
      : <><span aria-hidden="true">--:--</span><span className="employee-home-sr">Belum tercatat</span></>}</dd>
  </div>;
}

export function EmployeeDashboard({ username, onExpired }: { username: string; onExpired: () => void }) {
  const identity = useEmployeeIdentity(onExpired);
  const [attendance, setAttendance] = useState<AttendanceState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const today = attendance.kind === 'ready' ? attendance.today : undefined;
  useEffect(() => {
    const controller = new AbortController();
    void attendanceHistory(1, controller.signal).then(({ items }) => {
      const record = items.find(({ businessDate }) => businessDate === day.format(new Date()));
      if (controller.signal.aborted) return;
      setAttendance({ kind: 'ready', today: record && {
        status: record.status, checkInAt: record.checkInAt, checkOutAt: record.checkOutAt,
      } });
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      if (failure instanceof AuthRequestError && failure.status === 401) onExpired();
      else setAttendance({ kind: 'unavailable' });
    });
    return () => controller.abort();
  }, [attempt, onExpired]);

  return <div className="employee-home">
    <div className="employee-home-hero">
      <div className="employee-home-inner">
        <div className="employee-home-identity">
          <span className="employee-home-avatar"><Icon name="account" /></span>
          <div><p className="employee-home-greeting">Selamat datang,</p>
            <h1>{identity.kind === 'ready' ? identity.employee.name : username}</h1>
            {identity.kind === 'ready' && <p className="employee-home-code">{identity.employee.employeeCode}</p>}
          </div>
        </div>
        <p className="employee-home-date"><Icon name="calendar" />
          <time dateTime={day.format(new Date())}>{date.format(new Date())}</time>
        </p>
      </div>
    </div>
    <div className="employee-home-inner employee-home-body">
      <section className="employee-home-attendance" aria-labelledby="attendance-today">
        <h2 id="attendance-today">Presensi hari ini</h2>
        {attendance.kind === 'unavailable' ? <div className="employee-home-error">
          <p role="alert" className="notice error">Catatan hari ini belum dapat dimuat.</p>
          <button className="secondary" type="button" onClick={() => {
            setAttendance({ kind: 'loading' });
            setAttempt((value) => value + 1);
          }}>Coba lagi</button>
        </div> : attendance.kind === 'loading' ? <p role="status" className="employee-home-status">Memeriksa catatan hari ini…</p>
          : <>
            <p className="employee-home-status" data-status={today?.status ?? 'unrecorded'}>
              {today ? status[today.status] : 'Belum ada catatan presensi hari ini.'}
            </p>
            <dl className="employee-home-times">
              <AttendanceTime label="Masuk" value={today?.checkInAt} />
              <AttendanceTime label="Pulang" value={today?.checkOutAt} />
            </dl>
          </>}
      </section>
      <EmployeeMenu />
    </div>
  </div>;
}
