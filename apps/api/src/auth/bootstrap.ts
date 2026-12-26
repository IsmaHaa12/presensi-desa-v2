import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { roleSchema } from '@sipdes/contracts';
import { requireDatabaseConfiguration } from '../database/database-url.js';
import { PrismaService } from '../database/prisma.service.js';
import { tokenDigest } from './auth-http.js';
import { hashPassword } from './password.js';

async function bootstrap() {
  const [confirmation, roleText, username] = process.argv.slice(2);
  const enrollmentGrant = roleText === 'mfa-grant';
  const role = roleSchema.safeParse(roleText);
  if (process.env.NODE_ENV === 'production' || process.argv.length !== 5
      || confirmation !== '--confirm-local-synthetic' || (!role.success && !enrollmentGrant)
      || !username || !/^synthetic-[a-z0-9][a-z0-9._-]{0,47}$/.test(username)) {
    throw new Error('Use --confirm-local-synthetic <admin|supervisor|employee|mfa-grant> <synthetic-username> in development.');
  }
  const { url: target } = requireDatabaseConfiguration();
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
  let entered: string;
  try {
    if (interactive) process.stderr.write(enrollmentGrant
      ? 'Synthetic MFA enrollment grant (hidden, 32 random bytes in base64url): '
      : 'Synthetic password (hidden, minimum 16 characters): ');
    entered = await input.question('', { signal: AbortSignal.timeout(120_000) });
  } finally {
    input.close();
    if (interactive) process.stderr.write('\n');
  }
  if (enrollmentGrant && !/^[A-Za-z0-9_-]{43}$/.test(entered)) throw new Error('Invalid enrollment grant format.');
  if (!enrollmentGrant && (entered.length < 16 || entered.length > 256)) {
    throw new Error('Password must contain 16–256 characters.');
  }
  let db: PrismaService | undefined;
  try {
    db = new PrismaService();
    if (enrollmentGrant) {
      const users = db.table('users');
      await db.$transaction(async (tx) => {
        const [user] = await tx.$queryRaw<{ id: bigint }[]>`
          SELECT id FROM ${users} WHERE username = ${username}
          AND active AND role::text = 'admin' FOR NO KEY UPDATE
        `;
        if (!user) throw new Error('Active synthetic administrator required.');
        const existing = await tx.adminMfa.findUnique({ where: { userId: user.id } });
        if (existing?.encryptedSecret) throw new Error('The administrator is already enrolled.');
        const grant = { grantDigest: tokenDigest(entered), grantExpiresAt: new Date(Date.now() + 15 * 60 * 1000) };
        await tx.adminMfa.upsert({ where: { userId: user.id }, create: { userId: user.id, ...grant }, update: grant });
        await tx.authMfaChallenge.updateMany({
          where: { userId: user.id, encryptedSetup: { not: null }, consumedAt: null },
          data: { encryptedSetup: null, consumedAt: new Date() },
        });
      });
    } else if (role.success) {
      await db.user.create({ data: { username, role: role.data, passwordHash: await hashPassword(entered) } });
    }
  } catch {
    throw new Error(enrollmentGrant
      ? 'Enrollment grant could not be issued. Check that the synthetic administrator is active and unenrolled.'
      : 'Synthetic account could not be created. Check database connectivity and username uniqueness.');
  } finally {
    await db?.$disconnect().catch(() => {
      throw new Error('Could not close the synthetic bootstrap database connection.');
    });
  }
  console.log(enrollmentGrant ? 'Synthetic MFA enrollment grant issued.' : 'Synthetic account created.');
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Synthetic account creation failed.');
  process.exitCode = 1;
});
