// Android Space + tour overlay regressions:
// - Space document is a blob: iframe inside muse.ai; cancelling
//   that subframe navigation makes the shell report the space
//   cannot load. But blob:/about:/data: are subframe-only on
//   Android (never main frame/popup, blob inner origin must be
//   muse.ai/metaaiusercontent, about only blank/srcdoc) and are
//   denied while the route is blocked. Desktop extlink.rs is
//   looser (no frame distinction); Android is deliberately
//   stricter — see ExternalLinks.allowInAppDocument.
// - Tour card must not cover the target it points at: landscape
//   is a left/right panel (max 45% width), portrait top/bottom
//   (max 45% height, content scrolls), placement is measured
//   per step, the target is scrolled into the uncovered band,
//   remeasured after scroll with a step guard, and the original
//   scroll position is restored when the tour finishes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const ext = read("android/app/src/main/java/com/musedeck/app/ExternalLinks.kt");
const ui = read("android/app/src/main/java/com/musedeck/app/UiLanguage.kt");
assert.ok(ext.includes("fun allowInAppDocument("),
  "subframe-only in-app document decision exists");
assert.ok(ext.includes("isMainFrame || isPopup"),
  "main frame and popup are denied embedded documents");
assert.ok(ext.includes('"metaaiusercontent.com"') &&
  ext.includes('host.endsWith(".muse.ai")'),
  "blob inner origin restricted to muse.ai/metaaiusercontent");
assert.ok(ext.includes('target == "blank" || target == "srcdoc"'),
  "about: only blank/srcdoc");
assert.ok(main.includes("ExternalLinks.allowInAppDocument("),
  "shouldOverrideUrlLoading uses the subframe decision");
assert.ok(main.includes("routeTrafficBlocked() ||"),
  "embedded documents denied while route blocked");
assert.ok(ext.includes("metaaiusercontent.com"),
  "published Space domain stays in-app");
assert.ok(main.includes("positionTourCard(cardView, targetView, generationAtPost)"),
  "tour card positioned per target with step guard");
assert.ok(ui.includes("fun tourCardLayout("),
  "tour layout measured, not fixed bottom");
assert.ok(ui.includes("TourCardPlacement.LEFT") &&
  ui.includes("TourCardPlacement.RIGHT"),
  "tour card can move to the side in landscape");
assert.ok(ui.includes("overlayHeight * 45 / 100"),
  "portrait tour card max height is 45% of overlay");
assert.ok(main.includes("scrollTourTargetIntoBand"),
  "tour target scrolled into the uncovered band");
assert.ok(main.includes("remeasured = true"),
  "tour target remeasured after scroll");
assert.ok(main.includes("restoreTourScroll()"),
  "tour restores original scroll on finish");
console.log("android-space-tour OK");
