package com.musedeck.app

/**
 * Status sesi + terakhir aktif per akun.
 *
 * Kuota/kredit Muse TIDAK ditampilkan: tidak ada jalur resmi/stabil
 * yang bisa dibaca aplikasi pihak ketiga, dan mengarang angka dari
 * endpoint internal yang tidak terdokumentasi adalah kebohongan UI.
 * Yang jujur bisa ditampilkan: halaman akun terakhir termuat di mana
 * (Muse / halaman login / belum dibuka) dan kapan terakhir aktif.
 * Modul murni (tanpa Android) supaya bisa di-unit-test.
 */

enum class SessionStatus { NOT_OPENED, MUSE_LOADED, LOGIN_PAGE, OTHER_PAGE }

/**
 * Kategorikan URL terakhir akun tanpa menyimpan URL/query-nya.
 *
 * Akar bug "Sudah login padahal halaman login": beranda muse.ai
 * (path "/") menampilkan form login untuk yang belum masuk, jadi
 * host muse.ai saja BUKAN bukti sudah login. Root/landing tanpa
 * sinyal halaman = belum diketahui; hanya path chat yang jelas
 * (mis. /chat/...) atau sinyal halaman (sessionStatusForPage)
 * yang boleh mengklaim sudah login.
 */
fun sessionStatusForUrl(host: String?, path: String?): SessionStatus {
    val h = host?.trim()?.lowercase() ?: return SessionStatus.NOT_OPENED
    if (h.isEmpty()) return SessionStatus.NOT_OPENED
    val segments = path?.lowercase().orEmpty()
        .split('/').filter { it.isNotEmpty() }
    val looksLogin = h == "accounts.google.com" ||
        h == "appleid.apple.com" ||
        h == "login.microsoftonline.com" ||
        segments.any {
            it in setOf("login", "signin", "sign-in", "auth", "oauth", "authorize")
        }
    val isMuse = h == "muse.ai" || h.endsWith(".muse.ai")
    return when {
        looksLogin -> SessionStatus.LOGIN_PAGE
        isMuse && segments.firstOrNull() in setOf("chat", "chats", "c") ->
            SessionStatus.MUSE_LOADED
        isMuse && segments.isEmpty() -> SessionStatus.NOT_OPENED
        isMuse -> SessionStatus.OTHER_PAGE
        else -> SessionStatus.OTHER_PAGE
    }
}

/**
 * Sinyal halaman yang dibaca dari DOM secara sah: hanya boolean
 * keberadaan form login / kotak chat, dihitung di dalam halaman.
 * Tidak ada teks halaman, email, atau isi chat yang keluar.
 */
data class PageSignals(
    val hasEmailInput: Boolean,
    val hasPasswordInput: Boolean,
    val hasSignInAction: Boolean,
    val hasChatComposer: Boolean
)

/**
 * Status dari URL + sinyal halaman. Form login menang atas segalanya
 * (halaman login = "Belum login" walau URL-nya muse.ai/), kotak
 * chat berarti sudah masuk, sisanya ikut kategori URL yang jujur.
 */
fun sessionStatusForPage(
    host: String?,
    path: String?,
    signals: PageSignals?
): SessionStatus {
    if (signals != null) {
        val loginForm = signals.hasPasswordInput ||
            (signals.hasEmailInput && signals.hasSignInAction)
        if (loginForm) return SessionStatus.LOGIN_PAGE
        if (signals.hasChatComposer) return SessionStatus.MUSE_LOADED
    }
    return sessionStatusForUrl(host, path)
}

fun sessionStatusLabel(status: SessionStatus, language: UiLanguage): String {
    val id = language == UiLanguage.INDONESIAN
    // Pendek dan jujur untuk baris akun: "Sudah login" hanya bila
    // halaman chat/form terbukti, bukan sekadar host termuat.
    return when (status) {
        SessionStatus.NOT_OPENED ->
            if (id) "Belum diketahui" else "Not known yet"
        SessionStatus.MUSE_LOADED ->
            if (id) "Sudah login" else "Signed in"
        SessionStatus.LOGIN_PAGE ->
            if (id) "Belum login" else "Not signed in"
        SessionStatus.OTHER_PAGE ->
            if (id) "Belum diketahui" else "Not known yet"
    }
}

