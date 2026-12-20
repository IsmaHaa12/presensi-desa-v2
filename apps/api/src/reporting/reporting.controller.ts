import { BadRequestException, Controller, Get, Inject, Query, Req } from '@nestjs/common';
import { adminReportQuery, ownReportQuery, reportErrors } from '@sipdes/contracts';
import { currentSession, RequirePermission, type AuthenticatedRequest } from '../auth/auth.guards.js';
import { ReportingService } from './reporting.service.js';

@Controller('reports/attendance')
export class ReportingController {
  constructor(@Inject(ReportingService) private readonly reports: ReportingService) {}

  @Get('mine')
  @RequirePermission('reports:own')
  mine(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const parsed = ownReportQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(reportErrors.invalid);
    return this.reports.attendance(parsed.data, { userId: currentSession(request).userId });
  }

  @Get('employee')
  @RequirePermission('reports:manage')
  employee(@Query() query: unknown) {
    const parsed = adminReportQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(reportErrors.invalid);
    return this.reports.attendance(parsed.data, { employeeCode: parsed.data.employeeCode });
  }
}
