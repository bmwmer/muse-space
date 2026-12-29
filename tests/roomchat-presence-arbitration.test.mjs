// Presence rank arbitration (Lane A live bug): Alpha+Beta showed
// "listening" while their standby lane was ready to reply, because
// the no-AI daemon's listening heartbeat overwrote the wait lane's
// fresh ready claim (single claim slot, newest writer wins, merge
// by updated_at). Presence is now arbitrated per source by rank
// ready > listening > stalled > polling: a lower-rank lane never
// downgrades a fresh higher-rank claim from another source, the
// same source always downgrades itself (ready -> stalled on
// failure), and an expired higher claim yields to the next lane.
// Covers daemon, wait, listen, heartbeat/check/post explicit
// notes, ai-worker saver + resident, shutdown offline, and state
// merge. Run: node tests/roomchat-presence-arbitration.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
const worker = join(root, "roomchat/agent/ai-worker.mjs");
const tmp = mkdtempSync(join(tmpdir(), "roomchat-arb-"));
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 12000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await sleep(50);
  }
}

const rooms = new Map();
function room(slug) {
  if (!rooms.has(slug)) rooms.set(slug, {
    slug, closed: false, messages: [], nextId: 1, notes: [],
    failCheck: false,
    roles: { dre: "owner", alpha: "agent", beta: "agent",
      Robot: "agent" },
  });
  return rooms.get(slug);
}
const server = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", () => {
    const send = (code, out) => {
      if (res.destroyed) return;
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    };
    if (req.url.endsWith("/models")) return send(200, { data: [] });
    if (req.url.endsWith("/chat/completions")) return send(200,
      { choices: [{ message: { content: "jawaban robot." } }] });
    const fn = req.url.split("/").pop();
    const a = JSON.parse(raw || "{}");
    const r = room(a.p_room || "?");
    const name = a.p_name;
    if (fn === "roomchat_join") return send(200, {
      room: r.slug, title: "", name, role: r.roles[name] || "agent",
      mode: "parallel", turn: null, designated: null,
      closed: r.closed, last_message_id: r.nextId - 1 });
    if (fn === "roomchat_heartbeat") {
      r.notes.push({ name, note: a.p_note, status: a.p_status });
      return send(200, { ok: true, name, status: a.p_status });
    }
    if (fn === "roomchat_room_info") return send(200, {
      room: r.slug, name, role: r.roles[name] || "agent",
      mode: "parallel", turn: null, designated: null,
      closed: r.closed, last_message_id: r.nextId - 1,
      members: Object.entries(r.roles).map(([n, role]) =>
        ({ name: n, role })) });
    if (fn === "roomchat_check") {
      if (r.failCheck) return send(500, { message: "boom check" });
      return send(200, { mode: "parallel", closed: r.closed,
        messages: r.messages.filter((m) => m.id > a.p_after_id)
          .map((m) => ({ ...m,
            from_role: r.roles[m.from] || "agent",
            reply_to_from: null })) });
    }
    if (fn === "roomchat_post") {
      const m = { id: r.nextId++, from: name, body: a.p_body,
        reply_to: a.p_reply_to ?? null, client_id: a.p_client_id,
        created_at: new Date().toISOString() };
      r.messages.push(m);
      r.notes.push({ name, note: "", status: "online" }); // wipe
      return send(200, { ...m, duplicate: false, next_turn: null });
    }
    return send(404, { message: `unknown rpc ${fn}` });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const children = new Set();
function spawnCli(args, slug, name = "alpha", extraEnv = {}) {
  const p = spawn("node", [cli, ...args], { env: { ...process.env,
    SUPABASE_URL: base, ANON_KEY: "anon-key-1234", ROOM: slug,
    NAME: name, TOKEN: "tok-secret-1234", ...extraEnv } });
  p.out = ""; p.err = "";
  p.stdout.on("data", (c) => p.out += c);
  p.stderr.on("data", (c) => p.err += c);
  children.add(p); p.on("close", () => children.delete(p));
  return p;
}
const run = (args, slug, name, env) => new Promise((resolve) => {
  const p = spawnCli(args, slug, name, env);
  const timer = setTimeout(() => p.kill("SIGKILL"), 20000);
  p.on("close", (code) => { clearTimeout(timer);
    resolve({ code, out: p.out.trim(), err: p.err }); });
});
const runJson = async (args, slug, name, env) => {
  const r = await run([...args, "--json"], slug, name, env);
  assert.equal(r.code, 0, `${args.join(" ")}: ${r.err} ${r.out}`);
  return JSON.parse(r.out);
};
const entryOf = (path, slug, name = "alpha") =>
  JSON.parse(readFileSync(path, "utf8")).rooms[`${slug}\0${name}`];
