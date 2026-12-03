# Server sách mẫu

[English](README.md)

Server Express mã hoá sách ngay khi upload và gửi tới reader theo từng đoạn đã mã hoá, kèm license gắn với thiết bị và có chữ ký. Một đường link bị lộ, một token phiên bị đánh cắp, một bản sao cache của app hay một bản dump database đều không đủ để lấy được sách. Server chỉ dùng module `crypto` có sẵn của Node; Express là dependency duy nhất.

```bash
npm install                                   # ở thư mục gốc của repo
npm run setup-demo --workspace server -- ../fixtures/book.pdf   # user demo + sách đã mã hoá
npm run server                                # http://127.0.0.1:3100
npm run demo --workspace server -- ../fixtures/book.pdf         # đóng vai điện thoại, so từng byte
npm test --workspace server                   # 73 test: DRM, tin cậy thiết bị, sao lưu ghi chú, trợ lý AI, kiểm tra link, luồng hợp lệ, các kiểu tấn công
```

`setup-demo` tạo user `reader@example.test` với mật khẩu sinh ngẫu nhiên, ghi vào `server/data/demo-user.json`. Mọi thứ trong `server/data/` (user, khoá đã bọc, sách đã mã hoá, bí mật của bản demo, audit log) đều bị git bỏ qua.

## Bí mật

| Biến | Là gì | Bản demo dùng tạm |
| --- | --- | --- |
| `MASTER_KEYS`, `ACTIVE_MASTER_KEY` | Master key dùng để bọc khoá nội dung của sách, `{"id":"<base64 32 byte>"}` | `data/master-keys.json` |
| `LICENSE_SIGNING_KEY` | Khoá riêng ECDSA P-256 (PEM) để ký license | `data/license-signing-key.pem` |
| `GOOGLE_SAFE_BROWSING_KEY` | Google Safe Browsing để kiểm tra link (chỉ gửi tiền tố hash) | không có: chỉ dùng danh sách chặn |
| `ANTHROPIC_API_KEY` | Khoá Claude API của trợ lý AI (`AI=off` để tắt; mỗi ngày `AI_DAILY_LIMIT` câu hỏi và `AI_DAILY_BUDGET_USD` cho mỗi người, mặc định 100 và 2 USD, `AI_SERVER_DAILY_BUDGET_USD` cho cả server, mặc định 100 USD) | không có: trợ lý trả 503 |
| `ADMIN_TOKENS` | Các token cho `/admin`, ngăn cách bằng dấu phẩy | `data/admin-token.txt` |
| `TRUST_PROXY` | Khi đứng sau proxy: số hop tin cậy (hoặc `loopback`) để lấy địa chỉ client, dùng cho giới hạn đăng nhập | không tin |

Mỗi khi dùng giá trị tạm của bản demo, server đều in cảnh báo. Khi chạy thật, hãy giữ chúng trong trình quản lý bí mật, hoặc tốt hơn là thay master key bằng KMS (xem bên dưới).

## DRM

### Mã hoá lúc upload

1. **Upload:** `PUT /admin/books?title=…` với body là file PDF. File được ghi xuống đĩa theo dạng stream và tính hash ngay trên đường đi (cuốn 500 MB không bao giờ nằm trọn trong RAM), được kiểm tra đúng là PDF (header `%PDF-`, `%%EOF` ở cuối), và bị từ chối nếu quá 2 GB. File đã có trong kho (cùng SHA-256) không bị mã hoá lần hai.
2. **Mã hoá:** mỗi cuốn sách có một khoá nội dung 256 bit ngẫu nhiên. File PDF được cắt thành các đoạn 256 KiB, mỗi đoạn mã hoá AES-256-GCM (nonce = `noncePrefix ‖ số thứ tự đoạn`, dữ liệu xác thực kèm theo `"<bookId>:<số thứ tự>"`). Cuốn sách thử nghiệm 455 MB mã hoá trong chưa tới một giây.
3. **Lưu khoá:** khoá nội dung được bọc bằng master key đang dùng (AES-256-GCM, gắn với mã sách) và chỉ dạng đã bọc được lưu lại. File upload tạm bị xoá.

Không có khoá thì file đã mã hoá vô dụng, nên đặt được trên CDN hoặc object storage.

### Quản lý khoá (envelope encryption)

