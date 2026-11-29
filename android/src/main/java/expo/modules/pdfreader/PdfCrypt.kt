package expo.modules.pdfreader

import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The standard security handler of an encrypted PDF that opens without a
 * password (RC4 and AES-128: V 1, 2 and 4): what is appended to the file has
 * to be encrypted like the rest. It also says what the owner allows, which
 * signing respects. Files that need a password, or use AES-256, are refused.
 */
class PdfCrypt(dict: PdfFile.Dict, id: ByteArray, resolve: (Any?) -> Any?) {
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
      4 -> { strings = method("StrF"); streams = method("StmF") }
      else -> throw IllegalArgumentException(UNSUPPORTED)
    }
    require(strings in METHODS && streams in METHODS) { UNSUPPORTED }
    val n = when (v) { 1 -> 5; 2 -> num("Length", 40) / 8; else -> 16 }
    require(n in 5..16) { UNSUPPORTED }
    val md = MessageDigest.getInstance("MD5")
    md.update(PAD)
    md.update(str("O").copyOf(32))
    for (shift in intArrayOf(0, 8, 16, 24)) md.update((p ushr shift).toByte())
    md.update(id)
    if (r >= 4 && (resolve(dict["EncryptMetadata"]) as? PdfFile.Raw)?.text == "false") md.update(ByteArray(4) { -1 })
    var k = md.digest()
    if (r >= 3) repeat(50) { k = md5(k.copyOf(n)) }
    key = k.copyOf(n)
    // Is the empty password the right one? Otherwise what we write could not be read.
    val u = str("U")
    val ok = if (r == 2) rc4(key, PAD).contentEquals(u.copyOf(32)) else {
      var x = rc4(key, md5(PAD + id))
      for (i in 1..19) x = rc4(ByteArray(key.size) { (key[it].toInt() xor i).toByte() }, x)
      x.copyOf(16).contentEquals(u.copyOf(16))
    }
    require(ok) { "This PDF needs a password to be changed" }
  }

  private fun objectKey(num: Int, gen: Int, method: String): ByteArray {
    val extra = byteArrayOf(num.toByte(), (num shr 8).toByte(), (num shr 16).toByte(), gen.toByte(), (gen shr 8).toByte())
    val salt = if (method == "AESV2") "sAlT".toByteArray() else ByteArray(0)
    return md5(key + extra + salt).copyOf(minOf(key.size + 5, 16))
  }

  private fun encrypt(data: ByteArray, num: Int, gen: Int, method: String): ByteArray = when (method) {
    "None" -> data
    "V2" -> rc4(objectKey(num, gen, method), data)
    else -> {
      val iv = ByteArray(16).also { RANDOM.nextBytes(it) }
      val c = Cipher.getInstance("AES/CBC/PKCS5Padding")
      c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(objectKey(num, gen, method), "AES"), IvParameterSpec(iv))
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
      c.init(Cipher.DECRYPT_MODE, SecretKeySpec(objectKey(num, gen, streams), "AES"), IvParameterSpec(data, 0, 16))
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
    private val METHODS = setOf("None", "V2", "AESV2")
    private val RANDOM = SecureRandom()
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
