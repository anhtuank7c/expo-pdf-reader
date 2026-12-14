import UIKit

/// Presents the system print dialog (`UIPrintInteractionController`) for a PDF.
/// The module prints a file by path; the view prints whatever is open, reading a
/// URL or a sealed book into a temporary file first.
enum PdfPrint {
  /// Call on the main thread. `item` is a file `URL` or `Data`. `from` anchors
  /// the popover on iPad; on iPhone the sheet is presented full-screen.
  static func present(_ item: Any, jobName: String, from view: UIView?, _ done: @escaping (Bool, Error?) -> Void) {
    let controller = UIPrintInteractionController.shared
    let info = UIPrintInfo.printInfo()
    info.outputType = .general
    info.jobName = jobName
    controller.printInfo = info
    controller.printingItem = item
    let completion: UIPrintInteractionController.CompletionHandler = { _, completed, error in done(completed, error) }
    if let v = view, UIDevice.current.userInterfaceIdiom == .pad {
      controller.present(from: v.bounds, in: v, animated: true, completionHandler: completion)
    } else {
      controller.present(animated: true, completionHandler: completion)
    }
  }
}