- `db.json` chỉ giữ `{ kek, wrapped, noncePrefix }` cho mỗi cuốn, không bao giờ có khoá. Riêng một bản dump hay bản sao lưu database không làm lộ cuốn sách nào.
- **Xoay vòng:** thêm master key vào `MASTER_KEYS`, đặt nó làm `ACTIVE_MASTER_KEY`, khởi động lại, rồi gọi `POST /admin/keys/rewrap`. Mọi khoá sách được bọc lại (32 byte mỗi khoá); các file sách đã mã hoá không bị đụng tới. Sau đó có thể bỏ master key cũ.
- Khoá do phiên bản cũ lưu ở dạng trần được tự động bọc lại khi server khởi động.
- **Dùng KMS:** `keys.js` chỉ cần hai hàm, `wrap(dataKey, bookId)` và `unwrap(record, bookId)`. AWS KMS, Google Cloud KMS hoặc HashiCorp Vault Transit đều cung cấp hai hàm này, và khi đó master key không bao giờ đi vào server.

### API quản trị

```
PUT    /admin/books?title=…                upload PDF (body: file), mã hoá ngay khi nhận
GET    /admin/books
DELETE /admin/books/:id                    xoá sách và khoá của nó (crypto-shredding)
POST   /admin/users                        { email, password (từ 10 ký tự) }
GET    /admin/users
PUT    /admin/users/:userId/books/:bookId  cấp quyền đọc, kèm chính sách
DELETE /admin/users/:userId/books/:bookId  thu hồi quyền đọc
POST   /admin/keys/rewrap                  bọc lại mọi khoá sách bằng master key đang dùng
GET    /admin/devices                      thiết bị kèm kết quả xác thực khoá, nền tảng và dấu hiệu can thiệp
GET    /admin/alerts                       các cảnh báo mới nhất (xác thực, nền tảng, can thiệp, hạn mức)
GET    /admin/links/blocklist              tên miền bị chặn bởi /v1/links/check (PUT: thay toàn bộ, mỗi dòng một tên miền)
GET    /admin/ai/usage                     mức dùng trợ lý AI theo người và ngày (số lượt, token, chi phí ước tính)
POST   /admin/trace                        ảnh chụp màn hình bị lộ (body PNG) → license, người dùng và thiết bị
```

Dùng `Authorization: Bearer <admin token>`, so sánh trong thời gian không đổi. Mọi thay đổi được ghi nối vào `data/audit.jsonl` kèm thời điểm, token (tiền tố hash), IP và chi tiết. Xoá sách là xoá luôn khoá của nó: mọi bản sao file đã mã hoá còn sót trong bản sao lưu, CDN hay điện thoại đều thành dữ liệu vô nghĩa.

### Chính sách

Quyền đọc (`PUT /admin/users/:userId/books/:bookId`) đi kèm một chính sách:

| Trường | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `kind` | `purchase` | `rental` (thuê) kết thúc tại `expiresAt` (ngày ISO hoặc ms) |
| `offlineDays` | `7` | License dùng được bao lâu khi không kết nối server; `0` nghĩa là chỉ đọc online (license hạn 1 giờ) |
| `maxDevices` | `3` | Số thiết bị cùng giữ license còn hiệu lực cho cuốn này; thiết bị vượt mức nhận `409 device_limit` |
| `canPrint`, `canCopy` | `false` | Gửi tới reader trong license |
| `watermark` | `true` | Reader vẽ dấu của người dùng lên mọi trang |

License không bao giờ dài hơn thời hạn thuê. Đổi hoặc thu hồi quyền đọc sẽ thu hồi ngay các license của người dùng cho cuốn đó.

### License có chữ ký

`POST /v1/books/:id/license` trả về license được ký bằng ECDSA P-256 trên dạng JSON chuẩn hoá (khoá sắp xếp, không khoảng trắng). License chứa thiết bị, hạn dùng, quyền, watermark và khoá nội dung đã bọc bằng khoá RSA của thiết bị. Khoá công khai nằm ở `GET /v1/license-key`.

App tin khoá mà nó đóng gói sẵn (`licenseKey` của `secureLogin`), nếu không có thì ghim khoá của server ở lần dùng đầu, và kiểm tra chữ ký mỗi khi nhận license hoặc đọc license từ đĩa. License bị sửa trên máy (hạn dài hơn, `canCopy: true`) sẽ không hợp lệ, kể cả khi offline.

