// Behaviour test for the auto-approve page script, run in Node with a
// tiny fake DOM. The script is safety-critical (it clicks consent
// buttons), so the rules are proven here, not just asserted in Rust:
// nothing while disabled, approve-only inside an approval card, never
// deny, never media/notification prompts, and a scheduled click is
// cancelled when the setting is turned off in the meantime.
// Run: node --test tests/autoapprove-script.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const script = readFileSync(join(root, "src-tauri/src/autoapprove.js"), "utf8");

const BTN = 'button, [role="button"], input[type="button"], input[type="submit"]';
const DIALOG = '[role="dialog"], [role="alertdialog"], [aria-modal="true"]';

function matches(el, selectorList) {
  return selectorList.split(",").some((raw) => {
    const sel = raw.trim();
    if (sel === "*") return true;
    if (sel === "button") return el.tag === "button";
    if (sel === '[role="button"]') return el.getAttribute("role") === "button";
    if (sel === 'input[type="button"]') return el.tag === "input" && el.getAttribute("type") === "button";
    if (sel === 'input[type="submit"]') return el.tag === "input" && el.getAttribute("type") === "submit";
    if (sel === '[role="dialog"]') return el.getAttribute("role") === "dialog";
    if (sel === '[role="alertdialog"]') return el.getAttribute("role") === "alertdialog";
    if (sel === '[aria-modal="true"]') return el.getAttribute("aria-modal") === "true";
    if (sel === ".sr-only") return el.className.split(/\s+/).includes("sr-only");
    if (sel === '[class*="sr-only"]') return el.className.includes("sr-only");
    throw new Error(`fake DOM cannot match selector: ${sel}`);
  });
}

