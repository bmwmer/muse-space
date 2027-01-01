package com.musedeck.app

/**
 * In-WebView leak probe: what the Chromium network stack itself
 * sees, as opposed to the native [IpProbe] (HttpURLConnection).
 * The two can disagree — Chromium has its own DNS (including
 * DNS-over-HTTPS), its own IPv6 happy-eyeballs, and the page
 * signals (timezone/language/WebRTC) only exist inside a page —
 * so a native-only probe cannot prove the account pages are
 * contained. The probe page runs in a throwaway WebView with
 * the same isolation script and the same fail-closed intercept
 * as account pages, in the same app UID the per-app tunnel
 * covers, and reports pipe-separated fields through a bridge:
 * `ipv4|ipv6|timeZone|language|rtc` where rtc is `blocked`
 * (constructor throws), `tcp-only` (at least one candidate
 * gathered and none UDP), `udp` (a UDP candidate was exposed
 * — a leak), or empty (unmeasured: zero candidates gathered
 * proves nothing and must never read as tcp-only). Pure module: page
 * HTML, parsing, and the verdict are unit-testable without a
 * device.
 */
enum class RtcProbeMode { BLOCKED, TCP_ONLY, UDP_LEAK }

data class WebViewLeakProbe(
    val ipv4: String?,
    val ipv6: String?,
    val timeZone: String?,
    val language: String?,
    val rtcMode: RtcProbeMode?
)

fun leakProbePageHtml(): String = """
    <!doctype html><html><head><meta charset="utf-8"></head><body>
    <script>
    (function () {
      function grab(url) {
        var ctrl = ('AbortController' in window)
          ? new AbortController() : null;
        var timer = ctrl
          ? setTimeout(function () { ctrl.abort(); }, 7000) : null;
        return fetch(url, {
          credentials: 'omit', cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined
        }).then(function (r) { return r.text(); })
          .then(function (t) { return t.trim(); })
          .catch(function () { return ''; })
          .then(function (v) {
            if (timer) clearTimeout(timer);
            return v;
          });
      }
      var rtc = '';
      var rtcDone = Promise.resolve();
      try {
        var pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
        });
        var transports = {};
        var candidateCount = 0;
        rtcDone = new Promise(function (resolve) {
          var timer = setTimeout(resolve, 2500);
          pc.onicecandidate = function (e) {
            if (e.candidate) {
              candidateCount++;
              var parts = e.candidate.candidate.split(/\s+/);
              if (parts[2]) transports[parts[2].toLowerCase()] = true;
            } else {
              clearTimeout(timer);
              resolve();
            }
          };
        }).then(function () {
          // Zero candidates is unmeasured, never tcp-only:
          // gathering may simply have failed or timed out.
          rtc = transports.udp ? 'udp'
            : (candidateCount > 0 && transports.tcp ? 'tcp-only' : '');
          try { pc.close(); } catch (e) {}
        });
        pc.createDataChannel('x');
        pc.createOffer().then(function (o) {
          return pc.setLocalDescription(o);
        }).catch(function () {});
      } catch (e) { rtc = 'blocked'; }
      var tz = '';
      try {
        tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      } catch (e) {}
      var lang = '';
      try { lang = navigator.language || ''; } catch (e) {}
      Promise.all([
        grab('https://api.ipify.org'),
        grab('https://api6.ipify.org'),
        rtcDone
      ]).then(function (ips) {
        MuseDeckLeakProbe.report(
          [ips[0], ips[1], tz, lang, rtc].join('|'));
      });
    })();
    </script></body></html>
""".trimIndent()

/**
 * Parse a bridge report. Anything malformed becomes nulls, never
 * a guessed value: a probe that cannot be read proves nothing
 * and the UI must say so. IP fields must be valid literals of
 * the right family; timezone/language are length-capped plain
 * tokens (they are page-controlled strings headed for the UI).
 */
