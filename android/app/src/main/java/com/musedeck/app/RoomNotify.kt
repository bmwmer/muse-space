package com.musedeck.app

import java.util.Locale
import org.json.JSONObject

/**
 * Pure room-message notification logic (no Android views): modes,
 * mention detection, the new-message decision, burst text, and
 * per-room state shape. Kept separate from the engine/activity so
 * it is unit-testable on the JVM.
 *
 * Invariants (Discord-like, but honest about a polling client):
 * - History is never notified: an uninitialized room only sets its
 *   cursor (baseline), and messages at or below the cursor are
 *   always ignored, so re-checks and restarts cannot re-notify.
 * - Your own messages never notify and never count as unread
 *   (imports re-post as you, so they stay silent too).
 * - Muted / mention-only rooms still advance the cursor and count
 *   unread; only the alert is filtered.
 */

/** Effective alert mode for a room. */
enum class RoomNotifyMode { ALL, MENTIONS, MUTED }

/** Per-room choice; INHERIT follows the global mode. */
enum class RoomNotifyOverride { INHERIT, ALL, MENTIONS, MUTED }

/** Room alert tone; the global sound toggle still wins over all. */
enum class RoomNotifyTone { PREMIUM, DEFAULT, SILENT }

/** Burst cooldown: updates inside this window stay silent. */
const val ROOM_NOTIFY_COOLDOWN_MS = 60_000L

/** Stored unread is capped; the badge shows 99+ long before this. */
const val ROOM_NOTIFY_UNREAD_CAP = 999

fun parseRoomNotifyMode(raw: String?): RoomNotifyMode =
    RoomNotifyMode.entries.firstOrNull { it.name == raw }
        ?: RoomNotifyMode.ALL

fun parseRoomNotifyOverride(raw: String?): RoomNotifyOverride =
    RoomNotifyOverride.entries.firstOrNull { it.name == raw }
        ?: RoomNotifyOverride.INHERIT

fun parseRoomNotifyTone(raw: String?): RoomNotifyTone =
    RoomNotifyTone.entries.firstOrNull { it.name == raw }
        ?: RoomNotifyTone.PREMIUM

fun effectiveRoomNotifyMode(
    global: RoomNotifyMode,
    override: RoomNotifyOverride
): RoomNotifyMode = when (override) {
    RoomNotifyOverride.INHERIT -> global
    RoomNotifyOverride.ALL -> RoomNotifyMode.ALL
    RoomNotifyOverride.MENTIONS -> RoomNotifyMode.MENTIONS
    RoomNotifyOverride.MUTED -> RoomNotifyMode.MUTED
}

/**
 * Per-room notification state, persisted as JSON in the roomchat
 * prefs (no secrets: slug, cursor, counts, mode only).
 */
data class RoomNotifyState(
    var initialized: Boolean = false,
    var cursor: Long = 0L,
    var unread: Int = 0,
    var override: RoomNotifyOverride = RoomNotifyOverride.INHERIT,
    var lastNotifyMs: Long = 0L,
    var lastNotifiedId: Long = 0L,
    /**
     * Highest message id the user has actually seen in the
     * room channel. Separate from [cursor] (the notify
     * engine's accounted-up-to id): viewing the room channel
     * must never swallow a DM that arrived in the same batch,
     * and viewing a DM must never swallow room messages.
     */
    var seenRoomUpTo: Long = 0L,
    /** Unread DM count per peer; part of [unread], never extra. */
    val dmUnreadByPeer: MutableMap<String, Int> = mutableMapOf(),
    /** Highest seen id per DM peer channel. */
    val seenDmUpToByPeer: MutableMap<String, Long> = mutableMapOf()
) {
    /** Total unread DMs across peers (subset of [unread]). */
    fun dmUnreadTotal(): Int = dmUnreadByPeer.values.sum()

    /** Unread room-channel portion of [unread]. */
    fun roomUnread(): Int =
        (unread - dmUnreadTotal()).coerceAtLeast(0)

    /** Copy with independent maps (data-class copy shares them). */
    fun deepCopy(): RoomNotifyState = copy(
        dmUnreadByPeer = dmUnreadByPeer.toMutableMap(),
        seenDmUpToByPeer = seenDmUpToByPeer.toMutableMap()
    )
}

