import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  attendanceErrors, attendanceHistorySchema, qrChallengeSchema, receiptSchema, type AttendanceEvent, type Role,
} from '@sipdes/contracts';
import { attendanceReport, leaveDetail, leaveErrors, leaveId, leavePage, pdfReportResponse } from '@sipdes/contracts';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { AttendanceClock, businessDay, dateOnly } from '../src/attendance/attendance-clock.js';
import { EvidenceStorage, maxEvidenceBytes, sha256 } from '../src/attendance/evidence.js';
import { tokenDigest } from '../src/auth/auth-http.js';
import { MfaVault, newMfaSecret } from '../src/auth/mfa-crypto.js';
import { createPostgresAdapter, PrismaService } from '../src/database/prisma.service.js';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { PdfData } from '../src/reporting/pdf-data.js';
import { ReportingClock } from '../src/reporting/reporting-sql.js';
import { createEvidenceFixture } from './evidence-fixture.js';
import { applyTestRuntimeGrants, createTestDatabase } from './test-database.js';

const roleName = 'sipdes_test_api_' + randomUUID().replaceAll('-', '');
const browserOrigin = 'http://127.0.0.1:5173';
let app: NestExpressApplication | undefined;
let db: PrismaClient;
let isolated: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let files: Awaited<ReturnType<typeof createEvidenceFixture>> | undefined;
let api: string;
let writtenRole = false;
let now: Date;
let index = 0;
let jpeg: Buffer;
let admin: Actor;

type Actor = { id: bigint; cookie: string; employeeId?: bigint };
function time(value: string) { return new Date('1970-01-01T' + value + 'Z'); }
function syntheticImage(width = 320, height = 240) {
  return sharp({ create: { width, height, channels: 3, background: { r: 94, g: 133, b: 116 } } });
}

beforeAll(async () => {
  isolated = await createTestDatabase();
  files = await createEvidenceFixture();
  db = new PrismaClient({ adapter: createPostgresAdapter(isolated.url) });
  const secret = randomBytes(24).toString('hex');
  await db.$executeRaw(Prisma.raw('CREATE ROLE "' + roleName + '" LOGIN PASSWORD \'' + secret + '\''));
  writtenRole = true;
  await applyTestRuntimeGrants(db, isolated.schema, roleName);
  const runtimeUrl = new URL(isolated.url);
  runtimeUrl.username = roleName;
  runtimeUrl.password = secret;
  vi.stubEnv('DATABASE_URL', runtimeUrl.href);
  vi.stubEnv('ATTENDANCE_EVIDENCE_DIR', files.path);
  vi.stubEnv('AUTH_ALLOW_INSECURE_LOCAL_HTTP', 'true');
  vi.stubEnv('AUTH_ORIGIN', browserOrigin);
  vi.stubEnv('AUTH_MFA_KEY', randomBytes(32).toString('base64url'));
  app = await createApp(false);
  vi.spyOn(app.get(AttendanceClock), 'now').mockImplementation(async () => new Date(now));
  await app.listen(0, '127.0.0.1');
  api = await app.getUrl() + '/api';
  admin = await actor('admin');
  jpeg = await syntheticImage().withExif({ IFD0: { Artist: 'Synthetic fixture metadata' } }).jpeg().toBuffer();
});

beforeEach(() => { now = new Date(Date.UTC(2032, 0, ++index * 2, 1, 5)); });

afterAll(async () => {
  try {
    await app?.close();
    await isolated?.dispose();
    if (writtenRole) await db.$executeRaw(Prisma.raw('DROP ROLE "' + roleName + '"'));
  } finally {
    vi.unstubAllEnvs();
    await db?.$disconnect();
    await files?.dispose();
  }
});

async function actor(role: Role, employeeActive = true, updatedAt?: Date): Promise<Actor> {
  const user = await db.user.create({ data: {
    username: 'synthetic-' + randomUUID(), passwordHash: 'fixture-no-password', role,
  } });
  if (role === 'admin') {
    await db.adminMfa.create({ data: {
      userId: user.id, lastUsedStep: 1n, encryptedSecret: app!.get(MfaVault).encrypt(user.id, newMfaSecret()),
    } });
  }
  const employee = role === 'employee' ? await db.employee.create({
    data: { userId: user.id, active: employeeActive, name: 'Pegawai Presensi Contoh', position: 'Simulasi', updatedAt },
  }) : undefined;
  const token = randomBytes(32).toString('base64url');
  await db.authSession.create({ data: {
    userId: user.id, tokenDigest: tokenDigest(token), idleExpiresAt: new Date(Date.now() + 60_000),
    absoluteExpiresAt: new Date(Date.now() + 300_000), mfaVerifiedAt: role === 'admin' ? new Date() : null,
  } });
  return { id: user.id, employeeId: employee?.id, cookie: 'sipdes_local_session=' + token };
}

async function shift(day = businessDay(now), start = '08:00:00', end = '16:00:00') {
  const date = dateOnly(day);
  return db.workSchedule.create({ data: {
    weekday: date.getUTCDay() || 7, startTime: time(start), endTime: time(end), graceMinutes: 5,
    effectiveFrom: date, effectiveTo: date,
  } });
}

function get(path: string, caller?: Actor) {
  return fetch(api + path, { headers: caller ? { cookie: caller.cookie } : {} });
}

async function write(path: string, caller: Actor, init: RequestInit) {
  const response = await get('/auth/csrf', caller);
  const { csrfToken } = await response.json() as { csrfToken: string };
  const csrfCookie = response.headers.getSetCookie()[0].split(';')[0];
  return fetch(api + path, {
    ...init, method: init.method ?? 'POST',
    headers: { cookie: caller.cookie + '; ' + csrfCookie, origin: browserOrigin, 'x-csrf-token': csrfToken, ...init.headers },
  });
}

