package expo.modules.pdfreader

import android.graphics.Bitmap
import android.os.Debug
import android.os.SystemClock
import android.util.Log
import android.graphics.RectF
import android.security.KeyChain
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream

/**
 * Spike: measures how fast PDFium opens and renders a document, from a local
 * file or over HTTP ranges. The reader view comes after these numbers.
 */
class PdfReaderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ExpoPdfReader")

    // Undo and redo became possible or not (AnnotationHistory).
    Events("onHistoryChange", "onFileProgress", "onCacheProgress")
    OnStartObserving("onHistoryChange") {
      appContext.reactContext?.let { AnnotationStore.get(it).history.addListener(historyListener) }
    }
    OnStopObserving("onHistoryChange") {
      appContext.reactContext?.let { AnnotationStore.get(it).history.removeListener(historyListener) }
    }
    AsyncFunction("historyState") { doc: String -> store().history.state(doc) }
    AsyncFunction("undo") { doc: String -> store().history.undo(doc) }
    AsyncFunction("redo") { doc: String -> store().history.redo(doc) }
    /** The signed copy at `path` was sent: its signing can no longer be undone. */
    AsyncFunction("markSent") { path: String -> store().history.markSent(path.removePrefix("file://")) }

    AsyncFunction("benchmark") { source: String, options: Map<String, Any?> ->
      benchmark(source, options)
    }

    // --- secure server (server/README.md) -----------------------------------
    AsyncFunction("secureLogin") { server: String, email: String, password: String, options: Map<String, Any?>? ->
      @Suppress("UNCHECKED_CAST")
      val pins = (options?.get("pins") as? List<String>)?.toSet() ?: emptySet()
      val c = SecureClient(server, filesDir(), pins, options?.get("licenseKey") as? String)
      appContext.reactContext?.let { ctx ->
        c.integrity = { IntegrityCheck.collect(ctx) }
        val project = (options?.get("cloudProjectNumber") as? Number)?.toLong()
        if (project != null && PlayIntegrity.available()) c.playIntegrity = { nonce -> PlayIntegrity.token(ctx, nonce, project) }
      }
      c.login(email, password)
      client = c
      ReaderDocument.client = c
      mapOf("deviceId" to c.deviceId, "offline" to c.offline)
    }

    AsyncFunction("secureBooks") {
      val list = requireClient().books()
      appContext.reactContext?.applicationContext?.let { c -> Covers.keepOnly(c, (0 until list.length()).map { list.getJSONObject(it).getString("id") }) }
      (0 until list.length()).map { i ->
        val b = list.getJSONObject(i)
        mapOf("id" to b.getString("id"), "title" to b.getString("title"), "fileSize" to b.getLong("fileSize"), "chunkCount" to b.getInt("chunkCount"))
      }
    }

    /** The account's paid features (subscriptions.js): a signed, device-bound token, cached for offline. */
    AsyncFunction("secureSubscription") {
      val s = requireClient().subscription()
      val f = s.optJSONObject("features") ?: org.json.JSONObject()
      mapOf(
        "tier" to s.optString("tier", "free"),
        "features" to mapOf("drm" to f.optBoolean("drm", false), "signing" to f.optBoolean("signing", false)),
        "expiresAt" to s.optLong("expiresAt", 0L),
        "subscriptionEndsAt" to s.optLong("subscriptionEndsAt", 0L),
      )
    }

    /** Opens a sealed book through the secure client and measures like `benchmark`. */
    AsyncFunction("secureBenchmark") { bookId: String, options: Map<String, Any?> ->
      val c = requireClient()
      val t = now()
      val license = c.license(bookId)
      val licenseMs = ms(t)
      val t2 = now()
      val source = SealedRangeSource(c, license, cacheDir())
      val unwrapMs = ms(t2)
      val result = benchmark("secure:$bookId", options, source)
      result + mapOf(
        "licenseMs" to licenseMs,
        "unwrapMs" to unwrapMs,
        "licenseExpiresAt" to license.getLong("expiresAt"),
        "cachedChunksAtOpen" to source.cachedChunksAtOpen,
        "chunksFromNetwork" to source.networkChunks.get(),
        "chunksFromDisk" to source.diskChunks.get(),
      )
    }

    Function("secureClearCache") { SealedRangeSource.clearCache(cacheDir()) }

    // --- annotations (AnnotationStore) -------------------------------------------
    // light: handwriting without its strokes (signatures keep theirs), for lists.
    AsyncFunction("annotationsList") { doc: String, light: Boolean? -> store().list(doc).map { AnnotationStore.toMap(it, strokes = light != true) } }
    AsyncFunction("annotationsPut") { a: Map<String, Any?> -> AnnotationStore.toMap(store().put(AnnotationStore.fromMap(a))) }
    // What was deleted and can still be given back (deletions are versions, see AnnotationHistory).
    AsyncFunction("annotationsDeleted") { doc: String, light: Boolean? ->
      store().list(doc, includeDeleted = true).filter { it.deleted }.sortedByDescending { it.updatedAt }.map { AnnotationStore.toMap(it, strokes = light != true) }
    }
    AsyncFunction("annotationsRestore") { id: String ->
      val s = store()
      s.get(id)?.takeIf { it.deleted }?.let { AnnotationStore.toMap(s.put(it.copy(deleted = false))) }
    }
    Function("detectText") { text: String ->
      TextPatterns.find(text).map { mapOf("kind" to it.kind, "value" to it.value, "start" to it.start, "end" to it.end) }
    }

    AsyncFunction("annotationsDelete") { id: String -> store().delete(id) }
    // Several at once: one step to undo.
    AsyncFunction("annotationsDeleteAll") { doc: String, ids: List<String> -> store().run { history.group(doc) { ids.forEach { delete(it) } } } }

    // --- signatures kept on the phone (SignatureStore) ------------------------------
    AsyncFunction("signaturesList") { signatures().list() }
    AsyncFunction("signaturesSave") { s: Map<String, Any?> -> signatures().save(s) }
    AsyncFunction("signaturesRemove") { id: String -> signatures().remove(id) }

    /** The copies a file was made through, last first: what each step put in it. */
    AsyncFunction("fileOrigin") { path: String ->
      val out = ArrayList<Map<String, Any?>>()
      var p = path.removePrefix("file://")
      while (out.size < 20) {
        val o = store().origin(p) ?: break
        val items = store().originItems(o)
        val input = o.getString("input")
        out += mapOf(
          "path" to p, "action" to o.getString("action"), "input" to input, "inputExists" to File(input).exists(),
          "sent" to o.optBoolean("sent"), "signer" to o.optString("signer"), "at" to o.optDouble("at"),
          "pages" to if (o.getString("action") == "sign") listOfNotNull(o.optInt("page", -1).takeIf { it >= 0 }) else items.map { it.page },
        )
        p = input
      }
      out
    }
    AsyncFunction("revertFile") { path: String -> store().history.revertFile(path.removePrefix("file://")) }
    /** Adds the page's bookmark, or removes it. Returns true when the page is now bookmarked. */
    AsyncFunction("toggleBookmark") { doc: String, page: Int, title: String? ->
      val s = store()
      val existing = s.bookmark(doc, page)
      if (existing != null) {
        s.delete(existing.id)
        false
      } else {
        s.put(AnnotationStore.Annotation(id = "", doc = doc, page = page, kind = "bookmark", color = 0xFFE53935.toInt(), note = title ?: ""))
        true
      }
    }
    /** What a library shows of a document: cover, color, pages, key (Covers). */
    AsyncFunction("documentCover") { source: Map<String, Any?>, promise: Promise ->
      val ctx = appContext.reactContext?.applicationContext ?: throw IllegalStateException("No context")
      Covers.io.execute {
        try {
          promise.resolve(Covers.info(ctx, source))
        } catch (t: Throwable) {
          promise.reject("ERR_COVER", t.message ?: t.javaClass.simpleName, t)
        }
      }
    }
    // Offline cache of whole remote PDFs (PdfCache in src/index.ts).
    AsyncFunction("cacheDownload") { source: Map<String, Any?>, id: String, promise: Promise ->
      Covers.io.execute {
        try {
          val url = (source["uri"] as? String)?.takeIf { it.startsWith("http") }
            ?: throw IllegalArgumentException("cache source needs an http(s) uri")
          @Suppress("UNCHECKED_CAST")
          val headers = (source["headers"] as? Map<String, String>) ?: emptyMap()
          val cache = (source["cache"] as? String)?.takeIf { it == "session" || it == "persistent" } ?: "persistent"
          val maxAge = (source["maxAgeMs"] as? Number)?.toDouble()
          val entry = PdfCache.of(cacheDir()).download(url, headers, cache, maxAge, source["cacheKey"] as? String, id) { loaded, total ->
            sendEvent("onCacheProgress", mapOf("id" to id, "loaded" to loaded.toDouble(), "total" to maxOf(total, 0L).toDouble()))
          }
          promise.resolve(entry)
        } catch (t: Throwable) {
          promise.reject("ERR_CACHE", t.message ?: t.javaClass.simpleName, t)
        }
      }
    }
    Function("cacheCancel") { id: String -> PdfCache.of(cacheDir()).cancel(id) }
    AsyncFunction("cacheEvict") { source: Map<String, Any?> ->
      val url = source["uri"] as? String ?: throw IllegalArgumentException("cache source needs a uri")
      @Suppress("UNCHECKED_CAST")
      val headers = (source["headers"] as? Map<String, String>) ?: emptyMap()
      PdfCache.of(cacheDir()).evict(url, headers, source["cacheKey"] as? String)
    }
    Function("cacheClear") { PdfCache.of(cacheDir()).clear() }

    AsyncFunction("readingProgress") { doc: String ->
      store().progress(doc)?.let { mapOf("page" to it.page, "pageCount" to it.pageCount, "readPages" to it.read.cardinality(), "updatedAt" to it.updatedAt.toDouble()) }
    }
    // --- links (LinkSafety, PageTargets) --------------------------------------------
    /** What the phone makes of a link by itself (no network). */
    Function("analyzeLink") { url: String, shown: String? -> LinkSafety.toMap(LinkSafety.analyze(url, shown)) }

    /** The server's verdict (block list, Google Safe Browsing); "unknown" when offline or not signed in. */
    AsyncFunction("checkLink") { url: String ->
      val c = client ?: return@AsyncFunction mapOf("verdict" to "unknown", "source" to "offline")
      try {
        val r = c.request("POST", "/v1/links/check", org.json.JSONObject().put("url", LinkSafety.normalize(url)))
        if (r.status != 200) mapOf("verdict" to "unknown", "source" to "error", "status" to r.status) else AnnotationStore.jsonToMap(r.json())
      } catch (_: java.io.IOException) {
        mapOf("verdict" to "unknown", "source" to "offline")
      }
    }

    /**
     * Opens a link, calls a number (the dialer, never a direct call), writes an
     * email, or adds a date to the calendar. A dangerous link opens only with
     * `force`, and schemes other than http, https, mailto and tel never do.
     */
    AsyncFunction("openTarget") { kind: String, value: String, force: Boolean? ->
      val activity = appContext.currentActivity ?: throw IllegalStateException("No activity")
      val intent = when (kind) {
        "uri", "email" -> {
          val url = if (kind == "email" && !value.startsWith("mailto:", true)) "mailto:$value" else LinkSafety.normalize(value)
          val v = LinkSafety.analyze(url)
          if (v.scheme !in setOf("http", "https", "mailto", "tel")) {
            throw expo.modules.kotlin.exception.CodedException("ERR_UNSAFE_LINK", "“${v.scheme}:” links are never opened", null)
          }
          if (v.level == "danger" && force != true) {
            throw expo.modules.kotlin.exception.CodedException("ERR_UNSAFE_LINK", v.reasons.joinToString("; ") { it.text }, null)
          }
          android.content.Intent(if (v.scheme == "mailto") android.content.Intent.ACTION_SENDTO else android.content.Intent.ACTION_VIEW, android.net.Uri.parse(LinkSafety.forOpening(url)))
            .addCategory(android.content.Intent.CATEGORY_BROWSABLE)
        }
        "phone" -> android.content.Intent(android.content.Intent.ACTION_DIAL, android.net.Uri.parse("tel:" + value.filter { it.isDigit() || it == '+' }))
        // A search in the maps app: it shows the place, it goes nowhere by itself.
        "address" -> android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("geo:0,0?q=" + android.net.Uri.encode(value)))
        "date" -> {
          val day = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).parse(value)?.time ?: throw IllegalArgumentException("Not a date: $value")
          android.content.Intent(android.content.Intent.ACTION_INSERT)
            .setData(android.provider.CalendarContract.Events.CONTENT_URI)
            .putExtra(android.provider.CalendarContract.EXTRA_EVENT_BEGIN_TIME, day)
            .putExtra(android.provider.CalendarContract.EXTRA_EVENT_ALL_DAY, true)
        }
        else -> throw IllegalArgumentException("Cannot open a $kind")
      }
      try {
        activity.startActivity(intent)
      } catch (_: android.content.ActivityNotFoundException) {
        throw expo.modules.kotlin.exception.CodedException("ERR_NO_APP", "No app on this phone can open it", null)
      }
    }

    /** Asks the AI assistant of the sample server (POST /v1/ai/ask) about pages of a document. */
    AsyncFunction("aiAsk") { body: Map<String, Any?> ->
      val c = client ?: throw expo.modules.kotlin.exception.CodedException(
        "ERR_NOT_SIGNED_IN", "Not signed in to the server (it may have been off when the app started)", null,
      )
      val r = try {
        c.request("POST", "/v1/ai/ask", org.json.JSONObject(body))
      } catch (e: java.io.IOException) {
        throw expo.modules.kotlin.exception.CodedException("ERR_OFFLINE", "Cannot reach the server: it may be off, or this phone is offline", e)
      }
      val json = try {
        r.json()
      } catch (_: Exception) {
        org.json.JSONObject()
      }
      if (r.status != 200) {
        // A coded error: JS sees the server's message as is (and the code to branch on).
        throw expo.modules.kotlin.exception.CodedException(
          "ERR_AI_${r.status}",
          json.optString("message").ifEmpty { json.optString("error").ifEmpty { "AI request failed (HTTP ${r.status})" } },
          null,
        )
      }
      AnnotationStore.jsonToMap(json)
    }

    /** Backs up to the sample server and brings back other devices' changes. */
    AsyncFunction("annotationsSync") { AnnotationSync.sync(requireClient(), store()) }
    /** For apps with their own backend: what changed since the last export, as JSON-able maps. */
    AsyncFunction("annotationsExport") {
      val (a, p) = store().dirty()
      mapOf(
        "annotations" to a.map(AnnotationStore::toMap),
        "progress" to p.map { AnnotationStore.jsonToMap(AnnotationStore.progressToJson(it)) },
      )
    }
    AsyncFunction("annotationsMarkExported") { ids: List<String> ->
      val s = store()
      val (a, p) = s.dirty()
      s.markSent(a.filter { it.id in ids }, p.filter { "progress:" + it.doc in ids })
    }
    AsyncFunction("annotationsImport") { items: List<Map<String, Any?>> ->
      store().applyRemote(items.map { AnnotationStore.fromMap(it) }, emptyList())
    }

    // Full screen: the status and navigation bars hide; a swipe from the edge shows them for a moment.
    AsyncFunction("setImmersive") { on: Boolean ->
      val window = appContext.currentActivity?.window ?: return@AsyncFunction
      if (android.os.Build.VERSION.SDK_INT >= 30) {
        val c = window.insetsController ?: return@AsyncFunction
        if (on) {
          c.systemBarsBehavior = android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
          c.hide(android.view.WindowInsets.Type.systemBars())
        } else c.show(android.view.WindowInsets.Type.systemBars())
      } else {
        @Suppress("DEPRECATION")
        val keep = window.decorView.systemUiVisibility and (android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR or android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = keep or if (on) {
          android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or android.view.View.SYSTEM_UI_FLAG_FULLSCREEN or
            android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
            android.view.View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or android.view.View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        } else {
          android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE or android.view.View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
            android.view.View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        }
      }
    }.runOnQueue(Queues.MAIN)

    // The status and navigation bars' heights in dp, for bars drawn under them (edge to edge).
    Function("systemInsets") {
      val activity = appContext.currentActivity
      val d = activity?.resources?.displayMetrics?.density ?: 1f
      @Suppress("DEPRECATION")
      val i = activity?.window?.decorView?.rootWindowInsets
      @Suppress("DEPRECATION")
      mapOf("top" to ((i?.systemWindowInsetTop ?: 0) / d).toDouble(), "bottom" to ((i?.systemWindowInsetBottom ?: 0) / d).toDouble())
    }

    // The phone's dark theme setting: dark, light, or auto (by the time of day).
    Function("systemNightMode") {
      val ctx = appContext.reactContext ?: return@Function "light"
      val ui = ctx.getSystemService(android.content.Context.UI_MODE_SERVICE) as android.app.UiModeManager
      when (ui.nightMode) {
        android.app.UiModeManager.MODE_NIGHT_YES -> "dark"
        android.app.UiModeManager.MODE_NIGHT_NO -> "light"
        else -> "auto"
      }
    }

    // The navigation bar's color, and dark or light buttons on it (Android 8+).
    AsyncFunction("setNavigationBar") { color: String, darkButtons: Boolean ->
      val window = appContext.currentActivity?.window ?: return@AsyncFunction
      @Suppress("DEPRECATION")
      window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION)
      window.addFlags(android.view.WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
      // No gray scrim over a color of ours (Android 10+ adds one to transparent bars).
      if (android.os.Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
      @Suppress("DEPRECATION")
      window.navigationBarColor = android.graphics.Color.parseColor(color)
      if (android.os.Build.VERSION.SDK_INT >= 30) {
        val flag = android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(if (darkButtons) flag else 0, flag)
      } else if (android.os.Build.VERSION.SDK_INT >= 26) {
        @Suppress("DEPRECATION")
        val v = window.decorView.systemUiVisibility
        @Suppress("DEPRECATION")
        val flag = android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = if (darkButtons) v or flag else v and flag.inv()
      }
    }.runOnQueue(Queues.MAIN)

    // The reader's preferences (theme, layout, text size…), as one JSON string, on this device.
    Function("getPreferences") {
      val ctx = appContext.reactContext ?: return@Function null
      ctx.getSharedPreferences("expo-pdf-reader", android.content.Context.MODE_PRIVATE).getString("preferences", null)
    }
    Function("setPreferences") { json: String ->
      val ctx = appContext.reactContext ?: return@Function
      ctx.getSharedPreferences("expo-pdf-reader", android.content.Context.MODE_PRIVATE).edit().putString("preferences", json).apply()
    }

    Function("copyText") { text: String ->
      val ctx = appContext.reactContext ?: throw IllegalStateException("The app is closing")
      val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
      // Text from a document: not shown in the clipboard preview (Android 13+).
      val clip = android.content.ClipData.newPlainText("PDF", text)
      clip.description.extras = android.os.PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
      cm.setPrimaryClip(clip)
    }

    /** PDFs in the app's own folders (external files: adb push, a file manager; and files/signed). */
    AsyncFunction("localPdfs") {
      val ctx = appContext.reactContext ?: return@AsyncFunction emptyList<Map<String, Any>>()
      listOfNotNull(ctx.getExternalFilesDir(null), java.io.File(ctx.filesDir, "documents").apply { mkdirs() })
        .flatMap { d -> d.listFiles { f -> f.isFile && f.name.endsWith(".pdf", ignoreCase = true) }?.toList() ?: emptyList() }
        .sortedByDescending { it.lastModified() }
        .map { mapOf("path" to it.absolutePath, "name" to it.name, "bytes" to it.length().toDouble(), "modifiedAt" to it.lastModified().toDouble()) }
    }

    // --- signing (PdfSigner) -------------------------------------------------------
    /** The system picker of certificates installed in Android; resolves to an alias, or null. */
    AsyncFunction("chooseCertificate") { promise: Promise ->
      val activity = appContext.currentActivity ?: throw IllegalStateException("No activity")
      KeyChain.choosePrivateKeyAlias(activity, { alias -> promise.resolve(alias) }, arrayOf("RSA", "EC"), null, null, -1, null)
    }
    /** Handwriting into the PDF: the document's ink annotations (or those listed) become page content. */
    AsyncFunction("writeInkToPdf") { input: String, output: String, doc: String, ids: List<String>?, options: Map<String, Any?>?, promise: Promise -> heavy(promise) {
      requireNewFile(input, output)
      val s = store()
      val inks = s.list(doc).filter { it.kind == "ink" && (ids == null || it.id in ids) }
      require(inks.isNotEmpty()) { "Nothing written by hand on this document" }
      PdfSigner.burnInk(input.removePrefix("file://"), output.removePrefix("file://"), inks, options?.get("documentPassword") as? String ?: "") { fileProgress(output, it) }
      s.setOrigin(output.removePrefix("file://"), "handwriting", input.removePrefix("file://"), inks)
      // Now part of the document: no longer drawn over it. One undo step
      // deletes the copy and gives the strokes back.
      inks.forEach { s.put(it.copy(deleted = true), record = false) }
      s.history.pushFile(doc, AnnotationHistory.FileStep("handwriting", input.removePrefix("file://"), output.removePrefix("file://"), inks))
      mapOf("path" to output, "strokes" to inks.sumOf { it.strokes.size })
    } }
    AsyncFunction("signPdf") { input: String, output: String, options: Map<String, Any?>, promise: Promise -> heavy(promise) {
      requireNewFile(input, output)
      val ctx = appContext.reactContext ?: throw IllegalStateException("No context")
      // Trusted signing: the device key is certified on demand by the server's
      // CA (the `signing` feature), and the signature is timestamped so it
      // outlasts that short-lived cert.
      var timestamp: (ByteArray) -> ByteArray? = { null }
      var dss: PdfSigner.Dss? = null
      val identity = when {
        options["trusted"] == true -> {
          val c = requireClient()
          val issued = c.signingCertificate(DocSigner.csrPem())
          val chain = buildList {
            add(issued.getString("certificate"))
            issued.optJSONArray("chain")?.let { a -> for (i in 0 until a.length()) add(a.getString(i)) }
          }
          timestamp = { hash -> c.timestamp(hash)?.let { Base64.decode(it, Base64.NO_WRAP) } }
          val id = DocSigner.identity(chain)
          // Long-term validation (PAdES-LT): embed the signer's own chain plus
          // the server bundle (CA + TSA leaf, and the CRL), deduped, as a DSS.
          c.validationMaterial()?.let { (vCerts, vCrls) ->
            val seen = HashSet<String>()
            val certs = (id.chain.map { it.encoded } + vCerts).filter { seen.add(Base64.encodeToString(it, Base64.NO_WRAP)) }
            dss = PdfSigner.Dss(certs, vCrls)
          }
          id
        }
        options["alias"] is String -> PdfSigner.fromKeyChain(ctx, options["alias"] as String)
        options["pkcs12"] is String -> PdfSigner.fromPkcs12((options["pkcs12"] as String).removePrefix("file://"), options["password"] as? String ?: "")
        else -> throw IllegalArgumentException("Pass a certificate: trusted (the subscription CA), alias (chooseCertificate) or pkcs12 + password")
      }
      val rect = (options["rect"] as? List<*>)?.map { (it as Number).toFloat() }?.let { RectF(it[0], it[1], it[2], it[3]) }
      val name = PdfSigner.signDigital(
        ctx, input.removePrefix("file://"), output.removePrefix("file://"), identity,
        PdfSigner.Options(
          page = (options["page"] as? Number)?.toInt() ?: 0, rect = rect,
          reason = options["reason"] as? String ?: "", location = options["location"] as? String ?: "",
          contact = options["contact"] as? String ?: "",
          stamp = (options["stampLabels"] as? Map<*, *>).orEmpty().mapNotNull { (k, v) -> if (k is String && v is String) k to v else null }.toMap(),
        ),
        dss,
        archival = options["trusted"] == true,
        password = options["documentPassword"] as? String ?: "",
        timestamp = timestamp,
      ) { fileProgress(output, it) }
      store().setOrigin(output.removePrefix("file://"), "sign", input.removePrefix("file://"), emptyList(), name, (options["page"] as? Number)?.toInt() ?: 0)
      // A draft until sent (markSent): undoing it deletes the copy.
      (options["doc"] as? String)?.let { doc ->
        store().history.pushFile(doc, AnnotationHistory.FileStep("sign", input.removePrefix("file://"), output.removePrefix("file://"), emptyList()))
      }
      mapOf("path" to output, "signer" to name)
    } }
    /**
     * Archive-timestamp renewal (PAdES-LTA): append a fresh DSS (the current
     * CRL) and a new document timestamp over the whole document, so an
     * already-signed file stays verifiable as its earlier timestamp's
     * certificate ages. Uses the subscription TSA — needs secureLogin and the
     * `signing` feature, like trusted signing.
     */
    AsyncFunction("extendSignature") { input: String, output: String, options: Map<String, Any?>?, promise: Promise -> heavy(promise) {
      requireNewFile(input, output)
      val c = requireClient()
      val timestamp: (ByteArray) -> ByteArray? = { hash -> c.timestamp(hash)?.let { Base64.decode(it, Base64.NO_WRAP) } }
      val dss = c.validationMaterial()?.let { (vCerts, vCrls) -> PdfSigner.Dss(vCerts, vCrls) }
      try {
        PdfSigner.addDocTimestamp(input.removePrefix("file://"), output.removePrefix("file://"), timestamp, dss, options?.get("documentPassword") as? String ?: "") { fileProgress(output, it) }
      } catch (e: PdfSigner.NoTimestamp) {
        throw IllegalStateException("The timestamp service did not answer — a signing subscription is required to extend a signature")
      }
      store().setOrigin(output.removePrefix("file://"), "extend", input.removePrefix("file://"), emptyList())
      mapOf("path" to output)
    } }
    /** Checks the digital signatures of a PDF file (see PdfSignatures). */
    AsyncFunction("verifyPdf") { path: String, roots: List<String>?, promise: Promise -> heavy(promise) {
      val p = path.removePrefix("file://")
      val handle = Pdfium.openPath(p, null)
      require(handle != 0L) { "PDFium could not open the document (error ${Pdfium.lastError()})" }
      val found = try {
        PdfSignatures.collect(handle)
      } finally {
        Pdfium.close(handle)
      }
      run {
        java.io.RandomAccessFile(p, "r").use { f ->
          PdfSignatures.check(found, f.length(), { pos, len ->
            ByteArray(len).also { b -> f.seek(pos); f.readFully(b) }
          }, parseRoots(roots))
        }
      }
    } }

    AsyncFunction("mergePdfs") { inputs: List<Map<String, Any?>>, output: String, promise: Promise -> heavy(promise) {
      require(inputs.isNotEmpty()) { "No input files to merge" }
      val o = output.removePrefix("file://")
      val paths = Array(inputs.size) { "" }
      val passwords = arrayOfNulls<String>(inputs.size)
      val pages = arrayOfNulls<IntArray>(inputs.size)
      inputs.forEachIndexed { k, item ->
        val path = item["path"] as? String ?: throw IllegalArgumentException("Each input needs a path")
        requireNewFile(path, output)
        paths[k] = path.removePrefix("file://")
        passwords[k] = item["password"] as? String
        pages[k] = (item["pages"] as? List<*>)?.map { (it as Number).toInt() }?.toIntArray()
      }
      val count = Pdfium.mergePdfs(paths, passwords, pages, o)
      require(count >= 0) { "Could not merge the PDFs (a file is unreadable, needs a password, or a page index is out of range)" }
      mapOf("path" to output, "pageCount" to count)
    } }
    AsyncFunction("printPdf") { source: Map<String, Any?>, options: Map<String, Any?>?, promise: Promise ->
      val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject("ERR_PRINT", "No activity to print from", null)
      val jobName = options?.get("jobName") as? String
      val base64 = source["base64"] as? String
      if (base64 != null) {
        val bytes = try {
          android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
        } catch (e: IllegalArgumentException) {
          return@AsyncFunction promise.reject("ERR_PRINT", "source base64 is not valid base64", null)
        }
        if (bytes.isEmpty()) return@AsyncFunction promise.reject("ERR_PRINT", "source base64 is empty", null)
        activity.runOnUiThread { PdfPrint.print(activity, bytes, jobName ?: "Document") { completed -> promise.resolve(mapOf("completed" to completed)) } }
        return@AsyncFunction
      }
      val file = java.io.File((source["path"] as? String ?: "").removePrefix("file://"))
      if (!file.isFile) return@AsyncFunction promise.reject("ERR_PRINT", "No PDF file at ${file.path}", null)
      val name = jobName ?: file.name
      activity.runOnUiThread { PdfPrint.print(activity, file, name) { completed -> promise.resolve(mapOf("completed" to completed)) } }
    }
    AsyncFunction("printImage") { source: Map<String, Any?>, options: Map<String, Any?>?, promise: Promise ->
      val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject("ERR_PRINT", "No activity to print from", null)
      val name = (options?.get("jobName") as? String) ?: "Image"
      val base64 = source["base64"] as? String
      val bitmap = try {
        if (base64 != null) {
          val bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
          android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        } else {
          android.graphics.BitmapFactory.decodeFile((source["path"] as? String ?: "").removePrefix("file://"))
        }
      } catch (e: Exception) {
        null
      } ?: return@AsyncFunction promise.reject("ERR_PRINT", "source is not a valid image", null)
      activity.runOnUiThread { PdfPrint.printImage(activity, bitmap, name) { completed -> promise.resolve(mapOf("completed" to completed)) } }
    }

    View(PdfReaderView::class) {
      Events("onLoad", "onPageChange", "onError", "onPageError", "onSelectionChange", "onAnnotationPress", "onPagePress", "onAutoScroll", "onLinkPress", "onBookmarkToggle", "onSignatureEdit", "onFormChange")
      Prop("source") { view: PdfReaderView, source: Map<String, Any?>? -> view.setSource(source) }
      Prop("mode") { view: PdfReaderView, mode: String? -> view.setMode(mode) }
      Prop("facingCover") { view: PdfReaderView, on: Boolean? -> view.setFacingCover(on) }
      Prop("snapToPage") { view: PdfReaderView, on: Boolean? -> view.setSnapToPage(on) }
      Prop("pageDirection") { view: PdfReaderView, d: String? -> view.setPageDirection(d) }
      Prop("bookmarkCorner") { view: PdfReaderView, on: Boolean? -> view.setBookmarkCorner(on) }
      Prop("initialPage") { view: PdfReaderView, page: Int? -> view.setInitialPage(page) }
      Prop("tool") { view: PdfReaderView, tool: String? -> view.setTool(tool) }
      Prop("signatureEditing") { view: PdfReaderView, on: Boolean? -> view.setSignatureEditing(on) }
      AsyncFunction("placeSignature") { view: PdfReaderView, s: Map<String, Any?>, promise: Promise ->
        view.whenReady { ready -> promise.resolve(if (ready) view.placeSignature(s) else null) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("showAnnotation") { view: PdfReaderView, id: String -> view.showAnnotation(id) }.runOnQueue(Queues.MAIN)
      AsyncFunction("endSignatureEdit") { view: PdfReaderView -> view.endEdit() }.runOnQueue(Queues.MAIN)
      Prop("inkColor") { view: PdfReaderView, color: String? -> view.setInkColor(color) }
      Prop("inkWidth") { view: PdfReaderView, width: Double? -> view.setInkWidth(width) }
      Prop("minimap") { view: PdfReaderView, on: Boolean? -> view.setMinimap(on) }
      Prop("noteDisplay") { view: PdfReaderView, display: String? -> view.setNoteDisplay(display) }
      Prop("minimapAutoHide") { view: PdfReaderView, on: Boolean? -> view.setMinimapAutoHide(on) }
      Prop("pageTheme") { view: PdfReaderView, theme: String? -> view.setPageTheme(theme) }
      Prop("colors") { view: PdfReaderView, colors: Map<String, Any?>? -> view.setColors(colors) }
      Prop("labels") { view: PdfReaderView, labels: Map<String, Any?>? -> view.setLabels(labels) }
      Prop("keepAwake") { view: PdfReaderView, on: Boolean? -> view.setKeepAwake(on) }
      Prop("contentInset") { view: PdfReaderView, inset: Map<String, Any?>? -> view.setContentInset(inset) }
      Prop("autoScroll") { view: PdfReaderView, on: Boolean? -> view.setAutoScroll(on) }
      Prop("detectLinks") { view: PdfReaderView, on: Boolean? -> view.setDetectLinks(on) }
      Prop("detectCodes") { view: PdfReaderView, on: Boolean? -> view.setDetectCodes(on) }
      Prop("pageAccessibilityLabel") { view: PdfReaderView, label: String? -> view.setPageAccessibilityLabel(label) }
      Prop("enableFormFilling") { view: PdfReaderView, value: Boolean? -> view.setEnableFormFilling(value) }
      AsyncFunction("nudgePace") { view: PdfReaderView, factor: Double -> view.nudgePace(factor.toFloat()) }.runOnQueue(Queues.MAIN)
      AsyncFunction("readingPace") { view: PdfReaderView -> view.readingPace() }.runOnQueue(Queues.MAIN)
      AsyncFunction("getTargets") { view: PdfReaderView, page: Int, promise: Promise ->
        view.pageTargets(page) { promise.resolve(it) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("pageForAI") { view: PdfReaderView, page: Int, promise: Promise ->
        view.pageForAI(page) { v, e -> if (e != null) promise.reject("ERR_PAGE", e.message, e) else promise.resolve(v) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("goToPage") { view: PdfReaderView, page: Int, animated: Boolean? ->
        view.goToPage(page, animated ?: true)
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("highlightSelection") { view: PdfReaderView, color: String?, note: String? ->
        view.highlightSelection(color, note)
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("clearSelection") { view: PdfReaderView -> view.clearSelection() }.runOnQueue(Queues.MAIN)
      // For tests: a double tap through the gesture detector, and the view's state (pixels).
      AsyncFunction("simulateDoubleTap") { view: PdfReaderView, x: Double, y: Double ->
        view.simulateDoubleTap(x.toFloat(), y.toFloat())
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("viewState") { view: PdfReaderView, x: Double, y: Double ->
        view.viewState(x.toFloat(), y.toFloat())
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("selectAt") { view: PdfReaderView, page: Int, x: Double, y: Double, extend: Int?, promise: Promise ->
        view.selectAt(page, x.toFloat(), y.toFloat()) { ok ->
          if (ok && extend != null && extend > 0) view.extendSelection(extend)
          promise.resolve(ok)
        }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("searchPages") { view: PdfReaderView, from: Int, to: Int, query: String, promise: Promise ->
        view.searchPages(from, to, query) { r, e -> if (e != null) promise.reject("ERR_SEARCH", e.message, e) else promise.resolve(r) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("setSearchHits") { view: PdfReaderView, hits: List<Map<String, Any?>>?, current: Int? ->
        view.setSearchHits(hits, current)
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("simulateSwipe") { view: PdfReaderView, x0: Double, y0: Double, x1: Double, y1: Double, ms: Int ->
        view.simulateSwipe(x0.toFloat(), y0.toFloat(), x1.toFloat(), y1.toFloat(), ms)
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("simulateRibbonTap") { view: PdfReaderView -> view.simulateRibbonTap() }.runOnQueue(Queues.MAIN)
      AsyncFunction("simulateRail") { view: PdfReaderView, action: Int, along: Double, away: Double ->
        view.simulateRail(action, along.toFloat(), away.toFloat())
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("getOutline") { view: PdfReaderView, promise: Promise ->
        view.outline { r, e -> if (e != null) promise.reject("ERR_OUTLINE", e.message, e) else promise.resolve(r?.map { m -> m.filterValues { it != null } }) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("getPageBlocks") { view: PdfReaderView, page: Int, promise: Promise ->
        view.pageBlocks(page) { v, e -> if (e != null) promise.reject("ERR_TEXT", e.message, e) else promise.resolve(v) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("getSignatures") { view: PdfReaderView, roots: List<String>?, promise: Promise ->
        val trusted = parseRoots(roots)
        val file = view.currentDocument?.path
        if (file != null) {
          // A file: PDFium only lists the signatures; the hashing is elsewhere, pages go on rendering.
          view.withDocument({ d -> PdfSignatures.collect(d.handle) }) { found, e ->
            if (found == null) promise.reject("ERR_SIGNATURES", e?.message, e)
            else heavy(promise) {
              java.io.RandomAccessFile(file, "r").use { f ->
                PdfSignatures.check(found, f.length(), { pos, len -> ByteArray(len).also { b -> f.seek(pos); f.readFully(b) } }, trusted)
              }
            }
          }
        } else view.withDocument({ d -> PdfSignatures.verifyAll(d.handle, d.length, d::read, trusted) }) { v, e ->
          if (e != null) promise.reject("ERR_SIGNATURES", e.message, e) else promise.resolve(v)
        }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("getDocumentInfo") { view: PdfReaderView ->
        val d = view.currentDocument ?: return@AsyncFunction null
        mapOf("docKey" to d.docKey, "path" to d.path, "pageCount" to d.pageCount, "page" to view.currentPageIndex(), "signatureCount" to d.signatureCount, "canPrint" to view.canPrint, "canFillForms" to true, "canExport" to (d.path != null))
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("getFormFields") { view: PdfReaderView, promise: Promise ->
        view.getFormFields { r, e -> if (e != null) promise.reject("ERR_FORM", e.message, e) else promise.resolve(r?.map { m -> m.filterValues { it != null } }) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("setFormFieldValues") { view: PdfReaderView, values: Map<String, Any?>, promise: Promise ->
        view.setFormFieldValues(values) { r, e -> if (e is CodedException) promise.reject(e) else if (e != null) promise.reject("ERR_FORM", e.message, e) else promise.resolve(r) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("exportDocument") { view: PdfReaderView, options: Map<String, Any?>?, promise: Promise ->
        view.exportDocument(options?.get("filePath") as? String) { r, e -> if (e is CodedException) promise.reject(e) else if (e != null) promise.reject("ERR_FORM", e.message, e) else promise.resolve(r) }
      }.runOnQueue(Queues.MAIN)
      AsyncFunction("print") { view: PdfReaderView, options: Map<String, Any?>?, promise: Promise ->
        val activity = appContext.currentActivity ?: return@AsyncFunction promise.reject("ERR_PRINT", "No activity to print from", null)
        view.printDocument(
          activity,
          options?.get("jobName") as? String,
          { completed -> promise.resolve(mapOf("completed" to completed)) },
          { e -> promise.reject("ERR_PRINT", e.message, e) },
        )
      }.runOnQueue(Queues.MAIN)
    }

    // After the reader: the first view of a module is its default one.
    View(PdfPageImage::class) {
      Name("ExpoPdfPageImage")
      Prop("reader") { view: PdfPageImage, id: Int -> view.setReader(id) }
      Prop("page") { view: PdfPageImage, page: Int -> view.setPage(page) }
    }

    View(PdfCover::class) {
      Name("ExpoPdfCover")
      Events("onShown")
      Prop("source") { view: PdfCover, s: Map<String, Any?>? -> view.setSource(s) }
    }

    View(SignaturePad::class) {
      Name("ExpoPdfSignaturePad")
      Events("onStrokes")
      Prop("color") { view: SignaturePad, c: String? -> view.setColor(c) }
      Prop("pen") { view: SignaturePad, w: Double? -> view.setPen(w) }
      Prop("shown") { view: SignaturePad, s: Map<String, Any?>? -> view.setShown(s) }
      AsyncFunction("clear") { view: SignaturePad -> view.clear() }.runOnQueue(Queues.MAIN)
      AsyncFunction("undo") { view: SignaturePad -> view.undo() }.runOnQueue(Queues.MAIN)
      AsyncFunction("result") { view: SignaturePad -> view.result() }.runOnQueue(Queues.MAIN)
    }
  }

  /** Work on whole files (signing, checking): one at a time, off the queue the other calls share. */
  private val heavyIo = java.util.concurrent.ThreadPoolExecutor(1, 1, 5, java.util.concurrent.TimeUnit.SECONDS, java.util.concurrent.LinkedBlockingQueue()).apply { allowCoreThreadTimeOut(true) }
  private fun heavy(promise: Promise, work: () -> Any?) = heavyIo.execute {
    try {
      promise.resolve(work())
    } catch (t: Throwable) {
      Log.e("ExpoPdfReader", "file work failed", t)
      promise.reject("ERR_FILE", if (t is OutOfMemoryError) "Not enough memory for this file" else t.message ?: t.javaClass.simpleName, t)
    }
  }
  private fun fileProgress(output: String, done: Float) = sendEvent("onFileProgress", mapOf("output" to output, "done" to done.toDouble()))

  @Volatile private var client: SecureClient? = null
  private val historyListener: (String) -> Unit = { doc ->
    appContext.reactContext?.let { sendEvent("onHistoryChange", AnnotationStore.get(it).history.state(doc)) }
  }
  private fun signatures() = SignatureStore(appContext.reactContext ?: throw IllegalStateException("No context"))
  private fun store() = AnnotationStore.get(appContext.reactContext ?: throw IllegalStateException("No context"))

  /** PEM certificates trusted as roots, in addition to Android's. */
  private fun parseRoots(pems: List<String>?): List<java.security.cert.X509Certificate> {
    val cf = java.security.cert.CertificateFactory.getInstance("X.509")
    return pems.orEmpty().flatMap { pem ->
      cf.generateCertificates(pem.byteInputStream()).map { it as java.security.cert.X509Certificate }
    }
  }
  private fun requireClient() = client ?: throw IllegalStateException("Call secureLogin first")
  private fun filesDir() = appContext.reactContext?.filesDir ?: throw IllegalStateException("No context")
  private fun cacheDir() = appContext.reactContext?.cacheDir ?: throw IllegalStateException("No context")

  private fun ms(start: Long) = (SystemClock.elapsedRealtimeNanos() - start) / 1_000_000.0
  private fun now() = SystemClock.elapsedRealtimeNanos()
  private fun nativeMb() = Debug.getNativeHeapAllocatedSize() / 1048576.0

  private fun benchmark(source: String, options: Map<String, Any?>, prepared: RangeSource? = null): Map<String, Any?> {
    // A protected book leaves no picture of its pages in the cache (readable
    // in a backup or on a rooted phone) and nothing about it in the log.
    val sealed = prepared is SealedRangeSource
    if (sealed) appContext.reactContext?.cacheDir?.let { dir -> listOf("page-0.png", "tile-0.png").forEach { File(dir, it).delete() } }
    val screenWidth = (options["width"] as? Number)?.toInt() ?: 1080
    val headers = (options["headers"] as? Map<*, *>)?.entries
      ?.associate { it.key.toString() to it.value.toString() } ?: emptyMap()
    val result = linkedMapOf<String, Any?>()
    val nativeStart = nativeMb()

    // --- open ------------------------------------------------------------
    var t = now()
    val range: RangeSource? = prepared ?: when {
      source.startsWith("http") -> HttpRangeSource(source, headers)
      options["viaSource"] == true -> FileRangeSource(File(source.removePrefix("file://")))
      else -> null
    }
    result["connectMs"] = ms(t)
    t = now()
    val handle = if (range != null) Pdfium.openSource(range, range.length, null)
      else Pdfium.openPath(source.removePrefix("file://"), null)
    if (handle == 0L) throw IllegalStateException("PDFium could not open the document (error ${Pdfium.lastError()})")
    result["openMs"] = ms(t)
    result["fileBytes"] = range?.length ?: File(source.removePrefix("file://")).length()
    result["bytesAfterOpen"] = range?.bytesRead?.get()
    result["requestsAfterOpen"] = range?.requests?.get()

    try {
      t = now()
      val count = Pdfium.pageCount(handle)
      val sizes = Pdfium.pageSizes(handle)
      result["pageCount"] = count
      result["pageSizesMs"] = ms(t)

      // --- full pages at screen width -------------------------------------
      // The page with the largest area stands in for the heaviest scan.
      var largest = 0
      for (i in 0 until count) {
        if (sizes[i * 2] * sizes[i * 2 + 1] > sizes[largest * 2] * sizes[largest * 2 + 1]) largest = i
      }
      val picks = linkedSetOf(0, 1, count / 2, count - 1, largest).filter { it in 0 until count }
      var peakNative = nativeMb()
      val renders = picks.map { index ->
        val w = screenWidth
        val h = (w * sizes[index * 2 + 1] / sizes[index * 2]).toInt()
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val before = range?.bytesRead?.get()
        val start = now()
        val code = Pdfium.renderTile(handle, index, bitmap, 0, 0, w, h, 0)
        val took = ms(start)
        peakNative = maxOf(peakNative, nativeMb())
        if (index == 0 && !sealed) savePng(bitmap, "page-0.png")?.let { result["firstPageUri"] = it }
        bitmap.recycle()
        mapOf(
          "page" to index, "width" to w, "height" to h, "ms" to took, "code" to code,
          "bytes" to before?.let { range.bytesRead.get() - it },
        )
      }
      result["renders"] = renders

      // --- page 0 again: what a second render of a page costs -------------
      run {
        val w = screenWidth
        val h = (w * sizes[1] / sizes[0]).toInt()
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val start = now()
        Pdfium.renderTile(handle, 0, bitmap, 0, 0, w, h, 0)
        result["rerenderPage0Ms"] = ms(start)
        bitmap.recycle()
      }

      // --- one 512 px tile of page 0 zoomed 4× -----------------------------
      run {
        val pageW = screenWidth * 4
        val pageH = (pageW * sizes[1] / sizes[0]).toInt()
        val tile = Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888)
        val start = now()
        Pdfium.renderTile(handle, 0, tile, pageW / 2 - 256, pageH / 2 - 256, pageW, pageH, 0)
        result["tile4xMs"] = ms(start)
        if (!sealed) savePng(tile, "tile-0.png")?.let { result["tileUri"] = it }
        tile.recycle()
      }

      // --- thumbnails of 20 pages in a row (a fast scroll) -------------------
      run {
        val from = minOf(count / 3, maxOf(count - 20, 0))
        val thumbs = mutableListOf<Double>()
        val bitmap = Bitmap.createBitmap(240, 360, Bitmap.Config.ARGB_8888)
        for (i in from until minOf(from + 20, count)) {
          val h = (240 * sizes[i * 2 + 1] / sizes[i * 2]).toInt()
          val start = now()
          Pdfium.renderTile(handle, i, bitmap, 0, 0, 240, h, 0)
          thumbs += ms(start)
        }
        bitmap.recycle()
        result["thumbnails"] = mapOf(
          "from" to from, "count" to thumbs.size,
          "avgMs" to thumbs.average(), "maxMs" to (thumbs.maxOrNull() ?: 0.0),
        )
      }
      result["nativeHeapMb"] = mapOf("start" to nativeStart, "peak" to peakNative, "end" to nativeMb())
      result["bytesTotal"] = range?.bytesRead?.get()
      result["requestsTotal"] = range?.requests?.get()
    } finally {
      Pdfium.close(handle)
      range?.close()
    }
    if (!sealed) Log.i("ExpoPdfReader", "benchmark $source: $result")
    return result
  }

  /**
   * The copy is written next to the document and the document stays as it
   * was: writing over it (or a link to it) would lose it when undone.
   */
  private fun requireNewFile(input: String, output: String) {
    val i = File(input.removePrefix("file://")).canonicalPath
    val o = File(output.removePrefix("file://")).canonicalPath
    require(i != o) { "The output must be a new file, not the document itself" }
  }

  private fun savePng(bitmap: Bitmap, name: String): String? {
    val dir = appContext.reactContext?.cacheDir ?: return null
    val file = File(dir, name)
    FileOutputStream(file).use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    return "file://${file.absolutePath}?t=${System.currentTimeMillis()}"
  }
}
