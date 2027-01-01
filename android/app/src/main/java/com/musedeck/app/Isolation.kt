package com.musedeck.app

/**
 * Privacy isolation Android: timezone/bahasa yang dilihat halaman akun
 * mengikuti profil VPN (Auto), pilihan sendiri (Custom), atau sistem.
 * Modul murni (tanpa Android) supaya bisa di-unit-test.
 *
 * Batas jujur: ini spoof sinyal browser (Intl/Date/navigator) lewat
 * document-start script. Timezone yang tersimpan server-side di akun
 * Muse tidak bisa diubah aplikasi — ubah di settings akun masing-masing.
 * Geolocation diblokir di script yang sama. Kamera/mikrofon
 * diputuskan native di WebChromeClient.onPermissionRequest (dialog
 * izin per akun, hanya muse.ai); script ini melaporkan status
 * permissions.query mic/kamera sebagai "prompt" supaya situs mencoba
 * getUserMedia dan dialog native yang memutuskan — bukan "denied"
 * palsu yang membuat situs menyerah sebelum bertanya. Panggilan
 * suara jalan lewat wrapper voice (desktop ICE-TCP; Android UDP
 * lewat tunnel penuh, host LAN lokal dibuang tapi kandidat remote
 * server + TCP active lokal lolos, AEC browser dipaksa ideal)
 * dan hanya saat rute terbukti/direct eksplisit;
 * selain itu RTCPeerConnection diblokir (lihat voiceCallAllowed).
 */
enum class IsolationMode { AUTO, CUSTOM, SYSTEM }

data class IsolationSettings(
    val tzMode: IsolationMode = IsolationMode.AUTO,
    val tzCustom: String = "Asia/Singapore",
    val langMode: IsolationMode = IsolationMode.AUTO,
    val langCustom: String = "en-SG",
    /** Blokir panggilan suara sepenuhnya (opt-out eksplisit).
     *  Default false: media lewat tunnel penuh (UDP ikut).
     *  Nyala = mikrofon ditolak native, dikte ikut mati. */
    val blockVoiceCall: Boolean = false
)

data class EffectiveIsolation(
    val timeZone: String?,
    val language: String?,
    val blockVoiceCall: Boolean = false
)

/**
 * Panggilan suara hanya boleh saat rute jujur: tunnel CONNECTED
 * dengan IP terbukti berganti, atau mode Direct/no-VPN eksplisit
 * (VPN tidak diinginkan). Rute diinginkan tapi belum terbukti,
 * CONNECTING, FAILED, atau blokir penuh user = RTC diblokir
 * (fail-closed), supaya media TCP tidak keluar di luar rute yang
 * sedang ditahan.
 */
fun voiceCallAllowed(
    status: VpnStatus,
    vpnDesiredOn: Boolean,
    ipProven: Boolean,
    blockVoiceCall: Boolean
): Boolean {
    if (blockVoiceCall) return false
    return when (status) {
        VpnStatus.CONNECTED -> ipProven
        VpnStatus.DIRECT -> !vpnDesiredOn
        VpnStatus.CONNECTING, VpnStatus.FAILED -> false
    }
}

/**
 * Token negara/kota di nama profil / endpoint -> zona IANA +
 * bahasa. Twin of desktop PLACES (isolation.rs): same places,
 * same tokens, same detection — keep in sync
 * (tests/qa-android-sweep-2026-12-30.test.mjs extracts both).
 */
private val LOCATION_HINTS: List<Triple<List<String>, String, String>> = listOf(
    Triple(listOf("singapore", "sg", "sin"), "Asia/Singapore", "en-SG"),
    Triple(listOf("sydney", "syd", "australia", "au"), "Australia/Sydney", "en-AU"),
    Triple(listOf("melbourne", "mel"), "Australia/Melbourne", "en-AU"),
    Triple(listOf("perth", "per"), "Australia/Perth", "en-AU"),
    Triple(listOf("brisbane", "bne"), "Australia/Brisbane", "en-AU"),
    Triple(listOf("auckland", "new zealand", "nz"), "Pacific/Auckland", "en-NZ"),
    Triple(listOf("tokyo", "japan", "jp", "nrt", "hnd"), "Asia/Tokyo", "ja-JP"),
    Triple(listOf("seoul", "korea", "kr", "icn"), "Asia/Seoul", "ko-KR"),
    Triple(listOf("hong kong", "hk", "hkg"), "Asia/Hong_Kong", "en-HK"),
    Triple(listOf("taipei", "taiwan", "tw", "tpe"), "Asia/Taipei", "zh-TW"),
    Triple(listOf("kuala lumpur", "malaysia", "my", "kul"), "Asia/Kuala_Lumpur", "en-MY"),
    Triple(listOf("jakarta", "indonesia", "id", "cgk"), "Asia/Jakarta", "id-ID"),
    Triple(listOf("bangkok", "thailand", "th", "bkk"), "Asia/Bangkok", "th-TH"),
    Triple(listOf("manila", "philippines", "ph", "mnl"), "Asia/Manila", "en-PH"),
    Triple(listOf("ho chi minh", "saigon", "vietnam", "vn", "sgn"), "Asia/Ho_Chi_Minh", "vi-VN"),
    Triple(listOf("mumbai", "india", "in", "bom", "delhi", "del"), "Asia/Kolkata", "en-IN"),
    Triple(listOf("dubai", "uae", "ae", "dxb"), "Asia/Dubai", "en-AE"),
    Triple(listOf("london", "united kingdom", "uk", "gb", "lhr"), "Europe/London", "en-GB"),
    Triple(listOf("dublin", "ireland", "ie", "dub"), "Europe/Dublin", "en-IE"),
    Triple(listOf("paris", "france", "fr", "cdg"), "Europe/Paris", "fr-FR"),
    Triple(listOf("berlin", "frankfurt", "germany", "de", "fra", "ber"), "Europe/Berlin", "de-DE"),
    Triple(listOf("amsterdam", "netherlands", "nl", "ams"), "Europe/Amsterdam", "nl-NL"),
    Triple(listOf("bucharest", "romania", "ro", "otp"), "Europe/Bucharest", "ro-RO"),
    Triple(listOf("warsaw", "poland", "pl", "waw"), "Europe/Warsaw", "pl-PL"),
    Triple(listOf("oslo", "norway", "no", "osl"), "Europe/Oslo", "nb-NO"),
    Triple(listOf("mexico city", "mexico", "mx", "mex"), "America/Mexico_City", "es-MX"),
    Triple(listOf("zurich", "switzerland", "ch", "zrh"), "Europe/Zurich", "de-CH"),
    Triple(listOf("stockholm", "sweden", "se", "arn"), "Europe/Stockholm", "sv-SE"),
    Triple(listOf("madrid", "spain", "es", "mad"), "Europe/Madrid", "es-ES"),
    Triple(listOf("rome", "milan", "italy", "it", "mxp"), "Europe/Rome", "it-IT"),
    Triple(listOf("new york", "nyc", "jfk", "ewr", "ashburn", "iad", "united states", "usa", "us"), "America/New_York", "en-US"),
    Triple(listOf("chicago", "ord", "dallas", "dal", "dfw"), "America/Chicago", "en-US"),
    Triple(listOf("denver", "den", "phoenix", "phx"), "America/Denver", "en-US"),
    Triple(listOf("los angeles", "lax", "san jose", "sjc", "seattle", "sea", "san francisco", "sfo"), "America/Los_Angeles", "en-US"),
    Triple(listOf("toronto", "canada", "ca", "yyz", "vancouver", "yvr"), "America/Toronto", "en-CA"),
    Triple(listOf("sao paulo", "brazil", "br", "gru"), "America/Sao_Paulo", "pt-BR"),
    Triple(listOf("johannesburg", "south africa", "za", "jnb"), "Africa/Johannesburg", "en-ZA"),
    Triple(listOf("utc"), "UTC", "en-US")
)

/**
 * Tokens that are also ordinary English words. In a profile
 * *name* they only count in uppercase code form ("NO-FREE",
 * "IN - Mumbai"); lowercase/titlecase is prose ("My VPN -
 * Amsterdam" is Amsterdam, not Kuala Lumpur). In an endpoint
 * host they are structured codes and count as-is. Desktop
 * AMBIGUOUS_TOKENS twin.
 */
private val AMBIGUOUS_TOKENS = setOf(
    "in", "it", "my", "no", "per", "sea", "mad", "ber", "del"
)

/**
 * Detect the place a VPN profile points at: endpoint host
 * first (structured provider hostname, e.g. "sin-17.example"),
 * then the profile name ("SG - Laksa"). Tokens match on word
 * boundaries ("single" is not Singapore, "Super" is not
 * Perth); when several places match, the earliest mention
 * wins ("Amsterdam via Singapore" exits in Amsterdam).
 * Desktop detect_place twin.
 */
fun detectLocation(
    profileName: String?,
    endpoint: String?
): Pair<String, String>? =
    detectIn(endpoint, structured = true)
        ?: detectIn(profileName, structured = false)

private fun detectIn(
    text: String?,
    structured: Boolean
): Pair<String, String>? {
    if (text.isNullOrBlank()) return null
    // (word, position, was-uppercase) in original case.
    val words = mutableListOf<Triple<String, Int, Boolean>>()
    var start: Int? = null
    for (i in 0..text.length) {
        val c = if (i < text.length) text[i] else ' '
        if (c.isLetterOrDigit()) {
            if (start == null) start = i
        } else if (start != null) {
            val word = text.substring(start, i)
            val uppercase = word.any { it.isLetter() } &&
                word.none { it.isLowerCase() }
            words.add(Triple(word.lowercase(), start, uppercase))
            start = null
        }
    }
    val lowered = text.lowercase()
    // Best match: earliest position, then longest token.
    var bestPos = Int.MAX_VALUE
    var bestLen = -1
    var best: Pair<String, String>? = null
    fun consider(pos: Int, tokenLen: Int, zone: String, lang: String) {
        if (pos < bestPos || (pos == bestPos && tokenLen > bestLen)) {
            bestPos = pos
            bestLen = tokenLen
            best = zone to lang
        }
    }
    for ((tokens, zone, lang) in LOCATION_HINTS) {
        for (token in tokens) {
            if (token.contains(' ')) {
                val pos = lowered.indexOf(token)
                if (pos >= 0) consider(pos, token.length, zone, lang)
            } else {
                for ((word, pos, uppercase) in words) {
                    if (word == token &&
                        (structured || uppercase ||
                            token !in AMBIGUOUS_TOKENS)
                    ) {
                        consider(pos, token.length, zone, lang)
                    }
                }
            }
        }
    }
    return best
}

