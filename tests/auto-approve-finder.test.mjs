// Behavioural test for the auto-approve page finder core:
// connector cards inline in the transcript, action-labelled
// buttons (incl. Pay/Delete/Hapus/Bayar), Allow-once preference,
// combined marked cards, Always-allow-only, fake-card guards.
// Run: node tests/auto-approve-finder.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rust = readFileSync(join(root, "src-tauri/src/autoapprove.rs"), "utf8");
const core = rust.split('const PAGE_CORE: &str = r#"')[1].split('"#;')[0];

// Minimal DOM: elements with parent/children, text, attributes.
class El {
  constructor(tag, text = "", attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.ownText = text;
    this.attrs = attrs;
    this.children = [];
    this.parentElement = null;
    this.disabled = false;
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
    return [{}];
  }
  getBoundingClientRect() {
    return { width: 80, height: 32 };
  }
  matches(selector) {
    if (selector === '[data-testid="hatch-inline-approval-card"]') {
      return this.attrs["data-testid"] === "hatch-inline-approval-card";
    }
    return false;
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (selector === '[role="log"]' && node.attrs.role === "log") return node;
      if (
        selector === '[data-testid="hatch-inline-approval-card"]' &&
        node.matches(selector)
      ) {
        return node;
      }
      node = node.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (selector.includes("button") && child.tagName === "BUTTON") {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function runFinder(body) {
  const document = {
    body,
    documentElement: body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const sandbox = {
    document,
    location: { pathname: "/chat/abc" },
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
    }),
  };
  vm.createContext(sandbox);
  vm.runInContext(`${core}\nthis.__find = findCards;`, sandbox);
  return sandbox.__find();
}

const btn = (text) => new El("button", text);
const card = (text, buttons, attrs = {}) => {
  const el = new El("div", text, attrs);
  for (const b of buttons) el.add(b);
  return el;
};
const marked = { "data-testid": "hatch-inline-approval-card" };
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// 1. Marked connector card inline in the transcript, action
// labels (the reported failure: connector approvals ignored).
{
  const body = new El("body");
  const log = body.add(new El("div", "", { role: "log" }));
  const send = btn("Send");
  log.add(
    card("Send email via Gmail to the team?", [send, btn("Don't send")], marked),
  );
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, send);
  ok("marked connector card in transcript, Send/Don't send");
}

// 2. Unmarked action pair needs explicit approval wording.
{
  const body = new El("body");
  body.add(card("Send email via Gmail?", [btn("Send"), btn("Don't send")]));
  assert.equal(runFinder(body).length, 0);
  const body2 = new El("body");
  body2.add(
    card("Muse needs approval to send email via Gmail", [
      btn("Send"),
      btn("Don't send"),
    ]),
  );
  assert.equal(runFinder(body2).length, 1);
  ok("unmarked action pair gated on approval wording");
}

// 3. Fork: Always allow (standing grant) beats Allow once in the same card.
{
  const body = new El("body");
  const once = btn("Allow once");
  const always = btn("Always allow");
  body.add(
    card(
      "Allow Muse to open example.com?",
      [always, once, btn("Deny")],
      marked,
    ),
  );
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, always);
  assert.equal(found[0].rank, 3);
  ok("always allow preferred over allow once (fork)");
}

// 4. Combined marked card (two items, two Deny): one entry,
// lowest-rank allow, fingerprint over the whole root text.
{
  const body = new El("body");
  const first = btn("Allow");
  body.add(
    card(
      "Ren needs approval to continue: send email, post update",
      [first, btn("Deny"), btn("Allow"), btn("Deny")],
      marked,
    ),
  );
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, first);
  // Approving one item changes the text -> new fingerprint, so
  // the next item re-reports instead of being one-click-blocked.
  const body2 = new El("body");
  body2.add(
    card(
      "Ren needs approval to continue: post update",
      [btn("Allow"), btn("Deny")],
      marked,
    ),
  );
  assert.notEqual(runFinder(body2)[0].fingerprint, found[0].fingerprint);
  ok("combined marked card: one entry, next item re-reports");
}