function json(path: string, caller: Actor, payload: unknown, method = 'POST') {
  return write('/attendance' + path, caller, {
    method, body: JSON.stringify(payload), headers: { 'content-type': 'application/json' },
  });
}

const pdfPath = '/reports/attendance/pdf';
const preparePdf = (caller: Actor, body: unknown) => write(pdfPath, caller, {
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const readPdf = (caller: Actor, reportId: string, mode = 'preview') => fetch(api + pdfPath + '/' + mode, {
  headers: { cookie: caller.cookie, 'X-Sipdes-Report': reportId },
});

it('records prospective lifecycle changes and rejects a competing change and overlapping history', async () => {
  const legacy = await actor('employee', false);
  const employeeId = legacy.employeeId!;
  const timeline = () => db.employeeEmploymentInterval.findMany({ where: { employeeId }, orderBy: { id: 'asc' } });
  expect(await timeline()).toEqual([]);
  const status = (version: number, value: string) => write('/employees/' + employeeId + '/status', admin, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version, status: value }),
  });
  expect((await status(1, 'active')).status).toBe(200);
  const competition = await Promise.all([status(2, 'inactive'), status(2, 'inactive')]);
  expect(competition.map((item) => item.status).sort()).toEqual([200, 409]);
  expect((await status(3, 'active')).status).toBe(200);
  const intervals = await timeline();
  expect(intervals.map(({ employed }) => employed)).toEqual([true, false, true]);
  expect(intervals[0].effectiveTo).toEqual(intervals[1].effectiveFrom);
  expect(intervals[1].effectiveTo).toEqual(intervals[2].effectiveFrom);
  expect(intervals[0].closedEventId).toBe(intervals[1].openedEventId);
  expect(await db.authSession.count({ where: { userId: legacy.id, revokedAt: { not: null } } })).toBe(1);
  expect((await get('/auth/me', legacy)).status).toBe(401);
  await expect(db.employeeEmploymentInterval.create({ data: {
    employeeId, employed: false, openedEventId: intervals[0].openedEventId, closedEventId: intervals[1].openedEventId,
    effectiveFrom: intervals[0].effectiveFrom, effectiveTo: new Date(intervals[2].effectiveFrom.getTime() + 1),
  } })).rejects.toThrow(/employment_no_overlap/);
  // Retain the empty roster fixture used by the following export test.
  await db.employeeEmploymentInterval.deleteMany({ where: { employeeId } });
  await db.employee.delete({ where: { id: employeeId } });
});

it('exports an empty office PDF with MFA and rejects other sessions, expiry, and revocation', async () => {
  const owner = await actor('admin');
  const employee = await db.user.create({ data: {
    username: 'synthetic-' + randomUUID(), passwordHash: 'fixture-no-password', role: 'employee',
  } });
  const other = await actor('admin');
  const token = randomBytes(32).toString('base64url');
  const session = (userId: bigint, mfa: boolean) => db.authSession.create({ data: {
    userId, tokenDigest: tokenDigest(token), idleExpiresAt: new Date(Date.now() + 60_000),
    absoluteExpiresAt: new Date(Date.now() + 300_000), mfaVerifiedAt: mfa ? new Date() : null,
  } });
  const caller = { id: employee.id, cookie: 'sipdes_local_session=' + token };
  const employeeSession = await session(employee.id, false);
  const input = { kind: 'daily', date: '2024-02-29' };
  expect((await preparePdf(caller, input)).status).toBe(403);
  expect((await get(pdfPath + '/preview')).status).toBe(401);
  expect((await fetch(api + pdfPath, { method: 'POST', headers: {
    cookie: owner.cookie, origin: browserOrigin, 'content-type': 'application/json',
  }, body: JSON.stringify(input) })).status).toBe(403);
  expect((await preparePdf(owner, { ...input, date: '2023-02-29' })).status).toBe(400);
  const made = await preparePdf(owner, input);
  expect(made.status).toBe(201);
  expect(made.headers.get('cache-control')).toContain('no-store');
  const prepared = pdfReportResponse.parse(await made.json());
  expect(prepared.empty).toBe(true);
  expect((await readPdf(other, prepared.reportId)).status).toBe(404);
  expect((await readPdf(caller, prepared.reportId)).status).toBe(403);
  await db.authSession.delete({ where: { id: employeeSession.id } });
  await session(owner.id, true);
  expect((await readPdf({ ...caller, id: owner.id }, prepared.reportId)).status).toBe(404);
  const inline = await readPdf(owner, prepared.reportId);
  const download = await readPdf(owner, prepared.reportId, 'download');
  expect(inline.headers.get('content-disposition')).toMatch(/^inline;/);
  expect(download.headers.get('content-disposition')).toMatch(/^attachment;/);
  expect(inline.headers.get('cache-control')).toBe('private, no-store');
  const bytes = Buffer.from(await inline.arrayBuffer());
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true);
  const pretendExpiry = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(prepared.expiresAt) + 1);
  try {
    expect((await readPdf(owner, prepared.reportId)).status).toBe(404);
  } finally { pretendExpiry.mockRestore(); }
  const again = pdfReportResponse.parse(await (await preparePdf(owner, input)).json());
  await db.authSession.updateMany({ where: { userId: owner.id }, data: { revokedAt: new Date() } });
  expect((await readPdf(owner, again.reportId)).status).toBe(401);
});

