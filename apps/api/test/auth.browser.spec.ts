import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { generateSync } from 'otplib';
import { preview, type PreviewServer } from 'vite';
import { hashPassword } from '../src/auth/password.js';
import { MfaVault, newMfaSecret } from '../src/auth/mfa-crypto.js';
import { businessDay, dateOnly } from '../src/attendance/attendance-clock.js';
import { createPostgresAdapter } from '../src/database/prisma.service.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestDatabase } from './test-database.js';
import { createEvidenceFixture } from './evidence-fixture.js';

const password = randomBytes(24).toString('base64url');
let isolated: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
let evidence: Awaited<ReturnType<typeof createEvidenceFixture>> | undefined;
let frontend: PreviewServer | undefined;
let app: NestExpressApplication | undefined;
let db: PrismaClient | undefined;
let origin: string;
let admin: string;
let testWorkerUpdate = false;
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
  evidence = await createEvidenceFixture();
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
  process.env.ATTENDANCE_EVIDENCE_DIR = evidence.path;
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
    plugins: [{
      name: 'synthetic-worker-update',
      configurePreviewServer(server) {
        server.middlewares.use((request, response, next) => {
          if (!testWorkerUpdate || request.url !== '/sw.js') { next(); return; }
          void readFile(join(root, 'dist/sw.js'), 'utf8').then((worker) => {
            response.setHeader('Content-Type', 'text/javascript');
            response.setHeader('Cache-Control', 'no-store');
            response.end(worker.replace("CACHE_PREFIX + 'v1'", "CACHE_PREFIX + 'v2'"));
          }, next);
        });
      },
    }],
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
        await evidence?.dispose();
      }
    }
  }
});

async function signIn(page: Page, username: string, secret = password) {
  await page.getByLabel('Nama pengguna').fill(username);
  await page.getByLabel('Kata sandi').fill(secret);
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Menu akun' }).click();
  await page.getByRole('button', { name: 'Keluar', exact: true }).click();
}

test('administrator logs in, reloads, and logs out through the same-origin browser app', async ({ page }) => {
  await page.goto(origin);
  await expect(page.getByLabel('Nama pengguna')).toBeVisible();
  await page.screenshot({ path: join(test.info().project.outputDir, 'workspace-screenshots', 'masuk-desktop.png') });
  await page.getByLabel('Nama pengguna').fill(admin);
  const passwordInput = page.getByLabel('Kata sandi', { exact: true });
  await passwordInput.fill(password);
  await page.getByRole('button', { name: 'Tampilkan sandi' }).press('Enter');
  await expect(passwordInput).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Sembunyikan sandi' }).press('Enter');
  await expect(passwordInput).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Aktifkan MFA' })).toBeVisible();
  expect((await page.request.get(`${origin}/api/auth/dashboard/admin`)).status()).toBe(401);
  await page.getByLabel('Kode aktivasi MFA').fill(adminGrant);
  await page.getByRole('button', { name: 'Siapkan MFA' }).click();
  const enrollmentKey = await page.locator('code.secret').textContent();
  expect(typeof enrollmentKey === 'string' && enrollmentKey.length > 0).toBe(true);
  const otp = page.getByLabel('Kode autentikator');
  await expect(otp).toHaveAttribute('inputmode', 'numeric');
  await expect(otp).toHaveAccessibleDescription('Masukkan 6 angka terbaru dari aplikasi autentikator.');
  await otp.fill('12345');
  expect(await otp.evaluate((node: HTMLInputElement) => node.validity.patternMismatch)).toBe(true);
  await otp.fill(generateSync({ secret: enrollmentKey! }));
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
  const account = page.getByRole('button', { name: 'Menu akun' });
  await account.press('Enter');
  await expect(account).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'Keluar', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Keluar', exact: true }).press('Escape');
  await expect(account).toBeFocused();
  await expect(page.getByRole('button', { name: 'Keluar', exact: true })).toBeHidden();
  await signOut(page);
  await expect(page.getByLabel('Nama pengguna')).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Anda telah keluar.');
  await expect(page).toHaveURL(/\/masuk$/);
  expect((await page.request.get(`${origin}/api/auth/me`)).status()).toBe(401);
});

test('employee is redirected from the administrator route and cannot call its API', async ({ page }) => {
  await page.goto(`${origin}/dashboard/admin`);
  await expect(page.getByLabel('Nama pengguna')).toBeVisible();
  await signIn(page, employee.username);
  await expect(page.getByRole('region', { name: 'Presensi hari ini' })).toBeVisible();
  await page.goto(`${origin}/dashboard/admin`);
  await expect(page).toHaveURL(/\/dashboard\/employee$/);
  expect((await page.request.get(`${origin}/api/auth/dashboard/admin`)).status()).toBe(403);
});

