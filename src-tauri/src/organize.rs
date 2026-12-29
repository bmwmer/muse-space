//! Folder/project organization for accounts and saved side chats.
//!
//! A folder groups accounts in the sidebar (Discord-style); deleting
//! it never deletes the accounts — they return to the ungrouped
//! list. A project holds saved side chats: {title, muse.ai link,
//! linked account}. Opening a saved chat wakes its account and
//! navigates that account's own webview — never the system browser,
//! and the fail-closed route still decides whether anything loads.
//!
//! All rules live here as pure state operations so they are unit
//! tested without Tauri. The same validation runs on load, on
//! backup import, and on the undo-restore command (the frontend
//! keeps the previous organize state and sends it back for Undo;
//! that payload is untrusted input like any other).

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MAX_FOLDERS: usize = 100;
pub const MAX_PROJECTS: usize = 100;
pub const MAX_CHATS_PER_PROJECT: usize = 500;
pub const MAX_NAME_CHARS: usize = 80;
pub const MAX_TITLE_CHARS: usize = 120;
pub const MAX_URL_CHARS: usize = 2048;
/// Free-form labels per saved chat ("penting", "riset", …).
pub const MAX_TAGS_PER_CHAT: usize = 12;
pub const MAX_TAG_CHARS: usize = 32;
/// Decision notes per project: short "we decided X because Y"
/// entries with timestamps, shown compactly on the project card.
pub const MAX_DECISIONS_PER_PROJECT: usize = 200;
pub const MAX_DECISION_CHARS: usize = 2000;
/// Manual per-chat status values. "" = not set. The radar may
/// *suggest* one of these, but only the user ever sets it — a
/// stored status is always a human decision, never a guess the
/// app wrote by itself. Stored as a plain string (not an enum)
/// so a backup from a newer/older build with an unknown value
/// can be rejected strictly on import and cleared on load,
/// instead of failing to deserialize the whole state.
pub const CHAT_STATUSES: [&str; 3] = ["running", "done", "stuck"];
/// Decision timestamps are unix seconds; anything outside
/// 1970..=2100 is damage, not a date.
pub const MAX_DECISION_TS: i64 = 4_102_444_800;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountFolder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub collapsed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedChat {
    pub id: String,
    pub title: String,
    /// https://muse.ai/... only (validated on every entry path).
    pub url: String,
    /// Linked account id. Empty means the account is gone (deleted
    /// or missing from a backup): the chat stays so the user can
    /// fix the link to another account or delete it — it is never
    /// silently dropped and never opened in a wrong account.
    #[serde(default)]
    pub account_id: String,
    /// Free-form labels, cleaned by `clean_tag`, unique per chat
    /// case-insensitively. Missing in old state/backups = none.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Manual status: "", "running", "done", or "stuck"
    /// (see CHAT_STATUSES). Missing in old data = not set.
    #[serde(default)]
    pub status: String,
}

/// One decision note on a project. `created_at`/`updated_at`
/// are unix seconds set by the backend when the user writes or
/// edits the note — never taken from the frontend.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionNote {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub chats: Vec<SavedChat>,
    /// Decision notes, oldest first as stored; the UI shows
    /// newest first. Missing in old state/backups = none.
    #[serde(default)]
    pub decisions: Vec<DecisionNote>,
}

/// Clean a folder/project name: trimmed, control-free, capped.
/// Empty after cleaning is an error the UI can show, not a silent
/// default name the user never chose.
pub fn clean_name(raw: &str) -> Result<String, String> {
    let name: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_NAME_CHARS)
        .collect();
    if name.is_empty() {
        return Err("Write a name first.".to_string());
    }
    Ok(name)
}

pub fn clean_title(raw: &str) -> Result<String, String> {
    let title: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect();
    if title.is_empty() {
        return Err("Write a title for this side chat first.".to_string());
    }
    Ok(title)
}

/// Invisible format characters that must never ride along in a
/// tag or note: zero-width joiners/spaces and bidi overrides can
/// make two different-looking labels compare equal (or one label
/// render as another), which would quietly break filtering.
fn is_format_char(c: char) -> bool {
    matches!(c,
        '\u{200b}'..='\u{200f}'
        | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{2064}'
        | '\u{feff}'
        | '\u{00ad}')
}

/// Clean one free-form tag: control/format-free, whitespace
/// collapsed, a leading "#" dropped (people type "#penting";
/// the chip draws its own #), capped at MAX_TAG_CHARS. Unlike
/// names, an over-long tag is an error, not a silent truncation
/// — truncating could merge two different tags into one.
/// Unicode letters are welcome; only invisibles are stripped.
pub fn clean_tag(raw: &str) -> Result<String, String> {
    let mut tag = String::new();
    let mut pending_space = false;
    for c in raw.chars() {
        if c.is_control() || is_format_char(c) {
            continue;
        }
        if c.is_whitespace() {
            pending_space = !tag.is_empty();
            continue;
        }
        if pending_space {
            tag.push(' ');
            pending_space = false;
        }
        tag.push(c);
    }
    let tag = tag.trim_start_matches('#').trim().to_string();
    if tag.is_empty() {
        return Err("Write a label first.".to_string());
    }
    if tag.chars().count() > MAX_TAG_CHARS {
        return Err(format!(
            "That label is too long — keep it to {MAX_TAG_CHARS} characters or fewer."
        ));
    }
    Ok(tag)
}

