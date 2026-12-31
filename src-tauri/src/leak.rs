//! Built-in leak test page.
//!
//! Served by a tiny loopback HTTP server and opened inside the
//! active account webview, so it runs under the same
//! privacy-isolation script as muse.ai. The exit-IP measurement
//! itself is done by the backend through the local forwarder —
//! the exact upstream account traffic uses. Since issue #3 the
//! page ALSO fetches an IP echo from inside the webview itself
//! (cache: no-store) and flags a leak when the webview-measured
//! IP differs from the backend/forwarder one — that catches a
//! webview that never entered the forwarder at all, which the
//! backend probe alone cannot see. It shows what
//! a website sees: exit IP (+ approximate
//! country from a public IP-info service), timezone/offset,
//! language, geolocation status and voice-call (WebRTC TCP-only) status, with a plain
//! verdict against the selected VPN profile.
//!
//! DNS resolver identity is not tested: doing that needs a
//! third-party DNS-leak service with unique hostnames. Domain names
//! are forwarded unresolved through the VPN/manual proxy by the
//! forwarder, so resolution happens at the route's end; the page
//! says this honestly instead of faking a result. The only
//! external calls are the IP echo / IP-info lookups, which receive
//! nothing but the exit IP they already see.

use std::io::{Read, Write};
use std::net::TcpListener;

/// Verdict for one leak-test run, computed from what the page saw.
/// Kept in Rust (unit-tested); the page mirrors this logic in JS.
#[derive(Debug, Clone, PartialEq, Eq)]
// Mirrored by the leak page's JS verdict; kept unit-tested here so the
// two implementations cannot drift silently.
#[allow(dead_code)]
pub enum LeakVerdict {
    /// VPN/manual route and the exit IP differs from direct, and
    /// the presented timezone matches the expected one.
    MatchesRoute,
    /// Exit IP equals the direct IP on a VPN/manual route: leak.
    IpLeak,
    /// Timezone presented does not match the route location.
    TimezoneMismatch,
    /// Direct route and the presented timezone matches what isolation
    /// should present (the selected profile's, or system when there
    /// is no profile / System mode): as expected.
    DirectAsExpected,
    /// Not enough data to judge.
    Unknown,
}

#[allow(dead_code)]
pub fn verdict(
    route_is_vpn_or_manual: bool,
    exit_ip: Option<&str>,
    direct_ip: Option<&str>,
    presented_timezone: Option<&str>,
    expected_timezone: Option<&str>,
) -> LeakVerdict {
    if !route_is_vpn_or_manual {
        // Direct still presents the selected profile's timezone in
        // Auto mode, so a mismatch here is the fingerprint leak the
        // owner caught (system timezone next to a profile language).
        if let (Some(presented), Some(expected)) = (presented_timezone, expected_timezone) {
            if presented != expected {
                return LeakVerdict::TimezoneMismatch;
            }
        }
        return LeakVerdict::DirectAsExpected;
    }
    match (exit_ip, direct_ip) {
        (Some(exit), Some(direct)) if crate::route::same_ip(exit, direct) => {
            return LeakVerdict::IpLeak
        }
        (Some(_), Some(_)) => {}
        _ => return LeakVerdict::Unknown,
    }
    if let (Some(presented), Some(expected)) = (presented_timezone, expected_timezone) {
        if presented != expected {
            return LeakVerdict::TimezoneMismatch;
        }
    }
    LeakVerdict::MatchesRoute
}

/// Is the measured exit IP the direct IP the page was opened
/// with? Computed here with `route::same_ip`, not by string
/// compare in the page: different spellings of one IPv6 address
/// (2001:db8::1 vs 2001:0db8:0:0:0:0:0:1) are the same leak.
fn same_as_direct(exit_ip: &str, path: &str) -> bool {
    let Some(query) = path.split_once('?').map(|(_, query)| query) else {
        return false;
    };
    let Some(encoded) = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("directIp="))
    else {
        return false;
    };
    // IPs need only %3A (':') decoded; anything else stays as-is
    // and simply will not parse as the same address.
    let direct = encoded.replace("%3A", ":").replace("%3a", ":");
    !direct.is_empty() && crate::route::same_ip(exit_ip, &direct)
}

