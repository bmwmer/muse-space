// Android video ledger: honest per-account record of clips
// seen in Deck (never remaining quota -- Meta publishes no
// video limit). The radar probe gains a bounded <video> scan
// (src hash + duration only, no URL, no chat text) and a
// cheap-textContent block-phrase scan (EN+ID) that returns
// only window + count, riding the existing
// evaluateJavascript callback bound to that account's
// WebView. No new page-callable bridge.
// Run: node tests/video-ledger-android.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const ledgerKt = read(
  "android/app/src/main/java/com/musedeck/app/VideoLedger.kt");
const storeKt = read(
  "android/app/src/main/java/com/musedeck/app/Store.kt");
const hubKt = read(
  "android/app/src/main/java/com/musedeck/app/AccountHub.kt");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

function extractScript(name) {
  const m = main.match(
    new RegExp(`private const val ${name} = """([\\s\\S]*?)"""`));
  assert.ok(m, `${name} found`);
  return m[1];
}
const radar = extractScript("RADAR_PROBE_SCRIPT");

// ---- probe behaviour with mocked page -----------------------
function video(src, duration, width = 0, height = 0) {
  return { currentSrc: src, src, duration,
           videoWidth: width, videoHeight: height };
}
function runProbe({ videos = [], bodyText = "", host = "muse.ai",
                    path = "/thread/abc", scrolledUp = false,
                    hiddenTexts = [], composers = [] } = {}) {
  const document = {
    body: { textContent: bodyText },
    documentElement: { clientHeight: 800 },
    // Default: parked at the bottom of the chat.
    scrollingElement: scrolledUp
      ? { scrollHeight: 10000, scrollTop: 0, clientHeight: 800 }
      : { scrollHeight: 10000, scrollTop: 9200,
          clientHeight: 800 },
    querySelectorAll: (sel) =>
      sel === "video" ? videos
      : (sel.includes("script") || sel.includes("template") ||
         sel.includes("textarea") ||
         sel.includes("contenteditable"))
        ? [...hiddenTexts.map((t) => ({ textContent: t })),
           ...composers]
      : [],
    querySelector: () => null,
  };
  const location = { hostname: host, pathname: path };
  const getComputedStyle = () => ({
    display: "block", visibility: "visible", opacity: "1",
  });
  return new Function(
    "document", "getComputedStyle", "location",
    `return (${radar.trim()});`,
  )(document, getComputedStyle, location);
}

// New clips: hash + duration only; the URL never leaves.
{
  const out = runProbe({
    videos: [
      video("https://cdn.example/secret-clip-1.mp4", 8.25),
      video("https://cdn.example/secret-clip-2.mp4", NaN),
      video("", 5),
      video("https://cdn.example/secret-clip-1.mp4", 8.25),
    ],
  });
  const parts = out.split(",");
  assert.equal(parts.length, 12, "radar 4 + video 5 + weekly-reset + usage fields");
  assert.equal(parts[9], "0", "no Usage reset date on a chat page");
  assert.equal(parts[8], "1", "near-bottom flag reported");
  assert.ok(!out.includes("secret-clip"), "no clip URL leaves page");
  assert.ok(!out.includes("cdn.example"), "no clip host leaves page");
  const clips = parts[7].split(";").filter(Boolean);
  assert.equal(clips.length, 2, "dedupe by src, empty src skipped");
  assert.match(clips[0], /^[0-9a-f]{16}:8\.3:0x0:0$/,
    "hash + rounded duration + dims + blob flag");
  assert.match(clips[1], /^[0-9a-f]{16}:-1:0x0:0$/,
    "unknown duration reported as -1, never guessed");
  assert.match(parts[6], /^[0-9a-f]{16}$/, "path hash only");
  ok("probe reports src hash + duration, never the URL");
}

// Huge / infinite duration is unknown, not a giant number.
{
  const out = runProbe({
    videos: [video("a.mp4", 1e12), video("b.mp4", Infinity)],
  });
  const clips = out.split(",")[7].split(";");
  assert.ok(clips.every((c) => c.includes(":-1:")),
    "huge/infinite duration -> unknown");
  ok("huge duration capped to unknown in probe");
}

