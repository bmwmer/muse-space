//! Update check against the public GitHub repo's latest release.
//!
//! Always runs through the account route forwarder — including
//! an explicit Direct route, which the forwarder dials direct.
//! Sampling "direct, no proxy" once at the start used to pin a
//! long download to the real IP even after the user switched
//! to a VPN (or locked the app) mid-download; through the
//! forwarder, a route/lock change aborts the live connection
//! (Blocked refuses, fail-closed) and the install guard stops
//! the next stage, so GitHub never sees the real IP behind a
//! desired VPN. Failures (offline, rate limit) are silent
//! unless the user asked manually.

use serde::Serialize;

pub const RELEASES_URL: &str = "https://github.com/moccalatte/muse-deck/releases";
const LATEST_API: &str = "https://api.github.com/repos/moccalatte/muse-deck/releases/latest";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub latest_version: String,
    pub release_url: String,
}

/// Parse "v1.2.3" / "1.2.3" into a comparable tuple. Prerelease or
/// malformed tags return None (ignored, never offered as updates).
pub fn parse_version(tag: &str) -> Option<(u64, u64, u64)> {
    let raw = tag.trim().strip_prefix('v').unwrap_or(tag.trim());
    if raw.contains('-') || raw.contains('+') {
        return None;
    }
    let mut parts = raw.split('.');
    let major: u64 = parts.next()?.parse().ok()?;
    let minor: u64 = parts.next()?.parse().ok()?;
    let patch: u64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// Whether an available update should be offered. "Skip this
/// version" silences automatic checks for exactly that release; a
/// manual check always answers, and any newer release is offered
/// again because it no longer equals the skipped version.
pub fn should_offer(latest_version: &str, skipped: Option<&str>, manual: bool) -> bool {
    manual || skipped != Some(latest_version)
}

pub fn is_newer(current: &str, latest_tag: &str) -> bool {
    match (parse_version(current), parse_version(latest_tag)) {
        (Some(current), Some(latest)) => latest > current,
        _ => false,
    }
}

/// Only this repo's own https URLs on github.com are ever
/// opened or fetched for an update. The release JSON is remote
/// input: a compromised/mirrored response must not point the
/// opener — or the package/checksum download, which would then
/// "verify" against its own sums — at another host, plain http,
/// or a loopback/private address.
pub fn trusted_github_url(raw: &str) -> bool {
    let Ok(url) = tauri::Url::parse(raw) else {
        return false;
    };
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.username().is_empty()
        && url.password().is_none()
        && (url.path() == "/moccalatte/muse-deck"
            || url.path().starts_with("/moccalatte/muse-deck/"))
}

/// Extract (tag, html_url) from a GitHub releases/latest JSON body.
pub fn parse_release_json(body: &str) -> Option<(String, String)> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    if value.get("draft").and_then(|v| v.as_bool()) == Some(true)
        || value.get("prerelease").and_then(|v| v.as_bool()) == Some(true)
    {
        return None;
    }
    let tag = value.get("tag_name")?.as_str()?.to_string();
    let url = value
        .get("html_url")
        .and_then(|v| v.as_str())
        .filter(|url| trusted_github_url(url))
        .unwrap_or(RELEASES_URL)
        .to_string();
    Some((tag, url))
}

/// Ok(Some) = newer release exists, Ok(None) = up to date,
/// Err = check failed (caller decides whether to stay silent).
pub fn check_for_update(
    current_version: &str,
    proxy_url: Option<&str>,
) -> Result<Option<UpdateInfo>, String> {
    let agent =
        agent_for(proxy_url, 8).map_err(|e| e.replace("Download failed", "Update check failed"))?;
    // Capped read like fetch_text: the release JSON is small and a
    // broken/hostile endpoint must not stream unbounded data.
    let body = {
        use std::io::Read;
        let response = agent
            .get(LATEST_API)
            .set("Accept", "application/vnd.github+json")
            .call()
            .map_err(|e| format!("Update check failed: {e}"))?;
        let mut text = String::new();
        response
            .into_reader()
            .take(2 * 1024 * 1024)
            .read_to_string(&mut text)
            .map_err(|e| format!("Update check failed: {e}"))?;
        text
    };
    let Some((tag, url)) = parse_release_json(&body) else {
        return Ok(None);
    };
    if is_newer(current_version, &tag) {
        Ok(Some(UpdateInfo {
            latest_version: tag.trim_start_matches('v').to_string(),
            release_url: url,
        }))
    } else {
        Ok(None)
    }
}

