package com.musedeck.app

/**
 * Hub akun ultra-compact + radar status agent + decision inbox.
 *
 * Modul murni (tanpa Android) supaya semua aturan bisa di-unit-test:
 * cari/filter/urut daftar akun, ringkasan chip, indeks fast-scroll
 * A-Z, klasifikasi status agent dari sinyal halaman, dan log
 * aktivitas ringkas.
 *
 * Kejujuran status: radar hanya membaca sinyal boolean dari halaman
 * akun itu sendiri (tombol Stop tampil, pasangan tombol
 * Allow/Deny tampil, kotak chat tampil) + panjang teks halaman
 * sebagai angka (bukan isinya) untuk mendeteksi kemajuan. Tidak
 * ada isi chat, token, atau kuota yang dibaca/ditampilkan —
 * tidak ada jalur resmi untuk angka kuota, dan mengarangnya
 * adalah kebohongan UI. "Senyap lama" memang dugaan: agent
 * bekerja lama tanpa perubahan halaman sama sekali.
 *
 * Persetujuan (approval) TIDAK PERNAH bisa diklik dari hub/inbox:
 * inbox hanya melompat ke akunnya, keputusan tetap diklik pengguna
 * sendiri di halaman Muse akun itu.
 */

// Baris hub HANYA ultra-compact: tidak ada mode kepadatan lain
// dan tidak ada toggle-nya. Target sentuh tetap >= 44dp.

/** Filter chip hub. NEEDS_DECISION = isi decision inbox. */
enum class HubFilter {
    ALL, AWAKE, SLEEPING, PINNED, WORKING, NEEDS_DECISION
}

/**
 * Urutan daftar. Akun Pin SELALU di atas pada semua urutan;
 * urutan terpilih berlaku di dalam kelompok pin dan non-pin.
 * MANUAL = urutan susunan pengguna (Pindah lebih awal/akhir).
 */
enum class HubSort {
    MANUAL, NAME_ASC, RECENT, STATUS,

    /**
     * Saran urutan video: akun tanpa tanda block video di atas,
     * lalu catatan klip 7 hari terendah. Bukan sisa kuota —
     * hanya catatan Deck (lihat VideoLedger.kt).
     */
    VIDEO_LEAST
}

/**
 * Bawaan urutan hub: Nama A-Z, supaya grup PIN + huruf A-Z dan
 * fast-scroll selalu masuk akal sejak pertama dibuka. Pilihan
 * tersimpan eksplisit pengguna tetap menang.
 */
fun parseHubSort(raw: String?): HubSort =
    HubSort.entries.firstOrNull { it.name == raw }
        ?: HubSort.NAME_ASC

/** Filter chip terakhir yang dipilih pengguna, awet restart. */
fun parseHubFilter(raw: String?): HubFilter =
    HubFilter.entries.firstOrNull { it.name == raw }
        ?: HubFilter.ALL

/** Status agent satu akun, dari sinyal halamannya sendiri. */
enum class AgentStatus {
    /** Belum ada bukti halaman (belum dibuka / halaman login). */
    UNKNOWN,

    /** Kotak chat tampil, agent tidak sedang bekerja. */
    IDLE,

    /** Tombol Stop tampil: agent sedang bekerja. */
    WORKING,

    /** Baru selesai dan belum dilihat pengguna. */
    DONE,

    /** Bekerja lama tanpa perubahan halaman: dugaan, bukan vonis. */
    STUCK_SUSPECTED,

    /** Halaman menunggu persetujuan pengguna. */
    WAITING_APPROVAL,

    /** Akun tidur: WebView mati, tidak ada yang dirender. */
    SLEEPING
}

/**
 * Butuh keputusan pengguna sekarang (isi decision inbox).
 * Senyap lama BUKAN keputusan: biasanya tugas panjang, dan
 * memasukkannya ke inbox bikin false alarm (Dre 2026-12-24).
 */
fun AgentStatus.needsDecision(): Boolean =
    this == AgentStatus.WAITING_APPROVAL

