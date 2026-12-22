package au.openmarks

import android.app.Application
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

class App : Application() {
    lateinit var store: Store private set
    lateinit var site: Site private set
    lateinit var charts: Charts private set
    lateinit var downloads: Downloads private set
    lateinit var photos: Photos private set
    /** The page on screen, if there is one. */
    @Volatile var bridge: Bridge? = null

    override fun onCreate() {
        super.onCreate()
        store = Store(this)
        site = Site(this)
        charts = Charts(store, site)
        downloads = Downloads(this)
        photos = Photos(File(filesDir, "photos").apply { mkdirs() }, site)
        Executors.newSingleThreadExecutor().apply { execute { runCatching { store.trim() } }; shutdown() }
    }
    fun event(name: String, value: Any) { bridge?.event(name, value) }
    fun startDownloadService() { startDownloads() }
}

/** Mark photos, kept as files named by the number they have on this phone. */
class Photos(private val dir: File, private val site: Site) {
    private val worker = Executors.newSingleThreadExecutor()
    @Volatile private var remotes: Map<Long, Long?> = emptyMap()

    private fun file(id: Long, thumb: Boolean) = File(dir, if (thumb) "$id.thumb" else "$id.jpg")

    /** Null if it isn't here and can't be fetched now. */
    fun read(id: Long, thumb: Boolean): ByteArray? = file(id, thumb).takeIf { it.exists() }?.readBytes() ?: fetch(id, thumb, false)

    private fun fetch(id: Long, thumb: Boolean, patient: Boolean): ByteArray? {
        val remote = (if (id > 0) id else remotes[id]) ?: return null
        val path = "/api/photos/$remote${if (thumb) "?size=thumb" else ""}"
        val r = if (patient) site.ask("GET", path) else site.tile(path)
        if (r.status != 200) return null
        // Written beside and then moved, so that a half-written photo is never shown.
        val part = File.createTempFile("in", null, dir)
        part.writeBytes(r.body)
        part.renameTo(file(id, thumb))
        return r.body
    }

    /** Fetches every photo that isn't here yet, small ones first, and removes those no longer in use. */
    fun keep(list: JSONArray) {
        val now = (0 until list.length()).associate { i -> list.getJSONObject(i).let { it.getLong("id") to if (it.isNull("remote")) null else it.getLong("remote") } }
        if (now == remotes && complete) return
        remotes = now
        worker.execute {
            if (now !== remotes) return@execute
            complete = false
            val old = System.currentTimeMillis() - 3600_000
            dir.listFiles()?.forEach { f -> if (f.name.substringBeforeLast('.').toLongOrNull() !in now && f.lastModified() < old) f.delete() }
            for (thumb in listOf(true, false)) for ((id, remote) in now) {
                if (now !== remotes) return@execute
                if (remote != null && !file(id, thumb).exists() && fetch(id, thumb, true) == null && site.ask("GET", "/api/health").status != 200) return@execute
            }
            complete = true
        }
    }
    @Volatile private var complete = false

    fun clear() {
        remotes = emptyMap()
        worker.submit { dir.listFiles()?.forEach { it.delete() } }.get()
    }
}
