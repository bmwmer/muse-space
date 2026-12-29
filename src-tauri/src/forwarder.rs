//! Local SOCKS5 forwarder with a switchable upstream.
//!
//! Every webview in the app (shell, accounts, auth popups) is created
//! exactly once with `proxy_url = socks5://127.0.0.1:<forwarder port>`.
//! Route changes never recreate webviews — they only flip this
//! forwarder's upstream:
//!
//! - `Blocked`  — reject every connection (fail-closed while a route is
//!   connecting or has failed).
//! - `Direct`   — dial the target directly (DNS resolved locally).
//! - `Socks5`   — chain to an upstream SOCKS5 (the wireproxy tunnel or a
//!   manual proxy). Domain names are forwarded as domains so DNS is
//!   resolved on the far side, never locally.
//! - `Http`     — chain to an upstream HTTP proxy via CONNECT, again
//!   with the domain name intact.
//!
//! Why this exists: on Windows, WebView2 rejects a webview whose
//! environment options (including `--proxy-server`, which wry passes as a
//! browser argument) differ from the browser process already serving the
//! shared user data folder — `ERROR_INVALID_STATE` (0x8007139F). The old
//! design recreated account webviews with a different proxy on every
//! route toggle while the shell webview (no proxy) kept the shared
//! folder alive, so turning the VPN on failed to create the account
//! view. With one fixed proxy for every webview, all environment options
//! always match and toggles are instant.
//!
//! Switching the upstream aborts every live connection, so a connection
//! opened on the old route can never linger into the new one.
//!
//! One narrow exception: the built-in leak-test page is served from
//! loopback and loaded inside the account webview. Chromium and
//! WKWebView bypass the proxy for loopback/local destinations, but
//! WebKitGTK does not — it sends `127.0.0.1:<leak port>` through
//! this forwarder, where an upstream SOCKS5/HTTP route would dial
//! that loopback address at the far end (inside the VPN / on the
//! proxy host) and the page could never load on Linux. So exactly
//! one registered loopback port (the leak server) is dialed
//! locally — and only while a route is actually allowed: in
//! `Blocked` mode it is refused like everything else, so the
//! fail-closed state has no loopback hole. No other loopback or
//! LAN target is exempt; account pages cannot reach local
//! services through here in any mode.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{
    IpAddr, Ipv4Addr, Ipv6Addr, Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs,
};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Upstream {
    /// Reject everything (fail-closed).
    Blocked,
    /// Dial targets directly.
    Direct,
    /// Chain to an upstream SOCKS5 proxy.
    Socks5 {
        host: String,
        port: u16,
        username: String,
        password: String,
    },
    /// Chain to an upstream HTTP proxy (CONNECT).
    Http {
        host: String,
        port: u16,
        username: String,
        password: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Target {
    Ip(IpAddr),
    Domain(String),
}

impl Target {
    fn host_string(&self) -> String {
        match self {
            Target::Ip(ip) => ip.to_string(),
            Target::Domain(domain) => domain.clone(),
        }
    }
}

struct Inner {
    mode: Mutex<(Upstream, u64)>,
    /// The one loopback port dialed locally in non-Blocked modes
    /// (the leak-test server; see module docs). None until set.
    allowed_loopback_port: Mutex<Option<u16>>,
    /// Epoch seconds of the last accepted connection (idle/auto-lock).
    last_activity: AtomicU64,
    /// Live sockets per connection so a mode switch can abort them all.
    connections: Mutex<HashMap<u64, Vec<TcpStream>>>,
    next_id: AtomicU64,
}

pub struct Forwarder {
    port: u16,
    inner: Arc<Inner>,
    shutdown: Arc<AtomicBool>,
}

impl Forwarder {
    /// Bind on an ephemeral localhost port and start accepting.
    /// Starts in `Blocked` mode: nothing flows until a route is verified.
    pub fn start() -> Result<Arc<Forwarder>, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("Could not start the local route forwarder: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let inner = Arc::new(Inner {
            mode: Mutex::new((Upstream::Blocked, 0)),
            allowed_loopback_port: Mutex::new(None),
            last_activity: AtomicU64::new(0),
            connections: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        });
        let shutdown = Arc::new(AtomicBool::new(false));
        let accept_inner = inner.clone();
        let accept_shutdown = shutdown.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if accept_shutdown.load(Ordering::SeqCst) {
                    break;
                }
                match stream {
                    Ok(client) => {
                        // Capture the route epoch and register the
                        // socket at accept time, not whenever the
                        // handler thread gets scheduled: a handshake
                        // held across a mode switch must be refused
                        // under its old epoch, never served by the
                        // new route (e.g. a connection opened while
                        // Blocked/VPN completing on Direct).
                        let generation = accept_inner.mode.lock().unwrap().1;
                        let id = accept_inner.next_id.fetch_add(1, Ordering::SeqCst);
                        register(&accept_inner, id, &client);
                        let inner = accept_inner.clone();
                        std::thread::spawn(move || {
                            handle_connection(client, inner, id, generation)
                        });
                    }
                    Err(_) => {
                        // Transient accept error; keep listening.
                        std::thread::sleep(Duration::from_millis(50));
                    }
                }
            }
        });
        Ok(Arc::new(Forwarder {
            port,
            inner,
            shutdown,
        }))
    }

    pub fn last_activity_epoch(&self) -> u64 {
        self.inner.last_activity.load(Ordering::SeqCst)
    }

    pub fn proxy_url(&self) -> String {
        format!("socks5://127.0.0.1:{}", self.port)
    }

    #[allow(dead_code)] // used by tests and diagnostics
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Register the leak-test server's loopback port as the single
    /// locally-dialed target in non-Blocked modes (module docs).
    pub fn allow_loopback_port(&self, port: u16) {
        if port != 0 {
            *self.inner.allowed_loopback_port.lock().unwrap() = Some(port);
        }
    }

    /// Switch the upstream and abort every live connection so nothing
    /// opened on the old route survives into the new one.
    pub fn set_mode(&self, mode: Upstream) {
        {
            let mut guard = self.inner.mode.lock().unwrap();
            guard.0 = mode;
            guard.1 += 1;
        }
        let drained: Vec<Vec<TcpStream>> = {
            let mut conns = self.inner.connections.lock().unwrap();
            conns.drain().map(|(_, sockets)| sockets).collect()
        };
        for sockets in drained {
            for socket in sockets {
                let _ = socket.shutdown(Shutdown::Both);
            }
        }
    }
}

