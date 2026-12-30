// Desktop forwarder/route audit contract (2026-12-25).
// Static wiring checks; behaviour lives in cargo tests
// (forwarder.rs held-handshake/drop, route.rs gate decided).
// Run: node tests/forwarder-route-audit.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const lib = read("src-tauri/src/lib.rs");
const forwarder = read("src-tauri/src/forwarder.rs");
const route = read("src-tauri/src/route.rs");
const main = read("src/main.ts");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Forwarder starts Blocked; epoch captured at accept, not handler.
assert.match(forwarder, /mode: Mutex::new\(\(Upstream::Blocked, 0\)\)/);
assert.match(forwarder, /let generation = accept_inner\.mode\.lock\(\)\.unwrap\(\)\.1;/);
assert.match(forwarder, /current_generation != generation/);
ok("blocked default + accept-time epoch");

// Toggle-style decisions happen inside the route gate.
for (const fn of ["fn toggle_vpn", "async fn set_no_vpn_mode", "async fn retry_route"]) {
  const body = lib.slice(lib.indexOf(fn), lib.indexOf("\n}\n", lib.indexOf(fn)));
  assert.ok(body.includes("request_route_decided"), `${fn} decides inside gate`);
}
assert.ok(lib.includes("request_route_decided_if(app_clone, Some(generation)"));
assert.match(route, /pub fn request_decided</);
assert.match(route, /pub fn request_decided_if_current</);
ok("toggle/no-vpn/retry/reconnect decided inside gate");

// Exit-IP proof goes through the forwarder path pages use, with a
// known direct baseline; unknown baseline proves nothing.
assert.ok(lib.includes("fn probe_via_upstream"));
assert.ok(lib.includes("verify_upstream_route(&state, upstream"));
assert.ok(!lib.includes("probe_public_ip(Some(&proxy_url))"), "no bypass probe at engine/manual");
assert.match(route, /let Some\(direct\) = direct_ip else \{\s*return false;/);
assert.ok(lib.includes("NO_BASELINE_MESSAGE"));
ok("probe via forwarder path + baseline fail-closed");

// Engine alive after probe (picked-port TOCTOU squatter).
assert.ok((lib.match(/process_exited\(\)/g) || []).length >= 3);
ok("engine-alive check after probe");

// Auth popup gated on traffic + generation rechecked after build;
// modal open closes existing popups.
const popup = lib.slice(lib.indexOf(".on_new_window"), lib.indexOf(".on_download({", lib.indexOf(".on_new_window")));
assert.ok(popup.includes("traffic_allowed()"), "popup checks phase");
assert.ok(popup.includes("is_current(popup_generation)"), "popup rechecks generation");
assert.ok(popup.includes("window.close()"), "stale popup closed");
const modal = lib.slice(lib.indexOf("async fn set_modal_open"), lib.indexOf("\n}\n", lib.indexOf("async fn set_modal_open")));
assert.ok(modal.includes("close_auth_popups"), "modal open closes popups");
ok("auth popup proxy/phase gate");

// Profile switch/delete/import block before emit; persist errors
// still reapply. Request must precede emit_state in each body.
for (const fn of ["async fn select_profile", "async fn delete_profile", "async fn delete_alt_profile"]) {
  const body = lib.slice(lib.indexOf(fn), lib.indexOf("\n}\n", lib.indexOf(fn)));
  assert.ok(body.indexOf("request_route") < body.indexOf("emit_state"), `${fn} blocks before emit`);
  assert.ok(body.includes("persisted?;"), `${fn} reports persist error after reapply`);
}
ok("profile switch ordering + error reapply");

// Manual credentials bounded before password is saved (frontend)
// and in set_route/apply (backend).
assert.ok(main.includes("encode(username).length > 255"));
assert.ok(lib.includes("username.len() > 255"));
assert.ok(lib.includes("manual_route_valid(proxy_type, host, *port)"));
ok("manual credential/host validation");

console.log(`\n${passed} checks passed`);
