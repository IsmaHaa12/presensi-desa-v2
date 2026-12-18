import { Inject, Injectable, Logger, UnauthorizedException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { LoginRequest, Role, SessionResponse } from '@sipdes/contracts';
import { PrismaService } from '../database/prisma.service.js';
import { AuthHttp, newToken, tokenDigest } from './auth-http.js';
import { hashPassword, verifyPassword } from './password.js';

const idleMs = 30 * 60 * 1000;
const absoluteMs = 8 * 60 * 60 * 1000;
const windowSeconds = 60;
const accountLimit = 5;
const peerLimit = 60;
const retention = "7 days";

export type AuthenticatedSession = {
  sessionId: bigint;
  userId: bigint;
  username: string;
  role: Role;
  expiresAt: Date;
};

type LoginAccount = { id: bigint; username: string; role: Role; passwordHash: string; active: boolean };

export function sessionResponse(session: AuthenticatedSession): SessionResponse {
  return {
    user: { id: session.userId.toString(), username: session.username, role: session.role },
    expiresAt: session.expiresAt.toISOString(),
  };
}

@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private fallbackHash!: string;
  private cleanup?: NodeJS.Timeout;
  private cleaning = false;
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AuthHttp) private readonly http: AuthHttp,
  ) {}

  async onModuleInit() {
    this.fallbackHash = await hashPassword(newToken());
    this.cleanup = setInterval(() => void this.clean(), 10 * 60 * 1000).unref();
  }

  onModuleDestroy() {
    clearInterval(this.cleanup);
  }

  async login(input: LoginRequest, peer: string, previousDigest?: string) {
    if (!await this.consumeLimit(this.http.rateKey('peer', peer), peerLimit)
        || !await this.consumeLimit(this.http.rateKey('account', input.username), accountLimit)) {
      return undefined;
    }
    const candidate = await this.db.user.findUnique({
      where: { username: input.username },
      select: { id: true, active: true, passwordHash: true },
    });
    const valid = await verifyPassword(input.password, candidate?.passwordHash, this.fallbackHash);
    if (!candidate?.active || !valid) return this.rejectLogin();

    const token = newToken();
    const authenticated = await this.db.$transaction(async (tx) => {
      const previous = previousDigest && await tx.authSession.findUnique({
        where: { tokenDigest: previousDigest },
        select: { id: true, userId: true },
      });
      const previousUserId = previous ? previous.userId : candidate.id;
      const accounts = await tx.$queryRaw<LoginAccount[]>`
        SELECT id, username, role::text AS role, active, password_hash AS "passwordHash"
        FROM ${this.db.table('users')}
        WHERE id IN (${candidate.id}, ${previousUserId})
        ORDER BY id FOR NO KEY UPDATE
      `;
      const account = accounts.find(({ id }) => id === candidate.id);
      if (!account?.active || account.username !== input.username || account.passwordHash !== candidate.passwordHash) {
        return undefined;
      }

      const now = new Date();
      if (previous) {
        const retired = await tx.authSession.updateMany({
          where: { id: previous.id, revokedAt: null },
          data: { revokedAt: now },
        });
        if (retired.count) {
          await tx.auditEvent.create({ data: {
            actorUserId: account.id, action: 'auth.session_revoked', targetType: 'auth_session',
            targetId: previous.id.toString(), metadata: { reason: 'rotation' },
          } });
        }
      }

      const record = await tx.authSession.create({
        data: {
          tokenDigest: tokenDigest(token), userId: account.id, createdAt: now,
          idleExpiresAt: new Date(now.getTime() + idleMs),
          absoluteExpiresAt: new Date(now.getTime() + absoluteMs),
        },
        select: { id: true, idleExpiresAt: true },
      });
      await tx.auditEvent.create({ data: {
        actorUserId: account.id, action: 'auth.login_succeeded',
        targetType: 'auth_session', targetId: record.id.toString(),
      } });
      return {
        sessionId: record.id, userId: account.id, username: account.username,
        role: account.role, expiresAt: record.idleExpiresAt,
      };
    });
    if (!authenticated) return this.rejectLogin();
    return { token, authenticated, lifetimeMs: absoluteMs };
  }

  async authenticate(digest: string): Promise<AuthenticatedSession | undefined> {
    const [session] = await this.db.$queryRaw<AuthenticatedSession[]>`
      UPDATE ${this.db.table('auth_sessions')} AS s
      SET idle_expires_at = LEAST(s.absolute_expires_at,
        statement_timestamp() + ${idleMs} * INTERVAL '1 millisecond')
      FROM ${this.db.table('users')} AS u
      WHERE s.token_digest = ${digest} AND u.id = s.user_id AND u.active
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
        await tx.auditEvent.create({ data: {
          actorUserId: session.userId, action: 'auth.logout',
          targetType: 'auth_session', targetId: session.sessionId.toString(),
        } });
      }
    });
  }

  private async rejectLogin(): Promise<never> {
    await this.db.auditEvent.create({ data: {
      action: 'auth.login_failed', targetType: 'authentication', targetId: 'anonymous',
    } });
    throw new UnauthorizedException('Invalid credentials.');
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
    } catch {
      this.logger.warn('Authentication cleanup will retry at the next interval.');
    } finally {
      this.cleaning = false;
    }
  }
}
