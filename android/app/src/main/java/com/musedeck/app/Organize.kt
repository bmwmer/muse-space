package com.musedeck.app

import java.net.URI

/**
 * Folder akun + project side chat tersimpan (ala Discord).
 *
 * Modul murni (tanpa Android) supaya aturannya bisa di-unit-test
 * dan sama dengan desktop (src-tauri/src/organize.rs): folder
 * mengelompokkan akun (hapus folder tidak menghapus akun, tetap
 * di layar Akun), project berisi side chat {judul, link
 * muse.ai, akun terkait} di layar Project sendiri.
 * Link hanya https://muse.ai — subdomain, kredensial, port
 * lain, dan host mirip (muse.ai.evil.example) ditolak, supaya
 * chat tersimpan tidak pernah jadi jalan memuat halaman asing
 * di dalam akun. Akun terkait yang hilang: chat tetap ada,
 * referensinya dikosongkan, pengguna memilih perbaiki/hapus —
 * tidak pernah dibuka di akun yang salah.
 */

data class AccountFolder(
    val id: String,
    var name: String,
    var collapsed: Boolean = false
)

data class SavedChat(
    val id: String,
    var title: String,
    var url: String,
    /** Kosong = akun terkait sudah hilang. */
    var accountId: String = "",
    /** Label bebas (dibersihkan cleanTag), unik per chat
     *  tanpa peduli huruf besar/kecil. Data lama = kosong. */
    val tags: MutableList<String> = mutableListOf(),
    /** Status manual: "", "running", "done", "stuck".
     *  Hanya pengguna yang mengisi; radar hanya menyarankan. */
    var status: String = ""
)

/** Satu catatan keputusan di project; waktu unix detik. */
data class DecisionNote(
    val id: String,
    var text: String,
    var createdAt: Long = 0L,
    var updatedAt: Long = 0L
)

data class Project(
    val id: String,
    var name: String,
    var collapsed: Boolean = false,
    val chats: MutableList<SavedChat> = mutableListOf(),
    /** Catatan keputusan, tersimpan terlama dulu. */
    val decisions: MutableList<DecisionNote> = mutableListOf()
)

const val MAX_FOLDERS = 100
const val MAX_PROJECTS = 100
const val MAX_CHATS_PER_PROJECT = 500
const val MAX_ORG_NAME_CHARS = 80
const val MAX_CHAT_TITLE_CHARS = 120
const val MAX_TAGS_PER_CHAT = 12
const val MAX_TAG_CHARS = 32
const val MAX_DECISIONS_PER_PROJECT = 200
const val MAX_DECISION_CHARS = 2000
/** Status manual yang sah; "" = belum diisi. */
val CHAT_STATUSES = listOf("running", "done", "stuck")
const val MAX_DECISION_TS = 4_102_444_800L

/** Nama folder/project bersih, atau null bila kosong. */
fun cleanOrgName(raw: String): String? {
    val name = raw.filterNot { it.isISOControl() }
        .trim().take(MAX_ORG_NAME_CHARS)
    return name.ifEmpty { null }
}

fun cleanChatTitle(raw: String): String? {
    val title = raw.filterNot { it.isISOControl() }
        .trim().take(MAX_CHAT_TITLE_CHARS)
    return title.ifEmpty { null }
}

/** Karakter format tak terlihat (zero-width, bidi override,
 *  BOM, soft hyphen): dibuang supaya tidak bisa memalsukan
 *  label duplikat. Sama dengan organize.rs/project-meta.ts. */
private fun isFormatChar(c: Char): Boolean =
    c in '\u200B'..'\u200F' || c in '\u202A'..'\u202E' ||
        c in '\u2060'..'\u2064' || c == '\uFEFF' || c == '\u00AD'

/** Bersihkan satu label bebas, atau null bila kosong/kepanjangan
 *  (kepanjangan ditolak, bukan dipotong diam-diam sampai dua
 *  label berbeda menyatu). "#" di depan dibuang; huruf unicode
 *  selamat, hanya yang tak terlihat dibuang. */
fun cleanTag(raw: String): String? {
    val tag = raw.filterNot { it.isISOControl() || isFormatChar(it) }
        .replace(Regex("\\s+"), " ")
        .trim().trimStart('#').trim()
    if (tag.isEmpty()) return null
    // Hitung code point, bukan unit UTF-16 (emoji = 1).
    if (tag.codePointCount(0, tag.length) > MAX_TAG_CHARS) return null
    return tag
}

