import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export function requiresRestrictedDatabase() {
  return process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'staging';
}

export function resolveDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (requiresRestrictedDatabase()) return undefined;

  const envPath = new URL('../../../../.env', import.meta.url);
  const local = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  if (local.DATABASE_URL) return local.DATABASE_URL;

  const password = process.env.POSTGRES_PASSWORD || local.POSTGRES_PASSWORD;
  if (password) {
    return `postgresql://sipdes:${encodeURIComponent(password)}@127.0.0.1:55432/sipdes?schema=public`;
  }
}