/** "baru saja" / "5 mnt lalu" / "3 jam lalu" / "2 hari lalu". */
fun relativeTimeLabel(lastActiveMs: Long, nowMs: Long, language: UiLanguage): String {
    val id = language == UiLanguage.INDONESIAN
    if (lastActiveMs <= 0L) {
        return if (id) "Terakhir aktif: belum pernah" else "Last active: never"
    }
    val diffMin = ((nowMs - lastActiveMs) / 60_000L).coerceAtLeast(0L)
    return when {
        diffMin < 1 -> if (id) "Terakhir aktif: baru saja" else "Last active: just now"
        diffMin < 60 ->
            if (id) "Terakhir aktif: $diffMin mnt lalu"
            else "Last active: $diffMin min ago"
        diffMin < 24 * 60 -> {
            val hours = diffMin / 60
            if (id) "Terakhir aktif: $hours jam lalu"
            else "Last active: $hours h ago"
        }
        else -> {
            val days = diffMin / (24 * 60)
            if (id) "Terakhir aktif: $days hari lalu"
            else "Last active: $days d ago"
        }
    }
}

/** Versi pendek untuk baris akun: "baru saja" / "5 mnt lalu". */
fun relativeTimeShort(lastActiveMs: Long, nowMs: Long, language: UiLanguage): String {
    val id = language == UiLanguage.INDONESIAN
    if (lastActiveMs <= 0L) return if (id) "belum pernah aktif" else "never active"
    val diffMin = ((nowMs - lastActiveMs) / 60_000L).coerceAtLeast(0L)
    return when {
        diffMin < 1 -> if (id) "baru saja" else "just now"
        diffMin < 60 -> if (id) "$diffMin mnt lalu" else "$diffMin min ago"
        diffMin < 24 * 60 -> {
            val hours = diffMin / 60
            if (id) "$hours jam lalu" else "$hours h ago"
        }
        else -> {
            val days = diffMin / (24 * 60)
            if (id) "$days hari lalu" else "$days d ago"
        }
    }
}

/**
 * Shortcut keyboard fisik (hardware keyboard/tablet): Ctrl+1..9 pindah
 * akun, Ctrl+Tab akun berikut, Ctrl+Shift+Tab akun sebelum, Ctrl+T
 * tambah akun. Mengembalikan aksi atau null (biarkan WebView).
 * Keycode memakai nilai android.view.KeyEvent, ditulis sebagai angka
 * supaya modul ini murni: TAB=61, T=48, 1..9 = 8..16.
 */
sealed interface ShortcutAction {
    data class SwitchTo(val index: Int) : ShortcutAction
    data object NextAccount : ShortcutAction
    data object PreviousAccount : ShortcutAction
    data object AddAccount : ShortcutAction
}

fun shortcutAction(
    keyCode: Int,
    ctrlPressed: Boolean,
    shiftPressed: Boolean
): ShortcutAction? {
    if (!ctrlPressed) return null
    return when {
        keyCode in 8..16 -> ShortcutAction.SwitchTo(keyCode - 8)
        keyCode == 61 && shiftPressed -> ShortcutAction.PreviousAccount
        keyCode == 61 -> ShortcutAction.NextAccount
        keyCode == 48 -> ShortcutAction.AddAccount
        else -> null
    }
}

/** Nama file download aman: tanpa path, tanpa karakter kontrol. */
fun safeDownloadFileName(raw: String?): String {
    val cleaned = (raw ?: "")
        .substringAfterLast('/')
        .substringAfterLast('\\')
        // Bidi/format controls spoof the visible extension;
        // desktop sanitize strips the same set.
        .replace(
            Regex(
                "[\\u0000-\\u001f\\u007f/:*?\"<>|\\u00ad" +
                    "\\u200b-\\u200f\\u202a-\\u202e" +
                    "\\u2060-\\u2064\\ufeff]"
            ), "_"
        )
        .trim()
        .trim('.')
        .trim()
    // Cap by UTF-8 bytes (200, desktop parity), not chars:
    // filesystems limit a name component to 255 bytes and a
    // multibyte name can exceed that at far fewer chars. The
    // extension and a " (n)" dedupe suffix keep their room;
    // surrogate pairs are never split.
    if (cleaned.toByteArray(Charsets.UTF_8).size <= 200) {
        return cleaned.ifEmpty { "download" }
    }
    val (stem, ext) = splitDownloadName(cleaned)
    val suffix = ext?.let { ".$it" } ?: ""
    val budget = 200 - suffix.toByteArray(Charsets.UTF_8).size
    var cut = stem
    while (cut.isNotEmpty() &&
        cut.toByteArray(Charsets.UTF_8).size > budget
    ) {
        cut = cut.dropLast(1)
    }
    cut = cut.trimEnd('.', ' ')
    if (cut.isNotEmpty() && cut.last().isHighSurrogate()) {
        cut = cut.dropLast(1)
    }
    return (cut + suffix).ifEmpty { "download" }
}
