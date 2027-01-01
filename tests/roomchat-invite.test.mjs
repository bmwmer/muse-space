// Roomchat desktop contract: multi-room list with migration from
// the old single-room config, free-form titles/names (no preset
// bot chips), honest duplicate errors (never auto-rename), owner
// controls gated for non-owners, destructive actions behind a
// confirm modal, and an honest "re-run schema.sql" message when
// the Supabase schema is older than the app.
// Run: node tests/roomchat-invite.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const html = read("index.html");
const room = read("src/roomchat.ts");
const i18n = read("src/i18n.ts");
const css = read("src/styles.css");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);

// No hardcoded preset member names anywhere in the room UI.
for (const [name, text] of [["index.html", html], ["roomchat.ts", room], ["i18n.ts", i18n]]) {
  assert.ok(!/data-bot-name|room-bot-chip/.test(text), `${name}: preset bot chips remain`);
}
assert.ok(!/>Alpha<|>Beta<|>Gamma</.test(html), "preset chip labels remain");
ok("no Alpha/Beta/Gamma preset chips");

// Multi-room store + migration from the old single-room config.
assert.match(room, /export function migrateRoomStore/);
assert.match(room, /Old single-room config/);
assert.match(room, /rooms: RoomEntry\[\]/);
assert.match(room, /links: Record<string, string>/);
for (const id of ["room-list", "room-new-title", "room-new-name", "room-new-mode",
  "room-create", "room-join-link", "room-join"]) {
  assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
}
ok("saved room list, create (title+name+mode), join via link, migration");

// Current-room management + member management controls exist.
for (const id of ["room-current-body", "room-rename-input", "room-rename-btn",
  "room-mode", "room-designated", "room-mode-apply", "room-close-btn",
  "room-reopen-btn", "room-leave-btn", "room-delete-btn", "room-member-list",
  "room-member-name", "room-member-role", "room-invite-member",
  "room-invite-result", "room-tasks", "room-task-input",
  "room-task-assignee", "room-task-add", "room-modal-backdrop",
  "room-modal-confirm", "room-modal-cancel", "broadcast-send", "prompt-list"]) {
  assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
}
assert.match(html, /<option value="agent"/);
assert.match(html, /<option value="observer"/);
ok("rename/mode/close/reopen/leave/delete, members, tasks, modal, broadcast");

// RPC contract: every function called with auth + named params.
for (const fn of ["roomchat_room_info", "roomchat_rename_room", "roomchat_close_room",
  "roomchat_reopen_room", "roomchat_delete_room", "roomchat_leave",
  "roomchat_remove_member", "roomchat_rotate_token", "roomchat_rename_member",
  "roomchat_task_edit", "roomchat_task_delete", "roomchat_create_room",
  "roomchat_add_member", "roomchat_join", "roomchat_set_mode", "roomchat_post",
  "roomchat_check", "roomchat_task_create", "roomchat_task_list",
  "roomchat_task_update", "roomchat_heartbeat", "roomchat_presence"]) {
  assert.ok(room.includes(`"${fn}"`), `RPC ${fn} not called`);
}
for (const param of ["p_room", "p_name", "p_token", "p_title", "p_member_name",
  "p_new_name", "p_task_id", "p_assignee_name", "p_designated_name", "p_after_id"]) {
  assert.ok(room.includes(param), `param ${param} missing`);
}
ok("full RPC contract wired with p_room/p_name/p_token auth");