fun tagKey(tag: String): String = tag.lowercase()

/** Warna otomatis label: label sama = hue sama, sesudah
 *  restart juga (hash FNV dari label huruf kecil). */
fun tagHue(tag: String): Int {
    var hash = 0x811c9dc5.toInt()
    // Per code point, sama dengan project-meta.ts.
    for (point in tagKey(tag).codePoints().toArray()) {
        hash = hash xor point
        hash *= 0x01000193
    }
    return (hash.toLong() and 0xFFFFFFFFL).rem(360).toInt()
}

fun cleanDecision(raw: String): String? {
    val text = raw.filter {
        it == '\n' || (!it.isISOControl() && !isFormatChar(it))
    }.trim()
    if (text.isEmpty()) return null
    if (text.codePointCount(0, text.length) > MAX_DECISION_CHARS) {
        return null
    }
    return text
}

fun validChatStatus(status: String): Boolean =
    status.isEmpty() || status in CHAT_STATUSES

fun normalizeChatStatus(status: String?): String =
    if (status != null && status in CHAT_STATUSES) status else ""

/** Saran status dari radar akun. Hanya selagi status manual
 *  kosong (keputusan pengguna tidak diganggu), dan menunggu
 *  persetujuan tidak menyarankan apa pun. Menerapkan saran
 *  selalu ketukan pengguna; fungsi ini tidak menulis apa pun. */
fun radarSuggestion(
    radar: AgentStatus?,
    current: String
): String? {
    if (current.isNotEmpty()) return null
    return when (radar) {
        AgentStatus.WORKING -> "running"
        AgentStatus.DONE -> "done"
        // Senyap lama = masih bekerja (tugas panjang), bukan macet.
        AgentStatus.STUCK_SUSPECTED -> "running"
        else -> null
    }
}

/** Ringkasan satu baris catatan keputusan untuk kartu. */
fun decisionSummary(text: String, maxChars: Int = 140): String {
    val flat = text.replace(Regex("\\s+"), " ").trim()
    val points = flat.codePoints().toArray()
    if (points.size <= maxChars) return flat
    return String(points, 0, maxOf(0, maxChars - 1)).trimEnd() + "…"
}

/** Semua label yang dipakai: tersering dulu, ejaan pertama
 *  dipertahankan. Pasangan (label tampil, kunci, jumlah). */
fun collectTags(
    projects: List<Project>
): List<Triple<String, String, Int>> {
    val byKey = linkedMapOf<String, Triple<String, String, Int>>()
    for (project in projects) {
        for (chat in project.chats) {
            for (raw in chat.tags) {
                val tag = cleanTag(raw) ?: continue
                val key = tagKey(tag)
                val entry = byKey[key]
                byKey[key] = if (entry == null) {
                    Triple(tag, key, 1)
                } else {
                    Triple(entry.first, key, entry.third + 1)
                }
            }
        }
    }
    return byKey.values.sortedWith(
        compareByDescending<Triple<String, String, Int>> { it.third }
            .thenBy { it.second }
    )
}

/** Satu-satunya aturan link side chat: https di muse.ai. */
fun isValidMuseChatUrl(raw: String): Boolean {
    val text = raw.trim()
    if (text.isEmpty() || text.length > 2048) return false
    val uri = try {
        URI(text)
    } catch (e: Exception) {
        return false
    }
    return uri.scheme.equals("https", ignoreCase = true) &&
        uri.host.equals("muse.ai", ignoreCase = true) &&
        uri.userInfo == null &&
        (uri.port == -1 || uri.port == 443)
}

private fun validOrgId(id: String): Boolean =
    id.isNotEmpty() && id.length <= 128 &&
        id.all { it.isLetterOrDigit() || it == '-' || it == '_' }

/**
 * Perbaiki data organize dari penyimpanan: id duplikat/rusak
 * dibuang, jumlah dibatasi, nama dibersihkan, chat berlink
 * bukan muse.ai dibuang, referensi akun hilang dikosongkan
 * (chat-nya tetap). Mengembalikan pasangan bersih.
 */
