package com.musedeck.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Regression guards for the 2026-12-31 Android sweep:
 * H2 update route recheck, H3 in-app download private-host
 * refusal, M-C monitor-suspect freeze, M11 account row at
 * 320dp / font 2.0. Pure decisions live at top level in
 * MainActivity.kt so they are unit-testable without a device.
 */
class MainActivityGuardsTest {

    // ---- H3: private / LAN / loopback download hosts ----

    @Test
    fun `download host private lan loopback ditolak`() {
        for (host in listOf(
            "localhost", "foo.localhost", "printer.local",
            "nas.internal", "router.home.arpa", "nas",
            "127.0.0.1", "127.1.2.3", "10.0.0.5",
            "172.16.0.1", "172.31.255.1", "192.168.1.1",
            "169.254.1.1", "100.64.0.1", "0.0.0.0",
            "198.18.0.1", "192.0.2.1", "198.51.100.1",
            "203.0.113.1", "224.0.0.1", "255.255.255.255",
            "::1", "::", "fe80::1", "febf::1", "fc00::1",
            "fd12::1", "ff02::1", "2001:db8::1",
            // Site-local fec0::/10 (deprecated), benchmarking
            // 2001:2::/48, ORCHIDv2 2001:20::/28: never global.
            "fec0::1", "feff::1", "2001:2::1", "2001:2:ffff::1",
            "2001:20::1", "2001:2f:ffff::1",
            "::ffff:127.0.0.1", "::ffff:192.168.0.1",
            // The whole IPv4-mapped ::ffff:0:0/96 form is
            // refused, even embedding a public IPv4: no public
            // download host legitimately arrives in mapped form,
            // and stacks disagree on how to connect to it.
            "::ffff:8.8.8.8",
            "64:ff9b::a9fe:101", // NAT64-embedded 169.254.1.1
            "2002:7f00:1::1", // 6to4-embedded 127.0.0.1
            // Numeric spellings resolvers may still interpret
            // as loopback even though they are not canonical
            // dotted quads: never let them reach a connection.
            "2130706433", "0x7f000001", "0177.0.0.1", "127.1"
        )) {
            assertTrue("host harus ditolak: $host",
                isBlockedDownloadHost(host))
        }
        assertTrue(isBlockedDownloadHost(null))
        assertTrue(isBlockedDownloadHost(""))
    }

    @Test
    fun `download host publik lolos`() {
        for (host in listOf(
            "muse.ai", "files.example.com", "abc123.de", "8.8.8.8",
            "172.32.0.1", "192.169.0.1", "100.128.0.1",
            "2606:4700:4700::1111", "2001:4860:4860::8888",
            // Just outside ORCHIDv2 2001:20::/28.
            "2001:30::1"
        )) {
            assertFalse("host publik harus lolos: $host",
                isBlockedDownloadHost(host))
        }
    }

    @Test
    fun `download url skema dan userinfo ditolak`() {
        assertTrue(isBlockedDownloadUrl("http://127.0.0.1:8080/a.zip"))
        assertTrue(isBlockedDownloadUrl("https://192.168.1.1/a.zip"))
        assertTrue(isBlockedDownloadUrl(
            "https://muse.ai@127.0.0.1/a.zip"))
        assertTrue(isBlockedDownloadUrl("file:///etc/passwd"))
        assertTrue(isBlockedDownloadUrl("ftp://example.com/a.zip"))
        assertTrue(isBlockedDownloadUrl("https:///a.zip"))
        assertFalse(isBlockedDownloadUrl(
            "https://muse.ai/files/a.zip"))
        assertFalse(isBlockedDownloadUrl(
            "http://cdn.example.com/a.zip"))
    }

    @Test
    fun `hasil resolusi dns private memblokir download`() {
        // DNS rebinding: a public-looking name resolving to a
        // LAN address (or to nothing) must not be connected to.
        assertTrue(downloadAddressesBlocked(emptyList()))
        assertTrue(downloadAddressesBlocked(
            listOf(byteArrayOf(93, 184.toByte(), 216.toByte(), 34),
                byteArrayOf(192.toByte(), 168.toByte(), 1, 1))))
        assertFalse(downloadAddressesBlocked(
            listOf(byteArrayOf(93, 184.toByte(), 216.toByte(), 34))))
        // IPv4-mapped IPv6 bytes fold before the range check.
        val mapped = ByteArray(16)
        mapped[10] = 0xff.toByte(); mapped[11] = 0xff.toByte()
        mapped[12] = 10; mapped[15] = 1
        assertTrue(isNonGlobalIpBytes(mapped))
        assertTrue(isNonGlobalIpBytes(byteArrayOf(1, 2, 3)))
        fun v6(seg0: Int, seg1: Int): ByteArray {
            val b = ByteArray(16)
            b[0] = (seg0 shr 8).toByte(); b[1] = seg0.toByte()
            b[2] = (seg1 shr 8).toByte(); b[3] = seg1.toByte()
            b[15] = 1
            return b
        }
        // fec0::/10 edges, 2001:2::/48, 2001:20::/28 edges.
        assertTrue(isNonGlobalIpBytes(v6(0xfec0, 0)))
        assertTrue(isNonGlobalIpBytes(v6(0xfeff, 0xffff)))
        assertTrue(isNonGlobalIpBytes(v6(0x2001, 0x0002)))
        assertTrue(isNonGlobalIpBytes(v6(0x2001, 0x0020)))
        assertTrue(isNonGlobalIpBytes(v6(0x2001, 0x002f)))
        assertFalse(isNonGlobalIpBytes(v6(0x2001, 0x0030)))
        assertFalse(isNonGlobalIpBytes(v6(0x2001, 0x0003)))
    }

    // ---- M-C: suspect freeze survives a failed probe ----

    @Test
    fun `probe gagal tidak melepas freeze suspect`() {
        // Confirming probe returns no IP (network error):
        // no proof the route is healthy, freeze stays.
        assertFalse(monitorProbeClearsSuspect(
            up = true, ip = null, directIp = "203.0.113.9"))
        assertFalse(monitorProbeClearsSuspect(
            up = false, ip = "198.51.100.7",
            directIp = "203.0.113.9"))
        // Still on the direct IP: not healthy either.
        assertFalse(monitorProbeClearsSuspect(
            up = true, ip = "203.0.113.9",
            directIp = "203.0.113.9"))
        // Proven changed IP on a live tunnel clears it.
        assertTrue(monitorProbeClearsSuspect(
            up = true, ip = "198.51.100.7",
            directIp = "203.0.113.9"))
    }

    // ---- H2: update traffic aborts when the route blocks ----

    @Test
    fun `update abort saat rute terblokir kecuali bypass eksplisit`() {
        assertTrue(updateRouteAbort(
            routeBlocked = true, bypassConfirmed = false))
        assertFalse(updateRouteAbort(
            routeBlocked = true, bypassConfirmed = true))
        assertFalse(updateRouteAbort(
            routeBlocked = false, bypassConfirmed = false))
    }

    // ---- M11: account row yields controls when narrow ----

    @Test
    fun `baris akun sempit font besar kontrol mengalah`() {
        // The reported collapse: 320dp at font scale 2.0.
        assertTrue(accountRowYieldControls(320, 2.0f))
        assertTrue(accountRowYieldControls(320, 1.0f))
        assertTrue(accountRowYieldControls(360, 1.5f))
        assertTrue(accountRowYieldControls(411, 2.0f))
        // Ordinary phone, ordinary font: full row stays.
        assertFalse(accountRowYieldControls(411, 1.0f))
        assertFalse(accountRowYieldControls(360, 1.0f))
    }
}
