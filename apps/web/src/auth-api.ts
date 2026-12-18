import {
  csrfResponseSchema, dashboardResponseSchema, loginRequestSchema, sessionResponseSchema,
  type LoginRequest, type Role,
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

async function csrfToken() {
  return csrfResponseSchema.parse(await (await request('csrf')).json()).csrfToken;
}

export async function getSession() {
  return sessionResponseSchema.parse(await (await request('me')).json());
}

export async function login(input: LoginRequest) {
  const body = JSON.stringify(loginRequestSchema.parse(input));
  const response = await request('login', {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrfToken() },
  });
  return sessionResponseSchema.parse(await response.json());
}

export async function logout() {
  await request('logout', { method: 'POST', headers: { 'X-CSRF-Token': await csrfToken() } });
}

export async function checkDashboard(role: Role, signal: AbortSignal) {
  const dashboard = dashboardResponseSchema.parse(await (await request(`dashboard/${role}`, { signal })).json());
  if (dashboard.role !== role) throw new Error('Unexpected dashboard role');
}
