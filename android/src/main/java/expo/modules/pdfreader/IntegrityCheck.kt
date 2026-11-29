package expo.modules.pdfreader

import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Build
import android.os.Debug
import org.json.JSONObject
import java.io.File
import java.net.InetSocketAddress
import java.net.Socket

/**
 * Signs of tampering, sent with every license request (in the signed body).
 * None of them is proof on its own and each can be hidden by a determined
 * attacker; together with key attestation they make the cheap attacks
 * visible: a debugger, Frida or Xposed hooking the app to grab decrypted
 * pages, a rooted or emulated device. The server records them, alerts, and
 * with INTEGRITY=require refuses licenses while a hooking tool is present.
 */
object IntegrityCheck {
  fun collect(context: Context): JSONObject {
    val maps = readText("/proc/self/maps")
    val status = readText("/proc/self/status")
    val tracerPid = Regex("TracerPid:\\s+(\\d+)").find(status)?.groupValues?.get(1)?.toIntOrNull() ?: 0
    return JSONObject()
      .put("debugger", Debug.isDebuggerConnected() || Debug.waitingForDebugger())
      .put("traced", tracerPid != 0)
      .put("debuggableApp", (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0)
      .put("frida", fridaInMaps(maps) || fridaPortOpen())
      .put("xposed", classPresent("de.robv.android.xposed.XposedBridge") || maps.contains("XposedBridge") || maps.contains("lspd"))
      .put("suBinary", SU_PATHS.any { File(it).exists() })
      .put("testKeys", Build.TAGS?.contains("test-keys") == true)
      .put("emulator", isEmulator())
  }

  private val SU_PATHS = listOf("/system/bin/su", "/system/xbin/su", "/sbin/su", "/su/bin/su", "/system/app/Superuser.apk", "/data/local/xbin/su")

  private fun readText(path: String) = try {
    File(path).readText()
  } catch (_: Exception) {
    ""
  }

  private fun fridaInMaps(maps: String) =
    maps.contains("frida", ignoreCase = true) || maps.contains("gum-js-loop") || maps.contains("gadget", ignoreCase = true)

  /** frida-server listens on 27042 by default. */
  private fun fridaPortOpen() = try {
    Socket().use { it.connect(InetSocketAddress("127.0.0.1", 27042), 80) }
    true
  } catch (_: Exception) {
    false
  }

  private fun classPresent(name: String) = try {
    Class.forName(name)
    true
  } catch (_: Throwable) {
    false
  }

  private fun isEmulator() =
    Build.FINGERPRINT.startsWith("generic") || Build.FINGERPRINT.contains("emulator") ||
      Build.HARDWARE.contains("goldfish") || Build.HARDWARE.contains("ranchu") ||
      Build.PRODUCT.contains("sdk")
}
