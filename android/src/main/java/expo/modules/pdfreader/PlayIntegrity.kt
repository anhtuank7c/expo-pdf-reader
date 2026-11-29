package expo.modules.pdfreader

import android.content.Context
import java.util.concurrent.TimeUnit

/**
 * Play Integrity (classic requests), called by reflection: the module does
 * not depend on Google Play libraries, an app that wants the check adds
 *
 *   implementation "com.google.android.play:integrity:<version>"
 *
 * and passes its Google Cloud project number to secureLogin. Without the
 * library this reports itself unavailable and registration goes on without
 * a Play verdict (the server decides what that means: PLATFORM_INTEGRITY).
 * Must not run on the main thread.
 */
object PlayIntegrity {
  private const val PKG = "com.google.android.play.core.integrity"

  fun available() = try {
    Class.forName("$PKG.IntegrityManagerFactory")
    true
  } catch (_: Throwable) {
    false
  }

  /** A token whose nonce is the server's challenge (base64url, as Play requires). */
  fun token(context: Context, nonce: String, cloudProjectNumber: Long): String {
    val manager = Class.forName("$PKG.IntegrityManagerFactory").getMethod("create", Context::class.java).invoke(null, context)
    val requestClass = Class.forName("$PKG.IntegrityTokenRequest")
    val builderClass = Class.forName("$PKG.IntegrityTokenRequest\$Builder")
    var builder = requestClass.getMethod("builder").invoke(null)
    builder = builderClass.getMethod("setNonce", String::class.java).invoke(builder, nonce)
    builder = builderClass.getMethod("setCloudProjectNumber", Long::class.javaPrimitiveType).invoke(builder, cloudProjectNumber)
    val request = builderClass.getMethod("build").invoke(builder)
    val task = Class.forName("$PKG.IntegrityManager").getMethod("requestIntegrityToken", requestClass).invoke(manager, request)
    val taskClass = Class.forName("com.google.android.gms.tasks.Task")
    val response = Class.forName("com.google.android.gms.tasks.Tasks")
      .getMethod("await", taskClass, Long::class.javaPrimitiveType, TimeUnit::class.java)
      .invoke(null, task, 20L, TimeUnit.SECONDS)
    return Class.forName("$PKG.IntegrityTokenResponse").getMethod("token").invoke(response) as String
  }
}
