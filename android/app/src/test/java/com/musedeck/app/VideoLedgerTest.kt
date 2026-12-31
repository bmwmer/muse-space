package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoLedgerTest {

    private val now = 1_800_000_000_000L
    private val hour = 60L * 60L * 1000L
    private val day = 24L * hour

    private fun event(
        atMs: Long,
        seconds: Double? = null,
        source: VideoEventSource = VideoEventSource.AUTO
    ) = VideoEvent(atMs, seconds, source)

    @Test
    fun `hitung 24 jam dan 7 hari dari catatan saja`() {
        val ledger = VideoLedger(
            events = listOf(
                event(now - 1 * hour, 8.0),
                event(now - 23 * hour, 10.0),
                event(now - 25 * hour, 5.0),
                event(now - 6 * day),
                event(now - 8 * day, 99.0)
            )
        )
        assertEquals(2, videoCount24h(ledger, now))
        assertEquals(4, videoCount7d(ledger, now))
        // Detik hanya yang diketahui di dalam 7 hari.
        assertEquals(
            23.0, videoKnownSeconds7d(ledger, now)!!, 0.001
        )
        // Tanpa durasi terbaca: null, bukan 0 karangan.
        assertNull(
            videoKnownSeconds7d(
                VideoLedger(listOf(event(now))), now
            )
        )
    }

    @Test
    fun `sanitasi membuang rusak masa depan dan raksasa`() {
        val ledger = VideoLedger(
            events = listOf(
                event(now - 31 * day), // lewat retensi
                event(now + 60 * day), // masa depan jauh
                event(now + 60_000L), // skew kecil: diterima
                event(now - hour, Double.NaN),
                event(now - hour, Double.POSITIVE_INFINITY),
                event(now - hour, 999_999.0),
                event(now - hour, -5.0),
                event(now - hour, 12.5)
            ),
            block = VideoBlock(999, now), // jendela tak dikenal
            threshold7d = -3
        )
        val clean = sanitizeVideoLedger(ledger, now)
        assertEquals(6, clean.events.size)
        assertEquals(
            listOf(null, null, null, null, 12.5, null),
            clean.events.map { it.seconds }
        )
        assertNull(clean.block)
        assertNull(clean.threshold7d)
    }

    @Test
    fun `prune batas 500 terbaru menang`() {
        val events = (0 until 900).map {
            event(now - (900 - it) * 60_000L)
        }
        val clean = sanitizeVideoLedger(
            VideoLedger(events), now
        )
        assertEquals(VIDEO_LEDGER_MAX_EVENTS, clean.events.size)
        assertEquals(now - 60_000L, clean.events.last().tsMs)
    }

    @Test
    fun `block berulang tidak menggeser since jendela lain mengganti`() {
        var ledger = applyVideoBlock(VideoLedger(), 24, now)
        assertEquals(VideoBlock(24, now), ledger.block)
        ledger = applyVideoBlock(ledger, 24, now + 3 * hour)
        assertEquals(now, ledger.block!!.sinceMs)
        ledger = applyVideoBlock(ledger, 168, now + 4 * hour)
        assertEquals(
            VideoBlock(168, now + 4 * hour), ledger.block
        )
        // Jendela karangan diabaikan.
        ledger = applyVideoBlock(ledger, 12, now + 5 * hour)
        assertEquals(168, ledger.block!!.windowHours)
    }

    @Test
    fun `klip otomatis membersihkan block manual tidak`() {
        val blocked = applyVideoBlock(VideoLedger(), 24, now)
        val manual = addManualVideoClip(blocked, now + hour)
        assertEquals(24, manual.block!!.windowHours)
        assertEquals(1, manual.events.size)
        assertEquals(
            VideoEventSource.MANUAL, manual.events[0].source
        )
        // Klip otomatis tanpa bukti dekat bawah (riwayat
        // selagi scroll ke atas) TIDAK membersihkan block.
        val history = recordAutoVideoClip(
            blocked, now + hour, 8.0
        )
        assertEquals(24, history.block!!.windowHours)
        val auto = recordAutoVideoClip(
            blocked, now + hour, 8.0, clearsBlock = true
        )
        assertNull(auto.block)
        assertEquals(8.0, auto.events[0].seconds!!, 0.001)
        // Durasi raksasa dari halaman jadi tidak diketahui.
        val huge = recordAutoVideoClip(
            VideoLedger(), now, 1e12
        )
        assertNull(huge.events[0].seconds)
    }

    @Test
    fun `minus kosong tidak negatif dan membuang terbaru`() {
        val empty = removeLatestVideoClip(VideoLedger(), now)
        assertTrue(empty.events.isEmpty())
        val ledger = VideoLedger(
            listOf(
                event(now - 2 * hour),
                event(
                    now - hour, null,
                    VideoEventSource.MANUAL
                )
            )
        )
        val after = removeLatestVideoClip(ledger, now)
        assertEquals(1, after.events.size)
        assertEquals(now - 2 * hour, after.events[0].tsMs)
    }

    @Test
    fun `ambang bawaan kosong dan hanya memperingatkan bila terlewati`() {
        val ledger = VideoLedger(
            events = (0 until 5).map { event(now - it * hour) }
        )
        assertFalse(videoThresholdExceeded(ledger, now))
        val withThreshold = setVideoThreshold(ledger, 5, now)
        // Tepat di ambang sudah tercapai (>=, sama desktop).
        assertTrue(videoThresholdExceeded(withThreshold, now))
        val over = addManualVideoClip(withThreshold, now)
        assertTrue(videoThresholdExceeded(over, now))
        // Nilai tidak sah tidak mengubah apa pun.
        assertEquals(
            5,
            setVideoThreshold(withThreshold, 0, now)
                .threshold7d
        )
        assertEquals(
            5,
            setVideoThreshold(withThreshold, -1, now)
                .threshold7d
        )
        assertEquals(
            5,
            setVideoThreshold(
                withThreshold, VIDEO_THRESHOLD_MAX + 1, now
            ).threshold7d
        )
        assertNull(
            setVideoThreshold(withThreshold, null, now)
                .threshold7d
        )
    }

    @Test
    fun `perkiraan buka lagi dari klip tertua di jendela`() {
        val since = now
        val ledger = VideoLedger(
            events = listOf(
                event(since - 30 * hour), // di luar jendela 24j
                event(since - 20 * hour),
                event(since - 2 * hour)
            ),
            block = VideoBlock(24, since)
        )
        assertEquals(
            since - 20 * hour + 24 * hour,
            videoBlockReopenEstimateMs(ledger)
        )
        // Tanpa klip tercatat di jendela: perkiraan tidak
        // diketahui (paritas desktop), marker tetap
        // kedaluwarsa di since+jendela.
        assertNull(
            videoBlockReopenEstimateMs(
                VideoLedger(block = VideoBlock(24, since))
            )
        )
        assertTrue(
            videoBlockActive(
                VideoLedger(block = VideoBlock(24, since)),
                since + hour
            )
        )
        assertFalse(
            videoBlockActive(
                VideoLedger(block = VideoBlock(24, since)),
                since + 25 * hour
            )
        )
        // Klip sesudah since tidak memperpanjang perkiraan.
        assertEquals(
            since - 20 * hour + 24 * hour,
            videoBlockReopenEstimateMs(
                ledger.copy(
                    events = ledger.events +
                        event(since + 2 * hour)
                )
            )
        )
        assertNull(
            videoBlockReopenEstimateMs(VideoLedger())
        )
    }

    @Test
    fun `nol klip adalah keadaan nyata bukan gerbang sembunyi`() {
        // Baris hub selalu tampil termasuk nol (bug lolos
        // 2026-12-31: keadaan kosong menyembunyikan tracker).
        assertEquals(0, videoCount24h(VideoLedger(), now))
        assertEquals(0, videoCount7d(VideoLedger(), now))
        assertFalse(videoBlockActive(VideoLedger(), now))
        assertFalse(
            videoThresholdExceeded(VideoLedger(), now)
        )
    }

    private fun clip(key: String, seconds: Double? = 8.0) =
        VideoClipSignal(key, seconds)

    @Test
    fun `baseline pertama tidak menghitung riwayat lama`() {
        val tracker = VideoSeenTracker()
        val first = tracker.onScan(
            "path1",
            listOf(clip("a"), clip("b"), clip("c")),
            0, 0
        )
        assertTrue(first.newClips.isEmpty())
        assertNull(first.blockWindowHours)
        // Scan sama berulang: duplikat tidak dihitung.
        val repeat = tracker.onScan(
            "path1",
            listOf(clip("a"), clip("b"), clip("c")),
            0, 0
        )
        assertTrue(repeat.newClips.isEmpty())
        // Klip benar-benar baru di path sama: dihitung sekali.
        val fresh = tracker.onScan(
            "path1",
            listOf(clip("a"), clip("b"), clip("c"), clip("d")),
            0, 0, nearBottom = true
        )
        assertEquals(listOf("d"), fresh.newClips.map { it.key })
        val again = tracker.onScan(
            "path1",
            listOf(clip("a"), clip("d")),
            0, 0
        )
        assertTrue(again.newClips.isEmpty())
    }

    @Test
    fun `pindah chat menanam baseline lagi`() {
        val tracker = VideoSeenTracker()
        tracker.onScan("chat1", listOf(clip("a")), 0, 0)
        // Chat lain penuh klip lama: tidak ada yang dihitung.
        val moved = tracker.onScan(
            "chat2",
            listOf(clip("x"), clip("y"), clip("z")),
            0, 0
        )
        assertTrue(moved.newClips.isEmpty())
        val fresh = tracker.onScan(
            "chat2",
            listOf(clip("x"), clip("y"), clip("z"), clip("w")),
            0, 0, nearBottom = true
        )
        assertEquals(listOf("w"), fresh.newClips.map { it.key })
    }

    @Test
    fun `banjir klip baru tidak dicatat cap per scan ketat`() {
        val tracker = VideoSeenTracker()
        tracker.onScan("p", emptyList(), 0, 0)
        tracker.onScan("p", emptyList(), 0, 0)
        // Banjir sekaligus = render riwayat: catat nol.
        val flood = (0 until 30).map { clip("k$it") }
        val result = tracker.onScan(
            "p", flood, 0, 0, nearBottom = true
        )
        assertTrue(result.newClips.isEmpty())
        assertFalse(result.clearsBlock)
        // Semuanya tertanam: scan berikut tidak menghitungnya.
        val next = tracker.onScan(
            "p", flood, 0, 0, nearBottom = true
        )
        assertTrue(next.newClips.isEmpty())
        // Di bawah batas banjir tetap dibatasi cap ketat.
        val few = (0 until 4).map { clip("f$it") }
        val capped = tracker.onScan(
            "p", few, 0, 0, nearBottom = true
        )
        assertEquals(VIDEO_SCAN_MAX_NEW, capped.newClips.size)
    }

    @Test
    fun `scroll ke atas klip baru tidak dicatat tidak ditanam`() {
        val tracker = VideoSeenTracker()
        tracker.onScan("p", listOf(clip("a")), 0, 0)
        // Riwayat termuat selagi scroll ke atas: nol catatan,
        // block tidak dibersihkan.
        val scrolled = tracker.onScan(
            "p", listOf(clip("a"), clip("b")), 0, 0,
            nearBottom = false
        )
        assertTrue(scrolled.newClips.isEmpty())
        assertFalse(scrolled.clearsBlock)
        // Kembali ke bawah: klip riwayat yang pertama terlihat
        // selagi scroll ke atas sudah ditanam, tidak jadi baru.
        val bottom = tracker.onScan(
            "p", listOf(clip("a"), clip("b")), 0, 0,
            nearBottom = true
        )
        assertTrue(bottom.newClips.isEmpty())
        assertFalse(bottom.clearsBlock)
    }

    @Test
    fun `durasi belakangan melengkapi tanpa hitung ulang`() {
        val tracker = VideoSeenTracker()
        tracker.onScan("p", emptyList(), 0, 0)
        tracker.onScan("p", emptyList(), 0, 0)
        val fresh = tracker.onScan(
            "p", listOf(clip("a", null)), 0, 0,
            nearBottom = true
        )
        assertEquals(1, fresh.newClips.size)
        assertNull(fresh.newClips[0].seconds)
        var ledger = recordAutoVideoClip(
            VideoLedger(), now, null, key = "a",
            clearsBlock = true
        )
        // Metadata termuat: update durasi key sama, bukan klip
        // baru, dan tidak membersihkan block.
        val later = tracker.onScan(
            "p", listOf(clip("a", 8.5)), 0, 0,
            nearBottom = true
        )
        assertTrue(later.newClips.isEmpty())
        assertFalse(later.clearsBlock)
        assertEquals(
            listOf("a"), later.durationUpdates.map { it.key }
        )
        ledger = applyVideoBlock(ledger, 24, now)
        ledger = updateVideoClipDuration(
            ledger, "a", later.durationUpdates[0].seconds, now
        )
        assertEquals(1, ledger.events.size)
        assertEquals(8.5, ledger.events[0].seconds!!, 0.001)
        assertEquals(24, ledger.block!!.windowHours)
        // Durasi sudah diketahui tidak ditimpa, key asing no-op.
        ledger = updateVideoClipDuration(
            ledger, "a", 99.0, now
        )
        assertEquals(8.5, ledger.events[0].seconds!!, 0.001)
        assertEquals(
            1,
            updateVideoClipDuration(ledger, "zz", 5.0, now)
                .events.size
        )
    }

    @Test
    fun `remount blob durasi dimensi sama didedupe sesi`() {
        fun blobClip(key: String) = VideoClipSignal(
            key, 8.0, width = 720, height = 1280, blob = true
        )
        val tracker = VideoSeenTracker()
        tracker.onScan("p", emptyList(), 0, 0)
        tracker.onScan("p", emptyList(), 0, 0)
        val first = tracker.onScan(
            "p", listOf(blobClip("aa")), 0, 0,
            nearBottom = true
        )
        assertEquals(1, first.newClips.size)
        // Remount: hash blob baru, durasi+dimensi sama, klip
        // lama sudah tidak di halaman = klip yang sama.
        val remount = tracker.onScan(
            "p", listOf(blobClip("bb")), 0, 0,
            nearBottom = true
        )
        assertTrue(remount.newClips.isEmpty())
        assertFalse(remount.clearsBlock)
        // Klip kedua asli berdurasi sama selagi klip lama
        // masih di halaman tetap dicatat.
        val second = tracker.onScan(
            "p", listOf(blobClip("bb"), blobClip("cc")), 0, 0,
            nearBottom = true
        )
        assertEquals(
            listOf("cc"), second.newClips.map { it.key }
        )
        // Dimensi beda = klip beda walau durasi sama.
        val other = tracker.onScan(
            "p",
            listOf(
                blobClip("bb"), blobClip("cc"),
                VideoClipSignal(
                    "dd", 8.0, width = 1080, height = 1920,
                    blob = true
                )
            ),
            0, 0, nearBottom = true
        )
        assertEquals(
            listOf("dd"), other.newClips.map { it.key }
        )
    }

    @Test
    fun `frasa riwayat baseline tidak ditandai kenaikan saja`() {
        val tracker = VideoSeenTracker()
        // Scan pertama aplikasi: frasa block di riwayat TIDAK
        // ditandai (bisa pesan lama berhari-hari lalu).
        val first = tracker.onScan("p", emptyList(), 24, 1)
        assertNull(first.blockWindowHours)
        // Probe berulang pesan sama: tetap tidak.
        val repeat = tracker.onScan("p", emptyList(), 24, 1)
        assertNull(repeat.blockWindowHours)
        // Kemunculan baru (jumlah naik sesudah baseline):
        // baru ditandai, sekali.
        val fresh = tracker.onScan("p", emptyList(), 24, 2)
        assertEquals(24, fresh.blockWindowHours)
        val again = tracker.onScan("p", emptyList(), 24, 2)
        assertNull(again.blockWindowHours)
    }

    @Test
    fun `reset manual persisten bertahan restart`() {
        // Pengguna me-reset block: penekanan tersimpan di
        // ledger (Store), bukan hanya memori pelacak.
        val blocked = applyVideoBlock(VideoLedger(), 24, now)
        val reset = clearVideoBlock(
            blocked, now + hour,
            seenWindow = 24, seenCount = 2, seenPath = "abc123"
        )
        assertNull(reset.block)
        assertEquals(
            VideoBlockSuppression(24, 2, "abc123"),
            reset.blockSuppression
        )
        // Restart: pelacak baru + penekanan dari ledger.
        // Frasa lama yang sama tidak menandai lagi...
        val tracker = VideoSeenTracker()
        tracker.restoreSuppression(reset.blockSuppression)
        assertNull(
            tracker.onScan("abc123", emptyList(), 24, 2)
                .blockWindowHours
        )
        assertNull(
            tracker.onScan("abc123", emptyList(), 24, 2)
                .blockWindowHours
        )
        // ...kemunculan baru (jumlah naik) menandai lagi, dan
        // penekanannya selesai.
        assertEquals(
            24,
            tracker.onScan("abc123", emptyList(), 24, 3)
                .blockWindowHours
        )
        val remarked = applyVideoBlock(reset, 24, now + 2 * hour)
        assertEquals(24, remarked.block!!.windowHours)
        assertNull(remarked.blockSuppression)
        // Reset tanpa probe (akun tidur): jendela block yang
        // di-reset tetap ditekan minimal satu kemunculan.
        val blindReset = clearVideoBlock(blocked, now + hour)
        assertEquals(
            VideoBlockSuppression(24, 1, ""),
            blindReset.blockSuppression
        )
    }

    @Test
    fun `block kedaluwarsa gugur dari sanitasi dan aktif`() {
        val since = now
        val ledger = VideoLedger(
            events = listOf(event(since - 20 * hour)),
            block = VideoBlock(24, since)
        )
        // Perkiraan buka lagi since-20j+24j = since+4j.
        assertTrue(videoBlockActive(ledger, since + 3 * hour))
        assertFalse(videoBlockActive(ledger, since + 4 * hour))
        assertFalse(videoBlockActive(ledger, since + 5 * hour))
        // Sanitasi sesudah kedaluwarsa membuang block-nya:
        // badge/urutan/dialog tidak menampilkan block basi.
        val expired = sanitizeVideoLedger(
            ledger, since + 5 * hour
        )
        assertNull(expired.block)
        assertEquals(
            1, videoCount7d(expired, since + 5 * hour)
        ) // catatan klipnya tetap terhitung
        val onlyBlock = VideoLedger(
            block = VideoBlock(1, since)
        )
        assertTrue(videoBlockActive(onlyBlock, since))
        assertFalse(
            videoBlockActive(onlyBlock, since + 2 * hour)
        )
        assertNull(
            sanitizeVideoLedger(onlyBlock, since + 2 * hour)
                .block
        )
        // Pesan baru berjendela sama sesudah kedaluwarsa
        // menandai dengan since baru.
        val remarked = applyVideoBlock(
            onlyBlock, 1, since + 2 * hour
        )
        assertEquals(since + 2 * hour, remarked.block!!.sinceMs)
    }

    @Test
    fun `block riwayat chat lain tidak ditandai klip baru membersihkan`() {
        val tracker = VideoSeenTracker()
        tracker.onScan("chat1", listOf(clip("a")), 0, 0)
        // Pindah ke chat yang riwayatnya memuat pesan block lama.
        val moved = tracker.onScan(
            "chat2", listOf(clip("x")), 168, 1
        )
        assertNull(moved.blockWindowHours)
        // Tetap di chat itu, pesan yang sama: tidak ditandai.
        val stay = tracker.onScan(
            "chat2", listOf(clip("x")), 168, 1
        )
        assertNull(stay.blockWindowHours)
        // Pesan baru di chat itu: ditandai.
        val fresh = tracker.onScan(
            "chat2", listOf(clip("x")), 168, 2
        )
        assertEquals(168, fresh.blockWindowHours)
        // Klip baru berhasil dekat bawah: pesan lama tidak
        // menandai ulang dan block boleh dibersihkan.
        val clipOk = tracker.onScan(
            "chat2", listOf(clip("x"), clip("y")), 168, 2,
            nearBottom = true
        )
        assertEquals(1, clipOk.newClips.size)
        assertTrue(clipOk.clearsBlock)
        assertNull(clipOk.blockWindowHours)
        val after = tracker.onScan(
            "chat2", listOf(clip("x"), clip("y")), 168, 2
        )
        assertNull(after.blockWindowHours)
    }

    @Test
    fun `jendela block karangan dan durasi raksasa ditolak pelacak`() {
        val tracker = VideoSeenTracker()
        val first = tracker.onScan(
            "p", listOf(clip("a", 1e12)), 999, 5
        )
        assertNull(first.blockWindowHours)
        val fresh = tracker.onScan(
            "p",
            listOf(clip("a", 1e12), clip("b", Double.NaN)),
            0, 0, nearBottom = true
        )
        assertEquals(1, fresh.newClips.size)
        assertNull(fresh.newClips[0].seconds)
    }

    @Test
    fun `ganti jendela jumlah sama dan block menang scan sama`() {
        val tracker = VideoSeenTracker()
        tracker.onScan(
            "p", emptyList(), 24, 1,
            blockCounts = mapOf(24 to 1)
        )
        // Jendela berganti 24 -> 168, total sama: tetap
        // kemunculan baru (hitungan per jendela).
        val switched = tracker.onScan(
            "p", emptyList(), 168, 1,
            blockCounts = mapOf(168 to 1)
        )
        assertEquals(168, switched.blockWindowHours)
        // Klip baru + kemunculan block baru scan sama:
        // klip dicatat, block ditandai, tidak dibersihkan.
        val both = tracker.onScan(
            "p", listOf(clip("z")), 168, 2,
            nearBottom = true,
            blockCounts = mapOf(168 to 2)
        )
        assertEquals(1, both.newClips.size)
        assertEquals(168, both.blockWindowHours)
        assertFalse(both.clearsBlock)
    }

    @Test
    fun `rotasi url bertanda tangan didedupe remount`() {
        fun signed(key: String) = VideoClipSignal(
            key, 8.0, width = 720, height = 1280, blob = false
        )
        val tracker = VideoSeenTracker()
        tracker.onScan("p", emptyList(), 0, 0)
        tracker.onScan("p", emptyList(), 0, 0)
        assertEquals(
            1,
            tracker.onScan(
                "p", listOf(signed("aa")), 0, 0,
                nearBottom = true
            ).newClips.size
        )
        // Src berganti (tanda tangan baru), klip lama hilang,
        // durasi+dimensi sama: remount, bukan klip baru.
        assertTrue(
            tracker.onScan(
                "p", listOf(signed("bb")), 0, 0,
                nearBottom = true
            ).newClips.isEmpty()
        )
    }

    private fun hub(
        id: String,
        name: String,
        pinned: Boolean = false,
        manualIndex: Int = 0,
        videoCount7d: Int = 0,
        videoBlocked: Boolean = false,
        videoCount24h: Int = 0,
        videoCount1h: Int = 0,
        videoLastRecordedMs: Long = 0L
    ) = HubAccount(
        id = id,
        name = name,
        email = "",
        pinned = pinned,
        sleeping = false,
        lastActiveMs = 0L,
        sessionStatus = SessionStatus.MUSE_LOADED,
        agentStatus = AgentStatus.UNKNOWN,
        manualIndex = manualIndex,
        videoCount1h = videoCount1h,
        videoCount24h = videoCount24h,
        videoCount7d = videoCount7d,
        videoLastRecordedMs = videoLastRecordedMs,
        videoBlocked = videoBlocked
    )

    @Test
    fun `urutan video paling sedikit tanpa block dulu`() {
        val accounts = listOf(
            hub("banyak", "Banyak", manualIndex = 0,
                videoCount7d = 9),
            hub("sedikit", "Sedikit", manualIndex = 1,
                videoCount7d = 1),
            hub("block", "Block", manualIndex = 2,
                videoCount7d = 0, videoBlocked = true),
            hub("nol", "Nol", manualIndex = 3, videoCount7d = 0)
        )
        val visible = filterHubAccounts(
            accounts, "", HubFilter.ALL, HubSort.VIDEO_LEAST
        )
        assertEquals(
            listOf("nol", "sedikit", "banyak", "block"),
            visible.map { it.id }
        )
        // Pin tetap di atas semua urutan, termasuk ini.
        val pinned = accounts + hub(
            "pin", "Pin", pinned = true, manualIndex = 4,
            videoCount7d = 99, videoBlocked = true
        )
        assertEquals(
            "pin",
            filterHubAccounts(
                pinned, "", HubFilter.ALL, HubSort.VIDEO_LEAST
            ).first().id
        )
    }

    @Test
    fun `parse urutan tersimpan fallback aman`() {
        assertEquals(
            HubSort.VIDEO_LEAST, parseHubSort("VIDEO_LEAST")
        )
        assertEquals(HubSort.NAME_ASC, parseHubSort("RUSAK"))
        assertEquals(HubSort.NAME_ASC, parseHubSort(null))
        assertEquals(HubSort.NAME_ASC, parseHubSort(""))
    }
    @Test
    fun `akurasi plafon persisten reset token dan detik manual`() {
        val now = 1_800_000_000_000L
        var ledger = VideoLedger()
        ledger = recordAutoVideoClip(
            ledger, now - 2 * 3600_000L, 10.0, "aa", true
        )
        ledger = recordAutoVideoClip(
            ledger, now - 3600_000L, 5.0, "bb", true
        )
        ledger = applyVideoBlock(ledger, 24, now)
        assertEquals(1, ledger.observedCeilings.size)
        assertEquals(2, ledger.observedCeilings[0].clips)
        assertEquals(15.0, ledger.observedCeilings[0].seconds!!, 0.001)
        assertEquals(now, ledger.observedCeilings[0].atMs)
        // Plafon bertahan sesudah block kedaluwarsa.
        val later = sanitizeVideoLedger(
            ledger, now + 25 * 3600_000L
        )
        assertEquals(1, later.observedCeilings.size)
        assertEquals(null, later.block)
        assertEquals(
            0,
            clearObservedCeilings(later, now)
                .observedCeilings.size
        )
        // Reset token lampau tidak membersihkan block 7 hari.
        var blocked = VideoLedger(
            events = listOf(
                VideoEvent(now - 6 * 86400_000L, 10.0)
            ),
            block = VideoBlock(168, now - 3600_000L)
        )
        blocked = setWeeklyResetAt(
            blocked, now - 3600_000L, now
        )
        assertEquals(now - 3600_000L, blocked.weeklyResetAtMs)
        assertEquals(
            true, videoBlockActive(blocked, now)
        )
        // Reset jauh ditolak, nilai lama tetap.
        assertEquals(
            now - 3600_000L,
            setWeeklyResetAt(blocked, now + 9 * 86400_000L, now)
                .weeklyResetAtMs
        )
        // Manual +1 berdetik + hitungan burst.
        // Kronologis seperti pemakaian nyata: sanitasi
        // membuang catatan masa depan relatif waktu catat.
        var manual = addManualVideoClip(
            VideoLedger(), now - 2 * 3600_000L, 9999.0
        )
        manual = addManualVideoClip(
            manual, now - 1800_000L, 12.0
        )
        assertEquals(1, videoCount1h(manual, now))
        assertEquals(12.0, videoKnownSeconds1h(manual, now)!!, 0.001)
        assertEquals(2, videoCount24h(manual, now))
        assertEquals(12.0, videoKnownSeconds24h(manual, now)!!, 0.001)
        assertEquals(now - 1800_000L, videoLastRecordedMs(manual))
    }

    @Test
    fun `urutan video rantai 7 24 1 lru`() {
        val accounts = listOf(
            hub("lru-baru", "A", manualIndex = 0,
                videoCount7d = 2, videoCount24h = 1,
                videoLastRecordedMs = 9000L),
            hub("burst", "B", manualIndex = 1,
                videoCount7d = 2, videoCount24h = 1,
                videoCount1h = 1),
            hub("lru-lama", "C", manualIndex = 2,
                videoCount7d = 2, videoCount24h = 1,
                videoLastRecordedMs = 1000L),
            hub("harian", "D", manualIndex = 3,
                videoCount7d = 2, videoCount24h = 2),
            hub("mingguan", "E", manualIndex = 4,
                videoCount7d = 3)
        )
        assertEquals(
            listOf(
                "lru-lama", "lru-baru", "burst",
                "harian", "mingguan"
            ),
            filterHubAccounts(
                accounts, "", HubFilter.ALL,
                HubSort.VIDEO_LEAST
            ).map { it.id }
        )
    }
}