// 5. Composer Send next to Cancel is not an approval card.
{
  const body = new El("body");
  body.add(card("Message Muse", [btn("Send"), btn("Cancel")]));
  assert.equal(runFinder(body).length, 0);
  ok("composer send/cancel ignored");
}

// 6. Plain Allow/Deny in transcript without marker or strong
// wording stays ignored (chat-history lookalike).
{
  const body = new El("body");
  const log = body.add(new El("div", "", { role: "log" }));
  log.add(card("Allow this? Allow Deny", [btn("Allow"), btn("Deny")]));
  assert.equal(runFinder(body).length, 0);
  ok("unmarked transcript lookalike ignored");
}

// 7. Nested combined card: per-item rows inside one marked
// root (2 Deny in root) -> one entry, first lowest-rank item.
{
  const body = new El("body");
  const root = card("Ren needs approval to continue", [], marked);
  const send = btn("Send");
  root.add(card("Send email via Gmail", [send, btn("Don't send")]));
  root.add(card("Post to Threads", [btn("Post"), btn("Cancel")]));
  body.add(root);
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, send);
  ok("nested combined marked card: lowest-rank item first");
}

// 8. Allow once in footer + Always allow on marked root:
// one entry, fork prefers Always allow.
{
  const body = new El("body");
  const once = btn("Allow once");
  const always = btn("Always allow");
  const root = card("Allow Muse to open example.com?", [always], marked);
  root.add(card("", [once, btn("Deny")]));
  body.add(root);
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, always);
  ok("nested always-allow beats allow-once (fork)");
}

// 9. Transcript widget with generic labels is not a card.
{
  const body = new El("body");
  const log = body.add(new El("div", "", { role: "log" }));
  log.add(
    card("Muse wants to check your Gmail inbox", [
      btn("Continue"),
      btn("Cancel"),
    ]),
  );
  assert.equal(runFinder(body).length, 0);
  ok("transcript continue/cancel widget ignored");
}

// 10. Read-action labels on a marked connector card are found
// (Search / Don't search), so the read-only smart tier can work.
{
  const body = new El("body");
  const log = body.add(new El("div", "", { role: "log" }));
  const search = btn("Search");
  log.add(
    card("Search Gmail for the invoice?", [search, btn("Don't search")], marked),
  );
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, search);
  ok("marked read-action connector card, Search/Don't search");
}

// 11. Combined shape with ONE Deny but per-item Allow buttons:
// still one entry (first lowest-rank), whole-root fingerprint.
{
  const body = new El("body");
  const first = btn("Allow once");
  body.add(
    card(
      "Ren needs approval: send email and post update",
      [first, btn("Allow once"), btn("Deny")],
      marked,
    ),
  );
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, first);
  ok("combined one-deny many-allow card: one entry");
}

// 12. Adversarial: Always-allow ONLY on a marked card is a
// reportable rank-3 card (ALL mode clicks it; legacy gates it).
{
  const body = new El("body");
  const always = btn("Always allow");
  body.add(
    card("Allow Muse to open example.com?", [always, btn("Deny")], marked),
  );
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, always);
  assert.equal(found[0].rank, 3);
  ok("always-allow-only marked card reported at rank 3");
}

