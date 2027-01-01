// Domain C regressions: headless server behaviour against the real
// HTTP server (spawned) + Engine with a fake Playwright. Covers
// stored-XSS shape, HttpOnly cookie, auth rate limit, corrupt
// state backup, delete-erases-profile, isolation/ovpn feedback,
// downloads symlink/stream, Full CRUD vs Slim 404, 400/403/405,
// launch/sleep race, wireproxy stop-wait, video tracker parity.
import assert from "node:assert";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync,
  symlinkSync, statSync, readdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VideoTracker, validateState, RateLimiter } from "../server/lib.mjs";
import { Engine } from "../server/engine.mjs";

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "test-token-0123456789abcdef";
let portSeq = 18787;

async function boot({ edition = "slim", seed = null } = {}) {
  const data = mkdtempSync(path.join(tmpdir(), "md-server-"));
  if (seed) seed(data);
  const port = portSeq++;
  const child = spawn(process.execPath, [path.join(root, "server/server.mjs")], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1",
      MUSE_DECK_DATA: data, MUSE_DECK_ADMIN_TOKEN: TOKEN, MUSE_DECK_EDITION: edition },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => { logs += d; });
  child.stderr.on("data", (d) => { logs += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${base}/healthz`); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const api = async (p, { method = "GET", body, token = TOKEN, headers = {}, raw } = {}) => {
    const r = await fetch(base + p, { method,
      headers: { "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text, headers: r.headers };
  };
  return { data, base, api, logs: () => logs,
    stop: async () => { child.kill("SIGTERM"); await new Promise((r) => child.once("exit", r)); } };
}

// ---- pure: video tracker parity ----
{
  const tr = new VideoTracker();
  // settle: history waves never count
  assert.deepEqual(tr.observe("/chat/a", [{ seconds: 5 }]), []); n++;
  assert.deepEqual(tr.observe("/chat/a", [{}, {}, {}]), []); n++;
  assert.deepEqual(tr.observe("/chat/a", [{}, {}, {}]), []); n++;
  // after settle, one new clip records with duration
  assert.deepEqual(tr.observe("/chat/a", [{}, {}, {}, { seconds: 8 }]), [{ seconds: 8 }]); n++;
  // scroll re-render (count drops then returns) does not recount
  assert.deepEqual(tr.observe("/chat/a", [{}]), []); n++;
  assert.deepEqual(tr.observe("/chat/a", [{}, {}, {}, {}]), []); n++;
  // per-chat: another chat baselines its own history
  tr.observe("/chat/b", [{}, {}]); tr.observe("/chat/b", [{}, {}]); tr.observe("/chat/b", [{}, {}]);
  assert.deepEqual(tr.observe("/chat/b", [{}, {}, { seconds: 3 }]), [{ seconds: 3 }]); n++;
  // flood cap per scan
  const flood = tr.observe("/chat/a", Array.from({ length: 40 }, () => ({})));
  ok(flood.length === 3, "per-scan flood cap 3");
  // validateState + rate limiter
  ok(validateState({ accounts: [{ id: "a", name: "A", evil: 1 }] }).state.accounts[0].evil === undefined,
    "unknown account fields dropped");
  ok(!!validateState({ accounts: [{ id: "a", name: "A" }, { id: "a", name: "B" }] }).error, "dup id corrupt");
  ok(validateState({ route: { mode: "proxy", url: "ftp://x" } }).state.route.mode === "blocked",
    "bad stored route -> blocked, not corrupt");
  const rl = new RateLimiter({ max: 2, windowMs: 1000 });
  rl.fail("1.2.3.4", 0); rl.fail("1.2.3.4", 100);
  ok(rl.retryAfterMs("1.2.3.4", 200) > 0, "rate limiter blocks");
  ok(rl.retryAfterMs("1.2.3.4", 2000) === 0, "rate limiter window slides");
}

// ---- engine: launch/sleep race with fake playwright ----
{
  let launchResolve;
  const fakePage = { isClosed: () => false, on() {}, url: () => "https://muse.ai/",
    goto: async () => {}, screenshot: async () => Buffer.from("png"),
    mouse: { click: async () => {} }, keyboard: { type: async () => {}, press: async () => {} } };
  let closed = false;
  const fakeContext = { pages: () => [fakePage], newPage: async () => fakePage,
    addInitScript: async () => {}, on() {}, close: async () => { closed = true; } };
  const fakePw = { chromium: {
    launchPersistentContext: () => new Promise((r) => { launchResolve = () => r(fakeContext); }),
    launch: async () => { throw new Error("no browser"); },
    executablePath: () => "/nonexistent/chromium",
  } };
  const data = mkdtempSync(path.join(tmpdir(), "md-engine-"));
  const engine = new Engine({ dataDir: data, maxActive: 2, log: () => {}, playwright: fakePw });
  await engine.init();
  ok(engine.available, "injected playwright available");
  const acct = { id: "a1", name: "A", autoApprove: true, isolation: { timezone: "UTC", locale: "en-US" } };
  const wakeP = engine.wake(acct, null, () => {});
  wakeP.catch(() => {});
  ok(engine.isAwake("a1") === false, "launching is not awake (honest)");
  ok(engine.status("a1") === "launching", "status launching");
  ok(await engine.screenshot("a1") === null, "screenshot guarded during launch");
  await assert.rejects(engine.interact("a1", { kind: "key", key: "Enter" }), /launching/); n++;
  // sleepAll must WAIT for the in-flight launch, then close it
  let slept = false;
  const sleepP = engine.sleepAll().then(() => { slept = true; });
  await new Promise((r) => setTimeout(r, 50));
  ok(!slept, "sleepAll waits for in-flight launch");
  launchResolve();
  await sleepP;
  ok(slept && closed, "sleepAll completed after launch closed");
  ok(engine.status("a1") === "sleeping", "sleeping after sleepAll");
  await assert.rejects(wakeP, /cancelled/); n++;
  // proveExitIp never throws (monitor safety)
  ok(await engine.proveExitIp("socks5://127.0.0.1:1") === null, "proveExitIp null on launch failure");
}

// ---- engine: wireproxy start/stop waits ----
{
  const data = mkdtempSync(path.join(tmpdir(), "md-wp-"));
  const bin = path.join(data, "fake-wireproxy.mjs");
  writeFileSync(bin, `#!/usr/bin/env node
import net from "node:net";
import { readFileSync } from "node:fs";
const conf = readFileSync(process.argv[3], "utf8");
const port = Number(conf.match(/BindAddress = 127\\.0\\.0\\.1:(\\d+)/)[1]);
const srv = net.createServer((sock) => {
  sock.once("data", () => sock.write(Buffer.from([0x05, 0x00])));
});
srv.listen(port, "127.0.0.1");
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 300));
`);
  chmodSync(bin, 0o755);
  process.env.WIREPROXY_BIN = bin;
  const engine = new Engine({ dataDir: data, maxActive: 1, log: () => {}, playwright: { chromium: {} } });
  const url = await engine.startWireproxy("[Interface]\nPrivateKey=x\n[Peer]\nPublicKey=y\n");
  ok(/^socks5:\/\/127\.0\.0\.1:\d+$/.test(url), "wireproxy socks up on fresh port");
  const t0 = Date.now();
  await engine.stopWireproxy();
  ok(Date.now() - t0 >= 250, "stopWireproxy waits for exit");
  // restart after stop works (port freed)
  ok(/^socks5:\/\/127\.0\.0\.1:\d+$/.test(
    await engine.startWireproxy("[Interface]\nPrivateKey=x\n[Peer]\n")), "wireproxy restart");
  await engine.stopWireproxy();
  delete process.env.WIREPROXY_BIN;
}

// ---- server: slim behaviour ----
{
  const s = await boot({ edition: "slim" });
  try {
    ok((await s.api("/healthz", { token: null })).status === 200, "healthz public");
    ok((await s.api("/api/state", { token: null })).status === 401, "state needs auth");
    // login sets HttpOnly cookie; wrong token 401; rate limit after 10
    const login = await s.api("/api/login", { method: "POST", token: null, body: { token: TOKEN } });
    ok(login.status === 200 && /HttpOnly/.test(login.headers.get("set-cookie") || ""), "login HttpOnly cookie");
    ok(/SameSite=Strict/.test(login.headers.get("set-cookie")), "cookie SameSite");
    const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
    ok((await s.api("/api/state", { token: null, headers: { cookie } })).status === 200, "cookie auth works");
    const loginHttps = await s.api("/api/login", { method: "POST", token: null, body: { token: TOKEN },
      headers: { "x-forwarded-proto": "https" } });
    ok(/; Secure/.test(loginHttps.headers.get("set-cookie")), "Secure cookie behind https proxy");
    // 400/403/405/415 honesty
    ok((await s.api("/api/accounts", { method: "POST", raw: "{nope" })).status === 400, "malformed JSON 400");
    ok((await s.api("/api/accounts", { method: "POST", body: {}, headers: { origin: "http://evil.example" } })).status === 403, "cross-origin 403");
    ok((await s.api("/api/state", { method: "POST", body: {} })).status === 405, "wrong method 405");
    ok((await s.api("/api/route", { method: "POST", body: { mode: "bogus" } })).status === 400, "unknown route mode 400");
    const ovpn = await s.api("/api/route", { method: "POST",
      body: { mode: "wireguard", conf: "client\nremote vpn.example 1194\nproto udp\n" } });
    ok(ovpn.status === 400 && /OpenVPN/.test(ovpn.json.error), "ovpn message");
    // isolation feedback, not silent fallback
    const badIso = await s.api("/api/accounts", { method: "POST",
      body: { name: "X", timezone: "Mars/Olympus" } });
    ok(badIso.status === 400 && /timezone/.test(badIso.json.error), "bad timezone 400 with reason");
    // XSS-shaped name stored, dashboard has no inline handler interpolation
    const evil = await s.api("/api/accounts", { method: "POST",
      body: { name: `x');alert(1);//<img src=x onerror=alert(2)>` } });
    ok(evil.status === 201, "evil name account created");
    ok(!("clips" in evil.json) && evil.json.status === "sleeping", "publicAccount trimmed + status");
    const dash = await (await fetch(s.base + "/")).text();
    ok(!/onclick="/.test(dash), "no inline onclick attributes");
    ok(dash.includes("data-action") && dash.includes("addEventListener('click'"), "delegation wiring");
    ok(!dash.includes("document.cookie"), "dashboard never sets cookie from JS");
    ok(dash.includes("erase its login profile"), "delete copy honest (EN)");
    // slim removes Full areas
    ok((await s.api("/api/projects")).status === 404, "slim projects 404");
    ok((await s.api("/api/broadcast", { method: "POST", body: { text: "hi" } })).status === 404, "slim broadcast 404");
    // delete erases profile dir
    const id = evil.json.id;
    mkdirSync(path.join(s.data, "profiles", id), { recursive: true });
    writeFileSync(path.join(s.data, "profiles", id, "Cookies"), "secret");
    const del = await s.api(`/api/accounts/${id}/delete`, { method: "POST", body: {} });
    ok(del.status === 200 && !existsSync(path.join(s.data, "profiles", id)), "delete erases profile");
    // downloads: symlink refused, real file streamed
    mkdirSync(path.join(s.data, "downloads"), { recursive: true });
    writeFileSync(path.join(s.data, "downloads", "real.txt"), "hello-download");
    writeFileSync(path.join(s.data, "secret.txt"), "topsecret");
    symlinkSync(path.join(s.data, "secret.txt"), path.join(s.data, "downloads", "link.txt"));
    const list = await s.api("/api/downloads");
    ok(list.json.some((f) => f.name === "real.txt") && !list.json.some((f) => f.name === "link.txt"),
      "symlink not listed");
    ok((await s.api("/api/downloads/file?name=link.txt")).status === 403, "symlink download 403");
    const dl = await s.api("/api/downloads/file?name=real.txt");
    ok(dl.status === 200 && dl.text === "hello-download", "download content");
    ok(dl.headers.get("content-length") === "14", "download streamed with length");
    // state file mode 0600 after a save
    await s.api("/api/accounts", { method: "POST", body: { name: "Mode" } });
    await new Promise((r) => setTimeout(r, 600));
    ok((statSync(path.join(s.data, "state.json")).mode & 0o777) === 0o600, "state.json 0600");
    // auth rate limit: 10 wrong logins -> 429
    let last = 0;
    for (let i = 0; i < 12; i++)
      last = (await s.api("/api/login", { method: "POST", token: null, body: { token: "wrong-wrong-wrong" } })).status;
    ok(last === 429, "login rate limited");
  } finally { await s.stop(); }
}

