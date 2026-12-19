import {
  BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, StreamableFile,
} from '@nestjs/common';
import {
  attendanceErrors, attendanceEventSchema, attendanceHistoryQuerySchema, attendanceKeySchema, employeeIdSchema,
  holidaySchema, qrIssueSchema, qrTokenSchema, scheduleEndSchema, scheduleSchema,
} from '@sipdes/contracts';
import { currentSession, RequirePermission, type AuthenticatedRequest } from '../auth/auth.guards.js';
import { AttendancePolicy } from './attendance-policy.js';
import { AttendanceService } from './attendance.service.js';
import { EvidenceStorage } from './evidence.js';

function parse<T>(schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } }, input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) throw new BadRequestException(attendanceErrors.invalid);
  return result.data;
}

@Controller('attendance')
export class AttendanceController {
  constructor(
    @Inject(AttendanceService) private readonly attendance: AttendanceService,
    @Inject(AttendancePolicy) private readonly policy: AttendancePolicy,
    @Inject(EvidenceStorage) private readonly evidence: EvidenceStorage,
  ) {}

  @RequirePermission('attendance:operate')
  @Post('challenges')
  issue(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.policy.issue(currentSession(request), parse(qrIssueSchema, body).purpose);
  }

  @RequirePermission('attendance:operate')
  @Patch('challenges/:id/revoke')
  @HttpCode(204)
  revoke(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return this.policy.revoke(currentSession(request), BigInt(parse(employeeIdSchema, id)));
  }

  @RequirePermission('attendance:operate')
  @Get('policy')
  policies() { return this.policy.list(); }

  @RequirePermission('attendance:operate')
  @Post('schedules')
  schedule(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.policy.schedule(currentSession(request), parse(scheduleSchema, body));
  }

  @RequirePermission('attendance:operate')
  @Patch('schedules/:id/end')
  @HttpCode(204)
  closeSchedule(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.policy.closeSchedule(currentSession(request), BigInt(parse(employeeIdSchema, id)),
      parse(scheduleEndSchema, body).effectiveTo);
  }

  @RequirePermission('attendance:operate')
  @Post('holidays')
  @HttpCode(204)
  holiday(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.policy.holiday(currentSession(request), parse(holidaySchema, body));
  }

  @RequirePermission('attendance:own')
  @Post('events/:event')
  @HttpCode(200)
  submit(@Req() request: AuthenticatedRequest, @Param('event') rawEvent: string) {
    const event = parse(attendanceEventSchema, rawEvent);
    const token = parse(qrTokenSchema, request.get('x-sipdes-qr'));
    const key = parse(attendanceKeySchema, request.get('idempotency-key'));
    return this.evidence.withUpload(request, (photo) => this.attendance.submit(currentSession(request), event, token, key, photo));
  }

  @RequirePermission('attendance:own')
  @Get('history')
  history(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.attendance.history(currentSession(request), parse(attendanceHistoryQuerySchema, query).page);
  }

  @RequirePermission('attendance:own')
  @Get('evidence/:id')
  async photo(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    const photo = await this.attendance.readEvidence(currentSession(request), BigInt(parse(employeeIdSchema, id)));
    return new StreamableFile(photo, { type: 'image/jpeg', disposition: 'inline', length: photo.length });
  }
}
