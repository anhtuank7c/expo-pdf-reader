// Forensic watermark: an invisible mark that the reader draws over every
// page, and that a screenshot carries back to the license it came from.
//
// The mark is 64 bits: 32 from SHA-256("wm:" + licenseId), then their CRC-32.
// They fill an 8 × 8 grid of 6-pixel cells; a 1 is a 2 × 2 dot at (2, 2) in
// its cell, darker than the page by 6 levels out of 255 (black at alpha 6), a
// 0 is nothing. The 48-pixel tile repeats over the whole reader, in screen
// pixels (ForensicMark.kt).
//
// One dot is far below the noise of a page, but a phone screen holds about
// 1,000 copies of the tile: summing every pixel's difference with its
// surroundings, per position in the tile, makes the dots stand out of text
// and pictures. The decoder finds the sub-cell offset where the cells split
// most clearly into dots and blanks, then tries the 64 cell rotations and a
// range of thresholds, and keeps a reading whose CRC-32 matches.
//
// Survives: screenshots and screen recordings (lossless, at device pixels).
// Does not survive: photos of the screen, resizing, strong JPEG compression.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const CELL = 6;
export const GRID = 8;
export const TILE = CELL * GRID;
export const DOT = 2; // dot size, at (DOT_AT, DOT_AT) in its cell
export const DOT_AT = 2;
export const ALPHA = 6;
/** Below this separation a reading is too weak to name anyone. */
export const MIN_CONFIDENCE = 3;

/** The 8 bytes drawn for a license: 4 bytes of its fingerprint + their CRC-32. */
export function markBytes(licenseId) {
  const id = crypto.createHash('sha256').update(`wm:${licenseId}`).digest().subarray(0, 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(id) >>> 0);
  return Buffer.concat([id, crc]);
}

export const fingerprint = (licenseId) => markBytes(licenseId).subarray(0, 4).toString('hex');

const bit = (bytes, i) => (bytes[i >> 3] >> (7 - (i & 7))) & 1;

/* --- PNG ---------------------------------------------------------------------- */

const MAX_PIXELS = 12000 * 12000;

/** RGBA pixels of an 8-bit, non-interlaced PNG (RGB, RGBA, gray, gray+alpha). */
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('not a PNG');
  let i = 8;
  let width, height, bitDepth, colorType, interlace;
  const idat = [];
  while (i < buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    const data = buf.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    i += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (bitDepth !== 8 || !channels || interlace) throw new Error('only 8-bit non-interlaced PNGs are supported');
  // A small file can claim, or inflate to, gigabytes: both are bounded
  // before any memory is taken (a 12000 × 12000 screenshot is far beyond any screen).
  if (!(width > 0 && height > 0 && width * height <= MAX_PIXELS)) throw new Error(`image too large (${width} × ${height})`);
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height });
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = (line[x] + add) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      if (channels >= 3) {
        out[d] = line[s];
        out[d + 1] = line[s + 1];
        out[d + 2] = line[s + 2];
      } else {
        out[d] = out[d + 1] = out[d + 2] = line[s];
      }
      out[d + 3] = channels === 4 ? line[s + 3] : channels === 2 ? line[s + 1] : 255;
    }
    prev = line;
  }
  return { width, height, data: out };
}

/** RGBA → PNG (filter 0), for tests. */
export function encodePng({ width, height, data }) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), body])) >>> 0);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Draws the mark over RGBA pixels from (ox, oy), as ForensicMark.kt does (tests). */
export function drawMark(img, licenseId, ox = 0, oy = 0) {
  const bytes = markBytes(licenseId);
  for (let y = oy; y < img.height; y++) {
    for (let x = ox; x < img.width; x++) {
      const tx = (x - ox) % TILE;
      const ty = (y - oy) % TILE;
      const inDot = tx % CELL >= DOT_AT && tx % CELL < DOT_AT + DOT && ty % CELL >= DOT_AT && ty % CELL < DOT_AT + DOT;
      if (!inDot || !bit(bytes, Math.floor(ty / CELL) * GRID + Math.floor(tx / CELL))) continue;
      const d = (y * img.width + x) * 4;
      for (let k = 0; k < 3; k++) img.data[d + k] = Math.round(img.data[d + k] * (1 - ALPHA / 255));
    }
  }
}

