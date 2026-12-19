import { randomBytes } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';
import { hashPassword, passwordParameters, verifyPassword } from './password.js';

const password = randomBytes(24).toString('base64url');
const baseline = await hashPassword(password);
const dummy = await hashPassword(randomBytes(24).toString('base64url'));

async function measure(operation: () => Promise<unknown>) {
  const samples: number[] = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    await operation();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return { p50: Number(samples[14].toFixed(1)), p95: Number(samples[28].toFixed(1)) };
}

console.log(JSON.stringify({
  node: process.version,
  logicalCPUs: availableParallelism(),
  parameters: passwordParameters,
  samplesPerOperation: 30,
  hashMilliseconds: await measure(() => hashPassword(password)),
  verifyMilliseconds: await measure(() => verifyPassword(password, baseline, baseline)),
  wrongPasswordMilliseconds: await measure(() => verifyPassword(`${password}!`, baseline, dummy)),
  unknownAccountMilliseconds: await measure(() => verifyPassword(password, undefined, dummy)),
}));
