package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLEncoder

class ExternalLinksTest {
    @Test
    fun externalHttpsLinkIsOpened() {
        assertEquals(
            "https://github.com/moccalatte/muse-deck/releases",
            ExternalLinks.externalTarget(
                "https://github.com/moccalatte/muse-deck/releases"
            )
        )
    }

    @Test
    fun internalAndAuthLinksStayInApp() {
        for (raw in listOf(
            "https://muse.ai/chat/123",
            "https://www.muse.ai/",
            "https://accounts.google.com/signin",
            "https://www.facebook.com/login"
        )) {
            assertNull(raw, ExternalLinks.externalTarget(raw))
        }
    }

    @Test
    fun dangerousSchemesAreRefused() {
        for (raw in listOf(
            "file:///etc/passwd",
            "javascript:alert(1)",
            "intent://scan/#Intent;scheme=zxing;end"
        )) {
            assertNull(raw, ExternalLinks.externalTarget(raw))
        }
    }

    @Test
    fun schemeCaseAndTrailingDotHost() {
        assertEquals(
            "HTTPS://github.com/moccalatte/muse-deck",
            ExternalLinks.externalTarget(
                "HTTPS://github.com/moccalatte/muse-deck"
            )
        )
        // Titik akar FQDN: host internal yang sama, tetap di aplikasi.
        assertNull(ExternalLinks.externalTarget("https://muse.ai./chat"))
        assertTrue(ExternalLinks.isInAppHost("www.muse.ai."))
    }

    @Test
    fun signalRoundTrips() {
        val target =
            "https://github.com/moccalatte/muse-deck/releases/tag/v0.3.3?x=1&y=2"
        val path = ExternalLinks.SIGNAL_PREFIX + "test-nonce/" +
            URLEncoder.encode(target, "UTF-8")
        assertTrue(ExternalLinks.isSignalPath(path))
        assertEquals(
            target, ExternalLinks.parseSignal(path, "test-nonce")
        )
        // Forged signal without the nonce never opens.
        assertNull(ExternalLinks.parseSignal(path, "wrong"))
        assertNull(ExternalLinks.parseSignal(
            ExternalLinks.SIGNAL_PREFIX +
                URLEncoder.encode(target, "UTF-8"), "test-nonce"
        ))
    }

    @Test
    fun signalToInternalIsRefused() {
        val path = ExternalLinks.SIGNAL_PREFIX + "test-nonce/" +
            URLEncoder.encode("https://muse.ai/chat", "UTF-8")
        assertNull(ExternalLinks.parseSignal(path, "test-nonce"))
    }

    @Test
    fun signalNeedsInAppSourceOrGesture() {
        // Dari halaman muse.ai/login: boleh (klik tautan keluar).
        assertTrue(ExternalLinks.shouldOpenSignal("muse.ai", false))
        assertTrue(
            ExternalLinks.shouldOpenSignal("accounts.google.com", false)
        )
        // Halaman luar tanpa ketukan tidak boleh melempar browser.
        assertFalse(ExternalLinks.shouldOpenSignal("evil.example", false))
        assertFalse(ExternalLinks.shouldOpenSignal(null, false))
        // Ketukan sungguhan di halaman luar tetap membuka tautan.
        assertTrue(ExternalLinks.shouldOpenSignal("evil.example", true))
    }

