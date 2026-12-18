import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { healthResponseSchema, readinessResponseSchema } from '@sipdes/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { resolveDatabaseUrl } from '../src/database/database-url.js';
import { createPostgresAdapter, PrismaService } from '../src/database/prisma.service.js';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';

const schema = `sipdes_test_${randomUUID().replaceAll('-', '')}`;
const schemaIdentifier = Prisma.raw(`"${schema}"`);
const run = promisify(execFile);
const require = createRequire(import.meta.url);
const workdir = fileURLToPath(new URL('../', import.meta.url));

let admin: PrismaClient | undefined;
let schemaCreated = false;
let app: NestExpressApplication | undefined;
let database: PrismaService;
let origin: string;

const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
const instant = (hour: string) => new Date(`2026-12-18T${hour}:00.000Z`);
const scheduleTime = (hour: string) => new Date(`1970-01-01T${hour}:00.000Z`);
const syntheticHash = 'integration-fixture';

beforeAll(async () => {
  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) throw new Error('Set DATABASE_URL or initialize the Compose development database.');

  admin = new PrismaClient({ adapter: createPostgresAdapter(databaseUrl) });
  await admin.$executeRaw`CREATE SCHEMA ${schemaIdentifier}`;
  schemaCreated = true;

  const isolatedUrl = new URL(databaseUrl);
  isolatedUrl.searchParams.set('schema', schema);
  vi.stubEnv('DATABASE_URL', isolatedUrl.href);

  try {
    const cli = join(dirname(require.resolve('prisma/package.json')), 'build/index.js');
    await run(process.execPath, [cli, 'migrate', 'deploy'], {
      cwd: workdir,
      timeout: 20_000,
      windowsHide: true,
    });
  } catch {
    throw new Error('Prisma could not deploy the migration into the integration test schema.');
  }

  app = await createApp(false);
  database = app.get(PrismaService);
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
});

afterAll(async () => {
  try {
    await app?.close();
  } finally {
    vi.unstubAllEnvs();
    try {
      if (admin && schemaCreated) await admin.$executeRaw`DROP SCHEMA ${schemaIdentifier} CASCADE`;
    } finally {
      await admin?.$disconnect();
    }
  }
});

async function createEmployee() {
  return database.employee.create({
    data: {
      name: 'Synthetic Employee',
      position: 'Test',
      user: { create: { username: `fixture-${randomUUID()}`, passwordHash: syntheticHash, role: 'employee' } },
    },
  });
}

function attendanceData(employeeId: bigint) {
  return {
    employeeId,
    businessDate: day('2026-12-18'),
    checkInAt: instant('01:05'),
    status: 'present' as const,
    scheduledStartAt: instant('01:00'),
    scheduledEndAt: instant('09:00'),
    graceMinutes: 5,
  };
}

