// Secure key import: the wrapper must be exactly what Android's Keystore
// unwraps. This test unwraps it the way the Keystore does.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';

import { int, parseOne } from '../src/der.js';
import { aesGcmKeyDescription, oaepSha256Mgf1Sha1, oaepSha256Mgf1Sha1Decrypt, secureKeyWrapper } from '../src/securekey.js';

test('OAEP SHA-256 / MGF1-SHA-1 round trip', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const msg = crypto.randomBytes(32);
  assert.deepEqual(oaepSha256Mgf1Sha1Decrypt(privateKey, oaepSha256Mgf1Sha1(publicKey, msg)), msg);
});

test('SecureKeyWrapper: unwraps to the content key, with the key description as AAD', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const contentKey = crypto.randomBytes(32);
  const der = Buffer.from(secureKeyWrapper(publicKey, contentKey), 'base64');
  const [version, encTransport, iv, description, encKey, tag] = parseOne(der).children;
  assert.equal(int(version), 0);
  const transport = oaepSha256Mgf1Sha1Decrypt(privateKey, encTransport.value);
  const d = crypto.createDecipheriv('aes-256-gcm', transport, iv.value);
  d.setAAD(aesGcmKeyDescription());
  d.setAuthTag(tag.value);
  assert.deepEqual(Buffer.concat([d.update(encKey.value), d.final()]), contentKey);
  // The description carried in the wrapper is the one used as AAD.
  const raw = der.subarray(der.indexOf(aesGcmKeyDescription()), der.indexOf(aesGcmKeyDescription()) + aesGcmKeyDescription().length);
  assert.deepEqual(raw, aesGcmKeyDescription());
  assert.equal(int(description.children[0]), 3); // raw key format
});
