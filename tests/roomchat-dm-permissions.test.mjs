// DM + per-member permissions + work_role (Lane A contract).
// Static schema asserts + mock-RPC CLI/ai-worker behaviour + live
// Postgres schema test when local PG binaries exist (initdb via
// runuser when root; ROOMCHAT_PG_REQUIRED=1 turns a skip into a
// failure). Run: node tests/roomchat-dm-permissions.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync,
  readdirSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
const worker = join(root, "roomchat/agent/ai-worker.mjs");
const schema = readFileSync(
  join(root, "roomchat/supabase/schema.sql"), "utf8");
const skill = readFileSync(join(root, "roomchat/agent/SKILL.md"), "utf8");
const tmp = mkdtempSync(join(tmpdir(), "dm-perm-test-"));
let passed = 0;
const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- 1. static schema contract -------------------------------------
for (const col of ["work_role", "can_post", "can_dm", "can_tasks",
  "can_media"]) {
  assert.match(schema, new RegExp(
    `add column if not exists ${col}\\b`), `members.${col} upgrade`);
}
assert.match(schema, /work_role text not null default ''\s*\n?\s*check \(char_length\(work_role\) <= 40\)/);
assert.match(schema,
  /dm_to_member_id uuid\s*\n?\s*references public\.members \(id\) on delete cascade/);
assert.doesNotMatch(schema,
  /dm_to_member_id uuid[^,;]*on delete set null/,
  "DM must cascade, never become public via set null");
assert.match(schema, /create index if not exists messages_dm/);
const fnSlice = (name, next) => {
  const a = schema.indexOf(`function public.${name}(`);
  assert.ok(a >= 0, `${name} exists`);
  const b = next ? schema.indexOf(`function public.${next}(`, a)
    : schema.length;
  return schema.slice(a, b > a ? b : schema.length);
};
const checkFn = fnSlice("roomchat_check", "roomchat_media_begin");
assert.match(checkFn, /dm_to_member_id is null\s*\n?\s*or msg\.member_id = a\.member_id\s*\n?\s*or msg\.dm_to_member_id = a\.member_id/,
  "check visibility: room, or DM sender/recipient only");
assert.match(checkFn, /as dm_to/);
assert.match(checkFn, /as from_work_role/);
const dmFn = fnSlice("roomchat_dm_post", "roomchat_check");
assert.match(dmFn, /observers cannot/);
assert.match(dmFn, /can_dm/);
assert.match(dmFn, /lock_open_room/, "closed room rejects DM");
assert.doesNotMatch(dmFn, /check_relay|advance_chain/,
  "relay mode must not apply to DM");
assert.match(dmFn, /touch_presence/);
const postFn = fnSlice("roomchat_post", "roomchat_dm_post");
assert.match(postFn, /can_post/);
assert.match(postFn, /dm_to_member_id is null/,
  "room reply_to must be a room message");
for (const [fn, next] of [
  ["roomchat_task_create", "roomchat_task_list"],
  ["roomchat_task_update", "roomchat_heartbeat"],
  ["roomchat_task_edit", "roomchat_task_delete"],
  ["roomchat_task_delete", null],
  ["roomchat_media_begin", "roomchat_media_chunk"],
  ["roomchat_media_finish", "roomchat_media_info"],
]) {
  const perm = fn.includes("task") ? "can_tasks" : "can_media";
  assert.match(fnSlice(fn, next), new RegExp(perm),
    `${fn} enforces ${perm}`);
}
const setPermFn = fnSlice("roomchat_set_permissions",
  "roomchat_task_edit");
assert.match(setPermFn, /only the room owner/);
assert.match(setPermFn, /\[:cntrl:\]/);
for (const sig of [
  "roomchat_dm_post(text, text, text, text, text, bigint, text)",
  "roomchat_set_permissions(text, text, text, text, text, boolean, boolean, boolean, boolean)",
]) {
  assert.ok(schema.split(sig).length >= 3,
    `${sig} in revoke-from-public + grant lists`);
}
assert.match(fnSlice("roomchat_presence", "roomchat_room_info"),
  /work_role/);
assert.match(fnSlice("roomchat_room_info", "roomchat_rename_room"),
  /can_post/);
assert.match(skill, /dm --to/);
assert.match(skill, /do not\s+forward DM/i);
// Verifier lane A: require_perm re-reads role (observer rejected
// under the room lock), caption needs can_post, DM to observer
// rejected, set_role turn repair chain-only, last_message_id
// cursor contract documented (not changed).
const requireFn = fnSlice("roomchat__require_perm",
  "roomchat__revoke_member");
assert.match(requireFn, /role = 'observer'[\s\S]*observers cannot/,
  "require_perm rejects observers on the re-read row");
const finishFn = fnSlice("roomchat_media_finish",
  "roomchat_media_info");
assert.match(finishFn,
  /btrim\(v_upload\.caption\)[\s\S]*require_perm\(a\.member_id, 'can_post'\)/,
  "media_finish: non-empty caption needs can_post");
assert.match(dmFn, /v_target\.role = 'observer'[\s\S]*observers cannot receive/,
  "DM to observer rejected server-side");
const setRoleFn = fnSlice("roomchat_set_role",
  "roomchat_set_permissions");
assert.equal((setRoleFn.match(/relay_mode='chain'/g) || []).length, 2,
  "set_role turn repair is chain-only (both updates)");
assert.match(schema, /last_message_id[\s\S]{0,400}cursor/,
  "last_message_id cursor contract documented");
assert.match(postFn, /v_member := public\.roomchat__require_perm/,
  "post rechecks role under the room lock");
