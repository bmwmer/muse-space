//! Encrypted backup export/import.
//!
//! One file holds account metadata, VPN profile metadata + configs,
//! the manual-proxy password, and settings — encrypted with a
//! user-chosen password (Argon2id KDF + AES-256-GCM). No home-grown
//! crypto. Muse sign-in sessions (webview cookies) are *not* in the
//! backup: they live in the OS browser profiles, so after importing
//! on another machine the user signs in again. The UI says so.

use crate::store::State;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const BACKUP_MAGIC: &str = "muse-deck-backup";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPayload {
    pub state: State,
    /// profile id -> .conf text; plus "__manual_proxy_password".
    pub vault_entries: BTreeMap<String, String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupFile {
    magic: String,
    version: u32,
    kdf: String,
    salt: String,
    nonce: String,
    ciphertext: String,
}

fn derive_key(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    use argon2::{Algorithm, Argon2, Params, Version};
    // OWASP-ish Argon2id parameters: 19 MiB, 2 iterations, 1 lane.
    let params = Params::new(19_456, 2, 1, Some(32)).map_err(|e| e.to_string())?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| e.to_string())?;
    Ok(key)
}

pub fn encrypt_backup(payload: &BackupPayload, password: &str) -> Result<String, String> {
    if password.chars().count() < 8 {
        return Err("Choose a backup password of at least 8 characters.".to_string());
    }
    use aes_gcm::aead::{Aead, KeyInit};
    let plaintext = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let mut salt = [0u8; 16];
    rand::fill(&mut salt);
    let mut nonce = [0u8; 12];
    rand::fill(&mut nonce);
    let key = derive_key(password, &salt)?;
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let ciphertext = cipher
        .encrypt(aes_gcm::Nonce::from_slice(&nonce), plaintext.as_ref())
        .map_err(|_| "Backup encryption failed.".to_string())?;
    let b64 = base64::engine::general_purpose::STANDARD;
    let file = BackupFile {
        magic: BACKUP_MAGIC.to_string(),
        version: 1,
        kdf: "argon2id".to_string(),
        salt: b64.encode(salt),
        nonce: b64.encode(nonce),
        ciphertext: b64.encode(ciphertext),
    };
    serde_json::to_string_pretty(&file).map_err(|e| e.to_string())
}

