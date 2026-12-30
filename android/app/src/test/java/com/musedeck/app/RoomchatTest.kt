package com.musedeck.app

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomchatTest {

    @Test
    fun `saved rooms round-trip through prefs JSON`() {
        val rooms = listOf(
            SavedRoom(
                slug = "tim-a-abc123",
                title = "Tim A",
                myName = "Budi",
                myToken = "rc_secret-token",
                myRole = "owner",
                mode = "chain",
                closed = true,
                url = "https://abcd.supabase.co",
                anon = "sb_publishable_x",
                draft = "halo",
                lastOpenedMs = 123L,
                memberTokens = mutableMapOf("Sari" to "rc_sari")
            ),
            SavedRoom(slug = "lain-xyz")
        )
        val back = savedRoomsFromJson(savedRoomsToJson(rooms))
        assertEquals(2, back.size)
        assertEquals("Tim A", back[0].displayTitle())
        assertEquals("Budi", back[0].myName)
        assertEquals("rc_secret-token", back[0].myToken)
        assertEquals("owner", back[0].myRole)
        assertEquals("chain", back[0].mode)
        assertTrue(back[0].closed)
        assertEquals("rc_sari", back[0].memberTokens["Sari"])
        assertEquals("lain-xyz", back[1].displayTitle())
        assertEquals("parallel", back[1].mode)
    }

    @Test
    fun `broken saved-room JSON never crashes`() {
        assertTrue(savedRoomsFromJson(null).isEmpty())
        assertTrue(savedRoomsFromJson("").isEmpty())
        assertTrue(savedRoomsFromJson("bukan json").isEmpty())
        assertTrue(savedRoomsFromJson("[{\"title\":\"tanpa slug\"}]").isEmpty())
    }

    @Test
    fun `invite link parse and build round-trip`() {
        val link = buildInviteLink(
            room = "tim-a-abc123",
            name = "Budi-Santoso",
            token = "rc_tok en",
            url = "https://abcd.supabase.co",
            anon = "sb_publishable_x",
            title = "Tim A"
        )
        val parsed = parseInviteLink(link)
        assertEquals("tim-a-abc123", parsed?.room)
        assertEquals("Budi-Santoso", parsed?.name)
        assertEquals("rc_tok en", parsed?.token)
        assertEquals("https://abcd.supabase.co", parsed?.url)
        assertEquals("sb_publishable_x", parsed?.anon)
        assertEquals("Tim A", parsed?.title)
    }

    @Test
    fun `invite pasted inside a sentence still parses`() {
        val parsed = parseInviteLink(
            "nih linknya musedeck://room?room=r1&token=rc_1&name=Sari ya"
        )
        assertEquals("r1", parsed?.room)
        assertEquals("Sari", parsed?.name)
        assertNull(parseInviteLink("musedeck://room?room=r1"))
        assertNull(parseInviteLink(""))
        assertNull(parseInviteLink("https://example.com"))
    }

    @Test
    fun `loose invite links are rejected`() {
        val good = "musedeck://room?room=r1&name=Sari&token=rc_1" +
            "&url=https%3A%2F%2Fabcd.supabase.co&anon=sb_publishable_x"
        assertEquals("r1", parseInviteLink(good)?.room)
        // Wrong host, fragment, duplicate/unknown params, bad
        // shapes, secret key as anon, unusable server url.
        assertNull(parseInviteLink(
            good.replace("musedeck://room", "musedeck://evil")))
        assertNull(parseInviteLink("$good#frag"))
        assertNull(parseInviteLink("$good&room=other"))
        assertNull(parseInviteLink("$good&admin=1"))
        assertNull(parseInviteLink(
            good.replace("room=r1", "room=R1!")))
        assertNull(parseInviteLink(
            good.replace("anon=sb_publishable_x",
                "anon=sb_secret_x")))
        assertNull(parseInviteLink(
            good.replace("https%3A%2F%2Fabcd.supabase.co",
                "http%3A%2F%2F203.0.113.9")))
        assertNull(parseInviteLink(
            "room=r1&token=rc_1"))
    }

    @Test
    fun `invite scheme and host case-insensitive, host exact`() {
        // URL schemes/hostnames are case-insensitive; the JS
        // parsers accept these, Android used to reject them.
        val upper = "MUSEDECK://ROOM?room=r1&name=Sari" +
            "&token=tok1" +
            "&url=https%3A%2F%2Frooms.example.org%3A8443" +
            "&anon=sb_publishable_x"
        assertEquals("r1", parseInviteLink(upper)?.room)
        assertEquals(
            "https://rooms.example.org:8443",
            parseInviteLink(upper)?.url
        )
        assertEquals(
            "r1",
            parseInviteLink(
                "nih MUSEDECK://ROOM?room=r1&token=tok1 ya"
            )?.room
        )
        // A different host is still refused, any casing.
        assertNull(parseInviteLink(
            upper.replace("MUSEDECK://ROOM", "MUSEDECK://ROOMX")))
        assertNull(parseInviteLink(
            upper.replace("MUSEDECK://ROOM", "musedeck://room:9")))
        assertNull(parseInviteLink(
            upper.replace(
                "MUSEDECK://ROOM", "musedeck://room@evil.example")))
    }

    @Test
    fun `member names are free but cleaned to server rules`() {
        assertEquals("Budi-Santoso", normalizeMemberName("Budi Santoso"))
        assertEquals("sari_2", normalizeMemberName("  sari_2  "))
        assertEquals("bot-1", normalizeMemberName("bot #1!"))
        assertEquals("", normalizeMemberName("!!!"))
        assertEquals("", normalizeMemberName(""))
        assertTrue(isValidMemberName(normalizeMemberName("Budi Santoso")))
        assertFalse(isValidMemberName("Budi Santoso"))
        assertTrue(normalizeMemberName("a".repeat(100)).length <= 64)
    }

    @Test
    fun `slug comes from title plus suffix`() {
        assertEquals(
            "tim-proyek-a1b2c3d4",
            slugFromTitle("Tim Proyek!", "A1B2C3D4")
        )
        assertEquals("room-x1", slugFromTitle("!!!", ""))
        assertTrue(
            slugFromTitle("Judul ".repeat(30), "abcdef12")
                .matches(Regex("^[a-z0-9][a-z0-9-]{1,62}$"))
        )
    }

    @Test
    fun `supabase URL normalization`() {
        assertEquals("", normalizeSupabaseUrl(""))
        assertEquals(
            "https://abcd.supabase.co",
            normalizeSupabaseUrl("abcd.supabase.co/")
        )
        assertEquals(
            "https://abcd.supabase.co",
            normalizeSupabaseUrl("https://abcd.supabase.co/rest/v1")
        )
        assertEquals(
            "https://abcd.supabase.co",
            normalizeSupabaseUrl(
                "https://supabase.com/dashboard/project/abcd"
            )
        )
        assertEquals(
            "http://localhost:54321",
            normalizeSupabaseUrl("http://localhost:54321")
        )
        assertNull(normalizeSupabaseUrl("http://abcd.supabase.co"))
        assertNull(normalizeSupabaseUrl("bukan url"))
        // Self-hosted Supabase https is accepted (desktop twin
        // now agrees); http non-loopback stays refused.
        assertEquals(
            "https://rooms.example.org:8443",
            normalizeSupabaseUrl("https://rooms.example.org:8443")
        )
        assertNull(
            normalizeSupabaseUrl("http://rooms.example.org"))
    }

    @Test
    fun `secret keys are rejected, publishable keys pass`() {
        assertTrue(isSecretSupabaseKey("sb_secret_abc"))
        assertFalse(isSecretSupabaseKey("sb_publishable_abc"))
        // JWT with role=service_role in the payload.
        val payload = java.util.Base64.getUrlEncoder().withoutPadding()
            .encodeToString("{\"role\":\"service_role\"}".toByteArray())
        assertTrue(isSecretSupabaseKey("aaa.$payload.ccc"))
        val anonPayload = java.util.Base64.getUrlEncoder()
            .withoutPadding()
            .encodeToString("{\"role\":\"anon\"}".toByteArray())
        assertFalse(isSecretSupabaseKey("aaa.$anonPayload.ccc"))
    }

    @Test
    fun `rpc errors classify old schema vs key vs room`() {
        assertEquals(
            RpcFailure.OLD_SCHEMA,
            classifyRpcError(404, "{\"message\":\"not found\"}").failure
        )
        assertEquals(
            RpcFailure.KEY_REJECTED,
            classifyRpcError(401, "{\"message\":\"Invalid API key\"}")
                .failure
        )
        val room = classifyRpcError(
            400,
            "{\"message\":\"roomchat: not your turn (chain mode)\"}"
        )
        assertEquals(RpcFailure.ROOM_REJECTED, room.failure)
        assertEquals("not your turn (chain mode)", room.detail)
        // PostgREST maps some domain errors to 401; the roomchat:
        // message still proves it is a room rejection, not the key.
        assertEquals(
            RpcFailure.ROOM_REJECTED,
            classifyRpcError(
                401,
                "{\"message\":\"roomchat: invalid room, name, or token\"}"
            ).failure
        )
        assertEquals(
            RpcFailure.HTTP_OTHER,
            classifyRpcError(500, "boom").failure
        )
    }

    @Test
    fun `closed state reads any server shape`() {
        assertTrue(roomClosedFromInfo(JSONObject("{\"closed\":true}")))
        assertTrue(roomClosedFromInfo(JSONObject("{\"is_closed\":true}")))
        assertTrue(
            roomClosedFromInfo(JSONObject("{\"status\":\"closed\"}"))
        )
        assertTrue(
            roomClosedFromInfo(
                JSONObject("{\"closed_at\":\"2026-01-01T00:00:00Z\"}")
            )
        )
        assertFalse(roomClosedFromInfo(JSONObject("{\"closed\":false}")))
        assertFalse(roomClosedFromInfo(null))
        assertEquals(
            "Halo",
            optStringAny(JSONObject("{\"title\":\"Halo\"}"), "name", "title")
        )
    }

    @Test
    fun `media selection validates type and size`() {
        val png = validateMediaSelection("foto.PNG", "image/png", 1000)
        assertEquals(MediaVerdict.OK, png.verdict)
        assertEquals("image", png.kind)
        assertEquals("image/png", png.mime)
        val mov = validateMediaSelection("klip.mov", null, 1000)
        assertEquals(MediaVerdict.OK, mov.verdict)
        assertEquals("video/quicktime", mov.mime)
        // Extension missing: SAF mime is the fallback.
        val byMime = validateMediaSelection("IMG_0001", "image/jpeg", 1000)
        assertEquals(MediaVerdict.OK, byMime.verdict)
        val txt = validateMediaSelection("catatan.txt", "text/plain", 1000)
        assertEquals(MediaVerdict.OK, txt.verdict)
        assertEquals("file", txt.kind)
        assertEquals(
            MediaVerdict.TOO_BIG_IMAGE,
            validateMediaSelection("besar.png", "image/png", 9L * 1024 * 1024)
                .verdict
        )
        assertEquals(
            MediaVerdict.TOO_BIG_VIDEO,
            validateMediaSelection("besar.mp4", "video/mp4", 26L * 1024 * 1024)
                .verdict
        )
        assertEquals(
            MediaVerdict.BAD_TYPE,
            validateMediaSelection("kosong.png", "image/png", 0).verdict
        )
    }

    @Test
    fun `attachment limits note and errors plain EN ID`() {
        assertEquals(25, MAX_ATTACHMENT_MB)
        assertEquals(8, MAX_IMAGE_ATTACHMENT_MB)
        val noteId = attachmentLimitNote(indonesian = true)
        assertTrue(noteId.contains("musedeck-sidechat"))
        assertTrue(noteId.contains("Buka side chat"))
        assertTrue(noteId.contains("maks 25 MB"))
        assertTrue(noteId.contains("gambar maks 8 MB"))
        assertTrue(noteId.contains("Google Drive"))
        assertTrue(noteId.contains("link-nya di room"))
        val noteEn = attachmentLimitNote(indonesian = false)
        assertTrue(noteEn.contains("musedeck-sidechat"))
        assertTrue(noteEn.contains("Open side chat"))
        assertTrue(noteEn.contains("up to 25 MB"))
        assertTrue(noteEn.contains("images up to 8 MB"))
        assertTrue(noteEn.contains("Google Drive"))
        assertTrue(noteEn.contains("send its link in the room"))

        val imgId = attachmentTooBigMessage(
            "besar.png", image = true, indonesian = true
        )
        assertTrue(imgId.contains("besar.png"))
        assertTrue(imgId.contains("lebih dari 8 MB"))
        assertTrue(imgId.contains("Google Drive"))
        val imgEn = attachmentTooBigMessage(
            "big.png", image = true, indonesian = false
        )
        assertTrue(imgEn.contains("image over 8 MB"))
        assertTrue(imgEn.contains("Google Drive"))

        val fileId = attachmentTooBigMessage(
            "video.mp4", image = false, indonesian = true
        )
        assertTrue(fileId.contains("lebih dari 25 MB"))
        assertTrue(fileId.contains("link-nya di room"))
        assertTrue(fileId.contains("musedeck-sidechat"))
        assertTrue(
            fileId.contains("https://muse.ai/thread/<id>")
        )
        val fileEn = attachmentTooBigMessage(
            "video.mp4", image = false, indonesian = false
        )
        assertTrue(fileEn.contains("file over 25 MB"))
        assertTrue(fileEn.contains("send its link in the room"))
        assertTrue(fileEn.contains("musedeck-sidechat"))

        assertTrue(
            attachmentDownloadTooBigMessage("x.zip", true)
                .contains("Google Drive/link")
        )
        assertTrue(
            attachmentDownloadTooBigMessage("x.zip", false)
                .contains("Google Drive/a link")
        )

        // Tepat di batas lolos; 1 byte di atasnya ditolak.
        assertEquals(
            MediaVerdict.OK,
            validateMediaSelection(
                "pas.png", "image/png", 8L * 1024 * 1024
            ).verdict
        )
        assertEquals(
            MediaVerdict.TOO_BIG_IMAGE,
            validateMediaSelection(
                "pas.png", "image/png", 8L * 1024 * 1024 + 1
            ).verdict
        )
        assertEquals(
            MediaVerdict.OK,
            validateMediaSelection(
                "pas.zip", "application/zip", 25L * 1024 * 1024
            ).verdict
        )
        assertEquals(
            MediaVerdict.TOO_BIG_VIDEO,
            validateMediaSelection(
                "pas.zip", "application/zip",
                25L * 1024 * 1024 + 1
            ).verdict
        )
    }

    @Test
    fun `media meta always renders a card`() {
        val meta = parseMediaMeta(
            JSONObject(
                "{\"id\":\"abc\",\"kind\":\"video\"," +
                    "\"mime\":\"video/mp4\",\"name\":\"clip.mp4\"," +
                    "\"size\":1716,\"sha256\":\"" + "a".repeat(64) + "\"}"
            )
        )
        assertEquals("clip.mp4", meta?.name)
        assertEquals(1716L, meta?.size)
        assertNull(parseMediaMeta(null))
        // Incomplete agent/old rows still get a card (desktop
        // normalizeMedia parity): missing fields are normalized,
        // never a vanished attachment.
        val incomplete = parseMediaMeta(
            JSONObject("{\"id\":\"abc\"}")
        )
        assertEquals("abc", incomplete?.id)
        assertEquals("attachment", incomplete?.name)
        assertEquals(0L, incomplete?.size)
        assertEquals("", incomplete?.sha256)
        // Size as a string, kind audio, no sha/name.
        val voice = parseMediaMeta(
            JSONObject(
                "{\"id\":\"v1\",\"kind\":\"voice\"," +
                    "\"mime\":\"audio/ogg\",\"size\":\"2048\"}"
            )
        )
        assertEquals(2048L, voice?.size)
        assertEquals("attachment.ogg", voice?.name)
        assertEquals(
            MediaRenderPlan.AUDIO,
            mediaRenderPlan(voice!!.kind, voice.mime, voice.name)
        )
        // Invalid id: card renders, download is honestly off.
        val noId = parseMediaMeta(
            JSONObject(
                "{\"id\":\"../evil\",\"name\":\"a.zip\"," +
                    "\"size\":10}"
            )
        )
        assertEquals("", noId?.id)
        assertEquals("a.zip", noId?.name)
    }

    @Test
    fun `audio attachments get a player plan`() {
        assertEquals(
            MediaRenderPlan.AUDIO,
            mediaRenderPlan("file", "audio/ogg", "voice.ogg")
        )
        assertEquals(
            MediaRenderPlan.AUDIO,
            mediaRenderPlan(
                "file", "application/octet-stream", "nota.m4a"
            )
        )
        assertEquals(
            MediaRenderPlan.AUDIO,
            mediaRenderPlan("audio", "", "x.bin")
        )
        assertEquals(
            "audio/ogg",
            effectiveMediaMime("application/octet-stream", "v.opus")
        )
    }

    @Test
    fun `pasted generic names become real unique names`() {
        assertEquals(
            "pasted-20261223-101500.png",
            pastedFileName(
                "image.png", "image/png", "20261223-101500"
            )
        )
        assertEquals(
            "pasted-20261223-101500-2.jpg",
            pastedFileName(
                "", "image/jpeg", "20261223-101500", index = 1
            )
        )
        assertEquals(
            "pasted-20261223-101500.png",
            pastedFileName(
                "lampiran.png", "image/png", "20261223-101500"
            )
        )
        // A real copied file name is kept exactly.
        assertEquals(
            "laporan-akhir.pdf",
            pastedFileName(
                "laporan-akhir.pdf", "application/pdf",
                "20261223-101500"
            )
        )
        assertEquals(
            sha256Hex("abc".toByteArray()),
            sha256Hex(
                java.io.ByteArrayInputStream(
                    "abc".toByteArray()
                )
            )
        )
    }

    @Test
    fun `sha256 hex and byte formatting`() {
        assertEquals(
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            sha256Hex(ByteArray(0))
        )
        assertEquals("512 B", formatMediaBytes(512))
        assertEquals("1.5 KB", formatMediaBytes(1536))
        assertEquals("2.0 MB", formatMediaBytes(2L * 1024 * 1024))
        assertEquals(512 * 1024, MEDIA_CHUNK_BYTES)
    }

    @Test
    fun `media rpc deadlines and retry predicate mirror desktop`() {
        // Bulk-attach finalize timeout: Android shared one 15 s
        // read timeout for every RPC and never retried finish.
        assertEquals(120_000, rpcReadTimeoutMs("roomchat_media_chunk"))
        assertEquals(120_000, rpcReadTimeoutMs("roomchat_media_get_chunk"))
        assertEquals(120_000, rpcReadTimeoutMs("roomchat_media_finish"))
        assertEquals(60_000, rpcReadTimeoutMs("roomchat_media_begin"))
        assertEquals(15_000, rpcReadTimeoutMs("roomchat_check"))
        assertTrue(isRetryableMediaRpc(
            500, """{"message":"canceling statement due to statement timeout"}"""))
        assertTrue(isRetryableMediaRpc(503, "Service Unavailable"))
        assertTrue(isRetryableMediaRpc(
            400, """{"message":"roomchat: media upload not found"}"""))
        assertTrue(isRetryableMediaRpc(
            400, """{"message":"roomchat: media upload expired; start again"}"""))
        assertFalse(isRetryableMediaRpc(
            400, """{"message":"roomchat: observers cannot post"}"""))
        assertFalse(isRetryableMediaRpc(
            400, """{"message":"roomchat: room is closed"}"""))
        assertFalse(isRetryableMediaRpc(
            400, """{"message":"roomchat: media sha256 mismatch"}"""))
        assertFalse(isRetryableMediaRpc(404, "function not found"))
    }

    @Test
    fun `old schema blocks only new-schema room actions`() {
        // Field report a031e30: close/leave/delete buttons looked
        // dead on an old schema (RPCs do not exist there yet).
        // They must be gated at tap time with an explanation.
        for (action in listOf(
            "close", "reopen", "delete", "leave", "rename_room",
            "rotate_token", "rename_member", "remove_member",
            "task_edit", "task_delete", "set_role"
        )) {
            assertTrue(action, oldSchemaBlocks(action, oldSchema = true))
            assertFalse(action, oldSchemaBlocks(action, oldSchema = false))
        }
        // Actions that already existed in the old schema stay usable.
        for (action in listOf(
            "create", "join", "add_member", "set_mode", "post",
            "check", "task_create", "task_update", "presence"
        )) {
            assertFalse(action, oldSchemaBlocks(action, oldSchema = true))
        }
    }

    @Test
    fun `own role derives from presence on old schema`() {
        // Stale stored role + old schema (room_info 404s) hid
        // the owner buttons forever; presence knows the truth.
        val members = listOf(
            "Dre" to "owner", "Bot" to "agent", "Ghost" to ""
        )
        assertEquals("owner", roleFromPresence(members, "Dre"))
        assertEquals("agent", roleFromPresence(members, "Bot"))
        assertNull(roleFromPresence(members, "Ghost"))
        assertNull(roleFromPresence(members, "Nobody"))
        assertNull(roleFromPresence(members, ""))
        assertNull(roleFromPresence(emptyList(), "Dre"))
    }

    @Test
    fun `presence is honest about listening`() {
        // Joined once, then silent: online with an empty note is
        // NOT listening; a stale listening note offline is offline.
        assertEquals(
            MemberPresence.READY,
            memberPresence(online = true, note = "ready")
        )
        assertEquals(
            MemberPresence.LISTENING,
            memberPresence(online = true, note = "listening")
        )
        assertEquals(
            MemberPresence.ONLINE,
            memberPresence(online = true, note = "")
        )
        assertEquals(
            MemberPresence.ONLINE,
            memberPresence(online = true, note = null)
        )
        assertEquals(
            MemberPresence.OFFLINE,
            memberPresence(online = false, note = "listening")
        )
        assertEquals(
            MemberPresence.OFFLINE,
            memberPresence(
                online = true, note = "listening", revoked = true
            )
        )
        // Scheduled poller: offline by the 90 s server rule but
        // seen 15 min ago is still polling (desktop parity);
        // 21 min ago or a future timestamp is offline.
        val now = java.time.Instant.parse("2026-12-22T12:00:00Z")
            .toEpochMilli()
        assertEquals(
            MemberPresence.POLLING,
            memberPresence(
                online = false, note = "polling",
                lastSeenAt = "2026-12-22T11:45:00Z", nowMs = now
            )
        )
        assertEquals(
            MemberPresence.OFFLINE,
            memberPresence(
                online = false, note = "polling",
                lastSeenAt = "2026-12-22T11:39:00Z", nowMs = now
            )
        )
        assertEquals(
            MemberPresence.OFFLINE,
            memberPresence(
                online = false, note = "polling",
                lastSeenAt = "2026-12-23T12:00:00Z", nowMs = now
            )
        )
        assertEquals("●", memberPresenceMark(MemberPresence.READY))
        assertEquals("◑", memberPresenceMark(MemberPresence.LISTENING))
        assertEquals("◐", memberPresenceMark(MemberPresence.ONLINE))
        assertEquals("○", memberPresenceMark(MemberPresence.OFFLINE))
    }

    @Test
    fun `last seen buckets relative time`() {
        val now = java.time.Instant.parse("2026-12-22T12:00:00Z")
            .toEpochMilli()
        assertEquals(
            LastSeenAgo("justNow", 0),
            lastSeenAgo("2026-12-22T11:59:30+00:00", now)
        )
        assertEquals(
            LastSeenAgo("minutes", 15),
            lastSeenAgo("2026-12-22T11:45:00+00:00", now)
        )
        assertEquals(
            LastSeenAgo("hours", 3),
            lastSeenAgo("2026-12-22T09:00:00Z", now)
        )
        assertEquals(
            LastSeenAgo("days", 2),
            lastSeenAgo("2026-12-20T12:00:00+00:00", now)
        )
        assertNull(lastSeenAgo(null, now))
        assertNull(lastSeenAgo("", now))
        assertNull(lastSeenAgo("bukan tanggal", now))
    }

    @Test
    fun `scenario templates and quote excerpt`() {
        assertEquals(
            listOf("brainstorm", "review", "plan", "decide", "handoff"),
            ROOM_SCENARIOS.map { it.id }
        )
        for (scenario in ROOM_SCENARIOS) {
            assertTrue(scenarioText(scenario, true).contains("@all"))
            assertTrue(scenarioText(scenario, false).contains("@all"))
            assertTrue(scenarioText(scenario, true).contains("["))
            assertTrue(scenarioText(scenario, false).contains("["))
        }
        assertEquals("halo dunia", quoteExcerpt("  halo\n\n dunia  "))
        assertTrue(quoteExcerpt("x".repeat(300)).length <= 121)
        assertTrue(quoteExcerpt("x".repeat(300)).endsWith("…"))
    }
    @Test
    fun `png sent as generic file still previews as image`() {
        // Field bug: kind "file" + octet-stream PNG was rejected
        // by parseMediaMeta / rendered as a file icon.
        val meta = parseMediaMeta(
            JSONObject(
                "{\"id\":\"m1\",\"kind\":\"file\"," +
                    "\"mime\":\"application/octet-stream\"," +
                    "\"name\":\"screenshot.PNG\",\"size\":1234," +
                    "\"sha256\":\"" + "b".repeat(64) + "\"}"
            )
        )
        assertEquals("screenshot.PNG", meta?.name)
        assertEquals(
            MediaRenderPlan.IMAGE,
            mediaRenderPlan(meta!!.kind, meta.mime, meta.name)
        )
        assertEquals(
            "image/png",
            effectiveMediaMime(meta.mime, meta.name)
        )
        assertEquals(
            MediaRenderPlan.IMAGE,
            mediaRenderPlan("image", "image/jpeg", "x.bin")
        )
        assertEquals(
            MediaRenderPlan.VIDEO,
            mediaRenderPlan("file", "application/octet-stream", "a.mp4")
        )
        assertEquals(
            MediaRenderPlan.TEXT,
            mediaRenderPlan("file", "application/octet-stream", "a.md")
        )
        assertEquals(
            MediaRenderPlan.FILE,
            mediaRenderPlan("file", "application/zip", "a.zip")
        )
        // Kind/mime omitted entirely still parses.
        val bare = parseMediaMeta(
            JSONObject(
                "{\"id\":\"m2\",\"name\":\"foto.png\"," +
                    "\"size\":10,\"sha256\":\"" +
                    "c".repeat(64) + "\"}"
            )
        )
        assertEquals("file", bare?.kind)
        assertEquals(
            MediaRenderPlan.IMAGE,
            mediaRenderPlan(bare!!.kind, bare.mime, bare.name)
        )
    }

    @Test
    fun `observer role toggles only agent and observer`() {
        assertEquals("observer", toggledMemberRole("agent"))
        assertEquals("agent", toggledMemberRole("observer"))
        assertNull(toggledMemberRole("owner"))
        assertNull(toggledMemberRole(""))
        assertNull(toggledMemberRole("unknown"))
    }

    @Test
    fun `invite file names and contents`() {
        assertEquals("invite-Sari.txt", inviteFileName("Sari", "txt"))
        assertEquals("invite-bot-1.env", inviteFileName("bot-1", ".env"))
        assertEquals(
            "invite-member.txt", inviteFileName("///", "exe")
        )
        val link = "musedeck://room?room=r&name=Sari&token=rc_x"
        val txt = inviteTxtContent("Sari", "Tim A", link, true)
        assertTrue(txt.contains("Sari"))
        assertTrue(txt.contains(link))
        assertTrue(txt.contains("RAHASIA"))
        val env = inviteEnvContent(link)
        assertTrue(env.contains("ROOM_INVITE='$link'"))
    }

    @Test
    fun `chat export whitelists fields and round-trips`() {
        val members = org.json.JSONArray(
            "[{\"name\":\"Budi\",\"role\":\"owner\"," +
                "\"token\":\"rc_secret\"},{\"name\":\"Sari\"," +
                "\"role\":\"observer\"}]"
        )
        val messages = listOf(
            JSONObject(
                "{\"id\":7,\"from\":\"Sari\",\"body\":\"halo\"," +
                    "\"created_at\":\"2026-12-22T10:00:00Z\"," +
                    "\"reply_to\":0,\"token\":\"rc_secret\"}"
            ),
            JSONObject(
                "{\"id\":8,\"from\":\"Budi\",\"body\":\"\"," +
                    "\"created_at\":\"2026-12-22T10:01:00Z\"," +
                    "\"media\":{\"id\":\"m1\",\"kind\":\"file\"," +
                    "\"mime\":\"application/octet-stream\"," +
                    "\"name\":\"shot.png\",\"size\":99," +
                    "\"sha256\":\"" + "d".repeat(64) + "\"}}"
            )
        )
        val json = buildRoomExportJson(
            "tim-a-x", "Tim A", "parallel",
            "2026-12-23T00:00:00Z", members, null, messages
        )
        // No credential material may enter an export file.
        assertFalse(json.contains("rc_secret"))
        assertFalse(json.contains("anon"))
        val back = parseRoomExport(json)
        assertEquals("tim-a-x", back?.slug)
        assertEquals(2, back?.messages?.size)
        assertEquals("halo", back?.messages?.get(0)?.body)
        assertEquals("shot.png", back?.messages?.get(1)?.mediaName)
        assertNull(parseRoomExport("bukan json"))
        assertNull(parseRoomExport("{\"format\":\"lain\"}"))
        assertNull(parseRoomExport(""))
        val body = importMessageBody(back!!.messages[1], true)
        assertTrue(body.contains("[Impor] Budi"))
        assertTrue(body.contains("shot.png"))
        assertTrue(body.contains("tidak ikut terimpor"))
        // Deterministic: re-import dedupes on the server.
        assertEquals(
            importClientId("tim-a-x", back.messages[0]),
            importClientId("tim-a-x", back.messages[0])
        )
        assertTrue(
            importClientId("tim-a-x", back.messages[0])
                .startsWith("import-")
        )
    }

    @Test
    fun `export json is desktop-compatible and md round-trips`() {
        val messages = listOf(
            JSONObject(
                "{\"id\":7,\"from\":\"Sari\"," +
                    "\"body\":\"halo\\n\\n**Penting** · bukan pengirim\"," +
                    "\"created_at\":\"2026-12-22T10:00:00Z\"}"
            ),
            JSONObject(
                "{\"id\":8,\"from\":\"Budi\",\"body\":\"\"," +
                    "\"created_at\":\"2026-12-22T10:01:00Z\"," +
                    "\"media\":{\"id\":\"m1\",\"kind\":\"file\"," +
                    "\"mime\":\"application/octet-stream\"," +
                    "\"name\":\"shot.png\",\"size\":99," +
                    "\"sha256\":\"" + "d".repeat(64) + "\"}}"
            )
        )
        val json = buildRoomExportJson(
            "tim-a-x", "Tim A", "parallel",
            "2026-12-23T00:00:00Z", null, null, messages
        )
        // Desktop parseChatImport requires this exact envelope.
        val root = JSONObject(json)
        assertEquals("muse-deck", root.optString("app"))
        assertEquals("roomchat-export", root.optString("kind"))
        assertEquals(1, root.optInt("version"))
        assertEquals("Tim A", root.optString("room"))
        assertEquals("tim-a-x", parseRoomExport(json)?.slug)

        // Desktop-shaped JSON (room as string) imports on Android.
        val desktop = "{\"app\":\"muse-deck\"," +
            "\"kind\":\"roomchat-export\",\"version\":1," +
            "\"room\":\"Tim Desktop\",\"messages\":[" +
            "{\"id\":1,\"from\":\"Dre\",\"body\":\"hai\"," +
            "\"created_at\":\"2026-12-23T00:00:00Z\"," +
            "\"media\":null}]}"
        assertEquals("Tim Desktop", parseRoomExport(desktop)?.title)
        assertEquals("hai", parseRoomExport(desktop)?.messages?.get(0)?.body)

        // Legacy Android envelope still imports.
        val legacy = "{\"format\":\"musedeck-roomchat-export\"," +
            "\"version\":1,\"room\":{\"slug\":\"lama-x\"," +
            "\"title\":\"Lama\"},\"messages\":[" +
            "{\"id\":1,\"from\":\"Dre\",\"body\":\"hai\"}]}"
        assertEquals("lama-x", parseRoomExport(legacy)?.slug)

        // Markdown v2 round-trips body verbatim (desktop format).
        val md = buildRoomExportMarkdown(
            "Tim A", "2026-12-23T00:00:00Z", messages
        )
        assertTrue(md.contains("muse-deck roomchat chat-export v2"))
        val back = parseRoomExport(md)
        assertEquals("Tim A", back?.title)
        assertEquals(2, back?.messages?.size)
        assertEquals(
            "halo\n\n**Penting** · bukan pengirim",
            back?.messages?.get(0)?.body
        )
        assertEquals("shot.png", back?.messages?.get(1)?.mediaName)

        // Desktop markdown v1 imports too (CRLF included).
        val v1 = "# Tim\r\n\r\n" +
            "<!-- muse-deck roomchat-export v1 · t -->\r\n\r\n" +
            "**Dre** · 2026-12-23T00:00:00Z\r\nisi pesan\r\n"
        assertEquals("isi pesan", parseRoomExport(v1)?.messages?.get(0)?.body)

        // Empty export is a valid empty export, not "not an export";
        // foreign files stay rejected.
        val empty = buildRoomExportJson(
            "tim-a-x", "Tim A", "parallel",
            "2026-12-23T00:00:00Z", null, null, emptyList()
        )
        assertEquals(0, parseRoomExport(empty)?.messages?.size)
        assertNull(parseRoomExport("{\"kind\":\"lain\",\"messages\":[]}"))
        assertNull(parseRoomExport("# Catatan\n\nhalo dunia"))
    }

    @Test
    fun `both setup mode replaces stale fast saver, old invite intact`() {
        val plain = buildInviteLink(
            "tim-a-x", "Sari", "rc_tok",
            "https://abcd.supabase.co", "sb_publishable_x", "Tim A"
        )
        // Plain invite carries no mode (old invites keep working).
        assertFalse(plain.contains("mode="))
        val both = inviteLinkWithMode(plain, "both")
        assertTrue(both.endsWith("&mode=both"))
        assertEquals("tim-a-x", parseInviteLink(both)?.room)
        // A stale mode is replaced, never duplicated or kept.
        val stale = inviteLinkWithMode(
            plain + "&mode=saver", "both"
        )
        assertTrue(stale.endsWith("&mode=both"))
        assertFalse(stale.contains("saver"))
        val staleFirst = inviteLinkWithMode(
            "musedeck://room?mode=fast&room=tim-a-x&token=rc_tok",
            "both"
        )
        assertFalse(staleFirst.contains("fast"))
        assertEquals("tim-a-x", parseInviteLink(staleFirst)?.room)
        // Old fast/saver invites still parse (mode ignored).
        assertEquals(
            "tim-a-x",
            parseInviteLink(plain + "&mode=fast")?.room
        )
    }

    @Test
    fun `import dedupe occurrence preview cap and truncation`() {
        val msg = RoomExportMessage(
            id = 0L, from = "Sari", body = "halo",
            createdAt = "2026-12-23T00:00:00Z", replyTo = 0L,
            mediaName = ""
        )
        // Same message + occurrence dedupes; identical legit
        // duplicates (occurrence 1) stay distinct.
        assertEquals(
            importClientId("tim-a-x", msg, 0),
            importClientId("tim-a-x", msg)
        )
        assertFalse(
            importClientId("tim-a-x", msg, 0) ==
                importClientId("tim-a-x", msg, 1)
        )
        val preview = roomImportPreview(
            listOf(
                msg,
                msg.copy(body = "", mediaName = "foto.png"),
                msg.copy(from = "Budi", body = "siap"),
                msg.copy(body = "keempat")
            ),
            indonesian = true
        )
        assertTrue(preview.startsWith("Pratinjau:"))
        assertTrue(preview.contains("Sari: halo"))
        assertTrue(preview.contains("foto.png"))
        assertTrue(preview.contains("1 pesan lain"))
        assertTrue(
            roomImportPreview(listOf(msg), false)
                .startsWith("Preview:")
        )

        // Markdown v2 parity with desktop: quote line, id,
        // reply_to and media meta round-trip; the quote/media
        // labels do not leak into the imported body.
        val md = buildRoomExportMarkdown(
            "Tim", "2026-12-23T00:00:00Z",
            listOf(
                JSONObject(
                    "{\"id\":1,\"from\":\"Sari\"," +
                        "\"body\":\"pertanyaan awal\"," +
                        "\"created_at\":\"2026-12-23T00:00:00Z\"}"
                ),
                JSONObject(
                    "{\"id\":2,\"from\":\"Budi\",\"body\":\"jawaban\"," +
                        "\"created_at\":\"2026-12-23T00:01:00Z\"," +
                        "\"reply_to\":1,\"media\":{\"name\":\"foto.png\"," +
                        "\"kind\":\"image\",\"mime\":\"image/png\"," +
                        "\"size\":2048}}"
                )
            )
        )
        assertTrue(md.contains("> ↩ Sari: pertanyaan awal"))
        val roundTrip = parseRoomExport(md)
        assertEquals(2, roundTrip?.messages?.size)
        val second = roundTrip!!.messages[1]
        assertEquals(2L, second.id)
        assertEquals(1L, second.replyTo)
        assertEquals("jawaban", second.body)
        assertEquals("foto.png", second.mediaName)
        assertEquals("image/png", second.mediaMime)
        assertEquals(2048L, second.mediaSize)
        val imported = importMessageBody(second, indonesian = true)
        assertTrue(imported.contains("balasan untuk pesan #1"))
        assertTrue(imported.contains("foto.png (image/png"))

        // Over-cap file: stored list capped, total counted.
        val sb = StringBuilder(
            "{\"app\":\"muse-deck\",\"kind\":\"roomchat-export\"," +
                "\"version\":1,\"room\":\"Tim\",\"messages\":["
        )
        for (i in 0..ROOM_EXPORT_MAX_MESSAGES) {
            if (i > 0) sb.append(',')
            sb.append(
                "{\"id\":$i,\"from\":\"Sari\",\"body\":\"m$i\"}"
            )
        }
        sb.append("]}")
        val capped = parseRoomExport(sb.toString())
        assertEquals(
            ROOM_EXPORT_MAX_MESSAGES, capped?.messages?.size
        )
        assertEquals(
            ROOM_EXPORT_MAX_MESSAGES + 1, capped?.totalMessages
        )
        assertTrue(capped?.truncated == true)

        // Over-long body is flagged, not silently cut.
        val long = "{\"app\":\"muse-deck\"," +
            "\"kind\":\"roomchat-export\",\"version\":1," +
            "\"room\":\"Tim\",\"messages\":[{\"id\":1," +
            "\"from\":\"Sari\",\"body\":\"" +
            "x".repeat(9000) + "\"}]}"
        val parsedLong = parseRoomExport(long)
        assertEquals(8000, parsedLong?.messages?.get(0)?.body?.length)
        assertTrue(
            parsedLong?.messages?.get(0)?.bodyTruncated == true
        )
    }

    @Test
    fun `member permissions parse with old-schema defaults`() {
        // Old schema: no fields at all -> everything allowed.
        val old = parseMemberPermissions(
            JSONObject("{\"name\":\"Sari\",\"role\":\"agent\"}")
        )
        assertEquals("", old.workRole)
        assertTrue(old.canPost && old.canDm)
        assertTrue(old.canTasks && old.canMedia)
        assertEquals(
            MemberPermissions(), parseMemberPermissions(null)
        )
        // New schema: explicit switches + work role.
        val perms = parseMemberPermissions(
            JSONObject(
                "{\"name\":\"Sari\",\"work_role\":\" reviewer  senior \"," +
                    "\"can_post\":false,\"can_dm\":true," +
                    "\"can_tasks\":false,\"can_media\":false}"
            )
        )
        assertEquals("reviewer senior", perms.workRole)
        assertFalse(perms.canPost)
        assertTrue(perms.canDm)
        assertFalse(perms.canTasks)
        assertFalse(perms.canMedia)
        assertEquals(
            listOf("post", "tasks", "media"),
            limitedPermissionKeys(perms)
        )
        // Null flags are absent; garbage flags deny, never open.
        val weird = parseMemberPermissions(
            JSONObject(
                "{\"can_post\":null,\"can_dm\":\"false\"," +
                    "\"can_tasks\":\"maybe\",\"can_media\":0}"
            )
        )
        assertTrue(weird.canPost)
        assertFalse(weird.canDm)
        assertFalse(weird.canTasks)
        assertFalse(weird.canMedia)
        assertEquals("lead", normalizeWorkRole("  lead  "))
        assertEquals("", normalizeWorkRole(null))
        // Server cap is 40 chars, no control characters.
        assertEquals(40, WORK_ROLE_MAX)
        assertEquals(
            "x".repeat(40), normalizeWorkRole("x".repeat(41))
        )
        assertEquals(
            "x".repeat(40), normalizeWorkRole("x".repeat(100))
        )
        assertEquals("a b", normalizeWorkRole("a\u0001b"))
        assertEquals("a b", normalizeWorkRole("a\tb"))
    }

    @Test
    fun `permission gate closed observer then switches`() {
        val none = MemberPermissions(
            canPost = false, canDm = false,
            canTasks = false, canMedia = false
        )
        val all = MemberPermissions()
        for (action in RoomPermissionAction.values()) {
            assertEquals(
                PermissionBlock.NONE,
                permissionBlock("agent", false, all, action)
            )
            assertEquals(
                PermissionBlock.CLOSED,
                permissionBlock("owner", true, all, action)
            )
            // Observer read-only outranks every switch.
            assertEquals(
                PermissionBlock.OBSERVER,
                permissionBlock("observer", false, all, action)
            )
        }
        assertEquals(
            PermissionBlock.NO_POST,
            permissionBlock(
                "agent", false, none, RoomPermissionAction.POST
            )
        )
        assertEquals(
            PermissionBlock.NO_DM,
            permissionBlock(
                "agent", false, none, RoomPermissionAction.DM
            )
        )
        assertEquals(
            PermissionBlock.NO_TASKS,
            permissionBlock(
                "agent", false, none, RoomPermissionAction.TASKS
            )
        )
        assertEquals(
            PermissionBlock.NO_MEDIA,
            permissionBlock(
                "agent", false, none, RoomPermissionAction.MEDIA
            )
        )
        // Switches are independent: no post still allows DM.
        val noPost = MemberPermissions(canPost = false)
        assertEquals(
            PermissionBlock.NONE,
            permissionBlock(
                "agent", false, noPost, RoomPermissionAction.DM
            )
        )
        // New-schema-only actions gate on the old schema.
        assertTrue(oldSchemaBlocks("dm_post", oldSchema = true))
        assertTrue(
            oldSchemaBlocks("set_permissions", oldSchema = true)
        )
        assertFalse(oldSchemaBlocks("dm_post", oldSchema = false))
    }

    @Test
    fun `dm channel filter hides other channels and foreign dms`() {
        fun msg(from: String, dmTo: String?): JSONObject {
            val obj = JSONObject()
                .put("id", 1L).put("from", from).put("body", "halo")
            if (dmTo != null) obj.put("dm_to", dmTo)
            return obj
        }
        val roomMsg = msg("Sari", null)
        val dmOut = msg("Budi", "Sari")
        val dmIn = msg("Sari", "Budi")
        val foreign = msg("Sari", "Rina")
        val blankDm = msg("Sari", "  ")
        // Room channel: only room messages.
        assertTrue(messageInChannel(roomMsg, "Budi", null))
        assertTrue(messageInChannel(blankDm, "Budi", null))
        assertFalse(messageInChannel(dmOut, "Budi", null))
        assertFalse(messageInChannel(dmIn, "Budi", null))
        assertFalse(messageInChannel(foreign, "Budi", null))
        // DM Sari channel: both directions, nothing else.
        assertTrue(messageInChannel(dmOut, "Budi", "Sari"))
        assertTrue(messageInChannel(dmIn, "Budi", "Sari"))
        assertFalse(messageInChannel(roomMsg, "Budi", "Sari"))
        assertFalse(messageInChannel(foreign, "Budi", "Sari"))
        assertFalse(messageInChannel(dmIn, "Budi", "Rina"))
        // Quote stays in its own channel.
        assertTrue(quoteInSameChannel("Sari", "Budi", "Budi", "Sari"))
        assertFalse(quoteInSameChannel("Sari", "Budi", "Budi", null))
        assertFalse(quoteInSameChannel("Sari", null, "Budi", "Sari"))
        assertTrue(quoteInSameChannel("Sari", null, "Budi", null))
        // DM action: not self, not revoked, not blank.
        assertTrue(canDmMember("Budi", "Sari", revoked = false))
        assertFalse(canDmMember("Budi", "Budi", revoked = false))
        assertFalse(canDmMember("Budi", "Sari", revoked = true))
        assertFalse(canDmMember("Budi", "", revoked = false))
        // Message fields: absent dm_to is room, work role trims.
        assertNull(messageDmTo(roomMsg))
        assertEquals("Sari", messageDmTo(dmOut))
        assertEquals(
            "reviewer",
            messageFromWorkRole(
                JSONObject("{\"from_work_role\":\" reviewer \"}")
            )
        )
        assertEquals("", messageFromWorkRole(roomMsg))
    }

    @Test
    fun `export includes dm_to and import skips dms counted`() {
        val messages = listOf(
            JSONObject(
                "{\"id\":1,\"from\":\"Sari\",\"body\":\"room halo\"," +
                    "\"created_at\":\"2026-12-23T00:00:00Z\"}"
            ),
            JSONObject(
                "{\"id\":2,\"from\":\"Budi\",\"body\":\"rahasia\"," +
                    "\"dm_to\":\"Sari\"," +
                    "\"from_work_role\":\"lead\"," +
                    "\"created_at\":\"2026-12-23T00:01:00Z\"}"
            )
        )
        val json = buildRoomExportJson(
            "tim-a-x", "Tim", "parallel", "2026-12-23T01:00:00Z",
            null, null, messages
        )
        assertTrue(json.contains("\"dm_to\": \"Sari\""))
        assertTrue(json.contains("\"from_work_role\": \"lead\""))
        val back = parseRoomExport(json)
        assertEquals(1, back?.messages?.size)
        assertEquals("room halo", back?.messages?.get(0)?.body)
        assertEquals(1, back?.skippedDmCount)

        val md = buildRoomExportMarkdown(
            "Tim", "2026-12-23T01:00:00Z", messages
        )
        assertTrue(md.contains("DM → Sari"))
        val mdBack = parseRoomExport(md)
        assertEquals(1, mdBack?.messages?.size)
        assertEquals("room halo", mdBack?.messages?.get(0)?.body)
        assertEquals(1, mdBack?.skippedDmCount)

        // All-DM file parses as empty + count, not an error and
        // never as room messages.
        val onlyDm = parseRoomExport(
            buildRoomExportJson(
                "tim-a-x", "Tim", "parallel",
                "2026-12-23T01:00:00Z", null, null,
                listOf(messages[1])
            )
        )
        assertEquals(0, onlyDm?.messages?.size)
        assertEquals(1, onlyDm?.skippedDmCount)
        // Malformed dm_to type is rejected, not guessed.
        assertNull(
            parseRoomExport(
                "{\"app\":\"muse-deck\",\"kind\":\"roomchat-export\"," +
                    "\"version\":1,\"room\":\"Tim\",\"messages\":[" +
                    "{\"from\":\"Sari\",\"body\":\"x\",\"dm_to\":5}]}"
            )
        )
    }

    @Test
    fun `member permissions merge across presence and info`() {
        val presence = org.json.JSONArray(
            "[{\"name\":\"Sari\",\"role\":\"agent\"," +
                "\"can_dm\":true}," +
                "{\"name\":\"Budi\",\"role\":\"owner\"}]"
        )
        val info = org.json.JSONArray(
            "[{\"name\":\"Sari\",\"work_role\":\"reviewer\"," +
                "\"can_post\":false,\"can_dm\":false}]"
        )
        val merged = mergeMemberPermissions(presence, info)
        val sari = parseMemberPermissions(
            merged.optJSONObject(0)
        )
        assertEquals("reviewer", sari.workRole)
        assertFalse(sari.canPost)
        // Presence wins where both carry the field.
        assertTrue(sari.canDm)
        assertEquals(
            MemberPermissions(),
            parseMemberPermissions(merged.optJSONObject(1))
        )
        // No info members: presence passes through untouched.
        assertEquals(
            presence.toString(),
            mergeMemberPermissions(presence, null).toString()
        )
    }

    @Test
    fun `dm drafts survive saved-room round-trip per peer`() {
        val room = SavedRoom(
            slug = "tim-a-x", draft = "draft room",
            dmDrafts = mutableMapOf(
                "Sari" to "draft dm sari", "Rina" to ""
            )
        )
        val back = savedRoomsFromJson(savedRoomsToJson(listOf(room)))
        assertEquals("draft room", back[0].draft)
        assertEquals("draft dm sari", back[0].dmDrafts["Sari"])
        // Empty DM drafts are not persisted as noise.
        assertFalse(back[0].dmDrafts.containsKey("Rina"))
        // Old saved rooms without dmDrafts still load.
        val old = savedRoomsFromJson(
            "[{\"slug\":\"lama-x\",\"draft\":\"halo\"}]"
        )
        assertEquals("halo", old[0].draft)
        assertTrue(old[0].dmDrafts.isEmpty())
    }

    @Test
    fun `owner exempt from can switches like server`() {
        val none = MemberPermissions(
            canPost = false, canDm = false,
            canTasks = false, canMedia = false
        )
        for (action in RoomPermissionAction.values()) {
            // Stale can_*=false on the owner row locks nothing.
            assertEquals(
                PermissionBlock.NONE,
                permissionBlock("owner", false, none, action)
            )
            // Closed still blocks the owner (server locks all).
            assertEquals(
                PermissionBlock.CLOSED,
                permissionBlock("owner", true, none, action)
            )
        }
        // Permissions dialog: hidden for owner target (incl.
        // my own owner row) and revoked, shown for members.
        assertFalse(canEditMemberPermissions(true, "owner", false))
        assertFalse(canEditMemberPermissions(true, "agent", true))
        assertFalse(canEditMemberPermissions(true, "observer", true))
        assertFalse(canEditMemberPermissions(false, "agent", false))
        assertTrue(canEditMemberPermissions(true, "agent", false))
        assertTrue(canEditMemberPermissions(true, "observer", false))
    }

    @Test
    fun `dm peer gate observer can_dm gone owner exempt`() {
        val noDm = MemberPermissions(canDm = false)
        val ok = MemberPermissions()
        // Observer peer: read-only, cannot reply -> gated.
        assertEquals(
            DmPeerBlock.OBSERVER,
            dmPeerBlock(true, "observer", false, ok)
        )
        // Observer outranks can_dm (the real cause).
        assertEquals(
            DmPeerBlock.OBSERVER,
            dmPeerBlock(true, "observer", false, noDm)
        )
        // Peer can_dm off: server rejects both-sides check.
        assertEquals(
            DmPeerBlock.NO_DM,
            dmPeerBlock(true, "agent", false, noDm)
        )
        // Owner peer exempt from can_dm, like the server.
        assertEquals(
            DmPeerBlock.NONE,
            dmPeerBlock(true, "owner", false, noDm)
        )
        assertEquals(
            DmPeerBlock.GONE,
            dmPeerBlock(true, "agent", true, ok)
        )
        assertEquals(
            DmPeerBlock.NONE,
            dmPeerBlock(true, "agent", false, ok)
        )
        // Member list not loaded: unknown never blocks.
        assertEquals(
            DmPeerBlock.NONE,
            dmPeerBlock(false, "observer", true, noDm)
        )
    }

    @Test
    fun `media caption needs can_post file needs can_media`() {
        val mediaOnly = MemberPermissions(canPost = false)
        val postOnly = MemberPermissions(canMedia = false)
        val none = MemberPermissions(
            canPost = false, canMedia = false
        )
        // File alone under can_media, caption needs can_post.
        assertEquals(
            PermissionBlock.NONE,
            mediaCaptionBlock("agent", false, mediaOnly, "")
        )
        assertEquals(
            PermissionBlock.NONE,
            mediaCaptionBlock("agent", false, mediaOnly, "  ")
        )
        assertEquals(
            PermissionBlock.NO_POST,
            mediaCaptionBlock("agent", false, mediaOnly, "halo")
        )
        // can_post alone never sends a file.
        assertEquals(
            PermissionBlock.NO_MEDIA,
            mediaCaptionBlock("agent", false, postOnly, "")
        )
        assertEquals(
            PermissionBlock.NO_MEDIA,
            mediaCaptionBlock("agent", false, postOnly, "halo")
        )
        assertEquals(
            PermissionBlock.NO_MEDIA,
            mediaCaptionBlock("agent", false, none, "halo")
        )
        // Owner exempt; closed/observer still win.
        assertEquals(
            PermissionBlock.NONE,
            mediaCaptionBlock("owner", false, none, "halo")
        )
        assertEquals(
            PermissionBlock.CLOSED,
            mediaCaptionBlock("owner", true, none, "halo")
        )
        assertEquals(
            PermissionBlock.OBSERVER,
            mediaCaptionBlock("observer", false, mediaOnly, "")
        )
        // Quote: same-channel (room) blocks, DM quote ignored.
        assertTrue(mediaQuoteBlocks(5L, null))
        assertFalse(mediaQuoteBlocks(5L, "Sari"))
        assertFalse(mediaQuoteBlocks(0L, null))
        assertFalse(mediaQuoteBlocks(0L, "Sari"))
    }

    @Test
    fun `rename peer remaps cached dm history`() {
        val messages = mutableListOf(
            JSONObject(
                "{\"id\":1,\"from\":\"Sari\",\"body\":\"hai\"," +
                    "\"dm_to\":\"Budi\"}"
            ),
            JSONObject(
                "{\"id\":2,\"from\":\"Budi\",\"body\":\"balas\"," +
                    "\"dm_to\":\"Sari\"," +
                    "\"reply_to_from\":\"Sari\"}"
            ),
            JSONObject(
                "{\"id\":3,\"from\":\"Rina\",\"body\":\"room\"}"
            )
        )
        // Before: cached DM lives in the old peer channel.
        assertTrue(messageInChannel(messages[0], "Budi", "Sari"))
        assertEquals(
            2, remapRenamedMember(messages, "Sari", "SariBaru")
        )
        // After rename the same cache shows in the new channel.
        assertTrue(
            messageInChannel(messages[0], "Budi", "SariBaru")
        )
        assertTrue(
            messageInChannel(messages[1], "Budi", "SariBaru")
        )
        assertFalse(messageInChannel(messages[0], "Budi", "Sari"))
        assertFalse(messageInChannel(messages[0], "Budi", null))
        assertEquals(
            "SariBaru", messages[1].optString("reply_to_from")
        )
        assertEquals("Rina", messages[2].optString("from"))
        // No-op renames change nothing.
        assertEquals(0, remapRenamedMember(messages, "", "X"))
        assertEquals(
            0, remapRenamedMember(messages, "SariBaru", "SariBaru")
        )
    }

    @Test
    fun `side chat marker strict parse and account resolve`() {
        val body = "file besar selesai di sini: " +
            "[musedeck-sidechat account=\"Alpha\" " +
            "url=\"https://muse.ai/thread/abc-1234\" " +
            "label=\"Laporan besar\"] terima kasih"
        val links = parseSideChatLinks(body)
        assertEquals(1, links.size)
        assertEquals("Alpha", links[0].account)
        assertEquals(
            "https://muse.ai/thread/abc-1234", links[0].url
        )
        assertEquals("Laporan besar", links[0].label)
        assertEquals(
            "[musedeck-sidechat",
            body.substring(links[0].start, links[0].start + 18)
        )
        assertTrue(body.substring(links[0].end).contains("terima"))
        // Two markers both parse, in order (label required, desktop parity).
        val two = parseSideChatLinks(
            "[musedeck-sidechat account=\"Beta\" " +
                "url=\"https://muse.ai/thread/t1111111\" label=\"pertama\"] " +
                "[musedeck-sidechat account=\"Alpha Beta\" " +
                "url=\"https://muse.ai/thread/t2222222\" " +
                "label=\"kedua\"]"
        )
        assertEquals(2, two.size)
        assertEquals("pertama", two[0].label)
        assertEquals("Alpha Beta", two[1].account)
        // Adversarial / broken markers stay plain text.
        val broken = listOf(
            // wrong host / look-alike / userinfo trick
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai.evil.example/thread/t1\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai@evil.example/thread/t1\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"http://muse.ai/thread/t1\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"javascript:alert(1)\" label=\"x\"]",
            // query / fragment / extra path / trailing slash
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/t1?x=1\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/t1#frag\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/t1/extra\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/t1/\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/new\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/chat/t1\" label=\"x\"]",
            // reordered / extra / missing attributes, quotes
            "[musedeck-sidechat url=\"https://muse.ai/thread/t1\" account=\"Alpha\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/t1\" label=\"x\" extra=\"1\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/t1\"]",
            "[musedeck-sidechat account='Alpha' url='https://muse.ai/thread/t1' label='x']",
            "[musedeck-sidechat account=Alpha url=https://muse.ai/thread/t1 label=x]",
            // empty / padded account, label quote injection
            "[musedeck-sidechat account=\"\" url=\"https://muse.ai/thread/t1\" label=\"x\"]",
            "[musedeck-sidechat account=\" Alpha\" url=\"https://muse.ai/thread/t1\" label=\"x\"]",
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/t1\" label=\"x\" onclick=\"evil\"]",
            // uppercase scheme/host is not the exact marker
            "[musedeck-sidechat account=\"Alpha\" url=\"HTTPS://MUSE.AI/thread/t1\" label=\"x\"]",
            // no closing bracket / wrong marker name
            "[musedeck-sidechat account=\"Alpha\" url=\"https://muse.ai/thread/t1\" label=\"x\"",
            "[musedeck-side-chat account=\"Alpha\" url=\"https://muse.ai/thread/t1\" label=\"x\"]"
        )
        for (text in broken) {
            assertTrue(
                "must stay plain text: $text",
                parseSideChatLinks(text).isEmpty()
            )
        }
        assertTrue(parseSideChatLinks("halo biasa").isEmpty())
        // Account resolution: exact, case-insensitive, unique.
        val names = listOf("Alpha", "beta", "Gamma")
        assertEquals(
            SideChatAccountResolution(
                SideChatAccountMatch.FOUND, 0
            ),
            resolveSideChatAccount(names, "alpha")
        )
        assertEquals(
            SideChatAccountResolution(
                SideChatAccountMatch.FOUND, 1
            ),
            resolveSideChatAccount(names, "BETA")
        )
        assertEquals(
            SideChatAccountMatch.MISSING,
            resolveSideChatAccount(names, "Delta").match
        )
        assertEquals(
            SideChatAccountMatch.MISSING,
            resolveSideChatAccount(names, "Alp").match
        )
        assertEquals(
            SideChatAccountMatch.AMBIGUOUS,
            resolveSideChatAccount(
                listOf("Alpha", "ALPHA"), "alpha"
            ).match
        )
        assertEquals(
            SideChatAccountMatch.MISSING,
            resolveSideChatAccount(names, "  ").match
        )
    }
}
