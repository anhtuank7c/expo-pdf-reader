// Storage of the sample server: one JSON file and a folder of sealed books.
// Enough to run the demo and the tests; a real deployment uses a database for
// the records, a KMS for the master keys and object storage (S3, R2) for the
// sealed books, which can then be served by a CDN.
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_GRANT } from './licenses.js';

/**
 * A map of records by id: no prototype, so an id such as "__proto__" (from a
 * URL) is a key like any other, never Object.prototype, and writing it
 * pollutes nothing.
 */
export const map = (entries = {}) => Object.assign(Object.create(null), entries);

const SAVE_DELAY_MS = 200;
/** Stores with changes not yet written: written when the process exits. */
const unsaved = new Set();
process.on('exit', () => {
  for (const flush of unsaved) later(flush);
});
/** A write that was put off: its folder may be gone by then (a test that cleaned up). */
function later(flush) {
  try {
    flush();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

export function createStore(dir) {
  fs.mkdirSync(path.join(dir, 'books'), { recursive: true });
  const file = path.join(dir, 'db.json');
  const db = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : { users: {}, devices: {}, books: {}, keys: {}, entitlements: {}, licenses: {} };
  // Older databases: entitlements were a list of book ids per user.
  for (const [userId, value] of Object.entries(db.entitlements)) {
    if (Array.isArray(value)) {
      db.entitlements[userId] = Object.fromEntries(value.map((bookId) => [bookId, { ...DEFAULT_GRANT, grantedAt: 0 }]));
    }
  }
  for (const k of ['users', 'devices', 'books', 'keys', 'entitlements', 'licenses', 'annotations', 'aiUsage']) if (db[k]) db[k] = map(db[k]);
  for (const k of ['entitlements', 'aiUsage']) for (const id of Object.keys(db[k] ?? {})) db[k][id] = map(db[k][id]);
  // A namespace where optional extensions (createApp's extraRoutes) keep state,
  // saved with everything else; the core server stores nothing here itself.
  db.ext = map(db.ext ?? {});
  for (const k of Object.keys(db.ext)) db.ext[k] = map(db.ext[k]);
  for (const mine of Object.values(db.annotations ?? {})) {
    mine.items = map(mine.items);
    mine.progress = map(mine.progress);
  }
  // Every change asks for a save, and the whole file is rewritten: calls in
  // the same moment share one write, a fraction of a second later, so a burst
  // of requests is not a burst of full rewrites. flush() writes now; a
  // process that exits writes what is pending.
  let pending = null;
  const flush = () => {
    if (pending) clearTimeout(pending);
    pending = null;
    unsaved.delete(flush);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, file);
  };
  const save = () => {
    if (pending) return;
    pending = setTimeout(() => later(flush), SAVE_DELAY_MS);
    pending.unref();
    unsaved.add(flush);
  };

  return {
    dir,
    db,
    save,
    flush,
    sealedPath: (bookId) => path.join(dir, 'books', `${bookId}.sealed`),
    tmpDir() {
      const t = path.join(dir, 'tmp');
      fs.mkdirSync(t, { recursive: true });
      return t;
    },

    userByEmail: (email) => Object.values(db.users).find((u) => u.email === email.toLowerCase()),
    devicesOf: (userId) => Object.values(db.devices).filter((d) => d.userId === userId && !d.revokedAt),
    grantOf: (userId, bookId) => (Object.hasOwn(db.entitlements, userId) && Object.hasOwn(db.entitlements[userId], bookId) ? db.entitlements[userId][bookId] : null),
    /** A persisted, prototype-free namespace for an extension (extraRoutes) to keep records in. */
    ext: (name) => (db.ext[name] ??= map()),
    /**
     * Something that looks wrong (failed attestation, hooking tools, the
     * daily quota): appended to alerts.jsonl, listed by GET /admin/alerts.
     */
    alert(entry) {
      fs.appendFileSync(path.join(dir, 'alerts.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
    },
    alerts(limit = 200) {
      const file = path.join(dir, 'alerts.jsonl');
      if (!fs.existsSync(file)) return [];
      return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(-limit).map((l) => JSON.parse(l)).reverse();
    },
    /** Appends to audit.jsonl: who did what to which record. */
    audit(entry) {
      fs.appendFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
    },
  };
}