/** Potret ringan satu akun untuk hub (tanpa WebView, tanpa rahasia). */
data class HubAccount(
    val id: String,
    val name: String,
    val email: String,
    val pinned: Boolean,
    val sleeping: Boolean,
    val lastActiveMs: Long,
    val sessionStatus: SessionStatus,
    val agentStatus: AgentStatus,
    /** Posisi susunan manual pengguna (indeks di daftar akun). */
    val manualIndex: Int,
    /** Folder pengelompok akun, null = tanpa folder. */
    val folderId: String? = null,
    /**
     * Menunggu persetujuan yang kedaluwarsa tanpa bukti ulang:
     * status terlihat UNKNOWN, tapi untuk tidur massal tetap
     * busy — kedaluwarsa berarti "belum dibuktikan", bukan
     * "sudah ditangani".
     */
    val waitingExpired: Boolean = false,
    /** Klip tercatat di Deck per jendela (bukan kuota). */
    val videoCount1h: Int = 0,
    val videoCount24h: Int = 0,
    val videoCount7d: Int = 0,
    /** Klip tercatat terbaru (ms); 0 = belum pernah. */
    val videoLastRecordedMs: Long = 0L,
    /** Akun terdeteksi kena batas video (pesan block terlihat). */
    val videoBlocked: Boolean = false
)

/** Angka chip ringkasan hub. Semua dihitung, tidak ada yang dikarang. */
data class HubSummary(
    val total: Int,
    val awake: Int,
    val sleeping: Int,
    val pinned: Int,
    val working: Int,
    val needsDecision: Int
)

fun hubSummary(accounts: List<HubAccount>): HubSummary = HubSummary(
    total = accounts.size,
    awake = accounts.count { !it.sleeping },
    sleeping = accounts.count { it.sleeping },
    pinned = accounts.count { it.pinned },
    working = accounts.count {
        it.agentStatus == AgentStatus.WORKING ||
            it.agentStatus == AgentStatus.STUCK_SUSPECTED
    },
    needsDecision = accounts.count { it.agentStatus.needsDecision() }
)

/** Peringkat urutan STATUS: yang butuh manusia paling atas. */
private fun statusRank(status: AgentStatus): Int = when (status) {
    AgentStatus.WAITING_APPROVAL -> 0
    AgentStatus.WORKING -> 1
    AgentStatus.STUCK_SUSPECTED -> 2
    AgentStatus.DONE -> 3
    AgentStatus.IDLE -> 4
    AgentStatus.UNKNOWN -> 5
    AgentStatus.SLEEPING -> 6
}

/**
 * Cari (nama/email, tidak peka huruf) + filter chip + urut.
 * Pin selalu di atas. Hasil stabil: seri dipecah urutan manual
 * supaya baris tidak melompat-lompat antar render.
 */
fun filterHubAccounts(
    accounts: List<HubAccount>,
    query: String,
    filter: HubFilter,
    sort: HubSort
): List<HubAccount> {
    val q = query.trim().lowercase()
    val visible = accounts.filter { account ->
        val matchesQuery = q.isEmpty() ||
            account.name.lowercase().contains(q) ||
            account.email.lowercase().contains(q)
        val matchesFilter = when (filter) {
            HubFilter.ALL -> true
            HubFilter.AWAKE -> !account.sleeping
            HubFilter.SLEEPING -> account.sleeping
            HubFilter.PINNED -> account.pinned
            HubFilter.WORKING ->
                account.agentStatus == AgentStatus.WORKING ||
                    account.agentStatus ==
                    AgentStatus.STUCK_SUSPECTED
            HubFilter.NEEDS_DECISION ->
                account.agentStatus.needsDecision()
        }
        matchesQuery && matchesFilter
    }
    val withinGroup: Comparator<HubAccount> = when (sort) {
        HubSort.MANUAL -> compareBy { it.manualIndex }
        HubSort.NAME_ASC ->
            compareBy<HubAccount> { it.name.lowercase() }
                .thenBy { it.manualIndex }
        HubSort.RECENT ->
            compareByDescending<HubAccount> { it.lastActiveMs }
                .thenBy { it.manualIndex }
        HubSort.STATUS ->
            compareBy<HubAccount> { statusRank(it.agentStatus) }
                .thenByDescending { it.lastActiveMs }
                .thenBy { it.manualIndex }
        // Block paling bawah, lalu catatan 7 hari, 24 jam,
        // 1 jam terendah, lalu paling lama tidak tercatat
        // (LRU); seri dipecah urutan manual supaya stabil.
        HubSort.VIDEO_LEAST ->
            compareBy<HubAccount> { it.videoBlocked }
                .thenBy { it.videoCount7d }
                .thenBy { it.videoCount24h }
                .thenBy { it.videoCount1h }
                .thenBy { it.videoLastRecordedMs }
                .thenBy { it.manualIndex }
    }
    return visible.sortedWith(
        compareByDescending<HubAccount> { it.pinned }
            .then(withinGroup)
    )
}

