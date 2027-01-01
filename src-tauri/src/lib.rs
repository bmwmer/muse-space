mod altroute;
mod autoapprove;
mod autofill;
mod autoinvite;
mod backup;
mod cookie;
mod diag;
mod download;
mod download_files;
mod extlink;
mod extras;
mod forwarder;
mod ip;
mod isolation;
mod leak;
mod lock;
mod media;
mod memory;
mod organize;
mod radar;
mod route;
mod sshroute;
mod store;
mod tunnel;
mod update;
mod video_ledger;
mod wgconf;

use forwarder::{Forwarder, Upstream};
use route::{
    Event, HealthAction, HealthTracker, Phase, ProbeOutcome, ReverifyTracker, RouteMachine,
    RoutePref,
};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use store::{Account, AltProfileMeta, Store, VpnProfileMeta, MANUAL_PASSWORD_KEY};
use tauri::webview::{
    DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse,
    WebviewBuilder,
};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WindowBuilder,
};
use tauri_plugin_dialog::DialogExt;

const HOME_URL: &str = "https://muse.ai/";
/// The new-side-chat page. Home is NOT this: muse.ai/ redirects
/// to the account's main chat, so navigating home for "+ New
/// side chat" landed the user in the main chat (field bug).
/// /thread/new opens a fresh side-chat composer; once created
/// (first message) it becomes /thread/<uuid>, which is what
/// the capture poll files. Android twin: NEW_SIDE_CHAT_URL in
/// Organize.kt.
const NEW_SIDE_CHAT_URL: &str = "https://muse.ai/thread/new";
/// Ultra-compact shell chrome the account webview must never
/// cover: 44px icon rail + 200px panel column, 36px top bar,
/// 22px status strip (src/styles.css grid). Keep in sync.
const SIDEBAR_WIDTH: f64 = 244.0;
const TOPBAR_HEIGHT: f64 = 36.0;
const STATUS_STRIP_HEIGHT: f64 = 22.0;
/// Browser arguments for every webview on Windows. They must be identical
/// for the shell, account, and auth webviews: WebView2 rejects a webview
/// whose environment options differ from the browser process serving the
/// shared user data folder (ERROR_INVALID_STATE, 0x8007139F). The first
/// flags repeat wry's defaults (setting additional args replaces them);
/// `--disable-quic` keeps account traffic on TCP through the SOCKS5
/// forwarder instead of UDP/QUIC, which cannot use the route.
/// Base browser arguments for every webview on Windows. They must be
/// identical for the shell, account, and auth webviews: WebView2
/// rejects a webview whose environment options differ from the browser
/// process serving the shared user data folder (ERROR_INVALID_STATE,
/// 0x8007139F). The first flags repeat wry's defaults (setting
/// additional args replaces them); `--disable-quic` keeps account
/// traffic on TCP through the SOCKS5 forwarder instead of UDP/QUIC,
/// which cannot use the route. `--accept-lang` is appended at startup
/// from the effective isolation language, so the Accept-Language
/// header matches the spoofed navigator.language; changing the
/// language setting therefore needs an app restart to update the
/// header (the JS-visible language updates immediately).
///
/// Keep-alive flags: auto-approve is on by default for every
/// account, including the ones whose webview is hidden behind
/// the active account, and close-to-tray hides the whole window
/// while agents keep working. Stock Chromium throttles exactly
/// that case: hidden-page timers clamp to ~1/min after five
/// minutes (intensive throttling), occluded windows stop being
/// treated as live, and background renderers get deprioritised —
/// an approval card could sit unscanned for a minute or more.
/// `--disable-background-timer-throttling`,
/// `--disable-backgrounding-occluded-windows`,
/// `--disable-renderer-backgrounding` and dropping
/// `CalculateNativeWinOcclusion` keep hidden account pages on
/// their normal cadence. These args are unconditional — they
/// apply to background (non-active) accounts whenever the app
/// is running on Windows, tray toggle on or off, window
/// visible or not — so the cost (RAM stays resident,
/// CPU/battery while agents stream) applies to background
/// accounts generally, not only while hidden in the tray.
/// That is stated in the close-to-tray setting + tour copy;
/// the native keep-alive
/// poke in `monitor_loop` covers macOS/Linux, where WebKit has
/// no equivalent switch. These flags are part of the identical
/// args every webview shares — never per-webview.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
// No --webrtc-ip-handling-policy: disable_non_proxied_udp (Mode 4)
// suppresses TCP host candidates too, leaving voice calls with
// zero candidates unless the page offers TURN-TCP. The page
// wrapper strips every UDP candidate/STUN before native sees
// them, so UDP never leaves; TCP media may go direct (DWYOR,
// stated in the UI copy).
const WINDOWS_BROWSER_ARGS_BASE: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-quic --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding";

/// wry drops `proxy_url()` on Windows once additional browser args
/// are set (issue #3: account pages bypassed the VPN while the app
/// showed "VPN connected"), so the forwarder must be passed
/// explicitly as `--proxy-server` in the shared argument string.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_browser_args(proxy_url: &str, language: Option<&str>) -> String {
    let base_args = format!("{WINDOWS_BROWSER_ARGS_BASE} --proxy-server={proxy_url}");
    match language {
        Some(lang) => {
            let base = lang.split('-').next().unwrap_or(lang);
            if base == lang {
                format!("{base_args} --accept-lang={lang}")
            } else {
                format!("{base_args} --accept-lang={lang},{base}")
            }
        }
        None => base_args,
    }
}

#[cfg(test)]
mod windows_browser_args_tests {
    use super::windows_browser_args;

    #[test]
    fn proxy_server_always_present() {
        for lang in [None, Some("en"), Some("en-US"), Some("id-ID")] {
            let args = windows_browser_args("socks5://127.0.0.1:43123", lang);
            assert!(
                args.contains("--proxy-server=socks5://127.0.0.1:43123"),
                "missing --proxy-server for {lang:?}: {args}"
            );
            assert!(args.contains("--disable-quic"));
            // Keep-alive: hidden account pages / tray-hidden
            // window must not fall into Chromium's intensive
            // timer throttling or occlusion backgrounding, or
            // auto-approve scans stall while agents work.
            for flag in [
                "CalculateNativeWinOcclusion",
                "--disable-background-timer-throttling",
                "--disable-backgrounding-occluded-windows",
                "--disable-renderer-backgrounding",
            ] {
                assert!(args.contains(flag), "missing {flag} for {lang:?}: {args}");
            }
        }
    }
}

/// The one proxy every account/auth webview must be created with:
/// the local forwarder, as a validated `socks5://127.0.0.1:<port>`
/// URL. This is fail-closed by construction — callers must refuse
/// to create the webview when this errors. The previous shape,
/// `if let Ok(proxy_url) = Url::parse(..) { builder.proxy_url(..) }`,
/// silently created a direct, unproxied webview on any parse
/// failure: exactly the bypass class of issue #3, on every OS.
/// On macOS/Linux there is no additional-browser-args drop (that
/// argument is Windows-only here and in tauri-runtime-wry), so
/// `proxy_url()` is the whole route: WKWebView applies it via
/// `WKWebsiteDataStore.proxyConfigurations` (macOS 14+, the
/// `macos-proxy` feature) and WebKitGTK via
/// `NetworkProxySettings` Custom on the account's data manager.
fn validated_forwarder_proxy_url(raw: &str) -> Result<Url, String> {
    let url =
        Url::parse(raw).map_err(|_| "The local route forwarder address is invalid.".to_string())?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1") | Some("[::1]"));
    if url.scheme() != "socks5"
        || !loopback
        || url.port().is_none_or(|port| port == 0)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("The local route forwarder address is invalid.".to_string());
    }
    Ok(url)
}

#[cfg(test)]
mod forwarder_proxy_url_tests {
    use super::validated_forwarder_proxy_url;

    #[test]
    fn accepts_only_loopback_socks5_with_port() {
        assert!(validated_forwarder_proxy_url("socks5://127.0.0.1:43123").is_ok());
        for bad in [
            // Anything else would create a webview that bypasses
            // (or misroutes around) the fail-closed forwarder.
            "http://127.0.0.1:43123",
            "socks5://192.168.1.1:43123",
            "socks5://example.com:43123",
            "socks5://127.0.0.1",
            "socks5://127.0.0.1:0",
            "socks5://user:pass@127.0.0.1:43123",
            "not a url",
            "",
        ] {
            assert!(validated_forwarder_proxy_url(bad).is_err(), "{bad:?}");
        }
    }
}

/// Home URL for account pages. `MUSE_DECK_HOME_URL` may override it
/// for local smoke tests, but only to a loopback http URL — never to
/// an arbitrary site, so a stray environment variable cannot point
/// signed-in account webviews somewhere else.
fn home_url() -> String {
    if let Ok(raw) = std::env::var("MUSE_DECK_HOME_URL") {
        if let Ok(url) = Url::parse(&raw) {
            let loopback = matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"));
            if url.scheme() == "http" && loopback {
                return raw;
            }
        }
    }
    HOME_URL.to_string()
}

fn test_home_active() -> bool {
    home_url() != HOME_URL
}

/// New-side-chat URL for a given home: the real
/// https://muse.ai/thread/new, or — while the loopback smoke
/// home is active — the same path on that loopback origin, so
/// smoke tests exercise the identical navigate/capture shape
/// without touching a real account. Query/fragment of a smoke
/// home never ride along.
fn new_side_chat_url_for(home: &str) -> String {
    if home == HOME_URL {
        return NEW_SIDE_CHAT_URL.to_string();
    }
    match Url::parse(home) {
        Ok(mut url) => {
            url.set_path("/thread/new");
            url.set_query(None);
            url.set_fragment(None);
            url.to_string()
        }
        // home_url() only ever returns HOME_URL or a validated
        // loopback URL, so this is unreachable in practice;
        // fall back to the real page, never to home/main chat.
        Err(_) => NEW_SIDE_CHAT_URL.to_string(),
    }
}

fn new_side_chat_url() -> String {
    new_side_chat_url_for(&home_url())
}

#[derive(Clone, Copy)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Default for Bounds {
    fn default() -> Self {
        Bounds {
            x: SIDEBAR_WIDTH,
            y: TOPBAR_HEIGHT,
            width: 1036.0,
            height: 742.0,
        }
    }
}

/// A trusted auto-approve click awaiting page confirmation.
struct ApprovedClick {
    card: autoapprove::PendingCard,
    matched_by: autoapprove::MatchedBy,
    expires: std::time::Instant,
}

struct AppState {
    store: Mutex<Store>,
    machine: Mutex<RouteMachine>,
    engine: Mutex<Option<tunnel::Engine>>,
    bounds: Mutex<Bounds>,
    public_ip: Mutex<Option<String>>,
    direct_ip: Mutex<Option<String>>,
    message: Mutex<Option<String>>,
    route_lock: Arc<Mutex<()>>,
    /// Generation + lock serializing route requests against
    /// applies (see route::RouteGate): bump+persist and
    /// check+flip are each atomic, so a stale apply can never
    /// unblock traffic or re-persist after a newer request.
    route_gate: route::RouteGate,
    forwarder: Arc<Forwarder>,
    /// True while a shell modal is open. Account webviews are native and
    /// layered above the shell, so they must stay hidden then or they
    /// cover the modal and swallow its clicks.
    modal_open: Mutex<bool>,
    /// Consecutive automatic reconnect attempts since the last manual
    /// route action or long stable connection. Capped so a flapping
    /// tunnel ends in an honest Failed state instead of looping.
    reconnect_attempts: Mutex<u32>,
    leak_port: u16,
    locked: Mutex<bool>,
    /// Bumped on every lock, so work that started unlocked
    /// (an update download) can tell a lock happened mid-flight
    /// even if the user already unlocked again — the bare
    /// `locked` flag would read false and let it proceed.
    lock_generation: AtomicU64,
    lock_attempts: Mutex<u32>,
    lockout_until: Mutex<Option<std::time::Instant>>,
    last_activity: Mutex<std::time::Instant>,
    /// "Allow once" microphone/camera grants, keyed by
    /// (account, host, kind) with an expiry. Memory only: a once
    /// grant must never survive an app restart.
    media_once: Mutex<std::collections::HashMap<(String, String, String), std::time::Instant>>,
    /// Last prompt emission per (account, host, kind), so a page
    /// retrying in a loop cannot stack permission dialogs.
    media_prompted: Mutex<std::collections::HashMap<(String, String, String), std::time::Instant>>,
    /// Live per-account agent status from page signals (memory
    /// only; unknown after restart until pages report again).
    agent_radar: Mutex<radar::Tracker>,
    /// Per-webview video-signal nonce (account id -> nonce),
    /// embedded in that webview's radar init-script closure.
    /// Video signals persist a ledger, so unlike status tokens
    /// they must prove they came from our script, not from
    /// page JS navigating to a guessed path. Rotated whenever
    /// the webview is recreated; memory only.
    video_nonces: Mutex<std::collections::HashMap<String, String>>,
    /// Native rate limit for video clip/block signals.
    video_signal_limiter: Mutex<video_ledger::VideoSignalLimiter>,
    /// Auto-approve cards waiting in the decision inbox (memory
    /// only; still-visible cards re-report after a restart).
    auto_approve_pending: Mutex<Vec<autoapprove::PendingCard>>,
    /// (account, content-key) -> when it was auto-clicked:
    /// one click per card content until the entry expires, so
    /// a recreated identical card is not double-clicked and
    /// the next identical item is eventually clickable.
    auto_approve_clicked: Mutex<std::collections::HashMap<(String, String), std::time::Instant>>,
    /// Clicks Rust approved and is waiting for the page to
    /// confirm; only a confirmed click enters the log. Entries
    /// expire so a stale confirmation cannot log a phantom.
    auto_approve_approved: Mutex<std::collections::HashMap<(String, String), ApprovedClick>>,
    /// Kind of the last route that actually applied, so the
    /// activity log records route *changes* — not the startup
    /// restore or same-kind auto-reconnects.
    last_applied_route_kind: Mutex<Option<&'static str>>,
    /// One in-flight "new side chat" capture (memory only): the
    /// account was opened on the new-chat page and a poll task
    /// watches its webview URL until the created chat's URL
    /// appears, the user cancels, or it times out. Never
    /// persisted — after a restart nothing is being tracked and
    /// the shell must not claim otherwise.
    new_chat_tracking: Mutex<Option<NewChatTracking>>,
    /// Room-notification click targets: opaque id -> room entry key.
    /// The key contains the room slug, so it never travels inside
    /// the OS notification itself; only the id does. Memory only —
    /// after a restart an old notification click just focuses the app.
    room_notification_targets: Mutex<std::collections::HashMap<u64, String>>,
    room_notification_seq: AtomicU64,
    /// Coalescing counters for `emit_state` / deferred state
    /// saves: a burst (account rotation, page loads, approval
    /// signals) collapses into one snapshot emit / one fsync'd
    /// state write instead of one per caller on the switch path.
    emit_generation: AtomicU64,
    emit_worker_active: AtomicBool,
    save_generation: AtomicU64,
    save_worker_active: AtomicBool,
    /// The "still running in the tray" notification fires once
    /// per session, on the first close-to-tray hide: enough to
    /// teach where the app went and how to quit fully (and a
    /// rescue path on desktops that build a tray icon but never
    /// display it), without nagging on every close.
    tray_hide_notified: AtomicBool,
    /// In-flight auto-invite page probes/sends, keyed by the
    /// one-shot nonce embedded in the eval'd script. The value
    /// binds the nonce to its account: a signal arriving from a
    /// different account's webview never resolves it. Memory
    /// only; entries are removed on signal or timeout.
    auto_invite_pending: Mutex<
        std::collections::HashMap<
            String,
            (
                String,
                tokio::sync::oneshot::Sender<autoinvite::PageOutcome>,
            ),
        >,
    >,
    /// Accounts with an auto-invite currently running. A second
    /// request for the same account (double-click, overlapping
    /// batch) fails as `busy` instead of double-sending.
    auto_invite_busy: Mutex<std::collections::HashSet<String>>,
    /// Decrypted session files waiting for the user's import
    /// confirmation, keyed by a one-time token. Cookie values stay
    /// native: the frontend only ever sees the source account name
    /// and cookie count. Entries expire quickly, are capped, and
    /// are dropped when the app locks or the account is deleted.
    parked_session_imports: Mutex<std::collections::HashMap<String, ParkedSessionImport>>,
    /// Identical Windows browser args for every webview, built once
    /// at startup (includes --accept-lang from isolation settings).
    #[cfg(target_os = "windows")]
    browser_args: String,
}

/// One decrypted session file parked natively between the import
/// preview and the user's confirmation (see
/// `preview_session_import`). Memory only, short-lived.
struct ParkedSessionImport {
    account_id: String,
    cookies: Vec<cookie::StoredCookie>,
    expires_at: std::time::Instant,
}

/// What the import confirmation may show: source account name and
/// cookie count from the file, plus the one-time apply token.
/// Never cookie names/values.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionImportPreview {
    token: String,
    account_name: String,
    cookie_count: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileSnapshot {
    #[serde(flatten)]
    meta: VpnProfileMeta,
    /// Stored config missing/undecryptable: UI offers Re-import
    /// instead of a Try again that can never succeed.
    needs_reimport: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountSnapshot {
    #[serde(flatten)]
    account: Account,
    has_stored_cookie: bool,
    /// "active" | "may-need-sign-in" | "never-opened" — derived from
    /// the last page seen. Honest session signal; no quota numbers
    /// exist to show (no stable supported source).
    session_status: String,
    /// Heuristic agent status from page signals: "idle" |
    /// "working" | "done" | "stuck" | "waiting-approval" |
    /// "unknown" (sleeping or not yet reported). Stuck is a
    /// derivation (working, no page change > 10 min), so the
    /// shell labels the radar as an estimate.
    agent_status: radar::AgentStatus,
    /// Waiting-approval status stopped being re-proven
    /// (expired): bulk sleep must skip it like a live wait,
    /// the card may still be on screen.
    waiting_expired: bool,
    // Usage (weekly_used_pct / additional_millions) rides the
    // flattened Account: persisted there, so sleep/restart keep it.
    /// Unix seconds when the current agent status began; null
    /// while unknown.
    status_since: Option<u64>,
    /// Clips recorded in Deck for this account (never a
    /// remaining-quota number; see video_ledger.rs). Summary
    /// + newest 10 only — the full ledger stays native.
    video_summary: video_ledger::VideoSummary,
}

/// The in-flight new-side-chat capture, as the shell banner
/// needs it. Names are resolved at start time so the banner
/// stays readable even if the project/account is renamed (or
/// deleted — the poll then ends with an honest error event).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NewChatTracking {
    /// Poll-task identity; a stale task whose id no longer
    /// matches must never capture into a newer tracking.
    #[serde(skip)]
    id: String,
    project_id: String,
    account_id: String,
    title: String,
    project_name: String,
    account_name: String,
    /// Unix seconds when tracking gives up (timeout event).
    expires_at: u64,
}

/// Outcome of a new-side-chat capture, emitted as
/// "new-side-chat" so the shell can toast it in the UI language.
/// `message` is a machine code ("account-gone", "project-gone",
/// "account-sleeping", "project-full", "save-failed"), never
/// prose — the shell owns the wording.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NewChatEvent {
    /// "captured" | "already-saved" | "timeout" | "error"
    status: String,
    project_id: String,
    chat_id: Option<String>,
    title: String,
    project_name: String,
    account_name: String,
    message: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    accounts: Vec<AccountSnapshot>,
    active_account_id: Option<String>,
    profiles: Vec<ProfileSnapshot>,
    selected_profile_id: Option<String>,
    route: RoutePref,
    /// Whether turning "no VPN/proxy mode" off restores a
    /// remembered previous route. A boolean only: the remembered
    /// route's details stay in the backend.
    can_restore_previous_route: bool,
    /// Whether turning the mode off instead falls back to
    /// connecting the selected VPN profile (no previous route
    /// remembered). Kept separate so the shell copy never calls
    /// the fallback a "restore".
    no_vpn_off_connects_vpn_profile: bool,
    phase: Phase,
    public_ip: Option<String>,
    direct_ip: Option<String>,
    message: Option<String>,
    encryption_available: bool,
    manual_password_needs_reentry: bool,
    /// A saved manual-proxy password exists (bound to its proxy).
    /// The shell shows the delete-saved-password action only
    /// then; the password itself never reaches the frontend.
    manual_password_saved: bool,
    warnings: Vec<String>,
    theme: String,
    version: String,
    isolation: isolation::IsolationSettings,
    effective_isolation: isolation::EffectiveIsolation,
    zoom: f64,
    check_updates: bool,
    close_to_tray: bool,
    /// A tray icon actually exists. When false, close-to-tray
    /// cannot hide the window (closing quits instead) and the
    /// settings copy must say so instead of promising a tray.
    tray_available: bool,
    hotkey: String,
    lock_enabled: bool,
    auto_lock_minutes: u32,
    locked: bool,
    media_permissions: Vec<media::MediaPermission>,
    ui_language: Option<String>,
    tour_done: bool,
    whats_new_seen_version: Option<String>,
    needs_onboarding: bool,
    alt_profiles: Vec<AltProfileMeta>,
    skipped_update_version: Option<String>,
    /// Path of startup-error.txt when a previous startup failure
    /// left one, so the UI can point at the file.
    startup_error_file: Option<String>,
    download_dir: Option<String>,
    notifications_enabled: bool,
    notification_sound: bool,
    sidebar_open: bool,
    /// Recent app events, oldest first, capped at 200. Machine
    /// labels only in detail — never names/e-mails/paths/hosts.
    activity: Vec<store::ActivityEntry>,
    /// Auto-approve cards waiting in the decision inbox, oldest
    /// first (legacy mode / gated leftovers; approve-ALL clicks
    /// recognised cards instead of parking them).
    /// Account folders + projects with saved side chats, in
    /// display order (see organize.rs).
    folders: Vec<organize::AccountFolder>,
    projects: Vec<organize::Project>,
    /// In-flight new-side-chat capture, if any (see
    /// NewChatTracking). The shell shows a cancel banner while
    /// this is set.
    new_chat_tracking: Option<NewChatTracking>,
    pending_auto_approve: Vec<autoapprove::PendingCard>,
    /// Auto-approve click log, oldest first, capped at 200.
    auto_approve_log: Vec<autoapprove::LogEntry>,
}

/// Effective isolation for the current store state (route + selected
/// profile decide what Auto presents).
/// Page-visible isolation values, ignoring the human source label.
/// Reloading account pages when nothing page-visible changed loses
/// composer drafts for no benefit (e.g. renaming a profile whose
/// name does not change Auto detection).
fn effective_values_changed(
    before: &isolation::EffectiveIsolation,
    after: &isolation::EffectiveIsolation,
) -> bool {
    before.timezone != after.timezone
        || before.language != after.language
        || before.geolocation != after.geolocation
        || before.latitude != after.latitude
        || before.longitude != after.longitude
        || before.block_voice_call != after.block_voice_call
}

/// Repair a loaded state file that is valid JSON but internally
/// inconsistent (hand-edited, partially written by an old version,
/// restored from a damaged backup). Backup import already
/// validates; the normal load path did not, so e.g. lock_enabled
/// without a hash stranded the user: Lock now did nothing and
/// changing the password demanded a current password that could
/// never verify. Route preference is deliberately NOT rewritten:
/// a missing alt profile must fail closed, never fall to Direct.
fn sanitize_loaded_state(state: &mut store::State) {
    if state.lock_enabled
        && state
            .lock_hash
            .as_deref()
            .map(str::trim)
            .filter(|hash| !hash.is_empty())
            .is_none()
    {
        state.lock_enabled = false;
        state.lock_hash = None;
        state.auto_lock_minutes = 0;
    }
    if !matches!(state.auto_lock_minutes, 0 | 1 | 5 | 15 | 30 | 60) {
        state.auto_lock_minutes = 0;
    }
    state.zoom = if state.zoom.is_finite() {
        state.zoom.clamp(0.5, 1.5)
    } else {
        1.0
    };
    if !matches!(state.theme.as_str(), "auto" | "light" | "dark") {
        state.theme = "auto".to_string();
    }
    state.sanitize_activity();
    if !matches!(
        state.hotkey.as_str(),
        "ctrl+alt+v" | "ctrl+shift+v" | "alt+v" | "off"
    ) {
        state.hotkey = "ctrl+alt+v".to_string();
    }
    if let Some(lang) = &state.ui_language {
        if !matches!(lang.as_str(), "en" | "id") {
            state.ui_language = None;
        }
    }
    state.isolation = state.isolation.clone().sanitized();
    // Invalid/duplicate account or profile ids must never share a
    // browser profile (profile_bytes falls back to zeroes): repair
    // by minting fresh ids, keeping the first occurrence stable.
    // Profile ids are compared as parsed UUIDs, not strings:
    // the nil UUID, and braced / urn: / simple / uppercase
    // spellings of one UUID, all map to the same profile bytes,
    // so string dedupe let two accounts share one browser
    // profile (and nil shared the all-zeroes fallback profile).
    // Valid ids are canonicalized to hyphenated lowercase.
    {
        let mut seen_ids = std::collections::HashSet::new();
        let mut seen_profiles = std::collections::HashSet::new();
        for account in &mut state.accounts {
            if account.id.trim().is_empty() || !seen_ids.insert(account.id.clone()) {
                account.id = uuid::Uuid::new_v4().to_string();
                seen_ids.insert(account.id.clone());
            }
            let canonical = uuid::Uuid::parse_str(account.profile_id.trim())
                .ok()
                .filter(|parsed| !parsed.is_nil())
                .map(|parsed| parsed.to_string());
            match canonical {
                Some(canonical) if seen_profiles.insert(canonical.clone()) => {
                    account.profile_id = canonical;
                }
                _ => {
                    account.profile_id = uuid::Uuid::new_v4().to_string();
                    seen_profiles.insert(account.profile_id.clone());
                }
            }
        }
    }
    if !state
        .active_account_id
        .as_ref()
        .is_some_and(|id| state.accounts.iter().any(|a| &a.id == id))
    {
        state.active_account_id = state.accounts.first().map(|a| a.id.clone());
    }
    if !state
        .selected_profile_id
        .as_ref()
        .is_some_and(|id| state.profiles.iter().any(|p| &p.id == id))
    {
        state.selected_profile_id = state.profiles.first().map(|p| p.id.clone());
    }
    let account_ids: Vec<String> = state.accounts.iter().map(|a| a.id.clone()).collect();
    state.media_permissions.retain(|permission| {
        account_ids.contains(&permission.account_id)
            && matches!(permission.decision.as_str(), "allow" | "block")
            && media::valid_kind(&permission.kind)
            && media::sanitize_host(&permission.host).is_some()
    });
    // Auto-approve: trust entries are re-validated on load, and
    // the one-time ALL-default migration runs here (a stored
    // off from before the marker turns ON once; an opt-out
    // stored with the marker survives). Backup import is the
    // path that forces it off (backup.rs).
    for account in &mut state.accounts {
        account.auto_approve = std::mem::take(&mut account.auto_approve).sanitized(false);
    }
    state.auto_approve_log = autoapprove::sanitize_log(std::mem::take(&mut state.auto_approve_log));
    state
        .auto_approve_log
        .retain(|entry| account_ids.contains(&entry.account_id));
    state.sanitize_organize();
    state.sanitize_video_ledgers(now_secs());
    // A remembered previous route pointing at a deleted profile
    // must not be restored by the no-VPN toggle after a restart.
    state.sanitize_previous_route();
}

fn current_effective(store: &Store) -> isolation::EffectiveIsolation {
    let selected = store
        .state
        .selected_profile_id
        .as_ref()
        .and_then(|id| store.state.profiles.iter().find(|p| &p.id == id));
    isolation::effective(&store.state.isolation, &store.state.route, selected)
}

/// Effective isolation for one account: the global values plus that
/// account's microphone/camera decision state for muse.ai. Voice
/// calls are additionally blocked while the route is not proven
/// (fail-closed) or the app is locked: ICE-TCP media must never
/// leave around a blocked route, and a live call drops when this
/// flips (the page wrapper closes its peer connections).
fn current_effective_for(
    app: &AppHandle,
    store: &Store,
    account_id: &str,
) -> isolation::EffectiveIsolation {
    let mut eff = current_effective(store);
    let state = app.state::<AppState>();
    if *state.locked.lock().unwrap() || !state.machine.lock().unwrap().traffic_allowed() {
        eff.block_voice_call = true;
    }
    eff.microphone = media::script_state(
        &store.state.media_permissions,
        account_id,
        "microphone",
        test_home_active(),
    )
    .to_string();
    eff.camera = media::script_state(
        &store.state.media_permissions,
        account_id,
        "camera",
        test_home_active(),
    )
    .to_string();
    eff
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Append one activity-log entry and persist it. Best effort: the
/// in-memory entry still reaches the next snapshot/save if this
/// write fails. Callers pass machine labels only as detail —
/// never account names, e-mails, file names/paths, hosts, or IPs.
fn record_activity(app: &AppHandle, kind: &str, account_id: Option<&str>, detail: &str) {
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    if store
        .state
        .record_activity(kind, account_id, detail, now_secs())
    {
        let _ = store.save_state_best_effort();
    }
}

/// Apply one agent-status signal from an account page. The account
/// id comes from the webview's own Rust closure — the signal
/// itself carries no id, so a page cannot report for another
/// account. Unknown/deleted/sleeping accounts are ignored.
fn apply_agent_signal(app: &AppHandle, account_id: &str, signal: radar::PageSignal) {
    let state = app.state::<AppState>();
    let known_awake = {
        let store = state.store.lock().unwrap();
        store
            .state
            .accounts
            .iter()
            .any(|a| a.id == account_id && !a.sleeping)
    };
    if !known_awake {
        return;
    }
    if let radar::PageSignal::Usage {
        weekly_used_pct,
        additional_millions,
        weekly_reset_at,
        nonce,
    } = signal
    {
        // Persist on the account itself: the token line must
        // survive sleep and restart, not live only in radar RAM.
        let mut store = state.store.lock().unwrap();
        let mut changed = false;
        if let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) {
            // Partial scans merge (Unknown keeps the known half);
            // a complete scan that proved a section gone
            // (Absent) clears it, so an expired bonus does not
            // ghost in the row forever.
            let merged_weekly = weekly_used_pct.merge(account.weekly_used_pct);
            let merged_additional = additional_millions.merge(account.additional_millions);
            if account.weekly_used_pct != merged_weekly
                || account.additional_millions != merged_additional
            {
                account.weekly_used_pct = merged_weekly;
                account.additional_millions = merged_additional;
                changed = true;
            }
        }
        // Weekly TOKEN reset date: display-only in the video
        // dialog, never a video reopen promise and never a
        // block-marker clear. It persists into the ledger,
        // so it needs the same gates as video signals:
        // unlocked + matching per-webview nonce. The ledger
        // range-checks the date itself.
        if let (Some(at), Some(nonce)) = (weekly_reset_at, nonce) {
            let nonce_ok = state
                .video_nonces
                .lock()
                .unwrap()
                .get(account_id)
                .is_some_and(|expected| expected == &nonce);
            if nonce_ok && !*state.locked.lock().unwrap() {
                let ledger = store
                    .state
                    .video_ledgers
                    .entry(account_id.to_string())
                    .or_default();
                if ledger.set_weekly_reset_at(at, now_secs()) {
                    changed = true;
                }
                if ledger.is_empty() {
                    store.state.video_ledgers.remove(account_id);
                }
            }
        }
        if changed {
            let _ = store.save_state_best_effort();
            drop(store);
            emit_state(app);
        }
        return;
    }
    // Video ledger signals persist on the account's ledger,
    // like usage; they are not radar status. Sleeping/unknown
    // accounts were already refused above. Extra gates because
    // these persist: locked app rejects, the per-webview nonce
    // must match (page JS cannot forge a clip/block), and a
    // native rate limit caps a looping/forged signal source.
    if matches!(
        signal,
        radar::PageSignal::VideoClip { .. } | radar::PageSignal::VideoBlock { .. }
    ) {
        if *state.locked.lock().unwrap() {
            return;
        }
        let (nonce, is_clip) = match &signal {
            radar::PageSignal::VideoClip { nonce, .. } => (nonce, true),
            radar::PageSignal::VideoBlock { nonce, .. } => (nonce, false),
            _ => unreachable!("matched above"),
        };
        let nonce_ok = state
            .video_nonces
            .lock()
            .unwrap()
            .get(account_id)
            .is_some_and(|expected| expected == nonce);
        if !nonce_ok {
            return;
        }
        let now = now_secs();
        let allowed = {
            let mut limiter = state.video_signal_limiter.lock().unwrap();
            if is_clip {
                limiter.allow_clip(account_id, now)
            } else {
                limiter.allow_block(account_id, now)
            }
        };
        if !allowed {
            return;
        }
        let mut store = state.store.lock().unwrap();
        let ledger = store
            .state
            .video_ledgers
            .entry(account_id.to_string())
            .or_default();
        let changed = match signal {
            radar::PageSignal::VideoClip { seconds, .. } => ledger.record_auto(now, seconds),
            radar::PageSignal::VideoBlock {
                window_hours,
                count,
                path,
                ..
            } => ledger.set_block(window_hours, count, &path, now),
            _ => unreachable!("matched above"),
        };
        if ledger.is_empty() {
            store.state.video_ledgers.remove(account_id);
        }
        if changed {
            let _ = store.save_state_best_effort();
            drop(store);
            emit_state(app);
        }
        return;
    }
    let changed = state
        .agent_radar
        .lock()
        .unwrap()
        .apply(account_id, signal, now_secs());
    if changed {
        emit_state(app);
    }
}

/// Gates that must all be open before auto-approve may click or
/// even collect a pending card: the account exists and is awake,
/// the app is unlocked, and route traffic is allowed (not
/// fail-closed blocked). The enabled flag itself is checked by
/// `autoapprove::decide`.
fn auto_approve_gates_open(app: &AppHandle, account_id: &str) -> bool {
    let state = app.state::<AppState>();
    if *state.locked.lock().unwrap() {
        return false;
    }
    if !state.machine.lock().unwrap().traffic_allowed() {
        return false;
    }
    let store = state.store.lock().unwrap();
    store
        .state
        .accounts
        .iter()
        .any(|a| a.id == account_id && !a.sleeping)
}

/// Push the on/off flag into one account page (toggle/trust
/// change, page load). The webview is never recreated; the page
/// script re-scans immediately so a waiting card proceeds
/// without a reload.
fn refresh_auto_approve(app: &AppHandle, account_id: &str) {
    let enabled = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.auto_approve.enabled)
            .unwrap_or(false)
    };
    if let Some(webview) = app.get_webview(&account_label(account_id)) {
        let _ = webview.eval(autoapprove::update_script(enabled, test_home_active()));
    }
}

/// Drive the auto-approve scan from native code (see
/// `monitor_loop`): every awake, opted-in account whose page
/// timers may be throttled — non-active accounts are hidden
/// webviews even while the window is visible, and the active
/// account joins them while the window is hidden/minimized.
/// Only while the gates could open — a locked or fail-closed
/// app stays quiet.
fn poke_auto_approve_keep_alive(app: &AppHandle) {
    let Some(window) = app.get_window("main") else {
        return;
    };
    // An unreadable visibility state must not turn into a
    // permanent poke loop: treat it as visible (page timers
    // authoritative) rather than hidden.
    let visible = window.is_visible().unwrap_or(true);
    let minimized = window.is_minimized().unwrap_or(false);
    let state = app.state::<AppState>();
    let locked = *state.locked.lock().unwrap();
    let traffic_allowed = state.machine.lock().unwrap().traffic_allowed();
    if locked || !traffic_allowed {
        return;
    }
    let targets: Vec<String> = {
        let store = state.store.lock().unwrap();
        let active = store.state.active_account_id.as_deref();
        keep_alive_targets(
            store
                .state
                .accounts
                .iter()
                .filter(|a| {
                    keep_alive_poke_due(
                        visible,
                        minimized,
                        locked,
                        traffic_allowed,
                        Some(a.id.as_str()) == active,
                    )
                })
                .map(|a| (a.id.as_str(), a.sleeping, a.auto_approve.enabled)),
        )
        .into_iter()
        .map(str::to_string)
        .collect()
    };
    for account_id in targets {
        if let Some(webview) = app.get_webview(&account_label(&account_id)) {
            let _ = webview.eval(autoapprove::poke_script());
        }
    }
}

/// Drive the radar scan from native code for every awake
/// account whose timers may be throttled (non-active hidden
/// webviews included), regardless of its auto-approve flag.
/// Same gates as the auto-approve poke.
fn poke_radar_keep_alive(app: &AppHandle) {
    let Some(window) = app.get_window("main") else {
        return;
    };
    let visible = window.is_visible().unwrap_or(true);
    let minimized = window.is_minimized().unwrap_or(false);
    let state = app.state::<AppState>();
    let locked = *state.locked.lock().unwrap();
    let traffic_allowed = state.machine.lock().unwrap().traffic_allowed();
    if locked || !traffic_allowed {
        return;
    }
    let targets: Vec<String> = {
        let store = state.store.lock().unwrap();
        let active = store.state.active_account_id.as_deref();
        store
            .state
            .accounts
            .iter()
            .filter(|a| {
                !a.sleeping
                    && keep_alive_poke_due(
                        visible,
                        minimized,
                        locked,
                        traffic_allowed,
                        Some(a.id.as_str()) == active,
                    )
            })
            .map(|a| a.id.clone())
            .collect()
    };
    for account_id in targets {
        if let Some(webview) = app.get_webview(&account_label(&account_id)) {
            let _ = webview.eval(radar::poke_script());
        }
    }
}

/// Forget pending/approved/clicked auto-approve state for one
/// account (sleep, delete, clear data, opt-out): a stale card
/// must not click or sit in the inbox after its page is gone,
/// and an identical repeat card after wake/re-enable must be
/// decided afresh instead of stalling on the clicked set.
fn forget_auto_approve(app: &AppHandle, account_id: &str) {
    let state = app.state::<AppState>();
    state
        .auto_approve_pending
        .lock()
        .unwrap()
        .retain(|card| card.account_id != account_id);
    state
        .auto_approve_approved
        .lock()
        .unwrap()
        .retain(|(id, _), _| id != account_id);
    state
        .auto_approve_clicked
        .lock()
        .unwrap()
        .retain(|(id, _), _| id != account_id);
}

fn clear_auto_approve_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.auto_approve_pending.lock().unwrap().clear();
    state.auto_approve_approved.lock().unwrap().clear();
    state.auto_approve_clicked.lock().unwrap().clear();
}

/// Eval the fingerprint-bound click script into the account
/// page. The caller has already recorded the approved click;
/// the page confirms back over the signal channel and only then
/// does the click enter the log.
/// Is this card content inside its clicked-expiry window?
/// Expired entries are dropped so the next identical item
/// decides afresh.
fn auto_approve_clicked_fresh(app: &AppHandle, account_id: &str, fingerprint: &str) -> bool {
    let state = app.state::<AppState>();
    let mut clicked = state.auto_approve_clicked.lock().unwrap();
    let key = (
        account_id.to_string(),
        autoapprove::content_key(fingerprint).to_string(),
    );
    match clicked.get(&key) {
        Some(at) if at.elapsed() < autoapprove::CLICKED_TTL => true,
        Some(_) => {
            clicked.remove(&key);
            false
        }
        None => false,
    }
}

fn eval_auto_approve_click(app: &AppHandle, card: &autoapprove::PendingCard) {
    // Re-check gates + opt-out at the last moment, not just at
    // decision time: a lock, sleep, route block, or toggle-off
    // landing between the decision and this eval (a multi-card
    // re-evaluate loop, a slow webview) must stop the click.
    // The card alone does not say which mode approved it, so
    // read the account's live config in the same pass.
    // Approve-ALL skips the page-side checkout/destructive/
    // rank/read-only guards (DWYOR).
    let live = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store
            .state
            .accounts
            .iter()
            .find(|a| a.id == card.account_id)
            .map(|a| (a.auto_approve.enabled, a.auto_approve.approve_all))
    };
    let approve_all = match live {
        Some((true, approve_all)) if auto_approve_gates_open(app, &card.account_id) => approve_all,
        _ => {
            // Refused at the gate: drop the approved entry so
            // the still-visible card re-reports and is decided
            // afresh once the gates reopen, instead of sitting
            // invisible until the entry expires.
            app.state::<AppState>()
                .auto_approve_approved
                .lock()
                .unwrap()
                .remove(&(card.account_id.clone(), card.fingerprint.clone()));
            return;
        }
    };
    if let Some(webview) = app.get_webview(&account_label(&card.account_id)) {
        let _ = webview.eval(autoapprove::click_script(
            &card.fingerprint,
            &card.summary,
            test_home_active(),
            !approve_all
                && matches!(
                    card.category.as_deref(),
                    Some("open-site") | Some("download") | Some("connector-read")
                ),
            approve_all,
            card.generation,
        ));
    } else {
        // No page to click in: same refusal cleanup as above.
        app.state::<AppState>()
            .auto_approve_approved
            .lock()
            .unwrap()
            .remove(&(card.account_id.clone(), card.fingerprint.clone()));
    }
}

/// Re-evaluate one account's pending cards after a toggle/trust
/// change: cards the current mode approves click now (in
/// approve-ALL, all of them); the rest stay in the inbox.
fn reevaluate_pending_auto_approve(app: &AppHandle, account_id: &str) {
    if !auto_approve_gates_open(app, account_id) {
        return;
    }
    let config = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        let Some(account) = store.state.accounts.iter().find(|a| a.id == account_id) else {
            return;
        };
        account.auto_approve.clone()
    };
    let state = app.state::<AppState>();
    let mut to_click: Vec<(autoapprove::PendingCard, autoapprove::MatchedBy)> = Vec::new();
    {
        let mut pending = state.auto_approve_pending.lock().unwrap();
        pending.retain(|card| {
            if card.account_id != account_id {
                return true;
            }
            let report = autoapprove::CardReport {
                fingerprint: card.fingerprint.clone(),
                site: card.site.clone(),
                summary: card.summary.clone(),
                rank: card.rank,
                generation: card.generation,
            };
            match autoapprove::decide(&config, true, &report, &card.chat) {
                autoapprove::Decision::Click(matched_by) => {
                    to_click.push((card.clone(), matched_by));
                    false
                }
                _ => true,
            }
        });
    }
    for (card, matched_by) in to_click {
        let key = (card.account_id.clone(), card.fingerprint.clone());
        if auto_approve_clicked_fresh(app, &card.account_id, &card.fingerprint) {
            continue;
        }
        // An approved click already in flight (confirmation not
        // yet back) must not be eval'd twice; an expired one
        // whose confirmation never arrived is dropped and the
        // card is decided afresh here.
        {
            let mut approved = state.auto_approve_approved.lock().unwrap();
            if let Some(entry) = approved.get(&key) {
                if entry.expires > std::time::Instant::now() {
                    continue;
                }
                approved.remove(&key);
            }
        }
        state.auto_approve_approved.lock().unwrap().insert(
            key,
            ApprovedClick {
                card: card.clone(),
                matched_by,
                expires: std::time::Instant::now() + std::time::Duration::from_secs(30),
            },
        );
        eval_auto_approve_click(app, &card);
    }
}

/// Apply one auto-approve signal from an account page. The
/// account id comes from the webview's own Rust closure and the
/// chat path from the webview's current URL — neither is taken
/// from the page payload, so one account's page cannot report
/// (or trust-match) for another account or another chat.
fn handle_auto_approve_signal(app: &AppHandle, account_id: &str, signal: autoapprove::Signal) {
    let state = app.state::<AppState>();
    match signal {
        autoapprove::Signal::Card(report) => {
            if !auto_approve_gates_open(app, account_id) {
                return;
            }
            let key = (account_id.to_string(), report.fingerprint.clone());
            if auto_approve_clicked_fresh(app, account_id, &report.fingerprint) {
                return; // one click per card content until expiry
            }
            // An approved entry whose confirmation never arrived
            // expires: drop it so the card is decided afresh
            // instead of staying invisible forever.
            {
                let mut approved = state.auto_approve_approved.lock().unwrap();
                if let Some(entry) = approved.get(&key) {
                    if entry.expires > std::time::Instant::now() {
                        return;
                    }
                    approved.remove(&key);
                }
            }
            let config = {
                let store = state.store.lock().unwrap();
                let Some(account) = store.state.accounts.iter().find(|a| a.id == account_id) else {
                    return;
                };
                account.auto_approve.clone()
            };
            if !config.enabled {
                return;
            }
            // Chat identity from the webview itself: only a
            // muse.ai path (or the loopback smoke home) counts.
            let chat = app
                .get_webview(&account_label(account_id))
                .and_then(|webview| webview.url().ok())
                .filter(|url| radar::signal_host_allowed(url, test_home_active()))
                .map(|url| url.path().to_string())
                .and_then(|path| autoapprove::sanitize_chat(&path))
                .unwrap_or_default();
            let card = autoapprove::PendingCard {
                account_id: account_id.to_string(),
                fingerprint: report.fingerprint.clone(),
                site: report.site.clone(),
                category: report.category().map(str::to_string),
                chat: chat.clone(),
                summary: report.summary.clone(),
                checkout: report.is_checkout(),
                destructive: autoapprove::is_destructive_text(&report.summary),
                rank: report.rank,
                first_seen: now_secs(),
                generation: report.generation,
            };
            match autoapprove::decide(&config, true, &report, &chat) {
                autoapprove::Decision::Click(matched_by) => {
                    state.auto_approve_approved.lock().unwrap().insert(
                        key,
                        ApprovedClick {
                            card: card.clone(),
                            matched_by,
                            expires: std::time::Instant::now() + std::time::Duration::from_secs(30),
                        },
                    );
                    // The card is being clicked; it must not also
                    // sit in the inbox.
                    state.auto_approve_pending.lock().unwrap().retain(|p| {
                        !(p.account_id == account_id && p.fingerprint == card.fingerprint)
                    });
                    eval_auto_approve_click(app, &card);
                    emit_state(app);
                }
                autoapprove::Decision::Pending { .. } => {
                    let mut pending = state.auto_approve_pending.lock().unwrap();
                    // Prune stale cards (page moved on without a
                    // gone signal) and cap per account.
                    let cutoff = now_secs().saturating_sub(30 * 60);
                    pending.retain(|p| p.first_seen >= cutoff);
                    if let Some(existing) = pending
                        .iter_mut()
                        .find(|p| p.account_id == account_id && p.fingerprint == card.fingerprint)
                    {
                        existing.site = card.site;
                        existing.category = card.category;
                        existing.chat = card.chat;
                        existing.summary = card.summary;
                        existing.checkout = card.checkout;
                        existing.destructive = card.destructive;
                        existing.rank = card.rank;
                        existing.generation = card.generation;
                    } else {
                        // Cap rotates: the newest card evicts
                        // this account's oldest pending one
                        // instead of being dropped behind stale
                        // cards until they expire.
                        let mine: Vec<usize> = pending
                            .iter()
                            .enumerate()
                            .filter(|(_, p)| p.account_id == account_id)
                            .map(|(index, _)| index)
                            .collect();
                        if mine.len() >= autoapprove::PENDING_CAP {
                            if let Some(oldest) = mine
                                .into_iter()
                                .min_by_key(|&index| pending[index].first_seen)
                            {
                                pending.remove(oldest);
                            }
                        }
                        pending.push(card);
                    }
                    drop(pending);
                    emit_state(app);
                }
                autoapprove::Decision::Ignore => {}
            }
        }
        autoapprove::Signal::Clicked(fingerprint) => {
            let key = (account_id.to_string(), fingerprint);
            let approved = state
                .auto_approve_approved
                .lock()
                .unwrap()
                .remove(&key)
                .filter(|approved| approved.expires > std::time::Instant::now());
            // Only a click Rust approved (and the page confirmed
            // in time) is logged and marked done. A forged
            // confirmation logs nothing.
            if let Some(approved) = approved {
                state.auto_approve_clicked.lock().unwrap().insert(
                    (
                        account_id.to_string(),
                        autoapprove::content_key(&key.1).to_string(),
                    ),
                    std::time::Instant::now(),
                );
                {
                    let mut store = state.store.lock().unwrap();
                    autoapprove::push_log(
                        &mut store.state.auto_approve_log,
                        autoapprove::LogEntry {
                            ts: now_secs(),
                            account_id: account_id.to_string(),
                            site: approved.card.site.clone(),
                            category: approved.card.category.clone(),
                            chat: approved.card.chat.clone(),
                            summary: approved.card.summary.clone(),
                            matched_by: approved.matched_by.as_str().to_string(),
                        },
                    );
                    let _ = store.save_state_best_effort();
                }
                emit_state(app);
            }
        }
        autoapprove::Signal::ClickMissed(fingerprint) => {
            // Card changed/vanished before the click landed: no
            // log, and the next re-report decides afresh.
            state
                .auto_approve_approved
                .lock()
                .unwrap()
                .remove(&(account_id.to_string(), fingerprint));
        }
        autoapprove::Signal::Gone(fingerprint) => {
            // That card instance ended: forget pending, approved,
            // and clicked state for it, so an identical repeat
            // card later is reported and clicked afresh instead
            // of stalling on the old fingerprint forever.
            let key = (account_id.to_string(), fingerprint.clone());
            let mut pending = state.auto_approve_pending.lock().unwrap();
            let before = pending.len();
            pending.retain(|p| !(p.account_id == account_id && p.fingerprint == fingerprint));
            let changed = pending.len() != before;
            drop(pending);
            state.auto_approve_approved.lock().unwrap().remove(&key);
            // Clicked state is kept until its expiry: an
            // identical card recreated inside the window is a
            // re-render, not a new approval.
            if changed {
                emit_state(app);
            }
        }
    }
}

fn snapshot(app: &AppHandle) -> Snapshot {
    let state = app.state::<AppState>();
    let phase = state.machine.lock().unwrap().phase;
    let public_ip = state.public_ip.lock().unwrap().clone();
    let direct_ip = state.direct_ip.lock().unwrap().clone();
    let message = state.message.lock().unwrap().clone();
    let locked = *state.locked.lock().unwrap();
    let radar = state.agent_radar.lock().unwrap();
    let pending_auto_approve = state.auto_approve_pending.lock().unwrap().clone();
    let now = now_secs();
    let new_chat_tracking = state.new_chat_tracking.lock().unwrap().clone();
    let mut store = state.store.lock().unwrap();
    // Expired video blocks auto-clear into suppression so the
    // row hides and the same history phrase cannot re-mark.
    let mut video_pruned = false;
    for ledger in store.state.video_ledgers.values_mut() {
        video_pruned |= ledger.prune_expired_block(now);
    }
    if video_pruned {
        let _ = store.save_state_best_effort();
    }
    let mut effective_isolation = current_effective(&store);
    if locked || matches!(phase, Phase::Connecting | Phase::Failed) {
        effective_isolation.block_voice_call = true;
    }
    Snapshot {
        accounts: store
            .state
            .accounts
            .iter()
            .map(|account| {
                // Sleeping accounts have no page to report: unknown,
                // whatever the tracker last heard before the sleep.
                let (agent_status, status_since) = if account.sleeping {
                    (radar::AgentStatus::Unknown, None)
                } else {
                    radar.view(&account.id, now)
                };
                AccountSnapshot {
                    has_stored_cookie: store.vault_entry_status(&cookie::vault_key(&account.id))
                        == store::VaultEntryStatus::Ok,
                    session_status: match &account.last_url {
                        None => "never-opened".to_string(),
                        Some(url) if looks_like_sign_in_url(url) => "may-need-sign-in".to_string(),
                        Some(_) => "active".to_string(),
                    },
                    agent_status,
                    waiting_expired: !account.sleeping
                        && radar.is_expired_waiting(&account.id, now),
                    status_since,
                    video_summary: store
                        .state
                        .video_ledgers
                        .get(&account.id)
                        .map(|ledger| ledger.summary(now))
                        .unwrap_or_default(),
                    account: account.clone(),
                }
            })
            .collect(),
        active_account_id: store.state.active_account_id.clone(),
        profiles: store
            .state
            .profiles
            .iter()
            .map(|meta| ProfileSnapshot {
                needs_reimport: store.profile_needs_reimport(&meta.id),
                meta: meta.clone(),
            })
            .collect(),
        selected_profile_id: store.state.selected_profile_id.clone(),
        route: store.state.route.clone(),
        can_restore_previous_route: store.state.has_restorable_previous_route(),
        no_vpn_off_connects_vpn_profile: store.state.no_vpn_off_falls_back_to_vpn(),
        phase,
        public_ip,
        direct_ip,
        message,
        encryption_available: store.encryption_available(),
        manual_password_needs_reentry: store.vault_entry_status(MANUAL_PASSWORD_KEY)
            == store::VaultEntryStatus::Undecryptable,
        manual_password_saved: store.vault_entry_status(MANUAL_PASSWORD_KEY)
            != store::VaultEntryStatus::Missing,
        warnings: store.warnings.clone(),
        theme: store.state.theme.clone(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        isolation: store.state.isolation.clone(),
        effective_isolation,
        zoom: store.state.zoom,
        check_updates: store.state.check_updates,
        close_to_tray: store.state.close_to_tray,
        tray_available: app.tray_by_id("main").is_some(),
        hotkey: store.state.hotkey.clone(),
        lock_enabled: store.state.lock_enabled,
        auto_lock_minutes: store.state.auto_lock_minutes,
        locked,
        media_permissions: store.state.media_permissions.clone(),
        ui_language: store.state.ui_language.clone(),
        tour_done: store.state.tour_done,
        whats_new_seen_version: store.state.whats_new_seen_version.clone(),
        needs_onboarding: store.fresh_install || store.state.onboarded == Some(false),
        alt_profiles: store.state.alt_profiles.clone(),
        skipped_update_version: store.state.skipped_update_version.clone(),
        startup_error_file: diag::existing_startup_error(store.data_dir())
            .map(|p| p.to_string_lossy().to_string()),
        download_dir: store.state.download_dir.clone(),
        notifications_enabled: store.state.notifications_enabled,
        notification_sound: store.state.notification_sound,
        sidebar_open: store.state.sidebar_open,
        activity: store.state.activity.clone(),
        folders: store.state.folders.clone(),
        projects: store.state.projects.clone(),
        new_chat_tracking,
        pending_auto_approve,
        auto_approve_log: store.state.auto_approve_log.clone(),
    }
}

/// Request a state emit, coalesced: callers in a burst (switch,
/// page load, approval signal, radar -- all within a few ms
/// during account rotation) collapse into ONE trailing emit
/// ~50ms after the burst quiets (capped at 300ms so a constant
/// signal stream cannot starve the shell), instead of each
/// building + serializing a full snapshot and re-rendering the
/// shell. Commands still return their snapshot synchronously,
/// so the acting caller never waits; fail-closed visibility
/// never rides this emit (webviews are hidden synchronously).
fn emit_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.emit_generation.fetch_add(1, Ordering::SeqCst);
    if state.emit_worker_active.swap(true, Ordering::SeqCst) {
        return; // worker already running; it will see the bump
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        if app.try_state::<AppState>().is_none() {
            return;
        }
        // Wait for a quiet window, capped.
        let started = std::time::Instant::now();
        let mut seen = app
            .state::<AppState>()
            .emit_generation
            .load(Ordering::SeqCst);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let current = app
                .state::<AppState>()
                .emit_generation
                .load(Ordering::SeqCst);
            if current == seen || started.elapsed().as_millis() >= 300 {
                seen = current;
                break;
            }
            seen = current;
        }
        emit_state_now(&app);
        let state = app.state::<AppState>();
        if state.emit_generation.load(Ordering::SeqCst) == seen {
            state.emit_worker_active.store(false, Ordering::SeqCst);
            // A request landing between the check and the clear
            // saw the worker active and spawned nothing: if the
            // generation moved, take the worker role back.
            if state.emit_generation.load(Ordering::SeqCst) == seen
                || state.emit_worker_active.swap(true, Ordering::SeqCst)
            {
                return;
            }
        }
    });
}

/// Persist state soon, coalesced (account-switch path): the
/// switch itself only changes active/sleeping/last-active, but
/// `save_state` is a full pretty-JSON write + fsync, which on
/// the rotation path froze the app per switch. The write lands
/// ~800ms after rotation quiets (capped at 3s), saving the
/// then-current state; graceful exit flushes synchronously.
/// A crash inside the window can only revert which account was
/// active -- never accounts, settings, or sessions.
fn schedule_state_save(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.save_generation.fetch_add(1, Ordering::SeqCst);
    if state.save_worker_active.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        if app.try_state::<AppState>().is_none() {
            return;
        }
        let started = std::time::Instant::now();
        let mut seen = app
            .state::<AppState>()
            .save_generation
            .load(Ordering::SeqCst);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(800));
            let current = app
                .state::<AppState>()
                .save_generation
                .load(Ordering::SeqCst);
            if current == seen || started.elapsed().as_secs() >= 3 {
                seen = current;
                break;
            }
            seen = current;
        }
        {
            let state = app.state::<AppState>();
            let mut store = state.store.lock().unwrap();
            // A failed deferred write keeps the in-RAM state;
            // the next save anywhere persists it. There is no
            // caller left to report to on this path.
            let _ = store.save_state_best_effort();
        }
        let state = app.state::<AppState>();
        if state.save_generation.load(Ordering::SeqCst) == seen {
            state.save_worker_active.store(false, Ordering::SeqCst);
            if state.save_generation.load(Ordering::SeqCst) == seen
                || state.save_worker_active.swap(true, Ordering::SeqCst)
            {
                return;
            }
        }
    });
}

fn emit_state_now(app: &AppHandle) {
    let snap = snapshot(app);
    if let Some(tray) = app.tray_by_id("main") {
        let status = tray_tooltip(
            if snap.ui_language.as_deref() == Some("id") {
                "id"
            } else {
                "en"
            },
            snap.locked,
            snap.phase,
            snap.route.kind_label(),
            snap.public_ip.as_deref(),
        );
        let _ = tray.set_tooltip(Some(status));
    }
    let _ = app.emit("state-changed", snap);
}

fn toast(app: &AppHandle, text: &str) {
    // A download toast carries the full file path; nothing with
    // a file/account name surfaces behind the lock screen. The
    // shell suppresses toasts while locked too (defence in
    // depth: either side alone must hold).
    if *app.state::<AppState>().locked.lock().unwrap() {
        return;
    }
    let _ = app.emit("toast", text.to_string());
}

/// Hand an external http/https link to the system browser. Failures
/// are surfaced as a toast instead of dying silently — a click that
/// does nothing is the bug this replaces.
fn open_external_system(app: &AppHandle, url: &Url) {
    let Some(target) = extlink::external_target(url) else {
        return;
    };
    if let Err(error) = tauri_plugin_opener::open_url(&target, None::<&str>) {
        toast(
            app,
            &format!("Could not open the link in your browser: {error}"),
        );
    }
}

/// Register a room-notification click target and return its opaque
/// id. Bounded: the oldest targets are evicted, so a busy room
/// cannot grow this map forever.
fn register_room_notification_target(
    targets: &mut std::collections::HashMap<u64, String>,
    id: u64,
    room_key: String,
) {
    const MAX_TARGETS: usize = 64;
    targets.insert(id, room_key);
    while targets.len() > MAX_TARGETS {
        if let Some(oldest) = targets.keys().min().copied() {
            targets.remove(&oldest);
        } else {
            break;
        }
    }
}

/// System notification for app events (route drop/reconnect, update
/// available, download finished) and room messages. Respects the
/// user's toggle; the optional sound is played by the shell on the
/// emitted event. Room notifications carry only an opaque target id
/// (see AppState::room_notification_targets) so clicking one can
/// reopen its room without the room slug entering the OS shade.
fn notify(app: &AppHandle, title: &str, body: &str) {
    notify_room(app, title, body, None);
}

fn notify_room(app: &AppHandle, title: &str, body: &str, room_key: Option<&str>) {
    // System notifications leave the app: a download file name
    // or room message body must never land in the OS shade
    // while the app is locked.
    if *app.state::<AppState>().locked.lock().unwrap() {
        return;
    }
    use tauri_plugin_notification::NotificationExt;
    let (enabled, sound) = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        (
            store.state.notifications_enabled,
            store.state.notification_sound,
        )
    };
    if !enabled {
        return;
    }
    let mut builder = app.notification().builder().title(title).body(body);
    if let Some(room_key) = room_key.filter(|key| !key.is_empty()) {
        let state = app.state::<AppState>();
        let id = state.room_notification_seq.fetch_add(1, Ordering::Relaxed) + 1;
        register_room_notification_target(
            &mut state.room_notification_targets.lock().unwrap(),
            id,
            room_key.to_string(),
        );
        builder = builder.extra("roomNotificationId", id);
    }
    let _ = builder.show();
    if sound {
        let _ = app.emit("notification-sound", ());
    }
}

fn user_agent() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    }
    #[cfg(target_os = "macos")]
    {
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    }
}

/// Hosts allowed to navigate inside an account webview: Muse itself and
/// the identity providers its sign-in flow redirects through. The
/// policy itself lives in extlink (see `navigation_outcome` for why
/// a non-allowed navigation is denied silently, never handed to
/// the system browser).
fn navigation_allowed(url: &Url) -> bool {
    matches!(
        extlink::navigation_outcome(url, test_home_active()),
        extlink::NavigationOutcome::AllowInApp
    )
}

/// A page worth remembering as the account's last_url and reopening
/// on wake/restart: muse.ai itself (or the loopback smoke home).
/// Identity-provider URLs must never be persisted here — they carry
/// OAuth query parameters into state.json and reopening one on
/// restart lands on a stale sign-in page instead of Muse. The leak
/// page is excluded for the same reopen reason.
fn is_account_page_url(url: &Url) -> bool {
    if test_home_active()
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
    {
        return true;
    }
    url.scheme() == "https"
        && url
            .host_str()
            .map(|host| {
                let host = host.to_ascii_lowercase();
                host == "muse.ai" || host.ends_with(".muse.ai")
            })
            .unwrap_or(false)
}

/// Last URL looks like a sign-in page: an exact path segment, so
/// /author or ?next=/login does not flag a healthy session.
fn looks_like_sign_in_url(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    url.path_segments()
        .map(|mut segments| {
            segments.any(|segment| {
                matches!(
                    segment.to_ascii_lowercase().as_str(),
                    "login" | "signin" | "sign-in" | "auth"
                )
            })
        })
        .unwrap_or(false)
}

fn account_label(account_id: &str) -> String {
    format!("account-{account_id}")
}

#[allow(dead_code)] // used on Windows/macOS profile removal
fn profile_bytes(account: &Account) -> [u8; 16] {
    uuid::Uuid::parse_str(&account.profile_id)
        .map(|u| *u.as_bytes())
        .unwrap_or([0u8; 16])
}

fn apply_profile(
    builder: WebviewBuilder<tauri::Wry>,
    store: &Store,
    account: &Account,
) -> WebviewBuilder<tauri::Wry> {
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        let _ = store;
        builder.profile_identifier(profile_bytes(account))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        builder.data_directory(store.account_data_dir(&account.id))
    }
}

/// Native permission policy for account/auth webviews.
///
/// Microphone and camera are decided per account+host from the stored
/// decisions (`media.rs`); an unknown request is denied immediately —
/// the handler is synchronous on the UI thread, so it cannot wait for
/// a dialog — while the shell shows an Allow once / Always / Block
/// prompt. After allowing, the user taps the mic again and the stored
/// (or once) grant answers Allow. Only muse.ai hosts may prompt;
/// identity-provider pages in the same profile are denied silently.
/// Geolocation follows the isolation setting (native allow only for
/// System; Block/Fake are answered by the isolation script).
/// Everything else stays denied.
fn handle_permission_request(
    app: &AppHandle,
    account_id: &str,
    host: Option<&str>,
    kind: PermissionKind,
) -> PermissionResponse {
    // Clipboard read (paste image) and File System Access
    // (showOpenFilePicker readwrite) are how the composer attach
    // flow works on Windows; blanket Deny silently ate picked
    // photos. Hand them to the engine's native prompt (Default,
    // like a browser) for muse.ai only, never while locked.
    if matches!(
        kind,
        PermissionKind::ClipboardRead | PermissionKind::FileSystemAccess
    ) {
        let state = app.state::<AppState>();
        if *state.locked.lock().unwrap()
            || *state.modal_open.lock().unwrap()
            || !state.machine.lock().unwrap().traffic_allowed()
        {
            return PermissionResponse::Deny;
        }
        let host_ok = host.and_then(media::sanitize_host).is_some_and(|host| {
            media::host_may_prompt(&host)
                || (test_home_active() && matches!(host.as_str(), "127.0.0.1" | "localhost"))
        });
        return if host_ok {
            PermissionResponse::Default
        } else {
            PermissionResponse::Deny
        };
    }
    let media_kind = match kind {
        PermissionKind::Microphone => Some("microphone"),
        PermissionKind::Camera => Some("camera"),
        PermissionKind::Geolocation => {
            // Same locked + host gates as mic/camera below: while
            // locked the hidden page's JS keeps running and must
            // not collect the real position to upload after
            // unlock, and identity-provider pages never get it.
            if *app.state::<AppState>().locked.lock().unwrap() {
                return PermissionResponse::Deny;
            }
            let host_ok = host.and_then(media::sanitize_host).is_some_and(|host| {
                media::host_may_prompt(&host)
                    || (test_home_active() && matches!(host.as_str(), "127.0.0.1" | "localhost"))
            });
            if !host_ok {
                return PermissionResponse::Deny;
            }
            let state = app.state::<AppState>();
            let store = state.store.lock().unwrap();
            return if store.state.isolation.geolocation == "system" {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Deny
            };
        }
        _ => None,
    };
    let Some(media_kind) = media_kind else {
        return PermissionResponse::Deny;
    };
    // Locked: no capture at all, not even a stored Always grant.
    // The page is hidden and traffic blocked, but its JS keeps
    // running and could record now and upload after unlock.
    // The same native gate covers the voice full-block and a
    // route that is not proven: the isolation script's live
    // apply only reaches the top frame, so a Space subframe
    // that missed it must still find the microphone itself
    // denied here — a stored Always-allow never overrides a
    // blocked voice lane or a blocked route. Camera follows
    // the route (record-now-upload-later), microphone follows
    // both.
    {
        let state = app.state::<AppState>();
        if *state.locked.lock().unwrap() || !state.machine.lock().unwrap().traffic_allowed() {
            return PermissionResponse::Deny;
        }
        if media_kind == "microphone" {
            let store = state.store.lock().unwrap();
            if store.state.isolation.block_voice_call {
                return PermissionResponse::Deny;
            }
        }
    }
    let Some(host) = host.and_then(media::sanitize_host) else {
        return PermissionResponse::Deny;
    };
    // Loopback may prompt only under the local smoke-test home page
    // (MUSE_DECK_HOME_URL), never in production.
    let test_loopback = test_home_active() && matches!(host.as_str(), "127.0.0.1" | "localhost");
    if !media::host_may_prompt(&host) && !test_loopback {
        return PermissionResponse::Deny;
    }
    let state = app.state::<AppState>();
    let stored = {
        let store = state.store.lock().unwrap();
        media::lookup(
            &store.state.media_permissions,
            account_id,
            &host,
            media_kind,
        )
        .map(str::to_string)
    };
    match stored.as_deref() {
        Some("allow") => return PermissionResponse::Allow,
        Some("block") => return PermissionResponse::Deny,
        _ => {}
    }
    let key = (account_id.to_string(), host.clone(), media_kind.to_string());
    let now = std::time::Instant::now();
    {
        let mut once = state.media_once.lock().unwrap();
        once.retain(|_, expiry| *expiry > now);
        if once.contains_key(&key) {
            return PermissionResponse::Allow;
        }
    }
    // Unknown: deny this attempt and ask in the shell (throttled so a
    // retrying page cannot stack dialogs).
    let should_prompt = {
        let mut prompted = state.media_prompted.lock().unwrap();
        let recent = prompted
            .get(&key)
            .is_some_and(|at| now.duration_since(*at) < std::time::Duration::from_secs(30));
        if !recent {
            prompted.insert(key, now);
        }
        !recent
    };
    if should_prompt {
        let account_name = {
            let store = state.store.lock().unwrap();
            store
                .state
                .accounts
                .iter()
                .find(|a| a.id == account_id)
                .map(|a| a.name.clone())
                .unwrap_or_else(|| "Account".to_string())
        };
        let _ = app.emit(
            "media-permission-request",
            serde_json::json!({
                "accountId": account_id,
                "accountName": account_name,
                "host": host,
                "kind": media_kind,
            }),
        );
    }
    PermissionResponse::Deny
}

/// One download policy for account views and sign-in popups alike.
///
/// The engine proposes a destination whose filename comes from the
/// page (`download` attribute / `Content-Disposition`); keep that name
/// when it means something instead of naming files after the last URL
/// segment — Muse's CDN URLs end in `/download`, which used to turn
/// every image and video into `download.bin`. On finish, the file is
/// renamed to match its actual contents (see `download::finalize`).
fn handle_download_event(
    app: &AppHandle,
    event: DownloadEvent<'_>,
    account_id: Option<&str>,
) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            // Linux registers this handler on the shared WebContext:
            // one download can fire Requested once per webview ever
            // created on that context. Only a repeat for the same
            // account, URL and suggested name a moment later is
            // that duplicate; anything else is a distinct request
            // and reserves its own destination below.
            let suggested_name = destination
                .file_name()
                .and_then(|name| name.to_str())
                .map(str::to_string);
            if let Some(existing) =
                download::recent_destination(url.as_str(), account_id, suggested_name.as_deref())
            {
                *destination = existing;
                return true;
            }
            let custom = {
                let state = app.state::<AppState>();
                let store = state.store.lock().unwrap();
                store.state.download_dir.clone()
            };
            let custom_dir = custom.map(std::path::PathBuf::from);
            // Usable means writable, not just existing: a read-only
            // custom folder accepted in Settings used to fail every
            // download with no fallback.
            let custom_usable = custom_dir
                .as_ref()
                .map(|dir| {
                    std::fs::create_dir_all(dir).is_ok()
                        && dir.is_dir()
                        && download::dir_writable(dir)
                })
                .unwrap_or(false);
            if custom_dir.is_some() && !custom_usable {
                // Never silently download somewhere else than the
                // folder the settings note still names.
                toast(
                    app,
                    "Your chosen download folder is unavailable, so this file goes to the default Downloads folder.",
                );
            }
            let dir = custom_dir
                .filter(|_| custom_usable)
                .or_else(|| app.path().download_dir().ok())
                .unwrap_or_else(std::env::temp_dir);
            // The default Downloads folder may have been deleted;
            // the engine will not recreate it for us.
            let _ = std::fs::create_dir_all(&dir);
            *destination = download::destination(&dir, &url, suggested_name.as_deref());
            download::note_requested(
                url.as_str(),
                account_id,
                suggested_name.as_deref(),
                destination,
            );
            true
        }
        DownloadEvent::Finished {
            url, path, success, ..
        } => {
            // Finished.path is None on macOS always and on failure
            // everywhere (wry backends), so the destination we
            // recorded at Requested is the source of truth. No
            // record = duplicate Finished (Linux shared context)
            // or a download we never placed: stay silent instead
            // of a false "Download failed." over a success.
            let recorded = download::take_finished(url.as_str(), path.as_deref(), success);
            let Some(dest) = recorded.or_else(|| path.clone().filter(|p| success && p.is_file()))
            else {
                return true;
            };
            download::release_destination(&dest);
            if let Some(path) = &path {
                download::release_destination(path);
            }
            match success {
                true if dest.is_file() => {
                    let final_path = download::finalize(&dest);
                    // Activity detail is the extension only: file
                    // names can carry chat titles and stay out.
                    let extension = final_path
                        .extension()
                        .map(|e| e.to_string_lossy().to_ascii_lowercase())
                        .filter(|e| {
                            !e.is_empty()
                                && e.len() <= 10
                                && e.chars().all(|c| c.is_ascii_alphanumeric())
                        })
                        .unwrap_or_default();
                    record_activity(app, "download-done", account_id, &extension);
                    emit_state(app);
                    toast(app, &format!("Downloaded to {}", final_path.display()));
                    notify(
                        app,
                        "Muse Deck — download finished",
                        &final_path
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| "File".to_string()),
                    );
                }
                true => toast(app, "Download failed."),
                false => {
                    if download::discard_partial(&dest) {
                        toast(app, "Download failed — partial file removed.");
                    } else {
                        toast(app, "Download failed.");
                    }
                }
            }
            true
        }
        _ => true,
    }
}

/// Build one account webview. Created exactly once per account with the
/// fixed local forwarder as its proxy; route changes flip the
/// forwarder's upstream instead of recreating webviews (recreating with
/// a different proxy is what made WebView2 fail with 0x8007139F).
fn create_account_webview(app: &AppHandle, account: &Account) -> Result<(), String> {
    // Sleeping accounts have no webview by design. Callers that mean
    // to wake one clear the flag first (switch_account); incidental
    // callers (clear data, cookie import, nav) must not silently
    // resurrect a slept account and its renderer memory.
    if account.sleeping {
        return Ok(());
    }
    let state = app.state::<AppState>();
    let window = app
        .get_window("main")
        .ok_or_else(|| "Main window is gone.".to_string())?;
    let label = account_label(&account.id);
    if app.get_webview(&label).is_some() {
        return Ok(());
    }
    let start_url = account
        .last_url
        .as_deref()
        .and_then(|u| Url::parse(u).ok())
        .filter(is_account_page_url)
        .unwrap_or_else(|| Url::parse(&home_url()).unwrap());

    let account_id = account.id.clone();
    let nav_account_id = account.id.clone();
    let app_nav = app.clone();
    let app_popup = app.clone();
    let app_download = app.clone();
    let app_load = app.clone();
    let popup_account = account.clone();

    // Fresh per-webview nonce for video-ledger signals; the
    // old webview (if any) is gone by the time we build here.
    let video_nonce = uuid::Uuid::new_v4().to_string();
    let extlink_nonce = uuid::Uuid::new_v4().to_string();
    let nav_extlink_nonce = extlink_nonce.clone();
    state
        .video_nonces
        .lock()
        .unwrap()
        .insert(account.id.clone(), video_nonce.clone());
    let (init_script, zoom) = {
        let store = state.store.lock().unwrap();
        (
            format!(
                "{}{}{}{}{}",
                isolation::init_script(&current_effective_for(app, &store, &account.id)),
                autofill::init_script(
                    account.email.as_deref(),
                    account.email_autofill,
                    test_home_active(),
                ),
                extlink::init_script(&extlink_nonce),
                radar::init_script(&video_nonce),
                // Auto-approve detection; only the on/off flag is
                // seeded, trust lists never enter the page.
                autoapprove::init_script(account.auto_approve.enabled, test_home_active(),)
            ),
            store.state.zoom,
        )
    };
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(start_url))
        // Tauri's drag-drop handler claims OS drops and the page
        // never sees HTML5 drop (attach-by-drag silently dead on
        // every OS). Deck does not use Tauri drop events.
        .disable_drag_drop_handler()
        .user_agent(user_agent())
        .initialization_script(init_script)
        .zoom_hotkeys_enabled(true)
        .on_navigation(move |url| {
            // Agent-status signal from the radar init script. The
            // token is whitelisted and the account id comes from
            // this closure, never from the page, so one account's
            // page cannot forge another account's status. Only
            // muse.ai hosts may report; the navigation is always
            // denied and nothing loads.
            if radar::is_signal(url) {
                if radar::signal_host_allowed(url, test_home_active()) {
                    if let Some(signal) = radar::parse_signal(url) {
                        apply_agent_signal(&app_nav, &nav_account_id, signal);
                    }
                }
                return false;
            }
            // Auto-approve card signal from the init script. Same
            // binding as the radar: muse.ai hosts only, account
            // from this closure, navigation always denied. The
            // trust decision itself is made in Rust.
            if autoapprove::is_signal(url) {
                if radar::signal_host_allowed(url, test_home_active()) {
                    if let Some(signal) = autoapprove::parse_signal(url) {
                        handle_auto_approve_signal(&app_nav, &nav_account_id, signal);
                    }
                }
                return false;
            }
            // Auto-invite outcome signal from the probe/send script
            // Rust eval'd into this account's page. Same binding as
            // the radar: muse.ai hosts only, account from this
            // closure, nonce must match a pending request for this
            // account, navigation always denied. The signal carries
            // only nonce + outcome code, never invite material.
            if autoinvite::is_signal(url) {
                if radar::signal_host_allowed(url, test_home_active()) {
                    if let Some((nonce, outcome)) = autoinvite::parse_signal(url) {
                        resolve_auto_invite_signal(&app_nav, &nav_account_id, &nonce, outcome);
                    }
                }
                return false;
            }
            // External-link signal from the init script: open in the
            // system browser, never navigate the account page away.
            // Same host binding as radar/auto-approve: a foreign
            // iframe navigating to the signal path on its own
            // origin must not spawn a system-browser tab.
            if extlink::is_signal(url) {
                let gated = {
                    let state = app_nav.state::<AppState>();
                    *state.locked.lock().unwrap() || *state.modal_open.lock().unwrap()
                };
                if !gated && radar::signal_host_allowed(url, test_home_active()) {
                    if let Some(target) = extlink::parse_signal(url, &nav_extlink_nonce) {
                        if let Ok(parsed) = Url::parse(&target) {
                            open_external_system(&app_nav, &parsed);
                        }
                    }
                }
                return false;
            }
            // Account-switch signal from the init script
            // (Ctrl+1..9 / Ctrl+Tab inside the page): intercept,
            // deny the navigation, switch in the shell instead.
            if let Some(target) = url.path().strip_prefix("/__muse-deck-switch/") {
                // Host-bound like the other signals: only the
                // muse.ai page itself may switch accounts.
                if !radar::signal_host_allowed(url, test_home_active()) {
                    return false;
                }
                // Only the exact signals the init script sends; any
                // other path under the prefix is not a switch.
                if !matches!(
                    target,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "prev" | "next"
                ) {
                    return false;
                }
                let target = target.to_string();
                let app_switch = app_nav.clone();
                tauri::async_runtime::spawn(async move {
                    let next_id = {
                        let state = app_switch.state::<AppState>();
                        let store = state.store.lock().unwrap();
                        let accounts = &store.state.accounts;
                        if accounts.is_empty() {
                            None
                        } else if let Ok(n) = target.parse::<usize>() {
                            accounts.get(n.saturating_sub(1)).map(|a| a.id.clone())
                        } else {
                            let current = store
                                .state
                                .active_account_id
                                .as_ref()
                                .and_then(|id| accounts.iter().position(|a| &a.id == id))
                                .unwrap_or(0);
                            let len = accounts.len();
                            let index = if target == "prev" {
                                (current + len - 1) % len
                            } else {
                                (current + 1) % len
                            };
                            accounts.get(index).map(|a| a.id.clone())
                        }
                    };
                    if let Some(next_id) = next_id {
                        let _ = switch_account(app_switch, next_id).await;
                    }
                });
                return false;
            }
            // Deny silently when not allowed in-app: this callback
            // also fires for hidden third-party iframes on macOS
            // (issue #1), so it must never open the system browser.
            // Real external clicks arrive via the extlink signal
            // above or the new-window handler below.
            navigation_allowed(url)
        })
        .on_new_window(move |url, features| {
            // A popup is a separate window: it must not appear over
            // the lock screen or a shell modal, where the account
            // page behind it is hidden on purpose. It must also
            // not appear while the route is blocked/connecting/
            // failed: hidden account pages still run JS, and a
            // popup (or a system-browser external open) spawned
            // then bypasses the fail-closed placeholder — worst
            // case it is created after a toggle's close_auth_popups
            // sweep and loads on the new route the sign-in was
            // never started under. The generation is rechecked
            // after build below for exactly that race.
            let popup_generation = {
                let state = app_popup.state::<AppState>();
                if *state.locked.lock().unwrap()
                    || *state.modal_open.lock().unwrap()
                    || !state.machine.lock().unwrap().traffic_allowed()
                {
                    return NewWindowResponse::Deny;
                }
                state.route_gate.current()
            };
            // A data:/blob:/about: popup is never a sign-in page:
            // navigation_allowed lets those schemes load in-app
            // for Space frames, but a popup window carrying one
            // is a phishing surface with our chrome around it.
            if matches!(url.scheme(), "data" | "blob" | "about") {
                return NewWindowResponse::Deny;
            }
            // External new-window targets are denied, never
            // opened in the system browser: this handler gets
            // no gesture proof, and page script can reach it
            // without a click (native window.open recovered
            // from an iframe, synthetic form target=_blank).
            // Real user opens are claimed earlier by the
            // extlink init script, which checks isTrusted /
            // userActivation and signals with the nonce.
            if !navigation_allowed(&url) {
                return NewWindowResponse::Deny;
            }
            // Connector/MCP OAuth popup (issue #5): an authorize
            // URL on a provider host reached here because
            // navigation_allowed keeps it in-app. Its muse.ai
            // callback must actually load in the popup (below) —
            // the sign-in close-and-reload interception would
            // deny the callback and the connector never connects.
            // Sign-in providers are in-app hosts, so they keep
            // the close-and-reload behaviour.
            let oauth_popup = extlink::is_oauth_authorize_url(&url)
                && !url.host_str().is_some_and(extlink::is_in_app_host);
            // Auth popup: same isolated profile and same proxy as the account.
            let auth_label = format!("auth-{}", uuid::Uuid::new_v4());
            let app_close = app_popup.clone();
            let account_label_for_reload = account_label(&popup_account.id);
            let auth_label_for_close = auth_label.clone();
            // Clamp the popup to the main window so it cannot open
            // taller/wider than the screen on small displays.
            let (popup_w, popup_h) = app_popup
                .get_window("main")
                .and_then(|w| {
                    let size = w.inner_size().ok()?;
                    let scale = w.scale_factor().unwrap_or(1.0);
                    Some((
                        (size.width as f64 / scale * 0.9).min(520.0),
                        (size.height as f64 / scale * 0.9).min(720.0),
                    ))
                })
                .unwrap_or((520.0, 720.0));
            let popup_extlink_nonce = uuid::Uuid::new_v4().to_string();
            let popup_nav_nonce = popup_extlink_nonce.clone();
            let popup_init = {
                let state = app_popup.state::<AppState>();
                let store = state.store.lock().unwrap();
                format!(
                    "{}{}{}",
                    isolation::init_script(&current_effective_for(
                        &app_popup,
                        &store,
                        &popup_account.id
                    )),
                    autofill::init_script(
                        popup_account.email.as_deref(),
                        popup_account.email_autofill,
                        test_home_active(),
                    ),
                    extlink::init_script(&popup_extlink_nonce)
                )
            };
            let mut window_builder = tauri::WebviewWindowBuilder::new(
                &app_popup,
                &auth_label,
                WebviewUrl::External(url),
            )
            .disable_drag_drop_handler()
            .title("Sign in")
            .inner_size(popup_w.max(320.0), popup_h.max(420.0))
            .user_agent(user_agent())
            .initialization_script(popup_init)
            .window_features(features)
            .on_navigation(move |url| {
                if radar::is_signal(url)
                    || autoapprove::is_signal(url)
                    || autoinvite::is_signal(url)
                {
                    return false;
                }
                if extlink::is_signal(url) {
                    // The popup legitimately sits on identity-
                    // provider origins; a foreign iframe origin
                    // still must not signal. Nor may a popup that
                    // outlived a lock/modal spawn a system-browser
                    // tab (real IP) — same gate as account pages.
                    let gated = {
                        let state = app_close.state::<AppState>();
                        *state.locked.lock().unwrap() || *state.modal_open.lock().unwrap()
                    };
                    if !gated && extlink::signal_host_allowed(url, test_home_active()) {
                        if let Some(target) = extlink::parse_signal(url, &popup_nav_nonce) {
                            if let Ok(parsed) = Url::parse(&target) {
                                open_external_system(&app_close, &parsed);
                            }
                        }
                    }
                    return false;
                }
                if url
                    .host_str()
                    .map(|h| h == "muse.ai" || h.ends_with(".muse.ai"))
                    .unwrap_or(false)
                {
                    if oauth_popup {
                        // Connector/MCP callback: let it load in
                        // the popup session; the page closes
                        // itself / notifies the opener, or the
                        // user closes the popup.
                        return true;
                    }
                    if let Some(win) = app_close.get_webview_window(&auth_label_for_close) {
                        let _ = win.close();
                    }
                    if let Some(webview) = app_close.get_webview(&account_label_for_reload) {
                        let _ = webview.reload();
                    }
                    return false;
                }
                // Same silent deny as the account webview: hidden
                // subframes in the auth popup must not spawn
                // system-browser tabs either (issue #1). A data:
                // navigation inside the auth popup is denied
                // outright (phishing page in sign-in chrome);
                // blob:/about:blank subframes stay allowed.
                if url.scheme() == "data" {
                    return false;
                }
                // Inside a connector/MCP OAuth popup the provider
                // flow may hop to its IdP/SSO hosts (and captcha
                // frames) that are neither in-app nor authorize
                // URLs; denying them silently stalls the login.
                // Everything stays in the popup on the account
                // route — nothing leaves to the system browser.
                if oauth_popup && url.scheme() == "https" {
                    return true;
                }
                navigation_allowed(url)
            });
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            {
                window_builder = window_builder.profile_identifier(profile_bytes(&popup_account));
            }
            #[cfg(not(any(target_os = "windows", target_os = "macos")))]
            {
                let state = app_popup.state::<AppState>();
                let store = state.store.lock().unwrap();
                window_builder =
                    window_builder.data_directory(store.account_data_dir(&popup_account.id));
            }
            // Same fixed forwarder proxy + browser args as every other
            // webview, so WebView2 environment options always match.
            // Fail closed: a popup without the proxy would sign in on
            // the real IP, so deny it instead of creating it direct.
            let forwarder_url = app_popup.state::<AppState>().forwarder.proxy_url();
            match validated_forwarder_proxy_url(&forwarder_url) {
                Ok(proxy_url) => window_builder = window_builder.proxy_url(proxy_url),
                Err(_) => return NewWindowResponse::Deny,
            }
            #[cfg(target_os = "windows")]
            {
                let args = app_popup.state::<AppState>().browser_args.clone();
                window_builder = window_builder.additional_browser_args(&args);
            }
            // Downloads from the popup follow the same naming policy
            // as account views instead of the engine default.
            let app_popup_download = app_popup.clone();
            let popup_download_account = popup_account.id.clone();
            window_builder = window_builder.on_download(move |_webview, event| {
                handle_download_event(&app_popup_download, event, Some(&popup_download_account))
            });
            let app_popup_permission = app_popup.clone();
            let popup_permission_account = popup_account.id.clone();
            window_builder = window_builder.on_permission_request(move |webview, kind| {
                let host = webview
                    .url()
                    .ok()
                    .and_then(|url| url.host_str().map(str::to_string));
                handle_permission_request(
                    &app_popup_permission,
                    &popup_permission_account,
                    host.as_deref(),
                    kind,
                )
            });
            match window_builder.build() {
                Ok(window) => {
                    // Recheck after build: a route toggle / lock /
                    // modal landing during build already swept
                    // close_auth_popups before this window was
                    // registered, so it would survive onto a route
                    // (or lock screen) it was not opened under.
                    // A toggle after this recheck sees the
                    // registered window and closes it normally.
                    let state = app_popup.state::<AppState>();
                    let still_allowed = state.route_gate.is_current(popup_generation)
                        && !*state.locked.lock().unwrap()
                        && !*state.modal_open.lock().unwrap()
                        && state.machine.lock().unwrap().traffic_allowed();
                    if still_allowed {
                        NewWindowResponse::Create { window }
                    } else {
                        let _ = window.close();
                        NewWindowResponse::Deny
                    }
                }
                Err(_) => NewWindowResponse::Deny,
            }
        })
        .on_download({
            let download_account = account.id.clone();
            move |_webview, event| {
                handle_download_event(&app_download, event, Some(&download_account))
            }
        })
        .on_permission_request({
            let app_permission = app.clone();
            let account_permission = account.id.clone();
            move |webview, kind| {
                let host = webview
                    .url()
                    .ok()
                    .and_then(|url| url.host_str().map(str::to_string));
                handle_permission_request(
                    &app_permission,
                    &account_permission,
                    host.as_deref(),
                    kind,
                )
            }
        })
        .on_page_load(move |webview, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                // Authoritative isolation reassert: boot always
                // uses the embedded config (stored envelopes are
                // ignored, replay-proof), so push the current
                // config live after every load instead of letting
                // a stale embedded timezone stand for the session.
                {
                    let state = app_load.state::<AppState>();
                    let store = state.store.lock().unwrap();
                    let eff = current_effective_for(&app_load, &store, &account_id);
                    drop(store);
                    let _ = webview.eval(isolation::reassert_script(&eff));
                }
                // Only muse.ai pages become last_url (see
                // is_account_page_url): auth-provider URLs carry
                // OAuth parameters and must not persist or reopen.
                if is_account_page_url(payload.url()) {
                    let url = payload.url().to_string();
                    let state = app_load.state::<AppState>();
                    let mut store = state.store.lock().unwrap();
                    if let Some(account) =
                        store.state.accounts.iter_mut().find(|a| a.id == account_id)
                    {
                        if account.last_url.as_deref() != Some(url.as_str()) {
                            account.last_url = Some(url);
                            let _ = store.save_state_best_effort();
                        }
                    }
                }
                // Re-assert the live autofill value after every
                // load: the init script's baked seed can be stale
                // (webviews outlive e-mail changes), and this eval
                // is what makes save -> reload -> filled reliable.
                refresh_autofill_for(&app_load, &account_id);
                // Heal a stale auto-approve flag seed the same way:
                // the stored per-account setting wins on every load.
                refresh_auto_approve(&app_load, &account_id);
                emit_state(&app_load);
            }
        });

    {
        let store = state.store.lock().unwrap();
        builder = apply_profile(builder, &store, account);
    }
    // Fail closed: never create an account webview without the
    // forwarder proxy (see validated_forwarder_proxy_url).
    let forwarder_url = state.forwarder.proxy_url();
    builder = builder.proxy_url(validated_forwarder_proxy_url(&forwarder_url)?);
    #[cfg(target_os = "windows")]
    {
        builder = builder.additional_browser_args(&state.browser_args);
    }

    let bounds = *state.bounds.lock().unwrap();
    let webview = match window.add_child(
        builder,
        LogicalPosition::new(bounds.x, bounds.y),
        LogicalSize::new(bounds.width, bounds.height),
    ) {
        Ok(webview) => webview,
        Err(e) => {
            // Concurrent creators (switch + route-apply ensure) can
            // both pass the existence check; the loser must not
            // report failure for a webview that now exists.
            if app.get_webview(&label).is_some() {
                return Ok(());
            }
            return Err(format!("Could not create the account view: {e}"));
        }
    };

    let _ = webview.set_zoom(zoom.clamp(0.5, 1.5));
    let active_id = {
        let store = state.store.lock().unwrap();
        store.state.active_account_id.clone()
    };
    let modal_open = *state.modal_open.lock().unwrap();
    let locked = *state.locked.lock().unwrap();
    let traffic_allowed = state.machine.lock().unwrap().traffic_allowed() && !locked;
    if modal_open || !traffic_allowed || active_id.as_deref() != Some(account.id.as_str()) {
        let _ = webview.hide();
    } else {
        let _ = webview.set_focus();
    }
    Ok(())
}

/// Make sure every account has its (single, permanent) webview.
/// Returns the labels that already existed, so callers can reload those
/// after a route change without double-loading fresh ones.
fn ensure_account_webviews(app: &AppHandle) -> Result<Vec<String>, String> {
    let (mut accounts, active_account_id) = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        (
            store.state.accounts.clone(),
            store.state.active_account_id.clone(),
        )
    };
    // Active account first: at startup every awake account loads, but
    // the visible one must not queue behind background accounts.
    // Awake accounts stay loaded by design (radar/broadcast); Sleep
    // is the user's RAM control.
    accounts.sort_by_key(|a| Some(&a.id) != active_account_id.as_ref());
    let mut existing = Vec::new();
    for account in &accounts {
        if account.sleeping {
            continue; // no webview, no memory; profile stays on disk
        }
        if app.get_webview(&account_label(&account.id)).is_some() {
            existing.push(account_label(&account.id));
        } else {
            create_account_webview(app, account)?;
        }
    }
    Ok(existing)
}

/// Hide every account webview. Combined with the forwarder in Blocked
/// mode this is the fail-closed state: pages neither show nor load.
/// Close every sign-in popup window. Popups are separate windows:
/// hiding account webviews left them visible and interactive over
/// the lock screen / a modal / a blocked route.
fn close_auth_popups(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with("auth-") {
            let _ = window.close();
        }
    }
}

fn hide_account_webviews(app: &AppHandle) {
    let accounts = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.accounts.clone()
    };
    // Collect first, persist once after the loop: save_state is a
    // full pretty-JSON atomic write, and this runs on every
    // modal/lock/route hide — per account it was N full writes,
    // even when no last_url had actually changed.
    let mut last_urls: Vec<(String, String)> = Vec::new();
    for account in &accounts {
        if let Some(webview) = app.get_webview(&account_label(&account.id)) {
            if let Ok(url) = webview.url() {
                if is_account_page_url(&url) {
                    last_urls.push((account.id.clone(), url.to_string()));
                }
            }
            let _ = webview.hide();
        }
    }
    if last_urls.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    let mut changed = false;
    for (id, url) in last_urls {
        if let Some(stored) = store.state.accounts.iter_mut().find(|a| a.id == id) {
            if stored.last_url.as_deref() != Some(url.as_str()) {
                stored.last_url = Some(url);
                changed = true;
            }
        }
    }
    if changed {
        let _ = store.save_state_best_effort();
    }
}

/// Show the active account webview if traffic is allowed and no modal is
/// open; hide all others.
fn show_active_account_webview(app: &AppHandle) {
    let state = app.state::<AppState>();
    let modal_open = *state.modal_open.lock().unwrap();
    let locked = *state.locked.lock().unwrap();
    let traffic_allowed = state.machine.lock().unwrap().traffic_allowed() && !locked;
    let bounds = *state.bounds.lock().unwrap();
    let (accounts, active_id) = {
        let store = state.store.lock().unwrap();
        (
            store.state.accounts.clone(),
            store.state.active_account_id.clone(),
        )
    };
    for account in &accounts {
        if let Some(webview) = app.get_webview(&account_label(&account.id)) {
            if traffic_allowed && !modal_open && active_id.as_deref() == Some(account.id.as_str()) {
                let _ = webview.set_position(LogicalPosition::new(bounds.x, bounds.y));
                let _ = webview.set_size(LogicalSize::new(bounds.width, bounds.height));
                let _ = webview.show();
                let _ = webview.set_focus();
            } else {
                let _ = webview.hide();
            }
        }
    }
}

/// Push the current effective isolation config into every existing
/// account page and (optionally) reload them so the new timezone /
/// language / geolocation values apply. Webviews are never recreated
/// for this; boot uses the embedded config and the reassert after
/// load re-pushes the current config live.
fn refresh_isolation(app: &AppHandle, reload: bool) {
    refresh_isolation_for(app, reload, None);
}

/// `only_labels` restricts the push to webviews that already existed
/// before a route change; freshly created ones already embed the
/// current config and must not be reloaded mid-first-load.
fn refresh_isolation_for(app: &AppHandle, reload: bool, only_labels: Option<&[String]>) {
    // Per account: microphone/camera state in the config differs by
    // account, so each page gets its own script.
    let (scripts, traffic_allowed) = {
        let state = app.state::<AppState>();
        let traffic_allowed = state.machine.lock().unwrap().traffic_allowed();
        let store = state.store.lock().unwrap();
        let scripts: Vec<(String, String)> = store
            .state
            .accounts
            .iter()
            .filter(|account| {
                only_labels
                    .map(|labels| labels.contains(&account_label(&account.id)))
                    .unwrap_or(true)
            })
            .map(|account| {
                let eff = current_effective_for(app, &store, &account.id);
                (
                    account.id.clone(),
                    // Reload rides inside the same eval as the live
                    // apply; boot then uses the embedded config and
                    // the post-load reassert pushes current values.
                    if reload && traffic_allowed {
                        isolation::update_and_reload_script(&eff)
                    } else {
                        isolation::update_script(&eff)
                    },
                )
            })
            .collect();
        (scripts, traffic_allowed)
    };
    let _ = traffic_allowed;
    for (account_id, script) in &scripts {
        if let Some(webview) = app.get_webview(&account_label(account_id)) {
            let _ = webview.eval(script);
        }
    }
}

/// Push the current per-account e-mail autofill value into loaded
/// pages. Same delivery as isolation: eval + the init script reads
/// localStorage on reload; webviews are never recreated.
fn refresh_autofill(app: &AppHandle) {
    refresh_autofill_for(app, "");
}

/// `only_account` restricts the push to one account (page-load
/// reassert: eval'ing every account page on every load woke
/// hidden pages for a value that had not changed). Empty = all
/// (an e-mail edit, where the value really changed).
fn refresh_autofill_for(app: &AppHandle, only_account: &str) {
    let scripts: Vec<(String, String)> = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store
            .state
            .accounts
            .iter()
            .filter(|account| only_account.is_empty() || account.id == only_account)
            .map(|account| {
                (
                    account.id.clone(),
                    autofill::update_script(
                        account.email.as_deref(),
                        account.email_autofill,
                        test_home_active(),
                    ),
                )
            })
            .collect()
    };
    for (account_id, script) in &scripts {
        if let Some(webview) = app.get_webview(&account_label(account_id)) {
            let _ = webview.eval(script);
        }
    }
}

fn set_phase(app: &AppHandle, event: Event) -> Phase {
    let state = app.state::<AppState>();
    let phase = state.machine.lock().unwrap().apply(event);
    phase
}

fn set_message(app: &AppHandle, message: Option<String>) {
    let state = app.state::<AppState>();
    *state.message.lock().unwrap() = message;
}

/// App UI language for backend messages that follow it ("en" | "id").
fn ui_lang(store: &Store) -> &'static str {
    match store.state.ui_language.as_deref() {
        Some("id") => "id",
        _ => "en",
    }
}

/// What the window close button does. Close-to-tray is opt-in
/// (default off); even when opted in, a missing tray icon means
/// quit — the app must never hide into invisibility with no way
/// back (Linux without a StatusNotifier host). Relaunching the
/// app (single-instance) and the first-hide notification are
/// the extra rescue paths for a tray that exists but is not
/// displayed by the desktop.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum CloseAction {
    HideToTray,
    Quit,
}

fn close_action(close_to_tray: bool, tray_available: bool) -> CloseAction {
    if close_to_tray && tray_available {
        CloseAction::HideToTray
    } else {
        CloseAction::Quit
    }
}

/// Whether the native keep-alive poke is due for one
/// account: its page timers may be throttled by the engine
/// (hidden window, minimized, or a non-active hidden
/// webview), and the auto-approve gates could actually open
/// (unlocked, route traffic allowed). For the active account
/// in a visible window the page's own interval is
/// authoritative; while locked/blocked a scan cannot click
/// anyway, so poking would burn battery for nothing.
fn keep_alive_poke_due(
    window_visible: bool,
    window_minimized: bool,
    locked: bool,
    traffic_allowed: bool,
    is_active_account: bool,
) -> bool {
    // Non-active accounts are hidden webviews even in a
    // visible window, so their timers throttle the same way;
    // the active account only needs the poke while the whole
    // window is hidden/minimized.
    (!window_visible || window_minimized || !is_active_account) && !locked && traffic_allowed
}

/// Accounts the keep-alive poke may wake: awake and with
/// auto-approve on. Sleeping accounts have no live page to
/// scan, and an opted-out account must not be scanned at all.
fn keep_alive_targets<'a>(
    accounts: impl IntoIterator<Item = (&'a str, bool, bool)>,
) -> Vec<&'a str> {
    accounts
        .into_iter()
        .filter(|(_, sleeping, enabled)| !sleeping && *enabled)
        .map(|(id, _, _)| id)
        .collect()
}

/// First-hide notification copy (title, body) in the app UI
/// language: hiding to tray keeps auto-approve/agents running,
/// says how to restore (tray menu Show — left-click only
/// restores on Windows; macOS/Linux open the menu) and how to
/// quit fully, and states the RAM/battery cost.
fn tray_hide_notice(lang: &str) -> (&'static str, &'static str) {
    if lang == "id" {
        (
            "Muse Deck masih berjalan di tray",
            "Auto-approve dan agenmu tetap berjalan. Untuk menampilkan jendela lagi, pilih Tampilkan Muse Deck dari menu ikon tray (atau buka lagi aplikasinya). Untuk keluar sepenuhnya, pilih Keluar sepenuhnya (hentikan auto-approve) dari menu itu. Selama berjalan di tray, aplikasi memakai RAM dan baterai.",
        )
    } else {
        (
            "Muse Deck is still running in the tray",
            "Auto-approve and your agents keep running. To bring the window back, choose Show Muse Deck from the tray icon menu (or reopen the app). To quit fully, choose Quit fully (stop auto-approve) from that menu. While it runs in the tray it uses RAM and battery.",
        )
    }
}

/// Tray menu labels in the app UI language: show / toggle VPN /
/// lock now / quit. The tray is shell UI, so it follows
/// ui_language like every other shell string — never the
/// privacy-isolation language pages see. Quit spells out that
/// it stops auto-approve: with close-to-tray on, this menu item
/// is the only full exit, so it must not read as "close".
fn tray_labels(lang: &str) -> [&'static str; 4] {
    if lang == "id" {
        [
            "Tampilkan Muse Deck",
            "Nyalakan atau matikan VPN",
            "Kunci sekarang",
            "Keluar sepenuhnya (hentikan auto-approve)",
        ]
    } else {
        [
            "Show Muse Deck",
            "Toggle VPN",
            "Lock now",
            "Quit fully (stop auto-approve)",
        ]
    }
}

/// Tray tooltip in the app UI language.
fn tray_tooltip(
    lang: &str,
    locked: bool,
    phase: Phase,
    route_kind: &str,
    public_ip: Option<&str>,
) -> String {
    let id = lang == "id";
    if locked {
        return if id {
            "Muse Deck — terkunci".to_string()
        } else {
            "Muse Deck — locked".to_string()
        };
    }
    match phase {
        Phase::Connected => format!(
            "Muse Deck — {} {}{}",
            match route_kind {
                "manual" => "proxy",
                "xray" => "VLESS/VMess",
                "ssh" => {
                    if id {
                        "tunnel SSH"
                    } else {
                        "SSH tunnel"
                    }
                }
                _ => "VPN",
            },
            if id { "tersambung" } else { "connected" },
            public_ip.map(|ip| format!(" ({ip})")).unwrap_or_default()
        ),
        Phase::Connecting => {
            if id {
                "Muse Deck — menyambung…".to_string()
            } else {
                "Muse Deck — connecting…".to_string()
            }
        }
        Phase::Failed => {
            if id {
                "Muse Deck — rute diblokir (fail-closed)".to_string()
            } else {
                "Muse Deck — route blocked (fail-closed)".to_string()
            }
        }
        Phase::Off => {
            if id {
                "Muse Deck — langsung tanpa VPN".to_string()
            } else {
                "Muse Deck — Direct".to_string()
            }
        }
    }
}

fn build_tray_menu(app: &AppHandle, lang: &str) -> Option<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};
    let labels = tray_labels(lang);
    let show = MenuItem::with_id(app, "show", labels[0], true, None::<&str>).ok()?;
    let toggle = MenuItem::with_id(app, "toggle-vpn", labels[1], true, None::<&str>).ok()?;
    let lock = MenuItem::with_id(app, "lock", labels[2], true, None::<&str>).ok()?;
    let quit = MenuItem::with_id(app, "quit", labels[3], true, None::<&str>).ok()?;
    Menu::with_items(app, &[&show, &toggle, &lock, &quit]).ok()
}

/// Re-label the live tray menu after a UI-language change.
/// Best-effort like tray creation: no tray (e.g. Linux without a
/// StatusNotifier host) is a no-op, never an error path.
fn refresh_tray_menu(app: &AppHandle, lang: &str) {
    if let Some(tray) = app.tray_by_id("main") {
        if let Some(menu) = build_tray_menu(app, lang) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

/// Probe the public IP through a throwaway forwarder set to
/// `upstream` — the exact code path account pages use (SOCKS5
/// greeting, domain forwarded unresolved, upstream dial with its
/// credentials), without unblocking the real forwarder first.
/// Probing the engine/manual proxy directly proved a different
/// path than the page's: a forwarder-side failure (oversized
/// SOCKS credentials, HTTP CONNECT shape, bracketed host) could
/// still flip the route to Connected with dead pages, and the
/// monitor's later forwarder probes failing never dropped a
/// manual/Xray/SSH route.
fn probe_via_upstream(upstream: &Upstream) -> Result<String, String> {
    let probe_forwarder = Forwarder::start()?;
    probe_forwarder.set_mode(upstream.clone());
    ip::probe_public_ip(Some(&probe_forwarder.proxy_url()))
}

/// Prove an upstream actually carries traffic and changed the
/// public IP, through the forwarder path (see above).
fn verify_upstream_route(
    state: &AppState,
    upstream: Upstream,
    what: &str,
) -> Result<(Upstream, Option<String>), String> {
    let route_ip = probe_via_upstream(&upstream)
        .map_err(|e| format!("The {what} is up but traffic does not flow through it yet. {e}"))?;
    let mut direct_ip = state.direct_ip.lock().unwrap().clone();
    // Cross-family answers prove nothing (a dual-stack direct
    // connection answers v4 to one probe and its own v6 to the
    // other). Re-baseline direct in the route's family and
    // compare like with like; if that family cannot be probed
    // directly, the route stays unproven (fail closed).
    if let Some(direct) = &direct_ip {
        if !route::same_ip_family(direct, &route_ip) {
            let route_is_v6 = route_ip
                .parse::<std::net::IpAddr>()
                .map(|ip| ip.is_ipv6())
                .unwrap_or(false);
            match ip::probe_public_ip_family(None, route_is_v6) {
                Ok(family_direct) => {
                    *state.direct_ip.lock().unwrap() = Some(family_direct.clone());
                    direct_ip = Some(family_direct);
                }
                Err(_) => {
                    return Err(format!(
                        "Muse Deck could not check your real {} public IP, so it cannot prove this route changed it. Account traffic stays blocked. Check the connection and try again, or switch to Direct.",
                        if route_is_v6 { "IPv6" } else { "IPv4" }
                    ));
                }
            }
        }
    }
    if !route::ip_proves_route_change(direct_ip.as_deref(), &route_ip) {
        return Err(format!(
            "The public IP did not change ({route_ip}), so the {what} is not actually carrying traffic. Account traffic stays blocked."
        ));
    }
    Ok((upstream, Some(route_ip)))
}

/// Prove a loopback SOCKS5 upstream (Xray/SSH) actually carries
/// traffic and changed the public IP — the same fail-closed proof
/// the WireGuard route requires before unblocking.
fn verify_local_socks_route(
    state: &AppState,
    socks_port: u16,
    what: &str,
) -> Result<(Upstream, Option<String>), String> {
    verify_upstream_route(
        state,
        Upstream::Socks5 {
            host: "127.0.0.1".to_string(),
            port: socks_port,
            username: String::new(),
            password: String::new(),
        },
        what,
    )
}

/// Refresh the direct-IP baseline and report whether one is
/// known. Without a baseline, "the IP changed" cannot be
/// proven, so non-direct routes must fail closed instead of
/// trusting any exit IP the route happens to present.
fn ensure_direct_baseline(state: &AppState) -> bool {
    // Refresh on every connect, not just the first: the baseline is
    // the leak reference, and a stale one (network changed, ISP
    // rotated the address) makes a leaking route look "changed"
    // forever. A failed refresh keeps the previous baseline rather
    // than dropping to the weaker unknown-baseline path.
    if let Ok(direct) = ip::probe_public_ip_quick(None) {
        *state.direct_ip.lock().unwrap() = Some(direct);
        return true;
    }
    if state.direct_ip.lock().unwrap().is_some() {
        return true;
    }
    // No baseline yet (first connect / restart) and the quick
    // probe failed: one full-timeout attempt before giving up,
    // so a slow echo service does not strand a working route.
    if let Ok(direct) = ip::probe_public_ip(None) {
        *state.direct_ip.lock().unwrap() = Some(direct);
        return true;
    }
    false
}

const NO_BASELINE_MESSAGE: &str = "Muse Deck could not check your real public IP first, so it cannot prove this route changed it. Account traffic stays blocked. Check the connection and try again, or switch to Direct.";

/// Write a probed public IP only if the route generation it was
/// probed under is still current, atomically against a newer
/// request registering. A bare is_current check then write let a
/// toggle landing between them display the old route's IP as the
/// new route's (e.g. VPN IP shown while already Direct).
fn write_public_ip_if_current(state: &AppState, generation: u64, ip: String) {
    state.route_gate.run_if_current(generation, || {
        *state.public_ip.lock().unwrap() = Some(ip);
    });
}

/// Install a verified tunnel engine only if this attempt is still
/// the newest route request. The generation check runs while
/// holding the engine lock, and the Direct escape takes the engine
/// under the same lock: either the install happens first and
/// Direct stops the installed engine, or Direct's request bumps
/// the generation first and the stale tunnel is handed back to be
/// stopped — never left running behind a Direct route.
fn install_engine(
    state: &AppState,
    generation: u64,
    engine: tunnel::Engine,
) -> Result<(), tunnel::Engine> {
    let mut slot = state.engine.lock().unwrap();
    if !state.route_gate.is_current(generation) {
        return Err(engine);
    }
    *slot = Some(engine);
    Ok(())
}

/// Take the installed engine only if this attempt is still the
/// newest request, atomically against a newer request registering
/// (route gate). Without this, a stale Direct apply could stop
/// the engine a newer VPN apply just installed, then discover it
/// was superseded and leave a Connected phase pointing at a dead
/// tunnel. The caller stops the taken engine outside the gate.
/// Err(()) means superseded: touch nothing.
fn take_engine_if_current(state: &AppState, generation: u64) -> Result<Option<tunnel::Engine>, ()> {
    state
        .route_gate
        .run_if_current(generation, || state.engine.lock().unwrap().take())
        .ok_or(())
}

/// Apply a route end to end. Non-direct attempts are serialized by
/// `route_lock`; Direct runs immediately (see `request_route`).
/// A generation check keeps a superseded attempt from ever
/// unblocking traffic on its route.
fn apply_route(app: &AppHandle, pref: RoutePref, generation: u64) {
    let state = app.state::<AppState>();
    let superseded = |state: &AppState| !state.route_gate.is_current(generation);
    // The desired route was already persisted by request_route,
    // atomically with the generation bump (route gate). An apply
    // never re-persists: a stale apply writing its preference
    // after a newer request persisted is exactly how a restart
    // used to restore the superseded route.
    //
    // The initial phase/message/block/hide runs under the gate
    // with the generation rechecked inside it, so a superseded
    // apply cannot clobber the newer route's phase or forwarder
    // (e.g. re-block a Direct route that already flipped).
    let started = state.route_gate.run_if_current(generation, || {
        if pref.is_direct() {
            set_phase(app, Event::BeginDirect);
        } else {
            set_phase(app, Event::BeginConnect);
        }
        // Keep an automatic-reconnect notice visible while it runs; any
        // other stale message is cleared. Success/failure overwrite it.
        let keep_reconnect_notice = state
            .message
            .lock()
            .unwrap()
            .as_deref()
            .map(|m| m.starts_with("Reconnecting"))
            .unwrap_or(false);
        if !keep_reconnect_notice {
            set_message(app, None);
        }
        // Block first: the forwarder rejects everything and aborts live
        // connections, and account pages hide. Webviews themselves are
        // never destroyed for a route change.
        state.forwarder.set_mode(Upstream::Blocked);
        hide_account_webviews(app);
    });
    if started.is_none() {
        return;
    }
    emit_state(app);

    let result: Result<(Upstream, Option<String>), String> = (|| {
        match &pref {
            RoutePref::Direct => {
                match take_engine_if_current(&state, generation) {
                    Ok(Some(mut tunnel)) => tunnel.stop(),
                    Ok(None) => {}
                    Err(()) => return Err("__superseded__".to_string()),
                }
                // No synchronous IP probe here: Direct is the
                // explicit "use my real connection now" escape, and
                // probing three echo endpoints could pause account
                // pages for tens of seconds on a slow network —
                // the fail-closed placeholder this mode exists to
                // leave. The public IP is refreshed in the
                // background after traffic is unblocked (see the
                // success path); until then it honestly shows as
                // unavailable rather than a stale address.
                Ok((Upstream::Direct, None))
            }
            RoutePref::Vpn => {
                let (profile_id, conf_text) = {
                    let store = state.store.lock().unwrap();
                    let Some(profile_id) = store.state.selected_profile_id.clone() else {
                        return Err(
                            "Import a WireGuard .conf profile first, then turn the VPN on."
                                .to_string(),
                        );
                    };
                    let conf_text = match store.vault_get(&profile_id) {
                        Ok(Some(text)) => text,
                        Ok(None) => {
                            return Err("The selected VPN profile is missing its stored config. Use Re-import .conf on that profile to restore it.".to_string());
                        }
                        Err(_) => {
                            // Undecryptable stored config (e.g. sealed
                            // by v0.1.4's mock keychain). Retrying can
                            // never fix this; re-importing once can.
                            let name = store
                                .state
                                .profiles
                                .iter()
                                .find(|p| p.id == profile_id)
                                .map(|p| p.name.clone())
                                .unwrap_or_else(|| "This profile".to_string());
                            return Err(format!(
                                "\u{201c}{name}\u{201d} was stored by an older version and can no longer be decrypted. Click Re-import .conf on that profile and pick the same .conf file once — after that it survives restarts."
                            ));
                        }
                    };
                    (profile_id, conf_text)
                };
                let _ = profile_id;
                let parsed = wgconf::parse_wireguard_conf(&conf_text).map_err(|e| e.0)?;

                // A stale attempt must not spend probe time (or
                // stop the live engine) once a newer request —
                // e.g. the Direct escape — has superseded it.
                if superseded(&state) {
                    return Err("__superseded__".to_string());
                }
                // Baseline direct IP before the tunnel exists.
                if !ensure_direct_baseline(&state) {
                    return Err(NO_BASELINE_MESSAGE.to_string());
                }
                if superseded(&state) {
                    return Err("__superseded__".to_string());
                }
                match take_engine_if_current(&state, generation) {
                    Ok(Some(mut old)) => old.stop(),
                    Ok(None) => {}
                    Err(()) => return Err("__superseded__".to_string()),
                }
                let socks_port = tunnel::pick_socks_port()?;
                let runtime_conf =
                    wgconf::build_wireproxy_conf(&parsed, socks_port).map_err(|e| e.0)?;
                let runtime_dir = {
                    let store = state.store.lock().unwrap();
                    store.runtime_dir()
                };
                let mut tunnel =
                    tunnel::Tunnel::start(app, &runtime_dir, &runtime_conf, socks_port)?;
                if superseded(&state) {
                    tunnel.stop();
                    return Err("__superseded__".to_string());
                }
                // Verify through the forwarder path pages use,
                // not straight at the tunnel SOCKS port.
                let verified = verify_local_socks_route(&state, socks_port, "VPN tunnel");
                // The socks port was picked before the engine
                // bound it (TOCTOU): if something else grabbed it
                // and the engine died on bind, a probe through the
                // squatter must not install a dead engine as the
                // verified route.
                if tunnel.process_exited() {
                    tunnel.stop();
                    return Err(
                        "The VPN engine stopped while connecting. Account traffic stays blocked. Try again."
                            .to_string(),
                    );
                }
                let verified = match verified {
                    Ok(verified) => verified,
                    Err(message) => {
                        tunnel.stop();
                        return Err(message);
                    }
                };
                if let Err(mut stale) =
                    install_engine(&state, generation, tunnel::Engine::Wireproxy(tunnel))
                {
                    stale.stop();
                    return Err("__superseded__".to_string());
                }
                Ok(verified)
            }
            RoutePref::Manual {
                proxy_type,
                host,
                port,
                username,
            } => {
                if superseded(&state) {
                    return Err("__superseded__".to_string());
                }
                match take_engine_if_current(&state, generation) {
                    Ok(Some(mut tunnel)) => tunnel.stop(),
                    Ok(None) => {}
                    Err(()) => return Err("__superseded__".to_string()),
                }
                if !ensure_direct_baseline(&state) {
                    return Err(NO_BASELINE_MESSAGE.to_string());
                }
                if superseded(&state) {
                    return Err("__superseded__".to_string());
                }
                let password = {
                    let store = state.store.lock().unwrap();
                    match store.vault_get(MANUAL_PASSWORD_KEY) {
                        // Host-bound: a password saved for a
                        // different proxy setting is never sent
                        // to this host (fail closed, re-enter).
                        Ok(stored) => store::manual_password_for(
                            stored.as_deref(),
                            proxy_type,
                            host,
                            *port,
                            username,
                            ui_lang(&store),
                        )?,
                        Err(_) => {
                            return Err(
                                "The saved manual-proxy password can no longer be decrypted. Enter it again in the manual proxy form and apply."
                                    .to_string(),
                            );
                        }
                    }
                };
                // Unknown types / crafted hosts fail closed
                // instead of silently becoming SOCKS5 or dialing
                // something the live form would reject (hand-edited
                // state, backup from another machine). SOCKS5
                // credentials are length-prefixed bytes: over 255
                // the forwarder could never authenticate, however
                // a direct probe might have fared.
                if !route::manual_route_valid(proxy_type, host, *port)
                    || username.len() > 255
                    || (proxy_type == "socks5" && password.len() > 255)
                {
                    return Err(
                        "That manual proxy setting is not valid. Check the type, host, port, and credentials, then apply again. Account traffic stays blocked."
                            .to_string(),
                    );
                }
                // IPv6 literals need brackets in a URL but not when
                // dialing; validation allows the bare form.
                let bare_host = host.trim().trim_start_matches('[').trim_end_matches(']');
                let upstream = if proxy_type == "http" {
                    Upstream::Http {
                        host: bare_host.to_string(),
                        port: *port,
                        username: username.clone(),
                        password: password.clone(),
                    }
                } else {
                    Upstream::Socks5 {
                        host: bare_host.to_string(),
                        port: *port,
                        username: username.clone(),
                        password: password.clone(),
                    }
                };
                // Verify through the forwarder path pages use,
                // with the exact upstream that will be installed.
                verify_upstream_route(&state, upstream, "manual proxy")
            }
            RoutePref::Xray { profile_id } => {
                let (meta, link_text, lang) = {
                    let store = state.store.lock().unwrap();
                    let Some(meta) = store
                        .state
                        .alt_profiles
                        .iter()
                        .find(|p| &p.id == profile_id)
                        .cloned()
                    else {
                        return Err(
                            "That VLESS/VMess profile no longer exists. Add it again under Other route options."
                                .to_string(),
                        );
                    };
                    // Kind must match the route (crafted state): an
                    // SSH profile's secret is not a VLESS link.
                    if meta.kind == "ssh" {
                        return Err(
                            "That profile is an SSH profile, not VLESS/VMess. Pick the right route under Other route options."
                                .to_string(),
                        );
                    }
                    let link_text = match store.vault_get(profile_id) {
                        Ok(Some(text)) => text,
                        _ => {
                            return Err(format!(
                                "The stored link for \u{201c}{}\u{201d} is missing or can no longer be decrypted. Delete that profile and paste the link again.",
                                meta.name
                            ));
                        }
                    };
                    (meta, link_text, ui_lang(&store))
                };
                let parsed = altroute::parse_link(&link_text, lang)?;
                // A stale attempt must not spend probe time (or
                // stop the live engine) once a newer request —
                // e.g. the Direct escape — has superseded it.
                if superseded(&state) {
                    return Err("__superseded__".to_string());
                }
                if !ensure_direct_baseline(&state) {
                    return Err(NO_BASELINE_MESSAGE.to_string());
                }
                if superseded(&state) {
                    return Err("__superseded__".to_string());
                }
                match take_engine_if_current(&state, generation) {
                    Ok(Some(mut old)) => old.stop(),
                    Ok(None) => {}
                    Err(()) => return Err("__superseded__".to_string()),
                }
                let socks_port = tunnel::pick_socks_port()?;
                let config = altroute::build_xray_config(&parsed, socks_port).to_string();
                let runtime_dir = {
                    let store = state.store.lock().unwrap();
                    store.runtime_dir()
                };
                let mut engine = tunnel::XrayTunnel::start(app, &runtime_dir, &config, socks_port)?;
                if superseded(&state) {
                    engine.stop();
                    return Err("__superseded__".to_string());
                }
                match verify_local_socks_route(&state, socks_port, &meta.summary) {
                    Ok(result) => {
                        // Port TOCTOU / dead session: a probe
                        // through a squatter on the picked port
                        // must not install a dead engine.
                        if engine.process_exited() {
                            engine.stop();
                            return Err(
                                "The Xray engine stopped while connecting. Account traffic stays blocked. Try again."
                                    .to_string(),
                            );
                        }
                        if let Err(mut stale) =
                            install_engine(&state, generation, tunnel::Engine::Xray(engine))
                        {
                            stale.stop();
                            return Err("__superseded__".to_string());
                        }
                        Ok(result)
                    }
                    Err(message) => {
                        engine.stop();
                        Err(message)
                    }
                }
            }
            RoutePref::Ssh { profile_id } => {
                let (meta, secret_text, lang) = {
                    let store = state.store.lock().unwrap();
                    let Some(meta) = store
                        .state
                        .alt_profiles
                        .iter()
                        .find(|p| &p.id == profile_id)
                        .cloned()
                    else {
                        return Err(
                            "That SSH profile no longer exists. Add it again under Other route options."
                                .to_string(),
                        );
                    };
                    if meta.kind != "ssh" {
                        return Err(
                            "That profile is not an SSH profile. Pick the right route under Other route options."
                                .to_string(),
                        );
                    }
                    let secret_text = match store.vault_get(profile_id) {
                        Ok(Some(text)) => text,
                        _ => {
                            return Err(format!(
                                "The stored SSH login for \u{201c}{}\u{201d} is missing or can no longer be decrypted. Delete that profile and add it again.",
                                meta.name
                            ));
                        }
                    };
                    (meta, secret_text, ui_lang(&store))
                };
                let secret: sshroute::SshSecret =
                    serde_json::from_str(&secret_text).map_err(|_| {
                        "The stored SSH login is damaged. Delete that profile and add it again."
                            .to_string()
                    })?;
                let username = meta.username.clone().unwrap_or_default();
                // A stale attempt must not spend probe time (or
                // stop the live engine) once a newer request —
                // e.g. the Direct escape — has superseded it.
                if superseded(&state) {
                    return Err("__superseded__".to_string());
                }
                if !ensure_direct_baseline(&state) {
                    return Err(NO_BASELINE_MESSAGE.to_string());
                }
                if superseded(&state) {
                    return Err("__superseded__".to_string());
                }
                match take_engine_if_current(&state, generation) {
                    Ok(Some(mut old)) => old.stop(),
                    Ok(None) => {}
                    Err(()) => return Err("__superseded__".to_string()),
                }
                let socks_port = tunnel::pick_socks_port()?;
                let (mut engine, fingerprint) =
                    tauri::async_runtime::block_on(sshroute::connect_ssh(
                        &meta.host,
                        meta.port,
                        &username,
                        &secret,
                        meta.host_key_fingerprint.clone(),
                        socks_port,
                        lang,
                    ))?;
                if superseded(&state) {
                    engine.stop();
                    return Err("__superseded__".to_string());
                }
                // Trust on first use: remember the fingerprint so a
                // later change blocks loudly instead of passing.
                if meta.host_key_fingerprint.is_none() {
                    let mut store = state.store.lock().unwrap();
                    if let Some(stored) = store
                        .state
                        .alt_profiles
                        .iter_mut()
                        .find(|p| &p.id == profile_id)
                    {
                        stored.host_key_fingerprint = Some(fingerprint);
                        let _ = store.save_state_best_effort();
                    }
                }
                match verify_local_socks_route(&state, socks_port, "SSH tunnel") {
                    Ok(result) => {
                        // Port TOCTOU / dead session: a probe
                        // through a squatter on the picked port
                        // must not install a dead engine.
                        if engine.process_exited() {
                            engine.stop();
                            return Err(
                                "The SSH tunnel stopped while connecting. Account traffic stays blocked. Try again."
                                    .to_string(),
                            );
                        }
                        if let Err(mut stale) =
                            install_engine(&state, generation, tunnel::Engine::Ssh(engine))
                        {
                            stale.stop();
                            return Err("__superseded__".to_string());
                        }
                        Ok(result)
                    }
                    Err(message) => {
                        engine.stop();
                        Err(message)
                    }
                }
            }
        }
    })();

    // Every terminal flip below rechecks the generation inside
    // the route gate, immediately before touching the forwarder
    // or phase, atomically against a newer request registering.
    // A bare check here followed by the flip was the C1 race: a
    // toggle-off landing between them blocked traffic, then the
    // stale Direct apply flipped the forwarder to the real IP.
    let was_reconnecting = state
        .message
        .lock()
        .unwrap()
        .as_deref()
        .map(|m| m.starts_with("Reconnecting"))
        .unwrap_or(false);
    match result {
        Ok((upstream, public_ip)) => {
            // Locked is decided inside the same gated section:
            // lock_app sets `locked` before blocking, so either
            // this section sees it and never flips, or the flip
            // lands first and lock_app blocks right after.
            enum Flip {
                Flipped,
                Locked,
            }
            let flip = state.route_gate.run_if_current(generation, || {
                if *state.locked.lock().unwrap() {
                    // Locked: account traffic stays blocked whatever
                    // the route result was. Unlocking re-applies
                    // the route and re-verifies.
                    state.forwarder.set_mode(Upstream::Blocked);
                    hide_account_webviews(app);
                    close_auth_popups(app);
                    set_phase(app, Event::BeginConnect);
                    set_message(
                        app,
                        Some("Locked. Unlock Muse Deck to restore the route.".to_string()),
                    );
                    return Flip::Locked;
                }
                *state.public_ip.lock().unwrap() = public_ip;
                if pref.is_direct() {
                    set_phase(app, Event::DirectReady);
                } else {
                    set_phase(app, Event::Verified);
                }
                set_message(app, None);
                // Flip the forwarder to the verified upstream.
                state.forwarder.set_mode(upstream);
                Flip::Flipped
            });
            match flip {
                // Superseded: the newer request owns the forwarder
                // and phase now; touch nothing.
                None => return,
                Some(Flip::Locked) => {
                    emit_state(app);
                    return;
                }
                Some(Flip::Flipped) => {}
            }
            if was_reconnecting && !pref.is_direct() && !superseded(&state) {
                notify(
                    app,
                    "Muse Deck \u{2014} reconnected",
                    "The route is verified again and account pages are back.",
                );
            }
            // Make sure the permanent account webviews exist, show
            // the active one, and reload pages that were open on
            // the old route. These read current state (phase,
            // store) rather than this attempt's, so a newer
            // request landing meanwhile keeps them honest: pages
            // stay hidden while its route is blocked/connecting.
            match ensure_account_webviews(app) {
                Ok(existing_labels) => {
                    // Activity: a route change that actually
                    // applied. The startup restore (no previous
                    // kind) and same-kind reconnects are not
                    // changes; detail is the kind label only.
                    if !superseded(&state) {
                        let kind = pref.kind_label();
                        let mut last = state.last_applied_route_kind.lock().unwrap();
                        let changed = last.is_some_and(|prev| prev != kind);
                        *last = Some(kind);
                        drop(last);
                        if changed {
                            record_activity(app, "route-change", None, kind);
                        }
                    }
                    show_active_account_webview(app);
                    // The selected profile decides what Auto isolation
                    // presents (e.g. Asia/Tokyo on a Tokyo VPN). Push
                    // the new config + reload atomically to pages that
                    // were open on the old profile, so no account keeps
                    // reporting the previous timezone; fresh webviews
                    // already embed the current config.
                    refresh_isolation_for(app, true, Some(&existing_labels));
                }
                Err(e) => {
                    // Never leave a half-open state: block again and
                    // surface Retry / Use Direct in the UI — but only
                    // if this attempt is still the newest; a stale
                    // failure must not block the newer route.
                    let blocked = state.route_gate.run_if_current(generation, || {
                        state.forwarder.set_mode(Upstream::Blocked);
                        hide_account_webviews(app);
                        *state.public_ip.lock().unwrap() = None;
                        set_phase(app, Event::Failed);
                        set_message(app, Some(e));
                    });
                    if blocked.is_none() {
                        return;
                    }
                }
            }
            if pref.is_direct() && !superseded(&state) {
                // Refresh the displayed public IP in the
                // background; Direct traffic is already flowing
                // and must never wait on an echo service. A route
                // change, lock, or failure during the probe makes
                // the result stale, so it is dropped. The write
                // itself is gated so it cannot land after a newer
                // request registered.
                let app_probe = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let state = app_probe.state::<AppState>();
                    if !state.route_gate.is_current(generation) || *state.locked.lock().unwrap() {
                        return;
                    }
                    if let Ok(ip) = ip::probe_public_ip(None) {
                        let wrote = state.route_gate.run_if_current(generation, || {
                            if !*state.locked.lock().unwrap()
                                && state.machine.lock().unwrap().phase == Phase::Off
                            {
                                *state.direct_ip.lock().unwrap() = Some(ip.clone());
                                *state.public_ip.lock().unwrap() = Some(ip);
                                true
                            } else {
                                false
                            }
                        });
                        if wrote == Some(true) {
                            emit_state(&app_probe);
                        }
                    }
                });
            }
            emit_state(app);
        }
        Err(message) if message == "__superseded__" => {}
        Err(message) => {
            // Gated like the success flip: a stale failure must
            // not re-block (or re-phase) a newer route that has
            // already flipped, e.g. Direct after a tunnel error.
            let handled = state.route_gate.run_if_current(generation, || {
                state.forwarder.set_mode(Upstream::Blocked);
                hide_account_webviews(app);
                // A failed auto-reconnect attempt is not the end of the
                // budget: schedule the next attempt (capped) instead of
                // landing in Failed after "attempt 1 of 3".
                if was_reconnecting
                    && !pref.is_direct()
                    && !*state.locked.lock().unwrap()
                    && schedule_auto_reconnect(app, &pref, &message)
                {
                    return;
                }
                set_phase(app, Event::Failed);
                set_message(app, Some(message));
            });
            if handled.is_some() {
                emit_state(app);
            }
        }
    }
}

fn percent_encode(s: &str) -> String {
    let mut out = String::new();
    for byte in s.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn request_route(app: AppHandle, pref: RoutePref) {
    request_route_decided(app, move |_| Some(pref));
}

/// Request a route whose preference is decided from current
/// state *inside* the route gate (toggle, no-VPN mode, retry).
/// Deciding outside the gate raced: two rapid VPN toggles both
/// read "VPN" and both requested Direct, leaving the real IP
/// exposed after the second press meant "back on". Returning
/// `None` from `decide` makes no request (idempotent no-op).
/// Returns the decided preference, if a request was made.
fn request_route_decided(
    app: AppHandle,
    decide: impl FnOnce(&AppState) -> Option<RoutePref>,
) -> Option<RoutePref> {
    request_route_decided_if(app, None, decide)
}

/// Like `request_route_decided`, but only while `expected` is
/// still the newest generation (auto-reconnect: a user toggle
/// landing after the backoff check must win, not be overridden
/// by the stale reconnect request).
fn request_route_decided_if(
    app: AppHandle,
    expected: Option<u64>,
    decide: impl FnOnce(&AppState) -> Option<RoutePref>,
) -> Option<RoutePref> {
    let state = app.state::<AppState>();
    // Bump + persist + fail-closed block are one gated section:
    // the generation bump, persisting the desired route (and the
    // remembered previous non-direct route), setting the
    // connecting phase, and blocking the forwarder cannot
    // interleave with a racing request or a stale apply's flip.
    // So the persisted route is always the newest request's (a
    // crash/restart mid-apply restores the newest desire, never
    // a superseded Direct), the snapshot the shell renders —
    // including the Accounts-panel no-VPN toggle — reflects it at
    // once, and traffic fails closed immediately instead of when
    // a queued apply eventually runs (non-direct applies are
    // serialized behind any in-flight attempt, whose tunnel
    // start + probes can take tens of seconds; pages must not
    // keep loading on the old route meanwhile).
    let register = |pref: &RoutePref| {
        {
            let mut store = state.store.lock().unwrap();
            store.state.apply_route_preference(pref.clone());
            let _ = store.save_state_best_effort();
        }
        if pref.is_direct() {
            set_phase(&app, Event::BeginDirect);
        } else {
            set_phase(&app, Event::BeginConnect);
        }
        state.forwarder.set_mode(Upstream::Blocked);
        hide_account_webviews(&app);
        close_auth_popups(&app);
    };
    let decided = match expected {
        Some(generation) => {
            state
                .route_gate
                .request_decided_if_current(generation, || decide(&state), register)
        }
        None => state
            .route_gate
            .request_decided(|| decide(&state), register),
    };
    let (generation, pref) = decided?;
    emit_state(&app);
    // Route is switching (phase Connecting, forwarder Blocked):
    // push the voice-blocked config now so live calls close
    // before the tunnel moves, not after it drops. The success
    // path refreshes again with reload once the route is proven.
    refresh_isolation(&app, false);
    if pref.is_direct() {
        // Direct is the explicit escape hatch ("no VPN/proxy
        // mode", Use Direct): it must not queue behind a stuck
        // tunnel attempt's probes, or Muse stays on the paused
        // fail-closed page the user just asked to leave. Running
        // it concurrently is safe because the gated bump above
        // supersedes the in-flight attempt — its terminal flip
        // rechecks the generation inside the gate and never runs
        // (see apply_route), and it can no longer install or
        // stop an engine (install_engine / take_engine_if_current).
        let applied = pref.clone();
        tauri::async_runtime::spawn_blocking(move || {
            apply_route(&app, applied, generation);
        });
        return Some(pref);
    }
    let lock = state.route_lock.clone();
    let applied = pref.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock.lock().unwrap();
        apply_route(&app, applied, generation);
    });
    Some(pref)
}

// ---------------------------------------------------------------- commands

/// Locked gate for mutation/destructive/file/network commands.
/// The shell inerting overlays is UX; this is the authority: a
/// modal left open when the lock engaged (or any other caller)
/// must not delete, clear, rename, add, open files, or change
/// settings behind the lock screen. Only unlock/reset/cancel/
/// layout/snapshot commands run while locked.
fn ensure_unlocked(app: &AppHandle) -> Result<(), String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    Ok(())
}

#[tauri::command]
fn get_snapshot(app: AppHandle) -> Snapshot {
    snapshot(&app)
}

#[tauri::command]
async fn set_route(app: AppHandle, pref: RoutePref) -> Result<Snapshot, String> {
    // Route changes are account-traffic decisions: while locked
    // they wait for unlock, like every other sensitive command.
    // (Unlock/startup/auto-reconnect use request_route directly.)
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    if let RoutePref::Manual {
        proxy_type,
        host,
        port,
        username,
    } = &pref
    {
        if !matches!(proxy_type.as_str(), "socks5" | "http") || username.len() > 255 {
            return Err(
                "That manual proxy setting is not valid. Check the type and username, then apply again."
                    .to_string(),
            );
        }
        let host = host.trim();
        if host.is_empty() || *port == 0 {
            return Err("Enter the proxy host and port first.".to_string());
        }
        if host.len() > 253
            || !host.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '[' | ']')
            })
        {
            return Err(
                "That proxy host does not look valid. Enter a hostname or IP address without spaces or a scheme."
                    .to_string(),
            );
        }
    }
    // A manual route action resets the auto-reconnect budget.
    *app.state::<AppState>().reconnect_attempts.lock().unwrap() = 0;
    request_route(app.clone(), pref);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn retry_route(app: AppHandle) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    *app.state::<AppState>().reconnect_attempts.lock().unwrap() = 0;
    // Decide inside the gate: reading the route first and then
    // requesting it could resurrect a route the user just left.
    request_route_decided(app.clone(), |state| {
        Some(state.store.lock().unwrap().state.route.clone())
    });
    Ok(snapshot(&app))
}

/// Outcome of the Accounts-panel "no VPN/proxy mode" toggle. The
/// snapshot already carries the resulting route (the toggle is
/// derived from it, never from local UI state);
/// `nothing_to_restore` tells the shell to explain honestly why
/// turning the mode off kept Direct instead of inventing a route.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NoVpnModeResult {
    snapshot: Snapshot,
    nothing_to_restore: bool,
}

/// Toggle "no VPN/proxy mode" from the Accounts panel.
/// On = Direct right away (the shell confirms the real-IP warning
/// first; cancel never reaches here). Off = restore the previous
/// non-direct route remembered in backend state — VPN, manual
/// proxy, Xray or SSH — else the VPN when a profile exists, else
/// stay Direct and report `nothing_to_restore`. Idempotent: a
/// repeated request for the state already in effect (rapid
/// double-click, stale UI) changes nothing and churns no route.
#[tauri::command]
async fn set_no_vpn_mode(app: AppHandle, enabled: bool) -> Result<NoVpnModeResult, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    // Decide + register inside the gate: reading the route first
    // let a racing toggle/hotkey change it between the read and
    // the request, so this call then overrode the newer choice
    // (e.g. restoring the VPN right after the user went Direct,
    // or going Direct right after they picked a manual proxy).
    let nothing_to_restore = std::sync::Arc::new(std::sync::Mutex::new(false));
    let flag = nothing_to_restore.clone();
    request_route_decided(app.clone(), move |state| {
        let mut store = state.store.lock().unwrap();
        let target = if enabled {
            if store.state.route.is_direct() {
                None
            } else {
                Some(RoutePref::Direct)
            }
        } else if !store.state.route.is_direct() {
            None
        } else {
            match store.state.restorable_previous_route() {
                Some(route) => Some(route),
                None => {
                    // Drop any dangling memory so the snapshot's
                    // can-restore flag and the next attempt agree
                    // with what just happened.
                    if store.state.previous_non_direct_route.is_some() {
                        store.state.previous_non_direct_route = None;
                        let _ = store.save_state_best_effort();
                    }
                    *flag.lock().unwrap() = true;
                    None
                }
            }
        };
        drop(store);
        if target.is_some() {
            // A manual route action resets the reconnect budget;
            // an idempotent no-op must not.
            *state.reconnect_attempts.lock().unwrap() = 0;
        }
        target
    });
    let nothing_to_restore = *nothing_to_restore.lock().unwrap();
    Ok(NoVpnModeResult {
        snapshot: snapshot(&app),
        nothing_to_restore,
    })
}

#[tauri::command]
async fn check_ip(app: AppHandle) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let (phase, proxy, generation) = {
        let state = app.state::<AppState>();
        let phase = state.machine.lock().unwrap().phase;
        let proxy = state.forwarder.proxy_url();
        (phase, proxy, state.route_gate.current())
    };
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        // A route change during the probe makes the result stale:
        // writing it would show the old route's IP as current.
        if !state.route_gate.is_current(generation) {
            return;
        }
        // Writes are gated on the generation: a route change
        // mid-probe makes the result describe the old route.
        match phase {
            Phase::Connected => {
                if let Ok(ip) = ip::probe_public_ip(Some(proxy.as_str())) {
                    write_public_ip_if_current(&state, generation, ip);
                }
            }
            Phase::Off => {
                if let Ok(ip) = ip::probe_public_ip(None) {
                    state.route_gate.run_if_current(generation, || {
                        *state.direct_ip.lock().unwrap() = Some(ip.clone());
                        *state.public_ip.lock().unwrap() = Some(ip);
                    });
                }
            }
            _ => {}
        }
        if state.route_gate.is_current(generation) {
            emit_state(&app_clone);
        }
    });
    Ok(snapshot(&app))
}

#[tauri::command]
async fn add_account(app: AppHandle, name: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let account = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let account = Account {
            id: uuid::Uuid::new_v4().to_string(),
            name: wgconf::sanitize_name(&name, "Account"),
            profile_id: uuid::Uuid::new_v4().to_string(),
            last_url: None,
            email: None,
            email_autofill: true,
            last_active_at: None,
            sleeping: false,
            pinned: false,
            auto_approve: autoapprove::AutoApproveConfig::default(),
            folder_id: None,
            weekly_used_pct: None,
            additional_millions: None,
        };
        store.state.accounts.push(account.clone());
        store.state.active_account_id = Some(account.id.clone());
        store.save_state()?;
        account
    };
    // Create the permanent webview now; it stays hidden while the route
    // is blocked/connecting or a modal is open, and loads through the
    // forwarder once traffic is allowed.
    {
        let accounts = {
            let state = app.state::<AppState>();
            let store = state.store.lock().unwrap();
            store.state.accounts.clone()
        };
        for other in &accounts {
            if other.id != account.id {
                if let Some(webview) = app.get_webview(&account_label(&other.id)) {
                    let _ = webview.hide();
                }
            }
        }
    }
    // The account is already saved; an error here invited a retry
    // that created a duplicate. Toast and hand back real state.
    match create_account_webview(&app, &account) {
        Ok(()) => show_active_account_webview(&app),
        Err(e) => toast(
            &app,
            &format!("Account added, but its page could not open yet: {e}"),
        ),
    }
    record_activity(&app, "account-added", Some(&account.id), "");
    emit_state(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn switch_account(app: AppHandle, account_id: String) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let (accounts, was_sleeping) = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if !store.state.accounts.iter().any(|a| a.id == account_id) {
            return Err("That account no longer exists.".to_string());
        }
        let was_sleeping = store
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.sleeping)
            .unwrap_or(false);
        store.state.active_account_id = Some(account_id.clone());
        if let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) {
            account.sleeping = false; // switching to it wakes it
            account.last_active_at = Some(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0),
            );
        }
        // Deferred + coalesced: a full fsync'd state write on
        // every rotation froze the switch (see
        // schedule_state_save). Exit flushes synchronously.
        (store.state.accounts.clone(), was_sleeping)
    };
    schedule_state_save(&app);
    // Leaving an account releases its mic/call and camera: a
    // background track makes the next account's call fail
    // NotReadableError, and a background camera keeps capturing
    // (light on) in an account the user left. Only other
    // accounts are swept.
    for account in accounts.iter().filter(|a| a.id != account_id) {
        if let Some(webview) = app.get_webview(&account_label(&account.id)) {
            let _ = webview.eval(
                "if(window.__museDeckReleaseMic)window.__museDeckReleaseMic();if(window.__museDeckReleaseCamera)window.__museDeckReleaseCamera();",
            );
        }
    }
    // The permanent webview should already exist; create it if an
    // earlier attempt failed, so switching doubles as a retry.
    if let Some(account) = accounts.iter().find(|a| a.id == account_id) {
        create_account_webview(&app, account)?;
    }
    {
        // Opening the account clears its done badge; waking starts
        // from unknown until the fresh page reports.
        let state = app.state::<AppState>();
        let mut radar = state.agent_radar.lock().unwrap();
        if was_sleeping {
            radar.forget(&account_id);
        } else {
            radar.mark_viewed(&account_id, now_secs());
        }
    }
    if was_sleeping {
        // Recorded in RAM + deferred save: record_activity's
        // synchronous fsync would re-freeze the wake switch.
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store
            .state
            .record_activity("account-wake", Some(&account_id), "", now_secs());
        drop(store);
        schedule_state_save(&app);
    }
    show_active_account_webview(&app);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Sleep/wake one account. Sleeping closes its webview so the OS
/// reclaims the memory; the isolated profile with the login session
/// stays on disk, so waking needs no sign-in again. Waking goes
/// through create_account_webview, i.e. the same forwarder route,
/// isolation init script, and fail-closed visibility as any account.
/// Sleeping the active account moves the view to the next awake
/// account when one exists.
#[tauri::command]
async fn set_account_sleeping(
    app: AppHandle,
    account_id: String,
    sleeping: bool,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let (account, next_active) = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) else {
            return Err("That account no longer exists.".to_string());
        };
        account.sleeping = sleeping;
        let account = account.clone();
        let mut next_active = None;
        if sleeping && store.state.active_account_id.as_deref() == Some(account_id.as_str()) {
            let next = store.state.accounts.iter().find(|a| !a.sleeping).cloned();
            if let Some(next) = next {
                store.state.active_account_id = Some(next.id.clone());
                next_active = Some(next);
            }
        }
        store.save_state()?;
        (account, next_active)
    };
    if sleeping {
        app.state::<AppState>()
            .agent_radar
            .lock()
            .unwrap()
            .forget(&account_id);
        forget_auto_approve(&app, &account_id);
        record_activity(&app, "account-sleep", Some(&account_id), "");
        if let Some(webview) = app.get_webview(&account_label(&account_id)) {
            let _ = webview.close();
        }
        if let Some(next) = &next_active {
            if app.get_webview(&account_label(&next.id)).is_none() {
                create_account_webview(&app, next)?;
            }
        }
    } else {
        // Wake = open it: same path as switching to the account.
        return switch_account(app, account_id).await;
    }
    let _ = account;
    show_active_account_webview(&app);
    emit_state(&app);
    Ok(snapshot(&app))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CleanupReport {
    before_mb: Option<u64>,
    after_mb: Option<u64>,
    slept_accounts: usize,
}

/// Clear Cache Storage on every awake account page. Cookies, local
/// storage and the login session are deliberately untouched.
fn clear_page_caches(app: &AppHandle) {
    let accounts = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.accounts.clone()
    };
    for account in accounts.iter().filter(|a| !a.sleeping) {
        if let Some(webview) = app.get_webview(&account_label(&account.id)) {
            let _ = webview.eval(
                "if (window.caches) { caches.keys().then(function (ks) {                  ks.forEach(function (k) { caches.delete(k); }); }); }",
            );
        }
    }
}

/// Clean up: sleep every non-active awake account that is not
/// working / waiting approval / stuck (room standby agents keep
/// their turn), closing its
/// webview frees the renderer), clear page caches, and report the
/// process-tree RSS before/after honestly. The active account and
/// every login session stay exactly as they were.
#[tauri::command]
async fn clean_up(app: AppHandle) -> Result<CleanupReport, String> {
    ensure_unlocked(&app)?;
    let before = memory::process_tree_rss_bytes();
    let slept_ids: Vec<String> = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let active = store.state.active_account_id.clone();
        let busy: std::collections::HashSet<String> = {
            let radar = state.agent_radar.lock().unwrap();
            let now = now_secs();
            store
                .state
                .accounts
                .iter()
                .filter(|a| {
                    matches!(
                        radar.view(&a.id, now).0,
                        radar::AgentStatus::Working
                            | radar::AgentStatus::WaitingApproval
                            | radar::AgentStatus::Stuck
                    ) || radar.is_expired_waiting(&a.id, now)
                })
                .map(|a| a.id.clone())
                .collect()
        };
        let mut slept = Vec::new();
        for account in store.state.accounts.iter_mut() {
            if !account.sleeping
                && Some(&account.id) != active.as_ref()
                && !busy.contains(&account.id)
            {
                account.sleeping = true;
                slept.push(account.id.clone());
            }
        }
        if !slept.is_empty() {
            store.save_state()?;
        }
        slept
    };
    for id in &slept_ids {
        app.state::<AppState>()
            .agent_radar
            .lock()
            .unwrap()
            .forget(id);
        forget_auto_approve(&app, id);
        record_activity(&app, "account-sleep", Some(id), "");
        if let Some(webview) = app.get_webview(&account_label(id)) {
            let _ = webview.close();
        }
    }
    clear_page_caches(&app);
    show_active_account_webview(&app);
    emit_state(&app);
    // Give the OS a moment to reclaim renderer processes before
    // measuring, or the after number is meaningless. (Off the
    // async executor: a blocking sleep here stalls other commands.)
    let after = tauri::async_runtime::spawn_blocking(|| {
        std::thread::sleep(std::time::Duration::from_millis(900));
        memory::process_tree_rss_bytes()
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(CleanupReport {
        before_mb: before.map(|b| b / (1024 * 1024)),
        after_mb: after.map(|b| b / (1024 * 1024)),
        slept_accounts: slept_ids.len(),
    })
}

#[tauri::command]
async fn rename_account(
    app: AppHandle,
    account_id: String,
    name: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) else {
        return Err("That account no longer exists.".to_string());
    };
    account.name = wgconf::sanitize_name(&name, "Account");
    store.save_state()?;
    drop(store);
    emit_state(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn delete_account(app: AppHandle, account_id: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let (removed, next_active, persisted) = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(index) = store.state.accounts.iter().position(|a| a.id == account_id) else {
            return Err("That account no longer exists.".to_string());
        };
        let removed = store.state.accounts.remove(index);
        store
            .state
            .media_permissions
            .retain(|p| p.account_id != account_id);
        // The click log carries card summaries: deleting the
        // account deletes its log entries too.
        store
            .state
            .auto_approve_log
            .retain(|entry| entry.account_id != account_id);
        store.state.forget_account_references(&account_id);
        store.state.video_ledgers.remove(&account_id);
        let was_active = store.state.active_account_id.as_deref() == Some(account_id.as_str());
        if was_active {
            // Prefer an awake account; deleting one account must
            // not wake a sleeping one (renderer + page reload the
            // user deliberately avoided).
            store.state.active_account_id = store
                .state
                .accounts
                .iter()
                .find(|a| !a.sleeping)
                .or_else(|| store.state.accounts.first())
                .map(|a| a.id.clone());
        }
        // Only switch when the deleted account was active: switching
        // to the (possibly sleeping) active account woke it.
        let next = if was_active {
            store.state.active_account_id.clone()
        } else {
            None
        };
        // Persist the delete before removing the stored cookie,
        // paired like delete_profile: a state-save failure rolls
        // the account back, and its cookie must still be there
        // (vault-first revived the account without its session).
        // No side effects run on that path. A vault failure after
        // the state lands leaves an orphaned encrypted entry:
        // the deletion stands, side effects run, error reported.
        let persisted = match store.save_state() {
            Ok(()) => store.vault_remove(&cookie::vault_key(&account_id)),
            Err(e) => return Err(e),
        };
        (removed, next, persisted)
    };
    {
        let state = app.state::<AppState>();
        state.video_nonces.lock().unwrap().remove(&account_id);
        state
            .video_signal_limiter
            .lock()
            .unwrap()
            .forget(&account_id);
    }
    if let Some(webview) = app.get_webview(&account_label(&account_id)) {
        let _ = webview.close();
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _ = &removed;
    // Delete the isolated browser profile data.
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        let _ = app.remove_profile(profile_bytes(&removed)).await;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let state = app.state::<AppState>();
        let dir = {
            let store = state.store.lock().unwrap();
            store.account_data_dir(&account_id)
        };
        let _ = std::fs::remove_dir_all(dir);
    }
    close_auth_popups(&app);
    // A parked session import for the deleted account dies with it.
    app.state::<AppState>()
        .parked_session_imports
        .lock()
        .unwrap()
        .retain(|_, entry| entry.account_id != account_id);
    app.state::<AppState>()
        .agent_radar
        .lock()
        .unwrap()
        .forget(&account_id);
    forget_auto_approve(&app, &account_id);
    record_activity(&app, "account-deleted", Some(&account_id), "");
    if let Some(next) = next_active {
        let sleeping = {
            let state = app.state::<AppState>();
            let store = state.store.lock().unwrap();
            store
                .state
                .accounts
                .iter()
                .find(|a| a.id == next)
                .map(|a| a.sleeping)
                .unwrap_or(false)
        };
        if sleeping {
            hide_account_webviews(&app);
        } else {
            let _ = switch_account(app.clone(), next).await;
        }
    }
    emit_state(&app);
    persisted?;
    Ok(snapshot(&app))
}

// ------------------------------------------------------ organize
// Folders group accounts; projects hold saved side chats. Every
// command validates in organize.rs, persists, and returns the
// fresh snapshot. Undo is restore_organize with the previous
// state the shell kept — validated like a backup, never trusted.

fn organize_save(app: &AppHandle) -> Result<Snapshot, String> {
    emit_state(app);
    Ok(snapshot(app))
}

#[tauri::command]
async fn create_folder(app: AppHandle, name: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let name = organize::clean_name(&name)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if store.state.folders.len() >= organize::MAX_FOLDERS {
            return Err("That is the maximum number of folders.".to_string());
        }
        store.state.folders.push(organize::AccountFolder {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            collapsed: false,
        });
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn rename_folder(
    app: AppHandle,
    folder_id: String,
    name: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let name = organize::clean_name(&name)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(folder) = store.state.folders.iter_mut().find(|f| f.id == folder_id) else {
            return Err("That folder no longer exists.".to_string());
        };
        folder.name = name;
        store.save_state()?;
    }
    organize_save(&app)
}

/// Deleting a folder never deletes its accounts: they return to
/// the ungrouped list. The shell confirms first and offers Undo.
#[tauri::command]
async fn delete_folder(app: AppHandle, folder_id: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(index) = store.state.folders.iter().position(|f| f.id == folder_id) else {
            return Err("That folder no longer exists.".to_string());
        };
        store.state.folders.remove(index);
        for account in &mut store.state.accounts {
            if account.folder_id.as_deref() == Some(folder_id.as_str()) {
                account.folder_id = None;
            }
        }
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn set_folder_collapsed(
    app: AppHandle,
    folder_id: String,
    collapsed: bool,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(folder) = store.state.folders.iter_mut().find(|f| f.id == folder_id) else {
            return Err("That folder no longer exists.".to_string());
        };
        folder.collapsed = collapsed;
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn move_folder(
    app: AppHandle,
    folder_id: String,
    to_index: usize,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(from) = store.state.folders.iter().position(|f| f.id == folder_id) else {
            return Err("That folder no longer exists.".to_string());
        };
        organize::reorder(&mut store.state.folders, from, to_index)?;
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn move_account_to_folder(
    app: AppHandle,
    account_id: String,
    folder_id: Option<String>,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if let Some(id) = &folder_id {
            if !store.state.folders.iter().any(|f| &f.id == id) {
                return Err("That folder no longer exists.".to_string());
            }
        }
        let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) else {
            return Err("That account no longer exists.".to_string());
        };
        account.folder_id = folder_id;
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn create_project(app: AppHandle, name: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let name = organize::clean_name(&name)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if store.state.projects.len() >= organize::MAX_PROJECTS {
            return Err("That is the maximum number of projects.".to_string());
        }
        store.state.projects.push(organize::Project {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            collapsed: false,
            chats: Vec::new(),
            decisions: Vec::new(),
        });
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn rename_project(
    app: AppHandle,
    project_id: String,
    name: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let name = organize::clean_name(&name)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        project.name = name;
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn delete_project(app: AppHandle, project_id: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(index) = store.state.projects.iter().position(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        store.state.projects.remove(index);
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn set_project_collapsed(
    app: AppHandle,
    project_id: String,
    collapsed: bool,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        project.collapsed = collapsed;
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn move_project(
    app: AppHandle,
    project_id: String,
    to_index: usize,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(from) = store.state.projects.iter().position(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        organize::reorder(&mut store.state.projects, from, to_index)?;
        store.save_state()?;
    }
    organize_save(&app)
}

fn check_chat_account(store: &Store, account_id: &str) -> Result<(), String> {
    if account_id.is_empty() || !store.state.accounts.iter().any(|a| a.id == account_id) {
        return Err("Choose an account that still exists for this side chat.".to_string());
    }
    Ok(())
}

#[tauri::command]
async fn add_saved_chat(
    app: AppHandle,
    project_id: String,
    title: String,
    url: String,
    account_id: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let title = organize::clean_title(&title)?;
    let url = organize::validate_muse_url(&url)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        check_chat_account(&store, &account_id)?;
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        if project.chats.len() >= organize::MAX_CHATS_PER_PROJECT {
            return Err("That project is full.".to_string());
        }
        project.chats.push(organize::SavedChat {
            id: uuid::Uuid::new_v4().to_string(),
            title,
            url,
            account_id,
            tags: Vec::new(),
            status: String::new(),
        });
        store.save_state()?;
    }
    organize_save(&app)
}

/// Save the active account's current page as a side chat. The
/// link is the account's last muse.ai page (the same value the
/// app reopens on wake); a sign-in page or a never-opened account
/// is an honest error, not a saved login link.
#[tauri::command]
async fn save_current_chat(
    app: AppHandle,
    project_id: String,
    title: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let title = organize::clean_title(&title)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(active_id) = store.state.active_account_id.clone() else {
            return Err("Open an account first, then save its chat.".to_string());
        };
        let Some(account) = store.state.accounts.iter().find(|a| a.id == active_id) else {
            return Err("Open an account first, then save its chat.".to_string());
        };
        if account.sleeping {
            return Err(
                "The active account is sleeping. Wake it and open the chat first.".to_string(),
            );
        }
        let Some(last_url) = account.last_url.clone() else {
            return Err(
                "This account has not opened a Muse page yet. Open the chat first.".to_string(),
            );
        };
        if looks_like_sign_in_url(&last_url) {
            return Err(
                "This account is on a sign-in page. Sign in and open the chat first.".to_string(),
            );
        }
        let url = organize::validate_muse_url(&last_url).map_err(|_| {
            "The current page is not a muse.ai chat page, so it cannot be saved.".to_string()
        })?;
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        if project.chats.len() >= organize::MAX_CHATS_PER_PROJECT {
            return Err("That project is full.".to_string());
        }
        project.chats.push(organize::SavedChat {
            id: uuid::Uuid::new_v4().to_string(),
            title,
            url,
            account_id: active_id,
            tags: Vec::new(),
            status: String::new(),
        });
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn update_saved_chat(
    app: AppHandle,
    project_id: String,
    chat_id: String,
    title: String,
    url: String,
    account_id: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let title = organize::clean_title(&title)?;
    let url = organize::validate_muse_url(&url)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        check_chat_account(&store, &account_id)?;
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        let Some(chat) = project.chats.iter_mut().find(|c| c.id == chat_id) else {
            return Err("That saved chat no longer exists.".to_string());
        };
        chat.title = title;
        chat.url = url;
        chat.account_id = account_id;
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn delete_saved_chat(
    app: AppHandle,
    project_id: String,
    chat_id: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        let Some(index) = project.chats.iter().position(|c| c.id == chat_id) else {
            return Err("That saved chat no longer exists.".to_string());
        };
        project.chats.remove(index);
        store.save_state()?;
    }
    organize_save(&app)
}

fn find_saved_chat_mut<'a>(
    projects: &'a mut [organize::Project],
    project_id: &str,
    chat_id: &str,
) -> Result<&'a mut organize::SavedChat, String> {
    let Some(project) = projects.iter_mut().find(|p| p.id == project_id) else {
        return Err("That project no longer exists.".to_string());
    };
    let Some(chat) = project.chats.iter_mut().find(|c| c.id == chat_id) else {
        return Err("That saved chat no longer exists.".to_string());
    };
    Ok(chat)
}

/// Add one free-form label to a saved chat. Duplicates (any
/// casing) are an honest error, not a silent no-op the user
/// would read as "it did not save".
#[tauri::command]
async fn add_chat_tag(
    app: AppHandle,
    project_id: String,
    chat_id: String,
    tag: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let tag = organize::clean_tag(&tag)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let chat = find_saved_chat_mut(&mut store.state.projects, &project_id, &chat_id)?;
        if chat
            .tags
            .iter()
            .any(|t| organize::tag_key(t) == organize::tag_key(&tag))
        {
            return Err("That chat already has this label.".to_string());
        }
        if chat.tags.len() >= organize::MAX_TAGS_PER_CHAT {
            return Err("That chat already has the maximum number of labels.".to_string());
        }
        chat.tags.push(tag);
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn remove_chat_tag(
    app: AppHandle,
    project_id: String,
    chat_id: String,
    tag: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let key = organize::tag_key(&organize::clean_tag(&tag)?);
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let chat = find_saved_chat_mut(&mut store.state.projects, &project_id, &chat_id)?;
        let Some(index) = chat.tags.iter().position(|t| organize::tag_key(t) == key) else {
            return Err("That label is no longer on this chat.".to_string());
        };
        chat.tags.remove(index);
        store.save_state()?;
    }
    organize_save(&app)
}

/// Set (or clear, with "") the manual status of a saved chat.
/// Only ever called from the user's own tap — the radar
/// suggestion in the shell still lands here as a user action,
/// so a stored status is never an app guess.
#[tauri::command]
async fn set_chat_status(
    app: AppHandle,
    project_id: String,
    chat_id: String,
    status: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    if !organize::valid_chat_status(&status) {
        return Err("That status is not one of running, done, or stuck.".to_string());
    }
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let chat = find_saved_chat_mut(&mut store.state.projects, &project_id, &chat_id)?;
        chat.status = status;
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn add_decision_note(
    app: AppHandle,
    project_id: String,
    text: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let text = organize::clean_decision(&text)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        if project.decisions.len() >= organize::MAX_DECISIONS_PER_PROJECT {
            return Err(
                "That project already has the maximum number of decision notes.".to_string(),
            );
        }
        let now = now_secs() as i64;
        project.decisions.push(organize::DecisionNote {
            id: uuid::Uuid::new_v4().to_string(),
            text,
            created_at: now,
            updated_at: now,
        });
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn update_decision_note(
    app: AppHandle,
    project_id: String,
    note_id: String,
    text: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let text = organize::clean_decision(&text)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        let Some(note) = project.decisions.iter_mut().find(|n| n.id == note_id) else {
            return Err("That decision note no longer exists.".to_string());
        };
        note.text = text;
        // Editing never rewrites when the decision was made.
        note.updated_at = (now_secs() as i64).max(note.created_at);
        store.save_state()?;
    }
    organize_save(&app)
}

#[tauri::command]
async fn delete_decision_note(
    app: AppHandle,
    project_id: String,
    note_id: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(project) = store.state.projects.iter_mut().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        let Some(index) = project.decisions.iter().position(|n| n.id == note_id) else {
            return Err("That decision note no longer exists.".to_string());
        };
        project.decisions.remove(index);
        store.save_state()?;
    }
    organize_save(&app)
}

/// Reorder inside one project, or move to another project
/// (to_index clamped to the target's end).
#[tauri::command]
async fn move_saved_chat(
    app: AppHandle,
    from_project_id: String,
    chat_id: String,
    to_project_id: String,
    to_index: usize,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if !store.state.projects.iter().any(|p| p.id == to_project_id) {
            return Err("That project no longer exists.".to_string());
        }
        let Some(from_project) = store
            .state
            .projects
            .iter_mut()
            .find(|p| p.id == from_project_id)
        else {
            return Err("That project no longer exists.".to_string());
        };
        let Some(from) = from_project.chats.iter().position(|c| c.id == chat_id) else {
            return Err("That saved chat no longer exists.".to_string());
        };
        if from_project_id == to_project_id {
            organize::reorder(&mut from_project.chats, from, to_index)?;
        } else {
            let chat = from_project.chats.remove(from);
            let target = store
                .state
                .projects
                .iter_mut()
                .find(|p| p.id == to_project_id)
                .unwrap();
            if target.chats.len() >= organize::MAX_CHATS_PER_PROJECT {
                // Put it back: a failed move must not lose the chat.
                let source = store
                    .state
                    .projects
                    .iter_mut()
                    .find(|p| p.id == from_project_id)
                    .unwrap();
                source.chats.insert(from, chat);
                return Err("That project is full.".to_string());
            }
            let at = to_index.min(target.chats.len());
            target.chats.insert(at, chat);
        }
        store.save_state()?;
    }
    organize_save(&app)
}

/// Open a saved chat in its linked account: wake/switch to that
/// account (same fail-closed route + isolation as any switch),
/// then navigate its own webview. Never the system browser. A
/// missing account is an honest error; the shell offers fix/delete.
#[tauri::command]
async fn open_saved_chat(
    app: AppHandle,
    project_id: String,
    chat_id: String,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let (account_id, url) = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        let Some(project) = store.state.projects.iter().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        let Some(chat) = project.chats.iter().find(|c| c.id == chat_id) else {
            return Err("That saved chat no longer exists.".to_string());
        };
        if chat.account_id.is_empty()
            || !store.state.accounts.iter().any(|a| a.id == chat.account_id)
        {
            return Err(
                "The account for this saved chat no longer exists. Edit it to choose another account, or delete it."
                    .to_string(),
            );
        }
        // Re-validate at open time: state on disk is not trusted.
        let url = organize::validate_muse_url(&chat.url)?;
        (chat.account_id.clone(), url)
    };
    switch_account(app.clone(), account_id.clone()).await?;
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    match app.get_webview(&account_label(&account_id)) {
        Some(webview) => {
            webview
                .navigate(parsed)
                .map_err(|e| format!("That chat could not be opened: {e}"))?;
        }
        None => {
            return Err(
                "That account's page could not be opened yet. Try opening the account first."
                    .to_string(),
            );
        }
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Open a room side-chat marker link in the named account: the
/// shell resolved the marker's account name to an account id on
/// this device; here the link is re-validated strictly (exactly
/// https://muse.ai/thread/<id>, nothing riding along — room
/// text is written by someone else), the account is woken/switched
/// through the same fail-closed route as any switch, and its own
/// webview navigates. Never the system browser, never a different
/// account than the one asked for.
#[tauri::command]
async fn open_account_thread(
    app: AppHandle,
    account_id: String,
    url: String,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let url = organize::validate_muse_thread_url(&url)?;
    {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        if !store.state.accounts.iter().any(|a| a.id == account_id) {
            return Err("That account no longer exists.".to_string());
        }
    }
    switch_account(app.clone(), account_id.clone()).await?;
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    match app.get_webview(&account_label(&account_id)) {
        Some(webview) => {
            webview
                .navigate(parsed)
                .map_err(|e| format!("That chat could not be opened: {e}"))?;
        }
        None => {
            return Err(
                "That account's page could not be opened yet. Try opening the account first."
                    .to_string(),
            );
        }
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

/// How long a new-side-chat capture waits for the created chat's
/// URL before giving up honestly. Long enough to sign in, think,
/// and write a first message; the banner counts it down and
/// Cancel ends it sooner.
const NEW_CHAT_TRACKING_SECS: u64 = 10 * 60;
/// After opening the new-chat page (and after a sign-in detour),
/// URLs seen during this settle window join the baseline instead
/// of capturing: /thread/new may redirect to home/the main chat
/// (signed out, or the route changes), and filing that landing
/// page as the new side chat would be a wrong save. The created
/// /thread/<uuid> only appears after the first message, well
/// past this window; if it never appears the capture times out
/// honestly with nothing saved.
const NEW_CHAT_SETTLE: std::time::Duration = std::time::Duration::from_secs(4);

/// End the in-flight capture (only if `id` is still the current
/// one) and tell the shell how it ended.
fn finish_new_side_chat(
    app: &AppHandle,
    id: &str,
    status: &str,
    chat_id: Option<String>,
    message: Option<&str>,
) {
    let tracking = {
        let state = app.state::<AppState>();
        let mut slot = state.new_chat_tracking.lock().unwrap();
        match slot.as_ref() {
            Some(current) if current.id == id => slot.take(),
            _ => None,
        }
    };
    let Some(tracking) = tracking else {
        return; // cancelled or superseded; that path already spoke
    };
    let _ = app.emit(
        "new-side-chat",
        NewChatEvent {
            status: status.to_string(),
            project_id: tracking.project_id.clone(),
            chat_id,
            title: tracking.title.clone(),
            project_name: tracking.project_name.clone(),
            account_name: tracking.account_name.clone(),
            message: message.map(str::to_string),
        },
    );
    emit_state(app);
}

/// Poll the tracked account's webview URL until the created
/// chat's URL appears (stable across two polls), the deadline
/// passes, or the project/account goes away. The capture rule
/// itself is organize::capture_candidate (unit-tested); this
/// loop only owns timing, baseline growth, and persistence.
async fn poll_new_side_chat(app: AppHandle, id: String, mut baseline: Vec<String>) {
    let mut settle_until = std::time::Instant::now() + NEW_CHAT_SETTLE;
    let mut candidate: Option<(String, u32)> = None;
    let mut sign_in_seen = false;
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        let tracking = {
            let state = app.state::<AppState>();
            let current = state.new_chat_tracking.lock().unwrap().clone();
            current
        };
        let Some(tracking) = tracking.filter(|t| t.id == id) else {
            return; // cancelled / superseded / already finished
        };
        if now_secs() >= tracking.expires_at {
            finish_new_side_chat(&app, &id, "timeout", None, None);
            return;
        }
        // The project or account can be deleted/slept mid-wait;
        // end honestly instead of capturing into nothing.
        let gone = {
            let state = app.state::<AppState>();
            let store = state.store.lock().unwrap();
            if !store
                .state
                .projects
                .iter()
                .any(|p| p.id == tracking.project_id)
            {
                Some("project-gone")
            } else {
                match store
                    .state
                    .accounts
                    .iter()
                    .find(|a| a.id == tracking.account_id)
                {
                    None => Some("account-gone"),
                    Some(account) if account.sleeping => Some("account-sleeping"),
                    Some(_) => None,
                }
            }
        };
        if let Some(code) = gone {
            finish_new_side_chat(&app, &id, "error", None, Some(code));
            return;
        }
        // While locked the page is hidden and unreachable; do
        // not file a capture behind the lock screen. The
        // deadline still runs, so a long lock ends in timeout.
        if *app.state::<AppState>().locked.lock().unwrap() {
            candidate = None;
            continue;
        }
        // Fail-closed route: /thread/new cannot load yet, so
        // keep pushing the settle window out (Android's
        // newChatLoadPending does the same). Otherwise the
        // window expires while blocked and a redirect to the
        // main chat right after unblocking could capture as
        // if it were the created chat. Deadline still runs.
        if !app
            .state::<AppState>()
            .machine
            .lock()
            .unwrap()
            .traffic_allowed()
        {
            candidate = None;
            settle_until = std::time::Instant::now() + NEW_CHAT_SETTLE;
            continue;
        }
        let Some(webview) = app.get_webview(&account_label(&tracking.account_id)) else {
            continue; // still being created; deadline still applies
        };
        let Ok(url) = webview.url() else {
            continue;
        };
        let url = url.to_string();
        if looks_like_sign_in_url(&url) {
            // Sign-in detour: whatever page follows it is the
            // landing page, not the created chat — re-settle.
            sign_in_seen = true;
            candidate = None;
            if !baseline.contains(&url) {
                baseline.push(url);
            }
            settle_until = std::time::Instant::now() + NEW_CHAT_SETTLE;
            continue;
        }
        if sign_in_seen || std::time::Instant::now() < settle_until {
            sign_in_seen = false;
            if !baseline.contains(&url) {
                baseline.push(url);
            }
            continue;
        }
        let Some(found) = organize::capture_candidate(&url, &baseline, test_home_active()) else {
            candidate = None;
            continue;
        };
        // Require the same URL twice in a row: a redirect chain
        // must not file its first hop.
        let stable = match &candidate {
            Some((seen, count)) if *seen == found => *count + 1,
            _ => 1,
        };
        if stable < 2 {
            candidate = Some((found, stable));
            continue;
        }
        // Capture: re-validate and persist exactly like a pasted
        // link. Same URL already in this project = already-saved,
        // never a duplicate.
        let outcome = {
            let state = app.state::<AppState>();
            let mut store = state.store.lock().unwrap();
            match store
                .state
                .projects
                .iter_mut()
                .find(|p| p.id == tracking.project_id)
            {
                None => Err("project-gone"),
                Some(project) => {
                    if let Some(existing) = project.chats.iter().find(|c| c.url == found) {
                        Ok(("already-saved", Some(existing.id.clone())))
                    } else if project.chats.len() >= organize::MAX_CHATS_PER_PROJECT {
                        Err("project-full")
                    } else {
                        let chat_id = uuid::Uuid::new_v4().to_string();
                        project.chats.push(organize::SavedChat {
                            id: chat_id.clone(),
                            title: tracking.title.clone(),
                            url: found,
                            account_id: tracking.account_id.clone(),
                            tags: Vec::new(),
                            status: String::new(),
                        });
                        match store.save_state() {
                            Ok(()) => Ok(("captured", Some(chat_id))),
                            Err(_) => Err("save-failed"),
                        }
                    }
                }
            }
        };
        match outcome {
            Ok((status, chat_id)) => finish_new_side_chat(&app, &id, status, chat_id, None),
            Err(code) => finish_new_side_chat(&app, &id, "error", None, Some(code)),
        }
        return;
    }
}

/// Start a new side chat for a project: wake/switch to the chosen
/// account, open the muse.ai new-side-chat page (/thread/new —
/// never home, which redirects to the main chat) in its own
/// webview, and track that webview's URL until the created
/// chat's URL (/thread/<uuid>) appears — then file
/// {title, link, account} into the project with no pasting.
/// One capture at a time; Cancel and the 10-minute timeout end
/// it honestly. Fail-closed route rules are untouched: while
/// the route is blocked the page simply does not load, and
/// tracking waits or times out.
#[tauri::command]
async fn start_new_side_chat(
    app: AppHandle,
    project_id: String,
    account_id: String,
    title: String,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let title = organize::clean_title(&title)?;
    if app
        .state::<AppState>()
        .new_chat_tracking
        .lock()
        .unwrap()
        .is_some()
    {
        return Err(
            "A new side chat is already being tracked. Cancel it first, or finish it.".to_string(),
        );
    }
    let (project_name, account_name, last_url) = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        check_chat_account(&store, &account_id)?;
        let Some(project) = store.state.projects.iter().find(|p| p.id == project_id) else {
            return Err("That project no longer exists.".to_string());
        };
        if project.chats.len() >= organize::MAX_CHATS_PER_PROJECT {
            return Err("That project is full.".to_string());
        }
        let account = store
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .expect("checked above");
        (
            project.name.clone(),
            account.name.clone(),
            account.last_url.clone(),
        )
    };
    // Wake/switch first (same path as opening a saved chat), so
    // the webview exists and the fail-closed visibility applies.
    switch_account(app.clone(), account_id.clone()).await?;
    let Some(webview) = app.get_webview(&account_label(&account_id)) else {
        return Err(
            "That account's page could not be opened yet. Try opening the account first."
                .to_string(),
        );
    };
    // Baseline: the new-chat page itself, home, and where the
    // account was (current webview URL + persisted last_url —
    // either may be its main chat, which must never capture).
    // The settle window in the poll adds wherever it lands.
    let mut baseline = vec![new_side_chat_url(), home_url(), HOME_URL.to_string()];
    if let Ok(url) = webview.url() {
        baseline.push(url.to_string());
    }
    if let Some(last_url) = last_url {
        baseline.push(last_url);
    }
    let id = uuid::Uuid::new_v4().to_string();
    {
        let state = app.state::<AppState>();
        *state.new_chat_tracking.lock().unwrap() = Some(NewChatTracking {
            id: id.clone(),
            project_id,
            account_id,
            title,
            project_name,
            account_name,
            expires_at: now_secs() + NEW_CHAT_TRACKING_SECS,
        });
    }
    let new_chat_page = Url::parse(&new_side_chat_url()).map_err(|e| e.to_string())?;
    if let Err(error) = webview.navigate(new_chat_page) {
        // Nothing to track if the page never opens: clear the
        // slot so the banner cannot claim a dead capture.
        let state = app.state::<AppState>();
        *state.new_chat_tracking.lock().unwrap() = None;
        emit_state(&app);
        return Err(format!("The new-chat page could not be opened: {error}"));
    }
    tauri::async_runtime::spawn(poll_new_side_chat(app.clone(), id, baseline));
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Cancel the in-flight capture. The account page stays where it
/// is; nothing is filed. No event: the shell that asked to
/// cancel shows its own confirmation.
#[tauri::command]
async fn cancel_new_side_chat(app: AppHandle) -> Result<Snapshot, String> {
    {
        let state = app.state::<AppState>();
        *state.new_chat_tracking.lock().unwrap() = None;
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Undo restore: the shell sends back the organize state from
/// before a delete/move. Validated strictly (like a backup), then
/// references repaired; account membership only for accounts that
/// still exist.
#[tauri::command]
async fn restore_organize(
    app: AppHandle,
    folders: Vec<organize::AccountFolder>,
    projects: Vec<organize::Project>,
    account_folders: Vec<(String, Option<String>)>,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    organize::validate_strict(&folders, &projects)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.state.folders = folders;
        store.state.projects = projects;
        for (account_id, folder_id) in &account_folders {
            if let Some(account) = store
                .state
                .accounts
                .iter_mut()
                .find(|a| &a.id == account_id)
            {
                account.folder_id = folder_id.clone();
            }
        }
        store.state.sanitize_organize();
        store.save_state()?;
    }
    organize_save(&app)
}

/// Hide account webviews while a shell modal is open (they are native
/// views layered above the shell and would cover the modal), restore the
/// active account when it closes.
#[tauri::command]
async fn set_modal_open(app: AppHandle, open: bool) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        *state.modal_open.lock().unwrap() = open;
    }
    if open {
        // An already-open auth popup is a separate window and
        // would stay visible/interactive over the modal.
        close_auth_popups(&app);
    }
    // show_active respects both modal state and route phase.
    show_active_account_webview(&app);
    Ok(())
}

const MAX_CONF_BYTES: usize = 256 * 1024;

/// Read a user-picked text file with a hard cap enforced while
/// reading, not just by a metadata check beforehand: metadata
/// can race a swap/symlink, and a huge file must never be loaded
/// whole just to be rejected for size afterwards. `Ok(None)`
/// means the file is over the cap.
fn read_text_capped(path: &str, max_bytes: usize) -> std::io::Result<Option<String>> {
    use std::io::Read;
    let file = std::fs::File::open(path)?;
    let mut text = String::new();
    file.take(max_bytes as u64 + 1).read_to_string(&mut text)?;
    if text.len() > max_bytes {
        return Ok(None);
    }
    Ok(Some(text))
}

fn config_hash(text: &str) -> String {
    // FNV-1a over the normalized text: duplicate detection only.
    // The config contains a high-entropy private key, so the hash
    // reveals nothing usable.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.replace("\r\n", "\n").trim().bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn import_profile_inner(
    app: &AppHandle,
    provider: String,
    name: String,
    text: String,
    target_profile_id: Option<String>,
) -> Result<Snapshot, String> {
    if text.len() > MAX_CONF_BYTES {
        return Err(
            "That file is too large to be a WireGuard .conf (limit 256 KB). Pick the config file your provider gave you."
                .to_string(),
        );
    }
    let parsed = wgconf::parse_wireguard_conf(&text).map_err(|e| e.0)?;
    let summary = wgconf::summarize(&parsed);
    let hash = config_hash(&text);
    // Decide what this import lands on:
    // - explicit Re-import target: overwrite that profile in place,
    //   keeping its id (and name unless the user typed a new one);
    // - same config as a profile that needs re-import: heal that
    //   profile instead of refusing as a duplicate;
    // - same config as a healthy profile: refuse as a duplicate;
    // - otherwise: a brand-new profile.
    let heal_target = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        if let Some(target) = &target_profile_id {
            if !store.state.profiles.iter().any(|p| &p.id == target) {
                return Err("That profile no longer exists.".to_string());
            }
        }
        match store
            .state
            .profiles
            .iter()
            .find(|p| p.config_hash.as_deref() == Some(hash.as_str()))
        {
            Some(existing)
                if Some(existing.id.as_str()) != target_profile_id.as_deref()
                    && !store.profile_needs_reimport(&existing.id) =>
            {
                return Err(format!(
                    "This exact config is already imported as \u{201c}{}\u{201d}. Select it in the profile list instead of importing it again.",
                    existing.name
                ));
            }
            Some(existing)
                if target_profile_id.is_none()
                    || target_profile_id.as_deref() == Some(existing.id.as_str()) =>
            {
                Some(existing.id.clone())
            }
            Some(existing) => {
                // Same config already belongs to another profile
                // that needs re-import; landing it on the explicit
                // target would duplicate the config across profiles.
                return Err(format!(
                    "This exact config already belongs to \u{201c}{}\u{201d}. Re-import it onto that profile instead.",
                    existing.name
                ));
            }
            None => target_profile_id.clone(),
        }
    };
    let profile_id = heal_target.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let (route_is_vpn, persisted) = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        // A vault failure before any in-memory change is a clean
        // error. A state-save failure rolls the state back
        // (save_state contract), so the vault entry must roll
        // back too — otherwise the new secret sits orphaned, or
        // replaces the healed profile's old secret under rolled-
        // back metadata. The reconnect below still runs so no
        // tunnel keeps carrying traffic under a stale selection.
        let previous_vault = store.vault_get(&profile_id).ok().flatten();
        store.vault_put(&profile_id, &text)?;
        if let Some(existing) = store.state.profiles.iter_mut().find(|p| p.id == profile_id) {
            existing.provider = wgconf::sanitize_name(&provider, "WireGuard");
            existing.endpoint_host = summary.endpoint_host.clone();
            existing.endpoint_port = summary.endpoint_port;
            existing.config_hash = Some(hash);
            if !name.trim().is_empty() {
                existing.name = wgconf::sanitize_name(&name, "VPN profile");
            }
        } else {
            store.state.profiles.push(VpnProfileMeta {
                id: profile_id.clone(),
                name: wgconf::sanitize_name(&name, "VPN profile"),
                provider: wgconf::sanitize_name(&provider, "WireGuard"),
                endpoint_host: summary.endpoint_host.clone(),
                endpoint_port: summary.endpoint_port,
                config_hash: Some(hash),
            });
        }
        store.state.selected_profile_id = Some(profile_id.clone());
        let persisted = store.save_state();
        if persisted.is_err() {
            match previous_vault {
                Some(previous) => {
                    let _ = store.vault_put(&profile_id, &previous);
                }
                None => {
                    let _ = store.vault_remove(&profile_id);
                }
            }
        }
        (matches!(store.state.route, RoutePref::Vpn), persisted)
    };
    if route_is_vpn {
        // The imported profile is now selected; reconnect through it
        // instead of silently staying on the previous tunnel.
        // Block before emitting/toasting, so no snapshot shows the
        // imported profile as Connected on the old exit.
        request_route(app.clone(), RoutePref::Vpn);
    } else {
        // Selected profile changed: isolation follows it immediately,
        // VPN off included.
        refresh_isolation(app, true);
    }
    record_activity(app, "profile-import", None, "wireguard");
    if !summary.full_tunnel {
        toast(
            app,
            "Note: this config does not route all traffic (AllowedIPs is not 0.0.0.0/0).",
        );
    }
    emit_state(app);
    persisted?;
    Ok(snapshot(app))
}

#[tauri::command]
async fn import_profile(
    app: AppHandle,
    provider: String,
    name: String,
    path: String,
    profile_id: Option<String>,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let text = read_text_capped(&path, MAX_CONF_BYTES)
        .map_err(|e| format!("Could not read that file: {e}"))?
        .ok_or_else(|| {
            "That file is too large to be a WireGuard .conf (limit 256 KB). Pick the config file your provider gave you."
                .to_string()
        })?;
    import_profile_inner(&app, provider, name, text, profile_id)
}

/// Paste fallback for when the native file picker misbehaves. Same strict
/// parser and encrypted storage; the text is never logged.
#[tauri::command]
async fn import_profile_text(
    app: AppHandle,
    provider: String,
    name: String,
    text: String,
    profile_id: Option<String>,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    if text.trim().is_empty() {
        return Err("Paste the whole .conf contents first.".to_string());
    }
    import_profile_inner(&app, provider, name, text, profile_id)
}

#[tauri::command]
async fn select_profile(app: AppHandle, profile_id: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let (route_is_vpn, isolation_changed, persisted) = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if !store.state.profiles.iter().any(|p| p.id == profile_id) {
            return Err("That profile no longer exists.".to_string());
        }
        let before = current_effective(&store);
        store.state.selected_profile_id = Some(profile_id);
        // A persist failure must not strand the old tunnel
        // running under the new selection: the reconnect below
        // still happens (and re-persists), then the error is
        // reported.
        let persisted = store.save_state();
        (
            matches!(store.state.route, RoutePref::Vpn),
            effective_values_changed(&before, &current_effective(&store)),
            persisted,
        )
    };
    if route_is_vpn {
        // Switching profile while connected must reconnect through
        // the new profile (fail-closed), never silently stay on the
        // old tunnel. Block first, before emitting a snapshot that
        // shows the new profile as Connected or pushing its
        // isolation values onto pages still exiting via the old
        // profile. The frontend used to be responsible for this;
        // the backend owns it now so no caller can forget.
        request_route(app.clone(), RoutePref::Vpn);
        refresh_isolation(&app, false);
    } else {
        refresh_isolation(&app, isolation_changed);
    }
    emit_state(&app);
    persisted?;
    Ok(snapshot(&app))
}

#[tauri::command]
async fn rename_profile(
    app: AppHandle,
    profile_id: String,
    name: String,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    let before = current_effective(&store);
    let Some(profile) = store.state.profiles.iter_mut().find(|p| p.id == profile_id) else {
        return Err("That profile no longer exists.".to_string());
    };
    profile.name = wgconf::sanitize_name(&name, "VPN profile");
    store.save_state()?;
    let changed = effective_values_changed(&before, &current_effective(&store));
    drop(store);
    emit_state(&app);
    // The profile name drives Auto timezone detection; reload only
    // when detection actually landed somewhere else.
    refresh_isolation(&app, changed);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn delete_profile(app: AppHandle, profile_id: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let (reapply_vpn, isolation_changed, persisted) = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if !store.state.profiles.iter().any(|p| p.id == profile_id) {
            return Err("That profile no longer exists.".to_string());
        }
        let before = current_effective(&store);
        let was_selected = store.state.selected_profile_id.as_deref() == Some(profile_id.as_str());
        let route_is_vpn = matches!(store.state.route, RoutePref::Vpn);
        store.state.profiles.retain(|p| p.id != profile_id);
        // Last profile gone: a remembered VPN route has nothing
        // left to restore through.
        store.state.forget_deleted_vpn_profiles();
        if was_selected {
            store.state.selected_profile_id = store.state.profiles.first().map(|p| p.id.clone());
        }
        // Persist the delete before removing the vault entry:
        // a state-save failure rolls the metadata back, and the
        // secret must still be there for the restored profile
        // (vault-first left a profile with no config). A vault
        // failure after the state lands leaves an orphaned
        // encrypted entry and is reported; reapply below runs
        // regardless so no tunnel keeps the deleted profile.
        let persisted = store
            .save_state()
            .and_then(|()| store.vault_remove(&profile_id));
        (
            was_selected && route_is_vpn,
            effective_values_changed(&before, &current_effective(&store)),
            persisted,
        )
    };
    if reapply_vpn {
        // Never keep a tunnel running on a deleted profile.
        // Block before emitting, so no snapshot shows the
        // fallback profile as Connected on the deleted tunnel.
        request_route(app.clone(), RoutePref::Vpn);
    } else {
        // Selection may have fallen back to another profile (or none
        // -> neutral UTC): pages must follow at once, but only
        // reload when the presented values actually changed.
        refresh_isolation(&app, isolation_changed);
    }
    emit_state(&app);
    persisted?;
    Ok(snapshot(&app))
}

/// Save (bound to this exact proxy setting) or delete (empty
/// password) the manual-proxy password. The binding is what
/// stops a later host change from sending this password to a
/// different server when the field is left empty.
#[tauri::command]
async fn set_manual_password(
    app: AppHandle,
    password: String,
    proxy_type: Option<String>,
    host: Option<String>,
    port: Option<u16>,
    username: Option<String>,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    if password.is_empty() {
        store.vault_remove(MANUAL_PASSWORD_KEY)?;
    } else {
        let (Some(proxy_type), Some(host), Some(port)) = (proxy_type, host, port) else {
            return Err(
                "Enter the proxy host and port first, then apply with the password.".to_string(),
            );
        };
        if !route::manual_route_valid(&proxy_type, &host, port) {
            return Err(
                "That manual proxy setting is not valid. Check the type, host, and port, then apply again."
                    .to_string(),
            );
        }
        let binding = store::ManualPasswordBinding::new(
            &proxy_type,
            &host,
            port,
            username.as_deref().unwrap_or_default(),
            &password,
        );
        store.vault_put(MANUAL_PASSWORD_KEY, &binding.encode()?)?;
    }
    drop(store);
    Ok(snapshot(&app))
}

/// Apply a manual proxy with a newly typed password. The
/// candidate is verified through the forwarder path *before*
/// the saved password is overwritten: saving first meant a
/// typo'd host/password destroyed the previously saved
/// password even though the route never came up. On a failed
/// proof nothing changes — old password, old route. On success
/// the password is saved (bound to this proxy) and the route
/// is requested, which re-verifies through the normal path.
#[tauri::command]
async fn apply_manual_proxy(
    app: AppHandle,
    proxy_type: String,
    host: String,
    port: u16,
    username: String,
    password: String,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let host = host.trim().to_string();
    let username = username.trim().to_string();
    if password.is_empty()
        || !route::manual_route_valid(&proxy_type, &host, port)
        || username.len() > 255
        || (proxy_type == "socks5" && password.len() > 255)
    {
        return Err(
            "That manual proxy setting is not valid. Check the type, host, port, and credentials, then apply again."
                .to_string(),
        );
    }
    let generation = app.state::<AppState>().route_gate.current();
    let bare_host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let upstream = if proxy_type == "http" {
        Upstream::Http {
            host: bare_host,
            port,
            username: username.clone(),
            password: password.clone(),
        }
    } else {
        Upstream::Socks5 {
            host: bare_host,
            port,
            username: username.clone(),
            password: password.clone(),
        }
    };
    let probe_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = probe_app.state::<AppState>();
        if !ensure_direct_baseline(&state) {
            return Err(NO_BASELINE_MESSAGE.to_string());
        }
        verify_upstream_route(&state, upstream, "manual proxy").map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())??;
    // A route request or lock landing during the probe wins:
    // never overwrite the password or resurrect this route
    // over the user's newer choice.
    let state = app.state::<AppState>();
    if *state.locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    if !state.route_gate.is_current(generation) {
        let lang = {
            let store = state.store.lock().unwrap();
            ui_lang(&store)
        };
        return Err(if lang == "id" {
            "Rute berubah saat proxy diperiksa, jadi password baru tidak disimpan. Terapkan lagi kalau masih mau memakai proxy ini.".to_string()
        } else {
            "The route changed while the proxy was being checked, so the new password was not saved. Apply again if you still want this proxy.".to_string()
        });
    }
    {
        let mut store = state.store.lock().unwrap();
        let binding =
            store::ManualPasswordBinding::new(&proxy_type, &host, port, &username, &password);
        store.vault_put(MANUAL_PASSWORD_KEY, &binding.encode()?)?;
    }
    *state.reconnect_attempts.lock().unwrap() = 0;
    request_route(
        app.clone(),
        RoutePref::Manual {
            proxy_type,
            host,
            port,
            username,
        },
    );
    Ok(snapshot(&app))
}

// ------------------------------------------------- alternative routes
// (optional VLESS/VMess + SSH; WireGuard stays the default route)

/// Import a pasted vless:// or vmess:// link. The link text (which
/// contains a UUID credential) goes to the encrypted vault; only
/// non-secret metadata is kept in state and shown in the UI.
#[tauri::command]
async fn import_alt_link(app: AppHandle, name: String, link: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let lang = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        ui_lang(&store)
    };
    let parsed = altroute::parse_link(&link, lang)?;
    let hash = config_hash(link.trim());
    let profile_id = uuid::Uuid::new_v4().to_string();
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if let Some(existing) = store
            .state
            .alt_profiles
            .iter()
            .find(|p| p.config_hash.as_deref() == Some(hash.as_str()))
        {
            return Err(if lang == "id" {
                format!(
                    "Link yang sama persis sudah ada sebagai \u{201c}{}\u{201d}. Pakai profil itu saja.",
                    existing.name
                )
            } else {
                format!(
                    "This exact link is already saved as \u{201c}{}\u{201d}. Use that profile instead.",
                    existing.name
                )
            });
        }
        store.vault_put(&profile_id, link.trim())?;
        let fallback = if parsed.name.trim().is_empty() {
            format!("{} {}", parsed.summary(), parsed.host)
        } else {
            parsed.name.clone()
        };
        store.state.alt_profiles.push(AltProfileMeta {
            id: profile_id.clone(),
            name: wgconf::sanitize_name(
                if name.trim().is_empty() {
                    &fallback
                } else {
                    &name
                },
                "Route profile",
            ),
            kind: parsed.protocol.clone(),
            host: parsed.host.clone(),
            port: parsed.port,
            summary: parsed.summary(),
            config_hash: Some(hash),
            username: None,
            host_key_fingerprint: None,
        });
        if let Err(e) = store.save_state() {
            // State rolled back: do not orphan the secret.
            let _ = store.vault_remove(&profile_id);
            return Err(e);
        }
    }
    record_activity(&app, "profile-import", None, &parsed.protocol);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Save an SSH tunnel profile. Password / private-key text goes to
/// the encrypted vault; the key file is read here in Rust so its
/// contents never pass through the frontend.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshProfileInput {
    name: String,
    host: String,
    port: u16,
    username: String,
    password: Option<String>,
    key_path: Option<String>,
    key_passphrase: Option<String>,
}

#[tauri::command]
async fn save_ssh_profile(app: AppHandle, input: SshProfileInput) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let SshProfileInput {
        name,
        host,
        port,
        username,
        password,
        key_path,
        key_passphrase,
    } = input;
    let lang = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        ui_lang(&store)
    };
    sshroute::validate_ssh_fields(&host, port, &username, lang)?;
    let secret = if let Some(path) = key_path.filter(|p| !p.trim().is_empty()) {
        // Capped while reading: an oversized file is rejected
        // without ever being loaded whole.
        let key_text = read_text_capped(&path, 64 * 1024)
            .map_err(|_| {
                if lang == "id" {
                    "File private key itu tidak bisa dibaca. Pilih file private key OpenSSH (bukan .pub).".to_string()
                } else {
                    "That private key file could not be read. Pick the OpenSSH private key (not the .pub file).".to_string()
                }
            })?
            .unwrap_or_default();
        if !key_text.contains("PRIVATE KEY") {
            return Err(if lang == "id" {
                "File itu sepertinya bukan private key SSH. Pilih file private key OpenSSH (bukan .pub).".to_string()
            } else {
                "That file does not look like an SSH private key. Pick the OpenSSH private key (not the .pub file).".to_string()
            });
        }
        sshroute::SshSecret {
            password: None,
            key_text: Some(key_text),
            key_passphrase: key_passphrase.filter(|p| !p.is_empty()),
        }
    } else {
        let password = password.unwrap_or_default();
        if password.is_empty() {
            return Err(if lang == "id" {
                "Isi password SSH, atau pilih file private key.".to_string()
            } else {
                "Enter the SSH password, or pick a private key file.".to_string()
            });
        }
        sshroute::SshSecret {
            password: Some(password),
            key_text: None,
            key_passphrase: None,
        }
    };
    let secret_text = serde_json::to_string(&secret).map_err(|e| e.to_string())?;
    let host = host.trim().to_string();
    let username = username.trim().to_string();
    let profile_id = uuid::Uuid::new_v4().to_string();
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.vault_put(&profile_id, &secret_text)?;
        let display_name = if name.trim().is_empty() {
            format!("SSH {host}")
        } else {
            name.clone()
        };
        store.state.alt_profiles.push(AltProfileMeta {
            id: profile_id.clone(),
            name: wgconf::sanitize_name(&display_name, "SSH profile"),
            kind: "ssh".to_string(),
            summary: format!("SSH · {username}@{host}"),
            host,
            port,
            config_hash: None,
            username: Some(username),
            host_key_fingerprint: None,
        });
        if let Err(e) = store.save_state() {
            let _ = store.vault_remove(&profile_id);
            return Err(e);
        }
    }
    record_activity(&app, "profile-import", None, "ssh");
    emit_state(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn delete_alt_profile(app: AppHandle, profile_id: String) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let (reapply, persisted) = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        // Validate before touching the vault: vault keys share
        // one namespace, so an unchecked id could delete the
        // manual-proxy password, a WireGuard config, or a stored
        // cookie through this command.
        if !store.state.alt_profiles.iter().any(|p| p.id == profile_id) {
            return Err("That route profile no longer exists.".to_string());
        }
        let was_active = store.state.route.alt_profile_id() == Some(profile_id.as_str());
        store.state.alt_profiles.retain(|p| p.id != profile_id);
        // A remembered previous route must not restore a deleted
        // profile when no-VPN mode is turned off later.
        store.state.forget_deleted_alt_profile(&profile_id);
        if was_active {
            store.state.route = RoutePref::Direct;
        }
        // As in delete_profile: persist first (rollback keeps
        // metadata + secret paired), then remove the vault
        // entry; reapply below regardless so the deleted
        // profile's tunnel never keeps carrying traffic.
        let persisted = store
            .save_state()
            .and_then(|()| store.vault_remove(&profile_id));
        (was_active, persisted)
    };
    if reapply {
        // Never keep a tunnel running on a deleted profile.
        // Request before emitting, so no snapshot claims Direct
        // while the forwarder still exits via the deleted route.
        request_route(app.clone(), RoutePref::Direct);
    }
    emit_state(&app);
    persisted?;
    Ok(snapshot(&app))
}

/// Forget the trusted SSH host key (after rebuilding a VPS). The
/// next connection records the new fingerprint trust-on-first-use.
#[tauri::command]
async fn reset_ssh_host_key(app: AppHandle, profile_id: String) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(profile) = store
            .state
            .alt_profiles
            .iter_mut()
            .find(|p| p.id == profile_id && p.kind == "ssh")
        else {
            return Err("That SSH profile no longer exists.".to_string());
        };
        profile.host_key_fingerprint = None;
        store.save_state()?;
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Pick an SSH private key file (path only; contents are read in
/// Rust by save_ssh_profile and never reach the frontend).
#[tauri::command]
async fn pick_ssh_key_file(app: AppHandle) -> Result<Option<String>, String> {
    ensure_unlocked(&app)?;
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    let mut builder = app
        .dialog()
        .file()
        .set_title("Choose the SSH private key file");
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    builder.pick_file(move |file| {
        let path = file
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(path);
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| format!("File picker failed: {e}"))
}

// ------------------------------------------------- account e-mail /
// layout / profile-data cleanup

/// Set, pause, or delete an account's sign-in e-mail. Only the
/// e-mail field is ever autofilled; no Muse password is stored.
#[tauri::command]
async fn set_account_email(
    app: AppHandle,
    account_id: String,
    email: Option<String>,
    autofill: bool,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let lang = ui_lang(&store);
        let cleaned = email
            .map(|e| e.trim().to_string())
            .filter(|e| !e.is_empty());
        if let Some(email) = &cleaned {
            if !autofill::valid_email(email) {
                return Err(if lang == "id" {
                    "Alamat email itu sepertinya belum benar. Cek lagi, contoh: nama@example.com."
                        .to_string()
                } else {
                    "That e-mail address does not look right. Check it, e.g. name@example.com."
                        .to_string()
                });
            }
        }
        let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) else {
            return Err("That account no longer exists.".to_string());
        };
        account.email = cleaned;
        account.email_autofill = autofill;
        store.save_state()?;
    }
    refresh_autofill(&app);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Delete one account's isolated browser profile data (cookies,
/// storage, cache) while keeping the account itself. The account
/// will need to sign in again. Confirmation is the caller's job and
/// must say exactly that.
#[tauri::command]
async fn clear_account_data(app: AppHandle, account_id: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let account = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .cloned()
            .ok_or_else(|| "That account no longer exists.".to_string())?
    };
    if let Some(webview) = app.get_webview(&account_label(&account_id)) {
        let _ = webview.close();
    }
    close_auth_popups(&app);
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        let _ = app.remove_profile(profile_bytes(&account)).await;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let dir = {
            let state = app.state::<AppState>();
            let store = state.store.lock().unwrap();
            store.account_data_dir(&account_id)
        };
        let _ = std::fs::remove_dir_all(dir);
    }
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if let Some(stored) = store.state.accounts.iter_mut().find(|a| a.id == account_id) {
            stored.last_url = None;
        }
        store.save_state()?;
    }
    // Pending cards belonged to the wiped page; the trust config
    // itself is an app setting and stays.
    forget_auto_approve(&app, &account_id);
    // Recreate the permanent webview with a clean profile. It stays
    // hidden while the route is blocked or a modal is open.
    create_account_webview(&app, &account)?;
    show_active_account_webview(&app);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Remember "Skip this version" for the update card. The next newer
/// release is offered again; a manual check always shows its result.
#[tauri::command]
async fn skip_update_version(app: AppHandle, version: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.state.skipped_update_version = update::parse_version(&version)
            .map(|_| version.trim().trim_start_matches('v').to_string());
        store.save_state()?;
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Frontend-reported startup/panel failure: persist it to
/// startup-error.txt so the user has a file to attach to a report.
#[tauri::command]
async fn report_startup_error(app: AppHandle, stage: String, error: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let store = state.store.lock().unwrap();
    let stage: String = stage.chars().take(80).collect();
    let error: String = error.chars().take(500).collect();
    diag::write_startup_error(store.data_dir(), env!("CARGO_PKG_VERSION"), &stage, &error);
    Ok(())
}

// ------------------------------------------------- session cookie
// import (user's own cookie, encrypted, per account)

/// Cookie operations need the account's webview; a sleeping account
/// has none by design. Fail before touching the vault, with the
/// remedy named, instead of storing/removing and then erroring (or
/// claiming removal while the profile cookie survives).
fn ensure_account_awake(app: &AppHandle, account_id: &str) -> Result<(), String> {
    let state = app.state::<AppState>();
    let store = state.store.lock().unwrap();
    match store.state.accounts.iter().find(|a| a.id == account_id) {
        None => Err("That account no longer exists.".to_string()),
        Some(account) if account.sleeping => Err(
            "That account is asleep. Wake it first (click it in the sidebar), then try again."
                .to_string(),
        ),
        Some(_) => Ok(()),
    }
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The language session dialogs/errors speak: the frontend's UI
/// language passed explicitly, falling back to the stored one.
/// (Native file-dialog titles cannot read the shell's language
/// themselves, so the caller names it.)
fn session_lang(app: &AppHandle, lang: &str) -> &'static str {
    match lang {
        "id" => "id",
        "en" => "en",
        _ => {
            let state = app.state::<AppState>();
            let store = state.store.lock().unwrap();
            ui_lang(&store)
        }
    }
}

/// Unlocked + account exists + awake, judged under the store lock
/// so a delete/sleep racing a dialog, decrypt or inject cannot
/// slip between the check and the vault write it guards. Callers
/// re-run this immediately before writing/applying, not only at
/// command entry.
fn check_unlocked_awake(app: &AppHandle, account_id: &str, lang: &str) -> Result<Account, String> {
    let state = app.state::<AppState>();
    let store = state.store.lock().unwrap();
    if *state.locked.lock().unwrap() {
        return Err(if lang == "id" {
            "Muse Deck terkunci. Buka kuncinya dulu.".to_string()
        } else {
            "Muse Deck is locked. Unlock it first.".to_string()
        });
    }
    match store.state.accounts.iter().find(|a| a.id == account_id) {
        None => Err(if lang == "id" {
            "Akun itu sudah tidak ada.".to_string()
        } else {
            "That account no longer exists.".to_string()
        }),
        Some(account) if account.sleeping => Err(if lang == "id" {
            "Akun itu sedang tidur. Bangunkan dulu (klik di sidebar), lalu coba lagi.".to_string()
        } else {
            "That account is asleep. Wake it first (click it in the sidebar), then try again."
                .to_string()
        }),
        Some(account) => Ok(account.clone()),
    }
}

/// The Domain value a cookie jar understands for this cookie:
/// host-only cookies carry the bare host, domain cookies the
/// leading-dot spelling. Omitting the domain entirely leaves
/// some engines with an empty domain they silently drop, and
/// always sending the bare host widens host-only cookies to
/// subdomains on others — the dot is the distinction every
/// engine's cookie store records.
fn cookie_domain_arg(domain: &str, host_only: bool) -> String {
    let domain = cookie::normalize_domain(domain);
    if host_only {
        domain
    } else {
        format!(".{domain}")
    }
}

fn delete_cookie_from_webview(
    webview: &tauri::Webview,
    name: &str,
    domain: &str,
    path: &str,
    host_only: bool,
) -> Result<(), String> {
    let cookie = tauri::webview::cookie::Cookie::build((name.to_string(), ""))
        .domain(cookie_domain_arg(domain, host_only))
        .path(path.to_string())
        .build();
    webview
        .delete_cookie(cookie)
        .map_err(|e| format!("Could not remove a cookie from that account: {e}"))
}

fn apply_cookies_to_webview(
    app: &AppHandle,
    account_id: &str,
    cookies: &[cookie::StoredCookie],
) -> Result<(), String> {
    // Re-validate at injection time: stored cookies can arrive via
    // backup import, bypassing the paste parser's muse.ai guard.
    cookie::validate_stored(cookies)?;
    let webview = app.get_webview(&account_label(account_id)).ok_or_else(|| {
        "That account view is not ready yet. Open the account once, then try again.".to_string()
    })?;
    let now = now_unix();
    let mut applied = 0usize;
    for stored in cookies {
        // Setting an expired cookie deletes it in the jar; skip it
        // instead of claiming the session was applied.
        if stored.expires_unix.is_some_and(|expires| expires <= now) {
            continue;
        }
        // Recorded attributes are respected; a legacy cookie with
        // none keeps the historical Secure/HttpOnly/Lax apply.
        // Host-only cookies must not widen to subdomains.
        let mut builder =
            tauri::webview::cookie::Cookie::build((stored.name.clone(), stored.value.clone()))
                .domain(cookie_domain_arg(
                    &stored.domain,
                    stored.host_only_or_default(),
                ))
                .path(stored.path.clone())
                .secure(stored.secure_or_default())
                .http_only(stored.http_only_or_default());
        builder = match &stored.same_site {
            None => builder.same_site(tauri::webview::cookie::SameSite::Lax),
            Some(None) => builder,
            Some(Some(value)) => builder.same_site(match value.as_str() {
                "strict" => tauri::webview::cookie::SameSite::Strict,
                "none" => tauri::webview::cookie::SameSite::None,
                _ => tauri::webview::cookie::SameSite::Lax,
            }),
        };
        builder = match stored.expires_unix {
            Some(expires) => {
                let when =
                    tauri::webview::cookie::time::OffsetDateTime::from_unix_timestamp(expires)
                        .map_err(|_| "A stored cookie has an invalid expiry.".to_string())?;
                builder.expires(when)
            }
            // No expiry recorded: a session cookie, explicitly.
            None => builder.expires(None::<tauri::webview::cookie::time::OffsetDateTime>),
        };
        webview
            .set_cookie(builder.build())
            .map_err(|e| format!("Could not set the cookie in that account: {e}"))?;
        applied += 1;
    }
    if applied == 0 {
        return Err(
            "Every stored cookie for this account has expired. Sign in again, or import a fresh session."
                .to_string(),
        );
    }
    Ok(())
}

/// Reload the account page home after a cookie change, only while
/// the route allows traffic (fail-closed) and the app is unlocked.
fn reload_account_if_route_allowed(app: &AppHandle, account_id: &str) {
    let state = app.state::<AppState>();
    if *state.locked.lock().unwrap() || !state.machine.lock().unwrap().traffic_allowed() {
        return;
    }
    if let Some(webview) = app.get_webview(&account_label(account_id)) {
        let _ = webview.navigate(Url::parse(&home_url()).unwrap());
    }
}

/// Import a pasted Muse session cookie for one account: stored
/// encrypted in the vault, injected into that account's webview
/// only, then the page reloads so the session takes effect.
#[tauri::command]
async fn import_cookie(
    app: AppHandle,
    account_id: String,
    paste: String,
) -> Result<Snapshot, String> {
    let lang = session_lang(&app, "");
    check_unlocked_awake(&app, &account_id, lang)?;
    let cookies = cookie::parse_cookie_paste(&paste, lang)?;
    // Vault write judged under the store lock: an account deleted
    // or slept, or an app locked, since entry must not leave an
    // orphan vault entry behind.
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if *state.locked.lock().unwrap() {
            return Err("Muse Deck is locked. Unlock it first.".to_string());
        }
        match store.state.accounts.iter().find(|a| a.id == account_id) {
            None => return Err("That account no longer exists.".to_string()),
            Some(account) if account.sleeping => {
                return Err(
                    "That account is asleep. Wake it first (click it in the sidebar), then try again."
                        .to_string(),
                );
            }
            Some(_) => {}
        }
        let text = serde_json::to_string(&cookies).map_err(|e| e.to_string())?;
        store.vault_put(&cookie::vault_key(&account_id), &text)?;
    }
    // Make sure the permanent webview exists before injecting.
    let account = check_unlocked_awake(&app, &account_id, lang)?;
    create_account_webview(&app, &account)?;
    check_unlocked_awake(&app, &account_id, lang)?;
    apply_cookies_to_webview(&app, &account_id, &cookies)?;
    reload_account_if_route_allowed(&app, &account_id);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Re-apply the stored cookie (e.g. after clearing profile data).
/// Never happens automatically: signing out in the page must stick
/// until the user explicitly re-applies.
#[tauri::command]
async fn apply_stored_cookie(app: AppHandle, account_id: String) -> Result<Snapshot, String> {
    let lang = session_lang(&app, "");
    check_unlocked_awake(&app, &account_id, lang)?;
    let cookies: Vec<cookie::StoredCookie> = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        match store.vault_get(&cookie::vault_key(&account_id)) {
            Ok(Some(text)) => serde_json::from_str(&text).map_err(|_| {
                "The stored cookie is damaged. Remove it and import again.".to_string()
            })?,
            _ => return Err("No cookie is stored for this account.".to_string()),
        }
    };
    check_unlocked_awake(&app, &account_id, lang)?;
    apply_cookies_to_webview(&app, &account_id, &cookies)?;
    reload_account_if_route_allowed(&app, &account_id);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Delete the stored cookie copy and the cookies themselves from
/// that account's webview.
#[tauri::command]
async fn remove_stored_cookie(app: AppHandle, account_id: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    ensure_account_awake(&app, &account_id)?;
    let cookies: Vec<cookie::StoredCookie> = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let cookies = match store.vault_get(&cookie::vault_key(&account_id)) {
            Ok(Some(text)) => serde_json::from_str(&text).unwrap_or_default(),
            _ => Vec::new(),
        };
        store.vault_remove(&cookie::vault_key(&account_id))?;
        cookies
    };
    if let Some(webview) = app.get_webview(&account_label(&account_id)) {
        for stored in &cookies {
            let _ = delete_cookie_from_webview(
                &webview,
                &stored.name,
                &stored.domain,
                &stored.path,
                stored.host_only_or_default(),
            );
        }
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

/// One live webview cookie as a stored cookie, attributes and
/// all. Cookies without a domain cannot be proven muse.ai, so
/// they never enter an export.
fn live_cookie_to_stored(
    live: &tauri::webview::cookie::Cookie<'static>,
) -> Option<cookie::StoredCookie> {
    let raw_domain = live.domain()?;
    // The jar spells a domain cookie with a leading dot and a
    // host-only cookie with the bare host; that distinction is
    // the only host-only signal the engines expose.
    let host_only = !raw_domain.trim().starts_with('.');
    let domain = cookie::normalize_domain(raw_domain);
    let path = match live.path() {
        Some(path) if path.starts_with('/') => path.to_string(),
        _ => "/".to_string(),
    };
    let expires_unix = live
        .expires_datetime()
        .map(|when| when.unix_timestamp())
        .or_else(|| live.max_age().map(|age| now_unix() + age.whole_seconds()));
    Some(cookie::StoredCookie {
        name: live.name().to_string(),
        value: live.value().to_string(),
        domain,
        path,
        // Unknown flags default on for a Muse session cookie: an
        // engine that does not report them must not strip Secure
        // (dropping __Secure- cookies) or HttpOnly on export.
        secure: Some(live.secure().unwrap_or(true)),
        http_only: Some(live.http_only().unwrap_or(true)),
        same_site: Some(live.same_site().map(|value| {
            match value {
                tauri::webview::cookie::SameSite::Strict => "strict",
                tauri::webview::cookie::SameSite::None => "none",
                _ => "lax",
            }
            .to_string()
        })),
        expires_unix,
        host_only: Some(host_only),
    })
}

/// Write a session file with owner-only permissions where the OS
/// has them (Unix 0600, set before any bytes land so an existing
/// wider-permission file is tightened first). Windows relies on
/// the user profile ACL of wherever the user chose to save.
fn write_session_file(path: &std::path::Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    // Temp file in the same folder + rename: a failed write
    // never truncates a pre-existing file at the picked path,
    // and the session file only appears whole.
    let dir = path.parent().unwrap_or_else(|| std::path::Path::new("."));
    let temp = dir.join(format!(
        ".muse-deck-session-{}-{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let write_temp = |temp: &std::path::Path| -> Result<(), String> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(temp)
            .map_err(|e| format!("Could not write the session file: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))
                .map_err(|e| format!("Could not write the session file: {e}"))?;
        }
        file.write_all(text.as_bytes())
            .and_then(|()| file.sync_all())
            .map_err(|e| format!("Could not write the session file: {e}"))
    };
    if let Err(error) = write_temp(&temp) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    // Rename over the target; Windows refuses to rename onto
    // an existing file, so only there fall back to removing
    // the target first (the temp is already complete).
    if std::fs::rename(&temp, path).is_err() {
        if path.exists() {
            let _ = std::fs::remove_file(path);
        }
        if let Err(error) = std::fs::rename(&temp, path) {
            let _ = std::fs::remove_file(&temp);
            return Err(format!("Could not write the session file: {error}"));
        }
    }
    Ok(())
}

/// Export this account's session as a password-encrypted file.
/// Cookies are read natively from the live webview, merged
/// live-first with the stored vault copy, encrypted natively, and
/// written to a user-picked path — values never reach the
/// frontend or logs. `Ok(false)` means the save dialog was
/// cancelled and nothing was written.
#[tauri::command]
async fn export_session_file(
    app: AppHandle,
    account_id: String,
    password: String,
    lang: String,
) -> Result<bool, String> {
    let lang = session_lang(&app, &lang);
    check_unlocked_awake(&app, &account_id, lang)?;
    cookie::check_session_password(&password, lang)?;
    let (account_name, stored, stored_damaged) = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        let account_name = store
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.name.clone())
            .unwrap_or_default();
        let (stored, damaged) = match store.vault_get(&cookie::vault_key(&account_id)) {
            Ok(Some(text)) => match serde_json::from_str::<Vec<cookie::StoredCookie>>(&text) {
                Ok(cookies) => (cookies, false),
                Err(_) => (Vec::new(), true),
            },
            Ok(None) => (Vec::new(), false),
            Err(_) => (Vec::new(), true),
        };
        (account_name, stored, damaged)
    };
    // The live webview is the source of truth; without one there
    // is no current session to export, only a possibly stale copy.
    let webview = app.get_webview(&account_label(&account_id)).ok_or_else(|| {
        if lang == "id" {
            "Tampilan akun itu belum siap. Buka akunnya sekali, masuk, lalu ekspor lagi."
                .to_string()
        } else {
            "That account view is not ready yet. Open the account once, sign in, then export again."
                .to_string()
        }
    })?;
    // cookies() blocks waiting on the engine (and deadlocks a
    // synchronous command on Windows): keep it off the async pool.
    let live = tauri::async_runtime::spawn_blocking(move || {
        webview
            .cookies()
            .map(|cookies| {
                cookies
                    .iter()
                    .filter_map(live_cookie_to_stored)
                    .collect::<Vec<_>>()
            })
            .map_err(|_| "Could not read this account's session cookies.".to_string())
    })
    .await
    .map_err(|e| format!("Could not read this account's session cookies: {e}"))??;
    // Stored-only is a possibly stale key: with no live
    // cookies the account is signed out (or never opened), and
    // exporting the stored copy would write a file that may
    // not sign anyone in. Refuse honestly.
    if live.is_empty() {
        return Err(if lang == "id" {
            "Cookie hidup akun ini kosong — kemungkinan belum masuk. Cookie tersimpan saja bisa basi, jadi tidak diekspor. Masuk dulu di akun ini, lalu ekspor lagi."
                .to_string()
        } else {
            "This account's live cookies are empty — it is probably signed out. Stored cookies alone may be stale, so they are not exported. Sign in on this account first, then export again."
                .to_string()
        });
    }
    let now = now_unix();
    let merged = cookie::merge_for_export(&stored, &live, now, lang)?;
    if merged.is_empty() {
        return Err(if stored_damaged {
            if lang == "id" {
                "Cookie tersimpan akun ini rusak dan tidak ada sesi aktif. Masuk dulu, lalu ekspor lagi."
                    .to_string()
            } else {
                "This account's stored cookie is damaged and there is no live session. Sign in first, then export again."
                    .to_string()
            }
        } else if lang == "id" {
            "Tidak ada sesi Muse untuk akun ini. Masuk dulu, lalu ekspor lagi.".to_string()
        } else {
            "No Muse session was found for this account. Sign in first, then export again."
                .to_string()
        });
    }
    // PBKDF2 at 600k iterations is deliberately slow: off-pool.
    // Encrypt refuses an over-cap or oversized session, so no
    // invalid file is ever offered a save path.
    let text = tauri::async_runtime::spawn_blocking(move || {
        cookie::encrypt_session(&account_name, &merged, &password, now, lang)
    })
    .await
    .map_err(|e| e.to_string())??;
    let (tx, rx) = std::sync::mpsc::channel::<Option<std::path::PathBuf>>();
    let mut builder = app
        .dialog()
        .file()
        .set_title(if lang == "id" {
            "Simpan file sesi Muse Deck terenkripsi"
        } else {
            "Save encrypted Muse Deck session file"
        })
        .set_file_name("muse-deck-session.json")
        .add_filter("Muse Deck session", &["json"]);
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    builder.save_file(move |file| {
        let path = file.and_then(|f| f.into_path().ok());
        let _ = tx.send(path);
    });
    let path = tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| e.to_string())?;
    let Some(path) = path else {
        return Ok(false);
    };
    // Auto-lock / sleep / delete may have engaged while the dialog
    // was open: re-judge under the store lock right before writing.
    check_unlocked_awake(&app, &account_id, lang)?;
    write_session_file(&path, &text)?;
    emit_state(&app);
    Ok(true)
}

/// Parked imports live this long between preview and confirmation.
const PARKED_IMPORT_TTL: std::time::Duration = std::time::Duration::from_secs(300);
/// At most this many parked imports at once; the oldest is evicted.
const PARKED_IMPORT_CAP: usize = 4;

/// Phase one of session import: pick + decrypt the file natively
/// and park its cookies under a one-time token. The frontend
/// learns only the source account name + cookie count, shows a
/// confirmation naming the target account, and either applies by
/// token or cancels. `Ok(None)` means the picker was cancelled
/// and nothing changed.
#[tauri::command]
async fn preview_session_import(
    app: AppHandle,
    account_id: String,
    password: String,
    lang: String,
) -> Result<Option<SessionImportPreview>, String> {
    let lang = session_lang(&app, &lang);
    check_unlocked_awake(&app, &account_id, lang)?;
    cookie::check_session_password(&password, lang)?;
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    let mut builder = app
        .dialog()
        .file()
        .set_title(if lang == "id" {
            "Pilih file sesi Muse Deck"
        } else {
            "Choose a Muse Deck session file"
        })
        .add_filter("Muse Deck session", &["json"]);
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    builder.pick_file(move |file| {
        let path = file
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(path);
    });
    let path = tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| e.to_string())?;
    let Some(path) = path else {
        return Ok(None);
    };
    check_unlocked_awake(&app, &account_id, lang)?;
    let text = read_text_capped(&path, cookie::SESSION_MAX_FILE_BYTES)
        .map_err(|_| {
            if lang == "id" {
                "File itu tidak bisa dibaca. Pilih file sesi Muse Deck.".to_string()
            } else {
                "That file could not be read. Choose a Muse Deck session file.".to_string()
            }
        })?
        .ok_or_else(|| {
            if lang == "id" {
                "File itu terlalu besar untuk file sesi Muse Deck. Tidak ada yang diubah."
                    .to_string()
            } else {
                "That file is too large to be a Muse Deck session file. Nothing was changed."
                    .to_string()
            }
        })?;
    let now = now_unix();
    let imported = tauri::async_runtime::spawn_blocking(move || {
        cookie::decrypt_session(&text, &password, now, lang)
    })
    .await
    .map_err(|e| e.to_string())??;
    // Auto-lock / sleep / delete may have engaged while picking or
    // decrypting: never park a session for a gone account.
    check_unlocked_awake(&app, &account_id, lang)?;
    let mut token_bytes = [0u8; 16];
    rand::fill(&mut token_bytes);
    let token = token_bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let preview = SessionImportPreview {
        token: token.clone(),
        account_name: imported.account_name,
        cookie_count: imported.cookies.len(),
    };
    {
        let state = app.state::<AppState>();
        let mut parked = state.parked_session_imports.lock().unwrap();
        let now_instant = std::time::Instant::now();
        parked.retain(|_, entry| entry.expires_at > now_instant);
        while parked.len() >= PARKED_IMPORT_CAP {
            let Some(oldest) = parked
                .iter()
                .min_by_key(|(_, entry)| entry.expires_at)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            parked.remove(&oldest);
        }
        parked.insert(
            token,
            ParkedSessionImport {
                account_id,
                cookies: imported.cookies,
                expires_at: now_instant + PARKED_IMPORT_TTL,
            },
        );
    }
    Ok(Some(preview))
}

/// Drop a parked import without applying it (confirmation
/// cancelled). Unknown tokens are already gone; that is fine.
#[tauri::command]
async fn cancel_session_import(app: AppHandle, token: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    state.parked_session_imports.lock().unwrap().remove(&token);
    Ok(())
}

/// The live jar's Muse cookie identities (name, domain, path,
/// host-only), for clearing/rollback. Other sites' cookies in
/// the profile are never touched.
fn muse_jar_identities(
    live: &[tauri::webview::cookie::Cookie<'static>],
) -> Vec<(String, String, String, bool)> {
    live.iter()
        .filter_map(|cookie| {
            let raw_domain = cookie.domain()?;
            if !cookie::allowed_domain(raw_domain) {
                return None;
            }
            let path = match cookie.path() {
                Some(path) if path.starts_with('/') => path.to_string(),
                _ => "/".to_string(),
            };
            Some((
                cookie.name().to_string(),
                cookie::normalize_domain(raw_domain),
                path,
                !raw_domain.trim().starts_with('.'),
            ))
        })
        .collect()
}

/// Best-effort undo of a failed session import: remove the new
/// file's cookies from the jar, put the old jar snapshot back,
/// and restore the old stored copy (only while the account still
/// exists — a deleted account must not regain a vault orphan).
/// Returns whether every step succeeded, so the error can be
/// honest about a partial rollback.
fn rollback_session_import(
    app: &AppHandle,
    account_id: &str,
    new_cookies: &[cookie::StoredCookie],
    old_jar: &[cookie::StoredCookie],
    old_stored_raw: &Option<String>,
) -> bool {
    let mut complete = true;
    if let Some(webview) = app.get_webview(&account_label(account_id)) {
        for cookie in new_cookies {
            if delete_cookie_from_webview(
                &webview,
                &cookie.name,
                &cookie.domain,
                &cookie.path,
                cookie.host_only_or_default(),
            )
            .is_err()
            {
                complete = false;
            }
        }
        let now = now_unix();
        // Dedupe and chunk: the old jar may hold more cookies than
        // the canonical session cap, and one apply call validates
        // at that cap — restoring must not fail on count alone.
        let mut seen = std::collections::HashSet::new();
        let restorable: Vec<cookie::StoredCookie> = old_jar
            .iter()
            .filter(|cookie| cookie.expires_unix.is_none_or(|expires| expires > now))
            .filter(|cookie| seen.insert(cookie.dedupe_key()))
            .cloned()
            .collect();
        for chunk in restorable.chunks(cookie::MAX_COOKIES) {
            if apply_cookies_to_webview(app, account_id, chunk).is_err() {
                complete = false;
            }
        }
    }
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    if store.state.accounts.iter().any(|a| a.id == account_id) {
        let restored = match old_stored_raw {
            Some(raw) => store.vault_put(&cookie::vault_key(account_id), raw),
            None => store.vault_remove(&cookie::vault_key(account_id)),
        };
        if restored.is_err() {
            complete = false;
        }
    }
    complete
}

/// Phase two of session import: apply a parked, confirmed import
/// to this one account. Existing Muse cookies in the jar that
/// are not in the file are cleared first, the new cookies are
/// injected, and the vault copy is committed only after the
/// inject succeeds — a partial failure attempts to roll the jar
/// and the stored copy back to their pre-import snapshot. The
/// token is one-time: it is consumed whether apply succeeds or
/// not, so a failed import starts again from the file.
#[tauri::command]
async fn apply_session_import(
    app: AppHandle,
    account_id: String,
    token: String,
    lang: String,
) -> Result<bool, String> {
    let lang = session_lang(&app, &lang);
    let parked = {
        let state = app.state::<AppState>();
        let removed = state.parked_session_imports.lock().unwrap().remove(&token);
        removed
    };
    let Some(parked) = parked else {
        return Err(if lang == "id" {
            "Impor itu sudah kedaluwarsa atau sudah dipakai. Pilih file sesinya lagi.".to_string()
        } else {
            "That import has expired or was already used. Choose the session file again."
                .to_string()
        });
    };
    if parked.account_id != account_id || parked.expires_at <= std::time::Instant::now() {
        return Err(if lang == "id" {
            "Impor itu sudah kedaluwarsa. Pilih file sesinya lagi.".to_string()
        } else {
            "That import has expired. Choose the session file again.".to_string()
        });
    }
    let cookies = parked.cookies;
    let account = check_unlocked_awake(&app, &account_id, lang)?;
    create_account_webview(&app, &account)?;
    let webview = app
        .get_webview(&account_label(&account_id))
        .ok_or_else(|| {
            if lang == "id" {
                "Tampilan akun itu belum siap. Buka akunnya sekali, lalu impor lagi.".to_string()
            } else {
                "That account view is not ready yet. Open the account once, then import again."
                    .to_string()
            }
        })?;
    // Snapshot the old stored copy and the old live jar before
    // touching either, for rollback.
    let old_stored_raw = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store
            .vault_get(&cookie::vault_key(&account_id))
            .unwrap_or_default()
    };
    let live_snapshot = {
        let webview = webview.clone();
        tauri::async_runtime::spawn_blocking(move || webview.cookies())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| {
                if lang == "id" {
                    "Cookie akun itu tidak bisa dibaca. Tidak ada yang diubah.".to_string()
                } else {
                    "That account's cookies could not be read. Nothing was changed.".to_string()
                }
            })?
    };
    let old_identities = muse_jar_identities(&live_snapshot);
    let old_jar: Vec<cookie::StoredCookie> = live_snapshot
        .iter()
        .filter_map(live_cookie_to_stored)
        .filter(|cookie| cookie::allowed_domain(&cookie.domain))
        .collect();
    let new_keys: std::collections::HashSet<(String, String, String, bool)> =
        cookies.iter().map(|cookie| cookie.dedupe_key()).collect();
    let failed = |app: &AppHandle, message: String| -> String {
        if rollback_session_import(app, &account_id, &cookies, &old_jar, &old_stored_raw) {
            message
        } else if lang == "id" {
            format!("{message} Pemulihan sesi sebelumnya tidak sepenuhnya berhasil; periksa akun ini sebelum memakainya.")
        } else {
            format!("{message} Restoring the previous session did not fully succeed; check this account before using it.")
        }
    };
    // Clear existing Muse cookies that are not in the file, so a
    // leftover cookie from the previous session cannot mix with
    // the imported one.
    check_unlocked_awake(&app, &account_id, lang)?;
    for (name, domain, path, host_only) in &old_identities {
        let key = (name.clone(), domain.clone(), path.clone(), *host_only);
        if new_keys.contains(&key) {
            continue;
        }
        if let Err(error) = delete_cookie_from_webview(&webview, name, domain, path, *host_only) {
            return Err(failed(&app, error));
        }
    }
    check_unlocked_awake(&app, &account_id, lang)?;
    if let Err(error) = apply_cookies_to_webview(&app, &account_id, &cookies) {
        return Err(failed(&app, error));
    }
    // Commit the vault copy only now, judged under the store lock:
    // a delete/sleep/lock that landed during the inject must not
    // leave an orphan entry for a gone account.
    let commit = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        if *state.locked.lock().unwrap() {
            Err(if lang == "id" {
                "Muse Deck terkunci. Buka kuncinya dulu.".to_string()
            } else {
                "Muse Deck is locked. Unlock it first.".to_string()
            })
        } else {
            match store.state.accounts.iter().find(|a| a.id == account_id) {
                None => Err(if lang == "id" {
                    "Akun itu sudah tidak ada.".to_string()
                } else {
                    "That account no longer exists.".to_string()
                }),
                Some(account) if account.sleeping => Err(if lang == "id" {
                    "Akun itu sedang tidur. Bangunkan dulu (klik di sidebar), lalu coba lagi."
                        .to_string()
                } else {
                    "That account is asleep. Wake it first (click it in the sidebar), then try again."
                        .to_string()
                }),
                Some(_) => {
                    let text = serde_json::to_string(&cookies).map_err(|e| e.to_string())?;
                    store.vault_put(&cookie::vault_key(&account_id), &text)
                }
            }
        }
    };
    if let Err(error) = commit {
        return Err(failed(&app, error));
    }
    reload_account_if_route_allowed(&app, &account_id);
    emit_state(&app);
    Ok(true)
}

// ------------------------------------------------- download folder /
// notifications

#[tauri::command]
async fn pick_download_dir(app: AppHandle) -> Result<Option<String>, String> {
    ensure_unlocked(&app)?;
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    let mut builder = app.dialog().file().set_title("Choose the download folder");
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    builder.pick_folder(move |folder| {
        let path = folder
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(path);
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| format!("Folder picker failed: {e}"))
}

/// Native save dialog for a room attachment: pick folder + name
/// first. `None` means the user cancelled — the frontend must
/// fetch and write nothing. A picked path is parked under a
/// one-time id (download::park_save_path); the frontend only
/// ever receives the id + display path, never a writable path.
#[tauri::command]
async fn pick_room_save_path(
    app: AppHandle,
    filename: String,
) -> Result<Option<serde_json::Value>, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    // The suggested name comes from a room member: keep only its
    // final component so it cannot steer the dialog elsewhere.
    // Split on both separators: a Windows-style path must not
    // survive as one component on Unix (or vice versa).
    let safe_name = filename
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|n| !n.is_empty() && *n != "." && *n != "..")
        .unwrap_or("download")
        .to_string();
    let (tx, rx) = std::sync::mpsc::channel::<Option<std::path::PathBuf>>();
    let mut builder = app
        .dialog()
        .file()
        .set_title("Save attachment")
        .set_file_name(&safe_name);
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    builder.save_file(move |file| {
        let path = file.and_then(|f| f.into_path().ok());
        let _ = tx.send(path);
    });
    let path = tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| format!("Save dialog failed: {e}"))?;
    Ok(path.map(|p| {
        let display = p.to_string_lossy().to_string();
        let id = download::park_save_path(p);
        serde_json::json!({ "id": id, "path": display })
    }))
}

/// Write a downloaded room attachment to the path parked by
/// pick_room_save_path. The id is one-time; an unknown or
/// expired id (cancelled dialog, stale click) writes nothing.
#[tauri::command]
async fn write_room_saved_file(
    app: AppHandle,
    id: String,
    data_b64: String,
) -> Result<String, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let path = download::write_parked_save(&id, &data_b64)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
async fn set_download_dir(app: AppHandle, path: Option<String>) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    // Validate now, not at download time: an unusable folder used
    // to be accepted, shown in settings, then silently bypassed.
    if let Some(path) = path.as_deref().filter(|p| !p.trim().is_empty()) {
        let dir = std::path::Path::new(path);
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("That folder cannot be used for downloads: {e}"))?;
        if !dir.is_dir() {
            return Err("That path is not a folder.".to_string());
        }
    }
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.state.download_dir = path.filter(|p| !p.trim().is_empty());
        store.save_state()?;
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

// ------------------------------------------- download folder manager
// List / open / delete for the files directly inside the download
// folder (download_files.rs holds the guards). Shell-only like
// every command here: account webviews have no IPC at all. A
// locked app refuses, so the lock screen cannot be bypassed into
// the user's files.

fn download_manager_folders(
    app: &AppHandle,
) -> Result<(Option<String>, Option<std::path::PathBuf>), String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let custom = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.download_dir.clone()
    };
    Ok((custom, app.path().download_dir().ok()))
}

/// Whether a listing of `folder` is the fallback system folder
/// while a custom folder is chosen but unavailable.
fn download_fallback_flag(folder: &std::path::Path, custom: Option<&str>) -> bool {
    match custom.map(str::trim).filter(|p| !p.is_empty()) {
        None => false,
        Some(custom) => {
            let custom_path = std::path::Path::new(custom);
            match (
                std::fs::canonicalize(folder),
                std::fs::canonicalize(custom_path),
            ) {
                (Ok(a), Ok(b)) => a != b,
                _ => folder != custom_path,
            }
        }
    }
}

#[tauri::command]
async fn list_download_files(app: AppHandle) -> Result<download_files::DownloadListing, String> {
    ensure_unlocked(&app)?;
    let (custom, system) = download_manager_folders(&app)?;
    let (folder, unavailable) = download_files::resolve_folder(custom.as_deref(), system)?;
    download_files::list_folder(&folder, unavailable)
}

#[tauri::command]
async fn open_download_file(app: AppHandle, folder: String, name: String) -> Result<(), String> {
    ensure_unlocked(&app)?;
    use tauri_plugin_opener::OpenerExt;
    let (custom, system) = download_manager_folders(&app)?;
    let folder = download_files::checked_folder(&folder, custom.as_deref(), system)?;
    let path = download_files::checked_file(&folder, &name)?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|_| format!("“{name}” could not be opened. It may have no app to open it with."))
}

#[tauri::command]
async fn open_download_folder(app: AppHandle, folder: String) -> Result<(), String> {
    ensure_unlocked(&app)?;
    use tauri_plugin_opener::OpenerExt;
    let (custom, system) = download_manager_folders(&app)?;
    let folder = download_files::checked_folder(&folder, custom.as_deref(), system)?;
    // The default Downloads folder may not exist yet; downloads
    // recreate it, and so does opening it from here.
    let _ = std::fs::create_dir_all(&folder);
    if !folder.is_dir() {
        return Err(
            "The download folder is unavailable. Choose another folder in Settings.".to_string(),
        );
    }
    app.opener()
        .open_path(folder.to_string_lossy().to_string(), None::<&str>)
        .map_err(|_| "The download folder could not be opened.".to_string())
}

#[tauri::command]
async fn delete_download_files(
    app: AppHandle,
    folder: String,
    names: Vec<String>,
) -> Result<download_files::DeleteOutcome, String> {
    ensure_unlocked(&app)?;
    let (custom, system) = download_manager_folders(&app)?;
    let folder = download_files::checked_folder(&folder, custom.as_deref(), system)?;
    let unavailable = download_fallback_flag(&folder, custom.as_deref());
    download_files::delete_files(&folder, unavailable, &names)
}

#[tauri::command]
async fn download_file_thumbnail(
    app: AppHandle,
    folder: String,
    name: String,
) -> Result<Option<String>, String> {
    ensure_unlocked(&app)?;
    let (custom, system) = download_manager_folders(&app)?;
    let folder = download_files::checked_folder(&folder, custom.as_deref(), system)?;
    download_files::thumbnail_data_url(&folder, &name)
}

#[tauri::command]
async fn set_notification_settings(
    app: AppHandle,
    enabled: bool,
    sound: bool,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.state.notifications_enabled = enabled;
        store.state.notification_sound = sound;
        store.save_state()?;
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Frontend-originated notification (update available, room
/// message). Title/body are capped here regardless of what the
/// frontend built; room_key, when present, makes the notification
/// reopen that room on click.
#[tauri::command]
async fn send_notification(
    app: AppHandle,
    title: String,
    body: String,
    room_key: Option<String>,
) -> Result<(), String> {
    ensure_unlocked(&app)?;
    let title: String = title.chars().take(80).collect();
    let body: String = body.chars().take(200).collect();
    let room_key: Option<String> = room_key.map(|key| key.chars().take(300).collect());
    notify_room(&app, &title, &body, room_key.as_deref());
    Ok(())
}

#[tauri::command]
async fn set_theme(app: AppHandle, theme: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    store.state.theme = match theme.as_str() {
        "light" | "dark" => theme,
        _ => "auto".to_string(),
    };
    store.save_state()?;
    drop(store);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Clamp account-webview bounds inside the window and below/right of
/// the shell chrome. The frontend reports the placeholder rect in CSS
/// pixels; if the shell viewport ever disagrees with the visible
/// window (DPI change, maximize/restore race), an unclamped rect
/// makes the native account view cover the toolbar — nav buttons
/// look dead because clicks land on the page — or extend past the
/// window edge, clipping the Muse composer. Clamping in Rust makes
/// both impossible regardless of what the frontend measured.
fn clamp_bounds(x: f64, y: f64, width: f64, height: f64, inner_w: f64, inner_h: f64) -> Bounds {
    // Non-finite input (a frontend measuring bug) must not poison
    // the stored bounds with NaN for every later show/create.
    let finite = |value: f64, fallback: f64| {
        if value.is_finite() {
            value
        } else {
            fallback
        }
    };
    let (x, y, width, height) = (
        finite(x, SIDEBAR_WIDTH),
        finite(y, TOPBAR_HEIGHT),
        finite(width, 960.0),
        finite(height, 747.0),
    );
    let inner_w = finite(inner_w, 1280.0);
    let inner_h = finite(inner_h, 800.0);
    // x may legitimately be the rail width alone: a collapsed
    // column (wide) or a closed drawer (narrow) leaves only the
    // 44px rail beside the page. The top bar (y) and the status
    // strip (bottom) stay protected, plus the window edges.
    let x = x.clamp(0.0, (inner_w - 50.0).max(0.0));
    let y = y.clamp(TOPBAR_HEIGHT, (inner_h - 50.0).max(TOPBAR_HEIGHT));
    Bounds {
        x,
        y,
        width: width.clamp(50.0, (inner_w - x).max(50.0)),
        height: height.clamp(50.0, (inner_h - y - STATUS_STRIP_HEIGHT).max(50.0)),
    }
}

#[tauri::command]
async fn set_ui_language(app: AppHandle, language: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    let lang = match language.as_str() {
        "id" => "id",
        _ => "en",
    };
    store.state.ui_language = Some(lang.to_string());
    store.save_state()?;
    drop(store);
    // Tray menu + tooltip follow the UI language live, not only
    // at the next restart (emit_state re-labels the tooltip).
    refresh_tray_menu(&app, lang);
    emit_state(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn set_sidebar_open(app: AppHandle, open: bool) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    store.state.sidebar_open = open;
    store.save_state()?;
    drop(store);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Pin/unpin one account (pinned accounts sort first in the
/// shell; stored order is untouched).
#[tauri::command]
async fn set_account_pinned(
    app: AppHandle,
    account_id: String,
    pinned: bool,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    store.state.set_account_pinned(&account_id, pinned)?;
    store.save_state()?;
    drop(store);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Turn auto-approve on/off for one account. On by default in
/// approve-ALL mode (DWYOR); turning it on manually always
/// selects ALL (there is no narrower UI mode any more), and the
/// first manual enable requires `acknowledge_warning` (the
/// shell shows the DWYOR warning first) — the backend refuses
/// without it. `smart` is a legacy parameter, accepted and
/// stored, but no UI sends it.
#[tauri::command]
async fn set_auto_approve(
    app: AppHandle,
    account_id: String,
    enabled: bool,
    acknowledge_warning: bool,
    smart: Option<bool>,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) else {
            return Err("That account no longer exists.".to_string());
        };
        if enabled && !account.auto_approve.warned && !acknowledge_warning {
            return Err("auto-approve-warning-required".to_string());
        }
        if acknowledge_warning {
            account.auto_approve.warned = true;
        }
        account.auto_approve.enabled = enabled;
        if enabled {
            account.auto_approve.approve_all = true;
        }
        if let Some(smart) = smart {
            account.auto_approve.smart = smart && enabled;
        }
        if !enabled {
            account.auto_approve.smart = false;
        }
        store.save_state()?;
    }
    if !enabled {
        forget_auto_approve(&app, &account_id);
    }
    refresh_auto_approve(&app, &account_id);
    if enabled {
        reevaluate_pending_auto_approve(&app, &account_id);
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Add one trust entry (site / category / chat) for an account,
/// e.g. from a decision-inbox card. Legacy path only — in
/// approve-ALL mode no trust entry is needed. Waiting cards the
/// current mode approves click immediately.
#[tauri::command]
async fn trust_auto_approve(
    app: AppHandle,
    account_id: String,
    kind: String,
    value: String,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let cleaned = autoapprove::sanitize_trust_value(&kind, &value)
        .ok_or_else(|| "That trust value is not valid.".to_string())?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) else {
            return Err("That account no longer exists.".to_string());
        };
        let list = account
            .auto_approve
            .trust_list_mut(&kind)
            .ok_or_else(|| "Unknown trust kind.".to_string())?;
        if !list.contains(&cleaned) {
            if list.len() >= autoapprove::TRUST_CAP {
                return Err("That trust list is full. Remove an entry first.".to_string());
            }
            list.push(cleaned);
        }
        store.save_state()?;
    }
    refresh_auto_approve(&app, &account_id);
    reevaluate_pending_auto_approve(&app, &account_id);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Remove one trust entry for an account.
#[tauri::command]
async fn untrust_auto_approve(
    app: AppHandle,
    account_id: String,
    kind: String,
    value: String,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        let Some(account) = store.state.accounts.iter_mut().find(|a| a.id == account_id) else {
            return Err("That account no longer exists.".to_string());
        };
        let list = account
            .auto_approve
            .trust_list_mut(&kind)
            .ok_or_else(|| "Unknown trust kind.".to_string())?;
        list.retain(|entry| entry != &value);
        store.save_state()?;
    }
    refresh_auto_approve(&app, &account_id);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Clear one account's auto-approve click log.
#[tauri::command]
async fn clear_auto_approve_log(app: AppHandle, account_id: String) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store
            .state
            .auto_approve_log
            .retain(|entry| entry.account_id != account_id);
        store.save_state()?;
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn complete_onboarding(app: AppHandle, tour_done: bool) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    store.state.onboarded = Some(true);
    store.state.tour_done = tour_done;
    store.save_state()?;
    drop(store);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Record that the "What's new" tour for `version` was dismissed
/// (Skip or Done), so it never shows again for that version. Only
/// plain dotted versions are accepted; anything else is ignored
/// rather than stored.
#[tauri::command]
async fn mark_whats_new_seen(app: AppHandle, version: String) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let valid = !version.is_empty()
        && version.len() <= 16
        && version
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
    if valid {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.state.whats_new_seen_version = Some(version);
        store.save_state()?;
        drop(store);
        emit_state(&app);
    }
    Ok(snapshot(&app))
}

#[tauri::command]
async fn set_view_bounds(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let (inner_w, inner_h) = app
        .get_window("main")
        .and_then(|w| {
            let size = w.inner_size().ok()?;
            let scale = w.scale_factor().unwrap_or(1.0);
            Some((size.width as f64 / scale, size.height as f64 / scale))
        })
        .unwrap_or((1280.0, 800.0));
    let bounds = clamp_bounds(x, y, width, height, inner_w, inner_h);
    {
        let state = app.state::<AppState>();
        *state.bounds.lock().unwrap() = bounds;
    }
    let active_id = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.active_account_id.clone()
    };
    if let Some(active_id) = active_id {
        if let Some(webview) = app.get_webview(&account_label(&active_id)) {
            let _ = webview.set_position(LogicalPosition::new(bounds.x, bounds.y));
            let _ = webview.set_size(LogicalSize::new(bounds.width, bounds.height));
        }
    }
    Ok(())
}

#[tauri::command]
async fn nav_action(app: AppHandle, action: String) -> Result<(), String> {
    let (active_account, traffic_allowed) = {
        let state = app.state::<AppState>();
        let traffic_allowed =
            state.machine.lock().unwrap().traffic_allowed() && !*state.locked.lock().unwrap();
        let store = state.store.lock().unwrap();
        let active = store
            .state
            .active_account_id
            .as_ref()
            .and_then(|id| store.state.accounts.iter().find(|a| &a.id == id).cloned());
        (active, traffic_allowed)
    };
    let Some(account) = active_account else {
        return Err("No account is selected yet.".to_string());
    };
    if account.sleeping {
        return Err("This account is sleeping. Wake it first.".to_string());
    }
    if !traffic_allowed {
        return Err(
            "Account pages are blocked until the route is verified. Use Try again or Use Direct."
                .to_string(),
        );
    }
    // Retry creation if the permanent webview is missing, and surface
    // the real error instead of silently doing nothing.
    create_account_webview(&app, &account)?;
    show_active_account_webview(&app);
    let webview = app
        .get_webview(&account_label(&account.id))
        .ok_or_else(|| "The account view is not ready yet. Try again in a moment.".to_string())?;
    match action.as_str() {
        "back" => {
            webview
                .eval("history.back()")
                .map_err(|e| format!("Could not go back: {e}"))?;
        }
        "forward" => {
            webview
                .eval("history.forward()")
                .map_err(|e| format!("Could not go forward: {e}"))?;
        }
        "reload" => {
            // Native reload first. If the webview reports an error,
            // fall back to a JS reload; if that also fails, navigate
            // to the current URL. A reload click must never silently
            // do nothing (field report, Windows v0.1.3) — and the
            // toast makes the action visible even when the SPA
            // restores the same-looking page.
            if webview.reload().is_err() && webview.eval("location.reload()").is_err() {
                let url = webview
                    .url()
                    .unwrap_or_else(|_| Url::parse(&home_url()).unwrap());
                webview
                    .navigate(url)
                    .map_err(|e| format!("Could not reload the account page: {e}"))?;
            }
            toast(&app, "Reloading the account page…");
        }
        "home" => {
            webview
                .navigate(Url::parse(&home_url()).unwrap())
                .map_err(|e| format!("Could not open muse.ai: {e}"))?;
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
async fn broadcast_to_account(
    app: AppHandle,
    account_id: String,
    text: String,
) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err("Message is empty.".into());
    }
    let (account, allowed) = {
        let state = app.state::<AppState>();
        let allowed =
            state.machine.lock().unwrap().traffic_allowed() && !*state.locked.lock().unwrap();
        let store = state.store.lock().unwrap();
        (
            store
                .state
                .accounts
                .iter()
                .find(|a| a.id == account_id)
                .cloned(),
            allowed,
        )
    };
    let account = account.ok_or("That account no longer exists.")?;
    if account.sleeping {
        return Err("Account is sleeping.".into());
    }
    if !allowed {
        return Err("Route is blocked (fail-closed).".into());
    }
    create_account_webview(&app, &account)?;
    let webview = app
        .get_webview(&account_label(&account.id))
        .ok_or("Account view not ready.")?;
    webview
        .eval(extras::broadcast_script(&text))
        .map_err(|e| format!("Could not deliver: {e}"))
}

/// Resolve one auto-invite page signal. The nonce must be
/// pending for this exact account (bound by the webview closure
/// in `create_account_webview`); anything else is ignored, so a
/// page cannot forge another account's outcome.
fn resolve_auto_invite_signal(
    app: &AppHandle,
    account_id: &str,
    nonce: &str,
    outcome: autoinvite::PageOutcome,
) {
    let state = app.state::<AppState>();
    let sender = {
        let mut pending = state.auto_invite_pending.lock().unwrap();
        match pending.get(nonce) {
            Some((bound_account, _)) if bound_account == account_id => {
                pending.remove(nonce).map(|(_, sender)| sender)
            }
            _ => None,
        }
    };
    if let Some(sender) = sender {
        let _ = sender.send(outcome);
    }
}

/// Gates that must all be open before an auto-invite may probe,
/// navigate, or send: the account exists and is On (sleeping
/// accounts are never woken for this), the app is unlocked, and
/// route traffic is allowed (fail-closed). Returns the account
/// clone, or the failure code for the per-account result.
/// Re-checked at every step: an account can sleep, the app can
/// lock, and the route can drop mid-flight.
fn auto_invite_gate(app: &AppHandle, account_id: &str) -> Result<Account, &'static str> {
    let state = app.state::<AppState>();
    let account = {
        let store = state.store.lock().unwrap();
        store
            .state
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .cloned()
    }
    .ok_or("account-gone")?;
    if account.sleeping {
        return Err("account-sleeping");
    }
    if *state.locked.lock().unwrap() {
        return Err("app-locked");
    }
    if !state.machine.lock().unwrap().traffic_allowed() {
        return Err("route-blocked");
    }
    Ok(account)
}

/// Eval one auto-invite script (built from a fresh nonce) into
/// the account's webview and await its signal outcome. Eval
/// success alone proves nothing; only the page's own report
/// counts, and a timeout removes the pending entry so a late
/// signal cannot resolve a later request.
async fn auto_invite_eval(
    app: &AppHandle,
    account_id: &str,
    build: impl FnOnce(&str) -> String,
    timeout: std::time::Duration,
) -> Result<autoinvite::PageOutcome, &'static str> {
    let webview = app
        .get_webview(&account_label(account_id))
        .ok_or("webview-not-ready")?;
    let nonce = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    {
        let state = app.state::<AppState>();
        state
            .auto_invite_pending
            .lock()
            .unwrap()
            .insert(nonce.clone(), (account_id.to_string(), sender));
    }
    if webview.eval(build(&nonce)).is_err() {
        let state = app.state::<AppState>();
        state.auto_invite_pending.lock().unwrap().remove(&nonce);
        return Err("page-not-responding");
    }
    match tokio::time::timeout(timeout, receiver).await {
        Ok(Ok(outcome)) => Ok(outcome),
        _ => {
            let state = app.state::<AppState>();
            state.auto_invite_pending.lock().unwrap().remove(&nonce);
            Err("page-not-responding")
        }
    }
}

/// One auto-invite, end to end. Every failure is a per-account
/// result with a machine code; the invite text is never logged
/// or echoed. See autoinvite.rs for the safety shape.
async fn auto_invite_inner(
    app: &AppHandle,
    target: &autoinvite::AutoInviteTarget,
) -> autoinvite::AutoInviteResult {
    use autoinvite::PageOutcome;
    let account_id = target.account_id.as_str();
    let fail = |code: &str| autoinvite::AutoInviteResult::fail(account_id, code);

    if autoinvite::validate_invite_text(&target.text).is_err() {
        return fail("invalid-invite");
    }
    let account = match auto_invite_gate(app, account_id) {
        Ok(account) => account,
        Err(code) => return fail(code),
    };
    // Awake accounts keep a permanent webview; create it if this
    // is somehow the first touch. Sleeping was refused above, so
    // this never resurrects a slept account.
    if create_account_webview(app, &account).is_err() {
        return fail("webview-not-ready");
    }
    let Some(webview) = app.get_webview(&account_label(account_id)) else {
        return fail("webview-not-ready");
    };
    let Ok(current) = webview.url() else {
        return fail("page-not-responding");
    };
    if looks_like_sign_in_url(current.as_str()) {
        return fail("needs-sign-in");
    }
    if !is_account_page_url(&current) {
        return fail("wrong-page");
    }

    // Probe the page the user left this account on BEFORE any
    // navigation: an unsent draft there must neither be
    // overwritten nor navigated away from. No-composer (settings
    // page) falls through to the main-chat navigation + probe
    // loop below, but a probe that never answers must NOT: the
    // unread page may hold a draft, and navigating away from it
    // could lose it. Fail honestly instead.
    match auto_invite_eval(
        app,
        account_id,
        |nonce| autoinvite::probe_script(nonce, &target.text),
        std::time::Duration::from_secs(3),
    )
    .await
    {
        Ok(PageOutcome::HasDraft) => return fail("has-draft"),
        Ok(PageOutcome::Busy) => return fail("busy"),
        Ok(_) => {}
        Err(_) => return fail("page-not-responding"),
    }

    // Navigate to the main chat if we are not already there.
    // Home redirects to the main chat; the settled URL is
    // /thread/main. Poll for it (redirects + SPA boot), with the
    // gates re-checked while waiting.
    let current = webview.url().unwrap_or(current);
    if !autoinvite::is_main_chat_url(&current, test_home_active()) {
        if let Err(code) = auto_invite_gate(app, account_id) {
            return fail(code);
        }
        let Ok(home) = Url::parse(&home_url()) else {
            return fail("navigation-failed");
        };
        if webview.navigate(home).is_err() {
            return fail("navigation-failed");
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            if let Err(code) = auto_invite_gate(app, account_id) {
                return fail(code);
            }
            if let Ok(url) = webview.url() {
                if looks_like_sign_in_url(url.as_str()) {
                    return fail("needs-sign-in");
                }
                if autoinvite::is_main_chat_url(&url, test_home_active()) {
                    break;
                }
            }
            if std::time::Instant::now() >= deadline {
                return fail("navigation-failed");
            }
        }
    }

    // Probe the main chat until its composer is ready. The SPA
    // may lag the URL, so no-composer / probe timeout retry for
    // a bounded window; a draft fails immediately.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(12);
    let mut last_was_no_composer;
    loop {
        if let Err(code) = auto_invite_gate(app, account_id) {
            return fail(code);
        }
        match auto_invite_eval(
            app,
            account_id,
            |nonce| autoinvite::probe_script(nonce, &target.text),
            std::time::Duration::from_millis(2500),
        )
        .await
        {
            Ok(PageOutcome::Ready) => break,
            Ok(PageOutcome::HasDraft) => return fail("has-draft"),
            Ok(PageOutcome::Busy) => return fail("busy"),
            Ok(PageOutcome::NoComposer) => last_was_no_composer = true,
            Ok(_) => last_was_no_composer = false,
            Err(_) => last_was_no_composer = false,
        }
        if std::time::Instant::now() >= deadline {
            return fail(if last_was_no_composer {
                "no-composer"
            } else {
                "page-not-responding"
            });
        }
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    }

    // Final gate check immediately before the send eval, then
    // let the page fill, click, and verify (it re-checks the
    // draft itself at fill and click time).
    if let Err(code) = auto_invite_gate(app, account_id) {
        return fail(code);
    }
    match auto_invite_eval(
        app,
        account_id,
        |nonce| autoinvite::send_script(nonce, &target.text),
        std::time::Duration::from_secs(12),
    )
    .await
    {
        Ok(PageOutcome::Sent) => {
            // The composer cleared, but if the route dropped
            // between click and verification the message may not
            // have reached the server. Downgrade to honest
            // not-verified rather than claim a send we cannot
            // stand behind.
            let state = app.state::<AppState>();
            if state.machine.lock().unwrap().traffic_allowed() && !*state.locked.lock().unwrap() {
                autoinvite::AutoInviteResult::sent(account_id)
            } else {
                fail("not-verified")
            }
        }
        Ok(outcome) => fail(outcome.code()),
        // Timeout: the click may or may not have happened. Never
        // claim sent, and the shell must not auto-retry (that
        // could double-send the invite).
        Err(_) => fail("not-verified"),
    }
}

/// Send app-made room invites into the main chat of each listed
/// account, one at a time, returning one honest result per
/// target in input order. Only On accounts are touched (never
/// woken), only exact app-made setup text is accepted, drafts
/// are never overwritten, and a blocked route fails closed.
/// A repeated account in one batch, or an account already
/// receiving an invite, fails that entry instead of
/// double-sending.
#[tauri::command]
async fn auto_invite_to_accounts(
    app: AppHandle,
    targets: Vec<autoinvite::AutoInviteTarget>,
) -> Result<Vec<autoinvite::AutoInviteResult>, String> {
    ensure_unlocked(&app)?;
    if targets.is_empty() {
        return Err("No account selected for auto-invite.".to_string());
    }
    if targets.len() > autoinvite::MAX_TARGETS {
        return Err("Too many accounts in one auto-invite batch.".to_string());
    }
    let mut results = Vec::with_capacity(targets.len());
    let mut seen = std::collections::HashSet::new();
    let mut sent_any = false;
    for target in &targets {
        if !seen.insert(target.account_id.clone()) {
            results.push(autoinvite::AutoInviteResult::fail(
                &target.account_id,
                "duplicate-target",
            ));
            continue;
        }
        // Per-account in-flight guard across overlapping calls
        // (double-click): the second request fails as busy.
        let state = app.state::<AppState>();
        let claimed = state
            .auto_invite_busy
            .lock()
            .unwrap()
            .insert(target.account_id.clone());
        if !claimed {
            results.push(autoinvite::AutoInviteResult::fail(
                &target.account_id,
                "busy",
            ));
            continue;
        }
        if sent_any {
            // Polite rate between accounts, like broadcast.
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
        sent_any = true;
        let result = auto_invite_inner(&app, target).await;
        {
            let state = app.state::<AppState>();
            state
                .auto_invite_busy
                .lock()
                .unwrap()
                .remove(&target.account_id);
        }
        results.push(result);
    }
    Ok(results)
}

#[tauri::command]
async fn find_in_page(app: AppHandle, query: String) -> Result<(), String> {
    ensure_unlocked(&app)?;
    let active = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.active_account_id.clone()
    }
    .ok_or("No account is selected yet.")?;
    let webview = app
        .get_webview(&account_label(&active))
        .ok_or("Account view not ready.")?;
    webview
        .eval(extras::find_script(&query))
        .map_err(|e| format!("Find failed: {e}"))
}

#[tauri::command]
async fn ping_profile(app: AppHandle, profile_id: String) -> Result<u128, String> {
    ensure_unlocked(&app)?;
    let profile = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store
            .state
            .profiles
            .iter()
            .find(|p| p.id == profile_id)
            .cloned()
    }
    .ok_or("That profile no longer exists.")?;
    extras::ping_endpoint(&profile.endpoint_host, profile.endpoint_port)
}

#[tauri::command]
async fn set_isolation(
    app: AppHandle,
    settings: isolation::IsolationSettings,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.state.isolation = settings.sanitized();
        store.save_state()?;
    }
    // Apply immediately: push the new config into loaded pages and
    // reload so Intl/Date/navigator present the new values.
    refresh_isolation(&app, true);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Record the user's answer to a microphone/camera prompt.
/// `decision`: "once" (memory-only grant for a few minutes, so the
/// retried voice click works), "always", or "block" (both stored).
#[tauri::command]
async fn set_media_permission(
    app: AppHandle,
    account_id: String,
    host: String,
    kind: String,
    decision: String,
) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let host = media::sanitize_host(&host).ok_or("Invalid site host.")?;
    let test_loopback = test_home_active() && matches!(host.as_str(), "127.0.0.1" | "localhost");
    if !media::valid_kind(&kind) || (!media::host_may_prompt(&host) && !test_loopback) {
        return Err("That permission cannot be granted here.".to_string());
    }
    {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        if !store.state.accounts.iter().any(|a| a.id == account_id) {
            return Err("That account no longer exists.".to_string());
        }
    }
    match decision.as_str() {
        "once" => {
            let state = app.state::<AppState>();
            state.media_once.lock().unwrap().insert(
                (account_id.clone(), host.clone(), kind.clone()),
                std::time::Instant::now() + std::time::Duration::from_secs(300),
            );
            // A once grant overrides a stored block for its window;
            // remove the block so the script state matches.
            let mut store = state.store.lock().unwrap();
            if media::lookup(&store.state.media_permissions, &account_id, &host, &kind)
                == Some("block")
            {
                media::remove(
                    &mut store.state.media_permissions,
                    &account_id,
                    &host,
                    &kind,
                );
                store.save_state()?;
            }
        }
        "always" | "block" => {
            let state = app.state::<AppState>();
            let mut store = state.store.lock().unwrap();
            let stored = if decision == "always" {
                "allow"
            } else {
                "block"
            };
            if !media::upsert(
                &mut store.state.media_permissions,
                &account_id,
                &host,
                &kind,
                stored,
            ) {
                return Err("Could not store that permission.".to_string());
            }
            store.save_state()?;
        }
        _ => return Err("Unknown permission decision.".to_string()),
    }
    // Push the new script state (granted/denied/prompt) into pages
    // without reloading: the isolation script reads it live.
    refresh_isolation(&app, false);
    emit_state(&app);
    Ok(snapshot(&app))
}

/// Revoke a stored microphone/camera decision. The account page is
/// reloaded so a live capture track cannot outlive the revocation.
#[tauri::command]
async fn revoke_media_permission(
    app: AppHandle,
    account_id: String,
    host: String,
    kind: String,
) -> Result<Snapshot, String> {
    // Locked gate like every other mutation: revoking also
    // reloads the account webview, which must not happen
    // behind the lock screen. Normalize the host so the
    // once-grant key matches however the caller spelled it.
    ensure_unlocked(&app)?;
    let host = media::sanitize_host(&host).unwrap_or(host);
    {
        let state = app.state::<AppState>();
        state
            .media_once
            .lock()
            .unwrap()
            .remove(&(account_id.clone(), host.clone(), kind.clone()));
        let mut store = state.store.lock().unwrap();
        media::remove(
            &mut store.state.media_permissions,
            &account_id,
            &host,
            &kind,
        );
        store.save_state()?;
    }
    refresh_isolation(&app, false);
    if let Some(webview) = app.get_webview(&account_label(&account_id)) {
        let _ = webview.reload();
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn set_zoom(app: AppHandle, zoom: f64) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    // NaN survives clamp() and serializes as null, poisoning state.
    let zoom = if zoom.is_finite() {
        zoom.clamp(0.5, 1.5)
    } else {
        1.0
    };
    let accounts = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.state.zoom = zoom;
        store.save_state()?;
        store.state.accounts.clone()
    };
    for account in &accounts {
        if let Some(webview) = app.get_webview(&account_label(&account.id)) {
            let _ = webview.set_zoom(zoom);
        }
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

// ------------------------------------------------- app settings / lock /
// backup / update / leak test commands

fn toggle_vpn(app: &AppHandle) {
    let state = app.state::<AppState>();
    if *state.locked.lock().unwrap() {
        show_main_window(app);
        return;
    }
    // Decide inside the gate (see request_route_decided): two
    // rapid hotkey/tray toggles must alternate, never both land
    // on Direct and leave the real IP exposed.
    let needs_profile = std::sync::Arc::new(std::sync::Mutex::new(false));
    let flag = needs_profile.clone();
    request_route_decided(app.clone(), move |state| {
        let store = state.store.lock().unwrap();
        let target = if matches!(store.state.route, RoutePref::Vpn) {
            Some(RoutePref::Direct)
        } else if !store.state.profiles.is_empty() {
            Some(RoutePref::Vpn)
        } else {
            *flag.lock().unwrap() = true;
            None
        };
        drop(store);
        if target.is_some() {
            *state.reconnect_attempts.lock().unwrap() = 0;
        }
        target
    });
    if *needs_profile.lock().unwrap() {
        show_main_window(app);
        toast(
            app,
            "Import a WireGuard .conf profile first, then turn the VPN on.",
        );
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn lock_app(app: &AppHandle) {
    let state = app.state::<AppState>();
    let enabled = {
        let store = state.store.lock().unwrap();
        // Enabled without a hash (damaged/imported state) can never
        // be unlocked; do not strand the app in that state.
        store.state.lock_enabled && store.state.lock_hash.is_some()
    };
    if !enabled {
        return;
    }
    *state.locked.lock().unwrap() = true;
    state.lock_generation.fetch_add(1, Ordering::SeqCst);
    // A decrypted session waiting for import confirmation does
    // not survive a lock.
    state.parked_session_imports.lock().unwrap().clear();
    // Account traffic is blocked while locked; the tunnel process
    // may stay up, but nothing flows until unlock re-verifies.
    state.forwarder.set_mode(Upstream::Blocked);
    hide_account_webviews(app);
    close_auth_popups(app);
    // Bump the auto-approve generation in every account page:
    // a click script queued before the lock must refuse when
    // it lands, even after unlock.
    {
        let labels: Vec<String> = {
            let store = state.store.lock().unwrap();
            store
                .state
                .accounts
                .iter()
                .map(|account| account_label(&account.id))
                .collect()
        };
        for label in labels {
            if let Some(webview) = app.get_webview(&label) {
                let _ = webview.eval(autoapprove::bump_generation_script(test_home_active()));
            }
        }
    }
    // Voice-blocked config closes any live call at lock time.
    refresh_isolation(app, false);
    emit_state(app);
}

#[tauri::command]
async fn set_app_settings(
    app: AppHandle,
    check_updates: bool,
    close_to_tray: bool,
    hotkey: String,
    auto_lock_minutes: u32,
) -> Result<Snapshot, String> {
    ensure_unlocked(&app)?;
    let hotkey = match hotkey.as_str() {
        "ctrl+alt+v" | "ctrl+shift+v" | "alt+v" | "off" => hotkey,
        _ => return Err("Unknown hotkey choice.".to_string()),
    };
    let auto_lock_minutes = match auto_lock_minutes {
        0 | 1 | 5 | 15 | 30 | 60 => auto_lock_minutes,
        _ => return Err("Unknown auto-lock interval.".to_string()),
    };
    // Register first: a conflict must be reported, not silently
    // saved. On failure the previous hotkey is restored —
    // register_hotkeys unregisters everything first, so a failed
    // change used to leave no working hotkey at all.
    let previous_hotkey = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.hotkey.clone()
    };
    if let Err(e) = register_hotkeys(&app, &hotkey) {
        let _ = register_hotkeys(&app, &previous_hotkey);
        return Err(e);
    }
    {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        store.state.check_updates = check_updates;
        store.state.close_to_tray = close_to_tray;
        store.state.hotkey = hotkey;
        store.state.auto_lock_minutes = auto_lock_minutes;
        store.save_state()?;
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

fn register_hotkeys(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let manager = app.global_shortcut();
    let _ = manager.unregister_all();
    let result = if hotkey != "off" {
        manager.register(hotkey).map_err(|e| {
            format!("Could not register hotkey {hotkey} (already used by another app?): {e}")
        })
    } else {
        Ok(())
    };
    // Lock hotkey is always available when the lock is enabled,
    // even when the main hotkey registration just failed.
    let _ = manager.register("ctrl+alt+l");
    result
}

#[tauri::command]
async fn set_lock_password(
    app: AppHandle,
    new_password: Option<String>,
    current_password: Option<String>,
) -> Result<Snapshot, String> {
    let state = app.state::<AppState>();
    let mut store = state.store.lock().unwrap();
    if store.state.lock_enabled {
        let current = current_password.unwrap_or_default();
        let hash = store.state.lock_hash.clone().unwrap_or_default();
        if !lock::verify_password(&current, &hash) {
            return Err("Current lock password is wrong.".to_string());
        }
    }
    let disabling = new_password.is_none();
    match new_password {
        Some(password) => {
            store.state.lock_hash = Some(lock::hash_password(&password)?);
            store.state.lock_enabled = true;
        }
        None => {
            store.state.lock_enabled = false;
            store.state.lock_hash = None;
            store.state.auto_lock_minutes = 0;
        }
    }
    store.save_state()?;
    let pref = store.state.route.clone();
    drop(store);
    if disabling && *state.locked.lock().unwrap() {
        // Disabling required the current password above, so it is
        // an authenticated unlock too. Without this the app stayed
        // locked with no hash left to verify against — permanently.
        *state.locked.lock().unwrap() = false;
        *state.last_activity.lock().unwrap() = std::time::Instant::now();
        emit_state(&app);
        request_route(app.clone(), pref);
        return Ok(snapshot(&app));
    }
    emit_state(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn unlock_app(app: AppHandle, password: String) -> Result<Snapshot, String> {
    // One unlock attempt at a time: concurrent calls used to all
    // pass the lockout check before any of them recorded a failure,
    // defeating the escalating delay (and stacking Argon2 work).
    static UNLOCK_IN_PROGRESS: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    if UNLOCK_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("An unlock attempt is already in progress. Wait a moment.".to_string());
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            UNLOCK_IN_PROGRESS.store(false, Ordering::SeqCst);
        }
    }
    let _guard = Guard;

    let state = app.state::<AppState>();
    if !*state.locked.lock().unwrap() {
        // Already unlocked (double submit): do not churn the route.
        return Ok(snapshot(&app));
    }
    if let Some(until) = *state.lockout_until.lock().unwrap() {
        if std::time::Instant::now() < until {
            let secs = until.duration_since(std::time::Instant::now()).as_secs() + 1;
            return Err(format!(
                "Too many wrong attempts. Wait {secs}s and try again."
            ));
        }
    }
    let hash = {
        let store = state.store.lock().unwrap();
        store.state.lock_hash.clone().unwrap_or_default()
    };
    // Argon2 is deliberately expensive; keep it off the async
    // executor threads.
    let verified =
        tauri::async_runtime::spawn_blocking(move || lock::verify_password(&password, &hash))
            .await
            .map_err(|e| e.to_string())?;
    if !verified {
        let attempts = {
            let mut guard = state.lock_attempts.lock().unwrap();
            *guard += 1;
            *guard
        };
        let delay = lock::lockout_delay_secs(attempts);
        *state.lockout_until.lock().unwrap() =
            Some(std::time::Instant::now() + std::time::Duration::from_secs(delay));
        return Err(format!("Wrong password. Next try in {delay}s."));
    }
    *state.lock_attempts.lock().unwrap() = 0;
    *state.lockout_until.lock().unwrap() = None;
    *state.locked.lock().unwrap() = false;
    *state.last_activity.lock().unwrap() = std::time::Instant::now();
    let pref = {
        let store = state.store.lock().unwrap();
        store.state.route.clone()
    };
    emit_state(&app);
    // Re-verify the route before account traffic flows again.
    request_route(app.clone(), pref);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn lock_now(app: AppHandle) -> Result<Snapshot, String> {
    lock_app(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
async fn note_activity(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    *state.last_activity.lock().unwrap() = std::time::Instant::now();
    Ok(())
}

/// Forgot the lock password: wipe app data. There is no recovery —
/// VPN profiles and accounts are forgotten and must be re-imported /
/// signed in again. The UI warns loudly before calling this.
#[tauri::command]
async fn reset_app_data(app: AppHandle) -> Result<Snapshot, String> {
    let old_accounts = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.accounts.clone()
    };
    for account in &old_accounts {
        if let Some(webview) = app.get_webview(&account_label(&account.id)) {
            let _ = webview.close();
        }
        #[cfg(any(target_os = "windows", target_os = "macos"))]
        {
            let _ = app.remove_profile(profile_bytes(account)).await;
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            let state = app.state::<AppState>();
            let dir = {
                let store = state.store.lock().unwrap();
                store.account_data_dir(&account.id)
            };
            let _ = std::fs::remove_dir_all(dir);
        }
    }
    {
        let state = app.state::<AppState>();
        if let Some(mut tunnel) = state.engine.lock().unwrap().take() {
            tunnel.stop();
        }
        let mut store = state.store.lock().unwrap();
        store.reset()?;
        let account = Account {
            id: uuid::Uuid::new_v4().to_string(),
            name: "Account 1".to_string(),
            profile_id: uuid::Uuid::new_v4().to_string(),
            last_url: None,
            email: None,
            email_autofill: true,
            last_active_at: None,
            sleeping: false,
            pinned: false,
            auto_approve: autoapprove::AutoApproveConfig::default(),
            folder_id: None,
            weekly_used_pct: None,
            additional_millions: None,
        };
        store.state.active_account_id = Some(account.id.clone());
        store.state.accounts.push(account);
        store.save_state()?;
    }
    *app.state::<AppState>().locked.lock().unwrap() = false;
    app.state::<AppState>().agent_radar.lock().unwrap().clear();
    clear_auto_approve_state(&app);
    close_auth_popups(&app);
    // Reset state carries the default hotkey; re-register so the
    // pre-reset shortcut does not keep working until restart.
    {
        let hotkey = {
            let state = app.state::<AppState>();
            let store = state.store.lock().unwrap();
            store.state.hotkey.clone()
        };
        let _ = register_hotkeys(&app, &hotkey);
    }
    emit_state(&app);
    // apply_route creates the fresh account webview once Direct is
    // in place; creating it here would load through the old route.
    request_route(app.clone(), RoutePref::Direct);
    Ok(snapshot(&app))
}

/// Download & install the newest release in-app: verified against
/// the release SHA256SUMS.txt before anything runs, then the
/// platform installer takes over and the app exits so it can be
/// replaced (the helper relaunches Muse Deck afterwards).
/// Update traffic always goes through the forwarder — an
/// explicit Direct route is dialed direct by the forwarder
/// itself. Returning "no proxy" for Direct pinned the whole
/// download to the real IP: switching to a VPN (or locking,
/// which blocks the forwarder) mid-download changed nothing,
/// and the installer still launched behind the lock screen.
/// Through the forwarder a route/lock change aborts the live
/// connection, and `install_update`'s guard stops the next
/// stage and the installer launch (Blocked while unproven =
/// fail-closed, GitHub never sees the real IP behind a
/// desired VPN).
fn update_proxy_url(app: &AppHandle) -> String {
    app.state::<AppState>().forwarder.proxy_url()
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    // One install at a time: concurrent clicks used to race two
    // downloads into the same temp file and launch two installers.
    static INSTALL_IN_PROGRESS: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);
    if INSTALL_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("An update install is already in progress.".to_string());
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            INSTALL_IN_PROGRESS.store(false, Ordering::SeqCst);
        }
    }
    let _guard = Guard;
    let proxy = update_proxy_url(&app);
    // Snapshot the route + lock generations the user approved
    // this download under. Any route request (even to Direct)
    // or any lock landing mid-download stops it: the next
    // stage must not leave on a route the download did not
    // start on — Direct would expose the real IP — and the
    // installer must never launch behind the lock screen,
    // even after a lock/unlock cycle during the download.
    let route_generation = app.state::<AppState>().route_gate.current();
    let lock_generation = app
        .state::<AppState>()
        .lock_generation
        .load(Ordering::SeqCst);
    let still_allowed = {
        let app = app.clone();
        move || {
            let state = app.state::<AppState>();
            if *state.locked.lock().unwrap()
                || state.lock_generation.load(Ordering::SeqCst) != lock_generation
            {
                return Err(
                    "Muse Deck was locked while the update was downloading; nothing was installed. Unlock and try again."
                        .to_string(),
                );
            }
            if !state.route_gate.is_current(route_generation) {
                return Err(
                    "The route changed while the update was downloading; the download was stopped so it could not continue on the new route, and nothing was installed. Try again."
                        .to_string(),
                );
            }
            Ok(())
        }
    };
    let package = tauri::async_runtime::spawn_blocking(move || {
        update::download_verified_update(env!("CARGO_PKG_VERSION"), Some(&proxy), &still_allowed)
    })
    .await
    .map_err(|e| e.to_string())??;
    // Re-check immediately before the installer runs: the
    // download can finish a moment before a lock/route change
    // lands, and that change still stops the install. The
    // staged package is discarded, never left to run later.
    let state = app.state::<AppState>();
    if *state.locked.lock().unwrap()
        || state.lock_generation.load(Ordering::SeqCst) != lock_generation
        || !state.route_gate.is_current(route_generation)
    {
        if let Some(staging) = package.parent() {
            let _ = std::fs::remove_dir_all(staging);
        }
        return Err(
            "The route changed or Muse Deck was locked before the installer could start; nothing was installed. Try again."
                .to_string(),
        );
    }
    update::launch_installer(&package)?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
async fn check_update(app: AppHandle, manual: bool) -> Result<Option<update::UpdateInfo>, String> {
    if manual {
        ensure_unlocked(&app)?;
    }
    let (enabled, skipped) = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        (
            store.state.check_updates,
            store.state.skipped_update_version.clone(),
        )
    };
    if !manual && !enabled {
        return Ok(None);
    }
    let proxy = update_proxy_url(&app);
    let result = tauri::async_runtime::spawn_blocking(move || {
        update::check_for_update(env!("CARGO_PKG_VERSION"), Some(&proxy))
    })
    .await
    .map_err(|e| e.to_string())?;
    match result {
        Ok(info) => {
            // "Skip this version": automatic checks stay quiet for
            // exactly that release; a manual check still shows it,
            // and any newer release is offered again.
            if let Some(info) = &info {
                if !update::should_offer(&info.latest_version, skipped.as_deref(), manual) {
                    return Ok(None);
                }
                // Log each found version once, not on every
                // startup check. Detail is the version only.
                let already_logged = {
                    let state = app.state::<AppState>();
                    let store = state.store.lock().unwrap();
                    store
                        .state
                        .activity
                        .iter()
                        .rev()
                        .find(|entry| entry.kind == "update-found")
                        .map(|entry| entry.detail == info.latest_version)
                        .unwrap_or(false)
                };
                if !already_logged {
                    record_activity(&app, "update-found", None, &info.latest_version);
                    emit_state(&app);
                }
            }
            Ok(info)
        }
        Err(e) => {
            if manual {
                Err(e)
            } else {
                Ok(None) // silent on startup
            }
        }
    }
}

#[tauri::command]
async fn open_leak_test(app: AppHandle) -> Result<Snapshot, String> {
    let state = app.state::<AppState>();
    if *state.locked.lock().unwrap() {
        return Err("Unlock Muse Deck first.".to_string());
    }
    let phase = state.machine.lock().unwrap().phase;
    if !matches!(phase, Phase::Off | Phase::Connected) {
        return Err(
            "The route is blocked right now, so the leak test page cannot load either (fail-closed). Connect or switch to Direct first."
                .to_string(),
        );
    }
    let (route_kind, direct_ip, expected_tz, expected_lang, expected_geo, active_id) = {
        let store = state.store.lock().unwrap();
        let eff = current_effective(&store);
        (
            match store.state.route.kind_label() {
                "manual" => "manual proxy",
                "xray" => "VLESS/VMess",
                "ssh" => "SSH tunnel",
                other => other,
            },
            state.direct_ip.lock().unwrap().clone().unwrap_or_default(),
            eff.timezone.clone().unwrap_or_default(),
            eff.language.clone().unwrap_or_default(),
            eff.geolocation.clone(),
            store.state.active_account_id.clone(),
        )
    };
    let Some(active_id) = active_id else {
        return Err("No account is selected yet.".to_string());
    };
    let account = {
        let store = state.store.lock().unwrap();
        store
            .state
            .accounts
            .iter()
            .find(|a| a.id == active_id)
            .cloned()
    };
    if let Some(account) = account {
        if account.sleeping {
            // The leak test runs in the active account page; wake
            // it explicitly instead of failing on a missing webview.
            switch_account(app.clone(), account.id.clone()).await?;
        } else {
            create_account_webview(&app, &account)?;
        }
    }
    show_active_account_webview(&app);
    let url = format!(
        "http://127.0.0.1:{}/leak?route={}&directIp={}&expectedTz={}&expectedLang={}&expectedGeo={}",
        state.leak_port,
        percent_encode(route_kind),
        percent_encode(&direct_ip),
        percent_encode(&expected_tz),
        percent_encode(&expected_lang),
        percent_encode(&expected_geo)
    );
    let webview = app
        .get_webview(&account_label(&active_id))
        .ok_or_else(|| "The account view is not ready yet.".to_string())?;
    webview
        .navigate(Url::parse(&url).map_err(|e| e.to_string())?)
        .map_err(|e| format!("Could not open the leak test: {e}"))?;
    // The leak page is a fresh loopback origin; push the current
    // config into the page live and reload once (boot embedded +
    // post-load reassert) so the values it measures are the ones
    // muse.ai would see.
    {
        let app_thread = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1200));
            let state = app_thread.state::<AppState>();
            if *state.locked.lock().unwrap() {
                return;
            }
            let script = {
                let store = state.store.lock().unwrap();
                isolation::update_script(&current_effective_for(&app_thread, &store, &active_id))
            };
            if let Some(webview) = app_thread.get_webview(&account_label(&active_id)) {
                let on_leak_page = webview.url().map(|u| u.path() == "/leak").unwrap_or(false);
                if on_leak_page {
                    let _ = webview.eval(&script);
                    let _ = webview.reload();
                }
            }
        });
    }
    toast(
        &app,
        "Leak test opened in the account pane. Use Back to return to Muse.",
    );
    Ok(snapshot(&app))
}

#[tauri::command]
async fn export_backup(app: AppHandle, password: String) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let (payload, skipped) = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        let (entries, skipped) = store.export_vault_entries();
        let mut state_copy = store.state.clone();
        // Never export the lock hash: a backup must not become a way
        // to carry (or crack offline) the app-lock credential.
        state_copy.lock_enabled = false;
        state_copy.lock_hash = None;
        (
            backup::BackupPayload {
                state: state_copy,
                vault_entries: entries,
            },
            skipped,
        )
    };
    let text = backup::encrypt_backup(&payload, &password)?;
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    let mut builder = app
        .dialog()
        .file()
        .set_title("Save encrypted Muse Deck backup")
        .set_file_name("muse-deck-backup.json")
        .add_filter("Muse Deck backup", &["json"]);
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    builder.save_file(move |file| {
        let path = file
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(path);
    });
    let path = tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| e.to_string())?;
    let Some(path) = path else {
        return Err("Export cancelled.".to_string());
    };
    std::fs::write(&path, text).map_err(|e| format!("Could not write the backup: {e}"))?;
    if skipped > 0 {
        toast(
            &app,
            &format!("Backup saved. Note: {skipped} stored item(s) could not be decrypted and were left out (re-import them first)."),
        );
    } else {
        toast(
            &app,
            "Encrypted backup saved. Muse sign-in sessions are not included.",
        );
    }
    Ok(snapshot(&app))
}

#[tauri::command]
async fn import_backup(app: AppHandle, password: String) -> Result<Snapshot, String> {
    if *app.state::<AppState>().locked.lock().unwrap() {
        return Err("Muse Deck is locked.".to_string());
    }
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    let mut builder = app
        .dialog()
        .file()
        .set_title("Choose a Muse Deck backup")
        .add_filter("Muse Deck backup", &["json"]);
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    builder.pick_file(move |file| {
        let path = file
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(path);
    });
    let path = tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| e.to_string())?;
    let Some(path) = path else {
        return Err("Import cancelled.".to_string());
    };
    let text = read_text_capped(&path, 16 * 1024 * 1024)
        .map_err(|e| format!("Could not read that file: {e}"))?
        .ok_or_else(|| "That file is too large to be a Muse Deck backup.".to_string())?;
    let mut payload = backup::decrypt_backup(&text, &password)?;
    backup::validate_payload(&mut payload)?;
    // Validate every profile config before touching current data.
    for profile in &payload.state.profiles {
        let Some(conf) = payload.vault_entries.get(&profile.id) else {
            return Err(format!(
                "Backup is incomplete: profile \u{201c}{}\u{201d} has no stored config. Nothing was changed.",
                profile.name
            ));
        };
        wgconf::parse_wireguard_conf(conf).map_err(|e| {
            format!(
                "Backup profile \u{201c}{}\u{201d} is invalid: {}. Nothing was changed.",
                profile.name, e.0
            )
        })?;
    }
    for profile in &payload.state.alt_profiles {
        let Some(secret) = payload.vault_entries.get(&profile.id) else {
            return Err(format!(
                "Backup is incomplete: profile \u{201c}{}\u{201d} has no stored login. Nothing was changed.",
                profile.name
            ));
        };
        let valid = if profile.kind == "ssh" {
            serde_json::from_str::<sshroute::SshSecret>(secret).is_ok()
        } else {
            altroute::parse_link(secret, "en").is_ok()
        };
        if !valid {
            return Err(format!(
                "Backup profile \u{201c}{}\u{201d} is invalid. Nothing was changed.",
                profile.name
            ));
        }
    }
    let old_accounts = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.accounts.clone()
    };
    let imported_route = payload.state.route.clone();
    // A vault/persist failure after the in-memory state swap
    // must not leave the previous route carrying traffic behind
    // imported state: the reapply below still runs (and blocks
    // first), then the error is reported instead of success.
    let persisted = {
        let state = app.state::<AppState>();
        let mut store = state.store.lock().unwrap();
        // Keep this machine's lock settings; the backup carries none.
        let lock_enabled = store.state.lock_enabled;
        let lock_hash = store.state.lock_hash.clone();
        let auto_lock = store.state.auto_lock_minutes;
        let mut imported_state = payload.state;
        if imported_state.accounts.is_empty() {
            // Same as first run / reset: never land on a zero-account
            // app with a permanent "Preparing…" placeholder.
            let account = Account {
                id: uuid::Uuid::new_v4().to_string(),
                name: "Account 1".to_string(),
                profile_id: uuid::Uuid::new_v4().to_string(),
                last_url: None,
                email: None,
                email_autofill: true,
                last_active_at: None,
                sleeping: false,
                pinned: false,
                auto_approve: autoapprove::AutoApproveConfig::default(),
                folder_id: None,
                weekly_used_pct: None,
                additional_millions: None,
            };
            imported_state.active_account_id = Some(account.id.clone());
            imported_state.accounts.push(account);
        }
        imported_state.lock_enabled = lock_enabled;
        imported_state.lock_hash = lock_hash;
        imported_state.auto_lock_minutes = auto_lock;
        // State + vault land as a pair or roll back as a pair:
        // a vault-only landing left the old state pointing at
        // replaced/missing secrets with the old secrets gone.
        store.replace_state_and_vault(imported_state, &payload.vault_entries)
    };
    // The pair rolled back on failure, so nothing was imported:
    // do not close webviews or apply the imported route over the
    // still-current state.
    if let Err(e) = persisted {
        return Err(format!(
            "Backup import could not be saved ({e}). Nothing was changed."
        ));
    }
    app.state::<AppState>().agent_radar.lock().unwrap().clear();
    clear_auto_approve_state(&app);
    // Imported auto-approve arrives switched off (backup.rs);
    // push the flag so existing pages stop reporting at once.
    for account in &old_accounts {
        refresh_auto_approve(&app, &account.id);
    }
    // Close webviews of accounts that no longer exist, create the rest.
    let new_ids: Vec<String> = {
        let state = app.state::<AppState>();
        let store = state.store.lock().unwrap();
        store.state.accounts.iter().map(|a| a.id.clone()).collect()
    };
    for account in &old_accounts {
        if !new_ids.contains(&account.id) {
            if let Some(webview) = app.get_webview(&account_label(&account.id)) {
                let _ = webview.close();
            }
        }
    }
    close_auth_popups(&app);
    // Imported hotkey/zoom must take effect now, not at next restart:
    // existing webviews keep their old zoom and the OS keeps the old
    // shortcut registration otherwise.
    {
        let (hotkey, zoom, accounts) = {
            let state = app.state::<AppState>();
            let store = state.store.lock().unwrap();
            (
                store.state.hotkey.clone(),
                store.state.zoom,
                store.state.accounts.clone(),
            )
        };
        if let Err(e) = register_hotkeys(&app, &hotkey) {
            toast(&app, &e);
        }
        for account in &accounts {
            if let Some(webview) = app.get_webview(&account_label(&account.id)) {
                let _ = webview.set_zoom(zoom);
            }
        }
    }
    // Route first (request_route blocks immediately and apply_route
    // creates webviews only after verification): creating account
    // webviews before this used to load them on the *previous*
    // route, e.g. direct, while the imported route was a VPN.
    // Emit only after the block, so no snapshot shows the
    // imported route as Connected on the previous exit.
    request_route(app.clone(), imported_route);
    emit_state(&app);
    toast(
        &app,
        "Backup imported. Muse sign-in sessions are not part of a backup, so sign in again on each account.",
    );
    Ok(snapshot(&app))
}

#[tauri::command]
async fn pick_conf_file(app: AppHandle) -> Result<Option<String>, String> {
    ensure_unlocked(&app)?;
    // Non-blocking picker with an explicit parent window so the dialog
    // reliably comes to the front on Windows instead of opening behind
    // the account webview.
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    let mut builder = app
        .dialog()
        .file()
        .set_title("Choose a WireGuard .conf file")
        .add_filter("WireGuard config", &["conf", "txt"]);
    if let Some(window) = app.get_window("main") {
        builder = builder.set_parent(&window);
    }
    builder.pick_file(move |file| {
        let path = file
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(path);
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| format!("File picker failed: {e}"))
}

#[tauri::command]
async fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    ensure_unlocked(&app)?;
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    if parsed.scheme() != "https" {
        return Err("Only https links can be opened.".to_string());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------- setup

const MAX_AUTO_RECONNECTS: u32 = 3;

/// A confirmed route drop: block everything first (fail-closed), then
/// either auto-reconnect with backoff or land in an honest Failed
/// state once the attempt budget is spent. Pages stay hidden/blocked
/// for the whole reconnect; nothing ever falls back to the real IP.
fn handle_route_drop(app: &AppHandle, reason: &str, generation: u64) {
    let state = app.state::<AppState>();
    // Gated on the generation the monitor observed: if the user
    // already switched route (e.g. no-VPN mode on) while the
    // monitor was probing, this drop is stale and must not stop
    // the newer engine, re-block its forwarder, or strand the
    // app in Failed. The newer request owns the route now.
    enum Drop {
        ReapplyDirect(RoutePref),
        Handled,
    }
    let mut taken_engine = None;
    let outcome = state.route_gate.run_if_current(generation, || {
        notify(
            app,
            "Muse Deck \u{2014} route dropped",
            "Account traffic is blocked (fail-closed) while Muse Deck reconnects.",
        );
        taken_engine = state.engine.lock().unwrap().take();
        state.forwarder.set_mode(Upstream::Blocked);
        hide_account_webviews(app);
        close_auth_popups(app);
        let pref = {
            let store = state.store.lock().unwrap();
            store.state.route.clone()
        };
        if pref.is_direct() {
            // Direct preference with a Connected phase should not
            // happen (the monitor only watches Connected), but
            // re-applying Direct is the safe landing either way.
            // Done outside the gate: request_route takes it.
            return Drop::ReapplyDirect(pref);
        }
        if !schedule_auto_reconnect(app, &pref, reason) {
            set_phase(app, Event::Failed);
            set_message(
                app,
                Some(format!(
                    "{reason} Automatic reconnect gave up after {MAX_AUTO_RECONNECTS} attempts. Account traffic stays blocked so nothing leaks on your real IP. Try again or switch to Direct."
                )),
            );
            emit_state(app);
        }
        Drop::Handled
    });
    if outcome.is_some() {
        // Voice-blocked config closes live calls on the drop;
        // media must not keep flowing around the blocked route.
        refresh_isolation(app, false);
    }
    if let Some(mut tunnel) = taken_engine {
        tunnel.stop();
    }
    if let Some(Drop::ReapplyDirect(pref)) = outcome {
        request_route(app.clone(), pref);
    }
}

/// Schedule the next automatic reconnect attempt with backoff.
/// Returns false when the attempt budget is spent (caller lands in
/// Failed). Used both when a live route drops and when a reconnect
/// attempt itself fails, so the budget means total attempts.
fn schedule_auto_reconnect(app: &AppHandle, pref: &RoutePref, reason: &str) -> bool {
    let state = app.state::<AppState>();
    let attempt = {
        let mut attempts = state.reconnect_attempts.lock().unwrap();
        *attempts += 1;
        *attempts
    };
    if pref.is_direct() || attempt > MAX_AUTO_RECONNECTS {
        return false;
    }
    set_phase(app, Event::BeginConnect);
    set_message(
        app,
        Some(format!(
            "Reconnecting automatically (attempt {attempt} of {MAX_AUTO_RECONNECTS})… {reason} Account traffic stays blocked until the new IP is verified."
        )),
    );
    emit_state(app);
    let app_clone = app.clone();
    let pref = pref.clone();
    let generation = state.route_gate.current();
    std::thread::spawn(move || {
        // Backoff: 2s, 4s, 8s. If the user picked another route in
        // the meantime, their choice wins and this attempt dies.
        // The generation check also covers switch-away-and-back to
        // the same preference, which pref+phase alone cannot see.
        std::thread::sleep(std::time::Duration::from_secs(1u64 << attempt));
        let state = app_clone.state::<AppState>();
        if *state.locked.lock().unwrap() {
            return;
        }
        // Generation + preference + phase are rechecked inside
        // the gate, atomically with the bump: a user toggle
        // landing after a bare check here used to be overridden
        // by this stale reconnect.
        request_route_decided_if(app_clone, Some(generation), move |state| {
            let current_pref = state.store.lock().unwrap().state.route.clone();
            let phase = state.machine.lock().unwrap().phase;
            (current_pref == pref && phase == Phase::Connecting).then_some(pref)
        });
    });
    true
}

/// Classify a monitor exit-IP probe, re-baselining the direct
/// IP in the route's address family when the answer is
/// cross-family — the same treatment `verify_upstream_route`
/// gives it at connect time. Without this the monitor read a
/// healthy dual-stack tunnel answering in the other family as
/// a leak and dropped it. A failed re-baseline stays
/// Inconclusive: never a drop on its own.
fn monitor_probe_outcome(state: &AppState, route_ip: &str) -> ProbeOutcome {
    let direct_ip = state.direct_ip.lock().unwrap().clone();
    let outcome = route::classify_monitor_probe(direct_ip.as_deref(), route_ip);
    if outcome != ProbeOutcome::Inconclusive {
        return outcome;
    }
    let route_is_v6 = match route_ip.trim().parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V6(v6)) => v6.to_ipv4_mapped().is_none(),
        Ok(std::net::IpAddr::V4(_)) => false,
        Err(_) => return ProbeOutcome::Inconclusive,
    };
    match ip::probe_public_ip_family_quick(None, route_is_v6) {
        Ok(family_direct) => {
            *state.direct_ip.lock().unwrap() = Some(family_direct.clone());
            route::classify_monitor_probe(Some(&family_direct), route_ip)
        }
        Err(_) => ProbeOutcome::Inconclusive,
    }
}

fn monitor_loop(app: AppHandle) {
    std::thread::spawn(move || {
        let mut health = HealthTracker::default();
        let mut reverify = ReverifyTracker::default();
        let mut tick = 0u64;
        let mut connected_ticks = 0u64;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            tick += 1;
            // Every ~30 minutes, drop Cache Storage on awake pages
            // so a long-lived account page does not grow without
            // bound. Sessions/cookies are untouched.
            if tick.is_multiple_of(900) {
                clear_page_caches(&app);
            }
            // Keep-alive poke (~every 6s): while the window is
            // hidden to tray or minimized, hidden-page timers /
            // requestIdleCallback may be throttled by the engine
            // (Chromium intensive throttling, WebKit suspension),
            // so the auto-approve scan is driven from this native
            // clock instead. The page scan keeps its own hidden
            // cadence and enabled check; gates are re-checked in
            // Rust before any click. Windows also gets the
            // anti-throttling browser args, but the poke is the
            // cross-platform guarantee.
            if tick.is_multiple_of(3) {
                poke_auto_approve_keep_alive(&app);
            }
            // Legacy pending cards expire on the monitor clock
            // too, not only when a new card happens to report:
            // a stale inbox must not sit (or starve the cap)
            // for the whole session.
            if tick.is_multiple_of(15) {
                let state = app.state::<AppState>();
                let cutoff = now_secs().saturating_sub(30 * 60);
                let mut pending = state.auto_approve_pending.lock().unwrap();
                let before = pending.len();
                pending.retain(|card| card.first_seen >= cutoff);
                let pruned = pending.len() != before;
                drop(pending);
                if pruned {
                    emit_state(&app);
                }
            }
            // Radar poke (~every 30s): the waiting-approval
            // heartbeat must survive hidden-page timer
            // suspension on macOS/Linux even for accounts whose
            // auto-approve is off (the manual-decision case),
            // or a live prompt false-expires in the tray.
            if tick.is_multiple_of(15) {
                poke_radar_keep_alive(&app);
            }
            let state = app.state::<AppState>();
            // Radar: derived stuck appears with time alone, so push
            // a snapshot at the crossing instead of waiting for an
            // unrelated event.
            if state
                .agent_radar
                .lock()
                .unwrap()
                .take_newly_stuck(now_secs())
            {
                emit_state(&app);
            }
            // Same for a waiting-approval status that stopped
            // being re-proven (card handled, page gone): clear
            // the inbox/badge instead of ghosting forever.
            if state
                .agent_radar
                .lock()
                .unwrap()
                .take_expired_waiting(now_secs())
            {
                emit_state(&app);
            }
            // Auto-lock after idle minutes (shell activity, account
            // page traffic through the forwarder, or URL changes all
            // count as activity via last_activity/forwarder stamps).
            {
                let (enabled, minutes) = {
                    let store = state.store.lock().unwrap();
                    (store.state.lock_enabled, store.state.auto_lock_minutes)
                };
                if enabled && minutes > 0 && !*state.locked.lock().unwrap() {
                    let shell_idle = state.last_activity.lock().unwrap().elapsed().as_secs();
                    let now_epoch = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let traffic_idle =
                        now_epoch.saturating_sub(state.forwarder.last_activity_epoch());
                    let idle = shell_idle.min(if state.forwarder.last_activity_epoch() == 0 {
                        u64::MAX
                    } else {
                        traffic_idle
                    });
                    if idle >= u64::from(minutes) * 60 {
                        lock_app(&app);
                    }
                }
            }
            let phase = state.machine.lock().unwrap().phase;
            if phase != Phase::Connected {
                connected_ticks = 0;
                health.reset();
                reverify.reset();
            } else {
                let generation = state.route_gate.current();
                let route_changed = |state: &AppState| !state.route_gate.is_current(generation);
                connected_ticks += 1;
                // Five stable minutes earn a fresh reconnect budget.
                if connected_ticks == 150 {
                    *state.reconnect_attempts.lock().unwrap() = 0;
                }

                // Tunnel health. Process exit = proof of death.
                // A stale ICMP pong is only a suspicion (providers
                // drop/rate-limit ICMP; v0.1.4 dropped healthy
                // tunnels ~1 minute in on exactly this) and must be
                // cross-checked with a TCP exit-IP probe through the
                // tunnel before the route is dropped.
                let (has_tunnel, process_exited, pong_ready) = {
                    let mut tunnel_guard = state.engine.lock().unwrap();
                    match tunnel_guard.as_mut() {
                        Some(tunnel) => (true, tunnel.process_exited(), tunnel.pong_ready()),
                        None => (false, false, true), // manual proxy: no tunnel
                    }
                };
                if has_tunnel && process_exited {
                    let _ = health.observe_process_exited();
                    reverify.reset();
                    handle_route_drop(&app, "The route engine stopped.", generation);
                    continue;
                }
                if has_tunnel && health.observe_pong(pong_ready) == HealthAction::CrossCheck {
                    let proxy = state.forwarder.proxy_url();
                    // One quick probe must not drop a healthy
                    // tunnel: echo timeouts/rate-limits during
                    // the cross-check were a reconnect loop.
                    // Retry once; only two failures (or a
                    // confirmed direct IP) drop.
                    let first = ip::probe_public_ip_quick(Some(proxy.as_str()));
                    let first = match first {
                        Ok(ip) if monitor_probe_outcome(&state, &ip) == ProbeOutcome::Direct => {
                            std::thread::sleep(std::time::Duration::from_millis(1500));
                            ip::probe_public_ip_quick(Some(proxy.as_str()))
                        }
                        Err(_) => {
                            std::thread::sleep(std::time::Duration::from_millis(1500));
                            ip::probe_public_ip_quick(Some(proxy.as_str()))
                        }
                        other => other,
                    };
                    match first {
                        Ok(ip) => match monitor_probe_outcome(&state, &ip) {
                            ProbeOutcome::Changed => {
                                if route_changed(&state) {
                                    continue;
                                }
                                // TCP through the tunnel works; only
                                // ICMP is being dropped. Stay connected.
                                write_public_ip_if_current(&state, generation, ip);
                                emit_state(&app);
                            }
                            ProbeOutcome::Direct => {
                                if route_changed(&state) {
                                    continue;
                                }
                                handle_route_drop(
                                    &app,
                                    "The public IP is back on your real connection, so the route is no longer carrying traffic.",
                                    generation,
                                );
                                continue;
                            }
                            // Cross-family/uncomparable answer:
                            // traffic demonstrably flows through
                            // the tunnel (the probe answered), and
                            // a stale pong alone never drops it.
                            ProbeOutcome::Inconclusive | ProbeOutcome::Failed => {}
                        },
                        Err(_) => {
                            if route_changed(&state) {
                                continue;
                            }
                            handle_route_drop(
                                &app,
                                "The VPN tunnel stopped answering (no ICMP pong and no traffic through it).",
                                generation,
                            );
                            continue;
                        }
                    }
                }

                // Periodic exit-IP verification (~every 60 s). One
                // failed probe is never a drop: echo services
                // rate-limit and time out. A direct-IP result must
                // be confirmed by a second probe. Three failed
                // probes cross-check tunnel health first.
                if tick.is_multiple_of(30) {
                    let proxy = state.forwarder.proxy_url();
                    let outcome = match ip::probe_public_ip_quick(Some(proxy.as_str())) {
                        Ok(ip) => {
                            // Same-family different = Changed,
                            // same-family equal = Direct suspicion,
                            // cross-family = inconclusive with a
                            // family re-baseline (never a leak).
                            let outcome = monitor_probe_outcome(&state, &ip);
                            if outcome == ProbeOutcome::Changed {
                                write_public_ip_if_current(&state, generation, ip);
                            }
                            outcome
                        }
                        Err(_) => ProbeOutcome::Failed,
                    };
                    if route_changed(&state) {
                        continue;
                    }
                    match reverify.observe(outcome) {
                        HealthAction::Keep => {}
                        HealthAction::Drop => {
                            handle_route_drop(
                                &app,
                                "The public IP is back on your real connection, so the route is no longer carrying traffic.",
                                generation,
                            );
                            continue;
                        }
                        HealthAction::CrossCheck => {
                            if outcome == ProbeOutcome::Direct {
                                // Confirm immediately with a second
                                // probe before believing a leak.
                                match ip::probe_public_ip_quick(Some(proxy.as_str())) {
                                    Ok(ip) => match monitor_probe_outcome(&state, &ip) {
                                        ProbeOutcome::Direct => {
                                            if reverify.observe(ProbeOutcome::Direct)
                                                == HealthAction::Drop
                                            {
                                                handle_route_drop(
                                                    &app,
                                                    "The public IP is back on your real connection, so the route is no longer carrying traffic.",
                                                    generation,
                                                );
                                                continue;
                                            }
                                        }
                                        ProbeOutcome::Changed => {
                                            if route_changed(&state) {
                                                continue;
                                            }
                                            write_public_ip_if_current(&state, generation, ip);
                                            reverify.observe(ProbeOutcome::Changed);
                                        }
                                        // Cross-family confirm answer
                                        // proves neither leak nor
                                        // health: keep the suspicion,
                                        // re-check next cycle.
                                        ProbeOutcome::Inconclusive | ProbeOutcome::Failed => {}
                                    },
                                    Err(_) => {
                                        // Inconclusive: keep the
                                        // suspicion, re-check next
                                        // cycle. Traffic still routes
                                        // through the forwarder, so
                                        // nothing leaks meanwhile.
                                    }
                                }
                            } else {
                                // Repeated probe failures: drop only
                                // if the tunnel itself also looks
                                // dead; otherwise the echo services
                                // are the problem, not the route.
                                let tunnel_dead = {
                                    let mut tunnel_guard = state.engine.lock().unwrap();
                                    match tunnel_guard.as_mut() {
                                        Some(engine) => {
                                            engine.process_exited() || !engine.pong_ready()
                                        }
                                        // Manual proxy: no engine to
                                        // interrogate, and failed echo
                                        // probes alone are not proof
                                        // the proxy died (traffic fails
                                        // closed at the proxy itself).
                                        // Treating it as dead dropped
                                        // healthy manual routes whenever
                                        // echo services hiccuped 3x.
                                        None => false,
                                    }
                                };
                                if tunnel_dead {
                                    handle_route_drop(
                                        &app,
                                        "The route stopped answering (exit-IP checks keep failing and the tunnel looks dead).",
                                        generation,
                                    );
                                    continue;
                                }
                            }
                        }
                    }
                }
            }

            // Keep the URL pill and last_url fresh for SPA navigations.
            if tick.is_multiple_of(2) && state.machine.lock().unwrap().traffic_allowed() {
                let active_id = {
                    let store = state.store.lock().unwrap();
                    store.state.active_account_id.clone()
                };
                if let Some(active_id) = active_id {
                    if let Some(webview) = app.get_webview(&account_label(&active_id)) {
                        if let Ok(url) = webview.url() {
                            if is_account_page_url(&url) {
                                let url = url.to_string();
                                let mut changed = false;
                                {
                                    let mut store = state.store.lock().unwrap();
                                    if let Some(account) =
                                        store.state.accounts.iter_mut().find(|a| a.id == active_id)
                                    {
                                        if account.last_url.as_deref() != Some(url.as_str()) {
                                            account.last_url = Some(url);
                                            changed = true;
                                        }
                                    }
                                    if changed {
                                        let _ = store.save_state_best_effort();
                                    }
                                }
                                if changed {
                                    emit_state(&app);
                                }
                            }
                        }
                    }
                }
            }
        }
    });
}

/// Keep the shell webview exactly the window's client size. Do not rely
/// on auto_resize alone: if the shell viewport stays at its initial
/// 1280x800 while the window is smaller, CSS viewport units and fixed
/// overlays are computed against a taller viewport than the one
/// visible, and modal footers render below the window (field bug,
/// Windows v0.1.2). Explicitly refit on every resize/scale change.
fn fit_shell(app: &AppHandle, window: &tauri::window::Window) {
    // Physical pixels, no scale-factor arithmetic: converting through
    // LogicalSize shrank the shell below the window on Linux when the
    // reported scale factor disagreed with the webview's.
    if let Ok(size) = window.inner_size() {
        if let Some(shell) = app.get_webview("shell") {
            let _ = shell.set_position(tauri::PhysicalPosition::new(0, 0));
            let _ = shell.set_size(size);
        }
    }
    // The account pane rect changed with the window; ask the shell to
    // re-measure and resend bounds (ResizeObserver alone can miss
    // maximize/restore and DPI transitions).
    let _ = app.emit("refit-bounds", ());
}

pub fn run() {
    tauri::Builder::default()
        // Single instance: a second launch focuses the running app
        // instead of opening a rival copy that would clobber
        // state.json/vault.json on its next save.
        // Relaunching while hidden to tray restores the window:
        // the rescue path when the tray icon is not displayed
        // (some Linux desktops) — the app can never be trapped
        // invisible while this and the first-hide notification
        // exist.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    use tauri_plugin_global_shortcut::ShortcutState;
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if shortcut.key == tauri_plugin_global_shortcut::Code::KeyL {
                        lock_app(app);
                    } else {
                        toggle_vpn(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            // Startup diagnostics: any panel/webview failure below is
            // written to startup-error.txt in the data folder and the
            // UI points at that file instead of dying silently.
            let data_dir = match app.path().app_data_dir() {
                Ok(dir) => dir,
                Err(e) => {
                    let fallback = std::env::temp_dir().join("muse-deck");
                    diag::write_startup_error(
                        &fallback,
                        env!("CARGO_PKG_VERSION"),
                        "app data dir",
                        &e.to_string(),
                    );
                    return Err(Box::new(e));
                }
            };
            let diag_dir = data_dir.clone();
            let mut store = Store::load(data_dir);
            // Repairs must persist: a minted profile id that only
            // lives in memory is re-minted every launch, orphaning
            // the browser profile (session) created last run.
            let state_before_repair =
                serde_json::to_string(&store.state).unwrap_or_default();
            sanitize_loaded_state(&mut store.state);
            if serde_json::to_string(&store.state).unwrap_or_default() != state_before_repair {
                let _ = store.save_state_best_effort();
            }
            // Legacy bare manual-proxy password: bind it once to
            // the manual route it was saved for (live route, else
            // the remembered previous one). With no manual route
            // to bind to it stays unbound and apply will ask for
            // re-entry instead of sending it anywhere.
            {
                let manual_route = match (&store.state.route, &store.state.previous_non_direct_route)
                {
                    (RoutePref::Manual { .. }, _) => Some(store.state.route.clone()),
                    (_, Some(previous @ RoutePref::Manual { .. })) => Some(previous.clone()),
                    _ => None,
                };
                if let (
                    Some(RoutePref::Manual {
                        proxy_type,
                        host,
                        port,
                        username,
                    }),
                    Ok(Some(stored)),
                ) = (manual_route, store.vault_get(MANUAL_PASSWORD_KEY))
                {
                    if store::ManualPasswordBinding::decode(&stored).is_none()
                        && !stored.is_empty()
                    {
                        let binding = store::ManualPasswordBinding::new(
                            &proxy_type, &host, port, &username, &stored,
                        );
                        if let Ok(encoded) = binding.encode() {
                            let _ = store.vault_put(MANUAL_PASSWORD_KEY, &encoded);
                        }
                    }
                }
            }
            // Engine configs a crash left behind contain credentials;
            // clear them before any new route starts.
            tunnel::cleanup_stale_configs(&store.runtime_dir());
            if store.state.accounts.is_empty() {
                let account = Account {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: "Account 1".to_string(),
                    profile_id: uuid::Uuid::new_v4().to_string(),
                    last_url: None,
                    email: None,
                    email_autofill: true,
                    last_active_at: None,
                    sleeping: false,
                    pinned: false,
                    auto_approve: autoapprove::AutoApproveConfig::default(),
                    folder_id: None,
                    weekly_used_pct: None,
                    additional_millions: None,
                };
                store.state.active_account_id = Some(account.id.clone());
                store.state.accounts.push(account);
                let _ = store.save_state_best_effort();
            }
            let initial_route = store.state.route.clone();
            let start_locked = store.state.lock_enabled && store.state.lock_hash.is_some();
            let initial_hotkey = store.state.hotkey.clone();
            let initial_ui_lang = ui_lang(&store);
            // The forwarder starts Blocked; the restored route must be
            // verified before any account traffic flows.
            let forwarder = match Forwarder::start() {
                Ok(forwarder) => forwarder,
                Err(e) => {
                    diag::write_startup_error(
                        &diag_dir,
                        env!("CARGO_PKG_VERSION"),
                        "route forwarder",
                        &e,
                    );
                    return Err(e.into());
                }
            };
            // Leak-test exit-IP probes go through this forwarder, the
            // exact upstream account traffic uses.
            let leak_port = leak::start_server(forwarder.proxy_url()).unwrap_or(0);
            // WebKitGTK sends the loopback leak page through the
            // forwarder (no loopback proxy bypass); let exactly
            // that port dial locally once a route is allowed.
            // Blocked mode still refuses it (forwarder module docs).
            forwarder.allow_loopback_port(leak_port);
            let mut machine = RouteMachine::default();
            machine.apply(Event::BeginConnect);
            #[cfg(target_os = "windows")]
            let browser_args = {
                let selected = store
                    .state
                    .selected_profile_id
                    .as_ref()
                    .and_then(|id| store.state.profiles.iter().find(|p| &p.id == id));
                let eff =
                    isolation::effective(&store.state.isolation, &store.state.route, selected);
                windows_browser_args(&forwarder.proxy_url(), eff.language.as_deref())
            };
            app.manage(AppState {
                store: Mutex::new(store),
                machine: Mutex::new(machine),
                engine: Mutex::new(None),
                bounds: Mutex::new(Bounds::default()),
                public_ip: Mutex::new(None),
                direct_ip: Mutex::new(None),
                message: Mutex::new(None),
                route_lock: Arc::new(Mutex::new(())),
                route_gate: route::RouteGate::new(),
                forwarder: forwarder.clone(),
                modal_open: Mutex::new(false),
                reconnect_attempts: Mutex::new(0),
                leak_port,
                locked: Mutex::new(start_locked),
                lock_generation: AtomicU64::new(0),
                lock_attempts: Mutex::new(0),
                lockout_until: Mutex::new(None),
                last_activity: Mutex::new(std::time::Instant::now()),
                media_once: Mutex::new(std::collections::HashMap::new()),
                media_prompted: Mutex::new(std::collections::HashMap::new()),
                agent_radar: Mutex::new(radar::Tracker::default()),
                video_nonces: Mutex::new(std::collections::HashMap::new()),
                video_signal_limiter: Mutex::new(video_ledger::VideoSignalLimiter::default()),
                auto_approve_pending: Mutex::new(Vec::new()),
                auto_approve_clicked: Mutex::new(std::collections::HashMap::new()),
                auto_approve_approved: Mutex::new(std::collections::HashMap::new()),
                last_applied_route_kind: Mutex::new(None),
                new_chat_tracking: Mutex::new(None),
                room_notification_targets: Mutex::new(std::collections::HashMap::new()),
                room_notification_seq: AtomicU64::new(0),
                emit_generation: AtomicU64::new(0),
                emit_worker_active: AtomicBool::new(false),
                save_generation: AtomicU64::new(0),
                save_worker_active: AtomicBool::new(false),
                tray_hide_notified: AtomicBool::new(false),
                auto_invite_pending: Mutex::new(std::collections::HashMap::new()),
                auto_invite_busy: Mutex::new(std::collections::HashSet::new()),
                parked_session_imports: Mutex::new(std::collections::HashMap::new()),
                #[cfg(target_os = "windows")]
                browser_args: browser_args.clone(),
            });

            let window = match WindowBuilder::new(app, "main")
                .title("Muse Deck")
                .inner_size(1280.0, 800.0)
                .min_inner_size(380.0, 520.0)
                .build()
            {
                Ok(window) => window,
                Err(e) => {
                    diag::write_startup_error(
                        &diag_dir,
                        env!("CARGO_PKG_VERSION"),
                        "main window",
                        &e.to_string(),
                    );
                    return Err(Box::new(e));
                }
            };
            // On Windows the shell must use the exact same proxy +
            // browser args as the account webviews: WebView2 rejects
            // webviews whose environment options differ within the
            // shared user data folder (0x8007139F) — that mismatch was
            // the v0.1.1 "VPN connected but account page never appears"
            // bug. Chromium bypasses the proxy for *.localhost, so the
            // local shell UI and Tauri IPC are unaffected there.
            // On macOS/Linux each account has its own data store, there
            // is no shared-environment conflict, and WebKitGTK would
            // route the local shell page itself through the proxy — so
            // the shell stays proxy-free off Windows.
            #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
            // No auto_resize: it scales the shell by the window resize
            // ratio, which fights the explicit fit_shell below and can
            // leave the shell viewport smaller than the window (modal
            // backdrop ending mid-window). fit_shell owns the size.
            // Shell keeps Tauri's drag-drop handler: a missed
            // drop must never navigate the shell to file://.
            let mut shell = WebviewBuilder::new("shell", WebviewUrl::App("index.html".into()));
            // Shell downloads (room invite/export text files) get
            // the same policy as account pages: chosen folder,
            // real name+extension, finish toast. Without a handler
            // each engine defaults differently (WebKitGTK may drop
            // the download silently).
            {
                let app_download = app.handle().clone();
                shell = shell.on_download(move |_webview, event| {
                    handle_download_event(&app_download, event, None)
                });
            }
            #[cfg(target_os = "windows")]
            {
                // Fail closed like every other webview: a shell
                // without the shared proxy/args would also break
                // the WebView2 environment match (0x8007139F).
                match validated_forwarder_proxy_url(&forwarder.proxy_url()) {
                    Ok(proxy_url) => shell = shell.proxy_url(proxy_url),
                    Err(e) => {
                        diag::write_startup_error(
                            &diag_dir,
                            env!("CARGO_PKG_VERSION"),
                            "route forwarder",
                            &e,
                        );
                        return Err(e.into());
                    }
                }
                shell = shell.additional_browser_args(&browser_args);
            }
            if let Err(e) = window.add_child(
                shell,
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(1280.0, 800.0),
            ) {
                // Most often a missing/broken WebView2 runtime on
                // Windows. The installer ships the bootstrapper;
                // this file is what support asks for first.
                diag::write_startup_error(
                    &diag_dir,
                    env!("CARGO_PKG_VERSION"),
                    "shell webview",
                    &e.to_string(),
                );
                return Err(Box::new(e));
            }
            // The shell viewport must always equal the visible window:
            // refit explicitly on resize and DPI change instead of
            // trusting auto_resize proportions (see fit_shell).
            fit_shell(app.handle(), &window);
            {
                let app_handle = app.handle().clone();
                let window_clone = window.clone();
                window.on_window_event(move |event| {
                    match event {
                        tauri::WindowEvent::Resized(_)
                        | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                            fit_shell(&app_handle, &window_clone);
                        }
                        tauri::WindowEvent::CloseRequested { api, .. } => {
                            // Close-to-tray keep-alive is opt-in
                            // (default off): only hide instead of
                            // quitting when the user enabled it
                            // and a tray icon exists. No tray =
                            // quit, never an invisible app. While
                            // hidden, account webviews stay alive
                            // and the monitor loop pokes the
                            // auto-approve scan (see
                            // poke_auto_approve_keep_alive).
                            let state = app_handle.state::<AppState>();
                            let (close_to_tray, lang, notifications_enabled) = {
                                let store = state.store.lock().unwrap();
                                (
                                    store.state.close_to_tray,
                                    ui_lang(&store),
                                    store.state.notifications_enabled,
                                )
                            };
                            let tray_available = app_handle.tray_by_id("main").is_some();
                            if close_action(close_to_tray, tray_available)
                                == CloseAction::HideToTray
                            {
                                api.prevent_close();
                                if let Err(e) = window_clone.hide() {
                                    // Hide failed: the window is
                                    // still visible, so the
                                    // "still running in the tray"
                                    // notice must NOT fire (and
                                    // its once-per-session mark
                                    // stays unspent). Say what
                                    // happened instead.
                                    set_message(
                                        &app_handle,
                                        Some(if lang == "id" {
                                            format!(
                                                "Jendela gagal disembunyikan ke tray ({e}); aplikasi tetap terbuka. Coba lagi, atau keluar lewat menu ikon tray."
                                            )
                                        } else {
                                            format!(
                                                "The window could not be hidden to the tray ({e}); the app stays open. Try again, or quit from the tray icon menu."
                                            )
                                        }),
                                    );
                                    emit_state(&app_handle);
                                } else {
                                // First hide this session: say
                                // where the app went, that
                                // auto-approve keeps running, how
                                // to quit fully, and the cost.
                                // Clicking the notification
                                // restores the window (on_action
                                // below) — a rescue path even if
                                // the desktop never displays the
                                // tray icon. Respects the
                                // notifications toggle: while it
                                // is off the once-per-session mark
                                // stays unspent, so enabling
                                // notifications later still teaches
                                // on the next hide.
                                if notifications_enabled
                                    && !state.tray_hide_notified.swap(true, Ordering::SeqCst)
                                {
                                    let (title, body) = tray_hide_notice(lang);
                                    notify(&app_handle, title, body);
                                }
                                }
                            }
                        }
                        _ => {}
                    }
                });
            }

            // Create the permanent account webviews once, hidden behind
            // the blocked forwarder. They load only after the restored
            // route is verified (fail-closed startup), and are never
            // recreated for route changes again.
            if let Err(e) = ensure_account_webviews(app.handle()) {
                diag::write_startup_error(
                    &diag_dir,
                    env!("CARGO_PKG_VERSION"),
                    "account webview",
                    &e,
                );
                set_message(
                    app.handle(),
                    Some(format!(
                        "{e} Details were written to {} — attach that file when reporting this.",
                        diag::startup_error_path(&diag_dir).display()
                    )),
                );
            }
            hide_account_webviews(app.handle());

            // Tray icon: best-effort. On Linux it may be unavailable
            // (no StatusNotifier host) — degrade honestly, never crash:
            // close_action() then quits instead of hiding, and the
            // settings copy says no tray is available. Left click
            // restores the window (the keep-alive expectation);
            // right click keeps the menu with the only full Quit.
            // macOS keeps the platform convention (left click opens
            // the menu; the Dock icon + Reopen restore the window).
            // Linux tray click events are not emitted by default —
            // the menu's Show item is the restore path there.
            // Setting/tour/notice copy therefore names the tray
            // menu's Show item (Windows left-click also works),
            // never "left-click restores" unqualified.
            {
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
                if let Some(menu) = build_tray_menu(app.handle(), initial_ui_lang) {
                    let mut tray = TrayIconBuilder::with_id("main")
                        .menu(&menu)
                        .tooltip("Muse Deck")
                        .show_menu_on_left_click(cfg!(target_os = "macos"))
                        .on_tray_icon_event(|tray, event| {
                            #[cfg(not(target_os = "macos"))]
                            {
                                let restore = matches!(
                                    event,
                                    TrayIconEvent::Click {
                                        button: MouseButton::Left,
                                        button_state: MouseButtonState::Up,
                                        ..
                                    } | TrayIconEvent::DoubleClick {
                                        button: MouseButton::Left,
                                        ..
                                    }
                                );
                                if restore {
                                    show_main_window(tray.app_handle());
                                }
                            }
                            #[cfg(target_os = "macos")]
                            {
                                let _ = (tray, event);
                            }
                        })
                        .on_menu_event(|app, event| match event.id().as_ref() {
                            "show" => show_main_window(app),
                            "toggle-vpn" => toggle_vpn(app),
                            "lock" => lock_app(app),
                            // The only full exit while close-to-tray
                            // is on: app.exit lands in the RunEvent
                            // handler, which stops the tunnel.
                            "quit" => app.exit(0),
                            _ => {}
                        });
                    if let Some(icon) = app.default_window_icon().cloned() {
                        tray = tray.icon(icon);
                    }
                    if let Err(e) = tray.build(app) {
                        eprintln!("tray icon unavailable: {e}");
                    }
                }
            }
            // The shell may have taken its first snapshot before
            // the tray existed; push the honest tray_available
            // state so settings never shows a stale no-tray warning.
            emit_state(app.handle());
            if let Err(e) = register_hotkeys(app.handle(), &initial_hotkey) {
                set_message(app.handle(), Some(e));
            }

            // Room-notification clicks: focus the window and tell the
            // shell which room to open. Notifications without a room
            // target (route/update/download) just focus the app.
            {
                use tauri_plugin_notification::NotificationExt;
                let app_handle = app.handle().clone();
                let _ = app.notification().on_action(move |action| {
                    show_main_window(&app_handle);
                    let id = action
                        .notification()
                        .and_then(|notification| notification.extra().get("roomNotificationId"))
                        .and_then(|value| value.as_u64());
                    if let Some(id) = id {
                        let state = app_handle.state::<AppState>();
                        let room_key = state.room_notification_targets.lock().unwrap().remove(&id);
                        if let Some(room_key) = room_key {
                            let _ = app_handle.emit("room-notification-open", room_key);
                        }
                    }
                });
            }

            monitor_loop(app.handle().clone());
            request_route(app.handle().clone(), initial_route);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            set_route,
            set_no_vpn_mode,
            retry_route,
            check_ip,
            add_account,
            switch_account,
            set_account_sleeping,
            clean_up,
            rename_account,
            delete_account,
            set_modal_open,
            import_profile,
            import_profile_text,
            select_profile,
            rename_profile,
            delete_profile,
            set_manual_password,
            apply_manual_proxy,
            import_alt_link,
            save_ssh_profile,
            delete_alt_profile,
            reset_ssh_host_key,
            pick_ssh_key_file,
            set_account_email,
            clear_account_data,
            skip_update_version,
            report_startup_error,
            import_cookie,
            apply_stored_cookie,
            remove_stored_cookie,
            export_session_file,
            preview_session_import,
            apply_session_import,
            cancel_session_import,
            pick_download_dir,
            pick_room_save_path,
            write_room_saved_file,
            set_download_dir,
            list_download_files,
            open_download_file,
            open_download_folder,
            delete_download_files,
            download_file_thumbnail,
            set_notification_settings,
            send_notification,
            set_theme,
            set_ui_language,
            set_sidebar_open,
            set_account_pinned,
            create_folder,
            rename_folder,
            delete_folder,
            set_folder_collapsed,
            move_folder,
            move_account_to_folder,
            create_project,
            rename_project,
            delete_project,
            set_project_collapsed,
            move_project,
            add_saved_chat,
            save_current_chat,
            update_saved_chat,
            delete_saved_chat,
            add_chat_tag,
            remove_chat_tag,
            set_chat_status,
            add_decision_note,
            update_decision_note,
            delete_decision_note,
            move_saved_chat,
            open_saved_chat,
            open_account_thread,
            start_new_side_chat,
            cancel_new_side_chat,
            restore_organize,
            set_auto_approve,
            trust_auto_approve,
            untrust_auto_approve,
            clear_auto_approve_log,
            complete_onboarding,
            mark_whats_new_seen,
            set_view_bounds,
            nav_action,
            broadcast_to_account,
            auto_invite_to_accounts,
            find_in_page,
            ping_profile,
            set_isolation,
            set_media_permission,
            revoke_media_permission,
            set_zoom,
            pick_conf_file,
            open_external,
            set_app_settings,
            set_lock_password,
            unlock_app,
            lock_now,
            note_activity,
            reset_app_data,
            check_update,
            install_update,
            open_leak_test,
            export_backup,
            import_backup,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Muse Deck")
        .run(|app, event| {
            // macOS: clicking the Dock icon while hidden to the
            // menu-bar tray must restore the window, not do
            // nothing (applicationShouldHandleReopen).
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                show_main_window(app);
            }
            // Every graceful exit path lands here: last window
            // closed, tray Quit (app.exit), OS shutdown. Stop the
            // wireproxy sidecar explicitly instead of relying on
            // destructors running during process teardown — an
            // orphaned sidecar locks wireproxy.exe and breaks the
            // next installer (v0.1.6 field bug). On Windows the
            // kill-on-close job object covers ungraceful exits.
            if matches!(
                event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                if let Some(state) = app.try_state::<AppState>() {
                    // Flush a deferred switch save (see
                    // schedule_state_save) before teardown.
                    {
                        let mut store = state.store.lock().unwrap();
                        let _ = store.save_state_best_effort();
                    }
                    if let Some(mut tunnel) = state.engine.lock().unwrap().take() {
                        tunnel.stop();
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounds_never_cover_chrome_or_leave_window() {
        // A rect measured against a taller viewport than the window
        // (the clipped-composer / dead-toolbar class of bug).
        let b = clamp_bounds(0.0, 0.0, 4000.0, 4000.0, 1280.0, 800.0);
        assert_eq!(b.x, 0.0);
        assert_eq!(b.y, TOPBAR_HEIGHT);
        assert_eq!(b.x + b.width, 1280.0);
        assert_eq!(b.y + b.height, 800.0 - STATUS_STRIP_HEIGHT);
        // A correct rect passes through unchanged.
        let b = clamp_bounds(244.0, 36.0, 1036.0, 742.0, 1280.0, 800.0);
        assert_eq!((b.x, b.y, b.width, b.height), (244.0, 36.0, 1036.0, 742.0));
        // Minimum window.
        let b = clamp_bounds(244.0, 36.0, 656.0, 542.0, 900.0, 600.0);
        assert_eq!(b.x + b.width, 900.0);
        assert_eq!(b.y + b.height, 600.0 - STATUS_STRIP_HEIGHT);
        // Narrow phone-like window, drawer closed: rail + page.
        let b = clamp_bounds(44.0, 36.0, 376.0, 695.0, 420.0, 753.0);
        assert_eq!((b.x, b.width), (44.0, 376.0));
        assert_eq!(b.y + b.height, 753.0 - STATUS_STRIP_HEIGHT);
    }

    #[test]
    fn bounds_survive_non_finite_input() {
        let b = clamp_bounds(f64::NAN, f64::INFINITY, f64::NAN, -1.0, 1280.0, 800.0);
        assert!(b.x.is_finite() && b.y.is_finite());
        assert!(b.width.is_finite() && b.height.is_finite());
        assert!(b.x >= 0.0 && b.y >= TOPBAR_HEIGHT);
    }

    #[test]
    fn account_page_url_excludes_auth_and_leak_pages() {
        assert!(is_account_page_url(
            &Url::parse("https://muse.ai/chat/1").unwrap()
        ));
        assert!(!is_account_page_url(
            &Url::parse("https://accounts.google.com/o/oauth2?code=secret").unwrap()
        ));
        assert!(!is_account_page_url(
            &Url::parse("http://127.0.0.1:1234/leak?directIp=1.2.3.4").unwrap()
        ));
    }

    #[test]
    fn new_side_chat_url_is_thread_new_never_home() {
        // Regression: "+ New side chat" navigated home, which
        // redirects to the main chat.
        assert_eq!(
            new_side_chat_url_for(HOME_URL),
            "https://muse.ai/thread/new"
        );
        assert_ne!(new_side_chat_url_for(HOME_URL), HOME_URL);
        // Smoke home override stays on its loopback origin,
        // same /thread/new shape, no query/fragment carried.
        assert_eq!(
            new_side_chat_url_for("http://127.0.0.1:8765/"),
            "http://127.0.0.1:8765/thread/new"
        );
        assert_eq!(
            new_side_chat_url_for("http://localhost:9000/?x=1#y"),
            "http://localhost:9000/thread/new"
        );
    }

    #[test]
    fn sign_in_url_detection_uses_path_segments() {
        assert!(looks_like_sign_in_url("https://muse.ai/login"));
        assert!(looks_like_sign_in_url("https://muse.ai/auth/callback?x=1"));
        assert!(looks_like_sign_in_url("https://muse.ai/sign-in/"));
        // Substring lookalikes must not flag a healthy session.
        assert!(!looks_like_sign_in_url("https://muse.ai/author/jane"));
        assert!(!looks_like_sign_in_url("https://muse.ai/login-help"));
        assert!(!looks_like_sign_in_url(
            "https://muse.ai/chat/1?next=/login"
        ));
        assert!(!looks_like_sign_in_url("not a url"));
    }

    #[test]
    fn damaged_loaded_state_is_repaired() {
        let mut state = store::State {
            lock_enabled: true,
            lock_hash: None,
            auto_lock_minutes: 7,
            zoom: f64::NAN,
            theme: "neon".into(),
            hotkey: "ctrl+alt+delete".into(),
            ui_language: Some("fr".into()),
            active_account_id: Some("ghost".into()),
            selected_profile_id: Some("ghost".into()),
            ..Default::default()
        };
        sanitize_loaded_state(&mut state);
        assert!(!state.lock_enabled);
        assert_eq!(state.auto_lock_minutes, 0);
        assert_eq!(state.zoom, 1.0);
        assert_eq!(state.theme, "auto");
        assert_eq!(state.hotkey, "ctrl+alt+v");
        assert!(state.ui_language.is_none());
        assert!(state.active_account_id.is_none());
        assert!(state.selected_profile_id.is_none());
    }

    #[test]
    fn profile_repair_canonicalizes_and_never_shares() {
        // Nil, braced/urn/simple/uppercase spellings of one UUID
        // all map to the same profile bytes: repair must give
        // every account a distinct canonical non-nil profile id,
        // keeping the first valid occurrence stable.
        let account = |id: &str, profile_id: &str| Account {
            id: id.into(),
            name: id.into(),
            profile_id: profile_id.into(),
            last_url: None,
            email: None,
            email_autofill: true,
            last_active_at: None,
            sleeping: false,
            pinned: false,
            auto_approve: autoapprove::AutoApproveConfig::default(),
            folder_id: None,
            weekly_used_pct: None,
            additional_millions: None,
        };
        let mut state = store::State {
            accounts: vec![
                account("a1", "11111111-1111-4111-8111-111111111111"),
                account("a2", "{11111111-1111-4111-8111-111111111111}"),
                account("a3", "00000000-0000-0000-0000-000000000000"),
                account("a4", "urn:uuid:22222222-2222-4222-8222-222222222222"),
                account("a5", "22222222222242228222222222222222"),
                account("a6", "not-a-uuid"),
            ],
            ..Default::default()
        };
        sanitize_loaded_state(&mut state);
        let profiles: Vec<String> = state
            .accounts
            .iter()
            .map(|a| a.profile_id.clone())
            .collect();
        // First occurrence stable, variant canonicalized.
        assert_eq!(profiles[0], "11111111-1111-4111-8111-111111111111");
        assert_eq!(profiles[3], "22222222-2222-4222-8222-222222222222");
        let unique: std::collections::HashSet<&String> = profiles.iter().collect();
        assert_eq!(unique.len(), profiles.len(), "{profiles:?}");
        for profile in &profiles {
            let parsed = uuid::Uuid::parse_str(profile).unwrap();
            assert!(!parsed.is_nil());
            assert_eq!(*profile, parsed.to_string(), "canonical form");
        }
        // Idempotent: a second repair (next launch, after the
        // startup persist) changes nothing.
        let before = profiles.clone();
        sanitize_loaded_state(&mut state);
        let after: Vec<String> = state
            .accounts
            .iter()
            .map(|a| a.profile_id.clone())
            .collect();
        assert_eq!(before, after);
    }

    #[test]
    fn room_notification_targets_are_bounded_and_evict_oldest() {
        let mut targets = std::collections::HashMap::new();
        for id in 1..=70_u64 {
            register_room_notification_target(&mut targets, id, format!("room-{id}"));
        }
        assert_eq!(targets.len(), 64);
        assert!(!targets.contains_key(&1), "oldest evicted");
        assert_eq!(targets.get(&70).map(String::as_str), Some("room-70"));
        // Re-registering the same id replaces, never grows.
        register_room_notification_target(&mut targets, 70, "room-x".into());
        assert_eq!(targets.len(), 64);
        assert_eq!(targets.get(&70).map(String::as_str), Some("room-x"));
    }

    #[test]
    fn tray_text_follows_ui_language() {
        assert_eq!(
            tray_labels("en"),
            [
                "Show Muse Deck",
                "Toggle VPN",
                "Lock now",
                "Quit fully (stop auto-approve)"
            ]
        );
        assert_eq!(
            tray_labels("id"),
            [
                "Tampilkan Muse Deck",
                "Nyalakan atau matikan VPN",
                "Kunci sekarang",
                "Keluar sepenuhnya (hentikan auto-approve)"
            ]
        );
        // Unknown/absent language falls back to English, like ui_lang.
        assert_eq!(tray_labels("fr"), tray_labels("en"));
        assert_eq!(
            tray_tooltip("id", true, Phase::Connected, "vpn", Some("1.2.3.4")),
            "Muse Deck — terkunci"
        );
        assert_eq!(
            tray_tooltip("id", false, Phase::Connected, "ssh", Some("1.2.3.4")),
            "Muse Deck — tunnel SSH tersambung (1.2.3.4)"
        );
        assert_eq!(
            tray_tooltip("en", false, Phase::Connected, "vpn", None),
            "Muse Deck — VPN connected"
        );
        assert_eq!(
            tray_tooltip("id", false, Phase::Off, "direct", None),
            "Muse Deck — langsung tanpa VPN"
        );
        assert_eq!(
            tray_tooltip("en", false, Phase::Failed, "vpn", None),
            "Muse Deck — route blocked (fail-closed)"
        );
    }

    #[test]
    fn close_hides_only_when_opted_in_and_tray_exists() {
        // Opt-in + tray: the keep-alive path.
        assert_eq!(close_action(true, true), CloseAction::HideToTray);
        // Toggle off quits even with a tray (default behaviour).
        assert_eq!(close_action(false, true), CloseAction::Quit);
        // Opted in but no tray (Linux without a host): quit,
        // never trap the user with an invisible app.
        assert_eq!(close_action(true, false), CloseAction::Quit);
        assert_eq!(close_action(false, false), CloseAction::Quit);
    }

    #[test]
    fn keep_alive_poke_only_when_hidden_and_gates_can_open() {
        // Hidden to tray / minimized, unlocked, route allowed.
        assert!(keep_alive_poke_due(false, false, false, true, true));
        assert!(keep_alive_poke_due(true, true, false, true, true));
        assert!(keep_alive_poke_due(false, true, false, true, true));
        // Visible window, active account: page interval wins.
        assert!(!keep_alive_poke_due(true, false, false, true, true));
        // Visible window, non-active hidden webview: poke.
        assert!(keep_alive_poke_due(true, false, false, true, false));
        // Locked or fail-closed blocked: a scan cannot click,
        // so poking would only burn battery.
        assert!(!keep_alive_poke_due(false, false, true, true, false));
        assert!(!keep_alive_poke_due(false, false, false, false, false));
        assert!(!keep_alive_poke_due(true, true, true, false, false));
    }

    #[test]
    fn keep_alive_targets_skip_sleeping_and_opted_out() {
        let accounts = [
            ("awake-on", false, true),
            ("sleeping-on", true, true),
            ("awake-off", false, false),
            ("sleeping-off", true, false),
        ];
        assert_eq!(keep_alive_targets(accounts), ["awake-on"]);
        assert!(keep_alive_targets([] as [(&str, bool, bool); 0]).is_empty());
    }

    #[test]
    fn tray_hide_notice_explains_keep_alive_cost_and_quit() {
        let (title, body) = tray_hide_notice("en");
        assert!(title.contains("still running"));
        assert!(body.contains("Auto-approve"));
        assert!(body.contains("Quit fully (stop auto-approve)"));
        // macOS/Linux restore via the tray menu's Show item,
        // not left-click: the notice must name it.
        assert!(body.contains("Show Muse Deck"));
        assert!(body.contains("RAM") && body.contains("battery"));
        let (title, body) = tray_hide_notice("id");
        assert!(title.contains("masih berjalan"));
        assert!(body.contains("Auto-approve"));
        assert!(body.contains("Keluar sepenuhnya"));
        assert!(body.contains("Tampilkan Muse Deck"));
        assert!(body.contains("RAM") && body.contains("baterai"));
        // Unknown language falls back to English, like ui_lang.
        assert_eq!(tray_hide_notice("fr"), tray_hide_notice("en"));
    }

    #[test]
    fn duplicate_config_hash_is_stable() {
        assert_eq!(
            config_hash("[Interface]\nA=1\n"),
            config_hash("[Interface]\r\nA=1\r\n")
        );
        assert_ne!(
            config_hash("[Interface]\nA=1"),
            config_hash("[Interface]\nA=2")
        );
    }
}
