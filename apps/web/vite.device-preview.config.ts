import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { mergeConfig, type Plugin } from 'vite';
import base from './vite.config.ts';

function privateIPv4(value: string) {
  if (isIP(value) !== 4) return false;
  const [first, second] = value.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

const host = process.env.SIPDES_DEVICE_HOST ?? '';
const peers = (process.env.SIPDES_DEVICE_PEERS ?? '').split(',').map((address) => address.trim());
const pfxFile = process.env.SIPDES_DEVICE_PFX;
const passphrase = process.env.SIPDES_DEVICE_PFX_PASSWORD;
if (!privateIPv4(host) || !peers.every(privateIPv4) || !pfxFile || !passphrase) {
  throw new Error('Device preview requires a private IPv4 host, approved private IPv4 peers, and a protected PFX.');
}

const approved = new Set([host, ...peers]);
const port = 8443;
const expectedAuthority = `${host}:${port}`;
const trace = process.env.SIPDES_DEVICE_ACCESS_TRACE === 'true';
const traced = new Set<string>();
const describeAuthority = (value: unknown) => value === undefined ? 'missing'
  : value === expectedAuthority ? expectedAuthority : 'unexpected';

const access: Plugin = {
  name: 'sipdes-device-preview-access',
  configurePreviewServer(server) {
    server.middlewares.use((request, response, next) => {
      const remote = request.socket.remoteAddress;
      const peer = remote?.replace(/^::ffff:/i, '');
      const hostHeader = request.headers.host;
      const authority = request.headers[':authority'];
      const authorityMatches = request.httpVersionMajor === 2
        ? authority === expectedAuthority && (hostHeader === undefined || hostHeader === expectedAuthority)
        : hostHeader === expectedAuthority;
      const allowedPeer = !!peer && isIP(peer) === 4 && approved.has(peer);
      const decision = !allowedPeer ? 'unapproved-peer' : !authorityMatches ? 'unexpected-authority' : 'allowed';
      if (trace && traced.size < 16) {
        const details = JSON.stringify({
          remoteAddress: remote && isIP(remote) ? remote : 'unavailable',
          remoteFamily: request.socket.remoteFamily,
          peer: peer && isIP(peer) === 4 ? peer : 'unavailable',
          httpVersion: request.httpVersion,
          host: describeAuthority(hostHeader),
          authority: describeAuthority(authority),
          decision,
        });
        if (!traced.has(details)) {
          traced.add(details);
          console.info('[sipdes-device-access] ' + details);
        }
      }
      if (decision !== 'allowed') {
        response.writeHead(403, { 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      next();
    });
  },
};
export default mergeConfig(base, {
  plugins: [access],
  preview: {
    host,
    port,
    strictPort: true,
    cors: false,
    https: { pfx: readFileSync(pfxFile), passphrase, minVersion: 'TLSv1.2' },
  },
});
