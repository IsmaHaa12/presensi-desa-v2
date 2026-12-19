import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { LeaveController } from './leave.controller.js';
import { LeaveService } from './leave.service.js';

@Module({ imports: [DatabaseModule], controllers: [LeaveController], providers: [LeaveService] })
export class LeaveModule {}
