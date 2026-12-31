//! Persistent state and the encrypted profile vault.
//!
//! `state.json` holds accounts, VPN profile metadata, and preferences —
//! never secrets. `vault.json` holds imported `.conf` texts and the manual
//! proxy password, encrypted with AES-256-GCM using a random key kept in
//! the OS keychain (Windows Credential Manager / macOS Keychain / Linux
//! Secret Service, via the `keyring` crate's platform store features —
//! without those features keyring silently uses an in-memory mock and
//! the key dies with the process; that was the v0.1.4 field bug). If no
//! keychain is available, entries fall back to plaintext with a loud
//! flag the UI shows as a warning; the file permissions are still
//! restricted on Unix.
//!
//! Each vault entry carries its own encoding prefix (`enc1:` /
//! `plain1:`), so a keychain that appears or disappears between runs
//! can never flip the interpretation of unrelated entries. Unprefixed
//! entries are legacy (v0.1.4 and earlier) and follow the file-level
//! `encrypted` flag. An entry that cannot be decrypted is reported as
//! needing re-import instead of failing the route forever.
//!
//! Writes are atomic (tmp file + rename). A corrupt file is backed up to
//! `*.corrupt-<timestamp>` and the app starts from defaults instead of
//! crashing.

use crate::autoapprove::{AutoApproveConfig, LogEntry as AutoApproveLogEntry};
use crate::isolation::IsolationSettings;
use crate::media::MediaPermission;
use crate::organize::{AccountFolder, Project};
use crate::route::RoutePref;
use crate::video_ledger::VideoLedger;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    /// UUID bytes identify the isolated browser profile
    /// (WebView2 named profile / WKWebsiteDataStore / Linux data dir).
    pub profile_id: String,
    pub last_url: Option<String>,
    /// Optional sign-in e-mail for autofill on the muse.ai login
    /// screen (e-mail field only; a Muse password is never stored).
    /// Absent in state written by v0.1.7 and earlier.
    #[serde(default)]
    pub email: Option<String>,
    /// Whether the stored e-mail may be autofilled. Deleting the
    /// e-mail removes it entirely; this switch only pauses filling.
    #[serde(default = "default_true")]
    pub email_autofill: bool,
    /// Last time this account was opened/switched to (unix secs).
    /// Shown as "last active"; Muse Deck has no stable, supported
    /// source for per-account quota/credits, so it never invents
    /// such numbers — session status + last active is the honest
    /// signal it can offer.
    #[serde(default)]
    pub last_active_at: Option<u64>,
    /// Sleeping accounts have no webview: memory is freed, the
    /// isolated profile (login session) stays on disk, and one
    /// click wakes the account through the same route/isolation.
    /// Persisted so a restart does not wake everything at once.
    #[serde(default)]
    pub sleeping: bool,
    /// Pinned accounts stay at the top of the sidebar (the shell
    /// orders pinned first; the stored order itself is untouched).
    /// Absent in older state files: unpinned.
    #[serde(default)]
    pub pinned: bool,
    /// Auto-approve for muse.ai approval cards. On by default
    /// in approve-ALL mode (DWYOR); absent in older state files
    /// = the ALL default, and a stored enabled=false from
    /// before the migration marker migrates ON once on load
    /// (see `autoapprove.rs`).
    #[serde(default)]
    pub auto_approve: AutoApproveConfig,
    /// Folder this account is grouped under, or None for the
    /// ungrouped list. Deleting the folder clears this; the
    /// account itself is never deleted with its folder.
    #[serde(default)]
    pub folder_id: Option<String>,
    /// Last usage read off this account's own Muse Usage screen
    /// (weekly percent used + additional/referral millions left).
    /// Persisted: sleeping or restarting must not make the token
    /// line vanish. Null until that screen has been seen; never
    /// estimated.
    #[serde(default)]
    pub weekly_used_pct: Option<u8>,
    #[serde(default)]
    pub additional_millions: Option<u64>,
}

/// Metadata for an optional alternative-route profile (VLESS/VMess
/// link or SSH tunnel). The secret half (link text, password, private
/// key) lives in the encrypted vault under the same id; this struct
/// is safe to show in the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AltProfileMeta {
    pub id: String,
    pub name: String,
    /// "vless" | "vmess" | "ssh"
    pub kind: String,
    pub host: String,
    pub port: u16,
    /// Non-secret one-liner, e.g. "VLESS · WebSocket + TLS" or
    /// "SSH · user@vps.example.com".
    pub summary: String,
    /// Hash of the stored secret, for duplicate detection.
    #[serde(default)]
    pub config_hash: Option<String>,
    /// SSH only: login username (not a secret).
    #[serde(default)]
    pub username: Option<String>,
    /// SSH only: trusted host-key fingerprint (TOFU). None until the
    /// first successful connection records it.
    #[serde(default)]
    pub host_key_fingerprint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VpnProfileMeta {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub endpoint_host: String,
    pub endpoint_port: u16,
    /// Hash of the imported config text, for duplicate detection.
    /// Absent in state written by v0.1.3 and earlier.
    #[serde(default)]
    pub config_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    pub accounts: Vec<Account>,
    pub active_account_id: Option<String>,
    pub profiles: Vec<VpnProfileMeta>,
    pub selected_profile_id: Option<String>,
    pub route: RoutePref,
    /// Last non-direct route, remembered so turning "no VPN/proxy
    /// mode" off (Accounts panel) restores exactly what was in use
    /// before Direct — VPN, manual proxy, Xray or SSH — across
    /// restarts. Absent in older state files/backups: the restore
    /// then falls back to the VPN when a profile exists. Never a
    /// secret: a manual entry carries host/port/username only, the
    /// password stays in the vault like the live route's does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_non_direct_route: Option<RoutePref>,
    pub theme: String, // "auto" | "light" | "dark"
    /// Privacy isolation (timezone/language/geolocation/WebRTC).
    /// Absent in older state files: defaults apply.
    #[serde(default)]
    pub isolation: IsolationSettings,
    /// Account page zoom factor (0.5..=1.5).
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    /// Check GitHub Releases for a newer version on startup.
    #[serde(default = "default_true")]
    pub check_updates: bool,
    /// Close button hides to tray instead of quitting, keeping
    /// auto-approve/agents running (opt-in; default off so
    /// closing the window behaves as expected and nobody pays
    /// the RAM/battery cost unasked).
    #[serde(default)]
    pub close_to_tray: bool,
    /// Global hotkey that toggles the VPN: "ctrl+alt+v" |
    /// "ctrl+shift+v" | "alt+v" | "off".
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    /// Optional app lock (off by default). Only the Argon2id PHC
    /// hash is stored, never the password.
    #[serde(default)]
    pub lock_enabled: bool,
    #[serde(default)]
    pub lock_hash: Option<String>,
    /// Auto-lock after this many idle minutes; 0 = never.
    #[serde(default)]
    pub auto_lock_minutes: u32,
    /// Stored microphone/camera decisions per account+host+kind
    /// ("allow" | "block"). Absent in older state files.
    #[serde(default)]
    pub media_permissions: Vec<MediaPermission>,
    /// App UI language: "en" | "id". None = never chosen (the shell
    /// follows the system language until the user picks). This is
    /// only the app's own interface language, unrelated to the
    /// privacy-isolation language account pages see.
    #[serde(default)]
    pub ui_language: Option<String>,
    /// Onboarding tour finished or skipped. The tour only auto-runs
    /// on a fresh install; afterwards it is menu-only.
    #[serde(default)]
    pub tour_done: bool,
    /// Version whose "What's new" tour the user already dismissed
    /// (e.g. "0.4.0"). None in state files from before the feature:
    /// an existing user updating sees the tour once, then this is
    /// set and it never shows again for that version.
    #[serde(default)]
    pub whats_new_seen_version: Option<String>,
    /// First-run onboarding (language picker -> tour) state.
    /// `Some(false)` only on a fresh install that has not finished
    /// onboarding; `None` in state files written before v0.1.7 means
    /// an existing user, who must never be forced through it.
    #[serde(default)]
    pub onboarded: Option<bool>,
    /// Optional alternative-route profiles (VLESS/VMess/SSH). The
    /// default route stays WireGuard; these only exist when the user
    /// adds them under "Other route options".
    #[serde(default)]
    pub alt_profiles: Vec<AltProfileMeta>,
    /// Update version the user chose to skip ("Skip this version").
    /// A newer release than this is offered again; a manual check
    /// always shows the result.
    #[serde(default)]
    pub skipped_update_version: Option<String>,
    /// Custom download folder; None = the OS Downloads folder.
    #[serde(default)]
    pub download_dir: Option<String>,
    /// System notifications for app events (route drop/reconnect,
    /// update available, download finished). Never chat content.
    #[serde(default = "default_true")]
    pub notifications_enabled: bool,
    /// Short sound with those notifications (on by default; an
    /// explicit choice in an existing state file always wins).
    #[serde(default = "default_true")]
    pub notification_sound: bool,
    /// Wide-window sidebar column shown (the ☰ toggle). Narrow
    /// windows always start with the drawer closed regardless; this
    /// preference is what a wide window returns to.
    #[serde(default = "default_true")]
    pub sidebar_open: bool,
    /// Recent app events, oldest first, capped at ACTIVITY_CAP.
    /// Details are machine labels only (route kind, profile kind,
    /// update version, file extension) — never account names,
    /// e-mails, file names/paths, hosts, IPs, or chat content.
    #[serde(default)]
    pub activity: Vec<ActivityEntry>,
    /// Auto-approve click log, oldest first, capped. Unlike the
    /// activity log this one carries the card summary the user
    /// asked to be able to review; it never leaves the device.
    #[serde(default)]
    pub auto_approve_log: Vec<AutoApproveLogEntry>,
    /// Account folders (sidebar groups), in display order.
    /// Absent in older state files: no folders.
    #[serde(default)]
    pub folders: Vec<AccountFolder>,
    /// Projects with saved side chats, in display order.
    #[serde(default)]
    pub projects: Vec<Project>,
    /// Video ledger per account id: clips recorded in Deck
    /// (auto + manual corrections), block marker, optional
    /// user threshold. Never a remaining-quota number — none
    /// exists to read. Absent in older state files/backups.
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        deserialize_with = "crate::video_ledger::deserialize_ledgers"
    )]
    pub video_ledgers: BTreeMap<String, VideoLedger>,
}

