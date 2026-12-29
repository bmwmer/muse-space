// Generic AI worker E2E: mock OpenAI-compatible endpoint +
// mock roomchat RPC (relay rules mirror schema.sql). Covers the
// multi-round debate protocol (owner / @tag / quote-reply,
// chain turn, single designated, cap 10 incl. own posts),
// pending-unreplied persistence across restarts, and adversarial
// endpoints: 401, slow, socket death, empty/reasoning-only,
// giant responses. Key only via env; stderr must never echo it.
// Run: node tests/roomchat-ai-worker.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync,
  writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const worker = join(root, "roomchat/agent/ai-worker.mjs");
const tmp = mkdtempSync(join(tmpdir(), "ai-worker-test-"));
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await sleep(50);
  }
}

// --- mock room + mock model -------------------------------------------
const rooms = new Map();
function room(slug) {
  if (!rooms.has(slug)) rooms.set(slug, {
    slug, mode: "parallel", turn: null, designated: null,
    closed: false, messages: [], nextId: 1, notes: [], statuses: [],
    roles: { dre: "owner", Robot: "agent", Beta: "agent" },
  });
  return rooms.get(slug);
}
function post(slug, name, body, replyTo = null, clientId = null) {
  const r = room(slug);
  const m = { id: r.nextId++, from: name, body,
    reply_to: replyTo, client_id: clientId };
  r.messages.push(m); return m;
}
let aiCalls = [];
let aiHandler = () => ({ body: { choices: [{ message:
  { content: "jawaban." } }] } });
let probeStatus = 200;
let probeBody = null;      // override /models body (string = raw)
let aiRoutePrefix = null;  // strict route: only "<prefix>/chat/completions"
let aiPaths = [];          // every AI request path, in order
const rpcDelays = new Map(); // fn -> [ms,...]
const server = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", async () => {
    const send = (code, out) => {
      if (res.destroyed) return;
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(typeof out === "string" ? out : JSON.stringify(out));
    };
    if (req.url.endsWith("/models")) {
      aiPaths.push(req.url);
      if (aiRoutePrefix !== null &&
          req.url !== `${aiRoutePrefix}/models`) {
        return send(404, { error: { message: "Not Found" } });
      }
      if (probeBody !== null) return send(probeStatus, probeBody);
      return send(probeStatus, probeStatus === 200
        ? { data: [{ id: "test-model" }] } : { error: "nope" });
    }
    if (req.url.endsWith("/chat/completions")) {
      aiPaths.push(req.url);
      if (aiRoutePrefix !== null &&
          req.url !== `${aiRoutePrefix}/chat/completions`) {
        return send(404, { error: { message: "Not Found" } });
      }
      const a = JSON.parse(raw || "{}");
      aiCalls.push({ auth: req.headers.authorization,
        headers: req.headers, path: req.url, ...a });
      const out = aiHandler(a, aiCalls.length) || {};
      if (out.destroy) return req.socket.destroy();
      if (out.delay) await sleep(out.delay);
      return send(out.status || 200, out.body ?? {});
    }
    const fn = req.url.split("/").pop();
    const delays = rpcDelays.get(fn);
    if (delays?.length) await sleep(delays.shift());
    const a = JSON.parse(raw || "{}");
    const r = room(a.p_room || "?");
    const name = a.p_name;
    if (fn === "roomchat_join") return send(200, { mode: r.mode,
      turn: r.turn, designated: r.designated, closed: r.closed,
      role: r.roles[name] || "agent", last_message_id: r.nextId - 1 });
    if (fn === "roomchat_heartbeat") {
      r.notes.push(a.p_note); r.statuses.push(a.p_status);
      return send(200, { ok: true });
    }
    if (fn === "roomchat_room_info") return send(200, { mode: r.mode,
      turn: r.turn, designated: r.designated, closed: r.closed,
      members: Object.entries(r.roles).map(([n, role]) =>
        ({ name: n, role })) });
    if (fn === "roomchat_check") return send(200, { mode: r.mode,
      closed: r.closed,
      messages: r.messages.filter((m) => m.id > a.p_after_id)
        .slice(0, a.p_limit || 50).map((m) => ({ ...m,
          from_role: r.roles[m.from] || "agent",
          reply_to_from: m.reply_to
            ? r.messages.find((x) => x.id === m.reply_to)?.from ?? null
            : null })) });
    if (fn === "roomchat_post") {
      const dup = r.messages.find((m) => m.from === name &&
        a.p_client_id && m.client_id === a.p_client_id);
      if (dup) return send(200, { ...dup, duplicate: true });
      if (r.roles[name] === "observer") return send(400,
        { message: "roomchat: observers cannot post" });
      if (r.mode === "chain" && r.roles[name] !== "owner" && r.turn &&
          r.turn !== name && r.roles[r.turn] !== "owner") {
        return send(400, { message:
          `roomchat: not your turn (chain mode, waiting for ${r.turn})` });
      }
      if (r.mode === "single" && r.roles[name] !== "owner" &&
          r.designated !== name) {
        return send(400, { message:
          `roomchat: only the designated member (${r.designated}) may post (single mode)` });
      }
      const m = post(r.slug, name, a.p_body, a.p_reply_to ?? null,
        a.p_client_id);
      if (r.mode === "chain" && r.roles[name] !== "owner") {
        const agents = Object.keys(r.roles)
          .filter((n) => r.roles[n] === "agent");
        r.turn = agents[(agents.indexOf(name) + 1) % agents.length];
      }
      return send(200, { ...m, duplicate: false, next_turn: r.turn });
    }
    return send(404, { message: `unknown ${fn}` });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const children = new Set();
