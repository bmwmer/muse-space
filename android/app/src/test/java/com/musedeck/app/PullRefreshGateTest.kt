package com.musedeck.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Kontrak gesture tarik-untuk-menyegarkan (murni, tanpa Android). */
class PullRefreshGateTest {
    private fun gate() = PullRefreshGate(80f)

    @Test
    fun tarikanLewatAmbangMemicuTepatSekali() {
        val g = gate()
        g.onDown(100f, contentAtTop = true)
        assertFalse("di bawah ambang belum boleh", g.onMove(150f))
        assertTrue("melewati ambang harus memicu", g.onMove(181f))
        assertFalse("satu gesture satu pemicu", g.onMove(400f))
    }

    @Test
    fun kontenBelumDiPuncakTidakMemicu() {
        val g = gate()
        g.onDown(100f, contentAtTop = false)
        assertFalse(g.onMove(500f))
    }

    @Test
    fun gestureBerikutnyaBolehMemicuLagi() {
        val g = gate()
        g.onDown(100f, contentAtTop = true)
        assertTrue(g.onMove(200f))
        g.onEnd()
        g.onDown(100f, contentAtTop = true)
        assertTrue(g.onMove(200f))
    }

    @Test
    fun tarikanKeAtasTidakMemicu() {
        val g = gate()
        g.onDown(500f, contentAtTop = true)
        assertFalse(g.onMove(300f))
    }

    @Test
    fun setelahLepasTanpaDownTidakMemicu() {
        val g = gate()
        g.onDown(100f, contentAtTop = true)
        g.onEnd()
        assertFalse(g.onMove(900f))
    }
}
