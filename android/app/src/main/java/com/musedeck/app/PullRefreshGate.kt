package com.musedeck.app

/**
 * Keputusan tarik-untuk-menyegarkan. Murni (tanpa kelas Android)
 * supaya bisa diuji di JVM: satu gesture hanya memicu sekali, hanya
 * bila konten sedang di posisi paling atas, dan hanya setelah jari
 * turun melewati ambang.
 */
class PullRefreshGate(private val thresholdPx: Float) {
    private var startY = 0f
    private var armed = false
    private var fired = false

    /**
     * Jari menyentuh layar. [contentAtTop] false berarti konten bisa
     * di-scroll ke atas, jadi tarikan ini untuk menggulir, bukan
     * untuk menyegarkan.
     */
    fun onDown(rawY: Float, contentAtTop: Boolean) {
        startY = rawY
        armed = contentAtTop
        fired = false
    }

    /** @return true tepat sekali bila gesture ini melewati ambang. */
    fun onMove(rawY: Float): Boolean {
        if (!armed || fired) return false
        if (rawY - startY <= thresholdPx) return false
        fired = true
        return true
    }

    fun onEnd() {
        armed = false
    }
}
