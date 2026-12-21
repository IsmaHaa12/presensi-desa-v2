import type { PrismaService } from '../database/prisma.service.js';
import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

// Both projections evaluate the same schedule and historical leave rules.
@Injectable()
export class ReportingClock {
  instant() { return Prisma.sql`statement_timestamp()`; }
}

export function calendarJoin(db: PrismaService) {
  return Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT ((d.day + w.start_time) AT TIME ZONE 'Asia/Jakarta') AS starts,
        ((d.day + w.end_time) AT TIME ZONE 'Asia/Jakarta') AS ends
        FROM ${db.table('work_schedules')} w
        WHERE w.weekday = extract(isodow FROM d.day) AND w.effective_from <= d.day
          AND (w.effective_to IS NULL OR w.effective_to >= d.day)
          AND NOT EXISTS (
        SELECT FROM ${db.table('holidays')} h WHERE h.business_date = d.day
      )
    ) calendar ON true
    LEFT JOIN LATERAL (
      SELECT i.employed FROM ${db.table('employee_employment_intervals')} i
      WHERE i.employee_id = e.id AND i.effective_from <= calendar.starts
        AND (i.effective_to IS NULL OR i.effective_to >= calendar.ends)
      ORDER BY i.effective_from DESC LIMIT 1
    ) employment ON true`;
}

export function coveredLeave(db: PrismaService) {
  return Prisma.sql`
    r.employee_id = e.id AND d.day BETWEEN r.start_date AND r.end_date AND (
      (r.status = 'approved' AND ((calendar.starts IS NOT NULL AND employment.employed IS DISTINCT FROM FALSE) OR EXISTS (
        SELECT FROM ${db.table('leave_days')} ld
        WHERE ld.employee_id = e.id AND ld.business_date = d.day AND ld.leave_request_id = r.id
      )))
      OR (r.status = 'cancelled' AND d.day < (r.revoked_at AT TIME ZONE 'Asia/Jakarta')::date
        AND ((calendar.starts IS NOT NULL AND employment.employed IS DISTINCT FROM FALSE) OR d.day = ANY(r.revoked_workdays)))
    )`;
}

export const reportDayStatus = Prisma.sql`CASE
  WHEN a.id IS NOT NULL THEN a.status::text
  WHEN approved.on_day THEN 'leave'
  WHEN calendar.starts IS NULL OR employment.employed IS FALSE THEN 'off'
  WHEN d.day >= m.today THEN 'pending'
  WHEN employment.employed IS TRUE THEN 'absent'
  ELSE 'unknown' END`;
