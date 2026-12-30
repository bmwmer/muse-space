//! Importing/exporting the user's own Muse session cookies for one
//! account.
//!
//! A session cookie is effectively the account key, so this module
//! is deliberately narrow: only cookies for muse.ai (or a
//! subdomain) are accepted, the parsed list is stored in the
//! encrypted vault per account, injection targets only that
//! account's webview, and removal deletes both the stored copy and
//! the cookies in the webview. The UI warns in plain language before
//! accepting a paste. Cookie values never reach the frontend, logs
//! or diagnostics.
//!
//! Session files move one account's session between devices: a JSON
//! envelope encrypted with a user-chosen password (PBKDF2-HMAC-
//! SHA256, 600k iterations, AES-256-GCM with the envelope fields as
//! AAD). The format is shared byte-for-byte with the Android app:
//! `{magic:"muse-deck-session",version:1,kdf:"pbkdf2-hmac-sha256",
//! iterations:600000,salt:b64 16B,nonce:b64 12B,ciphertext:b64}` and
//! payload `{app:"muse-deck",kind:"account-session",version:1,
//! exportedAt,accountName,cookies:[{name,value,domain,path,secure,
//! httpOnly,sameSite,expiresUnix,hostOnly?}]}` (`hostOnly` is
//! optional: absent in files from older versions, where `domain`
//! alone meant a domain cookie). Do not change field names, the
//! KDF, or the AAD shape without changing both platforms.
//!
//! Canonical shared limits (the stricter side wins, both
//! platforms): at most 64 cookies, name 128, value 8192 bytes
//! with no whitespace/control/semicolon, path 1024, password
//! 12..=1024 Unicode scalars, accountName sanitized non-empty
//! (fallback "Account") at most 200 scalars, exportedAt in
//! (0, now + 7 days], encrypted file at most 256 KiB. Export
//! refuses rather than writing a file the other side would
//! reject.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const SESSION_MAGIC: &str = "muse-deck-session";
pub const SESSION_KDF: &str = "pbkdf2-hmac-sha256";
pub const SESSION_ITERATIONS: u32 = 600_000;
/// Import refuses weaker files than we write, and caps the work a
/// crafted file can make the KDF do.
pub const SESSION_MIN_ITERATIONS: u32 = 600_000;
pub const SESSION_MAX_ITERATIONS: u32 = 2_000_000;
pub const SESSION_MAX_FILE_BYTES: usize = 256 * 1024;
pub const SESSION_MIN_PASSWORD_CHARS: usize = 12;
pub const SESSION_MAX_PASSWORD_CHARS: usize = 1024;
/// Canonical shared cookie limits (see module docs): a file
/// either platform exports is importable on the other.
pub const MAX_COOKIES: usize = 64;
pub const MAX_COOKIE_NAME_CHARS: usize = 128;
pub const MAX_COOKIE_VALUE_BYTES: usize = 8192;
pub const MAX_COOKIE_PATH_CHARS: usize = 1024;
pub const MAX_ACCOUNT_NAME_CHARS: usize = 200;
/// 2100-01-01; a cookie expiry past this is crafted, not real.
const MAX_EXPIRES_UNIX: i64 = 4_102_444_800;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredCookie {
    pub name: String,
    pub value: String,
    /// Always muse.ai or a subdomain; enforced at parse time.
    pub domain: String,
    pub path: String,
    /// Optional attributes, added for session files. Missing (a
    /// cookie stored by an older version / paste import) keeps the
    /// historical apply behaviour: Secure + HttpOnly + SameSite=Lax,
    /// session lifetime. Present values are respected as-is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secure: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_only: Option<bool>,
    /// Double option: outer `None` = attribute never recorded
    /// (legacy, apply Lax); `Some(None)` = explicitly unspecified
    /// in a session file (apply no SameSite); `Some(Some(v))` =
    /// "lax" | "strict" | "none".
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_same_site"
    )]
    pub same_site: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_unix: Option<i64>,
    /// `Some(true)` = host-only cookie for `domain` (no Domain
    /// attribute; subdomains do not receive it). `Some(false)` =
    /// domain cookie. `None` = recorded before this field existed:
    /// historically applied as a domain cookie, except `__Host-`
    /// names, which are host-only by definition.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_only: Option<bool>,
}

fn deserialize_same_site<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // Field present (null or string): wrap so present-null stays
    // distinguishable from a missing legacy field.
    Ok(Some(Option::<String>::deserialize(deserializer)?))
}

impl StoredCookie {
    /// A cookie with no recorded attributes (paste import): the
    /// historical Secure/HttpOnly/Lax apply defaults apply.
    pub fn basic(name: String, value: String, domain: String, path: String) -> Self {
        Self {
            name,
            value,
            domain,
            path,
            secure: None,
            http_only: None,
            same_site: None,
            expires_unix: None,
            host_only: None,
        }
    }

    pub fn is_host_prefixed(&self) -> bool {
        self.name.to_ascii_lowercase().starts_with("__host-")
    }

    /// Effective host-only flag: a recorded value wins; legacy
    /// cookies keep the historical domain-cookie apply, except
    /// `__Host-`, which browsers only accept host-only.
    pub fn host_only_or_default(&self) -> bool {
        self.host_only.unwrap_or_else(|| self.is_host_prefixed())
    }

    pub fn secure_or_default(&self) -> bool {
        self.secure.unwrap_or(true)
    }

    pub fn http_only_or_default(&self) -> bool {
        self.http_only.unwrap_or(true)
    }

    /// Effective SameSite for export: legacy cookies are applied as
    /// Lax, so that is what a session file must carry for them.
    fn export_same_site(&self) -> Option<String> {
        match &self.same_site {
            None => Some("lax".to_string()),
            Some(value) => value.clone(),
        }
    }

    fn is_expired(&self, now_unix: i64) -> bool {
        self.expires_unix.is_some_and(|expires| expires <= now_unix)
    }

    /// Jar identity: a host-only cookie and a domain cookie with
    /// the same name/domain/path coexist in a real cookie jar.
    pub fn dedupe_key(&self) -> (String, String, String, bool) {
        (
            self.name.clone(),
            normalize_domain(&self.domain),
            self.path.clone(),
            self.host_only_or_default(),
        )
    }
}

pub fn vault_key(account_id: &str) -> String {
    format!("cookie:{account_id}")
}

fn err(lang: &str, en: &str, id: &str) -> String {
    if lang == "id" {
        id.to_string()
    } else {
        en.to_string()
    }
}

fn valid_cookie_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_COOKIE_NAME_CHARS
        && name.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(
                    c,
                    '-' | '_'
                        | '.'
                        | '!'
                        | '#'
                        | '$'
                        | '%'
                        | '&'
                        | '\''
                        | '*'
                        | '+'
                        | '^'
                        | '`'
                        | '|'
                        | '~'
                )
        })
}

