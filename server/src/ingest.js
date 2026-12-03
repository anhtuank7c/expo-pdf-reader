// Seals a PDF into the store, once per book, at upload time: a random content
// key, chunks encrypted with AES-256-GCM (crypto.js), and the content key
// stored only wrapped by the master key (keys.js).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { CHUNK_SIZE, SEALED_CHUNK_SIZE, TAG_SIZE, randomId, sealChunk } from './crypto.js';
import { normalizeGrant } from './licenses.js';
import { map } from './store.js';

/** Throws unless the file looks like a PDF: a header at the start, %%EOF near the end. */
export function checkPdf(file) {
  const size = fs.statSync(file).size;
  if (size < 64) throw new Error('file too small to be a PDF');
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(1024);
    fs.readSync(fd, head, 0, head.length, 0);
    if (!head.includes('%PDF-')) throw new Error('not a PDF (no %PDF- header)');
    const tail = Buffer.alloc(Math.min(2048, size));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    if (!tail.includes('%%EOF')) throw new Error('not a complete PDF (no %%EOF at the end)');
  } finally {
    fs.closeSync(fd);
  }
}

export async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Seals `pdfPath`. A file already in the store (same SHA-256) is not sealed
 * twice: the existing book is returned with `duplicate: true`.
 */
export async function ingest(store, keys, pdfPath, { title, sha256 } = {}) {
  checkPdf(pdfPath);
  const hash = sha256 ?? (await sha256File(pdfPath));
  const existing = Object.values(store.db.books).find((b) => b.sha256 === hash && !b.deletedAt);
  if (existing) return { ...existing, duplicate: true };

  const id = randomId(9);
  const key = crypto.randomBytes(32);
  const noncePrefix = crypto.randomBytes(4);
  const fileSize = fs.statSync(pdfPath).size;
  const chunkCount = Math.ceil(fileSize / CHUNK_SIZE);
  const input = fs.openSync(pdfPath, 'r');
  const output = fs.openSync(store.sealedPath(id), 'w');
  const buf = Buffer.alloc(CHUNK_SIZE);
  try {
    for (let i = 0; i < chunkCount; i++) {
      const n = fs.readSync(input, buf, 0, CHUNK_SIZE, i * CHUNK_SIZE);
      fs.writeSync(output, sealChunk(key, noncePrefix, id, i, buf.subarray(0, n)), 0, n + TAG_SIZE, i * SEALED_CHUNK_SIZE);
    }
  } finally {
    fs.closeSync(input);
    fs.closeSync(output);
  }
  store.db.books[id] = {
    id,
    title: (title ?? path.basename(pdfPath, path.extname(pdfPath))).slice(0, 200),
    fileSize,
    chunkCount,
    lastSealedSize: fileSize - (chunkCount - 1) * CHUNK_SIZE + TAG_SIZE,
    sha256: hash,
    addedAt: Date.now(),
  };
  // Wrapped by the master key: the database never holds the key itself.
  store.db.keys[id] = { ...keys.wrap(key, id), noncePrefix: noncePrefix.toString('base64') };
  key.fill(0);
  store.save();
  return store.db.books[id];
}

/** Gives `userId` the right to read `bookId`, with its policy (licenses.js). */
export function grant(store, userId, bookId, policy = {}) {
  const grants = (store.db.entitlements[userId] ??= map());
  grants[bookId] = { ...normalizeGrant(policy), grantedAt: Date.now() };
  store.save();
  return grants[bookId];
}
