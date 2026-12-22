package com.musedeck.app

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakePageHost(
    var probe: String = """{"hasComposer":true,"looksLogin":false,"onMuse":true}""",
    var baseline: String = """{"assistantCount":0,"lastAssistantText":""}""",
    var submit: String = "ok",
    var replies: List<String> = emptyList()
) : SpacePageHost {
    var prepared = true
    val scripts = mutableListOf<String>()
    private var pollIndex = 0

    override suspend fun prepare(accountId: String): Boolean = prepared

    override suspend fun eval(accountId: String, script: String): String? {
        scripts.add(script)
        return when {
            script.contains("isGenerating") ->
                replies.getOrNull(pollIndex++) ?: replies.lastOrNull()
                    ?: """{"isGenerating":false,"nodeCandidate":""}"""
            script.contains("hasComposer") -> probe
            script.contains("lastAssistantText") -> baseline
            script.contains("insertText") -> submit
            else -> null
        }
    }
}

class SpaceDispatcherTest {
    private val member = SpaceMember("a1", "Muse 1", "muse-1")
    private val fast = { host: SpacePageHost ->
        SpaceDispatcher(
            host,
            pollMs = 1L,
            stabilityMs = 0L,
            maxWaitMs = 200L,
            composerTries = 12,
            retryDelayMs = 1L
        )
    }

    @Test
    fun `balasan stabil dikembalikan`() = runBlocking {
        val host = FakePageHost(
            replies = listOf(
                """{"isGenerating":true,"nodeCandidate":"Muse sedang menulis"}""",
                """{"isGenerating":false,"nodeCandidate":"Halo dari Muse"}""",
                """{"isGenerating":false,"nodeCandidate":"Halo dari Muse"}"""
            )
        )
        val outcome = fast(host).dispatch(member, "prompt")
        assertTrue(outcome is SpaceDispatcher.Outcome.Reply)
        assertEquals(
            "Halo dari Muse",
            (outcome as SpaceDispatcher.Outcome.Reply).text
        )
    }

    @Test
    fun `harus login dilaporkan jelas`() = runBlocking {
        val host = FakePageHost(
            probe = """{"hasComposer":false,"looksLogin":true,"onMuse":true}"""
        )
        val outcome = fast(host).dispatch(member, "prompt")
        assertTrue(outcome is SpaceDispatcher.Outcome.Failure)
        assertTrue(
            (outcome as SpaceDispatcher.Outcome.Failure)
                .message.contains("belum login")
        )
    }

    @Test
    fun `tanpa composer dilaporkan belum siap`() = runBlocking {
        val host = FakePageHost(
            probe = """{"hasComposer":false,"looksLogin":false,"onMuse":true}"""
        )
        val outcome = fast(host).dispatch(member, "prompt")
        assertTrue(outcome is SpaceDispatcher.Outcome.Failure)
        assertTrue(
            (outcome as SpaceDispatcher.Outcome.Failure)
                .message.contains("belum siap")
        )
    }

    @Test
    fun `gagal kirim prompt tidak menunggu balasan`() = runBlocking {
        val host = FakePageHost(submit = "no-send")
        val outcome = fast(host).dispatch(member, "prompt")
        assertTrue(outcome is SpaceDispatcher.Outcome.Failure)
        assertTrue(
            (outcome as SpaceDispatcher.Outcome.Failure)
                .message.contains("Gagal mengirim")
        )
    }

    @Test
    fun `balasan yang terus generating berakhir timeout`() = runBlocking {
        val host = FakePageHost(
            replies = listOf(
                """{"isGenerating":true,"nodeCandidate":"masih kerja"}"""
            )
        )
        val outcome = fast(host).dispatch(member, "prompt")
        assertTrue(outcome is SpaceDispatcher.Outcome.Failure)
    }

    @Test
    fun `prompt di-quote aman di dalam script`() = runBlocking {
        val host = FakePageHost()
        val tricky = "kata \"kutip\" & </script> baris\nbaru"
        fast(host).dispatch(member, tricky)
        val submit = host.scripts.first { it.contains("insertText") }
        assertTrue(submit.contains("\\\"kutip\\\""))
    }
}
