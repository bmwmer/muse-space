package com.musedeck.app

import android.content.Context
import android.net.VpnService
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import java.io.BufferedReader
import java.io.StringReader

/**
 * Pengatur rute VPN global (satu tunnel untuk seluruh aplikasi):
 * - WireGuard lewat GoBackend (library resmi WireGuard).
 * - VLESS lewat RouteVpnService (xray-core + hev-socks5-tunnel).
 *
 * Config WireGuard yang masuk selalu hasil [WgConfParser.buildRuntimeConf]
 * (IncludedApplications sudah disuntikkan); RouteVpnService membatasi ke
 * package ini lewat addAllowedApplication().
 */
class TunnelManager(context: Context) {
    private val appContext = context.applicationContext
    private val backend = GoBackend(appContext)

    enum class Kind { WG, VLESS, OVPN }

    /** Called when a tunnel goes down unexpectedly (false). */
    var onTunnelStateChanged: ((Boolean) -> Unit)? = null

    @Volatile private var activeKind: Kind? = null
    @Volatile private var routeRunning = false

    private val tunnel = object : Tunnel {
        override fun getName(): String = TUNNEL_NAME
        override fun onStateChange(newState: Tunnel.State) {
            val up = newState == Tunnel.State.UP
            onTunnelStateChanged?.invoke(up)
        }
    }

    init {
        RouteVpnService.onRunningChanged = { up ->
            routeRunning = up
            if (!up) {
                onTunnelStateChanged?.invoke(false)
            }
        }
        OvpnTunnel.init(appContext)
        OvpnTunnel.onStateChanged = { st ->
            when (st) {
                OvpnTunnel.State.CONNECTED -> {
                    if (activeKind == Kind.OVPN) onTunnelStateChanged?.invoke(true)
                }
                OvpnTunnel.State.DISCONNECTED,
                OvpnTunnel.State.FAILED -> {
                    if (activeKind == Kind.OVPN) onTunnelStateChanged?.invoke(false)
                }
                else -> { }
            }
        }
    }

    /**
     * Intent consent VPN, atau null bila izin sudah diberikan.
     * Activity harus meluncurkan intent ini sekali sebelum start pertama.
     */
    fun prepareIntent() = VpnService.prepare(appContext)

    /** Nyalakan tunnel WireGuard. Throw dengan pesan plain bila gagal. Thread latar. */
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
            RouteVpnService.stop(appContext)
            if (activeKind == Kind.OVPN) OvpnTunnel.disconnect(appContext)
            backend.setState(tunnel, Tunnel.State.UP, config)
            activeKind = Kind.WG
            routeRunning = false
        } catch (e: Exception) {
            throw WgConfException(
                "Tunnel gagal dinyalakan: ${e.message ?: "alasan tidak dikenal"}. " +
                    "Coba lagi, atau periksa apakah VPN aplikasi lain sedang aktif."
            )
        }
    }

    /** Nyalakan rute VLESS lewat RouteVpnService. Thread latar. */
    fun startVless(linkText: String) {
        try {
            backend.setState(tunnel, Tunnel.State.DOWN, null)
        } catch (_: Exception) {
        }
        if (activeKind == Kind.OVPN) OvpnTunnel.disconnect(appContext)
        activeKind = Kind.VLESS
        routeRunning = false
        RouteVpnService.startVless(appContext, linkText.trim())
    }

    /** Nyalakan rute OpenVPN lewat engine ics-openvpn. Thread latar. */
    fun startOvpn(configText: String) {
        try {
            backend.setState(tunnel, Tunnel.State.DOWN, null)
        } catch (_: Exception) {
        }
        RouteVpnService.stop(appContext)
        routeRunning = false
        activeKind = Kind.OVPN
        OvpnTunnel.connect(appContext, configText)
    }

    /** Matikan tunnel aktif. Aman dipanggil walau sudah mati. Thread latar. */
    fun stop() {
        try {
            backend.setState(tunnel, Tunnel.State.DOWN, null)
        } catch (e: Exception) {
            // Sudah mati / backend belum siap: abaikan.
        }
        RouteVpnService.stop(appContext)
        routeRunning = false
        if (activeKind == Kind.OVPN) {
            try {
                OvpnTunnel.disconnect(appContext)
            } catch (_: Exception) {
            }
        }
        activeKind = null
    }

    fun isUp(): Boolean {
        return when (activeKind) {
            Kind.VLESS -> routeRunning && RouteVpnService.isRunning()
            Kind.OVPN -> OvpnTunnel.isConnected()
            else -> try {
                backend.getState(tunnel) == Tunnel.State.UP
            } catch (e: Exception) {
                false
            }
        }
    }

    companion object {
        private const val TUNNEL_NAME = "musedeck"
    }
}
