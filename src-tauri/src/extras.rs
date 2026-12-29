//! Extra features: broadcast composer injection,
//! find-in-page, VPN endpoint ping. Scripts run inside the
//! account page only; they never touch other accounts.

use std::net::TcpStream;
use std::time::{Duration, Instant};

/// JS that fills the Muse composer with `text` and clicks send.
/// Returns via console marker the radar can observe; the caller
/// treats eval success as "delivered to page", not "answered".
pub fn broadcast_script(text: &str) -> String {
    let json = serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
    format!(
        r#"(() => {{
  const text = {json};
  const box = document.querySelector('textarea, [contenteditable="true"]');
  if (!box) return;
  box.focus();
  if (box.tagName === 'TEXTAREA') {{
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(box, text);
    box.dispatchEvent(new Event('input', {{ bubbles: true }}));
  }} else {{
    document.execCommand('selectAll', false, null);
    document.execCommand('insertText', false, text);
  }}
  setTimeout(() => {{
    const btns = [...document.querySelectorAll('button')];
    // Only a send-labelled button is ever clicked. The old
    // fallback (last enabled button on the page) could hit an
    // unrelated, possibly destructive control when Muse renames
    // the send button; a missed send leaves the text in the
    // composer for the user instead.
    const send = btns.find(b => !b.disabled &&
      /send|kirim/i.test(b.getAttribute('aria-label') || ''));
    if (send) send.click();
  }}, 350);
}})()"#
    )
}

pub fn find_script(query: &str) -> String {
    let json = serde_json::to_string(query).unwrap_or_else(|_| "\"\"".into());
    format!("window.find({json}, false, false, true)")
}

/// TCP connect latency to a VPN endpoint (WireGuard is UDP, so
/// this measures reachability+distance, labelled honestly in UI).
pub fn ping_endpoint(host: &str, port: u16) -> Result<u128, String> {
    let addr = format!("{host}:{port}");
    let start = Instant::now();
    let mut last_err = String::new();
    for sock in std::net::ToSocketAddrs::to_socket_addrs(&addr.as_str())
        .map_err(|e| format!("Cannot resolve {host}: {e}"))?
    {
        match TcpStream::connect_timeout(&sock, Duration::from_secs(3)) {
            Ok(_) => return Ok(start.elapsed().as_millis()),
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!("Endpoint unreachable: {last_err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broadcast_script_escapes_text() {
        let s = broadcast_script("hi \"x\" </script>");
        assert!(s.contains("\\\"x\\\""));
        assert!(!s.contains("hi \"x\""));
        // No blind fallback to the last enabled button: when no
        // send-labelled button exists, nothing is clicked.
        assert!(!s.contains(".pop()"), "{s}");
    }

    #[test]
    fn ping_localhost() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(ping_endpoint("127.0.0.1", port).is_ok());
    }
}
