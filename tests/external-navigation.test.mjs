// External-navigation contract (issue #1). On macOS, WKWebView's
// navigation policy fires for hidden third-party iframes (Meta
// pixel, Stripe.js) too, so the on_navigation fallback for a
// non-allowed URL must deny silently — never open the system
// browser, which would leak the user's real IP outside the
// per-account proxy. Real external clicks keep working through
// the extlink init-script signal and the new-window handler.
// Run: node tests/external-navigation.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lib = readFileSync(join(root, "src-tauri/src/lib.rs"), "utf8").replaceAll("\r\n", "\n");
const extlink = readFileSync(join(root, "src-tauri/src/extlink.rs"), "utf8");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// The buggy fallback shape must not come back in either the
// account webview or the auth popup.
assert.ok(!lib.includes("open_external_system(&app_nav, url)"));
assert.ok(!lib.includes("open_external_system(&app_close, url)"));
ok("on_navigation fallback never opens the system browser (account + auth popup)");

// Both navigation handlers end in the shared allow/deny policy.
assert.equal(lib.split("navigation_allowed(url)\n").length - 1, 2);
assert.match(extlink, /pub enum NavigationOutcome/);
assert.match(extlink, /NavigationOutcome::Deny/);
ok("account + auth navigation share the silent-deny policy");

// Genuine clicks still open externally: extlink signal in both
// webviews, plus the user-gesture new-window handler.
assert.equal(lib.split("extlink::parse_signal(url, &").length - 1, 2,
  "signal requires per-webview nonce (forge refused)");
assert.ok(lib.includes("open_external_system(&app_popup, &url)"));
assert.match(extlink, /__muse-deck-external\//);
ok("clicked external links still open via signal + new-window handler");

console.log(`\nALL ${passed} CHECKS PASSED`);