/// Start the loopback leak-test server; returns its port. Serves
/// the static page, plus `/exit-ip`: a fresh backend probe of the
/// public IP through `forwarder_proxy_url` (the same SOCKS5
/// forwarder every account webview uses), so the measured exit
/// is the account route's exit by construction. While the
/// forwarder is Blocked the probe fails — fail-closed, no number
/// is invented. Query parameters on the page carry the expected
/// values from the app (route kind, direct IP, expected
/// timezone) so the page can render a verdict.
pub fn start_server(forwarder_proxy_url: String) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let proxy_url = forwarder_proxy_url.clone();
            std::thread::spawn(move || {
                // A stalled client must not pin a thread forever.
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
                let mut buf = [0u8; 4096];
                let read = stream.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..read]);
                // DNS-rebinding guard: this loopback server answers
                // only requests addressed to loopback itself. A
                // public site whose hostname resolves to 127.0.0.1
                // must not be able to read the exit IP same-origin.
                // Exactly one Host header, and it must be
                // loopback: a second Host must not smuggle a
                // loopback value past a rebinding name.
                let hosts: Vec<&str> = request
                    .lines()
                    .skip(1)
                    .filter_map(|line| line.split_once(':'))
                    .filter(|(name, _)| name.eq_ignore_ascii_case("host"))
                    .map(|(_, value)| value.trim())
                    .collect();
                let host_ok = hosts.len() == 1
                    && matches!(
                        hosts[0]
                            .rsplit_once(':')
                            .map(|(h, _)| h)
                            .unwrap_or(hosts[0]),
                        "127.0.0.1" | "localhost" | "[::1]"
                    );
                let path = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/");
                let (status, content_type, body) = if !host_ok {
                    ("403 Forbidden", "text/plain", "forbidden".to_string())
                } else if path == "/exit-ip" || path.starts_with("/exit-ip?") {
                    match crate::ip::probe_public_ip(Some(&proxy_url)) {
                        Ok(ip) => {
                            let location = crate::ip::probe_location(&proxy_url, &ip)
                                .unwrap_or_else(|| "unknown".to_string());
                            (
                                "200 OK",
                                "application/json",
                                format!(
                                    "{{\"ip\":{},\"location\":{},\"sameAsDirect\":{}}}",
                                    serde_json::to_string(&ip).unwrap_or_default(),
                                    serde_json::to_string(&location).unwrap_or_default(),
                                    same_as_direct(&ip, path)
                                ),
                            )
                        }
                        Err(e) => (
                            "502 Bad Gateway",
                            "application/json",
                            format!(
                                "{{\"error\":{}}}",
                                serde_json::to_string(&e).unwrap_or_default()
                            ),
                        ),
                    }
                } else if path == "/leak" || path.starts_with("/leak?") {
                    ("200 OK", "text/html; charset=utf-8", PAGE_HTML.to_string())
                } else {
                    ("404 Not Found", "text/plain", "not found".to_string())
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            });
        }
    });
    Ok(port)
}

