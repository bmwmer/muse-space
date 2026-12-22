package com.musedeck.app

import android.app.Application
import androidx.appcompat.app.AppCompatDelegate

/**
 * Tema gelap saja: seluruh aplikasi selalu memakai varian
 * `values-night`, apa pun setelan tema HP. Dipasang sekali di
 * Application.onCreate supaya Activity, dialog, dan WebView
 * mewarisi mode yang sama sejak awal (tanpa recreation).
 */
class MuseDeckApp : Application() {
    override fun onCreate() {
        super.onCreate()
        AppCompatDelegate.setDefaultNightMode(
            AppCompatDelegate.MODE_NIGHT_YES
        )
    }
}
