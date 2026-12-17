# Kiến trúc

[English](../en/ARCHITECTURE.md) | **Tiếng Việt**

Liên quan: [Hướng dẫn tích hợp](INTEGRATION.md), [Tuỳ biến UI](CUSTOM-UI.md), [Sách bảo vệ](PROTECTED-BOOKS.md), [Hiệu năng](PERFORMANCE.md)

Sơ đồ: [`docs/diagrams/svg/vi`](../diagrams/svg/vi), sinh bởi [`build.mjs`](../diagrams/build.mjs). Mỗi SVG nhúng mô hình draw.io của nó, nên draw.io mở được để sửa.

`expo-pdf-reader` hiển thị file PDF, URL và sách bảo vệ bằng PDFium trong code native, cho tài liệu cỡ hàng trăm MB. Tài liệu này mô tả cách package được xây dựng và lý do: các tầng, đường đi từ một lần cuộn tới điểm ảnh, byte đến từ đâu, những gì được giữ trên máy, và màn hình đọc có sẵn xây trên đó.

## Mục lục

1. [Các tầng](#1-các-tầng)
2. [Các module](#2-các-module)
3. [Một view native, một luồng render](#3-một-view-native-một-luồng-render)
4. [Từ một lần cuộn tới điểm ảnh](#4-từ-một-lần-cuộn-tới-điểm-ảnh)
5. [Byte đến từ đâu](#5-byte-đến-từ-đâu)
6. [Bố cục và cử chỉ](#6-bố-cục-và-cử-chỉ)
7. [Những gì được vẽ trên trang](#7-những-gì-được-vẽ-trên-trang)
8. [Chữ: chọn, tìm, chế độ đọc](#8-chữ-chọn-tìm-chế-độ-đọc)
9. [Ghi chú, hoàn tác và sao lưu](#9-ghi-chú-hoàn-tác-và-sao-lưu)
10. [Ghi vào PDF: chữ viết tay và chữ ký](#10-ghi-vào-pdf-chữ-viết-tay-và-chữ-ký)
11. [Link](#11-link)
12. [Màn hình có sẵn: `expo-pdf-reader/ui`](#12-màn-hình-có-sẵn-expo-pdf-readerui)
13. [Android và iOS](#13-android-và-ios)
14. [Các phương án đã cân nhắc](#14-các-phương-án-đã-cân-nhắc)
15. [Hạn chế đã biết](#15-hạn-chế-đã-biết)

## 1. Các tầng

![Kiến trúc](../diagrams/svg/vi/1-architecture.svg)

| Tầng | Là gì | Phụ trách |
| --- | --- | --- |
| JavaScript | `src/` | Props, sự kiện và ref API của `PdfReaderView`; các hàm độc lập (`Annotations`, `signPdf`, `secureLogin`...); màn hình có sẵn trong `src/ui` |
| Module native | Kotlin trong `android/`, Swift trong `ios/`, cùng tên file ở hai bên | View, luồng render, nguồn byte và cache, kho ghi chú, ký, client của server bảo mật |
| PDFium | `pdfreader.cpp` (JNI) và `PdfiumBridge.mm` bọc thư viện dựng sẵn | Phân tích, render, chữ, link, widget của form |

Trang không bao giờ đi qua JavaScript: JS đặt props và nhận sự kiện, còn view vẽ các bitmap do luồng render tạo từ PDFium. Cuộn, pinch hay fling đều không tốn lưu lượng qua bridge.

Module được đăng ký một lần với tên `ExpoPdfReader` (`requireNativeModule`, `requireNativeViewManager`). Bốn view dùng chung: reader, `PdfPageImage` (một trang dưới dạng ảnh, chế độ đọc dùng), `PdfCover` và `SignaturePad`.

## 2. Các module

| File native (Android `.kt`, iOS `.swift`) | Trách nhiệm |
| --- | --- |
| `PdfReaderView` | Bố cục, cử chỉ, zoom, vẽ trang và lớp phủ, minimap, chọn chữ, bút. Trên iOS tách thành `PdfReaderView`, `PdfReaderDraw` và `PdfReaderEdit` |
| `PageRenderer` | Luồng render: hàng đợi, độ ưu tiên, cache bitmap, thử lại |
| `ReaderDocument` | Mở một nguồn, cho khoá tài liệu và quyền, giữ thumbnail |
| `RangeSource`, `SealedRangeSource` | Byte cho PDFium: một file, một URL đọc theo đoạn, hoặc chunk niêm phong của sách bảo vệ |
| `TextPage`, `TextSearch`, `TextPatterns` | Ký tự và khung của chúng, chọn chữ, tìm không dấu, email, số điện thoại, ngày trong chữ |
| `PageTargets`, `LinkSafety` | Link, mã in trên trang (ZXing trên Android, Vision trên iOS), và mức an toàn của link |
| `AnnotationStore`, `AnnotationHistory`, `AnnotationSync` | Highlight, ghi chú, nét bút và bookmark trong SQLite; hoàn tác và làm lại; sao lưu |
| `PdfFile`, `PdfUpdate`, `PdfSigner`, `PdfSignatures`, `PdfCrypt` | Đọc PDF lớn từng khối, cập nhật nối tiếp, chữ viết tay và chữ ký PAdES, kiểm tra chữ ký |
| `SecureClient`, `DeviceKeys`, `LicenseVerifier`, `IntegrityCheck` | Client của sách bảo vệ: khoá thiết bị, yêu cầu có chữ ký, giấy phép ([Sách bảo vệ](PROTECTED-BOOKS.md)) |
| `InkLayer`, `SignaturePad`, `SignatureStore` | Viết trên trang, vẽ chữ ký, chữ ký đã lưu (mã hoá) |
| `ReadingPace` | Tự cuộn: người này đọc một trang mất bao lâu |

File JavaScript:

| File | Nội dung |
| --- | --- |
| `src/index.ts` | Các hàm của module, nhóm theo mục đích |
| `src/PdfReaderView.tsx` | View: props, sự kiện, phương thức ref; màu được đổi bằng `processColor` |
| `src/types.ts` | `Annotation`, `PageTarget`, `LinkSafety`, `PdfSignature`, `SignOptions`... |
| `src/search.ts` | `searchDocument`: tìm 8 trang mỗi lần gọi, huỷ được |
| `src/ReflowReader.tsx` | Chế độ đọc: chữ dàn lại, trang scan hiện dưới dạng ảnh |
| `src/icons.tsx` | Tên icon, `ReaderIconsProvider` |
| `src/ui/` | `Reader`, màn hình có sẵn ([mục 12](#12-màn-hình-có-sẵn-expo-pdf-readerui)) |

## 3. Một view native, một luồng render

Cách đơn giản là cho mỗi trang một view riêng, như một `FlatList` ảnh. Với sách nghìn trang, cách đó tạo hàng nghìn view và bitmap, mỗi cái được React Native dàn bố cục, và một cú fling cấp phát nhanh hơn tốc độ giải phóng.

`PdfReaderView` là một view native tự vẽ mọi trang đang thấy (một Canvas trên Android; các layer GPU trên iOS). Vị trí được giữ theo đơn vị nội dung, tức điểm ảnh ở zoom 1, và phần đang thấy được tính bằng nội dung x zoom - cuộn.

PDFium không an toàn khi dùng từ nhiều luồng. Một luồng duy nhất, `pdf-render`, mở, render rồi đóng tài liệu. Mọi việc khác cần tài liệu (chữ, tìm kiếm, mục lục, link, trang gửi cho trợ lý) chạy trên luồng đó dưới dạng tác vụ điều khiển, trước các lượt render. Tầng native còn giữ một khoá đệ quy quanh mọi lời gọi PDFium, nên hai reader trong cùng app không bao giờ gọi PDFium cùng lúc.

## 4. Từ một lần cuộn tới điểm ảnh

![Từ một lần cuộn tới điểm ảnh](../diagrams/svg/vi/2-rendering.svg)

1. `onDraw` vẽ những gì đang có: bitmap của trang, hoặc thumbnail, hoặc khung chờ có số trang. Nó không bao giờ chờ render.
2. Nó báo cho renderer những gì cần, theo thứ tự: tile (chỉ khi zoom quá 1.15 và không có gì đang chuyển động), các trang đang thấy với trang giữa trước, rồi 3 trang sau và 2 trang trước.
3. Mỗi key được đưa vào hàng đợi với độ ưu tiên là vị trí của nó trong danh sách đó. Tác vụ tới đầu hàng đợi sẽ bị bỏ nếu không còn cần, đã có trong cache, hoặc tài liệu đã đóng: một cú fling nhanh không để lại hàng loạt trang đã cuộn qua.
4. PDFium render vào bitmap ARGB_8888, tô trắng trước, kèm widget của form và annotation. Một trang được render theo bề rộng trên màn hình; khi zoom, bitmap trang được kéo giãn cho tới khi tile 512 px tới.
5. Từ Android 8, bitmap được chép sang bitmap `HARDWARE` ngay trên luồng render, bản phần mềm được giải phóng. Việc tải lên GPU được trả ở đây, không phải ở frame đầu tiên của trang trên luồng UI.
6. Bitmap vào cache LRU, và view được vẽ lại.

| Chi tiết | Giá trị | Lý do |
| --- | --- | --- |
| Cỡ tile | 512 px | Chữ sắc ở mọi mức zoom mà không cần một bitmap khổng lồ |
| Độ phân giải tile | Bước 25 % (`floor(zoom x 4) / 4`, tối thiểu 1.25) | Pinch nhẹ vẫn giữ các tile đã có |
| Zoom tối đa | 6 | |
| Cache trang | heap / 8, trong khoảng 24-96 MB; tăng tới 1.25 x lượng cần, tối đa heap / 3 | Tính 4 byte mỗi điểm ảnh, kể cả bitmap hardware |
| Prefetch | Chỉ lấp phần trống của cache | Đẩy trang đang thấy ra để lấy chỗ cho trang chưa thấy làm trang nhấp nháy |
| Thumbnail | JPEG 270 px (chất lượng 72) trên đĩa cho mỗi trang đã render; 16 MB trong RAM dạng RGB_565 | Trang đã thấy một lần hiện ngay khi fling quay lại |
| Lỗi | Thử lại sau 1, 2, 4, 8 s, rồi mỗi 15 s (5 phút sau lỗi 403); `onPageError` một lần; mở lại tài liệu sau 2 lần lỗi không do I/O | Lần đọc lỗi không bao giờ được cache thành trang trắng |

iOS giữ cùng hàng đợi và key. Giới hạn cache theo bộ nhớ vật lý (trong khoảng bộ nhớ / 48 tới bộ nhớ / 16, có chặn), và theme trang được áp lên điểm ảnh trên luồng render, vì layer không có bộ lọc màu.

## 5. Byte đến từ đâu

`PdfSource` là `{ uri }` hoặc `{ bookId }`.

| Nguồn | PDFium lấy byte thế nào |
| --- | --- |
| File (`file://...`) | PDFium tự đọc file (`FPDF_LoadDocument`) |
| URL | `HttpRangeSource`: thăm dò độ dài bằng `Range: bytes=0-0`, rồi đọc chunk 256 KB căn lề, giữ 64 chunk trong RAM (16 MB). Server phải trả lời được yêu cầu theo đoạn |
| Sách bảo vệ | `SealedRangeSource`: chunk niêm phong được tải theo lô có chữ ký, giữ trên đĩa nguyên dạng, giải mã từng chunk trong RAM ([Sách bảo vệ](PROTECTED-BOOKS.md)) |

Với hai nguồn sau, PDFium gọi ngược vào nguồn qua một buffer trực tiếp trỏ vào bộ nhớ của chính nó, nên không có bản sao nào trên heap Java. PDFium chỉ đọc phần cần: mở một cuốn 455 MB tải khoảng 2 MB. Để vậy, khi mở các tài liệu này chỉ đọc kích thước trang đầu, dùng tạm cho mọi trang; kích thước thật được đọc trước vài trang so với chỗ đang đọc (và trước khi một trang render), và khi có trang khác kích thước thì bố cục được dựng lại, giữ nguyên điểm của cùng trang ở giữa màn hình (`ReaderDocument.resolveSizes`, `relayoutKeepingView`). Đọc hết lúc mở sẽ nạp mọi object trang, mà trong một số file chúng nằm rải khắp file.

Mỗi tài liệu có một khoá, dùng cho ghi chú và tiến độ đọc:

| Tài liệu | Khoá | Lý do |
| --- | --- | --- |
| Sách của server | `book:<id>` | |
| File PDF | `pdf:<permanent /ID>` | ID cố định còn nguyên trong bản đã ký và bản có chữ viết tay, nên bản sao giữ được ghi chú |
| PDF không có ID | `file:<sha256(uri)>` | |

## 6. Bố cục và cử chỉ

| Chế độ | Bố cục |
| --- | --- |
| `mode="vertical"` | Trang rộng bằng view, cách nhau 8 dp, cuộn liên tục |
| `mode="vertical"` + `snapToPage` | Mỗi trang một ô cao bằng màn hình, trang vừa khít giữa các inset; vuốt để lật trang |
| `mode="horizontal"` | Mỗi trang một ô rộng bằng view, trang vừa khít; vuốt trái hoặc phải để lật trang |

- `contentInset` chừa chỗ cho thanh của app phía trên trang đầu và dưới trang cuối. Ở chế độ cuộn liên tục, đổi inset sẽ dời vị trí cuộn đúng bằng chừng đó, nên thanh ẩn đi mà trang không xê dịch.
- Zoom: pinch (1 tới 6 quanh các ngón tay); chạm đúp zoom 2.5x tại chỗ chạm, hoặc về 1x; chạm đúp, giữ rồi kéo để zoom bằng một ngón. Chạm đúp chờ 220 ms xem có lần chạm thứ ba (bookmark) không.
- Chế độ lật trang: fling từ 500 px/s lật một trang; thả chậm hơn thì dừng ở trang gần hơn.
- Xoay và đổi kích thước: trước khi dàn lại, view ghi nhớ điểm nào của trang nào đang ở giữa màn hình, rồi đặt lại điểm đó sau khi dàn. Khi đang ở đầu trang, hoặc ở chế độ lật trang, nó giữ cả trang. Có test trên cả hai nền tảng (`RotationTest`, `RotationTests`).
- `pageDirection="rtl"`: trang ngang chạy từ phải sang trái, minimap sang mép trái, ruy băng bookmark sang góc trên bên trái.

## 7. Những gì được vẽ trên trang

Theo thứ tự trên mỗi trang: bitmap trang (hoặc thumbnail), tile, kết quả tìm kiếm, link và mã, annotation, vùng chọn, watermark hiển thị của sách bảo vệ. Trên toàn view: minimap, đồng hồ tự cuộn, và sau cùng là dấu vết ẩn của sách bảo vệ.

| Lớp phủ | Cách làm |
| --- | --- |
| Theme trang | `pageTheme` `day`, `sepia`, `night` bằng ma trận màu trên paint của trang (Android) hoặc trên điểm ảnh (iOS) |
| Minimap | Một thanh 8 dp ở mép phải (mép trái khi RTL, ở dưới khi trang ngang): phần đã đọc, vạch chương, chấm bookmark và ghi chú, vạch kết quả tìm, một con trượt cho phần đang thấy. Khi kéo, nó hiện thẻ có thumbnail của trang, chương và phần đã đọc; đưa ngón tay ra xa thanh 70 dp thì kéo chậm một nửa, 150 dp thì một phần tư. `minimapAutoHide` làm mờ nó sau 1.2 s |
| Ruy băng bookmark | Ở góc trên của trang, chỉ có viền cho tới khi trang được đánh dấu; chạm vào nó hoặc chạm ba lần lên trang để bật tắt |
| Ghi chú | `noteDisplay="icon"`: một tờ giấy nhớ nhỏ ở chỗ đã đặt; `"text"`: một thẻ tối đa 5 dòng |
| Link và mã | Annotation link của PDF; email, số điện thoại, địa chỉ và ngày trong chữ; mã QR và mã vạch tìm thấy trên trang đã render. Chỉ tìm mã khi đứng yên, mỗi lần một trang, và mã vạch thẳng phải đọc giống nhau trên nhiều hàng (dòng chữ dễ bị nhận nhầm thành Codabar, UPC-E và EAN-8, nên các loại này bị bỏ) |
| Nét bút | Một view con riêng (`InkLayer`), nên một nét không vẽ lại trang; đường được chia mỗi 32 điểm |

## 8. Chữ: chọn, tìm, chế độ đọc

PDFium cho từng ký tự và khung của nó. `TextPage` giữ chúng cho 12 trang và dựng từ, dòng, đoạn từ đó.

- Chọn chữ: nhấn giữ chọn một từ; tay cầm có tầm với 28 dp và nhắm cao hơn ngón tay 16 dp. Sao chép theo giấy phép (`canCopy`).
- Tìm kiếm (`searchPages`, bên dưới `searchDocument`): không phân biệt hoa thường; chỉ phân biệt dấu khi câu tìm có dấu, và `đ` là `d`; khoảng trắng và gạch nối cuối dòng gộp thành một dấu cách, nên cụm từ bị ngắt qua hai dòng vẫn tìm được. Tối đa 500 kết quả mỗi trang, 2000 kết quả tổng.
- Chế độ đọc (`ReflowReader`): `getPageBlocks` gom dòng thành đoạn và tiêu đề (dòng to bằng 1.25 x cỡ chữ thân là tiêu đề). Trang được hiện dưới dạng ảnh khi là trang scan (ít hơn 8 ký tự, hoặc ít chữ trên một ảnh phủ nửa trang) hoặc không đọc được (hơn 4 % ký tự lạ: font không có bảng Unicode, hay gặp với font tiếng Việt cũ).
- Trợ lý (`pageForAI`): chữ của trang theo thứ tự đọc, hoặc ảnh JPEG 1100 px với trang scan.

## 9. Ghi chú, hoàn tác và sao lưu

![Ghi chú, hoàn tác và sao lưu](../diagrams/svg/vi/4-annotations.svg)

Annotation (`highlight`, `note`, `ink`, `bookmark`) và tiến độ đọc nằm trong một cơ sở dữ liệu SQLite. Vị trí là tỉ lệ trên trang (0..1), nên đúng trên mọi màn hình và mọi mức zoom.

| Bảng | Nội dung |
| --- | --- |
| `annotations` | id, khoá tài liệu, trang, loại, màu, khung, chữ, ghi chú, nét bút, x, y, tạo lúc, sửa lúc, `deleted` (bia mộ), `dirty` (chưa gửi) |
| `progress` | Mỗi tài liệu: trang, số trang, các trang đã đọc (một bit set) |
| `meta` | Nguồn gốc của các bản sao (đã ký, có chữ viết tay), thời điểm đồng bộ gần nhất theo server và người dùng |

- Mỗi thay đổi là một phiên bản mới có `updatedAt` lớn hơn bản trước. Xoá là ghi một bia mộ.
- Hoàn tác và làm lại: tối đa 200 bước mỗi tài liệu, trong RAM, khi app còn chạy. Hoàn tác ghi lại bản trước đó như một thay đổi mới, nên được đồng bộ như mọi thay đổi khác.
- Sao lưu (`Annotations.sync()`, `POST /v1/annotations/sync`): mỗi lô tối đa 500 mục và 3 MB. Bản ghi sau thắng ở cả hai phía. Các trang đã đọc được gộp theo phép hợp. Khi đồng hồ của máy lệch quá 30 s, server dời thời gian về đồng hồ của mình.
- Backend riêng của bạn: dùng `exportChanges()`, `markExported()` và `importChanges()` thay cho `sync()`.

## 10. Ghi vào PDF: chữ viết tay và chữ ký

Cả hai đều ghi một bản cập nhật nối tiếp vào một bản sao, nên các chữ ký đã có trong file vẫn hợp lệ:

1. File gốc được chép từng khối 256 KB, vừa chép vừa băm, sang `<output>.part`.
2. Các đối tượng mới và một bảng tham chiếu chéo được nối vào cuối: mỗi trang một content stream cho chữ viết tay, hoặc một trường chữ ký với widget và con dấu.
3. Với chữ ký, `/ByteRange` được điền vào, mọi thứ trừ `/Contents` được băm, và CMS (CAdES, SHA-256) được ghi đúng chỗ.
4. File được ghi xuống đĩa rồi đổi tên. Đầy đĩa hay app bị tắt giữa chừng cũng không để lại bản hỏng.

| Giới hạn | Giá trị | Lý do |
| --- | --- | --- |
| Cỡ file | Dưới 2 GB | Chữ ký PDF đếm byte bằng số 32 bit |
| Dung lượng trống | Bản sao + 32 MB | Kiểm tra trước khi bắt đầu |
| File mã hoá | RC4 và AES-128 mở được không cần mật khẩu, nếu chủ file cho phép sửa | Các đối tượng nối thêm được mã hoá bằng chính khoá của file (`PdfCrypt`) |

Bản đã ký là một bước hoàn tác cho tới khi app đánh dấu đã gửi (`markSent`): hoàn tác sẽ xoá bản sao (ghi đè trước) và trả lại chữ viết tay đã ghi vào. `fileOrigin` và `revertFile` làm điều tương tự sau khi app khởi động lại.

Kiểm tra chữ ký (`getSignatures`, `verifyPdf`): các đoạn byte phải phủ cả file trừ chính chữ ký, digest phải khớp, chữ ký phải đúng với chứng thư của người ký, và chuỗi chứng thư được kiểm hai lần, bằng tay và bằng PKIX, hai kết quả phải trùng nhau (riêng bộ dựng chuỗi của Android từng chấp nhận một chứng thư đã bị sửa). Chưa kiểm: thu hồi (OCSP, CRL) và dấu thời gian.

## 11. Link

Mọi link đều qua hai lớp kiểm tra trước khi mở:

- Trên máy, theo hình thức của link (`LinkSafety`, không cần mạng): nguy hiểm với các scheme chạy code hoặc mở file, địa chỉ giấu sau `user@`, trộn bảng chữ cái, trang hiện một tên miền nhưng link trỏ tới tên miền khác, tải app và chương trình; cảnh báo với http, địa chỉ IP trần, punycode, rút gọn link, cổng lạ, tên miền cấp cao hay bị lạm dụng, và tên nhái ngân hàng, ví điện tử, dịch vụ công của Việt Nam. Mỗi lý do có `code` và `params` để dịch.
- Trên server (`checkLink`): danh sách chặn của nhà vận hành, rồi Google Safe Browsing, chỉ gửi tiền tố băm 4 byte.

`openTarget` chỉ mở http, https, mailto và tel; link nguy hiểm chỉ mở khi có `force`; số điện thoại mở trong trình quay số, không bao giờ gọi thẳng.

## 12. Màn hình có sẵn: `expo-pdf-reader/ui`

![Màn hình Reader và các prop](../diagrams/svg/vi/5-reader-ui.svg)

`Reader` là một màn hình đọc đầy đủ, chỉ dùng API công khai: thanh tiêu đề, các tab công cụ (Read, Annotate, Fill & Sign), các sheet (mục lục, cài đặt hiển thị, thêm, chữ ký, link), trợ lý, thông báo có nút hoàn tác. Nó là một entry point riêng (`exports` trong `package.json`) để app chỉ dùng `PdfReaderView` không cần các thư viện của nó (Reanimated, Gesture Handler, `expo-screen-orientation`, `expo-status-bar`).

- `features` tắt từng phần; `strings` thay bất kỳ chữ nào; `headerActions`, `menuItems`, `tools` và `renderOverlay` thêm phần của app; `viewRef` cho `PdfReaderView` bên trong. Xem [Tuỳ biến UI](CUSTOM-UI.md).
- Cài đặt (chế độ màu, bố cục, cỡ chữ, xoay...) được giữ bằng `getPreferences` / `setPreferences`.
- Các thanh nổi trên trang; `contentInset` chừa chỗ cho chúng, nên ẩn thanh (chạm, hoặc xoay ngang) không làm trang xê dịch.
- Sheet giữ nguyên nội dung và kích thước khi đang trượt xuống: một sheet đổi chiều cao lúc đóng từng bị kéo về điểm dừng rồi mới đóng tiếp.

## 13. Android và iOS

| Phần | Android | iOS |
| --- | --- | --- |
| Vẽ | Một Canvas | Layer GPU cho mỗi trang |
| PDFium | JNI, `arm64-v8a` và `x86_64`, nạp dưới tên `libpdfepr.so` (đổi tên để không bao giờ trùng `libpdfium.so` của thư viện khác) | xcframework (máy thật arm64, simulator arm64 và x86_64), iOS 15.1 |
| Mã trên trang | ZXing | Vision |
| Khoá thiết bị | Android Keystore (StrongBox hoặc TEE), key attestation | Secure Enclave (ký), Keychain (mở bọc), App Attest |
| Khoá nội dung | Nhập vào Keystore từ Android 9: không bao giờ nằm trong bộ nhớ của app | Mở bọc trong RAM |
| Chụp màn hình | `FLAG_SECURE` | Bọc reader và các view React Native của nó (`SecureArea`) trong một secure text field, và che màn hình khi đang quay |
| Thanh hệ thống | `setImmersive`, `setNavigationBar` | Chỉ thanh trạng thái (`StatusBar.setHidden`) |
| Chứng thư để ký | Bộ chọn của hệ thống (`KeyChain`) hoặc file .p12 | Identity trong Keychain hoặc file .p12 |

## 14. Các phương án đã cân nhắc

- **Mỗi trang một view trong danh sách**: đơn giản, mỗi trang có thể là một component React. Loại vì sách lớn: hàng nghìn view và bitmap, dàn bố cục mỗi lần cuộn, và không kiểm soát được trang nào render trước.
- **View PDF của nền tảng** (`PdfRenderer` trên Android, PDFKit trên iOS): không cần thêm thư viện. `PdfRenderer` chỉ mở file descriptor (không đọc theo đoạn qua mạng, không giải mã trong RAM), và cả hai không cho cùng cách xử lý chữ, form và chữ ký trên hai nền tảng.
- **`react-native-pdf`** và các wrapper khác: đưa cả file cho view của nền tảng, không hợp với sách không bao giờ được nằm trên đĩa ở dạng chưa mã hoá.
- **PDF.js trong WebView**: một code base, nhưng render bằng JavaScript các bản scan 400 MB quá chậm trên điện thoại tầm trung.
- **Render bằng JavaScript với Skia**: điểm ảnh vẫn phải từ một thư viện PDF native, và mỗi trang phải đi qua JS.

## 15. Hạn chế đã biết

- Phiên bản 0.x: trước 1.0, một bản minor có thể đổi API (ghi ở mục **Breaking** trong [changelog](../../CHANGELOG.md)).
- PDF có mật khẩu mở, in, chú thích và ký được (truyền `password`, hoặc để trình đọc hỏi): phần ghi thêm được mã hoá như phần còn lại của file (RC4, AES-128, AES-256), khoá file suy ra từ mật khẩu người dùng hoặc chủ sở hữu, và tôn trọng quyền do chủ sở hữu đặt. Mật khẩu được coi là ASCII (Latin-1 và UTF-8 trùng nhau ở đó).
- Nguồn URL đọc theo đoạn và chỉ giữ chunk trong RAM, trừ khi đặt `cache` để tải cả file xuống đĩa cho đọc offline (`PdfCache.download` tải trước kèm tiến độ); bản thân các đoạn không được lưu lại. Header truyền qua `headers` trên nguồn.
- Một khoá PDFium cho cả tiến trình: hai reader render lần lượt. Lượt render đã bắt đầu không huỷ được, và tác vụ điều khiển dài (tìm trên nhiều trang) chạy trước các lượt render đang chờ.
- Cache trang chỉ tăng, không giảm khi tài liệu còn mở.
- Sau khi app bị crash, các chunk của sách bảo vệ đã có trên đĩa sẽ bị tải lại (danh sách chunk chỉ được lưu khi đóng).
- Android: chỉ `arm64-v8a` và `x86_64`; không hỗ trợ máy 32 bit.
- Chữ ký: SDK mở ký CAdES-BES (không có dấu thời gian, không nhúng dữ liệu thu hồi); gói đăng ký `signing` thêm dấu thời gian RFC-3161 và nhúng CRL (PAdES-T/LT/LTA). Chưa có dịch vụ ký từ xa (SmartCA, MySign), và khâu kiểm tra vẫn chưa kiểm thu hồi lẫn dấu thời gian.
- Lịch sử hoàn tác nằm trong RAM: mất khi app đóng (bản đã ký vẫn có thể hoàn lại bằng `revertFile`).
- Biểu mẫu: trường AcroForm điền, đọc và xuất qua PDFium trên mọi phiên bản; `exportDocument` ghi bản đã điền của file cục bộ (nguồn streaming hoặc sealed sẽ từ chối). Không hỗ trợ XFA, không chạy JavaScript hay tính toán trong biểu mẫu; ô chữ ký được ký qua API ký, không qua API biểu mẫu.
