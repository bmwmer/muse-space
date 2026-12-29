//! Per-account e-mail autofill on the muse.ai sign-in screen.
//!
//! Only the e-mail field is ever filled, only when it is empty, and
//! the form is never submitted. Muse Deck never stores a Muse
//! password — there is deliberately no code path here that touches a
//! password field. The feature is per account, can be switched off,
//! and deleting the stored e-mail removes it entirely.
//!
//! The script runs as part of the account webview initialization
//! script (same delivery as privacy isolation) and re-checks briefly
//! because the sign-in form is rendered by a SPA after load. It only
//! acts on muse.ai hosts (plus loopback during local smoke tests,
//! where the test page stands in for the sign-in screen).

/// Validate an e-mail address loosely: one `@`, a dotted domain, no
/// spaces or control characters. This is a typo guard for a stored
/// profile field, not an RFC parser.
pub fn valid_email(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() || text.len() > 254 {
        return false;
    }
    if text.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    let Some((local, domain)) = text.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !domain.contains('@')
}

/// Initialization script fragment. `email` is JSON-encoded into the
/// script as a seed only: the live value lives in localStorage and
/// is updated by `update_script`, because account webviews are
/// created once and outlive e-mail changes. Clearing happens through
/// `update_script`, never by resurrecting a baked-in value.
pub fn init_script(email: Option<&str>, enabled: bool, allow_loopback: bool) -> String {
    let value = if enabled { email.unwrap_or("") } else { "" };
    // Loopback is the smoke-test home page only. In production the
    // account webview also loads the built-in leak-test page on
    // 127.0.0.1, and the stored e-mail must not be seeded into that
    // origin's localStorage either.
    let loopback_check = if allow_loopback {
        " || host === '127.0.0.1' || host === 'localhost'"
    } else {
        ""
    };
    let encoded = serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(function(){{
  var email = {encoded};
  // Host check FIRST: account webviews also load identity-provider
  // pages (Google/Facebook/Apple/Microsoft) in the same profile,
  // and the stored e-mail must never be seeded into those origins'
  // localStorage, where their scripts could read it.
  // Top frame + https only: on Windows init scripts run in
  // every subframe, and a Muse Space (same-origin host frame +
  // blob: document) must never be navigated by our signals or
  // scanned as the account page.
  if (window.top !== window.self) return;
  var host = location.hostname;
  if (location.protocol !== 'https:' && !host.match(/^(127\.0\.0\.1|localhost)$/)) return;
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai'){loopback_check})) return;
  // The baked-in value can be stale (the webview outlives e-mail
  // changes): localStorage, updated live by update_script, wins.
  // Only seed it when absent so a deleted e-mail stays deleted.
  try {{
    if (localStorage.getItem('__museDeckEmail') === null && email) {{
      localStorage.setItem('__museDeckEmail', email);
    }}
  }} catch (e) {{}}
  var tries = 0;
  function fill() {{
    tries += 1;
    var stored = '';
    try {{ stored = localStorage.getItem('__museDeckEmail') || ''; }} catch (e) {{}}
    if (!stored) return;
    var fields = document.querySelectorAll(
      'input[type="email"], input[autocomplete="email"], input[name="email"]');
    for (var i = 0; i < fields.length; i++) {{
      var field = fields[i];
      if (field.value) continue;
      var setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value');
      if (setter && setter.set) setter.set.call(field, stored);
      else field.value = stored;
      field.dispatchEvent(new Event('input', {{ bubbles: true }}));
      field.dispatchEvent(new Event('change', {{ bubbles: true }}));
    }}
    if (tries < 40) setTimeout(fill, 500);
  }}
  if (document.readyState === 'loading') {{
    document.addEventListener('DOMContentLoaded', fill);
  }} else {{
    fill();
  }}
}})();
"#
    )
}

