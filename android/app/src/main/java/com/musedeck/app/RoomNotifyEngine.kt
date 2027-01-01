package com.musedeck.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import org.json.JSONObject

/**
 * Room-message notification engine: checks every saved room for
 * new messages and alerts Discord-style, without ever weakening
 * the VPN fail-closed rule.
 *
 * Two drivers share this one engine (and one lock, so they can
 * never double-notify):
 * - While the app process lives, MainActivity ticks every minute.
 * - When the process is gone, [RoomNotifyWorker] runs about every
 *   15 minutes (the WorkManager floor; Doze/OEM battery savers
 *   may delay it further — the UI says so honestly).
 *
 * Fail-closed: every RPC is gated by the caller's [vpnBlocked]
 * check immediately before connecting, exactly like the room
 * page's own RPCs. The worker has no MainActivity state, so it
 * derives the gate from the persisted "VPN desired" flag plus a
 * live VPN-transport network: desired-but-no-tunnel means no RPC
 * at all, never a direct leak of the room token from the real IP.
 *
 * State (cursor/unread/mode per room) is persisted BEFORE an
 * alert is posted, so a crash can lose one alert but can never
 * repeat one. History, join, import (own messages), and first
 * start only baseline the cursor.
 */
object RoomNotifyRuntime {
    /** True while MainActivity is in the foreground. */
    @Volatile
    var activityResumed: Boolean = false

    /** Slug of the room currently open on screen, if any. */
    @Volatile
    var openRoomSlug: String? = null

    /**
     * DM peer whose channel is on screen inside the open room;
     * null = the room channel itself. Viewing one channel must
     * never swallow unread/alerts from the other.
     */
    @Volatile
    var openDmPeer: String? = null
}

object RoomNotifyEngine {
    private const val PREFS = "roomchat"
    private const val KEY_STATES = "room_notify_states"
    private const val PAGE_LIMIT = 50
    private const val MAX_PAGES = 10
    private const val BASELINE_PAGE_LIMIT = 200
    // Per check, not total: progress persists between ticks,
    // so a huge history baselines over a few ticks instead of
    // hammering the RPC 100 times in one minute.
    private const val BASELINE_MAX_PAGES = 20

    /** One check at a time (foreground tick vs worker). */
    private val checkLock = ReentrantLock()

    /**
     * Short state read-modify-write lock. Never held across
     * network: the UI reads badges / marks read under it and
     * must never wait on an RPC (ANR).
     */
    private val stateLock = ReentrantLock()

    /**
     * Check all saved rooms once. Returns how many rooms alerted,
     * or -1 when another check is already running (the caller
     * simply skips this tick; nothing is queued or doubled).
     * Safe to call from any thread; never call on the UI thread.
     */
    fun checkNow(
        context: Context,
        vpnBlocked: () -> Boolean
    ): Int {
        if (!checkLock.tryLock()) return -1
        try {
            return checkLocked(context.applicationContext, vpnBlocked)
        } finally {
            checkLock.unlock()
        }
    }

