package expo.modules.pdfreader

import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The standard security handler of an encrypted PDF (RC4, AES-128 and AES-256:
 * V 1, 2, 4 and 5): what is appended to the file has to be encrypted like the
 * rest. It also says what the owner allows, which signing respects. The file
 * key is derived from the password (empty for a file that opens without one, or
 * the user's or owner's password otherwise).
 */
class PdfCrypt(dict: PdfFile.Dict, id: ByteArray, password: ByteArray = ByteArray(0), resolve: (Any?) -> Any?) {
  private val key: ByteArray
  private val strings: String
  private val streams: String
  private val p: Int

  /** Changing the pages. */
  val canModify get() = p and 8 != 0
  /** Adding signature fields: annotations and modification (ISO 32000-1, table 22). */
  val canSign get() = p and 32 != 0 && canModify

  init {
    fun num(k: String, or: Int) = (resolve(dict[k]) as? PdfFile.Raw)?.text?.toLongOrNull()?.toInt() ?: or
    fun str(k: String) = decodeString((resolve(dict[k]) as PdfFile.Raw).text)
    require((dict["Filter"] as? PdfFile.Name)?.name == "Standard") { UNSUPPORTED }
    val v = num("V", 0)
    val r = num("R", 2)
    p = num("P", 0)
    fun method(k: String): String {
      val name = (dict[k] as? PdfFile.Name)?.name ?: "Identity"
      if (name == "Identity") return "None"
      val cf = resolve((resolve(dict["CF"]) as? PdfFile.Dict)?.get(name)) as? PdfFile.Dict
      return (cf?.get("CFM") as? PdfFile.Name)?.name ?: "None"
    }
    when (v) {
      1, 2 -> { strings = "V2"; streams = "V2" }
      4, 5 -> { strings = method("StrF"); streams = method("StmF") }
      else -> throw IllegalArgumentException(UNSUPPORTED)
    }
    if (v == 5) {
      // AES-256: a 32-byte file key unwrapped from UE/OE with a key made from the password (Algorithm 2.A).
      require(strings in V5_METHODS && streams in V5_METHODS && (r == 5 || r == 6)) { UNSUPPORTED }
      val u = str("U"); val ue = str("UE"); val o = str("O"); val oe = str("OE")
      require(u.size >= 48 && o.size >= 48) { UNSUPPORTED }
      key = deriveV5(password, u, ue, o, oe, r)
    } else {
      require(strings in METHODS && streams in METHODS) { UNSUPPORTED }
      val n = when (v) { 1 -> 5; 2 -> num("Length", 40) / 8; else -> 16 }
      require(n in 5..16) { UNSUPPORTED }
      val metaFalse = r >= 4 && (resolve(dict["EncryptMetadata"]) as? PdfFile.Raw)?.text == "false"
      key = deriveLegacy(password, str("O"), str("U"), p, id, r, n, metaFalse)
    }
  }

  private fun objectKey(num: Int, gen: Int, method: String): ByteArray {
    val extra = byteArrayOf(num.toByte(), (num shr 8).toByte(), (num shr 16).toByte(), gen.toByte(), (gen shr 8).toByte())
    val salt = if (method == "AESV2") "sAlT".toByteArray() else ByteArray(0)
    return md5(key + extra + salt).copyOf(minOf(key.size + 5, 16))
  }

  /** The key an AES object uses: the file key itself for AES-256 (V3), a per-object key for RC4 and AES-128. */
  private fun aesKey(num: Int, gen: Int, method: String) = if (method == "AESV3") key else objectKey(num, gen, method)