// ---- server: corrupt state backed up, never overwritten ----
{
  const s = await boot({ seed: (data) => writeFileSync(path.join(data, "state.json"), "{corrupt!!") });
  try {
    const st = await s.api("/api/state");
    ok(st.status === 200 && st.json.accounts.length === 0, "corrupt state -> fresh start");
    await s.api("/api/accounts", { method: "POST", body: { name: "After" } });
    await new Promise((r) => setTimeout(r, 600));
    const backups = readdirSync(s.data).filter((f) => f.startsWith("state.json.corrupt-"));
    ok(backups.length === 1, "corrupt backup exists");
    ok(readFileSync(path.join(s.data, backups[0]), "utf8") === "{corrupt!!", "backup content preserved");
    ok(JSON.parse(readFileSync(path.join(s.data, "state.json"), "utf8")).accounts.length === 1,
      "new state written beside backup");
  } finally { await s.stop(); }
}

// ---- server: Full CRUD ----
{
  const s = await boot({ edition: "full" });
  try {
    const created = await s.api("/api/projects", { method: "POST", body: { name: "P1", text: "note" } });
    ok(created.status === 201 && created.json.item.name === "P1", "full project create");
    const pid = created.json.item.id;
    const edited = await s.api(`/api/projects/${pid}`, { method: "POST", body: { name: "P1b", text: "note2" } });
    ok(edited.json.projects[0].name === "P1b" && edited.json.projects[0].text === "note2", "full project edit");
    const prompt = await s.api("/api/prompts", { method: "POST", body: { name: "Pr", text: "do x" } });
    ok(prompt.status === 201, "full prompt create");
    ok((await s.api("/api/broadcast", { method: "POST", body: { text: "hello all" } })).json.broadcast === "hello all",
      "broadcast save");
    ok((await s.api("/api/roomchat", { method: "POST", body: { url: "http://insecure.example" } })).status === 400,
      "roomchat http refused");
    ok((await s.api("/api/roomchat", { method: "POST", body: { url: "https://example.com/room" } })).json.roomchat.url
      === "https://example.com/room", "roomchat https saved");
    const del = await s.api(`/api/projects/${pid}/delete`, { method: "POST", body: {} });
    ok(del.json.projects.length === 0, "full project delete");
    ok((await s.api(`/api/projects/${pid}/delete`, { method: "POST", body: {} })).status === 404,
      "delete missing 404");
    const st = await s.api("/api/state");
    ok(st.json.broadcast === "hello all" && st.json.prompts.length === 1, "full state surfaces features");
  } finally { await s.stop(); }
}

console.log(`server-domain-c: ${n} checks passed`);