    private fun checkLocked(
        context: Context,
        vpnBlocked: () -> Boolean
    ): Int {
        val store = Store(context)
        val prefs = context.getSharedPreferences(
            PREFS, Context.MODE_PRIVATE
        )
        val rooms = loadRooms(context, store) ?: return 0
        val sharedUrl = prefs.getString("url", "").orEmpty()
        val sharedAnon = prefs.getString("anon", "").orEmpty()
        val knownSlugs = rooms.map { it.slug }.toSet()
        val states = withStates(context) { persisted ->
            // Bound growth: state for rooms no longer saved
            // is dead.
            persisted.keys.retainAll(knownSlugs)
            // Snapshot copy: network work below must not hold
            // the state lock the UI needs.
            persisted.mapValues { (_, state) -> state.deepCopy() }
                .toMutableMap()
        }
        val globalMode = parseRoomNotifyMode(store.roomNotifyModeRaw)
        var alerted = 0
        for (room in rooms) {
            if (vpnBlocked()) break
            if (room.myName.isBlank() || room.myToken.isBlank()) {
                continue
            }
            val base = room.url.ifEmpty { sharedUrl }
            val anon = room.anon.ifEmpty { sharedAnon }
            if (base.isEmpty() || anon.isEmpty()) continue
            if (isSecretSupabaseKey(anon)) continue
            val state = states.getOrPut(room.slug) {
                RoomNotifyState()
            }
            try {
                if (!state.initialized) {
                    val complete = baseline(
                        room, state, base, anon, vpnBlocked
                    )
                    // Merge, never overwrite: the user may have
                    // opened/muted the room during the baseline.
                    // An incomplete baseline (huge history on an
                    // old schema) still merges its paging
                    // progress, so the next tick continues where
                    // this one stopped instead of starting over
                    // — and never alerts on the history tail.
                    withStates(context) { persisted ->
                        val current = persisted.getOrPut(room.slug) {
                            RoomNotifyState()
                        }
                        if (state.cursor > current.cursor) {
                            current.cursor = state.cursor
                        }
                        if (complete) {
                            current.initialized = true
                            // History baselines silently, DM
                            // history included: no unread, no
                            // alert, watermarks at the cursor.
                            current.unread = 0
                            current.dmUnreadByPeer.clear()
                            if (current.cursor >
                                current.seenRoomUpTo
                            ) {
                                current.seenRoomUpTo =
                                    current.cursor
                            }
                        }
                    }
                    continue
                }
                val fetched = fetchNew(
                    room, base, anon, state.cursor, vpnBlocked
                )
                if (fetched.truncated) {
                    // Backlog beyond the page cap: fast-forward
                    // to the server's last id instead of alerting
                    // in slices for the next hour. Unread becomes
                    // the honest cap, not an invented exact count.
                    fastForward(room, state, base, anon, vpnBlocked)
                }
                val viewing = RoomNotifyRuntime.activityResumed &&
                    RoomNotifyRuntime.openRoomSlug == room.slug
                val viewingDmPeer = if (viewing) {
                    RoomNotifyRuntime.openDmPeer
                } else {
                    null
                }
                // Merge into persisted state under the short
                // lock, BEFORE alerting: dedupe beats a lost
                // alert on crash, never the other way round.
                // The decision is re-run against the persisted
                // state here, so a mute tapped, a channel opened,
                // or a channel read during the fetch all win:
                // viewing the room channel keeps a DM in this
                // batch unread + alerting, viewing a DM keeps
                // room messages (and other peers' DMs) alive.
                var notifyNow: List<RoomNotifyMessage> = emptyList()
                var unreadAfter = state.unread
                var totalUnreadAfter = state.unread
                withStates(context) { persisted ->
                    val current = persisted.getOrPut(room.slug) {
                        RoomNotifyState()
                    }
                    current.initialized = true
                    val freshMode = effectiveRoomNotifyMode(
                        parseRoomNotifyMode(
                            store.roomNotifyModeRaw
                        ),
                        current.override
                    )
                    val decision = decideRoomNotifications(
                        current, fetched.messages, room.myName,
                        freshMode,
                        viewing = viewing,
                        viewingDmPeer = viewingDmPeer
                    )
                    current.cursor = maxOf(
                        current.cursor, decision.newCursor,
                        state.cursor
                    )
                    if (fetched.truncated &&
                        decision.unreadDelta > 0
                    ) {
                        current.unread = ROOM_NOTIFY_UNREAD_CAP
                    } else {
                        current.unread = addRoomUnread(
                            current.unread, decision.unreadDelta
                        )
                    }
                    for ((peer, delta) in
                        decision.dmUnreadDeltaByPeer) {
                        current.dmUnreadByPeer[peer] =
                            (current.dmUnreadByPeer[peer] ?: 0) +
                                delta
                    }
                    // DM unread is a subset of unread: the cap
                    // above must never let the parts exceed it.
                    var dmTotal = current.dmUnreadTotal()
                    if (dmTotal > current.unread) {
                        for (peer in
                            current.dmUnreadByPeer.keys.toList()) {
                            if (dmTotal <= current.unread) break
                            val count =
                                current.dmUnreadByPeer[peer] ?: 0
                            val cut = minOf(
                                count, dmTotal - current.unread
                            )
                            if (count - cut <= 0) {
                                current.dmUnreadByPeer.remove(peer)
                            } else {
                                current.dmUnreadByPeer[peer] =
                                    count - cut
                            }
                            dmTotal -= cut
                        }
                    }
                    notifyNow = decision.notifyMessages
                    unreadAfter = current.unread
                    totalUnreadAfter =
                        persisted.values.sumOf { it.unread }
                }
                state.unread = unreadAfter
                if (notifyNow.isNotEmpty()) {
                    // Alert even while viewing this room when
                    // the batch belongs to another channel (a
                    // DM while the room channel is on screen,
                    // room posts while a DM is): the decision
                    // already excluded the viewed channel.
                    val now = System.currentTimeMillis()
                    val alert = roomNotifyAlertDue(
                        state.lastNotifyMs, now
                    )
                    EventNotifications.notifyRoomMessages(
                        context, store, room.slug,
                        // Human title only: displayTitle()
                        // falls back to the slug, a secret that
                        // must never reach the OS shade.
                        room.title,
                        notifyNow,
                        unreadAfter, totalUnreadAfter, alert
                    )
                    withStates(context) { persisted ->
                        val current = persisted[room.slug]
                        if (current != null) {
                            if (alert) {
                                current.lastNotifyMs = now
                            }
                            current.lastNotifiedId =
                                notifyNow.last().id
                        }
                    }
                    if (alert) state.lastNotifyMs = now
                    alerted++
                } else if (viewing && unreadAfter == 0) {
                    // Looking at the room and nothing unread in
                    // any channel: the shade alert is stale.
                    // Unread DM/room left over keeps its alert.
                    EventNotifications.cancelRoomNotification(
                        context, room.slug
                    )
                }
            } catch (_: Exception) {
                // One room failing (offline, token rotated, VPN
                // dropped mid-check) must not stop the others or
                // move its cursor: it retries next tick. No body,
                // token, or URL is ever logged here.
            }
        }
        return alerted
    }

