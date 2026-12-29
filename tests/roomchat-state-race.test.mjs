// Multi-room / multi-process state race E2E (mock Supabase RPC):
// many `wait` processes for DIFFERENT rooms share ONE --state file
// and finish at the same moment; no room's cursor entry may be lost
// or regress, the file must always parse, and a same-room pair must
// not clobber each other. Same for ai-worker ROOMCHAT_STATE shared
// across rooms. Run: node tests/roomchat-state-race.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, readdirSync,
  unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
const worker = join(root, "roomchat/agent/ai-worker.mjs");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const tmp = mkdtempSync(join(tmpdir(), "rc-race-"));

const rooms = new Map();
function room(slug) {
  if (!rooms.has(slug)) rooms.set(slug, { slug, messages: [], nextId: 1, notes: [] });
  return rooms.get(slug);
}
function postLocal(slug, from, body) {
  const r = room(slug);
  const m = { id: r.nextId++, from, body, reply_to: null, reply_to_from: null };
  r.messages.push(m); return m;
}
const server = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", () => {
    const a = JSON.parse(raw || "{}");
    const send = (out) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    };
    if (req.url.endsWith("/chat/completions")) {
      return send({ choices: [{ message: { content: "siap." } }] });
    }
    const fn = req.url.split("/").pop();
    const r = room(a.p_room || "?");
    if (fn === "roomchat_join") return send({ room: r.slug, title: "",
      name: a.p_name, role: "agent", mode: "parallel", turn: null,
      designated: null, closed: false, last_message_id: r.nextId - 1 });
    if (fn === "roomchat_heartbeat") { r.notes.push(a.p_note); return send({ ok: true }); }
    if (fn === "roomchat_check") return send({ mode: "parallel", closed: false,
      messages: r.messages.filter((m) => m.id > a.p_after_id) });
    if (fn === "roomchat_room_info") return send({ mode: "parallel",
      turn: null, designated: null, closed: false,
      members: [{ name: "dre", role: "owner" }, { name: a.p_name, role: "agent" }],
      last_message_id: r.nextId - 1 });
    if (fn === "roomchat_post") {
      const dup = r.messages.find((m) => m.client_id === a.p_client_id);
      if (dup) return send(dup);
      const m = postLocal(r.slug, a.p_name, a.p_body);
      m.client_id = a.p_client_id; m.reply_to = a.p_reply_to;
      return send(m);
    }
    res.writeHead(400); res.end("{}");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;

function run(bin, args, env) {
  return new Promise((resolve) => {
    const p = spawn("node", [bin, ...args], { env: { ...process.env, ...env } });
    let out = "", err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 30000);
    p.stdout.on("data", (c) => out += c);
    p.stderr.on("data", (c) => err += c);
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out: out.trim(), err }); });
  });
}
const bigReport = { ROOMCHAT_REPORT_EVERY_MESSAGES: "1000",
  ROOMCHAT_REPORT_EVERY_SECONDS: "3600" };
const envFor = (slug) => ({ SUPABASE_URL: url, ANON_KEY: "anon",
  ROOM: slug, NAME: "alpha", TOKEN: "t", ...bigReport });