it('reconciles leap-month PDF snapshots with attendance, leave, and unknown history', async () => {
  const staff = await db.employee.create({ data: {
    employeeCode: 'SIM-PDF-COUNT', name: 'Pegawai PDF Simulasi', position: 'Jabatan simulasi', active: false,
  } });
  for (const date of ['2024-02-26', '2024-02-27', '2024-02-28', '2024-02-29']) await shift(date);
  await db.attendance.create({ data: {
    employeeId: staff.id, businessDate: dateOnly('2024-02-26'),
    checkInAt: new Date('2024-02-26T01:03Z'), status: 'present',
    scheduledStartAt: new Date('2024-02-26T01:00Z'), scheduledEndAt: new Date('2024-02-26T09:00Z'), graceMinutes: 5,
  } });
  const revocable = await db.leaveRequest.create({ data: {
    employeeId: staff.id, category: 'sakit', startDate: dateOnly('2024-02-27'), endDate: dateOnly('2024-02-28'),
    status: 'cancelled', reason: 'Rahasia sintetis', decidedById: admin.id, decidedAt: new Date('2024-02-25T01:00Z'),
    revokedAt: new Date('2024-02-27T17:00Z'), revokedWorkdays: [dateOnly('2024-02-27'), dateOnly('2024-02-28')],
  } });
  const data = app!.get(PdfData);
  const month = await data.snapshot({ kind: 'monthly', month: '2024-02' });
  expect(month.to).toBe('2024-02-29');
  if (month.kind !== 'monthly') throw new Error('Expected monthly snapshot.');
  const row = month.rows.find(({ employeeCode }) => employeeCode === staff.employeeCode)!;
  expect(row).toMatchObject({ hadir: 1, sakit: 1, missingCheckout: 1, unknown: 2, off: 25, pending: 0, unresolved: 0 });
  expect(row.hadir + row.izin + row.sakit + row.cuti + row.dinas + row.unknown + row.off + row.pending + row.unresolved).toBe(29);
  for (const [instant, expected] of [
    ['2024-02-27T16:59:59.999999Z', 'unknown'],
    ['2024-02-27T17:00:00.000000Z', 'leave'],
    ['2024-02-27T17:00:00.000001Z', 'leave'],
  ] as const) {
    // SQL keeps microseconds that JavaScript Date cannot represent.
    await db.$executeRaw`UPDATE ${app!.get(PrismaService).table('leave_requests')}
      SET revoked_at = ${instant}::timestamptz WHERE id = ${revocable.id}`;
    const jsonReport = await report(admin, '2024-02-27', '2024-02-27', staff.employeeCode);
    const projection = await data.snapshot({ kind: 'daily', date: '2024-02-27' });
    expect(jsonReport.days[0].status).toBe(expected);
    expect(projection.rows.find((entry) => entry.employeeCode === staff.employeeCode)).toMatchObject({ status: expected });
  }
  expect(JSON.stringify(month)).not.toContain('Rahasia sintetis');
  const item = await data.snapshot({ kind: 'individual', employeeCode: staff.employeeCode, from: '2024-02-26', to: '2024-02-29' });
  expect(item.rows.map((entry) => 'status' in entry && entry.status)).toEqual(['present', 'leave', 'unknown', 'unknown']);
  const daily = await data.snapshot({ kind: 'daily', date: '2024-02-26' });
  expect(daily.rows.find(({ employeeCode }) => employeeCode === staff.employeeCode)).toMatchObject({ status: 'present', checkOutAt: null });
  await db.leaveRequest.create({ data: {
    employeeId: staff.id, category: 'cuti', startDate: dateOnly('2024-02-27'), endDate: dateOnly('2024-02-27'),
    status: 'cancelled', reason: 'Alasan rahasia lainnya', decidedById: admin.id, decidedAt: new Date('2024-02-25T01:00Z'),
    revokedAt: new Date('2024-02-27T18:00Z'), revokedWorkdays: [dateOnly('2024-02-27')],
  } });
  const conflicting = await data.snapshot({ kind: 'monthly', month: '2024-02' });
  expect(conflicting.rows.find(({ employeeCode }) => employeeCode === staff.employeeCode)).toMatchObject({
    sakit: 0, cuti: 0, unresolved: 1, hadir: 1, missingCheckout: 1,
  });
  expect(JSON.stringify(conflicting)).not.toContain('Alasan rahasia lainnya');
});

it('rejects an oversized PDF roster without truncating employees', async () => {
  const prefix = 'SIM-' + randomUUID().slice(0, 8).toUpperCase() + '-';
  const existing = await db.employee.count();
  await db.employee.createMany({ data: Array.from({ length: 500 - existing }, (_, i) => ({
    employeeCode: prefix + i, name: 'Pegawai Simulasi ' + i, position: 'Jabatan simulasi',
  })) });
  try {
    const generator = await actor('admin');
    const large = await app!.get(PdfData).snapshot({ kind: 'monthly', month: '2024-01' });
    expect(large.total).toBe(500);
    expect(large.rows).toHaveLength(500);
    await db.employee.create({ data: { employeeCode: prefix + 'EXTRA', name: 'Pegawai Simulasi', position: 'Jabatan simulasi' } });
    expect((await preparePdf(generator, { kind: 'monthly', month: '2024-02' })).status).toBe(422);
  } finally {
    await db.employee.deleteMany({ where: { employeeCode: { startsWith: prefix } } });
  }
});

