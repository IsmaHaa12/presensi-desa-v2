import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServerResponse } from 'node:http';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { ExpressAdapter } from '@nestjs/platform-express';
import { AuthHttp, tokenDigest } from '../dist/auth/auth-http.js';
import { PdfExports } from '../dist/reporting/pdf-exports.js';
import { privateEvidence } from '../dist/attendance/private-reader.js';

test('private reader bridge returns only verified bytes',async()=>{
  const parent = fileURLToPath(new URL('../../../r3c-synthetic-'+randomBytes(12).toString('hex'),import.meta.url));
  await mkdir(parent,{mode:0o700});
  const root = join(parent,'serving');
  const key = 'attendance-'+randomBytes(16).toString('hex')+'.jpg';
  try {
    const id = (await privateEvidence(root,['init'],128)).toString('ascii');
    const bytes = Buffer.from([0,255,128,0,10,13,42]);
    await writeFile(join(root,key),bytes,{flag:'wx',mode:0o600});
    try {
      const args = [id,key,String(bytes.length),createHash('sha256').update(bytes).digest('hex')];
      assert.deepEqual(await privateEvidence(root,args,bytes.length),bytes);
      args[3]='0'.repeat(64);
      await assert.rejects(privateEvidence(root,args,bytes.length),/^Error: Private filesystem verification failed\.$/);
    } finally {await unlink(join(root,key));}
  } finally {
    await rmdir(root).catch(error=>{if(error.code!=='ENOENT') throw error;});
    await rmdir(parent);
  }
});

const secret = () => randomBytes(32).toString('base64url');
for (const mode of ['development','test','staging','production']) {
  for (const local of ['true','false']) {
    test(`authentication policy for ${mode}, local HTTP ${local}`, t => {
      const restricted = ['staging','production'].includes(mode);
      const origin = restricted ? 'https://example.test' : 'http://127.0.0.1:5173';
      const previous = process.env;
      process.env = {...previous, NODE_ENV:mode, AUTH_ALLOW_INSECURE_LOCAL_HTTP:local,
        AUTH_ORIGIN:origin, AUTH_CSRF_SECRET:secret()};
      t.after(() => {process.env = previous;});
      if (restricted && local === 'true') {
        assert.throws(() => new AuthHttp(), /deployment mode/);
        return;
      }
      const http = new AuthHttp();
      const express = new ExpressAdapter().getInstance();
      const response = new ServerResponse({method:'GET'});
      response.cookie = express.response.cookie;
      response.append = express.response.append;
      response.set = express.response.set;
      response.get = express.response.get;
      response.clearCookie = express.response.clearCookie;
      const request = {headers:{}, get:() => undefined};
      if (!restricted && local === 'false') {
        assert.throws(() => http.issueCsrf(request,response), e => e.getStatus() === 503);
        return;
      }
      http.issueCsrf(request,response);
      http.setSession(response,secret(),60000);
      http.setPending(response,secret(),60000);
      const cookies = response.getHeader('set-cookie');
      assert.ok(cookies.length >= 3 && cookies.every(v => /HttpOnly/.test(v) && /SameSite=Strict/.test(v)
        && /; Path=\//.test(v) && /; Secure/.test(v) === restricted && v.startsWith('__Host-') === restricted));
      assert.throws(() => http.issueCsrf({get:()=>'https://other.test'},response),e=>e.getStatus()===403);
    });
  }
}

for (const mode of ['staging','production']) {
  for (const setting of ['malformed origin','HTTP origin','missing secret']) {
    test(`startup rejects ${mode} ${setting} privately`, () => {
      const marker = secret();
      const env = { ...process.env, NODE_ENV:mode, AUTH_ALLOW_INSECURE_LOCAL_HTTP:'false',
        AUTH_MFA_KEY:secret(), AUTH_CSRF_SECRET:secret(), AUTH_ORIGIN:'https://example.test',
        DATABASE_URL:'postgresql://synthetic@127.0.0.1:1/disposable' };
      if (setting === 'missing secret') delete env.AUTH_CSRF_SECRET;
      else env.AUTH_ORIGIN = setting === 'HTTP origin' ? 'http://'+marker+'.test' : marker;
      const result = spawnSync(process.execPath,['dist/main.js'], {
        cwd:new URL('../',import.meta.url),env,encoding:'utf8',timeout:10000,windowsHide:true,
      });
      const output = result.stdout + result.stderr;
      assert.ok(!result.error && result.status === 1 && !output.includes(marker)
        && output.includes('could not start') && !output.includes('Unable to verify the database login'));
    });
  }
}

function pdf(t, authenticate, record) {
  const session = {userId:1n,sessionId:2n,role:'admin'};
  const service = new PdfExports({}, {authenticate:()=>authenticate(session)}, {auditEvent:{create:record}});
  t.after(()=>service.onModuleDestroy());
  const entry = {owner:1n,session:2n,expires:Date.now()+60000,deliveries:0,kind:'daily'};
  service.exports.set(tokenDigest('synthetic'),entry);
  return {entry, read:()=>service.read('synthetic',session,'fixture','inline')};
}

for (const reason of ['revoked','expired']) {
  test(`PDF ${reason} during validation records zero authorizations`, async t => {
    let events = 0;
    const probe = pdf(t, session => {
      if (reason === 'revoked') return undefined;
      probe.entry.expires = Date.now()-1;
      return session;
    },()=>++events);
    await assert.rejects(probe.read(), e=>e.getStatus()===(reason==='revoked'?401:404));
    assert.equal(events,0);
    assert.equal(probe.entry.deliveries,0);
  });
}

test('PDF audit failure returns the reserved allowance',async t=>{
  let fail = true;
  const probe = pdf(t,s=>s,({data})=>{
    assert.equal(data.action,'report.pdf_delivery_authorized');
    if (fail) throw new Error('Synthetic audit failure');
  });
  await assert.rejects(probe.read(),/Synthetic audit failure/);
  assert.equal(probe.entry.deliveries,0);
  fail = false;
  assert.equal(await probe.read(),probe.entry);
  assert.equal(probe.entry.deliveries,1);
});

test('concurrent PDF decisions reserve at most twelve authorizations',async t=>{
  let events = 0;
  const probe = pdf(t,s=>s,async()=>{events++; await new Promise(resolve=>setImmediate(resolve));});
  const results = await Promise.allSettled(Array.from({length:16},()=>probe.read()));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,12);
  assert.equal(results.filter(r=>r.status==='rejected' && r.reason.getStatus()===429).length,4);
  assert.equal(events,12);
  assert.equal(probe.entry.deliveries,12);
});
