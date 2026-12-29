package com.musedeck.app

import java.util.Base64

/**
 * Parser + validator ketat untuk file WireGuard `.conf` (mis. hasil Config
 * Generator Windscribe), meniru aturan desktop `src/shared/wgconf.js`.
 * Modul murni JVM: tanpa Android, bisa di-unit-test.
 *
 * Pesan error Bahasa Indonesia plain, TIDAK PERNAH memuat nilai key.
 * Hasil parse mengandung PrivateKey — jangan pernah tampilkan ke UI/log.
 */
class WgConfException(message: String) : Exception(message)

data class WgInterface(
    val privateKey: String,
    val address: List<String>,
    val dns: List<String>,
    val mtu: Int?,
    val listenPort: Int?
)

data class WgEndpoint(val host: String, val port: Int, val raw: String)

data class WgPeer(
    val publicKey: String,
    val presharedKey: String?,
    val endpoint: WgEndpoint,
    val allowedIps: List<String>,
    val persistentKeepalive: Int
)

data class WgConf(val iface: WgInterface, val peer: WgPeer) {
    /** Ringkasan aman untuk UI: tanpa key apa pun. */
    fun summary(): String =
        "${peer.endpoint.host}:${peer.endpoint.port}"
}

object WgConfParser {
    private val KEY_RE = Regex("^[A-Za-z0-9+/]{43}=$")
    private val HOSTNAME_RE = Regex(
        "^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)" +
            "(\\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$"
    )

    // Whitelist persis desktop. IncludedApplications/ExcludedApplications
    // SENGAJA tidak ada di sini: file dari luar tidak boleh menentukan app
    // mana yang masuk tunnel. Kunci bawaan file dibuang diam-diam saat parse
    // (lihat STRIPPED_KEYS) dan nilainya disuntikkan aplikasi sendiri saat
    // membangun config runtime (lihat buildRuntimeConf).
    private val INTERFACE_KEYS = setOf("privatekey", "address", "dns", "mtu", "listenport")
    private val PEER_KEYS =
        setOf("publickey", "presharedkey", "allowedips", "endpoint", "persistentkeepalive")
    private val DANGEROUS_KEYS = setOf(
        "preup", "postup", "predown", "postdown", "table", "saveconfig"
    )
    private val STRIPPED_KEYS = setOf("includedapplications", "excludedapplications")

    fun isValidKey(value: String): Boolean {
        val v = value.trim()
        if (!KEY_RE.matches(v)) return false
        return try {
            Base64.getDecoder().decode(v).size == 32
        } catch (e: IllegalArgumentException) {
            false
        }
    }

    private fun isIpv4(s: String): Boolean {
        val parts = s.split(".")
        return parts.size == 4 && parts.all { p ->
            p.matches(Regex("^\\d{1,3}$")) && p.toInt() <= 255
        }
    }

    private fun isIpv6(s: String): Boolean {
        if (!s.contains(":")) return false
        // Ketat: ":::" dan 9 grup bukan IPv6. Ekor IPv4
        // (::ffff:1.2.3.4) dihitung dua grup.
        val halves = s.split("::")
        if (halves.size > 2) return false
        fun groupCount(part: String): Int? {
            if (part.isEmpty()) return 0
            var count = 0
            val groups = part.split(":")
            for ((i, g) in groups.withIndex()) {
                when {
                    g.matches(Regex("^[0-9a-fA-F]{1,4}$")) -> count += 1
                    i == groups.lastIndex && isIpv4(g) -> count += 2
                    else -> return null
                }
            }
            return count
        }
        return if (halves.size == 2) {
            val left = groupCount(halves[0]) ?: return false
            val right = groupCount(halves[1]) ?: return false
            left + right < 8
        } else {
            groupCount(s) == 8
        }
    }

    private fun isIp(s: String): Boolean = isIpv4(s) || isIpv6(s)

