import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { realpath } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attendanceErrors, attendanceKeySchema, mfaEnrollmentRequestSchema, qrTokenSchema } from '@sipdes/contracts';
import { hashPassword, PasswordVerifier } from '../dist/auth/password.js';
import { newMfaSecret, MfaVault } from '../dist/auth/mfa-crypto.js';
import { AuthHttp, tokenDigest } from '../dist/auth/auth-http.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { PrismaService } from '../dist/database/prisma.service.js';
import { ReportingService } from '../dist/reporting/reporting.service.js';
import { ReportingClock } from '../dist/reporting/reporting-sql.js';
import { LeaveService } from '../dist/leave/leave.service.js';
import { AttendanceService } from '../dist/attendance/attendance.service.js';
import { AttendanceClock } from '../dist/attendance/attendance-clock.js';
import { EvidenceStorage } from '../dist/attendance/evidence.js';
import { privateEvidence } from '../dist/attendance/private-reader.js';
const { generateSync } = createRequire(import.meta.url)('otplib');
function check(ok) { if (!ok) throw Error(); }
async function denied(action, status = 401, message) {
  try { await action(); } catch (error) {
    check(error.getStatus?.() === status && (message === undefined || error.message === message));
    return;
  }
  throw Error();
}
try {
  const chunks = [];
  check(!process.stdin.isTTY && !process.stdout.isTTY);
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    check(size <= 8192);
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks));
  process.env.AUTH_MFA_KEY = input.key;
  const vault = new MfaVault();
  if (input.mode === 'seed') {
    const secret = newMfaSecret();
    const password = randomBytes(24).toString('base64url');
    const recovery = randomBytes(16).toString('base64url');
    process.stdout.write(JSON.stringify({ secret, password, recovery, digest: tokenDigest(recovery),
      hash: await hashPassword(password), factor: vault.encrypt(1n, secret) }));
  } else {
    check(['consume','verify'].includes(input.mode) && /^postgresql:\/\/sipdes_runtime:[a-f0-9]{64}@127\.0\.0\.1:\d+\/sipdes$/.test(input.url));
    check(!['5432','55432',''].includes(new URL(input.url).port) && /^[a-f0-9]{64}$/.test(input.identity));
    process.env.DATABASE_URL = input.url;
    const db = new PrismaService();
    try {
      await db.assertRestrictedRuntime();
      const [binding] = await db.$queryRaw`SELECT current_setting('sipdes.drill_identity', true) AS id`;
      check(binding.id === input.identity);
      const passwords = new PasswordVerifier();
      await passwords.onModuleInit();
      const auth = new AuthService(db, new AuthHttp(), passwords, vault);
      const login = username => auth.login({ username, password: input.password }, '127.0.0.1');
      const challenge = await login('synthetic-admin');
      check(challenge.stage === 'mfa');
      const useRecovery = () => auth.completeMfa(tokenDigest(challenge.token), {method:'recovery', code:input.recovery});
      if (input.mode === 'consume') {
        check((await auth.authenticate(input.sessions.active))?.role === 'admin');
        check((await useRecovery()).authenticated.role === 'admin');
      } else {
        await denied(() => login('synthetic-disabled'));
        await denied(useRecovery);
        for (const digest of Object.values(input.sessions)) {
          check(await auth.authenticate(digest) === undefined);
        }
        const stale = await db.authMfaChallenge.findUnique({ where: { tokenDigest: input.replay.pending } });
        check(stale?.userId === 1n && stale.consumedAt !== null && stale.expiresAt > new Date() && stale.attempts === 0);
        const proof = {method:'totp', code:generateSync({secret:input.secret})};
        await denied(() => auth.completeMfa(input.replay.pending, proof));
        const finished = await auth.completeMfa(tokenDigest(challenge.token), proof);
        check(finished.authenticated.role === 'admin');
        const enrollment = await login('synthetic-enroll');
        check(enrollment.stage === 'enrollment');
        const {grant} = mfaEnrollmentRequestSchema.parse({grant:input.replay.grant});
        await denied(() => auth.startEnrollment(tokenDigest(enrollment.token), grant));
        const report = await new ReportingService(db, new ReportingClock()).attendance(
          {from:'2025-01-02', to:'2025-01-03'}, {employeeCode:'SIM-DRILL'});
        check(report.days.length === 2 && report.days.every(day => day.checkInAt));
        const employee = (await login('synthetic-worker')).authenticated;
        check(employee.role === 'employee');
        const root = await realpath(input.serving);
        const checkout = await realpath(fileURLToPath(new URL('../../../', import.meta.url)));
        check(root === resolve(input.serving) && dirname(dirname(root)) === checkout &&
          /^r3c-synthetic-[a-f0-9]{24}$/.test(basename(dirname(root))) && basename(root) === 'serving');
        const storage = new EvidenceStorage(db);
        // Fixture-only root injection; exercise the production file reader without opening .local.
        storage.root = Promise.resolve(root);
        storage.rootIdentity = (await privateEvidence(root, ['init'], 128)).toString('ascii');
        const clock = new AttendanceClock();
        const attendance = new AttendanceService(db, clock, storage);
        await denied(() => attendance.readEvidence(employee, 1n), 404);
        await denied(() => attendance.readEvidence(employee, 2n), 404);
        check((await attendance.readEvidence(employee, 3n)).length === 387);
        const token = qrTokenSchema.parse(input.replay.qr);
        const key = attendanceKeySchema.parse(randomUUID());
        const qr = await db.qrChallenge.findUnique({ where: { tokenDigest: tokenDigest(token) } });
        check(qr?.purpose === 'check_in' && qr.revokedAt !== null && qr.issuedAt <= await clock.now(db));
        await denied(() => attendance.submit(employee,'check_in',token,key,
          {rawDigest:'0'.repeat(64),publish() { throw Error(); }}),409,attendanceErrors.challenge);
        check(qr.expiresAt > await clock.now(db));
        const history = await attendance.history(employee,1);
        check(history.items.length === 3);
        const leaves = new LeaveService(db);
        const leave = await leaves.detail(employee,1n);
        check(leave.status === 'pending' && leave.reason === 'Simulasi');
        check((await leaves.detail(finished.authenticated, 1n)).employeeCode === 'SIM-DRILL');
        const other = (await login('synthetic-other')).authenticated;
        check(other.role === 'employee' && other.userId !== employee.userId);
        check((await leaves.list(other, {page:1})).items.length === 0);
        await denied(() => leaves.detail(other, 1n), 404);
        await auth.logout(other);
        await auth.logout(employee);
        await auth.logout(finished.authenticated);
      }
      process.stdout.write('verified');
    } finally { await db.$disconnect(); }
  }
} catch { process.stderr.write('Disposable application check failed.\n'); process.exitCode=1; }
