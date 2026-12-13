#!/usr/bin/env node
// Downloads the prebuilt PDFium libraries (bblanchon/pdfium-binaries) pinned
// below, checks their SHA-256 and extracts them to third-party/pdfium/<abi>/.
// On macOS it also assembles ios/Frameworks/pdfium.xcframework for the pod.
// The libraries are not committed, but they are published in the npm package
// (package.json "files"), so apps that install it need nothing else. In a
// clone, run `npm run fetch-pdfium` once.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RELEASE = 'chromium/8152';
const ASSETS = {
  'android-arm64': '97085db0665639f2c7d5453d3b982b16c6bbb450f4c5170a3cf7ec0df7575ab9',
  'android-x64': '25436b6e5a761b92faae592edcf6c355a802860e842bd34c73cf9f519c9c3e43',
  'ios-device-arm64': '720108deb507122b46ffc9478436790318a07fbeeb835275f140d99069ea2845',
  'ios-simulator-arm64': '4d5d0dfdf7465a249831c7c64ad40ea6c8d1fdad748b6db5ee581e18ebbf4884',
  'ios-simulator-x64': 'd21aa22f5be106b72fc6da8dffc5ef30496a4ebf24e6f57813c23d8cf26200bd',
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

// iOS: the three dylibs as one xcframework, which the podspec vendors from
// ios/Frameworks (macOS only: it needs Xcode's tools).
const ios = ['ios-device-arm64', 'ios-simulator-arm64', 'ios-simulator-x64'];
const dir = (abi) => path.join(root, 'third-party', 'pdfium', abi);
const xc = path.join(root, 'ios', 'Frameworks', 'pdfium.xcframework');
if (process.platform === 'darwin' && ios.every((a) => fs.existsSync(path.join(dir(a), 'VERSION'))) && !fs.existsSync(xc)) {
  const work = fs.mkdtempSync(path.join(root, 'third-party', 'pdfium', 'build-'));
  const framework = (name, abis) => {
    const fw = path.join(work, name, 'pdfium.framework');
    fs.mkdirSync(path.join(fw, 'Headers'), { recursive: true });
    const bin = path.join(fw, 'pdfium');
    execFileSync('lipo', ['-create', ...abis.map((a) => path.join(dir(a), 'lib', 'libpdfium.dylib')), '-output', bin]);
    execFileSync('install_name_tool', ['-id', '@rpath/pdfium.framework/pdfium', bin]);
    for (const f of fs.readdirSync(path.join(dir(abis[0]), 'include'))) {
      if (f.endsWith('.h')) fs.copyFileSync(path.join(dir(abis[0]), 'include', f), path.join(fw, 'Headers', f));
    }
    // The Info.plist must not promise less than the binary asks for.
    const min = /minos (\S+)/.exec(execFileSync('vtool', ['-arch', 'arm64', '-show-build', bin]).toString())[1];
    const platform = name === 'device' ? 'iPhoneOS' : 'iPhoneSimulator';
    const info = { CFBundleExecutable: 'pdfium', CFBundleIdentifier: 'org.pdfium.pdfium', CFBundleName: 'pdfium', CFBundlePackageType: 'FMWK', CFBundleInfoDictionaryVersion: '6.0', CFBundleShortVersionString: RELEASE.split('/')[1], CFBundleVersion: RELEASE.split('/')[1], MinimumOSVersion: min };
    fs.writeFileSync(
      path.join(fw, 'Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${Object.entries(info).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join('')}<key>CFBundleSupportedPlatforms</key><array><string>${platform}</string></array></dict></plist>\n`,
    );
    execFileSync('codesign', ['--force', '--sign', '-', fw]);
    return fw;
  };
  const device = framework('device', [ios[0]]);
  const simulator = framework('simulator', ios.slice(1));
  fs.mkdirSync(path.dirname(xc), { recursive: true });
  execFileSync('xcodebuild', ['-create-xcframework', '-framework', device, '-framework', simulator, '-output', xc]);
  fs.rmSync(work, { recursive: true, force: true });
  console.log('pdfium ios: pdfium.xcframework');
}
