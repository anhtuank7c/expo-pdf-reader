# Thương mại hoá & quyền tính năng

[English](../en/MONETIZATION.md) | **Tiếng Việt**

Liên quan: [Kiến trúc](ARCHITECTURE.md), [Sách bảo vệ](PROTECTED-BOOKS.md), [Hướng dẫn tích hợp](INTEGRATION.md)

Cách `expo-pdf-reader` vẫn là mã nguồn mở trong khi hai tính năng nâng cao của nó —
**DRM** (sách được bảo vệ) và **ký số tin cậy** — được bán theo gói thuê bao. Tài
liệu này là thiết kế mà mã nguồn bám theo. Bộ khung quyền tính năng (các hook ở máy
chủ + client) đã sẵn sàng; phần logic trả phí nằm trong một lớp phủ (overlay) riêng
tư, không publish.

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

SDK (gói npm, native module và UI đọc) vẫn giữ giấy phép **MIT** và miễn phí. **Máy
chủ DRM** (workspace `server/`) cũng là mã nguồn mở — ai cũng có thể tự host để bảo
vệ nội dung của mình. Doanh thu đến từ một **dịch vụ được host** mà chỉ người bảo trì
vận hành, và từ một **lớp phủ riêng tư** nhỏ biến máy chủ mở đó thành một hoạt động
kinh doanh thuê bao:

- **Backend DRM** — workspace `server/` mã mở — niêm phong sách, cấp license gắn với
  thiết bị, và truyền các chunk đã mã hoá.
- **Lớp phủ thuê bao (subscription overlay)** — một lớp riêng tư, không publish
  (`server/private/`) — cấp token quyền tính năng và chặn các tính năng trả phí. Máy
  chủ mở chỉ phơi ra hai hook trung lập (`access`, `extraRoutes`) để lớp này cắm vào;
  bản thân nó không chứa mã thuê bao nào.
- **Cơ quan ký (signing authority)** — một cơ quan chứng thực (CA) và dịch vụ dấu
  thời gian (TSA) cấp vật liệu ký tin cậy cho người thuê bao.

Bạn không bán mã nguồn. Bạn bán quyền truy cập các máy chủ mà mã nguồn trò chuyện
cùng, mở khoá bằng lớp phủ riêng tư. Chính vì vậy mã nguồn có thể mở hoàn toàn.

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

Các phần riêng tư vẫn riêng tư mà không che giấu phần mở. Máy chủ DRM là mã mở,
nhưng **lớp phủ thuê bao** thương mại hoá nó (`server/private/`, bị gitignore) thì
không publish, các **khoá** ký chỉ nằm trong môi trường hoặc KMS của bản triển khai,
và CA/TSA là dịch vụ chứ không phải mã ai cũng tải về. Một bản clone mở chạy DRM đầy
đủ cho dự án của chính nó; nó chỉ không có gói trả phí để bán.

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
nào*. Một tài khoản miễn phí vẫn nhận token đã ký — với `tier: "free"` và mọi tính
năng `false` — để client có câu trả lời dứt khoát, offline, thay vì đoán.

Token là một **lease** ngắn (mặc định 7 ngày), lấy lại khi online như license, và
không bao giờ vượt quá hạn của chính thuê bao. Khi còn liên hệ được máy chủ thì câu
trả lời của máy chủ là tối thượng, nên tài khoản đã huỷ hoặc hạ cấp sẽ mất tính năng
ở lần kiểm kế tiếp.

**Ân hạn offline.** Một vách đứng ngay tại lease sẽ phạt oan người thuê bao đang đi
công tác hoặc mạng chập chờn — mất ký ngay khi lease 7 ngày hết hạn lúc offline. Nên
token mang `graceUntil`: thời gian ứng dụng còn chấp nhận token đã cache *khi máy chủ
không liên hệ được* và lease đã hết. Nó có giới hạn (`SUBSCRIPTION_GRACE_MS`, mặc định
14 ngày) và **không bao giờ vượt quá `subscriptionEndsAt`**, nên một hợp đồng thuê
không thể được ân hạn quá phần đã trả, và token miễn phí không có ân hạn
(`graceUntil === expiresAt`). Ân hạn chỉ áp dụng cho nhánh dự phòng khi mất máy chủ:
một máy chủ liên hệ được mà trả token hạ cấp (hoặc free) sẽ ghi đè cache ngay. Vậy với
mặc định, người thuê bao có thể offline tới ~21 ngày trước khi mất tính năng, còn một
thuê bao mở đã huỷ cũng ngừng hoạt động trong cùng cửa sổ đó dù hoàn toàn offline —
núm này đánh đổi độ trễ thu hồi lấy khả năng chịu offline.