    private fun parseCidrList(value: String, fieldLabel: String): List<String> {
        val items = value.split(",").map { it.trim() }.filter { it.isNotEmpty() }
        if (items.isEmpty()) throw WgConfException("$fieldLabel kosong.")
        val normalized = mutableListOf<String>()
        for (item in items) {
            val slash = item.lastIndexOf('/')
            // WireGuard menerima alamat polos (host route) dan
            // beberapa penyedia menerbitkannya tanpa prefix;
            // normalkan ke /32 atau /128, jangan tolak config-nya.
            val addr = if (slash == -1) item else item.substring(0, slash)
            val max = if (isIpv6(addr)) 128 else 32
            val prefix = if (slash == -1) {
                max.toString()
            } else {
                item.substring(slash + 1)
            }
            if (!prefix.matches(Regex("^\\d{1,3}$"))) {
                throw WgConfException("$fieldLabel \"$item\" prefix-nya bukan angka.")
            }
            if (!isIp(addr) || prefix.toInt() > max) {
                throw WgConfException("$fieldLabel \"$item\" bukan alamat IP/CIDR yang valid.")
            }
            normalized.add("$addr/$prefix")
        }
        return normalized
    }

    fun parseEndpoint(value: String): WgEndpoint {
        val v = value.trim()
        val host: String
        val portStr: String
        if (v.startsWith("[")) {
            val close = v.indexOf(']')
            if (close == -1 || close + 1 >= v.length || v[close + 1] != ':') {
                throw WgConfException("Endpoint IPv6 harus bentuk [alamat]:port.")
            }
            host = v.substring(1, close)
            portStr = v.substring(close + 2)
            if (!isIpv6(host)) throw WgConfException("Alamat IPv6 di Endpoint tidak valid.")
        } else {
            val idx = v.lastIndexOf(':')
            if (idx == -1) {
                throw WgConfException(
                    "Endpoint harus bentuk host:port (contoh: au-syd.windscribe.com:443)."
                )
            }
            host = v.substring(0, idx)
            portStr = v.substring(idx + 1)
            // Titik akar FQDN ("au-syd.example.com.") sah.
            if (!isIpv4(host) && !HOSTNAME_RE.matches(host.trimEnd('.'))) {
                throw WgConfException("Host Endpoint \"$host\" tidak valid.")
            }
        }
        if (!portStr.matches(Regex("^\\d{1,5}$"))) {
            throw WgConfException("Port Endpoint bukan angka.")
        }
        val port = portStr.toInt()
        if (port < 1 || port > 65535) throw WgConfException("Port Endpoint di luar 1–65535.")
        return WgEndpoint(host, port, v)
    }

