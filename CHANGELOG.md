# Changelog

All notable changes to this package are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Until 1.0.0, a minor version (0.x.0) may contain breaking changes; they are listed under **Breaking**.

## [Unreleased]

### Added

<<<<<<< HEAD
- Lower iOS floor: the minimum deployment target drops from iOS 17 to **iOS 15.1**, so the module runs on more devices. PDFium is C++ (libc++ / POSIX, present since iOS 11), so `scripts/fetch-pdfium.mjs` now lowers the prebuilt framework's build-version floor with `vtool` while assembling the xcframework; the podspec and the example's deployment target follow. No API or behaviour change.
=======
- Merge PDFs into one file: a new `mergePdfs(inputs, output)` combines several PDFs into one new file, in the order given, with PDFium on both platforms, and resolves with the output path and total `pageCount`. Each input is a file path or `{ path, password?, pages? }` — `password` opens a protected source, and `pages` (0-based indices, in order) takes a subset instead of the whole file. The output is a plain, unencrypted PDF (the sources' bookmarks, form fields and annotations are not carried over); open it like any other document or `signPdf` it. Local files only. Rejects (leaving no output) when a source is unreadable, needs a password, or a page index is out of range.
>>>>>>> a691a39 (feat: mergePdfs — combine several PDFs into one file)

- Offline cache for remote PDFs: an `{ uri }` source now takes `cache: 'session' | 'persistent'` to keep the whole file on disk for offline reading, with `maxAgeMs` to revalidate against the server (`ETag` / `Last-Modified`) and `cacheKey` for a signed URL whose query string changes. Opt-in: without `cache` a remote PDF still streams by HTTP ranges and keeps nothing. When the server cannot be reached and a copy exists, it is served and `onLoad` reports `isStale: true`. A new `PdfCache` API prefetches a document for offline reading with progress and cancellation (`PdfCache.download(source, { onProgress, signal })`), and manages the stored copies (`PdfCache.evict(source)`, `PdfCache.clear()`). `'session'` copies are cleared the next launch; `'persistent'` copies are kept across launches, under a folder excluded from device backups.

- Request headers for remote sources: an `{ uri }` source now takes `headers` (an `Authorization` token, a cookie, an API key), sent with every request for the document and with cache downloads and revalidations. Their values are never logged.

- Screen-reader access to page text: TalkBack and VoiceOver now read a document. Each on-screen page is an accessibility element announced as "Page X of Y", followed by the page's text, in document order; TalkBack's scroll gestures move page by page, and VoiceOver announces the page on change. A `pageAccessibilityLabel` prop sets the label (`{page}` and `{pageCount}` are filled in; the `Reader` screen localises it through its strings). Works on every Android version, not only Android 15+.

- Annotate and sign password-protected PDFs: handwriting (`writeInkToPdf`), digital signatures (`signPdf`) and timestamp renewal (`extendSignature`) now work on encrypted PDFs, including ones that need a password to open and ones using AES-256 (V5/R6), not only the RC4 / AES-128 files that open without one. Pass the open password as `documentPassword` (a new `SignOptions` field, and a trailing `{ documentPassword }` option on `writeInkToPdf` / `extendSignature`); the ready-made `Reader` passes the password it opened with automatically. The file key is derived from the user's or owner's password, the appended incremental update is encrypted like the rest of the file, and the owner's permission bits are respected (a file that forbids changes is still refused). The password is treated as ASCII.

- Facing pages (spreads): a new `mode="facing"` lays two pages side by side per swipe, for tablets and landscape, on both platforms. A `facingCover` prop (default true) keeps the first page alone like a book cover, so the rest pair as (1,2), (3,4)…; set it false to pair from the first page. Right-to-left is honored (the lower page sits on the right, slots run right to left). The ready-made `Reader` adds a "Facing pages" choice to its layout settings.

- Form filling: AcroForm fields can now be read, set and exported, with PDFium on every Android and iOS version. A new `enableFormFilling` prop lets a tap fill a field in the reader — a checkbox or radio toggles in place, a text field opens an input, a combo box or list a picker — and each reader edit is reported with `onFormChange`. `getFormFields()` lists every field (`name`, `type`, `value`, `isChecked`, `options`, `isRequired`, `isReadOnly`, `widgets`); `setFormFieldValues(values)` fills fields by name, all-or-nothing, rejecting `invalid-argument` (unknown field or wrong value) or `not-permitted` (read-only) without changing anything and without firing `onFormChange`; `exportDocument({ filePath? })` writes a filled copy to a new file, never changing the source and keeping password protection (local files only — a streamed or sealed document rejects with `not-supported`). `getDocumentInfo()` reports `canFillForms` and `canExport`. The ready-made `Reader` enables filling with its `forms` feature (on by default). Not supported: XFA forms, form JavaScript and field calculations.

### Fixed

- Android accessibility: the TalkBack scroll actions added in the previous entry referenced `AccessibilityNodeInfoCompat.ACTION_SCROLL_FORWARD.id`, which does not compile (the constant is an `Int`); page-by-page scrolling by a screen reader now works.

## [0.3.0] - 2026-12-16

### Added

- Password-protected PDFs: a source now takes an optional `password` (`{ uri, password }`, `{ base64, password }`, `{ asset, password }`) to open an encrypted PDF for reading and printing. When a protected PDF opens without a password or with the wrong one, `onError` fires with `code: 'password'`; the ready-made `Reader` screen catches that and shows a built-in password prompt, reopening the document once a password is entered. (Annotating or signing an encrypted file is still not supported.)

- `content://` sources (Android): a `{ uri: 'content://...' }` source now opens a document from the Storage Access Framework, "Open with..." or a share, read by ranges through its file descriptor (a new `ContentRangeSource`), no copy to the app's storage first. The provider must give a seekable descriptor, as a file-backed document provider does.

- Bundled asset source: `PdfReaderView` (and `PdfCover`, `documentCover` and the `Reader` screen) now open a `{ asset }` source, passed straight from `require('./doc.pdf')`, for a manual, template or sample shipped in the app, with no download. It is resolved to a file with `expo-asset` before it opens (add `pdf` to `resolver.assetExts` in `metro.config.js`). `expo-asset` joins the peer dependencies.

- In-memory PDF source: `PdfReaderView` (and `PdfCover`, and the `Reader` screen) now open a `{ base64 }` source, a whole PDF held in memory, passed as base64, alongside `{ uri }` and `{ bookId }`. For documents the app builds at runtime (an in-app bill or receipt, a report) with nothing written to disk. Not a sealed book: always printable and copyable, and the same bytes reopen to the same annotation key. Rendered through a new in-memory `RangeSource`, so pages still load lazily.

- `printPdf` prints an in-memory PDF: besides a file path, `source` now accepts `{ base64 }` (bytes as base64) or `{ data }` (a `Uint8Array`), so a document the app builds at runtime, an in-app bill or receipt, goes straight to the system print dialog with nothing written to disk. Passing a path string still works unchanged.

- `printImage(source, options)`: print a PNG or JPEG, a QR code, barcode or label the app renders in memory, through the system print dialog, scaled to fit the page. `source` is a file path, `{ base64 }` or `{ data }`, the same shapes as `printPdf`. iOS prints the image through `UIPrintInteractionController`; Android through `androidx.print`'s `PrintHelper.printBitmap`.

- `secureSubscription()`: the signed-in account's paid features (`drm`, `signing`) as a signed, device-bound token the app checks offline. A subscriber keeps their features until the lease expires (re-fetched online); a free or offline account resolves to `{ tier: 'free', features: { drm: false, signing: false } }`. The token now also carries `graceUntil`: an offline cushion past the lease (default 14 days, never past the subscription's own end) so a subscriber on a flaky network or a trip keeps their features until `graceUntil` rather than losing them the moment the lease expires, while a reachable server's answer still takes effect at once. See [Monetization](docs/en/MONETIZATION.md).
- Trusted signing: `signPdf(input, output, { trusted: true })` signs with a key the device holds in secure hardware (Android Keystore / iOS Secure Enclave), certified on demand by the subscription server's CA and timestamped (RFC-3161) so the PAdES signature stays verifiable after that short-lived certificate expires (PAdES-T). The certificate chains and their revocation data (the CA's CRL) are embedded in the PDF as a Document Security Store, so the signature also verifies offline long after the certificate expires (PAdES-LT), and a document timestamp is appended in a second revision so the whole document is anchored in time and can be archived (PAdES-LTA). Needs `secureLogin` and the `signing` feature. The private key never leaves secure storage; a verifier pins the CA chain (`GET /v1/signing/ca`). Against an open server without the overlay, the signature falls back to CAdES-BES (no timestamp, no DSS). Joins the existing `{ alias }` and `{ pkcs12, password }` certificate sources.
- `extendSignature(input, output)`: archive-timestamp renewal (PAdES-LTA). Appends a fresh validation revision (the current CRL) and a new document timestamp over an already-signed PDF, so it stays verifiable long after the previous timestamp's certificate ages out. Run it on a schedule to keep a chain of overlapping timestamps. Needs `secureLogin` and the `signing` feature (uses the subscription server's TSA).
- `Reader` (the `expo-pdf-reader/ui` screen): a `trustedSigning` prop. When set, the reader checks the live subscription and, if the account has the `signing` feature, the Fill & Sign certificate button signs with the trusted path above; otherwise it falls back to a phone certificate or `p12` as before.

