package au.openmarks

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/** What a website says about the app it offers, in android/latest.json. */
data class Release(val version: String, val code: Long, val file: String, val size: Long, val sha256: String) {
    companion object {
        const val MOST_BYTES = 200_000_000L

        /** Null if it doesn't say enough to check the file by. */
        fun read(text: String): Release? {
            val j = runCatching { JSONObject(text) }.getOrNull() ?: return null
            val r = Release(j.optString("version"), j.optLong("code"), j.optString("file"), j.optLong("size"), j.optString("sha256").lowercase())
            val sound = Regex("""[\w.-]{1,20}""").matches(r.version) && r.code > 0 && Regex("""\w[\w.-]{0,80}\.apk""").matches(r.file) &&
                r.size in 1..MOST_BYTES && Regex("[0-9a-f]{64}").matches(r.sha256)
            return if (sound) r else null
        }
    }
}

/**
 * Gets newer versions of the app from the website. Android replaces the app and leaves its files alone, so marks, unsent changes and maps stay.
 * It also refuses any version that isn't signed with the same key as this one.
 */
class Updates(private val app: App) {
    private val prefs = app.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private val apk get() = File(File(app.cacheDir, "update").apply { mkdirs() }, "${BuildConfig.NAME}.apk")

    private fun latest(): Release? {
        val base = app.site.server ?: return null
        val r = try { request("$base/android/latest.json", connectMs = 7000, readMs = 15_000) } catch (_: IOException) { throw IllegalStateException("Can't reach the website to look for a new version.") }
        return if (r.status == 200) Release.read(r.text) else null
    }

    /** What's installed, and the newer version on the website, if there is one. */
    fun check(): JSONObject {
        var problem: String? = null
        val next = try { latest() } catch (e: IllegalStateException) { problem = e.message; null }?.takeIf { it.code > BuildConfig.VERSION_CODE }
        return JSONObject().put("current", BuildConfig.VERSION_NAME).put("problem", problem ?: JSONObject.NULL)
            .put("next", next?.let { JSONObject().put("version", it.version).put("size", it.size) } ?: JSONObject.NULL)
    }

    /** Whether this app may install one. Android leaves that to a switch in its settings. */
    fun allowed() = app.packageManager.canRequestPackageInstalls()
    fun settings() = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${app.packageName}"))

    /** Downloads and checks the new version, then gives it to Android, which may ask before it installs. */
    @Synchronized
    fun install(page: String, saved: () -> Unit) {
        val next = latest()?.takeIf { it.code > BuildConfig.VERSION_CODE } ?: throw IllegalStateException("This is already the newest version.")
        if (!sound(next)) fetch(next)
        val inside = app.packageManager.getPackageArchiveInfo(apk.path, 0)
        @Suppress("DEPRECATION")
        val code = inside?.let { if (Build.VERSION.SDK_INT >= 28) it.longVersionCode else it.versionCode.toLong() }
        if (inside?.packageName != app.packageName || code != next.code) {
            apk.delete()
            throw IllegalStateException("The website's file isn't the version it says it is, so it wasn't installed.")
        }
        app.event("update", JSONObject().put("installing", true))
        val installer = app.packageManager.packageInstaller
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.packageName)
        params.setSize(apk.length())
        // The person has already said yes in the app, and Android 12 or newer lets an app update itself without asking again.
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        installer.openSession(installer.createSession(params)).use { session ->
            session.openWrite(BuildConfig.NAME, 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            // Android closes the app when it replaces it, so whatever is still being saved goes first.
            saved()
            prefs.edit().putBoolean("installing", true).putString("page", page).putInt("from", BuildConfig.VERSION_CODE).commit()
            val answer = Intent(app, UpdateReceiver::class.java).setAction(UpdateReceiver.ANSWER)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            session.commit(PendingIntent.getBroadcast(app, 0, answer, flags).intentSender)
        }
    }

