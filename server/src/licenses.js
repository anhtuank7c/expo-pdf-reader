// Signed licenses and the rights attached to a book (grants).
//
// A license tells the app what it may do with one book on one device: until
// when, how long offline, whether it may print or copy text, which watermark
// to draw. The server signs it (ECDSA P-256, SHA-256, over canonical JSON),
// so the app can check a stored license offline and a user cannot extend it
// by editing the file. The app gets the public key from GET /v1/license-key
// (in a real app: shipped with the app, so a fake server cannot replace it).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** What a grant allows when the admin does not say otherwise. */
export const DEFAULT_GRANT = {
  /** 'purchase' never ends; 'rental' ends at `expiresAt`. */
  kind: 'purchase',
  expiresAt: null,
  /** Days a license works without reaching the server. */
  offlineDays: 7,
  /** Devices that may hold a live license for this book at once. */
  maxDevices: 3,
  canPrint: false,
  canCopy: false,
  /** Screenshots and screen recording of the reader (Android FLAG_SECURE when false). */
  allowScreenshots: false,
  /** The library may show the first page as the cover, also when screenshots of the book are not allowed. */
  allowCover: false,
  /** Pages may be sent to the AI assistant (they leave the device, through this server, to the model). */
  allowAI: false,
  /** Draw the user's mark on every page. */
  watermark: true,
};

export function normalizeGrant(input = {}, now = Date.now()) {
  const g = { ...DEFAULT_GRANT };
  if (input.kind === 'rental' || input.kind === 'purchase') g.kind = input.kind;
  if (g.kind === 'rental') {
    const end = typeof input.expiresAt === 'string' ? Date.parse(input.expiresAt) : Number(input.expiresAt);
    if (!Number.isFinite(end) || end <= now) throw new Error('a rental needs expiresAt in the future');
    g.expiresAt = end;
  }
  for (const k of ['offlineDays', 'maxDevices']) {
    if (input[k] !== undefined) {
      const v = Number(input[k]);
      if (!Number.isInteger(v) || v < (k === 'offlineDays' ? 0 : 1) || v > 365) throw new Error(`${k} must be an integer`);
      g[k] = v;
    }
  }
  for (const k of ['canPrint', 'canCopy', 'allowScreenshots', 'allowCover', 'allowAI', 'watermark']) if (typeof input[k] === 'boolean') g[k] = input[k];
  return g;
}

/** A grant still in force: not revoked, and for a rental not past its end. */
export const grantActive = (grant, now) =>
  !!grant && !grant.revokedAt && (grant.kind !== 'rental' || grant.expiresAt > now);

/** JSON with sorted keys and no spaces: the same bytes on the server and in the app. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/** "reader@example.test" becomes "re•••@example.test": readable in a leak, not the full address. */
export const maskEmail = (email) => email.replace(/^(.{0,2})[^@]*/, (_, head) => `${head}•••`);

export function licenseSigner({ dataDir, env = process.env, log = console.warn }) {
  let pem = env.LICENSE_SIGNING_KEY;
  if (!pem) {
    const file = path.join(dataDir, 'license-signing-key.pem');
    if (!fs.existsSync(file)) {
      const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      fs.writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
    }
    pem = fs.readFileSync(file, 'utf8');
    log(`WARNING: license signing key read from ${file}. Use LICENSE_SIGNING_KEY (or a KMS) outside the demo.`);
  }
  const privateKey = crypto.createPrivateKey(pem);
  const publicKey = crypto.createPublicKey(privateKey);
  return {
    /** X.509 SubjectPublicKeyInfo, base64. */
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    sign(document) {
      return crypto
        .sign('sha256', Buffer.from(canonicalJson(document)), { key: privateKey, dsaEncoding: 'der' })
        .toString('base64');
    },
    verify(document, signature) {
      return crypto.verify(
        'sha256',
        Buffer.from(canonicalJson(document)),
        { key: publicKey, dsaEncoding: 'der' },
        Buffer.from(signature, 'base64'),
      );
    },
  };
}
