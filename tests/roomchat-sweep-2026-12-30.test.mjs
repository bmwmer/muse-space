// Roomchat sweep 2026-12-30 (worker B): audit critical/high fixes.
// Behavioural mock-RPC tests for the CLI / ai-worker, contract
// asserts for Android/desktop/schema where no device/DB is here.
// Run: node tests/roomchat-sweep-2026-12-30.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "roomchat/agent/roomchat.mjs");
const worker = join(root, "roomchat/agent/ai-worker.mjs");
let passed = 0;
const ok = (l) => console.log(`PASS ${++passed} ${l}`);

const rpcCalls = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const fn = req.url.split("/").at(-1);
    let a = {};
    try { a = JSON.parse(body || "{}"); } catch { /* keep {} */ }
    rpcCalls.push({ fn, a });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      id: rpcCalls.length, room: a.p_room || "r",
      dm_to: a.p_to || null, duplicate: false,
    }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;
const envFor = (extra = {}) => ({
  ...process.env, SUPABASE_URL: url, ANON_KEY: "anon",
  ROOM: "sweep", NAME: "Alpha", TOKEN: "tok-alpha",
  ROOMCHAT_INVITE_FILE: "", ...extra,
});
function run(file, args, env) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [file, ...args],
      { env, cwd: root });
    let out = "", err = "";
    p.stdout.on("data", (c) => { out += c; });
    p.stderr.on("data", (c) => { err += c; });
    const kill = setTimeout(() => p.kill("SIGKILL"), 15000);
    p.on("close", (code) => { clearTimeout(kill); resolve({ code, out, err }); });
  });
}
const threadUrl = "https://muse.ai/thread/abcDEF123-xyz789";
const shareArgs = ["share-sidechat", "--account", "Alpha",
  "--url", threadUrl, "--label", "report.pdf (52 MB)"];

// 1. share-sidechat --to is DM intent: must DM, never post public.
rpcCalls.length = 0;
let r = await run(cli, [...shareArgs, "--to", "Beta"], envFor());
assert.equal(r.code, 0, r.out + r.err);
assert.equal(rpcCalls.filter((c) => c.fn === "roomchat_post").length, 0,
  "share-sidechat --to must not post to the public room");
assert.equal(rpcCalls.filter((c) => c.fn === "roomchat_dm_post")
  .at(-1)?.a.p_to, "Beta");
ok("share-sidechat --to DMs instead of leaking public");

// 1b. --to/--dm conflict (different targets) refuses, posts
// nothing — share-sidechat and post/dm alike. Same target twice
// is unambiguous and still works.
for (const args of [
  [...shareArgs, "--to", "Beta", "--dm", "Gamma"],
  ["post", "halo", "--to", "Beta", "--dm", "Gamma"],
  ["dm", "--to", "Beta", "--dm", "Gamma", "--body", "halo"],
  [...shareArgs, "--to", "  "],
  [...shareArgs, "--dm", "Beta", "--to", ""],
]) {
  rpcCalls.length = 0;
  r = await run(cli, args, envFor());
  assert.notEqual(r.code, 0, `conflict must fail: ${args.join(" ")}`);
  assert.equal(rpcCalls.length, 0,
    `conflict posts nothing: ${args.join(" ")}`);
}
rpcCalls.length = 0;
r = await run(cli, [...shareArgs, "--to", "Beta", "--dm", "Beta"],
  envFor());
assert.equal(r.code, 0, r.out + r.err);
assert.equal(rpcCalls.filter((c) => c.fn === "roomchat_dm_post")
  .at(-1)?.a.p_to, "Beta");
ok("--to/--dm conflict refused everywhere; same target ok");

// 2. ai-worker: member token must not ride plain http to a
// non-loopback Supabase URL (invite url), and the AI API key /
// extra headers must not ride plain http to a non-loopback AI
// endpoint. No-key LAN endpoint stays allowed (documented), it
// just cannot carry a key.
const inviteFor = (u) => "musedeck://room?url=" +
  `${encodeURIComponent(u)}&anon=anon&room=sweep&name=Robot&token=tok`;
r = await run(worker, ["--once"], {
  ...process.env, ROOM_INVITE: inviteFor("http://203.0.113.9:54321"),
  AI_BASE_URL: `${url}/v1`, AI_MODEL: "m", ROOMCHAT_STATE: "off",
});
assert.equal(r.code, 2, r.out + r.err);
assert.match(r.err, /http/i);
assert.doesNotMatch(r.err, /tok\b.*203|203.*tok/,
  "error must not echo the token");
r = await run(worker, ["--once"], {
  ...process.env, ROOM_INVITE: inviteFor(url),
  AI_BASE_URL: "http://203.0.113.9:8080/v1", AI_MODEL: "m",
  AI_API_KEY: "sk-secret", ROOMCHAT_STATE: "off",
});
assert.equal(r.code, 2, r.out + r.err);
assert.match(r.err, /AI_API_KEY|http/i);
assert.doesNotMatch(r.err, /sk-secret/);
r = await run(worker, ["--once"], {
  ...process.env, ROOM_INVITE: inviteFor(url),
  AI_BASE_URL: "http://203.0.113.9:8080/v1", AI_MODEL: "m",
  AI_EXTRA_HEADERS: JSON.stringify({ "X-Api-Key": "hdr-secret" }),
  ROOMCHAT_STATE: "off",
});
assert.equal(r.code, 2, r.out + r.err);
assert.doesNotMatch(r.err, /hdr-secret/);
ok("ai-worker refuses token/key over http non-loopback");

server.close();
console.log(`roomchat-sweep-2026-12-30: ${passed} ok`);
