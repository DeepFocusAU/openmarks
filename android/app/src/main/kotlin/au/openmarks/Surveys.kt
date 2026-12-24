package au.openmarks

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.DataInputStream
import java.io.IOException
import java.util.concurrent.Executors

/** OpenSurvey's survey data: whole data sets kept on the phone, and tiles of the others as they're looked at. OpenMarks has none. */
class Surveys(private val app: App) {
    private val prefs = app.getSharedPreferences("surveys", android.content.Context.MODE_PRIVATE)
    private val worker = Executors.newSingleThreadExecutor()
    @Volatile var working = false
        private set

    /** `after` is the last tile that arrived. */
    private class Kept(val id: Long, val state: String, val after: String, val got: Long, val bytes: Long, val error: String?)
    private fun read(id: Long) = prefs.getString("$id", null)?.let(::JSONObject)?.let {
        Kept(id, it.getString("state"), it.getString("after"), it.getLong("got"), it.getLong("bytes"), it.optString("error").ifEmpty { null })
    }
    private fun write(k: Kept) {
        prefs.edit().putString("${k.id}", JSONObject().put("state", k.state).put("after", k.after).put("got", k.got).put("bytes", k.bytes).put("error", k.error ?: "").toString()).apply()
    }
    /** False if it was dropped in the meantime. */
    private fun update(k: Kept) = synchronized(prefs) { (read(k.id) != null).also { if (it) write(k) } }
    private fun all() = prefs.all.keys.mapNotNull { it.toLongOrNull()?.let(::read) }.sortedBy { it.id }

    init {
        // One that was being copied when the app closed waits for its turn again.
        for (k in all()) if (k.state == "copying") write(Kept(k.id, "waiting", k.after, k.got, k.bytes, null))
    }

    fun list() = JSONArray(all().map {
        JSONObject().put("id", it.id).put("state", it.state).put("progress", if (it.state == "done") 1.0 else (it.got.toDouble() / it.bytes.coerceAtLeast(1)).coerceAtMost(0.99)).put("error", it.error ?: JSONObject.NULL)
    })
    private fun tell() = app.event("surveys", list())

    private fun source(id: Long, layer: String) = "survey-$id-$layer"

    /** An empty result means the data set has nothing there. */
    fun tile(id: Long, layer: String, z: Int, x: Int, y: Int): ByteArray? {
        app.store.tile(source(id, layer), z, x, y)?.let { return it }
        if (read(id)?.state == "done") return ByteArray(0)
        val r = app.site.tile("/tiles/survey/$id/$layer/$z/$x/$y")
        if (r.status != 200 && r.status != 204) return null
        app.store.putTile(source(id, layer), z, x, y, r.body, false)
        return r.body
    }

    fun keep(id: Long, bytes: Long) {
        val now = read(id)
        if (now?.state == "done" || now?.state == "copying") return
        write(Kept(id, "waiting", now?.after ?: "", now?.got ?: 0, bytes, null))
        start()
    }
    fun drop(id: Long) {
        // If it's being copied right now, that notices and stops by itself.
        synchronized(prefs) { prefs.edit().remove("$id").commit() }
        worker.execute { if (read(id) == null) app.store.dropSurvey(id) }
        tell()
    }
    /** Lets go of data sets that are no longer on the website, and carries on with any that lost it. */
    fun only(ids: JSONArray) {
        val there = (0 until ids.length()).map(ids::getLong).toSet()
        for (k in all()) if (k.id !in there) drop(k.id) else if (k.state == "stopped") write(Kept(k.id, "waiting", k.after, k.got, k.bytes, null))
        if (all().any { it.state == "waiting" }) start()
    }
    fun clear() {
        prefs.edit().clear().commit()
        worker.submit {}.get()
    }

    @Synchronized
    private fun start() {
        tell()
        if (working) return
        working = true
        app.startDownloadService()
        worker.execute {
            try {
                while (true) copy(all().find { it.state == "waiting" } ?: break)
            } finally {
                working = false
                app.stopDownloads()
                if (all().any { it.state == "waiting" }) start()
            }
        }
    }

    private fun copy(k: Kept) {
        var after = k.after
        var got = k.got
        var told = 0L
        if (!update(Kept(k.id, "copying", after, got, k.bytes, null))) return
        tell()
        try {
            do {
                val r = app.site.ask("GET", "/api/datasets/${k.id}/pack${if (after.isEmpty()) "" else "?after=$after"}")
                if (r.status == 404) return drop(k.id)
                if (r.status != 200) throw IOException("pack ${r.status}")
                val input = DataInputStream(ByteArrayInputStream(r.body))
                val head = JSONObject(String(ByteArray(input.readInt()).also(input::readFully)))
                val tiles = head.getJSONArray("tiles")
                val db = app.store.writableDatabase
                db.beginTransactionNonExclusive()
                try {
                    for (i in 0 until tiles.length()) {
                        val t = tiles.getJSONArray(i)
                        val layer = t.getString(0)
                        val z = t.getInt(1); val x = t.getInt(2); val y = t.getInt(3)
                        val data = ByteArray(t.getInt(4)).also(input::readFully)
                        app.store.putTile(source(k.id, layer), z, x, y, data, true)
                        after = "$layer/$z/$x/$y"
                        got += data.size
                    }
                    db.setTransactionSuccessful()
                } finally {
                    db.endTransaction()
                }
                if (!update(Kept(k.id, "copying", after, got, k.bytes, null))) return
                if (System.currentTimeMillis() - told > 500) { told = System.currentTimeMillis(); tell() }
            } while (head.getBoolean("more"))
            update(Kept(k.id, "done", after, got, k.bytes, null))
        } catch (e: Exception) {
            android.util.Log.w(BuildConfig.NAME, "Copying a survey stopped", e)
            update(Kept(k.id, "stopped", after, got, k.bytes, if (e is IOException) "The connection was lost. It carries on when the website is in reach." else "There may not be enough space on this phone."))
        }
        tell()
    }
}
