import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { reportErrors, type AttendanceReport } from '@sipdes/contracts';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

type Scope = { userId: bigint } | { employeeCode: string };
type Row = AttendanceReport['employee'] & {
  date: string;
  status: AttendanceReport['days'][number]['status'];
  checkInAt: Date | null;
  checkOutAt: Date | null;
};

@Injectable()
export class ReportingService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async attendance({ from, to }: { from: string; to: string }, scope: Scope): Promise<AttendanceReport> {
    const owner = 'userId' in scope
      ? Prisma.sql`e.user_id = ${scope.userId} AND e.active`
      : Prisma.sql`e.employee_code = ${scope.employeeCode}`;
    // One read snapshot keeps the calendar, decisions, attendance and totals consistent.
    const rows = await this.db.$queryRaw<Row[]>`
      WITH days AS (
        SELECT ${from}::date + day_offset AS day
        FROM generate_series(0, ${to}::date - ${from}::date) AS date_offsets(day_offset)
      )
      SELECT e.name, e.employee_code AS "employeeCode", to_char(d.day, 'YYYY-MM-DD') AS date,
        a.check_in_at AS "checkInAt", a.check_out_at AS "checkOutAt",
        CASE
          WHEN a.id IS NOT NULL THEN a.status::text
          WHEN approved.on_day THEN 'leave'
          WHEN NOT calendar.on_day THEN 'off'
          WHEN d.day >= (statement_timestamp() AT TIME ZONE 'Asia/Jakarta')::date THEN 'pending'
          WHEN NOT e.active OR d.day <= (e.updated_at AT TIME ZONE 'Asia/Jakarta')::date THEN 'unknown'
          ELSE 'absent'
        END AS status
      FROM ${this.db.table('employees')} e CROSS JOIN days d
      LEFT JOIN ${this.db.table('attendance')} a ON a.employee_id = e.id AND a.business_date = d.day
      CROSS JOIN LATERAL (
        SELECT EXISTS (
          SELECT FROM ${this.db.table('work_schedules')} w
          WHERE w.weekday = extract(isodow FROM d.day) AND w.effective_from <= d.day
            AND (w.effective_to IS NULL OR w.effective_to >= d.day)
        ) AND NOT EXISTS (
          SELECT FROM ${this.db.table('holidays')} h WHERE h.business_date = d.day
        ) AS on_day
      ) calendar
      CROSS JOIN LATERAL (
        SELECT EXISTS (
          SELECT FROM ${this.db.table('leave_requests')} r
          WHERE r.employee_id = e.id AND d.day BETWEEN r.start_date AND r.end_date AND (
            (r.status = 'approved' AND (calendar.on_day OR EXISTS (
              SELECT FROM ${this.db.table('leave_days')} ld
              WHERE ld.employee_id = e.id AND ld.business_date = d.day AND ld.leave_request_id = r.id
            )))
            OR (r.status = 'cancelled' AND d.day < (r.revoked_at AT TIME ZONE 'Asia/Jakarta')::date
              AND (calendar.on_day OR d.day = ANY(r.revoked_workdays)))
          )
        ) AS on_day
      ) approved
      WHERE ${owner}
      ORDER BY d.day
    `;
    if (!rows.length) throw new NotFoundException(reportErrors.missing);
    const { name, employeeCode } = rows[0];
    const counts: AttendanceReport['counts'] = { present: 0, late: 0, leave: 0, absent: 0, off: 0, pending: 0, unknown: 0 };
    const days = rows.map(({ date, status, checkInAt, checkOutAt }) => {
      counts[status]++;
      return { date, status, checkInAt: checkInAt?.toISOString() ?? null, checkOutAt: checkOutAt?.toISOString() ?? null };
    });
    return { employee: { name, employeeCode }, days, counts };
  }
}
