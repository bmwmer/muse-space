package com.musedeck.app

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.IDN
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.util.zip.GZIPInputStream
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/**
 * One HTTP response from the pinned client. Redirects are
 * never followed here: the caller re-runs its route/host
 * policy on every hop and opens the next hop itself.
 */
class PinnedHttpResponse internal constructor(
    val statusCode: Int,
    private val headers: Map<String, List<String>>,
    val inputStream: InputStream,
    private val socket: Socket?
) {
    fun header(name: String): String? =
        headers[name.lowercase()]?.firstOrNull()

    val contentType: String? get() = header("Content-Type")

    /**
     * Decoded body length when the server declared one and no
     * content decoding changes it; -1 when unknown. Callers
     * verify a known length against bytes actually written.
     */
    val contentLength: Long
        get() {
            if (header("Content-Encoding") != null ||
                header("Transfer-Encoding") != null
            ) return -1
            return header("Content-Length")?.trim()?.toLongOrNull()
                ?.takeIf { it >= 0 } ?: -1
        }

    fun disconnect() {
        try {
            inputStream.close()
        } catch (e: Exception) {
            // Already closed by the reader; socket close below
            // is the part that must happen.
        }
        try {
            socket?.close()
        } catch (e: Exception) {
            // Nothing useful to report on close failure.
        }
    }
}

/** The target is not a public https host we may connect to. */
class BlockedPublicHostException(message: String) :
    IOException(message)

/**
 * GET [rawUrl] connecting ONLY to an address from the set
 * that was resolved and verified public in this call.
 *
 * Why not HttpURLConnection: it resolves the hostname again
 * internally, so a check-then-connect sequence is a DNS
 * TOCTOU — a name that answered public for the check can
 * rebind to a LAN address for the real connect (TTL 0).
 * Here resolution, the non-global refusal, and the socket
 * connect use one address set: the socket is opened to a
 * verified [InetAddress] directly, so no second resolution
 * exists to poison. TLS still authenticates the original
 * hostname (SNI + HTTPS endpoint identification against the
 * platform trust store; the app ships no custom
 * network-security config for this to bypass), and the Host
 * header carries the original name — only the destination
 * IP is pinned.
 *
 * https only: the manifest sets usesCleartextTraffic=false,
 * which HttpURLConnection enforced for us; a raw socket
 * would silently bypass that policy, so cleartext is refused
 * here instead of being enabled by the back door.
 *
 * [routeGate] runs before resolution and before every
 * connect attempt; it throws to abort fail-closed (route
 * blocked). Honest limits: the DNS query itself goes to the
 * system resolver on whatever route is live at that instant,
 * and a gate cannot retract bytes already in flight on an
 * established socket — callers re-check per body chunk and
 * discard partial results on abort.
 */
fun openPinnedPublicHttp(
    rawUrl: String,
    headers: Map<String, String> = emptyMap(),
    connectTimeoutMs: Int = 15_000,
    readTimeoutMs: Int = 120_000,
    routeGate: () -> Unit = {}
): PinnedHttpResponse {
    val url = try {
        URL(rawUrl)
    } catch (e: Exception) {
        throw BlockedPublicHostException("blocked-host")
    }
    if (url.protocol != "https" || isBlockedDownloadUrl(rawUrl) ||
        url.port == 0 || url.port > 65535
    ) {
        throw BlockedPublicHostException("blocked-host")
    }
    // URL.host keeps the brackets on IPv6 literals.
    val host = url.host.removePrefix("[").removeSuffix("]")
    val asciiHost = try {
        IDN.toASCII(host)
    } catch (e: Exception) {
        throw BlockedPublicHostException("blocked-host")
    }
    routeGate()
    val addresses = try {
        InetAddress.getAllByName(asciiHost).toList()
    } catch (e: Exception) {
        throw BlockedPublicHostException("blocked-host")
    }
    if (downloadAddressesBlocked(addresses.map { it.address })) {
        throw BlockedPublicHostException("blocked-host")
    }
    return connectToVerifiedAddresses(
        url, asciiHost, addresses, headers,
        connectTimeoutMs, readTimeoutMs, routeGate
    )
}