/// Tag identity: case-insensitive, so "Penting" and "penting"
/// are the same label (the first spelling is kept for display).
pub fn tag_key(tag: &str) -> String {
    tag.to_lowercase()
}

/// Clean a decision note: multiline text, control/format-free
/// (newlines kept), trimmed, capped. Over-long is an error the
/// UI shows with the cap, never a silent truncation of a
/// decision the user wrote.
pub fn clean_decision(raw: &str) -> Result<String, String> {
    let text: String = raw
        .chars()
        .filter(|c| *c == '\n' || (!c.is_control() && !is_format_char(*c)))
        .collect();
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("Write the decision first.".to_string());
    }
    if text.chars().count() > MAX_DECISION_CHARS {
        return Err(format!(
            "That note is too long — keep it to {MAX_DECISION_CHARS} characters or fewer."
        ));
    }
    Ok(text)
}

pub fn valid_chat_status(status: &str) -> bool {
    status.is_empty() || CHAT_STATUSES.contains(&status)
}

/// The one URL rule for saved chats: https on muse.ai itself.
/// Subdomains, credentials, non-default ports, and look-alike hosts
/// (muse.ai.evil.example) are all rejected — a saved chat must
/// never become a way to load a foreign page inside an account.
pub fn validate_muse_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_URL_CHARS {
        return Err("Paste a muse.ai link first.".to_string());
    }
    let url = url::Url::parse(raw)
        .map_err(|_| "That link does not look like a muse.ai link.".to_string())?;
    let host_ok = url
        .host_str()
        .map(|h| h.eq_ignore_ascii_case("muse.ai"))
        .unwrap_or(false);
    if url.scheme() != "https"
        || !host_ok
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some_and(|p| p != 443)
    {
        return Err("Only https://muse.ai links can be saved as side chats.".to_string());
    }
    Ok(url.to_string())
}

/// The strict URL rule for a room side-chat marker link: exactly
/// `https://muse.ai/thread/<id>` where the id is 8–64 chars of
/// `[A-Za-z0-9-]`. Unlike a saved chat (user-pasted, any muse.ai
/// page), a marker arrives inside room text written by someone
/// else, so nothing extra rides along: no query, fragment,
/// credentials, non-443 port, subdomain, trailing slash, extra
/// path segment, or percent-encoded trickery. The returned string
/// is the parser-canonical form, never the raw input.
pub fn validate_muse_thread_url(raw: &str) -> Result<String, String> {
    let invalid = || "That side-chat link is not valid.".to_string();
    // The raw shape is checked exactly, not via the URL parser:
    // WHATWG parsing silently normalizes dot segments, default
    // ports, and empty query/fragment markers, which would let
    // spellings through that are not the one canonical link.
    // No trimming either: a marker link is machine-written, so
    // anything padded or smuggled with tabs/newlines/backslashes
    // is not the link it claims to be.
    if raw.is_empty()
        || raw.len() > MAX_URL_CHARS
        || raw
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
    {
        return Err(invalid());
    }
    let (scheme, rest) = raw.split_once("://").ok_or_else(invalid)?;
    if !scheme.eq_ignore_ascii_case("https") {
        return Err(invalid());
    }
    // Authority is exactly the host, optionally with the default
    // :443 spelled out — that one check excludes credentials,
    // subdomains, look-alike/trailing-dot hosts, and other ports.
    let (authority, path) = rest.split_once('/').ok_or_else(invalid)?;
    let host = authority.strip_suffix(":443").unwrap_or(authority);
    if !host.eq_ignore_ascii_case("muse.ai") {
        return Err(invalid());
    }
    // Path is exactly thread/<id>: no trailing slash, extra
    // segment, query, or fragment can hide in the id charset.
    let thread_id = path.strip_prefix("thread/").ok_or_else(invalid)?;
    if !(8..=64).contains(&thread_id.len())
        || !thread_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err(invalid());
    }
    Ok(format!("https://muse.ai/thread/{thread_id}"))
}

fn valid_id(id: &str) -> bool {
    crate::store::safe_id_component(id) == id && !id.is_empty()
}

