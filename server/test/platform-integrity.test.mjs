// Play Integrity (against a stand-in for Google's API) and App Attest
// (against a certificate chain built here the way Apple builds it, under a
// test root instead of Apple's).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BookClient } from '../client/device.js';
import { createApp } from '../src/app.js';
import { hashPassword, randomId } from '../src/crypto.js';
import { ctx, encode, integer, octets, seq, set } from '../src/der.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { appAttestVerifier, decodeCbor, playIntegrityVerifier } from '../src/platform-integrity.js';
import { createStore } from '../src/store.js';

/* --- Play Integrity ------------------------------------------------------------ */

describe('Play Integrity', () => {
  test('a genuine token for other keys is refused', async () => {
    // Fetched on a genuine phone for its own keys, sent with an emulator's.
    const v = playIntegrityVerifier({ packageName: 'dev.example.pdfreader', serviceAccount: { client_email: 'x', private_key: '' }, fetch: async () => {} });
    const challenge2 = crypto.randomBytes(32).toString('base64');
    const payload = {
      requestDetails: { requestPackageName: 'dev.example.pdfreader', nonce: v.nonceFor(`${challenge2}|GENUINE|KEYS`), timestampMillis: String(Date.now()) },
      appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED' },
      deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
    };
    assert.deepEqual(v.check(payload, `${challenge2}|GENUINE|KEYS`).problems, []);
    assert.deepEqual(v.check(payload, `${challenge2}|EMULATOR|KEYS`).problems, ['token for another challenge or other keys']);
  });

  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serviceAccount = { client_email: 'verifier@project.iam.gserviceaccount.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const challenge = crypto.randomBytes(32).toString('base64');
  // The keys the app registers with the token, as sent.
  const clientData = `${challenge}|SIGN|WRAP`;
  const good = () => ({
    requestDetails: { requestPackageName: 'dev.example.pdfreader', nonce: crypto.createHash('sha256').update(clientData).digest('base64url'), timestampMillis: String(Date.now()) },
    appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: 'dev.example.pdfreader' },
    deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
    accountDetails: { appLicensingVerdict: 'LICENSED' },
  });

  function googleStandIn(payload) {
    const calls = [];
    const fetch = async (url, init) => {
      calls.push(url);
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        const jwt = new URLSearchParams(init.body.toString()).get('assertion').split('.');
        const ok = crypto.verify('sha256', Buffer.from(`${jwt[0]}.${jwt[1]}`), privateKey, Buffer.from(jwt[2], 'base64url'));
        assert.ok(ok, 'the OAuth assertion is signed with the service account key');
        return Response.json({ access_token: 'access', expires_in: 3600 });
      }
      assert.equal(init.headers.Authorization, 'Bearer access');
      assert.equal(JSON.parse(init.body).integrity_token, 'token');
      return Response.json({ tokenPayloadExternal: payload });
    };
    return { fetch, calls };
  }

  test('a genuine app on a genuine device passes', async () => {
    const g = googleStandIn(good());
    const v = playIntegrityVerifier({ packageName: 'dev.example.pdfreader', serviceAccount, requireLicensed: true, fetch: g.fetch });
    const r = await v.verify({ token: 'token', challenge, clientData });
    assert.deepEqual(r.problems, []);
    assert.equal(r.verdict.app, 'PLAY_RECOGNIZED');
    await v.verify({ token: 'token', challenge, clientData });
    assert.equal(g.calls.filter((u) => u.includes('oauth2')).length, 1, 'the access token is reused');
  });

  test('a sideloaded app, a rooted device, another challenge: each is named', async () => {
    const p = good();
    p.appIntegrity.appRecognitionVerdict = 'UNRECOGNIZED_VERSION';
    p.deviceIntegrity.deviceRecognitionVerdict = [];
    p.requestDetails.nonce = 'c29tZXRoaW5nIGVsc2U';
    const v = playIntegrityVerifier({ packageName: 'dev.example.pdfreader', serviceAccount, fetch: googleStandIn(p).fetch });
    const r = await v.verify({ token: 'token', challenge, clientData });
    assert.equal(r.ok, false);
    assert.deepEqual(r.problems, ['token for another challenge or other keys', 'app not recognized by Play (UNRECOGNIZED_VERSION)', 'device fails Play integrity (no verdict)']);
  });
});

/* --- App Attest ---------------------------------------------------------------- */

const oid = (hex) => encode(0, false, 6, Buffer.from(hex, 'hex'));
const ECDSA_SHA256 = '2a8648ce3d040302';
const name = (cn) => seq(set(seq(oid('550403'), encode(0, false, 12, Buffer.from(cn)))));
const utc = (d) => encode(0, false, 23, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));