    /**
     * First sight of a room: cursor to the server's last message
     * id, unread zero, no alert. room_info/join carry
     * last_message_id; old schemas page through history.
     * Returns true when the baseline is complete; false means
     * paging progress was saved in [state] and the next tick
     * continues. Throws on failure so the room stays
     * uninitialized and retries instead of ever alerting on
     * history.
     */
    private fun baseline(
        room: SavedRoom,
        state: RoomNotifyState,
        base: String,
        anon: String,
        vpnBlocked: () -> Boolean
    ): Boolean {
        val auth = authBody(room).toString()
        for (fn in listOf("roomchat_room_info", "roomchat_join")) {
            val (code, raw) = postRpc(base, anon, fn, auth, vpnBlocked)
            if (code in 200..299) {
                val json = try {
                    JSONObject(raw)
                } catch (_: Exception) {
                    null
                }
                if (json != null && json.has("last_message_id")) {
                    state.cursor = maxOf(
                        state.cursor,
                        json.optLong("last_message_id", 0L)
                            .coerceAtLeast(0L)
                    )
                    state.unread = 0
                    state.initialized = true
                    return true
                }
                // Answered without last_message_id (old schema):
                // fall through to paging below.
                break
            }
            if (code == 404) {
                // Old schema: try the next spelling.
                continue
            }
            if (fn == "roomchat_join" && code in 400..499) {
                // Closed room on old schema: join is rejected
                // but check still reads history. Page below.
                break
            }
            throw IllegalStateException("baseline HTTP $code")
        }
        // Continue from saved paging progress, never restart.
        var cursor = state.cursor
        for (page in 0 until BASELINE_MAX_PAGES) {
            val body = authBody(room)
                .put("p_after_id", cursor)
                .put("p_limit", BASELINE_PAGE_LIMIT)
                .toString()
            val (code, raw) = postRpc(
                base, anon, "roomchat_check", body, vpnBlocked
            )
            if (code !in 200..299) {
                throw IllegalStateException("baseline HTTP $code")
            }
            val arr = JSONObject(raw).optJSONArray("messages")
            if (arr == null || arr.length() == 0) {
                // Caught up (including an empty room).
                state.cursor = cursor
                state.unread = 0
                state.initialized = true
                return true
            }
            val before = cursor
            for (i in 0 until arr.length()) {
                val id = arr.optJSONObject(i)?.optLong("id", 0L) ?: 0L
                if (id > cursor) cursor = id
            }
            if (cursor == before) {
                // A full page that cannot advance the cursor
                // would loop forever; fail this tick honestly.
                throw IllegalStateException(
                    "baseline page did not advance"
                )
            }
            if (arr.length() < BASELINE_PAGE_LIMIT) {
                state.cursor = cursor
                state.unread = 0
                state.initialized = true
                return true
            }
        }
        // More history than this tick's page budget: save the
        // progress and continue next tick, still silent.
        state.cursor = cursor
        return false
    }

