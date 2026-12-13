#!/usr/bin/env node
// Runs the benchmark on one Android phone or emulator (release build of the
// benchmark app installed: `npm run android --workspace benchmark`).
//
//   node scripts/run-android.mjs [--runs 3] [--libs epr,eprlean,better,rnpdf]
//        [--local text-10.pdf,images-100.pdf,scans-500.pdf,scans-1000.pdf]
//        [--remote images-100.pdf,scans-1000.pdf] [--mbps 40] [--swipes 20]
//
// For every document, library and run (the libraries in a new order each
// round): the app is stopped, then opened on the document with a deep link.
// Measured the same way for the three libraries:
//   load      the library's own load event, from the viewer's first render
//   PSS       the app's total PSS (dumpsys meminfo), sampled through the run: peak
//   CPU       the app's CPU time while flinging (/proc/<pid>/stat), as % of one core
//   frames    dumpsys gfxinfo over the flings: janky %, 50th/90th/99th percentile
//   bytes     for URLs: bytes the server sent until the end of the run
// Results go to results/raw/<time>.jsonl; `npm run report` makes the tables.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = 'dev.bench.pdfreader';
const ACTIVITY = `${PKG}/.MainActivity`;

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const list = (s) => (s ? s.split(',').filter(Boolean) : []);
const RUNS = Number(opt('runs', '3'));
const LIBS = list(opt('libs', 'epr,eprlean,better,rnpdf'));
const LOCAL = list(opt('local', 'text-10.pdf,images-100.pdf,scans-500.pdf,scans-1000.pdf'));
const REMOTE = list(opt('remote', 'images-100.pdf,scans-1000.pdf'));
const MBPS = Number(opt('mbps', '40'));
const SWIPES = Number(opt('swipes', '20'));
const PORT = Number(opt('port', '3199'));
const LOAD_TIMEOUT = 300_000;

// The Android SDK's adb, not another one on the PATH (emulator suites ship old ones).
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk');
const ADB = fs.existsSync(path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'))
  ? path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')
  : 'adb';

const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const adbAsync = (...a) =>
  new Promise((resolve) => execFile(ADB, a, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (err, out) => resolve(err ? '' : out)));
const shell = (cmd) => adb('shell', cmd);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- the computer's side: results, and documents served with Range support --------

const waiting = new Map(); // run id -> handlers
let served = 0;
const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/result') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.end('ok');
      try {
        const r = JSON.parse(body);
        waiting.get(r.run)?.(r);
      } catch {}
    });
    return;
  }
  const m = /^\/files\/([\w.-]+\.pdf)(\?raw=1)?$/.exec(req.url ?? '');
  const raw = Boolean(m?.[2]);
  const file = m && path.join(here, 'fixtures', m[1]);
  if (!file || !fs.existsSync(file)) {
    res.statusCode = 404;
    return res.end();
  }
  const size = fs.statSync(file).size;
  let start = 0;
  let end = size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Cache-Control', 'no-store');
  if (range) {
    if (range[1] === '') start = Math.max(0, size - Number(range[2]));
    else {
      start = Number(range[1]);
      if (range[2] !== '') end = Math.min(Number(range[2]), size - 1);
    }
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  res.setHeader('Content-Length', end - start + 1);
  if (req.method === 'HEAD') return res.end();
  // Throttled to MBPS megabits per second, per response (not the setup copies: ?raw=1).
  const stream = fs.createReadStream(file, { start, end, highWaterMark: 64 * 1024 });
  const began = Date.now();
  let sent = 0;
  // Paused for either reason (the socket is full, or ahead of the rate):
  // resumed only once neither holds, so a drain cannot skip the throttle.
  let full = false;
  let aheadUntil = 0;
  let timer = null;
  const resume = () => {
    timer = null;
    if (full) return; // the drain resumes it
    const wait = aheadUntil - Date.now();
    // Timers can fire a little early: try again rather than stall for good.
    if (wait > 0) timer = setTimeout(resume, wait + 1);
    else stream.resume();
  };
  stream.on('data', (chunk) => {
    sent += chunk.length;
    if (!raw) served += chunk.length;
    if (!res.write(chunk)) {
      full = true;
      stream.pause();
    }
    if (raw) return;
    const due = (sent * 8) / (MBPS * 1e6) * 1000 - (Date.now() - began);
    if (due > 0) {
      aheadUntil = Date.now() + due;
      stream.pause();
      if (!timer) timer = setTimeout(resume, due + 1);
    }
  });
  res.on('drain', () => {
    full = false;
    resume();
  });
  stream.on('end', () => res.end());
  res.on('close', () => {
    if (timer) clearTimeout(timer);
    stream.destroy();
  });
});

