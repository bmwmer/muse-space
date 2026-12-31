// Announcement board v0.5.6: forced on every launch (desktop +
// Android), closing hides it only for the session, a small button
// reopens it, copy follows the app language EN/ID, and the join
// button opens the community link in the system browser.
// Run: node tests/announcement-board.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ANNOUNCEMENT_JOIN_URL,
  ANNOUNCEMENT_SECTIONS,
  ANNOUNCEMENT_VERSION,
} from "../src/announcement.ts";

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const i18n = read("../src/i18n.ts");
const main = read("../src/main.ts");
const index = read("../index.html");
const styles = read("../src/styles.css");
const androidBoard = read(
  "../android/app/src/main/java/com/musedeck/app/AnnouncementBoard.kt",
);
const androidMain = read(
  "../android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const androidStore = read(
  "../android/app/src/main/java/com/musedeck/app/Store.kt",
);

assert.equal(ANNOUNCEMENT_VERSION, "0.5.6");
assert.equal(ANNOUNCEMENT_JOIN_URL, "https://lynk.id/morphosis");
assert.match(androidBoard, /ANNOUNCEMENT_VERSION = "0\.5\.6"/);
assert.match(
  androidBoard,
  /ANNOUNCEMENT_JOIN_URL = "https:\/\/lynk\.id\/morphosis"/,
);
ok("board version + join URL identical on desktop and Android");

// Complete what's-new vs v0.4.0, in a fixed order, same ids both
// platforms (desktop structure vs Android data).
const expectedIds = [
  "v056", "video-ledger-auto", "downloads-page", "sweep-fixes",
  "v055", "downloads-one-tap", "fullscreen-chrome", "low-end-perf",
  "v054", "downloads-fixed", "space-loads", "voice-call-fixed",
  "keep-alive", "session-transfer", "tour-placement", "stale-waiting",
  "room", "both-active", "dm-roles-permissions", "commander",
  "auto-invite", "generic-ai", "media", "import-export-invite",
  "roomy-ui", "schema-note",
  "accounts-projects", "folders", "project-meta", "token-info",
  "connection-approvals", "no-vpn", "smart-approve", "voice-call", "no-freeze", "linux-arm64",
  "android-tour", "android-fullscreen", "android-room-tab",
  "complete-tour",
  "open-source", "bring-your-own",
];
const desktopIds = ANNOUNCEMENT_SECTIONS.flatMap((section) => [
  section.id,
  ...section.items.map((item) => item.id),
]);
assert.deepEqual(desktopIds, expectedIds);
const androidIds = [...androidBoard.matchAll(/id = "([^"]+)"/g)].map(
  (match) => match[1],
);
assert.deepEqual(androidIds, expectedIds);
ok("complete section/item list, same ids and order on both platforms");

