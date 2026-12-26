// Private pipe protocol for the Python pilot. Node provides all cryptographic operations.
import { webcrypto, randomBytes } from 'node:crypto';

const subtle = webcrypto.subtle;
const b64 = bytes => Buffer.from(bytes).toString('base64');
const bytes = value => Buffer.from(value, 'base64');

async function run(q) {
  if (q.op === 'identity') {
    const pair = await subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    return { private: b64(await subtle.exportKey('pkcs8', pair.privateKey)),
      public: b64(await subtle.exportKey('spki', pair.publicKey)) };
  }
  if (q.op === 'sign' || q.op === 'verify') {
    const signing = q.op === 'sign';
    const key = await subtle.importKey(signing ? 'pkcs8' : 'spki', bytes(q.key), 'Ed25519', false, [q.op]);
    return signing ? b64(await subtle.sign('Ed25519', key, bytes(q.data)))
      : await subtle.verify('Ed25519', key, bytes(q.signature), bytes(q.data));
  }
  if (q.op !== 'seal' && q.op !== 'open') throw Error();
  const sealing = q.op === 'seal';
  const key = await subtle.importKey('raw', bytes(q.key), 'AES-GCM', false, [sealing ? 'encrypt' : 'decrypt']);
  const iv = sealing ? randomBytes(12) : bytes(q.iv);
  const algorithm = { name: 'AES-GCM', iv, additionalData: bytes(q.context), tagLength: 128 };
  return sealing ? { iv: b64(iv), data: b64(await subtle.encrypt(algorithm, key, bytes(q.data))) }
    : b64(await subtle.decrypt(algorithm, key, bytes(q.data)));
}

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2 ** 20) throw Error();
    chunks.push(chunk);
  }
  process.stdout.write(JSON.stringify(await run(JSON.parse(Buffer.concat(chunks)))));
} catch {
  process.stderr.write('Pilot cryptographic operation rejected.\n');
  process.exitCode = 1;
}