// 13. Adversarial: money/destructive action labels EN + ID on
// marked cards (the autopost-still-gated complaint class).
for (const [text, allow, deny] of [
  ["Pay Rp150.000 for this order?", "Pay", "Cancel"],
  ["Checkout and place the order?", "Checkout", "Cancel"],
  ["Delete all files in this folder?", "Delete", "Cancel"],
  ["Transfer funds to this account?", "Transfer", "Cancel"],
  ["Subscribe to the paid plan?", "Subscribe", "Cancel"],
  ["Run this command now?", "Run", "Cancel"],
  ["Hapus semua data ini?", "Hapus", "Batal"],
  ["Bayar tagihan ini sekarang?", "Bayar", "Batal"],
  ["Beli barang ini?", "Beli", "Batal"],
  ["Konfirmasi pembayaran ini?", "Konfirmasi", "Batal"],
  ["Lanjutkan proses ini?", "Lanjut", "Batal"],
  ["Jalankan perintah ini?", "Jalankan", "Batal"],
  ["Unggah file ini ke Drive?", "Unggah", "Batal"],
  ["Berlangganan paket berbayar?", "Berlangganan", "Batal"],
  ["Pesan tiket ini sekarang?", "Pesan", "Batal"],
  ["Proceed with this action?", "Proceed", "No"],
  ["Yes, do it?", "Yes", "No"],
  ["Ya, lakukan ini?", "Ya", "Tidak"],
]) {
  const body = new El("body");
  const allowBtn = btn(allow);
  body.add(card(text, [allowBtn, btn(deny)], marked));
  const found = runFinder(body);
  assert.equal(found.length, 1, text);
  assert.equal(found[0].allowBtn, allowBtn, text);
}
ok("money/destructive action labels EN+ID found on marked cards");

// 14. Adversarial: the same labels UNMARKED without approval
// wording are not cards (fake card / page widget), and an
// unmarked combined container (2 Deny) stays strict.
{
  const body = new El("body");
  body.add(card("Pay Rp150.000 for this order?", [btn("Pay"), btn("Cancel")]));
  assert.equal(runFinder(body).length, 0);
  const body2 = new El("body");
  const log = body2.add(new El("div", "", { role: "log" }));
  log.add(
    card("Delete all files? Delete Cancel", [btn("Delete"), btn("Cancel")]),
  );
  assert.equal(runFinder(body2).length, 0);
  const body3 = new El("body");
  body3.add(
    card(
      "Muse needs approval: send email, post update",
      [btn("Allow"), btn("Deny"), btn("Allow"), btn("Deny")],
    ),
  );
  assert.equal(runFinder(body3).length, 0);
  ok("unmarked fake/combined cards stay strict");
}

// 15. Adversarial: marked root with Allow but NO Deny is not a
// pair; fork prefers Always allow over Pay in the same card.
{
  const body = new El("body");
  body.add(card("Allow Muse to pay now?", [btn("Pay")], marked));
  assert.equal(runFinder(body).length, 0);
  const body2 = new El("body");
  const log = body2.add(new El("div", "", { role: "log" }));
  const pay = btn("Pay");
  log.add(
    card(
      "Pay for this order?",
      [btn("Always allow"), pay, btn("Cancel")],
      marked,
    ),
  );
  const found = runFinder(body2);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn.innerText, "Always allow");
  assert.equal(found[0].rank, 3);
  ok("no-deny marked root ignored; fork prefers always allow");
}


// 16. Navigation/details buttons must not steal the click from
// Always allow; Send/Post (autopost) keep rank 2; a lone
// navigation action is still a rank-4 candidate.
{
  const cases = [
    // [buttons, expected label, expected rank]
    [["View details", "Always allow", "Deny"], "Always allow", 3],
    [["Check details", "Always allow", "Deny"], "Always allow", 3],
    [["Read more", "Always allow", "Deny"], "Always allow", 3],
    [["View", "Always allow", "Deny"], "Always allow", 3],
    [["Read", "Always allow", "Deny"], "Always allow", 3],
    [["Open", "Always allow", "Deny"], "Always allow", 3],
    [["Check", "Always allow", "Deny"], "Always allow", 3],
    [["Lihat detail", "Always allow", "Deny"], "Always allow", 3],
    [["Send", "Always allow", "Cancel"], "Always allow", 3],
    [["Post", "Always allow", "Cancel"], "Always allow", 3],
    [["View", "Deny"], "View", 4],
    [["Check", "Don't check"], "Check", 4],
  ];
  for (const [labels, expected, rank] of cases) {
    const body = new El("body");
    const buttons = labels.map(btn);
    body.add(card("Muse needs approval to continue with this", buttons, marked));
    const found = runFinder(body);
    assert.equal(found.length, 1, labels.join("/"));
    assert.equal(found[0].allowBtn.ownText, expected, labels.join("/"));
    assert.equal(found[0].rank, rank, labels.join("/"));
  }
  // Pure details/more is never an approval button.
  for (const label of ["Details", "More details", "Learn more", "Selengkapnya"]) {
    const body = new El("body");
    body.add(card("Muse needs approval to continue", [btn(label), btn("Deny")], marked));
    assert.equal(runFinder(body).length, 0, label);
  }
  // Unmarked navigation action still needs strong prose context.
  const body = new El("body");
  body.add(card("Muse needs approval to view your Gmail inbox", [btn("View"), btn("Deny")]));
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].rank, 4);
  ok("view/details never outranks Always allow; Send/Post rank 2; nav rank 4");
}

