// Backup of highlights, notes, handwriting, bookmarks and reading progress:
// two devices of one user, last write wins, deletions travel, pages read
// stay read, and one user never sees another's.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { mountAnnotations } from '../src/annotations.js';
import { createApp } from '../src/app.js';
import { hashPassword, randomId } from '../src/crypto.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { createStore } from '../src/store.js';

const PASSWORD = randomId(12);
let dir, server, base, store;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-annotations-'));
  store = createStore(path.join(dir, 'data'));
  const keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
  const signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
  store.db.users.u1 = { id: 'u1', email: 'a@example.test', password: hashPassword(PASSWORD) };
  store.db.users.u2 = { id: 'u2', email: 'b@example.test', password: hashPassword(PASSWORD) };
  const app = createApp({ store, keys, signer, log: () => {} });
  await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function login(email) {
  const r = await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  const { token } = await r.json();
  let since = 0;
  return async (annotations = [], progress = []) => {
    const res = await fetch(`${base}/v1/annotations/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ since, annotations, progress }),
    });
    const body = await res.json();
    if (res.ok) since = body.now;
    return { status: res.status, ...body };
  };
}

const highlight = (id, updatedAt, extra = {}) => ({
  id,
  doc: 'pdf:0a1b2c',
  page: 3,
  kind: 'highlight',
  color: '#FFEB3B',
  rects: [[0.1, 0.2, 0.5, 0.23]],
  text: 'Mọi hiện hữu xuất hiện trong Tâm Trí',
  note: '',
  createdAt: updatedAt,
  updatedAt,
  deleted: false,
  ...extra,
});

describe('annotation backup', () => {
  test('one device saves, the other gets it; the newer edit wins; deletions travel', async () => {
    const phone = await login('a@example.test');
    const tablet = await login('a@example.test');
    const t0 = Date.now();
    assert.equal((await phone([highlight('h1', t0)])).accepted, 1);

    const first = await tablet();
    assert.equal(first.annotations.length, 1);
    assert.equal(first.annotations[0].text, 'Mọi hiện hữu xuất hiện trong Tâm Trí');

    // The tablet adds a note to it; the phone sends an older edit later.
    await tablet([highlight('h1', t0 + 2000, { note: 'quan trọng' })]);
    const stale = await phone([highlight('h1', t0 + 1000, { color: '#00FF00' })]);
    assert.equal(stale.accepted, 0);
    const fromTablet = stale.annotations.find((a) => a.id === 'h1');
    assert.equal(fromTablet.note, 'quan trọng');

    // Deleted on the phone: a newer tombstone.
    await phone([highlight('h1', t0 + 3000, { deleted: true })]);
    const later = await tablet();
    assert.equal(later.annotations.find((a) => a.id === 'h1').deleted, true);
    // Nothing new: nothing comes back.
    assert.equal((await tablet()).annotations.length, 0);
  });

  test('pages read on either device stay read', async () => {
    const phone = await login('a@example.test');
    const tablet = await login('a@example.test');
    const bits = (pages) => {
      const b = Buffer.alloc(4);
      pages.forEach((p) => (b[p >> 3] |= 1 << (p & 7)));
      return b.toString('base64');
    };
    const t = Date.now();
    await phone([], [{ doc: 'book:abc', page: 5, pageCount: 30, read: bits([1, 2, 5]), updatedAt: t }]);
    // The tablet read other pages, and knew nothing newer about the position.
    const r = await tablet([], [{ doc: 'book:abc', page: 20, pageCount: 30, read: bits([20, 21]), updatedAt: t - 1 }]);
    const p = await phone();
    const merged = Buffer.from((p.progress.find((x) => x.doc === 'book:abc') ?? store.db.annotations.u1.progress['book:abc']).read, 'base64');
    for (const page of [1, 2, 5, 20, 21]) assert.ok(merged[page >> 3] & (1 << (page & 7)), `page ${page}`);
    assert.equal(store.db.annotations.u1.progress['book:abc'].page, 5); // the newer position
    assert.equal(r.status, 200);
  });

  test('another user sees none of it; bad items are refused, not stored', async () => {
    const other = await login('b@example.test');
    const r = await other([
      highlight('../../etc', Date.now()),
      highlight('ok1', Date.now(), { doc: 'javascript:alert(1)' }),
      highlight('ok2', Date.now(), { kind: 'script' }),
    ]);
    assert.equal(r.rejected, 3);
    assert.equal(r.annotations.length, 0);
    assert.equal(store.db.annotations.u2?.items?.['ok1'], undefined);
    // An id already used for another document by this user is not overwritten.
    const mine = await login('a@example.test');
    await mine([highlight('shared', Date.now())]);
    const clash = await mine([highlight('shared', Date.now() + 10, { doc: 'pdf:ffff' })]);
    assert.equal(clash.rejected, 1);
  });

  // Documents of their own, so that the tests do not see each other's.
  const bits = (...pages) => {
    const b = Buffer.alloc(4);
    pages.forEach((p) => (b[p >> 3] |= 1 << (p & 7)));
    return b.toString('base64');
  };
  const pagesOf = (read) => {
    const b = Buffer.from(read, 'base64');
    return Array.from({ length: b.length * 8 }, (_, p) => p).filter((p) => b[p >> 3] & (1 << (p & 7)));
  };
  const at = (doc, updatedAt, ...pages) => ({ doc, page: pages[0], pageCount: 30, read: bits(...pages), updatedAt });

  test('the device that sends the newer position is told the pages read elsewhere', async () => {
    const phone = await login('a@example.test');
    const tablet = await login('a@example.test');
    const t = Date.now();
    await tablet([], [at('book:newer', t, 1, 2)]);
    const r = await phone([], [at('book:newer', t + 1, 9)]);
    assert.deepEqual(pagesOf(r.progress.find((p) => p.doc === 'book:newer').read), [1, 2, 9]);
    // Told once: nothing new the next time, and no answer to what the server had in full.
    assert.deepEqual((await phone()).progress, []);
    assert.deepEqual((await phone([], [at('book:newer', t + 2, 1, 2, 9)])).progress, []);
  });

  test('pages of an older position reach the other device and the disk', async () => {
    const phone = await login('a@example.test');
    const tablet = await login('a@example.test');
    const t = Date.now();
    await phone([], [at('book:older', t, 5)]);
    await tablet();
    const r = await tablet([], [at('book:older', t - 1, 20)]);
    assert.equal(r.accepted, 0);
    const p = (await phone()).progress.find((x) => x.doc === 'book:older');
    assert.deepEqual([p.page, p.updatedAt, pagesOf(p.read)], [5, t, [5, 20]]);
    store.flush();
    const saved = createStore(store.dir).db.annotations.u1.progress['book:older'];
    assert.deepEqual(pagesOf(saved.read), [5, 20]);
  });

  test('what is refused is named, with the reason; the rest is kept', async () => {
    const mine = await login('a@example.test');
    const t = Date.now();
    await mine([highlight('taken', t)]);
    const strokes = Array.from({ length: 40 }, () => Array.from({ length: 1000 }, (_, k) => k / 7));
    const big = highlight('big', t, { kind: 'ink', ink: { width: 0.004, strokes } });
    const r = await mine(
      [highlight('fine', t), highlight('odd', t, { kind: 'script' }), highlight('taken', t + 1, { doc: 'pdf:ffff' }), big, null],
      [{ doc: 'javascript:x', page: 1, updatedAt: t }],
    );
    assert.equal(r.accepted, 1);
    assert.equal(r.rejected, 5);
    assert.deepEqual(r.refused, [
      { id: 'odd', reason: 'invalid' },
      { id: 'taken', reason: 'other_document' },
      { id: 'big', reason: 'too_large' },
      { id: 'progress:javascript:x', reason: 'invalid' },
    ]);
    // Its deletion needs no drawing, and must get through.
    const gone = await mine([{ ...big, updatedAt: t + 5, deleted: true }]);
    assert.deepEqual([gone.accepted, gone.refused], [1, []]);
    assert.equal(store.db.annotations.u1.items.big.deleted, true);
  });

  test('long notes, many strokes and many rectangles are kept whole, or refused', async () => {
    const mine = await login('a@example.test');
    const t = Date.now();
    const note = 'ữ'.repeat(10_001);
    const strokes = Array.from({ length: 2001 }, () => [0.1, 0.2, 0.3, 0.4]);
    const rects = Array.from({ length: 201 }, () => [0.1, 0.2, 0.3, 0.4]);
    const whole = [highlight('long', t, { text: note, note }), highlight('many', t, { kind: 'ink', ink: { width: 0.004, strokes } }), highlight('rects', t, { rects })];
    assert.deepEqual((await mine(whole)).refused, []);
    const { items, progress } = store.db.annotations.u1;
    assert.deepEqual([items.long.text, items.long.note, items.many.ink.strokes, items.rects.rects], [note, note, strokes, rects]);
    const r = await mine(
      [
        highlight('toolong', t, { note: 'x'.repeat(300_000) }),
        highlight('badstroke', t, { kind: 'ink', ink: { width: 0.004, strokes: [[0.1, 0.2], ['x', 0]] } }),
        highlight('badrect', t, { rects: [[0, 0, 1, 1], [0, 0, 1]] }),
      ],
      [{ ...at('book:huge', t, 1), read: 'A'.repeat(20_001) }],
    );
    assert.deepEqual(r.refused, [
      { id: 'toolong', reason: 'too_large' },
      { id: 'badstroke', reason: 'invalid' },
      { id: 'badrect', reason: 'invalid' },
      { id: 'progress:book:huge', reason: 'too_large' },
    ]);
    assert.equal(items.toolong ?? items.badstroke ?? items.badrect ?? progress['book:huge'], undefined);
    assert.equal((await mine([highlight('many', t + 1, { deleted: true, ink: { strokes: [['x']] } })])).accepted, 1);
  });

  // A device whose clock is off by `ms`: its times, and the one it sends with.
  const device = async (ms) => {
    const { token } = await (await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@example.test', password: PASSWORD }) })).json();
    let since = 0;
    return async (annotations = [], progress = []) => {
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
      const own = (x) => ({ ...x, updatedAt: x.updatedAt + ms });
      const body = JSON.stringify({ since, sentAt: Date.now() + ms, annotations: annotations.map(own), progress: progress.map(own) });
      const r = await (await fetch(`${base}/v1/annotations/sync`, { method: 'POST', headers, body })).json();
      since = r.now;
      return r;
    };
  };
  const HOUR = 3_600_000;

  for (const [name, off] of [['ahead', HOUR], ['behind', -HOUR]]) {
    test(`a clock ${name}: what was read or written last wins, whoever syncs first`, async () => {
      const t = Date.now();
      for (const oddFirst of [true, false]) {
        for (const oddReadLast of [true, false]) {
          const odd = await device(off);
          const right = await device(0);
          const id = `${name}-${oddFirst}-${oddReadLast}`;
          const times = oddReadLast ? { odd: t - 10_000, right: t - 600_000 } : { odd: t - 600_000, right: t - 10_000 };
          const sendOdd = () => odd([highlight(id, times.odd, { note: 'odd' })], [at(`book:${id}`, times.odd, 3)]);
          const sendRight = () => right([highlight(id, times.right, { note: 'right' })], [at(`book:${id}`, times.right, 4)]);
          if (oddFirst) (await sendOdd(), await sendRight());
          else (await sendRight(), await sendOdd());
          const { items, progress } = store.db.annotations.u1;
          assert.equal(items[id].note, oddReadLast ? 'odd' : 'right', id);
          assert.equal(progress[`book:${id}`].page, oddReadLast ? 3 : 4, id);
          assert.deepEqual(pagesOf(progress[`book:${id}`].read), [3, 4]);
        }
      }
    });
  }

  test('a device gets times on its own clock', async () => {
    const t = Date.now() - 5000;
    await (await device(0))([highlight('clock', t)], [at('book:clock', t, 4)]);
    const r = await (await device(HOUR))();
    for (const x of [r.annotations.find((a) => a.id === 'clock'), r.progress.find((p) => p.doc === 'book:clock')]) {
      assert.ok(Math.abs(x.updatedAt - (t + HOUR)) < 5000, String(x.updatedAt - t));
    }
  });

  test('an app that does not send its time cannot date things in the future; later changes still win', async () => {
    const old = await login('a@example.test');
    const t = Date.now();
    await old([highlight('future', t + HOUR)], [at('book:future', t + HOUR, 3)]);
    const { items, progress } = store.db.annotations.u1;
    for (const x of [items.future, progress['book:future']]) assert.ok(x.updatedAt <= Date.now() + 60_000);
    await new Promise((r) => setTimeout(r, 5));
    const r = await old([highlight('future', t + HOUR + 1, { note: 'second' })], [at('book:future', t + HOUR + 1, 9)]);
    assert.equal(r.accepted, 2);
    assert.equal(items.future.note + progress['book:future'].page, 'second9');
  });

  test('times saved in the future by an earlier server are brought back', () => {
    const t = Date.now();
    const db = { users: {}, annotations: { u: { items: { a: { updatedAt: t + HOUR, serverAt: t }, b: { updatedAt: t - 5, serverAt: t } }, progress: { p: { updatedAt: t + HOUR, serverAt: t } } } } };
    mountAnnotations({ post() {} }, { store: { db, save() {} }, requireSession() {}, now: Date.now });
    const { items, progress } = db.annotations.u;
    assert.deepEqual([items.a.updatedAt, items.b.updatedAt, progress.p.updatedAt], [t + 60_000, t - 5, t + 60_000]);
  });

  test('without a session: 401; too many at once: 413', async () => {
    const r = await fetch(`${base}/v1/annotations/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 401);
    const sync = await login('a@example.test');
    const many = Array.from({ length: 501 }, (_, i) => highlight(`m${i}`, Date.now()));
    assert.equal((await sync(many)).status, 413);
  });
});
