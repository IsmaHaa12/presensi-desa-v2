import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { requiresRestrictedDatabase } from '../database/database-url.js';

const csrfLifetimeMs = 10 * 60 * 1000;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const csrfPattern = /^[0-9]{13}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;

export function newToken() {
  return randomBytes(32).toString('base64url');
}

export function tokenDigest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function cookieValue(request: Request, name: string) {
  const prefix = `${name}=`;
  const parts = request.headers.cookie?.split(';').map((part) => part.trim()).filter((part) => part.startsWith(prefix));
  return parts?.length === 1 ? parts[0].slice(prefix.length) : undefined;
}

@Injectable()
export class AuthHttp {
  private readonly secure = requiresRestrictedDatabase();
  private readonly enabled = this.secure || process.env.AUTH_ALLOW_INSECURE_LOCAL_HTTP === 'true';
  private readonly origin: string;
  private readonly secret: Buffer;
  private readonly sessionCookie = this.secure ? '__Host-sipdes-session' : 'sipdes_local_session';
  private readonly csrfCookie = this.secure ? '__Host-sipdes-csrf' : 'sipdes_local_csrf';
  private readonly pendingCookie = this.secure ? '__Host-sipdes-mfa' : 'sipdes_local_mfa';

  constructor() {
    const local = process.env.AUTH_ALLOW_INSECURE_LOCAL_HTTP;
    if (!['development', 'test', 'staging', 'production'].includes(process.env.NODE_ENV ?? 'development')
        || (local !== undefined && local !== 'true' && local !== 'false') || (this.secure && local === 'true')) {
      throw new Error('Invalid authentication deployment mode.');
    }
    this.origin = process.env.AUTH_ORIGIN ?? (this.secure ? '' : 'http://127.0.0.1:5173');
    const origin = URL.parse(this.origin);
    if (!origin) throw new Error('Invalid AUTH_ORIGIN.');
    const allowedProtocol = this.secure ? origin.protocol === 'https:'
      : origin.protocol === 'http:' && origin.hostname === '127.0.0.1';
    if (origin.origin !== this.origin || !allowedProtocol) throw new Error('Invalid AUTH_ORIGIN.');

    const configured = process.env.AUTH_CSRF_SECRET;
    if (this.secure && (!configured || !tokenPattern.test(configured))) {
      throw new Error('Restricted authentication requires a 32-byte base64url AUTH_CSRF_SECRET.');
    }
    this.secret = configured && tokenPattern.test(configured) ? Buffer.from(configured, 'base64url') : randomBytes(32);
  }

  sessionDigest(request: Request) {
    return this.digest(request, this.sessionCookie);
  }

  pendingDigest(request: Request) {
    return this.digest(request, this.pendingCookie);
  }

  private digest(request: Request, cookie: string) {
    const token = cookieValue(request, cookie);
    return this.enabled && token && tokenPattern.test(token) ? tokenDigest(token) : undefined;
  }

  setPending(response: Response, token: string, lifetimeMs: number) {
    response.cookie(this.pendingCookie, token, { ...this.options(), maxAge: lifetimeMs });
    response.clearCookie(this.csrfCookie, this.options());
  }

  setSession(response: Response, token: string, lifetimeMs: number) {
    response.cookie(this.sessionCookie, token, { ...this.options(), maxAge: lifetimeMs });
    response.clearCookie(this.pendingCookie, this.options());
    response.clearCookie(this.csrfCookie, this.options());
  }

  clearSession(response: Response) {
    response.clearCookie(this.sessionCookie, this.options());
    response.clearCookie(this.pendingCookie, this.options());
    response.clearCookie(this.csrfCookie, this.options());
  }

  issueCsrf(request: Request, response: Response) {
    this.requireEnabled();
    const origin = request.get('origin');
    if ((origin && origin !== this.origin) || request.get('sec-fetch-site') === 'cross-site') {
      throw new ForbiddenException('Invalid request origin.');
    }
    const payload = `${Date.now() + csrfLifetimeMs}.${newToken()}`;
    const csrfToken = `${payload}.${this.sign(payload, request)}`;
    response.cookie(this.csrfCookie, csrfToken, { ...this.options(), maxAge: csrfLifetimeMs });
    return { csrfToken };
  }

  validateCsrf(request: Request) {
    this.requireEnabled();
    const token = request.get('x-csrf-token');
    if (request.get('origin') !== this.origin || request.get('sec-fetch-site') === 'cross-site'
        || !token || !csrfPattern.test(token) || cookieValue(request, this.csrfCookie) !== token) {
      throw new ForbiddenException('Invalid CSRF token.');
    }
    const [expiresAt, nonce, signature] = token.split('.');
    const expected = this.sign(`${expiresAt}.${nonce}`, request);
    if (Number(expiresAt) <= Date.now() || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      throw new ForbiddenException('Invalid CSRF token.');
    }
  }

  rateKey(scope: 'account' | 'peer' | 'mfa', value: string) {
    return createHmac('sha256', this.secret).update(`login:${scope}:${value}`).digest('hex');
  }

  private sign(payload: string, request: Request) {
    const session = this.sessionDigest(request) ?? 'anonymous';
    const pending = this.pendingDigest(request) ?? 'none';
    return createHmac('sha256', this.secret).update(`csrf:${session}:${pending}:${payload}`).digest('base64url');
  }

  private requireEnabled() {
    if (!this.enabled) throw new ServiceUnavailableException('Authentication is unavailable.');
  }

  private options(): CookieOptions {
    return { httpOnly: true, secure: this.secure, sameSite: 'strict', path: '/' };
  }
}
