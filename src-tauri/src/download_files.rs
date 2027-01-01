//! Download folder manager (desktop shell): list, open and delete
//! the files that sit directly in the download folder.
//!
//! Safety shape, deliberately narrow:
//! - The frontend only ever sends a plain file *name* (never a
//!   path) plus the folder string the backend itself handed out in
//!   the listing. That folder must still be one of the two folders
//!   the app would download into (the chosen custom folder or the
//!   system Downloads folder); anything else is refused, so a
//!   stale listing cannot act on a folder the user has since
//!   deselected, and no other directory is reachable at all.
//! - Names with path separators, drive prefixes, NUL/control
//!   characters, or `.`/`..` are refused before any filesystem
//!   touch. The candidate is then canonicalised and must be a
//!   direct child of the canonical folder, so a symlink planted
//!   in the folder cannot point an open/delete outside it.
//!   Symlinks, subfolders and special files are not listed and
//!   never deleted by "delete all".
//! - Delete is permanent (no trash/recycle step) and the UI
//!   confirms first, naming the exact files. "Delete all" sends
//!   the names that were on screen when the user confirmed, so a
//!   file that arrives a second later is not silently included.
//! - Thumbnails are served one file at a time, only for small
//!   images whose magic bytes and declared dimensions check out,
//!   so a renamed executable or a decompression bomb never
//!   reaches the shell as an `<img>`.

use base64::Engine;
use serde::Serialize;
use std::path::{Path, PathBuf};

/// Most files one listing returns. The summary still counts
/// everything; the UI says when the list was cut.
pub const MAX_LISTED: usize = 500;
/// Most names one delete call accepts (one screen of files).
const MAX_DELETE_BATCH: usize = MAX_LISTED;
/// Thumbnails are the whole file as a data URL (the shell scales
/// it with CSS), so only small images qualify.
const MAX_THUMBNAIL_BYTES: u64 = 4 * 1024 * 1024;
/// Declared-pixel ceiling: a tiny file can still declare a huge
/// canvas and exhaust memory when the webview decodes it.
const MAX_THUMBNAIL_PIXELS: u64 = 50_000_000;
/// Our own writability probe (see download::dir_writable) is
/// transient and must never show up as a downloadable file.
const PROBE_PREFIX: &str = ".muse-deck-probe-";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadFileEntry {
    pub name: String,
    pub size_bytes: u64,
    /// Modification time as Unix milliseconds; 0 when the
    /// filesystem does not report one.
    pub modified_ms: i64,
    pub is_image: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadListing {
    /// The folder these files live in, exactly as the backend
    /// resolved it. The shell echoes it back on every action.
    pub folder: String,
    /// A custom folder is chosen but unusable right now, so this
    /// is the system Downloads folder downloads would fall back
    /// to. The UI must say so instead of implying otherwise.
    pub custom_folder_unavailable: bool,
    pub files: Vec<DownloadFileEntry>,
    pub total_files: usize,
    pub total_bytes: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteOutcome {
    pub deleted: usize,
    /// Names that could not be deleted (already gone, locked by
    /// another app, permission). Never silently dropped.
    pub failed: Vec<String>,
    pub listing: DownloadListing,
}

/// Where downloads would land right now, mirroring
/// `handle_download_event`: the custom folder when it is usable
/// (exists or can be created, and is writable), else the system
/// Downloads folder. Never a temp folder: listing or deleting
/// there would be a different, dangerous promise.
pub fn resolve_folder(
    custom: Option<&str>,
    system: Option<PathBuf>,
) -> Result<(PathBuf, bool), String> {
    if let Some(custom) = custom.map(str::trim).filter(|p| !p.is_empty()) {
        let dir = PathBuf::from(custom);
        let usable = std::fs::create_dir_all(&dir).is_ok()
            && dir.is_dir()
            && crate::download::dir_writable(&dir);
        if usable {
            return Ok((dir, false));
        }
        return match system {
            Some(system) => Ok((system, true)),
            None => Err(
                "Your chosen download folder is unavailable and no system Downloads folder was found. Choose another folder in Settings."
                    .to_string(),
            ),
        };
    }
    match system {
        Some(system) => Ok((system, false)),
        None => Err(
            "No Downloads folder was found on this system. Choose a download folder in Settings."
                .to_string(),
        ),
    }
}

/// The folder an action may touch: the one the listing named,
/// but only while it is still the custom or the system folder.
/// Comparison is canonical when both sides exist, so a trailing
/// slash or a symlinked spelling of the *same* folder still
/// matches, while any other directory never does.
pub fn checked_folder(
    claimed: &str,
    custom: Option<&str>,
    system: Option<PathBuf>,
) -> Result<PathBuf, String> {
    let claimed_path = Path::new(claimed);
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(custom) = custom.map(str::trim).filter(|p| !p.is_empty()) {
        candidates.push(PathBuf::from(custom));
    }
    if let Some(system) = system {
        candidates.push(system);
    }
    for candidate in candidates {
        let same = match (
            std::fs::canonicalize(claimed_path),
            std::fs::canonicalize(&candidate),
        ) {
            (Ok(a), Ok(b)) => a == b,
            _ => claimed_path == candidate,
        };
        if same {
            return Ok(candidate);
        }
    }
    Err(
        "The download folder changed since this list was loaded. Refresh the list and try again."
            .to_string(),
    )
}

/// A plain file name, nothing else. `windows` adds the rules
/// Windows itself applies (both separators, drive/ADS colon,
/// trailing dot/space aliasing, reserved device names) so a name
/// that would mean a different file there is refused outright.
pub fn validate_name(name: &str, windows: bool) -> Result<(), String> {
    let refuse =
        || Err("That file name is not a plain name inside the download folder.".to_string());
    if name.is_empty() || name == "." || name == ".." || name.len() > 1024 {
        return refuse();
    }
    if name
        .chars()
        .any(|c| c == '/' || c == '\0' || c.is_control())
    {
        return refuse();
    }
    // A drive-relative name ("C:file") has no separator yet still
    // escapes the folder on Windows; refuse it everywhere so the
    // rule does not depend on the host that happens to run this.
    let bytes = name.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return refuse();
    }
    if windows {
        if name.contains('\\') || name.contains(':') {
            return refuse();
        }
        if name.ends_with('.') || name.ends_with(' ') {
            return refuse();
        }
        let stem = name
            .split('.')
            .next()
            .unwrap_or(name)
            .trim_end()
            .to_ascii_uppercase();
        if matches!(
            stem.as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        ) {
            return refuse();
        }
    }
    Ok(())
}

/// Resolve `name` to a real regular file directly inside
/// `folder`, or refuse. Canonicalising both sides is what stops
/// a symlink inside the folder from reaching outside it.
pub fn checked_file(folder: &Path, name: &str) -> Result<PathBuf, String> {
    validate_name(name, cfg!(windows))?;
    let candidate = folder.join(name);
    let meta = std::fs::symlink_metadata(&candidate)
        .map_err(|_| format!("“{name}” is no longer in the download folder."))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!(
            "“{name}” is not a regular file in the download folder."
        ));
    }
    let canonical_folder = std::fs::canonicalize(folder)
        .map_err(|_| "The download folder is unavailable. Refresh the list.".to_string())?;
    let canonical_file = std::fs::canonicalize(&candidate)
        .map_err(|_| format!("“{name}” is no longer in the download folder."))?;
    if canonical_file.parent() != Some(canonical_folder.as_path()) {
        return Err(format!(
            "“{name}” does not live directly in the download folder."
        ));
    }
    Ok(candidate)
}

