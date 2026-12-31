// Lane C Android parity contracts (qa_fix_loop adversarial):
//  1) invite/setup is ONE both-active setup (standby replies in
//     seconds + periodic check backup), never a Fast/Saver pick;
//     old plain invite links keep working untouched.
//  2) room attachment download saves in one tap straight to
//     the download folder (no SAF picker); the live card is
//     clickable for preview and carries a Download button;
//     the saved banner names file + folder with Open/Share;
//     native RPC stays fail-closed behind the VPN route.
//  3) ROOM chat export/import parity: export stays token-free,
//     import validates + previews + dedupes (incl. legit
//     duplicate messages) + caps without loading unbounded rows.
//  6) add-member (agent) copies the both setup; no new screen.
// Run: node tests/android-lane-c-both-saf-export.test.mjs
import assert from "node:assert";
import { readFileSync } from "node:fs";

const read = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const room = read(
  "android/app/src/main/java/com/musedeck/app/Roomchat.kt",
);

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);
const slice = (src, from, len) => {
  const i = src.indexOf(from);
  assert.notEqual(i, -1, `missing: ${from}`);
  return src.slice(i, i + len);
};

// ---- 1+6 both-active setup, no Fast/Saver choice -------------
const setup = slice(main, "private fun setupTextBoth", 2600);
assert.doesNotMatch(setup, /choiceDialog/);
assert.doesNotMatch(setup, /Cepat —|Hemat —|Fast —|Saver —/);
assert.doesNotMatch(setup, /mode Cepat|mode Hemat|Fast mode|Saver mode/);
assert.match(setup, /mode=both|inviteLinkWithMode\([^)]*"both"\)/);
assert.match(setup, /keduanya aktif|both.*active/i);
assert.match(setup, /standby \+ cek cadangan/);
assert.doesNotMatch(setup, /replies in seconds/);
assert.match(setup, /tiap 1 menit/);
assert.match(setup, /every minute/);
assert.doesNotMatch(setup, /15 menit|15 minutes/);
// A stale mode=fast/saver already in a link is replaced, never
// kept next to both copy (pure helper, unit-tested in Kotlin).
assert.match(room, /fun inviteLinkWithMode\(/);
// Old invites stay: the plain invite link carries no mode and
// the parser validates mode shape without rejecting both.
const build = slice(room, "fun buildInviteLink", 560);
assert.doesNotMatch(build, /mode=/);
const parse = slice(room, "fun parseInviteLink", 2600);
assert.match(parse, /params\["mode"\]/);
const copyLink = slice(main, "private fun copyMemberLink", 1600);
assert.doesNotMatch(copyLink, /mode=both/);
// Members hint explains both instead of sending users to
// desktop to tick accounts / pick a speed.
assert.match(main, /Online saja belum berarti pasti membalas/);
assert.match(main, /Online alone does not guarantee a reply/);
// Adding an agent member copies the both setup text directly.
const addMember = slice(main, "private fun addMember", 4200);
assert.match(addMember, /setupTextBoth|copySetupText/);
ok("setup both-active one copy, EN/ID, old invite untouched, add-agent both");

// ---- 2 attachment download: one tap, direct save -----------
// Owner called the SAF picker ribet: tapping Unduh/Simpan on a
// room card (or Download in Muse's media menu) saves straight
// to Gallery/Downloads/custom folder. No picker, no layered
// dialog; the saved banner carries Open/Share. Full contract:
// tests/android-download-one-tap.test.mjs.
assert.doesNotMatch(main, /roomAttachmentSaveLauncher/);
assert.doesNotMatch(main, /chooseAttachmentSaveLocation/);
assert.doesNotMatch(main, /ke folder pilihan|to a folder you choose/);
// Honest cancel copy stays for the room file (invite/export)
// SAF saves, which still pick a location by design.
assert.match(main, /onRoomFileSaveCancelled|Simpan dibatalkan/);
assert.doesNotMatch(main, /saveMediaToDownloads/);
assert.match(main, /saveAttachmentDirect/);
assert.match(main, /Simpan \$\{meta\.name\}/);
assert.match(main, /Unduh \$\{meta\.name\}/);
assert.match(main, /Download \$\{meta\.name\}/);
// Direct save goes through the shared stream saver (unique
// name, magic-byte extension, custom folder) and reports via
// onDownloadSaved (record + notification + Open/Share banner).
const direct = slice(main, "private fun saveAttachmentDirect", 2600);
assert.match(direct, /saveDownloadStream\(/);
assert.match(direct, /onDownloadSaved\(/);
assert.match(direct, /onDownloadFailed\(/);
// Live card: header/preview clickable into the viewer, plus an
// explicit Download button (cached and not-yet-fetched alike).
assert.match(main, /Ketuk untuk pratinjau \$\{meta\.name\}/);
assert.match(main, /Tap to preview \$\{meta\.name\}/);
// Fail-closed: native room RPC still refuses while blocked, so
// fetching attachment bytes can never leak past a dead tunnel.
const rpc = slice(main, "private fun postRpcRaw", 900);
assert.match(rpc, /routeTrafficBlocked\(\)/);
assert.match(rpc, /VPN blocked \(fail-closed\)/);
ok("attachment one-tap direct save, clickable card, fail-closed RPC");

// ---- 3 ROOM export/import parity ------------------------------
// Export whitelist: no token/anon/url fields are written.
const exp = slice(room, "fun buildRoomExportJson", 2600);
assert.doesNotMatch(exp, /put\("token"|put\("anon"|put\("url"/);
// Import preview: first messages shown before confirming.
assert.match(room, /fun roomImportPreview\(/);
assert.match(main, /roomImportPreview\(/);
assert.match(room, /Pratinjau:/);
assert.match(room, /Preview:/);
// Anti-duplicate: deterministic client_id, but identical legit
// messages in one file stay distinct via occurrence, while a
// re-import of the same file still dedupes.
assert.match(room, /fun importClientId\([\s\S]{0,120}occurrence/);
assert.match(main, /importClientId\(\s*room\.slug, message, occurrence\s*\)/);
// Cap: parser stores at most the cap, counts the rest.
assert.match(room, /messages\.size < ROOM_EXPORT_MAX_MESSAGES/);
assert.match(room, /totalMessages/);
// Truncated long bodies are flagged, not silently cut.
assert.match(room, /bodyTruncated/);
// Export paging cannot loop/duplicate on a stalled cursor.
assert.match(main, /cursorStalled|halaman yang sama/);
ok("ROOM export token-free, import preview/dedupe/cap/truncation honest");

// ---- 5 no useless account-chat export on Android --------------
// Android has no Muse-account chat export button (only ROOM
// export above); nothing dead to remove, pin the absence.
assert.doesNotMatch(main, /Ekspor chat akun|Export account chat/);
ok("no account-chat export UI on Android (nothing to remove)");

console.log(`android-lane-c-both-saf-export PASS (${passed})`);
