// Muse Deck headless server editions — Slim + Full for VPS/LXC/
// container. No GUI/display: accounts run in headless Chromium,
// you drive everything from a light web dashboard in your browser.
// Auto-approve ALL runs continuously while an account is awake.
import { createServer } from "node:http";
import { readFile, mkdir, readdir, lstat, rename, rm, open, chmod } from "node:fs/promises";
import { existsSync, createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Engine } from "./engine.mjs";
import { editionOf, featureAllowed, tokenMatches, sanitizeId, sanitizeName,
  normalizeRoute, routeProofVerdict, validateIsolation, validateState,
  videoWindows, maxActiveOf, RateLimiter, clientKeyOf } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const EDITION = editionOf();
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const DATA = process.env.MUSE_DECK_DATA || path.join(here, "..", "data-server");
const TOKEN = process.env.MUSE_DECK_ADMIN_TOKEN || "";
if (TOKEN && TOKEN.length < 16) { console.error("MUSE_DECK_ADMIN_TOKEN too short (min 16 chars)."); process.exit(1); }
if (!TOKEN && process.env.MUSE_DECK_ALLOW_NO_AUTH !== "1") {
  console.error("Refusing to start: set MUSE_DECK_ADMIN_TOKEN (dashboard controls logged-in accounts).");
  process.exit(1);
}
const log = (...a) => console.log(new Date().toISOString(), ...a);
const engine = new Engine({ dataDir: DATA, maxActive: maxActiveOf(), log });
const authLimiter = new RateLimiter({ max: 10, windowMs: 5 * 60_000 });

const statePath = path.join(DATA, "state.json");
let state = { accounts: [], route: { mode: "blocked" }, routeProof: null,
  approveLog: [], downloads: [], projects: [], prompts: [], broadcast: "", roomchat: {} };
