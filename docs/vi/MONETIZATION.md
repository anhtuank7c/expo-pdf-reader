# Thương mại hoá & quyền tính năng

[English](../en/MONETIZATION.md) | **Tiếng Việt**

Liên quan: [Kiến trúc](ARCHITECTURE.md), [Sách bảo vệ](PROTECTED-BOOKS.md), [Hướng dẫn tích hợp](INTEGRATION.md)

Cách `expo-pdf-reader` vẫn là mã nguồn mở trong khi hai tính năng nâng cao của nó —
**DRM** (sách được bảo vệ) và **ký số tin cậy** — được bán theo gói thuê bao. Tài
liệu này là thiết kế mà mã nguồn bám theo; giai đoạn đầu (bộ khung quyền tính năng)
đi kèm cùng nó.

## Mục lục

1. [Mô hình: mã mở, dịch vụ thương mại](#1-mô-hình-mã-mở-dịch-vụ-thương-mại)
2. [Vì sao MIT vẫn an toàn ở đây](#2-vì-sao-mit-vẫn-an-toàn-ở-đây)
3. [Cái gì miễn phí, cái gì trả phí](#3-cái-gì-miễn-phí-cái-gì-trả-phí)
4. [Token quyền tính năng](#4-token-quyền-tính-năng)
5. [Thực thi](#5-thực-thi)
6. [Các giai đoạn](#6-các-giai-đoạn)
7. [Mô hình dữ liệu](#7-mô-hình-dữ-liệu)
8. [Câu hỏi còn mở](#8-câu-hỏi-còn-mở)

## 1. Mô hình: mã mở, dịch vụ thương mại

SDK (gói npm, native module và UI đọc) vẫn giữ giấy phép **MIT** và miễn phí. Ai
cũng có thể đọc, fork và đưa vào ứng dụng của mình. Doanh thu đến từ một **dịch vụ
được host** mà chỉ người bảo trì vận hành:

- **Backend DRM** — workspace `server/`, không bao giờ publish — niêm phong sách,
  cấp license gắn với thiết bị, và truyền các chunk đã mã hoá.
- **Cơ quan ký (signing authority)** — một cơ quan chứng thực (CA) và dịch vụ dấu
  thời gian (TSA) cấp vật liệu ký tin cậy cho người thuê bao.

Bạn không bán mã nguồn. Bạn bán quyền truy cập các máy chủ mà mã nguồn trò chuyện
cùng. Chính vì vậy mã nguồn có thể mở hoàn toàn.

## 2. Vì sao MIT vẫn an toàn ở đây

Một đoạn kiểm tra khoá bản quyền biên dịch sẵn trong mã client mở là vô dụng: ai
cũng có thể xoá nó (MIT cho phép sửa đổi) và đoạn kiểm tra nằm ngay trong mã. Một
cổng chặn chỉ có răng khi **phần giá trị nằm trên máy chủ do người bảo trì kiểm
soát**, nơi việc xoá kiểm tra ở client chẳng mang lại gì.

- **DRM** đã thoả điều này. Nội dung được niêm phong (AES-256-GCM) và khoá được cấp
  theo từng thiết bị bởi máy chủ riêng. Một client bị vá vẫn không có nội dung và
  không có khoá.
- **Ký số** phải được *làm cho* thoả điều này (xem [§6 Giai đoạn 2](#6-các-giai-đoạn)).
  Hiện ký số hoàn toàn ở phía client với chứng chỉ do người gọi cung cấp, nên thực
  tế là miễn phí. Gói trả phí dời *mỏ neo tin cậy* — một chứng chỉ chuỗi tới CA của
  người bảo trì, cộng với một dấu thời gian RFC-3161 tin cậy — lên máy chủ. Client
  miễn phí vẫn tự ký được, nhưng không tạo nổi chữ ký xác thực được với CA của người
  bảo trì hay mang dấu thời gian của họ — đó mới là phần doanh nghiệp trả tiền.

Các phần riêng tư vẫn riêng tư: workspace `server/` bị loại khỏi gói đã publish
(`files` trong `package.json`), còn CA/TSA là dịch vụ, không phải mã ai cũng tải về.

## 3. Cái gì miễn phí, cái gì trả phí

| Khả năng | Miễn phí (MIT, không cần máy chủ) | Thuê bao |
| --- | --- | --- |
| Render, cuộn, zoom, theo trang/liên tục | ✅ | ✅ |
| Tìm kiếm, chọn chữ, mục lục, dấu trang, thumbnail | ✅ | ✅ |
| Chú thích: tô sáng, ghi chú, viết tay, hoàn tác/làm lại | ✅ | ✅ |
| Tiến độ đọc, kiểm tra an toàn liên kết | ✅ | ✅ |
| In | ✅ | ✅ |
| Chữ ký tự ký (không tin cậy) bằng chứng chỉ của bạn | ✅ | ✅ |
| **Sách bảo vệ (DRM)** — nội dung niêm phong, license thiết bị | — | ✅ `drm` |
| **Ký tin cậy** — chứng chỉ chuỗi tới CA + dấu thời gian + LTV | — | ✅ `signing` |
| Sao lưu chú thích, trợ lý đọc (tính năng máy chủ) | — | chặn ở máy chủ |

Lập trình viên không cần tính năng trả phí thì không phải tự host gì và chỉ dùng
SDK miễn phí với nội dung của mình. Ai cần DRM hoặc ký tin cậy thì thuê bao; ứng
dụng của họ trò chuyện với dịch vụ của người bảo trì.

## 4. Token quyền tính năng

Thuê bao của một tài khoản cấp các **tính năng** (`drm`, `signing`) cho tới khi hết
hạn. Máy chủ trao cho ứng dụng một token quyền tính năng ngắn hạn, **gắn với thiết
bị**, ký bằng **cùng khoá với license** (ECDSA P-256, SHA-256 trên JSON chuẩn tắc —
xem [`licenses.js`](../../server/src/licenses.js)). Ứng dụng xác minh offline bằng
khoá công khai từ `GET /v1/license-key` và không thể tự cấp cho mình một tính năng
bằng cách sửa token đã lưu.

```jsonc
// GET /v1/subscription  (Bearer session + header thiết bị đã ký)
{
  "v": 1,
  "subject": "<userId>",
  "deviceId": "<deviceId>",
  "issuedAt": 1765000000000,
  "expiresAt": 1765604800000,   // hạn offline, không vượt quá subscriptionEndsAt
  "tier": "pro",                // "free" khi không có thuê bao còn hiệu lực
  "features": { "drm": true, "signing": true },
  "subscriptionEndsAt": 1767600000000,
  "signature": "<base64 ECDSA trên JSON chuẩn tắc của phần trên>"
}
```

Đây **tách biệt** với *quyền sở hữu sách* (`db.entitlements`, tài khoản sở hữu sách
nào). Quyền sở hữu nói *bạn sở hữu gì*; thuê bao nói *bạn được dùng cỗ máy trả phí
nào*. Một tài khoản miễn phí vẫn nhận token đã ký — với `tier: "free"` và mọi tính
năng `false` — để client có câu trả lời dứt khoát, offline, thay vì đoán.

Token là một **lease** ngắn (mặc định 7 ngày), lấy lại khi online như license, và
không bao giờ vượt quá hạn của chính thuê bao. Vì vậy một thuê bao đã huỷ sẽ ngừng
hoạt động trong vòng một lease ngay cả khi hoàn toàn offline.

## 5. Thực thi

- **DRM** được thực thi ở máy chủ. Khi chế độ thuê bao là `require`, các route cấp
  license sách và truyền chunk sẽ từ chối tài khoản không có tính năng `drm` còn
  hiệu lực (`403 subscription_required`). Không thay đổi nào ở client vượt qua được —
  không có nội dung và không có khoá nếu không có máy chủ.
- **Ký tin cậy** được thực thi bằng cách *giữ lại mỏ neo tin cậy*: CA chỉ cấp chứng
  chỉ ký, và TSA chỉ cấp dấu thời gian, cho tài khoản có quyền `signing`. Client
  cũng kiểm tra token để báo lỗi sớm rõ ràng, nhưng kiểm tra đó là tiện ích, không
  phải ổ khoá.
- Token quyền tính năng được ký, gắn thiết bị, và ngắn hạn: không thể sửa, không thể
  chuyển sang thiết bị khác, không thể duy trì sau khi huỷ.

Chế độ thuê bao là một cài đặt máy chủ (`subscriptionMode`, mặc định `off` để demo
và các test hiện có chạy nguyên vẹn); môi trường production chạy `require`.

## 6. Các giai đoạn

**Giai đoạn 1 — Bộ khung quyền tính năng (đi kèm tài liệu này).** Bản ghi thuê bao,
`GET /v1/subscription` (token đã ký, gắn thiết bị), các endpoint admin để đặt và xoá
thuê bao, và cổng chặn DRM nối sau `subscriptionMode`. Tái dùng hạ tầng khoá thiết
bị, yêu cầu đã ký và ký license sẵn có trong máy chủ. Xem
[`subscriptions.js`](../../server/src/subscriptions.js).

**Giai đoạn 1b — Nối client.** Native lấy token qua đường yêu cầu đã ký sẵn có,
cache offline và xác minh với khoá license đã ghim (mở rộng `LicenseVerifier`), phơi
ra dưới dạng `features` để SDK và UI `Reader` ẩn/hiện ký tin cậy và báo lỗi sớm.

**Giai đoạn 2 — Ký tin cậy.** Cặp khoá sinh trên thiết bị (Keystore / Secure
Enclave) → CSR → CA của máy chủ cấp chứng chỉ ngắn hạn cho người thuê bao `signing`;
`PdfSigner` ký cục bộ và nhúng dấu thời gian RFC-3161 tin cậy (và LTV). Đường tự ký
miễn phí không bị đụng tới.

**Giai đoạn 3 — Thanh toán.** Một nhà cung cấp thanh toán → webhook → trạng thái
thuê bao → cấp quyền tính năng, cùng cổng khách hàng. Đây là đường ống doanh thu.

**Giai đoạn 4 — Gia cố.** Thu hồi chứng chỉ (OCSP/CRL), xác thực dài hạn (LTV), đo
mức dùng, và tinh chỉnh thời gian ân hạn offline.

## 7. Mô hình dữ liệu

Một bản ghi thuê bao cho mỗi tài khoản (`db.subscriptions[userId]`):

```jsonc
{
  "tier": "pro",
  "features": { "drm": true, "signing": true },
  "expiresAt": 1767600000000,   // null = không có hạn (tới khi thu hồi)
  "revokedAt": null,
  "updatedAt": 1765000000000
}
```

Đặt bằng `PUT /admin/users/:userId/subscription` và xoá bằng
`DELETE /admin/users/:userId/subscription`. Ở production những thao tác này do
webhook thanh toán điều khiển, không phải làm tay.

## 8. Câu hỏi còn mở

Những quyết định định hình các giai đoạn sau, cần chốt trước Giai đoạn 2/3:

1. **Nhà cung cấp thanh toán** — Stripe (web), App Store / Play IAP qua RevenueCat
   (di động; lưu mức cắt 15–30 % của nền tảng với thuê bao số trong ứng dụng), hoặc
   cả hai.
2. **Chiến lược CA** — một CA trung gian tự quản, hoặc bán lại chứng chỉ của một CA
   thương mại. Ảnh hưởng tới mức tin cậy của chữ ký với bên thứ ba.
3. **Cơ quan dấu thời gian** — tự chạy một TSA RFC-3161, hoặc proxy một TSA thương
   mại dưới gói thuê bao.
