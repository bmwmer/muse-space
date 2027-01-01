package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Kontrak dasar SpaceConfig hasil port dari muse-multi. */
class SpaceConfigTest {

    @Test
    fun roomIsLowercasedAndSlugified() {
        val config = SpaceConfig(roomName = "  Ruang Saya!! ")
        assertEquals("ruang-saya", config.normalizedRoom)
    }

    @Test
    fun emptyRoomFallsBackToMain() {
        assertEquals("main", SpaceConfig(roomName = "").normalizedRoom)
        assertEquals("main", SpaceConfig(roomName = "---").normalizedRoom)
    }

    @Test
    fun baseUrlTrailingSlashIsTrimmed() {
        val config = SpaceConfig(baseUrl = "https://example.workers.dev/")
        assertEquals("https://example.workers.dev", config.normalizedBaseUrl)
    }

    @Test
    fun configuredRequiresHttpsUrl() {
        assertTrue(SpaceConfig(baseUrl = "https://example.workers.dev").isConfigured)
        assertFalse(SpaceConfig(baseUrl = "http://example.workers.dev").isConfigured)
        assertFalse(SpaceConfig(baseUrl = "").isConfigured)
    }
}
