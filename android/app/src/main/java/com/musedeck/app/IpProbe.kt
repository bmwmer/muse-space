package com.musedeck.app

import java.net.HttpURLConnection
import java.net.URL

/**
 * Probe IP publik dari dalam aplikasi. Karena tunnel hanya mencakup
 * package ini (IncludedApplications), probe ini melihat IP yang sama
 * dengan yang dilihat WebView akun — itulah buktinya sebelum status
 * boleh jadi "Terhubung".
 *
 * Layanan cek IP melihat IP yang sedang dipakai (asli saat VPN mati,
 * IP VPN saat nyala), tidak melihat akun Muse. Sama seperti desktop.
 */
object IpProbe {
    private val ENDPOINTS = listOf(
        "https://api.ipify.org",
        "https://api64.ipify.org",
        "https://icanhazip.com"
    )
    /** Literal IPv4/IPv6 yang benar-benar sah, bukan sekadar mirip. */
    fun isValidIpLiteral(value: String): Boolean {
        val v = value.trim()
        if (v.contains(':')) {
            val halves = v.split("::")
            if (halves.size > 2) return false
            fun count(part: String): Int? {
                if (part.isEmpty()) return 0
                var n = 0
                val groups = part.split(":")
                for ((i, g) in groups.withIndex()) {
                    when {
                        g.matches(Regex("^[0-9a-fA-F]{1,4}$")) -> n += 1
                        i == groups.lastIndex && isValidIpLiteral(g) -> n += 2
                        else -> return null
                    }
                }
                return n
            }
            return if (halves.size == 2) {
                val l = count(halves[0]) ?: return false
                val r = count(halves[1]) ?: return false
                l + r < 8
            } else {
                count(v) == 8
            }
        }
        val parts = v.split(".")
        return parts.size == 4 && parts.all { p ->
            p.matches(Regex("^\\d{1,3}$")) && p.toInt() <= 255 &&
                (p.length == 1 || !p.startsWith("0"))
        }
    }

    /**
     * Canonical bytes of a valid IP literal, IPv4-mapped IPv6
     * folded to IPv4. String comparison is not identity:
     * "2001:db8::1" and "2001:0db8:0000:...:0001" are the same
     * address, and reading them as different once proved a
     * false "IP changed". Desktop same_ip twin.
     */
    fun canonicalIp(value: String?): ByteArray? {
        val v = value?.trim().orEmpty()
        if (!isValidIpLiteral(v)) return null
        val bytes = try {
            java.net.InetAddress.getByName(v).address
        } catch (e: Exception) {
            return null
        }
        if (bytes.size == 16 &&
            bytes.copyOfRange(0, 10).all { it == 0.toByte() } &&
            bytes[10] == 0xff.toByte() && bytes[11] == 0xff.toByte()
        ) {
            return bytes.copyOfRange(12, 16)
        }
        return bytes
    }

    fun sameIp(a: String?, b: String?): Boolean {
        val x = canonicalIp(a) ?: return false
        val y = canonicalIp(b) ?: return false
        return x.contentEquals(y)
    }

    /** Same address family after canonicalisation, or null. */
    fun sameIpFamily(a: String?, b: String?): Boolean? {
        val x = canonicalIp(a) ?: return null
        val y = canonicalIp(b) ?: return null
        return x.size == y.size
    }

    /**
     * Panggil dari thread latar. Null bila semua endpoint gagal.
     * [shouldContinue] dicek di antara endpoint: pemanggil yang
     * generasinya sudah basi (toggle VPN cepat) tidak perlu
     * menunggu tiga endpoint timeout berurutan.
     */
    fun fetchPublicIp(
        timeoutMs: Int = 8_000,
        shouldContinue: () -> Boolean = { true }
    ): String? = fetchFrom(ENDPOINTS, timeoutMs, shouldContinue)

    /**
     * IPv6-only counterpart, for the direct baseline: without a
     * known real IPv6 address, an IPv6 address seen inside the
     * WebView while connected cannot be told apart from a leak.
     * Null when the connection has no IPv6 exit (the common
     * case) — then any IPv6 seen while connected must come from
     * the tunnel, and none at all means IPv6 is contained.
     */
    fun fetchPublicIpv6(
        timeoutMs: Int = 5_000,
        shouldContinue: () -> Boolean = { true }
    ): String? = fetchFrom(
        listOf("https://api6.ipify.org"), timeoutMs, shouldContinue
    )?.takeIf { it.contains(':') }

    private fun fetchFrom(
        endpoints: List<String>,
        timeoutMs: Int,
        shouldContinue: () -> Boolean
    ): String? {
        for (endpoint in endpoints) {
            if (!shouldContinue()) return null
            try {
                val conn = URL(endpoint).openConnection() as HttpURLConnection
                conn.connectTimeout = timeoutMs
                conn.readTimeout = timeoutMs
                conn.instanceFollowRedirects = true
                conn.setRequestProperty("User-Agent", "MuseDeck")
                conn.inputStream.bufferedReader().use { reader ->
                    // IP literal paling panjang 45 karakter; badan
                    // raksasa dari endpoint rusak/berbahaya tidak
                    // dimuat seluruhnya ke memori.
                    val buf = CharArray(128)
                    var count = 0
                    while (count < buf.size) {
                        val read = reader.read(buf, count, buf.size - count)
                        if (read < 0) break
                        count += read
                    }
                    val body = String(buf, 0, count).trim()
                    if (isValidIpLiteral(body)) return body
                }
            } catch (e: Exception) {
                // Coba endpoint cadangan berikutnya.
            }
        }
        return null
    }
}
