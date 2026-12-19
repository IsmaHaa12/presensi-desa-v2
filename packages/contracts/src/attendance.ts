import { z } from 'zod';
import { employeeIdSchema } from './employees.js';

export const attendanceEventSchema = z.enum(['check_in', 'check_out']);
export const attendanceStatusSchema = z.enum(['present', 'late']);
export const attendanceDateSchema = z.iso.date();
export const qrTokenSchema = z.string().regex(/^SIPDES1\.[A-Za-z0-9_-]{43}$/);
export const attendanceKeySchema = z.uuid({ version: 'v4' });
export const qrIssueSchema = z.strictObject({ purpose: attendanceEventSchema });
export const qrChallengeSchema = z.strictObject({
  id: employeeIdSchema, purpose: attendanceEventSchema, token: qrTokenSchema, expiresAt: z.iso.datetime(),
});
export const receiptSchema = z.strictObject({
  id: employeeIdSchema, event: attendanceEventSchema, businessDate: attendanceDateSchema,
  happenedAt: z.iso.datetime(), status: attendanceStatusSchema, evidenceId: employeeIdSchema,
});
export const attendanceRecordSchema = z.strictObject({
  id: employeeIdSchema, businessDate: attendanceDateSchema, status: attendanceStatusSchema,
  checkInAt: z.iso.datetime(), checkOutAt: z.iso.datetime().nullable(),
  scheduledStartAt: z.iso.datetime(), scheduledEndAt: z.iso.datetime(), graceMinutes: z.int().nonnegative(),
  evidence: z.array(z.strictObject({ id: employeeIdSchema, event: attendanceEventSchema })),
});
export const attendanceHistoryQuerySchema = z.strictObject({
  page: z.string().regex(/^[1-9][0-9]{0,3}$/).transform(Number).pipe(z.int().max(1_000)).default(1),
});
export const attendanceHistorySchema = z.strictObject({
  items: z.array(attendanceRecordSchema), page: z.int().positive(), hasNext: z.boolean(),
});

const wallTime = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
export const scheduleSchema = z.strictObject({
  weekday: z.int().min(1).max(7), start: wallTime, end: wallTime, graceMinutes: z.int().min(0).max(180),
  effectiveFrom: attendanceDateSchema, effectiveTo: attendanceDateSchema.nullable(),
}).refine((item) => item.start < item.end && (!item.effectiveTo || item.effectiveTo >= item.effectiveFrom));
export const scheduleEndSchema = z.strictObject({ effectiveTo: attendanceDateSchema });
export const holidaySchema = z.strictObject({ date: attendanceDateSchema, label: z.string().trim().min(1).max(120) });

export const attendanceErrors = {
  invalid: 'Invalid attendance request.',
  image: 'Invalid JPEG evidence.',
  imageSize: 'Attendance evidence is too large.',
  busy: 'Try again later.',
  challenge: 'QR challenge expired or invalid.',
  unavailable: 'Attendance is unavailable for this employee.',
  holiday: 'Attendance is closed for this business date.',
  schedule: 'No applicable work schedule.',
  lateWindow: 'Check-in window has closed.',
  missingCheckIn: 'Check-in is required before check-out.',
  duplicate: 'Attendance event already recorded.',
  replay: 'QR challenge already used for this employee.',
  idempotency: 'Attendance request key cannot be reused.',
  policy: 'Attendance policy conflicts with an existing record.',
  notFound: 'Attendance evidence or record not found.',
} as const;

export type AttendanceEvent = z.infer<typeof attendanceEventSchema>;
export type AttendanceReceipt = z.infer<typeof receiptSchema>;
export type AttendanceHistory = z.infer<typeof attendanceHistorySchema>;
export type QrChallenge = z.infer<typeof qrChallengeSchema>;
export type Schedule = z.infer<typeof scheduleSchema>;
export type HolidayPolicy = z.infer<typeof holidaySchema>;
