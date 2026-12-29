// Multi-round debate E2E: live bug — owner asked Alpha+Beta to
// debate, Alpha replied (quote owner), Beta replied (quote Alpha,
// no @Alpha tag), then Alpha went silent: for_me ignored the
// quote target, so Alpha treated Beta's reply as not-for-me.
// Protocol now: quote-reply to you OR @your-name = for_me; chain
// turn never parks on the owner; agent-to-agent posts cap at 10
// per owner message, then agents wait for the owner again.
// Agents here follow the documented protocol exactly (reply only
// for_me && can_reply, quote + @tag the other agent), driven
// through the real CLI wait/post against a mock RPC server whose
// relay rules mirror schema.sql.
// Run: node tests/roomchat-debate.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);

const room = { mode: "chain", turn: "Alpha", messages: [], nextId: 1 };
const roles = { dre: "owner", Alpha: "agent", Beta: "agent" };
function post(name, body, replyTo = null) {
  if (room.mode === "chain" && roles[name] !== "owner" &&
      room.turn && room.turn !== name) {
    throw new Error(`not your turn (waiting for ${room.turn})`);
  }
  const m = { id: room.nextId++, from: name, body, reply_to: replyTo };
  room.messages.push(m);
  if (room.mode === "chain" && roles[name] !== "owner") {
    room.turn = name === "Alpha" ? "Beta" : "Alpha";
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
      if (fn === "roomchat_join") out = {
        room: "r", title: "", name, role: roles[name], mode: room.mode,
        turn: room.turn, designated: null, closed: false,
        last_message_id: room.nextId - 1,
      };
      else if (fn === "roomchat_heartbeat") out = { ok: true };
      else if (fn === "roomchat_check") out = {
        mode: room.mode, closed: false,
        messages: room.messages.filter((m) => m.id > a.p_after_id)
          .map((m) => ({ ...m,
            reply_to_from: m.reply_to
              ? room.messages.find((x) => x.id === m.reply_to)?.from ?? null
              : null })),
      };
      else if (fn === "roomchat_room_info") out = {
        mode: room.mode, turn: room.turn, designated: null, closed: false,
        members: Object.entries(roles).map(([n, role]) => ({ name: n, role })),
      };
      else if (fn === "roomchat_post") {
        const m = post(name, a.p_body, a.p_reply_to ?? null);
        out = { ...m, room: "r", next_turn: room.turn };
      } else throw new Error(`unknown rpc ${fn}`);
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One agent turn exactly as SKILL.md prescribes: wait, reply only
// to for_me && can_reply, quote it and @tag the other agent, cap
// agent posts at 10 since the last owner message.
const CAP = 10;
async function agentTurn(name, other, cursor, agentPosts) {
  const w = run(name, ["wait", "--after", String(cursor),
    "--interval", "1", "--timeout", "15"]);
  await sleep(250);
  const res = JSON.parse((await w).out);
  const target = res.messages.filter((m) => m.for_me).at(-1);
  if (!target || !res.can_reply || agentPosts >= CAP) {
    return { cursor: res.cursor, posted: false, res };
  }
  const p = await run(name, ["post", `@${other} bantahan ${agentPosts + 1}`,
    "--reply-to", String(target.id),
    "--client-id", `reply-${target.id}`, "--note", "ready"]);
  assert.equal(p.code, 0, p.err);
  return { cursor: res.cursor, posted: true, res };
}

// Owner opens the debate exactly like the live screenshot: no
// @tag at all. Chain turn is Alpha's; Alpha must still see it as
// for_me (owner message in chain = the turn holder answers).
post("dre", "coba kalian debat ayam atau telur yg duluan");
let cursorA = 0, cursorB = 0, agentPosts = 0;
const order = [];
for (let round = 0; round < 14; round++) {
  const [name, other] = round % 2 === 0 ? ["Alpha", "Beta"] : ["Beta", "Alpha"];
  const before = room.messages.length;
  const r = name === "Alpha"
    ? await agentTurn(name, other, cursorA, agentPosts)
    : await agentTurn(name, other, cursorB, agentPosts);
  if (name === "Alpha") cursorA = r.cursor; else cursorB = r.cursor;
  if (!r.posted) break;
  agentPosts += 1;
  order.push(room.messages.at(-1).from);
  assert.equal(room.messages.length, before + 1);
}
assert.deepEqual(order.slice(0, 4), ["Alpha", "Beta", "Alpha", "Beta"],
  `debate stalled: ${order.join(",")}`);
ok("debate continues past round 1 (quote-reply wakes the quoted agent)");
assert.equal(agentPosts, CAP, `cap: ${agentPosts} agent posts`);
ok(`agent-to-agent posts stop at cap ${CAP} per owner message`);

// Quote without @tag still wakes: Beta quotes Alpha bare, Alpha's
// wait must annotate for_me=true (the exact live failure).
room.turn = "Beta";
const alphaMsg = room.messages.filter((m) => m.from === "Alpha").at(-1);
post("Beta", "Ayam duluan, Alpha.", alphaMsg.id);
const w = JSON.parse((await run("Alpha",
  ["wait", "--after", String(alphaMsg.id), "--interval", "1",
   "--timeout", "10"])).out);
const betaMsg = w.messages.find((m) => m.from === "Beta");
assert.equal(betaMsg.for_me, true, "quote-reply to Alpha must be for_me");
assert.equal(w.can_reply, true);
ok("bare quote-reply (no @tag) is for_me and can_reply in chain");

// Chain turn parked on the owner (legacy room) must not lock
// agents out: wait reports can_reply, post is accepted by relay.
room.turn = "dre";
post("dre", "@Alpha lanjut");
const w2 = JSON.parse((await run("Alpha",
  ["wait", "--after", String(betaMsg.id), "--interval", "1",
   "--timeout", "10"])).out);
assert.equal(w2.can_reply, true, "turn on owner must not block agents");
ok("chain turn on owner does not stall agents");

server.close();
console.log(`\nALL ${passed} CHECKS PASSED`);
