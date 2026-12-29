//! Microphone/camera permission decisions, per account and site.
//!
//! Voice input needs the microphone, so a blanket deny (the old
//! policy) breaks a real Muse feature, while a blanket allow would
//! hand every page in the account profile a live mic. The middle
//! ground: the native permission handler answers from these stored
//! decisions, and an unknown (account, host, kind) is denied once
//! while the shell asks the user — Allow once / Always allow for this
//! account / Block. "Always" and "Block" persist here and can be
//! revoked from Privacy settings; "once" lives only in memory in
//! `lib.rs` and is never written to disk.
//!
//! This does not weaken isolation: geolocation stays blocked by
//! default, and the isolation script constrains
//! `RTCPeerConnection` to ICE-TCP (UDP candidates/STUN stripped,
//! full-block opt-out in Privacy) even when the microphone is
//! granted, so `getUserMedia` audio cannot become a UDP IP leak
//! around the route. Dictation and voice call share this gate.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MediaPermission {
    pub account_id: String,
    pub host: String,
    /// "microphone" | "camera"
    pub kind: String,
    /// "allow" | "block"
    pub decision: String,
}

pub fn valid_kind(kind: &str) -> bool {
    matches!(kind, "microphone" | "camera")
}

/// Only Muse's own hosts may ever prompt for mic/camera. Identity
/// provider pages share the account profile for sign-in and must not
/// be able to ask.
pub fn host_may_prompt(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let host = host.strip_suffix('.').unwrap_or(&host);
    host == "muse.ai" || host.ends_with(".muse.ai")
}

pub fn sanitize_host(host: &str) -> Option<String> {
    let host = host.trim().to_ascii_lowercase();
    // muse.ai. is the same host; normalize the trailing dot so
    // stored decisions match however the engine spells it.
    let host = host.strip_suffix('.').unwrap_or(&host).to_string();
    if host.is_empty()
        || host.len() > 253
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.'))
        || host.starts_with(['-', '.'])
        || host.ends_with(['-', '.'])
        || host.contains("..")
    {
        return None;
    }
    Some(host)
}

/// Stored decision for (account, host, kind): exact host first, then
/// a decision recorded for the parent `muse.ai` host applies to its
/// subdomains (the prompt records the page's exact host, and Muse
/// may serve voice from a subdomain of the same account).
pub fn lookup<'a>(
    permissions: &'a [MediaPermission],
    account_id: &str,
    host: &str,
    kind: &str,
) -> Option<&'a str> {
    // Normalize like upsert does, so a decision recorded for
    // muse.ai answers a request spelled MUSE.AI. too.
    let host = sanitize_host(host)?;
    let find = |wanted_host: &str| {
        permissions
            .iter()
            .find(|p| p.account_id == account_id && p.host == wanted_host && p.kind == kind)
            .map(|p| p.decision.as_str())
    };
    find(&host).or_else(|| {
        if host != "muse.ai" && host.ends_with(".muse.ai") {
            find("muse.ai")
        } else {
            None
        }
    })
}

/// Insert or replace a decision. Returns false for invalid input.
pub fn upsert(
    permissions: &mut Vec<MediaPermission>,
    account_id: &str,
    host: &str,
    kind: &str,
    decision: &str,
) -> bool {
    let Some(host) = sanitize_host(host) else {
        return false;
    };
    if !valid_kind(kind) || !matches!(decision, "allow" | "block") || account_id.is_empty() {
        return false;
    }
    permissions.retain(|p| !(p.account_id == account_id && p.host == host && p.kind == kind));
    permissions.push(MediaPermission {
        account_id: account_id.to_string(),
        host,
        kind: kind.to_string(),
        decision: decision.to_string(),
    });
    true
}

/// Remove a stored decision (revoke). Returns whether one existed.
pub fn remove(
    permissions: &mut Vec<MediaPermission>,
    account_id: &str,
    host: &str,
    kind: &str,
) -> bool {
    let Some(host) = sanitize_host(host) else {
        return false;
    };
    let before = permissions.len();
    permissions.retain(|p| !(p.account_id == account_id && p.host == host && p.kind == kind));
    permissions.len() != before
}

