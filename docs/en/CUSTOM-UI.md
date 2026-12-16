# Custom UI

**English** | [Tiếng Việt](../vi/CUSTOM-UI.md)

Related: [Integration guide](INTEGRATION.md), [Architecture](ARCHITECTURE.md)

There are two ways to give the reader your app's look and behavior: change the ready screen (`expo-pdf-reader/ui`) through its props, or build your own screen around `PdfReaderView`. This document covers both, from a few colors to a screen of your own.

## Contents

- [Choosing a level](#choosing-a-level)
- [The ready screen at a glance](#the-ready-screen-at-a-glance)
- [Features](#features)
- [Words and languages](#words-and-languages)
- [Colors](#colors)
- [Icons](#icons)
- [Your own buttons](#your-own-buttons)
- [The ReaderContext contract](#the-readercontext-contract)
- [Rotation and full screen](#rotation-and-full-screen)
- [Settings](#settings)
- [Your own screen around PdfReaderView](#your-own-screen-around-pdfreaderview)
- [UI kit examples](#ui-kit-examples)
- [Checklist](#checklist)

## Choosing a level

| You want | Use |
| --- | --- |
| The reader as it is, in your colors and language | `Reader` with `palettes`, `icons`, `strings` |
| Fewer tools (no signing, no auto scroll...) | `Reader` with `features` |
| A few tools of your own (share, report, a dictionary) | `Reader` with `headerActions`, `menuItems`, `tools`, `renderOverlay` |
| A different layout: your own bars, tabs or navigation | `PdfReaderView` and your own components, or a copy of `src/ui/Reader.tsx` |
| Only the pages, in a part of a screen | `PdfReaderView` |

## The ready screen at a glance

![The Reader screen and its props](../diagrams/svg/en/5-reader-ui.svg)

```tsx
import { Reader } from 'expo-pdf-reader/ui';

<Reader
  title={book.title}
  source={book.source}
  features={{ sign: false }}
  strings={vi}
  palettes={palettes}
  icons={{ search: <Ionicons name="search" size={22} /> }}
  headerActions={[{ key: 'share', icon: 'more', label: 'Share', onPress: (r) => share(book, r.page) }]}
  onClose={() => router.back()}
/>
```

## Features

`features` turns parts of the screen off. Everything is on, except what needs a server of yours.

| Key | Default | What it turns off |
| --- | --- | --- |
| `annotate` | on | The Annotate tab (highlight, pen, note), and the colors and Note on selected text |
| `sign` | on | The Fill & Sign tab (signatures by hand and with a certificate) |
| `search` | on | The search button and its item in More |
| `contents` | on | Contents, bookmarks and notes (the button, and Bookmarks in the bottom bar) |
| `autoScroll` | on | Auto scroll in the bottom bar |
| `textView` | on | The text view (reading mode) in the View sheet |
| `viewSettings` | on | The View sheet (colors, layout, rotation...) |
| `assistant` | **off** | Ask AI in the bottom bar and on selected text. Needs `POST /v1/ai/ask` |
| `backup` | **off** | "Back up notes and bookmarks" in More. Needs `POST /v1/annotations/sync` |

With only Read left (`annotate` and `sign` off), the row of tabs goes away and the pages get its room.

```tsx
// A plain viewer: pages, search and contents
<Reader features={{ annotate: false, sign: false, autoScroll: false, textView: false }} ... />
```

## Words and languages

Every word of the screen is in `READER_STRINGS` (English). `strings` replaces any of them; the others stay English. Words with numbers are functions, and pages are counted from 1 there:

```tsx
import { READER_STRINGS, type ReaderStrings } from 'expo-pdf-reader/ui';

export const vi: Partial<ReaderStrings> = {
  tabs: { read: 'Đọc', annotate: 'Ghi chú', sign: 'Ký' },
  subtitle: (page, count, chapter) => `Trang ${page}/${count}${chapter ? ` · ${chapter}` : ''}`,
  bookmarked: (page) => `Đã đánh dấu trang ${page}`,
  searchPlaceholder: 'Tìm trong tài liệu',
  // ...
};
```

Keep the object constant (a module-level value, or `useMemo`): the screen re-renders its words when the object changes.

Words that are not plain labels:

| Key | What |
| --- | --- |
| `pageLabels` | Passed to `PdfReaderView`'s `labels`: the minimap's bubble and card, a page that failed (`{page}`, `{count}`, `{percent}`, `{read}`, `{message}`) |
| `stamp` | The words of a certificate signature's stamp (`signPdf`'s `stampLabels`; Vietnamese by default in the module) |
| `signReason`, `signLocation` | Written into a certificate signature |
| `linkReason(detail, english)` | A link warning from its `code` and `params` (`http`, `port`, `lookalike {brand, site}`...) |
| `error(message, code)` | An error from the module: its message is English, its `code` (`ERR_UNSAFE_LINK`, `ERR_OFFLINE`, `ERR_NO_APP`...) is what to translate from |
| `step(s)` | One undo step, as said after "Undone:" |
| `copyTitle(title, kind)` | The title of a signed copy |

## Colors

`palettes` gives the screen your colors for each look (`day`, `sepia`, `night`). Any key left out keeps the reader's own color.

| Key | Used for |
| --- | --- |
| `bar`, `sheet` | The bars, the sheets |
| `fg`, `dim`, `line`, `chip` | Text, secondary text, separators, chips |
| `accent`, `onAccent` | Selected tabs, buttons, links; text on them |
| `page` | Around and between the pages |
| `danger` | Delete, warnings |
| `track`, `bubble`, `bubbleText` | The minimap rail, its bubble and the bubble's text |

```tsx
const palettes = {
  day: { bar: '#fffdf9', sheet: '#fffdf9', fg: '#231c14', accent: '#a4481f', page: '#e5dac6' },
  night: { bar: '#1c1915', sheet: '#1c1915', fg: '#f3ebdd', accent: '#f0a06a', page: '#0f0d0b' },
};
```

The page itself follows the look chosen in the View sheet (`pageTheme`). With `PdfReaderView` alone, use `pageTheme` and `colors` (`accent`, `track`, `bubble`, `bubbleText`, `background`).

## Icons

Every icon has a name (`ReaderIconName`). Replace any of them with an element, an SVG component, an image (one-color images are tinted) or a function of `{ size, color, active }`:

```tsx
<Reader
  icons={{
    bookmark: require('./bookmark.png'),
    pen: ({ size, color }) => <PenSvg width={size} height={size} fill={color} />,
    search: <Ionicons name="search" size={22} />,
  }}
  ...
/>
```

With your own screen, wrap it in `ReaderIconsProvider` (it also takes a `fallback` for every icon) and draw them with `useReaderIcons().icon(name, size, color)` or `<ReaderIconView name=... />`.

## Your own buttons

| Prop | Where | Shown as |
| --- | --- | --- |
| `headerActions` | The title bar, before Search | An icon |
| `menuItems` | The More sheet, before Close | An icon, a label and a `detail` line; the sheet closes before `onPress` |
| `tools` | The bottom bar of a tab: `tools={{ read: [...], annotate: [...] }}` | An icon and a label |
| `renderOverlay` | Over the pages, under the bars | Anything |

```tsx
const share: ReaderAction = {
  key: 'share',
  icon: 'more',                                   // a ReaderIconName, or (size, color) => <Icon />
  label: 'Share',
  onPress: (r) => Share.share({ message: `${book.title}, page ${r.page + 1}` }),
};

<Reader
  headerActions={[share]}
  menuItems={[{ key: 'report', icon: 'error', label: 'Report a problem', detail: 'With this page', onPress: (r) => report(r.docKey, r.page) }]}
  tools={{ read: [{ key: 'dict', icon: 'search', label: 'Dictionary', onPress: (r) => openDictionary(r) }] }}
  renderOverlay={(r) => (r.page === 0 ? <Banner text="Swipe up to start" /> : null)}
  ...
/>
```

## The ReaderContext contract

Every `onPress` and `renderOverlay` gets a `ReaderContext`:

| Field | |
| --- | --- |
| `page` | The page at the centre, from 0 |
| `pageCount` | `null` until the document is open |
| `docKey` | The document's key for `Annotations`, `null` until it is open |
| `section` | `'read'`, `'annotate'` or `'sign'` |
| `view` | The `PdfReaderView` inside (all of its ref API), or `null` |
| `say(text)` | A short message at the bottom of the screen |
| `setFullScreen(on)` | Hides or shows the bars |
| `close()` | Calls `onClose` |

Rules:

- Keep `key` stable: it is the React key and part of the button's identity.
- An action may be async; the screen does not wait for it. Report the result with `say`.
- `renderOverlay` is drawn above the pages: give it `pointerEvents="box-none"` if it should not take the touches meant for the pages.
- For more of the page view than the context gives, pass `viewRef` and call it directly.

## Rotation and full screen

| Prop | |
| --- | --- |
| `rotation` | `'auto'`, `'portrait'` or `'landscape'`, fixed by the app; the Rotation setting is hidden |
| `landscapeFullScreen` | `true` or `false`, fixed by the app: sideways, the bars hide by themselves (a tap brings them back) |

Without them, the person chooses both in the View sheet (Auto, and on). The rotation lock holds while the reader is open and is released when it closes.

## Settings

The person's choices (look, layout, text size, minimap, rotation...) are kept on the phone with `getPreferences` / `setPreferences`.

- `defaults` sets the choices of a reader opened for the first time: `defaults={{ theme: 'sepia', mode: 'horizontal' }}`.
- `persist={false}` keeps them for this time only (a kiosk, a preview).

## Your own screen around PdfReaderView

`PdfReaderView` leaves the whole screen to you. The pieces the ready screen uses are all public:

| Need | API |
| --- | --- |
| Bars that hide without moving the pages | `contentInset={{ top, bottom }}`, and `{ top: 0, bottom: 0 }` when hidden; `minimapAutoHide`; `setImmersive(true)` on Android |
| A tap that shows the bars | `onPagePress` (not `long`, `tool === 'none'`) |
| Page number and chapter | `onPageChange`, `getOutline()` |
| Search with a progress line | `searchDocument(ref, query, pageCount, { onProgress, signal })`, `setSearchHits(hits, current)` |
| A toolbar over selected text | `onSelectionChange` (it gives the anchor), `highlightSelection(color)` |
| Notes | `tool="note"`, `onPagePress`, `Annotations.put` |
| A link sheet | `onLinkPress`, `analyzeLink`, `checkLink`, `openTarget` |
| The reading mode | `<ReflowReader reader={ref} pageCount={...} />` |
| Undo and redo buttons | `Annotations.historyState`, `onHistoryChange`, `undo`, `redo` |

For a layout far from the ready one, copy `src/ui/` into your app and change it: it uses nothing private.

## UI kit examples

### NativeWind

Keep the colors in `tailwind.config.js` and pass the same values to the reader:

```tsx
import resolveConfig from 'tailwindcss/resolveConfig';
import config from './tailwind.config';
const { colors } = resolveConfig(config).theme;

const palettes = { day: { bar: colors.white, fg: colors.stone[900], accent: colors.brand[600], page: colors.stone[200] } };
```

### Tamagui

```tsx
const theme = useTheme();
const palettes = { day: { bar: theme.background.val, fg: theme.color.val, accent: theme.accentColor.val, line: theme.borderColor.val } };
```

### React Native Paper

```tsx
const { colors } = useTheme();
const palettes = { day: { bar: colors.surface, sheet: colors.surface, fg: colors.onSurface, accent: colors.primary, onAccent: colors.onPrimary } };
```

Build the palettes once per theme (`useMemo`), not on every render.

## Checklist

- `strings`, `palettes`, `features` and the action arrays are constants or memoized.
- `assistant` and `backup` are on only if your server has those endpoints.
- Every action has a stable `key` and a label (it is the accessibility label too).
- The status bar on iOS goes through `useStatusBarOptions` when screens come from react-native-screens.
- Tested in day, sepia and night, sideways, and with a large font size.