## 5. Thực thi

- **DRM** được thực thi ở máy chủ. Máy chủ mở gọi một hook `access(req, action)`
  trước khi cấp license sách hay truyền chunk; mặc định nó cho phép mọi thứ (DRM mở
  cho người tự host). Lớp phủ riêng tư cung cấp cổng chặn mà, ở chế độ `require`, từ
  chối tài khoản không có tính năng `drm` còn hiệu lực (`403 subscription_required`).
  Không thay đổi nào ở client vượt qua được — không có nội dung và không có khoá nếu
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

## 6. Các giai đoạn

**Giai đoạn 1 — Bộ khung quyền tính năng (xong).** Máy chủ mở có thêm hai hook trung
lập — `access` (chặn một hành động được bảo vệ) và một `extraRoutes` giàu ngữ cảnh
hơn — cùng một không gian lưu trữ bền `store.ext(...)`. Lớp thuê bao dùng chúng (bản
ghi, `GET /v1/subscription`, admin đặt/xoá, cổng chặn DRM) nằm trong **lớp phủ riêng
tư** (`server/private/`), được máy chủ nạp tuỳ chọn để một bản clone sạch chạy hoàn
toàn mở. Tái dùng hạ tầng khoá thiết bị, yêu cầu đã ký và ký license sẵn có.

**Giai đoạn 1b — Nối client (xong).** `secureSubscription()` lấy token qua đường yêu
cầu đã ký sẵn có, cache offline và xác minh với khoá license đã ghim (tái dùng
`LicenseVerifier`), phơi ra dưới dạng `features` để SDK và UI `Reader` ẩn/hiện ký tin
cậy và báo lỗi sớm. Với máy chủ mở không có lớp phủ, nó trả về gói miễn phí.

**Giai đoạn 2 — Ký tin cậy (xong).** Một CA tự quản (gốc + trung gian cấp phát,
ECDSA P-256) và một TSA RFC-3161 tự chạy nằm trong lớp phủ riêng tư. Cặp khoá sinh
trên thiết bị (Android Keystore / iOS Secure Enclave, không xuất được) → CSR → máy
chủ cấp chứng chỉ ngắn hạn cho người thuê bao `signing` (`POST /v1/signing/certificate`),
máy chủ — chứ không phải CSR — đặt danh tính. `PdfSigner` ký cục bộ bằng khoá phần
cứng và nhúng dấu thời gian tin cậy (`POST /v1/signing/timestamp`) để chữ ký PAdES
còn hiệu lực sau khi chứng chỉ ngắn hạn hết hạn (PAdES-T). Người xác minh ghim chuỗi
CA (`GET /v1/signing/ca`); phơi ra qua `signPdf(..., { trusted: true })`. Đường
`{ alias }` và `{ pkcs12 }` không bị đụng tới, và máy chủ mở không có lớp phủ sẽ
lui về CAdES-BES.

**Giai đoạn 3 — Thanh toán (xong).** Nhà cung cấp **Stripe** (web/SaaS:
người thuê bao là nhà phát triển/doanh nghiệp mua quyền truy cập backend lưu trữ,
nên không bị nền tảng cắt phí). **Giai đoạn 3a:** một webhook Stripe trong
lớp phủ riêng tư (`POST /v1/billing/stripe/webhook`) ánh xạ các sự kiện vòng đời
thuê bao lên chính những bản ghi thuê bao mà admin ghi — một lần thanh toán, chứ
không phải con người, cấp và thu hồi tính năng. Chữ ký được xác minh bằng Node
crypto (không cần Stripe SDK); cấu hình bằng `STRIPE_WEBHOOK_SECRET` + map
`STRIPE_PRICES`. **Giai đoạn 3b:** `POST /v1/billing/checkout` khởi tạo
phiên Stripe Checkout cho một gói mà máy chủ bán (mang theo id tài khoản để
webhook liên kết khách hàng), và `POST /v1/billing/portal` mở cổng khách hàng
Stripe cho tài khoản đã liên kết — cả hai đều yêu cầu đăng nhập, đều dùng `fetch`
mã hoá form (vẫn không cần SDK), URL quay lại do env ấn định. **Giai đoạn 3c:**
một catalog công khai `GET /v1/billing/plans` (price, features, cùng
name/amount/interval từ Stripe API) để ứng dụng liệt kê thay vì hardcode price
id. Toàn bộ vòng đã chạy: thanh toán → webhook → tính năng, checkout, portal,
catalog.