fun sanitizeOrganize(
    folders: List<AccountFolder>,
    projects: List<Project>,
    accountIds: Set<String>
): Pair<List<AccountFolder>, List<Project>> {
    val seen = mutableSetOf<String>()
    val cleanFolders = folders.mapNotNull { folder ->
        val name = cleanOrgName(folder.name)
        if (!validOrgId(folder.id) || !seen.add(folder.id) ||
            name == null
        ) {
            null
        } else {
            folder.copy(name = name)
        }
    }.take(MAX_FOLDERS)
    val cleanProjects = projects.mapNotNull { project ->
        val name = cleanOrgName(project.name)
        if (!validOrgId(project.id) || !seen.add(project.id) ||
            name == null
        ) {
            return@mapNotNull null
        }
        val chats = project.chats.mapNotNull { chat ->
            val title = cleanChatTitle(chat.title)
            if (!validOrgId(chat.id) || !seen.add(chat.id) ||
                title == null || !isValidMuseChatUrl(chat.url)
            ) {
                null
            } else {
                // Label/status hiasan di chat, bukan alasan
                // membuangnya: label kotor dibersihkan/dibuang,
                // duplikat menyatu, status tak dikenal kosong.
                val seenTags = mutableSetOf<String>()
                val tags = chat.tags.mapNotNull { cleanTag(it) }
                    .filter { seenTags.add(tagKey(it)) }
                    .take(MAX_TAGS_PER_CHAT)
                chat.copy(
                    title = title,
                    url = chat.url.trim(),
                    accountId = if (chat.accountId in accountIds) {
                        chat.accountId
                    } else {
                        ""
                    },
                    tags = tags.toMutableList(),
                    status = normalizeChatStatus(chat.status)
                )
            }
        }.take(MAX_CHATS_PER_PROJECT)
        val decisions = project.decisions.mapNotNull { note ->
            val text = cleanDecision(note.text)
            if (!validOrgId(note.id) || !seen.add(note.id) ||
                text == null
            ) {
                null
            } else {
                val created = note.createdAt
                    .coerceIn(0L, MAX_DECISION_TS)
                DecisionNote(
                    note.id, text, created,
                    note.updatedAt.coerceIn(0L, MAX_DECISION_TS)
                        .coerceAtLeast(created)
                )
            }
        // Stored oldest first: over the cap, keep the newest
        // decisions, not the oldest.
        }.takeLast(MAX_DECISIONS_PER_PROJECT)
        Project(
            project.id, name, project.collapsed,
            chats.toMutableList(), decisions.toMutableList()
        )
    }.take(MAX_PROJECTS)
    return cleanFolders to cleanProjects
}

/**
 * Badge radar folder: status paling mendesak di dalamnya menang
 * (menunggu > bekerja > senyap lama > selesai).
 */
fun folderAggregateStatus(
    statuses: List<AgentStatus>
): AgentStatus? {
    val rank = mapOf(
        AgentStatus.WAITING_APPROVAL to 0,
        AgentStatus.WORKING to 1,
        AgentStatus.STUCK_SUSPECTED to 2,
        AgentStatus.DONE to 3
    )
    return statuses.filter { it in rank }
        .minByOrNull { rank.getValue(it) }
}

enum class OrgEmptyKind { FOLDER, PROJECT, PROJECTS }

/** Baris daftar hub terpadu: folder, akun, project, chat. */
sealed interface OrgRow {
    data class FolderRow(
        val folder: AccountFolder,
        val count: Int,
        val aggregate: AgentStatus?
    ) : OrgRow

    data object UngroupedRow : OrgRow
    data class AccountRow(
        val account: HubAccount,
        val inFolder: Boolean
    ) : OrgRow

    data class ProjectRow(val project: Project) : OrgRow

    /** Tombol "+ Side chat baru" + "Tempel link…" per project. */
    data class ProjectActionsRow(val project: Project) : OrgRow

    /** Kepala catatan keputusan + tombol "+ Catatan". */
    data class DecisionsHeaderRow(val project: Project) : OrgRow

    /** Satu catatan keputusan (ringkas; ketuk = edit). */
    data class DecisionRow(
        val project: Project,
        val note: DecisionNote
    ) : OrgRow
    data class ChatRow(
        val project: Project,
        val chat: SavedChat
    ) : OrgRow

    data class EmptyRow(
        val kind: OrgEmptyKind,
        val folderId: String? = null
    ) : OrgRow
}

/**
 * Akun yang tampil sesudah cari+filter+urut, sadar folder:
 * pencarian cocok nama/email akun ATAU nama foldernya. Filter
 * chip dan urutan lama tetap berlaku persis.
 */