function spawnWorker(slug, extraEnv = {}, args = []) {
  const env = { ...process.env,
    ROOM_INVITE: `musedeck://room?room=${slug}&name=Robot&token=tok-${slug}` +
      `&url=${encodeURIComponent(base)}&anon=anon`,
    AI_BASE_URL: `${base}/v1`, AI_MODEL: "test-model",
    AI_API_KEY: "test-key", ROOMCHAT_POLL_MS: "100",
    AI_TIMEOUT_MS: "2000", ROOMCHAT_STATE: "off", ...extraEnv };
  const p = spawn("node", [worker, ...args], { env });
  p.err = ""; p.stderr.on("data", (c) => p.err += c);
  p.out = ""; p.stdout.on("data", (c) => p.out += c);
  children.add(p);
  p.on("close", () => children.delete(p));
  return p;
}
const runOnce = (slug, env = {}) => new Promise((resolve) => {
  const p = spawnWorker(slug, env, ["--once"]);
  const timer = setTimeout(() => p.kill("SIGKILL"), 15000);
  p.on("close", (code) => { clearTimeout(timer);
    resolve({ code, err: p.err, out: p.out }); });
});
const stateOf = (path, slug) => {
  try {
    const doc = JSON.parse(readFileSync(path, "utf8"));
    return Object.values(doc.rooms || {}).find((e) => e.room === slug);
  } catch { return null; }
};
const robotPosts = (slug) =>
  room(slug).messages.filter((m) => m.from === "Robot");
async function kill(p) {
  if (!p || p.exitCode !== null) return;
  p.kill("SIGTERM");
  await until(() => p.exitCode !== null, "worker exits", 5000)
    .catch(() => p.kill("SIGKILL"));
}

// --- 1. parallel debate, content-parts shape, @tag hygiene ----------
aiHandler = () => ({ body: { choices: [{ message: { content: [
  { type: "text", text: "@dre telur " },
  { type: "text", text: "duluan, kata @all" }] } }] } });
let w = spawnWorker("debate", {
  // Full completions URL pasted from a gateway UI must normalise.
  AI_BASE_URL: `${base}/v1/chat/completions/` });
await until(() => room("debate").notes.includes("ready"), "ready note");
const q1 = post("debate", "dre", "ayam atau telur duluan?");
const r1 = await until(() => robotPosts("debate")[0], "first reply");
assert.equal(r1.reply_to, q1.id);
assert.equal(r1.body, "@dre telur duluan, kata all",
  "no duplicate @tag, @all neutralised");
assert.equal(aiCalls.at(-1).auth, "Bearer test-key");
assert.equal(aiCalls.at(-1).model, "test-model");
assert.equal(aiCalls.at(-1).stream, false);
ok("owner message -> AI reply quote+@tag, content-parts, URL normalised");

// Multi-round: quote-reply without @tag wakes it, then @tag wakes
// it again; untagged agent chatter quoting nobody does not.
aiHandler = () => ({ body: { choices: [{ message:
  { content: "bantahan balik." } }] } });
const b1 = post("debate", "Beta", "ayam duluan, titik", r1.id);
const r2 = await until(() => robotPosts("debate")[1], "quote reply");
assert.equal(r2.reply_to, b1.id);
assert.match(r2.body, /^@Beta /);
const callsBeforeChatter = aiCalls.length;
post("debate", "Beta", "ngobrol sendiri saja");
await sleep(700);
assert.equal(aiCalls.length, callsBeforeChatter,
  "untagged agent chatter must not wake the worker");
