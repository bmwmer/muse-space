// Room commander (komandan) regression + adversarial suite.
// Design under test (docs/roomchat-supabase.md "Commander"):
//  - rooms.commander_member_id is ONE column: exactly zero or one
//    commander, appointment replaces atomically under the room lock.
//  - Commander is NOT a role: role stays 'agent', so every owner-only
//    RPC (close/delete/mode/permissions/role/commander/token of
//    others/remove/add/rename others/set-turn) still rejects them.
//  - A commander ROOM message is stamped from_commander=true by the
//    server at post time: for_me for every agent + resets the
//    10-agent-post cap, even after the commander is replaced/cleared.
//    Pre-appointment messages never gain the stamp retroactively.
//  - Commander DMs are private, never stamped, never reset the cap.
//  - Chain/single: commander posts like the owner moderator without
//    consuming the turn/designation — except when the chain turn is
//    theirs, then their post consumes it (else the turn parks on
//    them and the room stalls).
//  - Revoke/leave/demote-to-observer/can_post-off clears the office;
//    re-invite/re-promote/can_post-on never restores it silently.
// Run: node tests/roomchat-commander.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync,
  readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let passed = 0;
const ok = (l) => console.log(`PASS ${++passed} ${l}`);

// --- 1. source contract: schema / CLI / worker / UI twins -----------
const schema = read("roomchat/supabase/schema.sql");
assert.match(schema, /commander_member_id\s+uuid/);
assert.match(schema, /add column if not exists commander_member_id/);
assert.match(schema, /rooms_commander_member_fk/);
assert.match(schema, /add column if not exists from_commander boolean/);
assert.match(schema, /function public\.roomchat_set_commander\(/);
assert.match(schema, /only the room owner can set the commander/);
assert.match(schema,
  /grant execute on function[\s\S]*roomchat_set_commander\(text, text, text, text\)/);
assert.equal(schema,
  read("android/app/src/main/assets/roomchat-schema.sql"),
  "android bundled schema must stay byte-identical");
const cli = read("roomchat/agent/roomchat.mjs");
assert.match(cli, /commander \[<member-name>/);
assert.match(cli, /roomchat_set_commander/);
assert.match(cli, /from_commander/);
const worker = read("roomchat/agent/ai-worker.mjs");
assert.match(worker, /from_commander/);
assert.match(worker, /commander/);
const skill = read("roomchat/agent/SKILL.md");
assert.match(skill, /[Cc]ommander/);
assert.match(skill, /from_commander/);
const desktop = read("src/roomchat.ts");
assert.match(desktop, /isCommander/);
assert.match(desktop, /roomchat_set_commander/);
assert.match(desktop, /from_commander/);
assert.match(read("src/i18n.ts"), /roomCommander/);
const kt = read("android/app/src/main/java/com/musedeck/app/Roomchat.kt");
assert.match(kt, /is_commander/);
assert.match(kt, /"set_commander"/);
const mainKt =
  read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
assert.match(mainKt, /roomchat_set_commander/);
assert.match(mainKt, /👑/);
assert.match(read("docs/roomchat-supabase.md"), /[Cc]ommander/);
// Verifier regressions: commander room posts never feed the DM
// loop guard; a cleared office (commander: null) never resurrects
// from join-time/stale info in daemon, check, or ai-worker lanes.
assert.match(cli, /isDmMsg\(target\) && !posted\?\.duplicate/);
assert.doesNotMatch(cli, /info\?\.commander \?\? joined\.commander/);
assert.doesNotMatch(cli, /info\.commander \?\? data\.commander/);
assert.match(worker, /'commander' in data/);
ok("source contract: schema+CLI+worker+SKILL+desktop+Android+docs");

// --- 2. CLI against a mock PostgREST ---------------------------------
// Mock mirrors the new wire fields only; server semantics are proven
// against real Postgres below.
const mock = {
  commander: "Alpha", mode: "chain", turn: "Beta",
  roles: { Dre: "owner", Alpha: "agent", Beta: "agent",
    Gamma: "agent" },
  messages: [
    { id: 1, from: "Alpha", from_role: "agent",
      from_commander: true, dm_to: null,
      body: "instruksi: semua kerjakan", reply_to: null,
      reply_to_from: null, client_id: null, from_work_role: "" },
    { id: 2, from: "Beta", from_role: "agent",
      from_commander: false, dm_to: null, body: "obrolan biasa",
      reply_to: null, reply_to_from: null, client_id: null,
      from_work_role: "" },
    { id: 3, from: "Alpha", from_role: "agent",
      from_commander: false, dm_to: "Gamma",
      body: "dm komandan ke gamma", reply_to: null,
      reply_to_from: null, client_id: null, from_work_role: "" },
  ],
  calls: [],
};
const server = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", () => {
    const fn = req.url.split("/").pop();
    const a = JSON.parse(raw || "{}");
    mock.calls.push({ fn, a });
    const send = (code, out) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    };
    if (fn === "roomchat_room_info") return send(200, {
      room: a.p_room, title: "Tes", mode: mock.mode, closed: false,
      name: a.p_name, role: mock.roles[a.p_name], turn: mock.turn,
      designated: null,
      ...(mock.oldSchema ? {} : { commander: mock.commander }),
      last_message_id: 3,
      members: Object.entries(mock.roles).map(([name, role]) => ({
        name, role, online: true, revoked: false, note: "ready",
        work_role: "", can_post: true, can_dm: true,
        can_tasks: true, can_media: true,
        is_commander: name === mock.commander })),
    });
    if (fn === "roomchat_check") return send(200, {
      room: a.p_room, mode: mock.mode, closed: false,
      commander: mock.commander,
      messages: mock.messages.filter((m) =>
        m.id > (a.p_after_id ?? 0) &&
        (!m.dm_to || m.dm_to === a.p_name ||
          m.from === a.p_name)),
    });
    if (fn === "roomchat_heartbeat") return send(200, { ok: true });
    if (fn === "roomchat_set_commander") {
      if (mock.oldSchema) return send(404, { message:
        "Could not find the function " +
        "public.roomchat_set_commander in the schema cache" });
      mock.commander = a.p_member_name ?? null;
      return send(200, { room: a.p_room,
        commander: mock.commander,
        previous_commander: "Alpha" });
    }
    if (fn === "roomchat_join") return send(200, {
      room: a.p_room, title: "Tes", mode: mock.mode, closed: false,
      name: a.p_name, role: mock.roles[a.p_name], turn: mock.turn,
      designated: null, commander: mock.commander,
      last_message_id: 3 });
    return send(404, { message: `unknown ${fn}` });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const cliPath = join(root, "roomchat/agent/roomchat.mjs");
const runCli = (name, args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [cliPath, ...args], {
    env: { ...process.env, SUPABASE_URL: base, ANON_KEY: "anon",
      ROOM: "cmd-room", NAME: name, TOKEN: "tok" } });
  let out = "", err = "";
  p.stdout.on("data", (c) => out += c);
  p.stderr.on("data", (c) => err += c);
  p.on("close", (code) => resolve({ code, out, err }));
});

