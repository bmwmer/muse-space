//! Strict WireGuard `.conf` parser and wireproxy config generator.
//!
//! The WireGuard config format is a standard shared by every provider that
//! offers manual configs: one `[Interface]` section and one `[Peer]`
//! section. Providers differ only in values (DNS, MTU, preshared key,
//! endpoint host/port). This parser whitelists attributes and rejects
//! script/routing keys (`PostUp`, `Table`, ...) so a config file can never
//! smuggle commands into the app. Error messages never contain key values.

use std::collections::BTreeMap;
use std::fmt;
use std::net::IpAddr;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WgConfError(pub String);

impl fmt::Display for WgConfError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for WgConfError {}

fn err<T>(msg: impl Into<String>) -> Result<T, WgConfError> {
    Err(WgConfError(msg.into()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub host: String,
    pub port: u16,
    pub raw: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Interface {
    pub private_key: String,
    pub address: Vec<String>,
    pub dns: Vec<String>,
    pub mtu: Option<u16>,
    pub listen_port: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    pub public_key: String,
    pub preshared_key: Option<String>,
    pub endpoint: Endpoint,
    pub allowed_ips: Vec<String>,
    pub persistent_keepalive: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WgConf {
    pub interface: Interface,
    pub peer: Peer,
}

/// Safe summary for the frontend: no key material.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfSummary {
    pub endpoint_host: String,
    pub endpoint_port: u16,
    pub address_count: usize,
    pub has_preshared_key: bool,
    pub full_tunnel: bool,
}

const INTERFACE_KEYS: &[&str] = &["privatekey", "address", "dns", "mtu", "listenport"];
const PEER_KEYS: &[&str] = &[
    "publickey",
    "presharedkey",
    "allowedips",
    "endpoint",
    "persistentkeepalive",
];
const DANGEROUS_KEYS: &[&str] = &[
    "preup",
    "postup",
    "predown",
    "postdown",
    "table",
    "saveconfig",
];

pub fn is_valid_key(value: &str) -> bool {
    use base64::Engine;
    let v = value.trim();
    if v.len() != 44 || !v.ends_with('=') {
        return false;
    }
    match base64::engine::general_purpose::STANDARD.decode(v) {
        Ok(bytes) => bytes.len() == 32,
        Err(_) => false,
    }
}

fn is_hostname(s: &str) -> bool {
    if s.is_empty() || s.len() > 253 {
        return false;
    }
    // A trailing dot is a valid FQDN root marker.
    let s = s.strip_suffix('.').unwrap_or(s);
    !s.is_empty()
        && s.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

fn parse_cidr_list(value: &str, field: &str) -> Result<Vec<String>, WgConfError> {
    let items: Vec<String> = value
        .split(',')
        .map(|x| x.trim().to_string())
        .filter(|x| !x.is_empty())
        .collect();
    if items.is_empty() {
        return err(format!("{field} is empty."));
    }
    let mut normalized = Vec::with_capacity(items.len());
    for item in &items {
        // WireGuard accepts a bare address (host route); several
        // providers emit Address/AllowedIPs without a prefix.
        // Normalize to /32 or /128 instead of rejecting the config.
        let (addr, prefix_text) = match item.rfind('/') {
            Some(slash) => (&item[..slash], Some(&item[slash + 1..])),
            None => (item.as_str(), None),
        };
        let Ok(ip) = addr.parse::<IpAddr>() else {
            return err(format!(
                "{field} \"{item}\" is not a valid IP/CIDR address."
            ));
        };
        let max = if ip.is_ipv6() { 128 } else { 32 };
        let prefix = match prefix_text {
            Some(text) => {
                let Ok(prefix) = text.parse::<u32>() else {
                    return err(format!("{field} \"{item}\" has a non-numeric prefix."));
                };
                if prefix > max {
                    return err(format!(
                        "{field} \"{item}\" is not a valid IP/CIDR address."
                    ));
                }
                prefix
            }
            None => max,
        };
        normalized.push(format!("{ip}/{prefix}"));
    }
    Ok(normalized)
}

pub fn parse_endpoint(value: &str) -> Result<Endpoint, WgConfError> {
    let v = value.trim();
    let (host, port_str) = if let Some(rest) = v.strip_prefix('[') {
        let Some(close) = rest.find(']') else {
            return err("IPv6 endpoint must look like [address]:port.");
        };
        let host = &rest[..close];
        let Some(port) = rest[close + 1..].strip_prefix(':') else {
            return err("IPv6 endpoint must look like [address]:port.");
        };
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return err("The IPv6 address in Endpoint is not valid.");
        }
        (host.to_string(), port.to_string())
    } else {
        let Some(idx) = v.rfind(':') else {
            return err("Endpoint must look like host:port (example: au-syd.example.com:443).");
        };
        let host = &v[..idx];
        if host.parse::<std::net::Ipv4Addr>().is_err() && !is_hostname(host) {
            return err(format!("Endpoint host \"{host}\" is not valid."));
        }
        (host.to_string(), v[idx + 1..].to_string())
    };
    let Ok(port) = port_str.parse::<u32>() else {
        return err("Endpoint port is not a number.");
    };
    if !(1..=65535).contains(&port) {
        return err("Endpoint port is outside 1-65535.");
    }
    Ok(Endpoint {
        host,
        port: port as u16,
        raw: v.to_string(),
    })
}

/// Parse `.conf` text into a structured config. The result contains the
/// private key and must never be sent to the frontend.
pub fn parse_wireguard_conf(text: &str) -> Result<WgConf, WgConfError> {
    if text.trim().is_empty() {
        return err("The config file is empty.");
    }
    if text.len() > 64 * 1024 {
        return err("The config file is too large (max 64 KB).");
    }
    // OpenVPN (.ovpn) is the most common wrong file (e.g. Surfshark
    // manual-setup downloads default to OpenVPN). Name it plainly
    // instead of failing later on a cryptic key/line error.
    let lower = text.to_ascii_lowercase();
    let ovpn = lower.lines().map(str::trim).any(|l| {
        l == "client"
            || l.starts_with("dev tun")
            || l.starts_with("dev tap")
            || l.starts_with("remote ")
            || l.starts_with("auth-user-pass")
            || l == "<ca>"
            || l == "<cert>"
            || l == "<key>"
            || l.starts_with("proto udp")
            || l.starts_with("proto tcp")
            || l.starts_with("cipher ")
            || l == "nobind"
            || l == "persist-key"
    });
    if ovpn && !lower.contains("[interface]") {
        return err("That is an OpenVPN config (.ovpn), not WireGuard. Muse Deck only supports WireGuard: generate/download a WireGuard .conf from your provider (Surfshark: Manual setup > WireGuard > generate a key pair first), then import that file.");
    }

    let mut interfaces: Vec<BTreeMap<String, String>> = Vec::new();
    let mut peers: Vec<BTreeMap<String, String>> = Vec::new();
    let mut current: Option<&mut BTreeMap<String, String>> = None;

    // Tolerate a UTF-8 BOM (some Windows editors/downloads add one).
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    for (i, raw_line) in text.lines().enumerate() {
        // `lines()` + trim already handles CRLF. Also drop inline
        // comments (`Address = 10.0.0.2/32 # home`) some providers add;
        // no valid value contains " #" or " ;".
        let without_comment = raw_line
            .split(" #")
            .next()
            .unwrap_or(raw_line)
            .split(" ;")
            .next()
            .unwrap_or(raw_line);
        let raw = without_comment.trim();
        if raw.is_empty() || raw.starts_with('#') || raw.starts_with(';') {
            continue;
        }
        if raw.starts_with('[') && raw.ends_with(']') && raw.len() > 2 {
            let name = raw[1..raw.len() - 1].to_ascii_lowercase();
            match name.as_str() {
                "interface" => {
                    interfaces.push(BTreeMap::new());
                    current = interfaces.last_mut();
                }
                "peer" => {
                    peers.push(BTreeMap::new());
                    current = peers.last_mut();
                }
                _ => {
                    return err(format!(
                        "Section [{}] is not recognized. A WireGuard config only has [Interface] and [Peer].",
                        &raw[1..raw.len() - 1]
                    ));
                }
            }
            continue;
        }
        let Some(eq) = raw.find('=') else {
            return err(format!(
                "Line {} is not a \"Key = value\" line inside [Interface]/[Peer].",
                i + 1
            ));
        };
        let Some(section) = current.as_deref_mut() else {
            return err(format!(
                "Line {} is not a \"Key = value\" line inside [Interface]/[Peer].",
                i + 1
            ));
        };
        let key = raw[..eq].trim().to_ascii_lowercase();
        let value = raw[eq + 1..].trim().to_string();
        if DANGEROUS_KEYS.contains(&key.as_str()) {
            return err(format!(
                "\"{key}\" is rejected for safety (script/routing commands must not be embedded in a config)."
            ));
        }
        if section.contains_key(&key) {
            return err(format!("Key \"{key}\" appears twice in one section."));
        }
        section.insert(key, value);
    }

    if interfaces.len() != 1 {
        return err("The config must have exactly one [Interface] section.");
    }
    if peers.len() != 1 {
        return err("The config must have exactly one [Peer] section (one location per profile).");
    }
    let iface = &interfaces[0];
    let peer = &peers[0];

    for k in iface.keys() {
        if !INTERFACE_KEYS.contains(&k.as_str()) {
            return err(format!(
                "Key \"{k}\" in [Interface] is not recognized and is rejected."
            ));
        }
    }
    for k in peer.keys() {
        if !PEER_KEYS.contains(&k.as_str()) {
            return err(format!(
                "Key \"{k}\" in [Peer] is not recognized and is rejected."
            ));
        }
    }

    let Some(private_key) = iface.get("privatekey") else {
        return err("[Interface] has no PrivateKey.");
    };
    if !is_valid_key(private_key) {
        // Placeholder verdict only for a value that is not a real
        // key: a valid base64 key can legitimately contain the
        // substring "your"/"replace" by chance and must import.
        let pk_lower = private_key.to_ascii_lowercase();
        if private_key.contains('<')
            || private_key.contains('>')
            || pk_lower.contains("your")
            || pk_lower.contains("replace")
            || pk_lower.contains("placeholder")
            || pk_lower.contains("privatekey")
        {
            return err("PrivateKey is a placeholder, not a real key. Generate a key pair in your provider's WireGuard setup first (Surfshark: Manual setup > WireGuard), then download and import the .conf again.");
        }
        return err("PrivateKey is not valid (must be 44-character base64, 32 bytes). Make sure the .conf file is complete and unmodified.");
    }
    let Some(address_raw) = iface.get("address") else {
        return err("[Interface] has no Address.");
    };
    let address = parse_cidr_list(address_raw, "Address")?;

    let mut dns = Vec::new();
    if let Some(dns_raw) = iface.get("dns") {
        for d in dns_raw
            .split(',')
            .map(|x| x.trim())
            .filter(|x| !x.is_empty())
        {
            if d.parse::<IpAddr>().is_err() && !is_hostname(d) {
                return err(format!("DNS \"{d}\" is not valid."));
            }
            dns.push(d.to_string());
        }
    }

    let mut mtu = None;
    if let Some(mtu_raw) = iface.get("mtu") {
        match mtu_raw.parse::<u32>() {
            Ok(v) if (576..=9000).contains(&v) => mtu = Some(v as u16),
            _ => return err("MTU must be a number between 576 and 9000."),
        }
    }

    // ListenPort was whitelisted but silently dropped, so a
    // provider config that pins the local UDP port (firewall /
    // port-forward setups) connected from a random port instead.
    let mut listen_port = None;
    if let Some(raw) = iface.get("listenport") {
        match raw.parse::<u32>() {
            Ok(v) if (1..=65535).contains(&v) => listen_port = Some(v as u16),
            _ => return err("ListenPort must be a number between 1 and 65535."),
        }
    }

    let Some(public_key) = peer.get("publickey") else {
        return err("[Peer] has no PublicKey.");
    };
    if !is_valid_key(public_key) {
        return err("PublicKey is not valid (must be 44-character base64, 32 bytes).");
    }
    let mut preshared_key = None;
    if let Some(psk) = peer.get("presharedkey") {
        if !is_valid_key(psk) {
            return err("PresharedKey is not valid (must be 44-character base64, 32 bytes).");
        }
        preshared_key = Some(psk.trim().to_string());
    }
    let Some(endpoint_raw) = peer.get("endpoint") else {
        return err("[Peer] has no Endpoint (the VPN server address).");
    };
    let endpoint = parse_endpoint(endpoint_raw)?;
    let Some(allowed_raw) = peer.get("allowedips") else {
        return err("[Peer] has no AllowedIPs.");
    };
    let allowed_ips = parse_cidr_list(allowed_raw, "AllowedIPs")?;

    let mut persistent_keepalive = 25u16;
    if let Some(ka) = peer.get("persistentkeepalive") {
        match ka.parse::<u32>() {
            Ok(v) if v <= 65535 => persistent_keepalive = v as u16,
            _ => return err("PersistentKeepalive must be a number between 0 and 65535."),
        }
    }

    Ok(WgConf {
        interface: Interface {
            private_key: private_key.trim().to_string(),
            address,
            dns,
            mtu,
            listen_port,
        },
        peer: Peer {
            public_key: public_key.trim().to_string(),
            preshared_key,
            endpoint,
            allowed_ips,
            persistent_keepalive,
        },
    })
}

pub fn summarize(parsed: &WgConf) -> ConfSummary {
    ConfSummary {
        endpoint_host: parsed.peer.endpoint.host.clone(),
        endpoint_port: parsed.peer.endpoint.port,
        address_count: parsed.interface.address.len(),
        has_preshared_key: parsed.peer.preshared_key.is_some(),
        // Full tunnel means IPv4 is routed; "::/0" alone leaves
        // IPv4 (most of muse.ai) unrouted and must still warn.
        full_tunnel: parsed.peer.allowed_ips.iter().any(|a| a == "0.0.0.0/0"),
    }
}

/// A resolver the runtime may use. Provider in-tunnel private
/// DNS (e.g. Proton 10.2.0.1, Mullvad 10.64.0.1, Windscribe
/// 10.255.255.1), CGNAT and ULA resolvers are kept: their
/// queries ride the tunnel and that is the intended resolver.
/// Only addresses that can never be a tunnel-side resolver are
/// dropped: loopback, unspecified, link-local, multicast,
/// broadcast and documentation ranges.
fn usable_resolver(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            !v4.is_loopback()
                && !v4.is_unspecified()
                && !v4.is_link_local()
                && !v4.is_multicast()
                && !v4.is_broadcast()
                && !v4.is_documentation()
        }
        IpAddr::V6(v6) => {
            !v6.is_loopback()
                && !v6.is_unspecified()
                && !v6.is_unicast_link_local()
                && !v6.is_multicast()
                && v6
                    .to_ipv4_mapped()
                    .is_none_or(|v4| usable_resolver(IpAddr::V4(v4)))
                && !(v6.segments()[0] == 0x2001 && v6.segments()[1] == 0x0db8)
        }
    }
}

/// Generate a wireproxy config: userspace WireGuard exposed as a SOCKS5
/// proxy bound to localhost only. `CheckAlive` feeds wireproxy's `/readyz`
/// health endpoint.
pub fn build_wireproxy_conf(parsed: &WgConf, socks_port: u16) -> Result<String, WgConfError> {
    if socks_port == 0 {
        return err("Local SOCKS5 port is not valid.");
    }
    let mut lines: Vec<String> = Vec::new();
    lines.push("[Interface]".into());
    lines.push(format!("Address = {}", parsed.interface.address.join(", ")));
    lines.push(format!("PrivateKey = {}", parsed.interface.private_key));
    // DNS must never fall back to the system resolver: wireproxy
    // without DNS uses the OS resolver, so lookups would leave
    // over the real connection while the IP probe still proves
    // "connected". Keep IP-literal resolvers whose family the
    // interface can source, including provider in-tunnel
    // private/CGNAT/ULA DNS (10.2.0.1, 10.64.0.1,
    // 10.255.255.1): those ride the tunnel and are intended.
    // Hostname/search-domain entries are not resolvers, and
    // only loopback, unspecified, link-local, multicast,
    // broadcast, documentation and family-mismatched entries
    // are dropped — a resolver the interface cannot source
    // leaves the tunnel DNS-less. When nothing usable
    // remains, inject a public resolver (queries ride the
    // tunnel). Mirrors Android runtimeDnsServers.
    let has_ipv4_addr = parsed.interface.address.iter().any(|a| !a.contains(':'));
    let has_ipv6_addr = parsed.interface.address.iter().any(|a| a.contains(':'));
    let usable_dns: Vec<&str> = parsed
        .interface
        .dns
        .iter()
        .map(|d| d.as_str())
        .filter(|d| {
            d.parse::<IpAddr>().is_ok_and(|ip| {
                usable_resolver(ip)
                    && match ip {
                        IpAddr::V4(_) => has_ipv4_addr,
                        IpAddr::V6(_) => has_ipv6_addr,
                    }
            })
        })
        .collect();
    if usable_dns.is_empty() {
        let has_ipv4 = parsed.interface.address.iter().any(|a| !a.contains(':'));
        lines.push(format!(
            "DNS = {}",
            if has_ipv4 {
                "1.1.1.1"
            } else {
                "2606:4700:4700::1111"
            }
        ));
    } else {
        lines.push(format!("DNS = {}", usable_dns.join(", ")));
    }
    if let Some(mtu) = parsed.interface.mtu {
        lines.push(format!("MTU = {mtu}"));
    }
    if let Some(listen_port) = parsed.interface.listen_port {
        lines.push(format!("ListenPort = {listen_port}"));
    }
    // One CheckAlive target only: /readyz reports 503 if *any*
    // target's pong is stale, so more targets means more false
    // alarms. Interval 15 (not 5): the staleness threshold is
    // interval+2 s, and pinging every 5 s invites provider ICMP
    // rate-limiting — the likely trigger of the v0.1.4
    // "tunnel dropped after ~1 minute" loop.
    lines.push("CheckAlive = 1.1.1.1".into());
    lines.push("CheckAliveInterval = 15".into());
    lines.push(String::new());
    lines.push("[Peer]".into());
    lines.push(format!("PublicKey = {}", parsed.peer.public_key));
    if let Some(psk) = &parsed.peer.preshared_key {
        lines.push(format!("PresharedKey = {psk}"));
    }
    lines.push(format!(
        "AllowedIPs = {}",
        parsed.peer.allowed_ips.join(", ")
    ));
    lines.push(format!("Endpoint = {}", parsed.peer.endpoint.raw));
    lines.push(format!(
        "PersistentKeepalive = {}",
        parsed.peer.persistent_keepalive
    ));
    lines.push(String::new());
    lines.push("[Socks5]".into());
    lines.push(format!("BindAddress = 127.0.0.1:{socks_port}"));
    lines.push(String::new());
    Ok(lines.join("\n"))
}

/// Safe account/profile name: no path traversal, control chars, or excess length.
pub fn sanitize_name(name: &str, fallback: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                ' '
            } else {
                c
            }
        })
        .collect();
    while s.contains("..") {
        s = s.replace("..", " ");
    }
    let mut s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() > 40 {
        s = s.chars().take(40).collect::<String>().trim().to_string();
    }
    if s.is_empty() {
        fallback.to_string()
    } else {
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Throwaway test keys (valid base64, 32 bytes). Not real credentials.
    const PRIV: &str = "uCTIK+56CPyCvwJxmU5dBfuyJvPuSXAq1FzHdnIxe1Q=";
    const PUB: &str = "QP+A67Z2UBrMgvNIdHv8gPel5URWNLS4B3ZQ2hQIZlg=";
    const PSK: &str = "UItQuvLsyh50ucXHfjF0bbR4IIpVBd74lwKc8uIPXXs=";

    fn conf(interface_extra: &str, peer_extra: &str, endpoint: &str) -> String {
        format!(
            "[Interface]\nPrivateKey = {PRIV}\nAddress = 10.200.200.2/32\n{interface_extra}\n[Peer]\nPublicKey = {PUB}\n{peer_extra}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = {endpoint}\n"
        )
    }

    #[test]
    fn openvpn_and_placeholder_named_plainly() {
        let ovpn = "client\ndev tun\nproto udp\nremote nl-ams.prod.surfshark.com 1194\nauth-user-pass\n<ca>\nx\n</ca>\n";
        let e = parse_wireguard_conf(ovpn).unwrap_err().0;
        assert!(e.contains("OpenVPN"), "{e}");
        assert!(e.contains("WireGuard"), "{e}");
        let ph = conf("", "", "example.com:443").replace(PRIV, "<your-private-key>");
        let e = parse_wireguard_conf(&ph).unwrap_err().0;
        assert!(e.contains("placeholder"), "{e}");
    }

    #[test]
    fn valid_key_containing_your_is_not_a_placeholder() {
        // 44-char base64, 32 bytes, containing "your" by chance:
        // the placeholder heuristic must not reject a real key.
        let key = "yourAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
        assert_eq!(key.len(), 44);
        assert!(is_valid_key(key));
        let text = conf("", "", "example.com:443").replace(PRIV, key);
        assert!(parse_wireguard_conf(&text).is_ok());
        // A non-key placeholder still gets the plain message.
        let text = conf("", "", "example.com:443").replace(PRIV, "your-private-key-here");
        let e = parse_wireguard_conf(&text).unwrap_err().0;
        assert!(e.contains("placeholder"), "{e}");
    }

    #[test]
    fn listen_port_is_parsed_and_forwarded() {
        let parsed =
            parse_wireguard_conf(&conf("ListenPort = 51821", "", "example.com:443")).unwrap();
        assert_eq!(parsed.interface.listen_port, Some(51821));
        let out = build_wireproxy_conf(&parsed, 25344).unwrap();
        assert!(out.contains("ListenPort = 51821\n"), "{out}");
        // Absent stays absent; junk/out-of-range rejects plainly.
        let parsed = parse_wireguard_conf(&conf("", "", "example.com:443")).unwrap();
        assert_eq!(parsed.interface.listen_port, None);
        assert!(!build_wireproxy_conf(&parsed, 25344)
            .unwrap()
            .contains("ListenPort"));
        for bad in ["ListenPort = 0", "ListenPort = 70000", "ListenPort = abc"] {
            assert!(
                parse_wireguard_conf(&conf(bad, "", "example.com:443")).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn parses_windscribe_shape() {
        let text = conf(
            "DNS = 10.255.255.1\nMTU = 1280",
            &format!("PresharedKey = {PSK}"),
            "au-syd.windscribe.com:443",
        );
        let parsed = parse_wireguard_conf(&text).unwrap();
        assert_eq!(parsed.peer.endpoint.port, 443);
        assert_eq!(parsed.interface.mtu, Some(1280));
        assert!(summarize(&parsed).full_tunnel);
        assert!(summarize(&parsed).has_preshared_key);
    }

    #[test]
    fn parses_surfshark_shape() {
        // Surfshark: no preshared key, DNS present, hostname endpoint.
        let text = conf(
            "DNS = 162.252.172.57, 149.154.159.92",
            "",
            "au-syd.prod.surfshark.com:51820",
        );
        let parsed = parse_wireguard_conf(&text).unwrap();
        assert_eq!(parsed.interface.dns.len(), 2);
        assert!(parsed.peer.preshared_key.is_none());
    }

    #[test]
    fn parses_nordvpn_shape() {
        let text = conf(
            "DNS = 103.86.96.100, 103.86.99.100",
            "PersistentKeepalive = 25",
            "us8660.nordvpn.com:51820",
        );
        let parsed = parse_wireguard_conf(&text).unwrap();
        assert_eq!(parsed.peer.persistent_keepalive, 25);
    }

    #[test]
    fn parses_mullvad_shape_with_ipv6_address() {
        let text = format!(
            "[Interface]\nPrivateKey = {PRIV}\nAddress = 10.64.0.2/32, fc00:bbbb:bbbb:bb01::1:2/128\nDNS = 10.64.0.1\n[Peer]\nPublicKey = {PUB}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = 185.213.154.66:51820\n"
        );
        let parsed = parse_wireguard_conf(&text).unwrap();
        assert_eq!(parsed.interface.address.len(), 2);
    }

    #[test]
    fn parses_proton_shape() {
        let text = format!(
            "[Interface]\nPrivateKey = {PRIV}\nAddress = 10.2.0.2/32\nDNS = 10.2.0.1\n[Peer]\nPublicKey = {PUB}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = 185.159.157.131:51820\nPersistentKeepalive = 25\n"
        );
        assert!(parse_wireguard_conf(&text).is_ok());
    }

    #[test]
    fn parses_proton_free_shape() {
        // Proton Free manual WireGuard config (verified against
        // Proton's official support pages 2026-12-18): free accounts
        // can still download .conf files; only VPN Accelerator is
        // offered as a VPN option on Free. Typical shape: /32
        // address, DNS 10.2.0.1, full-tunnel AllowedIPs, IP endpoint
        // on 51820, keepalive 25. Some downloads include an MTU.
        for mtu_line in ["", "MTU = 1280\n"] {
            let text = format!(
                "# Key for NL-FREE#123\n[Interface]\nPrivateKey = {PRIV}\nAddress = 10.2.0.2/32\nDNS = 10.2.0.1\n{mtu_line}\n[Peer]\nPublicKey = {PUB}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = 185.159.157.131:51820\nPersistentKeepalive = 25\n"
            );
            let parsed = parse_wireguard_conf(&text).unwrap();
            assert_eq!(parsed.interface.dns, vec!["10.2.0.1"]);
            assert_eq!(parsed.peer.endpoint.port, 51820);
            assert_eq!(parsed.peer.persistent_keepalive, 25);
            assert!(summarize(&parsed).full_tunnel);
            let out = build_wireproxy_conf(&parsed, 25344).unwrap();
            assert!(out.contains("PersistentKeepalive = 25"));
            // In-tunnel private provider resolver is kept:
            // its queries ride the tunnel, as intended.
            assert!(out.contains("DNS = 10.2.0.1"));
        }
    }

    #[test]
    fn dns_keeps_in_tunnel_private_and_drops_unusable_resolvers() {
        // Provider in-tunnel private/CGNAT DNS rides the tunnel
        // and is kept, as is a public resolver.
        for dns in [
            "10.2.0.1",     // Proton
            "10.64.0.1",    // Mullvad
            "10.255.255.1", // Windscribe
            "172.16.0.1",
            "192.168.1.1",
            "100.64.0.1", // CGNAT
            "162.252.172.57",
        ] {
            let parsed =
                parse_wireguard_conf(&conf(&format!("DNS = {dns}"), "", "example.com:443"))
                    .unwrap();
            let out = build_wireproxy_conf(&parsed, 25344).unwrap();
            assert!(out.contains(&format!("DNS = {dns}\n")), "{dns}: {out}");
        }
        // Only loopback, unspecified, link-local, multicast,
        // broadcast, documentation and family-mismatched
        // entries fall back to the injected public resolver.
        for dns in [
            "127.0.0.1",
            "0.0.0.0",
            "169.254.1.1",
            "224.0.0.1",
            "255.255.255.255",
            "192.0.2.1",
            "198.51.100.1",
            "203.0.113.1",
            // Family mismatch: v6 resolver, v4-only interface.
            "2606:4700:4700::1111",
            "fd00::1",
        ] {
            let parsed =
                parse_wireguard_conf(&conf(&format!("DNS = {dns}"), "", "example.com:443"))
                    .unwrap();
            let out = build_wireproxy_conf(&parsed, 25344).unwrap();
            assert!(out.contains("DNS = 1.1.1.1\n"), "{dns}: {out}");
        }
        // IPv6 categories need an interface that can source v6,
        // otherwise the family check masks them. ULA is kept;
        // loopback, unspecified, link-local, multicast and
        // documentation fall back.
        let dual = |dns: &str| {
            format!(
                "[Interface]\nPrivateKey = {PRIV}\nAddress = 10.64.0.2/32, fd00::2/128\nDNS = {dns}\n[Peer]\nPublicKey = {PUB}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = example.com:443\n"
            )
        };
        for dns in ["fd00::1", "fc00:bbbb:bbbb:bb01::1", "2606:4700:4700::1111"] {
            let parsed = parse_wireguard_conf(&dual(dns)).unwrap();
            let out = build_wireproxy_conf(&parsed, 25344).unwrap();
            assert!(out.contains(&format!("DNS = {dns}\n")), "{dns}: {out}");
        }
        for dns in ["::1", "::", "fe80::1", "ff02::1", "2001:db8::1"] {
            let parsed = parse_wireguard_conf(&dual(dns)).unwrap();
            let out = build_wireproxy_conf(&parsed, 25344).unwrap();
            assert!(out.contains("DNS = 1.1.1.1\n"), "{dns}: {out}");
        }
        // Family mismatch the other way: v4 resolver on a
        // v6-only interface gets the v6 fallback.
        let v6_only = dual("10.2.0.1").replace(
            "Address = 10.64.0.2/32, fd00::2/128",
            "Address = fd00::2/128",
        );
        let parsed = parse_wireguard_conf(&v6_only).unwrap();
        let out = build_wireproxy_conf(&parsed, 25344).unwrap();
        assert!(out.contains("DNS = 2606:4700:4700::1111\n"), "{out}");
    }

    #[test]
    fn rejects_dangerous_keys() {
        for key in [
            "PostUp = rm -rf /",
            "PreDown = evil",
            "Table = off",
            "SaveConfig = true",
        ] {
            let text = conf(key, "", "example.com:51820");
            let e = parse_wireguard_conf(&text).unwrap_err();
            assert!(e.0.contains("rejected for safety"), "{key}: {e}");
        }
    }

    #[test]
    fn rejects_unknown_keys_and_sections() {
        let text = conf("FwMark = 123", "", "example.com:51820");
        assert!(parse_wireguard_conf(&text).is_err());
        let text = format!(
            "{}\n[Socks5]\nBindAddress = 127.0.0.1:1080\n",
            conf("", "", "example.com:51820")
        );
        assert!(parse_wireguard_conf(&text).is_err());
    }

    #[test]
    fn rejects_bad_keys_without_leaking_them() {
        let text = conf("", "", "example.com:51820").replace(PRIV, "not-a-key");
        let e = parse_wireguard_conf(&text).unwrap_err();
        assert!(!e.0.contains("not-a-key"));
        let text = conf("", &format!("PresharedKey = {PRIV}"), "example.com:51820")
            .replace(&format!("PublicKey = {PUB}"), "PublicKey = AAAA");
        assert!(parse_wireguard_conf(&text).is_err());
    }

    #[test]
    fn rejects_missing_fields_and_duplicates() {
        assert!(parse_wireguard_conf("").is_err());
        assert!(parse_wireguard_conf("[Interface]\nAddress = 10.0.0.2/32\n").is_err());
        let dup = conf("DNS = 1.1.1.1\nDNS = 8.8.8.8", "", "example.com:51820");
        assert!(parse_wireguard_conf(&dup).is_err());
        let two_peers = format!(
            "{}\n[Peer]\nPublicKey = {PUB}\nAllowedIPs = 0.0.0.0/0\nEndpoint = example.com:51820\n",
            conf("", "", "example.com:51820")
        );
        assert!(parse_wireguard_conf(&two_peers).is_err());
    }

    #[test]
    fn endpoint_parsing() {
        assert_eq!(parse_endpoint("[2001:db8::1]:443").unwrap().port, 443);
        assert!(parse_endpoint("example.com").is_err());
        assert!(parse_endpoint("example.com:0").is_err());
        assert!(parse_endpoint("example.com:70000").is_err());
        assert!(parse_endpoint("-bad-.com:443").is_err());
    }

    #[test]
    fn wireproxy_conf_binds_localhost_only() {
        let parsed =
            parse_wireguard_conf(&conf("DNS = 10.255.255.1", "", "example.com:443")).unwrap();
        let out = build_wireproxy_conf(&parsed, 25344).unwrap();
        assert!(out.contains("BindAddress = 127.0.0.1:25344"));
        assert!(out.contains("CheckAlive = 1.1.1.1"));
        assert!(out.contains("CheckAliveInterval = 15"));
        // PersistentKeepalive defaults to 25 and is always forwarded:
        // an idle tunnel must keep its NAT mapping/handshake fresh.
        assert!(out.contains("PersistentKeepalive = 25"));
        assert!(build_wireproxy_conf(&parsed, 0).is_err());
    }

    #[test]
    fn parses_windows_file_shape_crlf_bom_inline_comments() {
        // Real-world downloaded .conf on Windows: BOM, CRLF, comments,
        // loose spacing around '='.
        let text = format!(
            "\u{feff}# Windscribe config\r\n[Interface]\r\nPrivateKey={PRIV}\r\nAddress = 10.200.200.2/32 # tunnel\r\nDNS = 10.255.255.1\r\nMTU = 1280\r\n\r\n[Peer]\r\nPublicKey = {PUB}\r\nPresharedKey = {PSK} ; shared\r\nAllowedIPs = 0.0.0.0/0, ::/0\r\nEndpoint = au-syd.windscribe.com:443\r\nPersistentKeepalive = 25\r\n"
        );
        let parsed = parse_wireguard_conf(&text).unwrap();
        assert_eq!(parsed.peer.endpoint.port, 443);
        assert!(summarize(&parsed).full_tunnel);
    }

    #[test]
    fn bare_addresses_and_trailing_dot_endpoint_parse() {
        let text = conf("", "", "au-syd.example.com.:443")
            .replace("Address = 10.200.200.2/32", "Address = 10.200.200.2")
            .replace("AllowedIPs = 0.0.0.0/0, ::/0", "AllowedIPs = 0.0.0.0/0");
        let parsed = parse_wireguard_conf(&text).unwrap();
        assert_eq!(parsed.interface.address, vec!["10.200.200.2/32"]);
        assert!(summarize(&parsed).full_tunnel);
        // IPv6-only AllowedIPs is not a full tunnel for IPv4 sites.
        let v6_only = conf("", "", "example.com:443")
            .replace("AllowedIPs = 0.0.0.0/0, ::/0", "AllowedIPs = ::/0");
        let parsed = parse_wireguard_conf(&v6_only).unwrap();
        assert!(!summarize(&parsed).full_tunnel);
    }

    #[test]
    fn sanitize_names() {
        assert_eq!(sanitize_name("../../etc/passwd", "Account"), "etc passwd");
        assert_eq!(
            sanitize_name("  Work   account ", "Account"),
            "Work account"
        );
        assert_eq!(sanitize_name("", "Account"), "Account");
        assert!(sanitize_name(&"x".repeat(100), "Account").chars().count() <= 40);
    }
}
