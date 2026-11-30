import Accelerate
import UIKit

/// The color of the pages. Layers have no color filters on iOS, so the pixels
/// themselves are turned, on the render thread.
enum PageTheme: String {
  case day, sepia, night

  var paper: UIColor { self == .night ? Self.rgb(32, 32, 34) : self == .sepia ? Self.rgb(244, 236, 216) : .white }
  var around: UIColor { self == .night ? Self.rgb(14, 14, 16) : self == .sepia ? Self.rgb(222, 211, 188) : Self.rgb(232, 234, 237) }
  var accent: UIColor { self == .night ? Self.rgb(138, 180, 248) : self == .sepia ? Self.rgb(160, 82, 45) : Self.rgb(26, 115, 232) }
  static func rgb(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 255) -> UIColor { UIColor(red: r / 255, green: g / 255, blue: b / 255, alpha: a / 255) }

  /// Rows: what R, G and B out take from R, G and B in; and what is added.
  private var matrix: (m: [[Float]], add: [Float])? {
    switch self {
    case .day: return nil
    case .sepia: return ([[177 / 255, 0, 0], [0, 184 / 255, 0], [0, 0, 182 / 255]], [67, 52, 34])
    case .night:
      let k: Float = 200 / 255
      return ([[-0.574, 1.430, 0.144], [0.426, 0.430, 0.144], [0.426, 1.430, -0.856]].map { $0.map { -k * Float($0) } }, [222, 222, 222])
    }
  }

  func apply(_ image: CGImage) -> CGImage? {
    guard let (m, add) = matrix else { return image }
    let w = image.width, h = image.height
    guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
    c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    guard let data = c.data else { return nil }
    var b = vImage_Buffer(data: data, height: vImagePixelCount(h), width: vImagePixelCount(w), rowBytes: c.bytesPerRow)
    // Memory is B, G, R, A; vImage's matrix is indexed [in][out].
    let D: Float = 4096
    var f = [Int16](repeating: 0, count: 16)
    for o in 0..<3 { for i in 0..<3 { f[(2 - i) * 4 + (2 - o)] = Int16((m[o][i] * D).rounded()) } }
    f[15] = Int16(D)
    let post = [add[2], add[1], add[0], 0].map { Int32($0 * D) }
    guard vImageMatrixMultiply_ARGB8888(&b, &b, f, Int32(D), nil, post, vImage_Flags(kvImageNoFlags)) == kvImageNoError else { return nil }
    return c.makeImage()
  }
}
