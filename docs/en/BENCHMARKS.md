# Benchmarks

**English** | [Tiếng Việt](../vi/BENCHMARKS.md)

Related: [Comparison](COMPARISON.md), [Performance](PERFORMANCE.md), [Architecture](ARCHITECTURE.md)

One app links all three libraries and opens the same PDFs the same way; the computer measures the app from outside, identically for each. The method, the documents and the caveats are in [benchmark/README.md](../../benchmark/README.md); the raw medians this page summarizes are in [benchmark/results/](../../benchmark/results/). Rerun it on your own phones — the numbers below are one device.

**Redmi Note 8 Pro, Android 11** (arm64-v8a, 8 cores, 5.5 GB RAM). Medians of 3 runs, 20 flings per run, 2026-12-13.
`expo-pdf-reader` 0.1.0, `react-native-better-pdf` 1.3.1, `react-native-pdf` 7.0.5, `react-native` 0.88.1, `expo` 58.0.26.

"Viewer only" is expo-pdf-reader with `detectLinks`, `detectCodes`, `minimap` and `bookmarkCorner` off — work the other two libraries do not do at all.

## Opening and reading a local file

| Document | Library | Load | Peak memory | CPU while flinging | Janky | Frame p90 / p99 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 10 pages, text (33 KB) | expo-pdf-reader | 39 ms | 194 MB | 8 % | 0.0 % | 5 / 5 ms |
| | viewer only | 38 ms | 158 MB | 8 % | 0.0 % | 5 / 5 ms |
| | react-native-better-pdf | 61 ms | 111 MB | 10 % | 0.0 % | 5 / 5 ms |
| | react-native-pdf | 141 ms | 145 MB | 15 % | 0.0 % | 8 / 11 ms |
| 100 pages, images (41 MB) | expo-pdf-reader | 36 ms | 302 MB | 68 % | 0.0 % | 5 / 8 ms |
| | viewer only | 41 ms | 258 MB | 61 % | 0.0 % | 5 / 6 ms |
| | react-native-better-pdf | 63 ms | 186 MB | 73 % | 0.0 % | 5 / 7 ms |
| | react-native-pdf | 252 ms | 230 MB | 115 % | 0.0 % | 5 / 7 ms |
| 500 pages, scans (264 MB) | expo-pdf-reader | 57 ms | 294 MB | 80 % | 0.0 % | 6 / 8 ms |
| | viewer only | 62 ms | 291 MB | 72 % | 0.0 % | 5 / 7 ms |
| | react-native-better-pdf | 63 ms | 209 MB | 101 % | 0.0 % | 5 / 7 ms |
| | react-native-pdf | 898 ms | 680 MB | 124 % | 0.0 % | 5 / 6 ms |
| 1,000 pages, scans (529 MB) | expo-pdf-reader | 96 ms | 305 MB | 81 % | 0.0 % | 6 / 8 ms |
| | viewer only | 60 ms | 287 MB | 72 % | 0.0 % | 5 / 7 ms |
| | react-native-better-pdf | 62 ms | 198 MB | 102 % | 0.0 % | 5 / 7 ms |
| | react-native-pdf | 1,307 ms | 1,214 MB | 124 % | 0.0 % | 5 / 6 ms |

All three fling smoothly on this device — effectively no janky frames, frame times at the 5 ms floor. The differences are in load and memory:

- **Load.** expo-pdf-reader and react-native-better-pdf open any size in tens of milliseconds; neither lays out every page up front. react-native-pdf grows with the file — about 0.9 s for 500 pages and 1.3 s for 1,000.
- **Memory.** react-native-better-pdf is the lightest (the platform's `PdfRenderer`, ~110–210 MB). expo-pdf-reader holds more (~300 MB) for its decoded tiles, but stays flat as the document grows — 305 MB for the 529 MB book. react-native-pdf climbs with the document: 680 MB at 500 pages, 1.2 GB at 1,000, enough to be killed on a smaller phone.

## Opening from a URL (throttled to 40 Mbit/s)

| Document | Library | Load | Read to open | Read in the run | Peak memory |
| --- | --- | ---: | ---: | ---: | ---: |
| 100 pages, images (41 MB) | expo-pdf-reader | 130 ms | 0.6 MB | 11.4 MB | 173 MB |
| | viewer only | 126 ms | 0.6 MB | 11.4 MB | 152 MB |
| | react-native-better-pdf | 8,702 ms | 41.1 MB | 41.1 MB | 186 MB |
| | react-native-pdf | 9,137 ms | 41.1 MB | 41.1 MB | 228 MB |
| 1,000 pages, scans (529 MB) | expo-pdf-reader | 134 ms | 0.7 MB | 12.2 MB | 190 MB |
| | viewer only | 150 ms | 0.7 MB | 11.6 MB | 156 MB |
| | react-native-better-pdf | 111,141 ms | 528.9 MB | 528.9 MB | 201 MB |
| | react-native-pdf | 117,643 ms | 528.9 MB | 528.9 MB | 1,221 MB |

This is what expo-pdf-reader is built for. It reads the file by HTTP `Range` requests: to open, it fetches the cross-reference table and the first page — **under 1 MB whatever the file's size** — and shows the first page in about 130 ms. The other two download the whole file before they show anything: 41 MB takes about 9 seconds, and the 529 MB book takes **nearly two minutes** (and react-native-pdf holds the whole 529 MB in memory, 1.2 GB peak). Flinging through 20 pages then pulls only the ranges those pages need (about 11–12 MB), so the full document is never downloaded.

Earlier builds read every page's size at open, which in a file whose page objects sit between large images meant fetching about half of it; reading only the first page's size (the rest as pages come near) is what brings "read to open" down to the 0.6–0.7 MB above.

## Reading the numbers

- **The load events are not identical.** Each library reports load at a slightly different point (see [Caveats](../../benchmark/README.md#caveats)); the URL rows, where one reads ranges and the others download the whole file, are the clearest comparison.
- **One device.** An emulator compares the libraries but does not give a phone's times; these are one real phone. Run the benchmark on the phones you support.
- **One build links all three**, so app size per library is separate — see [Comparison](COMPARISON.md).
