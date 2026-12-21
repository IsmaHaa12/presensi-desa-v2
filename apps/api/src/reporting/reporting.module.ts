import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PdfController } from './pdf.controller.js';
import { PdfData } from './pdf-data.js';
import { PdfExports } from './pdf-exports.js';
import { ReportingController } from './reporting.controller.js';
import { ReportingService } from './reporting.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [ReportingController, PdfController],
  providers: [ReportingService, PdfData, PdfExports],
})
export class ReportingModule {}
