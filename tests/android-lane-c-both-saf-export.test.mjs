// Lane C Android parity contracts (qa_fix_loop adversarial):
//  1) invite/setup is ONE both-active setup (standby replies in
//     seconds + periodic check backup), never a Fast/Saver pick;
//     old plain invite links keep working untouched.
//  2) room attachment download picks a location via SAF
//     CreateDocument; cancel honestly saves nothing; the live
//     card is clickable for preview and carries a Download
//     button; toasts name the file + chosen folder; native RPC
//     stays fail-closed behind the VPN route.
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
// the parser does not reject fast/saver/both params.
const build = slice(room, "fun buildInviteLink", 560);
assert.doesNotMatch(build, /mode=/);
const parse = slice(room, "fun parseInviteLink", 1600);
assert.doesNotMatch(parse, /params\["mode"\]/);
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

// ---- 2 attachment download via SAF CreateDocument ------------
assert.match(
  main,
  /roomAttachmentSaveLauncher[\s\S]{0,200}CreateDocument\("\*\/\*"\)/,
);
// Cancel is honest: named file, not saved (picker + room file).
assert.match(main, /Unduh dibatalkan — .*tidak disimpan/);
assert.match(main, /Download cancelled — .*was not saved/);
assert.match(main, /onRoomFileSaveCancelled|Simpan dibatalkan/);
// No more silent direct-to-Downloads save for room attachments.
assert.doesNotMatch(main, /saveMediaToDownloads/);
assert.match(main, /chooseAttachmentSaveLocation/);
// Buttons say the picker opens; existing smoke/test label shape
// "Simpan <name> ke ..." is kept for the cached-card button.
assert.match(main, /Simpan \$\{meta\.name\} ke folder pilihan/);
assert.match(main, /Unduh \$\{meta\.name\} ke folder pilihan/);
assert.match(main, /Download \$\{meta\.name\} to a folder you choose/);
// Success toast names the ACTUAL chosen file + chosen folder,
// and the result is recorded for the Files tab.
const saf = slice(main, "roomAttachmentSaveLauncher", 5200);
assert.match(saf, /safDisplayName/);
assert.match(saf, /folder yang kamu pilih/);
assert.match(saf, /recordRecentDownload/);
// A failed copy deletes the empty/partial SAF document instead
// of leaving a mystery file at the chosen location.
assert.match(saf, /deleteDocument/);
// Live card: header/preview clickable into the viewer, plus an
// explicit Download button (cached and not-yet-fetched alike).
assert.match(main, /Ketuk untuk pratinjau \$\{meta\.name\}/);
assert.match(main, /Tap to preview \$\{meta\.name\}/);
// Fail-closed: native room RPC still refuses while blocked, so
// fetching attachment bytes can never leak past a dead tunnel.
const rpc = slice(main, "private fun postRpcRaw", 900);
assert.match(rpc, /vpnState\.blocked/);
assert.match(rpc, /VPN blocked \(fail-closed\)/);
ok("attachment SAF picker, honest cancel, clickable card, fail-closed RPC");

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