fun visibleOrgAccounts(
    accounts: List<HubAccount>,
    folders: List<AccountFolder>,
    query: String,
    filter: HubFilter,
    sort: HubSort
): List<HubAccount> {
    val q = query.trim().lowercase()
    val folderName = folders.associate { it.id to it.name }
    return filterHubAccounts(accounts, "", filter, sort).filter {
        q.isEmpty() ||
            it.name.lowercase().contains(q) ||
            it.email.lowercase().contains(q) ||
            (folderName[it.folderId]?.lowercase()?.contains(q)
                ?: false)
    }
}

/**
 * Susun baris layar Akun: folder (urutan tersimpan) + akunnya,
 * lalu akun tanpa folder. Project TIDAK di sini lagi — project
 * punya layar sendiri (buildProjectRows), sama seperti desktop.
 * Mencari membuka lipatan secara visual (keadaan lipat
 * tersimpan tidak diubah) dan mencakup nama folder. Filter
 * chip menyaring akun saja.
 */
fun buildAccountRows(
    accounts: List<HubAccount>,
    folders: List<AccountFolder>,
    query: String,
    filter: HubFilter,
    sort: HubSort
): List<OrgRow> {
    val q = query.trim().lowercase()
    val searching = q.isNotEmpty()
    val shown = visibleOrgAccounts(
        accounts, folders, query, filter, sort
    )
    val rows = mutableListOf<OrgRow>()
    val folderIds = folders.map { it.id }.toSet()

    for (folder in folders) {
        val members = accounts.filter { it.folderId == folder.id }
        val visible = shown.filter { it.folderId == folder.id }
        val folderMatches = searching &&
            folder.name.lowercase().contains(q)
        if (searching && !folderMatches && visible.isEmpty()) {
            continue
        }
        if (!searching && filter != HubFilter.ALL &&
            visible.isEmpty()
        ) {
            continue
        }
        rows.add(
            OrgRow.FolderRow(
                folder, members.size,
                folderAggregateStatus(members.map { it.agentStatus })
            )
        )
        if (folder.collapsed && !searching) continue
        visible.forEach {
            rows.add(OrgRow.AccountRow(it, inFolder = true))
        }
        if (visible.isEmpty() && filter == HubFilter.ALL) {
            rows.add(
                OrgRow.EmptyRow(OrgEmptyKind.FOLDER, folder.id)
            )
        }
    }

    val ungrouped = shown.filter { it.folderId !in folderIds }
    if (folders.isNotEmpty() &&
        (ungrouped.isNotEmpty() ||
            (!searching && filter == HubFilter.ALL))
    ) {
        rows.add(OrgRow.UngroupedRow)
    }
    ungrouped.forEach {
        rows.add(OrgRow.AccountRow(it, inFolder = false))
    }
    return rows
}

/**
 * Susun baris layar Project: project (urutan tersimpan) +
 * tombol aksi + chat tersimpan. Mencari membuka lipatan
 * secara visual dan mencakup nama project, judul/link chat,
 * dan nama akun terkait. Tanpa project sama sekali = baris
 * kosong PROJECTS (halaman menampilkan penjelasan + tombol
 * buat); pencarian tanpa hasil = daftar kosong (halaman
 * menampilkan "tidak ada yang cocok" + hapus pencarian).
 */
