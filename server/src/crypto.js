// Cryptography of the sample server. Node's built-in `crypto` only.
//
// Book encryption (once, at ingestion):
//   The PDF is cut into CHUNK_SIZE plaintext chunks. Chunk i is sealed with
//   AES-256-GCM under the book's content key, nonce = noncePrefix(4) || i(8),
//   AAD = "<bookId>:<i>" so a chunk cannot be moved to another position or
//   another book. Stored back to back: chunk i starts at i * (CHUNK_SIZE + 16).
//
// Device keys (generated on the phone, never leave its secure hardware):
//   signKey  ECDSA P-256, signs every request (SHA256withECDSA, DER).
//   wrapKey  RSA 2048, the content key reaches the device encrypted to it
//            (RSA-OAEP, SHA-1 and MGF1-SHA-1: the only combination that every
//            Android Keystore version supports).
import crypto from 'node:crypto';

export const CHUNK_SIZE = 256 * 1024;
export const TAG_SIZE = 16;
export const SEALED_CHUNK_SIZE = CHUNK_SIZE + TAG_SIZE;

export const randomId = (bytes = 16) => crypto.randomBytes(bytes).toString('base64url');

/* --- book chunks --------------------------------------------------------- */

function nonce(prefix, index) {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0, 0, 4);
  n.writeBigUInt64BE(BigInt(index), 4);
  return n;
}

const aad = (bookId, index) => Buffer.from(`${bookId}:${index}`);

export function sealChunk(key, noncePrefix, bookId, index, plain) {
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce(noncePrefix, index));
  c.setAAD(aad(bookId, index));
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

/** Throws when the chunk was modified, moved or belongs to another book. */
export function openChunk(key, noncePrefix, bookId, index, sealed) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(noncePrefix, index));
  d.setAAD(aad(bookId, index));
  d.setAuthTag(sealed.subarray(sealed.length - TAG_SIZE));
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG_SIZE)), d.final()]);
}

/* --- device keys ---------------------------------------------------------- */

/**
 * Public key from what a device sends, base64: an X.509 SubjectPublicKeyInfo
 * (Android `PublicKey.getEncoded()`), or for P-256 the raw 65-byte point
 * 04||x||y (iOS `SecKeyCopyExternalRepresentation`).
 */
export function importPublicKey(base64) {
  const der = Buffer.from(base64, 'base64');
  if (der.length === 65 && der[0] === 4) {
    return crypto.createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: der.subarray(1, 33).toString('base64url'), y: der.subarray(33).toString('base64url') },
      format: 'jwk',
    });
  }
  return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
}

export function checkSignKey(key) {
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('signKey must be an ECDSA P-256 key');
  }
}

export function checkWrapKey(key) {
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error('wrapKey must be an RSA key of at least 2048 bits');
  }
}

export const wrapContentKey = (wrapKey, contentKey) =>
  crypto.publicEncrypt({ key: wrapKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' }, contentKey);

/* --- request signatures --------------------------------------------------- */

/**
 * What the device signs: method, path with query, timestamp (ms), a random
 * nonce, the license and the SHA-256 of the body. Any change to one of them
 * breaks the signature.
 */
export const canonicalRequest = ({ method, path, timestamp, nonce, licenseId, body }) =>
  [method.toUpperCase(), path, String(timestamp), nonce, licenseId ?? '', sha256Hex(body ?? Buffer.alloc(0))].join('\n');

export const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');

export function verifySignature(signKey, message, signatureBase64) {
  try {
    return crypto.verify('sha256', Buffer.from(message), { key: signKey, dsaEncoding: 'der' }, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

/* --- passwords ------------------------------------------------------------ */

export function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(password, salt, 32);
  return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`;
}

/**
 * Async: scrypt takes ~50 ms of CPU, which the sync version spent on the
 * event loop, so a handful of login attempts a second stalled every request.
 * `stored` null (no such user) still does the work, against a dummy hash, so
 * the time taken does not tell which emails have an account.
 */
export async function checkPassword(password, stored) {
  const [, salt, hash] = (stored ?? DUMMY_HASH).split(':');
  const expected = Buffer.from(hash, 'base64');
  const actual = await scryptAsync(String(password), Buffer.from(salt, 'base64'), expected.length);
  return stored != null && crypto.timingSafeEqual(actual, expected);
}

const scryptAsync = (password, salt, length) =>
  new Promise((resolve, reject) => crypto.scrypt(password, salt, length, (e, key) => (e ? reject(e) : resolve(key))));
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('base64'));