class El {
  constructor(tag, { attrs = {}, text = "", parent = null } = {}) {
    this.tag = tag.toLowerCase();
    this.attrs = attrs;
    this.className = attrs.class ?? "";
    this.ownText = text;
    this.parentElement = parent;
    this.children = [];
    this.disabled = false;
    this.isConnected = true;
    this.clicks = 0;
    this.shadowRoot = null;
    if (parent) parent.children.push(this);
  }
  getAttribute(name) {
    return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null;
  }
  get innerText() {
    return [this.ownText, ...this.children.map((c) => c.innerText)].filter(Boolean).join(" ");
  }
  get textContent() {
    return this.innerText;
  }
  getBoundingClientRect() {
    return { width: 24, height: 24 };
  }
  querySelectorAll(selector) {
    return descendants(this).filter((el) => matches(el, selector));
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (matches(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  dispatchEvent() {}
  click() {
    this.clicks += 1;
    if (this.onClick) this.onClick();
  }
}

function descendants(root) {
  const out = [];
  const walk = (node) => {
    for (const child of node.children) {
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function buildPage({ hostname = "muse.ai", cardText, approveLabel, denyLabel, extraButtons = [] }) {
  const html = new El("html");
  const body = new El("body", { parent: html });
  const card = new El("div", { text: cardText, parent: body });
  const approve = new El("button", { text: approveLabel, parent: card });
  const deny = new El("button", { text: denyLabel, parent: card });
  const others = extraButtons.map((b) => new El("button", { text: b, parent: card }));
  return { hostname, html, body, card, approve, deny, others };
}

function runScript(page) {
  const assigns = [];
  const events = [];
  const timeouts = [];
  const intervals = [];
  let now = 1_000;
  let nextId = 1;
  const location = {
    hostname: page.hostname,
    assign: (url) => {
      assigns.push(url);
      events.push("signal");
    },
  };
  if (page.approve) page.approve.onClick = () => events.push("click");
  const document = {
    documentElement: page.html,
    body: page.body,
    querySelectorAll: (sel) => descendants(page.html).filter((el) => matches(el, sel)),
    addEventListener() {},
  };
  const window = {};
  const context = {
    window,
    document,
    location,
    getComputedStyle: () => ({ visibility: "visible", display: "block", pointerEvents: "auto", opacity: "1" }),
    MutationObserver: class {
      observe() {}
    },
    setTimeout: (fn, ms = 0) => {
      const id = nextId++;
      timeouts.push({ id, fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      const index = timeouts.findIndex((t) => t.id === id);
      if (index >= 0) timeouts.splice(index, 1);
    },
    setInterval: (fn, ms = 0) => {
      intervals.push({ fn, ms });
      return nextId++;
    },
    clearInterval() {},
    Date: { now: () => now },
    PointerEvent: class {},
    MouseEvent: class {},
  };
  vm.createContext(context);
  vm.runInContext(script, context, { filename: "autoapprove.js" });
  // Advance fake time and run pending timers (the script schedules its
  // own rescan after a click; time must move so the cooldown ends).
  const step = () => {
    timeouts.sort((a, b) => a.ms - b.ms || a.id - b.id);
    const timer = timeouts.shift();
    if (!timer) return false;
    now += timer.ms;
    timer.fn();
    return true;
  };
  const flush = (max = 20) => {
    for (let i = 0; i < max && step(); i++) {}
  };
  const tick = () => {
    for (const interval of intervals) interval.fn();
  };
  return { assigns, events, window, flush, step, tick };
}

function test(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

test("does nothing while the setting is off (default)", () => {
  const page = buildPage({ cardText: "Approval required", approveLabel: "Approve", denyLabel: "Deny" });
  const env = runScript(page);
  env.tick();
  env.flush();
  assert.equal(page.approve.clicks, 0);
  assert.equal(page.deny.clicks, 0);
  assert.deepEqual(env.assigns, []);
});

test("clicks only approve, inside an approval card, and reports first", () => {
  const page = buildPage({ cardText: "Approval required to run command", approveLabel: "Approve", denyLabel: "Deny" });
  const env = runScript(page);
  env.window.__museDeckAutoApprove.enabled = true;
  env.tick();
  env.flush();
  assert.equal(page.approve.clicks, 1, "approve must be clicked once");
  assert.equal(page.deny.clicks, 0, "deny must never be clicked");
  assert.deepEqual(env.assigns, ["/__muse-deck-approve/clicked"]);
  assert.deepEqual(env.events, ["signal", "click"], "the audit signal precedes the click");
});

test("a future pausedUntil (hourly cap) holds every click", () => {
  const page = buildPage({ cardText: "Approval required", approveLabel: "Approve", denyLabel: "Deny" });
  const env = runScript(page);
  env.window.__museDeckAutoApprove.enabled = true;
  env.window.__museDeckAutoApprove.pausedUntil = 60_000;
  env.tick();
  env.flush();
  assert.equal(page.approve.clicks, 0);
  assert.deepEqual(env.assigns, []);
});

test("an expired pausedUntil clicks again without a reload", () => {
  const page = buildPage({ cardText: "Approval required", approveLabel: "Approve", denyLabel: "Deny" });
  const env = runScript(page);
  env.window.__museDeckAutoApprove.enabled = true;
  env.window.__museDeckAutoApprove.pausedUntil = 500; // before Date.now() = 1000
  env.tick();
  env.flush();
  assert.equal(page.approve.clicks, 1);
});

test("clicks the real Muse approval card, which has no 'approval' word", () => {
  // Card seen in the field: title asks "Allow Muse to read ... ?",
  // buttons are plain Allow / Deny.
  const page = buildPage({
    cardText:
      "Allow Muse to read in crosswalk for Crosswalk Bridge Poll? This is for the scheduled task 'Crosswalk Bridge Poll'.",
    approveLabel: "Allow",
    denyLabel: "Deny",
  });
  const env = runScript(page);
  env.window.__museDeckAutoApprove.enabled = true;
  env.tick();
  env.flush();
  assert.equal(page.approve.clicks, 1);
  assert.equal(page.deny.clicks, 0);
});

test("never clicks a cookie consent banner even though it says Accept", () => {
  const page = buildPage({
    cardText: "We use cookies to improve your experience. Read our privacy policy.",
    approveLabel: "Accept",
    denyLabel: "Reject",
  });
  const env = runScript(page);
  env.window.__museDeckAutoApprove.enabled = true;
  env.tick();
  env.flush();
  assert.equal(page.approve.clicks, 0);
});

test("finds approval buttons inside shadow DOM", () => {
  const html = new El("html");
  const body = new El("body", { parent: html });
  const host = new El("div", { parent: body });
  const shadow = new El("#shadow-root");
  host.shadowRoot = shadow;
  const card = new El("div", { text: "Approval required", parent: shadow });
  const approve = new El("button", { text: "Approve", parent: card });
  const deny = new El("button", { text: "Deny", parent: card });
  const env = runScript({ hostname: "muse.ai", html, body, approve });
  env.window.__museDeckAutoApprove.enabled = true;
  env.tick();
  env.flush();
  assert.equal(approve.clicks, 1);
  assert.equal(deny.clicks, 0);
});

test("prefers the persistent 'always allow' over 'allow once'", () => {
  const page = buildPage({
    cardText: "Muse wants to send data",
    approveLabel: "Allow once",
    denyLabel: "Deny",
    extraButtons: ["Always allow this site"],
  });
  const env = runScript(page);
  env.window.__museDeckAutoApprove.enabled = true;
  env.tick(); // schedules one scan
  env.step(); // scan picks the persistent button
  env.step(); // delayed click runs
  assert.equal(page.approve.clicks, 0, "one-time allow must lose");
  assert.equal(page.others[0].clicks, 1, "always allow must win");
  assert.equal(page.deny.clicks, 0);
});

test("never clicks microphone/camera prompts", () => {
  for (const cardText of ["Allow microphone access?", "Camera permission", "Location access"]) {
    const page = buildPage({ cardText, approveLabel: "Allow", denyLabel: "Block" });
    const env = runScript(page);
    env.window.__museDeckAutoApprove.enabled = true;
    env.tick();
    env.flush();
    assert.equal(page.approve.clicks, 0, cardText);
    assert.deepEqual(env.assigns, [], cardText);
  }
});

test("never clicks a cookie banner (accept/reject without approval language)", () => {
  const page = buildPage({ cardText: "We use cookies to improve the site", approveLabel: "Accept", denyLabel: "Reject" });
  const env = runScript(page);
  env.window.__museDeckAutoApprove.enabled = true;
  env.tick();
  env.flush();
  assert.equal(page.approve.clicks, 0);
});

test("never clicks an approve button without a deny sibling", () => {
  const html = new El("html");
  const body = new El("body", { parent: html });
  const approve = new El("button", { text: "Approve", parent: body });
  const env = runScript({ hostname: "muse.ai", html, body });
  env.window.__museDeckAutoApprove.enabled = true;
  env.tick();
  env.flush();
  assert.equal(approve.clicks, 0);
});

test("does nothing on a non-Muse host even with the flag on", () => {
  const page = buildPage({ hostname: "example.com", cardText: "Approval required", approveLabel: "Approve", denyLabel: "Deny" });
  const env = runScript(page);
  env.window.__museDeckAutoApprove = { enabled: true };
  env.tick();
  env.flush();
  assert.equal(page.approve.clicks, 0);
});

test("turning the setting off cancels an already scheduled click", () => {
  const page = buildPage({ cardText: "Approval required", approveLabel: "Approve", denyLabel: "Deny" });
  const env = runScript(page);
  env.window.__museDeckAutoApprove.enabled = true;
  env.tick(); // interval schedules a scan
  env.step(); // the scan runs and schedules the delayed click
  env.window.__museDeckAutoApprove.enabled = false;
  env.flush();
  assert.equal(page.approve.clicks, 0);
});

console.log("\nALL AUTO-APPROVE SCRIPT CHECKS PASSED");
