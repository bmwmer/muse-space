//! Auto-invite: send one app-made roomchat setup text into an
//! awake account's own main chat, through that account's webview.
//!
//! Safety shape, deliberately narrower than broadcast:
//! - The text must be exactly the setup instruction this app
//!   generates (`setupInstruction` in src/roomchat.ts): one line,
//!   the pinned SKILL.md URL, and one `musedeck://room?…` invite
//!   link whose member name matches the quoted name. Arbitrary
//!   text is refused, so this command can never become a general
//!   "type anything into an account" channel.
//! - The composer draft is checked before anything is typed and
//!   again inside the send script (the user may type between the
//!   probe and the send). A non-empty draft that is not already
//!   exactly this invite fails honestly and is never overwritten.
//! - Only a send-labelled button is clicked (same rule as
//!   broadcast): no fallback to "some enabled button", no blind
//!   Enter key.
//! - Success is only claimed when the page itself reports the
//!   composer cleared (or the invite visible as a sent message
//!   with the composer no longer holding it). Eval succeeding is
//!   not proof of sending.
//!
//! Account pages have zero Tauri IPC, so the page reports back
//! over the same intercepted-navigation signal channel as the
//! radar/auto-approve: `location.assign('/__muse-deck-invite/
//! <nonce>/<code>')`, denied in `on_navigation`, account bound
//! by the webview closure. The signal carries only a nonce and a
//! whitelisted outcome code — never the invite text or token,
//! and nothing here logs the text.

use serde::{Deserialize, Serialize};
use tauri::Url;

/// Intercepted in `on_navigation` and never actually loaded.
pub const SIGNAL_PREFIX: &str = "/__muse-deck-invite/";

/// The one SKILL.md the setup instruction points at. Pinned so a
/// look-alike instruction pointing elsewhere is refused.
const SKILL_URL: &str =
    "https://raw.githubusercontent.com/moccalatte/muse-deck/main/roomchat/agent/SKILL.md";

const MAX_INVITE_CHARS: usize = 4096;
/// One batch call may target at most this many accounts; the UI
/// ticks accounts by hand, so anything larger is a caller bug.
pub const MAX_TARGETS: usize = 32;

/// One account + the exact setup text made for that account.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoInviteTarget {
    pub account_id: String,
    pub text: String,
}

/// Per-account outcome for the shell. `code` is the machine
/// label the UI localizes; `message` is plain English fallback
/// prose. Neither ever contains the invite text or token.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoInviteResult {
    pub account_id: String,
    pub ok: bool,
    pub code: String,
    pub message: String,
}

impl AutoInviteResult {
    pub fn fail(account_id: &str, code: &str) -> Self {
        Self {
            account_id: account_id.to_string(),
            ok: false,
            code: code.to_string(),
            message: message_for(code).to_string(),
        }
    }

    pub fn sent(account_id: &str) -> Self {
        Self {
            account_id: account_id.to_string(),
            ok: true,
            code: "sent".to_string(),
            message: message_for("sent").to_string(),
        }
    }
}

/// Plain-English reason per outcome code. The shell owns the
/// localized wording keyed by `code`; this is the fallback.
pub fn message_for(code: &str) -> &'static str {
    match code {
        "sent" => "Invite sent to the main chat.",
        "invalid-invite" => {
            "That text is not a room invite made by this app, so nothing was sent."
        }
        "account-gone" => "That account no longer exists.",
        "account-sleeping" => "Account is sleeping (Off). Turn it On first.",
        "app-locked" => "Muse Deck is locked.",
        "route-blocked" => "Route is blocked (fail-closed), so nothing was sent.",
        "busy" => "An invite is already being sent to this account.",
        "duplicate-target" => "This account was listed twice; only the first invite was sent.",
        "webview-not-ready" => "The account view is not ready yet. Try again in a moment.",
        "needs-sign-in" => "This account needs sign-in first.",
        "wrong-page" => "The account page is not on muse.ai, so nothing was sent.",
        "has-draft" => {
            "The chat box holds an unsent draft, so the invite was not sent and the draft was left untouched."
        }
        "no-composer" => "Chat box not found in the main chat.",
        "no-send-button" => "Send button not found; the invite text was removed again.",
        "fill-failed" => "The invite could not be typed into the chat box.",
        "not-sent" => "Send was clicked but the invite is still in the chat box.",
        "not-verified" => {
            "Could not verify the invite was sent. Check the main chat before trying again."
        }
        "page-not-responding" => "The account page did not respond.",
        "navigation-failed" => "Could not open the main chat.",
        _ => "The invite could not be sent.",
    }
}

