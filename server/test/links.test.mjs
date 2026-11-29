// Link checks: Safe Browsing's URL expressions (the documented examples), the
// hash-prefix lookup against a stand-in for Google, the block list, caching.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { createApp } from '../src/app.js';
import { hashPassword, randomId } from '../src/crypto.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { canonicalize, expressions } from '../src/links.js';
import { createStore } from '../src/store.js';

describe('Safe Browsing expressions', () => {
  test('the documented examples', () => {
    assert.deepEqual(expressions('http://a.b.com/1/2.html?param=1').sort(), [
      'a.b.com/1/2.html?param=1', 'a.b.com/1/2.html', 'a.b.com/', 'a.b.com/1/',
      'b.com/1/2.html?param=1', 'b.com/1/2.html', 'b.com/', 'b.com/1/',
    ].sort());
    assert.deepEqual(expressions('http://a.b.c.d.e.f.com/1.html').sort(), [
      'a.b.c.d.e.f.com/1.html', 'a.b.c.d.e.f.com/', 'c.d.e.f.com/1.html', 'c.d.e.f.com/',
      'd.e.f.com/1.html', 'd.e.f.com/', 'e.f.com/1.html', 'e.f.com/', 'f.com/1.html', 'f.com/',
    ].sort());
    assert.deepEqual(expressions('http://1.2.3.4/1/').sort(), ['1.2.3.4/1/', '1.2.3.4/'].sort());
    assert.deepEqual(expressions('http://example.co.uk/1').sort(), ['example.co.uk/1', 'example.co.uk/'].sort());
  });

  test('canonicalization: case, dots, escapes, fragments, odd IPs', () => {
    assert.deepEqual(canonicalize('http://www.GOOgle.com/'), { host: 'www.google.com', path: '/', query: '' });
    assert.equal(canonicalize('http://www.google.com.../').host, 'www.google.com');
    assert.equal(canonicalize('http://%31%36%38%2e%31%38%38%2e%39%39%2e%32%36/%2E%73%65%63%75%72%65/').path, '/.secure/');
    assert.equal(canonicalize('http://3279880203/blah').host, '195.127.0.11');
    assert.equal(canonicalize('http://www.google.com/blah/..').path, '/');
    assert.equal(canonicalize('http://www.evil.com/blah#frag').path, '/blah');
    assert.equal(canonicalize('javascript:alert(1)'), null);
  });
});

describe('POST /v1/links/check', () => {
  const PASSWORD = randomId(12);
  const ADMIN = randomId(24);
  let dir, server, base, token, store;
  const asked = [];
  // Google's side: knows one bad URL; answers with full hashes for the prefixes it is asked.
  const BAD = sha('evil.example/');
  function sha(s) {
    return crypto.createHash('sha256').update(s).digest();
  }
  const fakeGoogle = async (url) => {
    const u = new URL(url);
    asked.push(u);
    const prefixes = u.searchParams.getAll('hashPrefixes');
    const fullHashes = prefixes.includes(BAD.subarray(0, 4).toString('base64'))
      ? [{ fullHash: BAD.toString('base64'), fullHashDetails: [{ threatType: 'SOCIAL_ENGINEERING', attributes: [] }] }]
      : [];
    return Response.json({ fullHashes, cacheDuration: '300s' });
  };

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-links-'));
    store = createStore(path.join(dir, 'data'));
    const keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
    const signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
    store.db.users.u1 = { id: 'u1', email: 'reader@example.test', password: hashPassword(PASSWORD) };
    const app = createApp({ store, keys, signer, adminTokens: [ADMIN], safeBrowsingKey: 'test-key', linksFetch: fakeGoogle, log: () => {} });
    await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
    base = `http://127.0.0.1:${server.address().port}`;
    const r = await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'reader@example.test', password: PASSWORD }) });
    token = (await r.json()).token;
  });
  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const check = async (url) =>
    (await fetch(`${base}/v1/links/check`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ url }) })).json();

  test('a phishing page is found; Google sees only 4-byte prefixes, never the link', async () => {
    const r = await check('https://login.evil.example/vietcombank/verify?id=1');
    assert.equal(r.verdict, 'malicious');
    assert.deepEqual(r.threats, ['SOCIAL_ENGINEERING']);
    const q = asked.at(-1);
    assert.equal(q.searchParams.get('key'), 'test-key');
    for (const p of q.searchParams.getAll('hashPrefixes')) assert.equal(Buffer.from(p, 'base64').length, 4);
    assert.ok(!q.toString().includes('evil'));
    assert.ok(!q.toString().includes('vietcombank'));
  });

  test('a clean link is safe, and the answer is cached', async () => {
    const n = asked.length;
    assert.equal((await check('https://thuedientu.gdt.gov.vn/')).verdict, 'safe');
    assert.equal((await check('https://thuedientu.gdt.gov.vn/')).verdict, 'safe');
    assert.equal(asked.length, n + 1);
  });

  test('the block list, managed by the admin, covers subdomains', async () => {
    const put = await fetch(`${base}/admin/links/blocklist`, { method: 'PUT', headers: { Authorization: `Bearer ${ADMIN}` }, body: '# scams seen in our books\nlua-dao.example\n' });
    assert.deepEqual(await put.json(), { domains: 1 });
    const r = await check('http://pay.lua-dao.example/qr');
    assert.equal(r.verdict, 'malicious');
    assert.equal(r.source, 'blocklist');
    assert.equal(await (await fetch(`${base}/admin/links/blocklist`, { headers: { Authorization: `Bearer ${ADMIN}` } })).text(), 'lua-dao.example\n');
  });

  test('not a web link: 400; no session: 401', async () => {
    assert.equal((await check('javascript:alert(1)')).error, 'bad_url');
    const r = await fetch(`${base}/v1/links/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"url":"https://a.vn"}' });
    assert.equal(r.status, 401);
  });
});
