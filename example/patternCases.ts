/** Texts and what should be found in them (invented data), for the `detect` demo. */
export const PATTERN_CASES: [string, string[]][] = [
  // Emails
  ['Email: a.b+c@example.com, sales@mail.example.co.uk.', ['email:a.b+c@example.com', 'email:sales@mail.example.co.uk']],
  ['(lien.he@cong-ty.com.vn)', ['email:lien.he@cong-ty.com.vn']],
  ['a..b@example.com and x@y', []],
  // Web addresses
  ['Xem https://example.com/a(b)?x=1&y=2).', ['uri:https://example.com/a(b)?x=1&y=2']],
  ['www.example.org/path, example.vn/help.', ['uri:https://www.example.org/path', 'uri:https://example.vn/help']],
  ['cổng dichvucong.gov.vn', ['uri:https://dichvucong.gov.vn']],
  ['README.md, main.py, v1.2.3, 3.5.vn1, file.name', []],
  ['Hết câu.Vn mới. Tp.Hcm. U.S. e.g. 10.5', []],
  ['http://localhost-only and https://', []],
  // Phone numbers
  ['ĐT: 0912 345 678', ['phone:0912345678']],
  ['0912.345.678 - 0987-654-321', ['phone:0912345678', 'phone:0987654321']],
  ['(024) 3825 1234', ['phone:02438251234']],
  ['+84 (0)24 3825 1234', ['phone:+842438251234']],
  ['+84 912 345 678', ['phone:+84912345678']],
  ['0203 3634669', ['phone:02033634669']],
  ['Hotline 1900 1234, 1800 555 888', ['phone:19001234', 'phone:1800555888']],
  ['Tel: +44 20 7946 0958', ['phone:+442079460958']],
  ['Mã số thuế: 0101234567', []],
  ['MST 0312345678, CCCD: 001099012345', []],
  ['Số tài khoản: 0912345678', []],
  ['5701234567 0123456789 091234567', []],
  ['Order 0912345678901', []],
  ['Năm 2019-2020, 1.234.567.890 đồng', []],
  // Dates
  ['ngày 13 tháng 11 năm 2026', ['date:2026-11-13']],
  ['13/11/2026, 2026-11-13, 1.2.2026', ['date:2026-11-13', 'date:2026-11-13', 'date:2026-02-01']],
  ['31/02/2026, 13/13/2026, 1/2/2026/3, 90/2026/TT', []],
  // Addresses
  ['Địa chỉ: Số 12 đường Nguyễn Trãi, Phường 5, Quận 3, TP. Hồ Chí Minh. Điện thoại: 0912345678', ['address:Số 12 đường Nguyễn Trãi, Phường 5, Quận 3, TP. Hồ Chí Minh', 'phone:0912345678']],
  ['tại 45/6A Lê Lợi, P. Bến Nghé, Q.1, TP.HCM;', ['address:45/6A Lê Lợi, P. Bến Nghé, Q.1, TP.HCM']],
  ['Tổ 16, khu Bí Giàng, phường Uông Bí, thành phố Quảng Ninh, số điện thoại: 0912345678', ['address:Tổ 16, khu Bí Giàng, phường Uông Bí, thành phố Quảng Ninh', 'phone:0912345678']],
  ['Số 5 đường Láng,\nphường Láng Thượng, quận Đống Đa, Hà Nội', ['address:Số 5 đường Láng, phường Láng Thượng, quận Đống Đa, Hà Nội']],
  ['Có 12 Chương, trong đó 3 chương về thuế, và phần cuối.', []],
  // Seen wrong on a real document.
  ['THUẾ CƠ SỞ 4 THÀNH PHỐ QUẢNG NINH CỘNG HOÀ XÃ HỘI CHỦ NGHĨA VIỆT NAM Độc lập - Tự do, ngày 02 tháng 11 năm 2026', ['date:2026-11-02']],
  ['địa chỉ: Số 63 đường Vạn Triều, phường Đông Mai, thành phố Quảng Ninh đã hoàn thành nghĩa vụ nộp thuế, theo quy định.', ['address:Số 63 đường Vạn Triều, phường Đông Mai, thành phố Quảng Ninh']],
  ['Số 8 phố Huế, quận Hai Bà Trưng, Hà Nội\nĐiện thoại: 024 3825 1234', ['address:Số 8 phố Huế, quận Hai Bà Trưng, Hà Nội', 'phone:02438251234']],
  ['Gồm 3 Chương, 12 Điều, Phần Kết luận', []],
  ['Luật số 108 Quốc hội, ngày 10 tháng 12 năm 2025', ['date:2025-12-10']],
];
