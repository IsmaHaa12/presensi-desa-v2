import { isDeepStrictEqual } from 'node:util';
import { parseDatabaseUrl } from '../apps/api/dist/database/database-url.js';

class SmokeFailure extends Error {}

// Callers supply fixed diagnostics only. Never attach request data or error causes.
export function check(condition, message) {
  if (!condition) throw new SmokeFailure(message);
}

export function reportFailure(error) {
  console.error(error instanceof SmokeFailure ? error.message : 'Smoke check failed while preparing services or processing a response.');
  process.exitCode = 1;
}

export function checkTargets(databaseUrl, migrationUrl, restricted) {
  check(Boolean(databaseUrl), 'Configure the smoke database connection.');
  const runtime = parseDatabaseUrl(databaseUrl);
  check(runtime.hostname === '127.0.0.1', 'Smoke checks require loopback PostgreSQL.');
  if (!restricted) return;
  check(process.env.GITHUB_ACTIONS === 'true', 'Restricted login smoke checks require CI.');
  check(runtime.username === 'sipdes_runtime', 'Unexpected runtime database login.');
  const owner = parseDatabaseUrl(migrationUrl, 'MIGRATION_DATABASE_URL');
  check(owner.username === 'sipdes_migrator', 'Unexpected migration database login.');
  check(runtime.host === owner.host && runtime.pathname === owner.pathname, 'Database targets must match.');
  return owner;
}

export function cookie(response, name) {
  const value = response.headers.getSetCookie().find((entry) => entry.startsWith(name + '='));
  check(Boolean(value), 'Required authentication cookie is missing.');
  const [pair, ...attributes] = value.split(';').map((part) => part.trim());
  check(['HttpOnly', 'Secure', 'SameSite=Strict'].every((attr) => attributes.includes(attr)),
    'Authentication cookie security attributes are invalid.');
  return pair;
}

export function checkBody(actual, expected) {
  check(isDeepStrictEqual(actual, expected), 'Unexpected API response body.');
}
