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
      members: [], messages: [], mode: "parallel",
      closed: false, title: "Sweep", role: "owner",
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
assert.match(r.err, /http|invite/i);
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

// 6. Invite URL strictness: exact musedeck://room host, no
// fragment, no duplicate/unknown params, sane field shapes, no
// secret key as anon, server url https-or-loopback with no
// userinfo/query/fragment. A loose link must fail before any
// RPC, on CLI and ai-worker alike (desktop/Android twins are
// contract-asserted below; RoomchatTest covers the Kotlin unit).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const tmp = mkdtempSync(join(tmpdir(), "room-sweep-"));
const goodInvite = "musedeck://room?room=sweep&name=Alpha&token=tok" +
  `&url=${encodeURIComponent(url)}&anon=anon&mode=both`;
const badInvites = [
  goodInvite.replace("musedeck://room", "musedeck://evil"),
  goodInvite.replace("musedeck://room", "https://room"),
  `${goodInvite}#frag`,
  `${goodInvite}&room=other`,
  `${goodInvite}&token=second`,
  `${goodInvite}&admin=1`,
  goodInvite.replace("room=sweep", "room=SWEEP!"),
  goodInvite.replace("name=Alpha", "name=Al%20pha"),
  goodInvite.replace("mode=both", "mode=turbo"),
  goodInvite.replace("anon=anon", "anon=sb_secret_xyz"),
  goodInvite.replace(encodeURIComponent(url),
    encodeURIComponent("https://user:pass@abcd.supabase.co")),
  goodInvite.replace(encodeURIComponent(url),
    encodeURIComponent("https://abcd.supabase.co/?x=1")),
  goodInvite.replace(encodeURIComponent(url),
    encodeURIComponent("http://203.0.113.9:54321")),
  "musedeck://room@evil.example?room=sweep&name=Alpha&token=tok" +
    `&url=${encodeURIComponent(url)}&anon=anon`,
];
for (const [i, link] of badInvites.entries()) {
  const f = join(tmp, `invite-${i}.txt`);
  writeFileSync(f, `setup: ${link}\n`);
  rpcCalls.length = 0;
  r = await run(cli, ["info"], envFor({ ROOMCHAT_INVITE_FILE: f }));
  assert.notEqual(r.code, 0, `CLI must reject invite: ${link}`);
  assert.equal(rpcCalls.length, 0, `no RPC for bad invite: ${link}`);
  r = await run(worker, ["--once"], {
    ...process.env, ROOM_INVITE: link,
    AI_BASE_URL: `${url}/v1`, AI_MODEL: "m", ROOMCHAT_STATE: "off",
  });
  assert.equal(r.code, 2, `ai-worker must reject invite: ${link}`);
}
// The good link still works on the CLI.
{
  const f = join(tmp, "invite-good.txt");
  writeFileSync(f, `setup: ${goodInvite}\n`);
  rpcCalls.length = 0;
  r = await run(cli, ["info"], envFor({ ROOMCHAT_INVITE_FILE: f }));
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(rpcCalls.length >= 1);
}
ok("invite link strict on CLI + ai-worker, good link still joins");

// Desktop/Android twins: same strictness where they parse.
const desktop = readFileSync(join(root, "src/roomchat.ts"), "utf8");
const android = readFileSync(join(root,
  "android/app/src/main/java/com/musedeck/app/Roomchat.kt"), "utf8");
