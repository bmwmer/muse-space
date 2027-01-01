// Video ledger accuracy round (2026-12-31): 1h burst +
// 24h seconds, persistent observed ceilings, weekly TOKEN
// reset date (separate label, fail-safe block expiry),
// least-used sort chain, automatic-only both platforms (no manual
// editing), honest draft/failed copy. Shared
// WEEKLY_RESET_VECTORS run
// through the TS parser, the desktop probe parser and the
// Android probe parser — all three must agree.
// Run: node tests/video-ledger-accuracy.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  compareVideoSummaries,
  ledgerSummary,
  parseWeeklyResetText,
  sanitizeObservedCeilings,
  sanitizeWeeklyResetAt,
  WEEKLY_RESET_VECTORS,
} from "../src/video-ledger.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);
const NOW = 1_800_000_000;
const H = 3600;
const ev = (ageH, seconds, source = "auto") => ({
  ts: NOW - ageH * H,
  ...(seconds ? { seconds } : {}),
  source,
});

// 1. Burst hour + seconds per window, next-free per window.
{
  const s = ledgerSummary(
    { events: [ev(0.5, 10), ev(2, 5), ev(23, 7), ev(25, 9), ev(100, 11)] },
    NOW,
  );
  assert.equal(s.count1, 1);
  assert.equal(s.count24, 3);
  assert.equal(s.count7, 5);
  assert.equal(s.seconds1, 10);
  assert.equal(s.seconds24, 22);
  assert.equal(s.seconds7, 42);
  assert.equal(s.nextFree1, NOW - 0.5 * H + H);
  assert.equal(s.lastRecordedAt, NOW - 0.5 * H);
  const empty = ledgerSummary({ events: [] }, NOW);
  assert.equal(empty.count1, 0);
  assert.equal(empty.seconds24, null, "unknown seconds, never fake 0");
  assert.equal(empty.lastRecordedAt, null);
  ok("1h count + 1h/24h/7d known seconds + next-free/LRU fields");
}

// 2. Observed ceilings sanitize: max per window, caps, junk out.
{
  const clean = sanitizeObservedCeilings(
    [
      { windowHours: 24, clips: 3, seconds: 30, at: NOW - H },
      { windowHours: 24, clips: 5, seconds: 40, at: NOW - 2 * H },
      { windowHours: 24, clips: 5, seconds: 55, at: NOW - 3 * H },
      { windowHours: 168, clips: 9, seconds: null, at: NOW - H },
      { windowHours: 48, clips: 9, at: NOW },
      { windowHours: 1, clips: 0, at: NOW },
      { windowHours: 1, clips: 501, at: NOW },
      { windowHours: 1, clips: 2, seconds: 99999999, at: NOW },
      { windowHours: 1, clips: 2, at: NOW + 99999 },
      "junk",
      null,
    ],
    NOW,
  );
  assert.deepEqual(clean, [
    { windowHours: 24, clips: 5, seconds: 55, at: NOW - 3 * H },
    { windowHours: 168, clips: 9, seconds: null, at: NOW - H },
  ]);
  assert.deepEqual(sanitizeObservedCeilings("junk", NOW), []);
  const s = ledgerSummary(
    {
      events: [ev(1, 10)],
      observedCeilings: clean,
      weeklyResetAt: NOW + 2 * 86400,
    },
    NOW,
  );
  assert.equal(s.observedCeilings.length, 2);
  assert.equal(s.weeklyResetAt, NOW + 2 * 86400);
  ok("observed ceilings: maximum kept, crafted values dropped");
}

// 3. Weekly reset sanitize range + fail-safe block expiry:
// a passed token reset never clears a 168h marker early.
{
  assert.equal(sanitizeWeeklyResetAt(NOW + 9 * 86400, NOW), null);
  assert.equal(sanitizeWeeklyResetAt(NOW - 8 * 86400, NOW), null);
  assert.equal(sanitizeWeeklyResetAt(NOW - 3600, NOW), NOW - 3600);
  assert.equal(sanitizeWeeklyResetAt("tomorrow", NOW), null);
  const s = ledgerSummary(
    {
      events: [ev(24 * 6, 10)],
      block: { windowHours: 168, since: NOW - H },
      weeklyResetAt: NOW - 3600, // token reset already passed
    },
    NOW,
  );
  assert.equal(s.blocked, true,
    "token reset passing must not clear the video marker");
  assert.equal(s.blockUntil, NOW - 24 * 6 * H + 168 * H,
    "rolling estimate stays the expiry");
  ok("weekly reset range + fail-safe: marker outlives token reset");
}

