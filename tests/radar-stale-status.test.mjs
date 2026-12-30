// Stale "waiting for approval" status: a handled card must not
// keep the account in the decision inbox forever.
// Run: node tests/radar-stale-status.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const radar = read("src-tauri/src/radar.rs");
const hub = read("android/app/src/main/java/com/musedeck/app/AccountHub.kt");
const mainKt = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const lib = read("src-tauri/src/lib.rs");

// Handled cards often stay in the transcript with their buttons
// disabled; a disabled Allow/Deny pair is not a live prompt.
assert.ok(
  radar.includes("el.disabled") &&
    radar.includes("aria-disabled"),
  "desktop radar ignores disabled approval buttons",
);
assert.ok(
  mainKt.includes("el.disabled") &&
    mainKt.includes("aria-disabled"),
  "Android probe ignores disabled approval buttons",
);

// The approval phrase in chat history (the handled card's own
// text, or the user discussing it) is not a live prompt: Android
// must look in dialog/alert regions like desktop, never the
// whole body transcript.
const probe = mainKt.slice(
  mainKt.indexOf("private fun probeAgentStatus"),
  mainKt.indexOf("private fun handleAgentEvent"),
);
assert.ok(
  !probe.includes("document.body.innerText||'')\n                  .slice(0,6000)"),
  "Android probe does not phrase-scan the whole body",
);
assert.ok(
  probe.includes('[role="dialog"]') &&
    probe.includes('[role="alert"]'),
  "Android probe phrase-scans dialog/alert regions only",
);

// Waiting must be re-proven: the desktop page re-sends the
// waiting signal periodically and both trackers expire a
// waiting status that stops being re-proven (card handled while
// the page/probe was dead, auto-approve toggled off, route
// blocked) instead of ghosting in the inbox forever.
assert.ok(
  radar.includes("WAITING_STALE_SECS: u64 = 180"),
  "desktop waiting expiry constant",
);
assert.ok(
  hub.includes("WAITING_STALE_MS = 180_000L"),
  "Android waiting expiry constant matches desktop",
);
assert.ok(
  radar.includes("lastWaitingSentAt"),
  "desktop page re-sends waiting-approval as a heartbeat",
);
assert.ok(
  radar.includes("take_expired_waiting") &&
    lib.includes("take_expired_waiting"),
  "desktop monitor pushes a snapshot when waiting expires",
);
assert.ok(
  hub.includes("takeExpiredWaiting") &&
    mainKt.includes("takeExpiredWaiting"),
  "Android probe loop refreshes when waiting expires",
);

assert.ok(
  radar.includes("__museDeckRadarPoke") &&
    lib.includes("poke_radar_keep_alive"),
  "desktop monitor pokes radar scan while hidden, any flag",
);
assert.ok(
  lib.includes("is_expired_waiting"),
  "desktop clean-up treats expired waiting as busy",
);
assert.ok(
  hub.includes("waitingExpired") &&
    mainKt.includes("expiredWaitingIds"),
  "Android bulk-sleep busy + resume re-probe expired waiting",
);

console.log("radar-stale-status OK");
