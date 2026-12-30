package com.musedeck.app

import android.content.Context
import android.webkit.WebView

/**
 * WebView dengan hook arah scroll halaman. Dipakai shell untuk
 * auto-hide footer saat pengguna membaca ke bawah (scroll turun >
 * ambang) dan menampilkannya lagi saat scroll naik — supaya
 * halaman Muse memakai tinggi layar maksimal tanpa harus swipe
 * manual. Callback selalu di UI thread (onScrollChanged milik
 * WebView).
 */
class DeckWebView(context: Context) : WebView(context) {
    var onScrollDirection: ((dy: Int) -> Unit)? = null

    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) {
        super.onScrollChanged(l, t, oldl, oldt)
        val dy = t - oldt
        if (dy != 0) onScrollDirection?.invoke(dy)
    }
}
