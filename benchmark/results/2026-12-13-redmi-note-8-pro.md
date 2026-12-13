# Benchmark: Redmi Note 8 Pro, Android 11

2026-12-13. Release build, arm64-v8a, 8 cores, 5.5 GB RAM. Medians of 3 runs; 20 flings per run.

`expo-pdf-reader` 0.1.0, `react-native-better-pdf` 1.3.1, `react-native-pdf` 7.0.5, `react-native` 0.88.1, `expo` 58.0.26.

## Local files

| Document | Library | Load | Peak PSS | CPU while flinging | Janky frames | Frame time p90 / p99 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 10 pages, text (0 MB) | expo-pdf-reader | 39 ms | 194 MB | 8 % | 0.0 % | 5 / 5 ms |
| 10 pages, text (0 MB) | expo-pdf-reader, viewer only¹ | 38 ms | 158 MB | 8 % | 0.0 % | 5 / 5 ms |
| 10 pages, text (0 MB) | react-native-better-pdf | 61 ms | 111 MB | 10 % | 0.0 % | 5 / 5 ms |
| 10 pages, text (0 MB) | react-native-pdf | 141 ms | 145 MB | 15 % | 0.0 % | 8 / 11 ms |
| 100 pages, images (41 MB) | expo-pdf-reader | 36 ms | 302 MB | 68 % | 0.0 % | 5 / 8 ms |
| 100 pages, images (41 MB) | expo-pdf-reader, viewer only¹ | 41 ms | 258 MB | 61 % | 0.0 % | 5 / 6 ms |
| 100 pages, images (41 MB) | react-native-better-pdf | 63 ms | 186 MB | 73 % | 0.0 % | 5 / 7 ms |
| 100 pages, images (41 MB) | react-native-pdf | 252 ms | 230 MB | 115 % | 0.0 % | 5 / 7 ms |
| 500 pages, scans (264 MB) | expo-pdf-reader | 57 ms | 294 MB | 80 % | 0.0 % | 6 / 8 ms |
| 500 pages, scans (264 MB) | expo-pdf-reader, viewer only¹ | 62 ms | 291 MB | 72 % | 0.0 % | 5 / 7 ms |
| 500 pages, scans (264 MB) | react-native-better-pdf | 63 ms | 209 MB | 101 % | 0.0 % | 5 / 7 ms |
| 500 pages, scans (264 MB) | react-native-pdf | 898 ms | 680 MB | 124 % | 0.0 % | 5 / 6 ms |
| 1,000 pages, scans (529 MB) | expo-pdf-reader | 96 ms | 305 MB | 81 % | 0.0 % | 6 / 8 ms |
| 1,000 pages, scans (529 MB) | expo-pdf-reader, viewer only¹ | 60 ms | 287 MB | 72 % | 0.0 % | 5 / 7 ms |
| 1,000 pages, scans (529 MB) | react-native-better-pdf | 62 ms | 198 MB | 102 % | 0.0 % | 5 / 7 ms |
| 1,000 pages, scans (529 MB) | react-native-pdf | 1,307 ms | 1,214 MB | 124 % | 0.0 % | 5 / 6 ms |

## From a URL (40 Mbit/s)

| Document | Library | Load | Downloaded at load | Downloaded in the run | Peak PSS |
| --- | --- | ---: | ---: | ---: | ---: |
| 100 pages, images (41 MB) | expo-pdf-reader | 130 ms | 0.6 MB | 11.4 MB | 173 MB |
| 100 pages, images (41 MB) | expo-pdf-reader, viewer only¹ | 126 ms | 0.6 MB | 11.4 MB | 152 MB |
| 100 pages, images (41 MB) | react-native-better-pdf | 8,702 ms | 41.1 MB | 41.1 MB | 186 MB |
| 100 pages, images (41 MB) | react-native-pdf | 9,137 ms | 41.1 MB | 41.1 MB | 228 MB |
| 1,000 pages, scans (529 MB) | expo-pdf-reader | 134 ms | 0.7 MB | 12.2 MB | 190 MB |
| 1,000 pages, scans (529 MB) | expo-pdf-reader, viewer only¹ | 150 ms | 0.7 MB | 11.6 MB | 156 MB |
| 1,000 pages, scans (529 MB) | react-native-better-pdf | 111,141 ms | 528.9 MB | 528.9 MB | 201 MB |
| 1,000 pages, scans (529 MB) | react-native-pdf | 117,643 ms | 528.9 MB | 528.9 MB | 1,221 MB |

¹ `detectLinks`, `detectCodes`, `minimap` and `bookmarkCorner` off: what the two others do not do at all (finding links, phone numbers, dates and QR codes on the page; the minimap; the bookmark ribbon).

