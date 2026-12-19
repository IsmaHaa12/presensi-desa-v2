import { Algorithm, Version, hash, verify } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';

export const passwordParameters = {
  algorithm: Algorithm.Argon2id,
  version: Version.V0x13,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

const encodingPrefix = '$argon2id$v=19$m=19456,t=2,p=1$';

export function hashPassword(password: string) {
  return hash(password, passwordParameters);
}

export async function verifyPassword(password: string, stored: string | undefined, fallback: string) {
  if (stored?.startsWith(encodingPrefix)) {
    try {
      return await verify(stored, password);
    } catch {
      // Invalid stored encodings use the same expensive fallback as unknown usernames.
    }
  }
  await verify(fallback, password);
  return false;
}

@Injectable()
export class PasswordVerifier implements OnModuleInit {
  private fallbackHash!: string;
  private pending = 0;

  async onModuleInit() {
    this.fallbackHash = await hashPassword(randomBytes(32).toString('base64url'));
  }

  check(password: string, hash: string | undefined) {
    return this.withSlot(() => verifyPassword(password, hash, this.fallbackHash));
  }

  hash(password: string) {
    return this.withSlot(() => hashPassword(password));
  }

  private async withSlot<T>(work: () => Promise<T>) {
    if (this.pending >= 8) throw new HttpException('Try again later.', HttpStatus.TOO_MANY_REQUESTS);
    this.pending++;
    try {
      return await work();
    } finally {
      this.pending--;
    }
  }
}
