package expo.modules.pdfreader

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Client of the sample book server (server/README.md): session, device
 * registration, licenses and signed chunk requests.
 *
 * Kept on disk, in the app's private files: the device id per server, and
 * the licenses (with the content key still wrapped to the Keystore key), so
 * a cached book opens offline until its license expires.
 */
class SecureClient(
  private val server: String,
  private val filesDir: File,
  /** Keys the server's TLS certificate chain must have one of ([Pinning]); none: the system's trust alone. */
  pins: Set<String> = emptySet(),
  /** The key that signs licenses, shipped with the app: then not learned from the server on first use. */
  private val licenseKey: String? = null,
) {
  class HttpError(val status: Int, message: String) : Exception(message)

  private val tls = pins.takeIf { it.isNotEmpty() }?.let {
    val url = URL(server)
    require(url.protocol == "https") { "Pinned keys need an https server" }
    Pinning.socketFactory(url.host, it)
  }

  private val dir = File(filesDir, "expo-pdf-reader/${sha256Hex(server.toByteArray()).take(16)}").apply { mkdirs() }
  private val deviceFile = File(dir, "device.json")
  private var token: String? = null
  /** Tampering signals sent with license requests (IntegrityCheck), set by the module. */
  @Volatile var integrity: () -> JSONObject = { JSONObject() }
  /**
   * Play Integrity at registration, when the server asks for it: returns a
   * token for a nonce, or throws (set by the module when the app gave a
   * Cloud project number).
   */
  @Volatile var playIntegrity: ((nonce: String) -> String)? = null
  /** Server clock minus ours, from the Date header: signatures carry the server's time. */
  @Volatile private var clockSkewMs = 0L
  var deviceId: String? = deviceFile.takeIf { it.exists() }?.let { JSONObject(it.readText()).optString("deviceId") }
    private set
  /** Which of [DeviceKeys]' two sets is in use: one for every server, as the keys are. */
  private val keysFile = File(filesDir, "expo-pdf-reader/keys.txt")

  init {
    DeviceKeys.slot = keysFile.takeIf { it.exists() }?.readText()?.trim() ?: ""
  }

  class Response(val status: Int, val body: ByteArray, val retryAfterSeconds: Int? = null) {
    fun json() = JSONObject(String(body))
    fun array() = JSONArray(String(body))
  }

  /**
   * One request. A 401 on a signed-in call (the session expired, or the
   * server restarted) gets a new session from the device key and is sent again.
   */
  fun request(
    method: String,
    path: String,
    json: JSONObject? = null,
    signed: Boolean = false,
    licenseId: String? = null,
    keys: String? = null,
  ): Response {
    val r = send(method, path, json, signed, licenseId, keys)
    if (r.status == 401 && deviceId != null && !path.startsWith("/v1/auth/") && renewSession()) {
      return send(method, path, json, signed, licenseId, keys)
    }
    return r
  }

  /** A new session signed by the device key: no password needed. */
  @Synchronized
  private fun renewSession(): Boolean {
    val r = send("POST", "/v1/auth/device", signed = true)
    if (r.status != 200) return false
    token = r.json().getString("token")
    return true
  }

  private fun send(
    method: String,
    path: String,
    json: JSONObject? = null,
    signed: Boolean = false,
    licenseId: String? = null,
    keys: String? = null,
  ): Response {
    val body = json?.toString()?.toByteArray()
    val c = (URL(server + path).openConnection() as HttpURLConnection).apply {
      if (tls != null) (this as HttpsURLConnection).sslSocketFactory = tls
      // A signed request is for one URL: no redirect to another host.
      instanceFollowRedirects = false
      requestMethod = method
      connectTimeout = 15_000
      // The AI assistant answers after the model has read the pages.
      readTimeout = if (path.startsWith("/v1/ai/")) 180_000 else 30_000
      token?.let { setRequestProperty("Authorization", "Bearer $it") }
      if (body != null) {
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
      }
      if (signed) signHeaders(method, path, body, licenseId, keys).forEach { (k, v) -> setRequestProperty(k, v) }
    }
    body?.let { b -> c.outputStream.use { it.write(b) } }
    val status = c.responseCode
    c.getHeaderFieldDate("Date", 0L).takeIf { it > 0 }?.let { clockSkewMs = it - System.currentTimeMillis() }
    val bytes = (if (status < 400) c.inputStream else c.errorStream)?.use { it.readBytes() } ?: ByteArray(0)
    val retryAfter = c.getHeaderField("Retry-After")?.toIntOrNull()
    c.disconnect()
    return Response(status, bytes, retryAfter)
  }

  /** `keys`: the set of keys being registered, not the device's. */
  private fun signHeaders(method: String, path: String, body: ByteArray?, licenseId: String?, keys: String?): Map<String, String> {
    val timestamp = System.currentTimeMillis() + clockSkewMs
    val nonce = ByteArray(16).also { random.nextBytes(it) }
      .let { Base64.encodeToString(it, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP) }
    val canonical = listOf(method, path, timestamp.toString(), nonce, licenseId ?: "", sha256Hex(body ?: ByteArray(0)))
      .joinToString("\n")
    val signature = Base64.encodeToString(DeviceKeys.sign(canonical.toByteArray(), keys ?: DeviceKeys.slot), Base64.NO_WRAP)
    return buildMap {
      if (keys == null) deviceId?.let { put("X-Device-Id", it) }
      licenseId?.let { put("X-License-Id", it) }
      put("X-Timestamp", timestamp.toString())
      put("X-Nonce", nonce)
      put("X-Signature", signature)
    }
  }

  private fun check(r: Response, what: String): Response {
    // The server holds off password guesses (login, adding a device) for a while.
    if (r.status == 429 && runCatching { r.json().optString("error") }.getOrNull() == "too_many_attempts") {
      val minutes = ((r.retryAfterSeconds ?: 60) + 59) / 60
      throw HttpError(429, "Too many wrong passwords: try again in $minutes min")
    }
    if (r.status >= 400) throw HttpError(r.status, "$what: HTTP ${r.status} ${String(r.body).take(200)}")
    return r
  }

  /** Logs in, and registers this device the first time (keys made in the Keystore). */
  /** The server, and who is signed in (a hash of the email): keys the annotation sync state. */
  val serverUrl get() = server
  @Volatile var userKey = ""
    private set

  fun login(email: String, password: String) {
    val user = sha256Hex(email.trim().lowercase().toByteArray()).take(16)
    val answer = try {
      request("POST", "/v1/auth/login", JSONObject().put("email", email).put("password", password))
    } catch (e: java.io.IOException) {
      if (signedInBefore(user, password)) return goOffline(user)
      throw e
    }
    // No answer from the book server itself: as without a network.
    if ((answer.status >= 500 || answer.status == 408 || answer.status == 429) && signedInBefore(user, password)) return goOffline(user)
    userKey = user
    offline = false
    val r = check(answer, "login")
    token = r.json().getString("token")
    // A device registered before the server checked attestation registers
    // again, once, with attested keys.
    val attested = deviceFile.takeIf { it.exists() }?.let { JSONObject(it.readText()).optInt("v") >= 3 } == true
    if (deviceId == null || !attested) register(password) else {
      DeviceKeys.ensure()
      // Registered with an import key before the key was tried: if it is of no
      // use, no book opens on this device until it registers without one.
      val device = JSONObject(deviceFile.readText())
      if (!device.optBoolean("importTried")) {
        if (DeviceKeys.importUnavailable()) register(password) else deviceFile.writeText(device.put("importTried", true).toString())
      }
    }
    loadLicenseKey()
    remember(user, password)
  }

  /**
   * Signed in without the server: what this device keeps is read as before,
   * until each license expires. The session comes once the server answers,
   * from the device key ([request]).
   */
  var offline = false
    private set

  private fun goOffline(user: String) {
    userKey = user
    offline = true
  }

  /* --- offline sign-in -------------------------------------------------------------
     The last user who signed in on this device, and a slow hash of the
     password (PBKDF2): checked when the server cannot be reached. Not the
     password. */
  private val loginFile = File(dir, "login.json")

  // "p:" first: PBKDF2 of Android refuses an empty password. HMAC-SHA-256
  // from Android 8 (API 26); a file written before, or on Android 7, says sha1.
  private fun passwordHash(password: String, salt: ByteArray, rounds: Int, prf: String): String =
    Base64.encodeToString(
      javax.crypto.SecretKeyFactory.getInstance(if (prf == "sha256") "PBKDF2WithHmacSHA256" else "PBKDF2WithHmacSHA1")
        .generateSecret(javax.crypto.spec.PBEKeySpec("p:$password".toCharArray(), salt, rounds, 256)).encoded,
      Base64.NO_WRAP,
    )

  private fun remember(user: String, password: String) {
    val salt = ByteArray(16).also { random.nextBytes(it) }
    val prf = if (android.os.Build.VERSION.SDK_INT >= 26) "sha256" else "sha1"
    val rounds = if (prf == "sha256") ROUNDS else ROUNDS_SHA1
    loginFile.writeText(
      JSONObject().put("user", user).put("salt", Base64.encodeToString(salt, Base64.NO_WRAP)).put("rounds", rounds).put("prf", prf)
        .put("hash", passwordHash(password, salt, rounds, prf)).toString(),
    )
  }

  /** This user signed in here last, with this password, and the device is registered and knows the license key. */
  private fun signedInBefore(user: String, password: String): Boolean {
    if (deviceId == null || verifier == null) return false
    val known = deviceFile.takeIf { it.exists() }?.let { JSONObject(it.readText()).optInt("v") >= 3 } == true
    val l = loginFile.takeIf { it.exists() }?.let { runCatching { JSONObject(it.readText()) }.getOrNull() } ?: return false
    if (!known || l.optString("user") != user) return false
    return runCatching {
      val hash = passwordHash(password, Base64.decode(l.getString("salt"), Base64.NO_WRAP), l.getInt("rounds"), l.optString("prf", "sha1"))
      MessageDigest.isEqual(hash.toByteArray(), l.getString("hash").toByteArray())
    }.getOrDefault(false)
  }

  /* --- license signatures ------------------------------------------------------
     The key that signs licenses: the one the app ships (`licenseKey`), or
     else the server's, pinned on first use. A server presenting another key
     is refused. */
  private val licenseKeyFile = File(dir, "license-key.txt")
  @Volatile private var verifier: LicenseVerifier? =
    licenseKey?.let { LicenseVerifier(it) } ?: licenseKeyFile.takeIf { it.exists() }?.let { LicenseVerifier(it.readText().trim()) }

  private fun loadLicenseKey() {
    val published = check(request("GET", "/v1/license-key"), "license key").json().getString("publicKey")
    val pinned = licenseKey ?: licenseKeyFile.takeIf { it.exists() }?.readText()?.trim()
    if (pinned != null && pinned != published) {
      throw SecurityException(if (licenseKey != null) "The book server's license key is not the one this app trusts" else "The book server presented a different license key than before")
    }
    if (!licenseKeyFile.exists() || licenseKeyFile.readText().trim() != published) licenseKeyFile.writeText(published)
    verifier = LicenseVerifier(published)
  }

  private fun signed(license: JSONObject): Boolean = verifier?.verify(license) == true

  /**
   * New keys and a new registration. Unless the server says attestation is
   * off, the keys are generated with its challenge and their attestation
   * chains are sent: the server checks they live in secure hardware, for
   * this app, on a locked and verified device.
   */
  /**
   * Registers new keys. The server asks for the password again (a session
   * alone must not add a device): only while signing in, never kept.
   */
  private fun register(password: String) {
    val c = check(request("GET", "/v1/attestation/challenge"), "attestation challenge").json()
    val mode = c.optString("mode", "log")
    val challenge = c.getString("challenge")
    val platformMode = c.optString("platform", "off")
    // New keys beside those in use, which stay until the server accepts the
    // new ones: a registration that fails (no network, refused, too many
    // devices) leaves the device as it was, its licenses too.
    val previous = DeviceKeys.slot
    val next = DeviceKeys.other()
    DeviceKeys.generate(if (mode == "off") null else Base64.decode(challenge, Base64.DEFAULT), next)
    try {
      val id = registerKeys(next, mode, challenge, platformMode, password)
      // Accepted: these keys are the device's now.
      keysFile.writeText(next)
      DeviceKeys.slot = next
      val replaced = deviceId
      deviceId = id.first
      deviceFile.writeText(JSONObject().put("deviceId", deviceId).put("attested", mode != "off").put("v", 3).put("importTried", true).toString())
      // A server that does not know `replaces` keeps the previous registration.
      // Signed by the new device: revoking takes the password, or another device of the user.
      if (replaced != null && !id.second) runCatching { request("DELETE", "/v1/devices/$replaced", signed = true) }
      // The licenses' content keys were wrapped to the previous keys.
      dir.listFiles()?.filter { it.name.startsWith("license-") && it.name.endsWith(".json") }?.forEach { it.delete() }
      runCatching { DeviceKeys.reset(previous) }
    } catch (e: Throwable) {
      if (DeviceKeys.slot != next) DeviceKeys.reset(next)
      throw e
    }
  }

  /** Registers the keys of [slot]: the device id, and whether the device registered before was replaced. */
  private fun registerKeys(slot: String, mode: String, challenge: String, platformMode: String, password: String): Pair<String, Boolean> {
    val body = JSONObject()
      .put("password", password)
      .put("name", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}")
      .put("signKey", DeviceKeys.signPublicKey(slot))
      .put("wrapKey", DeviceKeys.wrapPublicKey(slot))
    deviceId?.let { body.put("replaces", it) }
    DeviceKeys.importPublicKey(slot)?.let { body.put("importKey", it) }
    if (mode != "off") {
      body.put(
        "attestation",
        JSONObject()
          .put("challenge", challenge)
          .put("signChain", JSONArray(DeviceKeys.chain(sign = true, s = slot)))
          .put("wrapChain", JSONArray(DeviceKeys.chain(sign = false, s = slot)))
          .put("importChain", JSONArray(DeviceKeys.importChain(slot))),
      )
    }
    if (platformMode != "off") {
      // Play Integrity over the challenge and the keys being registered (so
      // that a token is no use for other keys); without it (no library, no
      // project number, Play unavailable) the server hears why.
      val bound = "$challenge|${body.getString("signKey")}|${body.getString("wrapKey")}"
      val nonce = Base64.encodeToString(
        java.security.MessageDigest.getInstance("SHA-256").digest(bound.toByteArray()),
        Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING,
      )
      val platform = JSONObject().put("kind", "play").put("challenge", challenge)
      try {
        val get = playIntegrity ?: throw IllegalStateException("Play Integrity not set up in this app")
        platform.put("token", get(nonce))
      } catch (e: Exception) {
        platform.put("error", (e.cause ?: e).message ?: e.javaClass.simpleName)
      }
      body.put("platform", platform)
    }
    val r = request("POST", "/v1/devices", body, signed = true, keys = slot)
    if (r.status == 403 && r.json().optString("error") == "password_required") throw HttpError(401, "Wrong password")
    if (r.status == 403) {
      val problems = r.json().optJSONArray("problems")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
      throw HttpError(403, "This device cannot open protected books: ${problems.joinToString("; ")}")
    }
    val answer = check(r, "device registration").json()
    return answer.getString("deviceId") to answer.optBoolean("replaced")
  }

  /**
   * The stored license of a book, per user (a hash of the email): on a shared
   * phone, the next person to sign in does not read offline with the
   * previous one's license.
   */
  private fun licenseFile(bookId: String) = File(dir, "license-u$userKey-$bookId.json")

  /** Drops the stored license of a book (access ended). */
  fun forgetLicense(bookId: String) {
    BookId.check(bookId)
    licenseFile(bookId).delete()
    DeviceKeys.deleteBookKey(bookId)
  }

  /** The user's books; without the server, those of the last time (of this user). */
  fun books(): JSONArray {
    val kept = File(dir, "books.json")
    val r = try {
      request("GET", "/v1/books")
    } catch (e: java.io.IOException) {
      return keptBooks(kept) ?: throw e
    }
    if (r.status >= 500 || r.status == 408 || r.status == 429) keptBooks(kept)?.let { return it }
    val list = check(r, "books").array()
    kept.writeText(JSONObject().put("user", userKey).put("books", list).toString())
    return list
  }

  private fun keptBooks(f: File): JSONArray? =
    f.takeIf { it.exists() }?.let { runCatching { JSONObject(it.readText()) }.getOrNull() }
      ?.takeIf { it.optString("user") == userKey && userKey.isNotEmpty() }?.optJSONArray("books")

  /**
   * The account's paid features (server/src/subscriptions.js): a signed,
   * device-bound token, cached so a subscriber keeps their features offline.
   * Online the server's answer is authoritative; offline (or on a 5xx) the last
   * good token is kept until its `graceUntil` — a bounded cushion past the lease
   * (never past the subscription's end) so a flaky network does not drop a paid
   * feature at once — else the free tier.
   */
  fun subscription(): JSONObject {
    val file = File(dir, "subscription-u$userKey.json")
    val r = try {
      request("GET", "/v1/subscription", signed = true)
    } catch (e: java.io.IOException) {
      return keptSubscription(file) ?: freeSubscription()
    }
    if (r.status >= 500 || r.status == 408 || r.status == 429) keptSubscription(file)?.let { return it }
    // An open server without the subscription overlay has no such route: the free tier.
    if (r.status == 404) return freeSubscription()
    val doc = check(r, "subscription").json()
    // Trust only a correctly signed token; a tampered one is no better than none.
    if (!signed(doc)) return keptSubscription(file) ?: freeSubscription()
    file.writeText(doc.toString())
    return doc
  }

  private fun keptSubscription(f: File): JSONObject? =
    f.takeIf { it.exists() }?.let { runCatching { JSONObject(it.readText()) }.getOrNull() }
      // Grace extends how long a cached token lasts offline; older tokens
      // without the field fall back to the plain lease.
      ?.takeIf { signed(it) && it.optLong("graceUntil", it.optLong("expiresAt")) > System.currentTimeMillis() }

  private fun freeSubscription(): JSONObject =
    JSONObject()
      .put("tier", "free")
      .put("features", JSONObject().put("drm", false).put("signing", false))
      .put("expiresAt", 0L)
      .put("graceUntil", 0L)
      .put("subscriptionEndsAt", 0L)

  /* --- trusted signing (server/private/signing.js) ---------------------------------
     The signing CA (private overlay) turns a device CSR into a short-lived
     certificate and timestamps the signature, so a `signing` subscriber's PAdES
     signature chains to a CA a verifier trusts and stays valid past the cert. */

  /** A signing certificate for [csrPem]: `{ certificate, chain, expiresAt }`. Needs the `signing` feature. */
  fun signingCertificate(csrPem: String): JSONObject =
    check(request("POST", "/v1/signing/certificate", JSONObject().put("csr", csrPem), signed = true), "signing certificate").json()

  /** An RFC-3161 timestamp token (base64) for [hash] (the SHA-256 of the signature value); null if the server has no TSA. */
  fun timestamp(hash: ByteArray): String? {
    val r = request("POST", "/v1/signing/timestamp", JSONObject().put("hash", Base64.encodeToString(hash, Base64.NO_WRAP)), signed = true)
    // An open server without the overlay has no TSA: the signature stays CAdES-BES.
    if (r.status == 404) return null
    return check(r, "timestamp").json().getString("timestamp")
  }

  /**
   * The long-term-validation bundle (PAdES-LT): the CA chain and the TSA leaf
   * certificates, and the current CRL, as DER — what a signer embeds in a PDF
   * DSS so the signature verifies offline after its short-lived cert expires.
   * Null if the server (an open one without the overlay) has no such route.
   */
  fun validationMaterial(): Pair<List<ByteArray>, List<ByteArray>>? {
    val r = request("GET", "/v1/signing/validation")
    if (r.status == 404) return null
    val j = check(r, "validation material").json()
    fun der(name: String) = j.optJSONArray(name)?.let { a -> (0 until a.length()).map { Base64.decode(a.getString(it), Base64.DEFAULT) } } ?: emptyList()
    return der("certs") to der("crls")
  }

  /**
   * The stored license if its signature holds and it is valid for a while,
   * otherwise a new one. A stored license that was edited (or is from before
   * signed licenses) is thrown away.
   *
   * One at a time: a new license revokes the previous one of this device, so
   * a cover and a reader asking together would leave one of them without.
   */
  fun license(bookId: String): JSONObject = synchronized(licensing) { licenseLocked(BookId.check(bookId)) }

  private fun licenseLocked(bookId: String): JSONObject {
    val file = licenseFile(bookId)
    if (file.exists()) {
      val stored = JSONObject(file.readText())
      if (signed(stored) && stored.getLong("expiresAt") - System.currentTimeMillis() > 60 * 60 * 1000) {
        // Online: make sure it was not revoked since. Offline: the stored
        // license is what the offline period is for.
        val status = try {
          request("POST", "/v1/licenses/${stored.getString("licenseId")}/check", JSONObject().put("integrity", integrity()), signed = true)
        } catch (_: java.io.IOException) {
          null
        }
        val said = status?.let { r -> runCatching { r.json() }.getOrNull() } ?: JSONObject()
        if (status?.status == 403 && said.optString("error") == "tampering_detected") {
          val f = said.optJSONArray("flags")?.let { a -> (0 until a.length()).joinToString(", ") { a.getString(it) } }
          throw HttpError(403, "Protected books cannot be opened while debugging or hooking tools run ($f)")
        }
        val state = if (status?.status == 200) said.optString("status") else ""
        if (state == "active") return stored
        // No verdict on the license, as offline: no network, a server in
        // trouble, or something that answers in its place.
        val refused = status != null && status.status in 400..499 && status.status != 408 && status.status != 429
        if (state.isEmpty() && !refused) return stored
        // Refused (a server that no longer knows it, or this device): a new
        // license takes its place, if there is one.
        if (!refused) file.delete()
      } else {
        file.delete()
      }
    }
    val body = JSONObject().put("integrity", integrity())
    val r = request("POST", "/v1/books/$bookId/license", body, signed = true)
    if (r.status == 401 && deviceId != null) {
      // The server no longer knows this device (revoked, or its data reset):
      // registering again takes the password, so the reader signs in again,
      // and then this device registers anew.
      deviceFile.delete()
      deviceId = null
      throw HttpError(401, "This device is no longer registered: sign in again")
    }
    when {
      r.status == 404 -> throw HttpError(404, "Your access to this book has ended")
      r.status == 403 && r.json().optString("error") == "tampering_detected" -> {
        val f = r.json().optJSONArray("flags")?.let { a -> (0 until a.length()).joinToString(", ") { a.getString(it) } }
        throw HttpError(403, "Protected books cannot be opened while debugging or hooking tools run ($f)")
      }
      r.status == 403 && r.json().optString("error") == "device_not_trusted" -> {
        val p = r.json().optJSONArray("problems")?.let { a -> (0 until a.length()).joinToString("; ") { a.getString(it) } }
        throw HttpError(403, "This device cannot open protected books: $p")
      }
      r.status == 403 -> throw HttpError(403, "The rental of this book has ended")
      r.status == 409 -> throw HttpError(409, "This book is already open on the maximum number of devices")
    }
    val l = check(r, "license").json()
    if (!signed(l)) throw SecurityException("The license is not signed by the book server")
    file.writeText(l.toString())
    return l
  }

  /**
   * Sealed chunks [from, from + count), as the server sends them. A short
   * rate limit (429 with a few seconds of Retry-After) is waited out; a long
   * one (the daily quota) is reported.
   */
  fun sealedChunks(bookId: String, licenseId: String, from: Int, count: Int): ByteArray {
    BookId.check(bookId)
    repeat(3) {
      val r = request("GET", "/v1/books/$bookId/chunks?from=$from&count=$count", signed = true, licenseId = licenseId)
      val wait = r.retryAfterSeconds
      if (r.status != 429 || wait == null || wait > 5) return check(r, "chunks").body
      Thread.sleep(wait * 1000L)
    }
    return check(request("GET", "/v1/books/$bookId/chunks?from=$from&count=$count", signed = true, licenseId = licenseId), "chunks").body
  }

  /** Whether another license than `licenseId` is stored for the book. */
  fun replaced(bookId: String, licenseId: String): Boolean = synchronized(licensing) {
    BookId.check(bookId)
    val file = licenseFile(bookId)
    file.exists() && runCatching { JSONObject(file.readText()).getString("licenseId") != licenseId }.getOrDefault(false)
  }

  companion object {
    /** Of all clients: they share the device and the stored licenses. */
    private val licensing = Any()
    private val random = SecureRandom()
    /** PBKDF2-HMAC-SHA-256 rounds of the password kept for offline sign-in (OWASP: 310 000 or more). */
    private const val ROUNDS = 310_000
    /** Android 7 only: no HMAC-SHA-256 for PBKDF2 there. */
    private const val ROUNDS_SHA1 = 720_000
    fun sha256Hex(data: ByteArray): String =
      MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
  }
}
