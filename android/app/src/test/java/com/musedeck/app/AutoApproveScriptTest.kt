package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Kontrak keamanan script auto-approve Android. Perilaku klik penuh
 * diuji di desktop lewat DOM palsu; di Android script diverifikasi
 * sebagai kontrak teks (WebView tidak bisa dijalankan di unit test JVM).
 * Struktur scan mengikuti muse-multi: panel status, dialog, shadow DOM,
 * label sr-only/svg/data-testid, dan buka baris terlipat.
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
        assertTrue(script.contains("return 'deny'"))
        assertFalse(script.contains("click(deny"))
        assertTrue(script.contains("if(k!=='all'&&k!=='once')return;"))
    }

    @Test
    fun `butuh bukti konteks approval`() {
        assertTrue(script.contains("hasDeny(card)"))
        assertTrue(script.contains("if(k!=='all'&&!proven)return;"))
        assertTrue(
            script.contains(
                "[data-testid=\"hatch-status-panel-sliding-surface\"]"
            )
        )
        assertTrue(script.contains("aria-expanded"))
    }

    @Test
    fun `prompt media dan notifikasi dilewati`() {
        assertTrue(script.contains("if(UNSAFE.test(text)||UNSAFE.test(l))return;"))
        for (word in listOf("microphone", "camera", "location", "notification")) {
            assertTrue("UNSAFE harus menyebut $word", script.contains(word))
        }
    }

    @Test
    fun `klik dibatasi dan dijeda`() {
        assertTrue(
            script.contains("clicked<${AutoApprove.MAX_CLICKS_PER_SCAN}")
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
    fun `label kaya dan shadow DOM dibaca`() {
        assertTrue(script.contains("sr-only"))
        assertTrue(script.contains("svg title"))
        assertTrue(script.contains("data-testid"))
        assertTrue(script.contains("allButtons(document,[])"))
        assertTrue(script.contains("nodes[n].shadowRoot"))
    }

    @Test
    fun `kartu inline approval dan urutan always allow dulu`() {
        assertTrue(script.contains("hatch-inline-approval-card"))
        assertTrue(script.contains("data-hatch-approval-surface"))
        assertTrue(script.contains("if(k!==want)return;"))
        assertTrue(
            script.indexOf("sweep('all')") < script.indexOf("sweep('once')")
        )
    }

    @Test
    fun `kartu terlipat dibuka dulu tanpa dihitung klik approval`() {
        assertTrue(script.contains("document.querySelectorAll(CARD)"))
        assertTrue(script.contains("__museAutoOpenedAt"))
        assertTrue(script.contains("<4000"))
        assertTrue(
            script.indexOf("if(clicked===0)sweep('once')") <
                script.indexOf("__museAutoOpenedAt")
        )
    }

    @Test
    fun `hasil scan berupa JSON dengan detail kartu dan penanda buka kartu`() {
        assertTrue(
            script.contains(
                "JSON.stringify({n:clicked,k:lastKind,b:lastLabel,o:opened,h:location.hostname})"
            )
        )
        assertTrue(script.contains("lastKind=k;"))
        assertTrue(script.contains("opened=1;"))
        assertTrue(
            script.contains(
                "[aria-label*=\"pproval\" i][aria-expanded=\"false\"]"
            )
        )
    }

    @Test
    fun `bar review terlipat di atas komposer diklik`() {
        assertTrue(script.contains("needs? (review|approval)"))
        assertTrue(
            script.contains(
                "document.querySelectorAll('a,[class*=\"cursor-pointer\"]')"
            )
        )
        assertTrue(
            script.indexOf("if(clicked===0)sweep('once')") <
                script.indexOf("needs? (review|approval)")
        )
    }

    @Test
    fun `daftar mati per profil diparse dan master wajib nyala`() {
        val off = AutoApprove.parseOffAccounts("a, b;c\nd , ")
        assertEquals(setOf("a", "b", "c", "d"), off)
        assertTrue(AutoApprove.allowedFor(true, off, "x"))
        assertFalse(AutoApprove.allowedFor(true, off, "a"))
        assertFalse(AutoApprove.allowedFor(false, off, "x"))
        assertTrue(AutoApprove.allowedFor(true, emptySet(), "a"))
    }

    @Test
    fun `banner cookie tidak disentuh`() {
        assertTrue(script.contains("if(CONSENT.test(text))return;"))
        assertTrue(script.contains("cookie"))
    }
}
