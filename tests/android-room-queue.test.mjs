// Regression guards for the Android room queue fixes:
//  1. rebuild-UI orphaned the open RoomPage (invisible page, live
//     poll/Back callback, duplicate page on the new frame).
//  2. A slow refresh for room A overwrote room B's state.
//  3. SAF save pending content lived only in memory; process
//     death in the picker left the chosen file empty.
//  4. Room tokens were plaintext in SharedPreferences.
//  5. Date local getters leaked the system timezone.
//  6. Broadcast selectAll+insertText destroyed unsent drafts.
// Run: node tests/android-room-queue.test.mjs
// (TZ is set by the runner line in the isolation check below via
// a child process, so the getters are proven against a system
// zone different from the spoofed one.)
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const read = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const iso = read(
  "android/app/src/main/java/com/musedeck/app/Isolation.kt",
);
const store = read(
  "android/app/src/main/java/com/musedeck/app/Store.kt",
);

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// 1. Rebuild reattaches the room page to the new root frame.
const rebuild = main.slice(
  main.indexOf("fun rebuildUiPreservingWebViews"),
  main.indexOf("private var lastNightMode"),
);
assert.match(rebuild, /activeRoomPage\?\.reattachTo\(it, force = true\)/);
assert.match(main, /fun reattachTo\(newFrame: FrameLayout, force: Boolean = false\)/);
ok("rebuild-UI reattaches RoomPage instead of orphaning it");

// 2. Stale refresh drops before any state mutation; navigation
//    invalidates and frees the loading flag for the new room.
const refresh = main.slice(
  main.indexOf("private fun refreshDetail"),
);
const staleGate = refresh.indexOf("if (seq != refreshSeq)");
assert.ok(staleGate > 0, "stale gate exists");
assert.ok(
  staleGate < refresh.indexOf("info = newInfo"),
  "stale gate runs before info is applied",
);
assert.ok(
  staleGate < refresh.indexOf("loading = false", staleGate),
  "stale refresh does not clear the new room's loading flag",
);
for (const fn of ["openRoom", "backToList", "closePage"]) {
  const at = Math.max(main.indexOf(`private fun ${fn}(`), main.indexOf(`fun ${fn}(`));
  const body = main.slice(at);
  assert.match(
    body.slice(0, 400),
    /invalidateRefresh\(\)/,
    `${fn} invalidates in-flight refresh`,
  );
}
ok("stale room refresh cannot overwrite the newly opened room");

// 3. SAF pending save is persisted encrypted before launch and
//    the result is handled even with no live RoomPage.
assert.match(main, /persistPendingRoomFileSave\(fileName, content\)/);
assert.match(main, /pending_save_enc/);
assert.match(main, /store\.encryptSecret\(content\)/);
assert.match(main, /private fun onRoomFileSaveResult\(uri: Uri\?\)/);
assert.match(main, /takePendingRoomFileSave\(\)/);
assert.doesNotMatch(main, /putString\("pending_save_content"/);
ok("SAF pending save survives process death, encrypted");

// 4. Tokens never plaintext: encrypted rooms blob, legacy keys
//    scrubbed, no plaintext rooms_json/invite writes remain.
assert.match(main, /putString\(\s*"rooms_json_enc"/);
assert.match(main, /editor\.remove\("rooms_json"\)\.remove\("invite"\)/);
assert.doesNotMatch(
  main,
  /putString\("rooms_json", savedRoomsToJson/,
);
assert.doesNotMatch(main, /editor\.putString\(\s*"invite"/);
assert.match(store, /fun encryptSecret\(plaintext: String\)/);
assert.match(store, /fun decryptSecret\(blob: String\)/);
ok("room tokens encrypted at rest, plaintext migrated+scrubbed");

// 5. Date getters: extract the real isolation script from the
//    Kotlin source and run it under a different system zone.
for (const name of [
  "getFullYear", "getMonth", "getDate", "getDay",
  "getHours", "getMinutes", "getSeconds", "getYear",
]) {
  assert.ok(iso.includes(name), `script patches ${name}`);
}
const scriptMatch = iso.match(/return """\n([\s\S]*?)\n"""\.trimIndent\(\)/);
assert.ok(scriptMatch, "isolation script template found");
const script = scriptMatch[1]
  .replace("$zone", "'America/New_York'")
  .replace("$lang", "'en-US'")
  .replace("$voiceAllowed", "false");
const probe = `
${script}
const d = new Date("2026-01-15T00:00:00Z"); // NY: Jan 14 19:00 EST
const out = [d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(),
  d.getHours(), d.getMinutes(), d.getSeconds(), d.getYear(),
  d.getTimezoneOffset(), new Date(NaN).getHours()];
console.log(JSON.stringify(out));
`;
const out = execFileSync("node", ["-e", probe], {
  env: { ...process.env, TZ: "Asia/Jakarta" },
  encoding: "utf8",
});
assert.deepEqual(
  JSON.parse(out),
  [2026, 0, 14, 3, 19, 0, 0, 126, 300, null],
);
ok("Date getters report spoofed zone under Asia/Jakarta system TZ");

// 6. Broadcast refuses to overwrite an unsent composer draft.
// The guarded inject script lives in RoomHubUi.kt now (shared
// with auto-invite); broadcast must use it, not an inline copy.
const broadcast = main.slice(
  main.indexOf("private fun broadcast()"),
  main.indexOf("private fun injectInviteIntoAccount"),
);
const hub = read(
  "android/app/src/main/java/com/musedeck/app/RoomHubUi.kt",
);
assert.match(broadcast, /composerInjectScript\(text\)/);
assert.ok(
  hub.indexOf("return 'has-draft'") <
    hub.indexOf("execCommand('selectAll'"),
  "draft check runs before selectAll",
);
assert.match(broadcast, /contains\("has-draft"\)/);
ok("broadcast skips accounts holding an unsent draft");

console.log(`android-room-queue PASS (${passed})`);
