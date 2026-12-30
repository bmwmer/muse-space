package com.musedeck.app

import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Parser link `vless://` + pembangkit config Xray-core untuk rute VLESS
 * Android. Modul murni JVM (tanpa Android) supaya bisa di-unit-test.
 *
 * Link yang didukung: uuid@host:port dengan params
 * security=none|tls|reality, type=tcp|ws|grpc|httpupgrade (+ headerType=http
 * untuk tcp), flow, sni, fp, pbk, sid, spx, alpn, path, host, serviceName.
 * ID (UUID) TIDAK pernah ditampilkan di pesan error atau ringkasan UI.
 */
class VlessConfException(message: String) : Exception(message)

data class VlessLink(
    val id: String,
    val host: String,
    val port: Int,
    val name: String,
    val security: String,
    val network: String,
    val flow: String?,
    val sni: String?,
    val alpn: List<String>,
    val fingerprint: String?,
    val publicKey: String?,
    val shortId: String?,
    val spiderX: String?,
    val path: String?,
    val hostHeader: String?,
    val serviceName: String?,
    val headerType: String?
) {
    /** Ringkasan aman untuk UI: tanpa UUID / kunci. */
    fun summary(): String {
        val sec = if (security == "none") "" else " · ${security.uppercase(Locale.US)}"
        return "VLESS $host:$port$sec"
    }
}

object VlessLinkParser {
    private val UUID_RE = Regex(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-" +
            "[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
    )
    private val HOST_RE = Regex(
        "^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$"
    )

    /** Percent-decode tanpa mengubah '+' menjadi spasi (kunci base64). */
    private fun pct(raw: String): String {
        if (!raw.contains('%')) return raw
        val out = StringBuilder(raw.length)
        val bytes = ArrayList<Byte>()
        var i = 0
        fun flush() {
            if (bytes.isNotEmpty()) {
                out.append(String(bytes.toByteArray(), Charsets.UTF_8))
                bytes.clear()
            }
        }
        while (i < raw.length) {
            val c = raw[i]
            if (c == '%' && i + 2 < raw.length) {
                val hex = raw.substring(i + 1, i + 3)
                val v = hex.toIntOrNull(16)
                if (v != null) {
                    bytes.add(v.toByte())
                    i += 3
                    continue
                }
            }
            flush()
            out.append(c)
            i += 1
        }
        flush()
        return out.toString()
    }

    private fun parseHostPort(authority: String): Pair<String, Int> {
        val host: String
        val portStr: String
        if (authority.startsWith("[")) {
            val close = authority.indexOf(']')
            if (close <= 1 || close + 2 > authority.length ||
                authority[close + 1] != ':'
            ) {
                throw VlessConfException("Alamat IPv6 di link VLESS harus [alamat]:port.")
            }
            host = authority.substring(1, close)
            portStr = authority.substring(close + 2)
            if (!host.contains(":") || host.any { !(it.isLetterOrDigit() || it == ':' || it == '.') }) {
                throw VlessConfException("Alamat IPv6 di link VLESS tidak valid.")
            }
        } else {
            val colon = authority.lastIndexOf(':')
            if (colon <= 0) {
                throw VlessConfException("Link VLESS tidak memuat port (host:port).")
            }
            host = authority.substring(0, colon)
            portStr = authority.substring(colon + 1)
            if (host.length > 253 || !HOST_RE.matches(host)) {
                throw VlessConfException("Host di link VLESS tidak valid.")
            }
        }
        val port = portStr.toIntOrNull()
            ?: throw VlessConfException("Port di link VLESS bukan angka.")
        if (port !in 1..65535) {
            throw VlessConfException("Port di link VLESS harus 1–65535.")
        }
        return host to port
    }