    /** Parse teks .conf -> objek terstruktur. Throw WgConfException bila rusak. */
    fun parse(text: String): WgConf {
        if (text.isBlank()) throw WgConfException("File config kosong.")
        if (text.length > 64 * 1024) {
            throw WgConfException("File config terlalu besar (maks 64 KB).")
        }

        val interfaces = mutableListOf<MutableMap<String, String>>()
        val peers = mutableListOf<MutableMap<String, String>>()
        var current: MutableMap<String, String>? = null

        // BOM UTF-8 dari editor Windows ditoleransi; komentar inline
        // ("Address = 10.0.0.2/32 # tunnel") dibuang — tidak ada
        // nilai sah yang mengandung " #" atau " ;".
        val lines = text.removePrefix("\uFEFF").split(Regex("\\r?\\n"))
        for ((i, rawLine) in lines.withIndex()) {
            val raw = rawLine
                .substringBefore(" #")
                .substringBefore(" ;")
                .trim()
            if (raw.isEmpty() || raw.startsWith("#") || raw.startsWith(";")) continue
            val sec = Regex("^\\[([A-Za-z]+)\\]$").matchEntire(raw)
            if (sec != null) {
                when (sec.groupValues[1].lowercase()) {
                    "interface" -> {
                        current = mutableMapOf()
                        interfaces.add(current)
                    }
                    "peer" -> {
                        current = mutableMapOf()
                        peers.add(current)
                    }
                    else -> throw WgConfException(
                        "Bagian [${sec.groupValues[1]}] tidak dikenal. " +
                            "Config WireGuard hanya [Interface] dan [Peer]."
                    )
                }
                continue
            }
            val eq = raw.indexOf('=')
            val section = current
            if (eq == -1 || section == null) {
                throw WgConfException(
                    "Baris ${i + 1} tidak terbaca sebagai \"Kunci = nilai\" " +
                        "di dalam [Interface]/[Peer]."
                )
            }
            val key = raw.substring(0, eq).trim().lowercase()
            val value = raw.substring(eq + 1).trim()
            if (key in DANGEROUS_KEYS) {
                throw WgConfException(
                    "Baris \"$key\" ditolak demi keamanan " +
                        "(perintah script/routing tidak boleh ditanam dari file)."
                )
            }
            // Pilihan aplikasi bawaan file dibuang: tunnel ini selalu hanya
            // untuk Muse Deck sendiri (disuntikkan di buildRuntimeConf).
            if (key in STRIPPED_KEYS) continue
            if (section.containsKey(key)) {
                throw WgConfException("Kunci \"$key\" muncul dua kali dalam satu bagian.")
            }
            section[key] = value
        }

        if (interfaces.size != 1) {
            throw WgConfException("Config harus punya tepat satu bagian [Interface].")
        }
        if (peers.size != 1) {
            throw WgConfException("Config harus punya tepat satu bagian [Peer] (profil satu lokasi).")
        }
        val iface = interfaces[0]
        val peer = peers[0]

        for (k in iface.keys) {
            if (k !in INTERFACE_KEYS) {
                throw WgConfException("Kunci \"$k\" di [Interface] tidak dikenal/ditolak.")
            }
        }
        for (k in peer.keys) {
            if (k !in PEER_KEYS) {
                throw WgConfException("Kunci \"$k\" di [Peer] tidak dikenal/ditolak.")
            }
        }

        val privateKey = iface["privatekey"]
            ?: throw WgConfException("[Interface] tidak punya PrivateKey.")
        if (!isValidKey(privateKey)) {
            throw WgConfException(
                "PrivateKey tidak valid (harus base64 44 karakter, 32 byte). " +
                    "Pastikan file .conf utuh dari Config Generator."
            )
        }
        val addressRaw = iface["address"]
            ?: throw WgConfException("[Interface] tidak punya Address.")
        val address = parseCidrList(addressRaw, "Address")

        val dns = iface["dns"]?.let { raw ->
            val list = raw.split(",").map { it.trim() }.filter { it.isNotEmpty() }
            for (d in list) {
                if (!isIp(d) && !HOSTNAME_RE.matches(d)) {
                    throw WgConfException("DNS \"$d\" tidak valid.")
                }
            }
            list
        } ?: emptyList()

        val mtu = iface["mtu"]?.let { raw ->
            val n = raw.toIntOrNull()
            if (n == null || n < 576 || n > 9000) {
                throw WgConfException("MTU harus angka 576–9000.")
            }
            n
        }
        val listenPort = iface["listenport"]?.let { raw ->
            val n = raw.toIntOrNull()
            if (n == null || n < 0 || n > 65535) {
                throw WgConfException("ListenPort harus angka 0–65535.")
            }
            n
        }

        val publicKey = peer["publickey"]
            ?: throw WgConfException("[Peer] tidak punya PublicKey.")
        if (!isValidKey(publicKey)) {
            throw WgConfException("PublicKey tidak valid (harus base64 44 karakter, 32 byte).")
        }
        val presharedKey = peer["presharedkey"]?.let { raw ->
            if (!isValidKey(raw)) {
                throw WgConfException("PresharedKey tidak valid (harus base64 44 karakter, 32 byte).")
            }
            raw.trim()
        }
        val endpointRaw = peer["endpoint"]
            ?: throw WgConfException("[Peer] tidak punya Endpoint (alamat server VPN).")
        val endpoint = parseEndpoint(endpointRaw)
        val allowedRaw = peer["allowedips"]
            ?: throw WgConfException("[Peer] tidak punya AllowedIPs.")
        val allowedIps = parseCidrList(allowedRaw, "AllowedIPs")

        val keepalive = peer["persistentkeepalive"]?.let { raw ->
            val n = raw.toIntOrNull()
            if (n == null || n < 0 || n > 65535) {
                throw WgConfException("PersistentKeepalive harus angka 0–65535.")
            }
            n
        } ?: 25

        return WgConf(
            iface = WgInterface(
                privateKey = privateKey.trim(),
                address = address,
                dns = dns,
                mtu = mtu,
                listenPort = listenPort
            ),
            peer = WgPeer(
                publicKey = publicKey.trim(),
                presharedKey = presharedKey,
                endpoint = endpoint,
                allowedIps = allowedIps,
                persistentKeepalive = keepalive
            )
        )
    }

