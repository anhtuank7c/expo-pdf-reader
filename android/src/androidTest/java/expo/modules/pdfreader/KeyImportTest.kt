package expo.modules.pdfreader

import android.security.keystore.SecureKeyImportUnavailableException
import android.util.Base64
import androidx.test.filters.SdkSuppress
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.KeyStoreException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

/** Books' keys go into the Keystore when it can import them, and only then. */
class KeyImportTest {
  private val public by lazy { KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair().public }

  /** An import key that is offered to the server works; this failed on Keymaster 3 (API 28). */
  @Test fun offeredKeyImports() {
    DeviceKeys.generate(null)
    if (DeviceKeys.importPublicKey() == null) return
    val key = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getCertificate("expo-pdf-reader.import").publicKey
    try {
      val book = DeviceKeys.importBookKey("test", Base64.encodeToString(KeyImportProbe.wrapper(key), Base64.NO_WRAP))
      val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, book) }
      val sealed = c.doFinal("page".toByteArray())
      val d = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, book, GCMParameterSpec(128, c.iv)) }
      assertArrayEquals("page".toByteArray(), d.doFinal(sealed))
    } finally {
      DeviceKeys.deleteBookKey("test")
    }
  }

  @Test fun probeLeavesNothing() {
    DeviceKeys.generate(null)
    assertFalse(DeviceKeys.importUnavailable())
    assertFalse(KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.containsAlias("expo-pdf-reader.probe"))
  }

  @Test @SdkSuppress(minSdkVersion = 28) fun onlyTheKeystoreSayingSoCounts() {
    assertTrue(KeyImportProbe.unavailable(public) { throw SecureKeyImportUnavailableException("no") })
    assertTrue(KeyImportProbe.unavailable(public) { throw KeyStoreException(SecureKeyImportUnavailableException("no")) })
    assertFalse(KeyImportProbe.unavailable(public) { throw KeyStoreException("Keystore error code: -1000") })
    assertFalse(KeyImportProbe.unavailable(public) { throw java.security.ProviderException("busy") })
    var tries = 0
    assertFalse(KeyImportProbe.unavailable(public) { tries++ })
    assertEquals(1, tries)
  }
}