/// Repair organize data loaded from disk: drop duplicate/invalid
/// ids, cap counts, clean names, drop chats whose link is not a
/// muse.ai link, clear folder/chat references to missing accounts
/// (the chat itself stays, marked account-gone). Never panics on
/// hand-edited state.
pub fn sanitize(
    folders: &mut Vec<AccountFolder>,
    projects: &mut Vec<Project>,
    account_ids: &HashSet<String>,
    account_folders: &mut [(String, Option<String>)],
) {
    let mut seen: HashSet<String> = HashSet::new();
    folders.retain_mut(|folder| {
        if !valid_id(&folder.id) || !seen.insert(folder.id.clone()) {
            return false;
        }
        match clean_name(&folder.name) {
            Ok(name) => {
                folder.name = name;
                true
            }
            Err(_) => false,
        }
    });
    folders.truncate(MAX_FOLDERS);
    let folder_ids: HashSet<&str> = folders.iter().map(|f| f.id.as_str()).collect();
    for (_, folder_id) in account_folders.iter_mut() {
        if let Some(id) = folder_id {
            if !folder_ids.contains(id.as_str()) {
                *folder_id = None;
            }
        }
    }

    let mut seen_projects: HashSet<String> = HashSet::new();
    // Chats and decision notes share the one id namespace.
    let mut seen_items: HashSet<String> = HashSet::new();
    projects.retain_mut(|project| {
        if !valid_id(&project.id) || !seen_projects.insert(project.id.clone()) {
            return false;
        }
        match clean_name(&project.name) {
            Ok(name) => project.name = name,
            Err(_) => return false,
        }
        project.chats.retain_mut(|chat| {
            if !valid_id(&chat.id) || !seen_items.insert(chat.id.clone()) {
                return false;
            }
            match (clean_title(&chat.title), validate_muse_url(&chat.url)) {
                (Ok(title), Ok(url)) => {
                    chat.title = title;
                    chat.url = url;
                }
                _ => return false,
            }
            if !account_ids.contains(&chat.account_id) {
                chat.account_id = String::new();
            }
            // Labels/status are decoration on the chat, never a
            // reason to drop it: unclean tags are cleaned or
            // dropped, duplicates merge, an unknown status
            // clears to "not set".
            let mut seen_tags: HashSet<String> = HashSet::new();
            chat.tags = chat
                .tags
                .iter()
                .filter_map(|tag| clean_tag(tag).ok())
                .filter(|tag| seen_tags.insert(tag_key(tag)))
                .take(MAX_TAGS_PER_CHAT)
                .collect();
            if !valid_chat_status(&chat.status) {
                chat.status = String::new();
            }
            true
        });
        project.chats.truncate(MAX_CHATS_PER_PROJECT);
        project.decisions.retain_mut(|note| {
            if !valid_id(&note.id) || !seen_items.insert(note.id.clone()) {
                return false;
            }
            match clean_decision(&note.text) {
                Ok(text) => note.text = text,
                Err(_) => return false,
            }
            note.created_at = note.created_at.clamp(0, MAX_DECISION_TS);
            note.updated_at = note
                .updated_at
                .clamp(0, MAX_DECISION_TS)
                .max(note.created_at);
            true
        });
        // Stored oldest first: over the cap, keep the newest
        // decisions, not the oldest.
        if project.decisions.len() > MAX_DECISIONS_PER_PROJECT {
            let excess = project.decisions.len() - MAX_DECISIONS_PER_PROJECT;
            project.decisions.drain(..excess);
        }
        true
    });
    projects.truncate(MAX_PROJECTS);
}

