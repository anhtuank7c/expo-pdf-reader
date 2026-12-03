import XCTest
@testable import ExpoPdfReader

/// The words an app can put in its own language: link reasons as codes, the reader's labels.
final class LabelsTests: XCTestCase {
  func testLinkReasonsHaveCodes() {
    let v = LinkSafety.analyze("http://example.com:8080/app-release.apk")
    XCTAssertEqual(v.reasons.map(\.code), ["http", "port", "download"])
    XCTAssertEqual(v.reasons[1].params, ["port": "8080"])
    XCTAssertEqual(v.reasons[2].params, ["ext": "apk"])
    let m = LinkSafety.toMap(v)
    XCTAssertEqual(m["reasons"] as? [String], v.reasons.map(\.text))
    XCTAssertEqual((m["details"] as? [[String: Any]])?.compactMap { $0["code"] as? String }, ["http", "port", "download"])
    let shown = LinkSafety.analyze("https://evil.example/", "www.vietcombank.com.vn")
    XCTAssertEqual(shown.reasons.last?.code, "shownMismatch")
    XCTAssertEqual(shown.reasons.last?.params, ["shown": "www.vietcombank.com.vn", "host": "evil.example"])
    XCTAssertEqual(LinkSafety.analyze("javascript:alert(1)").reasons.map(\.code), ["scheme"])
  }

  func testReaderLabels() {
    let view = PdfReaderView(appContext: nil)
    XCTAssertEqual(view.label("cardPage", ["page": 5, "count": 30]), "Page 5 of 30")
    XCTAssertEqual(view.label("cardRead", ["percent": 10, "read": 3, "count": 30]), "Read 10% · 3 of 30 pages")
    view.setLabels(["cardPage": "Trang {page}/{count}", "pageError": "", "other": 3])
    XCTAssertEqual(view.label("cardPage", ["page": 5, "count": 30]), "Trang 5/30")
    XCTAssertEqual(view.label("pageError", ["message": "offline"]), "")
    // Not given: English.
    XCTAssertEqual(view.label("scrubHalf"), "Half-speed scrubbing")
    view.setLabels(nil)
    XCTAssertEqual(view.label("cardPage", ["page": 1, "count": 2]), "Page 1 of 2")
  }
}
