// Platform integrity at device registration: the platform's own verdict on
// the app and the device, on top of key attestation.
//
//   Android: Play Integrity. The app asks Google Play for a token with our
//   challenge as its nonce; we have Google decrypt and verify it
//   (decodeIntegrityToken, with a service account of the app's Google Cloud
//   project) and check: our package, our nonce, recent, the app as installed
//   from Play (PLAY_RECOGNIZED), a device that passes Android's integrity
//   checks (MEETS_DEVICE_INTEGRITY), and optionally a Play-licensed user.
//
//   iOS: App Attest. The app generates a Secure Enclave key with
//   DCAppAttestService and has Apple attest it over
//   sha256(challenge|signKey|wrapKey), the device keys it registers; we
//   verify the attestation offline: the certificate chain up to Apple's App
//   Attest root, the nonce in the leaf, the key id, our app id (team id +
//   bundle id), a counter of 0 and the environment.
//
// Both are configured in index.js (env PLAY_INTEGRITY_*, APP_ATTEST_*), and
// verify() returns { ok, problems, verdict } like verifyAttestation().
import crypto from 'node:crypto';
import fs from 'node:fs';

import { parseOne } from './der.js';

/* --- Play Integrity ----------------------------------------------------------- */

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/**
 * Verifies Play Integrity tokens with Google's decodeIntegrityToken.
 * serviceAccount: the JSON key of a service account of the Cloud project
 * linked to the app in Play Console (client_email, private_key).
 */
export function playIntegrityVerifier({ packageName, serviceAccount, requireLicensed = false, maxAgeMs = 5 * 60_000, fetch = globalThis.fetch, now = Date.now }) {
  let access = null;

  async function accessToken() {
    if (access && access.expiresAt > now() + 60_000) return access.token;
    const iat = Math.floor(now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(
      JSON.stringify({
        iss: serviceAccount.client_email,
        scope: 'https://www.googleapis.com/auth/playintegrity',
        aud: 'https://oauth2.googleapis.com/token',
        iat,
        exp: iat + 3600,
      }),
    );
    const signature = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), serviceAccount.private_key);
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${b64url(signature)}` }),
    });
    if (!res.ok) throw new Error(`Google OAuth: HTTP ${res.status}`);
    const body = await res.json();
    access = { token: body.access_token, expiresAt: now() + body.expires_in * 1000 };
    return access.token;
  }

  /**
   * The nonce the app asks Play for: base64url(SHA-256(challenge|signKey|wrapKey)),
   * the keys as sent. A token is then worth nothing for other keys: a verdict
   * relayed from a genuine phone does not register an emulator's keys.
   */
  const nonceFor = (clientData) => crypto.createHash('sha256').update(String(clientData)).digest('base64url');

  /** Checks a decoded token payload (tokenPayloadExternal) against the nonce of our challenge and the keys. */
  function check(payload, clientData) {
    const problems = [];
    const req = payload.requestDetails ?? {};
    const app = payload.appIntegrity ?? {};
    const device = payload.deviceIntegrity ?? {};
    const account = payload.accountDetails ?? {};
    const strip = (s) => String(s ?? '').replace(/=+$/, '');
    if (req.requestPackageName !== packageName) problems.push(`token for another package (${req.requestPackageName})`);
    if (strip(req.nonce) !== nonceFor(clientData)) problems.push('token for another challenge or other keys');
    if (!(Math.abs(now() - Number(req.timestampMillis)) <= maxAgeMs)) problems.push('token too old');
    if (app.appRecognitionVerdict !== 'PLAY_RECOGNIZED') problems.push(`app not recognized by Play (${app.appRecognitionVerdict ?? 'no verdict'})`);
    if (app.packageName && app.packageName !== packageName) problems.push(`app integrity for another package (${app.packageName})`);
    const verdicts = device.deviceRecognitionVerdict ?? [];
    if (!verdicts.includes('MEETS_DEVICE_INTEGRITY') && !verdicts.includes('MEETS_STRONG_INTEGRITY')) {
      problems.push(`device fails Play integrity (${verdicts.join(', ') || 'no verdict'})`);
    }
    if (requireLicensed && account.appLicensingVerdict !== 'LICENSED') problems.push(`user not licensed by Play (${account.appLicensingVerdict ?? 'no verdict'})`);
    return {
      ok: problems.length === 0,
      problems,
      verdict: { platform: 'play', app: app.appRecognitionVerdict ?? null, device: verdicts, licensing: account.appLicensingVerdict ?? null },
    };
  }

  return {
    kind: 'play',
    check,
    nonceFor,
    // clientData: the server's `${challenge}|${signKey}|${wrapKey}`, never the client's.
    async verify({ token, challenge, clientData = challenge }) {
      if (typeof token !== 'string' || !token) return { ok: false, problems: ['no Play Integrity token'] };
      const res = await fetch(`https://playintegrity.googleapis.com/v1/${encodeURIComponent(packageName)}:decodeIntegrityToken`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ integrity_token: token }),
      });
      if (!res.ok) return { ok: false, problems: [`Play Integrity: HTTP ${res.status}`] };
      return check((await res.json()).tokenPayloadExternal ?? {}, clientData);
    },
  };
}

