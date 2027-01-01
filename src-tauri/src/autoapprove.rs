//! Per-account auto-approve for muse.ai approval cards.
//!
//! On by default for every account, in approve-ALL mode (owner
//! decision, DWYOR): every recognised approval card is clicked,
//! including send/post/upload, connector writes, delete and
//! other destructive actions, payment/checkout/order cards, and
//! Always allow when nothing narrower is offered. No trust list
//! is needed. The user can turn it off per account at any time
//! (account sheet); an opt-out stored after the one-time
//! ALL-default migration stays off, and a
//! backup import still forces it off until the user turns it on
//! again past the first-enable warning. The legacy trusted-only
//! path (site/category/chat trust + smart tier, money and
//! destructive cards gated, Always allow gated) remains only
//! for a stored config with `approve_all = false`; nothing in
//! the UI selects it any more.
//!
//! Trust decisions live here in Rust, never in the page: the init
//! script only detects cards and reports them over the same
//! intercepted-navigation signal channel as the radar
//! (`/__muse-deck-approve/…`, muse.ai hosts only, account bound
//! by the webview closure, zero IPC for account pages). The only
//! config pushed into the page is the on/off flag, so the script
//! stays silent while the feature is off; a page that forges the
//! flag or a card report gains nothing, because Rust re-checks
//! enabled/locked/route/sleeping and the click script it evals
//! back re-finds the exact card by fingerprint, re-verifies the
//! visible pair and the reported text (plus, in legacy mode
//! only, the checkout/destructive/rank guards) before clicking
//! Allow exactly once. Every confirmed click is logged.
//!
//! Detection is heuristic — muse.ai exposes no approval API.
//! Cards Muse marks as approval cards are recognised wherever
//! they sit (connector cards live inline in the transcript and
//! may label buttons with the action, e.g. Send / Don't send,
//! Pay / Cancel, Delete / Keep); a combined marked card (several
//! items under one root) approves its lowest-rank item first and
//! re-reports when its text changes. Unmarked pairs still need
//! explicit approval wording. A card that does not match the
//! pair/container/context rules is simply left for the user.

use serde::{Deserialize, Serialize};
use tauri::Url;

/// Path prefix the init script navigates to; intercepted in
/// `on_navigation` and never actually loaded.
pub const SIGNAL_PREFIX: &str = "/__muse-deck-approve/";

/// Trust-list caps per account and kind. Generous for real use,
/// small enough that a hand-edited state file cannot bloat the UI.
pub const TRUST_CAP: usize = 100;
/// Click-log cap across all accounts (oldest dropped).
pub const LOG_CAP: usize = 200;
/// Pending unknown cards kept per account.
pub const PENDING_CAP: usize = 20;
/// Card summary length kept for the decision. Covers the whole
/// marked card (4000 chars in the page finder) so wording past a
/// short prefix cannot hide from the native decision and loop
/// click-missed; the stored click log keeps a shorter summary.
pub const SUMMARY_CAP: usize = 4000;
/// Click-log summary length kept on disk.
pub const LOG_SUMMARY_CAP: usize = 600;
/// Largest signal query accepted, checked before decoding. A
/// full 4000-char summary percent-encodes to at most ~12 chars
/// per character (a 4-byte UTF-8 char, each byte `%XX`), so
/// 64 KiB provably fits every report the page script can send
/// while still bounding a forged navigation. The old 4096 cap
/// rejected exactly the long cards SUMMARY_CAP exists for.
/// Android's bridge JSON cap is the same number.
pub const SIGNAL_QUERY_CAP: usize = 65536;

/// The fixed action categories a card can be classified into,
/// derived from card text by `category_for`. Anything that does
/// not match a category is unknown and therefore untrusted unless
/// its site or chat is trusted. Order in `CATEGORY_RULES` is the
/// priority when several keywords appear: higher-risk
/// categories (send/post/upload/connector/device) outrank
/// download/open-site, so a mixed card never reads low-risk.
pub const CATEGORIES: &[&str] = &[
    "open-site",
    "send-email",
    "send-message",
    "post",
    "download",
    "upload",
    "connector",
    "connector-read",
    "device",
];

/// Keyword rules per category (English + Indonesian), matched on
/// word boundaries against the lowercased card text. Keep in sync
/// with `AutoApprove.kt` (Android) — a contract test compares the
/// keyword lists across Rust, Kotlin, and the page script.
const CATEGORY_RULES: &[(&str, &[&str])] = &[
    (
        "send-email",
        &[
            "send email",
            "send an email",
            "sending email",
            "send e-mail",
            "reply to email",
            "kirim email",
            "mengirim email",
            "balas email",
            "kirim surel",
            "mengirim surel",
            "balas surel",
        ],
    ),
    (
        "send-message",
        &[
            "send a message",
            "send message",
            "kirim pesan",
            "mengirim pesan",
            "whatsapp",
            "telegram",
            "sms",
            "direct message",
            "pesan langsung",
        ],
    ),
    (
        "post",
        &[
            "post",
            "publish",
            "posting",
            "publikasikan",
            "unggah postingan",
            "memposting",
        ],
    ),
    (
        "upload",
        &[
            "upload",
            "unggah",
            "mengunggah",
            "attach",
            "lampirkan",
            "lampiran",
        ],
    ),
    (
        "connector",
        &[
            "connector",
            "konektor",
            "integration",
            "integrasi",
            "mcp",
            "plugin",
        ],
    ),
    (
        "device",
        &["device", "perangkat", "phone", "ponsel", "telepon genggam"],
    ),
    (
        "download",
        &[
            "download",
            "unduh",
            "mengunduh",
            "save the file",
            "simpan file",
            "simpan berkas",
        ],
    ),
    (
        "open-site",
        &[
            "open",
            "visit",
            "browse",
            "buka",
            "membuka",
            "kunjungi",
            "website",
            "situs",
            "web page",
            "halaman web",
        ],
    ),
];

/// Words that make a card a money card. In legacy trusted-only
/// mode a card containing any of these (English or Indonesian)
/// is never auto-clicked, trusted or not; in approve-ALL mode
/// money cards are clicked like everything else (DWYOR). Keep in
/// sync with `AutoApprove.kt` and the page script's copy.
pub const CHECKOUT_KEYWORDS: &[&str] = &[
    // English
    "checkout",
    "buy",
    "buying",
    "purchase",
    "purchasing",
    "pay",
    "paying",
    "payment",
    "paid",
    "order",
    "ordering",
    "price",
    "pricing",
    "cart",
    "billing",
    "invoice",
    "refund",
    "subscribe",
    "subscription",
    "credit card",
    "debit card",
    "bank transfer",
    "charge",
    "charged",
    "top up",
    "total due",
    "amount due",
    // Indonesian
    "beli",
    "membeli",
    "pembelian",
    "bayar",
    "membayar",
    "pembayaran",
    "harga",
    "keranjang",
    "tagihan",
    "langganan",
    "pesan sekarang",
    "kasir",
    "transaksi",
    "transfer uang",
    "transfer dana",
    "kartu kredit",
    "kartu debit",
    "transfer funds",
    "donate",
    "donation",
    "donating",
    "withdraw",
    "withdrawal",
    "deposit",
    "send money",
    "wire transfer",
    "donasi",
    "sumbangan",
    "tarik tunai",
    "setor tunai",
    "kirim uang",
    "berlangganan",
    "berbayar",
];

/// Per-account auto-approve settings, stored on the account.
/// The default is ON in approve-ALL mode (owner decision,
/// DWYOR): a fresh account, and a state file written before this
/// feature, auto-approve every recognised card. Accounts stored
/// by a pre-ALL build carry `enabled = false` as that era's
/// default — never an opt-in, never an opt-out — so the first
/// load under this build migrates them ON once
/// (`all_default_migrated`, see `sanitized`); an opt-out made
/// after that migration is stored with the flag set and stays
/// off. An explicitly stored `enabled = true` expands to ALL
/// because a missing `approveAll` field also defaults to true.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AutoApproveConfig {
    pub enabled: bool,
    /// Approve-ALL mode: every recognised card clicks, including
    /// checkout/payment, destructive, unknown, and Always allow
    /// (rank 3). Serde-defaults to true so old state files (no
    /// field) expand to ALL; only an explicit stored false keeps
    /// the legacy trusted-only path.
    #[serde(default = "default_true")]
    pub approve_all: bool,
    /// Smart mode (legacy, no UI): low-risk cards (open a site,
    /// download) auto-approve without a trust entry. Only read
    /// on the legacy `approve_all = false` path.
    pub smart: bool,
    /// The first-enable warning was shown and accepted. Turning
    /// it on manually without it is refused by the command
    /// layer. (The default-on state never went through a manual
    /// enable, so this can be false while enabled.)
    pub warned: bool,
    /// One-time ALL-default migration marker. Absent in state
    /// written before the migration existed (field-level
    /// `default` = false, overriding the container default):
    /// the first `sanitized(false)` load then turns a stored
    /// `enabled = false` ON in ALL mode and sets this, so only
    /// an opt-out made after the migration stays off. Fresh
    /// accounts and backup imports are born with it set (the
    /// import is forced off and must never migrate ON).
    #[serde(default)]
    pub all_default_migrated: bool,
    pub trusted_sites: Vec<String>,
    pub trusted_categories: Vec<String>,
    pub trusted_chats: Vec<String>,
}

fn default_true() -> bool {
    true
}

impl Default for AutoApproveConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            approve_all: true,
            smart: false,
            warned: false,
            all_default_migrated: true,
            trusted_sites: Vec::new(),
            trusted_categories: Vec::new(),
            trusted_chats: Vec::new(),
        }
    }
}

impl AutoApproveConfig {
    /// Repair a loaded/imported config: valid entries only,
    /// deduplicated, capped. `force_off` is for backup import —
    /// a crafted backup must not switch clicking on; the trust
    /// lists survive (inert until the user enables + warns), and
    /// `approve_all` returns to the mode default (true), inert
    /// while off, so a manual re-enable is ALL again.
    ///
    /// A plain load (`force_off = false`) also runs the one-time
    /// ALL-default migration: a config stored before the marker
    /// existed whose `enabled` is false was written by a build
    /// where off was the default, so it turns ON in ALL mode —
    /// the copy has always promised ALL by default. An account
    /// already on keeps its stored mode (an explicit legacy
    /// `approve_all = false` is not widened). Either way the
    /// marker is set, so an opt-out from now on is stored with
    /// it and never migrates back on. Backup import sets the
    /// marker too: imported off is a decision for this machine,
    /// not a pre-migration default.
    pub fn sanitized(mut self, force_off: bool) -> Self {
        if force_off {
            self.enabled = false;
            self.smart = false;
            self.warned = false;
            self.approve_all = true;
        } else if !self.all_default_migrated && !self.enabled && !self.warned {
            self.enabled = true;
            self.approve_all = true;
            self.smart = false;
        }
        self.all_default_migrated = true;
        self.trusted_sites = sanitize_list(self.trusted_sites, sanitize_site);
        self.trusted_categories = sanitize_list(self.trusted_categories, |raw| {
            let value = raw.trim().to_ascii_lowercase();
            CATEGORIES.contains(&value.as_str()).then_some(value)
        });
        self.trusted_chats = sanitize_list(self.trusted_chats, sanitize_chat);
        self
    }

    pub fn trust_list_mut(&mut self, kind: &str) -> Option<&mut Vec<String>> {
        match kind {
            "site" => Some(&mut self.trusted_sites),
            "category" => Some(&mut self.trusted_categories),
            "chat" => Some(&mut self.trusted_chats),
            _ => None,
        }
    }
}

fn sanitize_list(raw: Vec<String>, clean: impl Fn(&str) -> Option<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for entry in raw {
        if let Some(value) = clean(&entry) {
            if !out.contains(&value) {
                out.push(value);
            }
        }
        if out.len() >= TRUST_CAP {
            break;
        }
    }
    out
}

/// A trustable site: a bare lowercase host name with a dotted
/// suffix, no scheme/port/path, never muse.ai itself (trusting
/// Muse's own host would trust every card that mentions it).
pub fn sanitize_site(raw: &str) -> Option<String> {
    let host = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host.len() > 253 || !host.contains('.') {
        return None;
    }
    if host == "muse.ai" || host.ends_with(".muse.ai") {
        return None;
    }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 {
        return None;
    }
    for label in &labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return None;
        }
    }
    // The last label must look like a TLD, not a file extension or
    // a version number the card happened to mention.
    let tld = labels[labels.len() - 1];
    if tld.len() < 2
        || !tld.chars().all(|c| c.is_ascii_alphabetic())
        || matches!(
            tld,
            "png"
                | "jpg"
                | "jpeg"
                | "gif"
                | "webp"
                | "svg"
                | "pdf"
                | "txt"
                | "md"
                | "zip"
                | "mp4"
                | "mp3"
                | "json"
                | "html"
        )
    {
        return None;
    }
    Some(host)
}

/// A trustable chat: the muse.ai path of one chat (e.g.
/// `/chat/abc123`). The bare home path is refused — trusting it
/// would trust every card shown on the home page.
pub fn sanitize_chat(raw: &str) -> Option<String> {
    let path = raw.trim();
    if path.len() < 2 || path.len() > 200 || !path.starts_with('/') {
        return None;
    }
    if path
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '?' || c == '#')
    {
        return None;
    }
    Some(path.to_string())
}

/// Validate one trust value for its kind. Returns the cleaned
/// value to store, or None when it must be refused.
pub fn sanitize_trust_value(kind: &str, raw: &str) -> Option<String> {
    match kind {
        "site" => sanitize_site(raw),
        "category" => {
            let value = raw.trim().to_ascii_lowercase();
            CATEGORIES.contains(&value.as_str()).then_some(value)
        }
        "chat" => sanitize_chat(raw),
        _ => None,
    }
}

