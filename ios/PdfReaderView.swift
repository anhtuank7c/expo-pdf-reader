import ExpoModulesCore
import UIKit

/// The reader (PdfReaderView.kt is the same on Android). Pages are layers
/// moved by the GPU; what is over them is drawn on one view in view points.
///
/// Pages are laid out in "content" points at zoom 1; the screen shows
/// content × zoom − scroll. Annotations and text are normalized to their page.
final class PdfReaderView: ExpoView, UIGestureRecognizerDelegate {
  let onLoad = EventDispatcher()
  let onPageChange = EventDispatcher()
  let onError = EventDispatcher()
  let onPageError = EventDispatcher()
  let onSelectionChange = EventDispatcher()
  let onAnnotationPress = EventDispatcher()
  let onPagePress = EventDispatcher()
  let onAutoScroll = EventDispatcher()
  let onLinkPress = EventDispatcher()
  let onBookmarkToggle = EventDispatcher()
  let onSignatureEdit = EventDispatcher()
  let onFormChange = EventDispatcher()

  typealias Annotation = AnnotationStore.Annotation
  static let signature = "signature"
  static let blue = PageTheme.rgb(26, 115, 232)
  /// The minimap's bubble and card, unless the app gives its own color.
  static let bubble = PageTheme.rgb(32, 33, 36, 245)
  let gap: CGFloat = 8
  let maxZoom: CGFloat = 6

  // props
  var horizontal = false
  /// Facing pages (two-up spreads): a horizontal-paged mode where a slot holds two pages.
  var spread = false
  /// The first page stands alone, like a book cover, so the rest pair as (1,2), (3,4)...
  var facingCover = true
  private var source: [String: Any]?
  private var initialPage = -1
  var snapToPage = false
  var rtl = false
  var bookmarkCorner = true
  var tool = "none"
  var inkColor: UInt32 = 0xFF0D_47A1
  var inkWidth: Float = 0.004
  var minimap = true
  var minimapAutoHide = false
  var theme = PageTheme.day
  var noteDisplay = "icon"
  private var keepAwake = false
  private var detectLinksOn = true
  private var detectCodesOn = true
  var detectLinks: Bool { detectLinksOn }
  var detectCodes: Bool { detectCodesOn }
  var insetTop: CGFloat = 0
  var insetBottom: CGFloat = 0
  var signatureEditing = false
  var formFilling = false
  /// Fillable fields, read once per document (nil until first asked / needed).
  var formFieldCache: [[String: Any]]?

  // document
  var renderer: PageRenderer?
  var doc: ReaderDocument?
  var pages: [CGRect] = []
  var contentW: CGFloat = 0
  var contentH: CGFloat = 0
  var zoom: CGFloat = 1
  var scroll = CGPoint.zero
  private var restSince: TimeInterval?
  private var restAt: [CGFloat] = []
  private var lastPage = -1
  private var pendingPage = -1
  /// Where the reader was when it left the window: there again when it is back.
  private var resumePage = -1
  private var waiters: [(id: Int, run: (Bool) -> Void)] = []
  private var waiterIds = 0
  let store = AnnotationStore.shared
  let io = DispatchQueue(label: "pdf-reader-io", qos: .userInitiated)
  private let codesIo = DispatchQueue(label: "pdf-reader-codes", qos: .utility)
  /// The size the pages are laid out for. `bounds` has the new size before
  /// layoutSubviews (a rotation), while the pages and the scroll are of the old one.
  var w: CGFloat { box.bounds.width }
  var h: CGFloat { box.bounds.height }
  var scale: CGFloat { window?.screen.scale ?? UIScreen.main.scale }
  var paged: Bool { horizontal || snapToPage }

  // Facing pages: pages are grouped into slots (spreads). Without a cover, slot s
  // holds pages (2s, 2s+1); with a cover, page 0 is alone in slot 0 and the rest
  // pair from slot 1. Non-facing: one page per slot. These keep the slot math in
  // one place for layout, scrolling and the current-page report.
  private var spreadBase: Int { spread && facingCover ? 1 : 0 }
  /// How many slots the pages fill (equals the page count when not facing).
  var slotCount: Int {
    guard let d = doc else { return 0 }
    let n = d.pageCount
    guard spread, n > spreadBase else { return n }
    return spreadBase + (n - spreadBase + 1) / 2
  }
  /// The slot a page sits in.
  func slotOf(_ page: Int) -> Int {
    guard spread, page >= spreadBase else { return page }
    return spreadBase + (page - spreadBase) / 2
  }
  /// The pages in a slot, lowest first (one or two).
  func pagesInSlot(_ slot: Int) -> [Int] {
    guard let d = doc else { return [] }
    let n = d.pageCount
    guard spread, slot >= spreadBase else { return slot < n ? [slot] : [] }
    let lo = spreadBase + (slot - spreadBase) * 2
    return [lo, lo + 1].filter { $0 < n }
  }

  // views
  let box = SecureContainer()
  let pagesView = UIView()
  let over = DrawView()
  let inkLayer = InkLayer()
  let editLayer = DrawView()
  let markView = MarkView()
  var pageLayers: [Int: CALayer] = [:]
  var tileLayers: [PageRenderer.Key: CALayer] = [:]
  var markTile: UIImage?
  private var themedThumbs: [Int: (CGImage, CGImage)] = [:]

  // annotations and text (PdfReaderEdit.swift)
  var annotations: [Int: [Annotation]] = [:]
  var hitRects: [(id: String, rect: CGRect)] = []
  var cornerRects: [Int: CGRect] = [:]
  var textPages = LRU<Int, TextPage>(limit: 12)

  // Accessibility: each on-screen page is a VoiceOver element with its text
  // (the pages are drawn, not subviews). See PdfReaderA11y.swift.
  var a11yLabel = "Page {page} of {pageCount}"
  var a11yText: [Int: String] = [:]
  var a11yElements: [UIAccessibilityElement] = []
  override var isAccessibilityElement: Bool { get { false } set {} }
  override var accessibilityElements: [Any]? {
    get { a11yElements.isEmpty && !pages.isEmpty ? buildA11yElements() : a11yElements }
    set {}
  }

  struct Selection {
    let page: Int, text: TextPage
    var anchor: Int, focus: Int
    var start: Int { min(anchor, focus) }
    var end: Int { max(anchor, focus) }
    var rects: [CGRect] { text.rects(start, end) }
  }
  var selection: Selection?
  var draggingHandle = 0
  var searchHits: [Int: [CGRect]] = [:]
  var searchCurrent: (page: Int, rects: [CGRect])?
  var targets: [Int: [PageTargets.Target]] = [:]
  private var targetsLoading = Set<Int>()
  private var targetWaiters: [Int: [([PageTargets.Target]) -> Void]] = [:]
  var read = BitSet()
  var chapters: [(page: Int, title: String, level: Int)] = []
  var strokePaths: [String: (stamp: Int64, count: Int, aspect: CGFloat, paths: [(CGPath, CGRect)])] = [:]
  // ink
  var inkPage = -1
  var inkRect = CGRect.zero
  var inkBuffer: [Float] = []
  var inkSession: [Int: String] = [:]
  var pendingInk = 0
  var ownChangeAt: TimeInterval = 0
  private var reloadItem: DispatchWorkItem?
  // held signature
  var editing: Annotation?
  var editPage = 0
  var editBox = CGRect.zero
  var editPaths: [CGPath] = []
  var editAspect: CGFloat = 1
  var editPen: CGFloat = 1
  var editMode = 0
  var editStart = CGRect.zero
  var editDown = CGPoint.zero
  var editSpan: CGFloat = 1
  var editMoved = false
  // minimap
  var minimapDragging = false
  var minimapPage = -1
  var railActiveAt: TimeInterval = 0
  var railLast: CGPoint?
  var railPos: CGFloat = 0
  var railTouchLast: CGFloat = 0
  var railSpeed: CGFloat = 1

  private static var numbers = 0
  private static var byNumber: [Int: WeakRef] = [:]
  private final class WeakRef { weak var v: PdfReaderView?; init(_ v: PdfReaderView) { self.v = v } }
  let number: Int
  static func byId(_ id: Int) -> PdfReaderView? { byNumber[id]?.v }
  private let followers = NSHashTable<AnyObject>.weakObjects()
  func addFollower(_ v: ReaderFollower) { followers.add(v); v.refresh() }
  func removeFollower(_ v: ReaderFollower) { followers.remove(v) }
  var forbidsScreenshots: Bool { doc?.rights["allowScreenshots"] as? Bool == false }

