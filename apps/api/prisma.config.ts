import { defineConfig } from 'prisma/config';
import { resolveDatabaseUrl } from './src/database/database-url.js';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATION_DATABASE_URL ?? resolveDatabaseUrl() },
});
