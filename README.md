# expo-pdf-reader

[Tiếng Việt](README.vi.md)

[![npm](https://img.shields.io/npm/v/expo-pdf-reader)](https://www.npmjs.com/package/expo-pdf-reader) [![CI](https://github.com/anhtuank7c/expo-pdf-reader/actions/workflows/ci.yml/badge.svg)](https://github.com/anhtuank7c/expo-pdf-reader/actions/workflows/ci.yml) [![docs](https://img.shields.io/badge/docs-website-b5451f)](https://anhtuank7c.github.io/expo-pdf-reader/) [![license](https://img.shields.io/npm/l/expo-pdf-reader)](LICENSE)

A PDF reader for Expo built for very large books (scans of several hundred MB): PDFium in native code on Android and iOS, tiled rendering, ranged streaming from your server with an encrypted cache, and reading tools, highlights, notes, handwriting, search, signing, that work the same on every Android version.

**[Documentation and live demo](https://anhtuank7c.github.io/expo-pdf-reader/)**

![expo-pdf-reader architecture overview](docs/diagrams/svg/en/0-overview.svg)

- **Reads a URL by ranges.** No full download first: a 529 MB scanned book opens in 134 ms after reading under 1 MB, where react-native-pdf and react-native-better-pdf download the whole file (nearly two minutes). See the [benchmarks](docs/en/BENCHMARKS.md).
- **The same on every phone.** PDFium (Chrome's engine) is in the package, prebuilt, so search, selection and annotations do not depend on the Android version.
- **For reading, not only viewing.** Highlights, notes, handwriting, bookmarks with undo and sync; accent-insensitive search; a minimap; a reflowed reading mode; auto scroll at the reader's pace.
- **Signing.** PAdES signatures with a visible stamp, and verification of the signatures already in the file.
- **Protected books.** Device-bound licenses, signed requests, AES-256-GCM sealed chunks, TLS pinning, no screenshots, a forensic watermark, with a sample server.
- **A ready screen or your own.** `expo-pdf-reader/ui` is a whole reader; `PdfReaderView` is only the pages.

## Install

```bash
npx expo install expo-pdf-reader
```

A [development build](https://docs.expo.dev/develop/development-builds/introduction/) is needed (not Expo Go). Android `arm64-v8a` / `x86_64`, iOS 15.1+. PDFium is included, prebuilt and pinned by SHA-256: nothing else to download. Details: [Integration guide](docs/en/INTEGRATION.md).

```tsx
import { PdfReaderView } from 'expo-pdf-reader';

<PdfReaderView style={{ flex: 1 }} source={{ uri: 'https://example.com/book.pdf' }} onLoad={(e) => console.log(e.pageCount)} />
```

Or the whole reading screen (needs `react-native-reanimated`, `react-native-gesture-handler`, `expo-screen-orientation`, `expo-status-bar`):

```tsx
import { Reader } from 'expo-pdf-reader/ui';

<Reader title="Contract" source={{ uri }} onClose={() => router.back()} />
```

## Compared with react-native-better-pdf

| | expo-pdf-reader | react-native-better-pdf |
| --- | --- | --- |
| Engine | PDFium, in the package, Android and iOS | The platform's: `PdfRenderer` (Android), PDFKit (iOS) |
| Search, selection, annotations on Android | Every version | Android 15+ (or 12-14 with SDK extension 13) |
| Large PDF from a URL | Ranged reads, no full download (how much is read depends on the file's layout); optional offline cache | Downloaded whole first |
| Annotations | Create, edit, undo, sync | Shown, not editable |
| Digital signatures | Sign (PAdES) and verify | Not signable |
| Protected books (DRM) | Yes | - |
| Screen readers | VoiceOver and TalkBack, every version | VoiceOver, TalkBack (Android 15+) |
| Forms | Fill, read, export (every version) | Yes (Android 15+) |
| Password-protected PDFs | Open, print, annotate and sign (RC4, AES-128, AES-256) | Yes (Android 15+) |
| Printing | PDF and images, from a file or in-memory bytes | Loaded document only |
| App size per Android ABI | Larger (PDFium ~6.6 MB uncompressed) | ~2.1 MB |

Every row, with sources: [docs/en/COMPARISON.md](docs/en/COMPARISON.md).

<!-- benchmark-summary -->

## Documentation

| Document | Contents |
| --- | --- |
| [Integration guide](docs/en/INTEGRATION.md) | Requirements, installation, the ready screen or the page view alone, APIs, testing, troubleshooting |
| [Custom UI](docs/en/CUSTOM-UI.md) | Features, words and languages, colors, icons, your own buttons, your own screen |
| [Architecture](docs/en/ARCHITECTURE.md) | Layers, the render thread, sources, overlays, text, annotations, signing, links, Android and iOS |
| [Protected books](docs/en/PROTECTED-BOOKS.md) | Device keys, signed requests, licenses, sealed chunks, offline reading, leaks, the sample server |
| [Performance](docs/en/PERFORMANCE.md) | Optimizations, measurements, memory, how to measure |
| [Benchmarks](docs/en/BENCHMARKS.md) | Against react-native-better-pdf and react-native-pdf: same app, device and PDFs |
| [Comparison](docs/en/COMPARISON.md) | Features of expo-pdf-reader and react-native-better-pdf, row by row |

Diagrams and how to edit them: [docs/README.md](docs/README.md).

## Reading tools

All in `PdfReaderView` (Android), kept on the phone in SQLite and backed up to the user's profile.

| | |
| --- | --- |
| Zoom | Pinch; double tap to zoom in where you tap (the point stays under your finger), double tap again for the whole page; or double tap, hold and drag up or down to zoom with one finger |
| Layout | `mode="vertical"`: one continuous scroll through the pages, or with `snapToPage` one page at a time, each page fit to the screen, a swipe up or down turning the page; `mode="horizontal"`: page by page, a swipe left or right; `mode="facing"`: two pages side by side per swipe (spreads), for tablets and landscape, with `facingCover` (default true) keeping the first page alone like a book cover. In the paged layouts a release between two pages settles on the nearer one, zoomed pages pan freely, and auto scrolling turns the page when its time is up |
| Page color | `pageTheme`: `day` as printed, `sepia` warm paper with softer contrast, `night` light text on a dark gray page (colors keep their hue; white becomes dark gray, not black). The example adds Auto: the phone's dark theme, or night from 7 pm to 6 am (`systemNightMode()`) |
| Full screen | Bars float over the pages: `contentInset={{ top, bottom }}` keeps room for them at the ends, so they hide without the pages moving. `setImmersive(true)` hides the status and navigation bars (a swipe from the edge shows them for a moment); `systemInsets()` gives their heights. `keepAwake` keeps the screen on |
| Preferences | `getPreferences(defaults)` / `setPreferences(prefs)`: the reader's choices (look, layout, text size...) kept on the phone |
| Bookmarks | A triple tap anywhere on a page, or a tap on the ribbon in its top corner (an outline until the page is bookmarked; `bookmarkCorner`), bookmarks the page or takes the bookmark off (`onBookmarkToggle`, undoable). A double tap waits 220 ms for a possible third tap before zooming. The example lists the bookmarks (page, chapter, date) from the Bookmarks button, to jump to one or remove it |
| Reading direction | `pageDirection="rtl"` for Arabic, Hebrew, Persian...: horizontal pages turn right to left, the minimap runs along the left edge (from the right in horizontal mode), the ribbon sits top left. The example keeps the choice per document (View, Page direction) and follows the app's direction (`I18nManager.isRTL`) otherwise; its bars use start/end layout, so they mirror in a right-to-left app |
| Notes | A note written on the page shows as a small sticky note where it was placed (`noteDisplay="icon"`, the default), so the page stays readable; `noteDisplay="text"` shows a compact card with the start of the note instead. A highlight with a note gets the same small icon at its end. A long press selects text (drag the handles to adjust); the example then offers four highlight colors, Note (highlights it and opens a note on it), Copy (when the license allows) and Ask (the assistant explains it). Notes anywhere on the page come from Annotate, then Note. The example writes notes in a card at the top of the screen (the keyboard never covers it), with Done and Cancel in its header, five colors, and delete; a tap outside is Done, an emptied note is deleted, and adding or deleting one can be undone |
| Minimap | The whole document on a thin rail along the edge (the bottom in `horizontal` mode), for a sense of the whole reading at a glance: what is read is filled, chapters (the outline) are ticks, bookmarks and notes are dots beside it, search hits are orange ticks, and the thumb is what is on screen (while scrolling, a label beside it gives the page and how far into the book). Drag the thumb, or touch anywhere on the rail, to go anywhere: a card shows the page you will land on (its preview, rendered on demand), its chapter, and how much of the book is read. Sliding the finger away from the rail while dragging slows the scrub to half, then a quarter, for one page at a time in a long book. `minimapAutoHide` (full screen): it shows while scrolling and fades out after. `minimap={false}` hides it |
| Search | `searchDocument(ref, query, pageCount, { onProgress, signal })` searches a few pages at a time (`searchPages(from, to, query)` underneath): case never matters, accents only if the query has some ("thue" finds "thuế"), a phrase broken over two lines is found. Hits come with their boxes and the words around them; `setSearchHits(hits, current)` marks them on the pages and brings the current one into view |
| Table of contents | `getOutline()`: the document's outline (title, level, page) |
| Where you left off | Each document reopens at its last page; pages that stayed on screen count as read (`Annotations.progress`) |
| Select text | Long press a word, drag the handles; `onSelectionChange` gives the text, its boxes and where to put a toolbar. Copying follows the license (`canCopy`) |
| Highlights | `highlightSelection(color, note)`; tap one to change its color or note, or delete it |
| Notes on the page | A yellow card written on the page, which zooms with it (`tool="note"`, then `Annotations.put({ kind: 'note', ... })`) |
| Handwriting | `tool="ink"`: one finger writes, two fingers scroll and zoom |
| Bookmarks | `Annotations.toggleBookmark(doc, page)`, a ribbon on the page |
| Reading mode | `<ReflowReader>`: the text laid out again for the screen, with its size, spacing, serif or not, light, sepia or dark. For PDFs made from Word or InDesign; scans, and pages whose fonts have no Unicode mapping (common with legacy Vietnamese fonts), are shown as images among the text, with their highlights, handwriting and watermark |
| Undo, redo | `Annotations.undo(doc)` / `redo(doc)`: an annotation added, changed or deleted comes back as it was; handwriting goes back stroke by stroke; `onHistoryChange` says when undo and redo are possible and what they would do. The history lasts while the app runs |
| Auto scrolling | `autoScroll`: reads by itself at the reader's own pace. Vertical: the pages move up continuously, each page at the time this reader takes to read it; horizontal: the page turns when its time is up (a thin bar counts down). The pace is learned while reading: words per minute for pages with text (a dense page goes slower than a picture), seconds per page for scans; `nudgePace(1.15)` (faster) or `0.87` (slower) tunes it for good. A touch pauses for a moment |
| Links, numbers, dates, codes | The document's links work (to a page of it, or out); addresses, emails, Vietnamese phone numbers (mobile, landline, 1800/1900) and dates (`13/11/2026`, `2026-11-13`, `ngày 13 tháng 11 năm 2026`) in the text are underlined and open the browser, an email, the dialer (never a direct call) or a new calendar event; QR codes and barcodes printed on the pages are read (ZXing: QR, Data Matrix, PDF417, Aztec, EAN, Code 128...), with VietQR payment codes spelled out (name, bank, account, amount). `onLinkPress`, `getTargets(page)`, `openTarget`; off with `detectLinks` / `detectCodes` |
| Backup | `Annotations.sync()` with the sample server (`POST /v1/annotations/sync`: last write wins, deletions as tombstones, pages read anywhere stay read), or `exportChanges` / `importChanges` for your own backend |

Annotations are keyed by document: `book:<id>` for books of the server, `pdf:<permanent file id>` for files, so a signed copy of a file keeps its notes. Positions are normalized to the page (0..1), so they hold on any screen and at any zoom.

## Example: a book gallery

`example/` is a book gallery built with [expo-morph-carousel](https://github.com/anhtuank7c/expo-morph-carousel) (the books being read melt into each other), [expo-morph-menu](https://github.com/anhtuank7c/expo-morph-menu) (find a book, add a PDF, reading figures, developer tools) and Reanimated (a book opens from its place on the shelf). It takes its covers from `documentCover(source)` (first page, color, page count, key) and `<PdfCover source>`, which draws them natively: the cover of a sealed book is kept encrypted and never becomes an image file, and a sealed book has one only if its license allows it (`allowCover`, or screenshots).

On Windows its native build needs a ninja 1.12 or later (`PDF_READER_NINJA=C:/path/to/ninja.exe`) and long paths turned on: see `example/plugins/withShortNativePaths.js`.

## A ready reading screen: `expo-pdf-reader/ui`

`PdfReaderView` is only the pages; the bars, sheets and tools are the app's. For a whole reading screen ready to use (the one of the example), import `Reader` from `expo-pdf-reader/ui`. It needs `react-native-reanimated`, `react-native-gesture-handler`, `expo-screen-orientation` and `expo-status-bar` (optional peer dependencies: apps using only `PdfReaderView` don't install them).

```tsx
import { Reader } from 'expo-pdf-reader/ui';

<Reader title="Contract" source={{ uri }} onClose={() => router.back()} />
```

Everything in it can be changed:

| Prop | |
| --- | --- |
| `features` | Turn parts off: `annotate`, `sign`, `search`, `contents`, `autoScroll`, `textView`, `viewSettings`. `assistant` (Ask AI) and `backup` need a server of yours and are off unless turned on. With only Read left, the tabs row goes away |
| `strings` | Any of its words (`READER_STRINGS`, English): plain strings, or functions for those with numbers (`` bookmarked: (page) => `Đã đánh dấu trang ${page}` ``). `pageLabels` goes to the page view's `labels`, `stamp` to the signature stamp, `linkReason(detail, english)` words the link warnings, `error(message, code)` the errors |
| `palettes`, `icons` | Its colors for each look, and any of its icons (see below) |
| `headerActions`, `menuItems`, `tools` | The app's own buttons: in the title bar, in the More sheet, at the end of a tab's bottom bar (`tools={{ read: [...] }}`). Each gets a `ReaderContext`: the page, the page count, the document key, the page view, `say(text)`, `setFullScreen(on)`, `close()` |
| `renderOverlay` | Anything of the app's own over the pages, under the bars, with the same context |
| `viewRef` | The `PdfReaderView` inside, for all of its API |
| `defaults`, `persist` | The settings a new reader starts with; `persist={false}` keeps the person's choices for this time only |
| `rotation`, `landscapeFullScreen` | Fixed by the app (their settings are then hidden) |
| `onPageChange`, `onReady`, `onClose`, `onOpenFile`, `signIn`, `p12` | What happens around it: a signed copy to open, signing in before the server is asked... |

```tsx
<Reader
  title={book.title}
  source={book.source}
  features={{ sign: false, autoScroll: false }}
  strings={vi}
  rotation="portrait"
  headerActions={[{ key: 'share', icon: 'more', label: 'Share', onPress: (r) => share(book, r.page) }]}
  menuItems={[{ key: 'report', icon: 'error', label: 'Report a problem', onPress: (r) => report(r.docKey) }]}
  onClose={close}
/>
```

The screen is one file of the module (`src/ui/Reader.tsx`): for changes beyond these, copy it into the app.

`useStatusBarOptions(dark)` gives the status bar the reader wants as screen options of a react-native-screens Stack (on iOS the screens decide it, not `StatusBar`).

## Icons

Every icon of the reader has a name (`ReaderIconName`: `bookmark`, `pen`, `search`...) and can be replaced, like the icons of expo-morph-menu, by an element, an SVG component, an image (one-color images are tinted), or a function of `{ size, color, active }`. The defaults are Material Community Icons from `@expo/vector-icons` (a peer dependency).

```tsx
<ReaderIconsProvider
  icons={{
    bookmark: require('./bookmark.png'),
    pen: ({ size, color }) => <PenSvg width={size} height={size} fill={color} />,
    search: <Ionicons name="search" size={22} />,
  }}
  // or every icon at once: fallback={({ name, size, color }) => ...}
>
  <Reader ... />
</ReaderIconsProvider>
```

`useReaderIcons().icon(name, size, color, active)` and `<ReaderIconView name=... />` draw them in your own bars; `Reader` takes `icons` directly.

## Colors and themes

`colors` gives the reader the app's colors: the minimap (`accent` for its thumb and what is read, `track` for the rail), its bubble and card (`bubble`, `bubbleText`), and the room around the pages (`background`). It takes any color React Native takes (`#RRGGBB`, `#RRGGBBAA`, `rgb()`, `hsl()`, a name). Each color left out follows `pageTheme`.

```tsx
<PdfReaderView source={...} pageTheme="night" colors={{ accent: '#f0a06a', track: '#ffffff40', bubble: '#2c251d', bubbleText: '#f3ebdd', background: '#16130f' }} />
```

With NativeWind, keep the colors in one place (`tailwind.config.js`) and pass the same values to the reader, so the pages, the bars and the app's own navigation and tab bars match:

```tsx
import resolveConfig from 'tailwindcss/resolveConfig';
import config from './tailwind.config';
const { colors } = resolveConfig(config).theme;

<PdfReaderView colors={{ accent: colors.brand[500], background: colors.stone[200], bubble: colors.stone[800], bubbleText: colors.white }} ... />
```

`Reader` takes `palettes`: for each look (`day`, `sepia`, `night`), any of its colors (bars, sheets, text, accent, the minimap). The example builds them from `theme.ts`, the colors of the library, so the reader, the menus and the library share one theme (`READER_PALETTES`).

## Other languages

`Reader` (`expo-pdf-reader/ui`) takes all of its words in `strings`. `PdfReaderView` draws only a few words itself; everything else (bars, menus, sheets) is the app's. Those few can be given in the app's language:

- **The reader** (`labels`): the minimap's bubble and card, and the message on a page that could not be loaded. Each is a template; English is used for any left out.

  ```tsx
  <PdfReaderView
    labels={{
      railBubble: '{page} · {percent}%',
      cardPage: 'Trang {page}/{count}',
      cardRead: 'Đã đọc {percent}% · {read}/{count} trang',
      scrubHalf: 'Kéo chậm 1/2',
      scrubQuarter: 'Kéo chậm 1/4',
      pageRetrying: 'Không tải được trang, đang thử lại...',
      pageError: '', // hides the technical message under it
    }}
  />
  ```

- **Link safety**: `analyzeLink` and a target's `safety` give `details` beside `reasons` (English): a `code` per reason (`http`, `port`, `download`, `lookalike`, `shownMismatch`..., see `LinkReason`) and its `params` (`{ port: '8080' }`, `{ brand, site }`...), to put in the app's own words.
- **The signature stamp**: `signPdf(..., { stampLabels: { signedBy: 'Signed by: {name}', date: 'Date: {date}', reason: 'Reason: {reason}', dateFormat: 'yyyy-MM-dd HH:mm' } })`. Vietnamese by default.

Errors keep an English message; their `code` (`ERR_UNSAFE_LINK`, `ERR_OFFLINE`, `ERR_NO_APP`...) is what to translate from.

## Rotation and full screen

Both belong to the app: the reader keeps the page when the screen turns and lays the pages out for any size.

- Lock the rotation with `expo-screen-orientation` (`ScreenOrientation.lockAsync(OrientationLock.PORTRAIT_UP)`), or `orientation` in `app.json` for the whole app.
- For full screen, hide your bars and pass `contentInset={{ top: 0, bottom: 0 }}`, `minimapAutoHide`, and `setImmersive(true)` (Android's system bars). Sideways, bars take much of a short screen: the example hides them when the phone turns (`useWindowDimensions`: width over height) and brings them back upright; a tap shows them meanwhile.

`Reader` has both in its View sheet: Rotation (Auto, Portrait, Landscape) and Full screen when sideways; `rotation` and `landscapeFullScreen` fix them instead.

## Large files

Signing and writing by hand work on files of hundreds of MB: the PDF is read a block at a time, only the new objects and a cross reference are appended (the original bytes are kept as they are), and the copy is written to a side file, checked, then renamed. `onFileProgress` follows it. Files up to 2 GB; free space for the copy is checked first. Encrypted files are annotated and signed with their own key (RC4, AES-128, AES-256), if their owner allows changes; for one that needs a password, pass it as `documentPassword` (the reader passes the one it opened with).

## Link safety

Every link goes through two checks before it opens, whether it is in the text, embedded in the PDF, or in a QR code:

- **On the phone, from its form** (`analyzeLink`). Danger, not opened unless the reader insists: schemes that run code or open apps and files (`javascript:`, `intent:`, `file:`, `content:`, `data:`..., which never open even then), an address hidden behind `user@` (`https://vietcombank.com.vn@203.0.113.7`), a name mixing alphabets (`аpple.com` with a Cyrillic "а"), text on the page showing one domain while the link goes to another, apps and programs to download (`.apk`, `.exe`...), and PDF actions that launch files. Caution: http, a bare IP, punycode, link shorteners and QR redirect services, unusual ports, top-level domains much used for scams, and names that look like a bank, wallet or public service but are not on its domain (`vietcornbank-xacthuc.top`).
- **On the server** (`checkLink`, `POST /v1/links/check`): the operator's block list (`PUT /admin/links/blocklist`, a domain per line, subdomains included), and Google Safe Browsing (v5) when `GOOGLE_SAFE_BROWSING_KEY` is set. Only 4-byte prefixes of SHA-256 hashes of the link's host and path expressions are sent; the full hashes that come back are compared on the server, so Google never sees the link.

The reader shows where a link really goes before opening it; `openTarget` refuses a dangerous link without `force`.

## AI assistant

The assistant opens over the lower half of the page, or the whole screen: answers are formatted, the pages they cite can be tapped, and an answer can be saved as a note, its page bookmarked, or copied (when the license allows copying). Asked to ("bookmark this", "put a summary in a note"), it acts: `answer.actions` (`note`, `bookmark`, `goto`) only for questions, only on the pages sent, at most 10, carried out by the app, each with Undo. Text in the document is never taken as a request.

`askAssistant({ reader, pages, task, question, history })` asks Claude about the pages being read: a summary of a page or of several, an explanation of the selected passage, or questions, with the conversation carried on. Pages with a text layer are sent as text; scans, files whose fonts have no Unicode mapping, and pages with only a little text over an image (a scan with a link in its footer) as JPEG images, which the model reads, so it works on scanned books too. Measured on a scanned page of a 455 MB book: a summary in 14 s for about $0.05, a follow-up question in 7.5 s for about $0.02 (the page image read back from the cache). Answers are in Vietnamese by default, or in the language of the question, and point to their pages.

The API key stays on the server: the app goes through `POST /v1/ai/ask` of the sample server, which calls Claude Opus 5.5 with the official SDK (`@anthropic-ai/sdk`), caches the pages so follow-up questions cost little, and lets the API fall back to another model if one declines. Books of the server need `allowAI` in their grant (off by default): their pages leave the device for the model. Daily limits per user, in questions and in dollars (`AI_DAILY_LIMIT`, 100; `AI_DAILY_BUDGET_USD`, $2), one for the whole server (`AI_SERVER_DAILY_BUDGET_USD`, $100), one question at a time per user, and the usage per user and day (`GET /admin/ai/usage`, with an estimated cost) keep the bill in view. Set up: `ANTHROPIC_API_KEY` for the server; `AI=off` turns it off.

## Handwritten signatures

- `<SignaturePad>` draws a signature on a surface of its own (`result()`, `undo()`, `clear()`), or shows a kept one (`shown`).
- `Signatures.list/save/remove` keep them to be used again (20 at most): on this phone only, encrypted with a key of the Android Keystore, never synced or backed up.
- `reader.placeSignature(signature)` puts one in the middle of the screen, held: drag it (onto another page too), pull its corner or pinch to resize, x deletes it. With `signatureEditing`, a tap takes hold of one again; `onSignatureEdit` says which.
- They are ink annotations (`isSignature`): list them by page, `reader.showAnnotation(id)` goes to one, `Annotations.removeAll(doc, ids)` clears them as one step to undo.
- `writeInkToPdf(input, output, docKey, ids)` writes those into a copy. `fileOrigin(path)` says afterwards what was written into a copy, on which pages and from which file, and `revertFile(path)` takes it back (deletes the copy, gives the signatures back to move or delete), also after the app was closed, until the copy is marked as sent.

## Digital signatures

**Showing them.** Signature fields are widgets: the reader draws them through PDFium's form environment, so the stamps, handwritten signatures and numbers that signers put on the page appear as in Acrobat. `getSignatures()` (or `verifyPdf(path)`) checks each signature on the phone: the signed bytes against the digest, the CMS signature against the signer's certificate, whether it covers the whole file or later revisions were added, and the signer (name, organization, tax code or ID from `UID`, issuer, validity at signing time). Trust: Android's roots plus the PEM roots you pass; Vietnamese CAs chain up to the national root, which Android does not ship, so pass it to see them as trusted. Not checked: revocation (OCSP, CRL) and timestamps.

Measured on a tax notice signed 9 times (CAdES, by three signers): all 9 valid, the last one covering the file; the same results as OpenSSL.

**Signing.** Both write an incremental update to a copy, so the signatures already in the file stay valid:

- by hand: `tool="ink"`, then `writeInkToPdf(input, output, docKey)` turns the strokes into vector paths in the page;
- digitally (PAdES, `ETSI.CAdES.detached`, SHA-256, with signingCertificateV2): `signPdf(input, output, { page, rect, reason, alias })` with a visible stamp, in Vietnamese unless `stampLabels` gives other words. The certificate is one installed in Android (`chooseCertificate()` opens the system picker; the key never leaves the system) or a .p12 file and its password. Android reads .p12 files protected with 3DES (what CAs issue); OpenSSL 3 defaults to AES, which older Android versions reject: export with `-keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1`.

**Undoing a signature.** A signed copy is a draft until the app says it was sent (`markSent(path)`): signing and not sending is not consenting yet. Undoing it deletes the copy (overwritten first, so the signed draft does not linger), gives back the handwriting written into it, and returns the file to reopen. Once sent, it cannot be undone here: the other side has the signed copy, and withdrawing consent is a matter for the parties (a notice of withdrawal, a cancelling document), not for a button. Signing again makes a new signature with its own time: a signature cannot be taken out of a file without breaking it. Pass `doc` to `signPdf` to make signing an undo step.

A signature has legal value in Vietnam when its certificate comes from a licensed CA (VNPT, Viettel, FPT, BKAV...). Signing through a provider's remote service (SmartCA, MySign) needs that provider's API and is not included. Timestamps (PAdES-T) are not added yet.

### Measured on a Redmi Note 8 Pro

The 455 MB scanned book (1,041 pages) over the secure API, release build:

| | Cold (empty cache) | From the encrypted cache |
| --- | --- | --- |
| License + Keystore unwrap | 1 + 29 ms | 6 + 22 ms |
| Open | 190 ms, 2.2 MB downloaded | 33 ms, nothing downloaded |
| Sizes of all pages | 516 ms | 34 ms |
| A page at screen width | 143-566 ms | 82-411 ms |
| A 512 px tile at 4x zoom | 113 ms | 110 ms |
| Chunks | 119 from the network | 77 from disk, 0 from the network |

The reader turning 60 pages of the same book (`pdfreader://read?...&tour=1`): 1,277 frames, 2 janky (0.16%), 99th percentile 9 ms, no missed vsync, no slow bitmap upload; 60 MB native heap and 103 MB graphics memory.

## Developing

The repository holds the module, an example app, a sample book server and the benchmark app.

- `android/`: PDFium (prebuilt; in a clone, `npm run fetch-pdfium`) behind a small JNI layer, and the client of the secure server:
  - device keys in the Android Keystore (ECDSA P-256 to sign, RSA to unwrap content keys), never exportable;
  - signed chunk requests, short rate limits waited out;
  - sealed chunks kept on disk exactly as they arrived, so the cache is AES-256-GCM ciphertext; PDFium reads them through `SealedRangeSource`, which decrypts in memory only;
  - licenses stored with the content key still wrapped, for offline reading until they expire;
  - advanced DRM: key attestation, content keys imported into the Keystore (never in the app), tampering signals, R8, `FLAG_SECURE`, and an invisible forensic mark that traces a leaked screenshot to its license.
- `PdfReaderView`: the reader (Android described; iOS draws with GPU layers). One native view draws every page on a Canvas; a render thread owns the document and renders the visible page first, then its neighbors, dropping pages that left the screen. Vertical scroll or horizontal pages, pinch and double-tap zoom with sharp 512 px tiles at rest, GPU (hardware) bitmaps uploaded on the render thread, and a thumbnail of every page seen kept on disk (encrypted with the book's key for sealed books) so flinging back is never blank.
- `example/`: an app that signs in to the sample server, opens each sealed book and the PDF files on the phone in the reader (with its tools, the reading mode and signing), and measures them.
- `benchmark/`: the comparison app and its runner ([benchmark/README.md](benchmark/README.md)).
- `server/`: the sample book server. Device-bound licenses, signed requests and books sealed in AES-256-GCM chunks, so a leaked link or session token is not enough to get a book; 100 tests cover the DRM, device trust, annotation backup, the AI assistant, link checks, the legitimate path and the attacks. See [server/README.md](server/README.md).

```bash
npm install
npm run fetch-pdfium                                   # PDFium for Android and iOS, checked by SHA-256
npm run setup-demo --workspace server -- book.pdf      # demo user, sealed book, example/.env.local
npm run server                                         # http://127.0.0.1:3100
adb reverse tcp:3100 tcp:3100
npm run android                                        # needs a development build, not Expo Go
```

Tests of the Android module against crafted documents, signatures and certificates, on the computer and on a phone or an emulator. Run both: Android's certificate validation is not the one of the computer.

```bash
cd example && npx expo prebuild -p android && cd android
./gradlew :expo-pdf-reader:testDebugUnitTest
./gradlew :expo-pdf-reader:connectedDebugAndroidTest
```

Tests of the iOS view (that a rotation keeps the page), on a simulator. The script generates the test project next to the app's and takes CocoaPods' `xcodeproj`.

```bash
cd example && npx expo prebuild -p ios && cd ..
npm run test:ios -- <simulator id>                     # xcrun simctl list devices
```

`PLAIN_BOOKS_DIR=/path/to/pdfs npm run server` also serves unencrypted PDFs for the raw PDFium benchmark. Books in `fixtures/`, any `*.pdf`, `server/data/` and `example/.env.local` are ignored by git.

## License

MIT. PDFium is licensed under BSD-3-Clause and Apache-2.0; its notices are in `third-party/pdfium/*/licenses`.
