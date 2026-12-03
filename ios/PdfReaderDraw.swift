import UIKit

/// What is drawn over the pages: marks, notes, handwriting, the minimap.
extension PdfReaderView {
  private func text(_ s: String, _ size: CGFloat, _ color: UIColor, bold: Bool = false) -> NSAttributedString {
    NSAttributedString(string: s, attributes: [.font: bold ? UIFont.boldSystemFont(ofSize: size) : UIFont.systemFont(ofSize: size), .foregroundColor: color])
  }
  private func center(_ s: NSAttributedString, _ p: CGPoint) {
    let z = s.size()
    s.draw(at: CGPoint(x: p.x - z.width / 2, y: p.y - z.height / 2))
  }
  private func round(_ c: CGContext, _ r: CGRect, _ radius: CGFloat, _ color: UIColor) {
    guard r.width > 0, r.height > 0 else { return }
    c.setFillColor(color.cgColor)
    c.addPath(CGPath(roundedRect: r, cornerWidth: min(radius, r.width / 2), cornerHeight: min(radius, r.height / 2), transform: nil))
    c.fillPath()
  }
  private func fill(_ c: CGContext, _ r: CGRect, _ color: UIColor) { c.setFillColor(color.cgColor); c.fill(r) }

  func drawOverlay(_ c: CGContext) {
    guard let r = renderer, !pages.isEmpty else { return }
    hitRects = []
    cornerRects = [:]
    for i in visiblePages() {
      let p = screenRect(i)
      if r.image(baseKey(i)) == nil {
        let gray = PageTheme.rgb(150, 150, 150)
        if r.thumb(i) == nil { center(text("\(i + 1)", 14, gray), CGPoint(x: p.midX, y: p.midY)) }
        if let f = r.failure(i) {
          center(text(label("pageRetrying", ["page": i + 1]), 14, gray), CGPoint(x: p.midX, y: p.midY + 24))
          let detail = String(label("pageError", ["page": i + 1, "message": f.message]).prefix(60))
          if !detail.isEmpty { center(text(detail, 14, gray), CGPoint(x: p.midX, y: p.midY + 44)) }
        }
      }
      drawSearchHits(c, i, p)
      drawTargets(c, i, p)
      drawAnnotations(c, i, p, ribbon: true)
      drawWatermark(c, p)
    }
    drawMinimap(c)
    if autoScroll, paged { fill(c, CGRect(x: 0, y: 0, width: w * clamp(pageTimer / secondsFor(currentPage()), 0, 1), height: 3), PageTheme.rgb(26, 115, 232, 160)) }
  }

  /// For another view: hit rects stay those of this one.
  func drawOver(_ c: CGContext, _ page: Int, _ r: CGRect) {
    guard pages.indices.contains(page) else { return }
    let hits = hitRects, corners = cornerRects
    drawAnnotations(c, page, r, ribbon: false)
    hitRects = hits
    cornerRects = corners
    drawWatermark(c, r)
  }

  private func drawWatermark(_ c: CGContext, _ page: CGRect) {
    guard let s = doc?.watermark, !s.isEmpty else { return }
    let t = text(s, 15, PageTheme.rgb(60, 60, 60, 30))
    let z = t.size()
    c.saveGState()
    c.clip(to: page)
    c.translateBy(x: page.midX, y: page.midY)
    c.rotate(by: -.pi / 6)
    // Only what is on screen: a page zoomed in is large.
    let reach = c.boundingBoxOfClipPath
    let dx = z.width + 80, dy = 140 * min(zoom, 2)
    var row = Int(((-page.height) / dy).rounded(.down))
    while CGFloat(row) * dy < page.height {
      let y = CGFloat(row) * dy
      if y > reach.minY - 40, y < reach.maxY + 40 {
        let shift = row % 2 == 0 ? 0 : dx / 2
        var k = Int(((max(reach.minX, -page.width - page.height) - shift) / dx).rounded(.down))
        while CGFloat(k) * dx + shift < reach.maxX { t.draw(at: CGPoint(x: CGFloat(k) * dx + shift, y: y)); k += 1 }
      }
      row += 1
    }
    c.restoreGState()
  }