/// One downloadable release asset.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseAsset {
    pub name: String,
    pub url: String,
}

/// How this Linux copy was installed, so the updater fetches the
/// same format. A .deb/.rpm user handed an AppImage (the old
/// always-AppImage preference) got a file the opener could not
/// install in place — and the app exited anyway.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinuxFormat {
    AppImage,
    Deb,
    Rpm,
    Unknown,
}

/// Pure format verdict from probe results (unit-tested); the
/// probing itself lives in `detect_linux_format`.
pub fn linux_format_from(
    appimage_env: bool,
    deb_installed: bool,
    rpm_installed: bool,
) -> LinuxFormat {
    if appimage_env {
        LinuxFormat::AppImage
    } else if deb_installed {
        LinuxFormat::Deb
    } else if rpm_installed {
        LinuxFormat::Rpm
    } else {
        LinuxFormat::Unknown
    }
}

#[cfg(target_os = "linux")]
fn detect_linux_format() -> LinuxFormat {
    let appimage = std::env::var_os("APPIMAGE").is_some();
    let probe = |cmd: &str, args: &[&str]| {
        std::process::Command::new(cmd)
            .args(args)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    };
    // Tauri bundle package name for "Muse Deck" is muse-deck.
    // dpkg-query -W also succeeds for a removed package whose
    // config remains, so check the status text itself.
    let deb = !appimage
        && std::process::Command::new("dpkg-query")
            .args(["-W", "-f=${Status}", "muse-deck"])
            .output()
            .map(|o| {
                o.status.success()
                    && String::from_utf8_lossy(&o.stdout).contains("install ok installed")
            })
            .unwrap_or(false);
    let rpm = !appimage && !deb && probe("rpm", &["-q", "muse-deck"]);
    linux_format_from(appimage, deb, rpm)
}

/// Pick the asset for this OS/arch (and, on Linux, install format)
/// from a release asset list. A known format only ever gets its
/// own package; Unknown prefers the self-replacing AppImage.
/// Returns None when no asset fits (honest error upstream).
pub fn pick_asset_for<'a>(
    assets: &'a [ReleaseAsset],
    os: &str,
    arch: &str,
    linux_format: LinuxFormat,
) -> Option<&'a ReleaseAsset> {
    let want: &[&str] = match (os, arch, linux_format) {
        ("windows", "aarch64", _) => &["arm64-setup.exe"],
        ("windows", _, _) => &["x64-setup.exe"],
        ("macos", "aarch64", _) => &["aarch64.dmg"],
        ("macos", _, _) => &["x64.dmg"],
        ("linux", "x86_64", LinuxFormat::AppImage) => &["amd64.AppImage"],
        ("linux", "x86_64", LinuxFormat::Deb) => &["amd64.deb"],
        ("linux", "x86_64", LinuxFormat::Rpm) => &["x86_64.rpm"],
        ("linux", "x86_64", LinuxFormat::Unknown) => &["amd64.AppImage", "amd64.deb", "x86_64.rpm"],
        ("linux", "aarch64", LinuxFormat::AppImage) => &["aarch64.AppImage", "arm64.AppImage"],
        ("linux", "aarch64", LinuxFormat::Deb) => &["arm64.deb"],
        ("linux", "aarch64", LinuxFormat::Rpm) => &["aarch64.rpm"],
        ("linux", "aarch64", LinuxFormat::Unknown) => &[
            "aarch64.AppImage",
            "arm64.AppImage",
            "arm64.deb",
            "aarch64.rpm",
        ],
        _ => return None,
    };
    for suffix in want {
        if let Some(asset) = assets.iter().find(|a| a.name.ends_with(suffix)) {
            return Some(asset);
        }
    }
    None
}

/// The package-manager command that installs `package` in place,
/// per format. Pure so the argv shape is unit-tested: .deb goes
/// through apt (resolves dependencies, unlike bare dpkg -i which
/// left half-configured installs), .rpm through dnf when present
/// and bare rpm -U on minimal systems without it. The choice is
/// made BEFORE the pkexec prompt: retrying with rpm after a
/// failed dnf run re-prompted for a password right after the
/// user had just cancelled the first prompt.
#[cfg(any(target_os = "linux", test))]
fn linux_install_argv(
    format: LinuxFormat,
    package: &std::path::Path,
    dnf_available: bool,
) -> Option<Vec<String>> {
    let pkg = package.display().to_string();
    match format {
        LinuxFormat::Deb => Some(vec![
            "pkexec".into(),
            "apt-get".into(),
            "install".into(),
            "-y".into(),
            pkg,
        ]),
        LinuxFormat::Rpm if dnf_available => Some(vec![
            "pkexec".into(),
            "dnf".into(),
            "install".into(),
            "-y".into(),
            pkg,
        ]),
        LinuxFormat::Rpm => Some(vec!["pkexec".into(), "rpm".into(), "-U".into(), pkg]),
        _ => None,
    }
}

