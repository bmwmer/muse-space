package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VpnStateTest {
    @Test
    fun `alur normal direct connecting connected direct`() {
        var s = VpnState()
        assertEquals(VpnStatus.DIRECT, s.status)
        assertFalse(s.blocked)

        s = transition(s, VpnEvent.ConnectStart("p1", "Australia", "1.2.3.4"))
        assertEquals(VpnStatus.CONNECTING, s.status)
        assertTrue("menyambung harus fail-closed", s.blocked)

        s = transition(s, VpnEvent.ConnectOk("5.6.7.8"))
        assertEquals(VpnStatus.CONNECTED, s.status)
        assertFalse(s.blocked)
        assertEquals("5.6.7.8", s.ipNow)

        s = transition(s, VpnEvent.GoDirect("1.2.3.4"))
        assertEquals(VpnStatus.DIRECT, s.status)
        assertFalse(s.blocked)
        assertFalse(s.vpnDesired)
    }

    @Test
    fun `gagal saat menyambung tetap terblokir`() {
        var s = transition(VpnState(), VpnEvent.ConnectStart("p1", "Australia", "1.2.3.4"))
        s = transition(s, VpnEvent.ConnectFail("UDP diblokir"))
        assertEquals(VpnStatus.FAILED, s.status)
        assertTrue("gagal harus fail-closed, bukan bocor direct", s.blocked)
        assertTrue(s.vpnDesired)
        assertEquals("UDP diblokir", s.message)
    }

    @Test
    fun `tunnel putus saat terhubung jadi gagal terblokir`() {
        var s = transition(VpnState(), VpnEvent.ConnectStart("p1", "Australia", "1.2.3.4"))
        s = transition(s, VpnEvent.ConnectOk("5.6.7.8"))
        s = transition(s, VpnEvent.ConnectFail("Tunnel putus"))
        assertEquals(VpnStatus.FAILED, s.status)
        assertTrue(s.blocked)
    }

    @Test
    fun `ConnectOk basi di luar connecting diabaikan`() {
        val s = transition(VpnState(), VpnEvent.ConnectOk("5.6.7.8"))
        assertEquals(VpnStatus.DIRECT, s.status)
    }

    @Test
    fun `generation naik supaya hasil async lama bisa diabaikan`() {
        var s = VpnState()
        s = transition(s, VpnEvent.ConnectStart("p1", "A", null))
        val gen1 = s.generation
        s = transition(s, VpnEvent.GoDirect(null))
        assertFalse(isCurrent(s, gen1))
        s = transition(s, VpnEvent.ConnectStart("p2", "B", null))
        assertTrue(isCurrent(s, s.generation))
        assertFalse(isCurrent(s, gen1))
    }

    @Test
    fun `bukti ip butuh baseline dan keluarga sama`() {
        assertTrue(ipChangeProven("203.0.113.1", "198.51.100.2"))
        assertFalse(ipChangeProven(null, "198.51.100.2"))
        assertFalse(ipChangeProven("203.0.113.1", "203.0.113.1"))
        // IPv4 vs IPv6 bukan bukti berganti lewat tunnel.
        assertFalse(ipChangeProven("203.0.113.1", "2001:db8::1"))
        assertTrue(ipChangeProven("2001:db8::1", "2001:db8::2"))
        // Same IPv6, different spelling: NOT a change (false
        // CONNECTED before canonical comparison).
        assertFalse(ipChangeProven(
            "2001:db8::1",
            "2001:0db8:0000:0000:0000:0000:0000:0001"
        ))
        // IPv4-mapped IPv6 is the same IPv4 address.
        assertFalse(ipChangeProven("203.0.113.1", "::ffff:203.0.113.1"))
        assertTrue(IpProbe.sameIp("::ffff:203.0.113.1", "203.0.113.1"))
        // Refresh basi saat connecting tidak menimpa ipNow.
        val connecting = transition(
            VpnState(), VpnEvent.ConnectStart("p", "P", "203.0.113.1")
        )
        assertEquals(
            null,
            transition(connecting, VpnEvent.IpRefresh("198.51.100.2")).ipNow
        )
    }

    @Test
    fun `coba lagi dari failed masuk connecting terblokir`() {
        var s = transition(VpnState(), VpnEvent.ConnectStart("p1", "A", "1.1.1.1"))
        s = transition(s, VpnEvent.ConnectFail("gagal"))
        s = transition(s, VpnEvent.ConnectStart("p1", "A", "1.1.1.1"))
        assertEquals(VpnStatus.CONNECTING, s.status)
        assertTrue(s.blocked)
    }

    @Test
    fun `gate trafik memblokir keinginan vpn yang belum terbukti`() {
        // Startup window: persisted desire on, in-memory status
        // still the DIRECT default before ConnectStart lands.
        assertTrue(trafficBlocked(VpnStatus.DIRECT, vpnDesiredOn = true))
        // Explicit direct choice: traffic flows.
        assertFalse(trafficBlocked(VpnStatus.DIRECT, vpnDesiredOn = false))
        // Proven connected: traffic flows.
        assertFalse(trafficBlocked(VpnStatus.CONNECTED, vpnDesiredOn = true))
        // Connecting/failed block regardless of the persisted
        // flag (it is cleared first on the way to direct).
        assertTrue(trafficBlocked(VpnStatus.CONNECTING, vpnDesiredOn = true))
        assertTrue(trafficBlocked(VpnStatus.CONNECTING, vpnDesiredOn = false))
        assertTrue(trafficBlocked(VpnStatus.FAILED, vpnDesiredOn = true))
        assertTrue(trafficBlocked(VpnStatus.FAILED, vpnDesiredOn = false))
    }

    @Test
    fun `ip terverifikasi hanya connected plus bukti berganti`() {
        var s = transition(
            VpnState(),
            VpnEvent.ConnectStart("p", "SG", "203.0.113.1")
        )
        // Menyambung: belum terverifikasi walau IP terlihat.
        assertFalse(ipVerifiedOk(s, "203.0.113.1"))
        s = transition(s, VpnEvent.ConnectOk("198.51.100.2"))
        assertTrue(ipVerifiedOk(s, "203.0.113.1"))
        // Baseline hilang: connected saja bukan bukti.
        assertFalse(ipVerifiedOk(s.copy(ipBefore = null), null))
        // IP sama dengan asli: bukan terverifikasi.
        assertFalse(ipVerifiedOk(s, "198.51.100.2"))
        // Direct tidak pernah terverifikasi.
        assertFalse(
            ipVerifiedOk(
                transition(s, VpnEvent.GoDirect("203.0.113.1")),
                "203.0.113.1"
            )
        )
    }
}
