// Backup of the reader's own data, per user profile: highlights, notes on the
// page, handwriting, bookmarks, and reading progress. The app keeps them in
// SQLite and syncs (AnnotationSync.kt):
//
//   POST /v1/annotations/sync  { since, sentAt, annotations: [...], progress: [...] }
//     → { now, annotations: [...], progress: [...], refused: [{ id, reason }] }
//
// The server keeps, for every item, the version with the newest `updatedAt`
// (a deletion is a newer version with `deleted: true`), stamps what it accepts
// with its own clock (`serverAt`), and answers with what changed since the
// caller's `since`, which is the `now` of its previous sync. Pages read on any
// device stay read: whoever lacks some of them is told, the sender included.
// `refused` names what was not kept (annotation ids, and "progress:<doc>"), so
// that the app does not take it for backed up. Reasons: invalid, too_large,
// other_document, full (MAX_BYTES_PER_USER and the counts below). An item is
// kept whole or refused, never cut.
//
// `sentAt` is the caller's clock. When it is off, the times the caller sends
// are put on the server's clock, and those it gets on its own: a device whose
// clock is ahead does not win over what was read or written later elsewhere.
import express from 'express';

import { map } from './store.js';

const KINDS = new Set(['highlight', 'note', 'ink', 'bookmark']);
const MAX_BATCH = 500;
const MAX_ITEM_BYTES = 256 * 1024;
const MAX_ITEMS_PER_USER = 50_000;
/**
 * What one user may keep in all (annotations and progress, as stored): the
 * item count alone allowed 50 000 × 256 KiB, about 12.8 GB.
 */
export const MAX_BYTES_PER_USER = 64 * 1024 * 1024;
const MAX_DOCS_PER_USER = 10_000;
/** A smaller difference may be the time the request took. */
const MIN_SKEW = 30_000;
/** How far ahead of the server's clock a time can be kept. */
const MAX_AHEAD = 60_000;

const isRects = (v) => Array.isArray(v) && v.every((r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite));
const isStrokes = (v) => Array.isArray(v) && v.every((s) => Array.isArray(s) && s.every(Number.isFinite));

function cleanAnnotation(a) {
  if (!a || typeof a !== 'object') return null;
  const { id, doc, page, kind, updatedAt } = a;
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return null;
  if (typeof doc !== 'string' || doc.length > 200 || !/^(book|pdf|file):[\w.-]+$/.test(doc)) return null;
  if (!Number.isInteger(page) || page < 0 || page > 100_000) return null;
  if (!KINDS.has(kind) || !Number.isFinite(updatedAt)) return null;
  // A deletion must get through, whatever is in what it deletes.
  const deleted = a.deleted === true;
  if (!deleted && ((a.rects != null && !isRects(a.rects)) || (a.ink != null && !isStrokes(a.ink.strokes)))) return null;
  const item = {
    id,
    doc,
    page,
    kind,
    color: typeof a.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(a.color) ? a.color : '#FFEB3B',
    rects: isRects(a.rects) ? a.rects : [],
    text: typeof a.text === 'string' ? a.text : '',
    note: typeof a.note === 'string' ? a.note : '',
    ink: a.ink && isStrokes(a.ink.strokes) ? { width: Number(a.ink.width) || 0.004, strokes: a.ink.strokes } : null,
    x: Number(a.x) || 0,
    y: Number(a.y) || 0,
    createdAt: Number(a.createdAt) || updatedAt,
    updatedAt,
    deleted,
  };
  // A deletion keeps nothing of what it deletes: it takes no room in the backup.
  if (item.deleted) return { ...item, rects: [], text: '', note: '', ink: null };
  return JSON.stringify(item).length <= MAX_ITEM_BYTES ? item : 'too_large';
}

function cleanProgress(p) {
  if (!p || typeof p !== 'object') return null;
  if (typeof p.doc !== 'string' || p.doc.length > 200 || !/^(book|pdf|file):[\w.-]+$/.test(p.doc)) return null;
  if (!Number.isInteger(p.page) || !Number.isFinite(p.updatedAt)) return null;
  if (typeof p.read === 'string' && p.read.length > 20_000) return 'too_large';
  const read = typeof p.read === 'string' ? p.read : '';
  return { doc: p.doc, page: p.page, pageCount: Number.isInteger(p.pageCount) ? p.pageCount : 0, read, updatedAt: p.updatedAt };
}

/** Pages read on either side (bit sets as base64, Java BitSet byte order). */
function unionRead(a, b) {
  const x = Buffer.from(a || '', 'base64');
  const y = Buffer.from(b || '', 'base64');
  const out = Buffer.alloc(Math.max(x.length, y.length));
  for (let i = 0; i < out.length; i++) out[i] = (x[i] ?? 0) | (y[i] ?? 0);
  return out.toString('base64');
}

const sizeOf = (x) => (x ? Buffer.byteLength(JSON.stringify(x)) : 0);