// Oversize side-chat protocol (CLI/SKILL, no schema change).
const cliSrc = readFileSync(cli, "utf8");
assert.match(cliSrc, /share-sidechat --account/);
assert.match(cliSrc, /\[musedeck-sidechat account=/);
assert.match(skill, /share-sidechat --account Alpha/);
assert.match(skill, /new side chat in your own Muse account/i);
assert.match(skill, /never your main chat/i);
const workerSrc = readFileSync(worker, "utf8");
assert.match(workerSrc, /side-chat protocol/);
assert.match(workerSrc, /never[\s\S]{0,80}invent a thread link/);
ok("static schema + SKILL contract");

// --- 2. mock RPC + mock AI -----------------------------------------
const rooms = new Map();
function room(slug) {
  if (!rooms.has(slug)) rooms.set(slug, {
    slug, mode: "parallel", turn: null, designated: null,
    closed: false, messages: [], nextId: 1,
    roles: { dre: "owner", alpha: "agent", Beta: "agent",
      Gamma: "agent", Robot: "agent" },
    perms: {}, workRoles: { Beta: "riset" },
  });
  return rooms.get(slug);
}
function seed(slug, from, body, extra = {}) {
  const r = room(slug);
  const m = { id: r.nextId++, from, body, reply_to: null,
    client_id: null, dm_to: null, ...extra };
  r.messages.push(m); return m;
}
let aiCalls = [];
const rpcCalls = [];
const server = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", () => {
    const send = (code, out) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    };
    if (req.url.endsWith("/chat/completions")) {
      aiCalls.push(JSON.parse(raw || "{}"));
      return send(200, { choices: [{ message:
        { content: "jawaban privat." } }] });
    }
    if (req.url.endsWith("/models")) return send(200, { data: [] });
    const fn = req.url.split("/").pop();
    const a = JSON.parse(raw || "{}");
    rpcCalls.push({ fn, a });
    const r = room(a.p_room || "?");
    const name = a.p_name;
    const members = Object.entries(r.roles).map(([n, role]) => ({
      name: n, role, work_role: r.workRoles[n] || "",
      can_post: true, can_dm: true, can_tasks: true,
      can_media: true, ...(r.perms[n] || {}),
    }));
    if (fn === "roomchat_join") return send(200, { mode: r.mode,
      turn: r.turn, designated: r.designated, closed: r.closed,
      role: r.roles[name] || "agent",
      last_message_id: r.nextId - 1 });
    if (fn === "roomchat_heartbeat") return send(200, { ok: true });
    if (fn === "roomchat_room_info") return send(200, {
      mode: r.mode, turn: r.turn, designated: r.designated,
      closed: r.closed, role: r.roles[name] || "agent", members,
      last_message_id: r.nextId - 1 });
    if (fn === "roomchat_check") {
      // Mirror server visibility, except leakguard room which
      // simulates a buggy server returning someone else's DM.
      const visible = r.messages.filter((m) =>
        slugLeak(r) || !m.dm_to || m.dm_to === name ||
        m.from === name);
      return send(200, { mode: r.mode, closed: r.closed,
        messages: visible.filter((m) => m.id > a.p_after_id)
          .slice(0, a.p_limit || 50).map((m) => ({ ...m,
            from_role: r.roles[m.from] || "agent",
            from_work_role: r.workRoles[m.from] || "",
            reply_to_from: m.reply_to
              ? r.messages.find((x) => x.id === m.reply_to)?.from
                ?? null : null })) });
    }
    if (fn === "roomchat_post" || fn === "roomchat_dm_post") {
      if (r.closed) return send(400,
        { message: "roomchat: room is closed" });
      const dup = r.messages.find((m) => m.from === name &&
        a.p_client_id && m.client_id === a.p_client_id);
      if (dup) return send(200, { id: dup.id, room: r.slug,
        from: name, dm_to: dup.dm_to, body: dup.body,
        duplicate: true });
      const m = seed(r.slug, name, a.p_body, {
        reply_to: a.p_reply_to ?? null,
        client_id: a.p_client_id,
        dm_to: fn === "roomchat_dm_post" ? a.p_to : null });
      return send(200, { id: m.id, room: r.slug, from: name,
        dm_to: m.dm_to, body: m.body, duplicate: false,
        next_turn: null });
    }
    return send(404, { message: `unknown ${fn}` });
  });
});
const slugLeak = (r) => r.slug === "leakguard";
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;
const envFor = (slug, name = "alpha", extra = {}) => ({
  ...process.env, SUPABASE_URL: url, ANON_KEY: "anon", ROOM: slug,
  NAME: name, TOKEN: "tok", ROOMCHAT_REPORT_EVERY_SECONDS: "3600",
  ...extra });
function run(file, args, env, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [file, ...args],
      { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "", killed = false;
    const t = setTimeout(() => { killed = true; p.kill("SIGKILL"); },
      timeoutMs);
    p.stdout.on("data", (d) => out += d);
    p.stderr.on("data", (d) => err += d);
    p.on("close", (code) => { clearTimeout(t);
      resolve({ code, out, err, killed }); });
  });
}
const entryOf = (file) => Object.values(
  JSON.parse(readFileSync(file, "utf8")).rooms)[0];

// CLI dm + post --dm alias
let r = await run(cli,
  ["dm", "--to", "Beta", "--body", "halo privat", "--json"],
  envFor("dmcli"));
assert.equal(r.code, 0, r.out + r.err);
let out = JSON.parse(r.out);
assert.equal(out.dm_to, "Beta");
assert.equal(out.duplicate, false);
let call = rpcCalls.filter((c) => c.fn === "roomchat_dm_post").at(-1);
assert.equal(call.a.p_to, "Beta");
assert.equal(call.a.p_body, "halo privat");
r = await run(cli, ["post", "--dm", "Beta", "alias privat", "--json"],
  envFor("dmcli"));
assert.equal(r.code, 0, r.out + r.err);
assert.equal(JSON.parse(r.out).dm_to, "Beta");
r = await run(cli, ["dm", "--body", "tanpa tujuan"], envFor("dmcli"));
assert.equal(r.code, 2, "dm without --to is usage error");
r = await run(cli, ["dm", "--to", "Beta"], envFor("dmcli"));
assert.equal(r.code, 2, "dm without body is usage error");
ok("CLI dm + post --dm alias + usage errors");

// check: dm_to/from_work_role/for_me + DM reply hint
seed("checkdm", "dre", "pengumuman room");
const dmIn = seed("checkdm", "Beta", "rahasia buat alpha",
  { dm_to: "alpha" });
seed("checkdm", "Beta", "rahasia buat gamma", { dm_to: "Gamma" });
const checkState = join(tmp, "checkdm.json");
r = await run(cli, ["check", "--after", "0", "--state", checkState,
  "--json"], envFor("checkdm"));
assert.equal(r.code, 0, r.out + r.err);
out = JSON.parse(r.out);
const dmMsg = out.messages.find((m) => m.id === dmIn.id);
assert.equal(dmMsg.dm_to, "alpha");
assert.equal(dmMsg.from_work_role, "riset");
assert.equal(dmMsg.for_me, true, "DM to me is for_me");
assert.ok(!out.messages.some((m) => m.body.includes("buat gamma")),
  "other pair's DM not delivered");
assert.ok(out.actionable_ids.includes(dmIn.id));
assert.match(out.next, /dm --to Beta/,
  "next hint must say DM reply, not room post");
ok("check DM for_me/dm_to/from_work_role/hint");

// client guard: buggy server returns other pair's DM -> not for_me,
// never pending
seed("leakguard", "Beta", "bukan buat alpha", { dm_to: "Gamma" });
const leakState = join(tmp, "leak.json");
r = await run(cli, ["check", "--after", "0", "--state", leakState,
  "--json"], envFor("leakguard"));