  private func drawSearchHits(_ c: CGContext, _ page: Int, _ r: CGRect) {
    let current = searchCurrent?.page == page ? searchCurrent?.rects ?? [] : []
    for q in searchHits[page] ?? [] {
      let b = place(q, r)
      fill(c, b, current.contains(q) ? PageTheme.rgb(255, 112, 0, 150) : PageTheme.rgb(255, 152, 0, 90))
      if current.contains(q) { c.setStrokeColor(PageTheme.rgb(230, 81, 0).cgColor); c.setLineWidth(2); c.stroke(b) }
    }
  }

  private func drawTargets(_ c: CGContext, _ page: Int, _ r: CGRect) {
    for t in targets[page] ?? [] {
      for q in t.rects {
        let s = place(q, r)
        if t.source == "text", detectLinks {
          fill(c, CGRect(x: s.minX, y: s.maxY - 0.75, width: s.width, height: 1.5), t.kind == "phone" ? PageTheme.rgb(46, 125, 50) : t.kind == "date" ? PageTheme.rgb(230, 81, 0) : Self.blue)
        } else if t.source == "code", detectCodes {
          let purple = PageTheme.rgb(123, 31, 162)
          c.setStrokeColor(purple.cgColor)
          c.setLineWidth(2)
          c.addPath(UIBezierPath(roundedRect: s, cornerRadius: 4).cgPath)
          c.strokePath()
          let b = CGRect(x: s.maxX - 22, y: s.minY - 9, width: 28, height: 18)
          round(c, b, 9, purple)
          center(text(t.format == "QR_CODE" ? "QR" : "|||", 10, .white, bold: true), CGPoint(x: b.midX, y: b.midY))
        }
      }
    }
  }

  private func shade(_ v: UInt32, _ k: CGFloat) -> UIColor { PageTheme.rgb(CGFloat(v >> 16 & 255) * k, CGFloat(v >> 8 & 255) * k, CGFloat(v & 255) * k) }

  private func noteIcon(_ c: CGContext, _ p: CGPoint, _ size: CGFloat, _ color: UInt32) -> CGRect {
    let r = CGRect(x: p.x - size / 2, y: p.y - size / 2, width: size, height: size)
    let fold = size * 0.3, k = size * 0.16
    let body = CGMutablePath()
    body.move(to: CGPoint(x: r.minX + k, y: r.minY))
    body.addLine(to: CGPoint(x: r.maxX - fold, y: r.minY))
    body.addLine(to: CGPoint(x: r.maxX, y: r.minY + fold))
    body.addLine(to: CGPoint(x: r.maxX, y: r.maxY - k))
    body.addQuadCurve(to: CGPoint(x: r.maxX - k, y: r.maxY), control: CGPoint(x: r.maxX, y: r.maxY))
    body.addLine(to: CGPoint(x: r.minX + k, y: r.maxY))
    body.addQuadCurve(to: CGPoint(x: r.minX, y: r.maxY - k), control: CGPoint(x: r.minX, y: r.maxY))
    body.addLine(to: CGPoint(x: r.minX, y: r.minY + k))
    body.addQuadCurve(to: CGPoint(x: r.minX + k, y: r.minY), control: CGPoint(x: r.minX, y: r.minY))
    body.closeSubpath()
    c.saveGState()
    c.translateBy(x: size * 0.05, y: size * 0.07)
    c.addPath(body)
    c.setFillColor(UIColor(white: 0, alpha: 60 / 255).cgColor)
    c.fillPath()
    c.restoreGState()
    c.addPath(body)
    c.setFillColor(shade(color, 1).cgColor)
    c.fillPath()
    c.addPath(body)
    c.setStrokeColor(shade(color, 0.62).cgColor)
    c.setLineWidth(max(0.5, size * 0.05))
    c.strokePath()
    c.setFillColor(shade(color, 0.85).cgColor)
    c.addLines(between: [CGPoint(x: r.maxX - fold, y: r.minY), CGPoint(x: r.maxX - fold, y: r.minY + fold), CGPoint(x: r.maxX, y: r.minY + fold)])
    c.fillPath()
    c.setStrokeColor(shade(color, 0.55).cgColor)
    c.setLineWidth(max(0.5, size * 0.07))
    c.setLineCap(.round)
    for (i, end) in [0.62, 0.78, 0.55].enumerated() {
      let y = r.minY + size * (0.38 + CGFloat(i) * 0.19)
      c.strokeLineSegments(between: [CGPoint(x: r.minX + size * 0.22, y: y), CGPoint(x: r.minX + size * end, y: y)])
    }
    return r
  }

