// Ultra-compact desktop shell contract test. Static checks over
// index.html + src/: the single-density layout (44px rail, 200px
// column, 36px top bar, 22px status strip, 34px rows) and the
// absence of any Comfortable/density toggle in UI, state or i18n.
// Run: node tests/ui-shell.test.mjs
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
const room = read("src/roomchat.ts");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Layout dimensions from the design concept.
assert.match(css, /grid-template-columns:\s*44px 200px 1fr/);
assert.match(css, /grid-template-rows:\s*minmax\(36px, auto\) 1fr minmax\(22px, auto\)/);
assert.match(css, /height:\s*max\(34px, 2\.125rem\)/);
ok("rail 44px, column 200px, topbar 36px, status 22px, rows 34px");

// Shell structure: rail panels, top bar, status strip.
for (const id of [
  "rail", "rail-accounts", "rail-route", "rail-privacy", "rail-settings",
  "panel-accounts", "panel-route", "panel-privacy", "panel-settings",
  "topbar", "ip-chip", "topbar-search", "topbar-settings", "nav-reload",
  "status-strip", "status-route", "status-ip", "status-iso",
  "status-ram", "status-download", "decision-bell", "bell-badge",
  "account-count", "account-summary", "sleep-idle",
]) {
  assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
}
ok("rail/topbar/status/panel elements present");

// Every pre-redo function keeps a reachable control.
for (const id of [
  "add-account", "tidy-accounts", "account-search", "account-sort",
  "bulk-sleep", "bulk-wake", "vpn-switch", "profile-select",
  "import-profile", "manual-apply", "alt-add", "ssh-add",
  "iso-tz-mode", "iso-lang-mode", "iso-geo", "iso-webrtc",
  "leak-test", "clean-up", "backup-export", "backup-import",
  "lock-set", "download-dir-pick", "set-ui-language", "take-tour",
  "set-auto-approve",
  "drawer-toggle", "nav-back", "nav-forward", "nav-home",
  "zoom-in", "zoom-out", "activity-log",
]) {
  assert.ok(html.includes(`id="${id}"`), `missing control #${id}`);
}
ok("all legacy functions keep a control");

// Single density: no toggle in markup, state, commands or strings.
// (Comments may mention the removed mode; functional tokens may not.)
for (const [name, text] of [["index.html", html], ["main.ts", main], ["i18n.ts", i18n], ["styles.css", css]]) {
  assert.ok(!/density-seg|data-density|set_density|muse-deck\.density/.test(text), `${name}: density toggle remains`);
  assert.ok(!/densityLabel|densityComfortable|densityCompact/.test(text), `${name}: density i18n remains`);
}
assert.ok(!/type Density|let density|setDensity/.test(main), "main.ts: density state remains");
assert.ok(!/"Nyaman"|"Comfortable"/.test(i18n), "i18n.ts: Comfortable label remains");
ok("no Comfortable/density toggle in UI, state, command or i18n");

// Route chip + status strip are fed from the snapshot, and the
// RAM figure is the last Clean-up measurement, never invented.
assert.match(main, /routeCountryCode/);
assert.match(main, /renderStatusStrip/);
assert.match(main, /lastRamMb/);
assert.match(main, /statusIpVerified/);
assert.match(i18n, /sleepIdle:/);
assert.match(i18n, /accountSummary:/);
ok("route chip/status strip wired, sleep-idle + summary strings exist");

console.log(`\nALL ${passed} CHECKS PASSED`);

// Room & broadcast is a full page in the main pane, not the
// 200px column, with explicit Save + connection test.
assert.ok(html.indexOf('id="panel-room"') > html.indexOf('id="main"'), "room page must live in main");
for (const id of ["room-save", "room-test", "room-save-status", "room-conn-pill", "room-messages", "room-back", "broadcast-count"]) {
  assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
}
assert.match(css, /#app\.room-open #sidebar/);
assert.match(room, /normalizeSupabaseUrl/);
assert.match(room, /isSecretKey/);
assert.match(room, /p_after_id: lastMessageId/);
ok("room full page + Save/test + incremental stream");