pub fn normalize_domain(domain: &str) -> String {
    domain
        .trim()
        .trim_start_matches('.')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

pub fn allowed_domain(domain: &str) -> bool {
    let domain = normalize_domain(domain);
    // Labels must be plain hostname labels: a stored/backup cookie
    // must not smuggle spaces or controls into the cookie jar.
    let labels_ok = domain.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    });
    labels_ok && (domain == "muse.ai" || domain.ends_with(".muse.ai"))
}

/// One cookie's shape + attribute rules, shared by stored-cookie
/// revalidation and session-file import, at the canonical shared
/// limits. Prefix rules (__Secure-/__Host-) and the SameSite=None
/// requires Secure rule judge the *effective* Secure flag, so a
/// legacy cookie with no recorded attributes (applied Secure by
/// default) validates, while one recorded insecure does not.
fn cookie_shape_ok(cookie: &StoredCookie) -> bool {
    let value_ok = !cookie.value.is_empty()
        && cookie.value.len() <= MAX_COOKIE_VALUE_BYTES
        && !cookie
            .value
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == ';');
    let path_ok = cookie.path.starts_with('/')
        && cookie.path.len() <= MAX_COOKIE_PATH_CHARS
        && !cookie
            .path
            .chars()
            .any(|c| c.is_control() || c == ';' || c == ' ');
    if !valid_cookie_name(&cookie.name)
        || !value_ok
        || !path_ok
        || cookie.domain.len() > 253
        || !allowed_domain(&cookie.domain)
    {
        return false;
    }
    if let Some(Some(same_site)) = &cookie.same_site {
        if !matches!(same_site.as_str(), "lax" | "strict" | "none") {
            return false;
        }
        // Browsers reject SameSite=None without Secure; importing
        // one would silently not apply.
        if same_site == "none" && !cookie.secure_or_default() {
            return false;
        }
    }
    if let Some(expires) = cookie.expires_unix {
        if expires <= 0 || expires > MAX_EXPIRES_UNIX {
            return false;
        }
    }
    let lower_name = cookie.name.to_ascii_lowercase();
    if (lower_name.starts_with("__secure-") || lower_name.starts_with("__host-"))
        && !cookie.secure_or_default()
    {
        return false;
    }
    // __Host- additionally demands path / and host-only; a
    // recorded domain-cookie flag can never apply as __Host-.
    if lower_name.starts_with("__host-") && (cookie.path != "/" || cookie.host_only == Some(false))
    {
        return false;
    }
    true
}

/// Validate cookies read back from storage (vault / backup import)
/// before injection. Parse-time checks alone are not enough: a
/// crafted backup could otherwise plant a cookie for any domain
/// into an account profile, bypassing the muse.ai-only rule.
pub fn validate_stored(cookies: &[StoredCookie]) -> Result<(), String> {
    if cookies.is_empty() || cookies.len() > MAX_COOKIES {
        return Err("The stored cookie list is not usable. Remove it and import again.".into());
    }
    let mut seen: HashSet<(String, String, String, bool)> = HashSet::new();
    for cookie in cookies {
        if !cookie_shape_ok(cookie) || !seen.insert(cookie.dedupe_key()) {
            return Err(
                "A stored cookie is not a valid muse.ai cookie. Remove it and import again.".into(),
            );
        }
    }
    Ok(())
}

/// Parse a pasted cookie export. Two shapes are accepted:
/// - header style: `name=value; name2=value2`
/// - JSON array export: `[{"name": "...", "value": "...",
///   "domain": ".muse.ai", "path": "/"}]`
///
/// Anything for another domain is refused outright.
pub fn parse_cookie_paste(text: &str, lang: &str) -> Result<Vec<StoredCookie>, String> {
    let text = text.trim();
    if text.is_empty() || text.len() > 64 * 1024 {
        return Err(err(
            lang,
            "Paste your Muse session cookie first (name=value pairs, or a JSON cookie export).",
            "Tempel cookie sesi Muse kamu dulu (pasangan name=value, atau ekspor cookie JSON).",
        ));
    }
    let mut cookies: Vec<StoredCookie> = Vec::new();
    if text.starts_with('[') {
        let value: serde_json::Value = serde_json::from_str(text).map_err(|_| {
            err(
                lang,
                "That JSON cookie export could not be read. Paste name=value pairs instead, or export again.",
                "Ekspor cookie JSON itu tidak bisa dibaca. Tempel pasangan name=value saja, atau ekspor ulang.",
            )
        })?;
        let Some(items) = value.as_array() else {
            return Err(err(
                lang,
                "That JSON is not a cookie export list.",
                "JSON itu bukan daftar ekspor cookie.",
            ));
        };
        for item in items {
            let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let value = item.get("value").and_then(|v| v.as_str()).unwrap_or("");
            let domain = item
                .get("domain")
                .and_then(|v| v.as_str())
                .unwrap_or("muse.ai");
            let path = item.get("path").and_then(|v| v.as_str()).unwrap_or("/");
            if !allowed_domain(domain) {
                return Err(err(
                    lang,
                    "That export contains cookies for another site. Only muse.ai cookies can be imported here — export just those.",
                    "Ekspor itu berisi cookie situs lain. Hanya cookie muse.ai yang bisa diimpor di sini — ekspor yang itu saja.",
                ));
            }
            if valid_cookie_name(name) && !value.is_empty() {
                // A leading dot is the domain-cookie spelling in
                // cookie exports; without it the cookie was
                // host-only and must not widen to subdomains.
                let mut cookie = StoredCookie::basic(
                    name.to_string(),
                    value.to_string(),
                    normalize_domain(domain),
                    if path.starts_with('/') {
                        path.to_string()
                    } else {
                        "/".to_string()
                    },
                );
                cookie.host_only = Some(!domain.trim().starts_with('.'));
                cookies.push(cookie);
            }
        }
    } else {
        for pair in text.split(';') {
            let pair = pair.trim();
            if pair.is_empty() {
                continue;
            }
            if matches!(pair.to_ascii_lowercase().as_str(), "secure" | "httponly") {
                continue;
            }
            let Some((name, value)) = pair.split_once('=') else {
                return Err(err(
                    lang,
                    "That paste is not in name=value form. Copy the cookie header value, e.g. session=abc123; other=xyz.",
                    "Tempelan itu bukan bentuk name=value. Salin nilai header cookie-nya, contoh session=abc123; other=xyz.",
                ));
            };
            let name = name.trim();
            let value = value.trim().trim_matches('"');
            // Header attributes from a Set-Cookie paste are not
            // cookies themselves; skip them instead of importing junk.
            if matches!(
                name.to_ascii_lowercase().as_str(),
                "path" | "domain" | "expires" | "max-age" | "samesite" | "secure" | "httponly"
            ) {
                continue;
            }
            if !valid_cookie_name(name) || value.is_empty() {
                return Err(err(
                    lang,
                    "One of those cookie pairs does not look right. Check the paste and try again.",
                    "Salah satu pasangan cookie itu sepertinya salah. Cek tempelannya lalu coba lagi.",
                ));
            }
            // A header paste carries no Domain attribute: the
            // cookie is host-only for muse.ai, never widened to
            // subdomains (and __Host- requires exactly this).
            let mut cookie = StoredCookie::basic(
                name.to_string(),
                value.to_string(),
                "muse.ai".to_string(),
                "/".to_string(),
            );
            cookie.host_only = Some(true);
            cookies.push(cookie);
        }
    }
    if cookies.is_empty() || cookies.len() > MAX_COOKIES {
        return Err(err(
            lang,
            "No usable muse.ai cookies were found in that paste.",
            "Tidak ada cookie muse.ai yang bisa dipakai dari tempelan itu.",
        ));
    }
    if validate_stored(&cookies).is_err() {
        return Err(err(
            lang,
            "One of those cookies does not look right. Check the paste and try again.",
            "Salah satu cookie itu sepertinya salah. Cek tempelannya lalu coba lagi.",
        ));
    }
    Ok(cookies)
}

