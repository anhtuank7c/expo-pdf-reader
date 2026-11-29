// Sample book server.
//
//   npm run setup-demo -- ../fixtures/book.pdf   # demo user + sealed books (once)
//   npm start                                    # http://127.0.0.1:3100
//
// /v1/… is the reader API (app.js), /admin/… the admin API (admin.js).
// Secrets, from the environment (or generated in data/ for the demo):
//   MASTER_KEYS, ACTIVE_MASTER_KEY   wrap the books' content keys (keys.js)
//   LICENSE_SIGNING_KEY              PEM, signs licenses (licenses.js)
//   ADMIN_TOKENS                     comma-separated tokens for /admin
// PLAIN_BOOKS_DIR=… also serves the PDFs of that folder unencrypted under
// /books, for the PDFium benchmark only. BENCH_LOG=1 accepts the example
// app's benchmark results (POST /bench).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import Anthropic from '@anthropic-ai/sdk';

import { AI_MODEL } from './ai.js';
import { createApp } from './app.js';
import { loadRevocations } from './attestation.js';
import { platformIntegrityFromEnv } from './platform-integrity.js';
import { localKeyProvider, rewrapAll } from './keys.js';
import { licenseSigner } from './licenses.js';
import { mountBenchLog, mountPlainBooks } from './plain.js';
import { createStore } from './store.js';

const PORT = Number(process.env.PORT ?? 3100);
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(import.meta.dirname, '..', 'data'));
const store = createStore(dataDir);
const keys = localKeyProvider({ dataDir });
const signer = licenseSigner({ dataDir });

// Keys stored in the clear by an older version, or under an old master key.
const rewrapped = rewrapAll(store, keys);
if (rewrapped) console.log(`${rewrapped} book keys wrapped with master key ${keys.activeId()}`);

let adminTokens = (process.env.ADMIN_TOKENS ?? '').split(',').map((t) => t.trim()).filter(Boolean);
if (!adminTokens.length) {
  const file = path.join(dataDir, 'admin-token.txt');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(24).toString('base64url'), { mode: 0o600 });
  adminTokens = [fs.readFileSync(file, 'utf8').trim()];
  console.warn(`WARNING: admin token read from ${file}. Use ADMIN_TOKENS outside the demo.`);
}

// ATTESTATION=off|log|require (default log). ATTEST_PACKAGES and
// ATTEST_CERT_DIGESTS (comma-separated, SHA-256 hex of the signing
// certificate) restrict which app may register.
const list = (v) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const attestation = {
  mode: process.env.ATTESTATION ?? 'log',
  revoked: await loadRevocations(dataDir, { refresh: true }),
  packages: list(process.env.ATTEST_PACKAGES),
  signatureDigests: list(process.env.ATTEST_CERT_DIGESTS),
};
console.log(`key attestation: ${attestation.mode}, ${attestation.revoked.size} revoked certificates known`);

// INTEGRITY=log|require: what to do when the app reports a debugger or a
// hooking tool (Frida, Xposed) while asking for a license.
const integrityMode = process.env.INTEGRITY ?? 'log';
// Play Integrity (PLAY_INTEGRITY_PACKAGE, PLAY_INTEGRITY_SERVICE_ACCOUNT) and
// App Attest (APP_ATTEST_APP_ID, APP_ATTEST_ROOT, APP_ATTEST_ENV);
// PLATFORM_INTEGRITY=off|log|require. See README.
const platformIntegrity = platformIntegrityFromEnv(process.env);
// The reading assistant: Claude, with this server's credentials (ANTHROPIC_API_KEY,
// or an `ant auth login` profile). AI=off turns it off; AI_DAILY_LIMIT per user.
let ai = null;
if (process.env.AI !== 'off') {
  try {
    ai = { client: new Anthropic(), dailyLimit: Number(process.env.AI_DAILY_LIMIT) || 100 };
    console.log(`AI assistant: ${AI_MODEL}, ${ai.dailyLimit} questions per user per day`);
  } catch (e) {
    console.log(`AI assistant off: ${e.message}`);
  }
}
// Google Safe Browsing for link checks (hash prefixes only): GOOGLE_SAFE_BROWSING_KEY.
const safeBrowsingKey = process.env.GOOGLE_SAFE_BROWSING_KEY || null;
console.log(`link checks: block list${safeBrowsingKey ? ' + Google Safe Browsing' : ' only (no GOOGLE_SAFE_BROWSING_KEY)'}`);
const app = createApp({ store, keys, signer, adminTokens, attestation, integrityMode, platformIntegrity, ai, safeBrowsingKey });
if (process.env.BENCH_LOG || process.env.PLAIN_BOOKS_DIR) mountBenchLog(app);
if (process.env.PLAIN_BOOKS_DIR) {
  mountPlainBooks(app, path.resolve(process.env.PLAIN_BOOKS_DIR));
  console.warn(`WARNING: serving ${process.env.PLAIN_BOOKS_DIR} unencrypted under /books (benchmark only)`);
}

// Localhost only. In production put it behind HTTPS (and pin the certificate
// in the app); this sample has no TLS of its own.
app.listen(PORT, '127.0.0.1', () => console.log(`book server on http://127.0.0.1:${PORT}, data in ${dataDir}`));
