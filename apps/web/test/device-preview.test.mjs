import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';

const host = '192.168.50.10';
const phone = '192.168.50.20';
const address = host + ':8443';
process.env.SIPDES_DEVICE_HOST = host;
process.env.SIPDES_DEVICE_PEERS = phone;
// The Vite config reads these bytes. The test invokes middleware without creating a TLS listener.
process.env.SIPDES_DEVICE_PFX = fileURLToPath(import.meta.url);
process.env.SIPDES_DEVICE_PFX_PASSWORD = 'fixture';
process.env.SIPDES_DEVICE_ACCESS_TRACE = 'false';
const loaded = await loadConfigFromFile({ command: 'serve', mode: 'production', isPreview: true },
  fileURLToPath(new URL('../vite.device-preview.config.ts', import.meta.url)));
const config = loaded.config;
let gate;
config.plugins.find((plugin) => plugin.name === 'sipdes-device-preview-access')
  .configurePreviewServer({ middlewares: { use(middleware) { gate = middleware; } } });

function access(remoteAddress, httpVersionMajor, headers) {
  let status;
  gate({ socket: { remoteAddress }, httpVersionMajor, headers }, {
    writeHead(code, values) { status = code; assert.equal(values['Cache-Control'], 'no-store'); },
    end() {},
  }, () => { status = 200; });
  return status;
}

test('preview preserves the LAN bind, secure transport settings and loopback API proxy', () => {
  assert.equal(config.preview.host, host);
  assert.equal(config.preview.port, 8443);
  assert.equal(config.preview.strictPort, true);
  assert.equal(config.preview.https.minVersion, 'TLSv1.2');
  assert.equal(config.preview.proxy['/api'], 'http://127.0.0.1:3000');
});

test('HTTP/2 accepts the approved authority without Host', () => {
  assert.equal(access(phone, 2, { ':authority': address }), 200);
  assert.equal(access(phone, 2, { ':authority': address, host: address }), 200);
});

test('HTTP/1.1 requires the canonical Host even with a forwarded host', () => {
  assert.equal(access(phone, 1, { host: address }), 200);
  assert.equal(access(phone, 1, { host: 'unexpected.test', 'x-forwarded-host': address }), 403);
  assert.equal(access(phone, 1, {}), 403);
});

test('HTTP/2 rejects absent, incorrect and conflicting authorities', () => {
  assert.equal(access(phone, 2, { host: address }), 403);
  assert.equal(access(phone, 2, { ':authority': 'unexpected.test', 'x-forwarded-host': address }), 403);
  assert.equal(access(phone, 2, { ':authority': address, host: 'unexpected.test' }), 403);
});

test('socket validation normalizes IPv4-mapped peers and ignores forwarded source addresses', () => {
  const headers = { ':authority': address, 'x-forwarded-for': phone, forwarded: 'for=' + phone };
  for (const peer of [phone, '::ffff:' + phone, '::FFFF:' + phone]) assert.equal(access(peer, 2, headers), 200);
  for (const peer of ['192.168.50.21', '::ffff:192.168.50.21', 'fe80::2', undefined]) {
    assert.equal(access(peer, 2, headers), 403);
  }
});
