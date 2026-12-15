# Monetization & entitlements

**English** | [Tiếng Việt](../vi/MONETIZATION.md)

Related: [Architecture](ARCHITECTURE.md), [Protected books](PROTECTED-BOOKS.md), [Integration guide](INTEGRATION.md)

How `expo-pdf-reader` stays open source while its two advanced capabilities —
**DRM** (protected books) and **trusted digital signing** — are sold as a
subscription. This document is the design the code is built against. The
entitlement backbone (server hooks + client) is in place; the paid logic itself
lives in a private, unpublished overlay.

## Contents

1. [The model: open code, commercial service](#1-the-model-open-code-commercial-service)
2. [Why MIT is safe here](#2-why-mit-is-safe-here)
3. [What is free and what is paid](#3-what-is-free-and-what-is-paid)
4. [The entitlement token](#4-the-entitlement-token)
5. [Enforcement](#5-enforcement)
6. [Phases](#6-phases)
7. [Data model](#7-data-model)
8. [Open questions](#8-open-questions)

## 1. The model: open code, commercial service

The SDK (the npm package, native modules, and reading UI) stays **MIT** and
free. The **DRM server** (the `server/` workspace) is open source too — anyone
can self-host it to protect their own content. Revenue comes from a **hosted
service** that only the maintainer runs, and from a small **private overlay**
that turns that open server into a subscription business:

- The **DRM backend** — the open `server/` workspace — seals books, issues
  device-bound licenses, and streams encrypted chunks.
- A **subscription overlay** — a private, unpublished layer (`server/private/`)
  — issues the entitlement tokens and gates paid features. The open server
  exposes only two neutral hooks (`access`, `extraRoutes`) for it to plug into;
  it carries no subscription code itself.
- A **signing authority** — a certificate authority (CA) and timestamp service
  (TSA) that issue trusted signing material to subscribers.

You are not selling the code. You are selling access to servers the code talks
to, keyed by the private overlay. That is why the code can be fully open.

## 2. Why MIT is safe here

A licence-key check compiled into open client code is worthless: anyone may
delete it (MIT permits modification) and the check is right there in the source.
A gate only has teeth when **the valuable part lives on a server the maintainer
controls**, where removing the client check gains nothing.

- **DRM** already satisfies this. The content is sealed (AES-256-GCM) and the
  keys are issued per device by the private server. A patched client still has
  no content and no key.
- **Signing** must be *made* to satisfy it (see [§6 Phase 2](#6-phases)). Today
  signing is fully client-side with a caller-supplied certificate, so it is
  effectively free. The paid tier moves the *trust anchor* — a certificate that
  chains to the maintainer's CA, plus a trusted RFC-3161 timestamp — onto the
  server. A free client can still self-sign, but cannot produce a signature that
  verifies against the maintainer's CA or carries its timestamp, which is the
  part enterprises pay for.

The private pieces stay private without hiding the open ones. The DRM server is
open, but the **subscription overlay** that monetizes it (`server/private/`,
gitignored) is not published, the signing **keys** live only in the deployment's
environment or KMS, and the CA/TSA are services, not code anyone downloads. An
open clone runs fully functional DRM for its own project; it just has no paid
tier to sell.

## 3. What is free and what is paid

| Capability | Free (MIT, no server) | Subscription |
| --- | --- | --- |
| Render, scroll, zoom, paged/continuous | ✅ | ✅ |
| Search, text selection, outline, bookmarks, thumbnails | ✅ | ✅ |
| Annotations: highlights, notes, ink, undo/redo | ✅ | ✅ |
| Reading progress, link safety checks | ✅ | ✅ |
| Printing | ✅ | ✅ |
| Self-signed (untrusted) signature with your own cert | ✅ | ✅ |
| **Protected books (DRM)** — sealed content, device licenses | — | ✅ `drm` |
| **Trusted signing** — CA-chained cert + trusted timestamp + LTV | — | ✅ `signing` |
| Annotation backup, the reading assistant (server features) | — | server-gated |

A developer who wants none of the paid features self-hosts nothing and ships the
free SDK against their own content. A developer who wants DRM or trusted signing
subscribes; their app talks to the maintainer's service.

## 4. The entitlement token

An account's subscription grants **features** (`drm`, `signing`) until it
expires. The server hands the app a short-lived, **device-bound** entitlement
token, signed with the **same key as a license** (ECDSA P-256, SHA-256 over
canonical JSON — see [`licenses.js`](../../server/src/licenses.js)). The app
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
machinery you may use at all*. A free account still gets a signed token — with
`tier: "free"` and every feature `false` — so the client has a definite,
offline answer rather than guessing.

The token is a short **lease** (default 7 days), re-fetched online like a
license, and never leased past the subscription's own end. While the server is
reachable its answer is authoritative, so a cancelled or downgraded account
loses its features at the next check.

**Offline grace.** A hard cliff at the lease would punish a paying subscriber on
a trip or behind a flaky network — lose signing the moment a 7-day lease lapses
offline. So the token carries `graceUntil`: how long the app keeps honouring a
cached token *once the server is unreachable* and the lease has passed. It is
bounded (`SUBSCRIPTION_GRACE_MS`, default 14 days) and **never runs past
`subscriptionEndsAt`**, so a rental cannot be grace-extended beyond what was paid
for, and a free token gets none (`graceUntil === expiresAt`). Grace only applies
to the unreachable-server fallback: a reachable server that returns a downgraded
(or free) token overrides the cache at once. So with the defaults a subscriber
can be offline up to ~21 days before features drop, while a cancelled open-ended
subscription stops working within that same window even fully offline — the
knob trades revocation latency against offline tolerance.

## 5. Enforcement

- **DRM** is enforced on the server. The open server calls an `access(req,
  action)` hook before issuing a book license or streaming chunks; by default it
  allows everything (open DRM for self-hosters). The private overlay supplies a
  gate that, in `require` mode, refuses an account without an active `drm`
  feature (`403 subscription_required`). No client change can bypass it — there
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

## 6. Phases

**Phase 1 — Entitlement backbone (done).** The open server gained two neutral
hooks — `access` (gate a protected action) and an enriched `extraRoutes` — plus
a persisted `store.ext(...)` namespace. The subscription layer that uses them
(records, `GET /v1/subscription`, admin set/clear, the DRM gate) lives in the
**private overlay** (`server/private/`), loaded optionally by the server so a
clean clone runs fully open. Reuses the device-key, signed-request, and
license-signing infrastructure already in the server.

**Phase 1b — Client wiring (done).** `secureSubscription()` fetches the token
through the existing signed-request path, offline-cached and verified against
the pinned license key (reusing `LicenseVerifier`), exposed as `features` so the
SDK and `Reader` UI can show/hide trusted signing and fail early. Against an
open server with no overlay it resolves to the free tier.

**Phase 2 — Trusted signing (done).** A self-managed CA (root + issuing
intermediate, ECDSA P-256) and a self-run RFC-3161 TSA live in the private
overlay. On-device keypair (Android Keystore / iOS Secure Enclave, non-exportable)
→ CSR → the server issues a short-lived certificate to `signing` subscribers
(`POST /v1/signing/certificate`), the server — not the CSR — setting the
identity. `PdfSigner` signs locally with the hardware key and embeds a trusted
timestamp (`POST /v1/signing/timestamp`) so the PAdES signature survives the
short-lived cert (PAdES-T). A verifier pins the CA chain (`GET /v1/signing/ca`);
exposed as `signPdf(..., { trusted: true })`. The `{ alias }` and `{ pkcs12 }`
paths are untouched, and an open server with no overlay falls back to CAdES-BES.

**Phase 3 — Billing (done).** Provider **Stripe** (web/SaaS: the
subscriber is a developer/business buying access to the hosted backend, so no
app-store cut). **Phase 3a:** a Stripe webhook in the private overlay
(`POST /v1/billing/stripe/webhook`) maps subscription lifecycle events onto the
same subscription records admin writes — a payment, not a human, now grants and
revokes features. Signature verified with Node crypto (no Stripe SDK);
configured with `STRIPE_WEBHOOK_SECRET` + a `STRIPE_PRICES` map. **Phase 3b:**
`POST /v1/billing/checkout` starts a hosted Stripe Checkout for a plan the
server sells (carrying the account id so the webhook links the customer), and
`POST /v1/billing/portal` opens the Stripe billing portal for a linked account —
both signed-in, both plain form-encoded `fetch` (still no SDK), with return URLs
fixed by env. **Phase 3c:** a public `GET /v1/billing/plans` catalog (price,
features, and name/amount/interval from the Stripe API) the app lists instead
of hardcoding price ids. The whole loop works: pay → webhook → features,
checkout, portal, catalog.

**Phase 4 — Hardening (in progress).** **Phase 4a:** certificate revocation via
a CRL. The CA records every issued signing cert and signs a revocation list
(`GET /v1/signing/crl`, DER, served publicly) over the serials an admin (in
production, the billing webhook on cancellation) revokes by account or device;
issued certs carry a CRL distribution point when a public URL is configured.
**Phase 4b done:** long-term validation (PAdES-LT). The server bundles the
validation material — the CA chain, the TSA leaf and the current CRL
(`GET /v1/signing/validation`, base64 DER) — and the app embeds it, with its
own signing leaf, as a **Document Security Store** in the signed PDF, in the
same incremental update as the signature. So a trusted signature verifies
offline long after its short-lived certificate expires, without fetching
anything. **Phase 4c done:** usage metering. Each signing cert issued and
timestamp minted is counted against the account in `store.ext('usage')`,
bucketed by UTC month; admin reads one account's usage or a monthly total
across accounts. **Phase 4d done:** quota enforcement on those meters. A
per-tier monthly cap (from env `SIGNING_QUOTAS`, tier → event → cap) is checked
before a cert or timestamp is issued; a request that would pass the cap gets
`429 quota_exceeded`, and because the event is counted only on success a refusal
costs nothing. Uncapped tiers/events are unlimited, a cap of `0` blocks all, and
enforcement is off entirely when `SIGNING_QUOTAS` is unset or in `off` mode.
`GET /v1/signing/quota` reports the account's caps, usage and remaining room so
the app can show "X of Y used this month". **Phase 4e done:** document timestamps
(PAdES-LTA). After writing the PAdES-LT signature, the app appends a
`/DocTimeStamp` (ETSI.RFC3161) in a second incremental update — an RFC-3161 token
over the whole document (signature and DSS included), from the same TSA
(`POST /v1/signing/timestamp` over the byte-range digest; no new endpoint). This
anchors the document in time so it can be archived and re-timestamped as
algorithms age. It is automatic for every trusted signature; if the TSA does not
answer, the PAdES-LT document is kept. **Phase 4f done:** archive-timestamp
renewal. `extendSignature(input, output)` appends a fresh validation revision —
the current CRL, proving the previous timestamp's TSA certificate was not
revoked — and a new `/DocTimeStamp` over the whole document, extending (not
replacing) the existing DSS so earlier material is kept. Run on a schedule it
builds a chain of overlapping timestamps, so a signature stays verifiable
indefinitely as individual TSA certificates and digest algorithms age. It needs
`secureLogin` and the `signing` feature (it mints a TSA token, metered and
quota-checked like any timestamp).

**Third-party validation (confirmed).** The whole signing stack was validated
against an independent verifier. The real native iOS signer (its actual
`PdfSigner`/CMS/incremental-update code, compiled as a command-line tool) signed
a fresh PDF using a cert issued by the CA, a live RFC-3161 timestamp from the
TSA, and the DSS bundle — producing a PAdES-T and a PAdES-LT document. **pyHanko**
(the reference open-source PAdES validator), trusting only the CA root, reported
both as `INTACT:TRUSTED, TIMESTAMP_TOKEN<INTACT:TRUSTED>, UNTOUCHED`, covering the
entire file; its dedicated LTV validator passed the PAdES-LT file offline
(`PADES_LT`, bottom-line true), using the embedded CRL for hard-fail revocation.
openssl independently confirmed the leaf→intermediate→root path, the CRL's
signature and freshness, the leaf's CRL distribution point, and the TSA cert's
sole critical `id-kp-timeStamping` EKU. So the signatures the app emits are
structurally correct PAdES and verify in a standards-based third-party tool. The
PAdES-LTA output was validated the same way: pyHanko's `PADES_LTA` validator
reports the signature `INTACT:TRUSTED, …, EXTENDED_WITH_LTA_UPDATES` and the
embedded `/DocTimeStamp` as intact, valid and trusted. A renewed document (a
second `/DocTimeStamp` added by `extendSignature`, over an extended DSS)
validates the same way, with the timestamp chain intact.

**Offline-grace tuning (done).** The entitlement token carries `graceUntil`
(default 14 days past the lease, env `SUBSCRIPTION_GRACE_MS`, capped at the
subscription's end); the clients keep a cached token offline until `graceUntil`
rather than the bare lease. See *Offline grace* above.

**Remaining:** nothing in the trusted-signing / entitlement track — Phase 4 is
feature-complete. Billing (Stripe) remains the open Phase 3 item that drives
these records in production.

## 7. Data model

A subscription record per account, kept by the private overlay in the open
server's extension namespace (`store.ext('subscriptions')[userId]`, persisted
with the rest of the db):

```jsonc
{
  "tier": "pro",
  "features": { "drm": true, "signing": true },
  "expiresAt": 1767600000000,   // null = no end (until revoked)
  "revokedAt": null,
  "updatedAt": 1765000000000
}
```

Set by `PUT /admin/users/:userId/subscription` and removed by
`DELETE /admin/users/:userId/subscription` — both added by the overlay. In
production these are driven by the billing webhook, not by hand.

## 8. Open questions

Decisions that shape later phases:

1. **Payment provider** *(decided: Stripe, web/SaaS)* — the subscriber is a
   developer/business buying access to the hosted backend (a B2B SaaS sale), so
   no app-store cut and a built-in customer portal. App Store / Play IAP (via
   RevenueCat, 15–30 % cut) would only be needed to sell to end users inside a
   consumer app; it can be added later alongside Stripe if that case arises.
2. **CA strategy** *(decided: self-managed intermediate CA)* — the overlay runs
   its own root + issuing intermediate. A verifier trusts a signature by pinning
   that CA; third-party trust (a publicly cross-signed CA) is a later option.
3. **Timestamp authority** *(decided: self-run RFC-3161 TSA)* — the overlay runs
   its own TSA, its cert chained to the same CA, rather than proxying a
   commercial one.