// 3b. Shared reset-date vectors on all three parsers.
function extractProbeParser(source, endMarker) {
  const start = source.indexOf("function parseWeeklyReset(text, nowMs)");
  assert.ok(start >= 0, "probe parser present");
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, "probe parser end marker");
  const code = source.slice(start, end);
  return new Function(`${code}; return parseWeeklyReset;`)();
}
const desktopProbe = extractProbeParser(
  read("src-tauri/src/radar.rs"),
  "// Parse one candidate text",
);
const androidProbe = extractProbeParser(
  read("android/app/src/main/java/com/musedeck/app/MainActivity.kt"),
  "// Weekly TOKEN reset from the Usage screen",
);
{
  for (const [text, nowParts, expectedParts] of WEEKLY_RESET_VECTORS) {
    const now = new Date(
      nowParts[0], nowParts[1] - 1, nowParts[2], nowParts[3], nowParts[4],
    ).getTime();
    const expected = expectedParts
      ? new Date(
          expectedParts[0], expectedParts[1] - 1, expectedParts[2],
          expectedParts[3], expectedParts[4],
        ).getTime()
      : null;
    assert.equal(parseWeeklyResetText(text, now), expected, `TS: ${text}`);
    assert.equal(desktopProbe(text, now), expected, `desktop: ${text}`);
    assert.equal(androidProbe(text, now), expected, `android: ${text}`);
  }
  // Adversarial extras beyond the shared vectors.
  const at = (y, m, d) => new Date(y, m - 1, d, 12).getTime();
  const cases = [
    ["Weekly limit resets on Feb 29", at(2028, 2, 25),
      new Date(2028, 1, 29).getTime()],
    ["Weekly limit resets on Jan 1", at(2026, 12, 31),
      new Date(2027, 0, 1).getTime()],
    ["Batas mingguan diatur ulang pada 5 Mei", at(2026, 5, 1),
      new Date(2026, 4, 5).getTime()],
    ["Batas mingguan diatur ulang pada 5 Agu 2026", at(2026, 8, 1),
      new Date(2026, 7, 5).getTime()],
    ["Weekly limit resets Oct 30 at 9:00 PM", at(2026, 10, 29),
      new Date(2026, 9, 30, 21).getTime()],
    ["Additional tokens expire Oct 30. Weekly limit resets Nov 2",
      at(2026, 10, 29), new Date(2026, 10, 2).getTime()],
    ["Weekly limit resets Oct 30, additional expires Nov 2",
      at(2026, 10, 29), new Date(2026, 9, 30).getTime()],
    ["Weekly limit resets on 04/03/2026", at(2026, 3, 1), null],
    ["Weekly limit resets on 13/13/2026", at(2026, 10, 29), null],
    ["Chat: weekly limit resets on Oct 30 lol", at(2026, 10, 29),
      new Date(2026, 9, 30).getTime()], // parser alone; probe shape-gates
  ];
  for (const [text, now, expected] of cases) {
    assert.equal(parseWeeklyResetText(text, now), expected, text);
    assert.equal(desktopProbe(text, now), expected, text);
    assert.equal(androidProbe(text, now), expected, text);
  }
  ok(`weekly reset vectors (${WEEKLY_RESET_VECTORS.length}) agree on TS + both probes`);
}

// 4. Sort chain: blocked last, then 7d, 24h, 1h, LRU.
{
  const base = {
    blocked: false, count7: 2, count24: 1, count1: 0,
    lastRecordedAt: NOW - 10 * H,
  };
  const cmp = (a, b) => compareVideoSummaries(
    { ...base, ...a }, { ...base, ...b });
  assert.ok(cmp({ blocked: true, count7: 0 }, {}) > 0, "blocked last");
  assert.ok(cmp({ count7: 1 }, {}) < 0, "count7 first");
  assert.ok(cmp({ count24: 0 }, {}) < 0, "then count24");
  assert.ok(cmp({ count1: 1 }, {}) > 0, "then count1");
  assert.ok(
    cmp({ lastRecordedAt: NOW - 100 * H }, {}) < 0,
    "then least recently recorded");
  assert.ok(
    cmp({ lastRecordedAt: null }, {}) < 0,
    "never recorded is freshest");
  assert.equal(cmp({}, {}), 0, "tie stays for caller tiebreak");
  const hub = read("android/app/src/main/java/com/musedeck/app/AccountHub.kt");
  for (const key of ["videoBlocked", "videoCount7d", "videoCount24h",
                     "videoCount1h", "videoLastRecordedMs"]) {
    assert.ok(hub.includes(`thenBy { it.${key} }`) ||
      hub.includes(`compareBy<HubAccount> { it.${key} }`),
      `Android sort chain: ${key}`);
  }
  ok("least-used sort: blocked > 7d > 24h > 1h > LRU, both platforms");
}

