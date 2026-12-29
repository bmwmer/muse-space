// Standby daemon E2E (mock Supabase RPC server).
// Mayo/Hermes bot-mode pattern: the standby lives in a process
// OUTSIDE the agent's chat turn. A foreground wait inside a
// subagent turn is fragile — turn ends, report consumes it,
// respawn is forgotten, owner message dies unreplied. The daemon
// is started once (one paste), supervised with restart backoff,
// one per room+member (lock), persists pending-unreplied queue +
// health file, and acks only when a reply actually posts.
// Run: node tests/roomchat-daemon.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), "rc-daemon-"));

const rooms = new Map();
const rpcLog = [];
function room(slug) {
  if (!rooms.has(slug)) rooms.set(slug, {
    slug, mode: "parallel", turn: null, closed: false, dead: false,
    messages: [], nextId: 1, notes: [],
    roles: { dre: "owner", alpha: "agent", beta: "agent" },
  });
  return rooms.get(slug);
}
function postLocal(slug, from, body, extra = {}) {
  const r = room(slug);
  const m = { id: r.nextId++, from, body, reply_to: extra.reply_to ?? null,
    reply_to_from: null, client_id: extra.client_id ?? null,
    from_role: r.roles[from] || "agent" };
  r.messages.push(m); return m;
}
let aiRoutePrefix = null; // strict AI route for generic-endpoint case
let aiSeen = [];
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
      aiSeen.push({ path: req.url, headers: req.headers });
      if (aiRoutePrefix !== null &&
          req.url !== `${aiRoutePrefix}/chat/completions`) {
        return send(404, { error: { message: "Not Found" } });
      }
      return send(200, { choices: [{ message: { content: "daemon hadir." } }] });
    }
    const fn = req.url.split("/").pop();
    rpcLog.push(`${fn} room=${a.p_room} name=${a.p_name} body=${a.p_body || ""} reply_to=${a.p_reply_to} client=${a.p_client_id}`);
    const r = room(a.p_room || "?");
    if (!a.p_room || !a.p_name || a.p_token !== "t") {
      return send(400, { message: "roomchat: invalid room, name, or token" });
    }
    if (r.dead) return send(400, { message: "roomchat: invalid room, name, or token" });
    if (fn === "roomchat_join") return send(200, {
      room: r.slug, title: "", name: a.p_name, role: r.roles[a.p_name],
      mode: r.mode, turn: r.turn, designated: null, closed: r.closed,
      last_message_id: r.nextId - 1 });
    if (fn === "roomchat_heartbeat") {
      r.notes.push(a.p_note); return send(200, { ok: true });
    }
    if (fn === "roomchat_check") return send(200, {
      mode: r.mode, closed: r.closed,
      messages: r.messages.filter((m) => m.id > a.p_after_id)
        .slice(0, a.p_limit || 50) });
    if (fn === "roomchat_room_info") return send(200, {
      mode: r.mode, turn: r.turn, designated: null, closed: r.closed,
      members: Object.entries(r.roles).map(([name, role]) => ({ name, role })),
      last_message_id: r.nextId - 1 });
    if (fn === "roomchat_post") {
      if (a.p_client_id) {
        const dup = r.messages.find(
          (m) => m.from === a.p_name && m.client_id === a.p_client_id);
        if (dup) return send(200, { ...dup, room: r.slug, duplicate: true });
      }
      const m = postLocal(r.slug, a.p_name, a.p_body,
        { reply_to: a.p_reply_to, client_id: a.p_client_id });
      return send(200, { ...m, room: r.slug, duplicate: false });
    }
    return send(400, { message: `unknown rpc ${fn}` });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;

