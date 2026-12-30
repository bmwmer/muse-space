//! Download filenames: naming, sanitising, and content sniffing.
//!
//! The webview engine already knows the name a page suggested for a
//! download (the `download` attribute, `Content-Disposition`, or a
//! MIME-derived name) and hands it to us as the initial destination
//! path. Earlier versions threw that away and named every file after
//! the last URL segment, so Muse's CDN/blob URLs — whose last segment
//! is literally `download` — produced `download.bin` for every image
//! and video. The layers here, in order:
//!
//! 1. The engine-suggested filename, when it means something.
//! 2. A meaningful filename from the URL path or query.
//! 3. After the download finishes, magic-byte sniffing fixes the
//!    extension (and replaces a meaningless stem with
//!    `muse-<kind>-<timestamp>`).
//!
//! Account webviews have zero Tauri IPC by design, so the page cannot
//! be asked for a filename directly; layer 1 is the engine doing that
//! job for us, which is also why no init-script filename capture is
//! needed (or safe to invent).

use std::io::Read;
use std::path::{Path, PathBuf};

/// Pick the destination path for a download inside `dir`.
///
/// `suggested` is the filename component of the destination the engine
/// proposed; `url` is the download URL. The result never overwrites an
/// existing file.
pub fn destination(dir: &Path, url: &tauri::Url, suggested: Option<&str>) -> PathBuf {
    let name = suggested
        .and_then(meaningful)
        .or_else(|| url_name(url).and_then(|n| meaningful(&n)))
        .unwrap_or_else(|| "download.bin".to_string());
    reserve_destination(dir, &name)
}

/// Destinations handed to the engine but not finished yet. Two
/// downloads started together with the same suggested name used to
/// receive the same path (neither file existed yet when the second
/// was named) and write over each other. The caller releases the
/// reservation when the download finishes, either way.
fn reserved() -> &'static std::sync::Mutex<std::collections::HashSet<PathBuf>> {
    static RESERVED: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<PathBuf>>> =
        std::sync::OnceLock::new();
    RESERVED.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

fn reserve_destination(dir: &Path, name: &str) -> PathBuf {
    let mut guard = reserved().lock().unwrap();
    let path = unique_path_avoiding(dir, name, &guard);
    guard.insert(path.clone());
    path
}

/// Can we actually write into this folder? Existence is not
/// enough: a read-only custom folder must fall back loudly at
/// download time, not fail every file silently.
pub fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".muse-deck-probe-{}", std::process::id()));
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => true,
        Err(_) => false,
    }
}

pub fn release_destination(path: &Path) {
    reserved().lock().unwrap().remove(path);
}

/// Downloads the engine asked us to place, in request order.
/// `Finished` cannot be trusted to carry the path: wry's WKWebView
/// backend always reports `None` (macOS), and every backend
/// reports `None` on failure — so finalize, partial cleanup and
/// reservation release all key off this record instead. Linux
/// registers the download handler on the shared WebContext, so
/// one download can also fire `Requested`/`Finished` once per
/// webview ever created on that context; only a repeat with the
/// same account, URL and suggested name inside a blink is folded
/// as that duplicate handler event. Anything else is a distinct
/// request and reserves its own destination, so two downloads of
/// the same URL never write over each other.
struct RequestedDownload {
    url: String,
    account: Option<String>,
    name: Option<String>,
    destination: PathBuf,
    at: std::time::Instant,
}

fn requested() -> &'static std::sync::Mutex<Vec<RequestedDownload>> {
    static REQUESTED: std::sync::OnceLock<std::sync::Mutex<Vec<RequestedDownload>>> =
        std::sync::OnceLock::new();
    REQUESTED.get_or_init(|| std::sync::Mutex::new(Vec::new()))
}

/// Destination already chosen a moment ago for the same
/// account+URL+suggested name (duplicate handler invocation), if
/// any. A different account or name is a distinct request even
/// for the same URL and must reserve its own destination.
pub fn recent_destination(url: &str, account: Option<&str>, name: Option<&str>) -> Option<PathBuf> {
    let guard = requested().lock().unwrap();
    guard
        .iter()
        .rev()
        .find(|r| {
            r.url == url
                && r.account.as_deref() == account
                && r.name.as_deref() == name
                && r.at.elapsed() < std::time::Duration::from_millis(750)
        })
        .map(|r| r.destination.clone())
}

pub fn note_requested(url: &str, account: Option<&str>, name: Option<&str>, destination: &Path) {
    let mut guard = requested().lock().unwrap();
    // Prune records whose Finished never arrived (webview closed
    // mid-download) so names are not burned for the process life.
    // A slow download can legitimately run for hours, though: a
    // record whose partial file was touched recently is in flight
    // and is never pruned, however old the request is.
    guard.retain(|r| {
        r.at.elapsed() < std::time::Duration::from_secs(6 * 3600)
            || std::fs::metadata(&r.destination)
                .and_then(|m| m.modified())
                .is_ok_and(|mtime| {
                    mtime
                        .elapsed()
                        .is_ok_and(|age| age < std::time::Duration::from_secs(600))
                })
    });
    guard.push(RequestedDownload {
        url: url.to_string(),
        account: account.map(str::to_string),
        name: name.map(str::to_string),
        destination: destination.to_path_buf(),
        at: std::time::Instant::now(),
    });
}