  private func ribbon(_ r: CGRect) -> CGRect {
    let z = clamp(0.05 * r.width, 18, 34)
    return CGRect(x: rtl ? r.minX + z * 1.4 : r.maxX - z * 2.4, y: r.minY, width: z, height: z * 1.6)
  }
  private func ribbonPath(_ b: CGRect) -> CGPath {
    let p = CGMutablePath()
    p.addLines(between: [CGPoint(x: b.minX, y: b.minY), CGPoint(x: b.maxX, y: b.minY), CGPoint(x: b.maxX, y: b.maxY), CGPoint(x: b.midX, y: b.minY + b.height * 0.69), CGPoint(x: b.minX, y: b.maxY)])
    p.closeSubpath()
    return p
  }

  /// In a page 1000 wide, kept while the strokes stay the same.
  private func paths(_ a: Annotation, _ aspect: CGFloat) -> [(CGPath, CGRect)] {
    if let p = strokePaths[a.id], p.stamp == a.updatedAt, p.count == a.strokes.count, abs(p.aspect - aspect) < 0.001 { return p.paths }
    let made = a.strokes.filter { $0.count >= 2 }.map { s -> (CGPath, CGRect) in
      let p = InkPath.make(s, 1000, 1000 * aspect)
      return (p, p.boundingBoxOfPath.insetBy(dx: -0.5, dy: -0.5))
    }
    strokePaths[a.id] = (a.updatedAt, a.strokes.count, aspect, made)
    return made
  }