it('shares full-shift rules across formats at the Jakarta leap-day boundary', async () => {
  const worker = await db.employee.create({ data: { name: 'Riwayat Simulasi', position: 'Simulasi' } });
  const days = ['2020-02-26', '2020-02-27', '2020-02-28', '2020-02-29'];
  for (const date of days) await shift(date);
  const event = await db.auditEvent.create({ data: { action: 'fixture.employment', targetType: 'employee', targetId: String(worker.id) } });
  const interval = (employed: boolean, from: string, to: string) => ({
    employeeId: worker.id, employed, effectiveFrom: new Date(from), effectiveTo: new Date(to),
    openedEventId: event.id, closedEventId: event.id,
  });
  await db.employeeEmploymentInterval.createMany({ data: [
    interval(true, '2020-02-26T01:00Z', '2020-02-26T09:00Z'),
    interval(false, '2020-02-27T01:00Z', '2020-02-27T09:00Z'),
    interval(true, '2020-02-28T01:00:00.001Z', '2020-02-28T09:00Z'),
    interval(true, '2020-02-29T01:00Z', '2020-02-29T09:00Z'),
  ] });
  const clock = vi.spyOn(app!.get(ReportingClock), 'instant');
  const data = app!.get(PdfData);
  try {
    for (const instant of ['2020-02-28T16:59:59.999999Z', '2020-02-28T17:00:00.000000Z', '2020-02-28T17:00:00.000001Z']) {
      clock.mockReturnValue(Prisma.sql`${instant}::timestamptz`);
      const beforeBoundary = instant.includes('16:59');
      const through = beforeBoundary ? days[2] : days[3];
      const expected = ['absent', 'off', beforeBoundary ? 'pending' : 'unknown', 'pending'];
      expect((await report(admin, days[0], days[3], worker.employeeCode)).days.map((day) => day.status)).toEqual(expected);
      const pdf = await data.snapshot({ kind: 'individual', employeeCode: worker.employeeCode, from: days[0], to: through });
      expect(pdf.rows.map((row) => 'status' in row ? row.status : null)).toEqual(expected.slice(0, beforeBoundary ? 3 : 4));
      const daily = await data.snapshot({ kind: 'daily', date: through });
      expect(daily.rows.find((row) => row.employeeCode === worker.employeeCode)).toMatchObject({ status: 'pending' });
      const monthly = await data.snapshot({ kind: 'monthly', month: '2020-02' });
      expect(monthly.to).toBe(through);
      expect(monthly.rows.find((row) => row.employeeCode === worker.employeeCode)).toMatchObject({ absent: 1 });
    }
    clock.mockReturnValue(Prisma.sql`'2020-03-01T00:00:00Z'::timestamptz`);
    await db.employee.update({ where: { id: worker.id }, data: { name: 'Nama Simulasi Diperbarui' } });
    expect((await report(admin, days[0], days[3], worker.employeeCode)).days.map((day) => day.status))
      .toEqual(['absent', 'off', 'unknown', 'absent']);
    const inactiveDay = dateOnly(days[1]);
    const proposed = await db.leaveRequest.create({ data: {
      employeeId: worker.id, startDate: inactiveDay, endDate: inactiveDay, category: 'izin', reason: 'Simulasi gap',
    } });
    await rejected(await decision(String(proposed.id), 'approve'), 409, leaveErrors.schedule);
    await db.leaveRequest.update({ where: { id: proposed.id }, data: {
      status: 'approved', decidedById: admin.id, decidedAt: new Date('2020-02-25T00:00Z'),
    } });
    await db.leaveDay.create({ data: { leaveRequestId: proposed.id, employeeId: worker.id, businessDate: inactiveDay } });
    expect((await report(admin, days[1], days[1], worker.employeeCode)).days[0].status).toBe('leave');
  } finally { clock.mockRestore(); }
});

async function challenge(purpose: AttendanceEvent = 'check_in') {
  const response = await json('/challenges', admin, { purpose });
  expect(response.status).toBe(201);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return qrChallengeSchema.parse(await response.json());
}

function submit(caller: Actor, token: string, event: AttendanceEvent = 'check_in', key: string = randomUUID(),
  data = jpeg, mime = 'image/jpeg') {
  return write('/attendance/events/' + event, caller, {
    body: Uint8Array.from(data),
    headers: { 'content-type': mime, 'x-sipdes-qr': token, 'idempotency-key': key },
  });
}

async function accepted(response: Response) {
  expect(response.status).toBe(200);
  return receiptSchema.parse(await response.json());
}

async function rejected(response: Response, status: number, message?: string) {
  expect(response.status).toBe(status);
  if (message) expect(await response.json()).toMatchObject({ message });
}

it('issues purpose-bound QR as an MFA administrator, stores only the digest, and refuses expired, revoked and wrong-purpose codes', async () => {
  const employee = await actor('employee');
  await shift();
  await rejected(await json('/challenges', employee, { purpose: 'check_in' }), 403);
  const qr = await challenge();
  expect(new Date(qr.expiresAt).getTime() - now.getTime()).toBe(90_000);
  expect(await db.qrChallenge.findUniqueOrThrow({ where: { id: BigInt(qr.id) } })).toMatchObject({
    tokenDigest: sha256(qr.token), purpose: 'check_in', issuerUserId: admin.id,
  });
  await rejected(await submit(employee, qr.token, 'check_out'), 409, attendanceErrors.challenge);
  await rejected(await json('/challenges/' + qr.id + '/revoke', admin, {}, 'PATCH'), 204);
  await rejected(await submit(employee, qr.token), 409, attendanceErrors.challenge);
  const expired = await challenge();
  now = new Date(expired.expiresAt);
  await rejected(await submit(employee, expired.token), 409, attendanceErrors.challenge);
  expect(await db.attendance.count({ where: { employeeId: employee.employeeId } })).toBe(0);
});

it('records check-in at the inclusive grace boundary and check-out against the retained shift snapshot', async () => {
  const employee = await actor('employee');
  const schedule = await shift();
  const start = await accepted(await submit(employee, (await challenge()).token));
  expect(start).toMatchObject({ status: 'present', businessDate: businessDay(now), happenedAt: now.toISOString() });
  // Checkout uses the original workday snapshot even after a policy adjustment.
  await db.workSchedule.update({ where: { id: schedule.id }, data: { graceMinutes: 1 } });
  now = new Date(now.getTime() + 8 * 60 * 60_000);
  const end = await accepted(await submit(employee, (await challenge('check_out')).token, 'check_out'));
  expect(end).toMatchObject({ id: start.id, happenedAt: now.toISOString() });
  const response = await get('/attendance/history', employee);
  expect(attendanceHistorySchema.parse(await response.json()).items[0]).toMatchObject({
    id: start.id, checkInAt: start.happenedAt, checkOutAt: end.happenedAt, graceMinutes: 5,
    evidence: [{ id: start.evidenceId, event: 'check_in' }, { id: end.evidenceId, event: 'check_out' }],
  });
});

