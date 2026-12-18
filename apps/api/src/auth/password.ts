import { Algorithm, Version, hash, verify } from '@node-rs/argon2';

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
