package au.openmarks

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReleaseTest {
    private val hash = "0123456789abcdef".repeat(4)
    private fun json(file: String = "OpenMarks-1.5.apk", size: Long = 3_400_000, code: String = "6", sha: String = hash) =
        """{"version":"1.5","file":"$file","size":$size,"code":$code,"sha256":"$sha"}"""

    @Test fun readsARelease() = assertEquals(Release("1.5", 6, "OpenMarks-1.5.apk", 3_400_000, hash), Release.read(json(sha = hash.uppercase())))
    @Test fun refusesWhatItCannotCheck() {
        for (bad in listOf(
            "", "<html>", """{"version":"1.4","file":"OpenMarks-1.4.apk","size":3459379}""", json(code = "0"), json(sha = "abc"), json(size = 0), json(size = 1L shl 40),
            json(file = "../data/openmarks.apk"), json(file = "https://evil.example/a.apk"), json(file = "OpenMarks.zip"),
        )) assertNull(bad, Release.read(bad))
    }
}
