import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { roleSchema } from '@sipdes/contracts';
import { resolveDatabaseUrl } from '../database/database-url.js';
import { createPostgresAdapter } from '../database/prisma.service.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { hashPassword } from './password.js';

async function bootstrap() {
  const [confirmation, roleText, username] = process.argv.slice(2);
  const role = roleSchema.safeParse(roleText);
  if (process.env.NODE_ENV === 'production' || process.argv.length !== 5
      || confirmation !== '--confirm-local-synthetic' || !role.success
      || !username || !/^synthetic-[a-z0-9][a-z0-9._-]{0,47}$/.test(username)) {
    throw new Error('Use --confirm-local-synthetic <admin|supervisor|employee> <synthetic-username> in development.');
  }
  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) throw new Error('A local Compose database is required.');
  const target = new URL(databaseUrl);
  const schema = target.searchParams.get('schema') ?? 'public';
  if (!['postgresql:', 'postgres:'].includes(target.protocol) || target.hostname !== '127.0.0.1'
      || target.port !== '55432' || target.pathname !== '/sipdes' || target.username !== 'sipdes'
      || (schema !== 'public' && !/^sipdes_test_[a-f0-9]{32}$/.test(schema))) {
    throw new Error('Bootstrap accepts only the loopback SIPDES Compose database.');
  }

  const input = createInterface({
    input: process.stdin,
    output: new Writable({ write(_chunk, _encoding, callback) { callback(); } }),
    terminal: !!process.stdin.isTTY,
    historySize: 0,
  });
  const interactive = !!process.stdin.isTTY;
  let password: string;
  try {
    if (interactive) process.stderr.write('Synthetic password (hidden, minimum 16 characters): ');
    password = await input.question('', { signal: AbortSignal.timeout(120_000) });
  } finally {
    input.close();
    if (interactive) process.stderr.write('\n');
  }
  if (password.length < 16 || password.length > 256) throw new Error('Password must contain 16–256 characters.');

  const db = new PrismaClient({ adapter: createPostgresAdapter(databaseUrl) });
  try {
    await db.user.create({ data: { username, role: role.data, passwordHash: await hashPassword(password) } });
  } catch {
    throw new Error('Synthetic account could not be created. Check database connectivity and username uniqueness.');
  } finally {
    await db.$disconnect();
  }
  console.log('Synthetic account created.');
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Synthetic account creation failed.');
  process.exitCode = 1;
});