it('permits a shared QR for different employees and serializes concurrent submissions by the same employee', async () => {
  await shift();
  const first = await actor('employee');
  const second = await actor('employee');
  const qr = await challenge();
  const results = await Promise.all([submit(first, qr.token), submit(first, qr.token), submit(second, qr.token)]);
  expect(results.map(({ status }) => status).sort()).toEqual([200, 200, 409]);
  expect(await results.find(({ status }) => status === 409)!.json()).toMatchObject({ message: attendanceErrors.replay });
  expect(await db.attendanceQrUse.count({ where: { challengeId: BigInt(qr.id) } })).toBe(2);
  const newQr = await challenge();
  await rejected(await submit(first, newQr.token), 409, attendanceErrors.duplicate);
  expect(await db.attendanceQrUse.count({ where: { challengeId: BigInt(newQr.id) } })).toBe(0);
});

it('returns the original receipt for concurrent and expired-QR idempotent retries and rejects changed image bytes', async () => {
  await shift();
  const employee = await actor('employee');
  const qr = await challenge();
  const key = randomUUID();
  const results = await Promise.all([submit(employee, qr.token, 'check_in', key), submit(employee, qr.token, 'check_in', key)]);
  const original = await accepted(results[0]);
  expect(await accepted(results[1])).toEqual(original);
  now = new Date(Date.parse(qr.expiresAt) + 1);
  expect(await accepted(await submit(employee, qr.token, 'check_in', key))).toEqual(original);
  const changed = await syntheticImage(321, 240).jpeg().toBuffer();
  await rejected(await submit(employee, qr.token, 'check_in', key, changed), 409, attendanceErrors.idempotency);
  expect(await db.attendanceEvidence.count({ where: { attendanceId: BigInt(original.id) } })).toBe(1);
});

it('uses the Jakarta business day across UTC midnight and blocks reuse of one QR across a Jakarta day boundary', async () => {
  const employee = await actor('employee');
  const earlier = businessDay(now);
  now = new Date(earlier + 'T16:59:30.000Z');
  await shift(earlier, '08:00:00', '23:59:59');
  const qr = await challenge();
  const first = await accepted(await submit(employee, qr.token));
  expect(first).toMatchObject({ businessDate: earlier, status: 'late' });
  now = new Date(now.getTime() + 40_000);
  const later = businessDay(now);
  expect(later).not.toBe(earlier);
  expect(now.toISOString().slice(0, 10)).toBe(earlier);
  await shift(later);
  await rejected(await submit(employee, qr.token), 409, attendanceErrors.replay);
  expect((await accepted(await submit(employee, (await challenge()).token))).businessDate).toBe(later);
});

it('enforces schedule presence, the shift-end boundary, holidays and check-in before checkout', async () => {
  const employee = await actor('employee');
  await rejected(await submit(employee, (await challenge('check_out')).token, 'check_out'), 409, attendanceErrors.missingCheckIn);
  await rejected(await submit(employee, (await challenge()).token), 409, attendanceErrors.schedule);
  await shift();
  now = new Date(businessDay(now) + 'T09:00:00Z');
  await rejected(await submit(employee, (await challenge()).token), 409, attendanceErrors.lateWindow);
  await rejected(await json('/holidays', admin, { date: businessDay(now), label: 'Libur Contoh' }), 204);
  await rejected(await submit(employee, (await challenge()).token), 409, attendanceErrors.holiday);
});

it('checks approved leave under the employee lock', async () => {
  const employee = await actor('employee');
  const day = dateOnly(businessDay(now));
  await shift();
  const leave = await db.leaveRequest.create({ data: {
    employeeId: employee.employeeId!, startDate: day, endDate: day, category: 'Simulasi',
    status: 'approved', reason: 'Synthetic', decidedById: admin.id, decidedAt: now,
  } });
  await db.leaveDay.create({ data: { employeeId: employee.employeeId!, leaveRequestId: leave.id, businessDate: day } });
  await rejected(await submit(employee, (await challenge()).token), 409, attendanceErrors.holiday);
});

it('rejects disabled accounts and an inactive employee even if the linked account still has a session', async () => {
  const disabled = await actor('employee');
  const inactive = await actor('employee', false);
  await db.employee.update({ where: { id: disabled.employeeId }, data: { active: false } });
  const qr = await challenge();
  await rejected(await submit(disabled, qr.token), 401);
  await rejected(await submit(inactive, qr.token), 403, attendanceErrors.unavailable);
});

it('rejects malformed, non-JPEG, oversized and excessive-dimension uploads without consuming the QR', async () => {
  const employee = await actor('employee');
  await shift();
  const qr = await challenge();
  await rejected(await submit(employee, qr.token, 'check_in', randomUUID(), Buffer.from([255, 216, 255, 217])), 400);
  const png = await syntheticImage().png().toBuffer();
  await rejected(await submit(employee, qr.token, 'check_in', randomUUID(), png), 400, attendanceErrors.image);
  await rejected(await submit(employee, qr.token, 'check_in', randomUUID(), png, 'image/png'), 415);
  await rejected(await submit(employee, qr.token, 'check_in', randomUUID(), Buffer.alloc(maxEvidenceBytes + 1)), 413);
  await rejected(await submit(employee, qr.token, 'check_in', randomUUID(), await syntheticImage(2000, 1500).jpeg().toBuffer()), 400);
  await accepted(await submit(employee, qr.token));
});

it('serves a metadata-stripped JPEG to the owner and conceals evidence from other employees and roles', async () => {
  const employee = await actor('employee');
  const other = await actor('employee');
  await shift();
  const item = await accepted(await submit(employee, (await challenge()).token));
  const path = '/attendance/evidence/' + item.evidenceId;
  const response = await get(path, employee);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('image/jpeg');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).exif).toBeUndefined();
  await rejected(await get(path, other), 404);
  await rejected(await get(path, admin), 403);
  await rejected(await get(path), 401);
  expect(attendanceHistorySchema.parse(await (await get('/attendance/history', other)).json()).items).toEqual([]);
  await rejected(await get('/attendance/history?employeeId=' + employee.employeeId, other), 400);
});

