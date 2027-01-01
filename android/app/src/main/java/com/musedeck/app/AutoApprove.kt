package com.musedeck.app

/**
 * Auto-approve per akun untuk kartu persetujuan muse.ai.
 *
 * DWYOR — keputusan pemilik: NYALA secara bawaan untuk setiap
 * akun dan approve ALL, tanpa pengecualian. Setiap kartu
 * persetujuan yang terdeteksi — pasangan tombol Allow + Deny
 * yang terlihat dalam satu kontainer kartu — diklik Allow-nya,
 * termasuk kirim/posting/unggah, tulisan konektor, hapus/
 * destruktif, pembayaran/checkout/order/harga, dan
 * Always allow (rank 3). Tidak ada gerbang checkout,
 * destruktif, kategori, atau daftar percaya di mode ALL.
 * Pengguna bisa mematikannya kapan saja di dialog
 * auto-approve akun; opt-out sesudah migrasi sekali
 * ALL-default tetap mati, akun lama tersimpan mati dari era
 * sebelum ALL-default dimigrasi nyala sekali, dan impor
 * backup tetap memaksanya mati (forceOff).
 *
 * Mode lama (approveAll = false, hanya dari data tersimpan
 * lama) tetap utuh: hanya situs/kategori/chat dipercaya atau
 * smart risiko-rendah yang diklik, kartu uang/destruktif dan
 * Always allow menunggu di panel keputusan.
 *
 * Keputusan hidup di Kotlin, tidak pernah di halaman: script
 * halaman hanya mendeteksi kartu dan melaporkannya lewat
 * bridge per-akun (akun terikat objek WebView-nya). Satu-
 * satunya config yang didorong ke halaman adalah bendera
 * nyala/mati; halaman yang memalsukan bendera/laporan tidak
 * mendapat apa-apa, karena Kotlin memeriksa ulang
 * enabled/route/tidur dan script klik yang dievaluasi balik
 * mencari kartu persisnya lewat fingerprint, memverifikasi
 * ulang pasangan tombol + teks laporan, lalu mengklik Allow
 * tepat sekali. Di mode lama script klik juga memeriksa
 * ulang guard checkout/destruktif/rank/baca-saja.
 *
 * Deteksi bersifat heuristik — muse.ai tidak menyediakan API
 * persetujuan dan DOM kartu aslinya belum terverifikasi terhadap
 * script ini. Kartu yang tidak cocok aturan pasangan/kontainer/
 * konteks dibiarkan untuk pengguna.
 *
 * Cermin desktop `src-tauri/src/autoapprove.rs`: kategori, kata
 * kunci, dan inti script halaman harus tetap sama (tes kontrak
 * membandingkannya).
 */

const val AUTO_APPROVE_TRUST_CAP = 100
const val AUTO_APPROVE_LOG_CAP = 200
const val AUTO_APPROVE_PENDING_CAP = 20
const val AUTO_APPROVE_SUMMARY_CAP = 4000
const val AUTO_APPROVE_LOG_SUMMARY_CAP = 600

/**
 * JSON laporan bridge terbesar yang diterima, dicek sebelum
 * parse. Ringkasan utuh 4000 karakter yang di-escape JSON
 * (paling buruk \uXXXX per karakter) jauh melewati cap lama
 * 4096 — kartu panjang justru yang diam-diam dibuang. 64 KiB
 * pasti muat semua laporan script halaman dan tetap membatasi
 * laporan palsu. Cap query signal desktop angka yang sama.
 */
const val AUTO_APPROVE_REPORT_JSON_CAP = 65536

/** Kategori aksi tetap; urutan aturan = prioritas. */
val AUTO_APPROVE_CATEGORIES = listOf(
    "open-site", "send-email", "send-message", "post",
    "download", "upload", "connector", "connector-read", "device"
)

private val CATEGORY_RULES: List<Pair<String, List<String>>> = listOf(
    "send-email" to listOf(
        "send email", "send an email", "sending email", "send e-mail",
        "reply to email", "kirim email", "mengirim email", "balas email",
        "kirim surel", "mengirim surel", "balas surel"
    ),
    "send-message" to listOf(
        "send a message", "send message", "kirim pesan",
        "mengirim pesan", "whatsapp", "telegram", "sms",
        "direct message", "pesan langsung"
    ),
    "post" to listOf(
        "post", "publish", "posting", "publikasikan",
        "unggah postingan", "memposting"
    ),
    "upload" to listOf(
        "upload", "unggah", "mengunggah", "attach", "lampirkan",
        "lampiran"
    ),
    "connector" to listOf(
        "connector", "konektor", "integration", "integrasi", "mcp",
        "plugin"
    ),
    "device" to listOf(
        "device", "perangkat", "phone", "ponsel", "telepon genggam"
    ),
    "download" to listOf(
        "download", "unduh", "mengunduh", "save the file",
        "simpan file", "simpan berkas"
    ),
    "open-site" to listOf(
        "open", "visit", "browse", "buka", "membuka", "kunjungi",
        "website", "situs", "web page", "halaman web"
    )
)

/** Kata uang EN/ID: gerbang mode lama saja; mode ALL mengkliknya. */
val AUTO_APPROVE_CHECKOUT_KEYWORDS = listOf(
    "checkout", "buy", "buying", "purchase", "purchasing", "pay",
    "paying", "payment", "paid", "order", "ordering", "price",
    "pricing", "cart", "billing", "invoice", "refund", "subscribe",
    "subscription", "credit card", "debit card", "bank transfer",
    "charge", "charged", "top up", "total due", "amount due",
    "beli", "membeli", "pembelian", "bayar", "membayar",
    "pembayaran", "harga", "keranjang", "tagihan", "langganan",
    "pesan sekarang", "kasir", "transaksi", "transfer uang",
    "transfer dana", "kartu kredit", "kartu debit",
    "transfer funds", "donate", "donation", "donating", "withdraw", "withdrawal", "deposit", "send money", "wire transfer", "donasi", "sumbangan", "tarik tunai", "setor tunai", "kirim uang",
    "berlangganan", "berbayar"
)

data class AutoApproveConfig(
    /** Nyala secara bawaan (DWYOR); mati hanya atas pilihan pengguna / impor backup. */
    val enabled: Boolean = true,
    /** Approve ALL tanpa pengecualian; false = mode lama percaya/smart. */
    val approveAll: Boolean = true,
    /** Mode lama: smart risiko-rendah, destruktif/uang menunggu. */
    val smart: Boolean = false,
    val warned: Boolean = false,
    /**
     * Penanda migrasi sekali ALL-default. Akun baru lahir
     * dengan penanda ini; data lama tanpa field ini dibaca
     * false dan migrasi di [sanitized] menyalakan enabled=false
     * lama sekali. Opt-out sesudah migrasi tersimpan bersama
     * penanda dan tetap mati; impor backup juga berpenanda
     * supaya tidak pernah ikut termigrasi nyala.
     */
    val allDefaultMigrated: Boolean = true,
    val trustedSites: List<String> = emptyList(),
    val trustedCategories: List<String> = emptyList(),
    val trustedChats: List<String> = emptyList()
) {
    /**
     * Perbaiki config termuat: entri valid saja, dedupe, cap.
     * forceOff (impor backup) mematikan enabled/smart/warned;
     * approveAll kembali ke bawaan mode (true, inert saat
     * mati), jadi menyalakan lagi sesudah impor = approve ALL.
     *
     * Muat biasa juga menjalankan migrasi sekali ALL-default:
     * config tersimpan sebelum penanda ada dengan enabled=false
     * ditulis build yang bawaannya mati — bukan opt-out —
     * jadi dinyalakan ALL sekali. Akun yang sudah nyala
     * mempertahankan mode tersimpannya (approveAll=false lama
     * tidak diperluas). Penanda selalu dipasang sesudahnya,
     * jadi opt-out mulai sekarang tersimpan bersama penanda
     * dan tidak pernah termigrasi nyala lagi. Impor backup
     * juga berpenanda: mati hasil impor adalah keputusan
     * mesin ini, bukan bawaan pra-migrasi.
     */
    fun sanitized(forceOff: Boolean = false): AutoApproveConfig = copy(
        enabled = when {
            forceOff -> false
            !allDefaultMigrated && !enabled && !warned -> true
            else -> enabled
        },
        approveAll = when {
            forceOff -> true
            !allDefaultMigrated && !enabled && !warned -> true
            else -> approveAll
        },
        smart = if (forceOff || (!allDefaultMigrated && !enabled && !warned)) {
            false
        } else {
            smart
        },
        warned = if (forceOff) false else warned,
        allDefaultMigrated = true,
        trustedSites = sanitizeTrustList(trustedSites) {
            sanitizeTrustSite(it)
        },
        trustedCategories = sanitizeTrustList(trustedCategories) {
            sanitizeTrustValue("category", it)
        },
        trustedChats = sanitizeTrustList(trustedChats) {
            sanitizeTrustChat(it)
        }
    )

    fun trustList(kind: String): List<String> = when (kind) {
        "site" -> trustedSites
        "category" -> trustedCategories
        "chat" -> trustedChats
        else -> emptyList()
    }

    fun withTrustList(kind: String, values: List<String>): AutoApproveConfig =
        when (kind) {
            "site" -> copy(trustedSites = values)
            "category" -> copy(trustedCategories = values)
            "chat" -> copy(trustedChats = values)
            else -> this
        }
}