const b2 = post("debate", "Beta", "@Robot buktikan");
const r3 = await until(() => robotPosts("debate")[2], "@tag reply");
assert.equal(r3.reply_to, b2.id);
ok("multi-round debate: quote and @tag wake, untagged chatter silent");
await kill(w);
assert.equal(room("debate").statuses.at(-1), "offline",
  "SIGTERM heartbeats offline, presence never claims ready after exit");
ok("SIGTERM: offline heartbeat, clean exit");

// --- 2. chain: pending survives not-my-turn, latest answered --------
{
  const slug = "chain"; const r = room(slug);
  r.mode = "chain"; r.turn = "Beta";
  const state = join(tmp, "chain.json");
  const calls0 = aiCalls.length;
  w = spawnWorker(slug, { ROOMCHAT_STATE: state });
  await until(() => room(slug).notes.includes("ready"), "chain ready");
  const m1 = post(slug, "dre", "debat mulai");
  await until(() => stateOf(state, slug)?.pending?.length === 1,
    "pending persisted while turn is Beta's");
  await sleep(500);
  assert.equal(aiCalls.length, calls0, "no AI call out of turn");
  assert.equal(robotPosts(slug).length, 0);
  post(slug, "Beta", "ayam duluan", m1.id);
  r.turn = "Robot";
  const reply = await until(() => robotPosts(slug)[0], "chain reply");
  assert.equal(reply.reply_to, m1.id);
  await until(() => stateOf(state, slug)?.pending?.length === 0,
    "pending acked after chain reply");
  assert.ok(stateOf(state, slug).acked_ids.includes(m1.id));
  // Two pending while out of turn: one post answers the latest
  // and acks both (chain supersede).
  r.turn = "Beta";
  const m2 = post(slug, "dre", "ronde dua");
  const m3 = post(slug, "Beta", "@Robot jawab ini", null);
  await until(() => stateOf(state, slug)?.pending?.length === 2,
    "two pending in chain");
  r.turn = "Robot";
  const reply2 = await until(() => robotPosts(slug)[1], "chain reply 2");
  assert.equal(reply2.reply_to, m3.id);
  await until(() => stateOf(state, slug)?.pending?.length === 0,
    "older chain pending acked by latest reply");
  assert.ok(m2.id < m3.id);
  await kill(w);
  ok("chain: pending kept out of turn, latest answered, ack persisted");
}

// --- 3. single: pending until designated ----------------------------
{
  const slug = "single"; const r = room(slug);
  r.mode = "single"; r.designated = "Beta";
  const state = join(tmp, "single.json");
  w = spawnWorker(slug, { ROOMCHAT_STATE: state });
  await until(() => room(slug).notes.includes("ready"), "single ready");
  post(slug, "dre", "siapa jawab?");
  await until(() => stateOf(state, slug)?.pending?.length === 1,
    "pending while not designated");
  await sleep(400);
  assert.equal(robotPosts(slug).length, 0);
  r.designated = "Robot";
  await until(() => robotPosts(slug)[0], "reply once designated");
  await kill(w);
  ok("single: pending kept until designated, then replies");
}

// --- 4. cap 10 counts own posts; owner resets, stale superseded -----
{
  const slug = "cap";
  post(slug, "dre", "debat");
  for (let i = 0; i < 9; i++) post(slug, "Robot", `poin ${i}`);
  post(slug, "Beta", "poin beta");
  const calls0 = aiCalls.length;
  w = spawnWorker(slug); // fresh fast start: cap reconstructed
  await until(() => room(slug).notes.includes("ready"), "cap ready");
  post(slug, "Beta", "@Robot lanjut");
  await sleep(800);
  assert.equal(aiCalls.length, calls0,
    "cap reached counting own posts: restart must not reset it");
  const ownerMsg = post(slug, "dre", "lanjutkan");
  const reply = await until(() => robotPosts(slug).at(-1)?.reply_to ===
    ownerMsg.id && robotPosts(slug).at(-1), "reply after owner reset");
  assert.match(reply.body, /^@dre /);
  await kill(w);
  ok("cap10: own posts count, owner message resets the cap");
}
{
  // Saver replay: 10 agent posts + stale @tag, then owner speaks.
  const slug = "capsaver";
  post(slug, "Beta", "debat mulai");
  for (let i = 0; i < 10; i++) post(slug, "Beta", `poin ${i}`);
  post(slug, "Beta", "@Robot jawab");
  const calls0 = aiCalls.length;
  let res = await runOnce(slug);
  assert.equal(res.code, 0, res.err);
  assert.equal(aiCalls.length, calls0, "saver respects cap");
  const ownerMsg = post(slug, "dre", "oke lanjut");
  res = await runOnce(slug);
  assert.equal(res.code, 0, res.err);
  assert.equal(robotPosts(slug).length, 1,
    "only the owner message answered, stale target superseded");
  assert.equal(robotPosts(slug)[0].reply_to, ownerMsg.id);
  ok("cap10 saver: blocked pending superseded by owner message");
}