// Every desktop copy key exists with both languages.
for (const section of ANNOUNCEMENT_SECTIONS) {
  for (const key of [
    section.titleKey,
    ...section.items.flatMap((item) => [item.titleKey, item.bodyKey]),
  ]) {
    const at = i18n.indexOf(`  ${key}:`);
    assert.ok(at >= 0, `i18n key ${key} exists`);
    const entry = i18n.slice(at, at + 1600);
    assert.match(entry, /en: "/, `${key} has English`);
    assert.match(entry, /id: "/, `${key} has Indonesian`);
  }
}
for (const key of [
  "announcementTitle", "announcementIntro", "announcementJoinGroup",
  "announcementClose", "announcementEveryLaunchNote", "announcementOpen",
]) {
  assert.ok(i18n.includes(`  ${key}:`), `i18n key ${key} exists`);
}
ok("every board string has EN + ID copy (desktop i18n)");

// The required content, in both languages, on both platforms.
const phrases = [
  "Welcome to Muse Deck v0.5.6", "Selamat datang di Muse Deck v0.5.6",
  "New & fixed in v0.5.6", "Baru & diperbaiki di v0.5.6",
  "Video ledger: automatic only", "Catatan video: hanya otomatis",
  "no manual editing", "tidak ada edit manual",
  "Desktop Downloads page + sleep all", "Halaman Unduhan desktop + tidurkan semua",
  "Route & privacy fixes", "Perbaikan rute & privasi",
  "New & fixed in v0.5.5", "Baru & diperbaiki di v0.5.5",
  "Android downloads: one tap, saved", "Unduhan Android: satu ketuk, tersimpan",
  "clean full-screen chat, finished", "chat layar penuh bersih, tuntas",
  "Lighter on low-end Android", "Lebih ringan di Android kelas bawah",
  "New & fixed in v0.5.4", "Baru & diperbaiki di v0.5.4",
  "Downloads fixed: any file, .zip included", "Unduhan beres: file apa pun, termasuk .zip",
  "Space pages load again", "Halaman Space bisa dibuka lagi",
  "Voice call fixed on Android and desktop", "Panggilan suara beres di Android dan desktop",
  "Keep-alive: auto-approve keeps running (opt-in)", "Keep-alive: auto-approve tetap jalan (opt-in)",
  "Encrypted session export/import", "Ekspor/impor sesi terenkripsi",
  "The tour no longer covers its target", "Panduan tidak lagi menutupi targetnya",
  "No more stuck", "Tidak lagi macet di",
  "Both-active", "both-active",
  "DMs, roles & permissions", "DM, role & izin",
  "Commander (komandan)", "Komandan (commander)",
  "Auto-invite: tick + one button", "Auto-invite: centang + satu tombol",
  "OpenAI-compatible",
  "any file + save popup", "file apa pun + popup simpan",
  "Import/export room + invite file", "Impor/ekspor room + file undangan",
  "Roomier room UI", "UI room lebih lega",
  "Folders for accounts", "Folder untuk akun",
  "Project labels, status & notes", "Label, status & catatan Project",
  "Token info per account", "Info token per akun",
  "No VPN/proxy toggle", "Saklar tanpa VPN/proxy",
  "Auto-approve ALL is now the default (DWYOR)", "Auto-approve ALL sekarang bawaan (DWYOR)",
  "Android: clean full-screen chat", "Android: chat layar penuh, bersih",
  "Android: Room tab", "Android: tab Room",
  "A complete tour", "Panduan yang lengkap",
  "Open source, free, bring your own", "Open source, gratis, bawa sendiri",
  "your own VPN config", "config VPN kamu sendiri",
  "free Supabase project", "project Supabase gratis",
  "Join WhatsApp group", "Gabung grup WhatsApp",
  "every time you open Muse",
  "tiap kamu membuka Muse Deck",
];
for (const phrase of phrases) {
  assert.ok(i18n.includes(phrase), `desktop copy: ${phrase}`);
  assert.ok(
    androidBoard.includes(phrase) || androidMain.includes(phrase),
    `Android copy: ${phrase}`,
  );
}
// Voice copy is platform-honest: desktop TCP-only, Android
// media rides the full tunnel (UDP included).
assert.ok(i18n.includes("Voice call, TCP-only (UDP blocked)"));
assert.ok(androidBoard.includes("Voice call through the tunnel"));
assert.ok(androidBoard.includes("Panggilan suara lewat tunnel"));
ok("welcome, full what's-new, open-source/BYO, join + every-launch note EN/ID both platforms");

// Desktop: forced every launch, close is session-only (nothing
// persisted), small rail button reopens, join goes external.
assert.match(main, /scheduleAnnouncementBoard\(\);/);
assert.match(main, /pendingAnnouncementAfterTour = true;/);
assert.doesNotMatch(main, /announcementSeen|whatsNewSeen.*announcement/i);
const hideFn = main.slice(
  main.indexOf("function hideAnnouncementBoard()"),
  main.indexOf("function tryShowWhatsNewTour()"),
);
assert.doesNotMatch(hideFn, /localStorage|mark_whats_new_seen|invoke\(/);
assert.match(index, /id="announcement-open" class="rail-btn"/);
assert.match(main, /\$\("announcement-open"\)\.addEventListener\("click"/);
assert.match(
  main,
  /invoke\("open_external", \{ url: ANNOUNCEMENT_JOIN_URL \}\)/,
);
assert.match(main, /announcementRenderedLang !== lang/);
ok("desktop: force each launch, session-only close, rail reopen, external join, language-follow");

// Desktop overlay safety: inert app behind, native views hidden,
// tour/media never stack over the board, footer cannot clip.
assert.ok(
  (main.match(/announcementOpen \|\|/g) ?? []).length >= 3,
  "inert + shortcuts + native-hidden all include the board",
);
assert.match(main, /if \(modalOpen \|\| announcementOpen \|\| tourIndex >= 0\) return;/);
assert.match(styles, /#announcement \{[^}]*display: flex; overflow-y: auto;/s);
assert.match(styles, /#announcement-card \{[^}]*margin: auto;/s);
assert.match(styles, /#announcement-card \{[^}]*max-height: calc\(100vh - 32px\);\s*max-height: calc\(100dvh - 32px\);/s);
assert.match(main, /function fitAnnouncement\(\)/);
ok("desktop: overlay inert/native-hidden/tour guard + anti-clipping card");

// Android: forced in startMainUi, after first-run tour, session-
// only close, ⋮ overflow reopens, join goes external,
// once-only what's-new tour waits behind the board.
assert.match(
  androidMain,
  /mainHandler\.postDelayed\(\{ showAnnouncementBoard\(\) \}, 600\)/,
);
assert.match(androidMain, /pendingAnnouncementAfterTour = true/);
assert.doesNotMatch(androidMain + androidStore, /announcementSeen/i);
assert.match(androidMain, /"✨ " \+ s\(\s*"Yang baru di v0\.5\.6/);
assert.match(
  androidMain,
  /openExternal\(Uri\.parse\(ANNOUNCEMENT_JOIN_URL\)\)/,
);
assert.match(
  androidMain,
  /if \(pendingWhatsNew && tourOverlay == null\) \{\s*pendingWhatsNew = false\s*mainHandler\.postDelayed\(\{ showWhatsNew\(\) \}, 400\)/,
);
assert.match(androidMain, /for \(section in ANNOUNCEMENT_SECTIONS\)/);
assert.match(androidMain, /s\(item\.titleId, item\.titleEn\)/);
ok("Android: force each launch, session-only close, ⋮ reopen, external join, whats-new waits");

console.log(`\nALL ${passed} CHECKS PASSED`);
