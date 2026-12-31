// Desktop download folder manager contract: a full page (rail
// icon) listing the files directly inside the download folder
// with name/size/time/image thumbnail, open file, open folder,
// delete one and delete all behind confirmations, EN/ID, and a
// backend guard that only ever touches that one folder.
// Android keeps its own one-tap download flow, untouched.
// Run: node tests/downloads-manager.test.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const html = read("index.html");
const css = read("src/styles.css");
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");
const lib = read("src-tauri/src/lib.rs");
const files = read("src-tauri/src/download_files.rs");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Reachable three ways: rail icon, Settings, status strip.
for (const id of [
  "rail-downloads", "panel-downloads", "downloads-back",
  "downloads-refresh", "downloads-open-folder",
  "downloads-delete-all", "downloads-folder", "downloads-fallback",
  "downloads-summary", "downloads-status", "downloads-list",
  "download-manage",
]) {
  assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
}
assert.match(html, /id="rail-downloads"[^>]*data-panel="downloads"/);
assert.match(main, /\$\("status-download"\)\.addEventListener\("click", \(\) => showPanel\("downloads"\)\)/);
assert.match(main, /\$\("download-manage"\)\.addEventListener\("click", \(\) => showPanel\("downloads"\)\)/);
assert.match(main, /\$\("downloads-back"\)\.addEventListener\("click", \(\) => showPanel\("accounts"\)\)/);
ok("rail icon, Settings button and status strip all reach Downloads");