// Gamma: commander room msg for_me, untagged agent chatter not,
// commander DM to Gamma for_me (recipient only, no stamp).
let r = await runCli("Gamma", ["check", "--after", "0", "--json"]);
assert.equal(r.code, 0, r.err);
let out = JSON.parse(r.out);
assert.equal(out.commander, "Alpha");
assert.equal(out.can_reply, false, "chain turn is Beta's");
const byId = Object.fromEntries(out.messages.map((m) => [m.id, m]));
assert.equal(byId[1].for_me, true, "commander room msg wakes all");
assert.equal(byId[2].for_me, false, "agent chatter stays quiet");
assert.equal(byId[3].for_me, true, "DM to me");
assert.equal(byId[3].from_commander, false, "DM never stamped");
ok("CLI check: commander for_me, DM recipient-only, chatter quiet");

// Human format carries the crown so a human/agent sees authority.
r = await runCli("Gamma", ["check", "--after", "0"]);
assert.match(r.out, /👑/);
ok("CLI check human format shows 👑 commander label");

// Commander themself: can_reply in chain even off-turn.
r = await runCli("Alpha", ["check", "--after", "3", "--json"]);
out = JSON.parse(r.out);
assert.equal(out.can_reply, true,
  "commander may post off-turn like owner moderator");