private val ZONE_RE = Regex("^[A-Za-z_]+(/[A-Za-z_+-]+){0,2}$")
private val LANG_RE = Regex("^[a-z]{2,3}(-[A-Za-z]{2,4})?$")

fun sanitizeZone(value: String, fallback: String = "UTC"): String =
    value.trim().takeIf { it == "UTC" || ZONE_RE.matches(it) } ?: fallback

fun sanitizeLanguage(value: String, fallback: String = "en-US"): String =
    value.trim().takeIf { LANG_RE.matches(it) } ?: fallback

/**
 * Nilai efektif. Auto selalu ikut lokasi profil VPN terpilih — termasuk
 * saat VPN mati/Direct — supaya timezone+bahasa selalu sepasang dari
 * profil yang sama (bug v0.3.0: timezone sistem bocor di samping bahasa
 * profil). Auto TIDAK PERNAH menampilkan timezone/bahasa sistem asli:
 * tanpa profil sama sekali, atau lokasi tak terdeteksi, pakai pasangan
 * netral UTC/en-US sampai user memilih profil. Nilai sistem hanya
 * muncul bila user sengaja memilih mode System.
 */
fun effectiveIsolation(
    settings: IsolationSettings,
    @Suppress("UNUSED_PARAMETER") vpnDesired: Boolean,
    profileName: String?,
    endpoint: String?
): EffectiveIsolation {
    val detected = detectLocation(profileName, endpoint)
    val autoZone = detected?.first ?: "UTC"
    val autoLang = detected?.second ?: "en-US"
    val zone = when (settings.tzMode) {
        IsolationMode.SYSTEM -> null
        IsolationMode.CUSTOM -> sanitizeZone(settings.tzCustom)
        IsolationMode.AUTO -> autoZone
    }
    val lang = when (settings.langMode) {
        IsolationMode.SYSTEM -> null
        IsolationMode.CUSTOM -> sanitizeLanguage(settings.langCustom)
        IsolationMode.AUTO -> autoLang
    }
    return EffectiveIsolation(zone, lang, settings.blockVoiceCall)
}

/** Zona IANA yang dikenal -> kode negara 2 huruf untuk chip rute. */
private val ZONE_COUNTRY_CODES: Map<String, String> = mapOf(
    "Asia/Singapore" to "SG",
    "Australia/Sydney" to "AU",
    "Australia/Melbourne" to "AU",
    "Australia/Perth" to "AU",
    "Australia/Brisbane" to "AU",
    "Pacific/Auckland" to "NZ",
    "Asia/Tokyo" to "JP",
    "Asia/Seoul" to "KR",
    "Asia/Hong_Kong" to "HK",
    "Asia/Taipei" to "TW",
    "Asia/Kuala_Lumpur" to "MY",
    "Asia/Jakarta" to "ID",
    "Asia/Bangkok" to "TH",
    "Asia/Manila" to "PH",
    "Asia/Ho_Chi_Minh" to "VN",
    "Asia/Kolkata" to "IN",
    "Asia/Dubai" to "AE",
    "Europe/London" to "GB",
    "Europe/Dublin" to "IE",
    "Europe/Paris" to "FR",
    "Europe/Berlin" to "DE",
    "Europe/Amsterdam" to "NL",
    "Europe/Bucharest" to "RO",
    "Europe/Warsaw" to "PL",
    "Europe/Oslo" to "NO",
    "America/Mexico_City" to "MX",
    "Europe/Zurich" to "CH",
    "Europe/Stockholm" to "SE",
    "Europe/Madrid" to "ES",
    "Europe/Rome" to "IT",
    "America/New_York" to "US",
    "America/Chicago" to "US",
    "America/Denver" to "US",
    "America/Los_Angeles" to "US",
    "America/Toronto" to "CA",
    "America/Sao_Paulo" to "BR",
    "Africa/Johannesburg" to "ZA",
    "America/Vancouver" to "CA"
)

/**
 * Kode negara rute global (bukan per akun: rute VPN satu untuk
 * seluruh aplikasi). Dari timezone efektif; bila zonanya tidak
 * dikenal, dari region bahasa efektif (en-SG -> SG). Mode
 * System (keduanya null) = null: UI menampilkan "—", tidak
 * mengarang negara dari nilai asli HP.
 */
fun countryCodeForRoute(
    timeZone: String?,
    language: String?
): String? {
    ZONE_COUNTRY_CODES[timeZone]?.let { return it }
    val region = language?.substringAfter('-', "")
        ?.trim()?.uppercase()
    return region?.takeIf { it.length == 2 && it.all { c -> c.isLetter() } }
}

val COMMON_TIMEZONES = listOf(
    "UTC", "Asia/Singapore", "Australia/Sydney", "Australia/Melbourne",
    "Australia/Perth", "Australia/Brisbane", "Pacific/Auckland", "Asia/Tokyo",
    "Asia/Seoul", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Kuala_Lumpur",
    "Asia/Jakarta", "Asia/Bangkok", "Asia/Manila", "Asia/Ho_Chi_Minh",
    "Asia/Kolkata", "Asia/Dubai", "Europe/London", "Europe/Dublin",
    "Europe/Paris", "Europe/Berlin", "Europe/Amsterdam", "Europe/Bucharest",
    "Europe/Warsaw", "Europe/Oslo", "America/Mexico_City", "Europe/Zurich",
    "Europe/Stockholm", "Europe/Madrid", "Europe/Rome", "America/New_York",
    "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Toronto",
    "America/Sao_Paulo", "Africa/Johannesburg"
)

val COMMON_LANGUAGES = listOf(
    "en-US", "en-SG", "en-GB", "en-AU",
    "en-NZ", "en-MY", "en-HK", "en-PH",
    "en-IN", "en-AE", "en-IE", "en-CA",
    "en-ZA", "id-ID", "ms-MY", "ja-JP",
    "ko-KR", "zh-TW", "th-TH", "vi-VN",
    "fr-FR", "de-DE", "de-CH", "nl-NL",
    "ro-RO", "pl-PL", "nb-NO", "es-MX",
    "es-ES", "sv-SE", "it-IT", "pt-BR"
)

/**
 * Document-start script. Dijalankan sebelum script halaman.
 * - Intl.DateTimeFormat default + resolvedOptions().timeZone -> zona target
 * - Date.getTimezoneOffset -> offset zona target (dihitung dari Intl asli)
 * - navigator.language(s) -> bahasa target
 * - geolocation selalu error permission-denied; permissions.query untuk
 *   geolocation/notifications -> denied, camera/microphone -> prompt
 *   (keputusan asli di dialog native onPermissionRequest)
 * - Panggilan suara bila [voiceAllowed] (wrapper voice bersama
 *   desktop; Android UDP lewat tunnel, AEC mikrofon ideal:true);
 *   selain itu RTCPeerConnection diblokir. Default voiceAllowed
 *   false = fail-closed untuk pemanggil yang lupa menghitung rute.
 */