out = JSON.parse(r.out);
assert.equal(out.messages[0].for_me, false);
assert.deepEqual(out.pending_ids, []);
ok("client guard: DM to someone else is never for_me/pending");

// wait: chain turn elsewhere, DM still delivered actionable
room("waitdm").mode = "chain"; room("waitdm").turn = "Beta";
const wDm = seed("waitdm", "Beta", "dm saat bukan giliranmu",
  { dm_to: "alpha" });
const waitState = join(tmp, "waitdm.json");
r = await run(cli, ["wait", "--after", "0", "--interval", "1",
  "--timeout", "5", "--state", waitState], envFor("waitdm"));
assert.equal(r.code, 0, r.out + r.err);
out = JSON.parse(r.out);
assert.equal(out.type, "message");
assert.equal(out.can_reply, false, "room relay still not my turn");
assert.equal(out.turn_blocked, false,
  "DM pending is not turn-blocked");
assert.ok(out.actionable_ids.includes(wDm.id));
assert.match(out.next, /dm --to Beta/);
ok("wait delivers DM despite chain turn elsewhere");

// ack exactness: DM reply acks only DM; room reply acks room
// batch but never an older DM
seed("ackdm", "dre", "room satu");
const aDm = seed("ackdm", "Beta", "dm dua", { dm_to: "alpha" });
const aRoom3 = seed("ackdm", "dre", "room tiga");
const ackState = join(tmp, "ackdm.json");
r = await run(cli, ["check", "--after", "0", "--state", ackState,
  "--json"], envFor("ackdm"));
assert.equal(JSON.parse(r.out).pending_ids.length, 3);
r = await run(cli, ["dm", "--to", "Beta", "--body", "balas dm",
  "--reply-to", String(aDm.id), "--client-id", `reply-${aDm.id}`,
  "--state", ackState, "--json"], envFor("ackdm"));
assert.equal(r.code, 0, r.out + r.err);
assert.deepEqual(entryOf(ackState).pending.map((m) => m.id),
  [1, aRoom3.id], "DM reply acks exactly the DM");
r = await run(cli, ["post", "--reply-to", String(aRoom3.id),
  "--client-id", `reply-${aRoom3.id}`, "--state", ackState,
  "@dre balas room"], envFor("ackdm"));
assert.equal(r.code, 0, r.out + r.err);
assert.deepEqual(entryOf(ackState).pending, [],
  "room batch reply acks room pending");
seed("ackdm2", "Beta", "dm lama", { dm_to: "alpha" });
const bRoom = seed("ackdm2", "dre", "room baru");
const ack2State = join(tmp, "ackdm2.json");
await run(cli, ["check", "--after", "0", "--state", ack2State,
  "--json"], envFor("ackdm2"));
r = await run(cli, ["post", "--reply-to", String(bRoom.id),
  "--client-id", `reply-${bRoom.id}`, "--state", ack2State,
  "@dre balas room dulu"], envFor("ackdm2"));
assert.equal(r.code, 0, r.out + r.err);
assert.deepEqual(entryOf(ack2State).pending.map((m) => m.id), [1],
  "room reply must not ack an older DM pending");
ok("ack exactness across DM/room lanes");

// closed room DM: same dead/closed handling as post
room("closeddm").closed = true;
r = await run(cli, ["dm", "--to", "Beta", "--body", "halo"],
  envFor("closeddm"));
assert.notEqual(r.code, 0);
assert.match(r.err, /room is closed/);
ok("DM into closed room rejected like post");

// ai-worker: DM trigger replies via DM even in chain turn
// elsewhere + past room cap; room content not in DM prompt
room("workerdm").mode = "chain"; room("workerdm").turn = "Beta";
seed("workerdm", "dre", "ROOMSECRET pengumuman");
for (let i = 0; i < 10; i++) seed("workerdm", "Beta", `agent ${i}`);
const wTarget = seed("workerdm", "Beta", "tolong cek privat",
  { dm_to: "Robot" });
aiCalls = []; rpcCalls.length = 0;
const invite = `musedeck://room?url=${encodeURIComponent(url)}` +
  `&anon=anon&room=workerdm&name=Robot&token=tok`;
r = await run(worker, ["--once", "--both"], {
  ...process.env, ROOM_INVITE: invite,
  AI_BASE_URL: `${url}/v1`, AI_MODEL: "test-model",
  ROOMCHAT_STATE: join(tmp, "workerdm.json") });
assert.equal(r.code, 0, r.out + r.err);
const dmPosts = rpcCalls.filter((c) => c.fn === "roomchat_dm_post");
const roomPosts = rpcCalls.filter((c) => c.fn === "roomchat_post");
assert.equal(dmPosts.length, 1, `DM reply via dm_post: ${r.err}`);
assert.equal(dmPosts[0].a.p_to, "Beta");
assert.equal(dmPosts[0].a.p_reply_to, wTarget.id);
assert.equal(roomPosts.length, 0, "DM answer never lands in room");
assert.ok(aiCalls.length >= 1);
assert.ok(!JSON.stringify(aiCalls).includes("ROOMSECRET"),
  "room content must not leak into DM prompt");
ok("ai-worker DM reply: DM channel, relay+cap bypass, prompt isolated");

// ai-worker permission: can_dm off -> no AI spend, no post loop,
// pending kept with backoff
room("workerperm").perms.Robot = { can_dm: false };
seed("workerperm", "Beta", "dm tapi izin mati", { dm_to: "Robot" });
aiCalls = []; rpcCalls.length = 0;
const permState = join(tmp, "workerperm.json");
const permInvite = `musedeck://room?url=${encodeURIComponent(url)}` +
  `&anon=anon&room=workerperm&name=Robot&token=tok`;
for (let i = 0; i < 2; i++) {
  r = await run(worker, ["--once", "--both"], {
    ...process.env, ROOM_INVITE: permInvite,
    AI_BASE_URL: `${url}/v1`, AI_MODEL: "test-model",
    ROOMCHAT_STATE: permState });
  assert.equal(r.code, 0, r.out + r.err);
}
assert.equal(aiCalls.length, 0,
  "can_dm off: worker must not spend AI calls in a loop");
assert.equal(rpcCalls.filter((c) =>
  c.fn === "roomchat_dm_post").length, 0);
assert.equal(entryOf(permState).pending.length, 1,
  "permission-blocked DM stays pending, not acked");
ok("ai-worker respects can_dm without looping");

// ai-worker DM loop guard: 10+ agent DMs since last owner
// message -> no auto-reply spend, pending kept (room cap is a
// separate counter; owner DM would reset the guard)
for (let i = 0; i < 11; i++) {
  seed("workerloop", "Beta", `dm loop ${i}`, { dm_to: "Robot" });
}
aiCalls = []; rpcCalls.length = 0;
const loopInvite = `musedeck://room?url=${encodeURIComponent(url)}` +
  `&anon=anon&room=workerloop&name=Robot&token=tok`;
