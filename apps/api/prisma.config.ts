import { defineConfig } from 'prisma/config';
import { parseDatabaseUrl } from './src/database/database-url.js';

const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (migrationUrl !== undefined) parseDatabaseUrl(migrationUrl, 'MIGRATION_DATABASE_URL');

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: migrationUrl },
});