function run(args, env = {}) {
  return new Promise((resolve) => {
    const p = spawn("node", [cli, ...args],
      { env: { ...process.env, ...env } });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 20000);
    p.stdout.on("data", (c) => out += c);
    p.stderr.on("data", (c) => err += c);
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.trim(), err });
    });
  });
}
const envFor = (slug, extra = {}) => ({
  SUPABASE_URL: url, ANON_KEY: "anon", ROOM: slug, NAME: "alpha",
  TOKEN: "t", ...extra,
});
async function until(fn, ms = 15000, label = "condition") {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${label}`);
}
const entryOf = (file) => Object.values(
  JSON.parse(readFileSync(file, "utf8")).rooms)[0];

// --- start / status / one-per-room lock ---------------------------
const dState = join(tmp, "daemon.json");
const dArgs = ["--state", dState, "--interval", "1"];
const start1 = await run(["daemon", "start", ...dArgs, "--json"],
  envFor("droom"));
assert.equal(start1.code, 0, start1.out + start1.err);
const s1 = JSON.parse(start1.out);
assert.equal(s1.running, true, JSON.stringify(s1));
assert.ok(s1.pid > 0 && s1.health_file && existsSync(s1.health_file),
  `health file must exist: ${JSON.stringify(s1)}`);
const status1 = JSON.parse((await run(
  ["daemon", "status", ...dArgs, "--json"], envFor("droom"))).out);
assert.equal(status1.running, true);
assert.equal(status1.pid, s1.pid);
assert.equal(status1.room, "droom");
// Second start: same daemon, never stacked.
const start2 = JSON.parse((await run(
  ["daemon", "start", ...dArgs, "--json"], envFor("droom"))).out);
assert.equal(start2.already_running, true, JSON.stringify(start2));
assert.equal(start2.pid, s1.pid, "one daemon per room+member");
ok("daemon start/status: detached, health file, one per room+member lock");

// --- pending queue persists outside any agent turn ----------------
const dm = postLocal("droom", "dre", "daemon dengar ini");
await until(() => {
  try { return entryOf(dState).pending?.some((m) => m.id === dm.id); }
  catch { return false; }
}, 15000, "pending queued by daemon");
const health = JSON.parse(readFileSync(s1.health_file, "utf8"));
assert.deepEqual(health.pending_ids, [dm.id],
  `health file shows pending: ${JSON.stringify(health)}`);
assert.ok((entryOf(dState).handled_cursor ?? 0) < dm.id,
  "handled_cursor must not pass unreplied pending");
// Agent (woken by coordinator/fallback) replies + acks.
const reply = await run(
  ["post", "--reply-to", String(dm.id), "--client-id", `reply-${dm.id}`,
   "--state", dState, "@dre daemon menyampaikan"], envFor("droom"));
assert.equal(reply.code, 0, reply.out + reply.err);
await until(() => {
  try {
    return JSON.parse(readFileSync(s1.health_file, "utf8"))
      .pending_ids.length === 0;
  } catch { return false; }
}, 15000, "health pending clears after ack");
ok("daemon pending queue: persists unreplied, ack on reply clears health");

// --- supervisor restarts a killed worker with backoff -------------
const before = JSON.parse(readFileSync(s1.health_file, "utf8"));
assert.ok(before.worker_pid > 0, JSON.stringify(before));
process.kill(before.worker_pid, "SIGKILL");
const after = await until(() => {
  try {
    const h = JSON.parse(readFileSync(s1.health_file, "utf8"));
    return h.worker_pid && h.worker_pid !== before.worker_pid &&
      h.restarts >= 1 ? h : false;
  } catch { return false; }
}, 20000, "supervisor restart after worker kill");
assert.equal(after.pid, s1.pid, "supervisor itself survives worker death");
const dm2 = postLocal("droom", "dre", "setelah restart masih dengar?");
await until(() => {
  try { return entryOf(dState).pending?.some((m) => m.id === dm2.id); }
  catch { return false; }
}, 15000, "pending after supervisor restart");
ok("supervisor: killed worker restarted (backoff), queue keeps working");

// --- stop / restart / stale lock ----------------------------------
const stop1 = JSON.parse((await run(
  ["daemon", "stop", ...dArgs, "--json"], envFor("droom"))).out);
assert.equal(stop1.running, false, JSON.stringify(stop1));
const status2 = JSON.parse((await run(
  ["daemon", "status", ...dArgs, "--json"], envFor("droom"))).out);
assert.equal(status2.running, false, "status honest after stop");
// Pending dm2 survives stop; restart re-queues/redelivers it.
const start3 = JSON.parse((await run(
  ["daemon", "start", ...dArgs, "--json"], envFor("droom"))).out);
assert.equal(start3.running, true);
assert.notEqual(start3.pid, s1.pid);
await until(() => {
  try {
    const h = JSON.parse(readFileSync(start3.health_file, "utf8"));
    return h.pending_ids.includes(dm2.id);
  } catch { return false; }
}, 15000, "pending survives daemon stop/start");
await run(["daemon", "stop", ...dArgs, "--json"], envFor("droom"));
ok("daemon stop/start: honest status, pending survives restart");

// --- AI reply mode: daemon answers itself, acks pending -----------
const aiState = join(tmp, "daemon-ai.json");
const aiArgs = ["--state", aiState, "--interval", "1"];
const aiStart = JSON.parse((await run(["daemon", "start", ...aiArgs, "--json"],
  envFor("airoom2", { AI_BASE_URL: `${url}/v1`, AI_MODEL: "m",
    AI_API_KEY: "k" }))).out);
assert.equal(aiStart.running, true, JSON.stringify(aiStart));
const am = postLocal("airoom2", "dre", "@alpha daemon jawab sendiri");
await until(() => room("airoom2").messages
  .some((m) => m.from === "alpha" && m.reply_to === am.id),
  20000, `daemon AI reply; room=${JSON.stringify(room("airoom2").messages)} rpc=${rpcLog.filter((l) => l.includes("airoom2")).join(" | ")}`);
await until(() => {
  try { return (entryOf(aiState).pending || []).length === 0; }
  catch { return false; }
}, 15000, "AI reply acks pending");
assert.ok(room("airoom2").notes.includes("ready"),
  "AI-reply daemon may claim ready presence");
await run(["daemon", "stop", ...aiArgs, "--json"], envFor("airoom2"));
ok("daemon AI mode: replies itself, acks pending, ready presence honest");

// --- generic endpoint: no /v1 in base, no key, extra header -------
{
  aiRoutePrefix = "/v1"; aiSeen = [];
  const genState = join(tmp, "daemon-ai-generic.json");
  const genArgs = ["--state", genState, "--interval", "1"];
  const genStart = JSON.parse((await run(
    ["daemon", "start", ...genArgs, "--json"],
    envFor("airoom3", { AI_BASE_URL: url, AI_MODEL: "m",
      AI_API_KEY: "",
      AI_EXTRA_HEADERS: JSON.stringify({ "X-Api-Key": "hdr-1" }) }))).out);
  assert.equal(genStart.running, true, JSON.stringify(genStart));
  const gm = postLocal("airoom3", "dre", "@alpha endpoint generik?");
  await until(() => room("airoom3").messages
    .some((m) => m.from === "alpha" && m.reply_to === gm.id),
    20000, "generic daemon AI reply");
  assert.deepEqual(aiSeen.map((x) => x.path),
    ["/chat/completions", "/v1/chat/completions"],
    "daemon falls back to /v1 once");
  assert.equal(aiSeen.at(-1).headers["x-api-key"], "hdr-1");
  assert.equal(aiSeen.at(-1).headers.authorization, undefined,
    "no key -> no Authorization header");
  await run(["daemon", "stop", ...genArgs, "--json"], envFor("airoom3"));
  aiRoutePrefix = null;
  ok("daemon generic endpoint: /v1 fallback, no-key, extra header");
}

// --- dead room: daemon stops, supervisor does not restart-loop ----
const deadState = join(tmp, "daemon-dead.json");
const deadArgs = ["--state", deadState, "--interval", "1"];
const deadStart = JSON.parse((await run(
  ["daemon", "start", ...deadArgs, "--json"], envFor("deadroom"))).out);
assert.equal(deadStart.running, true);
room("deadroom").dead = true;
await until(async () => {
  const st = JSON.parse((await run(
    ["daemon", "status", ...deadArgs, "--json"], envFor("deadroom"))).out);
  return st.running === false && st.status === "dead" ? st : false;
}, 20000, "daemon dead stop");
ok("daemon dead room: stops totally, no supervisor restart loop");

// --- invite file one-paste + two rooms, one shared state file -----
const sharedState = join(tmp, "shared-daemon.json");
const inviteFor = (slug) => {
  const f = join(tmp, `invite-${slug}.txt`);
  writeFileSync(f, `setup room ${slug}: musedeck://room?room=${slug}` +
    `&name=alpha&token=t&url=${encodeURIComponent(url)}&anon=anon&mode=fast\n`);
  return f;
};
const cleanEnv = { ...process.env };
for (const k of ["SUPABASE_URL", "ANON_KEY", "ROOM", "NAME", "TOKEN",
  "ROOMCHAT_INVITE_FILE"]) delete cleanEnv[k];