/// Is `name` an executable on PATH? (dnf presence decides the
/// rpm installer before any password prompt.)
#[cfg(target_os = "linux")]
fn on_path(name: &str) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::env::var_os("PATH")
        .map(|paths| {
            std::env::split_paths(&paths).any(|dir| {
                std::fs::metadata(dir.join(name))
                    .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

/// Expected SHA-256 for `name` from a SHA256SUMS.txt body.
pub fn expected_checksum(sums: &str, name: &str) -> Option<String> {
    for line in sums.lines() {
        let mut parts = line.split_whitespace();
        let (Some(hash), Some(file)) = (parts.next(), parts.next()) else {
            continue;
        };
        if file.trim_start_matches('*') == name
            && hash.len() == 64
            && hash.chars().all(|c| c.is_ascii_hexdigit())
        {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn agent_for(proxy_url: Option<&str>, read_secs: u64) -> Result<ureq::Agent, String> {
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(10))
        .timeout_read(std::time::Duration::from_secs(read_secs))
        .user_agent("MuseDeck update (+https://github.com/moccalatte/muse-deck)");
    if let Some(url) = proxy_url {
        builder =
            builder.proxy(ureq::Proxy::new(url).map_err(|e| format!("Download failed: {e}"))?);
    }
    Ok(builder.build())
}

fn fetch_text(url: &str, proxy_url: Option<&str>) -> Result<String, String> {
    use std::io::Read;
    let agent = agent_for(proxy_url, 30)?;
    let response = agent
        .get(url)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("Download failed: {e}"))?;
    // Release JSON / SHA256SUMS are small; cap the read so a broken
    // or hostile endpoint cannot stream unbounded data into memory.
    let mut text = String::new();
    response
        .into_reader()
        .take(2 * 1024 * 1024)
        .read_to_string(&mut text)
        .map_err(|e| format!("Download failed: {e}"))?;
    Ok(text)
}

fn fetch_bytes(url: &str, proxy_url: Option<&str>) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let agent = agent_for(proxy_url, 300)?;
    let response = agent
        .get(url)
        .call()
        .map_err(|e| format!("Download failed: {e}"))?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(400 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Download failed: {e}"))?;
    if bytes.len() > 400 * 1024 * 1024 {
        // Never silently truncate: a truncated package would only
        // fail the checksum with a misleading message.
        return Err("The update package is unexpectedly large; download discarded.".to_string());
    }
    Ok(bytes)
}

/// Download the newest release asset for this platform, verify its
/// SHA-256 against the release SHA256SUMS.txt, and write it to a
/// temp file. Nothing is installed here; a checksum mismatch is a
/// hard error and the file is deleted.
/// Refuse to install anything that is not strictly newer than the
/// running version. The check-then-install flow re-fetches "latest"
/// at install time, so without this a release pulled/replaced
/// between check and install (or a stray install click while up to
/// date) would silently downgrade the app.
fn ensure_newer(current_version: &str, tag: &str) -> Result<(), String> {
    if is_newer(current_version, tag) {
        Ok(())
    } else {
        Err(format!(
            "The latest release ({}) is not newer than this version ({current_version}); nothing was installed.",
            tag.trim_start_matches('v')
        ))
    }
}

/// An asset name from the release JSON must be a plain file name.
/// Joining it onto the temp dir unsanitized would let a crafted
/// name ("../../x64-setup.exe") write the verified package outside
/// the temp folder.
fn safe_asset_name(name: &str) -> Option<String> {
    let base = std::path::Path::new(name).file_name()?.to_str()?;
    if base == name && !base.is_empty() && !base.contains(['/', '\\']) {
        Some(base.to_string())
    } else {
        None
    }
}

/// `still_allowed` is re-checked before every network stage
/// (release list, checksums, package) and again before the
/// verified package is written: a route change or an app lock
/// landing between stages must stop the download instead of
/// letting the next stage leave on the new route (e.g. Direct,
/// exposing the real IP the user just routed away from) or
/// staging an installer behind the lock screen. The caller
/// re-checks once more immediately before launching it.
pub fn download_verified_update(
    current_version: &str,
    proxy_url: Option<&str>,
    still_allowed: &dyn Fn() -> Result<(), String>,
) -> Result<std::path::PathBuf, String> {
    still_allowed()?;
    let body = fetch_text(LATEST_API, proxy_url)?;
    let value: serde_json::Value =
        serde_json::from_str(&body).map_err(|_| "Release list unreadable.".to_string())?;
    let (tag, _url) =
        parse_release_json(&body).ok_or_else(|| "Release list unreadable.".to_string())?;
    ensure_newer(current_version, &tag)?;
    let assets: Vec<ReleaseAsset> = value
        .get("assets")
        .and_then(|a| a.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|asset| {
                    Some(ReleaseAsset {
                        name: asset.get("name")?.as_str()?.to_string(),
                        url: asset.get("browser_download_url")?.as_str()?.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    #[cfg(target_os = "linux")]
    let linux_format = detect_linux_format();
    #[cfg(not(target_os = "linux"))]
    let linux_format = LinuxFormat::Unknown;
    let asset = pick_asset_for(
        &assets,
        std::env::consts::OS,
        std::env::consts::ARCH,
        linux_format,
    )
    .ok_or_else(|| "No update package for this platform in the latest release.".to_string())?
    .clone();
    let sums_asset = assets
        .iter()
        .find(|a| a.name == "SHA256SUMS.txt")
        .ok_or_else(|| "The release has no SHA256SUMS.txt to verify against.".to_string())?;
    if !trusted_github_url(&asset.url) || !trusted_github_url(&sums_asset.url) {
        return Err(
            "The update download address is not this project's GitHub release; nothing was downloaded."
                .to_string(),
        );
    }
    still_allowed()?;
    let sums = fetch_text(&sums_asset.url, proxy_url)?;
    let expected = expected_checksum(&sums, &asset.name)
        .ok_or_else(|| format!("{} is not listed in SHA256SUMS.txt.", asset.name))?;
    still_allowed()?;
    let bytes = fetch_bytes(&asset.url, proxy_url)?;
    let actual = sha256_hex(&bytes);
    if actual != expected {
        return Err(format!(
            "Checksum mismatch for {} — download discarded, nothing installed.",
            asset.name
        ));
    }
    still_allowed()?;
    let file_name = safe_asset_name(&asset.name)
        .ok_or_else(|| "The update package name is not valid.".to_string())?;
    // Unique private staging dir: the old predictable
    // temp_dir/<asset name> path could be pre-planted as a symlink
    // on shared-temp systems, redirecting the write (and the later
    // installer launch) to an attacker-chosen target.
    let staging = std::env::temp_dir().join(format!("muse-deck-update-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&staging).map_err(|e| format!("Could not save the update: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&staging, std::fs::Permissions::from_mode(0o700));
    }
    let path = staging.join(&file_name);
    std::fs::write(&path, &bytes).map_err(|e| format!("Could not save the update: {e}"))?;
    Ok(path)
}

/// Single-quote a path for a PowerShell script. A username with an
/// apostrophe (C:\\Users\\O'Brien\\...) used to break the generated
/// script, so the installer silently never started while the app
/// still exited.
#[cfg(any(target_os = "windows", test))]
fn powershell_quote(path: &std::path::Path) -> String {
    format!("'{}'", path.display().to_string().replace('\'', "''"))
}

/// Single-quote a path for a POSIX sh script (same apostrophe bug).
#[cfg(any(target_os = "macos", test))]
fn sh_quote(path: &std::path::Path) -> String {
    format!("'{}'", path.display().to_string().replace('\'', "'\\''"))
}

/// The macOS install script: stage the new bundle beside the
/// old one, swap, and *restore the old bundle if the swap
/// fails*. The previous &&-chain moved the running app to
/// `.old`, and when moving the new bundle in then failed, the
/// chain just stopped — `.old` was never moved back and `open`
/// targeted a path that no longer existed, leaving no app.
/// Extracted so the rollback shape is unit-tested (the script
/// itself only runs on macOS).
#[cfg(any(target_os = "macos", test))]
fn macos_update_script(package: &std::path::Path) -> String {
    format!(
        "M=$(mktemp -d); \
         hdiutil attach -nobrowse -mountpoint \"$M\" {} >/dev/null || exit 1; \
         APP=$(ls -d \"$M\"/*.app | head -1); \
         if [ -z \"$APP\" ]; then hdiutil detach \"$M\" >/dev/null; exit 1; fi; \
         DEST=/Applications; [ -w \"$DEST\" ] || DEST=\"$HOME/Applications\"; \
         mkdir -p \"$DEST\"; NAME=$(basename \"$APP\"); \
         rm -rf \"$DEST/.$NAME.new\"; \
         if cp -R \"$APP\" \"$DEST/.$NAME.new\"; then \
           rm -rf \"$DEST/$NAME.old\"; \
           if [ ! -e \"$DEST/$NAME\" ] || mv \"$DEST/$NAME\" \"$DEST/$NAME.old\"; then \
             if mv \"$DEST/.$NAME.new\" \"$DEST/$NAME\"; then \
               rm -rf \"$DEST/$NAME.old\"; \
             else \
               rm -rf \"$DEST/.$NAME.new\"; \
               if [ -e \"$DEST/$NAME.old\" ]; then mv \"$DEST/$NAME.old\" \"$DEST/$NAME\"; fi; \
             fi; \
           else \
             rm -rf \"$DEST/.$NAME.new\"; \
           fi; \
         fi; \
         hdiutil detach \"$M\" >/dev/null; \
         sleep 2; \
         if [ -e \"$DEST/$NAME\" ]; then open \"$DEST/$NAME\"; fi",
        sh_quote(package)
    )
}

/// Relaunch after a short delay. The caller exits right after
/// launch_installer returns; spawning the new copy immediately
/// raced that exit — the single-instance plugin focused the old
/// process and the new one quit, then the old one exited and no
/// app was left running.
#[cfg(target_os = "linux")]
fn relaunch_delayed(target: &std::path::Path) -> Result<(), String> {
    std::process::Command::new("sh")
        .args(["-c", "sleep 2; exec \"$1\"", "muse-deck-relaunch"])
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Update installed but relaunch failed: {e}"))
}

/// Launch the platform installer for a verified package and return;
/// the caller exits the app so the installer can replace it, and the
/// helper relaunches Muse Deck afterwards where the platform allows.
pub fn launch_installer(package: &std::path::Path) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        // NSIS silent install, then relaunch. The installer hooks
        // close the running app first (same as a manual upgrade).
        let script = format!(
            "Start-Process -FilePath {} -ArgumentList '/S' -Wait; Start-Process -FilePath {}",
            powershell_quote(package),
            powershell_quote(&exe)
        );
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
            .spawn()
            .map_err(|e| format!("Could not start the installer: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        let script = macos_update_script(package);
        std::process::Command::new("sh")
            .args(["-c", &script])
            .spawn()
            .map_err(|e| format!("Could not start the installer: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        let name = package
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        if name.ends_with(".AppImage") {
            if let Ok(appimage) = std::env::var("APPIMAGE") {
                let target = std::path::PathBuf::from(appimage);
                let staged = target.with_extension("AppImage.new");
                std::fs::copy(package, &staged)
                    .map_err(|e| format!("Could not stage the update: {e}"))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ =
                        std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755));
                }
                std::fs::rename(&staged, &target)
                    .map_err(|e| format!("Could not replace the AppImage: {e}"))?;
                relaunch_delayed(&target)?;
            } else {
                // Not running as an AppImage: hand the package to
                // the system opener and let the user finish — but
                // report Err so the caller does NOT exit: nothing
                // was installed yet, and exiting left no app.
                tauri_plugin_opener::open_path(package, None::<&str>).map_err(|e| e.to_string())?;
                return Err(
                    "The update package was opened for manual install; Muse Deck stays open until you finish installing it."
                        .to_string(),
                );
            }
        } else if name.ends_with(".deb") || name.ends_with(".rpm") {
            let format = if name.ends_with(".deb") {
                LinuxFormat::Deb
            } else {
                LinuxFormat::Rpm
            };
            let argv = linux_install_argv(format, package, on_path("dnf"))
                .ok_or_else(|| "No installer for this package format.".to_string())?;
            // One attempt, one password prompt: a cancelled or
            // failed install is reported, never retried through a
            // second prompt the user did not ask for.
            let status = std::process::Command::new(&argv[0])
                .args(&argv[1..])
                .status()
                .map_err(|e| format!("Could not start the installer: {e}"))?;
            if !status.success() {
                // Cancelled/failed: Err, so the caller keeps the
                // current app running instead of exiting.
                return Err(
                    "Package install was cancelled or failed; the current version keeps running."
                        .to_string(),
                );
            }
            relaunch_delayed(&exe)?;
        } else {
            return Err(format!("Unknown update package format: {name}"));
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (package, exe);
        return Err("In-app install is not supported on this platform.".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_comparison() {
        assert!(is_newer("0.1.5", "v0.1.6"));
        assert!(is_newer("0.1.5", "v0.2.0"));
        assert!(is_newer("0.1.5", "1.0.0"));
        assert!(!is_newer("0.1.5", "v0.1.5"));
        assert!(!is_newer("0.1.5", "v0.1.4"));
        // Prereleases and junk are never offered.
        assert!(!is_newer("0.1.5", "v0.2.0-beta.1"));
        assert!(!is_newer("0.1.5", "nightly"));
        assert!(!is_newer("0.1.5", "v0.2"));
    }

    #[test]
    fn release_json_parsing() {
        // A release URL outside this repo on github.com is never
        // handed to the UI/opener; fall back to the releases page.
        let body = r#"{"tag_name":"v0.2.0","html_url":"https://example.invalid/r","draft":false,"prerelease":false}"#;
        assert_eq!(
            parse_release_json(body),
            Some(("v0.2.0".to_string(), RELEASES_URL.to_string()))
        );
        let body = r#"{"tag_name":"v0.2.0","html_url":"https://github.com/moccalatte/muse-deck/releases/tag/v0.2.0"}"#;
        assert_eq!(
            parse_release_json(body).unwrap().1,
            "https://github.com/moccalatte/muse-deck/releases/tag/v0.2.0"
        );
        assert!(trusted_github_url(
            "https://github.com/moccalatte/muse-deck/releases/download/v0.2.0/x.exe"
        ));
        assert!(!trusted_github_url(
            "http://github.com/moccalatte/muse-deck/x"
        ));
        assert!(!trusted_github_url("https://github.com/other/repo/x"));
        assert!(!trusted_github_url("https://127.0.0.1/x"));
        let pre = r#"{"tag_name":"v0.2.0","prerelease":true}"#;
        assert!(parse_release_json(pre).is_none());
        assert!(parse_release_json("not json").is_none());
    }
    #[test]
    fn install_refuses_same_or_older_release() {
        assert!(ensure_newer("0.3.7", "v0.3.8").is_ok());
        assert!(ensure_newer("0.3.7", "v0.3.7").is_err());
        assert!(ensure_newer("0.3.7", "v0.3.6").is_err());
        assert!(ensure_newer("0.3.7", "nightly").is_err());
    }

    #[test]
    fn asset_name_cannot_escape_temp_dir() {
        assert_eq!(
            safe_asset_name("Muse.Deck_0.3.8_x64-setup.exe").as_deref(),
            Some("Muse.Deck_0.3.8_x64-setup.exe")
        );
        assert!(safe_asset_name("../../x64-setup.exe").is_none());
        assert!(safe_asset_name("sub/dir/x64-setup.exe").is_none());
        assert!(safe_asset_name("..\\..\\x64-setup.exe").is_none());
    }

    #[test]
    fn installer_script_paths_are_quoted() {
        let path = std::path::Path::new("C:\\Users\\O'Brien\\Muse Deck setup.exe");
        assert_eq!(
            powershell_quote(path),
            "'C:\\Users\\O''Brien\\Muse Deck setup.exe'"
        );
        let mac = std::path::Path::new("/tmp/O'Brien/Muse Deck.dmg");
        assert_eq!(sh_quote(mac), "'/tmp/O'\\''Brien/Muse Deck.dmg'");
    }

    #[test]
    fn macos_update_script_restores_old_app_on_swap_failure() {
        let script = macos_update_script(std::path::Path::new("/tmp/Muse Deck.dmg"));
        // Rollback: a failed move-in restores the .old bundle.
        assert!(
            script.contains("mv \"$DEST/$NAME.old\" \"$DEST/$NAME\""),
            "{script}"
        );
        // The staged copy is cleaned up on failure, the old app
        // is only deleted after the new one is in place, and
        // `open` only runs when an app actually exists there.
        assert!(script.contains("rm -rf \"$DEST/.$NAME.new\""));
        let swap = script.find("mv \"$DEST/.$NAME.new\"").unwrap();
        let drop_old = script.rfind("rm -rf \"$DEST/$NAME.old\"").unwrap();
        assert!(swap < drop_old, "{script}");
        assert!(script.contains("if [ -e \"$DEST/$NAME\" ]; then open"));
        // Package path stays sh-quoted.
        assert!(script.contains("'/tmp/Muse Deck.dmg'"), "{script}");
    }

    /// Run the macOS script for real (Linux only: /Applications
    /// is absent there, so DEST falls back to $HOME/Applications)
    /// with hdiutil/open/sleep stubbed and the swap move forced
    /// to fail: the old bundle must be restored, not stranded as
    /// `.old` with nothing at the app path.
    #[cfg(target_os = "linux")]
    #[test]
    fn macos_update_script_rollback_runs() {
        use std::os::unix::fs::PermissionsExt;
        let root =
            std::env::temp_dir().join(format!("muse-deck-mac-update-{}", uuid::Uuid::new_v4()));
        let home = root.join("home");
        let bin = root.join("bin");
        let dest = home.join("Applications");
        let app = dest.join("Muse Deck.app");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(app.join("version"), "old").unwrap();
        let stub = |name: &str, body: &str| {
            let path = bin.join(name);
            std::fs::write(&path, body).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        stub(
            "hdiutil",
            "#!/bin/sh\nif [ \"$1\" = attach ]; then\n  while [ $# -gt 0 ]; do if [ \"$1\" = -mountpoint ]; then M=\"$2\"; fi; shift; done\n  mkdir -p \"$M/Muse Deck.app\"\n  printf new > \"$M/Muse Deck.app/version\"\nfi\nexit 0\n",
        );
        stub("open", "#!/bin/sh\nprintf '%s' \"$1\" > \"$HOME/opened\"\n");
        stub("sleep", "#!/bin/sh\nexit 0\n");
        // Fail only the staged-bundle move-in when asked.
        stub(
            "mv",
            "#!/bin/sh\ncase \"$1\" in *.new) if [ -n \"$FAIL_SWAP\" ]; then exit 1; fi;; esac\nexec /bin/mv \"$@\"\n",
        );
        let script = macos_update_script(std::path::Path::new("/tmp/Muse Deck.dmg"));
        let run = |fail_swap: bool| {
            std::process::Command::new("sh")
                .args(["-c", &script])
                .env("HOME", &home)
                .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
                .env("FAIL_SWAP", if fail_swap { "1" } else { "" })
                .status()
                .unwrap()
        };
        // Swap fails: old app restored in place, no .old/.new left.
        assert!(run(true).success());
        assert_eq!(
            std::fs::read_to_string(app.join("version")).unwrap(),
            "old",
            "failed swap must restore the old bundle"
        );
        assert!(!dest.join("Muse Deck.app.old").exists());
        assert!(!dest.join(".Muse Deck.app.new").exists());
        // Swap succeeds: new app in place, old copy gone.
        assert!(run(false).success());
        assert_eq!(std::fs::read_to_string(app.join("version")).unwrap(), "new");
        assert!(!dest.join("Muse Deck.app.old").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn download_stops_when_guard_refuses() {
        // Route changed / app locked before the first stage:
        // the guard's error wins and no network fetch happens
        // (an unreachable proxy would otherwise error first
        // with a download message, not the guard's).
        let err = download_verified_update("0.1.5", Some("socks5://127.0.0.1:1"), &|| {
            Err("route changed".to_string())
        })
        .unwrap_err();
        assert_eq!(err, "route changed");
    }

    #[test]
    fn skip_this_version_silences_only_that_release() {
        assert!(should_offer("0.1.9", None, false));
        assert!(!should_offer("0.1.9", Some("0.1.9"), false));
        assert!(should_offer("0.1.9", Some("0.1.9"), true));
        assert!(should_offer("0.2.0", Some("0.1.9"), false));
    }
    #[test]
    fn asset_pick_and_checksum() {
        let assets = vec![
            ReleaseAsset {
                name: "Muse.Deck_0.3.6_x64-setup.exe".into(),
                url: "u1".into(),
            },
            ReleaseAsset {
                name: "Muse.Deck_0.3.6_aarch64.dmg".into(),
                url: "u2".into(),
            },
            ReleaseAsset {
                name: "Muse.Deck_0.3.6_x64.dmg".into(),
                url: "u3".into(),
            },
            ReleaseAsset {
                name: "Muse.Deck_0.3.6_amd64.AppImage".into(),
                url: "u4".into(),
            },
            ReleaseAsset {
                name: "Muse.Deck_0.3.6_amd64.deb".into(),
                url: "u5".into(),
            },
            ReleaseAsset {
                name: "MuseDeck-0.3.6-android.apk".into(),
                url: "u6".into(),
            },
            ReleaseAsset {
                name: "Muse.Deck_0.3.6_arm64-setup.exe".into(),
                url: "u7".into(),
            },
        ];
        assert_eq!(
            pick_asset_for(&assets, "windows", "x86_64", LinuxFormat::Unknown)
                .unwrap()
                .url,
            "u1"
        );
        assert_eq!(
            pick_asset_for(&assets, "windows", "aarch64", LinuxFormat::Unknown)
                .unwrap()
                .url,
            "u7"
        );
        assert_eq!(
            pick_asset_for(&assets, "macos", "aarch64", LinuxFormat::Unknown)
                .unwrap()
                .url,
            "u2"
        );
        assert_eq!(
            pick_asset_for(&assets, "macos", "x86_64", LinuxFormat::Unknown)
                .unwrap()
                .url,
            "u3"
        );
        assert_eq!(
            pick_asset_for(&assets, "linux", "x86_64", LinuxFormat::Unknown)
                .unwrap()
                .url,
            "u4"
        );
        assert!(pick_asset_for(&assets, "linux", "aarch64", LinuxFormat::Unknown).is_none());
        // Format-aware: a deb/rpm install never gets the AppImage,
        // and a missing same-format asset is an honest None.
        let mut with_rpm = assets.clone();
        with_rpm.push(ReleaseAsset {
            name: "Muse.Deck-0.3.6-1.x86_64.rpm".into(),
            url: "u8".into(),
        });
        assert_eq!(
            pick_asset_for(&with_rpm, "linux", "x86_64", LinuxFormat::Deb)
                .unwrap()
                .url,
            "u5"
        );
        assert_eq!(
            pick_asset_for(&with_rpm, "linux", "x86_64", LinuxFormat::Rpm)
                .unwrap()
                .url,
            "u8"
        );
        assert_eq!(
            pick_asset_for(&with_rpm, "linux", "x86_64", LinuxFormat::AppImage)
                .unwrap()
                .url,
            "u4"
        );
        assert!(pick_asset_for(&assets, "linux", "x86_64", LinuxFormat::Rpm).is_none());
        assert_eq!(linux_format_from(true, true, true), LinuxFormat::AppImage);
        assert_eq!(linux_format_from(false, true, true), LinuxFormat::Deb);
        assert_eq!(linux_format_from(false, false, true), LinuxFormat::Rpm);
        assert_eq!(linux_format_from(false, false, false), LinuxFormat::Unknown);
        let deb_argv = linux_install_argv(
            LinuxFormat::Deb,
            std::path::Path::new("/tmp/muse-deck.deb"),
            true,
        )
        .unwrap();
        assert_eq!(deb_argv[..4], ["pkexec", "apt-get", "install", "-y"]);
        let rpm_argv = linux_install_argv(
            LinuxFormat::Rpm,
            std::path::Path::new("/tmp/muse-deck.rpm"),
            true,
        )
        .unwrap();
        assert_eq!(rpm_argv[..4], ["pkexec", "dnf", "install", "-y"]);
        // No dnf: rpm -U is chosen up front, so cancelling the
        // one prompt never triggers a second one.
        let rpm_no_dnf = linux_install_argv(
            LinuxFormat::Rpm,
            std::path::Path::new("/tmp/muse-deck.rpm"),
            false,
        )
        .unwrap();
        assert_eq!(rpm_no_dnf[..3], ["pkexec", "rpm", "-U"]);
        assert!(linux_install_argv(
            LinuxFormat::AppImage,
            std::path::Path::new("/tmp/x.AppImage"),
            true
        )
        .is_none());
        let hash = sha256_hex(b"hello");
        assert_eq!(
            hash,
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        let sums = format!("{hash}  Muse.Deck_0.3.6_amd64.AppImage\n");
        assert_eq!(
            expected_checksum(&sums, "Muse.Deck_0.3.6_amd64.AppImage"),
            Some(hash)
        );
        assert!(expected_checksum(&sums, "other").is_none());
    }
}
