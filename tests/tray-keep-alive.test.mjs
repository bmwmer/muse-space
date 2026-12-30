// Desktop tray keep-alive: auto-approve stays on when the
// window is closed to the tray.
// Contract: close-to-tray is opt-in (default off); hiding only
// happens with a real tray icon (no tray = quit, never an
// invisible app); tray menu Show (Windows left-click) /
// relaunch / macOS Dock restore the window and tray Quit is
// the only full exit; a failed hide fires no tray notice;
// hidden-page timer throttling cannot stall the scan (Windows
// anti-throttling args + native poke on the monitor clock);
// setting + tour copy (EN/ID) name the feature around keeping
// auto-approve running and state RAM/battery cost + tray Quit.
// Run: node tests/tray-keep-alive.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const lib = read("src-tauri/src/lib.rs");
const store = read("src-tauri/src/store.rs");
const autoapprove = read("src-tauri/src/autoapprove.rs");
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");
const html = read("index.html");
const docs = read("docs/auto-approve.md");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

function entry(key) {
  const m = i18n.match(new RegExp(`\\n  ${key}: \\{([\\s\\S]*?)\\n  \\},|\\n  ${key}: \\{([^\\n]*)\\},`));
  assert.ok(m, `i18n key ${key} missing`);
  const body = m[1] ?? m[2];
  const en = body.match(/en: "((?:[^"\\]|\\.)*)"/)?.[1] ?? "";
  const id = body.match(/id: "((?:[^"\\]|\\.)*)"/)?.[1] ?? "";
  assert.ok(en && id, `i18n key ${key} needs en + id`);
  return { en, id };
}

// ---- 1. Opt-in default off, decision logic in Rust -----------
assert.match(store, /close_to_tray: false/, "close-to-tray must default off");
assert.match(lib, /fn close_action\(close_to_tray: bool, tray_available: bool\)/);
assert.match(lib, /if close_to_tray && tray_available/);
assert.match(lib, /CloseAction::HideToTray/);
assert.match(lib, /close_action\(close_to_tray, tray_available\)/);
assert.match(lib, /api\.prevent_close\(\)/);
assert.match(lib, /window_clone\.hide\(\)/);
// A failed hide must not fire the tray notice: the notice is
// inside the hide-success branch, the failure says so instead.
assert.match(lib, /if let Err\(e\) = window_clone\.hide\(\)/);
assert.match(lib, /could not be hidden to the tray/);
assert.ok(
  lib.indexOf("if let Err(e) = window_clone.hide()") <
    lib.indexOf("tray_hide_notice(lang)"),
  "tray notice only after a successful hide",
);
// No tray -> settings must say so (snapshot carries the truth).
assert.match(lib, /tray_available: app\.tray_by_id\("main"\)\.is_some\(\)/);
assert.match(main, /trayAvailable\?: boolean/);
assert.match(main, /snap\.trayAvailable === false/);
assert.match(main, /close-tray-unavailable/);
ok("opt-in default off; hide only with a tray; no-tray state reaches settings");

