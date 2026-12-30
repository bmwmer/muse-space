// Verifier regression sweep (roomchat/agent): daemon child-arg
// forwarding, false-ready health/heartbeat, pending past-head,
// scanOwnReplyAcks amplification, lock create-then-write + pid
// reuse, poison pending head-of-line. Mock RPC + mock AI.
// Run: node tests/roomchat-verifier-fix.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
const worker = join(root, "roomchat/agent/ai-worker.mjs");
const tmp = mkdtempSync(join(tmpdir(), "rc-verifier-"));
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await sleep(100);
  }
}

const rooms = new Map();
const checkFail = new Set();
const postReject = new Set(); // `${slug}:${reply_to}`
const checkLog = [];
let aiCalls = [];
let aiHandler = () => ({ body: { choices: [{ message:
  { content: "jawaban." } }] } });
function room(slug) {
  if (!rooms.has(slug)) rooms.set(slug, {
    slug, mode: "parallel", turn: null, closed: false,
    messages: [], nextId: 1, notes: [],
    roles: { dre: "owner", alpha: "agent", Robot: "agent",
      beta: "agent" },
  });
  return rooms.get(slug);
}
function postLocal(slug, from, body, extra = {}) {
  const r = room(slug);
  const m = { id: r.nextId++, from, body,
    reply_to: extra.reply_to ?? null,
    client_id: extra.client_id ?? null };
  r.messages.push(m); return m;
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
    if (req.url.endsWith("/chat/completions")) {
      const a = JSON.parse(raw || "{}");
      const sys = a.messages?.[0]?.content || "";
      const target = Number(/#(\d+)/.exec(sys)?.[1] || 0);
      aiCalls.push({ target, ...a });
      const out = aiHandler(a, target) || {};
      return send(out.status || 200, out.body ?? {});
    }
    const fn = req.url.split("/").pop();
    const a = JSON.parse(raw || "{}");
    const r = room(a.p_room || "?");
    if (!a.p_room || !a.p_name || a.p_token !== "t") {
      return send(400, { message: "roomchat: invalid room, name, or token" });
    }
    if (fn === "roomchat_join") return send(200, {
      room: r.slug, title: "", name: a.p_name, role: r.roles[a.p_name],
      mode: r.mode, turn: r.turn, designated: null, closed: r.closed,
      last_message_id: r.nextId - 1 });
    if (fn === "roomchat_heartbeat") {
      r.notes.push({ name: a.p_name, note: a.p_note, status: a.p_status });
      return send(200, { ok: true });
    }
    if (fn === "roomchat_check") {
      checkLog.push({ room: r.slug, after: a.p_after_id,
        limit: a.p_limit });
      if (checkFail.has(r.slug)) {
        return send(500, { message: "check exploded" });
      }
      return send(200, { mode: r.mode, closed: r.closed,
        messages: r.messages.filter((m) => m.id > a.p_after_id)
          .slice(0, a.p_limit || 50).map((m) => ({ ...m,
            from_role: r.roles[m.from] || "agent",
            reply_to_from: m.reply_to
              ? r.messages.find((x) => x.id === m.reply_to)?.from ?? null
              : null })) });
    }
    if (fn === "roomchat_room_info") return send(200, {
      room: r.slug, name: a.p_name, role: r.roles[a.p_name],
      mode: r.mode, turn: r.turn, designated: null, closed: r.closed,
      members: Object.entries(r.roles).map(([name, role]) =>
        ({ name, role })),
      last_message_id: r.nextId - 1 });
    if (fn === "roomchat_post") {
      if (postReject.has(`${r.slug}:${a.p_reply_to}`)) {
        return send(400, { message:
          "roomchat: reply_to message not found" });
      }
      const dup = r.messages.find((m) => m.from === a.p_name &&
        a.p_client_id && m.client_id === a.p_client_id);
      if (dup) return send(200, { ...dup, room: r.slug, duplicate: true });
      const m = postLocal(r.slug, a.p_name, a.p_body,
        { reply_to: a.p_reply_to, client_id: a.p_client_id });
      return send(200, { ...m, room: r.slug, duplicate: false });
    }
    return send(400, { message: `unknown rpc ${fn}` });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;

const cleanEnv = { ...process.env };
for (const k of ["SUPABASE_URL", "ANON_KEY", "SUPABASE_ANON_KEY", "ROOM",
  "NAME", "TOKEN", "ROOMCHAT_INVITE_FILE", "AI_BASE_URL", "AI_MODEL",
  "AI_API_KEY", "ROOM_INVITE", "ROOM_INVITE_FILE"]) delete cleanEnv[k];
const envFor = (slug, name = "alpha", extra = {}) => ({
  ...cleanEnv, SUPABASE_URL: url, ANON_KEY: "anon", ROOM: slug,
  NAME: name, TOKEN: "t", ...extra });
const children = new Set();
const daemons = []; // [args, env] stop recipes
function run(args, env) {
  return new Promise((resolve) => {
    const p = spawn("node", [cli, ...args], { env });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 30000);
    p.stdout.on("data", (c) => out += c);
    p.stderr.on("data", (c) => err += c);
    p.on("close", (code) => { clearTimeout(timer);
      resolve({ code, out: out.trim(), err }); });
  });
}
function spawnWorker(slug, extraEnv = {}) {
  const p = spawn("node", [worker], { env: { ...cleanEnv,
    ROOM_INVITE: `musedeck://room?room=${slug}&name=Robot&token=t` +
      `&url=${encodeURIComponent(url)}&anon=anon`,
    AI_BASE_URL: `${url}/v1`, AI_MODEL: "m", AI_API_KEY: "k",
    ROOMCHAT_POLL_MS: "100", AI_TIMEOUT_MS: "2000",
    ROOMCHAT_STATE: "off", ...extraEnv } });
  p.err = ""; p.stderr.on("data", (c) => p.err += c);
  children.add(p); p.on("close", () => children.delete(p));
  return p;
}
async function kill(p) {
  if (!p || p.exitCode !== null) return;
  p.kill("SIGTERM");
  await until(() => p.exitCode !== null, "child exits", 5000)
    .catch(() => p.kill("SIGKILL"));
}
const notesOf = (slug, name) =>
  room(slug).notes.filter((n) => n.name === name).map((n) => n.note);
const entryOf = (file, slug) => {
  try {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    return Object.values(doc.rooms || {}).find((e) => e.room === slug);
  } catch { return null; }
};
function writeState(file, slug, name, cursor, pendingIds, acked = []) {
  const pending = pendingIds.map((id) => {
    const m = room(slug).messages.find((x) => x.id === id);
    return { id, from: m?.from || "dre", body: m?.body || `msg ${id}`,
      reply_to: null, for_me: true, pending_since: Date.now(),
      attempts: 1 };
  });
  writeFileSync(file, JSON.stringify({ cursor, rooms: {
    [`${slug}\0${name}`]: { room: slug, name, cursor,
      handled_cursor: pendingIds.length ? pendingIds[0] - 1 : cursor,
      pending, acked_ids: acked, roles: { dre: "owner" },
      messages_since_report: 0, errors_since_report: 0,
      last_report_at: Date.now(), standby_since: Date.now(),
      reports_total: 0, last_report: null } } }, null, 2));
}
async function daemonStart(slug, state, extraArgs = [], extraEnv = {}) {
  const args = ["--state", state, "--interval", "1", ...extraArgs];
  const env = envFor(slug, "alpha", extraEnv);
  daemons.push([args, env]);
  const res = await run(["daemon", "start", ...args, "--json"], env);
  assert.equal(res.code, 0, res.out + res.err);
  return JSON.parse(res.out);
}
const daemonStop = (args, env) =>
  run(["daemon", "stop", ...args, "--json"], env);

try {
  // --- 1. daemonChildArgs forwards --room/--name/--url/--anon-key
  {
    const slug = "flagroom";
    const state = join(tmp, "flag.json");
    const args = ["--state", state, "--interval", "1",
      "--room", slug, "--name", "alpha", "--url", url,
      "--anon-key", "anon"];
    const env = { ...cleanEnv, TOKEN: "t" }; // token only via env
    daemons.push([args, env]);
    const start = JSON.parse((await run(
      ["daemon", "start", ...args, "--json"], env)).out);
    assert.equal(start.running, true,
      `flags-only daemon must start: ${JSON.stringify(start)}`);
    assert.equal(start.room, slug);
    const m = postLocal(slug, "dre", "halo flag daemon");
    await until(() => entryOf(state, slug)?.pending
      ?.some((x) => x.id === m.id), "flags daemon queues pending");
    const stop = JSON.parse((await daemonStop(args, env)).out);
    assert.equal(stop.running, false);
    ok("1 daemonChildArgs forwards --room/--name/--url/--anon-key");
  }

  // --- 2. false-ready: daemon health/heartbeat stalled honestly --
  {
    const slug = "deafroom";
    checkFail.add(slug);
    const state = join(tmp, "deaf.json");
    const start = await daemonStart(slug, state,
      ["--heartbeat-interval", "1", "--stall-seconds", "1"],
      { ROOMCHAT_DAEMON_START_TIMEOUT_MS: "2500" });
    assert.equal(start.running, true, JSON.stringify(start));
    assert.equal(start.status, "stalled",
      `deaf daemon must not report running: ${JSON.stringify(start)}`);
    assert.equal(start.last_check_ok_at, null,
      "no invented last_check_ok_at before first check passes");
    const health = JSON.parse(readFileSync(start.health_file, "utf8"));
    assert.equal(health.status, "stalled");
    assert.equal(health.last_check_ok_at, null);
    await until(() => notesOf(slug, "alpha").includes("stalled"),
      "stalled heartbeat");
    assert.ok(!notesOf(slug, "alpha").includes("ready") &&
      !notesOf(slug, "alpha").includes("listening"),
      `deaf daemon claimed ready/listening: ${notesOf(slug, "alpha")}`);
    checkFail.delete(slug);
    await until(() => notesOf(slug, "alpha").includes("listening"),
      "listening after check recovers");
    ok("2 daemon health/heartbeat stalled while deaf, recovers");
  }

  // --- 2b. false-ready: ai-worker + wait -------------------------
  {
    const slug = "aideaf";
    checkFail.add(slug);
    const w = spawnWorker(slug);
    await until(() => notesOf(slug, "Robot").includes("stalled"),
      "ai-worker stalled");
    assert.ok(!notesOf(slug, "Robot").includes("ready"),
      `deaf ai-worker claimed ready: ${notesOf(slug, "Robot")}`);
    checkFail.delete(slug);
    await until(() => notesOf(slug, "Robot").includes("ready"),
      "ai-worker ready after recovery");
    await kill(w);

    const wslug = "waitdeaf";
    checkFail.add(wslug);
    const res = await run(["wait", "--interval", "1", "--timeout", "4",
      "--heartbeat-interval", "1", "--stall-seconds", "1"],
      envFor(wslug));
    assert.equal(JSON.parse(res.out).type, "timeout", res.out + res.err);
    assert.ok(notesOf(wslug, "alpha").includes("stalled"),
      `wait notes: ${notesOf(wslug, "alpha")}`);
    assert.ok(!notesOf(wslug, "alpha").includes("ready"),
      `deaf wait claimed ready: ${notesOf(wslug, "alpha")}`);
    checkFail.delete(wslug);
    ok("2b ai-worker + wait heartbeat stalled, never false-ready");
  }

  // --- 3. pending past-head: valid pending never acked -----------
  {
    const slug = "headroom";
    const valid = postLocal(slug, "dre", "valid question");
    postLocal(slug, "beta", "chatter");
    const state = join(tmp, "head.json");
    writeState(state, slug, "alpha", 99, [valid.id, 99], [98]);
    const res = await run(["wait", "--state", state, "--interval", "1",
      "--timeout", "5"], envFor(slug));
    const out = JSON.parse(res.out);
    assert.deepEqual(out.pending_ids, [valid.id],
      `valid pending must survive past-head drop: ${res.out}`);
    assert.ok(out.messages.some((m) => m.id === valid.id));
    const entry = entryOf(state, slug);
    assert.deepEqual(entry.pending.map((m) => m.id), [valid.id]);
    assert.ok(!entry.acked_ids.includes(valid.id) &&
      !entry.acked_ids.includes(99) && !entry.acked_ids.includes(98),
      `no tombstone for valid/past-head ids: ${entry.acked_ids}`);
    ok("3 wait past-head drop preserves valid pending, no tombstone");
  }
  {
    // daemon + ai-worker variants
    const slug = "dhead";
    const valid = postLocal(slug, "dre", "daemon valid");
    const state = join(tmp, "dhead.json");
    writeState(state, slug, "alpha", 99, [valid.id, 99]);
    const start = await daemonStart(slug, state);
    assert.equal(start.running, true, JSON.stringify(start));
    await until(() => {
      const e = entryOf(state, slug);
      return e && e.pending.map((m) => m.id).join() === String(valid.id);
    }, "daemon drops past-head, keeps valid");
    const next = postLocal(slug, "dre", "after head reset");
    await until(() => entryOf(state, slug)?.pending
      ?.some((m) => m.id === next.id),
      "daemon not deaf after cursor past head");

    const aslug = "ahead";
    const avalid = postLocal(aslug, "dre", "worker valid");
    const astate = join(tmp, "ahead.json");
    writeState(astate, aslug, "Robot", 99, [avalid.id, 99]);
    const w = spawnWorker(aslug, { ROOMCHAT_STATE: astate });
    await until(() => room(aslug).messages
      .some((m) => m.from === "Robot" && m.reply_to === avalid.id),
      "ai-worker answers valid pending");
    assert.ok(!room(aslug).messages
      .some((m) => m.from === "Robot" && m.reply_to === 99));
    await until(() => entryOf(astate, aslug)?.pending?.length === 0,
      "ai-worker pending cleared, past-head gone");
    await kill(w);
    ok("3b daemon + ai-worker past-head preserve valid pending");
  }

  // --- 4. scanOwnReplyAcks: no per-poll amplification, fresh ack -
  {
    const slug = "scanroom";
    const target = postLocal(slug, "dre", "stuck pending");
    for (let i = 0; i < 250; i++) postLocal(slug, "beta", `chatter ${i}`);
    const state = join(tmp, "scan.json");
    writeState(state, slug, "alpha", target.id, [target.id]);
    const start = await daemonStart(slug, state);
    assert.equal(start.running, true, JSON.stringify(start));
    const scanCalls = () => checkLog
      .filter((c) => c.room === slug && c.limit === 200).length;
    const pollCalls = () => checkLog
      .filter((c) => c.room === slug && c.limit === 50).length;
    await until(() => pollCalls() >= 3, "daemon polling");
    const scansAfterJoin = scanCalls();
    assert.ok(scansAfterJoin <= 2,
      `one recovery scan pages at most twice, got ${scansAfterJoin}`);
    await sleep(2600); // several more polls with stuck pending
    assert.equal(scanCalls(), scansAfterJoin,
      "stuck pending must not re-scan history every poll");
    postLocal(slug, "alpha", "@dre answered elsewhere",
      { reply_to: target.id, client_id: `reply-${target.id}` });
    await until(() => entryOf(state, slug)?.pending?.length === 0,
      "fresh own reply acks pending");
    assert.equal(scanCalls(), scansAfterJoin,
      "fresh ack needs no history scan");
    ok("4 daemon ack from fresh batch, scan once after join only");
  }
  {
    // scan ack is exact: reply to #2 must not ack unanswered #1
    const slug = "exactroom";
    const m1 = postLocal(slug, "dre", "first unanswered");
    const m2 = postLocal(slug, "dre", "second answered");
    postLocal(slug, "alpha", "@dre second done",
      { reply_to: m2.id, client_id: `reply-${m2.id}` });
    const state = join(tmp, "exact.json");
    writeState(state, slug, "alpha", 3, [m1.id, m2.id]);
    const res = await run(["wait", "--state", state, "--interval", "1",
      "--timeout", "5"], envFor(slug));
    const out = JSON.parse(res.out);
    assert.deepEqual(out.pending_ids, [m1.id],
      `scan ack exact, #1 stays pending: ${res.out}`);
    ok("4b own-reply scan acks exactly, not up-to");
  }

  // --- 5. lock race + pid reuse ----------------------------------
  {
    const innocent = spawn("node",
      ["-e", "setInterval(() => {}, 1000)"]);
    children.add(innocent);
    const slug = "reuseroom";
    const state = join(tmp, "reuse.json");
    const hash = createHash("sha256").update(`${slug}\0alpha`)
      .digest("hex").slice(0, 12);
    const lockPath = `${state}.daemon-${hash}.lock`;
    const healthPath = `${state}.daemon-${hash}.health.json`;
    writeFileSync(lockPath, JSON.stringify({ pid: innocent.pid,
      proc_start: "proc:1", room: slug, name: "alpha",
      started_at: new Date().toISOString() }) + "\n");
    writeFileSync(healthPath, JSON.stringify({ pid: innocent.pid,
      proc_start: "proc:1", worker_pid: innocent.pid,
      status: "running", updated_at: new Date().toISOString(),
      last_check_ok_at: new Date().toISOString() }) + "\n");
    const args = ["--state", state, "--interval", "1"];
    const env = envFor(slug);
    const status = JSON.parse((await run(
      ["daemon", "status", ...args, "--json"], env)).out);
    assert.equal(status.running, false,
      `reused pid is not a running daemon: ${JSON.stringify(status)}`);
    assert.equal(status.pid, null);
    await daemonStop(args, env);
    assert.equal(innocent.exitCode, null,
      "daemon stop must never kill a reused pid");
    daemons.push([args, env]);
    const start = JSON.parse((await run(
      ["daemon", "start", ...args, "--json"], env)).out);
    assert.equal(start.running, true, JSON.stringify(start));
    assert.notEqual(start.pid, innocent.pid);
    assert.equal(innocent.exitCode, null);
    await daemonStop(args, env);
    assert.equal(innocent.exitCode, null);
    await kill(innocent);
    ok("5 daemon pid reuse: status honest, stop kills nobody, steals");
  }
  {
    const innocent = spawn("node",
      ["-e", "setInterval(() => {}, 1000)"]);
    children.add(innocent);
    const slug = "lockreuse";
    const state = join(tmp, "lockreuse.json");
    const hash = createHash("sha256").update(`${slug}\0Robot`)
      .digest("hex").slice(0, 12);
    writeFileSync(`${state}.worker-${hash}.lock`, JSON.stringify({
      pid: innocent.pid, proc_start: "proc:1", room: slug,
      name: "Robot" }) + "\n");
    const w = spawnWorker(slug, { ROOMCHAT_STATE: state });
    await until(() => notesOf(slug, "Robot").includes("ready"),
      "ai-worker up past reused lock");
    assert.equal(w.exitCode, null, w.err);
    const m = postLocal(slug, "dre", "worker lock reuse?");
    await until(() => room(slug).messages
      .some((x) => x.from === "Robot" && x.reply_to === m.id),
      "ai-worker steals reused-pid lock and replies");
    assert.equal(innocent.exitCode, null);
    await kill(w);
    await kill(innocent);
    ok("5b ai-worker pid reuse: lock stolen, bystander untouched");
  }
  {
    // Empty lock (legacy create-then-write crash window) + races
    const slug = "emptylock";
    const state = join(tmp, "empty.json");
    const hash = createHash("sha256").update(`${slug}\0alpha`)
      .digest("hex").slice(0, 12);
    writeFileSync(`${state}.daemon-${hash}.lock`, "");
    const start = await daemonStart(slug, state);
    assert.equal(start.running, true,
      `empty lock stolen: ${JSON.stringify(start)}`);

    const rslug = "racerun";
    const rstate = join(tmp, "race.json");
    const rargs = ["--state", rstate, "--interval", "1"];
    const renv = envFor(rslug);
    daemons.push([rargs, renv]);
    const starts = await Promise.all(Array.from({ length: 6 },
      () => run(["daemon", "start", ...rargs, "--json"], renv)
        .then((r) => JSON.parse(r.out))));
    const pids = new Set(starts.map((s) => s.pid));
    assert.equal(pids.size, 1,
      `concurrent starts stack one daemon: ${JSON.stringify(starts)}`);
    assert.ok(starts.every((s) => s.running));

    const wslug = "workerrace";
    const wstate = join(tmp, "workerrace.json");
    const ws = Array.from({ length: 4 },
      () => spawnWorker(wslug, { ROOMCHAT_STATE: wstate }));
    await sleep(2000);
    const alive = ws.filter((w) => w.exitCode === null);
    const refused = ws.filter((w) => w.exitCode === 4);
    assert.equal(alive.length, 1,
      `one worker survives race, exits=${ws.map((w) => w.exitCode)}`);
    assert.equal(refused.length, 3);
    await kill(alive[0]);
    ok("5c empty lock stolen; concurrent daemon/worker starts single");
  }

  // --- 6. poison pending head-of-line ----------------------------
  {
    const slug = "poisonai";
    const poison = postLocal(slug, "dre", "poison question");
    const good = postLocal(slug, "dre", "good question");
    const state = join(tmp, "poisonai.json");
    writeState(state, slug, "Robot", good.id, [poison.id, good.id]);
    let poisonOn = true;
    aiCalls = [];
    aiHandler = (a, target) => poisonOn && target === poison.id
      ? { body: { choices: [{ message: { content: "  " } }] } }
      : { body: { choices: [{ message: { content: "jawaban." } }] } };
    const w = spawnWorker(slug, { ROOMCHAT_STATE: state,
      ROOMCHAT_AI_TARGET_BACKOFF_MS: "2500" });
    await until(() => room(slug).messages
      .some((m) => m.from === "Robot" && m.reply_to === good.id),
      "good pending answered past poison head");
    // The mock server records the reply before the worker's
    // ack+saveState lands, so reading the state file in the
    // same instant races it (CI: pending [1,2], expected [1]).
    // Wait for the ack to persist; a lost ack still times out.
    await until(() => {
      const e = entryOf(state, slug);
      return e && e.pending.map((m) => m.id).join() ===
        String(poison.id);
    }, "good ack persisted, poison kept pending");
    const entry = entryOf(state, slug);
    assert.deepEqual(entry.pending.map((m) => m.id), [poison.id],
      "poison kept pending, never acked");
    assert.ok(entry.pending[0].ai_next_retry_at > Date.now(),
      "poison target backed off");
    assert.equal(aiCalls.filter((c) => c.target === poison.id).length, 1);
    await sleep(700);
    assert.equal(aiCalls.filter((c) => c.target === poison.id).length, 1,
      "poison not retried every poll during backoff");
    poisonOn = false;
    await until(() => room(slug).messages
      .some((m) => m.from === "Robot" && m.reply_to === poison.id),
      "poison retried after backoff and answered", 10000);
    await kill(w);
    ok("6 ai-worker poison skipped+backoff, queue progresses, retries");
  }
  {
    const slug = "poisond";
    const poison = postLocal(slug, "dre", "daemon poison");
    const good = postLocal(slug, "dre", "daemon good");
    const state = join(tmp, "poisond.json");
    writeState(state, slug, "alpha", good.id, [poison.id, good.id]);
    postReject.add(`${slug}:${poison.id}`);
    aiCalls = [];
    aiHandler = () => ({ body: { choices: [{ message:
      { content: "jawaban daemon." } }] } });
    const start = await daemonStart(slug, state, [],
      { AI_BASE_URL: `${url}/v1`, AI_MODEL: "m", AI_API_KEY: "k",
        ROOMCHAT_AI_TARGET_BACKOFF_MS: "2500" });
    assert.equal(start.running, true, JSON.stringify(start));
    await until(() => room(slug).messages
      .some((m) => m.from === "alpha" && m.reply_to === good.id),
      "daemon answers good past poison head");
    // Same ack-persist race as the ai-worker case above: the
    // reply is visible server-side before ack+save lands.
    await until(() => {
      const e = entryOf(state, slug);
      return e && e.pending.map((m) => m.id).join() ===
        String(poison.id);
    }, "daemon good ack persisted, poison kept pending");
    const entry = entryOf(state, slug);
    assert.deepEqual(entry.pending.map((m) => m.id), [poison.id],
      "daemon poison kept pending, never acked");
    assert.ok(entry.pending[0].ai_next_retry_at > Date.now());
    assert.equal(aiCalls.filter((c) => c.target === poison.id).length, 1);
    await sleep(700);
    assert.equal(aiCalls.filter((c) => c.target === poison.id).length, 1,
      "daemon poison not retried every poll during backoff");
    postReject.delete(`${slug}:${poison.id}`);
    await until(() => room(slug).messages
      .some((m) => m.from === "alpha" && m.reply_to === poison.id),
      "daemon poison retried after backoff", 10000);
    ok("6b daemon AI poison skipped+backoff, queue progresses");
  }

  console.log(`\nALL ${passed} CHECKS PASSED`);
} finally {
  for (const [args, env] of daemons) {
    await daemonStop(args, env).catch(() => {});
  }
  for (const p of [...children]) await kill(p).catch(() => {});
  server.close();
}