/**
 * Config dari data tersimpan: field yang hilang (data lama)
 * memakai bawaan baru — enabled/approveAll nyala, smart/
 * warned mati. enabled=true lama meluas ke ALL karena
 * approveAll yang hilang = true. enabled=false lama tanpa
 * penanda migrasi adalah bawaan era pra-ALL dan dimigrasi
 * nyala sekali oleh [AutoApproveConfig.sanitized];
 * enabled=false berpenanda adalah opt-out dan tetap mati.
 */
fun autoApproveConfigFromStored(
    enabled: Boolean?,
    approveAll: Boolean?,
    smart: Boolean?,
    warned: Boolean?,
    trustedSites: List<String>,
    trustedCategories: List<String>,
    trustedChats: List<String>,
    allDefaultMigrated: Boolean? = null
): AutoApproveConfig = AutoApproveConfig(
    enabled = enabled ?: true,
    approveAll = approveAll ?: true,
    smart = smart ?: false,
    warned = warned ?: false,
    allDefaultMigrated = allDefaultMigrated ?: false,
    trustedSites = trustedSites,
    trustedCategories = trustedCategories,
    trustedChats = trustedChats
).sanitized()

private fun sanitizeTrustList(
    raw: List<String>,
    clean: (String) -> String?
): List<String> {
    val out = mutableListOf<String>()
    for (entry in raw) {
        val value = clean(entry) ?: continue
        if (value !in out) out.add(value)
        if (out.size >= AUTO_APPROVE_TRUST_CAP) break
    }
    return out
}

/**
 * Situs yang bisa dipercaya: host telanjang huruf kecil bertitik,
 * tanpa skema/port/path, tidak pernah muse.ai sendiri.
 */
fun sanitizeTrustSite(raw: String): String? {
    val host = raw.trim().trimEnd('.').lowercase()
    if (host.isEmpty() || host.length > 253 || '.' !in host) return null
    if (host == "muse.ai" || host.endsWith(".muse.ai")) return null
    val labels = host.split('.')
    if (labels.size < 2) return null
    for (label in labels) {
        if (label.isEmpty() || label.length > 63 ||
            label.startsWith('-') || label.endsWith('-') ||
            !label.all { it.isLetterOrDigit() && it.code < 128 || it == '-' }
        ) {
            return null
        }
    }
    val tld = labels.last()
    if (tld.length < 2 || !tld.all { it.isLetter() && it.code < 128 } ||
        tld in setOf(
            "png", "jpg", "jpeg", "gif", "webp", "svg", "pdf", "txt",
            "md", "zip", "mp4", "mp3", "json", "html"
        )
    ) {
        return null
    }
    return host
}

/** Chat yang bisa dipercaya: path muse.ai satu chat, bukan "/". */
fun sanitizeTrustChat(raw: String): String? {
    val path = raw.trim()
    if (path.length < 2 || path.length > 200 ||
        !path.startsWith('/')
    ) {
        return null
    }
    if (path.any { it.isISOControl() || it.isWhitespace() || it == '?' || it == '#' }) {
        return null
    }
    return path
}

fun sanitizeTrustValue(kind: String, raw: String): String? = when (kind) {
    "site" -> sanitizeTrustSite(raw)
    "category" -> raw.trim().lowercase()
        .takeIf { it in AUTO_APPROVE_CATEGORIES }
    "chat" -> sanitizeTrustChat(raw)
    else -> null
}

/** Satu kartu persetujuan seperti dilaporkan script halaman. */
data class ApprovalCard(
    val fingerprint: String,
    val site: String,
    val summary: String,
    /** 3 = Always allow (standing grant); mode ALL tetap mengkliknya, mode lama tidak. */
    val rank: Int = 3,
    /** Generasi halaman saat laporan: naik saat opt-out/Stop,
     *  klik antrean generasi lama menolak saat mendarat. */
    val generation: Long = 0
) {
    /**
     * Bersihkan laporan halaman: ringkasan terbatas tanpa kontrol;
     * situs yang tidak valid atau tidak benar-benar disebut teks
     * kartu dibuang (laporan palsu tidak bisa mengklaim situs
     * dipercaya yang tidak disebut kartu).
     */
    fun sanitized(): ApprovalCard? {
        if (fingerprint.isEmpty() || fingerprint.length > 32 ||
            !fingerprint.all { it.isLetterOrDigit() && it.code < 128 || it == '-' }
        ) {
            return null
        }
        val cleanSummary = summary
            .map { if (it.isISOControl()) ' ' else it }
            .joinToString("")
            .split(Regex("\\s+"))
            .filter { it.isNotEmpty() }
            .joinToString(" ")
            .take(AUTO_APPROVE_SUMMARY_CAP)
        if (cleanSummary.isEmpty()) return null
        val cleanSite = sanitizeTrustSite(site)
            ?.takeIf { cleanSummary.lowercase().contains(it) }
            ?: ""
        return copy(site = cleanSite, summary = cleanSummary)
    }

    fun category(): String? =
        autoApproveCategoryFor(summary, site.isNotEmpty())

    fun isCheckout(): Boolean = isCheckoutText(summary)
}

/**
 * Aksi konektor baca-saja (cek kalender, baca email, daftar
 * issue) adalah tier konektor risiko rendah: mode smart lama boleh
 * auto-approve, tulisan konektor tetap butuh kepercayaan. Kartu
 * hanya dihitung baca bila menyebut layanan/konektor + kata
 * baca, dan tidak ada kata tulis di mana pun. Cermin Rust.
 */
private val READ_VERBS = listOf(
    "read", "search", "list", "view", "check", "fetch",
    "show", "see", "look up", "find", "baca", "membaca", "cari",
    "mencari", "lihat", "melihat", "cek", "periksa", "memeriksa",
    "tampilkan", "menampilkan"
)
private val WRITE_VERBS = listOf(
    "send", "post", "publish", "upload",
    "share", "create", "update", "edit",
    "delete", "remove", "reply", "comment",
    "invite", "add", "move", "rename",
    "archive", "mark", "star", "follow",
    "join", "connect", "grant", "authorize",
    "save", "write", "compose", "download",
    "kirim", "mengirim", "posting", "memposting",
    "unggah", "mengunggah", "bagikan", "membagikan",
    "buat", "membuat", "ubah", "mengubah",
    "hapus", "menghapus", "balas", "membalas",
    "komentar", "undang", "mengundang", "tambah",
    "menambah", "pindah", "memindahkan", "simpan",
    "menyimpan", "tulis", "menulis", "hubungkan",
    "menghubungkan", "ikuti", "mengikuti", "gabung",
    "bergabung", "tandai", "menandai", "arsipkan",
    "mengarsipkan", "unduh", "mengunduh", "sending",
    "uploading", "sharing", "creating", "updating",
    "editing", "replying", "commenting", "inviting",
    "adding", "moving", "renaming", "archiving",
    "marking", "following", "joining", "connecting",
    "granting", "authorizing", "saving", "writing",
    "composing", "downloading", "book", "booking",
    "schedule", "scheduling", "forward", "forwarding",
    "merge", "merging", "enable", "enabling",
    "change", "changing", "cancel", "canceling",
    "cancelling", "transfer", "transferring", "run",
    "running", "execute", "executing", "charge",
    "charging", "authorize access", "grant access", "jadwalkan",
    "menjadwalkan", "teruskan", "meneruskan", "gabungkan",
    "mengaktifkan", "aktifkan", "batalkan", "membatalkan",
    "jalankan", "menjalankan", "eksekusi", "mengakses akun",
    "accept", "accepting", "close", "closing", "label", "labeling", "organise", "organising", "organize", "organizing", "submit", "submitting", "install", "installing", "respond", "responding", "react", "reacting", "pin", "pinning", "unpin", "mute", "muting", "unmute", "block", "blocking", "unblock", "report", "reporting", "vote", "voting", "assign", "assigning", "rsvp", "terima", "menerima", "tutup", "menutup", "rapikan", "merapikan", "ajukan", "mengajukan", "pasang", "memasang", "beri label", "keluarkan", "blokir", "memblokir", "laporkan", "melaporkan", "tetapkan", "menetapkan",
    "disable", "disabling", "export", "exporting", "unsubscribe", "unfollow", "sign in", "log in", "login", "modify", "modifying", "reserve", "reserving", "clear", "kirimkan", "tambahkan", "perbarui", "memperbarui", "matikan", "ganti", "mengganti"
)
private val SERVICE_NOUNS = listOf(
    "connector", "konektor", "integration", "integrasi", "mcp",
    "plugin", "gmail", "outlook", "email", "e-mail", "surel",
    "calendar", "kalender", "drive", "docs", "sheets", "github",
    "gitlab", "notion", "slack", "discord", "whatsapp",
    "telegram", "threads", "instagram", "facebook", "spotify",
    "youtube", "maps", "contacts", "kontak"
)

private fun isConnectorRead(lower: String): Boolean =
    READ_VERBS.any { containsWord(lower, it) } &&
        SERVICE_NOUNS.any { containsWord(lower, it) } &&
        WRITE_VERBS.none { containsWord(lower, it) }

/** Turunkan kategori tetap dari teks kartu; null = tak dikenal. */
fun autoApproveCategoryFor(text: String, namesSite: Boolean): String? {
    val lower = text.lowercase()
    if (isConnectorRead(lower)) return "connector-read"
    for ((category, keywords) in CATEGORY_RULES) {
        if (keywords.any { containsWord(lower, it) }) return category
    }
    if (SERVICE_NOUNS.any { containsWord(lower, it) }) {
        if (listOf("open", "buka", "membuka")
                .any { containsWord(lower, it) } &&
            WRITE_VERBS.none { containsWord(lower, it) }
        ) {
            return "connector-read"
        }
        return "connector"
    }
    if (namesSite && WRITE_VERBS.none { containsWord(lower, it) }) {
        return "open-site"
    }
    return null
}