describe('API contracts over HTTP', () => {
  it('serves the shared liveness response with cache and disclosure controls', async () => {
    const response = await fetch(`${origin}/api/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.has('x-powered-by')).toBe(false);
    expect(healthResponseSchema.parse(await response.json())).toEqual({ status: 'ok', service: 'sipdes-api' });
  });

  it('reports readiness against PostgreSQL', async () => {
    const response = await fetch(`${origin}/api/health/ready`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(readinessResponseSchema.parse(await response.json())).toEqual({ status: 'ready' });
  });

  it('returns a sanitized 503 if the readiness query fails and still serves liveness', async () => {
    const ping = vi.spyOn(database, 'ping').mockRejectedValueOnce(new Error('internal connection detail'));
    try {
      const response = await fetch(`${origin}/api/health/ready`);
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(readinessResponseSchema.parse(await response.json())).toEqual({ status: 'unavailable' });
      const liveness = await fetch(`${origin}/api/health`);
      expect(liveness.status).toBe(200);
      await liveness.body?.cancel();
    } finally {
      ping.mockRestore();
    }
  });

  it('applies the API prefix', async () => {
    const response = await fetch(`${origin}/health`);
    expect(response.status).toBe(404);
    await response.body?.cancel();
  });
});

describe('initial PostgreSQL migration', () => {
  it('creates all documented tables with identity keys and business-date column types', async () => {
    const tables = await database.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = ${schema} ORDER BY table_name
    `;
    expect(tables.map(({ table_name }) => table_name)).toEqual([
      '_prisma_migrations', 'attendance', 'attendance_evidence', 'audit_events', 'employees', 'holidays',
      'idempotency_keys', 'leave_days', 'leave_requests', 'qr_challenges', 'settings', 'users', 'work_schedules',
    ]);
    const columns = await database.$queryRaw<{
      column_name: string; data_type: string; is_identity: string; is_nullable: string;
    }[]>`
      SELECT column_name, data_type, is_identity, is_nullable FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = 'attendance'
      AND column_name IN ('id', 'business_date', 'check_in_at') ORDER BY column_name
    `;
    expect(columns).toEqual([
      { column_name: 'business_date', data_type: 'date', is_identity: 'NO', is_nullable: 'NO' },
      { column_name: 'check_in_at', data_type: 'timestamp with time zone', is_identity: 'NO', is_nullable: 'NO' },
      { column_name: 'id', data_type: 'bigint', is_identity: 'YES', is_nullable: 'NO' },
    ]);
  });

  it('rejects unnormalized usernames and enforces uniqueness', async () => {
    const user = { username: 'fixture-unique', passwordHash: syntheticHash, role: 'admin' as const };
    await expect(database.user.create({
      data: { ...user, username: ' Fixture-Unique ' },
    })).rejects.toThrow(/users_username_normalized_check/);
    await database.user.create({ data: user });
    await expect(database.user.create({ data: user })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('enforces a unique employee linkage to a user', async () => {
    const employee = await createEmployee();
    await expect(database.employee.create({
      data: { userId: employee.userId, name: 'Synthetic Duplicate', position: 'Test' },
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows one concurrent attendance insert per employee and business date', async () => {
    const employee = await createEmployee();
    const data = attendanceData(employee.id);
    const results = await Promise.allSettled([
      database.attendance.create({ data }),
      database.attendance.create({ data }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual(expect.objectContaining({
      status: 'rejected',
      reason: expect.objectContaining({ code: 'P2002' }),
    }));
    expect(await database.attendance.count({ where: { employeeId: employee.id } })).toBe(1);
  });

  it('rejects checkout that precedes check-in', async () => {
    const employee = await createEmployee();
    await expect(database.attendance.create({
      data: { ...attendanceData(employee.id), checkOutAt: instant('01:04') },
    })).rejects.toThrow(/attendance_checkout_order_check/);
  });

  it('preserves attendance when an employee is deactivated and restricts deletion', async () => {
    const employee = await createEmployee();
    const record = await database.attendance.create({ data: attendanceData(employee.id) });
    await database.employee.update({ where: { id: employee.id }, data: { active: false } });
    await expect(database.employee.delete({ where: { id: employee.id } })).rejects.toMatchObject({ code: 'P2003' });
    expect(await database.attendance.findUnique({ where: { id: record.id } })).toEqual(record);
  });

  it('rejects reused evidence object keys and duplicate event evidence', async () => {
    const employee = await createEmployee();
    const record = await database.attendance.create({ data: attendanceData(employee.id) });
    const evidence = {
      attendanceId: record.id, eventType: 'check_in' as const, objectKey: 'fixture-object',
      mime: 'image/jpeg', byteSize: 1, sha256: 'a'.repeat(64),
    };
    await database.attendanceEvidence.create({ data: evidence });
    await expect(database.attendanceEvidence.create({
      data: { ...evidence, eventType: 'check_out' },
    })).rejects.toMatchObject({ code: 'P2002' });
    await expect(database.attendanceEvidence.create({
      data: { ...evidence, objectKey: 'fixture-object-2' },
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rejects invalid QR expiry and duplicate token digests', async () => {
    const employee = await createEmployee();
    const qr = {
      tokenDigest: 'a'.repeat(64), purpose: 'check_in' as const, issuerUserId: employee.userId,
      issuedAt: instant('01:00'), expiresAt: instant('01:01'),
    };
    await expect(database.qrChallenge.create({
      data: { ...qr, expiresAt: qr.issuedAt },
    })).rejects.toThrow(/qr_challenges_expiry_check/);
    await database.qrChallenge.create({ data: qr });
    await expect(database.qrChallenge.create({ data: qr })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rejects overlapping schedule periods on the same weekday and accepts adjacent dates', async () => {
    const schedule = {
      weekday: 1, startTime: scheduleTime('08:00'), endTime: scheduleTime('16:00'), graceMinutes: 5,
      effectiveFrom: day('2026-12-01'), effectiveTo: day('2026-12-31'),
    };
    await database.workSchedule.create({ data: schedule });
    await expect(database.workSchedule.create({
      data: { ...schedule, effectiveFrom: day('2026-12-31'), effectiveTo: null },
    })).rejects.toThrow(/work_schedules_effective_period_excl/);
    await database.workSchedule.create({ data: { ...schedule, weekday: 2 } });
    await database.workSchedule.create({
      data: { ...schedule, effectiveFrom: day('2027-01-01'), effectiveTo: null },
    });
  });

  it('rejects invalid leave dates and requires decision metadata for approved leave', async () => {
    const employee = await createEmployee();
    const leave = {
      employeeId: employee.id, startDate: day('2026-12-18'), endDate: day('2026-12-20'),
      category: 'fixture', reason: 'Synthetic leave',
    };
    await expect(database.leaveRequest.create({
      data: { ...leave, endDate: day('2026-12-17') },
    })).rejects.toThrow(/leave_requests_date_order_check/);
    await expect(database.leaveRequest.create({
      data: { ...leave, status: 'approved' },
    })).rejects.toThrow(/leave_requests_decision_check/);
  });

  it('restricts leave days to matching approved requests and prevents overlapping days', async () => {
    const first = await createEmployee();
    const second = await createEmployee();
    const leave = {
      employeeId: first.id, startDate: day('2026-12-18'), endDate: day('2026-12-20'),
      category: 'fixture', reason: 'Synthetic leave',
    };
    const request = await database.leaveRequest.create({ data: leave });
    const leaveDay = { leaveRequestId: request.id, employeeId: first.id, businessDate: leave.startDate };
    await expect(database.leaveDay.create({ data: leaveDay })).rejects.toMatchObject({ code: 'P2003' });
    await expect(database.leaveDay.create({
      data: { ...leaveDay, requestStatus: 'pending' },
    })).rejects.toThrow(/leave_days_approved_request_check/);

    const decision = { status: 'approved' as const, decidedById: first.userId, decidedAt: instant('01:00') };
    await database.leaveRequest.update({ where: { id: request.id }, data: decision });
    await expect(database.leaveDay.create({
      data: { ...leaveDay, employeeId: second.id },
    })).rejects.toMatchObject({ code: 'P2003' });
    await database.leaveDay.create({ data: leaveDay });
    const overlapping = await database.leaveRequest.create({ data: { ...leave, ...decision } });
    await expect(database.leaveDay.create({
      data: { ...leaveDay, leaveRequestId: overlapping.id },
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('restricts deletion of users referenced by audit history', async () => {
    const actor = await database.user.create({
      data: { username: 'fixture-audit', passwordHash: syntheticHash, role: 'admin' },
    });
    await database.auditEvent.create({
      data: { actorUserId: actor.id, action: 'fixture', targetType: 'fixture', targetId: 'fixture' },
    });
    await expect(database.user.delete({ where: { id: actor.id } })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('scopes a unique idempotency key to the requesting user and operation', async () => {
    const employee = await createEmployee();
    const key = {
      userId: employee.userId, operation: 'check-in', requestKey: 'fixture-key',
      requestDigest: 'fixture-digest', resultReference: 'fixture-result', expiresAt: instant('01:30'),
    };
    await database.idempotencyKey.create({ data: key });
    await expect(database.idempotencyKey.create({ data: key })).rejects.toMatchObject({ code: 'P2002' });
    await database.idempotencyKey.create({ data: { ...key, operation: 'check-out' } });
  });

  it('rolls back attendance when a matching evidence write fails in the same transaction', async () => {
    const employee = await createEmployee();
    const data = attendanceData(employee.id);
    await expect(database.$transaction(async (tx) => {
      const record = await tx.attendance.create({ data });
      await tx.attendanceEvidence.create({
        data: {
          attendanceId: record.id, eventType: 'check_in', objectKey: 'fixture-rollback',
          mime: 'image/jpeg', byteSize: 0, sha256: 'a'.repeat(64),
        },
      });
    })).rejects.toThrow(/attendance_evidence_size_check/);
    expect(await database.attendance.count({ where: { employeeId: employee.id } })).toBe(0);
  });
});
