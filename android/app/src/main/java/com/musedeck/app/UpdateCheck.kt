package com.musedeck.app

import org.json.JSONArray

/**
 * Cek pembaruan dari GitHub Releases repo proyek ini.
 *
 * Rilis Android ada di repo publik yang sama dengan desktop
 * (moccalatte/muse-deck), jadi cek ini bekerja tanpa token —
 * aplikasi TIDAK menanam token GitHub siapa pun (token di dalam
 * APK bisa diekstrak siapa saja).
 * Logika versi/lewati di bawah murni dan ter-unit-test.
 */

data class ReleaseInfo(
    val version: String,
    val tag: String,
    val url: String,
    val apkUrl: String = "",
    val apkName: String = "",
    val sumsUrl: String = ""
)

/**
 * "v0.3.0" -> "0.3.0" (rilis gabungan semua platform, mulai
 * v0.3.0). Tag lama "v0.2.6-android" tetap terbaca supaya
 * riwayat rilis Android terpisah tidak hilang dari cek ini.
 * Tag lain -> null.
 */
fun androidVersionFromTag(tag: String?): String? {
    val t = tag?.trim() ?: return null
    val match = Regex("""^v(\d+)\.(\d+)\.(\d+)(-android)?$""").matchEntire(t)
        ?: return null
    return "${match.groupValues[1]}.${match.groupValues[2]}.${match.groupValues[3]}"
}

/** Bandingkan versi "x.y.z" numerik. Negatif/0/positif seperti compareTo. */
fun compareVersions(a: String, b: String): Int {
    fun parts(v: String): List<Int> =
        v.trim().removePrefix("v").substringBefore("-")
            .split(".").map { it.toIntOrNull() ?: 0 }
    val pa = parts(a)
    val pb = parts(b)
    for (i in 0 until maxOf(pa.size, pb.size)) {
        val diff = (pa.getOrElse(i) { 0 }) - (pb.getOrElse(i) { 0 })
        if (diff != 0) return diff
    }
    return 0
}

/** Rilis terbaru dari daftar tag (gabungan + Android lama). */
fun latestAndroidRelease(releases: List<ReleaseInfo>): ReleaseInfo? =
    releases.maxWithOrNull { x, y -> compareVersions(x.version, y.version) }

/**
 * Perlukah pengguna diberi tahu soal [latest]?
 * Tidak bila: tidak ada rilis, versi sama/lebih lama, atau pengguna
 * memilih "Lewati versi ini" untuk versi persis itu. Versi yang lebih
 * baru dari yang dilewati tetap diberitahukan.
 */
fun shouldNotifyUpdate(
    currentVersion: String,
    latest: ReleaseInfo?,
    skippedVersion: String?
): Boolean {
    if (latest == null) return false
    if (compareVersions(latest.version, currentVersion) <= 0) return false
    if (skippedVersion != null &&
        compareVersions(latest.version, skippedVersion) <= 0
    ) {
        return false
    }
    // Rilis tanpa paket Android terverifikasi (mis. aset belum
    // terunggah) tidak diberitahukan: tombol Unduh & pasang-nya
    // pasti jalan buntu.
    if (latest.apkUrl.isEmpty() || latest.sumsUrl.isEmpty()) return false
    return true
}

/** Cek otomatis dibatasi: paling sering sekali per [minIntervalMs]. */
fun updateCheckDue(lastCheckMs: Long, nowMs: Long, minIntervalMs: Long): Boolean =
    lastCheckMs <= 0L || nowMs - lastCheckMs >= minIntervalMs

/** Parse respons JSON GitHub Releases (array). Entri rusak dilewati. */
fun parseReleasesJson(json: String): List<ReleaseInfo> {
    val arr = JSONArray(json)
    val result = mutableListOf<ReleaseInfo>()
    for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        if (obj.optBoolean("draft", false)) continue
        // Prerelease bukan rilis untuk semua pengguna.
        if (obj.optBoolean("prerelease", false)) continue
        val tag = obj.optString("tag_name", "")
        val version = androidVersionFromTag(tag) ?: continue
        val url = obj.optString("html_url", "")
        var apkUrl = ""
        var apkName = ""
        var sumsUrl = ""
        val assets = obj.optJSONArray("assets")
        if (assets != null) {
            for (j in 0 until assets.length()) {
                val asset = assets.optJSONObject(j) ?: continue
                val name = asset.optString("name", "")
                val download = asset.optString("browser_download_url", "")
                // Hanya URL unduhan rilis repo ini yang
                // dipercaya: APK+sums dari host lain akan
                // "terverifikasi" terhadap sums-nya sendiri.
                if (!isTrustedReleaseAssetUrl(download)) continue
                when {
                    name.endsWith("-android.apk") -> {
                        apkUrl = download
                        apkName = name
                    }
                    name == "SHA256SUMS.txt" -> sumsUrl = download
                }
            }
        }
        result.add(ReleaseInfo(version, tag, url, apkUrl, apkName, sumsUrl))
    }
    return result
}

/** URL aset rilis tepercaya: https github.com repo ini. */
fun isTrustedReleaseAssetUrl(url: String): Boolean =
    url.startsWith(
        "https://github.com/moccalatte/muse-deck/" +
            "releases/download/"
    )

enum class UpdateFetchError {
    NOT_ACCESSIBLE, NETWORK, BAD_RESPONSE, ROUTE_BLOCKED
}

class UpdateFetchException(val kind: UpdateFetchError, message: String) :
    Exception(message)

const val UPDATE_RELEASES_URL =
    "https://api.github.com/repos/moccalatte/muse-deck/releases?per_page=20"

