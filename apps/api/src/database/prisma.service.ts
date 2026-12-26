import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { resolveDatabaseUrl } from './database-url.js';

export function createPostgresAdapter(connectionString: string) {
  const schema = new URL(connectionString).searchParams.get('schema') ?? 'public';
  return new PrismaPg({ connectionString, connectionTimeoutMillis: 2_000, query_timeout: 2_000 }, { schema });
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  private readonly schema: string;

  constructor() {
    const databaseUrl = resolveDatabaseUrl();
    if (!databaseUrl) throw new Error('DATABASE_URL is required to start the API.');
    super({ adapter: createPostgresAdapter(databaseUrl) });
    this.schema = new URL(databaseUrl).searchParams.get('schema') ?? 'public';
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
    `;
    if (!result?.allowed) throw new Error('The API requires a restricted database login.');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
