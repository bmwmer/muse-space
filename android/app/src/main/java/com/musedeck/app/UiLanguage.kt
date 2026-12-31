package com.musedeck.app

/**
 * Bahasa tampilan aplikasi (UI) saja: English atau Bahasa Indonesia.
 *
 * Ini TERPISAH dari bahasa halaman di privacy isolation
 * ([IsolationSettings.langMode]): bahasa UI mengubah teks Muse Deck,
 * bahasa halaman mengubah yang dilihat website. Mengganti satu tidak
 * pernah mengubah yang lain.
 *
 * Modul murni (tanpa Android) supaya bisa di-unit-test.
 */
enum class UiLanguage { ENGLISH, INDONESIAN }

/** Baca pilihan tersimpan; nilai rusak/tidak dikenal = belum memilih. */
fun parseUiLanguage(raw: String?): UiLanguage? =
    UiLanguage.entries.firstOrNull { it.name == raw }

/**
 * Default sebelum pengguna memilih: ikut bahasa sistem.
 * Sistem Bahasa Indonesia ("id", kode lama "in") -> Indonesia,
 * selain itu English.
 */
fun defaultUiLanguage(systemLanguage: String?): UiLanguage {
    val lang = systemLanguage?.trim()?.lowercase()?.substringBefore('-')
        ?.substringBefore('_')
    return if (lang == "id" || lang == "in") {
        UiLanguage.INDONESIAN
    } else {
        UiLanguage.ENGLISH
    }
}

/** Pilihan tersimpan selalu menang atas bahasa sistem. */
fun resolveUiLanguage(stored: String?, systemLanguage: String?): UiLanguage =
    parseUiLanguage(stored) ?: defaultUiLanguage(systemLanguage)

/** Tahap onboarding yang harus tampil saat aplikasi dibuka. */
enum class OnboardingStage {
    /** Pengguna baru: layar pilih bahasa besar dulu. */
    LANGUAGE_PICKER,

    /** Bahasa sudah dipilih, tour belum selesai/dilewati. */
    TOUR,

    /** Tidak ada onboarding (selesai, atau pengguna lama hasil update). */
    NONE
}

/**
 * Aturan onboarding:
 * - Tour sudah selesai/dilewati -> tidak tampil lagi.
 * - Pengguna lama (sudah punya data sebelum fitur ini) yang belum
 *   pernah memilih bahasa -> TIDAK dipaksa onboarding saat update.
 * - Pengguna baru -> pilih bahasa dulu, lalu tour.
 * - Bahasa sudah dipilih tapi tour belum selesai (mis. aplikasi
 *   ditutup di tengah tour) -> tour dilanjutkan, bukan picker lagi.
 */
fun onboardingStage(
    hasExistingData: Boolean,
    languageChosen: Boolean,
    tourDone: Boolean
): OnboardingStage = when {
    tourDone -> OnboardingStage.NONE
    !languageChosen && hasExistingData -> OnboardingStage.NONE
    !languageChosen -> OnboardingStage.LANGUAGE_PICKER
    else -> OnboardingStage.TOUR
}

/** Jumlah langkah tour onboarding (termasuk Project, room/
 *  Supabase, sisa token, dan keep-alive latar). */
const val TOUR_STEP_COUNT = 12

/** Jumlah langkah tour "Yang baru". */
const val WHATS_NEW_STEP_COUNT = 12

/**
 * Elemen nyata yang ditunjuk tiap langkah tour. Pemetaan
 * langkah -> target tinggal di sini (murni, teruji) supaya
 * sorotan tidak pernah menunjuk layar yang salah dari teksnya
 * (dulu langkah auto-approve menyorot Privasi).
 */
enum class TourTarget {
    CHAT_ROUTE, CHAT_NO_VPN, ACCOUNTS_LIST, ADD_ACCOUNT,
    DECISION_CHIPS, PROJECTS, ROOM, SETTINGS, PRIVACY_VPN,
    PRIVACY_ROUTE, SETTINGS_KEEPALIVE
}