assert.equal(out.turn_blocked, false);
ok("CLI check: commander can_reply off-turn (chain)");

// Owner appoints / clears / reads via CLI command.
r = await runCli("Dre", ["commander", "Beta", "--json"]);
assert.equal(r.code, 0, r.err);
out = JSON.parse(r.out);
assert.equal(out.commander, "Beta");
let call = mock.calls.filter((c) =>
  c.fn === "roomchat_set_commander").at(-1);
assert.equal(call.a.p_member_name, "Beta");
r = await runCli("Dre", ["commander", "--clear", "--json"]);
assert.equal(JSON.parse(r.out).commander, null);
call = mock.calls.filter((c) =>
  c.fn === "roomchat_set_commander").at(-1);
assert.equal(call.a.p_member_name, null);
r = await runCli("Dre", ["commander", "--json"]);
assert.equal(r.code, 0, r.err);
ok("CLI commander <name> | --clear | (read current)");

// Previous schema: read must not claim "no commander" and appoint
// must explain the re-Run instead of a raw PostgREST 404.
mock.oldSchema = true;
r = await runCli("Dre", ["commander", "--json"]);
assert.notEqual(r.code, 0);
assert.match(r.err + r.out, /re-Run it in Supabase/);
r = await runCli("Dre", ["commander", "Beta", "--json"]);
assert.notEqual(r.code, 0);
assert.match(r.err + r.out, /re-Run it in Supabase/);
mock.oldSchema = false;
ok("CLI commander on old schema explains re-Run (read + appoint)");
server.close();