// 5. Desktop automatic-only: historical manual events still
// count (with capped seconds); no threshold/manual input.
{
  const s = ledgerSummary(
    { events: [ev(0.5, 12, "manual"), ev(2, 9999, "manual"), ev(3, 7)] },
    NOW,
  );
  assert.equal(s.count24, 3);
  assert.equal(s.seconds24, 19, "over-cap historical seconds dropped");
  assert.equal("thresholdHit" in s, false);
  ok("historical manual events count; desktop summary has no threshold");
}

// 6. Wiring + honest copy on both platforms.
{
  const main = read("src/main.ts");
  const i18n = read("src/i18n.ts");
  const lib = read("src-tauri/src/lib.rs");
  const ledgerRs = read("src-tauri/src/video_ledger.rs");
  const android = read(
    "android/app/src/main/java/com/musedeck/app/MainActivity.kt");
  const ledgerKt = read(
    "android/app/src/main/java/com/musedeck/app/VideoLedger.kt");
  const storeKt = read("android/app/src/main/java/com/musedeck/app/Store.kt");
  // Dialog shows burst + ceilings + separate token reset,
  // and no manual editing controls at all on desktop.
  for (const needle of [
    "videoWeeklyReset", "videoBlockBothEstimates",
    "videoCeiling", "videoRecent",
  ]) {
    assert.ok(main.includes(needle), `desktop dialog: ${needle}`);
  }
  for (const needle of [
    "videoManualSecondsLabel", "videoResetCeilings",
    "videoAddClip", "videoRemoveClip", "videoThresholdLabel",
    "videoResetBlock", "videoMarkBlock", "data-video=",
    "video-manual-seconds", "video-threshold",
    "video_ledger_adjust", "video_ledger_set_threshold",
    "video_ledger_mark_block", "video_ledger_reset_block",
    "video_ledger_reset_ceilings", "parseManualSecondsInput",
    "parseThresholdInput",
  ]) {
    assert.ok(!main.includes(needle), `desktop manual UI gone: ${needle}`);
    assert.ok(!i18n.includes(needle), `desktop manual copy gone: ${needle}`);
    assert.ok(!lib.includes(needle), `desktop manual command gone: ${needle}`);
  }
  for (const needle of [
    "failed or draft", "gagal atau masih draft",
    "Observed ceiling", "Plafon teramati",
    "Weekly token reset (from Usage)",
    "Reset token mingguan (dari Usage)",
    "never clears it early",
    "tidak pernah membersihkannya lebih awal",
    "Tracking is automatic only, on desktop and Android",
    "Pencatatannya hanya otomatis, di desktop dan Android",
  ]) {
    assert.ok(i18n.includes(needle), `desktop copy: ${needle}`);
  }
  for (const needle of [
    "videoCount1h(ledger, now)", "ceilingsPart(ledger, now)",
    "weeklyResetPart(ledger)", "failed or draft",
    "gagal atau masih draft",
    "setWeeklyResetAt(ledger, resetMs, now)",
  ]) {
    assert.ok(android.includes(needle), `android dialog: ${needle}`);
  }
  // Persistence + sanitize/backup paths carry the new fields.
  for (const needle of ["observedCeilings", "weeklyResetAt",
                        "observe_ceiling", "set_weekly_reset_at"]) {
    assert.ok(ledgerRs.includes(needle), `rust ledger: ${needle}`);
  }
  for (const needle of ["clear_observed_ceilings", "record_manual",
                        "remove_newest", "set_threshold",
                        "threshold_7d", "threshold_hit"]) {
    assert.ok(!ledgerRs.includes(needle),
      `rust manual/threshold gone: ${needle}`);
  }
  for (const needle of ['"observedCeilings"', '"weeklyResetAtMs"',
                        '"atMs"', '"clips"']) {
    assert.ok(storeKt.includes(needle), `android store: ${needle}`);
  }
  assert.ok(ledgerKt.includes("fun setWeeklyResetAt"));
  // Row stays compact: 24h/7d only, no burst/ceiling clutter.
  assert.ok(i18n.includes('"🎬 Video 24h {n24} · 7d {n7}"'),
    "row line stays compact");
  // No invented failed-generation detection parser.
  for (const source of [main, android]) {
    assert.ok(!/generation failed|generasi gagal.*tercatat otomatis/i
      .test(source), "no fabricated draft/failed detection");
  }
  ok("wiring + honest EN/ID copy, compact row, no invented detection");
}

console.log(`\nALL ${passed} CHECKS PASSED`);
