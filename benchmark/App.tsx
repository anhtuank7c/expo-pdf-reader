/**
 * One viewer at a time, chosen by a deep link from scripts/run-android.mjs:
 *
 *   pdfbench://open?lib=epr|better|rnpdf&uri=<file:// or http://>&run=<id>&port=<n>
 *   pdfbench://setup?files=<name:bytes,…>&run=<id>&port=<n>
 *
 * `setup` copies the documents from the computer into the app's own files
 * (once: a file already there with the right size is kept), where all three
 * libraries can read them.
 *
 * The app reports when the library says the document is open (its own load
 * event) and the pages it reaches; everything else (memory, CPU, frames,
 * bytes downloaded) is measured from the computer, the same way for all three.
 * Each library is used as an app would use it by default: no tuning.
 */
import { useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { PdfReaderView } from 'expo-pdf-reader';
import { PdfCache, PdfView } from 'react-native-better-pdf';
import Pdf from 'react-native-pdf';
import ReactNativeBlobUtil from 'react-native-blob-util';

// eprlean: expo-pdf-reader without what the two others do not have at all
// (links, numbers and QR codes found on the page; the minimap; the ribbon).
type Lib = 'epr' | 'eprlean' | 'better' | 'rnpdf';
type Job = { lib: Lib; uri: string; run: string; port: string };
type Setup = { files: string; run: string; port: string };

const query = (s: string) => {
  const q: Record<string, string> = {};
  for (const kv of s.split('&')) {
    const [k, v = ''] = kv.split('=');
    q[k] = decodeURIComponent(v);
  }
  return q;
};

const parse = (url: string | null | undefined): Job | null => {
  const m = url && /^pdfbench:\/\/open\?(.*)$/.exec(url);
  if (!m) return null;
  const q = query(m[1]);
  if (q.lib !== 'epr' && q.lib !== 'eprlean' && q.lib !== 'better' && q.lib !== 'rnpdf') return null;
  return { lib: q.lib, uri: q.uri, run: q.run, port: q.port };
};

const parseSetup = (url: string | null | undefined): Setup | null => {
  const m = url && /^pdfbench:\/\/setup\?(.*)$/.exec(url);
  if (!m) return null;
  const q = query(m[1]);
  return { files: q.files, run: q.run, port: q.port };
};

async function setup({ files, run, port }: Setup) {
  const fs = ReactNativeBlobUtil.fs;
  const dir = `${fs.dirs.DocumentDir}/bench`;
  const post = (body: object) =>
    fetch(`http://127.0.0.1:${port}/result`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ run, ...body }) }).catch(() => {});
  try {
    if (!(await fs.isDir(dir))) await fs.mkdir(dir);
    for (const entry of files.split(',')) {
      const [name, bytes] = entry.split(':');
      const path = `${dir}/${name}`;
      if ((await fs.exists(path)) && Number((await fs.stat(path)).size) === Number(bytes)) continue;
      await ReactNativeBlobUtil.config({ path }).fetch('GET', `http://127.0.0.1:${port}/files/${name}?raw=1`);
      const got = Number((await fs.stat(path)).size);
      if (got !== Number(bytes)) throw new Error(`${name}: ${got} bytes, expected ${bytes}`);
    }
    await post({ event: 'setup', dir });
  } catch (e) {
    await post({ event: 'error', message: String(e) });
  }
}

const report = (job: Job, body: Record<string, unknown>) =>
  fetch(`http://127.0.0.1:${job.port}/result`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ run: job.run, lib: job.lib, ...body }),
  }).catch(() => {});

export default function App() {
  const [job, setJob] = useState<Job | null>(null);
  useEffect(() => {
    const handle = (u: string | null | undefined) => {
      const s = parseSetup(u);
      if (s) setup(s);
      else setJob(parse(u));
    };
    Linking.getInitialURL().then(handle);
    const sub = Linking.addEventListener('url', ({ url }) => handle(url));
    return () => sub.remove();
  }, []);
  if (!job) {
    return (
      <View style={styles.idle}>
        <Text style={styles.idleText}>Waiting for scripts/run-android.mjs</Text>
      </View>
    );
  }
  return <Viewer key={job.run} job={job} />;
}

function Viewer({ job }: { job: Job }) {
  // The clock starts when the viewer is first rendered, for all three.
  const t0 = useRef(performance.now());
  const loaded = useRef(false);
  const maxPage = useRef(0);
  const [ready, setReady] = useState(job.lib !== 'better' || !job.uri.startsWith('http'));

  // No copy kept from an earlier run: every remote open downloads.
  useEffect(() => {
    if (ready) return;
    PdfCache.clear().finally(() => {
      t0.current = performance.now();
      setReady(true);
    });
  }, [ready]);

  const onLoad = (pageCount: number) => {
    if (loaded.current) return;
    loaded.current = true;
    report(job, { event: 'load', ms: performance.now() - t0.current, pageCount });
  };
  const onPage = (page: number) => {
    if (page <= maxPage.current) return;
    maxPage.current = page;
    report(job, { event: 'page', page, ms: performance.now() - t0.current });
  };
  const onError = (message: string) => report(job, { event: 'error', message, ms: performance.now() - t0.current });

  if (!ready) return <View style={styles.page} />;
  return (
    <View style={styles.page}>
      <StatusBar hidden />
      {(job.lib === 'epr' || job.lib === 'eprlean') && (
        <PdfReaderView
          style={styles.fill}
          source={{ uri: job.uri }}
          initialPage={0}
          {...(job.lib === 'eprlean' ? { detectLinks: false, detectCodes: false, minimap: false, bookmarkCorner: false } : {})}
          onLoad={(e) => onLoad(e.pageCount)}
          onPageChange={(e) => onPage(e.page)}
          onError={(e) => onError(e.message)}
        />
      )}
      {job.lib === 'better' && (
        <PdfView
          style={styles.fill}
          source={{ uri: job.uri }}
          onLoad={(e) => onLoad(e.pageCount)}
          onPageChange={(e) => onPage(e.page)}
          onError={(e) => onError(`${e.code}: ${e.message}`)}
        />
      )}
      {job.lib === 'rnpdf' && (
        <Pdf
          style={styles.fill}
          source={{ uri: job.uri, cache: false }}
          trustAllCerts={false}
          onLoadComplete={(n) => onLoad(n)}
          // 1-based.
          onPageChanged={(p) => onPage(p - 1)}
          onError={(e) => onError(String((e as { message?: string })?.message ?? e))}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#fff' },
  fill: { flex: 1 },
  idle: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  idleText: { color: '#555' },
});
