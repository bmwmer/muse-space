package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeepAliveTest {

    @Test
    fun `sesi hanya ditahan saat service benar-benar jalan`() {
        assertTrue(retainSessionOnDestroy(true, true, true, true))
        // Toggle mati: destroy seperti biasa, halaman tidak boleh
        // hidup lebih lama dari aplikasinya.
        assertFalse(retainSessionOnDestroy(false, true, true, true))
        // Toggle nyala tapi startForeground belum/gagal
        // terkonfirmasi: tidak ada yang menjaga proses, sesi
        // tidak boleh di-retain atas janji kosong.
        assertFalse(retainSessionOnDestroy(true, false, true, true))
        // UI utama belum jalan (onboarding): tidak ada sesi akun.
        assertFalse(retainSessionOnDestroy(true, true, false, true))
        assertFalse(retainSessionOnDestroy(true, true, true, false))
    }

    @Test
    fun `klik latar tergerbang sesudah Stop, depan tidak`() {
        // Stop ditekan, aplikasi di latar / sesi retained:
        // klik yang antre tidak boleh mendarat sesudah Stop.
        assertTrue(keepAliveClickBlocked(true, false))
        // Di depan auto-approve jalan seperti biasa tanpa
        // keep-alive; Stop tidak mematikannya di sana.
        assertFalse(keepAliveClickBlocked(true, true))
        assertFalse(keepAliveClickBlocked(false, false))
        assertFalse(keepAliveClickBlocked(false, true))
    }

    @Test
    fun `rute retained sehat dipertahankan, sisanya terblokir dulu`() {
        // Tunnel naik + IP terverifikasi + VPN diinginkan:
        // pertahankan, tanpa reconnect/reload.
        assertEquals(
            RetainedRouteAction.KEEP_CONNECTED,
            retainedRouteAction(
                VpnStatus.CONNECTED, true, true, true
            )
        )
        // Direct eksplisit tetap direct.
        assertEquals(
            RetainedRouteAction.KEEP_DIRECT,
            retainedRouteAction(
                VpnStatus.DIRECT, false, false, false
            )
        )
        // Terblokir/connecting: dispatch terblokir sebelum
        // adopsi, timer tidak boleh lepas di belakang overlay.
        for (status in listOf(
            VpnStatus.CONNECTING, VpnStatus.FAILED
        )) {
            assertEquals(
                RetainedRouteAction.RECONNECT_BLOCKED,
                retainedRouteAction(status, true, false, false)
            )
        }
        // CONNECTED tapi tunnel mati / IP tak terverifikasi:
        // tidak boleh diklaim sehat.
        assertEquals(
            RetainedRouteAction.RECONNECT_BLOCKED,
            retainedRouteAction(
                VpnStatus.CONNECTED, true, true, false
            )
        )
        assertEquals(
            RetainedRouteAction.RECONNECT_BLOCKED,
            retainedRouteAction(
                VpnStatus.CONNECTED, true, false, true
            )
        )
        // DIRECT tapi VPN diinginkan (mis. consent tertunda):
        // terblokir dulu, jangan adopsi sebagai direct.
        assertEquals(
            RetainedRouteAction.RECONNECT_BLOCKED,
            retainedRouteAction(
                VpnStatus.DIRECT, true, false, false
            )
        )
        // Tunnel naik tapi direct dipilih: terblokir dulu,
        // lalu go-direct jalur normal.
        assertEquals(
            RetainedRouteAction.GO_DIRECT,
            retainedRouteAction(
                VpnStatus.CONNECTED, false, true, true
            )
        )
    }

    @Test
    fun `watchdog hanya scan akun bangun auto-approve di latar`() {
        assertTrue(
            shouldWatchdogScan(
                keepAliveEnabled = true,
                serviceRunning = true,
                keepAliveStopped = false,
                activityResumed = false,
                routeBlocked = false,
                accountSleeping = false,
                autoApproveEnabled = true,
                hasWebView = true
            )
        )
    }

    @Test
    fun `watchdog tidak pernah menembus gerbang`() {
        // Rute fail-closed terblokir: tidak ada scan, tidak ada klik.
        assertFalse(
            shouldWatchdogScan(true, true, false, false, true, false, true, true)
        )
        // Akun tidur / auto-approve mati / tanpa WebView.
        assertFalse(
            shouldWatchdogScan(true, true, false, false, false, true, true, true)
        )
        assertFalse(
            shouldWatchdogScan(true, true, false, false, false, false, false, true)
        )
        assertFalse(
            shouldWatchdogScan(true, true, false, false, false, false, true, false)
        )
        // Service belum terkonfirmasi jalan / Stop ditekan:
        // watchdog tidak boleh scan atas janji kosong.
        assertFalse(
            shouldWatchdogScan(
                true, false, false, false, false, false, true, true
            )
        )
        assertFalse(
            shouldWatchdogScan(
                true, true, true, false, false, false, true, true
            )
        )
        // Keep-alive mati atau aplikasi di depan: timer halaman
        // sendiri cukup, watchdog tidak membakar baterai.
        assertFalse(
            shouldWatchdogScan(false, true, false, false, false, false, true, true)
        )
        assertFalse(
            shouldWatchdogScan(true, true, false, true, false, false, true, true)
        )
    }

    @Test
    fun `script watchdog memanggil scan halaman dengan aman`() {
        assertEquals(
            "if(window.__museDeckAutoApproveScan)" +
                "window.__museDeckAutoApproveScan();",
            KEEPALIVE_SCAN_SCRIPT
        )
    }
}
