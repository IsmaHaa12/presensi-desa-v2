import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { leaveErrors, type LeaveCreate, type LeaveDecision, type LeaveQuery } from '@sipdes/contracts';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';

type Change = LeaveDecision | { action: 'cancel' } | ({ action: 'create' } & LeaveCreate);
const summary = { id: true, startDate: true, endDate: true, category: true, status: true,
  employee: { select: { name: true, employeeCode: true } } } as const;
type Row = Prisma.LeaveRequestGetPayload<{ select: typeof summary }>;
const day = (date: Date) => date.toISOString().slice(0, 10);
function present(row: Row) {
  return { id: String(row.id), startDate: day(row.startDate), endDate: day(row.endDate),
    category: row.category, status: row.status, ...row.employee };
}

@Injectable()
export class LeaveService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async change(actor: AuthenticatedSession, id: bigint | null, change: Change) {
    const input = change.action === 'create' ? change : null;
    const note = 'reason' in change ? change.reason : null;
    const [result] = await this.db.$queryRaw<{ outcome: string; result_id: bigint | null }[]>`
      SELECT * FROM ${this.db.table('apply_leave_change')}(${actor.userId}::bigint,${actor.sessionId}::bigint,
        ${change.action}::text,${id}::bigint,${input?.category ?? null}::text,${input?.startDate ?? null}::date,
        ${input?.endDate ?? null}::date,${note}::text)
    `;
    switch (result.outcome) {
      case 'ok': return { id: String(result.result_id) };
      case 'missing': throw new NotFoundException(leaveErrors.missing);
      case 'forbidden': throw new ForbiddenException(leaveErrors.forbidden);
      case 'invalid': throw new BadRequestException(leaveErrors.invalid);
      case 'attendance': case 'overlap': case 'changed': case 'schedule':
        throw new ConflictException(leaveErrors[result.outcome]);
      default: throw new Error('Unexpected leave operation result.');
    }
  }

  async list(actor: AuthenticatedSession, query: LeaveQuery) {
    const employee: Prisma.EmployeeWhereInput = actor.role === 'admin' ? {} : { userId: actor.userId, active: true };
    if (query.q) {
      const pattern = query.q.replace(/[\\%_]/g, '\\$&');
      employee.OR = [{ name: { contains: pattern, mode: 'insensitive' } },
        { employeeCode: { contains: pattern, mode: 'insensitive' } }];
    }
    const rows = await this.db.leaveRequest.findMany({
      where: { employee, status: query.status, category: query.category }, select: summary,
      orderBy: { id: 'desc' }, skip: (query.page - 1) * 10, take: 11,
    });
    return { items: rows.slice(0, 10).map(present), hasNext: rows.length > 10 };
  }

  async detail(actor: AuthenticatedSession, id: bigint) {
    return this.db.$transaction(async (tx) => {
      const [notes] = await tx.$queryRaw<{ reason: string; decision_reason: string | null }[]>`
        SELECT * FROM ${this.db.table('read_leave_notes')}(${actor.userId},${actor.sessionId},${id})
      `;
      if (!notes) throw new NotFoundException(leaveErrors.missing);
      const row = await tx.leaveRequest.findUniqueOrThrow({ where: { id }, select: { ...summary,
        revokedAt: true, decidedAt: true, revokedWorkdays: true,
      } });
      const days = await tx.$queryRaw<{ day: string }[]>`
        SELECT business_date::text AS day FROM ${this.db.table('leave_days')}
        WHERE leave_request_id = ${id} ORDER BY business_date
      `;
      return { ...present(row), reason: notes.reason, decisionReason: notes.decision_reason,
        decidedAt: row.decidedAt?.toISOString() ?? null, revokedAt: row.revokedAt?.toISOString() ?? null,
        days: days.map((entry) => entry.day), revokedWorkdays: row.revokedWorkdays.map(day) };
    }, { isolationLevel: 'RepeatableRead' });
  }
}