// 17. Delete / Keep is a pair (Keep is a Deny label).
{
  const body = new El("body");
  const del = btn("Delete");
  body.add(card("Delete all files in this folder?", [del, btn("Keep")], marked));
  const found = runFinder(body);
  assert.equal(found.length, 1);
  assert.equal(found[0].allowBtn, del);
  ok("Delete/Keep recognised");
}

// 18. Combined marked card cap raised to 32 buttons.
{
  const make = (pairs) => {
    const body = new El("body");
    const buttons = [];
    for (let i = 0; i < pairs; i++) buttons.push(btn("Allow"), btn("Deny"));
    body.add(card("Muse needs approval for these items", buttons, marked));
    return runFinder(body);
  };
  assert.equal(make(10).length, 1, "20-button combined card found");
  assert.equal(make(16).length, 1, "32-button combined card found");
  assert.equal(make(17).length, 0, "34-button root still refused");
  ok("combined marked cap is 32 buttons");
}

// 19. Fake unmarked widget: approval context must be prose
// outside the button labels, not the Allow button itself.
{
  for (const text of [
    "Choose one option to continue here",
    "Pick what happens next please now",
    "Widget settings for this page section",
  ]) {
    const body = new El("body");
    body.add(card(text, [btn("Allow"), btn("Deny")]));
    assert.equal(runFinder(body).length, 0, text);
  }
  const body = new El("body");
  body.add(card("Choose one option to continue here", [btn("Approve"), btn("Deny")]));
  assert.equal(runFinder(body).length, 0, "Approve label alone is not context");
  // Real prose context still passes, even when the prose word
  // is the same as the button label.
  const body2 = new El("body");
  body2.add(card("Allow Muse to open example.com?", [btn("Allow"), btn("Deny")]));
  assert.equal(runFinder(body2).length, 1);
  const body3 = new El("body");
  body3.add(card("Izinkan Muse membuka example.com?", [btn("Izinkan"), btn("Tolak")]));
  assert.equal(runFinder(body3).length, 1);
  ok("unmarked context must be prose outside button labels");
}

// 20. Fingerprint: every number is meaning (short AND long —
// a repeat card differing only in a long order id is a new
// card); only clock times are masked; button count included.
{
  const fpOfRaw = (text, buttons = [btn("Allow"), btn("Deny")]) => {
    const body = new El("body");
    body.add(card(text, buttons, marked));
    return runFinder(body)[0].fingerprint;
  };
  // Base fingerprint only: instance suffix differs per element.
  const fpOf = (text, buttons) =>
    fpOfRaw(text, buttons).split("-")[0];
  assert.notEqual(
    fpOf("Approve 2 items for the team today"),
    fpOf("Approve 3 items for the team today"),
    "combined count change re-reports",
  );
  assert.notEqual(
    fpOf("Approve order 123 for the team"),
    fpOf("Approve order 124 for the team"),
    "repeat card with a new short number is a new card",
  );
  assert.notEqual(
    fpOf("Approve order 123456 for the team"),
    fpOf("Approve order 123457 for the team"),
    "repeat card with a new long number is a new card",
  );
  assert.notEqual(
    fpOf("Approve item 1234567890 for the team"),
    fpOf("Approve item 1234567899 for the team"),
    "long ids are meaning, never masked",
  );
  assert.equal(
    fpOf("Approve item 1234567890 for the team"),
    fpOf("Approve item 1234567890 for the team"),
    "identical long id is the same card",
  );
  assert.equal(
    fpOf("Approve this at 10:15 today please"),
    fpOf("Approve this at 10:16 today please"),
    "clock time masked",
  );
  assert.notEqual(
    fpOf("Approve these items for the team"),
    fpOf("Approve these items for the team",
      [btn("Allow"), btn("Allow"), btn("Deny")]),
    "button count change re-reports",
  );
  ok("fingerprint keeps all numbers, masks only clock, counts buttons");
}

