import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createPostgresAdapter } from '../src/database/prisma.service.js';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { applyTestRuntimeGrants, createTestDatabase, dropTestRuntimeRole } from './test-database.js';

it('allows authentication locks and append-only audit while denying user and schema administration', async () => {
  const database = await createTestDatabase();
  const db = new PrismaClient({ adapter: createPostgresAdapter(database.url) });
  const role = `sipdes_test_api_${randomUUID().replaceAll('-', '')}`;
  const name = Prisma.raw(`"${role}"`);
  const table = (suffix: string) => Prisma.raw(`"${database.schema}"."${suffix}"`);
  let created = false;
  try {
    await db.$executeRaw`CREATE ROLE ${name} NOLOGIN`;
    created = true;
    await applyTestRuntimeGrants(db, database.schema, role);
    const user = await db.user.create({ data: { username: 'synthetic-runtime-boundary', passwordHash: 'fixture', role: 'admin' } });
    async function asRuntime<T>(query: (tx: Prisma.TransactionClient) => Promise<T>) {
      return db.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE ${name}`;
        return query(tx);
      });
    }
    await asRuntime(async (tx) => {
      await expect(tx.$queryRaw`SELECT id FROM ${table('users')} WHERE id = ${user.id} FOR NO KEY UPDATE`)
        .resolves.toEqual([{ id: user.id }]);
      await tx.auditEvent.create({
        data: { action: 'auth.permission_fixture', targetType: 'user', targetId: user.id.toString() },
        select: { id: true },
      });
      const session = await tx.authSession.create({
        data: {
          userId: user.id, tokenDigest: 'a'.repeat(64), idleExpiresAt: new Date(Date.now() + 60_000),
          absoluteExpiresAt: new Date(Date.now() + 120_000),
        },
        select: { id: true },
      });
      await tx.authSession.update({ where: { id: session.id }, data: { revokedAt: new Date() }, select: { id: true } });
    });
    await expect(asRuntime((tx) => tx.$executeRaw`UPDATE ${table('users')} SET role = 'employee' WHERE id = ${user.id}`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$executeRaw`DELETE FROM ${table('audit_events')}`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$queryRaw`SELECT metadata FROM ${table('audit_events')}`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$queryRaw`SELECT reason, decision_reason FROM ${table('leave_requests')}`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$executeRaw`UPDATE ${table('leave_requests')} SET status='approved'`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$executeRaw`DELETE FROM ${table('leave_days')}`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$executeRaw`CREATE TABLE ${table('runtime_ddl_probe')} (id int)`))
      .rejects.toThrow(/permission denied/i);
    const employee = await db.employee.create({ data: { name: 'Pegawai Uji Hak Akses', position: 'Simulasi' } });
    await expect(asRuntime((tx) => tx.$queryRaw`SELECT employee_code FROM ${table('employees')} WHERE id = ${employee.id}`))
      .resolves.toEqual([{ employee_code: employee.employeeCode }]);
    await expect(asRuntime((tx) => tx.$executeRaw`UPDATE ${table('employees')} SET user_id = ${user.id} WHERE id = ${employee.id}`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$executeRaw`UPDATE ${table('users')} SET active = false WHERE id = ${user.id}`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$executeRaw`DELETE FROM ${table('employees')} WHERE id = ${employee.id}`))
      .rejects.toThrow(/permission denied/i);
    await expect(asRuntime((tx) => tx.$executeRaw`
      INSERT INTO ${table('users')} (username, role, password_hash, updated_at)
      VALUES ('synthetic-forbidden', 'admin', 'fixture', now())
    `)).rejects.toThrow(/permission denied/i);
  } finally {
    try {
      await database.dispose();
      if (created) await dropTestRuntimeRole(db, role);
    } finally {
      await db.$disconnect();
    }
  }
});
