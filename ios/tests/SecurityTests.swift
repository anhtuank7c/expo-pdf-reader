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

  func testOpeningAPathAsABookIsRefused() {
    XCTAssertThrowsError(try ReaderDocument.open(["bookId": "../../../Library"]))
  }
}
