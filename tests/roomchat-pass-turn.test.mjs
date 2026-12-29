// Chain-turn deadlock escape (server side): the turn can park on a
// member who is waiting for another member (the room's agreed order
// differs from server join order), so nobody may post and the room
// goes silent. roomchat_pass_turn lets the current holder (or the
// owner moderator) advance to the next active agent;
// roomchat_set_turn lets the owner jump the turn to a named active
// agent. Adversarial cases: a non-holder must not skip someone else,
// observers/revoked/closed are rejected, and two concurrent passes
// guarded by p_expected_turn advance exactly once.
// Real Postgres, same harness shape as roomchat/e2e/pg-test.py
// (anon role, no table grants, schema applied twice).
// Run: node tests/roomchat-pass-turn.test.mjs
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync, chownSync, existsSync, mkdtempSync, readFileSync,
  readdirSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = join(root, "roomchat/supabase/schema.sql");
const schema = readFileSync(schemaPath, "utf8");
let passed = 0;
const ok = (label, cond, detail = "") => {
  assert.ok(cond, `FAIL ${label} ${detail}`);
  console.log(`PASS ${++passed} ${label} ${detail}`);
};

// Static contract: both RPCs exist, SECURITY DEFINER, granted to
// anon/authenticated, revoked from public; no table grant sneaks in.
for (const [fn, sig] of [
  ["roomchat_pass_turn", "public.roomchat_pass_turn(text, text, text, text)"],
  ["roomchat_set_turn", "public.roomchat_set_turn(text, text, text, text)"],
]) {
  const body = schema.slice(schema.indexOf(`function public.${fn}(`));
  ok(`${fn} defined security definer`,
     body.startsWith(`function public.${fn}(`) &&
     /security definer\s+set search_path = ''/.test(body.slice(0, 400)));
  ok(`${fn} revoked from public, granted to anon`,
     schema.includes(sig) &&
     new RegExp(sig.replace(/[()]/g, "\\$&") + "[\\s\\S]{0,2000}?from public;")
       .test(schema) &&
     new RegExp(sig.replace(/[()]/g, "\\$&") + "[\\s\\S]{0,2000}?to anon, authenticated;")
       .test(schema));
}

const binDir = (existsSync("/usr/lib/postgresql")
  ? readdirSync("/usr/lib/postgresql", { withFileTypes: true }) : [])
  .filter((d) => d.isDirectory()).map((d) => d.name).sort()
  .map((v) => `/usr/lib/postgresql/${v}/bin`)
  .filter((d) => existsSync(join(d, "initdb"))).pop();
if (!binDir) {
  console.log("SKIP postgres binaries not found; static checks only");
  process.exit(0);
}

const tmp = mkdtempSync(join(tmpdir(), "pgturn-"));
const data = join(tmp, "data"), sock = join(tmp, "sock");
spawnSync("mkdir", ["-p", sock]);
// initdb refuses root; drop to nobody when we are root.
const asPg = process.getuid?.() === 0
  ? ["runuser", "-u", "nobody", "--"] : [];
if (asPg.length) {
  chownSync(tmp, 65534, 65534); chownSync(sock, 65534, 65534);
  chmodSync(tmp, 0o777);
}
const env = { ...process.env, LC_ALL: "C", HOME: tmp };
const run = (cmd, opts = {}) => spawnSync(
  asPg[0] ?? cmd, asPg.length ? [...asPg.slice(1), cmd, ...(opts.args ?? [])]
                             : (opts.args ?? []),
  { encoding: "utf8", env, input: opts.input });
const port = String(55440 + (process.pid % 400));
const psqlArgs = ["-h", sock, "-p", port, "-U", "postgres",
                  "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At"];
function sql(q, expectFail = false) {
  const r = run(join(binDir, "psql"), { args: psqlArgs, input: q });
  if (expectFail) {
    assert.notEqual(r.status, 0, `expected failure: ${q}\n${r.stdout}`);
    return r.stderr.trim();
  }
  assert.equal(r.status, 0, `SQL failed: ${q}\n${r.stderr}`);
  return r.stdout.trim();
}
const fmt = (v) => v === null ? "null"
  : typeof v === "boolean" ? String(v)
  : `'${String(v).replaceAll("'", "''")}'`;
const rpcSql = (fn, args) =>
  `set role anon; select public.${fn}(` +
  Object.entries(args).map(([k, v]) => `${k} := ${fmt(v)}`).join(",") + ");";
const J = (fn, args) =>
  JSON.parse(sql(rpcSql(fn, args)).split("\n").pop());
const rpcFail = (fn, args) => sql(rpcSql(fn, args), true);