// --- the phone's side ----------------------------------------------------------------

const pidOf = () => shell(`pidof ${PKG} || true`).trim().split(/\s+/)[0] || null;

async function pss() {
  const out = await adbAsync('shell', 'dumpsys', 'meminfo', PKG);
  const m = /TOTAL PSS:\s+(\d+)/.exec(out) ?? /^\s*TOTAL\s+(\d+)/m.exec(out);
  return m ? Number(m[1]) / 1024 : null;
}

function cpuTicks(stat) {
  // Fields after the command name, which is in parentheses and may hold spaces.
  const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return Number(f[11]) + Number(f[12]); // utime + stime
}

function gfx(out) {
  const num = (re) => {
    const m = re.exec(out);
    return m ? Number(m[1]) : null;
  };
  return {
    frames: num(/Total frames rendered:\s*(\d+)/),
    janky: num(/Janky frames:\s*(\d+)/),
    p50: num(/50th percentile:\s*(\d+)ms/),
    p90: num(/90th percentile:\s*(\d+)ms/),
    p99: num(/99th percentile:\s*(\d+)ms/),
  };
}

async function one({ lib, file, remote, round }) {
  const run = `${lib}-${file}-${remote ? 'url' : 'file'}-${round}-${Date.now()}`;
  const uri = remote ? `http://127.0.0.1:${PORT}/files/${file}` : `file://${DEVICE_DIR}/${file}`;
  shell(`am force-stop ${PKG}`);
  await sleep(1500);
  served = 0;

  const events = [];
  let resolveLoad;
  const loaded = new Promise((r) => (resolveLoad = r));
  waiting.set(run, (r) => {
    events.push(r);
    if (r.event === 'load' || r.event === 'error') resolveLoad(r);
  });

  const url = `pdfbench://open?lib=${lib}&uri=${encodeURIComponent(uri)}&run=${run}&port=${PORT}`;
  shell(`am start -W -a android.intent.action.VIEW -n ${ACTIVITY} -d '${url}'`);

  // PSS through the whole run.
  const samples = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const v = await pss();
      if (v != null) samples.push(v);
      await sleep(400);
    }
  })();

  const result = { run, lib, file, source: remote ? 'url' : 'file', round };
  const first = await Promise.race([loaded, sleep(LOAD_TIMEOUT).then(() => null)]);
  if (!first) result.error = pidOf() ? 'timeout' : 'crashed';
  else if (first.event === 'error') result.error = first.message;
  else {
    result.loadMs = Math.round(first.ms);
    result.pageCount = first.pageCount;
    result.bytesAtLoad = remote ? served : undefined;
    await sleep(2000); // the first pages render
    const pid = pidOf();
    if (!pid) result.error = 'crashed';
    else {
      const [w, h] = /(\d+)x(\d+)/.exec(shell('wm size')).slice(1).map(Number);
      const swipe = `input swipe ${w >> 1} ${Math.round(h * 0.78)} ${w >> 1} ${Math.round(h * 0.22)} 80`;
      const out = shell(
        `dumpsys gfxinfo ${PKG} reset >/dev/null; cat /proc/uptime; cat /proc/${pid}/stat; ` +
          `for i in $(seq ${SWIPES}); do ${swipe}; done; cat /proc/uptime; cat /proc/${pid}/stat`,
      );
      const lines = out.trim().split('\n');
      const [t1, s1, t2, s2] = lines;
      const seconds = parseFloat(t2) - parseFloat(t1);
      result.cpuScrollPct = Math.round(((cpuTicks(s2) - cpuTicks(s1)) / 100 / seconds) * 100);
      result.scrollSeconds = Math.round(seconds * 10) / 10;
      Object.assign(result, gfx(shell(`dumpsys gfxinfo ${PKG}`)));
      await sleep(1500);
      if (!pidOf()) result.error = 'crashed';
    }
  }
  sampling = false;
  await sampler;
  waiting.delete(run);
  result.peakPssMb = samples.length ? Math.round(Math.max(...samples)) : null;
  result.lastPage = Math.max(0, ...events.filter((e) => e.event === 'page').map((e) => e.page));
  if (remote) result.bytes = served;
  shell(`am force-stop ${PKG}`);
  return result;
}