/** Target sorotan tour pertama per langkah (0-based). */
fun firstRunTourTarget(step: Int): TourTarget = when (
    step.coerceIn(0, TOUR_STEP_COUNT - 1)
) {
    0 -> TourTarget.CHAT_ROUTE
    1 -> TourTarget.ACCOUNTS_LIST
    2 -> TourTarget.ADD_ACCOUNT
    3 -> TourTarget.DECISION_CHIPS
    4 -> TourTarget.PROJECTS
    // Room & broadcast: tab Room sendiri di nav bawah.
    5 -> TourTarget.ROOM
    // Sisa token: info akun ada di daftar Akun.
    6 -> TourTarget.ACCOUNTS_LIST
    7 -> TourTarget.PRIVACY_VPN
    // Panggilan suara: kartu rute di tab Privasi.
    8 -> TourTarget.PRIVACY_ROUTE
    // Keep-alive: switch-nya sendiri di Setelan, bukan
    // seluruh halaman Setelan.
    9 -> TourTarget.SETTINGS_KEEPALIVE
    // Ekspor/impor file sesi: menu akun di daftar Akun.
    10 -> TourTarget.ACCOUNTS_LIST
    else -> TourTarget.SETTINGS
}

/** Target sorotan tour "Yang baru" per langkah (0-based). */
fun whatsNewTourTarget(step: Int): TourTarget = when (
    step.coerceIn(0, WHATS_NEW_STEP_COUNT - 1)
) {
    0 -> TourTarget.CHAT_ROUTE
    // Mode tanpa VPN/proxy: indikator rute di header Chat
    // (dialognya memuat switch; kembarnya ada di Privasi).
    1 -> TourTarget.CHAT_NO_VPN
    2 -> TourTarget.PROJECTS
    3 -> TourTarget.DECISION_CHIPS
    // Auto-approve diatur dari menu akun di daftar Akun.
    4 -> TourTarget.ACCOUNTS_LIST
    // Room & broadcast: tab Room sendiri di nav bawah.
    5 -> TourTarget.ROOM
    // Sisa token: info akun ada di daftar Akun.
    6 -> TourTarget.ACCOUNTS_LIST
    7 -> TourTarget.PRIVACY_ROUTE
    // Panggilan suara: kartu rute di tab Privasi.
    8 -> TourTarget.PRIVACY_ROUTE
    9 -> TourTarget.ACCOUNTS_LIST
    // Keep-alive: switch-nya sendiri di Setelan, bukan
    // seluruh halaman Setelan.
    10 -> TourTarget.SETTINGS_KEEPALIVE
    // Ekspor/impor file sesi: menu akun di daftar Akun.
    else -> TourTarget.ACCOUNTS_LIST
}

/** Sisi layar tempat kartu tour ditaruh. */
enum class TourCardPlacement { TOP, BOTTOM, LEFT, RIGHT }

/**
 * Kartu tour tidak boleh menutupi target yang ditunjuknya:
 * kartu ditaruh di bawah hanya bila seluruh kartu muat di
 * bawah target, di atas hanya bila muat di atas target; bila
 * dua-duanya tidak muat (target setinggi halaman), sisi dengan
 * ruang lebih besar yang dipilih supaya bagian target yang
 * terlihat paling banyak. [cardHeight] termasuk margin kartu.
 */
