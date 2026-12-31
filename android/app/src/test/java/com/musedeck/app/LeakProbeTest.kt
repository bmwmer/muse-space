package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LeakProbeTest {
    @Test
    fun `halaman probe mengukur ip dua keluarga dan sinyal halaman`() {
        val html = leakProbePageHtml()
        assertTrue(html.contains("https://api.ipify.org"))
        assertTrue(html.contains("https://api6.ipify.org"))
        assertTrue(html.contains("RTCPeerConnection"))
        // Voice probe measures candidate transports, not just
        // whether the constructor exists.
        assertTrue(html.contains("tcp-only"))
        assertTrue(html.contains("transports.udp"))
        // Zero candidates gathered is unmeasured, never tcp-only.
        assertTrue(html.contains("candidateCount > 0"))
        assertTrue(html.contains("transports.tcp"))
        assertTrue(html.contains("resolvedOptions().timeZone"))
        assertTrue(html.contains("MuseDeckLeakProbe.report"))
        // No cookies may ride along to the probe endpoints.
        assertTrue(html.contains("credentials: 'omit'"))
    }

    @Test
    fun `parse laporan probe ketat`() {
        val probe = parseLeakProbeReport(
            "198.51.100.2|2001:db8::2|Asia/Singapore|en-SG|blocked"
        )!!
        assertEquals("198.51.100.2", probe.ipv4)
        assertEquals("2001:db8::2", probe.ipv6)
        assertEquals("Asia/Singapore", probe.timeZone)
        assertEquals("en-SG", probe.language)
        assertEquals(RtcProbeMode.BLOCKED, probe.rtcMode)

        // Missing values stay null, wrong-family IPs are dropped,
        // page-controlled tokens are sanitised.
        val sparse = parseLeakProbeReport(
            "2001:db8::9||<script>|en SG|tcp-only"
        )!!
        assertNull(sparse.ipv4)
        assertNull(sparse.ipv6)
        assertNull(sparse.timeZone)
        assertNull(sparse.language)
        assertEquals(RtcProbeMode.TCP_ONLY, sparse.rtcMode)

        // Empty rtc field (zero candidates) parses as unmeasured.
        assertNull(
            parseLeakProbeReport("198.51.100.2||Asia/Singapore|en-SG|")!!
                .rtcMode
        )
        assertNull(parseLeakProbeReport(null))
        assertNull(parseLeakProbeReport(""))
        assertNull(parseLeakProbeReport("hanya|satu"))
        assertNull(parseLeakProbeReport("x".repeat(600)))
    }

    @Test
    fun `vonis probe webview membedakan bocor tertahan dan belum terbukti`() {
        fun probe(ipv4: String?, ipv6: String?) = WebViewLeakProbe(
            ipv4, ipv6, "Asia/Singapore", "en-SG", rtcMode = RtcProbeMode.TCP_ONLY
        )
        // Real IPv4 still visible while connected: leak.
        assertEquals(
            WebViewProbeVerdict.LEAK,
            webViewProbeVerdict(
                VpnStatus.CONNECTED, probe("203.0.113.1", null),
                "203.0.113.1", null, directBaselineKnown = true
            )
        )
        // Real IPv6 still visible while connected: leak, even
        // though IPv4 changed.
        assertEquals(
            WebViewProbeVerdict.LEAK,
            webViewProbeVerdict(
                VpnStatus.CONNECTED,
                probe("198.51.100.2", "2001:db8::1"),
                "203.0.113.1", "2001:db8::1",
                directBaselineKnown = true
            )
        )
        // IPv4 changed, IPv6 blackholed: contained.
        assertEquals(
            WebViewProbeVerdict.CONTAINED,
            webViewProbeVerdict(
                VpnStatus.CONNECTED, probe("198.51.100.2", null),
                "203.0.113.1", "2001:db8::1",
                directBaselineKnown = true
            )
        )
        // IPv4 changed, tunnel IPv6 different from direct: contained.
        assertEquals(
            WebViewProbeVerdict.CONTAINED,
            webViewProbeVerdict(
                VpnStatus.CONNECTED,
                probe("198.51.100.2", "2001:db8::2"),
                "203.0.113.1", "2001:db8::1",
                directBaselineKnown = true
            )
        )
        // Visible IPv6 without a direct baseline: unproven,
        // never silently OK.
        assertEquals(
            WebViewProbeVerdict.UNPROVEN,
            webViewProbeVerdict(
                VpnStatus.CONNECTED,
                probe("198.51.100.2", "2001:db8::2"),
                "203.0.113.1", null, directBaselineKnown = false
            )
        )
        // No probe data / blocked states prove nothing.
        assertEquals(
            WebViewProbeVerdict.NO_PROBE,
            webViewProbeVerdict(
                VpnStatus.CONNECTED, null,
                "203.0.113.1", null, directBaselineKnown = true
            )
        )
        assertEquals(
            WebViewProbeVerdict.NO_PROBE,
            webViewProbeVerdict(
                VpnStatus.FAILED, probe("203.0.113.1", null),
                "203.0.113.1", null, directBaselineKnown = true
            )
        )
        // Explicit direct: real IPs are expected, not a leak.
        assertEquals(
            WebViewProbeVerdict.DIRECT,
            webViewProbeVerdict(
                VpnStatus.DIRECT, probe("203.0.113.1", "2001:db8::1"),
                "203.0.113.1", "2001:db8::1",
                directBaselineKnown = true
            )
        )
    }
    @Test
    fun `ipv6 ejaan beda alamat sama adalah leak dan udp leak`() {
        assertEquals(
            WebViewProbeVerdict.LEAK,
            webViewProbeVerdict(
                VpnStatus.CONNECTED,
                WebViewLeakProbe(
                    "198.51.100.2",
                    "2001:0db8:0000:0000:0000:0000:0000:0001",
                    "Asia/Singapore", "en-SG", RtcProbeMode.TCP_ONLY
                ),
                "203.0.113.1", "2001:db8::1",
                directBaselineKnown = true
            )
        )
        assertEquals(
            WebViewProbeVerdict.LEAK,
            webViewProbeVerdict(
                VpnStatus.CONNECTED,
                WebViewLeakProbe(
                    "198.51.100.2", null, "Asia/Singapore", "en-SG",
                    RtcProbeMode.UDP_LEAK
                ),
                "203.0.113.1", null, directBaselineKnown = true
            )
        )
    }

    @Test
    fun `signal verdict membandingkan tz bahasa terukur`() {
        val ok = WebViewLeakProbe(
            "198.51.100.2", null, "Asia/Singapore", "en-SG", null
        )
        assertEquals(SignalVerdict.MATCH,
            signalVerdict(ok, "Asia/Singapore", "en-SG"))
        assertEquals(SignalVerdict.MISMATCH,
            signalVerdict(ok, "Asia/Jakarta", "en-SG"))
        assertEquals(SignalVerdict.MISMATCH,
            signalVerdict(ok, "Asia/Singapore", "id-ID"))
        assertEquals(SignalVerdict.UNMEASURED,
            signalVerdict(null, "Asia/Singapore", "en-SG"))
        assertEquals(SignalVerdict.UNMEASURED,
            signalVerdict(ok, null, null))
    }
}
