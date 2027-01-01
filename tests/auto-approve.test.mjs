// Auto-approve contract test. Static checks that the desktop
// (Rust), Android (Kotlin), and page-script copies of the rules
// cannot drift apart, that approve-ALL is the default on both
// platforms (DWYOR), and that the shell wiring exists.
// Run: node tests/auto-approve.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const rust = read("src-tauri/src/autoapprove.rs");
const lib = read("src-tauri/src/lib.rs");
const store = read("src-tauri/src/store.rs");
const backup = read("src-tauri/src/backup.rs");
const kotlin = read(
  "android/app/src/main/java/com/musedeck/app/AutoApprove.kt",
);
const androidStore = read(
  "android/app/src/main/java/com/musedeck/app/Store.kt",
);
const mainActivity = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");
const html = read("index.html");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

const quoted = (text) =>
  [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]);

// Checkout keywords: identical lists in Rust and Kotlin, and
// every keyword present in the page-script guard.
const rustCheckout = quoted(
  rust.split("pub const CHECKOUT_KEYWORDS")[1].split("];")[0],
).sort();
const kotlinCheckout = quoted(
  kotlin.split("AUTO_APPROVE_CHECKOUT_KEYWORDS = listOf(")[1].split(")")[0],
).sort();
assert.deepEqual(kotlinCheckout, rustCheckout);
assert.ok(rustCheckout.includes("checkout"));
assert.ok(rustCheckout.includes("pembayaran"));
assert.ok(rustCheckout.includes("harga"));
for (const keyword of rustCheckout) {
  assert.ok(rust.includes(keyword), `page core missing ${keyword}`);
}
ok("checkout keyword lists identical Rust/Kotlin/page");

// Category keyword rules: same vocabulary on both platforms.
const rustCategories = quoted(
  rust.split("const CATEGORY_RULES")[1].split("];")[0],
).sort();
const kotlinCategories = quoted(
  kotlin.split("CATEGORY_RULES")[1].split("\n)\n")[0],
).sort();
assert.deepEqual(kotlinCategories, rustCategories);
for (const category of [
  "open-site", "send-email", "send-message", "post",
  "download", "upload", "connector", "device",
]) {
  assert.ok(rustCategories.includes(category), category);
}
assert.ok(rust.includes('"connector-read"'), "rust connector-read");
assert.ok(kotlin.includes('"connector-read"'), "kotlin connector-read");
ok("category rules identical Rust/Kotlin");

// Connector read/write/service word lists identical Rust/Kotlin.
for (const name of ["READ_VERBS", "WRITE_VERBS", "SERVICE_NOUNS"]) {
  const rustList = quoted(
    rust.split(`const ${name}`)[1].split("];")[0],
  ).sort();
  const kotlinList = quoted(
    kotlin.split(`private val ${name}`)[1].split("\n)")[0],
  ).sort();
  assert.deepEqual(kotlinList, rustList, name);
  assert.ok(rustList.length >= 10, name);
}
ok("connector read/write/service lists identical Rust/Kotlin");

// Click-script WRITE guard regex: identical copies, derived
// from WRITE_VERBS minus the download forms.
const writeVerbs = quoted(
  rust.split("const WRITE_VERBS")[1].split("];")[0],
).filter(
  (v) => !["download", "downloading", "unduh", "mengunduh"].includes(v),
);
const rustWrite = rust.split("var WRITE = /(^|[^a-z0-9])(")[1].split(")")[0];
const kotlinWrite = kotlin
  .split("var WRITE = /(^|[^a-z0-9])(")[1]
  .split(")")[0];
assert.equal(rustWrite, writeVerbs.join("|"));
assert.equal(kotlinWrite, rustWrite);
ok("click WRITE guard identical and derived from WRITE_VERBS");

// Page finder core: byte-equivalent after whitespace and the
// Kotlin $ escape normalization.
const normalizeCore = (text) =>
  text.replaceAll("\\u0024", "$").replace(/\s+/g, " ").trim();
const rustCore = rust.split('const PAGE_CORE: &str = r#"')[1].split('"#;')[0];
const kotlinCore = kotlin
  .split('private val PAGE_CORE = """')[1]
  .split('""".trimIndent()')[0];
