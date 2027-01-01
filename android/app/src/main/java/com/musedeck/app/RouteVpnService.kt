package com.musedeck.app

import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.ParcelFileDescriptor
import hev.htproxy.TProxyService
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.ServerSocket

/**
 * VpnService rute non-WireGuard (VLESS / OVPN).
 *
 * VLESS: xray-core (binary Android bundled di jniLibs) mendengarkan SOCKS5
 * lokal; hev-socks5-tunnel meneruskan paket TUN ke SOCKS5 itu. Hanya
 * aplikasi ini yang diizinkan masuk VPN lewat addAllowedApplication().
 *
 * Fail-closed tetap dipegang MainActivity: tunnel dianggap berguna hanya
 * sesudah IP publik terbukti berubah; selama belum, muatan diblokir.
 */
class RouteVpnService : VpnService() {

    private var xrayProcess: Process? = null
    private var worker: Thread? = null
    @Volatile private var stopping = false
    @Volatile private var activeLink: VlessLink? = null

    override fun onCreate() {
        super.onCreate()
        // Sisa file config (berisi UUID) dari proses yang mati mendadak
        // dibersihkan sebelum rute baru dimulai.
        try {
            File(filesDir, "route").listFiles()?.forEach { it.delete() }
        } catch (_: Exception) {
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopEverything()
                return START_NOT_STICKY
            }
            ACTION_START_VLESS -> {
                val raw = intent.getStringExtra(EXTRA_VLESS_LINK)
                if (raw.isNullOrBlank()) {
                    failStart("Link VLESS kosong.")
                    return START_NOT_STICKY
                }
                stopEverything()
                stopping = false
                worker = Thread({ startVless(raw) }, "route-vpn-start").also { it.start() }
            }
            else -> stopSelf()
        }
        return START_STICKY
    }

    private fun startVless(rawLink: String) {
        var tun: ParcelFileDescriptor? = null
        try {
            val link = VlessLinkParser.parse(rawLink)
            activeLink = link
            val nativeDir = File(applicationInfo.nativeLibraryDir)
            val xrayBin = File(nativeDir, "libxray.so")
            if (!xrayBin.canExecute()) {
                throw IllegalStateException("Binary xray tidak ditemukan di aplikasi.")
            }
            val routeDir = File(filesDir, "route").apply { mkdirs() }
            val socksPort = freeLocalPort()
            val xrayConf = File(routeDir, "xray-vless.json")
            xrayConf.writeText(VlessLinkParser.toXrayConfig(link, socksPort))
            val hevConf = File(routeDir, "hev-vless.yml")
            hevConf.writeText(
                "tunnel:\n" +
                    "  mtu: 1500\n" +
                    "  ipv4: 198.18.0.1\n" +
                    "  ipv6: 'fc00::1'\n" +
                    "  icmp: 'off'\n" +
                    "socks5:\n" +
                    "  port: $socksPort\n" +
                    "  address: 127.0.0.1\n" +
                    "  udp: 'udp'\n" +
                    "misc:\n" +
                    "  log-level: warn\n" +
                    "  connect-timeout: 10000\n" +
                    "  tcp-read-write-timeout: 300000\n" +
                    "  udp-read-write-timeout: 60000\n"
            )

            val pb = ProcessBuilder(xrayBin.absolutePath, "run", "-c", xrayConf.absolutePath)
            pb.directory(routeDir)
            pb.environment()["XRAY_LOCATION_ASSET"] = routeDir.absolutePath
            pb.redirectErrorStream(true)
            val proc = pb.start()
            xrayProcess = proc
            // Log xray diredam (jangan pernah ditampilkan: bisa memuat
            // detail server). Saat proses xray keluar mendadak (bukan
            // karena stop), hev juga dimatikan supaya rute tidak
            // dilaporkan "up" padahal tunnel sudah mati.
            Thread {
                try {
                    proc.inputStream.bufferedReader().use { r ->
                        while (r.readLine() != null) { /* discard */ }
                    }
                } catch (_: Exception) { }
                try {
                    proc.waitFor()
                } catch (_: Exception) { }
                if (!stopping && xrayProcess === proc) {
                    lastError = "Proses xray berhenti mendadak."
                    stopEverything()
                }
            }.apply { isDaemon = true }.start()

            if (!waitForPort(socksPort, 8_000)) {
                throw IllegalStateException("xray tidak siap menerima koneksi.")
            }
            if (stopping) return

            val builder = Builder()
                .setSession("Muse Deck VLESS")
                .setMtu(1500)
                .addAddress("198.18.0.1", 30)
                .addAddress("fc00::1", 126)
                .addRoute("0.0.0.0", 0)
                .addRoute("::", 0)
                .addDnsServer("1.1.1.1")
                .addDnsServer("8.8.8.8")
                .addAllowedApplication(packageName)
            builder.setBlocking(false)
            tun = builder.establish()
                ?: throw IllegalStateException("Izin VPN ditolak sistem.")
            val fd = tun.detachFd()
            tun.close()
            tun = null
            if (!TProxyService.TProxyStartService(hevConf.absolutePath, fd)) {
                throw IllegalStateException("Tunnel tun2socks gagal dimulai.")
            }
            if (stopping) {
                TProxyService.TProxyStopService()
                return
            }
            setRunning(true)
            // Bersihkan file config (berisi UUID) sesudah dipakai proses.
            xrayConf.delete()
            hevConf.delete()
        } catch (e: Exception) {
            try { tun?.close() } catch (_: Exception) { }
            // Jangan pernah memuat UUID/link di pesan error.
            failStart(e.message?.take(200) ?: "Gagal memulai rute VLESS.")
        }
    }

    private fun failStart(message: String) {
        lastError = message
        stopEverything()
    }

    private fun stopEverything() {
        stopping = true
        try { TProxyService.TProxyStopService() } catch (_: Exception) { }
        try { xrayProcess?.destroy() } catch (_: Exception) { }
        try {
            val p = xrayProcess
            if (p != null && !p.waitFor(1, java.util.concurrent.TimeUnit.SECONDS)) {
                p.destroyForcibly()
            }
        } catch (_: Exception) { }
        xrayProcess = null
        activeLink = null
        setRunning(false)
        stopSelf()
    }

    override fun onRevoke() {
        stopEverything()
        super.onRevoke()
    }

    override fun onDestroy() {
        stopEverything()
        try {
            File(filesDir, "route").listFiles()?.forEach { it.delete() }
        } catch (_: Exception) {
        }
        super.onDestroy()
    }

    private fun freeLocalPort(): Int =
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }

    private fun waitForPort(port: Int, timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (stopping) return false
            try {
                Socket().use { s ->
                    s.connect(InetSocketAddress("127.0.0.1", port), 250)
                    return true
                }
            } catch (_: Exception) {
                Thread.sleep(100)
            }
        }
        return false
    }

    companion object {
        const val ACTION_START_VLESS = "com.musedeck.app.action.START_VLESS"
        const val ACTION_STOP = "com.musedeck.app.action.STOP"
        const val EXTRA_VLESS_LINK = "vless_link"

        @Volatile var running: Boolean = false
            private set
        @Volatile var lastError: String? = null

        /** Dipanggil MainActivity saat rute gagal/putus mendadak. */
        var onRunningChanged: ((Boolean) -> Unit)? = null

        fun isRunning(): Boolean = running

        private fun setRunning(value: Boolean) {
            val changed = running != value
            running = value
            if (changed || !value) {
                onRunningChanged?.invoke(value)
            }
        }

        fun startVless(context: Context, linkText: String) {
            lastError = null
            val i = Intent(context, RouteVpnService::class.java).apply {
                action = ACTION_START_VLESS
                putExtra(EXTRA_VLESS_LINK, linkText)
            }
            context.startService(i)
        }

        fun stop(context: Context) {
            try {
                context.startService(
                    Intent(context, RouteVpnService::class.java).apply {
                        action = ACTION_STOP
                    }
                )
            } catch (_: Exception) {
            }
        }
    }
}
