import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const main = readFileSync(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
  "utf8",
);
const hubPath =
  "android/app/src/main/java/com/musedeck/app/RoomHubUi.kt";
assert.ok(existsSync(hubPath), "RoomHubUi.kt pure-logic file exists");
const hub = readFileSync(hubPath, "utf8");

// --- bubble lega: accent per agent + small label ---
assert.match(hub, /AGENT_ACCENT_HEX/);
assert.match(hub, /fun agentAccentIndex/);
assert.match(main, /agentAccentColor\(from\)/);
assert.match(main, /roomBubble\(/);
assert.match(main, /size = 12f/); // small sender label

// --- permanent room drawer/section with badges in Room tab ---
assert.match(main, /renderRoomDrawer\(/);
assert.match(main, /roomNotifyBadgeText\(unread\)/);
// drawer is rendered inside the detail screen too, not only list
const detail = main.slice(main.indexOf("private fun renderDetail"));
assert.match(detail.slice(0, 4000), /renderRoomDrawer\(room\.slug\)/);

// --- slim header: overlapping avatar stack + small status strip ---
assert.match(main, /avatarStack\(/);
assert.match(main, /statusStrip\(/);
assert.match(main, /memberPresenceMark\(/); // presence marks kept honest

// --- composer @mention autocomplete ---
assert.match(hub, /fun mentionQueryAt/);
assert.match(hub, /fun mentionCandidates/);
assert.match(hub, /fun applyMention/);
assert.match(main, /installMentionAutocomplete\(/);
assert.match(main, /addTextChangedListener/);

// --- create-room dialog: account checklist, select all / clear ---
assert.match(main, /createRoomDialog\(/);
assert.match(main, /Pilih Semua/);
assert.match(main, /Kosongkan/);
assert.match(main, /CheckBox\(this@MainActivity\)/);

// --- member/task panel behind ONE button (existing drawer kept) ---
assert.match(main, /room_panel_hidden/);
assert.match(main, /Sembunyikan panel/);
assert.match(main, /Tampilkan panel/);
assert.match(main, /panelHidden\) View\.GONE else View\.VISIBLE/);

// --- auto-invite: checked accounts -> invite into account chat ---
assert.match(main, /autoInviteAccounts\(/);
assert.match(main, /injectInviteIntoAccount\(/);
assert.match(hub, /fun composerInjectScript/);
assert.match(hub, /has-draft/);
assert.match(hub, /no-composer/);
// draft guard: never overwrite a non-empty composer
assert.match(hub, /if\(cur&&cur!==/);
// fail-closed: VPN blocked means no JS injection at all
assert.match(
  main,
  /routeTrafficBlocked\(\)[\s\S]{0,400}inject|inject[\s\S]{0,400}routeTrafficBlocked\(\)/,
);
// honest failure lines for sleeping / no WebView accounts
assert.match(main, /akun tidur|sleeping/);
assert.match(main, /halaman akun belum terbuka|account page is not open/);
// broadcast reuses the same guarded inject script (one pattern)
assert.match(main, /composerInjectScript\(text\)/);
// unique member names for checked accounts (owner/dupes handled)
assert.match(hub, /fun uniqueMemberNames/);

// --- DM / presence not broken: DM channel + gates still present ---
assert.match(main, /activeDmPeer/);
assert.match(main, /DmPeerBlock/);
assert.match(main, /messageInChannel\(/);

console.log("android-musehub-ui: ok");