/// One activity-log entry. `ts` is unix seconds; `account_id` is
/// the account the event belongs to (kept after deletion so the
/// log stays truthful) or None for app-wide events.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEntry {
    pub ts: u64,
    pub kind: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub detail: String,
}

pub const ACTIVITY_CAP: usize = 200;

/// The only activity kinds that may be recorded or loaded. A
/// whitelist keeps hand-edited/backup state from smuggling
/// arbitrary strings into the shell's activity view.
pub const ACTIVITY_KINDS: &[&str] = &[
    "account-added",
    "account-deleted",
    "account-sleep",
    "account-wake",
    "route-change",
    "profile-import",
    "update-found",
    "download-done",
];

impl State {
    /// Record a desired route and keep the remembered previous
    /// non-direct route current, whatever panel/command asked for
    /// the change: picking a non-direct route remembers it, going
    /// Direct remembers what was left, and re-applying Direct (or
    /// a restart restoring it) keeps the memory intact. This is
    /// the single transition every route request passes through,
    /// so the Accounts-panel toggle always derives from the same
    /// truth as the Internet route panel.
    pub fn apply_route_preference(&mut self, pref: RoutePref) {
        if !pref.is_direct() {
            self.previous_non_direct_route = Some(pref.clone());
        } else if !self.route.is_direct() {
            self.previous_non_direct_route = Some(self.route.clone());
        }
        self.route = pref;
    }

    fn alt_kind(&self, profile_id: &str) -> Option<&str> {
        self.alt_profiles
            .iter()
            .find(|profile| profile.id == profile_id)
            .map(|profile| profile.kind.as_str())
    }

    /// Drop a remembered previous route that no longer points at
    /// anything real (deleted profile, hand-edited state, backup
    /// from another machine). The live route is deliberately not
    /// touched: a missing profile there must fail closed, never
    /// fall to Direct.
    pub fn sanitize_previous_route(&mut self) {
        self.previous_non_direct_route = crate::route::sanitized_previous_route(
            self.previous_non_direct_route.as_ref(),
            !self.profiles.is_empty(),
            |id| self.alt_kind(id),
        );
    }

    /// What turning "no VPN/proxy mode" off restores right now:
    /// the remembered route, else the VPN when a profile exists,
    /// else None (stay Direct, tell the user).
    pub fn restorable_previous_route(&self) -> Option<RoutePref> {
        crate::route::restorable_previous_route(
            self.previous_non_direct_route.as_ref(),
            !self.profiles.is_empty(),
            |id| self.alt_kind(id),
        )
    }

    /// Whether turning the mode off would restore a remembered
    /// previous route specifically — as opposed to the VPN-profile
    /// fallback in `restorable_previous_route`, which connects the
    /// selected profile without restoring anything. The shell
    /// words the two cases differently, so it needs them apart.
    pub fn has_restorable_previous_route(&self) -> bool {
        crate::route::sanitized_previous_route(
            self.previous_non_direct_route.as_ref(),
            !self.profiles.is_empty(),
            |id| self.alt_kind(id),
        )
        .is_some()
    }

    /// Whether turning the mode off would fall back to connecting
    /// the selected VPN profile because no previous route is
    /// remembered (kept deliberately: it is what users expect
    /// from the switch, as long as the copy says so).
    pub fn no_vpn_off_falls_back_to_vpn(&self) -> bool {
        !self.has_restorable_previous_route() && self.restorable_previous_route().is_some()
    }

    /// An alternative-route profile was deleted: a remembered
    /// route pointing at it must not be restored later.
    pub fn forget_deleted_alt_profile(&mut self, profile_id: &str) {
        if self
            .previous_non_direct_route
            .as_ref()
            .and_then(|route| route.alt_profile_id())
            == Some(profile_id)
        {
            self.previous_non_direct_route = None;
        }
    }

    /// The last VPN profile was deleted: a remembered VPN route
    /// has nothing left to restore through.
    pub fn forget_deleted_vpn_profiles(&mut self) {
        if self.profiles.is_empty()
            && matches!(self.previous_non_direct_route, Some(RoutePref::Vpn))
        {
            self.previous_non_direct_route = None;
        }
    }

    pub fn set_account_pinned(&mut self, account_id: &str, pinned: bool) -> Result<(), String> {
        let Some(account) = self.accounts.iter_mut().find(|a| a.id == account_id) else {
            return Err("That account no longer exists.".to_string());
        };
        account.pinned = pinned;
        Ok(())
    }

    /// Repair folder/project data + references (load, backup,
    /// undo-restore). See organize::sanitize.
    pub fn sanitize_organize(&mut self) {
        let account_ids: std::collections::HashSet<String> =
            self.accounts.iter().map(|a| a.id.clone()).collect();
        let mut membership: Vec<(String, Option<String>)> = self
            .accounts
            .iter()
            .map(|a| (a.id.clone(), a.folder_id.clone()))
            .collect();
        crate::organize::sanitize(
            &mut self.folders,
            &mut self.projects,
            &account_ids,
            &mut membership,
        );
        for (account, (_, folder_id)) in self.accounts.iter_mut().zip(membership) {
            account.folder_id = folder_id;
        }
    }

    /// An account is gone: clear every organize reference to it.
    /// Saved chats stay (marked account-gone) so the user can fix
    /// or delete them; nothing keeps pointing at a dead id.
    pub fn forget_account_references(&mut self, account_id: &str) {
        for project in &mut self.projects {
            for chat in &mut project.chats {
                if chat.account_id == account_id {
                    chat.account_id = String::new();
                }
            }
        }
    }

    /// Append one event, dropping the oldest beyond the cap.
    /// Returns false (and records nothing) for a kind outside the
    /// whitelist. Detail is truncated and stripped of control
    /// characters as a backstop; callers only pass machine labels.
    pub fn record_activity(
        &mut self,
        kind: &str,
        account_id: Option<&str>,
        detail: &str,
        ts: u64,
    ) -> bool {
        if !ACTIVITY_KINDS.contains(&kind) {
            return false;
        }
        self.activity.push(ActivityEntry {
            ts,
            kind: kind.to_string(),
            account_id: account_id.map(str::to_string),
            detail: sanitize_activity_detail(detail),
        });
        self.trim_activity();
        true
    }

    /// Repair activity loaded from disk or a backup: known kinds
    /// only, clean details, newest ACTIVITY_CAP entries kept.
    pub fn sanitize_activity(&mut self) {
        self.activity
            .retain(|entry| ACTIVITY_KINDS.contains(&entry.kind.as_str()));
        for entry in &mut self.activity {
            entry.detail = sanitize_activity_detail(&entry.detail);
        }
        self.trim_activity();
    }

    /// Repair video ledgers from disk or a backup: unknown
    /// account ids dropped, each ledger strictly sanitized,
    /// empty ledgers removed so the row line stays hidden.
    pub fn sanitize_video_ledgers(&mut self, now: u64) {
        let account_ids: std::collections::HashSet<&str> =
            self.accounts.iter().map(|a| a.id.as_str()).collect();
        self.video_ledgers
            .retain(|id, _| account_ids.contains(id.as_str()));
        for ledger in self.video_ledgers.values_mut() {
            *ledger = std::mem::take(ledger).sanitized(now);
        }
        self.video_ledgers.retain(|_, ledger| !ledger.is_empty());
    }

    fn trim_activity(&mut self) {
        if self.activity.len() > ACTIVITY_CAP {
            let excess = self.activity.len() - ACTIVITY_CAP;
            self.activity.drain(..excess);
        }
    }
}

fn sanitize_activity_detail(detail: &str) -> String {
    detail
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect()
}

fn default_true() -> bool {
    true
}

fn default_hotkey() -> String {
    "ctrl+alt+v".to_string()
}

fn default_zoom() -> f64 {
    1.0
}

