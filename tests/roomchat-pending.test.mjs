// Pending-unreplied regression E2E (mock Supabase RPC server).
// Live bug 2026-12-23: owner msg #278 "lanjut tes apalagi" 04:06Z,
// for_me=true, Alpha state cursor already 278, a wait process alive
// since 04:06, no reply ever. Delivery advanced the cursor; the
// turn that consumed the message died / reported / respawned before
// posting, and the next wait started AFTER the message — it was
// gone forever while presence claimed ready.
// Contract: delivery != handled. A for_me message stays in the
// persisted `pending` list, handled_cursor does not pass it, and a
// restarted wait re-delivers it until a reply ack is recorded
// (post --state --reply-to/--client-id reply-<id>, explicit `ack`,
// or an own reply found by auto-ack scan). Chain mode with the turn
// elsewhere must BLOCK on pending, never spin re-delivering.
// Run: node tests/roomchat-pending.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync }
  from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), "rc-pending-"));

// --- mock rooms ---------------------------------------------------
const rooms = new Map();
function room(slug) {
  if (!rooms.has(slug)) rooms.set(slug, {
    slug, mode: "parallel", turn: null, designated: null, closed: false,
    messages: [], nextId: 1, notes: [], joins: 0, failUntil: 0,
    infoFails: false,
    roles: { dre: "owner", alpha: "agent", beta: "agent", Robot: "agent" },
  });
  return rooms.get(slug);
}
function postLocal(slug, from, body, extra = {}) {
  const r = room(slug);
  const m = { id: r.nextId++, from, body, reply_to: extra.reply_to ?? null,
    reply_to_from: extra.reply_to
      ? r.messages.find((x) => x.id === extra.reply_to)?.from ?? null : null,
    client_id: extra.client_id ?? null, from_role: r.roles[from] || "agent" };
  r.messages.push(m); return m;
}
const server = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", () => {
    const a = JSON.parse(raw || "{}");
    const send = (code, out) => {
      if (res.destroyed) return;
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    };
    if (req.url.endsWith("/chat/completions")) {
      return send(200, { choices: [{ message: { content: "siap, hadir." } }] });
    }
    const fn = req.url.split("/").pop();
    const r = room(a.p_room || "?");
    if (Date.now() < r.failUntil) return send(500, { message: "boom transient" });
    if (fn === "roomchat_join") {
      r.joins += 1;
      return send(200, { room: r.slug, title: "", name: a.p_name,
        role: r.roles[a.p_name] || "agent", mode: r.mode, turn: r.turn,
        designated: r.designated, closed: r.closed,
        last_message_id: r.nextId - 1 });
    }
    if (fn === "roomchat_heartbeat") {
      r.notes.push(a.p_note); return send(200, { ok: true });
    }
    if (fn === "roomchat_check") return send(200, {
      mode: r.mode, closed: r.closed,
      messages: r.messages.filter((m) => m.id > a.p_after_id)
        .slice(0, a.p_limit || 50) });
    if (fn === "roomchat_room_info") {
      if (r.infoFails) return send(500, { message: "info boom" });
      return send(200, { mode: r.mode, turn: r.turn,
        designated: r.designated, closed: r.closed,
        members: Object.entries(r.roles).map(([name, role]) => ({ name, role })),
        last_message_id: r.nextId - 1 });
    }
    if (fn === "roomchat_post") {
      if (a.p_client_id) {
        const dup = r.messages.find(
          (m) => m.from === a.p_name && m.client_id === a.p_client_id);
        if (dup) return send(200, { ...dup, room: r.slug, duplicate: true });
      }
      if (r.mode === "chain" && r.roles[a.p_name] !== "owner" &&
          r.turn !== a.p_name) {
        return send(400, { message: "roomchat: not your turn" });
      }
      const m = postLocal(r.slug, a.p_name, a.p_body,
        { reply_to: a.p_reply_to, client_id: a.p_client_id });
      if (r.mode === "chain" && r.roles[a.p_name] !== "owner") {
        r.turn = a.p_name === "alpha" ? "beta" : "alpha";
      }
      return send(200, { ...m, room: r.slug, duplicate: false,
        next_turn: r.turn });
    }
    return send(400, { message: `unknown rpc ${fn}` });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;

