package com.musedeck.app

/**
 * Buku catatan video per akun — jujur, tanpa angka kuota karangan.
 *
 * Meta tidak mempublikasikan batas video dan halaman Usage hanya
 * memuat token mingguan, jadi Deck TIDAK pernah menampilkan "sisa
 * kuota". Yang dicatat hanya klip yang benar-benar terlihat di
 * Deck (otomatis dari probe halaman akun itu sendiri) plus
 * koreksi manual pengguna untuk klip di luar Deck. Label UI wajib
 * "tercatat di Deck", bukan sisa kuota.
 *
 * Modul murni (tanpa Android) supaya semua aturan bisa
 * di-unit-test: sanitasi data tersimpan, prune, hitung jendela
 * 24 jam / 7 hari, tanda block dari pesan batas video, perkiraan
 * buka lagi (dilabeli perkiraan), ambang peringatan pilihan
 * pengguna (bawaan kosong — tidak ada default dari angka
 * komunitas), dan pelacak klip terlihat untuk deteksi klip baru.
 *
 * Persistensi: [Store] menyimpan ledger ini di dalam entri akun
 * (events/block/threshold7d), jadi menghapus akun menghapus
 * ledgernya dan menidurkan akun tidak menyentuhnya.
 */

/** Sumber satu catatan klip. */
enum class VideoEventSource { AUTO, MANUAL }

/**
 * Satu klip tercatat. [seconds] null bila durasi tidak terbaca
 * (metadata belum dimuat / tidak wajar) — tidak pernah ditebak;
 * bila metadata datang belakangan, durasi klip yang sama
 * dilengkapi lewat [updateVideoClipDuration] tanpa hitung ulang.
 * [key] sidik jari hash src klip otomatis (bukan URL), supaya
 * pelengkapan durasi itu menempel ke catatan yang benar.
 */
data class VideoEvent(
    val tsMs: Long,
    val seconds: Double? = null,
    val source: VideoEventSource = VideoEventSource.AUTO,
    val key: String? = null
)

/**
 * Akun terdeteksi kena batas video. [windowHours] hanya
 * 1 / 24 / 168 (jendela yang disebut pesan block); [sinceMs]
 * waktu Deck pertama melihat pesan itu, bukan janji reset resmi.
 */
data class VideoBlock(
    val windowHours: Int,
    val sinceMs: Long
)

/**
 * Penekanan tanda block ulang sesudah reset manual, PERSISTEN
 * di Store: pesan lama yang sama (jendela + jumlah kemunculan
 * <= [count] di path yang sama) tidak boleh menandai lagi
 * sesudah aplikasi restart; kemunculan baru (jumlah naik)
 * tetap menandai. [pathKey] hash path halaman saat reset,
 * kosong = path tidak diketahui (berlaku di mana pun).
 */
data class VideoBlockSuppression(
    val windowHours: Int,
    val count: Int,
    val pathKey: String = ""
)

/**
 * Ledger satu akun. [threshold7d] ambang peringatan 7 hari
 * pilihan pengguna; null = tidak ada ambang (bawaan).
 */
/**
 * Standar terukur pribadi: klip/detik diketahui tercatat di
 * dalam jendela saat block jendela itu pertama terlihat;
 * pengamatan maksimum disimpan. Catatan Deck sendiri, bukan
 * batas resmi / sisa kuota.
 */
data class ObservedCeiling(
    val windowHours: Int,
    val clips: Int,
    val seconds: Double? = null,
    val atMs: Long
)

data class VideoLedger(
    val events: List<VideoEvent> = emptyList(),
    val block: VideoBlock? = null,
    val threshold7d: Int? = null,
    val blockSuppression: VideoBlockSuppression? = null,
    val observedCeilings: List<ObservedCeiling> = emptyList(),
    /**
     * Reset token mingguan dari layar Usage (epoch ms).
     * Terpisah dari batas video: lewatnya tidak pernah
     * membersihkan tanda block (perkiraan rolling = fail-safe).
     */
    val weeklyResetAtMs: Long? = null
)

/** Catatan lebih tua dari ini dibuang saat muat/simpan. */
const val VIDEO_LEDGER_RETENTION_MS = 30L * 24L * 60L * 60L * 1000L

/** Batas keras jumlah catatan per akun (yang terbaru menang). */
const val VIDEO_LEDGER_MAX_EVENTS = 500

/**
 * Durasi klip maksimum yang dipercaya (detik). Di atas ini /
 * NaN / tak hingga = durasi tidak diketahui, bukan angka raksasa
 * yang merusak jumlah detik.
 */
const val VIDEO_MAX_SECONDS = 3600.0

/** Toleransi jam miring: catatan sedikit di masa depan diterima. */
const val VIDEO_CLOCK_SKEW_MS = 5L * 60L * 1000L

/** Ambang 7 hari terbesar yang masuk akal untuk diisi pengguna. */
const val VIDEO_THRESHOLD_MAX = 10_000

/** Jendela block yang dikenal dari pesan batas video. */
val VIDEO_BLOCK_WINDOWS = setOf(1, 24, 168)

