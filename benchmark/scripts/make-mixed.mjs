// A document whose pages differ in size, with each page's objects spread out
// by an image: checks that the layout settles in place as real sizes arrive
// over ranges (not part of the timed benchmark).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import jpeg from 'jpeg-js';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
fs.mkdirSync(out, { recursive: true });

const block = (w, h, seed) => {
  const data = Buffer.alloc(w * h * 4);
  let x = seed * 2654435761 >>> 0;
  for (let p = 0; p < data.length; p += 4) {
    x = (x * 1103515245 + 12345) >>> 0;
    data[p] = 120 + (x >>> 24) % 100;
    data[p + 1] = 140 + (x >>> 16) % 80;
    data[p + 2] = 160 + (x >>> 8) % 60;
    data[p + 3] = 255;
  }
  return jpeg.encode({ data, width: w, height: h }, 90).data;
};

const SIZES = [[595.28, 841.89], [841.89, 595.28], [420, 595.28], [612, 1008]];
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.HelveticaBold);
for (let i = 0; i < 300; i++) {
  const [w, h] = SIZES[i % SIZES.length];
  const page = doc.addPage([w, h]);
  const img = await doc.embedJpg(block(700, 500, i + 1));
  page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  page.drawRectangle({ x: 4, y: 4, width: w - 8, height: h - 8, borderColor: rgb(0.8, 0, 0), borderWidth: 6 });
  page.drawText(`${i + 1}`, { x: w / 2 - 60, y: h / 2 - 30, size: 96, font, color: rgb(0, 0, 0) });
}
const bytes = await doc.save({ useObjectStreams: false });
fs.writeFileSync(path.join(out, 'mixed-300.pdf'), bytes);
console.log(`mixed-300.pdf: ${(bytes.length / 1024 / 1024).toFixed(1)} MB`);
