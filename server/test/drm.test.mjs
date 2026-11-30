// DRM on the server: key management, the admin API, license policies and
// signed licenses. A real server on a random port, the reference client
// playing the phone.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BookClient } from '../client/device.js';
import { createApp } from '../src/app.js';
import { CHUNK_SIZE, randomId } from '../src/crypto.js';
import { localKeyProvider, rewrapAll } from '../src/keys.js';
import { canonicalJson, licenseSigner } from '../src/licenses.js';
import { createStore } from '../src/store.js';

const ADMIN = randomId(24);
const PASSWORD = randomId(12);
let dir, store, keys, signer, server, base;

const fakePdf = (kb = 600) =>
  Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(kb * 1024), Buffer.from('\n%%EOF\n')]);

const admin = (method, p, body, headers = {}) =>
  fetch(base + p, {
    method,
    headers: {
      Authorization: `Bearer ${ADMIN}`,
      ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });

async function upload(title, bytes = fakePdf()) {
  const res = await admin('PUT', `/admin/books?title=${encodeURIComponent(title)}`, bytes, { 'Content-Type': 'application/pdf' });
  return { status: res.status, body: await res.json() };
}

async function newUser() {
  const email = `${randomId(6)}@example.test`.toLowerCase();
  const res = await admin('POST', '/admin/users', { email, password: PASSWORD });
  assert.equal(res.status, 201);
  return { ...(await res.json()), email };
}

async function reader(email) {
  const c = new BookClient(base);
  await c.login(email, PASSWORD);
  await c.register();
  return c;
}

const chunk0 = (c, bookId) => {
  const l = c.licenses.get(bookId);
  return c.request('GET', `/v1/books/${bookId}/chunks?from=0&count=1`, { signed: true, licenseId: l.licenseId });
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-drm-'));
  store = createStore(path.join(dir, 'data'));
  keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
  signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
  const app = createApp({ store, keys, signer, adminTokens: [ADMIN], log: () => {}, limits: { maxDevices: 10 } });
  await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('key management', () => {
  test('the database holds book keys only wrapped by the master key', async () => {
    const { body: book } = await upload('Wrapped');
    const record = store.db.keys[book.id];
    assert.equal(record.key, undefined);
    assert.ok(record.kek && record.wrapped);
    assert.equal(keys.unwrap(record, book.id).length, 32);
    // Moved to another book, or altered: refused.
    assert.throws(() => keys.unwrap(record, 'another-book'));
    const bad = Buffer.from(record.wrapped, 'base64');
    bad[20] ^= 1;
    assert.throws(() => keys.unwrap({ ...record, wrapped: bad.toString('base64') }, book.id));
  });

  test('rotating the master key re-wraps keys without touching the sealed books', async () => {
    const { body: book } = await upload('Rotate');
    const sealedBefore = fs.readFileSync(store.sealedPath(book.id));
    const oldKeys = JSON.parse(fs.readFileSync(path.join(store.dir, 'master-keys.json'), 'utf8')).keys;
    const env = { MASTER_KEYS: JSON.stringify({ ...oldKeys, next: crypto.randomBytes(32).toString('base64') }), ACTIVE_MASTER_KEY: 'next' };
    const rotated = localKeyProvider({ dataDir: store.dir, env, log: () => {} });
    const dataKey = keys.unwrap(store.db.keys[book.id], book.id);
    assert.ok(rewrapAll(store, rotated) >= 1);
    assert.equal(store.db.keys[book.id].kek, 'next');
    // Only the new master key is needed now.
    const onlyNew = localKeyProvider({ dataDir: store.dir, env: { MASTER_KEYS: JSON.stringify({ next: JSON.parse(env.MASTER_KEYS).next }) }, log: () => {} });
    assert.deepEqual(onlyNew.unwrap(store.db.keys[book.id], book.id), dataKey);
    assert.deepEqual(fs.readFileSync(store.sealedPath(book.id)), sealedBefore);
    // Back to the provider the server uses, for the other tests.
    for (const [id, r] of Object.entries(store.db.keys)) store.db.keys[id] = { ...keys.wrap(rotated.unwrap(r, id), id), noncePrefix: r.noncePrefix };
  });

  test('keys stored in the clear by an older version are wrapped at startup', () => {
    const clear = crypto.randomBytes(32);
    store.db.keys.legacy = { key: clear.toString('base64'), noncePrefix: 'AAAAAA==' };
    rewrapAll(store, keys);
    assert.equal(store.db.keys.legacy.key, undefined);
    assert.deepEqual(keys.unwrap(store.db.keys.legacy, 'legacy'), clear);
    delete store.db.keys.legacy;
  });
});

describe('admin API', () => {
  test('needs an admin token', async () => {
    assert.equal((await fetch(`${base}/admin/books`)).status, 401);
    assert.equal((await fetch(`${base}/admin/books`, { headers: { Authorization: 'Bearer nope' } })).status, 401);
  });

  test('upload: sealed, duplicates detected, non-PDFs refused', async () => {
    const bytes = fakePdf(700);
    const first = await upload('Upload', bytes);
    assert.equal(first.status, 201);
    assert.equal(first.body.chunkCount, Math.ceil(bytes.length / CHUNK_SIZE));
    const sealed = fs.readFileSync(store.sealedPath(first.body.id));
    assert.ok(!sealed.subarray(0, 64).includes('%PDF'));
    const again = await upload('Same file', bytes);
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.id, first.body.id);
    const notPdf = await upload('Text', Buffer.from('hello, not a pdf'.repeat(10)));
    assert.equal(notPdf.status, 400);
    assert.equal(fs.readdirSync(store.tmpDir()).length, 0); // temporary files cleaned up
  });

  test('every change is in the audit log', () => {
    const lines = fs.readFileSync(path.join(store.dir, 'audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(lines.some((l) => l.action === 'book.upload'));
    assert.ok(lines.some((l) => l.action === 'book.upload.duplicate'));
    assert.ok(lines.every((l) => l.at && l.admin));
  });

  test('revoking a right stops the reader at once', async () => {
    const { body: book } = await upload('Revoke');
    const user = await newUser();
    assert.equal((await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, {})).status, 200);
    const c = await reader(user.email);
    await c.license(book.id);
    assert.equal((await chunk0(c, book.id)).status, 200);
    assert.equal((await admin('DELETE', `/admin/users/${user.id}/books/${book.id}`)).status, 204);
    const res = await chunk0(c, book.id);
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'license_revoked');
    // What the app asks when it opens the book again with its stored license.
    const l = c.licenses.get(book.id);
    const status = await c.request('GET', `/v1/licenses/${l.licenseId}`, { signed: true });
    assert.equal((await status.json()).status, 'revoked');
    assert.equal((await c.books()).length, 0);
  });

  test('deleting a book shreds its key: the sealed file is gone and useless anyway', async () => {
    const { body: book } = await upload('Delete');
    const user = await newUser();
    await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, {});
    const c = await reader(user.email);
    await c.license(book.id);
    assert.equal((await admin('DELETE', `/admin/books/${book.id}`)).status, 204);
    assert.equal(store.db.keys[book.id], undefined);
    assert.equal(fs.existsSync(store.sealedPath(book.id)), false);
    assert.equal((await chunk0(c, book.id)).status, 403);
  });
});

