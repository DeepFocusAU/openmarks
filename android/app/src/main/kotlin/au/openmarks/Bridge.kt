package au.openmarks

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.os.Bundle
import android.util.AtomicFile
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executors

/** What the web page can ask of the phone. The other side is web/src/phone/native.ts. Only pages from inside the app are ever loaded. */
class Bridge(private val activity: MainActivity, private val web: WebView) {
    private val app = activity.application as App
    /** Saving happens in the order it was asked for. Everything else may overlap. */
    private val files = Executors.newSingleThreadExecutor()
    private val pool = Executors.newCachedThreadPool()

    /** The text size chosen in the phone's settings. */
    @JavascriptInterface
    fun textScale() = activity.resources.configuration.fontScale

    /** See Updates.page. */
    @JavascriptInterface
    fun settingsBeforeUpdate() = app.updates.page()

    @JavascriptInterface
    fun call(id: Int, method: String, args: String) {
        val on = if (method.startsWith("library.") || method.startsWith("file.") || method == "signOut") files else pool
        on.execute {
            val (error, value) = try {
                null to run(method, JSONObject(args))
            } catch (e: Exception) {
                Log.w(BuildConfig.NAME, "$method failed", e)
                (e.message ?: "Something went wrong on this phone. Try again.") to null
            }
            script("openmarksReply($id, ${error?.let(JSONObject::quote)}, ${literal(value)})")
        }
    }
    fun event(name: String, value: Any) = script("openmarksEvent(${JSONObject.quote(name)}, ${literal(value)})")
    private fun literal(v: Any?) = when (v) { null, JSONObject.NULL, Unit -> "null"; is String -> JSONObject.quote(v); else -> v.toString() }
    private fun script(js: String) = web.post { web.evaluateJavascript("window.openmarksReply && $js", null) }
    fun close() {
        files.shutdown()
        pool.shutdown()
    }

    private fun run(method: String, a: JSONObject): Any? = when (method) {
        "account" -> app.site.account()
        "signIn" -> app.site.signIn(a.getString("server"), a.getString("username"), a.getString("password"))
        "browserSignIn" -> {
            // Shown as a browser tab over the app where the browser can do that, and as an ordinary page where it can't.
            val page = Intent(Intent.ACTION_VIEW, app.site.browserPage(a.getString("server"))).putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
            try {
                activity.startActivity(page)
            } catch (_: ActivityNotFoundException) {
                throw IllegalStateException("This phone has no browser to sign in with. Use your username and password.")
            }
        }
        "browserSignIn.back" -> app.site.browserReturned()
        "browserSignIn.finish" -> app.site.finishBrowser()
        "server" -> app.site.move(a.getString("server"))
        "signOut" -> {
            app.site.signOut()
            app.surveys.clear()
            app.downloads.clear()
            app.charts.forget()
            app.files.clear()
            library.delete()
            shared().deleteRecursively()
        }
        "library.load" -> if (library.baseFile.exists()) String(library.readFully()) else null
        "library.save" -> {
            val out = library.startWrite()
            try {
                out.write(a.getString("json").toByteArray())
                library.finishWrite(out)
            } catch (e: Exception) {
                library.failWrite(out)
                throw IllegalStateException("This couldn't be saved. Check that the phone has free space.", e)
            }
        }
        "http" -> {
            val r = app.site.ask(
                a.getString("method"), a.getString("path").also { require(it.startsWith("/api/")) },
                a.opt("json")?.toString(), a.optString("file").ifEmpty { null }?.let(::fileNamed), a.optString("etag").ifEmpty { null },
            )
            JSONObject().put("status", r.status).put("body", r.text).put("etag", r.etag ?: JSONObject.NULL)
        }
        "file.write" -> {
            val f = fileNamed(a.getString("name"))
            f.parentFile!!.mkdirs()
            FileOutputStream(f, !a.getBoolean("first")).use { it.write(Base64.decode(a.getString("data"), Base64.DEFAULT)); it.fd.sync() }
        }
        "share" -> share(fileNamed(a.getString("file")), a.getString("mime"))
        "layers" -> { app.charts.setLayers(a.getJSONArray("layers")); app.event("maps", app.downloads.list()) }
        "depth" -> app.charts.depths(a.getJSONArray("points"))
        "files" -> { app.files.keep(listOf("photos", "documents").associateWith(a::getJSONArray)); app.downloads.nudge() }
        "open" -> open(a.getLong("id"), a.getString("name"), a.getString("mime"))
        "update.check" -> app.updates.check()
        // False if Android's switch for it is off.
        "update.install" -> app.updates.allowed().also { if (it) app.updates.install(a.getString("page")) { files.submit {}.get() } }
        "update.allow" -> activity.startActivity(app.updates.settings())
        "surveys.now" -> app.surveys.list()
        "surveys.list" -> { app.surveys.only(a.getJSONArray("ids")); app.surveys.list() }
        "surveys.keep" -> { activity.askToNotify(); app.surveys.keep(a.getLong("id"), a.getLong("bytes")); app.surveys.list() }
        "surveys.drop" -> { app.surveys.drop(a.getLong("id")); app.surveys.list() }
        "maps.list" -> app.downloads.list()
        "maps.size" -> app.downloads.size(a.getJSONArray("bounds"))
        "maps.add" -> { activity.askToNotify(); app.downloads.add(a.getString("name"), a.getJSONArray("bounds")); app.downloads.list() }
        "maps.resume" -> { app.downloads.resume(a.getLong("id")); app.downloads.list() }
        "maps.stop" -> { app.downloads.stop(a.getLong("id")); app.downloads.list() }
        "maps.remove" -> { app.downloads.remove(a.getLong("id")); app.downloads.list() }
        else -> throw IllegalArgumentException("Unknown request $method")
    }

    private val library = AtomicFile(File(app.filesDir, "library.json"))
    private fun shared() = File(app.cacheDir, "share")
    private fun fileNamed(name: String): File {
        val (folder, file) = name.split("/", limit = 2).also { require(it.size == 2) }
        require(file.isNotEmpty() && '/' !in file && file != "." && file != "..")
        return when (folder) {
            "photos" -> File(File(app.filesDir, "files/photos"), file.also { require(Regex("""-?\d+\.(jpg|thumb)""").matches(it)) })
            "documents" -> File(File(app.filesDir, "files/documents"), file.also { require(Regex("""-?\d+""").matches(it)) })
            "send" -> File(File(app.cacheDir, "send"), file)
            "share" -> File(shared(), file)
            else -> throw IllegalArgumentException("Unknown folder")
        }
    }

    /** Opens a copy under the document's own name in whichever app can show it. */
    private fun open(id: Long, name: String, mime: String) {
        val from = app.files.read(Files.Kind.DOCUMENT, id) ?: throw IllegalStateException("$name isn't on this phone yet. It will be copied the next time it syncs.")
        val copy = fileNamed("share/$name")
        copy.parentFile!!.mkdirs()
        from.copyTo(copy, overwrite = true)
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(FileProvider.getUriForFile(activity, "${app.packageName}.files", copy), mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            activity.startActivity(view)
        } catch (_: ActivityNotFoundException) {
            // No app here shows this kind of file, but it can still be sent or saved.
            share(copy, mime)
        }
    }
    private fun share(file: File, mime: String) {
        val uri = FileProvider.getUriForFile(activity, "${app.packageName}.files", file)
        val send = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TITLE, file.name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = ClipData.newRawUri(file.name, uri)
        activity.runOnUiThread { activity.startActivity(Intent.createChooser(send, file.name)) }
    }
}