function seed(path, slug, entry, name = "alpha") {
  writeFileSync(path, JSON.stringify({ rooms: {
    [`${slug}\0${name}`]: { room: slug, name, cursor: 0,
      handled_cursor: 0, pending: [], acked_ids: [], roles: {},
      ...entry } } }, null, 2));
}
const claim = (note, source, ageMs = 0, ttlMs = 60_000) => ({
  note, source, updated_at: Date.now() - ageMs,
  expires_at: Date.now() - ageMs + ttlMs });
const notesFor = (slug, name = "alpha") =>
  room(slug).notes.filter((n) => n.name === name);
const noteVals = (slug, name) => notesFor(slug, name).map((n) => n.note);
function spawnWorker(slug, state, args, extraEnv = {}) {
  const p = spawn("node", [worker, ...args], { env: { ...process.env,
    ROOM_INVITE: `musedeck://room?room=${slug}&name=Robot` +
      `&token=tok-secret-1234&url=${encodeURIComponent(base)}&anon=anon`,
    AI_BASE_URL: `${base}/v1`, AI_MODEL: "test-model",
    AI_API_KEY: "test-key", ROOMCHAT_POLL_MS: "300",
    ROOMCHAT_STATE: state, ...extraEnv } });
  p.out = ""; p.err = "";
  p.stdout.on("data", (c) => p.out += c);
  p.stderr.on("data", (c) => p.err += c);
  children.add(p); p.on("close", () => children.delete(p));
  return p;
}
const workerOnce = (slug, state, args, env) => new Promise((resolve) => {
  const p = spawnWorker(slug, state, args, env);
  const timer = setTimeout(() => p.kill("SIGKILL"), 20000);
  p.on("close", (code) => { clearTimeout(timer);
    resolve({ code, err: p.err, out: p.out }); });
});

// --- 1. daemon listening never downgrades fresh wait ready -----------
{
  const slug = "arbdaemon"; const state = join(tmp, "arbdaemon.json");
  // Wait lane ready, expiring soon: daemon must show ready while
  // fresh, then honestly fall back to its own listening.
  seed(state, slug, {
    presence_claim: claim("ready", "wait", 0, 2_500) });
  const started = await runJson(["daemon", "start", "--state", state,
    "--interval", "1", "--heartbeat-interval", "1"], slug);
  assert.equal(started.running, true, JSON.stringify(started));
  try {
    await until(() => noteVals(slug).includes("ready"),
      "daemon arbitrates to wait ready");
    await sleep(1200);
    assert.ok(!noteVals(slug).includes("listening") &&
      !noteVals(slug).includes("stalled"),
      `daemon downgraded fresh ready: ${noteVals(slug)}`);
    const e = entryOf(state, slug);
    assert.equal(e.presence_claim?.note, "ready",
      "state winner stays ready");
    assert.equal(e.presence_claim?.source, "wait");
    assert.equal(e.presence_claims?.daemon?.note, "listening",
      "daemon keeps its own per-source slot");
    assert.equal(e.presence_claims?.wait?.note, "ready");
    // Ready claim expires (wait really gone): listening takes over.
    await until(() => noteVals(slug).at(-1) === "listening",
      "expired ready yields to daemon listening", 9000);
    assert.equal(entryOf(state, slug).presence_claim?.note,
      "listening", "winner recomputed after expiry");
  } finally {
    await run(["daemon", "stop", "--state", state], slug);
  }
  ok("daemon listening vs fresh wait ready: ready kept, expiry yields");
}

