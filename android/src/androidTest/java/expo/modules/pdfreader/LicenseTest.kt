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
  /** The devices registered, by id: their signing keys. Requests are checked as the server does. */
  private val devices = java.util.concurrent.ConcurrentHashMap<String, java.security.PublicKey>()
  private val revoked = java.util.Collections.synchronizedSet(mutableSetOf<String>())
  private val replaces = java.util.Collections.synchronizedList(mutableListOf<String>())
  @Volatile private var onDevices: Pair<Int, String>? = null
  @Volatile private var knowsReplaces = true

  private fun license(): String {
    val l = JSONObject().put("licenseId", "l${++made}").put("bookId", "b").put("expiresAt", System.currentTimeMillis() + 86_400_000)
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(key.private)
      update(LicenseVerifier.canonical(l).toByteArray())
      sign()
    }
    return l.put("signature", Base64.encodeToString(signature, Base64.NO_WRAP)).toString()
  }

  private fun publicKey(b64: String) =
    java.security.KeyFactory.getInstance("EC").generatePublic(java.security.spec.X509EncodedKeySpec(Base64.decode(b64, Base64.DEFAULT)))

  private fun signedBy(key: java.security.PublicKey, method: String, path: String, h: Map<String, String>, body: ByteArray): Boolean {
    val canonical = listOf(method, path, h["x-timestamp"] ?: "", h["x-nonce"] ?: "", h["x-license-id"] ?: "", SecureClient.sha256Hex(body)).joinToString("\n")
    return runCatching {
      Signature.getInstance("SHA256withECDSA").run {
        initVerify(key)
        update(canonical.toByteArray())
        verify(Base64.decode(h["x-signature"], Base64.DEFAULT))
      }
    }.getOrDefault(false)
  }

  private fun answer(method: String, path: String, h: Map<String, String>, body: ByteArray): Pair<Int, String> {
    if (path == "/v1/devices" && method == "POST") {
      val b = JSONObject(String(body))
      // As the server: a device is added with the password again, not a session alone.
      if (b.optString("password") != "p") return 403 to """{"error":"password_required"}"""
      val key = publicKey(b.getString("signKey"))
      if (!signedBy(key, method, path, h, body)) return 401 to "{}"
      onDevices?.let { return it }
      val id = "d${devices.size + 1}"
      devices[id] = key
      val old = b.optString("replaces").takeIf { knowsReplaces && devices.containsKey(it) && it !in revoked }
      old?.let { replaces += it; revoked += it }
      return 201 to (if (knowsReplaces) """{"deviceId":"$id","replaced":${old != null}}""" else """{"deviceId":"$id"}""")
    }
    if (h["x-signature"] != null) {
      val id = h["x-device-id"] ?: ""
      val key = devices[id]
      if (key == null || id in revoked || !signedBy(key, method, path, h, body)) return 401 to "{}"
    }
    if (method == "DELETE" && path.startsWith("/v1/devices/")) {
      revoked += path.substringAfterLast("/")
      return 204 to ""
    }
    return answer(path)
  }

  private fun answer(path: String): Pair<Int, String> = when {
    path.endsWith("/check") -> onCheck
    path.endsWith("/license") -> onLicense ?: (200 to license())
    path == "/v1/auth/login" -> onLogin
    path == "/v1/books" -> onBooks
    path == "/v1/auth/device" -> 200 to """{"token":"t"}"""
    path == "/v1/attestation/challenge" -> 200 to """{"challenge":"AAAA","mode":"off","platform":"off"}"""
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
          val request = line().split(" ")
          val path = request.getOrNull(1) ?: return@use
          val headers = HashMap<String, String>()
          while (true) {
            val h = line()
            if (h.isEmpty()) break
            headers[h.substringBefore(":").trim().lowercase()] = h.substringAfter(":").trim()
          }
          val sent = ByteArray(headers["content-length"]?.toInt() ?: 0) { input.read().toByte() }
          asked += "${request[0]} $path"
          val (status, body) = answer(request[0], path, headers, sent)
          it.getOutputStream().write("HTTP/1.1 $status X\r\nContent-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n$body".toByteArray())
        }
      } catch (_: java.io.IOException) {
      }
    }
  }

  private fun forgetKeys() {
    DeviceKeys.reset("")
    DeviceKeys.reset("2")
  }

  @Before fun open() {
    files.deleteRecursively()
    forgetKeys()
    Thread { serve() }.apply { isDaemon = true }.start()
    client = SecureClient("http://127.0.0.1:${socket.localPort}", files)
    client.login("a@example.test", "p")
    assertEquals("l1", client.license("b").getString("licenseId"))
    assertEquals("d1", client.deviceId)
  }

  @After fun close() {
    socket.close()
    files.deleteRecursively()
    forgetKeys()
  }

  private fun stored() = files.walk().any { it.name.startsWith("license-u") && it.name.endsWith("-b.json") }
  private fun asksForOne() = asked.count { it.endsWith("/license") }

  /** Down, behind a proxy that is, or behind a page to sign in to the Wi-Fi: as without a network. */
  @Test fun aLicenseKeyShippedWithTheAppIsTheOnlyOneTrusted() {
    val other = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val server = "http://127.0.0.1:${socket.localPort}"
    val refused = runCatching { SecureClient(server, files, licenseKey = Base64.encodeToString(other.public.encoded, Base64.NO_WRAP)).login("a@example.test", "p") }
    assertTrue(refused.exceptionOrNull()?.message.orEmpty(), refused.exceptionOrNull()?.message.orEmpty().contains("not the one this app trusts"))
    SecureClient(server, files, licenseKey = Base64.encodeToString(key.public.encoded, Base64.NO_WRAP)).login("a@example.test", "p")
  }

  @Test fun pinnedKeysNeedHttps() {
    assertTrue(runCatching { SecureClient("http://127.0.0.1:${socket.localPort}", files, pins = setOf("AAAA")) }.isFailure)
  }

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

  /** On a shared phone: the next person to sign in does not read with the first one's license. */
  @Test fun anotherUserDoesNotReadWithTheLicenseOfTheFirst() {
    client.login("b@example.test", "p")
    socket.close()
    assertTrue(runCatching { client.license("b") }.isFailure)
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

  /** Taking new keys at sign-in fails: the device keeps its keys, its id and its licenses. */
  @Test fun aFailedRegistrationLeavesTheDeviceAsItWas() {
    for (refusal in listOf(503 to "{}", 409 to """{"error":"too_many_devices"}""", 403 to """{"error":"device_not_trusted"}""", 400 to "{}")) {
      registeredLongAgo()
      onDevices = refusal
      assertTrue("$refusal", runCatching { signIn() }.isFailure)
      assertTrue("$refusal", stored())
      assertEquals("$refusal", "d1", client.deviceId)
      // The stored license, checked with requests signed by the keys of before.
      onDevices = null
      assertEquals("$refusal", "l1", client.license("b").getString("licenseId"))
    }
    assertEquals(1, devices.size)
  }

  /** Revoked on the server: no new keys without the password; the reader signs in again, and the device registers anew. */
  @Test fun aRevokedDeviceSignsInAgain() {
    revoked += "d1"
    val registrations = asked.count { it == "POST /v1/devices" }
    val e = runCatching { client.license("b") }.exceptionOrNull() as SecureClient.HttpError
    assertEquals(401, e.status)
    assertEquals(registrations, asked.count { it == "POST /v1/devices" })
    assertEquals(null, client.deviceId)
    assertEquals(1, devices.size)
    val c = signIn()
    assertEquals("d2", c.deviceId)
    assertEquals("l2", c.license("b").getString("licenseId"))
  }

  /** A wrong password is refused by the server when a device is added. */
  @Test fun aDeviceIsNotAddedWithAWrongPassword() {
    registeredLongAgo()
    val c = SecureClient("http://127.0.0.1:${socket.localPort}", files)
    assertTrue(runCatching { c.login("a@example.test", "wrong") }.isFailure)
    assertEquals(1, devices.size)
  }

  /** Registered before keys were attested (version 2): new keys at sign-in, in place of the device. */
  private fun registeredLongAgo() {
    val device = files.walk().first { it.name == "device.json" }
    device.writeText(JSONObject(device.readText()).put("v", 2).toString())
  }

  @Test fun aRegistrationReplacesTheDevice() {
    registeredLongAgo()
    val c = signIn()
    assertEquals("d2", c.deviceId)
    assertEquals(listOf("d1"), replaces)
    assertTrue(asked.none { it.startsWith("DELETE") })
    // Its content key was wrapped to the previous keys.
    assertFalse(stored())
    assertEquals("l2", c.license("b").getString("licenseId"))
    // The new keys sign, also once the app starts again; the previous ones are gone.
    assertEquals("l2", signIn().license("b").getString("licenseId"))
    assertTrue(runCatching { DeviceKeys.signPublicKey(DeviceKeys.other()) }.isFailure)
  }

  /** A server of before, without `replaces`: the previous registration is revoked once the new one is in. */
  @Test fun aServerWithoutReplaces() {
    knowsReplaces = false
    registeredLongAgo()
    signIn()
    val i = asked.lastIndexOf("POST /v1/devices")
    assertTrue(i >= 0 && asked.indexOf("DELETE /v1/devices/d1") > i)
    assertTrue("d1" in revoked)
  }

  @Test fun tamperingIsRefused() {
    onCheck = 403 to """{"error":"tampering_detected","flags":["debugger"]}"""
    assertEquals(403, (runCatching { client.license("b") }.exceptionOrNull() as SecureClient.HttpError).status)
  }
}
