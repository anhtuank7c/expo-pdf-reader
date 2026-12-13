# Benchmark

[English](../en/BENCHMARKS.md) | **Tiếng Việt**

Liên quan: [So sánh](COMPARISON.md), [Hiệu năng](PERFORMANCE.md), [Kiến trúc](ARCHITECTURE.md)

Một ứng dụng liên kết cả ba thư viện và mở cùng những file PDF theo cùng một cách; máy tính đo ứng dụng từ bên ngoài, giống hệt nhau cho mỗi thư viện. Phương pháp, tài liệu và các lưu ý nằm trong [benchmark/README.md](../../benchmark/README.md); số trung vị thô mà trang này tóm tắt nằm trong [benchmark/results/](../../benchmark/results/). Hãy chạy lại trên máy của bạn — những con số dưới đây là của một thiết bị.

**Redmi Note 8 Pro, Android 11** (arm64-v8a, 8 nhân, 5,5 GB RAM). Trung vị của 3 lượt, 20 cú vuốt mỗi lượt, 13-12-2026.
`expo-pdf-reader` 0.1.0, `react-native-better-pdf` 1.3.1, `react-native-pdf` 7.0.5, `react-native` 0.88.1, `expo` 58.0.26.

"Chỉ trình xem" là expo-pdf-reader tắt `detectLinks`, `detectCodes`, `minimap` và `bookmarkCorner` — những việc mà hai thư viện kia hoàn toàn không làm.

## Mở và đọc một file cục bộ

| Tài liệu | Thư viện | Tải | Bộ nhớ đỉnh | CPU khi vuốt | Khung giật | Khung p90 / p99 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 10 trang, chữ (33 KB) | expo-pdf-reader | 39 ms | 194 MB | 8 % | 0,0 % | 5 / 5 ms |
| | chỉ trình xem | 38 ms | 158 MB | 8 % | 0,0 % | 5 / 5 ms |
| | react-native-better-pdf | 61 ms | 111 MB | 10 % | 0,0 % | 5 / 5 ms |
| | react-native-pdf | 141 ms | 145 MB | 15 % | 0,0 % | 8 / 11 ms |
| 100 trang, ảnh (41 MB) | expo-pdf-reader | 36 ms | 302 MB | 68 % | 0,0 % | 5 / 8 ms |
| | chỉ trình xem | 41 ms | 258 MB | 61 % | 0,0 % | 5 / 6 ms |
| | react-native-better-pdf | 63 ms | 186 MB | 73 % | 0,0 % | 5 / 7 ms |
| | react-native-pdf | 252 ms | 230 MB | 115 % | 0,0 % | 5 / 7 ms |
| 500 trang, scan (264 MB) | expo-pdf-reader | 57 ms | 294 MB | 80 % | 0,0 % | 6 / 8 ms |
| | chỉ trình xem | 62 ms | 291 MB | 72 % | 0,0 % | 5 / 7 ms |
| | react-native-better-pdf | 63 ms | 209 MB | 101 % | 0,0 % | 5 / 7 ms |
| | react-native-pdf | 898 ms | 680 MB | 124 % | 0,0 % | 5 / 6 ms |
| 1.000 trang, scan (529 MB) | expo-pdf-reader | 96 ms | 305 MB | 81 % | 0,0 % | 6 / 8 ms |
| | chỉ trình xem | 60 ms | 287 MB | 72 % | 0,0 % | 5 / 7 ms |
| | react-native-better-pdf | 62 ms | 198 MB | 102 % | 0,0 % | 5 / 7 ms |
| | react-native-pdf | 1.307 ms | 1.214 MB | 124 % | 0,0 % | 5 / 6 ms |

Cả ba đều vuốt mượt trên máy này — gần như không có khung giật, thời gian khung ở mức sàn 5 ms. Khác biệt nằm ở lúc tải và bộ nhớ:

