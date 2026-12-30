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
    fun `onboarding - pengguna baru hanya memilih bahasa sekali`() {
        // Fork membuang tour: setelah bahasa dipilih langsung UI utama.
        assertEquals(
            OnboardingStage.LANGUAGE_PICKER,
            onboardingStage(hasExistingData = false, languageChosen = false)
        )
        assertEquals(
            OnboardingStage.NONE,
            onboardingStage(hasExistingData = false, languageChosen = true)
        )
    }

    @Test
    fun `onboarding - pengguna lama update tidak dipaksa`() {
        assertEquals(
            OnboardingStage.NONE,
            onboardingStage(hasExistingData = true, languageChosen = false)
        )
        assertEquals(
            OnboardingStage.NONE,
            onboardingStage(hasExistingData = true, languageChosen = true)
        )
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
}