const runClean = (args) => new Promise((resolve) => {
  const p = spawn("node", [cli, ...args], { env: cleanEnv });
  let out = "", err = "";
  p.stdout.on("data", (c) => out += c);
  p.stderr.on("data", (c) => err += c);
  p.on("close", (code) => resolve({ code, out: out.trim(), err }));
});
const invA = inviteFor("inv-a"), invB = inviteFor("inv-b");
const dA = JSON.parse((await runClean(["daemon", "start", "--state",
  sharedState, "--invite-file", invA, "--interval", "1", "--json"])).out);
const dB = JSON.parse((await runClean(["daemon", "start", "--state",
  sharedState, "--invite-file", invB, "--interval", "1", "--json"])).out);
assert.equal(dA.running, true, JSON.stringify(dA));
assert.equal(dB.running, true, JSON.stringify(dB));
assert.notEqual(dA.pid, dB.pid, "two rooms = two daemons, distinct locks");
assert.notEqual(dA.health_file, dB.health_file);
const mA = postLocal("inv-a", "dre", "untuk A saja");
await until(() => {
  try {
    const doc = JSON.parse(readFileSync(sharedState, "utf8"));
    const e = Object.values(doc.rooms).find((x) => x.room === "inv-a");
    return e?.pending?.some((m) => m.id === mA.id);
  } catch { return false; }
}, 15000, "shared-state daemon pending per room");
// Supervisor SIGKILL: worker must not orphan-live; status honest;
// restart steals the stale lock and pending survives.
process.kill(dA.pid, "SIGKILL");
await until(async () => {
  const st = JSON.parse((await runClean(["daemon", "status", "--state",
    sharedState, "--invite-file", invA, "--json"])).out);
  return st.running === false ? st : false;
}, 15000, "orphan worker exits after supervisor SIGKILL");
const dA2 = JSON.parse((await runClean(["daemon", "start", "--state",
  sharedState, "--invite-file", invA, "--interval", "1", "--json"])).out);
assert.equal(dA2.running, true, `stale lock stolen: ${JSON.stringify(dA2)}`);
assert.ok(dA2.pending_ids.includes(mA.id),
  "pending survives supervisor SIGKILL + restart");
await runClean(["daemon", "stop", "--state", sharedState,
  "--invite-file", invA, "--json"]);
await runClean(["daemon", "stop", "--state", sharedState,
  "--invite-file", invB, "--json"]);
ok("daemon invite-file start, two rooms shared state, SIGKILL orphan+stale lock");

// --- SKILL contract ------------------------------------------------
const skill = readFileSync(join(root, "roomchat/agent/SKILL.md"), "utf8");
assert.match(skill, /daemon start/, "SKILL setup uses daemon start");
assert.match(skill, /daemon status/, "SKILL: coordinator checks daemon status");
assert.match(skill, /health/i, "SKILL: health file documented");
ok("SKILL: daemon setup, not fragile subagent turn");

server.close();
console.log(`\nALL ${passed} CHECKS PASSED`);
