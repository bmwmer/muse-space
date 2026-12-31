//! External links from account pages.
//!
//! Clicking a link to another site inside muse.ai (a GitHub release
//! link in a chat, say) must open the system browser. The native
//! new-window/navigation callbacks alone proved unreliable for that:
//! `target="_blank"` links and `window.open` calls from the page can
//! be swallowed before any callback fires, so the click appears to do
//! nothing. Instead the account page gets a small init script that
//! intercepts external-link clicks and signals the shell through a
//! same-origin path (the page has no IPC), exactly like the
//! account-switch shortcut signal. The shell validates the target and
//! hands it to the OS browser. Internal muse.ai / auth links are
//! untouched, and only http/https ever leaves the app. Connector /
//! MCP OAuth authorize URLs (provider host, `redirect_uri` back to
//! muse.ai) also stay in-app — popup or main frame — so the
//! callback lands in the account session on the VPN route instead
//! of the system browser (issue #5; Android twin in
//! ExternalLinks.kt).

use tauri::Url;

/// Path prefix the init script navigates to; intercepted in
/// `on_navigation` and never actually loaded.
pub const SIGNAL_PREFIX: &str = "/__muse-deck-external/";

/// Hosts that stay inside the account webview (Muse itself and the
/// sign-in providers). Mirrors `navigation_allowed` in lib.rs.
const IN_APP_HOSTS: &[&str] = &[
    "muse.ai",
    "accounts.google.com",
    "facebook.com",
    "appleid.apple.com",
    "login.microsoftonline.com",
    "meta.com",
    "instagram.com",
    "metaaiusercontent.com",
];

pub fn is_in_app_host(host: &str) -> bool {
    // A trailing dot is the same host (muse.ai. == muse.ai);
    // treating it as external would open the system browser on
    // the real IP for an in-app link.
    let host = host.to_ascii_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    IN_APP_HOSTS
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

/// May this origin send the external-link signal? Account pages
/// are held to muse.ai by the caller (same guard as the radar /
/// auto-approve signals); auth popups legitimately sit on the
/// identity-provider origins, so there any in-app host may
/// signal — but a foreign iframe navigating to the signal path
/// on its own origin must not spawn a system-browser tab.
pub fn signal_host_allowed(url: &Url, test_home_active: bool) -> bool {
    if test_home_active
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
    {
        return true;
    }
    url.scheme() == "https" && url.host_str().is_some_and(is_in_app_host)
}

/// What an `on_navigation` callback may do with a URL. There is
/// deliberately no "open in the system browser" outcome here: on
/// macOS, WKWebView's navigation policy fires for every frame,
/// including hidden third-party iframes (Meta pixel, Stripe.js),
/// without saying whether it is the main frame. Handing a
/// non-allowed navigation to the system browser therefore spawns
/// unsolicited tabs and leaks the user's real IP outside the
/// per-account proxy. Genuine external clicks never need this
/// fallback — the init script signals them (see `parse_signal`)
/// and `target="_blank"` / `window.open` go through the
/// new-window handler — so anything not allowed in-app is denied
/// silently (issue #1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationOutcome {
    AllowInApp,
    Deny,
}

pub fn navigation_outcome(url: &Url, test_home_active: bool) -> NavigationOutcome {
    match url.scheme() {
        "about" | "data" | "blob" => return NavigationOutcome::AllowInApp,
        "https" => {}
        // Local smoke-test home page and the built-in leak-test
        // page on loopback.
        "http"
            if matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
                && (test_home_active || url.path() == "/leak") =>
        {
            return NavigationOutcome::AllowInApp;
        }
        _ => return NavigationOutcome::Deny,
    }
    match url.host_str() {
        Some(host) if is_in_app_host(host) => NavigationOutcome::AllowInApp,
        // Connector/MCP authorize: the callback must complete in
        // the account session, so the provider page loads in-app
        // (main frame or auth popup) instead of being denied here
        // or thrown to the system browser by the signal/new-window
        // paths (issue #5).
        _ if is_oauth_authorize_url(url) => NavigationOutcome::AllowInApp,
        _ => NavigationOutcome::Deny,
    }
}