/* --- decoding ---------------------------------------------------------------- */

/**
 * Reads the mark from a screenshot. Returns { fingerprint, confidence } for a
 * reading whose CRC-32 matches and that separates clearly, or null.
 */
export function decodeMark({ width, height, data }) {
  const lum = new Float32Array(width * height);
  for (let p = 0, d = 0; p < lum.length; p++, d += 4) lum[p] = 0.299 * data[d] + 0.587 * data[d + 1] + 0.114 * data[d + 2];
  // Each pixel against its neighbors 3 pixels away (never a dot pixel),
  // averaged per position in the 48-pixel tile.
  const sum = new Float64Array(TILE * TILE);
  const count = new Uint32Array(TILE * TILE);
  for (let y = 3; y < height - 3; y++) {
    for (let x = 3; x < width - 3; x++) {
      const p = y * width + x;
      const n = [lum[p - 3], lum[p + 3], lum[p - 3 * width], lum[p + 3 * width]];
      // Edges of text and pictures are noise far stronger than a dot: only
      // flat surroundings count.
      if (Math.max(...n) - Math.min(...n) > 8) continue;
      const d = lum[p] - (n[0] + n[1] + n[2] + n[3]) / 4;
      if (d > 4 || d < -ALPHA - 4) continue;
      const k = (y % TILE) * TILE + (x % TILE);
      sum[k] += d;
      count[k]++;
    }
  }
  const at = (x, y) => {
    const k = (((y % TILE) + TILE) % TILE) * TILE + (((x % TILE) + TILE) % TILE);
    return count[k] ? sum[k] / count[k] : 0;
  };
  const cellsAt = (sx, sy) => {
    const cells = new Float64Array(GRID * GRID);
    for (let gy = 0; gy < GRID; gy++) {
      for (let gx = 0; gx < GRID; gx++) {
        let v = 0;
        for (let dy = 0; dy < DOT; dy++) for (let dx = 0; dx < DOT; dx++) v += at(sx + gx * CELL + DOT_AT + dx, sy + gy * CELL + DOT_AT + dy);
        cells[gy * GRID + gx] = v / (DOT * DOT);
      }
    }
    return cells;
  };
  const variance = (a) => {
    const m = a.reduce((s, v) => s + v, 0) / a.length;
    return a.reduce((s, v) => s + (v - m) * (v - m), 0) / a.length;
  };

  // The sub-cell offset: where the 64 cells are most spread (dots vs blanks).
  let cells = null;
  let bestVar = -1;
  for (let sy = 0; sy < CELL; sy++) {
    for (let sx = 0; sx < CELL; sx++) {
      const c = cellsAt(sx, sy);
      const v = variance(c);
      if (v > bestVar) {
        bestVar = v;
        cells = c;
      }
    }
  }

  // Which cell is the first, and where dots end: the CRC decides.
  const sorted = [...cells].sort((a, b) => a - b);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  let best = null;
  for (let k = 12; k <= 52; k++) {
    const threshold = (sorted[k - 1] + sorted[k]) / 2;
    for (let ry = 0; ry < GRID; ry++) {
      for (let rx = 0; rx < GRID; rx++) {
        const bytes = Buffer.alloc(8);
        const ones = [];
        const zeros = [];
        for (let i = 0; i < 64; i++) {
          const v = cells[((ry + (i >> 3)) % GRID) * GRID + ((rx + (i & 7)) % GRID)];
          if (v < threshold) {
            ones.push(v);
            bytes[i >> 3] |= 1 << (7 - (i & 7));
          } else zeros.push(v);
        }
        if ((zlib.crc32(bytes.subarray(0, 4)) >>> 0) !== bytes.readUInt32BE(4)) continue;
        const spread = Math.sqrt((variance(ones) * ones.length + variance(zeros) * zeros.length) / 64) || 1e-9;
        const confidence = (mean(zeros) - mean(ones)) / spread;
        if (!best || confidence > best.confidence) best = { fingerprint: bytes.subarray(0, 4).toString('hex'), confidence };
      }
    }
  }
  return best && best.confidence >= MIN_CONFIDENCE ? best : null;
}