### Thu hồi

- Khi có mạng, app hỏi `GET /v1/licenses/:id` lúc mở sách. Nếu license đã bị thu hồi, app xoá license, các đoạn sách đã lưu và thumbnail, rồi báo quyền đọc đã kết thúc.
- Request lấy đoạn sách bằng license đã bị thu hồi nhận `403 license_revoked`, hoặc `access_ended` / `license_expired`, và app xoá sách khi đóng lại.
- Khi offline, license còn dùng được tới hết thời gian offline: đó chính là mục đích của khoảng thời gian này.

### Watermark

License mang dòng `re•••@example.test · <tiền tố mã license>`, và reader vẽ nó mờ, chéo trên mọi trang. Ảnh chụp màn hình hay ảnh chụp bằng máy khác vẫn cho biết bản này của ai mà không lộ đầy đủ địa chỉ email, và mã license dẫn tới người dùng cùng thiết bị trong database.

**Chưa làm: đóng dấu vào file PDF ở phía server.** Server có thể ghi dấu thẳng vào PDF, cách này vẫn còn nguyên kể cả khi reader bị bẻ trên máy root. Nhưng khi đó mỗi người cần một bản mã hoá riêng (455 MB cho cuốn sách thử nghiệm, mã hoá cho từng người), và muốn ghi vào PDF an toàn thì cần thư viện xử lý PDF (qpdf, pdf-lib). Đáng làm cho những đầu sách giá trị cao; watermark của reader đã đủ cho các kiểu lộ thường gặp.

## Tin cậy thiết bị (DRM nâng cao)

Năm lớp bảo vệ chồng lên phần DRM ở trên, mỗi lớp có một biến môi trường để bật tắt: có thể bắt đầu ở `log` (ghi lại và cảnh báo) rồi chuyển sang `require` (từ chối) khi đã biết thiết bị của người dùng trông thế nào.

### 1. Xác thực khoá (`ATTESTATION=off|log|require`, mặc định `log`, là `require` khi `NODE_ENV=production`)

App tạo khoá kèm challenge dùng một lần của server (`GET /v1/attestation/challenge`), trong StrongBox nếu máy có, không thì trong TEE, rồi gửi chuỗi chứng chỉ của khoá. Server tự đọc DER, không cần thư viện, và kiểm tra:

- chuỗi dẫn tới một trong các root xác thực của Google (`src/attestation-roots.json`), và không chứng chỉ nào nằm trong danh sách thu hồi của Google (`data/attestation-status.json`, làm mới mỗi ngày);
- chứng chỉ lá xác nhận đúng khoá đang đăng ký, với challenge của mình, nằm trong phần cứng an toàn (TEE hoặc StrongBox, không phải phần mềm);
- máy khoá bootloader và boot đã xác minh (root of trust), cùng mức bản vá bảo mật;
- app: `ATTEST_PACKAGES` (tên package) và `ATTEST_CERT_DIGESTS` (SHA-256 của chứng chỉ ký app), phân cách bằng dấu phẩy. Chế độ `require` không khởi động nếu thiếu một trong hai: thiếu chúng thì app nào trên máy thật cũng qua.

Kết quả lưu trong bản ghi thiết bị (`GET /admin/devices`). Ở chế độ `require`, thiết bị không đạt thì không đăng ký được, còn thiết bị đã đăng ký trước đó không nhận được license (403 `device_not_trusted`). Đo thực tế: Redmi Note 8 Pro xác thực khoá trong TEE, và bị từ chối vì bootloader đã mở khoá.

### 2. Khoá nội dung không bao giờ nằm trong app (Android 9+)

