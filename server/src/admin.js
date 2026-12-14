// Admin API: books in, rights out. Separate from the reader API, with its own
// tokens (ADMIN_TOKENS); every call that changes something is written to
// data/audit.jsonl.
//
//   PUT    /admin/books?title=…                upload a PDF (body: the file), sealed on arrival
//   GET    /admin/books
//   DELETE /admin/books/:id                    delete the book and its key (crypto-shredding)
//   POST   /admin/users                        { email, password }
//   GET    /admin/users
//   PUT    /admin/users/:userId/books/:bookId  give the right to read, with a policy (licenses.js)
//   DELETE /admin/users/:userId/books/:bookId  take it back: the user's licenses stop at once
//   PUT    /admin/users/:userId/subscription   set paid feature access (subscriptions.js)
//   DELETE /admin/users/:userId/subscription   remove it: the account falls back to the free tier
//   POST   /admin/keys/rewrap                  re-wrap every book key under the active master key
//   GET    /admin/devices                      devices with their attestation and integrity
//   GET    /admin/alerts                       latest alerts (attestation, tampering, quota)
//   GET    /admin/links/blocklist              the domains blocked by /v1/links/check (PUT: replace, one per line)
//   GET    /admin/ai/usage                     AI assistant use per user and day (requests, tokens, estimated cost)
//   POST   /admin/trace                        a leaked screenshot (PNG body) → the license, user and device
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

import { hashPassword, randomId } from './crypto.js';
import { grant, ingest } from './ingest.js';
import { rewrapAll } from './keys.js';
import { normalizeGrant } from './licenses.js';
import { normalizeSubscription } from './subscriptions.js';
import { decodeMark, decodePng, fingerprint } from './watermark.js';

const MAX_UPLOAD = 2 * 1024 ** 3;

