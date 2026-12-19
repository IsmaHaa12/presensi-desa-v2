import type { Prisma } from '../generated/prisma/client.js';

type AuthAction = 'auth.login_failed' | 'auth.login_succeeded' | 'auth.logout'
  | 'auth.session_revoked' | 'auth.authorization_denied' | 'auth.mfa_enrolled'
  | 'auth.mfa_verified' | 'auth.mfa_failed' | 'auth.mfa_revoked';

export function authAudit(db: Pick<Prisma.TransactionClient, 'auditEvent'>, data: {
  action: AuthAction;
  actorUserId?: bigint;
  targetType: 'authentication' | 'auth_session' | 'permission' | 'user';
  targetId: string;
  metadata?: { reason: 'rotation' } | { method: 'totp' | 'recovery' };
}) {
  return db.auditEvent.create({ data, select: { id: true } });
}