fun roomNotifyStatesToJson(
    states: Map<String, RoomNotifyState>
): String {
    val root = JSONObject()
    for ((slug, state) in states) {
        if (slug.isBlank()) continue
        val dmUnread = JSONObject()
        for ((peer, count) in state.dmUnreadByPeer) {
            if (peer.isNotBlank() && count > 0) {
                dmUnread.put(peer, count)
            }
        }
        val seenDm = JSONObject()
        for ((peer, upTo) in state.seenDmUpToByPeer) {
            if (peer.isNotBlank() && upTo > 0L) {
                seenDm.put(peer, upTo)
            }
        }
        root.put(
            slug,
            JSONObject()
                .put("initialized", state.initialized)
                .put("cursor", state.cursor)
                .put("unread", state.unread)
                .put("override", state.override.name)
                .put("lastNotifyMs", state.lastNotifyMs)
                .put("lastNotifiedId", state.lastNotifiedId)
                .put("seenRoomUpTo", state.seenRoomUpTo)
                .put("dmUnreadByPeer", dmUnread)
                .put("seenDmUpToByPeer", seenDm)
        )
    }
    return root.toString()
}

/** Tolerant decode: broken entries are skipped, never fatal. */
fun roomNotifyStatesFromJson(
    raw: String?
): MutableMap<String, RoomNotifyState> {
    val out = mutableMapOf<String, RoomNotifyState>()
    if (raw.isNullOrBlank()) return out
    val root = try {
        JSONObject(raw)
    } catch (_: Exception) {
        return out
    }
    val keys = root.keys()
    while (keys.hasNext()) {
        val slug = keys.next()
        if (slug.isBlank()) continue
        val obj = root.optJSONObject(slug) ?: continue
        val unread = obj.optInt("unread", 0)
            .coerceIn(0, ROOM_NOTIFY_UNREAD_CAP)
        // DM unread is a subset of unread: a corrupt/over-claiming
        // map is clamped to the total, never inflates it.
        val dmUnread = mutableMapOf<String, Int>()
        val dmObj = obj.optJSONObject("dmUnreadByPeer")
        if (dmObj != null) {
            var remaining = unread
            val peerKeys = dmObj.keys()
            while (peerKeys.hasNext() && remaining > 0) {
                val peer = peerKeys.next()
                if (peer.isBlank()) continue
                val count = dmObj.optInt(peer, 0)
                    .coerceIn(0, remaining)
                if (count > 0) {
                    dmUnread[peer] = count
                    remaining -= count
                }
            }
        }
        val seenDm = mutableMapOf<String, Long>()
        val seenObj = obj.optJSONObject("seenDmUpToByPeer")
        if (seenObj != null) {
            val peerKeys = seenObj.keys()
            while (peerKeys.hasNext()) {
                val peer = peerKeys.next()
                if (peer.isBlank()) continue
                val upTo = seenObj.optLong(peer, 0L)
                    .coerceAtLeast(0L)
                if (upTo > 0L) seenDm[peer] = upTo
            }
        }
        val cursorCap = obj.optLong("cursor", 0L)
        if (cursorCap > 0L) {
            for (peer in seenDm.keys.toList()) {
                seenDm[peer] = minOf(seenDm[peer] ?: 0L, cursorCap)
            }
        }
        out[slug] = RoomNotifyState(
            initialized = obj.optBoolean("initialized", false),
            cursor = obj.optLong("cursor", 0L).coerceAtLeast(0L),
            unread = unread,
            override = parseRoomNotifyOverride(
                obj.optString("override")
            ),
            lastNotifyMs = obj.optLong("lastNotifyMs", 0L)
                .coerceAtLeast(0L),
            lastNotifiedId = obj.optLong("lastNotifiedId", 0L)
                .coerceAtLeast(0L),
            seenRoomUpTo = obj.optLong("seenRoomUpTo", 0L)
                .coerceAtLeast(0L)
                .coerceAtMost(
                    obj.optLong("cursor", 0L).coerceAtLeast(0L)
                        .takeIf { it > 0L } ?: Long.MAX_VALUE
                ),
            dmUnreadByPeer = dmUnread,
            seenDmUpToByPeer = seenDm
        )
    }
    return out
}