fun buildProjectRows(
    projects: List<Project>,
    accounts: List<HubAccount>,
    query: String,
    tagFilter: String = "",
    statusFilter: String = "",
    expandedDecisions: Set<String> = emptySet(),
    statusText: (String) -> String = { it }
): List<OrgRow> {
    val q = query.trim().lowercase()
    val filtering = q.isNotEmpty() || tagFilter.isNotEmpty() ||
        statusFilter.isNotEmpty()
    val accountName = accounts.associate { it.id to it.name }
    val rows = mutableListOf<OrgRow>()
    for (project in projects) {
        val nameMatches = q.isNotEmpty() &&
            project.name.lowercase().contains(q)
        val decisionMatches = q.isNotEmpty() &&
            project.decisions.any {
                it.text.lowercase().contains(q)
            }
        val chats = project.chats.filter { chat ->
            val status = normalizeChatStatus(chat.status)
            val tags = chat.tags.mapNotNull { cleanTag(it) }
            (statusFilter.isEmpty() || status == statusFilter) &&
                (tagFilter.isEmpty() ||
                    tags.any { tagKey(it) == tagFilter }) &&
                (q.isEmpty() || nameMatches ||
                    chat.title.lowercase().contains(q) ||
                    chat.url.lowercase().contains(q) ||
                    (accountName[chat.accountId]?.lowercase()
                        ?.contains(q) ?: false) ||
                    tags.any { it.lowercase().contains(q) } ||
                    (status.isNotEmpty() &&
                        statusText(status).lowercase().contains(q)))
        }
        // A decision-text match keeps the project visible for
        // a plain search, but must not bypass an active
        // tag/status chat filter.
        val decisionKeepsVisible = decisionMatches &&
            tagFilter.isEmpty() && statusFilter.isEmpty()
        if (filtering && chats.isEmpty() &&
            !decisionKeepsVisible
        ) {
            continue
        }
        rows.add(OrgRow.ProjectRow(project))
        if (project.collapsed && !filtering) continue
        rows.add(OrgRow.ProjectActionsRow(project))
        rows.add(OrgRow.DecisionsHeaderRow(project))
        val notes = project.decisions.asReversed()
        val shownNotes = when {
            // Searching: show the notes that actually match,
            // even when they are older than the newest three.
            q.isNotEmpty() && decisionMatches -> notes.filter {
                it.text.lowercase().contains(q)
            }
            project.id in expandedDecisions -> notes
            else -> notes.take(3)
        }
        shownNotes.forEach {
            rows.add(OrgRow.DecisionRow(project, it))
        }
        chats.forEach {
            rows.add(OrgRow.ChatRow(project, it))
        }
        if (chats.isEmpty() && !filtering) {
            rows.add(OrgRow.EmptyRow(OrgEmptyKind.PROJECT))
        }
    }
    if (!filtering && projects.isEmpty()) {
        rows.add(OrgRow.EmptyRow(OrgEmptyKind.PROJECTS))
    }
    return rows
}

// ---------------- Side chat baru: pelacakan URL ----------------

/** Halaman side chat baru. Beranda BUKAN ini: muse.ai/
 *  redirect ke main chat akun, jadi membuka beranda untuk
 *  "+ Side chat baru" mendaratkan pengguna di main chat
 *  (bug lapangan). /thread/new membuka composer side chat
 *  kosong; sesudah tercipta (pesan pertama) ia jadi
 *  /thread/<uuid>, itulah yang didaftarkan poll capture.
 *  Kembaran desktop: NEW_SIDE_CHAT_URL di lib.rs. */
const val NEW_SIDE_CHAT_URL = "https://muse.ai/thread/new"

/** Berapa lama pelacakan side chat baru menunggu (10 menit,
 *  sama dengan desktop NEW_CHAT_TRACKING_SECS). */
const val NEW_CHAT_TRACKING_MS = 10L * 60L * 1000L

/** Jendela tenang sesudah halaman chat baru dibuka: URL yang
 *  mendarat di jendela ini masuk baseline, bukan tertangkap
 *  (desktop NEW_CHAT_SETTLE) — /thread/new bisa redirect ke
 *  beranda/main chat (belum login, atau rute berubah), dan
 *  mendaftarkan pendaratan itu salah simpan. /thread/<uuid>
 *  yang tercipta baru muncul sesudah pesan pertama, jauh
 *  sesudah jendela ini; kalau tidak pernah muncul, capture
 *  timeout dengan jujur tanpa menyimpan apa pun. */
const val NEW_CHAT_SETTLE_MS = 4_000L

/** Jeda poll URL WebView akun yang dilacak. */
const val NEW_CHAT_POLL_MS = 800L

/** Segmen pertama yang jelas bukan chat: login, setelan/akun,
 *  bantuan, snapshot share, jalur sinyal aplikasi sendiri.
 *  Sama dengan desktop NON_CHAT_FIRST_SEGMENTS. */
private val NON_CHAT_FIRST_SEGMENTS = setOf(
    "login", "signin", "sign-in", "auth", "settings", "account",
    "accounts", "profile", "help", "support", "pricing",
    "download", "explore", "home", "main", "chats", "s", "share",
    "leak"
)

private fun parseUri(raw: String): URI? = try {
    URI(raw.trim())
} catch (e: Exception) {
    null
}

private fun pathSegments(uri: URI): List<String> =
    (uri.path ?: "").split('/')
        .filter { it.isNotEmpty() }
        .map { it.lowercase() }

