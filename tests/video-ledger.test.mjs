// Video ledger (desktop): honest local clip counts, never a
// remaining-quota claim. Pure logic from src/video-ledger.ts,
// the radar probe executed in a VM (baseline seeding for clips
// AND block phrases, new-clip signal, scroll guard, blob
// remount dedupe, nonce), plus wiring proof.
// VIDEO_BLOCK_VECTORS is the shared vector set: the TS parser,
// the page probe, and the Android twin must all agree on it.
// Run: node tests/video-ledger.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  accountRowHeightPx,
  compareVideoLeastUsed,
  ledgerSummary,
  parseVideoBlockText,
  VIDEO_BLOCK_VECTORS,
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
const NONCE = "123e4567-e89b-12d3-a456-426614174000";

// --- counts: 24h / 7d windows, seconds only from known durations ---
let s = ledgerSummary(
  { events: [ev(1, 10), ev(23, 5), ev(25, 7), ev(24 * 7 - 1), ev(24 * 8, 99)] },
  NOW,
);
assert.equal(s.count24, 2);
assert.equal(s.count7, 4);
assert.equal(s.seconds7, 22);
assert.equal(s.blocked, false);
// Escaped bug 2026-12-31: an empty ledger hid the tracker, so
// the owner could not find the feature at all. The summary
// must not carry a visibility gate; zero is a real state.
assert.equal("hasAny" in s, false);
assert.equal(ledgerSummary(undefined, NOW).count7, 0);
assert.equal(ledgerSummary({ events: [] }, NOW).count24, 0);
// No known duration = unknown seconds, never a fake 0s.
assert.equal(ledgerSummary({ events: [ev(1), ev(2)] }, NOW).seconds7, null);
// Duration cap aligned with Android: >3600s is not trusted.
assert.equal(
  ledgerSummary({ events: [ev(1, 3601), ev(2, 3600)] }, NOW).seconds7,
  3600,
);
// Future/clock-skew events never count.
s = ledgerSummary({ events: [{ ts: NOW + 9999, seconds: 5, source: "auto" }] }, NOW);
assert.equal(s.count7, 0);
ok("24h/7d counts + seconds (null unknown, 3600 cap), zero visible, future ignored");

// --- C1 block expiry: estimate anchored at `since`, events
// after `since` never extend it ---
s = ledgerSummary(
  {
    events: [ev(20, 5), ev(2, 5)],
    block: { windowHours: 24, since: NOW - H },
  },
  NOW,
);
assert.equal(s.blocked, true);
assert.equal(s.blockUntil, NOW - 20 * H + 24 * H);
// A clip recorded after the block sighting (incl. a historical
// manual event) must not move the anchor.
s = ledgerSummary(
  {
    events: [ev(20, 5), { ts: NOW - 60, source: "manual" }],
    block: { windowHours: 24, since: NOW - H },
  },
  NOW,
);
assert.equal(s.blockUntil, NOW - 20 * H + 24 * H);
// Only a post-since clip in the window: no anchor, so the
// estimate is unknown — never invented from that clip or
// from `since` itself.
s = ledgerSummary(
  {
    events: [ev(30, 5), { ts: NOW - H, source: "manual" }],
    block: { windowHours: 24, since: NOW - 2 * H },
  },
  NOW,
);
assert.equal(s.blockUntil, null, "no-clip estimate is unknown");
assert.equal(s.blocked, true, "still blocked inside since+window");
// No anchor and since+window passed: expired, row hides.
s = ledgerSummary(
  { events: [], block: { windowHours: 24, since: NOW - 25 * H } },
  NOW,
);
assert.equal(s.blocked, false, "expired block is not active; zero row still shows");
// Estimate already passed: expired even though the marker is
// still stored; the zero Video row still shows.
s = ledgerSummary(
  { events: [ev(30, 5)], block: { windowHours: 24, since: NOW - 25 * H } },
  NOW,
);
assert.equal(s.blocked, false);
// Anchor event older than since-window does not count either.
s = ledgerSummary(
  { events: [ev(50, 5)], block: { windowHours: 24, since: NOW - H } },
  NOW,
);
assert.equal(s.blockUntil, null);
assert.equal(s.blocked, true);
ok("C1 block expiry: since-anchored estimate, later clip never extends, expired inactive");

