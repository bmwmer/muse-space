package com.musedeck.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Notifikasi sistem untuk peristiwa aplikasi: VPN putus/terhubung
 * kembali dan download selesai (folder custom). Suara opsional,
 * bawaan menyala. Channel bersuara dan senyap dipisah karena setelan
 * suara channel Android tidak bisa diubah sesudah dibuat.
 *
 * Tidak ada notifikasi tanpa izin POST_NOTIFICATIONS dari pengguna,
 * dan tiap jenis bisa dimatikan di dialog Notifikasi….
 */
object EventNotifications {
    private const val ID_VPN = 3001
    private const val ID_DOWNLOAD = 3002
    private const val ID_AGENT_BASE = 4000
    private const val ID_AUTO_APPROVE_BASE = 5000

    /** Extra intent: buka akun ini (dari notifikasi radar). */
    const val EXTRA_OPEN_ACCOUNT_ID = "openAccountId"

    fun notifyVpnDropped(context: Context, store: Store) {
        if (!store.notifyVpnEvents) return
        val id = indonesian(store)
        post(
            context, store, ID_VPN, channelBase = "vpn_alert",
            channelName = if (id) "Status VPN" else "VPN status",
            title = if (id) {
                "VPN gagal/terputus — trafik diblokir"
            } else {
                "VPN failed/dropped — traffic blocked"
            },
            body = if (id) {
                "Tunnel putus. Muse Deck memblokir trafik akun supaya " +
                    "IP asli tidak bocor. Buka aplikasi untuk Coba lagi."
            } else {
                "The tunnel dropped. Muse Deck is blocking account " +
                    "traffic so your real IP does not leak. Open the " +
                    "app to try again."
            },
            priority = NotificationCompat.PRIORITY_DEFAULT,
            importance = NotificationManager.IMPORTANCE_DEFAULT
        )
    }

    fun notifyVpnReconnected(context: Context, store: Store) {
        if (!store.notifyVpnEvents) return
        val id = indonesian(store)
        post(
            context, store, ID_VPN, channelBase = "vpn_info",
            channelName = if (id) "Status VPN" else "VPN status",
            title = if (id) "VPN terhubung kembali" else "VPN reconnected",
            body = if (id) {
                "Tunnel naik lagi dan IP terverifikasi berganti."
            } else {
                "The tunnel is back up and the IP change is verified."
            },
            priority = NotificationCompat.PRIORITY_LOW,
            importance = NotificationManager.IMPORTANCE_LOW
        )
    }

    fun notifyDownloadDone(
        context: Context,
        store: Store,
        fileName: String,
        location: String,
        uriText: String? = null,
        mime: String? = null
    ) {
        if (!store.notifyDownloads) return
        val id = indonesian(store)
        // Ketuk notifikasi = buka file-nya langsung.
        val openIntent = if (!uriText.isNullOrEmpty()) {
            Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(android.net.Uri.parse(uriText),
                    mime ?: "*/*")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        } else null
        post(
            context, store, ID_DOWNLOAD, channelBase = "downloads",
            channelName = if (id) "Download" else "Downloads",
            title = if (id) {
                "Tersimpan — ketuk untuk membuka"
            } else {
                "Saved — tap to open"
            },
            body = "$fileName — $location",
            priority = NotificationCompat.PRIORITY_DEFAULT,
            importance = NotificationManager.IMPORTANCE_DEFAULT,
            contentIntent = openIntent
        )
    }