/// One approval card as reported by the page script. `site` is
/// the first site the card names (may be empty); `chat` is filled
/// in by Rust from the webview's own URL, never trusted from the
/// page. `summary` is the card text (truncated); category and
/// checkout verdicts are re-derived from it here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardReport {
    pub fingerprint: String,
    #[serde(default)]
    pub site: String,
    #[serde(default)]
    pub summary: String,
    /// Button rank from the finder: 0 Allow once, 1 Allow,
    /// 2 action label, 3 Always allow (standing grant),
    /// 4 navigation-ish action (View/Read/Open/Check) ranked
    /// below Always allow. Default 3 when a report omits it.
    #[serde(default = "default_rank")]
    pub rank: u8,
    /// Page generation at report time: bumped on opt-out /
    /// lock / stop, so a click queued before the bump refuses
    /// when it lands after it. Legacy reports omit it (0).
    #[serde(default)]
    pub generation: u64,
}

/// Content part of a fingerprint (before the instance id):
/// native clicked state keys on this, so a recreated identical
/// card shares the clicked entry until it expires.
pub fn content_key(fingerprint: &str) -> &str {
    fingerprint.split('-').next().unwrap_or(fingerprint)
}

/// How long a clicked card blocks an identical repeat, page
/// and native alike. Long enough that a re-rendered card is
/// not double-clicked, short enough that the next identical
/// item is eventually clickable.
pub const CLICKED_TTL: std::time::Duration = std::time::Duration::from_secs(60);

fn default_rank() -> u8 {
    3
}

impl CardReport {
    /// Clean a page-reported card: bounded, control-free summary;
    /// a site that does not sanitize or does not actually appear
    /// in the card text is dropped (a forged report cannot claim
    /// a trusted site the card never named).
    pub fn sanitized(mut self) -> Option<Self> {
        if self.fingerprint.is_empty()
            || self.fingerprint.len() > 32
            || !self
                .fingerprint
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return None;
        }
        self.summary = self
            .summary
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(SUMMARY_CAP)
            .collect();
        if self.summary.is_empty() {
            return None;
        }
        self.site = sanitize_site(&self.site)
            .filter(|site| self.summary.to_ascii_lowercase().contains(site.as_str()))
            .unwrap_or_default();
        Some(self)
    }

    pub fn category(&self) -> Option<&'static str> {
        category_for(&self.summary, !self.site.is_empty())
    }

    pub fn is_checkout(&self) -> bool {
        is_checkout_text(&self.summary)
    }
}

/// Read-only connector actions (check a calendar, read email,
/// list issues) are the low-risk connector tier: smart mode may
/// auto-approve them, while connector writes still need trust.
/// A card only counts as read when it names a service/connector
/// and a read verb, and no write verb anywhere — "read and
/// reply", "mark as read", and "send email via Gmail" are
/// writes. Keep in sync with `AutoApprove.kt`.
const READ_VERBS: &[&str] = &[
    "read",
    "search",
    "list",
    "view",
    "check",
    "fetch",
    "show",
    "see",
    "look up",
    "find",
    "baca",
    "membaca",
    "cari",
    "mencari",
    "lihat",
    "melihat",
    "cek",
    "periksa",
    "memeriksa",
    "tampilkan",
    "menampilkan",
];
const WRITE_VERBS: &[&str] = &[
    "send",
    "post",
    "publish",
    "upload",
    "share",
    "create",
    "update",
    "edit",
    "delete",
    "remove",
    "reply",
    "comment",
    "invite",
    "add",
    "move",
    "rename",
    "archive",
    "mark",
    "star",
    "follow",
    "join",
    "connect",
    "grant",
    "authorize",
    "save",
    "write",
    "compose",
    "download",
    "kirim",
    "mengirim",
    "posting",
    "memposting",
    "unggah",
    "mengunggah",
    "bagikan",
    "membagikan",
    "buat",
    "membuat",
    "ubah",
    "mengubah",
    "hapus",
    "menghapus",
    "balas",
    "membalas",
    "komentar",
    "undang",
    "mengundang",
    "tambah",
    "menambah",
    "pindah",
    "memindahkan",
    "simpan",
    "menyimpan",
    "tulis",
    "menulis",
    "hubungkan",
    "menghubungkan",
    "ikuti",
    "mengikuti",
    "gabung",
    "bergabung",
    "tandai",
    "menandai",
    "arsipkan",
    "mengarsipkan",
    "unduh",
    "mengunduh",
    "sending",
    "uploading",
    "sharing",
    "creating",
    "updating",
    "editing",
    "replying",
    "commenting",
    "inviting",
    "adding",
    "moving",
    "renaming",
    "archiving",
    "marking",
    "following",
    "joining",
    "connecting",
    "granting",
    "authorizing",
    "saving",
    "writing",
    "composing",
    "downloading",
    "book",
    "booking",
    "schedule",
    "scheduling",
    "forward",
    "forwarding",
    "merge",
    "merging",
    "enable",
    "enabling",
    "change",
    "changing",
    "cancel",
    "canceling",
    "cancelling",
    "transfer",
    "transferring",
    "run",
    "running",
    "execute",
    "executing",
    "charge",
    "charging",
    "authorize access",
    "grant access",
    "jadwalkan",
    "menjadwalkan",
    "teruskan",
    "meneruskan",
    "gabungkan",
    "mengaktifkan",
    "aktifkan",
    "batalkan",
    "membatalkan",
    "jalankan",
    "menjalankan",
    "eksekusi",
    "mengakses akun",
    "accept",
    "accepting",
    "close",
    "closing",
    "label",
    "labeling",
    "organise",
    "organising",
    "organize",
    "organizing",
    "submit",
    "submitting",
    "install",
    "installing",
    "respond",
    "responding",
    "react",
    "reacting",
    "pin",
    "pinning",
    "unpin",
    "mute",
    "muting",
    "unmute",
    "block",
    "blocking",
    "unblock",
    "report",
    "reporting",
    "vote",
    "voting",
    "assign",
    "assigning",
    "rsvp",
    "terima",
    "menerima",
    "tutup",
    "menutup",
    "rapikan",
    "merapikan",
    "ajukan",
    "mengajukan",
    "pasang",
    "memasang",
    "beri label",
    "keluarkan",
    "blokir",
    "memblokir",
    "laporkan",
    "melaporkan",
    "tetapkan",
    "menetapkan",
    "disable",
    "disabling",
    "export",
    "exporting",
    "unsubscribe",
    "unfollow",
    "sign in",
    "log in",
    "login",
    "modify",
    "modifying",
    "reserve",
    "reserving",
    "clear",
    "kirimkan",
    "tambahkan",
    "perbarui",
    "memperbarui",
    "matikan",
    "ganti",
    "mengganti",
];
const SERVICE_NOUNS: &[&str] = &[
    "connector",
    "konektor",
    "integration",
    "integrasi",
    "mcp",
    "plugin",
    "gmail",
    "outlook",
    "email",
    "e-mail",
    "surel",
    "calendar",
    "kalender",
    "drive",
    "docs",
    "sheets",
    "github",
    "gitlab",
    "notion",
    "slack",
    "discord",
    "whatsapp",
    "telegram",
    "threads",
    "instagram",
    "facebook",
    "spotify",
    "youtube",
    "maps",
    "contacts",
    "kontak",
];

fn is_connector_read(lower: &str) -> bool {
    READ_VERBS.iter().any(|v| contains_word(lower, v))
        && SERVICE_NOUNS.iter().any(|n| contains_word(lower, n))
        && !WRITE_VERBS.iter().any(|v| contains_word(lower, v))
}

/// Derive the fixed action category from card text. A card that
/// names a site but matches no keyword is "open-site" (the
/// common "Allow Muse to open example.com?" shape). No match at
/// all = unknown = untrusted by category.
pub fn category_for(text: &str, names_site: bool) -> Option<&'static str> {
    let lower = text.to_ascii_lowercase();
    if is_connector_read(&lower) {
        return Some("connector-read");
    }
    for (category, keywords) in CATEGORY_RULES {
        if keywords.iter().any(|kw| contains_word(&lower, kw)) {
            return Some(category);
        }
    }
    // A service/connector card with no narrower category is a
    // connector card (trusted-connector covers it), never a
    // plain open-site card. Opening a service with no write
    // verb is read-tier.
    if SERVICE_NOUNS.iter().any(|n| contains_word(&lower, n)) {
        if ["open", "buka", "membuka"]
            .iter()
            .any(|v| contains_word(&lower, v))
            && !WRITE_VERBS.iter().any(|v| contains_word(&lower, v))
        {
            return Some("connector-read");
        }
        return Some("connector");
    }
    if names_site && !WRITE_VERBS.iter().any(|v| contains_word(&lower, v)) {
        return Some("open-site");
    }
    None
}

/// Money-card guard: checkout/purchase/payment/order/price
/// wording in English or Indonesian, or a currency amount.
/// Legacy path only: checked before trust, so a trusted
/// site/category/chat can never auto-click a money card there.
/// Approve-ALL clicks money cards deliberately (DWYOR).
pub fn is_checkout_text(text: &str) -> bool {
    // Phrases that contain a keyword without meaning money.
    let lower = text
        .to_ascii_lowercase()
        .replace("in order to", " ")
        .replace("pay attention", " ");
    if CHECKOUT_KEYWORDS.iter().any(|kw| contains_word(&lower, kw)) {
        return true;
    }
    has_currency_amount(&lower)
}

/// `Rp 50.000`, `$12`, `USD 9`, `50 ribu`, `2 juta`, `10 dollars`.
fn has_currency_amount(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    for marker in ["rp", "idr", "usd", "eur", "sgd", "$", "€", "£"] {
        let mut from = 0;
        while let Some(pos) = lower[from..].find(marker) {
            let start = from + pos;
            let before_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
            let rest = lower[start + marker.len()..].trim_start();
            if before_ok && rest.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                return true;
            }
            from = start + marker.len();
        }
    }
    for unit in ["ribu", "juta", "dollar", "dollars", "dolar"] {
        let mut from = 0;
        while let Some(pos) = lower[from..].find(unit) {
            let start = from + pos;
            let before = lower[..start].trim_end();
            if before.chars().last().is_some_and(|c| c.is_ascii_digit())
                && contains_word(lower, unit)
            {
                return true;
            }
            from = start + unit.len();
        }
    }
    false
}

/// Word-boundary substring check on already-lowercased text.
/// Boundaries are non-alphanumeric, so "buyer" does not match
/// "buy" and "harga" does not match inside a longer word.
fn contains_word(lower: &str, needle: &str) -> bool {
    let bytes = lower.as_bytes();
    let mut from = 0;
    while let Some(pos) = lower[from..].find(needle) {
        let start = from + pos;
        let end = start + needle.len();
        let before_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
        let after_ok = end >= bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if before_ok && after_ok {
            return true;
        }
        from = start + 1;
    }
    false
}

/// Destructive/irreversible keywords: gate on the legacy path
/// even when trusted or smart; clicked in approve-ALL mode.
/// EN + ID, word-boundary matched like checkout.
pub fn is_destructive_text(text: &str) -> bool {
    const WORDS: &[&str] = &[
        "delete",
        "deleting",
        "remove all",
        "erase",
        "remove permanently",
        "destroy",
        "format",
        "uninstall",
        "revoke",
        "wipe",
        "drop table",
        "terminate",
        "disconnect",
        "unlink",
        "password",
        "credential",
        "secret key",
        "api key",
        "hapus",
        "hapus permanen",
        "menghapus",
        "hapus semua",
        "cabut akses",
        "putuskan koneksi",
        "hapus akun",
        "kata sandi",
        "kredensial",
        "kunci rahasia",
        "remove",
        "removing",
        "kick",
        "ban",
        "purge",
        "clear all",
        "empty trash",
        "keluarkan",
        "blokir",
        "memblokir",
    ];
    let lower = text.to_lowercase();
    WORDS.iter().any(|w| contains_word(&lower, w))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchedBy {
    Site,
    Category,
    Chat,
    Smart,
    /// Approve-ALL mode: clicked because everything is approved.
    All,
}

impl MatchedBy {
    pub fn as_str(&self) -> &'static str {
        match self {
            MatchedBy::Site => "site",
            MatchedBy::Category => "category",
            MatchedBy::Chat => "chat",
            MatchedBy::Smart => "smart",
            MatchedBy::All => "all",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// Click Allow once (approve-ALL, or legacy trusted/smart).
    Click(MatchedBy),
    /// Legacy mode and not trusted (or a gated money/destructive/
    /// Always-allow card): leave it and surface it in the inbox.
    Pending { checkout: bool },
    /// Feature off, or a gate (locked / route blocked / sleeping
    /// / unknown account) is closed: do nothing at all.
    Ignore,
}

/// The whole trust decision, pure and unit-tested. `gates_open`
/// is computed by the caller from live app state (account awake,
/// app unlocked, route traffic allowed).
pub fn decide(
    config: &AutoApproveConfig,
    gates_open: bool,
    card: &CardReport,
    chat_path: &str,
) -> Decision {
    if !config.enabled || !gates_open {
        return Decision::Ignore;
    }
    // Approve-ALL (the default, DWYOR): every recognised card
    // clicks — checkout/payment, destructive, Always allow
    // (rank 3), unknown category, untrusted site/chat alike.
    // The gates above (off / locked / sleeping / route blocked)
    // are the only stops.
    if config.approve_all {
        return Decision::Click(MatchedBy::All);
    }
    // Legacy trusted-only path (explicit approve_all = false).
    if card.is_checkout() || is_destructive_text(&card.summary) {
        return Decision::Pending {
            checkout: card.is_checkout(),
        };
    }
    // Legacy: Always allow (rank 3 exactly) is a standing
    // grant, never auto-clicked smart or trusted. It waits in
    // the inbox. Rank 4 is a navigation-ish action label
    // (View/Read/Open/Check) ranked below Always allow so it
    // cannot steal the click; it is not a standing grant.
    if card.rank == 3 {
        return Decision::Pending { checkout: false };
    }
    // Site trust was granted from an open-site/download card; it
    // must not silently cover send/post/upload to that site.
    if !card.site.is_empty()
        && config.trusted_sites.contains(&card.site)
        && matches!(card.category(), Some("open-site") | Some("download"))
    {
        return Decision::Click(MatchedBy::Site);
    }
    if let Some(category) = card.category() {
        // Trusting "connector" (the older, broader entry) also
        // covers the read tier; trusting "connector-read" never
        // covers connector writes.
        if config.trusted_categories.iter().any(|trusted| {
            trusted == category || (category == "connector-read" && trusted == "connector")
        }) {
            return Decision::Click(MatchedBy::Category);
        }
    }
    if !chat_path.is_empty()
        && config
            .trusted_chats
            .iter()
            .any(|trusted| trusted == chat_path)
    {
        return Decision::Click(MatchedBy::Chat);
    }
    // Smart tier: only plainly low-risk categories auto-approve,
    // and only with no write verb anywhere in the summary (an
    // "open site" card that also creates/sends/runs is a write).
    // Download itself is the one allowed write verb.
    let summary_lower = card.summary.to_ascii_lowercase();
    let smart_write_veto = WRITE_VERBS
        .iter()
        .filter(|v| !matches!(**v, "download" | "downloading" | "unduh" | "mengunduh"))
        .any(|v| contains_word(&summary_lower, v))
        // "Download and open it" runs what it fetched: opening is
        // only low-risk for open-site/connector-read cards.
        || (card.category() == Some("download")
            && ["open", "buka", "membuka"]
                .iter()
                .any(|v| contains_word(&summary_lower, v)));
    if config.smart
        && !smart_write_veto
        && matches!(
            card.category(),
            Some("open-site") | Some("download") | Some("connector-read")
        )
    {
        return Decision::Click(MatchedBy::Smart);
    }
    Decision::Pending { checkout: false }
}

/// An unknown (or money) card waiting in the decision inbox.
/// Memory only: after a restart the page re-reports cards that
/// are still on screen.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingCard {
    pub account_id: String,
    pub fingerprint: String,
    pub site: String,
    pub category: Option<String>,
    pub chat: String,
    pub summary: String,
    pub checkout: bool,
    /// Destructive wording (legacy pending card; no trust offer).
    pub destructive: bool,
    pub rank: u8,
    pub first_seen: u64,
    /// Generation the card was reported under (click token).
    #[serde(skip)]
    pub generation: u64,
}

/// One auto-click, recorded after the page confirms the click.
/// Stored locally, capped at `LOG_CAP`, viewable and clearable
/// in the account sheet.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub ts: u64,
    pub account_id: String,
    #[serde(default)]
    pub site: String,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub chat: String,
    #[serde(default)]
    pub summary: String,
    /// "site" | "category" | "chat" | "smart" | "all"
    #[serde(default)]
    pub matched_by: String,
}