fun tourCardPlacement(
    targetTop: Int,
    targetBottom: Int,
    overlayHeight: Int,
    cardHeight: Int
): TourCardPlacement {
    if (overlayHeight <= 0 || cardHeight <= 0) {
        return TourCardPlacement.BOTTOM
    }
    val spaceAbove = targetTop.coerceAtLeast(0)
    val spaceBelow = (overlayHeight - targetBottom).coerceAtLeast(0)
    val fitsBelow = spaceBelow >= cardHeight
    val fitsAbove = spaceAbove >= cardHeight
    return when {
        fitsBelow && !fitsAbove -> TourCardPlacement.BOTTOM
        fitsAbove && !fitsBelow -> TourCardPlacement.TOP
        fitsBelow && fitsAbove ->
            // Dua-duanya muat: kartu di sisi yang lebih lapang
            // menjauh dari target (target di paruh atas -> kartu
            // di bawah, dan sebaliknya).
            if (spaceBelow >= spaceAbove) {
                TourCardPlacement.BOTTOM
            } else {
                TourCardPlacement.TOP
            }
        else ->
            if (spaceAbove > spaceBelow) {
                TourCardPlacement.TOP
            } else {
                TourCardPlacement.BOTTOM
            }
    }
}

/** Hasil tata letak kartu tour untuk satu langkah. */
data class TourCardLayout(
    val placement: TourCardPlacement,
    /** Lebar kartu (px), tidak pernah selebar penuh overlay. */
    val cardWidth: Int,
    /**
     * Tinggi kartu maksimum (px). Atas/bawah: 45% tinggi
     * overlay; kiri/kanan (landscape): hampir setinggi
     * overlay. Isi di dalam kartu yang di-scroll, tombol
     * selalu terlihat.
     */
    val maxCardHeight: Int
)

/**
 * Tata letak kartu tour:
 * - Landscape (overlay lebih lebar dari tinggi): kartu panel
 *   samping selebar maks 45% overlay (dijepit min/max),
 *   ditaruh kiri/kanan — sisi yang muat / lebih lapang, dan
 *   untuk target selebar halaman di sisi berlawanan pusat
 *   target supaya bagian target yang terlihat (awal bacaan)
 *   tidak tertutup.
 * - Portrait/sempit: kartu atas/bawah selebar overlay minus
 *   margin (dijepit lebar maks), tinggi maks 45% overlay,
 *   sisi dipilih [tourCardPlacement]; target setinggi
 *   halaman -> kartu di bawah, bagian atas target yang
 *   terlihat tetap bebas.
 * Semua ukuran px; pemanggil memberi margin/min/max dari dp.
 */
fun tourCardLayout(
    overlayWidth: Int,
    overlayHeight: Int,
    targetLeft: Int,
    targetTop: Int,
    targetRight: Int,
    targetBottom: Int,
    cardHeight: Int,
    marginPx: Int,
    minCardWidthPx: Int,
    maxCardWidthPx: Int
): TourCardLayout {
    val safeMargin = marginPx.coerceAtLeast(0)
    val availableWidth = (overlayWidth - 2 * safeMargin)
        .coerceAtLeast(0)
    if (overlayWidth > overlayHeight && overlayHeight > 0) {
        val cardWidth = minOf(
            availableWidth,
            maxOf(
                minCardWidthPx,
                overlayWidth * 45 / 100
            ).coerceAtMost(maxCardWidthPx)
        ).coerceAtLeast(0)
        val occupied = cardWidth + 2 * safeMargin
        val spaceLeft = targetLeft.coerceAtLeast(0)
        val spaceRight = (overlayWidth - targetRight)
            .coerceAtLeast(0)
        val fullWidthTarget =
            targetRight - targetLeft >= overlayWidth * 4 / 5
        val placement = when {
            fullWidthTarget -> {
                // Kartu di sisi berlawanan pusat target;
                // target selebar halaman -> kanan, awal
                // bacaan di kiri tetap terlihat.
                val center = (targetLeft + targetRight) / 2
                if (center > overlayWidth / 2) {
                    TourCardPlacement.LEFT
                } else {
                    TourCardPlacement.RIGHT
                }
            }
            spaceLeft >= occupied && spaceRight < occupied ->
                TourCardPlacement.LEFT
            spaceRight >= occupied && spaceLeft < occupied ->
                TourCardPlacement.RIGHT
            spaceLeft > spaceRight -> TourCardPlacement.LEFT
            else -> TourCardPlacement.RIGHT
        }
        return TourCardLayout(
            placement = placement,
            cardWidth = cardWidth,
            maxCardHeight = (overlayHeight - 2 * safeMargin)
                .coerceAtLeast(0)
        )
    }
    val cardWidth = minOf(availableWidth, maxCardWidthPx)
        .coerceAtLeast(0)
    val maxCardHeight = if (overlayHeight > 0) {
        overlayHeight * 45 / 100
    } else {
        0
    }
    val fullPageTarget = overlayHeight > 0 &&
        targetBottom - targetTop >= overlayHeight * 4 / 5
    val placement = if (fullPageTarget) {
        // Bagian atas halaman yang terlihat bebas; kartu di
        // bawah menutup hanya bagian bawahnya.
        TourCardPlacement.BOTTOM
    } else {
        tourCardPlacement(
            targetTop, targetBottom, overlayHeight,
            minOf(cardHeight, maxCardHeight) + 2 * safeMargin
        )
    }
    return TourCardLayout(placement, cardWidth, maxCardHeight)
}