/** Bentuk sidik jari hash src/path dari probe (hex pendek). */
val VIDEO_KEY_REGEX = Regex("[0-9a-f]{1,16}")

/** Durasi sah atau null: hingga, positif, tidak raksasa. */
fun sanitizeVideoSeconds(raw: Double?): Double? =
    raw?.takeIf {
        it.isFinite() && it > 0.0 && it <= VIDEO_MAX_SECONDS
    }

/** Ambang sah atau null: bilangan bulat 1..[VIDEO_THRESHOLD_MAX]. */
fun sanitizeVideoThreshold(raw: Int?): Int? =
    raw?.takeIf { it in 1..VIDEO_THRESHOLD_MAX }

/**
 * Bersihkan ledger dari penyimpanan / sinyal halaman:
 * - catatan masa depan jauh (jam miring / data rusak) dibuang,
 *   yang sedikit di depan (<= toleransi) diterima;
 * - catatan lebih tua dari retensi 30 hari dibuang;
 * - durasi tidak wajar jadi null, catatannya tetap;
 * - urut waktu naik, dibatasi [VIDEO_LEDGER_MAX_EVENTS] terbaru;
 * - block hanya jendela dikenal + since masuk akal (tidak jauh
 *   di masa depan, tidak lebih tua dari retensi);
 * - ambang hanya bila sah.
 * Data rusak tidak pernah melempar dan tidak mengarang angka.
 */
fun sanitizeVideoLedger(
    ledger: VideoLedger,
    nowMs: Long
): VideoLedger {
    val oldest = nowMs - VIDEO_LEDGER_RETENTION_MS
    val newest = nowMs + VIDEO_CLOCK_SKEW_MS
    val events = ledger.events
        .filter { it.tsMs in oldest..newest }
        .map {
            it.copy(
                seconds = sanitizeVideoSeconds(it.seconds),
                key = it.key?.takeIf { key ->
                    key.matches(VIDEO_KEY_REGEX)
                }
            )
        }
        .sortedBy { it.tsMs }
        .takeLast(VIDEO_LEDGER_MAX_EVENTS)
    // Block yang perkiraan buka laginya sudah lewat =
    // kedaluwarsa: dibersihkan di sini supaya badge, urutan,
    // baris hub, dan dialog tidak pernah menampilkan block
    // basi selamanya. Perkiraan berjangkar ke sinceMs dan
    // hanya menghitung klip <= sinceMs (klip sesudahnya tidak
    // memperpanjang block lama).
    val block = ledger.block?.takeIf {
        it.windowHours in VIDEO_BLOCK_WINDOWS &&
            it.sinceMs in oldest..newest &&
            blockExpiryMs(events, it) > nowMs
    }
    // Kedaluwarsa -> penekanan, supaya frasa riwayat yang
    // sama tidak menandai ulang (paritas desktop).
    val expiredSuppression = ledger.block?.takeIf {
        it.windowHours in VIDEO_BLOCK_WINDOWS &&
            blockExpiryMs(events, it) <= nowMs
    }?.let {
        VideoBlockSuppression(it.windowHours, 99, "")
    }
    val suppression = ledger.blockSuppression?.takeIf {
        it.windowHours in VIDEO_BLOCK_WINDOWS &&
            it.count in 0..999 &&
            (it.pathKey.isEmpty() ||
                it.pathKey.matches(VIDEO_KEY_REGEX))
    }
    // Plafon teramati: jendela dikenal, nilai terbatas, satu
    // per jendela dengan pengamatan maksimum.
    val ceilings = ledger.observedCeilings
        .filter {
            it.windowHours in VIDEO_BLOCK_WINDOWS &&
                it.clips in 1..VIDEO_LEDGER_MAX_EVENTS &&
                it.atMs in 1..newest &&
                (it.seconds == null ||
                    (it.seconds.isFinite() && it.seconds > 0.0 &&
                        it.seconds <= VIDEO_LEDGER_MAX_EVENTS *
                            VIDEO_MAX_SECONDS))
        }
        .groupBy { it.windowHours }
        .values.map { group ->
            group.maxWithOrNull(
                compareBy<ObservedCeiling> { it.clips }
                    .thenBy { it.seconds ?: 0.0 }
            )!!
        }
        .sortedBy { it.windowHours }
    // Reset token mingguan hanya masuk akal dekat sekarang:
    // <=8 hari ke depan, <=7 hari lampau (paritas desktop).
    val weeklyReset = ledger.weeklyResetAtMs?.takeIf {
        it > nowMs - VIDEO_WINDOW_7D_MS &&
            it <= nowMs + 8L * VIDEO_WINDOW_24H_MS +
                VIDEO_CLOCK_SKEW_MS
    }
    return VideoLedger(
        events = events,
        block = block,
        threshold7d = sanitizeVideoThreshold(ledger.threshold7d),
        blockSuppression = suppression ?: expiredSuppression,
        observedCeilings = ceilings,
        weeklyResetAtMs = weeklyReset
    )
}

