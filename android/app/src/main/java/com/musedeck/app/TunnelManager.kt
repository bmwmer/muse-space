package com.musedeck.app

import android.content.Context
import android.net.VpnService
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import java.io.BufferedReader
import java.io.StringReader

/**
 * Pembungkus GoBackend (library resmi WireGuard). Satu tunnel global untuk
 * seluruh aplikasi. Config yang masuk ke sini selalu hasil
 * [WgConfParser.buildRuntimeConf] — IncludedApplications sudah disuntikkan,
 * jadi hanya trafik package ini yang masuk tunnel.
 */
class TunnelManager(context: Context) {
    private val appContext = context.applicationContext
    private val backend = GoBackend(appContext)

    /** Dipanggil library saat keadaan tunnel berubah (mis. dimatikan sistem). */
    var onTunnelStateChanged: ((Tunnel.State) -> Unit)? = null

    private val tunnel = object : Tunnel {
        override fun getName(): String = TUNNEL_NAME
        override fun onStateChange(newState: Tunnel.State) {
            onTunnelStateChanged?.invoke(newState)
        }
    }

    /**
     * Intent consent VPN, atau null bila izin sudah diberikan.
     * Activity harus meluncurkan intent ini sekali sebelum start pertama.
     */
    fun prepareIntent() = VpnService.prepare(appContext)

    /** Nyalakan tunnel. Throw dengan pesan plain bila gagal. Thread latar. */
    fun start(runtimeConf: String) {
        val config = try {
            Config.parse(BufferedReader(StringReader(runtimeConf)))
        } catch (e: Exception) {
            throw WgConfException(
                "Config ditolak mesin WireGuard: ${e.message ?: "format tidak dikenal"}. " +
                    "Import ulang file .conf dari Config Generator."
            )
        }
        try {
            backend.setState(tunnel, Tunnel.State.UP, config)
        } catch (e: Exception) {
            throw WgConfException(
                "Tunnel gagal dinyalakan: ${e.message ?: "alasan tidak dikenal"}. " +
                    "Coba lagi, atau periksa apakah VPN aplikasi lain sedang aktif."
            )
        }
    }

    /** Matikan tunnel. Aman dipanggil walau sudah mati. Thread latar. */
    fun stop() {
        try {
            backend.setState(tunnel, Tunnel.State.DOWN, null)
        } catch (e: Exception) {
            // Sudah mati / backend belum siap: abaikan, keadaan akhir tetap mati.
        }
    }

    fun isUp(): Boolean = try {
        backend.getState(tunnel) == Tunnel.State.UP
    } catch (e: Exception) {
        false
    }

    companion object {
        private const val TUNNEL_NAME = "musedeck"
    }
}