    private data class Fetched(
        val messages: List<RoomNotifyMessage>,
        val truncated: Boolean
    )

    private fun fetchNew(
        room: SavedRoom,
        base: String,
        anon: String,
        afterId: Long,
        vpnBlocked: () -> Boolean
    ): Fetched {
        val out = mutableListOf<RoomNotifyMessage>()
        var cursor = afterId
        for (page in 0 until MAX_PAGES) {
            val body = authBody(room)
                .put("p_after_id", cursor)
                .put("p_limit", PAGE_LIMIT)
                .toString()
            val (code, raw) = postRpc(
                base, anon, "roomchat_check", body, vpnBlocked
            )
            if (code !in 200..299) {
                throw IllegalStateException("check HTTP $code")
            }
            val arr = JSONObject(raw).optJSONArray("messages")
                ?: return Fetched(out, truncated = false)
            if (arr.length() == 0) {
                return Fetched(out, truncated = false)
            }
            for (i in 0 until arr.length()) {
                val message = roomNotifyMessageFromJson(
                    arr.optJSONObject(i)
                ) ?: continue
                out.add(message)
                if (message.id > cursor) cursor = message.id
            }
            if (arr.length() < PAGE_LIMIT) {
                return Fetched(out, truncated = false)
            }
        }
        return Fetched(out, truncated = true)
    }

    private fun fastForward(
        room: SavedRoom,
        state: RoomNotifyState,
        base: String,
        anon: String,
        vpnBlocked: () -> Boolean
    ) {
        try {
            val (code, raw) = postRpc(
                base, anon, "roomchat_room_info",
                authBody(room).toString(), vpnBlocked
            )
            if (code in 200..299) {
                val last = JSONObject(raw)
                    .optLong("last_message_id", 0L)
                if (last > state.cursor) state.cursor = last
            }
        } catch (_: Exception) {
            // Cursor already advanced past the fetched pages;
            // the rest is picked up next tick, still deduped.
        }
    }

    private fun authBody(room: SavedRoom): JSONObject = JSONObject()
        .put("p_room", room.slug)
        .put("p_name", room.myName)
        .put("p_token", room.myToken)

