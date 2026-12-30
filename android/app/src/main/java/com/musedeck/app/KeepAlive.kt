package com.musedeck.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Keep-alive (opt-in, default OFF): a foreground service that keeps
 * the process — and with it the awake account WebViews and their
 * auto-approve scan — alive after the user leaves the app or swipes
 * it away from Recents.
 *
 * Why `specialUse`: none of the predefined Android 14/15 foreground
 * service types describe "keep the user's own signed-in account
 * pages running so their opt-in approval automation keeps working".
 * `dataSync` is for transferring data and, since Android 15, is
 * stopped by the system after ~6 hours in 24 hours, which would
 * silently end keep-alive mid-day; `remoteMessaging`/`connectedDevice`
 * would be a false claim. `specialUse` with the declared subtype
 * property in the manifest is the honest type. This app is
 * sideloaded, so no Play Console declaration gates it, but the
 * subtype text still states the real purpose.
 *
 * Honest limits, also stated in the UI copy: force-stop always
 * kills it; some OEM battery savers kill foreground services on
 * swipe-away anyway; if the system kills the process under memory
 * pressure, START_STICKY may restart this service but the account
 * pages are gone until the user reopens the app (the notification
 * says so in that case).
 */
class KeepAliveService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel(this)
    }

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int
    ): Int {
        if (intent?.action == ACTION_STOP) {
            // Stop from the notification is a full opt-out. The
            // stopped flag goes up FIRST, synchronously, so a
            // bridge report or click eval already queued on the
            // main thread is gated when it runs after this —
            // no click may land after Stop (see
            // keepAliveClickBlocked). Then persist OFF so a
            // sticky restart or the next launch does not
            // resurrect it, and let the activity (alive or
            // retained) tear its background state down.
            KeepAliveRuntime.stopped = true
            // Not running from this moment, even though
            // onDestroy has not run yet: a quick toggle-on must
            // start the service again, not be told the dying
            // service is already up.
            running = false
            KeepAliveRuntime.clearPendingStartCallbacks()
            Store(this).keepAliveEnabled = false
            KeepAliveRuntime.onStopRequested?.invoke()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        if (!Store(this).keepAliveEnabled) {
            // Stale start (toggle already off): never linger,
            // and never let a waiting caller claim success.
            running = false
            KeepAliveRuntime.notifyStartResult(false)
            stopSelf()
            return START_NOT_STICKY
        }
        // A null intent means the system restarted us after killing
        // the process: the service is back but the account WebViews
        // are not, so the notification must not claim approvals are
        // still running.
        val restartedWithoutPages = intent == null
        val notification = buildNotification(
            this, restartedWithoutPages
        )
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(
                    NOTIFICATION_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            // ForegroundServiceStartNotAllowedException and friends:
            // log and die rather than crash the process the user is
            // trying to keep alive. The toggle is stored OFF —
            // keep-alive is NOT running, so nothing may retain a
            // session or claim success on its behalf; the waiting
            // caller is told so it can say so honestly.
            AppLog.log("keepalive_start_failed ${e.javaClass.simpleName}")
            running = false
            Store(this).keepAliveEnabled = false
            KeepAliveRuntime.notifyStartResult(false)
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        KeepAliveRuntime.stopped = false
        KeepAliveRuntime.notifyStartResult(true)
        AppLog.log(
            if (restartedWithoutPages) {
                "keepalive_restarted_without_pages"
            } else {
                "keepalive_started"
            }
        )
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Swipe-away from Recents is exactly what keep-alive exists
        // to survive: do NOT stopSelf here. The activity destroys
        // itself and hands its WebViews to the retained session
        // (MainActivity); this service keeps the process resident.
        AppLog.log("keepalive_task_removed_kept")
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        running = false
        AppLog.log("keepalive_stopped")
        super.onDestroy()
    }

    companion object {
        const val ACTION_START = "com.musedeck.app.KEEPALIVE_START"
        const val ACTION_STOP = "com.musedeck.app.KEEPALIVE_STOP"
        private const val CHANNEL_ID = "keepalive"
        private const val NOTIFICATION_ID = 7101

        @Volatile
        var running: Boolean = false
            private set

        /**
         * Start from a foreground context (toggle / app launch).
         * Enqueueing the start is NOT success: [onResult] fires
         * only after `startForeground` has actually succeeded
         * (true) or definitively failed (false, toggle stored
         * OFF). Callers must not claim keep-alive is on, retain
         * a session, or toast success before that confirmation.
         * Returns false when Android refuses even to enqueue.
         */
        fun start(
            context: Context,
            onResult: ((Boolean) -> Unit)? = null
        ): Boolean {
            if (running && !KeepAliveRuntime.stopped) {
                onResult?.invoke(true)
                return true
            }
            if (onResult != null) {
                KeepAliveRuntime.addPendingStartCallback(onResult)
            }
            return try {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, KeepAliveService::class.java)
                        .setAction(ACTION_START)
                )
                true
            } catch (e: Exception) {
                AppLog.log(
                    "keepalive_start_refused ${e.javaClass.simpleName}"
                )
                running = false
                Store(context).keepAliveEnabled = false
                KeepAliveRuntime.notifyStartResult(false)
                false
            }
        }

        fun stop(context: Context) {
            KeepAliveRuntime.stopped = true
            try {
                context.stopService(
                    Intent(context, KeepAliveService::class.java)
                )
            } catch (e: Exception) {
                AppLog.log(
                    "keepalive_stop_failed ${e.javaClass.simpleName}"
                )
            }
            // Clear the notification even when the service was
            // already dead (OEM kill): stopService on a dead
            // service removes nothing, and a stale permanent
            // notification would claim keep-alive still runs.
            try {
                context.getSystemService(
                    NotificationManager::class.java
                )?.cancel(NOTIFICATION_ID)
            } catch (e: Exception) {
                AppLog.log(
                    "keepalive_notify_cancel_failed " +
                        e.javaClass.simpleName
                )
            }
            running = false
        }

        /**
         * Re-post the running notification with current copy.
         * After a sticky restart the notification says the
         * account pages ended; once the user reopens the app
         * the pages are back, but start() short-circuits on
         * `running`, so without this refresh the stale
         * "pages ended" text (or an old UI language) stayed
         * forever while keep-alive actually ran.
         */
        fun refreshNotification(context: Context) {
            if (!running || KeepAliveRuntime.stopped) return
            if (!Store(context).keepAliveEnabled) return
            try {
                ensureChannel(context)
                context.getSystemService(
                    NotificationManager::class.java
                )?.notify(
                    NOTIFICATION_ID,
                    buildNotification(
                        context, restartedWithoutPages = false
                    )
                )
            } catch (e: Exception) {
                AppLog.log(
                    "keepalive_notify_refresh_failed " +
                        e.javaClass.simpleName
                )
            }
        }

        /**
         * Notification language: the stored UI choice wins; a
         * user who never chose gets their system locale, not a
         * hard-coded English default.
         */
        private fun notificationIndonesian(context: Context): Boolean =
            resolveUiLanguage(
                Store(context).uiLanguageRaw,
                context.resources.configuration.locales
                    .get(0)?.language
            ) == UiLanguage.INDONESIAN

        private fun ensureChannel(context: Context) {
            val indonesian = notificationIndonesian(context)
            val manager = context.getSystemService(
                NotificationManager::class.java
            ) ?: return
            // IMPORTANCE_LOW: permanent but silent, no heads-up.
            // The channel name follows the UI language at creation;
            // Android keeps the first name, so it stays bilingual-
            // neutral enough either way.
            val channel = NotificationChannel(
                CHANNEL_ID,
                if (indonesian) {
                    "Tetap berjalan di latar"
                } else {
                    "Keep running in background"
                },
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = if (indonesian) {
                    "Notifikasi permanen selagi Muse Deck menjaga " +
                        "akun dan auto-approve tetap berjalan."
                } else {
                    "Permanent notification while Muse Deck keeps " +
                        "accounts and auto-approve running."
                }
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }

        private fun buildNotification(
            context: Context,
            restartedWithoutPages: Boolean
        ): Notification {
            val indonesian = notificationIndonesian(context)
            val openIntent = PendingIntent.getActivity(
                context, 0,
                Intent(context, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP
                },
                PendingIntent.FLAG_UPDATE_CURRENT or
                    PendingIntent.FLAG_IMMUTABLE
            )
            val stopIntent = PendingIntent.getService(
                context, 1,
                Intent(context, KeepAliveService::class.java)
                    .setAction(ACTION_STOP),
                PendingIntent.FLAG_UPDATE_CURRENT or
                    PendingIntent.FLAG_IMMUTABLE
            )
            val title = if (indonesian) {
                "Muse Deck tetap berjalan"
            } else {
                "Muse Deck is staying awake"
            }
            val body = when {
                restartedWithoutPages && indonesian ->
                    "Android menghentikan prosesnya, jadi halaman " +
                        "akun berhenti. Ketuk untuk membuka lagi " +
                        "supaya auto-approve jalan kembali."
                restartedWithoutPages ->
                    "Android stopped the process, so the account " +
                        "pages ended. Tap to reopen so auto-approve " +
                        "runs again."
                indonesian ->
                    "Akun yang bangun dan auto-approve tetap " +
                        "berjalan di latar. Ketuk untuk membuka, " +
                        "atau Stop untuk mematikan."
                else ->
                    "Awake accounts and auto-approve keep running " +
                        "in the background. Tap to open, or Stop " +
                        "to turn this off."
            }
            return NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_keepalive)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(openIntent)
                .addAction(
                    0,
                    if (indonesian) "Stop" else "Stop",
                    stopIntent
                )
                .build()
        }
    }
}

