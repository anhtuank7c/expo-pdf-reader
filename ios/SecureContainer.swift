import ExpoModulesCore
import UIKit

/// Holds views that must not be captured. iOS has no FLAG_SECURE: what is
/// inside a secure text field is left out of screenshots (undocumented, and
/// the only way there is), and a screen being recorded or mirrored is covered.
final class SecureContainer: UIView {
  let content = UIView()
  private let field = UITextField()
  private let cover = UIView()
  private var secure = false
  /// The canvas of the secure field, if this version of iOS has one.
  private var canvas: UIView? { field.subviews.first { String(describing: type(of: $0)).contains("CanvasView") } }

  override init(frame: CGRect) {
    super.init(frame: frame)
    clipsToBounds = true
    content.clipsToBounds = true
    addSubview(content)
    cover.backgroundColor = .black
    cover.isHidden = true
    addSubview(cover)
    for n in [UIScreen.capturedDidChangeNotification, UIApplication.willResignActiveNotification, UIApplication.didBecomeActiveNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(update(_:)), name: n, object: nil)
    }
  }
  required init?(coder: NSCoder) { nil }

  private var away = false
  @objc private func update(_ n: Notification) {
    // The picture in the app switcher.
    if n.name == UIApplication.willResignActiveNotification { away = true }
    if n.name == UIApplication.didBecomeActiveNotification { away = false }
    refresh()
  }
  private func refresh() { cover.isHidden = !(secure && (away || UIScreen.main.isCaptured)) }

  func setSecure(_ on: Bool) {
    guard on != secure else { return }
    secure = on
    if on {
      field.isSecureTextEntry = true
      field.layoutIfNeeded()
      if let c = canvas {
        c.subviews.forEach { $0.removeFromSuperview() }
        c.removeFromSuperview()
        c.isUserInteractionEnabled = true
        c.frame = bounds
        insertSubview(c, at: 0)
        c.addSubview(content)
        held = c
      }
    } else {
      insertSubview(content, at: 0)
      held?.removeFromSuperview()
      held = nil
    }
    setNeedsLayout()
    refresh()
  }
  private var held: UIView?

  override func layoutSubviews() {
    super.layoutSubviews()
    held?.frame = bounds
    content.frame = bounds
    cover.frame = bounds
  }
}

/// The forensic mark over everything, drawn once per size, on whole device pixels.
final class MarkView: UIView {
  var tile: UIImage? { didSet { if tile !== oldValue { setNeedsDisplay() } } }
  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    contentMode = .redraw
  }
  required init?(coder: NSCoder) { nil }
  override func draw(_ rect: CGRect) {
    UIGraphicsGetCurrentContext()?.interpolationQuality = .none
    tile?.drawAsPattern(in: bounds)
  }
}

/// A view that draws with a closure.
final class DrawView: UIView {
  var onDraw: ((CGContext) -> Void)?
  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    contentMode = .redraw
  }
  required init?(coder: NSCoder) { nil }
  override func draw(_ rect: CGRect) { if let c = UIGraphicsGetCurrentContext() { onDraw?(c) } }
}

func uiColor(_ argb: UInt32) -> UIColor {
  UIColor(red: CGFloat(argb >> 16 & 255) / 255, green: CGFloat(argb >> 8 & 255) / 255, blue: CGFloat(argb & 255) / 255, alpha: CGFloat(argb >> 24 & 255) / 255)
}
/// coerceIn, for ranges a small screen can turn inside out.
func clamp(_ v: CGFloat, _ lo: CGFloat, _ hi: CGFloat) -> CGFloat { hi < lo ? (lo + hi) / 2 : min(max(v, lo), hi) }


/// A view that follows a reader: told when its document or look changes.
protocol ReaderFollower: AnyObject {
  func refresh()
}

/// React Native views of a reader that must not be captured either: the text
/// view, search results, the assistant's answers, its sheets. Android covers
/// the whole window with FLAG_SECURE; iOS leaves out of a screenshot only
/// what is inside a secure container (SecureContainer), so the children of
/// this view are mounted there, while the reader's book forbids screenshots.
final class SecureArea: ExpoView, ReaderFollower {
  private let box = SecureContainer()
  private var readerId = 0
  private var reader: PdfReaderView? { PdfReaderView.byId(readerId) }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addSubview(box)
  }

  func setReader(_ id: Int) {
    guard id != readerId else { return }
    reader?.removeFollower(self)
    readerId = id
    reader?.addFollower(self)
    refresh()
  }

  /// The book is known once it has loaded: the reader tells its followers.
  func refresh() { box.setSecure(reader?.forbidsScreenshots ?? false) }

  override func layoutSubviews() {
    super.layoutSubviews()
    box.frame = bounds
  }

  // Fabric mounts React children here: into the container, at the same place.
  override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    box.content.insertSubview(childComponentView, at: index)
  }

  override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    childComponentView.removeFromSuperview()
  }
}
