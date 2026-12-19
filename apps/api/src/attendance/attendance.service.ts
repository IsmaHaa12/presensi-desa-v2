import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { attendanceErrors, type AttendanceEvent, type AttendanceHistory, type AttendanceReceipt } from '@sipdes/contracts';
import type { AuthenticatedSession } from '../auth/auth.service.js';
import { requireTransactionSession } from '../auth/transaction-session.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { AttendanceClock, businessDay, dateOnly } from './attendance-clock.js';
import { attendanceAudit } from './attendance-policy.js';
import { EvidenceStorage, sha256, type StagedEvidence } from './evidence.js';

const pageSize = 20;
const resultSelection = { id: true, businessDate: true, checkInAt: true, checkOutAt: true, status: true } as const;
type Result = Prisma.AttendanceGetPayload<{ select: typeof resultSelection }>;
type Challenge = { id: bigint; purpose: AttendanceEvent; issuedAt: Date; expiresAt: Date; revokedAt: Date | null };
type Shift = { start: Date; end: Date; grace: number };

function receipt(row: Result, event: AttendanceEvent, evidenceId: bigint): AttendanceReceipt {
  const happenedAt = event === 'check_in' ? row.checkInAt : row.checkOutAt;
  if (!happenedAt) throw new Error('Attendance receipt is incomplete.');
  return {
    id: row.id.toString(), event, businessDate: row.businessDate.toISOString().slice(0, 10),
    happenedAt: happenedAt.toISOString(), status: row.status, evidenceId: evidenceId.toString(),
  };
}

