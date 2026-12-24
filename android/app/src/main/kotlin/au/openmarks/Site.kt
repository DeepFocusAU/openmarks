package au.openmarks

import android.content.Context
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom

class Reply(val status: Int, val body: ByteArray, val etag: String? = null, val location: String? = null, val type: String? = null) {
    val text get() = String(body)
    fun json(): JSONObject? = runCatching { JSONObject(text) }.getOrNull()
}

fun request(
    url: String, method: String = "GET", headers: Map<String, String> = emptyMap(), json: String? = null, file: File? = null,
    connectMs: Int = 5000, readMs: Int = 60_000,
): Reply {
    val c = URL(url).openConnection() as HttpURLConnection
    try {
        c.requestMethod = method
        c.connectTimeout = connectMs
        c.readTimeout = readMs
        c.instanceFollowRedirects = false
        c.useCaches = false
        headers.forEach(c::setRequestProperty)
        if (json != null) {
            val bytes = json.toByteArray()
            c.doOutput = true
            c.setRequestProperty("content-type", "application/json")
            c.setFixedLengthStreamingMode(bytes.size)
            c.outputStream.use { it.write(bytes) }
        } else if (file != null) {
            c.doOutput = true
            c.setRequestProperty("content-type", "application/octet-stream")
            c.setFixedLengthStreamingMode(file.length())
            c.outputStream.use { out -> file.inputStream().use { it.copyTo(out) } }
        }
        val status = c.responseCode
        val body = (if (status >= 400) c.errorStream else c.inputStream)?.use { it.readBytes() } ?: ByteArray(0)
        return Reply(status, body, c.getHeaderField("etag"), c.getHeaderField("location"), c.contentType)
    } finally {
        c.disconnect()
    }
}

/** Turns what someone types into an address. A bare home-network address gets the app's own port, and anything else gets https. */
fun siteAddress(typed: String): String? {
    val text = typed.trim().trimEnd('/')
    if (text.isEmpty() || text.any { it.isWhitespace() }) return null
    val scheme = Regex("^(https?)://", RegexOption.IGNORE_CASE).find(text)
    val rest = if (scheme == null) text else text.substring(scheme.value.length)
    val uri = runCatching { URI("http://$rest") }.getOrNull() ?: return null
    val host = uri.host ?: return null
    if (uri.userInfo != null) return null
    val home = Regex("""^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+$""").matches(host) || !host.contains('.') || host.endsWith(".local")
    val port = if (uri.port != -1) ":${uri.port}" else if (home && scheme == null) ":${BuildConfig.PORT}" else ""
    return "${scheme?.groupValues?.get(1)?.lowercase() ?: if (home) "http" else "https"}://${host.lowercase()}$port"
}

private const val UNREADABLE = "That address can't be read. Try marks.example.com or 192.168.1.20:${BuildConfig.PORT}."

/** The website this phone belongs to. The sign-in stays in the app's private storage and never reaches the web page. */
class Site(context: Context) {
    private val prefs = context.getSharedPreferences("site", Context.MODE_PRIVATE)
    val server get() = prefs.getString("server", null)
    private val token get() = prefs.getString("token", null)
    @Volatile private var awayUntil = 0L
    private val network = context.getSystemService(ConnectivityManager::class.java)
    /** Whether asking the website for a tile now would be a waste of time. */
    val away get() = System.currentTimeMillis() < awayUntil || network.activeNetwork == null
    private val busy = java.util.concurrent.Semaphore(2)

    fun account(): JSONObject? = server?.let { JSONObject().put("server", it).put("username", prefs.getString("username", "")) }

    fun ask(method: String, path: String, json: String? = null, file: File? = null, etag: String? = null, connectMs: Int = 5000): Reply {
        val base = server ?: return Reply(0, ByteArray(0))
        val headers = buildMap {
            put("x-openmarks", "1")
            token?.let { put("x-openmarks-device", it) }
            etag?.let { put("if-none-match", it) }
        }
        return try {
            request(base + path, method, headers, json, file, connectMs).also { awayUntil = 0 }
        } catch (_: IOException) {
            Reply(0, ByteArray(0))
        }
    }

    /** For the many small requests of a chart. Once one fails, the rest give up straight away for a while instead of each waiting. */
    fun tile(path: String): Reply {
        if (System.currentTimeMillis() < awayUntil) return Reply(0, ByteArray(0))
        // Shared web hosts allow a person only a few requests at once.
        busy.acquire()
        val r = try {
            if (System.currentTimeMillis() < awayUntil) return Reply(0, ByteArray(0))
            ask("GET", path, connectMs = 2500)
        } finally {
            busy.release()
        }
        if (r.status == 0) awayUntil = System.currentTimeMillis() + 15_000
        return r
    }

