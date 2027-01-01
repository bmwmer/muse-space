package com.musedeck.app

/**
 * Batas aman (fork) untuk auto-approve Android: maksimal [HOURLY_CAP]
 * auto-klik per akun dalam jendela [WINDOW_MS] bergulir (60 menit).
 *
 * Mengembalikan perlindungan dari auto-approve fork sebelumnya: agen
 * yang terus meminta approval tidak bisa di-approve tanpa batas. Saat
 * cap tercapai, kartu berikutnya TIDAK diklik otomatis melainkan
 * menunggu di kotak keputusan sampai event tertua kedaluwarsa; fitur
 * menyala lagi sendiri tanpa restart. Jendela disimpan di prefs
 * (encoded) supaya kuota tidak reset hanya karena aplikasi dibuka ulang.
 *
 * Modul murni JVM supaya bisa di-unit-test.
 */
object AutoApproveCap {
    const val HOURLY_CAP = 20
    const val WINDOW_MS = 60L * 60L * 1000L

    class ApprovalWindow(
        private val events: MutableList<Long> = mutableListOf()
    ) {
        /** Masih boleh klik otomatis sekarang? Event lama dipangkas dulu. */
        fun allowed(nowMs: Long): Boolean {
            prune(nowMs)
            return events.size < HOURLY_CAP
        }

        /**
         * Catat [count] klik terkonfirmasi pada [nowMs].
         * Mengembalikan sisa waktu (ms) sampai jendela longgar lagi,
         * atau 0 bila masih di bawah cap.
         */
        fun record(nowMs: Long, count: Int = 1): Long {
            repeat(count) { events.add(nowMs) }
            sort()
            prune(nowMs)
            return if (events.size < HOURLY_CAP) {
                0L
            } else {
                (events.first() + WINDOW_MS - nowMs).coerceAtLeast(0L)
            }
        }

        /** Salinan timestamp event (opsional dipangkas pada [nowMs]). */
        fun timestamps(nowMs: Long? = null): List<Long> {
            if (nowMs != null) prune(nowMs)
            return events.toList()
        }

        private fun sort() {
            // Event hampir selalu sudah urut; sort hanya bila perlu.
            for (i in 1 until events.size) {
                if (events[i] < events[i - 1]) {
                    events.sort()
                    return
                }
            }
        }

        private fun prune(nowMs: Long) {
            // Jendela half-open [t, t+WINDOW): event di t kedaluwarsa
            // tepat pada t+WINDOW.
            events.removeAll { it + WINDOW_MS <= nowMs }
        }

        companion object {
            fun fromTimestamps(
                stamps: List<Long>,
                nowMs: Long
            ): ApprovalWindow = ApprovalWindow(
                stamps.filter { it + WINDOW_MS > nowMs }
                    .sorted()
                    .toMutableList()
            )
        }
    }

    /**
     * Format simpan ringkas: `akunId|ts,ts;akunId2|ts`. Id akun UUID
     * (tanpa `|` / `;`), jadi pemisah ini aman.
     */
    fun encodeWindows(
        windows: Map<String, ApprovalWindow>,
        nowMs: Long
    ): String = windows.entries
        .mapNotNull { (id, window) ->
            val stamps = window.timestamps(nowMs)
            if (stamps.isEmpty()) null else id + "|" + stamps.joinToString(",")
        }
        .joinToString(";")

    fun decodeWindows(
        raw: String?,
        nowMs: Long
    ): MutableMap<String, ApprovalWindow> {
        val out = mutableMapOf<String, ApprovalWindow>()
        if (raw.isNullOrBlank()) return out
        for (part in raw.split(";")) {
            val sep = part.indexOf('|')
            if (sep <= 0) continue
            val id = part.substring(0, sep)
            val stamps = part.substring(sep + 1)
                .split(",")
                .mapNotNull { it.toLongOrNull() }
            if (stamps.isEmpty()) continue
            out[id] = ApprovalWindow.fromTimestamps(stamps, nowMs)
        }
        return out
    }
}
