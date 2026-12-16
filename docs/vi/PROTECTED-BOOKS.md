# Sách bảo vệ

[English](../en/PROTECTED-BOOKS.md) | **Tiếng Việt**

Liên quan: [Kiến trúc](ARCHITECTURE.md), [Hướng dẫn tích hợp](INTEGRATION.md), [server/README.md](../../server/README.md)

Sách bảo vệ được đọc từ server của bạn mà file PDF không bao giờ nằm trên máy ở dạng rõ. Tài liệu này mô tả client trong module và server mẫu trong `server/`: thiết bị chứng minh danh tính thế nào, sách được niêm phong, gửi và lưu cache ra sao, những gì dùng được khi offline, và những tấn công nào được chặn.

## Mục lục

1. [Mục tiêu và mô hình đe doạ](#1-mục-tiêu-và-mô-hình-đe-doạ)
2. [Luồng xử lý](#2-luồng-xử-lý)
3. [Khoá thiết bị](#3-khoá-thiết-bị)
4. [Yêu cầu có chữ ký](#4-yêu-cầu-có-chữ-ký)
5. [Giấy phép](#5-giấy-phép)
6. [Chunk niêm phong](#6-chunk-niêm-phong)
7. [Cache trên máy](#7-cache-trên-máy)
8. [Đọc offline và thu hồi](#8-đọc-offline-và-thu-hồi)
9. [Chụp màn hình và rò rỉ](#9-chụp-màn-hình-và-rò-rỉ)
10. [Tín hiệu toàn vẹn](#10-tín-hiệu-toàn-vẹn)
11. [Server mẫu](#11-server-mẫu)
12. [Những gì không chặn được](#12-những-gì-không-chặn-được)

## 1. Mục tiêu và mô hình đe doạ

Link tới một file PDF, hay một token phiên, rất dễ bị chia sẻ. Thiết kế này chỉ cho dùng sách trên thiết bị mà server đã đăng ký, và chỉ khi giấy phép còn hiệu lực:

| Tấn công | Cách chặn |
| --- | --- |
| Lộ link tải hoặc token phiên | Mọi yêu cầu chunk đều được ký bằng khoá thiết bị, khoá này không thể rời phần cứng của máy |
| Phát lại hoặc sửa yêu cầu (đoạn khác, sách khác) | Chữ ký phủ phương thức, đường dẫn, query, thời điểm, nonce và nội dung; nonce được ghi nhớ, và thời điểm phải lệch không quá 60 s |
| Chép file của app sang máy khác | Cache là bản mã, và khoá để đọc được bọc bằng khoá của chính máy này |
| Sửa giấy phép trên máy | Giấy phép được server ký (ECDSA P-256) và được kiểm cả khi offline |
| Sửa một chunk hoặc chuyển nó sang vị trí hay sách khác | AES-GCM với sách và số thứ tự chunk trong dữ liệu xác thực |
| Lộ token phiên | Thêm thiết bị phải nhập lại mật khẩu, xoá thiết bị phải có mật khẩu hoặc chữ ký của một thiết bị khác của người dùng: chỉ có token thì không đăng ký được khoá của kẻ trộm |
| Dò mật khẩu | Sai 5 lần với một email (30 lần từ một địa chỉ) trong 15 phút thì phải chờ; email có tài khoản hay không đều tốn cùng thời gian và nhận cùng câu trả lời |
| Máy dùng chung, bản sao lưu | Giấy phép lưu trên máy được tách theo người dùng, nên người đăng nhập sau không đọc offline bằng giấy phép của người trước; mật khẩu kiểm khi offline dùng PBKDF2-HMAC-SHA-256 (310 000 vòng); trên iOS dữ liệu của thiết bị không đi vào bản sao lưu, và app mẫu tắt sao lưu trên Android (`allowBackup: false`) |
| Chia sẻ tài khoản | Tối đa 3 thiết bị mỗi tài khoản; mỗi thiết bị và sách chỉ một giấy phép còn hiệu lực |
| Cào cả cuốn sách | Giới hạn tốc độ theo người dùng (gộp mọi thiết bị, nên đăng ký lại không được hạn mức mới), và hạn mức mỗi ngày bằng 3 x số chunk của sách cho mỗi người |
| Chụp và quay màn hình | `FLAG_SECURE` trên Android, secure container trên iOS (bao cả trang lẫn các view của reader: Text view, sheet, câu trả lời), khi giấy phép không cho phép |
| Ảnh chụp màn hình bị lộ | Một dấu vết ẩn truy ngược được về giấy phép |
| Root, giả lập, framework hook, app bị ký lại | Key attestation và Play Integrity / App Attest khi đăng ký; tín hiệu toàn vẹn gửi kèm mỗi lần kiểm giấy phép |

## 2. Luồng xử lý

![Một cuốn sách bảo vệ](../diagrams/svg/vi/3-protected-book.svg)

1. `secureLogin(server, email, password)`: có phiên, rồi thiết bị đăng ký nếu chưa từng đăng ký.
2. Đăng ký: module tạo khoá trong Keystore (Secure Enclave trên iOS), xin server một challenge dùng một lần, rồi gửi khoá công khai kèm attestation và mật khẩu nhập lại. Module chỉ đăng ký khi đang đăng nhập; thiết bị mà server không còn biết sẽ phải đăng nhập lại.
3. Mở `{ bookId }`: một yêu cầu có chữ ký để xin giấy phép. Giấy phép mang khoá nội dung của sách, đã được bọc cho thiết bị này.
4. Khoá được nhập vào Keystore (Android 9+) hoặc mở bọc trong RAM.
5. PDFium cần byte; nguồn tải các chunk niêm phong chứa byte đó, theo lô có chữ ký, và giữ chúng trên đĩa nguyên dạng.
6. Mỗi chunk được giải mã trong RAM khi PDFium đọc tới.

## 3. Khoá thiết bị

| Khoá | Android | iOS | Dùng để |
| --- | --- | --- | --- |
| sign | EC P-256 trong Keystore (thử StrongBox trước, rồi TEE) | P-256 trong Secure Enclave (hoặc Keychain) | Ký mọi yêu cầu |
| wrap | RSA-2048, OAEP | RSA trong Keychain | Mở bọc khoá nội dung (phương án dự phòng) |
| import | RSA-2048 `PURPOSE_WRAP_KEY` (Android 9+) | không có | Nhập khoá nội dung vào Keystore |

- Khoá riêng không xuất ra được: ai chép được file của app, hay lấy được token, vẫn không ký hay mở bọc được.
- OAEP mở bọc bằng SHA-1 với MGF1-SHA-1: tổ hợp duy nhất mọi phiên bản Android Keystore đều hỗ trợ.
- Hai ô khoá: khoá mới được tạo ở ô còn lại và chỉ dùng khi server đã chấp nhận, nên đăng ký thất bại không làm thay đổi thiết bị.
- Attestation: Android gửi chuỗi chứng thư của các khoá, tạo với challenge của server; server kiểm gốc của Google, danh sách thu hồi, TEE hoặc StrongBox, bootloader đã khoá với verified boot, tên package và chứng thư ký app. iOS dùng App Attest trên challenge và các khoá.

## 4. Yêu cầu có chữ ký

```
METHOD \n path?query \n timestamp \n nonce \n licenseId \n sha256(body)
```

Header: `X-Device-Id`, `X-License-Id`, `X-Timestamp`, `X-Nonce` (16 byte ngẫu nhiên), `X-Signature` (ECDSA). Module đo đồng hồ của server qua header `Date` và ký theo giờ server, nên máy có đồng hồ sai vẫn dùng được. Server chấp nhận lệch 60 s mỗi phía và nhớ nonce trong gấp đôi khoảng đó.

Lỗi 401 sẽ làm mới phiên bằng một yêu cầu có chữ ký, không cần mật khẩu, rồi thử lại.

## 5. Giấy phép

Giấy phép là JSON đã ký (các key được sắp xếp), gồm:

- quyền: `canPrint`, `canCopy`, `allowScreenshots`, `allowCover`, `allowAI`;
- chữ của watermark hiển thị;
- cỡ chunk, cỡ chunk niêm phong và tiền tố nonce;
- cách giao khoá (`keystore-import` hoặc `rsa-oaep`) và khoá đã bọc;
- `expiresAt`: bây giờ + số ngày offline của quyền (1 giờ nếu là 0), không bao giờ quá ngày hết hạn thuê.

Module tin khoá ký giấy phép mà app đóng gói sẵn (`licenseKey` của `secureLogin`), nếu không có thì ghim khoá của server ở lần đầu. Nó giữ giấy phép khi chữ ký còn đúng và còn hơn một giờ; trước khi dùng lại, nó gọi `POST /v1/licenses/:id/check` kèm các tín hiệu toàn vẹn:

| Server trả lời | Module làm gì |
| --- | --- |
| `active` | Dùng giấy phép |
| Không trả lời (offline, 5xx, 408, 429) | Dùng giấy phép: khoảng thời gian offline là để dành cho lúc này |
| Từ chối (4xx) | Xin giấy phép mới |

Mỗi lúc chỉ có một yêu cầu giấy phép: giấy phép mới thu hồi giấy phép trước đó của thiết bị cho cuốn sách đó.

## 6. Chunk niêm phong

| | |
| --- | --- |
| Chunk | 256 KiB của file PDF |
| Mã hoá | AES-256-GCM, tag 16 byte (một chunk niêm phong là 256 KiB + 16) |
| Nonce | Tiền tố 4 byte của sách || số thứ tự chunk (8 byte) |
| Dữ liệu xác thực | `"<bookId>:<index>"`: chunk không chuyển được sang vị trí khác hay sách khác |
| Yêu cầu | `GET /v1/books/:id/chunks?from&count`, tối đa 8 chunk mỗi lần; module xin 4 chunk một lần |
| Giao khoá | `keystore-import`: một SecureKeyWrapper được Keystore nhập vào, app chỉ giữ một handle. `rsa-oaep`: mở bọc trong RAM |

Trên server, khoá nội dung của mỗi sách lại được bọc bằng một master key; đổi master key thì bọc lại toàn bộ (`POST /admin/keys/rewrap`), và xoá sách thì xoá luôn khoá của nó.

## 7. Cache trên máy

| Cái gì | Ở đâu | Bảo vệ |
| --- | --- | --- |
| Chunk niêm phong | `cacheDir/expo-pdf-reader/books/<bookId>.sealed`, tại vị trí `index x cỡ niêm phong` | Vẫn là bản mã: cache được mã hoá mà không tốn gì thêm |
| Chunk nào đã có | `<bookId>.present` (một bit set) | Lưu khi đóng |
| Chunk đã giải mã | RAM, tối đa 16 | |
| Thumbnail | `cacheDir/expo-pdf-reader/thumbs/<docId>/<page>.bin` | AES-256-GCM bằng khoá của sách, số trang nằm trong dữ liệu xác thực |
| Giấy phép | `filesDir/expo-pdf-reader/<server>/license-<bookId>.json` | Đã ký; khoá vẫn còn bọc |

`secureClearCache()` xoá các chunk.

## 8. Đọc offline và thu hồi

- Đăng nhập offline: mật khẩu được giữ dưới dạng PBKDF2 (120.000 vòng) và được kiểm ngay trên máy khi mất mạng hoặc server trả 5xx, 408, 429.
- Đọc offline: giấy phép đã lưu được dùng tới `expiresAt`, với các chunk đã có trên đĩa.
- Thu hồi: lỗi 403 hoặc 404 khi xin giấy phép hay tải chunk sẽ xoá sách, thumbnail và khoá khỏi máy. `DELETE /v1/devices/:id` thu hồi một thiết bị và các giấy phép của nó; lần kiểm tra hoặc tải chunk kế tiếp sẽ phát hiện.

## 9. Chụp màn hình và rò rỉ

- Khi `allowScreenshots` là false: `FLAG_SECURE` trên Android; trên iOS reader nằm trong layer của một secure text field (trống trong ảnh chụp và video quay màn hình), và bị che khi màn hình đang được quay hoặc app chạy nền. iOS không có công tắc cho cả cửa sổ, nên chữ của sách do React Native vẽ (Text view, kết quả tìm, câu trả lời của trợ lý, các sheet) cũng được đặt trong một container như vậy: `Reader` tự làm; màn hình tự viết thì bọc các view đó trong `<SecureArea reader={e.reader}>` (`reader` lấy từ `onLoad`).
- `secureBenchmark` không ghi ảnh trang của sách bảo vệ ra cache, và không ghi log gì về nó.
- Watermark hiển thị, lấy từ giấy phép, lặp trên mỗi trang với độ mờ thấp.
- Dấu vết ẩn: 32 bit của `SHA-256("wm:" + licenseId)` và CRC-32 của chúng, vẽ thành các chấm 2 x 2 với alpha 6 trong ô 48 px phủ toàn view. `POST /admin/trace` với ảnh chụp bị lộ trả về giấy phép, người dùng và thiết bị. Một ảnh chụp thật được truy ra với độ tin cậy 129; ảnh cắt nhỏ tới 250 x 330 px vẫn truy được.

## 10. Tín hiệu toàn vẹn

Gửi kèm khi đăng ký và mỗi lần kiểm giấy phép: có debugger, tiến trình bị trace, app ở chế độ debuggable, Frida, Xposed hoặc LSPosed, có file `su`, test-keys, máy giả lập. Server ghi lại và tạo cảnh báo; với `INTEGRITY=require` nó từ chối khi có debugger, trace, Frida hoặc Xposed.

## 11. Server mẫu

`server/` là một app Express dùng cho phát triển và kiểm thử: xem [server/README.md](../../server/README.md) cho cách cài, biến môi trường và API quản trị.

| API cho reader | |
| --- | --- |
| `POST /v1/auth/login`, `/v1/auth/device`, `/v1/auth/logout` | Phiên (1 giờ) |
| `GET /v1/attestation/challenge`, `POST /v1/devices`, `DELETE /v1/devices/:id` | Thiết bị |
| `GET /v1/license-key`, `GET /v1/books`, `POST /v1/books/:id/license`, `GET` và `POST /v1/licenses/:id[/check]` | Sách và giấy phép |
| `GET /v1/books/:id/chunks` | Chunk niêm phong |
| `POST /v1/annotations/sync`, `POST /v1/ai/ask`, `POST /v1/links/check` | Sao lưu, trợ lý, kiểm tra link |

Server chỉ nghe ở 127.0.0.1 và không có TLS: đặt sau một proxy TLS cho mọi trường hợp ngoài việc nối điện thoại qua `adb reverse`. Phiên, nonce và bộ đếm tốc độ nằm trong RAM; người dùng, thiết bị, sách, khoá và giấy phép nằm trong `data/db.json`. 100 test (`npm test --workspace server`) phủ các tấn công ở trên, DRM, attestation, Play Integrity và App Attest, đồng bộ, trợ lý, link và dấu vết ẩn.

## 12. Những gì không chặn được

- Kẻ tấn công quyết tâm, toàn quyền trên chính thiết bị của họ, đọc được những trang thiết bị đó đọc được.
- Chụp ảnh màn hình bằng một máy khác.
- iOS: khoá nội dung nằm trong bộ nhớ của app khi sách đang mở (iOS không có cơ chế nhập khoá vào Keystore).
- Server chỉ là mẫu: một tiến trình, một file JSON, không TLS. Dịch vụ thật cần kho lưu riêng, TLS, quản lý khoá (HSM hoặc KMS trên cloud cho master key) và giám sát.
