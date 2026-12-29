// Space + voice regressions: signal scripts must never run in
// subframes (Windows init scripts run in every frame; a Muse
// Space frame navigated by radar/auto-approve signals blanks),
// published Space domain stays in-app, Windows must not suppress
// TCP candidates, Android UDP rides the tunnel.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
for (const f of [
  "src-tauri/src/radar.rs",
  "src-tauri/src/autofill.rs",
  "src-tauri/src/extlink.rs",
  "src-tauri/src/autoapprove.rs",
  "android/app/src/main/java/com/musedeck/app/ExternalLinks.kt",
  "android/app/src/main/java/com/musedeck/app/AutoApprove.kt",
]) {
  assert.ok(read(f).includes("window.top !== window.self"),
    `${f} top-frame guard`);
}
assert.ok(read("src-tauri/src/extlink.rs").includes("metaaiusercontent.com"));
assert.ok(read("android/app/src/main/java/com/musedeck/app/ExternalLinks.kt")
  .includes("metaaiusercontent.com"));
assert.ok(!read("src-tauri/src/lib.rs")
  .includes("disable_non_proxied_udp\""),
  "Windows args must not suppress TCP candidates");
assert.ok(read("src-tauri/src/voice_tcp.js").includes("allowUdp"));
assert.ok(read("src-tauri/src/wgconf.rs").includes('"1.1.1.1"'),
  "desktop DNS fallback injected");
assert.ok(read("src-tauri/src/update.rs").includes('"linux", "aarch64"'));
console.log("space-voice-guard OK");
