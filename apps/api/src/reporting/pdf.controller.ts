import {
  BadRequestException, Body, Controller, Get, Inject, NotFoundException, Post, Req, Res,
} from '@nestjs/common';
import { pdfReportId, pdfReportRequest, reportErrors } from '@sipdes/contracts';
import type { Response } from 'express';
import { currentSession, RequirePermission, type AuthenticatedRequest } from '../auth/auth.guards.js';
import { AuthHttp } from '../auth/auth-http.js';
import { PdfExports } from './pdf-exports.js';

@Controller('reports/attendance/pdf')
export class PdfController {
  constructor(@Inject(PdfExports) private readonly reports: PdfExports, @Inject(AuthHttp) private readonly http: AuthHttp) {}

  @Post()
  @RequirePermission('reports:manage')
  async create(@Body() body: unknown, @Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    const parsed = pdfReportRequest.safeParse(body);
    if (!parsed.success) throw new BadRequestException(reportErrors.invalid);
    const disconnected = new AbortController();
    const close = () => disconnected.abort();
    response.once('close', close);
    try {
      return await this.reports.create(parsed.data, currentSession(request), this.http.sessionDigest(request), disconnected.signal);
    } finally {
      response.removeListener('close', close);
    }
  }

  @Get('preview')
  @RequirePermission('reports:manage')
  preview(@Req() request: AuthenticatedRequest, @Res() response: Response) {
    return this.send(request, response, 'inline');
  }

  @Get('download')
  @RequirePermission('reports:manage')
  download(@Req() request: AuthenticatedRequest, @Res() response: Response) {
    return this.send(request, response, 'attachment');
  }

  private async send(request: AuthenticatedRequest, response: Response, mode: 'inline' | 'attachment') {
    const id = pdfReportId.safeParse(request.get('x-sipdes-report'));
    if (!id.success) throw new NotFoundException();
    const entry = await this.reports.read(id.data, currentSession(request), this.http.sessionDigest(request), mode);
    response.set({
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/pdf',
      'Content-Length': String(entry.bytes.length),
      'Content-Disposition': mode + '; filename="' + entry.filename + '"',
    }).end(entry.bytes);
  }
}