**Giai đoạn 4 — Gia cố (đang làm).** **Giai đoạn 4a:** thu hồi chứng chỉ bằng
CRL. CA ghi lại mọi chứng chỉ ký đã cấp và ký một danh sách thu hồi
(`GET /v1/signing/crl`, DER, phục vụ công khai) cho các serial mà admin (ở
production là webhook thanh toán khi huỷ) thu hồi theo tài khoản hoặc theo
thiết bị; chứng chỉ cấp ra mang điểm phân phối CRL khi cấu hình URL công khai.
**Giai đoạn 4b xong:** xác thực dài hạn (PAdES-LT). Máy chủ gói sẵn vật liệu
xác thực — chuỗi CA, chứng chỉ TSA và CRL hiện hành (`GET /v1/signing/validation`,
base64 DER) — và ứng dụng nhúng nó, cùng chứng chỉ ký của chính mình, thành một
**Document Security Store** trong PDF đã ký, trong cùng lần cập nhật tăng dần với
chữ ký. Nhờ đó một chữ ký tin cậy vẫn xác thực được offline rất lâu sau khi chứng
chỉ sống ngắn hết hạn, không cần tải thêm gì. **Giai đoạn 4c xong:** đo mức dùng.
Mỗi chứng chỉ ký được cấp và mỗi dấu thời gian được tạo đều được tính cho tài
khoản trong `store.ext('usage')`, gom theo tháng UTC; admin đọc mức dùng của một
tài khoản hoặc tổng theo tháng trên toàn bộ tài khoản. **Giai đoạn 4d xong:** áp
hạn mức trên chính các bộ đếm đó. Một hạn mức tháng theo hạng (từ env
`SIGNING_QUOTAS`, hạng → sự kiện → mức) được kiểm trước khi cấp chứng chỉ hay dấu
thời gian; yêu cầu vượt mức nhận `429 quota_exceeded`, và vì sự kiện chỉ được tính
khi thành công nên việc từ chối không tốn gì. Hạng/sự kiện không đặt mức là không
giới hạn, mức `0` chặn tất cả, và áp hạn mức tắt hẳn khi `SIGNING_QUOTAS` không được
đặt hoặc ở chế độ `off`. `GET /v1/signing/quota` báo mức, mức đã dùng và còn lại để
ứng dụng hiển thị "đã dùng X trên Y trong tháng". **Giai đoạn 4e xong:** dấu thời
gian tài liệu (PAdES-LTA). Sau khi ghi chữ ký PAdES-LT, ứng dụng nối thêm một
`/DocTimeStamp` (ETSI.RFC3161) trong một bản cập nhật tăng dần thứ hai — một token
RFC-3161 phủ toàn bộ tài liệu (gồm cả chữ ký và DSS), từ cùng TSA
(`POST /v1/signing/timestamp` trên digest của byte-range; không cần endpoint mới).
Việc này neo tài liệu theo thời gian để có thể lưu trữ và đóng dấu lại khi thuật
toán cũ đi. Tự động cho mọi chữ ký tin cậy; nếu TSA không trả lời, giữ tài liệu
PAdES-LT. **Giai đoạn 4f xong:** gia hạn dấu thời gian lưu trữ.
`extendSignature(input, output)` nối thêm một bản xác thực mới — CRL hiện hành,
chứng minh chứng chỉ TSA của dấu thời gian trước chưa bị thu hồi — và một
`/DocTimeStamp` mới phủ toàn bộ tài liệu, mở rộng (không thay) DSS cũ nên vật liệu
trước vẫn được giữ. Chạy định kỳ, nó tạo một chuỗi dấu thời gian chồng lấn, nên
chữ ký vẫn xác thực được vô thời hạn khi từng chứng chỉ TSA và thuật toán băm cũ
đi. Cần `secureLogin` và tính năng `signing` (tạo một token TSA, được đo và kiểm
hạn mức như mọi dấu thời gian).