/**
 * Guard kartu uang mode lama: kata checkout/pembelian/
 * pembayaran/order/harga EN/ID atau nominal mata uang.
 * Mode ALL tidak memeriksanya.
 */
fun isCheckoutText(text: String): Boolean {
    val lower = text.lowercase()
        .replace("in order to", " ")
        .replace("pay attention", " ")
    if (AUTO_APPROVE_CHECKOUT_KEYWORDS.any { containsWord(lower, it) }) {
        return true
    }
    return hasCurrencyAmount(lower)
}

private fun hasCurrencyAmount(lower: String): Boolean {
    for (marker in listOf("rp", "idr", "usd", "eur", "sgd", "\u0024", "€", "£")) {
        var from = 0
        while (true) {
            val pos = lower.indexOf(marker, from)
            if (pos < 0) break
            val beforeOk = pos == 0 ||
                !lower[pos - 1].isLetterOrDigit()
            val rest = lower.substring(pos + marker.length).trimStart()
            if (beforeOk && rest.firstOrNull()?.isDigit() == true) {
                return true
            }
            from = pos + marker.length
        }
    }
    for (unit in listOf("ribu", "juta", "dollar", "dollars", "dolar")) {
        var from = 0
        while (true) {
            val pos = lower.indexOf(unit, from)
            if (pos < 0) break
            val before = lower.substring(0, pos).trimEnd()
            if (before.lastOrNull()?.isDigit() == true &&
                containsWord(lower, unit)
            ) {
                return true
            }
            from = pos + unit.length
        }
    }
    return false
}

/** Cek substring batas-kata pada teks yang sudah huruf kecil. */
private fun containsWord(lower: String, needle: String): Boolean {
    var from = 0
    while (true) {
        val pos = lower.indexOf(needle, from)
        if (pos < 0) return false
        val end = pos + needle.length
        val beforeOk = pos == 0 || !lower[pos - 1].isLetterOrDigit()
        val afterOk = end >= lower.length ||
            !lower[end].isLetterOrDigit()
        if (beforeOk && afterOk) return true
        from = pos + 1
    }
}

private val DESTRUCTIVE_WORDS = listOf(
    "delete", "deleting", "remove all", "erase", "remove permanently", "destroy", "format",
    "uninstall", "revoke", "wipe", "drop table", "terminate",
    "disconnect", "unlink", "password", "credential",
    "secret key", "api key", "hapus", "hapus permanen", "menghapus",
    "hapus semua", "cabut akses", "putuskan koneksi", "hapus akun",
    "kata sandi", "kredensial", "kunci rahasia",
    "remove", "removing", "kick", "ban", "purge", "clear all", "empty trash", "keluarkan", "blokir", "memblokir"
)

fun isDestructiveText(text: String): Boolean {
    val lower = text.lowercase()
    return DESTRUCTIVE_WORDS.any { containsWord(lower, it) }
}

enum class AutoApproveMatchedBy(val wire: String) {
    ALL("all"), SITE("site"), CATEGORY("category"),
    CHAT("chat"), SMART("smart")
}

sealed interface AutoApproveDecision {
    data class Click(val matchedBy: AutoApproveMatchedBy) :
        AutoApproveDecision
    data class Pending(val checkout: Boolean) : AutoApproveDecision
    data object Ignore : AutoApproveDecision
}

/**
 * Seluruh keputusan percaya, murni dan teruji unit. [gatesOpen]
 * dihitung pemanggil dari keadaan aplikasi hidup (akun bangun,
 * route tidak terblokir).
 */
fun autoApproveDecide(
    config: AutoApproveConfig,
    gatesOpen: Boolean,
    card: ApprovalCard,
    chatPath: String
): AutoApproveDecision {
    if (!config.enabled || !gatesOpen) return AutoApproveDecision.Ignore
    // DWYOR approve ALL: tanpa gerbang checkout/destruktif/
    // rank/kategori/percaya. Mode lama di bawah tidak berubah.
    if (config.approveAll) {
        return AutoApproveDecision.Click(AutoApproveMatchedBy.ALL)
    }
    if (card.isCheckout() || isDestructiveText(card.summary)) {
        return AutoApproveDecision.Pending(checkout = card.isCheckout())
    }
    // Rank 3 persis = Always allow (hibah tetap), gerbang mode
    // lama. Rank 4 = label navigasi (View/Read/Open/Check) di
    // bawah Always allow, bukan hibah tetap.
    if (card.rank == 3) {
        return AutoApproveDecision.Pending(checkout = false)
    }
    if (card.site.isNotEmpty() && card.site in config.trustedSites &&
        card.category() in setOf("open-site", "download")) {
        return AutoApproveDecision.Click(AutoApproveMatchedBy.SITE)
    }
    val category = card.category()
    // Percaya "connector" (entri lama yang lebih luas) juga
    // mencakup tier baca; "connector-read" tidak pernah
    // mencakup tulisan konektor.
    if (category != null && config.trustedCategories.any {
            it == category ||
                (category == "connector-read" && it == "connector")
        }
    ) {
        return AutoApproveDecision.Click(AutoApproveMatchedBy.CATEGORY)
    }
    if (chatPath.isNotEmpty() && chatPath in config.trustedChats) {
        return AutoApproveDecision.Click(AutoApproveMatchedBy.CHAT)
    }
    val summaryLower = card.summary.lowercase()
    val smartWriteVeto = WRITE_VERBS
        .filter { it !in setOf("download", "downloading", "unduh", "mengunduh") }
        .any { containsWord(summaryLower, it) } ||
        // "Download and open it" runs what it fetched.
        (category == "download" &&
            listOf("open", "buka", "membuka")
                .any { containsWord(summaryLower, it) })
    if (config.smart && !smartWriteVeto &&
        category in listOf("open-site", "download", "connector-read")
    ) {
        return AutoApproveDecision.Click(AutoApproveMatchedBy.SMART)
    }
    return AutoApproveDecision.Pending(checkout = false)
}

/** Kartu tak dikenal/uang yang menunggu di panel keputusan. */
data class PendingApprovalCard(
    val accountId: String,
    val fingerprint: String,
    val site: String,
    val category: String?,
    val chat: String,
    val summary: String,
    val checkout: Boolean,
    val destructive: Boolean = false,
    /** Rank tombol Allow laporan asli; evaluasi ulang memakainya. */
    val rank: Int = 3,
    val firstSeenMs: Long,
    val generation: Long = 0
)

/** Bagian konten fingerprint (sebelum instance id): keadaan
 *  clicked native memakai kunci ini supaya kartu identik yang
 *  dibuat ulang berbagi entri clicked sampai kedaluwarsa. */
fun autoApproveContentKey(fingerprint: String): String =
    fingerprint.substringBefore('-')

/** Umur entri clicked, halaman + native sama. */
const val AUTO_APPROVE_CLICKED_TTL_MS = 60_000L

/** Satu auto-klik, dicatat sesudah halaman mengonfirmasi klik. */
data class AutoApproveLogEntry(
    val tsMs: Long,
    val accountId: String,
    val site: String,
    val category: String?,
    val chat: String,
    val summary: String,
    val matchedBy: String
) {
    fun sanitized(): AutoApproveLogEntry? {
        if (accountId.isEmpty() || accountId.length > 128) return null
        return copy(
            site = sanitizeTrustSite(site) ?: "",
            category = category?.takeIf { it in AUTO_APPROVE_CATEGORIES },
            chat = sanitizeTrustChat(chat) ?: "",
            summary = summary
                .map { if (it.isISOControl()) ' ' else it }
                .joinToString("")
                .take(AUTO_APPROVE_LOG_SUMMARY_CAP),
            matchedBy = matchedBy.takeIf {
                it in setOf("all", "site", "category", "chat", "smart")
            } ?: ""
        )
    }
}

fun pushAutoApproveLog(
    log: MutableList<AutoApproveLogEntry>,
    entry: AutoApproveLogEntry
) {
    log.add(entry)
    while (log.size > AUTO_APPROVE_LOG_CAP) log.removeAt(0)
}

fun sanitizeAutoApproveLog(
    raw: List<AutoApproveLogEntry>
): MutableList<AutoApproveLogEntry> {
    val out = raw.mapNotNull { it.sanitized() }.toMutableList()
    while (out.size > AUTO_APPROVE_LOG_CAP) out.removeAt(0)
    return out
}

// ---------------- script halaman ----------------
// Inti pencari kartu sama persis dengan desktop; hanya transport
// `send` yang berbeda (bridge per-akun di sini, navigasi
// terintersep di desktop).