/**
 * Label grup satu akun di daftar: blok Pin jadi grup "PIN"
 * sendiri di atas, sisanya huruf awal nama (A-Z), nama
 * non-huruf masuk "#".
 */
fun hubGroupLabel(account: HubAccount): String {
    if (account.pinned) return "PIN"
    val first = account.name.trim().firstOrNull()?.uppercaseChar()
    return if (first != null && first.isLetter()) {
        first.toString()
    } else {
        "#"
    }
}

/** Baris daftar hub: header grup atau akun (untuk recycle). */
sealed interface HubRow {
    data class Header(val label: String) : HubRow
    data class AccountRow(val account: HubAccount) : HubRow
}

/**
 * Sisipkan header grup (PIN, lalu A-Z) di daftar yang sedang
 * tampil. Header muncul tiap label grup berubah; pada urutan
 * Nama A-Z tiap huruf tepat sekali.
 */
fun hubRows(visible: List<HubAccount>): List<HubRow> {
    val rows = mutableListOf<HubRow>()
    var lastLabel: String? = null
    for (account in visible) {
        val label = hubGroupLabel(account)
        if (label != lastLabel) {
            rows.add(HubRow.Header(label))
            lastLabel = label
        }
        rows.add(HubRow.AccountRow(account))
    }
    return rows
}

/**
 * Indeks fast-scroll A-Z atas baris (header ikut terhitung):
 * pasangan label bagian -> indeks baris header bagian itu.
 * Grup PIN tampil sebagai "★" di rel fast-scroll.
 */
fun hubRowSections(
    rows: List<HubRow>
): List<Pair<String, Int>> {
    val sections = mutableListOf<Pair<String, Int>>()
    rows.forEachIndexed { index, row ->
        if (row is HubRow.Header) {
            val label = if (row.label == "PIN") "★" else row.label
            if (sections.none { it.first == label }) {
                sections.add(label to index)
            }
        }
    }
    return sections
}

/**
 * Indeks warna avatar akun: deterministik dari id (stabil
 * walau nama diganti), tersebar ke [paletteSize] warna.
 */
fun avatarColorIndex(id: String, paletteSize: Int): Int {
    if (paletteSize <= 0) return 0
    var hash = 0
    for (ch in id) hash = hash * 31 + ch.code
    return ((hash % paletteSize) + paletteSize) % paletteSize
}

/**
 * Sinyal halaman akun untuk radar: boolean saja + panjang teks
 * halaman (angka, bukan isi) sebagai bukti kemajuan/macet.
 */
data class AgentSignals(
    /** Tombol Stop tampil: generasi/agent sedang jalan. */
    val hasStopButton: Boolean,
    /** Pasangan Allow/Deny (atau teks menunggu persetujuan). */
    val hasApprovalPrompt: Boolean,
    /** Kotak chat tampil: sudah masuk halaman chat. */
    val hasComposer: Boolean,
    /** Panjang teks halaman; hanya dibandingkan berubah/tidak. */
    val pageTextLength: Int
)

/** Peristiwa transisi status yang layak masuk log + notifikasi. */
enum class AgentEvent { DONE, WAITING_APPROVAL, STUCK_SUSPECTED }

/** Bekerja tanpa perubahan halaman selama ini = senyap lama
 *  (biasanya tugas panjang). 10 menit false alarm. */