// --- (1) N rooms, one shared state file, all finishing together ---
const N = 12, ROUNDS = 4;
const shared = join(tmp, "shared.json");
const slugs = Array.from({ length: N }, (_, i) => `race-${i}`);
for (let round = 1; round <= ROUNDS; round++) {
  for (const s of slugs) postLocal(s, "dre", `pesan ${round} untuk ${s}`);
  const results = await Promise.all(slugs.map((s) => run(cli,
    ["wait", "--after", String(round - 1), "--interval", "1",
     "--timeout", "20", "--state", shared],
    envFor(s))));
  for (const [i, r] of results.entries()) {
    assert.equal(r.code, 0, `${slugs[i]} round ${round}: ${r.out} ${r.err}`);
    const ev = JSON.parse(r.out);
    assert.equal(ev.messages.at(-1)?.body, `pesan ${round} untuk ${slugs[i]}`,
      `${slugs[i]} round ${round} lost its message: ${r.out}`);
    assert.equal(ev.cursor, round, `${slugs[i]} cursor round ${round}`);
  }
  const doc = JSON.parse(readFileSync(shared, "utf8")); // must parse
  const entries = Object.values(doc.rooms || {});
  assert.equal(entries.length, N,
    `round ${round}: ${entries.length}/${N} room entries survived concurrent saves`);
  for (const s of slugs) {
    const e = entries.find((x) => x.room === s);
    assert.ok(e, `round ${round}: entry for ${s} was clobbered`);
    assert.equal(e.cursor, round, `round ${round}: ${s} cursor regressed/lost`);
  }
  // Handled agents ack concurrently too: ack saves must not
  // clobber other rooms or resurrect acked pending.
  const acks = await Promise.all(slugs.map((s) => run(cli,
    ["ack", "--state", shared, "--json"], envFor(s))));
  for (const [i, r] of acks.entries()) {
    assert.equal(r.code, 0, `${slugs[i]} ack round ${round}: ${r.out} ${r.err}`);
    assert.deepEqual(JSON.parse(r.out).pending_ids, [],
      `${slugs[i]} ack round ${round} left pending`);
  }
}
// Resume round: no --after, cursor must come from the shared state
// file alone — a clobbered/regressed entry replays or loses here.
for (const s of slugs) postLocal(s, "dre", `resume untuk ${s}`);
const resumed = await Promise.all(slugs.map((s) => run(cli,
  ["wait", "--interval", "1", "--timeout", "20", "--state", shared],
  envFor(s))));
for (const [i, r] of resumed.entries()) {
  assert.equal(r.code, 0, `${slugs[i]} resume: ${r.out} ${r.err}`);
  assert.deepEqual(JSON.parse(r.out).messages.map((m) => m.body),
    [`resume untuk ${slugs[i]}`],
    `${slugs[i]} resume from shared state lost/replayed messages`);
}
assert.ok(!existsSync(`${shared}.lock`), "lock file left behind");
ok(`(1) ${N} rooms x ${ROUNDS} rounds concurrent wait, shared state: no entry lost, no cursor regress, JSON always parses`);

// --- (2) same room, two processes at once -------------------------
const same = join(tmp, "same.json");
postLocal("duo", "dre", "satu untuk berdua");
const duo = await Promise.all([0, 1].map(() => run(cli,
  ["wait", "--after", "0", "--interval", "1", "--timeout", "20",
   "--state", same], envFor("duo"))));
for (const r of duo) {
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(JSON.parse(r.out).messages.at(-1)?.body, "satu untuk berdua",
    "a same-room process lost the message");
}
const duoDoc = JSON.parse(readFileSync(same, "utf8"));
const duoEntry = Object.values(duoDoc.rooms || {}).find((x) => x.room === "duo");
assert.equal(duoEntry?.cursor, 1, "same-room concurrent saves regressed cursor");
ok("(2) same room, two concurrent waits: both deliver, cursor intact");

// --- (3) ai-worker: two rooms share one ROOMCHAT_STATE ------------
const aiState = join(tmp, "ai-shared.json");
const aiSlugs = ["ai-a", "ai-b", "ai-c", "ai-d"];
for (const s of aiSlugs) postLocal(s, "dre", `@Robot halo ${s}`);
const aiEnv = (s) => ({
  ROOM_INVITE: `musedeck://room?room=${s}&name=Robot&token=t` +
    `&url=${encodeURIComponent(url)}&anon=anon`,
  ROOMCHAT_STATE: aiState,
  AI_BASE_URL: `${url}/v1`, AI_MODEL: "m", AI_API_KEY: "k",
});
const aiResults = await Promise.all(aiSlugs.map((s) => run(worker, ["--once"], aiEnv(s))));
for (const [i, r] of aiResults.entries()) {
  assert.equal(r.code, 0, `${aiSlugs[i]}: ${r.out} ${r.err}`);
  assert.ok(room(aiSlugs[i]).messages.some((m) => m.from === "Robot"),
    `${aiSlugs[i]} worker never replied`);
}
const aiDoc = JSON.parse(readFileSync(aiState, "utf8"));
const aiEntries = Object.values(aiDoc.rooms || {});
assert.equal(aiEntries.length, aiSlugs.length,
  `ai-worker shared state kept ${aiEntries.length}/${aiSlugs.length} rooms`);
