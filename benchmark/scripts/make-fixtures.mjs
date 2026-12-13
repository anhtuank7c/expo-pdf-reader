#!/usr/bin/env node
// Generates the benchmark PDFs, the same bytes on every machine (fixed seed),
// so anyone can rerun the benchmark on the same documents:
//
//   text-10.pdf     10 pages of text (Helvetica)
//   images-100.pdf  100 pages, two photos and a paragraph on each
//   scans-500.pdf   500 pages, each a full-page scan (JPEG, 150 dpi A4)
//   scans-1000.pdf  1,000 pages, the same kind
//
// Scans and photos come from a pool of distinct images; every page embeds its
// own copy (its own image object), so no PDF reader can share decoding work
// between pages.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
fs.mkdirSync(out, { recursive: true });

// mulberry32: small, fast, deterministic.
let seed = 0x5eed;
const rand = () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const WORDS = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat'.split(' ');
const sentence = (n) => Array.from({ length: n }, () => WORDS[Math.floor(rand() * WORDS.length)]).join(' ');

/** A page of a scanned book: off-white paper with grain, lines of "words", a slight tilt. */
function scan(w, h) {
  const data = Buffer.alloc(w * h * 4);
  const tilt = (rand() - 0.5) * 0.01;
  const paper = 232 + Math.floor(rand() * 12);
  // Lines of words: dark runs with gaps, in a text block with margins.
  const lineH = 26;
  const ink = new Uint8Array(w * h);
  for (let y0 = 140; y0 < h - 160; y0 += lineH) {
    let x = 110 + Math.floor(rand() * 20);
    const end = w - 110 - Math.floor(rand() * 80);
    while (x < end) {
      const len = 18 + Math.floor(rand() * 70);
      for (let y = y0; y < y0 + 13; y++) {
        for (let xx = x; xx < Math.min(x + len, end); xx++) {
          const yy = Math.round(y + (xx - w / 2) * tilt);
          if (yy >= 0 && yy < h && rand() < 0.62) ink[yy * w + xx] = 1;
        }
      }
      x += len + 9 + Math.floor(rand() * 6);
    }
  }
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    const grain = (rand() - 0.5) * 18;
    const v = ink[i] ? 40 + rand() * 50 : paper + grain;
    const c = Math.max(0, Math.min(255, v));
    data[p] = c;
    data[p + 1] = c;
    data[p + 2] = Math.max(0, c - 6); // a little yellow
    data[p + 3] = 255;
  }
  return jpeg.encode({ data, width: w, height: h }, 60).data;
}

/** A photo: smooth color fields with texture. */
function photo(w, h) {
  const data = Buffer.alloc(w * h * 4);
  const c = Array.from({ length: 6 }, () => 40 + rand() * 200);
  const f = 0.004 + rand() * 0.01;
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p += 4) {
      const s = Math.sin(x * f + y * f * 0.7) * 0.5 + 0.5;
      const n = (rand() - 0.5) * 30;
      data[p] = Math.max(0, Math.min(255, c[0] * s + c[3] * (1 - s) + n));
      data[p + 1] = Math.max(0, Math.min(255, c[1] * s + c[4] * (1 - s) + n));
      data[p + 2] = Math.max(0, Math.min(255, c[2] * s + c[5] * (1 - s) + n));
      data[p + 3] = 255;
    }
  }
  return jpeg.encode({ data, width: w, height: h }, 80).data;
}

const A4 = [595.28, 841.89];

async function textDoc(file, pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(A4);
    page.drawText(`Chapter ${i + 1}`, { x: 56, y: 780, size: 20, font });
    let y = 740;
    while (y > 60) {
      page.drawText(sentence(12), { x: 56, y, size: 11, font, color: rgb(0.1, 0.1, 0.1) });
      y -= 16;
    }
  }
  await save(doc, file);
}

async function imagesDoc(file, pages) {
  const pool = Array.from({ length: 24 }, () => photo(1200, 800));
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(A4);
    for (const [k, y] of [[0, 470], [1, 120]]) {
      const img = await doc.embedJpg(pool[(i * 2 + k) % pool.length]);
      page.drawImage(img, { x: 56, y, width: 483, height: 322 });
    }
    page.drawText(sentence(10), { x: 56, y: 450, size: 11, font });
    page.drawText(sentence(10), { x: 56, y: 100, size: 11, font });
  }
  await save(doc, file);
}

async function scansDoc(file, pages, pool) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(A4);
    const img = await doc.embedJpg(pool[i % pool.length]);
    page.drawImage(img, { x: 0, y: 0, width: A4[0], height: A4[1] });
  }
  await save(doc, file);
}

async function save(doc, file) {
  const bytes = await doc.save({ useObjectStreams: false });
  fs.writeFileSync(path.join(out, file), bytes);
  console.log(`${file}: ${doc.getPageCount()} pages, ${(bytes.length / 1024 / 1024).toFixed(1)} MB`);
}

const only = process.argv.slice(2);
const want = (f) => !only.length || only.includes(f);
if (want('text-10.pdf')) await textDoc('text-10.pdf', 10);
if (want('images-100.pdf')) await imagesDoc('images-100.pdf', 100);
if (want('scans-500.pdf') || want('scans-1000.pdf')) {
  const pool = Array.from({ length: 40 }, () => scan(1240, 1754));
  if (want('scans-500.pdf')) await scansDoc('scans-500.pdf', 500, pool);
  if (want('scans-1000.pdf')) await scansDoc('scans-1000.pdf', 1000, pool);
}