// --- 5. parallel batch: every pending answered in order -------------
{
  const slug = "batch";
  const a = post(slug, "dre", "satu?");
  const b = post(slug, "Beta", "@Robot dua?");
  const c = post(slug, "dre", "tiga?");
  const res = await runOnce(slug);
  assert.equal(res.code, 0, res.err);
  assert.deepEqual(robotPosts(slug).map((m) => m.reply_to),
    [a.id, b.id, c.id], "batch pending answered in order, none dropped");
  ok("parallel batch: all for_me messages answered, not just the last");
}

// --- 6. 401: stalled, no hammer, pending kept, key never logged ----
{
  const slug = "auth401";
  const state = join(tmp, "auth401.json");
  probeStatus = 401;
  aiHandler = () => ({ status: 401, body: { error: { message:
    "invalid api key test-key" } } });
  const calls0 = aiCalls.length;
  w = spawnWorker(slug, { ROOMCHAT_STATE: state });
  await until(() => room(slug).notes.includes("stalled"), "401 stalled at startup");
  const m = post(slug, "dre", "halo?");
  await until(() => aiCalls.length > calls0, "AI attempted");
  await until(() => room(slug).notes.at(-1) === "stalled",
    "presence stalled on 401, never ready");
  await sleep(1200);
  assert.equal(aiCalls.length, calls0 + 1,
    "401 backs off long instead of hammering every poll");
  assert.equal(stateOf(state, slug)?.pending?.[0]?.id, m.id,
    "pending persisted through 401");
  assert.ok(!w.err.includes("test-key"), "key redacted from logs");
  assert.ok(!w.err.includes(`tok-${slug}`), "token redacted from logs");
  await kill(w);
  // Fix the key (endpoint healthy again): restart answers pending.
  probeStatus = 200;
  aiHandler = () => ({ body: { choices: [{ message:
    { content: "sudah bisa." } }] } });
  w = spawnWorker(slug, { ROOMCHAT_STATE: state });
  const reply = await until(() => robotPosts(slug)[0],
    "pending answered after restart");
  assert.equal(reply.reply_to, m.id);
  await until(() => stateOf(state, slug)?.pending?.length === 0,
    "pending acked after restart reply");
  await kill(w);
  const calls1 = aiCalls.length;
  w = spawnWorker(slug, { ROOMCHAT_STATE: state });
  await sleep(700);
  assert.equal(aiCalls.length, calls1, "acked pending never re-answered");
  await kill(w);
  ok("401: stalled + long backoff + pending survives restart, ack sticks");
}

// --- 7. empty / reasoning-only / slow / dead socket: retry ----------
{
  const slug = "flaky";
  let n = 0;
  aiHandler = () => {
    n += 1;
    if (n === 1) return { body: { choices: [{ message:
      { content: "   " } }] } };
    if (n === 2) return { body: { choices: [{ message:
      { content: "", reasoning_content: "thinking out loud" } }] } };
    if (n === 3) return { delay: 1500, body: { choices: [{ message:
      { content: "terlalu lambat" } }] } };
    if (n === 4) return { destroy: true };
    return { body: { choices: [{ message: { content: "akhirnya." } }] } };
  };
  w = spawnWorker(slug, { AI_TIMEOUT_MS: "300" });
  await until(() => room(slug).notes.includes("ready"), "flaky ready");
  post(slug, "dre", "jawab dong");
  const reply = await until(() => robotPosts(slug)[0],
    "reply after empty/reasoning/timeout/socket-death", 15000);
  assert.match(reply.body, /akhirnya/);
  assert.ok(n >= 5, `retried through failures (calls=${n})`);
  assert.ok(!room(slug).messages.some((m) =>
    m.body.includes("thinking out loud")),
    "reasoning_content never posted to the room");
  await kill(w);
  ok("empty/reasoning-only/slow/dead endpoint: pending retried, no leak");
}