/// Validate + sanitize a decrypted backup before it replaces live
/// data. A backup is external input (it may come from another
/// machine or another person): without this, crafted ids could
/// traverse paths on profile delete, duplicate ids could mix up
/// accounts/profiles, a planted media permission could pre-grant
/// the microphone, a cookie entry could target a foreign domain,
/// and a machine-specific download folder could silently redirect
/// future downloads. Anything structurally wrong rejects the whole
/// import; soft settings are sanitized to safe values.
pub fn validate_payload(payload: &mut BackupPayload) -> Result<(), String> {
    use crate::route::RoutePref;
    use std::collections::HashSet;
    let state = &mut payload.state;
    if state.accounts.len() > 1000
        || state.profiles.len() > 1000
        || state.alt_profiles.len() > 1000
        || payload.vault_entries.len() > 3000
    {
        return Err(
            "That backup contains an implausible number of items. Nothing was changed.".into(),
        );
    }
    let mut ids: HashSet<&str> = HashSet::new();
    let mut profile_ids: HashSet<String> = HashSet::new();
    for account in &mut state.accounts {
        if crate::store::safe_id_component(&account.id) != account.id
            || !ids.insert(account.id.as_str())
        {
            return Err(
                "That backup contains a duplicate or invalid account. Nothing was changed.".into(),
            );
        }
        // Two accounts with one profile_id share one browser
        // profile/session — the isolation the app exists for.
        // Compare parsed UUIDs: nil, and braced/urn/simple/
        // uppercase spellings of one UUID, are the same profile
        // bytes and must not slip past string dedupe.
        let canonical = uuid::Uuid::parse_str(account.profile_id.trim())
            .ok()
            .filter(|parsed| !parsed.is_nil())
            .map(|parsed| parsed.to_string());
        let Some(canonical) = canonical else {
            return Err(
                "That backup contains an account with an invalid profile. Nothing was changed."
                    .into(),
            );
        };
        if !profile_ids.insert(canonical.clone()) {
            return Err(
                "That backup contains accounts sharing one browser profile. Nothing was changed."
                    .into(),
            );
        }
        account.profile_id = canonical;
        // last_url is re-opened on wake; keep only muse.ai pages.
        // Sanitize rather than reject: backups exported by older
        // versions can legitimately contain an auth-provider URL
        // here (the page-load handler used to persist those).
        if let Some(url) = &account.last_url {
            let ok = url::Url::parse(url)
                .map(|u| {
                    u.scheme() == "https"
                        && u.host_str()
                            .map(|h| h == "muse.ai" || h.ends_with(".muse.ai"))
                            .unwrap_or(false)
                })
                .unwrap_or(false);
            if !ok {
                account.last_url = None;
            }
        }
    }
    // Vault keys share one namespace across profile kinds.
    let mut vault_ids: HashSet<&str> = HashSet::new();
    for profile in &state.profiles {
        if crate::store::safe_id_component(&profile.id) != profile.id
            || !vault_ids.insert(profile.id.as_str())
        {
            return Err(
                "That backup contains a duplicate or invalid VPN profile. Nothing was changed."
                    .into(),
            );
        }
    }
    for profile in &state.alt_profiles {
        if crate::store::safe_id_component(&profile.id) != profile.id
            || !vault_ids.insert(profile.id.as_str())
            || !matches!(profile.kind.as_str(), "vless" | "vmess" | "ssh")
            || profile.port == 0
        {
            return Err(
                "That backup contains a duplicate or invalid route profile. Nothing was changed."
                    .into(),
            );
        }
    }
    // Active/selected must point at something real, or the imported
    // app sits on a placeholder / "import a profile first" despite
    // having accounts and profiles.
    if !state
        .active_account_id
        .as_ref()
        .is_some_and(|active| state.accounts.iter().any(|a| &a.id == active))
    {
        state.active_account_id = state.accounts.first().map(|a| a.id.clone());
    }
    if !state
        .selected_profile_id
        .as_ref()
        .is_some_and(|selected| state.profiles.iter().any(|p| &p.id == selected))
    {
        state.selected_profile_id = state.profiles.first().map(|p| p.id.clone());
    }
    if !matches!(state.auto_lock_minutes, 0 | 1 | 5 | 15 | 30 | 60) {
        state.auto_lock_minutes = 0;
    }
    match &state.route {
        RoutePref::Manual {
            proxy_type,
            host,
            port,
            ..
        } => {
            let host_ok = !host.is_empty()
                && host.len() <= 253
                && host
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'));
            // An unknown type used to fall through to SOCKS5 at
            // apply time; a backup claiming "https" must not
            // silently become a different protocol.
            if !host_ok || *port == 0 || !matches!(proxy_type.as_str(), "socks5" | "http") {
                return Err(
                    "That backup contains an invalid manual proxy route. Nothing was changed."
                        .into(),
                );
            }
        }
        // The route kind must match the profile kind: an SSH route
        // pointing at a VLESS profile (or vice versa) only failed
        // later with a misleading "stored login is damaged".
        RoutePref::Xray { profile_id }
            if !state
                .alt_profiles
                .iter()
                .any(|p| &p.id == profile_id && p.kind != "ssh") =>
        {
            return Err(
                "That backup route points at a missing profile. Nothing was changed.".into(),
            );
        }
        RoutePref::Ssh { profile_id }
            if !state
                .alt_profiles
                .iter()
                .any(|p| &p.id == profile_id && p.kind == "ssh") =>
        {
            return Err(
                "That backup route points at a missing profile. Nothing was changed.".into(),
            );
        }
        _ => {}
    }
    // Vault entries: only known keys, and cookie entries must be
    // valid muse.ai cookies (same guard as cookie import).
    for (key, value) in &payload.vault_entries {
        if key == crate::store::MANUAL_PASSWORD_KEY {
            // Bound envelope (current) or a legacy bare password
            // from an old backup (unbound: apply asks for
            // re-entry, it is never sent). A damaged envelope
            // shape or an oversized value rejects the backup; a
            // legacy password merely starting with '{' is not an
            // envelope and imports as unbound.
            let looks_like_envelope = crate::store::manual_password_looks_like_envelope(value);
            if value.len() > 4096
                || (looks_like_envelope
                    && crate::store::ManualPasswordBinding::decode(value).is_none())
            {
                return Err(
                    "That backup contains an invalid saved proxy password. Nothing was changed."
                        .into(),
                );
            }
            continue;
        }
        if vault_ids.contains(key.as_str()) {
            continue;
        }
        if let Some(account_id) = key.strip_prefix("cookie:") {
            if !state.accounts.iter().any(|a| a.id == account_id) {
                return Err(
                    "That backup contains a cookie for an unknown account. Nothing was changed."
                        .into(),
                );
            }
            let cookies: Vec<crate::cookie::StoredCookie> =
                serde_json::from_str(value).map_err(|_| {
                    "That backup contains a damaged stored cookie. Nothing was changed.".to_string()
                })?;
            crate::cookie::validate_stored(&cookies).map_err(|_| {
                "That backup contains an invalid stored cookie. Nothing was changed.".to_string()
            })?;
            continue;
        }
        return Err("That backup contains an unknown stored item. Nothing was changed.".into());
    }
    // The remembered previous route (for turning no-VPN mode off)
    // is soft state: a dangling or crafted entry is dropped, not
    // restored and not a reason to reject the whole backup. A
    // valid manual/Xray/SSH/VPN memory rides along so the toggle
    // restores the same route on the importing machine.
    state.sanitize_previous_route();
    // Soft settings: sanitize instead of trusting.
    state.isolation = state.isolation.clone().sanitized();
    if !state.zoom.is_finite() {
        state.zoom = 1.0;
    }
    state.zoom = state.zoom.clamp(0.5, 1.5);
    if !matches!(state.theme.as_str(), "auto" | "light" | "dark") {
        state.theme = "auto".to_string();
    }
    // Activity entries: known kinds and clean machine-label
    // details only, capped — a backup must not smuggle arbitrary
    // strings into the shell. Account ids may legitimately point
    // at accounts deleted before the backup was made.
    state.sanitize_activity();
    if !matches!(
        state.hotkey.as_str(),
        "ctrl+alt+v" | "ctrl+shift+v" | "alt+v" | "off"
    ) {
        state.hotkey = "ctrl+alt+v".to_string();
    }
    if !matches!(state.ui_language.as_deref(), None | Some("en") | Some("id")) {
        state.ui_language = None;
    }
    // What's-new marker: keep only a plain dotted version.
    let whats_new_ok = state.whats_new_seen_version.as_deref().is_some_and(|v| {
        !v.is_empty()
            && v.len() <= 16
            && v.split('.')
                .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
    });
    if !whats_new_ok {
        state.whats_new_seen_version = None;
    }
    // Machine-specific: never import another machine's download
    // folder (it could point at a Startup folder or shared drive).
    state.download_dir = None;
    // Media grants are per-machine consent (see the retain at
    // the end: only "block" imports).
    // Auto-approve is per-machine consent to click approval
    // cards: a backup never arrives switched on, whatever it
    // claims. Trust lists are sanitized and stay inert until
    // the user enables the feature and accepts the warning.
    for account in &mut state.accounts {
        account.auto_approve = std::mem::take(&mut account.auto_approve).sanitized(true);
    }
    state.auto_approve_log =
        crate::autoapprove::sanitize_log(std::mem::take(&mut state.auto_approve_log));
    // Folders/projects/saved chats: strict structural validation
    // (duplicate ids, non-muse.ai chat links reject the backup),
    // then reference repair like the load path — a chat whose
    // account is not in this backup stays, marked account-gone.
    crate::organize::validate_strict(&state.folders, &state.projects)?;
    state.sanitize_organize();
    // Video ledgers ride the backup (they are the user's own
    // clip history) but strictly sanitized: unknown accounts
    // dropped, caps/future timestamps repaired, never trusted.
    state.sanitize_video_ledgers(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    );
    let account_ids: HashSet<&str> = state.accounts.iter().map(|a| a.id.as_str()).collect();
    state
        .auto_approve_log
        .retain(|entry| account_ids.contains(entry.account_id.as_str()));
    // Only "block" carries over: an "allow" is per-machine
    // consent to capture, and a backup (maybe someone else's)
    // must not pre-grant the microphone/camera here. The user
    // is simply prompted once again after import.
    state.media_permissions.retain(|perm| {
        account_ids.contains(perm.account_id.as_str())
            && crate::media::valid_kind(&perm.kind)
            && perm.decision == "block"
            && crate::media::host_may_prompt(&perm.host)
            && crate::media::sanitize_host(&perm.host).as_deref() == Some(perm.host.as_str())
    });
    Ok(())
}

