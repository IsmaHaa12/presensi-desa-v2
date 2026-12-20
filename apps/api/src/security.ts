import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { attendanceErrors, employeeErrors, leaveErrors, reportErrors } from '@sipdes/contracts';

const publicMessages = new Set([
  'Invalid credentials.', 'Invalid verification.', 'Authentication required.', 'Access denied.',
  'Invalid login request.', 'Invalid logout request.', 'Invalid verification request.',
  'Invalid CSRF token.', 'Invalid request origin.', 'Try again later.',
  ...Object.values(employeeErrors),
  ...Object.values(attendanceErrors), ...Object.values(leaveErrors), ...Object.values(reportErrors),
]);

export function securityHeaders(_request: Request, response: Response, next: NextFunction) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (process.env.NODE_ENV === 'production') {
    response.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
}

@Catch()
export class SafeHttpErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const status = error instanceof HttpException ? error.getStatus() : 500;
    if (status === 429 && !response.hasHeader('Retry-After')) response.setHeader('Retry-After', '60');
    if (error instanceof HttpException && status < 500) {
      const body = error.getResponse();
      const message = typeof body === 'string' ? body : 'message' in body ? body.message : undefined;
      response.status(status).json({
        statusCode: status,
        message: typeof message === 'string' && publicMessages.has(message) ? message
          : status === 404 ? 'Not found.' : 'Request rejected.',
      });
      return;
    }
    const body = status === 503 ? { status: 'unavailable' } : { statusCode: 500, message: 'Internal server error' };
    response.status(status === 503 ? 503 : 500).json(body);
  }
}
