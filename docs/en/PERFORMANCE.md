# Performance

**English** | [Tiếng Việt](../vi/PERFORMANCE.md)

Related: [Architecture](ARCHITECTURE.md), diagram [2 - From a scroll to pixels](../diagrams/svg/en/2-rendering.svg)

The target is a scanned book of several hundred MB on a mid-range Android phone: it opens at once, flings without blank pages, and zooms sharp. This document lists what was done for it, the measurements, how to measure, and what is not done yet.

## Contents

1. [Where the cost is](#1-where-the-cost-is)
2. [Optimizations](#2-optimizations)
3. [Results](#3-results)
4. [Memory](#4-memory)
5. [Not implemented](#5-not-implemented)
6. [Measurement](#6-measurement)

## 1. Where the cost is

| Cost | Size | Where it is paid |
| --- | --- | --- |
| Rendering a scanned page | 100-550 ms on a Redmi Note 8 Pro | The render thread |
| Uploading a page bitmap to the GPU | About 6 MB per page at screen width | The render thread (Android 8+), otherwise the UI thread's first frame of the page |
| Fetching bytes | 256 KB chunks; opening a 455 MB book reads about 2 MB | The source, called from PDFium on the render thread |
| Decrypting a sealed chunk | AES-GCM on 256 KB | The render thread, once per chunk (16 kept in memory) |
| Drawing a frame | Bitmaps already made, scaled and clipped | The UI thread |

The UI thread never renders, reads or decrypts: a frame only draws what is ready. What makes a reader feel slow is a blank page after a fling, or a jank when a page first shows; both are about what is rendered first and where the bitmap is uploaded.

## 2. Optimizations

| Optimization | Status | Effect |
| --- | --- | --- |
| One native view for every page | Implemented | No view per page, no React Native layout while scrolling |
| One render thread, priority queue | Implemented | The page at the centre renders first, then its neighbours (3 after, 2 before) |
| Dropping stale work | Implemented | A task is dropped when it reaches the front of the queue if it is no longer wanted: a fast fling does not queue dozens of pages |
| Prefetch only into free cache room | Implemented | A prefetch never evicts a page on screen (that made pages blink) |
| Hardware bitmaps made on the render thread | Implemented (Android 8+) | The GPU upload leaves the UI thread; it was the cause of the slow frames measured on the Redmi |
| 512 px tiles at rest, in 25 % zoom steps | Implemented | Sharp at 6x, without a page-size bitmap; a small pinch keeps the tiles |
| Thumbnails on disk | Implemented | A page seen once shows at once when flung back to (270 px JPEG, encrypted for protected books) |
| Codes looked for only at rest, one page at a time | Implemented | A barcode scan renders a 14 MB bitmap: never during a fling or while writing |
| Ink in a separate layer | Implemented | A stroke does not redraw the pages; paths split every 32 points so long strokes stay fast |
| Search in batches of 8 pages | Implemented | Results come as they are found, the UI stays smooth, and the search can be aborted |
| Reading mode in a window of pages | Implemented | `ReflowReader` keeps 72 pages at most around the one read; scans as images load within a screen |
| Retries with backoff, never caching a failed read | Implemented | A network error does not leave a blank page cached |
| Page sizes read as pages come near (URL and protected sources) | Implemented | Opening reads the first page's size only; the others are read a few pages ahead and the layout follows with the same point in the middle of the screen. A 529 MB file whose page objects lie between its images opened after 252 MB read before, now after about 10 MB |

## 3. Results

Redmi Note 8 Pro (Android 11), release build, a scanned book of 455 MB (1,041 pages) over the secure API:

| | Cold (empty cache) | From the encrypted cache |
| --- | --- | --- |
| License + Keystore unwrap | 1 + 29 ms | 6 + 22 ms |
| Open | 190 ms, 2.2 MB downloaded | 33 ms, nothing downloaded |
| Sizes of all pages | 516 ms | 34 ms |
| A page at screen width | 143-566 ms | 82-411 ms |
| A 512 px tile at 4x zoom | 113 ms | 110 ms |
| Chunks | 119 from the network | 77 from disk, 0 from the network |

Turning 60 pages of the same book (`&tour=1`): 1,277 frames, 2 janky (0.16 %), 99th percentile 9 ms, no missed vsync, no slow bitmap upload.

Other measurements:

| | |
| --- | --- |
| Importing a book key into the Keystore | 30-37 ms per book |
| Assistant, a scanned page | Summary in 14 s (about $0.05); a follow-up question in 7.5 s (about $0.02), the page read back from the prompt cache |
| Digital signatures | A tax notice signed 9 times: all checked, the same results as OpenSSL |

## 4. Memory

| | Android | iOS |
| --- | --- | --- |
| Page cache | heap / 8 (24-96 MB), grows to 1.25 x what is wanted, up to heap / 3 | Between memory / 48 and memory / 16 (clamped to 48-128 and 128-384 MB) |
| Thumbnails in memory | 16 MB, RGB_565 | |
| URL chunks | 64 x 256 KB = 16 MB | 64 chunks |
| Decrypted sealed chunks | 16 x 256 KB | |

Measured during the 60-page tour: 60 MB native heap, 103 MB graphics memory. Barcode scanning is tested to fit a small heap (`ScanMemoryTest`).

## 5. Not implemented

| Idea | Why not yet |
| --- | --- |
| Cancelling a render that has started (`fpdf_progressive`) | A page renders in about 0.6 s at most; dropping queued work covers most flings |
| A disk cache and prefetch for URL sources | The protected book path has both; plain URLs come next |
| Jumping far into a file read by ranges, without walking the page tree | PDFium finds page N by loading every page object before it: in a file where those lie between large images, a jump to the middle costs one request per page passed. Fetching them in parallel needs the file's cross-reference table, which PDFium does not expose |
| Several PDFium instances (one per view) | PDFium is not thread-safe: one lock for the process is the safe choice. Two readers on screen render one after the other |
| Shrinking the page cache while a document is open | It grows to what the screen needs; it is freed on close |
| Saving the list of sealed chunks present during reading | It is saved on close; after a crash, chunks on disk are fetched again |

## 6. Measurement

| What | How |
| --- | --- |
| Open and render times, plain PDF | `PLAIN_BOOKS_DIR=/path/to/pdfs npm run server`, then `pdfreader://bench?book=<name>&runs=3` |
| The same over the secure API | `pdfreader://secure?book=<id>&runs=3` (`&clear=1` to empty the cache first) |
| Frames while turning pages | `pdfreader://read?book=<id>&tour=1`, then `adb shell dumpsys gfxinfo <package> framestats` |
| Results on the computer | Start the server with `BENCH_LOG=1`: results go to `server/bench-results.jsonl` (logcat is filtered on some phones) |
| iOS | Instruments: Animation Hitches, Allocations |

Rules:

- Measure release builds on the lowest phone you support. Debug builds and the React Native FPS counter are not representative.
- The first run is cold (empty cache), the next ones read from the cache: report both.
- Measure memory with `dumpsys meminfo` (native heap, graphics), not the JS heap: the pages are not in JavaScript.