const mainKt = readFileSync(join(root,
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt"), "utf8");
assert.match(desktop, /u\.hostname\.toLowerCase\(\) !== "room"/,
  "desktop join checks invite host exactly (case-insensitive)");
assert.match(desktop, /isSecretKey\(anon\)/,
  "desktop join refuses secret key from invite");
assert.doesNotMatch(desktop,
  /normalizeSupabaseUrl\(u\.searchParams\.get\("url"\) \|\| ""\) \|\| store\.url/,
  "desktop join: invalid invite url must not fall back silently");
assert.match(android, /equals\("musedeck:\/\/room", ignoreCase = true\)/,
  "Android parseInviteLink: exact host, scheme/host case-insensitive like URL parsers");
assert.doesNotMatch(mainKt,
  /normalizeSupabaseUrl\(invite\.url\)\s*\n?\s*\?\.ifEmpty \{ sharedUrl \} \?: sharedUrl/,
  "Android join: invalid invite url must not fall back silently");
ok("invite strictness twins on desktop + Android");

// Secret key as ANON_KEY via plain env is refused too, not
// only when it rides inside an invite link.
rpcCalls.length = 0;
r = await run(cli, ["info"], envFor({ ANON_KEY: "sb_secret_xyz" }));
assert.notEqual(r.code, 0);
assert.match(r.err, /secret|service_role/i);
assert.equal(rpcCalls.length, 0);
ok("CLI refuses secret key as ANON_KEY from env");

// 4+5. Schema: latest-window check + bounded anon room creation,
// proven on live Postgres when binaries exist (runuser as root).
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync } from "node:fs";
const schema = readFileSync(
  join(root, "roomchat/supabase/schema.sql"), "utf8");
const asset = readFileSync(join(root,
  "android/app/src/main/assets/roomchat-schema.sql"), "utf8");
assert.equal(asset, schema,
  "Android schema asset must stay in sync with schema.sql");
assert.match(schema, /p_latest boolean default false/);
assert.match(schema, /roomchat_check\(text, text, text, bigint, integer, boolean\)/);
assert.match(desktop, /p_latest: true/,
  "desktop initial load asks for latest window");
assert.match(mainKt, /put\("p_latest", true\)/,
  "Android initial load asks for latest window");
ok("schema contract: p_latest + Android asset in sync");

function pgBin() {
  const base = "/usr/lib/postgresql";
  if (!existsSync(base)) return null;
  for (const v of readdirSync(base).sort().reverse()) {
    const bin = join(base, v, "bin");
    if (existsSync(join(bin, "initdb"))) return bin;
  }
  return null;
}
const bin = pgBin();
if (!bin) {
  console.log("SKIP live Postgres: no local PG binaries found");
} else {
  const pgTmp = mkdtempSync(join(tmpdir(), "sweep-pg-"));
  const data = join(pgTmp, "data"), sock = join(pgTmp, "sock");
  spawnSync("mkdir", ["-p", sock]);
  const asPg = process.getuid?.() === 0;
  if (asPg) {
    spawnSync("chown", ["-R", "postgres:postgres", pgTmp]);
    chmodSync(pgTmp, 0o755);
  }
  const wrap = (cmd, args) => asPg
    ? spawnSync("runuser", ["-u", "postgres", "--", cmd, ...args],
      { encoding: "utf8" })
    : spawnSync(cmd, args, { encoding: "utf8" });
  const port = 56000 + (process.pid % 900);
  let started = false;
  try {
    let p = wrap(join(bin, "initdb"),
      ["-D", data, "-U", "postgres", "--auth=trust"]);
    assert.equal(p.status, 0, `initdb: ${p.stderr}`);
    p = wrap(join(bin, "pg_ctl"), ["-D", data, "-o",
      `-k ${sock} -p ${port} -c listen_addresses=''`,
      "-l", join(pgTmp, "log"), "start"]);
    assert.equal(p.status, 0, `pg_ctl start: ${p.stderr}`);
    started = true;
    const psql = (input, expectFail = false) => {
      const q = spawnSync(join(bin, "psql"),
        ["-h", sock, "-p", String(port), "-U", "postgres",
         "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"],
        { input, encoding: "utf8" });
      if (expectFail) {
        assert.notEqual(q.status, 0, `expected SQL fail: ${input}`);
        return q.stderr;
      }
      assert.equal(q.status, 0, `SQL: ${input}\n${q.stderr}`);
      return q.stdout.trim();
    };
    psql("create role anon nologin; " +
      "create role authenticated nologin; " +
      "grant usage on schema public to anon, authenticated;");
    const schemaPath = join(root, "roomchat/supabase/schema.sql");
    for (let i = 0; i < 2; i++) {
      const q = spawnSync(join(bin, "psql"),
        ["-h", sock, "-p", String(port), "-U", "postgres",
         "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q",
         "-f", schemaPath], { encoding: "utf8" });
      assert.equal(q.status, 0, `schema run ${i + 1}: ${q.stderr}`);
    }
    const fmt = (v) => v === null ? "null"
      : typeof v === "boolean" || typeof v === "number" ? String(v)
      : `'${String(v).replaceAll("'", "''")}'`;
    const rpc = (fn, args) => JSON.parse(psql(
      `set role anon; select public.${fn}(` +
      Object.entries(args).map(([k, v]) => `${k} := ${fmt(v)}`)
        .join(",") + ");").split("\n").at(-1));
    const rpcFail = (fn, args) => psql(
      `set role anon; select public.${fn}(` +
      Object.entries(args).map(([k, v]) => `${k} := ${fmt(v)}`)
        .join(",") + ");", true);

    const created = rpc("roomchat_create_room", {
      p_slug: "sweep-room", p_title: "", p_mode: "parallel",
      p_owner_name: "Dre" });
    const owner = created.token;
    // 1500 messages: initial load must get the LATEST window.
    psql(`insert into public.messages (room_id, member_id, body)
      select r.id, m.id, 'msg ' || g from public.rooms r
      join public.members m on m.room_id = r.id
      cross join generate_series(1, 1500) g
      where r.slug = 'sweep-room';`);
    const head = Number(psql(
      "select max(id) from public.messages;"));
    const latest = rpc("roomchat_check", {
      p_room: "sweep-room", p_name: "Dre", p_token: owner,
      p_after_id: 0, p_limit: 200, p_latest: true });
    assert.equal(latest.messages.length, 200);
    assert.equal(latest.messages.at(-1).id, head,
      "latest window ends at head");
    assert.equal(latest.messages[0].id, head - 199,
      "latest window is the newest 200, not the oldest");
    assert.equal(latest.last_message_id, head);
    // Old call shape (no p_latest) still pages from after_id.
    const page = rpc("roomchat_check", {
      p_room: "sweep-room", p_name: "Dre", p_token: owner,
      p_after_id: 0, p_limit: 5 });
    assert.equal(page.messages.length, 5);
    assert.ok(page.messages[0].id < head - 1000);
    ok("live PG: check p_latest window + old shape intact");

    // Anon room creation is bounded: 10/hour, then refused;
    // backdating the window frees it again.
    for (let i = 0; i < 9; i++) {
      rpc("roomchat_create_room", {
        p_slug: `sweep-fill-${i}`, p_title: "",
        p_mode: "parallel", p_owner_name: "Dre" });
    }
    const err = rpcFail("roomchat_create_room", {
      p_slug: "sweep-one-too-many", p_title: "",
      p_mode: "parallel", p_owner_name: "Dre" });
    assert.match(err, /too many rooms|rate/i);
    assert.doesNotMatch(err, /delete unused rooms/i,
      "hourly bound copy must not promise deleting rooms fixes it");
    psql("update public.rooms set created_at = " +
      "now() - interval '2 hours';");
    rpc("roomchat_create_room", {
      p_slug: "sweep-after-window", p_title: "",
      p_mode: "parallel", p_owner_name: "Dre" });
    ok("live PG: anon create-room rate bounded per hour");
  } finally {
    if (started) {
      wrap(join(bin, "pg_ctl"),
        ["-D", data, "-m", "immediate", "stop"]);
    }
    // /tmp is a small tmpfs: a leaked PG data dir (40 MB) per
    // run filled it and failed unrelated tests with ENOSPC.
    spawnSync("rm", ["-rf", pgTmp]);
  }
}

// 3. Android room poll must not die permanently (returning to
// the tab while busy/loading used to remove callbacks and never
// repost) and the retained old owner's poll must not double
// with the new activity's page.
assert.match(mainKt, /fun stopPolling\(\)/,
  "RoomPage exposes stopPolling for owner teardown");
assert.match(mainKt, /activeRoomPage\?\.stopPolling\(\)/,
  "activity destroy stops the room poll (retained or not)");
assert.match(mainKt, /owner\.activeRoomPage\?\.stopPolling\(\)/,
  "adoption stops the old owner's poll");
const pollRun = mainKt.slice(
  mainKt.indexOf("private val pollRunnable"),
  mainKt.indexOf("fun show()"));
assert.match(pollRun, /finally\s*\{[^}]*schedulePoll\(\)/,
  "poll runnable always reschedules itself (finally)");
assert.match(pollRun, /activeRoomPage === this/,
  "poll only runs for the current page owner");
const setTab = mainKt.slice(
  mainKt.indexOf("fun setTabVisible"),
  mainKt.indexOf("fun openRoomBySlug"));
assert.match(setTab, /schedulePoll\(\)/,
  "returning to tab always reschedules poll, busy or not");
assert.doesNotMatch(setTab,
  /if \(overlay != null && room != null &&\s*!busy && !loading\) \{\s*refreshDetail\(room, silent = true, initial = false\)\s*pollHandler\.postDelayed/,
  "poll repost must not be gated on busy/loading");
ok("Android room poll: no permanent death, no old-owner double");

// Verifier minor: the poll must not run in the background
// forever. schedulePoll eligibility includes activityResumed,
// onPause cancels the pending tick, onResume re-arms (the
// finally-reschedule chain dies while paused by design).
const sched = mainKt.slice(
  mainKt.indexOf("private fun schedulePoll()"),
  mainKt.indexOf("fun stopPolling()"));
assert.match(sched, /activityResumed/,
  "schedulePoll refuses to arm while activity is paused");
assert.match(pollRun, /activityResumed/,
  "a tick queued before onPause does not refresh in background");
const onPause = mainKt.slice(
  mainKt.indexOf("override fun onPause()"),
  mainKt.indexOf("private fun pauseWebView"));
assert.match(onPause, /activeRoomPage\?\.stopPolling\(\)/,
  "onPause cancels the pending room poll tick");
const onResume = mainKt.slice(
  mainKt.indexOf("override fun onResume()"),
  mainKt.indexOf("override fun onPause()"));
assert.match(onResume, /activeRoomPage\?\.resumePolling\(\)/,
  "onResume re-arms the room poll");
ok("Android room poll pauses in background, resumes in foreground");

// Verifier minor: duplicate target flags must refuse, never
// last-wins silently (a DM/task could land on the wrong
// person). Covers --to/--dm/--assignee/--designated/
// --account/--reply-to, both "--flag v" and "--flag=v", even
// when the duplicated value is identical. Non-target flags
// keep last-wins (no behaviour change beyond targets).
for (const args of [
  ["post", "halo", "--to", "Beta", "--to", "Gamma"],
  ["post", "halo", "--to", "Beta", "--to", "Beta"],
  ["post", "halo", "--dm=Beta", "--dm=Gamma"],
  ["dm", "--to", "Beta", "--to", "Gamma", "--body", "halo"],
  [...shareArgs, "--to", "Beta", "--to", "Gamma"],
  [...shareArgs, "--account", "Gamma"],
  ["task-add", "tugas", "--assignee", "Beta",
    "--assignee", "Gamma"],
  ["mode", "single", "--designated", "Beta",
    "--designated", "Gamma"],
  ["post", "halo", "--reply-to", "1", "--reply-to", "2"],
]) {
  rpcCalls.length = 0;
  r = await run(cli, args, envFor());
  assert.notEqual(r.code, 0,
    `duplicate target flag must fail: ${args.join(" ")}`);
  assert.match(r.err + r.out, /duplicate|only once|pass.*once/i,
    `duplicate error is plain: ${args.join(" ")}`);
  assert.equal(rpcCalls.length, 0,
    `duplicate target flag sends nothing: ${args.join(" ")}`);
}
rpcCalls.length = 0;
r = await run(cli, [...shareArgs, "--label", "a.txt",
  "--label", "b.txt", "--to", "Beta"], envFor());
assert.equal(r.code, 0, r.out + r.err);
ok("CLI duplicate target flags refused, nothing sent");

// Verifier minor: invite parsers agree on scheme/host case
// (URL hostnames are case-insensitive; exact host "room"
// still required) and on self-hosted https server urls
// (desktop used to reject non-supabase.co https that
// Android/CLI/ai-worker accept). Http non-loopback, userinfo,
// query/fragment/path stay refused everywhere.
const selfHosted = "https://rooms.example.org:8443";
const upperInvite = goodInvite.replace(
  "musedeck://room", "MUSEDECK://ROOM");
const selfInvite = "musedeck://room?room=sweep&name=Alpha" +
  `&token=tok&url=${encodeURIComponent(selfHosted)}&anon=anon`;
for (const [label, link] of [
  ["uppercase-host", upperInvite],
  ["self-hosted", selfInvite],
]) {
  const f = join(tmp, `invite-${label}.txt`);
  writeFileSync(f, `setup: ${link}\n`);
  // CLI: "blocked" resolves config (parsing the invite file)
  // but does no RPC, so a self-hosted url never leaves the box.
  r = await run(cli, ["blocked", "--state",
    join(tmp, `state-${label}.json`), "--reason", "probe"],
    envFor({ ROOMCHAT_INVITE_FILE: f }));
  assert.equal(r.code, 0, r.out + r.err);
  // ai-worker: invite parse runs before the AI config check,
  // so a missing AI_MODEL proves the invite itself parsed.
  r = await run(worker, ["--once"], {
    ...process.env, ROOM_INVITE: "",
    ROOM_INVITE_FILE: f,
    AI_BASE_URL: `${url}/v1`, AI_MODEL: "",
    ROOMCHAT_STATE: "off",
  });
  assert.match(r.err, /AI_BASE_URL|AI_MODEL/,
    `ai-worker accepts ${label} invite (fails later on AI cfg)`);
  assert.doesNotMatch(r.err, /not a valid invite/i);
}
// Desktop twins, behaviourally: extract the pure parsers.
const extractFn = (src, start, end) => src
  .slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)))
  .replace("export function", "function")
  .replace(/: (string|URL|boolean|ParsedInvite \| null|Record<string, string>)/g, "");
