import { Controller, Get, Header, HttpException, HttpStatus, Inject } from '@nestjs/common';
import type { HealthResponse, ReadinessResponse } from '@sipdes/contracts';
import { Public } from '../auth/auth.guards.js';
import { PrismaService } from '../database/prisma.service.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(PrismaService) private readonly database: PrismaService) {}

  @Get()
  @Public()
  @Header('Cache-Control', 'no-store')
  health(): HealthResponse {
    return { status: 'ok', service: 'sipdes-api' };
  }

  @Get('ready')
  @Public()
  @Header('Cache-Control', 'no-store')
  async readiness(): Promise<ReadinessResponse> {
    try {
      await this.database.ping();
    } catch {
      const body: ReadinessResponse = { status: 'unavailable' };
      throw new HttpException(body, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return { status: 'ready' };
  }
}