impl Default for State {
    fn default() -> Self {
        State {
            accounts: Vec::new(),
            active_account_id: None,
            profiles: Vec::new(),
            selected_profile_id: None,
            route: RoutePref::Direct,
            previous_non_direct_route: None,
            theme: "auto".to_string(),
            isolation: IsolationSettings::default(),
            zoom: 1.0,
            check_updates: true,
            close_to_tray: false,
            hotkey: default_hotkey(),
            lock_enabled: false,
            lock_hash: None,
            auto_lock_minutes: 0,
            media_permissions: Vec::new(),
            ui_language: None,
            tour_done: false,
            whats_new_seen_version: None,
            onboarded: None,
            alt_profiles: Vec::new(),
            skipped_update_version: None,
            download_dir: None,
            notifications_enabled: true,
            notification_sound: true,
            sidebar_open: true,
            activity: Vec::new(),
            auto_approve_log: Vec::new(),
            folders: Vec::new(),
            projects: Vec::new(),
            video_ledgers: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct VaultFile {
    version: u32,
    /// Legacy flag: whether *unprefixed* entries (written by v0.1.4
    /// and earlier) are encrypted. New entries carry their own
    /// `enc1:` / `plain1:` prefix and ignore this flag.
    encrypted: bool,
    /// profile id -> sealed conf text; plus "__manual_proxy_password".
    entries: BTreeMap<String, String>,
}

/// One safe path component for an account id. Ids are UUIDs the app
/// generated, but state can also arrive via backup import: an id
/// like "../../Documents" must never turn delete/clear-profile
/// into a recursive delete outside the profiles folder. Unsafe ids
/// map to a stable hashed folder instead.
pub fn safe_id_component(id: &str) -> String {
    if !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        id.to_string()
    } else {
        // FNV-1a, same as the config-hash helper: naming only.
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in id.bytes() {
            hash ^= byte as u64;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        format!("invalid-{hash:016x}")
    }
}

const ENC_PREFIX: &str = "enc1:";
const PLAIN_PREFIX: &str = "plain1:";

/// Health of one vault entry, for recovery UX. `Undecryptable` means
/// the entry exists but the current key cannot open it (the v0.1.4
/// mock-keychain bug, a changed keychain, or corruption): the only
/// honest fix is re-importing that profile once.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultEntryStatus {
    Missing,
    Ok,
    Undecryptable,
}

pub const MANUAL_PASSWORD_KEY: &str = "__manual_proxy_password";

/// The manual-proxy password is bound to the exact proxy it was
/// entered for (type + host + port + username). It used to be a
/// bare vault string sent to whatever host the form later named:
/// changing the host and leaving the password field empty
/// ("keep the saved one") handed the old proxy's password to a
/// different server. Stored as a JSON envelope in the vault;
/// a legacy bare string is unbound and must be re-entered (or
/// migrated once at startup to the then-current manual route).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualPasswordBinding {
    pub proxy_type: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

fn normalize_proxy_host(host: &str) -> String {
    host.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

impl ManualPasswordBinding {
    pub fn new(proxy_type: &str, host: &str, port: u16, username: &str, password: &str) -> Self {
        ManualPasswordBinding {
            proxy_type: proxy_type.trim().to_ascii_lowercase(),
            host: normalize_proxy_host(host),
            port,
            username: username.trim().to_string(),
            password: password.to_string(),
        }
    }

    pub fn matches(&self, proxy_type: &str, host: &str, port: u16, username: &str) -> bool {
        self.proxy_type == proxy_type.trim().to_ascii_lowercase()
            && self.host == normalize_proxy_host(host)
            && self.port == port
            && self.username == username.trim()
    }

    pub fn encode(&self) -> Result<String, String> {
        serde_json::to_string(self).map_err(|e| e.to_string())
    }

    /// Decode a stored vault value. `None` = legacy bare
    /// password (unbound) or damaged envelope: either way it
    /// must never be sent to a proxy.
    pub fn decode(stored: &str) -> Option<Self> {
        let binding: ManualPasswordBinding = serde_json::from_str(stored).ok()?;
        if binding.password.is_empty()
            || binding.host.is_empty()
            || binding.port == 0
            || !matches!(binding.proxy_type.as_str(), "socks5" | "http")
        {
            return None;
        }
        Some(binding)
    }
}

/// Whether a stored value has the shape of a binding envelope
/// (a JSON object carrying the envelope fields), as opposed to
/// a legacy bare password that merely starts with '{'. Backup
/// import rejects a damaged envelope but must accept the
/// legacy password (unbound, never sent).
pub fn manual_password_looks_like_envelope(stored: &str) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(stored.trim()) else {
        return false;
    };
    let Some(object) = value.as_object() else {
        return false;
    };
    ["proxyType", "host", "password"]
        .iter()
        .all(|key| object.contains_key(*key))
}

/// The password to send to this exact proxy, if the saved one
/// is bound to it. `Err` = a saved password exists but belongs
/// to a different proxy (or is a legacy unbound one): the
/// caller must fail closed and ask for re-entry/deletion
/// instead of sending it to the wrong server.
pub fn manual_password_for(
    stored: Option<&str>,
    proxy_type: &str,
    host: &str,
    port: u16,
    username: &str,
    lang: &str,
) -> Result<String, String> {
    let Some(stored) = stored else {
        return Ok(String::new());
    };
    match ManualPasswordBinding::decode(stored) {
        Some(binding) if binding.matches(proxy_type, host, port, username) => Ok(binding.password),
        _ => Err(if lang == "id" {
            "Password proxy yang tersimpan untuk pengaturan proxy lain, jadi tidak dikirim. Ketik password untuk proxy ini lalu terapkan, atau hapus password tersimpan."
                .to_string()
        } else {
            "The saved proxy password belongs to a different proxy setting, so it was not sent. Enter the password for this proxy and apply, or delete the saved password."
                .to_string()
        }),
    }
}
const KEYRING_SERVICE: &str = "muse-deck";
const KEYRING_USER: &str = "vault-key";

/// Live best-effort session values whose write failed: the
/// desired route, the activity log, and per-account last URLs.
/// They stay truthful in memory (see `save_state_best_effort`),
/// so a strict save's rollback must re-apply them instead of
/// wiping the live session back to the last persisted snapshot.
/// Captured on each failed best-effort write, cleared by any
/// successful state write (which persists them too).
#[derive(Debug, Clone)]
struct LiveBestEffort {
    route: RoutePref,
    previous_non_direct_route: Option<RoutePref>,
    activity: Vec<ActivityEntry>,
    last_urls: BTreeMap<String, Option<String>>,
}

impl LiveBestEffort {
    fn capture(state: &State) -> Self {
        LiveBestEffort {
            route: state.route.clone(),
            previous_non_direct_route: state.previous_non_direct_route.clone(),
            activity: state.activity.clone(),
            last_urls: state
                .accounts
                .iter()
                .map(|a| (a.id.clone(), a.last_url.clone()))
                .collect(),
        }
    }

    /// Re-apply onto a rolled-back state, field by field, only
    /// where the pre-rollback live value still equals the
    /// captured one: a strict caller that itself changed the
    /// route/activity/last_url since the capture keeps its
    /// rollback, untouched fields keep their live value.
    fn reapply(&self, live_before_rollback: &State, rolled_back: &mut State) {
        if live_before_rollback.route == self.route {
            rolled_back.route = self.route.clone();
        }
        if live_before_rollback.previous_non_direct_route == self.previous_non_direct_route {
            rolled_back.previous_non_direct_route = self.previous_non_direct_route.clone();
        }
        if live_before_rollback.activity == self.activity {
            rolled_back.activity = self.activity.clone();
        }
        for account in &mut rolled_back.accounts {
            if let Some(captured) = self.last_urls.get(&account.id) {
                let live = live_before_rollback
                    .accounts
                    .iter()
                    .find(|a| a.id == account.id)
                    .map(|a| &a.last_url);
                if live == Some(captured) {
                    account.last_url = captured.clone();
                }
            }
        }
    }
}

pub struct Store {
    dir: PathBuf,
    pub state: State,
    /// The state as last successfully written to disk (or loaded
    /// from it). `save_state` rolls `state` back to this on a
    /// write failure, so a change the caller was told failed can
    /// never ride along on a later unrelated save.
    last_persisted_state: State,
    live_best_effort: Option<LiveBestEffort>,
    /// True when no state.json existed at load: a fresh install,
    /// the only case that gets the language picker + tour.
    pub fresh_install: bool,
    vault: VaultFile,
    vault_key: Option<[u8; 32]>,
    /// Cached vault_entry_status per key, keyed by a SHA-256
    /// fingerprint of the stored entry (see vault_entry_status).
    /// Interior mutability because status is read through &self
    /// on every snapshot; the Store itself sits behind a Mutex.
    vault_status_cache: std::sync::Mutex<BTreeMap<String, ([u8; 32], VaultEntryStatus)>>,
    pub warnings: Vec<String>,
}

fn atomic_write(path: &Path, contents: &str) -> std::io::Result<()> {
    use std::io::Write;
    // Unique tmp name + create_new: the old fixed "<name>.tmp" was
    // a predictable path a pre-planted symlink could redirect
    // (vault contents included), and write-then-chmod left a window
    // with default permissions. fsync before rename so a crash
    // cannot leave a renamed-but-empty state/vault file.
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let stem = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "state".to_string());
    let mut tmp = None;
    let mut file = None;
    for _ in 0..16 {
        let candidate = dir.join(format!(".{stem}.{}.tmp", uuid::Uuid::new_v4().simple()));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&candidate) {
            Ok(opened) => {
                tmp = Some(candidate);
                file = Some(opened);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    let (Some(tmp), Some(mut file)) = (tmp, file) else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "could not create a temporary file",
        ));
    };
    let write_result = file
        .write_all(contents.as_bytes())
        .and_then(|()| file.sync_all());
    drop(file);
    if let Err(e) = write_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    match std::fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(first) => {
            // Some Windows/filesystem combinations refuse to rename
            // over an existing file. Move the destination aside
            // (never delete it first), retry, and restore it if
            // the retry fails: deleting first left no state/vault
            // file at all when the second rename also failed.
            if path.is_file() {
                let backup = dir.join(format!(".{stem}.{}.bak", uuid::Uuid::new_v4().simple()));
                if std::fs::rename(path, &backup).is_err() {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(first);
                }
                match std::fs::rename(&tmp, path) {
                    Ok(()) => {
                        let _ = std::fs::remove_file(&backup);
                        Ok(())
                    }
                    Err(second) => {
                        let _ = std::fs::remove_file(&tmp);
                        // Roll the original back into place.
                        let _ = std::fs::rename(&backup, path);
                        Err(second)
                    }
                }
            } else {
                let _ = std::fs::remove_file(&tmp);
                Err(first)
            }
        }
    }
}

fn backup_corrupt(path: &Path) {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let backup = path.with_extension(format!("corrupt-{ts}"));
    let _ = std::fs::rename(path, backup);
}

