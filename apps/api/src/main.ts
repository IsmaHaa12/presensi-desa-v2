import { createApp } from './app.js';

async function bootstrap() {
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(3000, '127.0.0.1');
}

bootstrap().catch(() => {
  console.error('SIPDES API could not start. Check authentication configuration, the database, and port 3000.');
  process.exitCode = 1;
});
