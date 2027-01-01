// Headless browser engine: one persistent Chromium context per
// awake account, no GUI/display anywhere. Playwright-core drives
// the system Chromium (Docker/LXC image installs both); without
// it the dashboard still runs and accounts report the gap honestly.
import { spawn } from "node:child_process";
import { mkdir, writeFile, readdir, stat, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { decideCard, cardFingerprint, parseUsage, safeDownloadName, VideoTracker } from "./lib.mjs";

export function proxyOption(url) {
  const u = new URL(url);
  const server = `${u.protocol}//${u.hostname}${u.port ? ":" + u.port : ""}`;
  const opt = { server };
  if (u.username) opt.username = decodeURIComponent(u.username);
  if (u.password) opt.password = decodeURIComponent(u.password);
  return opt;
}
const FINDER = `(() => {
  const out = [];
  const seen = new Set();
  const roots = [...document.querySelectorAll('[data-testid="hatch-inline-approval-card"]')];
  for (const root of roots) {
    const buttons = [...root.querySelectorAll('button')].filter(b => !b.disabled && b.getClientRects().length);
    if (!buttons.length) continue;
    out.push({ marked: true, text: (root.innerText || '').slice(0, 4000),
      buttons: buttons.map(b => (b.innerText || b.getAttribute('aria-label') || '').trim()) });
  }
  {
    // Unmarked cards too, even beside marked ones: browser
    // upload/permission trios (Allow once / Always allow /
    // Deny, ID: Izinkan sekali / Selalu izinkan / Tolak)
    // render without the approval testid.
    for (const b of document.querySelectorAll('button, [role="button"]')) {
      if (b.disabled || !b.getClientRects().length) continue;
      if (b.closest('[data-testid="hatch-inline-approval-card"]')) continue;
      const label = (b.textContent || b.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ');
      if (!/^(allow once|approve once|izinkan sekali|setujui sekali|always allow|selalu izinkan|allow|approve|izinkan|setujui)\b/i.test(label)) continue;
      let el = b;
      for (let i = 0; i < 6 && el.parentElement; i++) {
        el = el.parentElement;
        const btns = [...el.querySelectorAll('button, [role="button"]')]
          .filter(x => !x.disabled && x.getClientRects().length);
        if (btns.length > 8) break;
        const labels = btns.map(x => (x.textContent || x.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' '));
        if (labels.some(l => /^(deny|reject|cancel|tolak|batalkan|batal)\b/i.test(l))) {
          const text = (el.innerText || '').slice(0, 4000);
          if (!seen.has(text)) { seen.add(text); out.push({ marked: false, text, buttons: labels }); }
          break;
        }
      }
    }
  }
  const body = document.body ? document.body.innerText : '';
  const videos = [...document.querySelectorAll('video')].map(v => ({ seconds: Number.isFinite(v.duration) ? v.duration : null }));
  return { cards: out.slice(-20), usageText: body.slice(0, 20000), videos: videos.slice(0, 200), path: location.pathname,
    url: location.href, title: document.title };
})()`;

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/** Pick a currently-free loopback port. A fixed SOCKS port let a
 *  squatter process already listening there fake wireproxy
 *  readiness: the connect probe succeeded against the squatter
 *  even though our child died on bind, and traffic then exited
 *  through whatever the squatter was. A fresh ephemeral port per
 *  start plus the SOCKS5 handshake below makes readiness proof
 *  belong to this child. */
export function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** SOCKS5 no-auth greeting probe: resolves true only when the
 *  listener answers 05 00 to 05 01 00. A plain TCP squatter (or
 *  an HTTP server) never does. */
export function socks5Handshake(port, host = "127.0.0.1", timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = net.connect(port, host);
    let done = false;
    const finish = (v) => { if (!done) { done = true; sock.destroy(); resolve(v); } };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once("error", () => finish(false));
    sock.once("connect", () => sock.write(Buffer.from([0x05, 0x01, 0x00])));
    sock.once("data", (d) => finish(d.length >= 2 && d[0] === 0x05 && d[1] === 0x00));
  });
}

