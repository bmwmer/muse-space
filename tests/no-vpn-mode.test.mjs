// No VPN/proxy mode (desktop Accounts-panel toggle) contract.
// Static checks over index.html + src/ + src-tauri/src/: the toggle
// is always visible in the main tab, derived from the snapshot
// route, confirmed honestly before exposing the real IP, and the
// backend remembers/restores the previous non-direct route.
// Behavioural matrices live in cargo tests (route.rs, store.rs,
// backup.rs: `cargo test previous`).
// Run: node tests/no-vpn-mode.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const html = read("index.html");
const css = read("src/styles.css");
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");
const lib = read("src-tauri/src/lib.rs");
const store = read("src-tauri/src/store.rs");
const route = read("src-tauri/src/route.rs");
const backup = read("src-tauri/src/backup.rs");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Always visible in the main tab: inside the Accounts panel, above
// the search/list (never buried in the route panel or a details).
const accountsPanel = html.slice(
  html.indexOf('id="panel-accounts"'),
  html.indexOf('id="panel-route"'),
);
assert.ok(accountsPanel.includes('id="no-vpn-row"'), "toggle row in Accounts panel");
assert.ok(accountsPanel.includes('id="no-vpn-switch"'), "toggle switch in Accounts panel");
assert.ok(
  accountsPanel.indexOf('id="no-vpn-row"') < accountsPanel.indexOf('id="account-search"'),
  "toggle above account search/list",
);
assert.match(accountsPanel, /id="no-vpn-switch"[^>]*role="switch"/);
assert.match(accountsPanel, /id="no-vpn-switch"[^>]*aria-checked="false"/);
assert.match(accountsPanel, /for="no-vpn-switch"/);
assert.ok(!html.slice(html.indexOf('id="panel-route"')).includes('id="no-vpn-switch"'));
ok("toggle always visible in Accounts panel, proper switch semantics");