const val STUCK_AFTER_MS = 30L * 60L * 1000L

/**
 * Status menunggu persetujuan wajib dibuktikan ulang probe.
 * Tanpa probe segar selama ini, kartunya sudah ditangani atau
 * probe/halaman mati (auto-approve dimatikan, rute terblokir,
 * aplikasi di latar): status kedaluwarsa jadi UNKNOWN, bukan
 * menghantui inbox keputusan selamanya. Jendela sama dengan
 * desktop (WAITING_STALE_SECS); probe round-robin 8 akun/15
 * dtk membuktikan ulang ~50 akun di dalam jendela ini
 * (di atas ~96 akun intervalnya melewati jendela).
 */
const val WAITING_STALE_MS = 180_000L

/**
 * Mesin status radar per akun. Status DONE bertahan sampai
 * pengguna membuka akunnya (acknowledgeDone) atau agent bekerja
 * lagi. Tidur menghapus status: WebView mati tidak boleh
 * mengklaim agent selesai/macet.
 */
class AgentTracker {
    private class State {
        var status: AgentStatus = AgentStatus.UNKNOWN
        var workingSinceMs: Long = 0L
        var lastProgressMs: Long = 0L
        var lastTextLength: Int = -1
        var wasWorkingBeforeWaiting: Boolean = false
        var stuckReported: Boolean = false
        var lastProbeMs: Long = Long.MIN_VALUE
        var waitingExpiredReported: Boolean = false
    }

    private val states = mutableMapOf<String, State>()

    fun statusFor(
        accountId: String,
        sleeping: Boolean,
        nowMs: Long? = null
    ): AgentStatus {
        if (sleeping) return AgentStatus.SLEEPING
        val state = states[accountId] ?: return AgentStatus.UNKNOWN
        return effectiveStatus(state, nowMs)
    }

    /** Status terlihat: menunggu yang tak dibuktikan ulang
     *  probe dalam WAITING_STALE_MS kedaluwarsa jadi UNKNOWN. */
    private fun effectiveStatus(
        state: State,
        nowMs: Long?
    ): AgentStatus =
        if (state.status == AgentStatus.WAITING_APPROVAL &&
            nowMs != null &&
            nowMs - state.lastProbeMs > WAITING_STALE_MS
        ) {
            AgentStatus.UNKNOWN
        } else {
            state.status
        }

    /** Akun yang butuh keputusan (decision inbox), urut id stabil. */
    fun decisionAccountIds(nowMs: Long? = null): List<String> =
        states.entries
            .filter {
                effectiveStatus(it.value, nowMs).needsDecision()
            }
            .map { it.key }
            .sorted()

    /**
     * True sekali per akun saat status menunggunya menyeberang
     * ke kedaluwarsa, supaya loop probe me-refresh hub/badge
     * tanpa menunggu peristiwa lain.
     */
    /** Menunggu kedaluwarsa belum dibuktikan ulang (busy
     *  untuk tidur massal, lihat HubAccount.waitingExpired). */
    fun isWaitingExpired(accountId: String, nowMs: Long): Boolean {
        val state = states[accountId] ?: return false
        return state.status == AgentStatus.WAITING_APPROVAL &&
            effectiveStatus(state, nowMs) == AgentStatus.UNKNOWN
    }

    /** Akun menunggu kedaluwarsa, untuk probe segera. */
    fun expiredWaitingIds(nowMs: Long): List<String> =
        states.keys.filter { isWaitingExpired(it, nowMs) }

    fun takeExpiredWaiting(nowMs: Long): Boolean {
        var any = false
        for (state in states.values) {
            if (state.status == AgentStatus.WAITING_APPROVAL &&
                effectiveStatus(state, nowMs) ==
                AgentStatus.UNKNOWN &&
                !state.waitingExpiredReported
            ) {
                state.waitingExpiredReported = true
                any = true
            }
        }
        return any
    }

    /** Pengguna membuka akun: tanda Selesai dianggap sudah dilihat. */
    fun acknowledgeDone(accountId: String) {
        val state = states[accountId] ?: return
        if (state.status == AgentStatus.DONE) {
            state.status = AgentStatus.IDLE
        }
    }

