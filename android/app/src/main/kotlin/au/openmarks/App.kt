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
    lateinit var surveys: Surveys private set
    lateinit var files: Files private set
    lateinit var updates: Updates private set
    /** The page on screen, if there is one. */
    @Volatile var bridge: Bridge? = null

    override fun onCreate() {
        super.onCreate()
        store = Store(this)
        site = Site(this)
        charts = Charts(store, site)
        downloads = Downloads(this)
        surveys = Surveys(this)
        files = Files(File(filesDir, "files").apply { mkdirs() }, site)
        updates = Updates(this)
        Executors.newSingleThreadExecutor().apply { execute { runCatching { store.trim() } }; shutdown() }
    }
    /** Whether something is being copied onto the phone. */
    val copying get() = downloads.working || surveys.working
    fun event(name: String, value: Any) { bridge?.event(name, value) }
    fun startDownloadService() { startDownloads() }
}

/** Mark photos and documents, kept as files named by the number they have on this phone. */
class Files(private val root: File, private val site: Site) {
    enum class Kind(val folder: String, val ending: String, val path: String) {
        THUMB("photos", ".thumb", "/api/photos/%d?size=thumb"), PHOTO("photos", ".jpg", "/api/photos/%d"), DOCUMENT("documents", "", "/api/documents/%d")
    }
    private val worker = Executors.newSingleThreadExecutor()
    /** The website's numbers, for files that came from here. */
    @Volatile private var remotes: Map<String, Long?> = emptyMap()
    @Volatile private var complete = false

    fun file(kind: Kind, id: Long) = File(File(root, kind.folder).apply { mkdirs() }, "$id${kind.ending}")

    /** Null if it isn't here and can't be fetched now. */
    fun read(kind: Kind, id: Long): File? = file(kind, id).takeIf { it.exists() } ?: fetch(kind, id, false)

    private fun fetch(kind: Kind, id: Long, patient: Boolean): File? {
        val remote = (if (id > 0) id else remotes["${kind.folder}/$id"]) ?: return null
        val path = kind.path.format(remote)
        val r = if (patient) site.ask("GET", path) else site.tile(path)
        if (r.status != 200) return null
        // Written beside and then moved, so that a half-written file is never used.
        val to = file(kind, id)
        val part = File.createTempFile("incoming", null, root)
        part.writeBytes(r.body)
        check(part.renameTo(to))
        return to
    }

    /** Fetches every file that isn't here yet, small photos first and documents last, and removes those no longer in use. */
    fun keep(lists: Map<String, JSONArray>) {
        val now = LinkedHashMap<String, Long?>()
        for ((folder, list) in lists) for (i in 0 until list.length()) list.getJSONObject(i).let { now["$folder/${it.getLong("id")}"] = if (it.isNull("remote")) null else it.getLong("remote") }
        if (now == remotes && complete) return
        complete = false
        remotes = now
        worker.execute {
            if (now !== remotes) return@execute
            // A file is written just before its mark mentions it, so a new one is left alone.
            val old = System.currentTimeMillis() - 3600_000
            for (folder in lists.keys) File(root, folder).listFiles()?.forEach { if ("$folder/${it.name.substringBefore('.')}" !in now && it.lastModified() < old) it.delete() }
            for (kind in Kind.entries) for ((key, remote) in now) {
                if (now !== remotes) return@execute
                val id = key.substringAfter('/').toLong()
                if (!key.startsWith("${kind.folder}/") || remote == null || file(kind, id).exists()) continue
                if (fetch(kind, id, true) == null && site.ask("GET", "/api/health").status != 200) return@execute
            }
            complete = true
        }
    }

    fun clear() {
        remotes = emptyMap()
        worker.submit { root.deleteRecursively(); root.mkdirs() }.get()
    }
}
