import {
  ForbiddenException, Inject, Injectable, SetMetadata, UnauthorizedException,
  type CanActivate, type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Role } from '@sipdes/contracts';
import type { Request } from 'express';
import { PrismaService } from '../database/prisma.service.js';
import { authAudit } from './auth-audit.js';
import { AuthHttp } from './auth-http.js';
import { AuthService, type AuthenticatedSession } from './auth.service.js';

const publicRoute = Symbol('publicRoute');
const permissionKey = Symbol('permission');
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

type Permission = 'session:own' | 'mfa:own' | 'dashboard:admin' | 'dashboard:supervisor' | 'dashboard:employee'
  | 'employees:manage' | 'attendance:operate' | 'attendance:own' | 'leave:own' | 'leave:decide' | 'reports:own' | 'reports:manage';
const permissions: Record<Role, readonly Permission[]> = {
  admin: ['session:own', 'mfa:own', 'dashboard:admin', 'employees:manage', 'attendance:operate', 'leave:decide', 'reports:manage'],
  supervisor: ['session:own', 'dashboard:supervisor'],
  employee: ['session:own', 'dashboard:employee', 'attendance:own', 'leave:own', 'reports:own'],
};

export const Public = () => SetMetadata(publicRoute, true);
export const RequirePermission = (permission: Permission) => SetMetadata(permissionKey, permission);

export type AuthenticatedRequest = Request & { authenticated?: AuthenticatedSession };

export function currentSession(request: AuthenticatedRequest) {
  if (!request.authenticated) throw new UnauthorizedException('Authentication required.');
  return request.authenticated;
}

@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthHttp) private readonly http: AuthHttp,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!safeMethods.has(request.method)) this.http.validateCsrf(request);
    if (this.reflector.get<boolean>(publicRoute, context.getHandler())) return true;

    const digest = this.http.sessionDigest(request);
    const session = digest && await this.auth.authenticate(digest);
    if (!session) throw new UnauthorizedException('Authentication required.');
    request.authenticated = session;
    return true;
  }
}

@Injectable()
export class AuthorizationGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(PrismaService) private readonly db: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const handler = context.getHandler();
    if (this.reflector.get<boolean>(publicRoute, handler)) return true;

    const session = currentSession(context.switchToHttp().getRequest<AuthenticatedRequest>());
    const permission = this.reflector.get<Permission>(permissionKey, handler);
    if (permission && permissions[session.role]?.includes(permission)) return true;

    await authAudit(this.db, {
      actorUserId: session.userId, action: 'auth.authorization_denied',
      targetType: 'permission', targetId: permission ?? 'unassigned',
    });
    throw new ForbiddenException('Access denied.');
  }
}