export function adminRouter({ store, keys, tokens, now = () => Date.now(), log = console.log, maxUpload = MAX_UPLOAD }) {
  const { db } = store;
  const digests = tokens.map((t) => crypto.createHash('sha256').update(t).digest());
  const router = express.Router();

  // Constant-time comparison against each admin token.
  router.use((req, res, next) => {
    const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
    const d = m && crypto.createHash('sha256').update(m[1]).digest();
    if (!d || !digests.some((x) => crypto.timingSafeEqual(x, d))) {
      log('deny 401: admin');
      return res.status(401).json({ error: 'unauthorized' });
    }
    req.admin = d.toString('hex').slice(0, 8); // which token, for the audit log
    next();
  });
  const audit = (req, action, details) => store.audit({ admin: req.admin, ip: req.socket.remoteAddress, action, ...details });

  const revokeLicenses = (match) => {
    let n = 0;
    for (const l of Object.values(db.licenses)) {
      if (!l.revokedAt && match(l)) {
        l.revokedAt = now();
        n++;
      }
    }
    return n;
  };

  /* --- books ----------------------------------------------------------------- */

  // The body is the PDF itself (Content-Type: application/pdf), streamed to a
  // temporary file and hashed on the way: a 500 MB book never sits in memory.
  router.put('/books', async (req, res) => {
    const tmp = path.join(store.tmpDir(), `${randomId(8)}.pdf`);
    const hash = crypto.createHash('sha256');
    let size = 0;
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        req.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxUpload) {
            req.destroy();
            reject(Object.assign(new Error(`larger than ${maxUpload} bytes`), { status: 413 }));
            return;
          }
          hash.update(chunk);
        });
        req.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        req.pipe(out);
      });
      const title = typeof req.query.title === 'string' && req.query.title.trim() ? req.query.title.trim() : undefined;
      const book = await ingest(store, keys, tmp, { title: title ?? 'Untitled', sha256: hash.digest('hex') });
      audit(req, book.duplicate ? 'book.upload.duplicate' : 'book.upload', { bookId: book.id, title: book.title, bytes: size });
      res.status(book.duplicate ? 200 : 201).json(book);
    } catch (e) {
      res.status(e.status ?? 400).json({ error: 'upload_failed', message: e.message });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });

  router.get('/books', (_req, res) => {
    res.json(Object.values(db.books).map(({ id, title, fileSize, chunkCount, sha256, addedAt, deletedAt }) => ({ id, title, fileSize, chunkCount, sha256, addedAt, deletedAt })));
  });

  // Crypto-shredding: without its key, any copy of the sealed file left in a
  // backup, a CDN or a phone's cache is noise.
  router.delete('/books/:id', (req, res) => {
    const book = db.books[req.params.id];
    if (!book || book.deletedAt) return res.sendStatus(404);
    book.deletedAt = now();
    delete db.keys[book.id];
    fs.rmSync(store.sealedPath(book.id), { force: true });
    const revoked = revokeLicenses((l) => l.bookId === book.id);
    store.save();
    audit(req, 'book.delete', { bookId: book.id, revokedLicenses: revoked });
    res.sendStatus(204);
  });

  /* --- users and rights ---------------------------------------------------------- */

  router.post('/users', express.json(), (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(email)) return res.status(400).json({ error: 'bad_email' });
    if (typeof password !== 'string' || password.length < 10) return res.status(400).json({ error: 'password_too_short', min: 10 });
    if (store.userByEmail(email)) return res.status(409).json({ error: 'email_taken' });
    const id = randomId(9);
    db.users[id] = { id, email: email.toLowerCase(), password: hashPassword(password), createdAt: now() };
    store.save();
    audit(req, 'user.create', { userId: id });
    res.status(201).json({ id, email: email.toLowerCase() });
  });

  router.get('/users', (_req, res) => {
    res.json(
      Object.values(db.users).map(({ id, email, createdAt }) => ({
        id,
        email,
        createdAt,
        devices: store.devicesOf(id).length,
        books: db.entitlements[id] ?? {},
        subscription: db.subscriptions[id] ?? null,
      })),
    );
  });

  router.put('/users/:userId/books/:bookId', express.json(), (req, res) => {
    const { userId, bookId } = req.params;
    if (!db.users[userId]) return res.status(404).json({ error: 'no_user' });
    if (!db.books[bookId] || db.books[bookId].deletedAt) return res.status(404).json({ error: 'no_book' });
    let policy;
    try {
      policy = normalizeGrant(req.body ?? {}, now());
    } catch (e) {
      return res.status(400).json({ error: 'bad_policy', message: e.message });
    }
    const g = grant(store, userId, bookId, policy);
    // New rights apply at once: the next license carries them.
    const revoked = revokeLicenses((l) => l.userId === userId && l.bookId === bookId);
    store.save();
    audit(req, 'grant.set', { userId, bookId, policy: g, revokedLicenses: revoked });
    res.json(g);
  });

  router.delete('/users/:userId/books/:bookId', (req, res) => {
    const { userId, bookId } = req.params;
    const g = store.grantOf(userId, bookId);
    if (!g || g.revokedAt) return res.sendStatus(404);
    g.revokedAt = now();
    const revoked = revokeLicenses((l) => l.userId === userId && l.bookId === bookId);
    store.save();
    audit(req, 'grant.revoke', { userId, bookId, revokedLicenses: revoked });
    res.sendStatus(204);
  });

  /* --- subscriptions (paid feature access) ------------------------------------- */

  // Set or replace the account's subscription. In production the billing
  // webhook calls this; by hand for the demo and support. Body: { tier?,
  // features?: { drm?, signing? } | flat { drm?, signing? }, expiresAt? }.
  router.put('/users/:userId/subscription', express.json(), (req, res) => {
    const { userId } = req.params;
    if (!db.users[userId]) return res.status(404).json({ error: 'no_user' });
    let sub;
    try {
      sub = normalizeSubscription(req.body ?? {}, now());
    } catch (e) {
      return res.status(400).json({ error: 'bad_subscription', message: e.message });
    }
    db.subscriptions[userId] = sub;
    store.save();
    audit(req, 'subscription.set', { userId, tier: sub.tier, features: sub.features, expiresAt: sub.expiresAt });
    res.json(sub);
  });

  router.delete('/users/:userId/subscription', (req, res) => {
    const { userId } = req.params;
    if (!db.subscriptions[userId]) return res.sendStatus(404);
    delete db.subscriptions[userId];
    store.save();
    audit(req, 'subscription.clear', { userId });
    res.sendStatus(204);
  });

  /* --- devices and alerts ---------------------------------------------------------- */

  router.get('/devices', (_req, res) => {
    res.json(
      Object.values(db.devices).map(({ id, userId, name, createdAt, revokedAt, attestation, integrity }) => ({
        id,
        userId,
        name,
        createdAt,
        revokedAt,
        attestation,
        integrity,
      })),
    );
  });

  router.get('/ai/usage', (req, res) => res.json(db.aiUsage ?? {}));

  router.get('/alerts', (req, res) => res.json(store.alerts(Math.min(Number(req.query.limit) || 200, 1000))));

  // Reads the invisible mark of a screenshot (watermark.js) and finds the
  // license it was drawn for. Screenshots only: photos of a screen lose it.
  router.post('/trace', express.raw({ type: () => true, limit: '40mb' }), (req, res) => {
    let mark;
    try {
      mark = decodeMark(decodePng(req.body));
    } catch (e) {
      return res.status(400).json({ error: 'bad_image', message: e.message });
    }
    if (!mark) return res.status(404).json({ error: 'no_mark' });
    const license = Object.values(db.licenses).find((l) => fingerprint(l.id) === mark.fingerprint);
    audit(req, 'trace', { fingerprint: mark.fingerprint, licenseId: license?.id ?? null });
    if (!license) return res.status(404).json({ error: 'unknown_mark', ...mark });
    const user = db.users[license.userId];
    const device = db.devices[license.deviceId];
    res.json({
      ...mark,
      license: { id: license.id, bookId: license.bookId, issuedAt: license.issuedAt, expiresAt: license.expiresAt, revokedAt: license.revokedAt ?? null },
      user: { id: user?.id, email: user?.email },
      device: { id: device?.id, name: device?.name, attestation: device?.attestation?.ok ?? null },
    });
  });

  /* --- keys -------------------------------------------------------------------- */

  // After adding a new master key (MASTER_KEYS + ACTIVE_MASTER_KEY) and
  // restarting: brings every book key under it. Old master keys can then be
  // removed. The sealed books are not touched.
  router.post('/keys/rewrap', (req, res) => {
    const changed = rewrapAll(store, keys);
    audit(req, 'keys.rewrap', { activeKey: keys.activeId(), changed });
    res.json({ activeKey: keys.activeId(), changed });
  });

  return router;
}
