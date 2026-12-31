package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateCheckTest {

    @Test
    fun `tag gabungan dan android lama terbaca, tag lain diabaikan`() {
        assertEquals("0.3.0", androidVersionFromTag("v0.3.0"))
        assertEquals("0.2.6", androidVersionFromTag("v0.2.6-android"))
        assertEquals("0.2.4", androidVersionFromTag("v0.2.4-android"))
        assertNull(androidVersionFromTag("rilis-0.2.4-android"))
        assertNull(androidVersionFromTag(null))
    }

    @Test
    fun `banding versi numerik bukan leksikografis`() {
        assertTrue(compareVersions("0.2.10", "0.2.9") > 0)
        assertTrue(compareVersions("0.3.0", "0.2.9") > 0)
        assertEquals(0, compareVersions("0.2.4", "0.2.4"))
        assertTrue(compareVersions("0.2.3", "0.2.4") < 0)
    }

    @Test
    fun `lewati versi ini hanya melewati versi itu`() {
        val latest = ReleaseInfo(
            "0.2.5", "v0.2.5-android", "https://example.com",
            apkUrl = "https://example.com/a.apk", apkName = "a.apk",
            sumsUrl = "https://example.com/sums"
        )
        assertTrue(shouldNotifyUpdate("0.2.4", latest, null))
        assertFalse(shouldNotifyUpdate("0.2.4", latest, "0.2.5"))
        // Versi lebih baru dari yang dilewati tetap diberitahukan.
        assertTrue(
            shouldNotifyUpdate(
                "0.2.4",
                ReleaseInfo(
                    "0.2.6", "v0.2.6-android", "",
                    apkUrl = "https://example.com/a.apk",
                    apkName = "a.apk",
                    sumsUrl = "https://example.com/sums"
                ),
                "0.2.5"
            )
        )
        // Sudah terbaru / tidak ada rilis: diam.
        assertFalse(shouldNotifyUpdate("0.2.5", latest, null))
        assertFalse(shouldNotifyUpdate("0.2.4", null, null))
    }

    @Test
    fun `parse json rilis github`() {
        val json = """
            [
              {"tag_name": "v0.1.8", "html_url": "https://example.com/desktop"},
              {"tag_name": "v0.2.3-android", "html_url": "https://example.com/a"},
              {"tag_name": "v0.2.4-android", "html_url": "https://example.com/b",
               "draft": false},
              {"tag_name": "v0.3.0-android", "html_url": "https://example.com/c",
               "draft": true}
            ]
        """.trimIndent()
        val releases = parseReleasesJson(json)
        // v0.1.8 (desktop lama) ikut terbaca sebagai versi lama;
        // yang dipilih tetap yang tertinggi, draft tetap dilewati.
        assertEquals(3, releases.size)
        assertEquals("0.2.4", latestAndroidRelease(releases)?.version)
    }

    @Test
    fun `prerelease dan rilis tanpa paket android tidak diberitahukan`() {
        val json = """
            [
              {"tag_name": "v0.4.0", "html_url": "https://example.com/pre",
               "prerelease": true},
              {"tag_name": "v0.3.9", "html_url": "https://example.com/noapk"}
            ]
        """.trimIndent()
        val releases = parseReleasesJson(json)
        assertEquals(listOf("0.3.9"), releases.map { it.version })
        // Tanpa APK + checksum: tidak ada pemberitahuan jalan buntu.
        assertFalse(
            shouldNotifyUpdate("0.3.7", releases.single(), null)
        )
        assertTrue(
            shouldNotifyUpdate(
                "0.3.7",
                releases.single().copy(
                    apkUrl = "https://example.com/a.apk",
                    apkName = "a.apk",
                    sumsUrl = "https://example.com/sums"
                ),
                null
            )
        )
        val hash = sha256Hex("hello".toByteArray())
        assertEquals(hash, expectedChecksum("$hash *./a.apk\n", "a.apk"))
    }

    @Test
    fun `cek otomatis dibatasi interval`() {
        val day = 24L * 60 * 60 * 1000
        assertTrue(updateCheckDue(0L, 1_000L, day))
        assertFalse(updateCheckDue(1_000L, 1_000L + day - 1, day))
        assertTrue(updateCheckDue(1_000L, 1_000L + day, day))
    }
    @Test
    fun `checksum rilis cocok dan aset apk terbaca`() {
        val hash = sha256Hex("hello".toByteArray())
        assertEquals(
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
            hash
        )
        val sums = "$hash  MuseDeck-0.3.6-android.apk\n"
        assertEquals(hash, expectedChecksum(sums, "MuseDeck-0.3.6-android.apk"))
        assertEquals(null, expectedChecksum(sums, "lain.apk"))
        val json = """
            [{"tag_name": "v0.3.6", "html_url": "https://example.com/r",
              "assets": [
                {"name": "MuseDeck-0.3.6-android.apk",
                 "browser_download_url": "https://github.com/moccalatte/muse-deck/releases/download/v0.3.6/MuseDeck-0.3.6-android.apk"},
                {"name": "SHA256SUMS.txt",
                 "browser_download_url": "https://github.com/moccalatte/muse-deck/releases/download/v0.3.6/SHA256SUMS.txt"}
              ]}]
        """.trimIndent()
        val release = parseReleasesJson(json).single()
        assertEquals(
            "https://github.com/moccalatte/muse-deck/" +
                "releases/download/v0.3.6/" +
                "MuseDeck-0.3.6-android.apk",
            release.apkUrl
        )
        assertEquals(
            "https://github.com/moccalatte/muse-deck/" +
                "releases/download/v0.3.6/SHA256SUMS.txt",
            release.sumsUrl
        )
    }
}
