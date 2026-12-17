#!/usr/bin/env node
/**
 * The diagrams of expo-pdf-reader, in English and Vietnamese, from one layout.
 *
 *   node docs/diagrams/build.mjs
 *   -> docs/diagrams/svg/{en,vi}/*.svg
 *
 * Each SVG embeds its draw.io model (svg-kit.mjs), so GitHub shows the picture
 * and draw.io opens the same file for editing. Edit this file, not the SVGs:
 * the next run overwrites them.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { THEMES, diagram } from './svg-kit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
THEMES.native = { fill: '#fce8e6', stroke: '#b3261e', lane: '#fff7f6' };
THEMES.server = { fill: '#e0f2f1', stroke: '#00796b', lane: '#f3fbfa' };

const heading = (d, title, sub) => {
  d.text({ x: 40, y: 36, anchor: 'start', size: 18, bold: true, bg: false, color: '#202124', text: title });
  if (sub) d.text({ x: 40, y: 58, anchor: 'start', bg: false, color: '#5f6368', text: sub });
};

/* --- 0 · overview (top of the README) ------------------------------------------ */
function overview(lang) {
  const d = diagram(1180, 430, lang);
  const { node, edge, text } = d;
  heading(d, ['expo-pdf-reader', 'expo-pdf-reader'], [
    'Native pages. The UI around them is your code, or the ready-made Reader screen.',
    'Trang là native. Phần UI xung quanh là code của bạn, hoặc màn hình Reader có sẵn.',
  ]);
  node({ id: 'app', x: 40, y: 90, w: 250, h: 120, theme: 'app', title: ['Your app', 'App của bạn'], lines: [['bars, menus, your own tools', 'thanh, menu, công cụ riêng'], ['or `expo-pdf-reader/ui`', 'hoặc `expo-pdf-reader/ui`'], '<Reader features strings … />'] });
  node({ id: 'view', x: 340, y: 90, w: 250, h: 120, theme: 'js', title: '<PdfReaderView>', lines: [['props · events · ref API', 'props · sự kiện · ref API'], ['annotations, forms, sign, search', 'chú thích, form, ký, tìm']] });
  node({ id: 'nat', x: 640, y: 90, w: 250, h: 120, theme: 'native', title: ['Native view + render thread', 'View native + luồng render'], lines: ['Kotlin · Swift', ['tiles, thumbnails, overlays', 'tile, thumbnail, lớp phủ']] });
  node({ id: 'pdfium', x: 940, y: 90, w: 200, h: 120, theme: 'media', title: 'PDFium', lines: [['C++, one lock', 'C++, một khoá'], ['render, text, forms', 'render, chữ, form']] });
  edge({ from: 'app', to: 'view', points: [[290, 150], [340, 150]] });
  edge({ from: 'view', to: 'nat', points: [[590, 150], [640, 150]] });
  edge({ from: 'nat', to: 'pdfium', points: [[890, 150], [940, 150]] });

  node({ id: 'file', x: 340, y: 270, w: 180, h: 90, theme: 'cache', title: ['File on the phone', 'File trên máy'], lines: ['{ uri: file://… }'] });
  node({ id: 'url', x: 545, y: 270, w: 180, h: 90, theme: 'cache', title: ['URL', 'URL'], lines: [['ranged reads', 'đọc theo đoạn'], ['offline cache', 'cache offline']] });
  node({ id: 'book', x: 750, y: 270, w: 210, h: 90, theme: 'server', title: ['Protected book', 'Sách bảo vệ'], lines: ['{ bookId }', ['sealed chunks, device keys', 'chunk niêm phong, khoá máy']] });
  node({ id: 'store', x: 985, y: 270, w: 155, h: 90, theme: 'cache', title: 'SQLite', lines: [['notes, progress', 'ghi chú, tiến độ']] });
  edge({ from: 'nat', to: 'file', points: [[700, 210], [700, 240], [430, 240], [430, 270]] });
  edge({ from: 'nat', to: 'url', points: [[740, 210], [740, 250], [635, 250], [635, 270]] });
  edge({ from: 'nat', to: 'book', points: [[800, 210], [800, 270]] });
  edge({ from: 'nat', to: 'store', points: [[860, 210], [860, 240], [1062, 240], [1062, 270]] });
  text({ x: 40, y: 400, anchor: 'start', bg: false, color: '#5f6368', text: ['Left: where a document comes from. Right: what the reader keeps on the phone.', 'Trái: tài liệu đến từ đâu. Phải: reader giữ gì trên máy.'] });
  return d;
}

