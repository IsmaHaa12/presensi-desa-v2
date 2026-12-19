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

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