/// Consume the record a `Finished` event belongs to: the one
/// matching `path` when the engine reports it, else a record for
/// this URL. With several same-URL downloads in flight and no
/// path, the oldest record is NOT assumed to be the finisher —
/// finalizing or deleting another download's partial is worse
/// than waiting: prefer a destination that exists on disk (the
/// least recently modified one, since a still-writing partial
/// keeps a fresh mtime), and when none exists yet, consume
/// nothing so the real finisher can still match later. A single
/// outstanding record is always consumed, file or not.
pub fn take_finished(url: &str, path: Option<&Path>, success: bool) -> Option<PathBuf> {
    let mut guard = requested().lock().unwrap();
    if let Some(index) = path.and_then(|p| guard.iter().position(|r| r.destination == p)) {
        return Some(guard.remove(index).destination);
    }
    let candidates: Vec<usize> = guard
        .iter()
        .enumerate()
        .filter(|(_, r)| r.url == url)
        .map(|(index, _)| index)
        .collect();
    let index = match candidates.len() {
        0 => return None,
        1 => candidates[0],
        _ => {
            let _ = success;
            candidates
                .into_iter()
                .filter(|&index| guard[index].destination.is_file())
                .min_by_key(|&index| {
                    std::fs::metadata(&guard[index].destination)
                        .and_then(|m| m.modified())
                        .unwrap_or(std::time::SystemTime::UNIX_EPOCH)
                })?
        }
    };
    Some(guard.remove(index).destination)
}

/// Rename a finished download so its name matches its contents.
///
/// Returns the final path (the original when nothing needed changing
/// or the rename failed — a misnamed file beats a lost one).
pub fn finalize(path: &Path) -> PathBuf {
    let Some(dir) = path.parent() else {
        return path.to_path_buf();
    };
    let Some(current) = path.file_name().and_then(|n| n.to_str()) else {
        return path.to_path_buf();
    };
    let kind = read_head(path).and_then(|head| sniff(&head));
    let Some(new_name) = final_name(current, kind, &timestamp_now()) else {
        return path.to_path_buf();
    };
    if new_name == current {
        return path.to_path_buf();
    }
    // Reserve the target name atomically before renaming: two
    // downloads finishing in the same second compute the same dated
    // name, and a plain check-then-rename lets the second rename
    // overwrite the first file on Unix. The empty placeholder is
    // ours alone, so renaming over it cannot clobber anyone else.
    let Some(target) = reserve_unique_path(dir, &new_name) else {
        return path.to_path_buf();
    };
    match std::fs::rename(path, &target) {
        Ok(()) => target,
        Err(_) => {
            let _ = std::fs::remove_file(&target);
            path.to_path_buf()
        }
    }
}

/// Remove the partial file a failed download left behind, so a failed
/// transfer never leaves a mystery `.bin` in the Downloads folder.
/// There is no resume support, so the partial bytes are unusable.
pub fn discard_partial(path: &Path) -> bool {
    path.is_file() && std::fs::remove_file(path).is_ok()
}

/// Decide the final filename, or `None` to keep the current one.
fn final_name(current: &str, kind: Option<Kind>, timestamp: &str) -> Option<String> {
    let (stem, ext) = split_name(current);
    let stem_meaningful = meaningful(current).is_some();
    match kind {
        Some(kind) => {
            // Text sniffing is a guess: notes.txt starting with
            // "[TODO]" is not JSON, and a .txt holding HTML/SVG
            // must not become scriptable .html/.svg. Only fill in
            // a missing/generic extension for text kinds.
            if matches!(kind.ext, "json" | "html" | "svg")
                && stem_meaningful
                && ext.as_deref().is_some_and(|e| e != "bin")
            {
                return None;
            }
            let ext_ok = ext
                .as_deref()
                .is_some_and(|e| e == kind.ext || kind.aliases.contains(&e));
            if stem_meaningful && ext_ok {
                return None;
            }
            let stem = if stem_meaningful {
                stem
            } else {
                format!("muse-{}-{timestamp}", kind.category)
            };
            let ext = if ext_ok {
                ext.unwrap_or_else(|| kind.ext.to_string())
            } else {
                kind.ext.to_string()
            };
            Some(format!("{stem}.{ext}"))
        }
        None => {
            if stem_meaningful {
                None
            } else {
                // Unknown contents and a meaningless name: keep the
                // extension (often `.bin`, which is honest here) but
                // give the file a findable, dated stem.
                let ext = ext.unwrap_or_else(|| "bin".to_string());
                Some(format!("muse-download-{timestamp}.{ext}"))
            }
        }
    }
}

/// Return the sanitised name when it carries meaning, else `None`.
///
/// Generic engine fallbacks (`download`, `Unknown`, `image.png`),
/// bare hashes/UUIDs, and `download__1`-style de-duplication artefacts
/// carry no meaning and are rejected so a better name can replace them.
fn meaningful(raw: &str) -> Option<String> {
    // A suggested name is page-controlled input: keep only the final
    // path component so `../../x.png` can never escape the folder.
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let name = sanitize(base);
    let (stem, _) = split_name(&name);
    if stem.is_empty() || is_generic_stem(&stem) || is_opaque_token(&stem) {
        None
    } else {
        Some(name)
    }
}