/** Kunci perbandingan URL: fragment + garis miring akhir tidak
 *  membuat chat berbeda. */
private fun chatUrlKey(raw: String): String? {
    val uri = parseUri(raw) ?: return null
    val path = (uri.rawPath ?: "").removeSuffix("/")
    return "${uri.scheme?.lowercase()}://" +
        "${uri.host?.lowercase()}$path"
}

/** Dua link menunjuk chat yang sama (fragment/slash diabaikan)? */
fun sameChatUrl(a: String, b: String): Boolean {
    val ka = chatUrlKey(a)
    return ka != null && ka == chatUrlKey(b)
}

/**
 * URL ini halaman login (detour sign-in)? Sesudah login,
 * halaman pendaratannya bukan chat yang baru dibuat, jadi
 * pelacakan harus tenang ulang. Mencakup segmen login di
 * muse.ai (aturan desktop looks_like_sign_in_url) dan host
 * login eksternal yang memang dibuka di dalam WebView akun.
 */
fun looksLikeSignInUrl(raw: String): Boolean {
    val uri = parseUri(raw) ?: return false
    val host = uri.host?.lowercase() ?: return false
    if (host in setOf(
            "accounts.google.com", "appleid.apple.com",
            "login.microsoftonline.com"
        )
    ) {
        return true
    }
    return pathSegments(uri).any {
        it in setOf("login", "signin", "sign-in", "auth")
    }
}

/**
 * Putuskan apakah URL akun saat ini adalah side chat baru yang
 * diminta dilacak. Halaman chat barunya sendiri /thread/new
 * dan side chat yang tercipta mendarat di /thread/<id>; sisa
 * aturannya tetap berbasis bentuk agar ejaan chat lain/lama
 * tetap tertangkap (sama dengan desktop capture_candidate):
 *
 * - https di muse.ai persis (aturan link tempel yang sama);
 * - bukan salah satu URL baseline (tempat akun berada —
 *   termasuk main chat-nya kalau itu halaman terakhirnya —
 *   beranda, /thread/new, dan tempat mendarat sesudah dibuka,
 *   jadi redirect balik ke main chat tidak pernah terdaftar);
 * - path yang tampak seperti chat tertentu: /thread/<id>
 *   (atau ejaan minimal dua segmen lain), atau satu segmen
 *   panjang mirip id. Halaman chat baru itu sendiri
 *   (/thread/new, /chat/new, …), halaman seksi polos, dan
 *   halaman login tidak pernah dihitung, ada baseline atau
 *   tidak.
 *
 * Mengembalikan URL yang disimpan (fragment dibuang), atau
 * null untuk terus menunggu. Tebakan salah akan mengarsipkan
 * chat yang salah, jadi yang ambigu terus menunggu dan
 * pemanggil timeout dengan jujur.
 */
fun captureCandidate(
    raw: String,
    baseline: List<String>
): String? {
    if (!isValidMuseChatUrl(raw)) return null
    val uri = parseUri(raw) ?: return null
    val segments = pathSegments(uri)
    val first = segments.firstOrNull() ?: return null
    if (first in NON_CHAT_FIRST_SEGMENTS ||
        first.startsWith("__muse-deck")
    ) {
        return null
    }
    // Halaman chat baru itu sendiri, bagaimanapun ejaannya.
    // /thread/new wajib ditolak dari bentuknya, bukan cuma
    // lewat baseline: ia dua segmen, jadi aturan bentuk-chat
    // generik di bawah akan mendaftarkan composer kosong.
    // "main" adalah nama main chat di posisi yang sama.
    if (segments.size == 1 &&
        first in setOf("chat", "new", "new-chat", "c", "thread")
    ) {
        return null
    }
    if (segments.size == 2 &&
        segments[1] in setOf("new", "new-chat", "main") &&
        first in setOf("chat", "c", "thread")
    ) {
        return null
    }
    val chatShaped = (segments.size == 2 &&
        first in setOf("chat", "c", "thread")) ||
        (segments.size == 1 && first.length >= 12 &&
            first.all {
                (it.isLetterOrDigit() && it.code < 128) ||
                    it == '-' || it == '_'
            })
    if (!chatShaped) return null
    val key = chatUrlKey(raw) ?: return null
    if (baseline.any { chatUrlKey(it) == key }) return null
    return "https://muse.ai${uri.rawPath ?: ""}"
}
