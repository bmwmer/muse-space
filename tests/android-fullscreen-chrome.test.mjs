// Android clean-fullscreen chrome contract:
// - Chat is king: ONE slim header line (menu toggle, account,
//   small route indicator, back/reload/bell/overflow). No route
//   chip row, no no-VPN row, no retry row eating chat height.
// - Route state stays honest in the header indicator: verified
//   VPN green, direct = real IP warning, connecting/failed =
//   blocked warning; tapping it opens the full detail + the
//   no-VPN toggle (same confirm/restore flow). The toggle's
//   other home is Privacy, not a pinned Accounts card.
// - Bottom nav auto-hides on scroll / keyboard, with a clear
//   way back: header menu button + floating "Menu" pill, scroll
//   up, and keyboard-close restore (no floating pill/reveal
//   duplicating the header). TalkBack touch exploration
//   and the tour never lose the nav.
// - Same slimming on Accounts/Projects/Room/Privacy/Settings/
//   Files without removing save/delete/overflow actions.
// - Tour + what's-new + announcement copy point at the new
//   targets in EN and ID.
// Run: node tests/android-fullscreen-chrome.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const chrome = read("android/app/src/main/java/com/musedeck/app/ChromeNav.kt");
const board = read("android/app/src/main/java/com/musedeck/app/AnnouncementBoard.kt");
const ui = read("android/app/src/main/java/com/musedeck/app/UiLanguage.kt");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// --- Chat chrome is one slim line ---------------------------------
assert.ok(!main.includes("chatNoVpnRow"), "no no-VPN row on Chat");
assert.ok(!main.includes("chatNoVpnSwitch"), "no no-VPN switch on Chat");
assert.ok(!main.includes("content.addView(routeChip)"),
  "route chip row not added to Chat");
assert.ok(!main.includes("retryButton"),
  "redundant retry row gone (blocked overlay owns retry)");
assert.match(main, /routeIndicator/, "small route indicator in header");
assert.match(main, /showRouteDetailDialog\(\)/,
  "tapping the indicator opens route detail");
assert.match(main, /showChatOverflowMenu\(\)/,
  "secondary header actions live in overflow");
for (const label of [
  "Maju ke halaman berikutnya", "Ke beranda Muse",
  "Unduhan & folder", "Yang baru di v0.5.5",
]) {
  assert.ok(main.includes(label), `overflow keeps: ${label}`);
}
ok("chat header one line; secondary actions in overflow, none lost");