// --- automatic-only both platforms: no threshold in the summary,
// a legacy stored threshold is ignored, historical manual
// events still count until they age out ---
{
  const legacy = ledgerSummary(
    { events: [ev(1), ev(2, 9, "manual")], threshold7d: 1 }, NOW);
  assert.equal(legacy.count7, 2, "historical manual event counts");
  assert.equal("thresholdHit" in legacy, false);
  assert.equal("threshold7d" in legacy, false);
}
ok("desktop auto-only summary: legacy threshold ignored, historical manual counts");

// --- sort: unblocked first, then 7d count asc; expired block
// does not sink the account ---
const mk = (n, blocked) => ({
  events: Array.from({ length: n }, (_, i) => ev(i + 1)),
  ...(blocked ? { block: { windowHours: 24, since: NOW - 60 } } : {}),
});
const order = [mk(1, true), mk(5), mk(0), mk(2)]
  .sort((a, b) => compareVideoLeastUsed(a, b, NOW))
  .map((l) => ledgerSummary(l, NOW).count7);
assert.deepEqual(order, [0, 2, 5, 1]);
ok("least-used sort: blocked last, 7d ascending");

// --- next-free + observed ceiling + latest-until ---
s = ledgerSummary(
  {
    events: [ev(20, 5), ev(2, 7), ev(100, 3)],
    block: { windowHours: 24, since: NOW - H },
  },
  NOW,
);
assert.equal(s.nextFree24, NOW - 20 * H + 24 * H);
assert.equal(s.nextFree7, NOW - 100 * H + 168 * H);
assert.equal(s.blockLatestUntil, NOW - H + 24 * H);
assert.equal(s.blockClipsAtBlock, 2, "clips inside window at sighting");
assert.equal(s.blockSecondsAtBlock, 12);
s = ledgerSummary({ events: [] }, NOW);
assert.equal(s.nextFree24, null);
assert.equal(s.blockClipsAtBlock, null);
ok("next-free, observed ceiling, latest-until (no invented quota)");

// --- I1 block phrase parser: shared vectors, nearest window ---
for (const [text, want] of VIDEO_BLOCK_VECTORS) {
  assert.equal(parseVideoBlockText(text), want, text);
}
ok(`block parser shared vectors (${VIDEO_BLOCK_VECTORS.length}, EN/ID, nearest window)`);

