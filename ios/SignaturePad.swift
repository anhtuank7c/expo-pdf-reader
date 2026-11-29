import ExpoModulesCore
import UIKit

/// Where a signature is drawn, or (`shown`) shown.
final class SignaturePad: ExpoView {
  let onStrokes = EventDispatcher()
  private let live = InkLayer()
  private let board = DrawView()
  private var color: UInt32 = 0xFF0D_47A1
  private var pen: CGFloat = 3.2
  private var strokes: [[Float]] = []
  private var buf: [Float] = []
  private var finger: UITouch?
  private var shown: (strokes: [[Float]], aspect: CGFloat, pen: CGFloat)?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addSubview(board)
    addSubview(live)
    board.onDraw = { [weak self] in self?.paint($0) }
    isMultipleTouchEnabled = true
    // A sheet or a scroll view must not take the stroke.
    let g = Claim(target: nil, action: nil)
    g.cancelsTouchesInView = false
    g.delaysTouchesEnded = false
    addGestureRecognizer(g)
  }
  private final class Claim: UIGestureRecognizer {
    override func touchesBegan(_ t: Set<UITouch>, with e: UIEvent) { if state == .possible { state = (view as? SignaturePad)?.shown == nil ? .began : .failed } }
    override func touchesEnded(_ t: Set<UITouch>, with e: UIEvent) { if numberOfTouches <= t.count, state == .began || state == .changed { state = .ended } }
    override func touchesCancelled(_ t: Set<UITouch>, with e: UIEvent) { state = .cancelled }
    override func canBePrevented(by g: UIGestureRecognizer) -> Bool { false }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    board.frame = bounds
    live.frame = bounds
  }
  func setColor(_ v: String?) { color = AnnotationStore.parseColor(v, 0xFF0D_47A1); board.setNeedsDisplay() }
  func setPen(_ v: Double?) { pen = clamp(CGFloat(v ?? 3.2), 0.5, 20); board.setNeedsDisplay() }
  func setShown(_ m: [String: Any]?) {
    shown = m.map { (AnnotationStore.strokes($0["strokes"]), clamp(CGFloat(AnnotationStore.number($0["aspect"]) ?? 0.4), 0.01, 100), CGFloat(AnnotationStore.number($0["pen"]) ?? 0.01)) }
    isUserInteractionEnabled = shown == nil
    board.setNeedsDisplay()
  }
  private func changed() { board.setNeedsDisplay(); onStrokes(["count": strokes.count]) }
  func clear() { strokes = []; end(); changed() }
  func undo() { _ = strokes.popLast(); changed() }

  func result() -> [String: Any]? {
    let xs = strokes.flatMap { s in stride(from: 0, to: s.count - 1, by: 2).map { s[$0] } }
    let ys = strokes.flatMap { s in stride(from: 1, to: s.count, by: 2).map { s[$0] } }
    guard let x0 = xs.min(), let x1 = xs.max(), let y0 = ys.min(), let y1 = ys.max() else { return nil }
    let p = Float(pen)
    let l = x0 - p / 2, t = y0 - p / 2, w = x1 - x0 + p, h = y1 - y0 + p
    return ["color": AnnotationStore.colorHex(color), "aspect": Double(h / w), "pen": Double(p / w),
            "strokes": strokes.map { s in s.enumerated().map { Double($0.offset % 2 == 0 ? ($0.element - l) / w : ($0.element - t) / h) } }]
  }

  override func touchesBegan(_ ts: Set<UITouch>, with e: UIEvent?) {
    guard shown == nil, finger == nil, let t = ts.first else { return }
    finger = t
    buf = []
    live.begin(t.location(in: self), color: uiColor(color), width: pen)
    add(t.preciseLocation(in: self))
  }
  override func touchesMoved(_ ts: Set<UITouch>, with e: UIEvent?) {
    guard let f = finger, ts.contains(f) else { return }
    for t in e?.coalescedTouches(for: f) ?? [f] { add(t.preciseLocation(in: self)) }
    live.show()
  }
  override func touchesEnded(_ ts: Set<UITouch>, with e: UIEvent?) {
    guard let f = finger, ts.contains(f) else { return }
    add(f.preciseLocation(in: self))
    finish()
  }
  override func touchesCancelled(_ ts: Set<UITouch>, with e: UIEvent?) { if let f = finger, ts.contains(f) { finish() } }

  private func add(_ p: CGPoint) {
    let x = Float(clamp(p.x, 0, bounds.width)), y = Float(clamp(p.y, 0, bounds.height))
    let n = buf.count
    if n >= 2, abs(x - buf[n - 2]) < 0.4, abs(y - buf[n - 1]) < 0.4 { return }
    buf += [x, y]
    if n > 0 { live.add(CGPoint(x: CGFloat(x), y: CGFloat(y))) }
  }
  private func finish() {
    if !buf.isEmpty { strokes.append(buf); changed() }
    end()
  }
  private func end() { finger = nil; buf = []; live.clear() }

  private func paint(_ c: CGContext) {
    c.setLineCap(.round)
    c.setLineJoin(.round)
    c.setStrokeColor(uiColor(color).cgColor)
    guard let s = shown else {
      c.setLineWidth(pen)
      for x in strokes { c.addPath(InkPath.make(x, 1, 1)); c.strokePath() }
      return
    }
    let w = min(bounds.width, bounds.height / s.aspect)
    c.translateBy(x: (bounds.width - w) / 2, y: (bounds.height - w * s.aspect) / 2)
    c.setLineWidth(max(1, s.pen * w))
    for x in s.strokes { c.addPath(InkPath.make(x, w, w * s.aspect)); c.strokePath() }
  }
}
