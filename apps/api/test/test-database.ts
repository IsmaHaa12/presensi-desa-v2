import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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

export async function createTestDatabase() {
  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) throw new Error('Start the Compose development database before running integration tests.');
  const url = new URL(databaseUrl);
  if (url.hostname !== '127.0.0.1' || url.port !== '55432' || url.pathname !== '/sipdes' || url.username !== 'sipdes') {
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
