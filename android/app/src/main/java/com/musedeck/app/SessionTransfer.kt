package com.musedeck.app

import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject

/**
 * Ekspor/impor file sesi satu akun, terenkripsi kata sandi —
 * format bersama desktop/Android, persis:
 *
 * File JSON:
 * `{"magic":"muse-deck-session","version":1,
 *   "kdf":"pbkdf2-hmac-sha256","iterations":600000,
 *   "salt":<base64 16 byte>,"nonce":<base64 12 byte>,
 *   "ciphertext":<base64>}`
 *
 * Kunci AES-256 dari PBKDF2-HMAC-SHA256(kata sandi UTF-8, salt,
 * iterations); AES-256-GCM dengan AAD UTF-8
 * `muse-deck-session\0 1\0 pbkdf2-hmac-sha256\0 {iterations}\0
 * {saltB64}\0 {nonceB64}` (pemisah NUL + spasi, persis format
 * bersama desktop) — jadi mengubah header apa pun menggagalkan
 * dekripsi.
 *
 * Payload terenkripsi JSON:
 * `{"app":"muse-deck","kind":"account-session","version":1,
 *   "exportedAt":<detik Unix>,"accountName":"...",
 *   "cookies":[{"name","value","domain","path","secure",
 *   "httpOnly","sameSite":null|"lax"|"strict"|"none",
 *   "expiresUnix":null|<detik Unix>,
 *   "hostOnly":<bool, opsional>}]}`
 *
 * `hostOnly` opsional: tidak ada = tidak diketahui (file lama);
 * true = cookie host-only untuk domain persis itu, false =
 * cookie domain. Ekspor hanya menulisnya bila diketahui.
 *
 * Cookie sesi setara kunci masuk akun: file + kata sandinya bisa
 * masuk sebagai pemilik akun. Nilai cookie/kata sandi tidak
 * pernah masuk log atau pesan error. Modul murni JVM (tanpa
 * Android) supaya bisa di-unit-test.
 */

internal const val SESSION_FILE_MAGIC = "muse-deck-session"
internal const val SESSION_FILE_KDF = "pbkdf2-hmac-sha256"
internal const val SESSION_EXPORT_ITERATIONS = 600_000
internal const val SESSION_MIN_ITERATIONS = 600_000
internal const val SESSION_MAX_ITERATIONS = 2_000_000
internal const val SESSION_PASSWORD_MIN_LENGTH = 12
const val MAX_SESSION_FILE_BYTES = 256 * 1024
private const val SESSION_SALT_BYTES = 16
private const val SESSION_NONCE_BYTES = 12
private const val SESSION_TAG_BITS = 128
// Nama akun: sanitasi ekspor filter kontrol + potong 200
// code point; impor menolak >200 code point / kontrol /
// kosong (batas kanonik bersama, sisi ketat menang).
private const val MAX_ACCOUNT_NAME_LENGTH = 200
private const val EXPORT_ACCOUNT_NAME_LENGTH = 200
private const val SESSION_PASSWORD_MAX_LENGTH = 1024

// Batas cookie file sesi kanonik bersama (AGENTS.md, sisi
// ketat menang): maks 64 cookie, nama <=128, nilai <=8192
// byte, path <=1024 byte. Ekspor menolak daripada menulis
// file yang ditolak platform lain.
internal const val MAX_SESSION_COOKIES = 64
private const val MAX_SESSION_COOKIE_NAME = 128
private const val MAX_SESSION_COOKIE_VALUE_BYTES = 8192
private const val MAX_SESSION_COOKIE_PATH_BYTES = 1024

enum class SessionTransferError {
    PASSWORD_TOO_SHORT,
    PASSWORD_TOO_LONG,
    FILE_TOO_LARGE,
    INVALID_FILE,
    WRONG_PASSWORD_OR_DAMAGED,
    NO_VALID_COOKIES,
    TOO_MANY_COOKIES
}

class SessionTransferException(
    val error: SessionTransferError,
    message: String
) : Exception(message)

private fun sessionError(
    error: SessionTransferError,
    message: String
): SessionTransferException = SessionTransferException(error, message)

private fun invalidFile(): SessionTransferException = sessionError(
    SessionTransferError.INVALID_FILE,
    "File sesi tidak valid atau bukan file sesi Muse Deck."
)

data class SessionPayload(
    val accountName: String,
    val exportedAtUnix: Long,
    val cookies: List<ImportedCookie>,
    /** Cookie kedaluwarsa yang dibuang saat impor. */
    val droppedExpired: Int = 0
)

/**
 * Enkripsi cookie satu akun jadi isi file sesi (JSON teks).
 * Kata sandi pemanggil tidak diubah/dihapus di sini; pemanggil
 * yang membersihkan salinannya sesudah selesai.
 */