/* --- 1 · architecture ---------------------------------------------------------------- */
function architecture(lang) {
  const d = diagram(1240, 900, lang);
  const { node, edge, text } = d;
  heading(d, ['1 · Architecture', '1 · Kiến trúc'], [
    'Three layers: JavaScript, the native module (Kotlin on Android, Swift on iOS), PDFium. Nothing of the page passes through JavaScript.',
    'Ba tầng: JavaScript, module native (Kotlin trên Android, Swift trên iOS), PDFium. Không điểm ảnh nào của trang đi qua JavaScript.',
  ]);
  node({ id: 'l1', kind: 'lane', x: 30, y: 80, w: 1180, h: 190, theme: 'js', title: 'JavaScript' });
  node({ id: 'ui', x: 60, y: 120, w: 260, h: 120, theme: 'ui', title: 'expo-pdf-reader/ui', lines: ['<Reader>', ['bars, sheets, assistant', 'thanh, sheet, trợ lý'], ['features · strings · slots', 'features · strings · slot']] });
  node({ id: 'view', x: 350, y: 120, w: 260, h: 120, theme: 'js', title: '<PdfReaderView>', lines: [['props -> native', 'props -> native'], ['13 events, ref API', '13 sự kiện, ref API'], 'ReflowReader · PdfPageImage'] });
  node({ id: 'fns', x: 640, y: 120, w: 270, h: 120, theme: 'js', title: ['Functions', 'Hàm'], lines: ['Annotations · Signatures · forms', 'signPdf · writeInkToPdf · mergePdfs', 'secureLogin · askAssistant · checkLink'] });
  node({ id: 'icons', x: 940, y: 120, w: 240, h: 120, theme: 'js', title: ['Helpers', 'Tiện ích'], lines: ['searchDocument', 'ReaderIconsProvider', 'getPreferences'] });
  edge({ from: 'ui', to: 'view', points: [[320, 180], [350, 180]] });
  edge({ from: 'ui', to: 'fns', dashed: true, points: [[190, 240], [190, 258], [775, 258], [775, 240]] });

  text({ x: 620, y: 292, text: ['Expo Modules: requireNativeViewManager / requireNativeModule("ExpoPdfReader")', 'Expo Modules: requireNativeViewManager / requireNativeModule("ExpoPdfReader")'] });

  node({ id: 'l2', kind: 'lane', x: 30, y: 310, w: 1180, h: 330, theme: 'native', title: ['Native module (Kotlin · Swift, the same files on both sides)', 'Module native (Kotlin · Swift, cùng tên file ở hai bên)'] });
  node({ id: 'rv', x: 60, y: 350, w: 260, h: 120, theme: 'native', title: 'PdfReaderView', lines: [['layout, gestures, zoom', 'bố cục, cử chỉ, zoom'], ['minimap, notes, links, ink, forms', 'minimap, ghi chú, link, bút, form'], ['UI thread', 'luồng UI']] });
  node({ id: 'pr', x: 350, y: 350, w: 260, h: 120, theme: 'native', title: 'PageRenderer', lines: [['"pdf-render" thread', 'luồng "pdf-render"'], ['priority queue, LRU cache', 'hàng đợi ưu tiên, cache LRU'], ['pages, 512 px tiles, thumbs', 'trang, tile 512 px, thumbnail']] });
  node({ id: 'doc', x: 640, y: 350, w: 270, h: 120, theme: 'native', title: 'ReaderDocument', lines: [['opens a source, docKey', 'mở nguồn, docKey'], ['thumbnails on disk', 'thumbnail trên đĩa'], ['rights, watermark', 'quyền, watermark']] });
  node({ id: 'src', x: 940, y: 350, w: 240, h: 120, theme: 'cache', title: 'RangeSource', lines: [['File · Http · offline cache', 'File · Http · cache offline'], 'SealedRangeSource', ['AES-256-GCM in memory', 'giải mã AES-256-GCM trong RAM']] });
  edge({ from: 'rv', to: 'pr', points: [[320, 410], [350, 410]] });
  text({ x: 335, y: 400, size: 10, text: 'want()' });
  edge({ from: 'pr', to: 'doc', points: [[610, 410], [640, 410]] });
  edge({ from: 'doc', to: 'src', points: [[910, 410], [940, 410]] });

  node({ id: 'ann', x: 60, y: 500, w: 260, h: 110, theme: 'cache', title: 'AnnotationStore', lines: ['SQLite · History (undo)', ['AnnotationSync', 'AnnotationSync']] });
  node({ id: 'sign', x: 350, y: 500, w: 260, h: 110, theme: 'native', title: 'PdfSigner · PdfSignatures', lines: [['incremental update, PAdES', 'cập nhật nối tiếp, PAdES'], ['verify, trust roots', 'kiểm tra, gốc tin cậy']] });
  node({ id: 'sec', x: 640, y: 500, w: 270, h: 110, theme: 'server', title: 'SecureClient · DeviceKeys', lines: [['signed requests, licenses', 'yêu cầu có chữ ký, giấy phép'], ['Keystore · Secure Enclave', 'Keystore · Secure Enclave']] });
  node({ id: 'misc', x: 940, y: 500, w: 240, h: 110, theme: 'native', title: ['Text and links', 'Chữ và link'], lines: ['TextPage · TextSearch', 'PageTargets · LinkSafety'] });
  edge({ from: 'sec', to: 'src', dashed: true, points: [[880, 500], [880, 485], [1000, 485], [1000, 470]] });

  node({ id: 'l3', kind: 'lane', x: 30, y: 660, w: 590, h: 130, theme: 'media', title: 'PDFium' });
  node({ id: 'pdf', x: 60, y: 700, w: 530, h: 70, theme: 'media', title: ['pdfreader.cpp (JNI) · PdfiumBridge.mm', 'pdfreader.cpp (JNI) · PdfiumBridge.mm'], lines: [['one recursive lock around every call · bytes read through RangeSource', 'một khoá đệ quy quanh mọi lời gọi · đọc byte qua RangeSource']] });
  edge({ from: 'pr', to: 'pdf', points: [[480, 470], [480, 485], [330, 485], [330, 700]] });

  node({ id: 'l4', kind: 'lane', x: 650, y: 660, w: 560, h: 130, theme: 'server', title: ['Your server (or the sample one)', 'Server của bạn (hoặc server mẫu)'] });
  node({ id: 'srv', x: 680, y: 700, w: 500, h: 70, theme: 'server', title: ['licenses · chunks · sync · AI · link checks', 'giấy phép · chunk · đồng bộ · AI · kiểm tra link'], lines: ['server/ (Express)'] });
  edge({ from: 'sec', to: 'srv', points: [[775, 610], [775, 700]] });
  edge({ from: 'ann', to: 'srv', dashed: true, points: [[190, 610], [190, 640], [700, 640], [700, 700]] });
  text({ x: 40, y: 830, anchor: 'start', bg: false, color: '#5f6368', text: ['Solid: calls. Dashed: optional (needs a server, or the ready UI).', 'Nét liền: lời gọi. Nét đứt: tuỳ chọn (cần server, hoặc UI có sẵn).'] });
  return d;
}

