# Tài liệu

[English](README.md) | **Tiếng Việt**

| Tài liệu | Nội dung |
| --- | --- |
| [Hướng dẫn tích hợp](vi/INTEGRATION.md) | Yêu cầu, cài đặt, dùng màn hình có sẵn hoặc chỉ view trang, nguồn tài liệu, API, kiểm thử, xử lý sự cố |
| [Tuỳ biến UI](vi/CUSTOM-UI.md) | Tính năng, chữ và ngôn ngữ, màu, icon, nút riêng của app, màn hình riêng quanh `PdfReaderView` |
| [Kiến trúc](vi/ARCHITECTURE.md) | Các tầng, luồng render, byte đến từ đâu, lớp phủ, chữ, ghi chú, ký, link, Android và iOS |
| [Sách bảo vệ](vi/PROTECTED-BOOKS.md) | Khoá thiết bị, yêu cầu có chữ ký, giấy phép, chunk niêm phong, đọc offline, chụp màn hình và rò rỉ, server mẫu |
| [Thương mại hoá](vi/MONETIZATION.md) | Mô hình open-core, token quyền tính năng, DRM và ký tin cậy dạng thuê bao, thiết kế tin cậy và tuân thủ chuẩn |
| [Hiệu năng](vi/PERFORMANCE.md) | Chi phí nằm ở đâu, các tối ưu, số đo, bộ nhớ, cách đo |

## Sơ đồ

Sinh từ một bố cục duy nhất, nhãn có cả hai ngôn ngữ.

| Trang | Sơ đồ | SVG |
| --- | --- | --- |
| 0 | Tổng quan (dùng ở đầu README) | [en](diagrams/svg/en/0-overview.svg), [vi](diagrams/svg/vi/0-overview.svg) |
| 1 | Kiến trúc | [en](diagrams/svg/en/1-architecture.svg), [vi](diagrams/svg/vi/1-architecture.svg) |
| 2 | Từ một lần cuộn tới điểm ảnh | [en](diagrams/svg/en/2-rendering.svg), [vi](diagrams/svg/vi/2-rendering.svg) |
| 3 | Một cuốn sách bảo vệ | [en](diagrams/svg/en/3-protected-book.svg), [vi](diagrams/svg/vi/3-protected-book.svg) |
| 4 | Ghi chú, hoàn tác và sao lưu | [en](diagrams/svg/en/4-annotations.svg), [vi](diagrams/svg/vi/4-annotations.svg) |
| 5 | Màn hình Reader và các prop | [en](diagrams/svg/en/5-reader-ui.svg), [vi](diagrams/svg/vi/5-reader-ui.svg) |

### Sửa sơ đồ

Các file SVG được sinh tự động. Sửa [`diagrams/build.mjs`](diagrams/build.mjs), rồi chạy:

```bash
node docs/diagrams/build.mjs        # ghi diagrams/svg/{en,vi}/*.svg
```

Không cần draw.io để sinh. Mỗi SVG nhúng mô hình draw.io của nó ([`svg-kit.mjs`](diagrams/svg-kit.mjs), dùng chung với expo-morph-menu), nên [app.diagrams.net](https://app.diagrams.net) hoặc draw.io desktop mở được để sửa. Nền trắng, đọc rõ ở cả theme sáng và tối của GitHub.
