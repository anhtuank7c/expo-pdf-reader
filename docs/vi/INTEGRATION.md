# Hướng dẫn tích hợp

[English](../en/INTEGRATION.md) | **Tiếng Việt**

Liên quan: [Tuỳ biến UI](CUSTOM-UI.md), [Kiến trúc](ARCHITECTURE.md), [Sách bảo vệ](PROTECTED-BOOKS.md), [Hiệu năng](PERFORMANCE.md)

Hướng dẫn này thêm reader vào một app Expo: yêu cầu, cách cài, hai cách dùng (chỉ view trang, hoặc màn hình có sẵn), các API chính, kiểm thử và xử lý sự cố.

## Mục lục

- [Yêu cầu](#yêu-cầu)
- [Cài đặt](#cài-đặt)
- [Cấu hình nền tảng](#cấu-hình-nền-tảng)
- [Cách A: màn hình có sẵn](#cách-a-màn-hình-có-sẵn)
- [Cách B: view trang và UI của bạn](#cách-b-view-trang-và-ui-của-bạn)
- [Nguồn tài liệu](#nguồn-tài-liệu)
- [Ref API](#ref-api)
- [Sự kiện](#sự-kiện)
- [Ghi chú và sao lưu](#ghi-chú-và-sao-lưu)
- [Ký](#ký)
- [Sách bảo vệ](#sách-bảo-vệ)
- [Trợ lý](#trợ-lý)
- [Chạy app mẫu và server](#chạy-app-mẫu-và-server)
- [Kiểm thử](#kiểm-thử)
- [Xử lý sự cố](#xử-lý-sự-cố)

## Yêu cầu

| | |
| --- | --- |
| Expo | Development build (`expo run:android`, `expo run:ios`, EAS Build). Expo Go không có module native này |
| Đã thử với | Expo SDK 58, React Native 0.88, React 19.3 (app mẫu) |
| Android | `arm64-v8a` hoặc `x86_64` (điện thoại và máy ảo 64 bit). Bitmap hardware từ Android 8 |
| iOS | 15.1 trở lên |
| Peer dependency | `expo`, `react`, `react-native`, `@expo/vector-icons` (icon mặc định) |
| Cho `expo-pdf-reader/ui` | `react-native-reanimated`, `react-native-gesture-handler`, `expo-screen-orientation`, `expo-status-bar` |
| Windows (build Android) | ninja 1.12 trở lên và bật đường dẫn dài: xem `example/plugins/withShortNativePaths.js` |

## Cài đặt

```bash
npx expo install expo-pdf-reader
```

Package có sẵn PDFium dựng sẵn ([bblanchon/pdfium-binaries](https://github.com/bblanchon/pdfium-binaries), cố định bằng SHA-256): `libpdfium.so` cho `arm64-v8a` và `x86_64`, và `pdfium.xcframework` cho máy iOS thật lẫn simulator. Không phải tải hay build gì thêm ngoài app.

Phát triển chính module này từ một bản clone của repo? PDFium không được commit ở đó: chạy `npm run fetch-pdfium` một lần (trên macOS để có xcframework cho iOS; `npm run fetch-pdfium -- android-arm64 android-x64` nếu chỉ cần Android).

Nếu dùng màn hình có sẵn, cài các thư viện của nó:

```bash
npx expo install react-native-reanimated react-native-gesture-handler expo-screen-orientation expo-status-bar
```

Rồi build app: `npx expo run:android` hoặc `npx expo run:ios`.

## Cấu hình nền tảng

**iOS 15.1.** Đặt deployment target bằng `expo-build-properties`:

```json
{ "expo": { "plugins": [["expo-build-properties", { "ios": { "deploymentTarget": "15.1" } }]] } }
```

hoặc bằng một config plugin nhỏ như `plugins/withIosTarget.js` của app mẫu.

**Build release Android.** Module kèm sẵn luật R8 (`consumerProguardFiles`): chỉ giữ tên `RangeSource.readAt`, hàm PDFium gọi ngược theo tên; phần còn lại, kể cả phần giải mã, bị đổi tên.

**Privacy manifest trên iOS.** Pod có sẵn `PrivacyInfo.xcprivacy` của riêng nó (thời gian của file, đo khoảng thời gian, `UserDefaults`; không theo dõi, không tự thu thập dữ liệu). Những gì app gửi lên server của bạn (đăng nhập, trang cho trợ lý, link cần kiểm tra, ghi chú sao lưu) thì khai trong manifest của app.

**HTTP thường khi phát triển.** Build release từ chối kết nối không mã hoá. App mẫu chỉ cho phép `localhost` (`plugins/withLocalhostCleartext.js`), để nối với server mẫu qua `adb reverse tcp:3100 tcp:3100`. Mọi trường hợp khác dùng HTTPS. Trên iOS, app mẫu chỉ cho HTTP thường tới `localhost` (`NSExceptionDomains`), không cho cả mạng nội bộ (`NSAllowsLocalNetworking`): build development trên iPhone thật mà tải JavaScript từ máy tính qua mạng thì cần bật lại.

**Ký bằng chứng thư trên iOS** không cần cấu hình thêm; trên Android `chooseCertificate()` mở bộ chọn chứng thư đã cài của hệ thống.

## Cách A: màn hình có sẵn

```tsx
import { Reader } from 'expo-pdf-reader/ui';

export default function ReadScreen({ uri, title }: { uri: string; title: string }) {
  const router = useRouter();
  return <Reader title={title} source={{ uri }} onClose={() => router.back()} />;
}
```

Nó có sẵn thanh tiêu đề, các tab công cụ (Read, Annotate, Fill & Sign), tìm kiếm, mục lục, cài đặt hiển thị, chữ ký, kiểm tra link, toàn màn hình và xoay. Mọi phần đều tắt, dịch, đổi màu hay mở rộng được: xem [Tuỳ biến UI](CUSTOM-UI.md).

`Reader` chiếm cả màn hình. Đặt nó trong một màn hình của navigator (hoặc phủ lên UI của bạn bằng `StyleSheet.absoluteFill`), và trên iOS giao thanh trạng thái cho Stack bằng `useStatusBarOptions`:

```tsx
import { useStatusBarOptions } from 'expo-pdf-reader/ui';

const options = useStatusBarOptions(isDark);
<Stack screenOptions={{ ...options }} />
```

## Cách B: view trang và UI của bạn

```tsx
import { PdfReaderView, type PdfReaderViewRef } from 'expo-pdf-reader';

const ref = useRef<PdfReaderViewRef>(null);

<PdfReaderView
  ref={ref}
  style={{ flex: 1 }}
  source={{ uri: 'file:///.../contract.pdf' }}
  mode="vertical"               // "horizontal", hoặc "facing" (hai trang đối nhau); snapToPage để lật từng trang
  pageTheme="day"               // "sepia", "night"
  contentInset={{ top: 100, bottom: 80 }}   // chỗ cho thanh của bạn
  onLoad={(e) => setCount(e.pageCount)}
  onPageChange={(e) => setPage(e.page)}
  onPagePress={() => setBarsShown((v) => !v)}
  onError={(e) => setError(e.message)}
/>
```

Không có prop nào khác, nó là một reader đơn giản có minimap và ruy băng bookmark; `minimap={false}`, `bookmarkCorner={false}` và `detectLinks={false}` làm nó gọn hơn nữa. Trong toàn bộ API, trang được đếm từ 0.

Các prop chính:

| Prop | |
| --- | --- |
| `source` | `{ uri }` (file hoặc URL) hoặc `{ bookId }` (sách bảo vệ) |
| `initialPage` | Trang mở đầu (mặc định là chỗ đọc dở) |
| `mode`, `facingCover`, `snapToPage`, `pageDirection` | Bố cục: dọc, ngang hoặc facing (hai trang đối nhau; `facingCover` giữ trang đầu đứng riêng), lật từng trang, phải sang trái |
| `pageTheme`, `colors`, `labels` | Màu trang, màu của app cho minimap và vùng quanh trang, chữ mà view tự vẽ |
| `contentInset`, `minimapAutoHide`, `keepAwake` | Toàn màn hình: chỗ cho thanh, minimap tự mờ, giữ màn hình sáng |
| `tool`, `inkColor`, `inkWidth`, `signatureEditing` | `none`, `ink` (một ngón viết, hai ngón cuộn), `note`, `place` |
| `noteDisplay`, `minimap`, `bookmarkCorner` | Ghi chú dạng icon hay thẻ; minimap; ruy băng |
| `autoScroll` | Tự đọc theo nhịp của người đọc |
| `detectLinks`, `detectCodes` | Link, số điện thoại, email, ngày trong chữ; mã QR và mã vạch |

## Nguồn tài liệu

| Nguồn | Ghi chú |
| --- | --- |
| `{ uri: 'file://...' }` | File trên máy: `localPdfs()` liệt kê các file trong thư mục của app; `expo-document-picker` cho các file khác (chép vào app) |
| `{ uri: 'https://...' }` | Đọc theo đoạn 256 KB: server phải trả lời yêu cầu `Range` với `Content-Range`. Truyền `headers` cho token hoặc cookie, và `cache` để giữ bản sao cho đọc offline (xem bên dưới) |
| `{ uri: 'content://...' }` | (Android) tài liệu từ Storage Access Framework, "Mở bằng..." hoặc chia sẻ; provider phải cấp mô tả file seek được |
| `{ bookId }` | Sách bảo vệ của server bạn, sau `secureLogin` ([Sách bảo vệ](PROTECTED-BOOKS.md)) |
| `{ base64 }` | Toàn bộ PDF giữ trong bộ nhớ (chỉ byte, không tiền tố `data:`): hóa đơn hay biên nhận trong app, không ghi ra đĩa |
| `{ asset }` | PDF đóng gói bằng `require('./doc.pdf')`, được `expo-asset` giải thành file trước khi mở (thêm `pdf` vào `resolver.assetExts` trong `metro.config.js`) |

Mọi nguồn nhận `password` cho PDF có mật khẩu. Nếu mở mà không có hoặc sai, `onError` kích hoạt với `code: 'password'`; `Reader` có sẵn khi đó hiện ô nhập mật khẩu.

### Cache offline

Mặc định PDF từ xa được đọc theo đoạn HTTP và không giữ lại gì. Đặt `cache` trên nguồn `{ uri }` để giữ cả file trên đĩa cho đọc offline:

```tsx
<PdfReaderView source={{ uri: 'https://example.com/manual.pdf', cache: 'persistent', maxAgeMs: 86_400_000 }} />
```

| Tùy chọn | Ghi chú |
| --- | --- |
| `cache: 'session'` | Giữ bản sao cho lần chạy app này; xóa ở lần mở sau |
| `cache: 'persistent'` | Giữ bản sao qua các lần mở app (loại khỏi backup thiết bị; hệ điều hành vẫn có thể dọn khi thiếu dung lượng) |
| `maxAgeMs` | Kiểm tra lại với server (`ETag` / `Last-Modified`) khi bản sao cũ hơn ngần này. Offline thì dùng bản sao và `onLoad` báo `isStale: true` |
| `cacheKey` | Id ổn định cho URL có chữ ký mà query thay đổi; mặc định là hash của URL và headers |

Khi đặt `cache`, cả file được tải ở lần mở đầu, nên hãy tải tài liệu lớn trước bằng `PdfCache.download` (có báo tiến độ) thay vì tải lúc mở:

```ts
import { PdfCache } from 'expo-pdf-reader';

const controller = new AbortController();
await PdfCache.download(
  { uri: 'https://example.com/manual.pdf', cache: 'persistent' },
  { signal: controller.signal, onProgress: ({ loaded, total }) => setPercent(total ? loaded / total : 0) },
);
// sau đó: PdfCache.evict(source) xóa một bản, PdfCache.clear() xóa tất cả.
```

## Trợ năng

TalkBack và VoiceOver đọc được tài liệu: mỗi trang trên màn hình là một phần tử cho trình đọc màn hình, báo "Trang X trên Y" rồi đến chữ của trang, theo thứ tự tài liệu, và cử chỉ cuộn của trình đọc màn hình chuyển từng trang (VoiceOver báo trang khi đổi). Chạy trên mọi phiên bản Android, không riêng Android 15+.

Đặt `pageAccessibilityLabel` để đổi hoặc bản địa hóa nhãn; `{page}` và `{pageCount}` được điền vào. `Reader` có sẵn truyền nhãn này từ strings của nó, nên dịch strings là dịch luôn nhãn.

```tsx
<PdfReaderView source={{ uri }} pageAccessibilityLabel="Trang {page} trên {pageCount}" />
```

Chữ thay thế (alt text) cho ảnh trong trang không được đưa ra (engine PDF cũng không cung cấp).

## Biểu mẫu

Trình đọc điền trường AcroForm bằng PDFium, trên mọi phiên bản Android và iOS. Đặt `enableFormFilling` và chạm vào một trường để sửa: checkbox hay radio bật/tắt tại chỗ, ô text mở hộp nhập, combo box hay list mở bộ chọn. Mỗi lần sửa trong trình đọc được báo qua `onFormChange({ field })` (thay đổi bằng lệnh thì không). `Reader` có sẵn bật tính năng này qua `forms` (mặc định bật); chạm chỉ điền trường khi đang đọc, không khi đang chú thích hay ký.

```tsx
<PdfReaderView source={{ uri }} enableFormFilling onFormChange={(e) => console.log(e.field.name, e.field.value)} />
```

Đọc và đặt giá trị trường qua ref:

```tsx
const fields = await reader.current.getFormFields();
// [{ name, type: 'text' | 'checkbox' | 'radio' | 'combo' | 'list' | 'signature', value, isChecked?, options?, isRequired, isReadOnly, widgets }]
await reader.current.setFormFieldValues({ fullName: 'An', agree: true, country: 'Việt Nam' });
```

`setFormFieldValues` là tất-cả-hoặc-không: nó từ chối (`invalid-argument` khi trường không tồn tại hoặc giá trị sai kiểu, `not-permitted` khi trường chỉ đọc) mà không thay đổi gì, và không kích hoạt `onFormChange`. Trường text hoặc combo cho sửa nhận chuỗi; checkbox hay radio nhận boolean hoặc giá trị on-state / lựa chọn; combo hay list nhận nhãn lựa chọn.

Ghi một bản đã điền ra file mới (file nguồn không bị đổi, giữ nguyên bảo vệ mật khẩu):

```tsx
const { filePath } = await reader.current.exportDocument();
```

Chỉ với file cục bộ: URL streaming hay sách sealed sẽ từ chối với `not-supported` (`getDocumentInfo().canExport` cho biết). Giá trị bạn điền hay đặt đã nằm trong tài liệu đang mở, nên có thể điền biểu mẫu rồi `signPdf` file đã xuất. Không hỗ trợ: biểu mẫu XFA, JavaScript và tính toán trong biểu mẫu.

## Ref API

| Nhóm | Phương thức |
| --- | --- |
| Điều hướng | `goToPage(page, animated?)`, `getOutline()`, `getDocumentInfo()` |
| Chữ | `searchPages(from, to, query)` (hoặc `searchDocument(ref, query, pageCount, { onProgress, signal })`), `setSearchHits(hits, current)`, `getPageBlocks(page)`, `selectAt`, `clearSelection` |
| Ghi chú | `highlightSelection(color, note?)`, `showAnnotation(id)` |
| Link | `getTargets(page)` |
| Chữ ký | `placeSignature(signature)`, `endSignatureEdit()`, `getSignatures(roots?)` |
| Tự cuộn | `nudgePace(factor)`, `readingPace()` |
| Trợ lý | `pageForAI(page)` (dùng bởi `askAssistant`) |

## Sự kiện

| Sự kiện | Khi nào |
| --- | --- |
| `onLoad` | Tài liệu đã mở: `pageCount`, `page`, `readPages`, `docKey`, `rights`, `signatureCount`, `isFile`, `isStale` (bản cache dùng khi offline), `reader` (cho `PdfPageImage` và `SecureArea`) |
| `onPageChange` | Trang ở giữa màn hình thay đổi |
| `onError`, `onPageError` | Tài liệu không mở được; một trang bị lỗi (tự thử lại) |
| `onPagePress` | Chạm hoặc nhấn giữ trên trang, kèm trang và điểm chạm (0..1) |
| `onSelectionChange` | Chữ được chọn (nội dung, khung, chỗ đặt thanh công cụ, `canCopy`), hoặc bỏ chọn |
| `onAnnotationPress`, `onBookmarkToggle`, `onSignatureEdit` | Chạm vào một dấu; một trang được đánh dấu; chữ ký được di chuyển hoặc xoá |
| `onLinkPress` | Chạm vào link hoặc mã: hãy cho thấy nó dẫn tới đâu trước khi mở (`analyzeLink`, `checkLink`, `openTarget`) |
| `onAutoScroll` | Nhịp và thời gian còn lại của tự cuộn, hoặc lúc kết thúc |

## Ghi chú và sao lưu

```ts
import { Annotations } from 'expo-pdf-reader';

const list = await Annotations.list(docKey);            // docKey lấy từ onLoad
await Annotations.put({ doc: docKey, page: 3, kind: 'note', x: 0.1, y: 0.2, note: 'Đọc lại', color: '#FFD54F' });
await Annotations.toggleBookmark(docKey, 3);
await Annotations.undo(docKey);
const sub = Annotations.onHistoryChange((s) => setCanUndo(s.canUndo));
```

Sao lưu lên server mẫu bằng `Annotations.sync()`, hoặc lên backend của bạn bằng `exportChanges()`, `markExported(ids)` và `importChanges(items)`.

## Ký

```ts
// chữ viết tay vẽ bằng tool="ink", ghi vào một bản sao
await writeInkToPdf(input, output, docKey);

// PAdES bằng chứng thư của hệ thống (bộ chọn của Android) hoặc file .p12
const alias = await chooseCertificate();               // null khi không chọn gì
if (alias) await signPdf(input, output, { page: 0, rect: [0.5, 0.85, 0.92, 0.94], reason: 'Đồng ý', alias, doc: docKey });
// hoặc { pkcs12: '/path/to/id.p12', password } thay cho alias; rect là [trái, trên, phải, dưới] trong 0..1

const signatures = await verifyPdf(output, [vietnamRootPem]);
await markSent(output);                                  // không hoàn tác được nữa
```

Android đọc được file .p12 bảo vệ bằng 3DES, như các CA cấp. OpenSSL 3 mặc định dùng AES, mà Android đời cũ từ chối: hãy xuất với `-keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1`.

Với **PDF có mật khẩu** (RC4, AES-128 hoặc AES-256), truyền mật khẩu mở để chữ ký hay nét vẽ ghi thêm được mã hoá như phần còn lại của file: `signPdf(..., { ..., documentPassword })`, `writeInkToPdf(input, output, docKey, ids, { documentPassword })`, `extendSignature(input, output, { documentPassword })`. `Reader` tự truyền mật khẩu đã mở. Quyền do chủ sở hữu đặt được tôn trọng (file cấm sửa sẽ bị từ chối).

## Gộp file

Gộp nhiều PDF thành một file mới, theo thứ tự, rồi mở hoặc `signPdf` kết quả:

```ts
const { path, pageCount } = await mergePdfs([a, b, c], output);
// mỗi input có thể là một đường dẫn, hoặc { path, password?, pages? }:
await mergePdfs(
  [cover, { path: report, pages: [0, 1, 2] }, { path: locked, password }],
  output,
);
```

Chỉ file cục bộ. File kết quả là PDF thường, không mã hoá; dấu trang, trường biểu mẫu và chú thích của các nguồn không được mang theo. `pages` lấy một phần (đánh số từ 0, theo thứ tự đã cho). Lệnh bị từ chối (không tạo file) khi một nguồn không đọc được, cần mật khẩu, hoặc chỉ số trang vượt ngoài phạm vi.

## Sách bảo vệ

```ts
const login = await secureLogin('https://books.example.com', email, password);
const books = await secureBooks();                     // sách của người dùng đang đăng nhập
<PdfReaderView source={{ bookId: books[0].id }} />
```

`login.offline` là true khi không gọi được server và người dùng gần nhất được đăng nhập ngay trên máy. Xem [Sách bảo vệ](PROTECTED-BOOKS.md) để biết server cần làm gì.

Khi chạy thật, đóng gói sẵn hai khoá trong app:

```ts
await secureLogin('https://books.example.com', email, password, {
  // SHA-256 của một SubjectPublicKeyInfo trong chuỗi chứng thư của server: khoá hiện tại và một khoá dự phòng.
  pins: [CURRENT_PIN, BACKUP_PIN],
  // Giá trị GET /v1/license-key trả về.
  licenseKey: LICENSE_KEY,
});
```

- `pins`: hệ thống vẫn kiểm chứng thư như thường, sau đó chuỗi phải chứa một trong các khoá này. Chứng thư của CA khác, hoặc chứng thư cài thêm trên máy (proxy của công ty, profile của kẻ tấn công), bị từ chối. Hãy ghim khoá của chứng thư trung gian hoặc gốc của CA và luôn có một pin dự phòng; nếu không, khi chứng thư được gia hạn với khoá mới thì mọi app đã cài sẽ không vào được server. Lấy pin bằng `openssl x509 -in cert.pem -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`.
- `licenseKey`: không có nó thì khoá được học từ server ở lần đăng nhập đầu, nên một server giả gặp trước có thể cấp giấy phép của riêng nó.

## Trợ lý

```ts
const answer = await askAssistant({ reader: ref.current!, pages: [page], task: 'summary', title });
```

Lời gọi đi qua server (`POST /v1/ai/ask`), nơi giữ API key. Sách của server cần `allowAI` trong quyền; các trang của nó rời thiết bị để tới model. Hãy hỏi người dùng trước: `Reader` cho biết những gì được gửi và gửi tới đâu, và không gửi gì cho tới khi họ đồng ý (một lần trên mỗi máy). Màn hình tự viết cũng cần làm như vậy. `checkLink` gửi địa chỉ link tới server của bạn: `Reader` hỏi trước lần đầu (Kiểm tra, hoặc Luôn kiểm tra).

## Chạy app mẫu và server

```bash
npm install
npm run fetch-pdfium
npm run setup-demo --workspace server -- book.pdf     # người dùng demo, sách niêm phong, example/.env.local
npm run server                                        # http://127.0.0.1:3100
adb reverse tcp:3100 tcp:3100
npm run android                                       # hoặc: cd example && npx expo run:ios
```

App mẫu là một tủ sách: bìa của các sách niêm phong và các file PDF trên máy; sách mở ra từ chỗ của nó trên kệ vào `Reader`. Deep link điều khiển nó từ máy tính:

| Link | |
| --- | --- |
| `pdfreader://read?book=<id>&page=<n>` | Mở sách niêm phong tại một trang |
| `pdfreader://file?path=<đường dẫn tuyệt đối>&page=<n>` | Mở một file PDF |
| `...&demo=annotate\|verify\|sign\|ink\|links\|...` | Một bài kiểm tra có kịch bản; kết quả gửi về `/bench` của server (`BENCH_LOG=1`). Chỉ khi bật test hook |
| `...&tour=1` | Lật 30 trang tới rồi lùi, để đo frame. Chỉ khi bật test hook |
| `pdfreader://bench?book=...` / `pdfreader://secure?book=...` | Benchmark ([Hiệu năng](PERFORMANCE.md)). Chỉ khi bật test hook |

Test hook (demo, lật trang tự động, benchmark, và gửi kết quả về máy tính) chỉ chạy trong build development, hoặc build có `EXPO_PUBLIC_TEST_HOOKS=1`. Đừng bao giờ phát hành build như vậy: scheme `pdfreader://` là công khai, và demo gửi chữ của trang tới bất cứ thứ gì đang nghe ở `localhost:3100`.

## Kiểm thử

| Cái gì | Cách chạy |
| --- | --- |
| Kiểu | `npm run typecheck` |
| Android, trên máy tính | `cd example/android && ./gradlew :expo-pdf-reader:testDebugUnitTest` (PDF, chữ ký và chứng thư được dựng để tấn công) |
| Android, trên điện thoại hoặc máy ảo | `./gradlew :expo-pdf-reader:connectedDebugAndroidTest` (như trên, thêm giấy phép, nhập khoá, xoay, đồng bộ, bộ nhớ khi quét mã) |
| iOS, trên simulator | `cd example && npx expo prebuild -p ios`, rồi `npm run test:ios -- <simulator id>` |
| Server | `npm test --workspace server` |

Hãy chạy test Android ở cả hai nơi: Android kiểm chứng thư khác với máy tính.

## Xử lý sự cố

| Vấn đề | Nguyên nhân và cách sửa |
| --- | --- |
| `PDFium missing` / `pdfium.xcframework is missing` | Chỉ gặp trong bản clone của repo: chạy `npm run fetch-pdfium` (trên macOS cho iOS). Package trên npm đã có sẵn PDFium |
| Build lỗi với `armeabi-v7a` | Chỉ `arm64-v8a` và `x86_64` được build: đặt `reactNativeArchitectures=arm64-v8a,x86_64` |
| iOS: lỗi deployment target | Đặt iOS 15.1 ([Cấu hình nền tảng](#cấu-hình-nền-tảng)) |
| iOS: `pod install` báo "Could not automatically select an Xcode project" | `npm run test:ios` để lại `PdfReaderTests.xcodeproj` cạnh project của app: tạm dời nó đi khi cài pod |
| `Unable to resolve expo-pdf-reader/ui` | Cài các thư viện của màn hình có sẵn, và dùng Metro đọc được `exports` (mặc định từ SDK 53) |
| URL không mở được | Server không trả lời `Range: bytes=0-0` kèm `Content-Range` |
| Điện thoại không tới được server mẫu | `adb reverse tcp:3100 tcp:3100`, và build cho phép HTTP tới localhost |
| Android từ chối file .p12 | File được bảo vệ bằng AES: xuất lại bằng 3DES ([Ký](#ký)) |
| Chữ ký của CA Việt Nam hiện là không tin cậy | Truyền chứng thư gốc quốc gia cho `getSignatures` / `verifyPdf`. `untrusted` cho biết lý do: `issuer` (không tới gốc tin cậy nào; gốc do người dùng tự cài trên Android không tính), `usage` (chứng thư không dùng để ký, như chứng thư của web server), `sha1` |
