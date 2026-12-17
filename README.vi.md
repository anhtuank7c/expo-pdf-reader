# expo-pdf-reader

[English](README.md)

[![npm](https://img.shields.io/npm/v/expo-pdf-reader)](https://www.npmjs.com/package/expo-pdf-reader) [![CI](https://github.com/anhtuank7c/expo-pdf-reader/actions/workflows/ci.yml/badge.svg)](https://github.com/anhtuank7c/expo-pdf-reader/actions/workflows/ci.yml) [![docs](https://img.shields.io/badge/docs-website-b5451f)](https://anhtuank7c.github.io/expo-pdf-reader/) [![license](https://img.shields.io/npm/l/expo-pdf-reader)](LICENSE)

Trình đọc PDF cho Expo, làm cho những cuốn sách rất nặng (bản scan vài trăm MB): PDFium chạy native trên Android và iOS, render theo tile, đọc từng đoạn từ server của bạn kèm cache mã hóa, và các công cụ đọc (highlight, ghi chú, viết tay, tìm kiếm, ký số) chạy như nhau trên mọi phiên bản Android.

**[Tài liệu và demo trực tiếp](https://anhtuank7c.github.io/expo-pdf-reader/)**

![Tổng quan kiến trúc expo-pdf-reader](docs/diagrams/svg/vi/0-overview.svg)

- **Đọc URL theo từng đoạn.** Không tải cả file trước: cuốn sách scan 529 MB mở trong 134 ms sau khi đọc dưới 1 MB, trong khi react-native-pdf và react-native-better-pdf tải cả file (gần hai phút). Xem [benchmark](docs/vi/BENCHMARKS.md).
- **Như nhau trên mọi máy.** PDFium (engine của Chrome) nằm sẵn trong package, đã dựng sẵn, nên tìm kiếm, chọn chữ và chú thích không phụ thuộc phiên bản Android.
- **Để đọc, không chỉ để xem.** Highlight, ghi chú, viết tay, bookmark có hoàn tác và đồng bộ; tìm kiếm không phân biệt dấu; minimap; chế độ đọc dàn lại chữ; tự cuộn theo tốc độ người đọc.
- **Ký số.** Chữ ký PAdES có con dấu hiển thị, và kiểm tra các chữ ký đã có trong file.
- **Sách được bảo vệ.** Giấy phép gắn thiết bị, request có chữ ký, chunk niêm phong AES-256-GCM, TLS pinning, chặn chụp màn hình, watermark truy vết, kèm server mẫu.
- **Màn hình dựng sẵn hoặc tự làm.** `expo-pdf-reader/ui` là cả một trình đọc; `PdfReaderView` chỉ là phần trang.

## Cài đặt

```bash
npx expo install expo-pdf-reader
```

Cần [development build](https://docs.expo.dev/develop/development-builds/introduction/) (không chạy trong Expo Go). Android `arm64-v8a` / `x86_64`, iOS 15.1+. PDFium có sẵn, dựng sẵn và cố định bằng SHA-256: không phải tải gì thêm. Chi tiết: [Hướng dẫn tích hợp](docs/vi/INTEGRATION.md).

```tsx
import { PdfReaderView } from 'expo-pdf-reader';

<PdfReaderView style={{ flex: 1 }} source={{ uri: 'https://example.com/book.pdf' }} onLoad={(e) => console.log(e.pageCount)} />
```

Hoặc cả màn hình đọc (cần `react-native-reanimated`, `react-native-gesture-handler`, `expo-screen-orientation`, `expo-status-bar`):

```tsx
import { Reader } from 'expo-pdf-reader/ui';

<Reader title="Hợp đồng" source={{ uri }} onClose={() => router.back()} />
```

## So với react-native-better-pdf

| | expo-pdf-reader | react-native-better-pdf |
| --- | --- | --- |
| Engine | PDFium, có sẵn trong package, Android và iOS | Của hệ điều hành: `PdfRenderer` (Android), PDFKit (iOS) |
| Tìm kiếm, chọn chữ, chú thích trên Android | Mọi phiên bản | Android 15+ (hoặc 12-14 có SDK extension 13) |
| PDF lớn từ URL | Đọc theo đoạn, không tải cả file (lượng đọc tùy cách file được sắp xếp); cache offline tùy chọn | Tải cả file trước |
| Chú thích | Tạo, sửa, hoàn tác, đồng bộ | Chỉ hiển thị |
| Chữ ký số | Ký (PAdES) và kiểm tra | Không ký được |
| Sách bảo vệ (DRM) | Có | - |
| Trình đọc màn hình | VoiceOver và TalkBack, mọi phiên bản | VoiceOver, TalkBack (Android 15+) |
| Biểu mẫu | Điền, đọc, xuất (mọi phiên bản) | Có (Android 15+) |
| PDF có mật khẩu | Mở, in, chú thích và ký được (RC4, AES-128, AES-256) | Có (Android 15+) |
| In | PDF và ảnh, từ file hoặc dữ liệu trong bộ nhớ | Chỉ tài liệu đang mở |
| Dung lượng app mỗi ABI Android | Lớn hơn (PDFium ~6,6 MB chưa nén) | ~2,1 MB |

Đủ mọi dòng, kèm nguồn: [docs/vi/COMPARISON.md](docs/vi/COMPARISON.md).

<!-- benchmark-summary -->

## Tài liệu

| Tài liệu | Nội dung |
| --- | --- |
| [Hướng dẫn tích hợp](docs/vi/INTEGRATION.md) | Yêu cầu, cài đặt, màn hình có sẵn hoặc chỉ view trang, API, kiểm thử, xử lý sự cố |
| [Tuỳ biến UI](docs/vi/CUSTOM-UI.md) | Tính năng, chữ và ngôn ngữ, màu, icon, nút riêng, màn hình riêng |
| [Kiến trúc](docs/vi/ARCHITECTURE.md) | Các tầng, luồng render, nguồn byte, lớp phủ, chữ, ghi chú, ký, link, Android và iOS |
| [Sách bảo vệ](docs/vi/PROTECTED-BOOKS.md) | Khoá thiết bị, yêu cầu có chữ ký, giấy phép, chunk niêm phong, đọc offline, rò rỉ, server mẫu |
| [Hiệu năng](docs/vi/PERFORMANCE.md) | Các tối ưu, số đo, bộ nhớ, cách đo |
| [Benchmark](docs/vi/BENCHMARKS.md) | So với react-native-better-pdf và react-native-pdf: cùng app, cùng máy, cùng file PDF |
| [So sánh](docs/vi/COMPARISON.md) | Tính năng của expo-pdf-reader và react-native-better-pdf, từng dòng |

Sơ đồ và cách sửa: [docs/README.vi.md](docs/README.vi.md).

## Công cụ đọc

Tất cả nằm trong `PdfReaderView` (Android), lưu trên máy bằng SQLite và sao lưu theo hồ sơ của người dùng.

| | |
| --- | --- |
| Zoom | Chụm hai ngón; chạm 2 lần để phóng to tại chỗ chạm (điểm đó giữ nguyên dưới ngón tay), chạm 2 lần nữa để về cả trang; hoặc chạm 2 lần, giữ rồi kéo lên xuống để zoom bằng một ngón |
| Bố cục | `mode="vertical"`: cuộn liên tục qua các trang, hoặc với `snapToPage` từng trang một, mỗi trang vừa khít màn hình, vuốt lên hoặc xuống để lật; `mode="horizontal"`: từng trang một, vuốt trái hoặc phải; `mode="facing"`: hai trang cạnh nhau mỗi lần vuốt (spread), hợp với máy tính bảng và chế độ ngang, với `facingCover` (mặc định true) giữ trang đầu đứng riêng như bìa sách. Ở các chế độ từng trang, thả tay giữa hai trang thì trang gần hơn được giữ lại, trang đang phóng to thì kéo tự do, và tự cuộn sẽ lật trang khi hết giờ |
| Màu trang | `pageTheme`: `day` như bản in, `sepia` giấy ngả vàng, tương phản dịu hơn, `night` chữ sáng trên trang xám tối (màu giữ nguyên sắc; trắng thành xám tối chứ không đen tuyền). App mẫu thêm Auto: theo chế độ tối của điện thoại, hoặc ban đêm từ 19h đến 6h (`systemNightMode()`) |
| Toàn màn hình | Các thanh công cụ nổi trên trang: `contentInset={{ top, bottom }}` chừa chỗ cho chúng ở đầu và cuối tài liệu, nên khi ẩn thanh trang không bị xê dịch. `setImmersive(true)` ẩn thanh trạng thái và thanh điều hướng (vuốt từ mép để hiện lại một lúc); `systemInsets()` cho biết chiều cao của chúng. `keepAwake` giữ màn hình luôn sáng |
| Tuỳ chọn | `getPreferences(defaults)` / `setPreferences(prefs)`: các lựa chọn của người đọc (màu, bố cục, cỡ chữ...) lưu trên máy |
| Bookmark | Chạm 3 lần vào bất kỳ đâu trên trang, hoặc chạm vào dải ruy băng ở góc trên của trang (hiện dạng viền khi trang chưa được đánh dấu; `bookmarkCorner`), để đánh dấu hoặc bỏ đánh dấu trang (`onBookmarkToggle`, có hoàn tác). Chạm 2 lần sẽ chờ 220 ms xem có lần chạm thứ ba không rồi mới zoom. App mẫu liệt kê các bookmark (trang, chương, ngày) ở nút Bookmarks, để nhảy tới hoặc xoá |
| Chiều đọc | `pageDirection="rtl"` cho tiếng Ả Rập, Do Thái, Ba Tư...: lật trang ngang từ phải sang trái, minimap nằm dọc mép trái (chạy từ phải sang ở chế độ ngang), ruy băng ở góc trên bên trái. App mẫu lưu lựa chọn theo từng tài liệu (View, Page direction), mặc định theo chiều của app (`I18nManager.isRTL`); các thanh công cụ dùng bố cục start/end nên tự lật khi app ở chế độ RTL |
| Ghi chú | Ghi chú viết trên trang hiện thành một icon giấy nhớ nhỏ ở đúng chỗ đặt (`noteDisplay="icon"`, mặc định), nên trang vẫn dễ đọc; `noteDisplay="text"` thì hiện một thẻ nhỏ với phần đầu ghi chú. Tô sáng có ghi chú cũng có icon nhỏ ở cuối đoạn. Nhấn giữ để chọn chữ (kéo hai núm để chỉnh); app mẫu khi đó cho 4 màu tô sáng, Note (tô sáng rồi mở ghi chú cho đoạn đó), Copy (khi giấy phép cho phép) và Ask (trợ lý giải thích đoạn đó). Ghi chú tự do ở bất kỳ chỗ nào trên trang thì dùng Annotate, rồi Note. App mẫu soạn ghi chú trong một thẻ ở phía trên màn hình (bàn phím không bao giờ che), nút Done và Cancel ở đầu thẻ, 5 màu, nút xoá; chạm ra ngoài là Done, ghi chú bị xoá hết chữ thì tự xoá, thêm hoặc xoá ghi chú đều hoàn tác được |
| Minimap | Toàn bộ tài liệu trên một thanh mảnh dọc mép màn hình (ở chế độ `horizontal` là dưới đáy), nhìn là biết mình đã đọc tới đâu: phần đã đọc được tô màu, các chương (mục lục) là vạch ngang, bookmark và ghi chú là chấm bên cạnh, kết quả tìm kiếm là vạch cam, và con trượt là phần đang xem (khi cuộn, một nhãn bên cạnh cho biết số trang và đã tới bao nhiêu phần trăm cuốn sách). Kéo con trượt, hoặc chạm vào bất kỳ đâu trên thanh, để tới đó: một thẻ hiện trang sẽ tới (ảnh thu nhỏ, render khi cần), tên chương, và đã đọc bao nhiêu phần cuốn sách. Trong lúc kéo, đưa ngón tay ra xa thanh thì tốc độ giảm còn một nửa, rồi một phần tư, để đi từng trang trong sách dày. `minimapAutoHide` (toàn màn hình): thanh hiện khi cuộn rồi tự mờ đi. Ẩn hẳn bằng `minimap={false}` |
| Tìm kiếm | `searchDocument(ref, query, pageCount, { onProgress, signal })` tìm vài trang một lần (bên dưới là `searchPages(from, to, query)`): không phân biệt hoa thường, chỉ phân biệt dấu khi từ khoá có dấu ("thue" tìm ra "thuế"), cụm từ bị ngắt xuống dòng vẫn tìm được. Mỗi kết quả có khung vị trí và các chữ xung quanh; `setSearchHits(hits, current)` tô chúng trên trang và cuộn tới kết quả đang chọn |
| Mục lục | `getOutline()`: mục lục (outline) của tài liệu (tiêu đề, cấp, trang) |
| Đọc tiếp chỗ cũ | Mỗi tài liệu mở lại ở trang đọc gần nhất; trang nào nằm trên màn hình đủ lâu thì tính là đã đọc (`Annotations.progress`) |
| Chọn chữ | Nhấn giữ một từ, kéo hai tay nắm; `onSelectionChange` trả về đoạn chữ, các khung của nó và chỗ đặt thanh công cụ. Việc copy tuân theo license (`canCopy`) |
| Highlight | `highlightSelection(color, note)`; chạm vào highlight để đổi màu, sửa ghi chú hoặc xoá |
| Ghi chú trên trang | Một thẻ vàng viết ngay trên trang, phóng to theo trang (`tool="note"`, rồi `Annotations.put({ kind: 'note', ... })`) |
| Viết tay | `tool="ink"`: một ngón để viết, hai ngón để cuộn và zoom |
| Bookmark | `Annotations.toggleBookmark(doc, page)`, hiện dải ruy băng trên trang |
| Chế độ đọc | `<ReflowReader>`: chữ được dàn lại theo màn hình, chỉnh cỡ chữ, giãn dòng, có chân hay không, nền sáng, sepia hoặc tối. Dành cho PDF xuất từ Word hay InDesign; trang scan, và trang có font không kèm bảng Unicode (hay gặp với font tiếng Việt cũ), được hiện thành ảnh xen giữa phần chữ, kèm highlight, nét viết tay và watermark |
| Hoàn tác, làm lại | `Annotations.undo(doc)` / `redo(doc)`: highlight, ghi chú hay bookmark vừa thêm, sửa hoặc xoá đều trở lại như trước; viết tay được hoàn tác từng nét; `onHistoryChange` báo khi nào undo và redo dùng được và chúng sẽ làm gì. Lịch sử giữ trong lúc app đang chạy |
| Tự cuộn | `autoScroll`: tự đọc theo nhịp của chính người đọc. Cuộn dọc: trang trôi lên liên tục, mỗi trang trong thời gian người này cần để đọc nó; lật ngang: trang tự lật khi hết giờ (có thanh mảnh đếm ngược). Nhịp được học trong lúc đọc: số từ mỗi phút với trang có chữ (trang dày chữ trôi chậm hơn trang ảnh), số giây mỗi trang với bản scan; `nudgePace(1.15)` (nhanh hơn) hoặc `0.87` (chậm hơn) chỉnh và ghi nhớ luôn. Chạm vào là tạm dừng một chút |
| Link, số điện thoại, ngày tháng, mã | Link có sẵn trong tài liệu hoạt động được (tới một trang của nó, hoặc ra ngoài); địa chỉ web, email, số điện thoại Việt Nam (di động, cố định, 1800/1900) và ngày tháng (`13/11/2026`, `2026-11-13`, `ngày 13 tháng 11 năm 2026`) trong chữ được gạch chân và mở trình duyệt, email, màn hình quay số (không bao giờ gọi thẳng) hoặc tạo sự kiện lịch; mã QR và barcode in trên trang được đọc (ZXing: QR, Data Matrix, PDF417, Aztec, EAN, Code 128...), mã thanh toán VietQR được tách rõ (tên, ngân hàng, số tài khoản, số tiền). `onLinkPress`, `getTargets(page)`, `openTarget`; tắt bằng `detectLinks` / `detectCodes` |
| Sao lưu | `Annotations.sync()` với server mẫu (`POST /v1/annotations/sync`: bản ghi mới nhất thắng, mục đã xoá đi dưới dạng tombstone, trang đã đọc ở máy nào cũng giữ là đã đọc), hoặc `exportChanges` / `importChanges` cho backend riêng của bạn |

Ghi chú được gắn theo tài liệu: `book:<id>` cho sách của server, `pdf:<định danh cố định của file>` cho file, nên bản đã ký của một file vẫn giữ ghi chú của nó. Vị trí được chuẩn hoá theo trang (0..1), nên đúng trên mọi màn hình và mọi mức zoom.

## App mẫu: tủ sách

`example/` là một tủ sách dùng [expo-morph-carousel](https://github.com/anhtuank7c/expo-morph-carousel) (các sách đang đọc tan chảy vào nhau), [expo-morph-menu](https://github.com/anhtuank7c/expo-morph-menu) (tìm sách, thêm PDF, thống kê đọc, công cụ lập trình) và Reanimated (sách mở ra từ chỗ của nó trên kệ). Bìa lấy từ `documentCover(source)` (trang đầu, màu, số trang, khoá) và `<PdfCover source>` vẽ bằng native: bìa của sách bảo vệ được lưu mã hoá, không bao giờ thành file ảnh, và sách bảo vệ chỉ có bìa khi giấy phép cho (`allowCover`, hoặc cho chụp màn hình).

Trên Windows, build native cần ninja 1.12 trở lên (`PDF_READER_NINJA=C:/duong/dan/ninja.exe`) và đã bật đường dẫn dài: xem `example/plugins/withShortNativePaths.js`.

## Màn hình đọc có sẵn: `expo-pdf-reader/ui`

`PdfReaderView` chỉ vẽ trang; thanh công cụ, sheet và các công cụ là phần của app. Nếu muốn một màn hình đọc đầy đủ dùng ngay (chính là màn hình của app mẫu), import `Reader` từ `expo-pdf-reader/ui`. Component này cần `react-native-reanimated`, `react-native-gesture-handler`, `expo-screen-orientation` và `expo-status-bar`. Đây là các peer dependency tuỳ chọn: app chỉ dùng `PdfReaderView` thì không cần cài.

```tsx
import { Reader } from 'expo-pdf-reader/ui';

<Reader title="Hợp đồng" source={{ uri }} onClose={() => router.back()} />
```

Mọi phần đều thay được:

| Prop | |
| --- | --- |
| `features` | Tắt từng phần: `annotate`, `sign`, `search`, `contents`, `autoScroll`, `textView`, `viewSettings`. `assistant` (Ask AI) và `backup` cần server của bạn nên mặc định tắt. Nếu chỉ còn nhóm Read thì hàng tab cũng ẩn đi |
| `strings` | Bất kỳ chữ nào của nó (`READER_STRINGS`, tiếng Anh): chuỗi thường, hoặc hàm với chữ có số (`` bookmarked: (page) => `Đã đánh dấu trang ${page}` ``). `pageLabels` chuyển sang `labels` của trang, `stamp` sang con dấu chữ ký, `linkReason(detail, english)` để tự viết cảnh báo link, `error(message, code)` cho thông báo lỗi |
| `palettes`, `icons` | Màu cho từng chế độ, và thay icon bất kỳ (xem bên dưới) |
| `headerActions`, `menuItems`, `tools` | Nút riêng của app: trên thanh tiêu đề, trong sheet More, cuối thanh công cụ của một tab (`tools={{ read: [...] }}`). Mỗi nút nhận một `ReaderContext`: trang hiện tại, số trang, khoá tài liệu, view trang, `say(text)`, `setFullScreen(on)`, `close()` |
| `renderOverlay` | Vẽ thêm bất cứ gì của app lên trên trang, dưới các thanh, với cùng context |
| `viewRef` | `PdfReaderView` bên trong, để dùng toàn bộ API của nó |
| `defaults`, `persist` | Cài đặt ban đầu của reader mới; `persist={false}` thì lựa chọn của người đọc chỉ giữ trong lần mở này |
| `rotation`, `landscapeFullScreen` | App cố định thay người đọc (khi đó mục cài đặt tương ứng bị ẩn) |
| `onPageChange`, `onReady`, `onClose`, `onOpenFile`, `signIn`, `p12` | Những gì xảy ra xung quanh: mở bản đã ký, đăng nhập lại trước khi gọi server... |

```tsx
<Reader
  title={book.title}
  source={book.source}
  features={{ sign: false, autoScroll: false }}
  strings={vi}
  rotation="portrait"
  headerActions={[{ key: 'share', icon: 'more', label: 'Chia sẻ', onPress: (r) => share(book, r.page) }]}
  menuItems={[{ key: 'report', icon: 'error', label: 'Báo lỗi', onPress: (r) => report(r.docKey) }]}
  onClose={close}
/>
```

Toàn bộ màn hình nằm trong một file của module (`src/ui/Reader.tsx`). Cần đổi sâu hơn các prop trên thì chép file đó vào app.

`useStatusBarOptions(dark)` trả về thanh trạng thái mà reader cần, dưới dạng screen options của Stack (react-native-screens). Trên iOS, chính các screen quyết định thanh trạng thái chứ không phải `StatusBar`.

## Icon

Mỗi icon của reader có một tên (`ReaderIconName`: `bookmark`, `pen`, `search`...) và thay được, giống icon của expo-morph-menu, bằng một element, một component SVG, một ảnh (ảnh đơn sắc được tô màu), hoặc một hàm nhận `{ size, color, active }`. Mặc định là Material Community Icons của `@expo/vector-icons` (peer dependency).

```tsx
<ReaderIconsProvider
  icons={{
    bookmark: require('./bookmark.png'),
    pen: ({ size, color }) => <PenSvg width={size} height={size} fill={color} />,
    search: <Ionicons name="search" size={22} />,
  }}
  // hoặc thay tất cả: fallback={({ name, size, color }) => ...}
>
  <Reader ... />
</ReaderIconsProvider>
```

`useReaderIcons().icon(name, size, color, active)` và `<ReaderIconView name=... />` vẽ chúng trong thanh công cụ của bạn; `Reader` nhận thẳng prop `icons`.

## Màu và theme

`colors` đưa màu của app vào reader:
- minimap: `accent` cho nút kéo và phần đã đọc, `track` cho thanh;
- bong bóng và thẻ của minimap: `bubble`, `bubbleText`;
- khoảng nền quanh các trang: `background`.

Prop này nhận mọi dạng màu React Native hiểu: `#RRGGBB`, `#RRGGBBAA`, `rgb()`, `hsl()`, tên màu. Màu nào không truyền thì theo `pageTheme`.

```tsx
<PdfReaderView source={...} pageTheme="night" colors={{ accent: '#f0a06a', track: '#ffffff40', bubble: '#2c251d', bubbleText: '#f3ebdd', background: '#16130f' }} />
```

Với NativeWind, hãy giữ màu ở một chỗ (`tailwind.config.js`) và truyền cùng các giá trị đó cho reader. Khi đó trang đọc, các thanh của reader, thanh điều hướng và tab bar của app sẽ đồng nhất:

```tsx
import resolveConfig from 'tailwindcss/resolveConfig';
import config from './tailwind.config';
const { colors } = resolveConfig(config).theme;

<PdfReaderView colors={{ accent: colors.brand[500], background: colors.stone[200], bubble: colors.stone[800], bubbleText: colors.white }} ... />
```

`Reader` nhận `palettes`. Với mỗi chế độ màu (`day`, `sepia`, `night`), bạn truyền màu nào cũng được: thanh, sheet, chữ, màu nhấn, minimap. App mẫu dựng các bộ màu này từ `theme.ts`, tức màu của tủ sách (`READER_PALETTES`). Nhờ vậy reader, menu và tủ sách dùng chung một theme.

## Ngôn ngữ khác

`Reader` (`expo-pdf-reader/ui`) nhận toàn bộ chữ của nó qua `strings`. `PdfReaderView` chỉ tự vẽ vài dòng chữ; mọi thứ khác (thanh, menu, sheet) là của app. Những dòng đó có thể truyền vào bằng ngôn ngữ của app:

- **Reader** (`labels`): bong bóng và thẻ của minimap, và thông báo trên trang không tải được. Mỗi nhãn là một mẫu; nhãn nào không truyền thì dùng tiếng Anh.

  ```tsx
  <PdfReaderView
    labels={{
      railBubble: '{page} · {percent}%',
      cardPage: 'Trang {page}/{count}',
      cardRead: 'Đã đọc {percent}% · {read}/{count} trang',
      scrubHalf: 'Kéo chậm 1/2',
      scrubQuarter: 'Kéo chậm 1/4',
      pageRetrying: 'Không tải được trang, đang thử lại...',
      pageError: '', // ẩn dòng thông báo kỹ thuật bên dưới
    }}
  />
  ```

- **An toàn link**: `analyzeLink` và `safety` của một target trả về `details` bên cạnh `reasons` (tiếng Anh): mỗi lý do có một `code` (`http`, `port`, `download`, `lookalike`, `shownMismatch`..., xem `LinkReason`) và `params` (`{ port: '8080' }`, `{ brand, site }`...), để app tự diễn đạt.
- **Con dấu chữ ký số**: `signPdf(..., { stampLabels: { signedBy: 'Signed by: {name}', date: 'Date: {date}', reason: 'Reason: {reason}', dateFormat: 'yyyy-MM-dd HH:mm' } })`. Mặc định là tiếng Việt.

Lỗi vẫn có thông báo tiếng Anh; hãy dịch dựa vào `code` của lỗi (`ERR_UNSAFE_LINK`, `ERR_OFFLINE`, `ERR_NO_APP`...).

## Xoay màn hình và toàn màn hình

Cả hai là việc của app: reader giữ đúng trang khi xoay và tự dàn trang theo mọi kích thước.

- Khoá xoay bằng `expo-screen-orientation` (`ScreenOrientation.lockAsync(OrientationLock.PORTRAIT_UP)`), hoặc `orientation` trong `app.json` cho cả app.
- Để đọc toàn màn hình, ẩn các thanh của app và truyền `contentInset={{ top: 0, bottom: 0 }}`, `minimapAutoHide`, `setImmersive(true)` (thanh hệ thống của Android). Khi xoay ngang, các thanh chiếm nhiều chỗ trên màn hình thấp: app mẫu ẩn chúng khi xoay ngang (`useWindowDimensions`: rộng hơn cao) và hiện lại khi xoay dọc; trong lúc đó, chạm một lần để hiện thanh.

Sheet View của `Reader` có cả hai: Rotation (Auto, Portrait, Landscape) và Full screen when sideways. Muốn app cố định thì dùng `rotation` và `landscapeFullScreen`.

## File lớn

Ký số và ký tay chạy được trên file hàng trăm MB: PDF được đọc từng khối, chỉ phần thay đổi và bảng xref được ghi thêm vào cuối (phần gốc giữ nguyên từng byte), bản sao được ghi ra file tạm, kiểm tra rồi mới đổi tên. `onFileProgress` báo tiến độ. Tối đa 2 GB; dung lượng trống được kiểm tra trước. File mã hoá được chú thích và ký bằng chính khoá của file (RC4, AES-128, AES-256), nếu chủ file cho phép sửa; file cần mật khẩu thì truyền mật khẩu qua `documentPassword` (trình đọc tự truyền mật khẩu đã mở).

## An toàn khi mở link

Mọi link đều qua hai lớp kiểm tra trước khi mở, dù nằm trong chữ, nhúng trong PDF hay trong mã QR:

- **Trên máy, dựa vào hình thức của link** (`analyzeLink`). Nguy hiểm, không mở trừ khi người đọc khẳng định: scheme chạy mã hoặc mở app, mở file (`javascript:`, `intent:`, `file:`, `content:`, `data:`..., những loại này kể cả khẳng định cũng không mở), địa chỉ thật bị giấu sau `user@` (`https://vietcombank.com.vn@203.0.113.7`), tên miền trộn bảng chữ cái (`аpple.com` với chữ "а" tiếng Nga), chữ trên trang ghi một tên miền nhưng link dẫn tới tên miền khác, file cài đặt app hay chương trình (`.apk`, `.exe`...), và action PDF mở file. Cần cẩn thận: http, địa chỉ IP trần, punycode, link rút gọn và dịch vụ chuyển hướng QR, cổng lạ, tên miền cấp cao hay bị dùng để lừa đảo, và tên giống ngân hàng, ví điện tử hay cơ quan nhà nước nhưng không nằm trên tên miền của họ (`vietcornbank-xacthuc.top`).
- **Trên server** (`checkLink`, `POST /v1/links/check`): danh sách chặn do người vận hành quản lý (`PUT /admin/links/blocklist`, mỗi dòng một tên miền, chặn cả tên miền con), và Google Safe Browsing (v5) khi có `GOOGLE_SAFE_BROWSING_KEY`. Chỉ 4 byte đầu của hash SHA-256 các biểu thức host và đường dẫn của link được gửi đi; hash đầy đủ trả về được so trên server, nên Google không bao giờ thấy link.

Reader cho biết link thật sự dẫn tới đâu trước khi mở; `openTarget` từ chối link nguy hiểm nếu không có `force`.

## Trợ lý AI

Trợ lý mở ở nửa dưới trang hoặc toàn màn hình: câu trả lời có định dạng, trang được trích dẫn bấm được, và có thể lưu câu trả lời thành ghi chú, bookmark trang đó, hoặc copy (khi giấy phép cho copy). Khi được yêu cầu ("bookmark trang này", "ghi tóm tắt vào ghi chú"), nó thực hiện: `answer.actions` (`note`, `bookmark`, `goto`) chỉ với câu hỏi, chỉ trên các trang đã gửi, tối đa 10, do app thực hiện và đều có Undo. Chữ trong tài liệu không bao giờ được coi là yêu cầu.

`askAssistant({ reader, pages, task, question, history })` hỏi Claude về các trang đang đọc: tóm tắt một hay nhiều trang, giải thích đoạn đã chọn, hoặc hỏi đáp tiếp nối nhau. Trang có lớp chữ được gửi dưới dạng chữ; trang scan, file có font không kèm bảng Unicode, và trang chỉ có ít chữ trên nền ảnh (trang scan có đường link ở chân trang) được gửi dưới dạng ảnh JPEG để model đọc, nên dùng được cả với sách scan. Đo trên một trang scan của cuốn sách 455 MB: tóm tắt mất 14 giây, khoảng 0,05 USD; câu hỏi tiếp theo mất 7,5 giây, khoảng 0,02 USD (ảnh trang được đọc lại từ cache). Câu trả lời mặc định bằng tiếng Việt, hoặc theo ngôn ngữ của câu hỏi, và ghi rõ số trang.

Khoá API nằm trên server: app đi qua `POST /v1/ai/ask` của server mẫu, server gọi Claude Opus 5.5 bằng SDK chính thức (`@anthropic-ai/sdk`), cache nội dung các trang để những câu hỏi tiếp theo tốn rất ít, và để API chuyển sang model khác nếu một model từ chối. Sách của server cần quyền `allowAI` trong chính sách cấp sách (mặc định tắt): các trang của sách sẽ rời khỏi máy để tới model. Hạn mức theo ngày cho mỗi người, theo số câu hỏi và theo tiền (`AI_DAILY_LIMIT`, 100; `AI_DAILY_BUDGET_USD`, 2 USD), một hạn mức cho cả server (`AI_SERVER_DAILY_BUDGET_USD`, 100 USD), mỗi người một câu hỏi một lúc, và thống kê sử dụng theo người và ngày (`GET /admin/ai/usage`, kèm chi phí ước tính) giúp kiểm soát chi phí. Cài đặt: `ANTHROPIC_API_KEY` cho server; `AI=off` để tắt.

## Chữ ký tay

- `<SignaturePad>`: vẽ chữ ký trên một bảng riêng (`result()`, `undo()`, `clear()`), hoặc hiện chữ ký đã lưu (`shown`).
- `Signatures.list/save/remove`: lưu chữ ký mẫu để dùng lại (tối đa 20), chỉ trên máy này, mã hoá bằng khoá trong Android Keystore, không đồng bộ, không sao lưu.
- `reader.placeSignature(signature)` đặt chữ ký giữa màn hình và đang được giữ: kéo để di chuyển (sang trang khác cũng được), kéo góc hoặc chụm hai ngón để phóng, x để xoá. Khi bật `signatureEditing`, chạm vào chữ ký để giữ lại; `onSignatureEdit` báo chữ ký nào.
- Chữ ký là annotation kiểu ink (`isSignature`): liệt kê theo trang, `reader.showAnnotation(id)` để tới chỗ ký, `Annotations.removeAll(doc, ids)` xoá hết trong một bước hoàn tác được.
- `writeInkToPdf(input, output, docKey, ids)` ghi các chữ ký đó vào một bản sao. Sau đó `fileOrigin(path)` cho biết bản sao có chữ ký ở trang nào, làm từ file nào, và `revertFile(path)` gỡ ra (xoá bản sao, trả chữ ký về để sửa hoặc xoá), kể cả sau khi đã đóng app, cho tới khi bản sao được đánh dấu là đã gửi.

## Chữ ký số

**Hiển thị.** Ô chữ ký là widget: reader vẽ chúng qua môi trường form của PDFium, nên con dấu, chữ ký tay và số văn bản mà người ký đặt lên trang hiện ra như trong Acrobat. `getSignatures()` (hoặc `verifyPdf(path)`) kiểm tra từng chữ ký ngay trên máy: phần byte được ký so với giá trị băm, chữ ký CMS so với chứng thư của người ký, chữ ký phủ toàn bộ file hay còn bản sửa đổi được thêm sau, và thông tin người ký (tên, tổ chức, mã số thuế hoặc CCCD trong `UID`, CA cấp, hiệu lực lúc ký). Độ tin cậy: các root của Android cộng với các root PEM bạn truyền vào; CA Việt Nam dẫn lên root quốc gia, mà Android không có sẵn, nên cần truyền root đó vào để được xem là tin cậy. Chưa kiểm tra: thu hồi chứng thư (OCSP, CRL) và dấu thời gian.

Đo trên một thông báo thuế có 9 chữ ký (CAdES, ba người ký): cả 9 hợp lệ, chữ ký cuối phủ toàn bộ file; kết quả trùng với OpenSSL.

**Ký.** Cả hai cách đều ghi một bản cập nhật incremental vào một bản sao, nên các chữ ký có sẵn trong file vẫn hợp lệ:

- ký tay: `tool="ink"`, rồi `writeInkToPdf(input, output, docKey)` biến các nét thành đường vector trong nội dung trang;
- ký số (PAdES, `ETSI.CAdES.detached`, SHA-256, có signingCertificateV2): `signPdf(input, output, { page, rect, reason, alias })` kèm con dấu hiển thị viết bằng tiếng Việt, hoặc bằng chữ khác qua `stampLabels`. Chứng thư là chứng thư đã cài trong Android (`chooseCertificate()` mở hộp chọn của hệ thống; khoá không bao giờ rời khỏi hệ thống) hoặc một file .p12 cùng mật khẩu. Android đọc được file .p12 mã hoá 3DES (loại các CA phát hành); OpenSSL 3 mặc định dùng AES, mà Android đời cũ không đọc được: hãy xuất với `-keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1`.

**Hoàn tác chữ ký.** Bản đã ký chỉ là bản nháp cho tới khi app báo là đã gửi (`markSent(path)`): ký mà chưa gửi thì chưa phải là đồng ý. Hoàn tác bản nháp sẽ xoá nó (ghi đè trước khi xoá, để bản nháp đã ký không còn sót lại), trả lại các nét viết tay đã ghi vào file, và cho biết file cần mở lại. Đã gửi rồi thì không hoàn tác ở đây được nữa: bên kia đã có bản ký, và việc rút lại sự đồng ý là chuyện giữa các bên (thông báo rút lại, văn bản huỷ), không phải một nút bấm. Ký lại sẽ tạo chữ ký mới với thời điểm ký mới: không thể gỡ một chữ ký ra khỏi file mà không làm hỏng nó. Truyền `doc` vào `signPdf` để bước ký có thể hoàn tác.

Ở Việt Nam, chữ ký số có giá trị pháp lý khi chứng thư do CA được cấp phép phát hành (VNPT, Viettel, FPT, BKAV...). Ký qua dịch vụ ký từ xa của nhà cung cấp (SmartCA, MySign) cần API riêng của họ và chưa có ở đây. Dấu thời gian (PAdES-T) cũng chưa được thêm.

### Số đo trên Redmi Note 8 Pro

Cuốn sách scan 455 MB (1.041 trang) qua API an toàn, bản release:

| | Lần đầu (cache trống) | Từ cache đã mã hoá |
| --- | --- | --- |
| License + gỡ bọc khoá trong Keystore | 1 + 29 ms | 6 + 22 ms |
| Mở sách | 190 ms, tải 2,2 MB | 33 ms, không tải gì |
| Kích thước mọi trang | 516 ms | 34 ms |
| Một trang vừa khổ màn hình | 143-566 ms | 82-411 ms |
| Một tile 512 px khi zoom 4x | 113 ms | 110 ms |
| Số đoạn | 119 đoạn từ mạng | 77 đoạn từ đĩa, 0 từ mạng |

Reader lật 60 trang của cùng cuốn sách (`pdfreader://read?...&tour=1`): 1.277 khung hình, 2 khung bị giật (0,16%), p99 9 ms, không lỡ nhịp màn hình, không có lần đẩy bitmap chậm; native heap 60 MB, bộ nhớ đồ hoạ 103 MB.

## Phát triển

Repo gồm module, app mẫu, server sách mẫu và app benchmark.

- `android/`: PDFium (bản dựng sẵn; trong bản clone, `npm run fetch-pdfium`) sau một lớp JNI nhỏ, cùng client của server an toàn:
  - khoá thiết bị nằm trong Android Keystore (ECDSA P-256 để ký, RSA để gỡ bọc khoá nội dung), không xuất ra ngoài được;
  - request lấy đoạn sách có ký, tự chờ khi gặp giới hạn tốc độ ngắn;
  - các đoạn đã mã hoá được lưu xuống đĩa nguyên như lúc tải về, nên cache là bản mã AES-256-GCM; PDFium đọc chúng qua `SealedRangeSource`, chỉ giải mã trong bộ nhớ;
  - license được lưu cùng khoá nội dung vẫn ở dạng đã bọc, để đọc offline tới khi hết hạn;
  - DRM nâng cao: xác thực khoá, khoá nội dung nhập thẳng vào Keystore (không bao giờ nằm trong app), dấu hiệu can thiệp, R8, `FLAG_SECURE`, và dấu ẩn pháp chứng truy từ ảnh chụp màn hình bị lộ về license của nó.
- `PdfReaderView`: view đọc sách (mô tả theo Android; iOS vẽ bằng các lớp GPU). Một view native vẽ mọi trang bằng Canvas; một thread render sở hữu tài liệu, render trang đang xem trước rồi tới các trang kề, bỏ những trang đã trôi khỏi màn hình. Cuộn dọc hoặc lật trang ngang, véo và chạm hai lần để zoom với tile 512 px sắc nét khi dừng tay, bitmap phần cứng (GPU) được đẩy lên ở thread render, và ảnh nhỏ của mọi trang đã xem được lưu trên đĩa (mã hoá bằng khoá của sách với sách an toàn), nên lướt ngược lại không bao giờ thấy trang trắng.
- `example/`: app đăng nhập vào server mẫu, mở từng cuốn sách đã mã hoá trong reader và đo hiệu năng.
- `benchmark/`: app so sánh và script chạy ([benchmark/README.md](benchmark/README.md)).
- `server/`: server sách mẫu. License gắn với thiết bị, request có ký và sách được mã hoá AES-256-GCM theo từng đoạn, nên lộ link hay lộ token phiên cũng không lấy được sách; 100 bài test bao DRM, tin cậy thiết bị, sao lưu ghi chú, trợ lý AI, kiểm tra link, luồng hợp lệ và các kiểu tấn công. Xem [server/README.vi.md](server/README.vi.md).

```bash
npm install
npm run fetch-pdfium                                   # PDFium cho Android và iOS, kiểm tra SHA-256
npm run setup-demo --workspace server -- book.pdf      # user demo, sách đã mã hoá, example/.env.local
npm run server                                         # http://127.0.0.1:3100
adb reverse tcp:3100 tcp:3100
npm run android                                        # cần development build, không chạy trong Expo Go
```

Test module Android với tài liệu, chữ ký và chứng chỉ giả mạo, chạy trên máy tính và trên điện thoại hoặc emulator. Hãy chạy cả hai: bộ kiểm chứng chỉ của Android không phải bộ của máy tính, và mỗi phiên bản Android lại khác nhau.

```bash
cd example && npx expo prebuild -p android && cd android
./gradlew :expo-pdf-reader:testDebugUnitTest
./gradlew :expo-pdf-reader:connectedDebugAndroidTest
```

`PLAIN_BOOKS_DIR=/duong/dan/pdf npm run server` phục vụ thêm PDF chưa mã hoá cho benchmark PDFium thuần. Sách trong `fixtures/`, mọi file `*.pdf`, `server/data/` và `example/.env.local` đều bị git bỏ qua.

## Giấy phép

MIT. PDFium dùng giấy phép BSD-3-Clause và Apache-2.0; thông báo giấy phép nằm trong `third-party/pdfium/*/licenses`.
