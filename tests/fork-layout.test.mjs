// Fork Android layout guards. Upstream merges have silently reverted
// fork decisions before (welcome popup, header ✨, right rail, gap CSS,
// update channel); these source-level checks fail fast when that happens.
// Run: node tests/fork-layout.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const main = read(
  "../android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const update = read(
  "../android/app/src/main/java/com/musedeck/app/UpdateCheck.kt",
);
const approve = read(
  "../android/app/src/main/java/com/musedeck/app/AutoApprove.kt",
);
const gradle = read("../android/app/build.gradle.kts");
const androidWorkflow = read("../.github/workflows/android.yml");
const emulatorWorkflow = read("../.github/workflows/android-emulator.yml");
const ciWorkflow = read("../.github/workflows/ci.yml");
const releaseWorkflow = read("../.github/workflows/release.yml");

// 1. Right-side rail pinned to the bottom (thumb zone), above composer.
assert.match(main, /Gravity\.END or Gravity\.BOTTOM/);
assert.match(main, /bottomMargin = dp\(96\)/);
assert.match(main, /chatMenuFrame \?: routeChip/);
ok("right rail bottom-anchored, tour no-VPN target points at page menu");

// 2. No forced welcome board / auto whats-new tour at launch; board on demand.
assert.doesNotMatch(main, /pendingAnnouncementAfterTour/);
assert.doesNotMatch(main, /pendingWhatsNew/);
assert.doesNotMatch(main, /showAnnouncementBoard\(\), 600/);
assert.match(main, /3 -> showAnnouncementBoard\(\)/);
assert.doesNotMatch(main, /private fun whatsNewSteps/);
ok("no launch welcome popup, no dead whats-new tour");

// 3. Header fork buttons: reload + ⋮ only (no ✨ button, no upstream ⬇).
assert.doesNotMatch(main, /"Yang baru di v0\.5\.4 — buka papan pengumuman"/);
assert.match(main, /"⋮"/);
ok("header keeps fork button set (no ✨)");

// 4. Auto-approve stays upstream-original (owner decision): no fork opener.
assert.doesNotMatch(approve, /maybeOpenReviewBar/);
ok("AutoApprove stays upstream default (no fork review-bar opener)");

// 5. Update channel points at the fork repo, not upstream releases.
assert.match(update, /bmwmer\/muse-space\/releases/);
assert.doesNotMatch(update, /moccalatte\/muse-deck\/releases/);
ok("update checker reads fork repo releases only");

// 6. Composer gap CSS + self-correcting sync (restored full version).
assert.match(main, /div\.fixed:has\(textarea\)/);
assert.match(main, /div\.flex\.shrink-0\.flex-col\.py-3:has\(textarea\)/);
assert.match(main, /MutationObserver\(syncSoon\)/);
assert.match(main, /var slack=Math\.round/);
ok("composer gap CSS rules + mutation/resize sync present");

// 7. Session shortcut back in Settings rows.
assert.match(main, /"Kelola sesi \(ekspor \/ impor\)"/);
assert.match(main, /private fun sessionManagerDialog\(\)/);
ok("Settings has Manage sessions shortcut");

// 8. Release signing fails closed without keystore env (opt-out only).
assert.match(gradle, /MUSEDECK_REQUIRE_RELEASE_SIGNING"\) != "0"/);
assert.match(gradle, /Release build refused: MUSEDECK_KEYSTORE_PATH is not set/);
ok("release build refuses to fall back to debug signing");

// 9. Missing VPN deps are fetched by Gradle automatically.
assert.match(gradle, /tasks\.register<Exec>\("fetchAndroidVpnDeps"\)/);
assert.match(gradle, /preBuild"\) \{ dependsOn\(vpnDepsFetch\) \}/);
assert.match(gradle, /libs\/icsopenvpn-0\.7\.55-myst\.aar/);
ok("Gradle auto-fetches gitignored VPN deps when missing");

// 10. Fork workflows are manual-only and fetch VPN deps before Gradle.
assert.doesNotMatch(androidWorkflow, /^\s+push:/m);
assert.doesNotMatch(androidWorkflow, /^\s+pull_request:/m);
assert.match(androidWorkflow, /fetch-android-vpn-deps\.sh/);
assert.doesNotMatch(emulatorWorkflow, /^\s+push:/m);
assert.doesNotMatch(emulatorWorkflow, /^\s+pull_request:/m);
assert.match(emulatorWorkflow, /fetch-android-vpn-deps\.sh/);
assert.doesNotMatch(ciWorkflow, /^\s+push:/m);
assert.doesNotMatch(ciWorkflow, /^\s+pull_request:/m);
assert.doesNotMatch(releaseWorkflow, /^\s+tags:/m);
ok("fork workflows manual-only, Android jobs fetch VPN deps first");

console.log(`ALL ${passed} FORK LAYOUT GUARDS PASSED`);
