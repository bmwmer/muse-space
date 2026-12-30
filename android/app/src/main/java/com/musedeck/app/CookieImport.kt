package com.musedeck.app

import java.time.Instant
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONArray
import org.json.JSONObject

/**
 * Impor cookie sesi Muse MILIK PENGGUNA SENDIRI untuk satu akun.
 *
 * Cookie sesi setara kunci masuk akun: nilainya tidak pernah masuk
 * log, UI (selain jumlahnya), laporan diagnostik, atau repo. Di
 * perangkat disimpan terenkripsi AES-GCM dengan kunci Android
 * Keystore per akun (lihat Store), hanya disuntikkan ke WebView
 * akun itu, dan hanya untuk host muse.ai / subdomainnya. Domain
 * lain ditolak supaya cookie situs lain tidak ikut tertanam.
 *
 * Atribut opsional ([ImportedCookie.secure] dst.) ikut tersimpan
 * dan disuntikkan. Data lama tanpa atribut tetap terbaca dengan
 * nilai bawaan (Secure, bukan HttpOnly, SameSite tidak diatur,
 * tanpa masa berlaku) — persis perilaku sebelum atribut ada.
 */

data class ImportedCookie(
    val name: String,
    val value: String,
    val domain: String,
    val path: String,
    val secure: Boolean = true,
    val httpOnly: Boolean = false,
    /** "lax" / "strict" / "none", atau null bila tidak diatur. */
    val sameSite: String? = null,
    /** Detik Unix masa berlaku, atau null untuk cookie sesi. */
    val expiresUnix: Long? = null,
    /**
     * true = cookie host-only (tanpa atribut Domain, hanya host
     * persis [domain]); false = cookie domain; null = tidak
     * diketahui (data lama/tempelan manual). File sesi membawa
     * field opsional ini; suntikan cookie host-only tidak
     * memasang atribut Domain.
     */
    val hostOnly: Boolean? = null
)

class CookieImportException(message: String) : Exception(message)

private const val MAX_COOKIE_TEXT = 64 * 1024

// Penyimpanan terenkripsi bisa menampung hasil impor file sesi
// (maks 256 KB terenkripsi), jadi batas baca-ulangnya lebih besar
// daripada batas tempelan manual. Tetap dibatasi supaya file rusak
// tidak dimuat tanpa batas ke memori.
private const val MAX_STORED_COOKIE_TEXT = 2 * 1024 * 1024
internal const val MAX_IMPORTED_COOKIES = 100
internal const val MAX_COOKIE_NAME_LENGTH = 256
internal const val MAX_COOKIE_VALUE_LENGTH = 16 * 1024
internal const val MAX_COOKIE_PATH_LENGTH = 2048

/** Masa berlaku terjauh yang diterima (2100-01-01 UTC). */
internal const val MAX_COOKIE_EXPIRES_UNIX = 4_102_444_800L
private val COOKIE_NAME = Regex("""[!#$%&'*+\-.^_`|~0-9A-Za-z]+""")
internal val COOKIE_SAME_SITE_VALUES = setOf("lax", "strict", "none")

private fun checkedDomain(raw: String?, strict: Boolean = false): String {
    if (strict) {
        // File sesi: domain wajib eksplisit dan kanonik persis —
        // tanpa trim, tanpa bawaan diam-diam, tanpa titik awal
        // (".muse.ai"), tanpa huruf besar yang dinormalkan.
        val domain = raw.orEmpty()
        if (domain != domain.lowercase() ||
            domain.startsWith('.') || domain.endsWith('.') ||
            (domain != "muse.ai" && !domain.endsWith(".muse.ai"))
        ) {
            throw CookieImportException(
                "Domain cookie ditolak: hanya muse.ai dan " +
                    "subdomainnya yang diterima."
            )
        }
        return domain
    }
    val domain = raw?.trim()?.lowercase()?.trimStart('.')?.trimEnd('.')
        .orEmpty()
    if (domain.isEmpty()) return "muse.ai"
    if (domain != "muse.ai" && !domain.endsWith(".muse.ai")) {
        throw CookieImportException(
            "Domain cookie \"$domain\" ditolak: hanya muse.ai dan " +
                "subdomainnya yang diterima."
        )
    }
    return domain
}

