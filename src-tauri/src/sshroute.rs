//! SSH tunnel route: dynamic SOCKS5 forwarding through the user's own
//! VPS, as an optional alternative to the default WireGuard VPN.
//!
//! A pure-Rust SSH client (russh) connects to the server, then a
//! loopback SOCKS5 listener forwards each connection as an SSH
//! `direct-tcpip` channel. That listener becomes the existing
//! forwarder's upstream, so fail-closed verification, isolation, and
//! the leak test apply unchanged. Domain names are forwarded to the
//! server unresolved, so DNS does not leak locally.
//!
//! Host-key policy is trust-on-first-use: the first fingerprint is
//! shown in the UI and stored with the profile; a different
//! fingerprint later blocks the connection with a loud warning (the
//! user can explicitly reset the stored key if they rebuilt the VPS).
//! Passwords and private keys live only in the encrypted vault.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Secret half of an SSH profile, stored as JSON in the vault.
/// Exactly one of `password` / `key_text` is expected.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SshSecret {
    pub password: Option<String>,
    pub key_text: Option<String>,
    pub key_passphrase: Option<String>,
}

impl SshSecret {
    pub fn uses_key(&self) -> bool {
        self.key_text
            .as_deref()
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false)
    }
}

/// Answers for one keyboard-interactive InfoRequest, or None to
/// refuse. The stored password may only answer a *single*
/// echo-off prompt that actually asks for a password, and only
/// once per login: answering every prompt in every round sprayed
/// the password at OTP/2FA/new-password prompts a hostile or
/// misconfigured server chose to ask (and harvested it repeatedly).
pub fn keyboard_interactive_answers(
    prompts: &[russh::client::Prompt],
    password: &str,
    already_answered: bool,
) -> Option<Vec<String>> {
    if already_answered || prompts.len() != 1 {
        return None;
    }
    let prompt = &prompts[0];
    if prompt.echo {
        return None;
    }
    let text = prompt.prompt.to_ascii_lowercase();
    let asks_password = text.contains("password") || text.contains("passphrase");
    // A change/OTP prompt mentioning the password is not the
    // login password prompt.
    let not_login = [
        "new password",
        "current password",
        "old password",
        "one-time",
        "otp",
        "verification code",
        "two-factor",
        "2fa",
        "token",
    ]
    .iter()
    .any(|needle| text.contains(needle));
    if !asks_password || not_login {
        return None;
    }
    Some(vec![password.to_string()])
}

fn err(lang: &str, en: &str, id: &str) -> String {
    if lang == "id" {
        id.to_string()
    } else {
        en.to_string()
    }
}

/// Validate the non-secret fields before anything is stored.
pub fn validate_ssh_fields(
    host: &str,
    port: u16,
    username: &str,
    lang: &str,
) -> Result<(), String> {
    let host = host.trim();
    if host.is_empty()
        || host.len() > 253
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
    {
        return Err(err(
            lang,
            "Enter the VPS host as a hostname or IP address, without spaces or a scheme.",
            "Isi host VPS berupa hostname atau alamat IP, tanpa spasi atau skema.",
        ));
    }
    if port == 0 {
        return Err(err(
            lang,
            "Enter the SSH port (usually 22).",
            "Isi port SSH-nya (biasanya 22).",
        ));
    }
    let username = username.trim();
    if username.is_empty()
        || username.len() > 64
        || !username
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@'))
    {
        return Err(err(
            lang,
            "Enter the SSH username for this VPS.",
            "Isi username SSH untuk VPS ini.",
        ));
    }
    Ok(())
}

/// What to do with an observed host-key fingerprint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKeyDecision {
    /// No stored fingerprint yet: accept and remember (TOFU).
    TrustFirstUse,
    /// Matches the stored fingerprint.
    Trusted,
    /// Different from the stored fingerprint: block.
    Changed,
}

pub fn host_key_decision(stored: Option<&str>, observed: &str) -> HostKeyDecision {
    match stored {
        None => HostKeyDecision::TrustFirstUse,
        Some(stored) if stored == observed => HostKeyDecision::Trusted,
        Some(_) => HostKeyDecision::Changed,
    }
}