fun encryptSessionFile(
    accountName: String,
    cookies: List<ImportedCookie>,
    password: CharArray,
    exportedAtUnix: Long = System.currentTimeMillis() / 1000,
    iterations: Int = SESSION_EXPORT_ITERATIONS,
    salt: ByteArray = ByteArray(SESSION_SALT_BYTES).also {
        SecureRandom().nextBytes(it)
    },
    nonce: ByteArray = ByteArray(SESSION_NONCE_BYTES).also {
        SecureRandom().nextBytes(it)
    }
): String {
    requireSessionPassword(password)
    if (iterations !in SESSION_MIN_ITERATIONS..SESSION_MAX_ITERATIONS ||
        salt.size != SESSION_SALT_BYTES ||
        nonce.size != SESSION_NONCE_BYTES
    ) {
        throw invalidFile()
    }
    val checked = checkedSessionCookies(cookies)
    if (checked.isEmpty()) {
        throw sessionError(
            SessionTransferError.NO_VALID_COOKIES,
            "Tidak ada cookie sesi yang bisa diekspor."
        )
    }
    // Nama akun disanitasi seperti desktop (kontrol dibuang,
    // maks 200 code point tanpa membelah surrogate); hasil
    // kosong memakai "Account" supaya file tetap bisa diimpor
    // (impor menolak accountName kosong).
    val exportAccountName = sanitizeSessionAccountName(accountName)
    checkedAccountName(exportAccountName)
    if (exportedAtUnix !in 1..MAX_COOKIE_EXPIRES_UNIX) {
        throw invalidFile()
    }
    val payload = buildString {
        append("{\"app\":\"muse-deck\",\"kind\":\"account-session\"")
        append(",\"version\":1,\"exportedAt\":").append(exportedAtUnix)
        append(",\"accountName\":").append(JSONObject.quote(exportAccountName))
        append(",\"cookies\":[")
        checked.forEachIndexed { index, cookie ->
            if (index > 0) append(',')
            append("{\"name\":").append(JSONObject.quote(cookie.name))
            append(",\"value\":").append(JSONObject.quote(cookie.value))
            append(",\"domain\":").append(JSONObject.quote(cookie.domain))
            append(",\"path\":").append(JSONObject.quote(cookie.path))
            append(",\"secure\":").append(cookie.secure)
            append(",\"httpOnly\":").append(cookie.httpOnly)
            append(",\"sameSite\":")
            append(
                cookie.sameSite?.let { JSONObject.quote(it) } ?: "null"
            )
            append(",\"expiresUnix\":")
            append(cookie.expiresUnix?.toString() ?: "null")
            cookie.hostOnly?.let { hostOnly ->
                append(",\"hostOnly\":").append(hostOnly)
            }
            append('}')
        }
        append("]}")
    }
    val saltB64 = Base64.getEncoder().encodeToString(salt)
    val nonceB64 = Base64.getEncoder().encodeToString(nonce)
    val key = pbkdf2HmacSha256(password, salt, iterations)
    val ciphertext = try {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.ENCRYPT_MODE,
            SecretKeySpec(key, "AES"),
            GCMParameterSpec(SESSION_TAG_BITS, nonce)
        )
        cipher.updateAAD(
            sessionAad(iterations, saltB64, nonceB64)
        )
        cipher.doFinal(payload.toByteArray(StandardCharsets.UTF_8))
    } finally {
        key.fill(0)
    }
    val file = buildString {
        append("{\"magic\":").append(JSONObject.quote(SESSION_FILE_MAGIC))
        append(",\"version\":1,\"kdf\":")
        append(JSONObject.quote(SESSION_FILE_KDF))
        append(",\"iterations\":").append(iterations)
        append(",\"salt\":").append(JSONObject.quote(saltB64))
        append(",\"nonce\":").append(JSONObject.quote(nonceB64))
        append(",\"ciphertext\":")
        append(
            JSONObject.quote(
                Base64.getEncoder().encodeToString(ciphertext)
            )
        )
        append('}')
    }
    if (file.toByteArray(StandardCharsets.UTF_8).size >
        MAX_SESSION_FILE_BYTES
    ) {
        throw sessionError(
            SessionTransferError.FILE_TOO_LARGE,
            "File sesi terlalu besar (maks 256 KB)."
        )
    }
    return file
}

/**
 * Dekripsi + validasi file sesi. Cookie kedaluwarsa dibuang;
 * bila tidak ada yang tersisa, [SessionTransferError
 * .NO_VALID_COOKIES]. Kata sandi salah dan file rusak/diutak-atik
 * tidak bisa dibedakan (sengaja): keduanya
 * [SessionTransferError.WRONG_PASSWORD_OR_DAMAGED].
 */
