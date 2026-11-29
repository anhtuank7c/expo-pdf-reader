package expo.modules.pdfreader

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Signatures drawn once and kept, to put on pages. A signature can be misused,
 * so they stay on this phone: encrypted with a key of the Android Keystore, in
 * a file that backups skip, and never synced with the annotations.
 *
 * Strokes are x, y pairs from 0 to 1 over the signature's own box; `aspect` is
 * the box's height over its width, `pen` the pen's width over the box's.
 */
class SignatureStore(context: Context) {
  private val file = File(context.noBackupFilesDir, "signatures.bin")

  private fun key(): SecretKey {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(
        KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build(),
      )
      generateKey()
    }
  }

  private fun read(): JSONArray {
    if (!file.exists()) return JSONArray()
    val b = file.readBytes()
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12))
    return JSONArray(String(c.doFinal(b, 12, b.size - 12)))
  }

  private fun write(a: JSONArray) {
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, key())
    val part = File(file.path + ".part")
    part.writeBytes(c.iv + c.doFinal(a.toString().toByteArray()))
    check(part.renameTo(file)) { "Could not save the signature" }
  }

  fun list(): List<Map<String, Any?>> = synchronized(LOCK) {
    val a = read()
    (0 until a.length()).map { AnnotationStore.jsonToMap(a.getJSONObject(it)) }
  }

  fun save(m: Map<String, Any?>): Map<String, Any?> = synchronized(LOCK) {
    val all = read()
    require(all.length() < 20) { "20 signatures at most: delete one first" }
    val strokes = SignaturePad.readStrokes(m).map { s -> JSONArray(s.map { it.toDouble() }) }
    require(strokes.isNotEmpty()) { "Nothing drawn" }
    val o = JSONObject()
      .put("id", UUID.randomUUID().toString())
      .put("color", m["color"] as? String ?: "#0D47A1")
      .put("aspect", (m["aspect"] as Number).toDouble())
      .put("pen", (m["pen"] as Number).toDouble())
      .put("strokes", JSONArray(strokes))
      .put("createdAt", System.currentTimeMillis().toDouble())
    write(JSONArray().apply { put(o); for (i in 0 until all.length()) put(all.get(i)) })
    AnnotationStore.jsonToMap(o)
  }

  fun remove(id: String) = synchronized(LOCK) {
    val all = read()
    write(JSONArray().apply { for (i in 0 until all.length()) if (all.getJSONObject(i).getString("id") != id) put(all.get(i)) })
  }

  private companion object {
    const val ALIAS = "expo.pdfreader.signatures"
    val LOCK = Any()
  }
}