/**
 * Process-wide bridge between the service and whichever
 * MainActivity instance currently owns the account WebViews (the
 * visible one, or the retained one after swipe-away). The service
 * must be able to tell that owner "the user pressed Stop" so a
 * retained session destroys its WebViews instead of approving on
 * with keep-alive off.
 */
object KeepAliveRuntime {
    @Volatile
    var onStopRequested: (() -> Unit)? = null

    /**
     * Set synchronously when Stop (notification) or toggle-off
     * ends keep-alive, cleared only when the foreground
     * service has actually started again. Queued/in-flight
     * background clicks check it at eval time, so nothing
     * clicks after Stop even if its bridge report was already
     * sitting in the main-thread queue.
     */
    @Volatile
    var stopped: Boolean = false

    /**
     * The MainActivity instance that currently owns the
     * account WebViews: the live one, the retained one after
     * swipe-away, then the adopting one. Bridge reports are
     * routed here at execution time (not bound to the instance
     * whose bridge received them), so a report queued before
     * adoption is handled by the adopter with the adopted
     * collections instead of being dropped with the dead
     * owner's handler queue.
     */
    @Volatile
    var currentOwner: MainActivity? = null

    /**
     * Shared main-thread handler for bridge reports. It must
     * NOT be an activity's own handler: retiring a dead owner
     * removes that handler's callbacks, which would silently
     * drop in-flight reports.
     */
    val bridgeHandler = Handler(Looper.getMainLooper())

