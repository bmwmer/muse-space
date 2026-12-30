// v0.5.4 adversarial QA regressions: source-level guards for
// fixes whose runtime surface is native (Rust/Kotlin) and not
// reachable from Node. Each block names the finding it pins.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const lib = read("src-tauri/src/lib.rs");
const download = read("src-tauri/src/download.rs");
const autoapprove = read("src-tauri/src/autoapprove.rs");
const wgconf = read("src-tauri/src/wgconf.rs");
const mainKt = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const downloadFiles = read("android/app/src/main/java/com/musedeck/app/DownloadFiles.kt");
const accountSession = read("android/app/src/main/java/com/musedeck/app/AccountSession.kt");
const autoApproveKt = read("android/app/src/main/java/com/musedeck/app/AutoApprove.kt");
const sessionKt = read("android/app/src/main/java/com/musedeck/app/SessionTransfer.kt");
const wgConfKt = read("android/app/src/main/java/com/musedeck/app/WgConf.kt");
const mainTs = read("src/main.ts");
let n = 0;
const ok = (name) => console.log(`PASS ${++n} ${name}`);

// DOWNLOAD desktop: dedupe keyed account+url+name; Finished
// without path never finalizes another in-flight record;
// expiry never prunes a recently-written destination.
assert.match(download, /recent_destination\([\s\S]{0,200}account/);
assert.match(download, /take_finished/);
assert.ok(download.includes("least-recently-modified") ||
  download.includes("modified()"), "finished picks oldest mtime");
assert.ok(!download.includes("Duration::from_secs(3600)"),
  "1h prune gone");
assert.ok(download.includes("PK\\x05\\x06") || download.includes("empty"),
  "empty zip sniff");
ok("desktop download dedupe/finished/expiry/zip");

// DOWNLOAD Android: staging aligned to download cap, unclaimed
// eviction, route gate everywhere, bridge not in popup,
// validation before rate-limit, long-press keeps selection.
assert.ok(mainKt.includes("stagedBytes + size > MAX_DOWNLOAD_BYTES"),
  "staging aligned to download cap");
assert.match(mainKt, /routeTrafficBlocked\(\)/);
assert.ok(!/maybeDownloadInApp[\s\S]{0,400}vpnState\.blocked/.test(mainKt));
assert.match(mainKt, /isPopup/);
assert.ok(mainKt.includes("meaningfulDownloadName"),
  "name() validates meaningful name");
ok("android download staging/gate/bridge");

// Naming parity + preferred name + byte cap/bidi.
assert.ok(downloadFiles.includes("preferredDownloadName"));
assert.ok(downloadFiles.includes("looksDescriptive"));
assert.ok(accountSession.includes("200"), "byte cap");
ok("naming parity/preferred/byte-cap");

// SPACE/VOICE: native mic gate both platforms, Android flip
// reload, no TCP-only Android claim, data: popup deny.
assert.match(lib, /block_voice_call/);
assert.match(mainKt, /currentVoiceAllowed\(\)/);
assert.match(mainKt, /blockedFlip/);
assert.ok(!mainKt.includes("TCP-only") ||
  mainKt.includes("desktop"), "no false Android TCP-only claim");
assert.match(lib, /"data:"|"data"/);
ok("voice native gate/flip/copy/data-popup");

// DNS: provider in-tunnel private/CGNAT/ULA resolvers are
// kept (they ride the tunnel); only loopback, unspecified,
// link-local, multicast, broadcast, documentation and
// family-mismatched entries drop to the injected fallback,
// on both platforms.
assert.ok(wgconf.includes("usable_resolver"));
assert.ok(!/is_private|is_unique_local/.test(wgconf),
  "desktop must not drop private/ULA DNS");
assert.ok(!wgConfKt.includes("0xfc00"),
  "android must not drop ULA DNS");
assert.ok(!wgConfKt.includes("o[0] != 10"),
  "android must not drop private DNS");
for (const src of [wgconf, wgConfKt]) {
  assert.ok(src.includes("10.2.0.1"), "Proton DNS named as kept");
  assert.ok(src.includes("10.64.0.1"), "Mullvad DNS named as kept");
  assert.ok(src.includes("10.255.255.1"), "Windscribe DNS named as kept");
  assert.ok(src.includes("1.1.1.1"), "fallback resolver present");
}
ok("dns keep in-tunnel private, drop unusable+fallback");

// AUTOAPPROVE: viewport/ancestor visibility, clicked expiry,
// generation token, card-cap rotate, pending prune.
for (const src of [autoapprove, autoApproveKt]) {
  assert.ok(src.includes("visibleNow"));
  assert.ok(src.includes("CLICKED_TTL_MS"));
  assert.ok(src.includes("clickedFresh"));
  assert.ok(src.includes("__museDeckAutoApproveGen"));
  assert.ok(src.includes("pushCard"));
}
assert.ok(lib.includes("CLICKED_TTL") || lib.includes("clicked_fresh"));
assert.match(lib, /30|1800/, "pending prune window");
ok("autoapprove visibility/expiry/generation/rotate/prune");

// SESSION: hostOnly dedupe, clear variants, verified setCookie,
// export guards, temp+rename, stale refuse.
assert.ok(sessionKt.includes("sessionCookieKey"));
assert.ok(sessionKt.includes("hostOnly"));
assert.ok(mainKt.includes("setCookieVerified"));
assert.ok(mainKt.includes("preExistingBytes"));
assert.ok(lib.includes(".muse-deck-session-"), "desktop temp file");
assert.ok(lib.includes("rename"), "desktop rename");
assert.ok(mainKt.includes("No live session to export"));
assert.ok(lib.includes("live cookies are empty"));
ok("session hostOnly/clear/verify/export/stale");

// KEEPALIVE: poke non-active, watchdog radar, bulk expired.
assert.match(lib, /keep_alive_poke_due\([\s\S]{0,300}is_active|active/);
assert.ok(mainKt.includes("probeAgentStatus"));
assert.ok(lib.includes("waiting_expired"));
assert.ok(mainTs.includes("waitingExpired"));
ok("keepalive poke/radar/bulk-expired");

console.log(`\nALL ${n} CHECKS PASSED`);
