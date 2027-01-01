// Verifier-findings regressions (sweep diff review):
// C1 goto regex, C2 room overlays vs app lock, C3 delete/wake/
// sleep races, I1 pendingSend expiry, I2 task-flip serialise,
// I3 wireproxy squatter proof, I4 proxy-aware rate limit +
// prune, I5 LXC atomic upgrade, I6 logout clears dashboard,
// I7 download stream error, + cheap minors.
// Run: node tests/qa-verifier-fixes.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, chmodSync }
  from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { Engine, socks5Handshake } from "../server/engine.mjs";
import { clientKeyOf, RateLimiter } from "../server/lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let passed = 0;
const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- C1 + C3: engine goto + sleep-close-wake ordering --------
{
  const order = [];
  const gotos = [];
  let closeDelay = 0;
  const page = {
    isClosed: () => false, on() {}, url: () => "https://muse.ai/",
    goto: async (u) => { gotos.push(u); },
    evaluate: async () => ({ cards: [], usageText: "", videos: [],
      path: "/", url: "https://muse.ai/", title: "" }),
    screenshot: async () => Buffer.from("png"),
    mouse: { click: async () => {} },
    keyboard: { type: async () => {}, press: async () => {} },
  };
  const fakePw = { chromium: {
    launchPersistentContext: async () => {
      order.push("launch");
      return { pages: () => [page], newPage: async () => page,
        addInitScript: async () => {}, on() {},
        close: async () => {
          await sleep(closeDelay);
          order.push("closed");
        } };
    },
    launch: async () => { throw new Error("no browser"); },
    executablePath: () => "/nonexistent/chromium",
  } };
  const data = mkdtempSync(join(tmpdir(), "md-verifier-"));
  const engine = new Engine({ dataDir: data, maxActive: 2,
    log: () => {}, playwright: fakePw });
  await engine.init();
  const acct = { id: "a1", name: "A", autoApprove: false,
    isolation: { timezone: "UTC", locale: "en-US" } };
  await engine.wake(acct, null, () => {});
  assert.ok(engine.isAwake("a1"));
  // C1: goto muse.ai (and subdomain) succeeds — the double-
  // escaped regex used to reject every host.
  await engine.interact("a1", { kind: "goto", url: "https://muse.ai/chat" });
  await engine.interact("a1", { kind: "goto", url: "https://www.muse.ai/" });
  assert.deepEqual(gotos.slice(-2),
    ["https://muse.ai/chat", "https://www.muse.ai/"]);
  await assert.rejects(engine.interact("a1",
    { kind: "goto", url: "https://notmuse.ai/" }), /only muse\.ai/);
  await assert.rejects(engine.interact("a1",
    { kind: "goto", url: "https://muse.ai.evil.example/" }),
    /only muse\.ai/);
  ok("C1 goto muse.ai succeeds, look-alikes refused");

  // C3: sleep removes the entry only AFTER close completes; a
  // wake issued during the close queues behind it instead of
  // launching a second Chromium on the same profile.
  order.length = 0;
  closeDelay = 200;
  const sleepP = engine.sleep("a1");
  await sleep(30);
  assert.equal(engine.isAwake("a1"), false);
  const wakeP = engine.wake(acct, null, () => {});
  await sleep(60);
  assert.deepEqual(order, [], "no relaunch while close in flight");
  await sleepP;
  await wakeP;
  assert.deepEqual(order, ["closed", "launch"],
    "relaunch only after close finished");
  assert.ok(engine.isAwake("a1"));
  closeDelay = 0;
  await engine.sleep("a1");
  ok("C3 sleep waits close before wake relaunches same profile");
}