for (const s of aiSlugs) {
  const e = aiEntries.find((x) => x.room === s);
  assert.ok(e && e.cursor >= 1, `ai-worker entry for ${s} clobbered: ${JSON.stringify(aiDoc)}`);
}
// Second pass per room must resume from ITS cursor: no re-reply.
const repliesBefore = aiSlugs.map((s) =>
  room(s).messages.filter((m) => m.from === "Robot").length);
await Promise.all(aiSlugs.map((s) => run(worker, ["--once"], aiEnv(s))));
assert.deepEqual(aiSlugs.map((s) =>
  room(s).messages.filter((m) => m.from === "Robot").length), repliesBefore,
  "ai-worker second pass re-replied (cursor lost / wrong room)");
assert.ok(!existsSync(`${aiState}.lock`), "ai-worker lock file left behind");
ok("(3) ai-worker: rooms sharing ROOMCHAT_STATE keep per-room cursor, no re-reply");

// --- (4) stale lock stolen, fresh lock respected, corrupt set aside
const lockState = join(tmp, "lock.json");
postLocal("lockroom", "dre", "lewat lock basi");
writeFileSync(`${lockState}.lock`, "999999 crashed-holder");
const old = new Date(Date.now() - 60_000);
utimesSync(`${lockState}.lock`, old, old);
const stale = await run(cli,
  ["wait", "--after", "0", "--interval", "1", "--timeout", "20",
   "--state", lockState], envFor("lockroom"));
assert.equal(stale.code, 0, stale.out + stale.err);
assert.equal(JSON.parse(stale.out).messages.at(-1)?.body, "lewat lock basi");
assert.ok(!existsSync(`${lockState}.lock`), "stolen lock not released");
assert.equal(Object.values(JSON.parse(readFileSync(lockState, "utf8")).rooms)
  .find((x) => x.room === "lockroom")?.cursor, 1,
  "save after stealing a stale lock did not persist");
// Fresh lock held by someone else: message still delivered, save
// skipped (never clobber), the other holder's lock left untouched.
postLocal("lockroom", "dre", "lock segar dipegang");
writeFileSync(`${lockState}.lock`, "424242 live-holder");
const held = await run(cli,
  ["wait", "--interval", "1", "--timeout", "20", "--state", lockState],
  { ...envFor("lockroom"), ROOMCHAT_STATE_LOCK_TIMEOUT_MS: "300" });
assert.equal(held.code, 0, held.out + held.err);
assert.equal(JSON.parse(held.out).messages.at(-1)?.body, "lock segar dipegang",
  "held lock must not lose the message");
assert.equal(readFileSync(`${lockState}.lock`, "utf8"), "424242 live-holder",
  "fresh lock was stolen or deleted");
unlinkSync(`${lockState}.lock`);
// Corrupt state file: set aside with a warning, wait still works and
// writes a fresh parseable doc instead of clobbering in silence.
const corruptState = join(tmp, "corrupt.json");
writeFileSync(corruptState, "{ini bukan json");
postLocal("corruptroom", "dre", "state korup");
const corrupt = await run(cli,
  ["wait", "--after", "0", "--interval", "1", "--timeout", "20",
   "--state", corruptState], envFor("corruptroom"));
assert.equal(corrupt.code, 0, corrupt.out + corrupt.err);
assert.equal(JSON.parse(corrupt.out).messages.at(-1)?.body, "state korup");
assert.ok(readdirSync(tmp).some((f) => f.startsWith("corrupt.json.corrupt-")),
  "corrupt state file was not set aside");
assert.ok(JSON.parse(readFileSync(corruptState, "utf8")).rooms,
  "fresh state doc after corruption must parse with rooms");
ok("(4) stale lock stolen, fresh lock respected (deliver, skip save), corrupt state set aside");

server.close();
console.log(`\nALL ${passed} CHECKS PASSED`);
