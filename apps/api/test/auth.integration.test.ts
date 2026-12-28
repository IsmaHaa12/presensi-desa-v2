import { randomBytes, randomUUID } from 'node:crypto';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { roleSchema, sessionResponseSchema, type Role } from '@sipdes/contracts';
import { generateSync } from 'otplib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { tokenDigest } from '../src/auth/auth-http.js';
import { AuthorizationGuard } from '../src/auth/auth.guards.js';
import { MfaVault } from '../src/auth/mfa-crypto.js';
import { hashPassword, PasswordVerifier, verifyPassword } from '../src/auth/password.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { createTestDatabase } from './test-database.js';

const browserOrigin = 'http://127.0.0.1:5173';
const password = randomBytes(24).toString('base64url');
const sessionCookie = 'sipdes_local_session';
let app: NestExpressApplication | undefined;
let isolated: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let db: PrismaService;
let api: string;
let passwordHash: string;

type Jar = Map<string, string>;

beforeAll(async () => {
  isolated = await createTestDatabase();
  vi.stubEnv('DATABASE_URL', isolated.url);
  vi.stubEnv('AUTH_ALLOW_INSECURE_LOCAL_HTTP', 'true');
  vi.stubEnv('AUTH_ORIGIN', browserOrigin);
  vi.stubEnv('AUTH_MFA_KEY', newTokenForTest());
  app = await createApp(false);
  db = app.get(PrismaService);
  await app.listen(0, '127.0.0.1');
  api = await app.getUrl();
  passwordHash = await hashPassword(password);
});

beforeEach(async () => {
  await db.authLoginLimit.deleteMany();
});

afterAll(async () => {
  try {
    await app?.close();
  } finally {
    vi.unstubAllEnvs();
    await isolated?.dispose();
  }
});

async function account(role: Role = 'employee', active = true) {
  return db.user.create({ data: { username: `synthetic-${randomUUID()}`, passwordHash, role, active } });
}

async function request(path: string, jar = new Map<string, string>(), options: RequestInit = {}, origin = api) {
  const headers = new Headers(options.headers);
  if (jar.size) headers.set('cookie', [...jar].map(([name, token]) => `${name}=${token}`).join('; '));
  const response = await fetch(`${origin}/api/auth/${path}`, { ...options, headers });
  for (const cookie of response.headers.getSetCookie()) {
    const name = cookie.slice(0, cookie.indexOf('='));
    const value = cookie.slice(cookie.indexOf('=') + 1, cookie.indexOf(';'));
    if (value) jar.set(name, value);
    else jar.delete(name);
  }
  return response;
}

async function csrf(jar: Jar, origin = api) {
  const response = await request('csrf', jar, {}, origin);
  expect(response.status).toBe(200);
  return (await response.json() as { csrfToken: string }).csrfToken;
}

function post(body: unknown, proof: string, origin = browserOrigin): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-csrf-token': proof },
    body: JSON.stringify(body),
  };
}

async function signIn(username: string, secret = password, jar = new Map<string, string>()) {
  const response = await request('login', jar, post({ username, password: secret }, await csrf(jar)));
  return { response, jar };
}

async function signedIn(role: Role = 'employee') {
  const user = await account(role);
  const { jar, response } = await signIn(user.username);
  if (role === 'admin') {
    expect(response.status).toBe(202);
    return { user, jar, response: (await enrollAdministrator(user.id, jar)).response };
  }
  expect(response.status).toBe(200);
  return { user, jar, response };
}

async function mfaPost(path: string, jar: Jar, body: unknown, endpoint = api, webOrigin = browserOrigin) {
  return request(path, jar, post(body, await csrf(jar, endpoint), webOrigin), endpoint);
}

async function provisionGrant(userId: bigint) {
  const grant = newTokenForTest();
  await db.adminMfa.create({ data: {
    userId, grantDigest: tokenDigest(grant), grantExpiresAt: new Date(Date.now() + 900_000),
  } });
  return grant;
}

async function enrollAdministrator(userId: bigint, jar: Jar, endpoint = api, webOrigin = browserOrigin) {
  const enrollment = await mfaPost('mfa/enroll', jar, { grant: await provisionGrant(userId) }, endpoint, webOrigin);
  expect(enrollment.status).toBe(200);
  const { secret } = await enrollment.json() as { secret: string };
  const epoch = Math.floor(Date.now() / 30_000) * 30;
  const code = generateSync({ secret, epoch });
  const response = await mfaPost('mfa/verify', jar, { method: 'totp', code }, endpoint, webOrigin);
  expect(response.status).toBe(200);
  return { secret, code, epoch, response };
}