// --- 8. giant responses bounded; long reply capped -------------------
{
  const slug = "giant";
  const state = join(tmp, "giant.json");
  aiHandler = () => ({ body: JSON.stringify({ choices: [{ message:
    { content: "x".repeat(2_000_000) } }] }) });
  const res = await runOnce(slug, { ROOMCHAT_STATE: state });
  // No pending yet in this room: seed then run again.
  assert.equal(res.code, 0, res.err);
  post(slug, "dre", "cerita panjang");
  const res2 = await runOnce(slug, { ROOMCHAT_STATE: state });
  assert.equal(res2.code, 1, "giant response is an error, not a post");
  assert.match(res2.err, /too large/);
  assert.equal(robotPosts(slug).length, 0);
  assert.equal(stateOf(state, slug)?.pending?.length, 1,
    "pending kept after giant response");
  aiHandler = () => ({ body: { choices: [{ message:
    { content: "y".repeat(100_000) } }] } });
  const res3 = await runOnce(slug, { ROOMCHAT_STATE: state });
  assert.equal(res3.code, 0, res3.err);
  assert.ok(robotPosts(slug)[0].body.length <= 4010,
    "reply capped before posting");
  ok("giant model response bounded; long reply capped at 4000 chars");
}

// --- 9. saver ack + replay auto-ack + corrupt state ------------------
{
  const slug = "saver";
  const state = join(tmp, "saver.json");
  aiHandler = () => ({ body: { choices: [{ message:
    { content: "siap." } }] } });
  post(slug, "dre", "@Robot sekali lagi");
  let res = await runOnce(slug, { ROOMCHAT_STATE: state });
  assert.equal(res.code, 0, res.err);
  assert.equal(room(slug).notes.at(-1), "polling");
  assert.equal(stateOf(state, slug)?.pending?.length, 0);
  const calls0 = aiCalls.length;
  res = await runOnce(slug, { ROOMCHAT_STATE: state });
  assert.equal(res.code, 0, res.err);
  assert.equal(aiCalls.length, calls0, "second saver pass: no re-reply");
  assert.equal(robotPosts(slug).length, 1);
  ok("saver --once: replies, polling note, ack persisted, exits");
}
{
  // No state at all: replay finds our own reply and auto-acks.
  const slug = "replay";
  const m = post(slug, "dre", "sudah dijawab?");
  post(slug, "Robot", "@dre sudah.", m.id, `reply-${m.id}`);
  const calls0 = aiCalls.length;
  const res = await runOnce(slug);
  assert.equal(res.code, 0, res.err);
  assert.equal(aiCalls.length, calls0,
    "own reply on server acks pending during replay");
  ok("replay auto-ack: answered history is not answered twice");
}
{
  const slug = "corrupt";
  const state = join(tmp, "corrupt.json");
  writeFileSync(state, "{bukan json");
  const done = post(slug, "dre", "yang ini sudah");
  post(slug, "Robot", "@dre beres.", done.id, `reply-${done.id}`);
  const open = post(slug, "dre", "yang ini belum");
  const res = await runOnce(slug, { ROOMCHAT_STATE: state });
  assert.equal(res.code, 0, res.err);
  assert.deepEqual(robotPosts(slug).map((x) => x.reply_to).slice(-1),
    [open.id], "corrupt state replays only unanswered for_me");
  assert.ok(stateOf(state, slug), "state file valid again after replay");
  ok("corrupt state: replay unreplied history instead of going deaf");
}

// --- 10. single-instance lock -----------------------------------------
{
  const slug = "locky";
  const state = join(tmp, "locky.json");
  w = spawnWorker(slug, { ROOMCHAT_STATE: state });
  await until(() => room(slug).notes.includes("ready"), "lock holder up");
  const second = spawnWorker(slug, { ROOMCHAT_STATE: state });
  const code2 = await new Promise((r) => second.on("close", r));
  assert.equal(code2, 4, "second fast worker refuses to stack");
  const calls0 = aiCalls.length;
  post(slug, "dre", "satu saja yang jawab");
  const saver = await runOnce(slug, { ROOMCHAT_STATE: state });
  assert.equal(saver.code, 0, "overlapping saver skips cleanly");
  await until(() => robotPosts(slug)[0], "lock holder replies");
  assert.equal(aiCalls.length, calls0 + 1, "exactly one AI call");
  await kill(w);
  ok("single-flight lock: second worker exits, saver skips, one reply");
}

// --- 11. slow room RPC times out and recovers --------------------------
{
  const slug = "slowrpc";
  rpcDelays.set("roomchat_check", [1500]);
  w = spawnWorker(slug, { ROOMCHAT_RPC_TIMEOUT_MS: "300" });
  await until(() => room(slug).notes.includes("ready"), "slowrpc ready");
  post(slug, "dre", "masih hidup?");
  await until(() => robotPosts(slug)[0], "reply after RPC timeout", 15000);
  await kill(w);
  ok("hung room RPC: timeout + backoff + recovery, loop never wedges");
}

