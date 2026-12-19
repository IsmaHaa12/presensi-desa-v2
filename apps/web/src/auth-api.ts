import {
  csrfResponseSchema, dashboardResponseSchema, loginRequestSchema, loginResponseSchema,
  mfaEnrollmentRequestSchema, mfaEnrollmentResponseSchema, mfaProofSchema, mfaResponseSchema,
  mfaRevocationSchema, sessionResponseSchema, type LoginRequest, type MfaProof, type Role,
} from '@sipdes/contracts';

export class AuthRequestError extends Error {
  constructor(readonly status: number) {
    super('Authentication request failed');
  }
}

async function request(path: string, options?: RequestInit) {
  const response = await fetch(`/api/auth/${path}`, {
    ...options, credentials: 'same-origin', cache: 'no-store',
  });
  if (!response.ok) throw new AuthRequestError(response.status);
  return response;
}

export async function csrfToken() {
  return csrfResponseSchema.parse(await (await request('csrf')).json()).csrfToken;
}

export async function getSession() {
  return sessionResponseSchema.parse(await (await request('me')).json());
}

export async function login(input: LoginRequest) {
  return loginResponseSchema.parse(await (await post('login', loginRequestSchema.parse(input))).json());
}

async function post(path: string, body: unknown) {
  return request(path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrfToken() },
  });
}

export async function beginMfaEnrollment(grant: string) {
  return mfaEnrollmentResponseSchema.parse(await (await post('mfa/enroll', mfaEnrollmentRequestSchema.parse({ grant }))).json());
}

export async function verifyMfa(proof: MfaProof) {
  return mfaResponseSchema.parse(await (await post('mfa/verify', mfaProofSchema.parse(proof))).json());
}

export async function revokeMfa(password: string, proof: MfaProof) {
  await post('mfa/revoke', mfaRevocationSchema.parse({ password, proof }));
}

export async function logout() {
  await request('logout', { method: 'POST', headers: { 'X-CSRF-Token': await csrfToken() } });
}

export async function checkDashboard(role: Role, signal: AbortSignal) {
  const dashboard = dashboardResponseSchema.parse(await (await request(`dashboard/${role}`, { signal })).json());
  if (dashboard.role !== role) throw new Error('Unexpected dashboard role');
}