/// Strict validation for backup import / undo-restore: structural
/// damage rejects the whole payload instead of silently dropping
/// pieces of the user's organization. Soft references (folder or
/// chat pointing at a missing account) are repaired by `sanitize`
/// afterwards, exactly like the load path.
pub fn validate_strict(folders: &[AccountFolder], projects: &[Project]) -> Result<(), String> {
    if folders.len() > MAX_FOLDERS || projects.len() > MAX_PROJECTS {
        return Err(
            "That data contains an implausible number of folders or projects. Nothing was changed."
                .to_string(),
        );
    }
    let mut ids: HashSet<&str> = HashSet::new();
    for folder in folders {
        if !valid_id(&folder.id) || !ids.insert(folder.id.as_str()) {
            return Err(
                "That data contains a duplicate or invalid folder. Nothing was changed."
                    .to_string(),
            );
        }
        clean_name(&folder.name).map_err(|_| {
            "That data contains a folder without a name. Nothing was changed.".to_string()
        })?;
    }
    for project in projects {
        if !valid_id(&project.id) || !ids.insert(project.id.as_str()) {
            return Err(
                "That data contains a duplicate or invalid project. Nothing was changed."
                    .to_string(),
            );
        }
        clean_name(&project.name).map_err(|_| {
            "That data contains a project without a name. Nothing was changed.".to_string()
        })?;
        if project.chats.len() > MAX_CHATS_PER_PROJECT {
            return Err(
                "That data contains an implausible number of saved chats. Nothing was changed."
                    .to_string(),
            );
        }
        for chat in &project.chats {
            if !valid_id(&chat.id) || !ids.insert(chat.id.as_str()) {
                return Err(
                    "That data contains a duplicate or invalid saved chat. Nothing was changed."
                        .to_string(),
                );
            }
            clean_title(&chat.title).map_err(|_| {
                "That data contains a saved chat without a title. Nothing was changed.".to_string()
            })?;
            validate_muse_url(&chat.url).map_err(|_| {
                "That data contains a saved chat that is not a muse.ai link. Nothing was changed."
                    .to_string()
            })?;
            // Labels/status strict like the rest: a crafted
            // backup must not smuggle duplicate/over-long tags
            // or an invented status past import. Our own export
            // always writes cleaned values, and old backups
            // simply have no tags/status (serde defaults).
            if chat.tags.len() > MAX_TAGS_PER_CHAT {
                return Err(
                    "That data contains a saved chat with too many labels. Nothing was changed."
                        .to_string(),
                );
            }
            let mut tag_keys: HashSet<String> = HashSet::new();
            for tag in &chat.tags {
                let clean = clean_tag(tag).map_err(|_| {
                    "That data contains an invalid label. Nothing was changed.".to_string()
                })?;
                if clean != *tag || !tag_keys.insert(tag_key(tag)) {
                    return Err(
                        "That data contains a duplicate or invalid label. Nothing was changed."
                            .to_string(),
                    );
                }
            }
            if !valid_chat_status(&chat.status) {
                return Err(
                    "That data contains a saved chat with an unknown status. Nothing was changed."
                        .to_string(),
                );
            }
        }
        if project.decisions.len() > MAX_DECISIONS_PER_PROJECT {
            return Err(
                "That data contains an implausible number of decision notes. Nothing was changed."
                    .to_string(),
            );
        }
        for note in &project.decisions {
            if !valid_id(&note.id) || !ids.insert(note.id.as_str()) {
                return Err(
                    "That data contains a duplicate or invalid decision note. Nothing was changed."
                        .to_string(),
                );
            }
            let clean = clean_decision(&note.text).map_err(|_| {
                "That data contains an invalid decision note. Nothing was changed.".to_string()
            })?;
            if clean != note.text
                || !(0..=MAX_DECISION_TS).contains(&note.created_at)
                || !(0..=MAX_DECISION_TS).contains(&note.updated_at)
                || note.updated_at < note.created_at
            {
                return Err(
                    "That data contains an invalid decision note. Nothing was changed.".to_string(),
                );
            }
        }
    }
    Ok(())
}

/// Move the item at `from` to `to` (clamped). Used for folder,
/// project, and chat ordering; out-of-range is a no-op error the
/// caller surfaces instead of corrupting the order.
pub fn reorder<T>(items: &mut Vec<T>, from: usize, to: usize) -> Result<(), String> {
    if from >= items.len() {
        return Err("That item no longer exists.".to_string());
    }
    let to = to.min(items.len() - 1);
    if from != to {
        let item = items.remove(from);
        items.insert(to, item);
    }
    Ok(())
}

/// Compare URLs for capture purposes: fragment and a trailing
/// slash do not make a different chat.
fn url_key(url: &url::Url) -> String {
    let mut key = url.clone();
    key.set_fragment(None);
    key.set_query(None);
    let text = key.to_string();
    text.strip_suffix('/').unwrap_or(&text).to_string()
}

/// First path segments that are plainly not a chat: sign-in,
/// settings/account pages, help, share snapshots, and this app's
/// own signal paths. Unknown single-word pages are also rejected
/// by the shape rule in `capture_candidate` below.
const NON_CHAT_FIRST_SEGMENTS: &[&str] = &[
    "login", "signin", "sign-in", "auth", "settings", "account", "accounts", "profile", "help",
    "support", "pricing", "download", "explore", "home", "main", "chats", "s", "share", "leak",
];