/**
 * Normalisasi SameSite dari tempelan/JSON ekspor browser yang
 * longgar ("Lax", "no_restriction", "unspecified"). Nilai tak
 * dikenal diabaikan (null), bukan menolak seluruh impor; file
 * sesi terenkripsi divalidasi ketat di SessionTransfer.
 */
internal fun normalizeSameSite(raw: String?): String? =
    when (raw?.trim()?.lowercase()) {
        "lax" -> "lax"
        "strict" -> "strict"
        "none", "no_restriction" -> "none"
        else -> null
    }

internal fun checkedCookie(
    name: String?,
    value: String?,
    domain: String?,
    path: String?,
    secure: Boolean = true,
    httpOnly: Boolean = false,
    sameSite: String? = null,
    expiresUnix: Long? = null,
    hostOnly: Boolean? = null,
    // Ketat (file sesi): tanpa trim/bawaan/normalisasi sama
    // sekali — nama/nilai/domain/path harus kanonik persis
    // seperti tertulis, sama seperti validasi desktop.
    strict: Boolean = false
): ImportedCookie {
    val n = if (strict) name.orEmpty() else name?.trim().orEmpty()
    val v = if (strict) value.orEmpty() else value?.trim().orEmpty()
    if (!COOKIE_NAME.matches(n) || n.length > MAX_COOKIE_NAME_LENGTH) {
        throw CookieImportException("Nama cookie tidak valid: \"$n\".")
    }
    // Spasi (dan whitespace apa pun) di nilai selalu ditolak,
    // termasuk file sesi/penyimpanan: bentuk cookie desktop
    // menolaknya, dan header suntik tidak bisa membawanya utuh.
    if (v.isEmpty() || v.length > MAX_COOKIE_VALUE_LENGTH ||
        v.any { it.isISOControl() || it == ';' || it.isWhitespace() }
    ) {
        throw CookieImportException("Nilai cookie \"$n\" tidak valid.")
    }
    val p = if (strict) {
        path.orEmpty()
    } else {
        path?.trim().orEmpty().ifEmpty { "/" }
    }
    // ';' di path adalah injeksi atribut Set-Cookie (mis.
    // "/;Domain=evil.example") saat header suntik dibangun.
    if (!p.startsWith("/") || p.length > MAX_COOKIE_PATH_LENGTH ||
        p.any { it.isISOControl() || it.isWhitespace() || it == ';' }
    ) {
        throw CookieImportException("Path cookie \"$n\" tidak valid.")
    }
    if (sameSite != null && sameSite !in COOKIE_SAME_SITE_VALUES) {
        throw CookieImportException("SameSite cookie \"$n\" tidak valid.")
    }
    if (expiresUnix != null &&
        (expiresUnix <= 0 || expiresUnix > MAX_COOKIE_EXPIRES_UNIX)
    ) {
        throw CookieImportException(
            "Masa berlaku cookie \"$n\" tidak valid."
        )
    }
    return ImportedCookie(
        n, v, checkedDomain(domain, strict), p,
        secure, httpOnly, sameSite, expiresUnix, hostOnly
    )
}

/**
 * Parse teks tempelan pengguna. Format yang diterima:
 * 1. Header cookie: `nama=nilai; nama2=nilai2`
 * 2. JSON array: `[{"name":"..","value":"..","domain":"..","path":"/"}]`
 *    (atribut secure/httpOnly/sameSite/expiresUnix ikut dibaca
 *    bila ada; format lama tanpa atribut tetap diterima)
 * 3. JSON object: `{"nama":"nilai", ...}`
 * Atribut Set-Cookie (Domain/Path/Expires/Max-Age/Secure/HttpOnly/
 * SameSite) pada format header dihormati/dilewati, bukan jadi
 * cookie sendiri.
 */
