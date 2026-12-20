import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { DatabaseModule } from '../database/database.module.js';
import { AuthHttp } from './auth-http.js';
import { AuthController } from './auth.controller.js';
import { AuthenticationGuard, AuthorizationGuard } from './auth.guards.js';
import { AuthService } from './auth.service.js';
import { MfaVault } from './mfa-crypto.js';
import { PasswordVerifier } from './password.js';

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController],
  providers: [
    AuthHttp,
    AuthService,
    MfaVault,
    PasswordVerifier,
    { provide: APP_GUARD, useClass: AuthenticationGuard },
    { provide: APP_GUARD, useClass: AuthorizationGuard },
  ],
  exports: [PasswordVerifier, AuthHttp, AuthService],
})
export class AuthModule {}
