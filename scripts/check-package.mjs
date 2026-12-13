#!/usr/bin/env node
// Checks what the npm package holds, so a release never ships without PDFium
// or with files that are not meant for it (the sample server, test books…).
//
//   node scripts/check-package.mjs            pack (dry run) and check the file list
//   node scripts/check-package.mjs --prepack  check the files on disk (run by prepack)
//
// The iOS xcframework can only be assembled on macOS. Set
// EXPO_PDF_READER_SKIP_IOS=1 to check an Android-only package (CI on Linux,
// a local dry run on Windows); a release must never set it.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skipIos = process.env.EXPO_PDF_READER_SKIP_IOS === '1';

const required = [
  'package.json',
  'expo-module.config.json',
  'lib/index.js',
  'lib/index.d.ts',
  'lib/ui/index.js',
  'lib/ui/index.d.ts',
  'src/index.ts',
  'android/build.gradle',
  'android/CMakeLists.txt',
  'android/src/main/cpp/pdfreader.cpp',
  'third-party/pdfium/android-arm64/lib/libpdfepr.so',
  'third-party/pdfium/android-arm64/include/fpdfview.h',
  'third-party/pdfium/android-arm64/LICENSE',
  'third-party/pdfium/android-x64/lib/libpdfepr.so',
  'third-party/pdfium/android-x64/include/fpdfview.h',
  'third-party/pdfium/android-x64/LICENSE',
  'ios/ExpoPdfReader.podspec',
  'ios/PdfReaderModule.swift',
  'ios/PrivacyInfo.xcprivacy',
  ...(skipIos ? [] : ['ios/Frameworks/pdfium.xcframework/Info.plist']),
  'LICENSE',
  'README.md',
  'CHANGELOG.md',
];

// Nothing under these may be published.
const forbidden = [
  /^server\//,
  /^example\//,
  /^fixtures\//,
  /^docs\//,
  /^scripts\//,
  /^android\/build\//,
  /^android\/\.cxx\//,
  /^android\/src\/(androidTest|sharedTest|test)\//,
  /^ios\/tests\//,
  /^third-party\/pdfium\/ios-/,
  // Only the renamed copy (libpdfepr.so) may ship: see fetch-pdfium.mjs.
  /(^|\/)libpdfium\.so$/,
  /\.pdf$/i,
  /(^|\/)\.env/,
  /\.(p12|pfx|pem|key|jks|keystore)$/i,
];

const fail = (msg) => {
  console.error(`check-package: ${msg}`);
  process.exit(1);
};

if (process.argv.includes('--prepack')) {
  const missing = required.filter((f) => !fs.existsSync(path.join(root, f)));
  if (missing.length) {
    fail(
      `missing before packing:\n  ${missing.join('\n  ')}\n` +
        'Run `npm run fetch-pdfium` (on macOS for the iOS xcframework) and `npm run build`.',
    );
  }
  console.log(`check-package: ${required.length} required files present${skipIos ? ' (iOS skipped)' : ''}`);
  process.exit(0);
}

// A fixed command line: nothing from outside goes into it.
const out = execSync('npm pack --dry-run --json --ignore-scripts', {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
// npm's --json: older npm prints an array `[ {…} ]`, npm 10+ prints an object
// keyed by the package name `{ "name": {…} }`. Take the single entry either way.
const parsed = JSON.parse(out.slice(out.search(/[[{]/)));
const pack = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
const files = pack.files.map((f) => f.path.replace(/\\/g, '/'));
const set = new Set(files);

const missing = required.filter((f) => !set.has(f));
if (missing.length) fail(`missing from the package:\n  ${missing.join('\n  ')}`);

const leaked = files.filter((f) => forbidden.some((re) => re.test(f)));
if (leaked.length) fail(`must not be published:\n  ${leaked.join('\n  ')}`);

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
console.log(
  `check-package: ${pack.name}@${pack.version}, ${files.length} files, ` +
    `${mb(pack.size)} packed, ${mb(pack.unpackedSize)} unpacked${skipIos ? ' (iOS skipped)' : ''}`,
);
