// Behavioural test for the Android click script: standing
// "Always allow" grants hidden in Muse's split-button options
// menu ([aria-haspopup="menu"]) are opened and clicked; a direct
// Always allow button is clicked directly; when the menu has no
// Always allow item the script falls back to Allow once.
// Run: node tests/auto-approve-click-menu.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const kotlin = readFileSync(
  join(root, "android/app/src/main/java/com/musedeck/app/AutoApprove.kt"),
  "utf8",
);
const pageCore = kotlin
  .split('private val PAGE_CORE = """')[1]
  .split('""".trimIndent()')[0];
const bridgeSend = kotlin
  .split('private val BRIDGE_SEND = """')[1]
  .split('""".trimIndent()')[0];
const clickFn = kotlin.split("fun autoApproveClickScript(")[1];
const clickTpl = clickFn.split('return """')[1].split('""".trimIndent()')[0];

function matchSingle(el, raw) {
  const sel = raw.trim();
  if (sel === "button") return el.tagName === "BUTTON";
  if (sel === "[data-radix-menu-content]") {
    return Object.prototype.hasOwnProperty.call(el.attrs, "data-radix-menu-content");
  }
  const m = sel.match(/^\[([a-z-]+)(?:="([^"]*)")?\]$/);
  if (m) {
    if (m[2] === undefined) {
      return Object.prototype.hasOwnProperty.call(el.attrs, m[1]);
    }
    return el.attrs[m[1]] === m[2];
  }
  return false;
}
function matches(el, selector) {
  return selector.split(",").some((part) => matchSingle(el, part));
}

class El {
  constructor(tag, text = "", attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.ownText = text;
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.disabled = false;
    this.inert = false;
    this.hidden = false;
    this.listeners = {};
    this.clicks = 0;
    this.style = {};
  }
  add(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentElement) return;
    const i = this.parentElement.children.indexOf(this);
    if (i >= 0) this.parentElement.children.splice(i, 1);
    this.parentElement = null;
  }
  get isConnected() {
    let n = this;
    while (n) {
      if (n.tagName === "BODY") return true;
      n = n.parentElement;
    }
    return false;
  }
  get innerText() {
    return [this.ownText, ...this.children.map((c) => c.innerText)]
      .filter(Boolean).join(" ");
  }
  get textContent() { return this.innerText; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getClientRects() { return this.hidden ? [] : [{}]; }
  getBoundingClientRect() {
    return { width: 120, height: 32, top: 0, left: 0, bottom: 32, right: 120 };
  }
  matches(selector) { return matches(this, selector); }
  closest(selector) {
    let n = this;
    while (n) {
      if (matches(n, selector)) return n;
      n = n.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matches(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  dispatchEvent(ev) {
    ev.target = this;
    for (const fn of this.listeners[ev.type] || []) fn(ev);
    return true;
  }
  click() { this.clicks++; }
}

function makeEnv({ menuItems, direct = ["Allow once", "Deny"], menu = true }) {
  const body = new El("body");
  body.bodyRoot = body;
  const reports = [];
  const doc = {
    body,
    documentElement: body,
    hidden: false,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    getElementById(id) {
      const walk = (node) => {
        for (const child of node.children) {
          if (child.attrs.id === id) return child;
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(body);
    },
    addEventListener() {},
    dispatchEvent(ev) {
      for (const fn of doc.listeners[ev.type] || []) fn(ev);
      return true;
    },
    listeners: {},
    createEvent() {
      return { initEvent(type) { this.type = type; } };
    },
  };
  doc.listeners.keydown = [];
  const card = body.add(new El("div", "Allow Muse to open example.com?", {
    "data-testid": "hatch-inline-approval-card",
  }));
  const row = card.add(new El("div"));
  const buttons = {};
  for (const label of direct) {
    const b = row.add(new El("button", label));
    buttons[label] = b;
  }
  let menuBtn = null;
  if (menu) {
    menuBtn = row.add(new El("button", "", {
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      "aria-label": "More allow options",
    }));
    menuBtn.addEventListener("pointerdown", () => {
      if (menuBtn.attrs["aria-expanded"] === "true") return;
      menuBtn.attrs["aria-expanded"] = "true";
      menuBtn.attrs["aria-controls"] = "allow-menu";
      const list = body.add(new El("div", "", { role: "menu", id: "allow-menu" }));
      for (const label of menuItems) {
        const item = list.add(new El("div", label, { role: "menuitem" }));
        buttons["menu:" + label] = item;
      }
    });
  }
  const storage = {
    __museDeckAutoApprove: "1",
    __museDeckAutoApproveGen: "0",
  };
  const sandbox = {
    document: doc,
    location: { hostname: "muse.ai", pathname: "/chat/abc" },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    },
    getComputedStyle: (el) => ({
      display: el.hidden ? "none" : "block",
      visibility: "visible",
      opacity: "1",
      pointerEvents: "auto",
      overflow: "visible",
      overflowX: "visible",
      overflowY: "visible",
    }),
    MuseDeckApprove: {
      report: (kind, json) => reports.push([kind, JSON.parse(json)]),
    },
    PointerEvent: class PointerEvent {
      constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); }
    },
    KeyboardEvent: class KeyboardEvent {
      constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); }
    },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    parseInt,
    JSON,
    String,
    Number,
    Object,
    Array,
    WeakMap,
    Set,
    console,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  return { body, card, row, buttons, menuBtn, reports, doc, sandbox, storage };
}

function clickScript(env, found) {
  const fp = found[0].fingerprint;
  const probe = found[0].text.slice(0, 120);
  let js = clickTpl
    .replaceAll("$PAGE_CORE", pageCore)
    .replaceAll("$BRIDGE_SEND", bridgeSend)
    .replaceAll("$readOnlyGuard", "false")
    .replaceAll("$approveAll", "true")
    .replaceAll("$fpJson", JSON.stringify(fp))
    .replaceAll("$probeJson", JSON.stringify(probe))
    .replaceAll("$generation", "0");
  vm.runInContext(js, env.sandbox);
  return fp;
}

function findIn(env) {
  const s = env.sandbox;
  vm.runInContext(`${pageCore}\nthis.__find = findCards;`, s);
  const found = s.__find();
  delete s.__find;
  return found;
}

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// 1. Menu-only Always allow: opens menu via pointerdown and
// clicks the Always allow item, not the primary Allow once.
{
  const env = makeEnv({ menuItems: ["Always allow", "Allow once"] });
  const found = findIn(env);
  assert.equal(found.length, 1);
  clickScript(env, found);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(env.buttons["menu:Always allow"].clicks, 1);
  assert.equal(env.buttons["Allow once"].clicks, 0);
  assert.equal(env.reports.length, 1);
  assert.equal(env.reports[0][0], "clicked");
  ok("menu Always allow is opened via pointerdown and clicked");
}

// 2. Direct Always allow button: clicked directly, no menu wait.
{
  const env = makeEnv({
    direct: ["Allow once", "Always allow", "Deny"],
    menuItems: ["Always allow"],
  });
  const found = findIn(env);
  assert.equal(found[0].rank, 3);
  clickScript(env, found);
  assert.equal(env.buttons["Always allow"].clicks, 1);
  assert.equal(env.buttons["Allow once"].clicks, 0);
  assert.equal(env.reports.length, 1);
  assert.equal(env.reports[0][0], "clicked");
  ok("direct Always allow clicked without opening the menu");
}

// 3. Menu without Always allow: closes menu and falls back to
// the primary Allow once button.
{
  const env = makeEnv({ menuItems: ["Allow once"] });
  const found = findIn(env);
  clickScript(env, found);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(env.buttons["menu:Allow once"].clicks, 0);
  assert.equal(env.buttons["Allow once"].clicks, 1);
  assert.equal(env.reports.length, 1);
  assert.equal(env.reports[0][0], "clicked");
  ok("menu without Always allow falls back to Allow once");
}

// 4. Indonesian labels: "Selalu izinkan" menu item wins over
// "Izinkan sekali".
{
  const env = makeEnv({
    direct: ["Izinkan sekali", "Tolak"],
    menuItems: ["Selalu izinkan"],
  });
  const found = findIn(env);
  clickScript(env, found);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(env.buttons["menu:Selalu izinkan"].clicks, 1);
  assert.equal(env.buttons["Izinkan sekali"].clicks, 0);
  assert.equal(env.reports[0][0], "clicked");
  ok("menu Selalu izinkan preferred over Izinkan sekali");
}

console.log(`ALL ${passed} CLICK MENU CHECKS PASSED`);