/* --- 2 · rendering ------------------------------------------------------------------- */
function rendering(lang) {
  const d = diagram(1240, 700, lang);
  const { node, edge, text } = d;
  heading(d, ['2 · From a scroll to pixels', '2 · Từ một lần cuộn tới điểm ảnh'], [
    'The UI thread draws only bitmaps it already has. Slow work runs on the render thread, and stale work is dropped.',
    'Luồng UI chỉ vẽ bitmap đã có. Việc chậm chạy trên luồng render, việc lỗi thời bị bỏ.',
  ]);
  node({ id: 'l1', kind: 'lane', x: 30, y: 80, w: 380, h: 520, theme: 'native', title: ['UI thread', 'Luồng UI'] });
  node({ id: 'l2', kind: 'lane', x: 430, y: 80, w: 460, h: 520, theme: 'media', title: ['Render thread "pdf-render"', 'Luồng render "pdf-render"'] });
  node({ id: 'l3', kind: 'lane', x: 910, y: 80, w: 300, h: 520, theme: 'cache', title: ['Bytes', 'Byte'] });

  node({ id: 'draw', x: 60, y: 120, w: 320, h: 92, theme: 'native', title: ['1 · onDraw (every frame)', '1 · onDraw (mỗi frame)'], lines: [['draws cached page bitmaps, or the thumbnail,', 'vẽ bitmap trang đã cache, hoặc thumbnail,'], ['or a placeholder; never waits', 'hoặc khung chờ; không bao giờ đợi']] });
  node({ id: 'want', x: 60, y: 250, w: 320, h: 110, theme: 'native', title: ['2 · want(keys)', '2 · want(keys)'], lines: [['tiles (zoom > 1.15, at rest)', 'tile (zoom > 1.15, khi đứng yên)'], ['then visible pages, centre first', 'rồi các trang đang thấy, giữa trước'], ['then 3 after, 2 before', 'rồi 3 trang sau, 2 trang trước']] });
  node({ id: 'q', x: 460, y: 250, w: 400, h: 110, theme: 'media', title: ['3 · priority queue', '3 · hàng đợi ưu tiên'], lines: [['priority = place in the wanted list', 'ưu tiên = vị trí trong danh sách want'], ['dropped at the front if no longer wanted,', 'bị bỏ khi tới lượt nếu không còn cần,'], ['already cached, or the document closed', 'đã có trong cache, hoặc tài liệu đã đóng']] });
  node({ id: 'render', x: 460, y: 400, w: 400, h: 92, theme: 'media', title: ['4 · PDFium renders (one lock)', '4 · PDFium render (một khoá)'], lines: [['ARGB_8888, white first, forms and annotations', 'ARGB_8888, nền trắng, form và annotation'], ['page at its on-screen width, or a 512 px tile', 'trang theo bề rộng trên màn hình, hoặc tile 512 px']] });
  node({ id: 'bytes', x: 940, y: 400, w: 240, h: 92, theme: 'cache', title: 'RangeSource.readAt', lines: [['file, 256 KB chunks,', 'file, chunk 256 KB,'], ['or sealed chunks (decrypt)', 'hoặc chunk niêm phong (giải mã)']] });
  node({ id: 'hw', x: 460, y: 520, w: 400, h: 60, theme: 'media', title: ['5 · copy to a HARDWARE bitmap here', '5 · chép sang bitmap HARDWARE ở đây'], lines: [['the GPU upload is not paid on the UI thread', 'luồng UI không phải tải lên GPU']] });
  node({ id: 'cache', x: 60, y: 400, w: 320, h: 92, theme: 'cache', title: ['6 · LRU cache -> invalidate', '6 · cache LRU -> invalidate'], lines: [['heap/8 (24-96 MB), grows to heap/3', 'heap/8 (24-96 MB), tăng tới heap/3'], ['+ a 270 px JPEG thumbnail on disk', '+ thumbnail JPEG 270 px trên đĩa']] });
  edge({ from: 'draw', to: 'want', points: [[220, 212], [220, 250]] });
  edge({ from: 'want', to: 'q', points: [[380, 305], [460, 305]] });
  edge({ from: 'q', to: 'render', points: [[660, 360], [660, 400]] });
  edge({ from: 'render', to: 'bytes', points: [[860, 446], [940, 446]] });
  edge({ from: 'render', to: 'hw', points: [[660, 492], [660, 520]] });
  edge({ from: 'hw', to: 'cache', points: [[460, 550], [220, 550], [220, 492]] });
  edge({ from: 'cache', to: 'draw', dashed: true, points: [[80, 400], [80, 212]] });
  text({ x: 40, y: 640, anchor: 'start', bg: false, color: '#5f6368', text: [
    'Android. iOS uses the same queue and keys. Its pages are GPU layers rather than one Canvas, and the cache tracks physical memory.',
    'Android. iOS dùng cùng hàng đợi và key. Trang là các layer GPU thay vì một Canvas, cache theo bộ nhớ vật lý.',
  ] });
  return d;
}