// ---- 2. Restore + quit paths ----------------------------------
assert.match(lib, /show_menu_on_left_click\(cfg!\(target_os = "macos"\)\)/);
assert.match(lib, /TrayIconEvent::Click \{[\s\S]*?MouseButton::Left/);
assert.match(lib, /TrayIconEvent::DoubleClick/);
assert.match(lib, /"show" => show_main_window\(app\)/);
assert.match(lib, /"quit" => app\.exit\(0\)/);
// Single-instance relaunch restores (rescue if tray not shown).
assert.match(lib, /tauri_plugin_single_instance::init\(\|app, _args, _cwd\| \{\s*show_main_window\(app\);/);
// macOS Dock click restores.
assert.match(lib, /RunEvent::Reopen/);
// Quit label spells out it stops auto-approve, EN + ID.
assert.ok(lib.includes('"Quit fully (stop auto-approve)"'));
assert.ok(lib.includes('"Keluar sepenuhnya (hentikan auto-approve)"'));
// First hide teaches where the app went (once per session).
assert.match(lib, /tray_hide_notified/);
assert.match(lib, /tray_hide_notice\(lang\)/);
ok("tray click/menu, relaunch, Dock restore; Quit fully stops auto-approve");

// ---- 3. Hidden scan cannot stall ------------------------------
// Windows: anti-throttling/occlusion flags in the shared args.
for (const flag of [
  "CalculateNativeWinOcclusion",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
]) {
  assert.ok(lib.includes(flag), `missing browser arg ${flag}`);
}
// Native poke: monitor loop drives it, gates respected.
assert.match(lib, /fn poke_auto_approve_keep_alive/);
assert.match(lib, /keep_alive_poke_due\(\s*visible,\s*minimized,\s*locked,\s*traffic_allowed,/);
assert.match(lib, /tick\.is_multiple_of\(3\) \{\s*poke_auto_approve_keep_alive/);
assert.match(lib, /webview\.eval\(autoapprove::poke_script\(\)\)/);
assert.match(autoapprove, /pub fn poke_script\(\)/);
assert.ok(autoapprove.includes(
  "window.__museDeckAutoApprovePoke = function () {{ scan(false); }};",
), "poke must run the non-forced scan synchronously");
ok("Windows anti-throttling args + native poke wired into monitor loop");

// ---- 4. Poke behaviour in a hidden page (VM) ------------------
// Reuse the perf-test extraction: page core + scan scheduler,
// with timers/idle under test control. The poke must scan
// synchronously (no idle callback to throttle), respect the
// hidden 4s floor, and stay silent while opted out.
{
  const core = autoapprove
    .split('const PAGE_CORE: &str = r#"')[1].split('"#;')[0];
  const chunk = autoapprove
    .split("  var lastSentAt = {{}};")[1]
    .split("  try {{\n    document.addEventListener('visibilitychange'")[0]
    .replaceAll("{{", "\u0001").replaceAll("}}", "\u0002")
    .replaceAll("\u0001", "{").replaceAll("\u0002", "}");
  assert.ok(chunk.includes("__museDeckAutoApprovePoke"), "poke in extracted chunk");

  class El {
    constructor(tag, text = "", attrs = {}) {
      this.tagName = tag.toUpperCase();
      this.ownText = text;
      this.attrs = attrs;
      this.children = [];
      this.parentElement = null;
      this.disabled = false;
    }
    add(child) { child.parentElement = this; this.children.push(child); return child; }
    get innerText() {
      return [this.ownText, ...this.children.map((c) => c.innerText)]
        .filter(Boolean).join(" ");
    }
    get textContent() { return this.innerText; }
    getAttribute(name) { return this.attrs[name] ?? null; }
    getClientRects() { return [{}]; }
    getBoundingClientRect() { return { width: 80, height: 32 }; }
    matches(sel) {
      return sel === '[data-testid="hatch-inline-approval-card"]' &&
        this.attrs["data-testid"] === "hatch-inline-approval-card";
    }
    closest(sel) {
      let node = this;
      while (node) {
        if (sel.includes("hatch-inline") && node.matches(sel)) return node;
        node = node.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (sel.includes("button") && child.tagName === "BUTTON") out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }
  const body = new El("body");
  const cardEl = new El("div", "Allow Muse to open example.com?",
    { "data-testid": "hatch-inline-approval-card" });
  cardEl.add(new El("button", "Allow"));
  cardEl.add(new El("button", "Deny"));
  body.add(cardEl);

  let now = 1_000_000;
  let findCount = 0;
  let enabledFlag = true;
  const sent = [];
  const idleQueue = [];
  let mutationCb = null;
  const sandbox = {
    document: {
      body,
      documentElement: body,
      readyState: "complete",
      hidden: true, // hidden to tray from the start
      querySelectorAll: (sel) => { if (sel.includes("button")) findCount++; return body.querySelectorAll(sel); },
    },
    location: { pathname: "/chat/abc" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    setTimeout: (fn) => { fn(); return 0; },
    requestIdleCallback: (fn, opts) => { idleQueue.push([fn, opts]); return idleQueue.length; },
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
  sandbox.__enabled = () => enabledFlag;
  vm.createContext(sandbox);
  vm.runInContext(
    `${core}\nfunction enabled() { return __enabled(); }\n` +
      `function send(kind, payload) { sent.push([kind, payload]); }\n` +
      `var lastSentAt = {};\n${chunk}`,
    sandbox,
  );
  assert.equal(typeof sandbox.__museDeckAutoApprovePoke, "function");

  // Poke scans synchronously in a hidden page — no idle wait,
  // and the card is reported for the native decision.
  sandbox.__museDeckAutoApprovePoke();
  assert.equal(findCount, 1, "poke scans immediately while hidden");
  assert.equal(idleQueue.length, 0, "poke must not ride requestIdleCallback");
  assert.equal(sent.filter(([k]) => k === "card").length, 1, "card reported from tray");

  // Hidden cadence still bounds cost: an immediate re-poke is
  // throttled even with a DOM mutation.
  mutationCb();
  now += 1500;
  sandbox.__museDeckAutoApprovePoke();
  assert.equal(findCount, 1, "hidden 4s floor respected by poke");
  now += 3000; // 4.5s since last scan
  sandbox.__museDeckAutoApprovePoke();
  assert.equal(findCount, 2, "poke scans again after the hidden floor");

  // Opted out: poke is inert.
  enabledFlag = false;
  mutationCb();
  now += 20000;
  sandbox.__museDeckAutoApprovePoke();
  assert.equal(findCount, 2, "opted-out account is never scanned by poke");
  ok("poke: synchronous hidden scan, cadence-bounded, opt-out inert");
}

// ---- 5. Setting + tour copy EN/ID -----------------------------
{
  const label = entry("closeToTray");
  assert.match(label.en, /Keep auto-approve running in the tray/);
  assert.match(label.en, /close the window/);
  assert.match(label.id, /auto-approve/);
  assert.match(label.id, /tray/);
  assert.match(label.id, /ditutup/);
  const note = entry("closeToTrayNote");
  for (const [lang, text, quit, battery] of [
    ["en", note.en, /Quit fully \(stop auto-approve\)/, /battery/],
    ["id", note.id, /Keluar sepenuhnya \(hentikan auto-approve\)/, /baterai/],
  ]) {
    assert.match(text, /auto-approve/, `note.${lang} names auto-approve`);
    assert.match(text, /RAM/, `note.${lang} states RAM cost`);
    assert.match(text, battery, `note.${lang} states battery cost`);
    assert.match(text, quit, `note.${lang} explains full quit`);
    assert.match(text, /tray/, `note.${lang} mentions tray`);
    // macOS/Linux: menu Show restores, left-click does not.
    assert.match(
      text,
      /Show Muse Deck|Tampilkan Muse Deck/,
      `note.${lang} names tray menu Show`,
    );
    assert.doesNotMatch(
      text,
      /left-clicking the tray icon \(or|klik kiri ikon tray \(atau/,
      `note.${lang} must not claim left-click restores everywhere`,
    );
    // Windows anti-throttling cost applies to background
    // accounts generally, not only in the tray.
    assert.match(text, /Windows/, `note.${lang} names Windows cost scope`);
    assert.match(
      text,
      /background accounts generally|akun latar secara umum/,
      `note.${lang} states general background cost`,
    );
  }
  const unavailable = entry("closeToTrayUnavailable");
  assert.match(unavailable.en, /No tray icon/);
  assert.match(unavailable.en, /never hide invisibly/);
  assert.match(unavailable.id, /tray/);
  assert.match(unavailable.id, /tanpa terlihat/);
  // Static HTML fallback agrees with the i18n label/notes.
  assert.match(html, /id="set-close-tray"/);
  assert.match(html, /data-i18n="closeToTray">Keep auto-approve running in the tray/);
  assert.match(html, /id="close-tray-note" data-i18n="closeToTrayNote"/);
  assert.match(html, /id="close-tray-unavailable" data-i18n="closeToTrayUnavailable"/);
  ok("toggle label + note + no-tray warning: EN/ID, cost and Quit stated");
}
{
  const title = entry("tourTrayTitle");
  assert.match(title.en, /tray/i);
  assert.match(title.id, /tray/i);
  const body = entry("tourTrayBody");
  for (const [lang, text, battery] of [
    ["en", body.en, /battery/],
    ["id", body.id, /baterai/],
  ]) {
    assert.match(text, /auto-approve/, `tour.${lang} names auto-approve`);
    assert.match(text, /RAM/, `tour.${lang} states RAM cost`);
    assert.match(text, battery, `tour.${lang} states battery cost`);
    assert.match(text, /Quit fully|Keluar sepenuhnya/, `tour.${lang} explains Quit`);
  }
  assert.match(body.en, /off by default/);
  assert.match(body.id, /Bawaan-nya mati/);
  assert.match(body.en, /Show Muse Deck/);
  assert.match(body.id, /Tampilkan Muse Deck/);
  assert.doesNotMatch(body.en, /^Left-click the tray icon/m);
  assert.match(body.en, /background accounts generally/);
  assert.match(body.id, /akun latar secara umum/);
  // Step exists in the regular tour AND what's-new, pointing at
  // the real toggle in the settings panel.
  const tourBlock = main.match(/const TOUR_STEPS: TourStep\[\] = \[([\s\S]*?)\n\];/)?.[1] ?? "";
  const whatsBlock = main.match(/const WHATS_NEW_STEPS: TourStep\[\] = \[([\s\S]*?)\n\];/)?.[1] ?? "";
  for (const [name, block] of [["tour", tourBlock], ["whats-new", whatsBlock]]) {
    assert.ok(block.includes('titleKey: "tourTrayTitle"'), `${name} missing tray step`);
    assert.ok(block.includes('target: "#set-close-tray"'), `${name} tray step target`);
    assert.ok(block.includes('panel: "settings"'), `${name} tray step panel`);
  }
  ok("tour step EN/ID in regular + what's-new, points at the real toggle");
}

// ---- 6. Docs: tray restore + Windows cost + Android ----------
// No stale "Android is unchanged" line: Android keep-alive has
// its own section with Stop/cost/limits, and the tray section
// names menu Show + the general Windows background cost.
assert.doesNotMatch(docs, /Android is unchanged/);
assert.match(docs, /## Keep running in background \(Android\)/);
assert.match(docs, /Show Muse Deck/);
assert.match(docs, /background accounts generally/);
assert.match(docs, /nothing clicks after\s+Stop/);
assert.match(docs, /force-stop/i);
ok("docs: menu-Show restore, Windows cost scope, Android section");

console.log(`\nALL ${passed} CHECKS PASSED`);
