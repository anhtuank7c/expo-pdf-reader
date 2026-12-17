import UIKit

/// One background thread that owns the document: opens it, renders pages and
/// tiles in priority order, closes it. What is no longer wanted when its turn
/// comes is dropped, so a fling never queues up stale pages.
final class PageRenderer {
  struct Key: Hashable {
    let page: Int
    let pageWidth: Int
    var tileX = -1
    var tileY = -1
    var tileSize = 0
    var theme = PageTheme.day
    var isTile: Bool { tileX >= 0 }
  }
  struct Failure { let attempts: Int; let retryAt: TimeInterval; let message: String }
  private struct Task { let priority: Int; let seq: Int; let key: Key?; let run: () -> Void }
  private struct State {
    var tasks: [Task] = []
    var seq = 0
    var queued = Set<Key>()
    var wanted = Set<Key>()
    var essential = Set<Key>()
    var failures: [Int: Failure] = [:]
    var thumbLoading = Set<Int>()
    var closed = false
    var cache: LRU<Key, CGImage>
    var thumbs = LRU<Int, CGImage>(limit: 16 << 20)
    var document: ReaderDocument?
  }

  private let cond = NSCondition()
  private var s: State
  private let minBytes: Int
  private let maxBytes: Int
  private let io = DispatchQueue(label: "pdf-thumbs", qos: .utility)
  private let onRendered: () -> Void
  private let onPageError: (Int, String) -> Void
  /// A page turned out to have another size than its estimate (ranged sources): lay out again.
  private let onSizesChanged: () -> Void

  init(onRendered: @escaping () -> Void, onPageError: @escaping (Int, String) -> Void = { _, _ in }, onSizesChanged: @escaping () -> Void = {}) {
    self.onRendered = onRendered
    self.onPageError = onPageError
    self.onSizesChanged = onSizesChanged
    let memory = ProcessInfo.processInfo.physicalMemory
    minBytes = Int(min(max(memory / 48, 48 << 20), 128 << 20))
    maxBytes = Int(min(max(memory / 16, 128 << 20), 384 << 20))
    s = State(cache: LRU(limit: minBytes))
    let t = Thread { [self] in loop() }
    t.name = "pdf-render"
    // Text extraction and forms recurse on crafted files.
    t.stackSize = 4 << 20
    t.qualityOfService = .userInitiated
    t.start()
  }

  private func locked<T>(_ f: (inout State) -> T) -> T {
    cond.lock(); defer { cond.unlock() }
    return f(&s)
  }
  var document: ReaderDocument? { locked { $0.document } }
  /// Forget a page's rasterized tiles and thumbnail: its content has changed.
  func invalidate(_ page: Int) {
    locked {
      $0.cache.removeWhere { $0.page == page }
      $0.thumbs.remove(page)
      $0.failures[page] = nil
    }
  }
  func image(_ k: Key) -> CGImage? { locked { $0.cache.get(k) } }
  func thumb(_ p: Int) -> CGImage? { locked { $0.thumbs.get(p) } }
  func failure(_ p: Int) -> Failure? { locked { $0.failures[p] } }
  private var closed: Bool { locked { $0.closed } }
  private func redraw() { DispatchQueue.main.async { [weak self] in self?.onRendered() } }

  private func add(_ priority: Int, _ key: Key? = nil, _ run: @escaping () -> Void) {
    cond.lock()
    s.seq += 1
    s.tasks.append(Task(priority: priority, seq: s.seq, key: key, run: run))
    cond.signal()
    cond.unlock()
  }

  private func loop() {
    while true {
      cond.lock()
      while s.tasks.isEmpty {
        if s.closed { cond.unlock(); return }
        cond.wait()
      }
      var best = 0
      for i in s.tasks.indices where (s.tasks[i].priority, s.tasks[i].seq) < (s.tasks[best].priority, s.tasks[best].seq) { best = i }
      let t = s.tasks.remove(at: best)
      var skip = false
      if let k = t.key {
        s.queued.remove(k)
        skip = !s.wanted.contains(k) || s.document == nil || s.cache.get(k) != nil
          // A prefetch only renders into free room, or it and the screen replace each other forever.
          || (!s.essential.contains(k) && s.cache.total + bytes(k, s.document) > s.cache.limit)
          || (s.failures[k.page].map { $0.retryAt > Date().timeIntervalSince1970 } ?? false)
      }
      cond.unlock()
      if !skip { autoreleasepool { t.run() } }
    }
  }

  private func bytes(_ k: Key, _ d: ReaderDocument?) -> Int {
    k.isTile ? k.tileSize * k.tileSize * 4 : Int(CGFloat(k.pageWidth) * CGFloat(k.pageWidth) * (d?.aspect(k.page) ?? 1.5)) * 4
  }

  /// Runs before any render.
  func control(_ body: @escaping () -> Void) { add(-1, nil, body) }

  func open(_ load: @escaping () throws -> ReaderDocument, _ done: @escaping (ReaderDocument?, Error?) -> Void) {
    control { [self] in
      do {
        let d = try load()
        locked { $0.document = d }
        DispatchQueue.main.async { done(d, nil) }
      } catch { DispatchQueue.main.async { done(nil, error) } }
    }
  }

  /// `work` on the render thread, then `done` on the main thread.
  func withDocument<T>(_ work: @escaping (ReaderDocument) throws -> T, _ done: @escaping (T?, Error?) -> Void) {
    control { [self] in
      do {
        guard let d = document else { throw PdfError("The document is not open") }
        let v = try work(d)
        DispatchQueue.main.async { done(v, nil) }
      } catch { DispatchQueue.main.async { done(nil, error) } }
    }
  }