/// What the page script reports back over the signal channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageOutcome {
    /// Composer exists and is empty (or already holds exactly
    /// this invite, e.g. a previous fill that never sent).
    Ready,
    HasDraft,
    NoComposer,
    Sent,
    NoSendButton,
    FillFailed,
    NotSent,
    /// Click happened but the end state is ambiguous.
    Unverified,
    Busy,
}

impl PageOutcome {
    pub fn code(self) -> &'static str {
        match self {
            PageOutcome::Ready => "ready",
            PageOutcome::HasDraft => "has-draft",
            PageOutcome::NoComposer => "no-composer",
            PageOutcome::Sent => "sent",
            PageOutcome::NoSendButton => "no-send-button",
            PageOutcome::FillFailed => "fill-failed",
            PageOutcome::NotSent => "not-sent",
            PageOutcome::Unverified => "not-verified",
            PageOutcome::Busy => "busy",
        }
    }

    fn from_code(code: &str) -> Option<Self> {
        Some(match code {
            "ready" => PageOutcome::Ready,
            "has-draft" => PageOutcome::HasDraft,
            "no-composer" => PageOutcome::NoComposer,
            "sent" => PageOutcome::Sent,
            "no-send-button" => PageOutcome::NoSendButton,
            "fill-failed" => PageOutcome::FillFailed,
            "not-sent" => PageOutcome::NotSent,
            "not-verified" => PageOutcome::Unverified,
            "busy" => PageOutcome::Busy,
            _ => return None,
        })
    }
}

pub fn is_signal(url: &Url) -> bool {
    url.path().starts_with(SIGNAL_PREFIX)
}

/// Parse `/__muse-deck-invite/<nonce>/<code>`. Exact shape only:
/// a nonce of 8–64 url-safe chars and one whitelisted code, no
/// query/fragment. Anything else is refused (the navigation is
/// still denied by the caller).
pub fn parse_signal(url: &Url) -> Option<(String, PageOutcome)> {
    if url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    let rest = url.path().strip_prefix(SIGNAL_PREFIX)?;
    let (nonce, code) = rest.split_once('/')?;
    if nonce.len() < 8
        || nonce.len() > 64
        || !nonce.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return None;
    }
    Some((nonce.to_string(), PageOutcome::from_code(code)?))
}

/// Is this URL the account's main chat? Home (`/`) redirects
/// there and the settled spelling is `/thread/main`; both count
/// as "already in the main chat, no navigation needed". The
/// loopback smoke home gets the same paths.
pub fn is_main_chat_url(url: &Url, test_home_active: bool) -> bool {
    let host_ok = match url.host_str() {
        Some(host) if url.scheme() == "https" => {
            let host = host.to_ascii_lowercase();
            host == "muse.ai" || host.ends_with(".muse.ai")
        }
        Some("127.0.0.1" | "localhost") => test_home_active && url.scheme() == "http",
        _ => false,
    };
    host_ok && matches!(url.path(), "/" | "/thread/main" | "/thread/main/")
}

