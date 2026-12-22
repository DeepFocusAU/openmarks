package au.openmarks

import java.io.ByteArrayOutputStream
import java.util.zip.CRC32
import java.util.zip.Deflater
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/** Combines depth surveys the way the website's layers.ts does, so that both show the same chart. */

const val TILE = 512

class ChartLayer(val id: String, val depth: Boolean, val maxZoom: Int, val west: Double, val south: Double, val east: Double, val north: Double)

/** What a source has for one tile. */
sealed interface Raw {
    class Data(val bytes: ByteArray) : Raw
    /** The survey has nothing here. */
    data object Empty : Raw
    /** It isn't on the phone and the website can't be reached. */
    data object Missing : Raw
}

fun projectX(lng: Double, z: Int) = (lng + 180) / 360 * TILE * (1L shl z)
fun projectY(lat: Double, z: Int): Double {
    val s = sin(max(-85.05, min(85.05, lat)) * PI / 180)
    return (0.5 - ln((1 + s) / (1 - s)) / (4 * PI)) * TILE * (1L shl z)
}

/** Which tiles of a zoom touch an area. */
class TileRange(val z: Int, west: Double, south: Double, east: Double, north: Double) {
    private val top = (1 shl z) - 1
    private fun at(v: Double) = floor(v / TILE).toInt().coerceIn(0, top)
    val x0 = at(projectX(west, z)); val x1 = at(projectX(east, z))
    val y0 = at(projectY(north, z)); val y1 = at(projectY(south, z))
    val count get() = (x1 - x0 + 1L) * (y1 - y0 + 1L)
    operator fun contains(t: Pair<Int, Int>) = t.first in x0..x1 && t.second in y0..y1
}

fun decodeTerrarium(rgb: Int): Float {
    val n = rgb and 0xffffff
    return if (n == 0) Float.NaN else n / 256f - 32768f
}

class Depth(
    private val raw: (ChartLayer, Int, Int, Int) -> Raw,
    private val decode: (ByteArray) -> FloatArray,
    private val cacheSize: Int = 32,
) {
    /** Finest first. */
    @Volatile var layers: List<ChartLayer> = emptyList()
        set(value) { field = value.filter { it.depth }; forget() }

    private class Grid(val values: FloatArray?, val missing: Boolean)
    private val cache = object : LinkedHashMap<String, Grid>(64, 0.75f, true) {
        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Grid>) = size > cacheSize
    }
    fun forget() = synchronized(cache) { cache.clear() }

    private fun tile(l: ChartLayer, z: Int, x: Int, y: Int): Grid {
        val key = "${l.id}/$z/$x/$y"
        synchronized(cache) { cache[key] }?.let { return it }
        val grid = when (val r = raw(l, z, x, y)) {
            is Raw.Data -> Grid(decode(r.bytes), false)
            Raw.Empty -> Grid(null, false)
            Raw.Missing -> return Grid(null, true)
        }
        synchronized(cache) { cache[key] = grid }
        return grid
    }

    /**
     * Heights at tile-pixel positions of zoom z, on a smooth curve through the survey's own values (Catmull-Rom),
     * or a straight line beside gaps. NaN where the nearest cell is empty. The second result says whether tiles were missing.
     */
    private fun sample(l: ChartLayer, z: Int, xs: DoubleArray, ys: DoubleArray): Pair<FloatArray, Boolean> {
        val out = FloatArray(xs.size) { Float.NaN }
        val n = 1 shl z
        val tiles = HashMap<Long, Grid>()
        var missing = false
        var lastKey = -1L
        var last: FloatArray? = null
        fun at(cx: Int, cy: Int): Double {
            val tx = Math.floorDiv(cx, TILE); val ty = Math.floorDiv(cy, TILE)
            if (tx < 0 || ty < 0 || tx >= n || ty >= n) return Double.NaN
            val key = ty.toLong() * n + tx
            if (key != lastKey) {
                val g = tiles.getOrPut(key) { tile(l, z, tx, ty) }
                missing = missing || g.missing
                lastKey = key
                last = g.values
            }
            return last?.get((cy - ty * TILE) * TILE + (cx - tx * TILE))?.toDouble() ?: Double.NaN
        }
        val wx = DoubleArray(4); val wy = DoubleArray(4)
        fun curve(w: DoubleArray, t: Double) {
            w[0] = t * (-0.5 + t * (1 - 0.5 * t))
            w[1] = 1 + t * t * (-2.5 + 1.5 * t)
            w[2] = t * (0.5 + t * (2 - 1.5 * t))
            w[3] = t * t * (-0.5 + 0.5 * t)
        }
        for (i in xs.indices) {
            val x = xs[i] - 0.5; val y = ys[i] - 0.5
            val x0 = floor(x).toInt(); val y0 = floor(y).toInt()
            val fx = x - x0; val fy = y - y0
            curve(wx, fx); curve(wy, fy)
            var sum = 0.0
            for (r in 0..3) for (c in 0..3) sum += at(x0 - 1 + c, y0 - 1 + r) * wx[c] * wy[r]
            if (!sum.isNaN()) { out[i] = sum.toFloat(); continue }
            if (at(floor(x + 0.5).toInt(), floor(y + 0.5).toInt()).isNaN()) continue
            sum = 0.0
            var weight = 0.0
            for (r in 0..1) for (c in 0..1) {
                val v = at(x0 + c, y0 + r)
                val w = (if (c == 1) fx else 1 - fx) * (if (r == 1) fy else 1 - fy)
                if (!v.isNaN()) { sum += v * w; weight += w }
            }
            if (weight > 0) out[i] = (sum / weight).toFloat()
        }
        return out to missing
    }

    private fun grid(l: ChartLayer, z: Int, x: Int, y: Int): Grid {
        if (z <= l.maxZoom) return tile(l, z, x, y)
        val k = 1 shl (z - l.maxZoom)
        val own = tile(l, l.maxZoom, x / k, y / k)
        if (own.values == null) return own
        val xs = DoubleArray(TILE * TILE) { (x.toDouble() * TILE + it % TILE + 0.5) / k }
        val ys = DoubleArray(TILE * TILE) { (y.toDouble() * TILE + it / TILE + 0.5) / k }
        // A missing neighbour only touches the last row or column.
        return Grid(sample(l, l.maxZoom, xs, ys).first, false)
    }

    /** The combined surveys, NaN where none has data. Null when nothing here is known and something is missing. */
    fun heights(z: Int, x: Int, y: Int): FloatArray? {
        val out = FloatArray(TILE * TILE) { Float.NaN }
        var missing = false
        var any = false
        for (l in layers) {
            val g = grid(l, z, x, y)
            missing = missing || g.missing
            val v = g.values ?: continue
            var gaps = 0
            for (i in out.indices) if (out[i].isNaN()) { out[i] = v[i]; if (v[i].isNaN()) gaps++ else any = true }
            if (gaps == 0) break
        }
        return if (missing && !any) null else out
    }

    /** Height and survey for each [lng, lat]. */
    fun at(points: List<DoubleArray>): List<Pair<Double, String>?> {
        val out = arrayOfNulls<Pair<Double, String>>(points.size)
        for (l in layers) {
            val todo = points.indices.filter { out[it] == null && points[it][0] in l.west..l.east && points[it][1] in l.south..l.north }
            if (todo.isEmpty()) continue
            val xs = DoubleArray(todo.size) { projectX(points[todo[it]][0], l.maxZoom) }
            val ys = DoubleArray(todo.size) { projectY(points[todo[it]][1], l.maxZoom) }
            val v = sample(l, l.maxZoom, xs, ys).first
            todo.forEachIndexed { k, i -> if (!v[k].isNaN()) out[i] = floor(v[k] * 100.0 + 0.5) / 100 to l.id }
        }
        return out.toList()
    }
}