function run(args, { env = {}, killAfterMs = 20000 } = {}) {
  return new Promise((resolve) => {
    const p = spawn("node", [cli, ...args], { env: { ...process.env, ...env } });
    let out = "", err = "", killed = false;
    const timer = setTimeout(() => { killed = true; p.kill("SIGKILL"); }, killAfterMs);
    p.stdout.on("data", (c) => out += c);
    p.stderr.on("data", (c) => err += c);
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.trim(), err, killed });
    });
  });
}
const envFor = (slug, name = "alpha", extra = {}) => ({
  SUPABASE_URL: url, ANON_KEY: "anon", ROOM: slug, NAME: name,
  TOKEN: "t", ROOMCHAT_REPORT_EVERY_MESSAGES: "100",
  ROOMCHAT_REPORT_EVERY_SECONDS: "3600", ...extra,
});
const waitJson = async (args, opts) => {
  const r = await run(args, opts);
  assert.equal(r.killed, false, `wait hung: ${r.out} ${r.err}`);
  assert.equal(r.code, 0, r.out + r.err);
  return JSON.parse(r.out);
};
const entryOf = (file) => Object.values(
  JSON.parse(readFileSync(file, "utf8")).rooms)[0];

// --- A: exact live scenario — consumed, turn dies, restart --------
const liveState = join(tmp, "live.json");
const liveEnv = envFor("live");
const m278 = postLocal("live", "dre", "lanjut tes apalagi");
const w1 = await waitJson(
  ["wait", "--after", "0", "--interval", "1", "--timeout", "10",
   "--state", liveState], { env: liveEnv });
assert.equal(w1.type, "message");
assert.equal(w1.messages.at(-1).id, m278.id);
assert.equal(w1.messages.at(-1).for_me, true);
let e = entryOf(liveState);
assert.equal(e.cursor, m278.id, "seen cursor records delivery");
assert.ok((e.handled_cursor ?? 0) < m278.id,
  `handled_cursor must NOT pass unreplied msg: ${JSON.stringify(e)}`);
assert.deepEqual((e.pending || []).map((m) => m.id), [m278.id],
  `pending must persist the unreplied message: ${JSON.stringify(e)}`);
// Turn dies here: no reply, no ack. Standby respawns and waits
// again — with the same state, and even with --after <cursor>
// (the old habit that silently skipped the message forever).
const w2 = await waitJson(
  ["wait", "--interval", "1", "--timeout", "5", "--state", liveState],
  { env: liveEnv });
assert.equal(w2.type, "message",
  `restart wait must re-deliver pending, not wait deaf: ${JSON.stringify(w2)}`);
assert.equal(w2.messages.at(-1).body, "lanjut tes apalagi");
assert.equal(w2.redelivered, true);
const w3 = await waitJson(
  ["wait", "--after", String(m278.id), "--interval", "1", "--timeout", "5",
   "--state", liveState], { env: liveEnv });
assert.equal(w3.type, "message",
  "--after <seen cursor> must not skip unacked pending");
assert.equal(w3.messages.at(-1).id, m278.id);
ok("A live msg278: pending persists, restart + --after re-deliver until ack");

// --- B: reply post --state acks; no more redelivery --------------
const reply = await run(
  ["post", "--reply-to", String(m278.id), "--client-id", `reply-${m278.id}`,
   "--state", liveState, "@dre lanjut: tes pending ini"],
  { env: liveEnv });
assert.equal(reply.code, 0, reply.out + reply.err);
e = entryOf(liveState);
assert.deepEqual(e.pending || [], [], "reply post must ack pending");
assert.ok(e.handled_cursor >= m278.id,
  `handled_cursor advances only after reply ack: ${JSON.stringify(e)}`);
const w4 = await waitJson(
  ["wait", "--interval", "1", "--timeout", "2", "--state", liveState],
  { env: liveEnv });
assert.equal(w4.type, "timeout", "acked message must not redeliver");
ok("B post --state --reply-to/--client-id reply-<id> acks, handled advances");