// Derived from the snapshot route (route changed elsewhere flips
// it; fresh-install Direct shows on), never optimistic local state.
assert.match(main, /const noVpnOn = snap\.route\.kind === "direct"/);
assert.match(main, /noVpnSwitch\.setAttribute\("aria-checked", String\(noVpnOn\)\)/);
assert.equal(
  (main.match(/no-vpn-switch"\)\.setAttribute\("aria-checked"/g) ?? []).length +
    (main.match(/noVpnSwitch\.setAttribute\("aria-checked"/g) ?? []).length,
  1,
  "aria-checked written only from the snapshot in render()",
);
assert.match(main, /canRestorePreviousRoute/);
assert.match(main, /noVpnOffConnectsVpnProfile/);
ok("toggle state derived from snapshot route only");

// Honest confirm before this switch turns it on; cancel changes
// nothing (the modal is the only path to setNoVpnMode(true) from
// this switch — the VPN switch, Use Direct, and the hotkey are
// separate explicit pre-existing paths to Direct, by design).
const handler = main.slice(
  main.indexOf('$<HTMLButtonElement>("no-vpn-switch").addEventListener'),
  main.indexOf('label[for="vpn-switch"]'),
);
assert.match(handler, /showModal\(\{/);
assert.match(handler, /noVpnConfirmTitle/);
assert.match(handler, /noVpnConfirmBody/);
assert.match(handler, /onOk: async \(\) => \{[\s\S]*?setNoVpnMode\(true\)/);
assert.equal((handler.match(/setNoVpnMode\(true\)/g) ?? []).length, 1);
assert.match(handler, /setNoVpnMode\(false\)/);
ok("turning on requires the warning confirm; cancel is a no-op");

// Locked app + rapid double-click + busy guards, frontend and back.
assert.match(main, /noVpnSwitch\.disabled = snap\.locked \|\| noVpnBusy/);
assert.match(handler, /snapshot\.locked \|\| noVpnBusy \|\| modalOpen/);
// Debounce dedupes same-direction double-fire only; an
// intentional opposite flip inside the window still runs.
assert.match(handler, /lastNoVpnAction\.enabled === turningOn/);
assert.match(handler, /Date\.now\(\) - lastNoVpnAction\.at < 400/);
assert.ok(!main.includes("lastNoVpnActionAt"));
assert.match(main, /if \(noVpnBusy\) return;/);
assert.match(lib, /async fn set_no_vpn_mode[\s\S]*?locked\.lock\(\)\.unwrap\(\)[\s\S]*?Muse Deck is locked/);
assert.match(lib, /async fn set_route[\s\S]*?Muse Deck is locked/);
ok("locked app cannot flip the toggle; double-click counts once");

// Nothing-to-restore is honest, pointing at the Internet route panel.
assert.match(main, /result\.nothingToRestore\) toast\(t\("noVpnNothingToRestore"\)\)/);
assert.match(i18n, /noVpnNothingToRestore: \{[^}]*Internet route panel/s);
assert.match(i18n, /noVpnNothingToRestore: \{[^}]*panel Jalur internet/s);
assert.match(lib, /nothing_to_restore/);
ok("nothing to restore stays Direct with an honest toast");

// EN + ID for every new string; the warning names the real-IP
// exposure and that tz/language isolation follows Privacy settings.
for (const key of [
  "noVpnTitle", "noVpnSub", "noVpnSubOn", "noVpnSubOnVpnFallback",
  "noVpnSubOnNoRestore",
  "noVpnSwitchLabel", "noVpnConfirmTitle", "noVpnConfirmBody",
  "noVpnConfirmOk", "noVpnNothingToRestore",
  "tourNoVpnTitle", "tourNoVpnBody",
  "whatsNewNoVpnTitle", "whatsNewNoVpnBody",
]) {
  const entry = i18n.match(new RegExp(`${key}: \\{([\\s\\S]*?)\\n  \\},`))?.[1] ?? "";
  assert.match(entry, /en:/, `${key} missing EN`);
  assert.match(entry, /id:/, `${key} missing ID`);
}
assert.match(i18n, /real IP will be visible to Muse and sites/);
assert.match(i18n, /Timezone\/language isolation still applies/);
assert.match(i18n, /IP aslimu terlihat oleh Muse dan website/);
assert.match(i18n, /Isolasi zona waktu\/bahasa tetap berlaku/);
assert.match(i18n, /tanpa VPN/);
ok("EN/ID strings complete; warning is honest about IP + isolation");

// Narrow window: label wraps in the 200px column, switch never
// shrinks, "on" is amber (warning), not green.
assert.match(css, /\.no-vpn-row \{[^}]*flex: none/s);
assert.match(css, /\.no-vpn-row label \{[^}]*overflow-wrap: anywhere/s);
assert.match(css, /\.switch \{[^}]*flex: none/s);
assert.match(css, /\.no-vpn-switch\[aria-checked="true"\] \{ background: var\(--warning\); \}/);
ok("narrow column cannot clip the toggle; on-state reads as warning");

// Tour + What's-new mention it, pointing at the visible row.
assert.match(main, /target: "#no-vpn-row", titleKey: "tourNoVpnTitle"/);
assert.match(main, /target: "#no-vpn-row", titleKey: "whatsNewNoVpnTitle"/);
ok("tour and what's-new steps target the toggle row");

// Backend memory: persisted in state, one transition choke point,
// sanitized on load + backup import, forgotten on profile delete.
assert.match(store, /pub previous_non_direct_route: Option<RoutePref>/);
assert.match(store, /#\[serde\(default, skip_serializing_if = "Option::is_none"\)\]\s*\n\s*pub previous_non_direct_route/);
assert.match(store, /pub fn apply_route_preference/);
assert.match(store, /pub fn sanitize_previous_route/);
assert.match(store, /pub fn restorable_previous_route/);
assert.match(store, /pub fn forget_deleted_alt_profile/);
assert.match(store, /pub fn forget_deleted_vpn_profiles/);
assert.match(lib, /state\.sanitize_previous_route\(\);/);
assert.match(backup, /state\.sanitize_previous_route\(\);/);
assert.match(lib, /forget_deleted_alt_profile\(&profile_id\)/);
assert.match(lib, /forget_deleted_vpn_profiles\(\)/);
assert.match(route, /pub fn restorable_previous_route/);
assert.match(route, /pub fn sanitized_previous_route/);
ok("previous route persisted, sanitized, forgotten on delete");

// Command registered and idempotent; restore covers every kind via
// the remembered preference (manual included, password stays vault).
assert.match(lib, /set_no_vpn_mode,/);
assert.match(main, /invoke<\{ snapshot: Snapshot; nothingToRestore: boolean \}>\(\s*"set_no_vpn_mode"/);
assert.match(lib, /can_restore_previous_route: store\.state\.has_restorable_previous_route\(\)/);
assert.match(lib, /no_vpn_off_connects_vpn_profile: store\.state\.no_vpn_off_falls_back_to_vpn\(\)/);
// Fallback copy is honest: it says connect the selected profile,
// never "restore", when no previous route is remembered.
assert.match(i18n, /noVpnSubOnVpnFallback: \{[^}]*Turn off to connect your selected VPN profile/s);
assert.match(i18n, /noVpnSubOnVpnFallback: \{[^}]*menghubungkan profil VPN terpilihmu/s);
assert.match(main, /snap\.noVpnOffConnectsVpnProfile[\s\S]*?noVpnSubOnVpnFallback/);
ok("set_no_vpn_mode wired end to end with restore availability");

// Direct is immediate: it bypasses the serialized route queue and
// does not wait on a synchronous public-IP probe; the IP refresh
// happens in the background, generation/lock/phase checked. A
// superseded tunnel attempt can never install its engine behind it.
assert.match(lib, /if pref\.is_direct\(\) \{[\s\S]*?spawn_blocking\(move \|\| \{\s*apply_route\(&app, (?:pref|applied), generation\);/);
const directBranch = lib.slice(
  lib.indexOf("RoutePref::Direct => {"),
  lib.indexOf("RoutePref::Vpn => {"),
);
assert.ok(!directBranch.includes("probe_public_ip"), "Direct must not probe synchronously");
assert.match(lib, /fn install_engine/);
assert.equal((lib.match(/install_engine\(&state, generation/g) ?? []).length, 3);
assert.match(lib, /probe_public_ip\(None\)[\s\S]*?Phase::Off/);
ok("Direct unblocks immediately; stale tunnels cannot install");

// C1 race: bump+persist and check+flip are atomic under the
// route gate; an apply never re-persists its preference, so a
// stale Direct can neither unblock after toggle-off nor make a
// restart restore the superseded route. Behavioural proof is in
// cargo tests (route::tests::gate_*).
assert.match(lib, /route_gate\s*\.request_decided\(/);
assert.match(lib, /store\.state\.apply_route_preference\(pref\.clone\(\)\);[\s\S]*?store\.save_state\(\);/);
const applyRoute = lib.slice(
  lib.indexOf("fn apply_route("),
  lib.indexOf("fn percent_encode"),
);
assert.ok(
  !applyRoute.includes("apply_route_preference"),
  "apply_route must never re-persist (stale apply vs restart)",
);
assert.match(applyRoute, /route_gate\.run_if_current\(generation/);
assert.ok(
  (applyRoute.match(/run_if_current\(generation/g) ?? []).length >= 4,
  "initial, success flip, ensure-failure and error flips are gated",
);
assert.match(lib, /fn take_engine_if_current/);
assert.ok(!lib.includes("state.generation"), "generation lives in the gate");
ok("route gate makes bump+persist and check+flip atomic (C1)");

console.log(`\nALL ${passed} CHECKS PASSED`);
