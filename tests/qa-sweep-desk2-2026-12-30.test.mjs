// Desktop sweep verifier follow-up (2026-12-30): C1/I1/I3/I4 +
// proxy-password / backup / extlink minors. Rust behaviour is
// covered by cargo unit tests; this pins cross-file wiring.
// Run: node tests/qa-sweep-desk2-2026-12-30.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let passed = 0;
const ok = (l) => console.log(`PASS ${++passed} ${l}`);

const lib = read("src-tauri/src/lib.rs");
const store = read("src-tauri/src/store.rs");
const route = read("src-tauri/src/route.rs");
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");

// I1: monitor must classify cross-family as inconclusive and
// re-baseline like verify, never as Direct/leak.
assert.match(route, /Inconclusive/);
assert.match(lib, /classify_monitor_probe|ProbeOutcome::Inconclusive/);
assert.ok(
  (lib.match(/probe_public_ip_family/g) || []).length >= 2,
  "monitor re-baselines in the route family like verify does",
);
ok("I1 monitor cross-family is inconclusive + re-baselined");

// I4: delete_account persists state before removing the cookie
// vault entry (paired like delete_profile), so a save rollback
// cannot revive the account without its cookie.
{
  const start = lib.indexOf("async fn delete_account");
  const body = lib.slice(start, lib.indexOf("\n#[tauri::command]", start + 10));
  const save = body.indexOf("save_state()");
  const vault = body.indexOf("vault_remove");
  assert.ok(save >= 0 && vault > save, "save_state before vault_remove in delete_account");
}
ok("I4 delete account pairs state save before cookie removal");

// Minor: binding error is bilingual (lang threaded through).
assert.match(store, /manual_password_for\([\s\S]{0,200}lang/);
assert.match(store, /password proxy yang tersimpan|Password proxy yang tersimpan/);
ok("proxy password binding error has Indonesian copy");

// Minor: a typed password is only saved after the proxy is
// proven (apply_manual_proxy verifies first), and deleting the
// saved password asks for confirmation.
assert.match(lib, /apply_manual_proxy/);
assert.match(main, /apply_manual_proxy/);
assert.doesNotMatch(
  main.slice(main.indexOf('"manual-apply"'), main.indexOf('"manual-pass-delete"')),
  /set_manual_password/,
  "manual apply no longer overwrites the saved password before proof",
);
{
  const start = main.indexOf('$("manual-pass-delete").addEventListener');
  const body = main.slice(start, start + 600);
  assert.match(body, /window\.confirm\(t\("manualPasswordDeleteConfirm"\)\)/);
}
assert.match(i18n, /manualPasswordDeleteConfirm/);
ok("proxy password saved only after proof; delete confirms");

console.log(`\n${passed} passed`);
