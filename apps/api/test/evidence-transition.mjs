import assert from 'node:assert/strict';
import { readdir, utimes } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { EvidenceStorage } from '../dist/attendance/evidence.js';

const [root,binding] = process.argv.slice(2);
assert.equal(dirname(dirname(root)),fileURLToPath(new URL('../../../',import.meta.url)).replace(/[\\/]$/,''));
assert.match(basename(dirname(root)),/^r3c-synthetic-[a-f0-9]{24}$/);
assert.equal(basename(root),'attendance-evidence-private-trial');
const legacy = 'attendance-'+'1'.repeat(32)+'.jpg';
const storage = new EvidenceStorage({attendanceEvidence:{findMany:async()=>[{objectKey:legacy}]}});
storage.root = Promise.resolve(root);
storage.rootIdentity = binding;
const jpeg = await sharp({create:{width:160,height:160,channels:3,background:'gray'}}).jpeg().toBuffer();
const request = Readable.from([jpeg]);
request.get = name => name==='content-type' ? 'image/jpeg' : undefined;
const photo = await storage.withUpload(request,async image=>{
  await image.publish();
  return image;
});
assert.equal((await storage.read(photo.key,photo.bytes,photo.digest)).length,photo.bytes);
for (const key of [legacy,photo.key]) await utimes(join(root,key),1,1);
await storage.reconcile();
assert.deepEqual(await readdir(root),[legacy]);
await storage.onModuleDestroy();