test('an expired session returns to an accessible login form on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await page.goto(origin);
  await signIn(page, employee.username);
  await expect(page.getByRole('region', { name: 'Presensi hari ini' })).toBeVisible();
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

async function signInAdministrator(page: Page) {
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
}

async function openEmployeeManagement(page: Page) {
  await signInAdministrator(page);
  await page.getByRole('link', { name: 'Data pegawai', exact: true }).click();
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

async function attendanceEmployee(page: Page, employeeCode?: string) {
  const username = 'synthetic-' + randomUUID();
  await db!.employee.create({ data: {
    name: 'Pegawai Presensi Contoh', position: 'Staf Simulasi', employeeCode,
    user: { create: { username, passwordHash: await hashPassword(password), role: 'employee' } },
  } });
  await page.goto(origin);
  await signIn(page, username);
  await page.getByRole('region', { name: 'Menu utama' }).getByRole('link', { name: 'Isi presensi', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Presensi pegawai' })).toBeVisible();
}

test('administrator displays and revokes a QR without publishing the token in a screenshot', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await signInAdministrator(page);
  await page.getByRole('link', { name: 'QR presensi', exact: true }).click();
  await page.getByRole('button', { name: 'Buat QR' }).click();
  const qr = page.getByRole('img', { name: 'QR presensi Masuk' });
  await expect(qr).toBeVisible();
  await expect(page.getByText(/detik$/)).toBeVisible();
  const folder = join(test.info().project.outputDir, 'workspace-screenshots');
  await page.screenshot({ path: join(folder, 'administrator-qr-active-desktop.png'), mask: [qr], maskColor: '#e1e7ef' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('region', { name: 'Tampilan QR' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(folder, 'administrator-qr-active-mobile.png'), mask: [qr], maskColor: '#e1e7ef' });
  await page.getByRole('button', { name: 'Cabut QR' }).click();
  await expect(page.getByRole('status')).toHaveText('Belum ada QR aktif.');
  await page.screenshot({ path: join(test.info().project.outputDir, 'attendance-screenshots', 'qr-administrator.png') });
});

test('mobile employee scans QR, captures synthetic evidence, and checks in and out', async ({ browser, page }) => {
  const [server] = await db!.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  const day = dateOnly(businessDay(server.now));
  await db!.workSchedule.create({ data: {
    weekday: day.getUTCDay() || 7, startTime: new Date('1970-01-01T00:00:00Z'),
    endTime: new Date('1970-01-01T23:59:59Z'), graceMinutes: 5, effectiveFrom: day, effectiveTo: day,
  } });
  await signInAdministrator(page);
  await page.getByRole('link', { name: 'QR presensi', exact: true }).click();
  await page.getByRole('button', { name: 'Buat QR' }).click();
  const symbol = page.locator('canvas.attendance-qr');
  await expect(symbol).toHaveAttribute('width', /^\d+$/);
  const matrix = await symbol.evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const width = canvas.width / 8;
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    return Array.from({ length: width }, (_, y) => Array.from({ length: width }, (_, x) =>
      data[(y * 8 * canvas.width + x * 8) * 4] < 100));
  });
  const device = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await device.addInitScript((qr) => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async (constraints: MediaStreamConstraints) => {
        const video = constraints.video;
        const lookingOut = typeof video === 'object' && typeof video.facingMode === 'object'
          && 'ideal' in video.facingMode && video.facingMode.ideal === 'environment';
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 360;
        const ctx = canvas.getContext('2d')!;
        function draw() {
          ctx.fillStyle = '#eef4f0';
          ctx.fillRect(0, 0, 480, 360);
          if (lookingOut) {
            const step = 7;
            const x0 = (480 - qr.length * step) / 2;
            const y0 = (360 - qr.length * step) / 2;
            ctx.fillStyle = '#000';
            qr.forEach((row, y) => row.forEach((dark, x) => {
              if (dark) ctx.fillRect(x0 + x * step, y0 + y * step, step, step);
            }));
          } else {
            ctx.fillStyle = '#284c40';
            ctx.fillRect(128, 76, 224, 213);
            ctx.fillStyle = '#c5dccf';
            ctx.fillRect(158, 106, 164, 153);
          }
        }
        draw();
        const stream = canvas.captureStream(12);
        const timer = setInterval(draw, 80);
        const track = stream.getVideoTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => { clearInterval(timer); stop(); };
        return stream;
      } });
    }, matrix);
    const staff = await device.newPage();
    await attendanceEmployee(staff);
    await staff.getByRole('button', { name: 'Pindai QR' }).click();
    await expect.poll(() => staff.getByLabel('Kode QR presensi').evaluate((node) =>
      (node as HTMLInputElement).value.startsWith('SIPDES1.'))).toBe(true);
    await staff.getByRole('button', { name: 'Buka kamera swafoto' }).click();
    const selfie = staff.getByRole('region', { name: 'Kamera swafoto' });
    await expect(selfie.getByRole('button', { name: 'Ambil foto', exact: true })).toBeEnabled();
    await selfie.scrollIntoViewIfNeeded();
    await staff.screenshot({
      path: join(test.info().project.outputDir, 'workspace-screenshots', 'employee-03-selfie.png'),
      mask: [staff.getByLabel('Kode QR presensi')],
      maskColor: '#edf2f8',
    });
    await staff.getByRole('button', { name: 'Ambil foto', exact: true }).click();
    await expect(staff.getByRole('img', { name: 'Pratinjau swafoto' })).toBeVisible();
    await staff.route('**/api/attendance/events/check_in', async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await route.abort('failed');
    }, { times: 1 });
    await staff.getByRole('button', { name: 'Kirim presensi' }).click();
    await expect(staff.getByRole('alert')).toContainText('Koneksi atau layanan presensi terganggu.');
    await staff.getByRole('button', { name: 'Kirim presensi' }).click();
    await expect(staff.getByText('Presensi masuk tercatat.')).toBeVisible();

    await page.getByRole('button', { name: 'Pulang', exact: true }).click();
    const issued = page.waitForResponse((response) => response.url().endsWith('/api/attendance/challenges') && response.status() === 201);
    await page.getByRole('button', { name: 'Buat QR' }).click();
    const { token } = await (await issued).json() as { token: string };
    await staff.getByRole('button', { name: 'Pulang', exact: true }).click();
    await staff.getByLabel('Kode QR presensi').fill(token);
    await staff.getByRole('button', { name: 'Buka kamera swafoto' }).click();
    await staff.getByRole('button', { name: 'Ambil foto', exact: true }).click();
    await staff.getByRole('button', { name: 'Kirim presensi' }).click();
    await expect(staff.getByText('Presensi pulang tercatat.')).toBeVisible();
    expect(await staff.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await staff.getByRole('button', { name: 'Bukti masuk' }).click();
    await expect(staff.getByRole('img', { name: 'Bukti swafoto presensi' })).toBeVisible();
    await expect.poll(() => staff.getByRole('img', { name: 'Bukti swafoto presensi' })
      .evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await staff.getByRole('button', { name: 'Tutup bukti' }).click();
    await staff.screenshot({
      path: join(test.info().project.outputDir, 'attendance-screenshots', 'presensi-pegawai.png'), fullPage: true,
    });
    await staff.getByRole('link', { name: 'Beranda', exact: true }).click();
    await expect(staff.getByRole('region', { name: 'Presensi hari ini' }).getByText('Pulang', { exact: true })).toBeVisible();
    await expect(staff.getByRole('region', { name: 'Presensi hari ini' }).locator('dl time')).toHaveCount(2);
    await staff.screenshot({ path: join(test.info().project.outputDir, 'workspace-screenshots', 'pegawai-ringkasan-ponsel.png') });
    await page.getByRole('button', { name: 'Cabut QR' }).click();
  } finally { await device.close(); }
});