// ------------------------------------------------- session files

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionCookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    secure: bool,
    http_only: bool,
    same_site: Option<String>,
    expires_unix: Option<i64>,
    /// Optional for files from older versions (absent = domain
    /// cookie, the historical apply). New exports record it
    /// whenever it is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    host_only: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionPayload {
    app: String,
    kind: String,
    version: u32,
    exported_at: i64,
    account_name: String,
    cookies: Vec<SessionCookie>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionFile {
    magic: String,
    version: u32,
    kdf: String,
    iterations: u32,
    salt: String,
    nonce: String,
    ciphertext: String,
}

fn session_aad(iterations: u32, salt_b64: &str, nonce_b64: &str) -> Vec<u8> {
    // Shared format, byte for byte: envelope fields separated by
    // NUL + space, actual iteration count interpolated.
    format!("{SESSION_MAGIC}\0 1\0 {SESSION_KDF}\0 {iterations}\0 {salt_b64}\0 {nonce_b64}")
        .into_bytes()
}

/// Read tolerance: the same fields joined by bare NUL. Both forms
/// are GCM-tag-verified, so accepting either on import weakens
/// nothing and keeps files readable whichever separator spelling
/// the exporting platform used. Export always writes session_aad.
fn session_aad_nul_only(iterations: u32, salt_b64: &str, nonce_b64: &str) -> Vec<u8> {
    format!("{SESSION_MAGIC}\01\0{SESSION_KDF}\0{iterations}\0{salt_b64}\0{nonce_b64}").into_bytes()
}

/// HMAC-SHA256 with the padded-key states precomputed: PBKDF2
/// reuses one password for every iteration, so cloning the two
/// template hashers saves re-hashing the key pads 600k times.
struct HmacSha256 {
    inner: sha2::Sha256,
    outer: sha2::Sha256,
}

impl HmacSha256 {
    fn new(key: &[u8]) -> Self {
        use sha2::Digest;
        let mut key_block = [0u8; 64];
        if key.len() > 64 {
            let hashed = sha2::Sha256::digest(key);
            key_block[..32].copy_from_slice(&hashed);
        } else {
            key_block[..key.len()].copy_from_slice(key);
        }
        let mut inner = sha2::Sha256::new();
        inner.update(key_block.map(|b| b ^ 0x36));
        let mut outer = sha2::Sha256::new();
        outer.update(key_block.map(|b| b ^ 0x5c));
        Self { inner, outer }
    }

    fn mac(&self, parts: &[&[u8]]) -> [u8; 32] {
        use sha2::Digest;
        let mut inner = self.inner.clone();
        for part in parts {
            inner.update(part);
        }
        let mut outer = self.outer.clone();
        outer.update(inner.finalize());
        outer.finalize().into()
    }
}

/// PBKDF2-HMAC-SHA256, 32-byte output (one block). Implemented on
/// the sha2 crate already in the tree (isolation.rs HMACs the same
/// way); pinned by RFC 7914 vectors in the tests below.
fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let hmac = HmacSha256::new(password);
    let mut u = hmac.mac(&[salt, &1u32.to_be_bytes()]);
    let mut out = u;
    for _ in 1..iterations {
        u = hmac.mac(&[&u]);
        for (byte, next) in out.iter_mut().zip(u.iter()) {
            *byte ^= next;
        }
    }
    out
}

/// Password length in Unicode scalars (`chars`), 12..=1024, the
/// same count on both platforms (UTF-16 units would count an
/// astral character twice).
pub fn check_session_password(password: &str, lang: &str) -> Result<(), String> {
    let scalars = password.chars().count();
    if scalars < SESSION_MIN_PASSWORD_CHARS {
        return Err(err(
            lang,
            "Use a session-file password of at least 12 characters.",
            "Pakai password file sesi minimal 12 karakter.",
        ));
    }
    if scalars > SESSION_MAX_PASSWORD_CHARS {
        return Err(err(
            lang,
            "That session-file password is too long (at most 1024 characters).",
            "Password file sesi itu terlalu panjang (maksimal 1024 karakter).",
        ));
    }
    Ok(())
}

/// The account name a session file carries: controls stripped,
/// trimmed, at most 200 scalars, never empty ("Account"
/// fallback) — import rejects anything else, so export must
/// never write it.
pub fn sanitize_account_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_ACCOUNT_NAME_CHARS)
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        "Account".to_string()
    } else {
        cleaned.to_string()
    }
}

/// Make one cookie exportable where that can be done without
/// changing what it is: Secure forced on where the name prefix
/// or SameSite=None demands it (the apply defaults already treat
/// unknown as Secure, and a live __Secure- cookie must not drop
/// out over an unrecorded flag), __Host- pinned host-only. A
/// __Host- cookie whose path is not `/` cannot be made valid —
/// rewriting its path would change its scope — so it drops.
/// Anything still failing the canonical shape drops too.
fn normalize_for_export(cookie: &StoredCookie, now_unix: i64) -> Option<StoredCookie> {
    if cookie.is_expired(now_unix) || !allowed_domain(&cookie.domain) {
        return None;
    }
    let mut cookie = cookie.clone();
    // A leading dot in a recorded domain is the domain-cookie
    // spelling; keep that fact before normalizing it away.
    if cookie.host_only.is_none() && cookie.domain.trim().starts_with('.') {
        cookie.host_only = Some(false);
    }
    cookie.domain = normalize_domain(&cookie.domain);
    let lower_name = cookie.name.to_ascii_lowercase();
    let needs_secure = lower_name.starts_with("__secure-")
        || lower_name.starts_with("__host-")
        || matches!(&cookie.same_site, Some(Some(value)) if value == "none");
    if needs_secure {
        cookie.secure = Some(true);
    }
    if lower_name.starts_with("__host-") {
        if cookie.path != "/" {
            return None;
        }
        cookie.host_only = Some(true);
    }
    cookie_shape_ok(&cookie).then_some(cookie)
}