// ---- C3 server: per-account lock around wake/sleep/delete ----
{
  const server = read("server/server.mjs");
  assert.match(server, /function accountLocked\(id, fn\)/);
  assert.match(server, /accountLocked\(acct\.id, async \(\) => \{\s*\n\s*if \(!state\.accounts\.some/);
  assert.match(server, /accountLocked\(acct\.id, \(\) => engine\.sleep\(acct\.id\)\)/);
  // Delete holds the lock across sleep + profile erase + drop.
  const del = server.slice(server.indexOf('action === "delete"'));
  assert.ok(del.indexOf("accountLocked") <
    del.indexOf("engine.sleep"), "delete lock before sleep");
  assert.ok(del.indexOf("accountLocked") <
    del.indexOf('path.join(DATA, "profiles"'),
    "delete lock before profile erase");
  ok("C3 server wake/sleep/delete serialised per account");
}

// ---- I3: SOCKS handshake proof, squatter cannot fake it ------
{
  const plain = net.createServer((s) => { s.end("HTTP/1.1 200 OK\r\n\r\n"); });
  await new Promise((r) => plain.listen(0, "127.0.0.1", r));
  assert.equal(await socks5Handshake(plain.address().port), false,
    "plain TCP/HTTP squatter fails SOCKS proof");
  plain.close();
  const socks = net.createServer((s) =>
    s.once("data", () => s.write(Buffer.from([0x05, 0x00]))));
  await new Promise((r) => socks.listen(0, "127.0.0.1", r));
  assert.equal(await socks5Handshake(socks.address().port), true);
  socks.close();
  const engine = read("server/engine.mjs");
  assert.match(engine, /pickFreePort\(\)/);
  assert.match(engine, /socks5Handshake\(port\)/);
  assert.doesNotMatch(engine, /25344/, "no fixed squattable port");
  // A wireproxy that dies at once is refused, never "proven".
  const data = mkdtempSync(join(tmpdir(), "md-wp-dead-"));
  const bin = join(data, "dead-wireproxy.mjs");
  writeFileSync(bin, "#!/usr/bin/env node\nprocess.exit(1);\n");
  chmodSync(bin, 0o755);
  process.env.WIREPROXY_BIN = bin;
  const eng = new Engine({ dataDir: data, maxActive: 1,
    log: () => {}, playwright: { chromium: {} } });
  await assert.rejects(eng.startWireproxy("[Interface]\nPrivateKey=x\n"),
    /wireproxy exited/);
  delete process.env.WIREPROXY_BIN;
  ok("I3 wireproxy proof = fresh port + SOCKS handshake + alive child");
}

// ---- I4: proxy-aware rate-limit key + bounded map ------------
{
  assert.equal(clientKeyOf({ remoteAddress: "127.0.0.1",
    forwardedFor: "198.51.100.1, 203.0.113.9" }, true), "203.0.113.9",
    "last XFF entry (proxy-appended), not spoofable first");
  assert.equal(clientKeyOf({ remoteAddress: "127.0.0.1",
    forwardedFor: "203.0.113.9" }, false), "127.0.0.1",
    "XFF ignored unless trust-proxy opted in");
  assert.equal(clientKeyOf({}, true), "unknown");
  const rl = new RateLimiter({ max: 2, windowMs: 60_000, maxKeys: 8 });
  for (let i = 0; i < 100; i++) rl.fail(`10.0.0.${i}`, 1000 + i);
  assert.ok(rl.hits.size <= 8, `map pruned (size ${rl.hits.size})`);
  const server = read("server/server.mjs");
  assert.match(server, /MUSE_DECK_TRUST_PROXY/);
  ok("I4 rate limit proxy-aware (opt-in) + map pruned/bounded");
}

// ---- roomchat pure helpers: C2 lock, I1, I2 ------------------
const dir = mkdtempSync(join(tmpdir(), "roomchat-verifier-"));
const transpile = (rel) => ts.transpileModule(read(rel), {
  compilerOptions: { module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022 },
}).outputText;
writeFileSync(join(dir, "tauri-stub.mjs"),
  "export const invoke = async () => null;\n");
writeFileSync(join(dir, "i18n.mjs"), transpile("src/i18n.ts"));
writeFileSync(join(dir, "roomchat.mjs"),
  transpile("src/roomchat.ts")
    .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
    .replace('from "./i18n"', 'from "./i18n.mjs"'));
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
const R = await import(pathToFileURL(join(dir, "roomchat.mjs")).href);

{
  // C2 shared lock state: set/notify, no-op on same value.
  const seen = [];
  const off = R.onAppLockChange((v) => seen.push(v));
  assert.equal(R.isAppLocked(), false);
  R.setAppLocked(true);
  R.setAppLocked(true);
  assert.equal(R.isAppLocked(), true);
  R.setAppLocked(false);
  off();
  R.setAppLocked(true);
  R.setAppLocked(false);
  assert.deepEqual(seen, [true, false]);
  const room = read("src/roomchat.ts");
  const main = read("src/main.ts");
  assert.match(main, /setRoomAppLocked\(snap\.locked\)/,
    "main render shares lock state");
  for (const guard of [
    /function askModal[\s\S]{0,400}if \(isAppLocked\(\)\) return Promise\.resolve\(null\)/,
    /function askPermissions[\s\S]{0,300}if \(isAppLocked\(\)\) return Promise\.resolve\(null\)/,
    /function openMediaPopup[\s\S]{0,200}if \(isAppLocked\(\)\) return;/,
    /function openCreateModal\(\) \{\s*\n\s*if \(isAppLocked\(\)\) return;/,
    /onAppLockChange\(\(locked\) => \{[\s\S]{0,300}closeModal\(null\)[\s\S]{0,200}closeMediaPopup\(\)[\s\S]{0,100}closeCreateModal\(\)/,
    /if \(!isAppLocked\(\)\) modalOpener\?\.focus\(\)/,
    /if \(wasOpen && opener\?\.isConnected && !isAppLocked\(\)\) opener\.focus\(\)/,
    /if \(!isAppLocked\(\)\) createOpener\?\.focus/,
  ]) assert.match(room, guard);
  ok("C2 room modal/permissions/media/create refuse+close on lock, no focus steal");
}

{
  // I1: reuse inside TTL, fresh after expiry / key change.
  let mint = 0;
  const mintFn = () => `id-${++mint}`;
  const first = R.resolvePendingSend(null, "k", "hi", 0, mintFn);
  assert.equal(first.reused, false);
  const retry = R.resolvePendingSend(first.pending, "k", "hi", 60_000, mintFn);
  assert.equal(retry.reused, true);
  assert.equal(retry.clientId, first.clientId);
  const late = R.resolvePendingSend(first.pending, "k", "hi",
    R.PENDING_SEND_TTL_MS + 1, mintFn);
  assert.equal(late.reused, false, "expired pending mints fresh id");
  assert.notEqual(late.clientId, first.clientId);
  const edited = R.resolvePendingSend(first.pending, "k2", "hi2", 1000, mintFn);
  assert.equal(edited.reused, false);
  const room = read("src/roomchat.ts");
  assert.match(room,
    /if \(pendingSend && value\.trim\(\) !== pendingSend\.body\) \{\s*\n\s*pendingSend = null;/,
    "draft edit/delete clears pendingSend");
  assert.match(room, /pendingSend\?\.key\.startsWith/,
    "room removal clears pendingSend");
  ok("I1 pendingSend expires + clears on draft change/delete");
}

{
  // I2: same-key runs execute in submission order even when the
  // first is slow; different keys stay parallel.
  const q = new R.KeyedQueue();
  const order = [];
  const a = q.run("t1", async () => { await sleep(60); order.push("a"); });
  const b = q.run("t1", async () => { order.push("b"); });
  const c = q.run("t2", async () => { order.push("c"); });
  await Promise.all([a, b, c]);
  assert.ok(order.indexOf("a") < order.indexOf("b"),
    `flip order preserved (${order})`);
  assert.equal(order[0], "c", "other task not blocked");
  // A failed run does not poison the queue.
  await assert.rejects(q.run("t1", async () => { throw new Error("x"); }));
  assert.equal(await q.run("t1", async () => 42), 42);
  const room = read("src/roomchat.ts");
  assert.match(room, /taskQueue\.run\(`\$\{entryKey\(entry\)\}:\$\{taskId\}`/);
  ok("I2 task flips serialised per task");
}

// ---- I5/I6/I7 + minors (source-shaped, cheap) ----------------
{
  const lxc = read("deploy/install-lxc.sh");
  assert.match(lxc, /STAGE="\/opt\/muse-deck\/\.server\.new\.\$\$"/);
  assert.match(lxc, /npm ci[\s\S]{0,200}live server untouched/);
  assert.match(lxc, /mv "\$STAGE" \/opt\/muse-deck\/server/);
  assert.match(lxc, /systemctl restart muse-deck-server/);
  assert.match(lxc, /healthz/);
  assert.match(lxc, /rolling back/);
  assert.doesNotMatch(lxc, /rm -rf \/opt\/muse-deck\/server\ncp/);
  assert.doesNotMatch(lxc, /systemctl enable --now/);
  ok("I5 LXC stage+atomic swap+restart+health+rollback");

  const dash = read("server/public/index.html");
  assert.match(dash, /function clearDashboard\(\)/);
  assert.match(dash, /api\('\/api\/logout','POST',\{\}\);clearDashboard\(\)/);
  assert.match(dash, /e\.status===401\|\|e\.status===429\)clearDashboard\(\)/);
  assert.match(dash, /\$\('accounts'\)\.innerHTML=''/);
  assert.match(dash, /\$\('full'\)\.innerHTML=''/);
  ok("I6 logout/401 clears rendered dashboard data");

  const server = read("server/server.mjs");
  assert.match(server, /stream\.on\("error"/);
  assert.match(server, /res\.on\("close", \(\) => stream\.destroy\(\)\)/);
  ok("I7 download stream has error + client-close handlers");

  // Broadcast clear mirrors server unless editing.
  assert.match(dash, /fid==='broadcastText'\)\$\(fid\)\.value=S\.broadcast\|\|''/);
  assert.doesNotMatch(dash, /keep\[fid\]\|\|S\.broadcast/);
  // Launching accounts get a Sleep (cancel) button.
  assert.match(dash, /a\.status==='launching'\?`<button class="ghost" data-action="sleep"/);
  ok("minors: broadcast clear + launching sleep button");

  const room = read("src/roomchat.ts");
  assert.match(room, /linkShown\s*\n?\s*\? \(linkSaved/);
  assert.match(room, /roomImportBusy/);
  assert.match(room, /roomImportReading/);
  const i18n = read("src/i18n.ts");
  assert.match(i18n, /roomImportBusy: \{ en:/);
  assert.match(i18n, /roomImportReading: \{ en:/);
  ok("minors: addMember late-failure accuracy + import busy feedback");

  const rel = read(".github/workflows/release.yml");
  assert.match(rel, /lagging = \{/);
  assert.match(rel, /vt\(v\) > vt\(version\)/);
  assert.doesNotMatch(rel,
    /"src\/announcement\.ts ANNOUNCEMENT_VERSION": re\.search\([\s\S]{0,200}\}\n\s*bad =/);
  ok("minor: announcement/whatsnew may lag tag, never lead");

  const upd = read("src-tauri/src/update.rs");
  assert.match(upd, /on_path\("dnf"\)/);
  assert.doesNotMatch(upd, /fall back to rpm -U before giving up/);
  assert.equal((upd.match(/pkexec/g) || []).length >= 3, true);
  ok("minor: rpm installer chosen before prompt, no second prompt");
}

console.log(`\n${passed} verifier-fix groups passed`);
