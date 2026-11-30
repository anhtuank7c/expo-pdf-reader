package expo.modules.pdfreader

import android.security.keystore.SecureKeyImportUnavailableException
import androidx.annotation.RequiresApi
import java.security.KeyFactory
import java.security.PublicKey
import java.security.SecureRandom
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

/**
 * Whether this Keystore can import wrapped keys. Android 9+ offers the call,
 * but phones that came with an older Keymaster (3) make the import key and
 * then refuse every import: that only shows by trying, with a made-up key.
 */
@RequiresApi(28)
internal object KeyImportProbe {
  /**
   * True only if the Keystore itself says it cannot import. Any other failure
   * is not a reason to keep content keys in the app's memory.
   */
  fun unavailable(importKey: PublicKey, import: (ByteArray) -> Unit): Boolean = try {
    import(wrapper(importKey))
    false
  } catch (e: Exception) {
    generateSequence(e as Throwable) { it.cause }.any { it is SecureKeyImportUnavailableException }
  }

  /** A SecureKeyWrapper of a random AES-256 key, as the server makes them (server/src/securekey.js). */
  fun wrapper(importKey: PublicKey): ByteArray {
    val random = SecureRandom()
    val transport = ByteArray(32).also(random::nextBytes)
    val iv = ByteArray(12).also(random::nextBytes)
    // A copy of the key outside the Keystore: encrypting to it is not its work.
    val public = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(importKey.encoded))
    val transportKey = Cipher.getInstance("RSA/ECB/OAEPPadding").run {
      init(Cipher.ENCRYPT_MODE, public, OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT))
      doFinal(transport)
    }
    val sealed = Cipher.getInstance("AES/GCM/NoPadding").run {
      init(Cipher.ENCRYPT_MODE, SecretKeySpec(transport, "AES"), GCMParameterSpec(128, iv))
      updateAAD(DESCRIPTION)
      doFinal(ByteArray(32).also(random::nextBytes))
    }
    return der(
      0x30,
      der(0x02, byteArrayOf(0)) + der(0x04, transportKey) + der(0x04, iv) + DESCRIPTION +
        der(0x04, sealed.copyOf(32)) + der(0x04, sealed.copyOfRange(32, 48)),
    )
  }

  private fun der(tag: Int, body: ByteArray): ByteArray {
    val n = body.size
    val length = when {
      n < 0x80 -> byteArrayOf(n.toByte())
      n < 0x100 -> byteArrayOf(0x81.toByte(), n.toByte())
      else -> byteArrayOf(0x82.toByte(), (n shr 8).toByte(), n.toByte())
    }
    return byteArrayOf(tag.toByte()) + length + body
  }

  /** The server's aesGcmKeyDescription(): AES-256, GCM, no user authentication. */
  private val DESCRIPTION =
    "3034020103302fa1083106020100020101a203020120a30402020100a4053103020120a6053103020101a80402020080bf8377020500"
      .chunked(2).map { it.toInt(16).toByte() }.toByteArray()
}
