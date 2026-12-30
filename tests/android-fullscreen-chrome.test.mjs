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
//   up, and keyboard-close restore. TalkBack touch exploration
//   and the tour never lose the nav.
// - Same slimming on Accounts/Projects/Room/Privacy/Settings/
//   Files without removing save/delete/overflow actions.
// - Tour + what's-new + announcement copy point at the new
//   targets in EN and ID.
// Run: node tests/android-fullscreen-chrome.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  "Unduhan & folder", "Yang baru di v0.5.4",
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
assert.match(main, /navRevealPill/, "floating Menu pill reveals nav");
assert.match(main, /"⌃ Menu"/, "pill labelled Menu");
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
ok("nav auto-hides on scroll/keyboard; pill + menu + scroll-up return");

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
  "pil Menu", "Menu pill",
]) {
  assert.ok(main.includes(phrase) || board.includes(phrase),
    `tour/board copy: ${phrase}`);
}
assert.ok(board.includes('id = "android-fullscreen"'),
  "announcement carries the fullscreen item");
assert.ok(ui.includes("CHAT_NO_VPN"), "tour target enum kept in sync");
ok("tour/what's-new/announcement EN+ID updated to new targets");

console.log(`\nALL ${passed} CHECKS PASSED`);