fn load_json<T: serde::de::DeserializeOwned + Default>(
    path: &Path,
    warnings: &mut Vec<String>,
) -> T {
    match std::fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<T>(&text) {
            Ok(value) => value,
            Err(_) => {
                backup_corrupt(path);
                warnings.push(format!(
                    "{} was corrupt and has been backed up; starting from defaults.",
                    path.file_name().unwrap_or_default().to_string_lossy()
                ));
                T::default()
            }
        },
        // A missing file is a fresh install. Any other read error must
        // be loud: silently starting from defaults would let the next
        // save overwrite the user's real profiles/accounts.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => T::default(),
        Err(e) => {
            // Move the unreadable file aside too: starting from
            // defaults means the next save would otherwise overwrite
            // the user's real data in place, warning notwithstanding.
            backup_corrupt(path);
            warnings.push(format!(
                "{} could not be read ({e}); it was backed up and the app is starting from defaults.",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
            T::default()
        }
    }
}

/// Where the vault key lives between runs. The real implementation is
/// the OS keychain; tests use a persistent fake to prove restart
/// behaviour without touching the developer's keychain.
pub trait VaultKeyStore {
    /// Ok(Some) = stored key, Ok(None) = no entry yet,
    /// Err = store unavailable (locked, no Secret Service, ...).
    fn get(&self) -> Result<Option<String>, String>;
    fn set(&self, value: &str) -> Result<(), String>;
}

struct OsKeychain;

impl VaultKeyStore for OsKeychain {
    fn get(&self) -> Result<Option<String>, String> {
        let entry =
            keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(encoded) => Ok(Some(encoded)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn set(&self, value: &str) -> Result<(), String> {
        let entry =
            keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())?;
        entry.set_password(value).map_err(|e| e.to_string())
    }
}

fn decode_key(encoded: &str) -> Option<[u8; 32]> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .ok()?;
    bytes.try_into().ok()
}

/// Get or create the vault key in the key store.
/// Returns None when no keychain is available (caller falls back loudly).
///
/// A stored value that is not a valid key is replaced: nothing could
/// ever be decrypted with it, and keeping it would wedge every future
/// import. A store that errors (locked keychain, no Secret Service)
/// is *not* overwritten — the real key may still be in there.
fn load_vault_key_from(store: &dyn VaultKeyStore) -> Option<[u8; 32]> {
    match store.get() {
        Ok(Some(encoded)) => {
            if let Some(key) = decode_key(&encoded) {
                return Some(key);
            }
            create_vault_key(store)
        }
        Ok(None) => create_vault_key(store),
        Err(_) => None,
    }
}

fn create_vault_key(store: &dyn VaultKeyStore) -> Option<[u8; 32]> {
    let mut key = [0u8; 32];
    rand::fill(&mut key);
    let encoded = base64::engine::general_purpose::STANDARD.encode(key);
    store.set(&encoded).ok()?;
    // Read back: a store that accepts the write but cannot return the
    // same value would silently orphan everything sealed with this
    // key on the next restart. Treat that as "no keychain".
    match store.get() {
        Ok(Some(read_back)) if decode_key(&read_back) == Some(key) => Some(key),
        _ => None,
    }
}

fn seal(key: &[u8; 32], plaintext: &str) -> Result<String, String> {
    use aes_gcm::aead::{Aead, KeyInit};
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    let mut nonce = [0u8; 12];
    rand::fill(&mut nonce);
    let ciphertext = cipher
        .encrypt(aes_gcm::Nonce::from_slice(&nonce), plaintext.as_bytes())
        .map_err(|_| "Encryption failed.".to_string())?;
    let mut blob = nonce.to_vec();
    blob.extend_from_slice(&ciphertext);
    Ok(base64::engine::general_purpose::STANDARD.encode(blob))
}

fn unseal_bytes(key: &[u8; 32], encoded: &str) -> Result<Vec<u8>, String> {
    use aes_gcm::aead::{Aead, KeyInit};
    let blob = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "Stored profile is corrupt.".to_string())?;
    if blob.len() <= 12 {
        return Err("Stored profile is corrupt.".to_string());
    }
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(key).map_err(|e| e.to_string())?;
    cipher
        .decrypt(aes_gcm::Nonce::from_slice(&blob[..12]), &blob[12..])
        .map_err(|_| "Could not decrypt the stored profile (keychain key changed?).".to_string())
}

fn unseal(key: &[u8; 32], encoded: &str) -> Result<String, String> {
    String::from_utf8(unseal_bytes(key, encoded)?)
        .map_err(|_| "Stored profile is corrupt.".to_string())
}

impl Store {
    pub fn load(dir: PathBuf) -> Store {
        Store::load_with_key_store(dir, &OsKeychain)
    }

    pub fn load_with_key_store(dir: PathBuf, key_store: &dyn VaultKeyStore) -> Store {
        let _ = std::fs::create_dir_all(&dir);
        let mut warnings = Vec::new();
        let fresh_install = !dir.join("state.json").exists();
        let mut state: State = load_json(&dir.join("state.json"), &mut warnings);
        if fresh_install && state.onboarded.is_none() {
            // Persisted with the first save, so killing the app
            // mid-picker still resumes onboarding next launch.
            state.onboarded = Some(false);
        }
        let vault: VaultFile = load_json(&dir.join("vault.json"), &mut warnings);
        let vault_key = load_vault_key_from(key_store);
        if vault_key.is_none() {
            warnings.push(
                "OS keychain is unavailable on this device. VPN configs are stored unencrypted in the app data folder (file permissions restricted). Keep that folder private."
                    .to_string(),
            );
        }
        let last_persisted_state = state.clone();
        let mut store = Store {
            dir,
            state,
            last_persisted_state,
            live_best_effort: None,
            fresh_install,
            vault,
            vault_key,
            vault_status_cache: std::sync::Mutex::new(BTreeMap::new()),
            warnings,
        };
        // A keychain that is available now must not leave entries
        // sealed as plaintext by an earlier keychain-less run (or
        // a legacy unprefixed file) sitting readable on disk
        // forever: re-seal them on load.
        if let Err(e) = store.migrate_plaintext_vault_entries() {
            store.warnings.push(format!(
                "Stored VPN configs could not be encrypted yet ({e}). They stay readable in the app data folder until the next successful save; keep that folder private."
            ));
        }
        store
    }

    /// Re-seal every plaintext vault entry (`plain1:` or legacy
    /// unprefixed with the file flag off) with the current
    /// keychain key, and prefix legacy unprefixed ciphertext
    /// (file flag on) with `enc1:` so clearing the flag cannot
    /// flip it to plaintext decoding. No-op without a key. On a
    /// save failure the in-memory entries roll back to the
    /// forms that are still on disk, so memory and disk never
    /// disagree about how an entry decodes.
    fn migrate_plaintext_vault_entries(&mut self) -> Result<(), String> {
        let Some(key) = self.vault_key else {
            return Ok(());
        };
        let mut migrated: BTreeMap<String, String> = BTreeMap::new();
        for (name, stored) in &self.vault.entries {
            if stored.starts_with(ENC_PREFIX) {
                continue;
            }
            if let Some(plain) = stored.strip_prefix(PLAIN_PREFIX) {
                migrated.insert(name.clone(), format!("{ENC_PREFIX}{}", seal(&key, plain)?));
            } else if self.vault.encrypted {
                // Legacy ciphertext: the bytes are already sealed,
                // only the per-entry prefix is missing. Prefixing
                // (not re-sealing) keeps it readable after the
                // file-level flag is cleared below.
                migrated.insert(name.clone(), format!("{ENC_PREFIX}{stored}"));
            } else {
                migrated.insert(name.clone(), format!("{ENC_PREFIX}{}", seal(&key, stored)?));
            }
        }
        if migrated.is_empty() {
            return Ok(());
        }
        let previous = self.vault.entries.clone();
        let previous_version = self.vault.version;
        let previous_encrypted = self.vault.encrypted;
        for (name, sealed) in migrated {
            self.vault.entries.insert(name, sealed);
        }
        self.vault.version = 2;
        self.vault.encrypted = false;
        match self.save_vault() {
            Ok(()) => Ok(()),
            Err(e) => {
                self.vault.entries = previous;
                self.vault.version = previous_version;
                self.vault.encrypted = previous_encrypted;
                Err(e)
            }
        }
    }

    pub fn encryption_available(&self) -> bool {
        self.vault_key.is_some()
    }

    /// Persist state, rolling the in-memory copy back to the
    /// last persisted snapshot on failure (same contract as
    /// `vault_put`): the caller reports the error, and the
    /// failed change must not silently persist on the next
    /// unrelated save or diverge from what a restart would load.
    pub fn save_state(&mut self) -> Result<(), String> {
        match self.write_state_file() {
            Ok(()) => {
                self.last_persisted_state = self.state.clone();
                // The write persisted any pending best-effort
                // session values along with the strict change.
                self.live_best_effort = None;
                Ok(())
            }
            Err(e) => {
                let live = std::mem::replace(&mut self.state, self.last_persisted_state.clone());
                // Roll back the strict change only: live
                // best-effort session values (route, activity,
                // last_url) the strict caller did not touch
                // stay truthful in memory.
                if let Some(pending) = &self.live_best_effort {
                    pending.reapply(&live, &mut self.state);
                }
                Err(e)
            }
        }
    }

    /// Persist state but keep the in-memory change on failure.
    /// Only for best-effort session state whose loss on restart
    /// is acceptable and whose in-memory value must stay truthful
    /// for the running app (desired route, activity, last URL):
    /// rolling those back would make the snapshot lie about the
    /// live session. The next successful save persists them.
    pub fn save_state_best_effort(&mut self) -> Result<(), String> {
        let result = self.write_state_file();
        if result.is_ok() {
            self.last_persisted_state = self.state.clone();
            self.live_best_effort = None;
        } else {
            // Remember the live session values so a later strict
            // rollback cannot wipe them (see LiveBestEffort).
            self.live_best_effort = Some(LiveBestEffort::capture(&self.state));
        }
        result
    }

    fn write_state_file(&self) -> Result<(), String> {
        let text = serde_json::to_string_pretty(&self.state).map_err(|e| e.to_string())?;
        atomic_write(&self.dir.join("state.json"), &text).map_err(|e| e.to_string())
    }

    fn save_vault(&self) -> Result<(), String> {
        let text = serde_json::to_string_pretty(&self.vault).map_err(|e| e.to_string())?;
        atomic_write(&self.dir.join("vault.json"), &text).map_err(|e| e.to_string())
    }