/** One room message as the notification decision needs it. */
data class RoomNotifyMessage(
    val id: Long,
    val from: String,
    val body: String,
    val replyToFrom: String = "",
    val mediaName: String = "",
    /** DM recipient name; "" = room channel (old schema too). */
    val dmTo: String = ""
) {
    /** True when this is a DM addressed to [myName] (exact). */
    fun isDmToMe(myName: String): Boolean =
        myName.isNotBlank() && dmTo.trim() == myName.trim()

    /**
     * True for a DM between other people. The server only ever
     * returns a DM to its sender and recipient, so this should
     * never arrive — if it does, it is not mine to notify,
     * count, or show. A DM I sent is own, not third-party.
     */
    fun isThirdPartyDm(myName: String): Boolean =
        dmTo.isNotBlank() && !isDmToMe(myName) &&
            !isOwnRoomMessage(from, myName)
}

/** Parse one roomchat_check row; null when it cannot be trusted. */
fun roomNotifyMessageFromJson(obj: JSONObject?): RoomNotifyMessage? {
    if (obj == null) return null
    val id = obj.optLong("id", 0L)
    if (id <= 0L) return null
    val from = optStringAny(obj, "from", "name", "sender")
    if (from.isEmpty()) return null
    val media = parseMediaMeta(obj.optJSONObject("media"))
    return RoomNotifyMessage(
        id = id,
        from = from,
        body = obj.optString("body"),
        replyToFrom = obj.optString("reply_to_from").trim(),
        mediaName = media?.name.orEmpty(),
        // dm_to (name or null) rides on roomchat_check; absent
        // on the old schema means room channel, never a DM.
        dmTo = messageDmTo(obj).orEmpty()
    )
}

fun isOwnRoomMessage(from: String, myName: String): Boolean =
    // Exact match: member names are case-sensitive on the
    // server (unique (room_id, name)), so "dre" posting is a
    // different member from me "Dre", never my own message.
    myName.isNotBlank() && from.trim() == myName.trim()

/**
 * True when [body] @mentions me (@myName, @all, or @everyone with
 * real word boundaries, so "mail@all.example" and "@alpha-beta"
 * do not count for alpha), or the message quote-replies to me.
 */
fun roomMessageMentionsMe(
    body: String,
    replyToFrom: String,
    myName: String,
    dmTo: String = ""
): Boolean {
    // A DM addressed to me is a mention by definition: it
    // alerts in mentions-only mode even without an @tag.
    if (myName.isNotBlank() && dmTo.trim() == myName.trim()) {
        return true
    }
    if (myName.isNotBlank() &&
        replyToFrom.trim() == myName.trim()
    ) {
        return true
    }
    val names = mutableListOf("all", "everyone", "here")
    if (myName.isNotBlank()) names.add(myName.trim())
    for (name in names) {
        // Sentence-final dot wakes ("@Beta."); a dotted longer
        // name ("@Beta.x") is another member and must not
        // false-wake Beta — a dot only continues the name when
        // a name char follows the dot run.
        val pattern = Regex(
            "(?<![A-Za-z0-9_.-])@" + Regex.escape(name) +
                "(?![A-Za-z0-9_-])(?!\\.+[A-Za-z0-9_-])",
            RegexOption.IGNORE_CASE
        )
        if (pattern.containsMatchIn(body)) return true
    }
    return false
}

/** Result of one check for one room. */
data class RoomNotifyDecision(
    val newCursor: Long,
    val unreadDelta: Int,
    /** Messages that should alert under the effective mode. */
    val notifyMessages: List<RoomNotifyMessage>,
    /** New unseen messages from others (own/third-party out). */
    val othersCount: Int,
    /** Unread DM delta per peer (subset of [unreadDelta]). */
    val dmUnreadDeltaByPeer: Map<String, Int> = emptyMap()
)

/**
 * True when [message] was already seen: it sits at or below
 * its own channel's seen watermark, or the user is looking at
 * that exact channel right now. Viewing the room channel sees
 * room messages only — a DM in the same batch stays unseen —
 * and viewing one DM sees only that peer's DMs.
 */
fun roomMessageSeen(
    state: RoomNotifyState,
    message: RoomNotifyMessage,
    myName: String,
    viewing: Boolean = false,
    viewingDmPeer: String? = null
): Boolean {
    if (message.isDmToMe(myName)) {
        if (viewing && viewingDmPeer == message.from) return true
        val seenUpTo = state.seenDmUpToByPeer[message.from] ?: 0L
        return message.id <= seenUpTo
    }
    if (message.dmTo.isNotBlank()) {
        // Own DM out / third-party DM: never counted anyway.
        return true
    }
    if (viewing && viewingDmPeer == null) return true
    return message.id <= state.seenRoomUpTo
}

