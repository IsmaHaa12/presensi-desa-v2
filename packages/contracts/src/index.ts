import { z } from 'zod';

export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
  service: z.literal('sipdes-api'),
});

export const readinessResponseSchema = z.strictObject({
  status: z.enum(['ready', 'unavailable']),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type ReadinessResponse = z.infer<typeof readinessResponseSchema>;

export const roleSchema = z.enum(['admin', 'supervisor', 'employee']);
export const loginRequestSchema = z.strictObject({
  username: z.string().max(128).trim().toLowerCase().min(1),
  password: z.string().min(1).max(256),
});
export const csrfResponseSchema = z.strictObject({ csrfToken: z.string().min(1) });
export const sessionResponseSchema = z.strictObject({
  user: z.strictObject({
    id: z.string().regex(/^[1-9][0-9]*$/),
    username: z.string(),
    role: roleSchema,
  }),
  expiresAt: z.iso.datetime(),
});
export const dashboardResponseSchema = z.strictObject({ role: roleSchema });
export const mfaPendingSchema = z.strictObject({ stage: z.enum(['mfa', 'enrollment']) });
export const loginResponseSchema = z.union([sessionResponseSchema, mfaPendingSchema]);
export const mfaEnrollmentRequestSchema = z.strictObject({ grant: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export const mfaEnrollmentResponseSchema = z.strictObject({ secret: z.string().regex(/^[A-Z2-7]+$/) });
export const mfaProofSchema = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('totp'), code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ method: z.literal('recovery'), code: z.string().regex(/^[A-Za-z0-9_-]{22}$/) }),
]);
export const mfaResponseSchema = z.strictObject({
  session: sessionResponseSchema,
  recoveryCodes: z.array(z.string().regex(/^[A-Za-z0-9_-]{22}$/)).length(8).optional(),
});
export const mfaRevocationSchema = z.strictObject({ password: z.string().min(1).max(256), proof: mfaProofSchema });

export type Role = z.infer<typeof roleSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
export type MfaProof = z.infer<typeof mfaProofSchema>;
export type MfaStage = z.infer<typeof mfaPendingSchema>['stage'];

export * from './employees.js';
export * from './attendance.js';
export * from './leave.js';
export * from './reporting.js';
