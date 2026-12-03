import XCTest
@testable import ExpoPdfReader

/// Input from JavaScript that must never become a path or a URL of its own.
final class SecurityTests: XCTestCase {
  func testBookIds() {
    for id in ["fbe7wSki9YLU", "a-b_C9", String(repeating: "x", count: 64)] { XCTAssertTrue(SealedRangeSource.isBookId(id), id) }
    for id in ["", "../../../files", "..", "a/b", "a\\b", "a.b", "%2e%2e", "a b", "é", String(repeating: "x", count: 65)] {
      XCTAssertFalse(SealedRangeSource.isBookId(id), id)
    }
  }

  func testLinksWhereBrowsersReadOtherwise() {
    for u in ["https://faß.de/", "https://xς.example/", "https://user@faß.de/"] { XCTAssertEqual(LinkSafety.analyze(u).level, "danger", u) }
    XCTAssertEqual(LinkSafety.analyze("mailto:a@example.com?subject=x&attach=/var/key.p12").level, "danger")
    XCTAssertEqual(LinkSafety.analyze("mailto:a@example.com?subject=x").level, "safe")
    XCTAssertEqual(LinkSafety.forOpening("mailto:a@example.com?subject=x&Attachment=file:///a"), "mailto:a@example.com?subject=x")
    XCTAssertEqual(LinkSafety.forOpening("mailto:a@example.com?attach=/x"), "mailto:a@example.com")
  }

  func testOpeningAPathAsABookIsRefused() {
    XCTAssertThrowsError(try ReaderDocument.open(["bookId": "../../../Library"]))
  }
}
