// End to end: a server on a random port, a generated PDF-like file, and the
// reference client playing the phone. Each attack test checks one defense.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BookClient, createDeviceKeys } from '../client/device.js';
import { createApp } from '../src/app.js';
import { CHUNK_SIZE, SEALED_CHUNK_SIZE, hashPassword, randomId } from '../src/crypto.js';
import { grant, ingest } from '../src/ingest.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { createStore } from '../src/store.js';

const PASSWORD = randomId(12);
let server, base, store, book, pdf, dir, keys, signer;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-server-'));
  store = createStore(path.join(dir, 'data'));
  keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
  signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
  store.db.users.u1 = { id: 'u1', email: 'reader@example.test', password: hashPassword(PASSWORD) };
  store.db.users.u2 = { id: 'u2', email: 'other@example.test', password: hashPassword(PASSWORD) };
  // 2.5 chunks of bytes, so the last chunk is a short one.
  pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(Math.floor(CHUNK_SIZE * 2.5)), Buffer.from('\n%%EOF\n')]);
  fs.writeFileSync(path.join(dir, 'book.pdf'), pdf);
  book = await ingest(store, keys, path.join(dir, 'book.pdf'), { title: 'Test book' });
  grant(store, 'u1', book.id, { maxDevices: 100 });
  const app = createApp({ store, keys, signer, log: () => {}, limits: { burstChunks: 16, chunksPerSecond: 1, maxDevices: 100, dailyBookFraction: 1000 } });
  await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function readyClient(email = 'reader@example.test') {
  const c = new BookClient(base);
  await c.login(email, PASSWORD);
  await c.register();
  return c;
}

describe('the legitimate path', () => {
  test('login, register, license, then any byte range decrypts to the original', async () => {
    const c = await readyClient();
    const [listed] = await c.books();
    assert.equal(listed.id, book.id);
    const l = await c.license(book.id);
    assert.equal(l.chunkCount, 3);
    assert.deepEqual(await c.read(book.id, 0, 9), Buffer.from('%PDF-1.7\n'));
    // Across a chunk boundary, and the short last chunk.
    assert.deepEqual(await c.read(book.id, CHUNK_SIZE - 100, 300), pdf.subarray(CHUNK_SIZE - 100, CHUNK_SIZE + 200));
    assert.deepEqual(await c.read(book.id, pdf.length - 50, 50), pdf.subarray(pdf.length - 50));
  });

  test('the sealed file is not the PDF', () => {
    const sealed = fs.readFileSync(store.sealedPath(book.id));
    assert.notDeepEqual(sealed.subarray(0, 9), Buffer.from('%PDF-1.7\n'));
    assert.equal(sealed.length, 2 * SEALED_CHUNK_SIZE + (pdf.length - 2 * CHUNK_SIZE) + 16);
  });
});

