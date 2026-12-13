#!/usr/bin/env node
// A small HTTP server for the iOS benchmark, bound to the Mac's LAN address so
// the example app on a wired iPhone can reach it (iOS has no `adb reverse`).
// It serves the same fixtures as the Android runner, with Range support and
// the same 40 Mbit/s throttle, and captures the results the app posts back.
//
//   node scripts/serve-ios.mjs [--port 3100] [--mbps 40]
//
// Endpoints the example app's benchmark uses (library.tsx):
//   GET  /books            -> [{ id, name, bytes }] for the fixtures
//   GET  /books/<id>       -> the fixture, with Range (the app opens it ranged)
//   POST /bench            -> { run, book, result | error } from benchmark()
// Captured results go to results/raw/ios-<time>.jsonl.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const PORT = Number(opt('port', '3100'));
const MBPS = Number(opt('mbps', '40'));
const FIXTURES = path.join(here, 'fixtures');

const rawDir = path.join(here, 'results', 'raw');
fs.mkdirSync(rawDir, { recursive: true });
const logFile = path.join(rawDir, `ios-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);

const lanIp = () => {
  for (const nics of Object.values(os.networkInterfaces())) {
    for (const nic of nics ?? []) {
      if (nic.family === 'IPv4' && !nic.internal) return nic.address;
    }
  }
  return '127.0.0.1';
};

const fixtures = () =>
  fs
    .readdirSync(FIXTURES)
    .filter((f) => /\.pdf$/i.test(f))
    .map((f) => ({ id: f, name: f, bytes: fs.statSync(path.join(FIXTURES, f)).size }));

const server = http.createServer((req, res) => {
  // Results the app posts back.
  if (req.method === 'POST' && req.url === '/bench') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.end('ok');
      fs.appendFileSync(logFile, body.trim() + '\n');
      try {
        const r = JSON.parse(body);
        if (r.error) {
          console.log(`  ✗ ${r.book}: ${r.error}`);
        } else {
          const b = r.result ?? {};
          const mb = (n) => (n == null ? '—' : `${(n / 1e6).toFixed(2)} MB`);
          console.log(
            `  ✓ ${r.book} run ${r.run}: open ${b.openMs} ms, read-to-open ${mb(b.bytesAfterOpen)}, ` +
              `peak heap ${b.nativeHeapMb?.peak?.toFixed?.(0) ?? '—'} MB, pages ${b.pageCount}`,
          );
        }
      } catch {}
    });
    return;
  }
  // The fixture list.
  if (req.method === 'GET' && req.url === '/books') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(fixtures()));
  }
  // A fixture, with Range support and the shared throttle.
  const m = /^\/books\/([\w.-]+\.pdf)$/.exec(req.url ?? '');
  const file = m && path.join(FIXTURES, m[1]);
  if (!file || !file.startsWith(FIXTURES) || !fs.existsSync(file)) {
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
  // Throttled to MBPS megabits per second, the same way as the Android runner:
  // paused for a full socket or for running ahead of the rate, resumed only
  // when neither holds.
  const stream = fs.createReadStream(file, { start, end, highWaterMark: 64 * 1024 });
  const began = Date.now();
  let sent = 0;
  let full = false;
  let aheadUntil = 0;
  let timer = null;
  const resume = () => {
    timer = null;
    if (full) return;
    const wait = aheadUntil - Date.now();
    if (wait > 0) timer = setTimeout(resume, wait + 1);
    else stream.resume();
  };
  stream.on('data', (chunk) => {
    sent += chunk.length;
    if (!res.write(chunk)) {
      full = true;
      stream.pause();
    }
    const due = ((sent * 8) / (MBPS * 1e6)) * 1000 - (Date.now() - began);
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
  res.on('close', () => stream.destroy());
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`iOS benchmark server on http://${lanIp()}:${PORT}  (throttle ${MBPS} Mbit/s)`);
  console.log(`fixtures: ${fixtures().map((f) => f.name).join(', ')}`);
  console.log(`results -> ${logFile}\n`);
});
