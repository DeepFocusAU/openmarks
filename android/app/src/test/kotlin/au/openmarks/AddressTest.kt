package au.openmarks

import org.junit.Assert.assertEquals
import org.junit.Test

class AddressTest {
    @Test fun readsWhatPeopleType() {
        for ((typed, want) in mapOf(
            "192.168.1.20" to "http://192.168.1.20:8080", " 192.168.1.20:9000/ " to "http://192.168.1.20:9000", "http://10.0.0.5" to "http://10.0.0.5",
            "Marks.Example.com" to "https://marks.example.com", "https://marks.example.com/" to "https://marks.example.com", "http://marks.example.com" to "http://marks.example.com",
            "desktop.local" to "http://desktop.local:8080", "8.8.8.8" to "https://8.8.8.8", "" to null, "not an address" to null, "me@evil.example" to null,
        )) assertEquals(typed, want, siteAddress(typed))
    }
}