fn valid_member_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// Validate that `text` is exactly a setup instruction this app
/// generates (EN or ID, any of the three speed labels). Returns
/// Err(()) for anything else; the caller reports the generic
/// `invalid-invite` code and never echoes the text back.
pub fn validate_invite_text(text: &str) -> Result<(), ()> {
    if text.is_empty()
        || text.chars().count() > MAX_INVITE_CHARS
        || text.chars().any(|c| c.is_control())
        || text.matches("musedeck://").count() != 1
    {
        return Err(());
    }
    // Split off the quoted member name and speed label, then
    // require the remainder byte-for-byte.
    let (head, rest) = if let Some(rest) = text.strip_prefix("Join the roomchat as \"") {
        ("en", rest)
    } else if let Some(rest) = text.strip_prefix("Ikut roomchat sebagai \"") {
        ("id", rest)
    } else {
        return Err(());
    };
    let (name, rest) = rest.split_once("\" (").ok_or(())?;
    if !valid_member_name(name) {
        return Err(());
    }
    let (label, rest) = rest.split_once("): ").ok_or(())?;
    // Desktop setupInstruction labels, plus the Android twin's
    // longer both-active wording (setupTextBoth) — a setup text
    // this app made on either platform must validate here.
    let labels: &[&str] = if head == "en" {
        &[
            "standby + a backup check every minute",
            "both active at once: standby + a backup check every minute",
            "Fast mode",
            "Saver mode",
        ]
    } else {
        &[
            "standby + cek cadangan tiap 1 menit",
            "keduanya aktif sekaligus: standby + cek cadangan tiap 1 menit",
            "mode Cepat",
            "mode Hemat",
        ]
    };
    if !labels.contains(&label) {
        return Err(());
    }
    let middle = if head == "en" {
        format!("read {SKILL_URL} and install from this invite link (secret): ")
    } else {
        format!("baca {SKILL_URL} lalu pasang dari link undangan ini (rahasia): ")
    };
    let link = rest.strip_prefix(&middle).ok_or(())?;
    // The link is the tail: no trailing prose, no whitespace.
    if link.is_empty() || link.chars().any(char::is_whitespace) {
        return Err(());
    }
    let url = Url::parse(link).map_err(|_| ())?;
    if url.scheme() != "musedeck" || url.host_str() != Some("room") || !url.path().is_empty() {
        return Err(());
    }
    let mut room = None;
    let mut link_name = None;
    let mut token = None;
    let mut endpoint = None;
    let mut anon = None;
    let mut mode = None;
    // Android invite links carry the room title too
    // (buildInviteLink); it is display-only, length-capped.
    let mut title = None;
    for (key, value) in url.query_pairs() {
        let slot = match key.as_ref() {
            "room" => &mut room,
            "name" => &mut link_name,
            "token" => &mut token,
            "url" => &mut endpoint,
            "anon" => &mut anon,
            "mode" => &mut mode,
            "title" => &mut title,
            _ => return Err(()),
        };
        if slot.is_some() {
            return Err(()); // duplicated param
        }
        *slot = Some(value.into_owned());
    }
    let room = room.ok_or(())?;
    let link_name = link_name.ok_or(())?;
    let token = token.ok_or(())?;
    let endpoint = endpoint.ok_or(())?;
    let anon = anon.ok_or(())?;
    if link_name != name || !valid_member_name(&room) {
        return Err(());
    }
    if let Some(mode) = mode {
        if !matches!(mode.as_str(), "both" | "fast" | "saver") {
            return Err(());
        }
    }
    if let Some(title) = title {
        if title.chars().count() > 200 || title.chars().any(|c| c.is_control()) {
            return Err(());
        }
    }
    // Member tokens are server-generated secrets; a short or
    // oddly-shaped value means this link was not made by the app.
    if token.len() < 16
        || token.len() > 256
        || !token.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '~' | '+' | '/' | '=' | '-')
        })
    {
        return Err(());
    }
    if anon.len() < 16 || anon.len() > 1024 || anon.chars().any(char::is_whitespace) {
        return Err(());
    }
    let endpoint = Url::parse(&endpoint).map_err(|_| ())?;
    if endpoint.scheme() != "https" || endpoint.host_str().is_none() {
        return Err(());
    }
    Ok(())
}

/// Shared in-page helpers: signal back to Rust, find the chat
/// composer (visible + enabled, message-like placeholder/aria
/// preferred over a stray search box), read its current draft.
const PAGE_HELPERS: &str = r#"
  const signal = (code) => {
    try { location.assign('/__muse-deck-invite/' + nonce + '/' + code); } catch (e) {}
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 &&
      getComputedStyle(el).visibility !== 'hidden' &&
      getComputedStyle(el).display !== 'none';
  };
  const findComposer = () => {
    const boxes = [...document.querySelectorAll(
      'textarea, [contenteditable="true"]')]
      .filter((b) => visible(b) && !b.disabled && !b.readOnly)
      // A search box is not the composer: its text must neither
      // block navigation as a "draft" nor receive the invite.
      .filter((b) => {
        const hint = ((b.getAttribute('placeholder') || '') + ' ' +
          (b.getAttribute('aria-label') || '')).toLowerCase();
        return !(/search|cari/.test(hint) &&
          !/message|chat|ask|pesan|tanya|reply|balas/.test(hint));
      });
    if (!boxes.length) return null;
    const score = (b) => {
      const hint = ((b.getAttribute('placeholder') || '') + ' ' +
        (b.getAttribute('aria-label') || '')).toLowerCase();
      let s = 0;
      if (/message|chat|ask|pesan|tanya|reply|balas/.test(hint)) s += 4;
      if (/search|cari/.test(hint)) s -= 4;
      const r = b.getBoundingClientRect();
      if (r.top > innerHeight * 0.4) s += 2;
      if (b.tagName === 'TEXTAREA') s += 1;
      return s;
    };
    boxes.sort((a, b2) => score(b2) - score(a));
    return boxes[0];
  };
  const draftOf = (box) => (box.tagName === 'TEXTAREA' || box.value !== undefined
    ? (box.value || '') : (box.innerText || '')).trim();
