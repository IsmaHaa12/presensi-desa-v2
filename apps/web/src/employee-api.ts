import {
  employeeCreateSchema, employeeErrors, employeePageSchema, employeeProvisionSchema, employeeSchema,
  employeeStatusChangeSchema, employeeUpdateSchema,
  type EmployeeCreate, type EmployeeListQuery, type EmployeeProvision, type EmployeeStatusChange, type EmployeeUpdate,
} from '@sipdes/contracts';
import { AuthRequestError, csrfToken } from './auth-api';

const messages: Record<(typeof employeeErrors)[keyof typeof employeeErrors], string> = {
  [employeeErrors.invalid]: 'Periksa isian data dan coba lagi.',
  [employeeErrors.notFound]: 'Data pegawai tidak ditemukan.',
  [employeeErrors.duplicateCode]: 'Nomor pegawai sudah digunakan.',
  [employeeErrors.changed]: 'Data pegawai telah berubah. Muat ulang data sebelum meneruskan.',
  [employeeErrors.status]: 'Status pegawai tidak dapat diubah.',
  [employeeErrors.account]: 'Akun masuk pegawai belum dapat dibuat. Muat ulang data pegawai.',
  [employeeErrors.duplicateUsername]: 'Nama pengguna sudah digunakan.',
};

class EmployeeRequestError extends AuthRequestError {
  constructor(status: number, readonly userMessage: string) {
    super(status);
  }
}

export function employeeErrorText(error: unknown) {
  if (error instanceof EmployeeRequestError) return error.userMessage;
  if (error instanceof AuthRequestError && error.status === 429) {
    return 'Terlalu banyak permintaan. Coba lagi sebentar.';
  }
  return 'Permintaan tidak dapat diselesaikan. Periksa isian dan coba lagi.';
}

async function request(path: string, options?: RequestInit) {
  const response = await fetch('/api/employees' + path, {
    ...options, credentials: 'same-origin', cache: 'no-store',
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const message = body && typeof body === 'object' && 'message' in body ? body.message : undefined;
    const translated = typeof message === 'string' && Object.hasOwn(messages, message)
      ? messages[message as keyof typeof messages] : undefined;
    throw new EmployeeRequestError(response.status, translated ?? (
      response.status === 403 ? 'Anda tidak memiliki akses ke data pegawai.'
        : response.status === 429 ? 'Terlalu banyak permintaan. Coba lagi sebentar.'
          : 'Layanan data pegawai tidak dapat menyelesaikan permintaan.'
    ));
  }
  return response.json() as Promise<unknown>;
}

export async function listEmployees(query: EmployeeListQuery, signal: AbortSignal) {
  const params = new URLSearchParams({
    q: query.q, status: query.status, page: String(query.page), pageSize: String(query.pageSize),
  });
  return employeePageSchema.parse(await request('?' + params.toString(), { signal }));
}

export async function readEmployee(id: string, signal: AbortSignal) {
  return employeeSchema.parse(await request('/' + encodeURIComponent(id), { signal }));
}

async function mutate(path: string, method: 'POST' | 'PATCH', input: unknown) {
  return employeeSchema.parse(await request(path, {
    method, body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrfToken() },
  }));
}

export function addEmployee(input: EmployeeCreate) {
  return mutate('', 'POST', employeeCreateSchema.parse(input));
}

export function updateEmployee(id: string, input: EmployeeUpdate) {
  return mutate('/' + encodeURIComponent(id), 'PATCH', employeeUpdateSchema.parse(input));
}

export function changeEmployeeStatus(id: string, input: EmployeeStatusChange) {
  return mutate('/' + encodeURIComponent(id) + '/status', 'PATCH', employeeStatusChangeSchema.parse(input));
}

export function provisionEmployee(id: string, input: EmployeeProvision) {
  return mutate('/' + encodeURIComponent(id) + '/account', 'POST', employeeProvisionSchema.parse(input));
}