Thiết bị đăng ký thêm khoá thứ ba, một khoá RSA `PURPOSE_WRAP_KEY` trong Keystore. License khi đó mang khoá nội dung dưới dạng `SecureKeyWrapper` (`src/securekey.js`): khoá AES được mã hoá bằng một khoá AES tạm, khoá tạm này được bọc bằng RSA-OAEP (SHA-256, MGF1-SHA-1), kèm danh sách quyền chỉ cho phép giải mã AES-256-GCM. Keystore tự mở bọc và nhập khoá (`WrappedKeyEntry`): khoá của sách chỉ tồn tại bên trong phần cứng an toàn, app giải mã các đoạn bằng một tham chiếu tới khoá mà nó không đọc được. Máy cũ hơn quay về cách bọc RSA của phần DRM ở trên; `ATTEST_REQUIRE_KEY_IMPORT=1` coi thiết bị không có khoá nhập là không qua xác thực, để app bị sửa không thể bỏ bước này mà nhận khoá tự mở trong bộ nhớ. Đo thực tế: nhập khoá mất 30 đến 37 ms, một lần cho mỗi cuốn.

### 3. Dấu hiệu can thiệp và làm rối mã (`INTEGRITY=log|require`, mặc định `log`)

Mỗi lần xin license, và mỗi lần kiểm tra license trước khi mở lại sách, app gửi kèm (trong body đã ký) những gì `IntegrityCheck.kt` thấy: debugger, tracer (`TracerPid`), Frida (thư viện của nó trong `/proc/self/maps`, cổng 27042), Xposed hoặc LSPosed, file `su`, test-keys, máy ảo, bản build debuggable. Server ghi chúng vào thiết bị và phát cảnh báo `integrity`; ở chế độ `require`, debugger hay công cụ hook nhận 403 `tampering_detected`. Bản release chạy R8 (`example/plugins/withReleaseShrinking.js`), vừa thu gọn vừa làm rối mã; luật keep của module giữ lại những gì mã native gọi theo tên.

Kẻ tấn công quyết tâm có thể giấu từng dấu hiệu: chúng làm các kiểu tấn công dễ trở nên tốn công hơn và để lại dấu vết, chứ không chứng minh được gì.

### 4. Chặn chụp màn hình (`allowScreenshots` trong chính sách, mặc định `false`)

Reader đặt `FLAG_SECURE` cho cửa sổ của nó, trừ khi license cho phép chụp màn hình: ảnh chụp, video quay màn hình và ảnh xem trước trong danh sách app gần đây đều đen, và cửa sổ bị ẩn trên màn hình không an toàn (cast, chiếu màn hình). Chính sách đặt theo từng lần cấp quyền, nên nhà xuất bản có thể cho phép chụp với một đầu sách.

Tủ sách không được `FLAG_SECURE` che, nên trang đầu của sách chỉ hiện làm bìa khi quyền cho phép: `allowCover` (mặc định `false`), dành cho sách có bìa công khai dù nội dung thì không. Đừng bật khi trang đầu chính là nội dung (thông báo, hợp đồng).

### 5. Watermark pháp chứng và cảnh báo