impl LogEntry {
    pub fn sanitized(mut self) -> Option<Self> {
        if self.account_id.is_empty() || self.account_id.len() > 128 {
            return None;
        }
        self.site = sanitize_site(&self.site).unwrap_or_default();
        self.category = self.category.filter(|c| CATEGORIES.contains(&c.as_str()));
        self.chat = sanitize_chat(&self.chat).unwrap_or_default();
        self.summary = self
            .summary
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect::<String>()
            .chars()
            .take(LOG_SUMMARY_CAP)
            .collect();
        if !matches!(
            self.matched_by.as_str(),
            "site" | "category" | "chat" | "smart" | "all"
        ) {
            self.matched_by = String::new();
        }
        Some(self)
    }
}

/// Append to the click log, dropping the oldest beyond the cap.
pub fn push_log(log: &mut Vec<LogEntry>, entry: LogEntry) {
    log.push(entry);
    if log.len() > LOG_CAP {
        let excess = log.len() - LOG_CAP;
        log.drain(..excess);
    }
}

pub fn sanitize_log(raw: Vec<LogEntry>) -> Vec<LogEntry> {
    let mut out: Vec<LogEntry> = raw.into_iter().filter_map(LogEntry::sanitized).collect();
    if out.len() > LOG_CAP {
        let excess = out.len() - LOG_CAP;
        out.drain(..excess);
    }
    out
}

/// One signal from the page script.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Signal {
    Card(CardReport),
    Clicked(String),
    ClickMissed(String),
    Gone(String),
}

pub fn is_signal(url: &Url) -> bool {
    url.path().starts_with(SIGNAL_PREFIX)
}

/// Parse `/__muse-deck-approve/<kind>?d=<percent-encoded JSON>`.
/// Exact kinds only; the payload is size-bounded before decoding.
pub fn parse_signal(url: &Url) -> Option<Signal> {
    let kind = url.path().strip_prefix(SIGNAL_PREFIX)?;
    if !matches!(kind, "card" | "clicked" | "click-missed" | "gone") {
        return None;
    }
    let query = url.query()?;
    if query.len() > SIGNAL_QUERY_CAP {
        return None;
    }
    let encoded = query.split('&').find_map(|pair| pair.strip_prefix("d="))?;
    let decoded = percent_decode(encoded)?;
    if kind == "card" {
        let card: CardReport = serde_json::from_str(&decoded).ok()?;
        card.sanitized().map(Signal::Card)
    } else {
        #[derive(Deserialize)]
        struct FingerprintOnly {
            fingerprint: String,
        }
        let parsed: FingerprintOnly = serde_json::from_str(&decoded).ok()?;
        let fp = parsed.fingerprint;
        if fp.is_empty()
            || fp.len() > 32
            || !fp.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return None;
        }
        Some(match kind {
            "clicked" => Signal::Clicked(fp),
            "click-missed" => Signal::ClickMissed(fp),
            _ => Signal::Gone(fp),
        })
    }
}

