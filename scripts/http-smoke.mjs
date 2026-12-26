import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseDatabaseUrl, resolveDatabaseUrl } from '../apps/api/dist/database/database-url.js';
import {
  csrfResponseSchema, healthResponseSchema, readinessResponseSchema, sessionResponseSchema,
} from '../packages/contracts/dist/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const api = 'http://127.0.0.1:3000';
const preview = 'http://127.0.0.1:4173';
const dev = 'http://127.0.0.1:5173';
const verifyRestrictedLogin = process.argv.includes('--ci-runtime-login');
const origin = verifyRestrictedLogin ? 'https://sipdes.example.test' : 'http://127.0.0.1:5173';
const children = [];
const databaseUrl = resolveDatabaseUrl();
assert(databaseUrl, 'Start PostgreSQL and configure its connection before running smoke checks');
assert.equal(parseDatabaseUrl(databaseUrl).hostname, '127.0.0.1', 'Smoke checks require loopback PostgreSQL');

async function checkPort(address) {
  const server = createServer().listen(Number(new URL(address).port), '127.0.0.1');
  await once(server, 'listening');
  await new Promise((done) => server.close(done));
}

function start(name, cwd, file, args, env) {
  const child = spawn(process.execPath, [file, ...args], {
    cwd: resolve(root, cwd), env, windowsHide: true, stdio: 'inherit',
  });
  const state = { name, child, finished: false };
  const done = new Promise((done) => {
    const finish = () => { state.finished = true; done(); };
    child.once('exit', finish);
    child.once('error', finish);
  });
  children.push({ state, done });
  return state;
}

function fetchBounded(url, options) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(3_000) });
}

async function waitFor(url, state) {
  for (let attempt = 0; attempt < 60 && !state.finished; attempt++) {
    const response = await fetchBounded(url).catch(() => undefined);
    if (response) {
      await response.body?.cancel();
      if (response.ok && !state.finished) return;
    }
    await delay(250);
  }
  throw new Error(state.name + ' could not serve ' + url);
}

async function request(url, status, options) {
  const response = await fetchBounded(url, options);
  assert.equal(response.status, status, url);
  return response;
}

async function apiCheck(base, path, status, schema, expected) {
  const response = await request(base + '/api/' + path, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  const json = await response.json();
  assert.deepEqual(schema ? schema.parse(json) : json, expected);
  console.log('PASS', base + '/api/' + path);
}

async function verifyRuntimeLogin() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const runtime = parseDatabaseUrl(databaseUrl);
  assert.equal(runtime.username, 'sipdes_runtime');
  const owner = parseDatabaseUrl(process.env.MIGRATION_DATABASE_URL, 'MIGRATION_DATABASE_URL');
  assert.equal(owner.username, 'sipdes_migrator');
  assert.equal(runtime.host + runtime.pathname, owner.host + owner.pathname);
  const { PrismaClient } = await import('../apps/api/dist/generated/prisma/client.js');
  const { createPostgresAdapter } = await import('../apps/api/dist/database/prisma.service.js');
  const { hashPassword } = await import('../apps/api/dist/auth/password.js');
  const db = new PrismaClient({ adapter: createPostgresAdapter(owner.href) });
  const username = 'synthetic-ci-restore';
  const password = randomBytes(24).toString('base64url');
  try {
    await db.user.create({ data: { username, passwordHash: await hashPassword(password), role: 'employee',
      employee: { create: { name: 'Pegawai Pemulihan Contoh', position: 'Simulasi' } } } });
  } finally {
    await db.$disconnect();
  }
  const endpoint = api + '/api/auth/';
  function cookie(response, name) {
    const value = response.headers.getSetCookie().find((entry) => entry.startsWith(name + '='));
    assert(value, 'Missing ' + name + ' cookie');
    assert.match(value, /HttpOnly; Secure; SameSite=Strict/);
    return value.split(';', 1)[0];
  }
  async function post(action, body, session) {
    const csrf = await request(endpoint + 'csrf', 200, { headers: session ? { cookie: session } : {} });
    const proof = csrfResponseSchema.parse(await csrf.json());
    const cookies = [cookie(csrf, '__Host-sipdes-csrf'), session].filter(Boolean);
    return request(endpoint + action, action === 'login' ? 200 : 204, {
      method: 'POST', headers: {
        origin, cookie: cookies.join('; '), 'x-csrf-token': proof.csrfToken, 'content-type': 'application/json',
      }, body: JSON.stringify(body),
    });
  }
  const login = await post('login', { username, password });
  const session = cookie(login, '__Host-sipdes-session');
  assert.equal(sessionResponseSchema.parse(await login.json()).user.role, 'employee');
  const me = await request(endpoint + 'me', 200, { headers: { cookie: session } });
  assert.equal(sessionResponseSchema.parse(await me.json()).user.username, username);
  const csrf = await request(endpoint + 'csrf', 200, { headers: { cookie: session } });
  const proof = csrfResponseSchema.parse(await csrf.json());
  await request(api + '/api/leave/requests', 201, { method: 'POST', headers: {
    origin, cookie: session + '; ' + cookie(csrf, '__Host-sipdes-csrf'), 'x-csrf-token': proof.csrfToken,
    'content-type': 'application/json',
  }, body: JSON.stringify({ category: 'cuti', startDate: '2042-01-02', endDate: '2042-01-02', reason: 'Simulasi pemulihan' }) });
  await post('logout', {}, session);
  const replay = await request(endpoint + 'me', 401, { headers: { cookie: session } });
  await replay.body?.cancel();
  console.log('PASS runtime login, session read, logout and revoked-session replay');
}

