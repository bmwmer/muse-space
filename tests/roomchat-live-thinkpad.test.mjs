// Live ThinkPad findings 2026-12-23: silent invalid join, slow
// member removal with no feedback, import preview double scrollbar,
// close-room toast pointing the wrong way, empty-state checkbox
// hint pointing the wrong way (narrow windows stack the cards).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const room = readFileSync(join(root, "src/roomchat.ts"), "utf8");
const i18n = readFileSync(join(root, "src/i18n.ts"), "utf8");
const css = readFileSync(join(root, "src/styles.css"), "utf8");

// 1. Invalid invite must announce (toast), not only write the
// far-away status line at the top of the page.
const joinBlock = room.slice(room.indexOf('$("room-join")'),
  room.indexOf('input("room-join-link").addEventListener'));
assert.ok(joinBlock.includes('announce(t("roomBadInvite"))'),
  "bad invite announces");
assert.ok(!joinBlock.includes('status(t("roomBadInvite"))'),
  "bad invite not status-only");
assert.ok(joinBlock.includes("announce(friendly(e))"),
  "join RPC failure announces");

// 2. Removing a member shows busy feedback on the button itself
// before the RPC, and announces the result.
const removeBlock = room.slice(room.indexOf('action === "remove"'),
  room.indexOf("// ---- task board"));
assert.ok(removeBlock.indexOf("btn.disabled = true") >= 0 &&
  removeBlock.indexOf("btn.disabled = true") <
    removeBlock.indexOf("roomchat_remove_member"),
  "remove button busy before RPC");
assert.ok(removeBlock.includes('announce(t("roomMemberRemoved"'),
  "remove result announces");

// 3. Import preview: exactly one scrollbar (the list), actions
// pinned outside the scrolling area.
const previewRule = css.match(/\.room-import-preview \{[^}]+\}/)?.[0] ?? "";
assert.ok(!/overflow-y:\s*auto/.test(previewRule),
  "preview shell does not scroll");
assert.ok(/display:\s*flex/.test(previewRule) &&
  /flex-direction:\s*column/.test(previewRule), "preview is flex column");
const listRule = css.match(/\.room-import-list \{[^}]+\}/)?.[0] ?? "";
assert.ok(/overflow:\s*auto/.test(listRule), "list is the one scroller");
assert.ok(room.includes("room-import-actions"),
  "import actions row exists outside list");

// 4+5. Direction words that are wrong in some layout must go.
for (const key of ["roomClosedDone", "roomEmptyChat", "roomChatNoRoom"]) {
  const line = i18n.split("\n").find((l) => l.includes(`${key}:`)) ?? "";
  assert.ok(line, `${key} exists`);
  assert.ok(!/di atas|button above|sebelah kiri|on the left/.test(line),
    `${key} has no wrong direction: ${line.trim()}`);
}

// Verifier round: busy survives poll re-render, label restores,
// preview actions cannot clip, ID card names match real titles.
assert.ok(room.includes("memberRemoving"), "removing set exists");
assert.ok(room.includes("memberRemoving.add(name)"), "busy set before RPC");
assert.ok(previewRule.includes("max-height: 65%"), "preview capped, actions pinned");
assert.ok(i18n.includes("kartu Room yang dibuka"), "ID current-room card name");
assert.ok(i18n.includes("kartu Member"), "ID members card name");
// Strict invite parser merged the two bad-invite branches
// (unparseable / wrong shape) into one announce.
assert.equal((joinBlock.match(/announce\(t\("roomBadInvite"\)\)/g) ?? []).length, 1,
  "bad-invite branch announces");
assert.ok(joinBlock.includes("parseInviteLink(link)"),
  "join goes through the strict invite parser");

console.log("roomchat-live-thinkpad: 5/5 + verifier PASS");