fn percent_decode(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                let hex = raw.get(i + 1..i + 3)?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 3;
            }
            // No '+'-as-space: the page encodes with
            // encodeURIComponent, where a literal '+' stays '+'
            // and a space is %20.
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// Shared page-side card finder. The same core runs on desktop
/// (transport = intercepted navigation) and Android (transport =
/// the per-account JS bridge); only the `send` function and the
/// baked seed differ. A contract test compares the core across
/// this file and `AutoApprove.kt`.
///
/// Rules that keep a fake card in chat history from being
/// clicked: real visible enabled buttons, an Allow + Deny pair
/// inside one bounded container with approval wording, never
/// inside a `role="log"` transcript, never the page body.
const PAGE_CORE: &str = r#"
  var ALLOW_ONCE = /^(allow once|approve once|allow this time|izinkan sekali|setujui sekali|izinkan satu kali)\b/;
  var ALLOW = /^(allow|approve|accept|izinkan|setujui|terima)\b/;
  var ALLOW_ALWAYS = /^(always allow|always approve|allow always|approve always|allow for all chats|selalu izinkan|selalu setujui|izinkan selalu)\b/;
  var ACTION_ALLOW = /^(send|post|publish|share|reply|comment|create|update|edit|add|invite|join|follow|connect|grant|authorize|read|search|check|view|list|fetch|find|open|download|delete|remove|pay|buy|checkout|confirm|proceed|yes|run|execute|upload|transfer|subscribe|order|book|schedule|kirim|posting|publikasikan|bagikan|balas|komentar|buat|ubah|tambah|undang|gabung|ikuti|hubungkan|baca|cari|cek|lihat|tampilkan|buka|unduh|periksa|hapus|bayar|beli|konfirmasi|lanjut|ya|jalankan|unggah|berlangganan|pesan)\b/;
  var NAV_ACTION = /^(view|read|open|check|see|show|buka|lihat|baca|cek|periksa|tampilkan)\b/;
  var DENY = /^(deny|reject|decline|cancel|not now|skip|dismiss|no|don't|do not|keep|tolak|batalkan|batal|lewati|nanti saja|tidak|jangan|pertahankan)\b/;
  var CONTEXT = /(allow|approve|permission|izinkan|setujui|persetujuan|izin|unggah|upload)/;
  var STRONG_CONTEXT = /(needs? (your )?approval|approval required|waiting for (your )?approval|permission|membutuhkan persetujuan|perlu persetujuan|menunggu persetujuan|meminta izin|izin untuk)/;
  var MARKER = '[data-testid="hatch-inline-approval-card"]';
  var CHECKOUT = /(^|[^a-z0-9])(checkout|buy|buying|purchase|purchasing|pay|paying|payment|paid|order|ordering|price|pricing|cart|billing|invoice|refund|subscribe|subscription|credit card|debit card|bank transfer|charge|charged|top up|total due|amount due|beli|membeli|pembelian|bayar|membayar|pembayaran|harga|keranjang|tagihan|langganan|pesan sekarang|kasir|transaksi|transfer uang|transfer dana|kartu kredit|kartu debit|transfer funds|donate|donation|donating|withdraw|withdrawal|deposit|send money|wire transfer|donasi|sumbangan|tarik tunai|setor tunai|kirim uang|berlangganan|berbayar)([^a-z0-9]|$)/;
  var CURRENCY = /(^|[^a-z0-9])(rp|idr|usd|eur|sgd|\$|€|£)\s?[0-9]|[0-9]\s?(ribu|juta|dollars?|dolar)([^a-z0-9]|$)/;

  // Per-scan memo: one findCards() pass must not pay
  // getComputedStyle / innerText / querySelectorAll repeatedly
  // for the same element (a combined card re-checked every
  // button in its root; sibling candidates re-walked the same
  // ancestors). The memo lives for exactly one synchronous
  // pass -- the DOM cannot change under it -- and is dropped
  // afterwards, so the next scan always sees fresh
  // labels/visibility. Null outside findCards (no caching).
  var scanMemo = null;

  function visible(el) {
    if (scanMemo && scanMemo.visible.has(el)) {
      return scanMemo.visible.get(el);
    }
    var result = visibleNow(el);
    if (scanMemo) scanMemo.visible.set(el, result);
    return result;
  }

  function styleOf(el) {
    if (scanMemo && scanMemo.style && scanMemo.style.has(el)) {
      return scanMemo.style.get(el);
    }
    var style = getComputedStyle(el);
    if (scanMemo && scanMemo.style) scanMemo.style.set(el, style);
    return style;
  }

  function visibleNow(el) {
    if (!el || el.disabled) return false;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return false;
    if (!el.getClientRects || !el.getClientRects().length) return false;
    var rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    // No viewport-intersection gate: scroll position is not
    // consent state. A card below the fold, scrolled past, or
    // in a background account page is still the live approval
    // the user turned auto-approve on for -- requiring it on
    // screen stalled standby agents until someone scrolled to
    // the card. The fake-card guards are the marker, the
    // Allow+Deny pair, and the prose context, not the fold.
    // The button's own computed style already resolves
    // visibility/pointer-events overrides, so an ancestor
    // with pointer-events none or visibility hidden must not
    // veto a button that re-enables itself.
    var style = styleOf(el);
    if (style.display === 'none' || style.visibility === 'hidden' ||
        Number(style.opacity) === 0 ||
        style.pointerEvents === 'none') return false;
    // Ancestors can still hide or disable what the element
    // claims: display none and opacity 0 cannot be overridden
    // by the child, and neither can aria-hidden or inert --
    // a card in an aria-hidden collapsed panel or an inert
    // background (modal open) is not reachable by the user,
    // so auto-approve must not click it either. A descendant
    // aria-hidden=false does not re-show the subtree.
    // Overflow clipping alone is scroll position, not hiding:
    // a below-fold card in a large or scrollable clip still
    // clicks. Only a collapsed non-scrollable clip vetoes
    // (see collapsedClip).
    var node = el;
    while (node) {
      if (node.inert === true) return false;
      if (node.getAttribute) {
        var ariaHidden = node.getAttribute('aria-hidden');
        if (ariaHidden === 'true' || ariaHidden === true) return false;
        var inertAttr = node.getAttribute('inert');
        if (inertAttr !== null && inertAttr !== undefined &&
            inertAttr !== false) return false;
      }
      if (node !== el) {
        var ancestor = styleOf(node);
        if (ancestor.display === 'none' ||
            Number(ancestor.opacity) === 0) return false;
        if (collapsedClip(node, ancestor, rect)) return false;
      }
      if (node === document.body) break;
      node = node.parentElement;
    }
    return true;
  }

  // A collapsed panel clips with overflow hidden/clip and a
  // box smaller than the button itself (height 0, max-height
  // 0, 0fr row): the button cannot fit, let alone be read or
  // clicked. A scrollable clip (auto/scroll) or a clip box at
  // least the button's size is a scroller the card sits below
  // the fold of, which stays clickable per the rule above.
  function collapsedClip(node, style, rect) {
    function clips(axis) {
      var value = style[axis];
      if (value === undefined || value === '') value = style.overflow;
      return value === 'hidden' || value === 'clip';
    }
    var clipX = clips('overflowX');
    var clipY = clips('overflowY');
    if (!clipX && !clipY) return false;
    if (!node.getBoundingClientRect) return false;
    var box = node.getBoundingClientRect();
    if (!box) return false;
    if (clipY && typeof box.height === 'number' &&
        box.height < rect.height &&
        typeof box.top === 'number' && typeof box.bottom === 'number' &&
        typeof rect.top === 'number' && typeof rect.bottom === 'number' &&
        (rect.top < box.top || rect.bottom > box.bottom)) return true;
    if (clipX && typeof box.width === 'number' &&
        box.width < rect.width &&
        typeof box.left === 'number' && typeof box.right === 'number' &&
        typeof rect.left === 'number' && typeof rect.right === 'number' &&
        (rect.left < box.left || rect.right > box.right)) return true;
    return false;
  }

  // Clicked state with expiry, keyed by full fingerprint
  // (content + instance) and by content alone. A recreated
  // identical card (new element, new instance) inside the
  // window is the same card re-rendered, not a new approval:
  // the content entry blocks a quick double-click. After the
  // window, the next identical item is clickable again, and
  // an in-place reused container (same instance, never gone)
  // unsticks instead of stalling forever.
  var CLICKED_TTL_MS = 60000;
  function contentKey(fingerprint) {
    return 'c:' + String(fingerprint).split('-')[0];
  }
  function clickedFresh(map, fingerprint, now) {
    var entries = [map[fingerprint], map[contentKey(fingerprint)]];
    for (var i = 0; i < entries.length; i++) {
      var at = entries[i];
      if (at === true) return true;
      if (typeof at === 'number' && now - at < CLICKED_TTL_MS) {
        return true;
      }
    }
    return false;
  }
  function markClicked(map, fingerprint, now) {
    map[fingerprint] = now;
    map[contentKey(fingerprint)] = now;
  }
  function clearClicked(map, fingerprint) {
    delete map[fingerprint];
    delete map[contentKey(fingerprint)];
  }

  function label(el) {
    if (scanMemo && scanMemo.label.has(el)) return scanMemo.label.get(el);
    var raw = el.innerText || el.textContent ||
      (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || '';
    var result = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (scanMemo) scanMemo.label.set(el, result);
    return result;
  }

  // textContent only (no layout): the cheap pre-filter for
  // transcript buttons, where an innerText read per button
  // was the freeze. Only trio-rank survivors pay label().
  function cheapLabel(el) {
    var raw = el.textContent ||
      (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || '';
    return raw.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function buttonsIn(node) {
    if (scanMemo && scanMemo.buttons.has(node)) {
      return scanMemo.buttons.get(node);
    }
    var result = node.querySelectorAll('button, [role="button"]');
    if (scanMemo) scanMemo.buttons.set(node, result);
    return result;
  }

  function textOf(node) {
    if (scanMemo && scanMemo.text.has(node)) return scanMemo.text.get(node);
    var result = normalize(node.innerText || node.textContent || '');
    if (scanMemo) scanMemo.text.set(node, result);
    return result;
  }

  function normalize(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function isCheckout(text) {
    var lower = (' ' + text.toLowerCase() + ' ')
      .replace(/in order to/g, ' ')
      .replace(/pay attention/g, ' ');
    return CHECKOUT.test(lower) || CURRENCY.test(lower);
  }

  function fingerprint(text) {
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    // Mask only clock times. Every other number is meaning,
    // short or long: a combined card going from 3 items to 2,
    // or a repeat card for order 123457 after order 123456,
    // must not share the clicked fingerprint and stall forever.
    var s = text.toLowerCase()
      .replace(/[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?/g, '#time')
      + '|' + location.pathname;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
    function hex(n) {
      var out = (n >>> 0).toString(16);
      while (out.length < 8) out = '0' + out;
      return out;
    }
    return hex(h1) + hex(h2);
  }

  // Per-element instance id: two identical cards alive at
  // once (agent asks the same thing twice in a room) must not
  // share one fingerprint, or the second stalls forever
  // behind the first card's clicked state. The id lives on
  // the container element, so scan and click re-find agree.
  var instanceSeq = Math.floor(Math.random() * 1000000);
  function instanceId(el) {
    try {
      if (!el.__museDeckAaInstance) {
        instanceSeq++;
        el.__museDeckAaInstance = instanceSeq;
      }
      return el.__museDeckAaInstance;
    } catch (e) { return 0; }
  }

  function siteIn(text) {
    var lower = text.toLowerCase();
    var re = /([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g;
    var match;
    while ((match = re.exec(lower)) !== null) {
      var host = match[1].replace(/\.+$/, '');
      var labels = host.split('.');
      var tld = labels[labels.length - 1];
      if (labels.length < 2 || tld.length < 2) continue;
      if (!/^[a-z]+$/.test(tld)) continue;
      if (host === 'muse.ai' || host.endsWith('.muse.ai')) continue;
      if (/^(png|jpg|jpeg|gif|webp|svg|pdf|txt|md|zip|mp4|mp3|json|html)$/.test(tld)) continue;
      var bad = false;
      for (var i = 0; i < labels.length; i++) {
        if (!labels[i] || labels[i].charAt(0) === '-' ||
            labels[i].charAt(labels[i].length - 1) === '-') bad = true;
      }
      if (!bad) return host;
    }
    return '';
  }

  // Least privilege first: Allow once beats plain Allow, which
  // beats an action label (Send, Post, Delete, Pay, ...), which
  // beats Always allow (a standing grant, only when nothing
  // narrower is offered). Navigation-ish verbs (View, Read,
  // Open, Check, ...) rank BELOW Always allow: they are often
  // just "look at it" buttons sitting next to the real grant,
  // and clicking View details instead of Always allow approves
  // nothing and stalls the card. A pure details/more label is
  // never an approval button. Send/Post keep rank 2.
  // -1 = not an approval button at all.
  // Fork: prefer standing "Always allow" grants (rank 3) whenever a
  // card offers one, so an approval persists and the same prompt does
  // not come back ("auto approve always"). Other ranks keep the
  // least-privilege order (Allow once -> Allow -> action).
  function rankKey(r) { return r === 3 ? -1 : r; }

  function allowRank(text) {
    if (!text || text.length > 40) return -1;
    if (ALLOW_ONCE.test(text)) return 0;
    // Always-allow synonyms before plain Allow: "allow always"
    // and "allow for all chats" start with the Allow word but
    // are standing grants (rank 3), never the narrow rank 1.
    if (ALLOW_ALWAYS.test(text)) return 3;
    if (ALLOW.test(text)) return 1;
    if (/^(details?|more|learn more|detail|selengkapnya)\b/.test(text)) {
      return -1;
    }
    if (/^(view|see|show|open|read|check|lihat|buka|baca|cek|periksa|tampilkan)\s+(details?|more|detail|selengkapnya|all|semua)\b/.test(text)) {
      return -1;
    }
    if (NAV_ACTION.test(text)) return 4;
    if (ACTION_ALLOW.test(text)) return 2;
    return -1;
  }

  // Muse marks a connector card's primary allow button with
  // this attribute; its label may be the action itself in any
  // language. Trust the attribute as a rank-2 allow even when
  // the text rules do not recognise the label.
  function isPrimaryAllow(el) {
    return !!(el && el.getAttribute &&
      el.getAttribute('data-hatch-approval-primary-action') === 'true');
  }
  function buttonRank(el, text) {
    var r = allowRank(text);
    if (r >= 0) return r;
    if (isPrimaryAllow(el)) return 2;
    return -1;
  }

  // Card text with one occurrence of each button label removed
  // (the button's own occurrence, normally the last). Approval
  // context must come from prose outside the buttons: a fake
  // widget whose only "allow" is its Allow button label is not
  // an approval card, while "Allow Muse to ...? Allow Deny"
  // keeps its prose context.
  function contextText(cardText, buttons) {
    var lower = cardText.toLowerCase();
    for (var i = 0; i < buttons.length; i++) {
      var lbl = label(buttons[i]);
      if (!lbl) continue;
      var at = lower.lastIndexOf(lbl);
      if (at >= 0) lower = lower.slice(0, at) + ' ' + lower.slice(at + lbl.length);
    }
    return lower;
  }

  // Find approval cards. Connector/action cards often label the
  // buttons with the action itself (Send / Don't send) and sit
  // inline in the chat transcript, so: a card Muse marks with
  // the approval testid is trusted as a card wherever it sits;
  // an unmarked action-labelled pair, or any pair inside the
  // transcript, needs explicit approval wording in the card
  // text. A marked card may be combined (several items, several
  // Deny/action buttons): the lowest-rank Allow in it wins.
  // Unmarked containers stay strict: exactly one Deny.
  // Exact permission-trio shape over visible buttons: one
  // allow-once, one always-allow, one deny, and no plain or
  // action grant beside them (rank 4 navigation is fine).
  function trioShape(buttons) {
    var once = 0;
    var always = 0;
    var deny = 0;
    var other = 0;
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      if (!b || b.disabled || !visible(b)) continue;
      var lbl = label(b);
      if (!lbl || lbl.length > 40) continue;
      if (DENY.test(lbl)) deny++;
      var r = allowRank(lbl);
      if (r === 0) once++;
      else if (r === 3) always++;
      else if (r === 1 || r === 2) other++;
    }
    return once === 1 && always === 1 && deny === 1 && other === 0;
  }

  function findCards() {
    var prevMemo = scanMemo;
    scanMemo = (typeof WeakMap === 'function') ? {
      visible: new WeakMap(), label: new WeakMap(),
      buttons: new WeakMap(), text: new WeakMap(),
      style: new WeakMap()
    } : null;
    try {
      return findCardsInner();
    } finally {
      scanMemo = prevMemo;
    }
  }

  function findCardsInner() {
    var allButtons = document.querySelectorAll('button, [role="button"]');
    var cards = [];
    // Card cap rotates: a newer card evicts the oldest held
    // one instead of the scan breaking at ten, so a fresh
    // approval is never starved behind stale cards.
    function pushCard(card) {
      if (cards.length >= 10) cards.shift();
      cards.push(card);
    }
    // Scan window: approval cards sit at the END of a long
    // standby transcript, so the 600-button cap takes the
    // last 600, not the first. Marked roots are always
    // included wherever they sit (connector cards are the
    // real ones), capped at 20 roots.
    var buttons = [];
    var seenBtn = (typeof Set === 'function') ? new Set() : null;
    function pushBtn(b) {
      if (!b) return;
      if (seenBtn) { if (seenBtn.has(b)) return; seenBtn.add(b); }
      else if (buttons.indexOf(b) >= 0) return;
      buttons.push(b);
    }
    var markedBtns = (typeof Set === 'function') ? new Set() : null;
    try {
      var roots = allButtons.length > 600
        ? document.querySelectorAll(MARKER) : [];
      // Newest twenty marked roots: the cap must not starve a
      // fresh card behind stale roots in history. Their
      // buttons join the scan window wherever they sit.
      for (var r = roots.length - 1, taken = 0;
           r >= 0 && taken < 20; r--, taken++) {
        var rb = buttonsIn(roots[r]);
        for (var q = 0; q < rb.length; q++) {
          if (markedBtns) markedBtns.add(rb[q]);
          else pushBtn(rb[q]);
        }
      }
    } catch (e) {}
    // Document order, always: pushCard's cap evicts the
    // oldest held card, which is only the stale one when
    // cards are discovered oldest-first. Queueing marked
    // roots newest-first made the cap evict the freshest
    // card behind ten stale ones. The walk over allButtons
    // is a Set lookup per button -- no label/layout reads
    // outside the window.
    var startAt = Math.max(0, allButtons.length - 600);
    for (var c = 0; c < allButtons.length; c++) {
      if (c >= startAt || (markedBtns && markedBtns.has(allButtons[c]))) {
        pushBtn(allButtons[c]);
      }
    }
    var capped = seenBtn;
    var doneRoots = (typeof Set === 'function') ? new Set() : null;
    var doneRootList = [];
    function rootDone(root) {
      if (doneRoots) return doneRoots.has(root);
      return doneRootList.indexOf(root) >= 0;
    }
    function markRootDone(root) {
      if (doneRoots) doneRoots.add(root);
      else doneRootList.push(root);
    }
    for (var i = 0; i < buttons.length; i++) {
      var allowBtn = buttons[i];
      // Cheap checks first: no layout/style/text reads for a
      // disabled button, a button in an already-processed
      // marked root, or an unmarked transcript button (which
      // the inLog rule below would reject after an expensive
      // ancestor climb -- most buttons on a chat page).
      if (!allowBtn || allowBtn.disabled) continue;
      if (allowBtn.getAttribute &&
          allowBtn.getAttribute('aria-disabled') === 'true') continue;
      var markedRoot = allowBtn.closest ? allowBtn.closest(MARKER) : null;
      if (markedRoot && rootDone(markedRoot)) continue;
      // Unmarked transcript buttons stay skipped, except the
      // permission trio ranks: browser upload/permission cards
      // (Allow once / Always allow / Deny, ID: Izinkan sekali /
      // Selalu izinkan / Tolak) render unmarked inside the
      // transcript, and skipping them outright left those cards
      // waiting forever. The trio shape is re-checked against
      // the whole container below before anything is reported.
      // The pre-filter reads textContent only, never innerText.
      if (!markedRoot && allowBtn.closest &&
          allowBtn.closest('[role="log"]')) {
        var cheapRank = allowRank(cheapLabel(allowBtn));
        if (cheapRank !== 0 && cheapRank !== 3 &&
            !isPrimaryAllow(allowBtn)) continue;
      }
      var rank = buttonRank(allowBtn, label(allowBtn));
      if (rank < 0) continue;
      if (!visible(allowBtn)) continue;
      if (markedRoot) {
        // Process the whole root once, here at its first
        // visible candidate (same report order as scanning
        // button by button): lowest-rank visible Allow wins,
        // ties keep document order, Deny buttons are counted
        // for the fingerprint. Later buttons in this root are
        // skipped by the doneRoots check above.
        markRootDone(markedRoot);
        var rootButtons = buttonsIn(markedRoot);
        if (rootButtons.length > 32) continue;
        var bestBtn = null;
        var bestRank = 99;
        var denyBtns = [];
        for (var d = 0; d < rootButtons.length; d++) {
          var rootBtn = rootButtons[d];
          if (!rootBtn || rootBtn.disabled) continue;
          var rootLabel = label(rootBtn);
          var rootPrimary = isPrimaryAllow(rootBtn);
          if ((!rootLabel || rootLabel.length > 40) && !rootPrimary) {
            continue;
          }
          if (DENY.test(rootLabel) && visible(rootBtn)) {
            denyBtns.push(rootBtn);
          }
          var rootRank = buttonRank(rootBtn, rootLabel);
          if (rootRank < 0 || rankKey(rootRank) >= rankKey(bestRank)) continue;
          if (capped && !capped.has(rootBtn)) continue;
          if (!visible(rootBtn)) continue;
          bestBtn = rootBtn;
          bestRank = rootRank;
        }
        // A button cannot be its own Deny pair.
        var rootDenies = 0;
        for (var e = 0; e < denyBtns.length; e++) {
          if (denyBtns[e] !== bestBtn) rootDenies++;
        }
        if (!bestBtn || rootDenies < 1) continue;
        var rootDisabled = 0;
        for (var dd = 0; dd < rootButtons.length; dd++) {
          if (rootButtons[dd] && rootButtons[dd].disabled) rootDisabled++;
        }
        var rootTextFull = textOf(markedRoot);
        if (rootTextFull.length < 10) continue;
        // Summary stays capped at 4000 for transport, but the
        // fingerprint binds the FULL text plus its length:
        // hashing only the capped head made two long cards
        // differing past the cap (or only in the tail) share
        // one fingerprint, so the second stalled behind the
        // first card's clicked state.
        var rootText = rootTextFull.length > 4000
          ? rootTextFull.slice(0, 4000) : rootTextFull;
        pushCard({
          container: markedRoot,
          allowBtn: bestBtn,
          rank: bestRank,
          text: rootText,
          fingerprint: fingerprint(rootTextFull + '|' + rootTextFull.length + '|' + rootButtons.length + '|' + rootDenies + '|' + rootDisabled) + '-' + instanceId(markedRoot)
        });
        continue;
      }
      var node = allowBtn.parentElement;
      var container = null;
      var containerButtons = null;
      var denyCount = 0;
      for (var depth = 0; node && depth < 10; depth++) {
        if (node === document.body || node === document.documentElement) break;
        var inner = buttonsIn(node);
        var markedNode = node.matches && node.matches(MARKER);
        if (inner.length > 8 && !markedNode) break;
        if (inner.length > (markedNode ? 32 : 16)) break;
        var found = 0;
        for (var j = 0; j < inner.length; j++) {
          if (inner[j] === allowBtn) continue;
          var denyText = label(inner[j]);
          if (denyText && denyText.length <= 40 && DENY.test(denyText) &&
              visible(inner[j])) found++;
        }
        if (found > 0) {
          // Trio buttons may sit in sibling rows: for a
          // transcript trio candidate, keep climbing (bounded
          // by the 8-button cap) until the whole trio is in
          // one container, instead of settling for the first
          // Deny row and reporting Always allow alone.
          var inLogCand = allowBtn.closest &&
            allowBtn.closest('[role="log"]');
          if (inLogCand && inner.length < 8 &&
              !trioShape(inner)) {
            node = node.parentElement;
            continue;
          }
          container = node;
          containerButtons = inner;
          denyCount = found;
          break;
        }
        node = node.parentElement;
      }
      if (!container || denyCount !== 1) continue;
      var inLogEarly = !!(allowBtn.closest &&
        allowBtn.closest('[role="log"]'));
      var trio = false;
      if (inLogEarly) {
        trio = trioShape(containerButtons);
        if (!trio) continue;
      }
      var cardText = textOf(container);
      if (cardText.length < 10) continue;
      var cardTextFull = cardText;
      if (cardText.length > 1200) cardText = cardText.slice(0, 600) + ' … ' + cardText.slice(-600);
      var marked = !!(allowBtn.closest && allowBtn.closest(MARKER));
      var lower = contextText(cardText, containerButtons || []);
      var strong = STRONG_CONTEXT.test(lower);
      if (!marked && !strong && !CONTEXT.test(lower) &&
          !(trio && siteIn(lower))) continue;
      if (!marked && rank >= 2 && rank !== 3 && !strong) continue;
      var inLog = !!(allowBtn.closest && allowBtn.closest('[role="log"]'));
      if (inLog && !marked && !trio) continue;
      var existing = -1;
      for (var k = 0; k < cards.length; k++) {
        if (cards[k].container === container) { existing = k; break; }
      }
      var entry = {
        container: container,
        allowBtn: allowBtn,
        rank: rank,
        text: cardText,
        // Full text + length, not the head/tail summary:
        // a long card differing only in the middle must
        // not share the clicked fingerprint.
        fingerprint: fingerprint(cardTextFull + '|' + cardTextFull.length + '|' + (containerButtons ? containerButtons.length : 0)) + '-' + instanceId(container)
      };
      if (existing >= 0) {
        if (rankKey(rank) < rankKey(cards[existing].rank)) cards[existing] = entry;
        continue;
      }
      pushCard(entry);
    }
    return cards;
  }
"#;

/// Init script for account webviews (never sign-in popups).
/// `enabled_seed` is baked at webview creation; the live value
/// lives in localStorage and is force-written by `update_script`
/// on every toggle, because webviews outlive setting changes.
/// The flag only gates scanning/reporting — Rust re-checks the
/// stored setting before any click, so a forged flag is inert.
pub fn init_script(enabled_seed: bool, allow_loopback: bool) -> String {
    let loopback_check = if allow_loopback {
        " || host === '127.0.0.1' || host === 'localhost'"
    } else {
        ""
    };
    format!(
        r#"(function () {{
  // Top frame + https only: on Windows init scripts run in
  // every subframe, and a Muse Space (same-origin host frame +
  // blob: document) must never be navigated by our signals or
  // scanned as the account page.
  if (window.top !== window.self) return;
  var host = location.hostname.toLowerCase();
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai'){loopback_check})) return;
  if (location.protocol !== 'https:' && host !== '127.0.0.1' && host !== 'localhost') return;
  var seed = {enabled_seed};
  try {{
    if (localStorage.getItem('__museDeckAutoApprove') === null) {{
      localStorage.setItem('__museDeckAutoApprove', seed ? '1' : '0');
    }}
  }} catch (e) {{}}
  if (window.__museDeckAutoApproveInstalled) return;
  window.__museDeckAutoApproveInstalled = true;
  window.__museDeckAutoApproveClicked = window.__museDeckAutoApproveClicked || {{}};
{PAGE_CORE}
  function enabled() {{
    try {{
      return localStorage.getItem('__museDeckAutoApprove') === '1';
    }} catch (e) {{
      return false;
    }}
  }}

  function send(kind, payload) {{
    try {{
      location.assign('/__muse-deck-approve/' + kind + '?d=' +
        encodeURIComponent(JSON.stringify(payload)));
    }} catch (e) {{}}
  }}

  var lastSentAt = {{}};
  var present = {{}};
  var lastScanAt = 0;
  var lastFullScanAt = 0;
  var domDirty = true;
  var scanning = false;
  var scanQueued = false;
  var scheduledTimer = null;
  var scheduledForce = false;
  var scheduledIsIdle = false;
  try {{
    new MutationObserver(function () {{ domDirty = true; }})
      .observe(document.documentElement, {{
        subtree: true, childList: true, characterData: true
      }});
  }} catch (e) {{}}

  // Cheap marked-card signature: only the approval roots
  // Muse itself marks (newest 20, first 160 chars each), no
  // button walk, no layout reads. A changed signature means
  // a real approval card appeared/changed, so the streaming
  // cap below must not delay it; unchanged streaming text
  // keeps the cap. Unmarked cards keep the cap too: their
  // honest worst case is the first tick after 3s plus the
  // idle-scheduler timeout (<=800ms), not "<1.5s".
  var lastMarkedSignature = null;
  function markedSignature() {{
    try {{
      var roots = document.querySelectorAll(MARKER);
      var parts = [String(roots.length)];
      for (var i = Math.max(0, roots.length - 20);
           i < roots.length; i++) {{
        parts.push(
          String(roots[i].textContent || '').slice(0, 160)
        );
      }}
      return parts.join('\u0001').slice(0, 4000);
    }} catch (e) {{
      return null;
    }}
  }}

  function scan(force) {{
    if (scanning) {{ scanQueued = true; return; }}
    if (!enabled()) {{
      // Opted out (or never on): forget clicked/throttle state
      // too, so a card that disappears while off and returns
      // after a later opt-in is reported and clicked afresh
      // instead of stalling on the pre-toggle fingerprint.
      present = {{}};
      lastSentAt = {{}};
      lastMarkedSignature = null;
      window.__museDeckAutoApproveClicked = {{}};
      return;
    }}
    if (document.readyState !== 'complete') return;
    var now = Date.now();
    if (!force) {{
      // A hidden awake account still owes approvals, just not
      // at full cadence (rotation keeps many pages alive); a
      // static page -- no DOM change since the last full scan
      // -- only re-checks on the slow stale timer
      // (attribute-only reveals, the 20s re-report) instead of
      // walking every button every 1.5s in every account.
      if (document.hidden && now - lastScanAt < 4000) return;
      // Streaming page: DOM is dirty on every tick, so cap
      // full scans at one per 3s (low-end phones: a full
      // button walk every 1.5s while tokens stream is the
      // jank; the desktop twin keeps the same cap only
      // because the marked-card bypass below means a real
      // approval card is never delayed by it). domDirty
      // stays set, so the next tick after the cap scans.
      if (now - lastFullScanAt < 3000 &&
          markedSignature() === lastMarkedSignature) return;
      if (!domDirty &&
          now - lastFullScanAt < (document.hidden ? 15000 : 6000)) return;
    }}
    scanning = true;
    try {{
    var cards;
    try {{ cards = findCards(); }} catch (e) {{ return; }}
    lastScanAt = now;
    lastFullScanAt = now;
    domDirty = false;
    lastMarkedSignature = markedSignature();
    var stillPresent = {{}};
    // Signals ride intercepted navigations: several assigns in
    // one tick would replace each other and only the last card
    // would arrive, so dispatch them staggered.
    var queue = [];
    for (var i = 0; i < cards.length; i++) {{
      var card = cards[i];
      stillPresent[card.fingerprint] = true;
      if (clickedFresh(window.__museDeckAutoApproveClicked, card.fingerprint, now)) continue;
      var last = lastSentAt[card.fingerprint] || 0;
      // Re-report a card that is still waiting every 20s, so a
      // trust change, unlock, or route restore takes effect
      // without a page reload. Rust deduplicates.
      if (now - last < 20000) continue;
      lastSentAt[card.fingerprint] = now;
      var generation = 0;
      try {{
        generation = parseInt(
          localStorage.getItem('__museDeckAutoApproveGen') || '0', 10) || 0;
      }} catch (e) {{}}
      queue.push(['card', {{
        fingerprint: card.fingerprint,
        site: siteIn(card.text),
        rank: card.rank,
        generation: generation,
        summary: card.text.slice(0, 4000)
      }}]);
    }}
    for (var fp in present) {{
      if (!stillPresent[fp]) {{
        queue.push(['gone', {{ fingerprint: fp }}]);
        // Gone means that card instance ended. Throttle state
        // is forgotten, but clicked state is kept until its
        // expiry: an identical card recreated inside the
        // window is a re-render, not a new approval, while
        // one arriving after expiry reports and clicks afresh.
        delete lastSentAt[fp];
      }}
    }}
    present = stillPresent;
    queue.forEach(function (item, index) {{
      setTimeout(function () {{ send(item[0], item[1]); }}, index * 350);
    }});
    }} finally {{
      scanning = false;
      if (scanQueued) {{ scanQueued = false; scheduleScan(true); }}
    }}
  }}

  // Coalescing idle scheduler: interval ticks, toggle pushes
  // and visibility returns collapse into one scan, run at
  // idle so it never lands on the account-switch paint. The
  // idle timeout caps approval latency on a busy (streaming)
  // page where idle never comes.
  function scheduleScan(force) {{
    // Hidden page: idle callbacks and timers may be suspended
    // indefinitely, so a queued scan could never run and
    // every native watchdog poke would coalesce into it --
    // auto-approve silently dead in the background. There is
    // no paint to protect while hidden, so scan synchronously
    // (scan's own hidden/static/streaming gates bound the
    // cost); a scan queued while visible is superseded.
    if (document.hidden) {{
      var pendingForce = scheduledForce;
      if (scheduledTimer !== null) {{
        try {{
          if (scheduledIsIdle &&
              typeof cancelIdleCallback === 'function') {{
            cancelIdleCallback(scheduledTimer);
          }} else if (!scheduledIsIdle) {{
            clearTimeout(scheduledTimer);
          }}
        }} catch (err) {{}}
        scheduledTimer = null;
        scheduledForce = false;
      }}
      scan(!!force || pendingForce);
      return;
    }}
    if (scheduledTimer !== null) {{
      if (force) scheduledForce = true;
      return;
    }}
    scheduledForce = !!force;
    var run = function () {{
      scheduledTimer = null;
      var f = scheduledForce;
      scheduledForce = false;
      scan(f);
    }};
    if (typeof requestIdleCallback === 'function') {{
      scheduledIsIdle = true;
      scheduledTimer = requestIdleCallback(run, {{
        timeout: force ? 300 : 800
      }});
    }} else {{
      scheduledIsIdle = false;
      scheduledTimer = setTimeout(run, force ? 0 : 50);
    }}
  }}

  window.__museDeckAutoApproveScan = function () {{ scheduleScan(true); }};
  // Native keep-alive poke (desktop monitor loop, window hidden
  // to tray / minimized): page timers and requestIdleCallback
  // are throttled in hidden pages, so Rust evals this on its
  // own clock. It runs the scan synchronously — no timer or
  // idle callback to throttle — but non-forced, so the hidden
  // cadence above (4s floor, 15s static re-check) still bounds
  // the cost. Desktop-only; Android keeps its own lifecycle.
  window.__museDeckAutoApprovePoke = function () {{ scan(false); }};
  try {{
    document.addEventListener('visibilitychange', function () {{
      if (!document.hidden) {{ domDirty = true; scheduleScan(true); }}
    }});
  }} catch (e) {{}}
  setInterval(function () {{ scheduleScan(false); }}, 1500);
  setTimeout(function () {{ scheduleScan(true); }}, 800);
}})();
"#
    )
}

/// Native keep-alive poke eval'd by the desktop monitor loop
/// while the main window is hidden to tray / minimized. The
/// page-side scan still checks the enabled flag and its hidden
/// cadence; Rust re-checks every gate before any click, so a
/// poke can never approve anything by itself.
pub fn poke_script() -> &'static str {
    "if (window.__museDeckAutoApprovePoke) window.__museDeckAutoApprovePoke();"
}

/// Push a toggle/trust change into a loaded page without
/// recreating the webview: force-write the flag, then schedule
/// a forced scan (idle, coalesced) so a waiting trusted card
/// proceeds promptly without a synchronous scan landing on
/// the toggle/switch paint.
pub fn update_script(enabled: bool, allow_loopback: bool) -> String {
    let loopback_check = if allow_loopback {
        " || h === '127.0.0.1' || h === 'localhost'"
    } else {
        ""
    };
    let value = if enabled { "1" } else { "0" };
    // Turning off also forgets the page's clicked set (the
    // native forget twin): a repeat card after a later opt-in
    // must not stall on a fingerprint clicked before the
    // toggle. Turning on never clears — a card still on screen
    // keeps its one-click state.
    let forget = if enabled {
        ""
    } else {
        // Bump the generation too: a click script already
        // queued with the pre-toggle generation must refuse
        // when it lands after this update.
        "window.__museDeckAutoApproveClicked = {}; \
         localStorage.setItem('__museDeckAutoApproveGen', \
           String((parseInt(localStorage.getItem(\
             '__museDeckAutoApproveGen') || '0', 10) || 0) + 1)); "
    };
    format!(
        "try {{ var h = location.hostname.toLowerCase(); \
         if (h === 'muse.ai' || h.endsWith('.muse.ai'){loopback_check}) {{ \
           localStorage.setItem('__museDeckAutoApprove', '{value}'); \
           {forget}\
           if (window.__museDeckAutoApproveScan) window.__museDeckAutoApproveScan(); \
         }} }} catch (e) {{}}"
    )
}

/// Generation bump eval'd on lock: any click script queued
/// with the pre-lock generation refuses when it lands, even
/// if it runs after unlock. The enabled flag is untouched.
pub fn bump_generation_script(allow_loopback: bool) -> String {
    let loopback_check = if allow_loopback {
        " || h === '127.0.0.1' || h === 'localhost'"
    } else {
        ""
    };
    format!(
        "try {{ var h = location.hostname.toLowerCase(); \
         if (h === 'muse.ai' || h.endsWith('.muse.ai'){loopback_check}) {{ \
           localStorage.setItem('__museDeckAutoApproveGen', \
             String((parseInt(localStorage.getItem(\
               '__museDeckAutoApproveGen') || '0', 10) || 0) + 1)); \
         }} }} catch (e) {{}}"
    )
}

/// Click script eval'd by Rust after an approved decision. It
/// re-finds the exact card by fingerprint, re-verifies the
/// visible Allow+Deny pair and that the reported summary really
/// is part of the card text, then clicks Allow once and confirms
/// back. A card that changed or vanished is a miss, never a
/// guess. In legacy mode (`approve_all = false`) it also
/// re-checks the checkout + destructive + Always-allow guards
/// on the full card text (Rust only ever saw the summary, so
/// wording past that cap, or added after the report, must still
/// gate) and the read-only write guard. In approve-ALL mode
/// those guards are skipped deliberately (DWYOR); fingerprint,
/// probe, the enabled flag, and one-click-per-card still hold.
/// Keep the destructive word list in sync with
/// `is_destructive_text`.
pub fn click_script(
    fingerprint: &str,
    summary: &str,
    allow_loopback: bool,
    read_only_guard: bool,
    approve_all: bool,
    generation: u64,
) -> String {
    let loopback_check = if allow_loopback {
        " || host === '127.0.0.1' || host === 'localhost'"
    } else {
        ""
    };
    let fp_json = serde_json::to_string(fingerprint).unwrap_or_else(|_| "\"\"".into());
    // Compare on a prefix: the summary is truncated at 600 chars.
    let probe: String = summary.chars().take(120).collect();
    let probe_json = serde_json::to_string(&probe).unwrap_or_else(|_| "\"\"".into());
    let read_only = if read_only_guard { "true" } else { "false" };
    let approve_all_js = if approve_all { "true" } else { "false" };
    format!(
        r#"(function () {{
  var host = location.hostname.toLowerCase();
  if (!(host === 'muse.ai' || host.endsWith('.muse.ai'){loopback_check})) return;
  window.__museDeckAutoApproveClicked = window.__museDeckAutoApproveClicked || {{}};
{PAGE_CORE}
  function send(kind, payload) {{
    try {{
      location.assign('/__muse-deck-approve/' + kind + '?d=' +
        encodeURIComponent(JSON.stringify(payload)));
    }} catch (e) {{}}
  }}
  var DESTRUCTIVE = /(^|[^a-z0-9])(delete|deleting|remove all|erase|remove permanently|destroy|format|uninstall|revoke|wipe|drop table|terminate|disconnect|unlink|password|credential|secret key|api key|hapus|hapus permanen|menghapus|hapus semua|cabut akses|putuskan koneksi|hapus akun|kata sandi|kredensial|kunci rahasia|remove|removing|kick|ban|purge|clear all|empty trash|keluarkan|blokir|memblokir)([^a-z0-9]|$)/;
  function isDestructive(text) {{ return DESTRUCTIVE.test(text.toLowerCase()); }}
  var WRITE = /(^|[^a-z0-9])(send|post|publish|upload|share|create|update|edit|delete|remove|reply|comment|invite|add|move|rename|archive|mark|star|follow|join|connect|grant|authorize|save|write|compose|kirim|mengirim|posting|memposting|unggah|mengunggah|bagikan|membagikan|buat|membuat|ubah|mengubah|hapus|menghapus|balas|membalas|komentar|undang|mengundang|tambah|menambah|pindah|memindahkan|simpan|menyimpan|tulis|menulis|hubungkan|menghubungkan|ikuti|mengikuti|gabung|bergabung|tandai|menandai|arsipkan|mengarsipkan|sending|uploading|sharing|creating|updating|editing|replying|commenting|inviting|adding|moving|renaming|archiving|marking|following|joining|connecting|granting|authorizing|saving|writing|composing|book|booking|schedule|scheduling|forward|forwarding|merge|merging|enable|enabling|change|changing|cancel|canceling|cancelling|transfer|transferring|run|running|execute|executing|charge|charging|authorize access|grant access|jadwalkan|menjadwalkan|teruskan|meneruskan|gabungkan|mengaktifkan|aktifkan|batalkan|membatalkan|jalankan|menjalankan|eksekusi|mengakses akun|accept|accepting|close|closing|label|labeling|organise|organising|organize|organizing|submit|submitting|install|installing|respond|responding|react|reacting|pin|pinning|unpin|mute|muting|unmute|block|blocking|unblock|report|reporting|vote|voting|assign|assigning|rsvp|terima|menerima|tutup|menutup|rapikan|merapikan|ajukan|mengajukan|pasang|memasang|beri label|keluarkan|blokir|memblokir|laporkan|melaporkan|tetapkan|menetapkan|disable|disabling|export|exporting|unsubscribe|unfollow|sign in|log in|login|modify|modifying|reserve|reserving|clear|kirimkan|tambahkan|perbarui|memperbarui|matikan|ganti|mengganti)([^a-z0-9]|$)/;
  var readOnlyGuard = {read_only};
  var approveAll = {approve_all_js};
  var target = {fp_json};
  var probe = {probe_json};
  if (clickedFresh(window.__museDeckAutoApproveClicked, target, Date.now())) return;
  var cards;
  try {{ cards = findCards(); }} catch (e) {{ return; }}
  for (var i = 0; i < cards.length; i++) {{
    var card = cards[i];
    if (card.fingerprint !== target) continue;
    if (probe && card.text.indexOf(probe) < 0) break;
    if (!approveAll) {{
      if (isCheckout(card.text)) break;
      if (isDestructive(card.text)) break;
      if (card.rank === 3) break;
      if (readOnlyGuard && WRITE.test(card.text.toLowerCase())) break;
    }}
    try {{
      if (localStorage.getItem('__museDeckAutoApprove') !== '1') break;
      // Generation token: an opt-out/lock/stop bump landing
      // between the report and this click invalidates it.
      var generation = parseInt(
        localStorage.getItem('__museDeckAutoApproveGen') || '0', 10) || 0;
      if (generation !== {generation}) break;
    }} catch (e) {{ break; }}
    markClicked(window.__museDeckAutoApproveClicked, target, Date.now());
    try {{ card.allowBtn.click(); }} catch (e) {{
      clearClicked(window.__museDeckAutoApproveClicked, target);
      break;
    }}
    send('clicked', {{ fingerprint: target }});
    return;
  }}
  send('click-missed', {{ fingerprint: target }});
}})();
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Legacy trusted-only config (approve_all off) so the
    /// trust/smart/gate tests below keep pinning that path.
    fn config(enabled: bool) -> AutoApproveConfig {
        AutoApproveConfig {
            enabled,
            approve_all: false,
            smart: false,
            warned: true,
            all_default_migrated: true,
            trusted_sites: vec!["example.com".to_string()],
            trusted_categories: vec!["download".to_string()],
            trusted_chats: vec!["/chat/abc".to_string()],
        }
    }

    fn card(summary: &str) -> CardReport {
        CardReport {
            fingerprint: "abc123".to_string(),
            site: site_of(summary),
            summary: summary.to_string(),
            rank: 0,
            generation: 0,
        }
        .sanitized()
        .unwrap()
    }

    fn site_of(summary: &str) -> String {
        // Mirror the page script's first-site extraction loosely
        // for tests: first dotted token that sanitizes.
        summary
            .split_whitespace()
            .map(|token| {
                token.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-')
            })
            .find_map(sanitize_site)
            .unwrap_or_default()
    }

    #[test]
    fn default_is_on_approve_all() {
        let config = AutoApproveConfig::default();
        assert!(config.enabled);
        assert!(config.approve_all);
        assert!(!config.smart);
        assert!(!config.warned);
        assert!(config.trusted_sites.is_empty());
        assert!(config.trusted_categories.is_empty());
        assert!(config.trusted_chats.is_empty());
        // Default-on clicks even an unknown card (DWYOR).
        let card = card("Allow Muse to do something new? Allow Deny");
        assert_eq!(
            decide(&config, true, &card, "/chat/abc"),
            Decision::Click(MatchedBy::All)
        );
        // Missing fields in old state: approveAll defaults true,
        // a stored enabled=true expands to ALL, an explicit
        // approveAll false is the only legacy switch.
        let old_off: AutoApproveConfig = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
        assert!(!old_off.enabled);
        assert!(old_off.approve_all);
        assert!(!old_off.all_default_migrated);
        // One-time migration: that stored off predates the
        // marker (off was that build's default, never an
        // opt-out), so the load sanitize turns it ON in ALL
        // mode and stamps the marker…
        let migrated = old_off.sanitized(false);
        assert!(migrated.enabled && migrated.approve_all);
        assert!(migrated.all_default_migrated);
        assert_eq!(
            decide(&migrated, true, &card, "/chat/abc"),
            Decision::Click(MatchedBy::All)
        );
        // A pre-marker off WITH warned=true is an explicit
        // opt-out (user saw the warning, then turned it off):
        // never migrate it on.
        let pre_opt_out: AutoApproveConfig =
            serde_json::from_str(r#"{"enabled":false,"warned":true}"#).unwrap();
        let pre_opt_out = pre_opt_out.sanitized(false);
        assert!(!pre_opt_out.enabled && pre_opt_out.all_default_migrated);
        // …and an opt-out made after the migration (marker
        // stored) stays off across loads, forever.
        let opted_out: AutoApproveConfig = serde_json::from_str(
            r#"{"enabled":false,"approveAll":true,"allDefaultMigrated":true}"#,
        )
        .unwrap();
        let opted_out = opted_out.sanitized(false);
        assert!(!opted_out.enabled && opted_out.all_default_migrated);
        assert_eq!(
            decide(&opted_out, true, &card, "/chat/abc"),
            Decision::Ignore
        );
        // A pre-migration account already on in explicit legacy
        // mode is not widened; it only gains the marker, so a
        // later opt-out cannot migrate back on either.
        let legacy_on: AutoApproveConfig =
            serde_json::from_str(r#"{"enabled":true,"approveAll":false,"smart":true}"#).unwrap();
        let legacy_on = legacy_on.sanitized(false);
        assert!(legacy_on.enabled && !legacy_on.approve_all && legacy_on.smart);
        assert!(legacy_on.all_default_migrated);
        let old_on: AutoApproveConfig =
            serde_json::from_str(r#"{"enabled":true,"warned":true}"#).unwrap();
        assert!(old_on.enabled && old_on.approve_all);
        let legacy: AutoApproveConfig =
            serde_json::from_str(r#"{"enabled":true,"approveAll":false}"#).unwrap();
        assert!(!legacy.approve_all);
        let empty: AutoApproveConfig = serde_json::from_str("{}").unwrap();
        assert!(empty.enabled && empty.approve_all && !empty.smart);
    }

    #[test]
    fn approve_all_clicks_everything_recognised() {
        let config = AutoApproveConfig::default();
        for summary in [
            "Allow Muse to complete checkout on example.com, price Rp150.000? Allow Deny",
            "Allow Muse to pay for the order? Pay Cancel",
            "Allow Muse to delete all files? Delete Keep",
            "Izinkan Muse menghapus semua data? Hapus Batal",
            "Send email via Gmail to the team? Send Don't send",
            "Post this update to Threads? Post Cancel",
            "Upload the file to Drive? Upload Cancel",
            "Allow Muse to use the Gmail connector to create a filter? Allow Deny",
            "Allow Muse to do something entirely new? Allow Deny",
            "Transfer funds to this account? Transfer Cancel",
        ] {
            assert_eq!(
                decide(&config, true, &card(summary), "/chat/other"),
                Decision::Click(MatchedBy::All),
                "{summary}"
            );
        }
        // Always allow (rank 3) clicks in ALL mode too.
        let mut always = card("Allow Muse to open example.com? Always allow Deny");
        always.rank = 3;
        assert_eq!(
            decide(&config, true, &always, "/chat/other"),
            Decision::Click(MatchedBy::All)
        );
        // ...but off and closed gates still ignore everything.
        let off = AutoApproveConfig {
            enabled: false,
            ..AutoApproveConfig::default()
        };
        assert_eq!(
            decide(&off, true, &card("Pay now? Pay Cancel"), "/chat/x"),
            Decision::Ignore
        );
        assert_eq!(
            decide(&config, false, &card("Pay now? Pay Cancel"), "/chat/x"),
            Decision::Ignore
        );
        assert_eq!(MatchedBy::All.as_str(), "all");
    }

    #[test]
    fn adversarial_opt_out_restart_toggle_and_backup() {
        let pay = card("Pay Rp150.000 for this order? Pay Cancel");
        // Opt-out: stored off ignores even in ALL mode, and the
        // opt-out survives a serialize/deserialize restart.
        let opt_out = AutoApproveConfig {
            enabled: false,
            warned: true,
            ..AutoApproveConfig::default()
        };
        assert_eq!(decide(&opt_out, true, &pay, "/chat/x"), Decision::Ignore);
        let stored = serde_json::to_string(&opt_out).unwrap();
        assert!(stored.contains(r#""enabled":false"#), "{stored}");
        assert!(stored.contains(r#""approveAll":true"#), "{stored}");
        // The migration marker round-trips with the opt-out, so
        // the load sanitize never migrates it back on.
        assert!(stored.contains(r#""allDefaultMigrated":true"#), "{stored}");
        let restored: AutoApproveConfig = serde_json::from_str(&stored).unwrap();
        assert!(!restored.enabled && restored.approve_all);
        assert!(!restored.clone().sanitized(false).enabled);
        assert_eq!(decide(&restored, true, &pay, "/chat/x"), Decision::Ignore);
        // Restart persistence of the default: ON + ALL round-trips.
        let stored = serde_json::to_string(&AutoApproveConfig::default()).unwrap();
        let restored: AutoApproveConfig = serde_json::from_str(&stored).unwrap();
        assert!(restored.enabled && restored.approve_all && !restored.smart);
        assert_eq!(
            decide(&restored, true, &pay, "/chat/x"),
            Decision::Click(MatchedBy::All)
        );
        // Toggle race: on -> click, off -> ignore, gates closed
        // (locked/sleeping/route) -> ignore, back on -> click.
        // The page-side enabled-flag re-check in click_script
        // covers a toggle landing between decision and click.
        let mut cfg = AutoApproveConfig::default();
        assert_eq!(
            decide(&cfg, true, &pay, "/chat/x"),
            Decision::Click(MatchedBy::All)
        );
        cfg.enabled = false;
        assert_eq!(decide(&cfg, true, &pay, "/chat/x"), Decision::Ignore);
        cfg.enabled = true;
        assert_eq!(decide(&cfg, false, &pay, "/chat/x"), Decision::Ignore);
        assert_eq!(
            decide(&cfg, true, &pay, "/chat/x"),
            Decision::Click(MatchedBy::All)
        );
        let click_all = click_script("abc123", "Pay now?", false, false, true, 0);
        assert!(click_all.contains("__museDeckAutoApprove') !== '1'"));
        // One click per card: a fresh clicked entry (full
        // fingerprint or content key, inside the TTL) blocks
        // the click, and a landed click marks both keys.
        assert!(click_all.contains(
            "if (clickedFresh(window.__museDeckAutoApproveClicked, target, Date.now())) return;"
        ));
        assert!(click_all
            .contains("markClicked(window.__museDeckAutoApproveClicked, target, Date.now());"));
        // Backup import: a crafted backup claiming on+ALL+warned
        // arrives off, unwarned, ALL inert until manual enable.
        let crafted: AutoApproveConfig = serde_json::from_str(
            r#"{"enabled":true,"approveAll":true,"warned":true,"smart":true}"#,
        )
        .unwrap();
        let imported = crafted.sanitized(true);
        assert!(!imported.enabled && !imported.warned && !imported.smart);
        assert!(imported.approve_all);
        // Imported off carries the migration marker: the next
        // plain load must not migrate it ON.
        assert!(imported.all_default_migrated);
        assert!(!imported.clone().sanitized(false).enabled);
        assert_eq!(decide(&imported, true, &pay, "/chat/x"), Decision::Ignore);
        // Legacy Always-allow-only card still gates (rank 3).
        let mut always = card("Allow Muse to open example.com? Always allow Deny");
        always.rank = 3;
        assert_eq!(
            decide(&config(true), true, &always, "/chat/x"),
            Decision::Pending { checkout: false }
        );
        // Rank 4 (navigation-ish View/Read/Open/Check, ranked
        // below Always allow) is NOT a standing grant: the
        // legacy gate is rank 3 exactly, so a trusted rank-4
        // card still clicks.
        let mut nav = card("Allow Muse to open example.com? Open Deny");
        nav.rank = 4;
        assert_eq!(
            decide(&config(true), true, &nav, "/chat/x"),
            Decision::Click(MatchedBy::Site)
        );
        // Click script carries the same rank-3-exact gate.
        let click_legacy = click_script("abc123", "Open example.com?", false, false, false, 0);
        assert!(click_legacy.contains("card.rank === 3"));
        assert!(!click_legacy.contains("card.rank >= 3"));
        // Log "all" entries round-trip through storage.
        let entry = LogEntry {
            ts: 1,
            account_id: "a1".to_string(),
            site: String::new(),
            category: None,
            chat: "/chat/x".to_string(),
            summary: "Pay now?".to_string(),
            matched_by: MatchedBy::All.as_str().to_string(),
        };
        let stored = serde_json::to_string(&entry).unwrap();
        let restored: LogEntry = serde_json::from_str(&stored).unwrap();
        assert_eq!(restored.sanitized().unwrap().matched_by, "all");
    }

    #[test]
    fn trusted_site_category_and_chat_click() {
        let config = config(true);
        assert_eq!(
            decide(
                &config,
                true,
                &card("Allow Muse to open example.com? Allow Deny"),
                "/chat/other"
            ),
            Decision::Click(MatchedBy::Site)
        );
        assert_eq!(
            decide(
                &config,
                true,
                &card("Allow Muse to download the report file? Allow Deny"),
                "/chat/other"
            ),
            Decision::Click(MatchedBy::Category)
        );
        assert_eq!(
            decide(
                &config,
                true,
                &card("Allow Muse to do something new? Allow Deny"),
                "/chat/abc"
            ),
            Decision::Click(MatchedBy::Chat)
        );
    }

    #[test]
    fn smart_auto_approves_low_risk_only() {
        let mut config = config(true);
        config.smart = true;
        config.trusted_sites.clear();
        config.trusted_categories.clear();
        config.trusted_chats.clear();
        // Low risk: open site / download click without trust.
        assert_eq!(
            decide(
                &config,
                true,
                &card("Allow Muse to open example.org? Allow Deny"),
                "/chat/x"
            ),
            Decision::Click(MatchedBy::Smart)
        );
        // Read-only connector actions are low-risk too.
        for text in [
            "List issues on GitHub? Allow Deny",
            "Read email in Gmail? Allow Deny",
            "Check your calendar? Allow Deny",
        ] {
            assert_eq!(
                decide(&config, true, &card(text), "/chat/x"),
                Decision::Click(MatchedBy::Smart),
                "{text}"
            );
        }
        // Connector writes / unknown connector use still gate.
        for text in [
            "Allow Muse to use the Gmail connector? Allow Deny",
            "Send email via Gmail? Send Don't send",
            "Create a calendar event? Allow Deny",
        ] {
            assert_eq!(
                decide(&config, true, &card(text), "/chat/x"),
                Decision::Pending { checkout: false },
                "{text}"
            );
        }
        // Legacy broad connector trust covers the read tier;
        // read-only trust never covers connector writes.
        let mut legacy = config.clone();
        legacy.smart = false;
        legacy.trusted_categories = vec!["connector".to_string()];
        assert_eq!(
            decide(
                &legacy,
                true,
                &card("List issues on GitHub? Allow Deny"),
                "/chat/x"
            ),
            Decision::Click(MatchedBy::Category)
        );
        legacy.trusted_categories = vec!["connector-read".to_string()];
        assert_eq!(
            decide(
                &legacy,
                true,
                &card("Allow Muse to use the Gmail connector? Allow Deny"),
                "/chat/x"
            ),
            Decision::Pending { checkout: false }
        );
        // Adversarial: write verbs hidden in read/open wording
        // must never smart-click.
        for text in [
            "Check Gmail, then sending email to the team? Allow Deny",
            "Check Drive, uploading the file? Allow Deny",
            "View GitHub issue and merge it? Allow Deny",
            "Read email and forward it? Allow Deny",
            "Get access to your Gmail account? Allow Deny",
            "Open Gmail and create a filter? Allow Deny",
            "Allow Muse to authorize example.com? Allow Deny",
            "Open example.com and remove all photos? Allow Deny",
            "Download the report and run the installer? Allow Deny",
            "Cek kalender dan jadwalkan rapat? Izinkan Tolak",
            // Verb-gap regressions (v0.5.1 sweep): a read verb
            // plus a quieter write verb is still a write.
            "Check your calendar and accept the meeting invitation? Allow Deny",
            "List GitHub issues and close them? Allow Deny",
            "Read email in Gmail and label it? Allow Deny",
            "Search Drive and organize files? Allow Deny",
            "Cek kalender dan terima undangannya? Izinkan Tolak",
            "Open example.com and submit the form? Allow Deny",
            "Open example.com and install the extension? Allow Deny",
            "Download the file and open it? Allow Deny",
            "Remove this member from the group? Allow Deny",
            "Transfer funds to this account? Allow Deny",
            "Donate to this charity? Allow Deny",
        ] {
            assert!(
                matches!(
                    decide(&config, true, &card(text), "/chat/x"),
                    Decision::Pending { .. }
                ),
                "{text}"
            );
        }
        // External send/post/upload still gate without trust.
        for text in [
            "Allow Muse to send a message to the group? Allow Deny",
            "Allow Muse to post this update? Allow Deny",
            "Allow Muse to upload the file? Allow Deny",
        ] {
            assert_eq!(
                decide(&config, true, &card(text), "/chat/x"),
                Decision::Pending { checkout: false },
                "{text}"
            );
        }
        // Destructive + money always gate, even smart/trusted.
        config.trusted_sites = vec!["example.com".to_string()];
        for text in [
            "Allow Muse to delete all files on example.com? Allow Deny",
            "Allow Muse to open example.com checkout, price Rp150.000? Allow Deny",
            "Izinkan Muse menghapus semua data? Allow Deny",
        ] {
            assert!(
                matches!(
                    decide(&config, true, &card(text), "/chat/x"),
                    Decision::Pending { .. }
                ),
                "{text}"
            );
        }
        // Smart is legacy and off in the ALL default.
        assert!(!AutoApproveConfig::default().smart);
    }

    #[test]
    fn unknown_card_is_pending_never_clicked() {
        let config = config(true);
        assert_eq!(
            decide(
                &config,
                true,
                &card("Allow Muse to open unknown-site.example.org? Allow Deny"),
                "/chat/other"
            ),
            Decision::Pending { checkout: false }
        );
        // Trust is per account: another account's empty lists do
        // not inherit this account's trust.
        let other = AutoApproveConfig {
            enabled: true,
            approve_all: false,
            warned: true,
            ..Default::default()
        };
        assert_eq!(
            decide(
                &other,
                true,
                &card("Allow Muse to open example.com? Allow Deny"),
                "/chat/abc"
            ),
            Decision::Pending { checkout: false }
        );
    }

    #[test]
    fn closed_gates_never_click() {
        // Locked app, blocked route, sleeping account: the caller
        // folds all of these into gates_open = false.
        let config = config(true);
        let card = card("Allow Muse to open example.com? Allow Deny");
        assert_eq!(decide(&config, false, &card, "/chat/abc"), Decision::Ignore);
    }

    #[test]
    fn legacy_checkout_never_clicks_even_when_trusted() {
        let config = config(true);
        for summary in [
            "Allow Muse to complete checkout on example.com? Allow Deny",
            "Allow Muse to buy this item on example.com? Allow Deny",
            "Allow Muse to pay for the order on example.com? Allow Deny",
            "Allow Muse to download the invoice from example.com? Allow Deny",
            "Izinkan Muse membeli barang di example.com? Izinkan Tolak",
            "Izinkan Muse membayar tagihan di example.com? Izinkan Tolak",
            "Allow Muse to open example.com, total Rp 150.000? Allow Deny",
            "Allow Muse to open example.com for $12? Allow Deny",
            "Izinkan Muse membuka example.com seharga 50 ribu? Izinkan Tolak",
            "Allow Muse to subscribe on example.com? Allow Deny",
            "Allow Muse to place the order in the cart? Allow Deny",
            "Izinkan Muse checkout di example.com? Izinkan Tolak",
        ] {
            assert_eq!(
                decide(&config, true, &card(summary), "/chat/abc"),
                Decision::Pending { checkout: true },
                "{summary}"
            );
        }
    }

    #[test]
    fn checkout_false_friends_stay_clickable() {
        // "in order to" / "pay attention" / "buyer" are not money.
        assert!(!is_checkout_text(
            "Allow Muse to open example.com in order to read it"
        ));
        assert!(!is_checkout_text(
            "Allow Muse to pay attention to example.com"
        ));
        assert!(!is_checkout_text(
            "Allow Muse to open buyer-guide.example.com"
        ));
        assert!(!is_checkout_text("Izinkan Muse membuka example.com"));
    }

    #[test]
    fn categories_are_derived_from_card_text() {
        let cases = [
            ("Allow Muse to open example.com?", Some("open-site")),
            ("Izinkan Muse membuka situs berita?", Some("open-site")),
            (
                "Allow Muse to send an email to the team?",
                Some("send-email"),
            ),
            ("Izinkan Muse mengirim surel?", Some("send-email")),
            (
                "Allow Muse to send a message on WhatsApp?",
                Some("send-message"),
            ),
            ("Izinkan Muse kirim pesan ke grup?", Some("send-message")),
            ("Allow Muse to post this update?", Some("post")),
            ("Izinkan Muse posting pengumuman?", Some("post")),
            ("Allow Muse to download the file?", Some("download")),
            ("Izinkan Muse mengunduh berkas?", Some("download")),
            ("Allow Muse to unduh the file?", Some("download")),
            ("Allow Muse to upload the photo?", Some("upload")),
            ("Izinkan Muse unggah foto?", Some("upload")),
            ("Allow Muse to use the Gmail connector?", Some("connector")),
            ("List issues on GitHub? Allow Deny", Some("connector-read")),
            ("Read email in Gmail? Allow Deny", Some("connector-read")),
            ("Check your calendar? Allow Deny", Some("connector-read")),
            ("Cek kalender kamu? Izinkan Tolak", Some("connector-read")),
            // Write verbs anywhere kill the read tier.
            (
                "Read and reply to email in Gmail? Send Don't send",
                Some("send-email"),
            ),
            ("Mark email as read in Gmail? Allow Deny", Some("connector")),
            ("Send email via Gmail? Send Don't send", Some("send-email")),
            ("Allow Muse to use this connector?", Some("connector")),
            ("Izinkan Muse memakai konektor ini?", Some("connector")),
            ("Allow Muse to access your device?", Some("device")),
            ("Izinkan Muse mengakses perangkat?", Some("device")),
            ("Allow Muse to do something entirely new?", None),
        ];
        for (text, want) in cases {
            assert_eq!(category_for(text, false), want, "{text}");
        }
        // A named site with no keyword is an open-site card.
        assert_eq!(
            category_for("Allow Muse to use example.com?", true),
            Some("open-site")
        );
        for category in CATEGORIES {
            assert!(sanitize_trust_value("category", category).is_some());
        }
        assert!(sanitize_trust_value("category", "everything").is_none());
    }

    #[test]
    fn site_and_chat_validation() {
        assert_eq!(
            sanitize_site("Example.COM."),
            Some("example.com".to_string())
        );
        for bad in [
            "",
            "example",
            "https://example.com",
            "example.com/path",
            "example.com:8080",
            "muse.ai",
            "www.muse.ai",
            "report.pdf",
            "-bad.example.com",
            "bad..example.com",
            "exam ple.com",
        ] {
            assert_eq!(sanitize_site(bad), None, "{bad}");
        }
        assert_eq!(
            sanitize_chat("/chat/abc-123"),
            Some("/chat/abc-123".to_string())
        );
        for bad in ["", "/", "chat/abc", "/chat/a b", "/chat/abc?x=1"] {
            assert_eq!(sanitize_chat(bad), None, "{bad}");
        }
    }

    #[test]
    fn forged_site_claim_is_dropped() {
        // The report claims a trusted site the card text never
        // names: the site is dropped, so site trust cannot fire.
        let forged = CardReport {
            fingerprint: "abc123".to_string(),
            site: "example.com".to_string(),
            summary: "Allow Muse to do something else? Allow Deny".to_string(),
            rank: 0,
            generation: 0,
        }
        .sanitized()
        .unwrap();
        assert_eq!(forged.site, "");
        assert_eq!(
            decide(&config(true), true, &forged, "/chat/other"),
            Decision::Pending { checkout: false }
        );
    }

    #[test]
    fn sanitized_config_caps_and_force_off() {
        let raw = AutoApproveConfig {
            enabled: true,
            approve_all: false,
            smart: true,
            warned: true,
            all_default_migrated: false,
            trusted_sites: vec![
                "example.com".to_string(),
                "EXAMPLE.com".to_string(),
                "muse.ai".to_string(),
                "not a site".to_string(),
            ],
            trusted_categories: vec!["download".to_string(), "everything".to_string()],
            trusted_chats: vec!["/chat/abc".to_string(), "/".to_string()],
        };
        let cleaned = raw.clone().sanitized(false);
        assert!(cleaned.enabled);
        assert_eq!(cleaned.trusted_sites, vec!["example.com".to_string()]);
        assert_eq!(cleaned.trusted_categories, vec!["download".to_string()]);
        assert_eq!(cleaned.trusted_chats, vec!["/chat/abc".to_string()]);
        // Backup import: clicking can never arrive switched on;
        // approve_all returns to the mode default (inert off).
        let imported = raw.sanitized(true);
        assert!(!imported.enabled);
        assert!(!imported.smart);
        assert!(imported.approve_all);
        assert!(!imported.warned);
        assert_eq!(imported.trusted_sites.len(), 1);
    }

    #[test]
    fn log_is_capped_and_sanitized() {
        let mut log = Vec::new();
        for i in 0..(LOG_CAP + 5) {
            push_log(
                &mut log,
                LogEntry {
                    ts: i as u64,
                    account_id: "a1".to_string(),
                    site: "example.com".to_string(),
                    category: Some("open-site".to_string()),
                    chat: "/chat/abc".to_string(),
                    summary: "Allow Muse to open example.com?".to_string(),
                    matched_by: "site".to_string(),
                },
            );
        }
        assert_eq!(log.len(), LOG_CAP);
        assert_eq!(log[0].ts, 5);
        let cleaned = sanitize_log(vec![LogEntry {
            ts: 1,
            account_id: "a1".to_string(),
            site: "muse.ai".to_string(),
            category: Some("everything".to_string()),
            chat: "/".to_string(),
            summary: "x".repeat(700),
            matched_by: "forged".to_string(),
        }]);
        assert_eq!(cleaned[0].site, "");
        assert_eq!(cleaned[0].category, None);
        assert_eq!(cleaned[0].chat, "");
        assert_eq!(cleaned[0].summary.chars().count(), LOG_SUMMARY_CAP);
        assert_eq!(cleaned[0].matched_by, "");
        // "smart" is a real matched_by the click path writes; the
        // sanitizer must not blank it on load/backup.
        let smart = sanitize_log(vec![LogEntry {
            matched_by: "smart".to_string(),
            ..cleaned[0].clone()
        }]);
        assert_eq!(smart[0].matched_by, "smart");
        // "all" (approve-ALL clicks) survives sanitizing too.
        let all = sanitize_log(vec![LogEntry {
            matched_by: "all".to_string(),
            ..cleaned[0].clone()
        }]);
        assert_eq!(all[0].matched_by, "all");
    }

    #[test]
    fn signal_parsing_is_strict() {
        let payload = "%7B%22fingerprint%22%3A%22abc123%22%2C%22site%22%3A%22example.com%22%2C%22summary%22%3A%22Allow%20Claude%20to%20open%20example.com%3F%20Allow%20Deny%22%7D";
        let url = Url::parse(&format!(
            "https://muse.ai/__muse-deck-approve/card?d={payload}"
        ))
        .unwrap();
        assert!(is_signal(&url));
        match parse_signal(&url) {
            Some(Signal::Card(card)) => {
                assert_eq!(card.site, "example.com");
            }
            other => panic!("expected card, got {other:?}"),
        }
        for raw in [
            "https://muse.ai/__muse-deck-approve/card",
            "https://muse.ai/__muse-deck-approve/card?d=not-json",
            "https://muse.ai/__muse-deck-approve/enable?d=%7B%7D",
            "https://muse.ai/__muse-deck-approve/clicked?d=%7B%22fingerprint%22%3A%22a%20b%22%7D",
            "https://muse.ai/chat/abc",
        ] {
            assert_eq!(parse_signal(&Url::parse(raw).unwrap()), None, "{raw}");
        }
        let clicked = Url::parse(
            "https://muse.ai/__muse-deck-approve/clicked?d=%7B%22fingerprint%22%3A%22abc123%22%7D",
        )
        .unwrap();
        assert_eq!(
            parse_signal(&clicked),
            Some(Signal::Clicked("abc123".to_string()))
        );
        // encodeURIComponent leaves a literal '+' alone; decoding
        // it as a space corrupts summaries like "C++" and the
        // click probe then misses the card.
        let plus = Url::parse(
            "https://muse.ai/__muse-deck-approve/card?d=%7B%22fingerprint%22%3A%22abc123%22%2C%22site%22%3A%22example.com%22%2C%22summary%22%3A%22Allow%20C++%20on%20example.com%3F%20Allow%20Deny%22%7D",
        )
        .unwrap();
        match parse_signal(&plus) {
            Some(Signal::Card(card)) => assert!(card.summary.contains("C++"), "{}", card.summary),
            other => panic!("expected card, got {other:?}"),
        }
        // A full-length summary must survive the transport: the
        // page slices 4000 chars, and percent-encoding a
        // non-ASCII summary blows far past the old 4096 query
        // cap (4000 x "%C3%A9" alone is 24000 chars), which
        // silently dropped exactly the long cards. The raised
        // cap fits it and still bounds a forged navigation.
        let long_summary = "%C3%A9".repeat(SUMMARY_CAP);
        let long = Url::parse(&format!(
            "https://muse.ai/__muse-deck-approve/card?d=%7B%22fingerprint%22%3A%22abc123%22%2C%22site%22%3A%22%22%2C%22rank%22%3A1%2C%22summary%22%3A%22{long_summary}%22%7D"
        ))
        .unwrap();
        assert!(long.query().unwrap().len() > 4096);
        match parse_signal(&long) {
            Some(Signal::Card(card)) => {
                assert_eq!(card.summary.chars().count(), SUMMARY_CAP)
            }
            other => panic!("expected long card, got {other:?}"),
        }
        let forged = Url::parse(&format!(
            "https://muse.ai/__muse-deck-approve/card?d={}",
            "a".repeat(SIGNAL_QUERY_CAP + 1)
        ))
        .unwrap();
        assert_eq!(parse_signal(&forged), None);
    }

    #[test]
    fn scripts_carry_the_guards() {
        let init = init_script(false, false);
        assert!(init.contains("/__muse-deck-approve/"));
        assert!(init.contains("role=\"log\""), "transcript exclusion");
        assert!(init.contains("var seed = false"));
        // No loopback *allowance* in production: the protocol
        // guard always names 127.0.0.1, but only the smoke
        // build may accept it as an account-page host.
        assert!(
            !init.contains("host === '127.0.0.1'"),
            "no loopback host allowance in production"
        );
        let smoke = init_script(true, true);
        assert!(smoke.contains("host === '127.0.0.1'"));
        assert!(smoke.contains("var seed = true"));
        let update = update_script(true, false);
        assert!(update.contains("__museDeckAutoApprove', '1'"));
        assert!(!update.contains("127.0.0.1"));
        // Turning on never clears the clicked set; turning off
        // forgets it (native forget twin). Gone keeps clicked
        // until its expiry, so a recreated identical card
        // inside the window is not double-clicked, while the
        // next identical item after expiry reports again.
        assert!(!update.contains("__museDeckAutoApproveClicked = {}"));
        let update_off = update_script(false, false);
        assert!(update_off.contains("__museDeckAutoApprove', '0'"));
        assert!(update_off.contains("__museDeckAutoApproveClicked = {}"));
        assert!(init.contains("window.__museDeckAutoApproveClicked = {};"));
        assert!(!init.contains("delete window.__museDeckAutoApproveClicked[fp]"));
        assert!(init.contains("clickedFresh"));
        // Keep-alive: the native poke must exist, run the scan
        // synchronously (no throttled timer/idle callback), and
        // stay non-forced so the hidden cadence bounds its cost.
        assert!(init.contains("window.__museDeckAutoApprovePoke = function () { scan(false); };"));
        assert!(poke_script().contains("__museDeckAutoApprovePoke"));
        // Always-allow synonyms are standing grants, and long
        // numbers are fingerprint meaning (never masked).
        for synonym in [
            "allow always",
            "approve always",
            "izinkan selalu",
            "allow for all chats",
        ] {
            assert!(init.contains(synonym), "missing synonym {synonym}");
        }
        assert!(!init.contains("[0-9]{6,}"), "long numbers must not mask");
        let click = click_script(
            "abc123",
            "Allow Muse to open example.com?",
            false,
            true,
            false,
            7,
        );
        assert!(click.contains("isCheckout(card.text)"));
        // Destructive wording past the 600-char summary cap must
        // still gate at click time, on the full card text.
        assert!(click.contains("isDestructive(card.text)"));
        assert!(click.contains("readOnlyGuard && WRITE.test"));
        assert!(click.contains("var approveAll = false"));
        assert!(click.contains("if (!approveAll)"));
        // Approve-ALL click script: guards present but skipped,
        // fingerprint/probe/enabled/one-click checks untouched.
        let click_all = click_script("abc123", "Pay Rp150.000 now?", false, false, true, 0);
        assert!(click_all.contains("var approveAll = true"));
        assert!(click_all.contains("if (!approveAll)"));
        assert!(click_all.contains("card.fingerprint !== target"));
        assert!(click_all.contains("probe && card.text.indexOf(probe) < 0"));
        assert!(click_all.contains("__museDeckAutoApprove') !== '1'"));
        assert!(click_all.contains("markClicked(window.__museDeckAutoApproveClicked, target"));
        assert!(click.contains("delete"));
        assert!(click.contains("hapus permanen"));
        assert!(click.contains("markClicked(window.__museDeckAutoApproveClicked, target"));
        // Every native checkout keyword is also in the page copy.
        for keyword in CHECKOUT_KEYWORDS {
            assert!(init.contains(keyword), "page script missing {keyword}");
        }
    }
}
