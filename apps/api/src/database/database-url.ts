import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

type DatabaseUrlSetting = 'DATABASE_URL' | 'MIGRATION_DATABASE_URL';

const databaseDiagnostics = {
  missing: 'Set DATABASE_URL to a PostgreSQL connection URL before starting the API.',
  malformed: 'Provide a valid PostgreSQL connection URL with correctly encoded credentials and a valid port.',
  unsupported: 'Use a postgresql:// or postgres:// connection URL.',
  local: 'Check that the project .env file is readable and correctly formatted.',
  adapter: 'Check the PostgreSQL connection settings and client configuration.',
  connection: 'Unable to verify the database login. Check PostgreSQL availability and the connection settings.',
  restricted: 'The API requires a restricted database login.',
} as const;

export class DatabaseStartupError extends Error {
  constructor(problem: keyof typeof databaseDiagnostics, setting?: DatabaseUrlSetting) {
    super(setting ? `${setting}: ${databaseDiagnostics[problem]}` : databaseDiagnostics[problem]);
  }
}

export function parseDatabaseUrl(connectionString: string, setting: DatabaseUrlSetting = 'DATABASE_URL'): URL {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new DatabaseStartupError('malformed', setting);
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    throw new DatabaseStartupError('unsupported', setting);
  }
  try {
    if (!/^postgres(?:ql)?:\/\//i.test(connectionString) || /[\u0000-\u001f\u007f]/.test(connectionString) || url.hash) {
      throw new Error();
    }
    // Node's URL constructor accepts invalid percent escapes in these fields.
    for (const field of [url.username, url.password, url.hostname, url.pathname, url.search]) {
      if (decodeURIComponent(field).includes('\0')) throw new Error();
    }
    const port = url.searchParams.getAll('port').at(-1) || url.port;
    if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535)) throw new Error();
  } catch {
    throw new DatabaseStartupError('malformed', setting);
  }
  return url;
}

export function requiresRestrictedDatabase() {
  return process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'staging';
}

export function resolveDatabaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (requiresRestrictedDatabase()) return undefined;

  const envPath = new URL('../../../../.env', import.meta.url);
  let local: ReturnType<typeof parseEnv>;
  try {
    local = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  } catch {
    throw new DatabaseStartupError('local');
  }
  if (local.DATABASE_URL) return local.DATABASE_URL;

  const password = process.env.POSTGRES_PASSWORD || local.POSTGRES_PASSWORD;
  if (password) {
    return `postgresql://sipdes:${encodeURIComponent(password)}@127.0.0.1:55432/sipdes?schema=public`;
  }
}

export function requireDatabaseConfiguration() {
  const connectionString = resolveDatabaseUrl();
  if (!connectionString) throw new DatabaseStartupError('missing');
  return { connectionString, url: parseDatabaseUrl(connectionString) };
}
