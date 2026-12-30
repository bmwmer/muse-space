//! Public-IP probing, direct or through a proxy.
//!
//! Probing never touches muse.ai; it asks small public echo services.
//! A probe through the tunnel SOCKS5 is how the app proves the IP really
//! changed before it lets account traffic flow.

use std::net::IpAddr;
use std::time::Duration;

const ENDPOINTS: &[&str] = &[
    "https://api.ipify.org",
    "https://api64.ipify.org",
    "https://icanhazip.com",
];

/// Smoke-test override: `MUSE_DECK_IP_PROBE_URL` may point the probe
/// at a loopback http echo server (same guard as the home-URL
/// override). Never honoured for non-loopback or https URLs, so a
/// stray environment variable cannot redirect IP checks elsewhere.
fn probe_endpoints() -> Vec<String> {
    if let Ok(raw) = std::env::var("MUSE_DECK_IP_PROBE_URL") {
        if let Ok(url) = url::Url::parse(&raw) {
            let loopback = matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"));
            if url.scheme() == "http" && loopback {
                return vec![raw];
            }
        }
    }
    ENDPOINTS.iter().map(|s| s.to_string()).collect()
}

/// `proxy_url`: `socks5://127.0.0.1:port`, `http://host:port`, or None for direct.
pub fn probe_public_ip(proxy_url: Option<&str>) -> Result<String, String> {
    probe_with_timeouts(proxy_url, 6, 8)
}

/// Shorter-timeout probe for monitor cross-checks: the monitor must
/// not stall for half a minute deciding whether a tunnel died.
pub fn probe_public_ip_quick(proxy_url: Option<&str>) -> Result<String, String> {
    probe_with_timeouts(proxy_url, 3, 4)
}

/// Probe one address family specifically (api.ipify.org is
/// IPv4-only, api6.ipify.org IPv6-only). Route proof compares
/// like with like: when the route answers in the other family
/// than the direct baseline, the baseline is re-probed in the
/// route's family instead of treating cross-family answers as
/// proof the IP changed (a dual-stack direct connection answers
/// both families itself).
pub fn probe_public_ip_family(proxy_url: Option<&str>, ipv6: bool) -> Result<String, String> {
    probe_public_ip_family_timeouts(proxy_url, ipv6, 6, 8)
}

/// Shorter-timeout family probe for the route monitor, which
/// must not stall its loop on a re-baseline.
pub fn probe_public_ip_family_quick(proxy_url: Option<&str>, ipv6: bool) -> Result<String, String> {
    probe_public_ip_family_timeouts(proxy_url, ipv6, 3, 4)
}

fn probe_public_ip_family_timeouts(
    proxy_url: Option<&str>,
    ipv6: bool,
    connect_secs: u64,
    read_secs: u64,
) -> Result<String, String> {
    // Smoke override: the loopback echo answers whatever family
    // it answers; the caller still family-checks the result.
    if probe_endpoints().len() == 1 && probe_endpoints()[0].starts_with("http://") {
        return probe_with_timeouts(proxy_url, connect_secs, read_secs);
    }
    let endpoint = if ipv6 {
        "https://api6.ipify.org"
    } else {
        "https://api.ipify.org"
    };
    let ip = probe_endpoints_with(proxy_url, connect_secs, read_secs, &[endpoint.to_string()])?;
    // The family-specific endpoint must actually answer in that
    // family; anything else is not a baseline for comparison.
    match ip.parse::<IpAddr>() {
        Ok(parsed) if parsed.is_ipv6() == ipv6 => Ok(ip),
        _ => Err(format!(
            "The {} IP check answered in the wrong address family.",
            if ipv6 { "IPv6" } else { "IPv4" }
        )),
    }
}

fn probe_with_timeouts(
    proxy_url: Option<&str>,
    connect_secs: u64,
    read_secs: u64,
) -> Result<String, String> {
    probe_endpoints_with(proxy_url, connect_secs, read_secs, &probe_endpoints())
}

fn probe_endpoints_with(
    proxy_url: Option<&str>,
    connect_secs: u64,
    read_secs: u64,
    endpoints: &[String],
) -> Result<String, String> {
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(connect_secs))
        .timeout_read(Duration::from_secs(read_secs))
        .user_agent("MuseDeck/0.1 (+https://github.com/moccalatte/muse-deck)");
    if let Some(url) = proxy_url {
        let proxy =
            ureq::Proxy::new(url).map_err(|e| format!("Proxy address is not valid: {e}"))?;
        builder = builder.proxy(proxy);
    }
    let agent = builder.build();
    let mut last_error = String::new();
    for endpoint in endpoints {
        match agent.get(endpoint).call() {
            // Bounded read: an echo endpoint (or a redirect target)
            // must not be able to stream an unbounded body into
            // memory; a real IP answer is a few dozen bytes.
            Ok(response) => match read_capped(response, 1024) {
                Ok(body) => {
                    let ip = body.trim().to_string();
                    if ip.parse::<IpAddr>().is_ok() {
                        return Ok(ip);
                    }
                    last_error =
                        format!("{endpoint} returned something that is not an IP address.");
                }
                Err(e) => last_error = e.to_string(),
            },
            Err(e) => last_error = e.to_string(),
        }
    }
    Err(format!("Could not check the public IP ({last_error})."))
}

fn read_capped(response: ureq::Response, cap: u64) -> Result<String, String> {
    use std::io::Read;
    let mut text = String::new();
    response
        .into_reader()
        .take(cap)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    Ok(text)
}

/// Approximate location of an exit IP, looked up through the same
/// proxy so the lookup itself cannot reveal a different route.
/// Best-effort: `None` renders as "unknown" on the leak page.
pub fn probe_location(proxy_url: &str, ip: &str) -> Option<String> {
    let proxy = ureq::Proxy::new(proxy_url).ok()?;
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(4))
        .timeout_read(Duration::from_secs(5))
        .proxy(proxy)
        .user_agent("MuseDeck/0.1 (+https://github.com/moccalatte/muse-deck)")
        .build();
    let body = read_capped(
        agent.get(&format!("https://ipwho.is/{ip}")).call().ok()?,
        64 * 1024,
    )
    .ok()?;
    let value: serde_json::Value = serde_json::from_str(&body).ok()?;
    let parts: Vec<&str> = ["city", "region", "country"]
        .iter()
        .filter_map(|key| value.get(key).and_then(|v| v.as_str()))
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(", "))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn endpoints_are_https() {
        assert!(super::ENDPOINTS.iter().all(|e| e.starts_with("https://")));
    }
}