  private fun encrypt(data: ByteArray, num: Int, gen: Int, method: String): ByteArray = when (method) {
    "None" -> data
    "V2" -> rc4(objectKey(num, gen, method), data)
    else -> {
      val iv = ByteArray(16).also { RANDOM.nextBytes(it) }
      val c = Cipher.getInstance("AES/CBC/PKCS5Padding")
      c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(aesKey(num, gen, method), "AES"), IvParameterSpec(iv))
      iv + c.doFinal(data)
    }
  }

  fun stream(data: ByteArray, num: Int, gen: Int) = encrypt(data, num, gen, streams)

  fun decryptStream(data: ByteArray, num: Int, gen: Int): ByteArray = when (streams) {
    "None" -> data
    "V2" -> rc4(objectKey(num, gen, streams), data)
    else -> {
      require(data.size >= 32 && data.size % 16 == 0) { "a damaged encrypted stream" }
      val c = Cipher.getInstance("AES/CBC/PKCS5Padding")
      c.init(Cipher.DECRYPT_MODE, SecretKeySpec(aesKey(num, gen, streams), "AES"), IvParameterSpec(data, 0, 16))
      c.doFinal(data, 16, data.size - 16)
    }
  }

  /** A string as written in the file, encrypted for object [num]. */
  fun string(raw: PdfFile.Raw, num: Int, gen: Int): PdfFile.Raw {
    val sb = StringBuilder("<")
    encrypt(decodeString(raw.text), num, gen, strings).forEach { sb.append("%02X".format(it.toInt() and 0xFF)) }
    return PdfFile.Raw(sb.append('>').toString())
  }

  /** Every string in a value (one that came out of an object stream, where strings are not encrypted one by one). */
  fun strings(v: Any?, num: Int, gen: Int): Any? = when (v) {
    is PdfFile.Dict -> PdfFile.Dict(LinkedHashMap(v.map.mapValues { strings(it.value, num, gen)!! }))
    is PdfFile.Arr -> PdfFile.Arr(v.items.map { strings(it, num, gen)!! }.toMutableList())
    is PdfFile.Raw -> if (v.text.startsWith("(") || v.text.startsWith("<")) string(v, num, gen) else v
    else -> v
  }

  companion object {
    private const val UNSUPPORTED = "This kind of PDF encryption is not supported for signing"
    private const val NEED_PW = "This PDF needs a password to be changed"
    private val METHODS = setOf("None", "V2", "AESV2")
    private val V5_METHODS = setOf("None", "AESV3")
    private val RANDOM = SecureRandom()

    /** A password padded to the 32 bytes the RC4/AES-128 key derivation wants. */
    private fun pad32(pw: ByteArray) = (pw + PAD).copyOf(32)

    /** SHA-256, -384 or -512 by [which] (0, 1, 2): the three AES-256 hash sizes. */
    private fun sha(which: Int, b: ByteArray) =
      MessageDigest.getInstance(when (which) { 1 -> "SHA-384"; 2 -> "SHA-512"; else -> "SHA-256" }).digest(b)

    private fun aesNoPad(mode: Int, key: ByteArray, iv: ByteArray, data: ByteArray): ByteArray {
      val c = Cipher.getInstance("AES/CBC/NoPadding")
      c.init(mode, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
      return c.doFinal(data)
    }

    /** RC4 / AES-128 (V 1, 2, 4): the file key from the user's password, then, if that does not open it, the owner's (Algorithms 2, 7). */
    private fun deriveLegacy(password: ByteArray, o: ByteArray, u: ByteArray, p: Int, id: ByteArray, r: Int, n: Int, metaFalse: Boolean): ByteArray {
      fun keyFrom(padded: ByteArray): ByteArray {
        val md = MessageDigest.getInstance("MD5")
        md.update(padded)
        md.update(o.copyOf(32))
        for (shift in intArrayOf(0, 8, 16, 24)) md.update((p ushr shift).toByte())
        md.update(id)
        if (metaFalse) md.update(ByteArray(4) { -1 })
        var k = md.digest()
        if (r >= 3) repeat(50) { k = md5(k.copyOf(n)) }
        return k.copyOf(n)
      }
      // Would what we write with this key be readable: does it reproduce U?
      fun opens(key: ByteArray): Boolean {
        if (r == 2) return rc4(key, PAD).contentEquals(u.copyOf(32))
        var x = rc4(key, md5(PAD + id))
        for (i in 1..19) x = rc4(ByteArray(key.size) { (key[it].toInt() xor i).toByte() }, x)
        return x.copyOf(16).contentEquals(u.copyOf(16))
      }
      val asUser = keyFrom(pad32(password))
      if (opens(asUser)) return asUser
      // The password may be the owner's: recover the user password it hides, then derive.
      var rc4k = md5(pad32(password))
      if (r >= 3) repeat(50) { rc4k = md5(rc4k.copyOf(n)) }
      rc4k = rc4k.copyOf(n)
      var up = o.copyOf(32)
      if (r == 2) up = rc4(rc4k, up)
      else for (i in 19 downTo 0) up = rc4(ByteArray(rc4k.size) { (rc4k[it].toInt() xor i).toByte() }, up)
      val asOwner = keyFrom(up)
      if (opens(asOwner)) return asOwner
      throw IllegalArgumentException(NEED_PW)
    }

    /** AES-256 (V 5): validate the password against U/O, then unwrap the 32-byte file key from UE/OE (ISO 32000-2 Algorithm 2.A). */
    private fun deriveV5(password: ByteArray, u: ByteArray, ue: ByteArray, o: ByteArray, oe: ByteArray, r: Int): ByteArray {
      val pw = if (password.size > 127) password.copyOf(127) else password
      val uH = u.copyOf(48)
      if (hash2B(pw, uH.copyOfRange(32, 40), ByteArray(0), r).contentEquals(uH.copyOf(32))) {
        return aesNoPad(Cipher.DECRYPT_MODE, hash2B(pw, uH.copyOfRange(40, 48), ByteArray(0), r), ByteArray(16), ue)
      }
      val oH = o.copyOf(48)
      if (hash2B(pw, oH.copyOfRange(32, 40), uH, r).contentEquals(oH.copyOf(32))) {
        return aesNoPad(Cipher.DECRYPT_MODE, hash2B(pw, oH.copyOfRange(40, 48), uH, r), ByteArray(16), oe)
      }
      throw IllegalArgumentException(NEED_PW)
    }

    /** The password-hashing algorithm of AES-256: plain SHA-256 for R5, the hardened iterated hash for R6 (ISO 32000-2 Algorithm 2.B). */
    private fun hash2B(pw: ByteArray, salt: ByteArray, udata: ByteArray, r: Int): ByteArray {
      var k = sha(0, pw + salt + udata)
      if (r < 6) return k
      var round = 0
      while (true) {
        val block = pw + k + udata
        val k1 = ByteArray(block.size * 64)
        for (i in 0 until 64) System.arraycopy(block, 0, k1, i * block.size, block.size)
        val e = aesNoPad(Cipher.ENCRYPT_MODE, k.copyOf(16), k.copyOfRange(16, 32), k1)
        var sum = 0
        for (i in 0 until 16) sum += e[i].toInt() and 0xFF
        k = sha(sum % 3, e)
        round++
        // At least 64 rounds, then stop once the last byte of E is small enough.
        if (round >= 64 && (e[e.size - 1].toInt() and 0xFF) <= round - 32) break
      }
      return k.copyOf(32)
    }
    private val PAD = intArrayOf(
      0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
      0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
    ).map { it.toByte() }.toByteArray()

    private fun md5(b: ByteArray) = MessageDigest.getInstance("MD5").digest(b)
    private fun rc4(k: ByteArray, b: ByteArray) = Cipher.getInstance("ARC4").run {
      init(Cipher.ENCRYPT_MODE, SecretKeySpec(k, "ARC4"))
      doFinal(b)
    }

    /** The bytes of a string as written in a file: (literal) or <hex>. */
    fun decodeString(t: String): ByteArray {
      val out = ByteArrayOutputStream()
      if (t.startsWith("<")) {
        val hex = t.filter { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' }.let { if (it.length % 2 == 1) it + "0" else it }
        for (i in hex.indices step 2) out.write(hex.substring(i, i + 2).toInt(16))
        return out.toByteArray()
      }
      var i = 1
      while (i < t.length - 1) {
        val c = t[i++]
        if (c == '\r') {
          if (i < t.length - 1 && t[i] == '\n') i++
          out.write(10)
        } else if (c != '\\') out.write(c.code)
        else {
          val e = t[i++]
          when (e) {
            'n' -> out.write(10)
            'r' -> out.write(13)
            't' -> out.write(9)
            'b' -> out.write(8)
            'f' -> out.write(12)
            '\r' -> if (i < t.length - 1 && t[i] == '\n') i++
            '\n' -> {}
            in '0'..'7' -> {
              var v = e - '0'
              var k = 0
              while (k < 2 && i < t.length - 1 && t[i] in '0'..'7') {
                v = v * 8 + (t[i++] - '0')
                k++
              }
              out.write(v)
            }
            else -> out.write(e.code)
          }
        }
      }
      return out.toByteArray()
    }
  }
}
