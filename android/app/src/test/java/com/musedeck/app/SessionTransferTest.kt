package com.musedeck.app

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionTransferTest {

    @Test
    fun roundTripPreservesUtf8AndIsRandomized() {
        val payload = """{"accounts":[{"name":"Akun — Ünïcode 日本語","cookies":[{"name":"sid","value":"abc=+/"}]}]}"""
        val a = SessionTransfer.encrypt(payload, "rahasia-123")
        val b = SessionTransfer.encrypt(payload, "rahasia-123")
        assertNotEquals(a, b)
        val obj = JSONObject(a)
        assertEquals("musedeck-session-transfer", obj.getString("format"))
        assertEquals(1, obj.getInt("v"))
        assertFalse(a.contains("sid"))
        assertFalse(a.contains(payload))
        assertEquals(payload, SessionTransfer.decrypt(a, "rahasia-123"))
        assertEquals(payload, SessionTransfer.decrypt(b, "rahasia-123"))
    }

    @Test
    fun wrongPassphraseAndTamperAreRejected() {
        val env = SessionTransfer.encrypt("payload", "benar-sekali")
        val wrong = assertThrows(SessionTransferException::class.java) {
            SessionTransfer.decrypt(env, "salah-sekali")
        }
        assertTrue(wrong.message!!.contains("Passphrase"))
        val obj = JSONObject(env)
        val data = obj.getString("data")
        val flipped = (if (data[0] == 'A') "B" else "A") + data.substring(1)
        obj.put("data", flipped)
        assertThrows(SessionTransferException::class.java) {
            SessionTransfer.decrypt(obj.toString(), "benar-sekali")
        }
    }

    @Test
    fun rejectsShortPassphraseAndForeignFiles() {
        assertThrows(SessionTransferException::class.java) {
            SessionTransfer.encrypt("x", "12345")
        }
        assertThrows(SessionTransferException::class.java) {
            SessionTransfer.decrypt("bukan json", "passphrase")
        }
        assertThrows(SessionTransferException::class.java) {
            SessionTransfer.decrypt("""{"format":"lain","v":1}""", "passphrase")
        }
    }
}
