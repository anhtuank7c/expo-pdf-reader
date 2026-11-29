// Unencrypted PDFs over HTTP ranges, for the PDFium benchmark of the example
// app (spike). Never enable this in production: anyone who can reach the
// server can download the books.
import fs from 'node:fs';
import path from 'node:path';

/** The example app posts its benchmark results here (bench-results.jsonl). */
export function mountBenchLog(app) {
  app.post('/bench', (req, res) => {
    const line = JSON.stringify({ at: new Date().toISOString(), ...req.body });
    fs.appendFileSync(path.join(import.meta.dirname, '..', 'bench-results.jsonl'), line + '\n');
    res.sendStatus(204);
  });
}

export function mountPlainBooks(app, dir) {
  app.get('/books', (_req, res) => {
    const books = fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.pdf'))
      .map((f) => ({ id: encodeURIComponent(f), name: f, bytes: fs.statSync(path.join(dir, f)).size }));
    res.json(books);
  });

  app.get('/books/:id', (req, res, next) => {
    const file = path.join(dir, path.basename(decodeURIComponent(req.params.id)));
    if (!fs.existsSync(file)) return res.sendStatus(404);
    res.sendFile(file, { acceptRanges: true, cacheControl: false }, (err) => err && next(err));
  });
}
