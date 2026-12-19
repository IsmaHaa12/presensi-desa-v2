import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  HttpException, HttpStatus, Inject, Injectable, Logger, UnauthorizedException,
  type OnModuleDestroy, type OnModuleInit,
} from '@nestjs/common';
import type { LoginRequest, MfaProof, MfaStage, Role, SessionResponse } from '@sipdes/contracts';
import { PrismaService } from '../database/prisma.service.js';
import type { AdminMfa, AuthMfaChallenge, Prisma } from '../generated/prisma/client.js';
import { authAudit } from './auth-audit.js';
import { AuthHttp, newToken, tokenDigest } from './auth-http.js';
import { matchingStep, MfaVault, newMfaSecret } from './mfa-crypto.js';
import { PasswordVerifier } from './password.js';

const idleMs = 30 * 60 * 1000;
const absoluteMs = 8 * 60 * 60 * 1000;
const windowSeconds = 60;
const accountLimit = 5;
const peerLimit = 60;
const mfaLifetimeMs = 5 * 60 * 1000;
const mfaAttempts = 5;
const retention = "7 days";

export type AuthenticatedSession = {
  sessionId: bigint;
  userId: bigint;
  username: string;
  role: Role;
  expiresAt: Date;
};

type LoginAccount = { id: bigint; username: string; role: Role; passwordHash: string; active: boolean };
type Predecessor = { id: bigint; userId: bigint } | null;
type MfaLogin = { stage: MfaStage; token: string; lifetimeMs: number };
type CompletedLogin = { authenticated: AuthenticatedSession; token: string; lifetimeMs: number };

export function sessionResponse(session: AuthenticatedSession): SessionResponse {
  return {
    user: { id: session.userId.toString(), username: session.username, role: session.role },
    expiresAt: session.expiresAt.toISOString(),
  };
}