/** Jumlah klip tercatat dalam jendela (now-window, now+skew]. */
fun videoCountInWindow(
    ledger: VideoLedger,
    nowMs: Long,
    windowMs: Long
): Int {
    val from = nowMs - windowMs
    val to = nowMs + VIDEO_CLOCK_SKEW_MS
    return ledger.events.count { it.tsMs > from && it.tsMs <= to }
}

const val VIDEO_WINDOW_1H_MS = 60L * 60L * 1000L
const val VIDEO_WINDOW_24H_MS = 24L * 60L * 60L * 1000L
const val VIDEO_WINDOW_7D_MS = 7L * VIDEO_WINDOW_24H_MS

/** Klip tercatat 1 jam terakhir (burst). */
fun videoCount1h(ledger: VideoLedger, nowMs: Long): Int =
    videoCountInWindow(ledger, nowMs, VIDEO_WINDOW_1H_MS)

/** Klip tercatat 24 jam terakhir. */
fun videoCount24h(ledger: VideoLedger, nowMs: Long): Int =
    videoCountInWindow(ledger, nowMs, VIDEO_WINDOW_24H_MS)

/** Klip tercatat 7 hari terakhir. */
fun videoCount7d(ledger: VideoLedger, nowMs: Long): Int =
    videoCountInWindow(ledger, nowMs, VIDEO_WINDOW_7D_MS)

/**
 * Jumlah detik yang DIKETAHUI dari klip 7 hari terakhir; null
 * bila tidak ada satu pun durasi terbaca (jangan tampilkan 0
 * seolah-olah terukur).
 */
fun videoKnownSecondsInWindow(
    ledger: VideoLedger,
    nowMs: Long,
    windowMs: Long
): Double? {
    val from = nowMs - windowMs
    val to = nowMs + VIDEO_CLOCK_SKEW_MS
    val known = ledger.events
        .filter { it.tsMs > from && it.tsMs <= to }
        .mapNotNull { sanitizeVideoSeconds(it.seconds) }
    return if (known.isEmpty()) null else known.sum()
}

fun videoKnownSeconds1h(ledger: VideoLedger, nowMs: Long): Double? =
    videoKnownSecondsInWindow(ledger, nowMs, VIDEO_WINDOW_1H_MS)

fun videoKnownSeconds24h(ledger: VideoLedger, nowMs: Long): Double? =
    videoKnownSecondsInWindow(ledger, nowMs, VIDEO_WINDOW_24H_MS)

fun videoKnownSeconds7d(ledger: VideoLedger, nowMs: Long): Double? =
    videoKnownSecondsInWindow(ledger, nowMs, VIDEO_WINDOW_7D_MS)

/** Klip tercatat terbaru (epoch ms); null = belum ada.
 *  Tiebreak urutan video: paling lama tidak tercatat dulu. */
fun videoLastRecordedMs(ledger: VideoLedger): Long? =
    ledger.events.maxOfOrNull { it.tsMs }

/**
 * Tidak ada gerbang visibilitas baris hub: nol klip tercatat
 * adalah keadaan nyata yang SELALU tampil (menyembunyikan
 * keadaan kosong membuat fiturnya tidak ketemu sama sekali,
 * screenshot pemilik 2026-12-31; paritas desktop).
 */

/**
 * Peringatan ambang: catatan 7 hari MENCAPAI ambang pilihan
 * pengguna (>=, sama dengan desktop). Tanpa ambang tidak
 * pernah memperingatkan.
 */
fun videoThresholdExceeded(
    ledger: VideoLedger,
    nowMs: Long
): Boolean {
    val threshold = ledger.threshold7d ?: return false
    return videoCount7d(ledger, nowMs) >= threshold
}

/**
 * Catat satu klip baru yang terlihat otomatis. Hanya klip
 * yang tercatat saat halaman dekat bawah ([clearsBlock],
 * ditentukan pelacak) yang membuktikan block sudah lewat dan
 * membersihkan tanda block + penekanan reset manual; klip
 * yang muncul selagi pengguna scroll ke atas (riwayat)
 * tidak pernah membersihkan block. Durasi disanitasi;
 * hasil di-prune/dibatasi.
 */
fun recordAutoVideoClip(
    ledger: VideoLedger,
    nowMs: Long,
    seconds: Double?,
    key: String? = null,
    clearsBlock: Boolean = false
): VideoLedger = sanitizeVideoLedger(
    ledger.copy(
        events = ledger.events + VideoEvent(
            tsMs = nowMs,
            seconds = sanitizeVideoSeconds(seconds),
            source = VideoEventSource.AUTO,
            key = key
        ),
        block = if (clearsBlock) null else ledger.block,
        blockSuppression = if (clearsBlock) {
            null
        } else {
            ledger.blockSuppression
        }
    ),
    nowMs
)

/**
 * Lengkapi durasi klip tercatat yang sama ([key] hash src)
 * sesudah metadata-nya termuat: catatan terbaru ber-key itu
 * yang durasinya masih kosong diisi, TANPA catatan baru dan
 * tanpa membersihkan block. Tidak ada catatan cocok / durasi
 * sudah diketahui / durasi tidak sah = tidak berubah.
 */
