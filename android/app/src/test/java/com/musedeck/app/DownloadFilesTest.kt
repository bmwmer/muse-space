package com.musedeck.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DownloadFilesTest {
    private val png = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3
    )
    private val jpg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())
    private val mp4 = "....ftypisom....".toByteArray(Charsets.US_ASCII)
    private val ts = "20261218-221500"

    @Test
    fun meaningfulNameKeptWithSniffedExtension() {
        assertEquals(
            "sunset over the bay.png",
            finalDownloadName("sunset over the bay.bin", "image/png", png, ts)
        )
        assertEquals(
            "holiday.jpeg",
            finalDownloadName("holiday.jpeg", null, jpg, ts)
        )
        assertEquals(
            "clip.mp4",
            finalDownloadName("clip", "video/mp4", mp4, ts)
        )
    }

    @Test
    fun genericNamesNeverBecomeDownloadBin() {
        assertEquals(
            "muse-image-$ts.png",
            finalDownloadName("download.bin", "image/png", png, ts)
        )
        assertEquals(
            "muse-video-$ts.mp4",
            finalDownloadName("download", null, mp4, ts)
        )
        assertEquals(
            "muse-image-$ts.jpg",
            finalDownloadName(null, "image/jpeg", jpg, ts)
        )
        assertEquals(
            "muse-download-$ts.bin",
            finalDownloadName("download.bin", null, byteArrayOf(1, 2, 3), ts)
        )
    }

    @Test
    fun contentDispositionParsing() {
        assertEquals(
            "laporan akhir.pdf",
            contentDispositionFileName(
                "attachment; filename=\"laporan akhir.pdf\""
            )
        )
        assertEquals(
            "foto é.png",
            contentDispositionFileName(
                "attachment; filename*=UTF-8''foto%20%C3%A9.png"
            )
        )
        assertNull(contentDispositionFileName("attachment"))
        assertNull(contentDispositionFileName(null))
    }

    @Test
    fun uniqueNameNeverOverwrites() {
        val taken = setOf("photo.png", "photo (1).png")
        assertEquals(
            "photo (2).png",
            uniqueDownloadName("photo.png") { it in taken }
        )
        assertEquals(
            "video.mp4",
            uniqueDownloadName("video.mp4") { false }
        )
    }

    @Test
    fun everyFileKindGetsRightExtension() {
        val cases = listOf(
            Triple("download.bin", "%PDF-1.7".toByteArray(), "muse-document-$ts.pdf"),
            Triple("download.bin", byteArrayOf(0x50, 0x4B, 0x03, 0x04), "muse-archive-$ts.zip"),
            Triple(
                "download.bin",
                "RIFF....WAVEfmt ".toByteArray(Charsets.US_ASCII),
                "muse-audio-$ts.wav"
            ),
            Triple("notes.txt", "plain".toByteArray(), "notes.txt"),
            Triple("muse-data.json", "{\"a\":1}".toByteArray(), "muse-data.json"),
            Triple("download.bin", "{\"a\":1}".toByteArray(), "muse-document-$ts.json"),
            Triple("table.csv", "a,b".toByteArray(), "table.csv"),
            Triple(
                "artifact.html",
                "<!doctype html><html>".toByteArray(),
                "artifact.html"
            ),
            Triple(
                "download.bin",
                "<!doctype html><html>".toByteArray(),
                "muse-document-$ts.html"
            )
        )
        for ((name, bytes, expected) in cases) {
            assertEquals(name, expected, finalDownloadName(name, null, bytes, ts))
        }
    }

    @Test
    fun aliasExtensionHasOwnMimeAndLongNameKeepsExtension() {
        // report.docx (zip) tidak boleh jadi report.docx.zip:
        // MIME mengikuti ekstensi yang dipertahankan.
        assertEquals(
            "application/vnd.openxmlformats-officedocument" +
                ".wordprocessingml.document",
            extToMime("docx")
        )
        // Cap is 200 UTF-8 bytes (desktop parity), extension
        // kept: a name over the cap is cut to exactly 200.
        val long = "a".repeat(240) + ".png"
        val safe = safeDownloadFileName(long)
        assertEquals(200, safe.length)
        assertTrue(safe.endsWith(".png"))
        assertEquals(
            "foto é.png",
            contentDispositionFileName(
                "attachment; filename*=UTF-8'en'foto%20%C3%A9.png"
            )
        )
    }

    @Test
    fun sniffKinds() {
        assertEquals("png", sniffDownload(png)?.ext)
        assertEquals("jpg", sniffDownload(jpg)?.ext)
        assertEquals("mp4", sniffDownload(mp4)?.ext)
        assertNull(sniffDownload(byteArrayOf(9, 9, 9)))
    }

    @Test
    fun blobIntegrityAndRedirectDowngrade() {
        assertTrue(blobDownloadComplete(1000, 1000, 4, 4))
        assertTrue(blobDownloadComplete(0, 0, 0, 0))
        // Chunk hilang / byte kurang: bukan file utuh.
        assertFalse(blobDownloadComplete(999, 1000, 4, 4))
        assertFalse(blobDownloadComplete(1000, 1000, 3, 4))
        assertFalse(blobDownloadComplete(1000, -1, 4, 4))

        assertTrue(
            isRedirectDowngrade(
                "https://muse.ai/f", "http://muse.ai/f"
            )
        )
        assertTrue(
            isRedirectDowngrade(
                "https://muse.ai/f", "ftp://muse.ai/f"
            )
        )
        assertFalse(
            isRedirectDowngrade(
                "https://muse.ai/f", "https://cdn.example/f"
            )
        )
        assertFalse(
            isRedirectDowngrade(
                "http://example.com/f", "https://example.com/f"
            )
        )
    }

    @Test
    fun outcomeMessageAlwaysNamesFileAndLocation() {
        assertEquals(
            "foto.png", downloadDisplayLabel("foto.png", "image/png")
        )
        // Generic names still get a recognisable label, never blank.
        assertTrue(
            downloadDisplayLabel("download.bin", "image/png")
                .contains("image")
        )
        val okId = downloadOutcomeMessage(
            true, "foto.png", "Galeri (Pictures/Muse Deck)", null, true
        )
        assertTrue(okId.contains("foto.png"))
        assertTrue(okId.contains("Galeri"))
        val failEn = downloadOutcomeMessage(
            false, "laporan.pdf", "the Downloads folder",
            "network failed", false
        )
        assertTrue(failEn.contains("laporan.pdf"))
        assertTrue(failEn.contains("Downloads"))
        assertTrue(failEn.contains("network failed"))
        assertTrue(failEn.contains("not saved"))
    }

    @Test
    fun namingParityDescriptiveAndGeneric() {
        // file2026/image1 are meaningful (desktop parity).
        assertEquals("file2026.pdf", meaningfulDownloadName("file2026.pdf"))
        assertEquals("image1.png", meaningfulDownloadName("image1.png"))
        // Long descriptive names are not opaque hashes.
        assertEquals(
            "QuarterlyWarehouseInventoryReportFinalVersion.pdf",
            meaningfulDownloadName(
                "QuarterlyWarehouseInventoryReportFinalVersion.pdf"
            )
        )
        // Embedded counter between readable runs is descriptive
        // too; a random interleaved token stays opaque.
        assertEquals(
            "quarterlyreport2026final.pdf",
            meaningfulDownloadName("quarterlyreport2026final.pdf")
        )
        assertNull(
            meaningfulDownloadName("xK9f2mQ8pL4nR7tV3wZ6yB1cD5.png")
        )
        // Generic header must not override meaningful attr.
        assertEquals(
            "laporan-akhir.pdf",
            preferredDownloadName("laporan-akhir.pdf", "download.pdf")
        )
        assertEquals(
            "laporan-akhir.pdf",
            preferredDownloadName("download.pdf", "laporan-akhir.pdf")
        )
    }
}