private val PAGE_CORE = """
  var ALLOW_ONCE = /^(allow once|approve once|allow this time|izinkan sekali|setujui sekali|izinkan satu kali)\b/;
  var ALLOW = /^(allow|approve|accept|izinkan|setujui|terima)\b/;
  var ALLOW_ALWAYS = /^(always allow|always approve|allow always|approve always|allow for all chats|selalu izinkan|selalu setujui|izinkan selalu)\b/;
  var ACTION_ALLOW = /^(send|post|publish|share|reply|comment|create|update|edit|add|invite|join|follow|connect|grant|authorize|read|search|check|view|list|fetch|find|open|download|delete|remove|pay|buy|checkout|confirm|proceed|yes|run|execute|upload|transfer|subscribe|order|book|schedule|kirim|posting|publikasikan|bagikan|balas|komentar|buat|ubah|tambah|undang|gabung|ikuti|hubungkan|baca|cari|cek|lihat|tampilkan|buka|unduh|periksa|hapus|bayar|beli|konfirmasi|lanjut|ya|jalankan|unggah|berlangganan|pesan)\b/;
  var NAV_ACTION = /^(view|read|open|check|see|show|buka|lihat|baca|cek|periksa|tampilkan)\b/;
  var DENY = /^(deny|reject|decline|cancel|not now|skip|dismiss|no|don't|do not|keep|tolak|batalkan|batal|lewati|nanti saja|tidak|jangan|pertahankan)\b/;
  var CONTEXT = /(allow|approve|permission|izinkan|setujui|persetujuan|izin|unggah|upload)/;
  var STRONG_CONTEXT = /(needs? (your )?approval|approval required|waiting for (your )?approval|permission|membutuhkan persetujuan|perlu persetujuan|menunggu persetujuan|meminta izin|izin untuk)/;
  var MARKER = '[data-testid="hatch-inline-approval-card"]';
  var CHECKOUT = /(^|[^a-z0-9])(checkout|buy|buying|purchase|purchasing|pay|paying|payment|paid|order|ordering|price|pricing|cart|billing|invoice|refund|subscribe|subscription|credit card|debit card|bank transfer|charge|charged|top up|total due|amount due|beli|membeli|pembelian|bayar|membayar|pembayaran|harga|keranjang|tagihan|langganan|pesan sekarang|kasir|transaksi|transfer uang|transfer dana|kartu kredit|kartu debit|transfer funds|donate|donation|donating|withdraw|withdrawal|deposit|send money|wire transfer|donasi|sumbangan|tarik tunai|setor tunai|kirim uang|berlangganan|berbayar)([^a-z0-9]|\u0024)/;
  var CURRENCY = /(^|[^a-z0-9])(rp|idr|usd|eur|sgd|\\u0024|€|£)\s?[0-9]|[0-9]\s?(ribu|juta|dollars?|dolar)([^a-z0-9]|\u0024)/;

  // Per-scan memo: one findCards() pass must not pay
  // getComputedStyle / innerText / querySelectorAll repeatedly
  // for the same element (a combined card re-checked every
  // button in its root; sibling candidates re-walked the same
  // ancestors). The memo lives for exactly one synchronous
  // pass -- the DOM cannot change under it -- and is dropped
  // afterwards, so the next scan always sees fresh
  // labels/visibility. Null outside findCards (no caching).
  var scanMemo = null;

  function visible(el) {
    if (scanMemo && scanMemo.visible.has(el)) {
      return scanMemo.visible.get(el);
    }
    var result = visibleNow(el);
    if (scanMemo) scanMemo.visible.set(el, result);
    return result;
  }

  function styleOf(el) {
    if (scanMemo && scanMemo.style && scanMemo.style.has(el)) {
      return scanMemo.style.get(el);
    }
    var style = getComputedStyle(el);
    if (scanMemo && scanMemo.style) scanMemo.style.set(el, style);
    return style;
  }

  function visibleNow(el) {
    if (!el || el.disabled) return false;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return false;
    if (!el.getClientRects || !el.getClientRects().length) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    // No viewport-intersection gate: scroll position is not
    // consent state. A card below the fold, scrolled past, or
    // in a background account page is still the live approval
    // the user turned auto-approve on for -- requiring it on
    // screen stalled standby agents until someone scrolled to
    // the card. The fake-card guards are the marker, the
    // Allow+Deny pair, and the prose context, not the fold.
    // The button's own computed style already resolves
    // visibility/pointer-events overrides, so an ancestor
    // with pointer-events none or visibility hidden must not
    // veto a button that re-enables itself.
    var style = styleOf(el);
    if (style.display === 'none' || style.visibility === 'hidden' ||
        Number(style.opacity) === 0 ||
        style.pointerEvents === 'none') return false;
    // Ancestors can still hide or disable what the element
    // claims: display none and opacity 0 cannot be overridden
    // by the child, and neither can aria-hidden or inert --
    // a card in an aria-hidden collapsed panel or an inert
    // background (modal open) is not reachable by the user,
    // so auto-approve must not click it either. A descendant
    // aria-hidden=false does not re-show the subtree.
    // Overflow clipping alone is scroll position, not hiding:
    // a below-fold card in a large or scrollable clip still
    // clicks. Only a collapsed non-scrollable clip vetoes
    // (see collapsedClip).
    var node = el;
    while (node) {
      if (node.inert === true) return false;
      if (node.getAttribute) {
        var ariaHidden = node.getAttribute('aria-hidden');
        if (ariaHidden === 'true' || ariaHidden === true) return false;
        var inertAttr = node.getAttribute('inert');
        if (inertAttr !== null && inertAttr !== undefined &&
            inertAttr !== false) return false;
      }
      if (node !== el) {
        var ancestor = styleOf(node);
        if (ancestor.display === 'none' ||
            Number(ancestor.opacity) === 0) return false;
        if (collapsedClip(node, ancestor, rect)) return false;
      }
      if (node === document.body) break;
      node = node.parentElement;
    }
    return true;
  }

  // A collapsed panel clips with overflow hidden/clip and a
  // box smaller than the button itself (height 0, max-height
  // 0, 0fr row): the button cannot fit, let alone be read or
  // clicked. A scrollable clip (auto/scroll) or a clip box at
  // least the button's size is a scroller the card sits below
  // the fold of, which stays clickable per the rule above.
  function collapsedClip(node, style, rect) {
    function clips(axis) {
      var value = style[axis];
      if (value === undefined || value === '') value = style.overflow;
      return value === 'hidden' || value === 'clip';
    }
    var clipX = clips('overflowX');
    var clipY = clips('overflowY');
    if (!clipX && !clipY) return false;
    if (!node.getBoundingClientRect) return false;
    var box = node.getBoundingClientRect();
    if (!box) return false;
    if (clipY && typeof box.height === 'number' &&
        box.height < rect.height &&
        typeof box.top === 'number' && typeof box.bottom === 'number' &&
        typeof rect.top === 'number' && typeof rect.bottom === 'number' &&
        (rect.top < box.top || rect.bottom > box.bottom)) return true;
    if (clipX && typeof box.width === 'number' &&
        box.width < rect.width &&
        typeof box.left === 'number' && typeof box.right === 'number' &&
        typeof rect.left === 'number' && typeof rect.right === 'number' &&
        (rect.left < box.left || rect.right > box.right)) return true;
    return false;
  }

  // Clicked state with expiry, keyed by full fingerprint
  // (content + instance) and by content alone. A recreated
  // identical card (new element, new instance) inside the
  // window is the same card re-rendered, not a new approval:
  // the content entry blocks a quick double-click. After the
  // window, the next identical item is clickable again, and
  // an in-place reused container (same instance, never gone)
  // unsticks instead of stalling forever.
  var CLICKED_TTL_MS = 60000;
  function contentKey(fingerprint) {
    return 'c:' + String(fingerprint).split('-')[0];
  }
  function clickedFresh(map, fingerprint, now) {
    var entries = [map[fingerprint], map[contentKey(fingerprint)]];
    for (var i = 0; i < entries.length; i++) {
      var at = entries[i];
      if (at === true) return true;
      if (typeof at === 'number' && now - at < CLICKED_TTL_MS) {
        return true;
      }
    }
    return false;
  }
  function markClicked(map, fingerprint, now) {
    map[fingerprint] = now;
    map[contentKey(fingerprint)] = now;
  }
  function clearClicked(map, fingerprint) {
    delete map[fingerprint];
    delete map[contentKey(fingerprint)];
  }

  function label(el) {
    if (scanMemo && scanMemo.label.has(el)) return scanMemo.label.get(el);
    var raw = el.innerText || el.textContent ||
      (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || '';
    var result = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (scanMemo) scanMemo.label.set(el, result);
    return result;
  }

  // textContent only (no layout): the cheap pre-filter for
  // transcript buttons, where an innerText read per button
  // was the freeze. Only trio-rank survivors pay label().
  function cheapLabel(el) {
    var raw = el.textContent ||
      (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || '';
    return raw.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function buttonsIn(node) {
    if (scanMemo && scanMemo.buttons.has(node)) {
      return scanMemo.buttons.get(node);
    }
    var result = node.querySelectorAll('button, [role="button"]');
    if (scanMemo) scanMemo.buttons.set(node, result);
    return result;
  }

  function textOf(node) {
    if (scanMemo && scanMemo.text.has(node)) return scanMemo.text.get(node);
    var result = normalize(node.innerText || node.textContent || '');
    if (scanMemo) scanMemo.text.set(node, result);
    return result;
  }

  function normalize(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function isCheckout(text) {
    var lower = (' ' + text.toLowerCase() + ' ')
      .replace(/in order to/g, ' ')
      .replace(/pay attention/g, ' ');
    return CHECKOUT.test(lower) || CURRENCY.test(lower);
  }

  function fingerprint(text) {
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    // Mask only clock times. Every other number is meaning,
    // short or long: a combined card going from 3 items to 2,
    // or a repeat card for order 123457 after order 123456,
    // must not share the clicked fingerprint and stall forever.
    var s = text.toLowerCase()
      .replace(/[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?/g, '#time')
      + '|' + location.pathname;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
    function hex(n) {
      var out = (n >>> 0).toString(16);
      while (out.length < 8) out = '0' + out;
      return out;
    }
    return hex(h1) + hex(h2);
  }

  // Per-element instance id: two identical cards alive at
  // once (agent asks the same thing twice in a room) must not
  // share one fingerprint, or the second stalls forever
  // behind the first card's clicked state. The id lives on
  // the container element, so scan and click re-find agree.
  var instanceSeq = Math.floor(Math.random() * 1000000);
  function instanceId(el) {
    try {
      if (!el.__museDeckAaInstance) {
        instanceSeq++;
        el.__museDeckAaInstance = instanceSeq;
      }
      return el.__museDeckAaInstance;
    } catch (e) { return 0; }
  }

  function siteIn(text) {
    var lower = text.toLowerCase();
    var re = /([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g;
    var match;
    while ((match = re.exec(lower)) !== null) {
      var host = match[1].replace(/\.+\u0024/, '');
      var labels = host.split('.');
      var tld = labels[labels.length - 1];
      if (labels.length < 2 || tld.length < 2) continue;
      if (!/^[a-z]+\u0024/.test(tld)) continue;
      if (host === 'muse.ai' || host.endsWith('.muse.ai')) continue;
      if (/^(png|jpg|jpeg|gif|webp|svg|pdf|txt|md|zip|mp4|mp3|json|html)\u0024/.test(tld)) continue;
      var bad = false;
      for (var i = 0; i < labels.length; i++) {
        if (!labels[i] || labels[i].charAt(0) === '-' ||
            labels[i].charAt(labels[i].length - 1) === '-') bad = true;
      }
      if (!bad) return host;
    }
    return '';
  }

  // Least privilege first: Allow once beats plain Allow, which
  // beats an action label (Send, Post, Delete, Pay, ...), which
  // beats Always allow (a standing grant, only when nothing
  // narrower is offered). Navigation-ish verbs (View, Read,
  // Open, Check, ...) rank BELOW Always allow: they are often
  // just "look at it" buttons sitting next to the real grant,
  // and clicking View details instead of Always allow approves
  // nothing and stalls the card. A pure details/more label is
  // never an approval button. Send/Post keep rank 2.
  // -1 = not an approval button at all.
  // Fork: prefer standing "Always allow" grants (rank 3) whenever a
  // card offers one, so an approval persists and the same prompt does
  // not come back ("auto approve always"). Other ranks keep the
  // least-privilege order (Allow once -> Allow -> action).
  function rankKey(r) { return r === 3 ? -1 : r; }

  function allowRank(text) {
    if (!text || text.length > 40) return -1;
    if (ALLOW_ONCE.test(text)) return 0;
    // Always-allow synonyms before plain Allow: "allow always"
    // and "allow for all chats" start with the Allow word but
    // are standing grants (rank 3), never the narrow rank 1.
    if (ALLOW_ALWAYS.test(text)) return 3;
    if (ALLOW.test(text)) return 1;
    if (/^(details?|more|learn more|detail|selengkapnya)\b/.test(text)) {
      return -1;
    }
    if (/^(view|see|show|open|read|check|lihat|buka|baca|cek|periksa|tampilkan)\s+(details?|more|detail|selengkapnya|all|semua)\b/.test(text)) {
      return -1;
    }
    if (NAV_ACTION.test(text)) return 4;
    if (ACTION_ALLOW.test(text)) return 2;
    return -1;
  }

  // Card text with one occurrence of each button label removed
  // (the button's own occurrence, normally the last). Approval
  // context must come from prose outside the buttons: a fake
  // widget whose only "allow" is its Allow button label is not
  // an approval card, while "Allow Muse to ...? Allow Deny"
  // keeps its prose context.
  function contextText(cardText, buttons) {
    var lower = cardText.toLowerCase();
    for (var i = 0; i < buttons.length; i++) {
      var lbl = label(buttons[i]);
      if (!lbl) continue;
      var at = lower.lastIndexOf(lbl);
      if (at >= 0) lower = lower.slice(0, at) + ' ' + lower.slice(at + lbl.length);
    }
    return lower;
  }

  // Find approval cards. Connector/action cards often label the
  // buttons with the action itself (Send / Don't send) and sit
  // inline in the chat transcript, so: a card Muse marks with
  // the approval testid is trusted as a card wherever it sits;
  // an unmarked action-labelled pair, or any pair inside the
  // transcript, needs explicit approval wording in the card
  // text. A marked card may be combined (several items, several
  // Deny/action buttons): the lowest-rank Allow in it wins.
  // Unmarked containers stay strict: exactly one Deny.
  // Exact permission-trio shape over visible buttons: one
  // allow-once, one always-allow, one deny, and no plain or
  // action grant beside them (rank 4 navigation is fine).
  function trioShape(buttons) {
    var once = 0;
    var always = 0;
    var deny = 0;
    var other = 0;
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      if (!b || b.disabled || !visible(b)) continue;
      var lbl = label(b);
      if (!lbl || lbl.length > 40) continue;
      if (DENY.test(lbl)) deny++;
      var r = allowRank(lbl);
      if (r === 0) once++;
      else if (r === 3) always++;
      else if (r === 1 || r === 2) other++;
    }
    return once === 1 && always === 1 && deny === 1 && other === 0;
  }

  function findCards() {
    var prevMemo = scanMemo;
    scanMemo = (typeof WeakMap === 'function') ? {
      visible: new WeakMap(), label: new WeakMap(),
      buttons: new WeakMap(), text: new WeakMap(),
      style: new WeakMap()
    } : null;
    try {
      return findCardsInner();
    } finally {
      scanMemo = prevMemo;
    }
  }

  function findCardsInner() {
    var allButtons = document.querySelectorAll('button, [role="button"]');
    var cards = [];
    // Card cap rotates: a newer card evicts the oldest held
    // one instead of the scan breaking at ten, so a fresh
    // approval is never starved behind stale cards.
    function pushCard(card) {
      if (cards.length >= 10) cards.shift();
      cards.push(card);
    }
    // Scan window: approval cards sit at the END of a long
    // standby transcript, so the 600-button cap takes the
    // last 600, not the first. Marked roots are always
    // included wherever they sit (connector cards are the
    // real ones), capped at 20 roots.
    var buttons = [];
    var seenBtn = (typeof Set === 'function') ? new Set() : null;
    function pushBtn(b) {
      if (!b) return;
      if (seenBtn) { if (seenBtn.has(b)) return; seenBtn.add(b); }
      else if (buttons.indexOf(b) >= 0) return;
      buttons.push(b);
    }
    var markedBtns = (typeof Set === 'function') ? new Set() : null;
    try {
      var roots = allButtons.length > 600
        ? document.querySelectorAll(MARKER) : [];
      // Newest twenty marked roots: the cap must not starve a
      // fresh card behind stale roots in history. Their
      // buttons join the scan window wherever they sit.
      for (var r = roots.length - 1, taken = 0;
           r >= 0 && taken < 20; r--, taken++) {
        var rb = buttonsIn(roots[r]);
        for (var q = 0; q < rb.length; q++) {
          if (markedBtns) markedBtns.add(rb[q]);
          else pushBtn(rb[q]);
        }
      }
    } catch (e) {}
    // Document order, always: pushCard's cap evicts the
    // oldest held card, which is only the stale one when
    // cards are discovered oldest-first. Queueing marked
    // roots newest-first made the cap evict the freshest
    // card behind ten stale ones. The walk over allButtons
    // is a Set lookup per button -- no label/layout reads
    // outside the window.
    var startAt = Math.max(0, allButtons.length - 600);
    for (var c = 0; c < allButtons.length; c++) {
      if (c >= startAt || (markedBtns && markedBtns.has(allButtons[c]))) {
        pushBtn(allButtons[c]);
      }
    }
    var capped = seenBtn;
    var doneRoots = (typeof Set === 'function') ? new Set() : null;
    var doneRootList = [];
    function rootDone(root) {
      if (doneRoots) return doneRoots.has(root);
      return doneRootList.indexOf(root) >= 0;
    }
    function markRootDone(root) {
      if (doneRoots) doneRoots.add(root);
      else doneRootList.push(root);
    }
    for (var i = 0; i < buttons.length; i++) {
      var allowBtn = buttons[i];
      // Cheap checks first: no layout/style/text reads for a
      // disabled button, a button in an already-processed
      // marked root, or an unmarked transcript button (which
      // the inLog rule below would reject after an expensive
      // ancestor climb -- most buttons on a chat page).
      if (!allowBtn || allowBtn.disabled) continue;
      if (allowBtn.getAttribute &&
          allowBtn.getAttribute('aria-disabled') === 'true') continue;
      var markedRoot = allowBtn.closest ? allowBtn.closest(MARKER) : null;
      if (markedRoot && rootDone(markedRoot)) continue;
      // Unmarked transcript buttons stay skipped, except the
      // permission trio ranks: browser upload/permission cards
      // (Allow once / Always allow / Deny, ID: Izinkan sekali /
      // Selalu izinkan / Tolak) render unmarked inside the
      // transcript, and skipping them outright left those cards
      // waiting forever. The trio shape is re-checked against
      // the whole container below before anything is reported.
      // The pre-filter reads textContent only, never innerText.
      if (!markedRoot && allowBtn.closest &&
          allowBtn.closest('[role="log"]')) {
        var cheapRank = allowRank(cheapLabel(allowBtn));
        if (cheapRank !== 0 && cheapRank !== 3) continue;
      }
      var rank = allowRank(label(allowBtn));
      if (rank < 0) continue;
      if (!visible(allowBtn)) continue;
      if (markedRoot) {
        // Process the whole root once, here at its first
        // visible candidate (same report order as scanning
        // button by button): lowest-rank visible Allow wins,
        // ties keep document order, Deny buttons are counted
        // for the fingerprint. Later buttons in this root are
        // skipped by the doneRoots check above.
        markRootDone(markedRoot);
        var rootButtons = buttonsIn(markedRoot);
        if (rootButtons.length > 32) continue;
        var bestBtn = null;
        var bestRank = 99;
        var denyBtns = [];
        for (var d = 0; d < rootButtons.length; d++) {
          var rootBtn = rootButtons[d];
          if (!rootBtn || rootBtn.disabled) continue;
          var rootLabel = label(rootBtn);
          if (!rootLabel || rootLabel.length > 40) continue;
          if (DENY.test(rootLabel) && visible(rootBtn)) {
            denyBtns.push(rootBtn);
          }
          var rootRank = allowRank(rootLabel);
          if (rootRank < 0 || rankKey(rootRank) >= rankKey(bestRank)) continue;
          if (capped && !capped.has(rootBtn)) continue;
          if (!visible(rootBtn)) continue;
          bestBtn = rootBtn;
          bestRank = rootRank;
        }
        // A button cannot be its own Deny pair.
        var rootDenies = 0;
        for (var e = 0; e < denyBtns.length; e++) {
          if (denyBtns[e] !== bestBtn) rootDenies++;
        }
        if (!bestBtn || rootDenies < 1) continue;
        var rootDisabled = 0;
        for (var dd = 0; dd < rootButtons.length; dd++) {
          if (rootButtons[dd] && rootButtons[dd].disabled) rootDisabled++;
        }
        var rootTextFull = textOf(markedRoot);
        if (rootTextFull.length < 10) continue;
        // Summary stays capped at 4000 for transport, but the
        // fingerprint binds the FULL text plus its length:
        // hashing only the capped head made two long cards
        // differing past the cap (or only in the tail) share
        // one fingerprint, so the second stalled behind the
        // first card's clicked state.
        var rootText = rootTextFull.length > 4000
          ? rootTextFull.slice(0, 4000) : rootTextFull;
        pushCard({
          container: markedRoot,
          allowBtn: bestBtn,
          rank: bestRank,
          text: rootText,
          fingerprint: fingerprint(rootTextFull + '|' + rootTextFull.length + '|' + rootButtons.length + '|' + rootDenies + '|' + rootDisabled) + '-' + instanceId(markedRoot)
        });
        continue;
      }
      var node = allowBtn.parentElement;
      var container = null;
      var containerButtons = null;
      var denyCount = 0;
      for (var depth = 0; node && depth < 10; depth++) {
        if (node === document.body || node === document.documentElement) break;
        var inner = buttonsIn(node);
        var markedNode = node.matches && node.matches(MARKER);
        if (inner.length > 8 && !markedNode) break;
        if (inner.length > (markedNode ? 32 : 16)) break;
        var found = 0;
        for (var j = 0; j < inner.length; j++) {
          if (inner[j] === allowBtn) continue;
          var denyText = label(inner[j]);
          if (denyText && denyText.length <= 40 && DENY.test(denyText) &&
              visible(inner[j])) found++;
        }
        if (found > 0) {
          // Trio buttons may sit in sibling rows: for a
          // transcript trio candidate, keep climbing (bounded
          // by the 8-button cap) until the whole trio is in
          // one container, instead of settling for the first
          // Deny row and reporting Always allow alone.
          var inLogCand = allowBtn.closest &&
            allowBtn.closest('[role="log"]');
          if (inLogCand && inner.length < 8 &&
              !trioShape(inner)) {
            node = node.parentElement;
            continue;
          }
          container = node;
          containerButtons = inner;
          denyCount = found;
          break;
        }
        node = node.parentElement;
      }
      if (!container || denyCount !== 1) continue;
      var inLogEarly = !!(allowBtn.closest &&
        allowBtn.closest('[role="log"]'));
      var trio = false;
      if (inLogEarly) {
        trio = trioShape(containerButtons);
        if (!trio) continue;
      }
      var cardText = textOf(container);
      if (cardText.length < 10) continue;
      var cardTextFull = cardText;
      if (cardText.length > 1200) cardText = cardText.slice(0, 600) + ' … ' + cardText.slice(-600);
      var marked = !!(allowBtn.closest && allowBtn.closest(MARKER));
      var lower = contextText(cardText, containerButtons || []);
      var strong = STRONG_CONTEXT.test(lower);
      if (!marked && !strong && !CONTEXT.test(lower) &&
          !(trio && siteIn(lower))) continue;
      if (!marked && rank >= 2 && rank !== 3 && !strong) continue;
      var inLog = !!(allowBtn.closest && allowBtn.closest('[role="log"]'));
      if (inLog && !marked && !trio) continue;
      var existing = -1;
      for (var k = 0; k < cards.length; k++) {
        if (cards[k].container === container) { existing = k; break; }
      }
      var entry = {
        container: container,
        allowBtn: allowBtn,
        rank: rank,
        text: cardText,
        // Full text + length, not the head/tail summary:
        // a long card differing only in the middle must
        // not share the clicked fingerprint.
        fingerprint: fingerprint(cardTextFull + '|' + cardTextFull.length + '|' + (containerButtons ? containerButtons.length : 0)) + '-' + instanceId(container)
      };
      if (existing >= 0) {
        if (rankKey(rank) < rankKey(cards[existing].rank)) cards[existing] = entry;
        continue;
      }
      pushCard(entry);
    }
    return cards;
  }
""".trimIndent()

