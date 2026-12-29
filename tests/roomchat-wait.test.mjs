// Roomchat foreground wait protocol E2E (mock Supabase RPC server).
// Live bug: alpha+beta "listening" in background, owner posted,
// nobody replied — background stdout never wakes an agent's turn.
// `wait` blocks foreground and returns the message as the command
// result; this simulates agents turn-by-turn: wait -> post -> wait.
// Run: node tests/roomchat-wait.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);

// Minimal room state machine mirroring schema.sql relay rules:
// owner moderator always posts (chain turn untouched); chain
// round-robin alpha->beta; parallel anyone.
let failJoin=0;
const room = {
  mode: "chain", turn: "alpha", designated: null, closed: false,
  messages: [], nextId: 1, notes: {},
};
const roles = { dre: "owner", alpha: "agent", beta: "agent" };
function post(name, body) {
  if (room.mode === "chain" && name !== "dre" && room.turn !== name) {
    throw new Error("not your turn");
  }
  const m = { id: room.nextId++, from: name, body };
  room.messages.push(m);
  if (room.mode === "chain" && name !== "dre") {
    room.turn = name === "alpha" ? "beta" : "alpha";
  }
  return m;
}
const server = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", () => {
    const fn = req.url.split("/").pop();
    const a = JSON.parse(raw || "{}");
    const name = a.p_name;
    let out;
    try {
      if (fn === "roomchat_join" && failJoin-->0) throw new Error("boom");
      else if (fn === "roomchat_join") out = {
        room: "r", title: "", name, role: roles[name], mode: room.mode,
        turn: room.turn, designated: room.designated, closed: false,
        last_message_id: room.nextId - 1,
      };
      else if (fn === "roomchat_heartbeat") {
        room.notes[name] = a.p_note; out = { ok: true };
      } else if (fn === "roomchat_check") out = {
        mode: room.mode, closed: false,
        messages: room.messages.filter((m) => m.id > a.p_after_id),
      };
      else if (fn === "roomchat_room_info") out = {
        mode: room.mode, turn: room.turn, designated: room.designated,
        closed: false, members: [],
      };
      else if (fn === "roomchat_post") out = post(name, a.p_body);
      else throw new Error(`unknown rpc ${fn}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: e.message }));
    }
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;

function run(name, args) {
  return new Promise((resolve, reject) => {
    const p = spawn("node", [cli, ...args], {
      env: { ...process.env, SUPABASE_URL: url, ANON_KEY: "anon",
        ROOM: "r", NAME: name, TOKEN: "t" },
    });
    let out = "", err = "";
    p.stdout.on("data", (c) => out += c);
    p.stderr.on("data", (c) => err += c);
    p.on("error", reject);
    p.on("close", (code) => resolve({ code, out: out.trim(), err }));
  });
}
const waitArgs = (after) =>
  ["wait", "--after", String(after), "--interval", "1", "--timeout", "20"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- chain: owner posts while alpha blocks in wait; alpha's wait
// must EXIT with the message in-turn, can_reply true, note ready.
const alphaWait = run("alpha", waitArgs(0));
await sleep(600);
assert.equal(room.notes.alpha, "ready");
post("dre", "halo kawan2");
const a1 = await alphaWait;
assert.equal(a1.code, 0, a1.err);
const a1j = JSON.parse(a1.out);
assert.equal(a1j.type, "message");
assert.equal(a1j.messages[0].body, "halo kawan2");
assert.equal(a1j.can_reply, true);
ok("chain: wait exits in-turn with owner message, can_reply, note=ready");

// Alpha replies (its turn), then waits again; beta's wait returns
// alpha's reply but can_reply only after turn passes to beta.
const betaWait = run("beta", waitArgs(1));
for (let i = 0; i < 50 && room.notes.beta !== "ready"; i++) await sleep(100);
assert.equal(room.notes.beta, "ready");
const alphaPost = await run("alpha", ["post", "halo dre, alpha di sini"]);
assert.equal(alphaPost.code, 0, alphaPost.err);
const b1 = JSON.parse((await betaWait).out);
assert.equal(b1.messages.at(-1).from, "alpha");
assert.equal(b1.can_reply, true); // turn passed alpha -> beta
const betaPost = await run("beta", ["post", "beta hadir"]);
assert.equal(betaPost.code, 0, betaPost.err);
ok("chain: alpha post -> beta wait wakes can_reply -> beta posts");

// Alpha waiting again sees beta's reply; own posts never wake wait.
const a2 = JSON.parse((await run("alpha", waitArgs(2))).out);
assert.deepEqual(a2.messages.map((m) => m.from), ["beta"]);
ok("chain: cursor skips own post, next wait gets beta reply");

// --- parallel: both agents wait, owner post wakes both, both reply.
room.mode = "parallel";
const cursor = room.nextId - 1;
const aw = run("alpha", waitArgs(cursor));
const bw = run("beta", waitArgs(cursor));
await sleep(500);
post("dre", "siapa online?");
const [aj, bj] = await Promise.all([aw, bw])
  .then((rs) => rs.map((r) => JSON.parse(r.out)));
assert.equal(aj.can_reply, true); assert.equal(bj.can_reply, true);
assert.equal((await run("alpha", ["post", "alpha online"])).code, 0);
assert.equal((await run("beta", ["post", "beta online"])).code, 0);
ok("parallel: one owner post wakes both waits, both reply");

// Timeout is a clean result, not a hang or crash.
const t = await run("alpha",
  ["wait", "--after", String(room.nextId - 1), "--interval", "1",
   "--timeout", "5"]);
assert.equal(t.code, 0);
assert.equal(JSON.parse(t.out).type, "timeout");
ok("timeout returns type=timeout exit 0 (agent waits again)");

room.mode="parallel";
// Kill mid-wait, restart with persisted state: message not lost.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
const stateFile = join(mkdtempSync(join(tmpdir(),"rc-")),"cursor.json");
const cur = room.nextId - 1;
const doomed = spawn("node",[cli,"wait","--after",String(cur),"--interval","1","--timeout","0","--state",stateFile],
 {env:{...process.env,SUPABASE_URL:url,ANON_KEY:"anon",ROOM:"r",NAME:"beta",TOKEN:"t"}});
await sleep(700); const dead=new Promise(r=>doomed.on("close",r)); doomed.kill("SIGKILL"); await dead;
post("dre","beta bangun");
const revived = JSON.parse((await run("beta",["wait","--interval","1","--timeout","10","--state",stateFile])).out);
assert.equal(revived.messages.at(-1).body,"beta bangun");
assert.equal(JSON.parse(readFileSync(stateFile,"utf8")).cursor, revived.cursor);
ok("killed wait restarts from state file, message delivered, cursor persisted");

// Transient join failure must not kill wait (Beta offline bug).
failJoin = 2;
const jw = run("beta",["wait","--after",String(room.nextId-1),"--interval","1","--timeout","15"]);
await sleep(2500); post("dre","masih hidup?");
assert.equal(JSON.parse((await jw).out).messages.at(-1).body,"masih hidup?");
ok("wait survives transient join failures");

server.close();
console.log(`\nALL ${passed} CHECKS PASSED`);