/// State the isolation script should present for one kind on the
/// Muse host: "granted" | "denied" | "prompt".
pub fn script_state(
    permissions: &[MediaPermission],
    account_id: &str,
    kind: &str,
    allow_loopback: bool,
) -> &'static str {
    // Loopback decisions can only exist under the local smoke-test
    // home page. In production they must not make the script claim
    // "granted" on muse.ai (a crafted backup could plant one).
    let decision = lookup(permissions, account_id, "muse.ai", kind).or_else(|| {
        if allow_loopback {
            lookup(permissions, account_id, "127.0.0.1", kind)
                .or_else(|| lookup(permissions, account_id, "localhost", kind))
        } else {
            None
        }
    });
    match decision {
        Some("allow") => "granted",
        Some("block") => "denied",
        _ => "prompt",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn perm(account: &str, host: &str, kind: &str, decision: &str) -> MediaPermission {
        MediaPermission {
            account_id: account.into(),
            host: host.into(),
            kind: kind.into(),
            decision: decision.into(),
        }
    }

    #[test]
    fn only_muse_hosts_may_prompt() {
        assert!(host_may_prompt("muse.ai"));
        assert!(host_may_prompt("www.muse.ai"));
        assert!(!host_may_prompt("accounts.google.com"));
        assert!(!host_may_prompt("muse.ai.evil.example"));
        assert!(!host_may_prompt("notmuse.ai"));
    }

    #[test]
    fn lookup_is_per_account_host_and_kind() {
        let perms = vec![
            perm("a1", "muse.ai", "microphone", "allow"),
            perm("a1", "muse.ai", "camera", "block"),
            perm("a2", "muse.ai", "microphone", "block"),
        ];
        assert_eq!(lookup(&perms, "a1", "muse.ai", "microphone"), Some("allow"));
        assert_eq!(lookup(&perms, "a1", "muse.ai", "camera"), Some("block"));
        assert_eq!(lookup(&perms, "a2", "muse.ai", "microphone"), Some("block"));
        assert_eq!(lookup(&perms, "a3", "muse.ai", "microphone"), None);
        // Parent-host decision covers subdomains; exact wins.
        assert_eq!(
            lookup(&perms, "a1", "voice.muse.ai", "microphone"),
            Some("allow")
        );
        assert_eq!(lookup(&perms, "a1", "example.com", "microphone"), None);
    }

    #[test]
    fn upsert_replaces_and_validates() {
        let mut perms = Vec::new();
        assert!(upsert(&mut perms, "a1", "MUSE.AI", "microphone", "allow"));
        assert!(upsert(&mut perms, "a1", "muse.ai", "microphone", "block"));
        assert_eq!(perms.len(), 1);
        assert_eq!(lookup(&perms, "a1", "muse.ai", "microphone"), Some("block"));
        assert!(!upsert(&mut perms, "a1", "muse.ai", "geolocation", "allow"));
        assert!(!upsert(
            &mut perms,
            "a1",
            "bad host!",
            "microphone",
            "allow"
        ));
        assert!(!upsert(&mut perms, "", "muse.ai", "microphone", "allow"));
        assert!(remove(&mut perms, "a1", "muse.ai", "microphone"));
        assert!(!remove(&mut perms, "a1", "muse.ai", "microphone"));
        // Revoke/lookup normalize like upsert: case, padding and a
        // trailing dot must not silently miss the stored decision.
        assert!(upsert(&mut perms, "a1", "muse.ai", "microphone", "allow"));
        assert_eq!(
            lookup(&perms, "a1", "MUSE.AI.", "microphone"),
            Some("allow")
        );
        assert!(remove(&mut perms, "a1", " Muse.AI ", "microphone"));
        assert_eq!(sanitize_host("muse.ai.").as_deref(), Some("muse.ai"));
    }

    #[test]
    fn script_state_maps_decisions() {
        let perms = vec![perm("a1", "muse.ai", "microphone", "allow")];
        assert_eq!(script_state(&perms, "a1", "microphone", false), "granted");
        assert_eq!(script_state(&perms, "a1", "camera", false), "prompt");
        assert_eq!(script_state(&perms, "a2", "microphone", false), "prompt");
        // A planted loopback grant does not read as granted in
        // production, only under the smoke-test home page.
        let loopback = vec![perm("a1", "127.0.0.1", "microphone", "allow")];
        assert_eq!(script_state(&loopback, "a1", "microphone", false), "prompt");
        assert_eq!(script_state(&loopback, "a1", "microphone", true), "granted");
    }
}
