package com.musedeck.app

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Anggota room yang bisa di-dispatch (akun Muse di app ini). */
data class SpaceMember(
    val accountId: String,
    val label: String,
    val mention: String
)

/**
 * State holder room Muse Space tanpa Compose, untuk UI native muse-deck.
 *
 * Satu mutex menjaga siklus fetch+commit: polling dan refresh tidak boleh
 * saling menimpa daftar pesan dari dua snapshot. `lastMessageId` hanya
 * dimajukan oleh fetch, tidak pernah oleh POST lokal.
 *
 * Bagian dispatch ke WebView akun (port SpaceWebViewBridge) menyusul di
 * tahap berikutnya; kelas ini sengaja hanya bergantung pada [SpaceApi].
 */
class SpaceController(private val api: SpaceApi) {
    var config: SpaceConfig = SpaceConfig()
        private set
    var messages: List<SpaceMessage> = emptyList()
        private set
    var lastMessageId: Long = 0L
        private set
    var isConnected: Boolean = false
        private set
    var status: String? = null
        private set
    var isSending: Boolean = false
        private set

    /** Dipanggil setiap state berubah, di thread pemanggil. */
    var onChange: (() -> Unit)? = null

    private val mutex = Mutex()

    /** Naik saat room berganti; hasil fetch generasi lama dibuang. */
    private var generation: Long = 0L

    fun updateConfig(newConfig: SpaceConfig) {
        generation++
        config = newConfig
        messages = emptyList()
        lastMessageId = 0L
        isConnected = false
        status = null
        onChange?.invoke()
    }

    /** Baca ulang seluruh riwayat room (ganti room / tombol refresh). */
    suspend fun refresh(): Result<Unit> = load(initial = true)

    /** Ambil pesan baru sejak [lastMessageId]. */
    suspend fun poll(): Result<Unit> = load(initial = false)

    private suspend fun load(initial: Boolean): Result<Unit> = mutex.withLock {
        if (!config.isConfigured) {
            return@withLock Result.failure(
                IllegalStateException("Layanan ruang grup belum siap")
            )
        }
        val gen = generation
        var afterId = if (initial) 0L else lastMessageId
        val collected = mutableListOf<SpaceMessage>()
        var failure: Throwable? = null
        while (true) {
            val res = api.fetchMessages(config, afterId)
            if (res.isFailure) {
                failure = res.exceptionOrNull()
                break
            }
            val page = res.getOrDefault(emptyList())
            collected += page
            val newest = page.maxOfOrNull { it.id } ?: break
            if (newest <= afterId) break
            afterId = newest
            if (page.size < CloudflareSpaceClient.PAGE_LIMIT) break
            if (collected.size >= MAX_HISTORY) break
        }
        val err = failure
        when {
            err != null -> {
                // Kegagalan polling lanjutan juga berarti TIDAK terhubung:
                // badge "Live" tidak boleh bertahan dari status lama.
                isConnected = false
                status = err.localizedMessage ?: "Gagal memuat pesan Space"
                onChange?.invoke()
                Result.failure(err)
            }
            gen != generation -> {
                // Room berganti selagi fetch berjalan: buang hasil lama.
                Result.success(Unit)
            }
            else -> {
                messages = if (initial) {
                    collected.takeLast(MAX_HISTORY)
                } else {
                    val existing = messages.map { it.id }.toHashSet()
                    (messages + collected.filter { it.id !in existing })
                        .takeLast(MAX_HISTORY)
                }
                lastMessageId = messages.maxOfOrNull { it.id } ?: lastMessageId
                isConnected = true
                status = null
                onChange?.invoke()
                Result.success(Unit)
            }
        }
    }

    /** Kirim pesan sebagai pengguna. Tidak memajukan [lastMessageId]. */
    suspend fun send(
        text: String,
        sender: String = config.displayName
    ): Result<SpaceMessage> {
        val body = text.trim()
        if (body.isEmpty()) {
            return Result.failure(IllegalArgumentException("Pesan kosong"))
        }
        if (isSending) {
            return Result.failure(
                IllegalStateException("Pesan sebelumnya masih dikirim")
            )
        }
        isSending = true
        onChange?.invoke()
        val res = api.postMessage(
            config,
            sender.ifBlank { "Anda" },
            body,
            emptyList(),
            "user"
        )
        isSending = false
        res.onSuccess { saved ->
            if (messages.none { it.id == saved.id }) {
                messages = (messages + saved).takeLast(MAX_HISTORY)
            }
            isConnected = true
        }.onFailure { err ->
            status = err.localizedMessage ?: "Gagal mengirim pesan"
        }
        onChange?.invoke()
        return res
    }

    companion object {
        const val MAX_HISTORY = 300
    }
}