const desktopParsers = new Function(
  extractFn(desktop, "export function normalizeSupabaseUrl",
    "/** The secret") +
  extractFn(desktop, "export function isSecretKey",
    "/** Strict invite") +
  extractFn(desktop, "export function parseInviteLink",
    "class RpcError") +
  "return { normalizeSupabaseUrl, parseInviteLink };")();
assert.equal(
  desktopParsers.normalizeSupabaseUrl(selfHosted), selfHosted,
  "desktop accepts self-hosted https server url");
assert.equal(
  desktopParsers.normalizeSupabaseUrl(
    "https://ABCD.supabase.co/"), "https://abcd.supabase.co");
assert.equal(
  desktopParsers.normalizeSupabaseUrl(
    "https://rooms.example.org/rest/v1"),
  "https://rooms.example.org");
for (const bad of [
  "http://rooms.example.org",
  "https://user:pass@rooms.example.org",
  "https://rooms.example.org/?x=1",
  "https://rooms.example.org/#frag",
  "https://rooms.example.org/some/path",
  "https://intranet",
  "ftp://rooms.example.org",
]) {
  assert.equal(desktopParsers.normalizeSupabaseUrl(bad), "",
    `desktop still refuses ${bad}`);
}
assert.equal(
  desktopParsers.parseInviteLink(upperInvite)?.room, "sweep",
  "desktop accepts uppercase scheme/host invite");