    /**
     * One Supabase RPC, gated fail-closed immediately before the
     * connection opens. Same wire shape as the room page.
     */
    private fun postRpc(
        base: String,
        anon: String,
        fn: String,
        body: String,
        vpnBlocked: () -> Boolean
    ): Pair<Int, String> {
        if (vpnBlocked()) {
            throw java.io.IOException("VPN blocked (fail-closed)")
        }
        val conn = java.net.URL(
            base.trimEnd('/') + "/rest/v1/rpc/" + fn
        ).openConnection() as java.net.HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 10_000
            conn.readTimeout = 15_000
            conn.setRequestProperty("apikey", anon)
            if (!anon.startsWith("sb_")) {
                conn.setRequestProperty(
                    "Authorization", "Bearer $anon"
                )
            }
            conn.setRequestProperty(
                "Content-Type", "application/json"
            )
            conn.doOutput = true
            conn.outputStream.use {
                it.write(body.toByteArray(Charsets.UTF_8))
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) {
                conn.inputStream
            } else {
                conn.errorStream
            }
            val text = stream?.let { input ->
                val buf = java.io.ByteArrayOutputStream()
                val chunk = ByteArray(65536)
                while (true) {
                    val n = input.read(chunk)
                    if (n < 0) break
                    buf.write(chunk, 0, n)
                    if (buf.size() > 8 * 1024 * 1024) {
                        throw java.io.IOException(
                            "response too large"
                        )
                    }
                }
                buf.toString("UTF-8")
            }.orEmpty()
            return code to text
        } finally {
            conn.disconnect()
        }
    }

    /**
     * Saved rooms, mirroring the room page: Keystore-encrypted
     * blob first, pre-encryption plaintext only as the one-time
     * migration source the page itself still reads. Null when
     * the blob cannot be decrypted — checking nothing is honest;
     * inventing an empty list would prune real state.
     */
    private fun loadRooms(
        context: Context,
        store: Store
    ): MutableList<SavedRoom>? {
        val prefs = context.getSharedPreferences(
            PREFS, Context.MODE_PRIVATE
        )
        val enc = prefs.getString("rooms_json_enc", null)
        if (enc != null) {
            try {
                val decrypted = store.decryptSecret(enc)
                // Corrupt JSON is not "no rooms": checking an
                // empty list would prune real notify state.
                if (savedRoomsJsonIsCorrupt(decrypted)) return null
                return savedRoomsFromJson(decrypted)
            } catch (_: Exception) {
                val plain = prefs.getString("rooms_json", null)
                    ?: return null
                return savedRoomsFromJson(plain)
            }
        }
        return savedRoomsFromJson(prefs.getString("rooms_json", null))
    }

    private fun <T> withStates(
        context: Context,
        block: (MutableMap<String, RoomNotifyState>) -> T
    ): T {
        stateLock.lock()
        try {
            val prefs = context.getSharedPreferences(
                PREFS, Context.MODE_PRIVATE
            )
            val before = prefs.getString(KEY_STATES, null)
            val states = roomNotifyStatesFromJson(before)
            val result = block(states)
            val after = roomNotifyStatesToJson(states)
            if (after != before) {
                // commit(), not apply(): the cursor must be on
                // disk before an alert posts, or a process kill
                // in between re-notifies the same messages
                // after restart. Unchanged state (the room
                // poll's mark-read no-op) writes nothing.
                prefs.edit().putString(KEY_STATES, after).commit()
            }
            return result
        } finally {
            stateLock.unlock()
        }
    }

    /**
     * The user is looking at one channel of this room: that
     * channel's unread clears and its seen watermark advances
     * to what they have seen. [dmPeer] null = room channel.
     * Unread DMs are NOT cleared by reading the room channel
     * (and room unread survives reading a DM): only opening
     * that DM channel clears its unread. The shade alert is
     * cancelled only when nothing is unread in any channel.
     */
    fun markRoomRead(
        context: Context,
        slug: String,
        upToId: Long? = null,
        dmPeer: String? = null
    ) {
        val appContext = context.applicationContext
        var changed = false
        var roomUnreadAfter = 0
        val totalUnread = withStates(appContext) { states ->
            val state = states.getOrPut(slug) { RoomNotifyState() }
            // The room poll calls this every few seconds:
            // already-read is a true no-op, no prefs write, no
            // notification churn.
            changed = applyChannelRead(state, dmPeer, upToId)
            roomUnreadAfter = state.unread
            states.values.sumOf { it.unread }
        }
        if (!changed) return
        if (roomUnreadAfter == 0) {
            EventNotifications.cancelRoomNotification(
                appContext, slug
            )
        }
        EventNotifications.updateRoomGroupSummary(
            appContext, Store(appContext), totalUnread
        )
    }

    /**
     * Explicit whole-room mark-as-read (room-list button):
     * every channel, DMs included, counts as read. This is
     * the only path that clears unread DMs without opening
     * them, and only on the user's explicit tap.
     */
    fun markAllRoomRead(context: Context, slug: String) {
        val appContext = context.applicationContext
        var changed = false
        val totalUnread = withStates(appContext) { states ->
            val state = states.getOrPut(slug) { RoomNotifyState() }
            changed = applyAllChannelsRead(state)
            states.values.sumOf { it.unread }
        }
        if (!changed) return
        EventNotifications.cancelRoomNotification(appContext, slug)
        EventNotifications.updateRoomGroupSummary(
            appContext, Store(appContext), totalUnread
        )
    }

    /**
     * Baseline a just-created (cursor 0) or just-joined room
     * (cursor = join's last_message_id) so its first new message
     * alerts and its history never does. Existing state wins:
     * re-joining must not reset dedupe.
     */
    fun baselineRoomIfNew(context: Context, slug: String, cursor: Long) {
        withStates(context.applicationContext) { states ->
            val existing = states[slug]
            if (existing == null || !existing.initialized) {
                states[slug] = RoomNotifyState(
                    initialized = true,
                    cursor = cursor.coerceAtLeast(0L),
                    override = existing?.override
                        ?: RoomNotifyOverride.INHERIT,
                    seenRoomUpTo = cursor.coerceAtLeast(0L)
                )
            }
        }
    }

    /** Peer renamed: DM unread/seen state follows the name. */
    fun renameDmPeerState(
        context: Context,
        slug: String,
        oldName: String,
        newName: String
    ) {
        withStates(context.applicationContext) { states ->
            states[slug]?.let {
                remapRenamedPeerInState(it, oldName, newName)
            }
        }
        if (RoomNotifyRuntime.openRoomSlug == slug &&
            RoomNotifyRuntime.openDmPeer == oldName
        ) {
            RoomNotifyRuntime.openDmPeer = newName
        }
    }

    /** Room deleted/left/removed: forget state, cancel alert. */
    fun removeRoomState(context: Context, slug: String) {
        val appContext = context.applicationContext
        val totalUnread = withStates(appContext) { states ->
            states.remove(slug)
            states.values.sumOf { it.unread }
        }
        EventNotifications.cancelRoomNotification(appContext, slug)
        EventNotifications.updateRoomGroupSummary(
            appContext, Store(appContext), totalUnread
        )
    }

    /** Read-only snapshot; rendering must not write prefs. */
    private fun readStates(
        context: Context
    ): Map<String, RoomNotifyState> {
        stateLock.lock()
        try {
            return roomNotifyStatesFromJson(
                context.getSharedPreferences(
                    PREFS, Context.MODE_PRIVATE
                ).getString(KEY_STATES, null)
            )
        } finally {
            stateLock.unlock()
        }
    }

    fun roomOverride(
        context: Context,
        slug: String
    ): RoomNotifyOverride =
        readStates(context.applicationContext)[slug]?.override
            ?: RoomNotifyOverride.INHERIT

    fun setRoomOverride(
        context: Context,
        slug: String,
        override: RoomNotifyOverride
    ) {
        withStates(context.applicationContext) { states ->
            states.getOrPut(slug) { RoomNotifyState() }
                .override = override
        }
    }

    fun unreadFor(context: Context, slug: String): Int =
        readStates(context.applicationContext)[slug]?.unread ?: 0

    /** Unread boundary for the channel being opened; call
     *  BEFORE markRoomRead clears it. */
    fun unreadMarkerFor(
        context: Context,
        slug: String,
        dmPeer: String?
    ): UnreadMarkerCapture? = captureUnreadMarker(
        readStates(context.applicationContext)[slug], dmPeer
    )

    /**
     * True when some room can alert despite a global mute
     * (per-room ALL/MENTIONS override). The worker must stay
     * scheduled for those rooms.
     */
    fun hasAlertingOverride(context: Context): Boolean =
        readStates(context.applicationContext).values.any {
            it.override == RoomNotifyOverride.ALL ||
                it.override == RoomNotifyOverride.MENTIONS
        }

    fun totalUnread(context: Context): Int =
        readStates(context.applicationContext).values
            .sumOf { it.unread }

    /**
     * Worker fail-closed gate: VPN desired but this app's own
     * tunnel not proven up means no RPC. VPN not desired is
     * the user's explicit direct choice. Another app's VPN
     * does not count — only one VPN runs at a time, so a
     * foreign VPN being active proves ours is down, and
     * sending the room token through it would break the
     * fail-closed rule just as surely as the real IP.
     */
    fun workerVpnBlocked(context: Context, store: Store): Boolean {
        if (!store.vpnDesiredOn) return false
        val manager = context.getSystemService(
            ConnectivityManager::class.java
        ) ?: return true
        val active = manager.activeNetwork ?: return true
        val caps = manager.getNetworkCapabilities(active)
            ?: return true
        if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            return true
        }
        // ownerUid (API 31+) names the VPN app that owns this
        // network. Below that we cannot tell ours from a
        // foreign VPN, so fail closed: the foreground tick
        // (live vpnState) still covers those phones.
        if (android.os.Build.VERSION.SDK_INT < 31) return true
        return caps.ownerUid != context.applicationInfo.uid
    }
}

