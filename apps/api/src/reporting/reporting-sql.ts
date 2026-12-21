import type { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';

// Both projections evaluate the same schedule and historical leave rules.
export function calendarJoin(db: PrismaService) {
  return Prisma.sql`
    CROSS JOIN LATERAL (
      SELECT EXISTS (
        SELECT FROM ${db.table('work_schedules')} w
        WHERE w.weekday = extract(isodow FROM d.day) AND w.effective_from <= d.day
          AND (w.effective_to IS NULL OR w.effective_to >= d.day)
      ) AND NOT EXISTS (
        SELECT FROM ${db.table('holidays')} h WHERE h.business_date = d.day
      ) AS on_day
    ) calendar`;
}

export function coveredLeave(db: PrismaService) {
  return Prisma.sql`
    r.employee_id = e.id AND d.day BETWEEN r.start_date AND r.end_date AND (
      (r.status = 'approved' AND (calendar.on_day OR EXISTS (
        SELECT FROM ${db.table('leave_days')} ld
        WHERE ld.employee_id = e.id AND ld.business_date = d.day AND ld.leave_request_id = r.id
      )))
      OR (r.status = 'cancelled' AND d.day < (r.revoked_at AT TIME ZONE 'Asia/Jakarta')::date
        AND (calendar.on_day OR d.day = ANY(r.revoked_workdays)))
    )`;
}