    @Test
    fun spaceBlobDocumentSubframeOnly() {
        // Dokumen Space Muse adalah iframe blob: di dalam
        // muse.ai; membatalkan navigasi subframe-nya membuat
        // Space gagal dimuat. Hanya subframe, hanya origin
        // dalam muse.ai/metaaiusercontent.
        assertTrue(
            ExternalLinks.allowInAppDocument(
                "blob:https://muse.ai/9f2c-space",
                isMainFrame = false, isPopup = false
            )
        )
        assertTrue(
            ExternalLinks.allowInAppDocument(
                "blob:https://www.muse.ai/9f2c",
                isMainFrame = false, isPopup = false
            )
        )
        assertTrue(
            ExternalLinks.allowInAppDocument(
                "blob:https://cf.metaaiusercontent.com/9f2c",
                isMainFrame = false, isPopup = false
            )
        )
        // Frame utama dan popup selalu ditolak.
        assertFalse(
            ExternalLinks.allowInAppDocument(
                "blob:https://muse.ai/9f2c",
                isMainFrame = true, isPopup = false
            )
        )
        assertFalse(
            ExternalLinks.allowInAppDocument(
                "blob:https://muse.ai/9f2c",
                isMainFrame = false, isPopup = true
            )
        )
        // Origin dalam asing / opak / bukan https ditolak.
        for (bad in listOf(
            "blob:https://evil.example/9f2c",
            "blob:https://muse.ai.evil.example/9f2c",
            "blob:null/9f2c",
            "blob:file:///etc/passwd",
            "blob:http://muse.ai/9f2c",
            "blob:",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "intent://scan/#Intent;scheme=zxing;end",
            "https://muse.ai/chat"
        )) {
            assertFalse(
                bad,
                ExternalLinks.allowInAppDocument(
                    bad, isMainFrame = false, isPopup = false
                )
            )
        }
        // about: hanya blank/srcdoc, hanya subframe.
        assertTrue(
            ExternalLinks.allowInAppDocument(
                "about:blank", isMainFrame = false, isPopup = false
            )
        )
        assertTrue(
            ExternalLinks.allowInAppDocument(
                "about:srcdoc", isMainFrame = false, isPopup = false
            )
        )
        assertFalse(
            ExternalLinks.allowInAppDocument(
                "about:blank", isMainFrame = true, isPopup = false
            )
        )
        assertFalse(
            ExternalLinks.allowInAppDocument(
                "about:config", isMainFrame = false, isPopup = false
            )
        )
        // data: hanya subframe.
        assertTrue(
            ExternalLinks.allowInAppDocument(
                "data:text/html,hi",
                isMainFrame = false, isPopup = false
            )
        )
        assertFalse(
            ExternalLinks.allowInAppDocument(
                "data:text/html,hi",
                isMainFrame = true, isPopup = false
            )
        )
        assertFalse(
            ExternalLinks.allowInAppDocument(
                "data:text/html,hi",
                isMainFrame = false, isPopup = true
            )
        )
        // Domain Space terbit tetap di dalam aplikasi.
        assertTrue(
            ExternalLinks.isInAppHost("cf.metaaiusercontent.com")
        )
        assertNull(
            ExternalLinks.externalTarget(
                "https://cf.metaaiusercontent.com/space"
            )
        )
    }

    @Test
    fun oauthAuthorizeStaysInApp() {
        // Issue #5: login connector/MCP dilempar ke browser
        // sistem (Firefox), sesi/IP hilang. Authorize penyedia
        // dengan redirect_uri kembali ke muse.ai tetap di
        // aplikasi: popup, frame utama, dan sinyal pun menolak
        // melemparnya keluar.
        val authorize = "https://provider.example/oauth/authorize" +
            "?client_id=abc&response_type=code" +
            "&redirect_uri=https%3A%2F%2Fmuse.ai%2Fapi%2Fcallback"
        assertTrue(ExternalLinks.isOAuthAuthorizeUrl(authorize))
        assertNull(ExternalLinks.externalTarget(authorize))
        val signal = ExternalLinks.SIGNAL_PREFIX + "test-nonce/" +
            URLEncoder.encode(authorize, "UTF-8")
        assertNull(ExternalLinks.parseSignal(signal, "test-nonce"))
        // Subdomain muse.ai + code_challenge saja cukup.
        assertTrue(
            ExternalLinks.isOAuthAuthorizeUrl(
                "https://auth.provider.example/authorize" +
                    "?code_challenge=xyz&code_challenge_method=S256" +
                    "&redirect_uri=https%3A%2F%2Fwww.muse.ai%2Fcb"
            )
        )
        // Path authorize dikenal + redirect_uri muse.ai, tanpa
        // parameter authorize lain.
        for (raw in listOf(
            "https://provider.example/oauth/authorize" +
                "?redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://provider.example/oauth2/v2/auth" +
                "?redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://provider.example/authorize" +
                "?redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            // Domain berawalan fc bukan alamat privat IPv6.
            "https://fc.provider.example/oauth/authorize" +
                "?client_id=abc" +
                "&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb"
        )) {
            assertTrue(raw, ExternalLinks.isOAuthAuthorizeUrl(raw))
        }
        // Script halaman tidak boleh menyinyalkan authorize, dan
        // tidak mengintersepsi klik di halaman penyedia.
        assertTrue(
            ExternalLinks.initScript("test-nonce").contains("isOAuthAuthorize")
        )
        assertTrue(
            ExternalLinks.initScript("test-nonce").contains(
                "if (isOAuthAuthorize(u)) return null;"
            )
        )
        assertTrue(
            ExternalLinks.initScript("test-nonce").contains(
                "!isInAppHost(location.hostname)"
            )
        )
    }