/// Merge the live webview cookies with the stored vault copy for
/// export, live first: live cookies are the current session and
/// are never truncated away for stale stored ones. Stored
/// cookies only fill the remaining slots up to the canonical
/// cap. More than the cap of live cookies alone is an honest
/// error — exporting a silently truncated session would sign
/// the other device in with a partial key. Empty means there is
/// no session to export.
pub fn merge_for_export(
    stored: &[StoredCookie],
    live: &[StoredCookie],
    now_unix: i64,
    lang: &str,
) -> Result<Vec<StoredCookie>, String> {
    let mut merged: Vec<StoredCookie> = Vec::new();
    let mut seen: HashSet<(String, String, String, bool)> = HashSet::new();
    for cookie in live {
        let Some(cookie) = normalize_for_export(cookie, now_unix) else {
            continue;
        };
        if seen.insert(cookie.dedupe_key()) {
            merged.push(cookie);
        }
    }
    if merged.len() > MAX_COOKIES {
        return Err(err(
            lang,
            "This account has more than 64 live Muse cookies, too many for a session file. Nothing was written.",
            "Akun ini punya lebih dari 64 cookie Muse aktif, terlalu banyak untuk file sesi. Tidak ada yang ditulis.",
        ));
    }
    for cookie in stored {
        if merged.len() >= MAX_COOKIES {
            break;
        }
        let Some(cookie) = normalize_for_export(cookie, now_unix) else {
            continue;
        };
        if seen.insert(cookie.dedupe_key()) {
            merged.push(cookie);
        }
    }
    Ok(merged)
}

fn to_session_cookie(cookie: &StoredCookie) -> SessionCookie {
    SessionCookie {
        name: cookie.name.clone(),
        value: cookie.value.clone(),
        domain: normalize_domain(&cookie.domain),
        path: cookie.path.clone(),
        secure: cookie.secure_or_default(),
        http_only: cookie.http_only_or_default(),
        same_site: cookie.export_same_site(),
        expires_unix: cookie.expires_unix,
        host_only: if cookie.is_host_prefixed() {
            Some(true)
        } else {
            cookie.host_only
        },
    }
}

/// Encrypt one account's merged cookies into a session file.
/// Callers guarantee the list is non-empty and validated
/// (merge_for_export); this re-checks rather than trusting.
pub fn encrypt_session(
    account_name: &str,
    cookies: &[StoredCookie],
    password: &str,
    exported_at: i64,
    lang: &str,
) -> Result<String, String> {
    check_session_password(password, lang)?;
    if exported_at <= 0 {
        return Err(err(
            lang,
            "The session could not be exported just now. Try again.",
            "Sesi tidak bisa diekspor saat ini. Coba lagi.",
        ));
    }
    if cookies.is_empty() {
        return Err(err(
            lang,
            "No usable Muse session was found for this account. Sign in first, then export.",
            "Tidak ada sesi Muse yang bisa dipakai untuk akun ini. Masuk dulu, lalu ekspor.",
        ));
    }
    if cookies.len() > MAX_COOKIES {
        return Err(err(
            lang,
            "This account has more than 64 Muse cookies, too many for a session file. Nothing was written.",
            "Akun ini punya lebih dari 64 cookie Muse, terlalu banyak untuk file sesi. Tidak ada yang ditulis.",
        ));
    }
    // Self-valid or nothing: a cookie outside the canonical
    // limits would make a file the other platform refuses.
    if validate_stored(cookies).is_err() {
        return Err(err(
            lang,
            "A cookie in this session is too large or not valid for a session file. Nothing was written.",
            "Ada cookie di sesi ini yang terlalu besar atau tidak valid untuk file sesi. Tidak ada yang ditulis.",
        ));
    }
    let payload = SessionPayload {
        app: "muse-deck".to_string(),
        kind: "account-session".to_string(),
        version: 1,
        exported_at,
        account_name: sanitize_account_name(account_name),
        cookies: cookies.iter().map(to_session_cookie).collect(),
    };
    let plaintext = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let mut salt = [0u8; 16];
    rand::fill(&mut salt);
    let mut nonce = [0u8; 12];
    rand::fill(&mut nonce);
    let text = encrypt_session_with(&plaintext, password, &salt, &nonce)?;
    if text.len() > SESSION_MAX_FILE_BYTES {
        return Err(err(
            lang,
            "This session is too large for a session file (over 256 KiB). Nothing was written.",
            "Sesi ini terlalu besar untuk file sesi (lebih dari 256 KiB). Tidak ada yang ditulis.",
        ));
    }
    Ok(text)
}

fn encrypt_session_with(
    plaintext: &[u8],
    password: &str,
    salt: &[u8; 16],
    nonce: &[u8; 12],
) -> Result<String, String> {
    use aes_gcm::aead::{Aead, KeyInit, Payload};
    let b64 = base64::engine::general_purpose::STANDARD;
    let salt_b64 = b64.encode(salt);
    let nonce_b64 = b64.encode(nonce);
    let key = pbkdf2_hmac_sha256(password.as_bytes(), salt, SESSION_ITERATIONS);
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let aad = session_aad(SESSION_ITERATIONS, &salt_b64, &nonce_b64);
    let ciphertext = cipher
        .encrypt(
            aes_gcm::Nonce::from_slice(nonce),
            Payload {
                msg: plaintext,
                aad: &aad,
            },
        )
        .map_err(|_| "Session encryption failed.".to_string())?;
    let file = SessionFile {
        magic: SESSION_MAGIC.to_string(),
        version: 1,
        kdf: SESSION_KDF.to_string(),
        iterations: SESSION_ITERATIONS,
        salt: salt_b64,
        nonce: nonce_b64,
        ciphertext: b64.encode(ciphertext),
    };
    serde_json::to_string_pretty(&file).map_err(|e| e.to_string())
}

fn decode_canonical_b64(text: &str) -> Option<Vec<u8>> {
    let b64 = base64::engine::general_purpose::STANDARD;
    let decoded = b64.decode(text).ok()?;
    // Canonical standard base64 with padding only: the AAD binds
    // the exact salt/nonce strings, so alternate encodings of the
    // same bytes are a different (invalid) file, not a variant.
    if b64.encode(&decoded) != text {
        return None;
    }
    Some(decoded)
}

/// A decrypted, validated session file: the source account name
/// (safe to show for confirmation) and its cookies (never shown).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionImport {
    pub account_name: String,
    pub cookies: Vec<StoredCookie>,
}

