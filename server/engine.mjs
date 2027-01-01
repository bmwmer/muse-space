// Headless browser engine: one persistent Chromium context per
// awake account, no GUI/display anywhere. Playwright-core drives
// the system Chromium (Docker/LXC image installs both); without
// it the dashboard still runs and accounts report the gap honestly.
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { decideCard, cardFingerprint, parseUsage, safeDownloadName } from "./lib.mjs";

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
  const videos = document.querySelectorAll('video').length;
  return { cards: out.slice(-20), usageText: body.slice(0, 20000), videos,
    url: location.href, title: document.title };
})()`;

export class Engine {
  constructor({ dataDir, maxActive, log }) {
    this.dataDir = dataDir; this.maxActive = maxActive; this.log = log;
    this.contexts = new Map(); // id -> {context, page, account}
    this.clicked = new Map(); this.generation = 0;
    this.wireproxy = null;
    this.playwright = null;
  }
  async init() {
    try { this.playwright = await import("playwright-core"); }
    catch { this.log("playwright-core not installed — dashboard only, accounts cannot wake"); }
    return !!this.playwright;
  }
  get available() { return !!this.playwright; }

  /** Start wireproxy for a WireGuard conf; returns SOCKS URL. */
  async startWireproxy(conf) {
    await this.stopWireproxy();
    const dir = path.join(this.dataDir, "route");
    await mkdir(dir, { recursive: true });
    const confPath = path.join(dir, "wireproxy.conf");
    const socks = "127.0.0.1:25344";
    const body = conf.replace(/\[Socks5\][\s\S]*?(?=\[|$)/gi, "")
      + `\n[Socks5]\nBindAddress = ${socks}\n`;
    await writeFile(confPath, body, { mode: 0o600 });
    const bin = process.env.WIREPROXY_BIN || "wireproxy";
    this.wireproxy = spawn(bin, ["-c", confPath], { stdio: ["ignore", "pipe", "pipe"] });
    let spawnError = null;
    this.wireproxy.on("error", (e) => { spawnError = e; this.log(`wireproxy failed: ${e.message}`); });
    await new Promise((r) => setTimeout(r, 1500));
    if (spawnError) throw new Error(`wireproxy binary not available (${spawnError.message}) — install wireproxy or use a proxy route`);
    if (this.wireproxy.exitCode !== null) throw new Error("wireproxy exited — check the .conf");
    return `socks5://${socks}`;
  }
  async stopWireproxy() {
    if (this.wireproxy && this.wireproxy.exitCode === null) this.wireproxy.kill("SIGTERM");
    this.wireproxy = null;
  }

  async launchContext(account, proxyUrl) {
    const userDataDir = path.join(this.dataDir, "profiles", account.id);
    await mkdir(userDataDir, { recursive: true });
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

  /** Prove exit IP through the route with a throwaway context. */
  async proveExitIp(proxyUrl) {
    if (!this.available) return null;
    const browser = await this.playwright.chromium.launch({
      headless: true, executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
      proxy: proxyUrl ? proxyOption(proxyUrl) : undefined,
    });
    try {
      const page = await browser.newPage();
      await page.goto("https://api.ipify.org?format=json", { timeout: 20000 });
      const text = await page.evaluate(() => document.body.innerText);
      return JSON.parse(text).ip || null;
    } catch { return null; } finally { await browser.close().catch(() => {}); }
  }

  async wake(account, proxyUrl, onEvent) {
    if (!this.available) throw new Error("playwright-core/Chromium not installed on this host");
    if (this.contexts.has(account.id)) return;
    if (this.contexts.size >= this.maxActive)
      throw new Error(`active-account cap reached (${this.maxActive}) — sleep one first (small-host guard)`);
    const generation = this.generation;
    const entry = { context: null, page: null, account, videosBaseline: null, timer: null };
    this.contexts.set(account.id, entry); // reserve synchronously: cap + race guard
    let launched;
    try { launched = await this.launchContext(account, proxyUrl); }
    catch (e) { this.contexts.delete(account.id); throw e; }
    if (generation !== this.generation || this.contexts.get(account.id) !== entry) {
      await launched.context.close().catch(() => {});
      throw new Error("wake cancelled by route change / sleep-all");
    }
    entry.context = launched.context; entry.page = launched.page;
    const { context, page } = launched;
    context.on("close", () => { if (this.contexts.get(account.id) === entry) this.contexts.delete(account.id); });
    page.on("download", async (dl) => {
      try {
        const name = safeDownloadName(dl.suggestedFilename());
        const dest = path.join(this.dataDir, "downloads", `${account.id}-${Date.now()}-${name}`);
        await mkdir(path.dirname(dest), { recursive: true });
        await dl.saveAs(dest);
        onEvent({ type: "download", accountId: account.id, name, path: dest });
      } catch (e) { onEvent({ type: "download-error", accountId: account.id, error: e.message }); }
    });
    await page.goto("https://muse.ai/", { waitUntil: "domcontentloaded", timeout: 60000 })
      .catch((e) => onEvent({ type: "nav-error", accountId: account.id, error: e.message }));
    entry.timer = setInterval(() => this.scan(entry, onEvent).catch(() => {}), 2000);
    this.scan(entry, onEvent).catch(() => {});
  }

  async scan(entry, onEvent) {
    const { page, account } = entry;
    if (page.isClosed()) return;
    const host = (() => { try { return new URL(page.url()).hostname; } catch { return ""; } })();
    if (!/(^|\.)muse\.ai$/.test(host)) return; // never click off Muse
    const found = await page.evaluate(FINDER).catch(() => null);
    if (!found) return;
    const usage = /usage|settings/i.test(found.url) ? parseUsage(found.usageText) : { weeklyLeftPct: null, bonus: null };
    if (usage.weeklyLeftPct !== null || usage.bonus)
      onEvent({ type: "usage", accountId: account.id, ...usage });
    if (entry.videosBaseline === null) entry.videosBaseline = found.videos;
    else if (found.videos > entry.videosBaseline) {
      for (let i = entry.videosBaseline; i < found.videos; i++)
        onEvent({ type: "video", accountId: account.id, at: Date.now(), seconds: null });
      entry.videosBaseline = found.videos;
    } /* baseline never decreases: scroll re-render must not recount */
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

  async sleep(id) {
    const entry = this.contexts.get(id);
    if (!entry) return;
    clearInterval(entry.timer);
    this.contexts.delete(id);
    await entry.context.close().catch(() => {});
  }
  async sleepAll() { this.generation++; for (const id of [...this.contexts.keys()]) await this.sleep(id); }
  isAwake(id) { return this.contexts.has(id); }
  async screenshot(id) {
    const entry = this.contexts.get(id);
    if (!entry) return null;
    return entry.page.screenshot({ type: "png" }).catch(() => null);
  }
  /** Forward a click/type from the dashboard viewer (login etc). */
  async interact(id, action) {
    const entry = this.contexts.get(id);
    if (!entry) throw new Error("account is sleeping");
    const { page } = entry;
    if (action.kind === "click") await page.mouse.click(action.x, action.y);
    else if (action.kind === "type") await page.keyboard.type(String(action.text || "").slice(0, 2000));
    else if (action.kind === "key") await page.keyboard.press(String(action.key || "Enter").slice(0, 32));
    else if (action.kind === "goto") {
      const url = new URL(String(action.url || "https://muse.ai/"));
      if (!/(^|\.)muse\.ai$/.test(url.hostname)) throw new Error("only muse.ai navigation from the viewer");
      await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 60000 });
    } else throw new Error("unknown action");
  }
}
