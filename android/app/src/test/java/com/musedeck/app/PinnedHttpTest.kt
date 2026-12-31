package com.musedeck.app

import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.URL
import java.util.zip.GZIPOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Pinned-client transport: request writing and response
 * parsing/framing in memory (no sockets — some dev VMs block
 * loopback TCP entirely, and these must stay green there),
 * plus the opener's refusal and route-gate behaviour. The
 * socket-to-verified-address pin itself is wiring-checked in
 * tests/android-qa-h2h3mc-m11.test.mjs (InetSocketAddress
 * from the verified set, no openConnection anywhere on the
 * download/update paths); a live connect is device/CI proof.
 */
class PinnedHttpTest {

    private fun parse(raw: ByteArray): PinnedHttpResponse =
        readPinnedResponse(
            null,
            BufferedInputStream(ByteArrayInputStream(raw))
        )

    private fun parse(raw: String): PinnedHttpResponse =
        parse(raw.toByteArray(Charsets.ISO_8859_1))

    @Test
    fun `request carries original host and target`() {
        val out = ByteArrayOutputStream()
        writePinnedRequest(
            out,
            URL("https://pinned.example.com:8443/file.bin?x=1"),
            "pinned.example.com",
            8443,
            mapOf(
                "User-Agent" to "TestAgent",
                // Framing/host headers are the client's to set;
                // caller values must not desync the request.
                "Host" to "evil.example",
                "Content-Length" to "999"
            )
        )
        val request = out.toString("ISO-8859-1")
        assertTrue(request.startsWith("GET /file.bin?x=1 HTTP/1.1\r\n"))
        assertTrue(
            request.contains("Host: pinned.example.com:8443\r\n")
        )
        assertTrue(request.contains("User-Agent: TestAgent\r\n"))
        assertFalse(request.contains("evil.example"))
        assertFalse(request.contains("Content-Length"))
        assertTrue(request.endsWith("\r\n\r\n"))
    }

    @Test
    fun `content length body and headers parse`() {
        val response = parse(
            "HTTP/1.1 200 OK\r\n" +
                "Content-Type: application/octet-stream\r\n" +
                "Content-Length: 5\r\n\r\nhelloEXTRA"
        )
        assertEquals(200, response.statusCode)
        assertEquals(
            "application/octet-stream", response.contentType
        )
        assertEquals(5L, response.contentLength)
        assertEquals(
            "hello",
            response.inputStream.readBytes().toString(Charsets.UTF_8)
        )
        response.disconnect()
    }

    @Test
    fun `chunked body with trailers decodes`() {
        val response = parse(
            "HTTP/1.1 200 OK\r\n" +
                "Transfer-Encoding: chunked\r\n\r\n" +
                "4\r\nWiki\r\n5\r\npedia\r\n" +
                "0\r\nX-Trailer: done\r\n\r\n"
        )
        assertEquals(
            "Wikipedia",
            response.inputStream.readBytes().toString(Charsets.UTF_8)
        )
        response.disconnect()
    }

    @Test
    fun `gzip content encoding decodes and length is unknown`() {
        val gzipped = ByteArrayOutputStream().also { out ->
            GZIPOutputStream(out).use {
                it.write("hello gzip".toByteArray(Charsets.UTF_8))
            }
        }.toByteArray()
        val head = ("HTTP/1.1 200 OK\r\n" +
            "Content-Encoding: gzip\r\n" +
            "Content-Length: ${gzipped.size}\r\n\r\n")
            .toByteArray(Charsets.ISO_8859_1)
        val response = parse(head + gzipped)
        // Decoded length differs from the wire length: the
        // caller must not verify written bytes against it.
        assertEquals(-1L, response.contentLength)
        assertEquals(
            "hello gzip",
            response.inputStream.readBytes().toString(Charsets.UTF_8)
        )
        response.disconnect()
    }

    @Test
    fun `redirect is returned not followed`() {
        val response = parse(
            "HTTP/1.1 302 Found\r\n" +
                "Location: https://cdn.example.com/f.bin\r\n" +
                "Content-Length: 0\r\n\r\n"
        )
        assertEquals(302, response.statusCode)
        assertEquals(
            "https://cdn.example.com/f.bin",
            response.header("Location")
        )
        response.disconnect()
    }

    @Test
    fun `route gate abort stops before connecting`() {
        try {
            connectToVerifiedAddresses(
                URL("https://pinned.example.invalid/f"),
                "pinned.example.invalid",
                listOf(InetAddress.getByName("127.0.0.1")),
                emptyMap(), 5_000, 5_000,
                routeGate = {
                    throw IllegalStateException("route-blocked")
                }
            )
            fail("gate abort must propagate")
        } catch (e: IllegalStateException) {
            assertEquals("route-blocked", e.message)
        }
    }

    @Test
    fun `oversized headers are refused`() {
        val big = "x".repeat(70 * 1024)
        try {
            parse(
                "HTTP/1.1 200 OK\r\nX-Big: $big\r\n" +
                    "Content-Length: 0\r\n\r\n"
            )
            fail("oversized headers must be refused")
        } catch (e: Exception) {
            assertTrue(e.message?.contains("too large") == true)
        }
    }

    @Test
    fun `transfer encoding identity frames by close`() {
        val response = parse(
            "HTTP/1.1 200 OK\r\n" +
                "Transfer-Encoding: identity\r\n" +
                "Content-Length: 999\r\n\r\nhello"
        )
        // TE present: the declared length is not the framing
        // and must not be verified against written bytes.
        assertEquals(-1L, response.contentLength)
        assertEquals(
            "hello",
            response.inputStream.readBytes().toString(Charsets.UTF_8)
        )
        response.disconnect()
    }

    @Test
    fun `connect attempts interleave address families`() {
        fun addr(raw: String) = InetAddress.getByName(raw)
        val attempts = pinnedAddressAttempts(
            listOf(
                addr("2606:4700:4700::1111"),
                addr("2606:4700:4700::1001"),
                addr("2606:4700:4700::1112"),
                addr("1.1.1.1"),
                addr("1.0.0.1")
            )
        )
        assertEquals(4, attempts.size)
        // Dead-IPv6-first answers still reach an IPv4 attempt.
        assertTrue(attempts.any { it.address.size == 4 })
        assertTrue(attempts[0].address.size == 16)
    }

    @Test
    fun `cleartext and private targets refused by opener`() {
        for (raw in listOf(
            "http://files.example.com/f.bin",
            "https://192.168.1.1/f.bin",
            "https://[::ffff:8.8.8.8]/f.bin",
            "https://[fec0::1]/f.bin",
            "https://[2001:2::1]/f.bin",
            "https://[2001:20::1]/f.bin",
            "https://localhost/f.bin"
        )) {
            try {
                openPinnedPublicHttp(raw)
                fail("must refuse: $raw")
            } catch (e: BlockedPublicHostException) {
                // Expected: refused before any connection.
            }
        }
    }
}