/// Parse one SOCKS5 CONNECT request header (after the greeting).
/// Returns (target host, target port). Pure and unit-tested; the
/// async server below is a thin shell around it.
pub fn parse_socks_connect(header: &[u8]) -> Option<(String, u16, usize)> {
    // VER CMD RSV ATYP ...
    if header.len() < 4 || header[0] != 5 || header[1] != 1 {
        return None;
    }
    match header[3] {
        1 => {
            // IPv4
            if header.len() < 10 {
                return None;
            }
            let ip = std::net::Ipv4Addr::new(header[4], header[5], header[6], header[7]);
            let port = u16::from_be_bytes([header[8], header[9]]);
            Some((ip.to_string(), port, 10))
        }
        3 => {
            // Domain name: forwarded unresolved so the VPS resolves it.
            let len = *header.get(4)? as usize;
            if header.len() < 5 + len + 2 {
                return None;
            }
            let host = String::from_utf8_lossy(&header[5..5 + len]).into_owned();
            let port = u16::from_be_bytes([header[5 + len], header[6 + len]]);
            Some((host, port, 5 + len + 2))
        }
        4 => {
            // IPv6
            if header.len() < 22 {
                return None;
            }
            let mut octets = [0u8; 16];
            octets.copy_from_slice(&header[4..20]);
            let ip = std::net::Ipv6Addr::from(octets);
            let port = u16::from_be_bytes([header[20], header[21]]);
            Some((ip.to_string(), port, 22))
        }
        _ => None,
    }
}

/// A running SSH route: loopback SOCKS5 listener + SSH session task.
pub struct SshTunnel {
    #[allow(dead_code)] // kept for diagnostics
    pub socks_port: u16,
    alive: Arc<AtomicBool>,
    shutdown: tokio::sync::watch::Sender<bool>,
    session: Arc<russh::client::Handle<HostKeyHandler>>,
}

impl SshTunnel {
    pub fn process_exited(&self) -> bool {
        // The listener task alone cannot tell a dead SSH session
        // from a live one (it keeps accepting and failing channel
        // opens), so ask the session itself. Without this a dropped
        // session left the route "Connected" but dead forever: the
        // monitor saw no process exit and no pong to cross-check.
        !self.alive.load(Ordering::SeqCst) || self.session.is_closed()
    }

    pub fn stop(&mut self) {
        let _ = self.shutdown.send(true);
        self.alive.store(false, Ordering::SeqCst);
    }
}

impl Drop for SshTunnel {
    fn drop(&mut self) {
        self.stop();
    }
}

struct HostKeyHandler {
    stored_fingerprint: Option<String>,
    observed: Arc<std::sync::Mutex<Option<String>>>,
    rejected_changed: Arc<AtomicBool>,
}

impl russh::client::Handler for HostKeyHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let fingerprint = match server_public_key {
            russh::keys::PublicKeyOrCertificate::PublicKey { key, .. } => {
                key.fingerprint(russh::keys::HashAlg::Sha256).to_string()
            }
            russh::keys::PublicKeyOrCertificate::Certificate(cert) => cert
                .public_key()
                .fingerprint(russh::keys::HashAlg::Sha256)
                .to_string(),
        };
        *self.observed.lock().unwrap() = Some(fingerprint.clone());
        match host_key_decision(self.stored_fingerprint.as_deref(), &fingerprint) {
            HostKeyDecision::Changed => {
                self.rejected_changed.store(true, Ordering::SeqCst);
                Ok(false)
            }
            _ => Ok(true),
        }
    }
}

fn ssh_client_config() -> russh::client::Config {
    russh::client::Config {
        // Keepalives keep an idle-but-healthy session (user reading
        // a page for minutes) from being reaped by the inactivity
        // timeout, and surface a silently dead peer within ~90 s.
        // The old config had the 120 s inactivity timeout with no
        // keepalive: every idle SSH route died after two minutes.
        inactivity_timeout: Some(std::time::Duration::from_secs(120)),
        keepalive_interval: Some(std::time::Duration::from_secs(30)),
        keepalive_max: 3,
        ..Default::default()
    }
}