fun decryptSessionFile(
    bytes: ByteArray,
    password: CharArray,
    nowUnixSeconds: Long = System.currentTimeMillis() / 1000
): SessionPayload {
    requireSessionPassword(password)
    if (bytes.size > MAX_SESSION_FILE_BYTES) {
        throw sessionError(
            SessionTransferError.FILE_TOO_LARGE,
            "File sesi terlalu besar (maks 256 KB)."
        )
    }
    if (bytes.isEmpty()) throw invalidFile()
    val header = parseJsonObjectStrict(decodeUtf8Strict(bytes))
    if (header.keysSet() != setOf(
            "magic", "version", "kdf", "iterations",
            "salt", "nonce", "ciphertext"
        )
    ) {
        throw invalidFile()
    }
    if (header.opt("magic") != SESSION_FILE_MAGIC ||
        header.opt("kdf") != SESSION_FILE_KDF ||
        integralValue(header.opt("version")) != 1L
    ) {
        throw invalidFile()
    }
    val iterations = integralValue(header.opt("iterations"))
        ?: throw invalidFile()
    if (iterations !in
        SESSION_MIN_ITERATIONS.toLong()..SESSION_MAX_ITERATIONS.toLong()
    ) {
        throw invalidFile()
    }
    val saltB64 = header.opt("salt") as? String ?: throw invalidFile()
    val nonceB64 = header.opt("nonce") as? String ?: throw invalidFile()
    val ciphertextB64 = header.opt("ciphertext") as? String
        ?: throw invalidFile()
    val salt = decodeBase64Strict(saltB64)
    val nonce = decodeBase64Strict(nonceB64)
    val ciphertext = decodeBase64Strict(ciphertextB64)
    if (salt.size != SESSION_SALT_BYTES ||
        nonce.size != SESSION_NONCE_BYTES ||
        ciphertext.size <= SESSION_TAG_BITS / 8 ||
        ciphertext.size > MAX_SESSION_FILE_BYTES
    ) {
        throw invalidFile()
    }
    val key = pbkdf2HmacSha256(password, salt, iterations.toInt())
    val plaintext = try {
        decryptWithAad(
            key, nonce, ciphertext,
            sessionAad(iterations.toInt(), saltB64, nonceB64)
        ) ?: decryptWithAad(
            key, nonce, ciphertext,
            // Toleransi baca: AAD yang sama tapi pemisah NUL saja
            // tanpa spasi. Ekspor selalu bentuk bersama desktop
            // (NUL + spasi); keduanya tetap terverifikasi tag GCM.
            sessionAad(
                iterations.toInt(), saltB64, nonceB64,
                separator = "\u0000"
            )
        ) ?: throw sessionError(
            SessionTransferError.WRONG_PASSWORD_OR_DAMAGED,
            "Kata sandi salah, atau file sesi rusak/diutak-atik."
        )
    } finally {
        key.fill(0)
    }
    if (plaintext.size > MAX_SESSION_FILE_BYTES) throw invalidFile()
    return parseSessionPayload(
        decodeUtf8Strict(plaintext), nowUnixSeconds
    )
}

private fun decryptWithAad(
    key: ByteArray,
    nonce: ByteArray,
    ciphertext: ByteArray,
    aad: ByteArray
): ByteArray? = try {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(
        Cipher.DECRYPT_MODE,
        SecretKeySpec(key, "AES"),
        GCMParameterSpec(SESSION_TAG_BITS, nonce)
    )
    cipher.updateAAD(aad)
    cipher.doFinal(ciphertext)
} catch (e: AEADBadTagException) {
    null
}

private fun sessionAad(
    iterations: Int,
    saltB64: String,
    nonceB64: String,
    // Pemisah format bersama desktop: NUL + spasi, byte-for-byte.
    separator: String = "\u0000 "
): ByteArray = listOf(
    SESSION_FILE_MAGIC,
    "1",
    SESSION_FILE_KDF,
    iterations.toString(),
    saltB64,
    nonceB64
).joinToString(separator).toByteArray(StandardCharsets.UTF_8)

/**
 * Panjang kata sandi dalam code point Unicode, bukan unit
 * UTF-16: paritas desktop (`chars().count()` di Rust) dan
 * frontend (`[...value].length`). Emoji dihitung satu.
 */
internal fun sessionPasswordCodePointCount(
    password: CharArray
): Int = Character.codePointCount(password, 0, password.size)

internal fun sessionPasswordCodePointCount(password: String): Int =
    password.codePointCount(0, password.length)

private fun requireSessionPassword(password: CharArray) {
    val codePoints = sessionPasswordCodePointCount(password)
    if (codePoints > SESSION_PASSWORD_MAX_LENGTH) {
        throw sessionError(
            SessionTransferError.PASSWORD_TOO_LONG,
            "Kata sandi file sesi terlalu panjang."
        )
    }
    if (codePoints < SESSION_PASSWORD_MIN_LENGTH) {
        throw sessionError(
            SessionTransferError.PASSWORD_TOO_SHORT,
            "Kata sandi file sesi minimal " +
                "$SESSION_PASSWORD_MIN_LENGTH karakter."
        )
    }
}

/**
 * PBKDF2-HMAC-SHA256, kata sandi sebagai byte UTF-8 persis —
 * sama di Android, JVM, dan desktop. (SecretKeyFactory
 * "PBKDF2WithHmacSHA256" mengkodekan kata sandi non-ASCII
 * berbeda antar-provider, jadi derivasinya ditulis eksplisit
 * di atas Mac HmacSHA256; hasil untuk ASCII identik.)
 */