/// Decide whether the account page's current URL is the newly
/// created side chat the user asked us to track. The new-chat
/// page itself is /thread/new and a created side chat lands on
/// /thread/<id>; the rest of the rule stays shape-based so an
/// older/other chat spelling still captures:
///
/// - https on muse.ai itself (the same rule as a pasted link),
///   or — only while the loopback smoke home is active — http on
///   127.0.0.1/localhost, so the flow can be smoke-tested locally;
/// - not one of the baseline URLs (where the account was —
///   including its main chat if that was the last page — home,
///   /thread/new, and whatever it settled on after opening, so
///   a redirect back to the main chat is never filed);
/// - a path that looks like a specific chat: /thread/<id> (or
///   another at-least-two-segments spelling), or one long
///   id-like segment. The new-chat page itself (/thread/new,
///   /chat/new, …), bare section pages, and sign-in pages
///   never count, baseline or not.
///
/// Returns the URL to save (fragment stripped), or None to keep
/// waiting. A wrong guess here would file the wrong chat, so
/// anything ambiguous keeps waiting and the caller times out
/// honestly instead.
pub fn capture_candidate(raw: &str, baseline: &[String], allow_loopback: bool) -> Option<String> {
    let url = url::Url::parse(raw.trim()).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    let loopback = allow_loopback
        && url.scheme() == "http"
        && matches!(host.as_str(), "127.0.0.1" | "localhost");
    if !loopback {
        // Real captures obey exactly the saved-link rule.
        validate_muse_url(raw).ok()?;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let segments: Vec<String> = url
        .path_segments()
        .map(|parts| {
            parts
                .filter(|part| !part.is_empty())
                .map(|part| part.to_ascii_lowercase())
                .collect()
        })
        .unwrap_or_default();
    let first = segments.first()?;
    if NON_CHAT_FIRST_SEGMENTS.contains(&first.as_str()) || first.starts_with("__muse-deck") {
        return None;
    }
    // The new-chat page itself, however it is spelled. This
    // must reject /thread/new by shape, not only via baseline:
    // it has two segments, so the generic chat-shaped rule
    // below would otherwise file the empty composer page.
    // "main" is the main chat's name in the same position.
    if segments.len() == 1 && matches!(first.as_str(), "chat" | "new" | "new-chat" | "c" | "thread")
    {
        return None;
    }
    if segments.len() == 2
        && matches!(segments[1].as_str(), "new" | "new-chat" | "main")
        && matches!(first.as_str(), "chat" | "c" | "thread")
    {
        return None;
    }
    // Two segments alone is not a chat: /foo/bar section pages
    // must not be filed. Known chat spellings, or one long id.
    let chat_shaped = (segments.len() == 2 && matches!(first.as_str(), "chat" | "c" | "thread"))
        || (segments.len() == 1
            && first.len() >= 12
            && first
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    if !chat_shaped {
        return None;
    }
    let key = url_key(&url);
    let in_baseline = baseline.iter().any(|seen| {
        url::Url::parse(seen)
            .map(|seen| url_key(&seen) == key)
            .unwrap_or(false)
    });
    if in_baseline {
        return None;
    }
    let mut saved = url.clone();
    saved.set_fragment(None);
    saved.set_query(None);
    Some(saved.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(id: &str, name: &str) -> AccountFolder {
        AccountFolder {
            id: id.into(),
            name: name.into(),
            collapsed: false,
        }
    }

    fn chat(id: &str, url: &str, account: &str) -> SavedChat {
        SavedChat {
            id: id.into(),
            title: "Chat".into(),
            url: url.into(),
            account_id: account.into(),
            tags: Vec::new(),
            status: String::new(),
        }
    }

    fn project(chats: Vec<SavedChat>) -> Project {
        Project {
            id: "p1".into(),
            name: "Launch".into(),
            collapsed: false,
            chats,
            decisions: Vec::new(),
        }
    }

    #[test]
    fn muse_url_rule_is_strict() {
        assert!(validate_muse_url("https://muse.ai/chat/abc").is_ok());
        assert!(validate_muse_url(" https://muse.ai/ ").is_ok());
        for bad in [
            "http://muse.ai/chat/abc",
            "https://www.muse.ai/chat/abc",
            "https://api.muse.ai/chat/abc",
            "https://muse.ai.evil.example/chat",
            "https://evil.example/?next=muse.ai",
            "https://user:pass@muse.ai/chat",
            "https://muse.ai:8443/chat",
            "javascript:alert(1)",
            "muse.ai/chat/abc",
            "",
        ] {
            assert!(validate_muse_url(bad).is_err(), "accepted {bad}");
        }
    }

    #[test]
    fn muse_thread_url_rule_is_exact() {
        // Canonical marker links pass and come back unchanged;
        // boundary id lengths (8 and 64) are in.
        for good in [
            "https://muse.ai/thread/12345678",
            "https://muse.ai/thread/AbC-123-xYz9",
            concat!(
                "https://muse.ai/thread/",
                "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
            ),
        ] {
            assert_eq!(
                validate_muse_thread_url(good).as_deref(),
                Ok(good),
                "rejected {good}"
            );
        }
        let longest = format!("https://muse.ai/thread/{}", "a".repeat(64));
        assert!(validate_muse_thread_url(&longest).is_ok());
        // An explicit :443 is the https default and canonicalizes
        // away; every other port is rejected below.
        assert_eq!(
            validate_muse_thread_url("https://muse.ai:443/thread/12345678").as_deref(),
            Ok("https://muse.ai/thread/12345678")
        );
        // Scheme/host case is the same origin; canonicalized out.
        assert_eq!(
            validate_muse_thread_url("HTTPS://MUSE.AI/thread/12345678").as_deref(),
            Ok("https://muse.ai/thread/12345678")
        );
        let too_long = format!("https://muse.ai/thread/{}", "a".repeat(65));
        for bad in [
            // Scheme / host look-alikes and smuggling shapes.
            "http://muse.ai/thread/12345678",
            "//muse.ai/thread/12345678",
            "javascript:alert(1)",
            "data:text/html,hi",
            "https://www.muse.ai/thread/12345678",
            "https://muse.ai.evil.example/thread/12345678",
            "https://evil-muse.ai/thread/12345678",
            "https://muse.ai./thread/12345678",
            "https://muse.ai@evil.example/thread/12345678",
            "https://user:pass@muse.ai/thread/12345678",
            "https://user@muse.ai/thread/12345678",
            "https://muse.ai:8443/thread/12345678",
            "https://muse.ai:80/thread/12345678",
            "https://muse.ai:0443/thread/12345678",
            "https://muse.ai:/thread/12345678",
            "https://muse.ai:443:443/thread/12345678",
            " https://muse.ai/thread/12345678",
            "https://muse.ai/thread/12345678 ",
            "https://muse.ai\\thread\\12345678",
            "https://muse.ai\t/thread/12345678",
            // Path must be exactly /thread/<id>.
            "https://muse.ai/",
            "https://muse.ai/thread",
            "https://muse.ai/thread/",
            "https://muse.ai/thread/new",
            "https://muse.ai/chat/12345678",
            "https://muse.ai/Thread/12345678",
            "https://muse.ai/thread/12345678/",
            "https://muse.ai/thread/12345678/extra",
            "https://muse.ai//thread/12345678",
            "https://muse.ai/thread//12345678",
            "https://muse.ai/./thread/12345678",
            "https://muse.ai/thread/../thread/12345678",
            "https://muse.ai/%2e/thread/12345678",
            "https://muse.ai/thread/%2e%2e/thread/12345678",
            // Nothing rides along.
            "https://muse.ai/thread/12345678?next=/evil",
            "https://muse.ai/thread/12345678?",
            "https://muse.ai/thread/12345678#frag",
            "https://muse.ai/thread/12345678#",
            // Id charset and length.
            "https://muse.ai/thread/1234567",
            "https://muse.ai/thread/abc_def1",
            "https://muse.ai/thread/abc.def1",
            "https://muse.ai/thread/abc%2fdef1",
            "https://muse.ai/thread/%31%32%33%34%35%36%37%38",
            "https://muse.ai/thread/abc+def1",
            "https://muse.ai/thread/abc~def1",
            too_long.as_str(),
            "",
        ] {
            assert!(validate_muse_thread_url(bad).is_err(), "accepted {bad:?}");
        }
    }

    #[test]
    fn sanitize_repairs_references_and_drops_damage() {
        let mut folders = vec![
            folder("f1", "  Work  "),
            folder("f1", "Dupe"),
            folder("../evil", "Traversal"),
            folder("f2", "   "),
        ];
        let mut projects = vec![project(vec![
            chat("c1", "https://muse.ai/chat/1", "a1"),
            chat("c2", "https://evil.example/chat", "a1"),
            chat("c3", "https://muse.ai/chat/3", "gone"),
            chat("c1", "https://muse.ai/chat/dupe", "a1"),
        ])];
        projects[0].collapsed = true;
        let accounts: HashSet<String> = ["a1".to_string()].into_iter().collect();
        let mut membership = vec![
            ("a1".to_string(), Some("f1".to_string())),
            ("a2".to_string(), Some("missing".to_string())),
        ];
        sanitize(&mut folders, &mut projects, &accounts, &mut membership);
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].name, "Work");
        assert_eq!(membership[0].1.as_deref(), Some("f1"));
        assert_eq!(membership[1].1, None);
        let chats = &projects[0].chats;
        assert_eq!(chats.len(), 2);
        assert_eq!(chats[0].account_id, "a1");
        // Missing account: chat kept, reference cleared.
        assert_eq!(chats[1].id, "c3");
        assert_eq!(chats[1].account_id, "");
    }

    #[test]
    fn strict_validation_rejects_crafted_payloads() {
        let good = vec![project(vec![chat("c1", "https://muse.ai/chat/1", "a1")])];
        assert!(validate_strict(&[folder("f1", "Work")], &good).is_ok());
        // Folder/project/chat share one id namespace.
        assert!(validate_strict(&[folder("p1", "Work")], &good).is_err());
        let mut bad = good.clone();
        bad[0].chats[0].url = "https://evil.example/".into();
        assert!(validate_strict(&[], &bad).is_err());
        let mut bad = good;
        bad[0]
            .chats
            .push(chat("c1", "https://muse.ai/chat/2", "a1"));
        assert!(validate_strict(&[], &bad).is_err());
    }

    #[test]
    fn reorder_clamps_and_errors() {
        let mut items = vec!["a", "b", "c"];
        reorder(&mut items, 0, 2).unwrap();
        assert_eq!(items, ["b", "c", "a"]);
        reorder(&mut items, 2, 99).unwrap();
        assert_eq!(items, ["b", "c", "a"]);
        assert!(reorder(&mut items, 9, 0).is_err());
    }

    #[test]
    fn capture_candidate_accepts_chat_shaped_new_urls() {
        // Baseline as start_new_side_chat builds it: the
        // new-chat page, home, and where the account was
        // (here its main chat).
        let baseline = vec![
            "https://muse.ai/thread/new".to_string(),
            "https://muse.ai/".to_string(),
            "https://muse.ai/thread/11111111-2222-3333-4444-555555555555".to_string(),
        ];
        // A created side chat: /thread/<uuid>.
        assert_eq!(
            capture_candidate(
                "https://muse.ai/thread/550e8400-e29b-41d4-a716-446655440000",
                &baseline,
                false
            )
            .as_deref(),
            Some("https://muse.ai/thread/550e8400-e29b-41d4-a716-446655440000")
        );
        assert_eq!(
            capture_candidate("https://muse.ai/chat/abc-123", &baseline, false).as_deref(),
            Some("https://muse.ai/chat/abc-123")
        );
        assert_eq!(
            capture_candidate("https://muse.ai/c/xyz#frag", &baseline, false).as_deref(),
            Some("https://muse.ai/c/xyz")
        );
        // One long id-like segment counts; a short word does not.
        assert!(
            capture_candidate("https://muse.ai/78d5af70-be3f-44b8", &baseline, false).is_some()
        );
        assert!(capture_candidate("https://muse.ai/explore", &baseline, false).is_none());
    }

    #[test]
    fn capture_candidate_rejects_baseline_and_non_chat_pages() {
        let baseline = vec![
            "https://muse.ai/thread/new".to_string(),
            "https://muse.ai/".to_string(),
            // The account's main chat (its last_url).
            "https://muse.ai/thread/11111111-2222-3333-4444-555555555555/".to_string(),
            "https://muse.ai/chat/old-main/".to_string(),
        ];
        for seen in [
            "https://muse.ai/",
            "https://muse.ai",
            // Baseline, modulo trailing slash/fragment: a
            // redirect back to the main chat never captures.
            "https://muse.ai/thread/11111111-2222-3333-4444-555555555555#top",
            "https://muse.ai/chat/old-main#top",
            // New-chat page spellings and section pages.
            "https://muse.ai/thread/new",
            "https://muse.ai/thread/new/",
            "https://muse.ai/thread/new#composer",
            "https://muse.ai/thread",
            "https://muse.ai/thread/main",
            "https://muse.ai/chat",
            "https://muse.ai/chat/new",
            "https://muse.ai/new",
            "https://muse.ai/settings/profile",
            "https://muse.ai/login",
            "https://muse.ai/auth/callback",
            "https://muse.ai/s/share-slug",
            "https://muse.ai/__muse-deck-agent/working",
            // Foreign / look-alike hosts never capture.
            "https://evil.example/chat/abc",
            "https://muse.ai.evil.example/chat/abc",
            "http://muse.ai/chat/abc",
        ] {
            assert!(
                capture_candidate(seen, &baseline, false).is_none(),
                "captured {seen}"
            );
        }
    }

    #[test]
    fn capture_candidate_rejects_new_page_even_without_baseline() {
        // Shape rule, not baseline luck: if the baseline ever
        // lost /thread/new, the empty composer must still not
        // be filed as a created chat.
        assert!(capture_candidate("https://muse.ai/thread/new", &[], false).is_none());
        assert!(capture_candidate("https://muse.ai/thread/NEW", &[], false).is_none());
    }

    #[test]
    fn capture_candidate_loopback_only_for_smoke_home() {
        let baseline = vec![
            "http://127.0.0.1:8765/thread/new".to_string(),
            "http://127.0.0.1:8765/".to_string(),
        ];
        // Smoke equivalent of the real flow: /thread/new is
        // the composer, /thread/<id> is the created chat.
        assert!(capture_candidate("http://127.0.0.1:8765/thread/new", &baseline, true).is_none());
        assert!(
            capture_candidate("http://127.0.0.1:8765/thread/smoke-1", &baseline, true).is_some()
        );
        assert!(capture_candidate("http://127.0.0.1:8765/chat/smoke-1", &baseline, true).is_some());
        assert!(
            capture_candidate("http://127.0.0.1:8765/chat/smoke-1", &baseline, false).is_none()
        );
    }

    #[test]
    fn names_are_cleaned_and_capped() {
        assert_eq!(clean_name("  Work\t").unwrap(), "Work");
        assert!(clean_name("   ").is_err());
        assert_eq!(clean_name(&"x".repeat(200)).unwrap().chars().count(), 80);
        assert!(clean_title("").is_err());
    }

    #[test]
    fn tags_are_cleaned_unicode_safe_and_capped() {
        assert_eq!(clean_tag("  #Penting  ").unwrap(), "Penting");
        assert_eq!(clean_tag("riset   pasar").unwrap(), "riset pasar");
        // Unicode letters stay; invisibles that could spoof a
        // duplicate are stripped.
        assert_eq!(clean_tag("日本語\u{200b}メモ").unwrap(), "日本語メモ");
        assert_eq!(clean_tag("a\u{202e}b").unwrap(), "ab");
        assert!(clean_tag("   ").is_err());
        assert!(clean_tag("#").is_err());
        assert!(clean_tag("\u{200b}\u{feff}").is_err());
        // Over-long errors instead of truncating into a merge.
        assert!(clean_tag(&"x".repeat(MAX_TAG_CHARS)).is_ok());
        assert!(clean_tag(&"x".repeat(MAX_TAG_CHARS + 1)).is_err());
        assert_eq!(tag_key("PENTING"), tag_key("penting"));
    }

    #[test]
    fn decisions_are_cleaned_and_capped() {
        assert_eq!(
            clean_decision("  Pakai harga X.\nAlasan: Y.  ").unwrap(),
            "Pakai harga X.\nAlasan: Y."
        );
        assert!(clean_decision("  \n ").is_err());
        assert!(clean_decision(&"x".repeat(MAX_DECISION_CHARS)).is_ok());
        assert!(clean_decision(&"x".repeat(MAX_DECISION_CHARS + 1)).is_err());
    }

    #[test]
    fn old_data_without_meta_fields_still_loads() {
        // Pre-tags/status/decisions state + backup shape.
        let old: Project = serde_json::from_str(
            r#"{"id":"p1","name":"Launch","collapsed":false,
                "chats":[{"id":"c1","title":"Plan",
                "url":"https://muse.ai/chat/1","accountId":"a1"}]}"#,
        )
        .unwrap();
        assert!(old.decisions.is_empty());
        assert!(old.chats[0].tags.is_empty());
        assert_eq!(old.chats[0].status, "");
        assert!(validate_strict(&[], &[old]).is_ok());
    }

    #[test]
    fn sanitize_repairs_tags_status_and_decisions() {
        let mut c = chat("c1", "https://muse.ai/chat/1", "a1");
        c.tags = vec![
            "Penting".into(),
            "penting".into(),
            "  #riset ".into(),
            "".into(),
            "x".repeat(MAX_TAG_CHARS + 5),
        ];
        c.status = "invented".into();
        let mut p = project(vec![c]);
        p.decisions = vec![
            DecisionNote {
                id: "d1".into(),
                text: "  Keputusan A  ".into(),
                created_at: -5,
                updated_at: i64::MAX,
            },
            DecisionNote {
                id: "d1".into(),
                text: "dupe id".into(),
                created_at: 1,
                updated_at: 1,
            },
            DecisionNote {
                id: "d2".into(),
                text: "   ".into(),
                created_at: 1,
                updated_at: 1,
            },
        ];
        let accounts: HashSet<String> = ["a1".to_string()].into_iter().collect();
        let mut projects = vec![p];
        sanitize(&mut Vec::new(), &mut projects, &accounts, &mut []);
        let chat = &projects[0].chats[0];
        assert_eq!(chat.tags, ["Penting", "riset"]);
        assert_eq!(chat.status, "");
        assert_eq!(projects[0].decisions.len(), 1);
        let note = &projects[0].decisions[0];
        assert_eq!(note.text, "Keputusan A");
        assert_eq!(note.created_at, 0);
        assert_eq!(note.updated_at, MAX_DECISION_TS);
    }

    #[test]
    fn strict_validation_rejects_crafted_meta() {
        let base = || {
            let mut c = chat("c1", "https://muse.ai/chat/1", "a1");
            c.tags = vec!["penting".into()];
            c.status = "running".into();
            let mut p = project(vec![c]);
            p.decisions = vec![DecisionNote {
                id: "d1".into(),
                text: "Keputusan A".into(),
                created_at: 100,
                updated_at: 100,
            }];
            vec![p]
        };
        assert!(validate_strict(&[], &base()).is_ok());
        // Unknown status from a crafted/newer backup.
        let mut bad = base();
        bad[0].chats[0].status = "paused-ish".into();
        assert!(validate_strict(&[], &bad).is_err());
        // Duplicate tags, case-insensitively.
        let mut bad = base();
        bad[0].chats[0].tags.push("PENTING".into());
        assert!(validate_strict(&[], &bad).is_err());
        // Unclean / over-long / too many tags.
        let mut bad = base();
        bad[0].chats[0].tags = vec!["  #penting ".into()];
        assert!(validate_strict(&[], &bad).is_err());
        let mut bad = base();
        bad[0].chats[0].tags = vec!["x".repeat(MAX_TAG_CHARS + 1)];
        assert!(validate_strict(&[], &bad).is_err());
        let mut bad = base();
        bad[0].chats[0].tags = (0..=MAX_TAGS_PER_CHAT).map(|i| format!("t{i}")).collect();
        assert!(validate_strict(&[], &bad).is_err());
        // Giant decision, bad timestamps, id collision with chat.
        let mut bad = base();
        bad[0].decisions[0].text = "x".repeat(MAX_DECISION_CHARS + 1);
        assert!(validate_strict(&[], &bad).is_err());
        let mut bad = base();
        bad[0].decisions[0].updated_at = 99;
        assert!(validate_strict(&[], &bad).is_err());
        let mut bad = base();
        bad[0].decisions[0].created_at = MAX_DECISION_TS + 1;
        bad[0].decisions[0].updated_at = MAX_DECISION_TS + 1;
        assert!(validate_strict(&[], &bad).is_err());
        let mut bad = base();
        bad[0].decisions[0].id = "c1".into();
        assert!(validate_strict(&[], &bad).is_err());
        let mut bad = base();
        bad[0].decisions = (0..=MAX_DECISIONS_PER_PROJECT)
            .map(|i| DecisionNote {
                id: format!("d{i}"),
                text: "x".into(),
                created_at: 1,
                updated_at: 1,
            })
            .collect();
        assert!(validate_strict(&[], &bad).is_err());
    }
}