impl Drop for Forwarder {
    fn drop(&mut self) {
        // Temporary forwarders (route verification probes) must not
        // leak a listener thread + port per apply. Abort live
        // connections, then wake the accept loop so it can exit.
        self.set_mode(Upstream::Blocked);
        self.shutdown.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

fn register(inner: &Inner, id: u64, stream: &TcpStream) {
    if let Ok(clone) = stream.try_clone() {
        inner
            .connections
            .lock()
            .unwrap()
            .entry(id)
            .or_default()
            .push(clone);
    }
}

fn unregister(inner: &Inner, id: u64) {
    inner.connections.lock().unwrap().remove(&id);
}

fn handle_connection(mut client: TcpStream, inner: Arc<Inner>, id: u64, generation: u64) {
    inner.last_activity.store(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        Ordering::SeqCst,
    );
    let result = serve(&mut client, &inner, id, generation);
    let _ = client.shutdown(Shutdown::Both);
    unregister(&inner, id);
    let _ = result;
}

fn serve(client: &mut TcpStream, inner: &Inner, id: u64, generation: u64) -> io::Result<()> {
    client.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    client.set_write_timeout(Some(HANDSHAKE_TIMEOUT))?;
    let _ = client.set_nodelay(true);

    // --- SOCKS5 greeting (no-auth only; we bind localhost) ---
    let mut header = [0u8; 2];
    client.read_exact(&mut header)?;
    if header[0] != 0x05 {
        return Ok(());
    }
    let mut methods = vec![0u8; header[1] as usize];
    client.read_exact(&mut methods)?;
    if !methods.contains(&0x00) {
        client.write_all(&[0x05, 0xFF])?;
        return Ok(());
    }
    client.write_all(&[0x05, 0x00])?;

    // --- Request ---
    let mut request = [0u8; 4];
    client.read_exact(&mut request)?;
    if request[0] != 0x05 {
        return Ok(());
    }
    let command = request[1];
    let atyp = request[3];
    let target = match atyp {
        0x01 => {
            let mut octets = [0u8; 4];
            client.read_exact(&mut octets)?;
            Target::Ip(IpAddr::V4(Ipv4Addr::from(octets)))
        }
        0x03 => {
            let mut len = [0u8; 1];
            client.read_exact(&mut len)?;
            let mut name = vec![0u8; len[0] as usize];
            client.read_exact(&mut name)?;
            let domain = String::from_utf8_lossy(&name).to_string();
            if !valid_target_domain(&domain) {
                reply(client, 0x08)?;
                return Ok(());
            }
            Target::Domain(domain)
        }
        0x04 => {
            let mut octets = [0u8; 16];
            client.read_exact(&mut octets)?;
            Target::Ip(IpAddr::V6(Ipv6Addr::from(octets)))
        }
        _ => {
            reply(client, 0x08)?; // address type not supported
            return Ok(());
        }
    };
    let mut port_bytes = [0u8; 2];
    client.read_exact(&mut port_bytes)?;
    let port = u16::from_be_bytes(port_bytes);

    if command != 0x01 {
        // Only CONNECT. UDP ASSOCIATE / BIND are refused, so QUIC/UDP
        // can never bypass the route through this proxy.
        reply(client, 0x07)?; // command not supported
        return Ok(());
    }

    let (mode, current_generation) = inner.mode.lock().unwrap().clone();
    if current_generation != generation {
        // The route changed while this handshake was in flight.
        // Refuse rather than serve it on a route the connection
        // was not opened under; the browser retries fresh.
        reply(client, 0x02)?;
        return Ok(());
    }
    // Leak-test loopback exception (module docs): exact registered
    // port, loopback target only, and never in Blocked mode.
    let allowed_loopback = *inner.allowed_loopback_port.lock().unwrap();
    let is_allowed_loopback = allowed_loopback == Some(port)
        && match &target {
            Target::Ip(ip) => ip.is_loopback(),
            Target::Domain(domain) => {
                let domain = domain.trim_end_matches('.').to_ascii_lowercase();
                domain == "localhost" || domain.ends_with(".localhost")
            }
        };
    let upstream = match &mode {
        Upstream::Blocked => {
            reply(client, 0x02)?; // connection not allowed by ruleset
            return Ok(());
        }
        _ if is_allowed_loopback => dial_direct(&target, port),
        Upstream::Direct => dial_direct(&target, port),
        Upstream::Socks5 {
            host,
            port: upstream_port,
            username,
            password,
        } => dial_socks5(host, *upstream_port, username, password, &target, port),
        Upstream::Http {
            host,
            port: upstream_port,
            username,
            password,
        } => dial_http(host, *upstream_port, username, password, &target, port),
    };

    let mut upstream = match upstream {
        Ok(stream) => stream,
        Err(_) => {
            let _ = reply(client, 0x05); // connection refused
            return Ok(());
        }
    };

    // Register before rechecking the epoch: a mode switch either
    // drains this upstream socket, or lands before the recheck
    // and is caught by it. Checking first left a window where the
    // switch drained the client registration, this handler then
    // registered an upstream nobody would abort, and relay ran
    // against a shut-down client.
    register(inner, id, &upstream);
    // The route changed while we were dialing: do not let this
    // connection (opened under the old mode) carry any traffic.
    if inner.mode.lock().unwrap().1 != generation {
        let _ = upstream.shutdown(Shutdown::Both);
        let _ = reply(client, 0x02);
        return Ok(());
    }

    reply(client, 0x00)?;

    client.set_read_timeout(None)?;
    client.set_write_timeout(None)?;
    upstream.set_read_timeout(None)?;
    upstream.set_write_timeout(None)?;
    let _ = upstream.set_nodelay(true);

    relay(client, &mut upstream);
    let _ = upstream.shutdown(Shutdown::Both);
    Ok(())
}

/// A SOCKS domain target must be a plain hostname. Anything else
/// (spaces, CRLF, '@', controls) is refused here: the domain is
/// interpolated into the upstream HTTP proxy's CONNECT line, where
/// a crafted value could smuggle extra headers/requests, and it is
/// handed to the resolver in Direct mode. Browsers send IDNA
/// (punycode) names, so ASCII labels plus a trailing dot suffice.
fn valid_target_domain(domain: &str) -> bool {
    !domain.is_empty()
        && domain.len() <= 253
        && !domain.starts_with(['.', '-'])
        && !domain.contains("..")
        && domain
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn reply(client: &mut TcpStream, code: u8) -> io::Result<()> {
    // VER, REP, RSV, ATYP=IPv4, BND.ADDR 0.0.0.0, BND.PORT 0
    client.write_all(&[0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
}

fn relay(client: &mut TcpStream, upstream: &mut TcpStream) {
    let mut client_read = match client.try_clone() {
        Ok(stream) => stream,
        Err(_) => return,
    };
    let mut upstream_write = match upstream.try_clone() {
        Ok(stream) => stream,
        Err(_) => return,
    };
    let pump = std::thread::spawn(move || {
        let _ = io::copy(&mut client_read, &mut upstream_write);
        let _ = upstream_write.shutdown(Shutdown::Write);
    });
    let _ = io::copy(upstream, client);
    let _ = client.shutdown(Shutdown::Write);
    let _ = pump.join();
}

fn dial_host(host: &str, port: u16) -> io::Result<TcpStream> {
    // One total budget across every resolved address: a hostname
    // with several unreachable addresses (dead IPv6 first) used to
    // cost CONNECT_TIMEOUT *per address*, stalling the webview's
    // connection for minutes before falling through to a live one.
    let deadline = std::time::Instant::now() + CONNECT_TIMEOUT;
    let mut last_error: Option<io::Error> = None;
    for addr in (host, port).to_socket_addrs()? {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        match TcpStream::connect_timeout(&addr, remaining) {
            Ok(stream) => return Ok(stream),
            Err(e) => last_error = Some(e),
        }
    }
    Err(last_error.unwrap_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no address")))
}

fn dial_direct(target: &Target, port: u16) -> io::Result<TcpStream> {
    match target {
        Target::Ip(ip) => TcpStream::connect_timeout(&SocketAddr::new(*ip, port), CONNECT_TIMEOUT),
        // Direct mode resolves locally, exactly like no proxy at all.
        Target::Domain(domain) => dial_host(domain, port),
    }
}

fn dial_socks5(
    host: &str,
    port: u16,
    username: &str,
    password: &str,
    target: &Target,
    target_port: u16,
) -> io::Result<TcpStream> {
    let mut stream = dial_host(host, port)?;
    stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    stream.set_write_timeout(Some(HANDSHAKE_TIMEOUT))?;

    let want_auth = !username.is_empty();
    if want_auth {
        stream.write_all(&[0x05, 0x02, 0x00, 0x02])?;
    } else {
        stream.write_all(&[0x05, 0x01, 0x00])?;
    }
    let mut choice = [0u8; 2];
    stream.read_exact(&mut choice)?;
    if choice[0] != 0x05 {
        return Err(invalid("upstream SOCKS5 greeting"));
    }
    match choice[1] {
        0x00 => {}
        0x02 if want_auth => {
            let user = username.as_bytes();
            let pass = password.as_bytes();
            if user.len() > 255 || pass.len() > 255 {
                return Err(invalid("proxy credentials too long"));
            }
            let mut auth = Vec::with_capacity(3 + user.len() + pass.len());
            auth.push(0x01);
            auth.push(user.len() as u8);
            auth.extend_from_slice(user);
            auth.push(pass.len() as u8);
            auth.extend_from_slice(pass);
            stream.write_all(&auth)?;
            let mut status = [0u8; 2];
            stream.read_exact(&mut status)?;
            if status[1] != 0x00 {
                return Err(invalid("upstream SOCKS5 authentication failed"));
            }
        }
        _ => return Err(invalid("upstream SOCKS5 auth method")),
    }

    // CONNECT, preserving the target form: domains stay domains so DNS
    // resolution happens beyond the upstream (inside the VPN).
    let mut request = vec![0x05, 0x01, 0x00];
    match target {
        Target::Ip(IpAddr::V4(ip)) => {
            request.push(0x01);
            request.extend_from_slice(&ip.octets());
        }
        Target::Ip(IpAddr::V6(ip)) => {
            request.push(0x04);
            request.extend_from_slice(&ip.octets());
        }
        Target::Domain(domain) => {
            request.push(0x03);
            request.push(domain.len() as u8);
            request.extend_from_slice(domain.as_bytes());
        }
    }
    request.extend_from_slice(&target_port.to_be_bytes());
    stream.write_all(&request)?;

    let mut head = [0u8; 4];
    stream.read_exact(&mut head)?;
    if head[0] != 0x05 || head[1] != 0x00 {
        return Err(invalid("upstream SOCKS5 connect refused"));
    }
    // Consume the bound address.
    match head[3] {
        0x01 => {
            let mut rest = [0u8; 6];
            stream.read_exact(&mut rest)?;
        }
        0x03 => {
            let mut len = [0u8; 1];
            stream.read_exact(&mut len)?;
            let mut rest = vec![0u8; len[0] as usize + 2];
            stream.read_exact(&mut rest)?;
        }
        0x04 => {
            let mut rest = [0u8; 18];
            stream.read_exact(&mut rest)?;
        }
        _ => return Err(invalid("upstream SOCKS5 reply address")),
    }
    Ok(stream)
}

fn dial_http(
    host: &str,
    port: u16,
    username: &str,
    password: &str,
    target: &Target,
    target_port: u16,
) -> io::Result<TcpStream> {
    let mut stream = dial_host(host, port)?;
    stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    stream.set_write_timeout(Some(HANDSHAKE_TIMEOUT))?;

    let authority = match target {
        Target::Ip(IpAddr::V6(ip)) => format!("[{ip}]:{target_port}"),
        _ => format!("{}:{target_port}", target.host_string()),
    };
    let mut request = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nProxy-Connection: keep-alive\r\n"
    );
    if !username.is_empty() {
        let credentials = STANDARD.encode(format!("{username}:{password}"));
        request.push_str(&format!("Proxy-Authorization: Basic {credentials}\r\n"));
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes())?;

    // Read response headers (bounded).
    let mut response = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    while !response.ends_with(b"\r\n\r\n") {
        if response.len() > 16 * 1024 {
            return Err(invalid("upstream HTTP proxy response too large"));
        }
        let read = stream.read(&mut byte)?;
        if read == 0 {
            return Err(invalid("upstream HTTP proxy closed the connection"));
        }
        response.push(byte[0]);
    }
    let status_line = String::from_utf8_lossy(&response)
        .lines()
        .next()
        .unwrap_or("")
        .to_string();
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    // CONNECT success is any 2xx, not only 200; some proxies answer
    // 204/201 and the route was refused despite working.
    if !(200..300).contains(&status) {
        return Err(invalid("upstream HTTP proxy refused CONNECT"));
    }
    Ok(stream)
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    /// Spawn a TCP echo server; returns its port.
    fn echo_server() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                std::thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    loop {
                        match stream.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                if stream.write_all(&buf[..n]).is_err() {
                                    break;
                                }
                            }
                        }
                    }
                });
            }
        });
        port
    }

    /// Minimal SOCKS5 client CONNECT through the forwarder.
    /// Returns (stream, reply code).
    fn socks_connect(forwarder_port: u16, target: &Target, target_port: u16) -> (TcpStream, u8) {
        let mut stream = TcpStream::connect(("127.0.0.1", forwarder_port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream.write_all(&[0x05, 0x01, 0x00]).unwrap();
        let mut greeting = [0u8; 2];
        stream.read_exact(&mut greeting).unwrap();
        assert_eq!(greeting, [0x05, 0x00]);

        let mut request = vec![0x05, 0x01, 0x00];
        match target {
            Target::Ip(IpAddr::V4(ip)) => {
                request.push(0x01);
                request.extend_from_slice(&ip.octets());
            }
            Target::Ip(IpAddr::V6(ip)) => {
                request.push(0x04);
                request.extend_from_slice(&ip.octets());
            }
            Target::Domain(domain) => {
                request.push(0x03);
                request.push(domain.len() as u8);
                request.extend_from_slice(domain.as_bytes());
            }
        }
        request.extend_from_slice(&target_port.to_be_bytes());
        stream.write_all(&request).unwrap();
        let mut reply = [0u8; 10];
        stream.read_exact(&mut reply).unwrap();
        (stream, reply[1])
    }

    fn echo_roundtrip(stream: &mut TcpStream, payload: &[u8]) {
        stream.write_all(payload).unwrap();
        let mut buf = vec![0u8; payload.len()];
        stream.read_exact(&mut buf).unwrap();
        assert_eq!(buf, payload);
    }

    #[test]
    fn blocked_mode_rejects_everything() {
        let forwarder = Forwarder::start().unwrap();
        // Starts blocked; also explicit Blocked after being Direct.
        let target = Target::Ip(IpAddr::V4(Ipv4Addr::LOCALHOST));
        let (_stream, code) = socks_connect(forwarder.port(), &target, 443);
        assert_eq!(code, 0x02, "blocked mode must refuse with ruleset code");

        forwarder.set_mode(Upstream::Direct);
        forwarder.set_mode(Upstream::Blocked);
        let (_stream, code) = socks_connect(forwarder.port(), &target, 443);
        assert_eq!(code, 0x02);
    }

    #[test]
    fn leak_loopback_port_dials_locally_only_when_route_allowed() {
        // WebKitGTK has no loopback proxy bypass, so the leak page
        // arrives here even in VPN mode. With a dead upstream it
        // must still reach the local leak server — but only that
        // exact port, and never while Blocked (fail-closed).
        let echo = echo_server();
        let other = echo_server();
        let forwarder = Forwarder::start().unwrap();
        forwarder.allow_loopback_port(echo);
        let target = Target::Ip(IpAddr::V4(Ipv4Addr::LOCALHOST));

        // Blocked: refused like everything else, no loopback hole.
        let (_stream, code) = socks_connect(forwarder.port(), &target, echo);
        assert_eq!(code, 0x02, "blocked mode must refuse the leak port too");

        // Upstream route with nothing listening upstream: the leak
        // port dials locally, any other loopback port goes upstream
        // and fails instead of reaching the local service.
        forwarder.set_mode(Upstream::Socks5 {
            host: "127.0.0.1".to_string(),
            port: 1,
            username: String::new(),
            password: String::new(),
        });
        let (mut stream, code) = socks_connect(forwarder.port(), &target, echo);
        assert_eq!(code, 0x00, "leak port must load in VPN mode on Linux");
        echo_roundtrip(&mut stream, b"leak page");
        let (_stream, code) = socks_connect(forwarder.port(), &target, other);
        assert_ne!(code, 0x00, "other loopback ports must not dial locally");

        // A public target on the leak port number is not exempt.
        let public = Target::Ip(IpAddr::V4(Ipv4Addr::new(203, 0, 113, 7)));
        let (_stream, code) = socks_connect(forwarder.port(), &public, echo);
        assert_ne!(code, 0x00, "only loopback targets are exempt");
    }

    #[test]
    fn direct_mode_forwards_tcp() {
        let echo = echo_server();
        let forwarder = Forwarder::start().unwrap();
        forwarder.set_mode(Upstream::Direct);
        let target = Target::Ip(IpAddr::V4(Ipv4Addr::LOCALHOST));
        let (mut stream, code) = socks_connect(forwarder.port(), &target, echo);
        assert_eq!(code, 0x00);
        echo_roundtrip(&mut stream, b"hello direct");
    }

    #[test]
    fn socks5_upstream_receives_domain_unresolved() {
        // Mock upstream SOCKS5: captures the CONNECT request, then
        // splices to a local echo server.
        let echo = echo_server();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let upstream_port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut greeting = [0u8; 3];
            stream.read_exact(&mut greeting).unwrap();
            stream.write_all(&[0x05, 0x00]).unwrap();
            // Read request header + domain + port.
            let mut head = [0u8; 4];
            stream.read_exact(&mut head).unwrap();
            let mut captured = head.to_vec();
            assert_eq!(head[3], 0x03, "domain must stay a domain");
            let mut len = [0u8; 1];
            stream.read_exact(&mut len).unwrap();
            captured.push(len[0]);
            let mut rest = vec![0u8; len[0] as usize + 2];
            stream.read_exact(&mut rest).unwrap();
            captured.extend_from_slice(&rest);
            tx.send(captured).unwrap();
            stream
                .write_all(&[0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .unwrap();
            let mut echo_stream = TcpStream::connect(("127.0.0.1", echo)).unwrap();
            let mut upstream_read = stream.try_clone().unwrap();
            let mut echo_write = echo_stream.try_clone().unwrap();
            std::thread::spawn(move || {
                let _ = io::copy(&mut upstream_read, &mut echo_write);
            });
            let _ = io::copy(&mut echo_stream, &mut stream);
        });

        let forwarder = Forwarder::start().unwrap();
        forwarder.set_mode(Upstream::Socks5 {
            host: "127.0.0.1".to_string(),
            port: upstream_port,
            username: String::new(),
            password: String::new(),
        });
        // A domain that does not resolve locally: if the forwarder tried
        // local DNS this would fail; forwarded as a domain it succeeds.
        let target = Target::Domain("muse.ai.invalid".to_string());
        let (mut stream, code) = socks_connect(forwarder.port(), &target, 443);
        assert_eq!(code, 0x00);
        echo_roundtrip(&mut stream, b"through tunnel");

        let captured = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let domain_len = captured[4] as usize;
        let domain = String::from_utf8_lossy(&captured[5..5 + domain_len]).to_string();
        assert_eq!(domain, "muse.ai.invalid");
        let port = u16::from_be_bytes([captured[5 + domain_len], captured[6 + domain_len]]);
        assert_eq!(port, 443);
    }

    #[test]
    fn http_upstream_connect_keeps_domain() {
        let echo = echo_server();
        let (tx, rx) = mpsc::channel::<String>();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let upstream_port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut byte = [0u8; 1];
            while !request.ends_with(b"\r\n\r\n") {
                stream.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            tx.send(String::from_utf8_lossy(&request).to_string())
                .unwrap();
            stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .unwrap();
            let mut echo_stream = TcpStream::connect(("127.0.0.1", echo)).unwrap();
            let mut upstream_read = stream.try_clone().unwrap();
            let mut echo_write = echo_stream.try_clone().unwrap();
            std::thread::spawn(move || {
                let _ = io::copy(&mut upstream_read, &mut echo_write);
            });
            let _ = io::copy(&mut echo_stream, &mut stream);
        });

        let forwarder = Forwarder::start().unwrap();
        forwarder.set_mode(Upstream::Http {
            host: "127.0.0.1".to_string(),
            port: upstream_port,
            username: String::new(),
            password: String::new(),
        });
        let target = Target::Domain("muse.ai.invalid".to_string());
        let (mut stream, code) = socks_connect(forwarder.port(), &target, 443);
        assert_eq!(code, 0x00);
        echo_roundtrip(&mut stream, b"via http proxy");

        let request = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(
            request.starts_with("CONNECT muse.ai.invalid:443 HTTP/1.1"),
            "unexpected CONNECT line: {request}"
        );
    }

    #[test]
    fn mode_switch_aborts_live_connections() {
        let echo = echo_server();
        let forwarder = Forwarder::start().unwrap();
        forwarder.set_mode(Upstream::Direct);
        let target = Target::Ip(IpAddr::V4(Ipv4Addr::LOCALHOST));
        let (mut stream, code) = socks_connect(forwarder.port(), &target, echo);
        assert_eq!(code, 0x00);
        echo_roundtrip(&mut stream, b"before switch");

        // Switching route must cut the existing connection: no traffic
        // from the old route may linger into the new one.
        forwarder.set_mode(Upstream::Blocked);
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut buf = [0u8; 16];
        match stream.read(&mut buf) {
            Ok(0) => {} // clean EOF: aborted
            Ok(n) => panic!("connection survived mode switch, read {n} bytes"),
            Err(_) => {} // reset: also aborted
        }

        // And new connections follow the new mode.
        let (_stream, code) = socks_connect(forwarder.port(), &target, echo);
        assert_eq!(code, 0x02);
    }

    #[test]
    fn crafted_domain_targets_are_refused() {
        // CRLF in a domain would smuggle headers into the upstream
        // HTTP proxy CONNECT request; spaces/@/controls are refused
        // the same way, in every mode.
        for bad in [
            "evil.example\r\nProxy-Authorization: Basic x",
            "a b.example",
            "user@evil.example",
            "evil.example/path",
            "",
            ".evil.example",
            "evil..example",
        ] {
            assert!(!valid_target_domain(bad), "{bad:?}");
        }
        for good in [
            "muse.ai",
            "cdn-1.example.com",
            "host_name.local",
            "example.com.",
        ] {
            assert!(valid_target_domain(good), "{good:?}");
        }
        let forwarder = Forwarder::start().unwrap();
        forwarder.set_mode(Upstream::Direct);
        let target = Target::Domain("evil.example\r\nInjected: 1".to_string());
        let (_stream, code) = socks_connect(forwarder.port(), &target, 443);
        assert_eq!(code, 0x08, "crafted domain must be refused");
    }

    #[test]
    fn udp_associate_is_refused() {
        let forwarder = Forwarder::start().unwrap();
        forwarder.set_mode(Upstream::Direct);
        let mut stream = TcpStream::connect(("127.0.0.1", forwarder.port())).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        stream.write_all(&[0x05, 0x01, 0x00]).unwrap();
        let mut greeting = [0u8; 2];
        stream.read_exact(&mut greeting).unwrap();
        // UDP ASSOCIATE (0x03) to 0.0.0.0:0
        stream
            .write_all(&[0x05, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            .unwrap();
        let mut reply = [0u8; 10];
        stream.read_exact(&mut reply).unwrap();
        assert_eq!(reply[1], 0x07, "UDP must not bypass the route");
    }
    #[test]
    fn held_handshake_across_mode_switch_is_refused() {
        // A connection opened under one route epoch must not be
        // served by the next: Blocked -> Direct would let a page
        // request queued while fail-closed exit on the real IP
        // without a reload, and Direct -> Blocked/VPN is the same
        // epoch confusion in reverse. The browser retries fresh.
        let echo = echo_server();
        for (first, second) in [
            (Upstream::Blocked, Upstream::Direct),
            (Upstream::Direct, Upstream::Blocked),
        ] {
            let forwarder = Forwarder::start().unwrap();
            forwarder.set_mode(first);
            let mut stream = TcpStream::connect(("127.0.0.1", forwarder.port())).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            stream.write_all(&[0x05, 0x01, 0x00]).unwrap();
            let mut greeting = [0u8; 2];
            stream.read_exact(&mut greeting).unwrap();
            assert_eq!(greeting, [0x05, 0x00]);
            // Hold the CONNECT request across the switch. Give the
            // accept loop a moment to capture the old epoch first:
            // greeting reply already proves the handler ran, and
            // the epoch is captured before the handler spawns.
            forwarder.set_mode(second);
            let mut request = vec![0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1];
            request.extend_from_slice(&echo.to_be_bytes());
            let _ = stream.write_all(&request);
            // Refusal may arrive as the 0x02 reply or as the mode
            // switch aborting the registered client socket (EOF /
            // reset) before the handler can reply. Either is
            // fail-closed; a success reply or echoed bytes is not.
            let mut reply = [0u8; 10];
            if stream.read_exact(&mut reply).is_ok() {
                assert_eq!(reply[1], 0x02, "stale-epoch handshake must be refused");
            }
        }
    }

    #[test]
    fn dropped_forwarder_releases_its_port() {
        // Verification probes use a temporary forwarder; dropping
        // it must stop listening instead of leaking a port+thread
        // per route apply.
        let port = {
            let forwarder = Forwarder::start().unwrap();
            forwarder.set_mode(Upstream::Direct);
            forwarder.port()
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            match TcpStream::connect(("127.0.0.1", port)) {
                Err(_) => break,
                Ok(_) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Ok(_) => panic!("dropped forwarder still accepts on {port}"),
            }
        }
    }
}
