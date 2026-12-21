import { z } from 'zod';
import { employeeCodeSchema } from './employees.js';

const date = z.iso.date().refine((day) => !day.startsWith('0000'));
const range = { from: date, to: date };
const validRange = ({ from, to }: { from: string; to: string }) =>
  from <= to && Date.parse(to) - Date.parse(from) < 31 * 86_400_000;
export const ownReportQuery = z.strictObject(range).refine(validRange);
export const adminReportQuery = z.strictObject({ ...range, employeeCode: employeeCodeSchema }).refine(validRange);
export const pdfReportRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('daily'), date }),
  z.strictObject({ kind: z.literal('monthly'), month: z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/) }),
  z.strictObject({ kind: z.literal('individual'), ...range, employeeCode: employeeCodeSchema }).refine(validRange),
]);
export const pdfReportId = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const pdfReportResponse = z.strictObject({
  reportId: pdfReportId, expiresAt: z.iso.datetime(), generatedAt: z.iso.datetime(),
  simulation: z.literal(true), empty: z.boolean(),
});
export type PdfReportRequest = z.infer<typeof pdfReportRequest>;

export const reportStatuses = ['present', 'late', 'leave', 'absent', 'off', 'pending', 'unknown'] as const;
const counts = z.record(z.enum(reportStatuses), z.int().nonnegative());
export const attendanceReport = z.strictObject({
  employee: z.strictObject({ name: z.string(), employeeCode: employeeCodeSchema }),
  days: z.array(z.strictObject({ date, status: z.enum(reportStatuses),
    checkInAt: z.iso.datetime().nullable(), checkOutAt: z.iso.datetime().nullable() })).max(31),
  counts,
});
export const reportErrors = {
  invalid: 'Invalid report query.', missing: 'Report employee not found.', limit: 'Report exceeds the export limits.',
} as const;
export type AttendanceReport = z.infer<typeof attendanceReport>;
