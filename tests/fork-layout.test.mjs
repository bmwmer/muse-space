// Fork Android guards (after upstream v0.5.5 merge). Upstream merges
// have silently reverted fork decisions before; these source-level
// checks fail fast when that happens.
// Run: node tests/fork-layout.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const exists = (path) => existsSync(new URL(path, import.meta.url));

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
const manifest = read("../android/app/src/main/AndroidManifest.xml");
const androidWorkflow = read("../.github/workflows/android.yml");
const emulatorWorkflow = read("../.github/workflows/android-emulator.yml");
const ciWorkflow = read("../.github/workflows/ci.yml");
const releaseWorkflow = read("../.github/workflows/release.yml");
const androidReleaseWorkflow = read(
  "../.github/workflows/android-release.yml",
);

// 1. Welcome board + tour are removed from Android (owner decision).
assert.doesNotMatch(main, /showAnnouncementBoard/);
assert.doesNotMatch(main, /ANNOUNCEMENT_SECTIONS/);
assert.doesNotMatch(main, /showWhatsNew|whatsNewSteps|pendingWhatsNew/);
assert.doesNotMatch(main, /firstRunTourSteps|showTourFirstRun|showTourReplay/);
assert.doesNotMatch(main, /tourOverlay|TourTarget|TourTopic/);
assert.doesNotMatch(main, /Ulangi tour|Lihat tour lagi/);
assert.equal(
  exists("../android/app/src/main/java/com/musedeck/app/AnnouncementBoard.kt"),
  false,
);
ok("welcome board + tour fully removed from Android");

// 2. First-run onboarding is language picker only, then straight to UI.
assert.match(main, /showLanguagePickerFirstRun\(\)/);
assert.match(
  main,
  /onboardingStage\([\s\S]*?hasExistingData = hasExistingData,[\s\S]*?languageChosen = store\.uiLanguageRaw != null/,
);
ok("onboarding: language picker only, no tour stage");

// 3. Auto-approve stays upstream-original (owner decision).
assert.doesNotMatch(approve, /maybeOpenReviewBar/);
ok("AutoApprove stays upstream default");

// 4. Update channel + copy point at the fork repo.
assert.match(update, /bmwmer\/muse-space\/releases/);
assert.doesNotMatch(update, /moccalatte\/muse-deck\/releases/);
assert.match(main, /bmwmer\/muse-space/);
ok("update checker + dialog talk to the fork repo");

// 5. Settings keeps the Manage sessions shortcut.
assert.match(main, /"Kelola sesi \(ekspor \/ impor\)"/);
assert.match(main, /private fun sessionManagerDialog\(\)/);
ok("Settings has Manage sessions shortcut");

// 6. Release signing fails closed without keystore env; build stamp kept.
assert.match(gradle, /Release build refused: MUSEDECK_KEYSTORE_PATH is not set/);
assert.match(gradle, /buildConfigField\("String", "BUILD_STAMP"/);
assert.match(gradle, /versionName = "0\.5\.5"/);
assert.match(gradle, /versionCode = 27/);
ok("release fail-closed, build stamp, version 0.5.5/27");

// 7. Dark-only Application stays wired in the manifest.
assert.match(manifest, /android:name="\.MuseDeckApp"/);
assert.equal(
  exists("../android/app/src/main/java/com/musedeck/app/MuseDeckApp.kt"),
  true,
);
assert.doesNotMatch(manifest, /RouteVpnService/);
assert.doesNotMatch(manifest, /extractNativeLibs/);
ok("dark-only Application kept; dropped fork tunnel service gone");

// 8. Fork-only modules removed by the upstream merge stay removed.
for (const gone of [
  "OvpnTunnel.kt", "VlessLink.kt", "RouteVpnService.kt", "VpnConfigDetect.kt",
  "SpaceClient.kt", "SpaceController.kt", "SpaceStore.kt", "SpaceDispatch.kt",
  "PullRefreshGate.kt",
]) {
  assert.equal(
    exists(`../android/app/src/main/java/com/musedeck/app/${gone}`),
    false,
    `${gone} should be gone`,
  );
}
ok("fork-only tunnel/Space modules removed");

// 9. Fork workflows are manual-only and carry no deleted VPN-dep fetch.
assert.doesNotMatch(androidWorkflow, /^\s+push:/m);
assert.doesNotMatch(androidWorkflow, /^\s+pull_request:/m);
assert.doesNotMatch(emulatorWorkflow, /^\s+push:/m);
assert.doesNotMatch(emulatorWorkflow, /^\s+pull_request:/m);
assert.doesNotMatch(ciWorkflow, /^\s+push:/m);
assert.doesNotMatch(ciWorkflow, /^\s+pull_request:/m);
assert.doesNotMatch(releaseWorkflow, /^\s+push:/m);
assert.doesNotMatch(releaseWorkflow, /^\s+tags:/m);
for (const file of [androidWorkflow, emulatorWorkflow, androidReleaseWorkflow]) {
  assert.doesNotMatch(file, /fetch-android-vpn-deps\.sh/);
}
ok("fork workflows manual-only, no stale VPN-dep fetch");

// 9b. Fork UX: footer auto-hide on WebView scroll, slim footer, CSS gap.
assert.equal(
  exists("../android/app/src/main/java/com/musedeck/app/DeckWebView.kt"),
  true,
);
assert.match(main, /onScrollDirection\?\.invoke\(dy\)|onScrollDirection\(\)\.invoke\(dy\)/);
assert.match(main, /private fun onActiveWebScroll\(dy: Int\)/);
assert.match(main, /museCompactCssJs/);
assert.match(main, /musedeck-compact/);
assert.match(main, /private fun showAccountSwitcher\(\)/);
assert.match(main, /R\.drawable\.ic_nav_chat/);
assert.match(main, /minimumHeight = dp\(44\)/);
for (const ic of ["chat", "accounts", "projects", "room", "privacy", "settings"]) {
  assert.equal(
    exists(`../android/app/src/main/res/drawable/ic_nav_${ic}.xml`),
    true,
    `vector icon ${ic} missing`,
  );
}
ok("footer scroll auto-hide, slim footer, vector icons, gap CSS, quick switch present");

// 10. Upstream v0.5.5 layout stays (slim header, auto-hide bottom nav).
assert.match(main, /setBottomNavVisible/);
assert.match(main, /auto-hide|auto hide|autohide/i);
assert.match(main, /private fun chatMenuDialog/);
ok("upstream v0.5.5 layout intact (auto-hide bottom nav)");

console.log(`ALL ${passed} FORK LAYOUT GUARDS PASSED`);