/* --- App Attest --------------------------------------------------------------- */

/** A minimal CBOR decoder: what an App Attest attestation object holds. */
export function decodeCbor(buf) {
  let i = 0;
  const length = (info) => {
    if (info < 24) return info;
    const n = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
    if (!n) throw new Error('unsupported CBOR length');
    let v = 0;
    for (let k = 0; k < n; k++) v = v * 256 + buf[i++];
    return v;
  };
  const item = () => {
    if (i >= buf.length) throw new Error('truncated CBOR');
    const first = buf[i++];
    const major = first >> 5;
    const info = first & 0x1f;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      throw new Error('unsupported CBOR simple value');
    }
    const n = length(info);
    switch (major) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2:
        if (i + n > buf.length) throw new Error('truncated CBOR');
        return Buffer.from(buf.subarray(i, (i += n)));
      case 3:
        if (i + n > buf.length) throw new Error('truncated CBOR');
        return buf.toString('utf8', i, (i += n));
      case 4:
        return Array.from({ length: n }, item);
      case 5: {
        const m = {};
        for (let k = 0; k < n; k++) {
          const key = item();
          m[key] = item();
        }
        return m;
      }
      default:
        throw new Error('unsupported CBOR type');
    }
  };
  return item();
}

const APP_ATTEST_NONCE_OID = Buffer.from('2a864886f763640802', 'hex'); // 1.2.840.113635.100.8.2
const AAGUID_PRODUCTION = Buffer.from('appattest\0\0\0\0\0\0\0', 'latin1');
const AAGUID_DEVELOPMENT = Buffer.from('appattestdevelop', 'latin1');

function extensionValue(cert, oid) {
  const tbs = parseOne(cert.raw).children[0];
  const extensions = tbs.children.find((c) => c.cls === 2 && c.tag === 3)?.children[0].children ?? [];
  for (const ext of extensions) if (ext.children[0].value.equals(oid)) return parseOne(ext.children.at(-1).value);
  return null;
}

/** The uncompressed EC point of a certificate's key (what a key id hashes). */
function ecPoint(cert) {
  const jwk = cert.publicKey.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
}

/**
 * Verifies App Attest attestations. appId: "<team id>.<bundle id>". roots:
 * PEM certificates trusted as the App Attest root (Apple's, from
 * https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem).
 * environment: 'production' or 'development' (the app's entitlement).
 */
