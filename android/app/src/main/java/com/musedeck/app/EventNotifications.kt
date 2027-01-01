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
    private const val ID_AUTO_APPROVE_CAP_BASE = 5000
    private const val ID_ROOM_SUMMARY = 6100
    private const val ROOM_GROUP = "musedeck_roomchat"

    /** Extra intent: buka akun ini (dari notifikasi radar). */
    const val EXTRA_OPEN_ACCOUNT_ID = "openAccountId"

    /** Extra intent: buka room ini (dari notifikasi pesan room). */
    const val EXTRA_OPEN_ROOM_SLUG = "openRoomSlug"

    /** Extra intent: buka channel DM peer ini di room itu. */
    const val EXTRA_OPEN_DM_PEER = "openDmPeer"

    private var previewRingtone: android.media.Ringtone? = null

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
                "Tersimpan: $fileName — ketuk untuk membuka"
            } else {
                "Saved: $fileName — tap to open"
            },
            body = "$fileName — $location",
            priority = NotificationCompat.PRIORITY_DEFAULT,
            importance = NotificationManager.IMPORTANCE_DEFAULT,
            contentIntent = openIntent
        )
    }

    /**
     * Download gagal: notifikasi menyebut nama file + folder
     * tujuan + alasan, menggantikan notifikasi progress dengan
     * ID yang sama supaya tidak ada progress nyangkut dan tidak
     * ada kegagalan diam-diam saat aplikasi di latar.
     */
    fun notifyDownloadFailed(
        context: Context,
        store: Store,
        fileName: String,
        location: String,
        reason: String?
    ) {
        if (!store.notifyDownloads) {
            // Toggled off mid-download: still clear any ongoing
            // progress so it cannot stick in the panel forever.
            cancelDownloadProgress(context)
            return
        }
        val id = indonesian(store)
        post(
            context, store, ID_DOWNLOAD, channelBase = "downloads",
            channelName = if (id) "Download" else "Downloads",
            title = if (id) {
                "Download gagal — $fileName"
            } else {
                "Download failed — $fileName"
            },
            body = downloadOutcomeMessage(
                false, fileName, location, reason, id
            ),
            priority = NotificationCompat.PRIORITY_DEFAULT,
            importance = NotificationManager.IMPORTANCE_DEFAULT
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
     * Radar agent: selesai / senyap lama / menunggu persetujuan.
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
                "$accountName senyap lama"
            } else {
                "$accountName has been quiet a while"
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
                    "untuk membuka akunnya dan memeriksa; " +
                    "auto-approve ALL (DWYOR) mungkin sudah " +
                    "mengkliknya untukmu."
            } else {
                "This account's page is waiting for your " +
                    "decision. Tap to open the account and " +
                    "check; auto-approve ALL (DWYOR) may " +
                    "already have clicked it for you."
            }
            AgentEvent.STUCK_SUSPECTED -> if (id) {
                "Agent bekerja lama tanpa perubahan halaman — " +
                    "biasanya tugas panjang. Ketuk untuk memeriksa."
            } else {
                "The agent has been working a long time with " +
                    "no page change — usually a long task. " +
                    "Tap to check the account."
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
     * Kartu auto-approve yang tidak diklik di mode saat ini
     * (mati/mode lama; mode ALL tidak pernah sampai sini)
     * menunggu di panel keputusan. Ketuk hanya membuka akun
     * itu; tidak ada persetujuan dari notifikasi.
     */
    fun notifyAutoApprovePending(
        context: Context,
        store: Store,
        accountId: String,
        accountName: String,
        checkout: Boolean
    ) {
        if (!store.notifyAgentEvents) return
        val id = indonesian(store)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_OPEN_ACCOUNT_ID, accountId)
        }
        val notificationId = ID_AGENT_BASE +
            (accountId.hashCode() and 0x3FF)
        post(
            context, store, notificationId,
            channelBase = "agent_events",
            channelName = if (id) "Status agent" else "Agent status",
            title = if (id) {
                "$accountName: kartu persetujuan menunggu"
            } else {
                "$accountName: approval card waiting"
            },
            body = when {
                checkout && id ->
                    "Kartu checkout/pembayaran menunggu " +
                        "keputusanmu di mode saat ini. Buka " +
                        "akunnya dan putuskan di sana."
                checkout ->
                    "A checkout/payment card is waiting for " +
                        "your decision in the current mode. " +
                        "Open the account and decide there."
                id ->
                    "Kartu ini belum di-auto-klik di mode " +
                        "saat ini. Buka kotak keputusan untuk " +
                        "mempercayai situs/aksi/chat-nya, atau " +
                        "nyalakan Auto-approve ALL (DWYOR)."
                else ->
                    "This card was not auto-clicked in the " +
                        "current mode. Open the decision inbox " +
                        "to trust its site, action, or chat, " +
                        "or turn on Auto-approve ALL (DWYOR)."
            },
            priority = NotificationCompat.PRIORITY_HIGH,
            importance = NotificationManager.IMPORTANCE_HIGH,
            contentIntent = intent
        )
    }

    /**
     * Auto-approve dijeda karena batas aman fork (20 klik/jam per akun).
     * Ketuk hanya membuka akunnya; tidak pernah menyetujui apa pun.
     */
    fun notifyAutoApproveCap(
        context: Context,
        store: Store,
        accountId: String,
        accountName: String,
        cap: Int,
        resumeMs: Long
    ) {
        if (!store.notifyAgentEvents) return
        val id = indonesian(store)
        val minutes = ((resumeMs + 59_999L) / 60_000L).coerceAtLeast(1L)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_OPEN_ACCOUNT_ID, accountId)
        }
        post(
            context, store,
            ID_AUTO_APPROVE_CAP_BASE + (accountId.hashCode() and 0x3FF),
            channelBase = "agent_events",
            channelName = if (id) "Status agent" else "Agent status",
            title = if (id) {
                "$accountName: auto-approve dijeda"
            } else {
                "$accountName: auto-approve paused"
            },
            body = if (id) {
                "Batas aman $cap auto-klik per jam tercapai. " +
                    "Kartu berikutnya menunggu di kotak keputusan; " +
                    "auto-approve menyala lagi sendiri dalam ±$minutes menit."
            } else {
                "Safety cap of $cap auto-clicks per hour reached. " +
                    "Further cards wait in the decision inbox; " +
                    "auto-approve resumes by itself in ~$minutes min."
            },
            priority = NotificationCompat.PRIORITY_DEFAULT,
            importance = NotificationManager.IMPORTANCE_DEFAULT,
            contentIntent = intent
        )
    }

    /**
     * Pesan room baru (Discord-style): judul pengirim + room,
     * cuplikan pesan, ketuk membuka room itu. Satu notifikasi
     * per room yang diperbarui di tempat; [alert] false berarti
     * pembaruan burst dalam masa cooldown — tampil tanpa bunyi
     * ulang. Nada: premium (nada bawaan aplikasi), nada HP, atau
     * senyap; saklar suara global tetap menang. Channel dipisah
     * per nada karena suara channel tidak bisa diubah sesudah
     * dibuat.
     */
    fun notifyRoomMessages(
        context: Context,
        store: Store,
        slug: String,
        roomTitle: String,
        messages: List<RoomNotifyMessage>,
        unread: Int,
        totalUnread: Int,
        alert: Boolean
    ) {
        if (messages.isEmpty()) return
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(
                context, Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val id = indonesian(store)
        val tone = if (store.notifySound) {
            parseRoomNotifyTone(store.roomNotifyToneRaw)
        } else {
            RoomNotifyTone.SILENT
        }
        val channelId = when (tone) {
            RoomNotifyTone.PREMIUM -> "room_messages_premium"
            RoomNotifyTone.DEFAULT -> "room_messages_default"
            RoomNotifyTone.SILENT -> "room_messages_silent"
        }
        val manager = NotificationManagerCompat.from(context)
        val channel = NotificationChannel(
            channelId,
            if (id) "Pesan room" else "Room messages",
            NotificationManager.IMPORTANCE_DEFAULT
        )
        channel.description = if (id) {
            "Pesan baru dari agent/anggota di room kamu"
        } else {
            "New messages from agents/members in your rooms"
        }
        when (tone) {
            RoomNotifyTone.PREMIUM -> {
                channel.setSound(
                    roomChimeUri(context),
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(
                            AudioAttributes.CONTENT_TYPE_SONIFICATION
                        )
                        .build()
                )
                channel.enableVibration(true)
                channel.vibrationPattern =
                    longArrayOf(0, 35, 50, 35)
            }
            RoomNotifyTone.DEFAULT -> {
                channel.setSound(
                    RingtoneManager.getDefaultUri(
                        RingtoneManager.TYPE_NOTIFICATION
                    ),
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(
                            AudioAttributes.CONTENT_TYPE_SONIFICATION
                        )
                        .build()
                )
                channel.enableVibration(true)
                channel.vibrationPattern =
                    longArrayOf(0, 35, 50, 35)
            }
            RoomNotifyTone.SILENT -> {
                channel.setSound(null, null)
                channel.enableVibration(false)
            }
        }
        manager.createNotificationChannel(channel)
        val title = roomNotifyTitle(roomTitle, messages, id)
        val lines = roomNotifyBodyLines(messages, id)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            // Data unik per room: PendingIntent tidak boleh
            // tertukar antar-room hanya karena extra berbeda.
            data = android.net.Uri.parse(
                "musedeck://room-open/" +
                    android.net.Uri.encode(slug)
            )
            putExtra(EXTRA_OPEN_ROOM_SLUG, slug)
            // A pure-DM alert lands in that DM channel, not
            // the room channel where the DM is invisible.
            val dmPeers = messages
                .filter { it.dmTo.isNotBlank() }
                .map { it.from }.distinct()
            if (dmPeers.size == 1 &&
                messages.all { it.dmTo.isNotBlank() }
            ) {
                putExtra(EXTRA_OPEN_DM_PEER, dmPeers[0])
            }
        }
        val notificationId = roomNotificationId(slug)
        val pending = PendingIntent.getActivity(
            context, notificationId, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or
                PendingIntent.FLAG_IMMUTABLE
        )
        val style = NotificationCompat.InboxStyle()
            .setBigContentTitle(title)
            .setSummaryText(
                roomNotifySafeText(roomTitle).ifBlank { "Room" }
            )
        for (line in lines) style.addLine(line)
        val notification =
            NotificationCompat.Builder(context, channelId)
                .setSmallIcon(android.R.drawable.sym_action_chat)
                .setContentTitle(title)
                .setContentText(lines.lastOrNull().orEmpty())
                .setStyle(style)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setGroup(ROOM_GROUP)
                .setNumber(unread.coerceAtLeast(0))
                .setOnlyAlertOnce(!alert)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
        try {
            manager.notify(notificationId, notification)
        } catch (e: SecurityException) {
            // Izin dicabut di tengah jalan: diam saja.
            return
        }
        updateRoomGroupSummary(context, store, totalUnread)
    }

    /**
     * Ringkasan grup notifikasi room: total belum dibaca di
     * semua room. Senyap selalu (bunyi hanya dari notifikasi
     * roomnya sendiri); hilang saat tidak ada yang belum dibaca.
     */
    fun updateRoomGroupSummary(
        context: Context,
        store: Store,
        totalUnread: Int
    ) {
        val manager = NotificationManagerCompat.from(context)
        if (totalUnread <= 0) {
            try {
                manager.cancel(ID_ROOM_SUMMARY)
            } catch (_: Exception) {
            }
            return
        }
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(
                context, Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val id = indonesian(store)
        val channelId = "room_messages_summary"
        val channel = NotificationChannel(
            channelId,
            if (id) "Pesan room" else "Room messages",
            NotificationManager.IMPORTANCE_LOW
        )
        channel.setSound(null, null)
        channel.enableVibration(false)
        manager.createNotificationChannel(channel)
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(
            context, ID_ROOM_SUMMARY, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or
                PendingIntent.FLAG_IMMUTABLE
        )
        val text = if (id) {
            "$totalUnread pesan room belum dibaca"
        } else {
            "$totalUnread unread room messages"
        }
        val notification =
            NotificationCompat.Builder(context, channelId)
                .setSmallIcon(android.R.drawable.sym_action_chat)
                .setContentTitle(
                    if (id) "Pesan room" else "Room messages"
                )
                .setContentText(text)
                .setGroup(ROOM_GROUP)
                .setGroupSummary(true)
                .setNumber(totalUnread)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
        try {
            manager.notify(ID_ROOM_SUMMARY, notification)
        } catch (_: SecurityException) {
        }
    }

    /** Cabut notifikasi room ini (sudah dibaca/dihapus/dikeluar). */
    fun cancelRoomNotification(context: Context, slug: String) {
        try {
            NotificationManagerCompat.from(context)
                .cancel(roomNotificationId(slug))
        } catch (_: Exception) {
        }
    }

    private fun roomChimeUri(context: Context): android.net.Uri =
        android.net.Uri.parse(
            "android.resource://${context.packageName}/" +
                R.raw.room_chime
        )

    /**
     * Putar contoh nada room sekali (tombol Dengar nada).
     * Mengembalikan false bila nada senyap/tidak bisa diputar,
     * supaya UI bisa jujur, bukan diam seolah berhasil.
     */
    fun previewRoomTone(
        context: Context,
        tone: RoomNotifyTone
    ): Boolean {
        val uri = when (tone) {
            RoomNotifyTone.PREMIUM -> roomChimeUri(context)
            RoomNotifyTone.DEFAULT -> RingtoneManager.getDefaultUri(
                RingtoneManager.TYPE_NOTIFICATION
            )
            RoomNotifyTone.SILENT -> return false
        } ?: return false
        // Do Not Disturb would swallow the preview; reporting
        // success then would be a lie the user can hear.
        val manager = context.getSystemService(
            NotificationManager::class.java
        )
        if (manager != null &&
            manager.currentInterruptionFilter !=
            NotificationManager.INTERRUPTION_FILTER_ALL &&
            manager.currentInterruptionFilter !=
            NotificationManager.INTERRUPTION_FILTER_UNKNOWN
        ) {
            return false
        }
        return try {
            previewRingtone?.stop()
            val ringtone = RingtoneManager.getRingtone(context, uri)
                ?: return false
            ringtone.audioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(
                    AudioAttributes.CONTENT_TYPE_SONIFICATION
                )
                .build()
            previewRingtone = ringtone
            ringtone.play()
            true
        } catch (_: Exception) {
            false
        }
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