fun pbkdf2HmacSha256(
    password: CharArray,
    salt: ByteArray,
    iterations: Int,
    keyBytes: Int = 32
): ByteArray {
    val passwordBytes = utf8Bytes(password)
    try {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(passwordBytes, "HmacSHA256"))
        val hashBytes = mac.macLength
        val result = ByteArray(keyBytes)
        var offset = 0
        var block = 1
        while (offset < keyBytes) {
            mac.update(salt)
            mac.update(
                byteArrayOf(
                    (block ushr 24).toByte(),
                    (block ushr 16).toByte(),
                    (block ushr 8).toByte(),
                    block.toByte()
                )
            )
            var u = mac.doFinal()
            val t = u.copyOf()
            repeat(iterations - 1) {
                u = mac.doFinal(u)
                for (i in t.indices) {
                    t[i] = (t[i].toInt() xor u[i].toInt()).toByte()
                }
            }
            val take = minOf(hashBytes, keyBytes - offset)
            t.copyInto(result, offset, 0, take)
            t.fill(0)
            u.fill(0)
            offset += take
            block++
        }
        return result
    } finally {
        passwordBytes.fill(0)
    }
}

private fun utf8Bytes(chars: CharArray): ByteArray {
    val buffer = StandardCharsets.UTF_8.encode(CharBuffer.wrap(chars))
    val bytes = ByteArray(buffer.remaining())
    buffer.get(bytes)
    if (buffer.hasArray()) buffer.array().fill(0)
    return bytes
}

/**
 * Sanitasi nama akun untuk ekspor: karakter kontrol dan
 * surrogate tak berpasangan dibuang, dipotong 200 code point
 * (tidak pernah membelah pasangan surrogate), hasil kosong /
 * hanya spasi menjadi "Account".
 */
internal fun sanitizeSessionAccountName(accountName: String): String {
    val out = StringBuilder()
    var codePoints = 0
    var index = 0
    while (index < accountName.length &&
        codePoints < EXPORT_ACCOUNT_NAME_LENGTH
    ) {
        val codePoint = Character.codePointAt(accountName, index)
        index += Character.charCount(codePoint)
        if (Character.isISOControl(codePoint) ||
            codePoint in 0xD800..0xDFFF
        ) {
            continue
        }
        out.appendCodePoint(codePoint)
        codePoints++
    }
    return out.toString().ifBlank { "Account" }
}

private fun checkedAccountName(accountName: String) {
    // Impor ketat: kosong, >256 code point, kontrol, atau
    // surrogate tak berpasangan ditolak (bukan disanitasi
    // diam-diam).
    var codePoints = 0
    var index = 0
    while (index < accountName.length) {
        val codePoint = Character.codePointAt(accountName, index)
        index += Character.charCount(codePoint)
        if (Character.isISOControl(codePoint) ||
            codePoint in 0xD800..0xDFFF
        ) {
            throw invalidFile()
        }
        codePoints++
    }
    if (accountName.isBlank() ||
        codePoints > MAX_ACCOUNT_NAME_LENGTH
    ) {
        throw invalidFile()
    }
}

/**
 * Bentuk cookie file sesi, selaras validasi kanonik desktop
 * (batas kanonik bersama, sisi ketat menang): nama <=128,
 * nilai <=8192 byte tanpa whitespace/spasi, path <=1024
 * byte, label domain hostname biasa, SameSite=None wajib
 * Secure, awalan __Secure-/__Host- wajib Secure (__Host-
 * juga path / dan bukan cookie domain). Ketat tanpa
 * pengecualian: tidak ada trim/bawaan/domain-titik, dan
 * Secure TIDAK pernah dinormalkan menyala — cookie yang
 * melanggar ditolak (impor) atau dibuang (gabungan ekspor),
 * tidak diubah diam-diam.
 */