fun updateVideoClipDuration(
    ledger: VideoLedger,
    key: String,
    seconds: Double?,
    nowMs: Long
): VideoLedger {
    val known = sanitizeVideoSeconds(seconds)
        ?: return sanitizeVideoLedger(ledger, nowMs)
    val clean = sanitizeVideoLedger(ledger, nowMs)
    val index = clean.events.indexOfLast {
        it.key == key && it.seconds == null &&
            it.source == VideoEventSource.AUTO
    }
    if (index < 0) return clean
    return clean.copy(
        events = clean.events.mapIndexed { i, event ->
            if (i == index) event.copy(seconds = known)
            else event
        }
    )
}

/**
 * Koreksi manual +1 (klip di luar Deck). Tidak membersihkan
 * block: hanya klip otomatis yang membuktikan block lewat.
 */
fun addManualVideoClip(
    ledger: VideoLedger,
    nowMs: Long,
    seconds: Double? = null
): VideoLedger = sanitizeVideoLedger(
    ledger.copy(
        events = ledger.events + VideoEvent(
            tsMs = nowMs,
            seconds = sanitizeVideoSeconds(seconds),
            source = VideoEventSource.MANUAL
        )
    ),
    nowMs
)

/** Reset standar plafon teramati oleh pengguna. */
fun clearObservedCeilings(
    ledger: VideoLedger,
    nowMs: Long
): VideoLedger = sanitizeVideoLedger(
    ledger.copy(observedCeilings = emptyList()), nowMs
)

/** Simpan reset token mingguan dari Usage; di luar rentang
 *  masuk akal ditolak sanitasi, tidak dikarang. */
fun setWeeklyResetAt(
    ledger: VideoLedger,
    atMs: Long,
    nowMs: Long
): VideoLedger {
    // Di luar rentang: tolak, nilai lama tetap (paritas
    // desktop set_weekly_reset_at).
    if (atMs <= nowMs - VIDEO_WINDOW_7D_MS ||
        atMs > nowMs + 8L * VIDEO_WINDOW_24H_MS +
            VIDEO_CLOCK_SKEW_MS
    ) {
        return sanitizeVideoLedger(ledger, nowMs)
    }
    return sanitizeVideoLedger(
        ledger.copy(weeklyResetAtMs = atMs), nowMs
    )
}

/**
 * Koreksi manual -1: buang catatan terbaru (apa pun sumbernya,
 * supaya koreksi palsu maupun deteksi otomatis keliru sama-sama
 * bisa dibatalkan). Kosong = tidak berubah, tidak negatif.
 * Mengembalikan ledger baru; pemanggil membandingkan jumlah
 * untuk tahu apakah ada yang terbuang.
 */
fun removeLatestVideoClip(
    ledger: VideoLedger,
    nowMs: Long
): VideoLedger {
    val clean = sanitizeVideoLedger(ledger, nowMs)
    if (clean.events.isEmpty()) return clean
    return clean.copy(events = clean.events.dropLast(1))
}

/** Atur/hapus ambang 7 hari; nilai tidak sah = tidak berubah. */
fun setVideoThreshold(
    ledger: VideoLedger,
    threshold: Int?,
    nowMs: Long
): VideoLedger {
    if (threshold != null &&
        sanitizeVideoThreshold(threshold) == null
    ) {
        return sanitizeVideoLedger(ledger, nowMs)
    }
    return sanitizeVideoLedger(
        ledger.copy(threshold7d = threshold), nowMs
    )
}

/**
 * Tandai block dari pesan batas video yang terlihat probe.
 * Jendela tidak dikenal diabaikan. Pesan yang sama terlihat
 * berulang (probe berkala membaca riwayat yang sama) TIDAK
 * menggeser [VideoBlock.sinceMs]; jendela berbeda mengganti
 * tanda dengan since=sekarang.
 */
fun applyVideoBlock(
    ledger: VideoLedger,
    windowHours: Int,
    nowMs: Long
): VideoLedger {
    // Sanitasi dulu: block kedaluwarsa gugur, jadi pesan
    // baru berjendela sama sesudah kedaluwarsa menandai
    // dengan since baru, bukan menempel ke since lama.
    val clean = sanitizeVideoLedger(ledger, nowMs)
    if (windowHours !in VIDEO_BLOCK_WINDOWS) return clean
    val current = clean.block
    if (current != null && current.windowHours == windowHours) {
        return clean
    }
    if (current != null && current.windowHours > windowHours) {
        // Jendela lebih pendek tidak memendekkan block aktif
        // yang lebih panjang.
        return clean
    }
    // Kemunculan baru yang menandai melewati penekanan reset
    // manual: penekanannya selesai. Plafon teramati persisten
    // dilipat dari klip tercatat di jendela ini saat block
    // pertama terlihat (maksimum disimpan).
    val windowMs = windowHours.toLong() * 60L * 60L * 1000L
    val atBlock = clean.events.filter {
        it.tsMs > nowMs - windowMs && it.tsMs <= nowMs
    }
    val ceilings = if (atBlock.isEmpty()) {
        clean.observedCeilings
    } else {
        val known = atBlock.mapNotNull {
            sanitizeVideoSeconds(it.seconds)
        }
        val entry = ObservedCeiling(
            windowHours = windowHours,
            clips = atBlock.size,
            seconds = if (known.isEmpty()) null else known.sum(),
            atMs = nowMs
        )
        val prev = clean.observedCeilings.firstOrNull {
            it.windowHours == windowHours
        }
        if (prev != null &&
            (prev.clips > entry.clips ||
                (prev.clips == entry.clips &&
                    (prev.seconds ?: 0.0) >= (entry.seconds ?: 0.0)))
        ) {
            clean.observedCeilings
        } else {
            (clean.observedCeilings.filter {
                it.windowHours != windowHours
            } + entry).sortedBy { it.windowHours }
        }
    }
    return sanitizeVideoLedger(
        clean.copy(
            block = VideoBlock(windowHours, nowMs),
            blockSuppression = null,
            observedCeilings = ceilings
        ),
        nowMs
    )
}

