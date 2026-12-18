import 'reflect-metadata';
import { Module, type LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AuthModule } from './auth/auth.module.js';
import { HealthModule } from './health/health.module.js';

@Module({ imports: [AuthModule, HealthModule] })
class AppModule {}

export async function createApp(logger: false | LogLevel[] = ['log', 'warn']) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    abortOnError: false, bodyParser: false, logger,
  });
  app.setGlobalPrefix('api');
  app.disable('x-powered-by');
  app.use('/api', (_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.useBodyParser('json', { limit: '8kb' });
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : 400;
    response.status(status === 413 || status === 415 ? status : 400).json({ message: 'Invalid request body.' });
  });
  return app;
}