/**
 * Connect to one of [addresses] (already verified public by
 * [openPinnedPublicHttp] — this layer trusts that verdict
 * and must not gain another caller that skips it) and speak
 * HTTP/1.1. At most four addresses are tried (see
 * [pinnedAddressAttempts]), so a name with many dead
 * answers cannot stall a download for minutes of connect
 * timeouts.
 */
internal fun connectToVerifiedAddresses(
    url: URL,
    asciiHost: String,
    addresses: List<InetAddress>,
    headers: Map<String, String>,
    connectTimeoutMs: Int,
    readTimeoutMs: Int,
    routeGate: () -> Unit = {}
): PinnedHttpResponse {
    val https = url.protocol == "https"
    val port = if (url.port >= 0) url.port else url.defaultPort
    var lastError: Exception? = null
    for (address in pinnedAddressAttempts(addresses)) {
        // Outside the try: a route-gate abort is not a connect
        // failure to retry past, it stops the whole transfer.
        routeGate()
        var socket: Socket? = null
        val connected: Socket = try {
            val plain = Socket()
            socket = plain
            plain.tcpNoDelay = true
            plain.connect(
                InetSocketAddress(address, port), connectTimeoutMs
            )
            plain.soTimeout = readTimeoutMs
            if (https) {
                wrapTls(plain, asciiHost, port).also { socket = it }
            } else {
                plain
            }
        } catch (e: Exception) {
            lastError = e
            socket?.closeQuietly()
            continue
        }
        // The request goes out exactly once: signed download
        // URLs can be single-use, so a failure after this
        // point is reported, never retried on another address.
        try {
            connected.soTimeout = readTimeoutMs
            writePinnedRequest(
                connected.getOutputStream(), url, asciiHost, port,
                headers
            )
            val input = BufferedInputStream(
                connected.getInputStream(), 64 * 1024
            )
            return readPinnedResponse(connected, input)
        } catch (e: Exception) {
            connected.closeQuietly()
            throw e
        }
    }
    throw lastError ?: IOException("no address to connect to")
}

/**
 * Up to four connect attempts, IPv4/IPv6 interleaved in
 * resolver order: a name whose first answers are all one
 * dead family (broken IPv6 on a phone network is the usual
 * case) still gets a try on the other family, without
 * minutes of connect timeouts across every answer.
 */
internal fun pinnedAddressAttempts(
    addresses: List<InetAddress>
): List<InetAddress> {
    val v4 = addresses.filter { it.address.size == 4 }
    val v6 = addresses.filter { it.address.size != 4 }
    val out = mutableListOf<InetAddress>()
    var i = 0
    while (out.size < 4 && (i < v4.size || i < v6.size)) {
        // Resolver order decides which family leads.
        val firstIsV4 = addresses.firstOrNull()?.address?.size == 4
        val lead = if (firstIsV4) v4 else v6
        val other = if (firstIsV4) v6 else v4
        if (i < lead.size && out.size < 4) out.add(lead[i])
        if (i < other.size && out.size < 4) out.add(other[i])
        i++
    }
    return out
}

private fun Socket.closeQuietly() {
    try {
        close()
    } catch (e: Exception) {
        // Best effort on an already-failed socket.
    }
}

private fun wrapTls(
    plain: Socket,
    asciiHost: String,
    port: Int
): SSLSocket {
    val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
    // Peer host is the original hostname, never the pinned IP:
    // certificate verification and SNI see the name the user
    // asked for, so pinning cannot be used to reach a
    // different virtual host than the one authenticated.
    val tls = factory.createSocket(
        plain, asciiHost, port, true
    ) as SSLSocket
    val params = tls.sslParameters
    params.endpointIdentificationAlgorithm = "HTTPS"
    if (!IpProbe.isValidIpLiteral(asciiHost)) {
        params.serverNames = listOf(SNIHostName(asciiHost))
    }
    if (android.os.Build.VERSION.SDK_INT >= 29) {
        // We speak HTTP/1.1; never let ALPN pick h2 under us.
        params.applicationProtocols = arrayOf("http/1.1")
    }
    tls.sslParameters = params
    tls.startHandshake()
    return tls
}

