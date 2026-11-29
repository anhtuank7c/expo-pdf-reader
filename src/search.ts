import type { PdfReaderViewRef, SearchHit } from './PdfReaderView';

export type SearchProgress = {
  query: string;
  hits: SearchHit[];
  /** Pages searched so far, of `pageCount`. */
  searched: number;
  pageCount: number;
  done: boolean;
};

/**
 * Searches the whole document a few pages at a time, so the reader stays
 * smooth and the first hits show at once. Stops early when `signal` aborts
 * (a new query). At most `limit` hits (2000).
 *
 *   const ctl = new AbortController();
 *   const hits = await searchDocument(ref.current, 'thuế', pageCount, { signal: ctl.signal, onProgress: setProgress });
 */
export async function searchDocument(
  reader: PdfReaderViewRef,
  query: string,
  pageCount: number,
  options: { signal?: AbortSignal; onProgress?: (p: SearchProgress) => void; batch?: number; limit?: number } = {},
): Promise<SearchHit[]> {
  const { signal, onProgress, batch = 8, limit = 2000 } = options;
  const hits: SearchHit[] = [];
  const q = query.trim();
  if (!q) return hits;
  for (let from = 0; from < pageCount; from += batch) {
    if (signal?.aborted) return hits;
    const to = Math.min(from + batch, pageCount) - 1;
    const found = await reader.searchPages(from, to, q);
    if (signal?.aborted) return hits;
    hits.push(...found.slice(0, limit - hits.length));
    const done = to >= pageCount - 1 || hits.length >= limit;
    onProgress?.({ query: q, hits: hits.slice(), searched: to + 1, pageCount, done });
    if (done) break;
  }
  return hits;
}
