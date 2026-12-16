# Tuỳ biến UI

[English](../en/CUSTOM-UI.md) | **Tiếng Việt**

Liên quan: [Hướng dẫn tích hợp](INTEGRATION.md), [Kiến trúc](ARCHITECTURE.md)

Có hai cách để reader mang giao diện và cách hoạt động của app bạn: đổi màn hình có sẵn (`expo-pdf-reader/ui`) qua các prop của nó, hoặc tự dựng màn hình quanh `PdfReaderView`. Tài liệu này nói về cả hai, từ vài màu sắc tới một màn hình của riêng bạn.

## Mục lục

- [Chọn mức tuỳ biến](#chọn-mức-tuỳ-biến)
- [Màn hình có sẵn trong một hình](#màn-hình-có-sẵn-trong-một-hình)
- [Tính năng](#tính-năng)
- [Chữ và ngôn ngữ](#chữ-và-ngôn-ngữ)
- [Màu](#màu)
- [Icon](#icon)
- [Nút riêng của app](#nút-riêng-của-app)
- [Hợp đồng ReaderContext](#hợp-đồng-readercontext)
- [Xoay và toàn màn hình](#xoay-và-toàn-màn-hình)
- [Cài đặt](#cài-đặt)
- [Màn hình riêng quanh PdfReaderView](#màn-hình-riêng-quanh-pdfreaderview)
- [Ví dụ với các bộ UI](#ví-dụ-với-các-bộ-ui)
- [Danh sách kiểm tra](#danh-sách-kiểm-tra)

## Chọn mức tuỳ biến

| Bạn muốn | Dùng |
| --- | --- |
| Reader như hiện tại, theo màu và ngôn ngữ của app | `Reader` với `palettes`, `icons`, `strings` |
| Ít công cụ hơn (bỏ ký, bỏ tự cuộn...) | `Reader` với `features` |
| Vài công cụ của riêng bạn (chia sẻ, báo lỗi, từ điển) | `Reader` với `headerActions`, `menuItems`, `tools`, `renderOverlay` |
| Bố cục khác: thanh, tab hay điều hướng của riêng bạn | `PdfReaderView` và component của bạn, hoặc một bản chép của `src/ui/Reader.tsx` |
| Chỉ phần trang, trong một phần màn hình | `PdfReaderView` |

## Màn hình có sẵn trong một hình

![Màn hình Reader và các prop](../diagrams/svg/vi/5-reader-ui.svg)

```tsx
import { Reader } from 'expo-pdf-reader/ui';

<Reader
  title={book.title}
  source={book.source}
  features={{ sign: false }}
  strings={vi}
  palettes={palettes}
  icons={{ search: <Ionicons name="search" size={22} /> }}
  headerActions={[{ key: 'share', icon: 'more', label: 'Chia sẻ', onPress: (r) => share(book, r.page) }]}
  onClose={() => router.back()}
/>
```

## Tính năng

`features` tắt từng phần của màn hình. Mọi thứ đều bật, trừ những gì cần server của bạn.

| Key | Mặc định | Tắt cái gì |
| --- | --- | --- |
| `annotate` | bật | Tab Annotate (highlight, bút, ghi chú), cùng các màu và nút Note trên chữ đã chọn |
| `sign` | bật | Tab Fill & Sign (ký tay và ký bằng chứng thư) |
| `search` | bật | Nút tìm kiếm và mục của nó trong More |
| `contents` | bật | Mục lục, bookmark và ghi chú (nút trên thanh, và Bookmarks ở thanh dưới) |
| `autoScroll` | bật | Tự cuộn ở thanh dưới |
| `textView` | bật | Chế độ đọc chữ (reflow) trong sheet View |
| `viewSettings` | bật | Sheet View (màu, bố cục, xoay...) |
| `assistant` | **tắt** | Ask AI ở thanh dưới và trên chữ đã chọn. Cần `POST /v1/ai/ask` |
| `backup` | **tắt** | "Back up notes and bookmarks" trong More. Cần `POST /v1/annotations/sync` |

Khi chỉ còn Read (`annotate` và `sign` đều tắt), hàng tab biến mất và phần trang được thêm chỗ.

```tsx
// Một trình xem đơn giản: trang, tìm kiếm và mục lục
<Reader features={{ annotate: false, sign: false, autoScroll: false, textView: false }} ... />
```

## Chữ và ngôn ngữ

Mọi chữ trên màn hình nằm trong `READER_STRINGS` (tiếng Anh). `strings` thay bất kỳ chữ nào; phần còn lại giữ tiếng Anh. Chữ có số là hàm, và ở đây trang được đếm từ 1:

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

Giữ object này cố định (một hằng ở cấp module, hoặc `useMemo`): màn hình vẽ lại chữ mỗi khi object đổi.

Những chữ không chỉ là nhãn:

| Key | Là gì |
| --- | --- |
| `pageLabels` | Truyền vào `labels` của `PdfReaderView`: bong bóng và thẻ của minimap, trang bị lỗi (`{page}`, `{count}`, `{percent}`, `{read}`, `{message}`) |
| `stamp` | Chữ trên con dấu của chữ ký bằng chứng thư (`stampLabels` của `signPdf`; mặc định tiếng Việt trong module) |
| `signReason`, `signLocation` | Ghi vào chữ ký bằng chứng thư |
| `linkReason(detail, english)` | Cảnh báo link dựa trên `code` và `params` của nó (`http`, `port`, `lookalike {brand, site}`...) |
| `error(message, code)` | Lỗi từ module: message là tiếng Anh, còn `code` (`ERR_UNSAFE_LINK`, `ERR_OFFLINE`, `ERR_NO_APP`...) là thứ để dịch |
| `step(s)` | Một bước hoàn tác, hiện sau "Undone:" |
| `copyTitle(title, kind)` | Tiêu đề của bản đã ký |

## Màu

`palettes` đưa màu của app vào màn hình cho từng chế độ (`day`, `sepia`, `night`). Key nào không truyền thì giữ màu riêng của reader.

| Key | Dùng cho |
| --- | --- |
| `bar`, `sheet` | Các thanh, các sheet |
| `fg`, `dim`, `line`, `chip` | Chữ, chữ phụ, đường kẻ, chip |
| `accent`, `onAccent` | Tab đang chọn, nút, link; chữ trên chúng |
| `page` | Vùng quanh và giữa các trang |
| `danger` | Xoá, cảnh báo |
| `track`, `bubble`, `bubbleText` | Thanh minimap, bong bóng của nó và chữ trong bong bóng |

```tsx
const palettes = {
  day: { bar: '#fffdf9', sheet: '#fffdf9', fg: '#231c14', accent: '#a4481f', page: '#e5dac6' },
  night: { bar: '#1c1915', sheet: '#1c1915', fg: '#f3ebdd', accent: '#f0a06a', page: '#0f0d0b' },
};
```

Bản thân trang theo chế độ màu chọn trong sheet View (`pageTheme`). Khi chỉ dùng `PdfReaderView`, hãy dùng `pageTheme` và `colors` (`accent`, `track`, `bubble`, `bubbleText`, `background`).

## Icon

Mỗi icon có một tên (`ReaderIconName`). Thay bất kỳ icon nào bằng một element, một component SVG, một ảnh (ảnh đơn sắc được tô màu) hoặc một hàm nhận `{ size, color, active }`:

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

Với màn hình của riêng bạn, bọc nó trong `ReaderIconsProvider` (nhận cả `fallback` cho mọi icon) và vẽ bằng `useReaderIcons().icon(name, size, color)` hoặc `<ReaderIconView name=... />`.

## Nút riêng của app

| Prop | Ở đâu | Hiện dưới dạng |
| --- | --- | --- |
| `headerActions` | Thanh tiêu đề, trước Search | Một icon |
| `menuItems` | Sheet More, trước Close | Icon, nhãn và một dòng `detail`; sheet đóng trước khi gọi `onPress` |
| `tools` | Thanh dưới của một tab: `tools={{ read: [...], annotate: [...] }}` | Icon và nhãn |
| `renderOverlay` | Trên các trang, dưới các thanh | Bất cứ gì |

```tsx
const share: ReaderAction = {
  key: 'share',
  icon: 'more',                                   // một ReaderIconName, hoặc (size, color) => <Icon />
  label: 'Chia sẻ',
  onPress: (r) => Share.share({ message: `${book.title}, trang ${r.page + 1}` }),
};

<Reader
  headerActions={[share]}
  menuItems={[{ key: 'report', icon: 'error', label: 'Báo lỗi', detail: 'Kèm trang này', onPress: (r) => report(r.docKey, r.page) }]}
  tools={{ read: [{ key: 'dict', icon: 'search', label: 'Từ điển', onPress: (r) => openDictionary(r) }] }}
  renderOverlay={(r) => (r.page === 0 ? <Banner text="Vuốt lên để bắt đầu" /> : null)}
  ...
/>
```

## Hợp đồng ReaderContext

Mỗi `onPress` và `renderOverlay` nhận một `ReaderContext`:

| Trường | |
| --- | --- |
| `page` | Trang ở giữa màn hình, đếm từ 0 |
| `pageCount` | `null` cho tới khi tài liệu mở xong |
| `docKey` | Khoá tài liệu cho `Annotations`, `null` cho tới khi mở xong |
| `section` | `'read'`, `'annotate'` hoặc `'sign'` |
| `view` | `PdfReaderView` bên trong (toàn bộ ref API), hoặc `null` |
| `say(text)` | Một thông báo ngắn ở cuối màn hình |
| `setFullScreen(on)` | Ẩn hoặc hiện các thanh |
| `close()` | Gọi `onClose` |

Quy tắc:

- Giữ `key` ổn định: nó là key của React và là danh tính của nút.
- Action có thể là async; màn hình không chờ nó. Báo kết quả bằng `say`.
- `renderOverlay` được vẽ trên các trang: đặt `pointerEvents="box-none"` nếu nó không nên chiếm các lần chạm dành cho trang.
- Cần nhiều hơn những gì context cho, hãy truyền `viewRef` và gọi thẳng.

## Xoay và toàn màn hình

| Prop | |
| --- | --- |
| `rotation` | `'auto'`, `'portrait'` hoặc `'landscape'`, do app cố định; mục cài đặt Rotation bị ẩn |
| `landscapeFullScreen` | `true` hoặc `false`, do app cố định: khi xoay ngang, các thanh tự ẩn (chạm để hiện lại) |

Không có hai prop này, người đọc tự chọn cả hai trong sheet View (mặc định Auto và bật). Khoá xoay giữ nguyên khi reader đang mở và được thả ra khi đóng.

## Cài đặt

Lựa chọn của người đọc (chế độ màu, bố cục, cỡ chữ, minimap, xoay...) được giữ trên máy bằng `getPreferences` / `setPreferences`.

- `defaults` đặt lựa chọn cho reader mở lần đầu: `defaults={{ theme: 'sepia', mode: 'horizontal' }}`.
- `persist={false}` chỉ giữ lựa chọn trong lần mở này (máy trưng bày, bản xem trước).

## Màn hình riêng quanh PdfReaderView

`PdfReaderView` để cả màn hình cho bạn. Các mảnh mà màn hình có sẵn dùng đều là API công khai:

| Cần | API |
| --- | --- |
| Thanh ẩn đi mà trang không xê dịch | `contentInset={{ top, bottom }}`, và `{ top: 0, bottom: 0 }` khi ẩn; `minimapAutoHide`; `setImmersive(true)` trên Android |
| Chạm để hiện thanh | `onPagePress` (không phải `long`, `tool === 'none'`) |
| Số trang và chương | `onPageChange`, `getOutline()` |
| Tìm kiếm có dòng tiến độ | `searchDocument(ref, query, pageCount, { onProgress, signal })`, `setSearchHits(hits, current)` |
| Thanh công cụ trên chữ đã chọn | `onSelectionChange` (cho biết vị trí neo), `highlightSelection(color)` |
| Ghi chú | `tool="note"`, `onPagePress`, `Annotations.put` |
| Sheet cho link | `onLinkPress`, `analyzeLink`, `checkLink`, `openTarget` |
| Chế độ đọc | `<ReflowReader reader={ref} pageCount={...} />` |
| Nút hoàn tác và làm lại | `Annotations.historyState`, `onHistoryChange`, `undo`, `redo` |

Với bố cục khác xa màn hình có sẵn, hãy chép `src/ui/` vào app và sửa: nó không dùng gì riêng tư.

## Ví dụ với các bộ UI

### NativeWind

Giữ màu trong `tailwind.config.js` và truyền cùng các giá trị cho reader:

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

Dựng palettes một lần cho mỗi theme (`useMemo`), không dựng lại mỗi lần render.

## Danh sách kiểm tra

- `strings`, `palettes`, `features` và các mảng action là hằng hoặc đã memo.
- Chỉ bật `assistant` và `backup` khi server của bạn có các endpoint đó.
- Mỗi action có `key` ổn định và một nhãn (nhãn này cũng là nhãn trợ năng).
- Trên iOS, thanh trạng thái đi qua `useStatusBarOptions` khi các màn hình đến từ react-native-screens.
- Đã thử ở chế độ day, sepia và night, khi xoay ngang, và với cỡ chữ lớn.
