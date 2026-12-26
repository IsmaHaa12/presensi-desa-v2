import { randomBytes, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { employeeErrors, employeePageSchema, employeeSchema, type Employee, type Role } from '@sipdes/contracts';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { tokenDigest } from '../src/auth/auth-http.js';
import { MfaVault, newMfaSecret } from '../src/auth/mfa-crypto.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { createPostgresAdapter, PrismaService } from '../src/database/prisma.service.js';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { applyTestRuntimeGrants, createTestDatabase } from './test-database.js';

const roleName = 'sipdes_test_api_' + randomUUID().replaceAll('-', '');
const roleIdentifier = Prisma.raw('"' + roleName + '"');
const browserOrigin = 'http://127.0.0.1:5173';
const localSession = 'sipdes_local_session';
let isolated: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let owner: PrismaClient | undefined;
let app: NestExpressApplication | undefined;
let roleCreated = false;
let api: string;
let admin: Actor;
let otherAdmin: Actor;

type Actor = { id: bigint; cookie: string };
const fake = (name = 'Pegawai Uji') => ({
  name, employeeCode: 'UJI-' + randomBytes(7).toString('hex').toUpperCase(), position: 'Staf Simulasi',
});

async function actor(role: Role, hasMfa = role === 'admin'): Promise<Actor> {
  const user = await owner!.user.create({
    data: { username: 'synthetic-' + randomUUID(), role, passwordHash: 'synthetic-session-fixture' },
  });
  if (hasMfa) {
    const encryptedSecret = app!.get(MfaVault).encrypt(user.id, newMfaSecret());
    await owner!.adminMfa.create({ data: { userId: user.id, encryptedSecret, lastUsedStep: 1n } });
  }
  const token = randomBytes(32).toString('base64url');
  await owner!.authSession.create({ data: {
    userId: user.id, tokenDigest: tokenDigest(token), mfaVerifiedAt: hasMfa ? new Date() : null,
    idleExpiresAt: new Date(Date.now() + 60_000), absoluteExpiresAt: new Date(Date.now() + 300_000),
  } });
  return { id: user.id, cookie: localSession + '=' + token };
}

beforeAll(async () => {
  isolated = await createTestDatabase();
  owner = new PrismaClient({ adapter: createPostgresAdapter(isolated.url) });
  const rolePassword = randomBytes(24).toString('hex');
  await owner.$executeRaw(Prisma.raw(
    'CREATE ROLE "' + roleName + '" LOGIN PASSWORD \'' + rolePassword + '\'',
  ));
  roleCreated = true;
  await applyTestRuntimeGrants(owner, isolated.schema, roleName);
  const runtimeUrl = new URL(isolated.url);
  runtimeUrl.username = roleName;
  runtimeUrl.password = rolePassword;
  vi.stubEnv('DATABASE_URL', runtimeUrl.href);
  vi.stubEnv('AUTH_ALLOW_INSECURE_LOCAL_HTTP', 'true');
  vi.stubEnv('AUTH_ORIGIN', browserOrigin);
  vi.stubEnv('AUTH_MFA_KEY', randomBytes(32).toString('base64url'));
  app = await createApp(false);
  await app.listen(0, '127.0.0.1');
  api = await app.getUrl() + '/api';
  admin = await actor('admin');
  otherAdmin = await actor('admin');
});

afterAll(async () => {
  try {
    await app?.close();
    await isolated?.dispose();
    if (roleCreated && owner) await owner.$executeRaw`DROP ROLE ${roleIdentifier}`;
  } finally {
    vi.unstubAllEnvs();
    await owner?.$disconnect();
  }
});

function get(path: string, cookie?: string) {
  return fetch(api + path, { headers: cookie ? { cookie } : {} });
}

async function mutation(path: string, method: 'POST' | 'PATCH', body: unknown, cookie?: string) {
  const csrf = await get('/auth/csrf', cookie);
  const { csrfToken } = await csrf.json() as { csrfToken: string };
  const [csrfCookie] = csrf.headers.getSetCookie()[0].split(';');
  return fetch(api + path, {
    method, body: JSON.stringify(body), headers: {
      'content-type': 'application/json', origin: browserOrigin, 'x-csrf-token': csrfToken,
      cookie: [csrfCookie, cookie].filter(Boolean).join('; '),
    },
  });
}

async function expectEmployee(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return employeeSchema.parse(await response.json());
}

function create(data = fake()) {
  return mutation('/employees', 'POST', data, admin.cookie).then((response) => expectEmployee(response, 201));
}

function status(employee: Employee, value: Employee['status']) {
  return mutation('/employees/' + employee.id + '/status', 'PATCH', { status: value, version: employee.version }, admin.cookie);
}

function credentials() {
  return { username: 'synthetic-' + randomBytes(10).toString('hex'), password: randomBytes(24).toString('base64url') };
}

function provision(employee: Employee, account = credentials(), operator = admin) {
  return mutation('/employees/' + employee.id + '/account', 'POST', { version: employee.version, ...account }, operator.cookie);
}

async function login(account: ReturnType<typeof credentials>) {
  const response = await mutation('/auth/login', 'POST', account);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(localSession + '='));
  await response.body?.cancel();
  return { status: response.status, cookie: cookie?.split(';')[0] };
}

