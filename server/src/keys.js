// Key management: envelope encryption of the books' content keys.
//
// Every book has its own random content key (AES-256), which seals its
// chunks. That key is never stored as is: it is wrapped by a master key (key
// encryption key, KEK) and only the wrapped form goes to the database. To
// serve a license, the server unwraps it in memory and wraps it again to the
// device's RSA key.
//
//   - A database dump or backup alone does not reveal any book.
//   - Rotating the master key re-wraps the content keys (a few bytes each);
//     the sealed books are not encrypted again.
//
// The provider below keeps master keys in the process (from MASTER_KEYS). A
// managed KMS (AWS KMS, Google Cloud KMS, HashiCorp Vault Transit) implements
// the same two calls, `wrap` and `unwrap`, and keeps the master key out of the
// server entirely.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Master keys from the environment:
 *   MASTER_KEYS='{"2026-11":"<base64 32 bytes>","2026-12":"…"}'
 *   ACTIVE_MASTER_KEY=2026-12            (new wraps use it; old ids still unwrap)
 * Without them, a key file is created in the data folder for the demo, with a
 * warning: never do that in production.
 */
export function localKeyProvider({ dataDir, env = process.env, log = console.warn }) {
  let keys;
  let active;
  if (env.MASTER_KEYS) {
    keys = JSON.parse(env.MASTER_KEYS);
    active = env.ACTIVE_MASTER_KEY ?? Object.keys(keys).at(-1);
  } else {
    const file = path.join(dataDir, 'master-keys.json');
    if (!fs.existsSync(file)) {
      const id = new Date().toISOString().slice(0, 7);
      fs.writeFileSync(file, JSON.stringify({ active: id, keys: { [id]: crypto.randomBytes(32).toString('base64') } }, null, 2), { mode: 0o600 });
    }
    ({ keys, active } = JSON.parse(fs.readFileSync(file, 'utf8')));
    log(`WARNING: master keys read from ${file}. Use MASTER_KEYS (or a KMS) outside the demo.`);
  }
  const material = Object.fromEntries(Object.entries(keys).map(([id, k]) => [id, Buffer.from(k, 'base64')]));
  for (const [id, k] of Object.entries(material)) {
    if (k.length !== 32) throw new Error(`master key ${id} must be 32 bytes`);
  }
  if (!material[active]) throw new Error(`active master key ${active} is missing`);

  return {
    activeId: () => active,

    /** Wraps a content key; `context` (the book id) is bound to the result. */
    wrap(dataKey, context) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', material[active], iv);
      c.setAAD(Buffer.from(`content-key:${context}`));
      const sealed = Buffer.concat([c.update(dataKey), c.final(), c.getAuthTag()]);
      return { kek: active, wrapped: Buffer.concat([iv, sealed]).toString('base64') };
    },

    /** Throws if the master key is unknown or the record was altered or moved to another book. */
    unwrap(record, context) {
      const key = material[record.kek];
      if (!key) throw new Error(`master key ${record.kek} is not available`);
      const bytes = Buffer.from(record.wrapped, 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      d.setAAD(Buffer.from(`content-key:${context}`));
      d.setAuthTag(bytes.subarray(bytes.length - 16));
      return Buffer.concat([d.update(bytes.subarray(12, bytes.length - 16)), d.final()]);
    },
  };
}

/**
 * Brings every book key under the active master key: wraps the keys still
 * stored in the clear (databases from before envelope encryption) and
 * re-wraps those under an older master key. Returns how many changed.
 */
export function rewrapAll(store, keys) {
  let changed = 0;
  for (const [bookId, record] of Object.entries(store.db.keys)) {
    if (record.kek === keys.activeId()) continue;
    const dataKey = record.key ? Buffer.from(record.key, 'base64') : keys.unwrap(record, bookId);
    store.db.keys[bookId] = { ...keys.wrap(dataKey, bookId), noncePrefix: record.noncePrefix };
    changed++;
  }
  if (changed) store.save();
  return changed;
}
