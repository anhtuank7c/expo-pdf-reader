package expo.modules.pdfreader

import android.util.Base64
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.net.ServerSocket
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/** Whether a stored license, still good, survives what the server answers. The server is made up. */
class LicenseTest {
  private val files = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "license-test")
  private val key = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
  private val socket = ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"))
  private var made = 0
  private val asked = java.util.Collections.synchronizedList(mutableListOf<String>())
  @Volatile private var onCheck = 200 to """{"status":"active"}"""
  @Volatile private var onLicense: Pair<Int, String>? = null
  @Volatile private var onLogin = 200 to """{"token":"t"}"""
  @Volatile private var onBooks = 200 to """[{"id":"b","title":"B","fileSize":1,"chunkCount":1}]"""
  private lateinit var client: SecureClient

  private fun license(): String {
    val l = JSONObject().put("licenseId", "l${++made}").put("bookId", "b").put("expiresAt", System.currentTimeMillis() + 86_400_000)
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(key.private)
      update(LicenseVerifier.canonical(l).toByteArray())
      sign()
    }
    return l.put("signature", Base64.encodeToString(signature, Base64.NO_WRAP)).toString()
  }

  private fun answer(path: String): Pair<Int, String> = when {
    path.endsWith("/check") -> onCheck
    path.endsWith("/license") -> onLicense ?: (200 to license())
    path == "/v1/auth/login" -> onLogin
    path == "/v1/books" -> onBooks
    path == "/v1/auth/device" -> 401 to "{}"
    path == "/v1/attestation/challenge" -> 200 to """{"challenge":"AAAA","mode":"off","platform":"off"}"""
    path == "/v1/devices" -> 201 to """{"deviceId":"d"}"""
    path == "/v1/license-key" -> 200 to """{"publicKey":"${Base64.encodeToString(key.public.encoded, Base64.NO_WRAP)}"}"""
    else -> 404 to "{}"
  }

  private fun serve() {
    while (true) {
      val s = try { socket.accept() } catch (_: java.io.IOException) { return }
      try {
        s.use {
          val input = it.getInputStream().buffered()
          fun line(): String {
            val b = StringBuilder()
            while (true) { val c = input.read(); if (c < 0 || c == 10) return b.toString().trim(); b.append(c.toChar()) }
          }
          val path = line().split(" ").getOrNull(1) ?: return@use
          var length = 0
          while (true) {
            val h = line()
            if (h.isEmpty()) break
            if (h.startsWith("Content-Length:", ignoreCase = true)) length = h.substringAfter(":").trim().toInt()
          }
          repeat(length) { input.read() }
          asked += path
          val (status, body) = answer(path)
          it.getOutputStream().write("HTTP/1.1 $status X\r\nContent-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n$body".toByteArray())
        }
      } catch (_: java.io.IOException) {
      }
    }
  }

  @Before fun open() {
    files.deleteRecursively()
    DeviceKeys.reset()
    Thread { serve() }.apply { isDaemon = true }.start()
    client = SecureClient("http://127.0.0.1:${socket.localPort}", files)
    client.login("a@example.test", "p")
    assertEquals("l1", client.license("b").getString("licenseId"))
  }

  @After fun close() {
    socket.close()
    files.deleteRecursively()
    DeviceKeys.reset()
  }

  private fun stored() = files.walk().any { it.name == "license-b.json" }
  private fun asksForOne() = asked.count { it.endsWith("/license") }

  /** Down, behind a proxy that is, or behind a page to sign in to the Wi-Fi: as without a network. */
  @Test fun aServerInTroubleLeavesTheLicense() {
    onLicense = 503 to "{}"
    for (bad in listOf(500 to "{}", 502 to "<html>", 503 to "", 504 to "{}", 429 to "{}", 408 to "", 200 to "<html>", 200 to "{}")) {
      onCheck = bad
      assertEquals("l1", client.license("b").getString("licenseId"))
      assertTrue("$bad", stored())
    }
    assertEquals(1, asksForOne())
    onCheck = 200 to """{"status":"active"}"""
    assertEquals("l1", client.license("b").getString("licenseId"))
  }

  @Test fun withoutTheServerTheLicenseIsGood() {
    socket.close()
    assertEquals("l1", client.license("b").getString("licenseId"))
  }

  @Test fun whatTheServerEndedIsNotKept() {
    for (status in listOf("revoked", "expired")) {
      client.license("b")
      onCheck = 200 to """{"status":"$status"}"""
      onLicense = 503 to "{}"
      val e = runCatching { client.license("b") }.exceptionOrNull()
      assertEquals(503, (e as SecureClient.HttpError).status)
      assertFalse(status, stored())
      onCheck = 200 to """{"status":"active"}"""
      onLicense = null
    }
  }

  /** Unknown to the server, whose data was reset: a new one is asked for, and takes its place. */
  @Test fun anUnknownLicenseIsReplaced() {
    onCheck = 404 to "Not Found"
    assertEquals("l2", client.license("b").getString("licenseId"))
    onCheck = 200 to """{"status":"active"}"""
    assertEquals("l2", client.license("b").getString("licenseId"))
  }

  @Test fun anUnknownLicenseIsNotUsed() {
    onCheck = 404 to "Not Found"
    onLicense = 404 to "{}"
    assertEquals(404, (runCatching { client.license("b") }.exceptionOrNull() as SecureClient.HttpError).status)
  }

  private fun signIn(email: String = "a@example.test", password: String = "p") =
    SecureClient("http://127.0.0.1:${socket.localPort}", files).apply { login(email, password) }

  /** Closed and opened again without the server: the books read before open, with the password of the last time. */
  @Test fun offlineTheLastUserSignsInAndReads() {
    assertEquals(1, client.books().length())
    assertFalse(client.offline)
    socket.close()
    val c = signIn()
    assertTrue(c.offline)
    assertEquals("l1", c.license("b").getString("licenseId"))
    assertEquals("b", c.books().getJSONObject(0).getString("id"))
  }

  @Test fun aServerInTroubleIsAsOffline() {
    client.books()
    onLogin = 503 to "<html>"
    onBooks = 502 to ""
    val c = signIn()
    assertTrue(c.offline)
    assertEquals("b", c.books().getJSONObject(0).getString("id"))
  }

  @Test fun offlineNoOneElseSignsIn() {
    client.books()
    socket.close()
    for ((email, password) in listOf("a@example.test" to "wrong", "b@example.test" to "p", "a@example.test" to "")) {
      assertTrue("$email $password", runCatching { signIn(email, password) }.exceptionOrNull() is java.io.IOException)
    }
    // The same address, written otherwise, is the same user.
    assertTrue(signIn(" A@Example.test ").offline)
  }

  /** Allowed by the server, so also here. */
  @Test fun anEmptyPassword() {
    val c = signIn(password = "")
    assertFalse(c.offline)
    socket.close()
    assertTrue(signIn(password = "").offline)
    assertTrue(runCatching { signIn() }.exceptionOrNull() is java.io.IOException)
  }

  @Test fun aRefusalIsNotOffline() {
    onLogin = 401 to """{"error":"unauthorized"}"""
    assertEquals(401, (runCatching { signIn() }.exceptionOrNull() as SecureClient.HttpError).status)
  }

  /** Back online: the new list, kept for the next time. */
  @Test fun onlineAgainAfterOffline() {
    onLogin = 503 to ""
    val c = signIn()
    assertTrue(c.offline)
    onBooks = 200 to """[{"id":"b2","title":"B2","fileSize":1,"chunkCount":1}]"""
    assertEquals("b2", c.books().getJSONObject(0).getString("id"))
    onBooks = 503 to ""
    assertEquals("b2", c.books().getJSONObject(0).getString("id"))
  }

  @Test fun tamperingIsRefused() {
    onCheck = 403 to """{"error":"tampering_detected","flags":["debugger"]}"""
    assertEquals(403, (runCatching { client.license("b") }.exceptionOrNull() as SecureClient.HttpError).status)
  }
}
