package expo.modules.pdfreader

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.MGF1ParameterSpec
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

/**
 * The device's two keys, generated in the Android Keystore (hardware-backed
 * on phones with a TEE or StrongBox). The private halves cannot be exported:
 * an attacker who copies the app's files or steals a session token still
 * cannot sign requests or unwrap content keys.
 */
internal object DeviceKeys {
  private const val SIGN = "expo-pdf-reader.sign"
  private const val WRAP = "expo-pdf-reader.wrap"
  /** Android 9+: unwraps books' content keys inside the Keystore (secure key import). */
  private const val IMPORT = "expo-pdf-reader.import"
  private const val BOOK = "expo-pdf-reader.book."
  private const val PROBE = "expo-pdf-reader.probe"
  private val store: KeyStore by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

  /** Keys without attestation, if missing (servers with ATTESTATION=off). */
  @Synchronized
  fun ensure() {
    if (!store.containsAlias(SIGN) || !store.containsAlias(WRAP)) generate(null)
  }

  /**
   * New keys. With a challenge from the server, the Keystore also returns a
   * certificate chain proving that each key lives in secure hardware, for
   * this app, on a locked and verified device ([chain]). StrongBox (a
   * separate security chip) is used when the phone has one, else the TEE.
   */
  @Synchronized
  fun generate(challenge: ByteArray?) {
    reset()
    generatePair(KeyProperties.KEY_ALGORITHM_EC, challenge) { alias ->
      KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
    }
    generatePair(KeyProperties.KEY_ALGORITHM_RSA, challenge) { alias ->
      KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_DECRYPT)
        .setKeySize(2048)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
        .setDigests(KeyProperties.DIGEST_SHA1, KeyProperties.DIGEST_SHA256)
    }
    if (android.os.Build.VERSION.SDK_INT >= 28) {
      try {
        generatePair(KeyProperties.KEY_ALGORITHM_RSA, challenge, IMPORT) { alias ->
          KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_WRAP_KEY)
            .setKeySize(2048)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
            .setDigests(KeyProperties.DIGEST_SHA256)
        }
      } catch (_: Exception) {
        // This Keystore cannot import keys: content keys are unwrapped in memory.
        store.deleteEntry(IMPORT)
      }
      // Made, but of no use: the same, rather than books that never open.
      if (importUnavailable()) store.deleteEntry(IMPORT)
    }
  }

  /** There is an import key, and the Keystore refuses to import with it ([KeyImportProbe]). */
  @Synchronized
  fun importUnavailable(): Boolean {
    if (android.os.Build.VERSION.SDK_INT < 28) return false
    val key = store.getCertificate(IMPORT)?.publicKey ?: return false
    return try {
      KeyImportProbe.unavailable(key) { importEntry(PROBE, it) }
    } finally {
      if (store.containsAlias(PROBE)) store.deleteEntry(PROBE)
    }
  }

  private fun generatePair(
    algorithm: String,
    challenge: ByteArray?,
    alias: String = if (algorithm == KeyProperties.KEY_ALGORITHM_EC) SIGN else WRAP,
    spec: (String) -> KeyGenParameterSpec.Builder,
  ) {
    fun attempt(strongBox: Boolean) {
      val b = spec(alias)
      if (challenge != null) b.setAttestationChallenge(challenge)
      if (strongBox && android.os.Build.VERSION.SDK_INT >= 28) b.setIsStrongBoxBacked(true)
      KeyPairGenerator.getInstance(algorithm, "AndroidKeyStore").apply { initialize(b.build()) }.generateKeyPair()
    }
    try {
      attempt(strongBox = true)
    } catch (_: Exception) {
      // No StrongBox (most phones), or it does not support this key: the TEE.
      store.deleteEntry(alias)
      attempt(strongBox = false)
    }
  }

  /** The attestation chain of a key, leaf first, base64 DER. */
  fun chain(sign: Boolean): List<String> =
    store.getCertificateChain(if (sign) SIGN else WRAP)?.map { b64(it.encoded) } ?: emptyList()

  /** The import key and its chain, if this Keystore can import keys. */
  fun importPublicKey(): String? = store.getCertificate(IMPORT)?.publicKey?.encoded?.let { b64(it) }
  fun importChain(): List<String> = store.getCertificateChain(IMPORT)?.map { b64(it.encoded) } ?: emptyList()

  /**
   * Puts a book's content key into the Keystore from the server's
   * SecureKeyWrapper and returns a handle to it. The key material is only
   * ever unwrapped inside the Keystore: the app can use the key to decrypt,
   * never read it.
   */
  @Synchronized
  fun importBookKey(bookId: String, secureKey: String): javax.crypto.SecretKey {
    // Importing again replaces the key, and the one an open reader holds stops working.
    imported[bookId]?.let { (from, key) -> if (from == secureKey && store.containsAlias(BOOK + bookId)) return key }
    importEntry(BOOK + bookId, android.util.Base64.decode(secureKey, android.util.Base64.DEFAULT))
    return (store.getKey(BOOK + bookId, null) as javax.crypto.SecretKey).also { imported[bookId] = secureKey to it }
  }

  @androidx.annotation.RequiresApi(28)
  private fun importEntry(alias: String, wrapper: ByteArray) {
    // Despite its type, AndroidKeyStoreSpi reads the OAEP digest from a
    // KeyGenParameterSpec here (it casts to it); MGF1 stays SHA-1 before
    // Android 14, which is what the server encodes.
    val spec = KeyGenParameterSpec.Builder(IMPORT, KeyProperties.PURPOSE_WRAP_KEY)
      .setDigests(KeyProperties.DIGEST_SHA256)
      .build()
    store.setEntry(
      alias,
      android.security.keystore.WrappedKeyEntry(wrapper, IMPORT, "RSA/ECB/OAEPPadding", spec),
      null,
    )
  }

  /** The keys imported since the app started, and what each was imported from. */
  private val imported = HashMap<String, Pair<String, javax.crypto.SecretKey>>()

  @Synchronized
  fun deleteBookKey(bookId: String) {
    imported.remove(bookId)
    if (store.containsAlias(BOOK + bookId)) store.deleteEntry(BOOK + bookId)
  }

  /** X.509 SubjectPublicKeyInfo, base64: what the server's /v1/devices expects. */
  fun signPublicKey(): String = b64(store.getCertificate(SIGN).publicKey.encoded)
  fun wrapPublicKey(): String = b64(store.getCertificate(WRAP).publicKey.encoded)

  /** SHA256withECDSA, DER encoded, by the Keystore. */
  fun sign(message: ByteArray): ByteArray = Signature.getInstance("SHA256withECDSA").run {
    initSign(store.getKey(SIGN, null) as PrivateKey)
    update(message)
    sign()
  }

  /** RSA-OAEP with SHA-1 and MGF1-SHA-1, as the server wraps content keys. */
  fun unwrap(wrapped: ByteArray): ByteArray = Cipher.getInstance("RSA/ECB/OAEPPadding").run {
    init(
      Cipher.DECRYPT_MODE,
      store.getKey(WRAP, null) as PrivateKey,
      OAEPParameterSpec("SHA-1", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT),
    )
    doFinal(wrapped)
  }

  /** Forgets the keys: the server then needs a new device registration. */
  @Synchronized
  fun reset() {
    store.deleteEntry(SIGN)
    store.deleteEntry(WRAP)
    store.deleteEntry(IMPORT)
  }

  private fun b64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
}