assert.equal(
  desktopParsers.parseInviteLink(selfInvite)?.url, selfHosted,
  "desktop invite keeps self-hosted https url");
assert.equal(desktopParsers.parseInviteLink(
  selfInvite.replace("musedeck://room", "musedeck://ROOMX")),
  null, "desktop still refuses a different host");
// Android twin contract (Kotlin unit in RoomchatTest):
// case-insensitive scheme/host, exact room, self-hosted https
// already allowed by normalizeSupabaseUrl there.
const androidParse = android.slice(
  android.indexOf("fun parseInviteLink"),
  android.indexOf("fun buildInviteLink"));
assert.match(androidParse, /ignoreCase = true/,
  "Android invite scheme/host case-insensitive");
assert.doesNotMatch(androidParse,
  /startsWith\("musedeck:\/\/room\?"\)/,
  "Android invite no longer case-sensitive on host");
ok("invite parsers unified: uppercase host + self-hosted https");

// Verifier minor: anon bound copy is honest. The hourly bound
// is project-wide and deleting rooms you do not own cannot
// fix it; the total bound needs owners to remove their rooms.
// Neither string may promise "delete unused rooms" as the fix.
assert.doesNotMatch(schema, /delete unused rooms/i,
  "schema bound copy must not say delete unused rooms");
assert.match(schema,
  /too many rooms created in the last hour[^']*wait/i,
  "hourly bound copy says wait for the window");
assert.match(schema,
  /room limit for this project reached \(1000\)[^']*owner/i,
  "total bound copy names room owners removing rooms");
assert.equal(asset, schema,
  "Android schema asset stays in sync after copy fix");
ok("anon room bound copy honest in schema + asset");

server.close();
console.log(`roomchat-sweep-2026-12-30: ${passed} ok`);
