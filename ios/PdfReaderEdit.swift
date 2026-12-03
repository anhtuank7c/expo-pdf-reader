import UIKit

/// Text, selection, search, handwriting and held signatures.
extension PdfReaderView {
  /* --- text */

  static func textPage(_ d: ReaderDocument, _ p: Int) -> TextPage { TextPage(text: d.pdf.pageText(p), chars: d.pdf.pageChars(p)) }

  func withTextPage(_ page: Int, _ then: @escaping (TextPage?) -> Void) {
    if let t = textPages.get(page) { return then(t) }
    guard let r = renderer else { return then(nil) }
    r.withDocument({ Self.textPage($0, page) }) { [weak self, weak r] t, _ in
      // Another document meanwhile: this is not its page.
      guard let self = self, self.renderer === r else { return then(nil) }
      if let t = t { self.textPages.put(page, t) }
      then(t)
    }
  }

  func pageForAI(_ page: Int, _ done: @escaping ([String: Any]?, Error?) -> Void) {
    guard pages.indices.contains(page) else { return done(nil, PdfError("No page \(page + 1)")) }
    withDocument({ d in
      // A book of the server: its pages leave the phone only if its license allows it.
      if !(d.licenseId ?? "").isEmpty, d.rights["allowAI"] as? Bool != true { throw PdfError("The publisher does not allow the AI assistant on this book") }
      let t = Self.textPage(d, page)
      let text = t.isScan || t.isGarbled ? "" : t.blocks().compactMap { $0["text"] as? String }.joined(separator: "\n\n")
      if !text.isEmpty, !t.isSparse { return ["page": page, "text": text] }
      let image = try d.render(page, width: 1100, height: min(max(1, Int((1100 * d.aspect(page)).rounded())), 2200))
      guard let jpeg = Images.encode(image, .jpeg, quality: 0.78) else { throw PdfError("Could not render page \(page + 1)") }
      var m: [String: Any] = ["page": page, "image": jpeg.base64EncodedString()]
      if !text.isEmpty { m["text"] = text }
      return m
    }, done)
  }

  func pageBlocks(_ page: Int, _ done: @escaping ([String: Any]?, Error?) -> Void) {
    guard pages.indices.contains(page) else { return done(nil, PdfError("No page \(page + 1)")) }
    withTextPage(page) { [weak self] t in
      guard let self = self, let t = t else { return done(nil, PdfError("No text for page \(page + 1)")) }
      let answer = { (scan: Bool) in
        done(["page": page, "scan": scan, "unreadable": !scan && t.isGarbled, "reader": self.number, "aspect": Double(self.doc?.aspect(page) ?? 1.414),
              "blocks": scan || t.isGarbled ? [] : t.blocks()] as [String: Any], nil)
      }
      if t.isSparse, !t.isScan, !t.isGarbled { self.withDocument({ $0.pdf.imageShare(page) }) { s, _ in answer((s ?? 0) > 0.5) } } else { answer(t.isScan) }
    }
  }

  func outline(_ done: @escaping ([[String: Any]]?, Error?) -> Void) {
    withDocument({ d in
      d.pdf.outline().components(separatedBy: "\n").compactMap { line -> [String: Any]? in
        let p = line.split(separator: "\t", maxSplits: 2, omittingEmptySubsequences: false)
        guard p.count == 3 else { return nil }
        var m: [String: Any] = ["level": Int(p[0]) ?? 0, "title": p[2].trimmingCharacters(in: .whitespacesAndNewlines)]
        if let n = Int(p[1]), n >= 0, n < d.pageCount { m["page"] = n }
        return m
      }
    }, done)
  }

  /* --- search */

  private static func list(_ r: CGRect) -> [Double] { [Double(r.minX), Double(r.minY), Double(r.maxX), Double(r.maxY)] }

  func searchPages(_ from: Int, _ to: Int, _ query: String, _ done: @escaping ([[String: Any]]?, Error?) -> Void) {
    withDocument({ d in
      var out: [[String: Any]] = []
      for page in stride(from: max(0, from), through: min(to, d.pageCount - 1), by: 1) {
        try autoreleasepool {
          d.source?.lastError.set(nil)
          let t = Self.textPage(d, page)
          if let e = d.source?.lastError.get { throw e }
          for hit in TextSearch.find(t, query) where out.count < 2000 {
            out.append(["page": page, "start": hit.lowerBound, "end": hit.upperBound, "rects": t.rects(hit.lowerBound, hit.upperBound).map(Self.list), "snippet": TextSearch.snippet(t, hit)])
          }
        }
        if out.count >= 2000 { break }
      }
      return out
    }, done)
  }

