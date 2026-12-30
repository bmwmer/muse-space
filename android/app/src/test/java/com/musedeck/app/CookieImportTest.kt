package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CookieImportTest {

    @Test
    fun `format header terbaca`() {
        val cookies = parseCookieImport("sesi=abc123; tema=gelap")
        assertEquals(2, cookies.size)
        assertEquals("muse.ai", cookies[0].domain)
        assertEquals("/", cookies[0].path)
    }

    @Test
    fun `atribut set-cookie bukan cookie sendiri`() {
        val cookies = parseCookieImport(
            "sesi=abc; Domain=.muse.ai; Path=/chat; Secure; HttpOnly; " +
                "SameSite=Lax; Expires=Wed, 01 Jan 2030 00:00:00 GMT"
        )
        assertEquals(1, cookies.size)
        assertEquals("muse.ai", cookies[0].domain)
        assertEquals("/chat", cookies[0].path)
    }

    @Test
    fun `format json array dan object`() {
        val arr = parseCookieImport(
            """[{"name":"sesi","value":"abc","domain":".muse.ai","path":"/"}]"""
        )
        assertEquals(1, arr.size)
        assertEquals("abc", arr[0].value)
        val obj = parseCookieImport("""{"sesi":"abc","tema":"gelap"}""")
        assertEquals(2, obj.size)
    }

    @Test
    fun `domain luar muse ai ditolak`() {
        assertThrows(CookieImportException::class.java) {
            parseCookieImport(
                """[{"name":"sesi","value":"abc","domain":"evil.com"}]"""
            )
        }
        assertThrows(CookieImportException::class.java) {
            parseCookieImport("sesi=abc; Domain=muse.ai.evil.com")
        }
    }

    @Test
    fun `input rusak ditolak`() {
        for (bad in listOf(null, "", "   ", "tanpa-sama-dengan", "=nilai",
            "nama=", "nama=nilai ada spasi", "[{rusak]", "{rusak}")) {
            assertThrows(
                "harus ditolak: $bad", CookieImportException::class.java
            ) { parseCookieImport(bad) }
        }
    }

    @Test
    fun `serialisasi bolak-balik dan header suntik`() {
        val cookies = parseCookieImport("sesi=abc123; tema=gelap")
        val restored = deserializeCookies(serializeCookies(cookies))
        assertEquals(cookies, restored)
        val header = cookieHeaderValue(cookies[0])
        assertTrue(header.startsWith("sesi=abc123; Domain=muse.ai; Path=/"))
        assertTrue(header.contains("Secure"))
    }

    @Test
    fun `path cookie injeksi atribut ditolak`() {
        assertThrows(CookieImportException::class.java) {
            parseCookieImport(
                "[{\"name\":\"a\",\"value\":\"b\"," +
                    "\"path\":\"/;Domain=evil.example\"}]"
            )
        }
    }

    @Test
    fun `duplikat nama yang terakhir menang`() {
        val cookies = parseCookieImport("sesi=lama; sesi=baru")
        assertEquals(1, cookies.size)
        assertEquals("baru", cookies[0].value)
    }

    @Test
    fun `atribut cookie json bolak-balik tersimpan`() {
        val cookies = listOf(
            ImportedCookie(
                "sesi", "abc", "muse.ai", "/",
                secure = true, httpOnly = true,
                sameSite = "strict", expiresUnix = 1_900_000_000L
            ),
            ImportedCookie(
                "tema", "gelap", "www.muse.ai", "/chat",
                secure = false, httpOnly = false,
                sameSite = null, expiresUnix = null
            )
        )
        assertEquals(
            cookies, deserializeCookies(serializeCookies(cookies))
        )
        // Format lama tanpa atribut: nilai bawaan persis perilaku lama.
        val legacy = deserializeCookies(
            """[{"name":"sesi","value":"abc","domain":"muse.ai","path":"/"}]"""
        )
        assertEquals(
            listOf(ImportedCookie("sesi", "abc", "muse.ai", "/")),
            legacy
        )
        assertTrue(legacy[0].secure)
        assertEquals(false, legacy[0].httpOnly)
        assertEquals(null, legacy[0].sameSite)
        assertEquals(null, legacy[0].expiresUnix)
    }

    @Test
    fun `atribut cookie dari json dan header terbaca`() {
        val fromJson = parseCookieImport(
            """[{"name":"sesi","value":"abc","domain":".muse.ai",""" +
                """"path":"/","secure":true,"httpOnly":true,""" +
                """"sameSite":"Lax","expiresUnix":1900000000}]"""
        )
        assertTrue(fromJson[0].httpOnly)
        assertEquals("lax", fromJson[0].sameSite)
        assertEquals(1_900_000_000L, fromJson[0].expiresUnix)

        val fromHeader = parseCookieImport(
            "sesi=abc; Domain=.muse.ai; Path=/; Secure; HttpOnly; " +
                "SameSite=None; Expires=Wed, 01 Jan 2030 00:00:00 GMT"
        )
        assertTrue(fromHeader[0].httpOnly)
        assertEquals("none", fromHeader[0].sameSite)
        assertEquals(1_893_456_000L, fromHeader[0].expiresUnix)
    }

    @Test
    fun `header suntik memuat atribut dan secure selalu`() {
        val now = 1_800_000_000L
        val header = cookieHeaderValue(
            ImportedCookie(
                "sesi", "abc", "muse.ai", "/",
                secure = false, httpOnly = true,
                sameSite = "none", expiresUnix = now + 3600
            ),
            nowUnixSeconds = now
        )
        assertTrue(header.startsWith("sesi=abc; Domain=muse.ai; Path=/"))
        // Secure selalu, apa pun atribut asalnya.
        assertTrue(header.contains("; Secure"))
        assertTrue(header.contains("; HttpOnly"))
        assertTrue(header.contains("; SameSite=None"))
        assertTrue(header.contains("; Expires="))
        assertTrue(header.contains("; Max-Age=3600"))

        // Sudah kedaluwarsa: Max-Age=0 menghapus, bukan menghidupkan.
        val expired = cookieHeaderValue(
            ImportedCookie(
                "sesi", "abc", "muse.ai", "/",
                expiresUnix = now - 5
            ),
            nowUnixSeconds = now
        )
        assertTrue(expired.contains("; Max-Age=0"))

        // Tanpa atribut: persis header lama.
        assertEquals(
            "sesi=abc; Domain=muse.ai; Path=/; Secure",
            cookieHeaderValue(
                ImportedCookie("sesi", "abc", "muse.ai", "/"), now
            )
        )
    }

    @Test
    fun `cookie tersimpan besar tetap terbaca ulang`() {
        // Hasil impor file sesi bisa melebihi batas tempelan 64 KB;
        // baca-ulang penyimpanan tidak boleh menolaknya.
        val cookies = (1..10).map { i ->
            ImportedCookie("c$i", "x".repeat(10_000), "muse.ai", "/")
        }
        val stored = serializeCookies(cookies)
        assertTrue(stored.length > 64 * 1024)
        assertEquals(cookies, deserializeCookies(stored))
    }

    @Test
    fun `hostOnly tersimpan dan suntik tanpa domain`() {
        val cookies = listOf(
            ImportedCookie(
                "sesi", "abc", "www.muse.ai", "/",
                hostOnly = true
            ),
            ImportedCookie(
                "tema", "gelap", "muse.ai", "/",
                hostOnly = false
            ),
            ImportedCookie("lama", "x", "muse.ai", "/")
        )
        assertEquals(
            cookies, deserializeCookies(serializeCookies(cookies))
        )
        val hostOnlyHeader = cookieHeaderValue(cookies[0])
        assertTrue(hostOnlyHeader.startsWith("sesi=abc; Path=/"))
        assertFalse(hostOnlyHeader.contains("Domain="))
        assertTrue(
            cookieHeaderValue(cookies[1])
                .contains("; Domain=muse.ai")
        )
        // __Host- tidak pernah membawa Domain.
        assertFalse(
            cookieHeaderValue(
                ImportedCookie("__Host-sesi", "abc", "muse.ai", "/")
            ).contains("Domain=")
        )
        // Header kedaluwarsa untuk membersihkan jar.
        val expired = expiredCookieHeaderValue(cookies[0])
        assertTrue(expired.startsWith("sesi=; Path=/"))
        assertTrue(expired.contains("Max-Age=0"))
        assertFalse(expired.contains("Domain="))
        assertTrue(
            expiredCookieHeaderValue(cookies[1])
                .contains("; Domain=muse.ai")
        )
    }

    @Test
    fun `nilai cookie berspasi selalu ditolak`() {
        assertThrows(CookieImportException::class.java) {
            parseCookieImport(
                """[{"name":"sesi","value":"a b","domain":"muse.ai","path":"/"}]"""
            )
        }
        // Termasuk baca-ulang penyimpanan (dulu diizinkan).
        assertThrows(CookieImportException::class.java) {
            deserializeCookies(
                """[{"name":"sesi","value":"a b","domain":"muse.ai","path":"/"}]"""
            )
        }
    }

    // Regression: session import always rolled back because the
    // setCookie callback is delivered on the calling thread's
    // Looper and the io thread has none. The set must run via
    // the poster (main Looper in the app), never bare.
    @Test
    fun `set terverifikasi jalan lewat poster looper`() {
        var posted = false
        val ok = awaitVerifiedCookieSet(
            postToLooperThread = { runnable ->
                posted = true
                Thread(runnable, "fake-looper").start()
            },
            setCookie = { callback ->
                // Only the posted (Looper) thread may set: a bare
                // call from this io-like thread never answers,
                // exactly like Android without a Looper.
                if (Thread.currentThread().name == "fake-looper") {
                    callback(true)
                }
            },
            timeoutMs = 2_000L
        )
        assertTrue(posted)
        assertTrue(ok)
    }

    @Test
    fun `set terverifikasi ditolak jar gagal`() {
        val ok = awaitVerifiedCookieSet(
            postToLooperThread = { runnable ->
                Thread(runnable).start()
            },
            setCookie = { callback -> callback(false) },
            timeoutMs = 2_000L
        )
        assertFalse(ok)
    }

    @Test
    fun `set terverifikasi tanpa callback timeout gagal`() {
        val started = System.currentTimeMillis()
        val ok = awaitVerifiedCookieSet(
            postToLooperThread = { runnable ->
                Thread(runnable).start()
            },
            setCookie = { /* callback never arrives */ },
            timeoutMs = 150L
        )
        assertFalse(ok)
        assertTrue(System.currentTimeMillis() - started < 2_000L)
    }

    @Test
    fun `set terverifikasi error set dan poster gagal cepat`() {
        assertFalse(
            awaitVerifiedCookieSet(
                postToLooperThread = { runnable ->
                    Thread(runnable).start()
                },
                setCookie = { throw IllegalStateException("jar") },
                timeoutMs = 2_000L
            )
        )
        assertFalse(
            awaitVerifiedCookieSet(
                postToLooperThread = {
                    throw IllegalStateException("no looper")
                },
                setCookie = { callback -> callback(true) },
                timeoutMs = 2_000L
            )
        )
    }
}
