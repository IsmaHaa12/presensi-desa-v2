import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { DatabaseStartupError, parseDatabaseUrl, requireDatabaseConfiguration } from './database-url.js';

function postgresAdapter(connectionString: string, schema: string) {
  try {
    return new PrismaPg({ connectionString, connectionTimeoutMillis: 2_000, query_timeout: 2_000 }, { schema });
  } catch {
    throw new DatabaseStartupError('adapter');
  }
}

export function createPostgresAdapter(connectionString: string) {
  const url = parseDatabaseUrl(connectionString);
  return postgresAdapter(connectionString, url.searchParams.get('schema') ?? 'public');
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  private readonly schema: string;

  constructor() {
    const { connectionString, url } = requireDatabaseConfiguration();
    const schema = url.searchParams.get('schema') ?? 'public';
    super({ adapter: postgresAdapter(connectionString, schema) });
    this.schema = schema;
  }

  table(name: string): Prisma.Sql {
    const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;
    return Prisma.raw(`${quote(this.schema)}.${quote(name)}`);
  }

  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }

  async assertRestrictedRuntime(): Promise<void> {
    const [result] = await this.$queryRaw<{ allowed: boolean }[]>`
      SELECT session_user = current_user AND r.rolcanlogin
        AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = r.oid)
        AND NOT pg_catalog.has_database_privilege(current_database(), 'CREATE')
        AND NOT pg_catalog.has_schema_privilege(${this.schema}, 'CREATE')
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_shdepend d
          WHERE d.refclassid = 'pg_catalog.pg_authid'::regclass AND d.refobjid = r.oid
            AND d.deptype = 'o' AND (d.dbid = 0 OR d.dbid = (
              SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()
            ))
        ) AS allowed
      FROM pg_catalog.pg_roles r WHERE r.rolname = session_user
    `.catch(() => { throw new DatabaseStartupError('connection'); });
    if (!result?.allowed) throw new DatabaseStartupError('restricted');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