assert.equal(normalizeCore(kotlinCore), normalizeCore(rustCore));
assert.ok(rustCore.includes('role="log"'), "transcript rule");
assert.ok(rustCore.includes("DENY"), "pair requirement");
assert.ok(
  rustCore.includes("hatch-inline-approval-card"),
  "marked approval card",
);
assert.ok(rustCore.includes("ACTION_ALLOW"), "action-labelled buttons");
assert.ok(rustCore.includes("ALLOW_ONCE"), "allow-once preference");
assert.ok(rustCore.includes("denyCount !== 1"), "unmarked combined guard");
assert.ok(rustCore.includes("rootDenies < 1"), "marked combined relaxed");
for (const verb of ["delete", "pay", "checkout", "confirm", "yes", "run",
  "execute", "upload", "transfer", "subscribe", "order", "book", "schedule",
  "hapus", "bayar", "beli", "konfirmasi", "lanjut", "ya", "jalankan",
  "unggah", "berlangganan", "pesan", "periksa"]) {
  assert.ok(rustCore.includes(verb), `ACTION_ALLOW missing ${verb}`);
}
ok("page finder core identical desktop/Android");

// Finder hardening stays in sync: navigation rank below Always
// allow, Keep deny, 32-button combined cap, prose-only context,
// all-numbers fingerprint (only clock masked), gone clears
// clicked state, and the legacy Always-allow gate is rank 3
// exactly (rank 4 nav is not a standing grant) in decide +
// click script on both platforms.
for (const [name, text] of [["rust", rust], ["kotlin", kotlin]]) {
  assert.ok(text.includes("NAV_ACTION"), `${name} nav rank`);
  assert.ok(text.includes("return 4"), `${name} nav rank 4`);
  assert.ok(text.includes("keep|tolak"), `${name} DENY keep`);
  assert.ok(text.includes("rootButtons.length > 32"), `${name} cap 32`);
  assert.ok(text.includes("function contextText"), `${name} prose context`);
  assert.ok(!text.includes(".replace(/[0-9]{6,}/g"),
    `${name} long numbers never masked`);
  assert.ok(text.includes("#time"), `${name} clock masking only`);
  for (const synonym of ["allow always", "approve always",
    "izinkan selalu", "allow for all chats"]) {
    assert.ok(text.includes(synonym), `${name} synonym ${synonym}`);
  }
  // Always-allow rank is tested before plain Allow, so the
  // synonyms cannot fall into the narrow rank-1 bucket.
  assert.ok(
    text.indexOf("ALLOW_ALWAYS.test(text)) return 3") <
      text.indexOf("ALLOW.test(text)) return 1"),
    `${name} always rank before allow rank`,
  );
  // Gone keeps clicked state until expiry (recreated card
  // inside the window must not double-click).
  assert.ok(
    !/gone[\s\S]{0,200}delete window\.__museDeckAutoApproveClicked/.test(text),
    `${name} gone keeps clicked until expiry`,
  );
  assert.ok(text.includes("clickedFresh"), `${name} clicked expiry`);
  assert.ok(text.includes("delete lastSentAt[fp]"), `${name} gone clears throttle`);
  assert.ok(!text.includes("rank >= 3) break"), `${name} no rank>=3 click gate`);
  assert.ok(!text.includes("rank >= 3) {"), `${name} no rank>=3 decide gate`);
}
assert.ok(rust.includes("card.rank == 3"));
assert.ok(kotlin.includes("card.rank == 3"));
assert.ok(rust.includes("card.rank === 3"));
assert.ok(kotlin.includes("card.rank === 3"));
ok("finder hardening + rank-3 gate identical desktop/Android");

