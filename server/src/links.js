// Is this link safe to open? The reader checks a link's form on the phone
// (LinkSafety.kt); this adds what only a server can know:
//
//   POST /v1/links/check  { url } → { verdict: safe | malicious | unknown, threats, source, blocked? }
//
//  - a block list kept by the operator (data/link-blocklist.txt: a domain per
//    line, which blocks it and its subdomains; GET/PUT /admin/links/blocklist);
//  - Google Safe Browsing (v5, hashes:search) when GOOGLE_SAFE_BROWSING_KEY is
//    set. Only the first 4 bytes of SHA-256 hashes of the URL's host and path
//    expressions are sent: Google never sees the link. The full hashes that
//    come back are compared here.
//
// Verdicts are cached (Safe Browsing says for how long).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';

const SB_URL = 'https://safebrowsing.googleapis.com/v5/hashes:search';
const THREATS = new Set(['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION']);
const ATTRIBUTES = new Set(['CANARY', 'FRAME_ONLY']);
// Public suffixes of two labels seen in our documents (a short stand-in for the
// Public Suffix List: a missing one only adds a harmless extra lookup).
const SECOND_LEVEL = new Set([
  'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn', 'ac.vn', 'info.vn', 'biz.vn', 'name.vn', 'pro.vn', 'health.vn', 'int.vn',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'co.jp', 'co.kr', 'com.sg', 'com.cn', 'com.br', 'co.in',
]);

/* --- canonicalization (Safe Browsing "URLs and hashing") ------------------------------ */

function unescapeFully(s) {
  let prev;
  do {
    prev = s;
    s = s.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  } while (s !== prev);
  return s;
}

function escapeOdd(s) {
  let out = '';
  for (const ch of Buffer.from(s, 'latin1')) {
    out += ch <= 32 || ch >= 127 || ch === 0x23 || ch === 0x25 ? `%${ch.toString(16).toUpperCase().padStart(2, '0')}` : String.fromCharCode(ch);
  }
  return out;
}

function normalizeIPv4(host) {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4 || !parts.every((p) => /^(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.test(p))) return null;
  const nums = parts.map((p) => (/^0x/i.test(p) ? parseInt(p, 16) : p.length > 1 && p.startsWith('0') ? parseInt(p, 8) : parseInt(p, 10)));
  let value = 0;
  for (let i = 0; i < nums.length - 1; i++) {
    if (nums[i] > 255) return null;
    value = value * 256 + nums[i];
  }
  const restBytes = 4 - (nums.length - 1);
  if (nums.at(-1) >= 256 ** restBytes) return null;
  value = value * 256 ** restBytes + nums.at(-1);
  return [24, 16, 8, 0].map((s) => Math.floor(value / 2 ** s) % 256).join('.');
}