    fun parse(raw: String): VlessLink {
        val text = raw.trim()
        if (!text.startsWith("vless://", ignoreCase = true)) {
            throw VlessConfException(
                "Bukan link VLESS. Link harus diawali vless://."
            )
        }
        var rest = text.substring("vless://".length)
        var name = ""
        val hash = rest.indexOf('#')
        if (hash >= 0) {
            name = pct(rest.substring(hash + 1)).trim()
            rest = rest.substring(0, hash)
        }
        var query = ""
        val q = rest.indexOf('?')
        if (q >= 0) {
            query = rest.substring(q + 1)
            rest = rest.substring(0, q)
        }
        val at = rest.lastIndexOf('@')
        if (at <= 0) {
            throw VlessConfException("Link VLESS tidak memuat UUID@host:port.")
        }
        val id = pct(rest.substring(0, at)).trim()
        if (!UUID_RE.matches(id)) {
            throw VlessConfException("UUID di link VLESS tidak valid.")
        }
        val (host, port) = parseHostPort(rest.substring(at + 1))
        val params = HashMap<String, String>()
        for (part in query.split('&')) {
            if (part.isEmpty()) continue
            val eq = part.indexOf('=')
            if (eq <= 0) continue
            val k = pct(part.substring(0, eq)).lowercase(Locale.US)
            params[k] = pct(part.substring(eq + 1))
        }
        val encryption = params["encryption"].orEmpty()
        if (encryption.isNotEmpty() && encryption != "none") {
            throw VlessConfException(
                "Enkripsi VLESS \"$encryption\" tidak didukung (hanya none)."
            )
        }
        val security = params["security"].orEmpty().lowercase(Locale.US)
            .ifEmpty { "none" }
        if (security !in setOf("none", "tls", "reality")) {
            throw VlessConfException("Security VLESS \"$security\" tidak didukung.")
        }
        val network = (params["type"] ?: params["network"] ?: "tcp")
            .lowercase(Locale.US)
        if (network !in setOf("tcp", "raw", "ws", "grpc", "httpupgrade")) {
            throw VlessConfException("Jaringan VLESS \"$network\" tidak didukung.")
        }
        val flow = params["flow"]?.trim()?.takeIf { it.isNotEmpty() }
        if (flow != null && flow != "xtls-rprx-vision") {
            throw VlessConfException("Flow VLESS \"$flow\" tidak didukung.")
        }
        val sni = params["sni"]?.trim()?.takeIf { it.isNotEmpty() }
        val fingerprint = params["fp"]?.trim()?.takeIf { it.isNotEmpty() }
        val pbk = params["pbk"]?.trim()?.takeIf { it.isNotEmpty() }
        val sid = params["sid"]?.trim()?.takeIf { it.isNotEmpty() }
        val spx = params["spx"]?.trim()?.takeIf { it.isNotEmpty() }
        val alpn = params["alpn"].orEmpty()
            .split(',').map { it.trim() }.filter { it.isNotEmpty() }
        val path = params["path"]?.takeIf { it.isNotEmpty() }
        val hostHeader = params["host"]?.takeIf { it.isNotEmpty() }
        val serviceName = params["servicename"]?.takeIf { it.isNotEmpty() }
        val headerType = params["headertype"]?.lowercase(Locale.US)
            ?.takeIf { it.isNotEmpty() && it != "none" }

        if (security == "reality") {
            if (pbk == null) {
                throw VlessConfException("Link VLESS REALITY tidak memuat pbk (public key).")
            }
            val useSni = sni ?: host.takeUnless { isIpLiteral(host) }
                ?: throw VlessConfException("Link VLESS REALITY butuh sni/serverName.")
            if (fingerprint != null && fingerprint !in setOf("chrome", "firefox", "safari", "ios", "android", "edge", "360", "qq", "random", "randomized")) {
                throw VlessConfException("Fingerprint TLS \"$fingerprint\" tidak dikenal.")
            }
            if (flow != null && network != "tcp" && network != "raw") {
                throw VlessConfException("Flow xtls-rprx-vision hanya untuk VLESS TCP.")
            }
            return VlessLink(
                id, host, port, name, security, network, flow, useSni, alpn,
                fingerprint ?: "chrome", pbk, sid ?: "", spx ?: "/", path,
                hostHeader, serviceName, headerType
            )
        }
        if (flow != null && (security != "tls" || (network != "tcp" && network != "raw"))) {
            throw VlessConfException("Flow xtls-rprx-vision hanya untuk VLESS TCP+TLS.")
        }
        if (security == "tls") {
            val useSni = sni ?: host.takeUnless { isIpLiteral(host) }
            if (useSni == null) {
                throw VlessConfException("Link VLESS TLS butuh sni/serverName.")
            }
            return VlessLink(
                id, host, port, name, security, network, flow, useSni, alpn,
                fingerprint, null, null, null, path, hostHeader, serviceName,
                headerType
            )
        }
        return VlessLink(
            id, host, port, name, security, network, flow, sni, alpn,
            fingerprint, null, null, null, path, hostHeader, serviceName,
            headerType
        )
    }