  /// A page for another view, after what the reader has on screen. Neither image nor error: no longer wanted.
  func renderImage(_ page: Int, _ w: Int, _ h: Int, still: @escaping () -> Bool, done: @escaping (CGImage?, String?) -> Void) {
    if closed { return done(nil, nil) }
    add(500_000) { [self] in
      var out: CGImage?
      var message: String?
      if let d = document, still() {
        do { out = try d.render(page, width: w, height: h) } catch { message = describe(error) }
      }
      DispatchQueue.main.async { done(out, message) }
    }
  }

  func want(_ keys: [Key], onScreen: Int) {
    cond.lock()
    defer { cond.unlock() }
    if s.closed { return }
    s.wanted = Set(keys)
    s.essential = Set(keys.prefix(onScreen))
    let need = keys.reduce(0) { $0 + bytes($1, s.document) }
    s.cache.limit = max(s.cache.limit, min(max(need + need / 4, minBytes), maxBytes))
    for (i, k) in keys.enumerated() where s.cache.get(k) == nil && !s.queued.contains(k) {
      s.queued.insert(k)
      s.seq += 1
      s.tasks.append(Task(priority: i, seq: s.seq, key: k) { [self] in render(k) })
    }
    cond.signal()
  }

  private func render(_ k: Key) {
    guard let d = document else { return }
    // Its real size first: the page is about to be read anyway.
    if !d.sizeKnown(k.page), d.resolveSizes(k.page, k.page) { DispatchQueue.main.async { [weak self] in self?.onSizesChanged() } }
    let h = max(1, Int(CGFloat(k.pageWidth) * d.aspect(k.page)))
    do {
      var image: CGImage
      if k.isTile {
        let w = min(k.tileSize, k.pageWidth - k.tileX), th = min(k.tileSize, h - k.tileY)
        guard w > 0, th > 0 else { return }
        image = try d.render(k.page, width: w, height: th, x: k.tileX, y: k.tileY, full: (k.pageWidth, h))
      } else {
        image = try d.render(k.page, width: k.pageWidth, height: h)
        if !d.thumbs.has(k.page) {
          let printed = image
          io.async { if let t = Images.scaled(printed, ThumbnailStore.width, Int(CGFloat(ThumbnailStore.width) * d.aspect(k.page))) { d.thumbs.save(k.page, t) } }
        }
      }
      // After the thumbnail, which is kept as printed.
      image = k.theme.apply(image) ?? image
      let done = image
      locked {
        $0.failures[k.page] = nil
        if !$0.closed { $0.cache.put(k, done, cost: done.width * done.height * 4) }
      }
      redraw()
    } catch { fail(d, k.page, error) }
  }

  func describe(_ error: Error) -> String {
    if let e = error as? SecureClient.HttpError {
      switch e.status {
      case 429: return "Download limit reached, try again later"
      case 401: return "Not signed in to the book server"
      case 403: return e.message.contains("license_expired") ? "Your offline period ended: connect to renew" : "Your access to this book has ended"
      default: return "Book server error (HTTP \(e.status))"
      }
    }
    return error is URLError ? "No connection to the book server" : error.localizedDescription
  }

  private func fail(_ d: ReaderDocument, _ page: Int, _ error: Error) {
    let ended = (error as? SecureClient.HttpError)?.status == 403
    let message = describe(error)
    let attempts = (failure(page)?.attempts ?? 0) + 1
    let delay = ended ? 300 : min(pow(2, Double(min(attempts - 1, 4))), 15)
    locked { $0.failures[page] = Failure(attempts: attempts, retryAt: Date().timeIntervalSince1970 + delay, message: message) }
    if attempts == 1 { DispatchQueue.main.async { [weak self] in self?.onPageError(page, message) } }
    if d.source?.lastError.get == nil, attempts >= 2, let again = d.reopened() { locked { $0.document = again } }
    DispatchQueue.main.asyncAfter(deadline: .now() + delay + 0.05) { [weak self] in self?.onRendered() }
  }

  /// The stored thumbnail while its page renders; with `render`, a page never seen is rendered small.
  func wantThumb(_ page: Int, render: Bool = false) {
    let d: ReaderDocument? = locked {
      guard !$0.closed, let d = $0.document, $0.thumbs.get(page) == nil, $0.thumbLoading.insert(page).inserted else { return nil }
      return d
    }
    guard let d = d else { return }
    io.async { [self] in
      if let t = d.thumbs.load(page) {
        locked { $0.thumbs.put(page, t, cost: t.width * t.height * 4); $0.thumbLoading.remove(page) }
        redraw()
      } else if render, !closed {
        add(1_000_000) { [self] in
          if let d = document, let t = try? d.render(page, width: ThumbnailStore.width, height: max(1, Int(CGFloat(ThumbnailStore.width) * d.aspect(page)))) {
            locked { $0.thumbs.put(page, t, cost: t.width * t.height * 4) }
            io.async { d.thumbs.save(page, t) }
            redraw()
          }
          locked { _ = $0.thumbLoading.remove(page) }
        }
      } else { locked { _ = $0.thumbLoading.remove(page) } }
    }
  }

  func close() {
    cond.lock()
    s.closed = true
    s.wanted = []
    // Callbacks other code waits for still run; renders do not.
    s.tasks.removeAll { $0.priority >= 0 && $0.key != nil }
    s.queued = []
    s.seq += 1
    s.tasks.append(Task(priority: 2_000_000, seq: s.seq, key: nil) { [self] in
      document?.close()
      locked { $0.document = nil; $0.cache.clear(); $0.thumbs.clear() }
    })
    cond.signal()
    cond.unlock()
  }
}