private val BRIDGE_SEND = """
  function send(kind, payload) {
    try {
      MuseDeckApprove.report(kind, JSON.stringify(payload));
    } catch (e) {}
  }
""".trimIndent()

/**
 * Script awal WebView akun (tidak pernah popup login). Seed
 * bendera dibakar saat WebView dibuat; nilai hidup di
 * localStorage dan ditulis paksa oleh [autoApproveUpdateScript]
 * tiap toggle. Bendera hanya menggerbangi pemindaian/laporan —
 * Kotlin memeriksa ulang setelan tersimpan sebelum klik apa pun.
 */
fun autoApproveInitScript(enabledSeed: Boolean): String = """
(function () {
  if (window.top !== window.self) return;
  if (location.protocol !== 'https:') return;
  var host = location.hostname.toLowerCase();
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai'))) return;
  var seed = $enabledSeed;
  try {
    if (localStorage.getItem('__museDeckAutoApprove') === null) {
      localStorage.setItem('__museDeckAutoApprove', seed ? '1' : '0');
    }
  } catch (e) {}
  if (window.__museDeckAutoApproveInstalled) return;
  window.__museDeckAutoApproveInstalled = true;
  window.__museDeckAutoApproveClicked =
    window.__museDeckAutoApproveClicked || {};
$PAGE_CORE
  function enabled() {
    try {
      return localStorage.getItem('__museDeckAutoApprove') === '1';
    } catch (e) {
      return false;
    }
  }
$BRIDGE_SEND
  var lastSentAt = {};
  var present = {};
  var lastScanAt = 0;
  var lastFullScanAt = 0;
  var domDirty = true;
  var scanning = false;
  var scanQueued = false;
  var scheduledTimer = null;
  var scheduledForce = false;
  var scheduledIsIdle = false;
  try {
    new MutationObserver(function () { domDirty = true; })
      .observe(document.documentElement, {
        subtree: true, childList: true, characterData: true
      });
  } catch (e) {}

  // Cheap marked-card signature: only the approval roots
  // Muse itself marks (newest 20, first 160 chars each), no
  // button walk, no layout reads. A changed signature means
  // a real approval card appeared/changed, so the streaming
  // cap below must not delay it; unchanged streaming text
  // keeps the cap. Unmarked cards keep the cap too: their
  // honest worst case is the first tick after 3s plus the
  // idle-scheduler timeout (<=800ms), not "<1.5s".
  var lastMarkedSignature = null;
  function markedSignature() {
    try {
      var roots = document.querySelectorAll(MARKER);
      var parts = [String(roots.length)];
      for (var i = Math.max(0, roots.length - 20);
           i < roots.length; i++) {
        parts.push(
          String(roots[i].textContent || '').slice(0, 160)
        );
      }
      return parts.join('\u0001').slice(0, 4000);
    } catch (e) {
      return null;
    }
  }

  function scan(force) {
    if (scanning) { scanQueued = true; return; }
    if (!enabled()) {
      // Opted out (or never on): forget clicked/throttle state
      // too, so a card that disappears while off and returns
      // after a later opt-in is reported and clicked afresh
      // instead of stalling on the pre-toggle fingerprint.
      present = {};
      lastSentAt = {};
      lastMarkedSignature = null;
      window.__museDeckAutoApproveClicked = {};
      return;
    }
    if (document.readyState !== 'complete') return;
    var now = Date.now();
    if (!force) {
      // A hidden awake account still owes approvals, just not
      // at full cadence (rotation keeps many pages alive); a
      // static page -- no DOM change since the last full scan
      // -- only re-checks on the slow stale timer
      // (attribute-only reveals, the 20s re-report) instead of
      // walking every button every 1.5s in every account.
      if (document.hidden && now - lastScanAt < 4000) return;
      // Streaming page: DOM is dirty on every tick, so cap
      // full scans at one per 3s (low-end phones: a full
      // button walk every 1.5s while tokens stream is the
      // jank; the desktop twin keeps the same cap only
      // because the marked-card bypass below means a real
      // approval card is never delayed by it). domDirty
      // stays set, so the next tick after the cap scans.
      if (now - lastFullScanAt < 3000 &&
          markedSignature() === lastMarkedSignature) return;
      if (!domDirty &&
          now - lastFullScanAt < (document.hidden ? 15000 : 6000)) return;
    }
    scanning = true;
    try {
    var cards;
    try { cards = findCards(); } catch (e) { return; }
    lastScanAt = now;
    lastFullScanAt = now;
    domDirty = false;
    lastMarkedSignature = markedSignature();
    var stillPresent = {};
    // Signals ride intercepted navigations: several assigns in
    // one tick would replace each other and only the last card
    // would arrive, so dispatch them staggered.
    var queue = [];
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      stillPresent[card.fingerprint] = true;
      if (clickedFresh(window.__museDeckAutoApproveClicked, card.fingerprint, now)) continue;
      var last = lastSentAt[card.fingerprint] || 0;
      // Re-report a card that is still waiting every 20s, so a
      // trust change, unlock, or route restore takes effect
      // without a page reload. Rust deduplicates.
      if (now - last < 20000) continue;
      lastSentAt[card.fingerprint] = now;
      var generation = 0;
      try {
        generation = parseInt(
          localStorage.getItem('__museDeckAutoApproveGen') || '0', 10) || 0;
      } catch (e) {}
      queue.push(['card', {
        fingerprint: card.fingerprint,
        site: siteIn(card.text),
        rank: card.rank,
        generation: generation,
        summary: card.text.slice(0, 4000)
      }]);
    }
    for (var fp in present) {
      if (!stillPresent[fp]) {
        queue.push(['gone', { fingerprint: fp }]);
        // Gone means that card instance ended. Throttle state
        // is forgotten, but clicked state is kept until its
        // expiry: an identical card recreated inside the
        // window is a re-render, not a new approval, while
        // one arriving after expiry reports and clicks afresh.
        delete lastSentAt[fp];
      }
    }
    present = stillPresent;
    queue.forEach(function (item, index) {
      setTimeout(function () { send(item[0], item[1]); }, index * 350);
    });
    } finally {
      scanning = false;
      if (scanQueued) { scanQueued = false; scheduleScan(true); }
    }
  }

  // Coalescing idle scheduler: interval ticks, toggle pushes
  // and visibility returns collapse into one scan, run at
  // idle so it never lands on the account-switch paint. The
  // idle timeout caps approval latency on a busy (streaming)
  // page where idle never comes.
  function scheduleScan(force) {
    // Hidden page: idle callbacks and timers may be suspended
    // indefinitely, so a queued scan could never run and
    // every native watchdog poke would coalesce into it --
    // auto-approve silently dead in the background. There is
    // no paint to protect while hidden, so scan synchronously
    // (scan's own hidden/static/streaming gates bound the
    // cost); a scan queued while visible is superseded.
    if (document.hidden) {
      var pendingForce = scheduledForce;
      if (scheduledTimer !== null) {
        try {
          if (scheduledIsIdle &&
              typeof cancelIdleCallback === 'function') {
            cancelIdleCallback(scheduledTimer);
          } else if (!scheduledIsIdle) {
            clearTimeout(scheduledTimer);
          }
        } catch (err) {}
        scheduledTimer = null;
        scheduledForce = false;
      }
      scan(!!force || pendingForce);
      return;
    }
    if (scheduledTimer !== null) {
      if (force) scheduledForce = true;
      return;
    }
    scheduledForce = !!force;
    var run = function () {
      scheduledTimer = null;
      var f = scheduledForce;
      scheduledForce = false;
      scan(f);
    };
    if (typeof requestIdleCallback === 'function') {
      scheduledIsIdle = true;
      scheduledTimer = requestIdleCallback(run, {
        timeout: force ? 300 : 800
      });
    } else {
      scheduledIsIdle = false;
      scheduledTimer = setTimeout(run, force ? 0 : 50);
    }
  }

  window.__museDeckAutoApproveScan = function () { scheduleScan(true); };
  try {
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { domDirty = true; scheduleScan(true); }
    });
  } catch (e) {}
  setInterval(function () { scheduleScan(false); }, 1500);
  setTimeout(function () { scheduleScan(true); }, 800);
})();
""".trimIndent()