// Bounded scan: newest 30 videos at most.
{
  const videos = Array.from({ length: 80 }, (_, i) =>
    video(`clip-${i}.mp4`, 5));
  const out = runProbe({ videos });
  const clips = out.split(",")[7].split(";").filter(Boolean);
  assert.equal(clips.length, 30, "video scan bounded to 30");
  ok("video scan bounded (low-end budget)");
}

// Blob clips carry dimensions + blob flag (remount dedupe
// signature in VideoSeenTracker); scrolled-up reports
// near-bottom 0 so history clips are not recorded as new.
{
  const out = runProbe({
    videos: [video("blob:https://muse.ai/xyz", 8, 720, 1280)],
  });
  assert.match(out.split(",")[7],
    /^[0-9a-f]{16}:8:720x1280:1$/, "blob dims + flag");
  assert.ok(!out.includes("xyz"), "blob URL never leaves");
  const up = runProbe({
    videos: [video("a.mp4", 5)], scrolledUp: true,
  });
  assert.equal(up.split(",")[8], "0",
    "scrolled up: near-bottom 0");
  ok("blob signature fields + scrolled-up detection");
}

// Block phrases EN + ID, all three windows.
for (const [text, window] of [
  ["You have reached the video limit for the last hour. " +
   "Try again later.", "1"],
  ["Video limit for the last 24 hours reached.", "24"],
  ["You've hit the video limit for the last 7 days.", "168"],
  ["Kamu mencapai batas video 1 jam. Coba lagi nanti.", "1"],
  ["Batas video 24 jam tercapai.", "24"],
  ["Batas pembuatan video dalam 7 hari terakhir tercapai.",
   "168"],
  // Window BEFORE the limit phrase, past day/week,
  // seminggu/sehari/1 hari terakhir (desktop twin vectors).
  ["In the last 24 hours you have reached the video limit.",
   "24"],
  ["You've exceeded the limit for videos in the past week.",
   "168"],
  ["Video limit reached for the past day.", "24"],
  ["Kamu sudah mencapai batas video seminggu terakhir.",
   "168"],
  ["Batas video sehari terakhir tercapai.", "24"],
  ["Batas video 1 hari terakhir tercapai.", "24"],
  ["Kena batas video dalam seminggu ini.", "168"],
  ["Melebihi batas video dalam 1 jam terakhir.", "1"],
  // Nearest window wins when two windows are mentioned.
  ["Video limit reached for the last hour; " +
   "the last 7 days were fine before that.", "1"],
]) {
  const out = runProbe({ bodyText: text });
  const parts = out.split(",");
  assert.equal(parts[4], window, `block window for: ${text}`);
  assert.match(parts[5], /^\d+-\d+-\d+$/, "per-window counts");
}
ok("block parser EN+ID: last hour/24h/7d, 1/24 jam, 7 hari");

// Repeated block messages are counted (new message = count+1,
// which is how a genuine re-block beats expiry
// suppression in VideoSeenTracker).
{
  const msg = "Video limit reached for the last 24 hours. ";
  const out = runProbe({ bodyText: msg.repeat(3) });
  assert.equal(out.split(",")[4], "24");
  assert.equal(out.split(",")[5], "0-3-0", "counts split per window");
  ok("repeated block messages counted");
}

// Fake / unrelated phrases do not mark a block.
for (const text of [
  "I love video editing, no limit to creativity in 24 hours",
  "The video about limits runs 7 hari of workshops",
  "batas kecepatan internet 24 jam ini lambat, video patah",
  "video limit", // no window named: nothing honest to mark
  "17 hari lagi video rilis, batas pendaftaran dibuka",
  // No reached/exceeded word: quoting the phrase in chat
  // must never mark a block (gate like desktop).
  "Video limit for the last 24 hours is what the app said",
  "batas video 24 jam terakhir itu maksudnya apa ya",
  "my video limit for the past week, lol",
  "124 jam video, batas tercapai katanya",
]) {
  const out = runProbe({ bodyText: text });
  assert.equal(out.split(",")[4], "0",
    `no false block for: ${text}`);
}
ok("fake/unrelated phrases do not mark a block");