/**
 * Background room check when the app process is gone. About
 * every 15 minutes with network (WorkManager floor); scheduled
 * only while the global mode is not muted, cancelled on mute.
 * Unread still updates on the next in-app tick either way.
 */
class RoomNotifyWorker(
    context: Context,
    params: WorkerParameters
) : Worker(context, params) {

    override fun doWork(): Result {
        val store = Store(applicationContext)
        if (parseRoomNotifyMode(store.roomNotifyModeRaw) ==
                RoomNotifyMode.MUTED &&
            !RoomNotifyEngine.hasAlertingOverride(applicationContext)
        ) {
            return Result.success()
        }
        RoomNotifyEngine.checkNow(applicationContext) {
            RoomNotifyEngine.workerVpnBlocked(
                applicationContext, store
            )
        }
        return Result.success()
    }

    companion object {
        private const val WORK_NAME = "musedeck-room-notify-check"

        /** Schedule/cancel to match the global mode. Idempotent. */
        fun syncSchedule(context: Context) {
            val store = Store(context)
            if (parseRoomNotifyMode(store.roomNotifyModeRaw) ==
                    RoomNotifyMode.MUTED &&
                !RoomNotifyEngine.hasAlertingOverride(context)
            ) {
                WorkManager.getInstance(context)
                    .cancelUniqueWork(WORK_NAME)
                return
            }
            val request = PeriodicWorkRequestBuilder<
                RoomNotifyWorker
                >(15, TimeUnit.MINUTES)
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build()
                )
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(
                    WORK_NAME,
                    ExistingPeriodicWorkPolicy.UPDATE,
                    request
                )
        }
    }
}