    /**
     * DNS servers the runtime config may use: IP literals only.
     *
     * A hostname in the file's DNS line is a search domain to the
     * WireGuard config parser, not a resolver, and loopback /
     * unspecified addresses make VpnService.Builder.addDnsServer
     * throw. Either shape would leave the tunnel with no DNS
     * server at all, and Android then falls back to the default
     * network's DNS servers — lookups for muse.ai would leave
     * over the real connection while the IP probe still proves
     * "connected". So non-resolver entries are dropped here and,
     * when nothing usable remains, a public resolver is injected
     * (its queries ride the full tunnel below, so it never sees
     * the real IP). The family follows the interface address: an
     * IPv6-only interface cannot source queries to an IPv4
     * resolver.
     */
    private fun runtimeDnsServers(conf: WgConf): List<String> {
        val usable = conf.iface.dns.filter { entry ->
            isIp(entry) && !isLoopbackOrUnspecified(entry)
        }
        if (usable.isNotEmpty()) return usable
        val hasIpv4Address = conf.iface.address.any { !it.contains(':') }
        return listOf(
            if (hasIpv4Address) "1.1.1.1" else "2606:4700:4700::1111"
        )
    }

    private fun isLoopbackOrUnspecified(ip: String): Boolean {
        val v = ip.trim().lowercase()
        return v == "0.0.0.0" || v == "::" || v == "::1" ||
            v.startsWith("127.")
    }

    /**
     * Bangun config runtime untuk GoBackend dari config terparse.
     *
     * Kunci per-app: `IncludedApplications` SELALU disuntikkan di sini dengan
     * package aplikasi ini saja, apa pun isi file asal (file yang membawa
     * kunci itu sudah dibuang parser). Hasilnya: hanya trafik Muse Deck
     * yang masuk tunnel; IP aplikasi lain di HP tidak berubah.
     *
     * Routing scope is forced the same way, for the same reason:
     * `AllowedIPs` is always the full tunnel in both families,
     * whatever the file says. On Android (unlike the desktop
     * SOCKS forwarder, where an unrouted destination simply
     * fails) GoBackend turns AllowedIPs into VpnService routes
     * and everything outside them leaves over the real
     * connection. A split-tunnel file, a v4-only file whose
     * interface also carries an IPv6 address/DNS, or the
     * 0.0.0.0/1+128.0.0.0/1 spelling would let muse.ai bypass
     * the tunnel — IPv6 first — while the IPv4 probe still
     * proves an IP change and the overlay lifts. With both /0
     * routes GoBackend also never calls allowFamily(), so no
     * family can fall through to the underlying network; a
     * provider without IPv6 exit simply blackholes IPv6 inside
     * the tunnel, which is the fail-closed outcome.
     *
     * Return mengandung PrivateKey — hanya untuk Config.parse, jangan
     * ditampilkan/di-log/disimpan plain.
     */
    fun buildRuntimeConf(conf: WgConf, ownPackage: String): String {
        require(ownPackage.matches(Regex("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z][a-zA-Z0-9_]*)+$"))) {
            "Nama package tidak valid."
        }
        val sb = StringBuilder()
        sb.appendLine("[Interface]")
        sb.appendLine("PrivateKey = ${conf.iface.privateKey}")
        sb.appendLine("Address = ${conf.iface.address.joinToString(", ")}")
        sb.appendLine("DNS = ${runtimeDnsServers(conf).joinToString(", ")}")
        conf.iface.mtu?.let { sb.appendLine("MTU = $it") }
        conf.iface.listenPort?.let { sb.appendLine("ListenPort = $it") }
        sb.appendLine("IncludedApplications = $ownPackage")
        sb.appendLine()
        sb.appendLine("[Peer]")
        sb.appendLine("PublicKey = ${conf.peer.publicKey}")
        conf.peer.presharedKey?.let { sb.appendLine("PresharedKey = $it") }
        sb.appendLine("AllowedIPs = 0.0.0.0/0, ::/0")
        sb.appendLine("Endpoint = ${conf.peer.endpoint.raw}")
        sb.appendLine("PersistentKeepalive = ${conf.peer.persistentKeepalive}")
        return sb.toString()
    }
}

/** Nama akun/profil aman: tanpa path traversal, kontrol, atau kepanjangan. */
fun sanitizeName(name: String?, fallback: String = "Tanpa nama"): String {
    var s = (name ?: "")
        .replace(Regex("[\\u0000-\\u001f\\u007f]"), " ")
        .replace(Regex("[/\\\\:*?\"<>|]"), " ")
        .replace(Regex("\\.\\.+"), " ")
        .replace(Regex("\\s+"), " ")
        .trim()
        .take(40)
        .trim()
    // Jangan belah pasangan surrogate emoji di batas 40 karakter.
    if (s.isNotEmpty() && s.last().isHighSurrogate()) s = s.dropLast(1).trim()
    if (s.isEmpty()) s = fallback
    return s
}