// Non-muse hosts (login pages) report no video fields.
{
  const out = runProbe({
    videos: [video("a.mp4", 5)],
    bodyText: "Video limit for the last hour",
    host: "accounts.google.com",
  });
  const parts = out.split(",");
  assert.equal(parts.length, 4,
    "login host: legacy 4-field radar payload only");
  ok("video scan gated to muse.ai hosts");
}

// Low-end: no whole-body innerText anywhere in the probe.
assert.ok(!radar.includes("document.body.innerText"),
  "no whole-body innerText in radar+video probe");
assert.ok(radar.includes("slice(-6000)"),
  "block scan reads only the textContent tail");
assert.ok(radar.includes("vids.length-30"),
  "video scan starts at newest 30");
ok("probe stays cheap: textContent tail, bounded video scan");


// Adversarial 2026-12-31: multi-window counts stay split,
// longest window reported; hidden/composer text never marks;
// scrolled-up viewport clip does not fake near-bottom.
{
  const out = runProbe({ bodyText:
    "reached the video limit for the last hour and " +
    "reached the video limit for the last 7 days" });
  assert.equal(out.split(",")[4], "168", "longest window wins");
  assert.equal(out.split(",")[5], "1-0-1", "per-window counts");
  const phrase =
    "You've reached the video limit for the last 24 hours.";
  const hidden = runProbe({ bodyText: phrase,
    hiddenTexts: [phrase] });
  assert.equal(hidden.split(",")[4], "0",
    "hidden template text never marks");
  const draft = runProbe({ bodyText: `chat ${phrase}`,
    composers: [{ textContent: phrase, value: "" }] });
  assert.equal(draft.split(",")[4], "0",
    "composer draft never marks");
  const up = runProbe({ scrolledUp: true, videos: [{
    currentSrc: "a.mp4", src: "a.mp4", duration: 5,
    videoWidth: 720, videoHeight: 1280, parentElement: null,
    getBoundingClientRect: () => ({ top: 10, bottom: 300 }),
  }] });
  assert.equal(up.split(",")[8], "0",
    "scrollable page scrolled up: viewport clip is history");
  ok("adversarial: per-window, hidden/draft, near-bottom");
}

// ---- native wiring ------------------------------------------
assert.ok(main.includes("handleVideoScan(account, host, parts)"),
  "probe callback routes video fields natively");
assert.ok(main.includes("parts.size != 12"),
  "payload shape validated");
assert.ok(main.includes("parts.size != 10"),
  "old 10-field payload still accepted");
assert.ok(main.includes('host != "muse.ai"'),
  "native re-checks muse.ai host");
assert.ok(main.includes("VideoSeenTracker()"),
  "per-account seen tracker");
assert.ok(main.includes("videoTrackers.remove(account.id)"),
  "delete account forgets tracker (ledger dies with account)");
// No new page-callable bridge for video: the only
// JavascriptInterface additions would show up here.
assert.ok(!/video/i.test(
  main.split("@JavascriptInterface").slice(1)
    .map((s) => s.slice(0, 200)).join(" ")),
  "no page-callable video bridge");
ok("native validation + no page-callable bridge");

// ---- persistence shape --------------------------------------
for (const key of ['"videoLedger"', '"events"', '"tsMs"',
                   '"seconds"', '"source"', '"key"', '"block"',
                   '"windowHours"', '"sinceMs"',
                   '"blockSuppression"',
                   '"count"', '"pathKey"']) {
  assert.ok(storeKt.includes(key), `Store persists ${key}`);
}
assert.ok(storeKt.includes("parseVideoLedger"),
  "strict stored-ledger parse");
assert.ok(storeKt.includes("as? Number"),
  "stored numbers must be JSON numbers, not strings");
assert.ok(ledgerKt.includes("VIDEO_LEDGER_RETENTION_MS"),
  "30d prune in pure logic");
assert.ok(ledgerKt.includes("VIDEO_LEDGER_MAX_EVENTS = 500"),
  "500 event cap");