// Duplicate member name: honest error, no auto-rename retry loop.
assert.match(room, /roomNameTaken/);
assert.ok(!/attempt \+ 2|NameTakenRenamed/.test(room), "auto-rename remains");
assert.match(room, /clearInvite\(\);[\s\S]{0,200}?busy\("room-invite-member", true/);
ok("duplicate name errors honestly, stale invite cleared first");

// Destructive actions confirm in the modal before the RPC fires.
for (const key of ["roomConfirmCloseTitle", "roomConfirmDeleteTitle",
  "roomConfirmLeaveTitle", "roomConfirmRemoveTitle", "roomConfirmRotateTitle",
  "roomConfirmTaskDeleteTitle"]) {
  assert.ok(room.includes(key), `confirm ${key} missing`);
}
assert.match(css, /\.room-modal-backdrop \{[^}]*display: flex; overflow-y: auto/);
assert.match(css, /\.room-modal \{ margin: auto;/);
ok("close/delete/leave/remove/rotate/task-delete confirm via modal");

// Owner-only UI is disabled for known non-owners, with a reason.
assert.match(html, /room-owner-only/);
assert.match(room, /nonOwner/);
assert.match(room, /roomOwnerOnlyNote/);
assert.match(room, /ownerControls/);
ok("owner-only controls gated + explained for non-owners");

// Old schema: honest re-run instruction in both languages.
assert.match(room, /isSchemaOutdated/);
assert.match(i18n, /roomSchemaOutdated: \{ en: "[^"]*schema\.sql[^"]*", id: "[^"]*Run ulang[^"]*" \}/);
assert.match(room, /roomchat_presence", auth\(entry\)/); // chat fallback
ok("schema-outdated message + presence fallback");

// Incremental poll + presence + empty states.
assert.match(room, /p_after_id: lastMessageId/);
for (const key of ["roomNoRooms", "roomNoActiveRoom", "roomNoMembers",
  "roomTaskEmpty", "roomEmptyChat", "roomChatNoRoom", "roomClosedNote",
  "roomObserverNote"]) {
  assert.ok(room.includes(key) || html.includes(key), `empty state ${key} missing`);
}
ok("incremental poll, presence, clear empty states");

// Every room/broadcast string the UI asks for exists in EN and ID.
const used = new Set();
for (const m of room.matchAll(/\bt\("((?:room|broadcast|prompt|exportChat)[A-Za-z]+)"/g)) used.add(m[1]);
const panel = html.slice(html.indexOf('id="panel-room"'), html.indexOf('id="panel-downloads"'));
for (const m of panel.matchAll(/data-i18n(?:-placeholder|-aria|-title)?="([A-Za-z]+)"/g)) used.add(m[1]);
for (const s of ["Open", "Doing", "Blocked", "Done"]) used.add(`roomTaskStatus${s}`);
for (const key of used) {
  assert.match(i18n, new RegExp(`${key}: \\{ en: ".+", id: ".+" \\}`), `i18n ${key}`);
}
ok(`${used.size} room/broadcast strings present in EN + ID`);


// Media: attach in composer, chunked RPCs, blob render, download
// with the real name, revoke on room switch. No public bucket.
for (const id of ["room-attach", "room-attach-input",
  "room-attach-preview", "room-attach-thumb", "room-attach-progress",
  "room-attach-remove"]) {
  assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
}
assert.doesNotMatch(html, /id="room-attach-input"[^>]*accept=/,
  "attach must accept every file type, not only image/video");
for (const fn of ["roomchat_media_begin", "roomchat_media_chunk",
  "roomchat_media_finish", "roomchat_media_get_chunk"]) {
  assert.ok(room.includes(`"${fn}"`), `RPC ${fn} not called`);
}
assert.match(room, /MEDIA_CHUNK = 512 \* 1024/);
assert.match(room, /validateMediaFile/);
assert.match(room, /URL\.createObjectURL/);
assert.match(room, /URL\.revokeObjectURL/);
// Saved name is the real name made Windows-safe (path/reserved
// names), never a generic download.bin.
assert.match(room, /a\.download = saved/);
assert.match(room, /safeDownloadName\(media\.name/);
// CSP img-src 'self' data: blocks blob: previews (broken PNG icon
// field bug): images preview via data:, video is icon + download.
assert.match(room, /img\.src = cached\.dataUrl/);
assert.doesNotMatch(room, /img\.src = cached\.url/);
assert.match(css, /\.room-msg-media img, \.room-msg-media video/);
assert.ok(!/storage\/v1|getPublicUrl|createSignedUrl/.test(room),
  "media must not use a Storage bucket");
ok("media attach/preview/progress, chunk RPCs, blob img/video, named download, no bucket");

console.log(`\nALL ${passed} CHECKS PASSED`);
