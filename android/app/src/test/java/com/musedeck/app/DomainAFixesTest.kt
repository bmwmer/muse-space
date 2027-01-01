package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Domain A regressions (2027-01-01): corrupt stored JSON
 * detection/backup key, unique update staging names, and
 * delete-active preferring an awake account.
 */
class DomainAFixesTest {

    @Test
    fun `json array rusak terdeteksi, array sah tidak`() {
        assertFalse(isCorruptJsonArray("[]"))
        assertFalse(isCorruptJsonArray("""[{"id":"a"}]"""))
        assertTrue(isCorruptJsonArray(""))
        assertTrue(isCorruptJsonArray("[{\"id\":\"a\"}"))
        assertTrue(isCorruptJsonArray("""{"id":"a"}"""))
        assertTrue(isCorruptJsonArray("bukan json"))
    }

    @Test
    fun `kunci backup korup per koleksi`() {
        assertEquals(
            "accounts_corrupt_backup",
            corruptBackupKey("accounts")
        )
        assertEquals(
            "profiles_corrupt_backup",
            corruptBackupKey("profiles")
        )
        assertEquals(
            "accountFolders_corrupt_backup",
            corruptBackupKey("accountFolders")
        )
        assertEquals(
            "projects_corrupt_backup",
            corruptBackupKey("projects")
        )
    }

    @Test
    fun `nama staging update unik per percobaan`() {
        val first = updateStagingFileName("muse-deck.apk", "aaa")
        val second = updateStagingFileName("muse-deck.apk", "bbb")
        assertEquals("muse-deck.aaa.part", first)
        assertEquals("muse-deck.bbb.part", second)
        assertTrue(first != second)
        // Asset name must never escape the updates folder.
        val evil = updateStagingFileName("../../evil.apk", "ccc")
        assertFalse(evil.contains("/"))
        assertFalse(evil.contains("\\"))
        assertTrue(evil.endsWith(".ccc.part"))
    }

    @Test
    fun `nama final update unik dan tetap apk`() {
        assertEquals(
            "muse-deck-aaa.apk",
            updateFinalFileName("muse-deck.apk", "aaa")
        )
        assertTrue(
            updateFinalFileName("muse-deck.apk", "aaa") !=
                updateFinalFileName("muse-deck.apk", "bbb")
        )
    }

    @Test
    fun `hapus akun aktif memilih akun bangun pertama`() {
        val sleeping = Account("s1", "Tidur", sleeping = true)
        val awake = Account("a1", "Bangun", sleeping = false)
        val awake2 = Account("a2", "Bangun 2", sleeping = false)
        assertEquals(
            "a1",
            nextActiveAccountId(listOf(sleeping, awake, awake2))
        )
        // All sleeping: first stays active (placeholder), none
        // is woken by selection alone.
        assertEquals(
            "s1",
            nextActiveAccountId(
                listOf(sleeping, Account("s2", "Tidur 2", sleeping = true))
            )
        )
        assertNull(nextActiveAccountId(emptyList()))
    }
}
