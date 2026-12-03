package expo.modules.pdfreader

import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.IOException
import java.net.URL
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLException

/** TLS with pinned keys, against a real server (skipped without a network). */
class PinningTest {
  private val url = URL("https://www.google.com/")

  private fun status(pins: Set<String>): Int = (url.openConnection() as HttpsURLConnection).run {
    sslSocketFactory = Pinning.socketFactory(url.host, pins)
    instanceFollowRedirects = false
    try { responseCode } finally { disconnect() }
  }

  @Test fun onlyAPinnedKeyIsTrusted() {
    // The chain the server sends: its certificate and an intermediate.
    val sent = try {
      (url.openConnection() as HttpsURLConnection).run { connect(); serverCertificates.map { it as X509Certificate }.also { disconnect() } }
    } catch (e: IOException) {
      assumeTrue("no network: $e", false)
      return
    }
    assertTrue(status(setOf(Pinning.pin(sent.last()))) in 200..499)
    assertTrue(status(setOf("AAAA", Pinning.pin(sent.first()))) in 200..499)
    assertThrows(SSLException::class.java) { status(setOf("AAAA")) }
  }
}
