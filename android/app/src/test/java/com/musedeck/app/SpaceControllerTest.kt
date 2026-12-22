package com.musedeck.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FakeSpaceApi : SpaceApi {
    val pages = ArrayDeque<Result<List<SpaceMessage>>>()
    val afters = mutableListOf<Long>()
    var posted: SpaceMessage? = null

    override suspend fun testHealth(config: SpaceConfig): Result<String> =
        Result.success("ok")

    override suspend fun fetchMessages(
        config: SpaceConfig,
        afterId: Long
    ): Result<List<SpaceMessage>> {
        afters.add(afterId)
        return pages.removeFirstOrNull() ?: Result.success(emptyList())
    }

    override suspend fun postMessage(
        config: SpaceConfig,
        sender: String,
        text: String,
        mentions: List<String>,
        role: String
    ): Result<SpaceMessage> {
        val saved = SpaceMessage(99, sender, role, text)
        posted = saved
        return Result.success(saved)
    }

    override suspend fun deleteMessage(
        config: SpaceConfig,
        messageId: Long
    ): Result<Unit> = Result.success(Unit)

    override suspend fun clearRoom(config: SpaceConfig): Result<Unit> =
        Result.success(Unit)
}

class SpaceControllerTest {
    private val config = SpaceConfig(
        baseUrl = "https://example.workers.dev",
        roomName = "tes",
        token = "tok"
    )

    @Test
    fun `poll menambah pesan baru dan memajukan id`() = runBlocking {
        val api = FakeSpaceApi()
        api.pages.addLast(
            Result.success(
                listOf(
                    SpaceMessage(1, "Anda", "user", "hai"),
                    SpaceMessage(2, "Muse 1", "agent", "halo")
                )
            )
        )
        api.pages.addLast(
            Result.success(listOf(SpaceMessage(3, "Muse 2", "agent", "yo")))
        )
        val c = SpaceController(api)
        c.updateConfig(config)
        assertTrue(c.poll().isSuccess)
        assertEquals(2, c.messages.size)
        assertEquals(2L, c.lastMessageId)
        assertTrue(c.poll().isSuccess)
        // Poll kedua memakai id terakhir, bukan 0.
        assertEquals(listOf(0L, 2L), api.afters)
        assertEquals(3, c.messages.size)
        assertEquals(3L, c.lastMessageId)
    }

    @Test
    fun `gagal fetch menandai tidak terhubung lalu pulih`() = runBlocking {
        val api = FakeSpaceApi()
        api.pages.addLast(Result.failure(RuntimeException("jaringan putus")))
        val c = SpaceController(api)
        c.updateConfig(config)
        assertTrue(c.poll().isFailure)
        assertFalse(c.isConnected)
        assertTrue(c.status!!.contains("jaringan putus"))
        api.pages.addLast(
            Result.success(listOf(SpaceMessage(5, "Anda", "user", "x")))
        )
        assertTrue(c.poll().isSuccess)
        assertTrue(c.isConnected)
        assertNull(c.status)
    }

    @Test
    fun `kirim pesan tidak memajukan lastMessageId`() = runBlocking {
        val api = FakeSpaceApi()
        val c = SpaceController(api)
        c.updateConfig(config)
        assertTrue(c.send("tes kirim").isSuccess)
        assertEquals("user", api.posted!!.role)
        assertEquals("tes kirim", api.posted!!.text)
        // Polling berikutnya yang mengambil dan men-dedupe, bukan POST.
        assertEquals(0L, c.lastMessageId)
        assertEquals(1, c.messages.size)
    }

    @Test
    fun `pesan kosong ditolak tanpa memanggil api`() = runBlocking {
        val api = FakeSpaceApi()
        val c = SpaceController(api)
        c.updateConfig(config)
        assertTrue(c.send("   ").isFailure)
        assertNull(api.posted)
    }

    @Test
    fun `hasil fetch generasi lama dibuang saat room berganti`() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val api = object : SpaceApi {
            override suspend fun testHealth(config: SpaceConfig): Result<String> =
                Result.success("ok")

            override suspend fun fetchMessages(
                config: SpaceConfig,
                afterId: Long
            ): Result<List<SpaceMessage>> {
                gate.await()
                return Result.success(
                    listOf(SpaceMessage(7, "Anda", "user", "lama"))
                )
            }

            override suspend fun postMessage(
                config: SpaceConfig,
                sender: String,
                text: String,
                mentions: List<String>,
                role: String
            ): Result<SpaceMessage> = Result.failure(
                UnsupportedOperationException()
            )

            override suspend fun deleteMessage(
                config: SpaceConfig,
                messageId: Long
            ): Result<Unit> = Result.success(Unit)

            override suspend fun clearRoom(config: SpaceConfig): Result<Unit> =
                Result.success(Unit)
        }
        val c = SpaceController(api)
        c.updateConfig(config)
        val job = launch(Dispatchers.Default) { c.poll() }
        delay(100) // poll mulai dan tertahan di fetch
        c.updateConfig(config.copy(roomName = "room-baru"))
        gate.complete(Unit)
        job.join()
        assertTrue("hasil room lama tidak boleh masuk", c.messages.isEmpty())
        assertEquals(0L, c.lastMessageId)
    }
}
