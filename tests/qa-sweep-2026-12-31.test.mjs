// 2026-12-31 adversarial sweep regressions (verifier M1-M3/M6/
// M9/M10 + video negation + Android what's-new + wgconf twin).
// Run: node tests/qa-sweep-2026-12-31.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

const aa = read("src-tauri/src/autoapprove.rs");
const aaKt = read(
  "android/app/src/main/java/com/musedeck/app/AutoApprove.kt",
);
for (const [name, src] of [["desktop", aa], ["android", aaKt]]) {
  assert.ok(
    !src.includes("rootText.length > 4000) continue"),
    `${name}: long marked card not dropped`,
  );
  assert.ok(
    !src.includes("cardText.length > 1200) continue"),
    `${name}: long card not dropped`,
  );
  assert.ok(src.includes("cardTextFull.length"), `${name}: fp length`);
}
ok("M1 long approval cards truncate, never vanish");

const main = read("src/main.ts");
for (const ext of ["dmg", "pkg", "msix", "deb", "command", "py"]) {
  assert.ok(main.includes(`"${ext}"`), `risky ext ${ext}`);
}
ok("M3 installer/script extensions confirm before open");

const lib = read("src-tauri/src/lib.rs");
assert.ok(lib.includes("existing.generation = card.generation"));
assert.ok(lib.includes("existing.destructive = card.destructive"));
assert.ok(lib.includes("existing.rank = card.rank"));
ok("M2 pending refresh replaces generation/rank/destructive");

assert.ok(main.includes("skippedBusy"));
assert.ok(main.includes("bulkSleepSkippedBusy"));
ok("M9 sleep loop rechecks busy per account");

const activity = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const settleAt = activity.indexOf("settle(false)\n                    KeepAliveService.stop(this)");
assert.ok(settleAt >= 0, "settle before stop");
ok("M10 keep-alive timeout settles before stopping service");

assert.ok(!activity.includes("baru saja disimpan"));
assert.ok(activity.includes("baru saja dimulai"));
ok("M6 dedupe toast does not claim a save that may have failed");

const wg = read("android/app/src/main/java/com/musedeck/app/WgConf.kt");
assert.ok(wg.includes("if (!isValidKey(privateKey) &&"));
ok("wgconf: valid key containing 'your' imports on Android too");

// Fork removed the Android what's-new tour; the video ledger UI
// strings are present in the account menu/dialog instead.
assert.ok(activity.includes("Catatan video") || activity.includes("Video ledger"));
ok("Android video ledger UI strings present (fork has no whats-new tour)");

const ledger = read("src/video-ledger.ts");
assert.ok(ledger.includes("haven't reached the video limit"));
assert.ok(ledger.includes("belum tercapai"));
const radar = read("src-tauri/src/radar.rs");
assert.ok(radar.includes("belum|tidak|not yet"));
assert.ok(activity.includes("belum|tidak|not yet"));
ok("video negation vectors + post-posed guard in all twins");

console.log(`qa-sweep-2026-12-31: ${passed} passed`);
