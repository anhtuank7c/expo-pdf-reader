// AcroForm filling, read and export. The PDFium bridge (PdfiumBridge.mm) reads
// and sets fields and renders them; this maps a tap to an edit, shapes fields
// for JS, and writes a filled copy. The Android counterpart lives in
// PdfReaderView.kt (form section) over the same bridge.
import ExpoModulesCore
import UIKit

private func num(_ v: Any?) -> Double { (v as? NSNumber)?.doubleValue ?? 0 }

/// FPDF_FORMFIELD_* to the name JS uses.
private func formTypeName(_ t: Int) -> String {
  switch t {
  case 2: return "checkbox"
  case 3: return "radio"
  case 4: return "combo"
  case 5: return "list"
  case 6: return "text"
  case 7: return "signature"
  default: return "unknown"
  }
}

/// One bridge field dictionary to the shape JS expects.
func shapeFormField(_ f: [String: Any]) -> [String: Any] {
  let type = f["type"] as? Int ?? 0
  let flags = f["flags"] as? Int ?? 0
  let value = f["value"] as? String ?? ""
  let button = type == 2 || type == 3
  var out: [String: Any] = [
    "name": f["name"] as? String ?? "",
    "type": formTypeName(type),
    "value": value,
    "isRequired": flags & 2 != 0,
    "isReadOnly": flags & 1 != 0,
    "widgets": (f["widgets"] as? [[Any]] ?? []).compactMap { (w: [Any]) -> [String: Any]? in
      guard w.count == 5 else { return nil }
      let l = num(w[1]), t = num(w[2]), r = num(w[3]), b = num(w[4])
      return ["page": Int(num(w[0])), "x": l, "y": t, "width": r - l, "height": b - t]
    },
  ]
  if button { out["isChecked"] = !value.isEmpty && value != "Off" }
  if type == 3 || type == 4 || type == 5 { out["options"] = f["options"] as? [String] ?? [] }
  return out
}

extension PdfReaderView {
  func setEnableFormFilling(_ v: Bool?) { formFilling = v ?? false }

  // --- read / set / export (module functions, on the render thread via withDocument)

  func getFormFields(_ done: @escaping ([[String: Any]]?, Error?) -> Void) {
    withDocument({ (d: ReaderDocument) -> [[String: Any]] in
      let fields = d.pdf.formFields().map(shapeFormField)
      DispatchQueue.main.async { self.formFieldCache = fields }
      return fields
    }, done)
  }

  func setFormFieldValues(_ values: [String: Any], _ done: @escaping ([String: Any]?, Error?) -> Void) {
    withDocument({ (d: ReaderDocument) -> [String: Any] in
      let fields = d.pdf.formFields()
      var byName: [String: [String: Any]] = [:]
      for f in fields { if let n = f["name"] as? String { byName[n] = f } }
      // Validate every requested field first: all-or-none.
      for (name, raw) in values {
        guard let f = byName[name] else { throw Exception(name: "invalid-argument", description: "No form field named “\(name)”", code: "invalid-argument") }
        if (f["flags"] as? Int ?? 0) & 1 != 0 { throw Exception(name: "not-permitted", description: "Form field “\(name)” is read-only", code: "not-permitted") }
        let type = f["type"] as? Int ?? 0
        if (type == 2 || type == 3), !(raw is Bool || raw is String || raw is NSNumber) {
          throw Exception(name: "invalid-argument", description: "Field “\(name)” takes a boolean or string", code: "invalid-argument")
        }
      }
      var pages = Set<Int>()
      for (name, raw) in values {
        let v = Self.asFieldString(raw)
        if d.pdf.setFormField(name, value: v) {
          for w in (byName[name]?["widgets"] as? [[Any]] ?? []) where w.count == 5 { pages.insert(Int(num(w[0]))) }
        }
      }
      let affected = pages
      DispatchQueue.main.async {
        self.formFieldCache = nil
        for p in affected { self.refreshPage(p) }
      }
      return ["updated": values.count]
    }, done)
  }

  /// Boolean / number / string to the string the bridge's setFormField expects.
  static func asFieldString(_ v: Any) -> String {
    if let b = v as? Bool { return b ? "true" : "false" }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return ""
  }

