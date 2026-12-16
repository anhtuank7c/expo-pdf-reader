# Protected books

**English** | [Tiếng Việt](../vi/PROTECTED-BOOKS.md)

Related: [Architecture](ARCHITECTURE.md), [Integration guide](INTEGRATION.md), [server/README.md](../../server/README.md)

A protected book is read from your server without the PDF ever being on the phone in the clear. This document describes the client in the module and the sample server in `server/`: how a device proves who it is, how a book is sealed, delivered and cached, what works offline, and which attacks are covered.

## Contents

1. [Goal and threat model](#1-goal-and-threat-model)
2. [The flow](#2-the-flow)
3. [Device keys](#3-device-keys)
4. [Signed requests](#4-signed-requests)
5. [Licenses](#5-licenses)
6. [Sealed chunks](#6-sealed-chunks)
7. [The cache on the phone](#7-the-cache-on-the-phone)
8. [Offline reading and revocation](#8-offline-reading-and-revocation)
9. [Screenshots and leaks](#9-screenshots-and-leaks)
10. [Integrity signals](#10-integrity-signals)
11. [The sample server](#11-the-sample-server)
12. [What it does not stop](#12-what-it-does-not-stop)

## 1. Goal and threat model

A link to a PDF, or a session token, is easy to share. The design makes the book usable only on a device the server registered, and only while its license holds:

| Attack | Answer |
| --- | --- |
| A leaked download link or session token | Every chunk request is signed with a device key that cannot leave the phone's hardware |
| A replayed or edited request (another range, another book) | The signature covers the method, path, query, time, a nonce and the body; nonces are remembered, and the time must be within 60 s |
| Copying the app's files to another phone | The cache is ciphertext, and the key to read it is wrapped to this device's key |
| An edited license on the phone | Licenses are signed by the server (ECDSA P-256) and checked offline too |
| A chunk changed or moved to another place or book | AES-GCM with the book and the chunk index in the authenticated data |
| A stolen session token | Adding a device takes the password again, and removing one takes the password or a signature by another of the user's devices: a token alone cannot register the thief's keys |
| Guessing passwords | 5 wrong passwords per email (30 per address) in 15 minutes, then a wait; the same work and answer whether the email has an account or not |
| A shared phone, a backup | Stored licenses are kept per user, so the next person to sign in does not read offline with them; the offline password check is PBKDF2-HMAC-SHA-256 (310 000 rounds); on iOS the device's records are left out of backups, and the example app turns Android backups off (`allowBackup: false`) |
| Account sharing | At most 3 devices per account; one live license per device and book |
| Scraping a whole book | A rate limit per user (all their devices together, so a new registration starts nothing afresh), and a daily quota of 3 x the book's chunks per user |
| Screenshots and screen recording | `FLAG_SECURE` on Android, a secure container on iOS (around the page and the reader's own views: text view, sheets, answers), when the license does not allow them |
| A leaked screenshot | An invisible mark that traces it back to the license |
| Root, emulators, hooking frameworks, a re-signed app | Key attestation and Play Integrity / App Attest at registration; integrity signals with every license check |

## 2. The flow

![A protected book](../diagrams/svg/en/3-protected-book.svg)

1. `secureLogin(server, email, password)`: a session, then the device registers if it never did.
2. Registration: the module makes its keys in the Keystore (Secure Enclave on iOS), asks the server for a one-time challenge, and sends the public keys with their attestation and the password again. It registers only while signing in; a device the server no longer knows signs in again.
3. Opening `{ bookId }`: a signed request for a license. The license carries the book's content key, wrapped for this device.
4. The key is imported into the Keystore (Android 9+) or unwrapped in memory.
5. PDFium asks for bytes; the source fetches the sealed chunks that hold them, in signed batches, and keeps them on disk as they arrived.
6. Each chunk is decrypted in memory when PDFium reads it.

## 3. Device keys

| Key | Android | iOS | Used to |
| --- | --- | --- | --- |
| sign | EC P-256 in the Keystore (StrongBox first, then the TEE) | P-256 in the Secure Enclave (or the Keychain) | Sign every request |
| wrap | RSA-2048, OAEP | RSA in the Keychain | Unwrap a content key (fallback) |
| import | RSA-2048 `PURPOSE_WRAP_KEY` (Android 9+) | none | Import a content key into the Keystore |

- Private keys cannot be exported: someone who copies the app's files, or steals a token, still cannot sign or unwrap.
- OAEP uses SHA-1 with MGF1-SHA-1 for unwrapping: the only combination every Android Keystore version supports.
- Two key slots: new keys are made in the other slot and used only once the server accepted them, so a failed registration leaves the device as it was.
- Attestation: Android sends the certificate chains of the keys, made with the server's challenge; the server checks the Google root, the revocation list, TEE or StrongBox, a locked bootloader with verified boot, and the package name and signing certificate. iOS uses App Attest over the challenge and the keys.

## 4. Signed requests

```
METHOD \n path?query \n timestamp \n nonce \n licenseId \n sha256(body)
```

Headers: `X-Device-Id`, `X-License-Id`, `X-Timestamp`, `X-Nonce` (16 random bytes), `X-Signature` (ECDSA). The module measures the server's clock from its `Date` header and signs with server time, so a phone with a wrong clock still works. The server allows 60 s either way and remembers nonces for twice that.

A 401 renews the session with a signed request and no password, then retries.

## 5. Licenses

A license is signed JSON (keys sorted), with:

- the rights: `canPrint`, `canCopy`, `allowScreenshots`, `allowCover`, `allowAI`;
- the visible watermark text;
- the chunk size, the sealed chunk size and the nonce prefix;
- how the key is delivered (`keystore-import` or `rsa-oaep`) and the wrapped key;
- `expiresAt`: now + the grant's offline days (1 h with 0), never after the end of a rental.

The module trusts the license key the app ships (`licenseKey` of `secureLogin`), or else pins the server's the first time. It keeps a license while its signature holds and it has more than an hour left; before using it again it calls `POST /v1/licenses/:id/check` with the integrity signals:

| Answer | What the module does |
| --- | --- |
| `active` | Uses the license |
| No answer (offline, 5xx, 408, 429) | Uses the license: this is what the offline period is for |
| A refusal (4xx) | Asks for a new license |

Only one license request runs at a time: a new license revokes the device's previous one for that book.

## 6. Sealed chunks

| | |
| --- | --- |
| Chunk | 256 KiB of the PDF |
| Cipher | AES-256-GCM, a 16-byte tag (a sealed chunk is 256 KiB + 16) |
| Nonce | The book's 4-byte prefix || the chunk index (8 bytes) |
| Authenticated data | `"<bookId>:<index>"`: a chunk cannot be moved to another place or another book |
| Request | `GET /v1/books/:id/chunks?from&count`, at most 8 per request; the module asks 4 at a time |
| Key delivery | `keystore-import`: a SecureKeyWrapper the Keystore imports, so the app holds only a handle. `rsa-oaep`: unwrapped in memory |

On the server, each book's content key is itself wrapped by a master key; rotating the master key re-wraps them (`POST /admin/keys/rewrap`), and deleting a book deletes its key.

## 7. The cache on the phone

| What | Where | Protection |
| --- | --- | --- |
| Sealed chunks | `cacheDir/expo-pdf-reader/books/<bookId>.sealed`, at offset `index x sealed size` | Still ciphertext: the cache is encrypted for free |
| Which chunks are there | `<bookId>.present` (a bit set) | Saved on close |
| Decrypted chunks | Memory, 16 at most | |
| Thumbnails | `cacheDir/expo-pdf-reader/thumbs/<docId>/<page>.bin` | AES-256-GCM with the book's key, the page in the authenticated data |
| The license | `filesDir/expo-pdf-reader/<server>/license-<bookId>.json` | Signed; its key still wrapped |

`secureClearCache()` deletes the chunks.

## 8. Offline reading and revocation

- Signing in offline: the password is kept as PBKDF2 (120,000 rounds) and checked on the phone when the network fails or the server answers 5xx, 408 or 429.
- Reading offline: a stored license is used until `expiresAt`, with the chunks already on disk.
- Revocation: a 403 or 404 on a license or a chunk wipes the book, its thumbnails and its key from the phone. `DELETE /v1/devices/:id` revokes a device and its licenses; the next check or chunk request finds out.

## 9. Screenshots and leaks

- When `allowScreenshots` is false: `FLAG_SECURE` on Android; on iOS the reader is inside a secure text field's layer (blank in screenshots and recordings), and covered while the screen is recorded or the app is in the background. iOS has no window-wide switch, so text React Native draws from the book (the text view, search results, the assistant's answers, the sheets) is mounted in the same kind of container: `Reader` does it; a screen of your own wraps such views in `<SecureArea reader={e.reader}>` (`reader` from `onLoad`).
- `secureBenchmark` writes no picture of a protected page to the cache, and logs nothing about it.
- A visible watermark, from the license, tiled over each page at low opacity.
- An invisible forensic mark: 32 bits of `SHA-256("wm:" + licenseId)` and their CRC-32, drawn as 2 x 2 dots at alpha 6 in a 48 px tile over the whole view. `POST /admin/trace` with a leaked screenshot gives back the license, the user and the device. A real screenshot traced with confidence 129; crops down to 250 x 330 px still trace.

## 10. Integrity signals

Sent with registration and every license check: a debugger attached, the process traced, a debuggable app, Frida, Xposed or LSPosed, an `su` binary, test keys, an emulator. The server records them and raises alerts; with `INTEGRITY=require` it refuses a debugger, tracing, Frida or Xposed.

## 11. The sample server

`server/` is an Express app for development and tests: see [server/README.md](../../server/README.md) for its setup, its environment variables and its admin API.

| Reader API | |
| --- | --- |
| `POST /v1/auth/login`, `/v1/auth/device`, `/v1/auth/logout` | Sessions (1 h) |
| `GET /v1/attestation/challenge`, `POST /v1/devices`, `DELETE /v1/devices/:id` | Devices |
| `GET /v1/license-key`, `GET /v1/books`, `POST /v1/books/:id/license`, `GET` and `POST /v1/licenses/:id[/check]` | Books and licenses |
| `GET /v1/books/:id/chunks` | Sealed chunks |
| `POST /v1/annotations/sync`, `POST /v1/ai/ask`, `POST /v1/links/check` | Backup, the assistant, link checks |

It listens on 127.0.0.1 only and has no TLS: put it behind a TLS proxy for anything but a phone over `adb reverse`. Sessions, nonces and rate buckets are in memory; users, devices, books, keys and licenses are in `data/db.json`. 100 tests (`npm test --workspace server`) cover the attacks above, the DRM, attestation, Play Integrity and App Attest, sync, the assistant, links and the forensic mark.

## 12. What it does not stop

- A determined attacker with full control of their own device can read the pages that device can read.
- A photograph of the screen.
- iOS: content keys are in the app's memory while a book is open (iOS has no Keystore import).
- The server is a sample: one process, a JSON file, no TLS. A production service needs its own storage, TLS, key management (an HSM or a cloud KMS for the master keys) and monitoring.