    private fun isIpLiteral(host: String): Boolean =
        host.contains(':') || host.matches(Regex("^\\d{1,3}(\\.\\d{1,3}){3}$"))

    /** Config Xray-core: SOCKS5 lokal (127.0.0.1:socksPort) → server VLESS. */
    fun toXrayConfig(link: VlessLink, socksPort: Int): String {
        val inbound = JSONObject()
            .put("tag", "socks-in")
            .put("listen", "127.0.0.1")
            .put("port", socksPort)
            .put("protocol", "socks")
            .put(
                "settings",
                JSONObject().put("auth", "noauth").put("udp", true)
            )
        // Xray-core v26.12+: format outbound VLESS flat (vnext dihapus) —
        // address/port/id/encryption/flow langsung di settings.
        val outSettings = JSONObject()
            .put("address", link.host)
            .put("port", link.port)
            .put("id", link.id)
            .put("encryption", "none")
        if (link.flow != null) outSettings.put("flow", link.flow)
        val outbound = JSONObject()
            .put("tag", "proxy")
            .put("protocol", "vless")
            .put("settings", outSettings)

        val network = if (link.network == "raw") "tcp" else link.network
        val stream = JSONObject().put("network", network)
        if (link.security == "tls") {
            val tls = JSONObject().put("serverName", link.sni)
            if (link.alpn.isNotEmpty()) {
                tls.put("alpn", JSONArray(link.alpn))
            }
            if (link.fingerprint != null) {
                tls.put("fingerprint", link.fingerprint)
            }
            stream.put("security", "tls").put("tlsSettings", tls)
        } else if (link.security == "reality") {
            val reality = JSONObject()
                .put("serverName", link.sni)
                .put("publicKey", link.publicKey)
                .put("shortId", link.shortId ?: "")
                .put("spiderX", link.spiderX ?: "/")
                .put("fingerprint", link.fingerprint ?: "chrome")
            stream.put("security", "reality").put("realitySettings", reality)
        } else {
            stream.put("security", "none")
        }
        if (network == "tcp") {
            if (link.headerType == "http") {
                val request = JSONObject()
                    .put("path", JSONArray().put(link.path ?: "/"))
                    .put(
                        "headers",
                        JSONObject().put(
                            "Host",
                            JSONArray().put(
                                link.hostHeader ?: link.sni ?: link.host
                            )
                        )
                    )
                stream.put(
                    "tcpSettings",
                    JSONObject().put(
                        "header",
                        JSONObject().put("type", "http").put("request", request)
                    )
                )
            }
        } else if (network == "ws") {
            val headers = JSONObject()
            val hostHeader = link.hostHeader ?: link.sni
            if (hostHeader != null) {
                headers.put("Host", hostHeader)
            }
            stream.put(
                "wsSettings",
                JSONObject()
                    .put("path", link.path ?: "/")
                    .put("headers", headers)
            )
        } else if (network == "grpc") {
            stream.put(
                "grpcSettings",
                JSONObject().put("serviceName", link.serviceName ?: "")
            )
        } else if (network == "httpupgrade") {
            stream.put(
                "httpupgradeSettings",
                JSONObject()
                    .put("path", link.path ?: "/")
                    .put("host", link.hostHeader ?: link.sni ?: link.host)
            )
        }
        outbound.put("streamSettings", stream)

        val root = JSONObject()
            .put("log", JSONObject().put("loglevel", "warning"))
            .put("inbounds", JSONArray().put(inbound))
            .put(
                "outbounds",
                JSONArray()
                    .put(outbound)
                    .put(JSONObject().put("tag", "direct").put("protocol", "freedom"))
                    .put(JSONObject().put("tag", "block").put("protocol", "blackhole"))
            )
        return root.toString()
    }
}
