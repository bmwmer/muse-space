package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Kontrak jendela bergulir batas approval otomatis per akun. */
class AutoApproveWindowTest {
    @Test
    fun `batas tercapai lalu pulih sendiri`() {
        val w = AutoApprove.ApprovalWindow()
        val t0 = 1_000_000L
        repeat(AutoApprove.HOURLY_CAP - 1) {
            assertFalse(w.record(t0 + it, 1))
        }
        assertTrue("klik ke-20 mencapai batas", w.record(t0 + 19, 1))
        assertFalse(w.allowed(t0 + 20))
        // Event tertua kedaluwarsa: satu slot bebas lagi, tanpa restart.
        assertTrue(w.allowed(t0 + AutoApprove.WINDOW_MS))
    }

    @Test
    fun `beberapa klik sekaligus dihitung semua`() {
        val w = AutoApprove.ApprovalWindow()
        val t0 = 9_000_000L
        repeat(6) { w.record(t0 + it, AutoApprove.MAX_CLICKS_PER_SCAN) }
        assertTrue("18 < 20", w.allowed(t0 + 7))
        assertTrue(w.record(t0 + 8, AutoApprove.MAX_CLICKS_PER_SCAN))
        assertFalse(w.allowed(t0 + 9))
    }

    @Test
    fun `encode decode bertahan restart`() {
        val now = 1_000_000L
        val w = AutoApprove.ApprovalWindow()
        repeat(3) { w.record(now - 1_000 + it, 1) }
        val raw = AutoApprove.encodeWindows(mapOf("a1" to w), now)
        val back = AutoApprove.decodeWindows(raw, now)
        assertEquals(1, back.size)
        assertEquals(3, back.getValue("a1").timestamps().size)
    }

    @Test
    fun `event kedaluwarsa dibuang saat decode`() {
        val now = 10_000_000L
        val expired = now - AutoApprove.WINDOW_MS - 1
        val raw = "a1|$expired,${now - 100}"
        val back = AutoApprove.decodeWindows(raw, now)
        assertEquals(listOf(now - 100), back.getValue("a1").timestamps())
    }

    @Test
    fun `format simpanan rusak tidak membuat crash`() {
        assertTrue(AutoApprove.decodeWindows(null, 0).isEmpty())
        assertTrue(AutoApprove.decodeWindows("", 0).isEmpty())
        assertTrue(AutoApprove.decodeWindows("tanpa-pemisah;|;a|b,c", 0).isEmpty())
    }
}