    @Test
    fun nonOauthExternalStillLeaves() {
        // Bukan authorize connector: tetap browser sistem.
        for (raw in listOf(
            "https://github.com/moccalatte/muse-deck/releases",
            // Login penyedia tanpa redirect_uri ke muse.ai.
            "https://provider.example/login?next=/home",
            // redirect_uri ke host lain / mirip muse.ai.
            "https://provider.example/oauth/authorize" +
                "?client_id=abc&redirect_uri=" +
                "https%3A%2F%2Fevil.example%2Fcb",
            "https://provider.example/oauth/authorize" +
                "?client_id=abc&redirect_uri=" +
                "https%3A%2F%2Fmuse.ai.evil.example%2Fcb",
            // redirect_uri muse.ai tapi http, bukan https.
            "https://provider.example/oauth/authorize" +
                "?client_id=abc&redirect_uri=" +
                "http%3A%2F%2Fmuse.ai%2Fcb",
            // Dua redirect_uri, satu ke host lain: tolak semua.
            "https://provider.example/oauth/authorize" +
                "?client_id=abc" +
                "&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb" +
                "&redirect_uri=https%3A%2F%2Fevil.example%2Fcb",
            // client_id kosong + path bukan authorize.
            "https://provider.example/start?client_id=" +
                "&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            // Authorize http / ber-userinfo / host privat.
            "http://provider.example/oauth/authorize" +
                "?client_id=abc" +
                "&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://user@provider.example/oauth/authorize" +
                "?client_id=abc" +
                "&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://192.168.1.1/oauth/authorize" +
                "?client_id=abc" +
                "&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://localhost/oauth/authorize" +
                "?client_id=abc" +
                "&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb"
        )) {
            assertFalse(raw, ExternalLinks.isOAuthAuthorizeUrl(raw))
        }
        assertEquals(
            "https://github.com/moccalatte/muse-deck/releases",
            ExternalLinks.externalTarget(
                "https://github.com/moccalatte/muse-deck/releases"
            )
        )
        assertFalse(ExternalLinks.isOAuthAuthorizeUrl(null))
        assertFalse(ExternalLinks.isOAuthAuthorizeUrl(""))
        assertFalse(ExternalLinks.isOAuthAuthorizeUrl("bukan url"))
    }
    @Test
    fun privateIpv6FormsNeverLeave() {
        for (raw in listOf(
            "http://[::ffff:192.168.1.1]/",
            "http://[64:ff9b::c0a8:101]/",
            "http://[2001:db8::1]/",
            "http://[ff02::1]/",
            "http://[fe81::1]/",
            "http://[fec0::1]/",
            "http://[feff::1]/",
            "http://[::ffff:8.8.8.8]/",
            "http://[2001:2::1]/",
            "http://[2001:20::1]/",
            "http://[2001:2f::1]/",
            "http://198.18.0.1/",
            "http://[::1]/"
        )) {
            assertNull(raw, ExternalLinks.externalTarget(raw))
        }
        assertEquals(
            "https://[2606:4700:4700::1111]/",
            ExternalLinks.externalTarget(
                "https://[2606:4700:4700::1111]/"
            )
        )
    }
}