    /** Akun tidur/dihapus: status lama tidak boleh hidup lagi. */
    fun forget(accountId: String) {
        states.remove(accountId)
    }

    /**
     * Satu probe halaman. Mengembalikan peristiwa transisi bila
     * status baru layak dicatat/dinotifikasi, selain itu null.
     * Probe berulang dengan sinyal sama tidak mengulang peristiwa.
     */
    fun onProbe(
        accountId: String,
        signals: AgentSignals,
        nowMs: Long
    ): AgentEvent? {
        val state = states.getOrPut(accountId) { State() }
        // Menunggu yang sudah kedaluwarsa sebelum probe ini:
        // transisi berikutnya bukan "baru disetujui" — jangan
        // tembak peristiwa DONE basi berjam-jam kemudian.
        val expiredWaiting =
            state.status == AgentStatus.WAITING_APPROVAL &&
                nowMs - state.lastProbeMs > WAITING_STALE_MS
        if (expiredWaiting && !signals.hasApprovalPrompt) {
            state.wasWorkingBeforeWaiting = false
            state.status = AgentStatus.UNKNOWN
        }
        state.lastProbeMs = nowMs
        state.waitingExpiredReported = false
        val previous = state.status
        return when {
            signals.hasApprovalPrompt -> {
                if (previous == AgentStatus.WORKING ||
                    previous == AgentStatus.STUCK_SUSPECTED
                ) {
                    state.wasWorkingBeforeWaiting = true
                }
                state.status = AgentStatus.WAITING_APPROVAL
                if (previous != AgentStatus.WAITING_APPROVAL) {
                    AgentEvent.WAITING_APPROVAL
                } else {
                    null
                }
            }
            signals.hasStopButton -> {
                val continuing = previous == AgentStatus.WORKING ||
                    previous == AgentStatus.STUCK_SUSPECTED ||
                    previous == AgentStatus.WAITING_APPROVAL
                if (previous == AgentStatus.WAITING_APPROVAL) {
                    // Baru disetujui pengguna: waktu menunggu
                    // bukan bukti macet, hitung progres dari sini.
                    state.lastProgressMs = nowMs
                    state.lastTextLength = signals.pageTextLength
                    state.stuckReported = false
                } else if (!continuing) {
                    state.workingSinceMs = nowMs
                    state.lastProgressMs = nowMs
                    state.lastTextLength = signals.pageTextLength
                    state.stuckReported = false
                } else if (signals.pageTextLength !=
                    state.lastTextLength
                ) {
                    // Halaman berubah = ada kemajuan, bukan macet.
                    state.lastProgressMs = nowMs
                    state.lastTextLength = signals.pageTextLength
                    state.stuckReported = false
                }
                val stuck = nowMs - state.workingSinceMs >=
                    STUCK_AFTER_MS &&
                    nowMs - state.lastProgressMs >= STUCK_AFTER_MS
                state.status = if (stuck) {
                    AgentStatus.STUCK_SUSPECTED
                } else {
                    AgentStatus.WORKING
                }
                if (stuck && !state.stuckReported) {
                    state.stuckReported = true
                    AgentEvent.STUCK_SUSPECTED
                } else {
                    null
                }
            }
            else -> {
                val finishedWork = previous == AgentStatus.WORKING ||
                    previous == AgentStatus.STUCK_SUSPECTED ||
                    (previous == AgentStatus.WAITING_APPROVAL &&
                        state.wasWorkingBeforeWaiting)
                state.wasWorkingBeforeWaiting = false
                when {
                    finishedWork && signals.hasComposer -> {
                        state.status = AgentStatus.DONE
                        AgentEvent.DONE
                    }
                    finishedWork -> {
                        // Berhenti bekerja tapi kotak chat hilang
                        // (mis. sesi berakhir): jangan klaim
                        // selesai, status jujurnya belum diketahui.
                        state.status = AgentStatus.UNKNOWN
                        null
                    }
                    previous == AgentStatus.DONE -> null
                    signals.hasComposer -> {
                        state.status = AgentStatus.IDLE
                        null
                    }
                    else -> {
                        state.status = AgentStatus.UNKNOWN
                        null
                    }
                }
            }
        }
    }
}

