// Auto-invite desktop contract: app-made invite text only, On
// accounts only, draft never overwritten, fail-closed route,
// verified send, no token in signals/logs, double-click safe.
// Static checks over the Rust backend + the one frontend global;
// behaviour of the pure rules is unit-tested in autoinvite.rs.
// Run: node tests/auto-invite.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const rust = read("src-tauri/src/autoinvite.rs");
const lib = read("src-tauri/src/lib.rs");
const main = read("src/main.ts");
const room = read("src/roomchat.ts");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Command registered + frontend global with the exact contract.
assert.match(lib, /async fn auto_invite_to_accounts\(/);
assert.match(lib, /^\s+auto_invite_to_accounts,$/m);
assert.match(main, /invoke<AutoInviteResult\[\]>\("auto_invite_to_accounts", \{ targets \}\)/);
assert.match(main, /window\.museDeckAutoInvite = autoInviteToAccounts;/);
assert.match(main, /export interface AutoInviteTarget \{/);
assert.match(main, /export interface AutoInviteResult \{/);
ok("command auto_invite_to_accounts + window.museDeckAutoInvite contract");

// Only app-made invite text: the validator pins the same
// template roomchat.ts generates (skill URL, EN/ID wording,
// musedeck://room link, name match). If setupInstruction's
// wording changes, this test forces the validator to follow.
for (const fragment of [
  "https://raw.githubusercontent.com/moccalatte/muse-deck/main/roomchat/agent/SKILL.md",
  "Join the roomchat as",
  "Ikut roomchat sebagai",
  "standby + a backup check every minute",
  "standby + cek cadangan tiap 1 menit",
]) {
  assert.ok(room.includes(fragment), `roomchat.ts lost: ${fragment}`);
  assert.ok(rust.includes(fragment), `autoinvite.rs validator missing: ${fragment}`);
}
assert.match(rust, /pub fn validate_invite_text/);
assert.match(lib, /validate_invite_text\(&target\.text\)/);
ok("validator pins the exact setupInstruction template (EN + ID)");

// Gates: sleeping refused (never woken), locked refused, route
// fail-closed — re-checked through one gate helper at probe,
// navigate, and send time.
const gate = lib.slice(
  lib.indexOf("fn auto_invite_gate"),
  lib.indexOf("/// Eval one auto-invite script"),
);
assert.match(gate, /account\.sleeping/);
assert.match(gate, /"account-sleeping"/);
assert.match(gate, /"app-locked"/);
assert.match(gate, /traffic_allowed\(\)/);
assert.match(gate, /"route-blocked"/);
assert.ok(
  (lib.match(/auto_invite_gate\(app, account_id\)/g) || []).length >= 4,
  "gate must be re-checked at every step",
);
ok("On-only + locked + fail-closed route gates, re-checked per step");

// Draft protection: probe before navigation, probe in main
// chat, and the send script re-checks before fill and at click.
const inner = lib.slice(
  lib.indexOf("async fn auto_invite_inner"),
  lib.indexOf("#[tauri::command]\nasync fn auto_invite_to_accounts"),
);
assert.ok(
  inner.indexOf("probe_script") < inner.indexOf("webview.navigate"),
  "draft probe must run before navigating away",
);
assert.match(inner, /PageOutcome::HasDraft\) => return fail\("has-draft"\)/);
const sendScript = rust.slice(rust.indexOf("pub fn send_script"));
assert.ok(
  sendScript.indexOf("has-draft") < sendScript.indexOf("insertText"),
  "send script must check the draft before filling",
);
assert.match(sendScript, /draftOf\(box\) !== text\.trim\(\)/);
ok("draft checked before navigation, in main chat, and at click time");

// Composer/send honesty: no blind fallback click, send-labelled
// button only, sent only after the composer stops holding the
// invite, timeout is not-verified (never claimed sent).
assert.ok(
  !rust.slice(0, rust.indexOf("#[cfg(test)]")).includes(".pop()"),
  "blind last-button fallback present",
);
assert.match(rust, /\/send\|kirim\/i/);
assert.match(rust, /finish\('sent'\)/);
assert.match(rust, /'not-verified'/);
assert.match(inner, /Err\(_\) => fail\("not-verified"\)/);
assert.match(inner, /traffic_allowed\(\) && !\*state\.locked\.lock\(\)\.unwrap\(\)/);
ok("verified send only; ambiguity downgrades to not-verified");

// Signal channel: intercepted, host-bound, account-bound by
// closure + nonce, carries code only. Auth popup denies it too.
assert.match(rust, /SIGNAL_PREFIX: &str = "\/__muse-deck-invite\/"/);
assert.match(lib, /autoinvite::is_signal\(url\)/);
assert.match(lib, /resolve_auto_invite_signal\(&app_nav, &nav_account_id, &nonce, outcome\)/);
assert.match(lib, /bound_account == account_id/);
assert.ok(
  (lib.match(/autoinvite::is_signal\(url\)/g) || []).length >= 2,
  "auth popup must deny the signal too",
);
assert.match(rust, /'\/__muse-deck-invite\/' \+ nonce \+ '\/' \+ code/);
ok("signal is host/account/nonce bound and carries no invite material");

// No token/text leakage: nothing in the backend path logs or
// records the invite text.
for (const [name, text] of [["autoinvite.rs", rust], ["lib.rs auto-invite", inner]]) {
  assert.ok(!/eprintln!|println!|record_activity|toast\(/.test(text),
    `${name} must not log/toast invite material`);
}
assert.ok(!/message_for[\s\S]*?musedeck:\/\//.test(
  rust.slice(rust.indexOf("pub fn message_for"), rust.indexOf("/// What the page script")),
), "result messages must not contain invite links");
ok("no logging/activity/toast of invite text or token");

// Double-click / duplicate safety: per-account busy guard in
// Rust, duplicate target in one batch, in-page running guard.
assert.match(lib, /auto_invite_busy/);
assert.match(lib, /"duplicate-target"/);
assert.match(lib, /"busy"/);
assert.match(rust, /__museDeckAutoInvite/);
assert.match(rust, /signal\('busy'\)/);
ok("double-click and duplicate targets cannot double-send");

// Main-chat navigation: home (redirects to main) only when not
// already there; sign-in and foreign pages fail honestly.
assert.match(rust, /pub fn is_main_chat_url/);
assert.match(rust, /"\/thread\/main"/);
assert.match(inner, /is_main_chat_url\(&current, test_home_active\(\)\)/);
assert.match(inner, /"needs-sign-in"/);
assert.match(inner, /"wrong-page"/);
assert.match(inner, /"navigation-failed"/);
assert.match(inner, /"no-composer"/);
ok("main-chat navigation with honest sign-in/wrong-page failures");

// Per-account results in input order, batch capped.
assert.match(lib, /MAX_TARGETS/);
assert.match(rust, /pub struct AutoInviteResult/);
assert.match(rust, /#\[serde\(rename_all = "camelCase"\)\]\npub struct AutoInviteTarget/);
ok("per-account results, capped batch");

console.log(`\n${passed} auto-invite checks passed`);