/// An OAuth authorize URL for a connector/MCP provider: https to
/// an outside host whose `redirect_uri` returns to muse.ai (or a
/// subdomain) with authorize parameters (`client_id` /
/// `response_type` / `code_challenge`), or a well-known authorize
/// path with such a `redirect_uri`. Every `redirect_uri` present
/// must return to muse.ai — one pointing elsewhere refuses the
/// whole URL. Twin of `ExternalLinks.isOAuthAuthorizeUrl` and the
/// init-script `isOAuthAuthorize` below; keep all three in sync.
pub fn is_oauth_authorize_url(url: &Url) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if is_private_or_loopback_host(host) {
        return false;
    }
    let mut redirects = 0usize;
    let mut has_authorize_param = false;
    for (name, value) in url.query_pairs() {
        match name.as_ref() {
            "redirect_uri" => {
                redirects += 1;
                let Ok(target) = Url::parse(&value) else {
                    return false;
                };
                if target.scheme() != "https"
                    || !target.username().is_empty()
                    || target.password().is_some()
                {
                    return false;
                }
                let Some(target_host) = target.host_str() else {
                    return false;
                };
                let target_host = target_host.to_ascii_lowercase();
                let target_host = target_host.strip_suffix('.').unwrap_or(&target_host);
                if target_host != "muse.ai" && !target_host.ends_with(".muse.ai") {
                    return false;
                }
            }
            "client_id" | "response_type" | "code_challenge" if !value.is_empty() => {
                has_authorize_param = true;
            }
            _ => {}
        }
    }
    if redirects == 0 {
        return false;
    }
    has_authorize_param || is_authorize_path(url.path())
}

/// Well-known authorize paths: `/oauth/authorize`, `/oauth2/auth`,
/// `/oauth2/v2/auth`, `/authorize`, `/auth/authorize` (as path
/// segments, anywhere in the path).
fn is_authorize_path(path: &str) -> bool {
    let segments: Vec<String> = path
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(|segment| segment.to_ascii_lowercase())
        .collect();
    let is_version = |segment: &str| {
        segment.len() > 1
            && segment.starts_with('v')
            && segment[1..].chars().all(|c| c.is_ascii_digit())
    };
    segments.iter().enumerate().any(|(i, segment)| {
        let next = segments.get(i + 1).map(String::as_str);
        let after_next = segments.get(i + 2).map(String::as_str);
        segment == "authorize"
            || (segment == "auth" && next == Some("authorize"))
            || (matches!(segment.as_str(), "oauth" | "oauth2")
                && (matches!(next, Some("authorize") | Some("auth"))
                    || (next.is_some_and(is_version)
                        && matches!(after_next, Some("authorize") | Some("auth")))))
    })
}

/// A URL may be handed to the system browser only when it is plain
/// http/https to a host outside the in-app set. Anything else
/// (file:, javascript:, custom schemes, in-app hosts) is refused so a
/// hostile page cannot launch arbitrary protocol handlers.
pub fn external_target(url: &Url) -> Option<String> {
    if url.scheme() != "http" && url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?;
    if is_in_app_host(host) || is_private_or_loopback_host(host) {
        return None;
    }
    // Connector/MCP authorize stays in-app (issue #5): even a
    // forged external-link signal must not throw it out.
    if is_oauth_authorize_url(url) {
        return None;
    }
    Some(url.to_string())
}

/// A page must never bounce the system browser at the user's own
/// machine or LAN (router admin, local services) on the real IP.
fn is_private_or_loopback_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    // host_str() brackets IPv6 literals: "[::1]".
    let host = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(&host)
        .to_string();
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(ip) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || match ip {
                    std::net::IpAddr::V4(v4) => v4_is_non_global(v4),
                    std::net::IpAddr::V6(v6) => {
                        v6.is_unique_local()
                            || v6.is_unicast_link_local()
                            || v6.is_multicast()
                            || v6_is_documentation(v6)
                            || v6_is_special_non_global(v6)
                            // The whole IPv4-mapped
                            // ::ffff:0:0/96 form, even embedding
                            // a public IPv4: no public website
                            // is written that way, and stacks
                            // disagree on connecting to it.
                            || v6.to_ipv4_mapped().is_some()
                            // NAT64 (well-known 64:ff9b::/96 and
                            // local-use 64:ff9b:1::/48) embeds an
                            // IPv4 target: a non-global embedded
                            // address is a LAN/metadata bounce in
                            // IPv6 clothing.
                            || nat64_embedded_v4(v6).is_some_and(|v4| {
                                v4.is_loopback() || v4.is_unspecified() || v4_is_non_global(v4)
                            })
                    }
                }
        }
        Err(_) => false,
    }
}