@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private cleanup?: NodeJS.Timeout;
  private cleaning = false;
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AuthHttp) private readonly http: AuthHttp,
    @Inject(PasswordVerifier) private readonly passwords: PasswordVerifier,
    @Inject(MfaVault) private readonly vault: MfaVault,
  ) {}

  onModuleInit() {
    this.cleanup = setInterval(() => void this.clean(), 10 * 60 * 1000).unref();
  }

  onModuleDestroy() {
    clearInterval(this.cleanup);
  }

  async login(input: LoginRequest, peer: string, previousDigest?: string): Promise<MfaLogin | CompletedLogin | undefined> {
    if (!await this.consumeLimit(this.http.rateKey('peer', peer), peerLimit)
        || !await this.consumeLimit(this.http.rateKey('account', input.username), accountLimit)) {
      return undefined;
    }
    const candidate = await this.db.user.findUnique({
      where: { username: input.username },
      select: { id: true, active: true, passwordHash: true },
    });
    const valid = await this.passwords.check(input.password, candidate?.passwordHash);
    if (!candidate?.active || !valid) return this.rejectLogin();

    const authenticated = await this.db.$transaction(async (tx) => {
      const previous = await this.findPredecessor(tx, previousDigest);
      const account = await this.lockAccount(tx, candidate.id, previous?.userId);
      if (!account?.active || account.username !== input.username || account.passwordHash !== candidate.passwordHash) {
        return undefined;
      }

      if (account.role === 'admin') {
        this.vault.requireKey();
        const factor = await tx.adminMfa.findUnique({ where: { userId: account.id }, select: { encryptedSecret: true } });
        const token = newToken();
        await tx.authMfaChallenge.create({ data: {
          tokenDigest: tokenDigest(token), userId: account.id, predecessor: previousDigest,
          expiresAt: new Date(Date.now() + mfaLifetimeMs),
        } });
        const stage: MfaStage = factor?.encryptedSecret ? 'mfa' : 'enrollment';
        return { stage, token, lifetimeMs: mfaLifetimeMs };
      }
      return this.issueSession(tx, account, previous, false);
    });
    if (!authenticated) return this.rejectLogin();
    return authenticated;
  }

  async startEnrollment(digest: string | undefined, grant: string) {
    return this.withChallenge(digest, async (tx, challenge, state, now) => {
      if (!state?.grantDigest || !state.grantExpiresAt || state.grantExpiresAt <= now
          || state.encryptedSecret || challenge.encryptedSetup
          || !timingSafeEqual(Buffer.from(state.grantDigest, 'hex'), Buffer.from(tokenDigest(grant), 'hex'))) {
        return undefined;
      }
      const secret = newMfaSecret();
      await tx.adminMfa.update({
        where: { userId: state.userId }, data: { grantDigest: null, grantExpiresAt: null },
      });
      await tx.authMfaChallenge.update({
        where: { tokenDigest: challenge.tokenDigest }, data: { encryptedSetup: this.vault.encrypt(state.userId, secret) },
      });
      return { secret };
    });
  }

  async completeMfa(digest: string | undefined, proof: MfaProof) {
    return this.withChallenge(digest, async (tx, challenge, state, now, account, previous) => {
      let recoveryCodes: string[] | undefined;
      if (state?.encryptedSecret) {
        if (!await this.consumeProof(tx, state, proof, now)) return undefined;
      } else {
        if (!state || !challenge.encryptedSetup || proof.method !== 'totp') return undefined;
        const secret = this.vault.decrypt(account.id, challenge.encryptedSetup);
        const step = matchingStep(secret, proof.code, now);
        if (step === undefined) return undefined;
        recoveryCodes = Array.from({ length: 8 }, () => randomBytes(16).toString('base64url'));
        await tx.adminMfa.update({
          where: { userId: account.id },
          data: { encryptedSecret: challenge.encryptedSetup, lastUsedStep: step, grantDigest: null, grantExpiresAt: null },
        });
        await tx.authRecoveryCode.createMany({
          data: recoveryCodes.map((code) => ({ userId: account.id, codeDigest: tokenDigest(code) })),
        });
        await authAudit(tx, { action: 'auth.mfa_enrolled', actorUserId: account.id, targetType: 'user', targetId: account.id.toString() });
      }

      await tx.authMfaChallenge.update({
        where: { tokenDigest: challenge.tokenDigest }, data: { consumedAt: now, encryptedSetup: null },
      });
      await authAudit(tx, {
        action: 'auth.mfa_verified', actorUserId: account.id, targetType: 'user',
        targetId: account.id.toString(), metadata: { method: proof.method },
      });
      return { ...await this.issueSession(tx, account, previous, true), recoveryCodes };
    });
  }

  async revokeMfa(session: AuthenticatedSession, password: string, proof: MfaProof) {
    await this.enforceMfaLimit(session.userId);
    const candidate = await this.db.user.findUnique({ where: { id: session.userId }, select: { passwordHash: true } });
    if (!await this.passwords.check(password, candidate?.passwordHash) || !candidate) return this.rejectMfa(session.userId);
    const revoked = await this.db.$transaction(async (tx) => {
      const account = await this.lockAccount(tx, session.userId);
      if (!account?.active || account.role !== 'admin' || account.passwordHash !== candidate.passwordHash) return false;
      const now = new Date();
      const stillActive = await tx.authSession.findFirst({
        where: {
          id: session.sessionId, revokedAt: null, mfaVerifiedAt: { not: null },
          idleExpiresAt: { gt: now }, absoluteExpiresAt: { gt: now },
        }, select: { id: true },
      });
      const state = await tx.adminMfa.findUnique({ where: { userId: account.id } });
      if (!stillActive || !state?.encryptedSecret || !await this.consumeProof(tx, state, proof, now)) return false;
      await tx.adminMfa.update({
        where: { userId: account.id },
        data: { encryptedSecret: null, lastUsedStep: null, grantDigest: null, grantExpiresAt: null },
      });
      await tx.authRecoveryCode.updateMany({ where: { userId: account.id, usedAt: null }, data: { usedAt: now } });
      await tx.authSession.updateMany({ where: { userId: account.id, revokedAt: null }, data: { revokedAt: now } });
      await tx.authMfaChallenge.updateMany({
        where: { userId: account.id, consumedAt: null }, data: { consumedAt: now, encryptedSetup: null },
      });
      await authAudit(tx, { action: 'auth.mfa_revoked', actorUserId: account.id, targetType: 'user', targetId: account.id.toString() });
      return true;
    });
    if (!revoked) return this.rejectMfa(session.userId);
  }

  async authenticate(digest: string): Promise<AuthenticatedSession | undefined> {
    const [session] = await this.db.$queryRaw<AuthenticatedSession[]>`
      UPDATE ${this.db.table('auth_sessions')} AS s
      SET idle_expires_at = LEAST(s.absolute_expires_at,
        statement_timestamp() + ${idleMs} * INTERVAL '1 millisecond')
      FROM ${this.db.table('users')} AS u
      WHERE s.token_digest = ${digest} AND u.id = s.user_id AND u.active
        AND (u.role::text <> 'admin' OR (s.mfa_verified_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM ${this.db.table('admin_mfa')} AS factor
          WHERE factor.user_id = u.id AND factor.encrypted_secret IS NOT NULL
        )))
        AND s.revoked_at IS NULL AND s.idle_expires_at > statement_timestamp()
        AND s.absolute_expires_at > statement_timestamp()
      RETURNING s.id AS "sessionId", u.id AS "userId", u.username, u.role::text AS role, s.idle_expires_at AS "expiresAt"
    `;
    return session;
  }

  async logout(session: AuthenticatedSession) {
    await this.db.$transaction(async (tx) => {
      const change = await tx.authSession.updateMany({
        where: { id: session.sessionId, userId: session.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (change.count) {
        await authAudit(tx, {
          actorUserId: session.userId, action: 'auth.logout',
          targetType: 'auth_session', targetId: session.sessionId.toString(),
        });
      }
    });
  }

  private async rejectLogin(): Promise<never> {
    await authAudit(this.db, {
      action: 'auth.login_failed', targetType: 'authentication', targetId: 'anonymous',
    });
    throw new UnauthorizedException('Invalid credentials.');
  }

  private async rejectMfa(userId: bigint): Promise<never> {
    await authAudit(this.db, { action: 'auth.mfa_failed', actorUserId: userId, targetType: 'user', targetId: userId.toString() });
    throw new UnauthorizedException('Invalid verification.');
  }

  private async enforceMfaLimit(userId: bigint) {
    if (!await this.consumeLimit(this.http.rateKey('mfa', userId.toString()), mfaAttempts)) {
      throw new HttpException('Try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async withChallenge<T>(
    digest: string | undefined,
    action: (
      tx: Prisma.TransactionClient, challenge: AuthMfaChallenge, state: AdminMfa | null,
      now: Date, account: LoginAccount, previous: Predecessor,
    ) => Promise<T | undefined>,
  ): Promise<T> {
    if (!digest) throw new UnauthorizedException('Invalid verification.');
    const initial = await this.db.authMfaChallenge.findUnique({
      where: { tokenDigest: digest }, select: { userId: true, predecessor: true, consumedAt: true, expiresAt: true },
    });
    if (!initial || initial.consumedAt || initial.expiresAt <= new Date()) {
      throw new UnauthorizedException('Invalid verification.');
    }
    await this.enforceMfaLimit(initial.userId);
    const result = await this.db.$transaction(async (tx) => {
      const previous = await this.findPredecessor(tx, initial.predecessor);
      const account = await this.lockAccount(tx, initial.userId, previous?.userId);
      if (!account?.active || account.role !== 'admin') return undefined;
      const now = new Date();
      const challenge = await tx.authMfaChallenge.findUnique({ where: { tokenDigest: digest } });
      if (!challenge || challenge.consumedAt || challenge.expiresAt <= now || challenge.attempts >= mfaAttempts) return undefined;
      await tx.authMfaChallenge.update({ where: { tokenDigest: digest }, data: { attempts: { increment: 1 } } });
      const state = await tx.adminMfa.findUnique({ where: { userId: account.id } });
      return action(tx, challenge, state, now, account, previous);
    });
    if (result === undefined) return this.rejectMfa(initial.userId);
    return result;
  }

  private async consumeProof(tx: Prisma.TransactionClient, state: AdminMfa, proof: MfaProof, now: Date) {
    if (proof.method === 'recovery') {
      const used = await tx.authRecoveryCode.updateMany({
        where: { userId: state.userId, codeDigest: tokenDigest(proof.code), usedAt: null },
        data: { usedAt: now },
      });
      return used.count === 1;
    }
    const step = matchingStep(this.vault.decrypt(state.userId, state.encryptedSecret!), proof.code, now);
    if (step === undefined || state.lastUsedStep === null || step <= state.lastUsedStep) return false;
    await tx.adminMfa.update({ where: { userId: state.userId }, data: { lastUsedStep: step } });
    return true;
  }

  private findPredecessor(tx: Prisma.TransactionClient, digest?: string | null): Promise<Predecessor> {
    if (!digest) return Promise.resolve(null);
    return tx.authSession.findUnique({ where: { tokenDigest: digest }, select: { id: true, userId: true } });
  }

  private async lockAccount(tx: Prisma.TransactionClient, userId: bigint, previousUserId = userId) {
    const accounts = await tx.$queryRaw<LoginAccount[]>`
      SELECT id, username, role::text AS role, active, password_hash AS "passwordHash"
      FROM ${this.db.table('users')} WHERE id IN (${userId}, ${previousUserId})
      ORDER BY id FOR NO KEY UPDATE
    `;
    return accounts.find(({ id }) => id === userId);
  }

  private async issueSession(tx: Prisma.TransactionClient, account: LoginAccount, previous: Predecessor, verified: boolean): Promise<CompletedLogin> {
    const now = new Date();
    if (account.role === 'admin' && !verified) throw new Error('Administrator MFA is required.');
    if (previous) {
      const retired = await tx.authSession.updateMany({
        where: { id: previous.id, revokedAt: null }, data: { revokedAt: now },
      });
      if (retired.count) await authAudit(tx, {
        actorUserId: account.id, action: 'auth.session_revoked', targetType: 'auth_session',
        targetId: previous.id.toString(), metadata: { reason: 'rotation' },
      });
    }
    const token = newToken();
    const record = await tx.authSession.create({
      data: {
        tokenDigest: tokenDigest(token), userId: account.id, createdAt: now,
        idleExpiresAt: new Date(now.getTime() + idleMs),
        absoluteExpiresAt: new Date(now.getTime() + absoluteMs), mfaVerifiedAt: verified ? now : null,
      },
      select: { id: true, idleExpiresAt: true },
    });
    await authAudit(tx, {
      actorUserId: account.id, action: 'auth.login_succeeded', targetType: 'auth_session', targetId: record.id.toString(),
    });
    return {
      token, lifetimeMs: absoluteMs,
      authenticated: {
        sessionId: record.id, userId: account.id, username: account.username,
        role: account.role, expiresAt: record.idleExpiresAt,
      },
    };
  }

  private async consumeLimit(key: string, limit: number) {
    const rows = await this.db.$queryRaw<{ attempts: number }[]>`
      INSERT INTO ${this.db.table('auth_login_limits')} AS bucket (key_digest, attempts, expires_at)
      VALUES (${key}, 1, statement_timestamp() + ${windowSeconds} * INTERVAL '1 second')
      ON CONFLICT (key_digest) DO UPDATE SET
        attempts = CASE WHEN bucket.expires_at <= statement_timestamp() THEN 1 ELSE bucket.attempts + 1 END,
        expires_at = CASE WHEN bucket.expires_at <= statement_timestamp() THEN EXCLUDED.expires_at ELSE bucket.expires_at END
      WHERE bucket.expires_at <= statement_timestamp() OR bucket.attempts < ${limit}
      RETURNING attempts
    `;
    return rows.length === 1;
  }

  private async clean() {
    if (this.cleaning) return;
    this.cleaning = true;
    try {
      const sessions = this.db.table('auth_sessions');
      const limits = this.db.table('auth_login_limits');
      const challenges = this.db.table('auth_mfa_challenges');
      await this.db.$executeRaw`
        DELETE FROM ${sessions} WHERE id IN (
          SELECT id FROM ${sessions}
          WHERE idle_expires_at < now() - ${retention}::interval OR revoked_at < now() - ${retention}::interval
          ORDER BY id LIMIT 500 FOR UPDATE SKIP LOCKED
        )
      `;
      await this.db.$executeRaw`
        DELETE FROM ${limits} WHERE key_digest IN (
          SELECT key_digest FROM ${limits} WHERE expires_at < now() - INTERVAL '1 hour'
          ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED
        )
      `;
      await this.db.$executeRaw`
        DELETE FROM ${challenges} WHERE token_digest IN (
          SELECT token_digest FROM ${challenges} WHERE expires_at < now()
          ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED
        )
      `;
    } catch {
      this.logger.warn('Authentication cleanup will retry at the next interval.');
    } finally {
      this.cleaning = false;
    }
  }
}
