import { mkdir, readdir, rmdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { privateEvidence } from '../src/attendance/private-reader.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function createEvidenceFixture() {
  const base = fileURLToPath(new URL('../../../.local/', import.meta.url));
  await mkdir(base, { recursive: true });
  const path = join(base, 'evidence-test-' + randomUUID());
  await privateEvidence(path, ['init'], 128);
  return {
    path,
    async dispose() {
      for (const name of await readdir(path)) await unlink(join(path, name));
      await rmdir(path);
    },
  };
}
