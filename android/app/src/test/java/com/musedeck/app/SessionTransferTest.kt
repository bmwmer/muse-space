package com.musedeck.app

import java.nio.charset.StandardCharsets
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionTransferTest {

    private val password = "kata-sandi-panjang".toCharArray()
    private val now = 1_800_000_000L

    private fun sampleCookies() = listOf(
        ImportedCookie(
            "sesi", "abc123", "muse.ai", "/",
            secure = true, httpOnly = true,
            sameSite = "lax", expiresUnix = now + 86_400
        ),
        ImportedCookie(
            "tema", "gelap", "www.muse.ai", "/chat",
            secure = false, httpOnly = false,
            sameSite = null, expiresUnix = null
        )
    )

    private fun hex(bytes: ByteArray): String =
        bytes.joinToString("") { "%02x".format(it) }

    @Test
    fun `pbkdf2 hmac sha256 vektor dikenal`() {
        // Vektor PBKDF2-HMAC-SHA256 (password/salt, dkLen 32).
        assertEquals(
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc3548" +
                "0805987cb70be17b",
            hex(
                pbkdf2HmacSha256(
                    "password".toCharArray(),
                    "salt".toByteArray(StandardCharsets.UTF_8), 1
                )
            )
        )
        assertEquals(
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251df" +
                "d6e2d85a95474c43",
            hex(
                pbkdf2HmacSha256(
                    "password".toCharArray(),
                    "salt".toByteArray(StandardCharsets.UTF_8), 2
                )
            )
        )
        assertEquals(
            "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11" +
                "a4963873aa98134a",
            hex(
                pbkdf2HmacSha256(
                    "password".toCharArray(),
                    "salt".toByteArray(StandardCharsets.UTF_8), 4096
                )
            )
        )
    }

    @Test
    fun `ekspor impor bolak-balik format persis`() {
        val file = encryptSessionFile(
            "Akun Utama", sampleCookies(), password,
            exportedAtUnix = now
        )
        val header = JSONObject(file)
        assertEquals(
            setOf(
                "magic", "version", "kdf", "iterations",
                "salt", "nonce", "ciphertext"
            ),
            header.keys().asSequence().toSet()
        )
        assertEquals("muse-deck-session", header.getString("magic"))
        assertEquals(1, header.getInt("version"))
        assertEquals("pbkdf2-hmac-sha256", header.getString("kdf"))
        assertEquals(600_000, header.getInt("iterations"))
        assertEquals(
            16,
            Base64.getDecoder().decode(header.getString("salt")).size
        )
        assertEquals(
            12,
            Base64.getDecoder().decode(header.getString("nonce")).size
        )
        // Nilai cookie tidak tampil di file terenkripsi.
        assertTrue(!file.contains("abc123"))

        val payload = decryptSessionFile(
            file.toByteArray(StandardCharsets.UTF_8), password, now
        )
        assertEquals("Akun Utama", payload.accountName)
        assertEquals(now, payload.exportedAtUnix)
        assertEquals(sampleCookies(), payload.cookies)
        assertEquals(0, payload.droppedExpired)
    }

    @Test
    fun `kata sandi salah dan file diutak-atik ditolak bersih`() {
        val file = encryptSessionFile(
            "Akun", sampleCookies(), password, exportedAtUnix = now
        )
        val wrong = assertThrows(SessionTransferException::class.java) {
            decryptSessionFile(
                file.toByteArray(StandardCharsets.UTF_8),
                "kata-sandi-lainnya".toCharArray(), now
            )
        }
        assertEquals(
            SessionTransferError.WRONG_PASSWORD_OR_DAMAGED, wrong.error
        )

        // Ciphertext diubah satu karakter (tetap base64 sah).
        val header = JSONObject(file)
        val ciphertext = header.getString("ciphertext")
        val flipped = (if (ciphertext[0] == 'A') 'B' else 'A') +
            ciphertext.substring(1)
        header.put("ciphertext", flipped)
        val tampered = assertThrows(SessionTransferException::class.java) {
            decryptSessionFile(
                header.toString().toByteArray(StandardCharsets.UTF_8),
                password, now
            )
        }
        assertEquals(
            SessionTransferError.WRONG_PASSWORD_OR_DAMAGED, tampered.error
        )

        // Header iterations diubah: AAD tidak cocok lagi.
        val header2 = JSONObject(file)
        header2.put("iterations", 600_001)
        val tampered2 = assertThrows(SessionTransferException::class.java) {
            decryptSessionFile(
                header2.toString().toByteArray(StandardCharsets.UTF_8),
                password, now
            )
        }
        assertEquals(
            SessionTransferError.WRONG_PASSWORD_OR_DAMAGED, tampered2.error
        )
    }

    @Test
    fun `header tidak valid ditolak`() {
        val file = encryptSessionFile(
            "Akun", sampleCookies(), password, exportedAtUnix = now
        )
        fun expectInvalid(mutate: (JSONObject) -> Unit) {
            val header = JSONObject(file)
            mutate(header)
            val e = assertThrows(SessionTransferException::class.java) {
                decryptSessionFile(
                    header.toString()
                        .toByteArray(StandardCharsets.UTF_8),
                    password, now
                )
            }
            assertEquals(SessionTransferError.INVALID_FILE, e.error)
        }
        expectInvalid { it.put("magic", "lain") }
        expectInvalid { it.put("version", 2) }
        expectInvalid { it.put("kdf", "argon2") }
        expectInvalid { it.put("iterations", 599_999) }
        expectInvalid { it.put("iterations", 2_000_001) }
        expectInvalid { it.put("iterations", "600000") }
        expectInvalid { it.put("extra", true) }
        expectInvalid { it.remove("salt") }
        // Salt 8 byte, bukan 16.
        expectInvalid {
            it.put(
                "salt",
                Base64.getEncoder().encodeToString(ByteArray(8))
            )
        }
        // Nonce 16 byte, bukan 12.
        expectInvalid {
            it.put(
                "nonce",
                Base64.getEncoder().encodeToString(ByteArray(16))
            )
        }
        // Base64 tidak kanonik (padding hilang).
        expectInvalid {
            it.put("salt", it.getString("salt").trimEnd('='))
        }
        // Bukan JSON / bukan UTF-8 / kosong.
        for (bad in listOf(
            "bukan json".toByteArray(StandardCharsets.UTF_8),
            byteArrayOf(0xC3.toByte(), 0x28),
            ByteArray(0)
        )) {
            val e = assertThrows(SessionTransferException::class.java) {
                decryptSessionFile(bad, password, now)
            }
            assertEquals(SessionTransferError.INVALID_FILE, e.error)
        }
    }

    @Test
    fun `kata sandi pendek dan file raksasa ditolak`() {
        val short = assertThrows(SessionTransferException::class.java) {
            encryptSessionFile(
                "Akun", sampleCookies(), "pendek".toCharArray(),
                exportedAtUnix = now
            )
        }
        assertEquals(
            SessionTransferError.PASSWORD_TOO_SHORT, short.error
        )
        val big = assertThrows(SessionTransferException::class.java) {
            decryptSessionFile(
                ByteArray(MAX_SESSION_FILE_BYTES + 1), password, now
            )
        }
        assertEquals(SessionTransferError.FILE_TOO_LARGE, big.error)
        val empty = assertThrows(SessionTransferException::class.java) {
            encryptSessionFile(
                "Akun", emptyList(), password, exportedAtUnix = now
            )
        }
        assertEquals(
            SessionTransferError.NO_VALID_COOKIES, empty.error
        )
    }

    /** Bangun file sesi manual (format bersama) untuk payload uji. */
    private fun craftFile(
        payloadJson: String,
        // Pemisah AAD format bersama desktop: NUL + spasi.
        aadSeparator: String = "\u0000 "
    ): ByteArray {
        val salt = ByteArray(16) { it.toByte() }
        val nonce = ByteArray(12) { (it + 1).toByte() }
        val iterations = 600_000
        val saltB64 = Base64.getEncoder().encodeToString(salt)
        val nonceB64 = Base64.getEncoder().encodeToString(nonce)
        val aad = listOf(
            "muse-deck-session", "1", "pbkdf2-hmac-sha256",
            iterations.toString(), saltB64, nonceB64
        ).joinToString(aadSeparator)
            .toByteArray(StandardCharsets.UTF_8)
        val key = pbkdf2HmacSha256(password, salt, iterations)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.ENCRYPT_MODE,
            SecretKeySpec(key, "AES"),
            GCMParameterSpec(128, nonce)
        )
        cipher.updateAAD(aad)
        val ciphertext = cipher.doFinal(
            payloadJson.toByteArray(StandardCharsets.UTF_8)
        )
        key.fill(0)
        return JSONObject()
            .put("magic", "muse-deck-session")
            .put("version", 1)
            .put("kdf", "pbkdf2-hmac-sha256")
            .put("iterations", iterations)
            .put("salt", saltB64)
            .put("nonce", nonceB64)
            .put(
                "ciphertext",
                Base64.getEncoder().encodeToString(ciphertext)
            )
            .toString()
            .toByteArray(StandardCharsets.UTF_8)
    }

    private fun payloadJson(cookiesJson: String): String =
        """{"app":"muse-deck","kind":"account-session","version":1,""" +
            """"exportedAt":$now,"accountName":"Akun",""" +
            """"cookies":[$cookiesJson]}"""

    private fun cookieJson(
        name: String = "sesi",
        domain: String = "muse.ai",
        sameSite: String = "\"lax\"",
        expiresUnix: String = "null"
    ): String =
        """{"name":"$name","value":"abc","domain":"$domain",""" +
            """"path":"/","secure":true,"httpOnly":true,""" +
            """"sameSite":$sameSite,"expiresUnix":$expiresUnix}"""

    @Test
    fun `payload manual format bersama terbaca`() {
        val payload = decryptSessionFile(
            craftFile(payloadJson(cookieJson())), password, now
        )
        assertEquals(1, payload.cookies.size)
        assertEquals("sesi", payload.cookies[0].name)
        // Varian pemisah AAD NUL saja juga diterima saat membaca
        // (ekspor selalu NUL + spasi, persis desktop).
        val unspaced = decryptSessionFile(
            craftFile(payloadJson(cookieJson()), aadSeparator = "\u0000"),
            password, now
        )
        assertEquals(1, unspaced.cookies.size)
    }

    @Test
    fun `cookie kedaluwarsa dibuang semua kedaluwarsa ditolak`() {
        val mixed = decryptSessionFile(
            craftFile(
                payloadJson(
                    cookieJson(
                        name = "lama",
                        expiresUnix = (now - 10).toString()
                    ) + "," + cookieJson(name = "baru")
                )
            ),
            password, now
        )
        assertEquals(listOf("baru"), mixed.cookies.map { it.name })
        assertEquals(1, mixed.droppedExpired)

        val allExpired = assertThrows(
            SessionTransferException::class.java
        ) {
            decryptSessionFile(
                craftFile(
                    payloadJson(
                        cookieJson(
                            expiresUnix = (now - 10).toString()
                        )
                    )
                ),
                password, now
            )
        }
        assertEquals(
            SessionTransferError.NO_VALID_COOKIES, allExpired.error
        )
    }

    @Test
    fun `payload cookie tidak valid ditolak`() {
        fun expectInvalid(payload: String) {
            val e = assertThrows(SessionTransferException::class.java) {
                decryptSessionFile(craftFile(payload), password, now)
            }
            assertEquals(SessionTransferError.INVALID_FILE, e.error)
        }
        // Domain luar muse.ai.
        expectInvalid(payloadJson(cookieJson(domain = "evil.com")))
        expectInvalid(
            payloadJson(cookieJson(domain = "muse.ai.evil.com"))
        )
        // Duplikat nama/domain/path.
        expectInvalid(
            payloadJson(cookieJson() + "," + cookieJson())
        )
        // SameSite harus persis huruf kecil yang dikenal.
        expectInvalid(payloadJson(cookieJson(sameSite = "\"Lax\"")))
        expectInvalid(payloadJson(cookieJson(sameSite = "\"kadang\"")))
        // App/kind salah.
        expectInvalid(
            payloadJson(cookieJson()).replace(
                "\"app\":\"muse-deck\"", "\"app\":\"lain\""
            )
        )
        // Cookie kosong.
        expectInvalid(payloadJson(""))
    }

    @Test
    fun `cookie hidup dari header profil`() {
        val live = liveSessionCookies(
            listOf(
                "muse.ai" to "sesi=abc123; tema=gelap",
                "muse.ai" to "sesi=baru; lain=xyz",
                "www.muse.ai" to "sesi=www-nilai; tema=terang",
                "api.muse.ai" to null,
                "muse.ai" to "rusak; =tanpa-nama; Domain=muse.ai; " +
                    "spasi=nilai ada spasi"
            )
        )
        // Dedupe nama+domain+path, bukan nama saja: sesi di
        // muse.ai dan www.muse.ai adalah entri berbeda, yang
        // pertama menang per kunci, nilai berspasi dibuang.
        assertEquals(
            listOf(
                "sesi@muse.ai", "tema@muse.ai", "lain@muse.ai",
                "sesi@www.muse.ai", "tema@www.muse.ai"
            ),
            live.map { "${it.name}@${it.domain}" }
        )
        assertEquals("abc123", live[0].value)
        assertEquals("/", live[0].path)
        // Atribut hidup adalah perkiraan yang dinyatakan:
        // host yang ditanya, hostOnly, path /.
        assertEquals(true, live[0].hostOnly)
        assertTrue(live[0].secure)
        assertTrue(live[0].httpOnly)
        assertEquals("lax", live[0].sameSite)
        assertEquals(null, live[0].expiresUnix)
    }

    @Test
    fun `gabungan ekspor atribut tersimpan menang nilai hidup`() {
        val live = listOf(
            // Cocok persis: hanya nilai yang diperbarui.
            ImportedCookie(
                "sesi", "hidup", "muse.ai", "/",
                hostOnly = true
            ),
            // Cookie domain tersimpan terlihat dari www:
            // nilai diperbarui, atribut tersimpan tetap.
            ImportedCookie(
                "tema", "terang", "www.muse.ai", "/",
                hostOnly = true
            ),
            // Tidak cocok: ditambahkan hostOnly host ditanya.
            ImportedCookie(
                "baru", "xyz", "api.muse.ai", "/",
                hostOnly = true
            )
        )
        val stored = listOf(
            ImportedCookie(
                "sesi", "lama", "muse.ai", "/",
                secure = true, httpOnly = false,
                sameSite = "strict", expiresUnix = now + 3600,
                hostOnly = false
            ),
            ImportedCookie(
                "tema", "gelap", "muse.ai", "/chat",
                secure = true, httpOnly = true,
                sameSite = "lax", expiresUnix = now + 3600,
                hostOnly = false
            ),
            ImportedCookie(
                "kedaluwarsa", "x", "muse.ai", "/",
                expiresUnix = now - 1
            ),
            ImportedCookie("asing", "x", "evil.com", "/"),
            // SameSite=None tanpa Secure tidak dinormalkan:
            // dibuang dari gabungan, bukan diubah diam-diam.
            ImportedCookie(
                "longgar", "x", "muse.ai", "/",
                secure = false, sameSite = "none"
            )
        )
        val merged = mergeSessionCookies(live, stored, now)
        assertEquals(
            listOf("sesi", "tema", "baru"), merged.map { it.name }
        )
        // Atribut tersimpan menang, nilai hidup.
        assertEquals("hidup", merged[0].value)
        assertEquals(false, merged[0].httpOnly)
        assertEquals("strict", merged[0].sameSite)
        assertEquals(now + 3600, merged[0].expiresUnix)
        assertEquals(false, merged[0].hostOnly)
        assertEquals("terang", merged[1].value)
        assertEquals("/chat", merged[1].path)
        assertEquals("muse.ai", merged[1].domain)
        assertEquals(true, merged[2].hostOnly)
        assertEquals("api.muse.ai", merged[2].domain)
    }

    @Test
    fun `cookie hidup di atas batas error tersimpan mengisi sisa`() {
        // 65 cookie hidup: error, bukan dipotong diam-diam.
        val live65 = (1..65).map {
            ImportedCookie(
                "c$it", "v$it", "muse.ai", "/", hostOnly = true
            )
        }
        val e = assertThrows(SessionTransferException::class.java) {
            mergeSessionCookies(live65, emptyList(), now)
        }
        assertEquals(SessionTransferError.TOO_MANY_COOKIES, e.error)
        // 60 hidup + 10 tersimpan tak cocok: tersimpan hanya
        // mengisi 4 slot tersisa sampai batas 64.
        val live60 = (1..60).map {
            ImportedCookie(
                "c$it", "v$it", "muse.ai", "/", hostOnly = true
            )
        }
        val stored = (1..10).map {
            ImportedCookie("s$it", "x$it", "muse.ai", "/")
        }
        val merged = mergeSessionCookies(live60, stored, now)
        assertEquals(64, merged.size)
        assertEquals(
            (1..60).map { "c$it" } + (1..4).map { "s$it" },
            merged.map { it.name }
        )
    }

    @Test
    fun `nama file ekspor generik tanpa slug akun`() {
        assertEquals("muse-deck-session.json", sessionExportFileName())
    }

    @Test
    fun `kata sandi dihitung code point unicode`() {
        // 6 emoji = 12 unit UTF-16 tapi 6 code point: terlalu
        // pendek (paritas desktop chars().count()).
        val short = assertThrows(SessionTransferException::class.java) {
            encryptSessionFile(
                "Akun", sampleCookies(),
                "😀😀😀😀😀😀".toCharArray(),
                exportedAtUnix = now
            )
        }
        assertEquals(
            SessionTransferError.PASSWORD_TOO_SHORT, short.error
        )
        // 600 emoji = 600 code point: tidak terlalu panjang
        // (gagalnya karena cookie kosong, bukan kata sandi,
        // dan tanpa menjalankan PBKDF2).
        val ok = assertThrows(SessionTransferException::class.java) {
            encryptSessionFile(
                "Akun", emptyList(),
                "😀".repeat(600).toCharArray(),
                exportedAtUnix = now
            )
        }
        assertEquals(SessionTransferError.NO_VALID_COOKIES, ok.error)
        // 1025 code point: terlalu panjang.
        val long = assertThrows(SessionTransferException::class.java) {
            encryptSessionFile(
                "Akun", sampleCookies(),
                "a".repeat(1025).toCharArray(),
                exportedAtUnix = now
            )
        }
        assertEquals(
            SessionTransferError.PASSWORD_TOO_LONG, long.error
        )
        assertEquals(
            12, sessionPasswordCodePointCount("😀".repeat(12))
        )
    }

    @Test
    fun `sanitasi nama akun ekspor`() {
        assertEquals("Account", sanitizeSessionAccountName(""))
        assertEquals("Account", sanitizeSessionAccountName("   "))
        assertEquals(
            "Account",
            sanitizeSessionAccountName("\u0001\u0002")
        )
        assertEquals(
            "Akun Utama",
            sanitizeSessionAccountName("Akun\u0000 Utama")
        )
        // Potong 200 code point tanpa membelah surrogate.
        val emoji = sanitizeSessionAccountName("😀".repeat(201))
        assertEquals(200, emoji.codePointCount(0, emoji.length))
        assertEquals("😀".repeat(200), emoji)
        // Surrogate tak berpasangan dibuang.
        assertEquals(
            "ab", sanitizeSessionAccountName("a\uD800b")
        )
    }

    @Test
    fun `payload ketat tanpa trim bawaan atau normalisasi`() {
        fun expectInvalid(payload: String) {
            val e = assertThrows(SessionTransferException::class.java) {
                parseSessionPayload(payload, now)
            }
            assertEquals(SessionTransferError.INVALID_FILE, e.error)
        }
        fun cookie(
            name: String = "sesi",
            value: String = "abc",
            domain: String = "muse.ai",
            path: String = "/",
            secure: Boolean = true,
            sameSite: String = "\"lax\"",
            extra: String = ""
        ): String =
            """{"name":"$name","value":"$value",""" +
                """"domain":"$domain","path":"$path",""" +
                """"secure":$secure,"httpOnly":true,""" +
                """"sameSite":$sameSite,"expiresUnix":null$extra}"""
        // Spasi di nilai ditolak.
        expectInvalid(payloadJson(cookie(value = "a b")))
        expectInvalid(payloadJson(cookie(value = " abc")))
        // Tanpa trim: nama/path/domain ber-spasi ditolak.
        expectInvalid(payloadJson(cookie(name = " sesi")))
        expectInvalid(payloadJson(cookie(path = " /")))
        expectInvalid(payloadJson(cookie(path = "")))
        expectInvalid(payloadJson(cookie(domain = " muse.ai")))
        // Domain titik / huruf besar tidak dinormalkan.
        expectInvalid(payloadJson(cookie(domain = ".muse.ai")))
        expectInvalid(payloadJson(cookie(domain = "MUSE.AI")))
        expectInvalid(payloadJson(cookie(domain = "muse.ai.")))
        // SameSite=None / __Secure- / __Host- tanpa Secure
        // ditolak, tidak dinormalkan menyala.
        expectInvalid(
            payloadJson(
                cookie(secure = false, sameSite = "\"none\"")
            )
        )
        expectInvalid(
            payloadJson(cookie(name = "__Secure-sesi", secure = false))
        )
        expectInvalid(
            payloadJson(cookie(name = "__Host-sesi", secure = false))
        )
        expectInvalid(
            payloadJson(cookie(name = "__Host-sesi", path = "/chat"))
        )
        // __Host- sebagai cookie domain ditolak.
        expectInvalid(
            payloadJson(
                cookie(
                    name = "__Host-sesi",
                    extra = ",\"hostOnly\":false"
                )
            )
        )
        // hostOnly bukan boolean / kunci asing ditolak.
        expectInvalid(
            payloadJson(cookie(extra = ",\"hostOnly\":\"ya\""))
        )
        expectInvalid(
            payloadJson(cookie(extra = ",\"asing\":true"))
        )
        // exportedAt wajib > 0 persis.
        expectInvalid(
            payloadJson(cookie()).replace(
                "\"exportedAt\":$now", "\"exportedAt\":0"
            )
        )
        expectInvalid(
            payloadJson(cookie()).replace(
                "\"exportedAt\":$now", "\"exportedAt\":$now.5"
            )
        )
        // Nama akun kontrol / kosong ditolak saat impor.
        expectInvalid(
            payloadJson(cookie()).replace(
                "\"accountName\":\"Akun\"",
                "\"accountName\":\"A\\u0001kun\""
            )
        )
        expectInvalid(
            payloadJson(cookie()).replace(
                "\"accountName\":\"Akun\"", "\"accountName\":\"\""
            )
        )
        // Surrogate tak berpasangan di nilai ditolak.
        expectInvalid(
            payloadJson(cookie()).replace(
                "\"value\":\"abc\"", "\"value\":\"a\\ud800b\""
            )
        )
        // hostOnly sah terbaca apa adanya.
        val hostOnly = parseSessionPayload(
            payloadJson(cookie(extra = ",\"hostOnly\":true")), now
        )
        assertEquals(true, hostOnly.cookies[0].hostOnly)
        val domainCookie = parseSessionPayload(
            payloadJson(cookie(extra = ",\"hostOnly\":false")), now
        )
        assertEquals(false, domainCookie.cookies[0].hostOnly)
        val legacy = parseSessionPayload(payloadJson(cookie()), now)
        assertEquals(null, legacy.cookies[0].hostOnly)
    }

    @Test
    fun `json kunci duplikat dan sampah ekor ditolak`() {
        // Payload: kunci duplikat (termasuk via escape) dan
        // sampah sesudah objek.
        for (bad in listOf(
            payloadJson(cookieJson()).replace(
                "\"app\":\"muse-deck\"",
                "\"app\":\"muse-deck\",\"app\":\"muse-deck\""
            ),
            payloadJson(cookieJson()).replace(
                "\"app\":\"muse-deck\"",
                "\"app\":\"muse-deck\",\"\\u0061pp\":\"muse-deck\""
            ),
            payloadJson(cookieJson()) + " sampah",
            payloadJson(cookieJson()) + "{}",
            "{app:\"muse-deck\"}"
        )) {
            val e = assertThrows(SessionTransferException::class.java) {
                parseSessionPayload(bad, now)
            }
            assertEquals(SessionTransferError.INVALID_FILE, e.error)
        }
        // Header file: duplikat/sampah ditolak sebelum PBKDF2.
        val file = encryptSessionFile(
            "Akun", sampleCookies(), password, exportedAtUnix = now
        )
        for (bad in listOf(
            file.replace(
                "\"magic\":\"muse-deck-session\"",
                "\"magic\":\"muse-deck-session\"," +
                    "\"magic\":\"muse-deck-session\""
            ),
            "$file sampah",
            "$file\n{}"
        )) {
            val e = assertThrows(SessionTransferException::class.java) {
                decryptSessionFile(
                    bad.toByteArray(StandardCharsets.UTF_8),
                    password, now
                )
            }
            assertEquals(SessionTransferError.INVALID_FILE, e.error)
        }
        assertFalse(file.contains("Akun"))
    }

    @Test
    fun `hostOnly bolak-balik file sesi`() {
        val cookies = listOf(
            ImportedCookie(
                "sesi", "abc", "www.muse.ai", "/",
                secure = true, httpOnly = true,
                sameSite = "lax", expiresUnix = null,
                hostOnly = true
            ),
            ImportedCookie(
                "tema", "gelap", "muse.ai", "/",
                secure = true, httpOnly = false,
                sameSite = null, expiresUnix = null,
                hostOnly = false
            )
        )
        val file = encryptSessionFile(
            "Akun", cookies, password, exportedAtUnix = now
        )
        val payload = decryptSessionFile(
            file.toByteArray(StandardCharsets.UTF_8), password, now
        )
        assertEquals(cookies, payload.cookies)
    }

    @Test
    fun `vektor jawaban dikenal implementasi independen`() {
        // Sama persis dengan vektor desktop
        // (session_file_known_answer_from_independent_impl di
        // src-tauri/src/cookie.rs, dibuat Node crypto): membuktikan
        // format bersama, bukan hanya bolak-balik sendiri.
        val text = "{\"magic\":\"muse-deck-session\",\"version\":1," +
            "\"kdf\":\"pbkdf2-hmac-sha256\",\"iterations\":600000," +
            "\"salt\":\"AAECAwQFBgcICQoLDA0ODw==\"," +
            "\"nonce\":\"AAECAwQFBgcICQoL\"," +
            "\"ciphertext\":\"UeyqPZOS0QK74L+qYF3jl1FuLDgPGWpG3PydXasHaL0kP006lIJWwupAglV1oTavrQEAjyKHDYDV024v5MqegxSAK7IgQ9OHm4KbAWHKw+tPPEp5DP0eikB/2CCTdPiS4IcoGlpfxf2rQOFdBHn3gcPNZX2XLsAjitC9WXWlrYoqr7SBsOe6Xn8KhFNsAWkdeqJBBnj2XNILMzQesiqoKrBFS6MraM95T4z4kp+SdoCaEpzhQU5i8pd4E2WtKknB64ovpeVZ1Bpvo3Wmjf6i4k845gXOJ60RE+y6f0apgm45EGhXzDPR0I7AcVcqSI/v33S3q/VnKY3jQn3NO07ZQF6flGKGeuU217vZPILHPrpSUbcJfAIoFbgW\"}"
        val payload = decryptSessionFile(
            text.toByteArray(StandardCharsets.UTF_8),
            "correct horse battery".toCharArray(),
            1_800_000_100L
        )
        assertEquals(1, payload.cookies.size)
        assertEquals("session", payload.cookies[0].name)
        assertEquals("super-secret-value", payload.cookies[0].value)
        assertEquals(1_900_000_000L, payload.cookies[0].expiresUnix)
    }

    @Test
    fun hostOnlyVariantsAreDistinctCookies() {
        val hostOnly = ImportedCookie(
            "session", "a", "muse.ai", "/", hostOnly = true
        )
        val domain = ImportedCookie(
            "session", "b", "muse.ai", "/", hostOnly = false
        )
        assertTrue(sessionCookieKey(hostOnly) != sessionCookieKey(domain))
        // Blank account name sanitizes to the desktop fallback.
        assertEquals("Account", sanitizeSessionAccountName("   "))
    }
}