// --- C: explicit ack (decided: no reply needed) -------------------
const cState = join(tmp, "ack.json");
const cm = postLocal("ackroom", "dre", "info saja, tak usah balas");
await waitJson(["wait", "--after", "0", "--interval", "1", "--timeout", "10",
  "--state", cState], { env: envFor("ackroom") });
const ack = await run(["ack", "--state", cState, "--json"],
  { env: envFor("ackroom") });
assert.equal(ack.code, 0, ack.out + ack.err);
assert.deepEqual(JSON.parse(ack.out).acked, [cm.id]);
const cw = await waitJson(
  ["wait", "--interval", "1", "--timeout", "2", "--state", cState],
  { env: envFor("ackroom") });
assert.equal(cw.type, "timeout", "acked-no-reply must not redeliver");
ok("C explicit ack command clears pending without a reply");

// --- D: owner posts while agent busy handling pending -------------
const dState = join(tmp, "busy.json");
const d1 = postLocal("busy", "dre", "pertama");
await waitJson(["wait", "--after", "0", "--interval", "1", "--timeout", "10",
  "--state", dState], { env: envFor("busy") });
// Agent busy; owner sends another. Next wait merges pending + new.
const d2 = postLocal("busy", "dre", "kedua selagi sibuk");
const dw = await waitJson(
  ["wait", "--interval", "1", "--timeout", "5", "--state", dState],
  { env: envFor("busy") });
assert.deepEqual(dw.messages.map((m) => m.id), [d1.id, d2.id],
  `pending + new merged in order, none lost: ${JSON.stringify(dw.messages)}`);
const dReply = await run(
  ["post", "--reply-to", String(d2.id), "--client-id", `reply-${d2.id}`,
   "--state", dState, "@dre dua-duanya diterima"],
  { env: envFor("busy") });
assert.equal(dReply.code, 0, dReply.out + dReply.err);
assert.deepEqual(entryOf(dState).pending || [], [],
  "one reply to the batch tail acks the whole delivered batch");
ok("D busy agent: pending + new merge; batch reply acks all");

// --- E: chain, turn at other agent — block, never spin ------------
room("chainroom").mode = "chain";
room("chainroom").turn = "beta";
const eState = join(tmp, "chain.json");
const em = postLocal("chainroom", "dre", "giliran siapa?");
const ew1 = await waitJson(
  ["wait", "--after", "0", "--interval", "1", "--timeout", "10",
   "--state", eState], { env: envFor("chainroom") });
assert.equal(ew1.can_reply, false);
assert.deepEqual((entryOf(eState).pending || []).map((m) => m.id), [em.id],
  "chain not-my-turn delivery still pends (turn will come)");
// Wait again: must BLOCK (not immediate redelivery spin) until the
// turn reaches alpha (beta posts), then deliver pending + beta msg.
const ew2Promise = run(
  ["wait", "--interval", "1", "--timeout", "15", "--state", eState],
  { env: envFor("chainroom") });
let ew2Done = false; ew2Promise.then(() => { ew2Done = true; });
await sleep(2500);
assert.equal(ew2Done, false,
  "pending + not-my-turn must block in wait, not spin re-delivering");
const betaPost = await run(["post", "beta dulu"], { env: envFor("chainroom", "beta") });
assert.equal(betaPost.code, 0, betaPost.out + betaPost.err);
const ew2run = await ew2Promise;
assert.equal(ew2run.code, 0, ew2run.out + ew2run.err);
const ew2 = JSON.parse(ew2run.out);
assert.equal(ew2.can_reply, true, JSON.stringify(ew2));
assert.ok(ew2.messages.some((m) => m.id === em.id),
  `pending owner msg delivered when turn arrives: ${JSON.stringify(ew2)}`);
ok("E chain turn elsewhere: pending blocks, delivered when turn reaches me");

// --- F: killed after post, before ack — auto-ack scan -------------
const fState = join(tmp, "autoack.json");
const fm = postLocal("autoack", "dre", "balas lalu mati");
await waitJson(["wait", "--after", "0", "--interval", "1", "--timeout", "10",
  "--state", fState], { env: envFor("autoack") });
