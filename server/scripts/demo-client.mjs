#!/usr/bin/env node
// Plays the phone against a running server (npm start): login, device
// registration, license, then reads byte ranges the way PDFium does and
// checks them against the original PDF when one is given.
//
//   node scripts/demo-client.mjs [original.pdf]
import fs from 'node:fs';
import path from 'node:path';

import { BookClient } from '../client/device.js';

const base = process.env.SERVER ?? 'http://127.0.0.1:3100';
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(import.meta.dirname, '..', 'data'));
const { email, password } = JSON.parse(fs.readFileSync(path.join(dataDir, 'demo-user.json'), 'utf8'));
const original = process.argv[2];

const t = () => performance.now();
const ms = (start) => `${(performance.now() - start).toFixed(0)} ms`;

const c = new BookClient(base);
let s = t();
await c.login(email, password);
await c.register('demo-client');
console.log(`login + device registration: ${ms(s)} (device ${c.deviceId})`);

const books = await c.books();
const book = original ? books.find((b) => b.title === path.basename(original, '.pdf')) ?? books[0] : books[0];
s = t();
const l = await c.license(book.id);
console.log(`license for "${book.title}" (${(book.fileSize / 1048576).toFixed(1)} MB, ${l.chunkCount} chunks): ${ms(s)}, expires ${new Date(l.expiresAt).toISOString()}`);

// What PDFium reads to open a document: the header, then the end of the file
// (trailer and cross-reference table).
const ranges = [
  [0, 1024],
  [book.fileSize - 256 * 1024, 256 * 1024],
  [Math.floor(book.fileSize / 2), 2 * 1024 * 1024],
];
const fd = original ? fs.openSync(original, 'r') : null;
for (const [offset, length] of ranges) {
  s = t();
  const bytes = await c.read(book.id, offset, length);
  let check = '';
  if (fd) {
    const expected = Buffer.alloc(length);
    fs.readSync(fd, expected, 0, length, offset);
    check = bytes.equals(expected) ? ', identical to the original' : ', DIFFERENT from the original';
  }
  console.log(`bytes ${offset}…${offset + length} (${(length / 1024).toFixed(0)} KB): ${ms(s)}${check}`);
}
console.log(`header: ${JSON.stringify((await c.read(book.id, 0, 8)).toString('latin1'))}`);