internal fun writePinnedRequest(
    stream: java.io.OutputStream,
    url: URL,
    asciiHost: String,
    port: Int,
    headers: Map<String, String>
) {
    val target = url.file.ifEmpty { "/" }
        .let { if (it.startsWith("/")) it else "/$it" }
    val hostHeader = buildString {
        if (asciiHost.contains(':')) {
            append('[').append(asciiHost).append(']')
        } else {
            append(asciiHost)
        }
        if (port != url.defaultPort) append(':').append(port)
    }
    val out = ByteArrayOutputStream()
    fun line(text: String) {
        require(!text.contains('\r') && !text.contains('\n')) {
            "header injection refused"
        }
        out.write(text.toByteArray(Charsets.UTF_8))
        out.write("\r\n".toByteArray(Charsets.US_ASCII))
    }
    line("GET $target HTTP/1.1")
    line("Host: $hostHeader")
    for ((name, value) in headers) {
        require(name.isNotEmpty() && name.none {
            it <= ' ' || it == ':'
        }) { "bad header name" }
        // Host/encoding/framing are ours to set; a caller
        // value for them could desync the pinned request.
        if (name.equals("Host", true) ||
            name.equals("Accept-Encoding", true) ||
            name.equals("Connection", true) ||
            name.equals("Content-Length", true) ||
            name.equals("Transfer-Encoding", true)
        ) continue
        line("$name: $value")
    }
    line("Accept-Encoding: gzip")
    line("Connection: close")
    line("")
    stream.write(out.toByteArray())
    stream.flush()
}

private const val MAX_HEADER_BYTES = 64 * 1024
private const val MAX_HEADERS = 200

internal fun readPinnedResponse(
    socket: Socket?,
    input: BufferedInputStream
): PinnedHttpResponse {
    // Skip interim 1xx responses (100 Continue and friends);
    // 101 would switch protocols we do not speak.
    while (true) {
        val statusLine = readHeaderLine(input)
            ?: throw EOFException("empty response")
        val match = Regex("""^HTTP/1\.[01] (\d{3})(?: .*)?$""")
            .matchEntire(statusLine)
            ?: throw IOException(
                "bad status line: " + statusLine.take(80)
            )
        val status = match.groupValues[1].toInt()
        val headers = LinkedHashMap<String, MutableList<String>>()
        var headerBytes = statusLine.length
        while (true) {
            val line = readHeaderLine(input)
                ?: throw EOFException("truncated headers")
            if (line.isEmpty()) break
            headerBytes += line.length
            if (headerBytes > MAX_HEADER_BYTES ||
                headers.size > MAX_HEADERS
            ) {
                throw IOException("response headers too large")
            }
            val colon = line.indexOf(':')
            if (colon <= 0) throw IOException("bad header line")
            val name = line.substring(0, colon).trim().lowercase()
            val value = line.substring(colon + 1).trim()
            headers.getOrPut(name) { mutableListOf() }.add(value)
        }
        if (status in 100..199) {
            if (status == 101) {
                throw IOException("protocol switch refused")
            }
            continue
        }
        val body = bodyStream(status, headers, input)
        return PinnedHttpResponse(status, headers, body, socket)
    }
}

/** One CRLF/LF-terminated header line, length-capped. */
private fun readHeaderLine(input: InputStream): String? {
    val out = ByteArrayOutputStream()
    while (true) {
        val b = input.read()
        if (b < 0) {
            return if (out.size() == 0) null
            else throw EOFException("truncated header line")
        }
        if (b == '\n'.code) break
        out.write(b)
        if (out.size() > MAX_HEADER_BYTES) {
            throw IOException("response header line too large")
        }
    }
    val bytes = out.toByteArray()
    val end = if (bytes.isNotEmpty() &&
        bytes[bytes.size - 1] == '\r'.code.toByte()
    ) bytes.size - 1 else bytes.size
    return String(bytes, 0, end, Charsets.ISO_8859_1)
}