    pub fn vault_put(&mut self, key: &str, plaintext: &str) -> Result<(), String> {
        // Per-entry prefix: never touch the legacy file-level flag, so
        // writing one entry can never change how the others decode.
        let stored = match &self.vault_key {
            Some(k) => format!("{ENC_PREFIX}{}", seal(k, plaintext)?),
            None => format!("{PLAIN_PREFIX}{plaintext}"),
        };
        self.vault.version = 2;
        // Roll back the in-memory change when the save fails, so a
        // later unrelated save cannot persist a change the caller
        // was told had failed.
        let previous = self.vault.entries.insert(key.to_string(), stored);
        match self.save_vault() {
            Ok(()) => Ok(()),
            Err(e) => {
                match previous {
                    Some(value) => {
                        self.vault.entries.insert(key.to_string(), value);
                    }
                    None => {
                        self.vault.entries.remove(key);
                    }
                }
                Err(e)
            }
        }
    }

    fn decode_entry(&self, stored: &str) -> Result<String, String> {
        if let Some(sealed) = stored.strip_prefix(ENC_PREFIX) {
            let Some(k) = &self.vault_key else {
                return Err(
                    "This profile is encrypted but the OS keychain is unavailable right now."
                        .to_string(),
                );
            };
            unseal(k, sealed)
        } else if let Some(plain) = stored.strip_prefix(PLAIN_PREFIX) {
            Ok(plain.to_string())
        } else if self.vault.encrypted {
            // Legacy entry (v0.1.4 and earlier): file-level flag rules.
            let Some(k) = &self.vault_key else {
                return Err(
                    "This profile is encrypted but the OS keychain is unavailable right now."
                        .to_string(),
                );
            };
            unseal(k, stored)
        } else {
            Ok(stored.to_string())
        }
    }

    pub fn vault_get(&self, key: &str) -> Result<Option<String>, String> {
        let Some(stored) = self.vault.entries.get(key) else {
            return Ok(None);
        };
        Ok(Some(self.decode_entry(stored)?))
    }

    /// Health of one entry without materializing its plaintext
    /// as a String. Encrypted entries still get a real AES-GCM
    /// tag verification on a cache miss — a structural check
    /// (prefix/base64/length) would call a wrong-key or tampered
    /// entry Ok and silently break the re-import recovery UX.
    /// The verified status is cached against a SHA-256
    /// fingerprint of the stored bytes (+ the legacy file-level
    /// flag), so the per-snapshot calls for every account and
    /// profile stop re-decrypting cookie JSON / .conf texts just
    /// to answer a boolean. Any write to the entry changes the
    /// fingerprint and re-verifies; the vault key itself never
    /// changes for the life of a Store, so it needs no place in
    /// the fingerprint.
    pub fn vault_entry_status(&self, key: &str) -> VaultEntryStatus {
        use sha2::Digest;
        let Some(stored) = self.vault.entries.get(key) else {
            self.vault_status_cache.lock().unwrap().remove(key);
            return VaultEntryStatus::Missing;
        };
        let mut hasher = sha2::Sha256::new();
        hasher.update([u8::from(self.vault.encrypted)]);
        hasher.update(stored.as_bytes());
        let fingerprint: [u8; 32] = hasher.finalize().into();
        {
            let cache = self.vault_status_cache.lock().unwrap();
            if let Some((cached_fingerprint, status)) = cache.get(key) {
                if *cached_fingerprint == fingerprint {
                    return *status;
                }
            }
        }
        let status = self.entry_status(stored);
        let mut cache = self.vault_status_cache.lock().unwrap();
        // Bound the cache: keys for deleted accounts/profiles
        // must not accumulate for the life of the process.
        if cache.len() > self.vault.entries.len() + 8 {
            cache.retain(|k, _| self.vault.entries.contains_key(k));
        }
        cache.insert(key.to_string(), (fingerprint, status));
        status
    }

    fn entry_status(&self, stored: &str) -> VaultEntryStatus {
        let sealed = if let Some(sealed) = stored.strip_prefix(ENC_PREFIX) {
            Some(sealed)
        } else if stored.starts_with(PLAIN_PREFIX) {
            None
        } else if self.vault.encrypted {
            // Legacy entry (v0.1.4 and earlier): file-level flag rules.
            Some(stored)
        } else {
            None
        };
        match sealed {
            // Plaintext entry: readable by construction, and no
            // copy of the secret is made to prove it.
            None => VaultEntryStatus::Ok,
            Some(sealed) => match &self.vault_key {
                None => VaultEntryStatus::Undecryptable,
                Some(k) => match unseal_bytes(k, sealed) {
                    // Same verdict as a full decode: tag must
                    // verify and plaintext must be UTF-8.
                    Ok(bytes) if std::str::from_utf8(&bytes).is_ok() => VaultEntryStatus::Ok,
                    _ => VaultEntryStatus::Undecryptable,
                },
            },
        }
    }

    /// A profile needs re-import when its stored config is missing or
    /// cannot be decrypted with the current keychain key.
    pub fn profile_needs_reimport(&self, profile_id: &str) -> bool {
        self.vault_entry_status(profile_id) != VaultEntryStatus::Ok
    }

    pub fn vault_remove(&mut self, key: &str) -> Result<(), String> {
        let previous = self.vault.entries.remove(key);
        match self.save_vault() {
            Ok(()) => Ok(()),
            Err(e) => {
                if let Some(value) = previous {
                    self.vault.entries.insert(key.to_string(), value);
                }
                Err(e)
            }
        }
    }

    /// All vault entries decrypted, for encrypted-backup export.
    /// Entries that cannot be decrypted are skipped and reported.
    pub fn export_vault_entries(&self) -> (std::collections::BTreeMap<String, String>, usize) {
        let mut out = std::collections::BTreeMap::new();
        let mut skipped = 0;
        for key in self.vault.entries.keys() {
            match self.vault_get(key) {
                Ok(Some(value)) => {
                    out.insert(key.clone(), value);
                }
                _ => skipped += 1,
            }
        }
        (out, skipped)
    }

    /// Replace all vault entries (backup import). Entries are
    /// re-sealed with the current keychain key.
    pub fn replace_vault_entries(
        &mut self,
        entries: &std::collections::BTreeMap<String, String>,
    ) -> Result<(), String> {
        // Build the sealed replacement first, then swap + save
        // once. The old clear-then-put-each version saved after
        // every entry, so a failure mid-import left a half-replaced
        // vault on disk under the old state.
        let mut sealed = std::collections::BTreeMap::new();
        for (key, value) in entries {
            let stored = match &self.vault_key {
                Some(k) => format!("{ENC_PREFIX}{}", seal(k, value)?),
                None => format!("{PLAIN_PREFIX}{value}"),
            };
            sealed.insert(key.clone(), stored);
        }
        let previous = std::mem::replace(&mut self.vault.entries, sealed);
        let previous_version = self.vault.version;
        self.vault.version = 2;
        match self.save_vault() {
            Ok(()) => Ok(()),
            Err(e) => {
                self.vault.entries = previous;
                self.vault.version = previous_version;
                Err(e)
            }
        }
    }

    /// Replace state + vault as one pair (backup import, reset).
    /// Writing the vault and then failing the state write used
    /// to leave the new vault under the old on-disk state (old
    /// profiles pointing at missing/replaced secrets, old
    /// secrets gone) and the imported state in memory over the
    /// old vault. Here either both files land, or both roll
    /// back to the previous pair in memory and on disk.
    pub fn replace_state_and_vault(
        &mut self,
        new_state: State,
        entries: &std::collections::BTreeMap<String, String>,
    ) -> Result<(), String> {
        let previous_state = self.state.clone();
        let previous_last_persisted = self.last_persisted_state.clone();
        let previous_entries = self.vault.entries.clone();
        let previous_version = self.vault.version;
        let previous_encrypted = self.vault.encrypted;
        self.state = new_state;
        let result = self
            .replace_vault_entries(entries)
            .and_then(|()| self.save_state());
        if let Err(e) = result {
            // save_state already rolled state back to
            // last_persisted; restore the exact previous pair,
            // including re-writing the old vault if the new one
            // landed before the state write failed.
            self.state = previous_state;
            self.last_persisted_state = previous_last_persisted;
            if self.vault.entries != previous_entries {
                self.vault.entries = previous_entries;
                self.vault.version = previous_version;
                self.vault.encrypted = previous_encrypted;
                // Best effort: if this also fails, the error
                // below still reports the import as failed and
                // memory holds the previous pair.
                let _ = self.save_vault();
            }
            return Err(e);
        }
        Ok(())
    }

    /// Wipe state + vault back to defaults (forgot-lock-password
    /// reset). Browser profile data is handled by the caller.
    pub fn reset(&mut self) -> Result<(), String> {
        let previous_vault = self.vault.clone();
        let result = self.replace_state_and_vault(State::default(), &BTreeMap::new());
        if result.is_err() {
            // replace_state_and_vault restored the pair; keep the
            // exact previous vault file shape too.
            self.vault = previous_vault;
        }
        result
    }

    /// Directory holding one account's browser profile on Linux
    /// (Windows/macOS use profile identifiers instead).
    pub fn account_data_dir(&self, account_id: &str) -> PathBuf {
        self.dir
            .join("profiles")
            .join(safe_id_component(account_id))
    }

    pub fn runtime_dir(&self) -> PathBuf {
        self.dir.join("runtime")
    }