fn is_generic_stem(stem: &str) -> bool {
    let lower = stem.to_ascii_lowercase();
    // `download`, `download__1`, `download (2)`, `file-3`, … but
    // not `file2026`/`image1`: digits glued to the word are part
    // of a real name; only separator-led counters are dedupe junk.
    let base = lower
        .trim_end_matches(|c: char| c.is_ascii_digit() || matches!(c, '_' | '-' | ' ' | '(' | ')'));
    let suffix = &lower[base.len()..];
    let trimmed = if suffix.is_empty() || suffix.starts_with(['_', '-', ' ', '(']) {
        base
    } else {
        lower.as_str()
    };
    matches!(
        trimmed,
        "download"
            | "downloads"
            | "file"
            | "files"
            | "unknown"
            | "untitled"
            | "blob"
            | "data"
            | "attachment"
            | "index"
            | "default"
            | "output"
            | "result"
            | "media"
            | "image"
            | "video"
            | "photo"
            | "picture"
            | "document"
    )
}

/// Hashes, UUIDs, and CDN object keys: long, separator-free tokens
/// with no word structure. A wrong rejection only costs the original
/// stem — the sniffed extension and a dated `muse-…` stem still apply.
fn is_opaque_token(stem: &str) -> bool {
    if stem.chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    let hexish = stem.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    if hexish && stem.len() >= 16 {
        return true;
    }
    stem.len() >= 24
        && !stem.contains(' ')
        && stem
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        && stem.chars().any(|c| c.is_ascii_digit())
        && stem.chars().any(|c| c.is_ascii_alphabetic())
        && !looks_descriptive(stem)
}

/// A long name built from readable words is descriptive, not an
/// opaque token, however long it is: camelCase word runs
/// (`QuarterlyReport2026Final`), separator-joined words
/// (`quarterly-report-2026-final`), or vowel-balanced letter
/// runs around a counter, trailing or embedded
/// (`quarterlyreport2026`, `quarterlyreport2026final`).
/// Random tokens fail all three: their case flips every letter
/// or two, their segments are vowel-starved, and their digits
/// interleave single letters instead of sitting between words.
fn looks_descriptive(stem: &str) -> bool {
    fn vowel_balanced(word: &str) -> bool {
        let letters = word.chars().filter(|c| c.is_ascii_alphabetic()).count();
        if letters < 3 {
            return false;
        }
        let vowels = word
            .chars()
            .filter(|c| matches!(c.to_ascii_lowercase(), 'a' | 'e' | 'i' | 'o' | 'u'))
            .count();
        vowels * 5 >= letters && vowels * 5 <= letters * 3
    }
    // Separator-joined words.
    let segments: Vec<&str> = stem
        .split(['-', '_'])
        .filter(|segment| !segment.is_empty())
        .collect();
    if segments.len() >= 3
        && segments
            .iter()
            .filter(|segment| vowel_balanced(segment))
            .count()
            >= 2
    {
        return true;
    }
    // CamelCase word runs: split before each uppercase that
    // follows a lowercase letter or digit.
    let mut words: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut previous_lower = false;
    for c in stem.chars() {
        if c.is_ascii_uppercase() && previous_lower && !current.is_empty() {
            words.push(std::mem::take(&mut current));
        }
        previous_lower = c.is_ascii_lowercase();
        if c.is_ascii_alphanumeric() {
            current.push(c);
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    if words.len() >= 3 && words.iter().filter(|word| vowel_balanced(word)).count() >= 2 {
        return true;
    }
    // Readable letter runs around a counter: every run is a
    // vowel-balanced word-length run and the letters add up to
    // a real name (`quarterlyreport2026final` splits into
    // `quarterlyreport` + `final`). A random token's runs are
    // one or two letters between single digits, so they fail
    // the vowel balance (which needs at least three letters).
    let letter_runs: Vec<&str> = stem
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|run| !run.is_empty())
        .collect();
    !letter_runs.is_empty()
        && letter_runs.iter().map(|run| run.len()).sum::<usize>() >= 12
        && letter_runs.iter().all(|run| vowel_balanced(run))
}

/// Best filename a URL itself offers: a `filename`-style query value
/// first (signed CDN URLs often carry the real name there), then the
/// last path segment.
fn url_name(url: &tauri::Url) -> Option<String> {
    for (key, value) in url.query_pairs() {
        if matches!(
            key.as_ref(),
            "filename" | "file_name" | "name" | "download" | "response-content-disposition"
        ) {
            let value = value
                .rsplit("filename=")
                .next()
                .unwrap_or(&value)
                .trim_matches('"')
                .to_string();
            if !value.is_empty() {
                return Some(value);
            }
        }
    }
    url.path_segments()
        .and_then(|mut segments| segments.next_back())
        .filter(|segment| !segment.is_empty())
        .map(percent_decode)
}

/// Make a page-supplied name safe on every OS: no separators or
/// control characters, no Windows reserved device names, no trailing
/// dots/spaces (Windows strips them and can collide names), and a
/// length cap that preserves the extension.
fn sanitize(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            // Bidi/format controls (U+202E & friends, zero-width,
            // BOM, soft hyphen) spoof the visible extension in
            // Explorer and the download toast; a page-supplied
            // name must not carry them.
            if c.is_control()
                || "/\\:*?\"<>|".contains(c)
                || matches!(c,
                    '\u{00ad}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
                    | '\u{2060}'..='\u{2064}' | '\u{feff}')
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    let (mut stem, ext) = split_name(&cleaned);
    // Windows strips trailing dots/spaces from the stem too
    // ("CON .png" reaches the CON device, "name .png" collides with
    // "name.png"), so trim them before the reserved-name check.
    stem = stem.trim_end_matches(['.', ' ']).to_string();
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if RESERVED.contains(&stem.to_ascii_uppercase().as_str()) {
        stem = format!("{stem}_");
    }
    // Cap by bytes, not chars: filesystems limit a name component
    // to 255 bytes, and 180 multibyte chars can exceed that three
    // times over, failing the download outright. Keep room for the
    // extension and a " (n)" de-duplication suffix.
    let ext_bytes = ext.as_deref().map(|e| e.len() + 1).unwrap_or(0);
    let stem_budget = 200usize.saturating_sub(ext_bytes);
    if stem.len() > stem_budget {
        let mut cut = stem_budget;
        while cut > 0 && !stem.is_char_boundary(cut) {
            cut -= 1;
        }
        stem.truncate(cut);
        stem = stem.trim_end_matches(['.', ' ']).to_string();
    }
    match ext {
        Some(ext) if !stem.is_empty() => format!("{stem}.{ext}"),
        _ => stem,
    }
}

/// Split `name.ext` into (`name`, Some(`ext` lowercased)). A leading
/// dot (`.gitignore`) is part of the stem, not an extension.
fn split_name(name: &str) -> (String, Option<String>) {
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() && ext.len() <= 10 => {
            (stem.to_string(), Some(ext.to_ascii_lowercase()))
        }
        _ => (name.to_string(), None),
    }
}

