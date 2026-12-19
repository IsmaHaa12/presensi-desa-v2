import { z } from 'zod';

export const employeeIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/)
  .refine((id) => id.length < 19 || id <= '9223372036854775807');
export const employeeStatusSchema = z.enum(['active', 'inactive']);
export const employeeCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{2,39}$/);
const employeeText = z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f]+$/);
const employeeVersion = z.int().min(1).max(2_147_483_647);

export const employeeCreateSchema = z.strictObject({
  employeeCode: employeeCodeSchema, name: employeeText, position: employeeText,
});
export const employeeUpdateSchema = employeeCreateSchema.partial().extend({ version: employeeVersion })
  .refine(({ employeeCode, name, position }) => employeeCode !== undefined || name !== undefined || position !== undefined);
export const employeeStatusChangeSchema = z.strictObject({ version: employeeVersion, status: employeeStatusSchema });
export const employeeProvisionSchema = z.strictObject({
  version: employeeVersion,
  username: z.string().trim().toLowerCase().regex(/^synthetic-[a-z0-9][a-z0-9._-]{0,47}$/),
  password: z.string().min(16).max(128),
});

const positiveQuery = z.string().regex(/^[1-9][0-9]{0,3}$/).transform(Number);
export const employeeListQuerySchema = z.strictObject({
  q: z.string().trim().max(80).regex(/^[^\u0000-\u001f\u007f]*$/).default(''),
  status: z.enum(['all', 'active', 'inactive']).default('all'),
  page: positiveQuery.pipe(z.int().max(1_000)).default(1),
  pageSize: positiveQuery.pipe(z.int().max(50)).default(10),
});
export const employeeSchema = employeeCreateSchema.extend({
  id: employeeIdSchema, status: employeeStatusSchema, version: employeeVersion,
  accountProvisioned: z.boolean(), updatedAt: z.iso.datetime(),
});
export const employeePageSchema = z.strictObject({
  items: z.array(employeeSchema), page: z.int().positive(), pageSize: z.int().positive(), total: z.int().nonnegative(),
});

export const employeeErrors = {
  invalid: 'Invalid employee request.',
  notFound: 'Employee not found.',
  duplicateCode: 'Employee identifier already exists.',
  changed: 'Employee record changed. Reload and try again.',
  status: 'Employee status transition is unavailable.',
  account: 'Employee account cannot be provisioned.',
  duplicateUsername: 'Account username already exists.',
} as const;

export type Employee = z.infer<typeof employeeSchema>;
export type EmployeeCreate = z.infer<typeof employeeCreateSchema>;
export type EmployeeUpdate = z.infer<typeof employeeUpdateSchema>;
export type EmployeePage = z.infer<typeof employeePageSchema>;
export type EmployeeListQuery = z.infer<typeof employeeListQuerySchema>;
export type EmployeeStatusChange = z.infer<typeof employeeStatusChangeSchema>;
export type EmployeeProvision = z.infer<typeof employeeProvisionSchema>;