assert.ok(!ledgerKt.includes("threshold7d"),
  "no threshold field (manual options removed, automatic only)");
assert.ok(!storeKt.includes('out.put("threshold7d"'),
  "legacy threshold7d is never written back");
ok("persisted per account in Store, corrupt-safe, capped");

// ---- sort ----------------------------------------------------
assert.ok(hubKt.includes("VIDEO_LEAST"), "HubSort.VIDEO_LEAST");
assert.ok(
  main.includes('"Video tercatat 7 hari paling sedikit"') &&
  main.includes('"Fewest recorded videos (7d)"'),
  "sort label EN+ID names recorded 7d clips");
assert.ok(main.includes("store.hubSortRaw = hubSort.name"),
  "sort choice persists (parse fallback in AccountHub.kt)");
ok("VIDEO_LEAST sort labelled EN/ID and persisted");

// ---- honest UI copy ------------------------------------------
for (const needle of [
  "🎬 Video 24j ", "7hari ", "🎬 Video 24h ", "tercatat di Deck",
  "recorded in Deck", "BUKAN sisa",
  "NOT remaining quota", "perkiraan buka lagi",
  "est. reopen", "Catatan video", "Video ledger",
  "Belum ada klip tercatat", "No clips recorded",
]) {
  assert.ok(main.includes(needle), `UI copy: ${needle}`);
}
assert.ok(!main.includes("sisa kuota video:") &&
          !main.includes("remaining video quota:"),
  "never presents a remaining-quota number");
ok("hub line + dialog copy honest EN/ID, estimate labelled");

// Tour/whatsnew mention the ledger without new steps.
assert.ok(main.includes("catatan video per akun"),
  "whatsnew copy mentions video ledger");
assert.ok(main.includes("per-account video ledger"),
  "whatsnew copy EN");
ok("tour/whatsnew copy present");

// ---- verifier regressions (C1-C3, I1-I6) -------------------
// C1: expired block auto-clears; badge/sort/dialog share the
// active check, anchored at since with events <= since.
assert.ok(ledgerKt.includes("fun videoBlockActive"),
  "single active-block check");
assert.ok(ledgerKt.includes("blockExpiryMs(events, it) > nowMs"),
  "sanitize drops expired block");
assert.ok(ledgerKt.includes("it.tsMs <= block.sinceMs"),
  "estimate anchors at since, events <= since");
assert.ok(main.includes("videoBlocked = videoBlockActive("),
  "sort uses active block only");
assert.ok(!main.includes("videoLedger.block != null -> danger"),
  "row colour not raw block presence");
assert.ok(main.includes("videoDateTime(estimate)"),
  "hub estimate carries the date, not just the clock");
ok("C1 block expiry: auto-clear, active-only badge/sort");

// C2: baseline never reports history; only count increase;
// expiry suppression persisted in Store.
assert.ok(ledgerKt.includes("prevBlockCounts"),
  "only occurrence increase after baseline marks");
assert.ok(ledgerKt.includes("fun restoreSuppression"),
  "tracker restores persisted suppression");
assert.ok(storeKt.includes('"blockSuppression"'),
  "suppression persisted in Store (survives restart)");
assert.ok(main.includes("tracker.restoreSuppression("),
  "scan syncs persisted suppression");
assert.ok(radar.includes("hit (the|your)"),
  "reached/exceeded gate in probe parser");
ok("C2 false block: gate + baseline + persisted suppression");

// C3: scrolled-up suppression, stricter flood, near-bottom
// only block clear, duration update, blob remount dedupe.
assert.ok(ledgerKt.includes("VIDEO_SCAN_MAX_NEW = 2"),
  "flood cap stricter");
assert.ok(ledgerKt.includes("VIDEO_SCAN_FLOOD_LIMIT"),
  "flood records zero");
assert.ok(ledgerKt.includes("fun updateVideoClipDuration"),
  "duration completes same key without recount");
assert.ok(ledgerKt.includes("blobSignatures"),
  "blob remount dedupe duration+dimensions");
assert.ok(ledgerKt.includes("clearsBlock: Boolean = false"),
  "auto clip clears block only when near bottom");