- **Tải.** expo-pdf-reader và react-native-better-pdf mở mọi kích cỡ trong vài chục mili-giây; cả hai đều không dàn trang toàn bộ ngay từ đầu. react-native-pdf tăng theo file — khoảng 0,9 s cho 500 trang và 1,3 s cho 1.000 trang.
- **Bộ nhớ.** react-native-better-pdf nhẹ nhất (dùng `PdfRenderer` của hệ điều hành, ~110–210 MB). expo-pdf-reader giữ nhiều hơn (~300 MB) cho các ô (tile) đã giải mã, nhưng không tăng theo tài liệu — 305 MB cho cuốn 529 MB. react-native-pdf leo theo tài liệu: 680 MB ở 500 trang, 1,2 GB ở 1.000 trang, đủ để bị hệ thống tắt trên máy nhỏ hơn.

## Mở từ URL (giới hạn 40 Mbit/s)

| Tài liệu | Thư viện | Tải | Đọc để mở | Đọc trong cả lượt | Bộ nhớ đỉnh |
| --- | --- | ---: | ---: | ---: | ---: |
| 100 trang, ảnh (41 MB) | expo-pdf-reader | 130 ms | 0,6 MB | 11,4 MB | 173 MB |
| | chỉ trình xem | 126 ms | 0,6 MB | 11,4 MB | 152 MB |
| | react-native-better-pdf | 8.702 ms | 41,1 MB | 41,1 MB | 186 MB |
| | react-native-pdf | 9.137 ms | 41,1 MB | 41,1 MB | 228 MB |
| 1.000 trang, scan (529 MB) | expo-pdf-reader | 134 ms | 0,7 MB | 12,2 MB | 190 MB |
| | chỉ trình xem | 150 ms | 0,7 MB | 11,6 MB | 156 MB |
| | react-native-better-pdf | 111.141 ms | 528,9 MB | 528,9 MB | 201 MB |
| | react-native-pdf | 117.643 ms | 528,9 MB | 528,9 MB | 1.221 MB |

Đây là thứ expo-pdf-reader được sinh ra để làm. Nó đọc file bằng các yêu cầu HTTP `Range`: để mở, nó lấy bảng tham chiếu chéo và trang đầu tiên — **dưới 1 MB bất kể kích cỡ file** — và hiện trang đầu trong khoảng 130 ms. Hai thư viện kia tải cả file trước khi hiện bất cứ gì: 41 MB mất khoảng 9 giây, còn cuốn 529 MB mất **gần hai phút** (và react-native-pdf giữ cả 529 MB trong bộ nhớ, đỉnh 1,2 GB). Vuốt qua 20 trang sau đó chỉ kéo về những đoạn các trang đó cần (khoảng 11–12 MB), nên cả tài liệu không bao giờ bị tải hết.

Các bản dựng trước đọc kích thước của mọi trang khi mở, mà với một file có object của từng trang nằm xen giữa các ảnh lớn thì điều đó nghĩa là phải lấy khoảng nửa file; chỉ đọc kích thước của trang đầu (phần còn lại khi trang tới gần) là điều đưa "đọc để mở" xuống còn 0,6–0,7 MB ở trên.

## Đọc các con số

- **Các sự kiện tải không giống hệt nhau.** Mỗi thư viện báo đã tải ở một thời điểm hơi khác (xem [Lưu ý](../../benchmark/README.md#caveats)); các dòng URL, nơi một bên đọc theo đoạn còn các bên kia tải cả file, là so sánh rõ ràng nhất.
- **Một thiết bị.** Máy ảo giúp so sánh các thư viện nhưng không cho ra thời gian của điện thoại thật; đây là một máy thật. Hãy chạy benchmark trên những máy bạn hỗ trợ.
- **Một bản dựng liên kết cả ba**, nên kích cỡ ứng dụng theo từng thư viện được tính riêng — xem [So sánh](COMPARISON.md).
