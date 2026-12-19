import { BadRequestException, Body, Controller, Get, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  employeeCreateSchema, employeeErrors, employeeIdSchema, employeeListQuerySchema,
  employeeProvisionSchema, employeeStatusChangeSchema, employeeUpdateSchema,
} from '@sipdes/contracts';
import { currentSession, RequirePermission, type AuthenticatedRequest } from '../auth/auth.guards.js';
import { EmployeeService } from './employee.service.js';

function parse<T>(schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } }, input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) throw new BadRequestException(employeeErrors.invalid);
  return result.data;
}

@Controller('employees')
export class EmployeeController {
  constructor(@Inject(EmployeeService) private readonly employees: EmployeeService) {}

  @RequirePermission('employees:manage')
  @Get()
  list(@Query() query: unknown) {
    return this.employees.list(parse(employeeListQuerySchema, query));
  }

  @RequirePermission('employees:manage')
  @Get(':id')
  detail(@Param('id') id: string) {
    return this.employees.detail(BigInt(parse(employeeIdSchema, id)));
  }

  @RequirePermission('employees:manage')
  @Post()
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.employees.create(currentSession(req), parse(employeeCreateSchema, body));
  }

  @RequirePermission('employees:manage')
  @Patch(':id')
  update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.employees.update(currentSession(req), BigInt(parse(employeeIdSchema, id)), parse(employeeUpdateSchema, body));
  }

  @RequirePermission('employees:manage')
  @Patch(':id/status')
  changeStatus(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.employees.changeStatus(currentSession(req), BigInt(parse(employeeIdSchema, id)),
      parse(employeeStatusChangeSchema, body));
  }

  @RequirePermission('employees:manage')
  @Post(':id/account')
  provision(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.employees.provision(currentSession(req), BigInt(parse(employeeIdSchema, id)),
      parse(employeeProvisionSchema, body));
  }
}
