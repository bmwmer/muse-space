package com.musedeck.app

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.IBinder
import de.blinkt.openvpn.VpnProfile
import de.blinkt.openvpn.core.ConfigParser
import de.blinkt.openvpn.core.ConnectionStatus as IcsStatus
import de.blinkt.openvpn.core.IOpenVPNServiceInternal
import de.blinkt.openvpn.core.OpenVPNService
import de.blinkt.openvpn.core.ProfileManager
import de.blinkt.openvpn.core.VPNLaunchHelper
import de.blinkt.openvpn.core.VpnStatus
import java.io.StringReader

/**
 * Jembatan ke engine OpenVPN (ics-openvpn 0.7.55 skeleton AAR).
 *
 * - Config .ovpn lengkap (cert/key/ca + auth-user-pass inline) di-parse oleh
 *   ConfigParser ics; engine dijalankan OpenVPNService milik AAR.
 * - mPersistTun + mBlockUnusedAddressFamilies dipaksa nyala agar saat tunnel
 *   putus paket tidak bocor ke jaringan asli (fail-closed lokal).
 * - MainActivity tetap memegang bukti IP publik berubah sebelum mengklaim
 *   terhubung; kelas ini hanya melaporkan status engine.
 */
object OvpnTunnel : VpnStatus.StateListener, VpnStatus.ByteCountListener {

    enum class State { DISCONNECTED, CONNECTING, CONNECTED, FAILED }

    @Volatile var state: State = State.DISCONNECTED
        private set
    @Volatile var lastMessage: String? = null
        private set

    /** Dipanggil dari thread engine; listener wajib aman thread. */
    @Volatile var onStateChanged: ((State) -> Unit)? = null

    private var initialized = false

    fun init(context: Context) {
        if (initialized) return
        synchronized(this) {
            if (initialized) return
            VpnStatus.addStateListener(this)
            VpnStatus.addByteCountListener(this)
            initialized = true
        }
    }

    override fun updateByteCount(inBytes: Long, outBytes: Long, diffIn: Long, diffOut: Long) {
    }

    override fun updateState(
        state: String?,
        logmessage: String?,
        localizedResId: Int,
        level: IcsStatus?,
        intent: Intent?
    ) {
        val mapped = when (level) {
            IcsStatus.LEVEL_CONNECTED -> State.CONNECTED
            IcsStatus.LEVEL_AUTH_FAILED -> State.FAILED
            IcsStatus.LEVEL_NOTCONNECTED -> State.DISCONNECTED
            IcsStatus.LEVEL_START,
            IcsStatus.LEVEL_CONNECTING_SERVER_REPLIED,
            IcsStatus.LEVEL_CONNECTING_NO_SERVER_REPLY_YET,
            IcsStatus.LEVEL_WAITING_FOR_USER_INPUT -> State.CONNECTING
            IcsStatus.LEVEL_NONETWORK -> State.CONNECTING
            else -> this.state
        }
        if (mapped != this.state) {
            if (mapped == State.FAILED) {
                // Surface the engine's short status line (never
                // config text) so the blocked screen can say why.
                lastMessage = logmessage?.trim()?.takeIf {
                    it.isNotEmpty()
                }?.take(160)
                    ?: "Autentikasi atau negosiasi OpenVPN gagal."
            }
            if (mapped == State.DISCONNECTED && state != null) {
                // Disimpan untuk pesan kegagalan; jangan pernah memuat isi config.
                if (lastMessage == null) lastMessage = null
            }
            this.state = mapped
            onStateChanged?.invoke(mapped)
        }
    }

    override fun setConnectedVPN(uuid: String?) {
    }

    private fun needsKeystoreCertificate(profile: VpnProfile): Boolean =
        when (profile.mAuthenticationType) {
            VpnProfile.TYPE_KEYSTORE,
            VpnProfile.TYPE_USERPASS_KEYSTORE,
            VpnProfile.TYPE_EXTERNAL_APP -> profile.mAlias == null
            else -> false
        }

    private fun buildProfile(configText: String): VpnProfile {
        val profile = try {
            ConfigParser().run {
                parseConfig(StringReader(configText))
                convertProfile()
            }
        } catch (e: Exception) {
            throw WgConfException(
                "Config OpenVPN ditolak: ${e.message ?: "format tidak dikenal"}."
            )
        }
        if (needsKeystoreCertificate(profile)) {
            throw WgConfException(
                "Config OpenVPN ini butuh sertifikat dari Android keystore " +
                    "yang tidak bisa dipilih di sini. Gunakan .ovpn dengan " +
                    "cert/key inline atau auth-user-pass inline."
            )
        }
        return profile
    }

    /** Validasi config tanpa menyalakan tunnel. Throw WgConfException pesan aman. */
    fun validate(configText: String) {
        buildProfile(configText)
    }

    fun connect(context: Context, configText: String) {
        init(context)
        val profile = buildProfile(configText)
        profile.mName = "Muse Deck"
        // Kill switch lokal: tun tetap ada saat reconnect dan keluarga
        // alamat yang tidak dirutekan di-null-route, bukan bocor direct.
        profile.mPersistTun = true
        profile.mBlockUnusedAddressFamilies = true
        ProfileManager.setTemporaryProfile(context.applicationContext, profile)
        lastMessage = null
        state = State.CONNECTING
        VPNLaunchHelper.startOpenVpn(profile, context.applicationContext, "musedeck", false)
    }

    fun disconnect(context: Context) {
        val app = context.applicationContext
        val intent = Intent(app, OpenVPNService::class.java).apply {
            action = OpenVPNService.START_SERVICE
        }
        val conn = object : android.content.ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                val service = IOpenVPNServiceInternal.Stub.asInterface(binder)
                try {
                    service?.stopVPN(false)
                } catch (_: Exception) {
                } finally {
                    try {
                        app.unbindService(this)
                    } catch (_: Exception) {
                    }
                }
            }

            override fun onServiceDisconnected(name: ComponentName?) {
            }
        }
        val bound = try {
            app.bindService(intent, conn, 0)
        } catch (_: Exception) {
            false
        }
        if (!bound) {
            try {
                app.unbindService(conn)
            } catch (_: Exception) {
            }
        }
        if (state != State.DISCONNECTED) {
            state = State.DISCONNECTED
            onStateChanged?.invoke(State.DISCONNECTED)
        }
    }

    fun isConnected(): Boolean = state == State.CONNECTED

    /** Ringkasan aman untuk UI: "OpenVPN host:port", tanpa isi config. */
    fun remoteSummary(configText: String): String =
        VpnConfigDetect.ovpnRemoteSummary(configText)
}
