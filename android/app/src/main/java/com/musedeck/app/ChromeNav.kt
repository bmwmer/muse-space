package com.musedeck.app

/**
 * Pure decisions for the clean-fullscreen Android chrome:
 * the bottom navigation auto-hides while the user scrolls or
 * types, and the chat header carries a small route indicator
 * instead of a full-width chip row + no-VPN row.
 *
 * Kept Android-free so the rules are unit-testable without a
 * device: hiding must never trap the user (every hide has a
 * named way back in the UI), and the route indicator must
 * never read safer than the real route.
 */

/** What a chrome event wants the bottom nav to do. */
enum class NavAction { SHOW, HIDE, KEEP }

/**
 * Swipe decision from one touch gesture's travel.
 *
 * [dyPx] is finger travel since touch-down (positive = finger
 * moved down = content scrolls back up). A deliberate vertical
 * swipe up (reading further) hides the nav; a swipe down
 * brings it back. Horizontal-dominant gestures (chip rows,
 * sliders, text selection) never touch the nav, and small
 * movements (taps, jitter) keep the current state.
 */
fun navActionForSwipe(
    dxPx: Float,
    dyPx: Float,
    thresholdPx: Float
): NavAction {
    if (thresholdPx <= 0f) return NavAction.KEEP
    if (kotlin.math.abs(dxPx) > kotlin.math.abs(dyPx)) {
        return NavAction.KEEP
    }
    return when {
        dyPx <= -thresholdPx -> NavAction.HIDE
        dyPx >= thresholdPx -> NavAction.SHOW
        else -> NavAction.KEEP
    }
}

/**
 * Pending nav action during one touch gesture. The nav must
 * never toggle mid-gesture: hiding/showing it resizes the
 * page under the finger (WebView reflow, composer jump), so
 * MOVE events only record intent here and the activity
 * applies it once on release. Crossing back the other way
 * replaces the pending action; small/horizontal movement
 * keeps whatever was already recorded. A second finger
 * (pinch) cancels the gesture in the activity before this
 * is consulted again.
 */
fun navPendingForMove(
    pending: NavAction,
    dxPx: Float,
    dyPx: Float,
    thresholdPx: Float
): NavAction {
    val action = navActionForSwipe(dxPx, dyPx, thresholdPx)
    return if (action == NavAction.KEEP) pending else action
}

/**
 * Keyboard decision. Opening the keyboard hides the nav so
 * the composer keeps the height; closing it restores the nav
 * when the keyboard was what hid it — a nav the user hid by
 * scrolling in Chat/Room (or showed by hand while typing)
 * stays as the user left it. Menu tabs are the exception:
 * they always keep the nav, so arriving on one while the
 * keyboard was up with a scroll-hidden nav must still get
 * the nav back when the keyboard closes, not stay stranded
 * on a menu tab with no bottom bar.
 */
fun navActionForKeyboard(
    imeVisible: Boolean,
    navVisible: Boolean,
    hiddenByKeyboard: Boolean,
    menuTab: Boolean = false
): NavAction = when {
    imeVisible && navVisible -> NavAction.HIDE
    !imeVisible && !navVisible &&
        (hiddenByKeyboard || menuTab) ->
        NavAction.SHOW
    else -> NavAction.KEEP
}

/**
 * How the small header route indicator must read. The order
 * is safety-first: a blocked route never looks like a mere
 * warning, direct (real IP visible) never looks protected,
 * and green is reserved for a proven IP change.
 */
enum class RouteIndicatorState {
    /** Tunnel up AND public IP proven changed: green. */
    VERIFIED,

    /** Tunnel up, IP change not proven yet: amber. */
    UNPROVEN,

    /** Direct connection: real IP visible, amber warning. */
    DIRECT,

    /** Connecting/failed: traffic held fail-closed, red. */
    BLOCKED
}

fun routeIndicatorState(
    status: VpnStatus,
    ipVerified: Boolean
): RouteIndicatorState = when {
    status == VpnStatus.CONNECTING ||
        status == VpnStatus.FAILED -> RouteIndicatorState.BLOCKED
    status == VpnStatus.DIRECT -> RouteIndicatorState.DIRECT
    ipVerified -> RouteIndicatorState.VERIFIED
    else -> RouteIndicatorState.UNPROVEN
}
