package au.openmarks

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.io.IOException
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong

/** Copies areas of the chart onto the phone, one at a time. What has arrived is kept, so a stopped download carries on from there. */
class Downloads(private val app: App) {
    private val store get() = app.store
    private val worker = Executors.newSingleThreadExecutor()
    private val land = Executors.newFixedThreadPool(6)
    @Volatile var working = false
        private set
    @Volatile private var current: Long? = null

    private class Stopped : Exception()

    init {
        // Any that were running when the app was closed carry on.
        for (a in store.areas()) if (a.state == "downloading") store.setArea(a.id, "state" to "waiting") else if (a.state == "removing") store.removeArea(a.id)
    }

    fun list(): JSONArray {
        val ids = app.charts.layers.map { it.id }.toSet()
        return JSONArray(store.areas().filter { it.state != "removing" }.map { a ->
            JSONObject().put("id", a.id).put("name", a.name).put("bounds", JSONArray(listOf(a.west, a.south, a.east, a.north))).put("state", a.state)
                .put("progress", a.progress).put("bytes", a.bytes).put("landZoom", a.landZoom).put("error", a.error ?: JSONObject.NULL)
                .put("stale", a.state == "done" && !a.doneLayers.containsAll(ids))
        })
    }
    private fun tell() = app.event("maps", list())

    private fun landZoom(count: (Int) -> Long): Int {
        var total = 0L
        for (z in 0..14) { total += count(z); if (total > MAX_LAND_TILES) return z - 1 }
        return 14
    }

    fun size(b: JSONArray): JSONObject {
        val (w, s, e, n) = List(4) { b.getDouble(it) }
        val zoom = landZoom { TileRange(it, w, s, e, n).count }
        val r = app.site.ask("GET", "/api/sync/size?bounds=$w,$s,$e,$n")
        if (r.status != 200) throw IOException("Downloading needs a connection to your ${BuildConfig.NAME} website.")
        val layers = r.json()!!.getJSONArray("layers")
        val depth = (0 until layers.length()).sumOf { layers.getJSONObject(it).getLong("bytes") }
        return JSONObject().put("depthBytes", depth).put("landBytes", (0..zoom).sumOf { TileRange(it, w, s, e, n).count } * LAND_TILE_BYTES).put("landZoom", zoom)
    }

    fun add(name: String, b: JSONArray) {
        val (w, s, e, n) = List(4) { b.getDouble(it) }
        store.addArea(name, w, s, e, n, landZoom { TileRange(it, w, s, e, n).count })
        start()
    }
    fun resume(id: Long) {
        store.setArea(id, "state" to "waiting", "error" to null)
        start()
    }
    fun stop(id: Long) {
        store.setArea(id, "state" to "stopped", "error" to null)
        tell()
    }
    fun remove(id: Long) {
        store.setArea(id, "state" to "removing")
        // One being copied right now is removed by the copying itself, so that it can't put tiles back afterwards.
        if (current != id) store.removeArea(id)
        app.charts.forget()
        tell()
    }
    fun clear() {
        store.areas().forEach { store.setArea(it.id, "state" to "removing") }
        worker.submit { store.clear() }.get()
    }
    /** The website is back in reach, so downloads that lost it can carry on. */
    fun nudge() {
        val lost = store.areas().filter { it.state == "stopped" && it.error != null }
        for (a in lost) store.setArea(a.id, "state" to "waiting", "error" to null)
        if (store.areas().any { it.state == "waiting" }) start()
    }

    @Synchronized
    fun start() {
        tell()
        if (working) return
        working = true
        app.startDownloadService()
        worker.execute {
            try {
                while (true) {
                    val a = store.areas().find { it.state == "waiting" } ?: break
                    run(a)
                }
            } finally {
                current = null
                working = false
                app.stopDownloads()
                // One may have been added just as the last one finished.
                if (store.areas().any { it.state == "waiting" }) start()
            }
        }
    }

