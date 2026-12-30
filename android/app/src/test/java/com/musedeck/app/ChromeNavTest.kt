package com.musedeck.app

import org.junit.Assert.assertEquals
import org.junit.Test

/** Clean-fullscreen chrome decisions (ChromeNav.kt). */
class ChromeNavTest {

    @Test
    fun swipeUpHidesSwipeDownShows() {
        assertEquals(
            NavAction.HIDE, navActionForSwipe(0f, -80f, 72f)
        )
        assertEquals(
            NavAction.SHOW, navActionForSwipe(0f, 80f, 72f)
        )
    }

    @Test
    fun smallOrHorizontalGesturesKeepNav() {
        assertEquals(
            NavAction.KEEP, navActionForSwipe(0f, -20f, 72f)
        )
        assertEquals(
            NavAction.KEEP, navActionForSwipe(200f, -80f, 72f)
        )
        assertEquals(
            NavAction.KEEP, navActionForSwipe(0f, -80f, 0f)
        )
    }

    @Test
    fun keyboardHidesAndOnlyItsOwnHideRestores() {
        assertEquals(
            NavAction.HIDE,
            navActionForKeyboard(
                imeVisible = true,
                navVisible = true,
                hiddenByKeyboard = false
            )
        )
        assertEquals(
            NavAction.SHOW,
            navActionForKeyboard(
                imeVisible = false,
                navVisible = false,
                hiddenByKeyboard = true
            )
        )
        // User hid it by scrolling: keyboard close must not
        // resurrect it.
        assertEquals(
            NavAction.KEEP,
            navActionForKeyboard(
                imeVisible = false,
                navVisible = false,
                hiddenByKeyboard = false
            )
        )
        // Keyboard opens again over a visible nav: hide again.
        // (A manual show while typing clears hiddenByKeyboard
        // in the activity and no insets event refires, so the
        // nav stays until the keyboard state changes.)
        assertEquals(
            NavAction.HIDE,
            navActionForKeyboard(
                imeVisible = true,
                navVisible = true,
                hiddenByKeyboard = true
            )
        )
    }

    @Test
    fun routeIndicatorNeverReadsSaferThanRoute() {
        assertEquals(
            RouteIndicatorState.BLOCKED,
            routeIndicatorState(VpnStatus.CONNECTING, true)
        )
        assertEquals(
            RouteIndicatorState.BLOCKED,
            routeIndicatorState(VpnStatus.FAILED, true)
        )
        assertEquals(
            RouteIndicatorState.DIRECT,
            routeIndicatorState(VpnStatus.DIRECT, true)
        )
        assertEquals(
            RouteIndicatorState.VERIFIED,
            routeIndicatorState(VpnStatus.CONNECTED, true)
        )
        assertEquals(
            RouteIndicatorState.UNPROVEN,
            routeIndicatorState(VpnStatus.CONNECTED, false)
        )
    }
}
