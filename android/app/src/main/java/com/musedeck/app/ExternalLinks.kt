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

    /**
     * Dokumen Space Muse adalah iframe blob: di dalam
     * muse.ai (origin opak, sandbox); about:blank/srcdoc dan
     * data: adalah dokumen awal/tertanam halaman. Membatalkan
     * navigasi subframe ini membuat Space gagal dimuat.
     *
     * Ketat: hanya SUBFRAME yang boleh — tidak pernah frame
     * utama, tidak pernah popup. blob: hanya bila origin
     * dalamnya muse.ai/subdomainnya atau
     * metaaiusercontent.com/subdomainnya (domain Space
     * terbit); about: hanya blank/srcdoc; data: hanya
     * subframe. Semua bentuk lain ditolak di tempat (tidak
     * dilempar ke browser sistem).
     *
     * Catatan paritas desktop: extlink.rs (navigation_outcome)
     * mengizinkan about:/data:/blob: di frame mana pun karena
     * callback desktop tidak membedakan frame; Android punya
     * isForMainFrame, jadi Android sengaja lebih ketat.
     */
    fun allowInAppDocument(
        rawUrl: String?,
        isMainFrame: Boolean,
        isPopup: Boolean
    ): Boolean {
        if (rawUrl.isNullOrEmpty() || isMainFrame || isPopup) {
            return false
        }
        val scheme = rawUrl.substringBefore(':', "")
            .lowercase()
        val rest = rawUrl.substringAfter(':', "")
        return when (scheme) {
            "blob" -> {
                // blob:https://muse.ai/<uuid> — origin dalam
                // harus https muse.ai / metaaiusercontent.
                val inner = try {
                    URI(rest)
                } catch (e: Exception) {
                    return false
                }
                if (inner.scheme?.lowercase() != "https") {
                    return false
                }
                val host = inner.host?.lowercase()
                    ?.trimEnd('.') ?: return false
                host == "muse.ai" || host.endsWith(".muse.ai") ||
                    host == "metaaiusercontent.com" ||
                    host.endsWith(".metaaiusercontent.com")
            }
            "about" -> {
                val target = rest.substringBefore('#')
                    .substringBefore('?').lowercase()
                target == "blank" || target == "srcdoc"
            }
            "data" -> rest.isNotEmpty()
            else -> false
        }
    }

    /** Skema dokumen tertanam yang ditolak di luar subframe. */
    fun isEmbeddedDocumentScheme(scheme: String?): Boolean =
        scheme?.lowercase() in setOf("about", "data", "blob")

    fun isInAppHost(host: String?): Boolean {
        if (host == null) return false
        // "muse.ai." (titik akar FQDN) adalah host yang sama; tanpa
        // ini tautan internal terlempar ke browser sistem.
        val h = host.lowercase().trimEnd('.')
        return IN_APP_HOSTS.any { h == it || h.endsWith(".$it") }
    }

    /**
     * OAuth authorize URL penyedia connector/MCP: https ke host
     * luar dengan `redirect_uri` yang kembali ke muse.ai (atau
     * subdomainnya) dan parameter authorize (client_id /
     * response_type / code_challenge), atau path authorize yang
     * dikenal dengan redirect_uri seperti itu. URL ini TIDAK
     * boleh dilempar ke browser sistem: callback-nya harus
     * mendarat di sesi akun + rute VPN yang sama, di popup /
     * frame utama dalam aplikasi (issue #5). Semua redirect_uri
     * harus ke muse.ai — satu saja ke host lain, tolak.
     * Kembaran: isOAuthAuthorize di initScript di bawah dan
     * is_oauth_authorize_url di extlink.rs; jaga ketiganya sinkron.
     */
    fun isOAuthAuthorizeUrl(raw: String?): Boolean {
        if (raw.isNullOrEmpty()) return false
        val uri = try {
            URI(raw)
        } catch (e: Exception) {
            return false
        }
        if (uri.scheme?.lowercase() != "https") return false
        if (uri.userInfo != null) return false
        val host = uri.host ?: return false
        if (isPrivateOrLoopbackHost(host)) return false
        val params = mutableMapOf<String, MutableList<String>>()
        val query = uri.rawQuery ?: return false
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val name = try {
                URLDecoder.decode(pair.substringBefore('='), "UTF-8")
            } catch (e: Exception) {
                return false
            }
            val value = try {
                URLDecoder.decode(
                    pair.substringAfter('=', ""), "UTF-8"
                )
            } catch (e: Exception) {
                return false
            }
            params.getOrPut(name) { mutableListOf() }.add(value)
        }
        val redirects = params["redirect_uri"] ?: return false
        if (redirects.isEmpty()) return false
        for (redirect in redirects) {
            val target = try {
                URI(redirect)
            } catch (e: Exception) {
                return false
            }
            if (target.scheme?.lowercase() != "https") return false
            if (target.userInfo != null) return false
            val targetHost = target.host?.lowercase()
                ?.trimEnd('.') ?: return false
            if (targetHost != "muse.ai" &&
                !targetHost.endsWith(".muse.ai")
            ) return false
        }
        if (listOf("client_id", "response_type", "code_challenge")
                .any { name -> params[name]?.any { it.isNotEmpty() } == true }
        ) return true
        val path = (uri.rawPath ?: "").lowercase()
        return OAUTH_AUTHORIZE_PATH.containsMatchIn(path)
    }

    private val OAUTH_AUTHORIZE_PATH = Regex(
        "(^|/)(oauth2?/(v[0-9]+/)?(authorize|auth)" +
            "|authorize|auth/authorize)(/|$)"
    )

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
        // Authorize connector/MCP tetap di aplikasi (issue #5):
        // sinyal tautan eksternal pun tidak boleh melemparnya.
        if (isOAuthAuthorizeUrl(raw)) return null
        val host = uri.host ?: return null
        if (isPrivateOrLoopbackHost(host)) return null
        return raw
    }

    private fun isPrivateOrLoopbackHost(raw: String): Boolean {
        val host = raw.lowercase().trimEnd('.').trim('[', ']')
        if (host == "localhost" || host.endsWith(".localhost") ||
            host.endsWith(".local") || host.endsWith(".internal")
        ) return true
        // Canonical bytes (IPv4-mapped folded): string prefixes
        // missed ::ffff:192.168.1.1, NAT64-embedded private,
        // documentation, multicast, benchmarking, fe81::/10.
        // Desktop extlink.rs parity.
        val bytes = IpProbe.canonicalIp(host) ?: return false
        fun v4NonGlobal(b: ByteArray, off: Int): Boolean {
            val a = b[off].toInt() and 0xff
            val c = b[off + 1].toInt() and 0xff
            return a == 0 || a == 10 || a == 127 ||
                (a == 172 && c in 16..31) || (a == 192 && c == 168) ||
                (a == 169 && c == 254) || (a == 100 && c in 64..127) ||
                (a == 198 && c in 18..19) ||
                (a == 192 && c == 0) || (a == 198 && c == 51) ||
                (a == 203 && c == 0) || a >= 224
        }
        if (bytes.size == 4) return v4NonGlobal(bytes, 0)
        val seg = IntArray(8) {
            ((bytes[it * 2].toInt() and 0xff) shl 8) or
                (bytes[it * 2 + 1].toInt() and 0xff)
        }
        if (seg.all { it == 0 }) return true // ::
        if (seg.copyOfRange(0, 7).all { it == 0 } && seg[7] == 1) {
            return true // ::1
        }
        if (seg[0] in 0xfe80..0xfebf) return true // link-local /10
        if (seg[0] and 0xfe00 == 0xfc00) return true // ULA
        if (seg[0] and 0xff00 == 0xff00) return true // multicast
        if (seg[0] == 0x2001 && seg[1] == 0x0db8) return true // doc
        val nat64 = (seg.copyOfRange(0, 6)
            .contentEquals(intArrayOf(0x64, 0xff9b, 0, 0, 0, 0))) ||
            (seg[0] == 0x64 && seg[1] == 0xff9b && seg[2] == 1)
        if (nat64) return v4NonGlobal(bytes, 12)
        return false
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

    /**
     * Decode a signal path back into the validated external
     * URL. The per-WebView [nonce] lives only in the init
     * script closure: page script navigating straight to the
     * signal path (no tap) cannot forge it and bounce the
     * system browser — on the real IP — to an attacker URL.
     */
    fun parseSignal(path: String?, nonce: String): String? {
        if (!isSignalPath(path) || nonce.isEmpty()) return null
        val rest = path!!.removePrefix(SIGNAL_PREFIX)
        if (!rest.startsWith("$nonce/")) return null
        val encoded = rest.removePrefix("$nonce/")
        val decoded = try {
            URLDecoder.decode(encoded, "UTF-8")
        } catch (e: Exception) {
            return null
        }
        return externalTarget(decoded)
    }

    /** Document-start interceptor, appended to the isolation script. */
    fun initScript(nonce: String): String = """
(function () {
  var NONCE = '$nonce';
  if (window.top !== window.self) return;
  if (window.__museDeckExternalLinks) return;
  window.__museDeckExternalLinks = true;
  var IN_APP = ['muse.ai','accounts.google.com','www.google.com',
    'facebook.com','appleid.apple.com','login.microsoftonline.com',
    'meta.com','instagram.com','metaaiusercontent.com'];
  function isInAppHost(host) {
    host = String(host || '').toLowerCase().replace(/\.+$/, '');
    for (var i = 0; i < IN_APP.length; i++) {
      if (host === IN_APP[i] || host.endsWith('.' + IN_APP[i])) return true;
    }
    return false;
  }
  function isOAuthAuthorize(u) {
    // Connector/MCP login: a provider authorize URL whose
    // redirect_uri returns to muse.ai must stay in-app, or the
    // callback lands in the system browser without the account
    // session / VPN route (issue #5). Twin of
    // ExternalLinks.isOAuthAuthorizeUrl / extlink.rs
    // is_oauth_authorize_url — keep all three in sync.
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    var host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') ||
        host.endsWith('.local') || host.endsWith('.internal')) return false;
    var ip = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (ip) {
      var a = +ip[1], b = +ip[2];
      if (a === 10 || a === 127 || a === 0 ||
          (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && b === 168) || (a === 169 && b === 254) ||
          (a === 100 && b >= 64 && b <= 127)) return false;
    }
    if (host.indexOf(':') >= 0 && (host === '::1' ||
        host.indexOf('fe80:') === 0 || host.indexOf('fc') === 0 ||
        host.indexOf('fd') === 0)) return false;
    var redirects = u.searchParams.getAll('redirect_uri');
    if (!redirects.length) return false;
    for (var i = 0; i < redirects.length; i++) {
      try {
        var r = new URL(redirects[i]);
        var rh = r.hostname.toLowerCase().replace(/\.+$/, '');
        if (r.protocol !== 'https:' || r.username || r.password ||
            (rh !== 'muse.ai' && !rh.endsWith('.muse.ai'))) return false;
      } catch (e) { return false; }
    }
    if (u.searchParams.get('client_id') ||
        u.searchParams.get('response_type') ||
        u.searchParams.get('code_challenge')) return true;
    return /(^|\/)(oauth2?\/(v[0-9]+\/)?(authorize|auth)|authorize|auth\/authorize)(\/|$)/.test(u.pathname.toLowerCase());
  }
  // Only in-app pages signal external links. On a provider page
  // (connector/MCP authorize popup) intercepting clicks would
  // dead-end or throw the flow to the system browser; native
  // navigation handling owns those pages.
  if (!isInAppHost(location.hostname) &&
      location.hostname !== '127.0.0.1' &&
      location.hostname !== 'localhost') return;
  function isExternal(raw) {
    try {
      var u = new URL(raw, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (isInAppHost(u.hostname)) return null;
      if (isOAuthAuthorize(u)) return null;
      return u.href;
    } catch (e) { return null; }
  }
  function signal(href) {
    location.assign('/__muse-deck-external/' + NONCE + '/' + encodeURIComponent(href));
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