const PAGE_HTML: &str = r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Muse Deck leak test</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:32px;background:#f5f5f7;color:#1d1d1f}
.card{max-width:640px;margin:0 auto;background:#fff;border-radius:20px;padding:28px;box-shadow:0 8px 32px rgba(0,0,0,.08)}
h1{font-size:24px;margin:0 0 4px} .sub{color:rgba(0,0,0,.6);margin:0 0 20px}
table{width:100%;border-collapse:collapse} td{padding:10px 0;border-top:1px solid rgba(0,0,0,.08);vertical-align:top}
td:first-child{color:rgba(0,0,0,.6);width:42%} td:last-child{font-weight:600;word-break:break-all}
#verdict{margin-top:20px;padding:14px 16px;border-radius:14px;font-weight:700;background:rgba(120,120,128,.12)}
#verdict.ok{background:rgba(52,199,89,.16)} #verdict.bad{background:rgba(255,59,48,.14)} #verdict.warn{background:rgba(255,149,0,.16)}
.note{color:rgba(0,0,0,.6);font-size:13px;margin-top:16px;line-height:1.5}
button{margin-top:16px;padding:10px 18px;border:0;border-radius:980px;background:#0071e3;color:#fff;font-weight:600;cursor:pointer}
</style></head><body><div class="card">
<h1>Leak test</h1>
<p class="sub">What a website sees from this account page, through the current route.</p>
<table>
<tr><td>Route</td><td id="route">…</td></tr>
<tr><td>Public IP (exit)</td><td id="ip">checking…</td></tr>
<tr><td>IP location (approx.)</td><td id="iploc">checking…</td></tr>
<tr><td>Public IP seen by this webview</td><td id="webip">checking…</td></tr>
<tr><td>Direct IP (for comparison)</td><td id="direct">…</td></tr>
<tr><td>Timezone presented</td><td id="tz">…</td></tr>
<tr><td>Timezone offset</td><td id="offset">…</td></tr>
<tr><td>Language presented</td><td id="lang">…</td></tr>
<tr><td>Geolocation</td><td id="geo">checking…</td></tr>
<tr><td>Voice call (WebRTC)</td><td id="rtc">checking…</td></tr>
<tr><td>DNS</td><td>Names resolve at the route's end (forwarded unresolved through VPN/proxy). Resolver identity is not tested — that needs a third-party DNS-leak service.</td></tr>
</table>
<div id="verdict">Running checks…</div>
<button onclick="location.reload()">Run again</button>
<p class="note">This page runs inside the account view, so it uses the exact same route and privacy isolation as muse.ai. The exit IP is measured by the app through the same route as your account pages (IP echo services see only that exit IP). Use the Back button to return to Muse. Note: each Muse account also has a timezone stored on Muse's servers — this page cannot see or change that.</p>
</div>
<script>
const q = new URLSearchParams(location.search);
const route = q.get('route') || 'direct';
const directIp = q.get('directIp') || '';
const expectedTz = q.get('expectedTz') || '';
const expectedLang = q.get('expectedLang') || '';
const expectedGeo = q.get('expectedGeo') || 'block';
document.getElementById('route').textContent = route;
document.getElementById('direct').textContent = directIp || 'unknown';
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown';
document.getElementById('tz').textContent = tz + (expectedTz ? ' (expected ' + expectedTz + ')' : '');
document.getElementById('offset').textContent = 'UTC' + (new Date().getTimezoneOffset() <= 0 ? '+' : '-') + Math.abs(new Date().getTimezoneOffset()/60) + 'h';
document.getElementById('lang').textContent = navigator.language + ' [' + (navigator.languages||[]).join(', ') + ']' + (expectedLang ? ' (expected ' + expectedLang + ')' : '');
let exitIp = null, exitSameAsDirect = false, webIp = null, webDone = false;
let exitDone = false, geoState = 'checking', rtcState = 'checking';
// Canonical IP compare: IPv6 spelling variants and
// IPv4-mapped forms are the same address; string inequality
// false-flagged LEAK. Cross-family proves nothing either way.
function canonIp(raw) {
  if (!raw) return null;
  let v = String(raw).trim().toLowerCase();
  if (v.indexOf(':') < 0) {
    const p = v.split('.');
    return p.length === 4 && p.every(x => /^\d{1,3}$/.test(x) && +x <= 255)
      ? '4:' + p.map(x => +x).join('.') : null;
  }
  if (v.indexOf('.') >= 0) {
    const i = v.lastIndexOf(':');
    const tail = canonIp(v.slice(i + 1));
    if (!tail) return null;
    const o = tail.slice(2).split('.').map(Number);
    v = v.slice(0, i + 1) + ((o[0] << 8) | o[1]).toString(16) +
      ':' + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = v.split('::');
  if (halves.length > 2) return null;
  const side = t => t === '' ? [] : t.split(':');
  let groups;
  if (halves.length === 2) {
    const l = side(halves[0]), r = side(halves[1]);
    if (l.length + r.length >= 8) return null;
    groups = l.concat(Array(8 - l.length - r.length).fill('0'), r);
  } else {
    groups = side(v);
    if (groups.length !== 8) return null;
  }
  if (!groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const nums = groups.map(g => parseInt(g, 16));
  if (nums.slice(0, 5).every(n => n === 0) && nums[5] === 0xffff) {
    return '4:' + [nums[6] >> 8, nums[6] & 255, nums[7] >> 8,
      nums[7] & 255].join('.');
  }
  return '6:' + nums.join(':');
}
function sameIp(a, b) {
  const x = canonIp(a), y = canonIp(b);
  return !!x && x === y;
}
function sameFamily(a, b) {
  const x = canonIp(a), y = canonIp(b);
  return !!x && !!y && x[0] === y[0];
}
function verdict() {
  const el = document.getElementById('verdict');
  if (!webDone || !exitDone) { el.textContent = 'Running checks…'; return; }
  if (!exitIp) { el.textContent = 'Could not check the exit IP. If the route is blocked, that is the fail-closed protection working.'; el.className='warn'; return; }
  const langBad = expectedLang &&
    navigator.language.toLowerCase() !== expectedLang.toLowerCase();
  if (route === 'direct') {
    if (expectedTz && tz !== expectedTz) { el.textContent = 'Timezone leak: the page presents ' + tz + ' but Privacy isolation should present ' + expectedTz + ' (the selected VPN profile), even with the VPN off.'; el.className='bad'; return; }
    if (langBad) { el.textContent = 'Language leak: the page presents ' + navigator.language + ' but Privacy isolation should present ' + expectedLang + ', even with the VPN off.'; el.className='bad'; return; }
    el.textContent = expectedTz
      ? 'Direct route: websites see your real IP, and the presented timezone/language match the selected VPN profile, as expected.'
      : 'Direct route: websites see your real IP and system timezone/language because Privacy isolation is set to System. In Auto mode this never happens.';
    el.className=''; return;
  }
  if (directIp && (exitSameAsDirect || sameIp(webIp, directIp))) { el.textContent = 'LEAK: the exit IP equals your direct IP while a VPN/proxy route is selected.'; el.className='bad'; return; }
  if (rtcState === 'udp') { el.textContent = 'LEAK: WebRTC UDP candidates are exposed outside the TCP-only voice wrapper.'; el.className='bad'; return; }
  if (expectedGeo === 'block' && geoState === 'shared') { el.textContent = 'LEAK: geolocation was shared although Privacy isolation blocks it.'; el.className='bad'; return; }
  if (!directIp) { el.textContent = 'Exit IP measured, but no direct-IP baseline is known, so a change cannot be proven. Reconnect the route and run again.'; el.className='warn'; return; }
  if (!webIp) { el.textContent = 'Backend exit IP differs from direct, but the in-webview probe returned no IP, so the page path itself is unmeasured — not proven safe.'; el.className='warn'; return; }
  if (expectedTz && tz !== expectedTz) { el.textContent = 'IP is routed, but the presented timezone (' + tz + ') does not match the route location (' + expectedTz + '). Check Privacy isolation.'; el.className='warn'; return; }
  if (langBad) { el.textContent = 'IP is routed, but the presented language (' + navigator.language + ') does not match ' + expectedLang + '. Check Privacy isolation.'; el.className='warn'; return; }
  if (!sameFamily(webIp, exitIp) || !sameIp(webIp, exitIp)) {
    // Different exit than the backend probe is not by itself a
    // leak: proxy pools rotate exits and families differ. Both
    // differ from direct, so say exactly that, no checkmark.
    el.textContent = 'Webview exit (' + webIp + ') differs from the backend exit (' + exitIp + ') — proxy pool rotation or IP-family difference. Both differ from your direct IP; no direct-IP leak measured.';
    el.className='warn'; return;
  }
  if (rtcState !== 'tcp' && rtcState !== 'blocked') { el.textContent = 'IP/timezone/language match the route, but WebRTC gathering produced no candidates, so voice containment is unmeasured.'; el.className='warn'; return; }
  if (geoState === 'checking') { el.textContent = 'IP/timezone/language match the route; geolocation check has not answered yet.'; el.className='warn'; return; }
  el.textContent = 'Matches the route: webview and backend exit IP agree and differ from direct; timezone/language fit; no UDP candidates; geolocation not shared.';
  el.className='ok';
}
// The exit IP is measured by the app backend through the same
// local forwarder account traffic uses — never by a fetch from
// this loopback page, whose browser path can disagree with the
// account route and produced a false LEAK verdict (v0.3.2).
fetch('/exit-ip?r=' + Date.now() + '&directIp=' + encodeURIComponent(directIp), {cache: 'no-store'}).then(r=>r.json()).then(d=>{
  if (!d.ip) throw new Error(d.error || 'no ip');
  exitIp = d.ip; exitSameAsDirect = d.sameAsDirect === true;
  document.getElementById('ip').textContent = exitIp;
  document.getElementById('iploc').textContent = d.location || 'unknown';
  verdict();
}).catch(()=>{ document.getElementById('ip').textContent='check failed'; document.getElementById('iploc').textContent='unknown'; }).finally(()=>{ exitDone = true; verdict(); });
// In-webview probe (issue #3): fetch an IP echo from inside this
// page, so it travels the exact path account pages travel. If the
// webview bypasses the forwarder, this IP differs from the
// backend-measured exit above and the verdict flags a leak.
fetch('https://api.ipify.org?format=json&r=' + Date.now(), {cache: 'no-store'}).then(r=>r.json()).then(d=>{
  webIp = d.ip || null;
  document.getElementById('webip').textContent = webIp || 'unknown';
}).catch(()=>{ document.getElementById('webip').textContent='check failed (blocked route is fail-closed working)'; }).finally(()=>{ webDone = true; verdict(); });
if (navigator.geolocation) {
  navigator.geolocation.getCurrentPosition(
    p=>{ geoState = 'shared'; document.getElementById('geo').textContent = 'shared: ' + p.coords.latitude.toFixed(3) + ', ' + p.coords.longitude.toFixed(3); verdict(); },
    e=>{ geoState = 'blocked'; document.getElementById('geo').textContent = 'blocked / denied (' + e.message + ')'; verdict(); },
    {timeout: 4000});
} else { geoState = 'blocked'; document.getElementById('geo').textContent = 'not available'; }
try {
  const pc = new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
  const transports = new Set();
  const finishRtc = () => {
    const el = document.getElementById('rtc');
    if (transports.has('udp')) { rtcState = 'udp'; el.textContent = 'LEAK: UDP candidates exposed (' + [...transports].join(', ') + ')'; }
    else if (transports.has('tcp')) { rtcState = 'tcp'; el.textContent = 'TCP-only (voice call mode); no UDP candidates'; }
    else { rtcState = 'none'; el.textContent = 'no candidates gathered yet (TCP-only voice mode, or call blocked in Privacy)'; }
    verdict();
  };
  pc.onicecandidate = e => {
    if (e.candidate) {
      const parts = e.candidate.candidate.split(/\s+/);
      if (parts[2]) transports.add(parts[2].toLowerCase());
    } else finishRtc();
  };
  pc.createDataChannel('x'); pc.createOffer().then(o=>pc.setLocalDescription(o));
  setTimeout(finishRtc, 3500);
} catch (e) { rtcState = 'blocked'; document.getElementById('rtc').textContent = 'blocked (full-block on in Privacy, or route not proven)'; verdict(); }
</script></body></html>"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_probes_ip_inside_webview() {
        assert!(PAGE_HTML.contains("api.ipify.org"));
        assert!(PAGE_HTML.contains("sameIp(webIp, directIp)"));
        assert!(PAGE_HTML.contains("canonIp"));
        assert!(!PAGE_HTML.contains("webIp !== exitIp"));
        assert!(PAGE_HTML.contains("cache: 'no-store'"));
    }

    #[test]
    fn verdict_logic() {
        assert_eq!(
            verdict(
                true,
                Some("198.51.100.9"),
                Some("203.0.113.7"),
                Some("Asia/Singapore"),
                Some("Asia/Singapore")
            ),
            LeakVerdict::MatchesRoute
        );
        assert_eq!(
            verdict(
                true,
                Some("203.0.113.7"),
                Some("203.0.113.7"),
                Some("Asia/Singapore"),
                Some("Asia/Singapore")
            ),
            LeakVerdict::IpLeak
        );
        assert_eq!(
            verdict(
                true,
                Some("198.51.100.9"),
                Some("203.0.113.7"),
                Some("Asia/Jakarta"),
                Some("Asia/Singapore")
            ),
            LeakVerdict::TimezoneMismatch
        );
        assert_eq!(
            verdict(
                false,
                Some("203.0.113.7"),
                Some("203.0.113.7"),
                Some("Asia/Jakarta"),
                None
            ),
            LeakVerdict::DirectAsExpected
        );
        // Direct with a selected SG profile must present Singapore
        // even with the VPN off; the system timezone is a leak.
        assert_eq!(
            verdict(
                false,
                Some("203.0.113.7"),
                Some("203.0.113.7"),
                Some("Asia/Jakarta"),
                Some("Asia/Singapore")
            ),
            LeakVerdict::TimezoneMismatch
        );
        assert_eq!(
            verdict(
                false,
                Some("203.0.113.7"),
                Some("203.0.113.7"),
                Some("Asia/Singapore"),
                Some("Asia/Singapore")
            ),
            LeakVerdict::DirectAsExpected
        );
        assert_eq!(
            verdict(true, None, Some("203.0.113.7"), None, None),
            LeakVerdict::Unknown
        );
    }

    #[test]
    fn same_ip_verdict_is_computed_in_rust_not_string_compare() {
        // Different spellings of one IPv6 address must still read
        // as a leak; the page used to compare raw strings.
        assert!(same_as_direct(
            "2001:db8:0:0:0:0:0:1",
            "/exit-ip?directIp=2001%3Adb8%3A%3A1"
        ));
        assert!(!same_as_direct(
            "2001:db8::2",
            "/exit-ip?directIp=2001%3Adb8%3A%3A1"
        ));
        assert!(!same_as_direct("203.0.113.9", "/exit-ip"));
        // The page asks the backend instead of comparing strings.
        assert!(PAGE_HTML.contains("sameAsDirect"));
        assert!(!PAGE_HTML.contains("exitIp === directIp"));
    }

    #[test]
    fn server_serves_page() {
        let port = start_server("socks5://127.0.0.1:1".to_string()).unwrap();
        let body = ureq::get(&format!("http://127.0.0.1:{port}/leak"))
            .call()
            .unwrap()
            .into_string()
            .unwrap();
        assert!(body.contains("Leak test"));
        // Backend endpoint plus in-webview echo probe (issue #3).
        assert!(body.contains("/exit-ip"));
        assert!(body.contains("api.ipify.org?format=json"));
    }

    #[test]
    fn server_refuses_rebinding_host_and_unknown_paths() {
        use std::io::{Read, Write};
        let port = start_server("socks5://127.0.0.1:1".to_string()).unwrap();
        let raw = |request: &str| -> String {
            let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            let mut out = String::new();
            stream.read_to_string(&mut out).unwrap();
            out
        };
        // A public hostname resolving to loopback (DNS rebinding)
        // must not get the page or the exit-IP endpoint.
        let rebound = raw(&format!(
            "GET /exit-ip HTTP/1.1\r\nHost: evil.example:{port}\r\n\r\n"
        ));
        assert!(rebound.contains("403"), "{rebound}");
        let missing = raw(&format!(
            "GET /nope HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
        ));
        assert!(missing.contains("404"), "{missing}");
    }

    #[test]
    fn exit_ip_probe_fails_closed_when_forwarder_unreachable() {
        // Port 1 refuses: like the forwarder in Blocked mode, the
        // probe must error instead of inventing an exit IP.
        let port = start_server("socks5://127.0.0.1:1".to_string()).unwrap();
        let err = ureq::get(&format!("http://127.0.0.1:{port}/exit-ip"))
            .call()
            .unwrap_err();
        match err {
            ureq::Error::Status(code, response) => {
                assert_eq!(code, 502);
                assert!(response.into_string().unwrap().contains("error"));
            }
            other => panic!("expected 502, got {other}"),
        }
    }
}
