#!/usr/bin/env node
// Creates the demo user and seals the PDFs given as arguments for them.
//
//   node scripts/setup-demo.mjs ../fixtures/book.pdf …
//
// The demo user's password is generated here and written to
// data/demo-user.json (git-ignored), which the demo client reads.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { hashPassword, randomId } from '../src/crypto.js';
import { grant, ingest } from '../src/ingest.js';
import { localKeyProvider } from '../src/keys.js';
import { createStore } from '../src/store.js';

const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(import.meta.dirname, '..', 'data'));
const store = createStore(dataDir);
const keys = localKeyProvider({ dataDir, log: () => {} });
const credentialsFile = path.join(dataDir, 'demo-user.json');

let demo = fs.existsSync(credentialsFile) ? JSON.parse(fs.readFileSync(credentialsFile, 'utf8')) : null;
if (!demo) {
  demo = { email: 'reader@example.test', password: crypto.randomBytes(12).toString('base64url') };
  const id = randomId(9);
  store.db.users[id] = { id, email: demo.email, password: hashPassword(demo.password) };
  store.save();
  fs.writeFileSync(credentialsFile, JSON.stringify(demo, null, 2));
  console.log(`demo user ${demo.email} created, password in ${credentialsFile}`);
}
const user = store.userByEmail(demo.email);

// The example app reads these at bundle time (Expo inlines EXPO_PUBLIC_*).
// Git-ignored, like data/.
const envFile = path.join(import.meta.dirname, '..', '..', 'example', '.env.local');
fs.writeFileSync(envFile, `EXPO_PUBLIC_DEMO_EMAIL=${demo.email}
EXPO_PUBLIC_DEMO_PASSWORD=${demo.password}
`);

for (const pdf of process.argv.slice(2)) {
  const started = Date.now();
  const book = await ingest(store, keys, pdf);
  grant(store, user.id, book.id);
  console.log(`${book.duplicate ? 'already sealed' : 'sealed'} ${book.title}: ${book.id}, ${book.chunkCount} chunks, ${((Date.now() - started) / 1000).toFixed(1)} s`);
}
