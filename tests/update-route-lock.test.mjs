// Update download route/lock contract: update traffic always
// goes through the forwarder (Direct included), a route change
// or app lock mid-download stops the next stage instead of
// continuing on the new route / real IP, and the installer
// never launches after a lock (even a lock/unlock cycle).
// Run: node tests/update-route-lock.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lib = readFileSync(join(root, "src-tauri/src/lib.rs"), "utf8");
const update = readFileSync(join(root, "src-tauri/src/update.rs"), "utf8");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// No "direct means no proxy" sampling: that pinned a long
// download to the real IP across a mid-download VPN switch
// or lock. The forwarder dials Direct itself and aborts live
// connections on any route/lock flip.
const proxyFn = lib.split("fn update_proxy_url")[1].split("\n}\n")[0];
assert.match(proxyFn, /forwarder\.proxy_url\(\)/);
assert.doesNotMatch(proxyFn, /is_direct|None/);
assert.match(lib, /check_for_update\(env!\("CARGO_PKG_VERSION"\), Some\(&proxy\)\)/);
ok("update check/download always via forwarder, Direct included");

// The download guard snapshots route + lock generations and
// is handed into the staged download.
const install = lib.split("async fn install_update")[1].split("\n#[tauri::command]")[0];
assert.match(install, /let route_generation = .*route_gate\.current\(\)/);
assert.match(install, /let lock_generation = /);
assert.match(install, /route_gate\.is_current\(route_generation\)/);
assert.match(install, /lock_generation\.load\(Ordering::SeqCst\) != lock_generation/);
assert.match(install, /download_verified_update\([\s\S]*?&still_allowed/);
ok("install snapshots route+lock generations into the download guard");

// Guard re-checked before every network stage and before the
// verified package is written (release list, checksums,
// package, staging write = at least 4 checks).
const download = update
  .split("pub fn download_verified_update")[1]
  .split("\n/// Single-quote")[0];
assert.ok(
  (download.match(/still_allowed\(\)\?;/g) || []).length >= 4,
  "guard before each stage + before writing the package",
);
const stageOrder = [
  "still_allowed()?",
  "fetch_text(LATEST_API",
  "still_allowed()?",
  "fetch_text(&sums_asset.url",
  "still_allowed()?",
  "fetch_bytes(&asset.url",
  "still_allowed()?",
  "std::fs::write(&path",
];
let at = -1;
for (const needle of stageOrder) {
  const next = download.indexOf(needle, at + 1);
  assert.ok(next > at, `stage order: ${needle} after previous`);
  at = next;
}
ok("guard precedes release list, checksums, package, and staging write");

// After the download, lock/route are re-checked immediately
// before the installer launches, and the staged package is
// discarded on refusal — a lock landing in the final moment
// still stops the install.
const afterDownload = install.split("download_verified_update")[1];
const recheckAt = afterDownload.indexOf("lock_generation.load");
const launchAt = afterDownload.indexOf("launch_installer(&package)");
assert.ok(recheckAt >= 0 && launchAt > recheckAt, "re-check before launch");
assert.match(afterDownload, /remove_dir_all\(staging\)/);
ok("installer launch re-checks lock/route and discards the package");

// Every lock bumps the generation, so a lock/unlock cycle
// during the download is still detected (the bare locked
// flag would read false again by launch time).
const lockApp = lib.split("fn lock_app")[1].split("\n#[tauri::command]")[0];
assert.match(lockApp, /locked\.lock\(\)\.unwrap\(\) = true;/);
assert.match(lockApp, /lock_generation\.fetch_add\(1, Ordering::SeqCst\)/);
assert.match(lib, /lock_generation: AtomicU64::new\(0\)/);
ok("lock bumps lock_generation; install compares it");

console.log(`\nALL ${passed} CHECKS PASSED`);