/**
 * Ambil daftar rilis. Harus dipanggil dari thread latar.
 * 404/403 = daftar rilis tidak bisa diakses — dilaporkan apa
 * adanya, bukan disamarkan jadi "sudah versi terbaru".
 *
 * Satu-satunya jalur cek pembaruan Android: cek di aplikasi
 * dan worker berkala sama-sama lewat sini, supaya disiplin
 * rutenya tidak bisa berbeda lagi. [routeBlocked] dicek
 * sebelum resolusi/koneksi di setiap hop redirect (diikuti
 * manual, https saja, host publik saja) dan sebelum setiap
 * chunk badan; rute yang jatuh di tengah jalan membatalkan
 * cek secara fail-closed ([UpdateFetchError.ROUTE_BLOCKED])
 * alih-alih menyelesaikannya lewat IP asli. Koneksi dipin ke
 * alamat terverifikasi publik (PinnedHttp.kt), jadi nama
 * yang menjawab publik saat dicek tidak bisa rebind ke LAN
 * saat koneksi sungguhan dibuka.
 */
fun fetchLatestAndroidRelease(
    currentVersion: String,
    routeBlocked: () -> Boolean = { false }
): ReleaseInfo? {
    var currentUrl = UPDATE_RELEASES_URL
    var redirects = 0
    while (true) {
        if (routeBlocked()) {
            throw UpdateFetchException(
                UpdateFetchError.ROUTE_BLOCKED, "route-blocked"
            )
        }
        if (!currentUrl.startsWith("https://", ignoreCase = true) ||
            isBlockedDownloadUrl(currentUrl)
        ) {
            throw UpdateFetchException(
                UpdateFetchError.NETWORK, "blocked-host"
            )
        }
        val response = try {
            openPinnedPublicHttp(
                currentUrl,
                headers = mapOf(
                    "Accept" to "application/vnd.github+json",
                    "User-Agent" to
                        "MuseDeck/$currentVersion (Android)"
                ),
                connectTimeoutMs = 10_000,
                readTimeoutMs = 10_000,
                routeGate = {
                    if (routeBlocked()) {
                        throw UpdateFetchException(
                            UpdateFetchError.ROUTE_BLOCKED,
                            "route-blocked"
                        )
                    }
                }
            )
        } catch (e: UpdateFetchException) {
            throw e
        } catch (e: Exception) {
            throw UpdateFetchException(
                UpdateFetchError.NETWORK, e.message ?: "network"
            )
        }
        try {
            val code = response.statusCode
            if (code in 300..399) {
                val location = response.header("Location")
                if (location.isNullOrEmpty() || redirects >= 5) {
                    throw UpdateFetchException(
                        UpdateFetchError.NETWORK, "HTTP $code"
                    )
                }
                val nextUrl = java.net.URL(
                    java.net.URL(currentUrl), location
                ).toString()
                // https only, public host only, on every hop.
                if (!nextUrl.startsWith("https://", ignoreCase = true) ||
                    isBlockedDownloadUrl(nextUrl)
                ) {
                    throw UpdateFetchException(
                        UpdateFetchError.NETWORK, "blocked-redirect"
                    )
                }
                currentUrl = nextUrl
                redirects++
                continue
            }
            if (code == 404 || code == 403) {
                throw UpdateFetchException(
                    UpdateFetchError.NOT_ACCESSIBLE, "HTTP $code"
                )
            }
            if (code != 200) {
                throw UpdateFetchException(
                    UpdateFetchError.NETWORK, "HTTP $code"
                )
            }
            // Daftar rilis dibatasi: jawaban raksasa tidak
            // dimuat utuh. Rute dicek per chunk.
            val body = response.inputStream.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    if (routeBlocked()) {
                        throw UpdateFetchException(
                            UpdateFetchError.ROUTE_BLOCKED,
                            "route-blocked"
                        )
                    }
                    val read = input.read(buffer)
                    if (read < 0) break
                    out.write(buffer, 0, read)
                    if (out.size() > 2 * 1024 * 1024) {
                        throw UpdateFetchException(
                            UpdateFetchError.BAD_RESPONSE,
                            "too-large"
                        )
                    }
                }
                if (routeBlocked()) {
                    throw UpdateFetchException(
                        UpdateFetchError.ROUTE_BLOCKED,
                        "route-blocked"
                    )
                }
                out.toString("UTF-8")
            }
            val releases = try {
                parseReleasesJson(body)
            } catch (e: Exception) {
                throw UpdateFetchException(
                    UpdateFetchError.BAD_RESPONSE,
                    e.message ?: "parse"
                )
            }
            return latestAndroidRelease(releases)
        } catch (e: UpdateFetchException) {
            throw e
        } catch (e: Exception) {
            throw UpdateFetchException(
                UpdateFetchError.NETWORK, e.message ?: "network"
            )
        } finally {
            response.disconnect()
        }
    }
}

/** Expected SHA-256 for [name] from a SHA256SUMS.txt body. */
fun expectedChecksum(sums: String, name: String): String? {
    for (line in sums.lines()) {
        // Bentuk sah: "<hash>  nama", "<hash> *nama", "<hash>  ./nama",
        // dan nama boleh mengandung spasi.
        val parts = line.trim().split(Regex("\\s+"), limit = 2)
        if (parts.size >= 2 &&
            parts[1].trim().trimStart('*').removePrefix("./") == name &&
            parts[0].length == 64 &&
            parts[0].all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }
        ) {
            return parts[0].lowercase()
        }
    }
    return null
}

fun sha256Hex(bytes: ByteArray): String =
    java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it) }
