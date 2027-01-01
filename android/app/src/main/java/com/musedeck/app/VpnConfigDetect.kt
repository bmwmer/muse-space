package com.musedeck.app

/**
 * Deteksi jenis config VPN dari teksnya + label ramah untuk UI.
 * Modul murni JVM supaya bisa di-unit-test.
 */
object VpnConfigDetect {

    /** Link VLESS diawali vless:// (tidak peka huruf besar/kecil, spasi diabaikan). */
    fun isVless(text: String): Boolean =
        text.trim().startsWith("vless://", ignoreCase = true)

    /**
     * Deteksi file OpenVPN (.ovpn) sederhana: ada direktif khas OpenVPN
     * (client / remote / dev tun / blok <ca>) dan bukan config WireGuard.
     */
    fun looksLikeOpenVpn(text: String): Boolean {
        if (text.contains("[Interface]", ignoreCase = true)) return false
        if (text.contains("<ca>", ignoreCase = true) ||
            text.contains("<tls-auth>", ignoreCase = true) ||
            text.contains("<tls-crypt>", ignoreCase = true)
        ) {
            return true
        }
        val hasClient = Regex("(?m)^\\s*client\\s*$").containsMatchIn(text)
        val hasRemote = Regex("(?m)^\\s*remote\\s+\\S+(\\s+\\d+)?\\s*$")
            .containsMatchIn(text)
        val hasDevTun = Regex("(?m)^\\s*dev\\s+tun").containsMatchIn(text)
        return hasRemote && (hasClient || hasDevTun)
    }

    /**
     * Jenis config dari isi file/link: "vless", "ovpn", "wg", atau null
     * bila tidak dikenali. WireGuard dikenali dari "[Interface]".
     */
    fun kindOf(text: String): String? = when {
        isVless(text) -> "vless"
        looksLikeOpenVpn(text) -> "ovpn"
        text.contains("[Interface]", ignoreCase = true) -> "wg"
        else -> null
    }

    /** Label jenis rute untuk UI. */
    fun kindLabel(kind: String): String = when (kind.lowercase()) {
        "vless" -> "VLESS"
        "ovpn" -> "OpenVPN"
        else -> "WireGuard"
    }

    /** Ringkasan aman .ovpn: "OpenVPN host:port", tanpa isi/rahasia config. */
    fun ovpnRemoteSummary(configText: String): String {
        val remote = Regex("(?m)^\\s*remote\\s+(\\S+)(?:\\s+(\\d+))?")
            .find(configText)
        val host = remote?.groupValues?.getOrNull(1) ?: "server"
        val port = remote?.groupValues?.getOrNull(2)?.takeIf { it.isNotBlank() }
            ?.toIntOrNull() ?: 1194
        return "OpenVPN $host:$port"
    }
}
