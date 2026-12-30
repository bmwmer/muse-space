package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UiLanguageTest {

    @Test
    fun `default ikut sistem - Indonesia hanya untuk id dan in`() {
        assertEquals(UiLanguage.INDONESIAN, defaultUiLanguage("id"))
        assertEquals(UiLanguage.INDONESIAN, defaultUiLanguage("id-ID"))
        assertEquals(UiLanguage.INDONESIAN, defaultUiLanguage("in"))
        assertEquals(UiLanguage.INDONESIAN, defaultUiLanguage("in_ID"))
        assertEquals(UiLanguage.ENGLISH, defaultUiLanguage("en"))
        assertEquals(UiLanguage.ENGLISH, defaultUiLanguage("en-US"))
        assertEquals(UiLanguage.ENGLISH, defaultUiLanguage("ja"))
        assertEquals(UiLanguage.ENGLISH, defaultUiLanguage(null))
        assertEquals(UiLanguage.ENGLISH, defaultUiLanguage(""))
    }

    @Test
    fun `pilihan tersimpan menang atas sistem`() {
        assertEquals(
            UiLanguage.ENGLISH,
            resolveUiLanguage("ENGLISH", "id-ID")
        )
        assertEquals(
            UiLanguage.INDONESIAN,
            resolveUiLanguage("INDONESIAN", "en-US")
        )
        // Nilai rusak dianggap belum memilih: kembali ke default sistem.
        assertEquals(
            UiLanguage.INDONESIAN,
            resolveUiLanguage("RUSAK", "id")
        )
        assertEquals(UiLanguage.ENGLISH, resolveUiLanguage(null, "fr"))
    }

    @Test
    fun `onboarding - pengguna baru picker lalu tour`() {
        assertEquals(
            OnboardingStage.LANGUAGE_PICKER,
            onboardingStage(
                hasExistingData = false,
                languageChosen = false,
                tourDone = false
            )
        )
        assertEquals(
            OnboardingStage.TOUR,
            onboardingStage(
                hasExistingData = true,
                languageChosen = true,
                tourDone = false
            )
        )
    }

    @Test
    fun `onboarding - pengguna lama update tidak dipaksa`() {
        assertEquals(
            OnboardingStage.NONE,
            onboardingStage(
                hasExistingData = true,
                languageChosen = false,
                tourDone = false
            )
        )
    }

    @Test
    fun `onboarding - selesai atau dilewati tidak tampil lagi`() {
        assertEquals(
            OnboardingStage.NONE,
            onboardingStage(
                hasExistingData = false,
                languageChosen = true,
                tourDone = true
            )
        )
        assertEquals(
            OnboardingStage.NONE,
            onboardingStage(
                hasExistingData = true,
                languageChosen = false,
                tourDone = true
            )
        )
    }

    @Test
    fun `langkah tour dijepit di ujung`() {
        assertEquals(0, tourStepAfter(0, -1))
        assertEquals(1, tourStepAfter(0, 1))
        assertEquals(TOUR_STEP_COUNT - 1, tourStepAfter(TOUR_STEP_COUNT - 1, 1))
        assertEquals(TOUR_STEP_COUNT - 1, tourStepAfter(0, 99))
    }

    @Test
    fun `error parser diterjemahkan untuk English, utuh untuk Indonesia`() {
        val id = "Baris \"PreUp\" ditolak demi keamanan " +
            "(perintah script/routing tidak boleh ditanam dari file)."
        assertEquals(id, localizeErrorMessage(id, UiLanguage.INDONESIAN))
        assertEquals(
            "Line \"PreUp\" was rejected for safety " +
                "(script/routing commands must not be planted from a file).",
            localizeErrorMessage(id, UiLanguage.ENGLISH)
        )
        assertEquals(
            "The config file is empty.",
            localizeErrorMessage("File config kosong.", UiLanguage.ENGLISH)
        )
        assertEquals(
            "Address \"10.0.0.2\" has no /prefix (example: 10.0.0.2/32).",
            localizeErrorMessage(
                "Address \"10.0.0.2\" tidak punya /prefix (contoh: 10.0.0.2/32).",
                UiLanguage.ENGLISH
            )
        )
        // Pola tidak dikenal: TIDAK mentah — plain generik
        // bahasa UI (detail teknis milik log, bukan dialog).
        assertEquals(
            "Something went wrong. Try again; if it keeps " +
                "happening, close and reopen the app.",
            localizeErrorMessage("sesuatu yang baru", UiLanguage.ENGLISH)
        )
        assertEquals(
            "Unknown reason.",
            localizeErrorMessage(null, UiLanguage.ENGLISH)
        )
        assertEquals(
            "Alasan tidak dikenal.",
            localizeErrorMessage("", UiLanguage.INDONESIAN)
        )
    }

    @Test
    fun `error tak dikenal jadi plain generik, tak pernah mentah`() {
        val raw = "java.io.IOException: Unable to resolve host " +
            "\"example.invalid\": No address associated with hostname"
        val idGeneric = "Ada yang gagal. Coba lagi; kalau terus " +
            "berulang, tutup lalu buka lagi aplikasinya."
        val enGeneric = "Something went wrong. Try again; if it " +
            "keeps happening, close and reopen the app."
        assertEquals(
            idGeneric,
            localizeErrorMessage(raw, UiLanguage.INDONESIAN)
        )
        assertEquals(
            enGeneric,
            localizeErrorMessage(raw, UiLanguage.ENGLISH)
        )
        assertEquals(
            enGeneric,
            localizeErrorMessage("HTTP 500", UiLanguage.ENGLISH)
        )
        // Pesan plain VPN yang sudah dalam bahasa UI utuh saat
        // render ulang, dan diterjemahkan bila bahasa berganti.
        val droppedId = "Tunnel VPN putus. Trafik diblokir " +
            "supaya IP asli tidak bocor. Klik Coba lagi, atau " +
            "matikan VPN."
        val droppedEn = "The VPN tunnel dropped. Traffic is " +
            "blocked so your real IP does not leak. Tap Try " +
            "again, or turn the VPN off."
        assertEquals(
            droppedId,
            localizeErrorMessage(droppedId, UiLanguage.INDONESIAN)
        )
        assertEquals(
            droppedEn,
            localizeErrorMessage(droppedId, UiLanguage.ENGLISH)
        )
        assertEquals(
            droppedId,
            localizeErrorMessage(droppedEn, UiLanguage.INDONESIAN)
        )
        // Sisipan IP dipertahankan persis di kedua arah.
        val ipId = "IP tidak berubah setelah tunnel naik " +
            "(203.0.113.7). Trafik tetap diblokir. Periksa " +
            "lokasi/port .conf, lalu Coba lagi atau matikan VPN."
        assertEquals(
            "The IP did not change after the tunnel came up " +
                "(203.0.113.7). Traffic stays blocked. Check " +
                "the .conf location/port, then Try again or " +
                "turn the VPN off.",
            localizeErrorMessage(ipId, UiLanguage.ENGLISH)
        )
        // Frame gagal-sambung + sebab generik: utuh se-bahasa,
        // sebab ikut diterjemahkan saat bahasa berganti.
        val failId = "Gagal menyambung. $idGeneric " +
            "Trafik tetap diblokir."
        assertEquals(
            failId,
            localizeErrorMessage(failId, UiLanguage.INDONESIAN)
        )
        assertEquals(
            "Failed to connect. $enGeneric Traffic stays blocked.",
            localizeErrorMessage(failId, UiLanguage.ENGLISH)
        )
        // Detail mentah di tengah pesan tunnel dibuang.
        val tunnelRaw = "Tunnel gagal dinyalakan: " +
            "java.lang.IllegalStateException: backend busy. " +
            "Coba lagi, atau periksa apakah VPN aplikasi " +
            "lain sedang aktif."
        assertEquals(
            "Tunnel gagal dinyalakan. Coba lagi, atau periksa " +
                "apakah VPN aplikasi lain sedang aktif.",
            localizeErrorMessage(tunnelRaw, UiLanguage.INDONESIAN)
        )
        assertEquals(
            "The tunnel failed to start. Try again, or check " +
                "whether another VPN app is currently active.",
            localizeErrorMessage(tunnelRaw, UiLanguage.ENGLISH)
        )
    }

    @Test
    fun `tour memuat project room-supabase dan sisa token`() {
        // 12 langkah first-run, 12 langkah yang-baru; sorotan
        // tiap langkah menunjuk layar yang disebut teksnya.
        assertEquals(12, TOUR_STEP_COUNT)
        assertEquals(12, WHATS_NEW_STEP_COUNT)
        assertEquals(
            listOf(
                TourTarget.CHAT_ROUTE,
                TourTarget.ACCOUNTS_LIST,
                TourTarget.ADD_ACCOUNT,
                TourTarget.DECISION_CHIPS,
                TourTarget.PROJECTS,
                TourTarget.ROOM,
                TourTarget.ACCOUNTS_LIST,
                TourTarget.PRIVACY_VPN,
                TourTarget.PRIVACY_ROUTE,
                // Keep-alive: switch-nya sendiri di Setelan.
                TourTarget.SETTINGS_KEEPALIVE,
                // Ekspor/impor file sesi: menu akun di daftar Akun.
                TourTarget.ACCOUNTS_LIST,
                TourTarget.SETTINGS
            ),
            (0 until TOUR_STEP_COUNT).map { firstRunTourTarget(it) }
        )
        assertEquals(
            listOf(
                TourTarget.CHAT_ROUTE,
                // Mode tanpa VPN/proxy: tombol menu ⋮ di header Chat.
                TourTarget.CHAT_NO_VPN,
                TourTarget.PROJECTS,
                TourTarget.DECISION_CHIPS,
                TourTarget.ACCOUNTS_LIST,
                TourTarget.ROOM,
                TourTarget.ACCOUNTS_LIST,
                TourTarget.PRIVACY_ROUTE,
                TourTarget.PRIVACY_ROUTE,
                TourTarget.ACCOUNTS_LIST,
                // Keep-alive: switch-nya sendiri di Setelan.
                TourTarget.SETTINGS_KEEPALIVE,
                // Ekspor/impor file sesi: menu akun di daftar Akun.
                TourTarget.ACCOUNTS_LIST
            ),
            (0 until WHATS_NEW_STEP_COUNT).map {
                whatsNewTourTarget(it)
            }
        )
        // Di luar rentang dijepit, tidak pernah crash.
        assertEquals(TourTarget.CHAT_ROUTE, firstRunTourTarget(-3))
        assertEquals(TourTarget.SETTINGS, firstRunTourTarget(99))
        assertEquals(TourTarget.CHAT_ROUTE, whatsNewTourTarget(-1))
        assertEquals(
            TourTarget.ACCOUNTS_LIST, whatsNewTourTarget(99)
        )
        // Pengguna yang sudah melihat tour 0.5.3 melihat langkah
        // ekspor/impor file sesi sekali lagi.
        assertTrue(shouldShowWhatsNew(true, false, "0.5.3"))
        // Pengguna yang sudah melihat tour 0.4.0/0.4.1
        // melihat langkah baru (mode tanpa VPN/proxy)
        // sekali lagi.
        assertTrue(shouldShowWhatsNew(true, false, "0.4.0"))
        assertTrue(shouldShowWhatsNew(true, false, "0.4.1"))
    }

    @Test
    fun `replay per topik mengiris langkah existing`() {
        // Setelan -> Ulangi tour per topik: irisan langkah
        // tour pertama yang sama, indeks asli dipertahankan
        // supaya sorotan menunjuk layar yang benar.
        assertEquals(
            listOf(5), tourTopicStepIndices(TourTopic.ROOM)
        )
        assertEquals(
            listOf(4), tourTopicStepIndices(TourTopic.PROJECT)
        )
        assertEquals(
            listOf(6), tourTopicStepIndices(TourTopic.TOKEN)
        )
        // Sorotan tiap irisan = layar yang disebut teksnya:
        // Room tab Room, Project tab Project,
        // sisa token di daftar Akun.
        assertEquals(
            TourTarget.ROOM,
            firstRunTourTarget(
                tourTopicStepIndices(TourTopic.ROOM).single()
            )
        )
        assertEquals(
            TourTarget.PROJECTS,
            firstRunTourTarget(
                tourTopicStepIndices(TourTopic.PROJECT).single()
            )
        )
        assertEquals(
            TourTarget.ACCOUNTS_LIST,
            firstRunTourTarget(
                tourTopicStepIndices(TourTopic.TOKEN).single()
            )
        )
        // Semua indeks irisan valid di tour utuh, tanpa duplikat.
        val all = TourTopic.entries.flatMap {
            tourTopicStepIndices(it)
        }
        assertEquals(all.size, all.toSet().size)
        assertTrue(all.all { it in 0 until TOUR_STEP_COUNT })
    }

    @Test
    fun `yang baru sekali untuk pengguna lama saja`() {
        // Pengguna lama hasil update, belum pernah melihat.
        assertTrue(
            shouldShowWhatsNew(
                hasExistingData = true,
                onboardingPending = false,
                seenVersion = null
            )
        )
        // Sudah dilihat versi ini / lebih baru: tidak lagi.
        assertFalse(
            shouldShowWhatsNew(true, false, WHATS_NEW_VERSION)
        )
        assertFalse(shouldShowWhatsNew(true, false, "9.9.9"))
        // Versi lama tersimpan: tampil versi baru.
        assertTrue(shouldShowWhatsNew(true, false, "0.3.7"))
        // Pengguna baru: tour pertama saja, bukan yang baru.
        assertFalse(shouldShowWhatsNew(false, false, null))
        // Onboarding belum beres: jangan tumpuk tour.
        assertFalse(shouldShowWhatsNew(true, true, null))
    }

    @Test
    fun `kartu tour tidak menutupi targetnya`() {
        // Layar 1000px, kartu+margin 420px.
        // Target di atas (chip rute): kartu di bawah.
        assertEquals(
            TourCardPlacement.BOTTOM,
            tourCardPlacement(60, 120, 1000, 420)
        )
        // Target di bawah (tombol Tambah akun di footer):
        // kartu pindah ke atas, target terlihat.
        assertEquals(
            TourCardPlacement.TOP,
            tourCardPlacement(880, 940, 1000, 420)
        )
        // Target tengah: sisi lebih lapang yang dipilih.
        assertEquals(
            TourCardPlacement.BOTTOM,
            tourCardPlacement(300, 360, 1000, 420)
        )
        assertEquals(
            TourCardPlacement.TOP,
            tourCardPlacement(640, 700, 1000, 420)
        )
        // Target setinggi halaman: kartu di bawah, isi atas
        // halaman terlihat.
        assertEquals(
            TourCardPlacement.BOTTOM,
            tourCardPlacement(0, 1000, 1000, 420)
        )
        // Ukuran belum terukur: bawaan bawah, tidak crash.
        assertEquals(
            TourCardPlacement.BOTTOM,
            tourCardPlacement(0, 0, 0, 0)
        )
    }

    @Test
    fun `target tour digulir masuk pita bebas kartu`() {
        // Kartu di bawah menempati 580..1000: target 700..760
        // harus naik 180px supaya utuh di atas kartu.
        assertEquals(180, tourScrollDelta(700, 760, 0, 580))
        // Sudah di dalam pita: tidak digeser.
        assertEquals(0, tourScrollDelta(100, 160, 0, 580))
        // Kartu di atas menempati 0..420: target 300..360
        // harus turun (delta negatif) ke bawah kartu.
        assertEquals(-120, tourScrollDelta(300, 360, 420, 1000))
        // Target lebih tinggi dari pita: ratakan tepi atasnya.
        assertEquals(200, tourScrollDelta(200, 900, 0, 580))
        assertEquals(0, tourScrollDelta(0, 100, 500, 500))
    }

    @Test
    fun `tata letak kartu tour landscape dan sempit`() {
        // Landscape 1600x800: panel samping, lebar maks 45%
        // overlay (bukan selebar penuh), tinggi hampir penuh.
        val landscape = tourCardLayout(
            overlayWidth = 1600, overlayHeight = 800,
            targetLeft = 100, targetTop = 100,
            targetRight = 500, targetBottom = 300,
            cardHeight = 500,
            marginPx = 24, minCardWidthPx = 560,
            maxCardWidthPx = 840
        )
        assertEquals(TourCardPlacement.RIGHT, landscape.placement)
        assertEquals(720, landscape.cardWidth)
        assertTrue(landscape.cardWidth < 1600 - 48)
        assertEquals(800 - 48, landscape.maxCardHeight)
        // Target di kanan: kartu di kiri.
        assertEquals(
            TourCardPlacement.LEFT,
            tourCardLayout(
                1600, 800, 1100, 100, 1500, 300, 500,
                24, 560, 840
            ).placement
        )
        // Target selebar halaman: kartu di kanan, awal bacaan
        // di kiri yang terlihat tidak tertutup.
        assertEquals(
            TourCardPlacement.RIGHT,
            tourCardLayout(
                1600, 800, 0, 0, 1600, 800, 500,
                24, 560, 840
            ).placement
        )
        // Portrait sempit 800x1600: atas/bawah, lebar overlay
        // minus margin dijepit maks, tinggi maks 45% overlay.
        val portrait = tourCardLayout(
            overlayWidth = 800, overlayHeight = 1600,
            targetLeft = 40, targetTop = 80,
            targetRight = 760, targetBottom = 200,
            cardHeight = 900,
            marginPx = 24, minCardWidthPx = 560,
            maxCardWidthPx = 1120
        )
        assertEquals(TourCardPlacement.BOTTOM, portrait.placement)
        assertEquals(800 - 48, portrait.cardWidth)
        assertEquals(1600 * 45 / 100, portrait.maxCardHeight)
        // Target setinggi halaman di portrait: kartu di bawah,
        // bagian atas halaman yang terlihat bebas.
        assertEquals(
            TourCardPlacement.BOTTOM,
            tourCardLayout(
                800, 1600, 0, 0, 800, 1600, 900,
                24, 560, 1120
            ).placement
        )
        // Target di bawah di portrait: kartu di atas.
        assertEquals(
            TourCardPlacement.TOP,
            tourCardLayout(
                800, 1600, 40, 1400, 760, 1520, 600,
                24, 560, 1120
            ).placement
        )
    }
}
