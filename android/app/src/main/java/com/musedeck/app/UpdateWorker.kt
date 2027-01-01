package com.musedeck.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Cek pembaruan berkala (WorkManager, ±sekali sehari, hanya saat ada
 * jaringan) + notifikasi sopan bila ada versi Android lebih baru yang
 * belum dilewati pengguna. Mati secara bawaan: hanya jalan setelah
 * pengguna menyalakannya di dialog Pembaruan… dan memberi izin
 * notifikasi Android. Tidak pernah mengunduh/memasang apa pun sendiri.
 */
class UpdateWorker(context: Context, params: WorkerParameters) :
    Worker(context, params) {

    override fun doWork(): Result {
        val store = Store(applicationContext)
        if (!store.updateNotifyEnabled) return Result.success()
        // Same fail-closed gate as the room worker: while the
        // VPN is desired but this app's tunnel is not proven up,
        // the periodic check must not reveal the real IP (and
        // app version) to the release host. The gate is not a
        // one-time pre-flight: it is rechecked inside the
        // shared fetch before every hop/chunk and once more
        // below before anything is recorded or notified, so a
        // tunnel dropping mid-check aborts fail-closed instead
        // of finishing over the real IP. Skipping keeps the
        // daily schedule; the next run tries again.
        if (RoomNotifyEngine.workerVpnBlocked(applicationContext, store)) {
            return Result.success()
        }
        val current = BuildConfig.VERSION_NAME
        val latest = try {
            fetchLatestAndroidRelease(current) {
                RoomNotifyEngine.workerVpnBlocked(
                    applicationContext, store
                )
            }
        } catch (e: UpdateFetchException) {
            AppLog.init(applicationContext)
            AppLog.log("update_check_failed ${e.kind.name.lowercase()}")
            // Route abort: nothing was recorded, the check
            // stays due for the next schedule — no retry storm
            // against a blocked route. Repo private / jaringan
            // sesaat: coba lagi jadwal berikut, jangan berisik
            // ke pengguna.
            return when (e.kind) {
                UpdateFetchError.NETWORK -> Result.retry()
                // Explicit: a route abort is a held check,
                // not a failure to retry or record.
                UpdateFetchError.ROUTE_BLOCKED -> Result.success()
                else -> Result.success()
            }
        }
        if (RoomNotifyEngine.workerVpnBlocked(applicationContext, store)) {
            return Result.success()
        }
        store.lastUpdateCheckMs = System.currentTimeMillis()
        if (latest != null) store.lastKnownUpdateVersion = latest.version
        if (shouldNotifyUpdate(current, latest, store.skippedUpdateVersion) &&
            latest != null
        ) {
            notifyUpdate(applicationContext, latest, store)
        }
        return Result.success()
    }

    companion object {
        private const val WORK_NAME = "musedeck-update-check"
        private const val CHANNEL_ID = "updates"
        private const val NOTIFICATION_ID = 2001

        /** Jadwalkan/perbarui cek berkala. Aman dipanggil berulang. */
        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<UpdateWorker>(
                24, TimeUnit.HOURS
            )
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, request
            )
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
        }

        private fun notifyUpdate(
            context: Context,
            latest: ReleaseInfo,
            store: Store
        ) {
            if (Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(
                    context, Manifest.permission.POST_NOTIFICATIONS
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                return
            }
            val indonesian =
                resolveUiLanguage(store.uiLanguageRaw, null) ==
                    UiLanguage.INDONESIAN
            val manager = NotificationManagerCompat.from(context)
            val channelId = if (store.notifySound) {
                "${CHANNEL_ID}_sound"
            } else {
                CHANNEL_ID
            }
            manager.createNotificationChannel(
                NotificationChannel(
                    channelId,
                    if (indonesian) "Pembaruan" else "Updates",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = if (indonesian) {
                        "Kabar versi Muse Deck yang lebih baru"
                    } else {
                        "News about newer Muse Deck versions"
                    }
                    if (store.notifySound) {
                        setSound(
                            android.media.RingtoneManager.getDefaultUri(
                                android.media.RingtoneManager.TYPE_NOTIFICATION
                            ),
                            android.media.AudioAttributes.Builder()
                                .setUsage(
                                    android.media.AudioAttributes
                                        .USAGE_NOTIFICATION
                                )
                                .build()
                        )
                    } else {
                        setSound(null, null)
                    }
                }
            )
            val intent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pending = PendingIntent.getActivity(
                context, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val title = if (indonesian) {
                "Muse Deck ${latest.version} tersedia"
            } else {
                "Muse Deck ${latest.version} is available"
            }
            val body = if (indonesian) {
                "Buka Muse Deck → Pembaruan… untuk melihat atau melewati " +
                    "versi ini."
            } else {
                "Open Muse Deck → Updates… to view or skip this version."
            }
            val notification = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
            try {
                manager.notify(NOTIFICATION_ID, notification)
            } catch (e: SecurityException) {
                // Izin dicabut di tengah jalan: diam saja.
            }
        }
    }
}
