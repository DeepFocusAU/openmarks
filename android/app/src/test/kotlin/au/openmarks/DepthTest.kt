package au.openmarks

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import kotlin.math.abs

/** Checks the phone's chart against numbers worked out by the website's own code: test/phone-depths.ts writes the file. */
class DepthTest {
    private val fine = ChartLayer("fine", true, 6, 145.0, -40.0, 155.0, -28.0)
    private val coarse = ChartLayer("coarse", true, 3, 90.0, -60.0, 172.0, -8.0)
    private val input = ByteBuffer.wrap(java.util.zip.GZIPInputStream(javaClass.getResourceAsStream("/depths.bin.gz")!!).readBytes())
    private val tiles = HashMap<String, FloatArray>()
    private val grids = ArrayList<Pair<Triple<Int, Int, Int>, FloatArray>>()
    private val spots = ArrayList<Pair<DoubleArray, Double?>>()

    init {
        fun rgb() = FloatArray(TILE * TILE) { decodeTerrarium(((input.get().toInt() and 255) shl 16) or ((input.get().toInt() and 255) shl 8) or (input.get().toInt() and 255)) }
        repeat(input.getInt()) {
            val key = "${if (input.getInt() == 1) "fine" else "coarse"}/${input.getInt()}/${input.getInt()}/${input.getInt()}"
            tiles[key] = rgb()
        }
        repeat(input.getInt()) { grids += Triple(input.getInt(), input.getInt(), input.getInt()) to rgb() }
        repeat(input.getInt()) { spots += doubleArrayOf(input.getDouble(), input.getDouble()) to input.getDouble().takeIf { !it.isNaN() } }
    }
    private fun depth(gone: (String) -> Boolean = { false }) = Depth({ l, z, x, y ->
        val key = "${l.id}/$z/$x/$y"
        if (gone(key)) Raw.Missing else if (key in tiles) Raw.Data(key.toByteArray()) else Raw.Empty
    }, { tiles[String(it)]!! }).apply { layers = listOf(fine, coarse) }

    @Test fun drawsTheSameTiles() {
        val d = depth()
        for ((at, want) in grids) {
            val got = d.heights(at.first, at.second, at.third)!!
            // The website has already rounded these, to a 32nd of a metre when shallow and half a metre when deepest.
            for (i in want.indices) {
                val g = if (got[i].isNaN()) 0f else got[i]
                assertTrue("$at cell $i: ${want[i]} here $g", abs(want[i] - g) <= if (abs(g) < 199) 0.02f else if (abs(g) < 999) 0.07f else 0.3f)
            }
        }
    }
    @Test fun readsTheSameDepths() {
        val got = depth().at(spots.map { it.first })
        spots.forEachIndexed { i, (at, want) ->
            if (want == null) assertNull("${at.toList()}", got[i]) else assertEquals("${at.toList()}", want, got[i]!!.first, 0.011)
        }
        assertTrue(spots.count { it.second != null } > 100 && spots.any { it.second == null })
    }
    @Test fun missingTilesAreNotTakenForEmptySea() {
        val (z, x, y) = grids.first().first
        assertNull(depth { true }.heights(z, x, y))
        // With only the coarse survey on the phone, that is what it shows.
        assertTrue(depth { it.startsWith("fine") }.heights(z, x, y)!!.any { !it.isNaN() })
    }
    @Test fun findsTilesOfAnArea() {
        val r = TileRange(10, 151.0, -34.0, 151.5, -33.5)
        assertTrue((projectX(151.2, 10) / TILE).toInt() to (projectY(-33.8, 10) / TILE).toInt() in r)
        assertEquals((r.x1 - r.x0 + 1L) * (r.y1 - r.y0 + 1L), r.count)
        assertEquals(1L, TileRange(0, -180.0, -90.0, 180.0, 90.0).count)
    }
}
