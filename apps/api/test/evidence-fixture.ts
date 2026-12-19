import { mkdir, mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function createEvidenceFixture() {
  const base = fileURLToPath(new URL('../../../.local/', import.meta.url));
  await mkdir(base, { recursive: true });
  const path = await mkdtemp(join(base, 'evidence-test-'));
  return {
    path,
    async dispose() {
      for (const name of await readdir(path)) await unlink(join(path, name));
      await rmdir(path);
    },
  };
}
