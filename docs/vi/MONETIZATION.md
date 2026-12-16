# Thương mại hoá & quyền tính năng

[English](../en/MONETIZATION.md) | **Tiếng Việt**

Liên quan: [Kiến trúc](ARCHITECTURE.md), [Sách bảo vệ](PROTECTED-BOOKS.md), [Hướng dẫn tích hợp](INTEGRATION.md)

Cách `expo-pdf-reader` vẫn là mã nguồn mở trong khi hai tính năng nâng cao của nó , 
**DRM** (sách được bảo vệ) và **ký số tin cậy**: được cung cấp theo gói thuê bao.
Trang này trình bày mô hình công khai và thiết kế tin cậy; phần logic trả phí nằm
trong một lớp phủ (overlay) riêng tư, không publish.

## Mục lục

1. [Mô hình: mã mở, dịch vụ thương mại](#1-mô-hình-mã-mở-dịch-vụ-thương-mại)
2. [Vì sao MIT vẫn an toàn ở đây](#2-vì-sao-mit-vẫn-an-toàn-ở-đây)
3. [Cái gì miễn phí, cái gì trả phí](#3-cái-gì-miễn-phí-cái-gì-trả-phí)
4. [Token quyền tính năng](#4-token-quyền-tính-năng)
5. [Thực thi](#5-thực-thi)
6. [Tuân thủ chuẩn](#6-tuân-thủ-chuẩn)

## 1. Mô hình: mã mở, dịch vụ thương mại

SDK (gói npm, native module và UI đọc) vẫn giữ giấy phép **MIT** và miễn phí. **Máy
chủ DRM** (workspace `server/`) cũng là mã nguồn mở, ai cũng có thể tự host để bảo
vệ nội dung của mình. Doanh thu đến từ một **dịch vụ được host** mà chỉ người bảo trì
vận hành, và từ một **lớp phủ riêng tư** nhỏ biến máy chủ mở đó thành một hoạt động
kinh doanh thuê bao:

- **Backend DRM**: workspace `server/` mã mở, niêm phong sách, cấp license gắn với
  thiết bị, và truyền các chunk đã mã hoá.
- **Lớp phủ thuê bao (subscription overlay)**: một lớp riêng tư, không publish
  (`server/private/`), cấp token quyền tính năng và chặn các tính năng trả phí. Máy
  chủ mở chỉ phơi ra hai hook trung lập (`access`, `extraRoutes`) để lớp này cắm vào;
  bản thân nó không chứa mã thuê bao nào.
- **Cơ quan ký (signing authority)**: một cơ quan chứng thực (CA) và dịch vụ dấu
  thời gian (TSA) cấp vật liệu ký tin cậy cho người thuê bao.

Bạn không bán mã nguồn. Bạn bán quyền truy cập các máy chủ mà mã nguồn trò chuyện
cùng, mở khoá bằng lớp phủ riêng tư. Chính vì vậy mã nguồn có thể mở hoàn toàn.

## 2. Vì sao MIT vẫn an toàn ở đây

Một đoạn kiểm tra khoá bản quyền biên dịch sẵn trong mã client mở là vô dụng: ai
cũng có thể xoá nó (MIT cho phép sửa đổi) và đoạn kiểm tra nằm ngay trong mã. Một
cổng chặn chỉ có răng khi **phần giá trị nằm trên máy chủ do người bảo trì kiểm
soát**, nơi việc xoá kiểm tra ở client chẳng mang lại gì.

- **DRM** thoả điều này. Nội dung được niêm phong (AES-256-GCM) và khoá được cấp
  theo từng thiết bị bởi máy chủ riêng. Một client bị vá vẫn không có nội dung và
  không có khoá.
- **Ký số** thoả điều này theo cùng cách, bằng việc dời *mỏ neo tin cậy* lên máy chủ.
  Client miễn phí vẫn tự ký được bằng chứng chỉ của mình (tự ký, không tin cậy); gói
  trả phí cấp một chứng chỉ chuỗi tới CA của người bảo trì cùng một dấu thời gian
  RFC-3161 tin cậy. Một client bị vá vẫn không tạo nổi chữ ký xác thực được với CA của
  người bảo trì hay mang dấu thời gian của họ, đó mới là phần doanh nghiệp trả tiền.

Các phần riêng tư vẫn riêng tư mà không che giấu phần mở. Máy chủ DRM là mã mở,
nhưng **lớp phủ thuê bao** thương mại hoá nó (`server/private/`, bị gitignore) thì
không publish, các **khoá** ký chỉ nằm trong môi trường hoặc KMS của bản triển khai,
và CA/TSA là dịch vụ chứ không phải mã ai cũng tải về. Một bản clone mở chạy DRM đầy
đủ cho dự án của chính nó; nó chỉ không có gói trả phí để bán.

## 3. Cái gì miễn phí, cái gì trả phí

| Khả năng | Miễn phí (MIT, không cần máy chủ) | Thuê bao |
| --- | --- | --- |
| Render, cuộn, zoom, theo trang/liên tục | Có | Có |
| Tìm kiếm, chọn chữ, mục lục, dấu trang, thumbnail | Có | Có |
| Chú thích: tô sáng, ghi chú, viết tay, hoàn tác/làm lại | Có | Có |
| Tiến độ đọc, kiểm tra an toàn liên kết | Có | Có |
| In | Có | Có |
| Chữ ký tự ký (không tin cậy) bằng chứng chỉ của bạn | Có | Có |
| **Sách bảo vệ (DRM)**: nội dung niêm phong, license thiết bị | Không | Có (`drm`) |
| **Ký tin cậy**: chứng chỉ chuỗi tới CA + dấu thời gian + LTV | Không | Có (`signing`) |
| Sao lưu chú thích, trợ lý đọc (tính năng máy chủ) | Không | chặn ở máy chủ |

Lập trình viên không cần tính năng trả phí thì không phải tự host gì và chỉ dùng
SDK miễn phí với nội dung của mình. Ai cần DRM hoặc ký tin cậy thì thuê bao; ứng
dụng của họ trò chuyện với dịch vụ của người bảo trì.

## 4. Token quyền tính năng

Thuê bao của một tài khoản cấp các **tính năng** (`drm`, `signing`) cho tới khi hết
hạn. Máy chủ trao cho ứng dụng một token quyền tính năng ngắn hạn, **gắn với thiết
bị**, ký bằng **cùng khoá với license** (ECDSA P-256, SHA-256 trên JSON chuẩn tắc , 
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
  "expiresAt": 1765604800000,   // lease online: quá hạn này thì lấy lại
  "graceUntil": 1766814400000,  // đệm offline sau lease, không vượt quá subscriptionEndsAt
  "tier": "pro",                // "free" khi không có thuê bao còn hiệu lực
  "features": { "drm": true, "signing": true },
  "subscriptionEndsAt": 1767600000000,
  "signature": "<base64 ECDSA trên JSON chuẩn tắc của phần trên>"
}
```

Đây **tách biệt** với *quyền sở hữu sách* (`db.entitlements`, tài khoản sở hữu sách
nào). Quyền sở hữu nói *bạn sở hữu gì*; thuê bao nói *bạn được dùng cỗ máy trả phí
nào*. Một tài khoản miễn phí vẫn nhận token đã ký, với `tier: "free"` và mọi tính
năng `false`, để client có câu trả lời dứt khoát, offline, thay vì đoán.

Token là một **lease** ngắn (mặc định 7 ngày), lấy lại khi online như license, và
không bao giờ vượt quá hạn của chính thuê bao. Khi còn liên hệ được máy chủ thì câu
trả lời của máy chủ là tối thượng, nên tài khoản đã huỷ hoặc hạ cấp sẽ mất tính năng
ở lần kiểm kế tiếp.

**Ân hạn offline.** Một vách đứng ngay tại lease sẽ phạt oan người thuê bao đang đi
công tác hoặc mạng chập chờn, mất ký ngay khi lease 7 ngày hết hạn lúc offline. Nên
token mang `graceUntil`: thời gian ứng dụng còn chấp nhận token đã cache *khi máy chủ
không liên hệ được* và lease đã hết. Nó có giới hạn (`SUBSCRIPTION_GRACE_MS`, mặc định
14 ngày) và **không bao giờ vượt quá `subscriptionEndsAt`**, nên một hợp đồng thuê
không thể được ân hạn quá phần đã trả, và token miễn phí không có ân hạn
(`graceUntil === expiresAt`). Ân hạn chỉ áp dụng cho nhánh dự phòng khi mất máy chủ:
một máy chủ liên hệ được mà trả token hạ cấp (hoặc free) sẽ ghi đè cache ngay. Vậy với
mặc định, người thuê bao có thể offline tới ~21 ngày trước khi mất tính năng, còn một
thuê bao mở đã huỷ cũng ngừng hoạt động trong cùng cửa sổ đó dù hoàn toàn offline , 
núm này đánh đổi độ trễ thu hồi lấy khả năng chịu offline.

## 5. Thực thi

- **DRM** được thực thi ở máy chủ. Máy chủ mở gọi một hook `access(req, action)`
  trước khi cấp license sách hay truyền chunk; mặc định nó cho phép mọi thứ (DRM mở
  cho người tự host). Lớp phủ riêng tư cung cấp cổng chặn mà, ở chế độ `require`, từ
  chối tài khoản không có tính năng `drm` còn hiệu lực (`403 subscription_required`).
  Không thay đổi nào ở client vượt qua được, không có nội dung và không có khoá nếu
  không có máy chủ.
- **Ký tin cậy** được thực thi bằng cách *giữ lại mỏ neo tin cậy*: CA chỉ cấp chứng
  chỉ ký, và TSA chỉ cấp dấu thời gian, cho tài khoản có quyền `signing`. Client
  cũng kiểm tra token để báo lỗi sớm rõ ràng, nhưng kiểm tra đó là tiện ích, không
  phải ổ khoá.
- Token quyền tính năng được ký, gắn thiết bị, và ngắn hạn: không thể sửa, không thể
  chuyển sang thiết bị khác, không thể duy trì sau khi huỷ.

Chế độ thuê bao được đặt trên lớp phủ (`SUBSCRIPTIONS=off|require`, mặc định `off`
để máy chủ mở trần và các test chạy nguyên vẹn); môi trường production chạy
`require`. Khi hoàn toàn không có lớp phủ, máy chủ mở đơn giản phục vụ DRM cho mọi
người.

## 6. Tuân thủ chuẩn

Ký tin cậy tạo ra **PAdES** chuẩn, được kiểm bằng một trình xác thực độc lập. Bộ ký
native thật (chính mã ký / CMS / cập-nhật-tăng-dần của nó, biên dịch thành công cụ
dòng lệnh) ký một PDF bằng chứng chỉ do CA cấp, một dấu thời gian RFC-3161 trực tiếp,
và vật liệu xác thực nhúng. **pyHanko** (trình xác thực PAdES mã nguồn mở tham chiếu),
chỉ tin gốc CA, báo chữ ký là `INTACT:TRUSTED, TIMESTAMP_TOKEN<INTACT:TRUSTED>,
UNTOUCHED` phủ toàn bộ tệp; đường xác thực dài hạn của nó kiểm tài liệu ngoại tuyến
(`PADES_LT`) bằng CRL nhúng để kiểm thu hồi hard-fail, và dạng lưu trữ (`PADES_LTA` , 
một dấu thời gian tài liệu phủ chữ ký và Document Security Store của nó, có thể gia
hạn thành một chuỗi dấu thời gian chồng lấn) báo `EXTENDED_WITH_LTA_UPDATES` với dấu
thời gian intact, valid, trusted. `openssl` độc lập xác nhận đường dẫn leaf tới trung
gian tới gốc, chữ ký và tính mới của CRL, và EKU `id-kp-timeStamping` critical duy nhất
của chứng chỉ dấu thời gian. Tóm lại, chữ ký xác thực được bằng công cụ bên thứ ba
theo chuẩn, ngoại tuyến, và dài hạn.