### Fixed

- `Reader`: **Print** from the More menu no longer flashes the system print dialog shut on iOS (leaving the screen unresponsive). The dialog was opening while the menu sheet's window was still closing; it now opens once that window is fully gone (the sheet's `onDismiss`), so the print sheet stays up. `BottomSheet` gained an `onClosed` callback for presenting a system dialog after the sheet's window has closed.

## [0.2.0] - 2026-12-14

### Added

- Printing through the system print dialog (iOS `UIPrintInteractionController`, Android `PrintManager`). `printPdf(path, options?)` prints a local file; `print(options?)` on the `PdfReaderView` ref prints the open document, a file or URL directly, a protected book only when its license grants it (`canPrint`). The built-in `Reader` UI shows a **Print** item in the More menu (the `print` feature, hidden for protected books that disallow it). `getDocumentInfo()` now reports `canPrint`.

## [0.1.0] - 2026-12-13

First public release.

### Added

- `PdfReaderView`: PDF pages rendered by PDFium (prebuilt, included in the package for Android `arm64-v8a`/`x86_64` and iOS 17+), tiled at any zoom, continuous or paged, from a file, a URL read with range requests, or a sealed book of the sample server, with an encrypted page cache.
- `expo-pdf-reader/ui`: `Reader`, a whole reading screen (contents, search, annotations, signatures, settings, the assistant), with its parts to change.
- Search, text selection, highlights, notes, ink, outline, bookmarks, thumbnails, links checked before opening, reading progress, undo and redo, annotation backup.
- PDF signing (PAdES) with a visible stamp, and signature verification.
- Links, numbers, dates and QR codes are looked for on a page once the pages have been still for 0.6 s, not at each short stop between flings: flinging through a document no longer renders and scans every page it passes.
- A URL or a protected book opens after reading the first page's size only: the other pages' sizes are read as they come near, and the layout follows without moving what is on screen. A file whose page objects lie between large images no longer needs about half of it read to open.
- Android: PDFium is loaded as `libpdfepr.so`, so the app also builds with libraries that ship their own `libpdfium.so` (react-native-pdf, for one), each on its own PDFium.
- Protected books: device keys, device-bound licenses, signed requests, sealed AES-256-GCM chunks, TLS pinning, offline reading until a license expires.
