import UIKit

/// VoiceOver access to the page text. The reader draws pages as layers, so it
/// has no view per page; instead the view is an accessibility container whose
/// elements are the pages on screen, each labelled "Page X of Y" and its text.
///
/// The elements are cached (VoiceOver queries `accessibilityElements` often);
/// `a11yInvalidate()` drops them so they rebuild on the next query, after a
/// page change, new page text, or a new label.
extension PdfReaderView {
  func setPageAccessibilityLabel(_ value: String?) {
    a11yLabel = (value?.isEmpty == false) ? value! : "Page {page} of {pageCount}"
    a11yInvalidate()
  }

  /// Builds the VoiceOver elements for the pages on screen, in document order.
  /// Page text is loaded once off the main thread; the elements rebuild when it
  /// lands (`ensureA11yText`).
  func buildA11yElements() -> [UIAccessibilityElement] {
    guard !pages.isEmpty else { return [] }
    let visible = visiblePages().sorted()
    let elements = visible.map { page -> UIAccessibilityElement in
      let e = UIAccessibilityElement(accessibilityContainer: self)
      e.accessibilityLabel = a11yLabelFor(page)
      e.accessibilityFrameInContainerSpace = screenRect(page)
      e.accessibilityTraits = .staticText
      return e
    }
    a11yElements = elements
    ensureA11yText(visible)
    return elements
  }

  /// Announces the page on a change, the way VoiceOver reads a paged scroll.
  func announceA11yPage(_ page: Int) {
    a11yInvalidate()
    guard UIAccessibility.isVoiceOverRunning else { return }
    UIAccessibility.post(notification: .pageScrolled, argument: a11yLabelOnly(page))
  }

  /// Drops the cached elements so they rebuild, and nudges VoiceOver.
  func a11yInvalidate() {
    a11yElements = []
    if UIAccessibility.isVoiceOverRunning { UIAccessibility.post(notification: .layoutChanged, argument: nil) }
  }

  private func a11yLabelOnly(_ page: Int) -> String {
    a11yLabel
      .replacingOccurrences(of: "{page}", with: String(page + 1))
      .replacingOccurrences(of: "{pageCount}", with: String(pages.count))
  }

  private func a11yLabelFor(_ page: Int) -> String {
    let text = a11yText[page]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return text.isEmpty ? a11yLabelOnly(page) : "\(a11yLabelOnly(page)). \(text)"
  }

  /// Loads the text of pages not read yet; rebuilds VoiceOver when it arrives.
  private func ensureA11yText(_ visible: [Int]) {
    for page in visible where a11yText[page] == nil {
      a11yText[page] = "" // reserve, so one request per page
      withTextPage(page) { [weak self] t in
        guard let self = self else { return }
        self.a11yText[page] = t?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.a11yInvalidate()
      }
    }
  }
}
