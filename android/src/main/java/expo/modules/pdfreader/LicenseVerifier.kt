package expo.modules.pdfreader

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/**
 * Checks the server's signature on a license (server/src/licenses.js):
 * ECDSA P-256, SHA-256, over the license as canonical JSON (keys sorted, no
 * spaces, strings escaped like JavaScript's JSON.stringify), without its
 * `signature` field. A license edited on the phone (a later expiry, more
 * rights) fails, also offline.
 */
class LicenseVerifier(publicKeyBase64: String) {
  private val key = KeyFactory.getInstance("EC")
    .generatePublic(X509EncodedKeySpec(Base64.decode(publicKeyBase64, Base64.DEFAULT)))

  fun verify(license: JSONObject): Boolean {
    val signature = license.optString("signature", "")
    if (signature.isEmpty()) return false
    val document = JSONObject(license.toString()).apply { remove("signature") }
    return try {
      Signature.getInstance("SHA256withECDSA").run {
        initVerify(key)
        update(canonical(document).toByteArray(Charsets.UTF_8))
        verify(Base64.decode(signature, Base64.DEFAULT))
      }
    } catch (_: Exception) {
      false
    }
  }

  companion object {
    fun canonical(value: Any?): String = when (value) {
      null, JSONObject.NULL -> "null"
      is JSONObject -> value.keys().asSequence().toList().sorted()
        .joinToString(",", "{", "}") { "${quote(it)}:${canonical(value.get(it))}" }
      is JSONArray -> (0 until value.length()).joinToString(",", "[", "]") { canonical(value.get(it)) }
      is String -> quote(value)
      is Boolean -> value.toString()
      is Int, is Long -> value.toString()
      is Number -> {
        // Integral values only in licenses; written like JavaScript would.
        val d = value.toDouble()
        if (d == Math.floor(d) && !d.isInfinite()) d.toLong().toString() else d.toString()
      }
      else -> quote(value.toString())
    }

    /** JSON.stringify's escaping: quotes, backslash, control characters; nothing else. */
    private fun quote(s: String): String {
      val sb = StringBuilder(s.length + 2).append('"')
      for (c in s) {
        when (c) {
          '"' -> sb.append("\\\"")
          '\\' -> sb.append("\\\\")
          '\b' -> sb.append("\\b")
          '\u000C' -> sb.append("\\f")
          '\n' -> sb.append("\\n")
          '\r' -> sb.append("\\r")
          '\t' -> sb.append("\\t")
          else -> if (c < ' ') sb.append(String.format("\\u%04x", c.code)) else sb.append(c)
        }
      }
      return sb.append('"').toString()
    }
  }
}