    /** Finds the website at an address, following a move to https on the same host. Null if it isn't there. */
    private fun find(address: String): String? {
        var at = address
        repeat(2) {
            val r = try { request("$at/api/health", connectMs = 7000, readMs = 15_000) } catch (_: IOException) { return null }
            if (r.status == 200) return if (r.json()?.let { it.optBoolean("ok") && it.optString("app", "OpenMarks") == BuildConfig.NAME } == true) at else null
            val to = r.location?.let { runCatching { URI(it) }.getOrNull() }
            if (r.status !in 300..399 || to?.scheme != "https" || to.host != URI(at).host) return null
            at = "https://${to.host}${if (to.port != -1) ":${to.port}" else ""}"
        }
        return null
    }

    /** From the link that comes back from the browser. */
    @Volatile var browserCode: String? = null
    fun browserReturned() = browserCode != null && prefs.contains("secret")

    /** The website's sign-in page, for the phone's browser. It is given the hash of a secret kept here, so only this app can use what it sends back. */
    fun browserPage(typed: String): Uri {
        val address = siteAddress(typed) ?: throw IllegalArgumentException(UNREADABLE)
        val base = find(address) ?: throw IllegalArgumentException("Can't reach ${BuildConfig.NAME} at $address. Check the address and your connection.")
        val options = (try { request("$base/api/login-options").json() } catch (_: IOException) { null }) ?: throw IllegalArgumentException("Can't reach ${BuildConfig.NAME} at $address. Try again.")
        if (!options.optBoolean("google")) throw IllegalArgumentException("Google sign-in isn't available at this address. Use your username and password.")
        if (!options.optBoolean("app")) throw IllegalArgumentException("The website needs an update before Google can sign this app in. Use your username and password.")
        val secret = base64(ByteArray(32).also(SecureRandom()::nextBytes))
        browserCode = null
        // Android may close the app while the browser is open, so these are written down.
        prefs.edit().putString("secret", secret).putString("secretFor", base).commit()
        return Uri.parse("$base/#app=${base64(MessageDigest.getInstance("SHA-256").digest(secret.toByteArray()))}")
    }
    private fun base64(b: ByteArray) = Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

    fun finishBrowser(): JSONObject {
        val code = browserCode
        val secret = prefs.getString("secret", null)
        val base = prefs.getString("secretFor", null)
        browserCode = null
        prefs.edit().remove("secret").remove("secretFor").commit()
        if (code == null || secret == null || base == null) return failed(401, "That sign-in took too long. Try again.")
        return enter(base, JSONObject().put("code", code).put("secret", secret))
    }

    private fun failed(status: Int, error: String?) = JSONObject().put("status", status).put("error", error ?: JSONObject.NULL).put("account", JSONObject.NULL)

    fun signIn(typed: String, username: String, password: String): JSONObject {
        val address = siteAddress(typed) ?: return failed(400, UNREADABLE)
        val base = find(address) ?: return failed(0, null)
        return enter(base, JSONObject().put("username", username).put("password", password))
    }
    private fun enter(base: String, proof: JSONObject): JSONObject {
        val device = (if (Build.MODEL.startsWith(Build.MANUFACTURER, true)) Build.MODEL else "${Build.MANUFACTURER} ${Build.MODEL}").replaceFirstChar(Char::uppercase)
        val body = proof.put("device", device.take(100)).toString()
        val r = try { request("$base/api/device-login", "POST", mapOf("x-openmarks" to "1"), body) } catch (_: IOException) { return failed(0, null) }
        val j = r.json()
        if (r.status != 200 || j == null || !j.has("token")) return failed(r.status, j?.optString("error")?.ifEmpty { null })
        // The marks here, and changes not sent yet, belong to one person. They can't be handed to another by signing in again.
        val mine = prefs.getString("username", null)
        val name = j.getString("username")
        if (mine != null && !mine.equals(name, ignoreCase = true)) {
            try { request("$base/api/sync/device", "DELETE", mapOf("x-openmarks" to "1", "x-openmarks-device" to j.getString("token"))) } catch (_: IOException) { /* it stays in their list of phones */ }
            return failed(403, "That signed in as $name, but this phone holds $mine's ${BuildConfig.THINGS}. Sign in as $mine, or sign out below first.")
        }
        prefs.edit().putString("server", base).putString("username", j.getString("username")).putString("token", j.getString("token")).commit()
        awayUntil = 0
        return JSONObject().put("status", 200).put("error", JSONObject.NULL).put("account", account())
    }

    fun move(typed: String): JSONObject {
        val address = siteAddress(typed) ?: throw IllegalArgumentException(UNREADABLE)
        val base = find(address) ?: throw IllegalArgumentException("Can't reach ${BuildConfig.NAME} at $address, so the address wasn't changed.")
        prefs.edit().putString("server", base).commit()
        awayUntil = 0
        return account()!!
    }

    fun signOut() {
        ask("DELETE", "/api/sync/device")
        prefs.edit().clear().commit()
    }
}