r = await run(worker, ["--once", "--both"], {
  ...process.env, ROOM_INVITE: loopInvite,
  AI_BASE_URL: `${url}/v1`, AI_MODEL: "test-model",
  ROOMCHAT_STATE: join(tmp, "workerloop.json") });
assert.equal(r.code, 0, r.out + r.err);
assert.equal(aiCalls.length, 0, "DM loop guard stops AI spend");
assert.equal(rpcCalls.filter((c) =>
  c.fn === "roomchat_dm_post").length, 0);
ok("ai-worker DM loop guard (separate from room cap)");

// share-sidechat: valid marker to room + DM + note; deterministic
// client-id dedupes a retry; every malformed variant posts nothing
const threadUrl = "https://muse.ai/thread/abcDEF123-xyz789";
const marker = `[musedeck-sidechat account="Alpha" ` +
  `url="${threadUrl}" label="report.pdf (52 MB)"]`;
rpcCalls.length = 0;
r = await run(cli, ["share-sidechat", "--account", "Alpha",
  "--url", threadUrl, "--label", "report.pdf (52 MB)", "--json"],
  envFor("sidechat"));
assert.equal(r.code, 0, r.out + r.err);
out = JSON.parse(r.out);
assert.equal(out.marker, marker);
call = rpcCalls.filter((c) => c.fn === "roomchat_post").at(-1);
assert.equal(call.a.p_body, marker, "room body is the exact marker");
assert.match(call.a.p_client_id, /^sidechat-[0-9a-f]{32}$/);
const shareClientId = call.a.p_client_id;
r = await run(cli, ["share-sidechat", "--account", "Alpha",
  "--url", threadUrl, "--label", "report.pdf (52 MB)", "--json"],
  envFor("sidechat"));
assert.equal(JSON.parse(r.out).duplicate, true,
  "same share retry dedupes, no second marker");
assert.equal(rpcCalls.filter((c) => c.fn === "roomchat_post")
  .at(-1).a.p_client_id, shareClientId);
r = await run(cli, ["share-sidechat", "--account", "Alpha",
  "--url", threadUrl, "--label", "report.pdf (52 MB)",
  "--dm", "Beta", "--note", "file besar buat Beta", "--json"],
  envFor("sidechat"));
assert.equal(r.code, 0, r.out + r.err);
call = rpcCalls.filter((c) => c.fn === "roomchat_dm_post").at(-1);
assert.equal(call.a.p_to, "Beta");
assert.equal(call.a.p_body, `${marker}\nfile besar buat Beta`);
assert.notEqual(call.a.p_client_id, shareClientId,
  "DM share is a different dedupe key than the room share");
r = await run(cli, ["share-sidechat", "--account", "Alpha",
  "--url", threadUrl, "--label", "x (1 MB)",
  "--client-id", "my-share-1", "--json"], envFor("sidechat"));
assert.equal(rpcCalls.filter((c) => c.fn === "roomchat_post")
  .at(-1).a.p_client_id, "my-share-1");
ok("CLI share-sidechat room/DM/note/client-id + dedupe");

const rpcBefore = rpcCalls.length;
const badShares = [
  ["--account", "Alpha", "--url",
    "http://muse.ai/thread/abcDEF123-xyz789", "--label", "x"],
  ["--account", "Alpha", "--url",
    "https://muse.ai.evil.com/thread/abcDEF123-xyz789",
    "--label", "x"],
  ["--account", "Alpha", "--url",
    "https://www.muse.ai/thread/abcDEF123-xyz789", "--label", "x"],
  ["--account", "Alpha", "--url", `${threadUrl}?x=1`, "--label", "x"],
  ["--account", "Alpha", "--url", `${threadUrl}#frag`, "--label", "x"],
  ["--account", "Alpha", "--url",
    "https://muse.ai:443/thread/abcDEF123-xyz789", "--label", "x"],
  ["--account", "Alpha", "--url",
    "https://user:pass@muse.ai/thread/abcDEF123-xyz789",
    "--label", "x"],
  ["--account", "Alpha", "--url",
    "https://muse.ai/thread/new", "--label", "x"],
  ["--account", "Alpha", "--url",
    "https://muse.ai/thread/abc_def12345", "--label", "x"],
  ["--account", "Alpha", "--url", `${threadUrl}/`, "--label", "x"],
  ["--account", "Alpha", "--url",
    "https://MUSE.AI/thread/abcDEF123-xyz789", "--label", "x"],
  ["--account", "Al\u202epha", "--url", threadUrl, "--label", "x"],
  ["--account", 'Al"pha', "--url", threadUrl, "--label", "x"],
  ["--account", "Alpha", "--url", threadUrl, "--label", "a]b"],
  ["--account", "Alpha", "--url", threadUrl, "--label", 'a"b'],
  ["--account", "Alpha", "--url", threadUrl,
    "--label", "x".repeat(121)],
  ["--account", "Alpha", "--url", threadUrl, "--label", "x",
    "--note", "satu\ndua"],
  ["--account", "Alpha", "--url", threadUrl, "--label", "x",
    "--note", "[musedeck-sidechat palsu]"],
  ["--account", "Alpha", "--url", threadUrl],
  ["--url", threadUrl, "--label", "x"],
  ["--account", "Alpha", "--label", "x"],
  ["--account", "Alpha", "--url", threadUrl, "--label", "x",
    "--dm", "Be ta"],
];
for (const args of badShares) {
  r = await run(cli, ["share-sidechat", ...args], envFor("sidechat"));
  assert.equal(r.code, 2,
    `invalid share must usage-error: ${args.join(" ")} -> ${r.out}${r.err}`);
}
assert.equal(rpcCalls.length, rpcBefore,
  "invalid share-sidechat posts nothing");
ok("CLI share-sidechat invalid url/account/label/note rejected");

// send-file oversize: error carries the side-chat protocol hint,
// no RPC attempted
const bigPath = join(tmp, "big.bin");
writeFileSync(bigPath, "");
truncateSync(bigPath, 25 * 1024 * 1024 + 1);
r = await run(cli, ["send-file", bigPath], envFor("sidechat"));
assert.equal(r.code, 2, r.out + r.err);
assert.match(r.err, /file too large/);
assert.match(r.err, /share-sidechat --account/);
assert.match(r.err, /NEW side chat in your own Muse account/);
assert.match(r.err, /Never invent a thread link/);
assert.match(r.err, /never use your main chat/);
assert.equal(rpcCalls.length, rpcBefore,
  "oversize send-file attempts no upload RPC");
