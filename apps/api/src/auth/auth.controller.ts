import {
  BadRequestException, Body, Controller, Get, HttpCode, HttpException, HttpStatus,
  Inject, Post, Req, Res,
} from '@nestjs/common';
import { loginRequestSchema } from '@sipdes/contracts';
import type { Request, Response } from 'express';
import { AuthHttp } from './auth-http.js';
import { Public, RequirePermission, currentSession, type AuthenticatedRequest } from './auth.guards.js';
import { AuthService, sessionResponse } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AuthHttp) private readonly http: AuthHttp,
  ) {}

  @Public()
  @Get('csrf')
  csrf(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    return this.http.issueCsrf(request, response);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const input = loginRequestSchema.safeParse(body);
    if (!input.success) throw new BadRequestException('Invalid login request.');
    const login = await this.auth.login(
      input.data, request.socket.remoteAddress ?? 'unknown', this.http.sessionDigest(request),
    );
    if (!login) {
      response.setHeader('Retry-After', '60');
      throw new HttpException('Try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.http.setSession(response, login.token, login.lifetimeMs);
    return sessionResponse(login.authenticated);
  }

  @RequirePermission('session:own')
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (body !== undefined
        && (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)) {
      throw new BadRequestException('Invalid logout request.');
    }
    await this.auth.logout(currentSession(request));
    this.http.clearSession(response);
  }

  @RequirePermission('session:own')
  @Get('me')
  me(@Req() request: AuthenticatedRequest) {
    return sessionResponse(currentSession(request));
  }

  @RequirePermission('dashboard:admin')
  @Get('dashboard/admin')
  administratorDashboard() {
    return { role: 'admin' } as const;
  }

  @RequirePermission('dashboard:supervisor')
  @Get('dashboard/supervisor')
  supervisorDashboard() {
    return { role: 'supervisor' } as const;
  }

  @RequirePermission('dashboard:employee')
  @Get('dashboard/employee')
  employeeDashboard() {
    return { role: 'employee' } as const;
  }
}