    fun notifyDownloadProgress(
        context: Context,
        store: Store,
        fileName: String,
        done: Long,
        total: Long
    ) {
        if (!store.notifyDownloads || total <= 0) return
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(
                context, Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val id = indonesian(store)
        val manager = NotificationManagerCompat.from(context)
        val channel = NotificationChannel(
            "downloads_progress",
            if (id) "Download" else "Downloads",
            NotificationManager.IMPORTANCE_LOW
        )
        channel.setSound(null, null)
        manager.createNotificationChannel(channel)
        val percent = (done * 100 / total).toInt().coerceIn(0, 100)
        val notification = NotificationCompat.Builder(
            context, "downloads_progress"
        )
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(
                if (id) "Mengunduh $fileName"
                else "Downloading $fileName"
            )
            .setContentText("$percent%")
            .setProgress(100, percent, false)
            .setOngoing(done < total)
            .setOnlyAlertOnce(true)
            .build()
        try {
            manager.notify(ID_DOWNLOAD, notification)
        } catch (e: SecurityException) {
            // Izin dicabut: diam saja.
        }
    }

    /**
     * Cabut notifikasi progress download. Wajib dipanggil saat
     * download gagal/dibatalkan dan saat notifikasi download
     * dimatikan di tengah jalan: notifikasi ongoing tanpa ini
     * nyangkut selamanya di panel notifikasi.
     */
    fun cancelDownloadProgress(context: Context) {
        try {
            NotificationManagerCompat.from(context).cancel(ID_DOWNLOAD)
        } catch (e: Exception) {
            // Panel notifikasi tidak tersedia: tidak ada yang nyangkut.
        }
    }

    /**
     * Radar agent: selesai / diduga macet / menunggu persetujuan.
     * Ketuk notifikasi hanya membuka akun itu di Muse Deck.
     * Persetujuan TIDAK PERNAH bisa diklik dari notifikasi —
     * keputusan tetap di halaman Muse akun tersebut.
     */
    fun notifyAgentEvent(
        context: Context,
        store: Store,
        accountId: String,
        accountName: String,
        event: AgentEvent
    ) {
        if (!store.notifyAgentEvents) return
        val id = indonesian(store)
        val title = when (event) {
            AgentEvent.DONE -> if (id) {
                "$accountName selesai"
            } else {
                "$accountName is done"
            }
            AgentEvent.WAITING_APPROVAL -> if (id) {
                "$accountName menunggu persetujuanmu"
            } else {
                "$accountName is waiting for your approval"
            }
            AgentEvent.STUCK_SUSPECTED -> if (id) {
                "$accountName diduga macet"
            } else {
                "$accountName may be stuck"
            }
        }
        val body = when (event) {
            AgentEvent.DONE -> if (id) {
                "Agent di akun ini berhenti bekerja. Ketuk untuk " +
                    "membuka akunnya dan melihat hasilnya."
            } else {
                "The agent on this account stopped working. Tap " +
                    "to open the account and see the result."
            }
            AgentEvent.WAITING_APPROVAL -> if (id) {
                "Halaman akun ini menunggu keputusanmu. Ketuk " +
                    "untuk membuka akunnya; persetujuan hanya bisa " +
                    "diklik di halaman itu sendiri."
            } else {
                "This account's page is waiting for your " +
                    "decision. Tap to open the account; approval " +
                    "can only be tapped on that page itself."
            }
            AgentEvent.STUCK_SUSPECTED -> if (id) {
                "Agent bekerja lama tanpa perubahan halaman. " +
                    "Ketuk untuk memeriksa akunnya."
            } else {
                "The agent has been working a long time with " +
                    "no page change. Tap to check the account."
            }
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_OPEN_ACCOUNT_ID, accountId)
        }
        // Id per akun: peristiwa akun lain tidak menimpa yang ini.
        val notificationId = ID_AGENT_BASE +
            (accountId.hashCode() and 0x3FF)
        post(
            context, store, notificationId,
            channelBase = "agent_events",
            channelName = if (id) "Status agent" else "Agent status",
            title = title, body = body,
            priority = if (event == AgentEvent.WAITING_APPROVAL) {
                NotificationCompat.PRIORITY_HIGH
            } else {
                NotificationCompat.PRIORITY_DEFAULT
            },
            importance = if (event == AgentEvent.WAITING_APPROVAL) {
                NotificationManager.IMPORTANCE_HIGH
            } else {
                NotificationManager.IMPORTANCE_DEFAULT
            },
            contentIntent = intent
        )
    }

    /**
     * Auto-approve berhenti karena batas per jam. Sama seperti
     * notifikasi agent: ketuk hanya membuka akunnya, tidak pernah
     * menyetujui apa pun dari notifikasi.
     */
    fun notifyAutoApprovePaused(
        context: Context,
        store: Store,
        accountId: String,
        accountName: String,
        cap: Int
    ) {
        if (!store.notifyAgentEvents) return
        val id = indonesian(store)
        val title = if (id) {
            "$accountName: auto-approve dijeda"
        } else {
            "$accountName: auto-approve paused"
        }
        val body = if (id) {
            "Batas $cap persetujuan otomatis per jam tercapai. Fitur " +
                "menyala lagi sendiri saat jendela bergulir. Persetujuan " +
                "tetap bisa kamu klik manual di halaman akun."
        } else {
            "The limit of $cap automatic approvals per hour was " +
                "reached. It turns back on by itself as the window " +
                "rolls over. You can still approve manually on the " +
                "account page."
        }
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_OPEN_ACCOUNT_ID, accountId)
        }
        post(
            context, store,
            ID_AUTO_APPROVE_BASE + (accountId.hashCode() and 0x3FF),
            channelBase = "auto_approve",
            channelName = "Auto-approve",
            title = title, body = body,
            priority = NotificationCompat.PRIORITY_DEFAULT,
            importance = NotificationManager.IMPORTANCE_DEFAULT,
            contentIntent = intent
        )
    }

    private fun indonesian(store: Store): Boolean =
        resolveUiLanguage(store.uiLanguageRaw, null) == UiLanguage.INDONESIAN

    private fun post(
        context: Context,
        store: Store,
        notificationId: Int,
        channelBase: String,
        channelName: String,
        title: String,
        body: String,
        priority: Int,
        importance: Int,
        contentIntent: Intent? = null
    ) {
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(
                context, Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val sound = store.notifySound
        val channelId = if (sound) "${channelBase}_sound" else channelBase
        val manager = NotificationManagerCompat.from(context)
        val channel = NotificationChannel(channelId, channelName, importance)
        if (sound) {
            channel.setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
        } else {
            channel.setSound(null, null)
        }
        manager.createNotificationChannel(channel)
        val intent = contentIntent
            ?: Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
        val pending = PendingIntent.getActivity(
            context, notificationId, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(priority)
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        try {
            manager.notify(notificationId, notification)
        } catch (e: SecurityException) {
            // Izin dicabut di tengah jalan: diam saja.
        }
    }
}
