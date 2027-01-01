// Muse Deck headless server editions — Slim + Full for VPS/LXC/
// container. No GUI/display: accounts run in headless Chromium,
// you drive everything from a light web dashboard in your browser.
// Auto-approve ALL runs continuously while an account is awake.
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, readdir, stat, rename, rm, open } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Engine } from "./engine.mjs";
import { editionOf, featureAllowed, tokenMatches, sanitizeId, sanitizeName,
  normalizeRoute, routeProofVerdict, isolationOf, videoWindows, maxActiveOf } from "./lib.mjs";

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

const statePath = path.join(DATA, "state.json");
let state = { accounts: [], route: { mode: "blocked" }, routeProof: null,
  approveLog: [], downloads: [], projects: [], prompts: [], broadcast: "", roomchat: {} };
async function loadState() {
  await mkdir(DATA, { recursive: true });
  if (existsSync(statePath)) {
    try { state = { ...state, ...JSON.parse(await readFile(statePath, "utf8")) }; }
    catch { log("state.json unreadable — starting fresh, old file kept"); }
  }
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const tmp = statePath + ".tmp";
      const fh = await open(tmp, "w", 0o600);
      await fh.writeFile(JSON.stringify(state, null, 1)); await fh.sync(); await fh.close();
      await rename(tmp, statePath); // atomic: crash never truncates state
    } catch (e) { log("save failed", e.message); }
  }, 200);
}
function publicAccount(a) {
  const { ...rest } = a;
  return { ...rest, awake: engine.isAwake(a.id),
    video: videoWindows(a.clips || []) };
}
function onEvent(ev) {
  const acct = state.accounts.find((a) => a.id === ev.accountId);
  if (ev.type === "usage" && acct) {
    if (acct.usage?.weeklyLeftPct === ev.weeklyLeftPct && acct.usage?.bonus === ev.bonus) return;
    acct.usage = { weeklyLeftPct: ev.weeklyLeftPct, bonus: ev.bonus, at: Date.now() };
  }
  if (ev.type === "video" && acct) { (acct.clips ||= []).push({ at: ev.at, seconds: ev.seconds }); acct.clips = acct.clips.slice(-500); }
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
async function applyRoute(route) {
  state.routeProof = null; // gate closes BEFORE anything sleeps/wakes
  state.route = route.mode === "wireguard" ? { mode: "wireguard", conf: route.conf } : route;
  proxyUrl = null;
  await engine.sleepAll(); // route change: nothing keeps the old exit
  if (route.mode === "proxy") proxyUrl = route.url;
  if (route.mode === "wireguard") proxyUrl = await engine.startWireproxy(route.conf);
  if (route.mode !== "proxy" && route.mode !== "wireguard") await engine.stopWireproxy();
  const [direct, exit] = [await directIp(), proxyUrl ? await engine.proveExitIp(proxyUrl) : null];
  state.routeProof = { ...routeProofVerdict({ mode: route.mode, directIp: direct, exitIp: exit }),
    directIp: direct, exitIp: exit, at: Date.now() };
  log("route", route.mode, state.routeProof.ok ? "proven" : `BLOCKED: ${state.routeProof.reason}`);
  save();
  return state.routeProof;
}
// Monitor: a route that stops proving closes every account
// (fail-closed) instead of leaking on the direct IP.
let monitorBusy = false;
setInterval(async () => {
  if (monitorBusy) return; monitorBusy = true;
  try {
  if (!proxyUrl || !state.routeProof?.ok) return;
  const exit = await engine.proveExitIp(proxyUrl);
  const verdict = routeProofVerdict({ mode: state.route.mode, directIp: state.routeProof.directIp, exitIp: exit });
  if (!verdict.ok) {
    log("route proof lost — sleeping all accounts:", verdict.reason);
    state.routeProof = { ...verdict, directIp: state.routeProof.directIp, exitIp: exit, at: Date.now() };
    await engine.sleepAll(); save();
  }
  } finally { monitorBusy = false; }
}, 60000).unref();

function json(res, code, body) {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 1_000_000) throw new Error("body too large"); chunks.push(c); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}
function authed(req) {
  if (!TOKEN) return true;
  const h = req.headers.authorization || "";
  const cookie = (req.headers.cookie || "").match(/(?:^|;\s*)md_token=([^;]+)/)?.[1];
  let decoded = "";
  try { decoded = decodeURIComponent(cookie || ""); } catch { return false; }
  return tokenMatches(h.replace(/^Bearer\s+/i, ""), TOKEN) || tokenMatches(decoded, TOKEN);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    if (p === "/" || p === "/index.html") {
      const html = await readFile(path.join(here, "public", "index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
        "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob:; frame-ancestors 'none'",
        "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      return res.end(html);
    }
    if (!p.startsWith("/api/")) return json(res, 404, { error: "not found" });
    if (!authed(req)) return json(res, 401, { error: "admin token required" });
    if (req.method === "POST") {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host)
        return json(res, 403, { error: "cross-origin request refused" });
      if (!String(req.headers["content-type"] || "").includes("application/json"))
        return json(res, 415, { error: "application/json required" });
    }
    const body = req.method === "POST" ? (await readBody(req)) || {} : {};
    const seg = p.split("/").filter(Boolean); // api, ...

    if (p === "/api/state") return json(res, 200, {
      edition: EDITION, engineAvailable: engine.available, maxActive: engine.maxActive,
      route: { mode: state.route.mode }, routeProof: state.routeProof,
      accounts: state.accounts.map(publicAccount),
      approveLog: state.approveLog.slice(0, 50),
      downloads: state.downloads.slice(0, 50).map(({ path: _p, ...d }) => d),
      ...(EDITION === "full" ? { projects: state.projects, prompts: state.prompts,
        broadcast: state.broadcast, roomchat: state.roomchat } : {}),
    });
    if (p === "/api/route" && req.method === "POST") {
      const route = normalizeRoute(body);
      if (route.error) return json(res, 400, { error: route.error });
      return json(res, 200, { proof: await applyRoute(route) });
    }
    if (p === "/api/accounts" && req.method === "POST") {
      const name = sanitizeName(body.name);
      if (!name) return json(res, 400, { error: "name required" });
      let id = sanitizeId(body.id || name) || randomBytes(4).toString("hex");
      if (state.accounts.some((a) => a.id === id)) id = `${id}-${randomBytes(2).toString("hex")}`;
      const acct = { id, name, autoApprove: body.autoApprove !== false,
        isolation: isolationOf(body), clips: [], usage: null, createdAt: Date.now() };
      state.accounts.push(acct); save();
      return json(res, 201, publicAccount(acct));
    }
    if (seg[1] === "accounts" && seg[2]) {
      const acct = state.accounts.find((a) => a.id === seg[2]);
      if (!acct) return json(res, 404, { error: "no such account" });
      const action = seg[3];
      if (action === "wake" && req.method === "POST") {
        if (!state.routeProof?.ok)
          return json(res, 409, { error: `route not proven (fail-closed): ${state.routeProof?.reason || "set a route first"}` });
        await engine.wake(acct, proxyUrl, onEvent);
        return json(res, 200, publicAccount(acct));
      }
      if (action === "sleep" && req.method === "POST") { await engine.sleep(acct.id); return json(res, 200, publicAccount(acct)); }
      if (action === "auto-approve" && req.method === "POST") {
        acct.autoApprove = !!body.enabled; save(); return json(res, 200, publicAccount(acct));
      }
      if (action === "screenshot") {
        const png = await engine.screenshot(acct.id);
        if (!png) return json(res, 409, { error: "account sleeping or screenshot failed" });
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        return res.end(png);
      }
      if (action === "interact" && req.method === "POST") {
        await engine.interact(acct.id, body); return json(res, 200, { ok: true });
      }
      if (action === "delete" && req.method === "POST") {
        await engine.sleep(acct.id);
        state.accounts = state.accounts.filter((a) => a.id !== acct.id); save();
        await rm(path.join(DATA, "profiles", acct.id), { recursive: true, force: true });
        return json(res, 200, { ok: true, note: "login profile erased from disk" });
      }
    }
    if (p === "/api/sleep-all" && req.method === "POST") { await engine.sleepAll(); return json(res, 200, { ok: true }); }
    if (p === "/api/downloads") {
      const dir = path.join(DATA, "downloads");
      const files = existsSync(dir) ? await readdir(dir) : [];
      const list = [];
      for (const f of files) {
        const s = await stat(path.join(dir, f)).catch(() => null);
        if (s) list.push({ name: f, size: s.size, at: s.mtimeMs });
      }
      return json(res, 200, list.sort((a, b) => b.at - a.at).slice(0, 100));
    }
    if (seg[1] === "downloads" && seg[2] === "file" && url.searchParams.get("name")) {
      const name = path.basename(url.searchParams.get("name"));
      const file = path.join(DATA, "downloads", name);
      if (!existsSync(file)) return json(res, 404, { error: "no such download" });
      const data = await readFile(file);
      res.writeHead(200, { "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${name.replace(/"/g, "")}"`,
        "x-content-type-options": "nosniff" });
      return res.end(data);
    }
    // Full-edition areas; Slim removed them entirely.
    const feature = seg[1];
    if (["projects", "prompts", "broadcast", "roomchat"].includes(feature)) {
      if (!featureAllowed(EDITION, feature))
        return json(res, 404, { error: `${feature} is not part of the Slim edition` });
      if (req.method === "POST") {
        if (feature === "broadcast") state.broadcast = String(body.text || "").slice(0, 4000);
        else if (feature === "roomchat") state.roomchat = { url: String(body.url || "").slice(0, 500) };
        else {
          const item = { id: randomBytes(4).toString("hex"),
            name: sanitizeName(body.name) || "untitled",
            text: String(body.text || "").slice(0, 8000), at: Date.now() };
          state[feature].unshift(item); state[feature] = state[feature].slice(0, 200);
        }
        save();
      }
      return json(res, 200, { [feature]: state[feature] });
    }
    return json(res, 404, { error: "not found" });
  } catch (e) { return json(res, 500, { error: e.message }); }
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
server.listen(PORT, HOST, () => log(
  `Muse Deck ${EDITION} headless on http://${HOST}:${PORT} (data ${DATA}, maxActive ${engine.maxActive})`));
