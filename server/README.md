# Sample book server

[Tiếng Việt](README.vi.md)

An Express server that encrypts books on upload and streams them to the reader in sealed chunks, with device-bound, signed licenses. A leaked link, a stolen session token, a copy of the app's cache or a dump of the database is not enough to get a book. It uses Node's built-in `crypto` only; Express is the one dependency.

```bash
npm install                                   # in the repository root
npm run setup-demo --workspace server -- ../fixtures/book.pdf   # demo user + sealed book
npm run server                                # http://127.0.0.1:3100
npm run demo --workspace server -- ../fixtures/book.pdf         # plays the phone, checks the bytes
npm test --workspace server                   # 100 tests: DRM, device trust, annotation backup, AI assistant, link checks, the legitimate path, the attacks
```

`setup-demo` creates `reader@example.test` with a generated password, written to `server/data/demo-user.json`. Everything under `server/data/` (users, wrapped keys, sealed books, demo secrets, audit log) is ignored by git.

## Secrets

| Variable | What | Demo fallback |
| --- | --- | --- |
| `MASTER_KEYS`, `ACTIVE_MASTER_KEY` | Master keys that wrap the books' content keys, `{"id":"<base64 32 bytes>"}` | `data/master-keys.json` |
| `LICENSE_SIGNING_KEY` | ECDSA P-256 private key (PEM) that signs licenses | `data/license-signing-key.pem` |
| `GOOGLE_SAFE_BROWSING_KEY` | Google Safe Browsing for link checks (only hash prefixes are sent) | none: block list only |
| `ANTHROPIC_API_KEY` | Claude API key of the AI assistant (`AI=off` to turn it off; per day `AI_DAILY_LIMIT` questions and `AI_DAILY_BUDGET_USD` per user, default 100 and $2, `AI_SERVER_DAILY_BUDGET_USD` for everyone, default $100) | none: the assistant answers 503 |
| `ADMIN_TOKENS` | Comma-separated tokens for `/admin` | `data/admin-token.txt` |
| `TRUST_PROXY` | Behind a proxy: hops to trust (or `loopback`) for the client's address, which the login limits count | not trusted |

The server prints a warning whenever it uses a demo fallback. Outside the demo, keep them in a secret manager, or better, replace the master keys with a KMS (below).

## DRM

### Encryption at upload

1. **Upload:** `PUT /admin/books?title=…` with the PDF as the body. The file is streamed to disk and hashed on the way (a 500 MB book never sits in memory), checked to be a PDF (`%PDF-` header, `%%EOF` at the end), and refused above 2 GB. A file already in the store (same SHA-256) is not sealed twice.
2. **Sealing:** a random 256-bit content key per book. The PDF is cut into 256 KiB chunks, each sealed with AES-256-GCM (nonce = `noncePrefix ‖ chunk index`, additional data `"<bookId>:<index>"`). The 455 MB test book seals in under a second.
3. **Storing the key:** the content key is wrapped by the active master key (AES-256-GCM, bound to the book id) and only the wrapped form is saved. The temporary upload is deleted.

The sealed file is useless without its key, so it can sit on a CDN or in object storage.

### Key management (envelope encryption)

- `db.json` holds `{ kek, wrapped, noncePrefix }` per book, never a key. A database dump or backup alone reveals no book.
- **Rotation:** add a master key to `MASTER_KEYS`, make it `ACTIVE_MASTER_KEY`, restart, then `POST /admin/keys/rewrap`. Every book key is re-wrapped (32 bytes each); the sealed books are not touched. The old master key can then be removed.
- Keys stored in the clear by an older version are wrapped automatically at startup.
- **With a KMS:** `keys.js` needs two calls, `wrap(dataKey, bookId)` and `unwrap(record, bookId)`. AWS KMS, Google Cloud KMS or HashiCorp Vault Transit implement them, and the master key then never enters the server.

### Admin API

```
PUT    /admin/books?title=…                upload a PDF (body: the file), sealed on arrival
GET    /admin/books
DELETE /admin/books/:id                    delete the book and its key (crypto-shredding)
POST   /admin/users                        { email, password (10+ characters) }
GET    /admin/users
PUT    /admin/users/:userId/books/:bookId  give the right to read, with a policy
DELETE /admin/users/:userId/books/:bookId  take it back
POST   /admin/keys/rewrap                  re-wrap every book key under the active master key
GET    /admin/devices                      devices with their attestation, platform and integrity results
GET    /admin/alerts                       latest alerts (attestation, platform integrity, tampering, quota)
GET    /admin/links/blocklist              domains blocked by /v1/links/check (PUT: replace, one per line)
GET    /admin/ai/usage                     AI assistant use per user and day (requests, tokens, estimated cost)
POST   /admin/trace                        a leaked screenshot (PNG body) → the license, user and device
```

