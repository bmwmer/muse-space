package com.musedeck.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.text.Editable
import android.text.TextWatcher
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Base64
import android.provider.Settings
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.JavascriptInterface
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.SectionIndexer
import android.widget.TextView
import android.widget.Toast
import androidx.core.net.toUri
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.ProfileStore
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Muse Deck Android: banyak akun Muse (WebView profil terisolasi) + VPN
 * WireGuard tanam satu klik, GLOBAL untuk seluruh aplikasi.
 *
 * Fail-closed: selama VPN menyambung/gagal, overlay menutup WebView,
 * shouldInterceptRequest menolak semua muatan, dan muse.ai tidak dimuat
 * sebelum IP terbukti berganti lewat tunnel.
 */
class MainActivity : AppCompatActivity(), SpacePageHost {

    private lateinit var store: Store
    private lateinit var tunnelManager: TunnelManager

    // Bahasa tampilan aplikasi (English/Bahasa Indonesia). Terpisah
    // dari bahasa halaman privacy isolation; mengganti ini tidak
    // mengubah yang dilihat website.
    private var uiLang: UiLanguage = UiLanguage.ENGLISH
    private var mainUiStarted = false

    /** Teks UI dalam bahasa terpilih: s(Bahasa Indonesia, English). */
    private fun s(id: String, en: String): String =
        if (uiLang == UiLanguage.INDONESIAN) id else en

    private fun mediaKindLabel(kind: MediaKind): String = when (kind) {
        MediaKind.AUDIO -> s("Mikrofon", "Microphone")
        MediaKind.VIDEO -> s("Kamera", "Camera")
    }
    // Download/file/update: serial supaya nama file unik tidak race.
    private val io = Executors.newSingleThreadExecutor()
    // Kontrol VPN (connect/stop/monitor/probe) di antrean sendiri:
    // download besar yang jalan ber menit-menit tidak boleh menahan
    // toggle VPN, dan probe monitor tidak menumpuk di belakangnya.
    private val vpnIo = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    private var accounts = mutableListOf<Account>()
    // Akun yang ditidurkan paksa karena WebView tidak mendukung
    // profil terpisah: nilai sleeping ASLI-nya disimpan di sini
    // supaya saveAccounts tidak menuliskannya permanen ke disk
    // (di HP lain yang mendukung, akun itu harus bangun lagi).
    private val forcedSleepingOriginal = mutableMapOf<String, Boolean>()

    /** Simpan akun tanpa membocorkan tidur-paksa ke penyimpanan. */
    private fun saveAccounts() {
        if (forcedSleepingOriginal.isEmpty()) {
            store.saveAccounts(accounts)
            return
        }
        val snapshot = accounts.map { account ->
            val original = forcedSleepingOriginal[account.id]
            if (original == null || original == account.sleeping) {
                account
            } else {
                account.copy(sleeping = original)
            }
        }
        store.saveAccounts(snapshot)
    }
    private var profiles = mutableListOf<VpnProfile>()
    private var activeAccountId: String? = null
    private val webViews = mutableMapOf<String, WebView>()
    private var multiProfileSupported = false

    @Volatile
    private var vpnState = VpnState()
    // Waktu stop tunnel yang disengaja (ganti profil/matikan).
    // Callback DOWN dari stop lama bisa tiba terlambat; yang tiba
    // dalam jendela singkat sesudah stop disengaja bukan kegagalan.
    // Drop sungguhan sesudah itu tetap tertangkap callback/monitor/
    // probe koneksi.
    @Volatile
    private var intentionalStopAtMs = 0L
    private var lastDirectIp: String? = null
    private var vpnWasFailed = false
    private var pendingConnectProfile: VpnProfile? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var fileChooserAccountId: String? = null
    private var fileChooserFromPopup = false
    private var popupDialog: AlertDialog? = null
    private var popupWebView: WebView? = null
    private var popupAccountId: String? = null
    private var popupLastHost: String? = null
    private val pendingBlobDownloads =
        java.util.concurrent.ConcurrentHashMap<String, PendingBlobDownload>()
    // Download-attribute filenames captured from page clicks: the
    // WebView download listener never sees the `download` name for
    // blob:/data: URLs, so without this every photo would get a
    // generic dated name instead of its real one.
    private val pendingDownloadNames =
        java.util.concurrent.ConcurrentHashMap<String, String>()
    // "Simpan & bagikan" (long-press) menempel pada download itu
    // sendiri (parameter share), bukan bendera global: download lain
    // yang selesai duluan tidak boleh ikut ter-share.
    @Volatile private var lastProgressNotifyMs = 0L
    private val downloadNameHandlers =
        mutableMapOf<WebView, ScriptHandler>()
    private var testNoHome = false
    // Hanya build debug (emulator CI): halaman uji getUserMedia lokal
    // dengan origin https://muse.ai, supaya dialog izin native bisa
    // dibuktikan tanpa login. Release tidak pernah membaca extra ini.
    private var testMediaKind: MediaKind? = null
    // Hanya build debug (emulator CI): halaman uji autofill email lokal
    // dengan origin https://muse.ai. Release tidak membaca extra ini.
    private var testAutofill = false
    // Hanya build debug (emulator CI): halaman artifact-like lokal
    // (HTML/JS/tombol/download/link/permission/storage per akun).
    private var testArtifact = false
    private val isolationHandlers = mutableMapOf<WebView, ScriptHandler>()
    private val appliedIsolationScript = mutableMapOf<WebView, String>()

    // Views + navigasi bawah 5 tab (Chat/Akun/File/Privasi/
    // Setelan). Tidak ada drawer lagi: tiap tab layar penuh,
    // chat tetap hidup di belakang tab lain.
    private enum class DeckTab { CHAT, ACCOUNTS, FILES, PRIVACY, SETTINGS }
    private var currentTab: DeckTab = DeckTab.CHAT
    private var chatPage: LinearLayout? = null
    private var accountsPage: LinearLayout? = null
    private var filesPage: ScrollView? = null
    private var privacyPage: ScrollView? = null
    private var settingsPage: ScrollView? = null
    private val navItems = mutableMapOf<DeckTab, FrameLayout>()
    private val navIcons = mutableMapOf<DeckTab, TextView>()
    private var navRail: LinearLayout? = null
    private var navHandle: TextView? = null
    private var navRailOpen = false
    private var navRailWidthPx = 0
    private val navRailHideRunnable = Runnable { setNavRailOpen(false) }
    private val navLabels = mutableMapOf<DeckTab, TextView>()
    private var accountsBadge: TextView? = null
    private var activeAvatar: TextView? = null
    private lateinit var activeAccountLabel: TextView
    private var routeChip: TextView? = null
    private var bellBadge: TextView? = null
    private lateinit var manageProfilesButton: Button
    private var addAccountBtn: Button? = null

    // ---- Layar Akun full-screen + radar + decision inbox ----
    // Daftar akun layar penuh sendiri: puluhan-ratusan akun
    // butuh list recycle + cari/filter + grup PIN/A-Z.
    private var hubAdapter: HubAdapter? = null
    private var hubListView: ListView? = null
    private var hubChipsRow: LinearLayout? = null
    private var hubTitleText: TextView? = null
    private var hubEmptyText: TextView? = null
    private var hubInboxNote: TextView? = null
    private var hubBulkSleepButton: Button? = null
    private var hubBulkWakeButton: Button? = null
    private var hubSortButton: Button? = null
    private var hubRefreshButton: TextView? = null
    private var hubPullStatus: TextView? = null
    private var hubRefreshRunning = false
    private var hubRefreshSeq = 0L
    private var hubActivityFooter: LinearLayout? = null
    private var hubQuery: String = ""
    private var hubFilter: HubFilter = HubFilter.ALL
    private var hubSort: HubSort = HubSort.NAME_ASC
    private val agentTracker = AgentTracker()
    private var activityLog: List<ActivityEntry> = emptyList()
    private var activityResumed: Boolean = false
    private var agentProbeCursor: Int = 0
    /**
     * Auto-approve (opt-in, bawaan mati): klik tombol setujui di halaman
     * akun yang bangun. Cursor round-robin supaya 50 akun tidak
     * ditembak JS serentak.
     */
    private var autoApproveEnabled: Boolean = false
    private var autoApproveCursor: Int = 0
    /** Jendela bergulir approval otomatis per akun (memori saja). */
    private val autoApproveWindows =
        mutableMapOf<String, AutoApprove.ApprovalWindow>()
    /** Waktu scan terakhir per akun (throttle akun non-prioritas). */
    private val lastAutoApproveScanMs = mutableMapOf<String, Long>()
    /** Id akun yang auto-approve-nya dimatikan khusus profil itu (Chat ⋮). */
    private val autoApproveOffAccounts = mutableSetOf<String>()
    /** Jumlah scan ulang otomatis sesudah kartu approval terlipat dibuka. */
    private val autoApproveOpenedRetries = mutableMapOf<String, Int>()
    private var tourMode: TourMode = TourMode.FIRST_RUN
    private var pendingWhatsNew: Boolean = false

    private enum class TourMode { FIRST_RUN, REPLAY, WHATS_NEW }
    private var rootFrame: FrameLayout? = null
    private var tourOverlay: FrameLayout? = null
    private var tourStepIndex = 0
    private var tourOnDone: (() -> Unit)? = null
    private var tourHighlighted: Pair<View, Drawable?>? = null
    private lateinit var statusText: TextView
    private lateinit var ipText: TextView
    private lateinit var vpnSwitch: SwitchCompat
    private lateinit var retryButton: Button
    private lateinit var webContainer: FrameLayout
    private lateinit var blockedOverlay: ScrollView
    private var sleepingPlaceholder: ScrollView? = null
    private lateinit var blockedTitle: TextView
    private lateinit var blockedMessage: TextView
    private lateinit var progressBar: ProgressBar
    private lateinit var multiProfileNote: TextView
    private var testResultText: TextView? = null
    // Layar File + Privasi: isi dinamis dibangun ulang saat
    // tab dibuka / keadaan berubah (tanpa membuang WebView).
    private var filesContent: LinearLayout? = null
    private var routeCard: LinearLayout? = null
    private var routeCardTitle: TextView? = null
    private var routeCardDetail: TextView? = null
    private var privacySummaryText: TextView? = null
    private var lastDownloadText: TextView? = null

    // Antrean request mic/kamera WebView yang sedang diputuskan.
    private class PendingMediaRequest(
        val request: PermissionRequest,
        val accountId: String,
        val host: String,
        val kinds: List<MediaKind>,
        val fromPopup: Boolean = false
    ) {
        var index = 0
        var cancelled = false
        val approved = mutableSetOf<MediaKind>()
    }

    private var pendingMedia: PendingMediaRequest? = null
    private val mediaQueue = ArrayDeque<PendingMediaRequest>()
    private var mediaDialog: AlertDialog? = null

    private val night: Boolean
        get() = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES

    // Token DESIGN.md (Apple-style): satu aksen, canvas tenang, tanpa slop.
    private val canvas get() = if (night) Color.parseColor("#000000") else Color.parseColor("#f5f5f7")
    private val card get() = if (night) Color.parseColor("#272729") else Color.WHITE
    private val ink get() = if (night) Color.parseColor("#f5f5f7") else Color.parseColor("#1d1d1f")
    private val inkSecondary
        get() = if (night) Color.argb(166, 245, 245, 247) else Color.argb(153, 0, 0, 0)
    private val accent get() = if (night) Color.parseColor("#2997ff") else Color.parseColor("#0071e3")
    private val hairline
        get() = if (night) Color.argb(36, 255, 255, 255) else Color.argb(20, 0, 0, 0)
    private val fillControl get() = Color.argb(31, 120, 120, 128)
    private val success get() = Color.parseColor("#34c759")
    private val danger get() = Color.parseColor("#ff3b30")
    private val warning get() = Color.parseColor("#ff9500")

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun roundedBg(color: Int, radiusDp: Int, strokeColor: Int? = null): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(color)
            if (strokeColor != null) setStroke(dp(1), strokeColor)
        }

    // ---------------- Activity result launchers ----------------

    private val vpnConsentLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val profile = pendingConnectProfile
            pendingConnectProfile = null
            if (result.resultCode == RESULT_OK && profile != null) {
                connectVpn(profile)
            } else if (result.resultCode == RESULT_OK &&
                store.vpnDesiredOn
            ) {
                // Proses mati selagi dialog izin tampil: profil yang
                // menunggu hilang dari memori, tapi izin DIBERIKAN dan
                // keinginan VPN tercatat. Jangan jatuh ke direct
                // (fail-open) — sambungkan profil terpilih lagi.
                val selected = profiles.firstOrNull {
                    it.id == store.selectedProfileId
                } ?: profiles.firstOrNull()
                if (selected != null) {
                    store.selectedProfileId = selected.id
                    connectVpn(selected)
                } else {
                    dispatch(VpnEvent.ConnectStart("", "", lastDirectIp))
                    dispatch(
                        VpnEvent.ConnectFail(
                            s(
                                "Profil VPN terpilih tidak ditemukan. " +
                                    "Trafik diblokir supaya IP asli " +
                                    "tidak bocor. Impor profil .conf, " +
                                    "atau matikan VPN.",
                                "The selected VPN profile was not " +
                                    "found. Traffic is blocked so your " +
                                    "real IP does not leak. Import a " +
                                    ".conf profile, or turn the VPN off."
                            )
                        )
                    )
                    renderState()
                }
            } else {
                store.vpnDesiredOn = false
                dispatch(VpnEvent.GoDirect(lastDirectIp))
                vpnIo.execute {
                    intentionalStopAtMs = System.currentTimeMillis()
                    tunnelManager.stop()
                }
                toast(s("Izin VPN tidak diberikan. VPN tetap mati.",
                    "VPN permission was not granted. The VPN stays off."))
                renderState()
            }
        }

    private val importLauncher =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri != null) importConf(uri)
        }

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val callback = filePathCallback
            filePathCallback = null
            fileChooserAccountId = null
            fileChooserFromPopup = false
            val uris = if (result.resultCode == RESULT_OK) {
                WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            } else {
                null
            }
            callback?.onReceiveValue(uris)
        }

    // Izin notifikasi pembaruan: diminta HANYA saat pengguna
    // menyalakan notifikasi berkala di Pengaturan, lalu Pembaruan.
    private val notificationPermissionLauncher =
        registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            if (granted) {
                store.updateNotifyEnabled = true
                UpdateWorker.schedule(this)
                toast(
                    s(
                        "Notifikasi pembaruan berkala nyala.",
                        "Periodic update notifications are on."
                    )
                )
            } else {
                store.updateNotifyEnabled = false
                toast(
                    s(
                        "Izin notifikasi tidak diberikan. Notifikasi " +
                            "berkala tetap mati; cek manual tetap bisa.",
                        "Notification permission was not granted. " +
                            "Periodic notifications stay off; manual " +
                            "checks still work."
                    )
                )
            }
            updatesDialog()
        }

    // Simpan laporan diagnostik ke file pilihan pengguna (SAF).
    private val saveDiagnosticsLauncher =
        registerForActivityResult(
            ActivityResultContracts.CreateDocument("text/plain")
        ) { uri ->
            if (uri == null) return@registerForActivityResult
            io.execute {
                try {
                    contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(diagnosticsReport().toByteArray(Charsets.UTF_8))
                    } ?: throw IllegalStateException("openOutputStream null")
                    runOnUiThread {
                        toast(
                            s(
                                "Laporan diagnostik tersimpan.",
                                "Diagnostics report saved."
                            )
                        )
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        toast(
                            s(
                                "Gagal menyimpan laporan diagnostik.",
                                "Could not save the diagnostics report."
                            )
                        )
                    }
                }
            }
        }

    // Folder download custom via SAF (Storage Access Framework).
    private val downloadTreeLauncher =
        registerForActivityResult(
            ActivityResultContracts.OpenDocumentTree()
        ) { uri ->
            if (uri == null) return@registerForActivityResult
            try {
                contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
                store.downloadTreeUri = uri.toString()
                toast(
                    s(
                        "Folder download custom tersimpan.",
                        "Custom download folder saved."
                    )
                )
            } catch (e: Exception) {
                toast(
                    s(
                        "Folder itu tidak bisa dipakai untuk download.",
                        "That folder cannot be used for downloads."
                    )
                )
            }
            refreshFiles()
        }

    // Izin notifikasi peristiwa (VPN/download/suara).
    private val eventNotificationPermissionLauncher =
        registerForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { granted ->
            toast(
                when {
                    granted -> s(
                        "Izin notifikasi diberikan.",
                        "Notification permission granted."
                    )
                    // Ditolak permanen ("jangan tanya lagi"):
                    // launcher tidak akan menampilkan dialog lagi,
                    // jadi beri jalan keluar lewat Settings HP.
                    !shouldShowRequestPermissionRationale(
                        Manifest.permission.POST_NOTIFICATIONS
                    ) -> s(
                        "Izin notifikasi ditolak permanen di Android. " +
                            "Izinkan di Settings HP → Aplikasi → " +
                            "Muse Deck → Notifikasi.",
                        "Notification permission is permanently " +
                            "denied in Android. Allow it in phone " +
                            "Settings → Apps → Muse Deck → " +
                            "Notifications."
                    )
                    else -> s(
                        "Izin notifikasi tidak diberikan; notifikasi " +
                            "peristiwa tidak akan tampil.",
                        "Notification permission was not granted; " +
                            "event notifications will not appear."
                    )
                }
            )
            notificationsDialog()
        }

    // Runtime permission Android (RECORD_AUDIO/CAMERA), diminta HANYA
    // setelah pengguna menyetujui dialog izin di dalam aplikasi.
    private val mediaRuntimeLauncher =
        registerForActivityResult(
            ActivityResultContracts.RequestMultiplePermissions()
        ) { grants ->
            val pending = pendingMedia ?: return@registerForActivityResult
            finishMediaRequest(pending, grants)
        }

    // ---------------- Lifecycle ----------------

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Hanya build debug (emulator CI): jangan muat muse.ai yang berat
        // supaya SystemUI emulator tidak ANR; alur native tetap diuji penuh.
        testNoHome = BuildConfig.DEBUG &&
            intent?.getBooleanExtra("musedeck_test_no_home", false) == true
        testAutofill = BuildConfig.DEBUG &&
            intent?.getBooleanExtra("musedeck_test_autofill", false) == true
        testArtifact = BuildConfig.DEBUG &&
            intent?.getBooleanExtra("musedeck_test_artifact", false) == true
        AppLog.init(this)
        AppLog.log("app_start version=${BuildConfig.VERSION_NAME}")
        testMediaKind = if (BuildConfig.DEBUG) {
            when (intent?.getStringExtra("musedeck_test_media")) {
                "audio" -> MediaKind.AUDIO
                "video" -> MediaKind.VIDEO
                else -> null
            }
        } else {
            null
        }
        store = Store(this)
        tunnelManager = TunnelManager(this)
        hubSort = parseHubSort(store.hubSortRaw)
        hubFilter = parseHubFilter(store.hubFilterRaw)
        activityLog = store.activityLog()
        autoApproveEnabled = store.autoApprove
        // Kuota batas per jam bertahan setelah restart.
        autoApproveWindows.putAll(
            AutoApprove.decodeWindows(
                store.autoApproveEventsRaw, System.currentTimeMillis()
            )
        )
        autoApproveOffAccounts.addAll(parseAutoApproveOff(store.autoApproveOffRaw))
        // Cek data lama SEBELUM akun bawaan dibuat: pengguna baru harus
        // ketemu layar pilih bahasa + tour, pengguna lama hasil update
        // tidak boleh dipaksa onboarding.
        lastNightMode = night
        lastFontScale = resources.configuration.fontScale
        lastDensityDpi = resources.configuration.densityDpi
        val hasExistingData = store.hasExistingData()
        uiLang = resolveUiLanguage(store.uiLanguageRaw, systemLanguage())
        multiProfileSupported =
            WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

        accounts = store.loadAccounts()
        // Akun bawaan pertama dibuat di startMainUi(), sesudah bahasa
        // dipilih: namanya mengikuti bahasa pilihan, dan kalau aplikasi
        // ditutup di layar pilih bahasa/tour, launch berikutnya tetap
        // dianggap pengguna baru (belum ada data tersimpan).
        if (!multiProfileSupported && accounts.size > 1) {
            // WebView HP ini tidak bisa mengisolasi profil: hanya akun
            // pertama yang boleh bangun di sini. Akun lain TIDAK
            // dihapus dari penyimpanan (HP/WebView lain bisa saja
            // mendukungnya lagi); mereka ditidurkan di memori saja
            // dan switchAccount/wakeAccount menolak membangunkannya.
            accounts.drop(1).forEach {
                forcedSleepingOriginal[it.id] = it.sleeping
                it.sleeping = true
            }
        }
        activeAccountId = if (multiProfileSupported) {
            store.activeAccountId?.takeIf { id ->
                accounts.any { it.id == id }
            } ?: accounts.firstOrNull()?.id
        } else {
            accounts.firstOrNull()?.id
        }
        profiles = store.loadProfiles()

        when (
            onboardingStage(
                hasExistingData = hasExistingData,
                languageChosen = store.uiLanguageRaw != null,
                tourDone = store.onboardingTourDone
            )
        ) {
            OnboardingStage.LANGUAGE_PICKER -> showLanguagePickerFirstRun()
            OnboardingStage.TOUR -> showTourFirstRun()
            OnboardingStage.NONE -> {
                // Pengguna lama: tandai selesai supaya memilih bahasa
                // nanti di menu tidak memicu tour paksa.
                if (!store.onboardingTourDone) store.onboardingTourDone = true
                // "Yang baru" sekali untuk pengguna lama hasil
                // update; pengguna baru tidak pernah melihatnya
                // (tour pertama sudah memuat fitur yang sama).
                pendingWhatsNew = shouldShowWhatsNew(
                    hasExistingData = hasExistingData,
                    onboardingPending = false,
                    seenVersion = store.whatsNewSeenVersion
                )
                if (!hasExistingData) {
                    store.whatsNewSeenVersion = WHATS_NEW_VERSION
                }
                startMainUi()
            }
        }
    }

    private fun systemLanguage(): String? =
        resources.configuration.locales.get(0)?.language

    /** UI utama + startup VPN fail-closed. Sekali saja per proses. */
    private fun startMainUi() {
        if (mainUiStarted) return
        mainUiStarted = true
        lastNightMode = night
        lastFontScale = resources.configuration.fontScale
        lastDensityDpi = resources.configuration.densityDpi
        if (accounts.isEmpty()) {
            accounts.add(
                Account(UUID.randomUUID().toString(), s("Akun 1", "Account 1"))
            )
            activeAccountId = accounts.first().id
        }
        saveAccounts()
        buildUi()
        renderAccounts()

        tunnelManager.onTunnelStateChanged = { state ->
            if (state == com.wireguard.android.backend.Tunnel.State.DOWN &&
                System.currentTimeMillis() - intentionalStopAtMs > 3_000L &&
                (vpnState.status == VpnStatus.CONNECTED ||
                    vpnState.status == VpnStatus.CONNECTING)
            ) {
                runOnUiThread {
                    vpnWasFailed = true
                    EventNotifications.notifyVpnDropped(this, store)
                    dispatch(
                        VpnEvent.ConnectFail(
                            s(
                                "Tunnel VPN putus. Trafik diblokir supaya IP asli tidak bocor. " +
                                    "Klik Coba lagi, atau matikan VPN.",
                                "The VPN tunnel dropped. Traffic is blocked so your real IP " +
                                    "does not leak. Tap Try again, or turn the VPN off."
                            )
                        )
                    )
                    stopAllLoading()
                    renderState()
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (tourOverlay != null) {
                    if (tourStepIndex > 0) showTourStep(tourStepIndex - 1)
                    else finishTour()
                    return
                }
                if (currentTab != DeckTab.CHAT) {
                    showTab(DeckTab.CHAT)
                    return
                }
                val popup = popupWebView
                if (popup != null) {
                    if (popup.canGoBack()) popup.goBack() else closePopup()
                    return
                }
                val web = activeWebView()
                if (web != null && web.canGoBack() && !vpnState.blocked) {
                    web.goBack()
                } else {
                    // Jangan bunuh proses: tunnel + sesi akun tetap hidup.
                    moveTaskToBack(true)
                }
            }
        })

        // Startup menghormati keadaan terakhir (fail-closed).
        val selected = profiles.firstOrNull { it.id == store.selectedProfileId }
        val activeSleeping =
            accounts.firstOrNull { it.id == activeAccountId }?.sleeping == true
        when {
            store.vpnDesiredOn && selected != null -> {
                showAccount(activeAccountId!!, loadHome = false)
                requestConnect(selected)
            }
            store.vpnDesiredOn -> {
                // VPN diinginkan tapi profil terpilih hilang/terhapus:
                // tetap fail-closed, jangan diam-diam direct.
                showAccount(activeAccountId!!, loadHome = false)
                dispatch(VpnEvent.ConnectStart("", "", lastDirectIp))
                dispatch(
                    VpnEvent.ConnectFail(
                        s(
                            "Profil VPN terpilih tidak ditemukan. Trafik " +
                                "diblokir supaya IP asli tidak bocor. Impor " +
                                "profil .conf, atau matikan VPN.",
                            "The selected VPN profile was not found. " +
                                "Traffic is blocked so your real IP does " +
                                "not leak. Import a .conf profile, or " +
                                "turn the VPN off."
                        )
                    )
                )
            }
            activeSleeping -> {
                showAccount(activeAccountId!!, loadHome = false)
                refreshDirectIp()
            }
            else -> {
                showAccount(activeAccountId!!, loadHome = true)
                refreshDirectIp()
            }
        }
        renderState()
        // Halaman uji emulator (debug saja): origin muse.ai supaya
        // getUserMedia memicu dialog izin native yang sama seperti
        // voice input asli. Fail-closed tetap berlaku: saat VPN
        // memblokir, halaman uji tidak dimuat.
        val testKind = testMediaKind
        if (testKind != null && !vpnState.blocked) {
            activeWebView()?.loadDataWithBaseURL(
                HOME_URL, debugMediaTestPage(testKind), "text/html", "utf-8",
                HOME_URL
            )
        }
        if (testAutofill && !vpnState.blocked) {
            activeWebView()?.loadDataWithBaseURL(
                HOME_URL, debugAutofillTestPage(), "text/html", "utf-8",
                HOME_URL
            )
        }
        if (testArtifact && !vpnState.blocked) {
            activeWebView()?.loadDataWithBaseURL(
                HOME_URL, debugArtifactTestPage(), "text/html", "utf-8",
                HOME_URL
            )
        }
        // Startup: laporkan crash sebelumnya (sekali), jadwalkan ulang
        // notifikasi berkala bila opt-in, cek pembaruan otomatis
        // terbatas 24 jam. Semua tidak menghalangi pemakaian.
        if (AppLog.hasUnseenCrash() && tourOnDone == null) {
            mainHandler.postDelayed({ previousCrashDialog() }, 800)
        }
        if (store.updateNotifyEnabled) UpdateWorker.schedule(this)
        if (tourOnDone == null) maybeAutoUpdateCheck()
        // Radar status agent: probe berkala halaman akun bangun.
        mainHandler.postDelayed(agentProbeRunnable, AGENT_PROBE_MS)
        // Auto-approve (bila dinyalakan): scan berkala tombol persetujuan.
        mainHandler.postDelayed(autoApproveRunnable, AUTO_APPROVE_MS)
        // Ketuk notifikasi radar: lompat ke akun itu (keputusan
        // tetap diklik di halamannya sendiri, bukan dari sini).
        intent?.getStringExtra(
            EventNotifications.EXTRA_OPEN_ACCOUNT_ID
        )?.let { accountId ->
            if (accounts.any { it.id == accountId }) {
                switchAccount(accountId)
            }
        }
        if (pendingWhatsNew && tourOnDone == null) {
            pendingWhatsNew = false
            mainHandler.postDelayed({ showWhatsNew() }, 1_200)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (!mainUiStarted) return
        intent.getStringExtra(
            EventNotifications.EXTRA_OPEN_ACCOUNT_ID
        )?.let { accountId ->
            if (accounts.any { it.id == accountId }) {
                switchAccount(accountId)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        activityResumed = true
    }

    override fun onPause() {
        activityResumed = false
        super.onPause()
    }

    /**
     * Shortcut keyboard fisik: Ctrl+1..9 pindah akun, Ctrl+Tab /
     * Ctrl+Shift+Tab akun berikut/sebelum, Ctrl+T tambah akun.
     * Tanpa keyboard fisik tidak berpengaruh apa-apa.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN && mainUiStarted) {
            val action = shortcutAction(
                event.keyCode, event.isCtrlPressed, event.isShiftPressed
            )
            if (action != null) {
                when (action) {
                    is ShortcutAction.SwitchTo ->
                        accounts.getOrNull(action.index)?.let {
                            switchAccount(it.id)
                        }
                    ShortcutAction.NextAccount -> cycleAccount(+1)
                    ShortcutAction.PreviousAccount -> cycleAccount(-1)
                    ShortcutAction.AddAccount -> addAccountDialog()
                }
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun cycleAccount(delta: Int) {
        if (accounts.size < 2) return
        val current = accounts.indexOfFirst { it.id == activeAccountId }
        val next = ((current + delta) % accounts.size + accounts.size) %
            accounts.size
        switchAccount(accounts[next].id)
    }

    override fun onDestroy() {
        mediaDialog?.dismiss()
        mediaDialog = null
        pendingMedia?.request?.deny()
        pendingMedia = null
        for (queued in mediaQueue) queued.request.deny()
        mediaQueue.clear()
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        closePopup()
        for (pending in pendingBlobDownloads.values) {
            try {
                synchronized(pending) { pending.out.close() }
            } catch (e: Exception) {
                // Sudah tertutup; file temp dibuang di bawah.
            }
            pending.tempFile.delete()
        }
        pendingBlobDownloads.clear()
        for (web in webViews.values) {
            (web.parent as? ViewGroup)?.removeView(web)
            web.destroy()
        }
        webViews.clear()
        mainHandler.removeCallbacksAndMessages(null)
        io.shutdownNow()
        vpnIo.shutdownNow()
        super.onDestroy()
    }

    // ---------------- UI ----------------

    private fun label(text: String, sizeSp: Float, bold: Boolean = false, color: Int = ink): TextView =
        TextView(this).apply {
            this.text = text
            textSize = sizeSp
            setTextColor(color)
            if (bold) setTypeface(typeface, Typeface.BOLD)
        }

    /**
     * Tombol standar: teks SELALU utuh (boleh wrap 2-3 baris, tidak
     * pernah dipotong "..."), target sentuh minimal 48dp. Ini akar
     * perbaikan keluhan tombol kepotong di HP fisik: deretan tombol
     * horizontal lama melebihi lebar layar sehingga teks ter-ellipsize
     * dan sebagian tombol keluar layar / tidak bisa diketuk.
     */
    private fun smallButton(text: String, onClick: () -> Unit = {}): Button =
        Button(this).apply {
            this.text = text
            isAllCaps = false
            textSize = 15f
            setTextColor(accent)
            background = roundedBg(fillControl, 12)
            setPadding(dp(14), dp(8), dp(14), dp(8))
            minHeight = dp(48)
            minWidth = 0
            minimumWidth = 0
            isSingleLine = false
            maxLines = 3
            ellipsize = null
            setOnClickListener { onClick() }
        }

    /**
     * Navigasi bawah 5 tab: Chat / Akun / File / Privasi /
     * Setelan (ikon+label, badge jumlah akun di Akun). Chat
     * layar penuh: header akun aktif + chip rute yang SELALU
     * kelihatan di atas halaman, WebView memenuhi sisa layar.
     * Tab lain layar penuh sendiri; WebView/sesi/VPN tidak
     * pernah dibangun ulang hanya karena pindah tab.
     */
    private fun buildUi() {
        navItems.clear()
        navIcons.clear()
        navLabels.clear()
        val shell = FrameLayout(this).apply {
            setBackgroundColor(canvas)
        }
        val pages = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        chatPage = buildChatPage()
        accountsPage = buildHubSheet()
        filesPage = buildFilesPage()
        privacyPage = buildPrivacyPage()
        settingsPage = buildSettingsPage()
        for (page in listOf(
            chatPage, accountsPage, filesPage, privacyPage,
            settingsPage
        )) {
            pages.addView(
                page,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
        }
        shell.addView(pages)
        shell.addView(buildNavRail())
        val frame = FrameLayout(this).apply {
            setBackgroundColor(canvas)
            addView(
                shell,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
        }
        rootFrame = frame
        ViewCompat.setOnApplyWindowInsetsListener(frame) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(frame)
        updateActiveAccountLabel()
        showTab(currentTab)
    }

    /**
     * Rail menu kanan: overlay 56dp di tepi kanan + handle kecil.
     * Tertutup default (translationX = lebar rail), auto-close 3 dtk
     * sesudah dibuka, jadi halaman Muse tetap memakai seluruh layar.
     */
    private fun buildNavRail(): FrameLayout {
        val overlay = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            clipChildren = false
        }
        val railWidth = dp(56)
        navRailWidthPx = railWidth
        val rail = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(card)
            elevation = dp(8).toFloat()
            setPadding(dp(3), dp(8), dp(3), dp(8))
            layoutParams = FrameLayout.LayoutParams(
                railWidth,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.END or Gravity.BOTTOM
            ).apply { bottomMargin = dp(96) }
            translationX = railWidth.toFloat()
        }
        val items = listOf(
            Triple(DeckTab.CHAT, "💬", s("Chat", "Chat")),
            Triple(DeckTab.ACCOUNTS, "👥", s("Akun", "Accounts")),
            Triple(DeckTab.FILES, "📁", s("File", "Files")),
            Triple(DeckTab.PRIVACY, "🛡", s("Privasi", "Privacy")),
            Triple(DeckTab.SETTINGS, "⚙", s("Setelan", "Settings"))
        )
        for ((tab, icon, text) in items) {
            val iconView = label(icon, 20f).apply { gravity = Gravity.CENTER }
            val labelView = label(text, 9f, bold = true).apply {
                gravity = Gravity.CENTER
                isSingleLine = true
                ellipsize = null
            }
            val inner = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                setPadding(dp(2), dp(2), dp(2), dp(2))
                addView(iconView)
                addView(labelView)
            }
            val item = FrameLayout(this).apply {
                isClickable = true
                isFocusable = true
                contentDescription = text
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, dp(52)
                )
                addView(
                    inner,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
                setOnClickListener {
                    setNavRailOpen(false)
                    showTab(tab)
                }
            }
            if (tab == DeckTab.ACCOUNTS) {
                // Badge jumlah akun di tab Akun.
                accountsBadge = label(
                    "", 10f, bold = true, color = Color.WHITE
                ).apply {
                    gravity = Gravity.CENTER
                    background = roundedBg(accent, 10)
                    setPadding(dp(4), dp(0), dp(4), dp(0))
                    minWidth = dp(18)
                    layoutParams = FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        Gravity.TOP or Gravity.END
                    )
                }
                item.addView(accountsBadge)
            }
            navItems[tab] = item
            navIcons[tab] = iconView
            navLabels[tab] = labelView
            rail.addView(item)
        }
        // Pintasan Grup (central chat) di rail, bukan di dalam Setelan.
        rail.addView(navShortcut("🗣", s("Grup", "Group")) {
            setNavRailOpen(false)
            spaceDialog()
        })
        val handle = label("‹", 18f, bold = true, color = inkSecondary).apply {
            gravity = Gravity.CENTER
            background = roundedBg(fillControl, 24)
            contentDescription = s("Buka menu", "Open menu")
            isClickable = true
            isFocusable = true
            layoutParams = FrameLayout.LayoutParams(
                dp(22), dp(64), Gravity.END or Gravity.BOTTOM
            ).apply { bottomMargin = dp(96) }
            setOnClickListener { setNavRailOpen(!navRailOpen) }
        }
        navRail = rail
        navHandle = handle
        overlay.addView(rail)
        overlay.addView(handle)
        return overlay
    }

    /** Item rail yang membuka pintasan (bukan tab baru). */
    private fun navShortcut(
        icon: String,
        text: String,
        action: () -> Unit
    ): FrameLayout {
        val inner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(2), dp(2), dp(2), dp(2))
            addView(label(icon, 20f).apply { gravity = Gravity.CENTER })
            addView(
                label(text, 9f, bold = true).apply {
                    gravity = Gravity.CENTER
                    isSingleLine = true
                    ellipsize = null
                }
            )
        }
        return FrameLayout(this).apply {
            isClickable = true
            isFocusable = true
            contentDescription = text
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(52)
            )
            addView(
                inner,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
            setOnClickListener { action() }
        }
    }

    /** Dropdown ganti akun dari header Chat (titik `▾`). */
    private fun accountSwitchDialog() {
        val list = accounts.toList()
        if (list.isEmpty()) {
            addAccountDialog()
            return
        }
        val labels = list.map { a ->
            val active = a.id == activeAccountId
            val status = if (a.sleeping) {
                s("tidur", "sleeping")
            } else {
                agentStatusLabel(agentTracker.statusFor(a.id, false))
                    ?: s("siap", "ready")
            }
            (if (active) "✓ " else "   ") + a.name + " · $status"
        }.toMutableList()
        labels.add(s("Kelola akun…", "Manage accounts…"))
        AlertDialog.Builder(this)
            .setTitle(s("Ganti akun", "Switch account"))
            .setItems(labels.toTypedArray()) { _, which ->
                if (which < list.size) {
                    val target = list[which]
                    if (target.id != activeAccountId) {
                        switchAccount(target.id)
                        renderAccounts()
                    }
                    if (currentTab != DeckTab.CHAT) showTab(DeckTab.CHAT)
                } else {
                    showTab(DeckTab.ACCOUNTS)
                }
            }
            .show()
    }

    /** Menu halaman Muse (⋮): beranda, kotak keputusan, muat ulang. */
    private fun chatMenuDialog() {
        val account = accounts.firstOrNull { it.id == activeAccountId }
        val profileOn = account != null && account.id !in autoApproveOffAccounts
        val aaState = when {
            !autoApproveEnabled -> s("master MATI", "master OFF")
            profileOn -> s("NYALA", "ON")
            else -> s("MATI", "OFF")
        }
        val items = arrayOf(
            s("Auto-approve akun ini: $aaState", "Auto-approve this account: $aaState"),
            s("⌂  Ke beranda Muse", "⌂  Muse home"),
            s("🔔  Kotak keputusan", "🔔  Decision inbox"),
            s("⟳  Muat ulang halaman", "⟳  Reload page")
        )
        AlertDialog.Builder(this)
            .setTitle(s("Menu halaman", "Page menu"))
            .setItems(items) { _, which ->
                when (which) {
                    0 -> toggleAutoApproveForActiveAccount()
                    1 -> if (!vpnState.blocked) {
                        activeWebView()?.loadUrl(HOME_URL)
                    }
                    2 -> openHub(HubFilter.NEEDS_DECISION)
                    else -> if (!vpnState.blocked) {
                        activeWebView()?.reload()
                    }
                }
            }
            .show()
    }

    /** Buka/tutup rail; saat terbuka otomatis menutup lagi sesudah 3 dtk. */
    private fun setNavRailOpen(open: Boolean) {
        val rail = navRail ?: return
        if (navRailOpen == open) return
        navRailOpen = open
        val w = navRailWidthPx.toFloat()
        rail.animate()
            .translationX(if (open) 0f else w)
            .setDuration(180)
            .start()
        navHandle?.let { h ->
            // Saat terbuka handle bergeser ke kiri rail (bukan menutupi
            // item) supaya bisa dipakai menutup lagi.
            h.animate()
                .translationX(if (open) -(w + dp(6)) else 0f)
                .setDuration(180)
                .start()
            h.text = if (open) "›" else "‹"
            h.contentDescription =
                if (open) s("Tutup menu", "Close menu")
                else s("Buka menu", "Open menu")
        }
        mainHandler.removeCallbacks(navRailHideRunnable)
        if (open) mainHandler.postDelayed(navRailHideRunnable, 3000)
    }

    /** Pindah tab: hanya visibilitas + segarkan isi tab tujuan. */
    private fun showTab(tab: DeckTab) {
        currentTab = tab
        chatPage?.visibility =
            if (tab == DeckTab.CHAT) View.VISIBLE else View.GONE
        accountsPage?.visibility =
            if (tab == DeckTab.ACCOUNTS) View.VISIBLE else View.GONE
        filesPage?.visibility =
            if (tab == DeckTab.FILES) View.VISIBLE else View.GONE
        privacyPage?.visibility =
            if (tab == DeckTab.PRIVACY) View.VISIBLE else View.GONE
        settingsPage?.visibility =
            if (tab == DeckTab.SETTINGS) View.VISIBLE else View.GONE
        for ((itemTab, item) in navItems) {
            val selected = itemTab == tab
            item.isSelected = selected
            item.background = roundedBg(
                if (selected) {
                    Color.argb(31, 0, 113, 227)
                } else {
                    Color.TRANSPARENT
                },
                14
            )
            navLabels[itemTab]?.setTextColor(
                if (selected) accent else inkSecondary
            )
            navIcons[itemTab]?.alpha = if (selected) 1f else 0.65f
        }
        when (tab) {
            DeckTab.CHAT -> updateRouteChip()
            DeckTab.ACCOUNTS -> refreshHub()
            DeckTab.FILES -> refreshFiles()
            DeckTab.PRIVACY -> refreshPrivacy()
            DeckTab.SETTINGS -> Unit
        }
        tourOverlay?.bringToFront()
    }

    /** Warna avatar akun: palet tetap, dipilih dari id akun. */
    private fun avatarColor(accountId: String): Int {
        // Cukup gelap untuk inisial putih di atasnya.
        val palette = listOf(
            "#0071e3", "#248a3d", "#c93400", "#8944ab",
            "#d70015", "#0277bd", "#b25000", "#00838f",
            "#7d2ae8", "#1d7a4f", "#a85b00", "#0a64d8"
        )
        return Color.parseColor(
            palette[avatarColorIndex(accountId, palette.size)]
        )
    }

    /**
     * Chip rute di atas chat, selalu kelihatan: timezone +
     * bahasa halaman + bukti IP. Hijau HANYA bila IP terbukti
     * berganti lewat tunnel; keadaan lain jujur apa adanya.
     */
    private fun updateRouteChip() {
        val chip = routeChip ?: return
        val eff = currentEffectiveIsolation()
        val zone = eff.timeZone ?: s("zona sistem", "system zone")
        val lang = eff.language ?: s("bahasa sistem", "system language")
        val state = vpnState
        val (text, bg, fg) = when {
            ipVerifiedOk(state, lastDirectIp) -> Triple(
                s(
                    "● $zone · $lang · IP terverifikasi OK",
                    "● $zone · $lang · IP verified OK"
                ),
                Color.argb(38, 52, 199, 89),
                if (night) Color.parseColor("#30d158")
                else Color.parseColor("#1a7f37")
            )
            state.status == VpnStatus.CONNECTED -> Triple(
                s(
                    "● $zone · $lang · VPN terhubung, IP belum " +
                        "terbukti berganti",
                    "● $zone · $lang · VPN connected, IP change " +
                        "not proven yet"
                ),
                Color.argb(38, 255, 149, 0),
                if (night) Color.parseColor("#ff9f0a")
                else Color.parseColor("#9a6200")
            )
            state.status == VpnStatus.CONNECTING -> Triple(
                s(
                    "● $zone · $lang · VPN menyambung… diblokir " +
                        "(fail-closed)",
                    "● $zone · $lang · VPN connecting… blocked " +
                        "(fail-closed)"
                ),
                Color.argb(38, 255, 149, 0),
                if (night) Color.parseColor("#ff9f0a")
                else Color.parseColor("#9a6200")
            )
            state.status == VpnStatus.FAILED -> Triple(
                s(
                    "● $zone · $lang · VPN gagal — trafik diblokir",
                    "● $zone · $lang · VPN failed — traffic blocked"
                ),
                Color.argb(38, 255, 59, 48),
                danger
            )
            else -> Triple(
                s(
                    "● $zone · $lang · VPN mati — IP asli",
                    "● $zone · $lang · VPN off — real IP"
                ),
                fillControl,
                inkSecondary
            )
        }
        chip.text = text
        chip.background = roundedBg(bg, 980)
        chip.setTextColor(fg)
        chip.contentDescription = s(
            "Rute internet: $text. Ketuk untuk membuka Privasi.",
            "Internet route: $text. Tap to open Privacy."
        )
    }

    /** Layar Chat: header akun + chip rute + halaman Muse. */
    private fun buildChatPage(): LinearLayout {
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(canvas)
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(2), dp(6), dp(2))
        }
        activeAvatar = label("", 14f, bold = true, color = Color.WHITE)
            .apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(dp(32), dp(32))
            }
        header.addView(activeAvatar)
        // Kolom nama + status rute satu baris ganda (tanpa baris chip
        // terpisah): hemat ~48dp tinggi, nama dapat +96dp lebar.
        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
            ).apply {
                marginStart = dp(8)
                marginEnd = dp(4)
            }
        }
        activeAccountLabel = label("", 15f, bold = true).apply {
            isSingleLine = true
            ellipsize = android.text.TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        titleCol.addView(activeAccountLabel)
        // Status rute: satu baris kecil di dalam header, tetap bisa diketuk
        // menuju tab Privasi.
        routeChip = label("", 11f, bold = true).apply {
            isSingleLine = true
            ellipsize = android.text.TextUtils.TruncateAt.END
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            minHeight = dp(18)
            setPadding(dp(6), dp(1), dp(6), dp(1))
            isClickable = true
            isFocusable = true
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            setOnClickListener { showTab(DeckTab.PRIVACY) }
        }
        titleCol.addView(routeChip)
        titleCol.contentDescription = s(
            "Akun aktif. Ketuk untuk ganti akun.",
            "Active account. Tap to switch account."
        )
        titleCol.isClickable = true
        titleCol.isFocusable = true
        titleCol.setOnClickListener { accountSwitchDialog() }
        header.addView(titleCol)
        fun navButton(
            text: String, desc: String, action: () -> Unit
        ): Button = smallButton(text, action).apply {
            textSize = 17f
            setTextColor(ink)
            background = roundedBg(Color.TRANSPARENT, 12)
            minWidth = dp(48)
            minimumWidth = dp(48)
            minHeight = dp(48)
            setPadding(dp(2), dp(2), dp(2), dp(2))
            contentDescription = desc
        }
        // Header ringkas: hanya ⟳ (reload halaman) dan ⋮ (menu halaman:
        // beranda, kotak keputusan, reload). Kembali/maju lewat gesture
        // sistem; lonceng pindah ke ⋮ + badge angka.
        header.addView(navButton(
            "⟳", s("Muat ulang halaman", "Reload the page")
        ) {
            if (!vpnState.blocked) activeWebView()?.reload()
        })
        val menuFrame = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
        }
        val menuButton = navButton(
            "⋮",
            s(
                "Menu halaman: beranda Muse, kotak keputusan.",
                "Page menu: Muse home, decision inbox."
            )
        ) { chatMenuDialog() }
        menuButton.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        menuFrame.addView(menuButton)
        bellBadge = label("", 11f, bold = true, color = Color.WHITE)
            .apply {
                gravity = Gravity.CENTER
                background = roundedBg(danger, 10)
                setPadding(dp(5), dp(1), dp(5), dp(1))
                minWidth = dp(20)
                visibility = View.GONE
                layoutParams = FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    Gravity.TOP or Gravity.END
                )
            }
        menuFrame.addView(bellBadge)
        header.addView(menuFrame)
        content.addView(header)

        // Coba lagi hanya tampil saat VPN gagal: satu baris penuh.
        retryButton = smallButton(
            s("Coba lagi sambungkan VPN", "Try connecting the VPN again")
        ) {
            val selected = profiles.firstOrNull {
                it.id == store.selectedProfileId
            }
            if (selected != null) requestConnect(selected) else toast(
                s(
                    "Belum ada profil VPN. Buka tab Privasi, lalu " +
                        "Impor file .conf.",
                    "No VPN profile yet. Open the Privacy tab, " +
                        "then Import .conf file."
                )
            )
        }.apply {
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { setMargins(dp(12), 0, dp(12), dp(6)) }
        }
        content.addView(retryButton)

        if (testMediaKind != null || testAutofill || testArtifact) {
            // Hanya emulator CI (debug): hasil halaman uji
            // ditampilkan native supaya bisa diasersi dari UI dump.
            testResultText = label(
                "HASIL TES: menunggu…", 14f, bold = true
            ).apply { setPadding(dp(16), dp(4), dp(16), dp(6)) }
            content.addView(testResultText)
        }

        progressBar = ProgressBar(
            this, null, android.R.attr.progressBarStyleHorizontal
        ).apply {
            max = 100
            visibility = View.INVISIBLE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(3)
            )
        }
        content.addView(progressBar)

        // Area WebView + overlay fail-closed (sebesar mungkin).
        webContainer = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
            )
            setBackgroundColor(card)
        }
        val blockedContent = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(28), dp(28), dp(28), dp(28))
        }
        blockedOverlay = ScrollView(this).apply {
            setBackgroundColor(canvas)
            isFillViewport = true
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            addView(
                blockedContent,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            )
        }
        blockedTitle = label(
            s("Menyambung VPN…", "Connecting VPN…"), 22f, bold = true
        ).apply { gravity = Gravity.CENTER }
        blockedMessage = label("", 15f, color = inkSecondary).apply {
            gravity = Gravity.CENTER
            setPadding(0, dp(10), 0, dp(18))
        }
        blockedContent.addView(blockedTitle)
        blockedContent.addView(blockedMessage)
        val overlayButtons = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
        }
        overlayButtons.addView(smallButton(
            s("Coba lagi", "Try again")
        ) {
            val selected = profiles.firstOrNull {
                it.id == store.selectedProfileId
            }
            if (selected != null) requestConnect(selected) else toast(
                s(
                    "Belum ada profil VPN. Buka tab Privasi, lalu " +
                        "Impor file .conf.",
                    "No VPN profile yet. Open the Privacy tab, " +
                        "then Import .conf file."
                )
            )
        }.apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        })
        overlayButtons.addView(smallButton(
            s("Matikan VPN", "Turn VPN off")
        ).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
            setOnClickListener { onToggleOff() }
        })
        blockedContent.addView(overlayButtons)
        webContainer.addView(blockedOverlay)
        content.addView(webContainer)
        return content
    }

    /** Judul layar tab (File/Privasi/Setelan). */
    private fun pageTitle(text: String): TextView =
        label(text, 24f, bold = true).apply {
            isSingleLine = false
            ellipsize = null
            setPadding(0, dp(6), 0, dp(8))
        }

    /** Baris menu layar: teks UTUH (wrap), target >= 52dp. */
    private fun menuRow(text: String, action: () -> Unit): Button =
        smallButton(text, action).apply {
            maxLines = 6
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            textSize = 16f
            minHeight = dp(52)
            setPadding(dp(16), dp(6), dp(16), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }

    private fun sectionTitle(text: String): TextView =
        label(text, 14f, bold = true, color = inkSecondary).apply {
            setPadding(dp(4), dp(18), dp(4), dp(6))
            isSingleLine = false
            ellipsize = null
        }

    /** Layar File: daftar unduhan + folder tujuan. */
    private fun buildFilesPage(): ScrollView {
        filesContent = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(10), dp(16), dp(24))
        }
        return ScrollView(this).apply {
            setBackgroundColor(canvas)
            isFillViewport = true
            addView(filesContent)
        }
    }

    /** Bangun ulang isi layar File dari riwayat unduhan. */
    private fun refreshFiles() {
        val content = filesContent ?: return
        content.removeAllViews()
        content.addView(pageTitle(s("File", "Files")))
        content.addView(
            label(
                downloadFolderLabel() + "\n" + s(
                    "Foto/video ada di Galeri, file lain di " +
                        "Downloads. Tekan lama foto/video di " +
                        "halaman Muse untuk Simpan/Bagikan. Ketuk " +
                        "file di bawah untuk Buka/Bagikan.",
                    "Photos/videos are in the Gallery, other " +
                        "files in Downloads. Long-press a " +
                        "photo/video on the Muse page to " +
                        "Save/Share. Tap a file below to Open/Share."
                ),
                14f, color = inkSecondary
            ).apply {
                isSingleLine = false
                ellipsize = null
                setPadding(0, 0, 0, dp(6))
            }
        )
        val recent = store.recentDownloads()
        if (recent.isEmpty()) {
            content.addView(
                label(
                    s(
                        "Belum ada unduhan dari aplikasi ini.",
                        "No downloads from this app yet."
                    ),
                    15f, color = inkSecondary
                ).apply { setPadding(0, dp(12), 0, dp(12)) }
            )
        }
        val now = System.currentTimeMillis()
        for (item in recent) {
            content.addView(menuRow(
                "⬇ ${item.fileName}\n${item.location} · " +
                    relativeTimeShort(item.atMs, now, uiLang)
            ) {
                choiceDialog(
                    title = item.fileName,
                    message = item.location,
                    choices = listOf(
                        s("Buka", "Open"),
                        s("Bagikan…", "Share…")
                    ),
                    negativeLabel = s("Batal", "Cancel")
                ) { action ->
                    if (action == 0) {
                        openDownload(item.uri, item.mime)
                    } else {
                        shareDownload(item.uri, item.mime, item.fileName)
                    }
                }
            })
        }
        content.addView(sectionTitle(s("Folder", "Folder")))
        content.addView(menuRow(
            s("Pilih folder download", "Choose download folder")
        ) { downloadTreeLauncher.launch(null) })
        if (store.downloadTreeUri != null) {
            content.addView(menuRow(
                s(
                    "Kembali ke folder Downloads",
                    "Use the Downloads folder"
                )
            ) {
                store.downloadTreeUri?.let { old ->
                    try {
                        contentResolver
                            .releasePersistableUriPermission(
                                Uri.parse(old),
                                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                                    Intent
                                        .FLAG_GRANT_WRITE_URI_PERMISSION
                            )
                    } catch (e: Exception) {
                        // Izin mungkin sudah dicabut sistem; lanjut.
                    }
                }
                store.downloadTreeUri = null
                toast(
                    s(
                        "Download kembali ke folder Downloads.",
                        "Downloads go to the Downloads folder again."
                    )
                )
                refreshFiles()
            })
        }
    }

    /**
     * Layar Privasi: kartu rute, switch VPN + impor/kelola
     * profil, fail-closed, ringkasan akun/RAM, unduhan
     * terakhir, isolasi + tes kebocoran.
     */
    private fun buildPrivacyPage(): ScrollView {
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(10), dp(16), dp(24))
        }
        content.addView(pageTitle(s("Privasi", "Privacy")))
        // Kartu rute: hijau hanya saat IP terverifikasi.
        routeCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(14))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        routeCardTitle = label("", 20f, bold = true).apply {
            isSingleLine = false
            ellipsize = null
        }
        routeCard?.addView(routeCardTitle)
        statusText = label(
            s("VPN mati", "VPN off"), 16f, bold = true
        ).apply {
            isSingleLine = false
            maxLines = 3
            ellipsize = null
            setPadding(0, dp(4), 0, 0)
        }
        routeCard?.addView(statusText)
        routeCardDetail = label("", 14f).apply {
            isSingleLine = false
            ellipsize = null
            setPadding(0, dp(4), 0, 0)
        }
        routeCard?.addView(routeCardDetail)
        ipText = label("IP: —", 12f, color = inkSecondary).apply {
            typeface = Typeface.MONOSPACE
            isSingleLine = false
            maxLines = 3
            ellipsize = null
            setPadding(0, dp(6), 0, 0)
        }
        routeCard?.addView(ipText)
        content.addView(routeCard)

        vpnSwitch = SwitchCompat(this).apply {
            setText(R.string.vpn_label)
            textSize = 16f
            setTextColor(ink)
            setTypeface(typeface, Typeface.BOLD)
            minHeight = dp(52)
            setPadding(dp(12), 0, dp(12), 0)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(10) }
            contentDescription = s(
                "Saklar VPN. Nyalakan untuk memakai VPN, matikan " +
                    "untuk koneksi biasa.",
                "VPN switch. Turn on to use the VPN, off for a " +
                    "normal connection."
            )
            setOnCheckedChangeListener { _, checked ->
                if (checked == vpnState.vpnDesired) {
                    return@setOnCheckedChangeListener
                }
                if (checked) onToggleOn() else onToggleOff()
            }
        }
        content.addView(vpnSwitch)
        content.addView(menuRow(
            s("Impor file .conf", "Import .conf file")
        ) { importLauncher.launch(arrayOf("*/*")) })
        manageProfilesButton = menuRow("") { manageProfilesDialog() }
        content.addView(manageProfilesButton)
        content.addView(
            label(
                s(
                    "Android hanya mengizinkan satu VPN aktif; VPN " +
                        "ini menggantikan VPN aplikasi lain selama " +
                        "menyala, dan hanya trafik Muse Deck yang " +
                        "masuk tunnel.",
                    "Android allows only one active VPN; this VPN " +
                        "replaces another app's VPN while on, and " +
                        "only Muse Deck traffic enters the tunnel."
                ),
                12f, color = inkSecondary
            ).apply { setPadding(dp(4), dp(10), dp(4), 0) }
        )

        // Fail-closed: selalu nyala dan TIDAK bisa dimatikan.
        // Toggle-nya dikunci supaya tidak ada jalan diam-diam
        // membocorkan IP asli saat VPN diinginkan tapi belum
        // terbukti tersambung.
        content.addView(sectionTitle(
            s("Gagal-tertutup (fail-closed)", "Fail-closed")
        ))
        val failClosedSwitch = SwitchCompat(this).apply {
            setText(s(
                "Fail-closed (selalu nyala)",
                "Fail-closed (always on)"
            ))
            textSize = 16f
            setTextColor(ink)
            setTypeface(typeface, Typeface.BOLD)
            minHeight = dp(52)
            setPadding(dp(12), 0, dp(12), 0)
            isChecked = true
            isEnabled = false
            contentDescription = s(
                "Fail-closed selalu nyala dan tidak bisa " +
                    "dimatikan: selama VPN diinginkan tapi IP " +
                    "belum terbukti berganti, halaman akun " +
                    "diblokir supaya IP asli tidak bocor.",
                "Fail-closed is always on and cannot be turned " +
                    "off: while the VPN is wanted but the IP " +
                    "change is not proven, account pages stay " +
                    "blocked so your real IP cannot leak."
            )
        }
        content.addView(failClosedSwitch)
        content.addView(
            label(
                s(
                    "Selama VPN menyambung/gagal, halaman akun " +
                        "diblokir — tidak pernah diam-diam jatuh " +
                        "ke IP asli. Ini tidak bisa dimatikan.",
                    "While the VPN is connecting or has failed, " +
                        "account pages stay blocked — never a " +
                        "silent fallback to your real IP. This " +
                        "cannot be turned off."
                ),
                13f, color = inkSecondary
            ).apply { setPadding(dp(4), dp(4), dp(4), 0) }
        )

        content.addView(sectionTitle(s("Ringkasan", "Summary")))
        privacySummaryText = label("", 15f).apply {
            isSingleLine = false
            ellipsize = null
            background = roundedBg(card, 14, hairline)
            setPadding(dp(16), dp(12), dp(16), dp(12))
        }
        content.addView(privacySummaryText)
        content.addView(sectionTitle(
            s("Unduhan terakhir", "Last download")
        ))
        lastDownloadText = label("", 15f).apply {
            isSingleLine = false
            ellipsize = null
            background = roundedBg(card, 14, hairline)
            setPadding(dp(16), dp(12), dp(16), dp(12))
            minHeight = dp(48)
            isClickable = true
            isFocusable = true
            setOnClickListener { showTab(DeckTab.FILES) }
        }
        content.addView(lastDownloadText)

        content.addView(sectionTitle(
            s("Isolasi halaman", "Page isolation")
        ))
        content.addView(menuRow(
            s("Privasi / isolasi", "Privacy / isolation")
        ) { privacyDialog() })
        content.addView(menuRow(
            s("Tes kebocoran", "Leak test")
        ) { leakTestDialog() })
        return ScrollView(this).apply {
            setBackgroundColor(canvas)
            isFillViewport = true
            addView(content)
        }
    }

    /** Segarkan teks dinamis layar Privasi (tanpa rebuild). */
    private fun refreshPrivacy() {
        val cardView = routeCard ?: return
        val eff = currentEffectiveIsolation()
        val state = vpnState
        val code = countryCodeForRoute(eff.timeZone, eff.language)
        val verified = ipVerifiedOk(state, lastDirectIp)
        val (bg, title) = when {
            verified -> Color.argb(38, 52, 199, 89) to s(
                "${code ?: "VPN"} · VPN on — IP terverifikasi",
                "${code ?: "VPN"} · VPN on — IP verified"
            )
            state.status == VpnStatus.CONNECTED ->
                Color.argb(38, 255, 149, 0) to s(
                    "${code ?: "VPN"} · VPN on — IP belum terbukti",
                    "${code ?: "VPN"} · VPN on — IP not proven yet"
                )
            state.status == VpnStatus.CONNECTING ->
                Color.argb(38, 255, 149, 0) to s(
                    "Menyambung VPN… (fail-closed)",
                    "Connecting VPN… (fail-closed)"
                )
            state.status == VpnStatus.FAILED ->
                Color.argb(38, 255, 59, 48) to s(
                    "VPN gagal — trafik diblokir",
                    "VPN failed — traffic blocked"
                )
            else -> fillControl to s(
                "VPN mati — IP asli",
                "VPN off — real IP"
            )
        }
        cardView.background = roundedBg(bg, 18)
        routeCardTitle?.text = title
        val selected = profiles.firstOrNull {
            it.id == store.selectedProfileId
        }
        routeCardDetail?.text = buildString {
            append(
                s("Timezone halaman: ", "Page timezone: ") +
                    (eff.timeZone ?: s("sistem HP", "phone system"))
            )
            append("\n")
            append(
                s("Bahasa halaman: ", "Page language: ") +
                    (eff.language ?: s("sistem HP", "phone system"))
            )
            append("\n")
            append(
                s("Rute: ", "Route: ") + when {
                    state.profileName != null -> state.profileName
                    selected != null -> selected.name
                    else -> s("belum ada profil", "no profile yet")
                }
            )
            if (verified) {
                append("\n")
                append(s(
                    "IP terverifikasi berganti dari IP asli.",
                    "IP verified changed from your real IP."
                ))
            }
        }
        val awake = accounts.count { !it.sleeping }
        val sleeping = accounts.size - awake
        val needs = accounts.count { account ->
            !account.sleeping &&
                agentTracker.statusFor(account.id, false)
                    .needsDecision()
        }
        // RAM proses aplikasi sekarang (PSS), diukur — bukan
        // tebakan per akun.
        val memInfo = android.os.Debug.MemoryInfo()
        android.os.Debug.getMemoryInfo(memInfo)
        val ramMb = memInfo.totalPss / 1024
        privacySummaryText?.text = s(
            "Akun aktif (bangun): $awake · Tidur: $sleeping · " +
                "Perlu keputusan: $needs\n" +
                "RAM aplikasi sekarang: ±$ramMb MB " +
                "(akun tidur tidak memakai WebView)",
            "Awake accounts: $awake · Sleeping: $sleeping · " +
                "Needs decision: $needs\n" +
                "App RAM now: ±$ramMb MB " +
                "(sleeping accounts use no WebView)"
        )
        val last = store.recentDownloads().firstOrNull()
        lastDownloadText?.text = if (last == null) {
            s(
                "Belum ada unduhan. Ketuk untuk membuka File.",
                "No downloads yet. Tap to open Files."
            )
        } else {
            "⬇ ${last.fileName} · " + relativeTimeShort(
                last.atMs, System.currentTimeMillis(), uiLang
            )
        }
        updateManageProfilesLabel()
    }

    /** Layar Setelan: semua pengaturan lama, teks utuh. */
    private fun buildSettingsPage(): ScrollView {
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(10), dp(16), dp(24))
        }
        content.addView(pageTitle(s("Setelan", "Settings")))
        // Toggle langsung di depan Setelan: tanpa dialog konfirmasi.
        content.addView(
            SwitchCompat(this).apply {
                isChecked = store.autoApprove
                text = s("Auto-approve", "Auto-approve")
                textSize = 16f
                setTextColor(ink)
                minHeight = dp(48)
                setPadding(dp(16), dp(6), dp(16), dp(6))
                setOnCheckedChangeListener { _, checked ->
                    store.autoApprove = checked
                    autoApproveEnabled = checked
                }
            }
        )
        content.addView(
            menuRow(s("Detail auto-approve", "Auto-approve details")) {
                autoApproveDialog()
            }
        )
        // Dikelompokkan per domain (Configure surface): grup dulu,
        // baru baris; nilai aktif terlihat tanpa membuka dialog.
        content.addView(sectionTitle(s("Jaringan & privasi", "Network & privacy")))
        content.addView(
            menuRow(s("Jalur internet / VPN  ›", "Internet route / VPN  ›")) {
                showTab(DeckTab.PRIVACY)
            }
        )
        content.addView(menuRow(s("Privasi", "Privacy")) { privacyDialog() })
        content.addView(menuRow(s("Tes kebocoran", "Leak test")) { leakTestDialog() })
        content.addView(sectionTitle(s("Tampilan & bahasa", "Display & language")))
        content.addView(menuRow(s("Bahasa", "Language")) { languageDialog() })
        content.addView(sectionTitle(s("Sistem", "System")))
        content.addView(
            menuRow(
                s("Pembaruan", "Updates")
            ) { updatesDialog() }
        )
        content.addView(menuRow(s("Diagnostik", "Diagnostics")) { diagnosticsDialog() })
        content.addView(
            menuRow(
                s("Ukur halaman Muse", "Measure Muse page")
            ) { musePageReportDialog() }
        )
        content.addView(
            menuRow(s("Unduhan", "Downloads")) { showTab(DeckTab.FILES) }
        )
        content.addView(menuRow(s("Notifikasi", "Notifications")) { notificationsDialog() })
        content.addView(
            menuRow(s("Room & broadcast", "Room & broadcast")) {
                roomBroadcastDialog()
            }
        )
        content.addView(menuRow(s("Grup (Space)", "Group (Space)")) { spaceDialog() })
        content.addView(menuRow(s("Ulangi tour", "Replay the tour")) { showTourReplay() })
        content.addView(
            label(
                "Muse Deck v${BuildConfig.VERSION_NAME} · ${BuildConfig.BUILD_STAMP}",
                13f, color = inkSecondary
            ).apply {
                gravity = Gravity.CENTER
                setPadding(0, dp(18), 0, 0)
            }
        )
        return ScrollView(this).apply {
            setBackgroundColor(canvas)
            isFillViewport = true
            addView(content)
        }
    }


    /**
     * Room & broadcast: halaman FULL-SCREEN (overlay ScrollView
     * di rootFrame), bukan dialog sempit — field Supabase, link
     * undangan, kotak pesan, dan hasil per akun harus muat utuh
     * walau font HP besar. Semua target sentuh >= 48dp, teks wrap
     * (tidak pernah ellipsize). Pengaturan tersimpan di prefs
     * "roomchat" (url/anon/invite/draft). Kunci rahasia
     * (sb_secret_/service_role) ditolak: aplikasi hanya boleh
     * memegang anon/publishable key, akses room lewat RPC
     * ber-token.
     */
    private fun roomBroadcastDialog() {
        val frame = rootFrame ?: run {
            toast(s("Halaman belum siap, coba lagi.", "Page not ready, try again."))
            return
        }
        if (frame.findViewWithTag<View>("roomBroadcastPage") != null) return
        val prefs = getSharedPreferences("roomchat", MODE_PRIVATE)

        lateinit var urlField: EditText
        lateinit var keyField: EditText
        lateinit var inviteField: EditText
        lateinit var messageField: EditText
        lateinit var saveStatus: TextView
        lateinit var testResult: TextView
        lateinit var roomResult: TextView
        lateinit var broadcastResult: TextView
        lateinit var testButton: Button
        lateinit var sendRoomButton: Button
        var overlay: ScrollView? = null
        var backCallback: OnBackPressedCallback? = null

        fun wrapLabel(
            text: String,
            size: Float = 15f,
            color: Int = inkSecondary,
            bold: Boolean = false
        ): TextView = label(text, size, bold = bold, color = color).apply {
            isSingleLine = false
            ellipsize = null
            setPadding(dp(4), dp(4), dp(4), dp(4))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        fun fullButton(
            text: String,
            primary: Boolean = false,
            onClick: () -> Unit
        ): Button = smallButton(text, onClick).apply {
            maxLines = 6
            minHeight = dp(52)
            textSize = 16f
            if (primary) {
                background = roundedBg(accent, 12)
                setTextColor(Color.WHITE)
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(8) }
        }

        fun field(
            hintText: String,
            value: String,
            type: Int,
            minL: Int = 1,
            maxL: Int = 1
        ): EditText = EditText(this).apply {
            hint = hintText
            setText(value)
            inputType = type
            isSingleLine = maxL == 1
            minLines = minL
            maxLines = maxL
            textSize = 16f
            setTextColor(ink)
            setHintTextColor(inkSecondary)
            background = roundedBg(fillControl, 10)
            minHeight = dp(56)
            gravity = Gravity.TOP or Gravity.START
            setPadding(dp(14), dp(12), dp(14), dp(12))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }

        // Kunci rahasia tidak boleh masuk aplikasi: sb_secret_*
        // maupun JWT lama ber-role service_role (payload-nya
        // di-decode dan dicek, bukan cuma teks mentahnya).
        fun isSecretKey(key: String): Boolean {
            val lower = key.lowercase(Locale.US)
            if (lower.contains("sb_secret_") ||
                lower.contains("service_role")
            ) return true
            val parts = key.split(".")
            if (parts.size == 3) {
                try {
                    var payload = parts[1]
                    while (payload.length % 4 != 0) payload += "="
                    val decoded = String(
                        Base64.decode(payload, Base64.URL_SAFE),
                        Charsets.UTF_8
                    )
                    if (decoded.contains("service_role")) return true
                } catch (_: Exception) {
                    // Bukan JWT yang bisa di-decode: bukan bukti rahasia.
                }
            }
            return false
        }

        fun secretError(): String = s(
            "✗ Kunci itu kunci RAHASIA (secret/service_role) — ditolak dan tidak disimpan. Pakai anon/publishable key saja.",
            "✗ That is a SECRET key (secret/service_role) — rejected and not saved. Use only the anon/publishable key."
        )

        /** URL Supabase dinormalisasi; null = tidak valid. */
        fun normalizedUrl(raw: String): String? {
            var url = raw.trim().trimEnd('/')
            if (url.isEmpty()) return ""
            if (!url.contains("://")) url = "https://$url"
            val uri = try {
                Uri.parse(url)
            } catch (_: Exception) {
                return null
            }
            val host = uri.host ?: return null
            val local = host == "localhost" || host == "127.0.0.1"
            if (uri.scheme != "https" && !(uri.scheme == "http" && local)) {
                return null
            }
            return url
        }

        /** POST satu RPC Supabase, kembalikan kode HTTP. */
        fun postRpc(base: String, anon: String, fn: String, body: String): Pair<Int, String> {
            val conn = java.net.URL(
                base.trimEnd('/') + "/rest/v1/rpc/" + fn
            ).openConnection() as java.net.HttpURLConnection
            try {
                conn.requestMethod = "POST"
                conn.connectTimeout = 15000
                conn.readTimeout = 15000
                conn.setRequestProperty("apikey", anon)
                // Kunci baru sb_publishable_* cukup lewat apikey;
                // anon JWT lama juga dikirim sebagai Bearer
                // (pola yang sama dengan desktop).
                if (!anon.startsWith("sb_")) {
                    conn.setRequestProperty("Authorization", "Bearer $anon")
                }
                conn.setRequestProperty("Content-Type", "application/json")
                conn.doOutput = true
                conn.outputStream.use {
                    it.write(body.toByteArray(Charsets.UTF_8))
                }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                return code to text
            } finally {
                conn.disconnect()
            }
        }

        fun closePage() {
            // Draft pesan + link undangan selalu disimpan saat
            // keluar; URL/kunci hanya lewat tombol Simpan (yang
            // memvalidasi), jadi kunci rahasia tak pernah
            // tersimpan diam-diam.
            prefs.edit()
                .putString("invite", inviteField.text.toString().trim())
                .putString("draft", messageField.text.toString().trim())
                .apply()
            backCallback?.remove()
            backCallback = null
            overlay?.let { frame.removeView(it) }
            overlay = null
        }

        // Nilai awal: prefs, atau diwarisi dari link undangan lama
        // (versi dialog dulu hanya menyimpan link-nya).
        val savedInvite = prefs.getString("invite", "").orEmpty()
        val inviteUri = try {
            if (savedInvite.isEmpty()) null else Uri.parse(savedInvite)
        } catch (_: Exception) {
            null
        }
        val savedUrl = prefs.getString("url", "").orEmpty()
        val savedAnon = prefs.getString("anon", "").orEmpty()
        val initialUrl = savedUrl.ifEmpty {
            inviteUri?.getQueryParameter("url").orEmpty()
        }
        val initialAnon = savedAnon.ifEmpty {
            inviteUri?.getQueryParameter("anon").orEmpty()
        }

        urlField = field(
            s(
                "Supabase URL, contoh: https://abcd.supabase.co",
                "Supabase URL, e.g. https://abcd.supabase.co"
            ),
            initialUrl,
            android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_VARIATION_URI
        )
        keyField = field(
            s(
                "Anon / publishable key (sb_publishable_…)",
                "Anon / publishable key (sb_publishable_…)"
            ),
            initialAnon,
            android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
        )
        inviteField = field(
            "musedeck://room?room=…&token=…&url=…",
            savedInvite,
            android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_VARIATION_URI,
            minL = 2, maxL = 4
        )
        messageField = field(
            s("Tulis pesan di sini", "Write your message here"),
            prefs.getString("draft", "").orEmpty(),
            android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES,
            minL = 4, maxL = 8
        )
        saveStatus = wrapLabel(
            when {
                savedUrl.isNotEmpty() && savedAnon.isNotEmpty() -> s(
                    "✓ Pengaturan Supabase tersimpan di HP ini.",
                    "✓ Supabase settings saved on this phone."
                )
                initialUrl.isNotEmpty() || initialAnon.isNotEmpty() -> s(
                    "Terisi dari link undangan — ketuk Simpan supaya tersimpan sebagai pengaturan.",
                    "Filled from the invite link — tap Save to store it as settings."
                )
                else -> s(
                    "Belum ada pengaturan Supabase tersimpan. Broadcast ke akun On tetap bisa tanpa ini; kirim ke room butuh ini.",
                    "No Supabase settings saved yet. Broadcast to On accounts still works without this; sending to a room needs it."
                )
            }
        )
        // Edit URL/kunci sesudah tersimpan = status jujur berubah.
        val dirtyWatcher = object : TextWatcher {
            override fun beforeTextChanged(
                text: CharSequence?, start: Int, count: Int, after: Int
            ) = Unit

            override fun onTextChanged(
                text: CharSequence?, start: Int, before: Int, count: Int
            ) = Unit

            override fun afterTextChanged(e: Editable?) {
                saveStatus.text = s(
                    "Ada perubahan yang belum disimpan — ketuk Simpan.",
                    "You have unsaved changes — tap Save."
                )
            }
        }
        urlField.addTextChangedListener(dirtyWatcher)
        keyField.addTextChangedListener(dirtyWatcher)

        testResult = wrapLabel("")
        roomResult = wrapLabel("")
        broadcastResult = wrapLabel("")

        val saveButton = fullButton(
            s("Simpan pengaturan", "Save settings"), primary = true
        ) {
            val rawUrl = urlField.text.toString().trim()
            val key = keyField.text.toString().trim()
            if (isSecretKey(key)) {
                saveStatus.text = secretError()
                return@fullButton
            }
            val url = normalizedUrl(rawUrl)
            if (url == null) {
                saveStatus.text = s(
                    "✗ Supabase URL tidak valid. Contoh yang benar: https://abcd.supabase.co",
                    "✗ That Supabase URL is not valid. Correct example: https://abcd.supabase.co"
                )
                return@fullButton
            }
            if (url.isEmpty() != key.isEmpty()) {
                saveStatus.text = s(
                    "✗ Isi URL dan kuncinya dua-duanya, atau kosongkan dua-duanya.",
                    "✗ Fill in both the URL and the key, or leave both empty."
                )
                return@fullButton
            }
            prefs.edit()
                .putString("url", url)
                .putString("anon", key)
                .putString("invite", inviteField.text.toString().trim())
                .putString("draft", messageField.text.toString().trim())
                .apply()
            if (urlField.text.toString() != url) urlField.setText(url)
            saveStatus.text = if (url.isNotEmpty()) {
                s(
                    "✓ Tersimpan. Lanjut ketuk Tes koneksi untuk membuktikan.",
                    "✓ Saved. Next tap Test connection to prove it works."
                )
            } else {
                s(
                    "✓ Tersimpan (tanpa Supabase). Broadcast tetap bisa; room belum.",
                    "✓ Saved (without Supabase). Broadcast still works; room does not yet."
                )
            }
        }

        testButton = fullButton(s("Tes koneksi", "Test connection")) {
            val rawUrl = urlField.text.toString().trim()
            val key = keyField.text.toString().trim()
            if (rawUrl.isEmpty() || key.isEmpty()) {
                testResult.text = s(
                    "Isi Supabase URL dan kuncinya dulu, lalu tes lagi.",
                    "Fill in the Supabase URL and key first, then test again."
                )
                return@fullButton
            }
            if (isSecretKey(key)) {
                testResult.text = secretError()
                return@fullButton
            }
            val url = normalizedUrl(rawUrl)
            if (url.isNullOrEmpty()) {
                testResult.text = s(
                    "✗ Supabase URL tidak valid. Contoh yang benar: https://abcd.supabase.co",
                    "✗ That Supabase URL is not valid. Correct example: https://abcd.supabase.co"
                )
                return@fullButton
            }
            testButton.isEnabled = false
            testResult.text = s(
                "Menghubungi Supabase…",
                "Contacting Supabase…"
            )
            // Token dummy memang HARUS ditolak room: penolakan itu
            // justru membuktikan koneksi + schema room ada.
            val body = org.json.JSONObject()
                .put("p_room", "__connection_test__")
                .put("p_token", "invalid-connection-test")
                .put("p_name", "Android")
                .toString()
            Thread {
                val message = try {
                    val (code, respBody) = postRpc(url, key, "roomchat_presence", body)
                    when {
                        // PostgREST maps schema errcode 42501 to HTTP
                        // 401 for anon; the domain message proves the
                        // key + schema are live (new schema: P0001/400).
                        respBody.contains("invalid room, name, or token") -> s(
                            "✓ Terhubung ke Supabase dan schema room ada (token tes ditolak, itu memang diharapkan).",
                            "✓ Connected to Supabase and the room schema exists (the test token was rejected, as expected)."
                        )
                        code == 400 || code == 403 -> s(
                            "✓ Terhubung ke Supabase dan schema room ada (token tes ditolak, itu memang diharapkan).",
                            "✓ Connected to Supabase and the room schema exists (the test token was rejected, as expected)."
                        )
                        code == 404 -> s(
                            "✗ Terhubung, tapi fungsi room belum ada (HTTP 404) — schema SQL roomchat belum dijalankan di Supabase.",
                            "✗ Connected, but the room functions do not exist yet (HTTP 404) — the roomchat SQL schema has not been run in Supabase."
                        )
                        code == 401 -> s(
                            "✗ Kunci ditolak (HTTP 401) — anon/publishable key salah, atau bukan dari project ini.",
                            "✗ Key rejected (HTTP 401) — the anon/publishable key is wrong, or not from this project."
                        )
                        code in 200..299 -> s(
                            "✓ Terhubung ke Supabase dan fungsi room menjawab.",
                            "✓ Connected to Supabase and the room function answered."
                        )
                        else -> s(
                            "✗ Supabase menjawab HTTP $code — belum terbukti beres. Cek URL dan kunci, lalu tes lagi.",
                            "✗ Supabase answered HTTP $code — not proven working yet. Check the URL and key, then test again."
                        )
                    }
                } catch (e: Exception) {
                    s(
                        "✗ Tidak bisa menghubungi Supabase (${e.message ?: "jaringan gagal"}). Cek internet dan URL-nya.",
                        "✗ Could not reach Supabase (${e.message ?: "network failed"}). Check your internet and the URL."
                    )
                }
                runOnUiThread {
                    testResult.text = message
                    testButton.isEnabled = true
                }
            }.start()
        }

        sendRoomButton = fullButton(s("Kirim ke room", "Send to room")) {
            val text = messageField.text.toString().trim()
            if (text.isEmpty()) {
                roomResult.text = s(
                    "Tulis pesannya dulu di kotak pesan.",
                    "Write the message in the message box first."
                )
                return@fullButton
            }
            val link = inviteField.text.toString().trim()
            val uri = try {
                if (link.isEmpty()) null else Uri.parse(link)
            } catch (_: Exception) {
                null
            }
            val room = uri?.getQueryParameter("room").orEmpty()
            val token = uri?.getQueryParameter("token").orEmpty()
            if (room.isEmpty() || token.isEmpty()) {
                roomResult.text = s(
                    "✗ Link undangan belum lengkap (butuh room dan token). Tempel link undangan utuh dari pemilik room.",
                    "✗ The invite link is incomplete (it needs room and token). Paste the full invite link from the room owner."
                )
                return@fullButton
            }
            // URL/kunci: dari link undangan kalau ada, kalau tidak
            // dari pengaturan tersimpan di atas.
            val rawBase = uri?.getQueryParameter("url").orEmpty()
                .ifEmpty { urlField.text.toString().trim() }
            val anon = uri?.getQueryParameter("anon").orEmpty()
                .ifEmpty { keyField.text.toString().trim() }
            if (rawBase.isEmpty() || anon.isEmpty()) {
                roomResult.text = s(
                    "✗ Belum ada Supabase URL/kunci — isi dan Simpan di atas, atau pakai link undangan yang memuat url dan anon.",
                    "✗ No Supabase URL/key yet — fill in and Save above, or use an invite link that contains url and anon."
                )
                return@fullButton
            }
            if (isSecretKey(anon)) {
                roomResult.text = secretError()
                return@fullButton
            }
            val base = normalizedUrl(rawBase)
            if (base.isNullOrEmpty()) {
                roomResult.text = s(
                    "✗ Supabase URL tidak valid. Contoh yang benar: https://abcd.supabase.co",
                    "✗ That Supabase URL is not valid. Correct example: https://abcd.supabase.co"
                )
                return@fullButton
            }
            // Link undangan yang memuat url/anon sekalian menjadi
            // pengaturan tersimpan, supaya kunjungan berikutnya
            // tidak perlu menempel ulang.
            if (uri?.getQueryParameter("url").orEmpty().isNotEmpty() ||
                uri?.getQueryParameter("anon").orEmpty().isNotEmpty()
            ) {
                urlField.setText(base)
                keyField.setText(anon)
                saveStatus.text = s(
                    "✓ Pengaturan Supabase tersimpan di HP ini.",
                    "✓ Supabase settings saved on this phone."
                )
            }
            prefs.edit()
                .putString("url", base)
                .putString("anon", anon)
                .putString("invite", link)
                .putString("draft", text)
                .apply()
            sendRoomButton.isEnabled = false
            roomResult.text = s("Mengirim ke room…", "Sending to the room…")
            val body = org.json.JSONObject()
                .put("p_room", room)
                .put("p_token", token)
                .put("p_name", uri?.getQueryParameter("name") ?: "Android")
                .put("p_reply_to", org.json.JSONObject.NULL)
                .put("p_client_id", UUID.randomUUID().toString())
                .put("p_body", text)
                .toString()
            Thread {
                val message = try {
                    val (code, respBody) = postRpc(base, anon, "roomchat_post", body)
                    when {
                        respBody.contains("roomchat:") -> s(
                            "✗ Room menolak — link undangan/token tidak berlaku untuk room ini.",
                            "✗ The room rejected it — the invite link/token is not valid for this room."
                        )
                        code in 200..299 -> s(
                            "✓ Terkirim ke room.",
                            "✓ Sent to the room."
                        )
                        code == 401 -> s(
                            "✗ Kunci ditolak (HTTP 401) — anon/publishable key salah.",
                            "✗ Key rejected (HTTP 401) — the anon/publishable key is wrong."
                        )
                        code == 404 -> s(
                            "✗ Fungsi room belum ada (HTTP 404) — schema SQL roomchat belum dijalankan di Supabase.",
                            "✗ The room functions do not exist yet (HTTP 404) — the roomchat SQL schema has not been run in Supabase."
                        )
                        code == 400 || code == 403 -> s(
                            "✗ Room menolak (HTTP $code) — link undangan/token tidak berlaku untuk room ini.",
                            "✗ The room rejected it (HTTP $code) — the invite link/token is not valid for this room."
                        )
                        else -> s(
                            "✗ Room gagal: HTTP $code.",
                            "✗ Room failed: HTTP $code."
                        )
                    }
                } catch (e: Exception) {
                    s(
                        "✗ Tidak bisa menghubungi Supabase (${e.message ?: "jaringan gagal"}).",
                        "✗ Could not reach Supabase (${e.message ?: "network failed"})."
                    )
                }
                runOnUiThread {
                    roomResult.text = message
                    sendRoomButton.isEnabled = true
                }
            }.start()
        }

        val broadcastButton = fullButton(
            s("Broadcast ke akun On", "Broadcast to On accounts")
        ) {
            val text = messageField.text.toString().trim()
            if (text.isEmpty()) {
                broadcastResult.text = s(
                    "Tulis pesannya dulu di kotak pesan.",
                    "Write the message in the message box first."
                )
                return@fullButton
            }
            prefs.edit().putString("draft", text).apply()
            val targets = accounts.filter { !it.sleeping }
            val sleeping = accounts.size - targets.size
            if (targets.isEmpty()) {
                broadcastResult.text = s(
                    "Tidak ada akun On — bangunkan dulu minimal satu akun di tab Akun." +
                        if (sleeping > 0) " ($sleeping akun sedang tidur.)" else "",
                    "No On accounts — wake at least one account in the Accounts tab first." +
                        if (sleeping > 0) " ($sleeping accounts are sleeping.)" else ""
                )
                return@fullButton
            }
            // Hasil JUJUR per akun: ✓ hanya bila kotak chat akun
            // itu ketemu dan pesan benar-benar dimasukkan (kirim
            // otomatis dijadwalkan sesudahnya); akun tanpa
            // WebView / tanpa kotak chat dilaporkan ✗, tidak
            // ikut terhitung terkirim.
            val lines = mutableListOf<String>()
            var done = 0
            var filled = 0
            fun render() {
                val head = if (done < targets.size) {
                    s(
                        "Mengirim ke ${targets.size} akun On… ($done/${targets.size})",
                        "Sending to ${targets.size} On accounts… ($done/${targets.size})"
                    )
                } else {
                    s(
                        "Selesai: $filled dari ${targets.size} akun On berhasil diisi pesannya.",
                        "Done: $filled of ${targets.size} On accounts had the message filled in."
                    ) + if (sleeping > 0) {
                        s(
                            " $sleeping akun tidur dilewati.",
                            " $sleeping sleeping accounts were skipped."
                        )
                    } else {
                        ""
                    }
                }
                val rendered = (listOf(head) + lines).joinToString("\n")
                broadcastResult.text = rendered
            }
            render()
            val json = org.json.JSONObject.quote(text)
            for (account in targets) {
                val web = webViews[account.id]
                if (web == null) {
                    lines.add(
                        "✗ ${account.name} — " + s(
                            "halaman akun belum terbuka",
                            "account page is not open yet"
                        )
                    )
                    done++
                    render()
                    continue
                }
                web.evaluateJavascript(
                    "(function(){var b=document.querySelector(" +
                        "'textarea,[contenteditable=\"true\"]');" +
                        "if(!b)return 'no-composer';" +
                        "b.focus();document.execCommand('selectAll',false,null);" +
                        "document.execCommand('insertText',false,$json);" +
                        "setTimeout(function(){var bs=[...document.querySelectorAll('button')];" +
                        "var s=bs.find(x=>/send|kirim/i.test(x.getAttribute('aria-label')||''));" +
                        "if(s)s.click();},350);return 'ok';})()"
                ) { value ->
                    if (value != null && value.contains("ok")) {
                        filled++
                        lines.add("✓ ${account.name}")
                    } else {
                        lines.add(
                            "✗ ${account.name} — " + s(
                                "kotak chat tidak ketemu, buka chat akun ini dulu",
                                "chat box not found, open this account's chat first"
                            )
                        )
                    }
                    done++
                    render()
                }
            }
        }

        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(10), dp(16), dp(32))
        }
        content.addView(fullButton(s("← Kembali", "← Back")) { closePage() })
        content.addView(pageTitle("Room & broadcast"))
        content.addView(
            wrapLabel(
                s(
                    "Room = ruang chat bersama lewat Supabase milikmu sendiri. Broadcast = satu pesan ke semua akun yang sedang On di HP ini. Ikuti urutannya: 1) isi + Simpan, 2) Tes koneksi, 3) tempel link undangan, 4) tulis pesan, lalu Kirim ke room atau Broadcast.",
                    "A room is a shared chat space through your own Supabase. Broadcast sends one message to every account that is On on this phone. Follow the order: 1) fill in + Save, 2) Test connection, 3) paste the invite link, 4) write the message, then Send to room or Broadcast."
                )
            )
        )
        content.addView(sectionTitle(s("1 · Supabase kamu", "1 · Your Supabase")))
        content.addView(wrapLabel(s("Supabase URL", "Supabase URL"), bold = true, color = ink))
        content.addView(urlField)
        content.addView(
            wrapLabel(
                s("Anon / publishable key", "Anon / publishable key"),
                bold = true, color = ink
            )
        )
        content.addView(keyField)
        content.addView(
            wrapLabel(
                s(
                    "Ambil dari dashboard Supabase → Settings → API. JANGAN pakai secret/service_role key — kunci itu ditolak di sini demi keamanan.",
                    "Get it from the Supabase dashboard → Settings → API. NEVER use the secret/service_role key — it is rejected here for safety."
                )
            )
        )
        content.addView(saveButton)
        content.addView(saveStatus)
        content.addView(testButton)
        content.addView(testResult)
        content.addView(sectionTitle(s("2 · Link undangan room", "2 · Room invite link")))
        content.addView(inviteField)
        content.addView(
            wrapLabel(
                s(
                    "Tempel link undangan utuh dari pemilik room. Link ini yang menentukan room tujuan dan izinmu.",
                    "Paste the full invite link from the room owner. This link decides which room you post to and your permission."
                )
            )
        )
        content.addView(sectionTitle(s("3 · Pesan", "3 · Message")))
        content.addView(messageField)
        content.addView(sendRoomButton)
        content.addView(roomResult)
        content.addView(broadcastButton)
        content.addView(broadcastResult)
        content.addView(
            wrapLabel(
                s(
                    "✓ pada broadcast artinya pesan masuk kotak chat akun itu dan kirim otomatis dijadwalkan; bila ragu, cek tab Chat akun tersebut.",
                    "✓ on broadcast means the message was put into that account's chat box and auto-send was scheduled; if in doubt, check that account's Chat tab."
                )
            )
        )
        content.addView(fullButton(s("Tutup", "Close")) { closePage() })

        overlay = ScrollView(this).apply {
            tag = "roomBroadcastPage"
            setBackgroundColor(canvas)
            isFillViewport = true
            addView(
                content,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            )
        }
        frame.addView(
            overlay,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        // Tombol Back HP menutup halaman ini dulu (callback
        // terakhir terdaftar jalan duluan), bukan pindah tab.
        backCallback = object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                closePage()
            }
        }
        onBackPressedDispatcher.addCallback(this, backCallback!!)
    }

    private fun updateManageProfilesLabel() {
        if (!::manageProfilesButton.isInitialized) return
        val selectedProfile =
            profiles.firstOrNull { it.id == store.selectedProfileId }
        manageProfilesButton.text = if (selectedProfile != null) {
            s(
                "Kelola profil VPN (terpilih: ${selectedProfile.name})",
                "Manage VPN profiles (selected: ${selectedProfile.name})"
            )
        } else {
            s(
                "Kelola profil VPN (belum ada profil)",
                "Manage VPN profiles (no profile yet)"
            )
        }
    }

    private fun updateActiveAccountLabel() {
        if (!::activeAccountLabel.isInitialized) return
        val active = accounts.firstOrNull { it.id == activeAccountId }
        val activeName = active?.name ?: "Muse Deck"
        activeAccountLabel.text = s("$activeName ▾", "$activeName ▾")
        activeAvatar?.apply {
            text = active?.name?.trim()?.firstOrNull()
                ?.uppercase() ?: "M"
            background = roundedBg(
                active?.let { avatarColor(it.id) } ?: accent, 980
            )
        }
        accountsBadge?.text = String.format(Locale.US, "%d", accounts.size)
        accountsBadge?.contentDescription = s(
            "${accounts.size} akun", "${accounts.size} accounts"
        )
    }

    // ---------------- Akun & WebView ----------------

    private fun activeWebView(): WebView? = activeAccountId?.let { webViews[it] }

    /**
     * Perbarui semua permukaan daftar akun: badge tab Akun,
     * nama akun aktif, badge lonceng, daftar Akun, ringkasan
     * Privasi. Baris akun TIDAK dibangun di sini — ListView
     * me-recycle baris yang terlihat saja.
     */
    private fun renderAccounts() {
        updateActiveAccountLabel()
        updateBellBadge()
        refreshHub()
        if (currentTab == DeckTab.PRIVACY) refreshPrivacy()
    }

    private fun addAccountButton(): Button {
        val add = smallButton(s("+ Tambah akun", "+ Add account")) {
            addAccountDialog()
        }
        add.textSize = 16f
        add.minHeight = dp(52)
        add.setPadding(dp(16), dp(6), dp(16), dp(6))
        add.layoutParams = LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f
        ).apply { marginEnd = dp(8) }
        add.isEnabled = multiProfileSupported
        add.alpha = if (multiProfileSupported) 1f else 0.4f
        return add
    }

    // ---------------- Layar Akun full-screen ----------------

    private fun hubAccounts(): List<HubAccount> =
        accounts.mapIndexed { index, account ->
            HubAccount(
                id = account.id,
                name = account.name,
                email = account.email,
                pinned = account.pinned,
                sleeping = account.sleeping,
                lastActiveMs = account.lastActiveMs,
                sessionStatus = account.sessionStatus,
                agentStatus = agentTracker.statusFor(
                    account.id, account.sleeping
                ),
                manualIndex = index
            )
        }

    private fun visibleHubAccounts(): List<HubAccount> =
        filterHubAccounts(hubAccounts(), hubQuery, hubFilter, hubSort)

    private fun updateBellBadge() {
        val badge = bellBadge ?: return
        val count = accounts.count { account ->
            !account.sleeping &&
                agentTracker.statusFor(account.id, false)
                    .needsDecision()
        }
        badge.text = if (count > 99) "99+" else String.format(Locale.US, "%d", count)
        badge.visibility = if (count > 0) View.VISIBLE else View.GONE
    }

    /**
     * Buka layar Akun (tab Akun). [filter] terisi saat dibuka
     * dari lonceng (decision inbox).
     */
    private fun openHub(filter: HubFilter? = null) {
        if (filter != null) hubFilter = filter
        showTab(DeckTab.ACCOUNTS)
    }

    /** Tutup layar Akun = kembali ke Chat. */
    private fun closeHub() {
        if (currentTab == DeckTab.ACCOUNTS) showTab(DeckTab.CHAT)
    }

    private fun hubChip(
        text: String,
        filter: HubFilter,
        count: Int
    ): Button = smallButton("$text $count") {
        hubFilter = filter
        // Pilihan chip eksplisit pengguna: awet restart (bukan filter
        // sementara dari lonceng keputusan).
        store.hubFilterRaw = filter.name
        refreshHub()
    }.apply {
        textSize = 13f
        minHeight = dp(48)
        setPadding(dp(9), dp(4), dp(9), dp(4))
        layoutParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { marginEnd = dp(5) }
        contentDescription = s(
            "Saring: $text, $count akun",
            "Filter: $text, $count accounts"
        )
    }

    /**
     * Layar Akun: judul+jumlah, search + chip nempel di atas
     * (tidak ikut scroll), daftar recycle bergrup PIN + A-Z
     * dengan fast-scroll, footer + Tambah akun + Tidurkan
     * idle nempel di bawah. Baris HANYA ultra-compact.
     */
    // Listener sentuh untuk swipe-refresh mengembalikan false (tidak
    // pernah mengonsumsi event), jadi aksesibilitas klik ListView tetap
    // utuh; lint hanya melihat adanya setOnTouchListener.
    /**
     * Akar tab Akun yang mendeteksi tarikan ke bawah di mana pun pada
     * halaman (bukan hanya di daftar) — pull-to-refresh tanpa dependency.
     */
    private inner class PullRefreshRoot(
        context: android.content.Context
    ) : LinearLayout(context) {
        var onPull: (() -> Unit)? = null
        var contentAtTop: () -> Boolean = {
            hubListView?.canScrollVertically(-1) != true
        }
        private val gate = PullRefreshGate(dp(80).toFloat())

        override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
            when (ev.actionMasked) {
                android.view.MotionEvent.ACTION_DOWN ->
                    gate.onDown(ev.rawY, contentAtTop())
                android.view.MotionEvent.ACTION_MOVE -> {
                    if (gate.onMove(ev.rawY)) onPull?.invoke()
                }
                android.view.MotionEvent.ACTION_UP,
                android.view.MotionEvent.ACTION_CANCEL -> gate.onEnd()
            }
            return super.dispatchTouchEvent(ev)
        }
    }

    @android.annotation.SuppressLint("ClickableViewAccessibility")
    private fun buildHubSheet(): LinearLayout {
        val content = PullRefreshRoot(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(canvas)
            setPadding(dp(16), dp(10), dp(16), dp(10))
            onPull = { probeAllAgentsNow() }
        }
        val titleRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        hubTitleText = label("", 24f, bold = true).apply {
            layoutParams = LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
            )
            isSingleLine = false
            ellipsize = null
        }
        titleRow.addView(hubTitleText)
        titleRow.addView(
            smallButton("⟳") { probeAllAgentsNow() }.apply {
                textSize = 19f
                gravity = Gravity.CENTER
                minWidth = dp(48)
                minHeight = dp(48)
                setTextColor(accent)
                background = roundedBg(fillControl, 24)
                contentDescription = s(
                    "Segarkan status akun", "Refresh account status"
                )
                hubRefreshButton = this
            }
        )
        hubSortButton = smallButton("") { hubSortDialog() }.apply {
            textSize = 13f
            minHeight = dp(48)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        titleRow.addView(hubSortButton)
        content.addView(titleRow)
        // Baris status penyegaran: memberi tahu kapan terakhir
        // disegarkan, dan menampilkan status saat sedang memprobe.
        hubPullStatus = label("", 12f, color = inkSecondary).apply {
            setPadding(0, dp(2), 0, 0)
            isSingleLine = true
            val prev = store.lastRefreshMs
            if (prev > 0) {
                val t = java.text.SimpleDateFormat(
                    "HH:mm", java.util.Locale.getDefault()
                ).format(java.util.Date(prev))
                text = s(
                    "Terakhir disegarkan $t",
                    "Last refreshed $t"
                )
            }
        }
        content.addView(hubPullStatus)
        multiProfileNote = label(
            s(
                "WebView di HP ini tidak mendukung profil " +
                    "terpisah, jadi hanya satu akun yang bisa " +
                    "dipakai dengan aman di sini.",
                "This phone's WebView does not support separate " +
                    "profiles, so only one account can be used " +
                    "safely here."
            ),
            13f, color = warning
        ).apply {
            setPadding(0, dp(4), 0, dp(4))
            visibility =
                if (multiProfileSupported) View.GONE else View.VISIBLE
        }
        content.addView(multiProfileNote)
        // Cari nama/email — nempel di atas, tidak ikut scroll.
        val search = EditText(this).apply {
            hint = s(
                "Cari nama atau email akun",
                "Search account name or email"
            )
            setText(hubQuery)
            setSelection(text.length)
            isSingleLine = true
            textSize = 15f
            setTextColor(ink)
            setHintTextColor(inkSecondary)
            background = roundedBg(fillControl, 10)
            minHeight = dp(48)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            inputType = android.text.InputType.TYPE_CLASS_TEXT
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(
                    s: CharSequence?, start: Int, count: Int,
                    after: Int
                ) = Unit

                override fun onTextChanged(
                    s: CharSequence?, start: Int, before: Int,
                    count: Int
                ) = Unit

                override fun afterTextChanged(s: Editable?) {
                    hubQuery = s?.toString().orEmpty()
                    refreshHub()
                }
            })
        }
        content.addView(search)
        // Chip filter — nempel di bawah search.
        hubChipsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(8), dp(12), dp(2))
        }
        content.addView(HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(hubChipsRow)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        })
        // Catatan decision inbox: hanya saat filter keputusan.
        hubInboxNote = label(
            s(
                "Kotak keputusan: ketuk akun untuk melompat ke " +
                    "halamannya. Persetujuan hanya bisa diklik di " +
                    "halaman Muse akun itu sendiri — tidak pernah " +
                    "dari sini.",
                "Decision inbox: tap an account to jump to its " +
                    "page. Approval can only be tapped on that " +
                    "Muse account page itself — never from here."
            ),
            13f, color = inkSecondary
        ).apply {
            background = roundedBg(fillControl, 10)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
            visibility = View.GONE
        }
        content.addView(hubInboxNote)
        // Daftar recycle bergrup PIN + A-Z: hanya baris
        // terlihat yang dirender, fast-scroll rel A-Z.
        val adapter = HubAdapter()
        hubAdapter = adapter
        val list = ListView(this).apply {
            setBackgroundColor(canvas)
            divider = ColorDrawable(hairline)
            dividerHeight = maxOf(1, dp(1) / 2)
            isFastScrollEnabled = false
            setFastScrollAlwaysVisible(false)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
            )
            hubActivityFooter = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(4), dp(14), dp(4), dp(10))
            }
            addFooterView(hubActivityFooter, null, false)
            this.adapter = adapter
            setOnItemClickListener { _, _, position, _ ->
                adapter.itemAt(position)?.let { switchAccount(it.id) }
            }
            setOnItemLongClickListener { _, _, position, _ ->
                val item = adapter.itemAt(position)
                    ?: return@setOnItemLongClickListener false
                accounts.firstOrNull { it.id == item.id }?.let {
                    togglePin(it)
                }
                true
            }
        }
        hubListView = list
        content.addView(list)
        hubEmptyText = label("", 15f, color = inkSecondary).apply {
            gravity = Gravity.CENTER
            setPadding(dp(20), dp(18), dp(20), dp(18))
            visibility = View.GONE
        }
        content.addView(hubEmptyText)
        // Footer nempel di bawah: + Tambah akun + Tidurkan
        // idle (akun tampil yang tidak bekerja/menunggu),
        // lalu Bangunkan tampil.
        val footerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(8), 0, 0)
        }
        val add = addAccountButton()
        addAccountBtn = add
        footerRow.addView(add)
        hubBulkSleepButton = smallButton("") {
            bulkSleepVisible()
        }.apply {
            textSize = 14f
            minHeight = dp(52)
            layoutParams = LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
            )
        }
        footerRow.addView(hubBulkSleepButton)
        content.addView(footerRow)
        hubBulkWakeButton = smallButton("") {
            bulkWakeVisible()
        }.apply {
            textSize = 14f
            minHeight = dp(48)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        content.addView(hubBulkWakeButton)
        return content
    }

    /** Segarkan isi layar Akun tanpa membangun ulang (scroll awet). */
    private fun refreshHub() {
        if (hubAdapter == null) return
        val all = hubAccounts()
        val summary = hubSummary(all)
        val visible = visibleHubAccounts()
        hubTitleText?.text = s(
            "Akun (${summary.total})",
            "Accounts (${summary.total})"
        )
        hubChipsRow?.let { row ->
            row.removeAllViews()
            val chips = listOf(
                Triple(
                    s("Semua", "All"), HubFilter.ALL, summary.total
                ),
                Triple(
                    s("Aktif", "Active"), HubFilter.AWAKE,
                    summary.awake
                ),
                Triple(
                    s("Tidur", "Sleeping"), HubFilter.SLEEPING,
                    summary.sleeping
                ),
                Triple(
                    s("Pin", "Pinned"), HubFilter.PINNED,
                    summary.pinned
                ),
                Triple(
                    s("Bekerja", "Working"), HubFilter.WORKING,
                    summary.working
                ),
                Triple(
                    s("Perlu keputusan", "Needs decision"),
                    HubFilter.NEEDS_DECISION, summary.needsDecision
                )
            )
            for ((text, filter, count) in chips) {
                val chip = hubChip(text, filter, count)
                val selected = hubFilter == filter
                chip.background = roundedBg(
                    if (selected) accent else fillControl, 10
                )
                chip.setTextColor(
                    // Hitam di atas aksen #2997ff = ~7:1 (putih hanya
                    // ~3:1, gagal AA untuk teks 13sp).
                    if (selected) Color.BLACK else ink
                )
                row.addView(chip)
            }
        }
        hubInboxNote?.visibility =
            if (hubFilter == HubFilter.NEEDS_DECISION) {
                View.VISIBLE
            } else {
                View.GONE
            }
        hubSortButton?.text = s(
            "Urut: ${hubSortLabel(hubSort)}",
            "Sort: ${hubSortLabel(hubSort)}"
        )
        val sleepPlan = bulkSleepPlan(visible)
        hubBulkSleepButton?.apply {
            text = s(
                "Tidurkan idle (${sleepPlan.sleepableIds.size})",
                "Sleep idle (${sleepPlan.sleepableIds.size})"
            )
            isEnabled = sleepPlan.sleepableIds.isNotEmpty()
            alpha = if (isEnabled) 1f else 0.4f
        }
        val wakeCount = bulkWakeIds(visible).size
        hubBulkWakeButton?.apply {
            text = s(
                "Bangunkan tampil ($wakeCount)",
                "Wake shown ($wakeCount)"
            )
            isEnabled = wakeCount > 0 && multiProfileSupported
            alpha = if (isEnabled) 1f else 0.4f
            visibility = if (wakeCount > 0) {
                View.VISIBLE
            } else {
                View.GONE
            }
        }
        hubAdapter?.submit(visible)
        // Fast-scroll A-Z hanya layak pada urutan nama + daftar
        // panjang; pada urutan lain hurufnya menyesatkan.
        val fastScroll =
            hubSort == HubSort.NAME_ASC && visible.size >= 15
        hubListView?.isFastScrollEnabled = fastScroll
        hubListView?.setFastScrollAlwaysVisible(fastScroll)
        // Rel fast-scroll di tepi kanan: sisakan ruang supaya
        // tidak menutup tombol menu … pada baris akun.
        hubListView?.clipToPadding = false
        hubListView?.setPadding(
            0, 0, if (fastScroll) dp(28) else 0, 0
        )
        hubEmptyText?.apply {
            visibility = if (visible.isEmpty()) {
                View.VISIBLE
            } else {
                View.GONE
            }
            text = when {
                hubFilter == HubFilter.NEEDS_DECISION &&
                    hubQuery.isBlank() -> s(
                    "Tidak ada akun yang menunggu keputusan. " +
                        "Semua aman.",
                    "No account is waiting for a decision. " +
                        "All clear."
                )
                hubQuery.isNotBlank() -> s(
                    "Tidak ada akun cocok dengan pencarian ini.",
                    "No account matches this search."
                )
                else -> s(
                    "Tidak ada akun pada saringan ini.",
                    "No accounts in this filter."
                )
            }
        }
        refreshActivityFooter()
    }

    private fun hubSortLabel(sort: HubSort): String = when (sort) {
        HubSort.MANUAL -> s("Susunan saya", "My order")
        HubSort.NAME_ASC -> s("Nama A–Z", "Name A–Z")
        HubSort.RECENT -> s("Terakhir aktif", "Recently active")
        HubSort.STATUS -> s("Status", "Status")
    }

    private fun hubSortDialog() {
        val sorts = HubSort.entries
        choiceDialog(
            title = s("Urutkan akun", "Sort accounts"),
            message = s(
                "Akun Pin selalu di atas pada semua urutan.",
                "Pinned accounts always stay on top."
            ),
            choices = sorts.map { sort ->
                hubSortLabel(sort) +
                    if (sort == hubSort) " ✓" else ""
            },
            negativeLabel = s("Batal", "Cancel")
        ) { which ->
            hubSort = sorts[which]
            store.hubSortRaw = hubSort.name
            refreshHub()
        }
    }

    /** Label status agent untuk baris hub; null = tidak ditampilkan. */
    private fun agentStatusLabel(status: AgentStatus): String? =
        when (status) {
            AgentStatus.WORKING -> s("Bekerja…", "Working…")
            AgentStatus.DONE -> s(
                "Selesai — belum dilihat", "Done — not seen yet"
            )
            AgentStatus.STUCK_SUSPECTED -> s(
                "Diduga macet", "May be stuck"
            )
            AgentStatus.WAITING_APPROVAL -> s(
                "Menunggu persetujuanmu", "Waiting for your approval"
            )
            AgentStatus.IDLE, AgentStatus.UNKNOWN,
            AgentStatus.SLEEPING -> null
        }

    private fun radarDotColor(status: AgentStatus): Int =
        when (status) {
            AgentStatus.WORKING -> accent
            AgentStatus.DONE -> success
            AgentStatus.STUCK_SUSPECTED -> warning
            AgentStatus.WAITING_APPROVAL -> danger
            AgentStatus.IDLE, AgentStatus.UNKNOWN ->
                Color.argb(90, 120, 120, 128)
            AgentStatus.SLEEPING -> Color.argb(64, 120, 120, 128)
        }

    /**
     * Adapter daftar Akun dengan recycle baris (ListView +
     * ViewHolder) dan header grup PIN/A-Z: 50+ akun hanya
     * merender baris yang terlihat. Fast-scroll A-Z bawaan
     * ListView lewat SectionIndexer. Baris HANYA ultra-compact
     * (tanpa mode lain), target sentuh tetap >= 44dp.
     */
    private inner class HubAdapter :
        BaseAdapter(), SectionIndexer {
        private var rows: List<HubRow> = emptyList()
        private var sections: List<Pair<String, Int>> = emptyList()

        fun submit(next: List<HubAccount>) {
            rows = hubRows(next)
            sections = hubRowSections(rows)
            notifyDataSetChanged()
        }

        fun itemAt(position: Int): HubAccount? =
            (rows.getOrNull(position) as? HubRow.AccountRow)?.account

        override fun getCount(): Int = rows.size

        override fun getItem(position: Int): HubRow = rows[position]

        override fun getItemId(position: Int): Long =
            when (val row = rows[position]) {
                is HubRow.Header -> ("header:" + row.label + position)
                    .hashCode().toLong()
                is HubRow.AccountRow -> row.account.id.hashCode().toLong()
            }

        override fun hasStableIds(): Boolean = true

        override fun getViewTypeCount(): Int = 2

        override fun getItemViewType(position: Int): Int =
            if (rows[position] is HubRow.Header) 0 else 1

        override fun isEnabled(position: Int): Boolean =
            rows[position] is HubRow.AccountRow

        override fun areAllItemsEnabled(): Boolean = false

        override fun getSections(): Array<String> =
            sections.map { it.first }.toTypedArray()

        override fun getPositionForSection(section: Int): Int =
            sections.getOrNull(section)?.second ?: 0

        override fun getSectionForPosition(position: Int): Int {
            var result = 0
            sections.forEachIndexed { index, (_, first) ->
                if (position >= first) result = index
            }
            return result
        }

        private inner class Holder(
            val inner: LinearLayout,
            val dot: TextView,
            val avatar: TextView,
            val name: TextView,
            val status: TextView,
            val country: TextView,
            val aaBox: FrameLayout,
            val aa: TextView,
            val switch: SwitchCompat,
            val menu: Button
        )

        override fun getView(
            position: Int,
            convertView: View?,
            parent: ViewGroup
        ): View = when (val row = rows[position]) {
            is HubRow.Header -> {
                val header = (convertView as? TextView) ?: label(
                    "", 12f, bold = true, color = inkSecondary
                ).apply {
                    setPadding(dp(8), dp(12), dp(8), dp(2))
                    isSingleLine = true
                }
                header.text = if (row.label == "PIN") {
                    "★ PIN"
                } else {
                    row.label
                }
                header.contentDescription = if (row.label == "PIN") {
                    s("Grup akun pin", "Pinned accounts group")
                } else {
                    s(
                        "Grup huruf ${row.label}",
                        "Letter group ${row.label}"
                    )
                }
                header
            }
            is HubRow.AccountRow -> accountView(
                row.account, convertView
            )
        }

        private fun accountView(
            item: HubAccount,
            convertView: View?
        ): View {
            val holder: Holder
            val row: FrameLayout
            if (convertView == null) {
                val dot = label("", 10f).apply {
                    layoutParams = LinearLayout.LayoutParams(
                        dp(8), dp(8)
                    ).apply { marginEnd = dp(8) }
                }
                val avatar = label(
                    "", 13f, bold = true, color = Color.WHITE
                ).apply {
                    gravity = Gravity.CENTER
                    layoutParams = LinearLayout.LayoutParams(
                        dp(30), dp(30)
                    )
                }
                val name = label("", 15f)
                val status = label("", 12f, color = inkSecondary)
                val main = LinearLayout(this@MainActivity).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(
                        0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
                    ).apply { marginStart = dp(10) }
                    addView(name)
                    addView(status)
                }
                // Kode negara rute global (satu rute untuk
                // semua akun), mis. SG.
                val country = label(
                    "", 11f, bold = true, color = inkSecondary
                ).apply {
                    gravity = Gravity.CENTER
                    background = roundedBg(fillControl, 8)
                    setPadding(dp(5), dp(2), dp(5), dp(2))
                    minWidth = dp(30)
                }
                val switch = SwitchCompat(this@MainActivity).apply {
                    showText = false
                    thumbTintList =
                        android.content.res.ColorStateList
                            .valueOf(Color.WHITE)
                    trackTintList =
                        android.content.res.ColorStateList(
                            arrayOf(
                                intArrayOf(
                                    android.R.attr.state_checked
                                ),
                                intArrayOf()
                            ),
                            intArrayOf(
                                Color.parseColor("#34c759"),
                                Color.argb(82, 120, 120, 128)
                            )
                        )
                }
                // Chip AA: status auto-approve per profil; kotak sentuh
                // 48dp, pil visual 30dp supaya sejajar badge negara.
                val aa = label("AA", 10f, bold = true).apply {
                    gravity = Gravity.CENTER
                    setPadding(dp(6), dp(2), dp(6), dp(2))
                    layoutParams = FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        Gravity.CENTER
                    )
                }
                val aaBox = FrameLayout(this@MainActivity).apply {
                    minimumWidth = dp(40)
                    minimumHeight = dp(48)
                    isClickable = true
                    isFocusable = true
                    visibility = View.GONE
                    addView(aa)
                }
                val menu = smallButton("…").apply {
                    textSize = 20f
                    background = roundedBg(Color.TRANSPARENT, 10)
                    setPadding(dp(4), dp(2), dp(4), dp(2))
                }
                val inner = LinearLayout(this@MainActivity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(dp(8), dp(3), dp(2), dp(3))
                    addView(dot)
                    addView(avatar)
                    addView(main)
                    addView(country)
                    addView(aaBox)
                    addView(switch)
                    addView(menu)
                }
                row = FrameLayout(this@MainActivity).apply {
                    setPadding(dp(2), dp(1), dp(2), dp(1))
                    addView(
                        inner,
                        FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        )
                    )
                }
                holder = Holder(
                    inner, dot, avatar, name, status, country,
                    aaBox, aa, switch, menu
                )
                row.tag = holder
            } else {
                row = convertView as FrameLayout
                holder = row.tag as Holder
            }
            bindHolder(holder, item)
            return row
        }

        private fun bindHolder(holder: Holder, item: HubAccount) {
            val selected = item.id == activeAccountId
            val account = accounts.firstOrNull { it.id == item.id }
            holder.inner.background = roundedBg(
                if (selected) {
                    // Turunan token aksen, bukan warna hardcoded.
                    Color.argb(
                        31, Color.red(accent), Color.green(accent), Color.blue(accent)
                    )
                } else {
                    Color.TRANSPARENT
                },
                10
            )
            // Ultra-compact, target sentuh tetap >= 44dp.
            holder.inner.minimumHeight = dp(48)
            holder.dot.background = roundedBg(
                radarDotColor(item.agentStatus), 980
            )
            holder.dot.contentDescription =
                agentStatusLabel(item.agentStatus)
            holder.avatar.text =
                item.name.trim().firstOrNull()?.uppercase() ?: "A"
            holder.avatar.setTextColor(Color.WHITE)
            holder.avatar.background = roundedBg(
                avatarColor(item.id), 980
            )
            holder.avatar.alpha = if (item.sleeping) 0.45f else 1f
            holder.name.text = if (item.pinned) {
                String.format(Locale.US, "★ %s", item.name)
            } else {
                item.name
            }
            holder.name.setTypeface(
                holder.name.typeface,
                if (selected) Typeface.BOLD else Typeface.NORMAL
            )
            holder.name.setTextColor(ink)
            // Satu baris: nama penuh ada di menu akun +
            // contentDescription baris.
            holder.name.isSingleLine = true
            holder.name.maxLines = 1
            holder.name.ellipsize =
                android.text.TextUtils.TruncateAt.END
            val agentLabel = agentStatusLabel(item.agentStatus)
            holder.status.text = buildString {
                if (agentLabel != null) {
                    append(agentLabel)
                    append(" · ")
                }
                append(
                    if (item.sleeping) {
                        s("Tidur (hemat RAM)", "Sleeping (saving RAM)")
                    } else {
                        sessionStatusLabel(
                            item.sessionStatus, uiLang
                        )
                    }
                )
                append(" · ")
                append(
                    relativeTimeShort(
                        item.lastActiveMs,
                        System.currentTimeMillis(), uiLang
                    )
                )
            }
            holder.status.isSingleLine = true
            holder.status.maxLines = 1
            holder.status.ellipsize =
                android.text.TextUtils.TruncateAt.END
            val eff = currentEffectiveIsolation()
            val code = countryCodeForRoute(
                eff.timeZone, eff.language
            )
            holder.country.text = code ?: "—"
            holder.country.contentDescription = if (code != null) {
                s(
                    "Kode negara rute: $code",
                    "Route country code: $code"
                )
            } else {
                s(
                    "Kode negara rute tidak diketahui",
                    "Route country code unknown"
                )
            }
            val on = !item.sleeping
            // Lepas listener sebelum bind: baris recycle tidak
            // boleh menembakkan tidur/bangun akun sebelumnya.
            holder.switch.setOnCheckedChangeListener(null)
            holder.switch.isChecked = on
            holder.switch.minHeight = dp(48)
            holder.switch.minWidth = dp(52)
            holder.switch.contentDescription = if (on) {
                s(
                    "Akun bangun. Matikan (Off) untuk " +
                        "menidurkannya dan hemat RAM; login " +
                        "tetap tersimpan.",
                    "Account is awake. Turn Off to sleep it " +
                        "and save RAM; the login stays saved."
                )
            } else {
                s(
                    "Akun tidur untuk hemat RAM. Nyalakan " +
                        "(On) untuk membangunkannya; tanpa " +
                        "login ulang.",
                    "Account is sleeping to save RAM. Turn " +
                        "On to wake it; no sign-in again."
                )
            }
            holder.switch.setOnCheckedChangeListener { _, checked ->
                val target = accounts.firstOrNull {
                    it.id == item.id
                } ?: return@setOnCheckedChangeListener
                if (checked) wakeAccount(target)
                else sleepAccount(target)
            }
            // Chip AA per profil: tampil hanya saat master nyala;
            // ketuk untuk menyalakan/mematikan akun ini saja.
            val aaOn = autoApproveEnabled && item.id !in autoApproveOffAccounts
            if (autoApproveEnabled) {
                holder.aaBox.visibility = View.VISIBLE
                holder.aa.setTextColor(if (aaOn) accent else inkSecondary)
                holder.aa.background = roundedBg(
                    if (aaOn) {
                        Color.argb(
                            38, Color.red(accent), Color.green(accent), Color.blue(accent)
                        )
                    } else {
                        fillControl
                    },
                    8
                )
                holder.aa.alpha = if (aaOn) 1f else 0.55f
                holder.aaBox.contentDescription = if (aaOn) {
                    s(
                        "Auto-approve NYALA untuk ${item.name}. Ketuk untuk mematikan.",
                        "Auto-approve ON for ${item.name}. Tap to turn off."
                    )
                } else {
                    s(
                        "Auto-approve MATI untuk ${item.name}. Ketuk untuk menyalakan.",
                        "Auto-approve OFF for ${item.name}. Tap to turn on."
                    )
                }
                holder.aaBox.setOnClickListener {
                    val target = accounts.firstOrNull { it.id == item.id }
                        ?: return@setOnClickListener
                    toggleAutoApproveForAccount(target)
                }
            } else {
                holder.aaBox.visibility = View.GONE
                holder.aaBox.setOnClickListener(null)
            }
            holder.menu.minWidth = dp(48)
            holder.menu.minimumWidth = dp(48)
            holder.menu.minHeight = dp(48)
            holder.menu.contentDescription = s(
                "Menu akun ${item.name}",
                "Account menu for ${item.name}"
            )
            holder.menu.setOnClickListener {
                account?.let { accountMenuDialog(it) }
            }
            // Ketuk baris = pindah akun. Listener eksplisit di
            // inner: anak clickable (switch/menu) tidak boleh
            // menelan ketukan nama/avatar.
            holder.inner.setOnClickListener { switchAccount(item.id) }
            holder.inner.contentDescription = buildString {
                append(item.name)
                if (item.pinned) {
                    append(s(", di-pin", ", pinned"))
                }
                agentLabel?.let { append(", $it") }
                append(
                    if (item.sleeping) {
                        s(", tidur", ", sleeping")
                    } else {
                        s(", bangun", ", awake")
                    }
                )
            }
        }
    }

    /** Pin/unpin: pin selalu di atas daftar hub. */
    private fun togglePin(account: Account) {
        account.pinned = !account.pinned
        saveAccounts()
        renderAccounts()
        toast(
            if (account.pinned) {
                s(
                    "Akun ${account.name} di-pin di atas.",
                    "Account ${account.name} pinned on top."
                )
            } else {
                s(
                    "Pin akun ${account.name} dilepas.",
                    "Account ${account.name} unpinned."
                )
            }
        )
    }

    private fun recordActivity(
        kind: ActivityKind,
        account: Account,
        count: Int = 1
    ) {
        activityLog = appendActivity(
            activityLog,
            ActivityEntry(
                atMs = System.currentTimeMillis(),
                accountId = account.id,
                accountName = account.name,
                kind = kind,
                count = count
            )
        )
        store.saveActivityLog(activityLog)
        refreshActivityFooter()
    }

    private fun activityKindLabel(entry: ActivityEntry): String =
        when (entry.kind) {
            ActivityKind.DONE -> s("selesai", "finished")
            ActivityKind.WAITING_APPROVAL -> s(
                "menunggu persetujuan", "waiting for approval"
            )
            ActivityKind.AUTO_APPROVED -> s(
                "disetujui otomatis", "auto-approved"
            )
            ActivityKind.STUCK_SUSPECTED -> s(
                "diduga macet", "may be stuck"
            )
            ActivityKind.SLEPT -> s("ditidurkan", "slept")
            ActivityKind.WOKEN -> s("dibangunkan", "woken")
            ActivityKind.BULK_SLEPT -> s(
                "${entry.count} akun ditidurkan",
                "${entry.count} accounts slept"
            )
            ActivityKind.BULK_WOKEN -> s(
                "${entry.count} akun dibangunkan",
                "${entry.count} accounts woken"
            )
        }

    /** Log aktivitas ringkas di kaki daftar hub (maks 8 baris). */
    private fun refreshActivityFooter() {
        val footer = hubActivityFooter ?: return
        footer.removeAllViews()
        if (activityLog.isEmpty()) return
        footer.addView(
            label(
                s("Aktivitas terakhir", "Recent activity"),
                13f, bold = true, color = inkSecondary
            ).apply { setPadding(0, 0, 0, dp(4)) }
        )
        val now = System.currentTimeMillis()
        for (entry in activityLog.take(8)) {
            val bulk = entry.kind == ActivityKind.BULK_SLEPT ||
                entry.kind == ActivityKind.BULK_WOKEN
            footer.addView(
                label(
                    (if (bulk) {
                        activityKindLabel(entry)
                    } else {
                        "${entry.accountName} — " +
                            activityKindLabel(entry)
                    }) + " · " + relativeTimeShort(
                        entry.atMs, now, uiLang
                    ),
                    13f, color = inkSecondary
                ).apply {
                    setPadding(0, dp(2), 0, dp(2))
                    isSingleLine = false
                    ellipsize = null
                }
            )
        }
    }

    /**
     * Tidur massal akun yang tampil. Akun yang agent-nya
     * bekerja / menunggu persetujuan dilewati dan dilaporkan —
     * tombol massal tidak boleh membunuh pekerjaan/keputusan.
     */
    private fun bulkSleepVisible() {
        val plan = bulkSleepPlan(visibleHubAccounts())
        if (plan.sleepableIds.isEmpty()) return
        val skipped = plan.skippedBusyIds.size
        AlertDialog.Builder(this)
            .setTitle(
                s(
                    "Tidurkan ${plan.sleepableIds.size} akun?",
                    "Sleep ${plan.sleepableIds.size} accounts?"
                )
            )
            .setMessage(
                s(
                    "WebView akun-akun yang tampil dimatikan " +
                        "hemat RAM; sesi login tetap tersimpan." +
                        if (skipped > 0) {
                            " $skipped akun yang sedang bekerja / " +
                                "menunggu persetujuan dilewati."
                        } else {
                            ""
                        },
                    "The shown accounts' WebViews turn off to " +
                        "save RAM; logins stay saved." +
                        if (skipped > 0) {
                            " $skipped working / waiting accounts " +
                                "are skipped."
                        } else {
                            ""
                        }
                )
            )
            .setPositiveButton(s("Tidurkan", "Sleep")) { _, _ ->
                var slept = 0
                for (id in plan.sleepableIds) {
                    val account = accounts.firstOrNull {
                        it.id == id
                    } ?: continue
                    if (sleepAccountInternal(account)) slept++
                }
                accounts.firstOrNull {
                    it.id == activeAccountId
                }?.let { active ->
                    if (active.sleeping) {
                        val next = accounts.firstOrNull {
                            !it.sleeping
                        }
                        if (next != null) {
                            activeAccountId = next.id
                            store.activeAccountId = next.id
                            touchAccount(next.id, null)
                            showAccount(
                                next.id, loadHome = !vpnState.blocked
                            )
                        } else {
                            showAccount(active.id, loadHome = false)
                        }
                    }
                }
                if (slept > 0) {
                    accounts.firstOrNull()?.let {
                        recordActivity(
                            ActivityKind.BULK_SLEPT, it, slept
                        )
                    }
                }
                renderAccounts()
                toast(
                    s(
                        "$slept akun ditidurkan." +
                            if (skipped > 0) {
                                " $skipped dilewati (sedang " +
                                    "bekerja/menunggu)."
                            } else {
                                ""
                            },
                        "$slept accounts slept." +
                            if (skipped > 0) {
                                " $skipped skipped (working/" +
                                    "waiting)."
                            } else {
                                ""
                            }
                    )
                )
            }
            .setNegativeButton(s("Batal", "Cancel"), null)
            .show()
    }

    /**
     * Bangun massal akun tidur yang tampil. Konfirmasi selalu:
     * tiap akun bangun = satu WebView hidup (RAM). Tidak
     * berpindah akun aktif.
     */
    private fun bulkWakeVisible() {
        val ids = bulkWakeIds(visibleHubAccounts())
        if (ids.isEmpty() || !multiProfileSupported) return
        AlertDialog.Builder(this)
            .setTitle(
                s(
                    "Bangunkan ${ids.size} akun?",
                    "Wake ${ids.size} accounts?"
                )
            )
            .setMessage(
                s(
                    "Tiap akun bangun memakai RAM untuk WebView-" +
                        "nya. Membangunkan banyak akun sekaligus " +
                        "bisa membuat HP lambat. Akun aktif tidak " +
                        "berpindah.",
                    "Each awake account uses RAM for its WebView. " +
                        "Waking many at once can slow the phone. " +
                        "The active account does not change."
                )
            )
            .setPositiveButton(s("Bangunkan", "Wake")) { _, _ ->
                var woken = 0
                for (id in ids) {
                    val account = accounts.firstOrNull {
                        it.id == id
                    } ?: continue
                    if (wakeAccountInternal(account)) woken++
                }
                val active = accounts.firstOrNull {
                    it.id == activeAccountId
                }
                if (active != null && !active.sleeping &&
                    webViews[active.id]?.parent == null &&
                    sleepingPlaceholder != null
                ) {
                    showAccount(
                        active.id, loadHome = !vpnState.blocked
                    )
                }
                if (woken > 0) {
                    accounts.firstOrNull()?.let {
                        recordActivity(
                            ActivityKind.BULK_WOKEN, it, woken
                        )
                    }
                }
                renderAccounts()
                toast(
                    s(
                        "$woken akun dibangunkan.",
                        "$woken accounts woken."
                    )
                )
            }
            .setNegativeButton(s("Batal", "Cancel"), null)
            .show()
    }

    // ---------------- Radar status agent ----------------

    /**
     * Probe berkala halaman akun bangun (round-robin maks 8 per
     * putaran supaya 50 akun bangun tidak menembak JS serentak).
     * Hanya saat aplikasi di depan + tidak fail-closed: halaman
     * yang diblokir VPN tidak boleh dibaca/diklaim apa-apa.
     */
    private val agentProbeRunnable = object : Runnable {
        override fun run() {
            if (!mainUiStarted) return
            if (activityResumed && !vpnState.blocked) {
                val awake = accounts.filter {
                    !it.sleeping && webViews[it.id] != null
                }
                if (awake.isNotEmpty()) {
                    val batch = minOf(8, awake.size)
                    repeat(batch) {
                        val account = awake[
                            agentProbeCursor % awake.size
                        ]
                        agentProbeCursor++
                        webViews[account.id]?.let { web ->
                            probeAgentStatus(web, account.id)
                        }
                    }
                }
            }
            mainHandler.postDelayed(this, AGENT_PROBE_MS)
        }
    }

    /**
     * Baca sinyal agent dari halaman akun itu sendiri: boolean
     * tombol Stop, pasangan Allow/Deny, kotak chat, + panjang
     * teks halaman sebagai angka kemajuan. Isi chat tidak
     * pernah keluar dari halaman.
     */
    /**
     * Probe status semua akun bangun sekarang juga (tombol ⟳ di hub).
     * Dipakai saat badge "menunggu persetujuan" terlanjur stuck
     * setelah kartu approval-nya disetujui.
     */
    private fun probeAllAgentsNow() {
        if (vpnState.blocked) {
            toast(
                s(
                    "VPN masih diblokir; status tidak bisa dicek.",
                    "VPN is still blocked; status cannot be checked."
                )
            )
            return
        }
        if (hubRefreshRunning) return
        hubRefreshRunning = true
        val token = ++hubRefreshSeq
        hubPullStatus?.text = s("Menyegarkan…", "Refreshing…")
        hubRefreshButton?.let { btn ->
            btn.animate().cancel()
            btn.rotation = 0f
            btn.animate()
                .rotation(360f)
                .setDuration(700)
                .start()
        }
        var probed = 0
        var finished = 0
        for (account in accounts) {
            if (account.sleeping) continue
            val web = webViews[account.id] ?: continue
            probed++
            probeAgentStatus(web, account.id) {
                finished++
                if (token == hubRefreshSeq) {
                    hubPullStatus?.text = s(
                        "Menyegarkan… $finished/$probed",
                        "Refreshing… $finished/$probed"
                    )
                }
                if (finished >= probed) finishHubRefresh(token, probed)
            }
        }
        if (probed == 0) {
            finishHubRefresh(token, 0)
            return
        }
        // Jaring pengaman: callback WebView bisa tidak pernah datang
        // (halaman hancur/ditutup). Jangan biarkan status menggantung.
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            if (token == hubRefreshSeq && hubRefreshRunning) {
                finishHubRefresh(token, probed)
            }
        }, 4000)
    }

    /** Selesaikan satu putaran refresh (idempoten per token). */
    private fun finishHubRefresh(token: Long, probed: Int) {
        if (token != hubRefreshSeq || !hubRefreshRunning) return
        hubRefreshRunning = false
        hubRefreshButton?.animate()?.cancel()
        hubRefreshButton?.rotation = 0f
        val now = System.currentTimeMillis()
        store.lastRefreshMs = now
        val stamp = java.text.SimpleDateFormat(
            "HH:mm", java.util.Locale.getDefault()
        ).format(java.util.Date(now))
        hubPullStatus?.text = s(
            "Terakhir disegarkan $stamp · $probed akun",
            "Last refreshed $stamp · $probed accounts"
        )
        updateBellBadge()
        refreshHub()
        toast(
            s(
                "$probed akun diprobe ulang.",
                "$probed accounts re-probed."
            )
        )
    }

    private fun probeAgentStatus(
        web: WebView,
        accountId: String,
        onFinished: (() -> Unit)? = null
    ) {
        if (vpnState.blocked) {
            onFinished?.invoke()
            return
        }
        val host = web.url?.let { Uri.parse(it).host }
        if (host == null || !isInAppHost(host)) {
            onFinished?.invoke()
            return
        }
        val script = """
            (function(){try{
              var stop=false,allow=false,deny=false,waiting=false;
              var els=document.querySelectorAll(
                'button,[role="button"]');
              for(var i=0;i<els.length&&i<300;i++){
                var el=els[i];
                if(el.offsetParent===null&&
                   el.getClientRects().length===0)continue;
                var tx=((el.innerText||el.textContent||'')+' '+
                  (el.getAttribute('aria-label')||''))
                  .trim().toLowerCase();
                if(tx==='stop'||tx==='stop generating'||
                   tx==='berhenti'||tx==='hentikan'||
                   tx.indexOf('stop generating')>=0||
                   tx.indexOf('stop response')>=0)stop=true;
                if(tx==='allow'||tx==='allow once'||
                   tx==='always allow'||tx==='approve'||
                   tx==='izinkan'||tx==='setujui')allow=true;
                if(tx==='deny'||tx==='reject'||tx==='tolak'||
                   tx==='decline')deny=true;
              }
              if(!allow||!deny){
                // Hanya teks dekat composer (ekor halaman): riwayat
                // approval lama yang masih memuat frasa ini tidak boleh
                // membuat badge "menunggu persetujuan" stuck selamanya.
                var full=(document.body&&
                  document.body.innerText||'').toLowerCase();
                var body=full.slice(-1500);
                waiting=body.indexOf('waiting for approval')>=0||
                  body.indexOf('menunggu persetujuan')>=0;
              }
              var composer=!!document.querySelector(
                'textarea,[contenteditable="true"]');
              var len=document.body?
                (document.body.innerText||'').length:0;
              return [stop?1:0,((allow&&deny)||waiting)?1:0,
                composer?1:0,len].join(',');
            }catch(e){return ''}})()
        """.trimIndent()
        web.evaluateJavascript(script) { raw ->
          try {
            val parts = raw?.trim('"')?.split(",")
                ?: return@evaluateJavascript
            if (parts.size != 4) return@evaluateJavascript
            val account = accounts.firstOrNull { it.id == accountId }
                ?: return@evaluateJavascript
            if (account.sleeping) return@evaluateJavascript
            val statusBefore = agentTracker.statusFor(
                accountId, false
            )
            val event = agentTracker.onProbe(
                accountId,
                AgentSignals(
                    hasStopButton = parts[0] == "1",
                    hasApprovalPrompt = parts[1] == "1",
                    hasComposer = parts[2] == "1",
                    pageTextLength = parts[3].toIntOrNull() ?: 0
                ),
                System.currentTimeMillis()
            )
            if (event != null) handleAgentEvent(account, event)
            updateBellBadge()
            // Refresh hub hanya bila status benar-benar berubah:
            // probe 15 detik tidak boleh membangun ulang chip/
            // baris di bawah jari pengguna tanpa sebab.
            if (currentTab == DeckTab.ACCOUNTS &&
                (event != null ||
                    agentTracker.statusFor(accountId, false) !=
                    statusBefore)
            ) {
                refreshHub()
            }
          } finally {
            onFinished?.invoke()
          }
        }
    }

    // ---------------- Auto-approve (opt-in) ----------------

    /**
     * Scan berkala WebView akun yang bangun saat auto-approve nyala.
     * Tidak digantung pada activityResumed: inti fiturnya justru
     * menangani persetujuan saat pengguna tidak menatap layar. Tetap
     * berhenti saat VPN fail-closed, karena halaman yang diblokir
     * tidak boleh dibaca atau diklaim apa-apa.
     */
    private val autoApproveRunnable = object : Runnable {
        override fun run() {
            if (!mainUiStarted) return
            if (autoApproveEnabled && !vpnState.blocked) {
                val awake = accounts.filter {
                    !it.sleeping && webViews[it.id] != null
                }
                if (awake.isNotEmpty()) {
                    // Pass prioritas: akun yang radar-nya menunggu
                    // persetujuan discan setiap tick.
                    val waiting = awake.filter {
                        agentTracker.statusFor(it.id, false) ==
                            AgentStatus.WAITING_APPROVAL
                    }
                    waiting.take(2).forEach { account ->
                        if (autoApproveAllowed(account.id)) {
                            webViews[account.id]?.let { web ->
                                scanForApproval(web, account)
                            }
                        }
                    }
                    // Sisanya round-robin dengan throttle: scan DOM
                    // penuh tiap 5 detik untuk semua akun membuang
                    // baterai tanpa manfaat.
                    val waitingIds = waiting.map { it.id }.toSet()
                    val rest = awake.filter { it.id !in waitingIds }
                    if (rest.isNotEmpty()) {
                        repeat(minOf(2, rest.size)) {
                            val account = rest[
                                autoApproveCursor % rest.size
                            ]
                            autoApproveCursor++
                            val now = System.currentTimeMillis()
                            // Adaptif: akun yang agent-nya sedang bekerja
                            // discan lebih rapat; akun idle/done lebih
                            // jarang supaya baterai tidak habis untuk
                            // DOM scan yang sama-sama tidak berubah.
                            val gap = if (
                                agentTracker.statusFor(account.id, false) ==
                                AgentStatus.WORKING
                            ) {
                                AUTO_APPROVE_ACTIVE_MS
                            } else {
                                AUTO_APPROVE_IDLE_MS
                            }
                            val cold = now -
                                (lastAutoApproveScanMs[account.id] ?: 0L) >= gap
                            if (cold && autoApproveAllowed(account.id)) {
                                lastAutoApproveScanMs[account.id] = now
                                webViews[account.id]?.let { web ->
                                    scanForApproval(web, account)
                                }
                            }
                        }
                    }
                }
            }
            mainHandler.postDelayed(this, AUTO_APPROVE_MS)
        }
    }

    /**
     * Masih boleh approval otomatis untuk akun ini? Jendela bergulir
     * satu jam: event yang lebih tua dipangkas, jadi fitur menyala lagi
     * sendiri tanpa restart atau reload.
     */
    /**
     * Auto-approve boleh jalan untuk akun ini? Master di Setelan harus
     * nyala DAN profil akun ini tidak dimatikan lewat menu ⋮ di Chat,
     * lalu jendela bergulir satu jam masih punya kuota.
     */
    private fun autoApproveAllowed(accountId: String): Boolean =
        AutoApprove.allowedFor(
            autoApproveEnabled, autoApproveOffAccounts, accountId
        ) && (autoApproveWindows[accountId]?.allowed(System.currentTimeMillis())
            ?: true)

    private fun parseAutoApproveOff(raw: String?): Set<String> =
        AutoApprove.parseOffAccounts(raw)

    private fun saveAutoApproveOff() {
        store.autoApproveOffRaw = autoApproveOffAccounts.joinToString(",")
    }

    /** Baca hasil JSON scanScript (fallback: angka lama). */
    private fun parseAutoApprovePayload(raw: String?): org.json.JSONObject? {
        if (raw.isNullOrBlank()) return null
        val text = try {
            org.json.JSONTokener(raw).nextValue() as? String
        } catch (e: Exception) {
            null
        }
        val json = text ?: raw
        return try {
            org.json.JSONObject(json)
        } catch (e: Exception) {
            null
        }
    }

    /** Kartu baru saja dibuka script: pindai lagi cepat (maks 3×). */
    private fun retryScanAfterCardOpen(web: WebView, account: Account) {
        val tries = autoApproveOpenedRetries[account.id] ?: 0
        if (tries >= 3) return
        autoApproveOpenedRetries[account.id] = tries + 1
        mainHandler.postDelayed({
            if (vpnState.blocked) return@postDelayed
            if (!autoApproveAllowed(account.id)) return@postDelayed
            if (accounts.none { it.id == account.id }) return@postDelayed
            scanForApproval(web, account)
        }, 1200L)
    }

    /** Ringkasan kartu terakhir yang ditangani otomatis (untuk dialog). */
    private fun autoApproveLastSummary(): String {
        val raw = store.autoApproveLastRaw ?: return ""
        val parts = raw.split("|", limit = 4)
        if (parts.size < 4) return ""
        val ts = parts[3].toLongOrNull() ?: return ""
        val time = java.text.SimpleDateFormat(
            "HH:mm", java.util.Locale.US
        ).format(java.util.Date(ts))
        val kind = when (parts[1]) {
            "all" -> s("Always allow", "Always allow")
            "once" -> s("Allow once", "Allow once")
            else -> parts[1]
        }
        val label = parts[2].take(48)
        return s(
            "Terakhir: ${parts[0]} · $kind · $label · $time",
            "Last: ${parts[0]} · $kind · $label · $time"
        )
    }

    /**
     * Salin HTML kartu approval yang ada di WebView aktif supaya bentuk
     * kartu yang belum dikenali bisa didiagnosis tanpa screenshot manual.
     */
    private fun copyApprovalCardHtml() {
        val web = activeWebView() ?: webViews.values.firstOrNull()
        if (web == null) {
            toast(s("Tidak ada WebView akun.", "No account WebView."))
            return
        }
        val js = """(function(){try{
          var sels=['[data-testid="hatch-inline-approval-card"]','[data-hatch-approval-surface]','[data-testid="hatch-status-panel-sliding-surface"]','[aria-label*="pproval" i]'];
          var out=[];
          for(var i=0;i<sels.length;i++){
            var e=document.querySelector(sels[i]);
            if(e)out.push('/* '+sels[i]+' */\\n'+e.outerHTML.slice(0,3000));
          }
          return out.join('\\n\\n')||'(tidak ada elemen approval di halaman)';
        }catch(e){return 'ERR '+e}})()"""
        web.evaluateJavascript(js) { raw ->
            val text = try {
                org.json.JSONTokener(raw).nextValue() as? String ?: raw
            } catch (e: Exception) {
                raw
            }
            AlertDialog.Builder(this)
                .setTitle(s("HTML kartu approval", "Approval card HTML"))
                .setMessage(text)
                .setPositiveButton(s("Salin", "Copy")) { _, _ ->
                    val cm = getSystemService(CLIPBOARD_SERVICE) as
                        android.content.ClipboardManager
                    cm.setPrimaryClip(
                        android.content.ClipData.newPlainText(
                            "musedeck-approval-card", text
                        )
                    )
                    toast(s("Disalin ke papan klip.", "Copied to clipboard."))
                }
                .setNegativeButton(s("Tutup", "Close"), null)
                .show()
        }
    }

    /** Toggle auto-approve khusus akun aktif (menu ⋮ di Chat). */
    private fun toggleAutoApproveForActiveAccount() {
        val account = accounts.firstOrNull { it.id == activeAccountId }
        if (account == null) {
            toast(s("Tidak ada akun aktif.", "No active account."))
            return
        }
        toggleAutoApproveForAccount(account)
    }

    /** Balik flag auto-approve satu akun (dipakai Chat ⋮ dan chip AA di hub). */
    private fun toggleAutoApproveForAccount(account: Account) {
        if (!autoApproveEnabled) {
            toast(
                s(
                    "Auto-approve master mati. Nyalakan dulu di Setelan.",
                    "Auto-approve master is off. Turn it on in Settings first."
                )
            )
            return
        }
        val nowOn = if (autoApproveOffAccounts.remove(account.id)) {
            true
        } else {
            autoApproveOffAccounts.add(account.id)
            false
        }
        saveAutoApproveOff()
        toast(
            if (nowOn) {
                s(
                    "Auto-approve NYALA untuk ${account.name}",
                    "Auto-approve ON for ${account.name}"
                )
            } else {
                s(
                    "Auto-approve MATI untuk ${account.name}",
                    "Auto-approve OFF for ${account.name}"
                )
            }
        )
        refreshHub()
    }

    /**
     * Jalankan [AutoApprove.scanScript] di satu halaman akun dan
     * catat jumlah klik ke log aktivitas. Script sendiri yang menolak
     * mengeklik tolak / prompt media; di sini hanya host yang dicek.
     */
    private fun scanForApproval(web: WebView, account: Account) {
        if (vpnState.blocked) return
        val host = web.url?.let { Uri.parse(it).host } ?: return
        if (!isInAppHost(host)) return
        web.evaluateJavascript(AutoApprove.scanScript()) { raw ->
            val payload = parseAutoApprovePayload(raw)
            val clicked = payload?.optInt("n", 0) ?: 0
            val opened = payload?.optInt("o", 0) ?: 0
            if (clicked <= 0) {
                // Kartu approval terlipat: script baru saja membukanya.
                // Ulangi sebentar lagi supaya tombol Allow yang baru
                // tampil langsung ditekan tanpa menunggu tick 5 dtk.
                if (opened > 0) retryScanAfterCardOpen(web, account)
                return@evaluateJavascript
            }
            autoApproveOpenedRetries.remove(account.id)
            // Akun bisa dihapus selagi scan berjalan.
            if (accounts.none { it.id == account.id }) {
                return@evaluateJavascript
            }
            val kind = payload?.optString("k").orEmpty()
            val label = payload?.optString("b").orEmpty()
            val cardHost = payload?.optString("h").orEmpty()
                .ifBlank { host }
            store.autoApproveLastRaw = cardHost + "|" + kind + "|" +
                label.replace("|", "/").replace("\n", " ") + "|" +
                System.currentTimeMillis()
            recordActivity(ActivityKind.AUTO_APPROVED, account, clicked)
            val capped = autoApproveWindows.getOrPut(account.id) {
                AutoApprove.ApprovalWindow()
            }.record(System.currentTimeMillis(), clicked)
            store.autoApproveEventsRaw = AutoApprove.encodeWindows(
                autoApproveWindows, System.currentTimeMillis()
            )
            if (capped) {
                toast(
                    s(
                        "Auto-approve dijeda untuk akun ini (batas per jam).",
                        "Auto-approve paused for this account (hourly limit)."
                    )
                )
                EventNotifications.notifyAutoApprovePaused(
                    this, store, account.id, account.name,
                    AutoApprove.HOURLY_CAP
                )
            }
            if (currentTab == DeckTab.ACCOUNTS) refreshHub()
        }
    }

    private fun handleAgentEvent(
        account: Account,
        event: AgentEvent
    ) {
        // Sedang menatap akun itu sendiri: selesai = sudah
        // dilihat, tanpa notifikasi/log berisik.
        val watching = account.id == activeAccountId &&
            activityResumed && currentTab == DeckTab.CHAT
        if (event == AgentEvent.DONE && watching) {
            agentTracker.acknowledgeDone(account.id)
            return
        }
        recordActivity(
            when (event) {
                AgentEvent.DONE -> ActivityKind.DONE
                AgentEvent.WAITING_APPROVAL ->
                    ActivityKind.WAITING_APPROVAL
                AgentEvent.STUCK_SUSPECTED ->
                    ActivityKind.STUCK_SUSPECTED
            },
            account
        )
        if (!watching) {
            EventNotifications.notifyAgentEvent(
                this, store, account.id, account.name, event
            )
        }
    }

    private fun switchAccount(id: String) {
        closeHub()
        // Membuka akun = tanda Selesai radar sudah dilihat.
        agentTracker.acknowledgeDone(id)
        if (!multiProfileSupported &&
            accounts.firstOrNull()?.id != id
        ) {
            toast(
                s(
                    "WebView HP ini tidak mendukung profil terpisah; " +
                        "akun ini tidak bisa dibuka aman di sini.",
                    "This phone's WebView does not support separate " +
                        "profiles; this account cannot be opened " +
                        "safely here."
                )
            )
            return
        }
        if (id == activeAccountId) {
            // Ketuk akun aktif yang tidur: bangunkan.
            val account = accounts.firstOrNull { it.id == id }
            if (account?.sleeping == true) wakeAccount(account)
            return
        }
        activeAccountId = id
        accounts.firstOrNull { it.id == id }?.let {
            if (it.sleeping) it.sleeping = false
        }
        saveAccounts()
        touchAccount(id, null)
        store.activeAccountId = id
        renderAccounts()
        showAccount(id, loadHome = !vpnState.blocked)
        activeWebView()?.let { maybeAutofillEmail(it, id) }
    }

    private fun showAccount(id: String, loadHome: Boolean) {
        val account = accounts.firstOrNull { it.id == id }
        if (account?.sleeping == true) {
            // Akun tidur: jangan buat WebView (hemat RAM), tampilkan
            // placeholder. Sesi profil tetap tersimpan di perangkat.
            for ((_, other) in webViews) {
                (other.parent as? ViewGroup)?.removeView(other)
            }
            showSleepingPlaceholder(account)
            blockedOverlay.bringToFront()
            return
        }
        hideSleepingPlaceholder()
        val web = webViews.getOrPut(id) { createWebView(id) }
        // Lepas semua WebView lain dari container; objeknya tetap hidup
        // (sesi + halaman background tidak hilang).
        for ((otherId, other) in webViews) {
            if (otherId != id && other.parent != null) {
                (other.parent as? ViewGroup)?.removeView(other)
            }
        }
        if (web.parent == null) {
            webContainer.addView(
                web, 0,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
        }
        blockedOverlay.bringToFront()
        if (loadHome && !testNoHome && web.url == null) web.loadUrl(HOME_URL)
    }

    /**
     * Tidurkan akun: WebView dimatikan (RAM bebas), sesi/cookie profil
     * tetap tersimpan sehingga bangun tidak perlu login ulang selama
     * sesi server masih valid. VPN global + isolasi tidak berubah.
     */
    /**
     * Inti tidur tanpa toast/render/pindah akun (dipakai tidur
     * massal). Status radar dihapus: WebView mati tidak boleh
     * mengklaim agent selesai/macet/menunggu.
     */
    private fun sleepAccountInternal(account: Account): Boolean {
        if (account.sleeping) return false
        account.sleeping = true
        saveAccounts()
        agentTracker.forget(account.id)
        webViews.remove(account.id)?.let { web ->
            (web.parent as? ViewGroup)?.removeView(web)
            web.stopLoading()
            web.destroy()
        }
        isolationHandlers.keys.removeAll { it !in webViews.values }
        downloadNameHandlers.keys.removeAll { it !in webViews.values }
        appliedIsolationScript.keys.removeAll {
            it !in webViews.values && it != popupWebView
        }
        cancelMediaForAccount(account.id)
        AppLog.log("account_slept")
        return true
    }

    private fun sleepAccount(account: Account) {
        if (!sleepAccountInternal(account)) return
        recordActivity(ActivityKind.SLEPT, account)
        toast(
            s(
                "Akun ${account.name} ditidurkan. WebView dimatikan " +
                    "hemat RAM; sesi tetap tersimpan.",
                "Account ${account.name} is sleeping. Its WebView is " +
                    "off to save RAM; the session stays saved."
            )
        )
        if (account.id == activeAccountId) {
            val next = accounts.firstOrNull { !it.sleeping }
            if (next != null) {
                activeAccountId = next.id
                store.activeAccountId = next.id
                touchAccount(next.id, null)
                renderAccounts()
                showAccount(next.id, loadHome = !vpnState.blocked)
            } else {
                renderAccounts()
                showAccount(account.id, loadHome = false)
            }
        } else {
            renderAccounts()
        }
    }

    /**
     * Inti bangun tanpa pindah akun aktif (dipakai bangun
     * massal): WebView dibuat + beranda dimuat bila tidak
     * fail-closed, supaya radar/sesi bisa terbaca. Saat VPN
     * memblokir, halaman tidak dimuat sama sekali.
     */
    private fun wakeAccountInternal(account: Account): Boolean {
        if (!account.sleeping) return false
        if (!multiProfileSupported &&
            accounts.firstOrNull()?.id != account.id
        ) {
            return false
        }
        account.sleeping = false
        saveAccounts()
        AppLog.log("account_woken")
        val web = webViews.getOrPut(account.id) {
            createWebView(account.id)
        }
        if (!vpnState.blocked && !testNoHome && web.url == null) {
            web.loadUrl(HOME_URL)
        }
        return true
    }

    /** Bangunkan akun tidur: WebView dibuat lagi, sesi profil dipakai. */
    private fun wakeAccount(account: Account) {
        if (!account.sleeping) return
        if (!multiProfileSupported &&
            accounts.firstOrNull()?.id != account.id
        ) {
            toast(
                s(
                    "WebView HP ini tidak mendukung profil terpisah; " +
                        "akun ini tetap tidur di sini.",
                    "This phone's WebView does not support separate " +
                        "profiles; this account stays asleep here."
                )
            )
            renderAccounts()
            return
        }
        if (!wakeAccountInternal(account)) return
        recordActivity(ActivityKind.WOKEN, account)
        activeAccountId = account.id
        store.activeAccountId = account.id
        touchAccount(account.id, null)
        renderAccounts()
        showAccount(account.id, loadHome = !vpnState.blocked)
        toast(
            s(
                "Akun ${account.name} dibangunkan.",
                "Account ${account.name} is awake."
            )
        )
    }

    private fun showSleepingPlaceholder(account: Account) {
        hideSleepingPlaceholder()
        val placeholderContent = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(28), dp(28), dp(28), dp(28))
        }
        val placeholder = ScrollView(this).apply {
            setBackgroundColor(canvas)
            isFillViewport = true
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            addView(
                placeholderContent,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            )
        }
        placeholderContent.addView(
            label(
                s(
                    "Akun ${account.name} sedang tidur",
                    "Account ${account.name} is sleeping"
                ),
                20f, bold = true
            ).apply { gravity = Gravity.CENTER }
        )
        placeholderContent.addView(
            label(
                s(
                    "WebView dimatikan untuk hemat RAM. Sesi tetap " +
                        "tersimpan; bangunkan untuk lanjut tanpa login " +
                        "ulang selama sesi masih valid.",
                    "Its WebView is off to save RAM. The session stays " +
                        "saved; wake it to continue without signing in " +
                        "again while the session is still valid."
                ),
                14f, color = inkSecondary
            ).apply {
                gravity = Gravity.CENTER
                setPadding(0, dp(10), 0, dp(18))
            }
        )
        placeholderContent.addView(smallButton(s("Bangunkan akun", "Wake account")) {
            wakeAccount(account)
        })
        sleepingPlaceholder = placeholder
        webContainer.addView(placeholder)
    }

    private fun hideSleepingPlaceholder() {
        sleepingPlaceholder?.let { (it.parent as? ViewGroup)?.removeView(it) }
        sleepingPlaceholder = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(accountId: String): WebView {
        val web = WebView(this)
        // Profil HARUS dipasang sebelum API lain menyentuh WebView ini.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            WebViewCompat.setProfile(web, profileName(accountId))
            val profile = ProfileStore.getInstance().getOrCreateProfile(profileName(accountId))
            profile.cookieManager.setAcceptCookie(true)
            profile.cookieManager.setAcceptThirdPartyCookies(web, true)
        } else {
            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        }
        configureWebView(web, accountId)
        // Cookie impor TIDAK disuntik ulang di sini: suntikan hanya
        // saat impor. Menyuntik tiap WebView dibuat akan
        // menghidupkan lagi sesi sesudah pengguna sign-out/clear.
        // Cookie yang sudah masuk tersimpan di profil WebView.
        return web
    }

    /** Darkening WebView mengikuti tema saat ini, dua arah. */
    private fun applyDarkening(web: WebView) {
        if (WebViewFeature.isFeatureSupported(
                WebViewFeature.ALGORITHMIC_DARKENING
            )
        ) {
            // Tema aplikasi sudah dark-only dan halaman Muse punya tema
            // sendiri. Darkening paksa di atasnya membuat teks "gelap
            // ganda" dan sulit dibaca (terlihat di emulator), jadi mati.
            androidx.webkit.WebSettingsCompat
                .setAlgorithmicDarkeningAllowed(web.settings, false)
        }
    }

    /** Jawab null file chooser milik akun/popup yang ditutup. */
    private fun cancelFileChooserFor(accountId: String?, fromPopup: Boolean?) {
        val match = (accountId == null ||
            fileChooserAccountId == accountId) &&
            (fromPopup == null || fileChooserFromPopup == fromPopup)
        if (match && filePathCallback != null) {
            filePathCallback?.onReceiveValue(null)
            filePathCallback = null
            fileChooserAccountId = null
            fileChooserFromPopup = false
        }
    }

    /** Tolak request mic/kamera akun yang tidur/dihapus. */
    private fun cancelMediaForAccount(accountId: String) {
        cancelFileChooserFor(accountId, null)
        val queued = mediaQueue.filter { it.accountId == accountId }
        mediaQueue.removeAll(queued)
        for (item in queued) item.request.deny()
        val pending = pendingMedia
        if (pending != null && pending.accountId == accountId) {
            pending.cancelled = true
            if (mediaDialog != null) {
                // Null-kan dulu: dismiss memicu onCancel dialog yang
                // akan memajukan request ini bila masih pending.
                pendingMedia = null
                mediaDialog?.dismiss()
                mediaDialog = null
                pending.request.deny()
                processNextMediaRequest()
            }
            // Fase runtime permission: hasil launcher yang menutupnya
            // (finishMediaRequest melihat cancelled, tidak grant).
        }
    }

    /**
     * Suntikkan cookie sesi impor tersimpan ke profil WebView akun ini
     * saja. Nilai cookie tidak pernah ditampilkan/dilog.
     */
    private fun injectStoredCookies(accountId: String) {
        val cookies = store.loadAccountCookies(accountId)
        if (cookies.isEmpty()) return
        try {
            val manager = if (WebViewFeature.isFeatureSupported(
                    WebViewFeature.MULTI_PROFILE
                )
            ) {
                ProfileStore.getInstance()
                    .getOrCreateProfile(profileName(accountId)).cookieManager
            } else {
                CookieManager.getInstance()
            }
            for (cookie in cookies) {
                manager.setCookie(
                    "https://${cookie.domain}", cookieHeaderValue(cookie)
                )
            }
            manager.flush()
        } catch (e: Exception) {
            AppLog.log("cookie_inject_failed")
        }
    }

    /** Catat terakhir aktif + kategori sesi akun (tanpa URL/query). */
    private fun touchAccount(accountId: String, url: String?) {
        val account = accounts.firstOrNull { it.id == accountId } ?: return
        val now = System.currentTimeMillis()
        var changed = false
        if (now - account.lastActiveMs >= 60_000L) {
            account.lastActiveMs = now
            changed = true
        }
        if (url != null) {
            val uri = Uri.parse(url)
            val status = sessionStatusForUrl(uri.host, uri.path)
            if (status != SessionStatus.NOT_OPENED &&
                status != account.sessionStatus
            ) {
                account.sessionStatus = status
                changed = true
            }
        }
        if (changed) {
            saveAccounts()
            // Status kecil di baris hub harus ikut berubah.
            renderAccounts()
        }
    }

    /**
     * Bukti status login dari halaman itu sendiri: hanya boolean
     * keberadaan form login / kotak chat yang dihitung di dalam
     * halaman (tidak ada teks/email/isi chat yang keluar). Beranda
     * muse.ai yang menampilkan form login = "Belum login", bukan
     * "Sudah login" seperti bug lama. SPA dirender belakangan,
     * jadi probe diulang beberapa kali dengan jeda.
     */
    private fun probeSessionStatus(web: WebView, accountId: String) {
        if (vpnState.blocked) return
        val host = web.url?.let { Uri.parse(it).host } ?: return
        if (!isInAppHost(host)) return
        val script = """
            (function(){try{
              // Form login Muse: field "Mobile number or email"
              // (bukan type=email), jadi placeholder/autocomplete
              // ikut dibaca. Tetap boolean saja yang keluar.
              var email=!!document.querySelector(
                'input[type="email"],input[autocomplete="username"],' +
                'input[autocomplete="email"],input[autocomplete="tel"],' +
                'input[name*="email" i],input[placeholder*="email" i],' +
                'input[placeholder*="mobile" i]');
              var pw=!!document.querySelector('input[type="password"]');
              var composer=!!document.querySelector(
                'textarea,[contenteditable="true"]');
              var signin=false;
              var els=document.querySelectorAll('button,a,[role="button"]');
              for(var i=0;i<els.length&&i<200;i++){
                var tx=(els[i].innerText||els[i].textContent||'')
                  .trim().toLowerCase();
                if(tx==='sign in'||tx==='log in'||tx==='login'||tx==='masuk'||
                   tx.indexOf('continue with')===0){signin=true;break;}
              }
              if(!signin){
                var body=(document.body&&document.body.innerText||'')
                  .slice(0,3000).toLowerCase();
                signin=body.indexOf('log in or create an account')>=0||
                  body.indexOf('sign in to continue')>=0||
                  body.indexOf('masuk ke akun')>=0;
              }
              return [email?1:0,pw?1:0,signin?1:0,composer?1:0].join(',');
            }catch(e){return ''}})()
        """.trimIndent()
        web.evaluateJavascript(script) { raw ->
            val parts = raw?.trim('"')?.split(",") ?: return@evaluateJavascript
            if (parts.size != 4) return@evaluateJavascript
            val signals = PageSignals(
                hasEmailInput = parts[0] == "1",
                hasPasswordInput = parts[1] == "1",
                hasSignInAction = parts[2] == "1",
                hasChatComposer = parts[3] == "1"
            )
            val uri = web.url?.let { Uri.parse(it) }
            val status = sessionStatusForPage(uri?.host, uri?.path, signals)
            // Hanya bukti kuat yang mengubah status; "belum
            // diketahui" tidak menimpa bukti sebelumnya.
            if (status != SessionStatus.LOGIN_PAGE &&
                status != SessionStatus.MUSE_LOADED
            ) {
                return@evaluateJavascript
            }
            val account = accounts.firstOrNull { it.id == accountId }
                ?: return@evaluateJavascript
            if (account.sessionStatus != status) {
                account.sessionStatus = status
                saveAccounts()
                renderAccounts()
            }
        }
    }


    /**
     * Tekan lama foto/video di halaman Muse -> menu Simpan /
     * Simpan & bagikan. Tanpa ini user awam tidak punya cara
     * menyimpan media yang tidak punya tombol download.
     */
    private fun installMediaLongPress(web: WebView, accountId: String) {
        web.setOnLongClickListener {
            val hit = web.hitTestResult
            val url = hit.extra
            val isMedia = hit.type == WebView.HitTestResult.IMAGE_TYPE ||
                hit.type == WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE ||
                hit.type == WebView.HitTestResult.SRC_ANCHOR_TYPE
            if (!isMedia || url.isNullOrEmpty()) {
                return@setOnLongClickListener false
            }
            val looksMedia = url.startsWith("blob:") ||
                url.startsWith("data:image") ||
                url.startsWith("data:video") ||
                Regex("(?i)\\.(png|jpe?g|gif|webp|avif|heic|mp4|webm|mov|m4v)(\\?|#|$)").containsMatchIn(url) ||
                hit.type != WebView.HitTestResult.SRC_ANCHOR_TYPE
            if (!looksMedia) return@setOnLongClickListener false
            mediaSaveDialog(accountId, url)
            true
        }
    }

    private fun mediaSaveDialog(accountId: String, url: String) {
        val choices = listOf(
            s("Simpan ke HP", "Save to phone"),
            s("Simpan lalu bagikan…", "Save, then share…")
        )
        choiceDialog(
            title = s("Foto/video ini", "This photo/video"),
            message = s(
                "Foto tersimpan ke Galeri (Pictures/Muse Deck), " +
                    "video ke Galeri (Movies/Muse Deck). Bagikan " +
                    "membuka pilihan aplikasi (Drive, WhatsApp, dll) " +
                    "sesudah file tersimpan.",
                "Photos are saved to the Gallery " +
                    "(Pictures/Muse Deck), videos to the Gallery " +
                    "(Movies/Muse Deck). Share opens the app " +
                    "picker (Drive, WhatsApp, …) once the file " +
                    "is saved."
            ),
            choices = choices,
            negativeLabel = s("Batal", "Cancel")
        ) { which ->
            startMediaDownload(accountId, url, share = which == 1)
        }
    }

    private fun startMediaDownload(
        accountId: String, url: String, share: Boolean = false
    ) {
        val suggested = URLUtil.guessFileName(url, null, null)
        when {
            url.startsWith("blob:") ->
                startBlobDownload(accountId, url, suggested, null, share)
            url.startsWith("data:") ->
                startDataDownload(url, suggested, null, share)
            url.startsWith("http://") || url.startsWith("https://") -> {
                if (vpnState.blocked) {
                    toast(s(
                        "Download ditahan: VPN belum terbukti " +
                            "tersambung (fail-closed).",
                        "Download held: the VPN is not proven " +
                            "connected yet (fail-closed)."
                    ))
                    return
                }
                startHttpDownload(
                    accountId, url,
                    (webViews[accountId] ?: popupWebView
                        ?.takeIf { popupAccountId == accountId })
                        ?.settings?.userAgentString,
                    suggested, null, share
                )
            }
            else -> {
                toast(s(
                    "Media jenis ini belum bisa disimpan.",
                    "This kind of media cannot be saved yet."
                ))
            }
        }
    }

    private fun openDownload(uriText: String?, mime: String?) {
        if (uriText.isNullOrEmpty()) {
            toast(s("File tidak ditemukan lagi.",
                "That file can no longer be found."))
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(Uri.parse(uriText),
                    mime ?: "*/*")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(intent)
        } catch (e: Exception) {
            toast(s(
                "Tidak ada aplikasi untuk membuka file ini. " +
                    "Coba Bagikan ke aplikasi lain.",
                "No app can open this file. Try sharing it " +
                    "to another app."
            ))
        }
    }

    private fun shareDownload(
        uriText: String?, mime: String?, fileName: String
    ) {
        if (uriText.isNullOrEmpty()) {
            toast(s("File tidak ditemukan lagi.",
                "That file can no longer be found."))
            return
        }
        try {
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = mime ?: "*/*"
                putExtra(Intent.EXTRA_STREAM, Uri.parse(uriText))
                putExtra(Intent.EXTRA_TITLE, fileName)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(Intent.createChooser(
                intent, s("Bagikan file", "Share file")))
        } catch (e: Exception) {
            toast(s("Tidak bisa membagikan file ini.",
                "Could not share this file."))
        }
    }

    private fun profileName(accountId: String): String = "account-$accountId"

    private fun installDownloadNameCapture(web: WebView) {
        if (!WebViewFeature.isFeatureSupported(
                WebViewFeature.DOCUMENT_START_SCRIPT
            )
        ) {
            return
        }
        downloadNameHandlers.remove(web)?.remove()
        downloadNameHandlers[web] = WebViewCompat
            .addDocumentStartJavaScript(
                web, DOWNLOAD_NAME_CAPTURE_SCRIPT, setOf("*")
            )
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(
        web: WebView,
        accountId: String,
        isPopup: Boolean = false
    ) {
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            // Hilangkan token "; wv" supaya login tidak ditolak sebagai webview.
            userAgentString = userAgentString.replace("; wv", "")
            // Pinch-zoom bikin visual viewport != layout viewport: elemen
            // fixed (nav bawah Muse, komposer) terpotong & menyisakan pita
            // kosong di bawah. Aplikasi ini app-like: kunci skala 1.
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        applyDarkening(web)
        web.webViewClient = DeckWebViewClient(accountId, isPopup)
        web.webChromeClient = DeckWebChromeClient(accountId, isPopup)
        web.setDownloadListener(DeckDownloadListener(accountId))
        // Blob downloads: the page can only stream bytes for a
        // pending id the native download listener just created.
        web.addJavascriptInterface(
            BlobDownloadBridge(), "MuseDeckDownload"
        )
        installDownloadNameCapture(web)
        installMediaLongPress(web, accountId)
        applyIsolation(web)
    }

    // ---------------- Privacy isolation + tes kebocoran ----------------

    private fun currentEffectiveIsolation(): EffectiveIsolation {
        // Hanya profil TERPILIH. Profil lain yang kebetulan ada di
        // daftar tidak boleh menentukan timezone sesudah profil
        // terpilih dihapus (netral UTC/en-US sampai user memilih).
        val selected = profiles.firstOrNull { it.id == store.selectedProfileId }
        return effectiveIsolation(
            store.isolation,
            vpnDesired = vpnState.vpnDesired,
            // Selalu profil TERPILIH, bukan nama profil koneksi
            // terakhir: sesudah ganti profil (VPN mati sekalipun)
            // timezone lama tidak boleh nyangkut.
            profileName = selected?.name,
            endpoint = selected?.endpoint
        )
    }

    /**
     * Kompakan baris aksi bawah halaman Muse dan rapatkan jarak antara
     * komposer dengan nav Muse. Penyebab pita kosong di bawah komposer:
     * pembungkus komposer (`div.fixed.pointer-events-none`, position
     * fixed) punya padding-bottom sebesar tinggi nav Muse yang
     * di-reserve halaman; setelah nav dipadatkan, sisa padding itu
     * menjadi pita hitam. Di sini padding disetel ulang persis setinggi
     * nav yang terukur (CSS var --musedeck-nav-h, fallback 42px).
     */
    private val museCompactCssJs: String =
        "(function(){try{if(document.getElementById('musedeck-compact'))return;" +
            "var s=document.createElement('style');s.id='musedeck-compact';" +
            "s.textContent='a.flex.min-w-0.flex-1.cursor-pointer{height:42px!important;min-height:42px!important}'" +
            "+'div.fixed:has(textarea){padding-bottom:var(--musedeck-nav-h,42px)!important}'" +
            "+'div.flex.shrink-0.flex-col.py-3:has(textarea){padding-bottom:0!important}'" +
            "+'nav.absolute.bottom-0,nav[class*=\"absolute\"][class*=\"bottom-0\"]{position:fixed!important;bottom:0!important;left:0!important;right:0!important;height:auto!important;min-height:0!important;padding-bottom:0!important}'" +
            "+'nav.absolute.bottom-0 *,nav[class*=\"absolute\"][class*=\"bottom-0\"] *{padding-bottom:0!important}';" +
            "(document.head||document.documentElement).appendChild(s);" +
            "var seen=false,pend=false;" +
            "function setV(v){document.documentElement.style.setProperty('--musedeck-nav-h',v+'px')}" +
            "function findNav(){var n=document.querySelector('nav.absolute.bottom-0');" +
            "if(n)return n;" +
            "n=document.querySelector('nav[class*=\"absolute\"][class*=\"bottom-0\"]');" +
            "if(n)return n;" +
            "var a=document.querySelector('a.flex.min-w-0.flex-1.cursor-pointer');" +
            "return a?a.closest('nav'):null}" +
            "function sync(){" +
            "var nav=findNav();if(!nav)return;" +
            "var h=Math.round(nav.getBoundingClientRect().height);" +
            "var ta=document.querySelector('textarea,[contenteditable]');" +
            "var w=ta?ta.closest('div.fixed'):null;" +
            "if(h<=0){if(seen){setV(0);if(w)w.style.setProperty('padding-bottom','0px','important')}return}" +
            "seen=true;var base=h;setV(base);" +
            "if(w){w.style.setProperty('padding-bottom',base+'px','important');" +
            "if(ta){var slack=Math.round(nav.getBoundingClientRect().top-" +
            "ta.getBoundingClientRect().bottom-6);" +
            "if(slack>1)base=Math.max(0,h-slack);" +
            "w.style.setProperty('padding-bottom',base+'px','important')}setV(base)}}" +
            "function syncSoon(){if(pend)return;pend=true;" +
            "setTimeout(function(){pend=false;sync()},250)}" +
            "sync();var n=0;var iv=setInterval(function(){sync();if(++n>40)clearInterval(iv)},500);" +
            "if(window.ResizeObserver){try{new ResizeObserver(syncSoon).observe(document.body)}catch(e){}}" +
            "if(window.MutationObserver){try{new MutationObserver(syncSoon).observe(document.documentElement,{childList:true,subtree:true})}catch(e){}}" +
            "window.addEventListener('resize',syncSoon)}catch(e){}})();"

    private fun applyIsolation(web: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        val script = isolationScript(currentEffectiveIsolation()) +
            ExternalLinks.initScript + "(function(){try{var o=URL.revokeObjectURL;URL.revokeObjectURL=function(u){setTimeout(function(){try{o.call(URL,u)}catch(e){}},30000)}}catch(e){}})();" + museCompactCssJs
        appliedIsolationScript[web] = script
        isolationHandlers.remove(web)?.remove()
        isolationHandlers[web] =
            WebViewCompat.addDocumentStartJavaScript(web, script, setOf("*"))
    }

    /** Pasang ulang script bila nilai efektif berubah; reload bila perlu. */
    private fun refreshIsolation(reload: Boolean = false) {
        val script = isolationScript(currentEffectiveIsolation()) +
            ExternalLinks.initScript + "(function(){try{var o=URL.revokeObjectURL;URL.revokeObjectURL=function(u){setTimeout(function(){try{o.call(URL,u)}catch(e){}},30000)}}catch(e){}})();" + museCompactCssJs
        // Per WebView, bukan satu bendera global: WebView baru yang
        // sudah memakai script baru tidak boleh membuat akun lama
        // yang masih memakai script sebelumnya terlewat.
        val stale = webViews.values.filter {
            appliedIsolationScript[it] != script
        }
        for (web in stale) applyIsolation(web)
        popupWebView?.let {
            if (appliedIsolationScript[it] != script) applyIsolation(it)
        }
        // Reload akun yang script-nya berubah, bukan cuma yang aktif:
        // akun lain yang sudah terbuka tidak boleh tetap melaporkan
        // timezone profil sebelumnya (bug desktop v0.3.6). Script
        // yang sama tidak di-reload (draft ketikan tidak dibuang).
        if (reload && !vpnState.blocked) {
            for (web in stale) if (web.url != null) web.reload()
        }
    }

    /**
     * Dialog pesan + pilihan. AlertDialog.setMessage + setItems tidak
     * bisa digabung (item-nya disembunyikan Android, dialog jadi jalan
     * buntu) — terbukti di screenshot emulator. Jadi pesan dan tombol
     * pilihan dibangun sebagai custom view.
     */
    private fun choiceDialog(
        title: String,
        message: String,
        choices: List<String>,
        negativeLabel: String?,
        onCancel: (() -> Unit)? = null,
        onChoice: (Int) -> Unit
    ): AlertDialog {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(8))
        }
        container.addView(label(message, 15f, color = inkSecondary))
        lateinit var dialog: AlertDialog
        choices.forEachIndexed { index, text ->
            val button = smallButton(text).apply {
                // Nama file/profil panjang tidak boleh kepotong di
                // 3 baris pada font besar.
                maxLines = 6
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                setPadding(dp(16), dp(10), dp(16), dp(10))
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(10) }
                setOnClickListener {
                    dialog.dismiss()
                    onChoice(index)
                }
            }
            container.addView(button)
        }
        val scroll = ScrollView(this).apply { addView(container) }
        val builder = AlertDialog.Builder(this)
            .setTitle(title)
            .setView(scroll)
        if (negativeLabel != null) {
            builder.setNegativeButton(negativeLabel) { _, _ -> onCancel?.invoke() }
        }
        if (onCancel != null) builder.setOnCancelListener { onCancel() }
        dialog = builder.show()
        return dialog
    }

    private fun privacyDialog() {
        val settings = store.isolation
        val eff = currentEffectiveIsolation()
        val savedCount = store.listMediaDecisions().size
        val systemWord = s("sistem", "system")
        val items = arrayOf(
            s("Timezone halaman (privasi)", "Page timezone (privacy)") +
                ": ${settings.tzMode.name.lowercase()}" +
                (eff.timeZone?.let { " → $it" } ?: " → $systemWord"),
            s("Bahasa halaman (privasi)", "Page language (privacy)") +
                ": ${settings.langMode.name.lowercase()}" +
                (eff.language?.let { " → $it" } ?: " → $systemWord"),
            s("Lokasi GPS: diblokir", "GPS location: blocked"),
            s("WebRTC: diblokir", "WebRTC: blocked"),
            s(
                "Mikrofon/kamera: tanya dulu, hanya muse.ai",
                "Microphone/camera: ask first, muse.ai only"
            ),
            s(
                "Izin mikrofon/kamera tersimpan ($savedCount)",
                "Saved microphone/camera permissions ($savedCount)"
            )
        )
        choiceDialog(
            title = s("Privasi / isolasi", "Privacy / isolation"),
            message = s(
                "Timezone/bahasa halaman mengikuti profil VPN (Auto). " +
                    "Ini yang dilihat website, terpisah dari bahasa tampilan " +
                    "aplikasi (tab Setelan, lalu Bahasa). Timezone tersimpan di akun " +
                    "Muse diubah di settings akun. Mikrofon/kamera hanya " +
                    "setelah dialog izin per akun; WebRTC tetap diblokir.",
                "Page timezone/language follow the VPN profile (Auto). " +
                    "This is what websites see, separate from the app display " +
                    "language (Settings tab, then Language). The timezone saved in your " +
                    "Muse account is changed in account settings. " +
                    "Microphone/camera only after the per-account permission " +
                    "dialog; WebRTC stays blocked."
            ) + if (WebViewFeature.isFeatureSupported(
                    WebViewFeature.DOCUMENT_START_SCRIPT
                )
            ) {
                ""
            } else {
                s(
                    " Catatan: WebView HP ini tidak mendukung " +
                        "document-start script, jadi isolasi " +
                        "timezone/bahasa halaman hanya best-effort.",
                    " Note: this phone's WebView does not support " +
                        "document-start scripts, so page timezone/" +
                        "language isolation is best-effort only."
                )
            },
            choices = items.toList(),
            negativeLabel = s("Tutup", "Close")
        ) { which ->
            when (which) {
                0 -> isolationModeDialog(isTimezone = true)
                1 -> isolationModeDialog(isTimezone = false)
                4 -> toast(
                        s(
                            "Mikrofon/kamera hanya dibuka setelah dialog izin " +
                                "per akun disetujui, dan hanya untuk muse.ai.",
                            "Microphone/camera only open after the per-account " +
                                "permission dialog is approved, and only for muse.ai."
                        )
                    )
                5 -> mediaDecisionsDialog()
                else -> toast(s("Selalu diblokir demi keamanan.", "Always blocked for safety."))
            }
        }
    }

    /** Daftar izin mic/kamera tersimpan; ketuk untuk cabut/ubah. */
    private fun mediaDecisionsDialog() {
        val entries = store.listMediaDecisions()
        if (entries.isEmpty()) {
            AlertDialog.Builder(this)
                .setTitle(
                    s(
                        "Izin mikrofon/kamera tersimpan",
                        "Saved microphone/camera permissions"
                    )
                )
                .setMessage(
                    s(
                        "Belum ada izin tersimpan. Saat muse.ai meminta " +
                            "mikrofon/kamera, Muse Deck bertanya dulu: " +
                            "izinkan sekali, selalu izinkan untuk akun ini, " +
                            "atau blokir.",
                        "No saved permissions yet. When muse.ai asks for the " +
                            "microphone/camera, Muse Deck asks first: allow " +
                            "once, always allow for this account, or block."
                    )
                )
                .setPositiveButton(s("Tutup", "Close"), null)
                .show()
            return
        }
        val labels = entries.map { entry ->
            val accountName = accounts.firstOrNull { it.id == entry.accountId }?.name
                ?: s("Akun terhapus", "Deleted account")
            val decision = if (entry.decision == StoredMediaDecision.ALWAYS) {
                s("selalu izinkan", "always allowed")
            } else {
                s("diblokir", "blocked")
            }
            "$accountName · ${entry.host} · ${mediaKindLabel(entry.kind)}: $decision"
        }
        // choiceDialog, bukan setItems: label panjang di setItems
        // ter-ellipsize satu baris pada font besar.
        choiceDialog(
            title = s(
                "Izin mikrofon/kamera tersimpan",
                "Saved microphone/camera permissions"
            ),
            message = s(
                "Ketuk izin untuk mencabut atau mengubahnya.",
                "Tap a permission to revoke or change it."
            ),
            choices = labels,
            negativeLabel = s("Tutup", "Close")
        ) { which -> mediaDecisionActionsDialog(entries[which]) }
    }

    private fun mediaDecisionActionsDialog(entry: MediaPermissionEntry) {
        val accountName = accounts.firstOrNull { it.id == entry.accountId }?.name
            ?: s("Akun terhapus", "Deleted account")
        val flipLabel = if (entry.decision == StoredMediaDecision.ALWAYS) {
            s("Ubah jadi blokir", "Change to blocked")
        } else {
            s("Ubah jadi selalu izinkan", "Change to always allowed")
        }
        choiceDialog(
            title = "${mediaKindLabel(entry.kind)} — $accountName",
            message = s(
                "${entry.host} untuk akun ini: ",
                "${entry.host} for this account: "
            ) + if (entry.decision == StoredMediaDecision.ALWAYS) {
                s("selalu izinkan.", "always allowed.")
            } else {
                s("diblokir.", "blocked.")
            },
            choices = listOf(
                s("Cabut izin (tanya lagi nanti)", "Revoke permission (ask again later)"),
                flipLabel
            ),
            negativeLabel = s("Batal", "Cancel")
        ) { which ->
            when (which) {
                0 -> {
                    store.clearMediaDecision(entry.accountId, entry.host, entry.kind)
                    toast(
                        s(
                            "Izin ${mediaKindLabel(entry.kind).lowercase()} dicabut. " +
                                "Nanti ditanya lagi.",
                            "${mediaKindLabel(entry.kind)} permission revoked. " +
                                "You will be asked again later."
                        )
                    )
                }
                1 -> {
                    val flipped = if (entry.decision == StoredMediaDecision.ALWAYS) {
                        StoredMediaDecision.BLOCKED
                    } else {
                        StoredMediaDecision.ALWAYS
                    }
                    store.saveMediaDecision(
                        entry.accountId, entry.host, entry.kind, flipped
                    )
                    toast(
                        s(
                            "Izin ${mediaKindLabel(entry.kind).lowercase()} diubah.",
                            "${mediaKindLabel(entry.kind)} permission changed."
                        )
                    )
                }
            }
            mediaDecisionsDialog()
        }
    }

    private fun isolationModeDialog(isTimezone: Boolean) {
        val labels = arrayOf(
            s(
                "Auto — ikuti profil VPN (tidak pernah nilai asli HP)",
                "Auto — follow the VPN profile (never real phone values)"
            ),
            s("Custom — pilih sendiri", "Custom — choose yourself"),
            s(
                "System — nilai asli HP (hati-hati, bisa bocor)",
                "System — real phone values (careful, can leak)"
            )
        )
        choiceDialog(
            title = if (isTimezone) {
                s("Timezone halaman (privasi)", "Page timezone (privacy)")
            } else {
                s("Bahasa halaman (privasi)", "Page language (privacy)")
            },
            message = s(
                "Yang dilihat website, terpisah dari bahasa tampilan " +
                    "aplikasi.",
                "What websites see, separate from the app display " +
                    "language."
            ),
            choices = labels.toList(),
            negativeLabel = s("Batal", "Cancel")
        ) { which ->
            val mode = IsolationMode.entries[which]
            if (mode == IsolationMode.CUSTOM) {
                val options =
                    if (isTimezone) COMMON_TIMEZONES else COMMON_LANGUAGES
                choiceDialog(
                    title = if (isTimezone) {
                        s("Pilih timezone", "Choose timezone")
                    } else {
                        s("Pilih bahasa halaman", "Choose page language")
                    },
                    message = s(
                        "Pilih nilai halaman sendiri.",
                        "Choose the page value yourself."
                    ),
                    choices = options,
                    negativeLabel = s("Batal", "Cancel")
                ) { idx -> saveIsolation(isTimezone, mode, options[idx]) }
            } else {
                saveIsolation(isTimezone, mode, null)
            }
        }
    }

    private fun saveIsolation(isTimezone: Boolean, mode: IsolationMode, custom: String?) {
        val s = store.isolation
        store.isolation = if (isTimezone) {
            s.copy(tzMode = mode, tzCustom = custom ?: s.tzCustom)
        } else {
            s.copy(langMode = mode, langCustom = custom ?: s.langCustom)
        }
        refreshIsolation(reload = true)
        val eff = currentEffectiveIsolation()
        toast(
            s(
                "Isolasi diperbarui: timezone halaman ${eff.timeZone ?: "sistem"}, " +
                    "bahasa halaman ${eff.language ?: "sistem"}.",
                "Isolation updated: page timezone ${eff.timeZone ?: "system"}, " +
                    "page language ${eff.language ?: "system"}."
            )
        )
    }

    private fun leakTestDialog() {
        val eff = currentEffectiveIsolation()
        val state = vpnState
        val dialog = AlertDialog.Builder(this)
            .setTitle(s("Tes kebocoran", "Leak test"))
            .setMessage(s("Memeriksa…", "Checking…"))
            .setPositiveButton(s("Tutup", "Close"), null)
            .show()
        val statusLabel = statusText.text.toString()
        vpnIo.execute {
            val ip = IpProbe.fetchPublicIp()
            val verdict = when {
                // Keadaan berubah selagi probe antre/berjalan: hasil
                // campuran dua keadaan tidak boleh jadi vonis.
                vpnState.status != state.status ||
                    vpnState.generation != state.generation ->
                    s("Keadaan VPN berubah selagi memeriksa. Jalankan tes lagi.",
                        "The VPN state changed while checking. Run the test again.")
                state.status == VpnStatus.CONNECTED && ip != null &&
                    lastDirectIp != null && ip == lastDirectIp ->
                    s("⚠ IP sama dengan IP asli padahal VPN terhubung!",
                        "⚠ IP is the same as your real IP even though the VPN is connected!")
                state.status == VpnStatus.CONNECTED && ip == null ->
                    s("IP publik tidak terdeteksi, jadi jalur keluar belum terbukti.",
                        "The public IP could not be detected, so the exit route is not proven.")
                state.status == VpnStatus.CONNECTED &&
                    !ipChangeProven(lastDirectIp, ip) ->
                    s("IP terlihat, tapi perubahan dari IP asli belum terbukti (keluarga IP berbeda/baseline tidak ada).",
                        "An IP is visible, but a change from the real IP is not proven (different IP family or no baseline).")
                state.status == VpnStatus.CONNECTED ->
                    s("✓ IP keluar lewat VPN, timezone/bahasa halaman mengikuti profil.",
                        "✓ IP exits via the VPN, page timezone/language follow the profile.")
                state.blocked ->
                    s("✓ Trafik akun diblokir (fail-closed), tidak ada yang bocor.",
                        "✓ Account traffic is blocked (fail-closed), nothing leaks.")
                else -> s("VPN mati: website melihat IP asli HP.",
                        "VPN off: websites see the phone's real IP.")
            }
            val text = buildString {
                appendLine(s("Status: $statusLabel", "Status: $statusLabel"))
                appendLine(
                    s(
                        "IP publik yang terlihat: ${ip ?: "tidak terdeteksi"}",
                        "Visible public IP: ${ip ?: "not detected"}"
                    )
                )
                appendLine(
                    s(
                        "Timezone halaman: ${eff.timeZone ?: "sistem HP"}",
                        "Page timezone: ${eff.timeZone ?: "phone system"}"
                    )
                )
                appendLine(
                    s(
                        "Bahasa halaman: ${eff.language ?: "sistem HP"}",
                        "Page language: ${eff.language ?: "phone system"}"
                    )
                )
                appendLine(s("Lokasi GPS: diblokir", "GPS location: blocked"))
                appendLine(s("WebRTC: diblokir", "WebRTC: blocked"))
                appendLine(
                    s(
                        "Mikrofon/kamera: tanya dulu, hanya muse.ai",
                        "Microphone/camera: ask first, muse.ai only"
                    )
                )
                appendLine()
                append(verdict)
            }
            runOnUiThread { if (dialog.isShowing) dialog.setMessage(text) }
        }
    }

    // ---------------- Bahasa UI + onboarding ----------------

    /**
     * Ganti bahasa tampilan langsung tanpa restart: UI dibangun ulang,
     * WebView/sesi akun dan keadaan VPN tetap hidup. Bahasa halaman
     * privacy isolation tidak disentuh.
     */
    private fun setUiLanguage(language: UiLanguage) {
        store.uiLanguageRaw = language.name
        uiLang = language
        if (!mainUiStarted) return
        rebuildUiPreservingWebViews()
        toast(
            s(
                "Bahasa tampilan: Bahasa Indonesia",
                "Display language: English"
            )
        )
    }

    /**
     * Rebuild the shell (language or dark/light change) while the
     * account WebViews, sessions, and VPN state stay alive.
     * Without this, toggling the system theme left dark canvas
     * with light-mode text (unreadable account rows).
     */
    private fun rebuildUiPreservingWebViews() {
        // Tour yang sedang jalan (termasuk tour pertama) dilanjutkan
        // di langkah yang sama, bukan dibuang diam-diam.
        val tourWasShowing = tourOverlay != null
        val tourStep = tourStepIndex
        val tourDoneCallback = tourOnDone
        val tourModeWas = tourMode
        closePopup()
        clearTourHighlight()
        tourOverlay = null
        tourOnDone = null
        for (web in webViews.values) {
            (web.parent as? ViewGroup)?.removeView(web)
            applyDarkening(web)
        }
        buildUi()
        renderAccounts()
        activeAccountId?.let { showAccount(it, loadHome = false) }
        renderState()
        if (tourWasShowing) {
            tourOnDone = tourDoneCallback
            tourMode = tourModeWas
            showTourOverlay()
            showTourStep(tourStep)
        }
    }

    private var lastNightMode: Boolean? = null
    private var lastFontScale: Float? = null
    private var lastDensityDpi: Int? = null

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val nowNight = (newConfig.uiMode and
            Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        val wasNight = lastNightMode
        lastNightMode = nowNight
        // Font besar / kepadatan layar berubah: teks yang sudah
        // dibangun tidak ikut membesar sendiri. Bangun ulang shell
        // (WebView/sesi/VPN tetap hidup) alih-alih Activity recreate
        // yang membuang halaman akun.
        val fontChanged = lastFontScale != null &&
            lastFontScale != newConfig.fontScale
        val densityChanged = lastDensityDpi != null &&
            lastDensityDpi != newConfig.densityDpi
        lastFontScale = newConfig.fontScale
        lastDensityDpi = newConfig.densityDpi
        if (!mainUiStarted) {
            // Layar pilih bahasa: gambar ulang dengan tema/font baru.
            if ((wasNight != null && wasNight != nowNight) ||
                fontChanged || densityChanged
            ) {
                showLanguagePickerFirstRun()
            }
            return
        }
        if (tourOverlay != null &&
            (wasNight == null || wasNight == nowNight) &&
            !fontChanged && !densityChanged
        ) {
            // Rotasi saat tour: hitung ulang cap kartu + sorotan.
            showTourStep(tourStepIndex)
        }
        if ((wasNight != null && wasNight != nowNight) ||
            fontChanged || densityChanged
        ) {
            rebuildUiPreservingWebViews()
        }
    }

    /** Menu bahasa tampilan + putar ulang tour. */
    private fun languageDialog() {
        fun mark(language: UiLanguage, name: String): String =
            if (uiLang == language) "$name ✓" else name
        choiceDialog(
            title = s("Bahasa tampilan", "Display language"),
            message = s(
                "Bahasa teks Muse Deck saja. Ini tidak mengubah bahasa " +
                    "halaman yang dilihat website — itu diatur terpisah di " +
                    "tab Privasi, lalu Privasi / isolasi (bahasa halaman).",
                "The language of Muse Deck's own text only. This does not " +
                    "change the page language websites see — that is set " +
                    "separately in the Privacy tab, then Privacy / isolation (page language)."
            ),
            choices = listOf(
                mark(UiLanguage.INDONESIAN, "Bahasa Indonesia"),
                mark(UiLanguage.ENGLISH, "English")
            ),
            negativeLabel = s("Tutup", "Close")
        ) { which ->
            when (which) {
                0 -> setUiLanguage(UiLanguage.INDONESIAN)
                1 -> setUiLanguage(UiLanguage.ENGLISH)
            }
        }
    }

    /**
     * Layar pertama pengguna baru: pilihan bahasa besar, sebelum UI
     * utama (dan sebelum muse.ai dimuat). Pilihan tersimpan; tour
     * sesudahnya tampil dalam bahasa itu.
     */
    private fun showLanguagePickerFirstRun() {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(canvas)
            setPadding(dp(28), dp(28), dp(28), dp(28))
        }
        container.addView(
            label("Muse Deck", 30f, bold = true).apply { gravity = Gravity.CENTER }
        )
        container.addView(
            label(
                "Pilih bahasa / Choose your language",
                20f, bold = true
            ).apply {
                gravity = Gravity.CENTER
                setPadding(0, dp(18), 0, dp(8))
            }
        )
        container.addView(
            label(
                "Bahasa tampilan aplikasi. Bisa diganti kapan saja di " +
                    "tab Setelan, lalu Bahasa. / App display language. " +
                    "You can change it anytime in the Settings tab, then Language.",
                15f, color = inkSecondary
            ).apply {
                gravity = Gravity.CENTER
                setPadding(0, 0, 0, dp(24))
            }
        )
        fun bigChoice(text: String, language: UiLanguage): Button =
            Button(this).apply {
                this.text = text
                isAllCaps = false
                textSize = 20f
                setTypeface(typeface, Typeface.BOLD)
                val isDefault = uiLang == language
                setTextColor(if (isDefault) Color.WHITE else ink)
                background = roundedBg(
                    if (isDefault) accent else card, 18, hairline
                )
                minHeight = dp(72)
                isSingleLine = false
                maxLines = 3
                ellipsize = null
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(12) }
                setOnClickListener {
                    store.uiLanguageRaw = language.name
                    uiLang = language
                    showTourFirstRun()
                }
            }
        container.addView(bigChoice("Bahasa Indonesia", UiLanguage.INDONESIAN))
        container.addView(bigChoice("English", UiLanguage.ENGLISH))
        val scroll = ScrollView(this).apply {
            setBackgroundColor(canvas)
            isFillViewport = true
            addView(container)
        }
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(scroll)
    }

    /**
     * Tour pertama: UI utama dibangun dulu, lalu kartu tour
     * melayang di bawah dan menunjuk elemen NYATA (chip rute,
     * layar Akun, + Tambah akun, chip keputusan, switch VPN
     * di Privasi, Setelan). Tab berpindah mengikuti langkah.
     * Lewati selalu ada.
     */
    private fun showTourFirstRun() {
        tourMode = TourMode.FIRST_RUN
        tourOnDone = {
            store.onboardingTourDone = true
        }
        startMainUi()
        showTourOverlay()
    }

    /** Tour dari tab Setelan → Ulangi tour. */
    private fun showTourReplay() {
        if (!mainUiStarted) return
        tourMode = TourMode.REPLAY
        tourOnDone = {}
        showTourOverlay()
    }

    /**
     * Tour "Yang baru" sekali tampil (pengguna lama hasil
     * update). Dilewati = tetap ditandai sudah dilihat, tidak
     * pernah dipaksa lagi.
     */
    private fun showWhatsNew() {
        if (!mainUiStarted || tourOverlay != null) return
        tourMode = TourMode.WHATS_NEW
        tourOnDone = {
            store.whatsNewSeenVersion = WHATS_NEW_VERSION
        }
        showTourOverlay()
    }

    private data class TourStep(val title: String, val body: String)

    private fun tourSteps(): List<TourStep> =
        if (tourMode == TourMode.WHATS_NEW) {
            whatsNewSteps()
        } else {
            firstRunTourSteps()
        }

    /** Tour "Yang baru" sekali tampil untuk pengguna lama. */
    private fun whatsNewSteps(): List<TourStep> = listOf(
        TourStep(
            s(
                "Yang baru: navigasi bawah 5 tab",
                "What's new: 5-tab bottom navigation"
            ),
            s(
                "Menu ☰ diganti bar bawah: Chat, Akun, File, " +
                    "Privasi, Setelan — badge di Akun menunjukkan " +
                    "jumlah akunmu. Di atas chat selalu ada chip " +
                    "rute (yang dilingkari biru): timezone, " +
                    "bahasa halaman, dan bukti IP. Hijau hanya " +
                    "bila IP terbukti berganti lewat VPN.",
                "The ☰ menu is replaced by a bottom bar: Chat, " +
                    "Accounts, Files, Privacy, Settings — the " +
                    "badge on Accounts shows how many accounts " +
                    "you have. Above the chat there is always a " +
                    "route chip (circled in blue): timezone, " +
                    "page language, and IP proof. Green only " +
                    "when the IP is proven changed via the VPN."
            )
        ),
        TourStep(
            s(
                "Akun ultra-compact bergrup PIN + A–Z",
                "Ultra-compact accounts, PIN + A–Z groups"
            ),
            s(
                "Layar Akun ini: judul + jumlah, cari dan chip " +
                    "filter nempel di atas, grup PIN lalu huruf " +
                    "A–Z, avatar berwarna, kode negara rute, " +
                    "switch On/Off, dan tombol + Tambah akun + " +
                    "Tidurkan idle di bawah. Barisnya hanya " +
                    "ultra-compact — toggle kepadatan sudah " +
                    "dihapus. Titik radar + lonceng keputusan " +
                    "tetap ada; persetujuan tetap hanya bisa " +
                    "diklik di halaman Muse akun itu.",
                "This Accounts screen: title + count, sticky " +
                    "search and filter chips, PIN group then " +
                    "A–Z letters, colored avatars, route country " +
                    "code, On/Off switches, and + Add account + " +
                    "Sleep idle at the bottom. Rows are " +
                    "ultra-compact only — the density toggle is " +
                    "gone. Radar dots + the decision bell stay; " +
                    "approval can still only be tapped on that " +
                    "Muse account page."
            )
        ),
        TourStep(
            s("Privasi + File + Setelan", "Privacy + Files + Settings"),
            s(
                "Tab Privasi berisi kartu rute, switch VPN, " +
                    "impor .conf, fail-closed yang selalu nyala, " +
                    "ringkasan akun/RAM, dan unduhan terakhir. " +
                    "Tab File berisi daftar unduhan. Tab Setelan " +
                    "berisi semua pengaturan lama, termasuk " +
                    "Ulangi tour. Tour ini tidak tampil lagi.",
                "The Privacy tab holds the route card, VPN " +
                    "switch, .conf import, always-on fail-closed, " +
                    "account/RAM summary, and the last download. " +
                    "The Files tab holds your downloads. The " +
                    "Settings tab holds every old setting, " +
                    "including Replay the tour. This tour will " +
                    "not show again."
            )
        )
    )

    private fun firstRunTourSteps(): List<TourStep> = listOf(
        TourStep(
            s(
                "1. Chat + chip rute + navigasi bawah",
                "1. Chat + route chip + bottom navigation"
            ),
            s(
                "Selamat datang! Halaman Muse besar di tengah. " +
                    "Chip rute yang dilingkari biru selalu " +
                    "kelihatan di atas chat: timezone, bahasa " +
                    "halaman, dan bukti IP. Di bawah ada 5 tab: " +
                    "Chat, Akun, File, Privasi, Setelan. Lonceng " +
                    "🔔 di kanan atas menghitung akun yang " +
                    "menunggu keputusanmu.",
                "Welcome! The Muse page is big in the middle. " +
                    "The blue-circled route chip is always " +
                    "visible above the chat: timezone, page " +
                    "language, and IP proof. Below are 5 tabs: " +
                    "Chat, Accounts, Files, Privacy, Settings. " +
                    "The 🔔 bell at the top right counts " +
                    "accounts waiting for your decision."
            )
        ),
        TourStep(
            s("2. Layar Akun", "2. The Accounts screen"),
            s(
                "Ini daftar akunmu, layar penuh. Tiap akun login " +
                    "sendiri dan tidak tercampur; status di bawah " +
                    "nama jujur: \"Sudah login\" atau \"Belum " +
                    "login\". Ketuk baris untuk berpindah. Switch " +
                    "hijau On/Off: On = bangun, Off = tidur hemat " +
                    "RAM (login tetap tersimpan). Cari dan chip " +
                    "filter nempel di atas, grup PIN lalu A–Z, " +
                    "baris ultra-compact tetap ringan walau akun " +
                    "puluhan.",
                "This is your account list, full-screen. Each " +
                    "account signs in separately and they never " +
                    "mix; the status under the name is honest: " +
                    "\"Signed in\" or \"Not signed in\". Tap a row " +
                    "to switch. The green On/Off switch: On = " +
                    "awake, Off = sleeping to save RAM (the login " +
                    "stays saved). Search and filter chips stick " +
                    "at the top, PIN group then A–Z, and the " +
                    "ultra-compact rows stay light even with " +
                    "dozens of accounts."
            )
        ),
        TourStep(
            s("3. Tambah akun", "3. Add an account"),
            s(
                "Mau akun kedua? Ketuk tombol \"+ Tambah akun\" " +
                    "yang dilingkari biru di bawah, beri nama, " +
                    "lalu login di halaman Muse seperti biasa. " +
                    "Di sebelahnya ada \"Tidurkan idle\" untuk " +
                    "menghemat RAM. Tombol \"…\" di tiap baris " +
                    "membuka menu akun: pin, email, cookie, " +
                    "ganti nama, hapus.",
                "Want a second account? Tap the blue-circled " +
                    "\"+ Add account\" button at the bottom, give " +
                    "it a name, then sign in on the Muse page as " +
                    "usual. Next to it is \"Sleep idle\" to save " +
                    "RAM. The \"…\" button on each row opens the " +
                    "account menu: pin, e-mail, cookies, rename, " +
                    "delete."
            )
        ),
        TourStep(
            s(
                "4. Titik radar + kotak keputusan",
                "4. Radar dots + decision inbox"
            ),
            s(
                "Titik warna di tiap baris: biru agent bekerja, " +
                    "hijau selesai belum dilihat, oranye diduga " +
                    "macet, merah menunggu persetujuanmu. Chip " +
                    "\"Perlu keputusan\" dan lonceng 🔔 " +
                    "mengumpulkan akun yang butuh kamu; ketuk " +
                    "akun untuk melompat ke halamannya. " +
                    "Persetujuan hanya bisa diklik di halaman " +
                    "Muse akun itu — tidak pernah dari daftar ini.",
                "The colored dot on each row: blue agent " +
                    "working, green done and unseen, orange " +
                    "possibly stuck, red waiting for your " +
                    "approval. The \"Needs decision\" chip and " +
                    "the 🔔 bell collect accounts that need you; " +
                    "tap an account to jump to its page. Approval " +
                    "can only be tapped on that Muse account " +
                    "page — never from this list."
            )
        ),
        TourStep(
            s("5. Privasi + switch VPN", "5. Privacy + the VPN switch"),
            s(
                "Tab Privasi berisi kartu rute, status, IP, dan " +
                    "switch VPN yang dilingkari biru. VPN tidak " +
                    "wajib. Kalau mau memakai: ketuk \"Impor " +
                    "file .conf\", pilih file .conf dari penyedia " +
                    "VPN-mu, lalu nyalakan switch VPN. Selama VPN " +
                    "menyambung atau gagal, halaman diblokir " +
                    "supaya IP aslimu tidak bocor (fail-closed " +
                    "selalu nyala).",
                "The Privacy tab holds the route card, status, " +
                    "IP, and the blue-circled VPN switch. The VPN " +
                    "is optional. To use it: tap \"Import .conf " +
                    "file\", pick the .conf file from your VPN " +
                    "provider, then turn the VPN switch on. While " +
                    "the VPN is connecting or has failed, pages " +
                    "are blocked so your real IP cannot leak " +
                    "(fail-closed is always on)."
            )
        ),
        TourStep(
            s("6. File, Setelan, lalu selesai", "6. Files, Settings, then done"),
            s(
                "Tab File berisi daftar unduhanmu. Tab Setelan " +
                    "ini berisi semuanya: Jalur internet, " +
                    "Privasi, Tes kebocoran, Bahasa, Pembaruan, " +
                    "Diagnostik, Unduhan, Notifikasi, dan Ulangi " +
                    "tour. Selesai — selamat memakai Muse Deck!",
                "The Files tab holds your downloads. This " +
                    "Settings tab holds everything else: Internet " +
                    "route, Privacy, Leak test, Language, " +
                    "Updates, Diagnostics, Downloads, " +
                    "Notifications, and Replay the tour. Done — " +
                    "enjoy Muse Deck!"
            )
        )
    )

    private fun showTourOverlay() {
        val frame = rootFrame ?: return
        if (tourOverlay != null) return
        val steps = tourSteps()
        val overlay = FrameLayout(this).apply {
            // Modal: ketukan di luar kartu tidak boleh mengoperasikan
            // tab/akun di belakang tour.
            isClickable = true
            isFocusable = true
        }
        // Kartu di bawah; area atas tetap tembus pandang supaya
        // elemen yang ditunjuk terlihat. Kartu sendiri menangkap ketuk.
        val cardView = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(card, 20, hairline)
            setPadding(dp(20), dp(16), dp(20), dp(16))
            elevation = dp(8).toFloat()
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            ).apply { setMargins(dp(12), dp(12), dp(12), dp(12)) }
        }
        val progressText = label("", 13f, bold = true, color = inkSecondary)
        val progress = ProgressBar(
            this, null, android.R.attr.progressBarStyleHorizontal
        ).apply {
            max = steps.size
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(6)
            ).apply { topMargin = dp(8) }
        }
        val titleText = label("", 21f, bold = true).apply {
            setPadding(0, dp(14), 0, dp(8))
            isSingleLine = false
            ellipsize = null
        }
        val bodyText = label("", 16f, color = inkSecondary).apply {
            setLineSpacing(0f, 1.25f)
            isSingleLine = false
            ellipsize = null
        }
        // Isi bisa di-scroll pada font besar; tombol selalu terlihat.
        val bodyScroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            addView(LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                addView(titleText)
                addView(bodyText)
            })
        }
        val backButton = smallButton(s("Kembali", "Back")).apply {
            textSize = 17f
            minHeight = dp(56)
            layoutParams = LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
            )
            setOnClickListener { showTourStep(tourStepIndex - 1) }
        }
        val skipButton = smallButton(s("Lewati", "Skip")).apply {
            textSize = 17f
            minHeight = dp(56)
            layoutParams = LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
            ).apply { marginStart = dp(10) }
            setOnClickListener { finishTour() }
        }
        val nextButton = smallButton(s("Lanjut", "Next")).apply {
            setTextColor(Color.WHITE)
            background = roundedBg(accent, 14)
            setTypeface(typeface, Typeface.BOLD)
            textSize = 19f
            minHeight = dp(64)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(12) }
            setOnClickListener {
                if (tourStepIndex == steps.lastIndex) finishTour()
                else showTourStep(tourStepIndex + 1)
            }
        }
        cardView.addView(progressText)
        cardView.addView(progress)
        cardView.addView(bodyScroll)
        val buttons = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(16), 0, 0)
        }
        buttons.addView(backButton)
        buttons.addView(skipButton)
        cardView.addView(buttons)
        cardView.addView(nextButton)
        overlay.addView(cardView)
        // Simpan referensi render di tag supaya showTourStep bisa
        // memperbarui kartu yang sama.
        overlay.tag = TourCard(progressText, progress, titleText, bodyText,
            backButton, nextButton, bodyScroll)
        tourOverlay = overlay
        frame.addView(
            overlay,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        showTourStep(0)
    }

    private class TourCard(
        val progressText: TextView,
        val progress: ProgressBar,
        val titleText: TextView,
        val bodyText: TextView,
        val backButton: Button,
        val nextButton: Button,
        val bodyScroll: ScrollView
    )

    private fun showTourStep(step: Int) {
        val overlay = tourOverlay ?: return
        val steps = tourSteps()
        tourStepIndex = tourStepAfter(step, 0, steps.size)
        val cardView = overlay.tag as TourCard
        cardView.progressText.text = s(
            "Langkah ${tourStepIndex + 1} dari ${steps.size}",
            "Step ${tourStepIndex + 1} of ${steps.size}"
        )
        cardView.progress.progress = tourStepIndex + 1
        cardView.titleText.text = steps[tourStepIndex].title
        cardView.bodyText.text = steps[tourStepIndex].body
        cardView.bodyScroll.scrollTo(0, 0)
        // Cap tinggi isi: di landscape/font besar kartu tidak boleh
        // mendorong tombol keluar layar; isi pendek tetap ringkas.
        cardView.bodyScroll.post {
            val cap = minOf(
                dp(320),
                (resources.displayMetrics.heightPixels * 0.42f).toInt()
            )
            val content = cardView.bodyScroll.getChildAt(0)?.height ?: 0
            val params = cardView.bodyScroll.layoutParams
            val target = if (content > cap) {
                cap
            } else {
                ViewGroup.LayoutParams.WRAP_CONTENT
            }
            if (params.height != target) {
                params.height = target
                cardView.bodyScroll.layoutParams = params
            }
        }
        cardView.backButton.visibility =
            if (tourStepIndex == 0) View.GONE else View.VISIBLE
        cardView.nextButton.text = if (tourStepIndex == steps.lastIndex) {
            s("Selesai", "Finish")
        } else {
            s("Lanjut", "Next")
        }
        // Tunjuk elemen nyata: tab berpindah mengikuti
        // langkah, kartu tour selalu di atas.
        clearTourHighlight()
        if (tourMode == TourMode.WHATS_NEW) {
            when (tourStepIndex) {
                0 -> {
                    showTab(DeckTab.CHAT)
                    routeChip?.let { highlightTourTarget(it) }
                }
                1 -> {
                    openHub(HubFilter.ALL)
                    hubChipsRow?.let { highlightTourTarget(it) }
                }
                else -> {
                    showTab(DeckTab.PRIVACY)
                    routeCard?.let { highlightTourTarget(it) }
                }
            }
        } else {
            when (tourStepIndex) {
                0 -> {
                    showTab(DeckTab.CHAT)
                    routeChip?.let { highlightTourTarget(it) }
                }
                1 -> {
                    openHub(HubFilter.ALL)
                    hubListView?.let { highlightTourTarget(it) }
                }
                2 -> {
                    openHub(HubFilter.ALL)
                    addAccountBtn?.let { highlightTourTarget(it) }
                }
                3 -> {
                    openHub(HubFilter.ALL)
                    hubChipsRow?.let { highlightTourTarget(it) }
                }
                4 -> {
                    showTab(DeckTab.PRIVACY)
                    highlightTourTarget(vpnSwitch)
                }
                else -> {
                    showTab(DeckTab.SETTINGS)
                    settingsPage?.let { highlightTourTarget(it) }
                }
            }
        }
        tourOverlay?.bringToFront()
    }

    private fun highlightTourTarget(target: View) {
        tourHighlighted = target to target.background
        target.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(14).toFloat()
            setColor(Color.argb(28, 0, 113, 227))
            setStroke(dp(3), accent)
        }
    }

    private fun clearTourHighlight() {
        tourHighlighted?.let { (view, bg) -> view.background = bg }
        tourHighlighted = null
    }

    private fun finishTour() {
        clearTourHighlight()
        tourOverlay?.let { (it.parent as? ViewGroup)?.removeView(it) }
        tourOverlay = null
        showTab(DeckTab.CHAT)
        if (tourMode == TourMode.FIRST_RUN) {
            // Pengguna baru sudah dapat fitur yang sama di tour
            // pertama: "Yang baru" tidak perlu tampil sesudahnya.
            store.whatsNewSeenVersion = WHATS_NEW_VERSION
        }
        val done = tourOnDone
        tourOnDone = null
        done?.invoke()
        // Cek pembaruan yang ditunda selama tour pertama.
        maybeAutoUpdateCheck()
    }

    private inner class DeckWebViewClient(
        private val accountId: String,
        private val isPopup: Boolean = false
    ) : WebViewClient() {
        private var popupNavigated = false
        override fun shouldOverrideUrlLoading(
            view: WebView?,
            request: WebResourceRequest?
        ): Boolean {
            val url = request?.url ?: return false
            // Sinyal tautan eksternal dari script halaman: buka di
            // browser sistem, halaman akun tidak berpindah.
            if (ExternalLinks.isSignalPath(url.path)) {
                // Hanya frame utama, dan hanya dari halaman
                // dalam-aplikasi atau ketukan sungguhan: halaman
                // luar/iframe tidak boleh melempar browser sistem
                // ke situs sembarang tanpa ketukan.
                if (request?.isForMainFrame != false &&
                    ExternalLinks.shouldOpenSignal(
                        view?.url?.let { Uri.parse(it).host },
                        request?.hasGesture() == true
                    )
                ) {
                    ExternalLinks.parseSignal(url.path)?.let {
                        openExternal(Uri.parse(it))
                    }
                }
                return true
            }
            // Popup yang navigasi pertamanya ke host luar adalah
            // tautan target=_blank, bukan popup login: lempar ke
            // browser sistem dan tutup popup-nya.
            if (isPopup && !popupNavigated &&
                (url.scheme == "http" || url.scheme == "https") &&
                !isInAppHost(url.host)
            ) {
                popupNavigated = true
                openExternal(url)
                mainHandler.post { closePopup() }
                return true
            }
            if (isPopup) popupNavigated = true
            if (url.scheme != "http" && url.scheme != "https") {
                // Deep-link intent:// (mis. ajakan buka aplikasi Muse)
                // jangan lempar keluar: sesi akun harus tetap di sini.
                if (url.scheme == "intent") return true
                openExternal(url)
                return true
            }
            if (isInAppHost(url.host)) return false
            // Redirect otomatis (tanpa sentuhan pengguna) ke host luar
            // jangan melempar ke browser sistem: halaman pendaratan
            // muse.ai bisa redirect sendiri dan sesi akun hilang dari
            // aplikasi. Ketukan pengguna pada tautan luar tetap dibuka
            // di browser sistem.
            if (request?.hasGesture() != true) return false
            openExternal(url)
            return true
        }

        override fun shouldInterceptRequest(
            view: WebView?,
            request: WebResourceRequest?
        ): WebResourceResponse? {
            // Fail-closed lapis kedua: selama VPN menyambung/gagal, tidak ada
            // satu pun muatan (halaman, fetch, websocket upgrade HTTP) yang
            // boleh keluar dengan IP asli.
            if (vpnState.blocked) {
                return WebResourceResponse(
                    "text/plain", "utf-8", ByteArrayInputStream(ByteArray(0))
                )
            }
            // Hanya emulator CI (debug): file unduhan artifact-like
            // lokal dengan Content-Disposition attachment supaya
            // DownloadListener sungguhan terpicu. Fail-closed di atas
            // tetap menang saat VPN memblokir.
            if (testArtifact && request?.url?.host == "muse.ai" &&
                request.url.path == "/artifact-download.txt"
            ) {
                return WebResourceResponse(
                    "text/plain", "utf-8", 200, "OK",
                    mapOf(
                        "Content-Disposition" to
                            "attachment; filename=artifact-download.txt"
                    ),
                    ByteArrayInputStream("artifact uji\n".toByteArray())
                )
            }
            return null
        }

        override fun onPageFinished(view: WebView?, url: String?) {
            progressBar.visibility = View.INVISIBLE
            if (isPopup) {
                popupLastHost = url?.let { Uri.parse(it).host }
            }
            if (view != null && !WebViewFeature.isFeatureSupported(
                    WebViewFeature.DOCUMENT_START_SCRIPT
                )
            ) {
                // Best-effort di WebView lama: script isolasi tetap
                // dipasang walau terlambat (bukan document-start).
                view.evaluateJavascript(
                    isolationScript(currentEffectiveIsolation()) +
                        ExternalLinks.initScript + "(function(){try{var o=URL.revokeObjectURL;URL.revokeObjectURL=function(u){setTimeout(function(){try{o.call(URL,u)}catch(e){}},30000)}}catch(e){}})();" + museCompactCssJs,
                    null
                )
            }
            flushCookies()
            touchAccount(accountId, url)
            if (view != null) {
                maybeAutofillEmail(view, accountId)
                // Status login dari bukti halaman; SPA Muse
                // merender form/chat belakangan, probe diulang.
                probeSessionStatus(view, accountId)
                if (!isPopup) probeAgentStatus(view, accountId)
                for (delayMs in longArrayOf(2_500L, 6_000L)) {
                    mainHandler.postDelayed(
                        {
                            if (view.isAttachedToWindow) {
                                probeSessionStatus(view, accountId)
                            }
                            if (!isPopup &&
                                webViews[accountId] === view
                            ) {
                                probeAgentStatus(view, accountId)
                            }
                        },
                        delayMs
                    )
                }
            }
        }
    }

    private inner class DeckWebChromeClient(
        private val accountId: String,
        private val isPopup: Boolean = false
    ) : WebChromeClient() {
        override fun onProgressChanged(view: WebView?, newProgress: Int) {
            progressBar.progress = newProgress
            progressBar.visibility =
                if (newProgress in 1..99) View.VISIBLE else View.INVISIBLE
        }

        override fun onCreateWindow(
            view: WebView?,
            isDialog: Boolean,
            isUserGesture: Boolean,
            resultMsg: android.os.Message?
        ): Boolean {
            if (vpnState.blocked) {
                // Fail-closed: popup kosong yang tidak bisa dimuat
                // hanya membingungkan; tolak dan jelaskan.
                toast(
                    s(
                        "Popup ditahan: VPN belum terbukti tersambung " +
                            "(fail-closed).",
                        "Popup held: the VPN is not proven connected " +
                            "yet (fail-closed)."
                    )
                )
                return false
            }
            val transport = resultMsg?.obj as? WebView.WebViewTransport
                ?: return false
            // Popup auth (Google/Facebook/Apple) di profil akun yang sama.
            // Popup sebelumnya ditutup dulu: dua popup bertumpuk
            // membocorkan WebView dan membingungkan Back.
            closePopup()
            val popup = WebView(this@MainActivity)
            if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                WebViewCompat.setProfile(popup, profileName(accountId))
                val profile =
                    ProfileStore.getInstance().getOrCreateProfile(profileName(accountId))
                profile.cookieManager.setAcceptThirdPartyCookies(popup, true)
            }
            configureWebView(popup, accountId, isPopup = true)
            popupWebView = popup
            popupAccountId = accountId
            popupLastHost = null
            popupDialog = AlertDialog.Builder(this@MainActivity)
                .setView(popup)
                .setOnDismissListener { closePopup() }
                .show()
            transport.webView = popup
            resultMsg?.sendToTarget()
            return true
        }

        override fun onCloseWindow(window: WebView?) {
            val owner = popupAccountId
            val lastHost = popupLastHost
            closePopup()
            // Reload hanya bila popup auth benar-benar mendarat di
            // host login/Muse untuk akun yang sedang aktif. Popup
            // tautan luar yang ditutup tidak boleh membuang draft
            // ketikan di halaman akun.
            if (!vpnState.blocked && owner != null &&
                owner == activeAccountId && isInAppHost(lastHost)
            ) {
                activeWebView()?.reload()
            }
        }

        override fun onShowFileChooser(
            webView: WebView?,
            filePathCallback: ValueCallback<Array<Uri>>?,
            fileChooserParams: FileChooserParams?
        ): Boolean {
            this@MainActivity.filePathCallback?.onReceiveValue(null)
            this@MainActivity.filePathCallback = filePathCallback
            this@MainActivity.fileChooserAccountId = accountId
            this@MainActivity.fileChooserFromPopup = isPopup
            val intent = fileChooserParams?.createIntent()
            if (intent == null) {
                this@MainActivity.filePathCallback = null
                this@MainActivity.fileChooserAccountId = null
                this@MainActivity.fileChooserFromPopup = false
                filePathCallback?.onReceiveValue(null)
                return false
            }
            return try {
                fileChooserLauncher.launch(intent)
                true
            } catch (e: Exception) {
                // Tidak ada pemilih file: callback wajib dijawab null,
                // kalau tidak halaman menunggu selamanya.
                this@MainActivity.filePathCallback = null
                this@MainActivity.fileChooserAccountId = null
                this@MainActivity.fileChooserFromPopup = false
                filePathCallback?.onReceiveValue(null)
                false
            }
        }

        override fun onPermissionRequest(request: PermissionRequest?) {
            if (request == null) return
            handleMediaPermissionRequest(accountId, request, isPopup)
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest?) {
            if (request == null) return
            // Halaman membatalkan request (mis. navigasi): tutup dialog
            // yang sedang tampil, jangan grant apa pun.
            if (pendingMedia?.request == request) {
                pendingMedia?.cancelled = true
                if (mediaDialog != null) {
                    pendingMedia = null
                    mediaDialog?.dismiss()
                    mediaDialog = null
                    processNextMediaRequest()
                }
                // Tanpa dialog = fase runtime permission; hasil
                // launcher menutupnya tanpa grant (cancelled).
            } else {
                mediaQueue.removeAll { it.request == request }
            }
        }

        override fun onGeolocationPermissionsShowPrompt(
            origin: String?,
            callback: GeolocationPermissions.Callback?
        ) {
            // Lokasi selalu ditolak, tanpa prompt.
            callback?.invoke(origin, false, false)
        }

        override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
            val message = consoleMessage?.message() ?: return false
            if ((testMediaKind != null || testAutofill || testArtifact) &&
                message.startsWith("MUSEDECK_TEST ")
            ) {
                val result = message.removePrefix("MUSEDECK_TEST ") +
                    if (testArtifact) {
                        " route=" + vpnState.status.name.lowercase()
                    } else {
                        ""
                    }
                runOnUiThread {
                    testResultText?.text = getString(R.string.test_result, result)
                }
                return true
            }
            return false
        }
    }

    // ---------------- Izin mikrofon/kamera ----------------

    private fun runtimePermissionFor(kind: MediaKind): String = when (kind) {
        MediaKind.AUDIO -> Manifest.permission.RECORD_AUDIO
        MediaKind.VIDEO -> Manifest.permission.CAMERA
    }

    private fun hasRuntimePermission(kind: MediaKind): Boolean =
        ContextCompat.checkSelfPermission(
            this, runtimePermissionFor(kind)
        ) == PackageManager.PERMISSION_GRANTED

    private fun handleMediaPermissionRequest(
        accountId: String,
        request: PermissionRequest,
        fromPopup: Boolean = false
    ) {
        val host = request.origin?.host?.lowercase()?.trimEnd('.')
        val kinds = mediaKindsIn(request.resources.toList())
        // Hanya muse.ai (+subdomain) yang boleh memicu prompt, dan
        // hanya untuk audio/video. Host/resource lain: deny diam-diam.
        if (!isMediaHostAllowed(host) || kinds.isEmpty() || host == null) {
            request.deny()
            return
        }
        mediaQueue.addLast(
            PendingMediaRequest(request, accountId, host, kinds, fromPopup)
        )
        processNextMediaRequest()
    }

    private fun processNextMediaRequest() {
        if (pendingMedia != null || mediaQueue.isEmpty()) return
        pendingMedia = mediaQueue.removeFirst()
        advanceMediaRequest()
    }

    /** Putuskan jenis berikutnya: tersimpan, atau dialog per jenis. */
    private fun advanceMediaRequest() {
        val pending = pendingMedia ?: return
        while (pending.index < pending.kinds.size) {
            val kind = pending.kinds[pending.index]
            val stored = store.mediaDecision(pending.accountId, pending.host, kind)
            when (mediaAction(pending.host, stored)) {
                MediaAction.GRANT_STORED -> {
                    pending.approved.add(kind)
                    pending.index++
                }
                MediaAction.DENY_STORED, MediaAction.DENY_HOST -> pending.index++
                MediaAction.PROMPT -> {
                    showMediaPermissionDialog(pending, kind)
                    return
                }
            }
        }
        // Semua jenis diputuskan pengguna/tersimpan. Runtime permission
        // Android diminta hanya untuk yang disetujui dan belum dimiliki.
        if (pending.approved.isEmpty()) {
            finishMediaRequest(pending, emptyMap())
            return
        }
        val needed = pending.approved
            .filter { !hasRuntimePermission(it) }
            .map { runtimePermissionFor(it) }
            .distinct()
        if (needed.isEmpty()) {
            finishMediaRequest(pending, emptyMap())
        } else {
            mediaRuntimeLauncher.launch(needed.toTypedArray())
        }
    }

    private fun showMediaPermissionDialog(
        pending: PendingMediaRequest,
        kind: MediaKind
    ) {
        val accountName = accounts.firstOrNull { it.id == pending.accountId }?.name
            ?: s("Akun ini", "This account")
        val kindLower = mediaKindLabel(kind).lowercase()
        var decided = false
        fun choose(choice: MediaUserChoice?) {
            if (decided) return
            decided = true
            mediaDialog = null
            if (pendingMedia != pending) return
            if (choice != null) {
                val outcome = applyMediaChoice(choice)
                outcome.store?.let { decision ->
                    store.saveMediaDecision(
                        pending.accountId, pending.host, kind, decision
                    )
                }
                if (outcome.grantNow) pending.approved.add(kind)
            }
            // Batal (tombol kembali/ketuk luar) = tolak jenis ini saja,
            // tanpa menyimpan keputusan.
            pending.index++
            advanceMediaRequest()
        }
        mediaDialog = choiceDialog(
            title = s("Izinkan $kindLower?", "Allow $kindLower?"),
            message = s(
                "Akun \"$accountName\" — ${pending.host} meminta akses " +
                    "$kindLower (mis. voice input). Pilihan selalu/blokir " +
                    "tersimpan untuk akun ini dan bisa dicabut di tab Privasi, lalu Privasi / isolasi. " +
                    "WebRTC dan lokasi tetap diblokir.",
                "Account \"$accountName\" — ${pending.host} is asking for " +
                    "$kindLower access (e.g. voice input). Always/block " +
                    "choices are saved for this account and can be revoked " +
                    "in Settings, then Privacy. WebRTC and location stay blocked."
            ),
            choices = listOf(
                s("Izinkan sekali", "Allow once"),
                s("Selalu izinkan untuk akun ini", "Always allow for this account"),
                s("Blokir", "Block")
            ),
            negativeLabel = null,
            onCancel = { choose(null) }
        ) { which ->
            choose(
                when (which) {
                    0 -> MediaUserChoice.ONCE
                    1 -> MediaUserChoice.ALWAYS
                    else -> MediaUserChoice.BLOCK
                }
            )
        }
    }

    /**
     * Grant ke WebView hanya resource audio/video yang disetujui DAN
     * runtime permission-nya diberikan. Selain itu deny.
     */
    private fun finishMediaRequest(
        pending: PendingMediaRequest,
        runtimeGrants: Map<String, Boolean>
    ) {
        if (pendingMedia == pending) pendingMedia = null
        if (pending.cancelled) {
            pending.request.deny()
            processNextMediaRequest()
            return
        }
        val grantedKinds = pending.approved.filter { kind ->
            hasRuntimePermission(kind) ||
                runtimeGrants[runtimePermissionFor(kind)] == true
        }.toSet()
        val resources = grantedResources(
            pending.request.resources.toList(), grantedKinds
        )
        if (resources.isEmpty()) {
            pending.request.deny()
            if (pending.approved.isNotEmpty()) {
                // Pengguna setuju di dialog aplikasi, tapi izin Android
                // ditolak: jelaskan jalan keluarnya, jangan diam.
                val labels = pending.approved.joinToString(s(" dan ", " and ")) {
                    mediaKindLabel(it).lowercase()
                }
                val deniedDialog = AlertDialog.Builder(this)
                    .setTitle(s("Izin Android ditolak", "Android permission denied"))
                    .setMessage(
                        s(
                            "Muse Deck belum diizinkan Android memakai $labels, " +
                                "jadi permintaan situs ditolak. Izinkan di " +
                                "Settings HP → Aplikasi → Muse Deck → Izin, " +
                                "lalu coba lagi.",
                            "Android has not allowed Muse Deck to use the " +
                                "$labels, so the site request was denied. " +
                                "Allow it in phone Settings → Apps → " +
                                "Muse Deck → Permissions, then try again."
                        )
                    )
                    .setPositiveButton(s("Buka Settings", "Open Settings")) { _, _ ->
                        try {
                            startActivity(
                                Intent(
                                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                    Uri.parse("package:$packageName")
                                )
                            )
                        } catch (e: Exception) {
                            toast(s("Settings tidak bisa dibuka dari sini.",
                                "Settings cannot be opened from here."))
                        }
                    }
                    .setNegativeButton(s("Tutup", "Close"), null)
                    .create()
                // Request berikutnya menunggu dialog ini ditutup,
                // bukan menumpuk dialog izin di atasnya.
                deniedDialog.setOnDismissListener {
                    processNextMediaRequest()
                }
                deniedDialog.show()
                return
            }
        } else {
            pending.request.grant(resources.toTypedArray())
        }
        processNextMediaRequest()
    }

    /** Halaman uji emulator (debug saja), origin muse.ai. */
    private fun debugMediaTestPage(kind: MediaKind): String {
        val constraints = if (kind == MediaKind.AUDIO) {
            "{ audio: true }"
        } else {
            "{ video: true }"
        }
        val permName = if (kind == MediaKind.AUDIO) "microphone" else "camera"
        return """
            <!doctype html><html><body>
            <h1>Tes ${mediaKindLabel(kind).lowercase()} Muse Deck</h1>
            <button onclick="run()" style="font-size:28px;padding:24px">
              Mulai tes ${mediaKindLabel(kind).lowercase()}
            </button>
            <p id="out">menunggu</p>
            <script>
            async function run() {
              var rtc = 'RTC tidak diblokir';
              try { new RTCPeerConnection(); } catch (e) { rtc = 'RTC diblokir'; }
              var perm = 'query-gagal';
              try {
                perm = (await navigator.permissions.query(
                  { name: '$permName' })).state;
              } catch (e) {}
              try {
                var stream = await navigator.mediaDevices.getUserMedia($constraints);
                stream.getTracks().forEach(function (t) { t.stop(); });
                report('OK perm=' + perm + ' ' + rtc);
              } catch (e) {
                report('ERROR ' + e.name + ' perm=' + perm + ' ' + rtc);
              }
            }
            function report(msg) {
              document.getElementById('out').textContent = msg;
              console.log('MUSEDECK_TEST ' + msg);
            }
            window.__musedeckTest = run;
            run();
            </script></body></html>
        """.trimIndent()
    }

    private class PendingBlobDownload(
        val suggestedName: String?,
        val mime: String?,
        val tempFile: File,
        val share: Boolean = false
    ) {
        var nextSeq = 0
        var totalBytes = 0L
        val out: OutputStream = FileOutputStream(tempFile)
    }

    /**
     * Receives blob: download bytes streamed from the page. Only ids
     * created by [DeckDownloadListener] are accepted, in order, with
     * a size cap; the page cannot start a save on its own.
     */
    private inner class BlobDownloadBridge {
        @JavascriptInterface
        fun name(url: String, fileName: String) {
            // Halaman mana pun bisa memanggil bridge ini: batasi
            // ukuran dan skema, dan jangan hapus semua nama sah
            // hanya karena satu halaman membanjiri.
            if (url.length > 4096 || fileName.length > 255) return
            if (!url.startsWith("blob:") && !url.startsWith("data:") &&
                !url.startsWith("http://") && !url.startsWith("https://")
            ) {
                return
            }
            if (pendingDownloadNames.size > 64) {
                pendingDownloadNames.keys.firstOrNull()?.let {
                    pendingDownloadNames.remove(it)
                }
            }
            if (fileName.isNotBlank()) {
                pendingDownloadNames[url] = fileName
            }
        }

        @JavascriptInterface
        fun chunk(id: String, seq: Int, base64: String) {
            val pending = pendingBlobDownloads[id] ?: return
            synchronized(pending) {
                if (seq != pending.nextSeq) return
                val bytes = try {
                    Base64.decode(base64, Base64.DEFAULT)
                } catch (e: Exception) {
                    failBlobDownload(id, "base64")
                    return
                }
                pending.totalBytes += bytes.size
                if (pending.totalBytes > MAX_DOWNLOAD_BYTES) {
                    failBlobDownload(id, "too-large")
                    return
                }
                try {
                    pending.out.write(bytes)
                } catch (e: Exception) {
                    // Disk penuh dsb: jangan crash thread bridge JS.
                    failBlobDownload(id, "write-failed")
                    return
                }
                pending.nextSeq++
            }
        }

        @JavascriptInterface
        fun done(id: String, expectedBytes: Long, expectedChunks: Int) {
            val pending = pendingBlobDownloads[id] ?: return
            val complete = synchronized(pending) {
                blobDownloadComplete(
                    pending.totalBytes, expectedBytes,
                    pending.nextSeq, expectedChunks
                )
            }
            if (!complete) {
                failBlobDownload(id, "incomplete")
                return
            }
            pendingBlobDownloads.remove(id)
            io.execute {
                try {
                    synchronized(pending) { pending.out.close() }
                    val saved = saveDownloadStream(
                        pending.suggestedName, pending.mime
                    ) { pending.tempFile.inputStream() }
                    onDownloadSaved(saved, pending.share)
                } catch (e: Exception) {
                    onDownloadFailed(e)
                } finally {
                    pending.tempFile.delete()
                }
            }
        }

        @JavascriptInterface
        fun fail(id: String, reason: String) {
            failBlobDownload(id, reason)
        }
    }

    private fun failBlobDownload(id: String, rawReason: String) {
        // Alasan datang dari halaman: batasi dan bersihkan sebelum
        // ditampilkan di dialog.
        val reason = rawReason.replace(Regex("[\\u0000-\\u001f\\u007f]"), " ")
            .take(160)
        val pending = pendingBlobDownloads.remove(id) ?: return
        EventNotifications.cancelDownloadProgress(this)
        try {
            synchronized(pending) { pending.out.close() }
        } catch (e: Exception) {
            // Already closed; the temp file is deleted below.
        }
        pending.tempFile.delete()
        AppLog.log("download_failed blob")
        runOnUiThread {
            errorDialog(
                s("Download gagal", "Download failed"),
                s(
                    "File dari halaman tidak bisa diambil ($reason). " +
                        "Coba lagi, atau buka di desktop untuk file ini.",
                    "The file could not be read from the page " +
                        "($reason). Try again, or open it on desktop."
                )
            )
        }
    }

    private inner class DeckDownloadListener(
        private val accountId: String
    ) : DownloadListener {
        override fun onDownloadStart(
            url: String?,
            userAgent: String?,
            contentDisposition: String?,
            mimetype: String?,
            contentLength: Long
        ) {
            if (url.isNullOrEmpty()) {
                toast(s("Download gagal: alamat kosong.",
                    "Download failed: empty address."))
                return
            }
            val suggested = pendingDownloadNames.remove(url)
                ?: contentDispositionFileName(contentDisposition)
                ?: URLUtil.guessFileName(url, contentDisposition, mimetype)
            when {
                url.startsWith("blob:") ->
                    startBlobDownload(accountId, url, suggested, mimetype)
                url.startsWith("data:") ->
                    startDataDownload(url, suggested, mimetype)
                url.startsWith("http://") || url.startsWith("https://") -> {
                    if (vpnState.blocked) {
                        // Fail-closed: no traffic while the route is
                        // unproven, downloads included.
                        toast(s(
                            "Download ditahan: VPN belum terbukti " +
                                "tersambung (fail-closed).",
                            "Download held: the VPN is not proven " +
                                "connected yet (fail-closed)."
                        ))
                        return
                    }
                    startHttpDownload(
                        accountId, url, userAgent, suggested, mimetype
                    )
                }
                else -> toast(s(
                    "Download jenis ini belum didukung di Android.",
                    "This kind of download is not supported on " +
                        "Android yet."
                ))
            }
        }
    }

    private fun downloadTimestamp(): String =
        SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())

    private fun toastDownloadStarted(suggested: String?, mime: String?) {
        val label = meaningfulDownloadName(suggested)
            ?: "muse-${when {
                mime?.startsWith("video/") == true -> "video"
                mime?.startsWith("image/") == true -> "image"
                else -> "download"
            }}.${mimeToExt(mime) ?: "bin"}"
        toast(s(
            "Mengunduh $label…",
            "Downloading $label…"
        ))
    }

    private fun startBlobDownload(
        accountId: String,
        blobUrl: String,
        suggested: String?,
        mime: String?,
        share: Boolean = false
    ) {
        // Blob URL terikat origin/profil akunnya: jangan fetch dari
        // popup akun lain.
        val web = webViews[accountId]
            ?: popupWebView?.takeIf { popupAccountId == accountId }
        if (web == null) {
            toast(s("Download gagal: halaman tidak ditemukan.",
                "Download failed: page not found."))
            return
        }
        val id = UUID.randomUUID().toString()
        val temp = File(cacheDir, "blob-download-$id.part")
        pendingBlobDownloads[id] =
            PendingBlobDownload(suggested, mime, temp, share)
        toastDownloadStarted(suggested, mime)
        // Stream the blob out of the page in 256 KiB base64 chunks.
        val script = """
            (function() {
              var id = '$id';
              fetch(${org.json.JSONObject.quote(blobUrl)})
                .then(function(r) { return r.blob(); })
                .then(function(blob) {
                  var reader = blob.stream().getReader();
                  var seq = 0;
                  function pump() {
                    reader.read().then(function(res) {
                      if (res.done) {
                        MuseDeckDownload.done(id, blob.size, seq);
                        return;
                      }
                      var bytes = res.value;
                      var bin = '';
                      for (var i = 0; i < bytes.length; i += 8192) {
                        bin += String.fromCharCode.apply(null,
                          bytes.subarray(i, i + 8192));
                      }
                      MuseDeckDownload.chunk(id, seq++, btoa(bin));
                      pump();
                    }).catch(function(e) {
                      MuseDeckDownload.fail(id, String(e));
                    });
                  }
                  pump();
                })
                .catch(function(e) {
                  MuseDeckDownload.fail(id, String(e));
                });
            })();
        """.trimIndent()
        web.evaluateJavascript(script, null)
        // A page that never answers must not leak the pending entry.
        mainHandler.postDelayed({
            if (pendingBlobDownloads.containsKey(id)) {
                failBlobDownload(id, "timeout")
            }
        }, 10 * 60_000L)
    }

    private fun startDataDownload(
        dataUrl: String,
        suggested: String?,
        mime: String?,
        share: Boolean = false
    ) {
        toastDownloadStarted(suggested, mime)
        io.execute {
            try {
                val comma = dataUrl.indexOf(',')
                if (comma < 0) throw IllegalStateException("data URL")
                val header = dataUrl.substring(5, comma)
                val dataMime = header.substringBefore(';')
                    .ifEmpty { mime }
                val payload = dataUrl.substring(comma + 1)
                // Tolak sebelum decode: data URL raksasa tidak boleh
                // menghabiskan memori dulu baru kena cap ukuran.
                if (payload.length > MAX_DOWNLOAD_BYTES * 4 / 3 + 1024) {
                    throw IllegalStateException("too-large")
                }
                val bytes = if (header.lowercase().contains(";base64")) {
                    Base64.decode(payload, Base64.DEFAULT)
                } else {
                    java.net.URLDecoder.decode(
                        payload.replace("+", "%2B"), "UTF-8"
                    ).toByteArray(Charsets.UTF_8)
                }
                if (bytes.size > MAX_DOWNLOAD_BYTES) {
                    throw IllegalStateException("too-large")
                }
                val saved = saveDownloadStream(suggested, dataMime) {
                    ByteArrayInputStream(bytes)
                }
                onDownloadSaved(saved, share)
            } catch (e: Exception) {
                onDownloadFailed(e) {
                    startDataDownload(dataUrl, suggested, mime, share)
                }
            }
        }
    }

    private fun startHttpDownload(
        accountId: String,
        url: String,
        userAgent: String?,
        suggested: String?,
        mime: String?,
        share: Boolean = false
    ) {
        toastDownloadStarted(suggested, mime)
        if (testArtifact) {
            testResultText?.append(
                getString(
                    R.string.test_download_started,
                    meaningfulDownloadName(suggested) ?: suggested ?: ""
                )
            )
        }
        io.execute {
            try {
                val saved = if (testArtifact &&
                    url.endsWith("/artifact-download.txt")
                ) {
                    // Emulator only: the intercept-served test file
                    // has no real server behind it.
                    saveDownloadStream(suggested, mime) {
                        ByteArrayInputStream(
                            "artifact uji\n".toByteArray()
                        )
                    }
                } else {
                    downloadHttpToFolder(
                        accountId, url, userAgent, suggested, mime
                    )
                }
                onDownloadSaved(saved, share)
            } catch (e: Exception) {
                onDownloadFailed(e) {
                    startHttpDownload(
                        accountId, url, userAgent, suggested, mime, share
                    )
                }
            }
        }
    }

    private data class SavedDownload(
        val fileName: String, val location: String,
        val uri: String? = null, val mime: String? = null
    )

    private fun onDownloadSaved(saved: SavedDownload, share: Boolean = false) {
        AppLog.log("download_done")
        // Progress ongoing dicabut dulu; notifikasi selesai (bila
        // nyala) menggantikannya dengan ID yang sama.
        EventNotifications.cancelDownloadProgress(this)
        store.recordRecentDownload(
            saved.fileName, saved.location, saved.uri, saved.mime
        )
        EventNotifications.notifyDownloadDone(
            this, store, saved.fileName, saved.location,
            saved.uri, saved.mime
        )
        runOnUiThread {
            refreshFiles()
            if (currentTab == DeckTab.PRIVACY) refreshPrivacy()
            toast(s(
                "Tersimpan: ${saved.fileName} di ${saved.location}. " +
                    "Lihat di tab File.",
                "Saved: ${saved.fileName} in ${saved.location}. " +
                    "See it in the Files tab."
            ))
            if (share) {
                shareDownload(saved.uri, saved.mime, saved.fileName)
            }
        }
    }

    private fun onDownloadFailed(
        e: Exception, retry: (() -> Unit)? = null
    ) {
        AppLog.log("download_failed")
        EventNotifications.cancelDownloadProgress(this)
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            val builder = AlertDialog.Builder(this)
                .setTitle(s("Download gagal", "Download failed"))
                .setMessage(s(
                    "Tidak bisa mengunduh file: " +
                        (e.message ?: "alasan tidak dikenal") +
                        ". Periksa koneksi/VPN, lalu coba lagi. " +
                        "Kalau tetap gagal, minta Muse mengirim " +
                        "link download-nya, atau minta file " +
                        "dibagikan ke Google Drive.",
                    "Could not download the file: " +
                        localizeErrorMessage(e.message, uiLang) +
                        ". Check the connection/VPN, then try " +
                        "again. If it keeps failing, ask Muse " +
                        "to send a download link, or to share " +
                        "the file to Google Drive."
                ))
                .setNegativeButton(s("Tutup", "Close"), null)
            if (retry != null) {
                builder.setPositiveButton(
                    s("Coba lagi", "Try again")
                ) { _, _ -> retry() }
            }
            builder.show()
        }
    }

    private fun cookieHeader(accountId: String, url: String): String? = try {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            ProfileStore.getInstance()
                .getOrCreateProfile(profileName(accountId))
                .cookieManager.getCookie(url)
        } else {
            CookieManager.getInstance().getCookie(url)
        }
    } catch (e: Exception) {
        null
    }

    private fun flushCookies() {
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                for (account in accounts) {
                    ProfileStore.getInstance()
                        .getProfile(profileName(account.id))
                        ?.cookieManager?.flush()
                }
            } else {
                CookieManager.getInstance().flush()
            }
        } catch (e: Exception) {
            // Flush gagal bukan alasan crash; cookie tetap di memori profil.
        }
    }

    private fun closePopup() {
        cancelFileChooserFor(null, true)
        val queuedPopup = mediaQueue.filter { it.fromPopup }
        mediaQueue.removeAll(queuedPopup)
        for (item in queuedPopup) item.request.deny()
        val pendingPopup = pendingMedia
        if (pendingPopup != null && pendingPopup.fromPopup) {
            pendingPopup.cancelled = true
            if (mediaDialog != null) {
                pendingMedia = null
                mediaDialog?.dismiss()
                mediaDialog = null
                pendingPopup.request.deny()
                processNextMediaRequest()
            }
        }
        popupDialog?.setOnDismissListener(null)
        popupDialog?.dismiss()
        popupDialog = null
        popupWebView?.destroy()
        popupWebView = null
        popupAccountId = null
        popupLastHost = null
    }

    private fun isInAppHost(host: String?): Boolean {
        if (host == null) return false
        val h = host.lowercase().trimEnd('.')
        return IN_APP_HOST_SUFFIXES.any { h == it || h.endsWith(".$it") }
    }

    private fun openExternal(uri: Uri) {
        // http/https ke browser sistem; mailto/tel/sms ke aplikasi
        // bawaannya (tautan email/telepon di halaman Muse tidak
        // boleh mati diam-diam). Skema lain (file:, intent:,
        // handler sembarang) ditolak.
        if (uri.scheme !in setOf("http", "https", "mailto", "tel", "sms")) {
            return
        }
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (e: Exception) {
            toast(s("Tidak ada aplikasi untuk membuka tautan ini.",
                "No app can open this link."))
        }
    }

    private fun stopAllLoading() {
        for (web in webViews.values) web.stopLoading()
        popupWebView?.stopLoading()
    }

    // ---------------- Dialog akun & profil ----------------

    private fun nameInputDialog(
        title: String,
        initial: String,
        positive: String,
        onOk: (String) -> Unit
    ) {
        if (isFinishing || isDestroyed) return
        val input = EditText(this).apply {
            setText(initial)
            setSelection(text.length)
            hint = s("Nama", "Name")
        }
        val pad = dp(20)
        val container = LinearLayout(this).apply {
            setPadding(pad, dp(8), pad, 0)
            addView(input)
        }
        AlertDialog.Builder(this)
            .setTitle(title)
            .setView(container)
            .setPositiveButton(positive) { _, _ -> onOk(sanitizeName(input.text.toString())) }
            .setNegativeButton(s("Batal", "Cancel"), null)
            .show()
    }

    private fun addAccountDialog() {
        if (!multiProfileSupported) {
            toast(
                s(
                    "HP ini tidak mendukung profil terpisah; akun tambahan " +
                        "tidak aman di sini.",
                    "This phone does not support separate profiles; extra " +
                        "accounts are not safe here."
                )
            )
            return
        }
        nameInputDialog(
            s("Tambah akun", "Add account"),
            s("Akun ${accounts.size + 1}", "Account ${accounts.size + 1}"),
            s("Tambah", "Add")
        ) { name ->
            val account = Account(UUID.randomUUID().toString(), name)
            accounts.add(account)
            saveAccounts()
            switchAccount(account.id)
            renderAccounts()
        }
    }

    private fun accountMenuDialog(account: Account? = accounts.firstOrNull { it.id == activeAccountId }) {
        if (account == null) return
        val index = accounts.indexOfFirst { it.id == account.id }
        val items = mutableListOf(
            s("Info akun", "Account info"),
            if (account.pinned) {
                s("Lepas pin", "Unpin")
            } else {
                s("Pin di atas", "Pin on top")
            },
            s("Ganti nama akun", "Rename account"),
            s("Email login", "Login email"),
            s("Cookie sesi", "Session cookies"),
            if (account.sleeping) {
                s("Bangunkan akun", "Wake account")
            } else {
                s("Tidurkan akun (hemat RAM)", "Sleep account (save RAM)")
            }
        )
        if (index > 0) items.add(s("Pindah lebih awal", "Move earlier"))
        if (index in 0 until accounts.size - 1) {
            items.add(s("Pindah lebih akhir", "Move later"))
        }
        items.add(s("Hapus akun", "Delete account"))
        val title = if (account.email.isEmpty()) {
            account.name
        } else {
            "${account.name} — ${account.email}"
        }
        AlertDialog.Builder(this)
            .setTitle(title)
            .setItems(items.toTypedArray()) { _, which ->
                when (items[which]) {
                    s("Ganti nama akun", "Rename account") ->
                        nameInputDialog(
                            s("Ganti nama akun", "Rename account"),
                            account.name, s("Simpan", "Save")
                        ) { name ->
                            account.name = name
                            saveAccounts()
                            renderAccounts()
                        }
                    s("Info akun", "Account info") -> accountInfoDialog(account)
                    s("Pin di atas", "Pin on top"),
                    s("Lepas pin", "Unpin") -> togglePin(account)
                    s("Email login", "Login email") -> emailDialog(account)
                    s("Cookie sesi", "Session cookies") -> cookieDialog(account)
                    s("Tidurkan akun (hemat RAM)", "Sleep account (save RAM)") ->
                        sleepAccount(account)
                    s("Bangunkan akun", "Wake account") -> wakeAccount(account)
                    s("Pindah lebih awal", "Move earlier") ->
                        moveAccount(account, -1)
                    s("Pindah lebih akhir", "Move later") ->
                        moveAccount(account, +1)
                    else -> confirmDeleteAccount(account)
                }
            }
            .setNegativeButton(s("Batal", "Cancel"), null)
            .show()
    }

    /** Urutkan ulang akun (perapian daftar); urutan tersimpan. */
    private fun moveAccount(account: Account, delta: Int) {
        val from = accounts.indexOfFirst { it.id == account.id }
        val to = from + delta
        if (from < 0 || to !in accounts.indices) return
        accounts.removeAt(from)
        accounts.add(to, account)
        saveAccounts()
        renderAccounts()
    }

    /**
     * Email login per akun: hanya email, tidak pernah password.
     * Autofill mengisi field email kosong di muse.ai untuk akun ini;
     * bisa dimatikan atau emailnya dihapus kapan saja di sini.
     */
    private fun emailDialog(account: Account) {
        val input = EditText(this).apply {
            setText(account.email)
            setSelection(text.length)
            hint = s("email@contoh.com", "email@example.com")
            inputType = android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
            isSingleLine = true
        }
        val autofillSwitch = SwitchCompat(this).apply {
            setText(
                s(
                    "Isi otomatis field email di muse.ai",
                    "Auto-fill the email field on muse.ai"
                )
            )
            isChecked = account.emailAutofill
            setPadding(0, dp(12), 0, 0)
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
            addView(
                label(
                    s(
                        "Email ini hanya dipakai mengisi field email " +
                            "login muse.ai untuk akun ${account.name} " +
                            "bila field-nya kosong. Password tidak pernah " +
                            "disimpan atau diisi aplikasi.",
                        "This email is only used to fill the muse.ai " +
                            "login email field for account " +
                            "${account.name} when the field is empty. " +
                            "Passwords are never stored or filled by " +
                            "the app."
                    ),
                    14f, color = inkSecondary
                )
            )
            addView(input.apply {
                (layoutParams as? LinearLayout.LayoutParams)?.topMargin = dp(10)
            })
            addView(autofillSwitch)
        }
        val builder = AlertDialog.Builder(this)
            .setTitle(s("Email login", "Login email"))
            .setView(container)
            .setPositiveButton(s("Simpan", "Save"), null)
            .setNegativeButton(s("Batal", "Cancel"), null)
        if (account.email.isNotEmpty()) {
            builder.setNeutralButton(s("Hapus email", "Delete email")) { _, _ ->
                account.email = ""
                saveAccounts()
                renderAccounts()
                toast(
                    s(
                        "Email login dihapus untuk akun ini.",
                        "Login email removed for this account."
                    )
                )
            }
        }
        val dialog = builder.create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener {
                    // Invalid: dialog tetap terbuka, ketikan tidak hilang.
                    if (saveEmail(account, input, autofillSwitch)) {
                        dialog.dismiss()
                    }
                }
        }
        dialog.show()
    }


    /** Simpan email akun; false bila invalid (dialog tetap terbuka). */
    private fun saveEmail(
        account: Account,
        input: EditText,
        autofillSwitch: SwitchCompat
    ): Boolean {
        val raw = input.text.toString().trim()
        val normalized = normalizeEmail(raw)
        when {
            raw.isEmpty() -> {
                account.email = ""
                account.emailAutofill = autofillSwitch.isChecked
                saveAccounts()
                renderAccounts()
                toast(
                    s(
                        "Email login dihapus untuk akun ini.",
                        "Login email removed for this account."
                    )
                )
            }
            normalized == null -> {
                toast(
                    s(
                        "Email tidak valid, tidak disimpan.",
                        "That email is not valid, so it was not saved."
                    )
                )
                return false
            }
            else -> {
                account.email = normalized
                account.emailAutofill = autofillSwitch.isChecked
                saveAccounts()
                renderAccounts()
                toast(
                    s(
                        "Email login tersimpan untuk akun ini.",
                        "Login email saved for this account."
                    )
                )
                if (account.id == activeAccountId) {
                    activeWebView()?.let { maybeAutofillEmail(it, account.id) }
                }
            }
        }
        return true
    }

    /**
     * Coba isi field email login akun ini. Form login SPA bisa muncul
     * sesudah onPageFinished, jadi dicoba beberapa kali dengan jeda;
     * berhenti begitu terisi/sudah ada isinya. Syarat ketat ada di
     * shouldAutofillEmail (host muse.ai, opt-in, tidak diblokir).
     */
    private fun maybeAutofillEmail(web: WebView, accountId: String) {
        val account = accounts.firstOrNull { it.id == accountId } ?: return
        val host = web.url?.let { Uri.parse(it).host }
        if (!shouldAutofillEmail(
                host, account.email, account.emailAutofill, vpnState.blocked
            )
        ) {
            return
        }
        for (delayMs in longArrayOf(400, 1_200, 2_500, 4_500)) {
            mainHandler.postDelayed({
                // WebView bisa sudah dimatikan (akun tidur/dihapus)
                // selagi jeda: evaluateJavascript di WebView mati
                // bisa crash.
                if (webViews[accountId] !== web &&
                    popupWebView !== web
                ) {
                    return@postDelayed
                }
                val current = accounts.firstOrNull { it.id == accountId }
                    ?: return@postDelayed
                val currentHost = web.url?.let { Uri.parse(it).host }
                if (!shouldAutofillEmail(
                        currentHost, current.email, current.emailAutofill,
                        vpnState.blocked
                    )
                ) {
                    return@postDelayed
                }
                web.evaluateJavascript(
                    emailAutofillScript(current.email)
                ) { result ->
                    if (result?.contains("filled") == true) {
                        AppLog.log("email_autofilled")
                    }
                }
            }, delayMs)
        }
    }

    /**
     * Halaman artifact-like emulator (debug saja, origin muse.ai):
     * render HTML/JS, tombol, storage per akun, link download +
     * link keluar, permission query, RTC/geolocation diblokir.
     * Hasil dilaporkan via console MUSEDECK_TEST.
     */
    private fun debugArtifactTestPage(): String = """
        <!doctype html><html><head><meta charset="utf-8">
        <style>body{font-family:sans-serif}.card{border:1px solid #888;
        border-radius:12px;padding:16px}</style></head><body>
        <div class="card">
          <h1 id="title">Artifact uji</h1>
          <p id="rendered">belum render</p>
          <button id="counterBtn" type="button">Hitung</button>
          <span id="count">0</span>
          <p><a id="downloadLink" href="/artifact-download.txt"
            download>Unduh file uji</a></p>
          <p><a id="externalLink" href="https://example.com/"
            target="_blank" rel="noopener">Link keluar</a></p>
          <p id="mediaLinks"></p>
        </div>
        <script>
          var results = [];
          document.getElementById('rendered').textContent = 'render-ok';
          results.push('artifact=' +
            (document.getElementById('rendered').textContent === 'render-ok'
              ? 'render-ok' : 'render-gagal'));
          var count = 0;
          document.getElementById('counterBtn')
            .addEventListener('click', function() {
              count++;
              document.getElementById('count').textContent = count;
            });
          document.getElementById('counterBtn').click();
          document.getElementById('counterBtn').click();
          results.push('button=' + (count === 2 ? 'clicked' : 'gagal'));
          try {
            var existing = localStorage.getItem('artifact_marker');
            if (existing) {
              results.push('storage=existing');
            } else {
              localStorage.setItem('artifact_marker', 'ada');
              results.push('storage=fresh');
            }
          } catch (e) {
            results.push('storage=error');
          }
          results.push('download-link=' +
            (document.getElementById('downloadLink') ? 'present' : 'missing'));
          results.push('external-link=' +
            (document.getElementById('externalLink') ? 'present' : 'missing'));
          var rtc = 'unknown';
          try {
            new RTCPeerConnection();
            rtc = 'allowed';
          } catch (e) {
            rtc = 'blocked';
          }
          results.push('rtc=' + rtc);
          function report(extra) {
            console.log('MUSEDECK_TEST ' + results.join(' ') + extra);
          }
          var reported = false;
          function reportOnce(extra) {
            if (reported) return;
            reported = true;
            report(extra);
            document.getElementById('downloadLink').click();
            // Media downloads: PNG blob (named + generic + duplicate),
            // JPG data URL, MP4 blob. The emulator test verifies the
            // saved files (name, size, magic bytes) in Downloads.
            var pngBytes = new Uint8Array([
              0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0x0d,
              0x49,0x48,0x44,0x52,0,0,0,1,0,0,0,1,8,6,0,0,0,0x1f,
              0x15,0xc4,0x89,0,0,0,0x0a,0x49,0x44,0x41,0x54,0x78,
              0x9c,0x63,0,1,0,0,0,5,0,1,0x0d,0x0a,0x2d,0xb4,0,0,
              0,0,0x49,0x45,0x4e,0x44,0xae,0x42,0x60,0x82]);
            var jpgB64 = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////' +
              '////////////////////////////////////////////////////////////////////' +
              '////////////////2wBDAf//////////////////////////////////////////////////' +
              '////////////////////////////////////////////////////////////wAARCAABAAEDASIA' +
              'AhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/' +
              'xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMR' +
              'AD8AvwH/2Q==';
            var mp4Bytes = new Uint8Array([
              0,0,0,0x18,0x66,0x74,0x79,0x70,0x69,0x73,0x6f,0x6d,
              0,0,0,0,0x69,0x73,0x6f,0x6d,0x69,0x73,0x6f,0x32,
              0,0,0,0x08,0x66,0x72,0x65,0x65,0,0,0,0x08,0x6d,
              0x64,0x61,0x74]);
            function mediaLink(id, href, name) {
              var a = document.createElement('a');
              a.id = id; a.href = href; a.download = name;
              a.textContent = name;
              document.getElementById('mediaLinks').appendChild(a);
              return a;
            }
            var pngUrl = URL.createObjectURL(
              new Blob([pngBytes], {type: 'image/png'}));
            var mp4Url = URL.createObjectURL(
              new Blob([mp4Bytes], {type: 'video/mp4'}));
            var links = [
              mediaLink('dlPng', pngUrl, 'muse-test-photo.png'),
              mediaLink('dlPngDup', pngUrl, 'muse-test-photo.png'),
              mediaLink('dlGeneric', pngUrl, 'download'),
              mediaLink('dlJpg', 'data:image/jpeg;base64,' + jpgB64,
                'muse-test-photo.jpg'),
              mediaLink('dlMp4', mp4Url, 'muse-test-video.mp4'),
              mediaLink('dlPdf', URL.createObjectURL(new Blob(
                ['%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF'],
                {type: 'application/pdf'})), 'muse-test-doc.pdf'),
              mediaLink('dlZip', URL.createObjectURL(new Blob(
                [new Uint8Array([0x50,0x4b,0x03,0x04,20,0,0,0,0,0])],
                {type: 'application/zip'})), 'muse-test-archive.zip'),
              mediaLink('dlWav', URL.createObjectURL(new Blob(
                [new Uint8Array([0x52,0x49,0x46,0x46,36,0,0,0,0x57,
                  0x41,0x56,0x45,0x66,0x6d,0x74,0x20])],
                {type: 'audio/wav'})), 'muse-test-audio.wav'),
              mediaLink('dlTxt', URL.createObjectURL(new Blob(
                ['catatan uji muse deck\n'],
                {type: 'text/plain'})), 'muse-test-notes.txt'),
              mediaLink('dlJson', URL.createObjectURL(new Blob(
                ['{"muse":"deck","ok":true}'],
                {type: 'application/json'})), 'muse-test-data.json'),
              mediaLink('dlCsv', URL.createObjectURL(new Blob(
                ['nama,nilai\ndeck,100\n'],
                {type: 'text/csv'})), 'muse-test-table.csv'),
              mediaLink('dlHtml', URL.createObjectURL(new Blob(
                ['<!doctype html><html><body>artifact</body></html>'],
                {type: 'text/html'})), 'muse-test-artifact.html')
            ];
            links.forEach(function(a, i) {
              setTimeout(function() { a.click(); }, 700 * (i + 1));
            });
          }
          if (navigator.permissions && navigator.permissions.query) {
            navigator.permissions.query({name: 'microphone'})
              .then(function(status) {
                reportOnce(' perm=' + status.state);
              })
              .catch(function() { reportOnce(' perm=error'); });
          } else {
            reportOnce(' perm=unsupported');
          }
          setTimeout(function() { reportOnce(' perm=timeout'); }, 5000);
        </script>
        </body></html>
    """.trimIndent()

    /** Halaman uji autofill emulator (debug saja, origin muse.ai). */
    private fun debugAutofillTestPage(): String = """
        <!doctype html><html><body>
        <input type="email" name="email" autocomplete="email">
        <input type="password" name="password" autocomplete="current-password">
        <script>
          var tries = 0;
          var timer = setInterval(function() {
            tries++;
            var email = document.querySelector('input[type=email]').value;
            var pass = document.querySelector('input[type=password]').value;
            if (email || tries > 40) {
              clearInterval(timer);
              console.log('MUSEDECK_TEST autofill=' +
                (email ? 'email-filled' : 'email-empty') +
                ' password=' + (pass ? 'filled' : 'empty'));
            }
          }, 250);
        </script>
        </body></html>
    """.trimIndent()

    private fun confirmDeleteAccount(account: Account) {
        AlertDialog.Builder(this)
            .setTitle(s("Hapus akun \"${account.name}\"?", "Delete account \"${account.name}\"?"))
            .setMessage(
                s(
                    "Data login akun ini di Muse Deck ikut hilang. " +
                        "Akun Muse-nya sendiri tidak terhapus.",
                    "This account's login data in Muse Deck will be removed. " +
                        "The Muse account itself is not deleted."
                )
            )
            .setPositiveButton(s("Hapus", "Delete")) { _, _ -> deleteAccount(account) }
            .setNegativeButton(s("Batal", "Cancel"), null)
            .show()
    }

    private fun deleteAccount(account: Account) {
        if (account.id == activeAccountId) hideSleepingPlaceholder()
        cancelMediaForAccount(account.id)
        if (popupAccountId == account.id) closePopup()
        webViews.remove(account.id)?.let { web ->
            (web.parent as? ViewGroup)?.removeView(web)
            web.destroy()
        }
        isolationHandlers.keys.removeAll { it !in webViews.values }
        downloadNameHandlers.keys.removeAll { it !in webViews.values }
        appliedIsolationScript.keys.removeAll {
            it !in webViews.values && it != popupWebView
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            try {
                ProfileStore.getInstance().deleteProfile(profileName(account.id))
            } catch (e: Exception) {
                // Profil mungkin belum pernah dibuat; lanjut.
            }
        } else if (accounts.firstOrNull()?.id == account.id) {
            // Tanpa profil terpisah, sesi bersama milik akun
            // pertama. Menghapus akun lain tidak boleh me-logout
            // akun pertama; menghapus akun pertama wajib bersih
            // supaya akun berikutnya tidak mewarisi sesinya.
            CookieManager.getInstance().removeAllCookies(null)
            CookieManager.getInstance().flush()
        }
        store.clearMediaDecisionsForAccount(account.id)
        store.deleteAccountCookies(account.id)
        agentTracker.forget(account.id)
        activityLog = activityLog.filter {
            it.accountId != account.id
        }
        store.saveActivityLog(activityLog)
        forcedSleepingOriginal.remove(account.id)
        accounts.removeAll { it.id == account.id }
        if (accounts.isEmpty()) {
            accounts.add(Account(UUID.randomUUID().toString(), s("Akun 1", "Account 1")))
        }
        saveAccounts()
        if (accounts.none { it.id == activeAccountId }) {
            // Yang dihapus akun aktif: pindah ke akun pertama.
            activeAccountId = accounts.first().id
            store.activeAccountId = activeAccountId
            renderAccounts()
            showAccount(activeAccountId!!, loadHome = !vpnState.blocked)
        } else {
            renderAccounts()
            // Akun aktif yang tidur harus tetap punya placeholder,
            // bukan area kosong sesudah akun lain dihapus.
            val active = accounts.firstOrNull { it.id == activeAccountId }
            if (active?.sleeping == true && sleepingPlaceholder == null) {
                showAccount(active.id, loadHome = false)
            }
        }
        toast(s("Akun dihapus.", "Account deleted."))
    }

    private fun manageProfilesDialog() {
        if (profiles.isEmpty()) {
            toast(s("Belum ada profil. Import file .conf dulu.",
                "No profile yet. Import a .conf file first."))
            return
        }
        // Profil terpilih di atas + bertanda ✓, sisanya urut nama:
        // daftar rapi dan pilihan aktif langsung kelihatan.
        val ordered = profiles.sortedWith(
            compareByDescending<VpnProfile> { it.id == store.selectedProfileId }
                .thenBy { it.name.lowercase() }
        )
        val selected = profiles.firstOrNull { it.id == store.selectedProfileId }
        choiceDialog(
            title = s("Profil VPN", "VPN profiles"),
            message = s(
                "Terpilih: ${selected?.name ?: "belum ada"}. " +
                    "Ketuk profil untuk memakai, mengganti nama, atau menghapus.",
                "Selected: ${selected?.name ?: "none yet"}. " +
                    "Tap a profile to use, rename, or delete it."
            ),
            choices = ordered.map { profile ->
                val mark = if (profile.id == store.selectedProfileId) "✓ " else ""
                "$mark${profile.name}  (${profile.endpoint})"
            },
            negativeLabel = s("Tutup", "Close")
        ) { which ->
            val profile = ordered[which]
            AlertDialog.Builder(this)
                .setTitle(profile.name)
                .setItems(arrayOf(s("Pakai profil ini", "Use this profile"), s("Ganti nama", "Rename"), s("Hapus profil", "Delete profile"))) { _, action ->
                    when (action) {
                        0 -> {
                            store.selectedProfileId = profile.id
                            updateManageProfilesLabel()
                            if (vpnState.vpnDesired) requestConnect(profile)
                            else refreshIsolation(reload = true)
                        }
                        1 -> nameInputDialog(s("Ganti nama profil", "Rename profile"), profile.name, s("Simpan", "Save")) { name ->
                            store.renameProfile(profile.id, name)
                            profiles = store.loadProfiles()
                            updateManageProfilesLabel()
                            refreshIsolation(reload = true)
                                            }
                        2 -> confirmDeleteProfile(profile)
                    }
                }
                .setNegativeButton(s("Batal", "Cancel"), null)
                .show()
        }
    }

    private fun confirmDeleteProfile(profile: VpnProfile) {
        if (vpnState.vpnDesired && vpnState.profileId == profile.id) {
            toast(
                s(
                    "Profil ini sedang dipakai. Matikan VPN dulu sebelum menghapus.",
                    "This profile is in use. Turn the VPN off before deleting it."
                )
            )
            return
        }
        AlertDialog.Builder(this)
            .setTitle(s("Hapus profil \"${profile.name}\"?", "Delete profile \"${profile.name}\"?"))
            .setMessage(
                s(
                    "Config terenkripsi profil ini dihapus dari HP. " +
                        "File .conf aslinya tidak berubah.",
                    "This profile's encrypted config will be removed from the " +
                        "phone. The original .conf file is unchanged."
                )
            )
            .setPositiveButton(s("Hapus", "Delete")) { _, _ ->
                store.deleteProfile(profile.id)
                profiles = store.loadProfiles()
                updateManageProfilesLabel()
                refreshIsolation(reload = true)
                        toast(s("Profil dihapus.", "Profile deleted."))
            }
            .setNegativeButton(s("Batal", "Cancel"), null)
            .show()
    }

    private fun importConf(uri: Uri) {
        io.execute {
            try {
                val text = contentResolver.openInputStream(uri)?.use { input ->
                    // Baca terbatas: file raksasa ditolak tanpa
                    // dimuat seluruhnya ke memori dulu.
                    val buffer = ByteArray(64 * 1024 + 1)
                    var count = 0
                    while (count < buffer.size) {
                        val read = input.read(
                            buffer, count, buffer.size - count
                        )
                        if (read < 0) break
                        count += read
                    }
                    val bytes = buffer.copyOf(count)
                    if (bytes.size > 64 * 1024) {
                        throw WgConfException("File config terlalu besar (maks 64 KB).")
                    }
                    String(bytes, Charsets.UTF_8)
                } ?: throw WgConfException("File tidak bisa dibuka.")
                val parsed = WgConfParser.parse(text)
                val suggested = sanitizeName(
                    queryDisplayName(uri)?.let {
                        if (it.lowercase().endsWith(".conf")) {
                            it.dropLast(5)
                        } else {
                            it
                        }
                    },
                    "Windscribe ${parsed.peer.endpoint.host}"
                )
                runOnUiThread {
                    nameInputDialog(s("Nama profil VPN", "VPN profile name"), suggested, s("Simpan", "Save")) { name ->
                        io.execute {
                            try {
                                val profile = store.addProfile(name, text, parsed.summary())
                                runOnUiThread {
                                    profiles = store.loadProfiles()
                                    val wasBlockedNoProfile =
                                        vpnState.vpnDesired &&
                                            vpnState.status ==
                                            VpnStatus.FAILED &&
                                            profiles.none {
                                                it.id ==
                                                    store.selectedProfileId
                                            }
                                    if (!vpnState.vpnDesired ||
                                        wasBlockedNoProfile
                                    ) {
                                        store.selectedProfileId = profile.id
                                    }
                                    updateManageProfilesLabel()
                                    refreshIsolation(reload = true)
                                    if (wasBlockedNoProfile) {
                                        // Startup fail-closed tanpa
                                        // profil: impor adalah jalan
                                        // keluarnya, langsung sambung
                                        // — jangan suruh menyalakan
                                        // switch yang sudah nyala.
                                        toast(
                                            s(
                                                "Profil \"${profile.name}\" " +
                                                    "tersimpan terenkripsi. " +
                                                    "Menyambungkan VPN…",
                                                "Profile \"${profile.name}\" " +
                                                    "saved encrypted. " +
                                                    "Connecting the VPN…"
                                            )
                                        )
                                        requestConnect(profile)
                                    } else {
                                        toast(
                                            s(
                                                "Profil \"${profile.name}\" tersimpan " +
                                                    "terenkripsi. Nyalakan tombol VPN " +
                                                    "untuk memakai.",
                                                "Profile \"${profile.name}\" saved " +
                                                    "encrypted. Turn on the VPN switch " +
                                                    "to use it."
                                            )
                                        )
                                    }
                                }
                            } catch (e: Exception) {
                                runOnUiThread {
                                    errorDialog(
                                        s("Gagal menyimpan profil", "Failed to save profile"),
                                        localizeErrorMessage(e.message, uiLang)
                                    )
                                }
                            }
                        }
                    }
                }
            } catch (e: WgConfException) {
                runOnUiThread {
                    toast(
                        if (e.message != null) {
                            localizeErrorMessage(e.message, uiLang)
                        } else {
                            s("File config tidak valid.", "The config file is not valid.")
                        }
                    )
                }
            } catch (e: Exception) {
                runOnUiThread {
                    toast(
                        s(
                            "Import gagal: ${e.message ?: "alasan tidak dikenal"}",
                            "Import failed: " + localizeErrorMessage(e.message, uiLang)
                        )
                    )
                }
            }
        }
    }

    private fun queryDisplayName(uri: Uri): String? = try {
        contentResolver.query(uri, null, null, null, null)?.use { cursor ->
            val idx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
            if (idx >= 0 && cursor.moveToFirst()) cursor.getString(idx) else null
        }
    } catch (e: Exception) {
        null
    }

    // ---------------- Alur VPN (fail-closed) ----------------

    private fun dispatch(event: VpnEvent) {
        vpnState = transition(vpnState, event)
    }

    private fun onToggleOn() {
        val selected = profiles.firstOrNull { it.id == store.selectedProfileId }
            ?: profiles.firstOrNull()
        if (selected == null) {
            vpnSwitch.isChecked = false
            toast(
                s(
                    "Import file .conf Windscribe dulu, baru nyalakan VPN.",
                    "Import a Windscribe .conf file first, then turn on the VPN."
                )
            )
            importLauncher.launch(arrayOf("*/*"))
            return
        }
        store.selectedProfileId = selected.id
        requestConnect(selected)
    }

    private fun onToggleOff() {
        vpnWasFailed = false
        store.vpnDesiredOn = false
        val generation = vpnState.generation + 1
        dispatch(VpnEvent.GoDirect(lastDirectIp))
        stopMonitor()
        renderState()
        vpnIo.execute {
            intentionalStopAtMs = System.currentTimeMillis()
            tunnelManager.stop()
            val ip = IpProbe.fetchPublicIp(
                shouldContinue = { isCurrent(vpnState, generation) }
            )
            // Probe ini bisa antre di belakang pekerjaan lain dan
            // baru jalan sesudah VPN dinyalakan lagi: IP tunnel
            // tidak boleh tercatat sebagai IP asli.
            if (ip != null && isCurrent(vpnState, generation) &&
                vpnState.status == VpnStatus.DIRECT
            ) {
                lastDirectIp = ip
            }
            runOnUiThread {
                if (!isCurrent(vpnState, generation)) return@runOnUiThread
                dispatch(VpnEvent.IpRefresh(ip))
                renderState()
                for (w in webViews.values) if (w.url != null) w.reload()
                // Akun aktif yang belum pernah dimuat (startup
                // fail-closed lalu VPN dimatikan) tidak boleh
                // tertinggal halaman kosong.
                val active = activeWebView()
                if (active != null && active.url == null &&
                    !testNoHome
                ) {
                    active.loadUrl(HOME_URL)
                }
            }
        }
    }

    private fun requestConnect(profile: VpnProfile) {
        val consent = tunnelManager.prepareIntent()
        if (consent != null) {
            // Keinginan VPN dicatat sebelum dialog izin: aplikasi
            // yang mati di tengah dialog tetap fail-closed saat
            // dibuka lagi, bukan direct.
            store.vpnDesiredOn = true
            // Blokir dulu selama menunggu izin: jangan muat Muse direct.
            dispatch(VpnEvent.ConnectStart(profile.id, profile.name, lastDirectIp))
            stopAllLoading()
            renderState()
            pendingConnectProfile = profile
            vpnConsentLauncher.launch(consent)
            return
        }
        connectVpn(profile)
    }

    private fun connectVpn(profile: VpnProfile) {
        store.vpnDesiredOn = true
        dispatch(VpnEvent.ConnectStart(profile.id, profile.name, lastDirectIp))
        val generation = vpnState.generation
        stopAllLoading()
        renderState()

        vpnIo.execute {
            try {
                val confText = store.readConfText(profile.id)
                val parsed = WgConfParser.parse(confText)
                val runtimeConf = WgConfParser.buildRuntimeConf(parsed, packageName)

                // Baseline IP asli wajib ada untuk bukti berganti.
                // Tunnel lama dimatikan dulu (keadaan CONNECTING
                // tetap memblokir muatan), lalu IP asli di-probe.
                // Tanpa baseline, "Terhubung" tidak pernah diklaim:
                // IP yang terlihat bisa saja IP asli yang bocor.
                intentionalStopAtMs = System.currentTimeMillis()
                tunnelManager.stop()
                if (!isCurrent(vpnState, generation)) return@execute
                val baseline = IpProbe.fetchPublicIp(
                    shouldContinue = { isCurrent(vpnState, generation) }
                )
                if (!isCurrent(vpnState, generation)) return@execute
                if (baseline == null) {
                    throw IllegalStateException(
                        s(
                            "IP asli tidak terdeteksi sebelum tunnel " +
                                "naik, jadi perubahan IP tidak bisa " +
                                "dibuktikan",
                            "the real IP could not be detected before " +
                                "the tunnel came up, so an IP change " +
                                "cannot be proven"
                        )
                    )
                }
                lastDirectIp = baseline
                tunnelManager.start(runtimeConf)

                // Probe IP lewat tunnel sampai terbukti berganti.
                val deadline = System.currentTimeMillis() + CONNECT_TIMEOUT_MS
                var verifiedIp: String? = null
                var lastSeenIp: String? = null
                while (System.currentTimeMillis() < deadline) {
                    if (!isCurrent(vpnState, generation)) return@execute
                    val ip = IpProbe.fetchPublicIp(
                        timeoutMs = 5_000,
                        shouldContinue = {
                            isCurrent(vpnState, generation)
                        }
                    )
                    if (ip != null) {
                        lastSeenIp = ip
                        if (ipChangeProven(lastDirectIp, ip)) {
                            verifiedIp = ip
                            break
                        }
                    }
                    Thread.sleep(1_500)
                }
                runOnUiThread {
                    if (!isCurrent(vpnState, generation)) return@runOnUiThread
                    if (verifiedIp != null) {
                        if (vpnWasFailed) {
                            vpnWasFailed = false
                            EventNotifications.notifyVpnReconnected(
                                this@MainActivity, store
                            )
                        }
                        dispatch(VpnEvent.ConnectOk(verifiedIp))
                        renderState()
                        startMonitor(generation)
                        val web = activeWebView()
                        if (web?.url == null) web?.loadUrl(HOME_URL)
                        // Semua akun On reload dengan isolation profil
                        // baru, bukan cuma akun aktif.
                        for (w in webViews.values) if (w.url != null) w.reload()
                    } else {
                        val reason = when {
                            lastSeenIp != null && lastSeenIp == lastDirectIp -> s(
                                "IP tidak berubah setelah tunnel naik ($lastSeenIp). " +
                                    "Trafik tetap diblokir. Periksa lokasi/port .conf, " +
                                    "lalu Coba lagi atau matikan VPN.",
                                "The IP did not change after the tunnel came up " +
                                    "($lastSeenIp). Traffic stays blocked. Check the " +
                                    ".conf location/port, then Try again or turn the VPN off."
                            )
                            else -> s(
                                "Tunnel naik tapi IP publik tidak terverifikasi " +
                                    "(jaringan mungkin memblokir UDP). Trafik tetap " +
                                    "diblokir. Coba jaringan lain, Coba lagi, " +
                                    "atau matikan VPN.",
                                "The tunnel came up but the public IP could not be " +
                                    "verified (the network may block UDP). Traffic " +
                                    "stays blocked. Try another network, Try again, " +
                                    "or turn the VPN off."
                            )
                        }
                        AppLog.log("vpn_failed ip_not_verified")
                        vpnWasFailed = true
                        EventNotifications.notifyVpnDropped(
                            this@MainActivity, store
                        )
                        dispatch(VpnEvent.ConnectFail(reason))
                        renderState()
                    }
                }
            } catch (e: WgConfException) {
                AppLog.log("vpn_failed config: ${e.message}")
                runOnUiThread {
                    if (!isCurrent(vpnState, generation)) return@runOnUiThread
                    dispatch(VpnEvent.ConnectFail(localizeErrorMessage(e.message, uiLang)))
                    renderState()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    if (!isCurrent(vpnState, generation)) return@runOnUiThread
                    dispatch(
                        VpnEvent.ConnectFail(
                            s(
                                "Gagal menyambung: ${e.message ?: "alasan tidak dikenal"}. " +
                                    "Trafik tetap diblokir.",
                                "Failed to connect: " +
                                    localizeErrorMessage(e.message, uiLang) +
                                    " Traffic stays blocked."
                            )
                        )
                    )
                    renderState()
                }
            }
        }
    }

    private var monitorGeneration: Long = -1
    @Volatile private var monitorProbeInFlight = false

    private fun startMonitor(generation: Long) {
        monitorGeneration = generation
        mainHandler.postDelayed(object : Runnable {
            override fun run() {
                if (monitorGeneration != generation ||
                    vpnState.status != VpnStatus.CONNECTED ||
                    !isCurrent(vpnState, generation)
                ) {
                    return
                }
                // Probe sebelumnya belum selesai (jaringan lambat):
                // jangan tumpuk probe baru di antrean tiap interval.
                if (monitorProbeInFlight) {
                    mainHandler.postDelayed(this, MONITOR_INTERVAL_MS)
                    return
                }
                monitorProbeInFlight = true
                vpnIo.execute {
                    try {
                        val up = tunnelManager.isUp()
                        val ip = if (up) {
                            IpProbe.fetchPublicIp(
                                timeoutMs = 5_000,
                                shouldContinue = {
                                    monitorGeneration == generation &&
                                        vpnState.status == VpnStatus.CONNECTED
                                }
                            )
                        } else {
                            null
                        }
                        runOnUiThread {
                            if (monitorGeneration != generation ||
                                vpnState.status != VpnStatus.CONNECTED
                            ) {
                                return@runOnUiThread
                            }
                            when {
                                !up -> {
                                    vpnWasFailed = true
                                    EventNotifications.notifyVpnDropped(
                                        this@MainActivity, store
                                    )
                                    dispatch(
                                        VpnEvent.ConnectFail(
                                            s(
                                                "Tunnel VPN putus. Trafik diblokir supaya IP " +
                                                    "asli tidak bocor. Klik Coba lagi, atau matikan VPN.",
                                                "The VPN tunnel dropped. Traffic is blocked so " +
                                                    "your real IP does not leak. Tap Try again, " +
                                                    "or turn the VPN off."
                                            )
                                        )
                                    )
                                    stopAllLoading()
                                    renderState()
                                }
                                ip != null && lastDirectIp != null && ip == lastDirectIp -> {
                                    vpnWasFailed = true
                                    EventNotifications.notifyVpnDropped(
                                        this@MainActivity, store
                                    )
                                    dispatch(
                                        VpnEvent.ConnectFail(
                                            s(
                                                "IP kembali ke IP asli ($ip) padahal VPN " +
                                                    "seharusnya nyala. Trafik diblokir. " +
                                                    "Klik Coba lagi, atau matikan VPN.",
                                                "The IP returned to your real IP ($ip) even " +
                                                    "though the VPN should be on. Traffic is " +
                                                    "blocked. Tap Try again, or turn the VPN off."
                                            )
                                        )
                                    )
                                    stopAllLoading()
                                    renderState()
                                }
                                ip != null -> {
                                    dispatch(VpnEvent.IpRefresh(ip))
                                    renderState()
                                }
                            }
                        }
                    } finally {
                        monitorProbeInFlight = false
                    }
                }
                mainHandler.postDelayed(this, MONITOR_INTERVAL_MS)
            }
        }, MONITOR_INTERVAL_MS)
    }

    private fun stopMonitor() {
        monitorGeneration = -1
    }

    private fun refreshDirectIp() {
        vpnIo.execute {
            val ip = IpProbe.fetchPublicIp()
            // Antrean io bisa membuat probe ini jalan sesudah VPN
            // nyala: IP tunnel bukan IP asli.
            if (ip != null && vpnState.status == VpnStatus.DIRECT &&
                !tunnelManager.isUp()
            ) {
                lastDirectIp = ip
            }
            runOnUiThread {
                if (vpnState.status == VpnStatus.DIRECT) {
                    dispatch(VpnEvent.IpRefresh(ip))
                    renderState()
                }
            }
        }
    }

    // ---------------- Info akun, cookie, unduhan, notifikasi ----------------

    private fun accountInfoDialog(account: Account) {
        val cookieCount = store.loadAccountCookies(account.id).size
        val message = buildString {
            appendLine(
                s("Email login: ", "Login email: ") +
                    account.email.ifEmpty {
                        s("belum diatur", "not set")
                    }
            )
            appendLine(
                s("Status login: ", "Sign-in status: ") +
                    sessionStatusLabel(account.sessionStatus, uiLang) +
                    when (account.sessionStatus) {
                        SessionStatus.MUSE_LOADED -> s(
                            " (halaman chat termuat)",
                            " (chat page loaded)"
                        )
                        SessionStatus.LOGIN_PAGE -> s(
                            " (halaman login tampil)",
                            " (login page is showing)"
                        )
                        else -> s(
                            " (belum ada bukti halaman chat/login)",
                            " (no chat/login page proof yet)"
                        )
                    }
            )
            appendLine(
                s("Keadaan: ", "State: ") + if (account.sleeping) {
                    s("tidur (WebView mati, hemat RAM)",
                        "sleeping (WebView off, saving RAM)")
                } else {
                    s("bangun", "awake")
                }
            )
            appendLine(
                s("Status agent: ", "Agent status: ") +
                    (agentStatusLabel(
                        agentTracker.statusFor(
                            account.id, account.sleeping
                        )
                    ) ?: if (account.sleeping) {
                        s("tidur", "sleeping")
                    } else {
                        s(
                            "tidak sedang bekerja / belum diketahui",
                            "not working / not known yet"
                        )
                    })
            )
            if (account.pinned) {
                appendLine(s("Pin: di atas daftar", "Pinned on top"))
            }
            appendLine(
                relativeTimeLabel(
                    account.lastActiveMs, System.currentTimeMillis(), uiLang
                )
            )
            appendLine(
                s(
                    "Cookie sesi impor: $cookieCount tersimpan terenkripsi",
                    "Imported session cookies: $cookieCount stored encrypted"
                )
            )
            appendLine()
            append(
                s(
                    "Kuota/kredit: tidak ditampilkan. Tidak ada jalur " +
                        "resmi/stabil untuk membacanya dari aplikasi " +
                        "pihak ketiga, dan Muse Deck tidak mengarang " +
                        "angka. Cek kuota di halaman akun Muse itu " +
                        "sendiri.",
                    "Quota/credits: not shown. There is no official, " +
                        "stable way for a third-party app to read them, " +
                        "and Muse Deck does not invent numbers. Check " +
                        "quota on the Muse account page itself."
                )
            )
        }
        AlertDialog.Builder(this)
            .setTitle(account.name)
            .setMessage(message)
            .setPositiveButton(s("Tutup", "Close"), null)
            .show()
    }

    private fun cookieDialog(account: Account) {
        val count = store.loadAccountCookies(account.id).size
        val choices = mutableListOf(
            s("Impor / perbarui cookie", "Import / replace cookies")
        )
        if (count > 0) {
            choices.add(s("Hapus cookie tersimpan", "Delete stored cookies"))
        }
        choiceDialog(
            title = s("Cookie sesi", "Session cookies"),
            message = s(
                "Cookie sesi setara kunci masuk akun ${account.name}. " +
                    "Hanya impor cookie akunmu sendiri. Siapa pun yang " +
                    "memegangnya bisa masuk sebagai kamu, jadi jangan " +
                    "bagikan ke siapa pun. Di HP ini cookie disimpan " +
                    "terenkripsi (Android Keystore), hanya disuntikkan " +
                    "ke WebView akun ini untuk muse.ai, tidak pernah " +
                    "ditampilkan/dilog, dan bisa dihapus kapan saja. " +
                    "Saat ini: $count cookie tersimpan.",
                "Session cookies are equivalent to a sign-in key for " +
                    "account ${account.name}. Only import your own " +
                    "account's cookies. Anyone holding them can sign " +
                    "in as you, so never share them. On this phone " +
                    "they are stored encrypted (Android Keystore), " +
                    "injected only into this account's WebView for " +
                    "muse.ai, never displayed or logged, and can be " +
                    "deleted anytime. Currently: $count cookies stored."
            ),
            choices = choices,
            negativeLabel = s("Tutup", "Close")
        ) { which ->
            when (which) {
                0 -> cookieImportDialog(account)
                else -> {
                    store.deleteAccountCookies(account.id)
                    AppLog.log("cookies_deleted")
                    toast(
                        s(
                            "Cookie tersimpan dihapus. Sesi yang sudah " +
                                "terlanjur masuk di WebView tidak otomatis " +
                                "keluar; hapus akun bila ingin bersih total.",
                            "Stored cookies deleted. A session already " +
                                "signed in inside the WebView is not " +
                                "automatically signed out; delete the " +
                                "account for a full clean."
                        )
                    )
                }
            }
        }
    }

    private fun cookieImportDialog(account: Account) {
        val input = EditText(this).apply {
            hint = s(
                "nama=nilai; nama2=nilai2  — atau JSON cookie",
                "name=value; name2=value2  — or cookie JSON"
            )
            // Termasking seperti password: cookie setara kunci masuk.
            inputType = android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
            minLines = 3
            maxLines = 6
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
            addView(
                label(
                    s(
                        "Tempel cookie sesi muse.ai akunmu sendiri " +
                            "(format header nama=nilai; … atau JSON). " +
                            "Domain selain muse.ai ditolak. Mengimpor " +
                            "menggantikan cookie tersimpan sebelumnya " +
                            "untuk akun ini.",
                        "Paste your own muse.ai session cookies " +
                            "(name=value; … header format or JSON). " +
                            "Domains other than muse.ai are rejected. " +
                            "Importing replaces this account's " +
                            "previously stored cookies."
                    ),
                    14f, color = inkSecondary
                )
            )
            addView(input)
        }
        val builder = AlertDialog.Builder(this)
            .setTitle(s("Impor cookie sesi", "Import session cookies"))
            .setView(container)
            .setPositiveButton(s("Simpan terenkripsi", "Save encrypted"), null)
            .setNegativeButton(s("Batal", "Cancel"), null)
        val dialog = builder.create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener {
                    // Parse gagal: dialog tetap terbuka, tempelan
                    // cookie tidak hilang.
                    if (importCookies(account, input.text.toString())) {
                        input.text.clear()
                        dialog.dismiss()
                    }
                }
        }
        dialog.show()
    }


    /** Impor cookie; false bila ditolak parser (dialog tetap terbuka). */
    private fun importCookies(account: Account, rawText: String): Boolean {
        val cookies = try {
            parseCookieImport(rawText)
        } catch (e: CookieImportException) {
            errorDialog(
                s("Cookie ditolak", "Cookies rejected"),
                localizeErrorMessage(e.message, uiLang)
            )
            return false
        }
        io.execute {
            try {
                store.saveAccountCookies(account.id, cookies)
                runOnUiThread {
                    injectStoredCookies(account.id)
                    AppLog.log("cookies_imported")
                    toast(
                        s(
                            "${cookies.size} cookie tersimpan " +
                                "terenkripsi untuk akun ini.",
                            "${cookies.size} cookies stored " +
                                "encrypted for this account."
                        )
                    )
                    if (account.id == activeAccountId && !vpnState.blocked) {
                        activeWebView()?.reload()
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    errorDialog(
                        s("Gagal menyimpan cookie", "Could not save cookies"),
                        localizeErrorMessage(e.message, uiLang)
                    )
                }
            }
        }
        return true
    }

    private fun downloadFolderLabel(): String {
        val tree = store.downloadTreeUri ?: return s(
            "Folder bawaan: Downloads", "Default folder: Downloads"
        )
        val name = try {
            DocumentsContract.getTreeDocumentId(Uri.parse(tree))
                .substringAfterLast(':').substringAfterLast('/')
        } catch (e: Exception) {
            ""
        }
        return s(
            "Folder custom: ${name.ifEmpty { "terpilih" }}",
            "Custom folder: ${name.ifEmpty { "selected" }}"
        )
    }

    /**
     * Save one download stream to the chosen folder. The first
     * bytes decide the real extension (magic bytes), the name never
     * overwrites an existing file, and a failure deletes the
     * partial file so no mystery `.bin` is left behind.
     */
    private fun saveDownloadStream(
        suggested: String?,
        mime: String?,
        totalBytes: Long = -1L,
        abortIfBlocked: Boolean = false,
        openInput: () -> InputStream
    ): SavedDownload {
        openInput().use { input ->
            val head = ByteArray(8192)
            var headLen = 0
            while (headLen < head.size) {
                val read = input.read(head, headLen, head.size - headLen)
                if (read < 0) break
                headLen += read
            }
            val headBytes = head.copyOf(headLen)
            val kind = sniffDownload(headBytes)
            val finalName = finalDownloadName(
                suggested, mime, headBytes, downloadTimestamp()
            )
            // MIME mengikuti ekstensi final (report.docx tetap
            // docx, bukan zip) supaya MediaStore/SAF tidak
            // menempelkan ekstensi kedua.
            val finalMime = extToMime(
                splitDownloadName(finalName).second ?: ""
            ) ?: kind?.mime ?: mime?.substringBefore(';')
                ?.trim()?.takeIf { it.contains('/') }
                ?: "application/octet-stream"
            val customTree = store.downloadTreeUri
            val onProgress: (Long) -> Unit = { done ->
                notifyDownloadProgress(finalName, done, totalBytes)
            }
            return when {
                customTree != null -> saveToCustomFolder(
                    customTree, finalName, finalMime, headBytes, input,
                    onProgress, abortIfBlocked
                )
                Build.VERSION.SDK_INT >= 29 -> saveToMediaStoreDownloads(
                    finalName, finalMime, headBytes, input, onProgress,
                    abortIfBlocked
                )
                else -> saveToLegacyDownloads(
                    finalName, finalMime, headBytes, input, onProgress,
                    abortIfBlocked
                )
            }
        }
    }

    private fun writeDownloadBody(
        out: OutputStream,
        headBytes: ByteArray,
        input: InputStream,
        onProgress: (Long) -> Unit = {},
        abortIfBlocked: Boolean = false
    ) {
        out.write(headBytes)
        var total = headBytes.size.toLong()
        onProgress(total)
        val buffer = ByteArray(64 * 1024)
        while (true) {
            // Download HTTP yang sedang jalan tidak boleh lanjut
            // direct sesudah VPN putus/menyambung (fail-closed);
            // file parsial dibuang pemanggil.
            if (abortIfBlocked && vpnState.blocked) {
                throw IllegalStateException(
                    s(
                        "VPN belum terbukti tersambung (fail-closed)",
                        "VPN not proven connected (fail-closed)"
                    )
                )
            }
            val read = input.read(buffer)
            if (read < 0) break
            total += read
            if (total > MAX_DOWNLOAD_BYTES) {
                throw IllegalStateException("too-large")
            }
            out.write(buffer, 0, read)
            onProgress(total)
        }
        out.flush()
    }

    /** Progress notifikasi file besar; dibatasi 1x/detik. */
    private fun notifyDownloadProgress(
        fileName: String, done: Long, total: Long
    ) {
        if (total < 2L * 1024 * 1024) return
        val now = System.currentTimeMillis()
        if (now - lastProgressNotifyMs < 1_000L && done < total) return
        lastProgressNotifyMs = now
        EventNotifications.notifyDownloadProgress(
            this, store, fileName, done, total
        )
    }

    @androidx.annotation.RequiresApi(29)
    private fun saveToMediaStoreDownloads(
        finalName: String,
        finalMime: String,
        headBytes: ByteArray,
        input: InputStream,
        onProgress: (Long) -> Unit = {},
        abortIfBlocked: Boolean = false
    ): SavedDownload {
        // Foto/video masuk Galeri (Pictures/Movies), file lain ke
        // Downloads. User awam mencari foto di Galeri, bukan folder.
        val isImage = finalMime.startsWith("image/")
        val isVideo = finalMime.startsWith("video/")
        val collection = when {
            isImage -> MediaStore.Images.Media.getContentUri(
                MediaStore.VOLUME_EXTERNAL_PRIMARY)
            isVideo -> MediaStore.Video.Media.getContentUri(
                MediaStore.VOLUME_EXTERNAL_PRIMARY)
            else -> MediaStore.Downloads.getContentUri(
                MediaStore.VOLUME_EXTERNAL_PRIMARY)
        }
        val relativePath = when {
            isImage -> Environment.DIRECTORY_PICTURES + "/Muse Deck"
            isVideo -> Environment.DIRECTORY_MOVIES + "/Muse Deck"
            else -> Environment.DIRECTORY_DOWNLOADS
        }
        fun exists(name: String): Boolean {
            contentResolver.query(
                collection,
                arrayOf(MediaStore.MediaColumns._ID),
                "${MediaStore.MediaColumns.DISPLAY_NAME} = ? AND " +
                    "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ?",
                arrayOf(name, "%${relativePath.substringBefore('/')}%"),
                null
            )?.use { return it.moveToFirst() }
            return false
        }
        val uniqueName = uniqueDownloadName(finalName) { exists(it) }
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, uniqueName)
            put(MediaStore.MediaColumns.MIME_TYPE, finalMime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = contentResolver.insert(collection, values)
            ?: throw IllegalStateException("MediaStore insert")
        try {
            contentResolver.openOutputStream(uri)?.use { out ->
                writeDownloadBody(out, headBytes, input, onProgress, abortIfBlocked)
            } ?: throw IllegalStateException("openOutputStream null")
            val done = ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }
            if (contentResolver.update(uri, done, null, null) == 0) {
                throw IllegalStateException("MediaStore publish")
            }
        } catch (e: Exception) {
            try {
                contentResolver.delete(uri, null, null)
            } catch (ignored: Exception) {
                // Partial cleanup is best-effort.
            }
            throw e
        }
        val actualName = downloadDisplayName(uri) ?: uniqueName
        val location = when {
            isImage -> s("Galeri (Pictures/Muse Deck)",
                "the Gallery (Pictures/Muse Deck)")
            isVideo -> s("Galeri (Movies/Muse Deck)",
                "the Gallery (Movies/Muse Deck)")
            else -> s("folder Downloads", "the Downloads folder")
        }
        return SavedDownload(actualName, location, uri.toString(),
            finalMime)
    }

    private fun saveToCustomFolder(
        treeUri: String,
        finalName: String,
        finalMime: String,
        headBytes: ByteArray,
        input: InputStream,
        onProgress: (Long) -> Unit = {},
        abortIfBlocked: Boolean = false
    ): SavedDownload {
        val tree = Uri.parse(treeUri)
        val parentDoc = DocumentsContract.buildDocumentUriUsingTree(
            tree, DocumentsContract.getTreeDocumentId(tree)
        )
        fun exists(name: String): Boolean {
            val childrenUri = DocumentsContract
                .buildChildDocumentsUriUsingTree(
                    tree, DocumentsContract.getTreeDocumentId(tree)
                )
            contentResolver.query(
                childrenUri,
                arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
                null, null, null
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    if (cursor.getString(0) == name) return true
                }
            }
            return false
        }
        val uniqueName = uniqueDownloadName(finalName) { exists(it) }
        val target = DocumentsContract.createDocument(
            contentResolver, parentDoc, finalMime, uniqueName
        ) ?: throw IllegalStateException("createDocument null")
        try {
            contentResolver.openOutputStream(target)?.use { out ->
                writeDownloadBody(out, headBytes, input, onProgress, abortIfBlocked)
            } ?: throw IllegalStateException("openOutputStream null")
        } catch (e: Exception) {
            try {
                DocumentsContract.deleteDocument(contentResolver, target)
            } catch (ignored: Exception) {
                // Partial cleanup is best-effort.
            }
            throw e
        }
        val actualName = downloadDisplayName(target) ?: uniqueName
        return SavedDownload(
            actualName,
            s("folder custom pilihanmu", "your custom folder"),
            target.toString(), finalMime
        )
    }

    /** Android 8/9: no MediaStore Downloads; app external folder. */
    private fun saveToLegacyDownloads(
        finalName: String,
        finalMime: String,
        headBytes: ByteArray,
        input: InputStream,
        onProgress: (Long) -> Unit = {},
        abortIfBlocked: Boolean = false
    ): SavedDownload {
        val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
            ?: filesDir
        dir.mkdirs()
        val uniqueName = uniqueDownloadName(finalName) {
            File(dir, it).exists()
        }
        val file = File(dir, uniqueName)
        try {
            FileOutputStream(file).use { out ->
                writeDownloadBody(out, headBytes, input, onProgress, abortIfBlocked)
            }
        } catch (e: Exception) {
            file.delete()
            throw e
        }
        // file:// tidak bisa di-share/dibuka aplikasi lain
        // (FileUriExposedException); pakai FileProvider.
        val uri = androidx.core.content.FileProvider.getUriForFile(
            this, "$packageName.fileprovider", file
        )
        return SavedDownload(
            uniqueName, dir.absolutePath, uri.toString(), finalMime
        )
    }

    private fun downloadDisplayName(uri: Uri): String? = try {
        contentResolver.query(
            uri,
            arrayOf(MediaStore.MediaColumns.DISPLAY_NAME),
            null, null, null
        )?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    } catch (e: Exception) {
        null
    }

    /**
     * HTTP download inside the app, so traffic follows the app VPN
     * tunnel (fail-closed included) instead of escaping through
     * DownloadManager. Redirects are followed manually (max 5) and
     * the session cookie only goes to the original host or muse.ai,
     * never to a redirect CDN.
     */
    private fun downloadHttpToFolder(
        accountId: String,
        url: String,
        userAgent: String?,
        suggested: String?,
        mime: String?
    ): SavedDownload {
        var currentUrl = url
        var redirects = 0
        while (true) {
            if (vpnState.blocked) {
                throw IllegalStateException(
                    s(
                        "VPN belum terbukti tersambung (fail-closed)",
                        "VPN not proven connected (fail-closed)"
                    )
                )
            }
            val connection = (java.net.URL(currentUrl).openConnection()
                as java.net.HttpURLConnection).apply {
                connectTimeout = 15_000
                readTimeout = 120_000
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", userAgent ?: "")
                val host = java.net.URL(currentUrl).host
                val originalHost = java.net.URL(url).host
                if (host == originalHost || isAutofillHost(host)) {
                    val cookies = cookieHeader(accountId, currentUrl)
                    if (cookies != null) {
                        setRequestProperty("Cookie", cookies)
                    }
                }
            }
            try {
                val code = connection.responseCode
                if (code in 300..399) {
                    val location = connection.getHeaderField("Location")
                    if (location.isNullOrEmpty() || redirects >= 5) {
                        throw IllegalStateException("HTTP $code")
                    }
                    val nextUrl = java.net.URL(
                        java.net.URL(currentUrl), location
                    ).toString()
                    if (isRedirectDowngrade(currentUrl, nextUrl)) {
                        throw IllegalStateException(
                            s(
                                "Redirect download turun dari https " +
                                    "ke http, ditolak demi keamanan",
                                "Download redirect downgraded " +
                                    "from https to http, refused " +
                                    "for safety"
                            )
                        )
                    }
                    currentUrl = nextUrl
                    redirects++
                    continue
                }
                if (code !in 200..299) {
                    throw IllegalStateException("HTTP $code")
                }
                val headerName = contentDispositionFileName(
                    connection.getHeaderField("Content-Disposition")
                )
                val headerMime = connection.contentType ?: mime
                return saveDownloadStream(
                    headerName ?: suggested, headerMime,
                    totalBytes = connection.contentLengthLong,
                    abortIfBlocked = true
                ) { connection.inputStream }
            } finally {
                connection.disconnect()
            }
        }
    }

    private fun notificationsDialog() {
        fun mark(enabled: Boolean): String = if (enabled) " ✓" else ""
        choiceDialog(
            title = s("Notifikasi", "Notifications"),
            message = s(
                "Notifikasi sistem untuk peristiwa aplikasi. Suara " +
                    "bawaan menyala. Notifikasi pembaruan berkala diatur " +
                    "di tab Setelan, lalu Pembaruan. Semua butuh izin notifikasi " +
                    "Android; menyalakan pilihan di sini akan " +
                    "memintanya bila belum diberikan.",
                "System notifications for app events. Sound is on " +
                    "by default. Periodic update notifications are " +
                    "set in the Settings tab, then Updates. All of these need Android's " +
                    "notification permission; turning an option on " +
                    "here will ask for it if not yet granted."
            ),
            choices = listOf(
                s(
                    "VPN putus / terhubung kembali",
                    "VPN dropped / reconnected"
                ) + mark(store.notifyVpnEvents),
                s("Download selesai", "Download finished") +
                    mark(store.notifyDownloads),
                s(
                    "Agent selesai / menunggu persetujuan",
                    "Agent done / waiting for approval"
                ) + mark(store.notifyAgentEvents),
                s("Suara notifikasi", "Notification sound") +
                    mark(store.notifySound)
            ),
            negativeLabel = s("Tutup", "Close")
        ) { which ->
            val turningOn = when (which) {
                0 -> {
                    store.notifyVpnEvents = !store.notifyVpnEvents
                    store.notifyVpnEvents
                }
                1 -> {
                    store.notifyDownloads = !store.notifyDownloads
                    if (!store.notifyDownloads) {
                        EventNotifications.cancelDownloadProgress(this)
                    }
                    store.notifyDownloads
                }
                2 -> {
                    store.notifyAgentEvents =
                        !store.notifyAgentEvents
                    store.notifyAgentEvents
                }
                else -> {
                    store.notifySound = !store.notifySound
                    store.notifySound
                }
            }
            if (turningOn && Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(
                    this, android.Manifest.permission.POST_NOTIFICATIONS
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                eventNotificationPermissionLauncher.launch(
                    android.Manifest.permission.POST_NOTIFICATIONS
                )
            } else {
                notificationsDialog()
            }
        }
    }

    /**
     * Auto-approve: opt-in, bawaan mati. Menyalakan lewat konfirmasi
     * eksplisit karena fitur ini mengeklik tombol persetujuan tanpa
     * bertanya; mematikan langsung berlaku.
     */
    private fun autoApproveDialog() {
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(8))
        }
        val status = label("", 14f, color = inkSecondary).apply {
            isSingleLine = false
        }
        fun refreshStatus() {
            val master = if (store.autoApprove) s("NYALA", "ON") else s("MATI", "OFF")
            val profileNote = s(
                "Master untuk semua profil; tiap akun bisa dinyalakan/dimatikan sendiri lewat ⋮ di Chat.",
                "Master for all profiles; each account can be switched on/off from ⋮ in Chat."
            )
            val limits = s(
                "Batas: ${AutoApprove.HOURLY_CAP} klik approval per akun " +
                    "per jam bergulir · maks ${AutoApprove.MAX_CLICKS_PER_SCAN} " +
                    "klik per scan · scan tiap 5 detik.",
                "Limits: ${AutoApprove.HOURLY_CAP} approval clicks per " +
                    "account per rolling hour · max " +
                    "${AutoApprove.MAX_CLICKS_PER_SCAN} clicks per scan · " +
                    "scan every 5 s."
            ) + autoApprovePausedSummary()
            val base = s(
                "Master: $master. $profileNote\n$limits",
                "Master: $master. $profileNote\n$limits"
            )
            val last = autoApproveLastSummary()
            status.text = if (last.isEmpty()) base else s(
                "$base\n$last", "$base\n$last"
            )
        }
        val toggle = SwitchCompat(this).apply {
            isChecked = store.autoApprove
            text = s("Auto-approve", "Auto-approve")
            textSize = 16f
            setTextColor(ink)
            minHeight = dp(48)
        }
        fun attachListener() {
            toggle.setOnCheckedChangeListener { view, checked ->
                if (checked == store.autoApprove) {
                    return@setOnCheckedChangeListener
                }
                if (!checked) {
                    store.autoApprove = false
                    autoApproveEnabled = false
                    toast(s("Auto-approve mati.", "Auto-approve is off."))
                    refreshStatus()
                    return@setOnCheckedChangeListener
                }
                val revert = {
                    view.setOnCheckedChangeListener(null)
                    view.isChecked = false
                    attachListener()
                }
                AlertDialog.Builder(this)
                    .setTitle(s("Nyalakan Auto-Approve?", "Turn on Auto-Approve?"))
                    .setMessage(
                        s(
                            "Halaman akun akan mengklik Izinkan/Setujui tanpa " +
                                "bertanya dulu. Nyalakan hanya jika kamu " +
                                "memercayai agent di setiap akun. Bisa dimatikan " +
                                "kapan saja.",
                            "Account pages will click Allow/Approve without " +
                                "asking first. Only turn this on if you trust " +
                                "every account's agent. It can be turned off " +
                                "any time."
                        )
                    )
                    .setPositiveButton(s("Nyalakan", "Turn on")) { _, _ ->
                        store.autoApprove = true
                        autoApproveEnabled = true
                        toast(s("Auto-approve nyala.", "Auto-approve is on."))
                        refreshStatus()
                    }
                    .setNegativeButton(s("Batal", "Cancel")) { _, _ -> revert() }
                    .setOnCancelListener { revert() }
                    .show()
            }
        }
        attachListener()
        body.addView(toggle)
        body.addView(status)
        refreshStatus()
        AlertDialog.Builder(this)
            .setTitle(s("Auto-approve", "Auto-approve"))
            .setView(body)
            .setNeutralButton(s("Salin HTML kartu", "Copy card HTML")) { _, _ ->
                copyApprovalCardHtml()
            }
            .setPositiveButton(s("Tutup", "Close"), null)
            .show()
    }

    /**
     * Nama akun yang sedang dijeda batas per jam, untuk dialog
     * Auto-approve (kosong bila tidak ada).
     */
    private fun autoApprovePausedSummary(): String {
        val now = System.currentTimeMillis()
        val paused = autoApproveWindows.filterValues { !it.allowed(now) }
        if (paused.isEmpty()) return ""
        val names = paused.keys.take(4).map { id ->
            accounts.firstOrNull { it.id == id }?.name ?: id
        }
        return "\n\n" + s(
            "Dijeda (batas per jam): " + names.joinToString(", "),
            "Paused (hourly limit): " + names.joinToString(", ")
        )
    }

    // ---------------- Muse Space (central chat) ----------------

    private val spaceClient by lazy { CloudflareSpaceClient(this) }
    private val spaceController by lazy { SpaceController(spaceClient) }
    private val spaceDispatcher by lazy { SpaceDispatcher(this) }
    private val spaceScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private var spaceDialogRef: AlertDialog? = null
    private var spaceList: LinearLayout? = null
    private var spaceInput: EditText? = null
    private var spaceStatusView: TextView? = null
    private var spaceTargets: MutableSet<String> = mutableSetOf()
    @Volatile
    private var spacePolling = false

    /**
     * Pastikan halaman akun siap: buka akunnya bila belum terbuka atau
     * sedang tidur (switchAccount membuat/menampilkan WebView-nya),
     * lalu tunggu WebView muncul. Maks ~8 detik.
     */
    override suspend fun prepare(accountId: String): Boolean =
        suspendCancellableCoroutine { cont ->
            mainHandler.post {
                val account = accounts.firstOrNull { it.id == accountId }
                if (account == null) {
                    if (cont.isActive) cont.resume(false)
                    return@post
                }
                if (account.sleeping || webViews[accountId] == null) {
                    switchAccount(accountId)
                }
                waitForSpaceWebView(accountId, 0) { web ->
                    if (cont.isActive) cont.resume(web != null)
                }
            }
        }

    private fun waitForSpaceWebView(
        accountId: String,
        tries: Int,
        done: (WebView?) -> Unit
    ) {
        val web = webViews[accountId]
        if (web != null || tries >= 16) {
            done(web)
            return
        }
        mainHandler.postDelayed(
            { waitForSpaceWebView(accountId, tries + 1, done) },
            500
        )
    }

    /** Jalankan JS tetap milik app di halaman Muse akun (bukan eval kode lokal). */
    override suspend fun eval(accountId: String, script: String): String? =
        suspendCancellableCoroutine { cont ->
            mainHandler.post {
                val web = webViews[accountId]
                if (web == null) {
                    if (cont.isActive) cont.resume(null)
                } else {
                    try {
                        web.evaluateJavascript(script) { raw ->
                            if (cont.isActive) cont.resume(raw)
                        }
                    } catch (e: Exception) {
                        if (cont.isActive) cont.resume(null)
                    }
                }
            }
        }

    private fun spaceMention(name: String): String =
        name.lowercase().replace(Regex("[^a-z0-9]+"), "-")
            .trim('-').ifEmpty { "muse" }

    private fun spaceDialog() {
        if (spaceDialogRef?.isShowing == true) return
        val initialConfig = spaceClient.loadConfig()
        spaceController.updateConfig(initialConfig)
        if (!initialConfig.isConfigured) {
            // Belum dikonfigurasi: tampilkan Setup saja, jangan menumpuk
            // dialog Grup kosong di belakangnya.
            spaceSetupDialog()
            return
        }
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        spaceStatusView = label("", 14f, color = inkSecondary).apply {
            isSingleLine = false
        }.also { body.addView(it) }
        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
            )
        }
        spaceList = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        scroll.addView(spaceList)
        body.addView(scroll)
        spaceInput = EditText(this).apply {
            hint = s("Ketik pesan…", "Message…")
            minHeight = dp(48)
            setSingleLine(false)
        }
        body.addView(spaceInput)
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        row.addView(smallButton(s("Kirim", "Send")) { sendSpaceMessage() }.apply {
            layoutParams = LinearLayout.LayoutParams(0, dp(48), 1f)
        })
        // Akun/Undang/Atur pindah ke overflow ⋯: satu baris aksi,
        // tombol primer jelas, hemat lebar di layar sempit.
        row.addView(smallButton("⋯") { spaceOverflowMenu() }.apply {
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
                .apply { marginStart = dp(6) }
            contentDescription = s(
                "Menu lain: akun, undang, atur",
                "More: accounts, invite, setup"
            )
        })
        body.addView(row)
        spaceDialogRef = AlertDialog.Builder(this)
            .setTitle(s("Grup (Muse Space)", "Group (Muse Space)"))
            .setView(body)
            .setOnDismissListener {
                spacePolling = false
                spaceController.onChange = null
            }
            .show()
        // Dialog memakai ±82% tinggi layar supaya ScrollView (weight 1)
        // punya ruang nyata di HP pendek maupun tinggi.
        spaceDialogRef?.window?.setLayout(
            ViewGroup.LayoutParams.MATCH_PARENT,
            (resources.displayMetrics.heightPixels * 0.82f).toInt()
        )
        spaceController.onChange = { mainHandler.post { renderSpace() } }
        if (spaceTargets.isEmpty()) {
            spaceTargets = accounts.map { it.id }.toMutableSet()
        }
        renderSpace()
        startSpacePolling()
    }

    private fun startSpacePolling() {
        if (spacePolling) return
        spacePolling = true
        spaceScope.launch {
            while (spacePolling) {
                spaceController.poll()
                delay(4_000L)
            }
        }
    }

    private fun renderSpace() {
        val connected = spaceController.isConnected
        spaceStatusView?.apply {
            text = when {
                spaceController.status != null -> spaceController.status
                connected ->
                    "● " + s("Terhubung", "Connected") + " · " +
                        spaceController.config.normalizedRoom
                else -> "○ " + s("Belum terhubung", "Not connected")
            }
            setTextColor(
                when {
                    spaceController.status != null -> warning
                    connected -> success
                    else -> inkSecondary
                }
            )
        }
        val list = spaceList ?: return
        list.removeAllViews()
        if (spaceController.messages.isEmpty()) {
            list.addView(
                label(
                    s(
                        "Belum ada pesan. Kirim pesan pertama.",
                        "No messages yet. Send the first one."
                    ),
                    13f, color = inkSecondary
                ).apply { setPadding(dp(4), dp(8), dp(4), dp(8)) }
            )
            return
        }
        for (msg in spaceController.messages.takeLast(60)) {
            val isUser = msg.role == "user"
            val bubble = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(10), dp(8), dp(10), dp(8))
                background = roundedBg(if (isUser) fillControl else card, 12)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply {
                    topMargin = dp(6)
                    if (isUser) marginEnd = dp(24) else marginStart = dp(24)
                }
            }
            bubble.addView(
                label(
                    msg.sender, 11f, bold = true,
                    color = if (isUser) inkSecondary else accent
                )
            )
            bubble.addView(
                label(msg.text, 14f).apply { isSingleLine = false }
            )
            list.addView(bubble)
        }
    }

    private fun sendSpaceMessage() {
        val input = spaceInput ?: return
        val text = input.text.toString().trim()
        if (text.isEmpty()) return
        input.setText("")
        spaceScope.launch {
            spaceController.send(text)
            val config = spaceController.config
            if (!config.isConfigured) return@launch
            val targets = spaceTargets.ifEmpty { accounts.map { it.id }.toSet() }
            for (accountId in targets) {
                val account = accounts.firstOrNull { it.id == accountId } ?: continue
                val member = SpaceMember(account.id, account.name, spaceMention(account.name))
                val outcome = spaceDispatcher.dispatch(
                    member,
                    buildSpacePrompt(config, text)
                ) { progress ->
                    mainHandler.post { spaceStatusView?.text = progress }
                }
                when (outcome) {
                    is SpaceDispatcher.Outcome.Reply ->
                        spaceClient.postMessage(
                            config, account.name, outcome.text, emptyList(), "agent"
                        )
                    is SpaceDispatcher.Outcome.Failure ->
                        mainHandler.post { spaceStatusView?.text = outcome.message }
                }
            }
        }
    }

    private fun buildSpacePrompt(config: SpaceConfig, text: String): String =
        buildString {
            appendLine("Kamu anggota grup Muse Space room #${config.normalizedRoom}.")
            appendLine("Pesan pengguna terbaru: \"$text\"")
            appendLine("Balas singkat dan jelas sebagai bagian dari grup. Jangan mengubah pengaturan akun.")
        }

    private fun pickSpaceAccounts() {
        val items = accounts.map { it.name }.toTypedArray()
        val checked = accounts.map { it.id in spaceTargets }.toBooleanArray()
        AlertDialog.Builder(this)
            .setTitle(s("Akun untuk dispatch", "Accounts to dispatch"))
            .setMultiChoiceItems(items, checked) { _, which, isChecked ->
                val id = accounts[which].id
                if (isChecked) spaceTargets.add(id) else spaceTargets.remove(id)
            }
            .setPositiveButton(s("Selesai", "Done"), null)
            .show()
    }

    private fun showSpaceInvite() {
        val config = spaceController.config
        if (!config.isConfigured) {
            spaceSetupDialog()
            return
        }
        val account = accounts.firstOrNull { webViews[it.id] != null }
            ?: accounts.firstOrNull()
        val name = account?.name ?: "Muse"
        val prompt = spaceClient.buildAgentInstructionPrompt(
            config, SpaceAgent(name, spaceMention(name))
        )
        AlertDialog.Builder(this)
            .setTitle(s("Undang akun Muse", "Invite a Muse account"))
            .setMessage(prompt)
            .setPositiveButton(s("Tutup", "Close"), null)
            .show()
    }

    /** Menu overflow dialog Grup: dispatch akun, undang, atur Space. */
    private fun spaceOverflowMenu() {
        val items = arrayOf(
            s("Akun untuk dispatch", "Accounts to dispatch"),
            s("Undang akun Muse", "Invite a Muse account"),
            s("Atur Space", "Space settings")
        )
        AlertDialog.Builder(this)
            .setTitle(s("Menu Grup", "Group menu"))
            .setItems(items) { _, which ->
                when (which) {
                    0 -> pickSpaceAccounts()
                    1 -> showSpaceInvite()
                    else -> spaceSetupDialog()
                }
            }
            .show()
    }

    /**
     * Form pengaturan Space: tiap field punya label permanen (hint saja
     * hilang saat diketik), dan config baru disimpan SETELAH testHealth
     * sukses. Error uji tampil di dalam dialog yang sama — tidak lagi
     * ditulis ke layar yang sudah tertutup.
     */
    private fun spaceSetupDialog() {
        val config = spaceController.config
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(8), dp(18), dp(4))
        }
        fun fieldLabel(text: String) = label(
            text, 12f, bold = true, color = inkSecondary
        ).apply { setPadding(0, dp(10), 0, dp(2)) }
        fun field(hintText: String, value: String, secret: Boolean = false) =
            EditText(this).apply {
                hint = hintText
                setText(value)
                minHeight = dp(44)
                background = roundedBg(fillControl, 10)
                setPadding(dp(10), dp(6), dp(10), dp(6))
                if (secret) {
                    inputType = android.text.InputType.TYPE_CLASS_TEXT or
                        android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
                }
            }
        body.addView(fieldLabel(s("URL worker (wajib)", "Worker URL (required)")))
        val url = field(s("https://…", "https://…"), config.normalizedBaseUrl)
        body.addView(url)
        body.addView(fieldLabel(s("Nama room (wajib)", "Room name (required)")))
        val room = field(s("contoh: rumah", "e.g. home"), config.normalizedRoom)
        body.addView(room)
        body.addView(fieldLabel(s("Token room (rahasia)", "Room token (secret)")))
        val token = field(s("Token…", "Token…"), config.token, secret = true)
        body.addView(token)
        body.addView(fieldLabel(s("Nama pengirim", "Sender name")))
        val sender = field(
            s("Nama pengirim (kosong = Anda)", "Sender name (empty = You)"),
            config.displayName
        )
        body.addView(sender)
        val status = label(
            s(
                "Pengaturan diuji dan disimpan setelah koneksi berhasil.",
                "Settings are tested and saved only once the connection succeeds."
            ),
            12f, color = inkSecondary
        ).apply { setPadding(0, dp(8), 0, 0) }
        body.addView(status)
        val scroll = ScrollView(this).apply { addView(body) }
        val dialog = AlertDialog.Builder(this)
            .setTitle(s("Pengaturan Space", "Space settings"))
            .setView(scroll)
            .setPositiveButton(s("Simpan & uji", "Save & test"), null)
            .setNegativeButton(s("Batal", "Cancel"), null)
            .create()
        dialog.setOnShowListener {
            val save = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            save.setOnClickListener {
                val candidate = SpaceConfig(
                    baseUrl = url.text.toString().trim(),
                    roomName = room.text.toString().trim(),
                    token = token.text.toString().trim(),
                    displayName = sender.text.toString().trim()
                        .ifEmpty { s("Anda", "You") }
                )
                if (candidate.normalizedBaseUrl.isEmpty() ||
                    candidate.normalizedRoom.isEmpty()
                ) {
                    status.setTextColor(danger)
                    status.text = s(
                        "URL worker dan nama room wajib diisi.",
                        "Worker URL and room name are required."
                    )
                    return@setOnClickListener
                }
                save.isEnabled = false
                status.setTextColor(inkSecondary)
                status.text = s("Menguji koneksi ke Space…", "Testing the Space connection…")
                spaceScope.launch {
                    val result = spaceClient.testHealth(candidate)
                    mainHandler.post {
                        if (!dialog.isShowing) return@post
                        result.onSuccess {
                            val saved = spaceClient.saveConfig(candidate)
                            spaceController.updateConfig(saved)
                            // refresh() itu suspend: jalankan di scope, bukan di
                            // dalam mainHandler.post (bukan koroutin).
                            spaceScope.launch { spaceController.refresh() }
                            startSpacePolling()
                            dialog.dismiss()
                            // Setup ditutup dulu, baru layar Grup dibuka.
                            spaceDialog()
                        }.onFailure { err ->
                            save.isEnabled = true
                            status.setTextColor(danger)
                            val detail = err.localizedMessage
                                ?: s("koneksi ditolak", "connection refused")
                            status.text = s("Gagal: $detail", "Failed: $detail")
                        }
                    }
                }
            }
        }
        dialog.show()
    }

    // ---------------- Pembaruan + diagnostik ----------------

    private fun updatesDialog() {
        val known = store.lastKnownUpdateVersion
        val skipped = store.skippedUpdateVersion
        val choices = mutableListOf(
            s("Periksa sekarang", "Check now"),
            s("Cek otomatis saat aplikasi dibuka", "Check automatically on open") +
                if (store.updateAutoCheck) " ✓" else "",
            s(
                "Notifikasi berkala (±sehari sekali)",
                "Periodic notifications (about once a day)"
            ) + if (store.updateNotifyEnabled) " ✓" else ""
        )
        var skipIndex = -1
        var stopSkipIndex = -1
        if (known != null && known != skipped &&
            compareVersions(known, BuildConfig.VERSION_NAME) > 0
        ) {
            choices.add(s("Lewati versi $known", "Skip version $known"))
            skipIndex = choices.size - 1
        }
        if (skipped != null) {
            choices.add(
                s(
                    "Berhenti melewati versi $skipped",
                    "Stop skipping version $skipped"
                )
            )
            stopSkipIndex = choices.size - 1
        }
        choiceDialog(
            title = s("Pembaruan", "Updates"),
            message = s(
                "Versi saat ini: ${BuildConfig.VERSION_NAME}. " +
                    "Cek pembaruan membaca daftar rilis proyek; unduh & " +
                    "pasang hanya berjalan bila kamu menekan tombolnya " +
                    "dan checksum cocok. " +
                    "Rilis ada di repo publik moccalatte/muse-deck, " +
                    "satu pintu dengan desktop — aplikasi tidak " +
                    "menanam token siapa pun.",
                "Current version: ${BuildConfig.VERSION_NAME}. " +
                    "Update checks read the project's release list; " +
                    "download & install only runs when you tap it and " +
                    "the checksum matches. " +
                    "Releases live in the public moccalatte/muse-deck " +
                    "repo, the same door as desktop — the app embeds " +
                    "nobody's token."
            ),
            choices = choices,
            negativeLabel = s("Tutup", "Close")
        ) { which ->
            when (which) {
                0 -> checkForUpdates(manual = true)
                1 -> {
                    store.updateAutoCheck = !store.updateAutoCheck
                    updatesDialog()
                }
                2 -> toggleUpdateNotifications()
                else -> {
                    when (which) {
                        skipIndex -> {
                            store.skippedUpdateVersion = known
                            toast(
                                s(
                                    "Versi $known dilewati. Versi yang lebih " +
                                        "baru tetap diberitahukan.",
                                    "Version $known skipped. Newer versions " +
                                        "will still be announced."
                                )
                            )
                        }
                        stopSkipIndex -> store.skippedUpdateVersion = null
                    }
                    updatesDialog()
                }
            }
        }
    }

    private fun toggleUpdateNotifications() {
        if (store.updateNotifyEnabled) {
            store.updateNotifyEnabled = false
            UpdateWorker.cancel(this)
            toast(
                s(
                    "Notifikasi pembaruan berkala mati.",
                    "Periodic update notifications are off."
                )
            )
            updatesDialog()
            return
        }
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(
                this, android.Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            notificationPermissionLauncher.launch(
                android.Manifest.permission.POST_NOTIFICATIONS
            )
            return
        }
        store.updateNotifyEnabled = true
        UpdateWorker.schedule(this)
        toast(
            s(
                "Notifikasi pembaruan berkala nyala.",
                "Periodic update notifications are on."
            )
        )
        updatesDialog()
    }

    private fun maybeAutoUpdateCheck() {
        if (!store.updateAutoCheck) return
        if (!updateCheckDue(
                store.lastUpdateCheckMs, System.currentTimeMillis(),
                UPDATE_CHECK_INTERVAL_MS
            )
        ) {
            return
        }
        checkForUpdates(manual = false)
    }

    private fun checkForUpdates(manual: Boolean) {
        var checkingDismissed = false
        val checking = if (manual) {
            AlertDialog.Builder(this)
                .setTitle(s("Pembaruan", "Updates"))
                .setMessage(s("Memeriksa…", "Checking…"))
                .setNegativeButton(s("Tutup", "Close"), null)
                .setOnCancelListener { checkingDismissed = true }
                .show()
        } else {
            null
        }
        io.execute {
            try {
                val latest = fetchLatestAndroidRelease(BuildConfig.VERSION_NAME)
                store.lastUpdateCheckMs = System.currentTimeMillis()
                if (latest != null) {
                    store.lastKnownUpdateVersion = latest.version
                }
                runOnUiThread {
                    checking?.dismiss()
                    if (checkingDismissed) return@runOnUiThread
                    when {
                        shouldNotifyUpdate(
                            BuildConfig.VERSION_NAME, latest,
                            store.skippedUpdateVersion
                        ) && latest != null -> updateFoundDialog(latest)
                        manual -> errorDialog(
                            s("Pembaruan", "Updates"),
                            if (latest == null) {
                                s(
                                    "Belum ada rilis Android di daftar rilis.",
                                    "No Android release in the release list yet."
                                )
                            } else if (
                                compareVersions(
                                    latest.version, BuildConfig.VERSION_NAME
                                ) > 0
                            ) {
                                s(
                                    "Versi ${latest.version} tersedia, tapi " +
                                        "kamu melewati versi ini. Berhenti " +
                                        "melewati di tab Setelan, lalu Pembaruan, " +
                                        "untuk diberitahu lagi.",
                                    "Version ${latest.version} is " +
                                        "available, but you skipped this " +
                                        "version. Stop skipping it in " +
                                        "the Settings tab, then Updates, to be " +
                                        "notified again."
                                )
                            } else {
                                s(
                                    "Sudah versi terbaru yang terdaftar " +
                                        "(${latest.version}).",
                                    "Already on the latest listed version " +
                                        "(${latest.version})."
                                )
                            }
                        )
                        else -> Unit
                    }
                }
            } catch (e: UpdateFetchException) {
                AppLog.log("update_check_failed ${e.kind.name.lowercase()}")
                if (e.kind != UpdateFetchError.NETWORK) {
                    // Jangan cek otomatis berulang-ulang saat daftar
                    // rilis tidak terjangkau; cek manual selalu bisa.
                    store.lastUpdateCheckMs = System.currentTimeMillis()
                }
                runOnUiThread {
                    checking?.dismiss()
                    if (manual && !checkingDismissed) {
                        errorDialog(
                            s("Pembaruan", "Updates"),
                            when (e.kind) {
                                UpdateFetchError.NOT_ACCESSIBLE -> s(
                                    "Daftar rilis tidak bisa diakses " +
                                        "saat ini. Ini bukan berarti " +
                                        "sudah versi terbaru.",
                                    "The release list is not accessible " +
                                        "right now. This does not mean " +
                                        "you are on the latest version."
                                )
                                UpdateFetchError.NETWORK -> s(
                                    "Cek pembaruan gagal karena jaringan. " +
                                        "Coba lagi nanti.",
                                    "The update check failed because of " +
                                        "the network. Try again later."
                                )
                                UpdateFetchError.BAD_RESPONSE -> s(
                                    "Jawaban daftar rilis tidak terbaca.",
                                    "The release list response could " +
                                        "not be read."
                                )
                            }
                        )
                    }
                }
            }
        }
    }

    private fun updateFoundDialog(latest: ReleaseInfo) {
        choiceDialog(
            title = s(
                "Muse Deck ${latest.version} tersedia",
                "Muse Deck ${latest.version} is available"
            ),
            message = s(
                "Versi saat ini ${BuildConfig.VERSION_NAME}. Unduh & pasang " +
                    "mencocokkan checksum resmi lalu Android meminta " +
                    "konfirmasi pasang. Atau buka halaman rilis, atau " +
                    "lewati versi ini.",
                "Current version ${BuildConfig.VERSION_NAME}. Download & " +
                    "install verifies the official checksum, then Android " +
                    "asks you to confirm the install. Or open the release " +
                    "page, or skip this version."
            ),
            choices = listOf(
                s("Unduh & pasang", "Download & install"),
                s("Buka halaman rilis", "Open release page"),
                s("Lewati versi ini", "Skip this version")
            ),
            negativeLabel = s("Nanti", "Later")
        ) { which ->
            when (which) {
                0 -> downloadInstallUpdate(latest)
                1 -> {
                    if (latest.url.isNotEmpty()) {
                        openExternal(latest.url.toUri())
                    }
                }
                2 -> {
                    store.skippedUpdateVersion = latest.version
                    toast(
                        s(
                            "Versi ${latest.version} dilewati.",
                            "Version ${latest.version} skipped."
                        )
                    )
                }
            }
        }
    }


    /**
     * Unduh APK rilis, cocokkan SHA-256 dengan SHA256SUMS.txt resmi,
     * lalu serahkan ke pemasang sistem (konfirmasi Android). Checksum
     * tidak cocok = file dibuang, tidak ada yang dipasang.
     */
    private fun downloadInstallUpdate(latest: ReleaseInfo) {
        if (latest.apkUrl.isEmpty() || latest.sumsUrl.isEmpty()) {
            errorDialog(
                s("Pembaruan", "Updates"),
                s(
                    "Rilis ini tidak punya paket Android yang bisa " +
                        "diverifikasi. Buka halaman rilis untuk unduh manual.",
                    "This release has no verifiable Android package. " +
                        "Open the release page to download manually."
                )
            )
            return
        }
        if (!packageManager.canRequestPackageInstalls()) {
            toast(
                s(
                    "Izinkan Muse Deck memasang aplikasi, lalu coba lagi.",
                    "Allow Muse Deck to install apps, then try again."
                )
            )
            try {
                startActivity(
                    Intent(
                        android.provider.Settings
                            .ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName")
                    )
                )
            } catch (e: Exception) {
                // Pengaturan tidak tersedia; toast di atas sudah jelas.
            }
            return
        }
        // Bisa dibatalkan: jaringan macet tidak boleh mengunci
        // pengguna di modal tanpa jalan keluar. Bendera dicek di
        // loop unduhan; file parsial dibuang.
        val cancelled = java.util.concurrent.atomic.AtomicBoolean(false)
        val progress = AlertDialog.Builder(this)
            .setTitle(s("Pembaruan", "Updates"))
            .setMessage(
                s(
                    "Mengunduh dan memverifikasi…",
                    "Downloading and verifying…"
                )
            )
            .setCancelable(false)
            .setNegativeButton(s("Batalkan", "Cancel")) { _, _ ->
                cancelled.set(true)
            }
            .show()
        io.execute {
            try {
                fun open(url: String): java.net.HttpURLConnection {
                    val connection =
                        (java.net.URL(url).openConnection()
                            as java.net.HttpURLConnection).apply {
                            connectTimeout = 15_000
                            readTimeout = 120_000
                            setRequestProperty(
                                "User-Agent",
                                "MuseDeck/${BuildConfig.VERSION_NAME} (Android)"
                            )
                        }
                    if (connection.responseCode !in 200..299) {
                        val code = connection.responseCode
                        connection.disconnect()
                        throw IllegalStateException("HTTP $code")
                    }
                    return connection
                }
                // SHA256SUMS kecil; APK di-stream ke file sambil
                // di-hash, tidak dimuat utuh ke memori.
                val sumsConnection = open(latest.sumsUrl)
                val sums = try {
                    sumsConnection.inputStream.use { input ->
                        val buffer = ByteArray(1024 * 1024 + 1)
                        var count = 0
                        while (count < buffer.size) {
                            val read = input.read(
                                buffer, count, buffer.size - count
                            )
                            if (read < 0) break
                            count += read
                        }
                        if (count > 1024 * 1024) {
                            throw IllegalStateException("sums-too-large")
                        }
                        String(buffer, 0, count, Charsets.UTF_8)
                    }
                } finally {
                    sumsConnection.disconnect()
                }
                val expected = expectedChecksum(sums, latest.apkName)
                    ?: throw IllegalStateException("checksum-missing")
                val dir = java.io.File(cacheDir, "updates").apply { mkdirs() }
                // Nama aset tidak boleh keluar dari folder updates.
                val file = java.io.File(
                    dir, safeDownloadFileName(latest.apkName)
                )
                val digest = java.security.MessageDigest
                    .getInstance("SHA-256")
                val apkConnection = open(latest.apkUrl)
                try {
                    apkConnection.inputStream.use { input ->
                        file.outputStream().use { out ->
                            val buffer = ByteArray(64 * 1024)
                            var total = 0L
                            while (true) {
                                if (cancelled.get()) {
                                    throw IllegalStateException(
                                        "cancelled"
                                    )
                                }
                                val read = input.read(buffer)
                                if (read < 0) break
                                total += read
                                if (total > MAX_DOWNLOAD_BYTES) {
                                    throw IllegalStateException(
                                        "too-large"
                                    )
                                }
                                digest.update(buffer, 0, read)
                                out.write(buffer, 0, read)
                            }
                        }
                    }
                } finally {
                    apkConnection.disconnect()
                }
                val actual = digest.digest()
                    .joinToString("") { "%02x".format(it) }
                if (actual != expected) {
                    file.delete()
                    throw IllegalStateException("checksum-mismatch")
                }
                val uri = androidx.core.content.FileProvider.getUriForFile(
                    this, "$packageName.fileprovider", file
                )
                runOnUiThread {
                    progress.dismiss()
                    val intent = Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(
                            uri,
                            "application/vnd.android.package-archive"
                        )
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    try {
                        startActivity(intent)
                    } catch (e: Exception) {
                        errorDialog(
                            s("Pembaruan", "Updates"),
                            s(
                                "Pemasang sistem tidak bisa dibuka. " +
                                    "Unduh manual dari halaman rilis.",
                                "The system installer could not be " +
                                    "opened. Download manually from " +
                                    "the release page."
                            )
                        )
                    }
                }
            } catch (e: Exception) {
                if (e.message == "cancelled") {
                    try {
                        java.io.File(
                            java.io.File(cacheDir, "updates"),
                            safeDownloadFileName(latest.apkName)
                        ).delete()
                    } catch (ignored: Exception) {
                        // File parsial di cache; sistem bisa membersihkan.
                    }
                    runOnUiThread {
                        progress.dismiss()
                        toast(
                            s(
                                "Unduh pembaruan dibatalkan.",
                                "Update download cancelled."
                            )
                        )
                    }
                    return@execute
                }
                runOnUiThread {
                    progress.dismiss()
                    errorDialog(
                        s("Pembaruan", "Updates"),
                        if (e.message?.startsWith("checksum") == true) {
                            s(
                                "Checksum tidak cocok — unduhan dibuang, " +
                                    "tidak ada yang dipasang.",
                                "Checksum mismatch — download discarded, " +
                                    "nothing installed."
                            )
                        } else {
                            s(
                                "Unduh pembaruan gagal. Coba lagi nanti " +
                                    "atau unduh manual dari halaman rilis.",
                                "Update download failed. Try again later " +
                                    "or download manually from the " +
                                    "release page."
                            )
                        }
                    )
                }
            }
        }
    }

    private fun diagnosticsReport(): String {
        val eff = currentEffectiveIsolation()
        val selected = profiles.firstOrNull { it.id == store.selectedProfileId }
        val webViewVersion = try {
            WebViewCompat.getCurrentWebViewPackage(this)?.versionName
        } catch (e: Exception) {
            null
        }
        return buildDiagnosticsReport(
            DiagnosticsInfo(
                appVersion = BuildConfig.VERSION_NAME,
                versionCode = BuildConfig.VERSION_CODE,
                androidRelease = Build.VERSION.RELEASE ?: "?",
                sdkInt = Build.VERSION.SDK_INT,
                device = "${Build.MANUFACTURER} ${Build.MODEL}".trim(),
                webViewVersion = webViewVersion ?: "?",
                multiProfileSupported = multiProfileSupported,
                accountCount = accounts.size,
                profileCount = profiles.size,
                // Nama/endpoint profil adalah data pengguna; laporan
                // hanya bilang ada/tidak.
                selectedProfile = selected?.let {
                    s("ada", "present")
                },
                vpnStatus = vpnState.status.name,
                uiLanguage = uiLang.name,
                isolationSummary = "tz=${store.isolation.tzMode.name.lowercase()}" +
                    "→${eff.timeZone ?: "system"}" +
                    " lang=${store.isolation.langMode.name.lowercase()}" +
                    "→${eff.language ?: "system"}",
                updateAutoCheck = store.updateAutoCheck,
                updateNotify = store.updateNotifyEnabled,
                skippedUpdateVersion = store.skippedUpdateVersion,
                previousCrash = AppLog.hasUnseenCrash(),
                customDownloadFolder = store.downloadTreeUri != null,
                notifyVpnEvents = store.notifyVpnEvents,
                notifyDownloads = store.notifyDownloads,
                notifySound = store.notifySound,
                logTail = AppLog.readTail()
            ),
            uiLang
        )
    }

    /**
     * Ukur geometri halaman Muse di perangkat ini: viewport, visual
     * viewport, kotak nav toolbar, komposer, dan env(safe-area-inset-bottom).
     * Dipakai untuk mendiagnosis pita kosong di bawah toolbar Muse.
     */
    private fun musePageReportDialog() {
        val web = activeWebView()
        if (web == null || vpnState.blocked) {
            toast(
                s(
                    "Buka tab Chat dengan halaman Muse dulu.",
                    "Open the Chat tab with a Muse page first."
                )
            )
            return
        }
        val js = """(function(){try{
          var nav=document.querySelector('nav.absolute.bottom-0');
          var nb=nav?nav.getBoundingClientRect():null;
          var cs=nav?getComputedStyle(nav):null;
          var probe=document.createElement('div');
          probe.style.cssText='position:fixed;left:0;bottom:0;padding-bottom:env(safe-area-inset-bottom);visibility:hidden';
          document.body.appendChild(probe);
          var envB=parseFloat(getComputedStyle(probe).paddingBottom)||0;
          probe.remove();
          var ta=document.querySelector('textarea,[contenteditable="true"]');
          var tb=ta?ta.getBoundingClientRect():null;
          var navs=document.querySelectorAll('nav').length;
          function atY(y){
            var a=document.elementsFromPoint(Math.round(innerWidth/2),y)||[];
            return a.slice(0,3).map(function(e){
              var r=e.getBoundingClientRect();
              var c=getComputedStyle(e);
              return e.tagName+'.'+String(e.className||'').slice(0,44)
                +'@'+Math.round(r.top)+'-'+Math.round(r.bottom)
                +'/'+c.position+'/'+c.paddingBottom;
            });
          }
          var vv=window.visualViewport;
          return JSON.stringify({
            vw:innerWidth,vh:innerHeight,dpr:Math.round(devicePixelRatio*100)/100,
            sw:document.documentElement.scrollWidth,
            vvh:vv?Math.round(vv.height):null,
            vvScale:vv?Math.round(vv.scale*1000)/1000:null,
            vvTop:vv?Math.round(vv.offsetTop):null,
            htmlH:Math.round(document.documentElement.getBoundingClientRect().height),
            bodyH:Math.round(document.body.getBoundingClientRect().height),
            navs:navs,
            nav:nb?{t:Math.round(nb.top),b:Math.round(nb.bottom),h:Math.round(nb.height),
              pos:cs.position,pb:cs.paddingBottom,cls:(nav.className||'').slice(0,80)}:null,
            composer:tb?{t:Math.round(tb.top),b:Math.round(tb.bottom)}:null,
            envB:envB,
            atB:atY(innerHeight-6),at40:atY(innerHeight-40),at90:atY(innerHeight-90),
            style:!!document.getElementById('musedeck-compact')
          });
        }catch(e){return 'ERR '+e}})()"""
        web.evaluateJavascript(js) { raw ->
            val text = try {
                org.json.JSONTokener(raw).nextValue() as? String ?: raw
            } catch (e: Exception) {
                raw
            }
            val meta = "webview ${web.width}x${web.height}px " +
                "textZoom=${web.settings.textZoom} " +
                "density=${resources.displayMetrics.densityDpi} " +
                "fontScale=${resources.configuration.fontScale}"
            AlertDialog.Builder(this)
                .setTitle(s("Ukur halaman Muse", "Measure Muse page"))
                .setMessage(meta + "\n" + text)
                .setPositiveButton(s("Tutup", "Close"), null)
                .show()
        }
    }

    private fun diagnosticsDialog() {
        AlertDialog.Builder(this)
            .setTitle(s("Diagnostik", "Diagnostics"))
            .setMessage(diagnosticsReport())
            .setPositiveButton(s("Bagikan", "Share")) { _, _ ->
                shareDiagnostics()
            }
            .setNeutralButton(s("Simpan file", "Save file")) { _, _ ->
                saveDiagnosticsLauncher.launch(
                    "musedeck-diagnostics-${BuildConfig.VERSION_NAME}-" +
                        "${BuildConfig.BUILD_STAMP}.txt"
                )
            }
            .setNegativeButton(s("Tutup", "Close"), null)
            .show()
    }

    private fun shareDiagnostics() {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(
                Intent.EXTRA_SUBJECT,
                s(
                    "Laporan diagnostik Muse Deck",
                    "Muse Deck diagnostics report"
                )
            )
            putExtra(Intent.EXTRA_TEXT, diagnosticsReport())
        }
        try {
            startActivity(
                Intent.createChooser(
                    intent,
                    s("Bagikan laporan diagnostik", "Share diagnostics report")
                )
            )
        } catch (e: Exception) {
            toast(
                s(
                    "Tidak ada aplikasi untuk membagikan laporan.",
                    "No app available to share the report."
                )
            )
        }
    }

    /** Crash proses sebelumnya: tawarkan laporan, lalu tandai dilihat. */
    private fun previousCrashDialog() {
        if (!AppLog.hasUnseenCrash() || isFinishing) return
        choiceDialog(
            title = s(
                "Aplikasi sebelumnya berhenti tidak normal",
                "The app previously stopped unexpectedly"
            ),
            message = s(
                "Muse Deck mencatat log error startup/crash di perangkat " +
                    "ini. Kamu bisa membagikan laporan diagnostik " +
                    "(tanpa nama akun, email, kunci, atau password) " +
                    "untuk membantu perbaikan.",
                "Muse Deck kept a startup/crash error log on this " +
                    "device. You can share a diagnostics report " +
                    "(no account names, emails, keys, or passwords) " +
                    "to help get it fixed."
            ),
            choices = listOf(
                s("Bagikan laporan diagnostik", "Share diagnostics report"),
                s("Lihat diagnostik", "View diagnostics")
            ),
            negativeLabel = s("Abaikan", "Dismiss"),
            onCancel = { AppLog.consumeCrash() }
        ) { which ->
            when (which) {
                0 -> shareDiagnostics()
                else -> diagnosticsDialog()
            }
            AppLog.consumeCrash()
        }
    }

    // ---------------- Render status ----------------

    private fun renderState() {
        if (!::statusText.isInitialized) return
        refreshIsolation()
        val state = vpnState
        statusText.text = when (state.status) {
            VpnStatus.DIRECT -> s("VPN mati", "VPN off")
            VpnStatus.CONNECTING -> s("Menyambung VPN…", "Connecting VPN…")
            VpnStatus.CONNECTED -> s("VPN terhubung", "VPN connected")
            VpnStatus.FAILED -> s("VPN gagal — trafik diblokir", "VPN failed — traffic blocked")
        }
        updateRouteChip()
        updateManageProfilesLabel()
        statusText.setTextColor(
            when (state.status) {
                VpnStatus.DIRECT -> ink
                VpnStatus.CONNECTING -> warning
                VpnStatus.CONNECTED -> success
                VpnStatus.FAILED -> danger
            }
        )
        ipText.text = when {
            // Singkat saja supaya tidak menimpa switch VPN di bar
            // sempit: status di atasnya sudah bilang mati/terhubung.
            state.ipNow != null && state.status == VpnStatus.CONNECTED ->
                "IP: ${state.ipNow}" +
                    (state.profileName?.let { "\n$it" } ?: "")
            state.ipNow != null -> "IP: ${state.ipNow}"
            state.status == VpnStatus.CONNECTING -> s("IP: memeriksa…", "IP: checking…")
            else -> "IP: —"
        }
        if (::vpnSwitch.isInitialized &&
            vpnSwitch.isChecked != state.vpnDesired
        ) {
            vpnSwitch.isChecked = state.vpnDesired
        }
        if (currentTab == DeckTab.PRIVACY) refreshPrivacy()
        // Kode negara rute pada baris Akun ikut segar saat
        // rute/isolasi berubah selagi layar Akun terbuka.
        if (currentTab == DeckTab.ACCOUNTS) refreshHub()
        retryButton.visibility =
            if (state.status == VpnStatus.FAILED) View.VISIBLE else View.GONE

        if (state.blocked) {
            blockedTitle.text = if (state.status == VpnStatus.CONNECTING) {
                s("Menyambung VPN…", "Connecting VPN…")
            } else {
                s("VPN gagal", "VPN failed")
            }
            // Pesan CONNECTING bawaan state machine masih Bahasa
            // Indonesia; tampilkan versi bahasa UI. Pesan FAILED sudah
            // dibuat dalam bahasa UI saat dispatch, tapi tetap dilewatkan
            // penerjemah error untuk jaga-jaga.
            blockedMessage.text = if (state.status == VpnStatus.CONNECTING) {
                s(
                    "Menyambung… muatan diblokir sementara supaya IP asli tidak bocor.",
                    "Connecting… loading is blocked for now so your real IP does not leak."
                )
            } else {
                localizeErrorMessage(state.message, uiLang)
            }
            blockedOverlay.visibility = View.VISIBLE
            blockedOverlay.bringToFront()
        } else {
            blockedOverlay.visibility = View.GONE
        }
    }

    private fun errorDialog(title: String, message: String) {
        // Callback async (download/import/update) bisa tiba sesudah
        // Activity ditutup: dialog di window mati = crash.
        if (isFinishing || isDestroyed) return
        AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton(s("Tutup", "Close"), null)
            .show()
    }

    private fun toast(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    }

    companion object {
        private const val MAX_DOWNLOAD_BYTES = 1024L * 1024 * 1024

        // Records the `download` attribute filename for the URL a
        // click is about to download; the native listener pairs it
        // back up by URL. Names are sanitised natively.
        private const val DOWNLOAD_NAME_CAPTURE_SCRIPT = """
            (function() {
              if (window.__museDeckDownloadNames) return;
              window.__museDeckDownloadNames = true;
              document.addEventListener('click', function(e) {
                var a = e.target && e.target.closest
                  ? e.target.closest('a[download]') : null;
                if (a && a.href && a.download) {
                  try {
                    MuseDeckDownload.name(a.href, a.download);
                  } catch (err) {}
                }
              }, true);
            })();
        """

        private const val HOME_URL = "https://muse.ai"

        /** Jeda probe radar status agent (round-robin). */
        private const val AGENT_PROBE_MS = 15_000L
        /** Jeda scan auto-approve (hanya berjalan bila dinyalakan). */
        private const val AUTO_APPROVE_MS = 5_000L
        /** Akun yang agent-nya sedang bekerja: scan ulang tiap 8 dtk. */
        private const val AUTO_APPROVE_ACTIVE_MS = 8_000L
        /** Akun idle/done/unknown: scan ulang tiap 20 dtk (hemat baterai). */
        private const val AUTO_APPROVE_IDLE_MS = 20_000L
        private const val CONNECT_TIMEOUT_MS = 30_000L
        private const val MONITOR_INTERVAL_MS = 20_000L
        private const val UPDATE_CHECK_INTERVAL_MS = 24L * 60 * 60 * 1000

        // Domain yang boleh navigasi di dalam WebView akun: Muse + login.
        // Sisanya dibuka di browser sistem.
        // Sama dengan ExternalLinks.IN_APP_HOSTS: dua daftar yang
        // berbeda membuat login Instagram/Facebook terlempar keluar
        // di satu jalur tapi tidak di jalur lain.
        private val IN_APP_HOST_SUFFIXES = listOf(
            "muse.ai",
            "accounts.google.com",
            "www.google.com",
            "facebook.com",
            "appleid.apple.com",
            "login.microsoftonline.com",
            "meta.com",
            "instagram.com"
        )
    }
}