async function audits(id: string) {
  return owner!.auditEvent.findMany({ where: { targetType: 'employee', targetId: id }, orderBy: { id: 'asc' } });
}

it('creates a standalone employee and reads only the public employee projection', async () => {
  const input = fake();
  const employee = await create({ ...input, employeeCode: input.employeeCode.toLowerCase() });
  expect(employee).toMatchObject({ ...input, status: 'active', version: 1, accountProvisioned: false });
  const detail = await get('/employees/' + employee.id, admin.cookie);
  expect(await expectEmployee(detail, 200)).toEqual(employee);
  expect(await owner!.employee.findUnique({ where: { id: BigInt(employee.id) }, select: { userId: true } }))
    .toEqual({ userId: null });
  expect(await audits(employee.id)).toMatchObject([{ action: 'employee.created', actorUserId: admin.id, metadata: {} }]);
});

it('paginates and combines a literal case-insensitive search with status filtering', async () => {
  const first = await create(fake('Daftar% Contoh Pertama'));
  const second = await create(fake('Daftar% Contoh Kedua'));
  await create(fake('DaftarX Contoh Lain'));
  expect((await status(second, 'inactive')).status).toBe(200);
  const params = new URLSearchParams({ q: 'DAFTAR% CONTOH', pageSize: '1', page: '2' });
  const result = await get('/employees?' + params.toString(), admin.cookie);
  expect(result.status).toBe(200);
  expect(employeePageSchema.parse(await result.json())).toMatchObject({ page: 2, pageSize: 1, total: 2, items: [{ id: second.id }] });
  params.set('status', 'active');
  params.set('page', '1');
  const active = await get('/employees?' + params.toString(), admin.cookie);
  expect(employeePageSchema.parse(await active.json())).toMatchObject({ total: 1, items: [{ id: first.id }] });
});

it('denies the roster and individual records to anonymous, unverified, employee and supervisor sessions', async () => {
  const staff = await actor('employee');
  const linked = await owner!.employee.create({ data: { ...fake(), userId: staff.id } });
  const other = await create();
  const supervisor = await actor('supervisor');
  const unverified = await actor('admin', false);
  for (const path of ['/employees', '/employees/' + linked.id, '/employees/' + other.id]) {
    expect((await get(path)).status).toBe(401);
    expect((await get(path, unverified.cookie)).status).toBe(401);
    for (const caller of [staff, supervisor]) expect((await get(path, caller.cookie)).status).toBe(403);
  }
  const forged = await mutation('/employees/' + linked.id, 'PATCH', { version: 1, position: 'Simulasi' }, staff.cookie);
  expect(forged.status).toBe(403);
  expect((await provision(other, credentials(), supervisor)).status).toBe(403);
  const missing = await get('/employees/9223372036854775807', admin.cookie);
  expect(missing.status).toBe(404);
});

