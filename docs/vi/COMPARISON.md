# expo-pdf-reader và react-native-better-pdf

[English](../en/COMPARISON.md) | **Tiếng Việt**

Liên quan: [Benchmark](BENCHMARKS.md), [Kiến trúc](ARCHITECTURE.md), [Hướng dẫn tích hợp](INTEGRATION.md)

Cả hai đều là trình xem PDF native cho React Native, không có JavaScript trên đường render. Hai bên chọn engine ngược nhau, và phần lớn khác biệt đến từ đó:

- **react-native-better-pdf** dùng engine PDF có sẵn của hệ điều hành: `PdfRenderer` trên Android, PDFKit trên iOS. Không phải đóng gói gì thêm, thư viện nhỏ, và có được gì là tùy nền tảng, mà trên Android thì tùy phiên bản Android.
- **expo-pdf-reader** mang theo engine riêng là PDFium (engine của Chrome) trên cả hai nền tảng. App lớn hơn, đổi lại tính năng như nhau trên mọi Android từ 7 trở lên và trên iOS 17+, cộng thêm những việc engine của hệ điều hành không làm được: đọc file theo từng đoạn trong lúc đang tải, giải mã trong bộ nhớ, sửa chú thích, ký số.

Thông tin về react-native-better-pdf lấy từ README và thư mục `docs/` của họ (phiên bản 1.3.1, đọc ngày 13/12/2026). Nếu có chỗ sai, mời mở issue.

## Tính năng

| | expo-pdf-reader 0.1 | react-native-better-pdf 1.3 |
| --- | --- | --- |
| **Engine** | PDFium trên Android và iOS, có sẵn trong package | `PdfRenderer` của Android, PDFKit của iOS |
| **Tính năng theo phiên bản Android** | Như nhau trên mọi phiên bản | Tìm kiếm, chọn chữ, mật khẩu, hiển thị highlight/ghi chú cần Android 15+ (hoặc 12–14 có SDK extension 13) |
| **Nền tảng** | Android 7+ (`arm64-v8a`, `x86_64`), iOS 17+ | Android 7+ (`minSdk 24`), iOS 15.1+ |
| **React Native** | Expo module, development build (`expo run`, EAS) | Nitro Views, chỉ New Architecture, React Native 0.83+ |
| **Dung lượng app** | PDFium: 6,6 MB (`arm64-v8a`) / 6,9 MB (`x86_64`) chưa nén mỗi ABI, cộng phần module | ≈ 2,1 MB mỗi ABI trên Android, 526 KB trên iOS (số của họ) |
| **Nguồn** | File, URL `http(s)` đọc bằng request `Range`, sách niêm phong từ server của bạn | File, `http(s)` (tải cả file, `GET`), asset đóng gói, `content://`, base64, nhiều file ghép làm một |
| **Mở PDF lớn từ mạng** | Đọc theo đoạn, không tải cả file. Sách scan 455 MB mở trong 190 ms, đọc 2,2 MB (Redmi Note 8 Pro, API bảo mật); file có object của từng trang nằm rải giữa các ảnh lớn hiện vẫn phải đọc khoảng nửa file mới mở được (đang sửa: [Benchmark](BENCHMARKS.md)) | Sau khi tải xong cả file |
| **Cache** | Cache đĩa mã hóa theo đoạn cho sách bảo vệ; URL thường: trong bộ nhớ | Bản tải về theo phiên hoặc lâu dài, kiểm tra lại bằng `ETag` / `Last-Modified`, dùng bản cũ khi offline |
| **Bố cục** | Cuộn dọc liên tục, từng trang (dọc hoặc ngang), phải sang trái | Dọc, ngang, theo trang, phải sang trái, một trang, hai trang đối nhau |
| **Phóng to** | Chụm, chạm đúp, phóng bằng một ngón; tile 512 px, nét ở 6× | Chụm, chạm đúp, `minScale`/`maxScale` |
| **Màu trang** | Ngày, sepia, đêm (giữ sắc màu) | Tối (đảo độ sáng, giữ sắc màu) |
| **Chọn chữ** | Có, tay kéo, sao chép (theo giấy phép của sách) | Có (Android 15+) |
| **Tìm kiếm** | Không phân biệt dấu ("thue" ra "thuế"), cụm từ qua dòng, trả dần, hủy được, kết quả hiện trên minimap | Tìm, kế tiếp/trước, màu highlight (Android 15+) |
| **Mục lục** | Có | Có |
| **Chú thích** | Tạo và sửa highlight, ghi chú, viết tay, bookmark; hoàn tác/làm lại; lưu SQLite; đồng bộ với server của bạn hoặc xuất ra | Chỉ hiển thị (Android: highlight, ghi chú, free text từ 15+; không bao giờ có viết tay, hình, gạch chân); chưa có sửa |
| **Biểu mẫu** | Hiển thị, chưa điền được | Điền, đọc, xuất (Android 15+ hoặc SDK ext 13); không chạy JavaScript, không XFA |
| **PDF có mật khẩu** | Chưa | Có (Android 15+) |
| **Chữ ký số** | Ký (PAdES, con dấu hiển thị, KeyChain của Android / Keychain của iOS / .p12), kiểm tra | Báo vị trí ô chữ ký, không ký được |
| **Liên kết** | Link trong tài liệu; URL, email, số điện thoại, ngày tháng và mã QR/mã vạch trên trang; kiểm tra độ an toàn của link | `onLinkPress` cho link URL, link nội bộ |
| **Sách bảo vệ (DRM)** | Giấy phép gắn thiết bị, request có chữ ký, chunk niêm phong AES-256-GCM, TLS pinning, chặn chụp màn hình, watermark truy vết, đọc offline tới khi hết hạn | Không có |
| **Công cụ đọc** | Minimap có chương và ghi chú, mở lại chỗ đang đọc, chế độ đọc (dàn lại chữ), tự cuộn theo tốc độ người đọc | – |
| **Màn hình dựng sẵn** | `expo-pdf-reader/ui`: mục lục, tìm kiếm, chú thích, chữ ký, cài đặt | Trình xem và overlay trên trang; màn hình do bạn làm |
| **In** | Không | Có |
| **Trình đọc màn hình** | Không (chưa đưa chữ trên trang ra) | VoiceOver, TalkBack (chữ trên trang cần Android 15+) |
| **Cô lập PDF không tin cậy** | Trong tiến trình app (PDFium như Chrome nhưng không có sandbox của Chrome) | Trong tiến trình app |

## Nên chọn cái nào

**react-native-better-pdf** khi app hiển thị tài liệu thông thường (hóa đơn, biểu mẫu, hướng dẫn) mà người dùng có sẵn trên máy hoặc tải về cả file, phần lớn trên Android đời mới: có biểu mẫu, mật khẩu, in và trình đọc màn hình, app nhỏ, và engine được cập nhật theo hệ điều hành.

**expo-pdf-reader** khi tài liệu lớn (sách scan hàng trăm MB), đến từ server của bạn, cần được bảo vệ, hoặc để đọc lâu chứ không phải xem qua: đọc theo đoạn thay vì tải cả file, chạy như nhau trên mọi phiên bản Android, cho người đọc highlight, viết và ký, và giữ sách ở dạng mã hóa trên máy.

## expo-pdf-reader chưa làm

PDF có mật khẩu, điền biểu mẫu, in, cho trình đọc màn hình đọc chữ trên trang, hai trang đối nhau, cache đĩa cho URL thường. Các mục này đã có trong danh sách; xem [Kiến trúc → Hạn chế đã biết](ARCHITECTURE.md#15-hạn-chế-đã-biết).