`Authorization: Bearer <admin token>`, compared in constant time. Every change is appended to `data/audit.jsonl` with the time, the token (a hash prefix), the IP and the details. Deleting a book also deletes its key: any copy of the sealed file left in a backup, a CDN or a phone becomes noise.

### Policies

A right to read (`PUT /admin/users/:userId/books/:bookId`) carries a policy:

| Field | Default | Meaning |
| --- | --- | --- |
| `kind` | `purchase` | `rental` ends at `expiresAt` (ISO date or ms) |
| `offlineDays` | `7` | How long a license works without the server; `0` means online only (licenses of 1 hour) |
| `maxDevices` | `3` | Devices holding a live license for this book at once; one more gets `409 device_limit` |
| `canPrint`, `canCopy` | `false` | Passed to the reader in the license |
| `watermark` | `true` | The reader draws the user's mark on every page |

A license never outlives a rental. Changing or taking back a right revokes the user's licenses for that book at once.

### Signed licenses

`POST /v1/books/:id/license` returns the license signed with ECDSA P-256 over its canonical JSON (keys sorted, no spaces). It holds the device, the expiry, the rights, the watermark and the content key wrapped to the device's RSA key. The public key is at `GET /v1/license-key`.

The app trusts the key it ships (`licenseKey` of `secureLogin`), or else pins the server's on first use, and checks the signature whenever it receives a license or reads one from disk. A license edited on the phone (a later expiry, `canCopy: true`) fails, also offline.

### Revocation

- While online, the app asks `POST /v1/licenses/:id/check` (with its integrity signals) when it opens a book; `GET /v1/licenses/:id` gives the same status without them. If the license was revoked, the app deletes the license, the cached chunks and the thumbnails, and shows that access ended.
- A chunk request on a revoked license gets `403 license_revoked`, or `access_ended` / `license_expired`, and the app wipes the book when it closes.
- Offline, a license works until its offline period ends: that is what the period is for.

### Watermark

The license carries `re•••@example.test · <license id prefix>`, and the reader draws it faintly and diagonally over every page. A screenshot or a photo of the screen still names the copy's owner without showing the full address, and the license id leads to the user and device in the database.

**Not done: stamping the PDF on the server.** The server could write the mark into the PDF itself, which also survives a broken reader on a rooted phone. Each user would then need their own sealed copy (455 MB for the test book, sealed per user), and writing into PDFs safely needs a PDF library (qpdf, pdf-lib). Worth it for high-value titles; the reader's watermark covers the common leaks.

## Device trust (advanced DRM)

Five layers on top of the DRM above, each with an environment switch so a deployment can start in `log` (record and alert) and move to `require` (refuse) once it knows its users' devices.

### 1. Key attestation (`ATTESTATION=off|log|require`, default `log`, `require` with `NODE_ENV=production`)

The app generates its keys with the server's one-time challenge (`GET /v1/attestation/challenge`), in StrongBox when the phone has it, otherwise the TEE, and sends their certificate chains. The server checks, with its own DER reader and no dependency:

- the chain leads to one of Google's attestation roots (`src/attestation-roots.json`), and no certificate is in Google's revocation list (`data/attestation-status.json`, refreshed daily);
- the leaf attests the key being registered, with our challenge, in secure hardware (TEE or StrongBox, not software);
- the device is locked with a verified boot (root of trust), and its security patch level;
- the app: `ATTEST_PACKAGES` (package names) and `ATTEST_CERT_DIGESTS` (SHA-256 of the signing certificates), comma-separated. `require` refuses to start without both: any app on a genuine phone would pass.

The result is kept on the device record (`GET /admin/devices`). In `require` mode, a device that fails cannot register, and one registered earlier gets no license (403 `device_not_trusted`). Measured: the Redmi Note 8 Pro attests its keys in the TEE, and is refused because its bootloader is unlocked.

### 2. Content keys never in the app (Android 9+)

