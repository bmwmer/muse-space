package com.musedeck.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Satu room Space: nama room, token rahasia, dan nama tampilan pengirim. */
data class SpaceRoom(
    val name: String,
    val token: String,
    val displayName: String = "Anda",
    /**
     * Token terenkripsi asli saat dekripsi gagal (mis. Android Keystore
     * berubah). Disimpan apa adanya supaya saveRooms tidak pernah
     * menimpanya dengan token kosong.
     */
    val unreadableTokenEnc: String? = null
)

/**
 * Penyimpanan konfigurasi Space: banyak room dengan satu room aktif.
 * Token dienkripsi AES-GCM dengan kunci Android Keystore (tidak pernah plaintext di disk),
 * dan konfigurasi lama (satu room, token plaintext) dimigrasi otomatis saat pertama dibaca.
 */
internal class SpaceStore(context: Context) {
    private val prefs = context.applicationContext
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun baseUrl(): String = prefs.getString(KEY_BASE_URL, "").orEmpty().trim()

    fun setBaseUrl(url: String) {
        prefs.edit().putString(KEY_BASE_URL, url.trim()).apply()
    }

    fun activeRoomName(): String = prefs.getString(KEY_ACTIVE_ROOM, "").orEmpty()

    fun setActiveRoom(name: String) {
        prefs.edit().putString(KEY_ACTIVE_ROOM, name).apply()
    }

    fun loadRooms(): List<SpaceRoom> {
        val raw = prefs.getString(KEY_ROOMS, null)
        if (raw == null) return migrateLegacy()
        return runCatching { decodeRooms(JSONArray(raw)) }.getOrDefault(emptyList())
    }

    fun saveRooms(rooms: List<SpaceRoom>): List<SpaceRoom> {
        val clean = rooms
            .map { it.copy(name = it.name.trim(), token = it.token.trim(), displayName = it.displayName.trim().ifEmpty { "Anda" }) }
            .filter { it.name.isNotEmpty() }
            .distinctBy { it.name }
        val encoded = JSONArray()
        clean.forEach { room ->
            encoded.put(
                JSONObject()
                    .put("name", room.name)
                    .put("displayName", room.displayName)
                    // Token yang gagal didekripsi ditulis ulang apa adanya:
                    // menimpanya dengan "" menghapus room secara permanen.
                    .put("token_enc", room.unreadableTokenEnc ?: encrypt(room.token))
            )
        }
        prefs.edit().putString(KEY_ROOMS, encoded.toString()).apply()
        if (clean.none { it.name == activeRoomName() }) {
            setActiveRoom(clean.firstOrNull()?.name.orEmpty())
        }
        return clean
    }

    /** Tambah room (menggantikan yang namanya sama) lalu jadikan aktif. */
    fun upsertRoom(room: SpaceRoom): List<SpaceRoom> {
        val rooms = loadRooms().filter { it.name != room.name } + room
        val saved = saveRooms(rooms)
        setActiveRoom(room.name)
        return saved
    }

    fun removeRoom(name: String): List<SpaceRoom> {
        val saved = saveRooms(loadRooms().filter { it.name != name })
        if (activeRoomName() == name) setActiveRoom(saved.firstOrNull()?.name.orEmpty())
        return saved
    }

    // ---- Backup / restore -------------------------------------------------

    /** Seluruh konfigurasi Space (base URL, room aktif, dan semua token) sebagai JSON polos. */
    fun exportJson(): String {
        val rooms = JSONArray()
        loadRooms().forEach { room ->
            rooms.put(
                JSONObject()
                    .put("name", room.name)
                    .put("displayName", room.displayName)
                    .put("token", room.token)
            )
        }
        return JSONObject()
            .put("kind", "muse-space-backup")
            .put("version", 1)
            .put("baseUrl", baseUrl())
            .put("activeRoom", activeRoomName())
            .put("rooms", rooms)
            .toString(2)
    }