  func exportDocument(_ filePath: String?, _ done: @escaping ([String: Any]?, Error?) -> Void) {
    withDocument({ (d: ReaderDocument) -> [String: Any] in
      guard let src = d.path else {
        throw Exception(name: "not-supported", description: "This document is streamed or sealed; exporting a filled copy needs a local file", code: "not-supported")
      }
      let out: String
      if let p = filePath, !p.isEmpty {
        out = plainPath(p)
      } else {
        let dir = (src as NSString).deletingLastPathComponent
        let base = ((src as NSString).lastPathComponent as NSString).deletingPathExtension
        out = "\(dir)/\(base)-filled-\(Int(Date().timeIntervalSince1970)).pdf"
      }
      try requireNewFile(src, out)
      guard d.pdf.saveIncremental(out) else { throw Exception(name: "ERR_FILE", description: "Could not write the filled document", code: "ERR_FILE") }
      return ["filePath": out]
    }, done)
  }

  // --- tapping a field in the reader

  /// True if a fillable field was at the point and the tap was handled.
  func handleFormTap(_ p: CGPoint) -> Bool {
    let page = pageAt(p)
    guard page >= 0, let d = doc else { return false }
    let n = normalized(page, p)
    guard let field = d.pdf.formField(atPage: page, x: Double(n.x), y: Double(n.y)) else { return false }
    let type = field["type"] as? Int ?? 0
    switch type {
    case 2, 3:  // checkbox, radio: toggle / select in place
      if let after = d.pdf.clickFormField(atPage: page, x: Double(n.x), y: Double(n.y)) {
        refreshPage(page)
        onFormChange(["field": shapeFormField(after)])
      }
    case 6:  // text
      presentTextEditor(field, page: page, point: n)
    case 4, 5:  // combo, list
      presentChoiceEditor(field, page: page, point: n)
    default:
      return false  // signatures and anything else: not handled here
    }
    return true
  }

  private func topViewController() -> UIViewController? {
    appContext?.utilities?.currentViewController() ?? window?.rootViewController
  }

  private func applyAndEmit(_ name: String, _ value: String, page: Int, point: CGPoint) {
    guard let d = doc else { return }
    if d.pdf.setFormField(name, value: value) {
      refreshPage(page)
      if let after = d.pdf.formField(atPage: page, x: Double(point.x), y: Double(point.y)) {
        onFormChange(["field": shapeFormField(after)])
      }
    }
  }

  private func presentTextEditor(_ field: [String: Any], page: Int, point: CGPoint) {
    guard let top = topViewController() else { return }
    let name = field["name"] as? String ?? ""
    let multiline = (field["flags"] as? Int ?? 0) & (1 << 12) != 0
    let alert = UIAlertController(title: name.isEmpty ? "Field" : name, message: nil, preferredStyle: .alert)
    alert.addTextField { tf in
      tf.text = field["value"] as? String ?? ""
      tf.autocapitalizationType = multiline ? .sentences : .none
      tf.clearButtonMode = .whileEditing
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Done", style: .default) { [weak self, weak alert] _ in
      self?.applyAndEmit(name, alert?.textFields?.first?.text ?? "", page: page, point: point)
    })
    top.present(alert, animated: true)
  }

  private func presentChoiceEditor(_ field: [String: Any], page: Int, point: CGPoint) {
    guard let top = topViewController() else { return }
    let name = field["name"] as? String ?? ""
    let options = field["options"] as? [String] ?? []
    let current = field["value"] as? String ?? ""
    let alert = UIAlertController(title: name.isEmpty ? "Choose" : name, message: nil, preferredStyle: .actionSheet)
    for opt in options.prefix(200) {
      alert.addAction(UIAlertAction(title: opt == current ? "✓ \(opt)" : opt, style: .default) { [weak self] _ in
        self?.applyAndEmit(name, opt, page: page, point: point)
      })
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    if let pop = alert.popoverPresentationController {
      pop.sourceView = self
      pop.sourceRect = CGRect(x: point.x * bounds.width, y: point.y * bounds.height, width: 1, height: 1)
    }
    top.present(alert, animated: true)
  }
}