/**
 * Decide what a batch of fetched messages means. Messages at or
 * below the cursor and duplicate ids are dropped (dedupe), own
 * messages advance the cursor silently, and an uninitialized room
 * only baselines — history, join, and first start never notify.
 */
fun decideRoomNotifications(
    state: RoomNotifyState,
    messages: List<RoomNotifyMessage>,
    myName: String,
    mode: RoomNotifyMode,
    viewing: Boolean = false,
    viewingDmPeer: String? = null
): RoomNotifyDecision {
    val fresh = messages
        .filter { it.id > state.cursor }
        .distinctBy { it.id }
        .sortedBy { it.id }
    val newCursor = maxOf(
        state.cursor,
        fresh.maxOfOrNull { it.id } ?: state.cursor
    )
    if (!state.initialized) {
        return RoomNotifyDecision(newCursor, 0, emptyList(), 0)
    }
    // Own messages and DMs between other people never notify
    // and never count; already-seen channel messages neither
    // (the cursor still advances past all of them).
    val others = fresh.filter {
        !isOwnRoomMessage(it.from, myName) &&
            !it.isThirdPartyDm(myName) &&
            !roomMessageSeen(
                state, it, myName, viewing, viewingDmPeer
            )
    }
    val notify = when (mode) {
        RoomNotifyMode.ALL -> others
        RoomNotifyMode.MENTIONS -> others.filter {
            roomMessageMentionsMe(
                it.body, it.replyToFrom, myName, it.dmTo
            )
        }
        RoomNotifyMode.MUTED -> emptyList()
    }
    val dmDelta = mutableMapOf<String, Int>()
    for (message in others) {
        if (message.isDmToMe(myName)) {
            dmDelta[message.from] =
                (dmDelta[message.from] ?: 0) + 1
        }
    }
    return RoomNotifyDecision(
        newCursor = newCursor,
        unreadDelta = others.size,
        notifyMessages = notify,
        othersCount = others.size,
        dmUnreadDeltaByPeer = dmDelta
    )
}

/**
 * Apply a channel read to [state] in place; true when anything
 * changed. Reading the room channel ([dmPeer] null) clears
 * only the room portion — unread DMs stay unread until their
 * own channel is opened — and reading one DM clears only that
 * peer's DM unread. The notify cursor is NOT advanced: the
 * engine still has to account for messages in other channels
 * (seen watermarks stop it re-counting this channel's).
 * An uninitialized room stays uninitialized: history must
 * baseline silently, never alert because the page was opened.
 */
fun applyChannelRead(
    state: RoomNotifyState,
    dmPeer: String?,
    upToId: Long?
): Boolean {
    val seenUpTo = maxOf(upToId ?: state.cursor, 0L)
    var changed = false
    if (dmPeer == null) {
        if (state.roomUnread() > 0) {
            state.unread = state.dmUnreadTotal()
            changed = true
        }
        if (seenUpTo > state.seenRoomUpTo) {
            state.seenRoomUpTo = seenUpTo
            changed = true
        }
    } else {
        val count = state.dmUnreadByPeer.remove(dmPeer) ?: 0
        if (count > 0) {
            state.unread = (state.unread - count)
                .coerceAtLeast(state.dmUnreadTotal())
            changed = true
        }
        val prevSeen = state.seenDmUpToByPeer[dmPeer] ?: 0L
        if (seenUpTo > prevSeen) {
            state.seenDmUpToByPeer[dmPeer] = seenUpTo
            changed = true
        }
    }
    return changed
}

/**
 * Explicit whole-room mark-as-read (the room-list button):
 * every channel counts as read, DMs included. Watermarks move
 * to the accounted cursor so the engine cannot resurrect what
 * was just cleared; messages arriving later still count.
 */
/**
 * Move DM unread/seen state from a renamed peer's old name to
 * the new name (merged if both exist), so opening the renamed
 * peer's DM clears exactly its unread instead of stranding it
 * under the old name forever.
 */
fun remapRenamedPeerInState(
    state: RoomNotifyState,
    oldName: String,
    newName: String
): Boolean {
    if (oldName.isBlank() || newName.isBlank() ||
        oldName == newName
    ) {
        return false
    }
    var changed = false
    val count = state.dmUnreadByPeer.remove(oldName)
    if (count != null) {
        state.dmUnreadByPeer[newName] =
            (state.dmUnreadByPeer[newName] ?: 0) + count
        changed = true
    }
    val seen = state.seenDmUpToByPeer.remove(oldName)
    if (seen != null) {
        val prev = state.seenDmUpToByPeer[newName] ?: 0L
        if (seen > prev) state.seenDmUpToByPeer[newName] = seen
        changed = true
    }
    return changed
}