"#;

fn build_script(template: &str, nonce: &str, text: &str) -> String {
    // Split on the text placeholder first so the invite text is
    // never rescanned for placeholders; JSON-encode both values
    // so quotes/backslashes in the text cannot break out.
    let nonce_json = serde_json::to_string(nonce).unwrap_or_else(|_| "\"\"".into());
    let text_json = serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
    template
        .split("__TEXT_JSON__")
        .map(|part| part.replace("__NONCE_JSON__", &nonce_json))
        .collect::<Vec<_>>()
        .join(&text_json)
}

/// Probe only: report ready / has-draft / no-composer without
/// typing anything. Run before navigating (protects a draft in
/// the chat the user is looking at) and again in the main chat.
pub fn probe_script(nonce: &str, text: &str) -> String {
    let template = format!(
        r#"(() => {{
  const nonce = __NONCE_JSON__;
  const text = __TEXT_JSON__;
{PAGE_HELPERS}
  const box = findComposer();
  if (!box) {{ signal('no-composer'); return; }}
  const draft = draftOf(box);
  signal(!draft || draft === text.trim() ? 'ready' : 'has-draft');
}})()"#
    );
    build_script(&template, nonce, text)
}

/// Fill + send + verify, all in-page, reporting exactly one
/// outcome over the signal channel. The draft is re-checked
/// here (race with the user typing after the probe), the fill
/// is verified before clicking, only a send-labelled button is
/// clicked, and `sent` is reported only once the composer no
/// longer holds the invite.
pub fn send_script(nonce: &str, text: &str) -> String {
    let template = format!(
        r#"(() => {{
  const nonce = __NONCE_JSON__;
  const text = __TEXT_JSON__;
{PAGE_HELPERS}
  // One auto-invite at a time in this page: a second eval while
  // one is in flight (double-click that slipped past the shell
  // and Rust guards) reports busy instead of double-sending.
  const now = Date.now();
  const running = window.__museDeckAutoInvite;
  if (running && running.nonce !== nonce && now - running.at < 20000) {{
    signal('busy'); return;
  }}
  if (running && running.nonce === nonce) return;
  window.__museDeckAutoInvite = {{ nonce, at: now }};
  let done = false;
  const finish = (code) => {{
    if (done) return;
    done = true;
    if (window.__museDeckAutoInvite &&
        window.__museDeckAutoInvite.nonce === nonce) {{
      delete window.__museDeckAutoInvite;
    }}
    signal(code);
  }};
  const box = findComposer();
  if (!box) {{ finish('no-composer'); return; }}
  const draft = draftOf(box);
  if (draft && draft !== text.trim()) {{ finish('has-draft'); return; }}
  const clearOwn = () => {{
    // Remove only text we put there, restoring the empty
    // composer we found; never touch anything else.
    try {{
      if (draftOf(box) !== text.trim()) return;
      box.focus();
      if (box.tagName === 'TEXTAREA') {{
        const setter = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype, 'value').set;
        setter.call(box, '');
        box.dispatchEvent(new Event('input', {{ bubbles: true }}));
      }} else {{
        document.execCommand('selectAll', false, null);
        document.execCommand('delete', false, null);
      }}
    }} catch (e) {{}}
  }};
  if (draft !== text.trim()) {{
    box.focus();
    if (box.tagName === 'TEXTAREA') {{
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype, 'value').set;
      setter.call(box, text);
      box.dispatchEvent(new Event('input', {{ bubbles: true }}));
    }} else {{
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, text);
    }}
  }}
  // The framework may need a tick to accept the fill; verify
  // the composer really holds the invite before clicking send.
  setTimeout(() => {{
    if (draftOf(box) !== text.trim()) {{
      clearOwn();
      finish('fill-failed');
      return;
    }}
    const findSend = () => {{
      // Send-labelled only, never "send feedback"-style controls,
      // and the one nearest the composer wins if several match.
      const boxRect = box.getBoundingClientRect();
      const candidates = [...document.querySelectorAll('button')]
        .filter((b) => !b.disabled && visible(b) &&
          /send|kirim/i.test((b.getAttribute('aria-label') || '') +
            ' ' + (b.getAttribute('title') || '')) &&
          !/feedback|report|laporan/i.test(
            (b.getAttribute('aria-label') || '') + ' ' +
            (b.getAttribute('title') || '')));
      candidates.sort((a, b) =>
        Math.abs(a.getBoundingClientRect().top - boxRect.top) -
        Math.abs(b.getBoundingClientRect().top - boxRect.top));
      return candidates[0] || null;
    }};
    let waited = 0;
    const tryClick = () => {{
      const send = findSend();
      if (!send) {{
        waited += 250;
        if (waited < 2000) {{ setTimeout(tryClick, 250); return; }}
        clearOwn();
        finish('no-send-button');
        return;
      }}
      // Last draft re-check at click time: if the user typed
      // over our fill while we waited, do not send their text.
      if (draftOf(box) !== text.trim()) {{ finish('has-draft'); return; }}
      send.click();
      let checks = 0;
      let clearedChecks = 0;
      const verify = () => {{
        checks += 1;
        const current = findComposer();
        const holding = current && draftOf(current) === text.trim();
        if (!holding) {{
          // Composer cleared (or replaced by an empty one):
          // the message left the box. Require it twice in a
          // row — a failed send can restore the text a beat
          // after clearing. A vanished composer with no trace
          // of the invite is NOT proof on its own; require the
          // invite visible in the page then.
          if (current || (document.body &&
              document.body.innerText.includes(text.trim()))) {{
            clearedChecks += 1;
            if (clearedChecks >= 2) {{
              finish('sent');
              return;
            }}
          }}
        }} else {{
          clearedChecks = 0;
        }}
        if (checks >= 24) {{
          finish(holding ? 'not-sent' : 'not-verified');
          return;
        }}
        setTimeout(verify, 250);
      }};
      setTimeout(verify, 500);
    }};
    tryClick();
  }}, 350);
}})()"#
    );
    build_script(&template, nonce, text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn invite_en() -> String {
        "Join the roomchat as \"beta\" (standby + a backup check every minute): \
         read https://raw.githubusercontent.com/moccalatte/muse-deck/main/roomchat/agent/SKILL.md \
         and install from this invite link (secret): \
         musedeck://room?room=my-room&name=beta&token=AbC123xYz-456_def.789&url=https%3A%2F%2Fexample.supabase.co&anon=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9&mode=both"
            .to_string()
    }

    #[test]
    fn accepts_app_made_invite_en_and_id() {
        assert!(validate_invite_text(&invite_en()).is_ok());
        let id = invite_en()
            .replace(
                "Join the roomchat as \"beta\" (standby + a backup check every minute): read ",
                "Ikut roomchat sebagai \"beta\" (standby + cek cadangan tiap 1 menit): baca ",
            )
            .replace(
                " and install from this invite link (secret): ",
                " lalu pasang dari link undangan ini (rahasia): ",
            );
        assert!(validate_invite_text(&id).is_ok(), "{id}");
        // Legacy speed labels stay readable.
        let fast = invite_en()
            .replace("standby + a backup check every minute", "Fast mode")
            .replace("mode=both", "mode=fast");
        assert!(validate_invite_text(&fast).is_ok());
        // Android twin: longer both-active label + title param.
        let android = invite_en()
            .replace(
                "(standby + a backup check every minute)",
                "(both active at once: standby + a backup check every minute)",
            )
            .replace("mode=both", "title=Tim%20Proyek&mode=both");
        assert!(validate_invite_text(&android).is_ok(), "{android}");
    }

    #[test]
    fn rejects_anything_not_app_made() {
        for bad in [
            "".to_string(),
            "hello, send this anywhere".to_string(),
            format!("{} extra prose", invite_en()),
            format!("prefix {}", invite_en()),
            invite_en().replace("name=beta", "name=alpha"), // name mismatch
            invite_en().replace("token=AbC123xYz-456_def.789", "token=short"),
            invite_en().replace(
                "https%3A%2F%2Fexample.supabase.co",
                "http%3A%2F%2Fexample.supabase.co",
            ),
            invite_en().replace("mode=both", "mode=turbo"),
            invite_en().replace("mode=both", "mode=both&admin=1"),
            invite_en().replace(
                "raw.githubusercontent.com/moccalatte/muse-deck",
                "evil.example/x",
            ),
            format!("{}\nsecond line", invite_en()),
            invite_en().replace("musedeck://room", "musedeck://other"),
        ] {
            assert!(validate_invite_text(&bad).is_err(), "accepted: {bad}");
        }
    }

    #[test]
    fn signal_parsing_is_strict() {
        let ok = Url::parse("https://muse.ai/__muse-deck-invite/abc12345-def/sent").unwrap();
        assert_eq!(
            parse_signal(&ok),
            Some(("abc12345-def".to_string(), PageOutcome::Sent))
        );
        for raw in [
            "https://muse.ai/__muse-deck-invite/abc12345/unknown-code",
            "https://muse.ai/__muse-deck-invite/short/sent",
            "https://muse.ai/__muse-deck-invite/abc12345/sent/extra",
            "https://muse.ai/__muse-deck-invite/abc12345/sent?x=1",
            "https://muse.ai/__muse-deck-invite/abc_12345/sent",
            "https://muse.ai/__muse-deck-agent/working",
        ] {
            assert_eq!(parse_signal(&Url::parse(raw).unwrap()), None, "{raw}");
        }
        assert!(is_signal(&ok));
    }

    #[test]
    fn main_chat_url_shapes() {
        for raw in [
            "https://muse.ai/",
            "https://muse.ai/thread/main",
            "https://muse.ai/thread/main/",
        ] {
            assert!(is_main_chat_url(&Url::parse(raw).unwrap(), false), "{raw}");
        }
        for raw in [
            "https://muse.ai/thread/new",
            "https://muse.ai/thread/550e8400-e29b-41d4-a716-446655440000",
            "https://muse.ai/settings",
            "https://muse.ai.evil.example/thread/main",
            "http://muse.ai/thread/main",
            "http://127.0.0.1:8080/thread/main",
        ] {
            assert!(!is_main_chat_url(&Url::parse(raw).unwrap(), false), "{raw}");
        }
        assert!(is_main_chat_url(
            &Url::parse("http://127.0.0.1:8080/thread/main").unwrap(),
            true
        ));
    }

    #[test]
    fn scripts_guard_draft_and_never_blind_click() {
        let probe = probe_script("nonce-1234", &invite_en());
        assert!(probe.contains("has-draft"));
        assert!(!probe.contains("insertText"), "probe must not type");
        assert!(!probe.contains(".click()"), "probe must not click");

        let send = send_script("nonce-1234", &invite_en());
        // Draft check runs before any fill.
        assert!(
            send.find("has-draft").unwrap() < send.find("insertText").unwrap(),
            "{send}"
        );
        // Only a send-labelled button; no last-button fallback.
        assert!(send.contains("/send|kirim/i"));
        assert!(!send.contains(".pop()"));
        // Success requires the composer to stop holding the invite.
        assert!(send.contains("finish('sent')"));
        assert!(send.contains("not-verified"));
        // The signal carries nonce + code only, never the text.
        assert!(send.contains("'/__muse-deck-invite/' + nonce + '/' + code"));
        // Double-run guard in page.
        assert!(send.contains("__museDeckAutoInvite"));
    }

    #[test]
    fn script_escapes_text() {
        let s = send_script("nonce-1234", "hi \"x\" </script> __NONCE_JSON__");
        assert!(s.contains("\\\"x\\\""));
        assert!(!s.contains("hi \"x\""));
        // Placeholder-looking text is not rescanned/substituted.
        assert!(s.contains("__NONCE_JSON__"));
    }

    #[test]
    fn messages_never_carry_invite_material() {
        for code in [
            "sent",
            "invalid-invite",
            "account-sleeping",
            "route-blocked",
            "has-draft",
            "no-composer",
            "not-verified",
            "busy",
        ] {
            let m = message_for(code);
            assert!(
                !m.contains("musedeck://") && !m.contains("token="),
                "{code}"
            );
        }
    }
}
