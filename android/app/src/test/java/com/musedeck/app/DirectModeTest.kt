package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectModeTest {

    @Test
    fun `toggle is derived from vpn status`() {
        assertTrue(noVpnToggleOn(VpnStatus.DIRECT))
        assertFalse(noVpnToggleOn(VpnStatus.CONNECTING))
        assertFalse(noVpnToggleOn(VpnStatus.CONNECTED))
        assertFalse(noVpnToggleOn(VpnStatus.FAILED))
    }

    @Test
    fun `startup with toggle on never auto-connects`() {
        // Toggle ON persists as "VPN not desired": direct even
        // when a profile exists and could be connected.
        assertEquals(
            StartupRoute.DIRECT,
            startupRoute(vpnDesiredOn = false, selectedProfileExists = true)
        )
        assertEquals(
            StartupRoute.DIRECT,
            startupRoute(vpnDesiredOn = false, selectedProfileExists = false)
        )
    }

    @Test
    fun `startup with toggle off reconnects or fails closed`() {
        assertEquals(
            StartupRoute.CONNECT_SELECTED,
            startupRoute(vpnDesiredOn = true, selectedProfileExists = true)
        )
        // Selected profile deleted while the VPN was desired:
        // blocked, never a silent direct fallback.
        assertEquals(
            StartupRoute.FAIL_CLOSED_NO_PROFILE,
            startupRoute(vpnDesiredOn = true, selectedProfileExists = false)
        )
    }

    @Test
    fun `remember prefers the profile in use over the selected one`() {
        val existing = listOf("a", "b")
        assertEquals("a", profileIdToRemember("a", "b", existing))
        assertEquals("b", profileIdToRemember(null, "b", existing))
        assertEquals("b", profileIdToRemember("", "b", existing))
        // In-use profile already deleted: fall back to selected.
        assertEquals("b", profileIdToRemember("gone", "b", existing))
    }

    @Test
    fun `remember returns null when nothing valid exists`() {
        // Caller keeps the previously remembered profile in this
        // case instead of clearing the restore target.
        assertNull(profileIdToRemember(null, null, listOf("a")))
        assertNull(profileIdToRemember("gone", "also-gone", listOf("a")))
        assertNull(profileIdToRemember("", "  ", emptyList()))
    }

    @Test
    fun `restore uses the remembered previous profile`() {
        assertEquals(
            "a",
            restorableProfileId("a", "a", listOf("a", "b"))
        )
        // Legacy install: nothing remembered yet, but a profile
        // was selected before this feature existed.
        assertEquals(
            "b",
            restorableProfileId(null, "b", listOf("a", "b"))
        )
    }

    @Test
    fun `profile deleted while direct leaves nothing to restore`() {
        // Remembered "a" was deleted while direct (which also
        // clears the selection). Another profile "b" exists but
        // was never picked: no arbitrary fallback, toggle stays
        // ON and the UI explains.
        assertNull(restorableProfileId("a", null, listOf("b")))
        assertNull(restorableProfileId(null, null, listOf("b")))
        assertNull(restorableProfileId(null, null, emptyList()))
    }

    @Test
    fun `restore falls back to a valid selection if remembered is gone`() {
        assertEquals(
            "b",
            restorableProfileId("gone", "b", listOf("b"))
        )
    }

    @Test
    fun `late consent grant never overrides explicit direct`() {
        // User turned no-VPN mode on (or the Privacy switch /
        // overlay off) while the consent dialog was pending:
        // desire off + DIRECT. A grant arriving afterwards is
        // stale and must not reconnect the VPN.
        assertEquals(
            VpnConsentOutcome.IGNORE_STALE,
            vpnConsentOutcome(
                consentGranted = true,
                hasPendingProfile = true,
                vpnDesiredOn = false,
                status = VpnStatus.DIRECT
            )
        )
        // Either signal alone is enough: desire recorded off
        // even if the status has not settled, and DIRECT even
        // if a stale desire flag is still on.
        assertEquals(
            VpnConsentOutcome.IGNORE_STALE,
            vpnConsentOutcome(true, true, false, VpnStatus.CONNECTING)
        )
        assertEquals(
            VpnConsentOutcome.IGNORE_STALE,
            vpnConsentOutcome(true, true, true, VpnStatus.DIRECT)
        )
        // A late denial after explicit direct is equally
        // stale: no second GoDirect, no reload storm.
        assertEquals(
            VpnConsentOutcome.IGNORE_STALE,
            vpnConsentOutcome(false, true, false, VpnStatus.DIRECT)
        )
    }

    @Test
    fun `consent result honoured only while vpn still wanted`() {
        // Normal grant: connect the pending profile.
        assertEquals(
            VpnConsentOutcome.CONNECT_PENDING,
            vpnConsentOutcome(true, true, true, VpnStatus.CONNECTING)
        )
        // Process death lost the pending profile, desire kept:
        // recover the selected profile, never direct.
        assertEquals(
            VpnConsentOutcome.RECOVER_SELECTED,
            vpnConsentOutcome(true, false, true, VpnStatus.CONNECTING)
        )
        assertEquals(
            VpnConsentOutcome.RECOVER_SELECTED,
            vpnConsentOutcome(true, false, true, VpnStatus.FAILED)
        )
        // Denied while still wanted: go direct (toggle ON).
        assertEquals(
            VpnConsentOutcome.GO_DIRECT,
            vpnConsentOutcome(false, true, true, VpnStatus.CONNECTING)
        )
        assertEquals(
            VpnConsentOutcome.GO_DIRECT,
            vpnConsentOutcome(false, false, true, VpnStatus.FAILED)
        )
        // Already connected via another path: neither a stale
        // grant (restart) nor a stale denial (teardown) applies.
        assertEquals(
            VpnConsentOutcome.IGNORE_STALE,
            vpnConsentOutcome(true, true, true, VpnStatus.CONNECTED)
        )
        assertEquals(
            VpnConsentOutcome.IGNORE_STALE,
            vpnConsentOutcome(false, true, true, VpnStatus.CONNECTED)
        )
    }

    @Test
    fun `rapid toggle sequence stays consistent and unblocked when direct`() {
        var state = transition(
            VpnState(),
            VpnEvent.ConnectStart("a", "Australia", "203.0.113.1")
        )
        state = transition(state, VpnEvent.ConnectOk("198.51.100.2"))
        assertFalse(noVpnToggleOn(state.status))
        assertFalse(state.blocked)

        // Toggle ON (confirmed): direct, usable, no overlay.
        val genBeforeDirect = state.generation
        state = transition(state, VpnEvent.GoDirect("203.0.113.1"))
        assertTrue(noVpnToggleOn(state.status))
        assertFalse(state.blocked)
        assertFalse(isCurrent(state, genBeforeDirect))

        // Toggle OFF: restore reconnects, fail-closed while
        // connecting, toggle derived OFF.
        state = transition(
            state,
            VpnEvent.ConnectStart("a", "Australia", "203.0.113.1")
        )
        assertFalse(noVpnToggleOn(state.status))
        assertTrue(state.blocked)

        // Toggle ON again mid-connect: direct wins, the pending
        // connect result is stale and must be ignored.
        val genConnecting = state.generation
        state = transition(state, VpnEvent.GoDirect("203.0.113.1"))
        assertTrue(noVpnToggleOn(state.status))
        assertFalse(state.blocked)
        assertFalse(isCurrent(state, genConnecting))
    }
}