fun applyAllChannelsRead(state: RoomNotifyState): Boolean {
    var changed = false
    if (state.unread > 0 || state.dmUnreadByPeer.isNotEmpty()) {
        state.unread = 0
        state.dmUnreadByPeer.clear()
        changed = true
    }
    if (state.cursor > state.seenRoomUpTo) {
        state.seenRoomUpTo = state.cursor
        changed = true
    }
    for (peer in state.seenDmUpToByPeer.keys.toList()) {
        if (state.cursor > (state.seenDmUpToByPeer[peer] ?: 0L)) {
            state.seenDmUpToByPeer[peer] = state.cursor
            changed = true
        }
    }
    return changed
}

/** Unread boundary snapshot for one channel, captured before
 *  mark-read clears it. */
data class UnreadMarkerCapture(val seenUpTo: Long, val count: Int)

/** Where the unread divider goes in the visible window. */
data class UnreadMarkerPlan(val index: Int, val earlier: Boolean)

/**
 * Snapshot one channel's unread boundary. Room and DM portions
 * never mix; null = nothing unread in that channel.
 */
fun captureUnreadMarker(
    state: RoomNotifyState?,
    dmPeer: String?
): UnreadMarkerCapture? {
    if (state == null) return null
    if (dmPeer != null) {
        // Legacy aggregate-only state: a seen watermark for
        // this peer proves DM history; attribute the unread
        // rather than losing the divider entirely.
        val count = state.dmUnreadByPeer[dmPeer]
            ?: if (state.dmUnreadByPeer.isEmpty() &&
                state.seenDmUpToByPeer.containsKey(dmPeer)
            ) {
                state.unread
            } else {
                0
            }
        if (count <= 0) return null
        return UnreadMarkerCapture(
            state.seenDmUpToByPeer[dmPeer] ?: 0L, count
        )
    }
    val count = state.roomUnread()
    if (count <= 0) return null
    return UnreadMarkerCapture(state.seenRoomUpTo, count)
}

/**
 * Divider position when a room/channel opens: first visible
 * message past the seen watermark. earlier=true only when more
 * unread exist than the visible tail can hold (id gaps alone
 * may be other channels). Legacy state without a watermark
 * falls back to count-from-the-end. Null = open as before.
 * Desktop twin: unreadMarkerPlan in src/roomchat.ts — keep the
 * semantics identical.
 */
fun unreadMarkerPlan(
    visibleIds: List<Long>,
    seenUpTo: Long,
    unreadCount: Int
): UnreadMarkerPlan? {
    // Index must align with the caller's rows, garbage included.
    val positions = visibleIds.withIndex()
        .filter { it.value > 0L }
    val ids = positions.map { it.value }
    if (ids.isEmpty() || unreadCount <= 0) return null
    if (seenUpTo > 0L) {
        val at = ids.indexOfFirst { it > seenUpTo }
        if (at < 0) return null
        return UnreadMarkerPlan(
            positions[at].index,
            unreadCount > ids.size - at
        )
    }
    val at = maxOf(0, ids.size - unreadCount)
    return UnreadMarkerPlan(
        positions[at].index,
        unreadCount > ids.size
    )
}

/**
 * Sender-controlled text made safe for the OS shade: invite
 * links, URLs, token-shaped blobs, control and bidi-override
 * characters never reach it (same rules as the desktop
 * safeNotificationSnippet).
 */
fun roomNotifySafeText(raw: String): String = raw
    .replace(Regex("musedeck://\\S+", RegexOption.IGNORE_CASE), "…")
    .replace(Regex("https?://\\S+", RegexOption.IGNORE_CASE), "…")
    .replace(
        Regex("\\b(?:sb_(?:publishable|secret)_|eyJ)[A-Za-z0-9._-]{8,}"),
        "…"
    )
    .replace(
        Regex(
            "\\b(token|key|password|secret)\\s*[:=]\\s*\\S+",
            RegexOption.IGNORE_CASE
        ),
        "$1=…"
    )
    .replace(Regex("\\b[A-Za-z0-9_-]{28,}\\b"), "…")
    .replace(
        Regex("[\\u0000-\\u001F\\u007F-\\u009F\\u202A-\\u202E\\u2066-\\u2069]"),
        " "
    )
    .replace(Regex("\\s+"), " ")
    .trim()