  /// A file and a plain URL always print; a sealed book only when its license grants it.
  var canPrint: Bool {
    guard let d = doc else { return false }
    return d.licenseId == nil || (d.rights["canPrint"] as? Bool == true)
  }

  private static let printQueue = DispatchQueue(label: "expo.modules.pdfreader.print", qos: .userInitiated)

  /// Prints the open document. A file prints straight from its path; a URL or a
  /// sealed book is read in full into a temporary file first. `done(completed, error)`.
  func printDocument(_ jobName: String?, _ done: @escaping (Bool, Error?) -> Void) {
    guard let d = doc else { return done(false, PdfError("No document is open")) }
    guard canPrint else { return done(false, PdfError("Printing is not allowed for this book")) }
    let name = jobName ?? d.path.map { ($0 as NSString).lastPathComponent } ?? "Document"
    if let path = d.path {
      DispatchQueue.main.async { [weak self] in
        PdfPrint.present(URL(fileURLWithPath: path), jobName: name, from: self, done)
      }
      return
    }
    Self.printQueue.async { [weak self] in
      do {
        let data = try Self.readAll(d)
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("print-\(UUID().uuidString).pdf")
        try data.write(to: tmp, options: .atomic)
        DispatchQueue.main.async {
          PdfPrint.present(tmp, jobName: name, from: self) { completed, error in
            try? FileManager.default.removeItem(at: tmp)
            done(completed, error)
          }
        }
      } catch { DispatchQueue.main.async { done(false, error) } }
    }
  }

  private static func readAll(_ d: ReaderDocument) throws -> Data {
    var out = Data(capacity: Int(min(d.length, 1 << 24)))
    let chunk: UInt64 = 1 << 20
    var pos: UInt64 = 0
    while pos < d.length {
      let n = Int(min(chunk, d.length - pos))
      let part = try d.read(pos, n)
      if part.isEmpty { break }
      out.append(part)
      pos += UInt64(part.count)
    }
    return out
  }