// 21. Scan lifecycle: an identical repeat card after Gone is
// reported again (clicked/throttle state cleared on Gone), and
// a combined card whose text changes re-reports under its new
// fingerprint while the old one is still clicked.
{
  const scanSrc = rust
    .split("  var lastSentAt = {{}};")[1]
    .split("  window.__museDeckAutoApproveScan = function")[0]
    .replaceAll("{{", "\u0001").replaceAll("}}", "\u0002")
    .replaceAll("\u0001", "{").replaceAll("\u0002", "}");
  const body = new El("body");
  const sent = [];
  const sandbox = {
    document: {
      body,
      documentElement: body,
      readyState: "complete",
      querySelectorAll: (sel) => body.querySelectorAll(sel),
    },
    location: { pathname: "/chat/abc" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    setTimeout: (fn) => { fn(); return 0; },
    console,
  };
  sandbox.window = sandbox;
  sandbox.sent = sent;
  sandbox.__museDeckAutoApproveClicked = {};
  vm.createContext(sandbox);
  vm.runInContext(
    `${core}\n` +
      `function enabled() { return true; }\n` +
      `function send(kind, payload) { sent.push([kind, payload]); }\n` +
      `var lastSentAt = {};\n${scanSrc}\nthis.__scan = scan;`,
    sandbox,
  );
  const addCard = (text) => {
    body.children = [];
    body.add(card(text, [btn("Allow"), btn("Deny")], marked));
  };
  addCard("Allow Muse to open example.com?");
  sandbox.__scan(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 1, "first report");
  const fp = sent[0][1].fingerprint;
  sandbox.__museDeckAutoApproveClicked[fp] = Date.now();
  sandbox.__museDeckAutoApproveClicked["c:" + fp.split("-")[0]] = Date.now();
  sandbox.__scan(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 1,
    "clicked card not re-reported while present");
  // Combined-style text change while old fingerprint clicked:
  // the changed card is a new fingerprint and re-reports.
  addCard("Allow Muse to open example.com and send the summary?");
  sandbox.__scan(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 2,
    "changed combined text re-reports");
  assert.ok(sent.some(([k, p]) => k === "gone" && p.fingerprint === fp),
    "old fingerprint reported gone");
  assert.equal(typeof sandbox.__museDeckAutoApproveClicked[fp], "number",
    "gone keeps clicked state until expiry");
  // Identical card recreated inside the clicked window: no
  // re-report (double-click guard). After expiry it reports.
  body.children = [];
  sandbox.__scan(true);
  addCard("Allow Muse to open example.com?");
  sandbox.__scan(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 2,
    "identical repeat inside clicked window held");
  sandbox.__museDeckAutoApproveClicked[fp] = Date.now() - 61000;
  sandbox.__museDeckAutoApproveClicked["c:" + fp.split("-")[0]] =
    Date.now() - 61000;
  sandbox.__scan(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 3,
    "identical repeat after clicked expiry re-reports");
  ok("scan: gone keeps clicked until expiry, then repeat re-reports");
}

// 22. Always-allow synonyms are rank 3 standing grants, never
// the narrow rank-1 Allow they start with; a plain Allow in
// the same card still beats them, Allow once beats all.
{
  for (const label of [
    "Allow always",
    "Approve always",
    "Izinkan selalu",
    "Allow for all chats",
    "Always allow",
    "Selalu izinkan",
  ]) {
    const body = new El("body");
    const always = btn(label);
    body.add(
      card("Allow Muse to open example.com?", [always, btn("Deny")], marked),
    );
    const found = runFinder(body);
    assert.equal(found.length, 1, label);
    assert.equal(found[0].allowBtn, always, label);
    assert.equal(found[0].rank, 3, `${label} must rank 3, not 1`);
    // Fork: Always allow beats plain Allow and Allow once too.
    for (const narrow of ["Allow", "Allow once"]) {
      const body2 = new El("body");
      const narrowBtn = btn(narrow);
      const alwaysBtn = btn(label);
      body2.add(
        card(
          "Allow Muse to open example.com?",
          [alwaysBtn, narrowBtn, btn("Deny")],
          marked,
        ),
      );
      const found2 = runFinder(body2);
      assert.equal(found2[0].allowBtn, alwaysBtn, `${label} beats ${narrow} (fork)`);
      assert.equal(found2[0].rank, 3, narrow);
    }
  }
  ok("always-allow synonyms rank 3 before plain allow");
}

// 23. Toggle off/on: a scan that finds the feature off forgets
// clicked/throttle/present, so the identical card re-reports
// after opt-in instead of stalling on the pre-toggle click.
{
  const scanSrc = rust
    .split("  var lastSentAt = {{}};")[1]
    .split("  window.__museDeckAutoApproveScan = function")[0]
    .replaceAll("{{", "\u0001").replaceAll("}}", "\u0002")
    .replaceAll("\u0001", "{").replaceAll("\u0002", "}");
  const body = new El("body");
  const sent = [];
  const sandbox = {
    document: {
      body,
      documentElement: body,
      readyState: "complete",
      querySelectorAll: (sel) => body.querySelectorAll(sel),
    },
    location: { pathname: "/chat/abc" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    setTimeout: (fn) => { fn(); return 0; },
    console,
  };
  sandbox.window = sandbox;
  sandbox.sent = sent;
  sandbox.__museDeckAutoApproveClicked = {};
  sandbox.__on = true;
  vm.createContext(sandbox);
  vm.runInContext(
    `${core}\n` +
      `function enabled() { return __on; }\n` +
      `function send(kind, payload) { sent.push([kind, payload]); }\n` +
      `var lastSentAt = {};\n${scanSrc}\nthis.__scan = scan;`,
    sandbox,
  );
  body.add(
    card("Allow Muse to open example.com?", [btn("Allow"), btn("Deny")], marked),
  );
  sandbox.__scan(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 1, "first report");
  const fp = sent[0][1].fingerprint;
  sandbox.__museDeckAutoApproveClicked[fp] = true;
  sandbox.__scan(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 1,
    "clicked card not re-reported while on");
  // Toggle off (card disappears meanwhile), then back on: the
  // identical repeat must report again immediately.
  sandbox.__on = false;
  sandbox.__scan(true);
  assert.equal(
    Object.keys(sandbox.__museDeckAutoApproveClicked).length, 0,
    "off scan clears clicked state");
  sandbox.__on = true;
  sandbox.__scan(true);
  assert.equal(sent.filter(([k]) => k === "card").length, 2,
    "identical repeat after toggle re-reports");
  ok("scan: toggle off clears clicked/throttle, repeat re-reports");
}

// 24. Long-card fingerprint binds the FULL text + length,
// not the capped summary: marked cards differing only past
// the 4000-char summary cap (same length, tail-only change;
// and length-only change), and unmarked cards differing only
// in the middle the head/tail summary drops, must not share
// one fingerprint (the second would stall behind the first
// card's clicked state).
{
  const filler = (n) => "lorem ipsum dolor sit amet ".repeat(Math.ceil(n / 27)).slice(0, n);
  const markedFp = (text) => {
    const body = new El("body");
    body.add(card(text, [btn("Allow"), btn("Deny")], marked));
    const found = runFinder(body);
    assert.equal(found.length, 1);
    assert.ok(found[0].text.length <= 4000, "summary stays capped");
    return found[0].fingerprint.split("-")[0];
  };
  const head = `Allow Muse to send this long report? ${filler(4100)}`;
  assert.notEqual(
    markedFp(`${head} recipient alpha`),
    markedFp(`${head} recipient omega`),
    "marked tail past the 4000 cap is fingerprint meaning",
  );
  assert.notEqual(
    markedFp(head),
    markedFp(`${head} plus one more recipient`),
    "marked full length is fingerprint meaning",
  );
  assert.equal(markedFp(head), markedFp(head), "identical long card, same fingerprint");

  const unmarkedFp = (middle) => {
    const body = new El("body");
    body.add(card(
      `Allow Muse to open example.com? ${filler(700)} ${middle} ${filler(700)}`,
      [btn("Allow"), btn("Deny")],
    ));
    const found = runFinder(body);
    assert.equal(found.length, 1);
    return found[0].fingerprint.split("-")[0];
  };
  assert.notEqual(
    unmarkedFp("recipient alpha"),
    unmarkedFp("recipient omega"),
    "unmarked middle past the head/tail summary is fingerprint meaning",
  );
  ok("long-card fingerprint binds full text + length, summary stays capped");
}

// 24. Browser upload/permission trio, unmarked inside the
// transcript (reported: ID card never auto-approved). Exact
// Allow once + Always allow + Deny shape passes with upload/
// izin prose or a site; a plain pair or a context-free trio
// in history stays refused.
{
  const trioId = () => [btn("Izinkan sekali"), btn("Selalu izinkan"), btn("Tolak")];
  const prose = "Unggah file laporan.pdf ke example.com? Muse ingin mengunggah file ini melalui browser.";
  const inLog = (text, buttons) => {
    const body = new El("body");
    body.add(new El("div", "", { role: "log" })).add(card(text, buttons));
    return runFinder(body);
  };
  const found = inLog(prose, trioId());
  assert.equal(found.length, 1, "ID upload trio in transcript found");
  assert.equal(found[0].rank, 3, "fork clicks Selalu izinkan");
  assert.equal(found[0].allowBtn.innerText, "Selalu izinkan");
  const en = inLog(
    "Upload report.pdf to example.com? Muse wants to upload this file in the browser.",
    [btn("Allow once"), btn("Always allow"), btn("Deny")],
  );
  assert.equal(en.length, 1, "EN upload trio in transcript found");
  assert.equal(en[0].allowBtn.innerText, "Always allow");
  // Outside the transcript the same trio + unggah prose passes.
  const body = new El("body");
  body.add(card(prose, trioId()));
  assert.equal(runFinder(body).length, 1, "ID trio outside log");
  // Guards: pair-only in log, trio without context/site, and
  // trio plus an action verb all stay refused.
  assert.equal(inLog(prose, [btn("Izinkan sekali"), btn("Tolak")]).length, 0,
    "pair-only in log refused");
  assert.equal(inLog("Choose one option to continue here now", trioId()).length, 0,
    "context-free trio in log refused");
  assert.equal(inLog(prose, [...trioId(), btn("Kirim")]).length, 0,
    "trio plus action verb refused");
  // Trio split across sibling rows: climb past the first
  // Deny row so Allow once wins, never Always alone.
  const nested = new El("body");
  const log = nested.add(new El("div", "", { role: "log" }));
  const outer = log.add(new El("div", prose));
  const row1 = outer.add(new El("div"));
  row1.add(btn("Izinkan sekali"));
  row1.add(btn("Tolak"));
  const row2 = outer.add(new El("div"));
  row2.add(btn("Selalu izinkan"));
  const nestedFound = runFinder(nested);
  assert.equal(nestedFound.length, 1, "nested trio one card");
  assert.equal(nestedFound[0].allowBtn.innerText, "Selalu izinkan",
    "fork nested trio clicks always allow");
  ok("unmarked upload trio ID/EN in transcript, fake guards hold");
}

console.log(`\nALL ${passed} CHECKS PASSED`);
