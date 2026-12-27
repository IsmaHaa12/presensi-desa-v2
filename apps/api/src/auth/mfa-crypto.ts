import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { generateSecret, verifySync } from 'otplib';
import { requiresRestrictedDatabase } from '../database/database-url.js';

const period = 30;

export function newMfaSecret() {
  return generateSecret({ length: 20 });
}

export function matchingStep(secret: string, code: string, now: Date) {
  const current = Math.floor(now.getTime() / 1000 / period);
  for (const step of [current, current - 1, current + 1]) {
    if (verifySync({ secret, token: code, epoch: step * period, period }).valid) return BigInt(step);
  }
  return undefined;
}

@Injectable()
export class MfaVault {
  private readonly key: Buffer | undefined;

  constructor() {
    const value = process.env.AUTH_MFA_KEY;
    if (value && !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('Invalid AUTH_MFA_KEY.');
    if (requiresRestrictedDatabase() && !value) throw new Error('Restricted authentication requires AUTH_MFA_KEY.');
    this.key = value ? Buffer.from(value, 'base64url') : undefined;
    const csrfSecret = process.env.AUTH_CSRF_SECRET;
    if (this.key && csrfSecret && this.key.equals(Buffer.from(csrfSecret, 'base64url'))) {
      throw new Error('AUTH_MFA_KEY must be independent of AUTH_CSRF_SECRET.');
    }
  }

  requireKey() {
    if (!this.key) throw new ServiceUnavailableException('Authentication is unavailable.');
    return this.key;
  }

  encrypt(userId: bigint, secret: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.requireKey(), nonce);
    cipher.setAAD(Buffer.from(`sipdes-admin-totp:v1:${userId}`));
    const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return `v1.${nonce.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${ciphertext.toString('base64url')}`;
  }

  decrypt(userId: bigint, stored: string) {
    const [version, nonce, tag, ciphertext] = stored.split('.');
    if (version !== 'v1' || !nonce || !tag || !ciphertext) throw new Error('Invalid MFA secret encoding.');
    const cipher = createDecipheriv('aes-256-gcm', this.requireKey(), Buffer.from(nonce, 'base64url'));
    cipher.setAAD(Buffer.from(`sipdes-admin-totp:v1:${userId}`));
    cipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([cipher.update(Buffer.from(ciphertext, 'base64url')), cipher.final()]).toString('utf8');
  }
}