The device registers a third key, an RSA `PURPOSE_WRAP_KEY` key in the Keystore. The license then carries the content key as a `SecureKeyWrapper` (`src/securekey.js`): the AES key encrypted with an ephemeral AES key, itself wrapped with RSA-OAEP (SHA-256, MGF1-SHA-1), with an authorization list that only allows AES-256-GCM decryption. The Keystore unwraps and imports it itself (`WrappedKeyEntry`): the book key exists only inside secure hardware, and the app decrypts chunks with a key handle it cannot read. Older devices fall back to the RSA-wrapped key of the DRM above; `ATTEST_REQUIRE_KEY_IMPORT=1` counts a device without an import key as failing attestation, so that a modified app cannot skip it to get keys it unwraps in memory. Measured: importing the key takes 30 to 37 ms, once per book.

### 3. Tampering signals and obfuscation (`INTEGRITY=log|require`, default `log`)

With every license request and every license check before reopening a book, the app sends (in the signed body) what `IntegrityCheck.kt` sees: a debugger, a tracer (`TracerPid`), Frida (its libraries in `/proc/self/maps`, its port 27042), Xposed or LSPosed, an `su` binary, test-keys, an emulator, a debuggable build. They are recorded on the device and raised as `integrity` alerts; in `require` mode a debugger or a hooking tool gets 403 `tampering_detected`. Release builds run R8 (`example/plugins/withReleaseShrinking.js`), which also obfuscates the code; the module's keep rules keep what native code calls by name.

Each signal can be hidden by a determined attacker: they raise the cost of the cheap attacks and leave a trace, they prove nothing.

### 4. No screenshots (`allowScreenshots` in the policy, default `false`)

The reader sets `FLAG_SECURE` on its window unless the license allows screenshots: screenshots, screen recordings and the recent-apps preview come out black, and the window is hidden from non-secure displays (casting, mirroring). The policy is per grant, so a publisher can allow screenshots for one title.

A library is not covered by `FLAG_SECURE`, so the first page of a book is shown there as its cover only if the grant says so: `allowCover` (default `false`), for books whose cover is public although their content is not. Leave it off when the first page is itself the content (a notice, a contract).

### 5. Forensic watermark and alerts