    private val pendingStartCallbacks =
        mutableListOf<(Boolean) -> Unit>()

    fun addPendingStartCallback(callback: (Boolean) -> Unit) {
        synchronized(pendingStartCallbacks) {
            pendingStartCallbacks.add(callback)
        }
    }

    /** Drain and fire every waiting start confirmation. */
    fun notifyStartResult(started: Boolean) {
        val callbacks = synchronized(pendingStartCallbacks) {
            val copy = pendingStartCallbacks.toList()
            pendingStartCallbacks.clear()
            copy
        }
        for (callback in callbacks) callback(started)
    }

    /**
     * Drop waiting confirmations without firing them: Stop /
     * toggle-off already told the user what happened, so a
     * late "start failed" toast would be wrong.
     */
    fun clearPendingStartCallbacks() {
        synchronized(pendingStartCallbacks) {
            pendingStartCallbacks.clear()
        }
    }
}

/**
 * Pure keep-alive decisions, unit-tested without Android.
 *
 * [retainSessionOnDestroy]: when the activity is destroyed while
 * keep-alive is on AND the foreground service actually started
 * (startForeground succeeded), its WebViews must survive
 * (retained session); otherwise destroy as before so no page
 * outlives the app on the strength of an unconfirmed start.
 *
 * [shouldWatchdogScan]: the native watchdog force-scans awake
 * account pages in the background because hidden-page JS timers
 * can be throttled to ~1/minute by Chromium. It must never scan
 * while the route is fail-closed blocked, and never for a sleeping
 * or auto-approve-off account (the page script would ignore it,
 * but waking JS for nothing costs battery).
 */
