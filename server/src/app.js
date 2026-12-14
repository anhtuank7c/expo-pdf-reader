// The secure book API.
//
//   POST   /v1/auth/login                 email + password → session token
//   POST   /v1/auth/device                a new session for a registered device (signed, no password)
//   POST   /v1/auth/logout
//   GET    /v1/attestation/challenge      a one-time challenge for key attestation
//   POST   /v1/devices                    register the device's public keys (signed, attested, with the password again)
//   DELETE /v1/devices/:id                revoke a device (password, or signed by another device of the user)
//   GET    /v1/license-key                public key that signs licenses (ECDSA P-256)
//   GET    /v1/books                      books the user may read, with their rights
//   POST   /v1/books/:id/license          signed license: rights, watermark, content key wrapped to the device
//   GET    /v1/licenses/:id               is this license still in force (signed)
//   POST   /v1/ai/ask                     the reading assistant: summaries and questions about pages (Claude)
//   POST   /v1/links/check                is a link safe to open (block list, Google Safe Browsing)
//   POST   /v1/annotations/sync           back up highlights, notes, handwriting, bookmarks, progress
//   GET    /v1/books/:id/chunks?from&count  sealed chunks (signed, licensed)
//
// "Signed" requests carry, besides `Authorization: Bearer <session>`:
//   X-Device-Id, X-Timestamp (ms), X-Nonce, X-Signature, and X-License-Id for chunks.
// A stolen session token or a copied URL is useless without the device's
// private key, which never leaves the phone's secure hardware.
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pipeline } from 'node:stream';

import {
  CHUNK_SIZE,
  SEALED_CHUNK_SIZE,
  canonicalRequest,
  checkPassword,
  checkSignKey,
  checkWrapKey,
  importPublicKey,
  randomId,
  verifySignature,
  wrapContentKey,
} from './crypto.js';
import { adminRouter } from './admin.js';
import { verifyAttestation } from './attestation.js';
import { mountAI } from './ai.js';
import { mountAnnotations } from './annotations.js';
import { mountLinks } from './links.js';
import { grantActive, maskEmail } from './licenses.js';
import { secureKeyWrapper } from './securekey.js';
import { activeFeatures, entitlementDocument } from './subscriptions.js';

export const DEFAULT_LIMITS = {
  sessionMs: 60 * 60 * 1000,
  /** A license with offlineDays = 0 still lasts this long (it is renewed online). */
  onlineLicenseMs: 60 * 60 * 1000,
  clockSkewMs: 60 * 1000,
  maxDevices: 3,
  maxChunksPerRequest: 8,
  /**
   * Token bucket per user (all their devices), in chunks (256 KiB): 32 MB at once, 4 MB/s
   * after that. A scanned page is about 1 MB, so fast scrolling fits; the
   * daily quota below is what stops scraping.
   */
  burstChunks: 128,
  chunksPerSecond: 16,
  /** Chunks per user and book per day, as a multiple of the book's size: each of
   *  the 3 devices may fetch the whole book once (their caches are separate). */
  dailyBookFraction: 3,
  /**
   * Wrong passwords before a wait, per email (and per user for the password
   * asked again) and per address, in this window. Locking an email out is
   * the price: someone can make its owner wait, never guess the password.
   */
  passwordFailures: 5,
  addressFailures: 30,
  failureWindowMs: 15 * 60 * 1000,
  /** Sessions and unanswered challenges kept per user; the oldest go first. */
  maxSessionsPerUser: 20,
  maxChallengesPerUser: 8,
  /** Annotation backup kept per user (annotations.js). */
  annotationBytesPerUser: 64 * 1024 * 1024,
  /** Offline lease of a subscription entitlement token (subscriptions.js), re-fetched online. */
  entitlementMs: 7 * 24 * 60 * 60 * 1000,
};

/**
 * `keys`: the master key provider (keys.js). `signer`: signs licenses
 * (licenses.js). Both are required: there is no unprotected mode.
 */
/**
 * `attestation.mode`: 'off', 'log' (check, record, alert, but serve) or
 * 'require' (refuse devices that fail: emulators, unlocked bootloaders,
 * software keystores, other apps). `revoked`, `packages` and
 * `signatureDigests` go to verifyAttestation (attestation.js).
 * `requireKeyImport`: an Android device must have a Keystore import key.
 */
