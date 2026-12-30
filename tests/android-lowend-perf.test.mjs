// Low-end Android (Galaxy A50 class, 1 account) perf contract:
// the periodic work must not force full-page layout reads.
// - Radar probe (15s): no body.innerText (whole-transcript
//   layout + allocation), no per-button innerText, and the
//   visibility/layout check runs only for text-matching
//   buttons, not all 300.
// - Auto-approve scan: a streaming page (DOM always dirty)
//   caps full scans at one per 3s visible (was every 1.5s
//   interval tick); force/hidden/static gates unchanged.
//   Desktop twin carries the same cap.
// - Touch observer for nav auto-hide must not call
//   getSystemService on every MOVE event.
// - Keep-alive stays opt-in off by default; sleeping an
//   account still destroys its WebView (RAM release).
// Run: node tests/android-lowend-perf.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const approveKt = read("android/app/src/main/java/com/musedeck/app/AutoApprove.kt");
const approveRs = read("src-tauri/src/autoapprove.rs");
const store = read("android/app/src/main/java/com/musedeck/app/Store.kt");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

const probe = main.slice(
  main.indexOf("private fun probeAgentStatus"),
  main.indexOf("private fun handleAgentEvent"),
);
assert.ok(probe.length > 0, "radar probe found");
assert.ok(!probe.includes("document.body.innerText"),
  "no whole-body innerText in radar probe");
assert.ok(!probe.includes("el.innerText"),
  "no per-button innerText in radar probe");
assert.ok(!probe.includes("dlg.innerText"),
  "no dialog innerText in radar probe");
assert.ok(probe.includes("textContent"),
  "probe reads textContent (no layout)");
const textAt = probe.indexOf("var tx=");
const visAt = probe.indexOf("if(!vis(el))continue;");
assert.ok(textAt >= 0 && visAt > textAt,
  "visibility/layout check after text match, not before");
ok("radar probe: no innerText, layout check only on matches");

for (const [name, text] of [["kotlin", approveKt], ["rust", approveRs]]) {
  assert.ok(
    text.includes("now - lastFullScanAt < 3000"),
    `${name}: streaming full-scan cap 3s`,
  );
  assert.ok(
    text.includes("document.hidden ? 15000 : 6000"),
    `${name}: static-page gate unchanged`,
  );
  assert.ok(
    text.includes("now - lastScanAt < 4000"),
    `${name}: hidden gate unchanged`,
  );
}
assert.ok(
  approveKt.includes("markedSignature") &&
  approveRs.includes("markedSignature"),
  "marked-card change bypasses the cap on both twins",
);
assert.ok(
  !approveKt.includes("latency grows by <1.5s") &&
  !approveRs.includes("latency grows by <1.5s"),
  "no dishonest latency claim",
);
ok("auto-approve full scans capped at 3s while streaming");

const touch = main.slice(
  main.indexOf("override fun dispatchTouchEvent"),
  main.indexOf("return super.dispatchTouchEvent(event)"),
);
assert.ok(!touch.includes("getSystemService"),
  "no getSystemService per touch event");
assert.ok(main.includes("accessibilityManager"),
  "accessibility manager cached");
ok("nav touch observer does no service lookup per MOVE");

assert.match(store, /getBoolean\(KEY_KEEP_ALIVE, false\)/,
  "keep-alive off by default");
assert.ok(main.includes("web.destroy()"),
  "sleeping destroys the WebView");
ok("keep-alive opt-in off; sleep releases WebView");

console.log(`\nALL ${passed} CHECKS PASSED`);