describe('license policies', () => {
  test('a rental: the license never outlives it, and it ends', async () => {
    const { body: book } = await upload('Rental');
    const user = await newUser();
    const end = Date.now() + 2 * 86_400_000;
    const g = await (await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, { kind: 'rental', expiresAt: end, offlineDays: 30 })).json();
    assert.equal(g.kind, 'rental');
    const c = await reader(user.email);
    const l = await c.license(book.id);
    assert.equal(l.expiresAt, end); // 30 offline days, capped by the rental
    assert.equal(l.rights.kind, 'rental');
    // Ended: no new license, no chunks.
    store.db.entitlements[user.id][book.id].expiresAt = Date.now() - 1000;
    const res = await c.request('POST', `/v1/books/${book.id}/license`, { signed: true });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'rental_ended');
    assert.equal((await chunk0(c, book.id)).status, 403);
  });

  test('offline days set how long a license works without the server', async () => {
    const { body: book } = await upload('Offline');
    const user = await newUser();
    await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, { offlineDays: 3 });
    const c = await reader(user.email);
    const l = await c.license(book.id);
    const days = (l.expiresAt - l.issuedAt) / 86_400_000;
    assert.ok(Math.abs(days - 3) < 0.01);
  });

  test('devices per book: the next one is refused', async () => {
    const { body: book } = await upload('Two devices');
    const user = await newUser();
    await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, { maxDevices: 2 });
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const c = await reader(user.email);
      statuses.push((await c.request('POST', `/v1/books/${book.id}/license`, { signed: true })).status);
    }
    assert.deepEqual(statuses, [200, 200, 409]);
  });

  test('bad policies are refused', async () => {
    const { body: book } = await upload('Bad policy');
    const user = await newUser();
    const past = await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, { kind: 'rental', expiresAt: Date.now() - 1 });
    assert.equal(past.status, 400);
    const devices = await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, { maxDevices: 0 });
    assert.equal(devices.status, 400);
  });
});

describe('signed licenses', () => {
  test('verify with the published key; any edit breaks the signature', async () => {
    const { body: book } = await upload('Signed');
    const user = await newUser();
    await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, { canPrint: true });
    const c = await reader(user.email);
    const res = await c.request('POST', `/v1/books/${book.id}/license`, { signed: true });
    const { signature, ...document } = await res.json();
    const { publicKey } = await (await fetch(`${base}/v1/license-key`)).json();
    const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    const ok = (doc) => crypto.verify('sha256', Buffer.from(canonicalJson(doc)), { key, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'));
    assert.equal(ok(document), true);
    assert.equal(document.rights.canPrint, true);
    assert.equal(document.rights.canCopy, false);
    // Not given: the library shows no page of the book.
    assert.equal(document.rights.allowCover, false);
    assert.equal(ok({ ...document, expiresAt: document.expiresAt + 365 * 86_400_000 }), false);
    assert.equal(ok({ ...document, rights: { ...document.rights, canCopy: true } }), false);
  });

  test('the watermark names the reader without the full address', async () => {
    const { body: book } = await upload('Watermark');
    const user = await newUser();
    await admin('PUT', `/admin/users/${user.id}/books/${book.id}`, {});
    const c = await reader(user.email);
    const l = await c.license(book.id);
    assert.match(l.watermark, /^.{2}•••@example\.test · .{8}$/);
    assert.ok(!l.watermark.includes(user.email));
    assert.ok(l.watermark.endsWith(l.licenseId.slice(0, 8)));
  });
});
