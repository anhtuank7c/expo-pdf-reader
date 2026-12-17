# expo-pdf-reader và react-native-better-pdf

[English](../en/COMPARISON.md) | **Tiếng Việt**

Liên quan: [Benchmark](BENCHMARKS.md), [Kiến trúc](ARCHITECTURE.md), [Hướng dẫn tích hợp](INTEGRATION.md)

Cả hai đều là trình xem PDF native cho React Native, không có JavaScript trên đường render. Hai bên chọn engine ngược nhau, và phần lớn khác biệt đến từ đó:

- **react-native-better-pdf** dùng engine PDF có sẵn của hệ điều hành: `PdfRenderer` trên Android, PDFKit trên iOS. Không phải đóng gói gì thêm, thư viện nhỏ, và có được gì là tùy nền tảng, mà trên Android thì tùy phiên bản Android.
- **expo-pdf-reader** mang theo engine riêng là PDFium (engine của Chrome) trên cả hai nền tảng. App lớn hơn, đổi lại tính năng như nhau trên mọi Android từ 7 trở lên và trên iOS 15.1+, cộng thêm những việc engine của hệ điều hành không làm được: đọc file theo từng đoạn trong lúc đang tải, giải mã trong bộ nhớ, sửa chú thích, ký số.

Thông tin về react-native-better-pdf lấy từ README và thư mục `docs/` của họ (phiên bản 1.3.1, đọc ngày 16/12/2026). Nếu có chỗ sai, mời mở issue.

## Tính năng