Ngoài watermark nhìn thấy được, reader vẽ một dấu ẩn phủ lên mọi thứ (`ForensicMark.kt`): 32 bit lấy từ mã license cùng CRC-32 của chúng, dưới dạng các chấm 2 × 2 tối hơn nền 6 mức trên 255, trong một ô 48 pixel lặp lại theo pixel màn hình. Mắt không thấy, nhưng một ảnh chụp hay video quay màn hình bị lộ ra ngoài (từ máy được phép chụp hoặc đã vượt `FLAG_SECURE`) sẽ dẫn ngược về license của nó:

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" --data-binary @leak.png http://127.0.0.1:3100/admin/trace
# → { fingerprint, confidence, license: { id, bookId, … }, user: { email }, device: { name, attestation } }
```

Bộ giải mã (`src/watermark.js`, có sẵn phần đọc PNG) lấy trung bình từng vị trí của ô trên toàn ảnh, bỏ qua mép chữ và hình, và chỉ trả lời khi CRC khớp với độ tách rõ ràng. Đo thực tế: ảnh chụp thật từ Redmi truy ra với độ tin cậy 129 (tối thiểu là 3), vùng cắt 250 × 330 pixel vẫn truy được, 50/50 trang thử có chữ và hình, và không nhận nhầm trên trang không có dấu. Dấu không còn sau khi chụp màn hình bằng máy ảnh, đổi kích thước hay nén JPEG mạnh: watermark nhìn thấy được lo những trường hợp đó.

`GET /admin/alerts` liệt kê những gì cần xem: xác thực khoá hoặc xác thực nền tảng thất bại, dấu hiệu can thiệp, hết hạn mức trong ngày.

### Play Integrity và App Attest (`PLATFORM_INTEGRITY=off|log|require`)

Đánh giá của chính nền tảng lúc đăng ký, dùng cùng challenge (`src/platform-integrity.js`). Mặc định tắt cho tới khi cấu hình; những gì bạn cần chuẩn bị:

**Android, Play Integrity.** Chỉ có ý nghĩa với app cài từ Google Play.

1. Play Console: liên kết app với một project Google Cloud (App integrity → Play Integrity API), và bật Play Integrity API trong project đó.
2. Google Cloud: tạo một service account, tải khoá JSON của nó về và giữ như một bí mật.
3. App: thêm `implementation "com.google.android.play:integrity:<version>"` và truyền số project: `secureLogin(server, email, password, { cloudProjectNumber })`. Module gọi thư viện qua reflection, nên app nào không cần thì không phải mang theo gì.
4. Server: `PLAY_INTEGRITY_PACKAGE=<package>`, `PLAY_INTEGRITY_SERVICE_ACCOUNT=<đường dẫn khoá JSON>`, tuỳ chọn `PLAY_INTEGRITY_LICENSED=1` (người dùng có app từ Play).

Server nhờ Google giải mã token rồi kiểm tra package, nonce (base64url của `SHA256(challenge + "|" + signKey + "|" + wrapKey)`, các khoá đúng như được gửi: token không dùng được cho khoá khác), tuổi của token (5 phút), `PLAY_RECOGNIZED` và `MEETS_DEVICE_INTEGRITY`.

**iOS, App Attest.** Module tự làm khi server yêu cầu toàn vẹn nền tảng. Với `ATTESTATION=require`, một chứng thực App Attest hợp lệ thay cho xác thực khoá của Android; nó bảo đảm cho app, không bảo đảm nơi cất khoá.

1. Xcode: capability App Attest (`com.apple.developer.devicecheck.appattest-environment`: `production` hoặc `development`).
2. App: `DCAppAttestService.shared.generateKey`, rồi `attestKey(keyId, clientDataHash: SHA256(challenge + "|" + signKey + "|" + wrapKey))` (các chuỗi đúng như khi gửi, mã UTF-8), nên chứng thực vô giá trị với khoá khác, và gửi `platform: { kind: "appattest", challenge, keyId, attestation }` (base64) cùng lúc đăng ký.
3. Server: `APP_ATTEST_APP_ID=<team id>.<bundle id>`, `APP_ATTEST_ROOT=<đường dẫn Apple_App_Attestation_Root_CA.pem>` (tải ở https://www.apple.com/certificateauthority/), `APP_ATTEST_ENV=production|development`.

Server xác minh offline: chuỗi chứng chỉ lên tới root của Apple, nonce trong chứng chỉ lá, key id, hash của app id, bộ đếm bằng 0 và môi trường.

Đã kiểm thử: Play Integrity với một bản giả lập API của Google (kiểm cả assertion OAuth), App Attest với chuỗi chứng chỉ dựng đúng cách Apple dựng nhưng dưới một root thử nghiệm, và việc đăng ký ở chế độ `require`. Trên Redmi, ở chế độ `log`, thiết bị đăng ký được và server ghi lại lý do không có đánh giá (app demo không kèm thư viện Play). Cả hai chưa thể kiểm thử trọn vẹn ở đây: Play Integrity cần app phát hành qua Play Console với project Cloud của bạn, App Attest cần tài khoản Apple Developer, máy Mac và iPhone.

## Chống được gì

| Mối đe doạ | Cách chặn |
| --- | --- |
| Lộ link tải | Không có link cố định. Mỗi request lấy đoạn sách đều kèm token phiên và chữ ký của thiết bị |
| Lộ token phiên hoặc cookie | Không dùng cookie. Chỉ có token thì nhận 401: mỗi request còn được ký bằng khoá ECDSA P-256 của thiết bị, nằm trong Android Keystore hoặc Secure Enclave của iOS và không xuất ra ngoài được |
| Bắt lại một request rồi phát lại, hoặc sửa range | Chữ ký bao gồm method, đường dẫn kèm query, timestamp (±60 giây), một nonce dùng một lần, license và SHA-256 của body |
| Đọc trộm đường truyền | HTTPS kèm certificate pinning khi chạy thật (`pins` của `secureLogin`). Thêm nữa, các đoạn sách là bản mã AES-256-GCM |
| Copy cache của app ra khỏi máy | Cache chứa nguyên các đoạn đã mã hoá như lúc tải về, cùng thumbnail mã hoá bằng khoá của sách. Khoá nội dung tới thiết bị ở dạng đã bọc bằng khoá RSA của nó (trong Keystore) |
| Lộ database hoặc bản sao lưu | Khoá nội dung được lưu ở dạng đã bọc bằng master key (hoặc KMS) |
| Sửa license để kéo dài hạn hoặc thêm quyền | License do server ký, app kiểm tra, kể cả khi offline |
| Thu hồi quyền đọc | Có hiệu lực ngay khi có mạng, sách trong cache bị xoá; khi offline thì tới hết thời gian của license |
| Sửa, tráo một đoạn, hoặc lấy đoạn của sách khác | Tag của GCM, với dữ liệu xác thực kèm theo là `"<bookId>:<chunkIndex>"` |
| Một tài khoản đem chia cho nhiều người | Tối đa 3 thiết bị mỗi tài khoản, giới hạn thiết bị theo từng cuốn, thu hồi được thiết bị |
| Client cào cả cuốn sách | Token bucket theo người dùng, gộp mọi thiết bị (tối đa 128 đoạn một lúc, sau đó 16 đoạn mỗi giây, khoảng 4 MB/s; app tự chờ khi gặp 429 ngắn) và hạn mức mỗi ngày theo người dùng và sách (3 lần cuốn sách, mỗi thiết bị một lần), trả về 429 kèm `Retry-After` |
| Người đọc làm lộ trang (chụp màn hình, quay màn hình) | Chặn bằng `FLAG_SECURE`; khi chính sách cho phép chụp thì truy được nhờ dấu ẩn (`/admin/trace`) |
| Người đọc chụp màn hình bằng máy ảnh | Không chặn được; truy được nhờ watermark nhìn thấy được |
| App bị sửa, debugger hay Frida lấy trang đã giải mã | Dấu hiệu can thiệp (bị từ chối khi `INTEGRITY=require`), làm rối mã bằng R8, và khoá nội dung do Keystore giữ (Android 9+) |
| Máy đã root hoặc máy ảo, app bị ký lại | Xác thực khoá (bootloader khoá, boot đã xác minh, chứng chỉ ký của mình) và Play Integrity / App Attest |

Không chặn được: kẻ tấn công quyết tâm vượt được các lớp kiểm tra trên chính máy của họ (root ẩn, kiểu hook chưa biết, khoá xác thực bị lộ) rồi đọc trang đã render từ bộ nhớ, hoặc bất kỳ ai chụp màn hình bằng máy ảnh. Không DRM nào chặn được những trường hợp đó; watermark giúp truy ra người làm lộ.

## API cho reader

```
POST   /v1/auth/login                  { email, password } → { token, expiresAt }      phiên: 1 giờ, tối đa 20 mỗi người; 429 too_many_attempts
                                       sau 5 lần sai mật khẩu của một email (hoặc 30 lần từ một địa chỉ) trong 15 phút