@Injectable()
export class AttendanceService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(AttendanceClock) private readonly clock: AttendanceClock,
    @Inject(EvidenceStorage) private readonly evidence: EvidenceStorage,
  ) {}

  async submit(actor: AuthenticatedSession, event: AttendanceEvent, token: string, key: string, image: StagedEvidence) {
    const tokenDigest = sha256(token);
    const requestDigest = sha256(tokenDigest + image.rawDigest);
    const operation = 'attendance.' + event;
    try {
      return await this.db.$transaction(async (tx) => {
        // Future leave approval takes this same employee lock before examining a business date.
        const [employee] = await tx.$queryRaw<{ id: bigint; active: boolean }[]>`
          SELECT id, active FROM ${this.db.table('employees')} WHERE user_id = ${actor.userId} FOR NO KEY UPDATE
        `;
        if (!employee?.active) throw new ForbiddenException(attendanceErrors.unavailable);
        await requireTransactionSession(this.db, tx, actor, 'employee');
        const prior = await tx.idempotencyKey.findUnique({
          where: { userId_operation_requestKey: { userId: actor.userId, operation, requestKey: key } },
          select: { requestDigest: true, resultReference: true, expiresAt: true },
        });
        if (prior) {
          if (prior.requestDigest !== requestDigest || prior.expiresAt <= await this.clock.now(tx)) {
            throw new ConflictException(attendanceErrors.idempotency);
          }
          return this.previousReceipt(tx, employee.id, BigInt(prior.resultReference), event);
        }

        const [challenge] = await tx.$queryRaw<Challenge[]>`
          SELECT id, purpose::text, issued_at AS "issuedAt", expires_at AS "expiresAt", revoked_at AS "revokedAt"
          FROM ${this.db.table('qr_challenges')} WHERE token_digest = ${tokenDigest} FOR SHARE
        `;
        const now = await this.clock.now(tx);
        if (!challenge || challenge.revokedAt !== null || challenge.issuedAt > now
            || challenge.expiresAt <= now || challenge.purpose !== event) {
          throw new ConflictException(attendanceErrors.challenge);
        }
        const consumed = await tx.$executeRaw`
          INSERT INTO ${this.db.table('attendance_qr_uses')} (challenge_id, employee_id)
          VALUES (${challenge.id}, ${employee.id}) ON CONFLICT DO NOTHING
        `;
        if (!consumed) throw new ConflictException(attendanceErrors.replay);

        const day = businessDay(now);
        const row = event === 'check_in' ? await this.checkIn(tx, employee.id, day, now)
          : await this.checkOut(tx, employee.id, day, now);
        const [photo] = await tx.$queryRaw<{ id: bigint }[]>`
          INSERT INTO ${this.db.table('attendance_evidence')}
            (attendance_id, event_type, object_key, mime, byte_size, sha256)
          VALUES (${row.id}, ${event}::text::${this.db.table('attendance_event')}, ${image.key}, 'image/jpeg', ${image.bytes}, ${image.digest})
          RETURNING id
        `;
        await tx.idempotencyKey.create({ data: {
          userId: actor.userId, operation, requestKey: key, requestDigest, resultReference: row.id.toString(),
          expiresAt: new Date(now.getTime() + 48 * 60 * 60 * 1000),
        }, select: { id: true } });
        await attendanceAudit(tx, actor, 'attendance', row.id, operation);
        await image.publish();
        return receipt(row, event, photo.id);
      });
    } catch (failure) {
      if (failure instanceof Prisma.PrismaClientKnownRequestError && failure.code === 'P2002') {
        throw new ConflictException(attendanceErrors.duplicate);
      }
      throw failure;
    }
  }

  async history(actor: AuthenticatedSession, page: number): Promise<AttendanceHistory> {
    const rows = await this.db.attendance.findMany({
      where: { employee: { userId: actor.userId, active: true } },
      orderBy: [{ businessDate: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize + 1,
      select: {
        ...resultSelection, scheduledStartAt: true, scheduledEndAt: true, graceMinutes: true,
        evidence: { select: { id: true, eventType: true }, orderBy: { id: 'asc' } },
      },
    });
    return {
      page, hasNext: page < 1_000 && rows.length > pageSize,
      items: rows.slice(0, pageSize).map((row) => ({
        id: row.id.toString(), businessDate: row.businessDate.toISOString().slice(0, 10), status: row.status,
        checkInAt: row.checkInAt.toISOString(), checkOutAt: row.checkOutAt?.toISOString() ?? null,
        scheduledStartAt: row.scheduledStartAt.toISOString(), scheduledEndAt: row.scheduledEndAt.toISOString(),
        graceMinutes: row.graceMinutes,
        evidence: row.evidence.map((item) => ({ id: item.id.toString(), event: item.eventType })),
      })),
    };
  }

  async readEvidence(actor: AuthenticatedSession, id: bigint) {
    const record = await this.db.attendanceEvidence.findFirst({
      where: { id, attendance: { employee: { userId: actor.userId, active: true } } },
      select: { objectKey: true, mime: true, byteSize: true, sha256: true },
    });
    if (record?.mime !== 'image/jpeg') throw new NotFoundException(attendanceErrors.notFound);
    return this.evidence.read(record.objectKey, record.byteSize, record.sha256);
  }

  private async previousReceipt(tx: Prisma.TransactionClient, employeeId: bigint, id: bigint, event: AttendanceEvent) {
    const row = await tx.attendance.findFirst({
      where: { id, employeeId },
      select: { ...resultSelection, evidence: { where: { eventType: event }, select: { id: true } } },
    });
    if (!row?.evidence[0]) throw new ConflictException(attendanceErrors.idempotency);
    return receipt(row, event, row.evidence[0].id);
  }

  private async checkIn(tx: Prisma.TransactionClient, employeeId: bigint, day: string, now: Date) {
    const date = dateOnly(day);
    const [closed] = await tx.$queryRaw<{ closed: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM ${this.db.table('holidays')} WHERE business_date = ${day}::date)
        OR EXISTS (SELECT 1 FROM ${this.db.table('leave_days')}
          WHERE employee_id = ${employeeId} AND business_date = ${day}::date)
        OR EXISTS (SELECT 1 FROM ${this.db.table('leave_requests')} WHERE employee_id = ${employeeId}
          AND status = 'approved' AND ${day}::date BETWEEN start_date AND end_date) AS closed
    `;
    if (closed.closed) {
      throw new ConflictException(attendanceErrors.holiday);
    }
    const [shift] = await tx.$queryRaw<Shift[]>`
      SELECT (${day}::date + start_time) AT TIME ZONE 'Asia/Jakarta' AS start,
        (${day}::date + end_time) AT TIME ZONE 'Asia/Jakarta' AS "end", grace_minutes AS grace
      FROM ${this.db.table('work_schedules')} WHERE weekday = ${date.getUTCDay() || 7}
        AND effective_from <= ${day}::date AND (effective_to IS NULL OR effective_to >= ${day}::date)
    `;
    if (!shift) throw new ConflictException(attendanceErrors.schedule);
    if (now >= shift.end) throw new ConflictException(attendanceErrors.lateWindow);
    return tx.attendance.create({
      data: {
        employeeId, businessDate: date, checkInAt: now, scheduledStartAt: shift.start, scheduledEndAt: shift.end,
        graceMinutes: shift.grace, status: now.getTime() > shift.start.getTime() + shift.grace * 60_000 ? 'late' : 'present',
      }, select: resultSelection,
    });
  }

  private async checkOut(tx: Prisma.TransactionClient, employeeId: bigint, day: string, now: Date) {
    const row = await tx.attendance.findUnique({
      where: { employeeId_businessDate: { employeeId, businessDate: dateOnly(day) } }, select: resultSelection,
    });
    if (!row) throw new ConflictException(attendanceErrors.missingCheckIn);
    if (row.checkOutAt !== null || now < row.checkInAt) throw new ConflictException(attendanceErrors.duplicate);
    return tx.attendance.update({ where: { id: row.id }, data: { checkOutAt: now }, select: resultSelection });
  }
}