  required init(appContext: AppContext? = nil) {
    Self.numbers += 1
    number = Self.numbers
    super.init(appContext: appContext)
    Self.byNumber = Self.byNumber.filter { $0.value.v != nil }
    Self.byNumber[number] = WeakRef(self)
    clipsToBounds = true
    pagesView.backgroundColor = colors.background ?? theme.around
    addSubview(box)
    for v in [pagesView, over, inkLayer, editLayer, markView] { box.content.addSubview(v) }
    pagesView.isUserInteractionEnabled = false
    pagesView.clipsToBounds = true
    over.onDraw = { [weak self] in self?.drawOverlay($0) }
    editLayer.onDraw = { [weak self] in self?.drawEdit($0) }
    setUpGestures()
    // A signal from outside this view: it moved to or from the background.
    NotificationCenter.default.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
    storeToken = store.addListener { [weak self] in self?.storeChanged($0) }
  }
  private var storeToken: UUID?
  deinit {
    if let t = storeToken { store.removeListener(t) }
    renderer?.close()
    link?.invalidate()
  }
  @objc private func background() { saveProgressNow() }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard box.frame != bounds else { return }
    let page = pages.isEmpty ? pendingPage : currentPage()
    let place = placeOn(page)
    box.frame = bounds
    for v in [pagesView, over, inkLayer, editLayer, markView] as [UIView] { v.frame = bounds }
    layoutPages()
    if page >= 0, !pages.isEmpty {
      scrollToPage(page, animated: false)
      if let place { showAtCenter(page, place) }
      pendingPage = -1
    }
    if doc != nil, !pages.isEmpty { settle(true) }
  }

  override func willMove(toWindow w: UIWindow?) {
    super.willMove(toWindow: w)
    guard w == nil, window != nil else { return }
    saveProgressNow()
    if doc != nil, !pages.isEmpty { resumePage = currentPage() }
    if keepAwake { UIApplication.shared.isIdleTimerDisabled = false }
    autoScroll = false
    stopMotion()
    link?.invalidate()
    link = nil
    renderer?.close()
    renderer = nil
    doc = nil
  }
  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil else { return }
    if keepAwake { UIApplication.shared.isIdleTimerDisabled = true }
    // Back on a window (a screen that was detached): the document was let go.
    if renderer == nil, source != nil { reopen() }
  }

  /* --- props */

  func setSource(_ s: [String: Any]?) {
    if let a = s, let b = source, NSDictionary(dictionary: a).isEqual(to: b) { return }
    source = s
    resumePage = -1
    settle(false)
    reopen()
  }
  private func relayout(_ change: () -> Void) {
    let page = currentPage()
    change()
    layoutPages()
    scrollToPage(page, animated: false)
  }
  func setMode(_ v: String?) {
    let h = v == "horizontal" || v == "facing", sp = v == "facing"
    if h != horizontal || sp != spread { relayout { horizontal = h; spread = sp; zoom = 1 } }
  }
  func setFacingCover(_ v: Bool?) { let b = v ?? true; if b != facingCover { relayout { facingCover = b; zoom = 1 } } }
  func setSnapToPage(_ v: Bool?) { if (v == true) != snapToPage { relayout { snapToPage.toggle(); zoom = 1 } } }
  func setPageDirection(_ v: String?) { if (v == "rtl") != rtl { relayout { rtl.toggle() } } }
  func setBookmarkCorner(_ v: Bool?) { bookmarkCorner = v ?? true; redraw() }
  func setInitialPage(_ v: Int?) { initialPage = v ?? -1 }
  func setTool(_ v: String?) {
    let t = v ?? "none"
    guard t != tool else { return }
    tool = t
    pan.minimumNumberOfTouches = t == "ink" ? 2 : 1
    inkSession = [:]
    if t != "none" { endEdit() }
    clearSelection()
  }
  func setInkColor(_ v: String?) {
    let c = AnnotationStore.parseColor(v, 0xFF0D_47A1)
    if c != inkColor { inkSession = [:] }
    inkColor = c
  }
  func setInkWidth(_ v: Double?) {
    let x = min(max(Float(v ?? 0.004), 0.0005), 0.05)
    if x != inkWidth { inkSession = [:] }
    inkWidth = x
  }
  func setMinimap(_ v: Bool?) { minimap = v ?? true; redraw() }
  func setMinimapAutoHide(_ v: Bool?) { minimapAutoHide = v == true; railActiveAt = now; redraw() }
  func setNoteDisplay(_ v: String?) { noteDisplay = v == "text" ? "text" : "icon"; redraw() }
  func setPageTheme(_ v: String?) {
    let t = PageTheme(rawValue: v ?? "day") ?? .day
    guard t != theme else { return }
    theme = t
    themedThumbs = [:]
    // Not the view's own: React Native sets that from its style.
    pagesView.backgroundColor = colors.background ?? t.around
    redraw()
  }
  /// The reader's own words, in English; `labels` from JS replaces any of them.
  static let defaultLabels: [String: String] = [
    "railBubble": "{page} · {percent}%",
    "cardPage": "Page {page} of {count}",
    "cardRead": "Read {percent}% · {read} of {count} pages",
    "scrubHalf": "Half-speed scrubbing",
    "scrubQuarter": "Quarter-speed scrubbing",
    "pageRetrying": "Can't load this page, retrying…",
    "pageError": "{message}",
  ]
  /// The words the reader draws, from JS: templates with {page}, {count}, {percent}, {read}, {message}.
  var labels: [String: String] = [:]
  func setLabels(_ v: [String: Any]?) {
    labels = (v ?? [:]).compactMapValues { $0 as? String }
    redraw()
  }
  func label(_ key: String, _ values: [String: Any] = [:]) -> String {
    var s = labels[key] ?? Self.defaultLabels[key] ?? key
    for (k, v) in values { s = s.replacingOccurrences(of: "{\(k)}", with: "\(v)") }
    return s
  }
  /// The app's own colors (0xAARRGGBB from JS), over those of the page theme.
  struct Colors { var accent, track, bubble, bubbleText, background: UIColor? }
  var colors = Colors()
  func setColors(_ v: [String: Any]?) {
    func get(_ k: String) -> UIColor? {
      guard let n = (v?[k] as? NSNumber)?.int64Value else { return nil }
      let x = UInt32(truncatingIfNeeded: n)
      return UIColor(red: CGFloat(x >> 16 & 255) / 255, green: CGFloat(x >> 8 & 255) / 255, blue: CGFloat(x & 255) / 255, alpha: CGFloat(x >> 24 & 255) / 255)
    }
    colors = Colors(accent: get("accent"), track: get("track"), bubble: get("bubble"), bubbleText: get("bubbleText"), background: get("background"))
    pagesView.backgroundColor = colors.background ?? theme.around
    redraw()
  }
  var accent: UIColor { colors.accent ?? theme.accent }
  func setKeepAwake(_ v: Bool?) {
    guard (v == true) != keepAwake else { return }
    keepAwake = v == true
    if window != nil { UIApplication.shared.isIdleTimerDisabled = keepAwake }
  }
  func setContentInset(_ v: [String: Any]?) {
    let t = CGFloat(AnnotationStore.number(v?["top"]) ?? 0), b = CGFloat(AnnotationStore.number(v?["bottom"]) ?? 0)
    guard t != insetTop || b != insetBottom else { return }
    let page = pages.isEmpty ? -1 : currentPage()
    let dy = t - insetTop
    insetTop = t
    insetBottom = b
    layoutPages()
    if page < 0 { return }
    if paged { scrollToPage(page, animated: false) } else {
      scroll.y += dy * zoom
      clampScroll()
      redraw()
    }
  }
  func setDetectLinks(_ v: Bool?) { detectLinksOn = v ?? true; redraw() }
  func setDetectCodes(_ v: Bool?) {
    guard (v ?? true) != detectCodesOn else { return }
    detectCodesOn = v ?? true
    targets = [:]
    targetsLoading = []
    redraw()
  }
  func setSignatureEditing(_ v: Bool?) {
    signatureEditing = v ?? false
    if !signatureEditing { endEdit() }
    inkSession = [:]
  }

  /* --- document */

  private func reopen() {
    saveProgressNow()
    renderer?.close()
    renderer = nil
    stopMotion()
    doc = nil
    pages = []
    lastPage = -1
    annotations = [:]
    endEdit()
    textPages.clear()
    wordCounts = [:]
    targets = [:]
    targetsLoading = []
    targetWaiters.values.joined().forEach { $0([]) }
    targetWaiters = [:]
    searchHits = [:]
    searchCurrent = nil
    chapters = []
    strokePaths = [:]
    themedThumbs = [:]
    autoPage = -1
    pageEnteredAt = now
    selection = nil
    read = BitSet()
    markTile = nil
    for l in pageLayers.values { l.removeFromSuperlayer() }
    for l in tileLayers.values { l.removeFromSuperlayer() }
    pageLayers = [:]
    tileLayers = [:]
    box.setSecure(false)
    guard let s = source else { return redraw() }
    let r = PageRenderer(onRendered: { [weak self] in self?.redraw() }, onPageError: { [weak self] p, m in self?.onPageError(["page": p, "message": m]) },
                         onSizesChanged: { [weak self] in self?.relayoutKeepingView() })
    renderer = r
    r.open({
      let d = try ReaderDocument.open(s)
      d.signatureCount = d.pdf.signatureCount
      return d
    }) { [weak self, weak r] d, error in
      guard let self = self, let r = r, self.renderer === r else { return }
      guard let d = d else {
        self.settle(false)
        var payload: [String: Any] = ["message": error.map { $0 is URLError ? r.describe($0) : $0.localizedDescription } ?? "Could not open the document"]
        if let code = (error as? PdfError)?.code { payload["code"] = code }
        return self.onError(payload)
      }
      self.doc = d
      // Before anything of the book is on screen.
      self.box.setSecure(self.forbidsScreenshots)
      self.markTile = d.mark
      self.markView.tile = d.mark
      self.zoom = 1
      self.layoutPages()
      let p = self.store.progress(d.docKey)
      self.read = p?.read ?? BitSet()
      let start = self.pendingPage >= 0 ? self.pendingPage : self.resumePage >= 0 ? self.resumePage : self.initialPage >= 0 ? self.initialPage : p?.page ?? 0
      self.scrollToPage(start, animated: false)
      self.pendingPage = self.pages.isEmpty ? start : -1
      self.resumePage = -1
      self.loadAnnotations()
      self.loadChapters()
      self.onLoad(["pageCount": d.pageCount, "watermark": d.watermark, "rights": d.rights, "docKey": d.docKey, "signatureCount": d.signatureCount, "page": start, "reader": self.number,
                   "readPages": self.read.cardinality, "isFile": d.path != nil, "isStale": d.isStale])
      if !self.pages.isEmpty { self.settle(true) }
      self.a11yText.removeAll()
      self.a11yInvalidate()
    }
    redraw()
  }

  /// Runs `work(true)` once the pages are laid out: a full screen modal takes the view off the
  /// window, where the document is let go, and what it asks for comes before it is open again.
  /// `work(false)` if that does not happen (another document, an error, 20 s).
  func whenReady(_ work: @escaping (Bool) -> Void) {
    if doc != nil, !pages.isEmpty { return work(true) }
    guard source != nil else { return work(false) }
    waiterIds += 1
    let id = waiterIds
    waiters.append((id, work))
    // Holds the view until then: what waits is always answered.
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
      guard let i = self.waiters.firstIndex(where: { $0.id == id }) else { return }
      self.waiters.remove(at: i).run(false)
    }
  }
  private func settle(_ ready: Bool) {
    let all = waiters
    waiters = []
    all.forEach { $0.run(ready) }
  }

  func withDocument<T>(_ work: @escaping (ReaderDocument) throws -> T, _ done: @escaping (T?, Error?) -> Void) {
    guard let r = renderer else { return done(nil, PdfError("No document")) }
    r.withDocument(work, done)
  }

  private func storeChanged(_ key: String) {
    guard key == doc?.docKey, pendingInk == 0 else { return }
    if now - ownChangeAt < 0.6 { reloadSoon() } else { loadAnnotations() }
  }
  func reloadSoon() {
    reloadItem?.cancel()
    let i = DispatchWorkItem { [weak self] in self?.loadAnnotations() }
    reloadItem = i
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: i)
  }
  func loadAnnotations() {
    guard let key = doc?.docKey else { return }
    io.async { [weak self, store] in
      let list = store.list(key)
      DispatchQueue.main.async {
        guard let self = self, self.doc?.docKey == key, self.pendingInk == 0 else { return }
        self.annotations = Dictionary(grouping: list, by: \.page)
        self.strokePaths = self.strokePaths.filter { k, _ in list.contains { $0.id == k } }
        self.followEdit()
        self.redraw()
      }
    }
  }

  /* --- layout */

  func layoutPages() {
    guard let d = doc, w > 0, h > 0 else { return }
    let n = d.pageCount
    var out: [CGRect] = []
    out.reserveCapacity(n)
    let free = max(1, h - insetTop - insetBottom)
    if !paged {
      var y = gap + insetTop
      for i in 0..<n {
        let ph = w * d.aspect(i)
        out.append(CGRect(x: 0, y: y, width: w, height: ph))
        y += ph + gap
      }
      contentW = w
      contentH = y + insetBottom
    } else if spread {
      out = Array(repeating: .zero, count: n)
      let half = w / 2
      for slot in 0..<slotCount {
        let col = CGFloat(rtl ? slotCount - 1 - slot : slot)
        let x0 = col * w
        let ps = pagesInSlot(slot)
        if ps.count == 1 {
          let i = ps[0], a = d.aspect(i)
          let pw = min(w, free / a), ph = pw * a
          out[i] = CGRect(x: x0 + (w - pw) / 2, y: insetTop + (free - ph) / 2, width: pw, height: ph)
        } else {
          for (k, i) in ps.enumerated() {
            let a = d.aspect(i)
            let pw = min(half, free / a), ph = pw * a
            // The lower page index sits on the left (on the right in RTL); the pair meets at the slot's centre.
            let onLeft = rtl ? k == 1 : k == 0
            let x = onLeft ? x0 + half - pw : x0 + half
            out[i] = CGRect(x: x, y: insetTop + (free - ph) / 2, width: pw, height: ph)
          }
        }
      }
      contentW = w * CGFloat(slotCount)
      contentH = h
    } else {
      for i in 0..<n {
        let a = d.aspect(i)
        let pw = min(w, free / a), ph = pw * a
        let slot = CGFloat(horizontal && rtl ? n - 1 - i : i)
        out.append(CGRect(x: (horizontal ? slot * w : 0) + (w - pw) / 2, y: (horizontal ? 0 : slot * h) + insetTop + (free - ph) / 2, width: pw, height: ph))
      }
      contentW = horizontal ? w * CGFloat(n) : w
      contentH = horizontal ? h : h * CGFloat(n)
    }
    pages = out
    clampScroll()
    redraw()
  }

  // Over ranges, pages far from the reader keep the first page's size until
  // they come near (ReaderDocument.open): their real sizes are read a few
  // pages ahead, and the layout follows without moving what is on screen.
  private var resolvingSizes = false

  private func resolveSizesNear(_ first: Int, _ last: Int) {
    guard let d = doc, !resolvingSizes, !d.allSizesKnown else { return }
    let from = max(0, first - 2), to = min(d.pageCount - 1, last + 6)
    guard from <= to, !(from...to).allSatisfy(d.sizeKnown) else { return }
    resolvingSizes = true
    let opened = renderer
    withDocument({ dd in dd.resolveSizes(from, to) }) { [weak self] changed, _ in
      guard let self = self else { return }
      self.resolvingSizes = false
      guard self.renderer === opened, self.doc === d else { return }
      if changed == true { self.relayoutKeepingView() }
      self.redraw()
    }
  }

  /// Lays the pages out again (sizes changed) with the same point of the same page in the middle.
  func relayoutKeepingView() {
    guard doc != nil, !pages.isEmpty, w > 0, h > 0 else { return }
    let page = currentPage()
    let p = pages[page]
    let f = CGPoint(x: p.width > 0 ? ((scroll.x + w / 2) / zoom - p.minX) / p.width : 0.5,
                    y: p.height > 0 ? ((scroll.y + h / 2) / zoom - p.minY) / p.height : 0.5)
    let before = scroll
    layoutPages()
    let q = pages[page]
    scroll = CGPoint(x: (q.minX + f.x * q.width) * zoom - w / 2, y: (q.minY + f.y * q.height) * zoom - h / 2)
    clampScroll()
    // An animated scroll in progress goes on from the moved point (a fling moves by its speed).
    if case let .to(a, b, start) = motion {
      let dx = scroll.x - before.x, dy = scroll.y - before.y
      motion = .to(from: CGPoint(x: a.x + dx, y: a.y + dy), to: CGPoint(x: b.x + dx, y: b.y + dy), start: start)
    }
    redraw()
  }

  func clampScroll() {
    let mx = contentW * zoom - w, my = contentH * zoom - h
    scroll.x = mx <= 0 ? mx / 2 : min(max(scroll.x, 0), mx)
    scroll.y = my <= 0 ? my / 2 : min(max(scroll.y, 0), my)
  }

  private func slotAtCenter() -> Int {
    guard w > 0, h > 0, !pages.isEmpty else { return 0 }
    let units = spread ? slotCount : pages.count
    let v = horizontal ? (scroll.x + w / 2) / (w * zoom) : (scroll.y + h / 2) / (h * zoom)
    let s = min(max(Int(v), 0), units - 1)
    let slot = rtl && horizontal ? units - 1 - s : s
    return spread ? (pagesInSlot(slot).first ?? 0) : slot
  }
  func currentPage() -> Int {
    if pages.isEmpty { return 0 }
    if paged { return slotAtCenter() }
    let y = (scroll.y + h / 2) / zoom
    var lo = 0, hi = pages.count - 1
    while lo < hi {
      let mid = (lo + hi + 1) / 2
      if pages[mid].minY - gap / 2 <= y { lo = mid } else { hi = mid - 1 }
    }
    return lo
  }
  func pageOffset(_ page: Int) -> CGPoint {
    let i = min(max(page, 0), pages.count - 1)
    if horizontal {
      let units = spread ? slotCount : pages.count, slot = slotOf(i)
      return CGPoint(x: CGFloat(rtl ? units - 1 - slot : slot) * w * zoom, y: scroll.y)
    }
    if snapToPage { return CGPoint(x: scroll.x, y: CGFloat(i) * h * zoom) }
    return CGPoint(x: scroll.x, y: (pages[i].minY - gap - insetTop) * zoom)
  }
  /// Continuous: where the middle of the view is on `page`, as fractions of it. nil at the top of
  /// the page (there, the top is what to keep) and in the paged modes, which show whole pages.
  private func placeOn(_ page: Int) -> CGPoint? {
    guard !paged, pages.indices.contains(page), pages[page].width > 0 else { return nil }
    if abs(scroll.y - max(0, pageOffset(page).y)) < 2, zoom <= 1.01 { return nil }
    let p = pages[page]
    return CGPoint(x: ((scroll.x + w / 2) / zoom - p.minX) / p.width, y: min(max(((scroll.y + h / 2) / zoom - p.minY) / p.height, 0), 1))
  }
  private func showAtCenter(_ page: Int, _ place: CGPoint) {
    let p = pages[page]
    scroll = CGPoint(x: (p.minX + place.x * p.width) * zoom - w / 2, y: (p.minY + place.y * p.height) * zoom - h / 2)
    clampScroll()
    redraw()
  }
  func scrollToPage(_ page: Int, animated: Bool) {
    guard !pages.isEmpty else { return }
    let p = pageOffset(page)
    if animated { animateScroll(p) } else {
      stopMotion()
      scroll = p
      clampScroll()
      redraw()
    }
  }
  func goToPage(_ p: Int, _ animated: Bool) { if doc == nil || pages.isEmpty { pendingPage = p } else { scrollToPage(p, animated: animated) } }
  func settleOnPage(_ target: Int? = nil) {
    guard !pages.isEmpty else { return }
    let p = pageOffset(target ?? slotAtCenter())
    if abs(p.x - scroll.x) > 0.5 || abs(p.y - scroll.y) > 0.5 { animateScroll(p) }
  }
  func screenRect(_ i: Int) -> CGRect {
    let p = pages[i]
    return CGRect(x: p.minX * zoom - scroll.x, y: p.minY * zoom - scroll.y, width: p.width * zoom, height: p.height * zoom)
  }
  func pageAt(_ p: CGPoint) -> Int { visiblePages().first { screenRect($0).contains(p) } ?? -1 }
  func normalized(_ page: Int, _ p: CGPoint) -> CGPoint {
    let r = screenRect(page)
    return CGPoint(x: (p.x - r.minX) / r.width, y: (p.y - r.minY) / r.height)
  }
  func place(_ q: CGRect, _ r: CGRect) -> CGRect { CGRect(x: r.minX + q.minX * r.width, y: r.minY + q.minY * r.height, width: q.width * r.width, height: q.height * r.height) }
  /// Most urgent first: the current page, then the others.
  func visiblePages() -> [Int] {
    guard !pages.isEmpty, zoom > 0 else { return [] }
    let view = CGRect(x: scroll.x / zoom, y: scroll.y / zoom, width: w / zoom, height: h / zoom)
    let c = currentPage()
    var out = [c]
    var i = c - 1
    while i >= 0, pages[i].intersects(view) { out.insert(i, at: 1); i -= 1 }
    i = c + 1
    while i < pages.count, pages[i].intersects(view) { out.append(i); i += 1 }
    return out.filter { pages[$0].intersects(view) }
  }
  func anchor(_ r: CGRect) -> [String: Any] { ["x": Double(r.minX), "y": Double(r.minY), "width": Double(r.width), "height": Double(r.height)] }
  /// Events take no nulls: left out, at every level.
  func noNulls(_ m: [String: Any]) -> [String: Any] {
    m.compactMapValues { v in v is NSNull ? nil : (v as? [String: Any]).map { noNulls($0) } ?? (v as? [Any])?.filter { !($0 is NSNull) } ?? v }
  }

  /* --- frames: redraw once per frame, and what moves by itself */

  var now: TimeInterval { CACurrentMediaTime() }
  private var link: CADisplayLink?
  private var dirty = false
  private var redrawAt: TimeInterval?
  private enum Motion {
    case none
    case to(from: CGPoint, to: CGPoint, start: TimeInterval)
    case fling(v: CGPoint)
    case zoom(from: CGFloat, to: CGFloat, at: CGPoint, start: TimeInterval)
  }
  private var motion = Motion.none
  var resting: Bool { if case .none = motion { return true } else { return false } }
  var moving: Bool { !resting || pinch.state == .changed || pinch.state == .began || minimapDragging }
  private final class Target: NSObject {
    weak var v: PdfReaderView?
    init(_ v: PdfReaderView) { self.v = v }
    @objc func tick(_ l: CADisplayLink) { if let v = v { v.tick(l) } else { l.invalidate() } }
  }
  func redraw() {
    dirty = true
    wake()
  }
  private func wake() {
    if link == nil, window != nil {
      let l = CADisplayLink(target: Target(self), selector: #selector(Target.tick(_:)))
      l.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
      l.add(to: .main, forMode: .common)
      link = l
    }
    link?.isPaused = false
  }
  func redrawLater(_ s: TimeInterval) { redrawAt = min(redrawAt ?? .infinity, now + s); wake() }

  /// A page's content changed (a form field was filled): drop its cached render
  /// and layers so it rasterizes again, and forget the read-once field values.
  func refreshPage(_ page: Int) {
    renderer?.invalidate(page)
    themedThumbs[page] = nil
    if let l = pageLayers[page] { l.removeFromSuperlayer(); pageLayers[page] = nil }
    for (k, l) in tileLayers where k.page == page { l.removeFromSuperlayer(); tileLayers[k] = nil }
    formFieldCache = nil
    redraw()
  }

  private var lastTick: TimeInterval = 0
  private func tick(_ l: CADisplayLink) {
    let dt = lastTick == 0 ? 1 / 60 : min(max(l.timestamp - lastTick, 0), 0.1)
    lastTick = l.timestamp
    step(dt)
    if autoScroll, doc != nil, !pages.isEmpty, !autoPaused { autoStep(CGFloat(dt)) }
    if let t = redrawAt, now >= t { redrawAt = nil; dirty = true }
    if dirty { dirty = false; update() }
    if resting, !autoScroll, redrawAt == nil, !dirty { l.isPaused = true; lastTick = 0 }
  }

  private func step(_ dt: TimeInterval) {
    switch motion {
    case .none: return
    case let .to(a, b, start):
      let t = min(1, (now - start) / 0.26), e = CGFloat(1 - pow(1 - t, 3))
      scroll = CGPoint(x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e)
      if t >= 1 { motion = .none }
      clampScroll()
    case let .fling(v):
      let before = scroll
      scroll = CGPoint(x: scroll.x + v.x * CGFloat(dt), y: scroll.y + v.y * CGFloat(dt))
      clampScroll()
      let k = CGFloat(pow(0.998, dt * 1000))
      let next = CGPoint(x: v.x * k, y: v.y * k)
      motion = hypot(next.x, next.y) < 12 || before == scroll ? .none : .fling(v: next)
    case let .zoom(a, b, p, start):
      let t = min(1, (now - start) / 0.22), e = CGFloat(1 - pow(1 - t, 2))
      zoomAround(a + (b - a) * e, p)
      if t >= 1 {
        motion = .none
        if paged, zoom <= 1.01 { settleOnPage() }
      }
    }
    dirty = true
  }
  func stopMotion() { motion = .none }
  func animateScroll(_ p: CGPoint) { motion = .to(from: scroll, to: p, start: now); redraw() }
  func zoomAround(_ z: CGFloat, _ p: CGPoint) {
    let k = z / zoom
    scroll = CGPoint(x: (scroll.x + p.x) * k - p.x, y: (scroll.y + p.y) * k - p.y)
    zoom = z
    clampScroll()
    redraw()
  }

  /* --- a frame: page layers, tiles, what is wanted */

  func themedThumb(_ page: Int) -> CGImage? {
    guard let t = renderer?.thumb(page) else { return nil }
    if theme == .day { return t }
    if let c = themedThumbs[page], c.0 === t { return c.1 }
    guard let x = theme.apply(t) else { return t }
    if themedThumbs.count > 40 { themedThumbs = [:] }
    themedThumbs[page] = (t, x)
    return x
  }
  func baseKey(_ i: Int) -> PageRenderer.Key { PageRenderer.Key(page: i, pageWidth: max(1, Int((pages[i].width * scale).rounded())), theme: theme) }

  private func update() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    over.setNeedsDisplay()
    if editing != nil { editLayer.setNeedsDisplay() }
    for case let f as ReaderFollower in followers.allObjects { f.refresh() }
    guard let r = renderer, !pages.isEmpty else { return }
    let visible = visiblePages()
    var wants: [PageRenderer.Key] = []
    var tiles: [PageRenderer.Key] = []
    for i in visible {
      let k = baseKey(i)
      let layer = pageLayers[i] ?? {
        let l = CALayer()
        l.contentsGravity = .resize
        l.isOpaque = true
        pagesView.layer.insertSublayer(l, at: 0)
        pageLayers[i] = l
        return l
      }()
      layer.backgroundColor = theme.paper.cgColor
      layer.frame = screenRect(i)
      wants.append(k)
      if let image = r.image(k) { layer.contents = image } else {
        // The page in other colors, or its thumbnail, until it is there.
        let t = themedThumb(i)
        layer.contents = t
        if t == nil { r.wantThumb(i) }
      }
      if zoom > 1.15, !moving { tiles += tileKeys(i) }
    }
    for (i, l) in pageLayers where !visible.contains(i) { l.removeFromSuperlayer(); pageLayers[i] = nil }
    let keep = Set(tiles)
    for (k, l) in tileLayers {
      // While zooming, the tiles there are move with their page.
      if moving, zoom > 1.01, visible.contains(k.page), k.theme == theme { l.frame = tileFrame(k) } else if !keep.contains(k) { l.removeFromSuperlayer(); tileLayers[k] = nil }
    }
    for k in tiles {
      guard let image = r.image(k) else { continue }
      let l = tileLayers[k] ?? {
        let l = CALayer()
        pagesView.layer.addSublayer(l)
        tileLayers[k] = l
        return l
      }()
      l.contents = image
      l.frame = tileFrame(k)
    }
    wants = tiles + wants
    let onScreen = wants.count
    let first = visible.min() ?? 0, last = visible.max() ?? 0
    for i in stride(from: last + 1, through: min(last + 3, pages.count - 1), by: 1) { wants.append(baseKey(i)) }
    for i in stride(from: first - 1, through: max(first - 2, 0), by: -1) { wants.append(baseKey(i)) }
    r.want(wants, onScreen: onScreen)
    resolveSizesNear(first, last)

    if !moving {
      markRead(visible)
      if !autoScroll, tool != "ink", targetsLoading.isEmpty, let p = visible.first(where: { targets[$0] == nil }) {
        // Links and codes are looked for on a page that stays: once the pages
        // have been still for 0.6 s, not at every short stop between flings
        // (each look renders the page large and scans it for codes).
        let at = [scroll.x, scroll.y, zoom]
        if restSince == nil || at != restAt { restSince = now; restAt = at }
        let wait = (restSince ?? now) + 0.6 - now
        if wait <= 0 { loadTargets(p) } else { redrawLater(wait) }
      }
    } else {
      restSince = nil
    }
    let page = currentPage()
    if page != lastPage {
      pageTurned(lastPage, page)
      lastPage = page
      onPageChange(["page": page, "pageCount": pages.count, "readPages": read.cardinality])
      announceA11yPage(page)
    }
  }

  private func tileKeys(_ i: Int) -> [PageRenderer.Key] {
    // In steps of 25%, so a small pinch does not throw away every tile.
    let level = max(1.25, floor(zoom * 4) / 4)
    let pw = Int((pages[i].width * level * scale).rounded())
    let ph = Int(CGFloat(pw) * pages[i].height / pages[i].width)
    let r = screenRect(i)
    let k = r.width / CGFloat(pw)
    let x0 = max(0, -r.minX / k), y0 = max(0, -r.minY / k), x1 = min((w - r.minX) / k, CGFloat(pw)), y1 = min((h - r.minY) / k, CGFloat(ph))
    guard x1 > x0, y1 > y0 else { return [] }
    var out: [PageRenderer.Key] = []
    for ty in stride(from: Int(y0) / 512 * 512, to: Int(y1.rounded(.up)), by: 512) {
      for tx in stride(from: Int(x0) / 512 * 512, to: Int(x1.rounded(.up)), by: 512) { out.append(PageRenderer.Key(page: i, pageWidth: pw, tileX: tx, tileY: ty, tileSize: 512, theme: theme)) }
    }
    return out
  }
  private func tileFrame(_ k: PageRenderer.Key) -> CGRect {
    guard pages.indices.contains(k.page) else { return .zero }
    let r = screenRect(k.page)
    let s = r.width / CGFloat(k.pageWidth)
    let ph = Int(CGFloat(k.pageWidth) * (doc?.aspect(k.page) ?? 1))
    return CGRect(x: r.minX + CGFloat(k.tileX) * s, y: r.minY + CGFloat(k.tileY) * s, width: CGFloat(min(512, k.pageWidth - k.tileX)) * s, height: CGFloat(min(512, ph - k.tileY)) * s)
  }

  func renderPage(_ page: Int, _ pw: Int, _ ph: Int, still: @escaping () -> Bool, done: @escaping (CGImage?, String?) -> Void) {
    guard let r = renderer, pages.indices.contains(page) else { return done(nil, nil) }
    let t = theme
    r.renderImage(page, pw, ph, still: still) { i, e in done(i.flatMap { t.apply($0) ?? $0 }, e) }
  }

  /* --- gestures */

  let pan = UIPanGestureRecognizer()
  let pinch = UIPinchGestureRecognizer()
  private let single = UITapGestureRecognizer()
  private let double = UITapGestureRecognizer()
  private let triple = UITapGestureRecognizer()
  private let long = UILongPressGestureRecognizer()
  private let drag = DragRecognizer()
  private var touches = 0
  private var doubleTaps = 0
  private var touching = false
  private var resumeAt: TimeInterval = 0
  private var pinchLast = CGPoint.zero

  private func setUpGestures() {
    isMultipleTouchEnabled = true
    for (g, a) in [(pan, #selector(panned)), (pinch, #selector(pinched)), (single, #selector(tapped(_:))), (double, #selector(doubleTapped(_:))), (triple, #selector(tripleTapped(_:))), (long, #selector(pressed(_:)))] as [(UIGestureRecognizer, Selector)] {
      g.addTarget(self, action: a)
      g.delegate = self
      addGestureRecognizer(g)
    }
    double.numberOfTapsRequired = 2
    triple.numberOfTapsRequired = 3
    single.require(toFail: double)
    double.require(toFail: triple)
    drag.delegate = self
    drag.handler = { [weak self] in self?.dragged($0, $1) }
    drag.claims = { [weak self] in self?.claims($0) ?? false }
    addGestureRecognizer(drag)
  }

  func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith o: UIGestureRecognizer) -> Bool { (g === pan && o === pinch) || (g === pinch && o === pan) }
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive t: UITouch) -> Bool {
    // What has hold of the first finger keeps the others.
    if g === drag { return true }
    return !(drag.state == .began || drag.state == .changed) || dragKind == 4
  }
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy o: UIGestureRecognizer) -> Bool { g === drag && o !== drag && o.view === self && dragKind != 4 }

  /// 1 the held signature, 2 the minimap, 3 a selection handle, 4 the pen.
  private var dragKind = 0
  private func claims(_ p: CGPoint) -> Bool {
    dragKind = editHit(p) != 0 ? 1 : railHit(p) ? 2 : handleHit(p) != 0 ? 3 : tool == "ink" ? 4 : 0
    return dragKind != 0
  }

  private func dragged(_ d: DragRecognizer, _ phase: DragRecognizer.Phase) {
    touched(phase != .end && phase != .cancel)
    let p = d.point
    switch dragKind {
    case 1: editDrag(d, phase)
    case 2:
      switch phase {
      case .begin: railBegin(p)
      case .move: railMove(p)
      default: railEnd()
      }
    case 3: handleDrag(p, phase)
    case 4:
      switch phase {
      case .begin: inkBegin(p)
      case .move: inkMove(d.points)
      case .second: inkEnd(); d.giveUp()
      case .end: inkMove(d.points); inkSave(); inkEnd()
      case .cancel: inkEnd()
      case .secondEnd: break
      }
    default: break
    }
  }

  private func touched(_ on: Bool) {
    touching = on
    touches += 1
    if !on {
      resumeAt = now + 1.5
      if paged, autoPage != currentPage() { pageTimer = 0 }
    }
  }
  override func touchesBegan(_ t: Set<UITouch>, with e: UIEvent?) { stopMotion(); touched(true); super.touchesBegan(t, with: e) }
  override func touchesEnded(_ t: Set<UITouch>, with e: UIEvent?) {
    touched(false)
    super.touchesEnded(t, with: e)
    // Stopped between two pages by a touch that was no gesture.
    if paged, zoom <= 1.01, resting { settleOnPage() }
  }
  override func touchesCancelled(_ t: Set<UITouch>, with e: UIEvent?) { if pan.state == .possible, pinch.state == .possible { touched(false) }; super.touchesCancelled(t, with: e) }

  @objc private func panned() {
    switch pan.state {
    case .began, .changed:
      if pan.state == .began {
        lastSettled = paged ? slotAtCenter() : -1
        stopMotion()
        touched(true)
      }
      let t = pan.translation(in: self)
      pan.setTranslation(.zero, in: self)
      // A pinch moves the pages by its own center.
      if pinch.state == .began || pinch.state == .changed { return }
      scrollBy(CGPoint(x: -t.x, y: -t.y))
    case .ended: touched(false); release(pan.velocity(in: self))
    case .cancelled, .failed: touched(false); release(.zero)
    default: break
    }
  }
  func scrollBy(_ d: CGPoint) {
    scroll = CGPoint(x: scroll.x + d.x, y: scroll.y + d.y)
    clampScroll()
    redraw()
  }
  func release(_ v: CGPoint) {
    if pinch.state == .began || pinch.state == .changed { return }
    if paged, zoom <= 1.01 {
      let current = slotAtCenter()
      let x = horizontal ? (rtl ? -v.x : v.x) : v.y
      return settleOnPage(min(max(x < -250 ? pageBefore(current) + 1 : x > 250 ? pageBefore(current) - 1 : current, 0), max(pages.count - 1, 0)))
    }
    if hypot(v.x, v.y) > 60 { motion = .fling(v: CGPoint(x: -v.x, y: -v.y)); redraw() }
  }
  /// The page the swipe began on, so one that went past the middle does not turn two.
  private func pageBefore(_ current: Int) -> Int {
    lastSettled >= 0 && abs(lastSettled - current) <= 1 ? lastSettled : current
  }
  private var lastSettled = -1

  @objc private func pinched() {
    let p = pinch.location(in: self)
    switch pinch.state {
    case .began: stopMotion(); touched(true); pinchLast = p
    case .changed:
      if pinch.numberOfTouches >= 2 {
        scroll = CGPoint(x: scroll.x - (p.x - pinchLast.x), y: scroll.y - (p.y - pinchLast.y))
        pinchLast = p
        zoomAround(min(max(zoom * pinch.scale, 1), maxZoom), p)
      }
      pinch.scale = 1
    case .ended, .cancelled, .failed:
      touched(false)
      redraw()
      if paged, zoom <= 1.01 { settleOnPage() }
    default: break
    }
  }

  @objc private func tapped(_ g: UITapGestureRecognizer) { tap(g.location(in: self)) }
  private func tap(_ p: CGPoint) {
    // Choosing a place: whatever is there.
    if tool == "place" { return emitPagePress(p, long: false) }
    if selection != nil { return clearSelection() }
    if tool == "none", let c = ribbonAt(p) { return toggleBookmarkAt(c) }
    if formFilling, tool == "none", handleFormTap(p) { return }
    let hit = annotationAt(p)
    if let a = hit, a.kind == "ink", signatureEditing { return beginEdit(a) }
    if editing != nil { return endEdit() }
    if let a = hit {
      let r = hitRects.last { $0.id == a.id }?.rect ?? CGRect(origin: p, size: .zero)
      return onAnnotationPress(["annotation": noNulls(AnnotationStore.toMap(a)), "anchor": anchor(r)])
    }
    if tool == "none", pressTarget(p) { return }
    emitPagePress(p, long: false)
  }
  @objc private func doubleTapped(_ g: UITapGestureRecognizer) { doubleTap(g.location(in: self)) }
  private func doubleTap(_ p: CGPoint) {
    if tool == "ink" { return }
    doubleTaps += 1
    motion = .zoom(from: zoom, to: zoom > 1.2 ? 1 : 2.5, at: p, start: now)
    redraw()
  }
  @objc private func tripleTapped(_ g: UITapGestureRecognizer) { if tool != "ink" { toggleBookmarkAt(pageAt(g.location(in: self))) } }
  @objc private func pressed(_ g: UILongPressGestureRecognizer) {
    guard g.state == .began, tool != "ink" else { return }
    let p = g.location(in: self)
    let page = pageAt(p)
    guard page >= 0 else { return }
    let n = normalized(page, p)
    withTextPage(page) { [weak self] t in
      guard let self = self else { return }
      let i = t?.charAt(Float(n.x), Float(n.y)) ?? -1
      guard let t = t, i >= 0, let word = t.wordAt(i) else { return self.emitPagePress(p, long: true) }
      self.selection = Selection(page: page, text: t, anchor: word.lowerBound, focus: word.upperBound)
      UIImpactFeedbackGenerator(style: .medium).impactOccurred()
      self.emitSelection()
      self.redraw()
    }
  }
  private func emitPagePress(_ p: CGPoint, long: Bool) {
    let page = pageAt(p)
    guard page >= 0 else { return }
    let n = normalized(page, p)
    onPagePress(["page": page, "x": Double(n.x), "y": Double(n.y), "long": long, "tool": tool])
  }

  func ribbonAt(_ p: CGPoint) -> Int? {
    guard tool == "none" else { return nil }
    let visible = visiblePages()
    return cornerRects.first { visible.contains($0.key) && $0.value.insetBy(dx: -10, dy: -10).contains(p) }?.key
  }
  private func toggleBookmarkAt(_ page: Int) {
    guard let key = doc?.docKey, pages.indices.contains(page) else { return }
    io.async { [weak self, store] in
      var on = false
      do {
        if let b = store.bookmark(key, page) { try store.delete(b.id) } else {
          try store.put(Annotation(id: "", doc: key, page: page, kind: "bookmark", color: 0xFFE5_3935))
          on = true
        }
      } catch { return }
      DispatchQueue.main.async {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        self?.onBookmarkToggle(["page": page, "bookmarked": on])
      }
    }
  }

  /* --- for tests: the handlers of the gestures, without a finger. Pixels, as on Android. */

  func simulateDoubleTap(_ x: Double, _ y: Double) { doubleTap(CGPoint(x: x / scale, y: y / scale)) }
  func simulateRibbonTap() -> Bool {
    guard let r = cornerRects[currentPage()] else { return false }
    tap(CGPoint(x: r.midX, y: r.midY))
    return true
  }
  func simulateSwipe(_ x0: Double, _ y0: Double, _ x1: Double, _ y1: Double, _ ms: Int) {
    let d = CGPoint(x: (x1 - x0) * w, y: (y1 - y0) * h)
    let a = CGPoint(x: x0 * w, y: y0 * h)
    if hypot(d.x, d.y) < 4 { return tap(a) }
    stopMotion()
    if claims(a), dragKind == 4 {
      inkBegin(a)
      inkMove((1...8).map { CGPoint(x: a.x + d.x * CGFloat($0) / 8, y: a.y + d.y * CGFloat($0) / 8) })
      inkSave()
      return inkEnd()
    }
    lastSettled = paged ? slotAtCenter() : -1
    scrollBy(CGPoint(x: -d.x, y: -d.y))
    let s = CGFloat(max(ms, 1)) / 1000
    release(CGPoint(x: d.x / s, y: d.y / s))
    lastSettled = -1
  }
  func simulateRail(_ action: Int, _ along: Double, _ away: Double) {
    let t = minimapTrack(), a = CGFloat(along), o = CGFloat(away)
    let p = horizontal ? CGPoint(x: rtl ? t.maxX - a * t.width : t.minX + a * t.width, y: t.midY - o) : CGPoint(x: rtl ? t.midX + o : t.midX - o, y: t.minY + a * t.height)
    if action == 0 { if railHit(p) { railBegin(p) } } else if minimapDragging { if action == 2 { railMove(p) } else { railEnd() } }
  }
  func viewState(_ x: Double, _ y: Double) -> [String: Any] {
    let p = CGPoint(x: x / scale, y: y / scale)
    let page = pageAt(p)
    let n = page >= 0 ? normalized(page, p) : .zero
    let off = pages.isEmpty ? .zero : pageOffset(currentPage())
    let aligned = !paged || zoom > 1.01 || (horizontal ? abs(scroll.x - off.x) < 1 : abs(scroll.y - off.y) < 1)
    return ["zoom": Double(zoom), "scrollX": Double(scroll.x * scale), "scrollY": Double(scroll.y * scale), "width": Int(w * scale), "height": Int(h * scale), "mode": spread ? "facing" : (horizontal ? "horizontal" : "vertical"),
            "page": currentPage(), "pointPage": page, "pointX": Double(n.x), "pointY": Double(n.y), "pageAligned": aligned, "touches": touches, "doubleTaps": doubleTaps]
  }

  /* --- links, detected text, codes */

  private func loadTargets(_ page: Int) {
    guard targets[page] == nil, !targetsLoading.contains(page), let opened = renderer else { return }
    targetsLoading.insert(page)
    let scan = detectCodesOn
    withDocument({ d -> ([PageTargets.Target], CGImage?) in
      let t = TextPage(text: d.pdf.pageText(page), chars: d.pdf.pageChars(page))
      let found = PageTargets.links(d.pdf.pageLinks(page), t) + PageTargets.inText(t)
      return (found, scan ? try? d.render(page, width: 1600, height: min(max(1, Int(1600 * d.aspect(page))), 3200)) : nil)
    }) { [weak self] r, _ in
      guard let self = self, self.renderer === opened else { return }
      let finish = { (list: [PageTargets.Target]) in
        self.targets[page] = list
        self.targetsLoading.remove(page)
        self.targetWaiters.removeValue(forKey: page)?.forEach { $0(list) }
        self.redraw()
      }
      guard let image = r?.1 else { return finish(r?.0 ?? []) }
      self.codesIo.async {
        let codes = PageTargets.codes(image)
        DispatchQueue.main.async { if self.renderer === opened { finish((r?.0 ?? []) + codes) } }
      }
    }
  }
  private func safety(_ t: PageTargets.Target) -> LinkSafety.Verdict? {
    if t.kind == "uri" { return LinkSafety.analyze(t.value, t.source == "link" ? t.text : nil) }
    if t.source == "code", t.contentType == "url" { return LinkSafety.analyze(t.value) }
    return nil
  }
  func pageTargets(_ page: Int, _ done: @escaping ([[String: Any]]) -> Void) {
    guard pages.indices.contains(page), renderer != nil else { return done([]) }
    let describe = { [weak self] (list: [PageTargets.Target]) in
      guard let self = self else { return done([]) }
      done(list.map { self.noNulls(PageTargets.toMap($0, self.safety($0)).merging(["page": page]) { $1 }) })
    }
    if let t = targets[page] { return describe(t) }
    targetWaiters[page, default: []].append(describe)
    loadTargets(page)
  }
  private func pressTarget(_ p: CGPoint) -> Bool {
    let page = pageAt(p)
    guard page >= 0, let list = targets[page] else { return false }
    let n = normalized(page, p)
    func rank(_ t: PageTargets.Target) -> Int { t.source == "link" ? 0 : t.source == "code" ? 1 : 2 }
    guard let t = list.sorted(by: { rank($0) < rank($1) }).first(where: { $0.contains(n.x, n.y, 0.008) && ($0.source == "link" || ($0.source == "code" ? detectCodesOn : detectLinksOn)) }) else { return false }
    if t.kind == "page" {
      if let i = Int(t.value), pages.indices.contains(i) { scrollToPage(i, animated: true) }
      return true
    }
    var v = safety(t)
    if t.kind == "email" { v = LinkSafety.analyze("mailto:" + t.value) }
    if t.kind == "launch" || t.kind == "remote" { v = LinkSafety.Verdict(level: "danger", reasons: [LinkSafety.Reason("opensProgram", "This link opens a file or runs a program")], scheme: t.kind) }
    if t.source == "code", ["scheme", "email"].contains(t.contentType) { v = LinkSafety.analyze(t.value) }
    let r = place(t.rects.first ?? .zero, screenRect(page))
    onLinkPress(noNulls(PageTargets.toMap(t, v).merging(["page": page, "anchor": anchor(r)]) { $1 }))
    return true
  }

  /* --- auto scrolling, and learning the pace */

  private(set) var autoScroll = false
  private(set) var pageTimer: CGFloat = 0
  private var autoPage = -1
  private var toldLeft = -1
  private var wordCounts: [Int: Int] = [:]
  private var pageEnteredAt: TimeInterval = 0

  func setAutoScroll(_ v: Bool?) {
    guard (v == true) != autoScroll else { return }
    autoScroll = v == true
    pageTimer = 0
    emitAutoScroll()
    redraw()
  }
  func nudgePace(_ f: Double) {
    guard let d = doc else { return }
    store.pace.adjust(d.docKey, Float(f))
    emitAutoScroll()
    io.async { [store] in store.pace.save(d.docKey) }
  }
  func readingPace() -> [String: Any] { doc.map { store.pace.toMap($0.docKey) } ?? [:] }

  private static func countWords(_ t: TextPage?) -> Int? {
    guard let t = t, !t.isScan, !t.isGarbled else { return nil }
    return t.text.split(whereSeparator: \.isWhitespace).filter { $0.contains { $0.isLetter || $0.isNumber } }.count
  }
  private func words(_ page: Int) -> Int? {
    if let n = wordCounts[page] { return n >= 0 ? n : nil }
    guard pages.indices.contains(page) else { return nil }
    wordCounts[page] = -2
    withTextPage(page) { [weak self] t in
      guard let self = self else { return }
      self.wordCounts[page] = Self.countWords(t) ?? -1
      if self.autoScroll, page == self.currentPage() { self.emitAutoScroll() }
    }
    return (wordCounts[page] ?? -1) >= 0 ? wordCounts[page] : nil
  }
  func secondsFor(_ page: Int) -> CGFloat { max(0.1, CGFloat(doc.map { store.pace.secondsFor($0.docKey, words(page)) } ?? ReadingPace.defaultScanSeconds)) }
  private var autoPaused: Bool { touching || now < resumeAt || window == nil || !resting || minimapDragging || selection != nil || tool == "ink" || UIApplication.shared.applicationState != .active }

  private func autoStep(_ dt: CGFloat) {
    let page = currentPage()
    if page != autoPage { autoPage = page; pageTimer = 0; emitAutoScroll() }
    let seconds = secondsFor(page)
    if !paged {
      if scroll.y >= contentH * zoom - h - 0.5 { return finishAutoScroll() }
      scroll.y += (pages[page].height + gap) * zoom / seconds * dt
      clampScroll()
    } else {
      pageTimer += dt
      if zoom > 1.01 {
        let slot = h * zoom, most = (horizontal ? 0 : CGFloat(page) * slot) + slot - h
        if scroll.y < most { scroll.y = min(most, scroll.y + (slot - h) / (seconds * 0.9) * dt) }
      }
      let left = Int((seconds - pageTimer).rounded(.up))
      if left != toldLeft { toldLeft = left; emitAutoScroll() }
      if pageTimer >= seconds {
        if page >= pages.count - 1 { return finishAutoScroll() }
        pageTimer = 0
        let p = pageOffset(page + 1)
        animateScroll(zoom > 1.01 ? (horizontal ? CGPoint(x: scroll.x + (rtl ? -1 : 1) * w * zoom, y: 0) : CGPoint(x: scroll.x, y: p.y)) : p)
      }
    }
    dirty = true
  }
  private func finishAutoScroll() {
    autoScroll = false
    emitAutoScroll(finished: true)
    dirty = true
  }
  private func emitAutoScroll(finished: Bool = false) {
    guard let d = doc else { return }
    let page = currentPage()
    var m: [String: Any] = ["active": autoScroll, "finished": finished, "page": page, "secondsPerPage": Double(secondsFor(page))]
    if let n = words(page), n >= ReadingPace.minWords { m["wordsOnPage"] = n }
    if paged { m["secondsLeft"] = Double(max(0, secondsFor(page) - pageTimer)) }
    onAutoScroll(m.merging(store.pace.toMap(d.docKey)) { a, _ in a })
  }
  private func pageTurned(_ from: Int, _ to: Int) {
    let seconds = now - pageEnteredAt
    pageEnteredAt = now
    guard let d = doc, !autoScroll, from >= 0, to == from + 1 else { return }
    withTextPage(from) { [io, store] t in io.async { store.pace.learn(d.docKey, Self.countWords(t), Float(seconds)) } }
  }

  /* --- reading progress */

  private var progressDirty = false
  private var lastSavedPage = -1
  private var saveItem: DispatchWorkItem?
  private func markRead(_ visible: [Int]) {
    var changed = false
    for i in visible where !read.get(i) { read.set(i); changed = true }
    guard changed || currentPage() != lastSavedPage else { return }
    progressDirty = true
    saveItem?.cancel()
    let i = DispatchWorkItem { [weak self] in self?.saveProgressNow() }
    saveItem = i
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: i)
  }
  func saveProgressNow() {
    saveItem?.cancel()
    guard let d = doc, progressDirty, !pages.isEmpty else { return }
    progressDirty = false
    let p = AnnotationStore.Progress(doc: d.docKey, page: currentPage(), pageCount: d.pageCount, read: read, updatedAt: nowMs())
    lastSavedPage = p.page
    io.async { [store] in try? store.saveProgress(p) }
  }

  private func loadChapters() {
    outline { [weak self] list, _ in
      self?.chapters = (list ?? []).compactMap { m in (m["page"] as? Int).map { ($0, m["title"] as? String ?? "", m["level"] as? Int ?? 0) } }
      self?.redraw()
    }
  }
}