/**
 * Reset block manual oleh pengguna. Penekanan tanda ulang
 * disimpan PERSISTEN di ledger ([VideoBlockSuppression]):
 * pesan lama yang sama tidak menandai lagi walau aplikasi
 * restart, kemunculan baru (jumlah naik) tetap menandai.
 * [seenWindow]/[seenCount]/[seenPath] = pesan terakhir yang
 * terlihat probe; bila probe belum melihat apa pun (akun
 * tidur / baru restart), jendela block yang di-reset dengan
 * jumlah minimal 1 yang ditekan.
 */
fun clearVideoBlock(
    ledger: VideoLedger,
    nowMs: Long,
    seenWindow: Int = 0,
    seenCount: Int = 0,
    seenPath: String = ""
): VideoLedger {
    val clean = sanitizeVideoLedger(ledger, nowMs)
    val window = when {
        seenWindow in VIDEO_BLOCK_WINDOWS -> seenWindow
        clean.block != null -> clean.block.windowHours
        else -> 0
    }
    val suppression = if (window == 0) {
        clean.blockSuppression
    } else {
        VideoBlockSuppression(
            windowHours = window,
            count = if (seenWindow == window) {
                seenCount.coerceIn(0, 999)
            } else {
                1
            },
            pathKey = if (seenWindow == window) seenPath else ""
        )
    }
    return sanitizeVideoLedger(
        clean.copy(block = null, blockSuppression = suppression),
        nowMs
    )
}

/**
 * Perkiraan buka lagi, berjangkar ke [VideoBlock.sinceMs]:
 * klip tercatat tertua di dalam jendela block
 * (since-window, since] + durasi jendela; klip sesudah since
 * tidak dihitung. Tanpa klip tercatat di jendela itu,
 * jangkarnya since itu sendiri + jendela (sama dengan
 * desktop) supaya block selalu punya titik kedaluwarsa dan
 * tidak menggantung selamanya. Ini PERKIRAAN dari catatan
 * Deck saja (klip di luar Deck tidak terlihat) dan UI wajib
 * melabelinya begitu.
 */
private fun blockEstimateMs(
    events: List<VideoEvent>,
    block: VideoBlock
): Long? {
    val windowMs = block.windowHours.toLong() * 60L * 60L * 1000L
    val oldestInWindow = events
        .filter {
            it.tsMs > block.sinceMs - windowMs &&
                it.tsMs <= block.sinceMs
        }
        .minOfOrNull { it.tsMs }
    // Tanpa jangkar klip tercatat: perkiraan tidak diketahui,
    // bukan dikarang dari since (paritas desktop).
    return oldestInWindow?.plus(windowMs)
}

/** Batas kedaluwarsa marker: perkiraan, atau since+jendela. */
private fun blockExpiryMs(
    events: List<VideoEvent>,
    block: VideoBlock
): Long = blockEstimateMs(events, block)
    ?: (block.sinceMs +
        block.windowHours.toLong() * 60L * 60L * 1000L)

/** Kapan klip tercatat tertua keluar jendela (hitungan
 * turun satu); null bila jendela kosong. Bukan janji reset. */
fun videoNextFreeMs(
    ledger: VideoLedger,
    nowMs: Long,
    windowMs: Long
): Long? = ledger.events
    .filter { it.tsMs > nowMs - windowMs }
    .minOfOrNull { it.tsMs }
    ?.plus(windowMs)

/** Klip tercatat di dalam jendela block saat block pertama
 * terlihat: plafon teramati dari catatan Deck. */
fun videoBlockClipsAtBlock(ledger: VideoLedger): Int? {
    val block = ledger.block ?: return null
    val windowMs = block.windowHours.toLong() * 60L * 60L * 1000L
    return ledger.events.count {
        it.tsMs > block.sinceMs - windowMs &&
            it.tsMs <= block.sinceMs
    }
}

/** Detik diketahui dari klip-klip itu; null bila tak ada. */
fun videoBlockSecondsAtBlock(ledger: VideoLedger): Double? {
    val block = ledger.block ?: return null
    val windowMs = block.windowHours.toLong() * 60L * 60L * 1000L
    val known = ledger.events
        .filter {
            it.tsMs > block.sinceMs - windowMs &&
                it.tsMs <= block.sinceMs
        }
        .mapNotNull { sanitizeVideoSeconds(it.seconds) }
    return if (known.isEmpty()) null else known.sum()
}

