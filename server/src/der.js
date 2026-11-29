// A minimal DER reader and writer: enough to read the Android key attestation
// extension in a certificate and to build the SecureKeyWrapper of Android's
// secure key import. Not a general ASN.1 library.

/** One DER element: { cls, constructed, tag, value (Buffer), children? }. */
export function parse(buf, offset = 0, end = buf.length) {
  const out = [];
  let i = offset;
  while (i < end) {
    const first = buf[i++];
    const cls = first >> 6; // 0 universal, 1 application, 2 context, 3 private
    const constructed = (first & 0x20) !== 0;
    let tag = first & 0x1f;
    if (tag === 0x1f) {
      // High tag number: base-128, high bit = more bytes.
      tag = 0;
      let b;
      do {
        b = buf[i++];
        tag = tag * 128 + (b & 0x7f);
      } while (b & 0x80);
    }
    let len = buf[i++];
    if (len & 0x80) {
      const n = len & 0x7f;
      if (n === 0 || n > 4) throw new Error('unsupported DER length');
      len = 0;
      for (let k = 0; k < n; k++) len = len * 256 + buf[i++];
    }
    if (i + len > end) throw new Error('DER element overruns its parent');
    const value = buf.subarray(i, i + len);
    const el = { cls, constructed, tag, value };
    if (constructed) el.children = parse(buf, i, i + len);
    out.push(el);
    i += len;
  }
  return out;
}

export const parseOne = (buf) => parse(buf)[0];

/** An INTEGER or ENUMERATED as a number (small values only). */
export function int(el) {
  let n = 0;
  for (const b of el.value) n = n * 256 + b;
  return n;
}

/** The element of a SEQUENCE / SET with context tag [tag] (EXPLICIT), unwrapped. */
export function explicit(children, tag) {
  const el = children.find((c) => c.cls === 2 && c.tag === tag);
  return el ? el.children[0] : undefined;
}

/* --- writer ------------------------------------------------------------------- */

function lengthBytes(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tagBytes(cls, constructed, tag) {
  const first = (cls << 6) | (constructed ? 0x20 : 0);
  if (tag < 31) return Buffer.from([first | tag]);
  const parts = [tag & 0x7f];
  tag = Math.floor(tag / 128);
  while (tag > 0) {
    parts.unshift(0x80 | (tag & 0x7f));
    tag = Math.floor(tag / 128);
  }
  return Buffer.from([first | 0x1f, ...parts]);
}

export function encode(cls, constructed, tag, content) {
  return Buffer.concat([tagBytes(cls, constructed, tag), lengthBytes(content.length), content]);
}

export const seq = (...items) => encode(0, true, 16, Buffer.concat(items));
export const set = (...items) => encode(0, true, 17, Buffer.concat(items));
export const octets = (buf) => encode(0, false, 4, buf);
export function integer(n) {
  const bytes = [];
  do {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  } while (n > 0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return encode(0, false, 2, Buffer.from(bytes));
}
/** [tag] EXPLICIT around `inner`. */
export const ctx = (tag, inner) => encode(2, true, tag, inner);
