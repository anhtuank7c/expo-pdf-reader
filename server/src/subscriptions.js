// Subscription entitlements: which paid features an account may use.
//
// A subscription is sold per account (billing is Phase 3). It grants features —
// `drm` (protected books) and `signing` (trusted, server-anchored digital
// signatures) — until `expiresAt`. The server hands the app a short-lived,
// device-bound *entitlement token*, signed with the same key as a license
// (licenses.js: ECDSA P-256, SHA-256 over canonical JSON), so the app checks it
// offline and cannot grant itself a feature by editing the stored token.
//
// This is separate from a book *grant* (licenses.js / db.entitlements), which
// records which books an account owns. A grant says *what* you own; a
// subscription says *which paid machinery* you may use at all.
//
// See docs/en/MONETIZATION.md for the whole design.

/** Paid features a subscription can carry. */
export const FEATURES = ['drm', 'signing'];

/** No subscription, or an expired one: the free tier. */
export const FREE_FEATURES = Object.freeze({ drm: false, signing: false });

/**
 * A subscription record from admin (or, later, a billing webhook) → the stored
 * shape. Accepts features flat (`{ drm: true }`) or nested (`{ features: {…} }`).
 * A rental-style end is optional; `null`/absent means "until revoked".
 */
export function normalizeSubscription(input = {}, now = Date.now()) {
  const tier = typeof input.tier === 'string' && input.tier.trim() ? input.tier.trim() : 'pro';
  const features = { ...FREE_FEATURES };
  for (const f of FEATURES) {
    if (typeof input[f] === 'boolean') features[f] = input[f];
    if (input.features && typeof input.features === 'object' && typeof input.features[f] === 'boolean') features[f] = input.features[f];
  }
  let expiresAt = null;
  if (input.expiresAt != null) {
    const end = typeof input.expiresAt === 'string' ? Date.parse(input.expiresAt) : Number(input.expiresAt);
    if (!Number.isFinite(end) || end <= now) throw new Error('a subscription needs expiresAt in the future');
    expiresAt = end;
  }
  return { tier, features, expiresAt, revokedAt: null, updatedAt: now };
}

/** A subscription in force: present, not revoked, not past its end. */
export const subscriptionActive = (sub, now) =>
  !!sub && !sub.revokedAt && (sub.expiresAt == null || sub.expiresAt > now);

/** The features an account may use right now (the free tier when none is active). */
export function activeFeatures(sub, now) {
  if (!subscriptionActive(sub, now)) return { ...FREE_FEATURES };
  return { ...FREE_FEATURES, ...sub.features };
}

/**
 * The entitlement token document the app stores and checks offline. Bound to
 * one device; `expiresAt` is a short lease, re-fetched online like a license,
 * and never past the subscription's own end. A free account gets a valid token
 * too, with `tier: "free"` and every feature false.
 */
export function entitlementDocument({ userId, deviceId, sub, now, leaseMs }) {
  const active = subscriptionActive(sub, now);
  const lease = now + leaseMs;
  return {
    v: 1,
    subject: userId,
    deviceId,
    issuedAt: now,
    expiresAt: active && sub.expiresAt != null ? Math.min(lease, sub.expiresAt) : lease,
    tier: active ? sub.tier : 'free',
    features: activeFeatures(sub, now),
    subscriptionEndsAt: active ? sub.expiresAt ?? 0 : 0,
  };
}
