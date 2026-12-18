import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { resolveDatabaseUrl } from './database-url.js';

export function createPostgresAdapter(connectionString: string) {
  const schema = new URL(connectionString).searchParams.get('schema') ?? 'public';
  return new PrismaPg({ connectionString, connectionTimeoutMillis: 2_000, query_timeout: 2_000 }, { schema });
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    const databaseUrl = resolveDatabaseUrl();
    if (!databaseUrl) throw new Error('DATABASE_URL is required to start the API.');
    super({ adapter: createPostgresAdapter(databaseUrl) });
  }

  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