private fun checkedSessionCookie(
    cookie: ImportedCookie
): ImportedCookie {
    val lowerName = cookie.name.lowercase()
    val needsSecure = cookie.sameSite == "none" ||
        lowerName.startsWith("__secure-") ||
        lowerName.startsWith("__host-")
    val checked = try {
        checkedCookie(
            cookie.name, cookie.value, cookie.domain, cookie.path,
            cookie.secure, cookie.httpOnly,
            cookie.sameSite, cookie.expiresUnix,
            hostOnly = cookie.hostOnly,
            strict = true
        )
    } catch (e: CookieImportException) {
        throw invalidFile()
    }
    val labelsOk = checked.domain.split('.').all { label ->
        label.isNotEmpty() && label.length <= 63 &&
            !label.startsWith('-') && !label.endsWith('-') &&
            label.all {
                (it.isLetterOrDigit() && it.code < 128) || it == '-'
            }
    }
    // Surrogate tak berpasangan di field mana pun ditolak
    // (serde_json desktop menolak escape-nya; UTF-8 tidak
    // bisa membawanya utuh).
    val hasLoneSurrogate = listOf(
        checked.name, checked.value,
        checked.domain, checked.path
    ).any { field ->
        var index = 0
        var lone = false
        while (index < field.length && !lone) {
            val codePoint = Character.codePointAt(field, index)
            if (codePoint in 0xD800..0xDFFF) lone = true
            index += Character.charCount(codePoint)
        }
        lone
    }
    if (hasLoneSurrogate ||
        checked.name.length > MAX_SESSION_COOKIE_NAME ||
        checked.value.toByteArray(StandardCharsets.UTF_8).size >
            MAX_SESSION_COOKIE_VALUE_BYTES ||
        checked.path.toByteArray(StandardCharsets.UTF_8).size >
            MAX_SESSION_COOKIE_PATH_BYTES ||
        checked.domain.length > 253 || !labelsOk ||
        (needsSecure && !checked.secure) ||
        (lowerName.startsWith("__host-") &&
            (checked.path != "/" || checked.hostOnly == false))
    ) {
        throw invalidFile()
    }
    return checked
}

/** Validasi ulang + tolak duplikat nama/domain/path. */
private fun checkedSessionCookies(
    cookies: List<ImportedCookie>
): List<ImportedCookie> {
    if (cookies.size > MAX_SESSION_COOKIES) throw invalidFile()
    val seen = mutableSetOf<List<Any>>()
    return cookies.map { cookie ->
        val checked = checkedSessionCookie(cookie)
        if (!seen.add(
                sessionCookieKey(checked)
            )
        ) {
            throw invalidFile()
        }
        checked
    }
}

internal fun parseSessionPayload(
    text: String,
    nowUnixSeconds: Long
): SessionPayload {
    val payload = parseJsonObjectStrict(text)
    if (payload.keysSet() != setOf(
            "app", "kind", "version", "exportedAt",
            "accountName", "cookies"
        ) ||
        payload.opt("app") != "muse-deck" ||
        payload.opt("kind") != "account-session" ||
        integralValue(payload.opt("version")) != 1L
    ) {
        throw invalidFile()
    }
    val exportedAt = integralValue(payload.opt("exportedAt"))
        ?: throw invalidFile()
    // exportedAt wajib bilangan bulat persis > 0 (integralValue
    // menolak 1.5/"1"/1e9) dan tidak jauh di masa depan.
    if (exportedAt <= 0 ||
        exportedAt > nowUnixSeconds + 7 * 24 * 3600
    ) {
        throw invalidFile()
    }
    val accountName = payload.opt("accountName") as? String
        ?: throw invalidFile()
    checkedAccountName(accountName)
    val cookieArray = payload.opt("cookies") as? JSONArray
        ?: throw invalidFile()
    if (cookieArray.length() == 0 ||
        cookieArray.length() > MAX_SESSION_COOKIES
    ) {
        throw invalidFile()
    }
    val cookies = mutableListOf<ImportedCookie>()
    for (i in 0 until cookieArray.length()) {
        val obj = cookieArray.optJSONObject(i) ?: throw invalidFile()
        // hostOnly satu-satunya field opsional; kunci lain di
        // luar daftar (atau yang wajib hilang) ditolak.
        val requiredKeys = setOf(
            "name", "value", "domain", "path", "secure",
            "httpOnly", "sameSite", "expiresUnix"
        )
        val keys = obj.keysSet()
        if (!keys.containsAll(requiredKeys) ||
            keys - requiredKeys - "hostOnly" != emptySet<String>()
        ) {
            throw invalidFile()
        }
        val name = obj.opt("name") as? String ?: throw invalidFile()
        val value = obj.opt("value") as? String ?: throw invalidFile()
        // Domain wajib eksplisit di file sesi (tidak ada bawaan
        // diam-diam); checkedCookie menolak selain muse.ai.
        val domain = obj.opt("domain") as? String ?: throw invalidFile()
        if (domain.isBlank() ||
            domain.any { it.isWhitespace() || it.isISOControl() }
        ) {
            throw invalidFile()
        }
        val path = obj.opt("path") as? String ?: throw invalidFile()
        val secure = obj.opt("secure") as? Boolean ?: throw invalidFile()
        val httpOnly = obj.opt("httpOnly") as? Boolean
            ?: throw invalidFile()
        val sameSite = when (val raw = obj.opt("sameSite")) {
            JSONObject.NULL -> null
            is String -> raw.takeIf { it in COOKIE_SAME_SITE_VALUES }
                ?: throw invalidFile()
            else -> throw invalidFile()
        }
        val expiresUnix = when (val raw = obj.opt("expiresUnix")) {
            JSONObject.NULL -> null
            else -> integralValue(raw) ?: throw invalidFile()
        }
        val hostOnly = when (val raw = obj.opt("hostOnly")) {
            null -> null
            is Boolean -> raw
            else -> throw invalidFile()
        }
        cookies.add(
            ImportedCookie(
                name, value, domain, path,
                secure, httpOnly, sameSite, expiresUnix, hostOnly
            )
        )
    }
    val checked = checkedSessionCookies(cookies)
    val live = checked.filter { cookie ->
        cookie.expiresUnix == null ||
            cookie.expiresUnix > nowUnixSeconds
    }
    if (live.isEmpty()) {
        throw sessionError(
            SessionTransferError.NO_VALID_COOKIES,
            "Semua cookie di file sesi sudah kedaluwarsa."
        )
    }
    return SessionPayload(
        accountName = accountName,
        exportedAtUnix = exportedAt,
        cookies = live,
        droppedExpired = checked.size - live.size
    )
}