/** { host, path } canonical for Safe Browsing, or null if it cannot be read. */
export function canonicalize(raw) {
  let s = String(raw).replace(/[\t\r\n]/g, '').trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  s = s.replace(/#.*$/, '');
  let u;
  try {
    u = new URL(s); // IDN → punycode, splits the parts
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  let host = unescapeFully(u.hostname).replace(/^\.+|\.+$/g, '').replace(/\.{2,}/g, '.').toLowerCase();
  host = normalizeIPv4(host) ?? host;
  const rawPath = u.pathname + u.search;
  const qi = rawPath.indexOf('?');
  let p = unescapeFully(qi >= 0 ? rawPath.slice(0, qi) : rawPath) || '/';
  const query = qi >= 0 ? rawPath.slice(qi) : '';
  // Resolve /./ and /../, collapse //.
  const segs = [];
  for (const seg of p.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') segs.pop();
    else segs.push(seg);
  }
  p = `/${segs.join('/')}${p.endsWith('/') && segs.length ? '/' : ''}`;
  return { host: escapeOdd(host), path: escapeOdd(p), query: query ? escapeOdd(unescapeFully(query)) : '' };
}

/** The host suffix × path prefix expressions to look up (at most 30). */
export function expressions(raw) {
  const c = canonicalize(raw);
  if (!c) return [];
  const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(c.host) || c.host.startsWith('[');
  const hosts = [c.host];
  if (!isIp) {
    // The exact host, then suffixes from the last five components down to two
    // (a.b.c.d.e.f.com → c.d.e.f.com … f.com).
    const parts = c.host.split('.');
    // Not below the registered domain (eTLD+1): example.co.uk, never co.uk.
    const minParts = SECOND_LEVEL.has(parts.slice(-2).join('.')) ? 3 : 2;
    for (let i = Math.max(parts.length - 5, 1); i <= parts.length - minParts && hosts.length < 5; i++) {
      const h = parts.slice(i).join('.');
      if (!hosts.includes(h)) hosts.push(h);
    }
  }
  // The exact path with its query, without it, then up to four directory prefixes.
  const paths = [];
  if (c.query) paths.push(c.path + c.query);
  paths.push(c.path);
  const segs = c.path.split('/').filter(Boolean);
  const dirs = c.path.endsWith('/') ? segs : segs.slice(0, -1);
  for (let i = 0; i <= Math.min(dirs.length, 3) && paths.length < 6; i++) {
    const prefix = `/${dirs.slice(0, i).join('/')}${i ? '/' : ''}`;
    if (!paths.includes(prefix)) paths.push(prefix);
  }
  const out = [];
  for (const h of hosts) for (const p of paths) if (out.length < 30) out.push(h + p);
  return out;
}

const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest();

/* --- the endpoint ------------------------------------------------------------------- */

export function mountLinks(app, { store, requireSession, adminRouterHook, now, safeBrowsingKey, fetch = globalThis.fetch, log = console.log }) {
  const listFile = path.join(store.dir, 'link-blocklist.txt');
  const readList = () =>
    fs.existsSync(listFile)
      ? fs
          .readFileSync(listFile, 'utf8')
          .split(/\r?\n/)
          .map((l) => l.replace(/#.*$/, '').trim().toLowerCase())
          .filter(Boolean)
      : [];
  let blocklist = readList();
  const cache = new Map(); // full-hash hex prefix → { until, threats: [{ hash, threatType }] }

  async function safeBrowsing(url) {
    const exprs = expressions(url);
    if (!exprs.length) return { threats: [], checked: false };
    const hashes = exprs.map(sha);
    const prefixes = [...new Set(hashes.map((h) => h.subarray(0, 4).toString('base64')))];
    const t = now();
    const missing = prefixes.filter((p) => !(cache.get(p)?.until > t));
    if (missing.length) {
      const q = new URLSearchParams();
      for (const p of missing) q.append('hashPrefixes', p);
      q.set('key', safeBrowsingKey);
      const res = await fetch(`${SB_URL}?${q}`, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`Safe Browsing: HTTP ${res.status}`);
      const body = await res.json();
      const seconds = Math.min(Number(String(body.cacheDuration ?? '300s').replace(/s$/, '')) || 300, 24 * 3600);
      const found = new Map(missing.map((p) => [p, []]));
      for (const fh of body.fullHashes ?? []) {
        const full = Buffer.from(fh.fullHash ?? '', 'base64');
        const p = full.subarray(0, 4).toString('base64');
        for (const d of fh.fullHashDetails ?? []) {
          // Unknown values: disregard the detail; canaries are not for enforcement.
          if (!THREATS.has(d.threatType)) continue;
          if ((d.attributes ?? []).some((a) => !ATTRIBUTES.has(a) || a === 'CANARY')) continue;
          found.get(p)?.push({ hash: full.toString('hex'), threatType: d.threatType });
        }
      }
      for (const [p, threats] of found) cache.set(p, { until: t + seconds * 1000, threats });
    }
    const full = new Set(hashes.map((h) => h.toString('hex')));
    const threats = new Set();
    for (const p of prefixes) for (const th of cache.get(p)?.threats ?? []) if (full.has(th.hash)) threats.add(th.threatType);
    return { threats: [...threats], checked: true };
  }

  app.post('/v1/links/check', requireSession, express.json({ limit: '8kb' }), async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.slice(0, 4096) : '';
    const c = canonicalize(url);
    if (!c) return res.status(400).json({ error: 'bad_url' });
    const host = c.host;
    const blocked = blocklist.find((d) => host === d || host.endsWith(`.${d}`));
    if (blocked) return res.json({ verdict: 'malicious', threats: ['BLOCKLIST'], source: 'blocklist', blocked });
    if (!safeBrowsingKey) return res.json({ verdict: 'unknown', threats: [], source: 'none' });
    try {
      const r = await safeBrowsing(url);
      res.json({ verdict: r.threats.length ? 'malicious' : 'safe', threats: r.threats, source: 'safe-browsing' });
    } catch (e) {
      log(`link check failed: ${e.message}`);
      res.json({ verdict: 'unknown', threats: [], source: 'error' });
    }
  });

  adminRouterHook((router) => {
    router.get('/links/blocklist', (req, res) => res.type('text/plain').send(blocklist.join('\n') + (blocklist.length ? '\n' : '')));
    router.put('/links/blocklist', express.text({ limit: '2mb', type: () => true }), (req, res) => {
      fs.writeFileSync(listFile, String(req.body ?? ''));
      blocklist = readList();
      res.json({ domains: blocklist.length });
    });
  });
}
