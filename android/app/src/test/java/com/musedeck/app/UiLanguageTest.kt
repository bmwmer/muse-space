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
        // 11 langkah first-run, 11 langkah yang-baru; sorotan
        // tiap langkah menunjuk layar yang disebut teksnya.
        assertEquals(11, TOUR_STEP_COUNT)
        assertEquals(11, WHATS_NEW_STEP_COUNT)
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
                TourTarget.SETTINGS
            ),
            (0 until TOUR_STEP_COUNT).map { firstRunTourTarget(it) }
        )
        assertEquals(
            listOf(
                TourTarget.CHAT_ROUTE,
                // Mode tanpa VPN/proxy: baris ringkas di Chat.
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
                TourTarget.SETTINGS_KEEPALIVE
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
            TourTarget.SETTINGS_KEEPALIVE, whatsNewTourTarget(99)
        )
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
}