    private fun sound(r: Release): Boolean {
        if (apk.length() != r.size) return false
        val hash = MessageDigest.getInstance("SHA-256")
        apk.inputStream().use { from ->
            val b = ByteArray(1 shl 16)
            while (true) { val n = from.read(b); if (n < 0) break; hash.update(b, 0, n) }
        }
        return hash.digest().joinToString("") { "%02x".format(it) } == r.sha256
    }

    private fun fetch(r: Release) {
        val c = URL("${app.site.server}/android/${r.file}").openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 7000
            c.readTimeout = 30_000
            c.instanceFollowRedirects = false
            if (c.responseCode != 200) throw IllegalStateException("The website doesn't have the new version ready. Try again later.")
            var got = 0L
            var told = -1L
            c.inputStream.use { from ->
                apk.outputStream().use { to ->
                    val b = ByteArray(1 shl 16)
                    while (true) {
                        val n = from.read(b)
                        if (n < 0) break
                        got += n
                        if (got > r.size) break
                        to.write(b, 0, n)
                        val percent = got * 100 / r.size
                        if (percent != told) { told = percent; app.event("update", JSONObject().put("progress", percent / 100.0)) }
                    }
                }
            }
        } catch (_: IOException) {
            throw IllegalStateException("The download stopped. Check the connection and try again.")
        } finally {
            c.disconnect()
        }
        if (!sound(r)) {
            apk.delete()
            throw IllegalStateException("The download was damaged, so it wasn't installed. Try again.")
        }
    }

    /** What Android made of it. Nothing comes after a success, because the app has been closed by then. */
    fun answered(intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            @Suppress("DEPRECATION")
            val ask = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
            app.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        }
        if (status == PackageInstaller.STATUS_SUCCESS) return
        prefs.edit().clear().commit()
        val problem = when (status) {
            // They said no, and know that they did.
            PackageInstaller.STATUS_FAILURE_ABORTED -> null
            PackageInstaller.STATUS_FAILURE_STORAGE -> "There isn't enough free space on this phone to update."
            PackageInstaller.STATUS_FAILURE_BLOCKED -> "This phone blocked the update."
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INVALID, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "Android refused the new version, so nothing has changed."
            else -> "Android couldn't install the new version. Nothing has changed, so try again."
        }
        app.event("update", JSONObject().put("installing", false).put("problem", problem ?: JSONObject.NULL))
    }

    /** The page's own settings from just before an update, once. WebView writes them down late, so the newest are lost when Android closes the app. */
    fun page(): String? {
        val text = prefs.getString("page", null) ?: return null
        val updated = prefs.getInt("from", 0) < BuildConfig.VERSION_CODE
        prefs.edit().remove("page").remove("from").commit()
        return text.takeIf { updated }
    }

    /** An app can't reopen itself after an update, so this offers to. */
    fun replaced() {
        val asked = prefs.getBoolean("installing", false)
        prefs.edit().remove("installing").commit()
        apk.delete()
        if (!asked) return
        val notes = app.getSystemService(NotificationManager::class.java)
        notes.createNotificationChannel(NotificationChannel("updates", "App updates", NotificationManager.IMPORTANCE_HIGH))
        val open = PendingIntent.getActivity(app, 0, Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)
        notes.notify(2, Notification.Builder(app, "updates").setSmallIcon(R.drawable.ic_mark).setContentTitle("${BuildConfig.NAME} is updated to version ${BuildConfig.VERSION_NAME}")
            .setContentText("Tap to open it.").setContentIntent(open).setAutoCancel(true).build())
    }
}

class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val updates = (context.applicationContext as App).updates
        when (intent.action) {
            ANSWER -> updates.answered(intent)
            Intent.ACTION_MY_PACKAGE_REPLACED -> updates.replaced()
        }
    }
    companion object { const val ANSWER = "au.openmarks.UPDATE_ANSWER" }
}
