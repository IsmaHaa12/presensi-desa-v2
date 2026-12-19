import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { generateSync } from 'otplib';
import { preview, type PreviewServer } from 'vite';
import { hashPassword } from '../src/auth/password.js';
import { createPostgresAdapter } from '../src/database/prisma.service.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestDatabase } from './test-database.js';

const password = randomBytes(24).toString('base64url');
let isolated: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let frontend: PreviewServer | undefined;
let app: NestExpressApplication | undefined;
let db: PrismaClient | undefined;
let origin: string;
let admin: string;
const adminGrant = randomBytes(32).toString('base64url');
let employee: { id: bigint; username: string };

async function localPort() {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject).listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  if (!address || typeof address === 'string') throw new Error('Could not reserve a loopback test port.');
  return address.port;
}

test.beforeAll(async () => {
  isolated = await createTestDatabase();
  db = new PrismaClient({ adapter: createPostgresAdapter(isolated.url) });
  const digest = await hashPassword(password);
  admin = (await db.user.create({ data: {
    username: `synthetic-${randomUUID()}`, passwordHash: digest, role: 'admin',
  } })).username;
  employee = await db.user.create({ data: {
    username: `synthetic-${randomUUID()}`, passwordHash: digest, role: 'employee',
  }, select: { id: true, username: true } });

  const port = await localPort();
  origin = `http://127.0.0.1:${port}`;
  process.env.DATABASE_URL = isolated.url;
  process.env.NODE_ENV = 'test';
  process.env.AUTH_ALLOW_INSECURE_LOCAL_HTTP = 'true';
  process.env.AUTH_ORIGIN = origin;
  process.env.AUTH_MFA_KEY = randomBytes(32).toString('base64url');
  const bootstrap = fileURLToPath(new URL('../dist/auth/bootstrap.js', import.meta.url));
  const grant = spawnSync(process.execPath, [bootstrap, '--confirm-local-synthetic', 'mfa-grant', admin], {
    input: `${adminGrant}\n`, encoding: 'utf8', timeout: 8_000, windowsHide: true,
  });
  expect(grant.status).toBe(0);
  expect((grant.stdout + grant.stderr).includes(adminGrant)).toBe(false);
  const compiledApi = new URL('../dist/app.js', import.meta.url).href;
  const { createApp } = await import(compiledApi) as typeof import('../src/app.js');
  app = await createApp(false);
  await app.listen(0, '127.0.0.1');

  const root = fileURLToPath(new URL('../../web', import.meta.url));
  frontend = await preview({
    root,
    configFile: fileURLToPath(new URL('../../web/vite.config.ts', import.meta.url)),
    preview: { host: '127.0.0.1', port, strictPort: true, proxy: { '/api': await app.getUrl() } },
  });
});

test.afterAll(async () => {
  try {
    await frontend?.close();
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        await db?.$disconnect();
      } finally {
        await isolated?.dispose();
      }
    }
  }
});

async function signIn(page: Page, username: string, secret = password) {
  await page.getByLabel('Nama pengguna').fill(username);
  await page.getByLabel('Kata sandi').fill(secret);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
}

test('administrator logs in, reloads, and logs out through the same-origin browser app', async ({ page }) => {
  await page.goto(origin);
  await signIn(page, admin);
  await expect(page.getByRole('heading', { name: 'Aktifkan MFA' })).toBeVisible();
  expect((await page.request.get(`${origin}/api/auth/dashboard/admin`)).status()).toBe(401);
  await page.getByLabel('Kode aktivasi MFA').fill(adminGrant);
  await page.getByRole('button', { name: 'Siapkan MFA' }).click();
  const enrollmentKey = await page.locator('code.secret').textContent();
  expect(typeof enrollmentKey === 'string' && enrollmentKey.length > 0).toBe(true);
  await page.getByLabel('Kode autentikator').fill(generateSync({ secret: enrollmentKey! }));
  await page.getByRole('button', { name: 'Verifikasi', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Dasbor Administrator' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Kode pemulihan MFA' }).getByRole('listitem')).toHaveCount(8);
  await page.getByRole('button', { name: 'Tutup kode' }).click();
  await expect(page).toHaveURL(/\/dashboard\/admin$/);
  const cookies = await page.context().cookies();
  expect(cookies.some(({ name, httpOnly, sameSite }) => name === 'sipdes_local_session' && httpOnly && sameSite === 'Strict')).toBe(true);
  const storage = await page.evaluate(() => ({
    local: localStorage.length, session: sessionStorage.length, visibleCookies: document.cookie,
  }));
  expect(storage).toEqual({ local: 0, session: 0, visibleCookies: '' });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Dasbor Administrator' })).toBeVisible();
  await page.getByRole('button', { name: 'Keluar', exact: true }).click();
  await expect(page.getByLabel('Nama pengguna')).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Anda telah keluar.');
  await expect(page).toHaveURL(/\/masuk$/);
  expect((await page.request.get(`${origin}/api/auth/me`)).status()).toBe(401);
});

test('employee is redirected from the administrator route and cannot call its API', async ({ page }) => {
  await page.goto(`${origin}/dashboard/admin`);
  await expect(page.getByLabel('Nama pengguna')).toBeVisible();
  await signIn(page, employee.username);
  await expect(page.getByRole('heading', { name: 'Dasbor Pegawai' })).toBeVisible();
  await page.goto(`${origin}/dashboard/admin`);
  await expect(page).toHaveURL(/\/dashboard\/employee$/);
  expect((await page.request.get(`${origin}/api/auth/dashboard/admin`)).status()).toBe(403);
});

test('an expired session returns to an accessible login form on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto(origin);
  await signIn(page, employee.username);
  await expect(page.getByRole('heading', { name: 'Dasbor Pegawai' })).toBeVisible();
  await db!.authSession.updateMany({
    where: { userId: employee.id },
    data: { createdAt: new Date(Date.now() - 3_600_000), idleExpiresAt: new Date(Date.now() - 60_000) },
  });
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('Sesi berakhir. Silakan masuk kembali.');
  await expect(page.getByLabel('Kata sandi')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('a bootstrapped supervisor can log in and a duplicate bootstrap leaves the account intact', async ({ page }) => {
  const username = `synthetic-${randomUUID()}`;
  const secret = randomBytes(24).toString('base64url');
  const cli = [fileURLToPath(new URL('../dist/auth/bootstrap.js', import.meta.url)), '--confirm-local-synthetic'];
  const options = { encoding: 'utf8' as const, timeout: 8_000, windowsHide: true };
  const created = spawnSync(process.execPath, [...cli, 'supervisor', username], {
    ...options, input: `${secret}\n`,
  });
  expect(created.status).toBe(0);
  expect((created.stdout + created.stderr).includes(secret)).toBe(false);
  const duplicate = spawnSync(process.execPath, [...cli, 'admin', username], {
    ...options, input: `${randomBytes(24).toString('base64url')}\n`,
  });
  expect(duplicate.status).toBe(1);
  await page.goto(origin);
  await signIn(page, username, secret);
  await expect(page.getByRole('heading', { name: 'Dasbor Penyelia' })).toBeVisible();
});