try {
  await Promise.all([api, preview, dev].map(checkPort));
  const webEnv = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(?:.*DATABASE_URL|POSTGRES_.*|AUTH_.*)$/i.test(key)));
  const apiProcess = start('API', 'apps/api', 'dist/main.js', [], {
    ...webEnv, DATABASE_URL: databaseUrl, NODE_ENV: verifyRestrictedLogin ? 'production' : 'test',
    AUTH_ALLOW_INSECURE_LOCAL_HTTP: verifyRestrictedLogin ? 'false' : 'true', AUTH_ORIGIN: origin,
    AUTH_CSRF_SECRET: randomBytes(32).toString('base64url'), AUTH_MFA_KEY: randomBytes(32).toString('base64url'),
  });
  const vite = 'node_modules/vite/bin/vite.js';
  const previewProcess = start('Vite preview', 'apps/web', vite, ['preview'], webEnv);
  const devProcess = start('Vite dev', 'apps/web', vite, [], webEnv);
  await Promise.all([waitFor(api + '/api/health', apiProcess), waitFor(preview, previewProcess), waitFor(dev, devProcess)]);

  const health = { status: 'ok', service: 'sipdes-api' };
  const ready = { status: 'ready' };
  await apiCheck(api, 'health', 200, healthResponseSchema, health);
  await apiCheck(api, 'health/ready', 200, readinessResponseSchema, ready);
  await apiCheck(api, 'unknown', 404, undefined, { statusCode: 404, message: 'Not found.' });
  const html = await (await request(preview, 200)).text();
  const asset = html.match(/src="(\/assets\/[^"]+-[^"]+\.js)"/)?.[1];
  assert(asset, 'Expected a hashed preview bundle');
  assert.match(html, /id="root"/);
  console.log('PASS Vite preview HTML');
  const bundle = await request(preview + asset, 200);
  assert.match(bundle.headers.get('content-type') ?? '', /javascript/);
  await bundle.body?.cancel();
  console.log('PASS Vite preview JavaScript');
  await apiCheck(preview, 'health', 200, healthResponseSchema, health);
  await apiCheck(preview, 'health/ready', 200, readinessResponseSchema, ready);
  assert.match(await (await request(dev, 200)).text(), /src="\/src\/main\.tsx"/);
  console.log('PASS Vite dev HTML');
  const transformed = await request(dev + '/src/main.tsx', 200);
  assert.match(transformed.headers.get('content-type') ?? '', /javascript/);
  await transformed.body?.cancel();
  console.log('PASS Vite dev transformed entry');
  await apiCheck(dev, 'health', 200, healthResponseSchema, health);
  console.log('10 HTTP smoke checks passed.');
  if (process.argv.includes('--ci-runtime-login')) await verifyRuntimeLogin();
} finally {
  for (const { state } of children) {
    if (!state.finished) state.child.kill();
  }
  await Promise.all(children.map(({ done }) => done));
}