POST   /v1/auth/device       có ký      phiên mới cho thiết bị đã đăng ký, không cần mật khẩu (phiên hết hạn, server khởi động lại)
POST   /v1/auth/logout
GET    /v1/attestation/challenge       challenge dùng một lần (5 phút) → { challenge, mode, platform }
POST   /v1/devices          signed     { password, name, signKey, wrapKey, importKey?, attestation?, platform?, replaces? } → { deviceId, replaced }   tối đa 3; phải nhập lại mật khẩu (thiếu thì 403 password_required, sai thì tính như đăng nhập sai); `replaces`: thiết bị của chính người dùng, bị thu hồi khi khoá mới được nhận
DELETE /v1/devices/:id                 { password } hoặc có chữ ký của một thiết bị khác của người dùng → thu hồi thiết bị và các license của nó
GET    /v1/license-key                 khoá công khai dùng để ký license
GET    /v1/books                       các sách người dùng được đọc, kèm loại quyền và hạn thuê
POST   /v1/books/:id/license signed    { integrity } → license đã ký (403 rental_ended, device_not_trusted, tampering_detected; 409 device_limit)
GET    /v1/licenses/:id      có ký     → { status: active | revoked | expired }
POST   /v1/licenses/:id/check signed   { integrity } → như trên, kèm dấu hiệu can thiệp (trước khi mở lại sách)
POST   /v1/links/check                 { url } → { verdict: safe | malicious | unknown, threats, source }: danh sách chặn và Google
                                       Safe Browsing v5 (chỉ gửi tiền tố hash; src/links.js)
