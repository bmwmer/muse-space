import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
  "utf8",
);

// Room replaces Files in the bottom nav; Files stays reachable
// from Settings (Downloads & folder), never orphaned.
assert.match(main, /NavItem\(DeckTab\.ROOM, R\.drawable\.ic_nav_room, s\("Room", "Room"\)\)/);
assert.doesNotMatch(main, /Triple\(DeckTab\.FILES,/);
assert.match(main, /"Unduhan & folder", "Downloads & folder"\s*\) to \{ showTab\(DeckTab\.FILES\) \}/);
assert.match(main, /CHAT, ACCOUNTS, PROJECTS, ROOM, FILES, PRIVACY, SETTINGS/);

// Room is a real tab page above the bottom nav, not an overlay
// covering it; entering/leaving pauses/resumes its poll loop.
assert.match(main, /roomPageHost/);
assert.match(main, /DeckTab\.ROOM -> ensureRoomPage\(\)/);
assert.match(main, /fun setTabVisible\(visible: Boolean\)/);

// Detail panel drawer: hide/show members/tasks/manage so the
// chat box gets the full height; choice persists.
assert.match(main, /room_panel_hidden/);
assert.match(main, /Sembunyikan panel/);
assert.match(main, /Tampilkan panel/);
assert.match(main, /panelHidden\) View\.GONE else View\.VISIBLE/);

// Tour/copy must not send users to a Files tab that is gone,
// nor claim Room lives only in Settings.
assert.doesNotMatch(main, /Tab File berisi/);
assert.doesNotMatch(main, /The Files tab holds/);
assert.doesNotMatch(main, /Di tab Setelan ini ada Room/);
assert.doesNotMatch(main, /This Settings tab holds Room/);
assert.doesNotMatch(main, /tab File\./);
assert.doesNotMatch(main, /Files tab\./);

// Verifier round: structural guards, not just presence.
assert.match(main, /RoomNotifyRuntime\.openRoomSlug = null/);
assert.match(main, /target: LinearLayout = content/);
assert.match(main, /modeChips\(modeChoice, panelBox\)/);
assert.match(main, /if \(!force && ov\.parent === newFrame\) return/);
assert.match(main, /currentTab == DeckTab\.FILES/);
assert.doesNotMatch(main, /if \(!panelHidden\) content\.addView\(box\)/);

console.log("android-room-tab: ok");
