package au.openmarks

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.FutureTask

/** Chart tiles for the web page: from the phone if they're here, otherwise fetched and kept. */
class Charts(private val store: Store, private val site: Site) {
    private val depth = Depth(::raw, ::decode)
    @Volatile var layers: List<ChartLayer> = emptyList()
        private set

    fun setLayers(json: JSONArray) {
        layers = (0 until json.length()).map { i ->
            val l = json.getJSONObject(i)
            val b = l.getJSONArray("bounds")
            ChartLayer(l.getString("id"), l.getString("kind") == "depth", l.getInt("maxzoom"), b.getDouble(0), b.getDouble(1), b.getDouble(2), b.getDouble(3))
        }
        store.keepLayers(layers.map { it.id })
        forget()
    }
    /** After new tiles have arrived, what was drawn without them is out of date. */
    fun forget() {
        depth.layers = layers
        synchronized(drawn) { drawn.clear() }
    }

    private fun raw(l: ChartLayer, z: Int, x: Int, y: Int): Raw {
        if (z > l.maxZoom || x to y !in TileRange(z, l.west, l.south, l.east, l.north)) return Raw.Empty
        val data = store.tile(l.id, z, x, y) ?: run {
            val r = site.tile("/api/sync/tile/${l.id}/$z/$x/$y")
            if (r.status != 200 && r.status != 204) return Raw.Missing
            r.body.also { store.putTile(l.id, z, x, y, it, false) }
        }
        return if (data.isEmpty()) Raw.Empty else Raw.Data(data)
    }

    private fun decode(webp: ByteArray): FloatArray {
        val o = BitmapFactory.Options().apply { inPremultiplied = false; inScaled = false; inPreferredConfig = Bitmap.Config.ARGB_8888 }
        val b = BitmapFactory.decodeByteArray(webp, 0, webp.size, o) ?: throw IOException("Unreadable tile")
        val pixels = IntArray(TILE * TILE)
        b.getPixels(pixels, 0, TILE, 0, 0, TILE, TILE)
        b.recycle()
        return FloatArray(pixels.size) { decodeTerrarium(pixels[it]) }
    }

    private val drawing = ConcurrentHashMap<String, FutureTask<ByteArray?>>()
    private val drawn = object : LinkedHashMap<String, ByteArray>(64, 0.75f, true) {
        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, ByteArray>) = size > 48
    }
    /** The chart asks for each tile several times at once, for colours, relief, contours and 3D. It's drawn once. */
    fun depthTile(z: Int, x: Int, y: Int): ByteArray? {
        val key = "$z/$x/$y"
        synchronized(drawn) { drawn[key] }?.let { return it }
        val now = layers
        val mine = FutureTask {
            depth.heights(z, x, y)?.let(::terrariumPng)?.also { if (now === layers) synchronized(drawn) { drawn[key] = it } }
        }
        val task = drawing.putIfAbsent(key, mine) ?: mine.also { try { it.run() } finally { drawing.remove(key) } }
        return task.get()
    }

    /** True if there's nothing to draw a tile from until the website is back in reach. */
    fun lacks(z: Int, x: Int, y: Int): Boolean {
        if (!site.away) return false
        val sizes = layers.filter { it.depth }.mapNotNull { l ->
            val up = (z - l.maxZoom).coerceAtLeast(0)
            // An empty tile is one the survey has nothing in, and -1 is one that isn't here.
            if (x shr up to (y shr up) in TileRange(z - up, l.west, l.south, l.east, l.north)) store.size(l.id, z - up, x shr up, y shr up) ?: -1 else null
        }
        return -1 in sizes && sizes.none { it > 0 }
    }

    fun imageTile(id: String, z: Int, x: Int, y: Int): ByteArray? {
        val l = layers.find { it.id == id } ?: return null
        return when (val r = raw(l, z, x, y)) { is Raw.Data -> r.bytes; Raw.Empty -> CLEAR; Raw.Missing -> null }
    }

    fun depths(points: JSONArray): JSONArray {
        val at = (0 until points.length()).map { i -> points.getJSONArray(i).let { doubleArrayOf(it.getDouble(0), it.getDouble(1)) } }
        return JSONArray(depth.at(at).map { JSONObject().put("elevation", it?.first ?: JSONObject.NULL).put("source", it?.second ?: JSONObject.NULL) })
    }

    /** The land map, from OpenFreeMap. Its tiles are kept by place alone, because their address changes with every release. */
    fun land(url: String): ByteArray? {
        val m = LAND_TILE.find(url)
        if (m != null) {
            val (z, x, y) = m.destructured.toList().map(String::toInt)
            val data = store.tile(LAND, z, x, y) ?: fetchLand(url)?.also { store.putTile(LAND, z, x, y, it, false) } ?: return null
            return unzip(data)
        }
        val page = store.page(url)
        // Only the style and the tile list change under the same address.
        val lasting = !url.contains("/styles/") && !url.endsWith("/planet")
        if (page != null && (lasting || System.currentTimeMillis() - page.at < 86400_000)) return unzip(page.data)
        val fresh = fetchLand(url)
        if (fresh != null) store.putPage(url, fresh, null)
        return (fresh ?: page?.data)?.let(::unzip)
    }

    private var awayUntil = 0L
    /** Kept compressed, as it arrives. */
    fun fetchLand(url: String, patient: Boolean = false): ByteArray? {
        if (!patient && System.currentTimeMillis() < awayUntil) return null
        val r = try {
            request(url, headers = mapOf("accept-encoding" to "gzip", "user-agent" to "${BuildConfig.NAME}-Android"), connectMs = if (patient) 15_000 else 5000, readMs = 30_000)
        } catch (_: IOException) {
            awayUntil = System.currentTimeMillis() + 15_000
            return null
        }
        return when (r.status) { 200 -> r.body; 204, 404 -> if (LAND_TILE.containsMatchIn(url)) ByteArray(0) else null; else -> null }
    }
    private fun unzip(data: ByteArray) =
        if (data.size > 2 && data[0] == 0x1f.toByte() && data[1] == 0x8b.toByte()) java.util.zip.GZIPInputStream(data.inputStream()).use { it.readBytes() } else data

    companion object {
        const val LAND_HOST = "tiles.openfreemap.org"
        private val LAND_TILE = Regex("""/planet/[^/]+/(\d+)/(\d+)/(\d+)\.pbf$""")
        /** A see-through 1 x 1 PNG. */
        private val CLEAR: ByteArray = android.util.Base64.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", 0)
    }
}
