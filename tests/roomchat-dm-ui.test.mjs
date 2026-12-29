// Desktop DM + work role/permissions + sidebar toggle (Lane B).
// Privacy charter: a DM must never render in the room channel, a
// third-party DM must never render/notify here, quote-reply must
// not cross channels, and importing an export must never re-post
// DMs into the room. Old schema: DM/permission RPCs explain the
// schema.sql re-Run at click time (gate + 404 flip).
// Run: node tests/roomchat-dm-ui.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);

const dir = mkdtempSync(join(tmpdir(), "roomchat-dm-ui-"));
const transpile = (rel) => ts.transpileModule(read(rel),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
writeFileSync(join(dir, "tauri-stub.mjs"), "export const invoke = async () => null;\n");
writeFileSync(join(dir, "i18n.mjs"), transpile("src/i18n.ts"));
writeFileSync(join(dir, "roomchat.mjs"), transpile("src/roomchat.ts")
  .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
  .replace('from "./i18n"', 'from "./i18n.mjs"'));
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
const rc = await import(pathToFileURL(join(dir, "roomchat.mjs")).href);

// --- member permissions: absent (old schema) defaults allowed ------
{
  const old = rc.parseMember({ name: "Alpha", role: "agent" });
  assert.equal(old.workRole, "");
  for (const k of ["canPost", "canDm", "canTasks", "canMedia"]) {
    assert.equal(old[k], null, `${k} absent stays null`);
    assert.equal(rc.memberCan(old, k), true, `${k} absent = allowed`);
  }
  const m = rc.parseMember({ name: "Beta", role: "agent",
    work_role: " Review ", can_post: false, can_dm: true,
    can_tasks: false, can_media: "yes" });
  assert.equal(m.workRole, "Review");
  assert.equal(rc.memberCan(m, "canPost"), false);
  assert.equal(rc.memberCan(m, "canDm"), true);
  assert.equal(rc.memberCan(m, "canTasks"), false);
  assert.equal(m.canMedia, null, "non-boolean permission is absent, not a lock");
  assert.equal(rc.memberCan(m, "canMedia"), true);
  assert.equal(rc.memberCan(null, "canPost"), true, "unknown self never locked");
  ok("permissions: explicit false locks, absent/garbage defaults allowed");
}

// --- work role validation (<=40) ------------------------------------
{
  assert.equal(rc.normalizeWorkRole("  Riset  "), "Riset");
  assert.equal(rc.normalizeWorkRole(""), "");
  assert.equal(rc.normalizeWorkRole("x".repeat(40)), "x".repeat(40));
  assert.equal(rc.normalizeWorkRole("x".repeat(41)), null);
  assert.equal(rc.normalizeWorkRole(null), null);
  ok("work role: trimmed, empty ok, >40 rejected");
}

// --- channel filter: room vs DM, adversarial third party ------------
{
  const room = { kind: "room" };
  const dm = { kind: "dm", peer: "Alpha" };
  const pub = { from: "Alpha", dm_to: null };
  const legacy = { from: "Alpha" }; // old schema: no dm_to at all
  const toMe = { from: "Alpha", dm_to: "Dre" };
  const fromMe = { from: "Dre", dm_to: "Alpha" };
  const third = { from: "Alpha", dm_to: "Beta" };
  const otherToMe = { from: "Beta", dm_to: "Dre" };
  assert.equal(rc.messageInChannel(pub, "Dre", room), true);
  assert.equal(rc.messageInChannel(legacy, "Dre", room), true);
  assert.equal(rc.messageInChannel(toMe, "Dre", room), false, "DM never in room");
  assert.equal(rc.messageInChannel(fromMe, "Dre", room), false);
  assert.equal(rc.messageInChannel(third, "Dre", room), false);
  assert.equal(rc.messageInChannel(toMe, "Dre", dm), true);
  assert.equal(rc.messageInChannel(fromMe, "Dre", dm), true);
  assert.equal(rc.messageInChannel(pub, "Dre", dm), false, "room msg not in DM");
  assert.equal(rc.messageInChannel(third, "Dre", dm), false, "third-party DM hidden");
  assert.equal(rc.messageInChannel(otherToMe, "Dre", dm), false, "other peer's DM hidden");
  assert.equal(rc.messageInChannel(otherToMe, "Dre", { kind: "dm", peer: "Beta" }), true);
  assert.equal(rc.messageInChannel(null, "Dre", room), false);
  ok("channel filter: DM only between me and the peer, never in room");
}

// --- RPC argument shapes (server contract) --------------------------
{
  const entry = { room: "room-x", name: "Dre", token: "tok" };
  assert.deepEqual(rc.dmPostArgs(entry, "Alpha", "halo", 7, "cid1"), {
    p_room: "room-x", p_name: "Dre", p_token: "tok",
    p_to: "Alpha", p_body: "halo", p_reply_to: 7, p_client_id: "cid1",
  });
  assert.deepEqual(rc.permissionArgs(entry, "Alpha", {
    workRole: "QA", canPost: true, canDm: false, canTasks: true, canMedia: false,
  }), {
    p_room: "room-x", p_name: "Dre", p_token: "tok",
    p_member_name: "Alpha", p_work_role: "QA",
    p_can_post: true, p_can_dm: false, p_can_tasks: true, p_can_media: false,
  });
  ok("RPC args: dm_post + set_permissions exact contract fields");
}

// --- persisted UI state shapes --------------------------------------
{
  assert.equal(rc.parseSideHidden("1"), true);
  assert.equal(rc.parseSideHidden("0"), false);
  assert.equal(rc.parseSideHidden(null), true, "absent = default hidden");
  assert.equal(rc.parseSideHidden("garbage"), true, "garbage = default hidden");
  assert.deepEqual(rc.normalizeDmChannelStore({
    "room-x\nDre": "Alpha", "": "Beta", "room-y\nDre": "",
    "room-z\nDre": 42, "room-w\nDre": "x".repeat(65),
  }), { "room-x\nDre": "Alpha" });
  assert.deepEqual(rc.normalizeDmChannelStore(null), {});
  assert.deepEqual(rc.normalizeDmChannelStore("nope"), {});
  ok("persist: sidebar flag + per-room DM peer store validated");
}

// --- export includes dm_to; import skips DMs (privacy) --------------
{
  const msgs = [
    { id: 1, from: "Dre", body: "pub", created_at: "2026-12-24T00:00:00Z", reply_to: null, dm_to: null },
    { id: 2, from: "Alpha", body: "rahasia", created_at: "2026-12-24T00:01:00Z", reply_to: null, dm_to: "Dre" },
    { id: 3, from: "Dre", body: "balas", created_at: "2026-12-24T00:02:00Z", reply_to: 2, dm_to: "Alpha" },
  ];
  const exp = rc.buildChatExport("Tim", msgs, "2026-12-24T01:00:00Z");
  assert.equal(exp.messages[0].dm_to, null);
  assert.equal(exp.messages[1].dm_to, "Dre", "export carries dm_to");
  assert.equal(exp.messages[2].dm_to, "Alpha");
  const back = rc.parseChatImport(JSON.stringify(exp));
  assert.equal(back.messages.length, 1, "DMs never import as room posts");
  assert.equal(back.messages[0].body, "pub");
  assert.equal(back.dmSkipped, 2, "skipped DMs counted for the report");
  assert.equal(back.total, 3, "total stays the file count");

  const md = rc.chatExportMarkdown("Tim", msgs, "2026-12-24T01:00:00Z");
  assert.ok(md.includes('"dm_to":"Dre"'), "md meta carries dm_to");
  const backMd = rc.parseChatImport(md);
  assert.equal(backMd.messages.length, 1);
  assert.equal(backMd.dmSkipped, 2);

  // Hand-crafted file: dm_to of the wrong type is not our export.
  const evil = JSON.stringify({ app: "muse-deck", kind: "roomchat-export",
    version: 1, room: "x", messages: [
      { id: 1, from: "A", body: "b", created_at: "", reply_to: null, dm_to: 5 }] });
  assert.equal(rc.parseChatImport(evil), null);
  // A file of only DMs imports zero room messages, honestly counted.
  const onlyDm = rc.parseChatImport(JSON.stringify(
    rc.buildChatExport("Tim", [msgs[1]], "2026-12-24T01:00:00Z")));
  assert.equal(onlyDm.messages.length, 0);
  assert.equal(onlyDm.dmSkipped, 1);
  ok("export dm_to kept; import skips + counts DMs (json + md)");
}

// --- notifications: DM to me notifies, third-party DM never ---------
{
  const NOW = Date.parse("2026-12-24T12:00:00Z");
  const based = { cursor: 0, baselined: true, unread: 0 };
  const fresh = (id, from, body, extra = {}) => ({
    id, from, body, createdAt: new Date(NOW - 5000).toISOString(), ...extra });
  const ctx = (extra = {}) => ({ myName: "Dre", mode: "mentions",
    viewing: false, now: NOW, caughtUp: true, ...extra });
  // Mentions-only mode: a DM to me is a mention even without @tag.
  let r = rc.ingestRoomMessages(based,
    [fresh(1, "Alpha", "halo dm", { dmTo: "Dre" })], ctx());
  assert.equal(r.notify.length, 1, "DM notifies in mentions mode");
  assert.equal(r.notify[0].dm, true);
  assert.equal(r.state.unread, 1);
  // Third-party DM (server should filter; UI must not trust blindly).
  r = rc.ingestRoomMessages(based,
    [fresh(1, "Alpha", "bukan buatmu", { dmTo: "Beta" })],
    ctx({ mode: "all" }));
  assert.equal(r.notify.length, 0, "third-party DM never notifies");
  assert.equal(r.state.unread, 0);
  assert.equal(r.state.cursor, 1, "cursor still advances past it");
  // Viewing the room channel does not swallow a DM for another channel.
  r = rc.ingestRoomMessages(based,
    [fresh(1, "Alpha", "dm saat lihat room", { dmTo: "Dre" })],
    ctx({ mode: "all", viewing: true, viewingChannel: { kind: "room" } }));
  assert.equal(r.notify.length, 1, "DM notifies while viewing room channel");
  assert.equal(r.state.unread, 1);
  // Viewing that exact DM channel does swallow it.
  r = rc.ingestRoomMessages(based,
    [fresh(1, "Alpha", "dm sedang dilihat", { dmTo: "Dre" })],
    ctx({ mode: "all", viewing: true,
      viewingChannel: { kind: "dm", peer: "Alpha" } }));
  assert.equal(r.notify.length, 0);
  assert.equal(r.state.unread, 0);
  // Snippet redaction still applies to DM bodies.
  r = rc.ingestRoomMessages(based,
    [fresh(1, "Alpha", "token=abc123 musedeck://room?token=<redacted>", { dmTo: "Dre" })],
    ctx({ mode: "all" }));
  assert.ok(!r.notify[0].snippet.includes("abc123"), "DM snippet redacted");
  // Format labels the DM clearly in the OS shade.
  const fmt = rc.formatRoomNotification(
    { roomKey: "k", roomTitle: "Tim", count: 1,
      items: [{ from: "Alpha", snippet: "halo", mentioned: true, dm: true }] },
    { manyTitle: "{count} in {room}", attachment: "file", dm: "DM" });
  assert.ok(fmt.title.includes("DM"), `DM label in title: ${fmt.title}`);
  ok("notify: DM-to-me notifies + labelled, third-party/viewing rules hold");
}

// --- source contracts: sidebar toggle -------------------------------
{
  const html = read("index.html");
  const css = read("src/styles.css");
  const src = read("src/roomchat.ts");
  const head = html.slice(html.indexOf('class="room-head"'),
    html.indexOf('id="room-status"'));
  assert.ok(head.includes('id="room-side-toggle"'), "toggle lives in room-head");
  assert.ok(head.includes('aria-expanded="true"'), "toggle aria-expanded");
  assert.ok(html.includes('id="room-side"'), "side panel has an id");
  assert.ok(src.includes("muse-deck.roomchat.sideHidden"), "toggle persists");
  assert.ok(src.includes("room-side-hidden"), "toggle class wired");
  assert.ok(/\.room-page\.room-side-hidden \.room-side \{ display: none/.test(css),
    "hidden class hides .room-side (also under narrow display:contents)");
  assert.ok(/\.room-page\.room-side-hidden \.room-grid \{[^}]*grid-template-columns: minmax\(0, 1fr\)/.test(css),
    "grid collapses to one column");
  assert.ok(/\.room-page\.room-side-hidden \.room-chat-card \{[^}]*height: 100%/.test(css),
    "chat fills the viewport height when side hidden");
  // Tour targets live in the side panel: CSS :has shows it for
  // the tour only. JS must NOT un-hide (that persisted the
  // un-hide and destroyed the saved choice after the tour).
  assert.ok(css.includes("body:has(#tour:not(.hidden)) .room-page.room-side-hidden .room-side"),
    "tour shows side panel via CSS :has");
  assert.ok(!src.includes("setSideHidden(false)"),
    "tour never persists an un-hide");
  assert.ok(!src.includes('"room-tour"'),
    "no JS tour handler touching the sidebar choice");
  ok("sidebar: toggle in head, persisted, 1-col full-height, tour-safe");
}

// --- source contracts: DM + permissions wiring ----------------------
{
  const html = read("index.html");
  const src = read("src/roomchat.ts");
  assert.ok(html.includes('id="room-channel-bar"'), "channel chips bar exists");
  assert.ok(src.includes('"roomchat_dm_post"'), "DM send uses dm RPC");
  assert.ok(src.includes('"roomchat_set_permissions"'), "permissions RPC used");
  assert.ok(src.includes('data-member-action="dm"'), "DM button in member row");
  assert.ok(src.includes('data-member-action="permissions"'),
    "permissions button in member row");
  // Old-schema gate at click time for both new RPCs.
  const send = src.slice(src.indexOf("async function sendRoomInner"),
    src.indexOf("// ---- chat export"));
  assert.ok(send.includes("schemaGate()"), "DM send gated on old schema");
  assert.ok(src.includes("noteActionError(e)"), "404 flips known schema state");
  // Attach disabled in DM + honest note; draft/reply per channel.
  assert.ok(src.includes("roomDmAttachBlocked"), "DM attach note wired");
  assert.ok(src.includes("drafts"), "per-channel drafts kept");
  // Permissions dialog: datalist presets + 4 checkboxes in the modal.
  for (const id of ["room-modal-perm", "room-perm-work-role",
    "room-perm-work-role-list", "room-perm-can-post", "room-perm-can-dm",
    "room-perm-can-tasks", "room-perm-can-media"]) {
    assert.ok(html.includes(`id="${id}"`), `${id} in modal`);
  }
  assert.ok(html.includes('maxlength="40"'), "work role capped in the field");
  // Composer/task/attach honour my permissions.
  for (const key of ["roomNoPostNote", "roomNoTasksNote", "roomNoMediaNote",
    "roomDmPeerNoDm", "roomDmMineNoDm", "roomDmPeerRevoked"]) {
    assert.ok(src.includes(key), `${key} wired`);
  }
  ok("DM/permissions: chips, RPCs, gate, dialog, composer rules wired");
}

// --- i18n: every new string bilingual -------------------------------
{
  const i18n = read("src/i18n.ts");
  const keys = [
    "roomSideHide", "roomSideShow", "roomChannelRoom", "roomChannelDm",
    "roomDmClose", "roomDmBtn", "roomDmSend", "roomDmPlaceholder",
    "roomDmEmpty", "roomDmAttachBlocked", "roomDmPeerRevoked",
    "roomDmPeerNoDm", "roomDmMineNoDm", "roomDmNotifyLabel",
    "roomPermBtn", "roomPermTitle", "roomPermWorkRole",
    "roomPermWorkRoleHint", "roomPermCanPost", "roomPermCanDm",
    "roomPermCanTasks", "roomPermCanMedia", "roomPermObserverNote",
    "roomPermSaved", "roomPermWorkRoleTooLong", "roomPermNoPost",
    "roomPermNoDm", "roomPermNoTasks", "roomPermNoMedia",
    "roomNoPostNote", "roomNoTasksNote", "roomNoMediaNote",
    "roomImportDmSkipped", "roomExportDmNote",
    "roomDmPeerObserver", "roomMediaCaptionNoPost",
    "roomExportDmConfirmTitle", "roomExportDmConfirmBody",
    "roomExportDmConfirmBtn", "roomExportCancelled",
    "roomSideChatAccount", "roomSideChatOpen", "roomSideChatCopy",
    "roomSideChatOpened", "roomSideChatOpenFailed",
    "roomSideChatCopyHint", "roomSideChatCopyFailed",
  ];
  for (const key of keys) {
    const line = i18n.split("\n").find((l) => l.includes(`${key}:`));
    assert.ok(line && line.includes("en:") && line.includes("id:"),
      `${key} bilingual`);
  }
  // The exact labels Dre asked for.
  assert.ok(i18n.includes("Sembunyikan panel") && i18n.includes("Tampilkan panel"));
  assert.ok(i18n.includes("Hide panel") && i18n.includes("Show panel"));
  ok("i18n: all new strings EN+ID, panel labels exact");
}

// --- verifier B1: flush recheck drops only the viewed channel ----
{
  const items = [
    { from: "Alpha", snippet: "room", mentioned: false, dm: false },
    { from: "Alpha", snippet: "dm alpha", mentioned: true, dm: true },
    { from: "Beta", snippet: "dm beta", mentioned: true, dm: true },
  ];
  // Viewing room channel: room item drops, both DMs survive.
  assert.deepEqual(
    rc.filterPendingForViewing(items, { kind: "room" })
      .map((i) => i.snippet),
    ["dm alpha", "dm beta"]);
  // Viewing DM Alpha: only Alpha's DM drops; room + Beta survive.
  assert.deepEqual(
    rc.filterPendingForViewing(items, { kind: "dm", peer: "Alpha" })
      .map((i) => i.snippet),
    ["room", "dm beta"]);
  assert.equal(rc.filterPendingForViewing(items, null).length, 3);
  // Coalescer dropChannel: same rule for the queued burst.
  const c = new rc.NotificationCoalescer();
  c.push("k", "Tim", items, 1000);
  c.dropChannel("k", { kind: "room" });
  const due = c.collect(1000 + 10000);
  assert.equal(due.length, 1);
  assert.deepEqual(due[0].items.map((i) => i.snippet),
    ["dm alpha", "dm beta"]);
  assert.equal(due[0].count, 2);
  const c2 = new rc.NotificationCoalescer();
  c2.push("k", "Tim", items, 1000);
  c2.dropChannel("k", { kind: "dm", peer: "Beta" });
  assert.deepEqual(c2.collect(11000)[0].items.map((i) => i.snippet),
    ["room", "dm alpha"]);
  // Source: flush + markRoomRead use the channel-aware paths.
  const src = read("src/roomchat.ts");
  const flush = src.slice(src.indexOf("function flushNotifications"),
    src.indexOf("function scheduleNotifyFlush"));
  assert.ok(flush.includes("filterPendingForViewing(") &&
    flush.includes("channelOf(entry)"), "flush recheck channel-aware");
  assert.ok(!flush.includes("viewingRoom(entry)) continue"),
    "flush no longer drops whole burst while viewing");
  assert.ok(src.includes("coalescer.dropChannel(key, ch)"),
    "markRoomRead drops only viewed channel");
  ok("flush/markRead: drop only the exact viewed channel");
}

// --- verifier B5: stale DM still earns dot/badge, no OS notif -----
{
  const NOW = Date.parse("2026-12-24T12:00:00Z");
  const based = { cursor: 0, baselined: true, unread: 0 };
  const staleDm = { id: 1, from: "Alpha", body: "lama", dmTo: "Dre",
    createdAt: new Date(NOW - 11 * 60 * 1000).toISOString() };
  const ctx = (extra = {}) => ({ myName: "Dre", mode: "all",
    viewing: false, now: NOW, caughtUp: true, ...extra });
  let r = rc.ingestRoomMessages(based, [staleDm], ctx());
  assert.equal(r.notify.length, 0, "stale DM: no OS notification");
  assert.equal(r.state.unread, 1, "stale DM: badge counts");
  assert.deepEqual(r.dmUnreadFrom, ["Alpha"], "stale DM: peer dot recorded");
  // Viewing that exact DM: seen, so no dot either.
  r = rc.ingestRoomMessages(based, [staleDm],
    ctx({ viewing: true, viewingChannel: { kind: "dm", peer: "Alpha" } }));
  assert.deepEqual(r.dmUnreadFrom, []);
  assert.equal(r.state.unread, 0);
  // Viewing the room channel: stale DM dot still recorded.
  r = rc.ingestRoomMessages(based, [staleDm],
    ctx({ viewing: true, viewingChannel: { kind: "room" } }));
  assert.deepEqual(r.dmUnreadFrom, ["Alpha"]);
  // Muted room: no badge, no dot (mute wins everywhere).
  r = rc.ingestRoomMessages(based, [staleDm], ctx({ mode: "mute" }));
  assert.deepEqual(r.dmUnreadFrom, []);
  // Fresh DM: dot + notify both.
  r = rc.ingestRoomMessages(based,
    [{ ...staleDm, createdAt: new Date(NOW - 5000).toISOString() }], ctx());
  assert.equal(r.notify.length, 1);
  assert.deepEqual(r.dmUnreadFrom, ["Alpha"]);
  const src = read("src/roomchat.ts");
  assert.ok(src.includes("for (const from of result.dmUnreadFrom)"),
    "dmUnread built from dmUnreadFrom, not notify");
  ok("stale DM >10min: dot/badge yes, OS notification no");
}

// --- verifier B2+B7: observer DM gate, media/caption split --------
{
  assert.equal(rc.dmPeerIsObserver({ role: "observer" }), true);
  assert.equal(rc.dmPeerIsObserver({ role: "agent" }), false);
  assert.equal(rc.dmPeerIsObserver(null), false);
  const gate = (extra) => rc.mediaOnlyComposer({
    closed: false, myRole: "agent", channelKind: "room",
    canPost: false, canMedia: true, ...extra });
  assert.equal(gate({}), true, "can_media alone = media-only composer");
  assert.equal(gate({ canPost: true }), false);
  assert.equal(gate({ canMedia: false }), false);
  assert.equal(gate({ channelKind: "dm" }), false);
  assert.equal(gate({ closed: true }), false);
  assert.equal(gate({ myRole: "observer" }), false);
  const src = read("src/roomchat.ts");
  // Button gated with reason + composer gated with same reason.
  assert.ok(src.includes("dmPeerIsObserver(m)") &&
    src.includes('t("roomDmPeerObserver", { name: m.name })'),
    "DM button disabled + observer reason");
  assert.ok(src.includes("dmPeerIsObserver(peer)") &&
    src.includes('t("roomDmPeerObserver", { name: ch.peer })'),
    "DM composer blocked for observer peer");
  // Caption field disabled + reason, attach/send not total-blocked.
  assert.ok(src.includes("mediaOnlyComposer({") &&
    src.includes('t("roomMediaCaptionNoPost")'), "caption reason wired");
  assert.ok(src.includes("mediaOnly && attachments.length > 0"),
    "send wakes for attached file in media-only mode");
  assert.ok(src.includes("attach.disabled = !entry || mediaUploading || dm ||"),
    "attach gate is can_media/closed/observer/dm, not can_post");
  assert.ok(src.includes("canCaption ? body : \"\""),
    "caption withheld when can_post is off");
  ok("observer DM gated; can_media sends file, caption needs can_post");
}

// --- verifier B3: rename self/peer migrates DM state + history ----
{
  // Self rename: open DM, drafts, dot move to the new entry key;
  // another room where I am still "Dre" is untouched.
  const dmStore = { "room-x\nDre": "Alpha", "room-y\nDre": "Beta" };
  const drafts = new Map([
    ["room-x\nDre\nroom", "room draft"],
    ["room-x\nDre\ndm:Alpha", "dm draft"],
    ["room-y\nDre\ndm:Beta", "other room draft"],
  ]);
  const dmUnread = new Map([["room-x\nDre", new Set(["Alpha"])]]);
  rc.applyMemberRenameToDmState({ dmStore, drafts, dmUnread },
    { room: "room-x", selfName: "Dre", oldName: "Dre", newName: "Dre2" });
  assert.deepEqual(dmStore, { "room-y\nDre": "Beta", "room-x\nDre2": "Alpha" });
  assert.equal(drafts.get("room-x\nDre2\nroom"), "room draft");
  assert.equal(drafts.get("room-x\nDre2\ndm:Alpha"), "dm draft");
  assert.equal(drafts.get("room-y\nDre\ndm:Beta"), "other room draft");
  assert.deepEqual([...dmUnread.get("room-x\nDre2")], ["Alpha"]);
  assert.equal(dmUnread.has("room-x\nDre"), false);
  // Peer rename: peer name follows in store/draft/dot, key stays.
  const dmStore2 = { "room-x\nDre": "Alpha" };
  const drafts2 = new Map([["room-x\nDre\ndm:Alpha", "halo"],
    ["room-x\nDre\nroom", "room"]]);
  const dmUnread2 = new Map([["room-x\nDre", new Set(["Alpha", "Beta"])]]);
  rc.applyMemberRenameToDmState(
    { dmStore: dmStore2, drafts: drafts2, dmUnread: dmUnread2 },
    { room: "room-x", selfName: "Dre", oldName: "Alpha", newName: "Alpha2" });
  assert.deepEqual(dmStore2, { "room-x\nDre": "Alpha2" });
  assert.equal(drafts2.get("room-x\nDre\ndm:Alpha2"), "halo");
  assert.equal(drafts2.get("room-x\nDre\nroom"), "room");
  assert.deepEqual([...dmUnread2.get("room-x\nDre")].sort(),
    ["Alpha2", "Beta"]);
  // History remap: pre-rename DM rows stay in the DM channel.
  const history = [
    { id: 1, from: "Alpha", dm_to: "Dre", reply_to_from: null },
    { id: 2, from: "Dre", dm_to: "Alpha", reply_to_from: "Alpha" },
    { id: 3, from: "Beta", dm_to: null, reply_to_from: null },
  ];
  const peerRenamed = rc.remapRenamedMessages(history, "Alpha", "Alpha2");
  assert.equal(rc.messageInChannel(peerRenamed[0], "Dre",
    { kind: "dm", peer: "Alpha2" }), true, "peer history still shows");
  assert.equal(rc.messageInChannel(peerRenamed[1], "Dre",
    { kind: "dm", peer: "Alpha2" }), true);
  assert.equal(peerRenamed[1].reply_to_from, "Alpha2");
  const selfRenamed = rc.remapRenamedMessages(history, "Dre", "Dre2");
  assert.equal(rc.messageInChannel(selfRenamed[0], "Dre2",
    { kind: "dm", peer: "Alpha" }), true, "self history still shows");
  assert.equal(rc.messageInChannel(selfRenamed[1], "Dre2",
    { kind: "dm", peer: "Alpha" }), true);
  assert.equal(selfRenamed[2].from, "Beta", "third party untouched");
  // Source: old name captured before entry.name is reassigned.
  const src = read("src/roomchat.ts");
  const rename = src.slice(src.indexOf('action === "rename"'),
    src.indexOf('action === "remove"'));
  assert.ok(rename.indexOf("const selfName = entry.name") <
    rename.indexOf("entry.name = newName"),
    "old self name checked before entry.name changes");
  assert.ok(rename.includes("applyMemberRenameToDmState(") &&
    rename.includes("channelCache = remapRenamedMessages("),
    "rename migrates DM state + channelCache");
  ok("rename self/peer: dmStore/draft/dot/history all follow");
}

// --- verifier B6: export warns about DMs before download ----------
{
  const src = read("src/roomchat.ts");
  const exp = src.slice(src.indexOf("async function exportRoomChat"),
    src.indexOf("// Import-to-room state"));
  assert.ok(exp.includes("if (dmCount > 0)"), "confirm only when DMs present");
  assert.ok(exp.indexOf("askModal({") > -1 &&
    exp.indexOf("askModal({") < exp.indexOf("downloadTextFile("),
    "DM confirm modal runs before any download");
  assert.ok(exp.includes('t("roomExportDmConfirmTitle")') &&
    exp.includes('t("roomExportDmConfirmBody"') &&
    exp.includes('t("roomExportDmConfirmBtn")'), "confirm modal strings");
  assert.ok(exp.includes('status(t("roomExportCancelled"))'),
    "cancel downloads nothing and says so");
  ok("export: DM warning confirm before download, cancel = no file");
}

// --- side-chat card: strict parse, adversarial markers ------------
{
  const id = "11111111-2222-3333-4444-555555555555";
  const url = `https://muse.ai/thread/${id}`;
  const marker = (a, u, l) =>
    `[musedeck-sidechat account="${a}" url="${u}" label="${l}"]`;
  const segs = rc.parseSideChatMarkers(
    `File besar di sini:\n${marker("Alpha", url, "laporan.zip (40 MB)")}\ncek ya`);
  assert.equal(segs.length, 3);
  assert.equal(segs[0].text, "File besar di sini:\n");
  assert.deepEqual(segs[1], { kind: "sidechat", account: "Alpha",
    url, label: "laporan.zip (40 MB)", threadId: id });
  assert.equal(segs[2].text, "\ncek ya", "rest of body stays visible");
  // Label/account with HTML stay data (rendered via textContent).
  const evil = rc.parseSideChatMarkers(
    marker("<b>Alpha</b>", url, "<img src=x onerror=alert(1)>"));
  assert.equal(evil[0].kind, "sidechat");
  assert.equal(evil[0].label, "<img src=x onerror=alert(1)>");
  // Every look-alike/broken marker stays plain text, no card.
  const bad = [
    marker("Alpha", `https://muse.ai.evil.com/thread/${id}`, "x"),
    marker("Alpha", `https://www.muse.ai/thread/${id}`, "x"),
    marker("Alpha", `http://muse.ai/thread/${id}`, "x"),
    marker("Alpha", `${url}?x=1`, "x"),
    marker("Alpha", `${url}#frag`, "x"),
    marker("Alpha", `${url}/`, "x"),
    marker("Alpha", `${url}/extra`, "x"),
    marker("Alpha", "https://muse.ai/thread/new", "x"),
    marker("Alpha", "https://muse.ai/thread/main", "x"),
    marker("Alpha", "https://muse.ai/thread/abc", "x"),
    marker("Alpha", `https://muse.ai@evil.com/thread/${id}`, "x"),
    `[musedeck-sidechat url="${url}" account="Alpha" label="x"]`,
    `[musedeck-sidechat account="Alpha" url="${url}" label="x" extra="1"]`,
    `[musedeck-sidechat account='Alpha' url='${url}' label='x']`,
    `[musedeck-sidechat account="Alpha" url="${url}"]`,
    marker("", url, "x"),
    marker(" Alpha ", url, "x"),
    marker("Alpha", url, ""),
    marker("Alpha", url, "a]b"),
    `[musedeck-sidechat account="Alpha" url="${url}" label="x"`,
    "musedeck-sidechat account=Alpha",
  ];
  for (const body of bad) {
    const parsed = rc.parseSideChatMarkers(body);
    assert.ok(parsed.every((s) => s.kind === "text"),
      `no card for: ${body}`);
    assert.equal(parsed.map((s) => s.text).join(""), body,
      `text preserved for: ${body}`);
  }
  // Mixed: valid card + invalid marker keeps invalid as text.
  const mixed = rc.parseSideChatMarkers(
    `${marker("Alpha", url, "ok")} dan ${marker("Alpha", `${url}?x=1`, "no")}`);
  assert.equal(mixed.filter((s) => s.kind === "sidechat").length, 1);
  assert.ok(mixed.some((s) => s.kind === "text" && s.text.includes("?x=1")));
  assert.deepEqual(rc.parseSideChatMarkers(""), []);
  assert.deepEqual(rc.parseSideChatMarkers(null), []);
  ok("sidechat parse: exact marker only, look-alikes stay text");
}

// --- side-chat open: callback args + honest failure ---------------
{
  const url = "https://muse.ai/thread/11111111-2222-3333-4444-555555555555";
  const calls = [];
  let r = await rc.openSideChatWith(
    async (account, u) => { calls.push([account, u]); return true; },
    "Alpha", url);
  assert.deepEqual(calls, [["Alpha", url]], "callback gets (account, url)");
  assert.deepEqual(r, { ok: true, error: "" });
  r = await rc.openSideChatWith(async () => false, "Alpha", url);
  assert.equal(r.ok, false);
  r = await rc.openSideChatWith(
    async () => "account Alpha not found", "Alpha", url);
  assert.deepEqual(r, { ok: false, error: "account Alpha not found" });
  r = await rc.openSideChatWith(
    async () => { throw new Error("boom"); }, "Alpha", url);
  assert.deepEqual(r, { ok: false, error: "boom" });
  r = await rc.openSideChatWith(undefined, "Alpha", url);
  assert.equal(r.ok, false, "absent callback fails honestly");
  const src = read("src/roomchat.ts");
  assert.ok(src.includes("onOpenSideChat?: OpenSideChatFn"),
    "initRoomchat takes optional onOpenSideChat");
  assert.ok(src.includes("openSideChatWith(onOpenSideChat, card.account, card.url)"),
    "Open button wires callback with card account+url");
  const card = src.slice(src.indexOf("function sideChatCardEl"),
    src.indexOf("function appendMessages"));
  assert.ok(card.includes("label.textContent = card.label") &&
    card.includes("account.textContent"), "label/account escaped via textContent");
  assert.ok(!card.includes("window.open") && !card.includes("innerHTML"),
    "no system-browser fallback, no HTML injection");
  assert.ok(card.includes('t("roomSideChatOpen")') &&
    card.includes('t("roomSideChatCopy")'), "Open + Copy buttons");
  // Oversize hint names the side-chat protocol, EN + ID.
  const i18n = read("src/i18n.ts");
  for (const key of ["roomAttachHint", "roomMediaTooBigVideo"]) {
    const line = i18n.split("\n").find((l) => l.includes(`${key}:`));
    assert.ok(line && /side chat/i.test(line), `${key} mentions side chat`);
  }
  const css = read("src/styles.css");
  assert.ok(css.includes(".room-sidechat-card"), "card styled");
  ok("sidechat open: callback args exact, failure offers copy");
}

console.log(`\nroomchat-dm-ui: ${passed} groups passed`);