/** Heights as a "terrarium" PNG. Unknown cells become sea level, which the chart draws as see-through. */
fun terrariumPng(heights: FloatArray): ByteArray {
    val rows = ByteArray(TILE * (TILE * 3 + 1))
    var p = 0
    for (r in 0 until TILE) {
        rows[p++] = 1 // each byte is stored as its difference from the pixel before, which packs far better
        var pr = 0; var pg = 0; var pb = 0
        for (c in 0 until TILE) {
            val h = heights[r * TILE + c].let { if (it.isNaN()) 0f else it }
            val step = if (abs(h) < 200) 32 else if (abs(h) < 1000) 8 else 2
            val n = (((h * step).roundToInt().toDouble() / step + 32768) * 256).roundToInt().coerceIn(1, 0xffffff)
            val red = n shr 16; val g = n shr 8 and 255; val b = n and 255
            rows[p++] = (red - pr).toByte(); rows[p++] = (g - pg).toByte(); rows[p++] = (b - pb).toByte()
            pr = red; pg = g; pb = b
        }
    }
    val out = ByteArrayOutputStream(1 shl 18)
    fun int(v: Int) = byteArrayOf((v ushr 24).toByte(), (v ushr 16).toByte(), (v ushr 8).toByte(), v.toByte())
    fun chunk(type: String, data: ByteArray, length: Int = data.size) {
        val name = type.toByteArray()
        val crc = CRC32().apply { update(name); update(data, 0, length) }
        out.write(int(length)); out.write(name); out.write(data, 0, length); out.write(int(crc.value.toInt()))
    }
    out.write(byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    chunk("IHDR", int(TILE) + int(TILE) + byteArrayOf(8, 2, 0, 0, 0))
    val z = Deflater(1)
    val packed = ByteArrayOutputStream(1 shl 18)
    val buffer = ByteArray(1 shl 16)
    z.setInput(rows); z.finish()
    while (!z.finished()) packed.write(buffer, 0, z.deflate(buffer))
    z.end()
    chunk("IDAT", packed.toByteArray())
    chunk("IEND", ByteArray(0))
    return out.toByteArray()
}
