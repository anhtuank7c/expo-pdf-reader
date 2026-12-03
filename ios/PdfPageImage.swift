import ExpoModulesCore
import UIKit

/// A page of the document a reader has open, as an image among other views,
/// with what the reader draws over it. Holds an image only near the screen.
final class PdfPageImage: ExpoView, ReaderFollower {
  private let box = SecureContainer()
  private let picture = CALayer()
  private let over = DrawView()
  private let markView = MarkView()
  private var readerId = 0
  private var page = -1
  private var image: CGImage?
  private var wanted: String?
  private var loading = false
  private var failure: String?
  private var retryAt: TimeInterval = 0
  private let near = Locked(false)
  private var link: CADisplayLink?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    addSubview(box)
    box.content.layer.addSublayer(picture)
    box.content.addSubview(over)
    box.content.addSubview(markView)
    over.onDraw = { [weak self] in self?.paint($0) }
  }
  private var reader: PdfReaderView? { PdfReaderView.byId(readerId) }
  func setReader(_ id: Int) { if id != readerId { reader?.removeFollower(self); readerId = id; reader?.addFollower(self); drop() } }
  func setPage(_ p: Int) { if p != page { page = p; drop() } }
  private func drop() { image = nil; wanted = nil; failure = nil; retryAt = 0; refresh() }

  override func layoutSubviews() {
    super.layoutSubviews()
    box.frame = bounds
    for v in [over, markView] { v.frame = bounds }
    refresh()
  }
  override func didMoveToWindow() {
    super.didMoveToWindow()
    link?.invalidate()
    link = nil
    guard window != nil else { near.set(false); reader?.removeFollower(self); return drop() }
    reader?.addFollower(self)
    let l = CADisplayLink(target: Weak(self), selector: #selector(Weak.tick))
    l.preferredFrameRateRange = CAFrameRateRange(minimum: 8, maximum: 20, preferred: 15)
    l.add(to: .main, forMode: .common)
    link = l
  }
  private final class Weak: NSObject {
    weak var v: PdfPageImage?
    init(_ v: PdfPageImage) { self.v = v }
    @objc func tick() { v?.check() }
  }
  /// Loads within a screen of the window, lets go beyond two.
  private func check() {
    guard let w = window, bounds.width > 0, bounds.height > 0 else { return }
    let f = convert(bounds, to: w)
    let away = max(f.minY - w.bounds.height, -f.maxY, 0)
    near.set(away <= w.bounds.height)
    if near.get { load() } else if away > w.bounds.height * 2, !loading, image != nil { image = nil; wanted = nil; refresh() }
  }
  private func load() {
    guard let r = reader, !loading, CACurrentMediaTime() >= retryAt else { return }
    let key = "\(readerId)/\(page)/\(bounds.width)/\(r.theme.rawValue)"
    guard wanted != key else { return }
    wanted = key
    loading = true
    let s = window?.screen.scale ?? 3
    let w = bounds.width * s, h = bounds.height * s
    let k = min(1, sqrt(8_000_000 / (w * h)), 4096 / max(w, h))
    let still = near
    r.renderPage(page, max(1, Int(w * k)), max(1, Int(h * k)), still: { still.get }) { [weak self] i, e in
      guard let self = self else { return }
      self.loading = false
      if self.wanted == key {
        if let i = i { self.image = i; self.failure = nil } else {
          self.wanted = nil
          self.failure = e
          if e != nil { self.retryAt = CACurrentMediaTime() + 3 }
        }
      }
      self.refresh()
    }
  }
  func refresh() {
    guard let r = reader else { return }
    box.setSecure(r.forbidsScreenshots)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    picture.frame = bounds
    picture.backgroundColor = r.theme.paper.cgColor
    picture.contents = image ?? r.themedThumb(page)
    CATransaction.commit()
    markView.tile = r.markTile
    over.setNeedsDisplay()
  }
  private func paint(_ c: CGContext) {
    guard let r = reader else { return }
    r.drawOver(c, page, bounds)
    guard image == nil else { return }
    let a: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 14), .foregroundColor: PageTheme.rgb(150, 150, 150)]
    for (i, t) in ["\(page + 1)", String((failure ?? "").prefix(60))].enumerated() {
      let z = (t as NSString).size(withAttributes: a)
      (t as NSString).draw(at: CGPoint(x: bounds.midX - z.width / 2, y: bounds.midY - z.height / 2 + CGFloat(i) * 25), withAttributes: a)
    }
  }
}
