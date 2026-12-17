# expo-pdf-reader and react-native-better-pdf

**English** | [Tiếng Việt](../vi/COMPARISON.md)

Related: [Benchmarks](BENCHMARKS.md), [Architecture](ARCHITECTURE.md), [Integration guide](INTEGRATION.md)

Both are native PDF viewers for React Native with no JavaScript in the render path. They make opposite choices about the engine, and most differences follow from that:

- **react-native-better-pdf** uses the platform's own PDF engine: `PdfRenderer` on Android, PDFKit on iOS. Nothing to ship, a small library, and what the platform gives, which on Android depends on the Android version.
- **expo-pdf-reader** ships its own engine, PDFium (the one in Chrome), on both platforms. A bigger app, and the same features on every Android version from 7 and on iOS 15.1+, plus what the platform engines cannot do: reading a file by ranges while it downloads, decrypting in memory, editing annotations, signing.

The facts about react-native-better-pdf come from its README and its `docs/` (version 1.3.1, read on 2026-12-16). Corrections are welcome: open an issue.

## Features

| | expo-pdf-reader 0.2 | react-native-better-pdf 1.3 |
| --- | --- | --- |
| **Engine** | PDFium on Android and iOS, included in the package | Android `PdfRenderer`, iOS PDFKit |
| **Android features by version** | The same on every version | Search, text selection, passwords and drawing highlights/notes need Android 15+ (or 12-14 with SDK extension 13) |
| **Platforms** | Android 7+ (`arm64-v8a`, `x86_64`), iOS 15.1+ | Android 7+ (`minSdk 24`), iOS 15.1+ |
| **React Native** | Expo module, development build (`expo run`, EAS) | Nitro Views, New Architecture only, React Native 0.83+ |
| **App size** | PDFium: 6.6 MB (`arm64-v8a`) / 6.9 MB (`x86_64`) uncompressed per ABI, plus the module | ~2.1 MB per ABI on Android, 526 KB on iOS (their figures) |
| **Sources** | File, `http(s)` URL read with `Range` requests, in-memory bytes (`{ base64 }`), a bundled asset (`require()`), (Android) `content://`, sealed book of your server | File, `http(s)` (downloaded whole, `GET`), bundled asset, `content://`, base64, several files as one |
| **Opening a large remote PDF** | Read by ranges, no full download: a 529 MB book opens in 134 ms reading under 1 MB, whatever its layout ([Benchmarks](BENCHMARKS.md)) | After the whole file is downloaded (the 529 MB book: ~111 s) |
| **Cache** | Opt-in disk cache of whole remote PDFs, session or persistent, `ETag` / `Last-Modified` revalidation, offline fallback with `isStale`, prefetch with progress (`PdfCache.download`); encrypted disk cache of ranges for protected books; by default plain URLs stream by ranges and keep nothing | Downloaded copies, session or persistent, `ETag` / `Last-Modified` revalidation, offline fallback |
| **Layouts** | Vertical continuous, one page at a time (vertical or horizontal), facing pages (two-up spreads, with or without a lone cover), right to left | Vertical, horizontal, paged, right to left, single page, facing pages (spreads) |
| **Zoom** | Pinch, double tap, one-finger zoom; 512 px tiles, sharp at 6x | Pinch, double tap, `minScale`/`maxScale` |
| **Page colors** | Day, sepia, night (hues kept) | Dark (lightness inverted, hues kept) |
| **Text selection** | Yes, handles, copy (respects the license) | Yes (Android 15+) |
| **Search** | Accent-insensitive ("thue" finds "thuế"), phrases across line breaks, progressive, cancellable, hits on a minimap | Search, next/previous, highlight colors (Android 15+) |
| **Outline** | Yes | Yes |
| **Annotations** | Create and edit highlights, notes, ink, bookmarks; undo/redo; kept in SQLite; sync with your server or export | Shown (Android: highlights, notes, free text from 15+; never ink, shapes, underline); editing not implemented |
| **Forms** | Fill, read and export AcroForm fields (checkbox, radio, text, choice), every version; no JavaScript, no XFA | Fill, read, export (Android 15+ or SDK ext 13); no JavaScript, no XFA |
| **Password-protected PDFs** | Open, print, annotate and sign (RC4, AES-128, AES-256), the reader prompts for the password | Yes (Android 15+) |
| **Digital signatures** | Sign (PAdES, visible stamp, Android KeyChain / iOS Keychain / .p12), verify | Signature fields reported, not signable |
| **Links** | Document links; URLs, emails, phone numbers, dates and QR/barcodes found on the page; link safety check | `onLinkPress` for URL links, internal links followed |
| **Protected books (DRM)** | Device-bound licenses, signed requests, AES-256-GCM sealed chunks, TLS pinning, no screenshots, forensic watermark, offline until expiry | Not a feature |
| **Reading tools** | Minimap with chapters and notes, where you left off, reading mode (reflowed text), auto scroll at your pace | - |
| **Ready-made screen** | `expo-pdf-reader/ui`: contents, search, annotations, signatures, settings | Viewer and page overlays; the screen is yours |
| **Printing** | Yes: the reader's More menu and `view.print()` (honoring the license's `canPrint`), plus `printPdf(source)` and `printImage(source)` for a file path or in-memory bytes (`{ base64 }` / `{ data }`), a PDF or a QR/barcode the app builds, nothing on disk | Yes: `view.print()` prints the loaded document (protected and `content://` included); no standalone or image printing (uses `expo-print` / `react-native-print` for files) |
| **Screen readers** | VoiceOver and TalkBack read each page's text, announced as "Page X of Y", on every version | VoiceOver, TalkBack (Android 15+ for page text) |
| **Sandboxing untrusted PDFs** | In-process (PDFium, as in Chrome but without its sandbox) | In-process |

## Which one to choose

**react-native-better-pdf** when the app shows ordinary documents (invoices, forms, manuals) that the user has on the phone or downloads whole, mostly on recent Android versions: the app stays small, and the platform's engine gets the platform's updates.

**expo-pdf-reader** when the documents are large (scanned books of hundreds of MB), come from your server, must be protected, or are read rather than glanced at: it reads them by ranges instead of downloading them whole, behaves the same on every Android version, lets the reader highlight, write and sign, and keeps the book encrypted at rest. It also prints a PDF or a QR/barcode the app builds in memory, for receipts and in-app bills, with nothing written to disk.

## Not done yet in expo-pdf-reader

Opening several files as one live document without first combining them (`mergePdfs` merges them into one file you then open). See [Architecture: Known limitations](ARCHITECTURE.md#15-known-limitations).
