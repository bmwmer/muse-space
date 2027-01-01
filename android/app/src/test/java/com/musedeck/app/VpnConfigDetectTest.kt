package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VpnConfigDetectTest {

    private val wg = """
        [Interface]
        PrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
        Address = 10.0.0.2/32
        [Peer]
        PublicKey = BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=
        Endpoint = 203.0.113.5:51820
        AllowedIPs = 0.0.0.0/0
    """.trimIndent()

    private val ovpn = """
        client
        dev tun
        proto tcp
        remote 203.0.113.9 443
        <ca>
        -----BEGIN CERTIFICATE-----
        AAAA
        -----END CERTIFICATE-----
        </ca>
        <auth-user-pass>
        vpn
        vpn
        </auth-user-pass>
    """.trimIndent()

    private val vless = "vless://12345678-1234-1234-1234-123456789abc@example.com:443" +
        "?encryption=none&security=none&type=tcp#Node"

    @Test
    fun detectsKinds() {
        assertEquals("wg", VpnConfigDetect.kindOf(wg))
        assertEquals("ovpn", VpnConfigDetect.kindOf(ovpn))
        assertEquals("vless", VpnConfigDetect.kindOf("  " + vless))
        assertNull(VpnConfigDetect.kindOf("hello world"))
        assertFalse(VpnConfigDetect.isVless(wg))
        assertTrue(VpnConfigDetect.isVless(vless.uppercase().replace("VLESS://", "vless://")))
    }

    @Test
    fun openVpnDetectionNeedsMarkers() {
        assertTrue(VpnConfigDetect.looksLikeOpenVpn(ovpn))
        // remote tanpa client/dev tun dan tanpa <ca> bukan OpenVPN.
        assertFalse(VpnConfigDetect.looksLikeOpenVpn("remote 1.2.3.4 1194\nfoo bar"))
        // Config WireGuard tidak pernah dianggap OpenVPN.
        assertFalse(VpnConfigDetect.looksLikeOpenVpn(wg + "\n# remote 1.2.3.4 1194"))
    }

    @Test
    fun ovpnSummaryUsesRemoteHostPortAndDefaultPort() {
        assertEquals("OpenVPN 203.0.113.9:443", VpnConfigDetect.ovpnRemoteSummary(ovpn))
        assertEquals(
            "OpenVPN vpn.example.net:1194",
            VpnConfigDetect.ovpnRemoteSummary("client\nremote vpn.example.net\n")
        )
        assertEquals("OpenVPN server:1194", VpnConfigDetect.ovpnRemoteSummary("client\n"))
    }

    @Test
    fun kindLabels() {
        assertEquals("WireGuard", VpnConfigDetect.kindLabel("wg"))
        assertEquals("VLESS", VpnConfigDetect.kindLabel("vless"))
        assertEquals("OpenVPN", VpnConfigDetect.kindLabel("ovpn"))
        assertEquals("WireGuard", VpnConfigDetect.kindLabel("unknown"))
    }
}
