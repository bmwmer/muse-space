// Freeze regression: auto-approve scan cost + scheduling.
// A rotation between agent slots froze the app: every awake
// account page walked up to 600 buttons every 1.5s, paying
// getComputedStyle/innerText/querySelectorAll repeatedly for
// the same elements (combined roots, shared ancestors,
// transcript buttons that can never be cards), the radar read
// whole-body innerText every 2s, and each switch paid a full
// snapshot emit + fsync'd state write. These checks pin the
// non-blocking behaviour AND that approve decisions are
// unchanged (finder adversarial cases).
// Run: node tests/auto-approve-perf.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const rust = read("src-tauri/src/autoapprove.rs");
const lib = read("src-tauri/src/lib.rs");
const radar = read("src-tauri/src/radar.rs");
const kotlin = read("android/app/src/main/java/com/musedeck/app/AutoApprove.kt");
const mainActivity = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const core = rust.split('const PAGE_CORE: &str = r#"')[1].split('"#;')[0];

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Counting DOM (same shape as auto-approve-finder.test.mjs).
let C;
class El {
  constructor(tag, text = "", attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.ownText = text;
    this.attrs = attrs;
    this.children = [];
    this.parentElement = null;
    this.disabled = !!attrs.disabled;
  }
  add(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  get innerText() {
    C.innerText++;
    return [this.ownText, ...this.children.map((c) => c.innerText)]
      .filter(Boolean)
      .join(" ");
  }
  get textContent() {
    return [this.ownText, ...this.children.map((c) => c.textContent)]
      .filter(Boolean)
      .join(" ");
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  getClientRects() {
    C.rects++;
    return this.attrs.hidden ? [] : [{}];
  }
  getBoundingClientRect() {
    C.bcr++;
    return { width: 80, height: 32 };
  }
  matches(selector) {
    return (
      selector === '[data-testid="hatch-inline-approval-card"]' &&
      this.attrs["data-testid"] === "hatch-inline-approval-card"
    );
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (selector === '[role="log"]' && node.attrs.role === "log") return node;
      if (selector.includes("hatch-inline") && node.matches(selector)) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    C.qsa++;
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        C.qsaNodes++;
        if (selector.includes("button") && child.tagName === "BUTTON") {
          out.push(child);
        }
        if (selector.includes("hatch-inline-approval-card") &&
            child.matches(selector)) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}
const btn = (text, attrs) => new El("button", text, attrs);
const marked = { "data-testid": "hatch-inline-approval-card" };
const card = (text, buttons, attrs = {}) => {
  const el = new El("div", text, attrs);
  for (const b of buttons) el.add(b);
  return el;
};

function runFinder(body) {
  C = { innerText: 0, rects: 0, bcr: 0, qsa: 0, qsaNodes: 0, gcs: 0 };
  const document = {
    body,
    documentElement: body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const sandbox = {
    document,
    location: { pathname: "/chat/abc" },
    getComputedStyle: (el) => {
      C.gcs++;
      return {
        display: el.attrs?.display ?? "block",
        visibility: el.attrs?.visibility ?? "visible",
        opacity: el.attrs?.opacity ?? "1",
      };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${core}\nthis.__find = findCards;`, sandbox);
  const cards = sandbox.__find();
  return { cards, counts: { ...C }, findAgain: () => sandbox.__find() };
}

// 1. Heavy transcript + one marked card: transcript buttons
// (Share/Edit are action labels!) must cost no label/layout
// reads and no ancestor walks. Before: innerText 1256,
// getComputedStyle 1253, querySelectorAll nodes 158631.
{
  const body = new El("body");
  const log = body.add(new El("div", "", { role: "log" }));
  for (let i = 0; i < 125; i++) {
    const m = log.add(new El("div", `message text here number ${i}`));
    for (const t of ["Copy", "Retry", "Share", "Edit"]) m.add(btn(t));
  }
  const send = btn("Send");
  log.add(card("Send email via Gmail?", [send, btn("Don't send")], marked));
  const { cards, counts } = runFinder(body);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].allowBtn, send);
  assert.ok(counts.innerText <= 10, `innerText ${counts.innerText}`);
  // Ancestor visibility (opacity/clipping) adds one memoized
  // style read per unique ancestor: still O(1), not per button.
  assert.ok(counts.gcs <= 6, `getComputedStyle ${counts.gcs}`);
  assert.ok(counts.qsaNodes <= 1000, `qsaNodes ${counts.qsaNodes}`);
  ok(`transcript500+marked cheap ${JSON.stringify(counts)}`);
}

// 2. Combined 32-button marked card in a transcript: root is
// processed once, each root button checked at most once.
// Before: innerText 2056, getComputedStyle 1528.
{
  const body = new El("body");
  const log = body.add(new El("div", "", { role: "log" }));
  for (let i = 0; i < 100; i++) {
    const m = log.add(new El("div", `msg ${i}`));
    for (const t of ["Copy", "Retry", "Share", "Edit"]) m.add(btn(t));
  }
  const buttons = [];
  for (let i = 0; i < 16; i++) buttons.push(btn("Allow"), btn("Deny"));
  log.add(card("Ren needs approval to continue", buttons, marked));
  const { cards, counts } = runFinder(body);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].allowBtn, buttons[0]);
  assert.ok(counts.gcs <= 40, `getComputedStyle ${counts.gcs}`);
  assert.ok(counts.innerText <= 120, `innerText ${counts.innerText}`);
  ok(`combined32+transcript400 cheap ${JSON.stringify(counts)}`);
}

// 3. Adversarial finder: invisible/disabled/aria-disabled
// buttons never win and never count as the Deny pair; the
// 600-button cap still binds the root-once best-Allow search.
{
  // Invisible Allow once + visible Allow -> visible Allow.
  let body = new El("body");
  const allow = btn("Allow");
  body.add(card("Allow Muse to open example.com?",
    [btn("Allow once", { hidden: true }), allow, btn("Deny")], marked));
  let found = runFinder(body).cards;
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, allow);
  assert.equal(found[0].rank, 1);
  // Disabled Allow once + visible Allow -> visible Allow.
  body = new El("body");
  const allow2 = btn("Allow");
  body.add(card("Allow Muse to open example.com?",
    [btn("Allow once", { disabled: true }), allow2, btn("Deny")], marked));
  found = runFinder(body).cards;
  assert.equal(found[0].allowBtn, allow2);
  // Only Deny is invisible / disabled / aria-disabled -> no pair.
  for (const attrs of [{ hidden: true }, { disabled: true },
    { "aria-disabled": "true" }, { opacity: "0" },
    { visibility: "hidden" }, { display: "none" }]) {
    body = new El("body");
    body.add(card("Allow Muse to open example.com?",
      [btn("Allow"), btn("Deny", attrs)], marked));
    assert.equal(runFinder(body).cards.length, 0, JSON.stringify(attrs));
  }
  // Marked root after 599 fillers: marked roots are always
  // scanned (approval cards sit at the end of long standby
  // transcripts), so the narrowest Allow once wins even
  // beyond the 600-button window.
  body = new El("body");
  for (let i = 0; i < 599; i++) body.add(btn("Copy"));
  const cappedAllow = btn("Allow");
  const onceBtn = btn("Allow once");
  body.add(card("Allow Muse to open example.com?",
    [cappedAllow, onceBtn, btn("Deny")], marked));
  found = runFinder(body).cards;
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, onceBtn);
  assert.equal(found[0].rank, 0);
  // Card after 700 transcript buttons still found (window
  // takes the last 600, marked roots always included).
  body = new El("body");
  const log2 = body.add(new El("div", "", { role: "log" }));
  for (let i = 0; i < 175; i++) {
    const m = log2.add(new El("div", `msg ${i}`));
    for (const t of ["Copy", "Retry", "Share", "Edit"]) m.add(btn(t));
  }
  const lateSend = btn("Send");
  log2.add(card("Send email via Gmail?", [lateSend, btn("Don't send")], marked));
  found = runFinder(body).cards;
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, lateSend);
  ok("invisible/disabled/aria/opacity never win or pair; marked root beyond cap wins");
}

// 4. Memo is per-scan only: a label/visibility change between
// scans is seen by the next scan (no stale cache).
{
  const body = new El("body");
  const send = btn("Send");
  body.add(card("Send email via Gmail?", [send, btn("Don't send")], marked));
  const { cards, findAgain } = runFinder(body);
  assert.equal(cards.length, 1);
  send.attrs.hidden = true;
  assert.equal(findAgain().length, 0, "hidden after first scan");
  send.attrs.hidden = false;
  send.ownText = "Details";
  assert.equal(findAgain().length, 0, "relabeled after first scan");
  send.ownText = "Send";
  assert.equal(findAgain().length, 1, "restored card found again");
  ok("per-scan memo never serves stale label/visibility");
}

// 5. Scan scheduling: hidden throttle, static-page skip,
// mutation re-arm, force bypass, idle coalescing, re-entrancy.
{
  const chunk = rust
    .split("  var lastSentAt = {{}};")[1]
    .split("  window.__museDeckAutoApproveScan = function")[0]
    .replaceAll("{{", "\u0001").replaceAll("}}", "\u0002")
    .replaceAll("\u0001", "{").replaceAll("\u0002", "}");
  const body = new El("body");
  body.add(card("Allow Muse to open example.com?",
    [btn("Allow"), btn("Deny")], marked));
  let now = 1_000_000;
  let findCount = 0;
  const sent = [];
  const idleQueue = [];
  let mutationCb = null;
  const sandbox = {
    document: {
      body,
      documentElement: body,
      readyState: "complete",
      hidden: false,
      querySelectorAll: (sel) => {
        // Only the full button walk counts as a full scan;
        // the marked-signature probe queries marked roots.
        if (sel.includes("button")) findCount++;
        return body.querySelectorAll(sel);
      },
    },
    location: { pathname: "/chat/abc" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    setTimeout: (fn) => { fn(); return 0; },
    requestIdleCallback: (fn, opts) => {
      idleQueue.push([fn, opts]);
      return idleQueue.length;
    },
    MutationObserver: class {
      constructor(cb) { mutationCb = cb; }
      observe() {}
    },
    Date: { now: () => now },
    console,
  };
  sandbox.window = sandbox;
  sandbox.sent = sent;
  sandbox.__museDeckAutoApproveClicked = {};
  C = { innerText: 0, rects: 0, bcr: 0, qsa: 0, qsaNodes: 0, gcs: 0 };
  vm.createContext(sandbox);
  vm.runInContext(
    `${core}\nfunction enabled() { return true; }\n` +
      `function send(kind, payload) { sent.push([kind, payload]); }\n` +
      `var lastSentAt = {};\n${chunk}\n` +
      `this.__scan = scan; this.__schedule = scheduleScan;`,
    sandbox,
  );
  const runIdle = () => {
    const queued = idleQueue.splice(0);
    for (const [fn] of queued) fn();
    return queued.length;
  };

  sandbox.__scan(false);
  assert.equal(findCount, 1, "first scan walks");
  assert.equal(sent.filter(([k]) => k === "card").length, 1);
  // Static page: interval scans skip until the stale timer.
  now += 1500;
  sandbox.__scan(false);
  assert.equal(findCount, 1, "static page skipped at 1.5s");
  now += 5000; // 6.5s since full scan
  sandbox.__scan(false);
  assert.equal(findCount, 2, "stale timer re-checks at 6s+");
  // Mutation re-arms, but full scans cap at one per 3s
  // while streaming (low-end phones): 1.5s after the last
  // full scan is still capped, 3s+ scans.
  mutationCb();
  now += 1500;
  sandbox.__scan(false);
  assert.equal(findCount, 2, "streaming cap holds at 1.5s");
  now += 1500;
  sandbox.__scan(false);
  assert.equal(findCount, 3, "mutation scan runs at 3s cap");
  // Hidden: throttled to 4s even when dirty.
  sandbox.document.hidden = true;
  mutationCb();
  now += 1500;
  sandbox.__scan(false);
  assert.equal(findCount, 3, "hidden scan throttled");
  now += 3000; // 4.5s since last scan
  sandbox.__scan(false);
  assert.equal(findCount, 4, "hidden scan runs after 4s");
  // Force bypasses every gate (toggle / visibility return).
  sandbox.__scan(true);
  assert.equal(findCount, 5, "forced scan bypasses gates");
  // Scheduling coalesces; a later force upgrades the queue.
  // (Visible page: a hidden page scans synchronously instead
  // of queueing an idle callback that may never fire -- see
  // tests/auto-approve-sweep-aa.test.mjs.)
  sandbox.document.hidden = false;
  sandbox.__schedule(false);
  sandbox.__schedule(false);
  sandbox.__schedule(true);
  assert.equal(idleQueue.length, 1, "schedules coalesce to one idle");
  assert.equal(runIdle(), 1);
  assert.equal(findCount, 6, "upgraded forced scan ran");
  ok("scan scheduling: hidden/static/mutation/force/coalesce");
}

// 5b. Streaming cap must not delay a NEW marked approval card:
// a card appearing 1.5s after the last full scan scans at that
// tick (cheap marked-signature bypass), while streaming text
// with no marked change stays capped. Unmarked cards keep the
// cap (honest bound: next tick after 3s, + idle timeout).
{
  const chunk = rust
    .split("  var lastSentAt = {{}};")[1]
    .split("  window.__museDeckAutoApproveScan = function")[0]
    .replaceAll("{{", "\u0001").replaceAll("}}", "\u0002")
    .replaceAll("\u0001", "{").replaceAll("\u0002", "}");
  const body = new El("body");
  const log = body.add(new El("div", "", { role: "log" }));
  log.add(new El("div", "streaming reply tokens"));
  let now = 2_000_000;
  let findCount = 0;
  const sent = [];
  let mutationCb = null;
  const sandbox = {
    document: {
      body,
      documentElement: body,
      readyState: "complete",
      hidden: false,
      querySelectorAll: (sel) => {
        if (sel.includes("button")) findCount++;
        return body.querySelectorAll(sel);
      },
    },
    location: { pathname: "/chat/abc" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    setTimeout: (fn) => { fn(); return 0; },
    requestIdleCallback: (fn) => { fn(); return 1; },
    MutationObserver: class {
      constructor(cb) { mutationCb = cb; }
      observe() {}
    },
    Date: { now: () => now },
    console,
  };
  sandbox.window = sandbox;
  sandbox.sent = sent;
  sandbox.__museDeckAutoApproveClicked = {};
  C = { innerText: 0, rects: 0, bcr: 0, qsa: 0, qsaNodes: 0, gcs: 0 };
  vm.createContext(sandbox);
  vm.runInContext(
    `${core}\nfunction enabled() { return true; }\n` +
      `function send(kind, payload) { sent.push([kind, payload]); }\n` +
      `var lastSentAt = {};\n${chunk}\n` +
      `this.__scan = scan;`,
    sandbox,
  );
  sandbox.__scan(false);
  assert.equal(findCount, 1, "first scan walks");
  // Streaming text only: capped at 1.5s.
  mutationCb();
  now += 1500;
  sandbox.__scan(false);
  assert.equal(findCount, 1, "streaming text stays capped");
  // A marked approval card appears: bypass at the same tick
  // cadence, card reported without waiting out the 3s cap.
  log.add(card("Send email via Gmail?", [btn("Send"), btn("Don't send")], marked));
  mutationCb();
  now += 100;
  sandbox.__scan(false);
  assert.equal(findCount, 2, "new marked card bypasses cap");
  assert.equal(sent.filter(([k]) => k === "card").length, 1,
    "marked card reported promptly");
  // Same card, more streaming text: capped again (no change
  // in the marked signature).
  mutationCb();
  now += 1500;
  sandbox.__scan(false);
  assert.equal(findCount, 2, "unchanged marked card stays capped");
  ok("marked card bypasses streaming cap; streaming text capped");
}

// 6. Native side: emit + save coalescing on the switch path,
// radar usage gate, Android twins carry the same gates.
{
  const switchBody = lib
    .split("async fn switch_account")[1]
    .split("#[tauri::command]")[0];
  assert.ok(!switchBody.includes("store.save_state()?"),
    "switch must not fsync synchronously");
  assert.ok(switchBody.includes("schedule_state_save(&app)"));
  assert.ok(lib.includes("fn emit_state_now"));
  assert.ok(lib.includes("emit_generation"));
  assert.ok(lib.includes("refresh_autofill_for(&app_load, &account_id)"),
    "page load autofill is per-account");
  assert.ok(radar.includes("gateNow - lastUsageScanAt < 10000"),
    "radar usage interval gate");
  assert.ok(radar.includes("scanUsage(true)"),
    "mutation usage scan forces");
  assert.ok(radar.includes("usageBodyCandidate"),
    "body innerText is lazy");
  for (const [name, text] of [["rust", rust], ["kotlin", kotlin]]) {
    for (const needle of [
      "now - lastScanAt < 4000",
      "document.hidden ? 15000 : 6000",
      "requestIdleCallback",
      "visibilitychange",
      "scanQueued",
      "doneRoots",
      "scanMemo",
    ]) {
      assert.ok(text.includes(needle), `${name} missing ${needle}`);
    }
    assert.ok(!text.includes("setInterval(scan, 1500)"),
      `${name} still scans synchronously on the interval`);
  }
  assert.ok(mainActivity.includes("scheduleSwitchSave()"),
    "android switch save deferred");
  assert.ok(mainActivity.includes("flushSwitchSave()"),
    "android switch save flushed on pause");
  ok("native coalescing + radar gate + android twins");
}

console.log(`\nALL ${passed} CHECKS PASSED`);