test('camera permission denial is explained and leaves the alternate QR input available', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      throw new DOMException('Synthetic camera permission denial.', 'NotAllowedError');
    } });
  });
  await attendanceEmployee(page);
  await page.getByRole('button', { name: 'Pindai QR' }).click();
  await expect(page.getByRole('alert')).toContainText('Izin kamera ditolak.');
  await page.getByRole('button', { name: 'Tutup kamera' }).click();
  await expect(page.getByLabel('Kode QR presensi')).toBeEditable();
});

async function openStaffLeave(page: Page) {
  const username = 'synthetic-' + randomUUID();
  await db!.employee.create({ data: { name: 'Pegawai Izin Contoh', position: 'Simulasi',
    user: { create: { username, passwordHash: await hashPassword(password), role: 'employee' } } } });
  await page.goto(origin);
  await signIn(page, username);
  await page.getByRole('region', { name: 'Menu utama' }).getByRole('link', { name: 'Pengajuan izin', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Form pengajuan izin' })).toBeVisible();
}
async function fillLeave(page: Page, day: string) {
  await page.getByLabel('Jenis izin').selectOption('dinas_luar');
  await page.getByLabel('Tanggal mulai').fill(day);
  await page.getByLabel('Tanggal selesai').fill(day);
  await page.getByLabel('Alasan', { exact: true }).fill('Kegiatan simulasi desa');
  await page.getByRole('button', { name: 'Kirim pengajuan' }).click();
  await expect(page.getByText('Pengajuan berhasil dikirim.')).toBeVisible();
}

test('mobile employee submits and reads the decision of an MFA administrator on desktop', async ({ browser, page }) => {
  const staff = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await openStaffLeave(staff);
    const day = dateOnly('2042-02-04');
    await db!.workSchedule.create({ data: { weekday: day.getUTCDay() || 7, effectiveFrom: day, effectiveTo: day,
      startTime: new Date('1970-01-01T08:00:00Z'), endTime: new Date('1970-01-01T16:00:00Z'), graceMinutes: 0 } });
    await fillLeave(staff, '2042-02-04');
    await page.setViewportSize({ width: 1280, height: 900 });
    await signInAdministrator(page);
    await expect(page.getByRole('region', { name: 'Izin menunggu keputusan' })).toContainText('Pegawai Izin Contoh');
    await page.getByRole('link', { name: 'Pengajuan izin', exact: true }).click();
    await page.getByLabel('Cari pegawai').fill('Pegawai Izin Contoh');
    await page.getByLabel('Status', { exact: true }).selectOption('pending');
    await page.getByRole('button', { name: 'Terapkan' }).click();
    await page.getByRole('button', { name: /Detail pengajuan/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Detail pengajuan' });
    await expect(dialog.getByText('Kegiatan simulasi desa')).toBeVisible();
    await dialog.getByRole('button', { name: 'Setujui' }).click();
    await page.screenshot({ path: join(test.info().project.outputDir, 'leave-screenshots', 'persetujuan-desktop.png') });
    await dialog.getByRole('button', { name: 'Konfirmasi' }).click();
    await expect(page.getByText('Status pengajuan diperbarui.')).toBeVisible();
    await expect(page.getByText('Belum ada pengajuan yang sesuai.')).toBeVisible();
    await staff.reload();
    await expect(staff.getByText('Disetujui', { exact: true })).toBeVisible();
    expect(await staff.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await staff.screenshot({ path: join(test.info().project.outputDir, 'leave-screenshots', 'riwayat-ponsel.png'), fullPage: true });
    await staff.getByRole('link', { name: 'Kembali ke beranda' }).click();
    await staff.getByRole('region', { name: 'Menu utama' }).getByRole('link', { name: 'Riwayat', exact: true }).click();
    await staff.getByLabel('Tanggal mulai').fill('2042-02-04');
    await staff.getByLabel('Tanggal selesai').fill('2042-02-04');
    await staff.getByRole('button', { name: 'Tampilkan laporan' }).click();
    const details = staff.getByRole('list', { name: 'Rincian presensi harian' });
    await expect(details.getByText('Izin disetujui', { exact: true })).toBeVisible();
    expect(await staff.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await page.getByLabel('Status', { exact: true }).selectOption('approved');
    await page.getByRole('button', { name: 'Terapkan' }).click();
    await page.getByRole('button', { name: /Detail pengajuan/ }).click();
    await dialog.getByRole('button', { name: 'Cabut persetujuan' }).click();
    const reason = dialog.getByLabel('Alasan keputusan');
    await expect(reason).toHaveAttribute('required', '');
    await reason.fill('Pembatalan untuk pengujian sintetis');
    await dialog.getByRole('button', { name: 'Konfirmasi' }).click();
    await expect(page.getByText('Status pengajuan diperbarui.')).toBeVisible();
    await page.getByLabel('Status', { exact: true }).selectOption('cancelled');
    await page.getByRole('button', { name: 'Terapkan' }).click();
    await expect(page.getByRole('table', { name: 'Pengajuan izin pegawai' })).toContainText('Dibatalkan / dicabut');
    await page.getByRole('button', { name: /Detail pengajuan/ }).click();
    await expect(dialog.getByText('Dicabut', { exact: true })).toBeVisible();
  } finally { await staff.close(); }
});

test('employee can dismiss details with Escape and cancel a pending request with confirmation', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await openStaffLeave(page);
  await fillLeave(page, '2042-04-08');
  const detail = page.getByRole('button', { name: /Detail pengajuan/ });
  await detail.click();
  await expect(page.getByRole('dialog', { name: 'Detail pengajuan' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(detail).toBeFocused();
  await detail.click();
  await page.getByRole('button', { name: 'Batalkan pengajuan' }).click();
  await page.getByRole('button', { name: 'Konfirmasi' }).click();
  await expect(page.getByText('Dibatalkan', { exact: true })).toBeVisible();
});

test('workspace reflows across five widths with keyboard skip navigation and reduced motion', async ({ browser, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [index, name] of ['Pegawai Simulasi Satu', 'Pegawai Simulasi Dua'].entries()) {
    const startDate = dateOnly(businessDay(new Date(Date.now() + (index + 1) * 86_400_000)));
    await db!.employee.create({ data: {
      name, position: 'Staf Simulasi', employeeCode: 'SIM-DASBOR-' + (index + 1),
      leaveRequests: { create: { startDate, endDate: startDate, category: 'izin', reason: 'Data uji dasbor.' } },
    } });
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await signInAdministrator(page);
  await expect(page.getByRole('heading', { name: 'Dasbor Administrator' })).toBeVisible();
  const requests = page.getByRole('list', { name: 'Pengajuan menunggu keputusan' });
  await expect(requests).toContainText('Pegawai Simulasi Satu');
  await expect(requests).toContainText('Pegawai Simulasi Dua');
  const contrast = (selector: string) => page.locator(selector).evaluate((element) => {
    const css = getComputedStyle(element);
    const luminance = (value: string) => (value.match(/\d+/g) ?? []).slice(0, 3)
      .reduce((total, channel, index) => {
        const v = Number(channel) / 255;
        return total + [0.2126, 0.7152, 0.0722][index] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      }, 0);
    const colors = [luminance(css.color), luminance(css.backgroundColor)];
    return (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05);
  });
  expect(await contrast('.admin-dashboard-actions a[data-color="blue"]')).toBeGreaterThanOrEqual(4.5);
  expect(await contrast('.workspace-rail a[aria-current="page"]')).toBeGreaterThanOrEqual(4.5);
  const qrMasuk = page.getByRole('link', { name: 'Siapkan QR masuk' });
  expect(await qrMasuk.evaluate((element) => getComputedStyle(element).transitionDuration)).toBe('0s');
  await qrMasuk.click();
  await expect(page.getByRole('button', { name: 'Masuk', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('status')).toHaveText('Belum ada QR aktif.');
  await page.getByRole('link', { name: 'Dasbor', exact: true }).click();
  await page.getByRole('link', { name: 'Siapkan QR pulang' }).click();
  await expect(page.getByRole('button', { name: 'Pulang', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('status')).toHaveText('Belum ada QR aktif.');
  await page.getByRole('link', { name: 'Dasbor', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Dasbor Administrator' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Lewati ke konten' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#workspace-main')).toBeFocused();
  const accountMenu = page.getByRole('button', { name: 'Menu akun' });
  await accountMenu.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const accountSecurity = page.getByRole('link', { name: 'Keamanan akun', exact: true });
  await expect(accountSecurity).toBeFocused();
  expect(await accountSecurity.evaluate((link) => getComputedStyle(link).outlineStyle)).toBe('solid');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Keamanan akun', exact: true })).toBeVisible();
  await page.getByText('Cabut MFA', { exact: true }).click();
  await expect(page.getByLabel('Kata sandi saat ini')).toBeVisible();
  await expect(page.getByLabel('Kode verifikasi', { exact: true })).toHaveAttribute('required', '');

  await page.goto(origin + '/dashboard/admin/laporan');
  await page.getByText('Cari kode pegawai', { exact: true }).click();
  const lookup = page.getByRole('search', { name: 'Cari pegawai untuk laporan' });
  await lookup.getByLabel('Nama atau nomor pegawai').fill('SIM-DASBOR-1');
  await lookup.getByRole('button', { name: 'Cari', exact: true }).click();
  await page.getByRole('list', { name: 'Hasil pencarian pegawai' }).getByRole('button', { name: /Pegawai Simulasi Satu/ }).click();
  await expect(page.getByLabel('Kode pegawai')).toBeFocused();
  await expect(page.getByLabel('Kode pegawai')).toHaveValue('SIM-DASBOR-1');
  await page.getByLabel('Tanggal mulai').fill('2041-01-01');
  await page.getByLabel('Tanggal selesai').fill('2041-02-01');
  await page.getByRole('button', { name: 'Tampilkan laporan' }).click();
  await expect(page.getByRole('alert')).toContainText('Pilih paling banyak 31 hari.');

  const adminPages = [
    ['', 'Dasbor Administrator', 'administrator'], ['/pegawai', 'Data pegawai', 'administrator-employees'],
    ['/presensi', 'QR presensi', 'administrator-qr'], ['/izin', 'Daftar pengajuan izin', 'administrator-leave'],
    ['/laporan', 'Laporan presensi', 'administrator-report'], ['/akun', 'Keamanan akun', 'administrator-security'],
  ] as const;
  for (const width of [360, 390, 768, 1024, 1366]) {
    const height = width === 390 ? 844 : 768;
    await page.setViewportSize({ width, height });
    for (const [path, heading, filename] of adminPages) {
      await page.goto(origin + '/dashboard/admin' + path);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      if (path === '') await expect(requests).toContainText('Pegawai Simulasi Satu');
      if (path === '/pegawai') await expect(page.getByRole('table', { name: 'Data pegawai' })).toBeVisible();
      if (path === '/izin') await expect(page.getByRole('table', { name: 'Pengajuan izin pegawai' })).toContainText('Pegawai Simulasi Satu');
      if (path === '/laporan') {
        await page.getByLabel('Kode pegawai').fill('SIM-DASBOR-1');
        await page.getByRole('button', { name: 'Tampilkan laporan' }).click();
        await expect(page.getByRole('table', { name: 'Rincian presensi harian' })).toBeVisible();
      }
      if (path === '/akun') await page.getByText('Cabut MFA', { exact: true }).click();
      const geometry = await page.locator('#workspace-main').evaluate((content) => {
        const navigation = document.querySelector('.workspace-rail')!;
        const nav = navigation.getBoundingClientRect();
        const bounds = content.getBoundingClientRect();
        return {
          fits: document.documentElement.scrollWidth <= innerWidth && content.scrollWidth <= content.clientWidth + 1,
          touchTargets: Array.from(navigation.querySelectorAll('a')).every((link) =>
            link.clientHeight >= 44 && link.clientWidth >= 44),
          controls: Array.from(content.querySelectorAll('button, summary'))
            .filter((control) => control.getClientRects().length > 0)
            .every((control) => control.getBoundingClientRect().height >= 44),
          bottom: nav.bottom,
          clearOfTabs: bounds.bottom <= nav.top + 1,
        };
      });
      expect(geometry.fits, path + ' at ' + width).toBe(true);
      expect(geometry.touchTargets).toBe(true);
      expect(geometry.controls, path + ' controls at ' + width).toBe(true);
      if (width <= 768) {
        expect(geometry.clearOfTabs).toBe(true);
        expect(Math.abs(geometry.bottom - height)).toBeLessThanOrEqual(1);
      }
      if (width === 390 || width === 1366) {
        const device = width === 390 ? 'mobile' : 'desktop';
        const folder = join(test.info().project.outputDir, 'workspace-screenshots');
        await page.screenshot({ path: join(folder, filename + '-' + device + '.png') });
        if (path === '/pegawai') {
          const add = page.getByRole('button', { name: 'Tambah pegawai' });
          await add.click();
          await expect(page.getByRole('dialog', { name: 'Tambah pegawai' })).toBeVisible();
          await page.screenshot({ path: join(folder, 'administrator-employee-dialog-' + device + '.png') });
          await page.keyboard.press('Escape');
          await expect(add).toBeFocused();
        }
      }
    }
  }
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await attendanceEmployee(mobile);
    await expect(mobile.getByRole('link', { name: 'Kembali ke beranda' })).toBeVisible();
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await mobile.screenshot({ path: join(test.info().project.outputDir, 'workspace-screenshots', 'presensi-ponsel.png'), fullPage: true });
    await mobile.getByRole('link', { name: 'Beranda', exact: true }).click();
    const today = mobile.getByRole('region', { name: 'Presensi hari ini' });
    await expect(today).toContainText('Belum ada catatan presensi hari ini.');
    await expect(today.getByText('Belum tercatat', { exact: true })).toHaveCount(2);
    await mobile.screenshot({ path: join(test.info().project.outputDir, 'workspace-screenshots', 'pegawai-belum-tercatat-ponsel.png') });
  } finally { await mobile.close(); }
});

test('employee app fits requested mobile widths and provides all six working destinations', async ({ page }) => {
  const folder = join(test.info().project.outputDir, 'workspace-screenshots');
  const employeeCode = 'EMP-' + 'W'.repeat(32);
  const widths = [320, 375, 390, 430, 768];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await expect(page.getByRole('heading', { name: 'Masuk ke SIPDES' })).toBeVisible();
  await expect(page.getByLabel('Nama pengguna')).toBeVisible();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'sign-in at ' + width).toBe(true);
    const passwordToggle = await page.getByRole('button', { name: 'Tampilkan sandi' }).boundingBox();
    expect(Math.min(passwordToggle?.width ?? 0, passwordToggle?.height ?? 0)).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(folder, 'employee-01-login.png') });
  await attendanceEmployee(page, employeeCode);

  const routes = [
    ['', 'Presensi hari ini', '02-home'],
    ['/presensi', 'Presensi pegawai', '03-attendance'],
    ['/laporan', 'Riwayat presensi', '04-history'],
    ['/izin', 'Pengajuan izin', '05-leave'],
    ['/profil', 'Profil akun', '06-profile'],
  ] as const;
  for (const [path, name, file] of routes) {
    await page.goto(origin + '/dashboard/employee' + path);
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    if (path === '') {
      await expect(page.getByRole('heading', { name: 'Pegawai Presensi Contoh', exact: true })).toBeVisible();
      await expect(page.getByText(employeeCode, { exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Menu utama' }).getByRole('link')).toHaveCount(4);
      const overlaps = await page.locator('.employee-home-attendance').evaluate((card) => {
        const intro = document.querySelector('.employee-home-hero')!.getBoundingClientRect();
        const bounds = card.getBoundingClientRect();
        return bounds.top < intro.bottom && bounds.bottom > intro.bottom;
      });
      expect(overlaps).toBe(true);
    }
    if (path === '/laporan') {
      await page.getByRole('button', { name: 'Tampilkan laporan' }).click();
      await expect(page.getByRole('list', { name: 'Rincian presensi harian' })).toBeVisible();
    }
    if (path === '/profil') await expect(page.getByText('Nomor pegawai', { exact: true })).toBeVisible();

    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      const viewport = await page.locator('#workspace-main').evaluate((content) => {
        const nav = document.querySelector('.workspace-rail')!;
        const touchTarget = (element: Element) => {
          const bounds = element.getBoundingClientRect();
          return bounds.width >= 44 && bounds.height >= 44;
        };
        return {
          fits: content.scrollWidth <= content.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth,
          separated: content.getBoundingClientRect().bottom <= nav.getBoundingClientRect().top + 1,
          navLinks: Array.from(nav.querySelectorAll('a')).filter(touchTarget).length,
          controls: Array.from(content.querySelectorAll('.employee-back, .employee-app-page button')).every(touchTarget),
        };
      });
      expect(viewport, path + ' at ' + width).toEqual({ fits: true, separated: true, navLinks: 2, controls: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(folder, 'employee-' + file + '.png') });
    if (path === '') {
      // Use the wide number for the home regression and a representative number for the screen captures.
      await db!.employee.update({ where: { employeeCode }, data: { employeeCode: 'SIM-PEGAWAI-01' } });
    }
  }
  await page.getByRole('button', { name: 'Keluar dari akun' }).click();
  await expect(page.getByRole('heading', { name: 'Masuk ke SIPDES' })).toBeVisible();
  expect((await page.request.get(origin + '/api/auth/me')).status()).toBe(401);
});

test('installed worker serves only a public offline screen and never fills caches from authenticated requests', async ({ page, context }) => {
  await signInAdministrator(page);
  await expect(page.getByRole('heading', { name: 'Dasbor Administrator' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  expect(installabilityErrors).toEqual([]);
  await cdp.detach();
  const worker = await page.request.get(origin + '/sw.js');
  const document = await page.request.get(origin + '/dashboard/admin', { headers: { Accept: 'text/html' } });
  expect(worker.headers()['cache-control']).toBe('no-store');
  expect(document.headers()['cache-control']).toBe('no-store');
  const manifest = await page.request.get(origin + '/pwa/manifest.webmanifest');
  expect(await manifest.json()).toMatchObject({ id: '/', scope: '/', start_url: '/', display: 'standalone',
    icons: [{ sizes: '192x192' }, { sizes: '512x512' }] });

  await page.getByRole('link', { name: 'QR presensi', exact: true }).click();
  await page.getByRole('button', { name: 'Buat QR' }).click();
  await expect(page.getByRole('img', { name: 'QR presensi Masuk' })).toBeVisible();
  const privateReads = await page.evaluate(async () => Promise.all([
    '/api/auth/me', '/api/employees', '/api/leave/admin',
  ].map(async (path) => {
    const response = await fetch(path);
    return [response.status, response.headers.get('cache-control')];
  })));
  expect(privateReads).toEqual([[200, 'no-store'], [200, 'no-store'], [200, 'no-store']]);
  const cachedPaths = () => page.evaluate(async () => {
    const results = await Promise.all((await caches.keys()).map(async (key) =>
      (await (await caches.open(key)).keys()).map((request) => request.url)));
    return results.flat().sort();
  });
  const allowed = ['/pwa/offline.css', '/pwa/offline.html', '/pwa/sipdes-192.png', '/pwa/sipdes-512.png']
    .map((path) => origin + path);
  expect(await cachedPaths()).toEqual(allowed);

  await signOut(page);
  await expect(page.getByRole('heading', { name: 'Masuk ke SIPDES' })).toBeVisible();
  expect((await page.request.get(origin + '/api/auth/me')).status()).toBe(401);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Masuk ke SIPDES' })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByRole('heading', { name: 'Tidak ada koneksi' })).toBeVisible();
  const offlineReads = await page.evaluate(async () => Promise.all([
    '/api/auth/me', '/api/employees', '/api/attendance/evidence/1', '/pwa/offline.css?other=1',
  ].map((path) => fetch(path, { cache: 'no-store' }).then(() => true, () => false))));
  expect(offlineReads).toEqual([false, false, false, false]);
  expect(await page.evaluate(() => fetch('/api/attendance/events/check_in', { method: 'POST' })
    .then(() => true, () => false))).toBe(false);
  for (const path of ['/dashboard/admin/presensi', '/dashboard/admin/akun']) {
    const offlinePage = await page.goto(origin + path);
    expect(offlinePage?.fromServiceWorker()).toBe(true);
    await expect(page.getByRole('heading', { name: 'Tidak ada koneksi' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Coba lagi' })).toBeVisible();
    await expect(page.locator('form, canvas')).toHaveCount(0);
  }
  expect(await cachedPaths()).toEqual(allowed);
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Coba lagi' }).click();
  await expect(page.getByRole('heading', { name: 'Masuk ke SIPDES' })).toBeVisible();
});

test('worker updates wait while the current workspace is open', async ({ page }) => {
  await page.goto(origin);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  testWorkerUpdate = true;
  try {
    const updatedScript = await page.request.get(origin + '/sw.js');
    expect(await updatedScript.text()).toContain("CACHE_PREFIX + 'v2'");
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).waiting?.state)).toBe('installed');
    await expect(page.getByRole('complementary', { name: 'Pembaruan aplikasi' })).toContainText('Pembaruan tersedia.');
    await expect(page.getByRole('heading', { name: 'Masuk ke SIPDES' })).toBeVisible();
  } finally { testWorkerUpdate = false; }
});

test('administrator previews and downloads three synthetic PDFs without caching them', async ({ page }) => {
  const reportDate = '2024-02-29';
  const { id, employeeCode } = await db!.employee.create({ data: {
    name: 'Pegawai Simulasi Pasir', position: 'Jabatan simulasi', employeeCode: 'SIM-PDF-001',
  } });
  await db!.attendance.create({ data: {
    employeeId: id, businessDate: dateOnly(reportDate), status: 'present', graceMinutes: 5,
    checkInAt: new Date(reportDate + 'T01:04Z'), scheduledStartAt: new Date(reportDate + 'T01:00Z'),
    scheduledEndAt: new Date(reportDate + 'T09:00Z'),
  } });
  await page.setViewportSize({ width: 1366, height: 768 });
  await signInAdministrator(page);
  await page.getByRole('heading', { name: 'Dasbor administrator' }).or(page.getByRole('link', { name: 'Data pegawai', exact: true })).first().waitFor();
  await page.goto(origin + '/dashboard/admin/laporan');
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const panel = page.getByRole('region', { name: 'Dokumen PDF simulasi' });
  const folder = join(test.info().project.outputDir, 'pdf-reports');
  await mkdir(folder, { recursive: true });
  let exportId = '';
  let pdfTab: Page | undefined;
  for (const kind of ['daily', 'monthly', 'individual']) {
    await panel.getByLabel('Jenis laporan PDF').selectOption(kind);
    if (kind === 'daily') await panel.getByLabel('Tanggal laporan PDF').fill(reportDate);
    if (kind === 'monthly') await panel.getByLabel('Bulan laporan PDF').fill('2024-02');
    if (kind === 'individual') {
      await panel.getByLabel('Kode pegawai PDF').fill(employeeCode);
      await panel.getByLabel('Tanggal mulai PDF').fill('2024-02-01');
      await panel.getByLabel('Tanggal selesai PDF').fill(reportDate);
    }
    await panel.getByRole('button', { name: 'Siapkan PDF' }).click();
    await expect(panel.getByRole('status')).toHaveText('PDF simulasi siap.');
    if (kind === 'daily') {
      const previewResponse = page.waitForResponse((response) => response.url().endsWith('/pdf/preview'));
      const previewTab = page.waitForEvent('popup');
      const logicalPreview = page.evaluate(() => new Promise<{ type: string; bytes: number }>((resolve) => {
        const original = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
          if (blob instanceof Blob && blob.type === 'application/pdf') {
            URL.createObjectURL = original;
            resolve({ type: blob.type, bytes: blob.size });
          }
          return original(blob);
        };
      }));
      await panel.getByRole('button', { name: 'Preview PDF' }).click();
      const [response, tab] = await Promise.all([previewResponse, previewTab]);
      pdfTab = tab;
      expect(response.ok()).toBe(true);
      exportId = (await response.request().allHeaders())['x-sipdes-report'];
      expect(exportId).toMatch(/^[\w-]{43}$/);
      expect(response.url()).not.toContain(exportId);
      expect(response.headers()['cache-control']).toBe('private, no-store');
      expect(await logicalPreview).toEqual({ type: 'application/pdf', bytes: (await response.body()).length });
    }
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Download PDF' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('sipdes-simulasi-' + kind + '.pdf');
    await file.saveAs(join(folder, file.suggestedFilename()));
    expect((await readFile(join(folder, file.suggestedFilename()))).subarray(0, 5).toString()).toBe('%PDF-');
  }
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(folder, 'administrator-pdf-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(folder, 'administrator-pdf-mobile.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const browserState = await page.evaluate(async () => ({
    available: (await Promise.all((await caches.keys()).map(async (name) =>
      (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname)))).flat().sort(),
    stored: JSON.stringify([localStorage, sessionStorage]),
  }));
  expect(browserState.available).toEqual(['/pwa/offline.css', '/pwa/offline.html', '/pwa/sipdes-192.png', '/pwa/sipdes-512.png']);
  expect(browserState.stored).not.toContain(exportId);
  const closed = pdfTab?.isClosed() ? undefined : pdfTab?.waitForEvent('close');
  await signOut(page);
  await closed;
  expect((await page.request.get(origin + '/api/reports/attendance/pdf/preview', {
    headers: { 'X-Sipdes-Report': exportId },
  })).status()).toBe(401);
});