fun retainSessionOnDestroy(
    keepAliveEnabled: Boolean,
    serviceRunning: Boolean,
    mainUiStarted: Boolean,
    hasWebViews: Boolean
): Boolean = keepAliveEnabled && serviceRunning &&
    mainUiStarted && hasWebViews

/**
 * Whether a queued/in-flight auto-approve click must be
 * dropped because keep-alive was stopped. Background only:
 * with the app in the foreground auto-approve runs as usual
 * with or without keep-alive, so Stop must not disable it
 * there; in the background (live activity or retained
 * session) Stop means no click lands afterwards.
 */
fun keepAliveClickBlocked(
    keepAliveStopped: Boolean,
    activityResumed: Boolean
): Boolean = keepAliveStopped && !activityResumed

/** What adoption must do with the retained owner's route. */
enum class RetainedRouteAction {
    /** Tunnel up + IP verified: keep it, no reconnect/reload. */
    KEEP_CONNECTED,

    /** Explicit direct, still direct: keep it, no reload. */
    KEEP_DIRECT,

    /**
     * Blocked, connecting, unverified, or tunnel down while a
     * VPN is desired: dispatch blocked before adopting (page
     * timers stay frozen, isolation stays fail-closed), then
     * reconnect / stay blocked through the normal startup path.
     */
    RECONNECT_BLOCKED,

    /**
     * Tunnel up but the user chose direct: dispatch blocked
     * before adopting, then go direct through the normal path
     * (stop tunnel, prove direct IP, reload) instead of
     * silently keeping pages on a tunnel the UI calls off.
     */
    GO_DIRECT
}

fun retainedRouteAction(
    status: VpnStatus,
    vpnDesiredOn: Boolean,
    ipVerified: Boolean,
    tunnelUp: Boolean
): RetainedRouteAction = when {
    status == VpnStatus.CONNECTED && vpnDesiredOn &&
        ipVerified && tunnelUp ->
        RetainedRouteAction.KEEP_CONNECTED
    status == VpnStatus.DIRECT && !vpnDesiredOn ->
        RetainedRouteAction.KEEP_DIRECT
    status == VpnStatus.CONNECTED && !vpnDesiredOn ->
        RetainedRouteAction.GO_DIRECT
    else -> RetainedRouteAction.RECONNECT_BLOCKED
}

fun shouldWatchdogScan(
    keepAliveEnabled: Boolean,
    serviceRunning: Boolean,
    keepAliveStopped: Boolean,
    activityResumed: Boolean,
    routeBlocked: Boolean,
    accountSleeping: Boolean,
    autoApproveEnabled: Boolean,
    hasWebView: Boolean
): Boolean = keepAliveEnabled && serviceRunning &&
    !keepAliveStopped && !activityResumed && !routeBlocked &&
    !accountSleeping && autoApproveEnabled && hasWebView

/** JS the watchdog evaluates; a no-op when the script is absent. */
const val KEEPALIVE_SCAN_SCRIPT =
    "if(window.__museDeckAutoApproveScan)" +
        "window.__museDeckAutoApproveScan();"
