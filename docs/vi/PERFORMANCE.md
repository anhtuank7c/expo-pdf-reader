# Hiệu năng

[English](../en/PERFORMANCE.md) | **Tiếng Việt**

Liên quan: [Kiến trúc](ARCHITECTURE.md), sơ đồ [2 - Từ một lần cuộn tới điểm ảnh](../diagrams/svg/vi/2-rendering.svg)

Mục tiêu là một cuốn sách scan vài trăm MB trên điện thoại Android tầm trung: mở ngay, fling không gặp trang trắng, zoom vẫn sắc nét. Tài liệu này liệt kê những gì đã làm cho mục tiêu đó, số đo, cách đo, và những gì chưa làm.

## Mục lục

1. [Chi phí nằm ở đâu](#1-chi-phí-nằm-ở-đâu)
2. [Các tối ưu](#2-các-tối-ưu)
3. [Kết quả](#3-kết-quả)
4. [Bộ nhớ](#4-bộ-nhớ)
5. [Chưa làm](#5-chưa-làm)
6. [Cách đo](#6-cách-đo)

## 1. Chi phí nằm ở đâu

| Chi phí | Mức | Trả ở đâu |
| --- | --- | --- |
| Render một trang scan | 100-550 ms trên Redmi Note 8 Pro | Luồng render |
| Tải bitmap trang lên GPU | Khoảng 6 MB mỗi trang theo bề rộng màn hình | Luồng render (Android 8+), nếu không thì ở frame đầu tiên của trang trên luồng UI |
| Lấy byte | Chunk 256 KB; mở một cuốn 455 MB đọc khoảng 2 MB | Nguồn byte, do PDFium gọi trên luồng render |
| Giải mã một chunk niêm phong | AES-GCM trên 256 KB | Luồng render, một lần mỗi chunk (giữ 16 chunk trong RAM) |
| Vẽ một frame | Các bitmap đã có sẵn, co giãn và cắt | Luồng UI |

Luồng UI không bao giờ render, đọc hay giải mã: mỗi frame chỉ vẽ những gì đã sẵn sàng. Thứ làm reader có cảm giác chậm là trang trắng sau một cú fling, hoặc giật khi một trang hiện lần đầu; cả hai đều xoay quanh việc render cái gì trước và tải bitmap lên GPU ở đâu.

## 2. Các tối ưu

| Tối ưu | Trạng thái | Tác dụng |
| --- | --- | --- |
| Một view native cho mọi trang | Đã làm | Không có view cho từng trang, không dàn bố cục React Native khi cuộn |
| Một luồng render, hàng đợi ưu tiên | Đã làm | Trang giữa render trước, rồi tới các trang lân cận (3 sau, 2 trước) |
| Bỏ việc đã lỗi thời | Đã làm | Tác vụ tới đầu hàng đợi bị bỏ nếu không còn cần: fling nhanh không xếp hàng hàng chục trang |
| Prefetch chỉ vào phần trống của cache | Đã làm | Prefetch không bao giờ đẩy một trang đang thấy ra khỏi cache (từng làm trang nhấp nháy) |
| Bitmap hardware tạo trên luồng render | Đã làm (Android 8+) | Việc tải lên GPU rời khỏi luồng UI; đây là nguyên nhân các frame chậm đo được trên Redmi |
| Tile 512 px khi đứng yên, zoom theo bước 25 % | Đã làm | Sắc nét ở 6x mà không cần bitmap cỡ cả trang; pinch nhẹ vẫn giữ tile |
| Thumbnail trên đĩa | Đã làm | Trang đã thấy một lần hiện ngay khi fling quay lại (JPEG 270 px, mã hoá với sách bảo vệ) |
| Chỉ tìm mã khi đứng yên, mỗi lần một trang | Đã làm | Quét mã vạch phải render một bitmap 14 MB: không bao giờ làm khi đang fling hay đang viết |
| Nét bút ở một layer riêng | Đã làm | Một nét không vẽ lại trang; đường được chia mỗi 32 điểm nên nét dài vẫn nhanh |
| Tìm kiếm theo lô 8 trang | Đã làm | Kết quả về dần, UI vẫn mượt, và tìm kiếm huỷ được |
| Chế độ đọc trong một cửa sổ trang | Đã làm | `ReflowReader` giữ tối đa 72 trang quanh trang đang đọc; trang scan dạng ảnh chỉ tải khi trong vòng một màn hình |
| Thử lại có giãn cách, không cache lần đọc lỗi | Đã làm | Lỗi mạng không để lại một trang trắng trong cache |
| Đọc kích thước trang khi trang sắp hiện ra (nguồn URL và sách bảo vệ) | Đã làm | Lúc mở chỉ đọc kích thước trang đầu; các trang khác được đọc trước vài trang, bố cục cập nhật theo mà vẫn giữ nguyên điểm đang ở giữa màn hình. Một file 529 MB có object trang nằm xen giữa các ảnh trước phải đọc 252 MB mới mở được, nay khoảng 10 MB |

## 3. Kết quả

Redmi Note 8 Pro (Android 11), build release, một cuốn sách scan 455 MB (1.041 trang) qua API bảo mật:

| | Lạnh (cache trống) | Từ cache đã mã hoá |
| --- | --- | --- |
| Giấy phép + mở bọc trong Keystore | 1 + 29 ms | 6 + 22 ms |
| Mở | 190 ms, tải 2,2 MB | 33 ms, không tải gì |
| Kích thước mọi trang | 516 ms | 34 ms |
| Một trang theo bề rộng màn hình | 143-566 ms | 82-411 ms |
| Một tile 512 px ở zoom 4x | 113 ms | 110 ms |
| Chunk | 119 từ mạng | 77 từ đĩa, 0 từ mạng |

Lật 60 trang của cùng cuốn sách (`&tour=1`): 1.277 frame, 2 frame giật (0,16 %), phân vị 99 là 9 ms, không lỡ vsync, không có lần tải bitmap chậm.

Số đo khác:

| | |
| --- | --- |
| Nhập khoá sách vào Keystore | 30-37 ms mỗi sách |
| Trợ lý, một trang scan | Tóm tắt trong 14 s (khoảng $0,05); câu hỏi tiếp theo trong 7,5 s (khoảng $0,02), trang được đọc lại từ prompt cache |
| Chữ ký số | Một thông báo thuế ký 9 lần: kiểm đủ, kết quả giống OpenSSL |

## 4. Bộ nhớ

| | Android | iOS |
| --- | --- | --- |
| Cache trang | heap / 8 (24-96 MB), tăng tới 1.25 x lượng cần, tối đa heap / 3 | Trong khoảng bộ nhớ / 48 tới bộ nhớ / 16 (chặn ở 48-128 và 128-384 MB) |
| Thumbnail trong RAM | 16 MB, RGB_565 | |
| Chunk của URL | 64 x 256 KB = 16 MB | 64 chunk |
| Chunk niêm phong đã giải mã | 16 x 256 KB | |

Đo trong lượt lật 60 trang: native heap 60 MB, bộ nhớ đồ hoạ 103 MB. Việc quét mã vạch có test để chắc nó vừa một heap nhỏ (`ScanMemoryTest`).

## 5. Chưa làm

| Ý tưởng | Vì sao chưa làm |
| --- | --- |
| Huỷ một lượt render đã bắt đầu (`fpdf_progressive`) | Một trang render lâu nhất khoảng 0,6 s; bỏ việc đang chờ đã đủ cho phần lớn các cú fling |
| Cache đĩa và prefetch cho nguồn URL | Đường sách bảo vệ có cả hai; URL thường sẽ làm sau |
| Nhảy xa trong file đọc theo đoạn mà không phải đi qua cây trang | PDFium tìm trang N bằng cách nạp mọi object trang đứng trước nó: trong file mà các object này nằm xen giữa ảnh lớn, nhảy tới giữa sách tốn một request cho mỗi trang đi qua. Muốn tải song song cần bảng tham chiếu chéo (xref) của file, mà PDFium không cho truy cập |
| Nhiều phiên bản PDFium (mỗi view một bản) | PDFium không an toàn đa luồng: một khoá cho cả tiến trình là lựa chọn an toàn. Hai reader trên màn hình render lần lượt |
| Thu nhỏ cache trang khi tài liệu còn mở | Cache chỉ tăng tới mức màn hình cần; được giải phóng khi đóng |
| Lưu danh sách chunk niêm phong đã có trong lúc đọc | Chỉ lưu khi đóng; sau khi crash, các chunk trên đĩa bị tải lại |

## 6. Cách đo

| Đo gì | Cách đo |
| --- | --- |
| Thời gian mở và render, PDF thường | `PLAIN_BOOKS_DIR=/path/to/pdfs npm run server`, rồi `pdfreader://bench?book=<tên>&runs=3` |
| Như trên, qua API bảo mật | `pdfreader://secure?book=<id>&runs=3` (`&clear=1` để xoá cache trước) |
| Frame khi lật trang | `pdfreader://read?book=<id>&tour=1`, rồi `adb shell dumpsys gfxinfo <package> framestats` |
| Kết quả về máy tính | Chạy server với `BENCH_LOG=1`: kết quả ghi vào `server/bench-results.jsonl` (logcat bị lọc trên một số máy) |
| iOS | Instruments: Animation Hitches, Allocations |

Nguyên tắc:

- Đo build release trên máy yếu nhất bạn hỗ trợ. Build debug và bộ đếm FPS của React Native không phản ánh đúng.
- Lần chạy đầu là lạnh (cache trống), các lần sau đọc từ cache: báo cả hai.
- Đo bộ nhớ bằng `dumpsys meminfo` (native heap, đồ hoạ), không phải heap JS: các trang không nằm trong JavaScript.