/**
 * Geseran scroll (px, positif = konten naik) supaya target
 * masuk pita layar yang tidak tertutup kartu tour
 * ([bandTop]..[bandBottom] dalam koordinat overlay). Target
 * lebih tinggi dari pita diratakan ke tepi atas pita.
 */
fun tourScrollDelta(
    targetTop: Int,
    targetBottom: Int,
    bandTop: Int,
    bandBottom: Int
): Int = when {
    bandBottom <= bandTop -> 0
    targetBottom - targetTop >= bandBottom - bandTop ->
        targetTop - bandTop
    targetTop < bandTop -> targetTop - bandTop
    targetBottom > bandBottom -> targetBottom - bandBottom
    else -> 0
}

/**
 * Topik tour yang bisa diulang sendiri dari Setelan (paritas
 * desktop: Room/Project/Token adalah irisan tour yang sama,
 * bukan tour tambahan).
 */
enum class TourTopic { ROOM, PROJECT, TOKEN }

/**
 * Indeks langkah tour pertama (0-based) untuk satu topik.
 * Di Android tiap topik tepat satu langkah existing — Project
 * langkah 5, Room langkah 6, sisa token langkah 7 — jadi
 * replay per topik mengiris langkah itu saja. Indeks ASLI
 * dipertahankan (bukan direnumber dari 0) supaya sorotan
 * [firstRunTourTarget] tetap menunjuk layar yang disebut
 * teks langkahnya.
 */
fun tourTopicStepIndices(topic: TourTopic): List<Int> = when (topic) {
    TourTopic.PROJECT -> listOf(4)
    TourTopic.ROOM -> listOf(5)
    TourTopic.TOKEN -> listOf(6)
}

/** Versi tour "Yang baru" Android saat ini.
 *  Naik ke 0.5.5: unduhan satu ketuk + chat layar penuh +
 *  lebih ringan di HP kelas bawah (langkah pertama) —
 *  pengguna lama (termasuk yang sudah melihat 0.5.4)
 *  melihatnya sekali lagi. */
const val WHATS_NEW_VERSION = "0.5.6"

/**
 * Tour "Yang baru" sekali tampil untuk pengguna lama hasil
 * update: bukan onboarding paksa (bisa dilewati, tidak pernah
 * tampil lagi sesudah dilihat/dilewati). Pengguna baru tidak
 * melihatnya — mereka dapat tour pertama yang sudah memuat
 * fitur yang sama. Versi tersimpan yang lebih baru/sama =
 * sudah dilihat.
 */
fun shouldShowWhatsNew(
    hasExistingData: Boolean,
    onboardingPending: Boolean,
    seenVersion: String?,
    currentVersion: String = WHATS_NEW_VERSION
): Boolean {
    if (!hasExistingData || onboardingPending) return false
    if (seenVersion.isNullOrBlank()) return true
    return compareVersions(seenVersion, currentVersion) < 0
}