/* --- 3 · protected books ------------------------------------------------------------ */
function sealed(lang) {
  const d = diagram(1240, 860, lang);
  const { node, edge, text } = d;
  heading(d, ['3 · A protected book', '3 · Một cuốn sách bảo vệ'], [
    'The device proves itself with keys that never leave its hardware. The book arrives in sealed chunks and stays sealed on disk.',
    'Thiết bị chứng minh danh tính bằng khoá không rời phần cứng. Sách tới theo chunk niêm phong và vẫn niêm phong trên đĩa.',
  ]);
  const col = (id, x, title, theme) => {
    node({ id, x, y: 80, w: 260, h: 44, theme, title });
    edge({ arrow: false, dashed: true, points: [[x + 130, 124], [x + 130, 800]] });
  };
  col('hw', 40, ['Keystore / Secure Enclave', 'Keystore / Secure Enclave'], 'native');
  col('app', 360, ['The module (SecureClient)', 'Module (SecureClient)'], 'js');
  col('srv', 680, ['Server', 'Server'], 'server');
  col('disk', 960, ['Cache on disk', 'Cache trên đĩa'], 'cache');
  const msg = (y, x1, x2, en, vi) => {
    edge({ points: [[x1, y], [x2, y]] });
    text({ x: (x1 + x2) / 2, y: y - 8, text: [en, vi] });
  };
  msg(170, 490, 810, 'login (email, password) -> session', 'đăng nhập (email, mật khẩu) -> phiên');
  msg(220, 490, 170, 'make sign (EC P-256) + wrap (RSA) keys', 'tạo khoá ký (EC P-256) + khoá bọc (RSA)');
  msg(270, 490, 810, 'POST /v1/devices: public keys + attestation', 'POST /v1/devices: khoá công khai + attestation');
  text({ x: 810, y: 300, text: ['checks the chain, boot state, app signature', 'kiểm chuỗi, trạng thái boot, chữ ký app'] });
  msg(350, 490, 810, 'signed POST /books/:id/license', 'POST /books/:id/license có chữ ký');
  msg(400, 810, 490, 'license (ECDSA-signed) + content key wrapped for this device', 'giấy phép (ký ECDSA) + khoá nội dung bọc cho máy này');
  msg(450, 490, 170, 'import / unwrap the content key', 'nhập / mở bọc khoá nội dung');
  msg(510, 490, 810, 'signed GET /chunks?from&count (≤ 8)', 'GET /chunks?from&count (≤ 8) có chữ ký');
  msg(560, 810, 490, 'sealed chunks: AES-256-GCM, AAD "book:i"', 'chunk niêm phong: AES-256-GCM, AAD "book:i"');
  msg(610, 490, 1090, 'stored as they arrived (<book>.sealed)', 'lưu nguyên dạng (<book>.sealed)');
  msg(670, 1090, 490, 'next time: read from disk, no network', 'lần sau: đọc từ đĩa, không cần mạng');
  msg(720, 490, 170, 'decrypt a chunk in memory -> PDFium', 'giải mã chunk trong RAM -> PDFium');
  node({ id: 'n', x: 40, y: 770, w: 1170, h: 50, theme: 'note', lines: [[
    'Offline: the license is kept with its key still wrapped, and reading goes on until it expires. A 403 (revoked) wipes the book, its thumbnails and its key.',
    'Offline: giấy phép được giữ với khoá vẫn còn bọc, đọc tiếp tới khi hết hạn. Lỗi 403 (bị thu hồi) xoá sách, thumbnail và khoá.',
  ]] });
  return d;
}