it('rolls attendance, evidence metadata, key and QR use back when audit insertion fails', async () => {
  await shift();
  const employee = await actor('employee');
  const qr = await challenge();
  const key = randomUUID();
  const table = Prisma.raw('"' + isolated!.schema + '"."audit_events"');
  const before = await readdir(files!.path);
  await db.$executeRaw`ALTER TABLE ${table} ADD CONSTRAINT no_check_in_fixture CHECK (action <> 'attendance.check_in') NOT VALID`;
  try {
    await rejected(await submit(employee, qr.token, 'check_in', key), 500);
    expect(await db.attendance.count({ where: { employeeId: employee.employeeId } })).toBe(0);
    expect(await db.attendanceQrUse.count({ where: { challengeId: BigInt(qr.id) } })).toBe(0);
    expect(await db.idempotencyKey.count({ where: { requestKey: key } })).toBe(0);
    expect((await readdir(files!.path)).sort()).toEqual(before.sort());
  } finally {
    await db.$executeRaw`ALTER TABLE ${table} DROP CONSTRAINT no_check_in_fixture`;
  }
  await accepted(await submit(employee, qr.token, 'check_in', key));
});

it('removes only old, unreferenced staged or published objects during private storage reconciliation', async () => {
  const employee = await actor('employee');
  await shift();
  const item = await accepted(await submit(employee, (await challenge()).token));
  const { objectKey } = await db.attendanceEvidence.findUniqueOrThrow({ where: { id: BigInt(item.evidenceId) } });
  const orphan = 'attendance-' + randomBytes(16).toString('hex') + '.jpg';
  const staged = 'attendance-' + randomBytes(16).toString('hex') + '.part';
  const fresh = 'attendance-' + randomBytes(16).toString('hex') + '.part';
  for (const name of [orphan, staged, fresh]) await writeFile(join(files!.path, name), jpeg);
  const older = new Date(Date.now() - 2 * 60 * 60_000);
  for (const name of [objectKey, orphan, staged]) await utimes(join(files!.path, name), older, older);
  await app!.get(EvidenceStorage).reconcile();
  const remaining = await readdir(files!.path);
  expect(remaining).toContain(objectKey);
  expect(remaining).toContain(fresh);
  expect(remaining).not.toContain(orphan);
  expect(remaining).not.toContain(staged);
});

it('lets administrators configure effective policy dates without overlapping weekday schedules', async () => {
  const day = businessDay(now);
  const weekday = dateOnly(day).getUTCDay() || 7;
  const schedule = { weekday, start: '08:00', end: '16:00', graceMinutes: 7, effectiveFrom: day, effectiveTo: null };
  const created = await json('/schedules', admin, schedule);
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: string };
  await rejected(await json('/schedules', admin, schedule), 409);
  await rejected(await json('/schedules/' + id + '/end', admin, { effectiveTo: day }, 'PATCH'), 204);
  const policy = await get('/attendance/policy', admin);
  expect(policy.status).toBe(200);
  expect(await policy.json()).toMatchObject({ schedules: expect.arrayContaining([{ id, ...schedule, effectiveTo: day }]) });
});