describe('authentication against PostgreSQL', () => {
  it('verifies Argon2id hashes and uses random salts', async () => {
    const second = await hashPassword(password);
    expect(passwordHash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(second).not.toEqual(passwordHash);
    expect(await verifyPassword(password, passwordHash, second)).toBe(true);
    expect(await verifyPassword(newTokenForTest(), passwordHash, second)).toBe(false);
    expect(await verifyPassword(password, 'invalid encoding', second)).toBe(false);
  });

  it('authenticates valid credentials and stores only the token digest', async () => {
    const { user, jar, response } = await signedIn();
    const body = sessionResponseSchema.parse(await response.json());
    expect(body.user).toEqual({ id: user.id.toString(), username: user.username, role: 'employee' });
    const token = jar.get(sessionCookie)!;
    const stored = await db.authSession.findFirstOrThrow({ where: { userId: user.id } });
    expect(stored.tokenDigest === tokenDigest(token)).toBe(true);
    expect(stored.tokenDigest === token).toBe(false);
    expect(stored.absoluteExpiresAt > stored.idleExpiresAt).toBe(true);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${sessionCookie}=`))).toMatch(/HttpOnly; SameSite=Strict/i);
    expect(response.headers.getSetCookie().some((cookie) => /; Secure/i.test(cookie))).toBe(false);
  });

  it('uses the same error for incorrect, unknown, and disabled accounts', async () => {
    const active = await account();
    const disabled = await account('employee', false);
    const cases = [
      await signIn(active.username, newTokenForTest()),
      await signIn(`synthetic-${randomUUID()}`),
      await signIn(disabled.username),
    ];
    for (const { response, jar } of cases) {
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ message: 'Invalid credentials.' });
      expect(jar.has(sessionCookie)).toBe(false);
    }
    expect(await db.authSession.count({ where: { userId: disabled.id } })).toBe(0);
  });

  it('replaces a pre-existing token and revokes the previous session on reauthentication', async () => {
    const user = await account();
    const jar = new Map([[sessionCookie, newTokenForTest()]]);
    const supplied = jar.get(sessionCookie)!;
    const first = await signIn(user.username, password, jar);
    expect(first.response.status).toBe(200);
    const old = new Map(jar);
    expect(old.get(sessionCookie) === supplied).toBe(false);
    expect((await signIn(user.username, password, jar)).response.status).toBe(200);
    expect(jar.get(sessionCookie) === old.get(sessionCookie)).toBe(false);
    expect((await request('me', old)).status).toBe(401);
    expect((await request('me', jar)).status).toBe(200);
  });

  it.each(['idle', 'absolute'])('rejects an expired %s window', async (window) => {
    const { user, jar } = await signedIn();
    const past = new Date(Date.now() - 60_000);
    await db.authSession.updateMany({
      where: { userId: user.id },
      data: {
        createdAt: new Date(Date.now() - 9 * 3_600_000), idleExpiresAt: past,
        ...(window === 'absolute' && { absoluteExpiresAt: past }),
      },
    });
    expect((await request('me', jar)).status).toBe(401);
  });

  it('extends idle time without extending absolute time', async () => {
    const { user, jar } = await signedIn();
    const soon = new Date(Date.now() + 60_000);
    const record = await db.authSession.findFirstOrThrow({ where: { userId: user.id } });
    await db.authSession.update({ where: { id: record.id }, data: { idleExpiresAt: soon } });
    expect((await request('me', jar)).status).toBe(200);
    const after = await db.authSession.findUniqueOrThrow({ where: { id: record.id } });
    expect(after.idleExpiresAt > soon).toBe(true);
    expect(after.absoluteExpiresAt).toEqual(record.absoluteExpiresAt);
  });

  it('revokes on deactivation even after reactivation before the next request', async () => {
    const { user, jar } = await signedIn();
    await db.user.update({ where: { id: user.id }, data: { active: false } });
    expect((await request('me', new Map(jar))).status).toBe(401);
    await db.user.update({ where: { id: user.id }, data: { active: true } });
    expect((await request('me', jar)).status).toBe(401);
    expect(await db.auditEvent.count({
      where: { action: 'auth.session_revoked', targetType: 'user', targetId: user.id.toString() },
    })).toBe(1);
  });

  it('does not grant a promoted role to a session issued before the promotion', async () => {
    const { user, jar } = await signedIn();
    await db.user.update({ where: { id: user.id }, data: { role: 'admin' } });
    expect((await request('dashboard/admin', jar)).status).toBe(401);
    expect(await db.authSession.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
  });

  it('clears cookies and rejects replay after logout', async () => {
    const { jar } = await signedIn();
    const replay = new Map(jar);
    const response = await request('logout', jar, post({}, await csrf(jar)));
    expect(response.status).toBe(204);
    expect(jar.has(sessionCookie)).toBe(false);
    expect((await request('me', replay)).status).toBe(401);
    expect((await request('logout', replay, post({}, await csrf(replay)))).status).toBe(401);
  });

  it('rejects missing, foreign-origin, mismatched, and tampered CSRF proofs on login', async () => {
    const user = await account();
    const jar = new Map<string, string>();
    const proof = await csrf(jar);
    const body = { username: user.username, password };
    const forged = proof.slice(0, -1) + (proof.endsWith('a') ? 'b' : 'a');
    for (const response of [
      await request('login', jar, { method: 'POST' }),
      await request('login', jar, post(body, proof, 'http://127.0.0.1:4173')),
      await request('login', new Map(), post(body, proof)),
      await request('login', new Map([['sipdes_local_csrf', forged]]), post(body, forged)),
    ]) expect(response.status).toBe(403);
    expect((await request('login', jar, post(body, proof))).status).toBe(200);
  });

  it('binds logout CSRF to the current session and leaves it active after a rejected request', async () => {
    const anonymous = new Map<string, string>();
    const anonymousProof = await csrf(anonymous);
    const { jar } = await signedIn();
    jar.set('sipdes_local_csrf', anonymousProof);
    expect((await request('logout', jar, post({}, anonymousProof))).status).toBe(403);
    expect((await request('me', jar)).status).toBe(200);
  });

  it('rate limits concurrent attempts atomically even with spoofed forwarding headers', async () => {
    const user = await account();
    const jar = new Map<string, string>();
    const proof = await csrf(jar);
    const requests = await Promise.all(Array.from({ length: 7 }, (_, i) => {
      const options = post({ username: user.username, password: newTokenForTest() }, proof);
      const headers = new Headers(options.headers);
      headers.set('x-forwarded-for', `192.0.2.${i + 1}`);
      return request('login', new Map(jar), { ...options, headers });
    }));
    expect(requests.map(({ status }) => status).sort()).toEqual([401, 401, 401, 401, 401, 429, 429]);
    expect(requests.find(({ status }) => status === 429)?.headers.get('retry-after')).toBe('60');
    expect((await signIn(user.username)).response.status).toBe(429);
  });

  it('requires authentication and enforces the dashboard permission matrix', async () => {
    expect((await request('me')).status).toBe(401);
    for (const role of roleSchema.options) {
      const { jar } = await signedIn(role);
      for (const destination of roleSchema.options) {
        const response = await request(`dashboard/${destination}`, jar);
        expect(response.status).toBe(role === destination ? 200 : 403);
        if (role === destination) expect(await response.json()).toEqual({ role });
      }
    }
    expect(await db.auditEvent.count({ where: { action: 'auth.authorization_denied' } })).toBeGreaterThanOrEqual(6);
  });

  it('denies an authenticated handler with no permission assignment', async () => {
    const user = await account();
    const unassignedHandler = () => undefined;
    const context = new ExecutionContextHost([{
      authenticated: { sessionId: 1n, userId: user.id, role: user.role, username: user.username, expiresAt: new Date() },
    }], null, unassignedHandler);
    await expect(new AuthorizationGuard(new Reflector(), db).canActivate(context)).rejects.toThrow('Access denied.');
    expect(await db.auditEvent.count({
      where: { actorUserId: user.id, action: 'auth.authorization_denied', targetId: 'unassigned' },
    })).toBe(1);
  });

  it('cannot select another identity, assign a role, or revoke another user through request data', async () => {
    const first = await signedIn('employee');
    const second = await signedIn('admin');
    const response = await request(`me?userId=${second.user.id}&role=admin`, first.jar);
    expect(sessionResponseSchema.parse(await response.json()).user.id).toBe(first.user.id.toString());
    const proof = await csrf(first.jar);
    expect((await request('logout', first.jar, post({ userId: second.user.id.toString() }, proof))).status).toBe(400);
    const forged = { username: first.user.username, password, role: 'admin', userId: second.user.id.toString() };
    expect((await request('login', first.jar, post(forged, proof))).status).toBe(400);
    expect((await request('me', second.jar)).status).toBe(200);
  });

  it('never restores a revoked session during concurrent logout and authenticated reads', async () => {
    const { user, jar } = await signedIn();
    const proof = await csrf(jar);
    const responses = await Promise.all([
      request('logout', new Map(jar), post({}, proof)),
      request('logout', new Map(jar), post({}, proof)),
      request('me', new Map(jar)),
    ]);
    expect(responses.some(({ status }) => status === 204)).toBe(true);
    expect((await request('me', jar)).status).toBe(401);
    expect(await db.auditEvent.count({ where: { actorUserId: user.id, action: 'auth.logout' } })).toBe(1);
  });

  it('serializes login rotation against logout without restoring the predecessor', async () => {
    const { user, jar } = await signedIn();
    const proof = await csrf(jar);
    const previouslyIssued = new Map(jar);
    const rotated = new Map(jar);
    const [loginResult, logoutResult] = await Promise.all([
      request('login', rotated, post({ username: user.username, password }, proof)),
      request('logout', new Map(jar), post({}, proof)),
    ]);
    expect(loginResult.status).toBe(200);
    expect([204, 401]).toContain(logoutResult.status);
    expect((await request('me', previouslyIssued)).status).toBe(401);
    expect((await request('me', rotated)).status).toBe(200);
  });

  it('never returns or audits credentials, including when JSON is invalid', async () => {
    const { jar, response } = await signedIn();
    const proof = await csrf(jar);
    const secret = newTokenForTest();
    const malformed = await request('login', jar, {
      ...post({}, proof), body: `{"password":"${secret}"broken}`,
    });
    expect(malformed.status).toBe(400);
    expect(malformed.headers.get('cache-control')).toBe('no-store');
    const text = (await response.text()) + (await malformed.text()) + JSON.stringify(
      (await db.auditEvent.findMany()).map(({ action, metadata, targetId }) => ({ action, metadata, targetId })),
    );
    for (const value of [secret, password, passwordHash, proof, jar.get(sessionCookie)!]) {
      expect(text.includes(value)).toBe(false);
    }
  });

  it('requires an HTTPS production origin and issues Secure host-only cookies', async () => {
    const secureOrigin = 'https://sipdes.example.test';
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AUTH_ALLOW_INSECURE_LOCAL_HTTP', 'false');
    vi.stubEnv('AUTH_ORIGIN', secureOrigin);
    vi.stubEnv('AUTH_CSRF_SECRET', newTokenForTest());
    let secureApp: NestExpressApplication | undefined;
    try {
      secureApp = await createApp(false);
      await secureApp.listen(0, '127.0.0.1');
      const endpoint = await secureApp.getUrl();
      const user = await account('admin');
      const jar = new Map<string, string>();
      const response = await request('login', jar, post(
        { username: user.username, password }, await csrf(jar, endpoint), secureOrigin,
      ), endpoint);
      expect(response.status).toBe(202);
      expect(response.headers.getSetCookie().some((value) => value.startsWith('__Host-sipdes-session='))).toBe(false);
      expect(response.headers.getSetCookie().find((value) => value.startsWith('__Host-sipdes-mfa='))).toMatch(/HttpOnly; Secure; SameSite=Strict/i);
      const verified = await enrollAdministrator(user.id, jar, endpoint, secureOrigin);
      const cookie = verified.response.headers.getSetCookie().find((value) => value.startsWith('__Host-sipdes-session='));
      expect(cookie).toMatch(/Path=\/.*HttpOnly; Secure; SameSite=Strict/i);
      expect(cookie).not.toMatch(/Domain=/i);
    } finally {
      await secureApp?.close();
      vi.stubEnv('AUTH_ALLOW_INSECURE_LOCAL_HTTP', 'true');
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('AUTH_ORIGIN', browserOrigin);
      vi.stubEnv('AUTH_CSRF_SECRET', undefined);
    }
  });
});

describe('administrator MFA and security controls', () => {
  it('rejects an MFA key that reuses the CSRF secret', () => {
    const previous = process.env.AUTH_CSRF_SECRET;
    vi.stubEnv('AUTH_CSRF_SECRET', process.env.AUTH_MFA_KEY);
    try {
      expect(() => new MfaVault()).toThrow('AUTH_MFA_KEY must be independent of AUTH_CSRF_SECRET.');
    } finally {
      vi.stubEnv('AUTH_CSRF_SECRET', previous);
    }
  });

  it('requires an out-of-band grant, encrypts enrollment, and issues no administrator session before TOTP proof', async () => {
    const user = await account('admin');
    const { jar, response } = await signIn(user.username);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ stage: 'enrollment' });
    expect(jar.has(sessionCookie)).toBe(false);
    expect((await request('dashboard/admin', jar)).status).toBe(401);
    expect((await mfaPost('mfa/enroll', jar, { grant: newTokenForTest() })).status).toBe(401);
    const complete = await enrollAdministrator(user.id, jar);
    const body = await complete.response.json() as { recoveryCodes: string[] };
    expect(body.recoveryCodes).toHaveLength(8);
    const stored = await db.adminMfa.findUniqueOrThrow({ where: { userId: user.id } });
    expect(stored.encryptedSecret?.startsWith('v1.')).toBe(true);
    expect(stored.encryptedSecret?.includes(complete.secret)).toBe(false);
    expect(stored.grantDigest).toBeNull();
    const used = await db.authMfaChallenge.findFirstOrThrow({ where: { userId: user.id } });
    expect(used.consumedAt).not.toBeNull();
    expect(used.encryptedSetup).toBeNull();
    expect((await request('dashboard/admin', jar)).status).toBe(200);
  });

  it('rejects a legacy password-only administrator session', async () => {
    const user = await account('admin');
    const token = newTokenForTest();
    await db.authSession.create({ data: {
      userId: user.id, tokenDigest: tokenDigest(token), idleExpiresAt: new Date(Date.now() + 60_000),
      absoluteExpiresAt: new Date(Date.now() + 120_000),
    } });
    expect((await request('dashboard/admin', new Map([[sessionCookie, token]]))).status).toBe(401);
  });

  it('rejects a reused TOTP time step on a new password challenge', async () => {
    const user = await account('admin');
    const first = await signIn(user.username);
    const { code } = await enrollAdministrator(user.id, first.jar);
    const second = await signIn(user.username);
    expect(await second.response.json()).toEqual({ stage: 'mfa' });
    expect((await mfaPost('mfa/verify', second.jar, { method: 'totp', code })).status).toBe(401);
    expect(second.jar.has(sessionCookie)).toBe(false);
  });

  it('consumes a recovery code only once across concurrent challenges', async () => {
    const user = await account('admin');
    const { jar } = await signIn(user.username);
    const first = await enrollAdministrator(user.id, jar);
    const { recoveryCodes } = await first.response.json() as { recoveryCodes: string[] };
    const code = recoveryCodes[0];
    const [left, right] = await Promise.all([signIn(user.username), signIn(user.username)]);
    const responses = await Promise.all([left, right].map((login) => mfaPost('mfa/verify', login.jar, { method: 'recovery', code })));
    expect(responses.map((result) => result.status).sort()).toEqual([200, 401]);
    expect(await db.authRecoveryCode.count({ where: { userId: user.id, usedAt: { not: null } } })).toBe(1);
    const records = await db.authRecoveryCode.findMany({ where: { userId: user.id }, select: { codeDigest: true } });
    expect(records.some(({ codeDigest }) => codeDigest === tokenDigest(code))).toBe(true);
    expect(records.some(({ codeDigest }) => codeDigest === code)).toBe(false);
    const audit = await db.auditEvent.findMany({ where: { actorUserId: user.id }, select: { metadata: true, targetId: true } });
    expect([first.secret, new Map(jar).get(sessionCookie)!, code].some((value) => JSON.stringify(audit).includes(value))).toBe(false);
  });

  it('accepts a new TOTP time step only once across concurrent challenges', async () => {
    const user = await account('admin');
    const first = await signIn(user.username);
    const { secret, epoch } = await enrollAdministrator(user.id, first.jar);
    const [left, right] = await Promise.all([signIn(user.username), signIn(user.username)]);
    const code = generateSync({ secret, epoch: epoch + 30 });
    const responses = await Promise.all([left, right].map((login) => mfaPost('mfa/verify', login.jar, { method: 'totp', code })));
    expect(responses.map((result) => result.status).sort()).toEqual([200, 401]);
  });

  it('rejects an expired password challenge even with a live enrollment grant', async () => {
    const user = await account('admin');
    const { jar } = await signIn(user.username);
    const grant = await provisionGrant(user.id);
    await db.authMfaChallenge.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(0) } });
    expect((await mfaPost('mfa/enroll', jar, { grant })).status).toBe(401);
    expect(await db.authSession.count({ where: { userId: user.id } })).toBe(0);
  });

  it('binds a challenge to CSRF and invalidates it when the account becomes disabled', async () => {
    const user = await account('admin');
    const { jar } = await signIn(user.username);
    const grant = await provisionGrant(user.id);
    expect((await request('mfa/enroll', jar, post({ grant }, 'missing-cookie-proof'))).status).toBe(403);
    await db.user.update({ where: { id: user.id }, data: { active: false } });
    await db.user.update({ where: { id: user.id }, data: { active: true } });
    expect((await mfaPost('mfa/enroll', jar, { grant })).status).toBe(401);
    expect(await db.authSession.count({ where: { userId: user.id } })).toBe(0);
  });

  it('throttles combined MFA attempts across different password challenges', async () => {
    const user = await account('admin');
    const first = await signIn(user.username);
    const second = await signIn(user.username);
    for (let index = 0; index < 5; index++) {
      expect((await mfaPost('mfa/verify', first.jar, { method: 'totp', code: '000000' })).status).toBe(401);
    }
    expect((await mfaPost('mfa/verify', second.jar, { method: 'totp', code: '000000' })).status).toBe(429);
  });

  it('requires fresh proof to revoke MFA, invalidates codes and sessions, and requires a new grant', async () => {
    const user = await account('admin');
    const { jar } = await signIn(user.username);
    const { response, code } = await enrollAdministrator(user.id, jar);
    const { recoveryCodes } = await response.json() as { recoveryCodes: string[] };
    const other = await signedIn('supervisor');
    expect((await mfaPost('mfa/revoke', other.jar, { password, proof: { method: 'recovery', code: recoveryCodes[0] } })).status).toBe(403);
    expect((await mfaPost('mfa/revoke', jar, { password, proof: { method: 'totp', code } })).status).toBe(401);
    const previous = new Map(jar);
    expect((await mfaPost('mfa/revoke', jar, { password, proof: { method: 'recovery', code: recoveryCodes[0] } })).status).toBe(204);
    expect((await request('me', previous)).status).toBe(401);
    expect(await db.authRecoveryCode.count({ where: { userId: user.id, usedAt: null } })).toBe(0);
    const next = await signIn(user.username);
    expect(await next.response.json()).toEqual({ stage: 'enrollment' });
    expect((await mfaPost('mfa/enroll', next.jar, { grant: newTokenForTest() })).status).toBe(401);
  });

  it('bounds password work across accounts', async () => {
    const verifier = app!.get(PasswordVerifier);
    const settled = await Promise.allSettled(Array.from({ length: 9 }, () => verifier.check(password, passwordHash)));
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(8);
    expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
  });

  it('bounds JSON requests, sends browser restrictions, and sanitizes unexpected errors', async () => {
    const jar = new Map<string, string>();
    const proof = await csrf(jar);
    const oversized = await request('login', jar, post({ password: 'x'.repeat(9_000) }, proof));
    expect(oversized.status).toBe(413);
    expect(oversized.headers.get('cache-control')).toBe('no-store');
    expect(oversized.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(oversized.headers.get('x-frame-options')).toBe('DENY');
    expect(oversized.headers.get('access-control-allow-origin')).toBeNull();
    const sensitive = newTokenForTest();
    const broken = vi.spyOn(db.user, 'findUnique').mockRejectedValueOnce(new Error(sensitive));
    try {
      const failed = await request('login', jar, post({ username: 'synthetic-error', password }, proof));
      expect(failed.status).toBe(500);
      expect(failed.headers.get('cache-control')).toBe('no-store');
      expect((await failed.text()).includes(sensitive)).toBe(false);
    } finally {
      broken.mockRestore();
    }
  });
});

function newTokenForTest() {
  return randomBytes(32).toString('base64url');
}
