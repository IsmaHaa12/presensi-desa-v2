import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AttendanceClock } from './attendance-clock.js';
import { AttendancePolicy } from './attendance-policy.js';
import { AttendanceController } from './attendance.controller.js';
import { AttendanceService } from './attendance.service.js';
import { EvidenceStorage } from './evidence.js';

@Module({
  imports: [DatabaseModule],
  controllers: [AttendanceController],
  providers: [AttendanceClock, AttendancePolicy, AttendanceService, EvidenceStorage],
})
export class AttendanceModule {}