    pub fn data_dir(&self) -> &Path {
        &self.dir
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_unseal_roundtrip_and_tamper_detection() {
        let key = [7u8; 32];
        let sealed = seal(&key, "[Interface]\nPrivateKey = secret").unwrap();
        assert!(!sealed.contains("secret"));
        assert_eq!(
            unseal(&key, &sealed).unwrap(),
            "[Interface]\nPrivateKey = secret"
        );
        let wrong = [8u8; 32];
        assert!(unseal(&wrong, &sealed).is_err());
        assert!(unseal(&key, "not-base64!!").is_err());
    }

    #[test]
    fn account_data_dir_cannot_escape_profiles_folder() {
        let store = Store::load(
            std::env::temp_dir().join(format!("muse-deck-test-{}", uuid::Uuid::new_v4())),
        );
        let normal = store.account_data_dir("11111111-1111-4111-8111-111111111111");
        assert!(normal.ends_with("11111111-1111-4111-8111-111111111111"));
        for evil in ["../../Documents", "..\\..\\Windows", "/etc", "a/b", ""] {
            let dir = store.account_data_dir(evil);
            assert_eq!(
                dir.parent().unwrap().file_name().unwrap(),
                "profiles",
                "{evil:?} escaped: {dir:?}"
            );
        }
    }

    #[test]
    fn atomic_write_replaces_and_leaves_no_tmp() {
        let dir = std::env::temp_dir().join(format!("muse-deck-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        atomic_write(&path, "one").unwrap();
        atomic_write(&path, "two").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two");
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_state_is_backed_up_not_fatal() {
        let dir = std::env::temp_dir().join(format!("muse-deck-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("state.json"), "{broken json").unwrap();
        let mut warnings = Vec::new();
        let state: State = load_json(&dir.join("state.json"), &mut warnings);
        assert!(state.accounts.is_empty());
        assert_eq!(warnings.len(), 1);
        assert!(!dir.join("state.json").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_state_with_profile_still_loads() {
        // Exact state.json shape written by v0.1.0-v0.1.2: an update
        // must never lose the imported VPN profile.
        let dir = std::env::temp_dir().join(format!("muse-deck-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("state.json"),
            r#"{
              "accounts": [{"id":"a1","name":"Account 1","profileId":"11111111-1111-4111-8111-111111111111","lastUrl":"https://muse.ai/"}],
              "activeAccountId": "a1",
              "profiles": [{"id":"p1","name":"SG","provider":"windscribe","endpointHost":"example.invalid","endpointPort":443}],
              "selectedProfileId": "p1",
              "route": {"kind":"vpn"},
              "theme": "auto"
            }"#,
        )
        .unwrap();
        let store = Store::load(dir.clone());
        assert_eq!(store.state.profiles.len(), 1);
        assert_eq!(store.state.profiles[0].name, "SG");
        assert_eq!(store.state.selected_profile_id.as_deref(), Some("p1"));
        assert_eq!(store.state.accounts.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn onboarding_only_on_fresh_install() {
        // Fresh install: no state.json -> onboarding pending, and it
        // stays pending across a restart mid-picker because
        // Some(false) is persisted with the first save.
        let dir = std::env::temp_dir().join(format!("muse-deck-test-{}", uuid::Uuid::new_v4()));
        let mut store = Store::load(dir.clone());
        assert!(store.fresh_install);
        assert_eq!(store.state.onboarded, Some(false));
        store.save_state().unwrap();
        let store = Store::load(dir.clone());
        assert!(!store.fresh_install);
        assert_eq!(store.state.onboarded, Some(false));
        let _ = std::fs::remove_dir_all(&dir);

        // Existing user updating from a pre-v0.1.7 state file: no
        // onboarded field -> None -> never forced through onboarding.
        let dir = std::env::temp_dir().join(format!("muse-deck-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("state.json"),
            r#"{"accounts":[],"activeAccountId":null,"profiles":[],"selectedProfileId":null,"route":{"kind":"direct"},"theme":"auto"}"#,
        )
        .unwrap();
        let store = Store::load(dir.clone());
        assert!(!store.fresh_install);
        assert_eq!(store.state.onboarded, None);
        assert_eq!(store.state.ui_language, None);
        assert!(!store.state.tour_done);
        // No What's-new marker in a pre-v0.4.0 state file: the shell
        // shows the What's-new tour once after updating.
        assert_eq!(store.state.whats_new_seen_version, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saved_state_survives_reload() {
        let dir = std::env::temp_dir().join(format!("muse-deck-test-{}", uuid::Uuid::new_v4()));
        let mut store = Store::load(dir.clone());
        store.state.profiles.push(VpnProfileMeta {
            id: "p1".into(),
            name: "SG".into(),
            provider: "windscribe".into(),
            endpoint_host: "example.invalid".into(),
            endpoint_port: 443,
            config_hash: None,
        });
        store.state.selected_profile_id = Some("p1".into());
        store.save_state().unwrap();
        // Save again over the existing file (the Windows rename path).
        store.state.theme = "dark".into();
        store.save_state().unwrap();
        let reloaded = Store::load(dir.clone());
        assert_eq!(reloaded.state.profiles.len(), 1);
        assert_eq!(reloaded.state.theme, "dark");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Persistent fake keychain: survives across Store instances the
    /// way the OS keychain survives app restarts.
    #[derive(Default)]
    struct FakeKeyStore {
        value: std::cell::RefCell<Option<String>>,
        available: bool,
        drop_writes: bool,
    }

    impl FakeKeyStore {
        fn working() -> Self {
            FakeKeyStore {
                value: std::cell::RefCell::new(None),
                available: true,
                drop_writes: false,
            }
        }
    }

    impl VaultKeyStore for FakeKeyStore {
        fn get(&self) -> Result<Option<String>, String> {
            if !self.available {
                return Err("keychain unavailable".to_string());
            }
            Ok(self.value.borrow().clone())
        }
        fn set(&self, value: &str) -> Result<(), String> {
            if !self.available {
                return Err("keychain unavailable".to_string());
            }
            if !self.drop_writes {
                *self.value.borrow_mut() = Some(value.to_string());
            }
            Ok(())
        }
    }

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("muse-deck-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn vault_survives_restart_with_persistent_keychain() {
        // The v0.1.4 field bug: import, restart, profile undecryptable.
        // This is the release gate that was missing.
        let dir = temp_dir();
        let keychain = FakeKeyStore::working();
        {
            let mut store = Store::load_with_key_store(dir.clone(), &keychain);
            assert!(store.encryption_available());
            store
                .vault_put("p1", "[Interface]\nPrivateKey = secret")
                .unwrap();
            store.vault_put(MANUAL_PASSWORD_KEY, "hunter2").unwrap();
        }
        // Restart twice: same keychain, fresh Store each time.
        for _ in 0..2 {
            let store = Store::load_with_key_store(dir.clone(), &keychain);
            assert_eq!(
                store.vault_get("p1").unwrap().as_deref(),
                Some("[Interface]\nPrivateKey = secret")
            );
            assert_eq!(
                store.vault_get(MANUAL_PASSWORD_KEY).unwrap().as_deref(),
                Some("hunter2")
            );
            assert!(!store.profile_needs_reimport("p1"));
        }
        // The file on disk must not contain the plaintext.
        let raw = std::fs::read_to_string(dir.join("vault.json")).unwrap();
        assert!(!raw.contains("secret"));
        assert!(!raw.contains("hunter2"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn undecryptable_legacy_entry_needs_reimport_then_recovers() {
        // Simulate a v0.1.4 vault: legacy unprefixed entry sealed with
        // a key that no longer exists (mock keychain died on restart).
        let dir = temp_dir();
        let lost_key = [9u8; 32];
        let sealed = seal(&lost_key, "[Interface]\nPrivateKey = old").unwrap();
        std::fs::write(
            dir.join("vault.json"),
            serde_json::json!({
                "version": 1,
                "encrypted": true,
                "entries": { "p1": sealed }
            })
            .to_string(),
        )
        .unwrap();
        let keychain = FakeKeyStore::working();
        let mut store = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(
            store.vault_entry_status("p1"),
            VaultEntryStatus::Undecryptable
        );
        assert!(store.profile_needs_reimport("p1"));
        assert!(store.vault_get("p1").is_err());
        // Re-import overwrites the dead entry; restart keeps working.
        store
            .vault_put("p1", "[Interface]\nPrivateKey = new")
            .unwrap();
        drop(store);
        let store = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(
            store.vault_get("p1").unwrap().as_deref(),
            Some("[Interface]\nPrivateKey = new")
        );
        assert!(!store.profile_needs_reimport("p1"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_entry_status_cache_never_serves_stale_verdict() {
        // Snapshot calls this per account/profile; the cached
        // verdict must track the stored bytes exactly — a
        // tampered or replaced entry re-verifies, a removed one
        // is Missing, never a remembered Ok.
        let dir = temp_dir();
        let keychain = FakeKeyStore::working();
        let mut store = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(store.vault_entry_status("p1"), VaultEntryStatus::Missing);
        store
            .vault_put("p1", "[Interface]\nPrivateKey = secret")
            .unwrap();
        assert_eq!(store.vault_entry_status("p1"), VaultEntryStatus::Ok);
        // Second call is the cached path; same verdict.
        assert_eq!(store.vault_entry_status("p1"), VaultEntryStatus::Ok);
        // Tamper with the stored bytes behind the cache's back.
        store
            .vault
            .entries
            .insert("p1".to_string(), format!("{ENC_PREFIX}not-base64!!"));
        assert_eq!(
            store.vault_entry_status("p1"),
            VaultEntryStatus::Undecryptable
        );
        // A healthy re-import heals it again.
        store
            .vault_put("p1", "[Interface]\nPrivateKey = new")
            .unwrap();
        assert_eq!(store.vault_entry_status("p1"), VaultEntryStatus::Ok);
        store.vault_remove("p1").unwrap();
        assert_eq!(store.vault_entry_status("p1"), VaultEntryStatus::Missing);
        // Plaintext fallback entries are Ok without a key.
        store
            .vault
            .entries
            .insert("plain".to_string(), format!("{PLAIN_PREFIX}value"));
        assert_eq!(store.vault_entry_status("plain"), VaultEntryStatus::Ok);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mixed_encrypted_and_plain_entries_decode_independently() {
        // Keychain appears/disappears between runs: writing one entry
        // must never change how another entry decodes.
        let dir = temp_dir();
        let keychain = FakeKeyStore::working();
        let unavailable = FakeKeyStore {
            available: false,
            ..Default::default()
        };
        {
            let mut store = Store::load_with_key_store(dir.clone(), &keychain);
            store.vault_put("enc", "sealed-value").unwrap();
        }
        {
            // Keychain gone: new entry falls back to plaintext, the
            // encrypted one must stay encrypted (and unreadable now,
            // not silently reinterpreted).
            let mut store = Store::load_with_key_store(dir.clone(), &unavailable);
            assert!(!store.encryption_available());
            store.vault_put("plain", "plain-value").unwrap();
            assert_eq!(
                store.vault_get("plain").unwrap().as_deref(),
                Some("plain-value")
            );
            assert_eq!(
                store.vault_entry_status("enc"),
                VaultEntryStatus::Undecryptable
            );
        }
        {
            // Keychain back: both decode.
            let store = Store::load_with_key_store(dir.clone(), &keychain);
            assert_eq!(
                store.vault_get("enc").unwrap().as_deref(),
                Some("sealed-value")
            );
            assert_eq!(
                store.vault_get("plain").unwrap().as_deref(),
                Some("plain-value")
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unavailable_keychain_fallback_is_persistent_and_loud() {
        let dir = temp_dir();
        let unavailable = FakeKeyStore {
            available: false,
            ..Default::default()
        };
        {
            let mut store = Store::load_with_key_store(dir.clone(), &unavailable);
            assert!(!store.encryption_available());
            assert!(store.warnings.iter().any(|w| w.contains("keychain")));
            store.vault_put("p1", "conf-text").unwrap();
        }
        let store = Store::load_with_key_store(dir.clone(), &unavailable);
        assert_eq!(store.vault_get("p1").unwrap().as_deref(), Some("conf-text"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_stored_key_is_replaced_unavailable_store_is_not() {
        let dir = temp_dir();
        let keychain = FakeKeyStore::working();
        *keychain.value.borrow_mut() = Some("not-a-key".to_string());
        let mut store = Store::load_with_key_store(dir.clone(), &keychain);
        assert!(store.encryption_available());
        store.vault_put("p1", "conf-text").unwrap();
        drop(store);
        let store = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(store.vault_get("p1").unwrap().as_deref(), Some("conf-text"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn key_store_that_drops_writes_is_treated_as_unavailable() {
        // The mock-store failure mode: writes appear to succeed but
        // nothing persists. Read-back verification must catch it.
        let dir = temp_dir();
        let dropping = FakeKeyStore {
            drop_writes: true,
            ..FakeKeyStore::working()
        };
        let store = Store::load_with_key_store(dir.clone(), &dropping);
        assert!(!store.encryption_available());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn state_roundtrip() {
        let mut state = State::default();
        state.accounts.push(Account {
            id: "a1".into(),
            name: "Work".into(),
            profile_id: uuid::Uuid::new_v4().to_string(),
            last_url: Some("https://muse.ai/".into()),
            email: Some("dre@example.com".into()),
            email_autofill: true,
            last_active_at: None,
            sleeping: false,
            pinned: false,
            auto_approve: AutoApproveConfig::default(),
            folder_id: None,
            weekly_used_pct: None,
            additional_millions: None,
        });
        state.route = RoutePref::Vpn;
        let text = serde_json::to_string(&state).unwrap();
        let back: State = serde_json::from_str(&text).unwrap();
        assert_eq!(back.accounts[0].name, "Work");
        assert_eq!(back.route, RoutePref::Vpn);
    }

    #[test]
    fn previous_route_remembered_across_transitions_and_restart() {
        // Fresh install: Direct, nothing remembered, nothing to
        // restore (the toggle reflects Direct, it does not invent
        // a VPN).
        let mut state = State::default();
        assert!(state.route.is_direct());
        assert_eq!(state.restorable_previous_route(), None);

        // Picking a manual proxy remembers it; going Direct keeps
        // it; re-applying Direct (restart restore) keeps it too.
        let manual = RoutePref::Manual {
            proxy_type: "socks5".to_string(),
            host: "proxy.example".to_string(),
            port: 1080,
            username: "user".to_string(),
        };
        state.apply_route_preference(manual.clone());
        assert_eq!(state.previous_non_direct_route, Some(manual.clone()));
        state.apply_route_preference(RoutePref::Direct);
        assert!(state.route.is_direct());
        assert_eq!(state.restorable_previous_route(), Some(manual.clone()));
        state.apply_route_preference(RoutePref::Direct);
        assert_eq!(state.restorable_previous_route(), Some(manual.clone()));

        // Route changed elsewhere (route panel picks Xray, then
        // Direct): the memory follows the newest non-direct route.
        state.alt_profiles.push(AltProfileMeta {
            id: "x1".into(),
            name: "x".into(),
            kind: "vless".into(),
            host: "example.com".into(),
            port: 443,
            summary: String::new(),
            config_hash: None,
            username: None,
            host_key_fingerprint: None,
        });
        let xray = RoutePref::Xray {
            profile_id: "x1".to_string(),
        };
        state.apply_route_preference(xray.clone());
        state.apply_route_preference(RoutePref::Direct);
        assert_eq!(state.restorable_previous_route(), Some(xray));

        // Restart persistence: the memory survives serialization.
        let back: State = serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
        assert!(back.route.is_direct());
        assert_eq!(
            back.restorable_previous_route(),
            Some(RoutePref::Xray {
                profile_id: "x1".to_string()
            })
        );

        // Deleting the remembered alt profile forgets it; with no
        // VPN profile either, nothing is restorable.
        let mut state = back;
        state.alt_profiles.clear();
        state.forget_deleted_alt_profile("x1");
        assert_eq!(state.previous_non_direct_route, None);
        assert_eq!(state.restorable_previous_route(), None);

        // Old state files have no memory field: Direct + an
        // existing VPN profile restores the VPN.
        let mut old: State = serde_json::from_str(
            r#"{"route":{"kind":"direct"},"profiles":[{"id":"p1","name":"SG","provider":"proton","endpointHost":"example.invalid","endpointPort":51820}]}"#,
        )
        .unwrap();
        assert_eq!(old.previous_non_direct_route, None);
        assert_eq!(old.restorable_previous_route(), Some(RoutePref::Vpn));
        // Deleting the last VPN profile forgets a remembered VPN.
        old.apply_route_preference(RoutePref::Vpn);
        old.apply_route_preference(RoutePref::Direct);
        old.profiles.clear();
        old.forget_deleted_vpn_profiles();
        assert_eq!(old.previous_non_direct_route, None);
        assert_eq!(old.restorable_previous_route(), None);
        // A dangling remembered route in a loaded file sanitizes
        // away instead of being restored.
        old.previous_non_direct_route = Some(RoutePref::Ssh {
            profile_id: "gone".to_string(),
        });
        old.sanitize_previous_route();
        assert_eq!(old.previous_non_direct_route, None);
    }

    fn account(id: &str) -> Account {
        Account {
            id: id.into(),
            name: id.into(),
            profile_id: uuid::Uuid::new_v4().to_string(),
            last_url: None,
            email: None,
            email_autofill: true,
            last_active_at: None,
            sleeping: false,
            pinned: false,
            auto_approve: AutoApproveConfig::default(),
            folder_id: None,
            weekly_used_pct: None,
            additional_millions: None,
        }
    }

    #[test]
    fn pin_defaults_and_validation() {
        // State written before pinned/activity existed.
        let mut state: State = serde_json::from_str(
            r#"{"accounts":[{"id":"a1","name":"Work","profileId":"11111111-1111-4111-8111-111111111111","lastUrl":null}]}"#,
        )
        .unwrap();
        assert!(!state.accounts[0].pinned);
        assert!(state.activity.is_empty());

        // A legacy density field from the removed two-mode layout
        // is ignored, not an error.
        let _saved: State =
            serde_json::from_str(r#"{"accounts":[],"density":"comfortable"}"#).unwrap();

        state.set_account_pinned("a1", true).unwrap();
        assert!(state.accounts[0].pinned);
        state.set_account_pinned("a1", false).unwrap();
        assert!(!state.accounts[0].pinned);
        assert!(state.set_account_pinned("missing", true).is_err());

        // Both survive a serialize roundtrip (restart persistence).
        state.set_account_pinned("a1", true).unwrap();
        let back: State = serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
        assert!(back.accounts[0].pinned);
    }

    #[test]
    fn activity_cap_whitelist_and_sanitize() {
        let mut state = State::default();
        state.accounts.push(account("a1"));
        assert!(state.record_activity("account-added", Some("a1"), "", 100));
        // Unknown kinds record nothing.
        assert!(!state.record_activity("chat-message", Some("a1"), "secret text", 101));
        assert_eq!(state.activity.len(), 1);
        assert_eq!(state.activity[0].kind, "account-added");
        assert_eq!(state.activity[0].account_id.as_deref(), Some("a1"));
        assert_eq!(state.activity[0].ts, 100);
        // Snapshot contract keys are camelCase like the rest.
        let json = serde_json::to_value(&state.activity[0]).unwrap();
        assert_eq!(json["accountId"], "a1");
        assert_eq!(json["kind"], "account-added");
        assert!(json.get("account_id").is_none());

        // Cap: oldest dropped, newest kept, order chronological.
        for ts in 0..(ACTIVITY_CAP as u64 + 50) {
            assert!(state.record_activity("route-change", None, "vpn", ts));
        }
        assert_eq!(state.activity.len(), ACTIVITY_CAP);
        assert_eq!(state.activity.first().unwrap().ts, 50);
        assert_eq!(state.activity.last().unwrap().ts, ACTIVITY_CAP as u64 + 49);

        // Loaded/backup activity is repaired: unknown kinds out,
        // control characters stripped, detail truncated, capped.
        let mut loaded: State = serde_json::from_str(
            r#"{"activity":[
                {"ts":1,"kind":"evil","accountId":null,"detail":"x"},
                {"ts":2,"kind":"download-done","accountId":"gone","detail":"png"}
            ]}"#,
        )
        .unwrap();
        loaded.activity[1].detail = format!("a\u{7}{}", "b".repeat(300));
        loaded.sanitize_activity();
        assert_eq!(loaded.activity.len(), 1);
        assert_eq!(loaded.activity[0].kind, "download-done");
        assert_eq!(loaded.activity[0].detail.len(), 120);
        assert!(!loaded.activity[0].detail.contains('\u{7}'));
    }

    #[test]
    fn failed_save_state_rolls_back_in_memory_change() {
        let dir = temp_dir();
        let keychain = FakeKeyStore::working();
        let mut store = Store::load_with_key_store(dir.clone(), &keychain);
        store.state.theme = "dark".into();
        store.save_state().unwrap();
        // Make the state write fail: state.json becomes a
        // non-empty directory (rename over it must fail and the
        // directory must not be moved aside).
        std::fs::remove_file(dir.join("state.json")).unwrap();
        std::fs::create_dir_all(dir.join("state.json")).unwrap();
        std::fs::write(dir.join("state.json/keep"), "x").unwrap();
        store.state.theme = "light".into();
        store.state.zoom = 1.4;
        assert!(store.save_state().is_err());
        // Rolled back to the last persisted snapshot: a later
        // unrelated save cannot persist the failed change.
        assert_eq!(store.state.theme, "dark");
        assert_eq!(store.state.zoom, 1.0);
        assert!(dir.join("state.json/keep").exists());
        // Best-effort keeps the live-session value instead.
        store.state.theme = "light".into();
        assert!(store.save_state_best_effort().is_err());
        assert_eq!(store.state.theme, "light");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn plaintext_vault_entries_migrate_when_keychain_appears() {
        let dir = temp_dir();
        // Run 1: no keychain -> plaintext entries on disk.
        let no_keychain = FakeKeyStore {
            available: false,
            ..Default::default()
        };
        {
            let mut store = Store::load_with_key_store(dir.clone(), &no_keychain);
            assert!(!store.encryption_available());
            store
                .vault_put("p1", "[Interface]\nPrivateKey = secret")
                .unwrap();
        }
        let raw = std::fs::read_to_string(dir.join("vault.json")).unwrap();
        assert!(raw.contains("secret"), "precondition: plaintext");
        // Run 2: keychain available -> entries re-sealed on load.
        let keychain = FakeKeyStore::working();
        {
            let store = Store::load_with_key_store(dir.clone(), &keychain);
            assert!(store.encryption_available());
            assert_eq!(
                store.vault_get("p1").unwrap().as_deref(),
                Some("[Interface]\nPrivateKey = secret")
            );
        }
        let raw = std::fs::read_to_string(dir.join("vault.json")).unwrap();
        assert!(
            !raw.contains("secret"),
            "migrated vault still plaintext: {raw}"
        );
        assert!(raw.contains("enc1:"));
        // Run 3: still readable with the same keychain.
        let store = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(
            store.vault_get("p1").unwrap().as_deref(),
            Some("[Interface]\nPrivateKey = secret")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_unprefixed_plaintext_vault_migrates_too() {
        let dir = temp_dir();
        std::fs::write(
            dir.join("vault.json"),
            r#"{"version":1,"encrypted":false,"entries":{"p1":"legacy-secret"}}"#,
        )
        .unwrap();
        let keychain = FakeKeyStore::working();
        let store = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(
            store.vault_get("p1").unwrap().as_deref(),
            Some("legacy-secret")
        );
        let raw = std::fs::read_to_string(dir.join("vault.json")).unwrap();
        assert!(!raw.contains("legacy-secret"), "{raw}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn plaintext_migration_keeps_legacy_ciphertext_readable() {
        // Mixed legacy file: an unprefixed ciphertext entry under
        // the file-level encrypted flag, plus a plain1: entry from
        // a keychain-less run. Migrating the plaintext must not
        // clear the flag out from under the ciphertext entry —
        // it would then decode as its own base64 gibberish.
        let dir = temp_dir();
        let keychain = FakeKeyStore::working();
        {
            let mut store = Store::load_with_key_store(dir.clone(), &keychain);
            store.vault_put("p1", "legacy-cipher-secret").unwrap();
        }
        let raw = std::fs::read_to_string(dir.join("vault.json")).unwrap();
        let sealed = raw
            .split("enc1:")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .unwrap()
            .to_string();
        std::fs::write(
            dir.join("vault.json"),
            format!(
                r#"{{"version":1,"encrypted":true,"entries":{{"p1":"{sealed}","p2":"plain1:plain-secret"}}}}"#
            ),
        )
        .unwrap();
        let store = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(
            store.vault_get("p1").unwrap().as_deref(),
            Some("legacy-cipher-secret"),
            "legacy ciphertext must survive plaintext migration"
        );
        assert_eq!(
            store.vault_get("p2").unwrap().as_deref(),
            Some("plain-secret")
        );
        let raw = std::fs::read_to_string(dir.join("vault.json")).unwrap();
        assert!(!raw.contains("plain-secret"), "{raw}");
        // And a restart still reads both.
        let store = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(
            store.vault_get("p1").unwrap().as_deref(),
            Some("legacy-cipher-secret")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn strict_rollback_keeps_live_best_effort_changes() {
        // Best-effort session state (desired route, activity,
        // last_url) whose write failed stays live in memory. A
        // later strict save failing must roll back only the
        // strict change, not wipe the live session values.
        let dir = temp_dir();
        let keychain = FakeKeyStore::working();
        let mut store = Store::load_with_key_store(dir.clone(), &keychain);
        store.state.accounts.push(Account {
            id: "a1".into(),
            name: "A".into(),
            profile_id: "11111111-1111-4111-8111-111111111111".into(),
            last_url: None,
            email: None,
            email_autofill: true,
            last_active_at: None,
            sleeping: false,
            pinned: false,
            auto_approve: Default::default(),
            folder_id: None,
            weekly_used_pct: None,
            additional_millions: None,
        });
        store.state.theme = "dark".into();
        store.save_state().unwrap();
        // Writes start failing.
        std::fs::remove_file(dir.join("state.json")).unwrap();
        std::fs::create_dir_all(dir.join("state.json")).unwrap();
        std::fs::write(dir.join("state.json/keep"), "x").unwrap();
        // Live best-effort changes.
        store.state.apply_route_preference(RoutePref::Vpn);
        store.state.record_activity("route-change", None, "vpn", 42);
        store.state.accounts[0].last_url = Some("https://muse.ai/chat/x".into());
        assert!(store.save_state_best_effort().is_err());
        // A strict change that fails to persist rolls back alone.
        store.state.theme = "light".into();
        assert!(store.save_state().is_err());
        assert_eq!(store.state.theme, "dark", "strict change rolled back");
        assert_eq!(store.state.route, RoutePref::Vpn, "live route kept");
        assert_eq!(store.state.activity.len(), 1, "live activity kept");
        assert_eq!(
            store.state.accounts[0].last_url.as_deref(),
            Some("https://muse.ai/chat/x"),
            "live last_url kept"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_state_and_vault_rolls_back_the_pair() {
        let dir = temp_dir();
        let keychain = FakeKeyStore::working();
        let mut store = Store::load_with_key_store(dir.clone(), &keychain);
        store.state.theme = "dark".into();
        store.save_state().unwrap();
        store.vault_put("p1", "old-secret").unwrap();
        // State write will fail (state.json is a directory); the
        // vault write would succeed first. The pair must roll
        // back: old state in memory, old vault on disk.
        std::fs::remove_file(dir.join("state.json")).unwrap();
        std::fs::create_dir_all(dir.join("state.json")).unwrap();
        std::fs::write(dir.join("state.json/keep"), "x").unwrap();
        let new_state = State {
            theme: "light".into(),
            ..Default::default()
        };
        let mut entries = BTreeMap::new();
        entries.insert("p1".to_string(), "new-secret".to_string());
        assert!(store.replace_state_and_vault(new_state, &entries).is_err());
        assert_eq!(store.state.theme, "dark");
        assert_eq!(
            store.vault_get("p1").unwrap().as_deref(),
            Some("old-secret")
        );
        // On disk too: a fresh load sees the old vault entry.
        std::fs::remove_dir_all(dir.join("state.json")).unwrap();
        let reloaded = Store::load_with_key_store(dir.clone(), &keychain);
        assert_eq!(
            reloaded.vault_get("p1").unwrap().as_deref(),
            Some("old-secret"),
            "new vault must not survive under the old state"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn manual_password_is_bound_to_its_proxy() {
        let binding =
            ManualPasswordBinding::new("socks5", "Proxy.Example.", 1080, "user", "hunter2");
        let stored = binding.encode().unwrap();
        // Same proxy (host case/trailing dot normalized): sent.
        assert_eq!(
            manual_password_for(Some(&stored), "socks5", "proxy.example", 1080, "user", "en")
                .unwrap(),
            "hunter2"
        );
        // Different host/port/type/username: never sent.
        for (proxy_type, host, port, username) in [
            ("socks5", "evil.example", 1080, "user"),
            ("socks5", "proxy.example", 1081, "user"),
            ("http", "proxy.example", 1080, "user"),
            ("socks5", "proxy.example", 1080, "other"),
        ] {
            assert!(
                manual_password_for(Some(&stored), proxy_type, host, port, username, "en").is_err(),
                "{proxy_type} {host}:{port} {username}"
            );
        }
        // Legacy bare password is unbound: never sent anywhere.
        assert!(manual_password_for(
            Some("hunter2"),
            "socks5",
            "proxy.example",
            1080,
            "user",
            "en"
        )
        .is_err());
        // The binding error follows the UI language.
        let id_error = manual_password_for(
            Some("hunter2"),
            "socks5",
            "proxy.example",
            1080,
            "user",
            "id",
        )
        .unwrap_err();
        assert!(
            id_error.contains("Password proxy yang tersimpan"),
            "{id_error}"
        );
        // No saved password: empty, no error.
        assert_eq!(
            manual_password_for(None, "socks5", "proxy.example", 1080, "user", "en").unwrap(),
            ""
        );
    }

    #[test]
    fn notification_sound_on_by_default_but_explicit_choice_wins() {
        assert!(State::default().notification_sound);
        // State file from before the field existed: default on.
        let old: State = serde_json::from_str("{}").unwrap();
        assert!(old.notification_sound);
        // User who explicitly turned it off keeps it off.
        let off: State = serde_json::from_str(r#"{"notificationSound":false}"#).unwrap();
        assert!(!off.notification_sound);
    }
}