/// Validate a decrypted payload and convert it to stored cookies:
/// muse.ai only, attribute rules, no duplicates, expired cookies
/// dropped. Anything else rejects the whole file unchanged.
fn validate_session_payload(
    payload: SessionPayload,
    now_unix: i64,
    lang: &str,
) -> Result<SessionImport, String> {
    let invalid = || {
        err(
            lang,
            "That session file is damaged or not a Muse Deck session file. Nothing was changed.",
            "File sesi itu rusak atau bukan file sesi Muse Deck. Tidak ada yang diubah.",
        )
    };
    if payload.app != "muse-deck"
        || payload.kind != "account-session"
        || payload.version != 1
        || payload.exported_at <= 0
        || payload.exported_at > now_unix + 7 * 24 * 3600
        || payload.account_name.trim().is_empty()
        || payload.account_name.chars().count() > MAX_ACCOUNT_NAME_CHARS
        || payload.account_name.chars().any(|c| c.is_control())
        || payload.cookies.is_empty()
        || payload.cookies.len() > MAX_COOKIES
    {
        return Err(invalid());
    }
    let mut seen: HashSet<(String, String, String, bool)> = HashSet::new();
    let mut cookies: Vec<StoredCookie> = Vec::new();
    for item in payload.cookies {
        // Older files have no hostOnly: a leading dot still marks
        // a domain cookie, and __Host- is host-only by definition.
        let host_only = match item.host_only {
            Some(value) => Some(value),
            None if item.domain.trim().starts_with('.') => Some(false),
            None if item.name.to_ascii_lowercase().starts_with("__host-") => Some(true),
            None => None,
        };
        let cookie = StoredCookie {
            name: item.name,
            value: item.value,
            domain: normalize_domain(&item.domain),
            path: item.path,
            secure: Some(item.secure),
            http_only: Some(item.http_only),
            same_site: Some(item.same_site),
            expires_unix: item.expires_unix,
            host_only,
        };
        if !cookie_shape_ok(&cookie) || !seen.insert(cookie.dedupe_key()) {
            return Err(invalid());
        }
        if !cookie.is_expired(now_unix) {
            cookies.push(cookie);
        }
    }
    if cookies.is_empty() {
        return Err(err(
            lang,
            "Every cookie in that session file has expired. Export a fresh session file from the signed-in account.",
            "Semua cookie di file sesi itu sudah kedaluwarsa. Ekspor file sesi baru dari akun yang masih masuk.",
        ));
    }
    Ok(SessionImport {
        account_name: payload.account_name,
        cookies,
    })
}