export function mountAnnotations(app, { store, requireSession, now, maxBytesPerUser = MAX_BYTES_PER_USER }) {
  const db = store.db;
  db.annotations ??= map();
  // Bytes kept per user, counted once per process, then kept up to date.
  const bytes = new Map();
  const bytesOf = (userId, mine) => {
    if (!bytes.has(userId)) bytes.set(userId, [...Object.values(mine.items), ...Object.values(mine.progress)].reduce((n, x) => n + sizeOf(x), 0));
    return bytes.get(userId);
  };
  /** Puts `next` in place of `old`, unless that takes the user past the quota (a deletion always fits). */
  const fits = (userId, mine, old, next, shrinking) => {
    const used = bytesOf(userId, mine) - sizeOf(old) + sizeOf(next);
    if (used > maxBytesPerUser && !shrinking) return false;
    bytes.set(userId, used);
    return true;
  };
  let lastStamp = 0;
  // Strictly increasing, so `since` never misses two changes in the same millisecond.
  const stamp = () => (lastStamp = Math.max(now(), lastStamp + 1));
  // Saved before times were put on the server's clock.
  for (const mine of Object.values(db.annotations)) {
    for (const x of [...Object.values(mine.items), ...Object.values(mine.progress)]) x.updatedAt = Math.min(x.updatedAt, x.serverAt + MAX_AHEAD);
  }

  app.post('/v1/annotations/sync', requireSession, express.json({ limit: '8mb' }), (req, res) => {
    const body = req.body ?? {};
    const since = Number(body.since) || 0;
    const incoming = Array.isArray(body.annotations) ? body.annotations : [];
    const progress = Array.isArray(body.progress) ? body.progress : [];
    if (incoming.length > MAX_BATCH || progress.length > MAX_BATCH) return res.status(413).json({ error: 'batch_too_large', max: MAX_BATCH });

    const ahead = Number.isFinite(body.sentAt) ? body.sentAt - now() : 0;
    const skew = Math.abs(ahead) < MIN_SKEW ? 0 : ahead;
    const onServersClock = (t) => Math.min(t - skew, now() + MAX_AHEAD);

    const mine = (db.annotations[req.userId] ??= { items: map(), progress: map() });
    const touched = new Set();
    let accepted = 0;
    const refused = [];
    let rejected = 0;
    let merged = false;
    // Progress to answer with although the caller sent it: it lacks pages read elsewhere.
    const tell = new Set();
    const refuse = (id, reason) => {
      rejected++;
      if (typeof id === 'string') refused.push({ id, reason });
    };
    for (const raw of incoming) {
      const a = cleanAnnotation(raw);
      if (!a || a === 'too_large') {
        refuse(raw?.id, a ?? 'invalid');
        continue;
      }
      a.updatedAt = onServersClock(a.updatedAt);
      const old = mine.items[a.id];
      // An id belongs to one document: no overwriting someone else's row.
      if (old && old.doc !== a.doc) {
        refuse(a.id, 'other_document');
        continue;
      }
      if (old && old.updatedAt >= a.updatedAt) continue;
      if (!old && Object.keys(mine.items).length >= MAX_ITEMS_PER_USER) {
        // Deleted and never had: nothing to keep.
        if (!a.deleted) refuse(a.id, 'full');
        continue;
      }
      const next = { ...a, serverAt: stamp() };
      if (!fits(req.userId, mine, old, next, a.deleted || sizeOf(next) <= sizeOf(old))) {
        refuse(a.id, 'full');
        continue;
      }
      mine.items[a.id] = next;
      touched.add(a.id);
      accepted++;
    }
    for (const raw of progress) {
      const p = cleanProgress(raw);
      if (!p || p === 'too_large') {
        refuse(typeof raw?.doc === 'string' ? `progress:${raw.doc}` : null, p ?? 'invalid');
        continue;
      }
      p.updatedAt = onServersClock(p.updatedAt);
      const old = mine.progress[p.doc];
      if (!old && Object.keys(mine.progress).length >= MAX_DOCS_PER_USER) {
        refuse(`progress:${p.doc}`, 'full');
        continue;
      }
      const read = unionRead(old?.read, p.read);
      if (read !== unionRead('', p.read)) tell.add(p.doc);
      if (old && old.updatedAt >= p.updatedAt) {
        // Older position, but its pages still count as read.
        if (read !== old.read) {
          const next = { ...old, read, serverAt: stamp() };
          if (fits(req.userId, mine, old, next)) {
            mine.progress[p.doc] = next;
            merged = true;
          } else refuse(`progress:${p.doc}`, 'full');
        }
        continue;
      }
      const next = { ...p, read, serverAt: stamp() };
      if (!fits(req.userId, mine, old, next)) {
        refuse(`progress:${p.doc}`, 'full');
        continue;
      }
      mine.progress[p.doc] = next;
      touched.add(`progress:${p.doc}`);
      accepted++;
    }
    if (accepted || merged) store.save();

    const strip = ({ serverAt, ...rest }) => ({ ...rest, updatedAt: rest.updatedAt + skew });
    res.json({
      now: lastStamp || now(),
      accepted,
      rejected,
      refused,
      annotations: Object.values(mine.items).filter((a) => a.serverAt > since && !touched.has(a.id)).map(strip),
      progress: Object.values(mine.progress).filter((p) => tell.has(p.doc) || (p.serverAt > since && !touched.has(`progress:${p.doc}`))).map(strip),
    });
  });
}