/// Connect, authenticate, and start the SOCKS5 listener. Runs on the
/// Tauri async runtime; the caller blocks on the returned future via
/// `tauri::async_runtime::block_on`. On success returns the tunnel
/// plus the observed host-key fingerprint (to persist on first use).
pub async fn connect_ssh(
    host: &str,
    port: u16,
    username: &str,
    secret: &SshSecret,
    stored_fingerprint: Option<String>,
    socks_port: u16,
    lang: &str,
) -> Result<(SshTunnel, String), String> {
    let observed = Arc::new(std::sync::Mutex::new(None::<String>));
    let rejected_changed = Arc::new(AtomicBool::new(false));
    let handler = HostKeyHandler {
        stored_fingerprint: stored_fingerprint.clone(),
        observed: observed.clone(),
        rejected_changed: rejected_changed.clone(),
    };
    let config = Arc::new(ssh_client_config());
    let connect = russh::client::connect(config, (host, port), handler);
    let mut session = match tokio::time::timeout(std::time::Duration::from_secs(20), connect).await
    {
        Ok(Ok(session)) => session,
        Ok(Err(e)) => {
            if rejected_changed.load(Ordering::SeqCst) {
                let observed_fp = observed
                    .lock()
                    .unwrap()
                    .clone()
                    .unwrap_or_else(|| "?".to_string());
                let stored_fp = stored_fingerprint.unwrap_or_else(|| "?".to_string());
                return Err(if lang == "id" {
                    format!(
                        "DIBLOKIR: sidik jari host key SSH server ini berubah. Tersimpan: {stored_fp} — sekarang: {observed_fp}. Ini bisa berarti VPS dibangun ulang, atau ada yang menyadap koneksi. Trafik akun tetap diblokir. Kalau kamu memang baru membangun ulang VPS, pakai tombol Reset host key pada profil SSH ini lalu coba lagi."
                    )
                } else {
                    format!(
                        "BLOCKED: this server's SSH host key fingerprint changed. Stored: {stored_fp} — now: {observed_fp}. That can mean the VPS was rebuilt, or someone is intercepting the connection. Account traffic stays blocked. If you did rebuild the VPS, use Reset host key on this SSH profile, then try again."
                    )
                });
            }
            return Err(if lang == "id" {
                format!("Tidak bisa menyambung ke server SSH {host}:{port}. Cek host, port, dan firewall VPS-nya. ({e})")
            } else {
                format!("Could not connect to the SSH server {host}:{port}. Check the host, port, and the VPS firewall. ({e})")
            });
        }
        Err(_) => {
            return Err(err(
                lang,
                "The SSH server did not answer within 20 seconds. Check the host, port, and firewall.",
                "Server SSH tidak menjawab dalam 20 detik. Cek host, port, dan firewall-nya.",
            ));
        }
    };
    let fingerprint = observed
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_else(|| "unknown".to_string());

    // Decode the key first (sync, with its own error message), then
    // authenticate under a deadline: a server that stalls mid-auth
    // used to hold the route lock (and every queued route change)
    // forever.
    let key_pair = if secret.uses_key() {
        let key_text = secret.key_text.clone().unwrap_or_default();
        let passphrase = secret.key_passphrase.as_deref().filter(|p| !p.is_empty());
        Some(russh::keys::decode_secret_key(&key_text, passphrase).map_err(|_| {
            err(
                lang,
                "That private key file could not be read. Pick the OpenSSH private key (not the .pub file), and check its passphrase if it has one.",
                "File private key itu tidak bisa dibaca. Pilih private key OpenSSH (bukan file .pub), dan cek passphrase-nya kalau ada.",
            )
        })?)
    } else {
        None
    };
    let auth_future = async {
        if let Some(key_pair) = key_pair {
            let hash = session
                .best_supported_rsa_hash()
                .await
                .ok()
                .flatten()
                .flatten();
            session
                .authenticate_publickey(
                    username,
                    russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key_pair), hash),
                )
                .await
                .map(|result| result.success())
                .unwrap_or(false)
        } else {
            let password = secret.password.clone().unwrap_or_default();
            let mut ok = session
                .authenticate_password(username, password.clone())
                .await
                .map(|result| result.success())
                .unwrap_or(false);
            if !ok {
                // Many VPS images only offer keyboard-interactive; answer
                // its single prompt with the same password.
                if let Ok(mut prompt) = session
                    .authenticate_keyboard_interactive_start(username, None::<String>)
                    .await
                {
                    // Answer at most one single echo-off password
                    // prompt, once. Any other prompt shape (OTP,
                    // multiple prompts, a second round) refuses:
                    // the password is never sprayed at whatever
                    // the server asks.
                    let mut answered = false;
                    for _round in 0..8 {
                        match prompt {
                            russh::client::KeyboardInteractiveAuthResponse::Success => {
                                ok = true;
                                break;
                            }
                            russh::client::KeyboardInteractiveAuthResponse::Failure { .. } => break,
                            russh::client::KeyboardInteractiveAuthResponse::InfoRequest {
                                prompts,
                                ..
                            } => {
                                let Some(answers) =
                                    keyboard_interactive_answers(&prompts, &password, answered)
                                else {
                                    break;
                                };
                                answered = true;
                                match session
                                    .authenticate_keyboard_interactive_respond(answers)
                                    .await
                                {
                                    Ok(next) => prompt = next,
                                    Err(_) => break,
                                }
                            }
                        }
                    }
                }
            }
            ok
        }
    };
    let auth_ok = match tokio::time::timeout(std::time::Duration::from_secs(30), auth_future).await
    {
        Ok(ok) => ok,
        Err(_) => {
            return Err(err(
                lang,
                "SSH login timed out. Check the username and password/key for this VPS.",
                "Login SSH kehabisan waktu. Cek username dan password/key untuk VPS ini.",
            ));
        }
    };
    if !auth_ok {
        return Err(err(
            lang,
            "SSH login was refused. Check the username and password/key for this VPS.",
            "Login SSH ditolak. Cek username dan password/key untuk VPS ini.",
        ));
    }

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", socks_port))
        .await
        .map_err(|e| format!("Could not open the local SSH proxy port: {e}"))?;
    let alive = Arc::new(AtomicBool::new(true));
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::watch::channel(false);
    let session = Arc::new(session);
    let session_for_tunnel = session.clone();
    let alive_task = alive.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => break,
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, peer)) => {
                            let session = session.clone();
                            tauri::async_runtime::spawn(async move {
                                let _ = serve_socks(stream, peer, session).await;
                            });
                        }
                        Err(_) => break,
                    }
                }
            }
        }
        alive_task.store(false, Ordering::SeqCst);
        let _ = session
            .disconnect(russh::Disconnect::ByApplication, "", "English")
            .await;
    });
    Ok((
        SshTunnel {
            socks_port,
            alive,
            shutdown: shutdown_tx,
            session: session_for_tunnel,
        },
        fingerprint,
    ))
}