  private func drawAnnotations(_ c: CGContext, _ page: Int, _ r: CGRect, ribbon withRibbon: Bool) {
    let list = annotations[page] ?? []
    for a in list where a.id != editing?.id {
      switch a.kind {
      case "highlight":
        var b = CGRect.null
        for q in a.rects {
          let s = place(q, r)
          fill(c, s, uiColor(a.color & 0xFFFFFF | 0x6600_0000))
          b = b.union(s)
        }
        if !a.note.isEmpty, let last = a.rects.last {
          let s = place(last, r), z = clamp(0.032 * r.width, 16, 28)
          b = b.union(noteIcon(c, CGPoint(x: min(s.maxX + z * 0.75, r.maxX - z * 0.55), y: s.midY), z, a.color))
        }
        if !b.isNull { hitRects.append((a.id, b)) }
      case "ink":
        let k = r.width / 1000
        var b = CGRect.null
        c.saveGState()
        c.translateBy(x: r.minX, y: r.minY)
        c.scaleBy(x: k, y: k)
        c.setStrokeColor(uiColor(a.color).cgColor)
        c.setLineWidth(max(0.4 / k, CGFloat(a.inkWidth) * 1000))
        c.setLineCap(.round)
        c.setLineJoin(.round)
        let seen = c.boundingBoxOfClipPath
        for (p, box) in paths(a, r.height / r.width) {
          b = b.union(box)
          if box.insetBy(dx: -40, dy: -40).intersects(seen) { c.addPath(p); c.strokePath() }
        }
        c.restoreGState()
        if !b.isNull { hitRects.append((a.id, CGRect(x: r.minX + b.minX * k, y: r.minY + b.minY * k, width: b.width * k, height: b.height * k))) }
      case "note":
        let x = r.minX + CGFloat(a.x) * r.width, y = r.minY + CGFloat(a.y) * r.height
        if noteDisplay == "icon" {
          let z = clamp(0.05 * r.width, 24, 36)
          hitRects.append((a.id, noteIcon(c, CGPoint(x: clamp(x, r.minX + z / 2, r.maxX - z / 2), y: clamp(y, r.minY + z / 2, r.maxY - z / 2)), z, a.color)))
        } else {
          let cw = min(max(0.36 * r.width, 120), r.width * 0.9), pad = max(0.014 * r.width, 6)
          let font = UIFont.systemFont(ofSize: clamp(0.024 * r.width, 10, 18))
          let style = NSMutableParagraphStyle()
          style.lineBreakMode = .byWordWrapping
          let t = NSAttributedString(string: String(a.note.prefix(600)), attributes: [.font: font, .foregroundColor: shade(a.color, 0.25), .paragraphStyle: style])
          let room = CGSize(width: cw - pad * 2, height: font.lineHeight * 5 + 1)
          let th = min(t.boundingRect(with: room, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], context: nil).height, room.height).rounded(.up)
          let card = CGRect(x: clamp(x - pad, r.minX, r.maxX - cw), y: clamp(y - pad, r.minY, r.maxY - th - pad * 2), width: cw, height: th + pad * 2)
          round(c, card.offsetBy(dx: 2, dy: 3), pad, UIColor(white: 0, alpha: 60 / 255))
          round(c, card, pad, shade(a.color, 1).withAlphaComponent(0.95))
          round(c, CGRect(x: card.minX, y: card.minY, width: pad * 0.6, height: card.height), pad, shade(a.color, 0.8))
          t.draw(with: CGRect(x: card.minX + pad * 1.2, y: card.minY + pad, width: room.width, height: th), options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], context: nil)
          hitRects.append((a.id, card))
        }
      case "bookmark":
        let b = ribbon(r)
        c.addPath(ribbonPath(b))
        c.setFillColor(PageTheme.rgb(229, 57, 53).cgColor)
        c.fillPath()
        cornerRects[page] = b
      default: break
      }
    }
    guard withRibbon else { return }
    if bookmarkCorner, !list.contains(where: { $0.kind == "bookmark" }) {
      let b = ribbon(r), night = theme == .night
      c.addPath(ribbonPath(b))
      c.setFillColor((night ? UIColor(white: 1, alpha: 70 / 255) : UIColor(white: 0, alpha: 36 / 255)).cgColor)
      c.setStrokeColor((night ? UIColor(white: 1, alpha: 150 / 255) : PageTheme.rgb(60, 64, 67, 110)).cgColor)
      c.setLineWidth(1.5)
      c.drawPath(using: .fillStroke)
      cornerRects[page] = b
    }
    if let s = selection, s.page == page {
      let rs = selectionRects(s)
      rs.forEach { fill(c, $0, PageTheme.rgb(26, 115, 232, 70)) }
      if let a = rs.first, let b = rs.last {
        fill(c, CGRect(x: a.minX - 1.5, y: a.minY, width: 1.5, height: a.height), Self.blue)
        fill(c, CGRect(x: b.maxX, y: b.minY, width: 1.5, height: b.height), Self.blue)
        c.fillEllipse(in: CGRect(x: a.minX - 7, y: a.maxY, width: 14, height: 14))
        c.fillEllipse(in: CGRect(x: b.maxX - 7, y: b.maxY, width: 14, height: 14))
      }
    }
  }

  func drawEdit(_ c: CGContext) {
    guard let a = editing else { return }
    let r = editRect(), k = r.width / 1000
    guard k > 0 else { return }
    c.setLineCap(.round)
    c.setLineJoin(.round)
    c.saveGState()
    c.translateBy(x: r.minX, y: r.minY)
    c.scaleBy(x: k, y: k)
    c.setStrokeColor(uiColor(a.color).cgColor)
    c.setLineWidth(max(0.4 / k, editPen))
    for p in editPaths { c.addPath(p); c.strokePath() }
    c.restoreGState()
    let f = editFrame()
    round(c, f, 4, PageTheme.rgb(26, 115, 232, 18))
    c.setStrokeColor(Self.blue.cgColor)
    c.setLineWidth(1.5)
    c.addPath(UIBezierPath(roundedRect: f, cornerRadius: 4).cgPath)
    c.strokePath()
    func disc(_ x: CGFloat, _ y: CGFloat, _ color: UIColor) { c.setFillColor(color.cgColor); c.fillEllipse(in: CGRect(x: x - 12, y: y - 12, width: 24, height: 24)) }
    disc(f.maxX, f.minY, PageTheme.rgb(198, 40, 40))
    disc(f.maxX, f.maxY, Self.blue)
    c.setStrokeColor(UIColor.white.cgColor)
    c.setLineWidth(2)
    let g: CGFloat = 4.5
    func at(_ x: CGFloat, _ y: CGFloat, _ dx: CGFloat, _ dy: CGFloat) -> CGPoint { CGPoint(x: x + dx, y: y + dy) }
    c.strokeLineSegments(between: [at(f.maxX, f.minY, -g, -g), at(f.maxX, f.minY, g, g), at(f.maxX, f.minY, -g, g), at(f.maxX, f.minY, g, -g),
                                   at(f.maxX, f.maxY, -g, -g), at(f.maxX, f.maxY, g, g), at(f.maxX, f.maxY, g, g), at(f.maxX, f.maxY, g, -g * 0.2), at(f.maxX, f.maxY, g, g), at(f.maxX, f.maxY, -g * 0.2, g)])
  }

  /* --- minimap: the whole document on a rail along the edge */

  func minimapTrack() -> CGRect {
    let thick: CGFloat = minimapDragging ? 12 : 8
    if horizontal { return CGRect(x: 20, y: h - insetBottom - thick - 10, width: max(1, w - 40), height: thick) }
    return CGRect(x: rtl ? 8 : w - thick - 8, y: insetTop + 14, width: thick, height: max(1, h - insetTop - insetBottom - 28))
  }
  private func railAt(_ t: CGRect, _ f: CGFloat) -> CGFloat { !horizontal ? t.minY + f * t.height : rtl ? t.maxX - f * t.width : t.minX + f * t.width }
  private func railSpan(_ t: CGRect, _ a: CGFloat, _ b: CGFloat) -> CGRect {
    horizontal ? CGRect(x: min(a, b), y: t.minY, width: abs(b - a), height: t.height) : CGRect(x: t.minX, y: min(a, b), width: t.width, height: abs(b - a))
  }
  private func pageFraction(_ i: Int) -> CGFloat {
    if i >= pages.count { return 1 }
    return !paged ? (contentH <= 0 ? 0 : pages[i].minY / contentH) : CGFloat(i) / CGFloat(pages.count)
  }
  private func pageMiddle(_ i: Int) -> CGFloat { (pageFraction(i) + pageFraction(i + 1)) / 2 }
  private func screenFractions() -> (CGFloat, CGFloat) {
    if paged { let p = CGFloat(currentPage()), n = CGFloat(pages.count); return (p / n, (p + 1) / n) }
    let total = contentH * zoom
    return total <= 0 ? (0, 1) : (clamp(scroll.y / total, 0, 1), clamp((scroll.y + h) / total, 0, 1))
  }

  func railHit(_ p: CGPoint) -> Bool {
    guard minimap, pages.count >= 2, !(minimapAutoHide && now - railActiveAt > 1.5), ribbonAt(p) == nil else { return false }
    let t = minimapTrack()
    if horizontal { return p.y >= t.minY - 28 && p.y <= t.maxY + 12 && p.x >= t.minX - 10 && p.x <= t.maxX + 10 }
    return (rtl ? p.x <= t.maxX + 18 : p.x >= t.minX - 18) && p.y >= t.minY - 10 && p.y <= t.maxY + 10
  }
  func railBegin(_ p: CGPoint) {
    minimapDragging = true
    stopMotion()
    clearSelection()
    let t = minimapTrack(), (f0, f1) = screenFractions()
    let along = !horizontal ? (p.y - t.minY) / t.height : rtl ? (t.maxX - p.x) / t.width : (p.x - t.minX) / t.width
    // On the thumb: grab it where it is. Elsewhere: it comes under the finger.
    railPos = along >= f0 && along <= f1 ? f0 : clamp(along - (f1 - f0) / 2, 0, 1)
    railTouchLast = horizontal ? p.x : p.y
    railSpeed = 1
    railSeek()
  }
  func railMove(_ p: CGPoint) {
    let t = minimapTrack()
    let away = horizontal ? t.minY - p.y : rtl ? p.x - t.maxX : t.minX - p.x
    railSpeed = away > 150 ? 0.25 : away > 70 ? 0.5 : 1
    let pos = horizontal ? p.x : p.y
    railPos = clamp(railPos + (pos - railTouchLast) / (horizontal ? t.width : t.height) * (horizontal && rtl ? -1 : 1) * railSpeed, 0, 1)
    railTouchLast = pos
    railSeek()
  }
  func railEnd() {
    minimapDragging = false
    if paged, minimapPage >= 0 { scrollToPage(minimapPage, animated: false) }
    minimapPage = -1
    railActiveAt = now
    redraw()
  }
  private func railSeek() {
    guard !pages.isEmpty else { return }
    if !paged {
      scroll.y = railPos * contentH * zoom
      clampScroll()
      minimapPage = currentPage()
    } else {
      minimapPage = min(max(Int(railPos * CGFloat(pages.count)), 0), pages.count - 1)
      scrollToPage(minimapPage, animated: false)
    }
    railActiveAt = now
    redraw()
  }

  private func drawMinimap(_ c: CGContext) {
    guard minimap, pages.count >= 2 else { return }
    if scroll != railLast {
      if railLast != nil { railActiveAt = now }
      railLast = scroll
    }
    let idle = now - railActiveAt
    // The label of the thumb goes after a moment, the rail too when it hides.
    if idle < 1.2 { redrawLater(1.2 - idle + 0.01) } else if minimapAutoHide, idle < 1.5 { redrawLater(0) }
    let alpha: CGFloat = minimapDragging || !minimapAutoHide || idle < 1.2 ? 1 : idle < 1.5 ? 1 - CGFloat(idle - 1.2) / 0.3 : 0
    guard alpha > 0 else { return }
    let night = theme == .night, accent = self.accent, t = minimapTrack()
    c.saveGState()
    if alpha < 1 { c.setAlpha(alpha); c.beginTransparencyLayer(auxiliaryInfo: nil) }
    let radius = min(t.width, t.height) / 2
    round(c, t, radius, colors.track ?? (night ? UIColor(white: 1, alpha: 110 / 255) : PageTheme.rgb(60, 64, 67, 70)))
    c.saveGState()
    c.addPath(CGPath(roundedRect: t, cornerWidth: radius, cornerHeight: radius, transform: nil))
    c.clip()
    c.setFillColor(accent.withAlphaComponent((night ? 170 : 150) / 255).cgColor)
    var i = 0
    while i < pages.count {
      guard read.get(i) else { i += 1; continue }
      var j = i
      while j + 1 < pages.count, read.get(j + 1) { j += 1 }
      let a = railAt(t, pageFraction(i))
      var b = railAt(t, pageFraction(j + 1))
      if abs(b - a) < 1.5 { b = a + (b >= a ? 1.5 : -1.5) }
      c.fill(railSpan(t, a, b))
      i = j + 1
    }
    for p in searchHits.keys where pages.indices.contains(p) {
      let x = railAt(t, pageMiddle(p))
      fill(c, railSpan(t, x - 1, x + 1), PageTheme.rgb(255, 112, 0))
    }
    c.restoreGState()
    let tick = night ? UIColor(white: 1, alpha: 200 / 255) : PageTheme.rgb(32, 33, 36, 170)
    let top = chapters.reduce(0) { $0 + ($1.level == 0 ? 1 : 0) }
    for ch in chapters where pages.indices.contains(ch.page) && ch.page != 0 && (ch.level == 0 || top <= 1) {
      let p = railAt(t, pageFraction(ch.page))
      fill(c, horizontal ? CGRect(x: p - 0.75, y: t.minY - 3, width: 1.5, height: t.height + 3) : CGRect(x: rtl ? t.minX : t.minX - 3, y: p - 0.75, width: t.width + 3, height: 1.5), tick)
    }
    for (page, list) in annotations where pages.indices.contains(page) {
      let p = railAt(t, pageMiddle(page))
      func dot(_ d: CGFloat, _ color: UIColor) {
        let q = horizontal ? CGPoint(x: p, y: t.minY - d) : CGPoint(x: rtl ? t.maxX + d : t.minX - d, y: p)
        c.setFillColor(color.cgColor)
        c.fillEllipse(in: CGRect(x: q.x - 2.6, y: q.y - 2.6, width: 5.2, height: 5.2))
      }
      if list.contains(where: { $0.kind == "bookmark" }) { dot(7, PageTheme.rgb(229, 57, 53)) }
      if list.contains(where: { $0.kind != "bookmark" }) { dot(14, PageTheme.rgb(251, 192, 45)) }
    }
    let (f0, f1) = screenFractions()
    var a = min(railAt(t, f0), railAt(t, f1)), b = max(railAt(t, f0), railAt(t, f1))
    if b - a < 26 {
      a = clamp((a + b) / 2 - 13, horizontal ? t.minX : t.minY, (horizontal ? t.maxX : t.maxY) - 26)
      b = a + 26
    }
    let thumb = railSpan(t, a, b).insetBy(dx: horizontal ? 0 : -2.5, dy: horizontal ? -2.5 : 0)
    round(c, thumb, min(thumb.width, thumb.height) / 2, accent)
    c.addPath(UIBezierPath(roundedRect: thumb, cornerRadius: min(thumb.width, thumb.height) / 2).cgPath)
    c.setStrokeColor((night ? PageTheme.rgb(30, 31, 34) : .white).cgColor)
    c.setLineWidth(1.5)
    c.strokePath()
    let page = currentPage()
    let labelGap: CGFloat = 8
    if !minimapDragging, idle < 1.2, railActiveAt > 0 {
      let s = text(label("railBubble", ["page": page + 1, "count": pages.count, "percent": (page + 1) * 100 / pages.count]), 12, colors.bubbleText ?? .white)
      let bw = s.size().width + 16
      // Next to the thumb, a small gap away from it.
      let box = horizontal ? CGRect(x: clamp(thumb.midX, bw / 2, w - bw / 2) - bw / 2, y: t.minY - 24 - labelGap, width: bw, height: 24)
        : CGRect(x: rtl ? t.maxX + labelGap : t.minX - bw - labelGap, y: clamp(thumb.midY, 12, h - 12) - 12, width: bw, height: 24)
      round(c, box, 12, colors.bubble ?? Self.bubble)
      center(s, CGPoint(x: box.midX, y: box.midY))
    }
    if alpha < 1 { c.endTransparencyLayer() }
    c.restoreGState()
    if minimapDragging, pages.indices.contains(minimapPage) { drawRailCard(c, t, thumb, minimapPage) }
  }

  /// While dragging: the page you will land on, its chapter, how much is read.
  private func drawRailCard(_ c: CGContext, _ t: CGRect, _ thumb: CGRect, _ page: Int) {
    for p in [page, page + 1, page - 1] where pages.indices.contains(p) { renderer?.wantThumb(p, render: true) }
    let aspect = doc?.aspect(page) ?? 1.414
    let cw: CGFloat = 180, inner: CGFloat = 160
    let ih = min(inner * aspect, 190), iw = ih / aspect
    let chapter = chapters.last { $0.page <= page }?.title
    let named = chapter.map { !$0.isEmpty } ?? false
    let ch = 10 + ih + 10 + (named ? 22 : 0) + 58 + (railSpeed < 1 ? 22 : 0) + 12
    let card = horizontal ? CGRect(x: clamp(thumb.midX - cw / 2, 6, w - cw - 6), y: t.minY - ch - 30, width: cw, height: ch)
      : CGRect(x: rtl ? t.maxX + 30 : t.minX - cw - 30, y: clamp(thumb.midY - ch / 2, insetTop + 6, h - insetBottom - ch - 6), width: cw, height: ch)
    round(c, card, 14, colors.bubble ?? Self.bubble)
    var y = card.minY + 10
    let img = CGRect(x: card.midX - iw / 2, y: y, width: iw, height: ih)
    if let i = themedThumb(page) { UIImage(cgImage: i).draw(in: img) } else { fill(c, img, theme.paper) }
    y += ih + 10
    let left = card.minX + 10
    let ink = colors.bubbleText ?? .white, soft = ink.withAlphaComponent(220 / 255)
    if named, let n = chapter {
      let style = NSMutableParagraphStyle()
      style.lineBreakMode = .byTruncatingTail
      (n as NSString).draw(in: CGRect(x: left, y: y, width: inner, height: 20), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 14), .foregroundColor: ink, .paragraphStyle: style])
      y += 22
    }
    text(label("cardPage", ["page": page + 1, "count": pages.count]), named ? 12.5 : 14, named ? soft : ink, bold: !named).draw(at: CGPoint(x: left, y: y))
    y += 20
    let done = read.cardinality
    text(label("cardRead", ["percent": done * 100 / pages.count, "read": done, "count": pages.count]), 12.5, soft).draw(at: CGPoint(x: left, y: y))
    y += 22
    round(c, CGRect(x: left, y: y, width: inner, height: 5), 2.5, ink.withAlphaComponent(70 / 255))
    round(c, CGRect(x: left, y: y, width: inner * CGFloat(done) / CGFloat(pages.count), height: 5), 2.5, accent)
    fill(c, CGRect(x: left + inner * (CGFloat(page) + 0.5) / CGFloat(pages.count) - 1, y: y - 3, width: 2, height: 11), ink)
    y += 16
    if railSpeed < 1 { text(label(railSpeed <= 0.25 ? "scrubQuarter" : "scrubHalf"), 12.5, soft).draw(at: CGPoint(x: left, y: y)) }
  }
}
