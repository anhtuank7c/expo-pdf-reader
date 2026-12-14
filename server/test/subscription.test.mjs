// Subscription entitlements: the signed, device-bound feature token from
// GET /v1/subscription, the admin endpoints that set it, and the DRM gate in
// 'require' mode. A real server, the reference client playing the phone.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BookClient } from '../client/device.js';
import { createApp } from '../src/app.js';
import { randomId } from '../src/crypto.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { createStore } from '../src/store.js';

const ADMIN = randomId(24);
const PASSWORD = randomId(12);

const fakePdf = (kb = 600) =>
  Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(kb * 1024), Buffer.from('\n%%EOF\n')]);

/** A running server with its own data dir; `subscriptionMode` as given. */
async function startServer(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-sub-'));
  const store = createStore(path.join(dir, 'data'));
  const keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
  const signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
  const app = createApp({ store, keys, signer, adminTokens: [ADMIN], log: () => {}, limits: { maxDevices: 10 }, ...opts });
  const server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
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
  const newUser = async () => {
    const email = `${randomId(6)}@example.test`.toLowerCase();
    const res = await admin('POST', '/admin/users', { email, password: PASSWORD });
    assert.equal(res.status, 201);
    return { ...(await res.json()), email };
  };
  const reader = async (email) => {
    const c = new BookClient(base);
    await c.login(email, PASSWORD);
    await c.register();
    return c;
  };
  const upload = async (title, bytes = fakePdf()) => {
    const res = await admin('PUT', `/admin/books?title=${encodeURIComponent(title)}`, bytes, { 'Content-Type': 'application/pdf' });
    assert.ok(res.status === 201 || res.status === 200);
    return res.json();
  };
  const token = async (c) => {
    const res = await c.request('GET', '/v1/subscription', { signed: true });
    return { status: res.status, body: await res.json() };
  };
  const close = () => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { base, store, signer, admin, newUser, reader, upload, token, close };
}

/** True when the signature over the document (everything but `signature`) holds. */
const verified = (signer, body) => {
  const { signature, ...doc } = body;
  return signer.verify(doc, signature);
};

describe('subscription entitlement token', () => {
  let s;
  before(async () => (s = await startServer()));
  after(() => s.close());

  test('a free account gets a valid, signed token with no features', async () => {
    const user = await s.newUser();
    const c = await s.reader(user.email);
    const { status, body } = await s.token(c);
    assert.equal(status, 200);
    assert.equal(body.v, 1);
    assert.equal(body.subject, user.id);
    assert.equal(body.deviceId, c.deviceId);
    assert.equal(body.tier, 'free');
    assert.deepEqual(body.features, { drm: false, signing: false });
    assert.equal(body.subscriptionEndsAt, 0);
    assert.ok(verified(s.signer, body), 'signature verifies with the license public key');
  });

  test('a subscription unlocks the features it grants', async () => {
    const user = await s.newUser();
    await s.admin('PUT', `/admin/users/${user.id}/subscription`, { tier: 'pro', features: { drm: true, signing: true } });
    const c = await s.reader(user.email);
    const { body } = await s.token(c);
    assert.equal(body.tier, 'pro');
    assert.deepEqual(body.features, { drm: true, signing: true });
    assert.ok(verified(s.signer, body));
  });

  test('flat feature flags are accepted and features can be partial', async () => {
    const user = await s.newUser();
    await s.admin('PUT', `/admin/users/${user.id}/subscription`, { drm: true }); // signing omitted → false
    const c = await s.reader(user.email);
    const { body } = await s.token(c);
    assert.deepEqual(body.features, { drm: true, signing: false });
  });

  test('editing the token breaks its signature', async () => {
    const user = await s.newUser();
    await s.admin('PUT', `/admin/users/${user.id}/subscription`, { features: { drm: true } });
    const c = await s.reader(user.email);
    const { body } = await s.token(c);
    assert.ok(verified(s.signer, body));
    assert.ok(!verified(s.signer, { ...body, features: { drm: true, signing: true } }), 'granting yourself signing fails');
    assert.ok(!verified(s.signer, { ...body, deviceId: 'another-device' }), 'moving to another device fails');
  });

  test('the lease never runs past the subscription end', async () => {
    const user = await s.newUser();
    const endsAt = Date.now() + 24 * 60 * 60 * 1000; // 1 day < the 7-day lease
    await s.admin('PUT', `/admin/users/${user.id}/subscription`, { features: { drm: true }, expiresAt: endsAt });
    const c = await s.reader(user.email);
    const { body } = await s.token(c);
    assert.equal(body.subscriptionEndsAt, endsAt);
    assert.ok(body.expiresAt <= endsAt, 'leased no later than the subscription end');
    assert.ok(body.expiresAt > Date.now());
  });

  test('clearing the subscription returns the account to free', async () => {
    const user = await s.newUser();
    await s.admin('PUT', `/admin/users/${user.id}/subscription`, { features: { drm: true } });
    const c = await s.reader(user.email);
    assert.deepEqual((await s.token(c)).body.features, { drm: true, signing: false });
    const del = await s.admin('DELETE', `/admin/users/${user.id}/subscription`);
    assert.equal(del.status, 204);
    const after2 = await s.token(c);
    assert.equal(after2.body.tier, 'free');
    assert.deepEqual(after2.body.features, { drm: false, signing: false });
  });

  test('the token needs a signed device request', async () => {
    const user = await s.newUser();
    const c = await s.reader(user.email);
    const unsigned = await c.request('GET', '/v1/subscription'); // session only, not signed
    assert.equal(unsigned.status, 401);
  });

  test('admin rejects a past expiry and an unknown user', async () => {
    const user = await s.newUser();
    const past = await s.admin('PUT', `/admin/users/${user.id}/subscription`, { expiresAt: Date.now() - 1000 });
    assert.equal(past.status, 400);
    const nobody = await s.admin('PUT', '/admin/users/nope/subscription', { features: { drm: true } });
    assert.equal(nobody.status, 404);
  });
});

describe("DRM gate in 'require' mode", () => {
  let s;
  before(async () => (s = await startServer({ subscriptionMode: 'require' })));
  after(() => s.close());

  test('a book license is refused without a drm subscription, and granted with it', async () => {
    const book = await s.upload('Gated');
    const user = await s.newUser();
    await s.admin('PUT', `/admin/users/${user.id}/books/${book.id}`, { canPrint: true });
    const c = await s.reader(user.email);

    // No subscription: the DRM license route refuses.
    const denied = await c.request('POST', `/v1/books/${book.id}/license`, { signed: true });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error, 'subscription_required');

    // With a drm subscription: the license is issued.
    await s.admin('PUT', `/admin/users/${user.id}/subscription`, { features: { drm: true } });
    const ok = await c.request('POST', `/v1/books/${book.id}/license`, { signed: true });
    assert.equal(ok.status, 200);
    const license = await ok.json();
    assert.ok(license.signature && license.licenseId);
  });

  test('off mode (the default) leaves DRM open', async () => {
    const open = await startServer(); // subscriptionMode defaults to 'off'
    try {
      const book = await open.upload('Open');
      const user = await open.newUser();
      await open.admin('PUT', `/admin/users/${user.id}/books/${book.id}`, {});
      const c = await open.reader(user.email);
      const res = await c.request('POST', `/v1/books/${book.id}/license`, { signed: true });
      assert.equal(res.status, 200); // no subscription needed
    } finally {
      open.close();
    }
  });
});
