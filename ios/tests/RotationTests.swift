import XCTest
@testable import ExpoPdfReader

/// The view itself, without React Native: a new size keeps the page.
final class RotationTests: XCTestCase {
  private let file = FileManager.default.temporaryDirectory.appendingPathComponent("rotation.pdf")
  private let portrait = CGSize(width: 402, height: 874)
  private var window: UIWindow!
  private var view: PdfReaderView!

  override func setUpWithError() throws {
    try Self.pdf(30).write(to: file)
    window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1000, height: 1000))
    view = PdfReaderView(appContext: nil)
    window.addSubview(view)
  }
  override func tearDown() {
    view.removeFromSuperview()
    view = nil
    window = nil
    try? FileManager.default.removeItem(at: file)
  }

  private func size(_ s: CGSize) {
    view.frame = CGRect(origin: .zero, size: s)
    view.layoutIfNeeded()
  }
  private func show(_ mode: String = "vertical", snap: Bool = false, rtl: Bool = false) {
    view.setMode(mode)
    view.setSnapToPage(snap)
    view.setPageDirection(rtl ? "rtl" : "ltr")
    size(portrait)
    view.setSource(["uri": file.path])
    let opened = expectation(description: "opens")
    view.whenReady { ok in
      XCTAssertTrue(ok)
      opened.fulfill()
    }
    wait(for: [opened], timeout: 25)
    XCTAssertEqual(view.pages.count, 30)
  }
  /// Turned and turned back on `page`.
  private func check(_ page: Int, line: UInt = #line) {
    XCTAssertEqual(view.currentPage(), page, "before", line: line)
    size(CGSize(width: portrait.height, height: portrait.width))
    XCTAssertEqual(view.currentPage(), page, "landscape", line: line)
    size(portrait)
    XCTAssertEqual(view.currentPage(), page, "portrait again", line: line)
  }
  private func turn(_ pages: Int..., line: UInt = #line) {
    for p in pages {
      view.goToPage(p, false)
      check(p, line: line)
    }
  }

  func testHorizontalPages() { show("horizontal"); turn(18, 4, 25, 0, 29) }
  func testRightToLeft() { show("horizontal", rtl: true); turn(18, 4, 25, 0, 29) }
  func testVerticalPages() { show(snap: true); turn(18, 4, 25, 0, 29) }
  func testContinuous() { show(); turn(18, 4, 25, 0, 29) }

  /// The middle of the screen just after and just before the top of a page.
  func testContinuousAtABoundary() {
    show()
    for p in [13, 7, 21] {
      for (dy, expected) in [(CGFloat(5), p), (-40, p - 1)] {
        view.scroll.y = view.pages[p].minY + dy - portrait.height / 2
        check(expected)
      }
    }
  }

  private func center(_ page: Int) -> CGPoint {
    let p = view.pages[page]
    return CGPoint(x: ((view.scroll.x + view.w / 2) / view.zoom - p.minX) / p.width, y: ((view.scroll.y + view.h / 2) / view.zoom - p.minY) / p.height)
  }
  private func turned(_ t: Bool) { size(t ? CGSize(width: portrait.height, height: portrait.width) : portrait) }
  private func keeps(_ page: Int, _ x: CGFloat, _ y: CGFloat, line: UInt = #line) {
    let p = view.pages[page]
    view.scroll = CGPoint(x: (p.minX + x * p.width) * view.zoom - view.w / 2, y: (p.minY + y * p.height) * view.zoom - view.h / 2)
    for t in [true, false, true, false] {
      turned(t)
      XCTAssertEqual(center(page).x, x, accuracy: 0.01, "turned: \(t)", line: line)
      XCTAssertEqual(center(page).y, y, accuracy: 0.01, "turned: \(t)", line: line)
    }
  }

  /// The text being read stays in the middle of the screen.
  func testContinuousKeepsThePlaceOnThePage() {
    show()
    for y in [0.05, 0.3, 0.8, 0.98] { keeps(12, 0.5, y) }
  }
  func testContinuousZoomedInKeepsThePlace() {
    show()
    view.zoom = 2.5
    for y in [0.1, 0.5, 0.9] { keeps(12, 0.4, y) }
  }
  /// A page shown from its top is, after a rotation too.
  func testContinuousKeepsTheTop() {
    show()
    for page in [0, 12] {
      view.goToPage(page, false)
      for t in [true, false] {
        turned(t)
        XCTAssertEqual(view.scroll.y, view.pageOffset(page).y, accuracy: 1, "page \(page), turned: \(t)")
      }
    }
  }

  /// Between the new size and the layout (React Native sets props there), the page is still the old one's.
  func testPropsBeforeLayout() {
    show("horizontal")
    view.goToPage(18, false)
    view.frame = CGRect(x: 0, y: 0, width: portrait.height, height: portrait.width)
    view.setContentInset(["top": 20.0, "bottom": 10.0])
    view.layoutIfNeeded()
    XCTAssertEqual(view.currentPage(), 18)
  }

  /// Empty A4 pages.
  private static func pdf(_ n: Int) -> Data {
    let kids = (3..<3 + n).map { "\($0) 0 R" }.joined(separator: " ")
    let objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Count \(n)/Kids[\(kids)]>>"]
      + Array(repeating: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>", count: n)
    var s = "%PDF-1.4\n"
    var at: [Int] = []
    for (i, o) in objects.enumerated() {
      at.append(s.utf8.count)
      s += "\(i + 1) 0 obj\(o)\nendobj\n"
    }
    let xref = s.utf8.count
    s += "xref\n0 \(objects.count + 1)\n0000000000 65535 f \n"
    for a in at { s += String(format: "%010d 00000 n \n", a) }
    s += "trailer<</Size \(objects.count + 1)/Root 1 0 R>>\nstartxref\n\(xref)\n%%EOF\n"
    return Data(s.utf8)
  }
}