/// A finger that has hold of something, from its first touch: the pen, a
/// handle, the minimap, a signature.
final class DragRecognizer: UIGestureRecognizer {
  enum Phase { case begin, move, second, secondEnd, end, cancel }
  var handler: (DragRecognizer, Phase) -> Void = { _, _ in }
  var claims: (CGPoint) -> Bool = { _ in false }
  private var first: UITouch?
  private(set) var other: UITouch?
  private(set) var points: [CGPoint] = []
  var point: CGPoint { first?.location(in: view) ?? .zero }
  var otherPoint: CGPoint? { other?.location(in: view) }
  func giveUp() { if state == .began || state == .changed { state = .cancelled } }

  override func touchesBegan(_ ts: Set<UITouch>, with e: UIEvent) {
    for t in ts {
      if first == nil {
        guard state == .possible, claims(t.location(in: view)) else { state = .failed; return }
        first = t
        points = [t.preciseLocation(in: view)]
        state = .began
        handler(self, .begin)
      } else if other == nil {
        other = t
        handler(self, .second)
      }
    }
  }
  override func touchesMoved(_ ts: Set<UITouch>, with e: UIEvent) {
    guard state == .began || state == .changed, let f = first else { return }
    points = ts.contains(f) ? (e.coalescedTouches(for: f) ?? [f]).map { $0.preciseLocation(in: view) } : []
    state = .changed
    handler(self, .move)
  }
  override func touchesEnded(_ ts: Set<UITouch>, with e: UIEvent) {
    guard state == .began || state == .changed, let f = first else { return }
    if let o = other, ts.contains(o), !ts.contains(f) { other = nil; return handler(self, .secondEnd) }
    if ts.contains(f) {
      if let o = other, !ts.contains(o) { first = o; other = nil; return handler(self, .secondEnd) }
      points = [f.preciseLocation(in: view)]
      handler(self, .end)
      state = .ended
    }
  }
  override func touchesCancelled(_ ts: Set<UITouch>, with e: UIEvent) {
    guard state == .began || state == .changed else { return }
    handler(self, .cancel)
    state = .cancelled
  }
  override func reset() { first = nil; other = nil; points = [] }
}