    /**
     * Impor dari hasil [exportJson]. Mengembalikan jumlah room yang dipulihkan.
     * Melempar [IllegalArgumentException] bila berkas bukan backup Space yang valid.
     */
    fun importJson(text: String): Int {
        val root = runCatching { JSONObject(text) }.getOrElse {
            throw IllegalArgumentException("Berkas backup bukan JSON yang valid")
        }
        if (root.optString("kind") != "muse-space-backup") {
            throw IllegalArgumentException("Berkas ini bukan backup Space")
        }
        val rooms = root.optJSONArray("rooms") ?: JSONArray()
        val restored = buildList {
            for (i in 0 until rooms.length()) {
                val obj = rooms.optJSONObject(i) ?: continue
                val name = obj.optString("name").trim()
                if (name.isEmpty()) continue
                add(
                    SpaceRoom(
                        name = name,
                        token = obj.optString("token").trim(),
                        displayName = obj.optString("displayName", "Anda").trim().ifEmpty { "Anda" }
                    )
                )
            }
        }
        if (restored.isEmpty()) throw IllegalArgumentException("Backup tidak berisi room")
        val url = root.optString("baseUrl").trim()
        if (url.isNotEmpty()) setBaseUrl(url)
        saveRooms(restored)
        val active = root.optString("activeRoom").trim()
        setActiveRoom(if (restored.any { it.name == active }) active else restored.first().name)
        return restored.size
    }

    // ---- Migrasi & kodek ---------------------------------------------------

    private fun migrateLegacy(): List<SpaceRoom> {
        val legacyRoom = prefs.getString(LEGACY_KEY_ROOM, "").orEmpty().trim()
        val legacyToken = prefs.getString(LEGACY_KEY_TOKEN, "").orEmpty().trim()
        if (legacyRoom.isEmpty() && legacyToken.isEmpty()) return emptyList()
        val display = prefs.getString(LEGACY_KEY_DISPLAY, "Anda").orEmpty().trim().ifEmpty { "Anda" }
        val saved = saveRooms(listOf(SpaceRoom(legacyRoom.ifEmpty { "main" }, legacyToken, display)))
        setActiveRoom(saved.first().name)
        prefs.edit()
            .remove(LEGACY_KEY_ROOM)
            .remove(LEGACY_KEY_TOKEN)
            .remove(LEGACY_KEY_DISPLAY)
            .apply()
        return saved
    }

    private fun decodeRooms(array: JSONArray): List<SpaceRoom> = buildList {
        for (i in 0 until array.length()) {
            val obj = array.optJSONObject(i) ?: continue
            val name = obj.optString("name").trim()
            if (name.isEmpty()) continue
            val enc = obj.optString("token_enc")
            val token = decrypt(enc)
            add(
                SpaceRoom(
                    name = name,
                    token = token,
                    displayName = obj.optString("displayName", "Anda").trim().ifEmpty { "Anda" },
                    // Token ada di disk tapi tidak bisa dibuka: tandai,
                    // jangan dianggap room tanpa token.
                    unreadableTokenEnc = enc.takeIf { it.isNotEmpty() && token.isEmpty() }
                )
            )
        }
    }

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    private fun encrypt(plain: String): String {
        if (plain.isEmpty()) return ""
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val encrypted = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv + encrypted, Base64.NO_WRAP)
    }

    /** Kegagalan dekripsi (mis. Keystore dihapus) menghasilkan string kosong, bukan crash. */
    private fun decrypt(encoded: String): String {
        if (encoded.isEmpty()) return ""
        return runCatching {
            val bytes = Base64.decode(encoded, Base64.NO_WRAP)
            val iv = bytes.copyOfRange(0, IV_SIZE)
            val payload = bytes.copyOfRange(IV_SIZE, bytes.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, iv))
            String(cipher.doFinal(payload), Charsets.UTF_8)
        }.getOrDefault("")
    }

    companion object {
        const val PREFS_NAME = "muse_cloudflare_space"
        private const val KEY_ROOMS = "rooms_json"
        private const val KEY_ACTIVE_ROOM = "active_room"
        private const val KEY_BASE_URL = "base_url"
        private const val LEGACY_KEY_ROOM = "room_name"
        private const val LEGACY_KEY_TOKEN = "token"
        private const val LEGACY_KEY_DISPLAY = "display_name"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "muse_space_rooms"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_SIZE = 12
        private const val TAG_BITS = 128
    }
}