/* --- 4 · annotations ---------------------------------------------------------------- */
function annotations(lang) {
  const d = diagram(1240, 640, lang);
  const { node, edge, text } = d;
  heading(d, ['4 · Notes, undo and backup', '4 · Ghi chú, hoàn tác và sao lưu'], [
    'Every change is a new version stamped with a newer time. Undo writes the old version back, so it syncs like any other change.',
    'Mỗi thay đổi là một phiên bản mới với thời điểm mới hơn. Hoàn tác ghi lại bản cũ, nên đồng bộ như mọi thay đổi khác.',
  ]);
  node({ id: 'v', x: 40, y: 100, w: 250, h: 110, theme: 'native', title: ['The page view', 'View trang'], lines: [['highlight, note, ink,', 'highlight, ghi chú, bút,'], ['bookmark (triple tap, ribbon)', 'bookmark (chạm ba lần, ruy băng)']] });
  node({ id: 'js', x: 40, y: 250, w: 250, h: 90, theme: 'js', title: 'Annotations.put / remove', lines: [['from your own UI', 'từ UI của bạn']] });
  node({ id: 'h', x: 360, y: 100, w: 260, h: 110, theme: 'native', title: 'AnnotationHistory', lines: [['200 steps per document, in memory', '200 bước mỗi tài liệu, trong RAM'], ['file steps: a signed copy', 'bước file: bản đã ký'], ['onHistoryChange', 'onHistoryChange']] });
  node({ id: 's', x: 360, y: 250, w: 260, h: 140, theme: 'cache', title: 'AnnotationStore (SQLite)', lines: [['annotations · progress · meta', 'annotations · progress · meta'], ['doc: book:<id> · pdf:<file /ID>', 'doc: book:<id> · pdf:<file /ID>'], ['0..1 page coordinates', 'toạ độ 0..1 trên trang'], ['deleted = tombstone, dirty = unsent', 'deleted = bia mộ, dirty = chưa gửi']] });
  node({ id: 'sync', x: 690, y: 250, w: 250, h: 140, theme: 'server', title: 'Annotations.sync()', lines: [['≤ 500 items, ≤ 3 MB per batch', '≤ 500 mục, ≤ 3 MB mỗi lô'], ['last write wins', 'bản ghi sau thắng'], ['read pages: union', 'trang đã đọc: hợp'], ['clock skew corrected', 'sửa lệch đồng hồ']] });
  node({ id: 'srv', x: 1000, y: 250, w: 200, h: 140, theme: 'server', title: ['Server', 'Server'], lines: ['POST /v1/annotations/sync', ['per user profile', 'theo hồ sơ người dùng']] });
  node({ id: 'own', x: 690, y: 440, w: 510, h: 70, theme: 'app', title: ['Your own backend', 'Backend của bạn'], lines: ['exportChanges() -> markExported() · importChanges()'] });
  edge({ from: 'v', to: 'h', points: [[290, 155], [360, 155]] });
  edge({ from: 'js', to: 's', points: [[290, 295], [360, 295]] });
  edge({ from: 'h', to: 's', points: [[490, 210], [490, 250]] });
  edge({ from: 's', to: 'sync', points: [[620, 320], [690, 320]] });
  edge({ from: 'sync', to: 'srv', points: [[940, 320], [1000, 320]] });
  edge({ from: 's', to: 'own', dashed: true, points: [[490, 390], [490, 475], [690, 475]] });
  text({ x: 40, y: 580, anchor: 'start', bg: false, color: '#5f6368', text: [
    'A signed copy is a step too: undoing it deletes the copy until it is marked as sent (markSent).',
    'Bản đã ký cũng là một bước: hoàn tác sẽ xoá bản đó, cho tới khi được đánh dấu đã gửi (markSent).',
  ] });
  return d;
}