/** Pindah langkah tour dengan jepit di ujung (tidak pernah keluar rentang). */
fun tourStepAfter(current: Int, delta: Int, total: Int = TOUR_STEP_COUNT): Int =
    (current + delta).coerceIn(0, (total - 1).coerceAtLeast(0))

/**
 * Pesan error yang aman ditampilkan, dalam bahasa UI.
 *
 * Parser ([WgConfParser]) adalah pintu keamanan config dan pesannya
 * tetap Bahasa Indonesia di sumbernya; terjemahan hanya di lapis
 * tampilan. Pesan yang DIKENAL (parser/cookie di
 * [ERROR_TRANSLATIONS], atau kalimat plain VPN di
 * [KNOWN_PLAIN_MESSAGES] yang sudah dibuat dalam bahasa UI saat
 * dispatch) ditampilkan/diterjemahkan utuh. Sisanya — e.message
 * generik dari IOException dkk, yang teknis dan berbahasa Inggris —
 * TIDAK PERNAH ditampilkan mentah: diganti kalimat plain generik
 * dalam bahasa UI. Detail teknisnya milik log, bukan dialog.
 */
fun localizeErrorMessage(message: String?, language: UiLanguage): String {
    val msg = message?.trim().orEmpty()
    if (msg.isEmpty()) {
        return if (language == UiLanguage.INDONESIAN) {
            "Alasan tidak dikenal."
        } else {
            "Unknown reason."
        }
    }
    // Kalimat plain yang sudah dikenal dua bahasa (termasuk pesan
    // status VPN yang dilewatkan sini lagi saat render, dan yang
    // bahasanya tertinggal sesudah pengguna ganti bahasa UI).
    for (known in KNOWN_PLAIN_MESSAGES) {
        val idMatch = known.idPattern.matchEntire(msg)
        if (idMatch != null) {
            return if (language == UiLanguage.INDONESIAN) {
                msg
            } else {
                fillTemplate(known.enText, idMatch, language)
            }
        }
        val enMatch = known.enPattern.matchEntire(msg)
        if (enMatch != null) {
            return if (language == UiLanguage.INDONESIAN) {
                fillTemplate(known.idText, enMatch, language)
            } else {
                msg
            }
        }
    }
    // Dua pesan tunnel menyematkan e.message mentah di tengahnya;
    // tampilkan versi bersihnya di kedua bahasa.
    for ((pattern, idText, enText) in CLEANED_MESSAGES) {
        if (pattern.containsMatchIn(msg)) {
            return if (language == UiLanguage.INDONESIAN) idText else enText
        }
    }
    for ((pattern, replacement) in ERROR_TRANSLATIONS) {
        if (pattern.containsMatchIn(msg)) {
            return if (language == UiLanguage.INDONESIAN) {
                msg
            } else {
                pattern.replace(msg, replacement)
            }
        }
    }
    return if (language == UiLanguage.INDONESIAN) {
        "Ada yang gagal. Coba lagi; kalau terus berulang, " +
            "tutup lalu buka lagi aplikasinya."
    } else {
        "Something went wrong. Try again; if it keeps " +
            "happening, close and reopen the app."
    }
}

private fun fillTemplate(
    template: String,
    match: MatchResult,
    language: UiLanguage
): String {
    var out = template
    for (i in 1 until match.groupValues.size) {
        val captured = match.groupValues[i]
        // Sisipan kalimat (sebab gagal sambung) ikut diterjemahkan;
        // sisipan IP (tanpa spasi) tidak boleh disentuh.
        val value = if (captured.contains(' ')) {
            localizeErrorMessage(captured, language)
        } else {
            captured
        }
        out = out.replace("\$$i", value)
    }
    return out
}

/** Kalimat plain dua bahasa; $1 = satu-satunya sisipan (IP). */
private data class KnownPlainMessage(
    val idPattern: Regex,
    val enPattern: Regex,
    val idText: String,
    val enText: String
)

