import 'reflect-metadata';
import { Module, type LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { HealthModule } from './health/health.module.js';

@Module({ imports: [HealthModule] })
class AppModule {}

export async function createApp(logger: false | LogLevel[] = ['log', 'warn']) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { abortOnError: false, logger });
  app.setGlobalPrefix('api');
  app.disable('x-powered-by');
  return app;
}
