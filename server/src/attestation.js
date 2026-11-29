// Android key attestation: proof, signed by a chain up to Google, that a key
// was generated inside the phone's secure hardware (TEE or StrongBox), for
// our app, on a device whose bootloader is locked and whose boot was verified.
//
// The app generates its keys with a challenge from the server; the Keystore
// then returns a certificate chain whose leaf carries the key description
// (extension 1.3.6.1.4.1.11129.2.1.17). We check:
//   - every certificate is signed by the next, and the last is a Google root;
//   - no certificate of the chain is revoked (Google's status list);
//   - the leaf's key is the key being registered, the challenge is ours;
//   - security level TEE or StrongBox (not software);
//   - root of trust: bootloader locked, verified boot state "verified";
//   - the app: package name and signing certificate, when configured.
// https://developer.android.com/privacy-and-security/security-key-attestation
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { explicit, int, parseOne } from './der.js';

const ROOT_KEYS = JSON.parse(fs.readFileSync(new URL('./attestation-roots.json', import.meta.url), 'utf8')).map((pem) =>
  new crypto.X509Certificate(pem).publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
);
const KEY_DESCRIPTION_OID = Buffer.from('2b06010401d679020111', 'hex'); // 1.3.6.1.4.1.11129.2.1.17
const STATUS_URL = 'https://android.googleapis.com/attestation/status';

const SECURITY_LEVELS = ['software', 'tee', 'strongbox'];
const BOOT_STATES = ['verified', 'self-signed', 'unverified', 'failed'];

const serial = (hex) => hex.toLowerCase().replace(/^0+/, '');

/**
 * Revoked certificate serials, from data/attestation-status.json. With
 * `refresh`, downloads Google's list first when the copy is older than a day
 * (and keeps the old copy if the download fails).
 */
export async function loadRevocations(dataDir, { refresh = false, log = console.warn } = {}) {
  const file = path.join(dataDir, 'attestation-status.json');
  const stale = !fs.existsSync(file) || Date.now() - fs.statSync(file).mtimeMs > 86_400_000;
  if (refresh && stale) {
    try {
      const res = await fetch(STATUS_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    } catch (e) {
      log(`attestation status list not refreshed: ${e.message}`);
    }
  }
  if (!fs.existsSync(file)) return new Set();
  const entries = JSON.parse(fs.readFileSync(file, 'utf8')).entries ?? {};
  return new Set(Object.keys(entries).map(serial));
}

/** Reads the key description extension of the leaf certificate. */
function keyDescription(cert) {
  const tbs = parseOne(cert.raw).children[0];
  const extensions = tbs.children.find((c) => c.cls === 2 && c.tag === 3)?.children[0].children ?? [];
  for (const ext of extensions) {
    if (ext.children[0].value.equals(KEY_DESCRIPTION_OID)) {
      return parseOne(ext.children.at(-1).value);
    }
  }
  return null;
}

function applicationId(softwareEnforced) {
  const el = explicit(softwareEnforced.children, 709);
  if (!el) return null;
  const [packages, digests] = parseOne(el.value).children;
  return {
    packages: packages.children.map((p) => p.children[0].value.toString('utf8')),
    signatureDigests: digests.children.map((d) => d.value.toString('hex')),
  };
}

/**
 * Checks an attestation chain (base64 DER certificates, leaf first).
 * Returns what it found and the problems; `ok` when there are none.
 */
export function verifyAttestation(chain, { challenge, publicKey, revoked = new Set(), packages = [], signatureDigests = [] }) {
  const problems = [];
  const result = { ok: false, problems };
  let certs;
  try {
    certs = chain.map((b64) => new crypto.X509Certificate(Buffer.from(b64, 'base64')));
  } catch {
    problems.push('unreadable certificate chain');
    return result;
  }
  if (certs.length < 2) {
    problems.push('chain too short');
    return result;
  }

  for (let i = 0; i < certs.length - 1; i++) {
    if (!certs[i].verify(certs[i + 1].publicKey)) problems.push(`certificate ${i} not signed by the next`);
  }
  const root = certs.at(-1);
  const rootKey = root.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  if (!ROOT_KEYS.includes(rootKey)) problems.push('not rooted in a Google attestation root (software or unknown keystore)');
  for (const c of certs) if (revoked.has(serial(c.serialNumber))) problems.push(`certificate ${c.serialNumber} revoked`);

  const leafKey = certs[0].publicKey.export({ format: 'der', type: 'spki' });
  if (!leafKey.equals(Buffer.from(publicKey, 'base64'))) problems.push('attested key is not the key being registered');

  let kd;
  try {
    kd = keyDescription(certs[0]);
  } catch {
    kd = null;
  }
  if (!kd) {
    problems.push('no key description in the leaf certificate');
    return result;
  }
  const [, securityLevel, , , attChallenge, , softwareEnforced, hardwareEnforced] = kd.children;
  result.securityLevel = SECURITY_LEVELS[int(securityLevel)] ?? 'unknown';
  if (result.securityLevel !== 'tee' && result.securityLevel !== 'strongbox') problems.push(`key in ${result.securityLevel}, not in secure hardware`);

  const expected = Buffer.from(challenge, 'base64');
  if (attChallenge.value.length !== expected.length || !crypto.timingSafeEqual(attChallenge.value, expected)) problems.push('challenge mismatch');

  const rot = explicit(hardwareEnforced.children, 704);
  if (rot) {
    result.deviceLocked = rot.children[1].value[0] !== 0;
    result.verifiedBootState = BOOT_STATES[int(rot.children[2])] ?? 'unknown';
    if (!result.deviceLocked) problems.push('bootloader unlocked');
    if (result.verifiedBootState !== 'verified') problems.push(`verified boot state: ${result.verifiedBootState}`);
  } else {
    problems.push('no root of trust');
  }
  const patch = explicit(hardwareEnforced.children, 706);
  if (patch) result.osPatchLevel = int(patch);

  const app = applicationId(softwareEnforced);
  if (app) {
    result.packageName = app.packages[0];
    result.signatureDigests = app.signatureDigests;
  }
  if (packages.length && !app?.packages.some((p) => packages.includes(p))) problems.push(`package ${result.packageName ?? '?'} not allowed`);
  if (signatureDigests.length && !app?.signatureDigests.some((d) => signatureDigests.includes(d))) problems.push('app signing certificate not allowed');

  result.ok = problems.length === 0;
  return result;
}