// --- 3. ai-worker: cap reset by commander room msg, not by DM -------
const rooms = new Map();
function wroom(slug) {
  if (!rooms.has(slug)) rooms.set(slug, {
    slug, mode: "parallel", turn: null, designated: null,
    commander: "Alpha", closed: false, messages: [], nextId: 1,
    roles: { dre: "owner", Robot: "agent", Alpha: "agent",
      Beta: "agent" } });
  return rooms.get(slug);
}
function wpost(slug, from, body, extra = {}) {
  const rm = wroom(slug);
  const m = { id: rm.nextId++, from, body, reply_to: null,
    client_id: null, dm_to: null, from_commander: false,
    from_work_role: "", ...extra };
  rm.messages.push(m); return m;
}
const wserver = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", () => {
    const send = (code, o) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(o));
    };
    if (req.url.endsWith("/models")) {
      return send(200, { data: [{ id: "test-model" }] });
    }
    if (req.url.endsWith("/chat/completions")) {
      return send(200, { choices: [{ message:
        { content: "siap, dikerjakan." } }] });
    }
    const fn = req.url.split("/").pop();
    const a = JSON.parse(raw || "{}");
    const rm = wroom(a.p_room || "?");
    const name = a.p_name;
    if (fn === "roomchat_join") return send(200, { mode: rm.mode,
      turn: rm.turn, designated: rm.designated,
      commander: rm.commander, closed: false,
      role: rm.roles[name] || "agent",
      last_message_id: rm.nextId - 1 });
    if (fn === "roomchat_heartbeat") return send(200, { ok: true });
    if (fn === "roomchat_room_info") return send(200, {
      mode: rm.mode, turn: rm.turn, designated: rm.designated,
      commander: rm.commander, closed: false,
      members: Object.entries(rm.roles).map(([n, role]) => ({
        name: n, role, is_commander: n === rm.commander,
        can_post: true, can_dm: true, can_tasks: true,
        can_media: true, work_role: "" })) });
    if (fn === "roomchat_check") return send(200, { mode: rm.mode,
      closed: false, commander: rm.commander,
      messages: rm.messages.filter((m) => m.id > a.p_after_id &&
        (!m.dm_to || m.dm_to === name || m.from === name))
        .slice(0, a.p_limit || 50).map((m) => ({ ...m,
          from_role: rm.roles[m.from] || "agent",
          reply_to_from: m.reply_to
            ? rm.messages.find((x) => x.id === m.reply_to)?.from
            : null })) });
    if (fn === "roomchat_post" || fn === "roomchat_dm_post") {
      const dup = rm.messages.find((m) => m.from === name &&
        a.p_client_id && m.client_id === a.p_client_id);
      if (dup) return send(200, { ...dup, duplicate: true });
      const m = wpost(rm.slug, name, a.p_body, {
        reply_to: a.p_reply_to ?? null,
        client_id: a.p_client_id,
        dm_to: fn === "roomchat_dm_post" ? a.p_to : null,
        from_commander: fn === "roomchat_post" &&
          rm.commander === name });
      return send(200, { ...m, duplicate: false });
    }
    return send(404, { message: `unknown ${fn}` });
  });
});
await new Promise((r2) => wserver.listen(0, "127.0.0.1", r2));
const wbase = `http://127.0.0.1:${wserver.address().port}`;
const workerPath = join(root, "roomchat/agent/ai-worker.mjs");
const runWorkerOnce = (slug, name = "Robot") => new Promise(
  (resolve) => {
    const p = spawn(process.execPath, [workerPath, "--once"], {
      env: { ...process.env,
        ROOM_INVITE: `musedeck://room?room=${slug}&name=${name}` +
          `&token=tok&url=${encodeURIComponent(wbase)}&anon=anon`,
        AI_BASE_URL: `${wbase}/v1`, AI_MODEL: "test-model",
        AI_API_KEY: "test", ROOMCHAT_STATE: "off" } });
    let out = "", err = "";
    p.stdout.on("data", (c) => out += c);
    p.stderr.on("data", (c) => err += c);
    const t = setTimeout(() => p.kill("SIGKILL"), 15000);
    p.on("close", (code) => {
      clearTimeout(t); resolve({ code, out, err });
    });
  });

// Cap reached (10 agent posts), then commander ROOM instruction
// untagged: for_me + cap reset -> worker answers in the room.
{
  const slug = "cmd-cap-reset";
  for (let i = 0; i < 10; i++) wpost(slug, "Beta", `kerja ${i}`);
  const instr = wpost(slug, "Alpha", "lanjutkan semua",
    { from_commander: true });
  r = await runWorkerOnce(slug);
  assert.equal(r.code, 0, r.err);
  const replies = wroom(slug).messages.filter((m) =>
    m.from === "Robot" && !m.dm_to);
  assert.equal(replies.length, 1,
    `commander reset must unblock cap: ${r.err}`);
  assert.equal(replies[0].reply_to, instr.id);
  ok("ai-worker: commander room msg for_me + resets cap 10");
}
// Commander DM does NOT reset the room cap: room question stays
// capped (DM itself is answered by DM, relay/cap exempt).
{
  const slug = "cmd-dm-no-reset";
  for (let i = 0; i < 10; i++) wpost(slug, "Beta", `kerja ${i}`);
  wpost(slug, "Alpha", "dm saja", { dm_to: "Robot" });
  wpost(slug, "Beta", "@Robot jawab di room");
  r = await runWorkerOnce(slug);
  assert.equal(r.code, 0, r.err);
  const roomReplies = wroom(slug).messages.filter((m) =>
    m.from === "Robot" && !m.dm_to);
  assert.equal(roomReplies.length, 0,
    "commander DM must not reset room cap");
  const dmReplies = wroom(slug).messages.filter((m) =>
    m.from === "Robot" && m.dm_to === "Alpha");
  assert.equal(dmReplies.length, 1, "DM answered by DM");
  ok("ai-worker: commander DM does not reset room cap");
}
// The commander worker itself is cap-exempt like the owner.
{
  const slug = "cmd-self-exempt";
  for (let i = 0; i < 10; i++) wpost(slug, "Beta", `kerja ${i}`);
  wpost(slug, "Beta", "@Alpha putuskan");
  r = await runWorkerOnce(slug, "Alpha");
  assert.equal(r.code, 0, r.err);
  const replies = wroom(slug).messages.filter((m) =>
    m.from === "Alpha" && !m.dm_to);
  assert.equal(replies.length, 1,
    `commander worker cap-exempt: ${r.err}`);
  assert.equal(replies[0].from_commander, true);
  ok("ai-worker: commander seat itself is cap-exempt");
}
wserver.close();