/** One-line excerpt for the notification body. */
fun roomNotifySnippet(
    message: RoomNotifyMessage,
    indonesian: Boolean,
    max: Int = 140
): String {
    val flat = roomNotifySafeText(message.body)
    // A file name is sender-controlled too: same redaction.
    val media = roomNotifySafeText(message.mediaName)
    val text = when {
        flat.isNotEmpty() && media.isNotEmpty() ->
            "$flat 📎 $media"
        flat.isNotEmpty() -> flat
        media.isNotEmpty() -> "📎 $media"
        indonesian -> "(pesan kosong)"
        else -> "(empty message)"
    }
    return if (text.length <= max) {
        text
    } else {
        text.take(max).trimEnd() + "…"
    }
}

/** Notification title: sender + room, or room + burst count. */
fun roomNotifyTitle(
    roomTitle: String,
    messages: List<RoomNotifyMessage>,
    indonesian: Boolean
): String {
    // Blank title stays generic — never fall back to the room
    // slug, which is a secret that must not reach the shade.
    val room = roomNotifySafeText(roomTitle).ifBlank { "Room" }
    // A DM in the shade is labelled DM: the recipient must be
    // able to tell a private message from a room post at a
    // glance (third-party DMs never reach this list).
    val hasDm = messages.any { it.dmTo.isNotBlank() }
    return when {
        messages.size == 1 && hasDm ->
            "DM ${roomNotifySafeText(messages.first().from)}" +
                " · $room"
        messages.size == 1 ->
            "${roomNotifySafeText(messages.first().from)} · $room"
        indonesian ->
            "$room · ${messages.size} pesan baru" +
                if (hasDm) " · DM" else ""
        else ->
            "$room · ${messages.size} new messages" +
                if (hasDm) " · DM" else ""
    }
}

/**
 * Notification body lines ("Sender: snippet"), latest last. A
 * burst keeps the newest [maxLines] and says how many came
 * before instead of flooding the panel.
 */
fun roomNotifyBodyLines(
    messages: List<RoomNotifyMessage>,
    indonesian: Boolean,
    maxLines: Int = 5
): List<String> {
    if (messages.isEmpty()) return emptyList()
    val shown = messages.takeLast(maxLines.coerceAtLeast(1))
    val lines = mutableListOf<String>()
    val hidden = messages.size - shown.size
    if (hidden > 0) {
        lines.add(
            if (indonesian) {
                "+$hidden pesan sebelumnya"
            } else {
                "+$hidden earlier messages"
            }
        )
    }
    for (message in shown) {
        val dmLabel = if (message.dmTo.isNotBlank()) "DM " else ""
        lines.add(
            "$dmLabel${roomNotifySafeText(message.from)}: " +
                roomNotifySnippet(message, indonesian)
        )
    }
    return lines
}

/**
 * True when a new alert may make sound. Inside the cooldown the
 * existing notification is updated silently (burst merge); a
 * clock that moved backwards never mutes alerts forever.
 */
fun roomNotifyAlertDue(
    lastNotifyMs: Long,
    nowMs: Long,
    cooldownMs: Long = ROOM_NOTIFY_COOLDOWN_MS
): Boolean =
    lastNotifyMs <= 0L || nowMs < lastNotifyMs ||
        nowMs - lastNotifyMs >= cooldownMs

fun addRoomUnread(current: Int, delta: Int): Int =
    (current.coerceAtLeast(0) + delta.coerceAtLeast(0))
        .coerceAtMost(ROOM_NOTIFY_UNREAD_CAP)

/** Badge text for a room card / notification number. */
fun roomNotifyBadgeText(unread: Int): String = when {
    unread <= 0 -> ""
    unread > 99 -> "99+"
    else -> String.format(Locale.US, "%d", unread)
}

/**
 * Stable per-room notification id. Two rooms sharing a bucket
 * would overwrite each other's alert; with a handful of rooms
 * per phone and 1024 buckets that stays a named, bounded risk
 * (the group summary still shows the total unread).
 */
fun roomNotificationId(slug: String): Int =
    5000 + (slug.hashCode() and 0x3FF)