/** Jenis baris log aktivitas hub (tanpa isi chat, tanpa rahasia). */
enum class ActivityKind {
    DONE, WAITING_APPROVAL, STUCK_SUSPECTED,
    AUTO_APPROVED,
    SLEPT, WOKEN, BULK_SLEPT, BULK_WOKEN
}

data class ActivityEntry(
    val atMs: Long,
    val accountId: String,
    /** Nama saat peristiwa terjadi (akun bisa diganti nama). */
    val accountName: String,
    val kind: ActivityKind,
    /** Jumlah akun untuk peristiwa massal; 1 untuk tunggal. */
    val count: Int = 1
)

/** Log aktivitas dibatasi: yang lama gugur, bukan menumpuk. */
const val ACTIVITY_LOG_CAP = 60

fun appendActivity(
    log: List<ActivityEntry>,
    entry: ActivityEntry,
    cap: Int = ACTIVITY_LOG_CAP
): List<ActivityEntry> = (listOf(entry) + log).take(cap)

/**
 * Rencana tidur massal: akun yang agent-nya bekerja / menunggu
 * persetujuan TIDAK ikut ditidurkan (pekerjaan + keputusan
 * pending tidak boleh dibunuh tombol massal); mereka dilaporkan
 * sebagai dilewati supaya pengguna tahu persis.
 */
data class BulkSleepPlan(
    val sleepableIds: List<String>,
    val skippedBusyIds: List<String>
)

private fun isBusyAwake(account: HubAccount): Boolean =
    !account.sleeping && (
        account.agentStatus == AgentStatus.WORKING ||
            account.agentStatus == AgentStatus.STUCK_SUSPECTED ||
            account.agentStatus == AgentStatus.WAITING_APPROVAL ||
            account.waitingExpired
        )

fun bulkSleepPlan(visible: List<HubAccount>): BulkSleepPlan {
    val awake = visible.filter { !it.sleeping }
    val busy = awake.filter { isBusyAwake(it) }
    return BulkSleepPlan(
        sleepableIds = awake.filter { it !in busy }.map { it.id },
        skippedBusyIds = busy.map { it.id }
    )
}

/**
 * Rencana "tidurkan semua": SEMUA akun bangun tanpa peduli
 * saringan/pencarian, termasuk yang aktif dan yang sibuk.
 * Akun sibuk tetap dilaporkan terpisah supaya UI wajib
 * konfirmasi dulu sebelum menghentikan pekerjaan mereka —
 * satu klik hanya bila tidak ada yang sibuk.
 */
data class SleepAllPlan(
    val sleepIds: List<String>,
    val busyIds: List<String>
)

fun sleepAllPlan(all: List<HubAccount>): SleepAllPlan {
    val awake = all.filter { !it.sleeping }
    return SleepAllPlan(
        sleepIds = awake.map { it.id },
        busyIds = awake.filter { isBusyAwake(it) }.map { it.id }
    )
}

/** Rencana bangun massal: hanya akun tidur yang sedang tampil. */
fun bulkWakeIds(visible: List<HubAccount>): List<String> =
    visible.filter { it.sleeping }.map { it.id }

/**
 * Konfirmasi "tidurkan semua" wajib diulang bila keadaan
 * segar memuat identitas yang TIDAK disetujui pengguna:
 * akun sibuk baru (walau jumlah sibuk sama/lebih sedikit —
 * yang disetujui identitasnya, bukan angkanya) atau akun
 * bangun baru di luar daftar yang ditampilkan. Akun yang
 * berhenti sibuk / sudah tidur tidak memicu tanya ulang.
 */
fun sleepAllNeedsReconfirm(
    approved: SleepAllPlan,
    fresh: SleepAllPlan
): Boolean =
    !fresh.busyIds.all { it in approved.busyIds } ||
        !fresh.sleepIds.all { it in approved.sleepIds }