/** Batas paling lambat tanda block bersih: since + jendela. */
fun videoBlockLatestUntilMs(ledger: VideoLedger): Long? =
    ledger.block?.let {
        it.sinceMs + it.windowHours.toLong() * 60L * 60L * 1000L
    }

/** Perkiraan buka lagi block saat ini; null tanpa block. */
fun videoBlockReopenEstimateMs(ledger: VideoLedger): Long? =
    ledger.block?.let { blockEstimateMs(ledger.events, it) }

/**
 * Block masih aktif hanya selagi perkiraan buka laginya di
 * masa depan. Badge, urutan VIDEO_LEAST, warna baris, dan
 * dialog semuanya wajib memakai ini (atau ledger tersanitasi,
 * yang membuang block kedaluwarsa) — bukan sekadar
 * `block != null`.
 */
fun videoBlockActive(ledger: VideoLedger, nowMs: Long): Boolean {
    val block = ledger.block ?: return false
    if (block.windowHours !in VIDEO_BLOCK_WINDOWS) return false
    return blockExpiryMs(ledger.events, block) > nowMs
}

/**
 * Satu klip yang dilaporkan probe halaman: [key] sidik jari
 * src (hash, bukan URL — URL klip tidak pernah keluar
 * halaman), [seconds] durasi terbaca atau null, [width]/
 * [height] dimensi video (0 = tidak terbaca), [blob] src
 * blob: (hash-nya berganti tiap remount elemen).
 */
data class VideoClipSignal(
    val key: String,
    val seconds: Double?,
    val width: Int = 0,
    val height: Int = 0,
    val blob: Boolean = false
)

/** Hasil satu scan probe untuk satu akun. */
data class VideoScanResult(
    /** Klip yang benar-benar baru pada scan ini (boleh dicatat). */
    val newClips: List<VideoClipSignal>,
    /**
     * Jendela block (jam) yang layak ditandai dari scan ini,
     * atau null. Hanya kemunculan pesan yang BERTAMBAH sesudah
     * baseline yang menandai; frasa riwayat pada scan pertama
     * / pindah chat / sesudah reset manual tidak pernah.
     */
    val blockWindowHours: Int?,
    /**
     * Durasi yang baru terbaca untuk klip ber-key sama yang
     * mungkin sudah tercatat tanpa durasi: lengkapi catatan
     * lama, jangan hitung ulang, jangan bersihkan block.
     */
    val durationUpdates: List<VideoClipSignal> = emptyList(),
    /**
     * Klip baru tercatat saat halaman dekat bawah: bukti
     * block sudah lewat, jadi catatan klip scan ini boleh
     * membersihkan tanda block. Klip riwayat selagi scroll
     * ke atas tidak pernah sampai ke sini.
     */
    val clearsBlock: Boolean = false
)

/** Klip terbanyak yang di-scan probe per putaran (halaman panjang). */
const val VIDEO_SCAN_MAX_CLIPS = 30

/**
 * Klip baru terbanyak yang dicatat dari satu scan. Generasi
 * asli muncul satu-dua per putaran probe; lebih dari itu
 * hampir pasti render riwayat.
 */
const val VIDEO_SCAN_MAX_NEW = 2

/**
 * Banjir klip "baru" sekaligus di atas ini = render riwayat
 * (virtualisasi memuat ulang), bukan generasi: catat NOL dan
 * tanam semuanya sebagai terlihat, jangan catat sebagian
 * yang palsu.
 */
const val VIDEO_SCAN_FLOOD_LIMIT = 5

/** Sidik jari src yang disimpan per akun (FIFO). */
const val VIDEO_SEEN_MAX = 1000

/**
 * Pelacak klip terlihat per akun (di memori saja, kecuali
 * penekanan reset manual yang persisten di ledger).
 *
 * Aturan anti-riwayat: scan pertama, dan scan pertama sesudah
 * pindah halaman/chat (path berubah), hanya menanam baseline —
 * klip lama yang sudah ada di halaman tidak pernah dihitung,
 * dan frasa block di riwayat tidak pernah ditandai. Scan
 * berikutnya di path yang sama: klip dengan sidik jari src
 * yang belum pernah terlihat = klip baru, HANYA bila halaman
 * dekat bawah (klip generasi muncul di bawah; selagi pengguna
 * scroll ke atas, klip "baru" adalah riwayat yang termuat
 * virtualisasi — ditanam sebagai terlihat, tidak dicatat,
 * dan tidak jadi baru saat pengguna kembali ke bawah).
 * Banjir klip baru sekaligus juga tidak dicatat (render
 * riwayat). Sinyal duplikat tidak menghitung dua kali.
 *
 * Remount: src berganti hash tiap elemen dibuat ulang /
 * URL bertanda tangan berotasi, jadi klip "baru" yang
 * durasi+dimensinya sama dengan klip terlihat yang sudah
 * tidak ada di halaman
 * dianggap remount klip yang sama (dedupe sesi), bukan klip
 * baru. Bila klip lamanya masih di halaman, klip kedua
 * berdurasi sama tetap klip asli dan dicatat.
 *
 * Pesan block: hanya jumlah kemunculan per jendela yang
 * NAIK di atas high-water mark path yang sama yang menandai
 * (kemunculan baru; hilang-lalu-kembali bukan baru). Penekanan reset manual persisten dari ledger
 * ([restoreSuppression]) ikut menahan: jumlah <= yang ditekan
 * tidak menandai walau aplikasi restart; jumlah naik
 * menandai lagi.
 */
