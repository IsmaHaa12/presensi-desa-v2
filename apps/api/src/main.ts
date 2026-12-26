import { createApp } from './app.js';
import { DatabaseStartupError, requiresRestrictedDatabase } from './database/database-url.js';
import { PrismaService } from './database/prisma.service.js';

async function bootstrap() {
  const app = await createApp();
  app.enableShutdownHooks();
  try {
    if (requiresRestrictedDatabase()) await app.get(PrismaService).assertRestrictedRuntime();
    await app.listen(3000, '127.0.0.1');
  } catch (error) {
    await app.close().catch(() => console.error('SIPDES could not finish cleanup after startup failed.'));
    throw error;
  }
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof DatabaseStartupError ? error.message
    : 'SIPDES API could not start. Check authentication configuration, the database, and port 3000.');
  process.exitCode = 1;
});
