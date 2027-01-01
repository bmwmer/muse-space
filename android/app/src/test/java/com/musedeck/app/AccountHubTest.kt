package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountHubTest {

    private fun hub(
        id: String,
        name: String,
        email: String = "",
        pinned: Boolean = false,
        sleeping: Boolean = false,
        lastActiveMs: Long = 0L,
        agentStatus: AgentStatus = AgentStatus.UNKNOWN,
        manualIndex: Int = 0
    ): HubAccount = HubAccount(
        id = id,
        name = name,
        email = email,
        pinned = pinned,
        sleeping = sleeping,
        lastActiveMs = lastActiveMs,
        sessionStatus = SessionStatus.MUSE_LOADED,
        agentStatus = agentStatus,
        manualIndex = manualIndex
    )

    @Test
    fun `pin selalu di atas pada semua urutan`() {
        val accounts = listOf(
            hub("a", "Alpha", manualIndex = 0, lastActiveMs = 900),
            hub("z", "Zulu", pinned = true, manualIndex = 1),
            hub("b", "Beta", manualIndex = 2, lastActiveMs = 100)
        )
        for (sort in HubSort.entries) {
            val visible = filterHubAccounts(
                accounts, "", HubFilter.ALL, sort
            )
            assertEquals("sort=$sort", "z", visible.first().id)
        }
        // Di dalam kelompok non-pin, urutan nama berlaku.
        val byName = filterHubAccounts(
            accounts, "", HubFilter.ALL, HubSort.NAME_ASC
        )
        assertEquals(listOf("z", "a", "b"), byName.map { it.id })
        // Urutan terakhir aktif: yang terbaru dulu.
        val byRecent = filterHubAccounts(
            accounts, "", HubFilter.ALL, HubSort.RECENT
        )
        assertEquals(listOf("z", "a", "b"), byRecent.map { it.id })
    }

    @Test
    fun `cari nama dan email tidak peka huruf`() {
        val accounts = listOf(
            hub("1", "Kerja", email = "boss@contoh.com"),
            hub("2", "Pribadi", email = "saya@contoh.com"),
            hub("3", "Cadangan")
        )
        assertEquals(
            listOf("1"),
            filterHubAccounts(
                accounts, "KERJA", HubFilter.ALL, HubSort.MANUAL
            ).map { it.id }
        )
        assertEquals(
            listOf("2"),
            filterHubAccounts(
                accounts, "saya@", HubFilter.ALL, HubSort.MANUAL
            ).map { it.id }
        )
        assertTrue(
            filterHubAccounts(
                accounts, "tidak-ada", HubFilter.ALL,
                HubSort.MANUAL
            ).isEmpty()
        )
    }

    @Test
    fun `filter chip dan ringkasan konsisten`() {
        val accounts = listOf(
            hub("1", "A", agentStatus = AgentStatus.WORKING),
            hub(
                "2", "B",
                agentStatus = AgentStatus.WAITING_APPROVAL
            ),
            hub(
                "3", "C", sleeping = true,
                agentStatus = AgentStatus.SLEEPING
            ),
            hub("4", "D", pinned = true),
            hub(
                "5", "E",
                agentStatus = AgentStatus.STUCK_SUSPECTED
            )
        )
        val summary = hubSummary(accounts)
        assertEquals(5, summary.total)
        assertEquals(4, summary.awake)
        assertEquals(1, summary.sleeping)
        assertEquals(1, summary.pinned)
        // Bekerja + diduga macet terhitung bekerja.
        assertEquals(2, summary.working)
        // Hanya menunggu persetujuan = perlu keputusan; senyap
        // lama biasanya tugas panjang, bukan false alarm.
        assertEquals(1, summary.needsDecision)

        fun ids(filter: HubFilter): Set<String> =
            filterHubAccounts(
                accounts, "", filter, HubSort.MANUAL
            ).map { it.id }.toSet()
        assertEquals(setOf("1", "2", "4", "5"), ids(HubFilter.AWAKE))
        assertEquals(setOf("3"), ids(HubFilter.SLEEPING))
        assertEquals(setOf("4"), ids(HubFilter.PINNED))
        assertEquals(setOf("1", "5"), ids(HubFilter.WORKING))
        assertEquals(
            setOf("2"), ids(HubFilter.NEEDS_DECISION)
        )
    }

    @Test
    fun `urutan status yang butuh manusia di atas`() {
        val accounts = listOf(
            hub(
                "sleep", "Tidur", sleeping = true,
                agentStatus = AgentStatus.SLEEPING, manualIndex = 0
            ),
            hub(
                "work", "Kerja",
                agentStatus = AgentStatus.WORKING, manualIndex = 1
            ),
            hub(
                "wait", "Tunggu",
                agentStatus = AgentStatus.WAITING_APPROVAL,
                manualIndex = 2
            ),
            hub(
                "done", "Beres",
                agentStatus = AgentStatus.DONE, manualIndex = 3
            )
        )
        val visible = filterHubAccounts(
            accounts, "", HubFilter.ALL, HubSort.STATUS
        )
        assertEquals(
            listOf("wait", "work", "done", "sleep"),
            visible.map { it.id }
        )
    }

    @Test
    fun `grup PIN lalu huruf A-Z dan fast scroll atas baris`() {
        val visible = listOf(
            hub("p", "Zulu", pinned = true),
            hub("1", "Alpha"),
            hub("2", "alfa"),
            hub("3", "Beta"),
            hub("4", "9cadangan")
        )
        assertEquals("PIN", hubGroupLabel(visible[0]))
        assertEquals("A", hubGroupLabel(visible[1]))
        assertEquals("#", hubGroupLabel(visible[4]))
        val rows = hubRows(visible)
        assertEquals(
            listOf(
                "PIN", "Zulu", "A", "Alpha", "alfa",
                "B", "Beta", "#", "9cadangan"
            ),
            rows.map { row ->
                when (row) {
                    is HubRow.Header -> row.label
                    is HubRow.AccountRow -> row.account.name
                }
            }
        )
        // Indeks fast-scroll menghitung header grup juga.
        assertEquals(
            listOf("★" to 0, "A" to 2, "B" to 5, "#" to 7),
            hubRowSections(rows)
        )
        assertTrue(hubRows(emptyList()).isEmpty())
        assertTrue(hubRowSections(emptyList()).isEmpty())
    }

    @Test
    fun `warna avatar deterministik dari id`() {
        assertEquals(
            avatarColorIndex("akun-1", 12),
            avatarColorIndex("akun-1", 12)
        )
        for (i in 1..200) {
            val index = avatarColorIndex("id-$i", 12)
            assertTrue(index in 0 until 12)
        }
        assertEquals(0, avatarColorIndex("x", 0))
    }

    @Test
    fun `daftar 200 akun tetap urut dan tersaring`() {
        val accounts = (1..200).map { i ->
            hub(
                id = "id$i",
                name = "Akun %03d".format(i),
                sleeping = i % 2 == 0,
                pinned = i == 200,
                manualIndex = i
            )
        }
        val visible = filterHubAccounts(
            accounts, "akun 1", HubFilter.AWAKE, HubSort.NAME_ASC
        )
        assertTrue(visible.isNotEmpty())
        assertTrue(visible.none { it.sleeping })
        // Pin (Akun 200) tidak cocok pencarian, jadi tidak tampil.
        assertTrue(visible.none { it.pinned })
        val all = filterHubAccounts(
            accounts, "", HubFilter.ALL, HubSort.NAME_ASC
        )
        assertEquals(200, all.size)
        assertEquals("id200", all.first().id)
    }

    private fun signals(
        stop: Boolean = false,
        approval: Boolean = false,
        composer: Boolean = true,
        length: Int = 1000
    ): AgentSignals = AgentSignals(
        hasStopButton = stop,
        hasApprovalPrompt = approval,
        hasComposer = composer,
        pageTextLength = length
    )

    @Test
    fun `radar bekerja lalu selesai sekali saja`() {
        val tracker = AgentTracker()
        assertNull(
            tracker.onProbe("a", signals(stop = true), 0L)
        )
        assertEquals(
            AgentStatus.WORKING, tracker.statusFor("a", false)
        )
        // Probe berulang tidak mengulang peristiwa.
        assertNull(
            tracker.onProbe(
                "a", signals(stop = true, length = 1200), 15_000L
            )
        )
        assertEquals(
            AgentEvent.DONE,
            tracker.onProbe("a", signals(length = 1500), 30_000L)
        )
        assertEquals(
            AgentStatus.DONE, tracker.statusFor("a", false)
        )
        assertNull(
            tracker.onProbe("a", signals(length = 1500), 45_000L)
        )
        // Dibuka pengguna: selesai dianggap sudah dilihat.
        tracker.acknowledgeDone("a")
        assertEquals(
            AgentStatus.IDLE, tracker.statusFor("a", false)
        )
    }

    @Test
    fun `radar menunggu persetujuan masuk inbox keputusan`() {
        val tracker = AgentTracker()
        tracker.onProbe("a", signals(stop = true), 0L)
        assertEquals(
            AgentEvent.WAITING_APPROVAL,
            tracker.onProbe(
                "a",
                signals(stop = true, approval = true),
                15_000L
            )
        )
        assertEquals(listOf("a"), tracker.decisionAccountIds())
        // Probe sama tidak mengulang peristiwa.
        assertNull(
            tracker.onProbe(
                "a",
                signals(stop = true, approval = true),
                30_000L
            )
        )
        // Persetujuan selesai + agent berhenti = selesai.
        assertEquals(
            AgentEvent.DONE,
            tracker.onProbe("a", signals(), 45_000L)
        )
        assertTrue(tracker.decisionAccountIds().isEmpty())
    }

    @Test
    fun `diduga macet hanya tanpa kemajuan lama`() {
        val tracker = AgentTracker()
        tracker.onProbe(
            "a", signals(stop = true, length = 1000), 0L
        )
        // Halaman terus berubah: bukan macet walau lama.
        assertNull(
            tracker.onProbe(
                "a",
                signals(stop = true, length = 2000),
                STUCK_AFTER_MS + 60_000L
            )
        )
        assertEquals(
            AgentStatus.WORKING, tracker.statusFor("a", false)
        )
        // Berhenti berubah selama ambang: diduga macet, sekali.
        val stuckAt = STUCK_AFTER_MS + 60_000L + STUCK_AFTER_MS
        assertEquals(
            AgentEvent.STUCK_SUSPECTED,
            tracker.onProbe(
                "a", signals(stop = true, length = 2000), stuckAt
            )
        )
        assertEquals(
            AgentStatus.STUCK_SUSPECTED,
            tracker.statusFor("a", false)
        )
        assertNull(
            tracker.onProbe(
                "a",
                signals(stop = true, length = 2000),
                stuckAt + 15_000L
            )
        )
        // Ada kemajuan lagi: kembali bekerja.
        assertNull(
            tracker.onProbe(
                "a",
                signals(stop = true, length = 2600),
                stuckAt + 30_000L
            )
        )
        assertEquals(
            AgentStatus.WORKING, tracker.statusFor("a", false)
        )
    }

    @Test
    fun `tidur menghapus status radar`() {
        val tracker = AgentTracker()
        tracker.onProbe(
            "a", signals(approval = true), 0L
        )
        assertEquals(listOf("a"), tracker.decisionAccountIds())
        tracker.forget("a")
        assertTrue(tracker.decisionAccountIds().isEmpty())
        assertEquals(
            AgentStatus.SLEEPING, tracker.statusFor("a", true)
        )
        assertEquals(
            AgentStatus.UNKNOWN, tracker.statusFor("a", false)
        )
    }

    @Test
    fun `halaman login bukan idle bukan selesai`() {
        val tracker = AgentTracker()
        assertNull(
            tracker.onProbe(
                "a", signals(composer = false), 0L
            )
        )
        assertEquals(
            AgentStatus.UNKNOWN, tracker.statusFor("a", false)
        )
    }

    @Test
    fun `tidur massal melewati yang bekerja dan menunggu`() {
        val visible = listOf(
            hub("1", "A", agentStatus = AgentStatus.IDLE),
            hub("2", "B", agentStatus = AgentStatus.WORKING),
            hub(
                "3", "C",
                agentStatus = AgentStatus.WAITING_APPROVAL
            ),
            hub(
                "4", "D", sleeping = true,
                agentStatus = AgentStatus.SLEEPING
            ),
            hub(
                "5", "E",
                agentStatus = AgentStatus.STUCK_SUSPECTED
            )
        )
        val plan = bulkSleepPlan(visible)
        assertEquals(listOf("1"), plan.sleepableIds)
        assertEquals(
            setOf("2", "3", "5"), plan.skippedBusyIds.toSet()
        )
        assertEquals(listOf("4"), bulkWakeIds(visible))
    }

    @Test
    fun `tidurkan semua mencakup sibuk tapi melaporkannya`() {
        val all = listOf(
            hub("1", "A", agentStatus = AgentStatus.IDLE),
            hub("2", "B", agentStatus = AgentStatus.WORKING),
            hub(
                "3", "C", sleeping = true,
                agentStatus = AgentStatus.SLEEPING
            ),
            hub(
                "4", "D",
                agentStatus = AgentStatus.UNKNOWN
            ).copy(waitingExpired = true)
        )
        val plan = sleepAllPlan(all)
        // Semua yang bangun ikut, termasuk sibuk + kedaluwarsa;
        // yang tidur tidak disentuh. Sibuk dilaporkan supaya
        // UI konfirmasi dulu, bukan membunuh diam-diam.
        assertEquals(listOf("1", "2", "4"), plan.sleepIds)
        assertEquals(setOf("2", "4"), plan.busyIds.toSet())
        assertTrue(sleepAllPlan(emptyList()).sleepIds.isEmpty())
    }

    @Test
    fun `tidurkan semua cek ulang identitas bukan angka`() {
        val approved = SleepAllPlan(
            sleepIds = listOf("1", "2"), busyIds = listOf("2")
        )
        // Sama persis / sibuk berkurang: tidak tanya ulang.
        assertFalse(sleepAllNeedsReconfirm(approved, approved))
        assertFalse(
            sleepAllNeedsReconfirm(
                approved,
                SleepAllPlan(listOf("1", "2"), emptyList())
            )
        )
        // Sibuk berganti identitas walau jumlah sama: tanya lagi.
        assertTrue(
            sleepAllNeedsReconfirm(
                approved,
                SleepAllPlan(listOf("1", "2"), listOf("1"))
            )
        )
        // Akun bangun baru di luar daftar disetujui: tanya lagi.
        assertTrue(
            sleepAllNeedsReconfirm(
                approved,
                SleepAllPlan(listOf("1", "2", "3"), listOf("2"))
            )
        )
    }

    @Test
    fun `log aktivitas dibatasi dan terbaru di atas`() {
        var log = emptyList<ActivityEntry>()
        repeat(ACTIVITY_LOG_CAP + 5) { i ->
            log = appendActivity(
                log,
                ActivityEntry(
                    atMs = i.toLong(),
                    accountId = "a$i",
                    accountName = "Akun $i",
                    kind = ActivityKind.DONE
                )
            )
        }
        assertEquals(ACTIVITY_LOG_CAP, log.size)
        assertEquals(
            (ACTIVITY_LOG_CAP + 4).toLong(), log.first().atMs
        )
    }

    @Test
    fun `parse urutan hub bawaan nama A-Z`() {
        assertEquals(HubSort.NAME_ASC, parseHubSort("NAME_ASC"))
        // Pilihan tersimpan eksplisit tetap menang.
        assertEquals(HubSort.MANUAL, parseHubSort("MANUAL"))
        assertEquals(HubSort.RECENT, parseHubSort("RECENT"))
        // Bawaan/rusak: Nama A-Z (grup PIN + A-Z masuk akal).
        assertEquals(HubSort.NAME_ASC, parseHubSort("rusak"))
        assertEquals(HubSort.NAME_ASC, parseHubSort(null))
    }

    @Test
    fun `berhenti tanpa kotak chat bukan selesai`() {
        val tracker = AgentTracker()
        tracker.onProbe("a", signals(stop = true), 0L)
        // Sesi berakhir di tengah kerja: jangan klaim selesai.
        assertNull(
            tracker.onProbe(
                "a", signals(composer = false), 15_000L
            )
        )
        assertEquals(
            AgentStatus.UNKNOWN, tracker.statusFor("a", false)
        )
    }

    @Test
    fun `menunggu lama lalu disetujui bukan macet`() {
        val tracker = AgentTracker()
        tracker.onProbe(
            "a", signals(stop = true, length = 1000), 0L
        )
        tracker.onProbe(
            "a",
            signals(stop = true, approval = true, length = 1000),
            15_000L
        )
        // Pengguna baru menyetujui sesudah ambang macet lewat:
        // waktu menunggu bukan bukti macet.
        assertNull(
            tracker.onProbe(
                "a",
                signals(stop = true, length = 1000),
                STUCK_AFTER_MS + 60_000L
            )
        )
        assertEquals(
            AgentStatus.WORKING, tracker.statusFor("a", false)
        )
    }

    @Test
    fun `menunggu basi kedaluwarsa tanpa probe segar`() {
        val tracker = AgentTracker()
        tracker.onProbe(
            "a", signals(stop = true, approval = true), 0L
        )
        assertEquals(
            AgentStatus.WAITING_APPROVAL,
            tracker.statusFor("a", false, WAITING_STALE_MS)
        )
        // Kartu ditangani saat probe mati / auto-approve
        // dimatikan: status tak boleh menghantui inbox.
        val staleAt = WAITING_STALE_MS + 1L
        assertEquals(
            AgentStatus.UNKNOWN,
            tracker.statusFor("a", false, staleAt)
        )
        assertTrue(tracker.decisionAccountIds(staleAt).isEmpty())
        assertTrue(tracker.isWaitingExpired("a", staleAt))
        assertEquals(
            listOf("a"), tracker.expiredWaitingIds(staleAt)
        )
        // Kedaluwarsa tetap busy untuk tidur massal.
        val plan = bulkSleepPlan(
            listOf(
                hub(
                    "a", "A",
                    agentStatus = AgentStatus.UNKNOWN
                ).copy(waitingExpired = true)
            )
        )
        assertTrue(plan.sleepableIds.isEmpty())
        assertEquals(listOf("a"), plan.skippedBusyIds)
        assertTrue(tracker.takeExpiredWaiting(staleAt))
        assertTrue(!tracker.takeExpiredWaiting(staleAt + 1L))
        // Probe hidup lagi tanpa prompt: bukan peristiwa
        // DONE basi, status jujurnya idle.
        assertNull(
            tracker.onProbe("a", signals(), staleAt + 15_000L)
        )
        assertEquals(
            AgentStatus.IDLE,
            tracker.statusFor("a", false, staleAt + 15_000L)
        )
        // Prompt yang masih hidup dibuktikan ulang probe:
        // tidak kedaluwarsa, tidak mengulang peristiwa.
        tracker.onProbe(
            "a",
            signals(stop = true, approval = true),
            staleAt + 30_000L
        )
        assertNull(
            tracker.onProbe(
                "a",
                signals(stop = true, approval = true),
                staleAt + 30_000L + WAITING_STALE_MS
            )
        )
        assertEquals(
            AgentStatus.WAITING_APPROVAL,
            tracker.statusFor(
                "a", false,
                staleAt + 30_000L + WAITING_STALE_MS
            )
        )
    }
}
