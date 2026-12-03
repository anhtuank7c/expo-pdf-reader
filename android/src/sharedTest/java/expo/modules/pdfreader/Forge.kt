package expo.modules.pdfreader

import java.io.ByteArrayInputStream
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate

/**
 * Certificates, signatures and signed files for the tests, made with keys
 * generated on each run: no key and no document is kept in the repository.
 */
internal object Forge {
  class Id(val cert: X509Certificate, val keys: KeyPair)

  private const val SHA256_RSA = "1.2.840.113549.1.1.11"
  private const val SHA256 = "2.16.840.1.101.3.4.2.1"
  private var serial = 1000

  private fun keys(ec: Boolean): KeyPair =
    if (ec) KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
    else KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()

  private fun name(cn: String) = Der.seq(Der.set(Der.seq(Der.oid("2.5.4.3"), Der.tlv(Der.UTF8, cn.toByteArray()))))
  private fun time(s: String) = Der.tlv(Der.UTC_TIME, s.toByteArray())
  private fun bits(v: ByteArray) = Der.tlv(Der.BIT_STRING, byteArrayOf(0) + v)

  /** A certificate for [cn], issued by [issuer] (or self-signed). */
  fun cert(
    cn: String, issuer: Id? = null, ca: Boolean, ec: Boolean = false,
    /** Extended key usage OIDs; null: none. */
    eku: List<String>? = null,
    /** Key usage bits as a BIT STRING (unused bits, then the bytes); null: the default. */
    keyUsage: ByteArray? = null,
  ): Id {
    val own = keys(ec)
    val alg = Der.seq(Der.oid(SHA256_RSA), Der.nul())
    val constraints = if (ca) Der.seq(Der.tlv(0x01, byteArrayOf(-1))) else Der.seq()
    val usage = keyUsage ?: if (ca) byteArrayOf(1, 0x06) else byteArrayOf(6, 0xC0.toByte())
    val keyId = MessageDigest.getInstance("SHA-1").digest(own.public.encoded)
    val critical = Der.tlv(0x01, byteArrayOf(-1))
    val tbs = Der.seq(
      Der.explicit(0, Der.integer(2)), Der.integer(++serial), alg,
      issuer?.cert?.subjectX500Principal?.encoded ?: name(cn),
      Der.seq(time("200101000000Z"), time("450101000000Z")), name(cn), own.public.encoded,
      Der.explicit(
        3,
        Der.seq(
          Der.seq(Der.oid("2.5.29.19"), critical, Der.octets(constraints)),
          Der.seq(Der.oid("2.5.29.15"), critical, Der.octets(Der.tlv(Der.BIT_STRING, usage))),
          Der.seq(Der.oid("2.5.29.14"), Der.octets(Der.octets(keyId))),
          *listOfNotNull(eku?.let { Der.seq(Der.oid("2.5.29.37"), Der.octets(Der.seq(*it.map(Der::oid).toTypedArray()))) }).toTypedArray(),
        ),
      ),
    )
    // Issuers are RSA in these tests.
    val signature = Signature.getInstance("SHA256withRSA").run {
      initSign((issuer?.keys ?: own).private)
      update(tbs)
      sign()
    }
    val der = Der.seq(tbs, alg, bits(signature))
    return Id(CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(der)) as X509Certificate, own)
  }

  /** A CMS SignedData over [data], as signers of PDFs make them. */
  fun cms(data: ByteArray, id: Id, bag: List<X509Certificate> = emptyList(), byKeyId: Boolean = false, attributes: Boolean = true): ByteArray {
    val ec = id.keys.private.algorithm == "EC"
    val sha = MessageDigest.getInstance("SHA-256").digest(data)
    val attrs = listOf(
      Der.seq(Der.oid("1.2.840.113549.1.9.3"), Der.set(Der.oid("1.2.840.113549.1.7.1"))),
      Der.seq(Der.oid("1.2.840.113549.1.9.4"), Der.set(Der.octets(sha))),
    )
    val value = Signature.getInstance(if (ec) "SHA256withECDSA" else "SHA256withRSA").run {
      initSign(id.keys.private)
      update(if (attributes) Der.set(*attrs.toTypedArray()) else data)
      sign()
    }
    val sid = if (byKeyId) Der.tlv(0x80, Der.parse(Der.parse(id.cert.getExtensionValue("2.5.29.14")).value).value)
    else Der.seq(id.cert.issuerX500Principal.encoded, Der.integer(id.cert.serialNumber))
    val digest = Der.seq(Der.oid(SHA256), Der.nul())
    val algorithm = if (ec) Der.seq(Der.oid("1.2.840.10045.4.3.2")) else Der.seq(Der.oid("1.2.840.113549.1.1.1"), Der.nul())
    val parts = listOfNotNull(
      Der.integer(if (byKeyId) 3 else 1), sid, digest, if (attributes) Der.implicitSet(0, attrs) else null, algorithm, Der.octets(value),
    )
    val info = Der.seq(*parts.toTypedArray())
    val certs = Der.implicitSet(0, (listOf(id.cert) + bag).map { it.encoded })
    val signed = Der.seq(Der.integer(1), Der.set(digest), Der.seq(Der.oid("1.2.840.113549.1.7.1")), certs, Der.set(info))
    return Der.seq(Der.oid("1.2.840.113549.1.7.2"), Der.explicit(0, signed))
  }

  /** Bytes with a signature in the middle, and what the document says of it. */
  class Signed(val bytes: ByteArray, val contents: ByteArray, val range: IntArray) {
    val found get() = PdfSignatures.Found(contents, range, mapOf("time" to null))
  }

  fun signed(id: Id, bag: List<X509Certificate> = emptyList(), byKeyId: Boolean = false, attributes: Boolean = true): Signed {
    val a = ("%PDF-1.7 the part before " + "x".repeat(500)).toByteArray()
    val b = ("the part after " + "y".repeat(300)).toByteArray()
    // With the zero padding signers leave.
    val contents = cms(a + b, id, bag, byKeyId, attributes) + ByteArray(100)
    val gap = "<" + contents.joinToString("") { "%02x".format(it.toInt() and 0xFF) } + ">"
    return Signed(a + gap.toByteArray() + b, contents, intArrayOf(0, a.size, a.size + gap.length, b.size))
  }

}
