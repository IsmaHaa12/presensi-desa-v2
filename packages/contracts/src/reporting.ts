import { z } from 'zod';
import { employeeCodeSchema } from './employees.js';

const date = z.iso.date().refine((day) => !day.startsWith('0000'));
const range = { from: date, to: date };
const validRange = ({ from, to }: { from: string; to: string }) =>
  from <= to && Date.parse(to) - Date.parse(from) < 31 * 86_400_000;
export const ownReportQuery = z.strictObject(range).refine(validRange);
export const adminReportQuery = z.strictObject({ ...range, employeeCode: employeeCodeSchema }).refine(validRange);

export const reportStatuses = ['present', 'late', 'leave', 'absent', 'off', 'pending', 'unknown'] as const;
const counts = z.record(z.enum(reportStatuses), z.int().nonnegative());
export const attendanceReport = z.strictObject({
  employee: z.strictObject({ name: z.string(), employeeCode: employeeCodeSchema }),
  days: z.array(z.strictObject({ date, status: z.enum(reportStatuses),
    checkInAt: z.iso.datetime().nullable(), checkOutAt: z.iso.datetime().nullable() })).max(31),
  counts,
});
export const reportErrors = { invalid: 'Invalid report query.', missing: 'Report employee not found.' } as const;
export type AttendanceReport = z.infer<typeof attendanceReport>;
