import { BadRequestException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { reportErrors, type AttendanceReport, type PdfReportRequest } from '@sipdes/contracts';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { calendarJoin, coveredLeave, reportDayStatus, ReportingClock } from './reporting-sql.js';

const maxEmployees = 500;
type Employee = { name: string; employeeCode: string; position: string };
export type PdfDay = Employee & AttendanceReport['days'][number];
export type PdfMonth = Employee & {
  hadir: number; izin: number; sakit: number; cuti: number; dinas: number;
  absent: number; assessed: number; unknown: number; off: number; pending: number; unresolved: number; missingCheckout: number;
};
type Period = { from: string; to: string; generatedAt: Date; total: number };
export type PdfSnapshot = Period & (
  { kind: 'daily' | 'individual'; rows: PdfDay[] } | { kind: 'monthly'; rows: PdfMonth[] }
);
type Result<T> = Period & { valid: boolean; record: T | null };

@Injectable()
export class PdfData {
  constructor(@Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ReportingClock) private readonly clock: ReportingClock) {}

  snapshot(input: PdfReportRequest): Promise<PdfSnapshot> {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL statement_timeout = '1800ms'`;
      // JIT planning overhead can dominate this small, strictly bounded calendar query.
      await tx.$executeRaw`SET LOCAL jit = off`;
      const start = input.kind === 'daily' ? input.date : input.kind === 'monthly' ? input.month + '-01' : input.from;
      const requestedEnd = input.kind === 'monthly'
        ? Prisma.sql`(${start}::date + interval '1 month' - interval '1 day')::date`
        : Prisma.sql`${input.kind === 'daily' ? input.date : input.to}::date`;
      const through = input.kind === 'monthly' ? Prisma.sql`LEAST(${requestedEnd}, today)` : requestedEnd;
      const filter = input.kind === 'individual' ? Prisma.sql`WHERE employee_code = ${input.employeeCode}` : Prisma.empty;
      const projection = input.kind === 'monthly' ? Prisma.sql`
        SELECT employee_code, NULL::date AS day, jsonb_build_object(
          'name', name, 'employeeCode', employee_code, 'position', position,
          'hadir', count(*) FILTER (WHERE status IN ('present', 'late')),
          'izin', count(*) FILTER (WHERE status = 'leave' AND category = 'izin'),
          'sakit', count(*) FILTER (WHERE status = 'leave' AND category = 'sakit'),
          'cuti', count(*) FILTER (WHERE status = 'leave' AND category = 'cuti'),
          'dinas', count(*) FILTER (WHERE status = 'leave' AND category = 'dinas_luar'),
          'absent', count(*) FILTER (WHERE status = 'absent'),
          'assessed', count(*) FILTER (WHERE assessed),
          'unknown', count(*) FILTER (WHERE status = 'unknown'),
          'off', count(*) FILTER (WHERE status = 'off'),
          'pending', count(*) FILTER (WHERE status = 'pending'),
          'unresolved', count(*) FILTER (WHERE status = 'leave'
            AND (category IS NULL OR category NOT IN ('izin', 'sakit', 'cuti', 'dinas_luar'))),
          'missingCheckout', count(*) FILTER (WHERE check_in_at IS NOT NULL AND check_out_at IS NULL)
        ) AS record FROM classified GROUP BY employee_code, name, position
      ` : Prisma.sql`
        SELECT employee_code, day, jsonb_build_object(
          'name', name, 'employeeCode', employee_code, 'position', position, 'date', to_char(day, 'YYYY-MM-DD'),
          'status', status, 'checkInAt', check_in_at, 'checkOutAt', check_out_at
        ) AS record FROM classified
      `;
      const result = await tx.$queryRaw<Result<PdfDay | PdfMonth>[]>(Prisma.sql`
        WITH instant AS MATERIALIZED (
          SELECT ${this.clock.instant()} AS "generatedAt"
        ), clock AS (
          SELECT "generatedAt", ("generatedAt" AT TIME ZONE 'Asia/Jakarta')::date AS today FROM instant
        ), bounds AS (
          SELECT ${start}::date AS first, ${through} AS last, today, "generatedAt" FROM clock
        ), roster AS MATERIALIZED (
          SELECT id, name, employee_code, position FROM ${this.db.table('employees')}
          ${filter} ORDER BY employee_code LIMIT ${maxEmployees + 1}
        ), meta AS (
          SELECT first, last, today, "generatedAt", first <= last AND last <= today AS valid,
            (SELECT count(*)::int FROM roster) AS total FROM bounds
        ), classified AS (
          SELECT e.name, e.employee_code, e.position, d.day, a.check_in_at, a.check_out_at, approved.category,
            (employment.employed IS TRUE AND d.day < m.today) AS assessed,
            ${reportDayStatus} AS status
          FROM meta m CROSS JOIN roster e
          CROSS JOIN LATERAL (
            SELECT m.first + offset_days AS day FROM generate_series(0, 30) AS days(offset_days)
            WHERE offset_days <= m.last - m.first
          ) d
          LEFT JOIN ${this.db.table('attendance')} a ON a.employee_id = e.id AND a.business_date = d.day
          ${calendarJoin(this.db)}
          CROSS JOIN LATERAL (
            SELECT count(*) > 0 AS on_day,
              CASE WHEN count(DISTINCT r.category) = 1 THEN min(r.category) END AS category
            FROM ${this.db.table('leave_requests')} r WHERE ${coveredLeave(this.db)}
          ) approved
          WHERE m.valid AND m.total <= ${maxEmployees}
        ), records AS (${projection})
        SELECT to_char(m.first, 'YYYY-MM-DD') AS "from", to_char(m.last, 'YYYY-MM-DD') AS "to",
          m."generatedAt", m.valid, m.total, r.record
        FROM meta m LEFT JOIN records r ON true ORDER BY r.employee_code, r.day`);
      const { valid, total, from, to, generatedAt } = result[0];
      if (!valid) throw new BadRequestException(reportErrors.invalid);
      if (total > maxEmployees) throw new UnprocessableEntityException(reportErrors.limit);
      if (input.kind === 'individual' && total === 0) throw new NotFoundException(reportErrors.missing);
      const period = { from, to, total, generatedAt };
      if (input.kind === 'monthly') return { ...period, kind: input.kind, rows: records(result as Result<PdfMonth>[]) };
      return { ...period, kind: input.kind, rows: records(result as Result<PdfDay>[]) };
    }, { maxWait: 1_000, timeout: 3_000 });
  }
}

function records<T>(results: Result<T>[]): T[] {
  return results.flatMap(({ record }) => record === null ? [] : [record]);
}