fn is_image_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn modified_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// List the regular files directly inside `folder`, newest
/// first (name breaks ties so the order is stable). A missing
/// folder is an empty list, not an error: the default Downloads
/// folder may simply not have been created yet.
pub fn list_folder(
    folder: &Path,
    custom_folder_unavailable: bool,
) -> Result<DownloadListing, String> {
    let mut entries: Vec<DownloadFileEntry> = Vec::new();
    match std::fs::read_dir(folder) {
        Ok(read) => {
            for entry in read.flatten() {
                // Non-UTF-8 names cannot round-trip through the
                // shell safely; app downloads are always UTF-8.
                let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                if name.starts_with(PROBE_PREFIX) {
                    continue;
                }
                let Ok(meta) = entry.metadata() else { continue };
                // entry.metadata() does not follow symlinks, so a
                // link (even to a regular file) is not a file here.
                if !meta.is_file() {
                    continue;
                }
                entries.push(DownloadFileEntry {
                    is_image: is_image_name(&name),
                    name,
                    size_bytes: meta.len(),
                    modified_ms: modified_ms(&meta),
                });
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => {
            return Err(
                "The download folder could not be read. Check that it still exists, then refresh."
                    .to_string(),
            )
        }
    }
    entries.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    let total_files = entries.len();
    let total_bytes = entries
        .iter()
        .fold(0u64, |sum, e| sum.saturating_add(e.size_bytes));
    let truncated = total_files > MAX_LISTED;
    entries.truncate(MAX_LISTED);
    Ok(DownloadListing {
        folder: folder.to_string_lossy().to_string(),
        custom_folder_unavailable,
        files: entries,
        total_files,
        total_bytes,
        truncated,
    })
}

/// Delete exactly the named files (each re-checked against the
/// folder guard). One failure never stops the rest, and every
/// failure is reported by name.
pub fn delete_files(
    folder: &Path,
    custom_folder_unavailable: bool,
    names: &[String],
) -> Result<DeleteOutcome, String> {
    if names.is_empty() {
        return Err("No files were chosen to delete.".to_string());
    }
    if names.len() > MAX_DELETE_BATCH {
        return Err(format!(
            "Too many files in one delete (max {MAX_DELETE_BATCH}). Refresh the list and try again."
        ));
    }
    let mut seen = std::collections::HashSet::new();
    let mut deleted = 0usize;
    let mut failed: Vec<String> = Vec::new();
    for name in names {
        if !seen.insert(name.clone()) {
            continue;
        }
        let removed = checked_file(folder, name)
            .and_then(|path| std::fs::remove_file(&path).map_err(|e| e.to_string()));
        match removed {
            Ok(()) => deleted += 1,
            Err(_) => failed.push(name.clone()),
        }
    }
    let listing = list_folder(folder, custom_folder_unavailable)?;
    Ok(DeleteOutcome {
        deleted,
        failed,
        listing,
    })
}

/// A data URL thumbnail for one small image, or `None` when the
/// file is not a small, well-formed image. Magic bytes decide
/// the type, never the extension.
pub fn thumbnail_data_url(folder: &Path, name: &str) -> Result<Option<String>, String> {
    let path = checked_file(folder, name)?;
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if size == 0 || size > MAX_THUMBNAIL_BYTES {
        return Ok(None);
    }
    let bytes = std::fs::read(&path)
        .map_err(|_| format!("“{name}” could not be read. Refresh the list and try again."))?;
    if bytes.len() as u64 > MAX_THUMBNAIL_BYTES {
        return Ok(None);
    }
    let Some((mime, width, height)) = image_kind(&bytes) else {
        return Ok(None);
    };
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_THUMBNAIL_PIXELS {
        return Ok(None);
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(Some(format!("data:{mime};base64,{encoded}")))
}

/// (mime, width, height) from the file header, for the formats
/// the shell can show. `None` for anything else, including a
/// header too short or malformed to trust.
fn image_kind(bytes: &[u8]) -> Option<(&'static str, u32, u32)> {
    // PNG: signature, then IHDR width/height big-endian.
    if bytes.len() >= 24
        && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]
        && &bytes[12..16] == b"IHDR"
    {
        let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
        let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
        return Some(("image/png", width, height));
    }
    // GIF: logical screen size little-endian.
    if bytes.len() >= 10 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        let width = u16::from_le_bytes(bytes[6..8].try_into().ok()?);
        let height = u16::from_le_bytes(bytes[8..10].try_into().ok()?);
        return Some(("image/gif", u32::from(width), u32::from(height)));
    }
    // JPEG: walk segments to a start-of-frame marker.
    if bytes.len() >= 4 && bytes[..2] == [0xff, 0xd8] {
        let mut i = 2usize;
        while i + 4 <= bytes.len() {
            if bytes[i] != 0xff {
                return None;
            }
            let marker = bytes[i + 1];
            // Standalone markers carry no length.
            if marker == 0xd8 || marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
                i += 2;
                continue;
            }
            if marker == 0xd9 || marker == 0xda {
                return None; // end / scan data before any frame header
            }
            let len = usize::from(u16::from_be_bytes(bytes[i + 2..i + 4].try_into().ok()?));
            if len < 2 || i + 2 + len > bytes.len() {
                return None;
            }
            if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) {
                if len < 7 {
                    return None;
                }
                let height = u16::from_be_bytes(bytes[i + 5..i + 7].try_into().ok()?);
                let width = u16::from_be_bytes(bytes[i + 7..i + 9].try_into().ok()?);
                return Some(("image/jpeg", u32::from(width), u32::from(height)));
            }
            i += 2 + len;
        }
        return None;
    }
    // WebP: RIFF container, three chunk flavours.
    if bytes.len() >= 30 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let le24 = |at: usize| -> Option<u32> {
            Some(
                u32::from(bytes[at])
                    | (u32::from(bytes[at + 1]) << 8)
                    | (u32::from(bytes[at + 2]) << 16),
            )
        };
        return match &bytes[12..16] {
            b"VP8X" => Some(("image/webp", le24(24)? + 1, le24(27)? + 1)),
            b"VP8L" if bytes[20] == 0x2f => {
                let bits = u32::from_le_bytes(bytes[21..25].try_into().ok()?);
                Some((
                    "image/webp",
                    (bits & 0x3fff) + 1,
                    ((bits >> 14) & 0x3fff) + 1,
                ))
            }
            b"VP8 " if bytes[23..26] == [0x9d, 0x01, 0x2a] => {
                let width = u16::from_le_bytes(bytes[26..28].try_into().ok()?) & 0x3fff;
                let height = u16::from_le_bytes(bytes[28..30].try_into().ok()?) & 0x3fff;
                Some(("image/webp", u32::from(width), u32::from(height)))
            }
            _ => None,
        };
    }
    // BMP: DIB header width/height (height may be negative for
    // top-down rows).
    if bytes.len() >= 26 && &bytes[..2] == b"BM" {
        let dib = u32::from_le_bytes(bytes[14..18].try_into().ok()?);
        if dib >= 40 {
            let width = i32::from_le_bytes(bytes[18..22].try_into().ok()?);
            let height = i32::from_le_bytes(bytes[22..26].try_into().ok()?);
            if width > 0 && height != 0 {
                return Some(("image/bmp", width as u32, height.unsigned_abs()));
            }
        } else if dib == 12 && bytes.len() >= 22 {
            let width = u16::from_le_bytes(bytes[18..20].try_into().ok()?);
            let height = u16::from_le_bytes(bytes[20..22].try_into().ok()?);
            return Some(("image/bmp", u32::from(width), u32::from(height)));
        }
        return None;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "muse-deck-download-files-{tag}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn traversal_names_are_refused() {
        for name in [
            "../secret.txt",
            "..",
            ".",
            "",
            "/etc/passwd",
            "sub/file.txt",
            "C:file.txt",
            "c:file.txt",
            "a\0b",
            "line\nbreak.txt",
        ] {
            assert!(validate_name(name, false).is_err(), "{name:?} must refuse");
            assert!(validate_name(name, true).is_err(), "{name:?} must refuse");
        }
        // Windows-only aliases refuse under Windows rules.
        for name in [
            "sub\\file.txt",
            "file.txt:stream",
            "file.txt.",
            "file.txt ",
            "CON",
            "con.txt",
            "LPT1.png",
        ] {
            assert!(validate_name(name, true).is_err(), "{name:?} must refuse");
        }
        // Ordinary names, including unicode and dots inside, pass.
        for name in [
            "report (final).pdf",
            "üñïçødé 🎉.png",
            ".hidden",
            "a..b.zip",
        ] {
            assert!(validate_name(name, false).is_ok(), "{name:?} must pass");
            assert!(validate_name(name, true).is_ok(), "{name:?} must pass");
        }
    }

    #[test]
    fn listing_counts_only_direct_regular_files() {
        let dir = temp_dir("list");
        std::fs::write(dir.join("a.txt"), b"12345").unwrap();
        std::fs::write(dir.join("photo.PNG"), b"123").unwrap();
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub").join("inner.txt"), b"x").unwrap();
        std::fs::write(dir.join(".muse-deck-probe-1"), b"x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.join("a.txt"), dir.join("link.txt")).unwrap();
        let listing = list_folder(&dir, false).unwrap();
        assert_eq!(listing.total_files, 2);
        assert_eq!(listing.total_bytes, 8);
        assert!(!listing.truncated);
        assert!(listing
            .files
            .iter()
            .any(|f| f.name == "photo.PNG" && f.is_image));
        assert!(listing.files.iter().all(|f| f.name != "link.txt"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn symlink_escape_is_refused_and_never_deleted() {
        let dir = temp_dir("escape");
        let outside = temp_dir("outside");
        std::fs::write(outside.join("secret.txt"), b"secret").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.join("secret.txt"), dir.join("link.txt")).unwrap();
            assert!(checked_file(&dir, "link.txt").is_err());
            let outcome = delete_files(&dir, false, &["link.txt".to_string()]).unwrap();
            assert_eq!(outcome.deleted, 0);
            assert_eq!(outcome.failed, vec!["link.txt".to_string()]);
            assert!(outside.join("secret.txt").exists());
            assert!(dir.join("link.txt").exists());
        }
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn delete_removes_exactly_the_named_files() {
        let dir = temp_dir("delete");
        for name in ["one.txt", "two.txt", "three.txt"] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        // A duplicate name deletes once; a missing name is
        // reported, not fatal; un-named files stay.
        let outcome = delete_files(
            &dir,
            false,
            &[
                "one.txt".to_string(),
                "one.txt".to_string(),
                "gone.txt".to_string(),
                "../escape.txt".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(outcome.deleted, 1);
        assert_eq!(outcome.failed.len(), 2);
        assert!(!dir.join("one.txt").exists());
        assert!(dir.join("two.txt").exists());
        assert!(dir.join("three.txt").exists());
        assert_eq!(outcome.listing.total_files, 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn checked_folder_only_accepts_custom_or_system() {
        let custom = temp_dir("custom");
        let system = temp_dir("system");
        let other = temp_dir("other");
        let custom_s = custom.to_string_lossy().to_string();
        let ok = checked_folder(&custom_s, Some(&custom_s), Some(system.clone())).unwrap();
        assert_eq!(ok, custom);
        // Trailing slash spelling of the same folder matches.
        let slashed = format!("{custom_s}/");
        assert!(checked_folder(&slashed, Some(&custom_s), Some(system.clone())).is_ok());
        // Any other directory is refused, even a real one.
        let other_s = other.to_string_lossy().to_string();
        assert!(checked_folder(&other_s, Some(&custom_s), Some(system.clone())).is_err());
        assert!(checked_folder("/etc", Some(&custom_s), Some(system.clone())).is_err());
        assert!(checked_folder("", Some(&custom_s), Some(system)).is_err());
        let _ = std::fs::remove_dir_all(&custom);
        let _ = std::fs::remove_dir_all(&other);
    }

    #[test]
    fn resolve_folder_falls_back_loudly_never_to_temp() {
        let system = temp_dir("sysresolve");
        // Custom path is a file, not a folder: unusable.
        let blocker = system.join("blocker");
        std::fs::write(&blocker, b"x").unwrap();
        let (folder, unavailable) =
            resolve_folder(Some(&blocker.to_string_lossy()), Some(system.clone())).unwrap();
        assert_eq!(folder, system);
        assert!(unavailable);
        // No system folder and an unusable custom one is an
        // honest error, never a temp-folder listing.
        assert!(resolve_folder(Some(&blocker.to_string_lossy()), None).is_err());
        assert!(resolve_folder(None, None).is_err());
        let _ = std::fs::remove_dir_all(&system);
    }

    #[test]
    fn thumbnail_needs_real_small_image_magic() {
        let dir = temp_dir("thumb");
        // A renamed non-image never becomes a thumbnail.
        std::fs::write(dir.join("fake.png"), b"MZ not an image").unwrap();
        assert_eq!(thumbnail_data_url(&dir, "fake.png").unwrap(), None);
        // Minimal PNG header (1x1) is served with the png mime.
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        png.extend_from_slice(&[0, 0, 0, 13]);
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&1u32.to_be_bytes());
        png.extend_from_slice(&1u32.to_be_bytes());
        png.extend_from_slice(&[8, 6, 0, 0, 0]);
        std::fs::write(dir.join("real.png"), &png).unwrap();
        let url = thumbnail_data_url(&dir, "real.png").unwrap().unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        // A declared-huge canvas is refused however small the file.
        let mut bomb = png.clone();
        bomb[16..20].copy_from_slice(&100_000u32.to_be_bytes());
        bomb[20..24].copy_from_slice(&100_000u32.to_be_bytes());
        std::fs::write(dir.join("bomb.png"), &bomb).unwrap();
        assert_eq!(thumbnail_data_url(&dir, "bomb.png").unwrap(), None);
        // Oversize files are refused before reading them whole.
        let big = vec![0u8; (MAX_THUMBNAIL_BYTES + 1) as usize];
        std::fs::write(dir.join("big.png"), &big).unwrap();
        assert_eq!(thumbnail_data_url(&dir, "big.png").unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn image_headers_parse_dimensions() {
        // GIF
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&320u16.to_le_bytes());
        gif.extend_from_slice(&200u16.to_le_bytes());
        assert_eq!(image_kind(&gif), Some(("image/gif", 320, 200)));
        // JPEG with an APP0 segment before SOF0.
        let mut jpg = vec![0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00];
        jpg.extend_from_slice(&[0xff, 0xc0, 0x00, 0x0b, 0x08]);
        jpg.extend_from_slice(&480u16.to_be_bytes());
        jpg.extend_from_slice(&640u16.to_be_bytes());
        jpg.extend_from_slice(&[0x01, 0x01, 0x11, 0x00]);
        assert_eq!(image_kind(&jpg), Some(("image/jpeg", 640, 480)));
        // Truncated / hostile headers refuse instead of panicking.
        assert_eq!(image_kind(&[0xff, 0xd8, 0xff]), None);
        assert_eq!(image_kind(b"RIFFxxxxWEBPVP8X"), None);
        assert_eq!(image_kind(b""), None);
    }
}
