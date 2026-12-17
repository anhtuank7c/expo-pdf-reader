// Thin Objective-C layer over PDFium, the counterpart of the Android JNI
// bridge (android/src/main/cpp/pdfreader.cpp). PDFium is not thread-safe:
// every call takes one lock.
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Fills `buffer` with the bytes at [position, position + length); false if it cannot.
typedef BOOL (^PdfReadBlock)(uint64_t position, uint8_t *buffer, NSUInteger length);

@interface PdfiumDocument : NSObject
- (instancetype)init NS_UNAVAILABLE;
+ (nullable PdfiumDocument *)openPath:(NSString *)path password:(nullable NSString *)password;
+ (nullable PdfiumDocument *)openLength:(uint64_t)length password:(nullable NSString *)password read:(PdfReadBlock)read;
/// PDFium error of the last failed open: 3 format, 4 password, 1 unknown…
+ (int)lastError;
/// Merge several PDFs into one new file at `output`, in the order given. Each
/// input is `{ path, password?, pages? }` (pages: 0-based indices to take, in
/// order; omit for all). Returns the page count written, or -1 on failure.
+ (NSInteger)mergeInputs:(NSArray<NSDictionary<NSString *, id> *> *)inputs toPath:(NSString *)output;
/// Safe to call twice; every other method then answers as for an empty document.
- (void)close;

@property(nonatomic, readonly) NSInteger pageCount;
/// Floats: [w0, h0, w1, h1, …] in points.
- (NSData *)pageSizes;
/// Pages [from, from + count): [w, h, …] in points; 0, 0 for a page that could not be read.
- (NSData *)pageSizesFrom:(NSInteger)from count:(NSInteger)count;
/// BGRA pixels (opaque) of the region at (x, y) of the page drawn pageWidth × pageHeight. 0 on success.
- (int)renderPage:(NSInteger)page pixels:(void *)pixels width:(NSInteger)width height:(NSInteger)height stride:(NSInteger)stride x:(NSInteger)x y:(NSInteger)y pageWidth:(NSInteger)pageWidth pageHeight:(NSInteger)pageHeight;

- (float)imageShare:(NSInteger)page;
/// UTF-16 unit i is PDFium character i.
- (nullable NSString *)pageText:(NSInteger)page;
/// Floats, 6 per character: left, top, right, bottom (0..1 of the displayed page), font size, flags (1 generated, 2 hyphen).
- (nullable NSData *)pageChars:(NSInteger)page;
- (NSData *)fileId;
/// Lines of level \t page (-1: nowhere) \t title.
- (NSString *)outline;
/// Lines of kind \t left \t top \t right \t bottom \t value.
- (nullable NSString *)pageLinks:(NSInteger)page;

@property(nonatomic, readonly) NSInteger signatureCount;
- (nullable NSData *)signatureContents:(NSInteger)index;
/// Ints (32 bits).
- (nullable NSData *)signatureByteRange:(NSInteger)index;
/// field: 0 SubFilter, 1 Reason, 2 M (time), 3 DocMDP permission.
- (nullable NSString *)signatureField:(NSInteger)index field:(NSInteger)field;

/// points: floats x, y (normalized); counts: int32 per stroke; width: a fraction of the page width.
- (BOOL)addInk:(NSInteger)page points:(NSData *)points counts:(NSData *)counts argb:(uint32_t)argb width:(float)width;
- (BOOL)saveIncremental:(NSString *)path;

// --- AcroForm fields
/// True if the document has an interactive form with at least one fillable field.
@property(nonatomic, readonly) BOOL hasForm;
/// Every form field, grouped by fully qualified name. Each dictionary holds:
/// "name" (String), "type" (Int, FPDF_FORMFIELD_*), "value" (String),
/// "flags" (Int, FPDF_FORMFLAG_*), "options" ([String] labels, choice fields),
/// "widgets" ([[page, left, top, right, bottom]] normalized 0..1, y from the top).
- (NSArray<NSDictionary<NSString *, id> *> *)formFields;
/// The field whose widget is at the normalized point (0..1, y from the top) on
/// the page, or nil. Same keys as a `formFields` entry, plus "checked" (Bool).
- (nullable NSDictionary<NSString *, id> *)formFieldAtPage:(NSInteger)page x:(double)x y:(double)y NS_SWIFT_NAME(formField(atPage:x:y:));
/// Click (toggle a checkbox / select a radio) at the normalized point; returns the
/// field afterwards, or nil if the point is not on a checkbox or radio.
- (nullable NSDictionary<NSString *, id> *)clickFormFieldAtPage:(NSInteger)page x:(double)x y:(double)y NS_SWIFT_NAME(clickFormField(atPage:x:y:));
/// Set a field's value by fully qualified name; returns NO if it was not applied.
/// Text/combo-editable: the text. Checkbox: "true"/"false". Radio: the option's
/// export value. Combo/list: the option label. Does not save; call saveIncremental.
- (BOOL)setFormField:(NSString *)name value:(NSString *)value;
@end

NS_ASSUME_NONNULL_END