class VideoSeenTracker {
    private var baselined = false
    private var settleScans = 0
    private var lastPathKey: String? = null

    // key -> durasi diketahui (null = belum terbaca).
    private val seen = LinkedHashMap<String, Double?>()

    // Tanda tangan remount blob sesi ini:
    // "durasi|WxH" -> key terakhir yang memakainya.
    private val blobSignatures = LinkedHashMap<String, String>()

    // Jumlah pesan block per jendela pada scan sebelumnya
    // di path ini: hanya kenaikan di atasnya yang
    // kemunculan baru. Per jendela, supaya ganti jendela
    // dengan jumlah total sama tetap terdeteksi.
    private var prevBlockCounts: Map<Int, Int> = emptyMap()

    // Penekanan reset manual persisten (dari ledger/Store).
    private var suppression: VideoBlockSuppression? = null

    /** Pesan block terakhir terlihat (untuk reset manual). */
    var lastBlockWindow: Int = 0
        private set
    var lastBlockCount: Int = 0
        private set
    var lastBlockPath: String = ""
        private set

    /**
     * Sinkronkan penekanan reset manual persisten dari ledger
     * akun ini sebelum scan (bertahan melewati restart).
     */
    fun restoreSuppression(value: VideoBlockSuppression?) {
        suppression = value
    }

    /**
     * Penekanan untuk disimpan persisten saat pengguna
     * me-reset block sekarang; null bila probe belum pernah
     * melihat pesan block di sesi ini.
     */
    fun currentBlockSuppression(): VideoBlockSuppression? =
        if (lastBlockWindow in VIDEO_BLOCK_WINDOWS) {
            VideoBlockSuppression(
                lastBlockWindow, lastBlockCount, lastBlockPath
            )
        } else {
            null
        }

    /**
     * Pengguna me-reset block manual: pesan yang sama tidak
     * boleh menandai ulang. Pemanggil wajib menyimpan
     * [currentBlockSuppression] ke ledger supaya penekanan
     * ini bertahan melewati restart.
     */
    fun suppressCurrentBlock() {
        currentBlockSuppression()?.let { suppression = it }
    }

    private fun isSuppressed(
        path: String,
        window: Int,
        count: Int
    ): Boolean {
        val value = suppression ?: return false
        return value.windowHours == window &&
            (value.pathKey.isEmpty() || value.pathKey == path) &&
            count <= value.count
    }

    private fun blobSignature(clip: VideoClipSignal): String? {
        val seconds = clip.seconds ?: return null
        // Remount blob maupun rotasi URL bertanda tangan:
        // dimensi asli wajib, sidik 0x0 cocok ke semua klip.
        if (clip.width <= 0 || clip.height <= 0) {
            return null
        }
        val rounded = Math.round(seconds * 10.0) / 10.0
        return "$rounded|${clip.width}x${clip.height}"
    }