let saveBlocked = false; // corrupt state we could not back up: never overwrite it
async function loadState() {
  await mkdir(DATA, { recursive: true, mode: 0o700 });
  await chmod(DATA, 0o700).catch(() => {});
  if (!existsSync(statePath)) return;
  let parsed = null, problem = null;
  try { parsed = JSON.parse(await readFile(statePath, "utf8")); }
  catch (e) { problem = `unparseable (${e.message})`; }
  if (!problem) {
    const v = validateState(parsed);
    if (v.error) problem = v.error; else state = v.state;
  }
  if (problem) {
    // Corrupt state: move it aside as a timestamped backup BEFORE
    // any save can touch it. If the backup rename fails, saving is
    // disabled entirely — overwriting the only copy is never OK.
    const backup = `${statePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    try {
      await rename(statePath, backup);
      log(`state.json corrupt (${problem}) — backed up to ${backup}, starting fresh`);
    } catch (e) {
      saveBlocked = true;
      log(`state.json corrupt (${problem}) and backup failed (${e.message}) — saving DISABLED so the file is never overwritten`);
    }
  } else {
    await chmod(statePath, 0o600).catch(() => {}); // holds route secrets
  }
}
// Serialised atomic saves: concurrent save() calls queue instead
// of racing on one tmp path; tmp is unique + owner-only.
let saveChain = Promise.resolve(), saveTimer = null;
function save() {
  if (saveBlocked) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { flushSave(); }, 200);
}
function flushSave() {
  if (saveBlocked) return Promise.resolve();
  const snapshot = JSON.stringify(state, null, 1);
  saveChain = saveChain.then(async () => {
    const tmp = `${statePath}.tmp-${randomBytes(4).toString("hex")}`;
    try {
      const fh = await open(tmp, "wx", 0o600);
      await fh.writeFile(snapshot); await fh.sync(); await fh.close();
      await rename(tmp, statePath); // atomic: crash never truncates state
      await chmod(statePath, 0o600).catch(() => {});
    } catch (e) { log("save failed", e.message); await rm(tmp, { force: true }).catch(() => {}); }
  });
  return saveChain;
}
/** Whitelisted account view: never echo clips/raw stored fields. */
function publicAccount(a) {
  return { id: a.id, name: a.name, autoApprove: a.autoApprove,
    isolation: a.isolation, usage: a.usage, createdAt: a.createdAt,
    awake: engine.isAwake(a.id), status: engine.status(a.id),
    video: videoWindows((a.clips || []).filter((c) => Date.now() - c.at < 7 * 86400e3)) };
}
function onEvent(ev) {
  const acct = state.accounts.find((a) => a.id === ev.accountId);
  if (ev.type === "usage" && acct) {
    if (acct.usage?.weeklyLeftPct === ev.weeklyLeftPct && acct.usage?.bonus === ev.bonus) return;
    acct.usage = { weeklyLeftPct: ev.weeklyLeftPct, bonus: ev.bonus, at: Date.now() };
  }
  if (ev.type === "video" && acct) {
    (acct.clips ||= []).push({ at: ev.at, seconds: ev.seconds });
    acct.clips = acct.clips.filter((c) => Date.now() - c.at < 7 * 86400e3).slice(-500);
  }
  if (ev.type === "auto-approve") { state.approveLog.unshift(ev); state.approveLog = state.approveLog.slice(0, 200); }
  if (ev.type === "download") { state.downloads.unshift(ev); state.downloads = state.downloads.slice(0, 200); }
  if (ev.type.endsWith("error")) log(ev.type, ev.accountId, ev.error);
  save();
}
async function directIp() {
  try {
    const r = await fetch("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(10000) });
    return (await r.json()).ip || null;
  } catch { return null; }
}
let proxyUrl = null;
// One lock for route applies + monitor: two applies (or an apply
// racing the monitor's sleep-all) must never interleave.
let routeChain = Promise.resolve();
function routeLocked(fn) {
  const run = routeChain.then(fn, fn);
  routeChain = run.catch(() => {});
  return run;
}
// Per-account lock for wake/sleep/delete: a wake racing a delete
// used to launch (recreating the profile) after the delete had
// slept + erased it, resurrecting a deleted account's session.
// Wake holds the lock only for check+reserve (engine.wake
// reserves synchronously; the launch itself is awaited outside
// so a queued sleep/delete can still cancel it), sleep/delete
// hold it until the profile is really down/gone.
const accountChains = new Map();
function accountLocked(id, fn) {
  const prev = accountChains.get(id) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  accountChains.set(id, tail);
  tail.then(() => {
    if (accountChains.get(id) === tail) accountChains.delete(id);
  });
  return run;
}
function applyRoute(route) {
  // Gate closes synchronously, before queueing: a wake racing the
  // apply must see "not proven", not the stale proof.
  state.routeProof = null;
  return routeLocked(async () => {
    state.route = route.mode === "wireguard" ? { mode: "wireguard", conf: route.conf }
      : route.mode === "proxy" ? { mode: "proxy", url: route.url } : route;
    proxyUrl = null;
    try {
      await engine.sleepAll(); // route change: nothing keeps the old exit; waits for launches too
      if (route.mode === "proxy") { proxyUrl = route.url; await engine.stopWireproxy(); }
      else if (route.mode === "wireguard") proxyUrl = await engine.startWireproxy(route.conf);
      else await engine.stopWireproxy();
    } catch (e) {
      // Fail-closed: proof stays null, accounts stay asleep, and
      // the attempted route is persisted so a restart re-proves
      // (and re-fails) honestly instead of reviving the old one.
      proxyUrl = null; save();
      throw e;
    }
    const [direct, exit] = [await directIp(), proxyUrl ? await engine.proveExitIp(proxyUrl) : null];
    state.routeProof = { ...routeProofVerdict({ mode: route.mode, directIp: direct, exitIp: exit }),
      directIp: direct, exitIp: exit, at: Date.now() };
    log("route", route.mode, state.routeProof.ok ? "proven" : `BLOCKED: ${state.routeProof.reason}`);
    save();
    return state.routeProof;
  });
}
// Monitor: a route that stops proving closes every account
// (fail-closed) instead of leaking on the direct IP. Errors are
// caught and logged — a flaky probe must never crash the host.
let monitorBusy = false;
setInterval(async () => {
  if (monitorBusy) return; monitorBusy = true;
  try {
    if (!proxyUrl || !state.routeProof?.ok) return;
    await routeLocked(async () => {
      if (!proxyUrl || !state.routeProof?.ok) return; // re-check under lock
      const exit = await engine.proveExitIp(proxyUrl);
      const verdict = routeProofVerdict({ mode: state.route.mode, directIp: state.routeProof.directIp, exitIp: exit });
      if (!verdict.ok) {
        log("route proof lost — sleeping all accounts:", verdict.reason);
        state.routeProof = { ...verdict, directIp: state.routeProof.directIp, exitIp: exit, at: Date.now() };
        await engine.sleepAll(); save();
      }
    });
  } catch (e) { log("route monitor error (accounts unchanged):", e.message); }
  finally { monitorBusy = false; }
}, 60000).unref();

function json(res, code, body, extraHeaders = {}) {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", ...extraHeaders });
  res.end(JSON.stringify(body));
}
class HttpError extends Error { constructor(code, message) { super(message); this.code = code; } }
async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new HttpError(413, "body too large (max 1 MB)");
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw new HttpError(400, "body is not valid JSON"); }
}
function cookieToken(req) {
  const cookie = (req.headers.cookie || "").match(/(?:^|;\s*)md_token=([^;]+)/)?.[1];
  try { return decodeURIComponent(cookie || ""); } catch { return ""; }
}
function authed(req) {
  if (!TOKEN) return true;
  const h = req.headers.authorization || "";
  return tokenMatches(h.replace(/^Bearer\s+/i, ""), TOKEN) || tokenMatches(cookieToken(req), TOKEN);
}
function sessionCookie(req, value, maxAge) {
  // HttpOnly always (JS never reads it); Secure whenever the
  // request arrived over TLS (direct or via a trusted proxy
  // header) or the operator forces it. Plain-http localhost
  // cannot carry Secure or the cookie would never stick.
  const secure = process.env.MUSE_DECK_COOKIE_SECURE === "1"
    || req.socket.encrypted
    || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
  return `md_token=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  const clientKey = clientKeyOf(
    { remoteAddress: req.socket.remoteAddress,
      forwardedFor: req.headers["x-forwarded-for"] },
    process.env.MUSE_DECK_TRUST_PROXY === "1");
  try {
    if (p === "/healthz") return json(res, 200, { ok: true, edition: EDITION });
    if (p === "/" || p === "/index.html") {
      const html = await readFile(path.join(here, "public", "index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
        "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob:; frame-ancestors 'none'",
        "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      return res.end(html);
    }
    if (!p.startsWith("/api/")) return json(res, 404, { error: "not found" });
    if (req.method === "POST") {
      const origin = req.headers.origin;
      if (origin) {
        let originHost = null;
        try { originHost = new URL(origin).host; } catch { /* fall through to 403 */ }
        if (originHost !== req.headers.host)
          return json(res, 403, { error: "cross-origin request refused" });
      }
      if (!String(req.headers["content-type"] || "").includes("application/json"))
        return json(res, 415, { error: "application/json required" });
    }
    const body = req.method === "POST" ? (await readBody(req)) || {} : {};
    if (typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "JSON object body required");

    if (p === "/api/login" && req.method === "POST") {
      const wait = authLimiter.retryAfterMs(clientKey);
      if (wait > 0) return json(res, 429, { error: "too many failed logins — wait and retry" },
        { "retry-after": String(Math.ceil(wait / 1000)) });
      if (!TOKEN || tokenMatches(String(body.token || ""), TOKEN)) {
        authLimiter.succeed(clientKey);
        return json(res, 200, { ok: true }, { "set-cookie": sessionCookie(req, TOKEN, 30 * 86400) });
      }
      authLimiter.fail(clientKey);
      return json(res, 401, { error: "wrong admin token" });
    }
    if (p === "/api/logout" && req.method === "POST")
      return json(res, 200, { ok: true }, { "set-cookie": sessionCookie(req, "", 0) });

    if (!authed(req)) {
      const wait = authLimiter.retryAfterMs(clientKey);
      if (wait > 0) return json(res, 429, { error: "too many failed logins — wait and retry" },
        { "retry-after": String(Math.ceil(wait / 1000)) });
      // Only count presented Bearer guesses (and /api/login
      // above). A stale cookie auto-sent by the dashboard every
      // 15s must not lock the owner out after a token rotation.
      if (req.headers.authorization) authLimiter.fail(clientKey);
      return json(res, 401, { error: "admin token required" });
    }
    const seg = p.split("/").filter(Boolean); // api, ...
    const method = (allowed) => {
      if (!allowed.includes(req.method)) throw new HttpError(405, `${req.method} not allowed here`);
    };

    if (p === "/api/state") {
      method(["GET"]);
      return json(res, 200, {
        edition: EDITION, engineAvailable: engine.available, maxActive: engine.maxActive,
        route: { mode: state.route.mode }, routeProof: state.routeProof,
        accounts: state.accounts.map(publicAccount),
        approveLog: state.approveLog.slice(0, 50),
        downloads: state.downloads.slice(0, 50).map(({ path: _p, ...d }) => d),
        ...(EDITION === "full" ? { projects: state.projects, prompts: state.prompts,
          broadcast: state.broadcast, roomchat: state.roomchat } : {}),
      });
    }
    if (p === "/api/route") {
      method(["POST"]);
      const route = normalizeRoute(body);
      if (route.error) return json(res, 400, { error: route.error });
      return json(res, 200, { proof: await applyRoute(route) });
    }
    if (p === "/api/accounts") {
      method(["POST"]);
      const name = sanitizeName(body.name);
      if (!name) return json(res, 400, { error: "name required" });
      const iso = validateIsolation(body);
      if (iso.error) return json(res, 400, { error: iso.error });
      let id = sanitizeId(body.id || name) || randomBytes(4).toString("hex");
      if (state.accounts.some((a) => a.id === id)) id = `${id}-${randomBytes(2).toString("hex")}`;
      const acct = { id, name, autoApprove: body.autoApprove !== false,
        isolation: iso.value, clips: [], usage: null, createdAt: Date.now() };
      state.accounts.push(acct); save();
      return json(res, 201, publicAccount(acct));
    }
    if (seg[1] === "accounts" && seg[2]) {
      const acct = state.accounts.find((a) => a.id === seg[2]);
      if (!acct) return json(res, 404, { error: "no such account" });
      const action = seg[3];
      if (action === "wake") {
        method(["POST"]);
        // Check + reserve under the per-account lock, re-checking
        // existence and route proof at execution time: a wake
        // queued behind a delete/route-change must not resurrect
        // the account or launch on a stale proof. The launch
        // promise is wrapped so the lock releases before it
        // settles (a queued sleep can still cancel the launch).
        const reserved = await accountLocked(acct.id, async () => {
          if (!state.accounts.some((a) => a.id === acct.id))
            throw new HttpError(404, "no such account");
          if (!state.routeProof?.ok)
            throw new HttpError(409, `route not proven (fail-closed): ${state.routeProof?.reason || "set a route first"}`);
          return { promise: engine.wake(acct, proxyUrl, onEvent) };
        });
        await reserved.promise;
        return json(res, 200, publicAccount(acct));
      }
      if (action === "sleep") {
        method(["POST"]);
        await accountLocked(acct.id, () => engine.sleep(acct.id));
        return json(res, 200, publicAccount(acct));
      }
      if (action === "auto-approve") {
        method(["POST"]);
        if (typeof body.enabled !== "boolean") return json(res, 400, { error: "enabled (boolean) required" });
        acct.autoApprove = body.enabled; save(); return json(res, 200, publicAccount(acct));
      }
      if (action === "screenshot") {
        method(["GET"]);
        const png = await engine.screenshot(acct.id);
        if (!png) return json(res, 409, { error: `account ${engine.status(acct.id)} or screenshot failed` });
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        return res.end(png);
      }
      if (action === "interact") {
        method(["POST"]);
        try { await engine.interact(acct.id, body); }
        catch (e) {
          const code = /sleeping|launching/.test(e.message) ? 409 : 400;
          return json(res, code, { error: e.message });
        }
        return json(res, 200, { ok: true });
      }
      if (action === "delete") {
        method(["POST"]);
        // Whole delete under the per-account lock: no wake can
        // reserve/launch between sleep, profile erase, and the
        // state drop (that race resurrected deleted profiles).
        await accountLocked(acct.id, async () => {
          if (!state.accounts.some((a) => a.id === acct.id))
            throw new HttpError(404, "no such account");
          await engine.sleep(acct.id); // waits out launch + close
          // Erase the login profile FIRST; only drop the account
          // once the profile is really gone, so a failure is
          // retryable and the copy ("profile erased") stays true.
          await rm(path.join(DATA, "profiles", acct.id), { recursive: true, force: true });
          state.accounts = state.accounts.filter((a) => a.id !== acct.id);
          state.approveLog = state.approveLog.filter((l) => l.accountId !== acct.id);
          save();
        });
        return json(res, 200, { ok: true, note: "account removed and login profile erased from disk" });
      }
      return json(res, 404, { error: "unknown account action" });
    }
    if (p === "/api/sleep-all") { method(["POST"]); await engine.sleepAll(); return json(res, 200, { ok: true }); }
    if (p === "/api/downloads") {
      method(["GET"]);
      const dir = path.join(DATA, "downloads");
      const files = existsSync(dir) ? await readdir(dir) : [];
      const list = [];
      for (const f of files) {
        const s = await lstat(path.join(dir, f)).catch(() => null);
        if (s?.isFile()) list.push({ name: f, size: s.size, at: s.mtimeMs }); // symlinks/dirs never listed
      }
      return json(res, 200, list.sort((a, b) => b.at - a.at).slice(0, 100));
    }
    if (seg[1] === "downloads" && seg[2] === "file") {
      method(["GET"]);
      const name = path.basename(url.searchParams.get("name") || "");
      if (!name) return json(res, 400, { error: "name required" });
      const file = path.join(DATA, "downloads", name);
      const s = await lstat(file).catch(() => null);
      if (!s) return json(res, 404, { error: "no such download" });
      if (!s.isFile()) return json(res, 403, { error: "not a regular file (symlinks are refused)" });
      const safe = name.replace(/["\r\n]/g, "_");
      res.writeHead(200, { "content-type": "application/octet-stream",
        "content-length": s.size,
        "content-disposition": `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "x-content-type-options": "nosniff" });
      // Streamed, never buffered whole — with an error handler:
      // a file deleted/truncated mid-stream (or a disk error)
      // emitted an unhandled 'error' that crashed the process.
      const stream = createReadStream(file);
      stream.on("error", (e) => {
        log("download stream error", name, e.message);
        if (!res.headersSent) json(res, 500, { error: "download failed while reading the file" });
        else res.destroy();
      });
      res.on("close", () => stream.destroy()); // client gone: stop reading
      return stream.pipe(res);
    }
    // Full-edition areas; Slim removed them entirely.
    const feature = seg[1];
    if (["projects", "prompts", "broadcast", "roomchat"].includes(feature)) {
      if (!featureAllowed(EDITION, feature))
        return json(res, 404, { error: `${feature} is not part of the Slim edition` });
      if (feature === "broadcast" || feature === "roomchat") {
        if (req.method === "POST") {
          if (feature === "broadcast") state.broadcast = String(body.text || "").slice(0, 4000);
          else {
            const rawUrl = String(body.url || "").trim();
            if (rawUrl) {
              let u; try { u = new URL(rawUrl); } catch { return json(res, 400, { error: "roomchat URL invalid" }); }
              if (u.protocol !== "https:") return json(res, 400, { error: "roomchat URL must be https" });
            }
            state.roomchat = rawUrl ? { url: rawUrl.slice(0, 500) } : {};
          }
          save();
        } else method(["GET"]);
        return json(res, 200, { [feature]: state[feature] });
      }
      // projects / prompts: create, edit (POST /:id), delete (POST /:id/delete)
      if (req.method === "POST" && !seg[2]) {
        const item = { id: randomBytes(4).toString("hex"),
          name: sanitizeName(body.name) || "untitled",
          text: String(body.text || "").slice(0, 8000), at: Date.now() };
        state[feature].unshift(item); state[feature] = state[feature].slice(0, 200);
        save();
        return json(res, 201, { [feature]: state[feature], item });
      }
      if (req.method === "POST" && seg[2]) {
        const item = state[feature].find((i) => i.id === seg[2]);
        if (!item) return json(res, 404, { error: `no such ${feature.slice(0, -1)}` });
        if (seg[3] === "delete") state[feature] = state[feature].filter((i) => i.id !== item.id);
        else if (!seg[3]) {
          item.name = sanitizeName(body.name) || item.name;
          item.text = String(body.text ?? item.text).slice(0, 8000);
          item.at = Date.now();
        } else return json(res, 404, { error: "unknown action" });
        save();
        return json(res, 200, { [feature]: state[feature] });
      }
      method(["GET"]);
      return json(res, 200, { [feature]: state[feature] });
    }
    return json(res, 404, { error: "not found" });
  } catch (e) {
    return json(res, e instanceof HttpError ? e.code : 500, { error: e.message });
  }
});

await loadState();
await engine.init();
if (state.route.mode !== "blocked") {
  // Re-prove on boot; accounts stay asleep until a human wakes
  // them or AUTO_WAKE=1, and only behind a proven route.
  await applyRoute(normalizeRoute(state.route)).catch((e) => log("route re-prove failed", e.message));
  if (process.env.MUSE_DECK_AUTO_WAKE === "1" && state.routeProof?.ok)
    for (const a of state.accounts.slice(0, engine.maxActive))
      engine.wake(a, proxyUrl, onEvent).catch((e) => log("auto-wake", a.id, e.message));
}
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    log(`${signal} — sleeping accounts, flushing state`);
    await engine.sleepAll().catch(() => {});
    await engine.stopWireproxy().catch(() => {});
    clearTimeout(saveTimer);
    await flushSave();
    process.exit(0);
  });
}
server.listen(PORT, HOST, () => log(
  `Muse Deck ${EDITION} headless on http://${HOST}:${PORT} (data ${DATA}, maxActive ${engine.maxActive})`));
