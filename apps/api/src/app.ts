import 'reflect-metadata';
import { Module, type LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AuthModule } from './auth/auth.module.js';
import { AttendanceModule } from './attendance/attendance.module.js';
import { requireDatabaseConfiguration } from './database/database-url.js';
import { EmployeeModule } from './employees/employee.module.js';
import { HealthModule } from './health/health.module.js';
import { LeaveModule } from './leave/leave.module.js';
import { ReportingModule } from './reporting/reporting.module.js';
import { SafeHttpErrors, securityHeaders } from './security.js';

@Module({ imports: [AuthModule, HealthModule, EmployeeModule, AttendanceModule, LeaveModule, ReportingModule] })
class AppModule {}

export async function createApp(logger: false | LogLevel[] = ['log', 'warn']) {
  requireDatabaseConfiguration();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    abortOnError: false, bodyParser: false, logger,
  });
  app.setGlobalPrefix('api');
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.useGlobalFilters(new SafeHttpErrors());
  app.useBodyParser('json', { limit: '8kb' });
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : 400;
    response.status(status === 413 || status === 415 ? status : 400).json({ message: 'Invalid request body.' });
  });
  return app;
}