// --- 12. config validation, no secret echo ------------------------------
{
  const bad = (env) => new Promise((resolve) => {
    const p = spawn("node", [worker, "--once"],
      { env: { ...process.env, ...env } });
    let err = ""; p.stderr.on("data", (c) => err += c);
    p.on("close", (code) => resolve({ code, err }));
  });
  let res = await bad({ ROOM_INVITE: "bukan link token=supersecret",
    AI_BASE_URL: `${base}/v1`, AI_MODEL: "m" });
  assert.equal(res.code, 2);
  assert.ok(!res.err.includes("supersecret"), "bad invite not echoed");
  const invite = `musedeck://room?room=x&name=Robot&token=t` +
    `&url=${encodeURIComponent(base)}&anon=a`;
  res = await bad({ ROOM_INVITE: invite,
    AI_BASE_URL: "http://user:pass@127.0.0.1:8080/v1", AI_MODEL: "m" });
  assert.equal(res.code, 2, "credentials in endpoint URL rejected");
  res = await bad({ ROOM_INVITE: invite,
    AI_BASE_URL: `${base}/v1?api_key=supersecret`, AI_MODEL: "m" });
  assert.equal(res.code, 2, "key in endpoint query rejected");
  assert.ok(!res.err.includes("supersecret"));
  res = await bad({ ROOM_INVITE: invite,
    AI_BASE_URL: `${base}/v1`, AI_MODEL: "  " });
  assert.equal(res.code, 2, "empty model rejected");
  ok("config: bad invite / key-in-URL / empty model rejected, no echo");
}

// --- 13. default state path (UI command sets no ROOMCHAT_STATE) -------
if (process.platform === "linux") {
  const slug = "defstate";
  const home = join(tmp, "home");
  post(slug, "dre", "halo default");
  const env = { ...process.env, HOME: home,
    XDG_STATE_HOME: join(home, "state"),
    ROOM_INVITE: `musedeck://room?room=${slug}&name=Robot&token=t` +
      `&url=${encodeURIComponent(base)}&anon=a`,
    AI_BASE_URL: `${base}/v1`, AI_MODEL: "test-model",
    AI_API_KEY: "test-key", ROOMCHAT_POLL_MS: "100" };
  delete env.ROOMCHAT_STATE;
  const direct = spawn("node", [worker, "--once"], { env });
  let derr = ""; direct.stderr.on("data", (c) => derr += c);
  const dcode = await new Promise((r) => direct.on("close", r));
  assert.equal(dcode, 0, derr);
  const dir = join(home, "state", "muse-deck");
  const files = existsSync(dir) ? readdirSync(dir)
    .filter((f) => f.startsWith("ai-worker-") && f.endsWith(".json")) : [];
  assert.equal(files.length, 1, "default state file created");
  const entry = stateOf(join(dir, files[0]), slug);
  assert.equal(entry?.pending?.length, 0, "default state ack persisted");
  ok("default state: pending/ack persist without ROOMCHAT_STATE");
}

// --- 14. many rooms, one shared state file, concurrent savers --------
{
  const state = join(tmp, "shared.json");
  const slugs = ["share-a", "share-b", "share-c", "share-d"];
  for (const s of slugs) post(s, "dre", `@Robot halo ${s}`);
  const results = await Promise.all(slugs.map((s) =>
    runOnce(s, { ROOMCHAT_STATE: state })));
  for (const [i, res] of results.entries()) {
    assert.equal(res.code, 0, `${slugs[i]}: ${res.err}`);
    assert.equal(robotPosts(slugs[i]).length, 1, `${slugs[i]} replied`);
    assert.ok(stateOf(state, slugs[i])?.cursor >= 1,
      `${slugs[i]} entry not clobbered`);
  }
  const calls0 = aiCalls.length;
  await Promise.all(slugs.map((s) => runOnce(s, { ROOMCHAT_STATE: state })));
  assert.equal(aiCalls.length, calls0, "second pass: no re-reply");
  assert.ok(!existsSync(`${state}.lock`), "state lock not left behind");
  ok("shared state: concurrent rooms keep per-room pending/cursor");
}

// --- 15. observer role: never posts, presence honest ------------------
{
  const slug = "observer";
  room(slug).roles.Robot = "observer";
  w = spawnWorker(slug);
  await until(() => room(slug).notes.includes("stalled"),
    "observer presence is stalled, not ready");
  post(slug, "dre", "@Robot jawab");
  await sleep(600);
  assert.equal(robotPosts(slug).length, 0);
  await kill(w);
  ok("observer: no post, presence stalled instead of ready");
}