private fun JSONObject.keysSet(): Set<String> {
    val keys = mutableSetOf<String>()
    val iterator = keys()
    while (iterator.hasNext()) keys.add(iterator.next())
    return keys
}

/** Angka JSON yang benar-benar bilangan bulat (bukan 1.5/"1"). */
private fun integralValue(raw: Any?): Long? {
    if (raw !is Number) return null
    val text = raw.toString()
    if (!text.matches(Regex("-?\\d+"))) return null
    return text.toLongOrNull()
}

/**
 * Parse objek JSON ketat: org.json saja terlalu longgar
 * (menerima kunci tak ter-quote, sampah sesudah nilai, dan
 * kunci duplikat yang terakhir-menang). Pemindai kecil ini
 * memvalidasi tata bahasa JSON persis untuk seluruh teks —
 * satu nilai objek, tanpa sampah ekor, tanpa kunci duplikat
 * di level mana pun, string/angka/literal sah, kedalaman
 * terbatas — baru org.json membangun objeknya.
 */
private fun parseJsonObjectStrict(text: String): JSONObject {
    StrictJsonScanner(text).scanDocument()
    return try {
        JSONObject(text)
    } catch (e: Exception) {
        throw invalidFile()
    }
}

private class StrictJsonScanner(private val text: String) {
    private var pos = 0

    fun scanDocument() {
        skipWhitespace()
        if (peek() != '{') throw invalidFile()
        scanValue(0)
        skipWhitespace()
        // Sampah sesudah objek (trailing garbage) ditolak.
        if (pos != text.length) throw invalidFile()
    }

    private fun peek(): Char? = text.getOrNull(pos)

    private fun skipWhitespace() {
        while (pos < text.length &&
            text[pos] in charArrayOf(' ', '\t', '\n', '\r')
        ) {
            pos++
        }
    }

    private fun expect(char: Char) {
        if (peek() != char) throw invalidFile()
        pos++
    }

    private fun scanValue(depth: Int) {
        if (depth > 32) throw invalidFile()
        skipWhitespace()
        when (peek()) {
            '{' -> scanObject(depth)
            '[' -> scanArray(depth)
            '"' -> scanString()
            't' -> scanLiteral("true")
            'f' -> scanLiteral("false")
            'n' -> scanLiteral("null")
            '-', in '0'..'9' -> scanNumber()
            else -> throw invalidFile()
        }
    }

    private fun scanObject(depth: Int) {
        expect('{')
        skipWhitespace()
        val keys = mutableSetOf<String>()
        if (peek() == '}') {
            pos++
            return
        }
        while (true) {
            skipWhitespace()
            if (peek() != '"') throw invalidFile()
            val key = scanString()
            // Kunci duplikat ditolak, termasuk yang sama sesudah
            // escape di-decode ("a" vs "\u0061").
            if (!keys.add(key)) throw invalidFile()
            skipWhitespace()
            expect(':')
            scanValue(depth + 1)
            skipWhitespace()
            when (peek()) {
                ',' -> pos++
                '}' -> {
                    pos++
                    return
                }
                else -> throw invalidFile()
            }
        }
    }

    private fun scanArray(depth: Int) {
        expect('[')
        skipWhitespace()
        if (peek() == ']') {
            pos++
            return
        }
        while (true) {
            scanValue(depth + 1)
            skipWhitespace()
            when (peek()) {
                ',' -> pos++
                ']' -> {
                    pos++
                    return
                }
                else -> throw invalidFile()
            }
        }
    }

    /** String JSON sah; mengembalikan isi ter-decode. */
    private fun scanString(): String {
        expect('"')
        val out = StringBuilder()
        while (true) {
            val char = peek() ?: throw invalidFile()
            when {
                char == '"' -> {
                    pos++
                    return out.toString()
                }
                char == '\\' -> {
                    pos++
                    when (val esc = peek() ?: throw invalidFile()) {
                        '"', '\\', '/' -> out.append(esc)
                        'b' -> out.append('\b')
                        'f' -> out.append('\u000C')
                        'n' -> out.append('\n')
                        'r' -> out.append('\r')
                        't' -> out.append('\t')
                        'u' -> {
                            val hex = text.substring(
                                pos + 1,
                                minOf(pos + 5, text.length)
                            )
                            if (hex.length != 4 ||
                                !hex.all {
                                    it in '0'..'9' ||
                                        it in 'a'..'f' ||
                                        it in 'A'..'F'
                                }
                            ) {
                                throw invalidFile()
                            }
                            out.append(hex.toInt(16).toChar())
                            pos += 4
                        }
                        else -> throw invalidFile()
                    }
                    pos++
                }
                char.code < 0x20 -> throw invalidFile()
                else -> {
                    out.append(char)
                    pos++
                }
            }
        }
    }

