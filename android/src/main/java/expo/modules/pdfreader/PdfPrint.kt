package expo.modules.pdfreader

import android.content.Context
import android.graphics.Bitmap
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Prints a PDF file through the system print framework (`PrintManager`). The
 * module prints a file by path; the view prints whatever is open, reading a URL
 * or a sealed book into a temporary file first.
 *
 * The framework does not tell the adapter whether the user confirmed or
 * cancelled the dialog, so `done(true)` fires once the dialog is dismissed and
 * `done(false)` only when writing the document failed.
 */
object PdfPrint {
  /** Print a file on disk. Call on the UI thread with an Activity context. */
  fun print(context: Context, file: File, jobName: String, done: (Boolean) -> Unit) =
    print(context, jobName, { FileInputStream(file) }, done)

  /** Print a PDF held in memory. Call on the UI thread with an Activity context. */
  fun print(context: Context, bytes: ByteArray, jobName: String, done: (Boolean) -> Unit) =
    print(context, jobName, { ByteArrayInputStream(bytes) }, done)

  /**
   * Print an image, scaled to fit the page. Call on the UI thread with an
   * Activity context. The framework does not report whether the user confirmed,
   * so `done(true)` fires once the dialog is dismissed.
   */
  fun printImage(context: Context, bitmap: Bitmap, jobName: String, done: (Boolean) -> Unit) {
    val helper = androidx.print.PrintHelper(context)
    helper.scaleMode = androidx.print.PrintHelper.SCALE_MODE_FIT
    helper.printBitmap(jobName, bitmap) { done(true) }
  }

  private fun print(context: Context, jobName: String, open: () -> InputStream, done: (Boolean) -> Unit) {
    val manager = context.getSystemService(Context.PRINT_SERVICE) as PrintManager
    val once = AtomicBoolean(false)
    fun finish(ok: Boolean) { if (once.compareAndSet(false, true)) done(ok) }
    val adapter = object : PrintDocumentAdapter() {
      override fun onLayout(
        oldAttributes: PrintAttributes?,
        newAttributes: PrintAttributes,
        cancellationSignal: CancellationSignal?,
        callback: LayoutResultCallback,
        extras: Bundle?,
      ) {
        if (cancellationSignal?.isCanceled == true) { callback.onLayoutCancelled(); return }
        val info = PrintDocumentInfo.Builder(jobName)
          .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
          .build()
        callback.onLayoutFinished(info, oldAttributes != newAttributes)
      }

      override fun onWrite(
        pages: Array<out PageRange>?,
        destination: ParcelFileDescriptor,
        cancellationSignal: CancellationSignal?,
        callback: WriteResultCallback,
      ) {
        try {
          open().use { input ->
            FileOutputStream(destination.fileDescriptor).use { output ->
              val buf = ByteArray(1 shl 16)
              while (true) {
                if (cancellationSignal?.isCanceled == true) { callback.onWriteCancelled(); return }
                val n = input.read(buf)
                if (n < 0) break
                output.write(buf, 0, n)
              }
            }
          }
          callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
        } catch (e: Exception) {
          callback.onWriteFailed(e.message)
          finish(false)
        }
      }

      override fun onFinish() { finish(true) }
    }
    manager.print(jobName, adapter, PrintAttributes.Builder().build())
  }
}