// Approve-ALL default everywhere; stored opt-out respected;
// backup import forces off; first manual enable warns.
assert.match(store, /#\[serde\(default\)\]\s*\n\s*pub auto_approve/);
assert.match(rust, /pub struct AutoApproveConfig \{[^}]*pub enabled: bool/);
assert.match(rust, /#\[serde\(default = "default_true"\)\]\s*\n\s*pub approve_all: bool/);
assert.match(rust, /impl Default for AutoApproveConfig/);
assert.match(rust, /enabled: true,\s*\n\s*approve_all: true,/);
assert.match(rust, /Decision::Click\(MatchedBy::All\)/);
assert.match(rust, /MatchedBy::All => "all"/);
assert.match(androidStore, /"autoApproveAll"/);
assert.match(backup, /sanitized\(true\)/);
assert.match(lib, /auto-approve-warning-required/);
// Turning on manually always selects ALL; click eval reads the
// live config and only guards read-only on the legacy path.
assert.match(lib, /account\.auto_approve\.approve_all = true;/);
assert.match(lib, /!approve_all\s*\n\s*&& matches!/);
assert.match(main, /enabled: true,\s*\n\s*approveAll: true,/);
ok("approve-ALL default desktop/Android, opt-out, backup off, warning gate");

// No UI copy may claim the old gates (never-auto-click /
// trusted-only / off-by-default / smart tier as a live mode).
for (const stale of [
  "never auto-clicked", "On — trusted only", "Nyala — hanya yang dipercaya",
  "Off by default", "Mati secara bawaan", "whatsNewSmart",
  "autoApproveSmart", "Smart mode", "Mode smart",
]) {
  assert.ok(!i18n.includes(stale), `stale i18n claim: ${stale}`);
  assert.ok(!main.includes(stale), `stale main.ts claim: ${stale}`);
  assert.ok(!html.includes(stale), `stale index.html claim: ${stale}`);
}
for (const key of ["matchedAll", "matchedSmart", "tourApproveAllTitle",
  "tourApproveAllBody", "whatsNewApproveAllTitle", "whatsNewApproveAllBody"]) {
  assert.ok(i18n.includes(`${key}:`), `i18n missing ${key}`);
}
assert.ok(main.includes('t("matchedAll")'), "log line labels ALL clicks");
assert.ok(!main.includes("auto-approve-smart"), "smart toggle row removed");
assert.ok(!main.includes("trustGroupHtml"), "trust groups removed from sheet");
ok("UI copy honest: ALL default DWYOR, no stale gate claims");

// Signal channel: intercepted navigation, muse.ai only, popup
// denied, zero IPC (no invoke from account pages).
assert.match(rust, /__muse-deck-approve\//);
assert.match(lib, /autoapprove::is_signal\(url\)/);
// Auth popup denies every signal channel (radar, auto-approve,
// auto-invite) — multi-line since the auto-invite lane joined.
assert.match(lib,
  /radar::is_signal\(url\)\s*\|\|\s*autoapprove::is_signal\(url\)\s*\|\|\s*autoinvite::is_signal\(url\)/);
assert.match(mainActivity, /"MuseDeckApprove"/);
assert.match(mainActivity, /https:\/\/\*\.muse\.ai/);
assert.match(mainActivity, /if \(!isPopup\) \{[\s\S]{0,400}MuseDeckApprove/);
ok("signal channels bound per account, popups excluded");

// Shell wiring: commands, inbox trust buttons, sheet toggle/log.
for (const command of [
  "set_auto_approve",
  "trust_auto_approve",
  "untrust_auto_approve",
  "clear_auto_approve_log",
]) {
  assert.ok(lib.includes(command), `lib missing ${command}`);
}
// untrust stays a backend command (legacy path); the sheet no
// longer shows trust groups, so main.ts need not call it.
for (const command of ["set_auto_approve", "clear_auto_approve_log"]) {
  assert.ok(main.includes(`"${command}"`), `main.ts missing ${command}`);
}
for (const key of [
  "trustThisSite", "trustThisCategory", "trustThisChat",
  "autoApproveWarningBody", "pendingCardCheckout",
]) {
  assert.ok(main.includes(key), `main.ts missing ${key}`);
  assert.ok(i18n.includes(`${key}:`), `i18n missing ${key}`);
}
assert.ok(!i18n.includes("Approvals are never executed here"));
assert.ok(!html.includes("Approvals are never executed here"));
ok("desktop commands + inbox/sheet wiring, honest inbox note");

// Every auto-approve i18n key carries both languages.
const approveKeys = [...i18n.matchAll(/^  (\w*(?:[Aa]utoApprove|trust|pendingCard|matched|cat)[A-Za-z]*):/gm)]
  .map((m) => m[1]);
assert.ok(approveKeys.length >= 25, `only ${approveKeys.length} keys`);
for (const key of approveKeys) {
  const entry = i18n.split(`  ${key}:`)[1].split("\n  }")[0];
  assert.ok(entry.includes("en:"), `${key} missing en`);
  assert.ok(entry.includes("id:"), `${key} missing id`);
}
ok(`i18n EN/ID complete for ${approveKeys.length} auto-approve keys`);

// Six HIGH regressions, both platforms: (1) Gone/forget clear
// the native clicked set so a repeat card after Gone/sleep/
// toggle re-decides; (2) a full 4000-char summary fits the
// transport cap; (3) one-time ALL-default migration marker,
// backup import born marked+off; (4) Android approved expiry
// is checked at report time; (5) gates/opt-out re-checked
// immediately before the click eval.
{
  // (1) Gone keeps clicked until expiry; forget removes it.
  assert.ok(!/Signal::Gone\(fingerprint\) => \{[\s\S]{0,900}auto_approve_clicked\.lock\(\)\.unwrap\(\)\.remove/.test(lib), "gone keeps clicked until expiry");
  assert.match(lib, /fn forget_auto_approve[\s\S]{0,700}auto_approve_clicked/);
  assert.ok(!/"gone" -> \{[\s\S]{0,500}clickedAutoApprove\.remove/.test(mainActivity), "android gone keeps clicked");
  assert.match(mainActivity, /fun forgetAutoApprove[\s\S]{0,500}clickedAutoApprove\.keys\.removeAll/);
  // Page twins: off-scan and toggle-off push forget clicked.
  for (const [name, text] of [["rust", rust], ["kotlin", kotlin]]) {
    assert.ok(
      text.includes("window.__museDeckAutoApproveClicked = {}"),
      `${name} toggle-off forgets page clicked`,
    );
  }
  // (2) Transport caps fit the 4000-char summary, same number.
  assert.match(rust, /SIGNAL_QUERY_CAP: usize = 65536/);
  assert.match(rust, /query\.len\(\) > SIGNAL_QUERY_CAP/);
  assert.ok(!rust.includes("query.len() > 4096"), "old query cap gone");
  assert.match(kotlin, /AUTO_APPROVE_REPORT_JSON_CAP = 65536/);
  assert.match(mainActivity, /json\.length > AUTO_APPROVE_REPORT_JSON_CAP/);
  assert.ok(!mainActivity.includes("json.length > 4096"), "old bridge cap gone");
  // (3) Migration marker everywhere it must persist.
  assert.match(rust, /pub all_default_migrated: bool/);
  assert.match(rust, /!self\.all_default_migrated && !self\.enabled && !self\.warned/);
  assert.match(kotlin, /val allDefaultMigrated: Boolean = true/);
  // Fork Android: sanitized forces always-on + approve ALL and
  // clears trust lists; legacy/opt-out/import-off are ignored.
  assert.match(kotlin, /enabled = true,\s*\n\s*approveAll = true,/);
  assert.match(kotlin, /trustedSites = emptyList\(\)/);
  assert.match(kotlin, /trustedCategories = emptyList\(\)/);
  assert.match(kotlin, /trustedChats = emptyList\(\)/);
  assert.match(androidStore, /"autoApproveAllDefaultMigrated"/);
  assert.match(backup, /sanitized\(true\)/);
  // (4) Android report path checks approved expiry (desktop
  // already did); re-evaluate paths on both platforms too.
  assert.match(mainActivity, /val inFlight = approvedAutoApprove\[key\][\s\S]{0,400}expiresMs >\s*\n?\s*System\.currentTimeMillis\(\)/);
  assert.match(lib, /entry\.expires > std::time::Instant::now\(\)/);
  // (5) Eval-time recheck: desktop gates+enabled inside
  // eval_auto_approve_click, Android enabled/sleeping/blocked/
  // host inside evalAutoApproveClick; refusal drops approved.
  assert.match(lib, /fn eval_auto_approve_click[\s\S]{0,1600}auto_approve_gates_open\(app, &card\.account_id\)/);
  assert.match(lib, /fn eval_auto_approve_click[\s\S]{0,2200}auto_approve_approved[\s\S]{0,200}\.remove\(/);
  assert.match(mainActivity, /fun evalAutoApproveClick[\s\S]{0,900}account\.sleeping \|\| routeTrafficBlocked\(\)/);
  assert.match(mainActivity, /fun evalAutoApproveClick[\s\S]{0,1400}approvedAutoApprove\.remove\(/);
  ok("six HIGH regressions pinned desktop/Android");
}

console.log(`\nALL ${passed} CHECKS PASSED`);