/// Like `unique_path`, but claims the name by creating an empty
/// placeholder file (`create_new`), so concurrent finalizers can
/// never pick the same target. Returns None when no name could be
/// claimed (folder unwritable, absurd collision count).
fn reserve_unique_path(dir: &Path, name: &str) -> Option<PathBuf> {
    let (stem, ext) = split_name(name);
    let suffix = ext.map(|e| format!(".{e}")).unwrap_or_default();
    for counter in 0..10_000u32 {
        let candidate = if counter == 0 {
            dir.join(name)
        } else {
            dir.join(format!("{stem} ({counter}){suffix}"))
        };
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(_) => return Some(candidate),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return None,
        }
    }
    None
}

/// `dir/name`, or `dir/stem (n).ext` when taken on disk or reserved
/// by an in-flight download. Never overwrites.
fn unique_path_avoiding(
    dir: &Path,
    name: &str,
    reserved: &std::collections::HashSet<PathBuf>,
) -> PathBuf {
    let taken = |candidate: &Path| candidate.exists() || reserved.contains(candidate);
    let candidate = dir.join(name);
    if !taken(&candidate) {
        return candidate;
    }
    let (stem, ext) = split_name(name);
    let suffix = ext.map(|e| format!(".{e}")).unwrap_or_default();
    let mut counter = 1;
    loop {
        let candidate = dir.join(format!("{stem} ({counter}){suffix}"));
        if !taken(&candidate) {
            return candidate;
        }
        counter += 1;
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(byte) = u8::from_str_radix(hex, 16) {
                    out.push(byte);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// First bytes of the file, enough for every signature below. Reading
/// only the head keeps finalising a multi-GB video O(1).
fn read_head(path: &Path) -> Option<Vec<u8>> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut head = vec![0u8; 8192];
    let read = file.read(&mut head).ok()?;
    head.truncate(read);
    Some(head)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Kind {
    ext: &'static str,
    category: &'static str,
    /// Extensions that already describe this content correctly.
    aliases: &'static [&'static str],
}

const fn kind(ext: &'static str, category: &'static str, aliases: &'static [&'static str]) -> Kind {
    Kind {
        ext,
        category,
        aliases,
    }
}

/// Identify content by magic bytes. Executables and scripts are
/// deliberately absent: renaming a mystery download to `.exe` would
/// make it one double-click from running, so unknown binaries stay
/// `.bin` exactly as the browser left them.
fn sniff(head: &[u8]) -> Option<Kind> {
    let starts = |magic: &[u8]| head.starts_with(magic);
    let at = |offset: usize, magic: &[u8]| {
        head.get(offset..offset + magic.len())
            .is_some_and(|s| s == magic)
    };

    if starts(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some(kind("png", "image", &[]));
    }
    if starts(&[0xFF, 0xD8, 0xFF]) {
        return Some(kind("jpg", "image", &["jpeg", "jfif"]));
    }
    if starts(b"GIF87a") || starts(b"GIF89a") {
        return Some(kind("gif", "image", &[]));
    }
    if starts(b"RIFF") {
        if at(8, b"WEBP") {
            return Some(kind("webp", "image", &[]));
        }
        if at(8, b"WAVE") {
            return Some(kind("wav", "audio", &["wave"]));
        }
        if at(8, b"AVI ") {
            return Some(kind("avi", "video", &[]));
        }
    }
    if at(4, b"ftyp") {
        // ISO-BMFF brand decides between image, video, and audio.
        let brand = head.get(8..12)?;
        return Some(match brand {
            b"avif" | b"avis" => kind("avif", "image", &[]),
            b"heic" | b"heix" | b"hevc" | b"mif1" | b"msf1" => kind("heic", "image", &["heif"]),
            b"qt  " => kind("mov", "video", &["qt"]),
            b"M4A " | b"M4B " | b"M4P " => kind("m4a", "audio", &["m4b"]),
            b"3gp4" | b"3gp5" | b"3gpp" => kind("3gp", "video", &[]),
            _ => kind("mp4", "video", &["m4v"]),
        });
    }
    if starts(&[0x1A, 0x45, 0xDF, 0xA3]) {
        // EBML: WebM and Matroska share the header; the DocType
        // string in the first kilobytes tells them apart.
        let is_webm = head.windows(4).any(|w| w == b"webm");
        return Some(if is_webm {
            kind("webm", "video", &[])
        } else {
            kind("mkv", "video", &["mka", "mks"])
        });
    }
    if starts(b"ID3") || starts(&[0xFF, 0xFB]) || starts(&[0xFF, 0xF3]) || starts(&[0xFF, 0xF2]) {
        return Some(kind("mp3", "audio", &[]));
    }
    if starts(b"OggS") {
        return Some(kind("ogg", "audio", &["oga", "ogv", "opus"]));
    }
    if starts(b"fLaC") {
        return Some(kind("flac", "audio", &[]));
    }
    if starts(b"%PDF-") {
        return Some(kind("pdf", "document", &[]));
    }
    if starts(&[b'P', b'K', 0x03, 0x04])
        || starts(&[b'P', b'K', 0x05, 0x06])
        || starts(&[b'P', b'K', 0x07, 0x08])
    {
        // Office documents, e-books, and app packages are ZIP
        // containers; their own extensions already describe them.
        return Some(kind(
            "zip",
            "archive",
            &[
                "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "jar", "apk",
            ],
        ));
    }
    if starts(&[0x1F, 0x8B]) {
        return Some(kind("gz", "archive", &["gzip", "tgz"]));
    }
    if starts(b"Rar!") {
        return Some(kind("rar", "archive", &[]));
    }
    if starts(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]) {
        return Some(kind("7z", "archive", &[]));
    }
    if starts(&[0x49, 0x49, 0x2A, 0x00]) || starts(&[0x4D, 0x4D, 0x00, 0x2A]) {
        return Some(kind("tif", "image", &["tiff"]));
    }
    if starts(&[0x00, 0x00, 0x01, 0x00]) {
        return Some(kind("ico", "image", &[]));
    }
    // BMP's two-byte magic is weak; the reserved header bytes must
    // also be zero before trusting it.
    if starts(b"BM") && head.len() >= 26 && head[6..10] == [0, 0, 0, 0] {
        return Some(kind("bmp", "image", &[]));
    }
    // Text formats with an unambiguous opener: HTML artifacts and
    // JSON exports. Plain text/CSV have no magic; their suggested
    // extension is kept instead of guessing.
    let text = head
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map(|i| &head[i..])
        .unwrap_or(&[]);
    let lower: Vec<u8> = text
        .iter()
        .take(15)
        .map(|b| b.to_ascii_lowercase())
        .collect();
    if lower.starts_with(b"<!doctype html") || lower.starts_with(b"<html") {
        return Some(kind("html", "document", &["htm"]));
    }
    // SVG is XML text: "<svg ...>" directly, or an XML declaration
    // followed by an <svg> root within the head. Muse artifacts are
    // often SVG; without this they landed as muse-download-*.bin.
    if lower.starts_with(b"<svg")
        || (lower.starts_with(b"<?xml")
            && text
                .windows(4)
                .take(4096)
                .any(|w| w.eq_ignore_ascii_case(b"<svg")))
    {
        return Some(kind("svg", "image", &[]));
    }
    if text.starts_with(b"{") || text.starts_with(b"[") {
        // Only call it JSON when the head also closes like JSON or
        // carries a quoted key; a lone brace in prose stays unknown.
        if head.windows(2).any(|w| w == b"\":" || w == b"\",")
            || head.contains(&b'}')
            || head.contains(&b']')
        {
            return Some(kind("json", "document", &[]));
        }
    }
    None
}