**Đã kiểm chứng bằng bên thứ ba.** Toàn bộ stack ký được kiểm bằng một trình xác
thực độc lập. Bộ ký iOS thật (chính mã `PdfSigner`/CMS/cập-nhật-tăng-dần của nó,
biên dịch thành công cụ dòng lệnh) đã ký một PDF mới bằng chứng chỉ do CA cấp, một
dấu thời gian RFC-3161 lấy trực tiếp từ TSA, và gói DSS — tạo ra một tài liệu
PAdES-T và một PAdES-LT. **pyHanko** (trình xác thực PAdES mã nguồn mở tham chiếu),
chỉ tin gốc CA, báo cả hai là `INTACT:TRUSTED, TIMESTAMP_TOKEN<INTACT:TRUSTED>,
UNTOUCHED`, phủ toàn bộ tệp; trình LTV riêng của nó xác thực tệp PAdES-LT ngoại
tuyến (`PADES_LT`, kết luận true), dùng CRL nhúng để kiểm thu hồi hard-fail. openssl
độc lập xác nhận đường dẫn leaf→trung gian→gốc, chữ ký và tính mới của CRL, điểm
phân phối CRL trong leaf, và EKU `id-kp-timeStamping` critical duy nhất của chứng
chỉ TSA. Vậy chữ ký ứng dụng tạo ra là PAdES đúng cấu trúc và xác thực được bằng
công cụ bên thứ ba theo chuẩn. Bản PAdES-LTA cũng được kiểm theo cách đó: trình
`PADES_LTA` của pyHanko báo chữ ký `INTACT:TRUSTED, …, EXTENDED_WITH_LTA_UPDATES`
và `/DocTimeStamp` nhúng là intact, valid, trusted. Một tài liệu đã gia hạn (một
`/DocTimeStamp` thứ hai do `extendSignature` thêm, trên một DSS đã mở rộng) cũng
xác thực theo cách đó, với chuỗi dấu thời gian nguyên vẹn.

**Tinh chỉnh ân hạn offline (xong).** Token quyền lợi mang `graceUntil` (mặc định
14 ngày sau lease, env `SUBSCRIPTION_GRACE_MS`, giới hạn tại hạn của thuê bao); các
client giữ token đã cache khi offline tới `graceUntil` thay vì chỉ tới lease. Xem
*Ân hạn offline* ở trên.

**Còn lại:** không còn gì trong nhánh ký tin cậy / quyền lợi — Phase 4 đã đủ tính
năng. Thanh toán (Stripe) vẫn là hạng mục Phase 3 còn mở, dùng để điều khiển các bản
ghi này khi chạy thật.

## 7. Mô hình dữ liệu

Một bản ghi thuê bao cho mỗi tài khoản, do lớp phủ riêng tư giữ trong không gian mở
rộng của máy chủ mở (`store.ext('subscriptions')[userId]`, được lưu cùng phần còn
lại của db):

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
`DELETE /admin/users/:userId/subscription` — cả hai do lớp phủ thêm vào. Ở production
những thao tác này do webhook thanh toán điều khiển, không phải làm tay.

## 8. Câu hỏi còn mở

Những quyết định định hình các giai đoạn sau:

1. **Nhà cung cấp thanh toán** *(đã chốt: Stripe, web/SaaS)* — người thuê bao là
   nhà phát triển/doanh nghiệp mua quyền truy cập backend lưu trữ (một thương vụ
   SaaS B2B), nên không bị nền tảng cắt phí và có sẵn cổng khách hàng. App Store /
   Play IAP (qua RevenueCat, cắt 15–30 %) chỉ cần nếu bán cho người dùng cuối
   trong một ứng dụng tiêu dùng; có thể thêm sau, song song với Stripe, nếu cần.
2. **Chiến lược CA** *(đã chốt: CA trung gian tự quản)* — lớp phủ tự chạy gốc +
   trung gian cấp phát. Người xác minh tin chữ ký bằng cách ghim CA đó; tin cậy bên
   thứ ba (một CA được ký chéo công khai) là lựa chọn sau.
3. **Cơ quan dấu thời gian** *(đã chốt: TSA RFC-3161 tự chạy)* — lớp phủ tự chạy
   TSA, chứng chỉ của nó chuỗi tới cùng CA, thay vì proxy một TSA thương mại.