export function appAttestVerifier({ appId, roots, environment = 'production', now = Date.now }) {
  const trusted = roots.map((pem) => new crypto.X509Certificate(pem));
  const rpIdHash = crypto.createHash('sha256').update(appId).digest();

  // clientData: what the app had attested. The server makes it of the challenge and the
  // keys being registered (app.js).
  function verify({ keyId, attestation, challenge, clientData = challenge }) {
    const problems = [];
    let obj;
    try {
      obj = decodeCbor(Buffer.from(String(attestation ?? ''), 'base64'));
    } catch (e) {
      return { ok: false, problems: [`unreadable attestation: ${e.message}`] };
    }
    if (obj?.fmt !== 'apple-appattest') return { ok: false, problems: ['not an App Attest attestation'] };
    const x5c = obj.attStmt?.x5c ?? [];
    const authData = obj.authData;
    if (x5c.length < 2 || !Buffer.isBuffer(authData) || authData.length < 55) return { ok: false, problems: ['incomplete attestation'] };

    // 1. The chain: leaf ← intermediate ← an App Attest root.
    let certs;
    try {
      certs = x5c.map((der) => new crypto.X509Certificate(der));
    } catch {
      return { ok: false, problems: ['unreadable certificate'] };
    }
    const t = now();
    for (const c of certs) if (Date.parse(c.validFrom) > t || Date.parse(c.validTo) < t) problems.push(`certificate outside its validity: ${c.subject}`);
    for (let k = 0; k + 1 < certs.length; k++) if (!certs[k].verify(certs[k + 1].publicKey)) problems.push('broken certificate chain');
    const top = certs.at(-1);
    if (!trusted.some((root) => top.verify(root.publicKey) && top.checkIssued(root))) problems.push('chain does not lead to the App Attest root');

    // 2. The nonce: sha256(authData ‖ sha256(challenge)) in the leaf.
    const clientDataHash = crypto.createHash('sha256').update(String(clientData)).digest();
    const nonce = crypto.createHash('sha256').update(Buffer.concat([authData, clientDataHash])).digest();
    const ext = extensionValue(certs[0], APP_ATTEST_NONCE_OID);
    const inCert = ext?.children?.[0]?.children?.[0]?.value;
    if (!inCert || !Buffer.from(inCert).equals(nonce)) problems.push('attestation is not for this challenge');

    // 3. The key: its id is the hash of the attested public key.
    const id = Buffer.from(String(keyId ?? ''), 'base64');
    if (!crypto.createHash('sha256').update(ecPoint(certs[0])).digest().equals(id)) problems.push('attested key is not the key id given');

    // 4. Authenticator data: our app, a new key, the right environment.
    if (!authData.subarray(0, 32).equals(rpIdHash)) problems.push('attestation for another app');
    if (authData.readUInt32BE(33) !== 0) problems.push('counter is not 0');
    const aaguid = authData.subarray(37, 53);
    const expected = environment === 'development' ? AAGUID_DEVELOPMENT : AAGUID_PRODUCTION;
    if (!aaguid.equals(expected)) problems.push(`attestation from the ${aaguid.equals(AAGUID_DEVELOPMENT) ? 'development' : 'unknown'} environment`);
    const credLen = authData.readUInt16BE(53);
    if (!authData.subarray(55, 55 + credLen).equals(id)) problems.push('credential id is not the key id');

    return {
      ok: problems.length === 0,
      problems,
      verdict: { platform: 'appattest', environment: aaguid.equals(AAGUID_DEVELOPMENT) ? 'development' : 'production' },
      // Kept on the device: later App Attest assertions are verified with it.
      publicKey: certs[0].publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    };
  }

  return { kind: 'appattest', verify: async (input) => verify(input) };
}

/** The verifiers configured by env (index.js); missing ones are left out. */
export function platformIntegrityFromEnv(env = process.env, log = console.log) {
  const verifiers = {};
  if (env.PLAY_INTEGRITY_PACKAGE && env.PLAY_INTEGRITY_SERVICE_ACCOUNT) {
    verifiers.play = playIntegrityVerifier({
      packageName: env.PLAY_INTEGRITY_PACKAGE,
      serviceAccount: JSON.parse(fs.readFileSync(env.PLAY_INTEGRITY_SERVICE_ACCOUNT, 'utf8')),
      requireLicensed: env.PLAY_INTEGRITY_LICENSED === '1',
    });
  }
  if (env.APP_ATTEST_APP_ID && env.APP_ATTEST_ROOT) {
    verifiers.appattest = appAttestVerifier({
      appId: env.APP_ATTEST_APP_ID,
      roots: [fs.readFileSync(env.APP_ATTEST_ROOT, 'utf8')],
      environment: env.APP_ATTEST_ENV ?? 'production',
    });
  }
  const mode = env.PLATFORM_INTEGRITY ?? (Object.keys(verifiers).length ? 'log' : 'off');
  log(`platform integrity: ${mode} (${Object.keys(verifiers).join(', ') || 'none configured'})`);
  return { mode, verifiers };
}
