package com.musedeck.app

/**
 * Pure logic for the "no VPN/proxy mode" toggles (compact row
 * on the main Chat tab + card on the Accounts screen, one
 * shared flow), mirroring the desktop semantics:
 *
 * - Toggle ON means go direct: Muse stays usable on the plain
 *   connection, the real IP is visible, and there is no
 *   fail-closed overlay. The user confirms a warning first
 *   (handled by the UI); cancelling changes nothing.
 * - Toggle OFF restores the previous VPN profile, remembered
 *   persistently across restart/process death. When there is no
 *   profile to restore, the toggle stays ON and the UI says so.
 * - The toggle is DERIVED from the VPN state, never a second
 *   source of truth: changing the VPN anywhere else (Privacy
 *   switch, blocked overlay, tunnel drop, consent denied) moves
 *   the toggle with it.
 *
 * Default safety is unchanged: a fresh install has no VPN desired
 * (direct, toggle ON, exactly as before this feature), and a user
 * who left the VPN desired still starts fail-closed.
 */

/** Toggle position derived from the live VPN status. */
fun noVpnToggleOn(status: VpnStatus): Boolean =
    status == VpnStatus.DIRECT

/** What startup must do with the route, before any page loads. */
enum class StartupRoute {
    /** Toggle ON: load direct, NEVER auto-connect the VPN. */
    DIRECT,

    /** Toggle OFF with a selected profile: reconnect it. */
    CONNECT_SELECTED,

    /**
     * Toggle OFF but the selected profile is gone: stay blocked
     * (fail-closed), never silently fall back to the real IP.
     */
    FAIL_CLOSED_NO_PROFILE
}

/**
 * Startup route from the persisted desire. [vpnDesiredOn] is the
 * persisted form of "toggle OFF"; keeping this decision pure is
 * what makes "startup with the toggle on must not auto-connect"
 * and "startup with the toggle off stays fail-closed" testable
 * without a device.
 */
fun startupRoute(
    vpnDesiredOn: Boolean,
    selectedProfileExists: Boolean
): StartupRoute = when {
    !vpnDesiredOn -> StartupRoute.DIRECT
    selectedProfileExists -> StartupRoute.CONNECT_SELECTED
    else -> StartupRoute.FAIL_CLOSED_NO_PROFILE
}

/**
 * Which profile to remember as "the previous VPN profile" when
 * going direct. The profile actually in use/desired wins over the
 * merely selected one; blank or deleted ids are skipped.
 *
 * Returns null when there is nothing valid to remember. The
 * caller must then KEEP any previously remembered profile rather
 * than clearing it: going direct from a state with no profile
 * (for example the fail-closed "profile missing" screen) must
 * not erase a still-valid restore target.
 */
fun profileIdToRemember(
    currentProfileId: String?,
    selectedProfileId: String?,
    existingProfileIds: Collection<String>
): String? = listOf(currentProfileId, selectedProfileId)
    .firstOrNull { !it.isNullOrBlank() && it in existingProfileIds }

/**
 * Which profile turning the toggle OFF should reconnect.
 *
 * The remembered previous profile wins; the selected profile is
 * the fallback for installs that predate the remembered value
 * (selected was already persisted). A remembered profile that
 * was deleted while direct does NOT fall back to some other
 * unselected profile: with nothing selected either, this returns
 * null and the toggle stays ON with an honest message instead of
 * silently connecting a profile the user never picked.
 */
fun restorableProfileId(
    rememberedProfileId: String?,
    selectedProfileId: String?,
    existingProfileIds: Collection<String>
): String? = listOf(rememberedProfileId, selectedProfileId)
    .firstOrNull { !it.isNullOrBlank() && it in existingProfileIds }

/** What a returning VPN consent result is allowed to do. */
enum class VpnConsentOutcome {
    /** Granted, VPN still wanted: connect the pending profile. */
    CONNECT_PENDING,

    /**
     * Granted, VPN still wanted, but the pending profile was
     * lost (process death while the system dialog was up):
     * reconnect the selected profile, never fall back direct.
     */
    RECOVER_SELECTED,

    /** Denied while the VPN was still wanted: go direct. */
    GO_DIRECT,

    /**
     * Stale result: the user has since chosen direct explicitly
     * (no-VPN toggle, Privacy switch, blocked overlay — all of
     * which clear the pending profile and record "VPN not
     * desired"), or a tunnel is already connected. The result
     * must change nothing: a late grant must not resurrect the
     * VPN over an explicit Direct choice, and a late denial
     * must not tear down a live tunnel or re-run GoDirect.
     */
    IGNORE_STALE
}

/**
 * Decide a VPN consent result from the CURRENT desire/status,
 * not from what was true when the dialog was launched. The
 * pending profile alone is never enough authority to connect:
 * explicit Direct (persisted desire off, or status already
 * DIRECT) always wins over a grant that arrives afterwards.
 */
fun vpnConsentOutcome(
    consentGranted: Boolean,
    hasPendingProfile: Boolean,
    vpnDesiredOn: Boolean,
    status: VpnStatus
): VpnConsentOutcome = when {
    !vpnDesiredOn ||
        status == VpnStatus.DIRECT ||
        status == VpnStatus.CONNECTED ->
        VpnConsentOutcome.IGNORE_STALE
    consentGranted && hasPendingProfile ->
        VpnConsentOutcome.CONNECT_PENDING
    consentGranted -> VpnConsentOutcome.RECOVER_SELECTED
    else -> VpnConsentOutcome.GO_DIRECT
}
