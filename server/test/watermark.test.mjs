// The forensic mark: drawn over a page-like image the way the reader draws
// it, read back from the PNG, and traced to its license by the admin API.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BookClient } from '../client/device.js';
import { createApp } from '../src/app.js';
import { hashPassword, randomId } from '../src/crypto.js';
import { grant, ingest } from '../src/ingest.js';
import { localKeyProvider } from '../src/keys.js';
import { licenseSigner } from '../src/licenses.js';
import { createStore } from '../src/store.js';
import { decodeMark, decodePng, drawMark, encodePng, fingerprint } from '../src/watermark.js';

/** A white page with gray "lines of text" and a dark picture, like a scan. */
function page(width = 1080, height = 1500, seed = 1) {
  const data = Buffer.alloc(width * height * 4, 255);
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let line = 60; line < height - 300; line += 34) {
    for (let x = 60; x < width - 60; x++) {
      if (rnd() < 0.35) continue;
      for (let y = line; y < line + 18; y++) {
        if (rnd() < 0.5) {
          const d = (y * width + x) * 4;
          data[d] = data[d + 1] = data[d + 2] = 30 + Math.floor(rnd() * 60);
        }
      }
    }
  }
  for (let y = height - 280; y < height - 40; y++) {
    for (let x = 200; x < 880; x++) {
      const d = (y * width + x) * 4;
      data[d] = 40 + ((x * 7 + y * 3) % 90);
      data[d + 1] = 60 + ((x + y) % 70);
      data[d + 2] = 90;
    }
  }
  return { width, height, data };
}

describe('the mark', () => {
  test('reads back from a busy page, at any offset', () => {
    const id = randomId();
    const img = page();
    drawMark(img, id, 13, 29); // the reader starts below a header, not at 0, 0
    const mark = decodeMark(decodePng(encodePng(img)));
    assert.equal(mark?.fingerprint, fingerprint(id));
    assert.ok(mark.confidence > 3, `confidence ${mark.confidence}`);
  });

  test('is invisible: at most 6 levels out of 255, on a few pixels', () => {
    const img = page();
    const before = Buffer.from(img.data);
    drawMark(img, randomId());
    let changed = 0;
    let maxDelta = 0;
    for (let i = 0; i < img.data.length; i++) {
      const d = Math.abs(img.data[i] - before[i]);
      if (d) changed++;
      maxDelta = Math.max(maxDelta, d);
    }
    assert.ok(maxDelta <= 6, `max delta ${maxDelta}`);
    assert.ok(changed / img.data.length < 0.06, `changed ${changed / img.data.length}`);
  });

  test('a page without a mark reads as nothing', () => {
    assert.equal(decodeMark(page()), null);
  });
});

describe('POST /admin/trace', () => {
  const ADMIN = randomId(24);
  const PASSWORD = randomId(12);
  let dir, server, base, store, book;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-trace-'));
    store = createStore(path.join(dir, 'data'));
    const keys = localKeyProvider({ dataDir: store.dir, env: {}, log: () => {} });
    const signer = licenseSigner({ dataDir: store.dir, env: {}, log: () => {} });
    store.db.users.u1 = { id: 'u1', email: 'leaker@example.test', password: hashPassword(PASSWORD) };
    const pdf = path.join(dir, 'b.pdf');
    fs.writeFileSync(pdf, Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(100_000), Buffer.from('\n%%EOF\n')]));
    book = await ingest(store, keys, pdf);
    grant(store, 'u1', book.id);
    const app = createApp({ store, keys, signer, adminTokens: [ADMIN], log: () => {} });
    await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('a leaked screenshot names the license, the user and the device', async () => {
    const c = new BookClient(base);
    await c.login('leaker@example.test', PASSWORD);
    await c.register('Leaky phone');
    const l = await c.license(book.id);
    const img = page(1080, 1500, 7);
    drawMark(img, l.licenseId, 0, 140);
    const res = await fetch(`${base}/admin/trace`, { method: 'POST', headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'image/png' }, body: encodePng(img) });
    assert.equal(res.status, 200);
    const found = await res.json();
    assert.equal(found.license.id, l.licenseId);
    assert.equal(found.user.email, 'leaker@example.test');
    assert.equal(found.device.name, 'Leaky phone');
  });
});
