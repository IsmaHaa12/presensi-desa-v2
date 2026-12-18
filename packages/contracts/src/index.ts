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

export type Role = z.infer<typeof roleSchema>;
export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type SessionResponse = z.infer<typeof sessionResponseSchema>;