async fn serve_socks(
    mut stream: tokio::net::TcpStream,
    peer: std::net::SocketAddr,
    session: Arc<russh::client::Handle<HostKeyHandler>>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // Greeting: VER NMETHODS METHODS... — we only offer no-auth; the
    // listener is loopback-only and the forwarder is its only client.
    let mut greeting = [0u8; 2];
    tokio::time::timeout(
        std::time::Duration::from_secs(15),
        stream.read_exact(&mut greeting),
    )
    .await
    .map_err(|_| "socks greeting timeout")??;
    if greeting[0] != 5 {
        return Ok(());
    }
    // Every handshake read is bounded: a stalled local client must
    // not pin a task (and its SSH session reference) forever.
    let handshake = std::time::Duration::from_secs(15);
    let mut methods = vec![0u8; greeting[1] as usize];
    tokio::time::timeout(handshake, stream.read_exact(&mut methods))
        .await
        .map_err(|_| "socks greeting timeout")??;
    stream.write_all(&[5, 0]).await?;

    // CONNECT header, up to domain form (5 + 255 + 2).
    let mut header = vec![0u8; 4];
    tokio::time::timeout(handshake, stream.read_exact(&mut header))
        .await
        .map_err(|_| "socks header timeout")??;
    let needed = match header[3] {
        1 => 6,
        3 => {
            let mut len = [0u8; 1];
            tokio::time::timeout(handshake, stream.read_exact(&mut len))
                .await
                .map_err(|_| "socks header timeout")??;
            header.push(len[0]);
            len[0] as usize + 2
        }
        4 => 18,
        _ => {
            stream.write_all(&[5, 8, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
            return Ok(());
        }
    };
    let mut rest = vec![0u8; needed];
    tokio::time::timeout(handshake, stream.read_exact(&mut rest))
        .await
        .map_err(|_| "socks header timeout")??;
    header.extend_from_slice(&rest);
    let Some((host, port, _)) = parse_socks_connect(&header) else {
        stream.write_all(&[5, 1, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        return Ok(());
    };
    // No lock around channel open: Handle takes &self, and the old
    // Mutex serialized every SOCKS connection behind the slowest
    // channel open (head-of-line blocking for the whole route).
    // A bounded wait keeps a dead session from hanging the client.
    let channel = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        session.channel_open_direct_tcpip(
            host,
            u32::from(port),
            peer.ip().to_string(),
            u32::from(peer.port()),
        ),
    )
    .await;
    let channel = match channel {
        Ok(Ok(channel)) => channel,
        _ => {
            // Connection refused by the far side.
            stream.write_all(&[5, 5, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
            return Ok(());
        }
    };
    stream.write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 0]).await?;
    let mut channel_stream = channel.into_stream();
    let _ = tokio::io::copy_bidirectional(&mut stream, &mut channel_stream).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_config_keeps_idle_session_alive() {
        // Regression: inactivity timeout without keepalive killed
        // every idle SSH route after 120 s.
        let config = ssh_client_config();
        assert!(config.keepalive_interval.is_some());
        assert!(
            config.keepalive_interval.unwrap() < config.inactivity_timeout.unwrap(),
            "keepalive must fire before the inactivity reaper"
        );
    }

    #[test]
    fn password_only_answers_single_password_prompt_once() {
        let prompt = |text: &str, echo: bool| russh::client::Prompt {
            prompt: text.to_string(),
            echo,
        };
        // The normal keyboard-interactive password prompt.
        assert_eq!(
            keyboard_interactive_answers(&[prompt("Password: ", false)], "hunter2", false),
            Some(vec!["hunter2".to_string()])
        );
        assert_eq!(
            keyboard_interactive_answers(
                &[prompt("deploy@vps's password: ", false)],
                "hunter2",
                false
            ),
            Some(vec!["hunter2".to_string()])
        );
        // Never again in a later round.
        assert_eq!(
            keyboard_interactive_answers(&[prompt("Password: ", false)], "hunter2", true),
            None
        );
        // OTP / 2FA / change-password / echoed / multi prompts
        // must not receive the login password.
        for prompts in [
            vec![prompt("One-time password (OTP): ", false)],
            vec![prompt("Verification code: ", false)],
            vec![prompt("New password: ", false)],
            vec![prompt("Password: ", true)],
            vec![prompt("Username: ", true)],
            vec![prompt("Password: ", false), prompt("OTP: ", false)],
            vec![],
        ] {
            assert_eq!(
                keyboard_interactive_answers(&prompts, "hunter2", false),
                None,
                "{prompts:?}"
            );
        }
    }

    #[test]
    fn field_validation() {
        assert!(validate_ssh_fields("vps.example.com", 22, "root", "en").is_ok());
        assert!(validate_ssh_fields("203.0.113.9", 2222, "deploy", "id").is_ok());
        assert!(validate_ssh_fields("https://vps.example.com", 22, "root", "en").is_err());
        assert!(validate_ssh_fields("", 22, "root", "en").is_err());
        assert!(validate_ssh_fields("vps.example.com", 0, "root", "id").is_err());
        assert!(validate_ssh_fields("vps.example.com", 22, "", "en").is_err());
        assert!(validate_ssh_fields("vps.example.com", 22, "ro ot", "en").is_err());
    }

    #[test]
    fn host_key_tofu_decisions() {
        assert_eq!(
            host_key_decision(None, "SHA256:abc"),
            HostKeyDecision::TrustFirstUse
        );
        assert_eq!(
            host_key_decision(Some("SHA256:abc"), "SHA256:abc"),
            HostKeyDecision::Trusted
        );
        assert_eq!(
            host_key_decision(Some("SHA256:abc"), "SHA256:xyz"),
            HostKeyDecision::Changed
        );
    }

    #[test]
    fn socks_connect_parsing() {
        // Domain form keeps the name for remote resolution.
        let mut domain = vec![5, 1, 0, 3, 11];
        domain.extend_from_slice(b"example.com");
        domain.extend_from_slice(&443u16.to_be_bytes());
        assert_eq!(
            parse_socks_connect(&domain),
            Some(("example.com".to_string(), 443, 18))
        );
        // IPv4 form.
        let ipv4 = [5, 1, 0, 1, 203, 0, 113, 7, 0, 80];
        assert_eq!(
            parse_socks_connect(&ipv4),
            Some(("203.0.113.7".to_string(), 80, 10))
        );
        // IPv6 form.
        let mut ipv6 = vec![5, 1, 0, 4];
        ipv6.extend_from_slice(&std::net::Ipv6Addr::LOCALHOST.octets());
        ipv6.extend_from_slice(&22u16.to_be_bytes());
        assert_eq!(
            parse_socks_connect(&ipv6),
            Some(("::1".to_string(), 22, 22))
        );
        // Junk and non-CONNECT are refused.
        assert_eq!(parse_socks_connect(&[5, 3, 0, 1]), None);
        assert_eq!(parse_socks_connect(&[4, 1, 0, 1]), None);
        assert_eq!(parse_socks_connect(&[]), None);
    }

    #[test]
    fn secret_json_roundtrip_never_in_meta() {
        let secret = SshSecret {
            password: Some("hunter2".to_string()),
            key_text: None,
            key_passphrase: None,
        };
        let text = serde_json::to_string(&secret).unwrap();
        let back: SshSecret = serde_json::from_str(&text).unwrap();
        assert_eq!(back.password.as_deref(), Some("hunter2"));
        assert!(!back.uses_key());
    }
    /// End-to-end against a local dummy SSH server (russh server
    /// side): password auth, TOFU fingerprint, SOCKS5 forwarding to
    /// a local HTTP target, and changed-host-key blocking. This is
    /// the closest proof available without the owner's real VPS.
    #[test]
    fn ssh_route_against_local_dummy_server() {
        use russh::server::{Auth, ChannelOpenHandle, Msg, Server as _, Session};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        #[derive(Clone)]
        struct DummyServer;
        impl russh::server::Server for DummyServer {
            type Handler = Self;
            fn new_client(&mut self, _: Option<std::net::SocketAddr>) -> Self {
                Self
            }
        }
        impl russh::server::Handler for DummyServer {
            type Error = russh::Error;
            async fn auth_password(
                &mut self,
                user: &str,
                password: &str,
            ) -> Result<Auth, Self::Error> {
                if user == "deploy" && password == "secret" {
                    Ok(Auth::Accept)
                } else {
                    Ok(Auth::reject())
                }
            }
            async fn channel_open_direct_tcpip(
                &mut self,
                channel: russh::Channel<Msg>,
                host: &str,
                port: u32,
                _originator: &str,
                _originator_port: u32,
                reply: ChannelOpenHandle,
                _session: &mut Session,
            ) -> Result<(), Self::Error> {
                let target = tokio::net::TcpStream::connect((host, port as u16)).await;
                match target {
                    Ok(mut target) => {
                        reply.accept().await;
                        tokio::spawn(async move {
                            let mut stream = channel.into_stream();
                            let _ = tokio::io::copy_bidirectional(&mut stream, &mut target).await;
                        });
                    }
                    Err(_) => {
                        reply.reject(russh::ChannelOpenFailure::ConnectFailed).await;
                    }
                }
                Ok(())
            }
        }

        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            // Local HTTP target.
            let http = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let http_port = http.local_addr().unwrap().port();
            tokio::spawn(async move {
                if let Ok((mut stream, _)) = http.accept().await {
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf).await;
                    let _ = stream
                        .write_all(b"HTTP/1.0 200 OK\r\nContent-Length: 5\r\n\r\nhello")
                        .await;
                }
            });
            // Dummy SSH server with a fresh host key.
            let config = Arc::new(russh::server::Config {
                auth_rejection_time: std::time::Duration::from_millis(10),
                auth_rejection_time_initial: Some(std::time::Duration::from_millis(0)),
                // Throwaway dummy host key for this test only.
                keys: vec![russh::keys::decode_secret_key(
                    "-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
QyNTUxOQAAACDUHh5EoWKLMCqeNyATpIQgMQk54/84fLIoE8rXZ62YmwAAAJChFC90oRQv
dAAAAAtzc2gtZWQyNTUxOQAAACDUHh5EoWKLMCqeNyATpIQgMQk54/84fLIoE8rXZ62Ymw
AAAECuNs87EDPzOmNThpHvs4lzBhZIorULiysGPmKWQI5L99QeHkShYoswKp43IBOkhCAx
CTnj/zh8sigTytdnrZibAAAACmR1bW15LXRlc3QBAgM=
-----END OPENSSH PRIVATE KEY-----",
                    None,
                )
                .unwrap()],
                ..Default::default()
            });
            let ssh_port = crate::tunnel::pick_socks_port().unwrap();
            let mut server = DummyServer;
            tokio::spawn(async move {
                let _ = server.run_on_address(config, ("127.0.0.1", ssh_port)).await;
            });
            // Wait until the dummy server accepts.
            for _ in 0..50 {
                if tokio::net::TcpStream::connect(("127.0.0.1", ssh_port))
                    .await
                    .is_ok()
                {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }

            let secret = SshSecret {
                password: Some("secret".to_string()),
                key_text: None,
                key_passphrase: None,
            };
            let socks_port = crate::tunnel::pick_socks_port().unwrap();
            let (mut tunnel, fingerprint) = connect_ssh(
                "127.0.0.1",
                ssh_port,
                "deploy",
                &secret,
                None,
                socks_port,
                "en",
            )
            .await
            .expect("first connect (TOFU) should succeed");
            assert!(fingerprint.starts_with("SHA256:"));

            // SOCKS5 through the tunnel to the HTTP target.
            let mut client = tokio::net::TcpStream::connect(("127.0.0.1", socks_port))
                .await
                .unwrap();
            client.write_all(&[5, 1, 0]).await.unwrap();
            let mut greeting = [0u8; 2];
            client.read_exact(&mut greeting).await.unwrap();
            assert_eq!(greeting, [5, 0]);
            let mut request = vec![5, 1, 0, 1, 127, 0, 0, 1];
            request.extend_from_slice(&http_port.to_be_bytes());
            client.write_all(&request).await.unwrap();
            let mut reply = [0u8; 10];
            client.read_exact(&mut reply).await.unwrap();
            assert_eq!(reply[1], 0, "SOCKS CONNECT should succeed");
            client
                .write_all(b"GET / HTTP/1.0\r\nHost: x\r\n\r\n")
                .await
                .unwrap();
            let mut response = String::new();
            client.read_to_string(&mut response).await.unwrap();
            assert!(response.contains("hello"), "{response}");
            tunnel.stop();

            // Wrong password is refused.
            let bad = SshSecret {
                password: Some("wrong".to_string()),
                ..secret.clone()
            };
            let socks2 = crate::tunnel::pick_socks_port().unwrap();
            assert!(
                connect_ssh("127.0.0.1", ssh_port, "deploy", &bad, None, socks2, "en")
                    .await
                    .is_err()
            );

            // Changed host key blocks loudly.
            let socks3 = crate::tunnel::pick_socks_port().unwrap();
            let err = connect_ssh(
                "127.0.0.1",
                ssh_port,
                "deploy",
                &secret,
                Some("SHA256:not-the-real-key".to_string()),
                socks3,
                "en",
            )
            .await
            .err()
            .expect("changed host key must block");
            assert!(err.contains("BLOCKED"), "{err}");
        });
    }
}
