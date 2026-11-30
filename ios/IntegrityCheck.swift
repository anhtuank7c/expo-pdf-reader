import Darwin
import Foundation
import MachO

/// Signs of tampering, sent with every license request. The names are the
/// server's; none is proof, each can be hidden by a determined attacker.
enum IntegrityCheck {
  static func collect() -> [String: Any] {
    let images = (0..<_dyld_image_count()).compactMap { _dyld_get_image_name($0).map { String(cString: $0).lowercased() } }
    let traced = isTraced()
    return [
      "debugger": traced, "traced": traced, "debuggableApp": isDebuggable(),
      "frida": images.contains { $0.contains("frida") || $0.contains("gadget") } || portOpen(27042),
      // Substrate and its successors: what Xposed is to Android.
      "xposed": images.contains { $0.contains("substrate") || $0.contains("substitute") || $0.contains("ellekit") || $0.contains("libhooker") },
      "suBinary": !isSimulator && ["/Applications/Cydia.app", "/Applications/Sileo.app", "/var/jb", "/usr/sbin/sshd", "/bin/bash", "/etc/apt"].contains(where: { (p: String) -> Bool in access(p, F_OK) == 0 }),
      "testKeys": false, "emulator": isSimulator,
    ]
  }

  private static var isSimulator: Bool {
    #if targetEnvironment(simulator)
    return true
    #else
    return false
    #endif
  }

  private static func isDebuggable() -> Bool {
    #if DEBUG
    return true
    #else
    return false
    #endif
  }

  private static func isTraced() -> Bool {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    return sysctl(&mib, 4, &info, &size, nil, 0) == 0 && info.kp_proc.p_flag & P_TRACED != 0
  }

  private static func portOpen(_ port: UInt16) -> Bool {
    let s = socket(AF_INET, SOCK_STREAM, 0)
    guard s >= 0 else { return false }
    defer { close(s) }
    var a = sockaddr_in()
    a.sin_family = sa_family_t(AF_INET)
    a.sin_port = port.bigEndian
    a.sin_addr.s_addr = inet_addr("127.0.0.1")
    _ = fcntl(s, F_SETFL, O_NONBLOCK)
    let r = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
    if r == 0 { return true }
    guard errno == EINPROGRESS else { return false }
    var p = pollfd(fd: s, events: Int16(POLLOUT), revents: 0)
    guard poll(&p, 1, 80) > 0 else { return false }
    var err: Int32 = 0
    var len = socklen_t(MemoryLayout<Int32>.size)
    return getsockopt(s, SOL_SOCKET, SO_ERROR, &err, &len) == 0 && err == 0
  }
}
