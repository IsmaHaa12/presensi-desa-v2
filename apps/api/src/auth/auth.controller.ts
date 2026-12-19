import {
  BadRequestException, Body, Controller, Get, HttpCode, HttpException, HttpStatus,
  Inject, Post, Req, Res,
} from '@nestjs/common';
import { loginRequestSchema, mfaEnrollmentRequestSchema, mfaProofSchema, mfaRevocationSchema } from '@sipdes/contracts';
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
    if ('stage' in login) {
      this.http.setPending(response, login.token, login.lifetimeMs);
      response.status(HttpStatus.ACCEPTED);
      return { stage: login.stage };
    }
    this.http.setSession(response, login.token, login.lifetimeMs);
    return sessionResponse(login.authenticated);
  }

  @Public()
  @Post('mfa/enroll')
  @HttpCode(200)
  enroll(@Body() body: unknown, @Req() request: Request) {
    const input = mfaEnrollmentRequestSchema.safeParse(body);
    if (!input.success) throw new BadRequestException('Invalid verification request.');
    return this.auth.startEnrollment(this.http.pendingDigest(request), input.data.grant);
  }

  @Public()
  @Post('mfa/verify')
  @HttpCode(200)
  async verify(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const proof = mfaProofSchema.safeParse(body);
    if (!proof.success) throw new BadRequestException('Invalid verification request.');
    const completed = await this.auth.completeMfa(this.http.pendingDigest(request), proof.data);
    this.http.setSession(response, completed.token, completed.lifetimeMs);
    return { session: sessionResponse(completed.authenticated), recoveryCodes: completed.recoveryCodes };
  }

  @RequirePermission('mfa:own')
  @Post('mfa/revoke')
  @HttpCode(204)
  async revoke(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const input = mfaRevocationSchema.safeParse(body);
    if (!input.success) throw new BadRequestException('Invalid verification request.');
    await this.auth.revokeMfa(currentSession(request), input.data.password, input.data.proof);
    this.http.clearSession(response);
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
