import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveDatabaseUrl } from '../src/database/database-url.js';
import { createPostgresAdapter } from '../src/database/prisma.service.js';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const workdir = fileURLToPath(new URL('../', import.meta.url));

export async function applyTestRuntimeGrants(db: PrismaClient, schema: string, role: string) {
  if (!/^sipdes_test_[a-f0-9]{32}$/.test(schema) || !/^sipdes_test_api_[a-f0-9]{32}$/.test(role)) {
    throw new Error('Runtime grant fixtures require a generated test schema and role.');
  }
  await db.$executeRaw(Prisma.raw(`GRANT CONNECT ON DATABASE sipdes TO "${role}"`));
  const grants = readFileSync(new URL('../prisma/runtime-grants.sql', import.meta.url), 'utf8')
    .split('\n').filter((line) => !line.startsWith('--')).join('\n')
    .replaceAll(':"app_schema"', '"' + schema + '"').replaceAll(':"runtime_role"', '"' + role + '"');
  for (const statement of grants.split(';').map((value) => value.trim()).filter(Boolean)) {
    await db.$executeRaw(Prisma.raw(statement));
  }
}

export async function dropTestRuntimeRole(db: PrismaClient, role: string) {
  if (!/^sipdes_test_api_[a-f0-9]{32}$/.test(role)) throw new Error('Invalid test runtime role.');
  const identifier = Prisma.raw('"' + role + '"');
  await db.$executeRaw`REVOKE CONNECT ON DATABASE sipdes FROM ${identifier}`;
  await db.$executeRaw`DROP ROLE ${identifier}`;
}

export async function createTestDatabase() {
  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) throw new Error('Start the Compose development database before running integration tests.');
  const url = new URL(databaseUrl);
  const expectedPort = process.env.SIPDES_TEST_DISPOSABLE_PORT === '55433' ? '55433' : '55432';
  if (url.hostname !== '127.0.0.1' || url.port !== expectedPort || url.pathname !== '/sipdes' || url.username !== 'sipdes') {
    throw new Error('Integration fixtures require the loopback SIPDES Compose database.');
  }
  const schema = `sipdes_test_${randomUUID().replaceAll('-', '')}`;
  const identifier = Prisma.raw(`"${schema}"`);
  const admin = new PrismaClient({ adapter: createPostgresAdapter(databaseUrl) });
  let created = false;

  async function dispose() {
    try {
      if (created) await admin.$executeRaw`DROP SCHEMA ${identifier} CASCADE`;
    } finally {
      await admin.$disconnect();
    }
  }

  try {
    await admin.$executeRaw`CREATE SCHEMA ${identifier}`;
    created = true;
    url.searchParams.set('schema', schema);
    const cli = join(dirname(require.resolve('prisma/package.json')), 'build/index.js');
    await run(process.execPath, [cli, 'migrate', 'deploy'], {
      cwd: workdir,
      env: { ...process.env, DATABASE_URL: url.href, MIGRATION_DATABASE_URL: url.href },
      timeout: 20_000,
      windowsHide: true,
    });
    return { schema, url: url.href, dispose };
  } catch {
    await dispose();
    throw new Error('Prisma could not deploy migrations into the isolated test schema.');
  }
}