/// `YYYYMMDD-HHMMSS` in UTC. UTC keeps this dependency-free; the name
/// only needs to be sortable and collision-resistant, and
/// `unique_path` resolves same-second collisions.
fn timestamp_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format_timestamp(secs)
}

fn format_timestamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let day_secs = secs % 86_400;
    // Civil-from-days (Howard Hinnant's algorithm), proleptic Gregorian.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}",
        day_secs / 3600,
        (day_secs % 3600) / 60,
        day_secs % 60
    )
}

/// Room attachment save-dialog flow: the frontend first asks for
/// a native save dialog; the picked path is parked here under a
/// one-time id, and only the write carrying that id may land
/// there. The frontend never supplies a raw path to write to, a
/// cancelled dialog parks nothing, and a parked path expires so
/// an abandoned download cannot be written to later.
fn pending_saves(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, (PathBuf, std::time::Instant)>> {
    static PENDING: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, (PathBuf, std::time::Instant)>>,
    > = std::sync::OnceLock::new();
    PENDING.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

pub fn park_save_path(path: PathBuf) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let mut map = pending_saves().lock().unwrap();
    let now = std::time::Instant::now();
    map.retain(|_, (_, at)| now.duration_since(*at).as_secs() < 600);
    while map.len() >= 32 {
        if let Some(oldest) = map
            .iter()
            .min_by_key(|(_, (_, at))| *at)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        } else {
            break;
        }
    }
    map.insert(id.clone(), (path, now));
    id
}