it('rejects invalid inputs and unknown fields without allowing role and linkage mass assignment', async () => {
  const row = await create();
  for (const input of [
    { ...fake(), name: '' }, { ...fake(), name: 'Test\u0000Name' }, { ...fake(), employeeCode: "'bad'" },
    { ...fake(), active: false }, { ...fake(), role: 'admin' }, { ...fake(), userId: admin.id.toString() },
  ]) {
    const response = await mutation('/employees', 'POST', input, admin.cookie);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ statusCode: 400, message: employeeErrors.invalid });
  }
  for (const path of ['/employees?page=0', '/employees?pageSize=100', '/employees?status=archived', '/employees?role=employee',
    '/employees?page=1&page=2', '/employees/9223372036854775808']) {
    expect((await get(path, admin.cookie)).status).toBe(400);
  }
  expect((await mutation('/employees/' + row.id, 'PATCH', { version: 1, active: false }, admin.cookie)).status).toBe(400);
  expect((await mutation('/employees/' + row.id + '/account', 'POST', {
    ...credentials(), role: 'admin', version: 1,
  }, admin.cookie)).status).toBe(400);
});

it('requires CSRF proof for employee writes', async () => {
  const response = await fetch(api + '/employees', {
    method: 'POST', headers: { origin: browserOrigin, cookie: admin.cookie, 'content-type': 'application/json' },
    body: JSON.stringify(fake()),
  });
  expect(response.status).toBe(403);
});

it('allows one concurrent employee identifier and maps the normalized duplicate to a conflict', async () => {
  const data = fake();
  const responses = await Promise.all([
    mutation('/employees', 'POST', data, admin.cookie),
    mutation('/employees', 'POST', { ...data, employeeCode: data.employeeCode.toLowerCase() }, otherAdmin.cookie),
  ]);
  expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(await responses.find(({ status }) => status === 409)!.json()).toMatchObject({ message: employeeErrors.duplicateCode });
  expect(await owner!.employee.count({ where: { employeeCode: data.employeeCode } })).toBe(1);
});

it('applies one concurrent edit and records its field names and actor without recording values', async () => {
  const row = await create();
  const path = '/employees/' + row.id;
  const responses = await Promise.all([
    mutation(path, 'PATCH', { position: 'Posisi Simulasi A', version: row.version }, admin.cookie),
    mutation(path, 'PATCH', { position: 'Posisi Simulasi B', version: row.version }, otherAdmin.cookie),
  ]);
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
  const saved = await expectEmployee(responses.find(({ status }) => status === 200)!, 200);
  expect(saved.version).toBe(2);
  const events = await audits(row.id);
  expect(events).toHaveLength(2);
  expect(events[1]).toMatchObject({
    action: 'employee.updated', actorUserId: saved.position.endsWith('A') ? admin.id : otherAdmin.id,
    metadata: { fields: ['position'] },
  });
});

it('provisions a fixed employee role and excludes credentials and hashes from employee responses and audit', async () => {
  const row = await create();
  const account = credentials();
  const provisioned = await expectEmployee(await provision(row, account), 201);
  expect(provisioned).toMatchObject({ accountProvisioned: true, version: 2, status: 'active' });
  const user = await owner!.user.findUniqueOrThrow({ where: { username: account.username } });
  expect(user).toMatchObject({ role: 'employee', active: true });
  expect(user.passwordHash).not.toBe(account.password);
  expect(await verifyPassword(account.password, user.passwordHash, user.passwordHash)).toBe(true);
  const detail = await (await get('/employees/' + row.id, admin.cookie)).text();
  const events = await audits(row.id);
  expect(events[1]).toMatchObject({ action: 'employee.account_provisioned', actorUserId: admin.id, metadata: {} });
  const output = detail + JSON.stringify(events.map(({ action, metadata }) => ({ action, metadata })));
  for (const value of [account.password, account.username, user.passwordHash]) expect(output.includes(value)).toBe(false);
  expect((await login(account)).status).toBe(200);
  expect((await provision(provisioned)).status).toBe(409);
});