/// Open a session file with its password. Wrong password and
/// tampering are the same clean error (AES-GCM cannot tell them
/// apart, and neither should we).
pub fn decrypt_session(
    text: &str,
    password: &str,
    now_unix: i64,
    lang: &str,
) -> Result<SessionImport, String> {
    use aes_gcm::aead::{Aead, KeyInit, Payload};
    let invalid = || {
        err(
            lang,
            "That file is not a Muse Deck session file (or is from a newer version). Nothing was changed.",
            "File itu bukan file sesi Muse Deck (atau dari versi yang lebih baru). Tidak ada yang diubah.",
        )
    };
    // Export never writes a password under 12 scalars, so a
    // shorter one cannot open a real file; say so plainly instead
    // of burning the KDF on it.
    check_session_password(password, lang)?;
    if text.len() > SESSION_MAX_FILE_BYTES {
        return Err(invalid());
    }
    let file: SessionFile = serde_json::from_str(text).map_err(|_| invalid())?;
    if file.magic != SESSION_MAGIC
        || file.version != 1
        || file.kdf != SESSION_KDF
        || !(SESSION_MIN_ITERATIONS..=SESSION_MAX_ITERATIONS).contains(&file.iterations)
    {
        return Err(invalid());
    }
    let salt = decode_canonical_b64(&file.salt).ok_or_else(invalid)?;
    let nonce = decode_canonical_b64(&file.nonce).ok_or_else(invalid)?;
    let ciphertext = decode_canonical_b64(&file.ciphertext).ok_or_else(invalid)?;
    // 16-byte GCM tag plus at least a minimal payload; the file cap
    // already bounds the top end.
    if salt.len() != 16 || nonce.len() != 12 || ciphertext.len() < 17 {
        return Err(invalid());
    }
    let key = pbkdf2_hmac_sha256(password.as_bytes(), &salt, file.iterations);
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let aad = session_aad(file.iterations, &file.salt, &file.nonce);
    let plaintext = cipher
        .decrypt(
            aes_gcm::Nonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad: &aad,
            },
        )
        .or_else(|_| {
            let aad = session_aad_nul_only(file.iterations, &file.salt, &file.nonce);
            cipher.decrypt(
                aes_gcm::Nonce::from_slice(&nonce),
                Payload {
                    msg: &ciphertext,
                    aad: &aad,
                },
            )
        })
        .map_err(|_| {
            err(
                lang,
                "Could not open this session file. The password is wrong or the file is damaged. Nothing was changed.",
                "File sesi ini tidak bisa dibuka. Password-nya salah atau file-nya rusak. Tidak ada yang diubah.",
            )
        })?;
    let payload: SessionPayload = serde_json::from_slice(&plaintext).map_err(|_| invalid())?;
    validate_session_payload(payload, now_unix, lang)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn basic(name: &str, value: &str) -> StoredCookie {
        StoredCookie::basic(name.into(), value.into(), "muse.ai".into(), "/".into())
    }

    #[test]
    fn header_style_paste() {
        let cookies = parse_cookie_paste("session=abc123; theme=dark", "en").unwrap();
        assert_eq!(cookies.len(), 2);
        assert_eq!(cookies[0].name, "session");
        assert_eq!(cookies[0].domain, "muse.ai");
        // Set-Cookie attributes are skipped, not imported.
        let cookies = parse_cookie_paste("session=abc; Path=/; Secure; HttpOnly", "id").unwrap();
        assert_eq!(cookies.len(), 1);
    }

    #[test]
    fn json_export_paste_and_domain_guard() {
        let ok = r#"[{"name":"session","value":"abc","domain":".muse.ai","path":"/"}]"#;
        assert_eq!(parse_cookie_paste(ok, "en").unwrap().len(), 1);
        let foreign = r#"[{"name":"session","value":"abc","domain":".example.com"}]"#;
        assert!(parse_cookie_paste(foreign, "en").is_err());
        assert!(parse_cookie_paste(foreign, "id").is_err());
    }

    #[test]
    fn stored_cookies_are_revalidated_before_injection() {
        // A crafted backup/vault entry must not plant foreign or
        // malformed cookies, bypassing the parse-time guard.
        let foreign = StoredCookie::basic(
            "session".into(),
            "abc".into(),
            "google.com".into(),
            "/".into(),
        );
        assert!(validate_stored(&[foreign]).is_err());
        let smuggled = basic("session", "abc; Domain=evil.example");
        assert!(validate_stored(&[smuggled]).is_err());
        assert!(validate_stored(&[basic("session", "abc123")]).is_ok());
        // JSON paste with a semicolon value is refused at parse too.
        let paste = r#"[{"name":"session","value":"a;b","domain":".muse.ai","path":"/"}]"#;
        assert!(parse_cookie_paste(paste, "en").is_err());
        // Duplicates in storage are not usable either.
        assert!(validate_stored(&[basic("s", "1"), basic("s", "2")]).is_err());
    }

    #[test]
    fn junk_is_refused() {
        assert!(parse_cookie_paste("", "en").is_err());
        assert!(parse_cookie_paste("just some words", "en").is_err());
        assert!(parse_cookie_paste("[not json", "id").is_err());
        assert!(parse_cookie_paste("=valueonly", "en").is_err());
    }

    #[test]
    fn stored_cookie_attrs_are_backward_compatible() {
        // A cookie stored before session files existed: no attrs,
        // historical apply defaults, and re-serializing adds none.
        let legacy: Vec<StoredCookie> =
            serde_json::from_str(r#"[{"name":"s","value":"x","domain":"muse.ai","path":"/"}]"#)
                .unwrap();
        assert_eq!(legacy[0].secure, None);
        assert!(legacy[0].secure_or_default());
        assert!(legacy[0].http_only_or_default());
        assert_eq!(legacy[0].same_site, None);
        let text = serde_json::to_string(&legacy).unwrap();
        assert!(!text.contains("secure"), "{text}");
        assert!(!text.contains("sameSite"), "{text}");
        // Explicit attrs round-trip, including sameSite: null staying
        // distinct from a missing legacy field.
        let explicit: Vec<StoredCookie> = serde_json::from_str(
            r#"[{"name":"s","value":"x","domain":"muse.ai","path":"/","secure":false,"httpOnly":false,"sameSite":null,"expiresUnix":1893456000}]"#,
        )
        .unwrap();
        assert_eq!(explicit[0].secure, Some(false));
        assert_eq!(explicit[0].same_site, Some(None));
        assert_eq!(explicit[0].expires_unix, Some(1893456000));
        let text = serde_json::to_string(&explicit).unwrap();
        assert!(text.contains(r#""sameSite":null"#), "{text}");
        let back: Vec<StoredCookie> = serde_json::from_str(&text).unwrap();
        assert_eq!(back, explicit);
    }

    #[test]
    fn pbkdf2_matches_rfc7914_vectors() {
        let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"password", b"salt", 1)),
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b"
        );
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"password", b"salt", 2)),
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43"
        );
        assert_eq!(
            hex(&pbkdf2_hmac_sha256(b"password", b"salt", 4096)),
            "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a"
        );
    }

    #[test]
    fn session_aad_shape_is_exact() {
        assert_eq!(
            session_aad(600000, "c2FsdA==", "bm9uY2U="),
            b"muse-deck-session\0 1\0 pbkdf2-hmac-sha256\0 600000\0 c2FsdA==\0 bm9uY2U=".to_vec()
        );
    }

    #[test]
    fn merge_live_wins_and_drops_expired_and_foreign() {
        let now = 1_800_000_000;
        let mut stored = vec![basic("session", "old"), basic("theme", "dark")];
        stored[0].expires_unix = Some(now + 3600);
        let mut live_session = basic("session", "new");
        live_session.domain = ".muse.ai".into();
        live_session.secure = Some(true);
        live_session.http_only = Some(true);
        live_session.same_site = Some(Some("lax".into()));
        let mut expired = basic("stale", "x");
        expired.expires_unix = Some(now - 1);
        let foreign = StoredCookie::basic("s".into(), "x".into(), "example.com".into(), "/".into());
        let merged =
            merge_for_export(&stored, &[live_session, expired, foreign], now, "en").unwrap();
        assert_eq!(merged.len(), 2);
        let session = merged.iter().find(|c| c.name == "session").unwrap();
        assert_eq!(session.value, "new");
        assert_eq!(session.domain, "muse.ai");
        assert!(merged.iter().all(|c| c.name != "stale"));
    }

    fn payload_with(cookies: Vec<SessionCookie>) -> SessionPayload {
        SessionPayload {
            app: "muse-deck".into(),
            kind: "account-session".into(),
            version: 1,
            exported_at: 1_800_000_000,
            account_name: "Work".into(),
            cookies,
        }
    }

    fn session_cookie(name: &str, domain: &str) -> SessionCookie {
        SessionCookie {
            name: name.into(),
            value: "secret-value".into(),
            domain: domain.into(),
            path: "/".into(),
            secure: true,
            http_only: true,
            same_site: Some("lax".into()),
            expires_unix: Some(1_900_000_000),
            host_only: None,
        }
    }

    #[test]
    fn session_payload_validation() {
        let now = 1_800_000_100;
        // Happy path incl. subdomain; attrs land on StoredCookie.
        let imported = validate_session_payload(
            payload_with(vec![
                session_cookie("session", "muse.ai"),
                session_cookie("other", "app.muse.ai"),
            ]),
            now,
            "en",
        )
        .unwrap();
        assert_eq!(imported.cookies.len(), 2);
        assert_eq!(imported.account_name, "Work");
        assert_eq!(imported.cookies[0].secure, Some(true));
        assert_eq!(imported.cookies[0].same_site, Some(Some("lax".into())));
        // Foreign domain, duplicates, SameSite=None without Secure,
        // bad sameSite, __Host- without path /: whole file refused.
        for bad in [
            vec![session_cookie("s", "example.com")],
            vec![
                session_cookie("s", "muse.ai"),
                session_cookie("s", ".muse.ai"),
            ],
            vec![{
                let mut c = session_cookie("s", "muse.ai");
                c.same_site = Some("none".into());
                c.secure = false;
                c
            }],
            vec![{
                let mut c = session_cookie("s", "muse.ai");
                c.same_site = Some("sometimes".into());
                c
            }],
            vec![{
                let mut c = session_cookie("__Host-s", "muse.ai");
                c.path = "/app".into();
                c
            }],
        ] {
            assert!(validate_session_payload(payload_with(bad), now, "en").is_err());
        }
        // Expired cookies drop; all-expired is its own honest error.
        let mut expired = session_cookie("old", "muse.ai");
        expired.expires_unix = Some(now - 1);
        let imported = validate_session_payload(
            payload_with(vec![expired.clone(), session_cookie("s", "muse.ai")]),
            now,
            "en",
        )
        .unwrap();
        assert_eq!(imported.cookies.len(), 1);
        let err = validate_session_payload(payload_with(vec![expired]), now, "en").unwrap_err();
        assert!(err.contains("expired"), "{err}");
        // Wrong app/kind/version and oversized lists refuse.
        let mut wrong = payload_with(vec![session_cookie("s", "muse.ai")]);
        wrong.kind = "backup".into();
        assert!(validate_session_payload(wrong, now, "id").is_err());
        let many: Vec<SessionCookie> = (0..65)
            .map(|i| session_cookie(&format!("c{i}"), "muse.ai"))
            .collect();
        assert!(validate_session_payload(payload_with(many), now, "en").is_err());
    }

    #[test]
    fn session_file_known_answer_from_independent_impl() {
        // Generated with Node crypto (pbkdf2Sync sha256 + aes-256-gcm
        // with the spec AAD), salt 00..0f, nonce 00..0b, password
        // "correct horse battery": decrypting it here proves the
        // shared format, not just our own round-trip.
        let text = r#"{"magic":"muse-deck-session","version":1,"kdf":"pbkdf2-hmac-sha256","iterations":600000,"salt":"AAECAwQFBgcICQoLDA0ODw==","nonce":"AAECAwQFBgcICQoL","ciphertext":"UeyqPZOS0QK74L+qYF3jl1FuLDgPGWpG3PydXasHaL0kP006lIJWwupAglV1oTavrQEAjyKHDYDV024v5MqegxSAK7IgQ9OHm4KbAWHKw+tPPEp5DP0eikB/2CCTdPiS4IcoGlpfxf2rQOFdBHn3gcPNZX2XLsAjitC9WXWlrYoqr7SBsOe6Xn8KhFNsAWkdeqJBBnj2XNILMzQesiqoKrBFS6MraM95T4z4kp+SdoCaEpzhQU5i8pd4E2WtKknB64ovpeVZ1Bpvo3Wmjf6i4k845gXOJ60RE+y6f0apgm45EGhXzDPR0I7AcVcqSI/v33S3q/VnKY3jQn3NO07ZQF6flGKGeuU217vZPILHPrpSUbcJfAIoFbgW"}"#;
        let imported = decrypt_session(text, "correct horse battery", 1_800_000_100, "en").unwrap();
        assert_eq!(imported.cookies.len(), 1);
        assert_eq!(imported.cookies[0].name, "session");
        assert_eq!(imported.cookies[0].value, "super-secret-value");
        assert_eq!(imported.cookies[0].expires_unix, Some(1_900_000_000));
    }

    #[test]
    fn session_file_nul_only_aad_is_readable() {
        // Same Node-generated payload as the known-answer test but
        // with bare-NUL AAD separators: import tolerates both
        // spellings, export writes the NUL + space form.
        let text = r#"{"magic":"muse-deck-session","version":1,"kdf":"pbkdf2-hmac-sha256","iterations":600000,"salt":"AAECAwQFBgcICQoLDA0ODw==","nonce":"AAECAwQFBgcICQoL","ciphertext":"UeyqPZOS0QK74L+qYF3jl1FuLDgPGWpG3PydXasHaL0kP006lIJWwupAglV1oTavrQEAjyKHDYDV024v5MqegxSAK7IgQ9OHm4KbAWHKw+tPPEp5DP0eikB/2CCTdPiS4IcoGlpfxf2rQOFdBHn3gcPNZX2XLsAjitC9WXWlrYoqr7SBsOe6Xn8KhFNsAWkdeqJBBnj2XNILMzQesiqoKrBFS6MraM95T4z4kp+SdoCaEpzhQU5i8pd4E2WtKknB64ovpeVZ1Bpvo3Wmjf6i4k845gXOJ60RE+y6f0apgm45EGhXzDPR0I7AcVcqSI/v33S3q/VnKY3jQn3NO07ZQF6flGKGeuU217sf45Sn8nEUjZHiHA/Bcq9H"}"#;
        let imported = decrypt_session(text, "correct horse battery", 1_800_000_100, "en").unwrap();
        assert_eq!(imported.cookies[0].value, "super-secret-value");
    }

    #[test]
    fn session_file_roundtrip_wrong_password_and_tamper() {
        let now = 1_800_000_100;
        let mut cookie = basic("session", "super-secret-value");
        cookie.secure = Some(true);
        cookie.http_only = Some(true);
        cookie.same_site = Some(Some("strict".into()));
        cookie.expires_unix = Some(1_900_000_000);
        // Short passwords never encrypt.
        assert!(encrypt_session("Work", &[cookie.clone()], "short", now, "en").is_err());
        let text = encrypt_session(
            "Work",
            &[cookie],
            "correct horse battery",
            1_800_000_000,
            "en",
        )
        .unwrap();
        // Envelope shape is exact and carries no plaintext.
        let file: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(file["magic"], "muse-deck-session");
        assert_eq!(file["version"], 1);
        assert_eq!(file["kdf"], "pbkdf2-hmac-sha256");
        assert_eq!(file["iterations"], 600000);
        assert!(!text.contains("super-secret-value"));
        assert!(!text.contains("Work"));
        let back = decrypt_session(&text, "correct horse battery", now, "en").unwrap();
        assert_eq!(back.cookies.len(), 1);
        assert_eq!(back.account_name, "Work");
        assert_eq!(back.cookies[0].value, "super-secret-value");
        assert_eq!(back.cookies[0].same_site, Some(Some("strict".into())));
        // Wrong password: clean error, nothing about the contents.
        let err = decrypt_session(&text, "wrong password here", now, "en").unwrap_err();
        assert!(err.contains("password is wrong"), "{err}");
        // Tampered ciphertext fails the same way.
        let tampered = text.replacen("ciphertext\": \"", "ciphertext\": \"AAAA", 1);
        assert!(decrypt_session(&tampered, "correct horse battery", now, "en").is_err());
        // Weakened iterations / wrong magic refuse before any KDF.
        let weakened = text.replace("\"iterations\": 600000", "\"iterations\": 1000");
        assert!(decrypt_session(&weakened, "correct horse battery", now, "en").is_err());
        assert!(decrypt_session("not json", "whatever123456", now, "id").is_err());
        assert!(decrypt_session(&"x".repeat(SESSION_MAX_FILE_BYTES + 1), "pw", now, "en").is_err());
        // Decrypt enforces the same 12-scalar floor as export.
        let err = decrypt_session(&text, "short", now, "en").unwrap_err();
        assert!(err.contains("at least 12"), "{err}");
    }

    #[test]
    fn canonical_limits_are_the_stricter_shared_ones() {
        let now = 1_800_000_100;
        // Name 128 ok, 129 refused; value 8192 bytes ok, 8193 and
        // whitespace refused; path 1024 ok, 1025 refused.
        assert!(validate_stored(&[basic(&"n".repeat(128), "x")]).is_ok());
        assert!(validate_stored(&[basic(&"n".repeat(129), "x")]).is_err());
        assert!(validate_stored(&[basic("s", &"v".repeat(8192))]).is_ok());
        assert!(validate_stored(&[basic("s", &"v".repeat(8193))]).is_err());
        assert!(validate_stored(&[basic("s", "a b")]).is_err());
        let mut cookie = basic("s", "x");
        cookie.path = format!("/{}", "p".repeat(1023));
        assert!(validate_stored(&[cookie.clone()]).is_ok());
        cookie.path = format!("/{}", "p".repeat(1024));
        assert!(validate_stored(&[cookie]).is_err());
        // 64 cookies ok, 65 refused everywhere.
        let many: Vec<StoredCookie> = (0..64).map(|i| basic(&format!("c{i}"), "x")).collect();
        assert!(validate_stored(&many).is_ok());
        let mut too_many = many.clone();
        too_many.push(basic("c64", "x"));
        assert!(validate_stored(&too_many).is_err());
        let err =
            encrypt_session("Work", &too_many, "correct horse battery", now, "en").unwrap_err();
        assert!(err.contains("more than 64"), "{err}");
        // Password scalars, not UTF-16 units: 12 astral chars pass,
        // 1025 scalars refuse.
        assert!(check_session_password(&"🔑".repeat(12), "en").is_ok());
        assert!(check_session_password(&"🔑".repeat(11), "en").is_err());
        assert!(check_session_password(&"a".repeat(1024), "en").is_ok());
        assert!(check_session_password(&"a".repeat(1025), "id").is_err());
        // Account name: sanitized, capped at 200 scalars, fallback.
        assert_eq!(sanitize_account_name("  Work\n\t"), "Work");
        assert_eq!(sanitize_account_name(""), "Account");
        assert_eq!(sanitize_account_name(" \u{1} "), "Account");
        assert_eq!(sanitize_account_name(&"é".repeat(250)).chars().count(), 200);
        // exportedAt must be > 0 and at most now + 7 days on import.
        let mut payload = payload_with(vec![session_cookie("s", "muse.ai")]);
        payload.exported_at = 0;
        assert!(validate_session_payload(payload, now, "en").is_err());
        let mut payload = payload_with(vec![session_cookie("s", "muse.ai")]);
        payload.exported_at = now + 7 * 24 * 3600 + 1;
        assert!(validate_session_payload(payload, now, "en").is_err());
        let mut payload = payload_with(vec![session_cookie("s", "muse.ai")]);
        payload.account_name = "x".repeat(201);
        assert!(validate_session_payload(payload, now, "en").is_err());
        let mut payload = payload_with(vec![session_cookie("s", "muse.ai")]);
        payload.account_name = "  ".into();
        assert!(validate_session_payload(payload, now, "en").is_err());
    }

    #[test]
    fn merge_live_first_never_truncates_live() {
        let now = 1_800_000_000;
        // 65 live cookies: honest error, no partial export.
        let live: Vec<StoredCookie> = (0..65).map(|i| basic(&format!("c{i}"), "live")).collect();
        let err = merge_for_export(&[], &live, now, "en").unwrap_err();
        assert!(err.contains("more than 64 live"), "{err}");
        // Live wins its slots; stored only fills what remains.
        let live: Vec<StoredCookie> = (0..60).map(|i| basic(&format!("c{i}"), "live")).collect();
        let stored: Vec<StoredCookie> = (0..60)
            .map(|i| basic(&format!("s{i}"), "stored"))
            .chain([basic("c0", "stale")])
            .collect();
        let merged = merge_for_export(&stored, &live, now, "en").unwrap();
        assert_eq!(merged.len(), 64);
        assert_eq!(merged.iter().filter(|c| c.value == "live").count(), 60);
        assert_eq!(merged.iter().filter(|c| c.value == "stored").count(), 4);
        assert!(merged.iter().all(|c| c.value != "stale"));
    }

    #[test]
    fn legacy_prefix_cookies_normalize_or_drop_for_export() {
        let now = 1_800_000_000;
        // Legacy __Host- (no recorded attrs) at path /: made valid
        // host-only + Secure, so the exported file self-validates.
        let host = basic("__Host-session", "x");
        let merged = merge_for_export(&[host], &[], now, "en").unwrap();
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].host_only, Some(true));
        assert_eq!(merged[0].secure, Some(true));
        assert!(validate_stored(&merged).is_ok());
        // Legacy __Host- at another path cannot be made valid:
        // dropped from the export, never written invalid.
        let mut bad_path = basic("__Host-session", "x");
        bad_path.path = "/app".into();
        assert!(merge_for_export(&[bad_path], &[], now, "en")
            .unwrap()
            .is_empty());
        // __Secure- recorded insecure (unknown flag read as false
        // by an engine) is normalized, not dropped.
        let mut secure = basic("__Secure-session", "x");
        secure.secure = Some(false);
        let merged = merge_for_export(&[], &[secure], now, "en").unwrap();
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].secure, Some(true));
    }

    #[test]
    fn host_only_roundtrips_and_legacy_files_stay_domain_cookies() {
        let now = 1_800_000_100;
        let mut cookie = basic("session", "super-secret-value");
        cookie.host_only = Some(true);
        cookie.secure = Some(true);
        cookie.http_only = Some(true);
        let text =
            encrypt_session("Work", &[cookie], "correct horse battery", now - 100, "en").unwrap();
        let back = decrypt_session(&text, "correct horse battery", now, "en").unwrap();
        assert_eq!(back.cookies[0].host_only, Some(true));
        assert!(back.cookies[0].host_only_or_default());
        // Stored JSON keeps the flag; legacy JSON without it reads
        // as a domain cookie, except __Host-.
        let legacy: Vec<StoredCookie> =
            serde_json::from_str(r#"[{"name":"s","value":"x","domain":"muse.ai","path":"/"}]"#)
                .unwrap();
        assert_eq!(legacy[0].host_only, None);
        assert!(!legacy[0].host_only_or_default());
        let legacy_host: Vec<StoredCookie> = serde_json::from_str(
            r#"[{"name":"__Host-s","value":"x","domain":"muse.ai","path":"/"}]"#,
        )
        .unwrap();
        assert!(legacy_host[0].host_only_or_default());
        // Header paste is host-only; JSON paste follows the dot.
        let pasted = parse_cookie_paste("session=abc", "en").unwrap();
        assert_eq!(pasted[0].host_only, Some(true));
        let pasted = parse_cookie_paste(
            r#"[{"name":"s","value":"x","domain":".muse.ai","path":"/"}]"#,
            "en",
        )
        .unwrap();
        assert_eq!(pasted[0].host_only, Some(false));
        let pasted = parse_cookie_paste(
            r#"[{"name":"s","value":"x","domain":"app.muse.ai","path":"/"}]"#,
            "en",
        )
        .unwrap();
        assert_eq!(pasted[0].host_only, Some(true));
        // A host-only and a domain cookie with the same name/path
        // are distinct jar entries, not duplicates.
        let mut domain_cookie = basic("s", "domain");
        domain_cookie.host_only = Some(false);
        let mut host_cookie = basic("s", "host");
        host_cookie.host_only = Some(true);
        assert!(validate_stored(&[domain_cookie, host_cookie]).is_ok());
    }

    #[test]
    fn export_refuses_oversized_encrypted_file() {
        // 64 cookies at the value cap encrypt past 256 KiB: refuse
        // with an honest error instead of writing an invalid file.
        let cookies: Vec<StoredCookie> = (0..64)
            .map(|i| basic(&format!("c{i}"), &"v".repeat(8192)))
            .collect();
        let err = encrypt_session(
            "Work",
            &cookies,
            "correct horse battery",
            1_800_000_000,
            "en",
        )
        .unwrap_err();
        assert!(err.contains("too large"), "{err}");
        // Empty account name exports as the fallback, never empty.
        let text = encrypt_session(
            "  ",
            &[basic("session", "x")],
            "correct horse battery",
            1_800_000_000,
            "en",
        )
        .unwrap();
        let back = decrypt_session(&text, "correct horse battery", 1_800_000_100, "en").unwrap();
        assert_eq!(back.account_name, "Account");
    }
}
