package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomHubUiTest {

    @Test
    fun `accent index is stable and in range`() {
        assertEquals(agentAccentIndex("Alpha"), agentAccentIndex("Alpha"))
        for (name in listOf("", "a", "Beta", "bot-1", "Sari")) {
            assertTrue(agentAccentIndex(name) in AGENT_ACCENT_HEX.indices)
            assertTrue(agentAccentHex(name).startsWith("#"))
        }
    }

    @Test
    fun `mention query only at word start`() {
        assertEquals(MentionQuery(0, ""), mentionQueryAt("@", 1))
        assertEquals(MentionQuery(3, "Al"), mentionQueryAt("hi @Al", 6))
        // Email-like and finished mentions never trigger.
        assertNull(mentionQueryAt("a@b", 3))
        assertNull(mentionQueryAt("@Alpha ", 7))
        assertNull(mentionQueryAt("@@Al", 4))
        assertNull(mentionQueryAt("plain text", 5))
        // Cursor mid-token: query is what precedes the cursor.
        assertEquals(MentionQuery(0, "Al"), mentionQueryAt("@Alpha", 3))
        // Out-of-range cursor is clamped, never crashes.
        assertEquals(MentionQuery(0, "Al"), mentionQueryAt("@Al", 99))
    }

    @Test
    fun `mention candidates prefix first capped deduped`() {
        val names = listOf("Beta", "alpha", "Alpine", "alpha", "Gamma")
        assertEquals(
            listOf("alpha", "Alpine"),
            mentionCandidates(names, "al")
        )
        assertEquals(
            listOf("Beta"),
            mentionCandidates(names, "et")
        )
        assertEquals(2, mentionCandidates(names, "", cap = 2).size)
        assertEquals(
            emptyList<String>(),
            mentionCandidates(names, "zzz")
        )
    }

    @Test
    fun `apply mention preserves the rest of the draft`() {
        val (text, cursor) = applyMention(
            "hi @Al, cek ini", MentionQuery(3, "Al"), "Alpha"
        )
        assertEquals("hi @Alpha , cek ini", text)
        assertEquals(10, cursor)
    }

    @Test
    fun `unique member names dedupe against owner and each other`() {
        assertEquals(
            listOf("Sari", "sari-2", "Budi-2", ""),
            uniqueMemberNames(
                listOf("Sari", "sari", "Budi", "!!!"),
                ownerName = "Budi"
            )
        )
        assertEquals(
            listOf("Budi-Santoso"),
            uniqueMemberNames(listOf("Budi Santoso"), ownerName = "Ana")
        )
    }

    @Test
    fun `apply mention replaces whole token from mid-cursor`() {
        val (text, cursor) = applyMention(
            "@Alpha yo", MentionQuery(0, "Al"), "Alpha"
        )
        assertEquals("@Alpha yo", text)
        assertEquals(6, cursor)
    }

    @Test
    fun `main chat url shapes`() {
        assertTrue(isMainChatUrl("https://muse.ai"))
        assertTrue(isMainChatUrl("https://muse.ai/"))
        assertTrue(isMainChatUrl("https://muse.ai/thread/main"))
        assertTrue(isMainChatUrl("https://muse.ai/thread/main/"))
        assertTrue(!isMainChatUrl("https://muse.ai/thread/new"))
        assertTrue(!isMainChatUrl(
            "https://muse.ai/thread/550e8400-e29b-41d4-a716-446655440000"
        ))
        assertTrue(!isMainChatUrl("https://muse.ai/settings"))
        assertTrue(!isMainChatUrl(
            "https://muse.ai.evil.example/thread/main"
        ))
        assertTrue(!isMainChatUrl("http://muse.ai/thread/main"))
        assertTrue(!isMainChatUrl(null))
        assertTrue(!isMainChatUrl(""))
    }

    @Test
    fun `sent probe distinguishes sent not-sent unverified`() {
        val probe = composerSentProbeScript("halo")
        assertTrue(probe.contains("'not-sent'"))
        assertTrue(probe.contains("'sent'"))
        assertTrue(probe.contains("'not-verified'"))
        // Search boxes are never the composer in either script.
        assertTrue(probe.contains("search|cari"))
        assertTrue(composerInjectScript("halo")
            .contains("search|cari"))
    }

    @Test
    fun `inject script guards drafts and escapes text`() {
        val script = composerInjectScript("halo \"x\"\n</script>")
        assertTrue(script.contains("no-composer"))
        assertTrue(script.contains("has-draft"))
        assertTrue(script.contains("if(cur&&cur!=="))
        assertTrue(script.contains("\\\"x\\\""))
        assertTrue(script.contains("\\u003c/script\\u003e"))
        assertTrue(!script.contains("</script>"))
    }
}