// --- 4. live Postgres: the server is the enforcement ----------------
function pgBin() {
  const baseDir = "/usr/lib/postgresql";
  if (!existsSync(baseDir)) return null;
  for (const v of readdirSync(baseDir).sort().reverse()) {
    const bin = join(baseDir, v, "bin");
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
  const pgTmp = mkdtempSync(join(tmpdir(), "cmd-pg-"));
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
  const port = 56000 + (process.pid % 900);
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

    const created = rpc("roomchat_create_room", {
      p_slug: "cmd-room", p_title: "", p_mode: "chain",
      p_owner_name: "Dre" });
    const dre = created.token;
    assert.equal(created.commander ?? null, null);
    const add = (name, role = "agent") => rpc(
      "roomchat_add_member", { p_room: "cmd-room", p_name: "Dre",
        p_token: dre, p_member_name: name, p_role: role }).token;
    const alpha = add("Alpha"), beta = add("Beta"),
      gamma = add("Gamma"), obs = add("Obs", "observer");
    const as = (name, token) =>
      ({ p_room: "cmd-room", p_name: name, p_token: token });
    const post = (name, token, body, cid) => rpc("roomchat_post",
      { ...as(name, token), p_body: body, p_reply_to: null,
        p_client_id: cid });
    const info = (name = "Dre", token = dre) =>
      rpc("roomchat_room_info", as(name, token));
    const setCmd = (name, token, target) =>
      rpc("roomchat_set_commander",
        { ...as(name, token), p_member_name: target });
    const setCmdFail = (name, token, target) =>
      rpcFail("roomchat_set_commander",
        { ...as(name, token), p_member_name: target });

    // Pre-appointment message: never stamped retroactively.
    rpc("roomchat_set_mode", { ...as("Dre", dre),
      p_mode: "parallel", p_designated_name: null });
    const pre = post("Alpha", alpha, "sebelum jadi komandan", "pre-1");

    // Appointment rules: owner only, eligible agent only.
    assert.match(setCmdFail("Alpha", alpha, "Alpha"),
      /only the room owner/);
    assert.match(setCmdFail("Dre", dre, "Dre"), /owner/);
    assert.match(setCmdFail("Dre", dre, "Obs"), /observer|agent/);
    assert.match(setCmdFail("Dre", dre, "Nobody"), /not found/);
    let res = setCmd("Dre", dre, "Alpha");
    assert.equal(res.commander, "Alpha");
    assert.equal(res.previous_commander, null);
    res = setCmd("Dre", dre, "Alpha"); // idempotent re-appoint
    assert.equal(res.commander, "Alpha");
    let inf = info();
    assert.equal(inf.commander, "Alpha");
    assert.deepEqual(inf.members.filter((m) => m.is_commander)
      .map((m) => m.name), ["Alpha"]);
    assert.equal(inf.members.find((m) => m.name === "Alpha").role,
      "agent", "commander is not a role");
    const pres = rpc("roomchat_presence", as("Dre", dre));
    assert.equal(pres.commander, "Alpha");
    assert.equal(pres.members.find((m) => m.name === "Alpha")
      .is_commander, true);
    const joined = rpc("roomchat_join", as("Beta", beta));
    assert.equal(joined.commander, "Alpha");
    ok("live PG: appoint rules + info/presence/join fields");

    // Stamp: commander room msg true, earlier msg stays false.
    const instr = post("Alpha", alpha, "instruksi komandan", "cmd-1");
    assert.equal(instr.from_commander, true);
    let chk = rpc("roomchat_check",
      { ...as("Gamma", gamma), p_after_id: 0, p_limit: 50 });
    assert.equal(chk.commander, "Alpha");
    const chkById = Object.fromEntries(
      chk.messages.map((m) => [m.id, m]));
    assert.equal(chkById[pre.id].from_commander, false,
      "no retroactive stamp");
    assert.equal(chkById[instr.id].from_commander, true);
    // Commander DM: private + unstamped.
    const dm = rpc("roomchat_dm_post", { ...as("Alpha", alpha),
      p_to: "Beta", p_body: "dm komandan", p_reply_to: null,
      p_client_id: "cmd-dm-1" });
    assert.equal(dm.from_commander ?? false, false);
    chk = rpc("roomchat_check",
      { ...as("Beta", beta), p_after_id: dm.id - 1, p_limit: 50 });
    assert.equal(chk.messages.find((m) => m.id === dm.id)
      .from_commander, false);
    chk = rpc("roomchat_check",
      { ...as("Gamma", gamma), p_after_id: 0, p_limit: 50 });
    assert.ok(!chk.messages.some((m) => m.id === dm.id),
      "commander DM stays private");
    ok("live PG: from_commander stamp, DM unstamped+private");

    // Commander tries every owner power: all rejected server-side.
    const ownerAttempts = [
      ["roomchat_close_room", {}],
      ["roomchat_delete_room", {}],
      ["roomchat_reopen_room", {}],
      ["roomchat_rename_room", { p_title: "bajak" }],
      ["roomchat_set_mode", { p_mode: "parallel",
        p_designated_name: null }],
      ["roomchat_add_member", { p_member_name: "Eve",
        p_role: "agent" }],
      ["roomchat_remove_member", { p_member_name: "Beta" }],
      ["roomchat_rotate_token", { p_member_name: "Beta" }],
      ["roomchat_rename_member", { p_member_name: "Beta",
        p_new_name: "Beta2" }],
      ["roomchat_set_role", { p_member_name: "Beta",
        p_role: "observer" }],
      ["roomchat_set_permissions", { p_member_name: "Beta",
        p_work_role: "", p_can_post: false, p_can_dm: true,
        p_can_tasks: true, p_can_media: true }],
      ["roomchat_set_commander", { p_member_name: "Beta" }],
      ["roomchat_set_commander", { p_member_name: null }],
      ["roomchat_set_turn", { p_member_name: "Beta" }],
    ];
    for (const [fn, extra] of ownerAttempts) {
      const err = rpcFail(fn, { ...as("Alpha", alpha), ...extra });
      assert.match(err, /only the room owner|owner/,
        `${fn} must reject commander: ${err}`);
    }
    assert.equal(info().commander, "Alpha",
      "failed coup attempts changed nothing");
    ok("live PG: commander has NO owner powers (14 RPCs rejected)");

    // Chain: bypass off-turn without consuming; own turn consumes.
    rpc("roomchat_set_mode", { ...as("Dre", dre),
      p_mode: "chain", p_designated_name: null });
    rpc("roomchat_set_turn", { ...as("Dre", dre),
      p_member_name: "Beta" });
    let m = post("Alpha", alpha, "komandan menyela", "cmd-chain-1");
    assert.equal(m.next_turn, null,
      "off-turn commander post must not consume Beta's turn");
    assert.equal(info().turn, "Beta");
    // Commander cannot pass someone else's turn either.
    assert.match(rpcFail("roomchat_pass_turn",
      { ...as("Alpha", alpha), p_expected_turn: "Beta" }),
      /not your turn/);
    m = post("Beta", beta, "giliran beta", "beta-chain-1");
    assert.equal(m.next_turn, "Gamma");
    rpc("roomchat_set_turn", { ...as("Dre", dre),
      p_member_name: "Alpha" });
    m = post("Alpha", alpha, "giliranku sendiri", "cmd-chain-2");
    assert.equal(m.next_turn, "Beta",
      "commander post ON own turn consumes it (no parked turn)");
    assert.equal(info().turn, "Beta");
    ok("live PG: chain bypass off-turn, consumes own turn");

    // Single: commander bypasses designation; others still locked.
    rpc("roomchat_set_mode", { ...as("Dre", dre),
      p_mode: "single", p_designated_name: "Beta" });
    m = post("Alpha", alpha, "komandan di single", "cmd-single-1");
    assert.equal(m.from_commander, true);
    assert.match(rpcFail("roomchat_post",
      { ...as("Gamma", gamma), p_body: "gamma nyela",
        p_reply_to: null, p_client_id: "gamma-single-1" }),
      /designated/);
    post("Beta", beta, "designated tetap bisa", "beta-single-1");
    ok("live PG: single-mode commander bypass, others locked");

    // Media finish: same relay bypass + stamp (chain, off-turn).
    rpc("roomchat_set_mode", { ...as("Dre", dre),
      p_mode: "chain", p_designated_name: null });
    rpc("roomchat_set_turn", { ...as("Dre", dre),
      p_member_name: "Beta" });
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d49484452", "hex");
    const sha = createHash("sha256").update(png).digest("hex");
    const begin = rpc("roomchat_media_begin",
      { ...as("Alpha", alpha), p_kind: "image",
        p_mime: "image/png", p_file_name: "cmd.png",
        p_size: png.length, p_sha256: sha,
        p_caption: "lampiran komandan", p_client_id: "cmd-media-1" });
    rpc("roomchat_media_chunk", { ...as("Alpha", alpha),
      p_upload_id: begin.upload_id, p_seq: 0,
      p_data_b64: png.toString("base64") });
    const fin = rpc("roomchat_media_finish",
      { ...as("Alpha", alpha), p_upload_id: begin.upload_id });
    assert.equal(fin.from_commander, true);
    assert.equal(fin.next_turn, null);
    assert.equal(info().turn, "Beta");
    ok("live PG: commander media finish bypass + stamp");

    // Replace: old commander loses office instantly, history keeps
    // its stamp; new commander stamped from now on.
    res = setCmd("Dre", dre, "Gamma");
    assert.equal(res.previous_commander, "Alpha");
    assert.equal(res.commander, "Gamma");
    rpc("roomchat_set_mode", { ...as("Dre", dre),
      p_mode: "parallel", p_designated_name: null });
    const after = post("Alpha", alpha, "sudah bukan komandan",
      "post-cmd-1");
    assert.equal(after.from_commander, false);
    chk = rpc("roomchat_check",
      { ...as("Beta", beta), p_after_id: 0, p_limit: 200 });
    assert.equal(chk.messages.find((x) => x.id === instr.id)
      .from_commander, true, "history stamp survives replacement");
    // Clear is idempotent.
    res = setCmd("Dre", dre, null);
    assert.equal(res.commander, null);
    res = setCmd("Dre", dre, null);
    assert.equal(res.commander, null);
    assert.equal(info().commander, null);
    ok("live PG: replace/clear atomic, history stamp preserved");

    // Office lost on demote / can_post-off / revoke; never restored
    // silently by the reverse action.
    setCmd("Dre", dre, "Alpha");
    rpc("roomchat_set_role", { ...as("Dre", dre),
      p_member_name: "Alpha", p_role: "observer" });
    assert.equal(info().commander, null, "demote clears office");
    rpc("roomchat_set_role", { ...as("Dre", dre),
      p_member_name: "Alpha", p_role: "agent" });
    assert.equal(info().commander, null,
      "re-promote does not restore office");
    setCmd("Dre", dre, "Alpha");
    rpc("roomchat_set_permissions", { ...as("Dre", dre),
      p_member_name: "Alpha", p_work_role: null,
      p_can_post: false, p_can_dm: null, p_can_tasks: null,
      p_can_media: null });
    assert.equal(info().commander, null, "can_post off clears");
    // Appointing a can_post-off member is rejected outright.
    assert.match(setCmdFail("Dre", dre, "Alpha"), /can_post/);
    rpc("roomchat_set_permissions", { ...as("Dre", dre),
      p_member_name: "Alpha", p_work_role: null,
      p_can_post: true, p_can_dm: null, p_can_tasks: null,
      p_can_media: null });
    assert.equal(info().commander, null,
      "can_post back on does not restore office");
    setCmd("Dre", dre, "Alpha");
    rpc("roomchat_remove_member", { ...as("Dre", dre),
      p_member_name: "Alpha" });
    assert.equal(info().commander, null, "revoke clears office");
    assert.match(setCmdFail("Dre", dre, "Alpha"),
      /not found|revoked|agent/);
    const alpha2 = add("Alpha"); // re-invite same name
    assert.equal(info().commander, null,
      "re-invite does not restore office");
    ok("live PG: demote/can_post/revoke clear, no silent restore");

    // Leave clears too.
    setCmd("Dre", dre, "Alpha");
    rpc("roomchat_leave", as("Alpha", alpha2));
    assert.equal(info().commander, null, "leave clears office");
    const alpha3 = add("Alpha");
    ok("live PG: leave clears office");

    // Closed room: commander post rejected; owner may still
    // appoint/clear (member admin), commander cannot reopen.
    setCmd("Dre", dre, "Alpha");
    rpc("roomchat_close_room", as("Dre", dre));
    assert.match(rpcFail("roomchat_post",
      { ...as("Alpha", alpha3), p_body: "di room tutup",
        p_reply_to: null, p_client_id: "cmd-closed-1" }),
      /closed/);
    assert.match(rpcFail("roomchat_reopen_room",
      as("Alpha", alpha3)), /only the room owner/);
    res = setCmd("Dre", dre, null);
    assert.equal(res.commander, null);
    rpc("roomchat_reopen_room", as("Dre", dre));
    ok("live PG: closed room locks commander post, admin still ok");

    // Race: two concurrent appointments serialize on the room lock;
    // exactly one commander survives (the column cannot hold two).
    const raceSql = (target) =>
      `set role anon; select public.roomchat_set_commander(` +
      `p_room := 'cmd-room', p_name := 'Dre', ` +
      `p_token := ${fmt(dre)}, p_member_name := '${target}');`;
    const race = (target) => new Promise((resolve) => {
      const q = spawn(join(bin, "psql"),
        ["-h", sock, "-p", String(port), "-U", "postgres",
         "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"]);
      let out2 = "", err2 = "";
      q.stdout.on("data", (c) => out2 += c);
      q.stderr.on("data", (c) => err2 += c);
      q.on("close", (code) => resolve({ code, out2, err2 }));
      q.stdin.end(raceSql(target));
    });
    const [r1, r2] = await Promise.all([race("Beta"), race("Gamma")]);
    assert.equal(r1.code, 0, r1.err2);
    assert.equal(r2.code, 0, r2.err2);
    inf = info();
    assert.ok(["Beta", "Gamma"].includes(inf.commander),
      `one winner: ${inf.commander}`);
    assert.equal(inf.members.filter((x) => x.is_commander).length,
      1, "exactly one commander after race");
    ok("live PG: concurrent appointments -> exactly one commander");

    // Observer seat can read who commands but never be appointed
    // while observer (covered) and sees the badge data.
    const obsInfo = info("Obs", obs);
    assert.equal(obsInfo.commander, inf.commander);
    ok("live PG: observer sees commander, cannot hold office");
  } finally {
    if (started) wrap(join(bin, "pg_ctl"),
      ["-D", data, "-m", "immediate", "stop"]);
  }
}

console.log(`\nALL PASS (${passed} groups)`);