/// Write base64 bytes to the parked path for `id` (consumed even
/// on failure, so a retry starts from a fresh dialog). Writes a
/// temp sibling first, then renames: a failed write never leaves
/// a half file at the name the user picked.
pub fn write_parked_save(id: &str, data_b64: &str) -> Result<PathBuf, String> {
    use base64::Engine as _;
    let (path, parked_at) = pending_saves()
        .lock()
        .unwrap()
        .remove(id)
        .ok_or_else(|| "That save choice expired. Press Download again.".to_string())?;
    if parked_at.elapsed().as_secs() >= 600 {
        return Err("That save choice expired. Press Download again.".to_string());
    }
    // Room attachments cap at 25 MB; allow a little headroom and
    // reject anything larger before decoding it into memory.
    if data_b64.len() > 36 * 1024 * 1024 {
        return Err("That file is too large to save.".to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64)
        .map_err(|_| "The downloaded file was damaged. Press Download again.".to_string())?;
    if bytes.is_empty() {
        return Err("The downloaded file was empty. Press Download again.".to_string());
    }
    let dir = path
        .parent()
        .ok_or_else(|| "That save location cannot be used.".to_string())?;
    let tmp = dir.join(format!(".muse-deck-save-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, &bytes).map_err(|e| format!("Could not save the file there: {e}"))?;
    if let Err(e) = std::fs::rename(&tmp, &path) {
        // Windows rename refuses to replace an existing file,
        // but the save dialog already asked the user about
        // overwriting it: remove the confirmed target and retry
        // once instead of failing a save the user approved.
        let replaced = path.is_file()
            && std::fs::remove_file(&path).is_ok()
            && std::fs::rename(&tmp, &path).is_ok();
        if !replaced {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("Could not save the file there: {e}"));
        }
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> tauri::Url {
        tauri::Url::parse(raw).unwrap()
    }

    #[test]
    fn suggested_name_wins_over_url() {
        let dir = Path::new("/tmp");
        let dest = destination(
            dir,
            &url("https://cdn.example.com/download"),
            Some("sunset over the bay.png"),
        );
        assert_eq!(dest, dir.join("sunset over the bay.png"));
    }

    #[test]
    fn simultaneous_same_name_downloads_get_different_paths() {
        let dir =
            std::env::temp_dir().join(format!("muse-deck-dl-reserve-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = destination(&dir, &url("https://cdn.example.com/a"), Some("cat.png"));
        let second = destination(&dir, &url("https://cdn.example.com/b"), Some("cat.png"));
        assert_ne!(first, second);
        // After the first finishes and releases, its name is free
        // again only if no file landed there.
        release_destination(&first);
        release_destination(&second);
        let third = destination(&dir, &url("https://cdn.example.com/c"), Some("cat.png"));
        assert_eq!(third, first);
        release_destination(&third);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generic_suggested_falls_back_to_url_name() {
        let dir = Path::new("/tmp");
        let dest = destination(
            dir,
            &url("https://cdn.example.com/media/cat%20photo.jpg?sig=abc"),
            Some("download.bin"),
        );
        assert_eq!(dest, dir.join("cat photo.jpg"));
    }

    #[test]
    fn filename_query_param_is_used() {
        let dir = Path::new("/tmp");
        let dest = destination(
            dir,
            &url("https://cdn.example.com/get?filename=report%202026.pdf&sig=x"),
            None,
        );
        assert_eq!(dest, dir.join("report 2026.pdf"));
    }

    #[test]
    fn opaque_url_gets_placeholder_until_sniffed() {
        let dir = Path::new("/tmp");
        let dest = destination(
            dir,
            &url("https://muse.ai/api/files/9f2c1ab4-0000-4000-8000-000000000000/download"),
            Some("download.bin"),
        );
        assert_eq!(dest, dir.join("download.bin"));
    }

    #[test]
    fn suggested_name_cannot_escape_the_folder() {
        assert_eq!(meaningful("../../evil.png").unwrap(), "evil.png");
        assert_eq!(meaningful("..\\..\\evil.png").unwrap(), "evil.png");
        assert_eq!(meaningful("CON.png").unwrap(), "CON_.png");
        assert_eq!(meaningful("name.png...").unwrap(), "name.png");
    }

    #[test]
    fn generic_and_opaque_stems_are_rejected() {
        for name in [
            "download.bin",
            "download__1.bin",
            "Unknown",
            "image.png",
            "12345678.png",
            "9f2c1ab4000040008000000000000000.png",
            "aGVsbG8td29ybGQtdGhpcy1pcw.png",
        ] {
            assert!(meaningful(name).is_none(), "{name} should be rejected");
        }
        for name in [
            "IMG_20261218_074752.jpg",
            "my-report.pdf",
            "cat.png",
            "file2026.pdf",
            "image1.png",
            "Card final Kaggle",
        ] {
            assert!(meaningful(name).is_some(), "{name} should be kept");
        }
    }

    #[test]
    fn requested_tracking_survives_missing_finished_path() {
        // macOS Finished always carries path=None and Linux can
        // fire Requested/Finished repeatedly for one download:
        // the record is the source of truth, consumed once.
        let url = "https://muse.ai/blob-tracking-test";
        let dest = PathBuf::from("/tmp/muse-deck-tracking/Card final Kaggle");
        note_requested(url, Some("acct-a"), Some("Card final Kaggle"), &dest);
        assert_eq!(
            recent_destination(url, Some("acct-a"), Some("Card final Kaggle")),
            Some(dest.clone())
        );
        // A different account or name is a distinct request, not
        // a duplicate handler event: no shared destination.
        assert_eq!(
            recent_destination(url, Some("acct-b"), Some("Card final Kaggle")),
            None
        );
        assert_eq!(recent_destination(url, Some("acct-a"), Some("Other")), None);
        assert_eq!(take_finished(url, None, true), Some(dest));
        // Duplicate Finished finds nothing and stays silent.
        assert_eq!(take_finished(url, None, true), None);
        assert_eq!(
            recent_destination(url, Some("acct-a"), Some("Card final Kaggle")),
            None
        );
    }

    #[test]
    fn finished_without_path_never_consumes_other_in_flight() {
        // Two same-URL downloads in flight, neither file landed
        // yet: a path-less Finished must not finalize/delete the
        // oldest record on a guess.
        let url = "https://muse.ai/concurrent-same-url";
        let first = PathBuf::from("/tmp/muse-deck-nope-1/report.pdf");
        let second = PathBuf::from("/tmp/muse-deck-nope-2/report.pdf");
        note_requested(url, Some("a"), Some("report.pdf"), &first);
        note_requested(url, Some("b"), Some("report.pdf"), &second);
        assert_eq!(take_finished(url, None, true), None);
        assert_eq!(take_finished(url, None, false), None);
        // Path-bearing Finished still consumes exactly its own.
        assert_eq!(take_finished(url, Some(&second), true), Some(second));
        assert_eq!(take_finished(url, None, true), Some(first));
    }

    #[test]
    fn long_descriptive_names_are_not_opaque() {
        for name in [
            "QuarterlyReport2026FinalVersion.pdf",
            "quarterly-report-2026-final-version.pdf",
            "quarterlyreport2026final.pdf",
            "file2026.pdf",
            "image1.png",
        ] {
            assert!(meaningful(name).is_some(), "{name} should be kept");
        }
        // Random tokens stay opaque.
        assert!(meaningful("xK9f2mQ8pL4nR7tV3wZ6yB1cD5.png").is_none());
    }

    #[test]
    fn empty_zip_is_sniffed() {
        // End-of-central-directory only: a valid empty archive.
        let head = [b'P', b'K', 0x05, 0x06, 0, 0, 0, 0];
        assert_eq!(sniff(&head).map(|k| k.ext), Some("zip"));
    }

    #[test]
    fn sniff_recognises_media_and_documents() {
        let cases: &[(&[u8], &str)] = &[
            (&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A], "png"),
            (&[0xFF, 0xD8, 0xFF, 0xE0], "jpg"),
            (b"GIF89a", "gif"),
            (b"RIFF\x24\x00\x00\x00WEBP", "webp"),
            (b"RIFF\x24\x00\x00\x00WAVE", "wav"),
            (b"\x00\x00\x00\x18ftypmp42", "mp4"),
            (b"\x00\x00\x00\x18ftypqt  ", "mov"),
            (b"\x00\x00\x00\x18ftypavif", "avif"),
            (b"\x00\x00\x00\x18ftypM4A ", "m4a"),
            (b"ID3\x04\x00", "mp3"),
            (b"OggS\x00", "ogg"),
            (b"fLaC\x00", "flac"),
            (b"%PDF-1.7", "pdf"),
            (&[b'P', b'K', 0x03, 0x04], "zip"),
            (&[0x1F, 0x8B, 0x08], "gz"),
        ];
        for (head, ext) in cases {
            assert_eq!(sniff(head).map(|k| k.ext), Some(*ext), "head {head:?}");
        }
        // WebM vs Matroska share the EBML header.
        let mut webm = vec![0x1A, 0x45, 0xDF, 0xA3];
        webm.extend_from_slice(b"\x42\x82\x84webm");
        assert_eq!(sniff(&webm).map(|k| k.ext), Some("webm"));
        assert_eq!(sniff(&[0x1A, 0x45, 0xDF, 0xA3]).map(|k| k.ext), Some("mkv"));
        // Executables are never renamed into something runnable.
        assert_eq!(sniff(b"MZ\x90\x00"), None);
        assert_eq!(sniff(b"plain text"), None);
    }

    #[test]
    fn final_name_fixes_extension_and_generic_stem() {
        let png = sniff(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        // The reported bug: a real PNG called download.bin.
        assert_eq!(
            final_name("download.bin", png, "20261218-074752").unwrap(),
            "muse-image-20261218-074752.png"
        );
        // Meaningful stem, wrong extension: keep stem, fix extension.
        assert_eq!(
            final_name("holiday.jpg", png, "20261218-074752").unwrap(),
            "holiday.png"
        );
        // Meaningful stem, no extension (field report "Card final
        // Kaggle"): extension comes from the contents.
        assert_eq!(
            final_name("Card final Kaggle", png, "20261229-121437").unwrap(),
            "Card final Kaggle.png"
        );
        // Already right (including alias): keep.
        assert_eq!(final_name("holiday.png", png, "20261218-074752"), None);
        let jpg = sniff(&[0xFF, 0xD8, 0xFF]);
        assert_eq!(final_name("holiday.jpeg", jpg, "20261218-074752"), None);
        // Unknown contents: meaningful names stay, generic ones get dated.
        assert_eq!(final_name("notes.bin", None, "20261218-074752"), None);
        // Text sniffing never renames a meaningful text file:
        // "[TODO] beli ]" is not JSON, HTML in .txt stays .txt.
        let json = sniff(b"[TODO] beli ]");
        assert_eq!(final_name("notes.txt", json, "20261229-121437"), None);
        let html = sniff(b"<!doctype html><html></html>");
        assert_eq!(final_name("page.txt", html, "20261229-121437"), None);
        assert_eq!(
            final_name("download.bin", html, "20261229-121437").unwrap(),
            "muse-document-20261229-121437.html"
        );
        assert_eq!(
            final_name("download.bin", None, "20261218-074752").unwrap(),
            "muse-download-20261218-074752.bin"
        );
    }

    #[test]
    fn finalize_renames_on_disk_without_overwriting() {
        let dir = std::env::temp_dir().join(format!("muse-deck-dl-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let png: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];

        let first = dir.join("download.bin");
        std::fs::write(&first, png).unwrap();
        let renamed = finalize(&first);
        assert_eq!(renamed.extension().unwrap(), "png");
        assert!(renamed
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("muse-image-"));
        assert!(!first.exists());

        // A second identical download in the same second must not
        // overwrite the first.
        let second = dir.join("download.bin");
        std::fs::write(&second, png).unwrap();
        let renamed2 = finalize(&second);
        assert_ne!(renamed, renamed2);
        assert!(renamed.exists() && renamed2.exists());

        assert!(discard_partial(&renamed2));
        assert!(!renamed2.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn finalize_matrix_every_file_kind() {
        // Every kind Muse can hand back: photo, video, document,
        // archive, audio, text, data, HTML artifact. A generic
        // engine name must end with the right extension; a
        // meaningful name keeps its stem.
        let dir = std::env::temp_dir().join(format!("muse-deck-dl-matrix-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let cases: &[(&str, &[u8], &str)] = &[
            (
                "download.bin",
                &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
                "png",
            ),
            ("download.bin", &[0xFF, 0xD8, 0xFF, 0xE0], "jpg"),
            ("download.bin", b"\x00\x00\x00\x18ftypisom", "mp4"),
            ("download.bin", b"%PDF-1.7 body", "pdf"),
            ("download.bin", &[b'P', b'K', 0x03, 0x04, 1, 2], "zip"),
            ("download.bin", b"RIFF\x24\x00\x00\x00WAVEfmt ", "wav"),
            ("download.bin", b"ID3\x04\x00audio", "mp3"),
            ("notes.txt", b"plain notes", "txt"),
            ("data.json", b"{\"a\": 1}", "json"),
            ("download.bin", b"{\"a\": 1}", "json"),
            ("table.csv", b"a,b\n1,2\n", "csv"),
            ("artifact.html", b"<!doctype html><html></html>", "html"),
            ("download.bin", b"<!doctype html><html></html>", "html"),
        ];
        for (name, bytes, ext) in cases {
            let path = dir.join(name);
            std::fs::write(&path, bytes).unwrap();
            let renamed = finalize(&path);
            assert_eq!(
                renamed.extension().and_then(|e| e.to_str()),
                Some(*ext),
                "{name} should become .{ext}, got {renamed:?}"
            );
            assert!(renamed.exists());
            assert_eq!(std::fs::read(&renamed).unwrap(), *bytes);
            std::fs::remove_file(&renamed).unwrap();
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_caps_bytes_and_reserved_stems() {
        // 180 four-byte chars used to pass the char cap and exceed
        // the 255-byte filename limit.
        let name = meaningful(&format!("{}.png", "\u{1f600}".repeat(180))).unwrap();
        assert!(name.len() <= 200, "{} bytes: {name}", name.len());
        assert!(name.ends_with(".png"));
        // Trailing space/dot in the stem must not reach Windows.
        assert_eq!(meaningful("CON .png").unwrap(), "CON_.png");
        assert_eq!(meaningful("report .pdf").unwrap(), "report.pdf");
        // Bidi/format controls spoof the visible extension in
        // Explorer and the toast ("report\u{202e}txt.exe" renders
        // as reportexe.txt); they must not survive sanitizing.
        let spoof = meaningful("report\u{202e}txt.exe").unwrap();
        assert!(!spoof.contains('\u{202e}'), "{spoof}");
        let zw = meaningful("re\u{200b}port\u{feff}.pdf").unwrap();
        assert!(!zw.contains(['\u{200b}', '\u{feff}']), "{zw}");
    }

    #[test]
    fn svg_is_sniffed() {
        assert_eq!(
            sniff(b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>").map(|k| k.ext),
            Some("svg")
        );
        assert_eq!(
            sniff(b"<?xml version=\"1.0\"?>\n<svg></svg>").map(|k| k.ext),
            Some("svg")
        );
        assert_eq!(sniff(b"<?xml version=\"1.0\"?>\n<feed></feed>"), None);
    }

    #[test]
    fn timestamp_formats_known_epochs() {
        assert_eq!(format_timestamp(0), "19700101-000000");
        assert_eq!(format_timestamp(1_700_000_000), "20231114-221320");
        assert_eq!(format_timestamp(1_796_000_000), "20261130-005320");
    }

    #[test]
    fn parked_save_writes_once_to_picked_path() {
        use base64::Engine as _;
        let dir = std::env::temp_dir().join(format!("muse-deck-save-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("lampiran final.txt");
        let id = park_save_path(target.clone());
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"isi file");
        let written = write_parked_save(&id, &b64).unwrap();
        assert_eq!(written, target);
        assert_eq!(std::fs::read(&target).unwrap(), b"isi file");
        // One-time: the same id can never write again, and an
        // unknown (cancelled/never-parked) id writes nothing.
        assert!(write_parked_save(&id, &b64).is_err());
        assert!(write_parked_save("tidak-ada", &b64).is_err());
        // Overwrite a file the user confirmed replacing in the
        // dialog (Windows rename cannot replace by itself).
        let id2 = park_save_path(target.clone());
        let b64_new = base64::engine::general_purpose::STANDARD.encode(b"isi baru");
        write_parked_save(&id2, &b64_new).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"isi baru");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
