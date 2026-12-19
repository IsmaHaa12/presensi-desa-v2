import { z } from 'zod';
import { employeeIdSchema } from './employees.js';

export const leaveCategories = ['izin', 'sakit', 'cuti', 'dinas_luar'] as const;
export const leaveStatuses = ['pending', 'approved', 'rejected', 'cancelled'] as const;
const category = z.enum(leaveCategories);
const status = z.enum(leaveStatuses);
const day = z.iso.date().refine((value) => !value.startsWith('0000'));
const note = z.string().trim().min(1).max(500).regex(/^[^\u0000-\u001f\u007f]+$/u);
export const leaveCreate = z.strictObject({ category, startDate: day, endDate: day, reason: note })
  .refine(({ startDate, endDate }) => startDate <= endDate && Date.parse(endDate) - Date.parse(startDate) < 366 * 86_400_000);
export const leaveDecision = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approve') }),
  z.strictObject({ action: z.literal('reject'), reason: note }),
  z.strictObject({ action: z.literal('revoke'), reason: note }),
]);
export const leaveOwnQuery = z.strictObject({
  page: z.string().regex(/^[1-9][0-9]{0,5}$/).transform(Number).default(1),
});
export const leaveAdminQuery = leaveOwnQuery.extend({
  q: z.string().trim().max(80).optional(), category: category.optional(), status: status.optional(),
});
export const leaveCancel = z.strictObject({});
export const leaveId = z.strictObject({ id: employeeIdSchema });
export const leaveSummary = z.strictObject({
  id: employeeIdSchema, name: z.string(), employeeCode: z.string(), category: z.string(),
  startDate: day, endDate: day, status,
});
export const leavePage = z.strictObject({ items: z.array(leaveSummary), hasNext: z.boolean() });
export const leaveDetail = leaveSummary.extend({
  reason: z.string(), decisionReason: z.string().nullable(), decidedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(), days: z.array(day), revokedWorkdays: z.array(day),
});
export const leaveErrors = {
  invalid: 'Periksa jenis, alasan, dan rentang tanggal pengajuan.',
  missing: 'Pengajuan tidak ditemukan.',
  forbidden: 'Tindakan ini tidak diizinkan.',
  changed: 'Status pengajuan telah berubah. Muat ulang daftar.',
  overlap: 'Periode ini bertumpang tindih dengan izin yang sudah disetujui.',
  attendance: 'Sudah ada presensi pada periode ini.',
  schedule: 'Tidak ada hari kerja terjadwal dalam periode ini.',
} as const;
export type LeaveSummary = z.infer<typeof leaveSummary>;
export type LeaveDetail = z.infer<typeof leaveDetail>;
export type LeaveCreate = z.infer<typeof leaveCreate>;
export type LeaveDecision = z.infer<typeof leaveDecision>;
export type LeaveQuery = z.infer<typeof leaveAdminQuery>;