// Full page like Room: native account webview hidden, column
// gone, fresh listing on every entry, Escape returns.
assert.match(main, /type PanelId = [^;]*"downloads"/);
assert.match(main, /return panel === "room" \|\| panel === "downloads";/);
assert.match(main, /"accounts", "projects", "route", "privacy", "settings", "room", "downloads"/);
assert.match(main, /app\.classList\.toggle\("downloads-open", activePanel === "downloads"\)/);
assert.match(main, /if \(panel === "downloads"\) void loadDownloads\(\);/);
assert.match(css, /#app\.downloads-open #sidebar \{ display: none; \}/);
assert.match(css, /#app\.downloads-open #view-host \{ display: none; \}/);
assert.match(css, /\.download-row \{[^}]*min-width: 0;/);
assert.ok(css.includes(".download-row { flex-wrap: wrap; }"), "narrow row wrap missing");
ok("full page hides sidebar + account view, reloads on entry, wraps narrow");

// Rows show name, size, time; names are text, never HTML, so a
// hostile file name cannot inject markup into the shell.
assert.match(main, /name\.textContent = entry\.name;/);
assert.match(main, /formatDownloadBytes\(entry\.sizeBytes\)/);
assert.match(main, /formatDownloadTime\(entry\.modifiedMs\)/);
assert.ok(!/innerHTML[^;]*entry\.name/.test(main), "file name reaches innerHTML");
assert.match(main, /aria-label", `\$\{t\("dlOpen"\)\} \$\{entry\.name\}`/);
assert.match(main, /aria-label", `\$\{t\("dlDelete"\)\} \$\{entry\.name\}`/);
ok("rows carry name/size/time as text with labelled actions");

// Image thumbnails: lazy (IntersectionObserver), capped
// concurrency, cached including the negative answer.
assert.match(main, /new IntersectionObserver\(/);
assert.match(main, /downloadThumbCache/);
assert.match(main, /downloadThumbsInFlight < 3/);
assert.match(main, /invoke<string \| null>\("download_file_thumbnail"/);
assert.match(main, /if \(entry\.isImage\) fillDownloadThumb/);
ok("thumbnails load lazily, at most 3 at a time, cached");

// Delete one and delete all both confirm first, say permanent,
// and send exactly the names on screen at confirm time.
assert.match(main, /function confirmDeleteDownload/);
assert.match(main, /title: t\("dlDeleteTitle", \{ name: entry\.name \}\)/);
assert.match(main, /bodyHtml: `<p>\$\{escapeHtml\(t\("dlDeleteBody"\)\)\}<\/p>`/);
assert.match(main, /function confirmDeleteAllDownloads/);
assert.match(main, /const names = listing\.files\.map\(\(f\) => f\.name\);/);
assert.match(main, /dlDeleteAllTruncatedBody/);
assert.match(main, /invoke<DownloadDeleteOutcome>\(\s*"delete_download_files",\s*\{ folder: listing\.folder, names \}/);
assert.match(main, /dlDeletePartial/);
assert.match(main, /dlDeleteFailedAll/);
ok("delete confirms, is permanent-worded, sends confirmed names only");

// Opening a program/page-like file confirms first; plain files
// open directly through the backend opener. Behavioural: run
// the real set + predicate extracted from main.ts.
assert.match(main, /RISKY_DOWNLOAD_EXTS/);
{
  const riskySrc = main
    .split("const RISKY_DOWNLOAD_EXTS")[1]
    .split("\nfunction downloadThumbKey")[0]
    .replace("(name: string): boolean", "(name)");
  const isRiskyDownload = new Function(
    `const RISKY_DOWNLOAD_EXTS${riskySrc}; return isRiskyDownload;`,
  )();
  for (const name of [
    // Executables / installers / packages.
    "setup.exe", "setup.MSI", "patch.msp", "app.msixbundle",
    "app.appinstaller", "tool.apk", "tool.deb", "tool.AppImage",
    "lib.dll", "core.jar", "boot.efi.exe",
    // Browser / editor extension packages install code.
    "ext.vsix", "ext.crx", "ext.xpi", "ext.VSIX",
    // Scripts.
    "run.bat", "run.ps1", "run.psm1", "run.vbs", "run.js",
    "run.mjs", "run.sh", "run.fish", "run.py", "run.php",
    "run.command", "run.applescript", "run.workflow",
    // Launchers / shortcuts / shell integration.
    "open.lnk", "open.url", "open.webloc", "open.desktop",
    "open.scf", "open.library-ms", "open.search-ms",
    "open.settingcontent-ms", "open.appref-ms", "fix.reg",
    "fix.inf", "theme.themepack", "help.chm",
    // Macro-carrying documents.
    "invoice.docm", "invoice.xlsm", "invoice.xlsb",
    "invoice.pptm", "legacy.doc", "legacy.xls", "legacy.ppt",
    "addin.xlam", "addin.xll", "data.accdb", "doc.odt",
    "sheet.ods", "note.rtf",
    // Disk / VM images.
    "disk.iso", "disk.img", "disk.dmg", "disk.vhd",
    "disk.vhdx", "disk.vmdk", "disk.qcow2", "disk.wim",
    "disk.ova",
    // Page-like + certificate imports.
    "page.html", "page.mhtml", "page.svg", "page.xml",
    "mail.eml", "cert.cer", "cert.pfx",
    // No extension / disguised extension: binaries and
    // shebang scripts arrive nameless on Linux/macOS, and
    // Windows strips trailing dots/spaces off "setup.exe.".
    "payload", ".hidden", "setup.exe.", "setup.exe ",
    "notes.txt:payload", "photo.jpg.exe", "archive.zip.scr",
  ]) {
    assert.equal(isRiskyDownload(name), true, `${name} must confirm`);
  }
  for (const name of [
    "report.pdf", "report.docx", "sheet.xlsx", "slides.pptx",
    "photo.jpg", "photo.png", "clip.mp4", "song.mp3",
    "archive.zip", "archive.tar.gz", "notes.txt", "data.csv",
    "data.json", "book.epub",
  ]) {
    assert.equal(isRiskyDownload(name), false, `${name} opens directly`);
  }
}
assert.match(main, /title: t\("dlRiskyTitle", \{ name: entry\.name \}\)/);
assert.match(main, /invoke\("open_download_file", \{/);
assert.match(main, /invoke\("open_download_folder", \{ folder: listing\.folder \}\)/);
ok("risky opens confirm; open file/folder go through the backend");

// Busy state disables every action (no double delete), focus
// lands somewhere sane after a row disappears, and locking the
// app clears the list so names do not sit behind the lock.
assert.match(main, /"downloads-delete-all"\)\.disabled =\s*downloadsBusy/);
assert.match(main, /del\.disabled = downloadsBusy;/);
assert.match(main, /open\.disabled = downloadsBusy;/);
assert.match(main, /buttons\[Math\.min\(focusIndex, buttons\.length - 1\)\]/);
assert.match(main, /activePanel === "downloads" && !snapshot\?\.locked/);
assert.match(main, /function clearDownloadsForLock\(\)/);
assert.match(main, /clearDownloadsForLock\(\);/);
assert.match(main, /downloadThumbCache\.clear\(\);/);
assert.match(main, /downloadThumbCache\.size > 120/);
assert.match(main, /downloadThumbObserver\?\.disconnect\(\);/);
assert.match(main, /Always clear busy: locking mid-load/);
ok("busy disables actions, focus restored, lock clears the list");

// Backend commands exist, are registered, refuse while locked,
// and every action re-checks folder + file before touching disk.
for (const cmd of [
  "list_download_files", "open_download_file", "open_download_folder",
  "delete_download_files", "download_file_thumbnail",
]) {
  assert.ok(lib.includes(`async fn ${cmd}(`), `missing command ${cmd}`);
  assert.ok(lib.includes(`            ${cmd},`), `command ${cmd} not registered`);
}
assert.match(lib, /fn download_manager_folders[\s\S]*?Muse Deck is locked\./);
assert.equal(
  (lib.match(/download_files::checked_folder\(/g) || []).length, 4,
  "every action must re-check the claimed folder",
);
assert.match(lib, /download_files::checked_file\(&folder, &name\)/);
assert.match(lib, /\.open_path\(path\.to_string_lossy\(\)\.to_string\(\), None::<&str>\)/);
assert.match(lib, /\.open_path\(folder\.to_string_lossy\(\)\.to_string\(\), None::<&str>\)/);
ok("commands registered, locked-refusing, folder+file re-checked");

// Traversal guard: plain names only, canonical direct child,
// symlinks refused, claimed folder must be custom-or-system.
assert.match(files, /pub fn validate_name\(name: &str, windows: bool\)/);
assert.match(files, /c == '\/' \|\| c == '\\0' \|\| c\.is_control\(\)/);
assert.match(files, /bytes\[1\] == b':'/);
assert.match(files, /name\.contains\('\\\\'\) \|\| name\.contains\(':'\)/);
assert.match(files, /"CON"\s*\| "PRN"\s*\| "AUX"\s*\| "NUL"/);
assert.match(files, /meta\.file_type\(\)\.is_symlink\(\) \|\| !meta\.is_file\(\)/);
assert.match(files, /canonical_file\.parent\(\) != Some\(canonical_folder\.as_path\(\)\)/);
assert.match(files, /pub fn checked_folder\(/);
assert.ok(!files.split("#[cfg(test)]")[0].includes("temp_dir"),
  "manager must never fall back to a temp folder");
assert.match(files, /Never a temp folder/);
ok("path traversal, symlink escape and foreign folders refused");

// Listing honesty: direct regular files only, probe file hidden,
// capped with a truncated flag, totals count everything.
assert.match(files, /pub const MAX_LISTED: usize = 500;/);
assert.match(files, /PROBE_PREFIX/);
assert.match(files, /let truncated = total_files > MAX_LISTED;/);
assert.match(files, /custom_folder_unavailable/);
assert.match(files, /sort_by\(\|a, b\| \{\s*b\.modified_ms/);
ok("listing is direct-files-only, capped, newest first, honest totals");

// Delete: exact names, deduped, batch-capped, failures named.
assert.match(files, /MAX_DELETE_BATCH/);
assert.match(files, /seen\.insert\(name\.clone\(\)\)/);
assert.match(files, /failed\.push\(name\.clone\(\)\)/);
assert.match(files, /std::fs::remove_file\(&path\)/);
assert.ok(!files.split("#[cfg(test)]")[0].includes("remove_dir_all"), "delete must never recurse");
ok("delete is exact-name, deduped, capped, failures reported");

// Thumbnails: magic bytes decide, size + declared-pixel caps.
assert.match(files, /MAX_THUMBNAIL_BYTES: u64 = 4 \* 1024 \* 1024/);
assert.match(files, /MAX_THUMBNAIL_PIXELS: u64 = 50_000_000/);
assert.match(files, /fn image_kind\(bytes: &\[u8\]\)/);
assert.match(files, /data:\{mime\};base64,/);
assert.ok(!files.includes('"image/svg'), "svg must never thumbnail");
ok("thumbnail magic/size/pixel guards present, no svg");

// EN + ID for every manager string, and backend sentences map
// to plain localized errors instead of leaking raw English.
const dlKeys = [
  "dlPanel", "dlBack", "dlSubtitle", "dlManage", "dlRefresh",
  "dlOpenFolder", "dlDeleteAll", "dlFolderLine", "dlFallbackWarn",
  "dlSummary", "dlSummaryTruncated", "dlEmptyTitle", "dlEmptyBody",
  "dlLoading", "dlRetry", "dlOpen", "dlDelete", "dlUnknownTime",
  "dlDeleteTitle", "dlDeleteBody", "dlDeleteConfirm",
  "dlDeleteAllTitle", "dlDeleteAllBody", "dlDeleteAllTruncatedBody",
  "dlDeletedOne", "dlDeletedMany", "dlDeletePartial",
  "dlDeleteFailedAll", "dlRiskyTitle", "dlRiskyBody",
  "dlRiskyConfirm", "dlErrFolderChanged", "dlErrFolderUnavailable",
  "dlErrFolderRead", "dlErrGone", "dlErrOpen", "dlErrOpenFolder", "dlErrBadName",
];
for (const key of dlKeys) {
  const at = i18n.indexOf(`${key}: {`);
  const entry = at < 0 ? null : [i18n.slice(at, at + 700)];
  assert.ok(entry, `missing i18n ${key}`);
  assert.match(entry[0], /en: "/, `${key} missing en`);
  assert.match(entry[0], /id: "/, `${key} missing id`);
}
for (const key of ["dlErrFolderChanged", "dlErrFolderUnavailable", "dlErrFolderRead", "dlErrGone", "dlErrOpen"]) {
  assert.ok(i18n.includes(`"${key}"`), `error pattern for ${key} missing`);
}
ok("all manager strings bilingual, backend errors localized");

// Android is untouched by this desktop feature: none of the new
// command/panel names appear anywhere under android/.
const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : [path];
});
for (const path of walk(join(root, "android"))) {
  if (!/\.(kt|java|xml|kts)$/.test(path)) continue;
  const text = readFileSync(path, "utf8");
  assert.ok(
    !/list_download_files|delete_download_files|download_file_thumbnail|dlPanel|panel-downloads/.test(text),
    `desktop downloads feature leaked into ${path}`,
  );
}
ok("Android tree carries none of the desktop manager");

console.log(`\n${passed} checks passed`);