/** An X.509 v3 certificate, ECDSA P-256 / SHA-256. */
function certificate({ subject, issuer, publicKey, signWith, extensions = [], ca = false }) {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const exts = [...extensions];
  if (ca) exts.push(seq(oid('551d13'), encode(0, false, 1, Buffer.from([0xff])), octets(seq(encode(0, false, 1, Buffer.from([0xff]))))));
  const tbs = seq(
    ctx(0, integer(2)),
    integer(crypto.randomInt(1, 2 ** 31)),
    seq(oid(ECDSA_SHA256)),
    name(issuer),
    seq(utc(new Date(Date.now() - 86_400_000)), utc(new Date(Date.now() + 86_400_000))),
    name(subject),
    spki,
    ctx(3, seq(...exts)),
  );
  const sig = crypto.sign('sha256', tbs, signWith);
  return seq(tbs, seq(oid(ECDSA_SHA256)), encode(0, false, 3, Buffer.concat([Buffer.from([0]), sig])));
}

/** CBOR for maps, arrays, text and bytes: what an attestation object holds. */
function cbor(v) {
  const head = (major, n) =>
    n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  const keys = Object.keys(v);
  return Buffer.concat([head(5, keys.length), ...keys.flatMap((k) => [cbor(k), cbor(v[k])])]);
}

const ec = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const point = (key) => {
  const j = key.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')]);
};

/** What DCAppAttestService.attestKey returns, signed under `root`. */
function attest({ root, appId, challenge, aaguid = 'appattest\0\0\0\0\0\0\0' }) {
  const ca = ec();
  const key = ec();
  const keyId = crypto.createHash('sha256').update(point(key.publicKey)).digest();
  const authData = Buffer.concat([
    crypto.createHash('sha256').update(appId).digest(),
    Buffer.from([0x40]),
    Buffer.alloc(4),
    Buffer.from(aaguid, 'latin1'),
    Buffer.from([0, keyId.length]),
    keyId,
  ]);
  const nonce = crypto
    .createHash('sha256')
    .update(Buffer.concat([authData, crypto.createHash('sha256').update(challenge).digest()]))
    .digest();
  const intermediate = certificate({ subject: 'Test App Attestation CA 1', issuer: root.cn, publicKey: ca.publicKey, signWith: root.privateKey, ca: true });
  const leaf = certificate({
    subject: keyId.toString('hex'),
    issuer: 'Test App Attestation CA 1',
    publicKey: key.publicKey,
    signWith: ca.privateKey,
    extensions: [seq(oid('2a864886f763640802'), octets(seq(ctx(1, octets(nonce)))))],
  });
  const attestation = cbor({ fmt: 'apple-appattest', attStmt: { x5c: [leaf, intermediate], receipt: Buffer.alloc(0) }, authData });
  return { keyId: keyId.toString('base64'), attestation: attestation.toString('base64') };
}

function testRoot(cn = 'Test App Attestation Root CA') {
  const k = ec();
  const der = certificate({ subject: cn, issuer: cn, publicKey: k.publicKey, signWith: k.privateKey, ca: true });
  return { cn, privateKey: k.privateKey, pem: new crypto.X509Certificate(der).toString() };
}

describe('App Attest', () => {
  const APP = 'TEAM123456.dev.example.pdfreader';
  const root = testRoot();

  test('CBOR reads back', () => {
    assert.deepEqual(decodeCbor(cbor({ a: [Buffer.from('x'), 'y'] })), { a: [Buffer.from('x'), 'y'] });
  });

  test('a genuine attestation passes', async () => {
    const challenge = crypto.randomBytes(32).toString('base64');
    const v = appAttestVerifier({ appId: APP, roots: [root.pem] });
    const r = await v.verify({ ...attest({ root, appId: APP, challenge }), challenge });
    assert.deepEqual(r.problems, []);
    assert.equal(r.verdict.environment, 'production');
  });

  test('another root, another challenge, another app, the development environment: refused', async () => {
    const challenge = crypto.randomBytes(32).toString('base64');
    const a = attest({ root: testRoot('Someone Else Root'), appId: 'OTHER.app', challenge, aaguid: 'appattestdevelop' });
    const r = await appAttestVerifier({ appId: APP, roots: [root.pem] }).verify({ ...a, challenge: 'another' });
    assert.deepEqual(r.problems, [
      'chain does not lead to the App Attest root',
      'attestation is not for this challenge',
      'attestation for another app',
      'attestation from the development environment',
    ]);
  });

  test('a key id that is not the attested key: refused', async () => {
    const challenge = crypto.randomBytes(32).toString('base64');
    const a = attest({ root, appId: APP, challenge });
    const r = await appAttestVerifier({ appId: APP, roots: [root.pem] }).verify({ ...a, keyId: crypto.randomBytes(32).toString('base64'), challenge });
    assert.ok(r.problems.includes('attested key is not the key id given'));
  });
});

/* --- registration ---------------------------------------------------------------- */