/// IPv4 ranges that are never a public website: private,
/// link-local, broadcast, documentation, multicast, and the
/// CGNAT shared address space 100.64.0.0/10 — `is_private()`
/// does not cover CGNAT, so a page could bounce the system
/// browser at the ISP/Tailscale 100.x address on the real IP.
fn v4_is_non_global(v4: std::net::Ipv4Addr) -> bool {
    let octets = v4.octets();
    v4.is_private()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_multicast()
        // CGNAT shared address space 100.64.0.0/10.
        || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        // Benchmarking 198.18.0.0/15.
        || (octets[0] == 198 && (18..=19).contains(&octets[1]))
}

/// IPv6 documentation range 2001:db8::/32 — never a real site,
/// same verdict as the IPv4 documentation ranges.
fn v6_is_documentation(v6: std::net::Ipv6Addr) -> bool {
    let segments = v6.segments();
    segments[0] == 0x2001 && segments[1] == 0x0db8
}

/// Special IPv6 ranges that are never a public website:
/// site-local fec0::/10 (deprecated), benchmarking
/// 2001:2::/48, ORCHIDv2 2001:20::/28. Android
/// isNonGlobalIpBytes parity.
fn v6_is_special_non_global(v6: std::net::Ipv6Addr) -> bool {
    let segments = v6.segments();
    (segments[0] & 0xffc0) == 0xfec0
        || (segments[0] == 0x2001 && segments[1] == 0x0002)
        || (segments[0] == 0x2001 && (0x0020..=0x002f).contains(&segments[1]))
}

/// The IPv4 address embedded in a NAT64 address (last 32 bits),
/// for the well-known prefix 64:ff9b::/96 and the local-use
/// prefix 64:ff9b:1::/48.
fn nat64_embedded_v4(v6: std::net::Ipv6Addr) -> Option<std::net::Ipv4Addr> {
    let segments = v6.segments();
    let well_known = segments[..6] == [0x0064, 0xff9b, 0, 0, 0, 0];
    let local_use = segments[..3] == [0x0064, 0xff9b, 0x0001];
    if well_known || local_use {
        Some(std::net::Ipv4Addr::new(
            (segments[6] >> 8) as u8,
            segments[6] as u8,
            (segments[7] >> 8) as u8,
            segments[7] as u8,
        ))
    } else {
        None
    }
}

#[cfg(test)]
fn is_cgnat_host(host: &str) -> bool {
    is_private_or_loopback_host(host)
}

/// Parse the signal navigation back into the external URL to open.
/// Returns None for non-signal URLs and for targets that fail
/// validation (the navigation is still denied by the caller).
pub fn parse_signal(url: &Url, nonce: &str) -> Option<String> {
    // Per-webview nonce known only to the init-script closure:
    // page script navigating straight to the signal path (no
    // click) cannot forge it and bounce the system browser —
    // on the real IP — to an attacker URL.
    if nonce.is_empty() {
        return None;
    }
    let rest = url.path().strip_prefix(SIGNAL_PREFIX)?;
    let encoded = rest.strip_prefix(nonce).and_then(|r| r.strip_prefix('/'))?;
    let decoded = percent_decode(encoded)?;
    let target = Url::parse(&decoded).ok()?;
    external_target(&target)
}