    private fun run(a: Area) {
        store.setArea(a.id, "state" to "downloading", "error" to null)
        current = a.id
        var tries = 0
        while (true) {
            try {
                copy(a)
                store.setArea(a.id, "state" to "done", "progress" to 1.0)
                app.charts.forget()
                break
            } catch (_: Stopped) {
                if (state(a) == "removing") store.removeArea(a.id)
                break
            } catch (e: Exception) {
                if (tries++ < 3 && e is IOException) {
                    Thread.sleep(3000L * tries)
                    continue
                }
                android.util.Log.w(BuildConfig.NAME, "Download stopped", e)
                store.setArea(a.id, "state" to "stopped", "error" to if (e is IOException) "The connection was lost. It will carry on when your ${BuildConfig.NAME} website is in reach." else "There may not be enough space on this phone.")
                break
            }
        }
        current = null
        tell()
    }
    private fun state(a: Area) = store.areas().find { it.id == a.id }?.state

    private fun copy(a: Area) {
        val bounds = "${a.west},${a.south},${a.east},${a.north}"
        val sizes = app.site.ask("GET", "/api/sync/size?bounds=$bounds")
        if (sizes.status != 200) throw IOException("size ${sizes.status}")
        val layers = sizes.json()!!.getJSONArray("layers").let { l -> (0 until l.length()).map { l.getJSONObject(it) } }
        val landTiles = (0..a.landZoom).sumOf { a.range(it).count }
        val total = (layers.sumOf { it.getLong("bytes") } + landTiles * LAND_TILE_BYTES).coerceAtLeast(1)
        val before = store.areas().find { it.id == a.id } ?: throw Stopped()
        val done = before.doneLayers.toMutableSet()
        val part = before.reached?.takeIf { p -> p[0] !in done && layers.any { it.getString("id") == p[0] } }
        // Progress counts the land map by its usual size, and `bytes` is what really arrived.
        val reached = AtomicLong(layers.filter { it.getString("id") in done }.sumOf { it.getLong("bytes") } + (part?.get(2)?.toLong() ?: 0))
        val bytes = AtomicLong(reached.get())
        var told = 0L
        val report = {
            if (state(a) != "downloading") throw Stopped()
            val now = System.currentTimeMillis()
            if (now - told > 700) {
                told = now
                store.setArea(a.id, "progress" to (reached.get().toDouble() / total).coerceAtMost(0.99), "bytes" to bytes.get())
                tell()
            }
        }
        for (l in layers) {
            val id = l.getString("id")
            if (id in done) continue
            var after = part?.takeIf { it[0] == id }?.get(1)
            var got = part?.takeIf { it[0] == id }?.get(2)?.toLong() ?: 0
            var more: Boolean
            do {
                report()
                val r = app.site.ask("GET", "/api/sync/pack/$id?bounds=$bounds${after?.let { "&after=$it" } ?: ""}")
                if (r.status == 404) break // removed from the website a moment ago
                if (r.status != 200) throw IOException("pack ${r.status}")
                val input = DataInputStream(ByteArrayInputStream(r.body))
                val head = JSONObject(String(ByteArray(input.readInt()).also(input::readFully)))
                val tiles = head.getJSONArray("tiles")
                val db = store.writableDatabase
                db.beginTransactionNonExclusive()
                try {
                    for (i in 0 until tiles.length()) {
                        val t = tiles.getJSONArray(i)
                        val data = ByteArray(t.getInt(3)).also(input::readFully)
                        store.putTile(id, t.getInt(0), t.getInt(1), t.getInt(2), data, true)
                        after = "${t.getInt(0)}/${t.getInt(1)}/${t.getInt(2)}"
                        got += data.size
                        reached.addAndGet(data.size.toLong()); bytes.addAndGet(data.size.toLong())
                    }
                    if (after != null) store.setArea(a.id, "reached" to "$id|$after|$got")
                    db.setTransactionSuccessful()
                } finally {
                    db.endTransaction()
                }
                more = head.getBoolean("more")
            } while (more)
            done += id
            store.setArea(a.id, "done_layers" to done.joinToString("\n"))
        }
        copyLand(a, reached, bytes, report)
        store.setArea(a.id, "bytes" to bytes.get())
    }