Besides the visible watermark, the reader draws an invisible mark over everything (`ForensicMark.kt`): 32 bits derived from the license id and their CRC-32, as 2 × 2 dots darker than the page by 6 levels out of 255, in a 48-pixel tile repeated in screen pixels. It is invisible to the eye, but a screenshot or screen recording that gets out (from a device where `FLAG_SECURE` was allowed or bypassed) leads back to its license:

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" --data-binary @leak.png http://127.0.0.1:3100/admin/trace
# → { fingerprint, confidence, license: { id, bookId, … }, user: { email }, device: { name, attestation } }
```

The decoder (`src/watermark.js`, PNG decoding included) averages each position of the tile over the whole image, ignoring the edges of text and pictures, and only answers when the CRC matches with a clear separation. Measured: a real screenshot of the Redmi traces with a confidence of 129 (3 is the minimum), crops of 250 × 330 pixels still trace, 50 of 50 synthetic pages with text and pictures, and no false match on unmarked pages. It does not survive a photo of the screen, resizing or strong JPEG compression: the visible watermark covers those.

`GET /admin/alerts` lists what deserves a look: failed attestation or platform integrity, tampering signals, exhausted daily quotas.

### Play Integrity and App Attest (`PLATFORM_INTEGRITY=off|log|require`)

The platform's own verdict at registration, with the same challenge (`src/platform-integrity.js`). Off unless configured; what you need to set up:

**Android, Play Integrity.** Only meaningful for an app installed from Google Play.

1. Play Console: link the app to a Google Cloud project (App integrity → Play Integrity API), and enable the Play Integrity API in that project.
2. Google Cloud: create a service account, download its JSON key, and keep it as a secret.
3. The app: add `implementation "com.google.android.play:integrity:<version>"` and pass the project number: `secureLogin(server, email, password, { cloudProjectNumber })`. The module calls the library by reflection, so apps that do not want it carry nothing.
4. The server: `PLAY_INTEGRITY_PACKAGE=<package>`, `PLAY_INTEGRITY_SERVICE_ACCOUNT=<path of the JSON key>`, optionally `PLAY_INTEGRITY_LICENSED=1` (the user got the app from Play).

The server has Google decrypt the token and checks the package, the nonce (base64url of `SHA256(challenge + "|" + signKey + "|" + wrapKey)`, the keys as sent: a token is worth nothing for other keys), its age (5 minutes), `PLAY_RECOGNIZED` and `MEETS_DEVICE_INTEGRITY`.

**iOS, App Attest.** The module does it when the server asks for platform integrity. With `ATTESTATION=require`, an attestation that passes takes the place of Android's key attestation; it vouches for the app, not for where the keys are kept.

1. Xcode: the App Attest capability (`com.apple.developer.devicecheck.appattest-environment`: `production` or `development`).
2. The app: `DCAppAttestService.shared.generateKey`, then `attestKey(keyId, clientDataHash: SHA256(challenge + "|" + signKey + "|" + wrapKey))` (the strings as sent, in UTF-8), so that the attestation is worth nothing for other keys, and send `platform: { kind: "appattest", challenge, keyId, attestation }` (base64) with the registration.
3. The server: `APP_ATTEST_APP_ID=<team id>.<bundle id>`, `APP_ATTEST_ROOT=<path of Apple_App_Attestation_Root_CA.pem>` (from https://www.apple.com/certificateauthority/), `APP_ATTEST_ENV=production|development`.

The server verifies the attestation offline: the chain up to Apple's root, the nonce in the leaf certificate, the key id, the app id hash, a counter of 0 and the environment.

Tested: Play Integrity against a stand-in for Google's API (the OAuth assertion is checked too), App Attest against a chain built the way Apple builds it under a test root, and the registration in `require` mode. On the Redmi, in `log` mode, the device registers and the server records why there is no verdict (the demo app does not include the Play library). Neither can be fully tested here: Play Integrity needs the app published through Play Console with your Cloud project, App Attest needs an Apple developer account, a Mac and an iPhone.

## What it protects against

| Threat | Defense |
| --- | --- |
| A download link leaks | There is no fixed link. Every chunk request carries a session token and a signature by the device |
| A session token or cookie leaks | No cookies. The token alone gets a 401: each request is also signed with the device's ECDSA P-256 key, which lives in the Android Keystore or the iOS Secure Enclave and cannot be exported |
| A request is captured and replayed, or its range changed | The signature covers the method, the path with its query, a timestamp (±60 s), a one-time nonce, the license and the body's SHA-256 |
| Traffic is read in the middle | HTTPS with certificate pinning in production (`pins` of `secureLogin`). On top of that the chunks are AES-256-GCM ciphertext |
| The app's cache is copied off the phone | The cache holds the sealed chunks as they came, and thumbnails encrypted with the book's key. The content key reaches the device wrapped to its RSA key (in the Keystore) |
| The database or a backup leaks | Content keys are stored wrapped by the master key (or a KMS) |
| A license is edited to extend it or add rights | Signed by the server, checked by the app, also offline |
| Access is taken back | Revoked at once online, the cached book is wiped; offline until the license period ends |
| A chunk is modified, swapped or taken from another book | GCM's tag, with `"<bookId>:<chunkIndex>"` as additional data |
| One account shared by many people | At most 3 devices per account, a device limit per book, device revocation |
| A client scrapes a whole book | Per-user token bucket, all their devices together (128 chunks at once, then 16 per second, about 4 MB/s; the app waits out a short 429) and a daily quota per user and book (3 times the book, once per device), answered with 429 and `Retry-After` |
| A reader leaks pages (screenshots, screen recordings) | Blocked by `FLAG_SECURE`; when a policy allows them, traced by the invisible mark (`/admin/trace`) |
| A reader photographs the screen | Not prevented; traced by the visible watermark |
| A patched app, a debugger or Frida grabs decrypted pages | Tampering signals (refused in `INTEGRITY=require`), R8 obfuscation, and the content key held by the Keystore (Android 9+) |
| A rooted phone or an emulator, a re-signed app | Key attestation (locked bootloader, verified boot, our signing certificate) and Play Integrity / App Attest |

What it does not stop: a determined attacker who defeats the checks on their own device (a hidden root, an unlisted hook, a leaked attestation key) and reads rendered pages from memory, or anyone who photographs the screen. No DRM stops those; the watermarks make them traceable.

## Reader API

```
POST   /v1/auth/login                  { email, password } → { token, expiresAt }      session: 1 h, 20 per user; 429 too_many_attempts
                                       after 5 wrong passwords for an email (or 30 from an address) in 15 min