it('protects an existing administrator username and permits only one concurrent provisioning', async () => {
  const row = await create();
  const privileged = await owner!.user.findUniqueOrThrow({ where: { id: admin.id } });
  expect((await provision(row, { ...credentials(), username: privileged.username })).status).toBe(409);
  const accounts = [credentials(), credentials()];
  const responses = await Promise.all([provision(row, accounts[0]), provision(row, accounts[1], otherAdmin)]);
  expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(await owner!.user.count({ where: { username: { in: accounts.map(({ username }) => username) } } })).toBe(1);
  expect(await owner!.user.findUnique({ where: { id: admin.id } })).toEqual(privileged);
  expect((await audits(row.id)).filter(({ action }) => action === 'employee.account_provisioned')).toHaveLength(1);
});

it('revalidates the actor and administrator MFA session on direct provisioning SQL', async () => {
  const target = await create();
  const account = credentials();
  const digest = await hashPassword(account.password);
  const runtime = app!.get(PrismaService);
  const routine = runtime.table('provision_employee_account');
  const validSession = await owner!.authSession.findFirstOrThrow({ where: { userId: admin.id } });
  const otherSession = await owner!.authSession.findFirstOrThrow({ where: { userId: otherAdmin.id } });
  const now = Date.now();
  const session = async (fields: Partial<Prisma.AuthSessionUncheckedCreateInput>) =>
    (await owner!.authSession.create({ data: {
      userId: admin.id, tokenDigest: randomBytes(32).toString('hex'), createdAt: new Date(now - 30_000),
      idleExpiresAt: new Date(now + 60_000), absoluteExpiresAt: new Date(now + 120_000),
      mfaVerifiedAt: new Date(now - 25_000), ...fields,
    } })).id;
  const revoked = await session({ revokedAt: new Date(now) });
  const idleExpired = await session({ idleExpiresAt: new Date(now - 1_000) });
  const absoluteExpired = await session({
    idleExpiresAt: new Date(now - 2_000), absoluteExpiresAt: new Date(now - 1_000),
  });
  const unverified = await session({ mfaVerifiedAt: null });
  const unenrolled = await actor('admin', false);
  const enrollmentMissing = await session({ userId: unenrolled.id });
  const disabled = await actor('admin');
  await owner!.user.update({ where: { id: disabled.id }, data: { active: false } });
  const disabledSession = await session({ userId: disabled.id });
  const employee = await actor('employee');
  const employeeSession = await session({ userId: employee.id });

  await expect(runtime.assertRestrictedRuntime()).resolves.toBeUndefined();
  await expect(runtime.$queryRaw`SELECT ${routine}(
    ${BigInt(target.id)}, ${target.version}::integer, 'synthetic-retired', 'fixture'
  )`).rejects.toThrow(/permission denied/i);
  for (const [actorId, sessionId] of [
    [admin.id, 0n], [admin.id, otherSession.id], [admin.id, revoked], [admin.id, idleExpired],
    [admin.id, absoluteExpired], [admin.id, unverified], [unenrolled.id, enrollmentMissing],
    [disabled.id, disabledSession], [employee.id, employeeSession],
  ]) {
    expect(await runtime.$queryRaw`SELECT ${routine}(
      ${actorId}, ${sessionId}, ${BigInt(target.id)}, ${target.version}::integer, ${account.username}, ${digest}
    ) AS status`).toEqual([{ status: 'unauthorized' }]);
  }
  expect(await owner!.user.count({ where: { username: account.username } })).toBe(0);
  expect(await runtime.$queryRaw`SELECT ${routine}(
    ${admin.id}, ${validSession.id}, ${BigInt(target.id)}, ${target.version}::integer, ${account.username}, ${digest}
  ) AS status`).toEqual([{ status: 'provisioned' }]);
  expect((await audits(target.id)).filter(({ action }) => action === 'employee.account_provisioned'))
    .toMatchObject([{ actorUserId: admin.id, metadata: {} }]);
});