fun parseCookieImport(raw: String?): List<ImportedCookie> {
    val text = raw?.trim().orEmpty()
    if (text.isEmpty()) {
        throw CookieImportException("Teks cookie kosong.")
    }
    if (text.length > MAX_COOKIE_TEXT) {
        throw CookieImportException("Teks cookie terlalu besar (maks 64 KB).")
    }
    val cookies = when {
        text.startsWith("[") -> parseJsonArray(text)
        text.startsWith("{") -> parseJsonObject(text)
        else -> parseHeader(text)
    }
    return finishCookies(cookies)
}

private fun finishCookies(
    cookies: List<ImportedCookie>
): List<ImportedCookie> {
    if (cookies.isEmpty()) {
        throw CookieImportException("Tidak ada cookie yang terbaca.")
    }
    if (cookies.size > MAX_IMPORTED_COOKIES) {
        throw CookieImportException(
            "Terlalu banyak cookie (maks $MAX_IMPORTED_COOKIES)."
        )
    }
    // Nama+domain+path sama: yang terakhir menang.
    return cookies.associateBy { Triple(it.name, it.domain, it.path) }
        .values.toList()
}

private fun parseHeader(text: String): List<ImportedCookie> {
    val result = mutableListOf<ImportedCookie>()
    var domain: String? = null
    var path: String? = null
    var httpOnly = false
    var sameSite: String? = null
    var expiresUnix: Long? = null
    // Atribut Set-Cookie berlaku untuk cookie sebelumnya; kumpulkan
    // dulu pasangan mentah lalu terapkan atribut global sederhana.
    val pairs = mutableListOf<Pair<String, String>>()
    for (part in text.split(';')) {
        val piece = part.trim()
        if (piece.isEmpty()) continue
        val eq = piece.indexOf('=')
        val name = if (eq >= 0) piece.substring(0, eq).trim() else piece
        val value = if (eq >= 0) piece.substring(eq + 1).trim() else ""
        when (name.lowercase()) {
            "domain" -> domain = value
            "path" -> path = value
            // Secure selalu disuntikkan; atributnya tidak mengubah
            // apa pun, tapi tetap bukan cookie sendiri.
            "secure", "partitioned" -> Unit
            "httponly" -> httpOnly = true
            "samesite" -> sameSite = normalizeSameSite(value)
            "expires" -> parseCookieDate(value)?.let { expiresUnix = it }
            "max-age" -> value.toLongOrNull()?.let { maxAge ->
                expiresUnix = System.currentTimeMillis() / 1000 + maxAge
            }
            else -> pairs.add(name to value)
        }
    }
    for ((name, value) in pairs) {
        result.add(
            checkedCookie(
                name, value, domain, path,
                secure = true, httpOnly = httpOnly,
                sameSite = sameSite, expiresUnix = expiresUnix
            )
        )
    }
    return result
}

/** Tanggal Expires Set-Cookie; null bila tidak terbaca (diabaikan). */
private fun parseCookieDate(value: String): Long? {
    val text = value.trim()
    // Nama hari diabaikan (parser tanggal cookie RFC 6265 memang
    // begitu): hari yang salah tulis tidak boleh membuang tanggal
    // yang sebenarnya jelas.
    val withoutWeekday = text.substringAfter(", ", text)
    val formatters = listOf(
        DateTimeFormatter.RFC_1123_DATE_TIME,
        DateTimeFormatter.ofPattern(
            "dd MMM yyyy HH:mm:ss zzz", Locale.US
        ),
        DateTimeFormatter.ofPattern(
            "dd MMM yyyy HH:mm:ss 'GMT'", Locale.US
        ).withZone(ZoneOffset.UTC),
        DateTimeFormatter.ofPattern(
            "dd-MMM-yyyy HH:mm:ss zzz", Locale.US
        ),
        DateTimeFormatter.ofPattern(
            "EEE MMM d HH:mm:ss yyyy", Locale.US
        ).withZone(ZoneOffset.UTC)
    )
    for (candidate in listOf(text, withoutWeekday)) {
        for (formatter in formatters) {
            try {
                return ZonedDateTime.parse(candidate, formatter)
                    .toEpochSecond()
            } catch (e: Exception) {
                // Coba format berikutnya.
            }
        }
    }
    return null
}

