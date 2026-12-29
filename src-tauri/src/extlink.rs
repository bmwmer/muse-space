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
//! untouched, and only http/https ever leaves the app.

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
        _ => NavigationOutcome::Deny,
    }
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
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(ip) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || match ip {
                    std::net::IpAddr::V4(v4) => {
                        v4.is_private() || v4.is_link_local() || v4.is_broadcast()
                    }
                    std::net::IpAddr::V6(v6) => {
                        v6.is_unique_local()
                            || v6.is_unicast_link_local()
                            || v6.to_ipv4_mapped().is_some_and(|v4| {
                                v4.is_loopback()
                                    || v4.is_private()
                                    || v4.is_link_local()
                                    || v4.is_unspecified()
                            })
                    }
                }
        }
        Err(_) => false,
    }
}

/// Parse the signal navigation back into the external URL to open.
/// Returns None for non-signal URLs and for targets that fail
/// validation (the navigation is still denied by the caller).
pub fn parse_signal(url: &Url) -> Option<String> {
    let encoded = url.path().strip_prefix(SIGNAL_PREFIX)?;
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
pub fn init_script() -> &'static str {
    r#"(function () {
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
  function isExternal(raw) {
    try {
      var u = new URL(raw, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      var host = u.hostname.toLowerCase().replace(/\.$/, '');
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
})();"#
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
    fn signal_round_trips() {
        let target = "https://github.com/moccalatte/muse-deck/releases/tag/v0.3.3?x=1&y=2";
        let encoded = target
            .replace('%', "%25")
            .replace(':', "%3A")
            .replace('/', "%2F")
            .replace('?', "%3F")
            .replace('&', "%26")
            .replace('=', "%3D");
        let signal = url(&format!("https://muse.ai{SIGNAL_PREFIX}{encoded}"));
        assert!(is_signal(&signal));
        assert_eq!(parse_signal(&signal), Some(target.to_string()));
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
            "https://muse.ai/__muse-deck-external/https%3A%2F%2Fgithub.com%2Fmoccalatte%2Fmuse-deck",
        );
        assert_eq!(
            parse_signal(&signal),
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
        let script = init_script();
        assert!(script.contains("event.isTrusted"));
        assert!(script.contains("userActivation"));
    }

    #[test]
    fn signal_to_internal_or_scheme_is_refused() {
        let signal = url("https://muse.ai/__muse-deck-external/https%3A%2F%2Fmuse.ai%2Fchat");
        assert!(is_signal(&signal));
        assert_eq!(parse_signal(&signal), None);
    }
}
