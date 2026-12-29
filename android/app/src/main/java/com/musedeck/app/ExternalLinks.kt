package com.musedeck.app

import java.net.URI
import java.net.URLDecoder

/**
 * External links from account pages.
 *
 * Clicking a link to another site inside muse.ai must open the
 * system browser. `target="_blank"` links land in the auth-popup
 * path and script-opened windows can be swallowed, so the page gets
 * a document-start interceptor that signals through a same-origin
 * path; MainActivity validates the target and opens it outside.
 * Internal muse.ai / auth links are untouched and only http/https
 * ever leaves the app.
 */
object ExternalLinks {
    const val SIGNAL_PREFIX = "/__muse-deck-external/"

    private val IN_APP_HOSTS = listOf(
        "muse.ai",
        "accounts.google.com",
        "www.google.com",
        "facebook.com",
        "appleid.apple.com",
        "login.microsoftonline.com",
        "meta.com",
        "instagram.com",
        "metaaiusercontent.com"
    )

    fun isInAppHost(host: String?): Boolean {
        if (host == null) return false
        // "muse.ai." (titik akar FQDN) adalah host yang sama; tanpa
        // ini tautan internal terlempar ke browser sistem.
        val h = host.lowercase().trimEnd('.')
        return IN_APP_HOSTS.any { h == it || h.endsWith(".$it") }
    }

    /** URL safe to hand to the system browser, or null to refuse. */
    fun externalTarget(raw: String): String? {
        val uri = try {
            URI(raw)
        } catch (e: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return null
        if (isInAppHost(uri.host)) return null
        val host = uri.host ?: return null
        if (isPrivateOrLoopbackHost(host)) return null
        return raw
    }

    private fun isPrivateOrLoopbackHost(raw: String): Boolean {
        val host = raw.lowercase().trimEnd('.').trim('[', ']')
        if (host == "localhost" || host.endsWith(".local") ||
            host.endsWith(".internal") || host == "::1"
        ) return true
        val parts = host.split(".").map { it.toIntOrNull() }
        if (parts.size == 4 && parts.all { it != null && it in 0..255 }) {
            val a = parts[0]!!; val b = parts[1]!!
            return a == 10 || a == 127 || a == 0 ||
                (a == 172 && b in 16..31) || (a == 192 && b == 168) ||
                (a == 169 && b == 254) || (a == 100 && b in 64..127)
        }
        return host.startsWith("fe80:") || host.startsWith("fc") ||
            host.startsWith("fd")
    }

    fun isSignalPath(path: String?): Boolean =
        path?.startsWith(SIGNAL_PREFIX) == true

    /**
     * Sinyal tautan eksternal hanya boleh membuka browser sistem
     * bila berasal dari halaman dalam-aplikasi (muse.ai/login)
     * atau dari ketukan pengguna sungguhan. Halaman luar yang
     * kebetulan termuat di WebView akun (redirect otomatis) tidak
     * boleh melempar pengguna ke situs sembarang tanpa ketukan
     * hanya dengan menavigasi ke path sinyal.
     */
    fun shouldOpenSignal(sourceHost: String?, hasGesture: Boolean): Boolean =
        isInAppHost(sourceHost) || hasGesture

    /** Decode a signal path back into the validated external URL. */
    fun parseSignal(path: String?): String? {
        if (!isSignalPath(path)) return null
        val encoded = path!!.removePrefix(SIGNAL_PREFIX)
        val decoded = try {
            URLDecoder.decode(encoded, "UTF-8")
        } catch (e: Exception) {
            return null
        }
        return externalTarget(decoded)
    }

    /** Document-start interceptor, appended to the isolation script. */
    val initScript: String = """
(function () {
  if (window.top !== window.self) return;
  if (window.__museDeckExternalLinks) return;
  window.__museDeckExternalLinks = true;
  var IN_APP = ['muse.ai','accounts.google.com','www.google.com',
    'facebook.com','appleid.apple.com','login.microsoftonline.com',
    'meta.com','instagram.com','metaaiusercontent.com'];
  function isExternal(raw) {
    try {
      var u = new URL(raw, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      var host = u.hostname.toLowerCase().replace(/\.+$/, '');
      for (var i = 0; i < IN_APP.length; i++) {
        if (host === IN_APP[i] || host.endsWith('.' + IN_APP[i])) return null;
      }
      return u.href;
    } catch (e) { return null; }
  }
  function signal(href) {
    location.assign('/__muse-deck-external/' + encodeURIComponent(href));
  }
  document.addEventListener('click', function (event) {
    // Klik biasa, Ctrl/Cmd-klik, dan Shift-klik sama-sama tautan
    // keluar: jangan biarkan WebView membukanya di dalam akun.
    if (event.defaultPrevented || event.button !== 0) return;
    var node = event.target;
    while (node && node.tagName !== 'A') node = node.parentElement;
    if (!node || !node.href) return;
    if (node.hasAttribute('download')) return;
    var href = isExternal(node.href);
    if (!href) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.isTrusted) return;
    signal(href);
  }, true);
  document.addEventListener('auxclick', function (event) {
    if (event.defaultPrevented || event.button !== 1) return;
    var node = event.target;
    while (node && node.tagName !== 'A') node = node.parentElement;
    if (!node || !node.href || node.hasAttribute('download')) return;
    var href = isExternal(node.href);
    if (!href) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.isTrusted) return;
    signal(href);
  }, true);
  var nativeOpen = window.open;
  window.open = function (url) {
    if (url) {
      var href = isExternal(String(url));
      if (href) {
        if (navigator.userActivation && navigator.userActivation.isActive) {
          signal(href);
        }
        return null;
      }
    }
    return nativeOpen.apply(window, arguments);
  };
})();
""".trimIndent()
}