POST   /v1/ai/ask                      { task, pages: [{ page, text } | { page, image }], question?, selection?, history?, bookId? }
                                       → { answer, refused, model, usage, costUsd }: trợ lý đọc (src/ai.js; 403 ai_not_allowed,
                                       429 ai_daily_limit (số câu hỏi hoặc số tiền), 429 ai_busy (mỗi lần một câu), 503 khi chưa cài đặt
                                       hoặc server đã hết ngân sách trong ngày)
POST   /v1/annotations/sync            { since, annotations, progress } → { now, annotations, progress }: highlight, ghi chú, viết tay,
                                       bookmark và tiến độ đọc của người dùng; updatedAt mới hơn thắng, mục đã xoá là tombstone,
                                       trang đã đọc ở máy nào cũng giữ là đã đọc; tối đa 64 MB mỗi người (src/annotations.js)
GET    /v1/books/:id/chunks?from&count có ký + X-License-Id → các đoạn đã mã hoá (count ≤ 8)
```

Request có ký thêm các header sau, bên cạnh `Authorization: Bearer <token>`:

| Header | Giá trị |
| --- | --- |
| `X-Device-Id` | Lấy từ `POST /v1/devices` (không có khi đang đăng ký: lúc đó chữ ký chứng minh người gọi giữ khoá đang được đăng ký) |
| `X-Timestamp` | Mili giây từ 1970, lệch không quá 60 giây so với đồng hồ server |
| `X-Nonce` | 16 tới 64 ký tự ngẫu nhiên an toàn cho URL, không bao giờ dùng lại |
| `X-License-Id` | Cho request lấy đoạn sách |
| `X-Signature` | ECDSA (SHA-256) dạng DER, base64, trên chuỗi request chuẩn hoá bên dưới |

```
METHOD \n /path?query \n timestamp \n nonce \n licenseId (hoặc rỗng) \n sha256-hex(body)
```

Khoá của thiết bị, sinh ngay trên điện thoại:

| Khoá | Thuật toán | Gửi dưới dạng |
| --- | --- | --- |
| `signKey` | ECDSA P-256, `SHA256withECDSA` | X.509 SubjectPublicKeyInfo base64 (Android `getEncoded()`), hoặc điểm thô 65 byte (iOS) |
| `wrapKey` | RSA từ 2048 bit, OAEP với SHA-1 và MGF1-SHA-1 (tổ hợp mà mọi phiên bản Android Keystore đều hỗ trợ) | X.509 SubjectPublicKeyInfo base64 |

## Trước khi chạy thật

- Chỉ dùng HTTPS, có certificate pinning trong app (`pins`), và đặt server sau một proxy cung cấp IP của client cho việc giới hạn tốc độ (`TRUST_PROXY`).
- KMS cho master key và khoá ký license; dữ liệu trong database (bản mẫu này ghi lại toàn bộ `db.json`, tối đa một lần mỗi 200 ms); sách đã mã hoá trong object storage.
- Quyền quản trị đi qua SSO của bạn thay vì token cố định, và audit log được đẩy tới nơi chỉ ghi thêm được.
- Phiên, nonce và bộ đếm giới hạn tốc độ đặt trong một kho dùng chung (Redis) khi chạy nhiều tiến trình server.
- `ATTESTATION=require`, `INTEGRITY=require` và `PLATFORM_INTEGRITY=require` khi cảnh báo đã cho thấy thiết bị của người dùng trông thế nào.
- Khoá công khai của license đóng gói sẵn trong app (`licenseKey`) thay vì ghim ở lần dùng đầu.
- Theo dõi `GET /admin/alerts`, hoặc chuyển nó tới hệ thống cảnh báo của bạn.
- Khác với bản mẫu này, không bao giờ phục vụ PDF chưa mã hoá (`PLAIN_BOOKS_DIR` chỉ dùng cho benchmark PDFium).