assert.ok(main.includes("clearsBlock = result.clearsBlock"),
  "native wires near-bottom clear");
ok("C3 clip false record guards");

// I1: parser windows. (Threshold/manual options removed:
// automatic only, regression block below.)
for (const needle of ["seminggu terakhir", "sehari terakhir",
                      "1 hari terakhir", "(7 days|1 week|week)",
                      "(24 hours|1 day|day)"]) {
  assert.ok(radar.includes(needle), `parser window: ${needle}`);
}
assert.ok(ledgerKt.includes("VIDEO_MAX_SECONDS = 3600.0"),
  "duration cap 3600");
ok("I1 parser twin windows");

// I4: video line tap target >= 48dp.
assert.ok(main.includes("minHeight = dp(48)"),
  "video line tap target >= 48dp");
ok("I4 hub video line tap target");

// I6: sleep-all identity recheck + one batch save.
const hubKt2 = hubKt;
assert.ok(hubKt2.includes("fun sleepAllNeedsReconfirm"),
  "sleep-all identity recheck helper");
assert.ok(main.includes("sleepAllNeedsReconfirm(plan, fresh)"),
  "confirm rechecks busy identity");
assert.ok(main.includes("sleepAccountInternal(account, save = false)"),
  "bulk sleep defers per-account commit");
assert.ok(main.includes("if (slept > 0) saveAccounts()"),
  "bulk sleep saves once");
ok("I6 sleep-all identity + batch save");

console.log(`\n${passed} checks passed`);

// Zero-state + large-font: row always visible, wraps fully.
assert.ok(main.includes("holder.video.maxLines = Int.MAX_VALUE") &&
  main.includes("holder.video.ellipsize = null"),
  "Android video line wraps fully at large font, no ellipsize");
ok("Android video line zero-state wrap, no clipping gate");

// ---- automatic only: no manual edit options (2026-12-31) ---
// +1/-1, manual seconds, mark block, reset block/ceiling and
// threshold must not exist in Android UI or ledger logic.
for (const gone of [
  "+1 klip manual", "+1 manual clip",
  "−1 catatan terakhir", "−1 latest record",
  "Detik klip +1", "+1 clip seconds",
  "Atur ambang", "Set threshold",
  "Hapus ambang", "Clear threshold",
  "Ambang peringatan 7 hari", "7-day warning threshold",
  "Tandai 1 jam", "Tandai 24 jam", "Tandai 7 hari",
  "Mark 1 hour", "Mark 24 hours", "Mark 7 days",
  "Reset tanda ke-block", "Reset blocked badge",
  "Reset plafon teramati", "Reset observed ceilings",
  "manualSecondsInput", "thresholdInput",
  "addManualVideoClip", "removeLatestVideoClip",
  "setVideoThreshold", "videoThresholdExceeded",
  "clearVideoBlock", "clearObservedCeilings",
  "koreksi manual", "manual corrections",
  "your own warning threshold",
]) {
  assert.ok(!main.includes(gone),
    `manual option gone from Android UI: ${gone}`);
  assert.ok(!ledgerKt.includes(gone),
    `manual option gone from Android ledger: ${gone}`);
}
ok("automatic only: manual video options absent (Android)");

// Video row always visible incl. zero, wraps at large font /
// 320dp: full-width line under name/status, no single-line
// ellipsize, height grows (WRAP_CONTENT), tap target >= 48dp.
assert.ok(main.includes("holder.video.visibility = View.VISIBLE"),
  "video row always visible, zero included");
assert.ok(main.includes('"🎬 Video 24h 0 · 7d 0"'),
  "zero state line present");
assert.ok(main.includes("holder.video.isSingleLine = false"),
  "video row not single-line (wraps at large font)");
const videoLabel = main.slice(
  main.indexOf("val video = label("),
  main.indexOf("val video = label(") + 900);
assert.ok(videoLabel.includes("MATCH_PARENT") &&
  videoLabel.includes("WRAP_CONTENT") &&
  videoLabel.includes("minHeight = dp(48)"),
  "video row full width (320dp) + wrap height + 48dp target");
ok("video row always visible + wraps large font/320dp");
