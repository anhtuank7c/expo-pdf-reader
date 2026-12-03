package expo.modules.pdfreader

import java.io.ByteArrayInputStream
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Signature
import java.security.cert.CertPathValidator
import java.security.cert.CertificateFactory
import java.security.cert.PKIXParameters
import java.security.cert.TrustAnchor
import java.security.cert.X509Certificate
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Reads and checks the digital signatures of a PDF (PAdES / PKCS #7):
 *
 *  - integrity: the signed byte ranges hash to the digest in the signature,
 *    and the signature over the signed attributes verifies with the signer's
 *    certificate, so the signed revision is exactly as it was signed;
 *  - coverage: whether the signature covers the whole file, or later
 *    revisions were appended (further signatures, or changes);
 *  - the signer: name, organization, tax code (MST) or ID (CCCD) from the
 *    certificate, its issuer, and whether it was valid at signing time;
 *  - trust: whether the chain leads to a trusted root: the roots Android
 *    ships (not those a user installed, which anyone can be talked into),
 *    plus the roots the app passes (Vietnamese CAs chain up to the national
 *    root, which Android does not ship); the signer's certificate is meant
 *    for signing (key usage, extended key usage: a web server's certificate
 *    is not); and the digest is not SHA-1. `untrusted` says which failed.
 *
 * Not checked: revocation (OCSP, CRL) and timestamps.
 */
object PdfSignatures {
  /** Reads [length] bytes at [position] of the document. */
  fun interface Bytes {
    fun read(position: Long, length: Int): ByteArray
  }

  fun verifyAll(handle: Long, fileLength: Long, bytes: Bytes, trustedRoots: List<X509Certificate> = emptyList()): List<Map<String, Any?>> {
    return check(collect(handle), fileLength, bytes, trustedRoots)
  }

  class Found(val contents: ByteArray, val range: IntArray, val base: Map<String, Any?>)

  /** What the document says of its signatures: quick, on PDFium's thread. */
  fun collect(handle: Long): List<Found> = (0 until Pdfium.signatureCount(handle)).map { i ->
    Found(
      Pdfium.signatureContents(handle, i) ?: ByteArray(0),
      Pdfium.signatureByteRange(handle, i) ?: IntArray(0),
      linkedMapOf<String, Any?>(
        "index" to i,
        "subFilter" to Pdfium.signatureField(handle, i, 0),
        "reason" to Pdfium.signatureField(handle, i, 1),
        "time" to parsePdfDate(Pdfium.signatureField(handle, i, 2))?.time?.toDouble(),
        "docMdp" to Pdfium.signatureField(handle, i, 3)?.toIntOrNull(),
      ),
    )
  }

  /** Hashes and checks them: every signature reads the document it covers, so not on the render thread. */
  fun check(found: List<Found>, fileLength: Long, bytes: Bytes, trustedRoots: List<X509Certificate> = emptyList()): List<Map<String, Any?>> {
    return found.map { f ->
      val base = f.base
      try {
        base + verify(f.contents, f.range, fileLength, bytes, trustedRoots, base["time"] as Double?)
      } catch (e: Exception) {
        base + mapOf("integrity" to "unreadable", "problem" to (e.message ?: e.javaClass.simpleName))
      } catch (e: AssertionError) {
        base + mapOf("integrity" to "unreadable", "problem" to (e.message ?: "unreadable"))
      }
    }
  }

  private val CERT_FACTORY: CertificateFactory = CertificateFactory.getInstance("X.509")

  private fun verify(
    contents: ByteArray, range: IntArray, fileLength: Long, bytes: Bytes,
    trustedRoots: List<X509Certificate>, pdfTime: Double?,
  ): Map<String, Any?> {
    if (range.size != 4) return mapOf("integrity" to "unreadable", "problem" to "no byte range")
    if (!signsAllButItself(contents, range, fileLength, bytes)) {
      return mapOf("integrity" to "invalid", "problem" to "the signature leaves out more of the document than itself")
    }
    val ci = Der.parse(contents)
    if (ci[0].oid() != "1.2.840.113549.1.7.2") return mapOf("integrity" to "unsupported", "problem" to "not a CMS SignedData")
    val sd = ci.child(0)!![0]
    val certs = sd.child(0)?.children?.filter { it.tag == Der.SEQUENCE }?.map {
      CERT_FACTORY.generateCertificate(ByteArrayInputStream(it.raw)) as X509Certificate
    } ?: emptyList()
    val encap = sd.children.first { it.tag == Der.SEQUENCE && it.children.firstOrNull()?.tag == Der.OID }
    val eContent = encap.child(0)?.children?.firstOrNull()?.value
    val si = sd.children.last { it.tag == Der.SET }[0]

    // The signer's certificate: by issuer and serial, or by key identifier.
    val sid = si[1]
    val signer = certs.firstOrNull { c ->
      if (sid.tag == Der.SEQUENCE) c.serialNumber == sid[1].bigInt() && c.issuerX500Principal == javax.security.auth.x500.X500Principal(sid[0].raw)
      else c.getExtensionValue("2.5.29.14")?.let { Der.parse(Der.parse(it).value).value.contentEquals(sid.value) } == true
    } ?: return mapOf("integrity" to "invalid", "problem" to "the signer's certificate is not in the signature")

    val digestOid = si[2][0].oid()
    val hashName = HASHES[digestOid] ?: return mapOf("integrity" to "unsupported", "problem" to "digest $digestOid")
    val docHash = MessageDigest.getInstance(hashName).let { md ->
      streamRanges(range, bytes) { md.update(it) }
      md.digest()
    }
    // After the version, the signer id (which may be tagged [0] too) and the digest.
    val attrs = si.children.drop(3).firstOrNull { it.tag == 0xA0 }
    val sigAlgIndex = si.children.indexOfFirst { it === attrs } .let { if (it >= 0) it + 1 else 3 }
    val sigAlg = si[sigAlgIndex][0].oid()
    val sigValue = si[sigAlgIndex + 1].value
    val algorithm = signatureAlgorithm(sigAlg, hashName, signer)
      ?: return mapOf("integrity" to "unsupported", "problem" to "signature algorithm $sigAlg")

    var signingTime: Long? = null
    val problems = ArrayList<String>()
    val verifier = Signature.getInstance(algorithm)
    verifier.initVerify(signer.publicKey)
    if (attrs != null) {
      var messageDigest: ByteArray? = null
      for (a in attrs.children) {
        when (a[0].oid()) {
          "1.2.840.113549.1.9.4" -> messageDigest = a[1][0].value
          "1.2.840.113549.1.9.5" -> signingTime = parseAsn1Time(a[1][0])?.time
        }
      }
      if (messageDigest == null || !MessageDigest.isEqual(messageDigest, docHash)) problems += "the document was changed after it was signed"
      // The signature covers the attributes encoded as a SET.
      val signed = attrs.raw.also { it[0] = Der.SET.toByte() }
      verifier.update(signed)
    } else if (eContent != null) {
      // adbe.pkcs7.sha1: the signed content is the document digest.
      if (!MessageDigest.isEqual(eContent, MessageDigest.getInstance("SHA-1").let { md -> streamRanges(range, bytes) { md.update(it) }; md.digest() })) {
        problems += "the document was changed after it was signed"
      }
      verifier.update(eContent)
    } else {
      streamRanges(range, bytes) { verifier.update(it) }
    }
    if (!verifier.verify(sigValue)) problems += "the signature does not match the signer's key"

    // When: the signed attribute, else /M of the signature dictionary.
    val at = signingTime ?: pdfTime?.toLong()
    val validAtSigning = at?.let { !Date(it).before(signer.notBefore) && !Date(it).after(signer.notAfter) }
    val chain = chainOf(signer, certs)
    val untrusted = when {
      !trusted(signer, certs, trustedRoots, at) -> "issuer"
      !forSigning(signer) -> "usage"
      hashName == "SHA-1" || algorithm.startsWith("SHA1") || eContent != null && attrs == null -> "sha1"
      else -> null
    }
    val subject = names(signer.subjectX500Principal.encoded)
    val issuer = names(signer.issuerX500Principal.encoded)
    val revisionEnd = range[2].toLong() + range[3]
    return mapOf(
      "integrity" to if (problems.isEmpty()) "valid" else "invalid",
      "problem" to problems.joinToString("; ").ifEmpty { null },
      "coversWholeDocument" to (revisionEnd == fileLength),
      "revisionLength" to revisionEnd.toDouble(),
      "signingTime" to at?.toDouble(),
      "signer" to mapOf(
        "name" to (subject["CN"] ?: subject["O"]),
        "organization" to subject["O"],
        "unit" to subject["OU"],
        "locality" to listOfNotNull(subject["L"], subject["ST"]).joinToString(", ").ifEmpty { null },
        // Vietnamese certificates carry "MST:<tax code>" or "CCCD:<id>" in UID.
        "id" to subject["UID"],
        "email" to subject["E"],
      ),
      "issuer" to (issuer["CN"] ?: issuer["O"]),
      "serial" to signer.serialNumber.toString(16).uppercase(),
      "validFrom" to signer.notBefore.time.toDouble(),
      "validTo" to signer.notAfter.time.toDouble(),
      "certificateValidAtSigning" to validAtSigning,
      "chain" to chain.map { names(it.subjectX500Principal.encoded)["CN"] ?: it.subjectX500Principal.name },
      "trusted" to (untrusted == null),
      "untrusted" to untrusted,
      "digest" to hashName,
      "algorithm" to algorithm,
    )
  }

  /**
   * The bytes that are not signed must be the signature itself and nothing
   * else: otherwise content could be slipped in there (signature wrapping).
   */
  private fun signsAllButItself(contents: ByteArray, range: IntArray, fileLength: Long, bytes: Bytes): Boolean {
    val (start, before, after, rest) = range.map { it.toLong() }
    if (start != 0L || before <= 0 || after <= before || rest < 0 || after + rest > fileLength) return false
    val size = after - before
    if (size < 2 || size > contents.size * 2L + 4096) return false
    val gap = bytes.read(before, size.toInt())
    if (gap.size.toLong() != size || gap.first() != '<'.code.toByte() || gap.last() != '>'.code.toByte()) return false
    val out = ByteArray(contents.size)
    var n = 0
    for (i in 1 until gap.size - 1) {
      val c = gap[i].toInt()
      val digit = when (c) {
        in 0x30..0x39 -> c - 0x30
        in 0x41..0x46 -> c - 0x37
        in 0x61..0x66 -> c - 0x57
        0, 9, 10, 12, 13, 32 -> continue
        else -> return false
      }
      if (n >= out.size * 2) return false
      out[n / 2] = (out[n / 2].toInt() or (if (n % 2 == 0) digit shl 4 else digit)).toByte()
      n++
    }
    return (n + 1) / 2 == contents.size && out.contentEquals(contents)
  }

  private val HASHES = mapOf(
    "1.3.14.3.2.26" to "SHA-1",
    "2.16.840.1.101.3.4.2.1" to "SHA-256",
    "2.16.840.1.101.3.4.2.2" to "SHA-384",
    "2.16.840.1.101.3.4.2.3" to "SHA-512",
  )

  private fun signatureAlgorithm(oid: String, hash: String, signer: X509Certificate): String? {
    val h = hash.replace("-", "")
    return when (oid) {
      "1.2.840.113549.1.1.1" -> "${h}withRSA"
      "1.2.840.113549.1.1.5" -> "SHA1withRSA"
      "1.2.840.113549.1.1.11" -> "SHA256withRSA"
      "1.2.840.113549.1.1.12" -> "SHA384withRSA"
      "1.2.840.113549.1.1.13" -> "SHA512withRSA"
      "1.2.840.10045.2.1", "1.2.840.10045.4.1" -> "${h}withECDSA"
      "1.2.840.10045.4.3.2" -> "SHA256withECDSA"
      "1.2.840.10045.4.3.3" -> "SHA384withECDSA"
      "1.2.840.10045.4.3.4" -> "SHA512withECDSA"
      else -> if (signer.publicKey.algorithm == "EC") "${h}withECDSA" else null
    }
  }

  private fun streamRanges(range: IntArray, bytes: Bytes, sink: (ByteArray) -> Unit) {
    for (k in 0 until 2) {
      var pos = range[k * 2].toLong()
      var left = range[k * 2 + 1].toLong()
      while (left > 0) {
        val n = minOf(left, 1L shl 20).toInt()
        sink(bytes.read(pos, n))
        pos += n
        left -= n
      }
    }
  }

  /* --- certificates ------------------------------------------------------------------ */

  /** Signer first, up the issuers found in the signature. */
  private fun chainOf(leaf: X509Certificate, bag: List<X509Certificate>): List<X509Certificate> {
    val chain = arrayListOf(leaf)
    var cur = leaf
    while (chain.size < 8 && cur.subjectX500Principal != cur.issuerX500Principal) {
      val next = bag.firstOrNull { it.subjectX500Principal == cur.issuerX500Principal && it !in chain && verifies(cur, it) } ?: break
      chain += next
      cur = next
    }
    return chain
  }

  private fun verifies(cert: X509Certificate, issuer: X509Certificate) = try {
    cert.verify(issuer.publicKey)
    true
  } catch (_: Exception) {
    false
  } catch (_: AssertionError) {
    // Android 9's provider, on a certificate it cannot make sense of.
    false
  }

  private val systemRoots: List<X509Certificate> by lazy {
    try {
      // "system:…" are the roots Android ships; "user:…" were installed on the phone.
      val ks = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
      ks.aliases().toList().filter { it.startsWith("system:") }.mapNotNull { ks.getCertificate(it) as? X509Certificate }
    } catch (_: Exception) {
      emptyList()
    }
  }

  /**
   * True when a chain of certificate authorities leads from the signer to a
   * trusted root. Every link is checked here (its signature, and that its
   * issuer may issue), then the chain again by PKIX (path length, name
   * constraints, critical extensions): both must agree. Never by a
   * CertPathBuilder alone: Android's (API 37) returned a path whose first
   * certificate had been edited, without checking its signature.
   *
   * Dates are told apart from trust (certificateValidAtSigning): any moment
   * within the signer's validity will do.
   */
  private fun trusted(leaf: X509Certificate, bag: List<X509Certificate>, extra: List<X509Certificate>, signedAt: Long?): Boolean {
    val roots = extra + systemRoots
    if (leaf in roots) return true
    val issuers = bag.take(MAX_CERTS)
    val moments = (
      listOfNotNull(signedAt, System.currentTimeMillis(), leaf.notBefore.time + 1000, leaf.notAfter.time - 1000) +
        (issuers + extra.take(MAX_CERTS)).map { it.notBefore.time + 1000 }
      ).distinct().filter { it >= leaf.notBefore.time && it <= leaf.notAfter.time }
    // A crafted bag could offer very many paths.
    var budget = 200

    fun climb(path: List<X509Certificate>): Boolean {
      val cur = path.last()
      for (root in roots) {
        if (root.subjectX500Principal != cur.issuerX500Principal || !mayIssue(root)) continue
        if (budget-- <= 0) return false
        if (verifies(cur, root) && moments.any { valid(path, root, it) }) return true
      }
      if (path.size >= 8) return false
      for (next in issuers) {
        if (next.subjectX500Principal != cur.issuerX500Principal || next in path || !mayIssue(next)) continue
        if (budget-- <= 0) return false
        if (!verifies(cur, next)) continue
        if (next in roots && moments.any { valid(path, next, it) }) return true
        if (climb(path + next)) return true
      }
      return false
    }
    return climb(listOf(leaf))
  }

  /**
   * The certificate may sign documents. Key usage, when present, has
   * digitalSignature or nonRepudiation. Extended key usage, when present,
   * names a signing purpose (any, e-mail, document signing), or client
   * authentication without server authentication: Vietnamese signing tokens
   * often say only clientAuth, a web server's certificate says serverAuth.
   */
  private fun forSigning(c: X509Certificate): Boolean {
    val ku = c.keyUsage
    if (ku != null && !ku.getOrElse(0) { false } && !ku.getOrElse(1) { false }) return false
    val eku = try {
      c.extendedKeyUsage
    } catch (_: Exception) {
      return false
    } ?: return true
    if (eku.any { it in SIGNING_PURPOSES }) return true
    return "1.3.6.1.5.5.7.3.2" in eku && "1.3.6.1.5.5.7.3.1" !in eku
  }

  private val SIGNING_PURPOSES = setOf(
    "2.5.29.37.0", // any
    "1.3.6.1.5.5.7.3.4", // e-mail protection
    "1.3.6.1.5.5.7.3.36", // document signing (RFC 9336)
    "1.2.840.113583.1.1.5", // Adobe Authentic Documents Trust
    "1.3.6.1.4.1.311.10.3.12", // Microsoft document signing
  )

  /** A certificate authority. Version 1 certificates cannot say so: only old roots are. */
  private fun mayIssue(c: X509Certificate) =
    (c.basicConstraints >= 0 || (c.version < 3 && c.subjectX500Principal == c.issuerX500Principal)) &&
      c.keyUsage.let { it == null || it.getOrElse(5) { false } }

  private fun valid(path: List<X509Certificate>, root: X509Certificate, at: Long) = try {
    val params = PKIXParameters(setOf(TrustAnchor(root, null)))
    params.isRevocationEnabled = false
    params.date = Date(at)
    CertPathValidator.getInstance("PKIX").validate(CERT_FACTORY.generateCertPath(path), params)
    true
  } catch (_: Exception) {
    false
  } catch (_: AssertionError) {
    false
  }

  private const val MAX_CERTS = 16

  private val NAMES = mapOf(
    "2.5.4.3" to "CN", "2.5.4.10" to "O", "2.5.4.11" to "OU", "2.5.4.7" to "L", "2.5.4.8" to "ST",
    "2.5.4.6" to "C", "0.9.2342.19200300.100.1.1" to "UID", "1.2.840.113549.1.9.1" to "E", "2.5.4.5" to "SERIALNUMBER",
  )

  /** Attributes of an X.500 name (DER), the first of each kind. */
  fun names(der: ByteArray): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    for (rdn in Der.parse(der).children) for (atv in rdn.children) {
      val key = NAMES[atv[0].oid()] ?: continue
      if (key !in out) out[key] = atv[1].string()
    }
    return out
  }

  /* --- dates ------------------------------------------------------------------------------ */

  /** A PDF date: D:YYYYMMDDHHmmSSOHH'mm'. */
  fun parsePdfDate(s: String?): Date? {
    val m = Regex("D:(\\d{4})(\\d{2})?(\\d{2})?(\\d{2})?(\\d{2})?(\\d{2})?([Z+-])?(\\d{2})?'?(\\d{2})?").find(s ?: return null) ?: return null
    val g = m.groupValues
    val cal = java.util.Calendar.getInstance(TimeZone.getTimeZone("UTC"))
    cal.clear()
    cal.set(g[1].toInt(), (g[2].ifEmpty { "1" }).toInt() - 1, (g[3].ifEmpty { "1" }).toInt(),
      (g[4].ifEmpty { "0" }).toInt(), (g[5].ifEmpty { "0" }).toInt(), (g[6].ifEmpty { "0" }).toInt())
    val offset = ((g[8].ifEmpty { "0" }).toInt() * 60 + (g[9].ifEmpty { "0" }).toInt()) * 60_000L
    return Date(cal.timeInMillis - when (g[7]) { "+" -> offset; "-" -> -offset; else -> 0 })
  }

  private fun parseAsn1Time(el: Der.El): Date? {
    val s = String(el.value, Charsets.US_ASCII)
    val f = if (el.tag == Der.UTC_TIME) "yyMMddHHmmss" else "yyyyMMddHHmmss"
    return try {
      SimpleDateFormat(f, Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.parse(s.removeSuffix("Z").take(f.length))
    } catch (_: Exception) {
      null
    }
  }

  /** "D:20261128233000+07'00'" for now, in the phone's time zone. */
  fun pdfDate(date: Date): String {
    val tz = TimeZone.getDefault()
    val off = tz.getOffset(date.time) / 60_000
    val sign = if (off >= 0) "+" else "-"
    val base = SimpleDateFormat("yyyyMMddHHmmss", Locale.US).apply { timeZone = tz }.format(date)
    return "D:$base$sign%02d'%02d'".format(kotlin.math.abs(off) / 60, kotlin.math.abs(off) % 60)
  }
}
