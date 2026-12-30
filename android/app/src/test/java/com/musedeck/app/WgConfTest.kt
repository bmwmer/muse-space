package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class WgConfTest {
    private fun key(byte: Int): String =
        Base64.getEncoder().encodeToString(ByteArray(32) { byte.toByte() })

    private fun validConf(extraInterface: String = "", extraPeer: String = ""): String = """
        [Interface]
        PrivateKey = ${key(1)}
        Address = 10.64.0.2/32, fd00::2/128
        DNS = 10.64.0.1
        $extraInterface

        [Peer]
        PublicKey = ${key(2)}
        PresharedKey = ${key(3)}
        AllowedIPs = 0.0.0.0/0, ::/0
        Endpoint = au-syd.windscribe.com:443
        PersistentKeepalive = 25
        $extraPeer
    """.trimIndent()

    @Test
    fun `openvpn dan placeholder disebut jelas`() {
        val ovpn = "client\ndev tun\nproto udp\nremote x 1194\nauth-user-pass\n<ca>\nx\n</ca>"
        val e = assertThrows(WgConfException::class.java) { WgConfParser.parse(ovpn) }
        assertTrue(e.message!!.contains("OpenVPN"))
        val ph = validConf().replace(key(1), "<your-private-key>")
        val e2 = assertThrows(WgConfException::class.java) { WgConfParser.parse(ph) }
        assertTrue(e2.message!!.contains("placeholder"))
    }

    @Test
    fun `parse config valid ala Windscribe`() {
        val conf = WgConfParser.parse(validConf())
        assertEquals("au-syd.windscribe.com", conf.peer.endpoint.host)
        assertEquals(443, conf.peer.endpoint.port)
        assertEquals(2, conf.iface.address.size)
        assertEquals(listOf("10.64.0.1"), conf.iface.dns)
        assertEquals(25, conf.peer.persistentKeepalive)
        assertEquals("au-syd.windscribe.com:443", conf.summary())
    }

    @Test
    fun `runtime conf menyuntikkan IncludedApplications package sendiri`() {
        val conf = WgConfParser.parse(validConf())
        val runtime = WgConfParser.buildRuntimeConf(conf, "com.musedeck.app")
        assertTrue(runtime.contains("IncludedApplications = com.musedeck.app"))
        assertFalse(runtime.contains("ExcludedApplications"))
        // Suntikan ada di [Interface], sebelum [Peer].
        assertTrue(
            runtime.indexOf("IncludedApplications") < runtime.indexOf("[Peer]")
        )
    }

    @Test
    fun `IncludedApplications bawaan file dibuang dan diganti package sendiri`() {
        val conf = WgConfParser.parse(
            validConf(
                extraInterface = "IncludedApplications = com.aplikasi.lain, com.jahat.app\n" +
                    "ExcludedApplications = com.musedeck.app"
            )
        )
        val runtime = WgConfParser.buildRuntimeConf(conf, "com.musedeck.app")
        assertTrue(runtime.contains("IncludedApplications = com.musedeck.app"))
        assertFalse(runtime.contains("com.aplikasi.lain"))
        assertFalse(runtime.contains("com.jahat.app"))
        assertFalse(runtime.contains("ExcludedApplications"))
    }

    @Test
    fun `runtime conf memaksa full tunnel dua keluarga`() {
        // Split tunnel, v4-only, v6-only, and the two-halves
        // spelling must all become both /0 routes: on Android
        // anything outside AllowedIPs leaves over the real
        // connection (GoBackend allowFamily), so the file does
        // not get to choose the routing scope.
        for (allowed in listOf(
            "10.0.0.0/8",
            "0.0.0.0/0",
            "::/0",
            "0.0.0.0/1, 128.0.0.0/1",
            "192.168.1.0/24, fd00::/64"
        )) {
            val conf = WgConfParser.parse(
                validConf().replace("0.0.0.0/0, ::/0", allowed)
            )
            val runtime = WgConfParser.buildRuntimeConf(
                conf, "com.musedeck.app"
            )
            assertTrue(
                "AllowedIPs $allowed harus jadi full tunnel",
                runtime.contains("AllowedIPs = 0.0.0.0/0, ::/0")
            )
        }
    }

    @Test
    fun `runtime conf dns harus resolver ip bukan hostname atau loopback`() {
        // Provider in-tunnel private/CGNAT/ULA DNS rides the
        // tunnel and is kept, as is a public resolver.
        val kept = WgConfParser.buildRuntimeConf(
            WgConfParser.parse(validConf()), "com.musedeck.app"
        )
        assertTrue(kept.contains("DNS = 10.64.0.1"))
        for (dns in listOf(
            "10.2.0.1", // Proton
            "10.255.255.1", // Windscribe
            "172.16.0.1",
            "192.168.1.1",
            "100.64.0.1", // CGNAT
            "fd00::1", // ULA
            "162.252.172.57"
        )) {
            val runtime = WgConfParser.buildRuntimeConf(
                WgConfParser.parse(
                    validConf().replace("DNS = 10.64.0.1", "DNS = $dns")
                ),
                "com.musedeck.app"
            )
            assertTrue(
                "DNS $dns harus dipertahankan",
                runtime.contains("DNS = $dns\n")
            )
        }

        // No DNS line, hostname-only (a search domain to the
        // WireGuard parser, not a resolver), and loopback-only
        // (addDnsServer throws) all fall back to an injected
        // resolver instead of Android's default-network DNS.
        for (dnsLine in listOf(
            "",
            "DNS = dns.example.com\n",
            "DNS = 127.0.0.1\n",
            "DNS = 0.0.0.0, ::1\n",
            "DNS = ::\n",
            "DNS = 169.254.1.1\n",
            "DNS = 224.0.0.1\n",
            "DNS = 255.255.255.255\n",
            "DNS = 192.0.2.1\n",
            "DNS = 198.51.100.1\n",
            "DNS = 203.0.113.1\n",
            "DNS = fe80::1\n",
            "DNS = ff02::1\n",
            "DNS = 2001:db8::1\n"
        )) {
            val text = validConf().replace("DNS = 10.64.0.1\n", dnsLine)
            val runtime = WgConfParser.buildRuntimeConf(
                WgConfParser.parse(text), "com.musedeck.app"
            )
            assertTrue(
                "DNS '$dnsLine' harus diganti resolver suntikan",
                runtime.contains("DNS = 1.1.1.1")
            )
        }

        // Hostname beside a real resolver: hostname dropped,
        // in-tunnel private resolver kept.
        val mixed = WgConfParser.buildRuntimeConf(
            WgConfParser.parse(
                validConf().replace(
                    "DNS = 10.64.0.1",
                    "DNS = example.com, 10.64.0.1"
                )
            ),
            "com.musedeck.app"
        )
        assertTrue(mixed.contains("DNS = 10.64.0.1"))
        assertFalse(mixed.contains("example.com"))

        // Family mismatch: v6 resolver on a v4-only interface
        // is dropped for the v4 fallback.
        val mismatched = WgConfParser.buildRuntimeConf(
            WgConfParser.parse(
                validConf()
                    .replace(
                        "Address = 10.64.0.2/32, fd00::2/128",
                        "Address = 10.64.0.2/32"
                    )
                    .replace(
                        "DNS = 10.64.0.1",
                        "DNS = 2606:4700:4700::1111"
                    )
            ),
            "com.musedeck.app"
        )
        assertTrue(mismatched.contains("DNS = 1.1.1.1"))

        // IPv6-only interface: the v4 provider resolver is
        // family-mismatched, so it gets an IPv6 fallback.
        val v6Only = WgConfParser.buildRuntimeConf(
            WgConfParser.parse(
                validConf()
                    .replace(
                        "Address = 10.64.0.2/32, fd00::2/128",
                        "Address = fd00::2/128"
                    )
            ),
            "com.musedeck.app"
        )
        assertTrue(v6Only.contains("DNS = 2606:4700:4700::1111"))
    }

    @Test
    fun `atribut berbahaya ditolak`() {
        for (bad in listOf("PostUp = rm -rf /", "PreUp = echo hi", "Table = off", "SaveConfig = true")) {
            val e = assertThrows(WgConfException::class.java) {
                WgConfParser.parse(validConf(extraInterface = bad))
            }
            assertTrue(e.message!!.contains("ditolak demi keamanan"))
        }
    }

    @Test
    fun `kunci asing ditolak`() {
        assertThrows(WgConfException::class.java) {
            WgConfParser.parse(validConf(extraInterface = "FooBar = 1"))
        }
        assertThrows(WgConfException::class.java) {
            WgConfParser.parse(validConf(extraPeer = "FooBar = 1"))
        }
        assertThrows(WgConfException::class.java) {
            WgConfParser.parse(validConf() + "\n[Socks5]\nBindAddress = 127.0.0.1:1\n")
        }
    }

    @Test
    fun `config rusak ditolak dengan pesan plain tanpa key`() {
        val cases = listOf(
            "",
            "bukan config sama sekali",
            "[Interface]\nAddress = 10.0.0.2/32\n",
            validConf().replace(key(1), "bukan-base64-key"),
            validConf().replace("au-syd.windscribe.com:443", "tanpa-port"),
            validConf().replace("au-syd.windscribe.com:443", "host:99999"),
            validConf().replace("0.0.0.0/0, ::/0", "bukan-cidr"),
            validConf().replace("10.64.0.2/32, fd00::2/128", "999.64.0.2"),
            validConf() + "\n[Peer]\nPublicKey = ${key(9)}\n"
        )
        for (text in cases) {
            val e = assertThrows(WgConfException::class.java) { WgConfParser.parse(text) }
            assertFalse(
                "pesan error tidak boleh memuat private key",
                e.message!!.contains(key(1))
            )
        }
    }

    @Test
    fun `endpoint IPv6 dan hostname diterima`() {
        val v6 = WgConfParser.parseEndpoint("[2001:db8::1]:51820")
        assertEquals("2001:db8::1", v6.host)
        assertEquals(51820, v6.port)
        assertThrows(WgConfException::class.java) { WgConfParser.parseEndpoint("[2001:db8::1]") }
        assertThrows(WgConfException::class.java) { WgConfParser.parseEndpoint("host:0") }
    }

    @Test
    fun `validasi key ketat`() {
        assertTrue(WgConfParser.isValidKey(key(7)))
        assertFalse(WgConfParser.isValidKey(""))
        assertFalse(WgConfParser.isValidKey(key(7).dropLast(2)))
        assertFalse(WgConfParser.isValidKey("!!!!"))
    }

    @Test
    fun `bom komentar inline alamat polos dan titik akar diterima`() {
        val text = "\uFEFF# Windscribe\r\n[Interface]\r\n" +
            "PrivateKey = ${key(1)}\r\n" +
            "Address = 10.64.0.2 # tunnel\r\n" +
            "[Peer]\r\nPublicKey = ${key(2)} ; shared\r\n" +
            "AllowedIPs = 0.0.0.0/0\r\n" +
            "Endpoint = au-syd.example.com.:443\r\n"
        val conf = WgConfParser.parse(text)
        assertEquals(listOf("10.64.0.2/32"), conf.iface.address)
        assertEquals("au-syd.example.com.", conf.peer.endpoint.host)
    }

    @Test
    fun `ipv6 rusak ditolak ipv6 sah diterima`() {
        assertThrows(WgConfException::class.java) {
            WgConfParser.parseEndpoint("[:::]:443")
        }
        assertThrows(WgConfException::class.java) {
            WgConfParser.parseEndpoint("[1:2:3:4:5:6:7:8:9]:443")
        }
        assertEquals("::1", WgConfParser.parseEndpoint("[::1]:443").host)
        assertEquals(
            "fe80::1", WgConfParser.parseEndpoint("[fe80::1]:443").host
        )
        assertEquals(
            "::ffff:1.2.3.4",
            WgConfParser.parseEndpoint("[::ffff:1.2.3.4]:443").host
        )
    }

    @Test
    fun `hash config untuk deteksi duplikat`() {
        val conf = validConf()
        // CRLF + trailing whitespace is the same config.
        assertEquals(
            configHash(conf),
            configHash(conf.replace("\n", "\r\n") + "\n\n")
        )
        // A different key is a different config.
        assertTrue(
            configHash(conf) !=
                configHash(conf.replace(key(1), key(9)))
        )
        assertEquals(16, configHash(conf).length)
    }

    @Test
    fun `sanitasi nama akun dan profil`() {
        assertEquals("Akun 1", sanitizeName("  Akun   1  "))
        assertEquals("etc passwd", sanitizeName("../../etc/passwd"))
        assertEquals("Tanpa nama", sanitizeName(""))
        assertEquals("Tanpa nama", sanitizeName(null))
        assertEquals("a b", sanitizeName("a/b"))
        assertTrue(sanitizeName("x".repeat(100)).length <= 40)
    }
}