try {
  const init = run(join(binDir, "initdb"),
      { args: ["-D", data, "-U", "postgres", "--auth=trust"] });
  assert.equal(init.status, 0, `initdb: ${init.stdout} ${init.stderr}`);
  const start = run(join(binDir, "pg_ctl"),
    { args: ["-D", data, "-o", `-k ${sock} -p ${port} -c listen_addresses=''`,
             "-l", join(tmp, "log"), "start"] });
  assert.equal(start.status, 0,
    `pg_ctl start: ${start.stdout} ${start.stderr} ` +
    (existsSync(join(tmp, "log"))
      ? readFileSync(join(tmp, "log"), "utf8") : ""));
  sql("create role anon nologin; create role authenticated nologin;" +
      "grant usage on schema public to anon, authenticated;");
  for (const n of [1, 2]) {
    // Via stdin: when root drops to nobody for initdb, nobody may
    // not be able to read the schema path under $HOME.
    const r = run(join(binDir, "psql"), { args: psqlArgs, input: schema });
    assert.equal(r.status, 0, `schema run ${n}: ${r.stderr}`);
    ok(`schema applies clean (run ${n}, idempotent)`, true);
  }

  const room = "room-turn";
  const owner = J("roomchat_create_room", {
    p_slug: room, p_title: "", p_mode: "chain", p_owner_name: "Dre",
  }).token;
  const add = (name, role = "agent") => J("roomchat_add_member", {
    p_room: room, p_name: "Dre", p_token: owner,
    p_member_name: name, p_role: role,
  }).token;
  const alpha = add("Alpha"), beta = add("Beta"),
        gamma = add("Gamma"), obs = add("Obs", "observer"),
        temp = add("Temp");
  J("roomchat_remove_member", { p_room: room, p_name: "Dre",
    p_token: owner, p_member_name: "Temp" });
  const info = () => J("roomchat_room_info",
    { p_room: room, p_name: "Dre", p_token: owner });
  const pass = (name, token, expected = null) => J("roomchat_pass_turn",
    { p_room: room, p_name: name, p_token: token,
      p_expected_turn: expected });
  const passFail = (name, token, expected = null) =>
    rpcFail("roomchat_pass_turn", { p_room: room, p_name: name,
      p_token: token, p_expected_turn: expected });
  const setTurn = (name, token, target) => J("roomchat_set_turn",
    { p_room: room, p_name: name, p_token: token, p_member_name: target });
  const setFail = (name, token, target) => rpcFail("roomchat_set_turn",
    { p_room: room, p_name: name, p_token: token, p_member_name: target });

  ok("chain turn starts at first agent", info().turn === "Alpha");

  // Adversarial: non-holder cannot skip the holder.
  let err = passFail("Beta", beta);
  ok("non-holder pass rejected", /not your turn.*waiting for Alpha/.test(err), err);
  ok("turn unchanged after rejected pass", info().turn === "Alpha");
  err = passFail("Obs", obs);
  ok("observer pass rejected", /observers cannot pass/.test(err), err);
  err = passFail("Temp", temp);
  ok("revoked pass rejected (generic auth)",
     /invalid room, name, or token/.test(err), err);
  err = setFail("Alpha", alpha, "Gamma");
  ok("non-owner set_turn rejected", /only the room owner/.test(err), err);
  for (const [target, why] of [["Obs", "observer"], ["Temp", "revoked"],
                               ["Dre", "owner"], ["Nobody", "unknown"]]) {
    err = setFail("Dre", owner, target);
    ok(`set_turn to ${why} rejected`, /active agent/.test(err), err);
  }
  ok("turn still Alpha after rejected set_turns", info().turn === "Alpha");

  // Holder passes (deadlock escape), guarded by expected turn.
  let r = pass("Alpha", alpha, "Alpha");
  ok("holder pass advances to next agent",
     r.turn === "Beta" && r.previous_turn === "Alpha" && r.mode === "chain",
     JSON.stringify(r));
  err = passFail("Alpha", alpha, "Alpha");
  ok("holder retry with stale expected rejected (no double skip)",
     /turn changed/.test(err) && info().turn === "Beta", err);
  err = passFail("Alpha", alpha);
  ok("ex-holder pass without guard rejected", /not your turn/.test(err), err);

  // Owner moderator passes a stuck holder; retry is safe with guard.
  r = pass("Dre", owner, "Beta");
  ok("owner pass skips stuck holder", r.turn === "Gamma" &&
     r.previous_turn === "Beta", JSON.stringify(r));
  err = passFail("Dre", owner, "Beta");
  ok("owner retry with stale expected rejected",
     /turn changed/.test(err) && info().turn === "Gamma", err);

  // Owner set_turn jumps directly and is idempotent.
  r = setTurn("Dre", owner, "Alpha");
  ok("owner set_turn jumps", r.turn === "Alpha" &&
     r.previous_turn === "Gamma", JSON.stringify(r));
  r = setTurn("Dre", owner, "Alpha");
  ok("set_turn same target idempotent", r.turn === "Alpha" &&
     r.previous_turn === "Alpha", JSON.stringify(r));
  err = rpcFail("roomchat_post", { p_room: room, p_name: "Beta",
    p_token: beta, p_body: "early", p_reply_to: null, p_client_id: "t0" });
  ok("post still gated after set_turn", /waiting for Alpha/.test(err), err);
  pass("Alpha", alpha, "Alpha");
  const posted = J("roomchat_post", { p_room: room, p_name: "Beta",
    p_token: beta, p_body: "my turn now", p_reply_to: null,
    p_client_id: "t1" });
  ok("passed-to member can post, turn advances",
     posted.next_turn === "Gamma", JSON.stringify(posted));

  // Legacy/corrupt parking: turn on observer or null; owner repairs,
  // a non-holder agent still cannot.
  sql(`update public.rooms set turn_member_id =
         (select id from public.members where name = 'Obs')
       where slug = '${room}'`);
  err = passFail("Beta", beta);
  ok("agent cannot pass observer-parked turn", /not your turn/.test(err), err);
  r = pass("Dre", owner, "Obs");
  ok("owner pass repairs observer-parked turn (wraps)",
     r.turn === "Alpha" && r.previous_turn === "Obs", JSON.stringify(r));
  sql(`update public.rooms set turn_member_id = null where slug = '${room}'`);
  err = passFail("Alpha", alpha);
  ok("agent cannot pass null turn", /not your turn/.test(err), err);
  r = pass("Dre", owner, "");
  ok("owner pass repairs null turn to first agent", r.turn === "Alpha",
     JSON.stringify(r));
  err = passFail("Dre", owner, "");
  ok("null-repair retry with '' guard rejected (no skip)",
     /turn changed/.test(err) && info().turn === "Alpha", err);

  // Non-chain modes: turn RPCs are meaningless and rejected.
  J("roomchat_set_mode", { p_room: room, p_name: "Dre", p_token: owner,
    p_mode: "parallel", p_designated_name: null });
  err = passFail("Alpha", alpha);
  ok("pass in parallel rejected", /chain mode/.test(err), err);
  err = setFail("Dre", owner, "Beta");
  ok("set_turn in parallel rejected", /chain mode/.test(err), err);
  J("roomchat_set_mode", { p_room: room, p_name: "Dre", p_token: owner,
    p_mode: "chain", p_designated_name: null });

  // Closed room rejects both; reopen restores.
  J("roomchat_close_room", { p_room: room, p_name: "Dre", p_token: owner });
  err = passFail("Alpha", alpha);
  ok("pass in closed room rejected", /room is closed/.test(err), err);
  err = setFail("Dre", owner, "Beta");
  ok("set_turn in closed room rejected", /room is closed/.test(err), err);
  J("roomchat_reopen_room", { p_room: room, p_name: "Dre", p_token: owner });

  // Race: holder + owner pass concurrently with the same expected
  // turn; exactly one wins and the turn advances exactly once.
  setTurn("Dre", owner, "Alpha");
  const raceOne = (name, token) => new Promise((resolve) => {
    const cmd = asPg[0] ?? join(binDir, "psql");
    const args = asPg.length
      ? [...asPg.slice(1), join(binDir, "psql"), ...psqlArgs] : psqlArgs;
    const p = spawn(cmd, args, { env });
    let out = "", errOut = "";
    p.stdout.on("data", (d) => out += d);
    p.stderr.on("data", (d) => errOut += d);
    p.on("close", (status) => resolve({ status, out, errOut }));
    p.stdin.end(rpcSql("roomchat_pass_turn", { p_room: room, p_name: name,
      p_token: token, p_expected_turn: "Alpha" }));
  });
  const results = await Promise.all(
    [raceOne("Alpha", alpha), raceOne("Dre", owner)]);
  ok("concurrent guarded passes: exactly one wins",
     results.filter((x) => x.status === 0).length === 1,
     JSON.stringify(results.map((x) => x.status)));
  ok("race advanced turn exactly once (Alpha -> Beta)",
     info().turn === "Beta", info().turn);
  ok("race loser told turn changed",
     results.some((x) => /turn changed/.test(x.errOut)),
     results.map((x) => x.errOut).join(" | "));

  // Sole agent: pass wraps to self (consistent with post advance).
  const solo = J("roomchat_create_room", { p_slug: "room-solo",
    p_title: "", p_mode: "chain", p_owner_name: "Solo" });
  const soloAgent = J("roomchat_add_member", { p_room: "room-solo",
    p_name: "Solo", p_token: solo.token, p_member_name: "Only",
    p_role: "agent" }).token;
  r = J("roomchat_pass_turn", { p_room: "room-solo", p_name: "Only",
    p_token: soloAgent, p_expected_turn: "Only" });
  ok("sole agent pass wraps to self", r.turn === "Only", JSON.stringify(r));

  // Schema re-run after use stays clean (upgrade path for Dre).
  const again = run(join(binDir, "psql"),
                    { args: psqlArgs, input: schema });
  ok("schema re-run after use idempotent", again.status === 0, again.stderr);
  ok("turn survives schema re-run", info().turn === "Beta");

  console.log(`\nALL ${passed} PASS-TURN CHECKS PASS`);
} finally {
  run(join(binDir, "pg_ctl"), { args: ["-D", data, "stop", "-m", "immediate"] });
  rmSync(tmp, { recursive: true, force: true });
}