    private fun scanLiteral(literal: String) {
        if (!text.startsWith(literal, pos)) throw invalidFile()
        pos += literal.length
    }

    private fun scanNumber() {
        if (peek() == '-') pos++
        when (peek()) {
            '0' -> pos++
            in '1'..'9' -> {
                while (peek()?.isDigit() == true) pos++
            }
            else -> throw invalidFile()
        }
        if (peek() == '.') {
            pos++
            if (peek()?.isDigit() != true) throw invalidFile()
            while (peek()?.isDigit() == true) pos++
        }
        if (peek() == 'e' || peek() == 'E') {
            pos++
            if (peek() == '+' || peek() == '-') pos++
            if (peek()?.isDigit() != true) throw invalidFile()
            while (peek()?.isDigit() == true) pos++
        }
    }
}

private fun decodeUtf8Strict(bytes: ByteArray): String = try {
    StandardCharsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes)).toString()
} catch (e: Exception) {
    throw invalidFile()
}

/** Base64 standar kanonik saja (tanpa spasi/varian URL-safe). */
private fun decodeBase64Strict(text: String): ByteArray {
    if (text.isEmpty() || text.length % 4 != 0 ||
        !text.matches(Regex("[A-Za-z0-9+/]+={0,2}"))
    ) {
        throw invalidFile()
    }
    val decoded = try {
        Base64.getDecoder().decode(text)
    } catch (e: IllegalArgumentException) {
        throw invalidFile()
    }
    if (Base64.getEncoder().encodeToString(decoded) != text) {
        throw invalidFile()
    }
    return decoded
}

/**
 * Cookie hidup dari header CookieManager satu profil akun.
 * [queries] adalah pasangan (host yang ditanya, header
 * `nama=nilai; nama2=nilai2` untuk URL host itu, mis.
 * muse.ai/, muse.ai/chat, www.muse.ai/, api.muse.ai/).
 *
 * Kejujuran atribut: CookieManager hanya memberi pasangan
 * nama=nilai, TANPA atribut. Cookie hidup karena itu dicatat
 * apa adanya sebatas yang diketahui: domain = host yang
 * ditanya, hostOnly = true, path = "/" (path aslinya tidak
 * diketahui — cookie ber-path sempit bisa tercatat lebih
 * lebar, dan yang tidak terlihat dari URL yang ditanya bisa
 * terlewat), Secure/HttpOnly/SameSite=Lax/tanpa masa berlaku
 * adalah perkiraan aman. Dialog ekspor wajib menyatakan
 * perkiraan ini; cookie tersimpan dengan atribut asli
 * menang atas perkiraan ini saat digabung
 * ([mergeSessionCookies]).
 *
 * Dedupe per nama+domain+path (bukan nama saja): nama yang
 * sama di host berbeda adalah entri berbeda; pasangan rusak
 * / nilai berspasi dilewati; yang pertama menang per kunci.
 */
fun liveSessionCookies(
    queries: List<Pair<String, String?>>
): List<ImportedCookie> {
    val byKey = LinkedHashMap<List<Any>,
        ImportedCookie>()
    for ((host, header) in queries) {
        if (header.isNullOrBlank()) continue
        for (part in header.split(';')) {
            val piece = part.trim()
            val eq = piece.indexOf('=')
            if (eq <= 0) continue
            val name = piece.substring(0, eq).trim()
            if (name.lowercase() in setOf(
                    "domain", "path", "expires", "max-age", "secure",
                    "httponly", "samesite", "partitioned"
                )
            ) {
                continue
            }
            val cookie = try {
                checkedSessionCookie(
                    ImportedCookie(
                        name, piece.substring(eq + 1).trim(),
                        host, "/",
                        secure = true, httpOnly = true,
                        sameSite = "lax", expiresUnix = null,
                        hostOnly = true
                    )
                )
            } catch (e: SessionTransferException) {
                continue
            }
            byKey.putIfAbsent(
                sessionCookieKey(cookie),
                cookie
            )
        }
    }
    return byKey.values.toList()
}

/**
 * Jar identity: name+domain+path+effective hostOnly. A
 * host-only cookie and a domain cookie with the same
 * name/domain/path coexist in a real jar (desktop
 * dedupe_key parity); deduping without hostOnly silently
 * dropped one of them.
 */
internal fun sessionCookieKey(
    cookie: ImportedCookie
): List<Any> = listOf(
    cookie.name, cookie.domain, cookie.path,
    cookie.hostOnly
        ?: cookie.name.lowercase().startsWith("__host-")
)

