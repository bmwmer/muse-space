package com.musedeck.app

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomNotifyTest {

    private fun msg(
        id: Long,
        from: String = "alpha",
        body: String = "halo",
        replyToFrom: String = "",
        mediaName: String = "",
        dmTo: String = ""
    ) = RoomNotifyMessage(
        id, from, body, replyToFrom, mediaName, dmTo
    )

    private fun readyState(cursor: Long = 10L) = RoomNotifyState(
        initialized = true, cursor = cursor
    )

    @Test
    fun modeParsingDefaultsAndEffectiveOverride() {
        assertEquals(
            RoomNotifyMode.ALL, parseRoomNotifyMode(null)
        )
        assertEquals(
            RoomNotifyMode.ALL, parseRoomNotifyMode("bogus")
        )
        assertEquals(
            RoomNotifyMode.MENTIONS,
            parseRoomNotifyMode("MENTIONS")
        )
        assertEquals(
            RoomNotifyOverride.INHERIT,
            parseRoomNotifyOverride(null)
        )
        assertEquals(
            RoomNotifyTone.PREMIUM, parseRoomNotifyTone("x")
        )
        assertEquals(
            RoomNotifyMode.MUTED,
            effectiveRoomNotifyMode(
                RoomNotifyMode.MUTED, RoomNotifyOverride.INHERIT
            )
        )
        // Per-room ALL beats a global mute (Discord parity,
        // documented in the Android UI; desktop is stricter).
        assertEquals(
            RoomNotifyMode.ALL,
            effectiveRoomNotifyMode(
                RoomNotifyMode.MUTED, RoomNotifyOverride.ALL
            )
        )
        assertEquals(
            RoomNotifyMode.MUTED,
            effectiveRoomNotifyMode(
                RoomNotifyMode.ALL, RoomNotifyOverride.MUTED
            )
        )
    }

    @Test
    fun historyBaselineNeverNotifies() {
        val state = RoomNotifyState(initialized = false, cursor = 0)
        val decision = decideRoomNotifications(
            state,
            listOf(msg(1), msg(2, body = "@dre penting")),
            myName = "dre",
            mode = RoomNotifyMode.ALL
        )
        assertEquals(2L, decision.newCursor)
        assertEquals(0, decision.unreadDelta)
        assertTrue(decision.notifyMessages.isEmpty())
    }

    @Test
    fun ownMessagesNeverNotifyOrCountUnread() {
        val decision = decideRoomNotifications(
            readyState(),
            listOf(
                msg(11, from = "Dre", body = "@all impor lama"),
                msg(12, from = "alpha", body = "siap")
            ),
            myName = "Dre",
            mode = RoomNotifyMode.ALL
        )
        assertEquals(12L, decision.newCursor)
        assertEquals(1, decision.unreadDelta)
        assertEquals(listOf(12L), decision.notifyMessages.map { it.id })
    }

    @Test
    fun ownNameMatchIsCaseExact() {
        // Member names are case-sensitive on the server: "dre"
        // is a different member from me "Dre", so their message
        // must notify, and a reply to "dre" is not to me.
        val decision = decideRoomNotifications(
            readyState(),
            listOf(
                msg(11, from = "dre", body = "dari member lain"),
                msg(12, from = "Dre", body = "dari saya")
            ),
            myName = "Dre",
            mode = RoomNotifyMode.ALL
        )
        assertEquals(listOf(11L), decision.notifyMessages.map { it.id })
        assertFalse(roomMessageMentionsMe("", "dre", "Dre"))
        assertTrue(roomMessageMentionsMe("", "Dre", "Dre"))
        assertTrue(roomMessageMentionsMe("@here hai", "", "Dre"))
    }

    @Test
    fun dedupeCursorAndOutOfOrder() {
        val decision = decideRoomNotifications(
            readyState(cursor = 10),
            listOf(msg(12), msg(10), msg(11), msg(12), msg(9)),
            myName = "dre",
            mode = RoomNotifyMode.ALL
        )
        assertEquals(12L, decision.newCursor)
        assertEquals(
            listOf(11L, 12L), decision.notifyMessages.map { it.id }
        )
        assertEquals(2, decision.unreadDelta)
    }

    @Test
    fun mentionModeFiltersButStillCountsUnread() {
        val decision = decideRoomNotifications(
            readyState(),
            listOf(
                msg(11, body = "ngobrol biasa"),
                msg(12, body = "@dre lihat ini"),
                msg(13, body = "@all rapat"),
                msg(14, body = "balas", replyToFrom = "dre")
            ),
            myName = "dre",
            mode = RoomNotifyMode.MENTIONS
        )
        assertEquals(4, decision.unreadDelta)
        assertEquals(
            listOf(12L, 13L, 14L),
            decision.notifyMessages.map { it.id }
        )
    }

    @Test
    fun mutedModeCountsUnreadWithoutAlert() {
        val decision = decideRoomNotifications(
            readyState(),
            listOf(msg(11, body = "@dre"), msg(12)),
            myName = "dre",
            mode = RoomNotifyMode.MUTED
        )
        assertEquals(2, decision.unreadDelta)
        assertTrue(decision.notifyMessages.isEmpty())
        assertEquals(12L, decision.newCursor)
    }

    @Test
    fun mentionBoundariesAreHonest() {
        assertTrue(roomMessageMentionsMe("@dre: hai", "", "dre"))
        assertTrue(roomMessageMentionsMe("hai @DRE!", "", "dre"))
        assertTrue(roomMessageMentionsMe("@everyone hai", "", "dre"))
        assertFalse(
            roomMessageMentionsMe("mail@all.example", "", "dre")
        )
        assertFalse(
            roomMessageMentionsMe("@alpha-beta hai", "", "alpha")
        )
        assertTrue(
            roomMessageMentionsMe("@alpha-beta hai", "", "alpha-beta")
        )
        assertFalse(roomMessageMentionsMe("@dread hai", "", "dre"))
        assertFalse(roomMessageMentionsMe("dre hai", "", "dre"))
        assertTrue(roomMessageMentionsMe("", "dre", "dre"))
        assertFalse(roomMessageMentionsMe("", "alpha", "dre"))
    }

    @Test
    fun snippetTitleAndBurstLines() {
        assertEquals(
            "📎 foto.png",
            roomNotifySnippet(
                msg(1, body = "", mediaName = "foto.png"), true
            )
        )
        assertEquals(
            "(pesan kosong)",
            roomNotifySnippet(msg(1, body = "  "), true)
        )
        assertEquals(
            "(empty message)",
            roomNotifySnippet(msg(1, body = ""), false)
        )
        val long = roomNotifySnippet(
            msg(1, body = "a".repeat(300)), false
        )
        assertTrue(long.length <= 141 && long.endsWith("…"))
        assertEquals(
            "alpha · Tim",
            roomNotifyTitle("Tim", listOf(msg(1)), true)
        )
        assertEquals(
            "Tim · 3 pesan baru",
            roomNotifyTitle(
                "Tim", listOf(msg(1), msg(2), msg(3)), true
            )
        )
        // Invite links / tokens / bidi tricks never reach the
        // shade, in the body, the file name, or the title.
        val leaked = roomNotifySnippet(
            msg(
                1,
                body = "cek musedeck://room?room=secret" +
                    "&token=abc123 ya"
            ),
            true
        )
        assertFalse(leaked.contains("secret"))
        assertFalse(leaked.contains("abc123"))
        val evilName = roomNotifySnippet(
            msg(
                1, body = "",
                mediaName = "token=abc123456789.png"
            ),
            true
        )
        assertFalse(evilName.contains("abc123456789"))
        val evilTitle = roomNotifyTitle(
            "Tim\u202EEvil", listOf(msg(1, from = "al\u0007pha")),
            true
        )
        assertFalse(evilTitle.contains("\u202E"))
        assertFalse(evilTitle.contains("\u0007"))
        // Blank room title is generic, never the slug.
        assertEquals(
            "alpha · Room",
            roomNotifyTitle("", listOf(msg(1)), true)
        )
        val many = (1L..8L).map { msg(it, body = "pesan $it") }
        val lines = roomNotifyBodyLines(many, true)
        assertEquals(6, lines.size)
        assertEquals("+3 pesan sebelumnya", lines.first())
        assertEquals("alpha: pesan 8", lines.last())
    }

    @Test
    fun cooldownAndBadgeAndUnreadCap() {
        assertTrue(roomNotifyAlertDue(0, 1000))
        assertFalse(roomNotifyAlertDue(1000, 1000 + 59_999))
        assertTrue(roomNotifyAlertDue(1000, 1000 + 60_000))
        // Clock moved backwards: never muted forever.
        assertTrue(roomNotifyAlertDue(5000, 1000))
        assertEquals("", roomNotifyBadgeText(0))
        assertEquals("7", roomNotifyBadgeText(7))
        assertEquals("99+", roomNotifyBadgeText(100))
        assertEquals(
            ROOM_NOTIFY_UNREAD_CAP, addRoomUnread(990, 50)
        )
        // Negative delta never eats existing unread.
        assertEquals(5, addRoomUnread(5, -2))
    }

    @Test
    fun stateJsonRoundTripAndCorruptTolerance() {
        val states = mapOf(
            "tim-abc" to RoomNotifyState(
                initialized = true, cursor = 42, unread = 3,
                override = RoomNotifyOverride.MUTED,
                lastNotifyMs = 123, lastNotifiedId = 40
            )
        )
        val back = roomNotifyStatesFromJson(
            roomNotifyStatesToJson(states)
        )
        assertEquals(states["tim-abc"], back["tim-abc"])
        assertTrue(roomNotifyStatesFromJson(null).isEmpty())
        assertTrue(roomNotifyStatesFromJson("{rusak").isEmpty())
        val weird = roomNotifyStatesFromJson(
            """{"a":{"cursor":-5,"unread":99999,"override":"X"}}"""
        )
        assertEquals(0L, weird["a"]!!.cursor)
        assertEquals(
            ROOM_NOTIFY_UNREAD_CAP, weird["a"]!!.unread
        )
        assertEquals(
            RoomNotifyOverride.INHERIT, weird["a"]!!.override
        )
    }

    @Test
    fun messageJsonParsing() {
        val parsed = roomNotifyMessageFromJson(
            JSONObject(
                """{"id":7,"from":"alpha","body":"hai",""" +
                    """"reply_to_from":"dre",""" +
                    """"media":{"id":"m1","kind":"image",""" +
                    """"mime":"image/png","name":"a.png",""" +
                    """"size":10}}"""
            )
        )
        assertEquals(7L, parsed!!.id)
        assertEquals("a.png", parsed.mediaName)
        assertNull(
            roomNotifyMessageFromJson(JSONObject("""{"id":0}"""))
        )
        assertNull(roomNotifyMessageFromJson(null))
    }

    @Test
    fun notificationIdStableAndBounded() {
        assertEquals(
            roomNotificationId("tim-abc"),
            roomNotificationId("tim-abc")
        )
        for (slug in listOf("", "a", "room-123", "x".repeat(200))) {
            val id = roomNotificationId(slug)
            assertTrue(id in 5000..6023)
        }
    }

    @Test
    fun dmToMeIsMentionAndLabelledDm() {
        // Mentions-only: a DM to me alerts without any @tag.
        val decision = decideRoomNotifications(
            readyState(),
            listOf(msg(11, body = "halo dm", dmTo = "Dre")),
            myName = "Dre",
            mode = RoomNotifyMode.MENTIONS
        )
        assertEquals(listOf(11L), decision.notifyMessages.map { it.id })
        assertEquals(1, decision.unreadDelta)
        assertEquals(mapOf("alpha" to 1), decision.dmUnreadDeltaByPeer)
        assertTrue(roomMessageMentionsMe("halo", "", "Dre", "Dre"))
        assertFalse(roomMessageMentionsMe("halo", "", "Dre", "beta"))
        // Labelled DM in title and body lines.
        assertEquals(
            "DM alpha · Tim",
            roomNotifyTitle(
                "Tim", listOf(msg(11, dmTo = "Dre")), true
            )
        )
        assertEquals(
            listOf("DM alpha: halo dm"),
            roomNotifyBodyLines(
                listOf(msg(11, body = "halo dm", dmTo = "Dre")), true
            )
        )
        val burst = roomNotifyTitle(
            "Tim",
            listOf(msg(11), msg(12, dmTo = "Dre")),
            false
        )
        assertTrue(burst.contains("DM"))
        // Muted still mutes the alert, unread DM still counts.
        val muted = decideRoomNotifications(
            readyState(),
            listOf(msg(11, dmTo = "Dre")),
            myName = "Dre",
            mode = RoomNotifyMode.MUTED
        )
        assertTrue(muted.notifyMessages.isEmpty())
        assertEquals(1, muted.unreadDelta)
        assertEquals(mapOf("alpha" to 1), muted.dmUnreadDeltaByPeer)
    }

    @Test
    fun thirdPartyDmNeverNotifiesOrCounts() {
        val decision = decideRoomNotifications(
            readyState(),
            listOf(
                msg(11, from = "alpha", dmTo = "beta"),
                msg(12, from = "Dre", dmTo = "alpha"),
                msg(13, from = "beta", body = "room")
            ),
            myName = "Dre",
            mode = RoomNotifyMode.ALL
        )
        // Cursor advances past all; only the room post counts.
        assertEquals(13L, decision.newCursor)
        assertEquals(listOf(13L), decision.notifyMessages.map { it.id })
        assertEquals(1, decision.unreadDelta)
        assertTrue(decision.dmUnreadDeltaByPeer.isEmpty())
    }

    @Test
    fun viewingRoomChannelDoesNotSwallowDm() {
        val batch = listOf(
            msg(11, body = "room post"),
            msg(12, body = "dm rahasia", dmTo = "Dre")
        )
        // Looking at the room channel: room post seen, DM not.
        val viewingRoom = decideRoomNotifications(
            readyState(), batch, myName = "Dre",
            mode = RoomNotifyMode.ALL,
            viewing = true, viewingDmPeer = null
        )
        assertEquals(
            listOf(12L), viewingRoom.notifyMessages.map { it.id }
        )
        assertEquals(1, viewingRoom.unreadDelta)
        assertEquals(
            mapOf("alpha" to 1), viewingRoom.dmUnreadDeltaByPeer
        )
        // Looking at alpha's DM: that DM seen, room post and
        // another peer's DM stay unread + alerting.
        val viewingDm = decideRoomNotifications(
            readyState(),
            batch + msg(13, from = "beta", dmTo = "Dre"),
            myName = "Dre",
            mode = RoomNotifyMode.ALL,
            viewing = true, viewingDmPeer = "alpha"
        )
        assertEquals(
            listOf(11L, 13L), viewingDm.notifyMessages.map { it.id }
        )
        assertEquals(2, viewingDm.unreadDelta)
        assertEquals(
            mapOf("beta" to 1), viewingDm.dmUnreadDeltaByPeer
        )
    }

    @Test
    fun seenWatermarksSurviveLeavingTheChannel() {
        val state = readyState().apply {
            seenRoomUpTo = 12L
        }
        val decision = decideRoomNotifications(
            state,
            listOf(
                msg(11, body = "sudah dilihat"),
                msg(12, body = "juga dilihat"),
                msg(13, body = "dm belum dibuka", dmTo = "Dre")
            ),
            myName = "Dre",
            mode = RoomNotifyMode.MENTIONS
        )
        assertEquals(listOf(13L), decision.notifyMessages.map { it.id })
        assertEquals(1, decision.unreadDelta)
        // DM watermark for that peer: nothing resurrects.
        state.seenDmUpToByPeer["alpha"] = 13L
        val again = decideRoomNotifications(
            state,
            listOf(msg(13, dmTo = "Dre")),
            myName = "Dre",
            mode = RoomNotifyMode.ALL
        )
        assertTrue(again.notifyMessages.isEmpty())
        assertEquals(0, again.unreadDelta)
    }

    @Test
    fun channelReadKeepsUnreadDmUntilOpened() {
        val state = RoomNotifyState(
            initialized = true, cursor = 20, unread = 3,
            dmUnreadByPeer = mutableMapOf("alpha" to 2)
        )
        // Reading the room channel clears only its portion.
        assertTrue(applyChannelRead(state, null, 20L))
        assertEquals(2, state.unread)
        assertEquals(2, state.dmUnreadTotal())
        assertEquals(20L, state.seenRoomUpTo)
        // Cursor untouched: engine still accounts other channels.
        assertEquals(20L, state.cursor)
        // Re-reading the same channel is a no-op.
        assertFalse(applyChannelRead(state, null, 20L))
        // Opening alpha's DM clears exactly that unread.
        assertTrue(applyChannelRead(state, "alpha", 20L))
        assertEquals(0, state.unread)
        assertTrue(state.dmUnreadByPeer.isEmpty())
        // Whole-room explicit read clears DMs too.
        state.unread = 2
        state.dmUnreadByPeer["beta"] = 2
        assertTrue(applyAllChannelsRead(state))
        assertEquals(0, state.unread)
        assertTrue(state.dmUnreadByPeer.isEmpty())
        // Uninitialized stays uninitialized (history baselines).
        val fresh = RoomNotifyState()
        applyChannelRead(fresh, null, 99L)
        assertFalse(fresh.initialized)
        assertEquals(0L, fresh.cursor)
    }

    @Test
    fun dmStateJsonRoundTripAndClamp() {
        val states = mapOf(
            "tim-abc" to RoomNotifyState(
                initialized = true, cursor = 42, unread = 3,
                seenRoomUpTo = 40,
                dmUnreadByPeer = mutableMapOf("alpha" to 2),
                seenDmUpToByPeer = mutableMapOf("beta" to 41L)
            )
        )
        val back = roomNotifyStatesFromJson(
            roomNotifyStatesToJson(states)
        )
        assertEquals(states["tim-abc"], back["tim-abc"])
        // Corrupt DM map cannot inflate unread past the total.
        val clamped = roomNotifyStatesFromJson(
            "{\"a\":{\"unread\":1," +
                "\"dmUnreadByPeer\":{\"alpha\":50}}}"
        )
        assertEquals(1, clamped["a"]!!.dmUnreadTotal())
        assertEquals(0, clamped["a"]!!.roomUnread())
    }

    @Test
    fun messageJsonParsesDmTo() {
        val dm = roomNotifyMessageFromJson(
            JSONObject(
                "{\"id\":7,\"from\":\"alpha\"," +
                    "\"body\":\"hai\",\"dm_to\":\"Dre\"}"
            )
        )
        assertEquals("Dre", dm!!.dmTo)
        assertTrue(dm.isDmToMe("Dre"))
        assertFalse(dm.isThirdPartyDm("Dre"))
        val room = roomNotifyMessageFromJson(
            JSONObject(
                "{\"id\":8,\"from\":\"alpha\"," +
                    "\"body\":\"hai\",\"dm_to\":null}"
            )
        )
        assertEquals("", room!!.dmTo)
        val legacy = roomNotifyMessageFromJson(
            JSONObject(
                "{\"id\":9,\"from\":\"alpha\",\"body\":\"hai\"}"
            )
        )
        assertEquals("", legacy!!.dmTo)
        val foreign = roomNotifyMessageFromJson(
            JSONObject(
                "{\"id\":10,\"from\":\"alpha\"," +
                    "\"body\":\"hai\",\"dm_to\":\"beta\"}"
            )
        )
        assertTrue(foreign!!.isThirdPartyDm("Dre"))
    }

    @Test
    fun renamePeerRemapsDmUnreadState() {
        val state = RoomNotifyState(
            initialized = true, cursor = 20, unread = 3,
            dmUnreadByPeer = mutableMapOf(
                "Sari" to 2, "SariBaru" to 1
            ),
            seenDmUpToByPeer = mutableMapOf("Sari" to 18L)
        )
        assertTrue(
            remapRenamedPeerInState(state, "Sari", "SariBaru")
        )
        assertEquals(mapOf("SariBaru" to 3), state.dmUnreadByPeer)
        assertEquals(18L, state.seenDmUpToByPeer["SariBaru"])
        // Opening the renamed DM now clears its unread.
        assertTrue(applyChannelRead(state, "SariBaru", 20L))
        assertEquals(0, state.unread)
        assertFalse(
            remapRenamedPeerInState(state, "Sari", "Sari")
        )
    }

    @Test
    fun unreadMarkerPlanAndCapture() {
        // Watermark boundary, earlier-window, legacy, garbage:
        // same vectors as the desktop twin.
        assertNull(unreadMarkerPlan(listOf(1L, 2L, 3L), 1L, 0))
        assertNull(unreadMarkerPlan(emptyList(), 0L, 5))
        assertEquals(
            UnreadMarkerPlan(2, false),
            unreadMarkerPlan(listOf(1L, 2L, 3L, 4L), 2L, 2)
        )
        assertEquals(
            UnreadMarkerPlan(0, true),
            unreadMarkerPlan(listOf(10L, 11L, 12L), 5L, 8)
        )
        assertEquals(
            UnreadMarkerPlan(2, false),
            unreadMarkerPlan(listOf(1L, 2L, 3L, 4L, 5L), 2L, 1)
        )
        assertNull(unreadMarkerPlan(listOf(1L, 2L), 5L, 1))
        assertEquals(
            UnreadMarkerPlan(2, false),
            unreadMarkerPlan(listOf(1L, 2L, 3L, 4L), 0L, 2)
        )
        assertEquals(
            UnreadMarkerPlan(0, true),
            unreadMarkerPlan(listOf(1L, 2L), 0L, 9)
        )
        assertEquals(
            UnreadMarkerPlan(2, false),
            unreadMarkerPlan(listOf(1L, 0L, 3L), 1L, 1)
        )
        val state = RoomNotifyState(
            initialized = true, cursor = 20, unread = 5,
            seenRoomUpTo = 12,
            dmUnreadByPeer = mutableMapOf("Beta" to 2),
            seenDmUpToByPeer = mutableMapOf("Beta" to 15L)
        )
        assertEquals(
            UnreadMarkerCapture(12L, 3),
            captureUnreadMarker(state, null)
        )
        assertEquals(
            UnreadMarkerCapture(15L, 2),
            captureUnreadMarker(state, "Beta")
        )
        assertNull(captureUnreadMarker(state, "Gamma"))
        assertNull(captureUnreadMarker(null, null))
    }
}
