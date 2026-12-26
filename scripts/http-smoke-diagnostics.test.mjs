import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const marker = 'synthetic-' + randomBytes(16).toString('hex');
const runtime = 'postgresql://sipdes_runtime:' + marker + '@127.0.0.1:55432/sipdes';
const migration = runtime.replace('sipdes_runtime', 'sipdes_migrator');

function probe(args, expected, message, overrides = {}) {
  const child = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 8000,
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: runtime, MIGRATION_DATABASE_URL: migration,
      GITHUB_ACTIONS: 'true', SYNTHETIC_MARKER: marker, ...overrides } });
  const output = (child.stdout ?? '') + (child.stderr ?? '');
  assert.ok(!output.includes(marker), 'Sensitive probe data appeared in process output.');
  assert.ok(!child.error && child.status === expected, 'Unexpected probe exit status.');
  assert.ok(output.includes(message), 'Expected diagnostic was missing.');
}

for (const [name, overrides, diagnostic] of [
  ['loopback', { DATABASE_URL: runtime.replace('127.0.0.1', marker) }, 'require loopback'],
  ['runtime login', { DATABASE_URL: runtime.replace('sipdes_runtime', marker) }, 'Unexpected runtime'],
  ['migration login', { MIGRATION_DATABASE_URL: migration.replace('sipdes_migrator', marker) }, 'Unexpected migration'],
  ['host', { MIGRATION_DATABASE_URL: migration.replace('127.0.0.1', marker) }, 'targets must match'],
  ['pathname', { MIGRATION_DATABASE_URL: migration + marker }, 'targets must match'],
]) {
  test('smoke command rejects unexpected ' + name + ' privately', () => {
    probe(['scripts/http-smoke.mjs', '--ci-runtime-login'], 1, diagnostic, overrides);
  });
}

function diagnostics(script, status, message) {
  const program = `
    import { checkTargets, cookie, checkBody, reportFailure } from './scripts/http-smoke-diagnostics.mjs';
    const marker = process.env.SYNTHETIC_MARKER;
    const name = '__Host-sipdes-session';
    function response(attributes) {
      return new Response(null, { headers: { 'set-cookie': name + '=' + marker + '; ' + attributes } });
    }
    try { ${script} } catch (error) { reportFailure(error); }
  `;
  probe(['--input-type=module', '--eval', program], status, message);
}

for (const missing of ['HttpOnly', 'Secure', 'SameSite=Strict']) {
  test('cookie rejects missing ' + missing + ' privately', () => {
    const attributes = ['HttpOnly', 'Secure', 'SameSite=Strict'].filter((attribute) => attribute !== missing);
    diagnostics(`cookie(response(${JSON.stringify(attributes.join('; '))}), name);`, 1, 'cookie security attributes');
  });
}

test('response mismatch excludes raw body from diagnostics', () => {
  diagnostics("checkBody({ csrfToken: marker }, { status: 'ok' });", 1, 'Unexpected API response body');
});

test('unexpected exceptions exclude messages, causes and input fields', () => {
  diagnostics("throw Object.assign(new Error(marker, { cause: Error(marker) }), { input: marker });",
    1, 'Smoke check failed');
});

test('matching database settings and secure cookies pass', () => {
  diagnostics(`
    checkTargets(process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL, true);
    checkBody(cookie(response('Path=/; HttpOnly; Secure; SameSite=Strict'), name), name + '=' + marker);
    console.log('PASS');
  `, 0, 'PASS');
});