fun isolationScript(
    effective: EffectiveIsolation,
    voiceAllowed: Boolean = false
): String {
    val zone = effective.timeZone?.let { "'${sanitizeZone(it)}'" } ?: "null"
    val lang = effective.language?.let { "'${sanitizeLanguage(it)}'" } ?: "null"
    return """
(function () {
// __VOICE_TCP_BEGIN__
// Voice-call lane: RTCPeerConnection constrained to ICE-TCP, plus
// browser echo cancellation on microphone capture.
//
// Why: UDP media cannot be routed by Muse Deck (the forwarder is
// TCP-only SOCKS and Windows disables non-proxied UDP), so voice
// calls used to be blocked outright. Signaling is separate from
// media: the page can negotiate a direct ICE-TCP connection
// (active -> passive) while every UDP path stays closed. This
// wrapper therefore, without forcing any relay/TURN policy:
//   - drops STUN servers (their UDP binding requests would reveal
//     the real IP to the STUN server even if candidates were
//     filtered) and rewrites TURN urls to transport=tcp, in the
//     constructor AND in setConfiguration (getConfiguration is
//     re-sanitised on the way out);
//   - strips UDP ICE candidates locally (onicecandidate events,
//     createOffer/createAnswer/localDescription SDP) and remotely
//     (addIceCandidate, setRemoteDescription SDP), keeping TCP
//     host/srflx/relay candidates of every tcptype. Direction
//     matters in the Android tunnel lane below: the media server
//     advertises passive ICE-TCP candidates of type host (its
//     VIP) and the client's only local ICE-TCP candidate is the
//     TCP host tcptype active one, so a type-only host filter
//     removed both ends of the only pair (empty offer, no remote
//     target, "voice connected, audio failed" on device while
//     desktop worked). Local UDP host and TCP passive host
//     (LAN address) stay stripped there; local TCP active and
//     every remote candidate (the server's address) pass;
//   - never touches ufrag, fingerprint, codecs, or m-lines;
//   - filters UDP candidate stats out of getStats();
//   - merges echoCancellation/noiseSuppression as ideal:true into
//     getUserMedia audio constraints and audio-track
//     applyConstraints, so the browser AEC (which has the playout
//     reference) cannot be switched off by the page. Exact:false
//     is downgraded to ideal:true; deviceId and every other
//     constraint are preserved; audio:false is untouched.
// isBlocked() is consulted at construction and before offer/
// answer/remote-description/setConfiguration, so a live flip to
// blocked (full-block opt-out, route no longer proven, lock)
// closes the lane. __museDeckBlockVoiceCalls() additionally
// latches this page blocked and closes live calls, so an old
// page cannot start a new call in the gap before a reload
// installs the blocked script (Android full-block toggle).
// The wrapper prototype does NOT chain to the native
// RTCPeerConnection prototype: every native method/accessor is
// copied across as a closure-delegating wrapper, so walking
// Object.getPrototypeOf(pc) never reaches the native
// constructor. getUserMedia is locked on MediaDevices.prototype
// as well as the instance, for the same reason. Residual: a
// frame that never receives this script (possible for embedded
// frames on macOS/Linux desktop) keeps native WebRTC; the UI
// copy and docs say so honestly instead of claiming a hard
// block there.
// gumGate(constraints), when given, returns true to reject
// getUserMedia outright (stored mic/camera Block decision).
// This exact text is embedded by desktop isolation.rs and Android
// Isolation.kt; tests/voice-call.test.mjs asserts both copies are
// identical and executes them against fakes.
function installVoiceTcp(isBlocked, gumGate, allowUdp) {
  // allowUdp(): true only where UDP already rides the tunnel
  // (Android full-tunnel VPN / explicit Direct). Then media
  // behaves like a normal browser except local LAN host
  // candidates are stripped (see candidateAllowed for the
  // TCP-active exception); srflx shows the tunnel exit.
  // Desktop stays TCP-only.
  function udpAllowed() {
    try { return !!(allowUdp && allowUdp()); } catch (e) { return false; }
  }
  var OrigRTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  var OrigDesc = window.RTCSessionDescription;
  var OrigIceCandidate = window.RTCIceCandidate;
  var OrigIceEvent = window.RTCPeerConnectionIceEvent;
  var live = new Set();
  var liveAudioTracks = new Set();
  var micGeneration = 0;
  var forcedBlocked = false;
  function isBlockedNow() {
    return forcedBlocked || isBlocked();
  }

  function blockedError() {
    try {
      return new DOMException(
        'Voice call is blocked by Muse Deck privacy isolation',
        'NotAllowedError'
      );
    } catch (e) {
      var err = new Error('Voice call is blocked by Muse Deck privacy isolation');
      err.name = 'NotAllowedError';
      return err;
    }
  }

  function candidateTransport(candidate) {
    if (!candidate) return null;
    var text = String(candidate).trim();
    if (text.indexOf('a=') === 0) text = text.slice(2);
    if (text.indexOf('candidate:') !== 0) return 'unknown';
    var parts = text.split(/\s+/);
    return (parts[2] || '').toLowerCase();
  }
  function isTcpCandidate(candidate) {
    return candidateTransport(candidate) === 'tcp';
  }
  function candidateType(candidate) {
    var parts = String(candidate || '').trim().split(/\s+/);
    var at = parts.indexOf('typ');
    return at >= 0 ? (parts[at + 1] || '').toLowerCase() : '';
  }
  function candidateAllowed(candidate, isRemote) {
    if (udpAllowed()) {
      // UDP rides the full tunnel. Remote candidates are the
      // server's addresses (its passive ICE-TCP VIP is type
      // host): dropping them leaves no target to connect to,
      // and they leak nothing of ours, so every well-formed
      // remote type passes. Locally, srflx/prflx/relay show
      // the tunnel exit and pass; the TCP host tcptype active
      // candidate is the client's half of the ICE-TCP pair
      // (outbound connect, discard port) and must pass or the
      // offer carries no usable candidate at all. Local UDP
      // host and TCP passive/so host carry the LAN address
      // as a reachable endpoint and never pass; anything
      // unparseable fails closed.
      var transport = candidateTransport(candidate);
      if (transport !== 'udp' && transport !== 'tcp') return false;
      var type = candidateType(candidate);
      if (type === 'srflx' || type === 'prflx' || type === 'relay') {
        return true;
      }
      if (type !== 'host') return false;
      if (isRemote) return true;
      if (transport !== 'tcp') return false;
      // First tcptype token pair decides; a later duplicate
      // ("tcptype passive ... tcptype active") must not fake
      // an active candidate past the LAN filter.
      var tokens = String(candidate).trim().split(/\s+/);
      var at = tokens.indexOf('tcptype');
      return at >= 0 && (tokens[at + 1] || '').toLowerCase() === 'active';
    }
    // Desktop TCP-only lane, direction-aware like Android: a
    // LOCAL TCP host candidate that is not tcptype active
    // (passive/so) advertises the LAN address as a reachable
    // endpoint and never passes. The local active candidate
    // (outbound connect, discard port) and every remote
    // candidate (the media server's passive VIP) still pass,
    // so the ICE-TCP pair survives.
    if (!isTcpCandidate(candidate)) return false;
    if (isRemote) return true;
    if (candidateType(candidate) !== 'host') return true;
    var localTokens = String(candidate).trim().split(/\s+/);
    var localAt = localTokens.indexOf('tcptype');
    return localAt >= 0 &&
      (localTokens[localAt + 1] || '').toLowerCase() === 'active';
  }
  // srflx/relay candidates carry raddr/rport = the LAN address
  // they were gathered from. ICE does not need it, and the
  // server must not learn it, so it is stripped from every
  // candidate that passes, on every path.
  function sanitizeCandidate(candidate) {
    return String(candidate)
      .replace(/\s+raddr\s+\S+/gi, '')
      .replace(/\s+rport\s+\S+/gi, '');
  }
  function stripSdp(sdp, isRemote) {
    if (typeof sdp !== 'string') return sdp;
    return sdp
      .split(/\r\n|\n/)
      .filter(function (line) {
        var trimmed = line.trim();
        if (trimmed.indexOf('a=candidate:') !== 0) return true;
        return candidateAllowed(trimmed.slice(2), isRemote);
      })
      .map(function (line) {
        var trimmed = line.trim();
        if (trimmed.indexOf('a=candidate:') !== 0) return line;
        return 'a=' + sanitizeCandidate(trimmed.slice(2));
      })
      .join('\r\n');
  }
  // Trickle events carry a readonly native candidate; when
  // sanitising changes the string, hand the page a fresh
  // candidate/event pair instead of the native object.
  function sanitizeIceEvent(event) {
    var candidate = event && event.candidate;
    if (!candidate || typeof candidate.candidate !== 'string') return event;
    var clean = sanitizeCandidate(candidate.candidate);
    if (clean === candidate.candidate) return event;
    var init = {
      candidate: clean,
      sdpMid: candidate.sdpMid != null ? candidate.sdpMid : null,
      sdpMLineIndex: candidate.sdpMLineIndex != null
        ? candidate.sdpMLineIndex : null,
      usernameFragment: candidate.usernameFragment != null
        ? candidate.usernameFragment : null
    };
    if (OrigIceCandidate && OrigIceEvent) {
      try {
        return new OrigIceEvent('icecandidate', {
          candidate: new OrigIceCandidate(init)
        });
      } catch (e) {}
    }
    var plain = { candidate: init.candidate, sdpMid: init.sdpMid,
      sdpMLineIndex: init.sdpMLineIndex,
      usernameFragment: init.usernameFragment,
      relatedAddress: null, relatedPort: null };
    return { type: 'icecandidate', candidate: plain };
  }
  function stripDescription(desc, isRemote) {
    if (!desc || typeof desc.sdp !== 'string') return desc;
    var clean = { type: desc.type, sdp: stripSdp(desc.sdp, isRemote) };
    if (OrigDesc) {
      try { return new OrigDesc(clean); } catch (e) { return clean; }
    }
    return clean;
  }

  function mungeIceUrl(url) {
    if (typeof url !== 'string') return null;
    var match = /^(stun|stuns|turn|turns):/i.exec(url.trim());
    if (!match) return null;
    var scheme = match[1].toLowerCase();
    // STUN is UDP-only in practice: gathering would send binding
    // requests around the route. Direct ICE-TCP needs no STUN.
    if (scheme === 'stun' || scheme === 'stuns') return null;
    // turn: force the TCP transport, keep every other parameter.
    // turns: is TLS over TCP by definition; a transport=udp
    // parameter must not survive to be honoured by a lenient
    // stack, so strip the parameter instead of rewriting it.
    var trimmed = url.trim();
    var q = trimmed.indexOf('?');
    var base = q >= 0 ? trimmed.slice(0, q) : trimmed;
    var params = q >= 0
      ? trimmed.slice(q + 1).split('&').filter(function (p) {
          return p && p.toLowerCase().indexOf('transport=') !== 0;
        })
      : [];
    if (scheme === 'turn') params.push('transport=tcp');
    return params.length ? base + '?' + params.join('&') : base;
  }
  function mungeConfig(config) {
    if (udpAllowed()) return config;
    if (!config || typeof config !== 'object') return config;
    var clean = {};
    Object.keys(config).forEach(function (key) { clean[key] = config[key]; });
    if (Array.isArray(config.iceServers)) {
      clean.iceServers = [];
      config.iceServers.forEach(function (server) {
        if (!server || typeof server !== 'object') return;
        // Legacy singular `url` is honoured by some stacks; it
        // goes through the same sanitiser and never survives
        // unsanitised next to a clean `urls`.
        var rawUrls = server.urls !== undefined ? server.urls : server.url;
        var urls = Array.isArray(rawUrls) ? rawUrls : [rawUrls];
        var kept = [];
        urls.forEach(function (url) {
          var munged = mungeIceUrl(url);
          if (munged) kept.push(munged);
        });
        if (!kept.length) return;
        var copy = {};
        Object.keys(server).forEach(function (key) { copy[key] = server[key]; });
        delete copy.url;
        copy.urls = Array.isArray(rawUrls) ? kept : kept[0];
        clean.iceServers.push(copy);
      });
    }
    return clean;
  }

  function filterStats(report) {
    if (!report || typeof report.forEach !== 'function') return report;
    // Desktop: every UDP candidate stat goes. Android tunnel
    // lane: UDP media is legitimate, but LOCAL host candidate
    // stats still carry the LAN IP, so those (and pairs naming
    // them) go instead. Remote host stats are the server's
    // address and stay, pairs naming them included.
    var dropIds = new Set();
    report.forEach(function (stat) {
      if (!stat) return;
      if (udpAllowed()) {
        if (stat.type === 'local-candidate' &&
            stat.candidateType === 'host') dropIds.add(stat.id);
      } else if (typeof stat.protocol === 'string' &&
          stat.protocol.toLowerCase() === 'udp') {
        dropIds.add(stat.id);
      }
    });
    var hasRelated = false;
    report.forEach(function (stat) {
      if (stat && (stat.relatedAddress != null ||
                   stat.relatedPort != null)) hasRelated = true;
    });
    if (!dropIds.size && !hasRelated) return report;
    var filtered = new Map();
    report.forEach(function (stat, id) {
      if (dropIds.has(id)) return;
      if (stat && (dropIds.has(stat.localCandidateId) ||
                   dropIds.has(stat.remoteCandidateId))) return;
      if (stat && (stat.relatedAddress != null ||
                   stat.relatedPort != null)) {
        var copy = {};
        Object.keys(stat).forEach(function (key) {
          if (key !== 'relatedAddress' && key !== 'relatedPort') {
            copy[key] = stat[key];
          }
        });
        filtered.set(id, copy);
        return;
      }
      filtered.set(id, stat);
    });
    return filtered;
  }

  function patchInstance(pc) {
    var pageHandler = null;
    var wrappedListeners = new Map();
    try {
      // Non-configurable: deleting this own accessor must not
      // fall through to an unfiltered handler slot.
      Object.defineProperty(pc, 'onicecandidate', {
        configurable: false,
        enumerable: true,
        get: function () { return pageHandler; },
        set: function (handler) { pageHandler = handler; }
      });
    } catch (e) {}
    if (OrigRTC) {
      var desc = Object.getOwnPropertyDescriptor(
        OrigRTC.prototype, 'onicecandidate');
      var nativeSet = desc && desc.set;
      var filtered = function (event) {
        var candidate = event && event.candidate;
        // End-of-candidates (null) always passes; the rest
        // goes through candidateAllowed as LOCAL candidates
        // (desktop TCP-only; Android tunnel srflx/relay plus
        // TCP active, LAN host never).
        if (candidate && !candidateAllowed(candidate.candidate)) return;
        if (typeof pageHandler === 'function') {
          pageHandler.call(pc, sanitizeIceEvent(event));
        }
      };
      try {
        if (nativeSet) nativeSet.call(pc, filtered);
        else pc.addEventListener('icecandidate', filtered);
      } catch (e) {}
    }
    pc.__museDeckWrappedListeners = wrappedListeners;
    return pc;
  }

  function VoiceRTC(config) {
    if (isBlockedNow()) throw blockedError();
    if (!OrigRTC) throw blockedError();
    var pc;
    try {
      pc = Reflect.construct(OrigRTC, [mungeConfig(config)], VoiceRTC);
    } catch (e) {
      // Some engines refuse subclassing RTCPeerConnection; fall
      // back to a native instance re-prototyped onto VoiceRTC so
      // instanceof and the method overrides still hold. A genuine
      // config error simply throws again from the native ctor.
      pc = new OrigRTC(mungeConfig(config));
      try { Object.setPrototypeOf(pc, VoiceRTC.prototype); } catch (e2) {}
    }
    live.add(pc);
    return patchInstance(pc);
  }

  if (OrigRTC) {
    // Deliberately NOT chained to OrigRTC.prototype: that chain
    // handed page script the native constructor (and every
    // unwrapped native method) via Object.getPrototypeOf(pc).
    // Chain to EventTarget instead and copy every native
    // method/accessor across as a delegating wrapper below.
    var eventTargetProto = window.EventTarget &&
      window.EventTarget.prototype;
    VoiceRTC.prototype = Object.create(
      eventTargetProto || Object.prototype, {
        constructor: { value: VoiceRTC, writable: true, configurable: true }
      });
    if (typeof OrigRTC.generateCertificate === 'function') {
      var nativeGenerateCertificate = OrigRTC.generateCertificate;
      VoiceRTC.generateCertificate = function () {
        return nativeGenerateCertificate.apply(OrigRTC, arguments);
      };
    }
    var proto = VoiceRTC.prototype;
    var native = OrigRTC.prototype;
    // Capture native implementations now; page script must
    // never be able to reach or swap them later.
    var nativeFns = {};
    ['createOffer', 'createAnswer', 'setLocalDescription',
     'setRemoteDescription', 'addIceCandidate', 'getStats',
     'close', 'addEventListener', 'removeEventListener',
     'setConfiguration', 'getConfiguration'
    ].forEach(function (name) {
      if (typeof native[name] === 'function') nativeFns[name] = native[name];
    });

    function guardPromise() {
      return isBlockedNow() ? Promise.reject(blockedError()) : null;
    }
    function wrapDescriptionPromise(result, callback) {
      if (result && typeof result.then === 'function') {
        return result.then(stripDescription);
      }
      return result;
    }
    ['createOffer', 'createAnswer'].forEach(function (name) {
      proto[name] = function () {
        var blocked = guardPromise();
        if (blocked) return blocked;
        var args = Array.prototype.slice.call(arguments);
        if (typeof args[0] === 'function') {
          var success = args[0];
          args[0] = function (desc) { success(stripDescription(desc)); };
          return nativeFns[name].apply(this, args);
        }
        return wrapDescriptionPromise(nativeFns[name].apply(this, args));
      };
    });
    proto.setLocalDescription = function (desc) {
      var blocked = guardPromise();
      if (blocked) return blocked;
      if (desc && typeof desc.sdp === 'string') {
        return nativeFns.setLocalDescription.call(this, stripDescription(desc));
      }
      return nativeFns.setLocalDescription.apply(this, arguments);
    };
    proto.setRemoteDescription = function (desc) {
      var blocked = guardPromise();
      if (blocked) return blocked;
      if (desc && typeof desc.sdp === 'string') {
        return nativeFns.setRemoteDescription.call(
          this, stripDescription(desc, true));
      }
      return nativeFns.setRemoteDescription.apply(this, arguments);
    };
    proto.addIceCandidate = function (candidate) {
      var blocked = guardPromise();
      if (blocked) return blocked;
      // Coerce once: a non-string candidate whose toString()
      // flips between the check below and sanitizeCandidate
      // would smuggle a different candidate to native.
      var rawText = candidate ? candidate.candidate : null;
      var text = rawText != null ? String(rawText) : rawText;
      // Null/empty candidate is the end-of-candidates signal.
      // Remote direction: server host candidates are the call
      // target (passive ICE-TCP VIP), never a leak of ours.
      if (text && !candidateAllowed(text, true)) {
        var success = arguments[1];
        if (typeof success === 'function') {
          setTimeout(function () { success(); }, 0);
          return undefined;
        }
        return Promise.resolve();
      }
      // Forward a plain copy read once: a getter on the original
      // object could answer TCP to the check above and UDP to the
      // native WebIDL conversion (TOCTOU).
      var copy = candidate ? {
        candidate: text ? sanitizeCandidate(text) : '',
        sdpMid: candidate.sdpMid != null ? candidate.sdpMid : null,
        sdpMLineIndex: candidate.sdpMLineIndex != null ? candidate.sdpMLineIndex : null,
        usernameFragment: candidate.usernameFragment != null ? candidate.usernameFragment : null
      } : null;
      var rest = Array.prototype.slice.call(arguments, 1);
      return nativeFns.addIceCandidate.apply(this, [copy].concat(rest));
    };
    // setConfiguration re-opens the ICE server list after
    // construction; it gets exactly the constructor sanitiser
    // (STUN dropped, TURN forced to TCP), and the blocked lane
    // refuses it like an offer.
    if (nativeFns.setConfiguration) {
      proto.setConfiguration = function (config) {
        if (isBlockedNow()) throw blockedError();
        return nativeFns.setConfiguration.call(this, mungeConfig(config));
      };
    }
    if (nativeFns.getConfiguration) {
      proto.getConfiguration = function () {
        return mungeConfig(nativeFns.getConfiguration.call(this));
      };
    }
    proto.getStats = function () {
      var args = Array.prototype.slice.call(arguments);
      var selector = null;
      var callback = null;
      args.forEach(function (arg) {
        if (typeof arg === 'function') callback = arg;
        else if (arg) selector = arg;
      });
      if (callback) {
        var self = this;
        var promise = nativeFns.getStats.call(self, selector);
        if (promise && typeof promise.then === 'function') {
          promise.then(function (report) {
            callback(filterStats(report));
          }, function () { callback(new Map()); });
        }
        return undefined;
      }
      var result = nativeFns.getStats.apply(this, args);
      if (result && typeof result.then === 'function') {
        return result.then(filterStats);
      }
      return result;
    };
    proto.close = function () {
      live.delete(this);
      return nativeFns.close.apply(this, arguments);
    };
    proto.addEventListener = function (type, listener, options) {
      if (type === 'icecandidate' && typeof listener === 'function') {
        var map = this.__museDeckWrappedListeners;
        if (map && !map.has(listener)) {
          var self = this;
          map.set(listener, function (event) {
            var candidate = event && event.candidate;
            if (candidate && !candidateAllowed(candidate.candidate)) return;
            listener.call(self, sanitizeIceEvent(event));
          });
        }
        return nativeFns.addEventListener.call(
          this, type, map ? map.get(listener) : listener, options);
      }
      return nativeFns.addEventListener.apply(this, arguments);
    };
    proto.removeEventListener = function (type, listener, options) {
      if (type === 'icecandidate') {
        var map = this.__museDeckWrappedListeners;
        var wrapped = map && map.get(listener);
        if (wrapped) {
          map.delete(listener);
          return nativeFns.removeEventListener.call(
            this, type, wrapped, options);
        }
      }
      return nativeFns.removeEventListener.apply(this, arguments);
    };
    ['localDescription', 'currentLocalDescription',
     'pendingLocalDescription', 'remoteDescription',
     'currentRemoteDescription', 'pendingRemoteDescription'
    ].forEach(function (name) {
      var desc = Object.getOwnPropertyDescriptor(native, name);
      if (!desc || typeof desc.get !== 'function') return;
      var isRemote = name.indexOf('emoteDescription') >= 0;
      Object.defineProperty(proto, name, {
        configurable: true,
        enumerable: true,
        get: function () {
          return stripDescription(desc.get.call(this), isRemote);
        }
      });
    });
    // Copy every remaining native method/accessor (signaling
    // state, transceivers, data channels, on* handlers, ...)
    // as a closure-delegating wrapper. The native functions
    // themselves are never exposed, and the prototype chain
    // above this object is EventTarget, not the native
    // RTCPeerConnection prototype, so the native constructor
    // is not recoverable from an instance.
    var level = native;
    while (level && level !== Object.prototype &&
           level !== eventTargetProto) {
      var names = Object.getOwnPropertyNames(level);
      if (Object.getOwnPropertySymbols) {
        names = names.concat(Object.getOwnPropertySymbols(level));
      }
      names.forEach(function (name) {
        if (name === 'constructor') return;
        if (Object.prototype.hasOwnProperty.call(proto, name)) return;
        var desc = Object.getOwnPropertyDescriptor(level, name);
        if (!desc) return;
        if (typeof desc.get === 'function' ||
            typeof desc.set === 'function') {
          var nativeGet = desc.get;
          var nativeSet = desc.set;
          Object.defineProperty(proto, name, {
            configurable: desc.configurable,
            enumerable: desc.enumerable,
            get: nativeGet ? function () {
              return nativeGet.call(this);
            } : undefined,
            set: nativeSet ? function (value) {
              return nativeSet.call(this, value);
            } : undefined
          });
        } else if (typeof desc.value === 'function') {
          var nativeFn = desc.value;
          Object.defineProperty(proto, name, {
            configurable: desc.configurable,
            enumerable: desc.enumerable,
            writable: desc.writable,
            value: function () {
              return nativeFn.apply(this, arguments);
            }
          });
        } else {
          Object.defineProperty(proto, name, desc);
        }
      });
      level = Object.getPrototypeOf(level);
    }
  }

  function lockValue(target, name, value) {
    try {
      Object.defineProperty(target, name, {
        value: value, writable: false, configurable: false
      });
    } catch (e) {
      try { target[name] = value; } catch (e2) {}
    }
  }
  lockValue(window, 'RTCPeerConnection', VoiceRTC);
  lockValue(window, 'webkitRTCPeerConnection', VoiceRTC);
  function stopTracks(tracks) {
    tracks.forEach(function (track) {
      liveAudioTracks.delete(track);
      try { track.stop(); } catch (e) {}
    });
  }
  // A pending request rejected here never reaches the
  // camera lane, so stopping only audio would leak a live
  // camera from an audio+video stream. The rejecting lane
  // stops every track of the stream.
  function stopAllTracks(stream) {
    var tracks = [];
    try { tracks = stream.getTracks(); } catch (e) {}
    if (!tracks || !tracks.length) {
      tracks = [];
      try { tracks = tracks.concat(stream.getAudioTracks()); } catch (e) {}
      try { tracks = tracks.concat(stream.getVideoTracks()); } catch (e) {}
    }
    stopTracks(tracks);
  }
  function closeLiveCalls() {
    var pcs = Array.from(live);
    live.clear();
    // pc.close() does not stop the mic, so stop the call's own
    // sender tracks. Dictation streams (no PeerConnection)
    // survive a route flap / voice-block toggle.
    var callTracks = [];
    pcs.forEach(function (pc) {
      try {
        pc.getSenders().forEach(function (sender) {
          if (sender.track && sender.track.kind === 'audio') {
            callTracks.push(sender.track);
          }
        });
      } catch (e) {}
      try { pc.close(); } catch (e) {}
    });
    stopTracks(callTracks);
  }
  lockValue(window, '__museDeckCloseVoiceCalls', closeLiveCalls);
  // Leaving the account releases every mic track: a background
  // account holding one makes the next call fail
  // NotReadableError ("microphone unavailable, close other
  // apps") even though Deck itself is the holder. The
  // generation bump also kills a getUserMedia still pending
  // at switch time when it resolves afterwards.
  lockValue(window, '__museDeckReleaseMic', function () {
    micGeneration++;
    closeLiveCalls();
    stopTracks(Array.from(liveAudioTracks));
  });
  // Latch this page blocked AND close live calls: the old page
  // cannot start a new call while a reload installs the
  // blocked script (or while no reload happens at all).
  lockValue(window, '__museDeckBlockVoiceCalls', function () {
    forcedBlocked = true;
    closeLiveCalls();
  });

  // --- Microphone AEC: the browser canceller has the playout
  // reference, so it is the only AEC that can work for a call.
  function mergeAecValue(value) {
    if (value === undefined || value === false) return { ideal: true };
    if (value === true) return true;
    if (value && typeof value === 'object') {
      var copy = {};
      Object.keys(value).forEach(function (key) { copy[key] = value[key]; });
      if (copy.exact === false) {
        delete copy.exact;
        copy.ideal = true;
      } else if (copy.ideal === false) {
        copy.ideal = true;
      } else if (copy.exact === undefined && copy.ideal === undefined) {
        copy.ideal = true;
      }
      return copy;
    }
    return { ideal: true };
  }
  function mergeAudioConstraints(audio) {
    if (audio === true) {
      return {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true }
      };
    }
    var copy = {};
    Object.keys(audio).forEach(function (key) { copy[key] = audio[key]; });
    copy.echoCancellation = mergeAecValue(audio.echoCancellation);
    copy.noiseSuppression = mergeAecValue(audio.noiseSuppression);
    if (Array.isArray(audio.advanced)) {
      copy.advanced = audio.advanced.map(function (entry) {
        if (!entry || typeof entry !== 'object') return entry;
        var entryCopy = {};
        Object.keys(entry).forEach(function (key) {
          entryCopy[key] = entry[key];
        });
        if ('echoCancellation' in entryCopy) {
          entryCopy.echoCancellation =
            mergeAecValue(entryCopy.echoCancellation);
        }
        if ('noiseSuppression' in entryCopy) {
          entryCopy.noiseSuppression =
            mergeAecValue(entryCopy.noiseSuppression);
        }
        return entryCopy;
      });
    }
    return copy;
  }
  function mergeConstraints(constraints) {
    if (!constraints || typeof constraints !== 'object') return constraints;
    if (!constraints.audio) return constraints;
    var copy = {};
    Object.keys(constraints).forEach(function (key) {
      copy[key] = constraints[key];
    });
    copy.audio = mergeAudioConstraints(constraints.audio);
    return copy;
  }

  try {
    var mediaDevices = navigator.mediaDevices;
    var mediaDevicesProto = window.MediaDevices &&
      window.MediaDevices.prototype;
    // Capture from the prototype when there is one: locking
    // only the instance left the native function reachable (and
    // callable, AEC-free) through
    // Object.getPrototypeOf(navigator.mediaDevices).
    var origGUM = (mediaDevicesProto &&
        mediaDevicesProto.getUserMedia) ||
      (mediaDevices && mediaDevices.getUserMedia);
    if (typeof origGUM === 'function') {
      var gumWrapper = function (constraints) {
        if (gumGate && gumGate(constraints)) {
          var denied;
          try {
            denied = new DOMException('Permission denied', 'NotAllowedError');
          } catch (e) {
            denied = new Error('Permission denied');
            denied.name = 'NotAllowedError';
          }
          return Promise.reject(denied);
        }
        var generation = micGeneration;
        return origGUM.call(
          this && this.getUserMedia ? this : mediaDevices,
          mergeConstraints(constraints)).then(function (stream) {
          var tracks = [];
          try { tracks = stream.getAudioTracks(); } catch (e) {}
          if (generation !== micGeneration) {
            stopAllTracks(stream);
            var denied;
            try {
              denied = new DOMException(
                'Permission denied', 'NotAllowedError');
            } catch (e) {
              denied = new Error('Permission denied');
              denied.name = 'NotAllowedError';
            }
            throw denied;
          }
          tracks.forEach(function (track) {
            liveAudioTracks.add(track);
            track.addEventListener('ended', function () {
              liveAudioTracks.delete(track);
            });
          });
          return stream;
        });
      };
      if (mediaDevicesProto) {
        lockValue(mediaDevicesProto, 'getUserMedia', gumWrapper);
      }
      if (mediaDevices) lockValue(mediaDevices, 'getUserMedia', gumWrapper);
    }
  } catch (e) {}
  try {
    var navigatorProto = window.Navigator && window.Navigator.prototype;
    ['getUserMedia', 'webkitGetUserMedia'].forEach(function (name) {
      var legacy = (navigatorProto && navigatorProto[name]) ||
        navigator[name];
      if (typeof legacy !== 'function') return;
      var legacyWrapper = function (constraints, success, error) {
        if (gumGate && gumGate(constraints)) {
          if (typeof error === 'function') {
            setTimeout(function () { error(blockedError()); }, 0);
          }
          return;
        }
        var generation = micGeneration;
        return legacy.call(
          navigator, mergeConstraints(constraints),
          function (stream) {
            var tracks = [];
            try { tracks = stream.getAudioTracks(); } catch (e) {}
            if (generation !== micGeneration) {
              stopAllTracks(stream);
              if (typeof error === 'function') {
                error(blockedError());
              }
              return;
            }
            tracks.forEach(function (track) {
              liveAudioTracks.add(track);
            });
            if (typeof success === 'function') success(stream);
          }, error);
      };
      if (navigatorProto && navigatorProto[name]) {
        lockValue(navigatorProto, name, legacyWrapper);
      }
      if (navigator[name]) lockValue(navigator, name, legacyWrapper);
    });
  } catch (e) {}
  try {
    if (window.MediaStreamTrack &&
        window.MediaStreamTrack.prototype.applyConstraints) {
      var origApply = window.MediaStreamTrack.prototype.applyConstraints;
      lockValue(
        window.MediaStreamTrack.prototype, 'applyConstraints',
        function (constraints) {
          if (this && this.kind === 'audio') {
            var merged = mergeAudioConstraints(
              constraints && typeof constraints === 'object'
                ? constraints : {});
            return origApply.call(this, merged);
          }
          return origApply.apply(this, arguments);
        });
    }
  } catch (e) {}
}
// __VOICE_TCP_END__
  try {
    var ZONE = $zone;
    var LANG = $lang;
    var VOICE_ALLOWED = $voiceAllowed;
    if (ZONE || LANG) {
      var OrigDTF = Intl.DateTimeFormat;
      // Offset dihitung PER TANGGAL, bukan sekali saat halaman
      // dimuat: zona ber-DST punya offset berbeda di musim lain,
      // dan halaman yang hidup melewati pergantian DST tidak boleh
      // melaporkan offset basi (atau offset sistem).
      var offsetFor = function (date) {
        try {
          var parts = new OrigDTF('en-US', { timeZone: ZONE, timeZoneName: 'longOffset' })
            .formatToParts(date);
          for (var i = 0; i < parts.length; i++) {
            if (parts[i].type === 'timeZoneName') {
              var m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(parts[i].value);
              if (m) {
                var sign = m[1] === '-' ? 1 : -1;
                return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3] || '0', 10));
              } else if (parts[i].value === 'GMT') { return 0; }
            }
          }
        } catch (e) {}
        return null;
      };
      var explicitTz = new WeakMap();
      var explicitLocale = new WeakMap();
      // An empty locale list chooses nothing (native falls back
      // to the system locale), so it counts as no explicit locale.
      var hasLocale = function (locales) {
        return locales !== undefined && locales !== null &&
          !(Array.isArray(locales) && locales.length === 0);
      };
      var PatchedDTF = function (locales, options) {
        options = Object.assign({}, options || {});
        var hadTz = !!options.timeZone;
        if (ZONE && !hadTz) options.timeZone = ZONE;
        var hadLocale = hasLocale(locales);
        if (!hadLocale && LANG) locales = LANG;
        var instance = new OrigDTF(locales, options);
        explicitTz.set(instance, hadTz);
        explicitLocale.set(instance, hadLocale);
        // Returning a native instance as-is left
        // `instance instanceof Intl.DateTimeFormat` false.
        // Re-prototype onto the wrapper (or the subclass being
        // constructed); internal slots survive, and the wrapper
        // prototype chains to the native one for the methods.
        var proto = new.target && new.target.prototype;
        try {
          Object.setPrototypeOf(instance,
            proto && typeof proto === 'object' ? proto : PatchedDTF.prototype);
        } catch (e) {}
        return instance;
      };
      PatchedDTF.prototype = Object.create(OrigDTF.prototype, {
        constructor: { value: PatchedDTF }
      });
      PatchedDTF.supportedLocalesOf = OrigDTF.supportedLocalesOf.bind(OrigDTF);
      // resolvedOptions must agree with the spoofed values
      // (desktop twin): zone unless the page asked for one
      // explicitly, locale unless the page asked for one
      // explicitly (an explicit locale is the page's choice,
      // not a leak, and is reported as resolved).
      var origResolved = OrigDTF.prototype.resolvedOptions;
      OrigDTF.prototype.resolvedOptions = function () {
        var result = origResolved.call(this);
        if (ZONE && !explicitTz.get(this)) result.timeZone = ZONE;
        if (LANG && !explicitLocale.get(this)) result.locale = LANG;
        return result;
      };
      Intl.DateTimeFormat = PatchedDTF;

      // Other Intl constructors + locale-default methods leak
      // the system locale via resolvedOptions().locale /
      // Number.toLocaleString() (desktop twin).
      if (LANG) {
        ['NumberFormat', 'Collator', 'PluralRules',
         'RelativeTimeFormat', 'ListFormat', 'DisplayNames',
         'Segmenter'].forEach(function (name) {
          var Orig = Intl[name];
          if (!Orig) return;
          var explicitLoc = new WeakMap();
          function Wrapped(locales, options) {
            var hadLocale = hasLocale(locales);
            var loc = !hadLocale ? LANG : locales;
            var instance = new Orig(loc, options);
            explicitLoc.set(instance, hadLocale);
            var proto = new.target && new.target.prototype;
            try {
              Object.setPrototypeOf(instance,
                proto && typeof proto === 'object' ? proto : Wrapped.prototype);
            } catch (e) {}
            return instance;
          }
          Wrapped.prototype = Object.create(Orig.prototype, {
            constructor: { value: Wrapped }
          });
          if (Orig.supportedLocalesOf) {
            Wrapped.supportedLocalesOf =
              Orig.supportedLocalesOf.bind(Orig);
          }
          var origRes = Orig.prototype.resolvedOptions;
          if (origRes) {
            Orig.prototype.resolvedOptions = function () {
              var result = origRes.call(this);
              if (!explicitLoc.get(this) &&
                  result && 'locale' in result) {
                result.locale = LANG;
              }
              return result;
            };
          }
          Intl[name] = Wrapped;
        });
        var origNumLocale = Number.prototype.toLocaleString;
        Number.prototype.toLocaleString =
          function (locales, options) {
            return origNumLocale.call(this,
              (locales === undefined || locales === null)
                ? LANG : locales, options);
          };
        var origLocaleCompare = String.prototype.localeCompare;
        String.prototype.localeCompare =
          function (that, locales, options) {
            return origLocaleCompare.call(this, that,
              (locales === undefined || locales === null)
                ? LANG : locales, options);
          };
      }
      if (ZONE && offsetFor(new Date()) !== null) {
        Date.prototype.getTimezoneOffset = function () {
          var v = offsetFor(this);
          return v === null ? 0 : v;
        };
        // Getter lokal bawaan (getHours dkk) membaca zona SISTEM:
        // tanpa ini halaman membandingkan getHours vs getUTCHours
        // dan zona asli bocor walau Intl/getTimezoneOffset sudah
        // dispoof. Samakan dengan desktop (isolation.rs getters).
        var numericFmt = new OrigDTF('en-US', {
          timeZone: ZONE, weekday: 'short', year: 'numeric',
          month: '2-digit', day: '2-digit', hour: '2-digit',
          minute: '2-digit', second: '2-digit', hourCycle: 'h23'
        });
        var numericParts = function (date) {
          var out = {};
          var parts = numericFmt.formatToParts(date);
          for (var i = 0; i < parts.length; i++) {
            out[parts[i].type] = parts[i].value;
          }
          return out;
        };
        var getters = {
          getFullYear: function (p) { return +p.year; },
          getMonth: function (p) { return +p.month - 1; },
          getDate: function (p) { return +p.day; },
          getDay: function (p) {
            return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
              .indexOf(p.weekday);
          },
          getHours: function (p) { return +p.hour % 24; },
          getMinutes: function (p) { return +p.minute; },
          getSeconds: function (p) { return +p.second; }
        };
        Object.keys(getters).forEach(function (name) {
          Date.prototype[name] = function () {
            if (isNaN(this.getTime())) return NaN;
            return getters[name](numericParts(this));
          };
        });
        if (Date.prototype.getYear) {
          Date.prototype.getYear = function () {
            if (isNaN(this.getTime())) return NaN;
            return +numericParts(this).year - 1900;
          };
        }
        // Date.toString()/toTimeString() bawaan memuat offset +
        // nama zona SISTEM ("GMT+07:00 (Waktu Indonesia Barat)"):
        // itu membocorkan zona asli walau Intl sudah dispoof.

        // Local construction/parsing/setters read the system
        // zone (desktop twin): interpret fields in ZONE.
        var OrigDate = Date;
        var zonedToUtc = function (y, mo, d, h, mi, sec, ms) {
          var guess = Date.UTC(y, mo, d, h, mi, sec, ms);
          var off = offsetFor(new OrigDate(guess));
          if (off === null) return guess;
          var utc = guess + off * 60000;
          var off2 = offsetFor(new OrigDate(utc));
          if (off2 !== null && off2 !== off) {
            utc = guess + off2 * 60000;
          }
          return utc;
        };
        // Naive date strings (no zone designator) are parsed by
        // the native parser in the SYSTEM zone, so
        // new Date('Jan 15, 2026 12:00') and Date.parse of the
        // common naive formats revealed the real offset next to
        // the spoofed getters. Interpret the common naive
        // formats in the presented zone instead. Strings with an
        // explicit zone (Z, +07:00, GMT, PST, ...) and strict ISO
        // date-only forms (UTC by spec) return null here and keep
        // native parsing; a matched-but-invalid naive string
        // returns NaN, like native.
        var MONTH_NAMES = {
          jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
          jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10,
          dec: 11, january: 0, february: 1, march: 2, april: 3,
          june: 5, july: 6, august: 7, september: 8, october: 9,
          november: 10, december: 11
        };
        var NAIVE_TIME = '(?:(?:[T ]|\\s*,\\s*)(\\d{1,2}):(\\d{1,2})' +
          '(?::(\\d{1,2})(?:\\.(\\d+))?)?\\s*([AaPp][Mm])?)?';
        function expandYear(text) {
          var year = +text;
          if (text.length === 2) year += year <= 49 ? 2000 : 1900;
          return year;
        }
        function naiveFields(year, month, day, m, at) {
          var hour = +(m[at] || 0);
          var minute = +(m[at + 1] || 0);
          var second = +(m[at + 2] || 0);
          var frac = m[at + 3] || '';
          var ms = frac ? +((frac + '000').slice(0, 3)) : 0;
          var ampm = m[at + 4] ? m[at + 4].toLowerCase() : null;
          if (month < 0 || month > 11 || day < 1 || day > 31 ||
              minute > 59 || second > 59) return NaN;
          if (ampm) {
            if (hour > 12) return NaN;
            if (ampm === 'pm' && hour < 12) hour += 12;
            if (ampm === 'am' && hour === 12) hour = 0;
          } else if (hour > 24 ||
              (hour === 24 && (minute || second || ms))) {
            return NaN;
          }
          return zonedToUtc(year, month, day, hour, minute, second, ms);
        }
        function naiveParse(text) {
          var s = text.trim();
          // Trailing parenthetical zone name without an offset,
          // e.g. 'Thu Jan 15 2026 12:00:00 (Eastern Time)': the
          // native parser treats it as local time.
          var paren = /\(([^()]*)\)\s*$/.exec(s);
          if (paren && !/(GMT|UTC|[+-]\d)/i.test(paren[1])) {
            s = s.slice(0, paren.index).trim();
          }
          // Optional weekday prefix; native ignores a mismatch.
          s = s.replace(/^(?:Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b[,.]?\s+/i, '');
          var m;
          // Year first: 2026-01-15[T ]12:00, 2026/01/15, 2026.1.5
          m = new RegExp('^(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})' +
            NAIVE_TIME + '$').exec(s);
          if (m) {
            // Strict ISO date-only is UTC by spec, not local.
            if (m[5] === undefined && m[2] === '-' &&
                m[3].length === 2 && m[4].length === 2) return null;
            return naiveFields(+m[1], +m[3] - 1, +m[4], m, 5);
          }
          // Month first: 01/15/2026, 1-5-26 1:02 PM
          m = new RegExp('^(\\d{1,2})([/.-])(\\d{1,2})\\2(\\d{2}|\\d{4})' +
            NAIVE_TIME + '$').exec(s);
          if (m) {
            return naiveFields(expandYear(m[4]), +m[1] - 1, +m[3], m, 5);
          }
          // Month names: Jan 15, 2026 / 15 Jan 2026 / 2026 Jan 15
          m = new RegExp('^([A-Za-z]+)\\.?[\\s-]+(\\d{1,2})' +
            '(?:st|nd|rd|th)?,?[\\s-]+(\\d{2}|\\d{4})' +
            NAIVE_TIME + '$', 'i').exec(s);
          if (m && MONTH_NAMES[m[1].toLowerCase()] !== undefined) {
            return naiveFields(expandYear(m[3]),
              MONTH_NAMES[m[1].toLowerCase()], +m[2], m, 4);
          }
          m = new RegExp('^(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+' +
            '([A-Za-z]+)\\.?[\\s,-]+(\\d{2}|\\d{4})' +
            NAIVE_TIME + '$', 'i').exec(s);
          if (m && MONTH_NAMES[m[2].toLowerCase()] !== undefined) {
            return naiveFields(expandYear(m[3]),
              MONTH_NAMES[m[2].toLowerCase()], +m[1], m, 4);
          }
          m = new RegExp('^(\\d{4})[\\s-]+([A-Za-z]+)\\.?[\\s-]+' +
            '(\\d{1,2})(?:st|nd|rd|th)?' + NAIVE_TIME + '$', 'i').exec(s);
          if (m && MONTH_NAMES[m[2].toLowerCase()] !== undefined) {
            return naiveFields(+m[1],
              MONTH_NAMES[m[2].toLowerCase()], +m[3], m, 4);
          }
          return null;
        }
        function primitiveValue(value) {
          var toPrim = value[Symbol.toPrimitive];
          if (typeof toPrim === 'function') {
            return toPrim.call(value, 'number');
          }
          if (toPrim !== undefined) {
            throw new TypeError('Cannot convert object to primitive value');
          }
          var valueOf = value.valueOf;
          if (typeof valueOf === 'function') {
            var v = valueOf.call(value);
            if (v === null ||
                (typeof v !== 'object' && typeof v !== 'function')) return v;
          }
          var toString = value.toString;
          if (typeof toString === 'function') {
            var str = toString.call(value);
            if (str === null ||
                (typeof str !== 'object' && typeof str !== 'function')) return str;
          }
          throw new TypeError('Cannot convert object to primitive value');
        }
        function DeckDate() {
          if (!new.target) return new DeckDate().toString();
          var target = new.target;
          function finish(date) {
            var proto = target && target.prototype;
            if (proto && typeof proto === 'object' &&
                proto !== OrigDate.prototype) {
              try { Object.setPrototypeOf(date, proto); } catch (e) {}
            }
            return date;
          }
          if (arguments.length >= 2) {
            var a = arguments;
            var year = +a[0];
            if (year >= 0 && year <= 99) year += 1900;
            return finish(new OrigDate(zonedToUtc(
              year, +a[1], a.length > 2 ? +a[2] : 1,
              a.length > 3 ? +a[3] : 0, a.length > 4 ? +a[4] : 0,
              a.length > 5 ? +a[5] : 0, a.length > 6 ? +a[6] : 0)));
          }
          if (arguments.length === 1) {
            var value = arguments[0];
            if (typeof value === 'string') {
              var parsed = naiveParse(value);
              if (parsed !== null) return finish(new OrigDate(parsed));
            } else if (value &&
                (typeof value === 'object' ||
                 typeof value === 'function') &&
                !(value instanceof OrigDate)) {
              // The native constructor ToPrimitives the value and
              // parses a string result as a date string, so an
              // object wrapping a naive string must not fall
              // through to the system-zone native parse. The
              // primitive is read once and used for both paths.
              var prim = primitiveValue(value);
              if (typeof prim === 'string') {
                var p2 = naiveParse(prim);
                return finish(new OrigDate(
                  p2 !== null ? p2 : origParse.call(OrigDate, prim)));
              }
              return Reflect.construct(OrigDate, [prim], target);
            }
          }
          return Reflect.construct(OrigDate, arguments, target);
        }
        DeckDate.prototype = OrigDate.prototype;
        DeckDate.now = OrigDate.now;
        DeckDate.UTC = OrigDate.UTC;
        var origParse = OrigDate.parse;
        DeckDate.parse = function (text) {
          if (typeof text === 'symbol') {
            throw new TypeError(
              'Cannot convert a Symbol value to a string');
          }
          // Coerce once: re-coercing the original in the native
          // fallback would let a flipping toString smuggle a
          // naive string past the check into the system zone.
          var coerced = String(text);
          var parsed = naiveParse(coerced);
          if (parsed !== null) return parsed;
          return origParse.call(OrigDate, coerced);
        };
        window.Date = DeckDate;
        var setterFields = {
          setFullYear: 'year', setMonth: 'month',
          setDate: 'day', setHours: 'hour',
          setMinutes: 'minute', setSeconds: 'second',
          setMilliseconds: 'ms'
        };
        Object.keys(setterFields).forEach(function (name) {
          var orig = Date.prototype[name];
          Date.prototype[name] = function () {
            if (isNaN(this.getTime())) {
              return orig.apply(this, arguments);
            }
            var p = numericParts(this);
            var f = {
              year: +p.year, month: +p.month - 1, day: +p.day,
              hour: +p.hour % 24, minute: +p.minute,
              second: +p.second, ms: this.getMilliseconds()
            };
            var order = ['year', 'month', 'day', 'hour',
              'minute', 'second', 'ms'];
            var start = order.indexOf(setterFields[name]);
            for (var i = 0;
                 i < arguments.length && start + i < 7; i++) {
              f[order[start + i]] = +arguments[i];
            }
            var utc = zonedToUtc(f.year, f.month, f.day, f.hour,
              f.minute, f.second, f.ms);
            this.setTime(utc);
            return utc;
          };
        });
        var pad = function (n) { return (n < 10 ? '0' : '') + n; };
        var zonedParts = function (date) {
          var fmt = new OrigDTF('en-US', {
            timeZone: ZONE, weekday: 'short', year: 'numeric',
            month: 'short', day: '2-digit', hour: '2-digit',
            minute: '2-digit', second: '2-digit', hourCycle: 'h23'
          });
          var out = {};
          var parts = fmt.formatToParts(date);
          for (var i = 0; i < parts.length; i++) {
            out[parts[i].type] = parts[i].value;
          }
          return out;
        };
        var gmtLabel = function (date) {
          var off = -offsetFor(date);
          var sign = off < 0 ? '-' : '+';
          var abs = Math.abs(off);
          return 'GMT' + sign + pad(Math.floor(abs / 60)) + pad(abs % 60);
        };
        Date.prototype.toString = function () {
          if (isNaN(this.getTime())) return 'Invalid Date';
          var p = zonedParts(this);
          return p.weekday + ' ' + p.month + ' ' + p.day + ' ' + p.year +
            ' ' + p.hour + ':' + p.minute + ':' + p.second + ' ' +
            gmtLabel(this) + ' (' + ZONE + ')';
        };
        Date.prototype.toTimeString = function () {
          if (isNaN(this.getTime())) return 'Invalid Date';
          var p = zonedParts(this);
          return p.hour + ':' + p.minute + ':' + p.second + ' ' +
            gmtLabel(this) + ' (' + ZONE + ')';
        };
        Date.prototype.toDateString = function () {
          if (isNaN(this.getTime())) return 'Invalid Date';
          var p = zonedParts(this);
          return p.weekday + ' ' + p.month + ' ' + p.day + ' ' + p.year;
        };
      }
      // toLocale* tanpa argumen memakai locale + zona sistem;
      // berlaku juga saat hanya bahasa yang dispoof (zona
      // System + bahasa Custom tidak boleh bocor locale asli).
      var origToLocaleString = Date.prototype.toLocaleString;
      var origToLocaleDateString = Date.prototype.toLocaleDateString;
      var origToLocaleTimeString = Date.prototype.toLocaleTimeString;
      var withZone = function (options) {
        options = Object.assign({}, options || {});
        if (ZONE && !options.timeZone) options.timeZone = ZONE;
        return options;
      };
      Date.prototype.toLocaleString = function (locales, options) {
        return origToLocaleString.call(
          this,
          (locales === undefined || locales === null) && LANG
            ? LANG : locales,
          withZone(options));
      };
      Date.prototype.toLocaleDateString = function (locales, options) {
        return origToLocaleDateString.call(
          this,
          (locales === undefined || locales === null) && LANG
            ? LANG : locales,
          withZone(options));
      };
      Date.prototype.toLocaleTimeString = function (locales, options) {
        return origToLocaleTimeString.call(
          this,
          (locales === undefined || locales === null) && LANG
            ? LANG : locales,
          withZone(options));
      };
    }
    if (LANG) {
      try {
        // Locked on Navigator.prototype like desktop: an
        // instance property was deletable and the prototype
        // getter still revealed the real language.
        Object.defineProperty(Navigator.prototype, 'language', {
          configurable: false,
          get: function () { return LANG; }
        });
        Object.defineProperty(Navigator.prototype, 'languages', {
          configurable: false,
          get: function () {
            var base = LANG.split('-')[0];
            return base === LANG ? [LANG] : [LANG, base];
          }
        });
      } catch (e) {}
    }
    try {
      // Locked on Navigator.prototype like desktop: mutating
      // the instance left the real geolocation reachable via
      // the prototype getter, and clearWatch unpatched.
      var origGeo = navigator.geolocation;
      var geoError = function () {
        return { code: 1, message: 'User denied Geolocation',
          PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3 };
      };
      var denied = function (success, error) {
        if (error) setTimeout(function () {
          error(geoError());
        }, 0);
        return 0;
      };
      var geo = {
        getCurrentPosition: denied,
        watchPosition: denied,
        clearWatch: function (id) {
          if (origGeo) origGeo.clearWatch(id);
        }
      };
      Object.defineProperty(Navigator.prototype, 'geolocation', {
        configurable: false,
        get: function () { return geo; }
      });
    } catch (e) {}
    try {
      if (navigator.permissions && navigator.permissions.query) {
        var origQuery = navigator.permissions.query.bind(navigator.permissions);
        var permissionStatus = function (state) {
          return Promise.resolve({
            state: state, onchange: null,
            addEventListener: function () {},
            removeEventListener: function () {},
            dispatchEvent: function () { return false; }
          });
        };
        navigator.permissions.query = function (desc) {
          if (desc && ['geolocation', 'notifications'].indexOf(desc.name) >= 0) {
            return permissionStatus('denied');
          }
          if (desc && ['camera', 'microphone'].indexOf(desc.name) >= 0) {
            // Bukan denied: situs harus mencoba getUserMedia, lalu dialog
            // izin native Muse Deck yang memutuskan per akun.
            return permissionStatus('prompt');
          }
          return origQuery(desc);
        };
      }
    } catch (e) {}
    // WebTransport opens a direct QUIC/UDP connection; block
    // it unconditionally like desktop (muse.ai does not
    // need it, and in Direct/blocked states it would bypass
    // the route the page is supposed to follow).
    try {
      function BlockedWebTransport() {
        throw new DOMException(
          'WebTransport is blocked by Muse Deck privacy isolation',
          'NotAllowedError');
      }
      if (window.WebTransport) {
        window.WebTransport = BlockedWebTransport;
      }
    } catch (e) {}
    // --- Camera release (Android twin of desktop isolation.rs):
    // the voice lane tracks only audio tracks, so a camera
    // stream survived leaving the account (light on, capturing
    // in a background account). Wrap getUserMedia *before* the
    // voice lane installs its own wrapper (it captures this one
    // as its original), track video tracks, and stop them all
    // on __museDeckReleaseCamera. The generation bump also
    // kills a camera request still pending at switch time when
    // it resolves afterwards.
    try {
      var liveVideoTracks = new Set();
      var cameraGeneration = 0;
      function stopVideoTracks(tracks) {
        tracks.forEach(function (track) {
          liveVideoTracks.delete(track);
          try { track.stop(); } catch (e) {}
        });
      }
      // A pending request rejected here never reaches the
      // voice lane, so stopping only video would leak a live
      // microphone from an audio+video stream. The rejecting
      // lane stops every track of the stream.
      function stopAllTracks(stream) {
        var tracks = [];
        try { tracks = stream.getTracks(); } catch (e) {}
        if (!tracks || !tracks.length) {
          tracks = [];
          try { tracks = tracks.concat(stream.getAudioTracks()); } catch (e) {}
          try { tracks = tracks.concat(stream.getVideoTracks()); } catch (e) {}
        }
        stopVideoTracks(tracks);
      }
      function trackVideoStream(stream, generation) {
        var tracks = [];
        try { tracks = stream.getVideoTracks(); } catch (e) {}
        if (generation !== cameraGeneration) {
          stopAllTracks(stream);
          var denied;
          try {
            denied = new DOMException('Permission denied', 'NotAllowedError');
          } catch (e) {
            denied = new Error('Permission denied');
            denied.name = 'NotAllowedError';
          }
          throw denied;
        }
        tracks.forEach(function (track) {
          liveVideoTracks.add(track);
          if (track.addEventListener) {
            track.addEventListener('ended', function () {
              liveVideoTracks.delete(track);
            });
          }
        });
        return stream;
      }
      try {
        Object.defineProperty(window, '__museDeckReleaseCamera', {
          value: function () {
            cameraGeneration++;
            stopVideoTracks(Array.from(liveVideoTracks));
          },
          writable: false, configurable: false
        });
      } catch (e) {}
      var camMediaDevices = navigator.mediaDevices;
      var camProto = window.MediaDevices && window.MediaDevices.prototype;
      var origCamGUM = (camProto && camProto.getUserMedia) ||
        (camMediaDevices && camMediaDevices.getUserMedia);
      if (typeof origCamGUM === 'function') {
        var camWrapper = function (constraints) {
          var generation = cameraGeneration;
          return origCamGUM.call(
            this && this.getUserMedia ? this : camMediaDevices,
            constraints).then(function (stream) {
            return trackVideoStream(stream, generation);
          });
        };
        if (camProto) {
          try { camProto.getUserMedia = camWrapper; } catch (e) {}
        }
        if (camMediaDevices) {
          try { camMediaDevices.getUserMedia = camWrapper; } catch (e) {}
        }
      }
      // Legacy callback form carries video the same way.
      var camNavigatorProto = window.Navigator && window.Navigator.prototype;
      ['getUserMedia', 'webkitGetUserMedia'].forEach(function (name) {
        var legacy = (camNavigatorProto && camNavigatorProto[name]) ||
          navigator[name];
        if (typeof legacy !== 'function') return;
        var legacyCamWrapper = function (constraints, success, error) {
          var generation = cameraGeneration;
          return legacy.call(navigator, constraints, function (stream) {
            try {
              trackVideoStream(stream, generation);
            } catch (e) {
              if (typeof error === 'function') error(e);
              return;
            }
            if (typeof success === 'function') success(stream);
          }, error);
        };
        if (camNavigatorProto && camNavigatorProto[name]) {
          try { camNavigatorProto[name] = legacyCamWrapper; } catch (e) {}
        }
        if (navigator[name]) {
          try { navigator[name] = legacyCamWrapper; } catch (e) {}
        }
      });
    } catch (e) {}
    // Voice lane (snippet identik dengan desktop voice_tcp.js):
    // UDP tunnel + AEC saat rute mengizinkan, konstruktor melempar
    // saat diblokir. Konstruktor terkunci defineProperty di
    // dalam snippet, halaman tidak bisa mengembalikan yang asli.
    installVoiceTcp(function () { return !VOICE_ALLOWED; }, null,
      function () { return VOICE_ALLOWED; });
  } catch (e) {}
// __MULTI_ATTACH_BEGIN__
// Bulk media attach: Muse's composer file input is
// single-mode, so attaching media meant one picker trip
// per file. On muse.ai only, arm multiple on media file
// inputs (accept empty, image/*, video/* or */*) right
// before the picker opens; single-purpose inputs (a
// specific document type) stay single. The page receives
// every picked file through its normal change event.
(function () {
  try {
    if (window.top !== window.self) return;
    var host = (location.hostname || '').toLowerCase();
    if (host !== 'muse.ai' &&
        host.slice(-8) !== '.muse.ai') return;
    var proto = window.HTMLInputElement &&
      window.HTMLInputElement.prototype;
    if (!proto || proto.__museDeckMultiAttach) return;
    function arm(el) {
      try {
        if (!el || el.type !== 'file') return;
        var accept = String(el.accept || '').toLowerCase();
        if (!accept || accept.indexOf('image/*') >= 0 ||
            accept.indexOf('video/*') >= 0 ||
            accept.indexOf('audio/*') >= 0 ||
            accept.indexOf('*/*') >= 0 ||
            /(^|,)\s*\.(png|jpe?g|gif|webp|heic|mp4|mov|webm|mp3|wav)(\s|,|$)/.test(accept)) {
          el.multiple = true;
        }
      } catch (e) {}
    }
    var origClick = proto.click;
    proto.click = function () {
      arm(this);
      return origClick.apply(this, arguments);
    };
    if (typeof proto.showPicker === 'function') {
      var origShowPicker = proto.showPicker;
      proto.showPicker = function () {
        arm(this);
        return origShowPicker.apply(this, arguments);
      };
    }
    document.addEventListener('click', function (event) {
      arm(event.target);
    }, true);
    Object.defineProperty(proto, '__museDeckMultiAttach', {
      value: true
    });
  } catch (e) {}
})();
// __MULTI_ATTACH_END__
})();
""".trimIndent()
}