// --- main ----------------------------------------------------------------------------

const prop = (k) => shell(`getprop ${k}`).trim();
const device = {
  model: prop('ro.product.model'),
  android: prop('ro.build.version.release'),
  sdk: prop('ro.build.version.sdk'),
  emulator: prop('ro.kernel.qemu') === '1' || prop('ro.boot.qemu') === '1',
  abi: prop('ro.product.cpu.abi'),
  ramMb: Math.round(Number(/MemTotal:\s+(\d+)/.exec(shell('cat /proc/meminfo'))[1]) / 1024),
  cores: Number(shell('nproc').trim()),
};
const versions = Object.fromEntries(
  ['expo-pdf-reader', 'react-native-better-pdf', 'react-native-pdf', 'react-native', 'expo'].map((p) => {
    const f = p === 'expo-pdf-reader' ? path.join(here, '..', 'package.json') : path.join(here, '..', 'node_modules', p, 'package.json');
    return [p, JSON.parse(fs.readFileSync(f, 'utf8')).version];
  }),
);
if (!shell(`pm list packages ${PKG}`).includes(PKG)) {
  console.error(`${PKG} is not installed: npm run android --workspace benchmark`);
  process.exit(1);
}

for (const f of new Set([...LOCAL, ...REMOTE])) {
  if (!fs.existsSync(path.join(here, 'fixtures', f))) {
    console.error(`${f} missing: npm run fixtures --workspace benchmark`);
    process.exit(1);
  }
}
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);

// The documents, copied once into the app's own files (internal storage), where
// all three libraries can read them.
let DEVICE_DIR = null;
if (LOCAL.length) {
  const run = `setup-${Date.now()}`;
  const done = new Promise((r) => waiting.set(run, r));
  const files = LOCAL.map((f) => `${f}:${fs.statSync(path.join(here, 'fixtures', f)).size}`).join(',');
  console.log('copying the documents to the app…');
  shell(`am force-stop ${PKG}`);
  shell(`am start -W -a android.intent.action.VIEW -n ${ACTIVITY} -d '${`pdfbench://setup?files=${encodeURIComponent(files)}&run=${run}&port=${PORT}`}'`);
  const r = await Promise.race([done, sleep(30 * 60_000).then(() => ({ event: 'error', message: 'setup timeout' }))]);
  waiting.delete(run);
  if (r.event !== 'setup') {
    console.error(`setup failed: ${r.message}`);
    process.exit(1);
  }
  DEVICE_DIR = r.dir;
  shell(`am force-stop ${PKG}`);
}

fs.mkdirSync(path.join(here, 'results', 'raw'), { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outFile = path.join(here, 'results', 'raw', `${stamp}.jsonl`);
const write = (o) => fs.appendFileSync(outFile, JSON.stringify(o) + '\n');
write({ meta: { at: new Date().toISOString(), device, versions, runs: RUNS, mbps: MBPS, swipes: SWIPES, host: os.cpus()[0]?.model } });
console.log(device, versions);

const jobs = [...LOCAL.map((file) => ({ file, remote: false })), ...REMOTE.map((file) => ({ file, remote: true }))];
for (const job of jobs) {
  for (let round = 0; round < RUNS; round++) {
    // A new order each round, so no library always runs right after another.
    // Rotate the list by one each round.
    const order = LIBS.map((_, i) => LIBS[(i + round) % LIBS.length]);
    for (const lib of order) {
      const r = await one({ lib, ...job, round });
      write(r);
      console.log(
        `${job.remote ? 'url ' : 'file'} ${job.file.padEnd(15)} ${lib.padEnd(6)} #${round + 1}`,
        r.error ? `ERROR ${r.error}` : `load ${r.loadMs} ms, peak ${r.peakPssMb} MB, cpu ${r.cpuScrollPct}%, janky ${r.janky}/${r.frames}, p90 ${r.p90} ms`,
        r.bytes != null ? `, ${(r.bytes / 1048576).toFixed(1)} MB sent` : '',
      );
    }
  }
}
server.close();
console.log(`\n${outFile}\nnpm run report --workspace benchmark`);
process.exit(0);
