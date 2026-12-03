package expo.modules.pdfreader

/**
 * A book id goes into file names (the sealed chunks, thumbnails, the license)
 * and into the server's URLs. It comes from JavaScript, and so from anything
 * the app passes on (a deep link, a server's list): "../../files" would turn
 * the clean-up of a refused book into deleting the app's own folders. Only the
 * ids a server makes are let through: letters, digits, "-" and "_".
 */
object BookId {
  private val PATTERN = Regex("^[A-Za-z0-9_-]{1,64}$")

  fun isValid(id: String): Boolean = PATTERN.matches(id)

  /** The id itself, or IllegalArgumentException. */
  fun check(id: String): String {
    require(isValid(id)) { "Not a book id: ${id.take(80)}" }
    return id
  }
}