fun parseLeakProbeReport(raw: String?): WebViewLeakProbe? {
    if (raw.isNullOrBlank() || raw.length > 512) return null
    val parts = raw.split('|')
    if (parts.size != 5) return null
    fun ip(value: String, ipv6: Boolean): String? {
        val v = value.trim()
        return v.takeIf {
            IpProbe.isValidIpLiteral(it) && it.contains(':') == ipv6
        }
    }
    fun token(value: String): String? {
        val v = value.trim()
        return v.takeIf {
            it.isNotEmpty() && it.length <= 64 &&
                it.all { c -> c.isLetterOrDigit() || c in "/_+-." }
        }
    }
    return WebViewLeakProbe(
        ipv4 = ip(parts[0], ipv6 = false),
        ipv6 = ip(parts[1], ipv6 = true),
        timeZone = token(parts[2]),
        language = token(parts[3]),
        rtcMode = when (parts[4].trim()) {
            "blocked" -> RtcProbeMode.BLOCKED
            "tcp-only" -> RtcProbeMode.TCP_ONLY
            "udp" -> RtcProbeMode.UDP_LEAK
            else -> null
        }
    )
}

enum class WebViewProbeVerdict {
    /** No usable probe result; nothing is proven either way. */
    NO_PROBE,

    /** Connected and the page still sees a real (direct) IP. */
    LEAK,

    /** Connected, page IPv4 changed and IPv6 is contained. */
    CONTAINED,

    /** Connected but the page IPs do not prove containment. */
    UNPROVEN,

    /** Direct by explicit choice; page IPs are the real ones. */
    DIRECT
}

/**
 * Verdict from the page's own view. IPv6 counts as contained
 * when the page sees none (blackholed in the tunnel or no IPv6
 * exit) or sees one that is not the known direct IPv6; it is a
 * leak only when it equals the direct baseline captured before
 * the tunnel came up. Without that baseline a visible IPv6 is
 * unproven, never silently OK.
 */
fun webViewProbeVerdict(
    status: VpnStatus,
    probe: WebViewLeakProbe?,
    directIpv4: String?,
    directIpv6: String?,
    directBaselineKnown: Boolean
): WebViewProbeVerdict {
    if (probe == null) return WebViewProbeVerdict.NO_PROBE
    if (status == VpnStatus.DIRECT) return WebViewProbeVerdict.DIRECT
    if (status != VpnStatus.CONNECTED) {
        // The probe is not run while blocked (page timers are
        // frozen); a result here is stale and proves nothing.
        return WebViewProbeVerdict.NO_PROBE
    }
    if (probe.rtcMode == RtcProbeMode.UDP_LEAK) {
        return WebViewProbeVerdict.LEAK
    }
    if (IpProbe.sameIp(probe.ipv4, directIpv4)) {
        return WebViewProbeVerdict.LEAK
    }
    if (IpProbe.sameIp(probe.ipv6, directIpv6)) {
        return WebViewProbeVerdict.LEAK
    }
    val ipv4Proven = ipChangeProven(directIpv4, probe.ipv4)
    val ipv6Contained = probe.ipv6 == null ||
        (directBaselineKnown && !IpProbe.sameIp(probe.ipv6, directIpv6))
    return if (ipv4Proven && ipv6Contained) {
        WebViewProbeVerdict.CONTAINED
    } else {
        WebViewProbeVerdict.UNPROVEN
    }
}


enum class SignalVerdict { MATCH, MISMATCH, UNMEASURED }

/**
 * Timezone/language the page actually presented vs the values
 * the isolation config promised. A null expected value means
 * System mode (deliberate real values): nothing to compare,
 * so the probe reading itself is the honest display and the
 * verdict is UNMEASURED, never a checkmark. Missing probe
 * fields are likewise unmeasured, not a match.
 */
fun signalVerdict(
    probe: WebViewLeakProbe?,
    expectedTimeZone: String?,
    expectedLanguage: String?
): SignalVerdict {
    if (probe == null) return SignalVerdict.UNMEASURED
    var measured = false
    if (expectedTimeZone != null) {
        val tz = probe.timeZone ?: return SignalVerdict.UNMEASURED
        measured = true
        if (!tz.equals(expectedTimeZone, ignoreCase = true)) {
            return SignalVerdict.MISMATCH
        }
    }
    if (expectedLanguage != null) {
        val lang = probe.language ?: return SignalVerdict.UNMEASURED
        measured = true
        if (!lang.equals(expectedLanguage, ignoreCase = true)) {
            return SignalVerdict.MISMATCH
        }
    }
    return if (measured) SignalVerdict.MATCH
    else SignalVerdict.UNMEASURED
}
