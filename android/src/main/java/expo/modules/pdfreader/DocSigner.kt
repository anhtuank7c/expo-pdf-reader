package expo.modules.pdfreader

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.X509Certificate

/**
 * The device's document-signing key, for trusted signing (Phase 2b): one
 * ECDSA P-256 key in the Android Keystore (hardware-backed where the phone
 * has a TEE or StrongBox), used to sign PDFs. It is separate from the device
 * identity keys ([DeviceKeys]): those authenticate requests and unwrap content
 * keys; this one only signs documents.
 *
 * It never leaves the Keystore. Each time a trusted signature is made the app
 * sends a CSR for this key to the server, which — if the account has the
 * `signing` feature — returns a short-lived certificate chained to its CA. The
 * trust is in who signed that certificate (the server), not in this code,
 * which is why the client stays open source.
 */
internal object DocSigner {
  private const val ALIAS = "expo-pdf-reader.docsign"
  private val store: KeyStore by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

  /** Makes the key if it is not there yet. */
  @Synchronized
  fun ensure() {
    if (store.containsAlias(ALIAS)) return
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(java.security.spec.ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
    try {
      generate(spec, strongBox = true)
    } catch (_: Exception) {
      // No StrongBox (most phones), or it does not support this key: the TEE.
      store.deleteEntry(ALIAS)
      generate(spec, strongBox = false)
    }
  }

  private fun generate(spec: KeyGenParameterSpec.Builder, strongBox: Boolean) {
    if (strongBox && android.os.Build.VERSION.SDK_INT >= 28) spec.setIsStrongBoxBacked(true)
    KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply { initialize(spec.build()) }.generateKeyPair()
  }

  private fun privateKey(): PrivateKey {
    ensure()
    return store.getKey(ALIAS, null) as PrivateKey
  }

  /** SHA256withECDSA by the Keystore: the same key the CSR is for. Used by [PdfSigner]. */
  fun identity(chainPem: List<String>): PdfSigner.Identity = PdfSigner.Identity(privateKey(), PdfSigner.parseChain(chainPem))

  /**
   * A PKCS#10 CSR (PEM) for this key: proof to the server that the device
   * holds the private half. The subject is a placeholder — the server sets
   * the real identity (account + device) on the certificate it issues.
   */
  fun csrPem(): String {
    ensure()
    val spki = store.getCertificate(ALIAS).publicKey.encoded // X.509 SubjectPublicKeyInfo
    val subject = Der.seq(Der.set(Der.seq(Der.oid("2.5.4.3"), Der.tlv(Der.UTF8, "expo-pdf-reader signing".toByteArray(Charsets.UTF_8)))))
    // CertificationRequestInfo: version 0, subject, SPKI, [0] IMPLICIT empty attributes.
    val info = Der.seq(Der.integer(0), subject, spki, Der.tlv(0xA0, ByteArray(0)))
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(privateKey())
      update(info)
      sign()
    }
    val csr = Der.seq(
      info,
      Der.seq(Der.oid("1.2.840.10045.4.3.2")), // ecdsa-with-SHA256
      Der.tlv(Der.BIT_STRING, byteArrayOf(0) + signature), // 0 unused bits
    )
    return pem(csr, "CERTIFICATE REQUEST")
  }

  private fun pem(der: ByteArray, label: String): String {
    val b64 = android.util.Base64.encodeToString(der, android.util.Base64.NO_WRAP)
    val lines = b64.chunked(64).joinToString("\n")
    return "-----BEGIN $label-----\n$lines\n-----END $label-----\n"
  }

  /** Forgets the key (a new one is made on the next signature). */
  @Synchronized
  fun reset() {
    if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS)
  }
}
