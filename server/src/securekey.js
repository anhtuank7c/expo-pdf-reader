// Android secure key import: the book's content key goes straight into the
// phone's Keystore (TEE), wrapped so that only the Keystore can unwrap it.
// The app never sees the key: it asks the Keystore to decrypt chunks with it.
//
// Format: SecureKeyWrapper (Android KeyStore.WrappedKeyEntry, API 28+), as in
// AOSP's ImportWrappedKeyTest:
//
//   SecureKeyWrapper ::= SEQUENCE {
//     version                INTEGER (0),
//     encryptedTransportKey  OCTET STRING,  -- RSA-OAEP(SHA-256, MGF1-SHA-1) to the device's import key
//     initializationVector   OCTET STRING,  -- 12 bytes
//     keyDescription         SEQUENCE { keyFormat INTEGER (3 = raw), keyParams AuthorizationList },
//     encryptedKey           OCTET STRING,  -- AES-256-GCM(transport key), AAD = DER(keyDescription)
//     tag                    OCTET STRING   -- the 16-byte GCM tag
//   }
//
// Keystores before KeyMint (Android 11 and earlier) only do MGF1 with SHA-1,
// and Node's publicEncrypt ties MGF1 to the OAEP hash: the OAEP encoding is
// therefore done here (RFC 8017, 7.1.1) and the key only applies raw RSA.
import crypto from 'node:crypto';

import { ctx, encode, integer, octets, seq, set } from './der.js';

function mgf1Sha1(seed, length) {
  const out = [];
  let total = 0;
  for (let counter = 0; total < length; counter++) {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter);
    const h = crypto.createHash('sha1').update(seed).update(c).digest();
    out.push(h);
    total += h.length;
  }
  return Buffer.concat(out).subarray(0, length);
}

const xor = (a, b) => Buffer.from(a.map((v, i) => v ^ b[i]));

/** RSA-OAEP with SHA-256 and MGF1-SHA-1, empty label. */
export function oaepSha256Mgf1Sha1(publicKey, message) {
  const k = publicKey.asymmetricKeyDetails.modulusLength / 8;
  const hLen = 32;
  if (message.length > k - 2 * hLen - 2) throw new Error('message too long for OAEP');
  const lHash = crypto.createHash('sha256').digest();
  const db = Buffer.concat([lHash, Buffer.alloc(k - message.length - 2 * hLen - 2), Buffer.from([1]), message]);
  const seed = crypto.randomBytes(hLen);
  const maskedDb = xor(db, mgf1Sha1(seed, k - hLen - 1));
  const maskedSeed = xor(seed, mgf1Sha1(maskedDb, hLen));
  const em = Buffer.concat([Buffer.from([0]), maskedSeed, maskedDb]);
  return crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_NO_PADDING }, em);
}

/** The inverse, for tests: what the Keystore does with the import key. */
export function oaepSha256Mgf1Sha1Decrypt(privateKey, ciphertext) {
  const em = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_NO_PADDING }, ciphertext);
  const hLen = 32;
  const maskedSeed = em.subarray(1, 1 + hLen);
  const maskedDb = em.subarray(1 + hLen);
  const seed = xor(maskedSeed, mgf1Sha1(maskedDb, hLen));
  const db = xor(maskedDb, mgf1Sha1(seed, maskedDb.length));
  const one = db.indexOf(1, hLen);
  return db.subarray(one + 1);
}

// Keymaster tags and values (hardware/interfaces/keymaster/4.0/types.hal).
const KM = { PURPOSE_ENCRYPT: 0, PURPOSE_DECRYPT: 1, ALGORITHM_AES: 32, MODE_GCM: 32, PAD_NONE: 1, KEY_FORMAT_RAW: 3 };
const nullValue = () => encode(0, false, 5, Buffer.alloc(0));

/**
 * The imported key: AES-256, GCM only, no padding, 128-bit tags, encrypt
 * (thumbnails, with an IV the Keystore picks) and decrypt (chunks), usable
 * without user authentication.
 */
export function aesGcmKeyDescription() {
  const authorizationList = seq(
    ctx(1, set(integer(KM.PURPOSE_ENCRYPT), integer(KM.PURPOSE_DECRYPT))),
    ctx(2, integer(KM.ALGORITHM_AES)),
    ctx(3, integer(256)),
    ctx(4, set(integer(KM.MODE_GCM))),
    ctx(6, set(integer(KM.PAD_NONE))),
    ctx(8, integer(128)), // min MAC length
    ctx(503, nullValue()), // no user authentication
  );
  return seq(integer(KM.KEY_FORMAT_RAW), authorizationList);
}

/** SecureKeyWrapper of `contentKey` for the device's import key (base64 DER). */
export function secureKeyWrapper(importKey, contentKey) {
  const transportKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const description = aesGcmKeyDescription();
  const c = crypto.createCipheriv('aes-256-gcm', transportKey, iv);
  c.setAAD(description);
  const encryptedKey = Buffer.concat([c.update(contentKey), c.final()]);
  const tag = c.getAuthTag();
  const wrapper = seq(integer(0), octets(oaepSha256Mgf1Sha1(importKey, transportKey)), octets(iv), description, octets(encryptedKey), octets(tag));
  transportKey.fill(0);
  return wrapper.toString('base64');
}