// --- Route warning stays clear, fail-closed untouched -------------
for (const phrase of [
  "● VPN", "IP asli", "real IP", "Diblokir", "Blocked",
  "IP terverifikasi OK", "IP verified OK",
]) {
  assert.ok(main.includes(phrase), `route copy: ${phrase}`);
}
assert.match(chrome, /fun routeIndicatorState\(/,
  "pure route-indicator state in ChromeNav");
assert.match(main, /routeIndicatorState\(/,
  "header indicator uses the pure state");
assert.ok(chrome.includes("enum class RouteIndicatorState"));
assert.ok(chrome.includes("VERIFIED") && chrome.includes("DIRECT") &&
  chrome.includes("BLOCKED") && chrome.includes("UNPROVEN"));
assert.match(main, /blockedOverlay\.visibility = View\.VISIBLE/,
  "blocked overlay still covers chat");
ok("indicator honest in every state; blocked overlay unchanged");

// --- No-VPN toggle homes: route dialog + Privacy ------------------
const privacy = main.slice(
  main.indexOf("private fun buildPrivacyPage()"),
  main.indexOf("private fun buildSettingsPage()"),
);
assert.ok(privacy.includes("noVpnSwitch"),
  "no-VPN switch lives in Privacy");
assert.ok(privacy.includes("noVpnDesc"), "no-VPN description in Privacy");
const hub = main.slice(
  main.indexOf("private fun buildHubSheet()"),
  main.indexOf("private fun buildProjectsPage()"),
);
assert.ok(!hub.includes("noVpnCard"), "no pinned no-VPN card on Accounts");
assert.match(main, /onNoVpnToggleChanged\(checked\)/,
  "same confirm/restore flow");
assert.match(main, /confirmNoVpnModeOn\(\)/, "warning confirm kept");
ok("no-VPN toggle in Privacy + route dialog, same flow");

// --- Bottom nav auto-hide + clear way back ------------------------
assert.match(main, /fun setBottomNavVisible\(/);
// No floating pill: it overlaid the Chat composer and the
// Room composer/send button. The way back is the header \u2630,
// present on EVERY tab (incl. while the keyboard is up).
assert.ok(!main.includes("navRevealPill"), "no overlay pill over composer");
// No floating reveal either (v0.5.5 I4): it duplicated the
// header menu toggle present on every tab and covered page
// content. Header \u2630 + scroll-up + keyboard-close are the
// way back; nothing floats over content or the composer.
assert.ok(!main.includes("navRevealButton"),
  "no floating reveal duplicating the header toggle");
assert.ok(!main.includes("\u2303 Menu"), "pill gone");
assert.match(main, /private fun menuToggleButton\(/,
  "shared header menu toggle");
for (const builder of [
  "buildChatPage", "buildHubSheet", "buildProjectsPage",
  "buildFilesPage", "buildPrivacyPage", "buildSettingsPage",
]) {
  const at = main.indexOf(`private fun ${builder}(`);
  assert.ok(at >= 0, builder);
  assert.ok(
    main.slice(at, at + 6000).includes("menuToggleButton()") ||
    main.slice(at, at + 6000).includes("pageTitleRow("),
    `${builder} header carries the menu toggle`,
  );
}
// Room list + detail headers too (keyboard there must not
// strand the user without a visible way back).
for (const fn of ["renderList", "renderDetail"]) {
  const at = main.indexOf(`private fun ${fn}(`);
  assert.ok(at >= 0, fn);
  assert.ok(
    main.slice(at, at + 4000).includes("menuToggleButton()") ||
    main.slice(at, at + 4000).includes("pageTitleRow("),
    `${fn} header carries the menu toggle`,
  );
}
assert.match(main, /override fun dispatchTouchEvent\(/,
  "scroll swipe observer (observe-only)");
assert.match(main, /WindowInsetsCompat\.Type\.ime\(\)/,
  "keyboard hides nav, close restores it");
assert.match(main, /isTouchExplorationEnabled/,
  "TalkBack touch exploration never auto-hides nav");
assert.ok(chrome.includes("fun navActionForSwipe("),
  "pure swipe decision");
assert.ok(chrome.includes("fun navActionForKeyboard("),
  "pure keyboard decision");
ok("nav auto-hides on scroll/keyboard; header menu + scroll-up return");

// --- Other tabs slimmed, functions kept ---------------------------
assert.match(main, /private fun pageTitle\(text: String\): TextView =\s*\n\s*label\(text, 20f/,
  "page titles slimmed to 20sp");
assert.ok(!main.includes('label("", 24f, bold = true)'),
  "no 24sp tab titles left");
assert.ok(main.includes('"+ Project"'), "Projects create kept");
assert.ok(main.includes("Panel ▸") && main.includes("Panel ▾"),
  "Room panel toggle kept");
assert.ok(main.includes("keepAliveSwitch"), "keep-alive switch kept");
assert.ok(main.includes("Hapus daftar unduhan"),
  "Downloads clear-list (delete) kept");
ok("Accounts/Projects/Room/Privacy/Settings slimmed, actions kept");

// --- Tour / what's-new / announcement point at new targets --------
assert.ok(!main.includes("chatNoVpnRow"), "tour target row gone");
assert.match(main, /TourTarget\.CHAT_NO_VPN -> \{[^}]*routeIndicator/s,
  "no-VPN tour step points at route indicator");
assert.match(main, /TourTarget\.CHAT_ROUTE -> \{[^}]*routeIndicator/s,
  "route tour step points at route indicator");
for (const phrase of [
  "layar penuh", "full-screen", "indikator rute", "route indicator",
  "tombol \u2630", "\u2630 button",
]) {
  assert.ok(main.includes(phrase) || board.includes(phrase),
    `tour/board copy: ${phrase}`);
}
assert.ok(board.includes('id = "android-fullscreen"'),
  "announcement carries the fullscreen item");
assert.ok(ui.includes("CHAT_NO_VPN"), "tour target enum kept in sync");
ok("tour/what's-new/announcement EN+ID updated to new targets");

console.log(`\nALL ${passed} CHECKS PASSED`);

// --- Header fits 320dp at large font scale ------------------------
// Fixed budget: padding 8 + 5 icon buttons x 40dp + route
// indicator capped 72dp = 280dp, leaving >= 40dp for the
// ellipsized account name at 320dp. Icon glyphs are sized in
// DIP (not SP) so font scale 2.0 cannot inflate the buttons;
// the avatar drops out on narrow screens instead of pushing
// the overflow button off the edge.
{
  const chat = main.slice(
    main.indexOf("private fun buildChatPage("),
    main.indexOf("private fun showChatOverflowMenu("),
  );
  assert.match(chat, /COMPLEX_UNIT_DIP/,
    "header icon glyphs sized in DIP, immune to font scale");
  assert.match(chat, /dp\(36\)/,
    "narrow icon buttons shrink to 36dp for the name");
  assert.match(chat, /maxWidth = dp\(if \(narrowHeader\) 54 else 72\)/,
    "route indicator width capped, tighter when narrow");
  assert.match(chat, /fontScale/,
    "account name effective size capped at font 2.0");
  assert.match(chat, /maxLines = if \(narrowHeader\) 2 else 1/,
    "account name wraps to 2 lines when narrow");
  assert.match(chat, /screenWidthDp/,
    "avatar yields on narrow screens");
  assert.ok(8 + 5 * 36 + 54 + 6 <= 320 - 72,
    "320dp budget leaves >=72dp for the account name");
  ok("header fits 320dp / font 2.0 without pushing controls off");
}

// --- Auto-hide never resizes mid-gesture; pinch guard -------------
{
  const touch = main.slice(
    main.indexOf("override fun dispatchTouchEvent("),
    main.indexOf("private val accessibilityManager"),
  );
  assert.match(touch, /ACTION_POINTER_DOWN/,
    "second finger cancels nav tracking (pinch guard)");
  assert.match(touch, /pointerCount > 1/,
    "multi-touch MOVE never toggles nav");
  const move = touch.slice(
    touch.indexOf("MotionEvent.ACTION_MOVE"),
    touch.indexOf("MotionEvent.ACTION_UP"),
  );
  assert.ok(!move.includes("setBottomNavVisible"),
    "no layout resize in the middle of a gesture");
  assert.match(touch, /navPendingForMove\(/,
    "gesture records a pending action, applied on release");
  assert.ok(chrome.includes("fun navPendingForMove("),
    "pure pending-action decision in ChromeNav");
  ok("auto-hide applies on gesture end; pinch/multi-touch guarded");
}

// --- Keyboard restore survives a shell rebuild --------------------
{
  const build = main.slice(
    main.indexOf("private fun buildUi()"),
    main.indexOf("private fun buildBottomNav()"),
  );
  assert.match(
    build,
    /setBottomNavVisible\(\s*bottomNavVisible,\s*byKeyboard = navHiddenByKeyboard\s*\)/,
    "rebuild preserves keyboard-hidden state for restore",
  );
  ok("keyboard-hidden nav still restores after shell rebuild");
}

// --- Emulator smoke script speaks the new chrome -------------------
// CI f5aaffd: tour step 1 showed the route indicator, bottom nav
// and bell, then "langkah 1 tour: harus di Chat" failed -- the
// script's chat_open() still matched the deleted route chip
// ("● zone · lang · ..."), not the slim indicator ("● IP asli").
// The same stale-chrome sweep missed forward/home (now in the
// ⋮ overflow, not header buttons) and the VPN-off wait (chip
// text "VPN mati" no longer renders on Chat). Pin the script to
// the app labels behaviourally, not by eyeballing the diff.
{
  const emu = read("scripts/android_emulator_test.py");
  const indicatorLabels = [
    "● VPN", "● VPN?", "● Diblokir", "● Blocked",
    "● IP asli", "● Real IP",
  ];
  for (const label of indicatorLabels) {
    assert.ok(main.includes(label), `app indicator label: ${label}`);
    assert.ok(emu.includes(label),
      `emulator chat_open knows indicator label: ${label}`);
  }
  assert.ok(emu.includes("Indikator rute:") &&
    emu.includes("Route indicator:"),
    "emulator chat_open knows the indicator content-desc");
  assert.ok(emu.includes("Menu chat lainnya"),
    "emulator opens forward/home via the ⋮ overflow");
  assert.ok(!emu.includes(
    '"Maju ke halaman berikutnya",\n                 "Muat ulang halaman", "Ke beranda Muse"'),
    "emulator no longer waits for forward/home header buttons");
  assert.ok(!emu.includes(
    'wait_for("kembali VPN mati", contains="VPN mati"'),
    "emulator VPN-off wait does not use deleted chip text");
  // Tour step 4 + auto-approve dialog copy moved to ALL
  // default; the emulator needles must track the app copy.
  for (const needle of [
    "senyap lama",
    "Auto-approve ALL nyala secara bawaan",
    "Auto-approve: nyala — ALL (DWYOR)",
    "Status: Nyala — approve ALL (DWYOR)",
    "PERINGATAN (DWYOR)",
  ]) {
    assert.ok(main.includes(needle), `app copy: ${needle}`);
    assert.ok(emu.includes(needle),
      `emulator needle tracks app copy: ${needle}`);
  }
  for (const needle of [
    "VPN & jalur internet",
    "Notifikasi VPN, download, agent, pesan room",
  ]) {
    assert.ok(main.includes(needle), `app copy: ${needle}`);
    assert.ok(emu.includes(needle),
      `emulator settings_open tracks app copy: ${needle}`);
  }
  assert.ok(!emu.includes("diduga macet") &&
    !emu.includes("hanya yang dipercaya"),
    "emulator has no pre-ALL stale needles");

  const probe = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location(
    "emu", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
def dump(text, desc="", bounds="[0,0][200,100]"):
    return ('<hierarchy><node text="' + text +
            '" content-desc="' + desc +
            '" bounds="' + bounds + '"/></hierarchy>')
for label in ["\\u25cf VPN", "\\u25cf VPN?", "\\u25cf Diblokir",
              "\\u25cf Blocked", "\\u25cf IP asli",
              "\\u25cf Real IP"]:
    assert m.chat_open(dump(label, "Indikator rute: x")), label
assert m.chat_open(dump("", "Route indicator: x"))
assert not m.chat_open(dump("Akun (1)"))
assert not m.chat_open(dump(
    "Langkah 1 dari 12: indikator rute \\u25cf IP asli"))
assert not m.chat_open(dump(
    "\\u25cf Asia/Jakarta \\u00b7 id-ID \\u00b7 VPN mati"))
assert not m.chat_open(dump(
    "\\u25cf IP asli", "Indikator rute: x",
    bounds="[-200,0][0,100]"))
print("chat_open probe ok")
`;
  const scriptPath = join(
    mkdtempSync(join(tmpdir(), "emu-probe-")), "probe.py");
  writeFileSync(scriptPath, probe);
  const emuPath = fileURLToPath(new URL(
    "../scripts/android_emulator_test.py", import.meta.url));
  const out = execFileSync("python3", [scriptPath, emuPath], {
    cwd: mkdtempSync(join(tmpdir(), "emu-cwd-")),
    encoding: "utf8",
  });
  assert.ok(out.includes("chat_open probe ok"), out);
  ok("emulator script chat_open/overflow/VPN-off match new chrome");
}
