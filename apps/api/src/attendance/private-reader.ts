import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const helper = fileURLToPath(new URL('../../../../scripts/recovery-pilot/evidence_reader.py', import.meta.url));

// Resolve only in explicit absolute operator PATH entries, never via shell or current-directory search.
export async function privateEvidence(root: string, args: string[], maximum: number, input?: Buffer): Promise<Buffer> {
  const binary = process.platform === 'win32' ? 'python.exe' : 'python3';
  const interpreter = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
    .map(folder => join(folder, binary)).find(existsSync);
  if (!interpreter) throw new Error('Private filesystem reader unavailable.');
  try {
    const result = run(interpreter, ['-I', '-B', '-S', helper, root, ...args], {
      env: { SystemRoot: process.env.SystemRoot }, windowsHide: true, timeout: 8_000,
      encoding: 'buffer', maxBuffer: maximum,
    });
    // A rejected operation may close its pipe before accepting the payload.
    result.child.stdin?.on('error', () => {}).end(input);
    return (await result).stdout;
  } catch {
    throw new Error('Private filesystem verification failed.');
  }
}