private fun parseJsonArray(text: String): List<ImportedCookie> {
    val arr = try {
        JSONArray(text)
    } catch (e: Exception) {
        throw CookieImportException("JSON cookie tidak terbaca.")
    }
    val result = mutableListOf<ImportedCookie>()
    for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i)
            ?: throw CookieImportException("Entri cookie JSON ke-${i + 1} rusak.")
        result.add(
            checkedCookie(
                obj.optString("name", ""),
                obj.optString("value", ""),
                obj.optString("domain", ""),
                obj.optString("path", "/"),
                secure = jsonBoolean(obj, "secure", true, i),
                httpOnly = jsonBoolean(obj, "httpOnly", false, i),
                sameSite = normalizeSameSite(
                    obj.opt("sameSite") as? String
                ),
                expiresUnix = jsonExpiresUnix(obj),
                // hostOnly opsional: tidak ada/null = tidak
                // diketahui; tipe lain = entri rusak.
                hostOnly = when (val raw = obj.opt("hostOnly")) {
                    null, JSONObject.NULL -> null
                    is Boolean -> raw
                    else -> throw CookieImportException(
                        "Entri cookie JSON ke-${i + 1} rusak."
                    )
                }
            )
        )
    }
    return result
}

private fun jsonBoolean(
    obj: JSONObject,
    key: String,
    default: Boolean,
    index: Int
): Boolean {
    val raw = obj.opt(key) ?: return default
    if (raw == JSONObject.NULL) return default
    return raw as? Boolean ?: throw CookieImportException(
        "Entri cookie JSON ke-${index + 1} rusak."
    )
}

/**
 * Masa berlaku dari JSON: `expiresUnix` (format kita) atau
 * `expirationDate` (ekspor browser, detik Unix). Cookie sesi
 * (`"session": true`) tidak punya masa berlaku.
 */
private fun jsonExpiresUnix(obj: JSONObject): Long? {
    if (obj.optBoolean("session", false)) return null
    val raw = obj.opt("expiresUnix") ?: obj.opt("expirationDate")
        ?: return null
    if (raw == JSONObject.NULL) return null
    return (raw as? Number)?.toLong()
}

private fun parseJsonObject(text: String): List<ImportedCookie> {
    val obj = try {
        JSONObject(text)
    } catch (e: Exception) {
        throw CookieImportException("JSON cookie tidak terbaca.")
    }
    val result = mutableListOf<ImportedCookie>()
    val keys = obj.keys()
    while (keys.hasNext()) {
        val name = keys.next()
        result.add(checkedCookie(name, obj.optString(name, ""), null, "/"))
    }
    return result
}

/** Serialisasi untuk penyimpanan terenkripsi (bukan untuk ditampilkan). */
fun serializeCookies(cookies: List<ImportedCookie>): String {
    val arr = JSONArray()
    for (cookie in cookies) {
        arr.put(
            JSONObject()
                .put("name", cookie.name)
                .put("value", cookie.value)
                .put("domain", cookie.domain)
                .put("path", cookie.path)
                .put("secure", cookie.secure)
                .put("httpOnly", cookie.httpOnly)
                .put("sameSite", cookie.sameSite ?: JSONObject.NULL)
                .put(
                    "expiresUnix",
                    cookie.expiresUnix ?: JSONObject.NULL
                )
                .apply {
                    // Opsional: hanya ditulis bila diketahui,
                    // supaya data lama tetap persis bentuknya.
                    cookie.hostOnly?.let { put("hostOnly", it) }
                }
        )
    }
    return arr.toString()
}

fun deserializeCookies(text: String): List<ImportedCookie> {
    val trimmed = text.trim()
    // Format tersimpan selalu JSON array; batasnya lebih besar
    // daripada tempelan manual (lihat MAX_STORED_COOKIE_TEXT).
    // Bentuk lain (data sangat lama) tetap lewat parser tempelan.
    if (!trimmed.startsWith("[")) return parseCookieImport(text)
    if (trimmed.length > MAX_STORED_COOKIE_TEXT) {
        throw CookieImportException("Teks cookie terlalu besar.")
    }
    return finishCookies(
        parseJsonArray(trimmed)
    )
}