/**
 * Dorong perubahan toggle/percaya tanpa membuat ulang WebView.
 * Mematikan juga melupakan set clicked halaman (cermin forget
 * native): kartu ulangan sesudah opt-in lagi tidak boleh macet
 * di fingerprint yang diklik sebelum toggle. Menyalakan tidak
 * pernah membersihkan — kartu yang masih di layar tetap
 * memegang keadaan sekali-kliknya.
 */
fun autoApproveUpdateScript(enabled: Boolean): String {
    val value = if (enabled) "1" else "0"
    val forget = if (enabled) {
        ""
    } else {
        // Bump the generation too: a click script already
        // queued with the pre-toggle generation must refuse
        // when it lands after this update.
        "window.__museDeckAutoApproveClicked = {}; " +
            "localStorage.setItem('__museDeckAutoApproveGen', " +
            "String((parseInt(localStorage.getItem(" +
            "'__museDeckAutoApproveGen') || '0', 10) || 0) + 1)); "
    }
    return "try { var h = location.hostname.toLowerCase(); " +
        "if (h === 'muse.ai' || h.endsWith('.muse.ai')) { " +
        "localStorage.setItem('__museDeckAutoApprove', '$value'); " +
        forget +
        "if (window.__museDeckAutoApproveScan) " +
        "window.__museDeckAutoApproveScan(); " +
        "} } catch (e) {}"
}