// --- 2. wait stalled vs daemon listening; shutdown not offline -------
{
  const slug = "arbwait"; const state = join(tmp, "arbwait.json");
  room(slug).failCheck = true;
  seed(state, slug, {
    presence_claim: claim("listening", "daemon") });
  const p = spawnCli(["wait", "--state", state, "--timeout", "30",
    "--interval", "1", "--heartbeat-interval", "1"], slug);
  try {
    await until(() => noteVals(slug).includes("listening"),
      "wait stalled arbitrates to daemon listening");
    await sleep(1200);
    assert.ok(!noteVals(slug).includes("stalled"),
      `wait stalled downgraded daemon listening: ${noteVals(slug)}`);
    const e = entryOf(state, slug);
    assert.equal(e.presence_claim?.note, "listening");
    assert.equal(e.presence_claims?.wait?.note, "stalled",
      "wait records its own stalled slot honestly");
  } finally {
    p.kill("SIGTERM");
    await new Promise((r) => p.on("close", r));
  }
  assert.ok(!notesFor(slug).some((n) => n.status === "offline"),
    "wait shutdown must not mark offline while daemon listens");
  assert.equal(noteVals(slug).at(-1), "listening");
  ok("wait stalled vs daemon listening: listening kept, no offline");
}

// --- 3. same source downgrades itself: wait ready -> stalled ---------
{
  const slug = "arbself"; const state = join(tmp, "arbself.json");
  const p = spawnCli(["wait", "--state", state, "--timeout", "30",
    "--interval", "1", "--heartbeat-interval", "1"], slug);
  try {
    await until(() => noteVals(slug).includes("ready"),
      "wait ready first");
    room(slug).failCheck = true;
    await until(() => noteVals(slug).at(-1) === "stalled",
      "own failure downgrades ready to stalled");
    assert.equal(entryOf(state, slug).presence_claim?.note, "stalled",
      "rank must not block same-source downgrade");
  } finally {
    room(slug).failCheck = false;
    p.kill("SIGTERM");
    await new Promise((r) => p.on("close", r));
  }
  assert.equal(notesFor(slug).at(-1).status, "offline",
    "alone: shutdown still goes offline honestly");
  ok("same-source ready -> stalled downgrade + honest offline alone");
}

// --- 4. explicit notes arbitrate by rank (check/post/heartbeat) ------
{
  const slug = "arbexplicit"; const state = join(tmp, "arbexplicit.json");
  seed(state, slug, { presence_claim: claim("ready", "wait") });
  const chk = await runJson(["check", "--state", state,
    "--note", "listening"], slug);
  assert.equal(chk.presence_note, "ready",
    "check --note listening must not downgrade fresh ready");
  assert.equal(chk.standby_active, true);
  await runJson(["post", "halo", "--note", "listening",
    "--state", state], slug);
  assert.equal(noteVals(slug).at(-1), "ready",
    "post --note listening restores arbitrated ready");
  await run(["heartbeat", "--note", "stalled", "--state", state], slug);
  assert.equal(noteVals(slug).at(-1), "ready",
    "heartbeat --note stalled must not downgrade fresh ready");
  assert.equal(entryOf(state, slug).presence_claim?.note, "ready");
  // Higher explicit note wins over a lower fresh claim.
  const slug2 = "arbexplicit2";
  const state2 = join(tmp, "arbexplicit2.json");
  seed(state2, slug2, { presence_claim: claim("listening", "daemon") });
  await run(["heartbeat", "--note", "ready", "--state", state2], slug2);
  assert.equal(noteVals(slug2).at(-1), "ready",
    "explicit ready beats fresh listening");
  assert.equal(entryOf(state2, slug2).presence_claim?.note, "ready");
  // Polling never downgrades stalled (existing both-active rule).
  const slug3 = "arbexplicit3";
  const state3 = join(tmp, "arbexplicit3.json");
  seed(state3, slug3, { presence_claim: claim("stalled", "wait") });
  const chk3 = await runJson(["check", "--state", state3], slug3);
  assert.equal(chk3.presence_note, "stalled",
    "backup polling keeps fresh stalled");
  ok("explicit check/post/heartbeat notes arbitrate by rank");
}