/**
 * Gabungan untuk ekspor. Cookie TERSIMPAN didahulukan untuk
 * atribut (atribut aslinya nyata); cookie hidup hanya
 * memperbarui NILAI cookie tersimpan yang cocok
 * nama+domain+path, atau — karena cookie domain .muse.ai
 * terlihat juga dari www/api — nama sama dengan host hidup
 * sama/subdomain dari domain tersimpan (bukan cookie
 * host-only tersimpan, dan tidak menimpa nilai yang sudah
 * diperbarui cookie hidup lain dengan nilai berbeda).
 * Cookie hidup yang tidak cocok ditambahkan apa adanya
 * (hostOnly pada host yang ditanya). Cookie tersimpan
 * kedaluwarsa / bukan muse.ai / tidak memenuhi bentuk file
 * sesi (termasuk SameSite=None atau __Secure-/__Host- tanpa
 * Secure — tidak dinormalkan) dibuang. Cookie hidup di atas
 * batas kanonik [MAX_SESSION_COOKIES] adalah ERROR
 * ([SessionTransferError.TOO_MANY_COOKIES]), bukan dipotong
 * diam-diam; cookie tersimpan hanya mengisi slot tersisa.
 */
fun mergeSessionCookies(
    live: List<ImportedCookie>,
    stored: List<ImportedCookie>,
    nowUnixSeconds: Long = System.currentTimeMillis() / 1000
): List<ImportedCookie> {
    val merged = LinkedHashMap<List<Any>,
        ImportedCookie>()
    for (cookie in stored) {
        if (cookie.expiresUnix != null &&
            cookie.expiresUnix <= nowUnixSeconds
        ) {
            continue
        }
        val checked = try {
            checkedSessionCookie(cookie)
        } catch (e: SessionTransferException) {
            continue
        }
        merged.putIfAbsent(
            sessionCookieKey(checked),
            checked
        )
    }
    val checkedLive = live.mapNotNull { cookie ->
        try {
            checkedSessionCookie(cookie)
        } catch (e: SessionTransferException) {
            null
        }
    }
    if (checkedLive.size > MAX_SESSION_COOKIES) {
        throw sessionError(
            SessionTransferError.TOO_MANY_COOKIES,
            "Terlalu banyak cookie sesi hidup untuk satu file sesi."
        )
    }
    // Kunci tersimpan yang nilainya sudah diperbarui cookie
    // hidup, supaya cookie hidup host lain dengan nilai
    // berbeda tidak menimpa hasil yang sudah cocok.
    val updatedKeys = mutableSetOf<List<Any>>()
    val unmatched = mutableListOf<ImportedCookie>()
    val consumed = mutableSetOf<Int>()
    // Cocok persis nama+domain+path dulu, baru domain-ish,
    // supaya nilai host persis tidak kalah oleh host tetangga.
    for (pass in 0..1) {
        for ((index, cookie) in checkedLive.withIndex()) {
            if (index in consumed) continue
            val exactKey =
                sessionCookieKey(cookie)
            val targetKey = if (pass == 0) {
                exactKey.takeIf { merged.containsKey(it) }
            } else {
                merged.entries.firstOrNull { (key, storedCookie) ->
                    key !in updatedKeys &&
                        storedCookie.name == cookie.name &&
                        storedCookie.hostOnly != true &&
                        (cookie.domain == storedCookie.domain ||
                            cookie.domain.endsWith(
                                "." + storedCookie.domain
                            ))
                }?.key
            }
            if (targetKey == null) {
                if (pass == 1) {
                    unmatched.add(cookie)
                    consumed.add(index)
                }
                continue
            }
            val existing = merged.getValue(targetKey)
            if (targetKey in updatedKeys &&
                existing.value != cookie.value
            ) {
                if (pass == 1) {
                    unmatched.add(cookie)
                    consumed.add(index)
                }
                continue
            }
            // Atribut tersimpan menang; hanya nilai yang hidup.
            merged[targetKey] = existing.copy(value = cookie.value)
            updatedKeys.add(targetKey)
            consumed.add(index)
        }
    }
    // Cookie hidup (yang cocok + yang baru) tidak pernah
    // dipotong: jumlahnya <= batas di atas. Cookie tersimpan
    // yang tidak cocok hanya mengisi slot yang tersisa.
    val result = LinkedHashMap<List<Any>,
        ImportedCookie>()
    for ((key, cookie) in merged) {
        if (key in updatedKeys) result[key] = cookie
    }
    for (cookie in unmatched) {
        result.putIfAbsent(
            sessionCookieKey(cookie), cookie
        )
    }
    for ((key, cookie) in merged) {
        if (result.size >= MAX_SESSION_COOKIES) break
        result.putIfAbsent(key, cookie)
    }
    return result.values.toList()
}

/**
 * Nama file usulan ekspor: generik, tanpa nama/slug akun —
 * nama file tidak boleh membocorkan akun mana isinya.
 */
fun sessionExportFileName(): String = "muse-deck-session.json"
