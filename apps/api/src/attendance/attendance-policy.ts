import { randomBytes } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { attendanceErrors, type AttendanceEvent, type HolidayPolicy, type QrChallenge, type Schedule } from '@sipdes/contracts';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import { requireTransactionSession } from '../auth/transaction-session.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { AttendanceClock, dateOnly } from './attendance-clock.js';
import { sha256 } from './evidence.js';

export function attendanceAudit(
  tx: Prisma.TransactionClient, actor: AuthenticatedSession, target: string, id: bigint, action: string,
) {
  return tx.auditEvent.create({
    data: { actorUserId: actor.userId, action, targetType: target, targetId: id.toString() },
    select: { id: true },
  });
}

@Injectable()
export class AttendancePolicy {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AttendanceClock) private readonly clock: AttendanceClock,
  ) {}

  async issue(actor: AuthenticatedSession, purpose: AttendanceEvent): Promise<QrChallenge> {
    const token = 'SIPDES1.' + randomBytes(32).toString('base64url');
    return this.write(actor, async (tx) => {
      const now = await this.clock.now(tx);
      const expiresAt = new Date(now.getTime() + 90_000);
      const { id } = await tx.qrChallenge.create({
        data: { tokenDigest: sha256(token), purpose, issuedAt: now, expiresAt, issuerUserId: actor.userId },
        select: { id: true },
      });
      await attendanceAudit(tx, actor, 'qr_challenge', id, 'attendance.qr_issued');
      return { id: id.toString(), purpose, expiresAt: expiresAt.toISOString(), token };
    });
  }

  async revoke(actor: AuthenticatedSession, id: bigint) {
    await this.write(actor, async (tx) => {
      if (!await tx.qrChallenge.findUnique({ where: { id }, select: { id: true } })) {
        throw new NotFoundException(attendanceErrors.notFound);
      }
      const updated = await tx.qrChallenge.updateMany({
        where: { id, revokedAt: null }, data: { revokedAt: await this.clock.now(tx) },
      });
      if (updated.count) await attendanceAudit(tx, actor, 'qr_challenge', id, 'attendance.qr_revoked');
    });
  }

  async list() {
    const [schedules, holidays] = await this.db.$transaction([
      this.db.workSchedule.findMany({ orderBy: [{ effectiveFrom: 'desc' }, { weekday: 'asc' }], take: 100 }),
      this.db.holiday.findMany({ orderBy: { businessDate: 'desc' }, take: 100 }),
    ]);
    return {
      schedules: schedules.map(({ id, weekday, startTime, endTime, graceMinutes, effectiveFrom, effectiveTo }) => ({
        id: id.toString(), weekday, start: startTime.toISOString().slice(11, 16),
        end: endTime.toISOString().slice(11, 16), graceMinutes,
        effectiveFrom: effectiveFrom.toISOString().slice(0, 10), effectiveTo: effectiveTo?.toISOString().slice(0, 10) ?? null,
      })),
      holidays: holidays.map(({ businessDate, label }) => ({ date: businessDate.toISOString().slice(0, 10), label })),
    };
  }

  async schedule(actor: AuthenticatedSession, input: Schedule) {
    return this.write(actor, async (tx) => {
      const [row] = await tx.$queryRaw<{ id: bigint }[]>`
        INSERT INTO ${this.db.table('work_schedules')}
          (weekday, grace_minutes, start_time, end_time, effective_from, effective_to)
        VALUES (${input.weekday}, ${input.graceMinutes}, ${input.start}::time, ${input.end}::time,
          ${input.effectiveFrom}::date, ${input.effectiveTo}::date)
        ON CONFLICT ON CONSTRAINT work_schedules_effective_period_excl DO NOTHING RETURNING id
      `;
      if (!row) throw new ConflictException(attendanceErrors.policy);
      await attendanceAudit(tx, actor, 'work_schedule', row.id, 'attendance.schedule_created');
      return { id: row.id.toString() };
    });
  }

  async closeSchedule(actor: AuthenticatedSession, id: bigint, day: string) {
    await this.write(actor, async (tx) => {
      const date = dateOnly(day);
      const result = await tx.workSchedule.updateMany({
        where: {
          id, effectiveFrom: { lte: date }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: date } }],
        },
        data: { effectiveTo: date },
      });
      if (!result.count) throw new ConflictException(attendanceErrors.policy);
      await attendanceAudit(tx, actor, 'work_schedule', id, 'attendance.schedule_closed');
    });
  }

  async holiday(actor: AuthenticatedSession, input: HolidayPolicy) {
    await this.write(actor, async (tx) => {
      const date = dateOnly(input.date);
      const { id } = await tx.holiday.upsert({
        where: { businessDate: date }, create: { businessDate: date, label: input.label },
        update: { label: input.label }, select: { id: true },
      });
      await attendanceAudit(tx, actor, 'holiday', id, 'attendance.holiday_saved');
    });
  }

  private async write<T>(actor: AuthenticatedSession, operation: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await this.db.$transaction(async (tx) => {
        await requireTransactionSession(this.db, tx, actor, 'admin');
        return operation(tx);
      });
    } catch (failure) {
      if (failure instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2004'].includes(failure.code)) {
        throw new ConflictException(attendanceErrors.policy);
      }
      throw failure;
    }
  }
}
