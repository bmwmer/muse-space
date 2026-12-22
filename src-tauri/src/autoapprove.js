// Auto-approve page script. Injected into account webviews only (never
// sign-in popups), on every page load. It is self-gating: nothing is
// clicked unless Rust has pushed `__museDeckAutoApprove.enabled = true`
// for the current page (the setting is off by default).
//
// Safety rules, each one deliberate:
// - Only muse.ai (or the loopback smoke-test home) is touched.
// - An approve button is clicked only when the smallest surrounding card
//   also holds a deny button, and the card talks about approval. A lone
//   "Allow" (cookie banner, menu item) is never clicked.
// - Cards about microphone/camera/location/notifications are skipped:
//   media access is decided by the native permission handler, and a
//   page-level click must never grant it behind the user's back.
// - Deny is only ever classified, never clicked.
// - One click per pass with a cooldown, so a re-rendering prompt cannot
//   turn into a click loop.
(function () {
  var host = location.hostname.toLowerCase();
  var onMuse = host === "muse.ai" || host.endsWith(".muse.ai");
  var onLoopback = host === "127.0.0.1" || host === "localhost";
  if (!onMuse && !onLoopback) return;
  if (window.__museDeckAutoApproveRunner) return;
  window.__museDeckAutoApproveRunner = true;

  var cfg = window.__museDeckAutoApprove || {};
  cfg.enabled = cfg.enabled === true;
  // Epoch ms until Rust's hourly cap lifts (0 = not paused). The script
  // keeps its interval running, so it resumes by itself when it passes.
  cfg.pausedUntil = Number(cfg.pausedUntil) || 0;
  window.__museDeckAutoApprove = cfg;

  var SIGNAL = "/__muse-deck-approve/clicked";
  var BTN = 'button, [role="button"], input[type="button"], input[type="submit"]';
  var DIALOG = '[role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  var ALLOW_ALL = /^(allow all|always allow|allow always|allow everything|allow for all|allow for this chat|allow all (sites|actions|requests)|yes,? allow all|izinkan semua|setujui semua)\b/;
  var ALLOW = /^(allow|allow once|allow this time|allow access|yes,? allow|approve|approve once|accept|setujui|izinkan|terima)\b/;
  var DENY = /^(deny|don'?t allow|do not allow|block|reject|decline|not now|no thanks|cancel|tolak|batalkan|jangan izinkan)\b/;
  // Muse's real approval card (seen in the field) says only
  // "Allow"/"Deny" with no "approval" word, so an exact allow label is
  // enough when the deny sibling and the safety checks agree.
  var EXACT_APPROVAL = /^(approve|approve once|allow|allow once|accept|approve all|allow all|accept all|izinkan|setujui|terima)$/;
  var APPROVAL = /(approv|permission|persetujuan|perizinan|proceed|confirm|run anyway|command|tool call)/i;
  var UNSAFE = /(microphone|camera|location|geolocation|notification|clipboard|mikrofon|kamera|lokasi|notifikasi|papan klip)/i;
  // Cookie/consent banners also pair Accept with Reject: never touch them.
  var CONSENT = /(cookie|consent|privacy policy|gdpr|kuki|persetujuan privasi)/i;

  var clicked = new WeakSet();
  var lastClickAt = 0;
  var scanTimer = null;

  function norm(value) {
    return String(value || "")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function labelOf(el) {
    var raw = (el.getAttribute && (el.getAttribute("aria-label") || el.title)) || "";
    if (!raw && el.querySelector) {
      var sr = el.querySelector('.sr-only, [class*="sr-only"]');
      if (sr) raw = sr.textContent || "";
    }
    if (!raw) raw = el.innerText || el.textContent || el.value || "";
    return norm(raw);
  }

  function visible(el) {
    if (!el.isConnected) return false;
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
    var rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    var style = getComputedStyle(el);
    return (
      style.visibility !== "hidden" &&
      style.display !== "none" &&
      style.pointerEvents !== "none" &&
      Number(style.opacity) > 0.05
    );
  }

  function classify(btn) {
    var label = labelOf(btn);
    if (!label || label.length > 60) return null;
    if (ALLOW_ALL.test(label)) return "all";
    if (ALLOW.test(label)) return "once";
    if (DENY.test(label)) return "deny";
    return null;
  }

  // Buttons in the light DOM plus every open shadow root (Muse can
  // render parts of its panel in shadow DOM). Bounded: a huge page must
  // not turn the 2s scan into a CPU hog.
  function allButtons(root, out) {
    var list = root.querySelectorAll(BTN);
    for (var i = 0; i < list.length; i++) out.push(list[i]);
    var nodes = root.querySelectorAll("*");
    for (var n = 0; n < nodes.length && n < 4000 && out.length < 400; n++) {
      if (nodes[n].shadowRoot) allButtons(nodes[n].shadowRoot, out);
    }
    return out;
  }

  // Smallest ancestor that also holds a deny button. Walking stops at
  // body/html and gives up on containers with too many buttons, so a
  // page-wide wrapper can never be mistaken for one approval card.
  function findCard(btn) {
    var node = btn.parentElement;
    for (var depth = 0; node && depth < 10; depth++, node = node.parentElement) {
      if (node === document.body || node === document.documentElement) return null;
      var buttons = allButtons(node, []);
      if (buttons.length > 12) return null;
      for (var i = 0; i < buttons.length; i++) {
        if (buttons[i] !== btn && classify(buttons[i]) === "deny") return node;
      }
    }
    return null;
  }

  function realClick(el) {
    var opts = { bubbles: true, cancelable: true, composed: true, view: window };
    try {
      el.dispatchEvent(new PointerEvent("pointerdown", opts));
      el.dispatchEvent(new MouseEvent("mousedown", opts));
      el.dispatchEvent(new PointerEvent("pointerup", opts));
      el.dispatchEvent(new MouseEvent("mouseup", opts));
    } catch (e) {}
    el.click();
  }

  function scan() {
    scanTimer = null;
    if (!cfg.enabled) return;
    // Hourly cap reached: Rust pushed the end of the window. No
    // scheduling here on purpose — the 2s interval retries, so the
    // script resumes by itself without a page reload.
    if (Date.now() < cfg.pausedUntil) return;
    if (Date.now() - lastClickAt < 800) return schedule(900);

    var target = null;
    var buttons = allButtons(document, []);
    for (var i = 0; i < buttons.length && i < 400; i++) {
      var btn = buttons[i];
      if (clicked.has(btn) || !visible(btn)) continue;
      var kind = classify(btn);
      if (kind !== "all" && kind !== "once") continue;
      var card = findCard(btn);
      if (!card) continue;
      var cardText = (card.innerText || "") + " " + (card.getAttribute("aria-label") || "");
      if (UNSAFE.test(cardText)) continue;
      if (CONSENT.test(cardText)) continue;
      var dialog = btn.closest ? btn.closest(DIALOG) : null;
      var dialogText = dialog ? dialog.innerText || "" : "";
      var label = labelOf(btn);
      // "Always allow"-style buttons are inherently persistent
      // consent, so they need no extra approval wording; one-time
      // buttons still need exact/contextual proof.
      if (
        kind !== "all" &&
        !APPROVAL.test(cardText) &&
        !APPROVAL.test(dialogText) &&
        !EXACT_APPROVAL.test(label)
      ) {
        continue;
      }
      target = btn;
      if (kind === "all") break;
    }
    if (!target) return;

    clicked.add(target);
    lastClickAt = Date.now();
    setTimeout(function () {
      if (!cfg.enabled || Date.now() < cfg.pausedUntil) return;
      if (!target.isConnected || !visible(target)) return;
      // Audited signal immediately before the click: the navigation is
      // denied by the embedder while this synchronous click still runs.
      try {
        location.assign(SIGNAL);
      } catch (e) {}
      realClick(target);
      schedule(900);
    }, 400);
  }

  function schedule(ms) {
    if (scanTimer) return;
    scanTimer = setTimeout(scan, ms || 150);
  }

  try {
    new MutationObserver(function () {
      schedule();
    }).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-hidden", "disabled"],
    });
  } catch (e) {}
  setInterval(function () {
    schedule(0);
  }, 2000);
  document.addEventListener("visibilitychange", function () {
    schedule(0);
  });
})();
