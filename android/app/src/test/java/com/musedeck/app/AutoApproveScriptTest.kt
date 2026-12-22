package com.musedeck.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Kontrak keamanan script auto-approve. Perilaku klik penuh diuji di
 * desktop lewat DOM palsu; di Android script yang sama diverifikasi
 * di sini sebagai kontrak teks (WebView tidak bisa dijalankan di unit
 * test JVM).
 */
class AutoApproveScriptTest {
    private val script = AutoApprove.scanScript()

    @Test
    fun `hanya host muse`() {
        assertTrue(script.contains("host==='muse.ai'"))
        assertTrue(script.contains("host.endsWith('.muse.ai')"))
    }

    @Test
    fun `tidak pernah mengeklik tolak`() {
        // Tolak hanya diklasifikasi, tidak pernah menjadi target klik.
        assertTrue(script.contains("return 'deny'"))
        assertFalse(script.contains("click(deny"))
        // Target klik hanya tombol allow/approve.
        assertTrue(script.contains("if(k!=='all'&&k!=='once')continue;"))
    }

    @Test
    fun `butuh kartu dengan tombol tolak`() {
        // approve tanpa deny di kartu yang sama dilewati.
        assertTrue(script.contains("if(!card)continue;"))
        assertTrue(script.contains("classify(bs[i])==='deny'"))
    }

    @Test
    fun `prompt media dan notifikasi dilewati`() {
        assertTrue(script.contains("if(UNSAFE.test(text))continue;"))
        for (word in listOf("microphone", "camera", "location", "notification")) {
            assertTrue("UNSAFE harus menyebut $word", script.contains(word))
        }
    }

    @Test
    fun `klik dibatasi dan dijeda`() {
        assertTrue(
            script.contains("n<${AutoApprove.MAX_CLICKS_PER_SCAN}")
        )
        assertTrue(script.contains("__museAutoClickedAt"))
        assertTrue(script.contains("<3000"))
    }

    @Test
    fun `tidak menyimpan apa pun`() {
        assertFalse(script.contains("localStorage"))
        assertFalse(script.contains("document.cookie"))
    }

    @Test
    fun `always allow dipilih dan shadow DOM dicari`() {
        // Tombol "always allow" diterima tanpa kata approval tambahan…
        assertTrue(script.contains("k!=='all'&&!APPROVAL.test(text)"))
        // …tapi banner cookie tetap dilewati.
        assertTrue(script.contains("if(CONSENT.test(text))continue;"))
        // Tombol di dalam shadow root ikut ditemukan.
        assertTrue(script.contains("allButtons(document,[])"))
        assertTrue(script.contains("nodes[n].shadowRoot"))
    }
}