  func setSearchHits(_ hits: [[String: Any]]?, _ current: Int?) {
    searchHits = [:]
    searchCurrent = nil
    for (i, m) in (hits ?? []).enumerated() {
      guard let page = AnnotationStore.number(m["page"]).map({ Int($0) }), let list = m["rects"] as? [[Any]] else { continue }
      let rects = list.compactMap { q -> CGRect? in
        let v = q.compactMap { AnnotationStore.number($0) }
        return v.count == 4 ? CGRect(x: v[0], y: v[1], width: v[2] - v[0], height: v[3] - v[1]) : nil
      }
      searchHits[page, default: []] += rects
      if i == current { searchCurrent = (page, rects) }
    }
    if let c = searchCurrent, let r = c.rects.first, pages.indices.contains(c.page) {
      if paged { scrollToPage(c.page, animated: true) } else {
        let p = pages[c.page]
        animateScroll(CGPoint(x: zoom > 1.01 ? (p.minX + r.midX * p.width) * zoom - w / 2 : scroll.x, y: (p.minY + r.minY * p.height) * zoom - insetTop - (h - insetTop - insetBottom) / 3))
      }
    }
    redraw()
  }

  /* --- selection */

  func clearSelection() {
    guard selection != nil else { return }
    selection = nil
    draggingHandle = 0
    onSelectionChange(["page": -1])
    redraw()
  }
  func selectionRects(_ s: Selection) -> [CGRect] {
    guard pages.indices.contains(s.page) else { return [] }
    let r = screenRect(s.page)
    return s.rects.map { place($0, r) }
  }
  func emitSelection() {
    guard let s = selection else { return }
    let rs = selectionRects(s)
    onSelectionChange(["page": s.page, "text": s.text.textOf(s.start, s.end), "rects": s.rects.map(Self.list), "anchor": anchor(rs.dropFirst().reduce(rs.first ?? .zero) { $0.union($1) }),
                       "canCopy": doc?.rights["canCopy"] as? Bool != false])
  }
  func handleHit(_ p: CGPoint) -> Int {
    guard let s = selection else { return 0 }
    let rs = selectionRects(s)
    guard let a = rs.first, let b = rs.last else { return 0 }
    if hypot(p.x - b.maxX, p.y - b.maxY - 8) < 28 { return 2 }
    return hypot(p.x - a.minX, p.y - a.maxY - 8) < 28 ? 1 : 0
  }
  func handleDrag(_ p: CGPoint, _ phase: DragRecognizer.Phase) {
    if phase == .begin { draggingHandle = handleHit(p); return }
    guard var s = selection, draggingHandle != 0 else { return }
    if phase == .move {
      // The finger sits under the handle: aim a little above it.
      let n = normalized(s.page, CGPoint(x: p.x, y: p.y - 16))
      let i = s.text.charAt(Float(n.x), Float(n.y), 0.05)
      guard i >= 0 else { return }
      if (draggingHandle == 1) == (s.anchor <= s.focus) { s.anchor = i } else { s.focus = i }
      selection = s
      redraw()
    } else if phase == .end || phase == .cancel {
      draggingHandle = 0
      emitSelection()
    }
  }
  func highlightSelection(_ color: String?, _ note: String?) throws -> [String: Any]? {
    guard let s = selection, let d = doc else { return nil }
    let a = try store.put(Annotation(id: "", doc: d.docKey, page: s.page, kind: "highlight", color: AnnotationStore.parseColor(color), rects: s.rects, text: s.text.textOf(s.start, s.end), note: note ?? ""))
    clearSelection()
    return AnnotationStore.toMap(a)
  }
  func selectAt(_ page: Int, _ x: Double, _ y: Double, _ extend: Int, _ done: @escaping (Bool) -> Void) {
    guard pages.indices.contains(page) else { return done(false) }
    withTextPage(page) { [weak self] t in
      guard let self = self, let t = t else { return done(false) }
      let i = t.charAt(Float(x), Float(y))
      guard i >= 0, let word = t.wordAt(i) else { return done(false) }
      self.selection = Selection(page: page, text: t, anchor: word.lowerBound, focus: min(max(word.upperBound + min(max(extend, 0), t.count), 0), t.count - 1))
      self.emitSelection()
      self.redraw()
      done(true)
    }
  }
  func annotationAt(_ p: CGPoint) -> Annotation? {
    guard let id = hitRects.last(where: { $0.rect.insetBy(dx: -6, dy: -6).contains(p) })?.id else { return nil }
    return annotations.values.joined().first { $0.id == id && ($0.kind != "ink" || tool != "ink") }
  }

