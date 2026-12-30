package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class IsolationTest {

    @Test
    fun `deteksi SG dari nama dan endpoint`() {
        assertEquals(
            "Asia/Singapore" to "en-SG",
            detectLocation("SG - Laksa", "sin-170.example.com:443")
        )
        assertEquals(
            "Asia/Singapore" to "en-SG",
            detectLocation(null, "node-sg.example.com:443")
        )
        assertEquals(
            "Asia/Singapore" to "en-SG",
            detectLocation("Singapore", null)
        )
    }

    @Test
    fun `auto selalu ikut profil terpilih termasuk direct`() {
        val s = IsolationSettings()
        val vpn = effectiveIsolation(s, true, "SG - Laksa", "sin-1.example.com:443")
        assertEquals("Asia/Singapore", vpn.timeZone)
        assertEquals("en-SG", vpn.language)
        // VPN mati/Direct: pasangan timezone+bahasa tetap dari profil,
        // timezone sistem tidak bocor (bug v0.3.0).
        val direct = effectiveIsolation(s, false, "SG - Laksa", null)
        assertEquals("Asia/Singapore", direct.timeZone)
        assertEquals("en-SG", direct.language)
        // Ganti profil negara lain ikut berubah walau VPN mati.
        val tokyo = effectiveIsolation(s, false, "JP - Tokyo", null)
        assertEquals("Asia/Tokyo", tokyo.timeZone)
        assertEquals("ja-JP", tokyo.language)
        // Belum ada profil sama sekali: Auto tetap tidak pernah
        // menampilkan nilai sistem asli — netral UTC/en-US.
        val noProfile = effectiveIsolation(s, false, null, null)
        assertEquals("UTC", noProfile.timeZone)
        assertEquals("en-US", noProfile.language)
        // Profil ada tapi lokasi tak terdeteksi + Direct: UTC, bukan sistem.
        val unknown = effectiveIsolation(s, false, "Profil saya", "vpn.example.org:51820")
        assertEquals("UTC", unknown.timeZone)
        assertEquals("en-US", unknown.language)
    }

    @Test
    fun `auto vpn tak terdeteksi jatuh ke UTC bukan zona asli`() {
        val eff = effectiveIsolation(IsolationSettings(), true, "Profil saya", "vpn.example.org:51820")
        assertEquals("UTC", eff.timeZone)
        assertEquals("en-US", eff.language)
    }

    @Test
    fun `custom dan system dihormati, nilai rusak disanitasi`() {
        val custom = IsolationSettings(
            tzMode = IsolationMode.CUSTOM, tzCustom = "America/New_York",
            langMode = IsolationMode.CUSTOM, langCustom = "en-US"
        )
        assertEquals("America/New_York", effectiveIsolation(custom, false, null, null).timeZone)
        val system = IsolationSettings(
            tzMode = IsolationMode.SYSTEM, langMode = IsolationMode.SYSTEM
        )
        assertNull(effectiveIsolation(system, true, "SG", null).timeZone)
        assertEquals("UTC", sanitizeZone("'; alert(1); //"))
        assertEquals("en-US", sanitizeLanguage("x';evil"))
    }

    @Test
    fun `token pendek di dalam kata lain bukan lokasi`() {
        // "per" di Super/Personal, "sea" di Ocean, "den" di garden:
        // bukan Perth/Los Angeles/Denver.
        assertNull(detectLocation("Super VPN", null))
        assertNull(detectLocation("Personal", null))
        assertNull(detectLocation("Ocean", null))
        assertNull(detectLocation("garden", null))
        // Kode yang berdiri sendiri tetap terbaca.
        assertEquals(
            "Australia/Perth" to "en-AU",
            detectLocation("PER - Perth node", null)
        )
        assertEquals(
            "Australia/Sydney" to "en-AU",
            detectLocation(null, "au-syd.example.com:443")
        )
        assertEquals(
            "Asia/Singapore" to "en-SG",
            detectLocation("SG - Laksa", "sin-170.example.com:443")
        )
    }

    @Test
    fun `deteksi twin desktop endpoint dulu sebutan pertama menang`() {
        // Endpoint terstruktur menang atas nama.
        assertEquals(
            "Asia/Singapore" to "en-SG",
            detectLocation("Amsterdam", "sin-17.example.com")
        )
        // Sebutan pertama di nama = exit ("via" bukan exit).
        assertEquals(
            "Europe/Amsterdam" to "nl-NL",
            detectLocation("Amsterdam via Singapore", null)
        )
        // Kata ambigu huruf kecil adalah prosa, bukan kode.
        assertEquals(
            "Europe/Amsterdam" to "nl-NL",
            detectLocation("My VPN - Amsterdam", null)
        )
        assertEquals(
            "Europe/Oslo" to "nb-NO",
            detectLocation("NO-FREE#3", null)
        )
        assertEquals(
            "America/Mexico_City" to "es-MX",
            detectLocation("MX-FREE#2", null)
        )
        assertEquals(
            "Asia/Bangkok" to "th-TH",
            detectLocation("Bangkok node", null)
        )
        // "single" bukan Singapore.
        assertNull(detectLocation("Single malt", null))
    }

    @Test
    fun `script memuat zona bahasa dan blokir geo webrtc`() {
        val script = isolationScript(
            EffectiveIsolation("Asia/Singapore", "en-SG"),
            voiceAllowed = true
        )
        assertTrue(script.contains("'Asia/Singapore'"))
        assertTrue(script.contains("'en-SG'"))
        assertTrue(script.contains("getCurrentPosition"))
        assertTrue(script.contains("RTCPeerConnection"))
        assertTrue(script.contains("getTimezoneOffset"))
        // Mic/kamera: prompt (dialog native memutuskan), bukan denied
        // palsu; geolocation tetap denied.
        assertTrue(script.contains("'camera', 'microphone'"))
        assertTrue(script.contains("permissionStatus('prompt')"))
        assertTrue(script.contains("'geolocation', 'notifications'"))
        // Voice lane: TCP-only wrapper + AEC, konstruktor terkunci
        // defineProperty (non-writable, non-configurable) supaya
        // halaman tidak bisa mengembalikan konstruktor asli.
        assertTrue(script.contains("installVoiceTcp"))
        assertTrue(script.contains("var VOICE_ALLOWED = true"))
        assertTrue(script.contains("echoCancellation"))
        assertTrue(script.contains("writable: false, configurable: false"))
        assertTrue(script.contains("'webkitRTCPeerConnection'"))
        // Default tanpa izin rute = fail-closed.
        val blocked = isolationScript(
            EffectiveIsolation("Asia/Singapore", "en-SG")
        )
        assertTrue(blocked.contains("var VOICE_ALLOWED = false"))
    }

    @Test
    fun `panggilan hanya saat rute terbukti atau direct eksplisit`() {
        // Tunnel terbukti: boleh. Belum terbukti: blokir.
        assertTrue(
            voiceCallAllowed(VpnStatus.CONNECTED, true, true, false)
        )
        assertEquals(
            false,
            voiceCallAllowed(VpnStatus.CONNECTED, true, false, false)
        )
        // Direct eksplisit (VPN tidak diinginkan): boleh.
        assertTrue(
            voiceCallAllowed(VpnStatus.DIRECT, false, false, false)
        )
        // Direct semu saat VPN diinginkan (startup): blokir.
        assertEquals(
            false,
            voiceCallAllowed(VpnStatus.DIRECT, true, false, false)
        )
        // Connecting/failed selalu blokir.
        assertEquals(
            false,
            voiceCallAllowed(VpnStatus.CONNECTING, true, true, false)
        )
        assertEquals(
            false,
            voiceCallAllowed(VpnStatus.FAILED, true, true, false)
        )
        // Blokir penuh user menang di semua keadaan.
        assertEquals(
            false,
            voiceCallAllowed(VpnStatus.CONNECTED, true, true, true)
        )
        assertEquals(
            false,
            voiceCallAllowed(VpnStatus.DIRECT, false, false, true)
        )
        // Default setting: panggilan nyala (TCP-only).
        assertEquals(false, IsolationSettings().blockVoiceCall)
    }

    @Test
    fun `script offset per tanggal dan toString tidak bocor zona sistem`() {
        val script = isolationScript(
            EffectiveIsolation("America/New_York", "en-US")
        )
        // Offset dihitung dari tanggal yang ditanya (DST), bukan
        // dibekukan saat halaman dimuat.
        assertTrue(script.contains("offsetFor(this)"))
        assertTrue(script.contains("formatToParts(date)"))
        // Date.toString/toTimeString/toDateString bawaan memuat
        // zona sistem; ketiganya harus diganti versi zona target.
        assertTrue(script.contains("Date.prototype.toString"))
        assertTrue(script.contains("Date.prototype.toTimeString"))
        assertTrue(script.contains("Date.prototype.toDateString"))
        assertTrue(script.contains("Date.prototype.toLocaleString"))
    }

    @Test
    fun `script getter lokal Date ikut zona target bukan sistem`() {
        val script = isolationScript(
            EffectiveIsolation("America/New_York", "en-US")
        )
        // getHours dkk bawaan membaca zona sistem: halaman bisa
        // membandingkannya dengan getUTCHours dan zona asli bocor.
        for (name in listOf(
            "getFullYear", "getMonth", "getDate", "getDay",
            "getHours", "getMinutes", "getSeconds", "getYear"
        )) {
            assertTrue(name, script.contains(name))
        }
        assertTrue(script.contains("numericParts(this)"))
    }

    @Test
    fun `kode negara rute dari zona lalu bahasa`() {
        assertEquals(
            "SG", countryCodeForRoute("Asia/Singapore", "en-SG")
        )
        assertEquals(
            "ID", countryCodeForRoute("Asia/Jakarta", "id-ID")
        )
        // Zona tak dikenal: region bahasa yang dipakai.
        assertEquals(
            "SG", countryCodeForRoute("Custom/Zone", "en-SG")
        )
        assertEquals("US", countryCodeForRoute("UTC", "en-US"))
        // Mode System: tidak mengarang negara dari nilai HP.
        assertEquals(null, countryCodeForRoute(null, null))
        assertEquals(null, countryCodeForRoute(null, "en"))
    }
}