POST   /v1/auth/device       signed     a new session for a registered device, no password (expired session, server restart)
POST   /v1/auth/logout
GET    /v1/attestation/challenge       one-time challenge (5 min) → { challenge, mode, platform }
POST   /v1/devices          signed     { password, name, signKey, wrapKey, importKey?, attestation?, platform?, replaces? } → { deviceId, replaced }   max 3; the password again (403 password_required without it, counted like logins); `replaces`: this user's device revoked once the new keys are accepted
DELETE /v1/devices/:id               { password } or signed by another device of the user → revokes the device and its licenses
GET    /v1/license-key                 public key that signs licenses
GET    /v1/books                       the books the user may read, with their kind and rental end
POST   /v1/books/:id/license signed    { integrity } → signed license (403 rental_ended, device_not_trusted, tampering_detected; 409 device_limit)
GET    /v1/licenses/:id      signed    → { status: active | revoked | expired }
POST   /v1/licenses/:id/check signed   { integrity } → the same, with the tampering signals (before reopening a book)
POST   /v1/links/check                 { url } → { verdict: safe | malicious | unknown, threats, source }: block list and Google
                                       Safe Browsing v5 (hash prefixes only; src/links.js)
POST   /v1/ai/ask                      { task, pages: [{ page, text } | { page, image }], question?, selection?, history?, bookId? }
                                       → { answer, refused, model, usage, costUsd }: the reading assistant (src/ai.js; 403 ai_not_allowed,
                                       429 ai_daily_limit (questions or dollars), 429 ai_busy (one question at a time), 503 when not set up
                                       or the server's daily budget is spent)
POST   /v1/annotations/sync            { since, sentAt, annotations, progress } → { now, annotations, progress, refused }: highlights, notes, handwriting,
                                       bookmarks and reading progress of the user; the newer updatedAt wins, deletions are tombstones,
                                       pages read on any device stay read; kept whole or refused, 64 MB per user; sentAt: the clock of
                                       the device, allowed for when it is off (src/annotations.js)
GET    /v1/books/:id/chunks?from&count signed + X-License-Id → sealed chunks (count ≤ 8)
```

Signed requests add these headers to `Authorization: Bearer <token>`:

| Header | Value |
| --- | --- |
| `X-Device-Id` | From `POST /v1/devices` (absent while registering: the signature then proves the caller holds the key being registered) |
| `X-Timestamp` | Milliseconds since 1970, within 60 s of the server's clock |
| `X-Nonce` | 16 to 64 random URL-safe characters, never reused |
| `X-License-Id` | For chunk requests |
| `X-Signature` | Base64 DER ECDSA (SHA-256) over the canonical request below |

```
METHOD \n /path?query \n timestamp \n nonce \n licenseId (or empty) \n sha256-hex(body)
```

Device keys, generated on the phone:

| Key | Algorithm | Sent as |
| --- | --- | --- |
| `signKey` | ECDSA P-256, `SHA256withECDSA` | X.509 SubjectPublicKeyInfo base64 (Android `getEncoded()`), or the raw 65-byte point (iOS) |
| `wrapKey` | RSA 2048 or more, OAEP with SHA-1 and MGF1-SHA-1 (the combination every Android Keystore version supports) | X.509 SubjectPublicKeyInfo base64 |

## Before production

- HTTPS only, with certificate pinning in the app (`pins`), and the server behind a proxy that sets the client IP for rate limits (`TRUST_PROXY`).
- A KMS for the master keys and the license signing key; records in a database (this sample rewrites `db.json` whole, at most once per 200 ms); sealed books in object storage.
- Admin access through your SSO instead of static tokens, and the audit log shipped somewhere append-only.
- Sessions, nonces and rate-limit counters in a shared store (Redis) when there is more than one server process.
- `ATTESTATION=require`, `INTEGRITY=require` and `PLATFORM_INTEGRITY=require` once the alerts show what your users' devices look like.
- The license public key shipped inside the app (`licenseKey`) instead of pinned on first use.
- `GET /admin/alerts` watched, or forwarded to your alerting.
- Unlike this sample, never serve plain PDFs (`PLAIN_BOOKS_DIR`, for the PDFium benchmark only).