export function createApp({
  store,
  keys,
  signer,
  adminTokens = [],
  attestation = { mode: 'log' },
  /** 'log' (record and alert) or 'require' (no license while a debugger or hooking tool runs). */
  integrityMode = 'log',
  /**
   * Paid feature gate (subscriptions.js): 'off' (every account may use DRM, as
   * before — the demo and tests) or 'require' (DRM needs an active `drm`
   * subscription). Production runs 'require'.
   */
  subscriptionMode = 'off',
  /**
   * Play Integrity / App Attest at registration (platform-integrity.js):
   * { mode: off|log|require, verifiers: { play?, appattest? } }.
   */
  platformIntegrity = { mode: 'off', verifiers: {} },
  /** The reading assistant (ai.js): { client (Anthropic), model?, effort?, dailyLimit? }, or null. */
  ai = null,
  /** Google Safe Browsing API key for /v1/links/check (links.js); none: block list only. */
  safeBrowsingKey = null,
  /** fetch used for Safe Browsing (tests replace it). */
  linksFetch = globalThis.fetch,
  /**
   * Express `trust proxy`: behind a proxy, the hops to trust for the client's
   * address (X-Forwarded-For). Otherwise every client has the proxy's address
   * and the per-address login limit would hold them all up together.
   */
  trustProxy = false,
  /** More routes, mounted before the final 404 and error handlers. */
  extraRoutes = () => {},
  now = () => Date.now(),
  limits = {},
  log = console.log,
} = {}) {
  if (!keys || !signer) throw new Error('createApp needs keys and signer');
  const L = { ...DEFAULT_LIMITS, ...limits };
  const { db } = store;
  const sessions = new Map(); // sha256(token) → { userId, expiresAt }
  const seenNonces = new Map(); // `${deviceId}:${nonce}` → expiry
  // Per user, not per device: a new registration (or another of the user's
  // devices) does not start a fresh bucket or quota.
  const buckets = new Map(); // userId → { tokens, at }
  const daily = new Map(); // `${day}:${userId}:${bookId}` → chunks
  const challenges = new Map(); // challenge → { userId, expiresAt }
  const failures = new Map(); // `email:…` | `user:…` | `ip:…` → { count, resetAt }
  // Per user, oldest first: no one fills the server's memory by logging in in a loop.
  const sessionsOf = new Map(); // userId → [tokenKey]
  const challengesOf = new Map(); // userId → [challenge]
  const attestMode = attestation.mode ?? 'log';

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  // Keep the raw body: its hash is part of the signature.
  const smallJson = express.json({ limit: '64kb', verify: (req, _res, buf) => (req.rawBody = buf) });
  // The annotation backup parses its own (larger) bodies.
  app.use((req, res, next) => (req.path === '/v1/annotations/sync' || req.path === '/v1/ai/ask' ? next() : smallJson(req, res, next)));

  const deny = (res, reason, status = 401, code) => {
    // One answer for every failed check, the reason only in the server log.
    log(`deny ${status}: ${reason}`);
    return res.status(status).json({ error: code ?? (status === 429 ? 'rate_limited' : 'unauthorized') });
  };
  const tokenKey = (t) => crypto.createHash('sha256').update(t).digest('hex');

  const admin = adminTokens.length ? adminRouter({ store, keys, tokens: adminTokens, now, log }) : null;
  if (admin) app.use('/admin', admin);

  /**
   * Tampering signals from the app (IntegrityCheck.kt), in the signed body of
   * license requests and license checks: recorded on the device, alerted,
   * and in require mode a debugger or hooking tool gets a 403. True when the
   * request was refused (the response is sent).
   */
  const refuseTampering = (req, res, bookId) => {
    const signals = req.body?.integrity && typeof req.body.integrity === 'object' ? req.body.integrity : {};
    const flags = Object.keys(signals).filter((k) => signals[k] === true).sort();
    req.device.integrity = { flags, at: now() };
    store.save();
    if (flags.length) store.alert({ type: 'integrity', userId: req.userId, deviceId: req.device.id, bookId, flags });
    const hooking = flags.filter((f) => ['debugger', 'traced', 'frida', 'xposed'].includes(f));
    if (integrityMode === 'require' && hooking.length) {
      res.status(403).json({ error: 'tampering_detected', flags: hooking });
      return true;
    }
    return false;
  };

  /** Refuses (require mode) or records (log mode) a device that failed attestation. */
  const untrusted = (device) =>
    (attestMode === 'require' && device.attestation?.ok !== true) ||
    (platformIntegrity.mode === 'require' && device.platform?.ok !== true);

  /* --- session --------------------------------------------------------- */
  const requireSession = (req, res, next) => {
    const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
    const s = m && sessions.get(tokenKey(m[1]));
    if (!s || s.expiresAt < now()) return deny(res, 'no or expired session');
    req.userId = s.userId;
    next();
  };

  /* --- device signature -------------------------------------------------- */
  // `keyFrom(req)` returns the ECDSA key to check with: the registered
  // device's, or for registration the key being registered (proof that the
  // caller holds its private half).
  const keyId = (key) => crypto.createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('base64url').slice(0, 22);
  const verifyRequest = (req, signKey) => {
    const timestamp = Number(req.get('x-timestamp'));
    const nonce = req.get('x-nonce') ?? '';
    const signature = req.get('x-signature') ?? '';
    // Nonces are remembered per key, not per X-Device-Id (which is not signed):
    // a registration replayed under another device id is still a replay.
    const deviceRef = keyId(signKey);
    if (!Number.isFinite(timestamp) || Math.abs(now() - timestamp) > L.clockSkewMs) return 'timestamp outside the window';
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) return 'bad nonce';
    const seenKey = `${deviceRef}:${nonce}`;
    if (seenNonces.has(seenKey)) return 'replayed nonce';
    const message = canonicalRequest({
      method: req.method,
      path: req.originalUrl,
      timestamp,
      nonce,
      licenseId: req.get('x-license-id'),
      body: req.rawBody,
    });
    if (!verifySignature(signKey, message, signature)) return 'bad signature';
    seenNonces.set(seenKey, now() + 2 * L.clockSkewMs);
    return null;
  };
  // Everything kept in memory ends: expired entries go, and so do the
  // per-user lists, buckets back to full and other days' quotas.
  setInterval(() => {
    const t = now();
    const today = new Date(t).toISOString().slice(0, 10);
    for (const [k, exp] of seenNonces) if (exp < t) seenNonces.delete(k);
    for (const [k, s] of sessions) if (s.expiresAt < t) sessions.delete(k);
    for (const [k, c] of challenges) if (c.expiresAt < t) challenges.delete(k);
    for (const [k, f] of failures) if (f.resetAt < t) failures.delete(k);
    for (const [k, b] of buckets) if (b.tokens + ((t - b.at) / 1000) * L.chunksPerSecond >= L.burstChunks) buckets.delete(k);
    for (const k of daily.keys()) if (!k.startsWith(today)) daily.delete(k);
    for (const [index, live] of [[sessionsOf, sessions], [challengesOf, challenges]]) {
      for (const [userId, list] of index) {
        const kept = list.filter((k) => live.has(k));
        if (kept.length) index.set(userId, kept);
        else index.delete(userId);
      }
    }
  }, 30_000).unref();

  /** Adds `key` to the user's list in `index`, dropping the oldest beyond `max` from `map`. */
  const keepLatest = (index, map, userId, key, max) => {
    const list = (index.get(userId) ?? []).filter((k) => map.has(k));
    list.push(key);
    while (list.length > max) map.delete(list.shift());
    index.set(userId, list);
  };
  const newSession = (userId) => {
    const token = randomId(32);
    const expiresAt = now() + L.sessionMs;
    sessions.set(tokenKey(token), { userId, expiresAt });
    keepLatest(sessionsOf, sessions, userId, tokenKey(token), L.maxSessionsPerUser);
    return { token, expiresAt };
  };

  /* --- password attempts ------------------------------------------------------ */
  // `keys`: [[key, max]]. Milliseconds to wait, 0 when a try is allowed.
  const waitBeforeTrying = (keys) => {
    let wait = 0;
    for (const [k, max] of keys) {
      const f = failures.get(k);
      if (f && f.resetAt > now() && f.count >= max) wait = Math.max(wait, f.resetAt - now());
    }
    return wait;
  };
  const failedTry = (keys) => {
    for (const [k] of keys) {
      const f = failures.get(k);
      if (!f || f.resetAt <= now()) failures.set(k, { count: 1, resetAt: now() + L.failureWindowMs });
      else f.count++;
    }
  };
  const tooManyTries = (res, wait) => {
    res.set('Retry-After', String(Math.ceil(wait / 1000)));
    return res.status(429).json({ error: 'too_many_attempts' });
  };

  const requireDevice = (req, res, next) => {
    const device = db.devices[req.get('x-device-id') ?? ''];
    if (!device || device.revokedAt || device.userId !== req.userId) return deny(res, 'unknown or revoked device');
    const problem = verifyRequest(req, importPublicKey(device.signKey));
    if (problem) return deny(res, problem);
    req.device = device;
    next();
  };

  /* --- rate limits --------------------------------------------------------- */
  const take = (userId, chunks) => {
    const t = now();
    const b = buckets.get(userId) ?? { tokens: L.burstChunks, at: t };
    b.tokens = Math.min(L.burstChunks, b.tokens + ((t - b.at) / 1000) * L.chunksPerSecond);
    b.at = t;
    buckets.set(userId, b);
    if (b.tokens < chunks) return Math.ceil(((chunks - b.tokens) / L.chunksPerSecond) * 1000);
    b.tokens -= chunks;
    return 0;
  };

  /* --- routes ---------------------------------------------------------------- */
  app.post('/v1/auth/login', async (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || email.length > 254 || typeof password !== 'string' || password.length > 1024) {
      return deny(res, 'login: no email or password');
    }
    const keys = [
      [`email:${email.toLowerCase()}`, L.passwordFailures],
      [`ip:${req.ip}`, L.addressFailures],
    ];
    const wait = waitBeforeTrying(keys);
    if (wait) {
      log(`login refused for ${maskEmail(email)}: too many attempts`);
      return tooManyTries(res, wait);
    }
    const user = store.userByEmail(email);
    // Same work with or without an account: the time does not tell.
    if (!(await checkPassword(password, user?.password ?? null))) {
      failedTry(keys);
      return deny(res, `login failed for ${maskEmail(email)}`);
    }
    failures.delete(keys[0][0]);
    res.json(newSession(user.id));
  });

  // A registered, non-revoked device gets a new session by signing with its
  // key: the app never stores the password, and a session that expired (or a
  // server restart) does not log the reader out.
  app.post('/v1/auth/device', (req, res) => {
    const device = db.devices[req.get('x-device-id') ?? ''];
    if (!device || device.revokedAt) return deny(res, 'device session: unknown or revoked device');
    const problem = verifyRequest(req, importPublicKey(device.signKey));
    if (problem) return deny(res, `device session: ${problem}`);
    res.json(newSession(device.userId));
  });

  app.post('/v1/auth/logout', requireSession, (req, res) => {
    const m = /^Bearer (.+)$/.exec(req.get('authorization'));
    sessions.delete(tokenKey(m[1]));
    res.sendStatus(204);
  });

  app.get('/v1/attestation/challenge', requireSession, (req, res) => {
    const challenge = crypto.randomBytes(32).toString('base64');
    challenges.set(challenge, { userId: req.userId, expiresAt: now() + 5 * 60_000 });
    keepLatest(challengesOf, challenges, req.userId, challenge, L.maxChallengesPerUser);
    res.json({ challenge, mode: attestMode, platform: platformIntegrity.mode });
  });

  // Adding or removing a device takes the password again: a stolen session
  // alone must not register the thief's keys (and so get the book's key
  // wrapped for them), nor revoke the owner's phone to make room.
  // Counted like logins: a stolen session does not get to guess the password here.
  // 'ok', 'wrong' or the milliseconds to wait.
  const passwordAgain = async (req) => {
    const user = Object.hasOwn(db.users, req.userId) ? db.users[req.userId] : null;
    const password = req.body?.password;
    if (!user || typeof password !== 'string' || password.length > 1024) return 'wrong';
    const keys = [[`user:${user.id}`, L.passwordFailures]];
    const wait = waitBeforeTrying(keys);
    if (wait) return wait;
    if (await checkPassword(password, user.password)) return 'ok';
    failedTry(keys);
    return 'wrong';
  };

  app.post('/v1/devices', requireSession, async (req, res) => {
    const again = await passwordAgain(req);
    if (typeof again === 'number') return tooManyTries(res, again);
    if (again !== 'ok') {
      store.alert({ type: 'device_without_password', userId: req.userId });
      return res.status(403).json({ error: 'password_required' });
    }
    // importKey (optional, Android 9+): an RSA key for secure key import, so
    // content keys go into the Keystore without ever being in the app.
    const { name, signKey, wrapKey, importKey, attestation: att } = req.body ?? {};
    let sign, wrap;
    try {
      sign = importPublicKey(signKey);
      wrap = importPublicKey(wrapKey);
      checkSignKey(sign);
      checkWrapKey(wrap);
      if (importKey) checkWrapKey(importPublicKey(importKey));
    } catch (e) {
      return res.status(400).json({ error: 'bad_keys', message: e.message });
    }
    const problem = verifyRequest(req, sign);
    if (problem) return deny(res, `device registration: ${problem}`);
    // Play Integrity or App Attest: { kind: "play", challenge, token } or
    // { kind: "appattest", challenge, keyId, attestation }. Checked before key
    // attestation, which may use (and so consume) the same challenge.
    let platform = null;
    if (platformIntegrity.mode !== 'off') {
      const p = req.body?.platform;
      const c = p?.challenge && challenges.get(p.challenge);
      const verifier = p && platformIntegrity.verifiers[p.kind];
      if (!p) platform = { ok: false, problems: ['no platform integrity'] };
      else if (!c || c.userId !== req.userId || c.expiresAt < now()) platform = { ok: false, problems: ['unknown or expired challenge'] };
      else if (p.error && !p.token && !p.attestation) platform = { ok: false, problems: [`the app got no verdict: ${String(p.error).slice(0, 200)}`] };
      else if (!verifier) platform = { ok: false, problems: [`${p.kind} is not configured on this server`] };
      else {
        try {
          // App Attest signs the keys too: an attestation of one iPhone must
          // not register the keys of another device. Ours, never the client's.
          platform = await verifier.verify({ ...p, clientData: `${p.challenge}|${signKey}|${wrapKey}` });
        } catch (e) {
          platform = { ok: false, problems: [`${p.kind}: ${e.message}`] };
        }
      }
      if (p?.challenge && p.challenge !== att?.challenge) challenges.delete(p.challenge);
      platform.checkedAt = now();
      if (!platform.ok) store.alert({ type: 'platform_integrity_failed', userId: req.userId, mode: platformIntegrity.mode, problems: platform.problems });
      if (!platform.ok && platformIntegrity.mode === 'require') {
        return res.status(403).json({ error: 'device_not_trusted', problems: platform.problems });
      }
    }
    // Key attestation: both keys generated in secure hardware, with our
    // challenge, by our app, on a locked and verified device.
    let checked = null;
    if (attestMode !== 'off') {
      const c = att && challenges.get(att.challenge);
      if (att) challenges.delete(att.challenge);
      // iOS has no key attestation: an App Attest attestation over these keys
      // takes its place. It vouches for the app, not for where the keys are kept.
      if (!att && !importKey && platform?.ok && platform.verdict?.platform === 'appattest') {
        checked = { ok: true, problems: [], by: 'appattest' };
      } else if (!att || !c || c.userId !== req.userId || c.expiresAt < now()) {
        checked = { ok: false, problems: [att ? 'unknown or expired challenge' : 'no attestation'] };
      } else {
        const opts = { challenge: att.challenge, revoked: attestation.revoked, packages: attestation.packages, signatureDigests: attestation.signatureDigests };
        const sign = verifyAttestation(att.signChain ?? [], { ...opts, publicKey: signKey });
        const wrap = verifyAttestation(att.wrapChain ?? [], { ...opts, publicKey: wrapKey });
        // Without an import key, content keys come wrapped to the RSA key and
        // are unwrapped into the app's memory: a policy may refuse that.
        const imp = importKey
          ? verifyAttestation(att.importChain ?? [], { ...opts, publicKey: importKey })
          : { ok: !attestation.requireKeyImport, problems: attestation.requireKeyImport ? ['missing: content keys would be unwrapped in app memory'] : [] };
        checked = {
          ...sign,
          ok: sign.ok && wrap.ok && imp.ok,
          problems: [...sign.problems, ...wrap.problems.map((p) => `wrap key: ${p}`), ...imp.problems.map((p) => `import key: ${p}`)],
        };
      }
      checked.checkedAt = now();
      if (!checked.ok) store.alert({ type: 'attestation_failed', userId: req.userId, mode: attestMode, problems: checked.problems });
      if (!checked.ok && attestMode === 'require') {
        return res.status(403).json({ error: 'device_not_trusted', problems: checked.problems });
      }
    }
    // `replaces`: this user's device whose keys these take the place of. It
    // stays until the new one is accepted, then is revoked with it: a phone
    // whose registration fails keeps what it had.
    const old = typeof req.body?.replaces === 'string' ? db.devices[req.body.replaces] : null;
    const replaced = old && old.userId === req.userId && !old.revokedAt ? old : null;
    if (store.devicesOf(req.userId).filter((d) => d !== replaced).length >= L.maxDevices) {
      return res.status(409).json({ error: 'too_many_devices', max: L.maxDevices });
    }
    const id = randomId();
    db.devices[id] = { id, userId: req.userId, name: String(name ?? 'device').slice(0, 64), signKey, wrapKey, importKey: importKey ?? null, createdAt: now(), attestation: checked, platform };
    if (replaced) {
      replaced.revokedAt = now();
      for (const l of Object.values(db.licenses)) if (l.deviceId === replaced.id && !l.revokedAt) l.revokedAt = now();
    }
    store.save();
    log(`device ${id} registered for ${req.userId}${replaced ? `, in place of ${replaced.id}` : ''}`);
    res.status(201).json({ deviceId: id, replaced: Boolean(replaced) });
  });

  // Revoking: with the password, or signed by another of this user's devices
  // (a phone that replaced the one revoked).
  app.delete('/v1/devices/:id', requireSession, async (req, res) => {
    const signer = Object.hasOwn(db.devices, req.get('x-device-id') ?? '') ? db.devices[req.get('x-device-id')] : null;
    const bySigner = signer && !signer.revokedAt && signer.userId === req.userId && !verifyRequest(req, importPublicKey(signer.signKey));
    if (!bySigner) {
      const again = await passwordAgain(req);
      if (typeof again === 'number') return tooManyTries(res, again);
      if (again !== 'ok') return res.status(403).json({ error: 'password_required' });
    }
    const device = Object.hasOwn(db.devices, req.params.id) ? db.devices[req.params.id] : null;
    if (!device || device.userId !== req.userId) return res.sendStatus(404);
    device.revokedAt = now();
    for (const l of Object.values(db.licenses)) if (l.deviceId === device.id) l.revokedAt = now();
    store.save();
    res.sendStatus(204);
  });

  app.get('/v1/license-key', (_req, res) => {
    res.json({ algorithm: 'ECDSA P-256 SHA-256 over canonical JSON (sorted keys)', publicKey: signer.publicKey });
  });

  /**
   * In 'require' mode, refuses an account without an active paid `feature`
   * (subscriptions.js). Returns true when refused (the response is sent). 'off'
   * always allows, so the demo and existing tests are unchanged.
   */
  const needsSubscription = (req, res, feature) => {
    if (subscriptionMode !== 'require') return false;
    if (activeFeatures(store.subscriptionOf(req.userId), now())[feature]) return false;
    res.status(403).json({ error: 'subscription_required', feature });
    return true;
  };

  // A short-lived, device-bound token of the account's paid features, signed
  // like a license (same key, served at /v1/license-key) so the app checks it
  // offline. A free account gets a valid token too: tier "free", no features.
  app.get('/v1/subscription', requireSession, requireDevice, (req, res) => {
    const document = entitlementDocument({
      userId: req.userId,
      deviceId: req.device.id,
      sub: store.subscriptionOf(req.userId),
      now: now(),
      leaseMs: L.entitlementMs,
    });
    res.json({ ...document, signature: signer.sign(document) });
  });

  app.get('/v1/books', requireSession, (req, res) => {
    const books = Object.entries(db.entitlements[req.userId] ?? {})
      .filter(([id, g]) => grantActive(g, now()) && db.books[id] && !db.books[id].deletedAt)
      .map(([id, g]) => {
        const { title, fileSize, chunkCount } = db.books[id];
        return { id, title, fileSize, chunkCount, kind: g.kind, rentalEndsAt: g.expiresAt };
      });
    res.json(books);
  });

  app.post('/v1/books/:id/license', requireSession, requireDevice, (req, res) => {
    const book = db.books[req.params.id];
    const g = book && !book.deletedAt ? store.grantOf(req.userId, book.id) : null;
    if (!g || g.revokedAt) return res.sendStatus(404);
    if (needsSubscription(req, res, 'drm')) return;
    if (untrusted(req.device)) return res.status(403).json({ error: 'device_not_trusted', problems: req.device.attestation?.problems ?? ['not attested'] });
    if (refuseTampering(req, res, book.id)) return;
    if (!grantActive(g, now())) return res.status(403).json({ error: 'rental_ended', endedAt: g.expiresAt });
    const t = now();
    const live = (l) => !l.revokedAt && l.expiresAt > t;
    // Devices holding a live license for this book, besides this one.
    const others = new Set(
      Object.values(db.licenses)
        .filter((l) => live(l) && l.userId === req.userId && l.bookId === book.id && l.deviceId !== req.device.id)
        .map((l) => l.deviceId),
    );
    if (others.size >= g.maxDevices) return res.status(409).json({ error: 'device_limit', max: g.maxDevices });
    // One live license per device and book.
    for (const l of Object.values(db.licenses)) {
      if (l.deviceId === req.device.id && l.bookId === book.id && !l.revokedAt) l.revokedAt = t;
    }
    // Offline lease, never past the end of a rental.
    let expiresAt = t + (g.offlineDays > 0 ? g.offlineDays * 86_400_000 : L.onlineLicenseMs);
    if (g.kind === 'rental') expiresAt = Math.min(expiresAt, g.expiresAt);
    const id = randomId();
    db.licenses[id] = { id, bookId: book.id, deviceId: req.device.id, userId: req.userId, issuedAt: t, expiresAt };
    store.save();

    const record = db.keys[book.id];
    const contentKey = keys.unwrap(record, book.id);
    // Devices with an import key get the content key for their Keystore only
    // (secureKey); the app cannot read it. Others get it wrapped to their RSA
    // key (wrappedKey) and keep it in memory.
    const secureKey = req.device.importKey ? secureKeyWrapper(importPublicKey(req.device.importKey), contentKey) : '';
    const wrappedKey = req.device.importKey ? '' : wrapContentKey(importPublicKey(req.device.wrapKey), contentKey).toString('base64');
    contentKey.fill(0);
    const user = db.users[req.userId];
    // Everything the app needs, signed: rights and expiry cannot be edited.
    const document = {
      v: 1,
      licenseId: id,
      bookId: book.id,
      deviceId: req.device.id,
      issuedAt: t,
      expiresAt,
      rights: {
        kind: g.kind,
        rentalEndsAt: g.expiresAt ?? 0,
        canPrint: g.canPrint,
        canCopy: g.canCopy,
        allowScreenshots: g.allowScreenshots ?? false,
        allowCover: g.allowCover ?? false,
        allowAI: g.allowAI ?? false,
      },
      watermark: g.watermark ? `${maskEmail(user.email)} · ${id.slice(0, 8)}` : '',
      fileSize: book.fileSize,
      chunkSize: CHUNK_SIZE,
      sealedChunkSize: SEALED_CHUNK_SIZE,
      chunkCount: book.chunkCount,
      noncePrefix: record.noncePrefix,
      keyDelivery: secureKey ? 'keystore-import' : 'rsa-oaep',
      secureKey,
      wrappedKey,
      cipher: 'AES-256-GCM, nonce = noncePrefix(4) || chunkIndex(8, big-endian), AAD = "<bookId>:<chunkIndex>"',
    };
    res.json({ ...document, signature: signer.sign(document) });
  });

  // Asked by the app when it opens a book online: a license revoked since it
  // was stored must not keep the cached book readable until its offline end.
  // The same, with the app's integrity signals (POST, signed body): what the
  // app calls before reopening a book with a stored license.
  app.post('/v1/licenses/:id/check', requireSession, requireDevice, (req, res, next) => {
    const l = db.licenses[req.params.id];
    if (!l || l.deviceId !== req.device.id) return res.sendStatus(404);
    if (refuseTampering(req, res, l.bookId)) return;
    next();
  }, (req, res) => licenseStatus(req, res));

  app.get('/v1/licenses/:id', requireSession, requireDevice, (req, res) => licenseStatus(req, res));

  function licenseStatus(req, res) {
    const l = db.licenses[req.params.id];
    if (!l || l.deviceId !== req.device.id) return res.sendStatus(404);
    const book = db.books[l.bookId];
    let status = 'active';
    if (l.revokedAt) status = 'revoked';
    else if (l.expiresAt < now()) status = 'expired';
    else if (!book || book.deletedAt || !grantActive(store.grantOf(req.userId, l.bookId), now())) status = 'revoked';
    res.json({ status });
  }

  app.get('/v1/books/:id/chunks', requireSession, requireDevice, (req, res) => {
    const book = db.books[req.params.id];
    const license = db.licenses[req.get('x-license-id') ?? ''];
    if (!book || !license || license.bookId !== book.id || license.deviceId !== req.device.id) return deny(res, 'no license for this device and book');
    // The device is authenticated by now: telling it why is no leak, and the
    // reader can show it instead of retrying.
    if (license.revokedAt) return deny(res, 'license revoked', 403, 'license_revoked');
    if (license.expiresAt < now()) return deny(res, 'license expired', 403, 'license_expired');
    if (book.deletedAt || !grantActive(store.grantOf(req.userId, book.id), now())) return deny(res, 'right to read removed or ended', 403, 'access_ended');
    if (needsSubscription(req, res, 'drm')) return;

    const from = Number(req.query.from);
    const count = Number(req.query.count ?? 1);
    if (!Number.isInteger(from) || !Number.isInteger(count) || from < 0 || count < 1 || count > L.maxChunksPerRequest || from + count > book.chunkCount) {
      return res.status(400).json({ error: 'bad_range' });
    }

    const wait = take(req.userId, count);
    if (wait > 0) {
      res.set('Retry-After', String(Math.ceil(wait / 1000)));
      return deny(res, `rate limit for device ${req.device.id}`, 429);
    }
    const dayKey = `${new Date(now()).toISOString().slice(0, 10)}:${req.userId}:${book.id}`;
    const used = (daily.get(dayKey) ?? 0) + count;
    if (used > Math.ceil(book.chunkCount * L.dailyBookFraction)) {
      const tomorrow = new Date(now());
      tomorrow.setUTCHours(24, 0, 0, 0);
      res.set('Retry-After', String(Math.ceil((tomorrow.getTime() - now()) / 1000)));
      if (used - count <= Math.ceil(book.chunkCount * L.dailyBookFraction)) {
        store.alert({ type: 'daily_quota', userId: req.userId, deviceId: req.device.id, bookId: book.id });
      }
      return deny(res, `daily quota for device ${req.device.id}, book ${book.id} (possible scraping)`, 429, 'daily_quota');
    }
    daily.set(dayKey, used);

    const start = from * SEALED_CHUNK_SIZE;
    const lastIndex = from + count - 1;
    const lastSize = lastIndex === book.chunkCount - 1 ? book.lastSealedSize : SEALED_CHUNK_SIZE;
    const length = (count - 1) * SEALED_CHUNK_SIZE + lastSize;
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(length),
      'Cache-Control': 'private, no-store',
      'X-Chunk-From': String(from),
      'X-Chunk-Count': String(count),
    });
    // A file that cannot be read (deleted meanwhile, a disk error) ends the
    // response instead of throwing where nothing catches it.
    pipeline(fs.createReadStream(store.sealedPath(book.id), { start, end: start + length - 1 }), res, (e) => {
      if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') log(`chunks of ${book.id}: ${e.message}`);
    });
  });

  mountAnnotations(app, { store, requireSession, now, maxBytesPerUser: L.annotationBytesPerUser });
  mountAI(app, { store, requireSession, now, ai, log });
  mountLinks(app, { store, requireSession, now, safeBrowsingKey, fetch: linksFetch, log, adminRouterHook: (f) => admin && f(admin) });

  extraRoutes(app);

  // Last: what went wrong stays in the server log. Express would otherwise
  // answer with the stack trace outside production.
  app.use((req, res) => res.status(404).json({ error: 'not_found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) log(`error on ${req.method} ${req.path}: ${err?.stack ?? err}`);
    if (res.headersSent) return res.end();
    res.status(status).json({ error: status === 500 ? 'server_error' : status === 413 ? 'too_large' : 'bad_request' });
  });

  return app;
}