  /* --- handwriting */

  func inkBegin(_ p: CGPoint) {
    inkPage = pageAt(p)
    inkBuffer = []
    guard inkPage >= 0 else { return }
    inkRect = screenRect(inkPage)
    inkLayer.begin(p, color: uiColor(inkColor), width: max(0.5, CGFloat(inkWidth) * inkRect.width))
    inkAdd(p)
  }
  private func inkAdd(_ p: CGPoint) {
    let x = Float(clamp((p.x - inkRect.minX) / inkRect.width, 0, 1)), y = Float(clamp((p.y - inkRect.minY) / inkRect.height, 0, 1))
    let n = inkBuffer.count
    if n >= 2, abs(CGFloat(x - inkBuffer[n - 2]) * inkRect.width) < 0.4, abs(CGFloat(y - inkBuffer[n - 1]) * inkRect.height) < 0.4 { return }
    inkBuffer += [x, y]
    if n > 0 { inkLayer.add(CGPoint(x: inkRect.minX + CGFloat(x) * inkRect.width, y: inkRect.minY + CGFloat(y) * inkRect.height)) }
  }
  func inkMove(_ ps: [CGPoint]) {
    guard inkPage >= 0 else { return }
    ps.forEach(inkAdd)
    inkLayer.show()
  }
  func inkEnd() { inkPage = -1; inkBuffer = []; inkLayer.clear() }
  func inkSave() {
    guard let d = doc, inkPage >= 0, !inkBuffer.isEmpty else { return }
    let page = inkPage, stroke = inkBuffer
    var here = annotations[page] ?? []
    var shown: Annotation
    // A long text by hand is kept in parts: each stroke writes its whole annotation again.
    if let id = inkSession[page], let a = here.first(where: { $0.id == id }), a.strokes.count < 120 {
      shown = a
      shown.strokes.append(stroke)
    } else {
      shown = Annotation(id: UUID().uuidString.lowercased(), doc: d.docKey, page: page, kind: "ink", color: inkColor, text: signatureEditing ? Self.signature : "", strokes: [stroke], inkWidth: inkWidth)
    }
    inkSession[page] = shown.id
    here.removeAll { $0.id == shown.id }
    annotations[page] = here + [shown]
    redraw()
    var fresh = shown
    fresh.strokes = [stroke]
    keep { [store] in
      var a = store.get(shown.id).flatMap { $0.deleted ? nil : $0 }
      a?.strokes.append(stroke)
      try store.put(a ?? fresh)
    }
  }
  /// Shown already; the database follows.
  func keep(_ write: @escaping () throws -> Void) {
    pendingInk += 1
    ownChangeAt = now
    io.async { [weak self] in
      do { try write() } catch { NSLog("ExpoPdfReader: could not save a change: \(error.localizedDescription)") }
      DispatchQueue.main.async {
        guard let self = self else { return }
        self.pendingInk -= 1
        self.ownChangeAt = self.now
        if self.pendingInk == 0 { self.reloadSoon() }
      }
    }
  }

  /* --- signatures: placed, moved, resized */