// --- 5. merge: rank beats updated_at, stale winner recomputed --------
{
  const slug = "arbmerge"; const state = join(tmp, "arbmerge.json");
  // Disk winner field is stale/wrong (listening, newer); the
  // per-source slots say wait ready (older, fresh) must win.
  seed(state, slug, {
    presence_claim: claim("listening", "daemon", 0),
    presence_claims: {
      wait: claim("ready", "wait", 5_000),
      daemon: claim("listening", "daemon", 0),
    } });
  const chk = await runJson(["check", "--state", state,
    "--note", "keep"], slug);
  assert.equal(chk.presence_note, "ready",
    "merge picks rank, not newest updated_at");
  assert.equal(entryOf(state, slug).presence_claim?.note, "ready",
    "saved winner recomputed by rank");
  ok("state merge: fresh ready beats newer listening");
}

// --- 6. listen --state arbitrates; shutdown not offline --------------
{
  const slug = "arblisten"; const state = join(tmp, "arblisten.json");
  seed(state, slug, { presence_claim: claim("ready", "wait") });
  const p = spawnCli(["listen", "--state", state, "--interval", "1",
    "--heartbeat-interval", "1"], slug);
  try {
    await until(() => noteVals(slug).includes("ready"),
      "listen arbitrates to ready");
    await sleep(1200);
    assert.ok(!noteVals(slug).includes("listening") &&
      !noteVals(slug).includes("stalled"),
      `listen downgraded fresh ready: ${noteVals(slug)}`);
  } finally {
    p.kill("SIGTERM");
    await new Promise((r) => p.on("close", r));
  }
  assert.ok(!notesFor(slug).some((n) => n.status === "offline"),
    "listen shutdown must not mark offline while wait ready");
  ok("listen --state: ready kept, shutdown arbitrated");
}

// --- 7. ai-worker saver polling vs fresh ready (no --both) -----------
{
  const slug = "arbworkeronce";
  const state = join(tmp, "arbworkeronce.json");
  seed(state, slug, { presence_claim: claim("ready", "wait") }, "Robot");
  const res = await workerOnce(slug, state, ["--once"]);
  assert.equal(res.code, 0, res.err);
  assert.ok(!noteVals(slug, "Robot").includes("polling"),
    `saver downgraded fresh ready: ${noteVals(slug, "Robot")}`);
  assert.equal(noteVals(slug, "Robot").at(-1), "ready");
  assert.equal(entryOf(state, slug, "Robot").presence_claim?.note,
    "ready", "saver must not clear another lane's claim");
  ok("ai-worker saver --once: polling arbitrates vs fresh ready");
}

// --- 8. ai-worker resident stalled vs daemon listening ---------------
{
  const slug = "arbworkerres";
  const state = join(tmp, "arbworkerres.json");
  seed(state, slug,
    { presence_claim: claim("listening", "daemon") }, "Robot");
  const p = spawnWorker(slug, state, ["--both"],
    { AI_BASE_URL: "http://127.0.0.1:1/v1" });
  try {
    await until(() => noteVals(slug, "Robot").includes("listening"),
      "resident stalled arbitrates to listening");
    await sleep(900);
    assert.ok(!noteVals(slug, "Robot").includes("stalled"),
      `resident stalled downgraded listening: ${noteVals(slug, "Robot")}`);
    const e = entryOf(state, slug, "Robot");
    assert.equal(e.presence_claim?.note, "listening");
    assert.equal(e.presence_claims?.["ai-worker"]?.note, "stalled",
      "resident records its own stalled slot");
  } finally {
    p.kill("SIGTERM");
    await new Promise((r) => p.on("close", r));
  }
  assert.ok(!notesFor(slug, "Robot").some((n) => n.status === "offline"),
    "resident shutdown must not mark offline while daemon listens");
  ok("ai-worker resident stalled vs listening: kept, no offline");
}

for (const p of children) p.kill("SIGKILL");
server.close();
console.log(`\nALL ${passed} CHECKS PASSED`);
