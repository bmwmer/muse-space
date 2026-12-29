package com.musedeck.app

/**
 * State machine rute VPN global (seluruh aplikasi, bukan per akun),
 * meniru `src/shared/route.js` desktop. Modul murni, bisa di-unit-test.
 *
 * - [Status.DIRECT]     : VPN mati, IP asli.
 * - [Status.CONNECTING] : menyambung; muatan WebView DIBLOKIR (fail-closed).
 * - [Status.CONNECTED]  : tunnel terverifikasi (IP terlihat berubah).
 * - [Status.FAILED]     : gagal/putus; tetap DIBLOKIR sampai pengguna
 *                         memilih coba lagi atau mematikan VPN. Tidak
 *                         pernah diam-diam bocor ke IP asli.
 */
enum class VpnStatus { DIRECT, CONNECTING, CONNECTED, FAILED }

data class VpnState(
    val status: VpnStatus = VpnStatus.DIRECT,
    val profileId: String? = null,
    val profileName: String? = null,
    val ipBefore: String? = null,
    val ipNow: String? = null,
    val message: String = "VPN mati — memakai IP asli.",
    val generation: Long = 0
) {
    /** True selama muatan akun tidak boleh jalan (fail-closed). */
    val blocked: Boolean
        get() = status == VpnStatus.CONNECTING || status == VpnStatus.FAILED

    val vpnDesired: Boolean
        get() = status != VpnStatus.DIRECT
}

sealed interface VpnEvent {
    data class ConnectStart(
        val profileId: String,
        val profileName: String,
        val ipBefore: String?
    ) : VpnEvent

    data class ConnectOk(val ipNow: String) : VpnEvent
    data class ConnectFail(val message: String) : VpnEvent
    data class GoDirect(val ipNow: String?) : VpnEvent
    data class IpRefresh(val ipNow: String?) : VpnEvent
}

/**
 * Transisi murni. Setiap ConnectStart/GoDirect menaikkan generation; hasil
 * async dari generation lama harus diabaikan pemanggil (cek isCurrent) —
 * itulah yang membuat toggle cepat beruntun tidak race.
 */
fun transition(state: VpnState, event: VpnEvent): VpnState = when (event) {
    is VpnEvent.ConnectStart -> state.copy(
        status = VpnStatus.CONNECTING,
        profileId = event.profileId,
        profileName = event.profileName,
        ipBefore = event.ipBefore ?: state.ipBefore,
        ipNow = null,
        message = "Menyambung… muatan diblokir sementara supaya IP asli tidak bocor.",
        generation = state.generation + 1
    )
    is VpnEvent.ConnectOk ->
        if (state.status != VpnStatus.CONNECTING) state else state.copy(
            status = VpnStatus.CONNECTED,
            ipNow = event.ipNow,
            message = "VPN terhubung. Semua akun memakai IP ini."
        )
    is VpnEvent.ConnectFail ->
        if (state.status != VpnStatus.CONNECTING && state.status != VpnStatus.CONNECTED) {
            state
        } else {
            state.copy(
                status = VpnStatus.FAILED,
                ipNow = null,
                message = event.message.ifBlank { "Gagal menyambung." }
            )
        }
    is VpnEvent.GoDirect -> state.copy(
        status = VpnStatus.DIRECT,
        profileId = null,
        profileName = null,
        ipBefore = null,
        ipNow = event.ipNow,
        message = "VPN mati — memakai IP asli.",
        generation = state.generation + 1
    )
    // Refresh IP hanya untuk keadaan stabil. Hasil probe basi yang
    // tiba saat CONNECTING/FAILED tidak boleh menimpa ipNow.
    is VpnEvent.IpRefresh ->
        if (state.status == VpnStatus.DIRECT ||
            state.status == VpnStatus.CONNECTED
        ) {
            state.copy(ipNow = event.ipNow ?: state.ipNow)
        } else {
            state
        }
}

/**
 * Bukti IP benar-benar berganti lewat tunnel: baseline IP asli harus
 * diketahui, IP sekarang berbeda, dan keluarganya sama. Baseline
 * IPv4 vs IP tunnel IPv6 (atau sebaliknya) bukan bukti — itu bisa
 * sekadar endpoint probe yang menjawab keluarga lain padahal trafik
 * tetap keluar direct.
 */
fun ipChangeProven(ipBefore: String?, ipNow: String?): Boolean {
    if (ipBefore.isNullOrBlank() || ipNow.isNullOrBlank()) return false
    if (ipBefore == ipNow) return false
    return ipBefore.contains(':') == ipNow.contains(':')
}

fun isCurrent(state: VpnState, generation: Long): Boolean = state.generation == generation

/**
 * The traffic gate for WebView resource loads and service-worker
 * fetches. [VpnState.blocked] alone is not enough: at process
 * start (and while the first-run tour is up) the persisted
 * desire can already say "VPN wanted" while the in-memory
 * status is still its DIRECT default, because the startup
 * ConnectStart has not been dispatched yet. A page or service
 * worker fetching in that window would leave over the real IP
 * even though the user never chose direct. So traffic is
 * blocked whenever the VPN is desired but not proven
 * CONNECTED, plus the CONNECTING/FAILED states themselves
 * (which stay blocked even if the persisted flag was just
 * cleared on the way to an explicit direct choice).
 */
fun trafficBlocked(status: VpnStatus, vpnDesiredOn: Boolean): Boolean =
    status == VpnStatus.CONNECTING ||
        status == VpnStatus.FAILED ||
        (vpnDesiredOn && status != VpnStatus.CONNECTED)

/**
 * "IP terverifikasi OK" hanya boleh diklaim UI bila tunnel
 * terhubung DAN perubahan IP dari baseline asli terbukti.
 * CONNECTED saja tidak cukup (mis. baseline hilang sesudah
 * restart proses): chip rute harus jujur, bukan hijau palsu.
 */
fun ipVerifiedOk(state: VpnState, ipBefore: String?): Boolean =
    state.status == VpnStatus.CONNECTED &&
        ipChangeProven(ipBefore ?: state.ipBefore, state.ipNow)
