package expo.modules.pdfreader

import android.net.http.X509TrustManagerExtensions
import android.util.Base64
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/**
 * TLS to the book server that also needs one of the pinned keys: a pin is the
 * base64 SHA-256 of a certificate's SubjectPublicKeyInfo (as in HPKP,
 * `openssl x509 -pubkey | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`),
 * of the server's certificate, an intermediate or the root. The chain is
 * first checked by the system as always (roots, dates, host name), so a pin
 * only narrows what is trusted: a certificate from another CA, or one a user
 * or a company installed on the phone, is refused.
 */
internal object Pinning {
  fun pin(cert: X509Certificate): String =
    Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded), Base64.NO_WRAP)

  /** One of the pins is in the chain. */
  fun matches(chain: List<X509Certificate>, pins: Set<String>): Boolean = chain.any { pin(it) in pins }

  fun socketFactory(host: String, pins: Set<String>): SSLSocketFactory {
    require(pins.isNotEmpty())
    val system = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
      .apply { init(null as KeyStore?) }
      .trustManagers.filterIsInstance<X509TrustManager>().first()
    val extensions = X509TrustManagerExtensions(system)
    val pinned = object : X509TrustManager {
      override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = system.checkClientTrusted(chain, authType)

      override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        // The chain the system built up to its root, not only what the server sent.
        val trusted = extensions.checkServerTrusted(chain, authType, host)
        if (!matches(trusted, pins)) throw CertificateException("The book server's certificate has none of the pinned keys")
      }

      override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
    }
    return SSLContext.getInstance("TLS").apply { init(null, arrayOf(pinned), null) }.socketFactory
  }
}
