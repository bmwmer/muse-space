// Android audit sweep 2026-12-30 regressions. Each section pins
// one confirmed finding; behavioural where the surface allows it
// (isolation script executed, place-list parity extracted from
// both twins), contract where only Android can run the code.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(new URL(".", import.meta.url).pathname, "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const main = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const keepAlive = read(
  "android/app/src/main/java/com/musedeck/app/KeepAlive.kt",
);
const isolationKt = read(
  "android/app/src/main/java/com/musedeck/app/Isolation.kt",
);
const isolationRs = read("src-tauri/src/isolation.rs");
const chromeNav = read(
  "android/app/src/main/java/com/musedeck/app/ChromeNav.kt",
);
const store = read(
  "android/app/src/main/java/com/musedeck/app/Store.kt",
);
const wgConf = read(
  "android/app/src/main/java/com/musedeck/app/WgConf.kt",
);
let passed = 0;
const ok = (name) => { passed++; console.log(`ok ${passed} - ${name}`); };

// 1. Session export: SAF size -1 (unknown: cloud/pipes) must
// never be treated as "new empty file we may delete". Only a
// proven 0-byte pre-existing file is ours to clean up.
assert.doesNotMatch(main, /preExistingBytes <= 0L/,
  "unknown SAF size must not authorise deleting the user's file");
assert.match(main, /val deleted = if \(preExistingBytes == 0L\)/);
assert.match(main, /preExistingBytes < 0L/,
  "unknown-size failure copy must be honest about overwrite risk");
ok("session export never deletes a file of unknown size");

// 2. Room blob: a decryptable-but-corrupt rooms blob (or an
// undecryptable one the user then joins past) must be preserved
// under a backup key before persistAll overwrites it.
assert.match(main, /rooms_json_enc_corrupt_backup/);
assert.match(main, /savedRoomsJsonIsCorrupt/,
  "corrupt decrypted JSON must be detected, not read as empty");
const persistAll = main.slice(
  main.indexOf("private fun persistAll()"),
  main.indexOf("private fun currentRoom()"),
);
assert.ok(
  persistAll.indexOf("rooms_json_enc_corrupt_backup") >= 0 &&
  persistAll.indexOf("rooms_json_enc_corrupt_backup") <
    persistAll.indexOf('"rooms_json_enc",'),
  "corrupt blob backed up before the overwrite",
);
ok("corrupt room blob preserved before overwrite");

// 3. Keep-alive stale notification: after a sticky restart the
// "pages ended" notification must refresh once the app (and its
// pages) are back; Stop must clear any lingering notification.
assert.match(keepAlive, /fun refreshNotification\(/);
assert.match(main, /KeepAliveService\.refreshNotification\(this\)/);
const stopFn = keepAlive.slice(
  keepAlive.indexOf("fun stop(context: Context)"),
  keepAlive.indexOf("private fun notificationIndonesian"),
);
assert.match(stopFn, /\.cancel\(NOTIFICATION_ID\)/,
  "stop() cancels a stale notification even if service is dead");
ok("keep-alive notification refreshed on return, cleared on stop");

// 4. Session import clearing: live-only Domain=www.muse.ai /
// Domain=api.muse.ai cookies are distinct jar identities from
// host-only and Domain=muse.ai; all variants (and imported
// names the snapshot may have missed) must be expired.
const clearFn = main.slice(
  main.indexOf("private fun clearAbsentJarCookies("),
  main.indexOf("private fun intendedDownloadLocation"),
);
assert.match(clearFn, /false to host/,
  "Domain=<host> variant expired for www/api");
assert.match(clearFn, /imported\.map \{ it\.name \}/,
  "imported names cleared even if snapshot missed them");
ok("session import clears www/api domain-cookie variants");

// 5. Nav: arriving on a menu tab while the keyboard is up with
// a scroll-hidden nav must still restore the nav when the
// keyboard closes (menu tabs keep the nav).
assert.match(chromeNav, /menuTab: Boolean/,
  "keyboard decision knows menu tabs");
assert.match(chromeNav, /hiddenByKeyboard \|\| menuTab/);
assert.match(main, /menuTab = currentTab != DeckTab\.CHAT &&\s*\n?\s*currentTab != DeckTab\.ROOM/);
ok("menu tab nav returns after keyboard closes");

// 6. Download truncated = false success: a known Content-Length
// must be verified against bytes actually written; mismatch
// throws (partial file deleted by the savers), never banners.
assert.match(main, /expectedBytes: Long = -1L/);
assert.match(main, /total != expectedBytes/);
assert.match(main, /"truncated"/);
assert.match(main, /writeDownloadBody\(out, headBytes, input, onProgress, abortIfBlocked, expectedBytes\)/);
ok("truncated download fails instead of false success");

// 7. Isolation twin drift: Android place list = desktop PLACES
// (timezones), detection is endpoint-first + earliest mention,
// script locks language/geolocation on Navigator.prototype,
// permission status has the full shape, languages dedupes.
const placesBlock = isolationRs.slice(
  isolationRs.indexOf("pub const PLACES"),
  isolationRs.indexOf("pub fn timezone_info"),
);
const rsZones = [...placesBlock.matchAll(/timezone: "([^"]+)"/g)]
  .map((m) => m[1]);
const ktZones = [...isolationKt.matchAll(
  /Triple\(listOf\([^)]*\), "([^"]+)", "([^"]+)"\)/g,
)].map((m) => m[1]);
assert.deepEqual([...ktZones].sort(), [...rsZones].sort(),
  `place zones drift: kt=${ktZones} rs=${rsZones}`);