private fun knownPlain(idText: String, enText: String): KnownPlainMessage {
    fun pattern(text: String) = Regex(
        "^" + text.split("\$1")
            .joinToString("(.+)") { Regex.escape(it) } + "$"
    )
    return KnownPlainMessage(pattern(idText), pattern(enText), idText, enText)
}

private val KNOWN_PLAIN_MESSAGES: List<KnownPlainMessage> = listOf(
    knownPlain(
        "Profil VPN terpilih tidak ditemukan. Trafik diblokir " +
            "supaya IP asli tidak bocor. Impor profil .conf, " +
            "atau matikan VPN.",
        "The selected VPN profile was not found. Traffic is " +
            "blocked so your real IP does not leak. Import a " +
            ".conf profile, or turn the VPN off."
    ),
    knownPlain(
        "Tunnel VPN putus. Trafik diblokir supaya IP asli " +
            "tidak bocor. Klik Coba lagi, atau matikan VPN.",
        "The VPN tunnel dropped. Traffic is blocked so your " +
            "real IP does not leak. Tap Try again, or turn " +
            "the VPN off."
    ),
    knownPlain(
        "IP tidak berubah setelah tunnel naik (\$1). Trafik " +
            "tetap diblokir. Periksa lokasi/port .conf, lalu " +
            "Coba lagi atau matikan VPN.",
        "The IP did not change after the tunnel came up " +
            "(\$1). Traffic stays blocked. Check the .conf " +
            "location/port, then Try again or turn the VPN off."
    ),
    knownPlain(
        "Tunnel naik tapi IP publik tidak terverifikasi " +
            "(jaringan mungkin memblokir UDP). Trafik tetap " +
            "diblokir. Coba jaringan lain, Coba lagi, atau " +
            "matikan VPN.",
        "The tunnel came up but the public IP could not be " +
            "verified (the network may block UDP). Traffic " +
            "stays blocked. Try another network, Try again, " +
            "or turn the VPN off."
    ),
    knownPlain(
        "IP kembali ke IP asli (\$1) padahal VPN seharusnya " +
            "nyala. Trafik diblokir. Klik Coba lagi, atau " +
            "matikan VPN.",
        "The IP returned to your real IP (\$1) even though " +
            "the VPN should be on. Traffic is blocked. Tap " +
            "Try again, or turn the VPN off."
    ),
    // Sebab di tengahnya sudah hasil localizeErrorMessage
    // (plain/generik), bukan e.message mentah — lihat dispatch
    // ConnectFail di MainActivity.
    knownPlain(
        "Gagal menyambung. \$1 Trafik tetap diblokir.",
        "Failed to connect. \$1 Traffic stays blocked."
    ),
    knownPlain("Gagal menyambung.", "Failed to connect.")
)

/** Pesan dikenal yang menyematkan detail mentah: buang detailnya. */
private val CLEANED_MESSAGES: List<Triple<Regex, String, String>> = listOf(
    Triple(
        Regex("""^Config ditolak mesin WireGuard: .*\. Import ulang file \.conf dari Config Generator\.$"""),
        "Config ditolak mesin WireGuard. Import ulang file " +
            ".conf dari Config Generator.",
        "The WireGuard engine rejected the config. Import a " +
            "fresh .conf file from the Config Generator."
    ),
    Triple(
        Regex("""^Tunnel gagal dinyalakan: .*\. Coba lagi, atau periksa apakah VPN aplikasi lain sedang aktif\.$"""),
        "Tunnel gagal dinyalakan. Coba lagi, atau periksa " +
            "apakah VPN aplikasi lain sedang aktif.",
        "The tunnel failed to start. Try again, or check " +
            "whether another VPN app is currently active."
    ),
    Triple(
        Regex("""^truncated$"""),
        "Unduhan terputus di tengah jalan (file tidak utuh), " +
            "jadi tidak disimpan.",
        "The download was cut off midway (incomplete file), " +
            "so it was not saved."
    )
)