  func editRect() -> CGRect { pages.indices.contains(editPage) ? place(editBox, screenRect(editPage)) : .zero }
  func editFrame() -> CGRect {
    let r = editRect().insetBy(dx: -8, dy: -8)
    return r.height < 40 ? r.insetBy(dx: 0, dy: (r.height - 40) / 2) : r
  }
  private func inkBox(_ a: Annotation) -> CGRect {
    var b = CGRect.null
    for s in a.strokes { for k in stride(from: 0, to: s.count - 1, by: 2) { b = b.union(CGRect(x: CGFloat(s[k]), y: CGFloat(s[k + 1]), width: 0, height: 0)) } }
    let p = pages[a.page], v = CGFloat(max(a.inkWidth, 0.0005)) / 2
    return b.isNull ? .zero : b.insetBy(dx: -v, dy: -v * p.width / p.height)
  }
  func beginEdit(_ a: Annotation) {
    guard pages.indices.contains(a.page), a.strokes.contains(where: { $0.count >= 2 }) else { return }
    let p = pages[a.page], b = inkBox(a)
    guard b.width > 0, b.height > 0 else { return }
    editing = a
    editPage = a.page
    editBox = b
    editAspect = b.height * p.height / (b.width * p.width)
    editPen = CGFloat(a.inkWidth) / b.width * 1000
    editPaths = a.strokes.filter { $0.count >= 2 }.map { s in
      InkPath.make(s.enumerated().map { Float($0.offset % 2 == 0 ? (CGFloat($0.element) - b.minX) / b.width : (CGFloat($0.element) - b.minY) / b.height) }, 1000, 1000 * editAspect)
    }
    onSignatureEdit(["id": a.id, "page": a.page])
    editLayer.setNeedsDisplay()
    redraw()
  }
  func endEdit() {
    guard editing != nil else { return }
    editing = nil
    editMode = 0
    editPaths = []
    onSignatureEdit(["id": "", "page": -1])
    editLayer.setNeedsDisplay()
    redraw()
  }
  /// The annotations were read again: the held one may be elsewhere, or gone.
  func followEdit() {
    guard let e = editing, editMode == 0 else { return }
    guard let a = annotations.values.joined().first(where: { $0.id == e.id }) else { return endEdit() }
    if a.updatedAt != e.updatedAt { beginEdit(a) }
  }
  func placeSignature(_ m: [String: Any]) -> String? {
    let strokes = AnnotationStore.strokes(m["strokes"]).filter { $0.count >= 2 }
    guard let d = doc, !pages.isEmpty, !strokes.isEmpty else { return nil }
    endEdit()
    let page = currentPage(), p = screenRect(page)
    let aspect = clamp(CGFloat(AnnotationStore.number(m["aspect"]) ?? 0.4), 0.02, 20)
    var sw = max(0.34 * p.width, min(96, 0.8 * p.width))
    if sw * aspect > 0.2 * p.height { sw = 0.2 * p.height / aspect }
    let sh = sw * aspect
    let seen = p.intersection(CGRect(x: 0, y: insetTop, width: w, height: max(1, h - insetTop - insetBottom)))
    let mid = seen.isNull ? CGPoint(x: p.midX, y: p.midY) : CGPoint(x: seen.midX, y: seen.midY)
    let l = clamp(mid.x - sw / 2, p.minX, p.maxX - sw), t = clamp(mid.y - sh / 2, p.minY, p.maxY - sh)
    let a = Annotation(id: UUID().uuidString.lowercased(), doc: d.docKey, page: page, kind: "ink", color: AnnotationStore.parseColor(m["color"] as? String, 0xFF0D_47A1), text: Self.signature,
                       strokes: strokes.map { s in s.enumerated().map { Float($0.offset % 2 == 0 ? (l + CGFloat($0.element) * sw - p.minX) / p.width : (t + CGFloat($0.element) * sh - p.minY) / p.height) } },
                       inkWidth: Float(CGFloat(AnnotationStore.number(m["pen"]) ?? 0.01) * sw / p.width))
    annotations[page, default: []].append(a)
    keep { [store] in try store.put(a) }
    beginEdit(a)
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    return a.id
  }
  func showAnnotation(_ id: String) -> Bool {
    guard let a = annotations.values.joined().first(where: { $0.id == id }), pages.indices.contains(a.page) else { return false }
    endEdit()
    let b = a.kind == "ink" ? inkBox(a) : a.bounds()
    if paged { scrollToPage(a.page, animated: false) } else {
      let p = pages[a.page]
      stopMotion()
      if zoom > 1.01 { scroll.x = (p.minX + b.midX * p.width) * zoom - w / 2 }
      scroll.y = (p.minY + b.midY * p.height) * zoom - insetTop - (h - insetTop - insetBottom) / 2
      clampScroll()
    }
    if a.kind == "ink", signatureEditing { beginEdit(a) }
    redraw()
    return true
  }
  private func deleteHeld() {
    guard let a = editing else { return }
    endEdit()
    annotations[a.page]?.removeAll { $0.id == a.id }
    redraw()
    onSignatureEdit(["id": "", "page": a.page, "deleted": a.id])
    keep { [store] in try store.delete(a.id) }
  }
  /// 1 moving, 2 resizing by its corner, 3 pinching, 4 on the delete button.
  func editHit(_ p: CGPoint) -> Int {
    guard editing != nil else { return 0 }
    let f = editFrame()
    if hypot(p.x - f.maxX, p.y - f.minY) < 26 { return 4 }
    if hypot(p.x - f.maxX, p.y - f.maxY) < 26 { return 2 }
    return f.contains(p) ? 1 : 0
  }
  func editDrag(_ d: DragRecognizer, _ phase: DragRecognizer.Phase) {
    let p = d.point
    switch phase {
    case .begin:
      editMode = editHit(p)
      stopMotion()
      editStart = editRect()
      editDown = p
      editMoved = false
    case .second:
      guard editMode == 1 || editMode == 2, let o = d.otherPoint else { return }
      editMode = 3
      editStart = editRect()
      editSpan = max(1, hypot(p.x - o.x, p.y - o.y))
    case .secondEnd:
      guard editMode == 3 else { return }
      editMode = 1
      editStart = editRect()
      editDown = p
    case .move:
      let dx = p.x - editDown.x, dy = p.y - editDown.y
      if !editMoved, editMode != 3, hypot(dx, dy) < 4 { return }
      editMoved = true
      if editMode == 1 { moveEdit(editStart.minX + dx, editStart.minY + dy) }
      if editMode == 2 { sizeEdit(editStart.minX, editStart.minY, editStart.width + (dx + dy / editAspect) / 2) }
      if editMode == 3, let o = d.otherPoint {
        let z = editStart.width * hypot(p.x - o.x, p.y - o.y) / editSpan
        sizeEdit(editStart.midX - z / 2, editStart.midY - z * editAspect / 2, z)
      }
      editLayer.setNeedsDisplay()
    case .end, .cancel:
      let m = editMode
      editMode = 0
      if m == 4 { if !editMoved, phase == .end { deleteHeld() } } else if editMoved { saveEdit() }
    }
  }
  private func setEdit(_ x: CGFloat, _ y: CGFloat, _ sw: CGFloat, _ sh: CGFloat) {
    let p = screenRect(editPage)
    editBox = CGRect(x: (clamp(x, p.minX, p.maxX - sw) - p.minX) / p.width, y: (clamp(y, p.minY, p.maxY - sh) - p.minY) / p.height, width: sw / p.width, height: sh / p.height)
  }
  private func moveEdit(_ l: CGFloat, _ t: CGFloat) {
    let under = pageAt(CGPoint(x: l + editStart.width / 2, y: t + editStart.height / 2))
    if under >= 0 { editPage = under }
    setEdit(l, t, editStart.width, editStart.height)
  }
  private func sizeEdit(_ l: CGFloat, _ t: CGFloat, _ width: CGFloat) {
    let p = screenRect(editPage)
    let most = min(p.width, p.height / editAspect), least = min(32, most)
    var z = min(max(width, least), most)
    if editMode == 2 { z = min(z, max(min(p.maxX - l, (p.maxY - t) / editAspect), least)) }
    setEdit(l, t, z, z * editAspect)
  }
  private func saveEdit() {
    guard let a = editing else { return }
    let b = inkBox(a)
    var m = a
    m.page = editPage
    m.strokes = a.strokes.map { s in
      s.enumerated().map { Float($0.offset % 2 == 0 ? editBox.minX + (CGFloat($0.element) - b.minX) / b.width * editBox.width : editBox.minY + (CGFloat($0.element) - b.minY) / b.height * editBox.height) }
    }
    m.inkWidth = Float(CGFloat(a.inkWidth) * editBox.width / b.width)
    m.updatedAt = nowMs()
    editing = m
    annotations[a.page]?.removeAll { $0.id == a.id }
    annotations[m.page, default: []].append(m)
    if m.page != a.page { onSignatureEdit(["id": m.id, "page": m.page]) }
    keep { [store] in try store.put(m) }
  }
}
