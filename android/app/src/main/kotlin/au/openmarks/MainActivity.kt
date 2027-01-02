package au.openmarks

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.GeolocationPermissions
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.IOException
import java.io.InputStream

private const val HOST = "appassets.androidplatform.net"
private const val FILES = 1
private const val LOCATION = 2

class MainActivity : Activity() {
    private lateinit var web: WebView
    private lateinit var bridge: Bridge
    private var picking: ValueCallback<Array<Uri>>? = null
    private val app get() = application as App

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        web = WebView(this).apply {
            setBackgroundColor(Color.rgb(0x0e, 0x2a, 0x3f))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            // The arrival alarm has to sound even if the app was opened again on the way and not touched since.
            settings.mediaPlaybackRequiresUserGesture = false
            // The page follows the phone's text size itself, so that boxes grow with their text: see native.ts.
            settings.textZoom = 100
            overScrollMode = View.OVER_SCROLL_NEVER
            webViewClient = Client()
            webChromeClient = Chrome()
        }
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.rgb(0x0e, 0x2a, 0x3f))
            addView(web, FrameLayout.LayoutParams(-1, -1))
        }
        setContentView(root)
        WindowCompat.getInsetsController(window, root).apply { isAppearanceLightStatusBars = false; isAppearanceLightNavigationBars = false }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val i = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            WindowInsetsCompat.CONSUMED
        }
        bridge = Bridge(this, web)
        web.addJavascriptInterface(bridge, "OpenMarksNative")
        app.bridge = bridge
        if (Build.VERSION.SDK_INT >= 33) onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, ::back)
        signInCode(intent)
        web.loadUrl("https://$HOST/")
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (signInCode(intent)) bridge.event("signInReturned", true)
    }
    /** The website sends the person back here after signing in: see web/src/links.ts. */
    private fun signInCode(from: Intent?): Boolean {
        val link = from?.data?.takeIf { it.scheme == "openmarks" && it.host == "signed-in" } ?: return false
        app.site.browserCode = link.getQueryParameter("code")
        // Used once, even if Android starts this screen again.
        setIntent(Intent(this, javaClass))
        return true
    }

    override fun onConfigurationChanged(now: Configuration) {
        super.onConfigurationChanged(now)
        bridge.event("textScale", true)
    }

    private fun back() = web.evaluateJavascript("!!(window.openmarksBack && window.openmarksBack())") { if (it != "true") moveTaskToBack(true) }
    @Deprecated("Used before Android 13")
    override fun onBackPressed() = back()

    override fun onDestroy() {
        if (app.bridge === bridge) app.bridge = null
        bridge.close()
        web.destroy()
        super.onDestroy()
    }

    /** Downloads run either way. Without this, Android just doesn't show how they're going. */
    fun askToNotify() = runOnUiThread {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)
    }

    /** Keeps the screen on while the person is steering by it. Android lets go by itself when the app closes. */
    fun keepAwake(on: Boolean) = runOnUiThread { if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }

    private var locating: (() -> Unit)? = null
    private fun mayLocate() = listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION).any { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
    override fun onRequestPermissionsResult(request: Int, permissions: Array<out String>, results: IntArray) {
        if (request != LOCATION) return
        locating?.invoke()
        locating = null
    }

    private inner class Chrome : WebChromeClient() {
        override fun onGeolocationPermissionsShowPrompt(origin: String, done: GeolocationPermissions.Callback) {
            // Not remembered by the page, because the phone's own setting can change.
            val answer = { done.invoke(origin, Uri.parse(origin).host == HOST && mayLocate(), false) }
            if (mayLocate()) return answer()
            locating?.invoke()
            locating = answer
            requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), LOCATION)
        }
        override fun onGeolocationPermissionsHidePrompt() { locating = null }
        override fun onShowFileChooser(view: WebView, done: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            picking?.onReceiveValue(null)
            picking = done
            val images = params.acceptTypes.any { it.startsWith("image/") }
            val pick = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(if (images) "image/*" else "*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
            @Suppress("DEPRECATION")
            try {
                startActivityForResult(pick, FILES)
            } catch (_: ActivityNotFoundException) {
                picking = null
                return false
            }
            return true
        }
    }
    @Deprecated("Fine for one kind of result")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        if (request != FILES) return
        val clip = data?.clipData
        val uris = if (result != RESULT_OK || data == null) null else if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri } else data.data?.let { arrayOf(it) }
        picking?.onReceiveValue(uris)
        picking = null
    }

    private inner class Client : WebViewClient() {
        /** Links, such as the map credits, open in the browser. */
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.host == HOST) return false
            if (request.url.scheme == "https") runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
            return true
        }
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            recreate()
            return true
        }
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            val path = url.path ?: "/"
            return when {
                url.host == Charts.LAND_HOST -> later(if (path.endsWith(".png")) "image/png" else if (path.endsWith(".pbf")) "application/x-protobuf" else "application/json") {
                    app.charts.land(url.toString())
                }
                // Satellite and ocean pictures come straight from their websites, and aren't kept.
                url.scheme == "https" && url.host in BACKDROP_HOSTS -> null
                url.host != HOST -> none()
                path.startsWith("/tiles/depth/") -> tile(path.removePrefix("/tiles/depth/")).let { (z, x, y) -> if (app.charts.lacks(z, x, y)) none() else later("image/png") { app.charts.depthTile(z, x, y) } }
                path.startsWith("/tiles/image/") -> path.removePrefix("/tiles/image/").split("/", limit = 2).let { (id, rest) -> tile(rest).let { (z, x, y) -> later("image/webp") { app.charts.imageTile(id, z, x, y) } } }
                path.startsWith("/api/photos/") -> later("image/jpeg") { path.removePrefix("/api/photos/").toLongOrNull()?.let { app.files.read(if (url.getQueryParameter("size") == "thumb") Files.Kind.THUMB else Files.Kind.PHOTO, it)?.readBytes() } }
                // Only ever read by the page, never shown, so its type isn't given.
                path.startsWith("/api/documents/") -> later("application/octet-stream") { path.removePrefix("/api/documents/").toLongOrNull()?.let { app.files.read(Files.Kind.DOCUMENT, it)?.readBytes() } }
                else -> asset(if (path == "/") "/index.html" else path)
            }
        }
        private fun tile(path: String) = path.removeSuffix(".webp").split("/").map { it.toIntOrNull() ?: 0 }.let { Triple(it[0], it[1], it[2]) }
        private fun none() = WebResourceResponse("text/plain", null, 404, "Not Found", emptyMap(), "".byteInputStream())

        private fun asset(path: String): WebResourceResponse {
            val type = when (path.substringAfterLast('.')) {
                "html" -> "text/html"; "js", "mjs" -> "text/javascript"; "css" -> "text/css"; "svg" -> "image/svg+xml"; "woff2" -> "font/woff2"; "woff" -> "font/woff"; else -> "application/octet-stream"
            }
            val file = try { assets.open(path.removePrefix("/")) } catch (_: IOException) { return none() }
            return WebResourceResponse(type, if (type.startsWith("text/")) "utf-8" else null, 200, "OK", if (type == "text/html") mapOf("content-security-policy" to CSP) else emptyMap(), file)
        }
        /** Android asks for these one after another, so the work waits until the reply is read, which happens side by side. */
        private fun later(type: String, work: () -> ByteArray?) =
            WebResourceResponse(type, null, 200, "OK", mapOf("access-control-allow-origin" to "*", "cache-control" to "no-store"), Later(work))
    }

    private class Later(private val work: () -> ByteArray?) : InputStream() {
        private var source: InputStream? = null
        private fun open() = source ?: (work() ?: throw IOException("Not on this phone")).inputStream().also { source = it }
        override fun read() = open().read()
        override fun read(b: ByteArray, off: Int, len: Int) = open().read(b, off, len)
        override fun available() = source?.available() ?: 0
    }

    private companion object {
        /** The hosts of BACKDROPS in web/src/chart.ts. */
        val BACKDROP_HOSTS = listOf("tiles.maps.eox.at", "maps.six.nsw.gov.au", "wms.gebco.net")
        val MAP_HOSTS = (BACKDROP_HOSTS + Charts.LAND_HOST).joinToString(" ") { "https://$it" }
        val CSP = "default-src 'self'; img-src 'self' data: blob: $MAP_HOSTS; connect-src 'self' blob: $MAP_HOSTS; " +
            "worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-src 'none'"
    }
}
