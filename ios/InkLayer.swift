import UIKit

enum InkPath {
  /// The stroke (x, y pairs) as a smooth path, its points multiplied by (sx, sy).
  static func make(_ s: [Float], _ sx: CGFloat, _ sy: CGFloat) -> CGPath {
    let path = CGMutablePath()
    let n = s.count / 2
    guard n > 0 else { return path }
    func p(_ i: Int) -> CGPoint { CGPoint(x: CGFloat(s[i * 2]) * sx, y: CGFloat(s[i * 2 + 1]) * sy) }
    path.move(to: p(0))
    if n == 1 { path.addLine(to: CGPoint(x: p(0).x + 0.1, y: p(0).y)) }
    for i in 1..<max(n, 1) where n > 1 {
      path.addQuadCurve(to: CGPoint(x: (p(i - 1).x + p(i).x) / 2, y: (p(i - 1).y + p(i).y) / 2), control: p(i - 1))
    }
    if n > 1 { path.addLine(to: p(n - 1)) }
    return path
  }
}

/// The stroke being written, over the pages: a touch redraws only this. Kept
/// in short pieces, so a long stroke does not get slower as it grows.
final class InkLayer: UIView {
  private var pieces: [CAShapeLayer] = []
  private var path = CGMutablePath()
  private var n = 0
  private var last = CGPoint.zero
  private var mid = CGPoint.zero
  private var color = UIColor.black.cgColor
  private var width: CGFloat = 1

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    isAccessibilityElement = false
  }
  required init?(coder: NSCoder) { nil }

  private func piece() {
    let l = CAShapeLayer()
    l.actions = ["path": NSNull()]
    l.fillColor = nil
    l.strokeColor = color
    l.lineWidth = width
    l.lineCap = .round
    l.lineJoin = .round
    layer.addSublayer(l)
    pieces.append(l)
    path = CGMutablePath()
    path.move(to: mid)
  }

  func begin(_ p: CGPoint, color: UIColor, width: CGFloat) {
    clear()
    self.color = color.cgColor
    self.width = width
    last = p
    mid = p
    n = 1
    piece()
    path.addLine(to: CGPoint(x: p.x + 0.1, y: p.y))
    show()
  }

  func add(_ p: CGPoint) {
    guard n > 0 else { return }
    mid = CGPoint(x: (last.x + p.x) / 2, y: (last.y + p.y) / 2)
    path.addQuadCurve(to: mid, control: last)
    last = p
    n += 1
    if n % 32 == 0 {
      pieces.last?.path = path.copy()
      piece()
    }
  }

  /// To the finger: the curve itself ends half way to the last point.
  func show() {
    guard let l = pieces.last, let p = path.mutableCopy() else { return }
    p.addLine(to: last)
    l.path = p
  }

  func clear() {
    pieces.forEach { $0.removeFromSuperlayer() }
    pieces = []
    n = 0
  }
}