/// Push a changed e-mail into an already-loaded page (same pattern as
/// the isolation update script; webviews are never recreated).
pub fn update_script(email: Option<&str>, enabled: bool, allow_loopback: bool) -> String {
    let loopback_check = if allow_loopback {
        " || h === '127.0.0.1' || h === 'localhost'"
    } else {
        ""
    };
    // Force-write the live value first (this is the change/delete
    // path), then run the same fill logic as the init script.
    let value = if enabled { email.unwrap_or("") } else { "" };
    let encoded = serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string());
    // Same host guard as the init script: refresh_autofill evals
    // into whatever page the account currently shows, which may be
    // an identity-provider origin that must not receive the e-mail.
    format!(
        "try {{ var h = location.hostname; \
         if (h === 'muse.ai' || h.endsWith('.muse.ai'){loopback_check}) {{ \
           localStorage.setItem('__museDeckEmail', {encoded}); \
         }} }} catch (e) {{}}\n{}",
        init_script(email, enabled, allow_loopback)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn init_script_never_resurrects_or_overwrites_live_value() {
        // Regression: webviews outlive e-mail changes, so the baked
        // seed must not overwrite localStorage on reload (that broke
        // autofill after saving an e-mail and reloading the page).
        let script = init_script(Some("a@example.com"), true, false);
        assert!(script.contains("=== null"), "{script}");
        let update = update_script(None, false, false);
        assert!(
            update.contains("setItem('__museDeckEmail', \"\")"),
            "{update}"
        );
    }

    #[test]
    fn host_check_runs_before_any_localstorage_write() {
        // Regression: the seed used to run before the host check, so
        // the account e-mail landed in Google/Facebook origins'
        // localStorage during sign-in.
        let script = init_script(Some("dre@example.com"), true, false);
        let host_check = script.find("location.hostname").unwrap();
        let first_write = script.find("localStorage.setItem").unwrap();
        assert!(host_check < first_write, "{script}");
        let update = update_script(Some("dre@example.com"), true, false);
        let guard = update.find("h.endsWith('.muse.ai')").unwrap();
        let write = update.find("localStorage.setItem").unwrap();
        assert!(guard < write, "{update}");
    }

    #[test]
    fn loopback_only_under_smoke_test_home() {
        // Production: the leak-test page lives on 127.0.0.1 inside
        // the account webview; the e-mail must not seed there.
        let prod = init_script(Some("dre@example.com"), true, false);
        assert!(!prod.contains("127.0.0.1"), "{prod}");
        let prod_update = update_script(Some("dre@example.com"), true, false);
        assert!(!prod_update.contains("127.0.0.1"), "{prod_update}");
        let smoke = init_script(Some("dre@example.com"), true, true);
        assert!(smoke.contains("127.0.0.1"));
    }

    #[test]
    fn email_validation() {
        assert!(valid_email("dre@example.com"));
        assert!(valid_email(" first.last+tag@sub.example.co.id "));
        assert!(!valid_email(""));
        assert!(!valid_email("no-at-sign.example.com"));
        assert!(!valid_email("a@b"));
        assert!(!valid_email("a b@example.com"));
        assert!(!valid_email("@example.com"));
        assert!(!valid_email("a@.example.com"));
        assert!(!valid_email("a@example.com@evil.com"));
    }

    #[test]
    fn script_fills_email_only_and_never_passwords() {
        let script = init_script(Some("dre@example.com"), true, false);
        assert!(script.contains("dre@example.com"));
        assert!(script.contains("input[type=\"email\"]"));
        // The whole point: no password field is ever selected,
        // filled, or submitted.
        assert!(!script.to_lowercase().contains("password"));
        assert!(!script.contains("submit"));
        // Disabled or deleted: the stored value is cleared and the
        // address does not appear in the script at all.
        let off = init_script(Some("dre@example.com"), false, false);
        assert!(!off.contains("dre@example.com"));
        let gone = init_script(None, true, false);
        assert!(gone.contains("var email = \"\""));
    }
}
