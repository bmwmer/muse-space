package com.musedeck.app

/**
 * Email login per akun + autofill field email di muse.ai.
 *
 * Aturan keras:
 * - Hanya email yang disimpan (per akun, bisa dimatikan/dihapus).
 *   Password TIDAK pernah disimpan, ditanya, atau diisi aplikasi.
 * - Autofill hanya di host muse.ai, hanya field email/username,
 *   hanya bila field masih kosong (tidak menimpa ketikan pengguna).
 * - Modul murni (tanpa Android) supaya bisa di-unit-test.
 */

/** Normalisasi email: trim + lowercase. Null bila tidak valid. */
fun normalizeEmail(raw: String?): String? {
    val email = raw?.trim()?.lowercase() ?: return null
    if (email.isEmpty() || email.length > 254) return null
    if (email.any { it.isWhitespace() || it.isISOControl() }) return null
    val parts = email.split("@")
    if (parts.size != 2) return null
    val (local, domain) = parts
    if (local.isEmpty() || local.length > 64) return null
    if (local.startsWith(".") || local.endsWith(".") || ".." in local) return null
    if (!local.all { it.isLetterOrDigit() || it in "._%+-" }) return null
    if (domain.isEmpty() || "." !in domain) return null
    if (domain.startsWith(".") || domain.endsWith(".") || ".." in domain) return null
    val labels = domain.split(".")
    if (labels.any { label ->
            label.isEmpty() || label.length > 63 ||
                label.startsWith("-") || label.endsWith("-") ||
                !label.all { it.isLetterOrDigit() || it == '-' }
        }
    ) {
        return null
    }
    if (labels.last().length < 2 || !labels.last().all { it.isLetter() }) return null
    return email
}

/** Host yang boleh menerima autofill email: muse.ai dan subdomainnya. */
fun isAutofillHost(host: String?): Boolean {
    val h = host?.trim()?.lowercase()?.trimEnd('.') ?: return false
    return h == "muse.ai" || h.endsWith(".muse.ai")
}

/** Boleh autofill sekarang? Semua syarat harus lolos. */
fun shouldAutofillEmail(
    host: String?,
    email: String?,
    autofillEnabled: Boolean,
    trafficBlocked: Boolean
): Boolean =
    autofillEnabled && !trafficBlocked && isAutofillHost(host) &&
        normalizeEmail(email) != null

/** Escape string untuk ditanam sebagai literal JS bertanda kutip ganda. */
fun jsStringLiteral(value: String): String = buildString {
    append('"')
    for (c in value) {
        when (c) {
            '"' -> append("\\\"")
            '\\' -> append("\\\\")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            '<' -> append("\\u003c")
            '>' -> append("\\u003e")
            '&' -> append("\\u0026")
            '\u2028' -> append("\\u2028")
            '\u2029' -> append("\\u2029")
            else -> {
                if (c.isISOControl()) {
                    append("\\u%04x".format(c.code))
                } else {
                    append(c)
                }
            }
        }
    }
    append('"')
}

/**
 * Script autofill: cari field email/username yang masih kosong, isi
 * lewat setter native (supaya framework halaman melihat perubahan),
 * lalu kirim event input/change. Field password tidak pernah disentuh.
 * Mengembalikan "filled" / "already" / "none" / "error".
 */
fun emailAutofillScript(email: String): String {
    val literal = jsStringLiteral(email)
    return """
        (function() {
          try {
            var email = $literal;
            var inputs = document.querySelectorAll('input');
            for (var i = 0; i < inputs.length; i++) {
              var el = inputs[i];
              var type = (el.getAttribute('type') || 'text').toLowerCase();
              if (type === 'password' || type === 'hidden' ||
                  type === 'checkbox' || type === 'radio' ||
                  type === 'submit' || type === 'button' ||
                  type === 'file' || el.disabled || el.readOnly) {
                continue;
              }
              var hint = ((el.getAttribute('autocomplete') || '') + ' ' +
                (el.getAttribute('name') || '') + ' ' +
                (el.id || '') + ' ' +
                (el.getAttribute('placeholder') || '')).toLowerCase();
              var looksEmail = type === 'email' ||
                hint.indexOf('email') !== -1 ||
                hint.indexOf('username') !== -1;
              if (!looksEmail) continue;
              if (el.value && el.value.trim() !== '') return 'already';
              var proto = Object.getPrototypeOf(el);
              var desc = Object.getOwnPropertyDescriptor(proto, 'value');
              if (desc && desc.set) { desc.set.call(el, email); }
              else { el.value = email; }
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return 'filled';
            }
            return 'none';
          } catch (e) {
            return 'error';
          }
        })()
    """.trimIndent()
}
