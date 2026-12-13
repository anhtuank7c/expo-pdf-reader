#!/usr/bin/env node
// Medians of the runs in a results/raw/*.jsonl file (the newest by default),
// as Markdown tables: results/<date>-<device>.md, printed too.
//
//   node scripts/report.mjs [results/raw/<file>.jsonl]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawDir = path.join(here, 'results', 'raw');
const file =
  process.argv[2] ??
  path.join(
    rawDir,
    fs.readdirSync(rawDir).filter((f) => f.endsWith('.jsonl')).sort().at(-1) ?? '',
  );
const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const meta = lines.find((l) => l.meta)?.meta;
const rows = lines.filter((l) => !l.meta);

const NAMES = { epr: 'expo-pdf-reader', eprlean: 'expo-pdf-reader, viewer only¹', better: 'react-native-better-pdf', rnpdf: 'react-native-pdf' };
const LIBS = ['epr', 'eprlean', 'better', 'rnpdf'].filter((l) => rows.some((r) => r.lib === l));
const median = (xs) => {
  const v = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const fmt = (x, unit = '', digits = 0) => (x == null ? '–' : `${x.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })}${unit}`);
const pages = (f) => Number(/-(\d+)\.pdf$/.exec(f)?.[1] ?? 0);
const label = (f) => {
  const n = pages(f).toLocaleString('en-US');
  if (f.startsWith('text')) return `${n} pages, text`;
  if (f.startsWith('images')) return `${n} pages, images`;
  return `${n} pages, scans`;
};
const size = (f) => {
  const p = path.join(here, 'fixtures', f);
  return fs.existsSync(p) ? `${(fs.statSync(p).size / 1048576).toFixed(0)} MB` : '';
};

function stats(source, f, lib) {
  const rs = rows.filter((r) => r.source === source && r.file === f && r.lib === lib);
  const ok = rs.filter((r) => !r.error);
  return {
    n: rs.length,
    failed: rs.length - ok.length,
    errors: [...new Set(rs.filter((r) => r.error).map((r) => r.error))],
    load: median(ok.map((r) => r.loadMs)),
    pss: median(rs.map((r) => r.peakPssMb)),
    cpu: median(ok.map((r) => r.cpuScrollPct)),
    janky: median(ok.map((r) => (r.frames ? (100 * r.janky) / r.frames : null))),
    p90: median(ok.map((r) => r.p90)),
    p99: median(ok.map((r) => r.p99)),
    bytesAtLoad: median(ok.map((r) => r.bytesAtLoad)),
    bytes: median(rs.map((r) => r.bytes)),
    lastPage: median(ok.map((r) => r.lastPage)),
  };
}

const cell = (s, value) => (s.failed === s.n ? `fails (${s.errors.join(', ')})` : value + (s.failed ? ` (${s.failed}/${s.n} failed)` : ''));

let md = '';
const out = (s = '') => (md += s + '\n');

out(`# Benchmark: ${meta.device.model}, Android ${meta.device.android}${meta.device.emulator ? ' (emulator)' : ''}`);
out();
out(
  `${new Date(meta.at).toISOString().slice(0, 10)}. Release build, ${meta.device.abi}, ${meta.device.cores} cores, ${(meta.device.ramMb / 1024).toFixed(1)} GB RAM` +
    (meta.device.emulator ? ` (host: ${meta.host})` : '') +
    `. Medians of ${meta.runs} runs; ${meta.swipes} flings per run.`,
);
out();
out(Object.entries(meta.versions).map(([k, v]) => `\`${k}\` ${v}`).join(', ') + '.');
out();

const files = (source) => [...new Set(rows.filter((r) => r.source === source).map((r) => r.file))].sort((a, b) => pages(a) - pages(b) || a.localeCompare(b));

if (files('file').length) {
  out('## Local files');
  out();
  out('| Document | Library | Load | Peak PSS | CPU while flinging | Janky frames | Frame time p90 / p99 |');
  out('| --- | --- | ---: | ---: | ---: | ---: | ---: |');
  for (const f of files('file')) {
    for (const lib of LIBS) {
      const s = stats('file', f, lib);
      if (!s.n) continue;
      out(
        `| ${label(f)} (${size(f)}) | ${NAMES[lib]} | ${cell(s, fmt(s.load, ' ms'))} | ${fmt(s.pss, ' MB')} | ${s.failed === s.n ? '–' : fmt(s.cpu, ' %')} | ${s.failed === s.n ? '–' : fmt(s.janky, ' %', 1)} | ${s.failed === s.n ? '–' : `${fmt(s.p90)} / ${fmt(s.p99, ' ms')}`} |`,
      );
    }
  }
  out();
}

if (files('url').length) {
  out(`## From a URL (${meta.mbps} Mbit/s)`);
  out();
  out('| Document | Library | Load | Downloaded at load | Downloaded in the run | Peak PSS |');
  out('| --- | --- | ---: | ---: | ---: | ---: |');
  for (const f of files('url')) {
    for (const lib of LIBS) {
      const s = stats('url', f, lib);
      if (!s.n) continue;
      const mb = (b) => (b == null ? '–' : `${(b / 1048576).toFixed(1)} MB`);
      out(`| ${label(f)} (${size(f)}) | ${NAMES[lib]} | ${cell(s, fmt(s.load, ' ms'))} | ${mb(s.bytesAtLoad)} | ${mb(s.bytes)} | ${fmt(s.pss, ' MB')} |`);
    }
  }
  out();
}

if (LIBS.includes('eprlean')) {
  out('¹ `detectLinks`, `detectCodes`, `minimap` and `bookmarkCorner` off: what the two others do not do at all (finding links, phone numbers, dates and QR codes on the page; the minimap; the bookmark ribbon).');
  out();
}

const slug = `${new Date(meta.at).toISOString().slice(0, 10)}-${meta.device.model.replace(/[^\w]+/g, '-').toLowerCase()}`;
const target = path.join(here, 'results', `${slug}.md`);
fs.writeFileSync(target, md);
process.stdout.write(md);
console.log(`\n→ ${path.relative(process.cwd(), target)}`);
