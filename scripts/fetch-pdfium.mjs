#!/usr/bin/env node
// Downloads the prebuilt PDFium libraries (bblanchon/pdfium-binaries) pinned
// below, checks their SHA-256 and extracts them to third-party/pdfium/<abi>/.
// The libraries are not committed: run `npm run fetch-pdfium` after cloning.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RELEASE = 'chromium/8152';
const ASSETS = {
  'android-arm64': '97085db0665639f2c7d5453d3b982b16c6bbb450f4c5170a3cf7ec0df7575ab9',
  'android-x64': '25436b6e5a761b92faae592edcf6c355a802860e842bd34c73cf9f519c9c3e43',
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const only = process.argv.slice(2);
for (const [abi, sha] of Object.entries(ASSETS)) {
  if (only.length && !only.includes(abi)) continue;
  const dest = path.join(root, 'third-party', 'pdfium', abi);
  if (fs.existsSync(path.join(dest, 'VERSION'))) {
    console.log(`pdfium ${abi}: already there`);
    continue;
  }
  const url = `https://github.com/bblanchon/pdfium-binaries/releases/download/${RELEASE}/pdfium-${abi}.tgz`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== sha) throw new Error(`pdfium ${abi}: SHA-256 ${got}, expected ${sha}`);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const archive = path.join(dest, '..', `pdfium-${abi}.tgz`);
  fs.writeFileSync(archive, bytes);
  // Relative paths: GNU tar reads "D:…" as a remote host.
  execFileSync('tar', ['-xzf', path.relative(dest, archive), '-C', '.'], { cwd: dest });
  fs.rmSync(archive);
  console.log(`pdfium ${abi}: ${RELEASE}, ${bytes.length} bytes, SHA-256 ok`);
}
