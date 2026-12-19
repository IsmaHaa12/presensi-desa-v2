import { UnauthorizedException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuthenticatedSession } from './auth.service.js';

export async function requireTransactionSession(
  db: PrismaService, tx: Prisma.TransactionClient, actor: AuthenticatedSession, role: 'admin' | 'employee',
) {
  const [user] = await tx.$queryRaw<{ id: bigint }[]>`
    SELECT id FROM ${db.table('users')} WHERE id = ${actor.userId}
      AND active AND role::text = ${role} FOR NO KEY UPDATE
  `;
  if (!user) throw new UnauthorizedException('Authentication required.');
  const [session] = await tx.$queryRaw<{ id: bigint }[]>`
    SELECT s.id FROM ${db.table('auth_sessions')} AS s
    WHERE s.id = ${actor.sessionId} AND s.user_id = ${actor.userId}
      AND s.revoked_at IS NULL AND s.idle_expires_at > statement_timestamp()
      AND s.absolute_expires_at > statement_timestamp()
      AND (${role}::text <> 'admin' OR (s.mfa_verified_at IS NOT NULL AND EXISTS (
        SELECT 1 FROM ${db.table('admin_mfa')} AS factor
        WHERE factor.user_id = s.user_id AND factor.encrypted_secret IS NOT NULL
      )))
    FOR NO KEY UPDATE
  `;
  if (!session) throw new UnauthorizedException('Authentication required.');
}