| | expo-pdf-reader 0.2 | react-native-better-pdf 1.3 |
| --- | --- | --- |
| **Engine** | PDFium trên Android và iOS, có sẵn trong package | `PdfRenderer` của Android, PDFKit của iOS |
| **Tính năng theo phiên bản Android** | Như nhau trên mọi phiên bản | Tìm kiếm, chọn chữ, mật khẩu, hiển thị highlight/ghi chú cần Android 15+ (hoặc 12-14 có SDK extension 13) |
| **Nền tảng** | Android 7+ (`arm64-v8a`, `x86_64`), iOS 15.1+ | Android 7+ (`minSdk 24`), iOS 15.1+ |
| **React Native** | Expo module, development build (`expo run`, EAS) | Nitro Views, chỉ New Architecture, React Native 0.83+ |
| **Dung lượng app** | PDFium: 6,6 MB (`arm64-v8a`) / 6,9 MB (`x86_64`) chưa nén mỗi ABI, cộng phần module | ~2,1 MB mỗi ABI trên Android, 526 KB trên iOS (số của họ) |
| **Nguồn** | File, URL `http(s)` đọc bằng request `Range`, dữ liệu trong bộ nhớ (`{ base64 }`), asset đóng gói (`require()`), (Android) `content://`, sách niêm phong từ server của bạn | File, `http(s)` (tải cả file, `GET`), asset đóng gói, `content://`, base64, nhiều file ghép làm một |
| **Mở PDF lớn từ mạng** | Đọc theo đoạn, không tải cả file: sách scan 529 MB mở trong 134 ms, đọc dưới 1 MB, bất kể cách file được sắp xếp ([Benchmark](BENCHMARKS.md)) | Sau khi tải xong cả file (sách 529 MB: ~111 s) |
| **Cache** | Cache đĩa tùy chọn cho toàn bộ PDF từ xa, theo phiên hoặc lâu dài, kiểm tra lại bằng `ETag` / `Last-Modified`, dùng bản cũ khi offline kèm `isStale`, tải trước kèm tiến độ (`PdfCache.download`); cache đĩa mã hóa theo đoạn cho sách bảo vệ; mặc định URL thường đọc theo đoạn và không giữ gì | Bản tải về theo phiên hoặc lâu dài, kiểm tra lại bằng `ETag` / `Last-Modified`, dùng bản cũ khi offline |
| **Bố cục** | Cuộn dọc liên tục, từng trang (dọc hoặc ngang), hai trang đối nhau (dạng spread, có hoặc không có bìa đứng riêng), phải sang trái | Dọc, ngang, theo trang, phải sang trái, một trang, hai trang đối nhau |
| **Phóng to** | Chụm, chạm đúp, phóng bằng một ngón; tile 512 px, nét ở 6x | Chụm, chạm đúp, `minScale`/`maxScale` |
| **Màu trang** | Ngày, sepia, đêm (giữ sắc màu) | Tối (đảo độ sáng, giữ sắc màu) |
| **Chọn chữ** | Có, tay kéo, sao chép (theo giấy phép của sách) | Có (Android 15+) |
| **Tìm kiếm** | Không phân biệt dấu ("thue" ra "thuế"), cụm từ qua dòng, trả dần, hủy được, kết quả hiện trên minimap | Tìm, kế tiếp/trước, màu highlight (Android 15+) |
| **Mục lục** | Có | Có |
| **Chú thích** | Tạo và sửa highlight, ghi chú, viết tay, bookmark; hoàn tác/làm lại; lưu SQLite; đồng bộ với server của bạn hoặc xuất ra | Chỉ hiển thị (Android: highlight, ghi chú, free text từ 15+; không bao giờ có viết tay, hình, gạch chân); chưa có sửa |
| **Biểu mẫu** | Điền, đọc và xuất trường AcroForm (checkbox, radio, text, lựa chọn), mọi phiên bản; không chạy JavaScript, không XFA | Điền, đọc, xuất (Android 15+ hoặc SDK ext 13); không chạy JavaScript, không XFA |
| **PDF có mật khẩu** | Mở, in, chú thích và ký được (RC4, AES-128, AES-256), trình đọc hỏi mật khẩu | Có (Android 15+) |
| **Chữ ký số** | Ký (PAdES, con dấu hiển thị, KeyChain của Android / Keychain của iOS / .p12), kiểm tra | Báo vị trí ô chữ ký, không ký được |
| **Liên kết** | Link trong tài liệu; URL, email, số điện thoại, ngày tháng và mã QR/mã vạch trên trang; kiểm tra độ an toàn của link | `onLinkPress` cho link URL, link nội bộ |
| **Sách bảo vệ (DRM)** | Giấy phép gắn thiết bị, request có chữ ký, chunk niêm phong AES-256-GCM, TLS pinning, chặn chụp màn hình, watermark truy vết, đọc offline tới khi hết hạn | Không có |
| **Công cụ đọc** | Minimap có chương và ghi chú, mở lại chỗ đang đọc, chế độ đọc (dàn lại chữ), tự cuộn theo tốc độ người đọc | - |
| **Màn hình dựng sẵn** | `expo-pdf-reader/ui`: mục lục, tìm kiếm, chú thích, chữ ký, cài đặt | Trình xem và overlay trên trang; màn hình do bạn làm |
| **In** | Có: menu More của trình đọc và `view.print()` (theo quyền `canPrint` của giấy phép), cộng `printPdf(source)` và `printImage(source)` nhận đường dẫn file hoặc dữ liệu trong bộ nhớ (`{ base64 }` / `{ data }`), một PDF hoặc mã QR/mã vạch do app tạo, không ghi ra đĩa | Có: `view.print()` in tài liệu đang mở (kể cả tài liệu bảo vệ và `content://`); không có API in độc lập hay in ảnh (dùng `expo-print` / `react-native-print` cho file) |
| **Trình đọc màn hình** | VoiceOver và TalkBack đọc chữ của từng trang, báo "Trang X trên Y", trên mọi phiên bản | VoiceOver, TalkBack (chữ trên trang cần Android 15+) |
| **Cô lập PDF không tin cậy** | Trong tiến trình app (PDFium như Chrome nhưng không có sandbox của Chrome) | Trong tiến trình app |

## Nên chọn cái nào

**react-native-better-pdf** khi app hiển thị tài liệu thông thường (hóa đơn, biểu mẫu, hướng dẫn) mà người dùng có sẵn trên máy hoặc tải về cả file, phần lớn trên Android đời mới: app nhỏ, và engine được cập nhật theo hệ điều hành.

**expo-pdf-reader** khi tài liệu lớn (sách scan hàng trăm MB), đến từ server của bạn, cần được bảo vệ, hoặc để đọc lâu chứ không phải xem qua: đọc theo đoạn thay vì tải cả file, chạy như nhau trên mọi phiên bản Android, cho người đọc highlight, viết và ký, và giữ sách ở dạng mã hóa trên máy. App cũng in được một PDF hoặc mã QR/mã vạch do app tạo trong bộ nhớ, cho hóa đơn và bill trong app, mà không ghi ra đĩa.

## expo-pdf-reader chưa làm

Mở nhiều file như một tài liệu trực tiếp mà không gộp trước (`mergePdfs` gộp chúng thành một file rồi bạn mở file đó). Xem [Kiến trúc: Hạn chế đã biết](ARCHITECTURE.md#15-hạn-chế-đã-biết).