// --- radar probe in a VM ---
const radar = read("src-tauri/src/radar.rs");
const scriptMatch = radar.match(/r#"([\s\S]*?)"#;/);
assert.ok(scriptMatch, "radar init script not found");
const probeScript = scriptMatch[1].replaceAll("__VIDEO_NONCE__", NONCE);
assert.ok(!probeScript.includes("__VIDEO_NONCE__"), "nonce placeholder replaced");

function runProbe() {
  const assigns = [];
  const timers = [];
  let intervalFn = null;
  let observerFn = null;
  const state = {
    videos: [], bodyText: "", dialogs: [], composers: [],
    href: "https://muse.ai/chat/1",
  };
  const sandbox = {
    console,
    location: {
      hostname: "127.0.0.1",
      protocol: "http:",
      get href() { return state.href; },
      get pathname() { return new URL(state.href).pathname; },
      assign: (url) => assigns.push(url),
    },
    document: {
      readyState: "complete",
      hidden: false,
      documentElement: { scrollHeight: 100, clientHeight: 100, scrollTop: 0 },
      body: { get innerText() { return state.bodyText; } },
      querySelectorAll: (sel) => {
        if (sel === "video") return state.videos;
        if (sel.includes("dialog") || sel.includes("alert")) return state.dialogs;
        if (sel.includes("textarea") || sel.includes("contenteditable")) return state.composers;
        return [];
      },
    },
    MutationObserver: class {
      constructor(fn) { observerFn = fn; }
      observe() {}
    },
    getComputedStyle: () => ({
      display: "block", visibility: "visible", opacity: "1",
      overflowY: "auto",
    }),
    setInterval: (fn) => { intervalFn = fn; return 1; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    Date,
  };
  sandbox.window = sandbox;
  sandbox.window.top = sandbox;
  sandbox.window.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(probeScript, sandbox);
  const video = (src, duration, w = 1280, h = 720, parent = null) => ({
    nodeName: "VIDEO", currentSrc: src, src, duration,
    videoWidth: w, videoHeight: h, parentElement: parent,
    isConnected: true, querySelectorAll: () => [],
  });
  const addNode = (node) => observerFn([{ addedNodes: [node] }]);
  const textNode = (text) => ({
    nodeName: "DIV", textContent: text, querySelectorAll: () => [],
  });
  const flushTimers = () => {
    let guard = 0;
    while (timers.length && guard++ < 50) timers.shift().fn();
  };
  const clips = () => assigns.filter((a) => a.includes("video-clip"));
  const blocks = () => assigns.filter((a) => a.includes("video-block"));
  return {
    assigns, state, video, addNode, textNode, flushTimers, clips, blocks,
    tick: () => intervalFn(),
    settle: () => { intervalFn(); intervalFn(); intervalFn(); },
  };
}

{
  const p = runProbe();
  // History present at first scan: baseline, never counted.
  p.state.videos = [p.video("https://x/old.mp4", 10)];
  // Partial history render: a second old clip surfaces on
  // the next scan — settle seeding must not count it
  // (escaped false generation 2027-01-01).
  p.tick();
  p.state.videos.push(p.video("https://x/old2.mp4", 5));
  p.tick(); p.tick();
  assert.deepEqual(p.clips(), []);
  // A genuinely new clip appears: recorded with duration, once,
  // carrying the per-webview nonce.
  const clip = p.video("https://x/new.mp4", 12.4);
  p.state.videos.push(clip);
  p.addNode(clip);
  p.tick();
  assert.deepEqual(p.clips(), [`/__muse-deck-agent/video-clip-12-${NONCE}`]);
  p.tick(); p.tick();
  assert.equal(p.clips().length, 1, "duplicate scans do not re-record");
  // C3: same src, duration metadata updates later — keyed by
  // src only, never a second count.
  clip.duration = 13.1;
  p.tick();
  assert.equal(p.clips().length, 1, "duration update on same src does not recount");
  // Chat switch: that chat's old videos are baseline, not new.
  p.state.href = "https://muse.ai/chat/2";
  p.state.videos = [p.video("https://x/other.mp4", 8)];
  p.settle();
  assert.equal(p.clips().length, 1);
  // Huge/non-finite duration: recorded without seconds.
  const weird = p.video("https://x/weird.mp4", Infinity);
  p.state.videos.push(weird);
  p.addNode(weird);
  p.tick();
  assert.ok(p.clips().includes(`/__muse-deck-agent/video-clip-n-${NONCE}`), p.assigns.join());
  // Duration over the 3600 cap: no seconds claimed.
  const long = p.video("https://x/long.mp4", 7200);
  p.state.videos.push(long);
  p.addNode(long);
  p.tick();
  assert.equal(p.clips().at(-1), `/__muse-deck-agent/video-clip-n-${NONCE}`);
  ok("probe: baseline, new clip once w/ nonce, src-only key, chat reseed, duration cap");
}
{
  // C2: block phrase already in history at first scan, after a
  // chat switch, and on reload (fresh probe) never reports.
  // Only a NEW occurrence (count increase) or a dialog/alert
  // appearing after baseline reports.
  const phrase = "You've reached the video limit for the last 24 hours.";
  const p = runProbe();
  p.state.bodyText = `old chat ${phrase}`;
  p.settle();
  assert.deepEqual(p.blocks(), [], "history phrase at first scan is baseline");
  // A second occurrence appears after baseline: report w/ count.
  p.addNode(p.textNode(phrase));
  p.state.bodyText = `old chat ${phrase} again ${phrase}`;
  p.tick();
  assert.match(p.blocks()[0], new RegExp(`video-block-24-2-[0-9a-f]{1,8}-${NONCE}$`));
  assert.equal(p.blocks().length, 1);
  p.tick();
  assert.equal(p.blocks().length, 1, "same count does not re-report");
  // Chat switch: phrase in the other chat's history is baseline.
  p.state.href = "https://muse.ai/chat/2";
  p.state.bodyText = `history ${phrase}`;
  p.settle();
  assert.equal(p.blocks().length, 1, "chat-switch history does not report");
  // Dialog appearing after baseline reports even at same total.
  p.state.bodyText = "history";
  p.tick();
  p.state.dialogs = [{ innerText: phrase }];
  p.addNode(p.textNode(phrase));
  p.tick();
  assert.equal(p.blocks().length, 2, "new dialog after baseline reports");
  assert.match(p.blocks()[1], /video-block-24-1-/);
  ok("C2 probe: baseline phrase silent, count increase + new dialog report");
}
{
  // Quoted phrase without a reached/exceeded word in body text
  // never blocks; the ID real phrasing does (after baseline).
  const p = runProbe();
  p.settle();
  p.addNode(p.textNode("my video from the last 24 hours is great"));
  p.state.bodyText = "my video from the last 24 hours is great";
  p.tick();
  assert.deepEqual(p.blocks(), []);
  p.addNode(p.textNode("batas video 24 jam terakhir tercapai"));
  p.state.bodyText = "Kamu mencapai batas video untuk 24 jam terakhir.";
  p.tick(); p.tick();
  assert.match(p.blocks()[0], new RegExp(`video-block-24-1-[0-9a-f]{1,8}-${NONCE}$`));
  assert.equal(p.blocks().length, 1);
  ok("probe: quote gate + ID block after baseline");
}
{
  // Every shared vector through the probe dialog path (dialog
  // appearing after an empty baseline).
  for (const [text, want] of VIDEO_BLOCK_VECTORS) {
    const p = runProbe();
    p.settle();
    p.state.dialogs = [{ innerText: text }];
    p.addNode(p.textNode(text));
    p.tick();
    if (want === null) {
      assert.deepEqual(p.blocks(), [], text);
    } else {
      assert.equal(p.blocks().length, 1, text);
      assert.ok(p.blocks()[0].includes(`video-block-${want}-`), text);
    }
  }
  ok("probe parser agrees with every shared vector");
}
{
  // C3 scroll guard: a clip lazy-loaded while scrolled up is
  // history — seeded, not recorded. Near the bottom it records.
  const p = runProbe();
  p.settle();
  const scroller = {
    scrollHeight: 5000, clientHeight: 600, scrollTop: 0,
    parentElement: null,
  };
  const history = p.video("https://x/history.mp4", 9, 1280, 720, scroller);
  p.state.videos = [history];
  p.addNode(history);
  p.tick();
  assert.deepEqual(p.clips(), [], "scrolled-up lazy history is seeded only");
  scroller.scrollTop = 4400; // at bottom now
  const fresh = p.video("https://x/fresh.mp4", 9, 1280, 720, scroller);
  p.state.videos.push(fresh);
  p.addNode(fresh);
  p.tick();
  assert.equal(p.clips().length, 1, "near-bottom new clip records");
  ok("C3 probe: scrolled-up seeds only, near-bottom records");
}
{
  // C3 blob remount: same duration+dimensions, new blob src,
  // old element gone = remount, not a new clip. A second clip
  // with the same fingerprint while the first is still on the
  // page IS a new clip.
  const p = runProbe();
  p.settle();
  const a = p.video("blob:https://muse.ai/aaa", 10, 1280, 720);
  p.state.videos = [a];
  p.addNode(a);
  p.tick();
  assert.equal(p.clips().length, 1);
  const b = p.video("blob:https://muse.ai/bbb", 10, 1280, 720);
  p.state.videos = [a, b];
  p.addNode(b);
  p.tick();
  assert.equal(p.clips().length, 2, "same fingerprint beside the original is new");
  const c = p.video("blob:https://muse.ai/ccc", 10, 1280, 720);
  p.state.videos = [c]; // both originals unmounted (rerender)
  p.addNode(c);
  p.tick();
  assert.equal(p.clips().length, 2, "blob remount after unmount dedupes");
  ok("C3 probe: blob remount dedupe by duration+dimensions");
}
{
  // I8: ready clips drain on a fast timer (not one per 2s
  // scan) and the queue survives a chat switch.
  const p = runProbe();
  p.settle();
  const a = p.video("https://x/a.mp4", 5);
  const b = p.video("https://x/b.mp4", 6);
  p.state.videos = [a, b];
  p.addNode(a); p.addNode(b);
  p.tick();
  assert.equal(p.clips().length, 1, "one signal per navigation");
  p.state.href = "https://muse.ai/chat/2";
  p.state.videos = [];
  p.flushTimers();
  assert.equal(p.clips().length, 2, "queue drains fast and survives chat switch");
  ok("I8 probe: readyClips drain timer + survive chat switch");
}


{
  // Adversarial round 2026-12-31: newest videos, not oldest.
  const p = runProbe();
  p.state.videos = Array.from({ length: 150 }, (_, i) =>
    p.video(`https://x/old-${i}.mp4`, 5));
  p.settle();
  p.state.videos.push(p.video("https://x/brand-new.mp4", 9));
  p.tick(); p.flushTimers();
  assert.equal(p.clips().length, 1, "clip past the first 100 still records");
  // Query/hash churn on the same chat must not reseed.
  p.state.href = "https://muse.ai/chat/1?ref=x#frag";
  p.state.videos.push(p.video("https://x/after-hash.mp4", 7));
  p.tick(); p.flushTimers();
  assert.equal(p.clips().length, 2, "query/hash change is not a chat switch");
  ok("adversarial: newest-100 scan + pathname baseline key");
}
{
  // Flood of fresh clips = history render: record zero.
  // A small burst caps at 2 per scan, rest seeded.
  const p = runProbe();
  p.settle();
  p.state.videos = Array.from({ length: 6 }, (_, i) =>
    p.video(`https://x/flood-${i}.mp4`, 5 + i));
  p.tick(); p.flushTimers();
  assert.deepEqual(p.clips(), [], "flood records zero");
  p.state.videos.push(
    p.video("https://x/burst-1.mp4", 5),
    p.video("https://x/burst-2.mp4", 6),
    p.video("https://x/burst-3.mp4", 7));
  p.tick(); p.flushTimers();
  assert.equal(p.clips().length, 2, "burst caps at 2 per scan");
  p.tick(); p.flushTimers();
  assert.equal(p.clips().length, 2, "capped remainder seeded, not later");
  ok("adversarial: desktop flood guard + per-scan cap");
}
{
  // Remount dedupe needs real dimensions; signed-URL rotation
  // of the same clip (old src gone) dedupes like blob.
  const p = runProbe();
  p.settle();
  const a = p.video("blob:https://muse.ai/a", 10, 0, 0);
  p.state.videos = [a]; p.addNode(a); p.tick();
  const b = p.video("blob:https://muse.ai/b", 10, 0, 0);
  p.state.videos = [b]; p.addNode(b); p.tick(); p.flushTimers();
  assert.equal(p.clips().length, 2, "0x0 fingerprint never dedupes");
  const c = p.video("https://cdn/x.mp4?sig=1", 8, 720, 1280);
  p.state.videos = [b, c]; p.addNode(c); p.tick(); p.flushTimers();
  assert.equal(p.clips().length, 3);
  const d = p.video("https://cdn/x.mp4?sig=2", 8, 720, 1280);
  p.state.videos = [b, d]; p.addNode(d); p.tick(); p.flushTimers();
  assert.equal(p.clips().length, 3, "signed-URL rotation dedupes");
  ok("adversarial: fingerprint dims + signed-URL remount");
}
{
  // Composer draft quoting the block phrase never marks;
  // two windows in one scan report the longest once.
  const phrase = "You've reached the video limit for the last 24 hours.";
  const p = runProbe();
  p.settle();
  p.state.composers = [{ innerText: phrase, value: "" }];
  p.state.bodyText = `chat ${phrase}`;
  p.addNode(p.textNode(phrase));
  p.tick();
  assert.deepEqual(p.blocks(), [], "composer draft is not a block");
  p.state.composers = [];
  p.state.bodyText =
    "reached the video limit for the last hour and " +
    "reached the video limit for the last 7 days";
  p.addNode(p.textNode("video limit"));
  p.tick(); p.tick();
  assert.equal(p.blocks().length, 1, "multi-window reports once");
  assert.match(p.blocks()[0], /video-block-168-/, "longest window wins");
  // Vanish + return of the same phrase: high-water, no re-mark.
  p.state.bodyText = "chat";
  p.tick();
  p.state.bodyText =
    "reached the video limit for the last hour and " +
    "reached the video limit for the last 7 days";
  p.addNode(p.textNode("video limit"));
  p.tick();
  assert.equal(p.blocks().length, 1, "vanish-return never re-marks");
  ok("adversarial: composer exclusion + multi-window longest");
}

// --- wiring: persistence, commands, UI, honest copy ---
const lib = read("src-tauri/src/lib.rs");
const store = read("src-tauri/src/store.rs");
const backup = read("src-tauri/src/backup.rs");
const ledgerRs = read("src-tauri/src/video_ledger.rs");
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");
const index = read("index.html");
const whatsnew = read("src/whatsnew.ts");
assert.match(store, /video_ledgers/);
assert.match(lib, /mod video_ledger;/);
for (const cmd of [
  "video_ledger_adjust", "video_ledger_set_threshold",
  "video_ledger_reset_block", "video_ledger_mark_block",
  "video_ledger_reset_ceilings",
]) {
  assert.ok(!lib.includes(cmd), `desktop manual command gone: ${cmd}`);
}
assert.match(lib, /sanitize_video_ledgers/);
assert.match(backup, /sanitize_video_ledgers/);
// I7: snapshot carries summary + recent only, never full ledger.
assert.match(lib, /video_summary/);
assert.doesNotMatch(lib, /video_ledger: store/);
assert.match(main, /videoSummary/);
assert.match(main, /showVideoLedger/);
assert.match(index, /value="video"/);
// C4: nonce bound per webview + native rate limit + locked gate.
assert.match(lib, /video_nonces/);
assert.match(ledgerRs, /VideoSignalLimiter/);
assert.match(lib, /allow_clip|allow_block/);
// I2: sort persists.
assert.match(main, /muse-deck\.accountSort/);
// I5: what's-new version distinct from the shipped 0.5.5.
assert.match(whatsnew, /WHATS_NEW_VERSION = "0\.5\.6"/);
for (const key of [
  "sortVideo", "videoLedgerTitle", "videoRecordedNote", "videoBlockedUntil",
  "videoBlockedUnknown", "videoCeiling", "videoWeeklyReset",
  "videoEmpty", "videoClose", "videoRowCounts",
]) {
  const at = i18n.indexOf(`  ${key}:`);
  assert.ok(at >= 0, `i18n ${key}`);
  const entry = i18n.slice(at, at + 900);
  assert.match(entry, /en: "/, `${key} EN`);
  assert.match(entry, /id: "/, `${key} ID`);
}
// I2 ID row labels.
assert.match(i18n, /24j \{n24\} · 7hari \{n7\}/);
assert.match(i18n, /not remaining quota/);
assert.match(i18n, /bukan sisa kuota/);
assert.ok(!/sisa kuota video|remaining video quota/i.test(
  main.replace(/not remaining quota|bukan sisa kuota/g, ""),
), "no remaining-quota claim");
// C3 copy qualifies auto-record limits (near bottom / awake).
assert.match(i18n, /near the bottom/);
assert.match(i18n, /dekat bagian bawah/);
ok("wiring + EN/ID honest, qualified copy");

{
  // Escaped UI bug 2026-12-31 (owner screenshot): every
  // account had zero recorded clips, so no tracker existed
  // anywhere in the list. It must always render, on its own
  // full-width line under name/usage: sharing the ~81px
  // usage column ellipsized the counts, and the A-Z rail
  // (many accounts) shrinks that column further.
  const css = read("src/styles.css");
  assert.doesNotMatch(main, /hasAny|has_any/);
  assert.doesNotMatch(read("src/video-ledger.ts"), /hasAny/);
  assert.doesNotMatch(ledgerRs, /has_any/);
  assert.match(main, /function videoRowLine\(account: Account\): \{[^}]+\} \{/);
  assert.doesNotMatch(main, /video \? `<button[^`]*data-action="video"/);
  assert.match(main, /<button type="button" class="video-line/);
  assert.match(main, /accountRowHeightPx\(videoRowLine\(row\.account\)\.text, root\)/);
  assert.match(css, /height: max\(58px, 3\.625rem\)/);
  assert.match(css, /\.account-list li\.account-row \{[^}]*display: grid;/s);
  assert.match(css, /\.video-line \{[^}]*grid-column: 1 \/ -1;/s);
  assert.match(css, /\.video-line \{[^}]*white-space: normal;/s);
  assert.doesNotMatch(css, /\.video-line \{[^}]*text-overflow: ellipsis;/s);
  // Tour/whats-new point at the tracker itself, not usage.
  assert.match(main, /target: "\.video-line", fallbackTarget: "#add-account", titleKey: "whatsNewVideoTitle"/);
  assert.match(i18n, /videoRowCounts: \{ en: "🎬 Video 24h \{n24\} · 7d \{n7\}", id: "🎬 Video 24j \{n24\} · 7hari \{n7\}" \}/);
  // Android twin: always-visible, own full-width line too.
  const androidMain = read(
    "android/app/src/main/java/com/musedeck/app/MainActivity.kt");
  const androidLedger = read(
    "android/app/src/main/java/com/musedeck/app/VideoLedger.kt");
  assert.doesNotMatch(androidLedger, /fun videoLedgerVisible/);
  assert.doesNotMatch(androidMain, /videoLedgerVisible/);
  assert.match(androidMain, /private fun videoLedgerLine\(account: Account\): String \{/);
  assert.match(androidMain, /holder\.video\.visibility = View\.VISIBLE/);
  assert.match(androidMain, /"🎬 Video 24j /);
  assert.match(androidMain, /"🎬 Video 24h /);
  ok("visibility: zero-state tracker always renders full-width (desktop+Android)");
}
{
  // Narrow sidebar + large font + many accounts (A-Z rail):
  // row height grows with the wrapped Video text instead of
  // clipping it inside a fixed virtual row.
  const zero = "🎬 Video 24j 0 · 7hari 0";
  const blocked =
    "🎬 Video 24j 500 · 7hari 500 · ⛔ ke-block ~31 Des 23.59";
  assert.equal(accountRowHeightPx(zero, 16), 58);
  assert.ok(accountRowHeightPx(blocked, 16) > 58,
    "blocked text gets wrapped lines, not clipping");
  assert.ok(accountRowHeightPx(zero, 24) > accountRowHeightPx(zero, 16));
  assert.ok(accountRowHeightPx(zero, 32) > accountRowHeightPx(zero, 24));
  assert.ok(accountRowHeightPx(blocked, 32) >
    accountRowHeightPx(blocked, 24));
  assert.match(main, /orgRowOffsets/);
  assert.doesNotMatch(main, /index \* rowHeightPx\(\)/);
  ok("geometry: variable row height for narrow/large-font/blocked");
}


{
  // Regression (owner order 2026-12-31): desktop video quota
  // editing is gone entirely — tracker automatic only, like
  // muse2api. No +1/-1, manual seconds, manual mark/reset
  // block, ceiling reset, or threshold, in UI, copy, TS
  // helpers, or Tauri commands.
  const ledgerTs = read("src/video-ledger.ts");
  const css = read("src/styles.css");
  const modal = main.slice(
    main.indexOf("function videoLedgerBodyHtml"),
    main.indexOf("function buildAccountRow"),
  );
  assert.ok(modal.length > 0, "video modal found");
  assert.doesNotMatch(modal, /<button|<input|data-video=/,
    "desktop video dialog is read-only: no buttons, no inputs");
  for (const needle of [
    "videoAddClip", "videoRemoveClip", "videoManualSeconds",
    "videoThreshold", "videoMarkBlock", "videoMark1h",
    "videoMark24h", "videoMark7d", "videoResetBlock",
    "videoResetCeilings", "video-manual-seconds",
    "video-threshold", "wireVideoLedger",
    "video_ledger_adjust", "video_ledger_set_threshold",
    "video_ledger_mark_block", "video_ledger_reset_block",
    "video_ledger_reset_ceilings", "parseManualSecondsInput",
    "parseThresholdInput", "thresholdHit", "threshold7d",
  ]) {
    assert.ok(!main.includes(needle), `main.ts manual gone: ${needle}`);
    assert.ok(!i18n.includes(needle), `i18n manual gone: ${needle}`);
    assert.ok(!lib.includes(needle), `lib.rs manual gone: ${needle}`);
  }
  for (const needle of [
    "parseManualSecondsInput", "parseThresholdInput",
    "MAX_THRESHOLD_7D", "thresholdHit", "threshold7d",
  ]) {
    assert.ok(!ledgerTs.includes(needle),
      `video-ledger.ts manual gone: ${needle}`);
  }
  for (const needle of [
    "+1 clip", "−1 (remove newest)", "Save threshold",
    "Reset block marker", "Reset observed ceilings",
    "Mark blocked", "correct with +1",
    "+1 klip", "Simpan ambang", "Reset tanda block",
    "Reset plafon teramati", "Tandai ke-block",
    "koreksi dengan +1", "pakai +1",
  ]) {
    assert.ok(!i18n.includes(needle), `desktop copy gone: ${needle}`);
  }
  assert.ok(!css.includes(".video-ledger-actions"),
    "dead manual-actions CSS gone");
  // The automatic tracker itself stays: counts, ceilings,
  // weekly token reset, recent clips, honest note.
  for (const needle of [
    "videoCountsText(sum)", "videoCeiling", "videoWeeklyReset",
    "videoRecent", "videoRecordedNote", "videoEmpty",
  ]) {
    assert.ok(modal.includes(needle), `auto tracker stays: ${needle}`);
  }
  // And the Video line is ALWAYS visible, never clipped:
  // unconditional full-width row button (zero counts too),
  // wrapping text, per-row height that grows with font/block.
  assert.match(main,
    /<button type="button" class="video-line\$\{video\.warn \? " video-warn" : ""\}" data-action="video"/);
  assert.doesNotMatch(main, /video \? `<button[^`]*data-action="video"/);
  assert.match(main, /count1: 0, count24: 0, count7: 0/);
  assert.match(i18n, /videoRowCounts: \{ en: "🎬 Video 24h \{n24\} · 7d \{n7\}"/);
  assert.match(css, /\.video-line \{[^}]*grid-column: 1 \/ -1;/s);
  assert.match(css, /\.video-line \{[^}]*white-space: normal;/s);
  assert.match(css, /\.video-line \{[^}]*overflow-wrap: anywhere;/s);
  assert.doesNotMatch(css, /\.video-line \{[^}]*text-overflow: ellipsis;/s);
  assert.equal(accountRowHeightPx("🎬 Video 24j 0 · 7hari 0", 16), 58);
  assert.ok(accountRowHeightPx(
    "🎬 Video 24j 500 · 7hari 500 · ⛔ ke-block ~31 Des 23.59", 16) > 58);
  assert.ok(accountRowHeightPx("🎬 Video 24j 0 · 7hari 0", 32) > 58,
    "large font grows the row instead of clipping the Video line");
  assert.equal(ledgerSummary(undefined, NOW).count24, 0,
    "zero state is a real, rendered state");
  ok("regression: desktop manual video editing gone, Video line always visible unclipped");
}

console.log(`\nALL ${passed} CHECKS PASSED`);