it('deactivates a linked account, preserves attendance, and keeps revoked sessions revoked after reactivation', async () => {
  const row = await create();
  const account = credentials();
  const linked = await expectEmployee(await provision(row, account), 201);
  const sessions = await Promise.all([login(account), login(account)]);
  expect(sessions.map((session) => session.status)).toEqual([200, 200]);
  const attendance = await owner!.attendance.create({ data: {
    employeeId: BigInt(row.id), businessDate: new Date('2026-12-19'),
    checkInAt: new Date('2026-12-19T01:00:00Z'), status: 'present',
    scheduledStartAt: new Date('2026-12-19T01:00:00Z'), scheduledEndAt: new Date('2026-12-19T09:00:00Z'), graceMinutes: 5,
  } });
  const inactive = await expectEmployee(await status(linked, 'inactive'), 200);
  expect(inactive).toMatchObject({ status: 'inactive', version: 3 });
  expect((await status(inactive, 'inactive')).status).toBe(409);
  expect((await login(account)).status).toBe(401);
  for (const session of sessions) expect((await get('/auth/me', session.cookie)).status).toBe(401);
  const reactivated = await expectEmployee(await status(inactive, 'active'), 200);
  expect(reactivated).toMatchObject({ status: 'active', version: 4 });
  for (const session of sessions) expect((await get('/auth/me', session.cookie)).status).toBe(401);
  expect((await login(account)).status).toBe(200);
  expect(await owner!.attendance.findUnique({ where: { id: attendance.id } })).toEqual(attendance);
  expect((await audits(row.id)).map(({ action }) => action)).toEqual([
    'employee.created', 'employee.account_provisioned', 'employee.deactivated', 'employee.activated',
  ]);
});

it('blocks provisioning an inactive record and protects an existing non-employee account linkage', async () => {
  const row = await create();
  const inactive = await expectEmployee(await status(row, 'inactive'), 200);
  expect((await provision(inactive)).status).toBe(409);
  const protectedUser = await actor('supervisor');
  const legacy = await owner!.employee.create({ data: { ...fake(), userId: protectedUser.id } });
  expect((await mutation('/employees/' + legacy.id + '/status', 'PATCH', {
    status: 'inactive', version: legacy.version,
  }, admin.cookie)).status).toBe(409);
  expect((await get('/auth/me', protectedUser.cookie)).status).toBe(200);
});

it('rolls employee and account mutations back when their audit insert fails', async () => {
  const table = Prisma.raw('"' + isolated!.schema + '"."audit_events"');
  const row = await create();
  const account = credentials();
  const existing = credentials();
  const linked = await expectEmployee(await provision(await create(), existing), 201);
  const activeSession = await login(existing);
  expect(activeSession.status).toBe(200);
  await owner!.$executeRaw`
    ALTER TABLE ${table} ADD CONSTRAINT employee_audit_fixture
    CHECK (action NOT IN ('employee.account_provisioned', 'employee.deactivated')) NOT VALID
  `;
  try {
    expect((await provision(row, account)).status).toBe(500);
    expect(await owner!.user.findUnique({ where: { username: account.username } })).toBeNull();
    expect((await expectEmployee(await get('/employees/' + row.id, admin.cookie), 200)).version).toBe(row.version);
    expect((await status(linked, 'inactive')).status).toBe(500);
    expect((await expectEmployee(await get('/employees/' + linked.id, admin.cookie), 200)).status).toBe('active');
    expect((await get('/auth/me', activeSession.cookie)).status).toBe(200);
    expect(await audits(row.id)).toHaveLength(1);
    expect((await audits(linked.id)).map(({ action }) => action)).toEqual(['employee.created', 'employee.account_provisioned']);
  } finally {
    await owner!.$executeRaw`ALTER TABLE ${table} DROP CONSTRAINT employee_audit_fixture`;
  }
});