// Reply lands but the ack save never happens (no --state / killed).
const fPost = await run(
  ["post", "--reply-to", String(fm.id), "--client-id", `reply-${fm.id}`,
   "@dre sudah dibalas"], { env: envFor("autoack") });
assert.equal(fPost.code, 0, fPost.out + fPost.err);
const fw = await waitJson(
  ["wait", "--interval", "1", "--timeout", "3", "--state", fState],
  { env: envFor("autoack") });
assert.equal(fw.type, "timeout",
  `own reply on server must auto-ack pending: ${JSON.stringify(fw)}`);
assert.deepEqual(entryOf(fState).pending || [], []);
ok("F post landed, ack lost: auto-ack scan clears pending, no duplicate");

// --- G: two standbys, same room+state — one reply only ------------
const gState = join(tmp, "duo.json");
const gm = postLocal("duo", "dre", "siapa cepat");
const gArgs = ["wait", "--after", "0", "--interval", "1", "--timeout", "10",
  "--state", gState];
const [g1, g2] = await Promise.all([
  waitJson(gArgs, { env: envFor("duo") }),
  waitJson(gArgs, { env: envFor("duo") }),
]);
assert.equal(g1.messages.at(-1).id, gm.id);
assert.equal(g2.messages.at(-1).id, gm.id);
for (let i = 0; i < 2; i += 1) {
  const p = await run(
    ["post", "--reply-to", String(gm.id), "--client-id", `reply-${gm.id}`,
     "--state", gState, "@dre hadir"], { env: envFor("duo") });
  assert.equal(p.code, 0, p.out + p.err);
}
assert.equal(room("duo").messages.filter((m) => m.from === "alpha").length, 1,
  "two standbys, fixed client-id: exactly one reply on the server");
assert.deepEqual(entryOf(gState).pending || [], []);
ok("G two standbys: both deliver, client-id dedupe = one reply, ack clears");

// --- H: corrupt state file — unreplied owner msg not skipped ------
const hState = join(tmp, "corrupt.json");
const hOld = postLocal("corrupt", "dre", "lama sudah dibalas");
postLocal("corrupt", "alpha", "@dre lama beres",
  { reply_to: hOld.id, client_id: `reply-${hOld.id}` });
const hNew = postLocal("corrupt", "dre", "baru belum dibalas");
writeFileSync(hState, "{ini bukan json!!!");
const hw = await waitJson(
  ["wait", "--interval", "1", "--timeout", "10", "--state", hState],
  { env: envFor("corrupt") });
assert.equal(hw.type, "message",
  `corrupt state must replay unreplied, not start at head deaf: ${JSON.stringify(hw)}`);
assert.deepEqual(hw.messages.map((m) => m.id), [hNew.id],
  "only the unreplied for_me message replays, answered history stays dead");
assert.ok(readdirSync(tmp).some((f) => f.startsWith("corrupt.json.corrupt-")),
  "corrupt state set aside, not silently overwritten");
ok("H corrupt cursor/state: unreplied replayed, answered history not");

// --- I: network cut with pending — survives, redelivers after -----
const iState = join(tmp, "net.json");
const im = postLocal("netroom", "dre", "jangan hilang saat putus");
await waitJson(["wait", "--after", "0", "--interval", "1", "--timeout", "10",
  "--state", iState], { env: envFor("netroom") });
room("netroom").failUntil = Date.now() + 3000;
const iw = await waitJson(
  ["wait", "--interval", "1", "--timeout", "20", "--state", iState],
  { env: envFor("netroom", "alpha", { ROOMCHAT_RPC_TIMEOUT_MS: "800" }) });
assert.equal(iw.type, "message");
assert.equal(iw.messages.at(-1).id, im.id,
  "pending survives outage and redelivers on recovery");
ok("I network putus: pending preserved through outage, redelivered");

// --- J: check --state (scheduled poller) same contract ------------
const jState = join(tmp, "check.json");
const jm = postLocal("checkroom", "dre", "poller jangan hilang");
const jc1 = JSON.parse((await run(
  ["check", "--after", "0", "--json", "--state", jState],
  { env: envFor("checkroom") })).out);