private fun bodyStream(
    status: Int,
    headers: Map<String, List<String>>,
    input: InputStream
): InputStream {
    if (status == 204 || status == 304) {
        return ByteArray(0).inputStream()
    }
    val transferEncoding = headers["transfer-encoding"]
        ?.joinToString(",")?.lowercase()
    var stream: InputStream = when {
        transferEncoding != null -> {
            val codings = transferEncoding.split(',')
                .map { it.trim() }.filter { it.isNotEmpty() }
            val chunked = codings.lastOrNull() == "chunked"
            // Without chunked, transfer-encoded bodies are
            // framed by connection close (we always ask for
            // it); Content-Length must not be trusted then.
            var s: InputStream = if (chunked) {
                ChunkedInputStream(input)
            } else {
                input
            }
            // Transfer codings apply in order; only gzip is
            // offered/decoded, anything else is a refusal
            // rather than silently saving encoded bytes.
            val applied = if (chunked) {
                codings.dropLast(1)
            } else {
                codings
            }
            for (coding in applied) {
                s = when (coding) {
                    "gzip", "x-gzip" -> GZIPInputStream(s)
                    "identity" -> s
                    else -> throw IOException(
                        "unsupported transfer encoding"
                    )
                }
            }
            s
        }
        else -> {
            val length = headers["content-length"]
                ?.firstOrNull()?.trim()?.toLongOrNull()
            when {
                length == null -> input // until close
                length < 0 -> throw IOException("bad content length")
                else -> BoundedInputStream(input, length)
            }
        }
    }
    val contentEncoding = headers["content-encoding"]
        ?.joinToString(",")?.lowercase()?.trim()
    if (contentEncoding == "gzip" ||
        contentEncoding == "x-gzip"
    ) {
        stream = GZIPInputStream(stream)
    }
    return stream
}

/** Exactly [length] bytes; early EOF reads as end of stream. */
private class BoundedInputStream(
    input: InputStream,
    private var remaining: Long
) : FilterInputStream(input) {
    override fun read(): Int {
        if (remaining <= 0) return -1
        val b = super.read()
        if (b >= 0) remaining--
        return b
    }

    override fun read(
        buffer: ByteArray,
        offset: Int,
        length: Int
    ): Int {
        if (remaining <= 0) return -1
        val wanted = minOf(length.toLong(), remaining).toInt()
        val read = super.read(buffer, offset, wanted)
        if (read > 0) remaining -= read
        return read
    }
}

/** HTTP chunked transfer decoding, trailers consumed. */
private class ChunkedInputStream(
    private val input: InputStream
) : InputStream() {
    private var remainingInChunk = 0L
    private var finished = false

    private fun nextChunk(): Boolean {
        if (finished) return false
        val sizeLine = readHeaderLine(input)
            ?: throw EOFException("truncated chunk")
        val size = sizeLine.substringBefore(';').trim()
            .toLongOrNull(16)
            ?: throw IOException("bad chunk size")
        if (size < 0) throw IOException("bad chunk size")
        if (size == 0L) {
            // Trailers end at a blank line.
            while (true) {
                val trailer = readHeaderLine(input)
                    ?: throw EOFException("truncated trailers")
                if (trailer.isEmpty()) break
            }
            finished = true
            return false
        }
        remainingInChunk = size
        return true
    }

    override fun read(): Int {
        val single = ByteArray(1)
        val read = read(single, 0, 1)
        return if (read < 0) -1 else single[0].toInt() and 0xff
    }

    override fun read(
        buffer: ByteArray,
        offset: Int,
        length: Int
    ): Int {
        if (length == 0) return 0
        if (remainingInChunk == 0L && !nextChunk()) return -1
        val wanted = minOf(length.toLong(), remainingInChunk)
            .toInt()
        val read = input.read(buffer, offset, wanted)
        if (read < 0) throw EOFException("truncated chunk body")
        remainingInChunk -= read
        if (remainingInChunk == 0L) {
            // Chunk data is followed by CRLF.
            val cr = input.read()
            val lf = input.read()
            if (cr != '\r'.code || lf != '\n'.code) {
                throw IOException("bad chunk terminator")
            }
        }
        return read
    }
}