    /**
     * Proses satu scan. [clips] sudah divalidasi pemanggil
     * (kunci berbentuk hash, durasi disanitasi di sini juga).
     * [blockWindowHours] 0 = tidak ada pesan block terlihat;
     * [blockCount] jumlah kemunculan pesan itu di ekor halaman.
     * [nearBottom] halaman dekat bawah (terdeteksi probe);
     * tidak terdeteksi = false = klip baru tidak dicatat.
     */
    fun onScan(
        pathKey: String,
        clips: List<VideoClipSignal>,
        blockWindowHours: Int,
        blockCount: Int,
        nearBottom: Boolean = false,
        blockCounts: Map<Int, Int>? = null
    ): VideoScanResult {
        val bounded = clips
            .filter { it.key.isNotEmpty() }
            .distinctBy { it.key }
            .take(VIDEO_SCAN_MAX_CLIPS)
            .map {
                it.copy(
                    seconds = sanitizeVideoSeconds(it.seconds),
                    width = it.width.coerceIn(0, 10_000),
                    height = it.height.coerceIn(0, 10_000)
                )
            }
        val window = if (blockWindowHours in VIDEO_BLOCK_WINDOWS) {
            blockWindowHours
        } else {
            0
        }
        val counts = (blockCounts ?: mapOf(window to blockCount))
            .filterKeys { it in VIDEO_BLOCK_WINDOWS }
            .mapValues { it.value.coerceIn(0, 999) }
        val count = counts[window] ?: blockCount.coerceIn(0, 99)
        // Jendela terpanjang yang terlihat = yang ditekan
        // saat reset manual.
        lastBlockWindow = counts.filterValues { it > 0 }
            .keys.maxOrNull() ?: window
        lastBlockCount = counts[lastBlockWindow] ?: count
        lastBlockPath = pathKey

        // Durasi baru terbaca untuk key yang durasinya belum
        // diketahui (termasuk baseline sesudah restart):
        // pemanggil melengkapi catatan lama ber-key sama,
        // tanpa hitung ulang. Klip yang dicatat scan ini
        // dikeluarkan lagi di bawah.
        val durationUpdates = bounded.filter {
            it.seconds != null && seen[it.key] == null
        }

        val firstEver = !baselined
        val pathChanged = baselined && pathKey != lastPathKey
        if (pathChanged) settleScans = 0
        lastPathKey = pathKey

        if (firstEver || pathChanged) {
            // Scan kosong pertama bisa skeleton sebelum
            // riwayat render: tanam ulang sekali lagi supaya
            // riwayat asinkron tidak terhitung baru.
            if (bounded.isEmpty() &&
                counts.values.all { it == 0 } &&
                settleScans < 1
            ) {
                settleScans += 1
                prevBlockCounts = counts
                return VideoScanResult(
                    newClips = emptyList(),
                    blockWindowHours = null,
                    durationUpdates = durationUpdates
                )
            }
            settleScans = 0
            baselined = true
            // Baseline: tanam semua yang terlihat, hitung nol,
            // frasa block riwayat TIDAK ditandai — hanya
            // kemunculan bertambah sesudah ini yang menandai.
            remember(bounded)
            rememberBlobSignatures(bounded)
            prevBlockCounts = counts
            return VideoScanResult(
                newClips = emptyList(),
                blockWindowHours = null,
                durationUpdates = durationUpdates
            )
        }

        val boundedKeys = bounded.map { it.key }.toSet()
        val fresh = mutableListOf<VideoClipSignal>()
        val remounted = mutableListOf<VideoClipSignal>()
        for (clip in bounded) {
            if (clip.key in seen) continue
            val signature = blobSignature(clip)
            val previousKey = signature?.let {
                blobSignatures[it]
            }
            if (signature != null && previousKey != null &&
                previousKey != clip.key &&
                previousKey !in boundedKeys
            ) {
                // Remount blob klip yang sama: tanam key baru
                // sebagai terlihat, jangan catat lagi.
                remounted.add(clip)
            } else {
                fresh.add(clip)
            }
        }
        remember(remounted)

        val newClips = when {
            // Scroll ke atas / posisi tak terdeteksi: klip
            // "baru" adalah riwayat termuat, tidak dicatat
            // (tetap ditanam di bawah).
            !nearBottom -> emptyList()
            // Banjir sekaligus = render riwayat: catat nol,
            // tanam semuanya supaya tidak dihitung belakangan.
            fresh.size > VIDEO_SCAN_FLOOD_LIMIT -> {
                remember(fresh)
                emptyList()
            }
            else -> fresh.take(VIDEO_SCAN_MAX_NEW)
        }
        // Semua yang terlihat ditanam, termasuk klip segar
        // selagi scroll ke atas: keputusan di first-sight,
        // riwayat tidak jadi "baru" saat kembali ke bawah.
        remember(bounded)
        rememberBlobSignatures(bounded)

        // Kemunculan block baru pada scan yang sama dengan
        // klip baru: block menang (klip tetap dicatat, tapi
        // tidak membersihkan tanda yang baru muncul).
        val report = counts.entries
            .filter { (w, c) ->
                c > (prevBlockCounts[w] ?: 0) &&
                    !isSuppressed(pathKey, w, c)
            }
            .maxByOrNull { it.key }?.key
        val clearsBlock = newClips.isNotEmpty() &&
            nearBottom && report == null
        // High-water: frasa yang hilang (virtualisasi) lalu
        // kembali adalah riwayat yang sama, bukan baru.
        prevBlockCounts = (prevBlockCounts.keys + counts.keys)
            .associateWith { w ->
                maxOf(prevBlockCounts[w] ?: 0, counts[w] ?: 0)
            }
        return VideoScanResult(
            newClips = newClips,
            blockWindowHours = report,
            durationUpdates = durationUpdates.filter { update ->
                newClips.none { it.key == update.key }
            },
            clearsBlock = clearsBlock
        )
    }

    private fun remember(clips: List<VideoClipSignal>) {
        for (clip in clips) {
            val known = clip.seconds ?: seen[clip.key]
            seen.remove(clip.key)
            seen[clip.key] = known
        }
        while (seen.size > VIDEO_SEEN_MAX) {
            val eldest = seen.keys.iterator().next()
            seen.remove(eldest)
        }
    }

    private fun rememberBlobSignatures(
        clips: List<VideoClipSignal>
    ) {
        for (clip in clips) {
            val signature = blobSignature(clip) ?: continue
            blobSignatures.remove(signature)
            blobSignatures[signature] = clip.key
        }
        while (blobSignatures.size > VIDEO_SEEN_MAX) {
            val eldest = blobSignatures.keys.iterator().next()
            blobSignatures.remove(eldest)
        }
    }
}