assert.equal(jc1.messages.at(-1).id, jm.id);
assert.deepEqual((entryOf(jState).pending || []).map((m) => m.id), [jm.id],
  "check --state pends for_me instead of trusting the poller to save cursor");
// Poller dies before replying; next check (even --after cursor)
// re-delivers instead of reporting nothing new.
const jc2 = JSON.parse((await run(
  ["check", "--after", String(jm.id), "--json", "--state", jState],
  { env: envFor("checkroom") })).out);
assert.deepEqual(jc2.messages.map((m) => m.id), [jm.id],
  `check must re-deliver unacked pending: ${JSON.stringify(jc2)}`);
assert.equal(jc2.redelivered, true);
await run(["post", "--reply-to", String(jm.id),
  "--client-id", `reply-${jm.id}`, "--state", jState, "@dre poller hadir"],
  { env: envFor("checkroom") });
const jc3 = JSON.parse((await run(
  ["check", "--json", "--state", jState], { env: envFor("checkroom") })).out);
assert.deepEqual(jc3.messages, [], "acked: check clean again");
ok("J check --state: pending + redelivery + ack, poller death loses nothing");

// --- K: for_me honesty — info RPC down, owner untagged ------------
// room_info failing must not turn an untagged owner message into
// not-for-me (agent stays silent). from_role rides the check RPC.
room("roles").infoFails = true;
const km = postLocal("roles", "dre", "tanpa tag dari owner");
const kw = await waitJson(
  ["wait", "--after", "0", "--interval", "1", "--timeout", "10",
   "--state", join(tmp, "roles.json")], { env: envFor("roles") });
assert.equal(kw.messages.at(-1).id, km.id);
assert.equal(kw.messages.at(-1).for_me, true,
  `owner message for_me even when room_info is down: ${JSON.stringify(kw.messages)}`);
ok("K for_me: owner untagged stays for_me when room_info fails (from_role)");

// --- L: ack offline (no server env), mention unicode, schema ------
const offState = join(tmp, "offline-ack.json");
postLocal("offroom", "dre", "ack tanpa jaringan");
await waitJson(["wait", "--after", "0", "--interval", "1", "--timeout", "10",
  "--state", offState], { env: envFor("offroom") });
const offAck = await run(
  ["ack", "--state", offState, "--room", "offroom", "--name", "alpha",
   "--json"],
  { env: { SUPABASE_URL: "", ANON_KEY: "", ROOM: "", NAME: "", TOKEN: "" } });
assert.equal(offAck.code, 0, offAck.out + offAck.err);
assert.equal(JSON.parse(offAck.out).acked.length, 1);
postLocal("uni", "beta", "@alphaé bukan untuk alpha");
postLocal("uni", "beta", "@alpha ini untuk alpha");
const uni = JSON.parse((await run(
  ["check", "--after", "0", "--json"], { env: envFor("uni") })).out);
assert.equal(uni.messages[0].for_me, false,
  `@alphaé must not match @alpha: ${JSON.stringify(uni.messages[0])}`);
assert.equal(uni.messages[1].for_me, true);
const schema = readFileSync(
  join(root, "roomchat/supabase/schema.sql"), "utf8");
const checkFn = schema.slice(schema.indexOf("roomchat_check("));
assert.match(checkFn, /from_role/, "schema check returns from_role");
assert.match(checkFn, /msg\.client_id/, "schema check returns client_id");
ok("L ack offline, unicode mention boundary, schema from_role+client_id");

// --- M: SKILL contract --------------------------------------------
const skill = readFileSync(join(root, "roomchat/agent/SKILL.md"), "utf8");
assert.match(skill, /pending/i, "SKILL must document pending-unreplied");
assert.match(skill, /handled_cursor/, "SKILL must name handled_cursor");
assert.match(skill, /re-?deliver/i, "SKILL: restart re-delivers unacked");
assert.match(skill, /ack/, "SKILL: ack path documented");
assert.match(skill, /post[^\n]*--state/, "SKILL: reply post carries --state");
ok("M SKILL: pending/handled/ack contract documented");

server.close();
console.log(`\nALL ${passed} CHECKS PASSED`);