/* --- 5 · the Reader screen ------------------------------------------------------------ */
function readerUi(lang) {
  const d = diagram(1240, 700, lang);
  const { node, edge, text } = d;
  heading(d, ['5 · The Reader screen and its props', '5 · Màn hình Reader và các prop'], [
    'Where each prop of `expo-pdf-reader/ui` lands. The pages in the middle are PdfReaderView. The rest is React Native.',
    'Mỗi prop của `expo-pdf-reader/ui` tác động lên đâu. Phần trang ở giữa là PdfReaderView. Còn lại là React Native.',
  ]);
  node({ id: 'phone', x: 430, y: 90, w: 380, h: 560, theme: 'app' });
  node({ id: 'top', x: 450, y: 110, w: 340, h: 80, theme: 'ui', title: ['Title bar + tabs', 'Thanh tiêu đề + tab'], lines: [['back · title · search · contents · view · more', 'quay lại · tiêu đề · tìm · mục lục · xem · thêm'], ['Read · Annotate · Fill & Sign', 'Read · Annotate · Fill & Sign']] });
  node({ id: 'pages', x: 450, y: 205, w: 340, h: 250, theme: 'js', title: '<PdfReaderView>', lines: [['pages, minimap, notes, links', 'trang, minimap, ghi chú, link'], ['renderOverlay draws here', 'renderOverlay vẽ ở đây']] });
  node({ id: 'sheet', x: 450, y: 470, w: 340, h: 70, theme: 'ui', title: ['Sheets', 'Sheet'], lines: [['contents · view · more · signatures · Ask AI', 'mục lục · xem · thêm · chữ ký · Ask AI']] });
  node({ id: 'bar', x: 450, y: 555, w: 340, h: 75, theme: 'ui', title: ['Tools of the tab', 'Công cụ của tab'], lines: [['auto scroll · Ask AI · bookmarks · pen…', 'tự cuộn · Ask AI · dấu trang · bút…']] });

  const left = [
    ['headerActions', ['your buttons before Search', 'nút riêng trước Search'], 140, 'top'],
    ['features', ['tabs, buttons and sheets on or off', 'bật tắt tab, nút và sheet'], 250, 'top'],
    ['viewRef', ['the PdfReaderView API', 'API của PdfReaderView'], 360, 'pages'],
    ['menuItems', ['your items in More', 'mục riêng trong More'], 490, 'sheet'],
    ['tools', ['your buttons per tab', 'nút riêng theo tab'], 580, 'bar'],
  ];
  for (const [name, what, y, to] of left) {
    node({ id: `p-${name}`, x: 60, y: y - 28, w: 300, h: 56, theme: 'note', title: name, lines: [what] });
    edge({ from: `p-${name}`, to, points: [[360, y], [450, y]] });
  }
  const right = [
    ['strings', ['every word (READER_STRINGS)', 'mọi chữ (READER_STRINGS)'], 140, 'top'],
    ['palettes · icons', ['colors per look, any icon', 'màu theo chế độ, mọi icon'], 250, 'pages'],
    ['rotation · landscapeFullScreen', ['fixed by the app', 'app cố định'], 360, 'pages'],
    ['defaults · persist', ['the settings it starts with', 'cài đặt ban đầu'], 490, 'sheet'],
    ['onClose · onOpenFile · signIn', ['what happens around it', 'việc xảy ra xung quanh'], 580, 'bar'],
  ];
  for (const [name, what, y, to] of right) {
    node({ id: `q-${name}`, x: 880, y: y - 28, w: 320, h: 56, theme: 'note', title: name, lines: [what] });
    edge({ from: `q-${name}`, to, points: [[880, y], [790, y]] });
  }
  text({ x: 620, y: 680, text: ['Each button of the app gets a ReaderContext: page, pageCount, docKey, view, say, setFullScreen, close.', 'Mỗi nút của app nhận một ReaderContext: page, pageCount, docKey, view, say, setFullScreen, close.'] });
  return d;
}

const pages = [
  ['0-overview', overview],
  ['1-architecture', architecture],
  ['2-rendering', rendering],
  ['3-protected-book', sealed],
  ['4-annotations', annotations],
  ['5-reader-ui', readerUi],
];
for (const lang of ['en', 'vi']) {
  const dir = join(here, 'svg', lang);
  mkdirSync(dir, { recursive: true });
  for (const [name, make] of pages) make(lang).save(join(dir, `${name}.svg`));
}
console.log(`${pages.length * 2} diagrams in docs/diagrams/svg/{en,vi}`);
