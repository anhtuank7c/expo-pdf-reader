import type { OutlineItem } from '../index';

/**
 * The outline, indexed once by page: the entry a page is in is then a binary
 * search, not a pass over the whole outline for each page turned, each
 * bookmark and each note shown.
 */
export type OutlineIndex = {
  /** Pages of the entries that have one, ascending. */
  pages: number[];
  /** For each of those, the last entry in document order at or before that page. */
  last: number[];
};

export function indexOutline(outline: OutlineItem[]): OutlineIndex {
  const at: [number, number][] = [];
  outline.forEach((o, i) => {
    if (o.page != null) at.push([o.page, i]);
  });
  at.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const pages: number[] = [];
  const last: number[] = [];
  let most = -1;
  for (const [p, i] of at) {
    most = Math.max(most, i);
    pages.push(p);
    last.push(most);
  }
  return { pages, last };
}

/** The entry `page` is in: the last in document order whose page is at or before it; -1 before the first. */
export function entryAt(index: OutlineIndex, page: number): number {
  let lo = 0;
  let hi = index.pages.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (index.pages[mid] <= page) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found < 0 ? -1 : index.last[found];
}

/**
 * Outlines read before, by document key: a document opened again shows its
 * contents at once, without asking PDFium (which, for a book read over the
 * network, may have to fetch the pages the entries point to).
 */
const known = new Map<string, OutlineItem[]>();
const pending = new Map<string, Promise<OutlineItem[]>>();

export function loadOutline(key: string, read: () => Promise<OutlineItem[]>): Promise<OutlineItem[]> {
  const had = known.get(key);
  if (had) return Promise.resolve(had);
  const going = pending.get(key);
  if (going) return going;
  const p = read()
    .catch(() => [] as OutlineItem[])
    .then((o) => {
      pending.delete(key);
      known.delete(key);
      known.set(key, o);
      // A few documents: the last ones opened.
      while (known.size > 8) known.delete(known.keys().next().value as string);
      return o;
    });
  pending.set(key, p);
  return p;
}

export const knownOutline = (key: string) => known.get(key);