const bigImg = join(tmp, "big.png");
writeFileSync(bigImg, "");
truncateSync(bigImg, 8 * 1024 * 1024 + 1);
r = await run(cli, ["send-file", bigImg], envFor("sidechat"));
assert.equal(r.code, 2);
assert.match(r.err, /image limit is 8 MB[\s\S]*share-sidechat/);
ok("send-file oversize error hints side-chat protocol");
server.close();

// --- 3. live Postgres ----------------------------------------------
function pgBin() {
  const base = "/usr/lib/postgresql";
  if (!existsSync(base)) return null;
  const vers = readdirSync(base).sort().reverse();
  for (const v of vers) {
    const bin = join(base, v, "bin");
    if (existsSync(join(bin, "initdb"))) return bin;
  }
  return null;
}
const bin = pgBin();
if (!bin) {
  const msg = "SKIP live Postgres: no local PG binaries found";
  if (process.env.ROOMCHAT_PG_REQUIRED === "1") assert.fail(msg);
  console.log(msg);
} else {
  const pgTmp = mkdtempSync(join(tmpdir(), "dm-pg-"));
  const data = join(pgTmp, "data"), sock = join(pgTmp, "sock");
  spawnSync("mkdir", ["-p", sock]);
  const asPg = process.getuid?.() === 0;
  if (asPg) {
    spawnSync("chown", ["-R", "postgres:postgres", pgTmp]);
    chmodSync(pgTmp, 0o755);
  }
  const wrap = (cmd, args) => asPg
    ? spawnSync("runuser", ["-u", "postgres", "--", cmd, ...args],
      { encoding: "utf8" })
    : spawnSync(cmd, args, { encoding: "utf8" });
  const port = 55000 + (process.pid % 900);
  let started = false;
  try {
    let p = wrap(join(bin, "initdb"),
      ["-D", data, "-U", "postgres", "--auth=trust"]);
    assert.equal(p.status, 0, `initdb: ${p.stderr}`);
    p = wrap(join(bin, "pg_ctl"), ["-D", data, "-o",
      `-k ${sock} -p ${port} -c listen_addresses=''`,
      "-l", join(pgTmp, "log"), "start"]);
    assert.equal(p.status, 0, `pg_ctl start: ${p.stderr}`);
    started = true;
    const psql = (input, expectFail = false) => {
      const q = spawnSync(join(bin, "psql"),
        ["-h", sock, "-p", String(port), "-U", "postgres",
         "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"],
        { input, encoding: "utf8" });
      if (expectFail) {
        assert.notEqual(q.status, 0, `expected SQL fail: ${input}`);
        return q.stderr;
      }
      assert.equal(q.status, 0, `SQL: ${input}\n${q.stderr}`);
      return q.stdout.trim();
    };
    psql("create role anon nologin; " +
      "create role authenticated nologin; " +
      "grant usage on schema public to anon, authenticated;");
    // Old-shape tables first: proves in-place upgrade.
    psql(`create table public.rooms (id uuid primary key
        default gen_random_uuid(), slug text not null unique,
        title text not null default '', relay_mode text not null
        default 'parallel', turn_member_id uuid,
        designated_member_id uuid, created_at timestamptz
        not null default now());
      create table public.members (id uuid primary key
        default gen_random_uuid(), room_id uuid not null
        references public.rooms(id) on delete cascade,
        name text not null, role text not null default 'agent',
        token_hash text not null unique, position integer not null,
        created_at timestamptz not null default now(),
        unique(room_id, name), unique(room_id, position));
      create table public.messages (id bigint generated always
        as identity primary key, room_id uuid not null
        references public.rooms(id) on delete cascade,
        member_id uuid not null references public.members(id)
        on delete cascade, body text not null,
        reply_to bigint references public.messages(id)
        on delete set null, client_id text,
        created_at timestamptz not null default now());`);
    const schemaPath = join(root, "roomchat/supabase/schema.sql");
    for (let i = 0; i < 2; i++) {
      const q = spawnSync(join(bin, "psql"),
        ["-h", sock, "-p", String(port), "-U", "postgres",
         "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q",
         "-f", schemaPath], { encoding: "utf8" });
      assert.equal(q.status, 0, `schema run ${i + 1}: ${q.stderr}`);
    }
    ok("live PG: old-shape upgrade + schema re-run idempotent");
    const fmt = (v) => v === null ? "null"
      : typeof v === "boolean" ? String(v)
      : `'${String(v).replaceAll("'", "''")}'`;
    const rpc = (fn, args) => JSON.parse(psql(
      `set role anon; select public.${fn}(` +
      Object.entries(args).map(([k, v]) => `${k} := ${fmt(v)}`)
        .join(",") + ");").split("\n").at(-1));
    const rpcFail = (fn, args) => psql(
      `set role anon; select public.${fn}(` +
      Object.entries(args).map(([k, v]) => `${k} := ${fmt(v)}`)
        .join(",") + ");", true);

    const created = rpc("roomchat_create_room", { p_slug: "dm-room",
      p_title: "", p_mode: "chain", p_owner_name: "Dre" });
    const dre = created.token;
    const add = (name, role = "agent") => rpc(
      "roomchat_add_member", { p_room: "dm-room", p_name: "Dre",
        p_token: dre, p_member_name: name, p_role: role }).token;
    const alpha = add("Alpha"), beta = add("Beta"),
      gamma = add("Gamma"), obs = add("Obs", "observer");
    const as = (name, token) =>
      ({ p_room: "dm-room", p_name: name, p_token: token });

    // set_permissions: owner only, trim, validation, target rules
    let err = rpcFail("roomchat_set_permissions",
      { ...as("Alpha", alpha), p_member_name: "Beta",
        p_work_role: "x", p_can_post: true, p_can_dm: true,
        p_can_tasks: true, p_can_media: true });
    assert.match(err, /only the room owner/);
    err = rpcFail("roomchat_set_permissions",
      { ...as("Dre", dre), p_member_name: "Dre",
        p_work_role: "", p_can_post: false, p_can_dm: true,
        p_can_tasks: true, p_can_media: true });
    assert.match(err, /owner/);
    err = rpcFail("roomchat_set_permissions",
      { ...as("Dre", dre), p_member_name: "Beta",
        p_work_role: "x".repeat(41), p_can_post: true,
        p_can_dm: true, p_can_tasks: true, p_can_media: true });
    assert.match(err, /work_role/);
    err = rpcFail("roomchat_set_permissions",
      { ...as("Dre", dre), p_member_name: "Beta",
        p_work_role: "a\tb", p_can_post: true, p_can_dm: true,
        p_can_tasks: true, p_can_media: true });
    assert.match(err, /work_role/);
    let perm = rpc("roomchat_set_permissions",
      { ...as("Dre", dre), p_member_name: "Alpha",
        p_work_role: "  riset  ", p_can_post: false,
        p_can_dm: true, p_can_tasks: false, p_can_media: false });
    assert.equal(perm.work_role, "riset");
    assert.equal(perm.can_post, false);
    assert.equal(perm.name, "Alpha");
    const info = rpc("roomchat_room_info", as("Dre", dre));
    const alphaInfo = info.members.find((m) => m.name === "Alpha");
    assert.deepEqual([alphaInfo.work_role, alphaInfo.can_post,
      alphaInfo.can_dm, alphaInfo.can_tasks, alphaInfo.can_media],
      ["riset", false, true, false, false]);
    const pres = rpc("roomchat_presence", as("Dre", dre));
    assert.equal(pres.members.find((m) => m.name === "Alpha")
      .work_role, "riset");
    ok("live PG: set_permissions + room_info/presence fields");

    // can_post enforced (owner exempt), DM bypasses relay+can_post
    err = rpcFail("roomchat_post", { ...as("Alpha", alpha),
      p_body: "alpha room", p_reply_to: null,
      p_client_id: "a-room-1" });
    assert.match(err, /can_post/);
    const ownerMsg = rpc("roomchat_post", { ...as("Dre", dre),
      p_body: "pengumuman", p_reply_to: null,
      p_client_id: "dre-1" });
    assert.equal(ownerMsg.dm_to, null);
    const dm1 = rpc("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Beta", p_body: "rahasia alpha-beta",
      p_reply_to: null, p_client_id: "dm-1" });
    assert.equal(dm1.dm_to, "Beta");
    assert.equal(dm1.duplicate, false);
    // visibility: pair only, owner does NOT see others' DM
    const bodies = (name, token) => rpc("roomchat_check",
      { ...as(name, token), p_after_id: 0, p_limit: 50 })
      .messages;
    assert.ok(bodies("Beta", beta)
      .some((m) => m.id === dm1.id && m.dm_to === "Beta" &&
        m.from_work_role === "riset"));
    assert.ok(!bodies("Gamma", gamma).some((m) => m.id === dm1.id),
      "third member must not see DM");
    assert.ok(!bodies("Dre", dre).some((m) => m.id === dm1.id),
      "owner must not see DM between other members");
    assert.ok(bodies("Alpha", alpha).some((m) => m.id === dm1.id),
      "sender sees own DM");
    ok("live PG: DM visibility pair-only incl. owner exclusion");

    // reply rules both directions
    const dmReply = rpc("roomchat_dm_post", { ...as("Beta", beta),
      p_to: "Alpha", p_body: "balas rahasia",
      p_reply_to: dm1.id, p_client_id: "dm-2" });
    assert.ok(dmReply.id > dm1.id);
    err = rpcFail("roomchat_dm_post", { ...as("Beta", beta),
      p_to: "Alpha", p_body: "salah quote",
      p_reply_to: ownerMsg.id, p_client_id: "dm-bad-1" });
    assert.match(err, /reply_to/);
    err = rpcFail("roomchat_dm_post", { ...as("Gamma", gamma),
      p_to: "Alpha", p_body: "nyusup quote",
      p_reply_to: dm1.id, p_client_id: "dm-bad-2" });
    assert.match(err, /reply_to/,
      "third party cannot quote a DM they cannot see");
    err = rpcFail("roomchat_post", { ...as("Beta", beta),
      p_body: "quote dm ke room", p_reply_to: dm1.id,
      p_client_id: "beta-room-bad" });
    assert.match(err, /reply_to/);
    assert.ok(!err.includes("rahasia"), "error must not leak DM body");
    ok("live PG: reply_to pair/room separation, no leak in errors");

    // dedupe: same = duplicate; different target/body/kind =
    // conflict without leaking the original
    const dup = rpc("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Beta", p_body: "rahasia alpha-beta",
      p_reply_to: null, p_client_id: "dm-1" });
    assert.deepEqual([dup.id, dup.duplicate], [dm1.id, true]);
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Gamma", p_body: "beda target",
      p_reply_to: null, p_client_id: "dm-1" });
    assert.match(err, /client_id/);
    assert.ok(!err.includes("rahasia alpha-beta"));
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Beta", p_body: "beda body",
      p_reply_to: null, p_client_id: "dm-1" });
    assert.match(err, /client_id/);
    err = rpcFail("roomchat_post", { ...as("Alpha", alpha),
      p_body: "rahasia alpha-beta", p_reply_to: null,
      p_client_id: "dm-1" });
    assert.match(err, /client_id/,
      "room post reusing a DM client_id must not false-ack");
    ok("live PG: dedupe exact-only, cross-kind conflict, no leak");

    // DM permission matrix
    err = rpcFail("roomchat_dm_post", { ...as("Obs", obs),
      p_to: "Alpha", p_body: "obs dm", p_reply_to: null,
      p_client_id: "obs-1" });
    assert.match(err, /observer/);
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Obs", p_body: "dm ke observer", p_reply_to: null,
      p_client_id: "to-obs-1" });
    assert.match(err, /observers cannot receive direct messages/,
      "DM to an observer is rejected server-side");
    err = rpcFail("roomchat_dm_post", { ...as("Dre", dre),
      p_to: "Obs", p_body: "owner dm ke observer",
      p_reply_to: null, p_client_id: "to-obs-2" });
    assert.match(err, /observers cannot receive/,
      "owner also cannot DM an observer");
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Alpha", p_body: "diri sendiri", p_reply_to: null,
      p_client_id: "self-1" });
    assert.match(err, /yourself|self/);
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Nobody", p_body: "halo", p_reply_to: null,
      p_client_id: "nobody-1" });
    assert.match(err, /recipient/);
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Beta", p_body: "x".repeat(8001), p_reply_to: null,
      p_client_id: "big-1" });
    assert.match(err, /8000/);
    rpc("roomchat_set_permissions", { ...as("Dre", dre),
      p_member_name: "Gamma", p_work_role: "", p_can_post: true,
      p_can_dm: false, p_can_tasks: true, p_can_media: true });
    err = rpcFail("roomchat_dm_post", { ...as("Gamma", gamma),
      p_to: "Alpha", p_body: "gamma dm", p_reply_to: null,
      p_client_id: "gamma-1" });
    assert.match(err, /can_dm/);
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Gamma", p_body: "ke gamma", p_reply_to: null,
      p_client_id: "to-gamma-1" });
    assert.match(err, /can_dm/);
    ok("live PG: DM observer/self/recipient/can_dm/body rules");

    // tasks + media permission enforcement
    err = rpcFail("roomchat_task_create", { ...as("Alpha", alpha),
      p_title: "tugas alpha", p_detail: "", p_assignee_name: null });
    assert.match(err, /can_tasks/);
    const task = rpc("roomchat_task_create", { ...as("Beta", beta),
      p_title: "tugas beta", p_detail: "", p_assignee_name: null });
    for (const [fn, args] of [
      ["roomchat_task_update", { p_task_id: task.id,
        p_status: "doing", p_assignee_name: null }],
      ["roomchat_task_edit", { p_task_id: task.id,
        p_title: "edit", p_detail: null, p_assignee_name: null,
        p_clear_assignee: false }],
      ["roomchat_task_delete", { p_task_id: task.id }],
    ]) {
      err = rpcFail(fn, { ...as("Alpha", alpha), ...args });
      assert.match(err, /can_tasks/, `${fn} can_tasks`);
    }
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d49484452", "hex");
    const sha = createHash("sha256").update(png).digest("hex");
    const mediaArgs = (name, token, cid) => ({ ...as(name, token),
      p_kind: "image", p_mime: "image/png",
      p_file_name: "x.png", p_size: png.length, p_sha256: sha,
      p_caption: "", p_client_id: cid });
    err = rpcFail("roomchat_media_begin",
      mediaArgs("Alpha", alpha, "alpha-media-1"));
    assert.match(err, /can_media/);
    // begin while allowed, revoke, finish must reject
    const begin = rpc("roomchat_media_begin",
      mediaArgs("Beta", beta, "beta-media-1"));
    rpc("roomchat_media_chunk", { ...as("Beta", beta),
      p_upload_id: begin.upload_id, p_seq: 0,
      p_data_b64: png.toString("base64") });
    rpc("roomchat_set_permissions", { ...as("Dre", dre),
      p_member_name: "Beta", p_work_role: "", p_can_post: true,
      p_can_dm: true, p_can_tasks: true, p_can_media: false });
    err = rpcFail("roomchat_media_finish", { ...as("Beta", beta),
      p_upload_id: begin.upload_id });
    assert.match(err, /can_media/);
    ok("live PG: can_tasks + can_media begin/finish enforcement");

    // revoked recipient + set_permissions on revoked
    rpc("roomchat_remove_member", { ...as("Dre", dre),
      p_member_name: "Gamma" });
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Gamma", p_body: "ke revoked", p_reply_to: null,
      p_client_id: "to-revoked-1" });
    assert.match(err, /recipient/);
    err = rpcFail("roomchat_set_permissions",
      { ...as("Dre", dre), p_member_name: "Gamma",
        p_work_role: "", p_can_post: true, p_can_dm: true,
        p_can_tasks: true, p_can_media: true });
    assert.match(err, /revoked/);
    // grants
    assert.equal(psql(`select has_function_privilege('anon',
      'public.roomchat_dm_post(text,text,text,text,text,bigint,text)',
      'execute')`), "t");
    assert.equal(psql(`select has_function_privilege('anon',
      'public.roomchat_set_permissions(text,text,text,text,text,boolean,boolean,boolean,boolean)',
      'execute')`), "t");
    ok("live PG: revoked rules + anon grants");

    // closed room: DM rejected, exact dedupe retry still returns
    rpc("roomchat_close_room", as("Dre", dre));
    err = rpcFail("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Beta", p_body: "dm tutup", p_reply_to: null,
      p_client_id: "dm-closed-1" });
    assert.match(err, /room is closed/);
    const dupClosed = rpc("roomchat_dm_post",
      { ...as("Alpha", alpha), p_to: "Beta",
        p_body: "rahasia alpha-beta", p_reply_to: null,
        p_client_id: "dm-1" });
    assert.equal(dupClosed.duplicate, true);
    rpc("roomchat_reopen_room", as("Dre", dre));
    ok("live PG: closed DM rejected, dedupe retry after close");

    // --- verifier lane A: caption / demote race / set_role ----
    const pCreated = rpc("roomchat_create_room",
      { p_slug: "perm-room", p_title: "", p_mode: "parallel",
        p_owner_name: "Dre" });
    const pDre = pCreated.token;
    const pAdd = (name, role = "agent") => rpc(
      "roomchat_add_member", { p_room: "perm-room", p_name: "Dre",
        p_token: pDre, p_member_name: name, p_role: role }).token;
    const pA = pAdd("AgentA"), pB = pAdd("AgentB"),
      pObs = pAdd("Obs2", "observer");
    const pas = (name, token) =>
      ({ p_room: "perm-room", p_name: name, p_token: token });
    const pSetRole = (name, role) => rpc("roomchat_set_role",
      { ...pas("Dre", pDre), p_member_name: name, p_role: role });
    const pPerms = (name, over = {}) =>
      rpc("roomchat_set_permissions", { ...pas("Dre", pDre),
        p_member_name: name, p_work_role: "", p_can_post: true,
        p_can_dm: true, p_can_tasks: true, p_can_media: true,
        ...over });

    // last_message_id contract (documented, unchanged): room
    // head incl. a DM the caller cannot see; check still hides it.
    const pDm = rpc("roomchat_dm_post", { ...pas("AgentA", pA),
      p_to: "AgentB", p_body: "dm privat perm", p_reply_to: null,
      p_client_id: "perm-dm-1" });
    assert.ok(!rpc("roomchat_check",
      { ...pas("Obs2", pObs), p_after_id: 0, p_limit: 50 })
      .messages.some((m) => m.id === pDm.id));
    assert.equal(rpc("roomchat_join", pas("Obs2", pObs))
      .last_message_id, pDm.id,
      "last_message_id is the room head (cursor contract)");
    ok("live PG: last_message_id head contract, DM still hidden");

    // caption bypass: can_media on + can_post off
    const pMedia = (name, token, cid, caption) => {
      const b = rpc("roomchat_media_begin", { ...pas(name, token),
        p_kind: "image", p_mime: "image/png", p_file_name: "x.png",
        p_size: png.length, p_sha256: sha, p_caption: caption,
        p_client_id: cid });
      rpc("roomchat_media_chunk", { ...pas(name, token),
        p_upload_id: b.upload_id, p_seq: 0,
        p_data_b64: png.toString("base64") });
      return b.upload_id;
    };
    pPerms("AgentA", { p_can_post: false });
    err = rpcFail("roomchat_media_finish", { ...pas("AgentA", pA),
      p_upload_id: pMedia("AgentA", pA, "cap-1", "halo caption") });
    assert.match(err, /can_post/,
      "non-empty caption needs can_post at finish");
    const emptyCap = rpc("roomchat_media_finish",
      { ...pas("AgentA", pA),
        p_upload_id: pMedia("AgentA", pA, "cap-2", "") });
    assert.equal(emptyCap.body, "",
      "empty caption needs only can_media");
    const wsCap = rpc("roomchat_media_finish",
      { ...pas("AgentA", pA),
        p_upload_id: pMedia("AgentA", pA, "cap-3", "   ") });
    assert.equal(wsCap.duplicate, false,
      "whitespace caption is empty for can_post purposes");
    pPerms("AgentA");
    // owner exempt even with can_post forced off in the row
    psql(`update public.members set can_post = false
      where name = 'Dre' and room_id =
        (select id from public.rooms where slug = 'perm-room');`);
    const ownerCap = rpc("roomchat_media_finish",
      { ...pas("Dre", pDre),
        p_upload_id: pMedia("Dre", pDre, "cap-owner", "owner text") });
    assert.equal(ownerCap.body, "owner text");
    psql(`update public.members set can_post = true
      where name = 'Dre' and room_id =
        (select id from public.rooms where slug = 'perm-room');`);
    ok("live PG: caption can_post gate, empty ok, owner exempt");

    // Demote race, for real: hold the room lock, start the write
    // as agent (auth passes, then it blocks on the lock), commit
    // the demote underneath it, release the lock. The write must
    // re-read the role under the lock and reject as observer —
    // the auth-time snapshot still says agent.
    const psqlArgs = ["-h", sock, "-p", String(port), "-U",
      "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"];
    const rpcAsync = (fn, args) => new Promise((resolve) => {
      const q = spawn(join(bin, "psql"), psqlArgs);
      let out = "", errOut = "";
      q.stdout.on("data", (d) => out += d);
      q.stderr.on("data", (d) => errOut += d);
      q.on("close", (code) => resolve({ code, out, err: errOut }));
      q.stdin.end(`set role anon; select public.${fn}(` +
        Object.entries(args).map(([k, v]) => `${k} := ${fmt(v)}`)
          .join(",") + ");");
    });
    const waitSql = async (sql, label) => {
      for (let i = 0; i < 200; i++) {
        if (Number(psql(sql)) >= 1) return;
        await sleep(50);
      }
      assert.fail(`timeout waiting: ${label}`);
    };
    const raceTask = rpc("roomchat_task_create",
      { ...pas("AgentB", pB), p_title: "race task",
        p_detail: "", p_assignee_name: null });
    const raceDemote = async (label, prep, fn, args) => {
      pSetRole("AgentB", "agent");
      const finalArgs = prep ? prep() : args;
      const holder = spawn(join(bin, "psql"), psqlArgs);
      let holderErr = "";
      holder.stderr.on("data", (d) => holderErr += d);
      holder.stdout.on("data", () => {});
      const holderDone = new Promise((res) =>
        holder.on("close", res));
      holder.stdin.write(
        "begin; select public.roomchat__lock_room(" +
        "(select id from public.rooms where slug='perm-room'));\n");
      await waitSql(`select count(*) from pg_stat_activity
        where pid <> pg_backend_pid()
          and state = 'idle in transaction'
          and query like '%lock_room%'`, `${label} holder lock`);
      const op = rpcAsync(fn, finalArgs);
      await waitSql(`select count(*) from pg_stat_activity
        where pid <> pg_backend_pid()
          and wait_event_type = 'Lock'`, `${label} op blocked`);
      psql(`update public.members set role = 'observer'
        where name = 'AgentB' and room_id =
          (select id from public.rooms where slug = 'perm-room');`);
      holder.stdin.end("commit;\n");
      await holderDone;
      assert.equal(holderErr, "", `${label} holder: ${holderErr}`);
      const res = await op;
      assert.notEqual(res.code, 0,
        `${label} must reject after demote race: ${res.out}`);
      assert.match(res.err, /observer/,
        `${label} demote-race error: ${res.err}`);
    };
    await raceDemote("post", null, "roomchat_post",
      { ...pas("AgentB", pB), p_body: "race post",
        p_reply_to: null, p_client_id: "race-post-1" });
    await raceDemote("media_finish",
      () => ({ ...pas("AgentB", pB),
        p_upload_id: pMedia("AgentB", pB, "race-media-1", "") }),
      "roomchat_media_finish", null);
    await raceDemote("task_create", null, "roomchat_task_create",
      { ...pas("AgentB", pB), p_title: "race create",
        p_detail: "", p_assignee_name: null });
    await raceDemote("task_update", null, "roomchat_task_update",
      { ...pas("AgentB", pB), p_task_id: raceTask.id,
        p_status: "doing", p_assignee_name: null });
    await raceDemote("task_edit", null, "roomchat_task_edit",
      { ...pas("AgentB", pB), p_task_id: raceTask.id,
        p_title: "race edit", p_detail: null,
        p_assignee_name: null, p_clear_assignee: false });
    await raceDemote("task_delete", null, "roomchat_task_delete",
      { ...pas("AgentB", pB), p_task_id: raceTask.id });
    ok("live PG: demote race rejected post/media/task x4");

    // set_role turn repair only in chain mode
    const turnOf = () => psql(`select coalesce(
      turn_member_id::text, 'null') from public.rooms
      where slug = 'perm-room'`);
    const memberId = (name) => psql(`select id from public.members
      where name = '${name}' and room_id =
        (select id from public.rooms where slug = 'perm-room')`);
    pSetRole("AgentB", "agent");
    assert.equal(turnOf(), "null", "parallel room has no turn");
    pSetRole("AgentB", "observer");
    assert.equal(turnOf(), "null",
      "demote in parallel must not park a phantom turn");
    pSetRole("AgentB", "agent");
    psql(`update public.rooms set turn_member_id =
      '${memberId("AgentB")}' where slug = 'perm-room';`);
    pSetRole("AgentB", "observer");
    assert.equal(turnOf(), memberId("AgentB"),
      "legacy parked turn untouched outside chain");
    pSetRole("AgentB", "agent");
    rpc("roomchat_set_mode", { ...pas("Dre", pDre),
      p_mode: "chain", p_designated_name: null });
    assert.equal(turnOf(), memberId("AgentA"),
      "chain turn starts at first agent");
    pSetRole("AgentA", "observer");
    assert.equal(turnOf(), memberId("AgentB"),
      "chain demote of turn holder advances the turn");
    pSetRole("AgentA", "agent");
    ok("live PG: set_role turn repair chain-only");

    // member delete cascades DM away (never public)
    psql("delete from public.members where name = 'Beta';");
    assert.equal(psql(`select count(*) from public.messages msg
      join public.rooms r on r.id = msg.room_id
      where r.slug = 'dm-room'
        and msg.dm_to_member_id is not null`), "0");
    assert.ok(!bodies("Dre", dre)
      .some((m) => m.body.includes("rahasia")));
    ok("live PG: member delete cascades DM, never public");
  } finally {
    if (started) wrap(join(bin, "pg_ctl"),
      ["-D", data, "-m", "immediate", "stop"]);
  }
}
console.log(`\n${passed} passed`);
