package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AutoApproveCapTest {
    private val t0 = 1_800_000_000_000L

    @Test
    fun allowsUpToCapThenPausesAndRollsOver() {
        val w = AutoApproveCap.ApprovalWindow()
        repeat(AutoApproveCap.HOURLY_CAP - 1) { i ->
            assertTrue("klik ke-${i + 1}", w.allowed(t0 + i))
            assertEquals(0L, w.record(t0 + i))
        }
        assertTrue(w.allowed(t0 + 19))
        assertTrue("klik ke-20 memicu jeda", w.record(t0 + 19) > 0L)
        assertFalse("klik ke-21 ditolak", w.allowed(t0 + 20))
        // Event pertama (t0) kedaluwarsa tepat t0 + WINDOW_MS.
        assertFalse(w.allowed(t0 + AutoApproveCap.WINDOW_MS - 1))
        assertTrue(w.allowed(t0 + AutoApproveCap.WINDOW_MS))
        assertEquals(19, w.timestamps(t0 + AutoApproveCap.WINDOW_MS).size)
    }

    @Test
    fun persistRoundTripPrunesExpired() {
        val w = AutoApproveCap.ApprovalWindow()
        w.record(t0, 3)
        w.record(t0 + 1_000, 2)
        val encoded = AutoApproveCap.encodeWindows(mapOf("acc-1" to w), t0 + 2_000)
        assertEquals("acc-1|${t0},${t0},${t0},${t0 + 1_000},${t0 + 1_000}", encoded)
        val decoded = AutoApproveCap.decodeWindows(encoded, t0 + 2_000)
        assertEquals(5, decoded["acc-1"]!!.timestamps(t0 + 2_000).size)
        // Restart lama: event kedaluwarsa dibuang saat decode.
        val later = AutoApproveCap.decodeWindows(encoded, t0 + AutoApproveCap.WINDOW_MS + 1)
        assertEquals(2, later["acc-1"]!!.timestamps().size)
        assertTrue(AutoApproveCap.decodeWindows("rusak", t0).isEmpty())
        assertTrue(AutoApproveCap.decodeWindows(null, t0).isEmpty())
    }
}
