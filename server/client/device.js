// Reference client: what the app does, in Node. The phone keeps both private
// keys in its secure hardware (Android Keystore, iOS Secure Enclave); here
// they are plain Node keys, so the demo and the tests can play the device.
import crypto from 'node:crypto';

import { canonicalRequest, openChunk, randomId } from '../src/crypto.js';

export function createDeviceKeys() {
  const sign = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const wrap = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    sign,
    wrap,
    // What a phone sends: X.509 SubjectPublicKeyInfo, base64.
    signPublic: sign.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    wrapPublic: wrap.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  };
}

export class BookClient {
  constructor(baseUrl, keys = createDeviceKeys()) {
    this.baseUrl = baseUrl;
    this.keys = keys;
    this.token = null;
    this.deviceId = null;
    this.licenses = new Map();
  }

  /** Builds the headers of a signed request (and returns them for replay tests). */
  sign(method, path, { body, licenseId } = {}) {
    const timestamp = Date.now();
    const nonce = randomId(16);
    const message = canonicalRequest({ method, path, timestamp, nonce, licenseId, body: body ? Buffer.from(body) : undefined });
    const signature = crypto.sign('sha256', Buffer.from(message), { key: this.keys.sign.privateKey, dsaEncoding: 'der' });
    return {
      ...(this.deviceId ? { 'X-Device-Id': this.deviceId } : {}),
      ...(licenseId ? { 'X-License-Id': licenseId } : {}),
      'X-Timestamp': String(timestamp),
      'X-Nonce': nonce,
      'X-Signature': signature.toString('base64'),
    };
  }

  async request(method, path, { json, signed = false, licenseId, headers = {} } = {}) {
    // Adding or removing a device takes the password again (a session alone
    // is not enough): the one this client signed in with.
    if (this.password && /^\/v1\/devices(\/|$)/.test(path) && (method === 'POST' || method === 'DELETE') && json?.password === undefined) {
      json = { ...json, password: this.password };
    }
    const body = json === undefined ? undefined : JSON.stringify(json);
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(signed ? this.sign(method, path, { body, licenseId }) : {}),
        ...headers,
      },
      body,
    });
    return res;
  }

  async login(email, password) {
    const res = await this.request('POST', '/v1/auth/login', { json: { email, password } });
    if (!res.ok) throw new Error(`login: HTTP ${res.status}`);
    this.token = (await res.json()).token;
    this.password = password;
  }

  async register(name = 'Node device') {
    const res = await this.request('POST', '/v1/devices', {
      json: { name, signKey: this.keys.signPublic, wrapKey: this.keys.wrapPublic },
      signed: true,
    });
    if (!res.ok) throw new Error(`register: HTTP ${res.status} ${await res.text()}`);
    this.deviceId = (await res.json()).deviceId;
  }

  async books() {
    const res = await this.request('GET', '/v1/books');
    if (!res.ok) throw new Error(`books: HTTP ${res.status}`);
    return res.json();
  }

  async license(bookId) {
    const res = await this.request('POST', `/v1/books/${bookId}/license`, { signed: true });
    if (!res.ok) throw new Error(`license: HTTP ${res.status}`);
    const l = await res.json();
    // On the phone the RSA private key stays in the Keystore and only the
    // unwrapped AES key reaches the app, which keeps it in memory (and on
    // disk only encrypted with a Keystore key). This demo unwraps in Node.
    l.contentKey = l.wrappedKey
      ? crypto.privateDecrypt(
          { key: this.keys.wrap.privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
          Buffer.from(l.wrappedKey, 'base64'),
        )
      : null;
    l.nonce = Buffer.from(l.noncePrefix, 'base64');
    this.licenses.set(bookId, l);
    return l;
  }

  /** Sealed chunks [from, from + count) as they come from the server. */
  async sealedChunks(bookId, from, count) {
    const l = this.licenses.get(bookId);
    const res = await this.request('GET', `/v1/books/${bookId}/chunks?from=${from}&count=${count}`, { signed: true, licenseId: l.licenseId });
    if (!res.ok) throw Object.assign(new Error(`chunks: HTTP ${res.status}`), { status: res.status });
    return Buffer.from(await res.arrayBuffer());
  }

  /** Plain bytes [offset, offset + length) of the PDF: what PDFium asks for. */
  async read(bookId, offset, length) {
    const l = this.licenses.get(bookId);
    const first = Math.floor(offset / l.chunkSize);
    const last = Math.floor((Math.min(offset + length, l.fileSize) - 1) / l.chunkSize);
    const parts = [];
    for (let from = first; from <= last; from += 8) {
      const count = Math.min(8, last - from + 1);
      const sealed = await this.sealedChunks(bookId, from, count);
      for (let i = 0; i < count; i++) {
        const piece = sealed.subarray(i * l.sealedChunkSize, (i + 1) * l.sealedChunkSize);
        parts.push(openChunk(l.contentKey, l.nonce, bookId, from + i, piece));
      }
    }
    const plain = Buffer.concat(parts);
    const start = offset - first * l.chunkSize;
    return plain.subarray(start, start + length);
  }
}