/**
 * Bump generasi saat Stop keep-alive: script klik yang antre
 * dengan generasi sebelum Stop harus menolak saat mendarat.
 * Bendera nyala tidak disentuh.
 */
fun autoApproveBumpGenerationScript(): String =
    "try { var h = location.hostname.toLowerCase(); " +
        "if (h === 'muse.ai' || h.endsWith('.muse.ai')) { " +
        "localStorage.setItem('__museDeckAutoApproveGen', " +
        "String((parseInt(localStorage.getItem(" +
        "'__museDeckAutoApproveGen') || '0', 10) || 0) + 1)); " +
        "} } catch (e) {}"

/**
 * Script klik yang dievaluasi Kotlin sesudah keputusan.
 * Mencari ulang kartu persisnya lewat fingerprint, memverifikasi
 * pasangan Allow+Deny terlihat dan teks laporan benar bagian
 * teks kartu, lalu mengklik Allow sekali dan mengonfirmasi
 * balik. Mode lama juga memeriksa guard checkout/destruktif/
 * rank/baca-saja pada teks kartu utuh; [approveAll] (DWYOR,
 * hanya dari config tersimpan di Kotlin) melewati guard itu —
 * fingerprint, probe, bendera nyala, dan sekali-klik tetap.
 */
fun autoApproveClickScript(
    fingerprint: String,
    summary: String,
    readOnlyGuard: Boolean = false,
    approveAll: Boolean = false,
    generation: Long = 0
): String {
    val fpJson = jsonQuote(fingerprint)
    val probeJson = jsonQuote(summary.take(120))
    return """
(function () {
  var host = location.hostname.toLowerCase();
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai'))) return;
  window.__museDeckAutoApproveClicked =
    window.__museDeckAutoApproveClicked || {};
$PAGE_CORE
$BRIDGE_SEND
  var DESTRUCTIVE = /(^|[^a-z0-9])(delete|deleting|remove all|erase|remove permanently|destroy|format|uninstall|revoke|wipe|drop table|terminate|disconnect|unlink|password|credential|secret key|api key|hapus|hapus permanen|menghapus|hapus semua|cabut akses|putuskan koneksi|hapus akun|kata sandi|kredensial|kunci rahasia|remove|removing|kick|ban|purge|clear all|empty trash|keluarkan|blokir|memblokir)([^a-z0-9]|\u0024)/;
  function isDestructive(text) { return DESTRUCTIVE.test(text.toLowerCase()); }
  var WRITE = /(^|[^a-z0-9])(send|post|publish|upload|share|create|update|edit|delete|remove|reply|comment|invite|add|move|rename|archive|mark|star|follow|join|connect|grant|authorize|save|write|compose|kirim|mengirim|posting|memposting|unggah|mengunggah|bagikan|membagikan|buat|membuat|ubah|mengubah|hapus|menghapus|balas|membalas|komentar|undang|mengundang|tambah|menambah|pindah|memindahkan|simpan|menyimpan|tulis|menulis|hubungkan|menghubungkan|ikuti|mengikuti|gabung|bergabung|tandai|menandai|arsipkan|mengarsipkan|sending|uploading|sharing|creating|updating|editing|replying|commenting|inviting|adding|moving|renaming|archiving|marking|following|joining|connecting|granting|authorizing|saving|writing|composing|book|booking|schedule|scheduling|forward|forwarding|merge|merging|enable|enabling|change|changing|cancel|canceling|cancelling|transfer|transferring|run|running|execute|executing|charge|charging|authorize access|grant access|jadwalkan|menjadwalkan|teruskan|meneruskan|gabungkan|mengaktifkan|aktifkan|batalkan|membatalkan|jalankan|menjalankan|eksekusi|mengakses akun|accept|accepting|close|closing|label|labeling|organise|organising|organize|organizing|submit|submitting|install|installing|respond|responding|react|reacting|pin|pinning|unpin|mute|muting|unmute|block|blocking|unblock|report|reporting|vote|voting|assign|assigning|rsvp|terima|menerima|tutup|menutup|rapikan|merapikan|ajukan|mengajukan|pasang|memasang|beri label|keluarkan|blokir|memblokir|laporkan|melaporkan|tetapkan|menetapkan|disable|disabling|export|exporting|unsubscribe|unfollow|sign in|log in|login|modify|modifying|reserve|reserving|clear|kirimkan|tambahkan|perbarui|memperbarui|matikan|ganti|mengganti)([^a-z0-9]|\u0024)/;
  var readOnlyGuard = $readOnlyGuard;
  var approveAll = $approveAll;
  var target = $fpJson;
  var probe = $probeJson;
  if (clickedFresh(window.__museDeckAutoApproveClicked, target, Date.now())) return;

  // Muse hides standing "Always allow" grants behind the
  // split-button options menu ([aria-haspopup="menu"], Radix
  // portal controlled by aria-controls) on right-panel and
  // combined cards; the direct button is only Allow once (or
  // the action label). Fork: open that menu and click the
  // Always allow item when present, so auto-approve persists
  // instead of clicking Allow once and asking again.
  function clickable(el) {
    return !!el && !el.disabled &&
      !(el.getAttribute && el.getAttribute('aria-disabled') === 'true') &&
      visible(el);
  }
  function isMenuTrigger(el) {
    return !!(el && el.getAttribute &&
      el.getAttribute('aria-haspopup') === 'menu');
  }
  function menuLabelOf(el) {
    var raw = el.innerText || el.textContent ||
      (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || '';
    return raw.trim().toLowerCase().replace(/\s+/g, ' ');
  }
  function findMenuTrigger(card) {
    var root = card.container;
    var allow = card.allowBtn;
    if (isMenuTrigger(allow)) return allow;
    var node = allow && allow.parentElement;
    for (var d = 0; node && d < 6; d++) {
      var m = node.querySelector
        ? node.querySelector('[aria-haspopup="menu"]') : null;
      if (m && clickable(m)) return m;
      if (node === root) break;
      node = node.parentElement;
    }
    if (root && root.querySelector) {
      var rm = root.querySelector('[aria-haspopup="menu"]');
      if (rm && clickable(rm)) return rm;
    }
    return null;
  }
  function alwaysItemIn(menuBtn) {
    var lists = [];
    var controls = menuBtn.getAttribute('aria-controls');
    if (controls) {
      var list = null;
      try { list = document.getElementById(controls); } catch (e) {}
      if (list) lists.push(list);
    }
    if (!lists.length &&
        menuBtn.getAttribute('aria-expanded') === 'true') {
      var menus = document.querySelectorAll(
        '[role="menu"], [data-radix-menu-content]');
      for (var i = 0; i < menus.length; i++) {
        if (clickable(menus[i])) lists.push(menus[i]);
      }
    }
    for (var l = 0; l < lists.length; l++) {
      var items = lists[l].querySelectorAll(
        '[role="menuitem"], [role="menuitemradio"], ' +
        '[role="menuitemcheckbox"]');
      for (var j = 0; j < items.length; j++) {
        var it = items[j];
        if (!clickable(it)) continue;
        var lbl = menuLabelOf(it)
          .replace(/^[\s\u2713\u2714\u2022\u00b7*]+/, '');
        if (ALLOW_ALWAYS.test(lbl)) return it;
      }
    }
    return null;
  }
  function closeAlwaysMenu(menuBtn) {
    try {
      if (menuBtn &&
          menuBtn.getAttribute('aria-expanded') === 'true') {
        document.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape', bubbles: true, cancelable: true
        }));
      }
    } catch (e) {}
  }
  function tryAlwaysMenu(menuBtn, done) {
    var waited = 0;
    var clickedTrigger = false;
    var finished = false;
    function finish(item) {
      if (finished) return;
      finished = true;
      done(item || null);
    }
    function pointerDown() {
      try {
        if (typeof PointerEvent === 'function') {
          menuBtn.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, composed: true,
            button: 0, pointerType: 'mouse'
          }));
        } else {
          var ev = document.createEvent('Event');
          ev.initEvent('pointerdown', true, true);
          menuBtn.dispatchEvent(ev);
        }
      } catch (e) {
        try { menuBtn.click(); } catch (e2) {}
      }
    }
    if (menuBtn.getAttribute('aria-expanded') !== 'true') {
      pointerDown();
    }
    var timer = setInterval(function () {
      waited += 100;
      if (menuBtn.isConnected === false) {
        clearInterval(timer);
        finish(null);
        return;
      }
      var item = alwaysItemIn(menuBtn);
      if (item) {
        clearInterval(timer);
        finish(item);
        return;
      }
      var expanded = menuBtn.getAttribute('aria-expanded') === 'true';
      if (expanded && waited >= 300) {
        clearInterval(timer);
        closeAlwaysMenu(menuBtn);
        finish(null);
        return;
      }
      if (!clickedTrigger && waited >= 300 && !expanded) {
        clickedTrigger = true;
        try { menuBtn.click(); } catch (e) {}
      }
      if (waited >= 1500) {
        clearInterval(timer);
        closeAlwaysMenu(menuBtn);
        finish(null);
      }
    }, 100);
  }
  function gatesStillOpen() {
    try {
      if (localStorage.getItem('__museDeckAutoApprove') !== '1') {
        return false;
      }
      var generation = parseInt(
        localStorage.getItem('__museDeckAutoApproveGen') || '0', 10) || 0;
      return generation === $generation;
    } catch (e) { return false; }
  }
  function fallbackAllow(card) {
    if (card.allowBtn && !isMenuTrigger(card.allowBtn) &&
        clickable(card.allowBtn)) return card.allowBtn;
    var root = card.container;
    if (root && root.querySelectorAll) {
      var bs = root.querySelectorAll('button, [role="button"]');
      var best = null;
      var bestKey = 99;
      for (var i = 0; i < bs.length; i++) {
        var b = bs[i];
        if (!clickable(b) || isMenuTrigger(b)) continue;
        var r = allowRank(label(b));
        if (r < 0) continue;
        if (rankKey(r) < bestKey) { best = b; bestKey = rankKey(r); }
      }
      if (best) return best;
    }
    return null;
  }
  function missClick() {
    clearClicked(window.__museDeckAutoApproveClicked, target);
    send('click-missed', { fingerprint: target });
  }
  function clickAndConfirm(btn) {
    try { btn.click(); } catch (e) { missClick(); return; }
    send('clicked', { fingerprint: target });
  }

  var cards;
  try { cards = findCards(); } catch (e) { return; }
  for (var i = 0; i < cards.length; i++) {
    var card = cards[i];
    if (card.fingerprint !== target) continue;
    if (probe && card.text.indexOf(probe) < 0) break;
    if (!approveAll && isCheckout(card.text)) break;
    if (!approveAll && isDestructive(card.text)) break;
    if (!approveAll && card.rank === 3) break;
    if (!approveAll && readOnlyGuard && WRITE.test(card.text.toLowerCase())) break;
    try {
      if (localStorage.getItem('__museDeckAutoApprove') !== '1') break;
      // Generation token: an opt-out/lock/Stop bump landing
      // between the report and this click invalidates it.
      var generation = parseInt(
        localStorage.getItem('__museDeckAutoApproveGen') || '0', 10) || 0;
      if (generation !== $generation) break;
    } catch (e) { break; }
    markClicked(window.__museDeckAutoApproveClicked, target, Date.now());
    if (approveAll && card.rank === 3 && card.allowBtn &&
        !isMenuTrigger(card.allowBtn)) {
      clickAndConfirm(card.allowBtn);
      return;
    }
    var menuBtn = approveAll ? findMenuTrigger(card) : null;
    if (menuBtn) {
      (function (cardRef, menuRef) {
        tryAlwaysMenu(menuRef, function (item) {
          if (item) {
            if (!gatesStillOpen() ||
                menuRef.isConnected === false ||
                item.isConnected === false) {
              closeAlwaysMenu(menuRef);
              missClick();
              return;
            }
            try { item.click(); } catch (e) {
              closeAlwaysMenu(menuRef);
              missClick();
              return;
            }
            send('clicked', { fingerprint: target });
            return;
          }
          if (!gatesStillOpen()) { missClick(); return; }
          var fallback = fallbackAllow(cardRef);
          if (!fallback) { missClick(); return; }
          clickAndConfirm(fallback);
        });
      })(card, menuBtn);
      return;
    }
    if (!card.allowBtn) { missClick(); return; }
    clickAndConfirm(card.allowBtn);
    return;
  }
  send('click-missed', { fingerprint: target });
})();
""".trimIndent()
}

/** Kutip string sebagai literal JSON/JS yang aman. */
private fun jsonQuote(raw: String): String {
    val out = StringBuilder("\"")
    for (c in raw) {
        when {
            c == '"' -> out.append("\\\"")
            c == '\\' -> out.append("\\\\")
            c == '\n' -> out.append("\\n")
            c == '\r' -> out.append("\\r")
            c == '\t' -> out.append("\\t")
            c.code < 0x20 -> out.append(
                "\\u" + c.code.toString(16).padStart(4, '0')
            )
            else -> out.append(c)
        }
    }
    return out.append('"').toString()
}
