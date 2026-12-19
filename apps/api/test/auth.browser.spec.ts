import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { generateSync } from 'otplib';
import { preview, type PreviewServer } from 'vite';
import { hashPassword } from '../src/auth/password.js';
import { MfaVault, newMfaSecret } from '../src/auth/mfa-crypto.js';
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

async function openEmployeeManagement(page: Page) {
  const operator = await db!.user.create({ data: {
    username: 'synthetic-' + randomUUID(), passwordHash: await hashPassword(password), role: 'admin',
  } });
  const secret = newMfaSecret();
  await db!.adminMfa.create({ data: {
    userId: operator.id, encryptedSecret: new MfaVault().encrypt(operator.id, secret), lastUsedStep: 0n,
  } });
  await page.goto(origin);
  await signIn(page, operator.username);
  await page.getByLabel('Kode autentikator').fill(generateSync({ secret }));
  await page.getByRole('button', { name: 'Verifikasi', exact: true }).click();
  await page.getByRole('link', { name: 'Data pegawai' }).click();
  await expect(page).toHaveURL(/\/dashboard\/admin\/pegawai$/);
  await expect(page.getByRole('heading', { name: 'Data pegawai' })).toBeVisible();
}

test('administrator can list, filter, create, edit, provision and change employment status', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const names = ['Rina', 'Arif', 'Dewi', 'Bayu', 'Nisa', 'Fajar', 'Lina', 'Bima', 'Sinta', 'Agus', 'Indah', 'Dimas'];
  const positions = ['Staf Administrasi', 'Staf Pelayanan', 'Operator Data', 'Petugas Arsip'];
  await db!.employee.createMany({ data: names.map((name, index) => ({
    name: name + ' Contoh', employeeCode: 'SIM-' + String(index + 1).padStart(3, '0'),
    position: positions[index % positions.length], active: index % 4 !== 3,
  })) });
  await openEmployeeManagement(page);
  const table = page.getByRole('table', { name: 'Data pegawai' });
  await expect(table.getByRole('row')).toHaveCount(11);
  await page.screenshot({ path: join(test.info().project.outputDir, 'employee-screenshots', 'pegawai-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'Berikutnya' }).click();
  await expect(page.getByText('11–12 dari 12 pegawai')).toBeVisible();
  await page.getByLabel('Status pegawai').selectOption('inactive');
  await expect(table.getByRole('row')).toHaveCount(4);
  await page.getByRole('searchbox', { name: 'Cari pegawai' }).fill('SIM-012');
  await page.getByRole('button', { name: 'Cari', exact: true }).click();
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(table.getByText('Dimas Contoh')).toBeVisible();

  await page.getByRole('button', { name: 'Tambah pegawai' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName('Tambah pegawai');
  await dialog.getByLabel('Nomor pegawai').fill('SIM-013');
  await dialog.getByLabel('Nama lengkap').fill('Sari Contoh');
  await dialog.getByLabel('Jabatan').fill('Petugas Arsip');
  await dialog.getByRole('button', { name: 'Simpan data' }).click();
  await expect(dialog.getByText('Sari Contoh')).toBeVisible();
  await dialog.getByRole('button', { name: 'Ubah data' }).click();
  await dialog.getByLabel('Jabatan').fill('Staf Arsip');
  await dialog.getByRole('button', { name: 'Simpan data' }).click();
  await expect(dialog.getByText('Staf Arsip', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Buat akun masuk' }).click();
  const username = 'synthetic-' + randomUUID();
  await dialog.getByLabel('Nama pengguna').fill(username);
  await dialog.getByLabel('Kata sandi baru').fill(randomBytes(24).toString('base64url'));
  await dialog.getByRole('button', { name: 'Buat akun', exact: true }).click();
  await expect(dialog.getByText('Terkait', { exact: true })).toBeVisible();
  await expect(dialog.getByText(username)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Nonaktifkan', exact: true }).click();
  await expect(dialog).toHaveAccessibleName('Nonaktifkan pegawai');
  await dialog.getByRole('button', { name: 'Konfirmasi' }).click();
  await expect(dialog.getByText('Nonaktif', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Aktifkan', exact: true }).click();
  await dialog.getByRole('button', { name: 'Konfirmasi' }).click();
  await expect(dialog.getByText('Aktif', { exact: true })).toBeVisible();
});

test('mobile roster and dialogs fit the viewport and support labelled search and keyboard dismissal', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await db!.employee.createMany({ data: [
    { name: 'Contoh Seluler Satu', employeeCode: 'SIM-M01', position: 'Staf Administrasi' },
    { name: 'Contoh Seluler Dua', employeeCode: 'SIM-M02', position: 'Staf Pelayanan' },
    { name: 'Contoh Seluler Tiga', employeeCode: 'SIM-M03', position: 'Operator Data', active: false },
  ] });
  await openEmployeeManagement(page);
  const search = page.getByRole('searchbox', { name: 'Cari pegawai' });
  await search.fill('sim-tidak-ditemukan');
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'Pegawai tidak ditemukan' })).toBeVisible();
  await search.fill('Contoh Seluler');
  await search.press('Enter');
  const detail = page.getByRole('button', { name: 'Detail Contoh Seluler Dua' });
  await expect(detail).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: join(test.info().project.outputDir, 'employee-screenshots', 'pegawai-mobile.png'), fullPage: true });
  await detail.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Detail pegawai' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Staf Pelayanan')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(detail).toBeFocused();
});
