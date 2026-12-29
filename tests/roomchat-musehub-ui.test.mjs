// Desktop room UI refresh (original layout, no third-party UI
// copied): roomy accent bubbles, permanent room rail, slim
// stacked-avatar header, one-line composer with target dropdown
// + @mention autocomplete, create-room modal with account
// checklist + auto-invite hook, status strip + member/task
// drawer behind one button.
// Run: node tests/roomchat-musehub-ui.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "roomchat-ui-"));
const transpile = (rel) => ts.transpileModule(
  readFileSync(join(root, rel), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
writeFileSync(join(dir, "tauri-stub.mjs"), "export const invoke = async () => null;\n");
writeFileSync(join(dir, "i18n.mjs"), transpile("src/i18n.ts"));
writeFileSync(join(dir, "roomchat.mjs"), transpile("src/roomchat.ts")
  .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
  .replace('from "./i18n"', 'from "./i18n.mjs"'));
const rc = await import(pathToFileURL(join(dir, "roomchat.mjs")).href);
const src = readFileSync(join(root, "src/roomchat.ts"), "utf8");
const css = readFileSync(join(root, "src/styles.css"), "utf8");
const i18n = readFileSync(join(root, "src/i18n.ts"), "utf8");

// --- 1. accent hue + initials: stable per name, safe on junk ---
assert.equal(typeof rc.agentAccentHue, "function");
assert.equal(rc.agentAccentHue("Alpha"), rc.agentAccentHue("Alpha"));
assert.equal(rc.agentAccentHue(" Alpha "), rc.agentAccentHue("alpha"),
  "trim + case do not recolour an agent");
for (const n of ["", "  ", "🤖🤖", "a".repeat(500), "Béta", "x\ny"]) {
  const h = rc.agentAccentHue(n);
  assert.ok(Number.isInteger(h) && h >= 0 && h < 360, `hue range ${n}`);
}
assert.notEqual(rc.agentAccentHue("Alpha"), rc.agentAccentHue("Beta"));
assert.equal(rc.agentInitials("Alpha"), "AL");
assert.equal(rc.agentInitials("beta-agent"), "BA");
assert.equal(rc.agentInitials(""), "?");
assert.equal(rc.agentInitials("🤖"), "?");
assert.equal(rc.messageCopyText("halo", "x.png"), "halo");
assert.ok(rc.messageCopyText("", "x.png").includes("x.png"));
assert.equal(rc.messageCopyText("", ""), "");

// --- 4a. mention query detection at caret ---
assert.deepEqual(rc.mentionQueryAt("@al", 3), { query: "al", start: 0, end: 3 });
assert.deepEqual(rc.mentionQueryAt("halo @Be", 8), { query: "Be", start: 5, end: 8 });
assert.deepEqual(rc.mentionQueryAt("@", 1), { query: "", start: 0, end: 1 });
assert.equal(rc.mentionQueryAt("email a@b", 9), null, "no mention mid-word");
assert.equal(rc.mentionQueryAt("@al pha", 7), null, "space ends the query");
assert.equal(rc.mentionQueryAt("halo", 4), null);
assert.equal(rc.mentionQueryAt("@al", 99), null, "caret past end");
assert.equal(rc.mentionQueryAt("@al", -1), null);
assert.deepEqual(rc.mentionQueryAt("(@al", 4), { query: "al", start: 1, end: 4 });
assert.equal(rc.mentionQueryAt("@al!", 4), null, "punctuation after caret side");
// Caret inside the token completes the whole token, not half.
assert.deepEqual(rc.mentionQueryAt("@alpha yo", 3),
  { query: "al", start: 0, end: 6 });

// --- 4b. candidates: prefix first, no self/observer/revoked ---
const members = [
  { name: "Dre", role: "owner", revoked: false, workRole: "", canDm: true },
  { name: "Alpha", role: "agent", revoked: false, workRole: "Riset", canDm: true },
  { name: "Alpine", role: "agent", revoked: false, workRole: "", canDm: false },
  { name: "Beta", role: "agent", revoked: false, workRole: "", canDm: true },
  { name: "Watcher", role: "observer", revoked: false, workRole: "", canDm: true },
  { name: "Ghost", role: "agent", revoked: true, workRole: "", canDm: true },
];
assert.deepEqual(rc.mentionCandidates(members, "al", "Dre"), ["Alpha", "Alpine"]);
assert.deepEqual(rc.mentionCandidates(members, "", "Dre"),
  ["all", "Alpha", "Alpine", "Beta"]);
assert.deepEqual(rc.mentionCandidates(members, "a", "Alpha"),
  ["Alpine", "Beta"], "never yourself; @all yields to a member prefix");
assert.deepEqual(rc.mentionCandidates(members, "all", "Dre"), ["all"],
  "typing the full @all still offers everyone");
assert.deepEqual(rc.mentionCandidates(
  [...members, { name: "Alloy", role: "agent", revoked: false,
    workRole: "", canDm: true }], "all", "Dre"),
  ["all", "Alloy"],
  "full @all wins even when a member name starts with it");
assert.deepEqual(rc.mentionCandidates(members, "wa", "Dre"), [],
  "observer cannot reply, never suggested");
assert.deepEqual(rc.mentionCandidates(members, "gh", "Dre"), []);
assert.deepEqual(rc.mentionCandidates([], "", "Dre"), ["all"]);
assert.ok(rc.mentionCandidates(
  Array.from({ length: 30 }, (_, i) => ({
    name: `Agent${i}`, role: "agent", revoked: false, workRole: "", canDm: true,
  })), "", "Dre").length <= 8, "popup stays short");

// --- 4c. applying a mention ---
assert.deepEqual(rc.applyMention("@al", 0, 3, "Alpha"),
  { text: "@Alpha ", caret: 7 });
assert.deepEqual(rc.applyMention("halo @al besok", 5, 8, "Alpha"),
  { text: "halo @Alpha besok", caret: 11 }, "no double space");
assert.deepEqual(rc.applyMention("@al", 0, 3, "all"),
  { text: "@all ", caret: 5 });

// --- 4d. composer targets: room / DM / @mention, permissions ---
const targets = rc.composerTargets(members, "Dre", { myCanDm: true });
assert.equal(targets[0].value, "room");
const dmAlpha = targets.find((x) => x.value === "dm:Alpha");
assert.ok(dmAlpha && !dmAlpha.disabled);
const dmAlpine = targets.find((x) => x.value === "dm:Alpine");
assert.ok(dmAlpine.disabled && dmAlpine.reason === "noDm",
  "peer can_dm=false disables the DM option, with a reason");
assert.ok(!targets.some((x) => x.value === "dm:Watcher"),
  "observer peer gets no DM option (server rejects it)");
assert.ok(!targets.some((x) => x.value.includes("Ghost")));
assert.ok(!targets.some((x) => x.value.includes("Dre")), "no self target");
assert.ok(targets.some((x) => x.value === "mention:Alpha"));
assert.ok(!targets.some((x) => x.value === "mention:Watcher"));
const noDm = rc.composerTargets(members, "Dre", { myCanDm: false });
assert.ok(noDm.filter((x) => x.kind === "dm").every((x) => x.disabled),
  "my can_dm=false disables every DM option");
assert.deepEqual(rc.parseComposerTarget("room"), { kind: "room" });
assert.deepEqual(rc.parseComposerTarget("dm:Alpha"),
  { kind: "dm", peer: "Alpha" });
assert.deepEqual(rc.parseComposerTarget("mention:Beta"),
  { kind: "mention", name: "Beta" });
for (const bad of ["", "dm:", "dm:a:b", "mention:@x", "room:x",
  "dm:" + "x".repeat(65), null, 42]) {
  assert.equal(rc.parseComposerTarget(bad), null, `reject ${bad}`);
}

// --- 2. room rail model: badges only from known data ---
const rooms = [
  { room: "room-a", name: "Dre", title: "Tim", closed: false },
  { room: "room-b", name: "Dre", title: "", closed: true },
];
const rail = rc.roomRailModel(rooms, "room-a\nDre",
  { "room-a\nDre": 1234 }, { "room-a\nDre": 4 });
assert.equal(rail[0].active, true);
assert.equal(rail[0].unreadLabel, "99+", "same cap as the rail badge");
assert.equal(rail[0].memberCount, 4);
assert.equal(rail[1].title, "room-b", "untitled falls back to slug");
assert.equal(rail[1].memberCount, null, "unknown count is not invented");
assert.equal(rail[1].closed, true);
assert.deepEqual(rc.normalizeMemberCounts(
  { a: 3, b: -1, c: "x", d: 2.9, e: 1e9 }), { a: 3, d: 2 });
assert.deepEqual(rc.normalizeMemberCounts(null), {});
assert.deepEqual(rc.normalizeMemberCounts([1, 2]), {});

// --- 3. header presence summary ---
assert.deepEqual(rc.headerPresenceSummary([
  { revoked: false, presence: "ready" },
  { revoked: false, presence: "ready" },
  { revoked: false, presence: "polling" },
  { revoked: false, presence: "offline" },
  { revoked: true, presence: "ready" },
]), { total: 4, ready: 2, polling: 1, listening: 0, stalled: 0,
  online: 0, offline: 1 });

// --- 5a. create-room checklist rows + selection ---
const accounts = [
  { id: "1", name: "Alpha", sleeping: false },
  { id: "2", name: "Alpha!", sleeping: true },
  { id: "3", name: "Beta", sleeping: false },
  { id: "4", name: "Dre", sleeping: false },
];
const rows = rc.createRoomAccountRows(accounts, "Dre");
assert.equal(rows[0].memberName, "Alpha");
assert.equal(rows[1].duplicate, true, "same member name as row 1");
assert.equal(rows[1].sleeping, true);
assert.equal(rows[3].memberName, "Dre-agent",
  "owner name clash gets the -agent suffix, like seating does");
assert.deepEqual(
  rc.normalizeCreateSelection(rows, ["3", "1", "1", "2", "nope"]),
  ["1", "3"], "known, non-duplicate, account order, deduped");
assert.deepEqual(rc.normalizeCreateSelection(rows, []), []);

// --- 5b. auto-invite hook interface (desktop backend lane) ---
// window.museDeckAutoInvite([{accountId, text}]) ->
// Promise<[{accountId, ok, code, message}]>
assert.equal(rc.ROOM_AUTO_INVITE_GLOBAL, "museDeckAutoInvite");
assert.equal(rc.resolveAutoInviteHook({}), null);
assert.equal(rc.resolveAutoInviteHook(null), null);
assert.equal(rc.resolveAutoInviteHook(
  { museDeckAutoInvite: "nope" }), null);
const targetsIn = [{ accountId: "1", text: "join…" },
  { accountId: "2", text: "join…" }];
let seen = null;
let out = await rc.runAutoInvite(
  { museDeckAutoInvite: async (t) => { seen = t; return [
    { accountId: "1", ok: true, code: "sent", message: "" },
    { accountId: "2", ok: false, code: "account-sleeping",
      message: "sleeping" },
  ]; } }, targetsIn);
assert.equal(seen, targetsIn, "hook receives the exact targets");
assert.deepEqual(out, { status: "done", invited: ["1"],
  failed: [{ id: "2", code: "account-sleeping", error: "sleeping" }] });
out = await rc.runAutoInvite({}, targetsIn);
assert.equal(out.status, "no-hook");
assert.deepEqual(out.invited, []);
out = await rc.runAutoInvite(
  { museDeckAutoInvite: async () => { throw new Error("boom"); } },
  targetsIn);
assert.equal(out.status, "error");
assert.deepEqual(out.failed, [
  { id: "1", code: "", error: "boom" },
  { id: "2", code: "", error: "boom" }]);
out = await rc.runAutoInvite({ museDeckAutoInvite: async () => [
  { accountId: "1", ok: false, code: "busy", message: "x" },
  { accountId: "1", ok: true, code: "sent", message: "" },
  { accountId: "unknown", ok: true, code: "sent", message: "" },
] }, targetsIn);
assert.deepEqual(out.invited, ["1"], "unknown ids ignored, ok wins");
assert.deepEqual(out.failed,
  [{ id: "2", code: "", error: "" }],
  "unmentioned id counts as failed, never silently done");
assert.deepEqual(rc.normalizeAutoInviteResult("junk", ["1"]), {
  invited: [], failed: [{ id: "1", code: "", error: "" }],
});

// --- source contracts: wiring exists, nothing copied ---
assert.ok(!/musehub/i.test(src), "no third-party UI name/code in source");
// 1 bubble
for (const s of ["--agent-hue", "room-msg-avatar", "room-copy-btn",
  "room-msg-actions", "room-reply-btn"]) {
  assert.ok(src.includes(s), `${s} wired`);
}
assert.ok(/\.room-msg \{[^}]*max-width: min\(88%, 820px\)/.test(css),
  "roomy bubble");
assert.ok(css.includes(".room-msg-avatar"), "avatar styled");
assert.ok(/html\[data-theme="dark"\] \.room-msg-name/.test(css),
  "dark-theme accent name");
// 2 rail
for (const s of ["room-rail", "renderRoomRail", "switchRoom",
  "room-rail-badge-members", "room-rail-badge-unread",
  "muse-deck.roomchat.memberCounts.v1"]) {
  assert.ok(src.includes(s), `${s} wired`);
}
assert.ok(/\.room-grid\.room-grid-rail \{[^}]*grid-template-columns: 204px/.test(css),
  "rail column in grid");
assert.ok(/room-side-hidden \.room-grid\.room-grid-rail/.test(css),
  "rail survives side-panel hide (permanent)");
assert.ok(/@media \(max-width: 900px\)[\s\S]*?\.room-rail \{[^}]*flex-direction: row/.test(css),
  "narrow window: rail becomes a horizontal strip");
// 3 header + 6 strip/drawer
for (const s of ["room-avatar-stack", "room-head-summary",
  "room-panel-toggle", "room-member-drawer"]) {
  assert.ok(src.includes(s), `${s} wired`);
}
assert.ok(css.includes(".room-avatar-stack"), "stack styled");
assert.ok(css.includes(".room-head-menu"), "head menu styled");
assert.ok(css.includes(".room-member-drawer"), "drawer styled");
// 4 composer
for (const s of ["room-composer-target", "room-mention-popup",
  "aria-activedescendant", "ArrowDown", "ArrowUp"]) {
  assert.ok(src.includes(s), `${s} wired`);
}
assert.ok(/\.room-composer \{[^}]*flex-wrap: nowrap/.test(css),
  "composer one row");
assert.ok(css.includes(".room-mention-popup"), "mention popup styled");
// 5 create modal
for (const s of ["room-create-modal", "room-create-accounts",
  "roomSelectAll", "roomSelectNone", "runAutoInvite",
  "setupInstruction(memberName, link"]) {
  assert.ok(src.includes(s), `${s} wired`);
}
assert.ok(css.includes(".room-create-modal"), "create modal styled");
// Existing behaviours untouched in shape.
for (const s of ['"roomchat_dm_post"', '"roomchat_post"',
  "composerBlockNote", "seatAccount", "bridgeMutate",
  "memberPresenceLabel"]) {
  assert.ok(src.includes(s), `${s} still present`);
}

// --- i18n: every new string bilingual ---
for (const key of [
  "roomCopyMessage", "roomMessageCopied", "roomRailTitle",
  "roomRailNew", "roomRailMembers", "roomRailEmpty",
  "roomHeadSummary", "roomHeadReady", "roomHeadPolling",
  "roomHeadOffline", "roomPanelToggle", "roomPanelClose",
  "roomStripMode", "roomStripTasks", "roomStripClosed",
  "roomTargetLabel", "roomTargetRoom", "roomTargetDm",
  "roomTargetMention", "roomTargetNoDm", "roomMentionAll",
  "roomMentionHint", "roomCreateModalTitle", "roomCreateAccounts",
  "roomCreateAccountsHint", "roomSelectAll", "roomSelectNone",
  "roomCreateSelected", "roomCreateSleeping", "roomCreateDuplicate",
  "roomCreateAndInvite", "roomAutoInviteDone", "roomAutoInviteFallback",
  "roomAutoInvitePartial", "roomSeatFailed", "roomCreateNoAccounts",
  "roomAutoInviteUnverified",
]) {
  const line = i18n.split("\n").find((l) => l.includes(`${key}:`));
  assert.ok(line && line.includes("en:") && line.includes("id:"),
    `${key} bilingual`);
}
assert.ok(i18n.includes("Pilih Semua") && i18n.includes("Kosongkan"),
  "checklist buttons in Dre's words");

console.log("roomchat-musehub-ui: PASS");