describe('registration with PLATFORM_INTEGRITY=require', () => {
  const APP = 'TEAM123456.dev.example.pdfreader';
  const PASSWORD = randomId(12);
  const root = testRoot();
  let dir, server, base, store;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-platform-'));
    store = createStore(path.join(dir, 'data'));
    const keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
    const signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
    store.db.users.u1 = { id: 'u1', email: 'reader@example.test', password: hashPassword(PASSWORD) };
    const platformIntegrity = { mode: 'require', verifiers: { appattest: appAttestVerifier({ appId: APP, roots: [root.pem] }) } };
    const app = createApp({ store, keys, signer, attestation: { mode: 'off' }, platformIntegrity, log: () => {} });
    await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('no verdict: refused; an App Attest attestation: registered and recorded', async () => {
    const c = new BookClient(base);
    await c.login('reader@example.test', PASSWORD);
    const body = { name: 'iPhone', signKey: c.keys.signPublic, wrapKey: c.keys.wrapPublic };
    const none = await c.request('POST', '/v1/devices', { json: body, signed: true });
    assert.equal(none.status, 403);
    assert.deepEqual((await none.json()).problems, ['no platform integrity']);

    const { challenge } = await (await c.request('GET', '/v1/attestation/challenge')).json();
    const clientData = `${challenge}|${body.signKey}|${body.wrapKey}`;
    const platform = { kind: 'appattest', challenge, ...attest({ root, appId: APP, challenge: clientData }) };
    const ok = await c.request('POST', '/v1/devices', { json: { ...body, platform }, signed: true });
    assert.equal(ok.status, 201);
    const { deviceId } = await ok.json();
    assert.equal(store.db.devices[deviceId].platform.ok, true);
    // The challenge is spent.
    const again = await c.request('POST', '/v1/devices', { json: { ...body, platform }, signed: true });
    assert.deepEqual((await again.json()).problems, ['unknown or expired challenge']);
  });
});

describe('App Attest with ATTESTATION=require', () => {
  const APP = 'TEAM123456.dev.example.pdfreader';
  const PASSWORD = randomId(12);
  const root = testRoot();
  let dir, server, base, store;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-appattest-'));
    store = createStore(path.join(dir, 'data'));
    const keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
    const signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
    store.db.users.u1 = { id: 'u1', email: 'reader@example.test', password: hashPassword(PASSWORD) };
    const platformIntegrity = { mode: 'log', verifiers: { appattest: appAttestVerifier({ appId: APP, roots: [root.pem] }) } };
    const app = createApp({ store, keys, signer, attestation: { mode: 'require' }, platformIntegrity, log: () => {} });
    await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Registers with an attestation of `clientData(challenge, keys)`; `sent` goes with it. */
  async function register(clientData, { from = root, sent = {}, body: more = {} } = {}) {
    const c = new BookClient(base);
    await c.login('reader@example.test', PASSWORD);
    const { challenge } = await (await c.request('GET', '/v1/attestation/challenge')).json();
    const body = { name: 'iPhone', signKey: c.keys.signPublic, wrapKey: c.keys.wrapPublic, ...more };
    const platform = { kind: 'appattest', challenge, ...attest({ root: from, appId: APP, challenge: clientData(challenge, body) }), ...sent };
    return c.request('POST', '/v1/devices', { json: { ...body, platform }, signed: true });
  }
  const bound = (challenge, b) => `${challenge}|${b.signKey}|${b.wrapKey}`;

  test('an attestation of the keys being registered: registered', async () => {
    const r = await register(bound);
    assert.equal(r.status, 201);
    const device = store.db.devices[(await r.json()).deviceId];
    assert.equal(device.attestation.ok, true);
    assert.equal(device.attestation.by, 'appattest');
  });

  test('an attestation relayed from another iPhone, for other keys: refused', async () => {
    const other = new BookClient(base).keys;
    assert.equal((await register((c, b) => `${c}|${other?.signPublic ?? 'x'}|${b.wrapKey}`)).status, 403);
    assert.equal((await register((c, b) => `${c}|${b.signKey}|x`)).status, 403);
    assert.equal((await register((c) => c)).status, 403);
  });

  test('the client does not choose what is attested', async () => {
    const r = await register(() => 'chosen', { sent: { clientData: 'chosen' } });
    assert.equal(r.status, 403);
  });

  test('another root, or keys that need their own attestation: refused', async () => {
    assert.equal((await register(bound, { from: testRoot('Someone Else Root') })).status, 403);
    const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    assert.equal((await register(bound, { body: { importKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') } })).status, 403);
  });

  test('a failed Android attestation is not excused by App Attest', async () => {
    assert.equal((await register(bound, { body: { attestation: { challenge: 'x', signChain: [], wrapChain: [] } } })).status, 403);
  });
});
