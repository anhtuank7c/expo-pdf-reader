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
