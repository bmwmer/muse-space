// Android download UX, one tap (owner: "ribet"): tapping
// Download in Muse's own media ⋮ menu / on a file card saves
// straight to the default folder (Gallery/Downloads, or the
// custom folder when set) — no SAF location picker, no layered
// Save/Share dialog. Long-press is the same one-gesture save.
// Success is a banner naming file + folder with Open/Share
// right there. Fail-closed, unique names, honest failure stay.
// Run: node tests/android-download-one-tap.test.mjs
import assert from "node:assert";
import { readFileSync } from "node:fs";

const read = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const downloads = read(
  "android/app/src/main/java/com/musedeck/app/DownloadFiles.kt",
);

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);
const slice = (src, from, len) => {
  const i = src.indexOf(from);
  assert.notEqual(i, -1, `missing: ${from}`);
  return src.slice(i, i + len);
};

// ---- 1 long-press saves directly, no layered menu -----------
assert.doesNotMatch(main, /mediaSaveDialog/);
assert.doesNotMatch(main, /Simpan lalu bagikan|Save, then share/);
const longPress = slice(main, "private fun installMediaLongPress", 5200);
assert.match(longPress, /startMediaDownload\(accountId, url\)/);
assert.doesNotMatch(longPress, /choiceDialog|AlertDialog/);
// No page-callable save bridge at all (v0.5.5 C1): the probe
// returns through the native evaluateJavascript callback
// bound to that account's WebView, validated natively. A
// page script cannot steal a long-press arm to save an
// arbitrary file, and there is no silent rate-limit drop.
assert.doesNotMatch(main, /MuseDeckDownload\.save\(/);
assert.doesNotMatch(main, /probeSaveArmedUntilMs/);
assert.doesNotMatch(main, /lastDownloadSaveMs/);
assert.match(longPress, /evaluateJavascript\(script\) \{ raw ->/);
assert.match(longPress, /webViews\[accountId\] !== web/);
assert.match(longPress, /isDownloadableFileUrl\(foundUrl\)/);
assert.match(longPress, /startMediaDownload\(accountId, foundUrl\)/);
assert.doesNotMatch(longPress, /choiceDialog|AlertDialog/);
ok("long-press + probe save in one gesture, no dialog, no bridge trust");

// ---- 2 room attachment: direct save, no SAF picker ----------
assert.doesNotMatch(main, /roomAttachmentSaveLauncher/);
assert.doesNotMatch(main, /chooseAttachmentSaveLocation/);
assert.doesNotMatch(main, /ke folder pilihan|to a folder you choose/);
assert.doesNotMatch(main, /pilih lokasi simpannya|choose where to save/);
assert.doesNotMatch(main, /Unduh — pilih lokasi|Download — choose location/);
const direct = slice(main, "private fun saveAttachmentDirect", 3200);
assert.match(direct, /saveDownloadStream\(/);
assert.match(direct, /onDownloadSaved\(/);
assert.match(direct, /onDownloadFailed\(/);
assert.match(direct, /savingAttachments/); // double-tap guard
// Buttons just say save/download the named file.
assert.match(main, /Simpan \$\{meta\.name\}/);
assert.match(main, /Unduh \$\{meta\.name\}/);
assert.match(main, /Download \$\{meta\.name\}/);
ok("room card/viewer save direct via saveDownloadStream, no picker");

// ---- 3 success banner with Open/Share, not a dead toast -----
const banner = slice(main, "private fun showDownloadSavedBanner", 4600);
assert.match(banner, /Buka|Open/);
assert.match(banner, /Bagikan|Share/);
assert.match(banner, /openDownload\(/);
assert.match(banner, /shareDownload\(/);
assert.match(banner, /Gravity\.TOP/); // never over composer/nav
assert.match(banner, /postDelayed/); // auto-dismiss
assert.match(banner, /removeView|visibility = View\.GONE/);
const saved = slice(main, "private fun onDownloadSaved", 1400);
assert.match(saved, /showDownloadSavedBanner\(saved\)/);
assert.match(saved, /recordRecentDownload/);
assert.match(saved, /notifyDownloadDone/);
// Success copy names file + folder, no "go look in Settings".
assert.doesNotMatch(downloads, /Lihat di Setelan|See it in Settings/);
assert.match(downloads, /Tersimpan: \$fileName di \$location/);
ok("saved banner: file + folder + Open/Share, auto-dismiss");

// ---- 4 guards unchanged: fail-closed, unique, custom folder -
const media = slice(main, "private fun startMediaDownload", 2200);
assert.match(media, /routeTrafficBlocked\(\)/);
assert.match(media, /fail-closed/);
const stream = slice(main, "private fun saveDownloadStream", 2200);
assert.match(stream, /downloadTreeUri/); // custom folder honoured
assert.match(stream, /saveToMediaStoreDownloads/);
assert.match(main, /uniqueDownloadName\(finalName\)/);
const rpc = slice(main, "private fun postRpcRaw", 900);
assert.match(rpc, /routeTrafficBlocked\(\)/);
// Failure stays honest + retryable, never a silent nothing.
const failed = slice(main, "private fun onDownloadFailed", 2200);
assert.match(failed, /downloadOutcomeMessage\(\s*false/);
assert.match(failed, /Coba lagi|Try again/);
ok("fail-closed, custom folder, unique names, honest failure kept");

// ---- 5 copy teaches the one-tap path -------------------------
assert.match(main, /tekan lama[\s\S]{0,220}langsung[\s\S]{0,40}tersimpan/i);
assert.match(main, /long-press[\s\S]{0,220}saves straight/i);
ok("Downloads screen copy: long-press saves straight away");

console.log(`android-download-one-tap PASS (${passed})`);