private val ERROR_TRANSLATIONS: List<Pair<Regex, String>> = listOf(
    Regex("""^File config kosong\.$""") to "The config file is empty.",
    Regex("""^File config terlalu besar \(maks 64 KB\)\.$""") to
        "The config file is too large (max 64 KB).",
    Regex("""^File tidak bisa dibuka\.$""") to "The file could not be opened.",
    Regex("""^File config profil ini hilang\. Import ulang file \.conf\.$""") to
        "This profile's config file is missing. Import the .conf file again.",
    Regex("""^Config tersimpan rusak \(bukan base64\)\. Import ulang file \.conf\.$""") to
        "The saved config is damaged (not base64). Import the .conf file again.",
    Regex("""^Config tersimpan rusak \(terlalu pendek\)\. Import ulang file \.conf\.$""") to
        "The saved config is damaged (too short). Import the .conf file again.",
    Regex("""^Config tersimpan tidak bisa dibuka \(kunci perangkat berubah\?\)\. Hapus profil ini lalu import ulang file \.conf\.$""") to
        "The saved config cannot be opened (device key changed?). " +
        "Delete this profile, then import the .conf file again.",
    Regex("""^Bagian \[(.+)\] tidak dikenal\. Config WireGuard hanya \[Interface\] dan \[Peer\]\.$""") to
        "Unknown section [$1]. A WireGuard config only has [Interface] and [Peer].",
    Regex("""^Baris (\d+) tidak terbaca sebagai "Kunci = nilai" di dalam \[Interface\]/\[Peer\]\.$""") to
        "Line $1 is not readable as \"Key = value\" inside [Interface]/[Peer].",
    Regex("""^Baris "(.+)" ditolak demi keamanan \(perintah script/routing tidak boleh ditanam dari file\)\.$""") to
        "Line \"$1\" was rejected for safety " +
        "(script/routing commands must not be planted from a file).",
    Regex("""^Kunci "(.+)" muncul dua kali dalam satu bagian\.$""") to
        "Key \"$1\" appears twice in one section.",
    Regex("""^Kunci "(.+)" di \[(Interface|Peer)\] tidak dikenal/ditolak\.$""") to
        "Key \"$1\" in [$2] is unknown/rejected.",
    Regex("""^Config harus punya tepat satu bagian \[Interface\]\.$""") to
        "The config must have exactly one [Interface] section.",
    Regex("""^Config harus punya tepat satu bagian \[Peer\] \(profil satu lokasi\)\.$""") to
        "The config must have exactly one [Peer] section (one location per profile).",
    Regex("""^\[Interface\] tidak punya (PrivateKey|Address)\.$""") to
        "[Interface] has no $1.",
    Regex("""^\[Peer\] tidak punya (PublicKey|AllowedIPs)\.$""") to
        "[Peer] has no $1.",
    Regex("""^\[Peer\] tidak punya Endpoint \(alamat server VPN\)\.$""") to
        "[Peer] has no Endpoint (VPN server address).",
    Regex("""^Itu config OpenVPN \(\.ovpn\), bukan WireGuard\..*$""") to
        "That is an OpenVPN config (.ovpn), not WireGuard. Muse Deck only " +
        "supports WireGuard: generate/download a WireGuard .conf from your " +
        "provider (Surfshark: Manual setup > WireGuard > generate a key pair " +
        "first), then import that file.",
    Regex("""^PrivateKey masih placeholder, bukan kunci asli\..*$""") to
        "PrivateKey is a placeholder, not a real key. Generate a key pair in " +
        "your provider's WireGuard setup first (Surfshark: Manual setup > " +
        "WireGuard), then download and import the .conf again.",
    Regex("""^PrivateKey tidak valid \(harus base64 44 karakter, 32 byte\)\. Pastikan file \.conf utuh dari Config Generator\.$""") to
        "PrivateKey is invalid (must be 44-character base64, 32 bytes). " +
        "Make sure the .conf file from the Config Generator is complete.",
    Regex("""^(PublicKey|PresharedKey) tidak valid \(harus base64 44 karakter, 32 byte\)\.$""") to
        "$1 is invalid (must be 44-character base64, 32 bytes).",
    Regex("""^DNS "(.+)" tidak valid\.$""") to "DNS \"$1\" is invalid.",
    Regex("""^MTU harus angka 576–9000\.$""") to "MTU must be a number from 576 to 9000.",
    Regex("""^ListenPort harus angka 0–65535\.$""") to
        "ListenPort must be a number from 0 to 65535.",
    Regex("""^PersistentKeepalive harus angka 0–65535\.$""") to
        "PersistentKeepalive must be a number from 0 to 65535.",
    Regex("""^Endpoint IPv6 harus bentuk \[alamat\]:port\.$""") to
        "An IPv6 Endpoint must look like [address]:port.",
    Regex("""^Alamat IPv6 di Endpoint tidak valid\.$""") to
        "The IPv6 address in Endpoint is invalid.",
    Regex("""^Endpoint harus bentuk host:port \(contoh: (.+)\)\.$""") to
        "Endpoint must look like host:port (example: $1).",
    Regex("""^Host Endpoint "(.+)" tidak valid\.$""") to
        "Endpoint host \"$1\" is invalid.",
    Regex("""^Port Endpoint bukan angka\.$""") to "The Endpoint port is not a number.",
    Regex("""^Port Endpoint di luar 1–65535\.$""") to
        "The Endpoint port is outside 1-65535.",
    Regex("""^(.+) kosong\.$""") to "$1 is empty.",
    Regex("""^(.+) "(.+)" tidak punya /prefix \(contoh: 10\.0\.0\.2/32\)\.$""") to
        "$1 \"$2\" has no /prefix (example: 10.0.0.2/32).",
    Regex("""^(.+) "(.+)" prefix-nya bukan angka\.$""") to
        "$1 \"$2\" has a non-numeric prefix.",
    Regex("""^(.+) "(.+)" bukan alamat IP/CIDR yang valid\.$""") to
        "$1 \"$2\" is not a valid IP/CIDR address.",
    Regex("""^Domain cookie "(.+)" ditolak: hanya muse\.ai dan subdomainnya yang diterima\.$""") to
        "Cookie domain \"$1\" was rejected: only muse.ai and its subdomains are accepted.",
    Regex("""^Nama cookie tidak valid: "(.+)"\.$""") to
        "Invalid cookie name: \"$1\".",
    Regex("""^Nilai cookie "(.+)" tidak valid\.$""") to
        "Invalid value for cookie \"$1\".",
    Regex("""^Path cookie "(.+)" tidak valid\.$""") to
        "Invalid path for cookie \"$1\".",
    Regex("""^Teks cookie kosong\.$""") to "The cookie text is empty.",
    Regex("""^Teks cookie terlalu besar \(maks 64 KB\)\.$""") to
        "The cookie text is too large (max 64 KB).",
    Regex("""^Tidak ada cookie yang terbaca\.$""") to
        "No cookies could be read.",
    Regex("""^Terlalu banyak cookie \(maks (\d+)\)\.$""") to
        "Too many cookies (max $1).",
    Regex("""^JSON cookie tidak terbaca\.$""") to
        "The cookie JSON could not be read.",
    Regex("""^Entri cookie JSON ke-(\d+) rusak\.$""") to
        "Cookie JSON entry $1 is damaged.",
    Regex("""^SameSite cookie "(.+)" tidak valid\.$""") to
        "Invalid SameSite for cookie \"$1\".",
    Regex("""^Masa berlaku cookie "(.+)" tidak valid\.$""") to
        "Invalid expiry for cookie \"$1\".",
    Regex("""^Teks cookie terlalu besar\.$""") to
        "The cookie text is too large.",
    Regex("""^Gagal menyambung\.$""") to "Failed to connect.",
    Regex("""^format tidak dikenal$""") to "unknown format",
    Regex("""^alasan tidak dikenal$""") to "unknown reason"
)