describe('attacks', () => {
  test('a leaked chunk URL without credentials: 401', async () => {
    const res = await fetch(`${base}/v1/books/${book.id}/chunks?from=0&count=1`);
    assert.equal(res.status, 401);
  });

  test('a stolen session token without the device key: 401', async () => {
    const victim = await readyClient();
    const l = await victim.license(book.id);
    const thief = new BookClient(base, createDeviceKeys()); // the thief's own keys
    thief.token = victim.token;
    thief.deviceId = victim.deviceId; // even pretending to be the victim's device
    const res = await thief.request('GET', `/v1/books/${book.id}/chunks?from=0&count=1`, { signed: true, licenseId: l.licenseId });
    assert.equal(res.status, 401);
  });

  test('replaying a captured signed request: 401', async () => {
    const c = await readyClient();
    const l = await c.license(book.id);
    const p = `/v1/books/${book.id}/chunks?from=0&count=1`;
    const headers = { Authorization: `Bearer ${c.token}`, ...c.sign('GET', p, { licenseId: l.licenseId }) };
    assert.equal((await fetch(base + p, { headers })).status, 200);
    assert.equal((await fetch(base + p, { headers })).status, 401);
  });

  test('changing the range of a signed request: 401', async () => {
    const c = await readyClient();
    const l = await c.license(book.id);
    const headers = { Authorization: `Bearer ${c.token}`, ...c.sign('GET', `/v1/books/${book.id}/chunks?from=0&count=1`, { licenseId: l.licenseId }) };
    const res = await fetch(`${base}/v1/books/${book.id}/chunks?from=0&count=3`, { headers });
    assert.equal(res.status, 401);
  });

  test('an old request (timestamp out of the window): 401', async () => {
    const c = await readyClient();
    const l = await c.license(book.id);
    const realNow = Date.now;
    Date.now = () => realNow() - 5 * 60 * 1000;
    const p = `/v1/books/${book.id}/chunks?from=0&count=1`;
    const headers = { Authorization: `Bearer ${c.token}`, ...c.sign('GET', p, { licenseId: l.licenseId }) };
    Date.now = realNow;
    assert.equal((await fetch(base + p, { headers })).status, 401);
  });

  test("another user's license, with their own device: 401", async () => {
    const owner = await readyClient();
    const l = await owner.license(book.id);
    const other = await readyClient('other@example.test');
    const res = await other.request('GET', `/v1/books/${book.id}/chunks?from=0&count=1`, { signed: true, licenseId: l.licenseId });
    assert.equal(res.status, 401);
  });

  test('a book the user does not own: no license', async () => {
    const other = await readyClient('other@example.test');
    const res = await other.request('POST', `/v1/books/${book.id}/license`, { signed: true });
    assert.equal(res.status, 404);
  });

  test('registering a key without holding its private half: 401', async () => {
    const c = new BookClient(base);
    await c.login('reader@example.test', PASSWORD);
    const someoneElse = createDeviceKeys();
    const res = await c.request('POST', '/v1/devices', {
      json: { name: 'x', signKey: someoneElse.signPublic, wrapKey: someoneElse.wrapPublic },
      signed: true, // signed with c's own key, not with the key being registered
    });
    assert.equal(res.status, 401);
  });

  test('a stolen session alone registers no device and revokes none', async () => {
    const owner = await readyClient();
    // The thief has the owner's session token, not the password.
    const thief = new BookClient(base, createDeviceKeys());
    thief.token = owner.token;
    const body = { name: 'thief', signKey: thief.keys.signPublic, wrapKey: thief.keys.wrapPublic };
    const add = await thief.request('POST', '/v1/devices', { json: body, signed: true });
    assert.equal(add.status, 403);
    assert.equal((await add.json()).error, 'password_required');
    const wrong = await thief.request('POST', '/v1/devices', { json: { ...body, password: 'guess' }, signed: true });
    assert.equal(wrong.status, 403);
    // Nor can it free a slot by revoking the owner's phone.
    assert.equal((await thief.request('DELETE', `/v1/devices/${owner.deviceId}`)).status, 403);
    assert.equal((await thief.request('DELETE', `/v1/devices/${owner.deviceId}`, { json: { password: 'guess' } })).status, 403);
    assert.equal((await owner.request('GET', '/v1/books', { signed: true })).status, 200);
  });

  test('another device of the user revokes one by signing, without the password', async () => {
    const first = await readyClient();
    const second = await readyClient();
    second.password = null;
    assert.equal((await second.request('DELETE', `/v1/devices/${first.deviceId}`, { signed: true })).status, 204);
  });

  test('a device gets a new session with its key alone, a revoked one does not', async () => {
    const c = await readyClient();
    c.token = null; // session gone (expired, server restarted)
    const res = await c.request('POST', '/v1/auth/device', { signed: true });
    assert.equal(res.status, 200);
    c.token = (await res.json()).token;
    assert.equal((await c.request('GET', '/v1/books')).status, 200);
    // Someone else's key cannot borrow the device id.
    const thief = new BookClient(base, createDeviceKeys());
    thief.deviceId = c.deviceId;
    assert.equal((await thief.request('POST', '/v1/auth/device', { signed: true })).status, 401);
    await c.request('DELETE', `/v1/devices/${c.deviceId}`);
    c.token = null;
    assert.equal((await c.request('POST', '/v1/auth/device', { signed: true })).status, 401);
  });

  test('a revoked device loses access at once', async () => {
    const c = await readyClient();
    const l = await c.license(book.id);
    const del = await c.request('DELETE', `/v1/devices/${c.deviceId}`);
    assert.equal(del.status, 204);
    const res = await c.request('GET', `/v1/books/${book.id}/chunks?from=0&count=1`, { signed: true, licenseId: l.licenseId });
    assert.equal(res.status, 401);
  });

  test('a tampered or moved chunk does not decrypt', async () => {
    const c = await readyClient();
    await c.license(book.id);
    const sealed = await c.sealedChunks(book.id, 0, 2);
    const { openChunk } = await import('../src/crypto.js');
    const l = c.licenses.get(book.id);
    const chunk1 = sealed.subarray(SEALED_CHUNK_SIZE);
    // Chunk 1 presented as chunk 0, and a flipped byte.
    assert.throws(() => openChunk(l.contentKey, l.nonce, book.id, 0, chunk1));
    const flipped = Buffer.from(sealed.subarray(0, SEALED_CHUNK_SIZE));
    flipped[10] ^= 1;
    assert.throws(() => openChunk(l.contentKey, l.nonce, book.id, 0, flipped));
  });

  test('downloading too fast: 429 with Retry-After', async () => {
    const c = await readyClient();
    await c.license(book.id);
    let status;
    let retryAfter;
    for (let i = 0; i < 20 && status !== 429; i++) {
      const l = c.licenses.get(book.id);
      const res = await c.request('GET', `/v1/books/${book.id}/chunks?from=0&count=3`, { signed: true, licenseId: l.licenseId });
      status = res.status;
      retryAfter = res.headers.get('retry-after');
      await res.arrayBuffer();
    }
    assert.equal(status, 429);
    assert.ok(Number(retryAfter) >= 1);
  });

  test('downloading a book many times in a day: 429 daily_quota until tomorrow', async () => {
    const app = createApp({ store, keys, signer, log: () => {}, limits: { maxDevices: 100 } }); // default 3 books a day
    const second = await new Promise((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    try {
      const c = new BookClient(`http://127.0.0.1:${second.address().port}`);
      await c.login('reader@example.test', PASSWORD);
      await c.register();
      const l = await c.license(book.id);
      const statuses = [];
      let last;
      for (let i = 0; i < 5; i++) {
        last = await c.request('GET', `/v1/books/${book.id}/chunks?from=0&count=3`, { signed: true, licenseId: l.licenseId });
        statuses.push(last.status);
        if (last.ok) await last.arrayBuffer();
      }
      // 3 chunks a book, 3 books a day = 9 chunks: the fourth full read is refused.
      assert.deepEqual(statuses, [200, 200, 200, 429, 429]);
      assert.equal((await last.json()).error, 'daily_quota');
      assert.ok(Number(last.headers.get('retry-after')) > 0);
      // Registering again (or another device) does not start a new quota: it is the user's.
      const again = new BookClient(`http://127.0.0.1:${second.address().port}`);
      await again.login('reader@example.test', PASSWORD);
      await again.register();
      const l2 = await again.license(book.id);
      const r = await again.request('GET', `/v1/books/${book.id}/chunks?from=0&count=1`, { signed: true, licenseId: l2.licenseId });
      assert.equal(r.status, 429);
    } finally {
      second.close();
    }
  });

  test('a fourth device is refused (default limit of 3)', async () => {
    store.db.users.u3 = { id: 'u3', email: 'fresh@example.test', password: hashPassword(PASSWORD) };
    const app = createApp({ store, keys, signer, log: () => {} });
    const second = await new Promise((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    try {
      const url = `http://127.0.0.1:${second.address().port}`;
      const c = new BookClient(url);
      await c.login('fresh@example.test', PASSWORD);
      const results = [];
      for (let i = 0; i < 4; i++) {
        const d = new BookClient(url);
        d.token = c.token;
        d.password = PASSWORD; // the app re-keying: it has the password
        const res = await d.request('POST', '/v1/devices', { json: { name: `d${i}`, signKey: d.keys.signPublic, wrapKey: d.keys.wrapPublic }, signed: true });
        results.push(res.status);
      }
      assert.deepEqual(results, [201, 201, 201, 409]);

      // New keys in place of a device of this user: accepted at the limit, and the old one revoked then.
      const ids = Object.values(store.db.devices).filter((d) => d.userId === 'u3' && !d.revokedAt).map((d) => d.id);
      const d = new BookClient(url);
      d.token = c.token;
      d.password = PASSWORD; // the app re-keying: it has the password
      const body = { name: 'again', signKey: d.keys.signPublic, wrapKey: d.keys.wrapPublic };
      const failed = await d.request('POST', '/v1/devices', { json: { ...body, replaces: ids[0], wrapKey: 'no' }, signed: true });
      assert.equal(failed.status, 400);
      assert.equal(store.db.devices[ids[0]].revokedAt, undefined, 'kept while the new keys are refused');
      const res = await d.request('POST', '/v1/devices', { json: { ...body, replaces: ids[0] }, signed: true });
      assert.equal(res.status, 201);
      assert.equal((await res.json()).replaced, true);
      assert.ok(store.db.devices[ids[0]].revokedAt);
      assert.equal(store.devicesOf('u3').length, 3);

      // Not a device of another user, nor one revoked: as without it.
      const theirs = Object.values(store.db.devices).find((x) => x.userId === 'u1' && !x.revokedAt);
      for (const replaces of [theirs.id, ids[0], 'nothing']) {
        const e = new BookClient(url);
        e.token = c.token;
        e.password = PASSWORD; // the app re-keying: it has the password
        const r = await e.request('POST', '/v1/devices', { json: { name: 'x', signKey: e.keys.signPublic, wrapKey: e.keys.wrapPublic, replaces }, signed: true });
        assert.equal(r.status, 409, replaces);
      }
      assert.equal(theirs.revokedAt, undefined);
    } finally {
      second.close();
    }
  });

  test('a device replaced loses its licenses with it', async () => {
    const c = await readyClient();
    const l = await c.license(book.id);
    const d = new BookClient(base);
    d.token = c.token;
    d.password = PASSWORD; // the app re-keying: it has the password
    const res = await d.request('POST', '/v1/devices', { json: { name: 'new keys', signKey: d.keys.signPublic, wrapKey: d.keys.wrapPublic, replaces: c.deviceId }, signed: true });
    assert.equal(res.status, 201);
    assert.ok(store.db.licenses[l.licenseId].revokedAt);
    const chunks = await c.request('GET', `/v1/books/${book.id}/chunks?from=0&count=1`, { signed: true, licenseId: l.licenseId });
    assert.equal(chunks.status, 401);
  });
});
