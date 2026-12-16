# Monetization & entitlements

**English** | [Tiếng Việt](../vi/MONETIZATION.md)

Related: [Architecture](ARCHITECTURE.md), [Protected books](PROTECTED-BOOKS.md), [Integration guide](INTEGRATION.md)

How `expo-pdf-reader` stays open source while its two advanced capabilities , 
**DRM** (protected books) and **trusted digital signing**: are offered as a
subscription. This page covers the public model and the trust design; the paid
logic itself lives in a private, unpublished overlay.

## Contents

1. [The model: open code, commercial service](#1-the-model-open-code-commercial-service)
2. [Why MIT is safe here](#2-why-mit-is-safe-here)
3. [What is free and what is paid](#3-what-is-free-and-what-is-paid)
4. [The entitlement token](#4-the-entitlement-token)
5. [Enforcement](#5-enforcement)
6. [Standards compliance](#6-standards-compliance)

## 1. The model: open code, commercial service

The SDK (the npm package, native modules, and reading UI) stays **MIT** and
free. The **DRM server** (the `server/` workspace) is open source too, anyone
can self-host it to protect their own content. Revenue comes from a **hosted
service** that only the maintainer runs, and from a small **private overlay**
that turns that open server into a subscription business:

- The **DRM backend**: the open `server/` workspace, seals books, issues
  device-bound licenses, and streams encrypted chunks.
- A **subscription overlay**: a private, unpublished layer (`server/private/`)
 , issues the entitlement tokens and gates paid features. The open server
  exposes only two neutral hooks (`access`, `extraRoutes`) for it to plug into;
  it carries no subscription code itself.
- A **signing authority**: a certificate authority (CA) and timestamp service
  (TSA) that issue trusted signing material to subscribers.

You are not selling the code. You are selling access to servers the code talks
to, keyed by the private overlay. That is why the code can be fully open.

## 2. Why MIT is safe here

A licence-key check compiled into open client code is worthless: anyone may
delete it (MIT permits modification) and the check is right there in the source.
A gate only has teeth when **the valuable part lives on a server the maintainer
controls**, where removing the client check gains nothing.

- **DRM** satisfies this. The content is sealed (AES-256-GCM) and the keys are
  issued per device by the private server. A patched client still has no content
  and no key.
- **Signing** satisfies it the same way, by moving the *trust anchor* onto the
  server. A free client can sign with its own certificate (self-signed,
  untrusted); the paid tier issues a certificate that chains to the maintainer's
  CA plus a trusted RFC-3161 timestamp. A patched client still cannot produce a
  signature that verifies against the maintainer's CA or carries its timestamp , 
  the part enterprises pay for.

The private pieces stay private without hiding the open ones. The DRM server is
open, but the **subscription overlay** that monetizes it (`server/private/`,
gitignored) is not published, the signing **keys** live only in the deployment's
environment or KMS, and the CA/TSA are services, not code anyone downloads. An
open clone runs fully functional DRM for its own project; it just has no paid
tier to sell.

## 3. What is free and what is paid

| Capability | Free (MIT, no server) | Subscription |
| --- | --- | --- |
| Render, scroll, zoom, paged/continuous | Yes | Yes |
| Search, text selection, outline, bookmarks, thumbnails | Yes | Yes |
| Annotations: highlights, notes, ink, undo/redo | Yes | Yes |
| Reading progress, link safety checks | Yes | Yes |
| Printing | Yes | Yes |
| Self-signed (untrusted) signature with your own cert | Yes | Yes |
| **Protected books (DRM)**: sealed content, device licenses | No | Yes (`drm`) |
| **Trusted signing**: CA-chained cert + trusted timestamp + LTV | No | Yes (`signing`) |
| Annotation backup, the reading assistant (server features) | No | server-gated |

A developer who wants none of the paid features self-hosts nothing and ships the
free SDK against their own content. A developer who wants DRM or trusted signing
subscribes; their app talks to the maintainer's service.

## 4. The entitlement token

An account's subscription grants **features** (`drm`, `signing`) until it
expires. The server hands the app a short-lived, **device-bound** entitlement
token, signed with the **same key as a license** (ECDSA P-256, SHA-256 over
canonical JSON, see [`licenses.js`](../../server/src/licenses.js)). The app
verifies it offline against the public key from `GET /v1/license-key` and cannot
grant itself a feature by editing the stored token.

```jsonc
// GET /v1/subscription  (Bearer session + signed device headers)
{
  "v": 1,
  "subject": "<userId>",
  "deviceId": "<deviceId>",
  "issuedAt": 1765000000000,
  "expiresAt": 1765604800000,   // online lease: re-fetch past this
  "graceUntil": 1766814400000,  // offline cushion past the lease, never past subscriptionEndsAt
  "tier": "pro",                // "free" when no active subscription
  "features": { "drm": true, "signing": true },
  "subscriptionEndsAt": 1767600000000,
  "signature": "<base64 ECDSA over canonical JSON of the above>"
}
```

This is **separate** from a book *grant* (`db.entitlements`, which books an
account owns). A grant says *what you own*; the subscription says *which paid
machinery you may use at all*. A free account still gets a signed token, with
`tier: "free"` and every feature `false`, so the client has a definite,
offline answer rather than guessing.

The token is a short **lease** (default 7 days), re-fetched online like a
license, and never leased past the subscription's own end. While the server is
reachable its answer is authoritative, so a cancelled or downgraded account
loses its features at the next check.

**Offline grace.** A hard cliff at the lease would punish a paying subscriber on
a trip or behind a flaky network, lose signing the moment a 7-day lease lapses
offline. So the token carries `graceUntil`: how long the app keeps honouring a
cached token *once the server is unreachable* and the lease has passed. It is
bounded (`SUBSCRIPTION_GRACE_MS`, default 14 days) and **never runs past
`subscriptionEndsAt`**, so a rental cannot be grace-extended beyond what was paid
for, and a free token gets none (`graceUntil === expiresAt`). Grace only applies
to the unreachable-server fallback: a reachable server that returns a downgraded
(or free) token overrides the cache at once. So with the defaults a subscriber
can be offline up to ~21 days before features drop, while a cancelled open-ended
subscription stops working within that same window even fully offline, the
knob trades revocation latency against offline tolerance.

## 5. Enforcement

- **DRM** is enforced on the server. The open server calls an `access(req,
  action)` hook before issuing a book license or streaming chunks; by default it
  allows everything (open DRM for self-hosters). The private overlay supplies a
  gate that, in `require` mode, refuses an account without an active `drm`
  feature (`403 subscription_required`). No client change can bypass it, there
  is no content and no key without the server.
- **Trusted signing** is enforced by *withholding the trust anchor*: the CA will
  only issue a signing certificate, and the TSA a timestamp, to an account whose
  entitlement carries `signing`. The client also checks the token to fail early
  with a clear message, but that check is a convenience, not the lock.
- The entitlement token is signed, device-bound, and short-lived: it cannot be
  edited, moved to another device, or kept alive after cancellation.

Subscription mode is set on the overlay (`SUBSCRIPTIONS=off|require`, default
`off` so the bare open server and the tests run unchanged); production runs it
`require`. Without the overlay present at all, the open server simply serves DRM
to everyone.

## 6. Standards compliance

Trusted signing emits standard **PAdES**, validated against an independent
verifier. The real native signer (its actual signing / CMS / incremental-update
code, compiled as a command-line tool) signs a PDF with a CA-issued certificate,
a live RFC-3161 timestamp, and the embedded validation material. **pyHanko**
(the reference open-source PAdES validator), trusting only the CA root, reports
the signature as `INTACT:TRUSTED, TIMESTAMP_TOKEN<INTACT:TRUSTED>, UNTOUCHED`
over the entire file; its long-term-validation path passes the document offline
(`PADES_LT`) using the embedded CRL for hard-fail revocation, and the archival
form (`PADES_LTA`, a document timestamp over the signature and its Document
Security Store, renewable into a chain of overlapping timestamps) reports
`EXTENDED_WITH_LTA_UPDATES` with the timestamp intact, valid and trusted.
`openssl` independently confirms the leaf to intermediate to root path, the CRL's
signature and freshness, and the timestamp certificate's sole critical
`id-kp-timeStamping` usage. In short, the signatures verify in standards-based
third-party tools, offline, and for the long term.