    private fun copyLand(a: Area, reached: AtomicLong, bytes: AtomicLong, report: () -> Unit) {
        val host = "https://${Charts.LAND_HOST}"
        val style = JSONObject(String(app.charts.land("$host/styles/positron") ?: throw IOException("style")))
        // The lettering and symbols the style needs. Latin and the usual punctuation cover Australian names.
        val sprite = style.optString("sprite")
        val fonts = Regex("\"text-font\":\\[\"([^\"]+)\"").findAll(style.toString().replace("\\/", "/")).map { it.groupValues[1] }.toSet() + "Noto Sans Regular"
        val extras = (if (sprite.isEmpty()) emptyList() else listOf("$sprite.json", "$sprite.png", "$sprite@2x.json", "$sprite@2x.png")) +
            fonts.flatMap { f -> listOf("0-255", "256-511", "8192-8447").map { style.getString("glyphs").replace("{fontstack}", android.net.Uri.encode(f)).replace("{range}", it) } }
        for (u in extras) app.charts.land(u) ?: throw IOException(u)
        val template = JSONObject(String(app.charts.land("$host/planet") ?: throw IOException("planet"))).getJSONArray("tiles").getString(0)

        for (z in 0..a.landZoom) {
            val r = a.range(z)
            val todo = sequence { for (x in r.x0..r.x1) for (y in r.y0..r.y1) yield(x to y) }
            for (batch in todo.chunked(48)) {
                report()
                val jobs = batch.map { (x, y) ->
                    Callable {
                        val size = store.pin(LAND, z, x, y) ?: run {
                            val data = app.charts.fetchLand(template.replace("{z}", "$z").replace("{x}", "$x").replace("{y}", "$y"), patient = true) ?: throw IOException("land $z/$x/$y")
                            store.putTile(LAND, z, x, y, data, true)
                            data.size
                        }
                        reached.addAndGet(LAND_TILE_BYTES); bytes.addAndGet(size.toLong())
                    }
                }
                land.invokeAll(jobs).forEach { f -> try { f.get() } catch (e: java.util.concurrent.ExecutionException) { throw e.cause ?: e } }
            }
        }
    }

    private companion object {
        const val MAX_LAND_TILES = 6000L
        const val LAND_TILE_BYTES = 25_000L
    }
}

/** Keeps the phone from closing the app while an area downloads, and says so in a notification. */
class DownloadService : Service() {
    private var awake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(CHANNEL, "Offline map downloads", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val note = Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_download).setContentTitle("Downloading offline maps").setContentIntent(open).setOngoing(true).setProgress(0, 0, true).build()
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) else startForeground(1, note)
        if (awake == null) awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "${BuildConfig.SCHEME}:download").apply { acquire(3 * 3600_000L) }
        // Android closes an app that stops this service before it has shown its notification, so a very short download ends here.
        if ((application as App).copying) running = this else stopSelf()
        // The system may stop the app anyway. The download then carries on the next time it's opened.
        return START_NOT_STICKY
    }
    override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()
    override fun onDestroy() {
        running = null
        awake?.let { if (it.isHeld) it.release() }
        awake = null
    }
    companion object {
        private const val CHANNEL = "downloads"
        /** Only used on the main thread. */
        var running: DownloadService? = null
    }
}

fun Context.startDownloads() = runCatching { startForegroundService(Intent(this, DownloadService::class.java)) }

fun Context.stopDownloads() = android.os.Handler(mainLooper).post { if (!(applicationContext as App).copying) DownloadService.running?.stopSelf() }
