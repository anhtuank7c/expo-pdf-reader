# Integration guide

**English** | [Tiếng Việt](../vi/INTEGRATION.md)

Related: [Custom UI](CUSTOM-UI.md), [Architecture](ARCHITECTURE.md), [Protected books](PROTECTED-BOOKS.md), [Performance](PERFORMANCE.md)

This guide adds the reader to an Expo app: the requirements, the setup, the two ways to use it (the page view alone, or the ready screen), the main APIs, testing and troubleshooting.

## Contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Platform setup](#platform-setup)
- [Option A: the ready screen](#option-a-the-ready-screen)
- [Option B: the page view and your own UI](#option-b-the-page-view-and-your-own-ui)
- [Sources](#sources)
- [The ref API](#the-ref-api)
- [Events](#events)
- [Annotations and backup](#annotations-and-backup)
- [Signing](#signing)
- [Protected books](#protected-books)
- [The assistant](#the-assistant)
- [Running the example and the server](#running-the-example-and-the-server)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)

## Requirements

| | |
| --- | --- |
| Expo | A development build (`expo run:android`, `expo run:ios`, EAS Build). Expo Go does not have the native module |
| Tested with | Expo SDK 58, React Native 0.88, React 19.3 (the example app) |
| Android | `arm64-v8a` or `x86_64` (64-bit phones and emulators). Hardware bitmaps from Android 8 |
| iOS | 15.1 or later |
| Peer dependencies | `expo`, `react`, `react-native`, `@expo/vector-icons` (the default icons) |
| For `expo-pdf-reader/ui` | `react-native-reanimated`, `react-native-gesture-handler`, `expo-screen-orientation`, `expo-status-bar` |
| Windows (Android builds) | ninja 1.12 or later and long paths turned on: see `example/plugins/withShortNativePaths.js` |

## Installation

```bash
npx expo install expo-pdf-reader
```

The package includes PDFium, prebuilt ([bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries), pinned by SHA-256): `libpdfium.so` for `arm64-v8a` and `x86_64`, and `pdfium.xcframework` for iOS devices and simulators. Nothing to download or build besides the app.

Working on the module itself from a clone of the repository? PDFium is not committed there: run `npm run fetch-pdfium` once (on macOS for the iOS xcframework; `npm run fetch-pdfium -- android-arm64 android-x64` for Android only).

For the ready screen, install its dependencies:

```bash
npx expo install react-native-reanimated react-native-gesture-handler expo-screen-orientation expo-status-bar
```

Then build the app: `npx expo run:android` or `npx expo run:ios`.

## Platform setup

**iOS 15.1.** Set the deployment target, with `expo-build-properties`:

```json
{ "expo": { "plugins": [["expo-build-properties", { "ios": { "deploymentTarget": "15.1" } }]] } }
```

or with a small config plugin like the example's `plugins/withIosTarget.js`.

**Android release builds.** The module ships its R8 rules (`consumerProguardFiles`): only `RangeSource.readAt`, which PDFium calls back by name, is kept; the rest, decryption included, is renamed.

**iOS privacy manifest.** The pod ships its own `PrivacyInfo.xcprivacy` (file timestamps, elapsed time, `UserDefaults`; no tracking, no data collected for itself). What your app sends to your server (sign-in, pages for the assistant, links to check, notes backed up) goes in your app's manifest.

**Plain HTTP during development.** Release builds refuse cleartext traffic. The example allows `localhost` only (`plugins/withLocalhostCleartext.js`), for the sample server reached through `adb reverse tcp:3100 tcp:3100`. Use HTTPS for anything else. On iOS the example allows plain HTTP to `localhost` only (`NSExceptionDomains`), not the whole local network (`NSAllowsLocalNetworking`): a development build on a real iPhone that loads JavaScript from the computer over the network needs it back.

**Signing with a certificate on iOS** needs nothing more; on Android `chooseCertificate()` opens the system picker of installed certificates.

## Option A: the ready screen

```tsx
import { Reader } from 'expo-pdf-reader/ui';

export default function ReadScreen({ uri, title }: { uri: string; title: string }) {
  const router = useRouter();
  return <Reader title={title} source={{ uri }} onClose={() => router.back()} />;
}
```

It brings the title bar, the tabs of tools (Read, Annotate, Fill & Sign), search, contents, view settings, signatures, link checks, full screen and rotation. Everything can be turned off, translated, recolored or extended: see [Custom UI](CUSTOM-UI.md).

`Reader` takes the whole screen. Render it in a screen of your navigator (or over your UI with `StyleSheet.absoluteFill`), and on iOS give the status bar to the Stack with `useStatusBarOptions`:

```tsx
import { useStatusBarOptions } from 'expo-pdf-reader/ui';

const options = useStatusBarOptions(isDark);
<Stack screenOptions={{ ...options }} />
```

## Option B: the page view and your own UI

```tsx
import { PdfReaderView, type PdfReaderViewRef } from 'expo-pdf-reader';

const ref = useRef<PdfReaderViewRef>(null);

<PdfReaderView
  ref={ref}
  style={{ flex: 1 }}
  source={{ uri: 'file:///.../contract.pdf' }}
  mode="vertical"               // "horizontal", or "facing" (two-up spreads); snapToPage for one page at a time
  pageTheme="day"               // "sepia", "night"
  contentInset={{ top: 100, bottom: 80 }}   // room for your bars
  onLoad={(e) => setCount(e.pageCount)}
  onPageChange={(e) => setPage(e.page)}
  onPagePress={() => setBarsShown((v) => !v)}
  onError={(e) => setError(e.message)}
/>
```

Without any other prop it is a plain reader with the minimap and the bookmark ribbon; `minimap={false}`, `bookmarkCorner={false}` and `detectLinks={false}` make it plainer still. Pages are counted from 0 everywhere in the API.

Main props:

| Prop | |
| --- | --- |
| `source` | `{ uri }` (file or URL) or `{ bookId }` (protected book) |
| `initialPage` | The page to open at (by default where the reader left off) |
| `mode`, `facingCover`, `snapToPage`, `pageDirection` | Layout: vertical, horizontal or facing (two-up spreads; `facingCover` keeps the first page alone), one page at a time, right to left |
| `pageTheme`, `colors`, `labels` | Page color, the app's colors for the minimap and around the pages, the words drawn by the view |
| `contentInset`, `minimapAutoHide`, `keepAwake` | Full screen: room for bars, the minimap fading, the screen kept on |
| `tool`, `inkColor`, `inkWidth`, `signatureEditing` | `none`, `ink` (one finger writes, two scroll), `note`, `place` |
| `noteDisplay`, `minimap`, `bookmarkCorner` | Notes as icons or cards; the minimap; the ribbon |
| `autoScroll` | Reads by itself at the reader's own pace |
| `detectLinks`, `detectCodes` | Links, phones, emails, dates in the text; QR codes and barcodes |

## Sources

| Source | Notes |
| --- | --- |
| `{ uri: 'file://...' }` | A file on the phone: `localPdfs()` lists those in the app's folders; `expo-document-picker` gives others (copy them into the app) |
| `{ uri: 'https://...' }` | Read by 256 KB ranges: the server must answer `Range` requests with `Content-Range`. Pass `headers` for an auth token or cookie, and `cache` to keep a copy for offline reading (see below) |
| `{ uri: 'content://...' }` | (Android) a document from the Storage Access Framework, "Open with..." or a share; the provider must give a seekable descriptor |
| `{ bookId }` | A protected book of your server, after `secureLogin` ([Protected books](PROTECTED-BOOKS.md)) |
| `{ base64 }` | A whole PDF held in memory (bytes only, no `data:` prefix): an in-app bill or receipt, nothing written to disk |
| `{ asset }` | A PDF bundled with `require('./doc.pdf')`, resolved with `expo-asset` before it opens (add `pdf` to `resolver.assetExts` in `metro.config.js`) |

Any source takes `password` for a protected PDF. Opened without one, or with the wrong one, `onError` fires with `code: 'password'`; the built-in `Reader` then shows a prompt.

### Offline cache

By default a remote PDF is streamed by HTTP ranges and nothing is kept. Set `cache` on an `{ uri }` source to keep the whole file on disk for offline reading:

```tsx
<PdfReaderView source={{ uri: 'https://example.com/manual.pdf', cache: 'persistent', maxAgeMs: 86_400_000 }} />
```

| Option | Notes |
| --- | --- |
| `cache: 'session'` | Keep a copy for this app run; cleared the next launch |
| `cache: 'persistent'` | Keep a copy across launches (excluded from device backups; the OS may purge it under storage pressure) |
| `maxAgeMs` | Revalidate with the server (`ETag` / `Last-Modified`) once the copy is older than this. Offline, the copy is served and `onLoad` reports `isStale: true` |
| `cacheKey` | A stable id for a signed URL whose query string changes; defaults to a hash of the URL and headers |

With `cache` set the whole file is downloaded on first open, so fetch a large document ahead of time with `PdfCache.download` (which reports progress) rather than on open:

```ts
import { PdfCache } from 'expo-pdf-reader';

const controller = new AbortController();
await PdfCache.download(
  { uri: 'https://example.com/manual.pdf', cache: 'persistent' },
  { signal: controller.signal, onProgress: ({ loaded, total }) => setPercent(total ? loaded / total : 0) },
);
// later: PdfCache.evict(source) removes one copy, PdfCache.clear() removes all.
```

## Accessibility

TalkBack and VoiceOver read the document: each page on screen is a screen-reader element announced as "Page X of Y" followed by the page's text, in document order, and the screen reader's scroll gestures move page by page (VoiceOver announces the page as it changes). It works on every Android version, not only Android 15+.

Set `pageAccessibilityLabel` to change or localise the label; `{page}` and `{pageCount}` are filled in. The ready-made `Reader` passes it from its strings, so translating the strings translates the label.

```tsx
<PdfReaderView source={{ uri }} pageAccessibilityLabel="Page {page} of {pageCount}" />
```

Alt text for images inside a page is not exposed (the PDF renderers do not surface it).

## Forms

The reader fills AcroForm fields with PDFium, on every Android and iOS version. Set `enableFormFilling` and a tap on a field edits it: a checkbox or radio toggles in place, a text field opens an input, a combo box or list a picker. Each reader edit is reported with `onFormChange({ field })` (programmatic changes are not). The ready-made `Reader` turns this on with its `forms` feature (on by default); a tap fills a field only while reading, not while annotating or signing.

```tsx
<PdfReaderView source={{ uri }} enableFormFilling onFormChange={(e) => console.log(e.field.name, e.field.value)} />
```

Read and set fields through the ref:

```tsx
const fields = await reader.current.getFormFields();
// [{ name, type: 'text' | 'checkbox' | 'radio' | 'combo' | 'list' | 'signature', value, isChecked?, options?, isRequired, isReadOnly, widgets }]
await reader.current.setFormFieldValues({ fullName: 'An', agree: true, country: 'Vietnam' });
```

`setFormFieldValues` is all-or-nothing: it rejects (`invalid-argument` for an unknown field or a value of the wrong kind, `not-permitted` for a read-only field) without changing anything, and does not fire `onFormChange`. A text or editable-combo field takes a string; a checkbox or radio a boolean or the on-state / option value; a combo or list an option label.

Write a filled copy to a new file (the source is never changed, password protection is kept):

```tsx
const { filePath } = await reader.current.exportDocument();
```

Local files only: a streamed URL or a sealed book rejects with `not-supported` (`getDocumentInfo().canExport` says which). The values you fill or set are already in the live document, so you can fill a form and then `signPdf` the exported file. Not supported: XFA forms, form JavaScript and field calculations.

## The ref API

| Group | Methods |
| --- | --- |
| Navigation | `goToPage(page, animated?)`, `getOutline()`, `getDocumentInfo()` |
| Text | `searchPages(from, to, query)` (or `searchDocument(ref, query, pageCount, { onProgress, signal })`), `setSearchHits(hits, current)`, `getPageBlocks(page)`, `selectAt`, `clearSelection` |
| Annotations | `highlightSelection(color, note?)`, `showAnnotation(id)` |
| Links | `getTargets(page)` |
| Signatures | `placeSignature(signature)`, `endSignatureEdit()`, `getSignatures(roots?)` |
| Auto scroll | `nudgePace(factor)`, `readingPace()` |
| Assistant | `pageForAI(page)` (used by `askAssistant`) |

## Events

| Event | When |
| --- | --- |
| `onLoad` | The document is open: `pageCount`, `page`, `readPages`, `docKey`, `rights`, `signatureCount`, `isFile`, `isStale` (a cached copy served offline), `reader` (for `PdfPageImage` and `SecureArea`) |
| `onPageChange` | The page at the centre changed |
| `onError`, `onPageError` | The document could not open; a page failed (retried by itself) |
| `onPagePress` | A tap or a long press on a page, with the page and the point (0..1) |
| `onSelectionChange` | Text was selected (its text, boxes, where to put a toolbar, `canCopy`), or the selection ended |
| `onAnnotationPress`, `onBookmarkToggle`, `onSignatureEdit` | A mark was tapped; a page was bookmarked; a signature was moved or deleted |
| `onLinkPress` | A link or code was tapped: show where it goes before opening it (`analyzeLink`, `checkLink`, `openTarget`) |
| `onAutoScroll` | Auto scroll's pace and time left, or its end |

## Annotations and backup

```ts
import { Annotations } from 'expo-pdf-reader';

const list = await Annotations.list(docKey);            // docKey from onLoad
await Annotations.put({ doc: docKey, page: 3, kind: 'note', x: 0.1, y: 0.2, note: 'Read again', color: '#FFD54F' });
await Annotations.toggleBookmark(docKey, 3);
await Annotations.undo(docKey);
const sub = Annotations.onHistoryChange((s) => setCanUndo(s.canUndo));
```

Backup goes to the sample server with `Annotations.sync()`, or to your own backend with `exportChanges()`, `markExported(ids)` and `importChanges(items)`.

## Signing

```ts
// handwriting drawn with tool="ink", written into a copy
await writeInkToPdf(input, output, docKey);

// PAdES with a certificate of the system (Android picker) or a .p12
const alias = await chooseCertificate();               // null when nothing was chosen
if (alias) await signPdf(input, output, { page: 0, rect: [0.5, 0.85, 0.92, 0.94], reason: 'Approved', alias, doc: docKey });
// or { pkcs12: '/path/to/id.p12', password } instead of alias; rect is [left, top, right, bottom] in 0..1

const signatures = await verifyPdf(output, [vietnamRootPem]);
await markSent(output);                                  // no more undo
```

Android reads .p12 files protected with 3DES, as CAs issue them. OpenSSL 3 defaults to AES, which older Android versions refuse: export with `-keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1`.

For a **password-protected PDF** (RC4, AES-128 or AES-256), pass the open password so the appended signature or handwriting is encrypted like the rest of the file: `signPdf(..., { ..., documentPassword })`, `writeInkToPdf(input, output, docKey, ids, { documentPassword })`, `extendSignature(input, output, { documentPassword })`. The `Reader` passes the password it opened with automatically. The owner's permission bits are respected (a file that forbids changes is refused).

## Merging

Combine several PDFs into one new file, in order, then open or `signPdf` the result:

```ts
const { path, pageCount } = await mergePdfs([a, b, c], output);
// each input may be a path, or { path, password?, pages? }:
await mergePdfs(
  [cover, { path: report, pages: [0, 1, 2] }, { path: locked, password }],
  output,
);
```

Local files only. The output is a plain, unencrypted PDF; bookmarks, form fields and annotations of the sources are not carried over. `pages` takes a subset (0-based, in the order given). It rejects (leaving no output) when a source is unreadable, needs a password, or a page index is out of range.

## Protected books

```ts
const login = await secureLogin('https://books.example.com', email, password);
const books = await secureBooks();                     // the books of the signed-in user
<PdfReaderView source={{ bookId: books[0].id }} />
```

`login.offline` is true when the server could not be reached and the last user was signed in from the phone. See [Protected books](PROTECTED-BOOKS.md) for what the server must do.

In production, ship two keys with the app:

```ts
await secureLogin('https://books.example.com', email, password, {
  // SHA-256 of a SubjectPublicKeyInfo in the server's chain: the current key and a backup.
  pins: [CURRENT_PIN, BACKUP_PIN],
  // What GET /v1/license-key gives.
  licenseKey: LICENSE_KEY,
});
```

- `pins`: the system checks the certificate as always, then one of these keys must be in the chain. A certificate from another CA, or one installed on the phone (a company proxy, an attacker's profile), is refused. Pin your CA's intermediate or root and keep a backup pin, or a certificate renewed with a new key locks every installed app out. Get a pin with `openssl x509 -in cert.pem -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`.
- `licenseKey`: without it the key is learned from the server at the first sign-in, so a fake server met first could hand out its own licenses.

## The assistant

```ts
const answer = await askAssistant({ reader: ref.current!, pages: [page], task: 'summary', title });
```

It goes through the server (`POST /v1/ai/ask`), which holds the API key. A book of the server needs `allowAI` in its grant; its pages leave the device for the model. Ask the person first: `Reader` shows what is sent and to whom, and sends nothing until they agree (once per phone). A screen of your own needs the same. `checkLink` sends the address to your server: `Reader` asks before the first one (Check, or Always check).

## Running the example and the server

```bash
npm install
npm run fetch-pdfium
npm run setup-demo --workspace server -- book.pdf     # demo user, sealed book, example/.env.local
npm run server                                        # http://127.0.0.1:3100
adb reverse tcp:3100 tcp:3100
npm run android                                       # or: cd example && npx expo run:ios
```

The example is a book gallery: covers of the sealed books and of the PDFs on the phone; a book opens from its place on the shelf into `Reader`. Deep links drive it from the computer:

| Link | |
| --- | --- |
| `pdfreader://read?book=<id>&page=<n>` | Open a sealed book at a page |
| `pdfreader://file?path=<absolute path>&page=<n>` | Open a PDF file |
| `...&demo=annotate\|verify\|sign\|ink\|links\|...` | A scripted check; results go to the server's `/bench` (`BENCH_LOG=1`). Test hooks only |
| `...&tour=1` | Turn 30 pages forward and back, to measure frames. Test hooks only |
| `pdfreader://bench?book=...` / `pdfreader://secure?book=...` | Benchmarks ([Performance](PERFORMANCE.md)). Test hooks only |

The test hooks (demos, tours, benchmarks, and results sent to the computer) work only in development builds, or in a build made with `EXPO_PUBLIC_TEST_HOOKS=1`. Never ship such a build: the `pdfreader://` scheme is public, and a demo sends page text to whatever listens on `localhost:3100`.

## Testing

| What | How |
| --- | --- |
| Types | `npm run typecheck` |
| Android, on the computer | `cd example/android && ./gradlew :expo-pdf-reader:testDebugUnitTest` (crafted PDFs, signatures and certificates) |
| Android, on a phone or emulator | `./gradlew :expo-pdf-reader:connectedDebugAndroidTest` (the same, plus licenses, key import, rotation, sync, scan memory) |
| iOS, on a simulator | `cd example && npx expo prebuild -p ios`, then `npm run test:ios -- <simulator id>` |
| Server | `npm test --workspace server` |

Run the Android tests on both: Android's certificate validation is not the computer's.

## Troubleshooting

| Problem | Cause and fix |
| --- | --- |
| `PDFium missing` / `pdfium.xcframework is missing` | Only in a clone of the repository: run `npm run fetch-pdfium` (on macOS for iOS). The npm package includes PDFium |
| The build fails for `armeabi-v7a` | Only `arm64-v8a` and `x86_64` are built: set `reactNativeArchitectures=arm64-v8a,x86_64` |
| iOS: deployment target errors | Set iOS 15.1 ([Platform setup](#platform-setup)) |
| iOS: `pod install` says "Could not automatically select an Xcode project" | `npm run test:ios` left `PdfReaderTests.xcodeproj` next to the app's: move it aside while installing pods |
| `Unable to resolve expo-pdf-reader/ui` | Install the dependencies of the ready screen, and use a Metro that follows `exports` (the default in SDK 53+) |
| A URL does not open | The server does not answer `Range: bytes=0-0` with `Content-Range` |
| The sample server is not reached from the phone | `adb reverse tcp:3100 tcp:3100`, and a build that allows cleartext to localhost |
| A .p12 is refused on Android | It is protected with AES: export it again with 3DES ([Signing](#signing)) |
| Signatures from a Vietnamese CA show as untrusted | Pass the national root CA to `getSignatures` / `verifyPdf`. `untrusted` says why: `issuer` (no trusted root; roots a user installed on Android do not count), `usage` (a certificate not meant for signing, such as a web server's), `sha1` |