export class Engine {
  constructor({ dataDir, maxActive, log, playwright = undefined }) {
    this.dataDir = dataDir; this.maxActive = maxActive; this.log = log;
    this.contexts = new Map(); // id -> entry (launching/awake/closing)
    this.clicked = new Map(); this.generation = 0;
    this.sleepAllPromise = null; // wake waits out an in-flight sleep-all
    this.wireproxy = null;
    this.wireproxyChain = Promise.resolve(); // serialises start/stop
    this.playwright = playwright === undefined ? null : playwright;
    this.probed = playwright !== undefined; // injected = test double
    this.chromiumOk = false;
    this.downloadsMaxBytes = Math.max(1, Number(process.env.MUSE_DECK_DOWNLOADS_MAX_MB || 512)) * 1024 * 1024;
    this.downloadMaxFileBytes = Math.max(1, Number(process.env.MUSE_DECK_DOWNLOAD_MAX_FILE_MB || 256)) * 1024 * 1024;
  }
  /** Probe honestly: playwright-core importable is NOT enough —
   *  the Chromium binary must exist and answer --version, or the
   *  dashboard would claim "engine available" and every wake fail. */
  async init() {
    if (!this.playwright) {
      try { this.playwright = await import("playwright-core"); }
      catch { this.log("playwright-core not installed — dashboard only, accounts cannot wake"); return false; }
    }
    if (this.probed) { this.chromiumOk = true; return true; }
    const exe = process.env.CHROMIUM_PATH
      || (() => { try { return this.playwright.chromium.executablePath(); } catch { return null; } })();
    if (!exe || !existsSync(exe)) {
      this.log(`Chromium binary not found (${exe || "no path"}) — dashboard only, accounts cannot wake`);
      return false;
    }
    this.chromiumOk = await new Promise((resolve) => {
      const child = spawn(exe, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(false); }, 10000);
      child.on("error", () => { clearTimeout(timer); resolve(false); });
      child.on("exit", (code) => { clearTimeout(timer); resolve(code === 0); });
    });
    if (!this.chromiumOk) this.log(`Chromium at ${exe} did not answer --version — accounts cannot wake`);
    this.probed = true;
    return this.available;
  }
  get available() { return !!this.playwright && this.chromiumOk; }

  /** Serialise wireproxy start/stop: two route applies racing used
   *  to orphan a process still holding the SOCKS port (and the old
   *  exit) while the new one failed to bind. */
  #wireproxyLocked(fn) {
    const run = this.wireproxyChain.then(fn, fn);
    this.wireproxyChain = run.catch(() => {});
    return run;
  }
  async startWireproxy(conf) {
    return this.#wireproxyLocked(async () => {
      await this.#stopWireproxyLocked();
      const dir = path.join(this.dataDir, "route");
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const confPath = path.join(dir, "wireproxy.conf");
      const port = await pickFreePort();
      const socks = `127.0.0.1:${port}`;
      const body = conf.replace(/\[Socks5\][\s\S]*?(?=\[|$)/gi, "")
        + `\n[Socks5]\nBindAddress = ${socks}\n`;
      await writeFile(confPath, body, { mode: 0o600 });
      const bin = process.env.WIREPROXY_BIN || "wireproxy";
      const child = spawn(bin, ["-c", confPath], { stdio: ["ignore", "pipe", "pipe"] });
      this.wireproxy = child;
      let spawnError = null;
      child.on("error", (e) => { spawnError = e; this.log(`wireproxy failed: ${e.message}`); });
      child.stderr?.on("data", (d) => this.log("wireproxy:", String(d).trim().slice(0, 300)));
      // Wait until THIS child serves SOCKS5 on the fresh port:
      // a bare connect proved only that something listens (a
      // squatter on the old fixed port faked readiness while
      // our child died on bind). Handshake + child-alive after
      // it, or it is not proof.
      const deadline = Date.now() + 10000;
      for (;;) {
        if (spawnError) throw new Error(`wireproxy binary not available (${spawnError.message}) — install wireproxy or use a proxy route`);
        if (child.exitCode !== null) throw new Error("wireproxy exited — check the .conf");
        if (await socks5Handshake(port)) {
          if (spawnError || child.exitCode !== null)
            throw new Error("wireproxy exited — check the .conf");
          return `socks5://${socks}`;
        }
        if (Date.now() > deadline) {
          await this.#stopWireproxyLocked();
          throw new Error("wireproxy did not open its SOCKS port within 10s — check the .conf");
        }
        await sleepMs(200);
      }
    });
  }
  async #stopWireproxyLocked() {
    const child = this.wireproxy;
    this.wireproxy = null;
    if (!child || child.exitCode !== null) return;
    // Wait for actual exit (SIGTERM, grace, SIGKILL): returning
    // early left the old exit holding the port for the next start.
    await new Promise((resolve) => {
      const killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 3000);
      const doneTimer = setTimeout(() => { clearTimeout(killTimer); resolve(); }, 6000);
      child.once("exit", () => { clearTimeout(killTimer); clearTimeout(doneTimer); resolve(); });
      try { child.kill("SIGTERM"); } catch { clearTimeout(killTimer); clearTimeout(doneTimer); resolve(); }
    });
  }
  async stopWireproxy() { return this.#wireproxyLocked(() => this.#stopWireproxyLocked()); }

  async launchContext(account, proxyUrl) {
    const userDataDir = path.join(this.dataDir, "profiles", account.id);
    await mkdir(userDataDir, { recursive: true, mode: 0o700 });
    const context = await this.playwright.chromium.launchPersistentContext(userDataDir, {
      headless: true,
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
        "--mute-audio", "--disable-extensions", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic"],
      proxy: proxyUrl ? proxyOption(proxyUrl) : undefined,
      timezoneId: account.isolation.timezone,
      locale: account.isolation.locale,
      acceptDownloads: true,
      viewport: { width: 1280, height: 800 },
    });
    // WebRTC UDP would bypass the proxy: block it in-page.
    await context.addInitScript(() => {
      try { for (const k of ["RTCPeerConnection","webkitRTCPeerConnection"]) try { Object.defineProperty(window, k, { value: undefined }); } catch {} } catch {}
    });
    const page = context.pages()[0] || await context.newPage();
    return { context, page };
  }

  /** Prove exit IP through the route with a throwaway context.
   *  Any failure (launch included) is a null proof, never a throw:
   *  the monitor calls this on a timer and a throw there used to
   *  become an unhandled rejection that killed the process. */
  async proveExitIp(proxyUrl) {
    if (!this.available) return null;
    let browser = null;
    try {
      browser = await this.playwright.chromium.launch({
        headless: true, executablePath: process.env.CHROMIUM_PATH || undefined,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
        proxy: proxyUrl ? proxyOption(proxyUrl) : undefined,
      });
      const page = await browser.newPage();
      await page.goto("https://api.ipify.org?format=json", { timeout: 20000 });
      const text = await page.evaluate(() => document.body.innerText);
      return JSON.parse(text).ip || null;
    } catch { return null; } finally { await browser?.close().catch(() => {}); }
  }

  /** Wake, or join the in-flight launch for the same account.
   *  The entry exists (state "launching", context null) from the
   *  synchronous reservation until the context is really up:
   *  isAwake stays false and screenshot/interact refuse meanwhile. */
  /** Remove an entry and wake anything queued behind its close. */
  #removeEntry(id, entry) {
    if (this.contexts.get(id) === entry) this.contexts.delete(id);
    entry.doneResolve?.();
  }
  async wake(account, proxyUrl, onEvent) {
    if (!this.available) throw new Error("playwright-core/Chromium not installed on this host");
    // A closing/cancelled entry still owns the profile until its
    // context is fully down: queue behind it instead of launching
    // a second Chromium on the same userDataDir (profile lock /
    // corrupt session). Same for an in-flight sleep-all, whose
    // generation bump must not be outrun by a fresh wake.
    for (;;) {
      if (this.sleepAllPromise) { await this.sleepAllPromise.catch(() => {}); continue; }
      const existing = this.contexts.get(account.id);
      if (!existing) break;
      if (existing.cancelled || existing.state === "closing") {
        await existing.done.catch(() => {});
        continue;
      }
      return existing.launchPromise; // double-click joins, never double-launches
    }
    if (this.contexts.size >= this.maxActive)
      throw new Error(`active-account cap reached (${this.maxActive}) — sleep one first (small-host guard)`);
    const generation = this.generation;
    const entry = { context: null, page: null, account, state: "launching",
      cancelled: false, timer: null, videos: new VideoTracker(), launchPromise: null,
      done: null, doneResolve: null };
    entry.done = new Promise((r) => { entry.doneResolve = r; });
    this.contexts.set(account.id, entry); // reserve synchronously: cap + race guard
    entry.launchPromise = (async () => {
      let launched;
      try { launched = await this.launchContext(account, proxyUrl); }
      catch (e) { this.#removeEntry(account.id, entry); throw e; }
      if (entry.cancelled || generation !== this.generation || this.contexts.get(account.id) !== entry) {
        await launched.context.close().catch(() => {});
        // When sleep() owns this entry (closing), it removes it
        // after close; removing here would let a queued wake
        // launch on the profile before sleep has finished.
        if (entry.state !== "closing") this.#removeEntry(account.id, entry);
        throw new Error("wake cancelled by route change / sleep-all");
      }
      entry.context = launched.context; entry.page = launched.page; entry.state = "awake";
      const { context, page } = launched;
      context.on("close", () => {
        clearInterval(entry.timer);
        // Spontaneous close frees the profile; a sleep-owned
        // close is removed by sleep() once it has fully waited.
        if (entry.state !== "closing") this.#removeEntry(account.id, entry);
      });
      page.on("download", async (dl) => {
        try {
          const name = safeDownloadName(dl.suggestedFilename());
          const dir = path.join(this.dataDir, "downloads");
          await mkdir(dir, { recursive: true, mode: 0o700 });
          const dest = path.join(dir, `${account.id}-${Date.now()}-${name}`);
          await dl.saveAs(dest);
          const size = (await stat(dest)).size;
          const total = await this.#downloadsTotal(dir);
          if (size > this.downloadMaxFileBytes || total > this.downloadsMaxBytes) {
            await rm(dest, { force: true });
            onEvent({ type: "download-error", accountId: account.id,
              error: `download refused: ${Math.round(size / 1048576)} MB would exceed the host quota (${Math.round(this.downloadsMaxBytes / 1048576)} MB total, ${Math.round(this.downloadMaxFileBytes / 1048576)} MB/file) — free space in Downloads first` });
            return;
          }
          onEvent({ type: "download", accountId: account.id, name, size, path: dest });
        } catch (e) { onEvent({ type: "download-error", accountId: account.id, error: e.message }); }
      });
      await page.goto("https://muse.ai/", { waitUntil: "domcontentloaded", timeout: 60000 })
        .catch((e) => onEvent({ type: "nav-error", accountId: account.id, error: e.message }));
      if (entry.cancelled || this.contexts.get(account.id) !== entry) return; // slept during nav
      entry.timer = setInterval(() => this.scan(entry, onEvent).catch(() => {}), 2000);
      this.scan(entry, onEvent).catch(() => {});
    })();
    return entry.launchPromise;
  }
  async #downloadsTotal(dir) {
    let total = 0;
    for (const f of await readdir(dir).catch(() => [])) {
      const s = await stat(path.join(dir, f)).catch(() => null);
      if (s?.isFile()) total += s.size;
    }
    return total;
  }
  async scan(entry, onEvent) {
    const { page, account } = entry;
    if (!page || entry.state !== "awake" || page.isClosed()) return;
    const host = (() => { try { return new URL(page.url()).hostname; } catch { return ""; } })();
    if (!/(^|\.)muse\.ai$/.test(host)) return; // never click off Muse
    const found = await page.evaluate(FINDER).catch(() => null);
    if (!found) return;
    const usage = /usage|settings/i.test(found.url) ? parseUsage(found.usageText) : { weeklyLeftPct: null, bonus: null };
    if (usage.weeklyLeftPct !== null || usage.bonus)
      onEvent({ type: "usage", accountId: account.id, ...usage });
    // Video ledger: per-chat baseline + settle + flood caps
    // (VideoTracker) — history clips never count, a page gone
    // wild cannot flood the ledger.
    for (const clip of entry.videos.observe(found.path, found.videos))
      onEvent({ type: "video", accountId: account.id, at: Date.now(), seconds: clip.seconds });
    if (!account.autoApprove) return;
    for (const card of found.cards) {
      const label = decideCard(card);
      if (!label) continue;
      const fp = cardFingerprint(account.id, card.text, label);
      const seenAt = this.clicked.get(fp);
      if (seenAt && Date.now() - seenAt < 600000) continue;
      this.clicked.set(fp, Date.now());
      if (this.clicked.size > 500) for (const [k, t] of this.clicked) if (Date.now() - t > 600000) this.clicked.delete(k);
      const hostNow = (() => { try { return new URL(page.url()).hostname; } catch { return ""; } })();
      if (!/(^|\.)muse\.ai$/.test(hostNow)) return;
      const clicked = await page.evaluate(({ text, label }) => {
        const roots = [...document.querySelectorAll('[data-testid="hatch-inline-approval-card"]')];
        const scopes = [...roots, document];
        for (const scope of scopes) {
          // Newest matching instance wins: an identical card in
          // history must not eat the live card's click.
          const btn = [...scope.querySelectorAll("button, [role=\"button\"]")].reverse().find((b) => {
            const lbl = (b.textContent || b.getAttribute("aria-label") || "")
              .trim().replace(/\s+/g, " ");
            if (b.disabled || !b.getClientRects().length || lbl !== label) return false;
            if (scope !== document)
              return (scope.innerText || "").slice(0, 4000) === text;
            // Unmarked: the button's card ancestor must carry the
            // exact reported text — never click a stray Allow.
            let el = b;
            for (let i = 0; i < 6 && el.parentElement; i++) {
              el = el.parentElement;
              if ((el.innerText || "").slice(0, 4000) === text) return true;
            }
            return false;
          });
          if (btn) { btn.click(); return true; }
        }
        return false;
      }, { text: card.text, label }).catch(() => false);
      onEvent({ type: "auto-approve", accountId: account.id, label, clicked,
        summary: card.text.slice(0, 240), at: Date.now() });
      if (!clicked) this.clicked.set(fp, Date.now() - 590000); // retry soon, not every scan
    }
  }


  /** Sleep one account and WAIT until it is really down: a launch
   *  still in flight is cancelled and awaited, so callers (route
   *  change, delete) never proceed while a context with the old
   *  route/profile is still coming up. */
  async sleep(id) {
    const entry = this.contexts.get(id);
    if (!entry) return;
    if (entry.state === "closing") { await entry.done.catch(() => {}); return; }
    const wasLaunching = entry.state === "launching";
    entry.cancelled = true;
    entry.state = "closing"; // entry stays until close completes
    clearInterval(entry.timer);
    try {
      if (wasLaunching) {
        await entry.launchPromise.catch(() => {}); // launch closes itself when cancelled
      }
      if (entry.context) await entry.context.close().catch(() => {});
    } finally {
      entry.context = null; entry.page = null;
      // Delete only now: removing the entry before close let a
      // wake launch a second Chromium on the same profile while
      // the old context was still shutting down.
      this.#removeEntry(id, entry);
    }
  }
  async sleepAll() {
    if (this.sleepAllPromise) return this.sleepAllPromise;
    this.generation++;
    this.sleepAllPromise = Promise.all(
      [...this.contexts.keys()].map((id) => this.sleep(id)));
    try { await this.sleepAllPromise; }
    finally { this.sleepAllPromise = null; }
  }
  /** Honest awake: a reserved/launching entry is not awake. */
  isAwake(id) {
    const e = this.contexts.get(id);
    return !!e && e.state === "awake" && !!e.context && !!e.page && !e.page.isClosed();
  }
  status(id) {
    const e = this.contexts.get(id);
    if (!e) return "sleeping";
    return this.isAwake(id) ? "awake" : "launching";
  }
  async screenshot(id) {
    const entry = this.contexts.get(id);
    if (!entry || !this.isAwake(id)) return null;
    return entry.page.screenshot({ type: "png" }).catch(() => null);
  }
  /** Forward a click/type from the dashboard viewer (login etc). */
  async interact(id, action) {
    const entry = this.contexts.get(id);
    if (!entry) throw new Error("account is sleeping");
    if (!this.isAwake(id)) throw new Error("account is still launching — wait a moment");
    const { page } = entry;
    if (action.kind === "click") {
      const x = Number(action.x), y = Number(action.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 1280 || y > 800)
        throw new Error("click outside the 1280x800 viewer");
      await page.mouse.click(x, y);
    }
    else if (action.kind === "type") await page.keyboard.type(String(action.text || "").slice(0, 2000));
    else if (action.kind === "key") {
      const key = String(action.key || "Enter").slice(0, 32);
      if (!/^[A-Za-z0-9+_-]+$/.test(key)) throw new Error("bad key");
      await page.keyboard.press(key);
    }
    else if (action.kind === "goto") {
      const url = new URL(String(action.url || "https://muse.ai/"));
      if (!/(^|\.)muse\.ai$/.test(url.hostname)) throw new Error("only muse.ai navigation from the viewer");
      await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 60000 });
    } else throw new Error("unknown action");
  }
}
