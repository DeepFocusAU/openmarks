package au.openmarks

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

const val LAND = "land"

class Area(
    val id: Long, val name: String, val west: Double, val south: Double, val east: Double, val north: Double, val state: String, val landZoom: Int,
    /** The layers already copied, one per line. */
    val doneLayers: Set<String>,
    /** How far into the next layer the download got: its id, the last tile and the bytes so far. */
    val reached: List<String>?, val progress: Double, val bytes: Long, val error: String?,
) {
    fun range(z: Int) = TileRange(z, west, south, east, north)
}

/** Every chart tile on the phone. Tiles in a downloaded area are pinned. The rest are what was looked at while online, and make way when space runs short. */
class Store(context: Context) : SQLiteOpenHelper(context, "maps.db", null, 1) {
    private val cacheLimit = 300L shl 20

    override fun onConfigure(db: SQLiteDatabase) {
        // Android has already made a table by now, so the setting only takes hold after a VACUUM.
        val set = db.rawQuery("PRAGMA auto_vacuum", null).use { it.moveToFirst() && it.getInt(0) == 2 }
        if (!set) { db.execSQL("PRAGMA auto_vacuum = 2"); db.execSQL("VACUUM") }
        db.enableWriteAheadLogging()
    }
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE tiles (src TEXT, z INTEGER, x INTEGER, y INTEGER, data BLOB NOT NULL, pin INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (src, z, x, y))")
        db.execSQL("CREATE TABLE web (url TEXT PRIMARY KEY, data BLOB NOT NULL, type TEXT, at INTEGER NOT NULL)")
        db.execSQL(
            "CREATE TABLE areas (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, w REAL, s REAL, e REAL, n REAL, state TEXT, land_zoom INTEGER, " +
                "done_layers TEXT NOT NULL DEFAULT '', reached TEXT, progress REAL NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0, error TEXT)",
        )
    }
    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) {}

    private fun args(src: String, z: Int, x: Int, y: Int) = arrayOf(src, "$z", "$x", "$y")

    /** An empty result means the source is known to have nothing there. */
    fun tile(src: String, z: Int, x: Int, y: Int): ByteArray? =
        readableDatabase.rawQuery("SELECT data FROM tiles WHERE src = ? AND z = ? AND x = ? AND y = ?", args(src, z, x, y)).use { if (it.moveToFirst()) it.getBlob(0) ?: ByteArray(0) else null }

    fun size(src: String, z: Int, x: Int, y: Int): Int? =
        readableDatabase.rawQuery("SELECT length(data) FROM tiles WHERE src = ? AND z = ? AND x = ? AND y = ?", args(src, z, x, y)).use { if (it.moveToFirst()) it.getInt(0) else null }

    /** The size of a stored tile, which becomes pinned, or null if it isn't here. */
    fun pin(src: String, z: Int, x: Int, y: Int): Int? {
        val size = size(src, z, x, y)
        if (size != null) writableDatabase.execSQL("UPDATE tiles SET pin = 1 WHERE src = ? AND z = ? AND x = ? AND y = ? AND pin = 0", args(src, z, x, y))
        return size
    }

    fun putTile(src: String, z: Int, x: Int, y: Int, data: ByteArray, pin: Boolean) {
        // Looking at a tile again must not unpin it.
        writableDatabase.compileStatement(
            "INSERT INTO tiles VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (src, z, x, y) DO UPDATE SET data = excluded.data, pin = max(pin, excluded.pin), at = excluded.at".takeIf { UPSERT }
                ?: "INSERT OR REPLACE INTO tiles VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).use {
            it.bindString(1, src); it.bindLong(2, z.toLong()); it.bindLong(3, x.toLong()); it.bindLong(4, y.toLong())
            it.bindBlob(5, data); it.bindLong(6, if (pin) 1 else 0); it.bindLong(7, System.currentTimeMillis())
            it.executeInsert()
        }
    }

    class Page(val data: ByteArray, val type: String?, val at: Long)
    fun page(url: String): Page? =
        readableDatabase.rawQuery("SELECT data, type, at FROM web WHERE url = ?", arrayOf(url)).use { if (it.moveToFirst()) Page(it.getBlob(0) ?: ByteArray(0), it.getString(1), it.getLong(2)) else null }
    fun putPage(url: String, data: ByteArray, type: String?) {
        writableDatabase.insertWithOnConflict("web", null, ContentValues().apply {
            put("url", url); put("data", data); put("type", type); put("at", System.currentTimeMillis())
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun areas(): List<Area> = readableDatabase.rawQuery("SELECT id, name, w, s, e, n, state, land_zoom, done_layers, reached, progress, bytes, error FROM areas ORDER BY id", null).use { c ->
        buildList {
            while (c.moveToNext()) add(
                Area(
                    c.getLong(0), c.getString(1), c.getDouble(2), c.getDouble(3), c.getDouble(4), c.getDouble(5), c.getString(6), c.getInt(7),
                    c.getString(8).lines().filter(String::isNotEmpty).toSet(), c.getString(9)?.split("|"), c.getDouble(10), c.getLong(11), c.getString(12),
                ),
            )
        }
    }
    fun addArea(name: String, w: Double, s: Double, e: Double, n: Double, landZoom: Int): Long = writableDatabase.insertOrThrow("areas", null, ContentValues().apply {
        put("name", name); put("w", w); put("s", s); put("e", e); put("n", n); put("land_zoom", landZoom); put("state", "waiting")
    })
    fun setArea(id: Long, vararg values: Pair<String, Any?>) {
        val row = ContentValues()
        for ((k, v) in values) when (v) {
            null -> row.putNull(k)
            is String -> row.put(k, v)
            is Double -> row.put(k, v)
            is Long -> row.put(k, v)
            else -> error("Can't store $k")
        }
        writableDatabase.update("areas", row, "id = ?", arrayOf("$id"))
    }

    /** Removes an area's tiles, except those another area also has. */
    fun removeArea(id: Long) {
        val all = areas()
        val gone = all.find { it.id == id } ?: return
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("areas", "id = ?", arrayOf("$id"))
            for (z in 0..22) {
                val inside = "z = $z AND ${gone.range(z).let { "x BETWEEN ${it.x0} AND ${it.x1} AND y BETWEEN ${it.y0} AND ${it.y1}" }}"
                val others = all.filter { it.id != id }.joinToString("") { a -> a.range(z).let { " AND NOT (x BETWEEN ${it.x0} AND ${it.x1} AND y BETWEEN ${it.y0} AND ${it.y1})" } }
                db.execSQL("DELETE FROM tiles WHERE src IN (SELECT DISTINCT src FROM tiles WHERE src NOT LIKE 'survey-%') AND $inside$others")
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        shrink()
    }

    /** Drops tiles of layers that were removed from the website. */
    fun keepLayers(ids: Collection<String>) {
        val here = readableDatabase.rawQuery("SELECT DISTINCT src FROM tiles", null).use { c -> buildList { while (c.moveToNext()) add(c.getString(0)) } }
        val old = here.filterNot { it.startsWith("survey-") } - ids.toSet() - LAND
        for (src in old) writableDatabase.delete("tiles", "src = ?", arrayOf(src))
        if (old.isNotEmpty()) shrink()
    }

    /** Drops everything kept of a survey's data. */
    fun dropSurvey(id: Long) {
        writableDatabase.delete("tiles", "src LIKE ?", arrayOf("survey-$id-%"))
        shrink()
    }

    /** Keeps the tiles saved while browsing within their limit, oldest out first. */
    fun trim() {
        var over = readableDatabase.rawQuery("SELECT coalesce(sum(length(data)), 0) FROM tiles WHERE pin = 0", null).use { it.moveToFirst(); it.getLong(0) } - cacheLimit
        if (over <= 0) return
        val rows = readableDatabase.rawQuery("SELECT rowid, length(data) FROM tiles WHERE pin = 0 ORDER BY at", null).use { c ->
            buildList { while (over > 0 && c.moveToNext()) { add(c.getLong(0)); over -= c.getLong(1) } }
        }
        rows.chunked(500).forEach { writableDatabase.execSQL("DELETE FROM tiles WHERE rowid IN (${it.joinToString()})") }
        shrink()
    }
    private fun shrink() {
        writableDatabase.rawQuery("PRAGMA incremental_vacuum", null).use { while (it.moveToNext()) { /* each step frees a page */ } }
    }
    fun clear() {
        for (t in listOf("tiles", "areas", "web")) writableDatabase.delete(t, null, null)
        shrink()
    }

    private companion object {
        /** Android 11 was the first with a SQLite that can do both in one step. */
        val UPSERT = android.os.Build.VERSION.SDK_INT >= 30
    }
}