pub fn decrypt_backup(text: &str, password: &str) -> Result<BackupPayload, String> {
    use aes_gcm::aead::{Aead, KeyInit};
    let file: BackupFile = serde_json::from_str(text)
        .map_err(|_| "That file is not a Muse Deck backup.".to_string())?;
    if file.magic != BACKUP_MAGIC || file.version != 1 || file.kdf != "argon2id" {
        return Err(
            "That file is not a Muse Deck backup (or is from a newer version).".to_string(),
        );
    }
    let b64 = base64::engine::general_purpose::STANDARD;
    let salt = b64
        .decode(&file.salt)
        .map_err(|_| "Backup file is corrupt.".to_string())?;
    let nonce = b64
        .decode(&file.nonce)
        .map_err(|_| "Backup file is corrupt.".to_string())?;
    let ciphertext = b64
        .decode(&file.ciphertext)
        .map_err(|_| "Backup file is corrupt.".to_string())?;
    if nonce.len() != 12 || salt.len() < 8 {
        return Err("Backup file is corrupt.".to_string());
    }
    let key = derive_key(password, &salt)?;
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let plaintext = cipher
        .decrypt(aes_gcm::Nonce::from_slice(&nonce), ciphertext.as_ref())
        .map_err(|_| {
            "Could not open this backup. The password is wrong or the file is damaged.".to_string()
        })?;
    serde_json::from_slice(&plaintext).map_err(|_| "Backup contents are corrupt.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Account, VpnProfileMeta};

    fn payload() -> BackupPayload {
        let mut state = State::default();
        state.accounts.push(Account {
            id: "a1".into(),
            name: "Work".into(),
            profile_id: "11111111-1111-4111-8111-111111111111".into(),
            last_url: None,
            email: None,
            email_autofill: true,
            last_active_at: None,
            sleeping: false,
            pinned: false,
            auto_approve: crate::autoapprove::AutoApproveConfig::default(),
            folder_id: None,
            weekly_used_pct: None,
            additional_millions: None,
        });
        state.profiles.push(VpnProfileMeta {
            id: "p1".into(),
            name: "NL-FREE".into(),
            provider: "proton".into(),
            endpoint_host: "185.159.157.131".into(),
            endpoint_port: 51820,
            config_hash: None,
        });
        let mut vault_entries = BTreeMap::new();
        vault_entries.insert(
            "p1".to_string(),
            "[Interface]\nPrivateKey = super-secret-key".to_string(),
        );
        BackupPayload {
            state,
            vault_entries,
        }
    }

    #[test]
    fn backup_roundtrip_and_no_plaintext() {
        let text = encrypt_backup(&payload(), "correct horse battery").unwrap();
        assert!(!text.contains("super-secret-key"));
        assert!(!text.contains("PrivateKey"));
        let back = decrypt_backup(&text, "correct horse battery").unwrap();
        assert_eq!(back.state.accounts[0].name, "Work");
        assert_eq!(back.state.profiles[0].name, "NL-FREE");
        assert!(back.vault_entries["p1"].contains("super-secret-key"));
    }

    #[test]
    fn crafted_backup_is_rejected_or_sanitized() {
        // Path-traversal account id.
        let mut bad = payload();
        bad.state.accounts[0].id = "../../Documents".into();
        assert!(validate_payload(&mut bad).is_err());
        // Duplicate profile id across vault namespace.
        let mut bad = payload();
        bad.state.alt_profiles.push(crate::store::AltProfileMeta {
            id: "p1".into(),
            name: "dup".into(),
            kind: "vless".into(),
            host: "example.com".into(),
            port: 443,
            summary: String::new(),
            config_hash: None,
            username: None,
            host_key_fingerprint: None,
        });
        assert!(validate_payload(&mut bad).is_err());
        // Foreign-domain cookie entry.
        let mut bad = payload();
        bad.vault_entries.insert(
            "cookie:a1".into(),
            r#"[{"name":"s","value":"x","domain":"google.com","path":"/"}]"#.into(),
        );
        assert!(validate_payload(&mut bad).is_err());
        // Unknown vault key.
        let mut bad = payload();
        bad.vault_entries.insert("surprise".into(), "x".into());
        assert!(validate_payload(&mut bad).is_err());
        // Soft settings sanitize; download dir never imports.
        let mut soft = payload();
        soft.state.download_dir = Some("C:\\Startup".into());
        soft.state.zoom = 99.0;
        soft.state.hotkey = "ctrl+alt+delete".into();
        soft.state
            .media_permissions
            .push(crate::media::MediaPermission {
                account_id: "a1".into(),
                host: "evil.example".into(),
                kind: "microphone".into(),
                decision: "allow".into(),
            });
        validate_payload(&mut soft).unwrap();
        assert!(soft.state.download_dir.is_none());
        assert_eq!(soft.state.zoom, 1.5);
        assert_eq!(soft.state.hotkey, "ctrl+alt+v");
        assert!(soft.state.media_permissions.is_empty());
        // A media "allow" is per-machine consent: a backup must not
        // pre-grant the microphone on the importing machine. A
        // "block" is safe to carry over.
        let mut soft = payload();
        for decision in ["allow", "block"] {
            soft.state
                .media_permissions
                .push(crate::media::MediaPermission {
                    account_id: "a1".into(),
                    host: "muse.ai".into(),
                    kind: "microphone".into(),
                    decision: decision.into(),
                });
        }
        validate_payload(&mut soft).unwrap();
        assert_eq!(soft.state.media_permissions.len(), 1);
        assert_eq!(soft.state.media_permissions[0].decision, "block");
        // Two accounts sharing one profile_id would share one
        // browser session; reject like duplicate account ids.
        let mut bad = payload();
        let mut twin = bad.state.accounts[0].clone();
        twin.id = "a2".into();
        bad.state.accounts.push(twin);
        assert!(validate_payload(&mut bad).is_err());
        // Same UUID in another spelling (braced/uppercase) is
        // still the same browser profile.
        let mut bad = payload();
        let mut twin = bad.state.accounts[0].clone();
        twin.id = "a2".into();
        twin.profile_id = "{11111111-1111-4111-8111-111111111111}".into();
        bad.state.accounts.push(twin);
        assert!(validate_payload(&mut bad).is_err());
        // The nil UUID is the shared all-zeroes profile: reject.
        let mut bad = payload();
        bad.state.accounts[0].profile_id = "00000000-0000-0000-0000-000000000000".into();
        assert!(validate_payload(&mut bad).is_err());
        // A lone variant spelling canonicalizes instead of
        // rejecting a legitimate backup.
        let mut soft = payload();
        soft.state.accounts[0].profile_id = "urn:uuid:11111111-1111-4111-8111-111111111111".into();
        validate_payload(&mut soft).unwrap();
        assert_eq!(
            soft.state.accounts[0].profile_id,
            "11111111-1111-4111-8111-111111111111"
        );
        // An unknown manual proxy type must not silently become
        // SOCKS5 at apply time.
        let mut bad = payload();
        bad.state.route = crate::route::RoutePref::Manual {
            proxy_type: "https".into(),
            host: "proxy.example".into(),
            port: 8080,
            username: String::new(),
        };
        assert!(validate_payload(&mut bad).is_err());
        // Missing active/selected fall back to real entries and a
        // bogus auto-lock interval resets. A route kind pointing at
        // the wrong profile kind must reject the backup: silently
        // landing on Direct would load pages on the real IP.
        let mut soft = payload();
        soft.state.active_account_id = None;
        soft.state.selected_profile_id = None;
        soft.state.auto_lock_minutes = 7;
        soft.state.alt_profiles.push(crate::store::AltProfileMeta {
            id: "alt1".into(),
            name: "ssh box".into(),
            kind: "ssh".into(),
            host: "example.com".into(),
            port: 22,
            summary: String::new(),
            config_hash: None,
            username: None,
            host_key_fingerprint: None,
        });
        soft.state.route = crate::route::RoutePref::Xray {
            profile_id: "alt1".into(),
        };
        assert!(validate_payload(&mut soft).is_err());
        soft.state.route = crate::route::RoutePref::Direct;
        validate_payload(&mut soft).unwrap();
        assert_eq!(soft.state.active_account_id.as_deref(), Some("a1"));
        assert_eq!(soft.state.selected_profile_id.as_deref(), Some("p1"));
        assert_eq!(soft.state.auto_lock_minutes, 0);
    }

    #[test]
    fn legacy_proxy_password_starting_with_brace_imports() {
        // A legacy bare password that happens to start with '{'
        // is not a damaged envelope: it imports as an unbound
        // legacy password (never sent, re-entry asked at apply).
        for legacy in ["{hunter2", "{\"not\":\"an envelope\"}", "  { spaced"] {
            let mut p = payload();
            p.vault_entries
                .insert(crate::store::MANUAL_PASSWORD_KEY.into(), legacy.into());
            validate_payload(&mut p)
                .unwrap_or_else(|e| panic!("legacy password {legacy:?} rejected: {e}"));
        }
        // A real envelope shape with damaged fields still rejects.
        let mut bad = payload();
        bad.vault_entries.insert(
            crate::store::MANUAL_PASSWORD_KEY.into(),
            r#"{"proxyType":"socks5","host":"","port":0,"username":"","password":"x"}"#.into(),
        );
        assert!(validate_payload(&mut bad).is_err());
        // A valid bound envelope imports.
        let mut good = payload();
        good.vault_entries.insert(
            crate::store::MANUAL_PASSWORD_KEY.into(),
            crate::store::ManualPasswordBinding::new(
                "socks5",
                "proxy.example",
                1080,
                "user",
                "hunter2",
            )
            .encode()
            .unwrap(),
        );
        validate_payload(&mut good).unwrap();
    }

    #[test]
    fn previous_route_rides_backup_but_dangling_memory_drops() {
        use crate::route::RoutePref;
        // Direct now, manual proxy remembered: both ride along so
        // turning no-VPN mode off after import restores the proxy.
        let mut p = payload();
        p.state.route = RoutePref::Direct;
        p.state.previous_non_direct_route = Some(RoutePref::Manual {
            proxy_type: "socks5".into(),
            host: "proxy.example".into(),
            port: 1080,
            username: "user".into(),
        });
        let text = encrypt_backup(&p, "correct horse battery").unwrap();
        let mut back = decrypt_backup(&text, "correct horse battery").unwrap();
        validate_payload(&mut back).unwrap();
        assert!(matches!(
            back.state.previous_non_direct_route,
            Some(RoutePref::Manual { .. })
        ));
        assert!(matches!(
            back.state.restorable_previous_route(),
            Some(RoutePref::Manual { .. })
        ));
        // Dangling alt memory (profile not in the backup): dropped,
        // import still succeeds, VPN fallback remains available.
        let mut dangling = payload();
        dangling.state.previous_non_direct_route = Some(RoutePref::Xray {
            profile_id: "gone".into(),
        });
        validate_payload(&mut dangling).unwrap();
        assert_eq!(dangling.state.previous_non_direct_route, None);
        assert_eq!(
            dangling.state.restorable_previous_route(),
            Some(RoutePref::Vpn)
        );
        // Crafted manual memory (unknown proxy type): dropped the
        // same way, never silently turned into SOCKS5.
        let mut crafted = payload();
        crafted.state.previous_non_direct_route = Some(RoutePref::Manual {
            proxy_type: "https".into(),
            host: "proxy.example".into(),
            port: 8080,
            username: String::new(),
        });
        validate_payload(&mut crafted).unwrap();
        assert_eq!(crafted.state.previous_non_direct_route, None);
        // Old backups without the field import with no memory.
        let mut old = payload();
        old.state.previous_non_direct_route = None;
        assert!(!serde_json::to_string(&old.state)
            .unwrap()
            .contains("previousNonDirectRoute"));
        let text = encrypt_backup(&old, "correct horse battery").unwrap();
        let mut back = decrypt_backup(&text, "correct horse battery").unwrap();
        validate_payload(&mut back).unwrap();
        assert_eq!(back.state.previous_non_direct_route, None);
    }

    #[test]
    fn folders_and_projects_roundtrip_and_validate() {
        let mut p = payload();
        p.state.folders.push(crate::organize::AccountFolder {
            id: "f1".into(),
            name: "Work".into(),
            collapsed: true,
        });
        p.state.accounts[0].folder_id = Some("f1".into());
        p.state.projects.push(crate::organize::Project {
            id: "p1".into(),
            name: "Launch".into(),
            collapsed: false,
            chats: vec![crate::organize::SavedChat {
                id: "c1".into(),
                title: "Plan".into(),
                url: "https://muse.ai/chat/abc".into(),
                account_id: "a1".into(),
                tags: vec!["penting".into()],
                status: "running".into(),
            }],
            decisions: vec![crate::organize::DecisionNote {
                id: "d1".into(),
                text: "Pakai harga X.".into(),
                created_at: 100,
                updated_at: 100,
            }],
        });
        let text = encrypt_backup(&p, "correct horse battery").unwrap();
        let mut back = decrypt_backup(&text, "correct horse battery").unwrap();
        validate_payload(&mut back).unwrap();
        assert_eq!(back.state.folders[0].name, "Work");
        assert!(back.state.folders[0].collapsed);
        assert_eq!(back.state.accounts[0].folder_id.as_deref(), Some("f1"));
        assert_eq!(back.state.projects[0].chats[0].title, "Plan");
        // Labels, manual status, and decision notes ride along.
        assert_eq!(back.state.projects[0].chats[0].tags, ["penting"]);
        assert_eq!(back.state.projects[0].chats[0].status, "running");
        assert_eq!(back.state.projects[0].decisions[0].text, "Pakai harga X.");
        // An invented status rejects the whole backup.
        let mut crafted = back.clone();
        crafted.state.projects[0].chats[0].status = "paused-ish".into();
        assert!(validate_payload(&mut crafted).is_err());
        // A crafted non-muse.ai saved chat rejects the backup.
        back.state.projects[0].chats[0].url = "https://evil.example/".into();
        assert!(validate_payload(&mut back).is_err());
        // A chat whose account is missing stays, marked gone.
        let mut orphan = payload();
        orphan.state.projects.push(crate::organize::Project {
            id: "p1".into(),
            name: "Launch".into(),
            collapsed: false,
            chats: vec![crate::organize::SavedChat {
                id: "c1".into(),
                title: "Plan".into(),
                url: "https://muse.ai/chat/abc".into(),
                account_id: "gone".into(),
                tags: Vec::new(),
                status: String::new(),
            }],
            decisions: Vec::new(),
        });
        validate_payload(&mut orphan).unwrap();
        assert_eq!(orphan.state.projects[0].chats[0].account_id, "");
    }

    #[test]
    fn wrong_password_and_corrupt_file_fail_cleanly() {
        let text = encrypt_backup(&payload(), "correct horse battery").unwrap();
        let err = decrypt_backup(&text, "wrong password").unwrap_err();
        assert!(err.contains("password is wrong"));
        assert!(decrypt_backup("not json", "whatever123").is_err());
        assert!(decrypt_backup("{\"magic\":\"other\"}", "whatever123").is_err());
        // Tampered ciphertext must not decrypt.
        let tampered = text.replacen("ciphertext\": \"", "ciphertext\": \"AAAA", 1);
        assert!(decrypt_backup(&tampered, "correct horse battery").is_err());
        assert!(encrypt_backup(&payload(), "short").is_err());
    }
}
