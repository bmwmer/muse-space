package com.musedeck.app

import org.json.JSONObject
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

class SessionTransferException(message: String) : Exception(message)

/**
 * Bungkus transfer sesi antar-aplikasi (mis. app debug -> app rilis).
 *
 * Kunci Android Keystore tiap aplikasi berbeda (UID beda), jadi file
 * ekspor TIDAK memakai Keystore: payload dienkripsi AES-256-GCM dengan
 * kunci turunan PBKDF2-HMAC-SHA256 dari passphrase yang diketik pengguna.
 * Passphrase tidak pernah disimpan; file berisi cookie sesi (setara kunci
 * masuk akun) sehingga wajib dijaga seperti password.
 */
object SessionTransfer {
    private const val FORMAT = "musedeck-session-transfer"
    private const val VERSION = 1
    private const val ITERATIONS = 120_000
    private const val SALT_LEN = 16
    private const val IV_LEN = 12
    private const val KEY_BITS = 256
    private const val TAG_BITS = 128
    private const val MAX_ENVELOPE = 4 * 1024 * 1024

    fun encrypt(plaintext: String, passphrase: String): String {
        if (passphrase.length < 6) {
            throw SessionTransferException("Passphrase minimal 6 karakter.")
        }
        val salt = ByteArray(SALT_LEN).also { SecureRandom().nextBytes(it) }
        val iv = ByteArray(IV_LEN).also { SecureRandom().nextBytes(it) }
        val key = deriveKey(passphrase, salt, ITERATIONS)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
        val ct = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val b64 = Base64.getEncoder()
        return JSONObject()
            .put("format", FORMAT)
            .put("v", VERSION)
            .put("kdf", "pbkdf2-sha256")
            .put("iter", ITERATIONS)
            .put("salt", b64.encodeToString(salt))
            .put("iv", b64.encodeToString(iv))
            .put("data", b64.encodeToString(ct))
            .toString()
    }

    fun decrypt(envelope: String, passphrase: String): String {
        if (envelope.length > MAX_ENVELOPE) {
            throw SessionTransferException("File sesi terlalu besar.")
        }
        val obj = try {
            JSONObject(envelope)
        } catch (e: Exception) {
            throw SessionTransferException("File sesi tidak terbaca.")
        }
        if (obj.optString("format") != FORMAT || obj.optInt("v", 0) != VERSION) {
            throw SessionTransferException("Bukan file sesi Muse Deck yang dikenal.")
        }
        val iter = obj.optInt("iter", 0)
        if (iter !in 10_000..1_000_000) {
            throw SessionTransferException("Parameter enkripsi file sesi tidak didukung.")
        }
        val salt: ByteArray
        val iv: ByteArray
        val data: ByteArray
        try {
            val dec = Base64.getDecoder()
            salt = dec.decode(obj.getString("salt"))
            iv = dec.decode(obj.getString("iv"))
            data = dec.decode(obj.getString("data"))
        } catch (e: Exception) {
            throw SessionTransferException("File sesi rusak.")
        }
        if (salt.size != SALT_LEN || iv.size != IV_LEN || data.isEmpty()) {
            throw SessionTransferException("File sesi rusak.")
        }
        val key = deriveKey(passphrase, salt, iter)
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
            String(cipher.doFinal(data), Charsets.UTF_8)
        } catch (e: GeneralSecurityException) {
            throw SessionTransferException("Passphrase salah atau file rusak.")
        }
    }

    private fun deriveKey(
        passphrase: String,
        salt: ByteArray,
        iterations: Int
    ): SecretKeySpec {
        val spec = PBEKeySpec(passphrase.toCharArray(), salt, iterations, KEY_BITS)
        return try {
            val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
            SecretKeySpec(factory.generateSecret(spec).encoded, "AES")
        } finally {
            spec.clearPassword()
        }
    }
}
