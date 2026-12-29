// Dead room must stop agents, not loop forever (owner fear: test
// rooms deleted + re-invited repeatedly, standby/poller keeps
// hammering a dead room). Fatal = invalid room/name/token
// (deleted room, revoked/rotated token) or closed room: wait /
// listen / check exit 3 with type "dead" exactly once; transient
// errors still retry. Run: node tests/roomchat-dead.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);

// state: alive -> dead (deleted/revoked) or closed, flipped mid-run.
let state = "alive";
let requests = 0;
const server = createServer((req, res) => {
  let raw = ""; req.on("data", (c) => raw += c);
  req.on("end", () => {
    requests += 1;
    const fn = req.url.split("/").pop();
    const a = JSON.parse(raw || "{}");
    const send = (code, out) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    };
    if (state === "dead") {
      return send(400, { message: "roomchat: invalid room, name, or token" });
    }
    const closed = state === "closed";
    if (fn === "roomchat_join") return send(200, {
      room: "r", title: "", name: a.p_name, role: "agent",
      mode: "parallel", turn: null, designated: null, closed,
      last_message_id: 0,
    });
    if (fn === "roomchat_heartbeat") return send(200, { ok: true });
    if (fn === "roomchat_check") return send(200, {
      mode: "parallel", closed, messages: [],
    });
    if (fn === "roomchat_room_info") return send(200, {
      mode: "parallel", turn: null, designated: null, closed,
      members: [], last_message_id: 0,
    });
    return send(400, { message: `unknown rpc ${fn}` });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(args, killAfterMs = 9000) {
  return new Promise((resolve) => {
    const p = spawn("node", [cli, ...args], {
      env: { ...process.env, SUPABASE_URL: url, ANON_KEY: "anon",
        ROOM: "r", NAME: "alpha", TOKEN: "t" },
    });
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
const waitForever = ["wait", "--after", "0", "--interval", "1",
  "--timeout", "0", "--heartbeat-interval", "1"];

// 1. Room deleted mid-wait: exit 3, type dead, requests stop.
state = "alive"; requests = 0;
const w1 = run(waitForever);
await sleep(1500);
state = "dead";
const r1 = await w1;
assert.equal(r1.killed, false, "wait kept looping on deleted room");
assert.equal(r1.code, 3, r1.out + r1.err);
assert.equal(JSON.parse(r1.out).type, "dead");
const afterExit = requests;
await sleep(2500);
assert.equal(requests, afterExit, "requests continued after dead exit");
ok("wait: room deleted mid-standby -> exit 3 dead, polling stops");

// 2. Room closed mid-wait: same total stop (no history polling).
state = "alive";
const w2 = run(waitForever);
await sleep(1500);
state = "closed";
const r2 = await w2;
assert.equal(r2.killed, false, "wait kept looping on closed room");
assert.equal(r2.code, 3, r2.out + r2.err);
assert.equal(JSON.parse(r2.out).type, "dead");
ok("wait: room closed mid-standby -> exit 3 dead");

// 3. Invalid token from the start: join must not retry forever.
state = "dead";
const r3 = await run(waitForever, 6000);
assert.equal(r3.killed, false, "wait retried invalid token forever");
assert.equal(r3.code, 3, r3.out + r3.err);
assert.equal(JSON.parse(r3.out).type, "dead");
ok("wait: invalid token at join -> exit 3 dead, no retry loop");

// 4. Scheduled check on dead/closed room: exit 3 dead so the
//    agent deletes its fallback task instead of polling forever.
state = "dead";
const r4 = await run(["check", "--after", "0", "--json"], 6000);
assert.equal(r4.code, 3, r4.out + r4.err);
assert.equal(JSON.parse(r4.out).type, "dead");
state = "closed";
const r5 = await run(["check", "--after", "0", "--json"], 6000);
assert.equal(r5.code, 3, r5.out + r5.err);
assert.equal(JSON.parse(r5.out).type, "dead");
ok("check: dead/closed room -> exit 3 dead (delete fallback task)");

// 5. listen on deleted room exits too (legacy loop, same rule).
state = "alive";
const w6 = run(["listen", "--after", "0", "--interval", "1",
  "--heartbeat-interval", "1"]);
await sleep(1500);
state = "dead";
const r6 = await w6;
assert.equal(r6.killed, false, "listen kept looping on deleted room");
assert.equal(r6.code, 3, r6.out + r6.err);
assert.ok(r6.out.includes('"type":"dead"') || r6.out.includes('"type": "dead"'), r6.out);
ok("listen: room deleted mid-loop -> exit 3 dead");

server.close();
console.log(`roomchat-dead: ${passed}/5 PASS`);
