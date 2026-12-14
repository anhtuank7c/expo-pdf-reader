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

import { AI_DAILY_BUDGET_USD, AI_MODEL, AI_SERVER_DAILY_BUDGET_USD } from './ai.js';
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

// ATTESTATION=off|log|require (default log, require with NODE_ENV=production).
// ATTEST_PACKAGES and ATTEST_CERT_DIGESTS (comma-separated, SHA-256 hex of
// the signing certificate) restrict which app may register: require needs
// both, since without them any app on a genuine phone passes.
// ATTEST_REQUIRE_KEY_IMPORT=1 refuses Android devices without a Keystore
// import key, which otherwise get content keys they unwrap in app memory.
const list = (v) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const attestation = {
  mode: process.env.ATTESTATION ?? (process.env.NODE_ENV === 'production' ? 'require' : 'log'),
  revoked: await loadRevocations(dataDir, { refresh: true }),
  packages: list(process.env.ATTEST_PACKAGES),
  signatureDigests: list(process.env.ATTEST_CERT_DIGESTS),
  requireKeyImport: process.env.ATTEST_REQUIRE_KEY_IMPORT === '1',
};
const pinned = attestation.packages.length > 0 && attestation.signatureDigests.length > 0;
if (attestation.mode === 'require' && !pinned) {
  console.error('ATTESTATION=require needs ATTEST_PACKAGES and ATTEST_CERT_DIGESTS: any app would pass without them');
  process.exit(1);
}
console.log(`key attestation: ${attestation.mode}, ${attestation.revoked.size} revoked certificates known`);
if (attestation.mode !== 'require') console.warn(`WARNING: key attestation is ${attestation.mode}: devices that fail it still get books. Use ATTESTATION=require outside the demo.`);
else if (!attestation.requireKeyImport) console.log('Android devices without key import get RSA-wrapped content keys (ATTEST_REQUIRE_KEY_IMPORT=1 refuses them)');

// INTEGRITY=log|require: what to do when the app reports a debugger or a
// hooking tool (Frida, Xposed) while asking for a license.
const integrityMode = process.env.INTEGRITY ?? 'log';
// Play Integrity (PLAY_INTEGRITY_PACKAGE, PLAY_INTEGRITY_SERVICE_ACCOUNT) and
// App Attest (APP_ATTEST_APP_ID, APP_ATTEST_ROOT, APP_ATTEST_ENV);
// PLATFORM_INTEGRITY=off|log|require. See README.
const platformIntegrity = platformIntegrityFromEnv(process.env);
// The reading assistant: Claude, with this server's credentials (ANTHROPIC_API_KEY,
// or an `ant auth login` profile). AI=off turns it off; AI_DAILY_LIMIT questions and
// AI_DAILY_BUDGET_USD per user, AI_SERVER_DAILY_BUDGET_USD for everyone, per day.
let ai = null;
if (process.env.AI !== 'off') {
  try {
    ai = {
      client: new Anthropic(),
      dailyLimit: Number(process.env.AI_DAILY_LIMIT) || 100,
      dailyBudgetUsd: Number(process.env.AI_DAILY_BUDGET_USD) || AI_DAILY_BUDGET_USD,
      serverDailyBudgetUsd: Number(process.env.AI_SERVER_DAILY_BUDGET_USD) || AI_SERVER_DAILY_BUDGET_USD,
    };
    console.log(`AI assistant: ${AI_MODEL}, ${ai.dailyLimit} questions and $${ai.dailyBudgetUsd} per user per day, $${ai.serverDailyBudgetUsd} in all`);
  } catch (e) {
    console.log(`AI assistant off: ${e.message}`);
  }
}
// Google Safe Browsing for link checks (hash prefixes only): GOOGLE_SAFE_BROWSING_KEY.
const safeBrowsingKey = process.env.GOOGLE_SAFE_BROWSING_KEY || null;
console.log(`link checks: block list${safeBrowsingKey ? ' + Google Safe Browsing' : ' only (no GOOGLE_SAFE_BROWSING_KEY)'}`);
// TRUST_PROXY: behind a proxy, how many hops (or "loopback") to trust for the
// client's address, which the login limits count per address.
const trustProxy = /^\d+$/.test(process.env.TRUST_PROXY ?? '') ? Number(process.env.TRUST_PROXY) : (process.env.TRUST_PROXY ?? false);
// Optional private overlay (gitignored server/private/): if ../private/overlay.js
// is present it can gate paid features and add routes; without it (a clean
// public clone) the server runs fully open. SUBSCRIPTIONS=off|require.
let overlay = null;
try {
  const makeOverlay = (await import('../private/overlay.js')).default;
  overlay = await makeOverlay({ store, now: () => Date.now(), mode: process.env.SUBSCRIPTIONS ?? 'off' });
  console.log(`private overlay loaded (subscriptions: ${process.env.SUBSCRIPTIONS ?? 'off'})`);
} catch (e) {
  if (e?.code !== 'ERR_MODULE_NOT_FOUND') throw e;
}
const extraRoutes = (app, ctx) => {
  if (process.env.BENCH_LOG || process.env.PLAIN_BOOKS_DIR) mountBenchLog(app);
  if (process.env.PLAIN_BOOKS_DIR) {
    mountPlainBooks(app, path.resolve(process.env.PLAIN_BOOKS_DIR));
    console.warn(`WARNING: serving ${process.env.PLAIN_BOOKS_DIR} unencrypted under /books (benchmark only)`);
  }
  overlay?.routes(app, ctx);
};
const app = createApp({ store, keys, signer, adminTokens, attestation, integrityMode, platformIntegrity, ai, safeBrowsingKey, trustProxy, access: overlay?.access, extraRoutes });

// Localhost only. In production put it behind HTTPS (and pin the certificate
// in the app); this sample has no TLS of its own.
// Ctrl-C or a stop: write what is pending first (store.js).
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
app.listen(PORT, '127.0.0.1', () => console.log(`book server on http://127.0.0.1:${PORT}, data in ${dataDir}`));