assert.match(isolationKt, /AMBIGUOUS_TOKENS/);
assert.match(isolationKt, /detectIn\(endpoint, structured = true\)/);
assert.match(isolationKt,
  /Object\.defineProperty\(Navigator\.prototype, 'language'/);
assert.match(isolationKt,
  /Object\.defineProperty\(Navigator\.prototype, 'geolocation'/);
assert.match(isolationKt, /addEventListener: function/);
assert.match(isolationKt, /base === LANG \? \[LANG\] : \[LANG, base\]/);
assert.match(isolationKt, /resolvedOptions/);
assert.match(isolationKt, /WebTransport/);
// Behavioural: run the shipped script, language-only config
// (System timezone) must still patch Intl locale defaults.
const scriptMatch = isolationKt.match(
  /return """\n([\s\S]*?)\n"""\.trimIndent\(\)/,
);
assert.ok(scriptMatch, "isolation script template found");
const langOnly = scriptMatch[1]
  .replace("$zone", "null")
  .replace("$lang", "'id-ID'")
  .replace("$voiceAllowed", "false");
const probe = `
globalThis.window = globalThis;
globalThis.Navigator = function () {};
Object.defineProperties(Navigator.prototype, {
  language: { get: () => "en-US", configurable: true },
  languages: { get: () => ["en-US"], configurable: true },
  geolocation: { configurable: true, get: () => ({
    getCurrentPosition() {}, watchPosition() {}, clearWatch() {} }) },
});
Object.defineProperty(globalThis, "navigator", {
  value: Object.create(Navigator.prototype),
  configurable: true, writable: true,
});
navigator.permissions = { query: async () => ({ state: "granted" }) };
${langOnly}
(async () => {
  const dtf = new Intl.DateTimeFormat();
  const perm = await navigator.permissions.query({ name: "geolocation" });
  console.log(JSON.stringify({
    lang: navigator.language,
    langs: navigator.languages,
    locale: dtf.resolvedOptions().locale,
    permState: perm.state,
    permListener: typeof perm.addEventListener,
    geoErr: await new Promise((res) =>
      navigator.geolocation.getCurrentPosition(
        () => res("success"), (e) => res(e.code + ":" + e.PERMISSION_DENIED))),
  }));
})();
`;
const out = execFileSync("node", ["-e", probe], { encoding: "utf8" });
assert.deepEqual(JSON.parse(out), {
  lang: "id-ID",
  langs: ["id-ID", "id"],
  locale: "id-ID",
  permState: "denied",
  permListener: "function",
  geoErr: "1:1",
});
ok("isolation twin parity (places, detection, script locks)");

// 8. Duplicate Android config: importing the exact same .conf
// twice must refuse like desktop (config hash), naming the
// existing profile, instead of minting a duplicate profile.
assert.match(wgConf, /fun configHash\(/);
assert.match(store, /DuplicateProfileException/);
assert.match(main, /already imported as|config yang persis sama/);
ok("duplicate .conf import refused, existing profile named");

// 9. Tour drops context: finishing/skipping a replay or
// what's-new tour returns to the tab (and nav state) the user
// came from, not always Chat; rebuild must not recapture.
assert.match(main, /tourReturnTab/);
assert.match(main, /showTab\(tourReturnTab\)/);
assert.doesNotMatch(
  main.slice(main.indexOf("private fun finishTour()"),
    main.indexOf("private inner class DeckWebViewClient")),
  /showTab\(DeckTab\.CHAT\)/,
  "finishTour must not force Chat",
);
ok("tour returns to the tab it was started from");

// 10. Radar probe must scan the NEWEST 300 buttons, not the
// first 300: in a long chat the live Stop/Allow/Deny buttons
// sit at the end, and scanning from the top left the account
// status stuck on DONE (radar DONE-sticky class).
const radarMatch = main.match(
  /private const val RADAR_PROBE_SCRIPT = """([\s\S]*?)"""/,
);
assert.ok(radarMatch, "radar probe script found");
const radarProbe = `
const mk = (text) => ({
  disabled: false, textContent: text, innerText: text,
  getAttribute: () => null, closest: () => null,
  getClientRects: () => [{}],
});
const buttons = Array.from({ length: 350 }, () => mk("Copy"));
buttons.push(mk("Stop"), mk("Allow once"), mk("Deny"));
globalThis.getComputedStyle = () =>
  ({ display: "block", visibility: "visible", opacity: "1" });
globalThis.document = {
  querySelectorAll: (sel) =>
    sel.includes("dialog") ? [] : buttons,
  querySelector: () => ({}),
  body: { textContent: "x".repeat(10) },
};
console.log(${radarMatch[1].trim()});
`;
const radarOut = execFileSync("node", ["-e", radarProbe],
  { encoding: "utf8" }).trim();
assert.equal(radarOut, "1,1,1,10",
  "newest Stop/Allow/Deny beyond button 300 must be seen");
ok("radar probe scans newest buttons, not first 300");

// 11. Camera twin: desktop releases video tracks on account
// switch (__museDeckReleaseCamera in isolation.rs) but Android
// was mic-only, so a camera stream survived leaving the account
// (light on, capturing in background). Android isolation must
// track video tracks (modern + legacy getUserMedia, pending
// requests killed by generation) under the voice wrapper, and
// switchAccount must release camera alongside mic on the
// account WebView and the popup.
const switchFn = main.slice(
  main.indexOf("private fun switchAccount("),
  main.indexOf("private fun showAccount("),
);
assert.match(switchFn, /__museDeckReleaseCamera/,
  "switchAccount releases camera, not just mic");
assert.ok(
  (switchFn.match(/evaluateJavascript\(/g) || []).length >= 2,
  "camera release reaches account WebView and popup");
assert.match(isolationKt, /__museDeckReleaseCamera/);
assert.match(isolationKt, /getVideoTracks/);
// Camera wrapper must install before the voice lane captures
// getUserMedia as its original (desktop ordering), otherwise
// the voice lockValue hides the camera wrapper.
assert.ok(
  isolationKt.indexOf("__museDeckReleaseCamera") <
    isolationKt.indexOf("installVoiceTcp(function () { return !VOICE_ALLOWED; }"),
  "camera lane installs before voice lane invocation");
const camScript = scriptMatch[1]
  .replace("$zone", "null")
  .replace("$lang", "null")
  .replace("$voiceAllowed", "true");
const camProbe = `
globalThis.window = globalThis;
globalThis.Navigator = function () {};
Object.defineProperties(Navigator.prototype, {
  language: { get: () => "en-US", configurable: true },
  languages: { get: () => ["en-US"], configurable: true },
  geolocation: { configurable: true, get: () => ({
    getCurrentPosition() {}, watchPosition() {}, clearWatch() {} }) },
});
Object.defineProperty(globalThis, "navigator", {
  value: Object.create(Navigator.prototype),
  configurable: true, writable: true,
});
navigator.permissions = { query: async () => ({ state: "granted" }) };
const mkTrack = (kind) => ({
  kind, stopped: false,
  stop() { this.stopped = true; },
  addEventListener() {},
});
const liveVideo = mkTrack("video");
const liveAudio = mkTrack("audio");
const pendingVideo = mkTrack("video");
const legacyVideo = mkTrack("video");
let call = 0;
let seenConstraints = null;
let resolvePending;
globalThis.MediaDevices = function () {};
MediaDevices.prototype.getUserMedia = function (constraints) {
  call++;
  seenConstraints = constraints;
  if (call === 1) return Promise.resolve({
    getVideoTracks: () => [liveVideo],
    getAudioTracks: () => [liveAudio],
  });
  return new Promise((resolve) => {
    resolvePending = () => resolve({
      getVideoTracks: () => [pendingVideo],
      getAudioTracks: () => [],
    });
  });
};
navigator.mediaDevices = Object.create(MediaDevices.prototype);
navigator.getUserMedia = function (constraints, success) {
  success({
    getVideoTracks: () => [legacyVideo],
    getAudioTracks: () => [],
  });
};
${camScript}
(async () => {
  const out = {};
  out.hasReleaseCamera = typeof window.__museDeckReleaseCamera;
  await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
  out.aecMerged = !!(seenConstraints && seenConstraints.audio &&
    seenConstraints.audio.echoCancellation);
  const pending = navigator.mediaDevices.getUserMedia({ video: true });
  window.__museDeckReleaseCamera();
  out.liveVideoStopped = liveVideo.stopped;
  out.liveAudioSurvivesCameraRelease = !liveAudio.stopped;
  resolvePending();
  out.pendingDenied = await pending.then(
    () => false, (e) => e && e.name === "NotAllowedError");
  out.pendingVideoStopped = pendingVideo.stopped;
  // Legacy callback form after release: fresh generation, then
  // a second release must stop its video track too.
  await new Promise((res, rej) =>
    navigator.getUserMedia({ video: true }, res, rej));
  window.__museDeckReleaseCamera();
  out.legacyVideoStopped = legacyVideo.stopped;
  window.__museDeckReleaseMic();
  out.liveAudioStoppedByMic = liveAudio.stopped;
  console.log(JSON.stringify(out));
})();
`;
const camOut = execFileSync("node", ["-e", camProbe], { encoding: "utf8" });
assert.deepEqual(JSON.parse(camOut), {
  hasReleaseCamera: "function",
  aecMerged: true,
  liveVideoStopped: true,
  liveAudioSurvivesCameraRelease: true,
  pendingDenied: true,
  pendingVideoStopped: true,
  legacyVideoStopped: true,
  liveAudioStoppedByMic: true,
});
ok("camera tracks released on account switch (Android twin)");

console.log(`qa-android-sweep-2026-12-30 PASS (${passed})`);
