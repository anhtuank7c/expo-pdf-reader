// What keeps one caller from wearing the server down or guessing: wrong
// passwords, sessions and challenges piling up in memory, a backup that
// fills the disk, and devices that skip the Keystore import key.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BookClient } from '../client/device.js';
import { createApp } from '../src/app.js';
import { hashPassword, randomId } from '../src/crypto.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { createStore } from '../src/store.js';

const PASSWORD = randomId(12);
let dir, store, keys, signer;
const servers = [];

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-limits-'));
  store = createStore(path.join(dir, 'data'));
  keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
  signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
  for (const name of ['a', 'b', 'c', 'd', 'e']) {
    store.db.users[name] = { id: name, email: `${name}@example.test`, password: hashPassword(PASSWORD) };
  }
});
after(() => {
  for (const s of servers) s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function serve(options = {}) {
  const app = createApp({ store, keys, signer, log: () => {}, ...options });
  const server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

const login = (base, email, password) =>
  fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });

describe('passwords', () => {
  test('five wrong passwords: even the right one waits', async () => {
    const base = await serve();
    for (let i = 0; i < 5; i++) assert.equal((await login(base, 'a@example.test', 'wrong')).status, 401);
    const locked = await login(base, 'a@example.test', PASSWORD);
    assert.equal(locked.status, 429);
    assert.equal((await locked.json()).error, 'too_many_attempts');
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    // Another account is not held up by it.
    assert.equal((await login(base, 'b@example.test', PASSWORD)).status, 200);
  });

  test('an unknown email gets the same answer as a wrong password', async () => {
    const base = await serve();
    const unknown = await login(base, 'nobody@example.test', 'x');
    const wrong = await login(base, 'b@example.test', 'x');
    assert.deepEqual([unknown.status, await unknown.json()], [wrong.status, await wrong.json()]);
  });

  test('one address trying many accounts is stopped too', async () => {
    const base = await serve({ limits: { addressFailures: 6 } });
    for (let i = 0; i < 6; i++) assert.equal((await login(base, `guess${i}@example.test`, 'x')).status, 401);
    assert.equal((await login(base, 'c@example.test', PASSWORD)).status, 429);
  });

  test('a stolen session cannot guess the password where a device is added', async () => {
    const base = await serve();
    const c = new BookClient(base);
    await c.login('d@example.test', PASSWORD);
    c.password = 'guess';
    for (let i = 0; i < 5; i++) await assert.rejects(c.register(), /HTTP 403/);
    c.password = PASSWORD;
    await assert.rejects(c.register(), /HTTP 429/);
  });

  test('the server answers others while passwords are checked', async () => {
    const base = await serve();
    // scrypt off the event loop: logins in flight do not hold up a plain request.
    const logins = Array.from({ length: 8 }, () => login(base, 'e@example.test', PASSWORD));
    const started = Date.now();
    assert.equal((await fetch(`${base}/v1/license-key`)).status, 200);
    const waited = Date.now() - started;
    await Promise.all(logins);
    assert.ok(waited < 150, `a plain request waited ${waited} ms`);
  });
});

describe('memory', () => {
  test('sessions per user are capped: the oldest stops working', async () => {
    const base = await serve({ limits: { maxSessionsPerUser: 3 } });
    const tokens = [];
    for (let i = 0; i < 4; i++) tokens.push((await (await login(base, 'e@example.test', PASSWORD)).json()).token);
    const books = (t) => fetch(`${base}/v1/books`, { headers: { Authorization: `Bearer ${t}` } });
    assert.equal((await books(tokens[0])).status, 401);
    for (const t of tokens.slice(1)) assert.equal((await books(t)).status, 200);
  });
});

describe('annotation backup', () => {
  test('past the quota a new item is refused, a deletion still gets through', async () => {
    const base = await serve({ limits: { annotationBytesPerUser: 4000 } });
    const { token } = await (await login(base, 'b@example.test', PASSWORD)).json();
    const sync = async (annotations) =>
      (
        await fetch(`${base}/v1/annotations/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ since: 0, annotations }),
        })
      ).json();
    const t = Date.now();
    const note = (id, updatedAt, extra = {}) => ({ id, doc: 'pdf:abc', page: 1, kind: 'note', note: 'x'.repeat(1500), updatedAt, ...extra });
    const first = await sync([note('n1', t), note('n2', t)]);
    assert.equal(first.accepted, 2);
    const full = await sync([note('n3', t)]);
    assert.deepEqual(full.refused, [{ id: 'n3', reason: 'full' }]);
    // Deleting makes room.
    assert.equal((await sync([note('n1', t + 1, { deleted: true })])).accepted, 1);
    assert.equal((await sync([note('n3', t + 2)])).accepted, 1);
  });
});

describe('key import', () => {
  test('with requireKeyImport, a device without an import key is recorded as failing', async () => {
    const base = await serve({ attestation: { mode: 'log', requireKeyImport: true } });
    const c = new BookClient(base);
    await c.login('c@example.test', PASSWORD);
    const { challenge } = await (await c.request('GET', '/v1/attestation/challenge')).json();
    const res = await c.request('POST', '/v1/devices', {
      json: { name: 'old phone', signKey: c.keys.signPublic, wrapKey: c.keys.wrapPublic, attestation: { challenge, signChain: [], wrapChain: [] } },
      signed: true,
    });
    assert.equal(res.status, 201);
    const device = store.db.devices[(await res.json()).deviceId];
    assert.equal(device.attestation.ok, false);
    assert.ok(device.attestation.problems.includes('import key: missing: content keys would be unwrapped in app memory'));
  });
});
