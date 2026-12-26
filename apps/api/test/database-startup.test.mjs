import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseDatabaseUrl } from '../dist/database/database-url.js';

const apiDirectory = fileURLToPath(new URL('..', import.meta.url));
const username = 'synthetic-dsn-user-' + randomBytes(12).toString('hex');
const password = 'synthetic-dsn-password-' + randomBytes(12).toString('hex');
const parsedFailure = 'Provide a valid PostgreSQL connection URL';
const probeSource = `
  import { Socket } from 'node:net';
  let attempts = 0;
  Socket.prototype.connect = function () {
    attempts++;
    queueMicrotask(() => this.destroy(new Error(process.env.SIPDES_TEST_CONNECTION_FAILURE)));
    return this;
  };
  process.on('exit', () => console.log('Database socket attempts: ' + attempts));
`;
const connectionProbe = 'data:text/javascript,' + encodeURIComponent(probeSource);

function startup({ entry = 'dist/main.js', args = [], env = {}, probe = true } = {}) {
  const childEnv = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !/^(?:.*DATABASE_URL|POSTGRES_.*|PG.*|AUTH_.*|DEBUG|NODE_OPTIONS)$/i.test(name)));
  const child = spawnSync(process.execPath, [
    ...(probe ? ['--import', connectionProbe] : []), entry, ...args,
  ], {
    cwd: apiDirectory, encoding: 'utf8', timeout: 10_000, windowsHide: true,
    env: {
      ...childEnv, NODE_ENV: 'production', AUTH_ORIGIN: 'https://sipdes.example.test',
      AUTH_CSRF_SECRET: randomBytes(32).toString('base64url'), AUTH_MFA_KEY: randomBytes(32).toString('base64url'),
      SIPDES_TEST_CONNECTION_FAILURE: password, ...env,
    },
  });
  assert.ok(!child.error && child.status === 1, 'The startup probe must exit with status 1.');
  return (child.stdout ?? '') + (child.stderr ?? '');
}

function checkDiagnostic(output, diagnostic, { attempts = 0, markers = [username, password] } = {}) {
  assert.ok(!markers.some((value) => value && output.includes(value)), 'Startup exposed connection credentials.');
  assert.ok(!/\b(?:input|cause):/.test(output), 'Startup exposed a raw exception field.');
  assert.ok(output.includes(diagnostic), 'Startup did not report the expected safe diagnostic.');
  if (attempts !== null) {
    assert.ok(output.split(/\r?\n/).includes('Database socket attempts: ' + attempts),
      'Unexpected number of socket attempts.');
  }
  if (attempts === 0) {
    assert.ok(!output.includes('Starting Nest application'), 'Invalid database settings reached Nest initialization.');
  }
}

for (const [name, authority] of [
  ['malformed authority', `${username}:${password}@127.0.0.1:invalid/sipdes`],
  ['malformed percent-encoded credentials', `${username}:${password}%C0@127.0.0.1:5432/sipdes`],
  ['malformed query port', `${username}:${password}@127.0.0.1/sipdes?port=invalid`],
]) {
  test(`API startup rejects ${name} before connecting`, () => {
    checkDiagnostic(startup({ env: { DATABASE_URL: 'postgresql://' + authority } }), parsedFailure);
  });
}

test('API startup rejects an unsupported URL scheme before connecting', () => {
  checkDiagnostic(startup({ env: {
    NODE_ENV: 'staging', DATABASE_URL: `mysql://${username}:${password}@127.0.0.1/sipdes`,
  } }), 'Use a postgresql:// or postgres:// connection URL.');
});

test('API startup requires a runtime URL even when migration credentials or a local password are set', () => {
  checkDiagnostic(startup({ env: {
    MIGRATION_DATABASE_URL: `postgresql://${username}:${password}@127.0.0.1/sipdes`,
    POSTGRES_PASSWORD: password,
  } }), 'Set DATABASE_URL to a PostgreSQL connection URL');
});

test('API startup redacts a connection failure after accepting a valid URL', () => {
  checkDiagnostic(startup({ env: {
    DATABASE_URL: `postgres://${username}:${password}@127.0.0.1:5432/sipdes?schema=synthetic_review`,
  } }), 'Unable to verify the database login.', { attempts: 1 });
});

test('synthetic bootstrap rejects a malformed URL without prompting or connecting', () => {
  checkDiagnostic(startup({
    entry: 'dist/auth/bootstrap.js', args: ['--confirm-local-synthetic', 'admin', 'synthetic-review'],
    env: { NODE_ENV: 'development', DATABASE_URL: `postgresql://${username}:${password}@127.0.0.1:invalid/sipdes` },
  }), parsedFailure);
});

test('migration CLI rejects a malformed migration URL without connecting', () => {
  checkDiagnostic(startup({
    entry: 'node_modules/prisma/build/index.js', args: ['migrate', 'status'],
    env: { MIGRATION_DATABASE_URL: `postgresql://${username}:${password}@127.0.0.1:invalid/sipdes` },
  }), 'MIGRATION_DATABASE_URL: ' + parsedFailure);
});

test('API startup rejects a privileged PostgreSQL login', { skip: process.env.GITHUB_ACTIONS !== 'true' }, () => {
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  assert.ok(connectionString, 'The disposable CI migration login is required.');
  const login = parseDatabaseUrl(connectionString, 'MIGRATION_DATABASE_URL');
  assert.ok(login.hostname === '127.0.0.1' && login.port === '55432' && login.username === 'sipdes_migrator',
    'The preflight test requires the disposable CI migration login.');
  const output = startup({ env: { DATABASE_URL: connectionString }, probe: false });
  checkDiagnostic(output, 'The API requires a restricted database login.', {
    attempts: null, markers: [connectionString, login.password],
  });
});