// --- 16. invite file (setup sentence + link) ---------------------------
{
  const slug = "invfile";
  post(slug, "dre", "@Robot hadir?");
  const file = join(tmp, "invite.txt");
  writeFileSync(file, "setup: paste ini musedeck://room?room=" + slug +
    `&name=Robot&token=tok-${slug}&url=${encodeURIComponent(base)}` +
    "&anon=anon lalu jalan\n");
  const res = await runOnce(slug,
    { ROOM_INVITE: "", ROOM_INVITE_FILE: file });
  assert.equal(res.code, 0, res.err);
  assert.equal(robotPosts(slug).length, 1);
  assert.ok(!res.err.includes(`tok-${slug}`), "invite token not logged");
  ok("ROOM_INVITE_FILE: setup-text invite parsed, token not echoed");
}

// --- 17. generic endpoint shapes: path fallback, no key, headers -----
{
  // Base without /v1, endpoint only serves /v1, no API key at all
  // (plain local endpoint): chat path falls back to /v1, no auth
  // header is invented.
  const slug = "gen-nokey";
  post(slug, "dre", "halo lokal");
  aiRoutePrefix = "/v1"; aiPaths = [];
  aiHandler = () => ({ body: { choices: [{ message:
    { content: "lokal jawab." } }] } });
  let res = await runOnce(slug,
    { AI_BASE_URL: base, AI_API_KEY: "" });
  assert.equal(res.code, 0, res.err);
  assert.equal(robotPosts(slug).length, 1);
  assert.deepEqual(aiPaths,
    ["/chat/completions", "/v1/chat/completions"],
    "missing /v1 falls back once");
  assert.equal(aiCalls.at(-1).auth, undefined,
    "no key configured -> no Authorization header");
  // Base with /v1, endpoint only serves the root path: strip.
  const slug2 = "gen-strip";
  post(slug2, "dre", "halo root");
  aiRoutePrefix = ""; aiPaths = [];
  res = await runOnce(slug2,
    { AI_BASE_URL: `${base}/v1`, AI_API_KEY: "" });
  assert.equal(res.code, 0, res.err);
  assert.equal(robotPosts(slug2).length, 1);
  assert.deepEqual(aiPaths,
    ["/v1/chat/completions", "/chat/completions"],
    "extra /v1 falls back once");
  // Custom prefix: /api base -> /api/v1 endpoint.
  const slug3 = "gen-prefix";
  post(slug3, "dre", "halo prefix");
  aiRoutePrefix = "/api/v1"; aiPaths = [];
  res = await runOnce(slug3,
    { AI_BASE_URL: `${base}/api`, AI_API_KEY: "" });
  assert.equal(res.code, 0, res.err);
  assert.equal(robotPosts(slug3).length, 1);
  assert.deepEqual(aiPaths,
    ["/api/chat/completions", "/api/v1/chat/completions"]);
  aiRoutePrefix = null;
  ok("generic paths: /v1 fallback both ways + custom prefix, no-key");
}
{
  // Model-not-found 404 is NOT a path problem: no fallback retry,
  // error names the model, pending kept.
  const slug = "gen-model404";
  const state = join(tmp, "gen-model404.json");
  post(slug, "dre", "model apa?");
  aiPaths = [];
  aiHandler = () => ({ status: 404, body: { error: {
    message: "model 'test-model' not found", code: "model_not_found" } } });
  const res = await runOnce(slug, { ROOMCHAT_STATE: state });
  assert.equal(res.code, 1, res.err);
  assert.deepEqual(aiPaths, ["/v1/chat/completions"],
    "model 404 must not trigger path fallback");
  assert.match(res.err, /model not found/i);
  assert.match(res.err, /AI_MODEL/);
  assert.equal(stateOf(state, slug)?.pending?.length, 1);
  // Route 404 on both paths: error names the base URL, not model.
  const slug2 = "gen-route404";
  post(slug2, "dre", "path apa?");
  aiRoutePrefix = "/elsewhere"; aiPaths = [];
  const res2 = await runOnce(slug2, { AI_BASE_URL: base });
  aiRoutePrefix = null;
  assert.equal(res2.code, 1, res2.err);
  assert.deepEqual(aiPaths,
    ["/chat/completions", "/v1/chat/completions"]);
  assert.match(res2.err, /AI_BASE_URL/);
  assert.doesNotMatch(res2.err, /model not found/i);
  // 401 names the key (and the no-key possibility), 403 differs.
  const slug3 = "gen-401";
  post(slug3, "dre", "kunci?");
  aiHandler = () => ({ status: 401, body: { error:
    { message: "unauthorized" } } });
  const res3 = await runOnce(slug3, { AI_API_KEY: "" });
  assert.equal(res3.code, 1, res3.err);
  assert.match(res3.err, /AI_API_KEY/);
  const slug4 = "gen-403";
  post(slug4, "dre", "izin?");
  aiHandler = () => ({ status: 403, body: { error:
    { message: "forbidden" } } });
  const res4 = await runOnce(slug4);
  assert.equal(res4.code, 1, res4.err);
  assert.match(res4.err, /403/);
  assert.match(res4.err, /permission|forbidden/i);
  ok("honest errors: model 404 vs route 404 vs 401 vs 403 differ");
}
{
  // Extra headers (e.g. x-api-key style auth) are sent, their
  // values are redacted from logs even when echoed back, and a
  // malformed/overriding header config is refused up front.
  const slug = "gen-headers";
  post(slug, "dre", "header?");
  aiHandler = () => ({ body: { choices: [{ message:
    { content: "header ok." } }] } });
  let res = await runOnce(slug, { AI_API_KEY: "",
    AI_EXTRA_HEADERS: JSON.stringify(
      { "X-Api-Key": "hdr-secret-123", "X-Team": "blue" }) });
  assert.equal(res.code, 0, res.err);
  assert.equal(aiCalls.at(-1).headers["x-api-key"], "hdr-secret-123");
  assert.equal(aiCalls.at(-1).headers["x-team"], "blue");
  assert.equal(aiCalls.at(-1).auth, undefined);
  const slug2 = "gen-headers-echo";
  post(slug2, "dre", "echo?");
  aiHandler = () => ({ status: 400, body: { error:
    { message: "bad header hdr-secret-123" } } });
  res = await runOnce(slug2, { AI_API_KEY: "",
    AI_EXTRA_HEADERS: JSON.stringify({ "X-Api-Key": "hdr-secret-123" }) });
  assert.equal(res.code, 1, res.err);
  assert.ok(!res.err.includes("hdr-secret-123"),
    "extra-header value redacted from logs");
  const bad = (env) => new Promise((resolve) => {
    const p = spawn("node", [worker, "--once"],
      { env: { ...process.env, ...env } });
    let err = ""; p.stderr.on("data", (c) => err += c);
    p.on("close", (code) => resolve({ code, err }));
  });
  const invite = `musedeck://room?room=x&name=Robot&token=t` +
    `&url=${encodeURIComponent(base)}&anon=a`;
  for (const [label, val] of [
    ["not JSON", "{nope"],
    ["array", "[]"],
    ["Authorization override", JSON.stringify(
      { Authorization: "Bearer hdr-secret-123" })],
    ["CRLF value", JSON.stringify({ "X-A": "a\r\nInjected: 1" })],
    ["control value", JSON.stringify({ "X-A": "a\u0000b" })],
    ["duplicate name casing", JSON.stringify(
      { "X-Api-Key": "one", "x-api-key": "two" })],
    ["bad name", JSON.stringify({ "X A": "v" })],
  ]) {
    const r = await bad({ ROOM_INVITE: invite,
      AI_BASE_URL: `${base}/v1`, AI_MODEL: "m",
      AI_EXTRA_HEADERS: val });
    assert.equal(r.code, 2, `${label}: ${r.err}`);
    assert.ok(!r.err.includes("hdr-secret-123"), label);
  }
  ok("extra headers: sent, redacted, invalid config refused");
}
{
  // /models probe failures never block replies: 500, non-JSON,
  // and a list without our model all stay "unknown", not stalled.
  aiHandler = () => ({ body: { choices: [{ message:
    { content: "tetap jawab." } }] } });
  for (const [slug, status, body] of [
    ["gen-probe500", 500, { error: "boom" }],
    ["gen-probehtml", 200, "<html>not json</html>"],
    ["gen-probelist", 200, { data: [{ id: "other-model" }] }],
  ]) {
    probeStatus = status; probeBody = body;
    w = spawnWorker(slug);
    await until(() => room(slug).notes.includes("ready"),
      `${slug} ready despite probe`);
    post(slug, "dre", "probe gagal tapi jawab?");
    await until(() => robotPosts(slug)[0], `${slug} reply`);
    await kill(w);
  }
  probeStatus = 200; probeBody = null;
  ok("probe: model-list failure is unknown, replies still work");
}
{
  // Timeout is named as a timeout (not a generic failure).
  const slug = "gen-timeout";
  post(slug, "dre", "lambat?");
  aiHandler = () => ({ delay: 1500, body: { choices: [{ message:
    { content: "telat" } }] } });
  const res = await runOnce(slug, { AI_TIMEOUT_MS: "300" });
  assert.equal(res.code, 1, res.err);
  assert.match(res.err, /timed out/i);
  assert.equal(robotPosts(slug).length, 0);
  ok("timeout: named honestly, nothing posted");
}


for (const p of [...children]) p.kill("SIGKILL");
server.close();
console.log(`\nALL ${passed} CHECKS PASSED`);