/**
 * Baris Set-Cookie untuk CookieManager WebView akun ini.
 * Secure selalu dipasang (cookie muse.ai hanya lewat HTTPS,
 * apa pun atribut asalnya); HttpOnly/SameSite/Expires/Max-Age
 * mengikuti atribut tersimpan bila ada. Cookie yang sudah lewat
 * masa berlakunya menghasilkan Max-Age=0 (menghapus, bukan
 * menghidupkan lagi).
 */
fun cookieHeaderValue(
    cookie: ImportedCookie,
    nowUnixSeconds: Long = System.currentTimeMillis() / 1000
): String = buildString {
    append(cookie.name).append('=').append(cookie.value)
    // Cookie host-only (dan awalan __Host-, yang mewajibkannya)
    // tidak boleh membawa atribut Domain: host persis URL
    // suntikan yang menentukan. Domain cookie biasa tetap
    // dipasang eksplisit.
    if (cookie.hostOnly != true &&
        !cookie.name.lowercase().startsWith("__host-")
    ) {
        append("; Domain=").append(cookie.domain)
    }
    append("; Path=").append(cookie.path)
    append("; Secure")
    if (cookie.httpOnly) append("; HttpOnly")
    cookie.sameSite?.let { sameSite ->
        append("; SameSite=")
        append(
            when (sameSite) {
                "lax" -> "Lax"
                "strict" -> "Strict"
                else -> "None"
            }
        )
    }
    cookie.expiresUnix?.let { expires ->
        val date = DateTimeFormatter.RFC_1123_DATE_TIME.format(
            Instant.ofEpochSecond(expires).atOffset(ZoneOffset.UTC)
        )
        append("; Expires=").append(date)
        append("; Max-Age=")
        append((expires - nowUnixSeconds).coerceAtLeast(0))
    }
}

/**
 * Baris Set-Cookie kedaluwarsa untuk menghapus cookie ini dari
 * jar WebView (impor file sesi membersihkan cookie lama yang
 * tidak ada di file, dan rollback). Bentuk Domain mengikuti
 * [cookieHeaderValue]: host-only dihapus tanpa atribut Domain
 * pada URL host-nya.
 */
fun expiredCookieHeaderValue(cookie: ImportedCookie): String =
    buildString {
        append(cookie.name).append('=')
        if (cookie.hostOnly != true &&
            !cookie.name.lowercase().startsWith("__host-")
        ) {
            append("; Domain=").append(cookie.domain)
        }
        append("; Path=").append(cookie.path)
        append("; Secure; Max-Age=0")
        append("; Expires=Thu, 01 Jan 1970 00:00:00 GMT")
    }

/**
 * Set one cookie and wait (bounded) for the jar's verdict.
 *
 * Android delivers the `CookieManager.setCookie` callback on
 * the *calling thread's* Looper, and only a null callback is
 * safe from a thread without one. The import runs on an io
 * executor thread with no Looper, so calling setCookie there
 * directly meant the callback never arrived, every wait timed
 * out, and every session import rolled back. The set itself is
 * therefore posted to a Looper thread ([postToLooperThread],
 * the main thread in the app) while the caller blocks on the
 * latch. Never call this from the Looper thread it posts to:
 * the wait would starve the callback until the timeout.
 *
 * Returns false on rejection, timeout, interruption, or any
 * failure to post/run the set — the caller rolls back.
 */
internal fun awaitVerifiedCookieSet(
    postToLooperThread: (Runnable) -> Unit,
    setCookie: ((Boolean) -> Unit) -> Unit,
    timeoutMs: Long = 5_000L
): Boolean {
    val latch = CountDownLatch(1)
    val accepted = AtomicBoolean(false)
    try {
        postToLooperThread(Runnable {
            try {
                setCookie { ok ->
                    accepted.set(ok)
                    latch.countDown()
                }
            } catch (e: Exception) {
                latch.countDown()
            }
        })
    } catch (e: Exception) {
        return false
    }
    return try {
        latch.await(timeoutMs, TimeUnit.MILLISECONDS) &&
            accepted.get()
    } catch (e: InterruptedException) {
        Thread.currentThread().interrupt()
        false
    }
}
