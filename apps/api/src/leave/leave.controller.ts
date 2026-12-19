import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { employeeIdSchema, leaveAdminQuery, leaveCancel, leaveCreate, leaveDecision, leaveErrors, leaveOwnQuery } from '@sipdes/contracts';

import { currentSession, RequirePermission, type AuthenticatedRequest } from '../auth/auth.guards.js';
import { LeaveService } from './leave.service.js';

function parse<T>(schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } }, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BadRequestException(leaveErrors.invalid);
  return parsed.data;
}

@Controller('leave')
export class LeaveController {
  constructor(@Inject(LeaveService) private readonly leave: LeaveService) {}

  @RequirePermission('leave:own')
  @Post('requests')
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.leave.change(currentSession(req), null, { action: 'create', ...parse(leaveCreate, body) });
  }

  @RequirePermission('leave:own')
  @Get('requests')
  mine(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.leave.list(currentSession(req), parse(leaveOwnQuery, query));
  }

  @RequirePermission('leave:own')
  @Get('requests/:id')
  detail(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.leave.detail(currentSession(req), BigInt(parse(employeeIdSchema, id)));
  }

  @RequirePermission('leave:own')
  @Post('requests/:id/cancel')
  @HttpCode(200)
  cancel(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    parse(leaveCancel, body ?? {});
    return this.leave.change(currentSession(req), BigInt(parse(employeeIdSchema, id)), { action: 'cancel' });
  }

  @RequirePermission('leave:decide')
  @Get('admin')
  list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.leave.list(currentSession(req), parse(leaveAdminQuery, query));
  }

  @RequirePermission('leave:decide')
  @Get('admin/:id')
  adminDetail(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.leave.detail(currentSession(req), BigInt(parse(employeeIdSchema, id)));
  }

  @RequirePermission('leave:decide')
  @Post('admin/:id/decision')
  @HttpCode(200)
  decide(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.leave.change(currentSession(req), BigInt(parse(employeeIdSchema, id)), parse(leaveDecision, body));
  }
}