function leavePost(path: string, who: Actor, body: unknown) {
  return write('/leave/' + path, who, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
function leaveInput() {
  return { category: 'izin', startDate: businessDay(now), endDate: businessDay(now), reason: 'Keperluan simulasi' };
}
async function newRequest(who: Actor, input = leaveInput()) {
  const response = await leavePost('requests', who, input);
  expect(response.status).toBe(201);
  return leaveId.parse(await response.json()).id;
}
function decision(id: string, action = 'approve', reason?: string, who = admin) {
  return leavePost('admin/' + id + '/decision', who, { action, reason });
}
async function readDetail(id: string, who: Actor) {
  const response = await get('/leave/requests/' + id, who);
  expect(response.status).toBe(200);
  return leaveDetail.parse(await response.json());
}

it('accepts four categories, bounds dates and free text, and refuses server-owned fields', async () => {
  const worker = await actor('employee');
  for (const category of ['izin','sakit','cuti','dinas_luar']) await newRequest(worker, { ...leaveInput(), category });
  for (const fields of [{ category: 'other' }, { reason: ' ' }, { reason: 'a'.repeat(501) }, { startDate: '2031-02-29' },
    { endDate: '2020-01-01' }, { startDate: '2032-01-01', endDate: '2033-01-01' }, { employeeId: '1' }, { status: 'approved' }]) {
    await rejected(await leavePost('requests', worker, { ...leaveInput(), ...fields }), 400);
  }
  expect(await db.leaveRequest.count({ where: { employeeId: worker.employeeId } })).toBe(4);
});

it('isolates lists, detail, cancellation and administrative decisions by owner, role and MFA', async () => {
  const owner = await actor('employee'), other = await actor('employee'), supervisor = await actor('supervisor');
  const id = await newRequest(owner);
  const list = await get('/leave/requests', other);
  expect(leavePage.parse(await list.json()).items).toEqual([]);
  await rejected(await get('/leave/requests/' + id, other), 404);
  await rejected(await leavePost('requests/' + id + '/cancel', other, {}), 404);
  await rejected(await get('/leave/admin', supervisor), 403);
  await rejected(await decision(id, 'approve', undefined, other), 403);
  await rejected(await get('/leave/admin'), 401);
  const unverified = await actor('admin');
  await db.authSession.updateMany({ where: { userId: unverified.id }, data: { mfaVerifiedAt: null } });
  await rejected(await decision(id, 'approve', undefined, unverified), 401);
  await rejected(await get('/leave/requests?employeeId=1', owner), 400);
  const response = await get('/leave/admin?status=pending&category=izin&q=Presensi', admin);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(leavePage.parse(await response.json()).items.some((r) => r.id === id)).toBe(true);
});

it('refuses self-approval even with a verified administrator session', async () => {
  const changedRole = await actor('admin');
  const employee = await db.employee.create({ data: { userId: changedRole.id, name: 'Uji peran', position: 'Simulasi' } });
  const r = await db.leaveRequest.create({ data: { employeeId: employee.id, category: 'cuti', reason: 'Simulasi',
    startDate: now, endDate: now } });
  await rejected(await decision(String(r.id), 'approve', undefined, changedRole), 403, leaveErrors.forbidden);
});

it('allows only a pending owner cancellation and keeps rejected feedback private', async () => {
  const owner = await actor('employee'), id = await newRequest(owner);
  await rejected(await leavePost('requests/' + id + '/cancel', owner, {}), 200);
  await rejected(await leavePost('requests/' + id + '/cancel', owner, {}), 409);
  await rejected(await decision(id), 409);
  expect((await readDetail(id, owner)).status).toBe('cancelled');
  const rejectedId = await newRequest(owner);
  await rejected(await decision(rejectedId, 'reject'), 400);
  await rejected(await decision(rejectedId, 'reject', 'Simulasi keputusan'), 200);
  expect(await readDetail(rejectedId, owner)).toMatchObject({ status: 'rejected', days: [], decisionReason: 'Simulasi keputusan' });
  expect(await (await get('/leave/admin', admin)).text()).not.toContain('Simulasi keputusan');
});

it('approves only scheduled non-holiday Jakarta dates in an inclusive multi-day period', async () => {
  const owner = await actor('employee');
  now = new Date('2040-03-04T17:00:00Z');
  const startDate = businessDay(now);
  expect(startDate).toBe('2040-03-05');
  await shift(startDate); await shift('2040-03-06'); await shift('2040-03-08');
  await db.holiday.create({ data: { businessDate: dateOnly('2040-03-06'), label: 'Libur simulasi' } });
  const id = await newRequest(owner, { ...leaveInput(), startDate, endDate: '2040-03-08' });
  expect((await readDetail(id, owner)).days).toEqual([]);
  await rejected(await decision(id), 200);
  expect(await readDetail(id, owner)).toMatchObject({ status: 'approved', days: [startDate, '2040-03-08'] });
  await rejected(await leavePost('requests/' + id + '/cancel', owner, {}), 409);
  const holiday = await newRequest(owner, { ...leaveInput(), startDate:'2040-03-06', endDate:'2040-03-06' });
  await rejected(await decision(holiday), 409, leaveErrors.overlap);
});

it('keeps no-workday requests pending and handles concurrent overlapping approvals and duplicate decisions', async () => {
  const owner = await actor('employee');
  const first = await newRequest(owner), second = await newRequest(owner);
  await rejected(await decision(first), 409, leaveErrors.schedule);
  await shift();
  const responses = await Promise.all([decision(first), decision(second)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200,409]);
  const winner = responses[0].ok ? first : second;
  await rejected(await decision(winner), 409, leaveErrors.changed);
  expect(await db.leaveDay.count({ where: { employeeId: owner.employeeId } })).toBe(1);
});

it('requires a reason to revoke, retains approval and audit evidence, and releases the dates', async () => {
  const owner = await actor('employee'); await shift();
  const id = await newRequest(owner);
  await rejected(await decision(id), 200);
  const approved = await readDetail(id, owner);
  await rejected(await decision(id, 'revoke', ' '), 400);
  await rejected(await decision(id, 'revoke', 'Koreksi simulasi'), 200);
  await rejected(await decision(id, 'revoke', 'Pengulangan'), 409);
  const history = await readDetail(id, owner);
  expect(history).toMatchObject({ status:'cancelled', days:[], decidedAt:approved.decidedAt, decisionReason:'Koreksi simulasi' });
  expect(history.revokedAt).toBeTruthy();
  expect(history.revokedWorkdays).toEqual(approved.days);
  const audit = await db.auditEvent.findMany({ where: { targetType:'leave_request', targetId:id }, orderBy:{id:'asc'} });
  expect(audit.map((e) => e.action)).toEqual(['leave.created','leave.approved','leave.revoked']);
  expect(audit.map((e) => e.metadata)).toEqual([{}, {}, {}]);
  await accepted(await submit(owner, (await challenge()).token));
});

it('serializes actual check-in and approval with one committed outcome', async () => {
  const owner = await actor('employee'); await shift();
  const id = await newRequest(owner), qr = await challenge();
  const responses = await Promise.all([submit(owner, qr.token), decision(id)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200,409]);
  const count = await db.attendance.count({ where: { employeeId: owner.employeeId } });
  const days = await db.leaveDay.count({ where: { employeeId: owner.employeeId } });
  expect(count + days).toBe(1);
  expect((await readDetail(id, owner)).status).toBe(count ? 'pending' : 'approved');
});

it('keeps prior attendance intact and denies approval of a deactivated employee request', async () => {
  const owner = await actor('employee'), id = await newRequest(owner); await shift();
  const receipt = await accepted(await submit(owner,(await challenge()).token));
  await rejected(await decision(id),409,leaveErrors.attendance);
  expect(await db.attendance.count({where:{id:BigInt(receipt.id)}})).toBe(1);
  await db.employee.update({where:{id:owner.employeeId},data:{active:false}});
  await rejected(await decision(id),403);
});

it('rolls back approval and its day rows when the audit write fails', async () => {
  const owner = await actor('employee'); await shift();
  const id = await newRequest(owner);
  const audit = Prisma.raw('"' + isolated!.schema + '"."audit_events"');
  await db.$executeRaw`ALTER TABLE ${audit} ADD CONSTRAINT no_leave_approval CHECK (action <> 'leave.approved') NOT VALID`;
  try {
    await rejected(await decision(id),500);
    expect(await readDetail(id,owner)).toMatchObject({status:'pending',days:[]});
  } finally {
    await db.$executeRaw`ALTER TABLE ${audit} DROP CONSTRAINT no_leave_approval`;
  }
  await rejected(await decision(id),200);
});

async function report(who: Actor, from: string, to = from, employeeCode?: string) {
  const search = new URLSearchParams({ from, to });
  if (employeeCode) search.set('employeeCode', employeeCode);
  const response = await get('/reports/attendance/' + (employeeCode ? 'employee' : 'mine') + '?' + search, who);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return attendanceReport.parse(await response.json());
}

it('honors newly scheduled approved dates and retains original workdays after a holiday edit', async () => {
  const staff = await actor('employee');
  const from = '2025-03-17', to = '2025-03-19';
  await shift(from);
  const id = await newRequest(staff, { ...leaveInput(), startDate: from, endDate: to });
  await rejected(await decision(id), 200);
  expect((await readDetail(id, staff)).days).toEqual([from]);
  await rejected(await json('/holidays', admin, { date: from, label: 'Libur simulasi perubahan' }), 204);
  await shift('2025-03-18');
  const result = await report(staff, from, to);
  expect(result.days.map((day) => day.status)).toEqual(['leave', 'leave', 'off']);
  expect(result.counts).toMatchObject({ leave: 2, absent: 0, off: 1 });
  expect((await readDetail(id, staff)).days).toEqual([from]);
});

it('retains completed leave coverage but releases dates from the Jakarta revocation day', async () => {
  const staff = await actor('employee');
  const [server] = await db.$queryRaw<{ today: string; yesterday: string }[]>`
    SELECT to_char(d, 'YYYY-MM-DD') AS today, to_char(d - 1, 'YYYY-MM-DD') AS yesterday
    FROM (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date AS d) clock
  `;
  await shift(server.yesterday);
  await shift(server.today);
  const id = await newRequest(staff, { ...leaveInput(), startDate: server.yesterday, endDate: server.today });
  await rejected(await decision(id), 200);
  await rejected(await decision(id, 'revoke', 'Alasan koreksi simulasi'), 200);
  const result = await report(staff, server.yesterday, server.today);
  expect(result.days.map((day) => day.status)).toEqual(['leave', 'pending']);
  const detail = await readDetail(id, staff);
  expect(detail).toMatchObject({ status: 'cancelled', days: [], revokedWorkdays: [server.yesterday, server.today] });
  expect(JSON.stringify(result)).not.toContain('Alasan koreksi simulasi');
});

it('reconciles attendance, rejected leave, pending leave and unknown employment', async () => {
  const staff = await actor('employee', true, new Date('2025-01-01T00:00:00Z'));
  const worker = await db.employee.findUniqueOrThrow({ where: { id: staff.employeeId }, select: { employeeCode: true } });
  const days = ['2025-05-12', '2025-05-13', '2025-05-14', '2025-05-15', '2025-05-16'];
  for (const day of days.slice(0, 4)) await shift(day);
  for (const [index, status] of ['present', 'late'].entries()) {
    const start = new Date(days[index] + 'T01:00:00Z');
    await db.attendance.create({ data: { employeeId: staff.employeeId!, businessDate: dateOnly(days[index]),
      checkInAt: new Date(start.getTime() + (index ? 600_000 : 0)), scheduledStartAt: start,
      scheduledEndAt: new Date(days[index] + 'T09:00:00Z'), graceMinutes: 5, status: status as 'present' | 'late' } });
  }
  const rejectedId = await newRequest(staff, { ...leaveInput(), startDate: days[2], endDate: days[2] });
  await rejected(await decision(rejectedId, 'reject', 'Simulasi penolakan'), 200);
  await newRequest(staff, { ...leaveInput(), startDate: days[3], endDate: days[3] });
  const result = await report(admin, days[0], days[4], worker.employeeCode);
  expect(result.days.map((day) => day.status)).toEqual(['present', 'late', 'unknown', 'unknown', 'off']);
  expect(result.counts).toEqual({ present: 1, late: 1, leave: 0, absent: 0, off: 1, pending: 0, unknown: 2 });
  await db.employee.update({ where: { id: staff.employeeId }, data: { active: false } });
  expect((await report(admin, days[2], days[2], worker.employeeCode)).days[0].status).toBe('unknown');
});

it('requires the appropriate session and keeps reports scoped to one employee', async () => {
  const staff = await actor('employee'), other = await actor('employee'), supervisor = await actor('supervisor');
  const row = await db.employee.findUniqueOrThrow({ where: { id: other.employeeId } });
  const range = '?from=2025-05-17&to=2025-05-17';
  const mine = '/reports/attendance/mine' + range;
  const query = '/reports/attendance/employee' + range + '&employeeCode=' + row.employeeCode;
  await rejected(await get(mine), 401);
  await rejected(await get(mine, supervisor), 403);
  await rejected(await get(query, staff), 403);
  await rejected(await get(mine + '&employeeCode=' + row.employeeCode, staff), 400);
  await rejected(await get('/reports/attendance/mine?from=2025-01-01&to=2025-02-01', staff), 400);
  await rejected(await get('/reports/attendance/mine?from=2025-05-18&to=2025-05-17', staff), 400);
  expect((await report(staff, '2025-05-17')).employee.employeeCode).not.toBe(row.employeeCode);
  expect((await report(admin, '2025-05-17', '2025-05-17', row.employeeCode)).employee.employeeCode).toBe(row.employeeCode);
  const unverified = await actor('admin');
  await db.authSession.updateMany({ where: { userId: unverified.id }, data: { mfaVerifiedAt: null } });
  await rejected(await get(query, unverified), 401);
});