pub fn is_signal(url: &Url) -> bool {
    url.path().starts_with(SIGNAL_PREFIX)
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = input.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Init script for account (and auth popup) webviews. Capture-phase
/// click interception runs before the page's own handlers, so SPA
/// routers cannot swallow the click; `window.open` is wrapped for
/// script-opened external links. Internal links keep native
/// behaviour, including auth popups.
pub fn init_script(nonce: &str) -> String {
    // Nonce is a UUID generated natively; it lives only in
    // this closure, never on window.
    r#"(function () {
  var NONCE = '__NONCE__';
  // Top frame + https only: on Windows init scripts run in
  // every subframe, and a Muse Space (same-origin host frame +
  // blob: document) must never be navigated by our signals or
  // scanned as the account page.
  if (window.top !== window.self) return;
  if (window.__museDeckExternalLinks) return;
  window.__museDeckExternalLinks = true;
  var IN_APP = ['muse.ai','accounts.google.com','facebook.com',
    'appleid.apple.com','login.microsoftonline.com','meta.com',
    'instagram.com','metaaiusercontent.com'];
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
  document.addEventListener('auxclick', function (event) {
    if (event.defaultPrevented || event.button !== 1) return;
    var node = event.target;
    while (node && node.tagName !== 'A') node = node.parentElement;
    if (!node || !node.href || node.hasAttribute('download')) return;
    var href = isExternal(node.href);
    if (!href || !event.isTrusted) return;
    event.preventDefault();
    event.stopPropagation();
    signal(href);
  }, true);
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0) return;
    var node = event.target;
    while (node && node.tagName !== 'A') node = node.parentElement;
    if (!node || !node.href) return;
    // Downloads stay in-app: the download handler owns them.
    if (node.hasAttribute('download')) return;
    var href = isExternal(node.href);
    if (!href) return;
    event.preventDefault();
    event.stopPropagation();
    // Page script can dispatch a synthetic click; only a real
    // user click may open the system browser (real IP).
    if (!event.isTrusted) return;
    signal(href);
  }, true);
  var nativeOpen = window.open;
  window.open = function (url) {
    if (url) {
      var href = isExternal(String(url));
      if (href) {
        // Same forgery guard for script-opened links: no user
        // activation, no system-browser tab.
        if (navigator.userActivation && navigator.userActivation.isActive) {
          signal(href);
        }
        return null;
      }
    }
    return nativeOpen.apply(window, arguments);
  };
  // Lock the wrapper: delete window.open must not hand the
  // native opener back to page script.
  try {
    Object.defineProperty(window, 'open', {
      value: window.open, writable: false, configurable: false
    });
  } catch (e) {}
  // Synthetic form target=_blank submits carry no gesture;
  // a real submit to an external action signals instead.
  try {
    var nativeSubmit = HTMLFormElement.prototype.submit;
    var wrappedSubmit = function () {
      var href = this.target === '_blank'
        ? isExternal(this.action || '') : null;
      if (href) {
        if (navigator.userActivation &&
            navigator.userActivation.isActive) {
          signal(href);
        }
        return;
      }
      return nativeSubmit.apply(this, arguments);
    };
    Object.defineProperty(HTMLFormElement.prototype, 'submit', {
      value: wrappedSubmit, writable: false, configurable: false
    });
  } catch (e) {}
})();"#
        .replace("__NONCE__", nonce)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn external_https_link_is_opened() {
        assert_eq!(
            external_target(&url("https://github.com/moccalatte/muse-deck/releases")),
            Some("https://github.com/moccalatte/muse-deck/releases".to_string())
        );
    }

    #[test]
    fn internal_and_auth_links_stay_in_app() {
        for raw in [
            "https://muse.ai/chat/123",
            "https://www.muse.ai/",
            "https://accounts.google.com/signin",
            "https://www.facebook.com/login",
        ] {
            assert_eq!(external_target(&url(raw)), None, "{raw}");
        }
    }

    #[test]
    fn dangerous_schemes_are_refused() {
        for raw in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ms-msdt:/id",
            "intent://scan/#Intent;scheme=zxing;end",
        ] {
            // Url::parse accepts these; validation must refuse them.
            if let Ok(parsed) = Url::parse(raw) {
                assert_eq!(external_target(&parsed), None, "{raw}");
            }
        }
    }

    #[test]
    fn cgnat_targets_never_leave_the_app() {
        // 100.64.0.0/10 is CGNAT shared space (ISP NAT, Tailscale):
        // is_private() misses it, so it used to open externally.
        for raw in [
            "http://100.64.0.1/",
            "https://100.100.100.100/admin",
            "http://100.127.255.255/",
            "http://[::ffff:100.64.0.1]/",
        ] {
            assert_eq!(external_target(&url(raw)), None, "{raw}");
            assert!(is_cgnat_host(url(raw).host_str().unwrap()), "{raw}");
        }
        // Just outside the /10 stays a normal public target.
        for raw in ["https://100.63.0.1/", "https://100.128.0.1/"] {
            assert_eq!(external_target(&url(raw)), Some(raw.to_string()), "{raw}");
        }
    }

    #[test]
    fn ipv6_non_global_targets_never_leave_the_app() {
        // Documentation, multicast, and NAT64 embedding a
        // non-global IPv4 are never a public website; the
        // system browser must not be bounced at them.
        for raw in [
            "http://[2001:db8::1]/",
            "https://[2001:0db8:85a3::8a2e:370:7334]/admin",
            "http://[ff02::1]/",
            "https://[ff05::1:3]/",
            // NAT64 well-known prefix embedding private/CGNAT v4.
            "http://[64:ff9b::a9fe:a9fe]/", // 169.254.169.254
            "http://[64:ff9b::c0a8:101]/",  // 192.168.1.1
            "http://[64:ff9b::6440:101]/",  // 100.64.1.1
            "http://[64:ff9b:1::a00:1]/",   // local-use NAT64, 10.0.0.1
            // Site-local, benchmarking, ORCHIDv2, and the
            // mapped form embedding even a public IPv4.
            "http://[fec0::1]/",
            "http://[feff::1]/",
            "http://[2001:2::1]/",
            "http://[2001:20::1]/",
            "http://[2001:2f::1]/",
            "http://[::ffff:8.8.8.8]/",
        ] {
            assert_eq!(external_target(&url(raw)), None, "{raw}");
        }
        // NAT64 embedding a public v4 and a normal public v6
        // stay ordinary external targets.
        for raw in [
            "https://[64:ff9b::808:808]/",
            "https://[2606:4700:4700::1111]/",
        ] {
            assert_eq!(external_target(&url(raw)), Some(raw.to_string()), "{raw}");
        }
    }

    #[test]
    fn signal_round_trips() {
        let target = "https://github.com/moccalatte/muse-deck/releases/tag/v0.3.3?x=1&y=2";
        let encoded = target
            .replace('%', "%25")
            .replace(':', "%3A")
            .replace('/', "%2F")
            .replace('?', "%3F")
            .replace('&', "%26")
            .replace('=', "%3D");
        let signal = url(&format!(
            "https://muse.ai{SIGNAL_PREFIX}test-nonce/{encoded}"
        ));
        assert!(is_signal(&signal));
        assert_eq!(
            parse_signal(&signal, "test-nonce"),
            Some(target.to_string())
        );
        // Forged signal without the nonce never opens.
        assert_eq!(parse_signal(&signal, "wrong"), None);
        assert_eq!(parse_signal(&signal, ""), None);
    }

    #[test]
    fn hidden_iframe_navigation_is_denied_not_opened_externally() {
        // Issue #1: on macOS these hidden-iframe loads reach
        // on_navigation; the only outcome may be a silent deny,
        // never a system-browser tab on the user's real IP.
        for raw in [
            "https://x-marketing.fbthirdpartypixel.com/tr/muse-ai/",
            "https://js.stripe.com/v3/controller-with-preconnect-abc.html",
            "https://js.stripe.com/v3/m-outer-abc.html",
            "https://github.com/moccalatte/muse-deck/releases",
            "http://example.com/",
            "file:///etc/passwd",
        ] {
            assert_eq!(
                navigation_outcome(&url(raw), false),
                NavigationOutcome::Deny,
                "{raw}"
            );
        }
    }

    #[test]
    fn in_app_navigation_still_allowed() {
        for raw in [
            "https://muse.ai/chat/123",
            "https://accounts.google.com/signin",
            "https://appleid.apple.com/auth/authorize",
            "about:blank",
            "data:text/html,hi",
            "http://127.0.0.1:1234/leak",
        ] {
            assert_eq!(
                navigation_outcome(&url(raw), false),
                NavigationOutcome::AllowInApp,
                "{raw}"
            );
        }
        // Loopback is the smoke home only while it is active.
        assert_eq!(
            navigation_outcome(&url("http://127.0.0.1:1234/"), false),
            NavigationOutcome::Deny
        );
        assert_eq!(
            navigation_outcome(&url("http://127.0.0.1:1234/"), true),
            NavigationOutcome::AllowInApp
        );
    }

    #[test]
    fn clicked_external_link_still_opens_via_signal() {
        // The deny above must not break real clicks: the init
        // script signals them and the shell opens the target.
        let signal = url(
            "https://muse.ai/__muse-deck-external/test-nonce/https%3A%2F%2Fgithub.com%2Fmoccalatte%2Fmuse-deck",
        );
        assert_eq!(
            parse_signal(&signal, "test-nonce"),
            Some("https://github.com/moccalatte/muse-deck".to_string())
        );
    }

    #[test]
    fn trailing_dot_host_stays_in_app_and_signal_hosts_are_bounded() {
        // muse.ai. is the same host; it must not be treated as
        // external (system browser on the real IP).
        assert!(is_in_app_host("muse.ai."));
        assert_eq!(external_target(&url("https://muse.ai./chat")), None);
        assert_eq!(
            navigation_outcome(&url("https://muse.ai./chat"), false),
            NavigationOutcome::AllowInApp
        );
        // Auth-popup signals may only come from in-app origins; a
        // foreign iframe navigating to the signal path on its own
        // origin must not open the system browser.
        assert!(signal_host_allowed(
            &url("https://accounts.google.com/__muse-deck-external/x"),
            false
        ));
        assert!(!signal_host_allowed(
            &url("https://js.stripe.com/__muse-deck-external/x"),
            false
        ));
        assert!(!signal_host_allowed(
            &url("http://accounts.google.com/__muse-deck-external/x"),
            false
        ));
        // Page script must not forge the click/open signals.
        let script = init_script("test-nonce");
        assert!(script.contains("event.isTrusted"));
        assert!(script.contains("userActivation"));
    }

    #[test]
    fn signal_to_internal_or_scheme_is_refused() {
        let signal =
            url("https://muse.ai/__muse-deck-external/test-nonce/https%3A%2F%2Fmuse.ai%2Fchat");
        assert!(is_signal(&signal));
        assert_eq!(parse_signal(&signal, "test-nonce"), None);
        // No-nonce forge of a public target is refused too.
        let forged = url("https://muse.ai/__muse-deck-external/https%3A%2F%2Fevil.example%2F");
        assert_eq!(parse_signal(&forged, "test-nonce"), None);
    }

    #[test]
    fn oauth_authorize_stays_in_app() {
        // Issue #5: connector/MCP login was thrown to the system
        // browser, losing the account session / VPN route. A
        // provider authorize URL returning to muse.ai loads
        // in-app (popup or main frame) and never leaves via the
        // external signal either.
        let authorize = "https://provider.example/oauth/authorize?client_id=abc&response_type=code&redirect_uri=https%3A%2F%2Fmuse.ai%2Fapi%2Fcallback";
        assert!(is_oauth_authorize_url(&url(authorize)));
        assert_eq!(
            navigation_outcome(&url(authorize), false),
            NavigationOutcome::AllowInApp
        );
        assert_eq!(external_target(&url(authorize)), None);
        // Subdomain callback + code_challenge alone is enough.
        assert!(is_oauth_authorize_url(&url(
            "https://auth.provider.example/authorize?code_challenge=xyz&redirect_uri=https%3A%2F%2Fwww.muse.ai%2Fcb"
        )));
        // Well-known authorize path + muse.ai redirect_uri, no
        // other authorize parameter.
        for raw in [
            "https://provider.example/oauth/authorize?redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://provider.example/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://provider.example/authorize?redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            // A domain starting with fc is not a private IPv6.
            "https://fc.provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
        ] {
            assert!(is_oauth_authorize_url(&url(raw)), "{raw}");
        }
        // The init script must not signal authorize URLs, and
        // must not intercept clicks on the provider page itself.
        let script = init_script("test-nonce");
        assert!(script.contains("isOAuthAuthorize"));
        assert!(script.contains("if (isOAuthAuthorize(u)) return null;"));
        assert!(script.contains("!isInAppHost(location.hostname)"));
    }

    #[test]
    fn non_oauth_external_still_denied_or_opened() {
        for raw in [
            "https://provider.example/login?next=/home",
            // redirect_uri elsewhere / look-alike / plain http.
            "https://provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fevil.example%2Fcb",
            "https://provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai.evil.example%2Fcb",
            "https://provider.example/oauth/authorize?client_id=abc&redirect_uri=http%3A%2F%2Fmuse.ai%2Fcb",
            // Two redirect_uris, one elsewhere: refuse both.
            "https://provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb&redirect_uri=https%3A%2F%2Fevil.example%2Fcb",
            // Empty client_id + non-authorize path.
            "https://provider.example/start?client_id=&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            // Plain http / userinfo / private host.
            "http://provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://user@provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://192.168.1.1/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
            "https://localhost/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
        ] {
            assert!(!is_oauth_authorize_url(&url(raw)), "{raw}");
            assert_eq!(
                navigation_outcome(&url(raw), false),
                NavigationOutcome::Deny,
                "{raw}"
            );
        }
        // A plain external link still opens via the signal.
        assert_eq!(
            external_target(&url("https://github.com/moccalatte/muse-deck")),
            Some("https://github.com/moccalatte/muse-deck".to_string())
        );
    }
}
