// Sweep AA regressions: auto-approve reported ON (DWYOR) but
// cards never clicked. Three page-side mechanisms could stall
// a real card forever, plus the radar twin cap:
// 1. visible() required viewport intersection + ancestor
//    overflow-clip intersection: a card below the fold (user
//    scrolled up, standby account, background page) was
//    "invisible" and never reported. Ancestor
//    pointer-events:none / visibility:hidden also vetoed a
//    button that re-enables itself (valid CSS override).
// 2. Finder card cap (10) evicted the NEWEST marked card:
//    marked roots are queued newest-first, so pushCard's
//    shift() dropped the freshest cards behind stale ones
//    whenever >10 marked cards sat in a >600-button page.
// 3. scheduleScan() always deferred to requestIdleCallback:
//    in a hidden/background page idle callbacks may never
//    fire, so the native watchdog poke (Android keep-alive)
//    queued one scan that never ran and every later poke
//    coalesced into it.
// 4. Radar classify() scanned the FIRST 400 buttons: Stop /
//    Allow+Deny at the end of a long transcript were missed,
//    so working read as done (sticky) / waiting never showed.
// Run: node tests/auto-approve-sweep-aa.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const rust = read("src-tauri/src/autoapprove.rs");
const kotlin = read("android/app/src/main/java/com/musedeck/app/AutoApprove.kt");
const radar = read("src-tauri/src/radar.rs");
const core = rust.split('const PAGE_CORE: &str = r#"')[1].split('"#;')[0];

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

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
    return [this.ownText, ...this.children.map((c) => c.innerText)]
      .filter(Boolean)
      .join(" ");
  }
  get textContent() {
    return this.innerText;
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  getClientRects() {
    return this.attrs.hidden ? [] : [{}];
  }
  getBoundingClientRect() {
    return this.attrs.rect ?? { width: 80, height: 32, left: 0, top: 0, right: 80, bottom: 32 };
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
      if (selector.includes("hatch-inline") && node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (selector.includes("button") && child.tagName === "BUTTON") out.push(child);
        if (selector.includes("hatch-inline-approval-card") && child.matches(selector)) {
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

function runFinder(body, styleFor) {
  const document = {
    body,
    documentElement: body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const sandbox = {
    document,
    location: { pathname: "/chat/abc" },
    window: { innerWidth: 800, innerHeight: 600 },
    getComputedStyle: (el) => ({
      display: el.attrs?.display ?? "block",
      visibility: el.attrs?.visibility ?? "visible",
      opacity: el.attrs?.opacity ?? "1",
      pointerEvents: el.attrs?.pointerEvents ?? "auto",
      overflow: el.attrs?.overflow ?? "visible",
      overflowX: el.attrs?.overflowX ?? "visible",
      overflowY: el.attrs?.overflowY ?? "visible",
      ...(styleFor ? styleFor(el) : {}),
    }),
  };
  vm.createContext(sandbox);
  vm.runInContext(`${core}\nthis.__find = findCards;`, sandbox);
  return sandbox.__find();
}

// 1a. Card below the fold / scrolled away still reports:
// scroll position is not consent state, and standby
// accounts owe approvals while nobody is looking at them.
{
  const below = { rect: { width: 80, height: 32, left: 10, top: 5000, right: 90, bottom: 5032 } };
  const body = new El("body");
  const allow = btn("Allow", below);
  body.add(card("Allow Muse to open example.com?", [allow, btn("Deny", below)], marked));
  const found = runFinder(body);
  assert.equal(found.length, 1, "below-fold marked card found");
  assert.equal(found[0].allowBtn, allow);
  // Above the viewport (scrolled past) likewise.
  const above = { rect: { width: 80, height: 32, left: 10, top: -900, right: 90, bottom: -868 } };
  const body2 = new El("body");
  body2.add(card("Allow Muse to open example.com?",
    [btn("Allow", above), btn("Deny", above)], marked));
  assert.equal(runFinder(body2).length, 1, "scrolled-past marked card found");
  ok("offscreen (below/above fold) marked card still reports");
}

// 1b. Ancestor overflow clip / pointer-events / visibility
// must not veto a button whose own computed style is
// visible+clickable; truly hidden (display/opacity) still is.
{
  const body = new El("body");
  const wrap = body.add(new El("div", "", {
    overflow: "hidden", overflowY: "hidden",
    rect: { width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 },
  }));
  const below = { rect: { width: 80, height: 32, left: 10, top: 5000, right: 90, bottom: 5032 } };
  wrap.add(card("Allow Muse to open example.com?",
    [btn("Allow", below), btn("Deny", below)], marked));
  assert.equal(runFinder(body).length, 1, "overflow-clipped below-fold card found");

  const body2 = new El("body");
  const wrap2 = body2.add(new El("div", "", {
    pointerEvents: "none", visibility: "hidden",
  }));
  wrap2.add(card("Allow Muse to open example.com?",
    [btn("Allow", { pointerEvents: "auto", visibility: "visible" }),
     btn("Deny", { pointerEvents: "auto", visibility: "visible" })], marked));
  assert.equal(runFinder(body2).length, 1,
    "button re-enabling pointer-events/visibility counts");

  // Still hidden: ancestor opacity 0 / display none, own
  // opacity 0 / pointer-events none / visibility hidden.
  for (const wrapAttrs of [{ opacity: "0" }, { display: "none" }]) {
    const b = new El("body");
    const w = b.add(new El("div", "", wrapAttrs));
    w.add(card("Allow Muse to open example.com?",
      [btn("Allow"), btn("Deny")], marked));
    assert.equal(runFinder(b).length, 0, JSON.stringify(wrapAttrs));
  }
  for (const btnAttrs of [{ opacity: "0" }, { pointerEvents: "none" },
    { visibility: "hidden" }, { display: "none" }]) {
    const b = new El("body");
    b.add(card("Allow Muse to open example.com?",
      [btn("Allow", btnAttrs), btn("Deny")], marked));
    assert.equal(runFinder(b).length, 0, JSON.stringify(btnAttrs));
  }
  ok("ancestor clip/pointer/visibility no veto; real hidden still hidden");
}

// 2. >600 buttons + 12 marked cards: the card cap keeps the
// NEWEST cards, never evicts them behind stale history.
{
  const body = new El("body");
  const log = body.add(new El("div", "", { role: "log" }));
  for (let i = 0; i < 700; i++) log.add(btn("Copy"));
  const allows = [];
  for (let i = 0; i < 12; i++) {
    const allow = btn("Allow");
    allows.push(allow);
    log.add(card(`Allow Muse to open site${i}.example.com?`,
      [allow, btn("Deny")], marked));
  }
  const found = runFinder(body);
  assert.equal(found.length, 10, "card cap still binds at 10");
  assert.ok(found.some((c) => c.allowBtn === allows[11]),
    "newest marked card survives the cap");
  assert.ok(found.some((c) => c.allowBtn === allows[10]),
    "second-newest marked card survives the cap");
  assert.ok(!found.some((c) => c.allowBtn === allows[0]),
    "oldest marked card is the one evicted");
  ok("finder cap evicts oldest, newest marked card survives");
}

// 3. Hidden page: scheduleScan runs synchronously instead of
// queueing an idle callback that may never fire (watchdog
// poke / keep-alive background). Visible page still defers.
{
  const chunk = rust
    .split("  var lastSentAt = {{}};")[1]
    .split("  window.__museDeckAutoApproveScan = function")[0]
    .replaceAll("{{", "\u0001").replaceAll("}}", "\u0002")
    .replaceAll("\u0001", "{").replaceAll("\u0002", "}");
  const body = new El("body");
  body.add(card("Allow Muse to open example.com?",
    [btn("Allow"), btn("Deny")], marked));
  const sent = [];
  let idleQueued = 0;
  const sandbox = {
    document: {
      body,
      documentElement: body,
      readyState: "complete",
      hidden: true,
      querySelectorAll: (sel) => body.querySelectorAll(sel),
    },
    location: { pathname: "/chat/abc" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    setTimeout: (fn) => { fn(); return 0; },
    requestIdleCallback: () => { idleQueued++; return idleQueued; },
    MutationObserver: class { observe() {} },
    console,
  };
  sandbox.window = sandbox;
  sandbox.sent = sent;
  sandbox.__museDeckAutoApproveClicked = {};
  vm.createContext(sandbox);
  vm.runInContext(
    `${core}\nfunction enabled() { return true; }\n` +
      `function send(kind, payload) { sent.push([kind, payload]); }\n` +
      `var lastSentAt = {};\n${chunk}\nthis.__schedule = scheduleScan;`,
    sandbox,
  );
  sandbox.__schedule(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 1,
    "hidden forced schedule scans synchronously");
  assert.equal(idleQueued, 0, "hidden schedule does not queue idle");
  // Kotlin twin carries the same hidden-sync guard.
  assert.ok(kotlin.includes("document.hidden"),
    "android twin has hidden schedule guard");
  ok("hidden scheduleScan is synchronous (watchdog cannot stall)");
}

// 4. Radar classify scans the newest buttons: Stop and an
// Allow/Deny pair at the end of a long transcript are seen.
{
  const script = radar.split('pub fn init_script() -> &\'static str {\n    r#"')[1]
    .split('"#\n}')[0];
  const makeBody = (tailButtons) => {
    const body = new El("body");
    for (let i = 0; i < 500; i++) body.add(btn("Copy"));
    for (const b of tailButtons) body.add(b);
    return body;
  };
  const runRadar = (body) => {
    const signals = [];
    let intervalFn = null;
    const sandbox = {
      document: {
        body,
        documentElement: body,
        readyState: "complete",
        hidden: false,
        querySelectorAll: (sel) => {
          if (sel.includes("button")) return body.querySelectorAll(sel);
          return [];
        },
      },
      location: {
        hostname: "muse.ai",
        protocol: "https:",
        pathname: "/chat/abc",
        assign: (url) => signals.push(url),
      },
      getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
      MutationObserver: class { observe() {} },
      setInterval: (fn) => { intervalFn = fn; return 1; },
      setTimeout: (fn) => { fn(); return 0; },
      console,
    };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.top = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(script, sandbox);
    intervalFn();
    intervalFn();
    return signals;
  };
  const stopSignals = runRadar(makeBody([btn("Stop")]));
  assert.ok(stopSignals.some((s) => s.endsWith("/working")),
    `stop at transcript end reads working, got ${stopSignals}`);
  const waitSignals = runRadar(makeBody([btn("Allow"), btn("Deny")]));
  assert.ok(waitSignals.some((s) => s.endsWith("/waiting-approval")),
    `allow/deny at transcript end reads waiting, got ${waitSignals}`);
  ok("radar classify sees newest buttons (no sticky done)");
}

console.log(`\nALL ${passed} CHECKS PASSED`);
