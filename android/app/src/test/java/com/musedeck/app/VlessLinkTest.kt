package com.musedeck.app

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.Assert.assertThrows

class VlessLinkTest {
    private val uuid = "12345678-1234-1234-1234-123456789abc"

    @Test
    fun parsePlainTcpLink() {
        val link = VlessLinkParser.parse(
            "vless://$uuid@example.com:443?encryption=none&security=none&type=tcp&headerType=none#Nama%20Server"
        )
        assertEquals(uuid, link.id)
        assertEquals("example.com", link.host)
        assertEquals(443, link.port)
        assertEquals("Nama Server", link.name)
        assertEquals("none", link.security)
        assertEquals("tcp", link.network)
        assertNull(link.flow)
        assertTrue(link.summary().startsWith("VLESS example.com:443"))
        assertFalse(link.summary().contains(uuid))

        val json = JSONObject(VlessLinkParser.toXrayConfig(link, 10808))
        val inbound = json.getJSONArray("inbounds").getJSONObject(0)
        assertEquals("socks", inbound.getString("protocol"))
        assertEquals(10808, inbound.getInt("port"))
        assertEquals("127.0.0.1", inbound.getString("listen"))
        val out = json.getJSONArray("outbounds").getJSONObject(0)
        assertEquals("vless", out.getString("protocol"))
        val outSettings = out.getJSONObject("settings")
        assertEquals("example.com", outSettings.getString("address"))
        assertEquals(443, outSettings.getInt("port"))
        assertEquals(uuid, outSettings.getString("id"))
        assertEquals("none", outSettings.getString("encryption"))
        assertFalse(outSettings.has("flow"))
        assertFalse(outSettings.has("vnext"))
        assertEquals("tcp", out.getJSONObject("streamSettings").getString("network"))
        assertEquals("none", out.getJSONObject("streamSettings").getString("security"))
    }

    @Test
    fun parseRealityVisionLink() {
        val link = VlessLinkParser.parse(
            "vless://$uuid@203.0.113.10:443?encryption=none&security=reality&type=tcp" +
                "&flow=xtls-rprx-vision&sni=www.microsoft.com&fp=chrome" +
                "&pbk=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abc&sid=abcd&spx=%2F&headerType=none#Tokyo"
        )
        assertEquals("reality", link.security)
        assertEquals("www.microsoft.com", link.sni)
        assertEquals("chrome", link.fingerprint)
        assertEquals("xtls-rprx-vision", link.flow)
        assertEquals("abcd", link.shortId)
        val json = JSONObject(VlessLinkParser.toXrayConfig(link, 10808))
        val out = json.getJSONArray("outbounds").getJSONObject(0)
        val stream = out.getJSONObject("streamSettings")
        assertEquals("reality", stream.getString("security"))
        val reality = stream.getJSONObject("realitySettings")
        assertEquals("www.microsoft.com", reality.getString("serverName"))
        assertEquals("AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abc", reality.getString("publicKey"))
        assertEquals("abcd", reality.getString("shortId"))
        assertEquals("/", reality.getString("spiderX"))
        val outSettings = out.getJSONObject("settings")
        assertEquals("xtls-rprx-vision", outSettings.getString("flow"))
        assertEquals("203.0.113.10", outSettings.getString("address"))
        assertEquals(443, outSettings.getInt("port"))
        assertEquals(uuid, outSettings.getString("id"))
    }

    @Test
    fun parseTlsWsLinkAndPlusNotTurnedIntoSpace() {
        val link = VlessLinkParser.parse(
            "vless://$uuid@cdn.example.net:443?encryption=none&security=tls&type=ws" +
                "&sni=cdn.example.net&alpn=h2%2Chttp%2F1.1&path=%2Fws%3Fed%3D2048" +
                "&host=cdn.example.net#WS"
        )
        assertEquals("tls", link.security)
        assertEquals("ws", link.network)
        assertEquals("/ws?ed=2048", link.path)
        assertEquals(listOf("h2", "http/1.1"), link.alpn)
        val json = JSONObject(VlessLinkParser.toXrayConfig(link, 10808))
        val stream = json.getJSONArray("outbounds").getJSONObject(0)
            .getJSONObject("streamSettings")
        assertEquals("tls", stream.getString("security"))
        assertEquals("cdn.example.net", stream.getJSONObject("tlsSettings").getString("serverName"))
        val ws = stream.getJSONObject("wsSettings")
        assertEquals("/ws?ed=2048", ws.getString("path"))
        assertEquals("cdn.example.net", ws.getJSONObject("headers").getString("Host"))

        // '+' di query tidak boleh berubah menjadi spasi.
        val withPlus = VlessLinkParser.parse(
            "vless://$uuid@example.com:443?security=tls&type=grpc&sni=example.com" +
                "&serviceName=svc&pbk=x&fp=chrome#g"
        )
        assertNull(withPlus.publicKey)
    }

    @Test
    fun parseGrpcAndHttpHeaderTcp() {
        val grpc = VlessLinkParser.parse(
            "vless://$uuid@example.com:443?security=tls&type=grpc&sni=example.com&serviceName=my-svc#G"
        )
        val gStream = JSONObject(VlessLinkParser.toXrayConfig(grpc, 10808))
            .getJSONArray("outbounds").getJSONObject(0).getJSONObject("streamSettings")
        assertEquals("my-svc", gStream.getJSONObject("grpcSettings").getString("serviceName"))

        val httpTcp = VlessLinkParser.parse(
            "vless://$uuid@example.com:80?security=none&type=tcp&headerType=http&host=a.example&path=/x#H"
        )
        val tStream = JSONObject(VlessLinkParser.toXrayConfig(httpTcp, 10808))
            .getJSONArray("outbounds").getJSONObject(0).getJSONObject("streamSettings")
        val header = tStream.getJSONObject("tcpSettings").getJSONObject("header")
        assertEquals("http", header.getString("type"))
        assertEquals("a.example", header.getJSONObject("request")
            .getJSONObject("headers").getJSONArray("Host").getString(0))
    }

    @Test
    fun rejectsBadLinksWithSafeMessages() {
        val bad = listOf(
            "vmess://whatever",
            "vless://not-a-uuid@example.com:443?security=none",
            "vless://$uuid@example.com?security=none",
            "vless://$uuid@example.com:70000?security=none",
            "vless://$uuid@example.com:443?security=xtls",
            "vless://$uuid@example.com:443?security=tls&type=quic&sni=example.com",
            "vless://$uuid@example.com:443?security=reality&type=tcp&sni=example.com",
            "vless://$uuid@example.com:443?security=none&encryption=aes"
        )
        for (link in bad) {
            val e = assertThrows(VlessConfException::class.java) {
                VlessLinkParser.parse(link)
            }
            assertFalse("pesan tidak boleh memuat uuid", e.message!!.contains(uuid))
        }
    }
}
