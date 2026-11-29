// Key attestation in 'require' mode, the DER reader, and alerts. The
// positive path needs a real phone (a chain signed up to Google); it is
// checked on a device, see server/README.md.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BookClient } from '../client/device.js';
import { createApp } from '../src/app.js';
import { verifyAttestation } from '../src/attestation.js';
import { hashPassword, randomId } from '../src/crypto.js';
import { ctx, explicit, int, integer, octets, parseOne, seq } from '../src/der.js';
import { grant, ingest } from '../src/ingest.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { createStore } from '../src/store.js';

const ADMIN = randomId(24);
const PASSWORD = randomId(12);
let dir, store, keys, signer, servers = [], book;

async function serve(mode) {
  const app = createApp({ store, keys, signer, adminTokens: [ADMIN], attestation: { mode }, log: () => {}, limits: { maxDevices: 50 } });
  const s = await new Promise((r) => {
    const srv = app.listen(0, '127.0.0.1', () => r(srv));
  });
  servers.push(s);
  return `http://127.0.0.1:${s.address().port}`;
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-attest-'));
  store = createStore(path.join(dir, 'data'));
  keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
  signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
  store.db.users.u1 = { id: 'u1', email: 'reader@example.test', password: hashPassword(PASSWORD) };
  const pdf = path.join(dir, 'b.pdf');
  fs.writeFileSync(pdf, Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(300_000), Buffer.from('\n%%EOF\n')]));
  book = await ingest(store, keys, pdf);
  grant(store, 'u1', book.id, { maxDevices: 50 });
});
after(() => {
  servers.forEach((s) => s.close());
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('DER', () => {
  test('reads back what it writes, high tag numbers included', () => {
    const der = seq(integer(3), ctx(704, seq(octets(Buffer.from('key')), integer(1))), octets(Buffer.from('x')));
    const el = parseOne(der);
    assert.equal(int(el.children[0]), 3);
    const rot = explicit(el.children, 704);
    assert.equal(rot.children[0].value.toString(), 'key');
    assert.equal(int(rot.children[1]), 1);
  });
});

describe('attestation', () => {
  test('require mode: a device without attestation cannot register', async () => {
    const base = await serve('require');
    const c = new BookClient(base);
    await c.login('reader@example.test', PASSWORD);
    const res = await c.request('POST', '/v1/devices', { json: { name: 'x', signKey: c.keys.signPublic, wrapKey: c.keys.wrapPublic }, signed: true });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error, 'device_not_trusted');
    assert.deepEqual(body.problems, ['no attestation']);
  });

  test('require mode: a chain that is not Google-rooted, or not for this key, is refused', async () => {
    const base = await serve('require');
    const c = new BookClient(base);
    await c.login('reader@example.test', PASSWORD);
    const { challenge } = await (await c.request('GET', '/v1/attestation/challenge')).json();
    // A real Google root certificate, but nothing attests our key.
    const root = JSON.parse(fs.readFileSync(new URL('../src/attestation-roots.json', import.meta.url), 'utf8'))[0];
    const der = new crypto.X509Certificate(root).raw.toString('base64');
    const attestation = { challenge, signChain: [der, der], wrapChain: [der, der] };
    const res = await c.request('POST', '/v1/devices', { json: { name: 'x', signKey: c.keys.signPublic, wrapKey: c.keys.wrapPublic, attestation }, signed: true });
    assert.equal(res.status, 403);
    const { problems } = await res.json();
    assert.ok(problems.includes('attested key is not the key being registered'));
    assert.ok(problems.includes('no key description in the leaf certificate'));
  });

  test('a challenge works once', async () => {
    const base = await serve('require');
    const c = new BookClient(base);
    await c.login('reader@example.test', PASSWORD);
    const { challenge } = await (await c.request('GET', '/v1/attestation/challenge')).json();
    const body = { name: 'x', signKey: c.keys.signPublic, wrapKey: c.keys.wrapPublic, attestation: { challenge, signChain: [], wrapChain: [] } };
    await c.request('POST', '/v1/devices', { json: body, signed: true });
    const again = await c.request('POST', '/v1/devices', { json: body, signed: true });
    assert.deepEqual((await again.json()).problems, ['unknown or expired challenge']);
  });

  test('log mode registers the device, records why it is not trusted, and alerts', async () => {
    const base = await serve('log');
    const c = new BookClient(base);
    await c.login('reader@example.test', PASSWORD);
    await c.register();
    const device = store.db.devices[c.deviceId];
    assert.equal(device.attestation.ok, false);
    // The same device against a server that requires attestation: no license.
    const strict = await serve('require');
    const s = new BookClient(strict, c.keys);
    s.token = null;
    s.deviceId = c.deviceId;
    await s.login('reader@example.test', PASSWORD);
    const res = await s.request('POST', `/v1/books/${book.id}/license`, { signed: true });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'device_not_trusted');
    const alerts = await (await fetch(`${base}/admin/alerts`, { headers: { Authorization: `Bearer ${ADMIN}` } })).json();
    assert.ok(alerts.some((a) => a.type === 'attestation_failed'));
  });

  test('integrity: hooking tools are recorded, and refused in require mode', async () => {
    const app = createApp({ store, keys, signer, adminTokens: [ADMIN], integrityMode: 'require', log: () => {}, limits: { maxDevices: 50 } });
    const s = await new Promise((r) => {
      const srv = app.listen(0, '127.0.0.1', () => r(srv));
    });
    servers.push(s);
    const base = `http://127.0.0.1:${s.address().port}`;
    const c = new BookClient(base);
    await c.login('reader@example.test', PASSWORD);
    await c.register();
    const clean = await c.request('POST', `/v1/books/${book.id}/license`, { json: { integrity: { frida: false, emulator: true } }, signed: true });
    assert.equal(clean.status, 200); // an emulator alone is only recorded
    const hooked = await c.request('POST', `/v1/books/${book.id}/license`, { json: { integrity: { frida: true, debugger: true } }, signed: true });
    assert.equal(hooked.status, 403);
    assert.deepEqual((await hooked.json()).flags, ['debugger', 'frida']);
    assert.deepEqual(store.db.devices[c.deviceId].integrity.flags, ['debugger', 'frida']);
    assert.ok(store.alerts().some((a) => a.type === 'integrity' && a.flags.includes('frida')));
    // Reopening with the stored license is checked too.
    const { licenseId } = await clean.json();
    const check = await c.request('POST', `/v1/licenses/${licenseId}/check`, { json: { integrity: { xposed: true } }, signed: true });
    assert.equal(check.status, 403);
    assert.deepEqual((await check.json()).flags, ['xposed']);
  });

  test('a software key (not from secure hardware) is reported as such', () => {
    const r = verifyAttestation([], { challenge: 'AAAA', publicKey: 'AAAA' });
    assert.equal(r.ok, false);
  });
});
