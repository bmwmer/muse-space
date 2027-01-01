// Pure helpers for the headless server editions (Slim + Full).
// No I/O here so every rule is unit-testable without a browser.
import { createHash, timingSafeEqual } from "node:crypto";

export const EDITIONS = ["slim", "full"];
export function editionOf(env = process.env) {
  const e = String(env.MUSE_DECK_EDITION || "slim").toLowerCase();
  return EDITIONS.includes(e) ? e : "slim";
}
/** Full-only feature areas. Slim answers 404 for these APIs and
 *  never renders their UI — removed, not merely hidden. */
export const FULL_ONLY = ["projects", "prompts", "broadcast", "roomchat"];
export function featureAllowed(edition, feature) {
  if (!FULL_ONLY.includes(feature)) return true;
  return edition === "full";
}

export function tokenMatches(given, expected) {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(String(given)).digest();
  const b = createHash("sha256").update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

export function sanitizeId(raw) {
  const id = String(raw || "").toLowerCase().replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  return id || null;
}
export function sanitizeName(raw) {
  const name = String(raw || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
  return name || null;
}

/** Route config. Default is fail-closed: no route chosen yet means
 *  accounts stay blocked, never silently direct. Direct is an
 *  explicit opt-in (the no-VPN mode), like the desktop app. */
export function normalizeRoute(raw) {
  if (!raw || typeof raw !== "object") return { mode: "blocked" };
  if (raw.mode === "direct") return { mode: "direct" };
  if (raw.mode === "proxy") {
    const url = String(raw.url || "");
    let u;
    try { u = new URL(url); } catch { return { mode: "blocked", error: "proxy URL invalid" }; }
    if (!["socks5:", "socks5h:", "http:", "https:"].includes(u.protocol) || !u.hostname)
      return { mode: "blocked", error: "proxy must be socks5:// or http://" };
    return { mode: "proxy", url };
  }
  if (raw.mode === "wireguard") {
    const conf = String(raw.conf || "");
    // OpenVPN check FIRST: an .ovpn pasted here must get the
    // OpenVPN message, not a generic "incomplete" (the old order
    // made this branch unreachable).
    if (/^\s*(client|remote|proto|dev\s+tun|auth-user-pass)\b/m.test(conf)
        && !/\[Interface\]/i.test(conf))
      return { mode: "blocked", error: "that is an OpenVPN (.ovpn) config — Muse Deck routes WireGuard only; generate a WireGuard key pair / .conf at your provider instead" };
    if (!/\[Interface\]/i.test(conf) || !/PrivateKey\s*=/i.test(conf) || !/\[Peer\]/i.test(conf))
      return { mode: "blocked", error: "WireGuard .conf incomplete (need [Interface] PrivateKey + [Peer])" };
    return { mode: "wireguard", conf };
  }
  if (raw.mode === "blocked" || raw.mode === undefined) return { mode: "blocked" };
  return { mode: "blocked", error: `unknown route mode: ${String(raw.mode).slice(0, 32)}` };
}

/** Proof verdict: proxied exit must exist and differ from the
 *  direct baseline. Unknown baseline still requires a proxied IP;
 *  equal IPs mean the tunnel is not actually carrying traffic. */
export function routeProofVerdict({ mode, directIp, exitIp }) {
  if (mode === "direct") return { ok: true, reason: "explicit direct (no-VPN) mode" };
  if (mode === "blocked") return { ok: false, reason: "no route chosen yet" };
  if (!exitIp) return { ok: false, reason: "exit IP could not be proven through the route" };
  if (!directIp) return { ok: false, reason: "direct baseline IP unknown — cannot prove the route differs" };
  if (directIp && exitIp === directIp)
    return { ok: false, reason: "exit IP equals the direct IP — route is leaking/bypassing" };
  return { ok: true, reason: "exit IP proven through route" };
}

/** Isolation defaults: never the host timezone/language before a
 *  route is proven. UTC + en-US unless the user picks a pair. */
export function isolationOf(raw) {
  const v = validateIsolation(raw);
  return v.error ? { timezone: "UTC", locale: "en-US" } : v.value;
}
/** Isolation with honest feedback: a typo'd timezone/locale is a
 *  400 with a reason, never a silent fall-back to UTC/en-US that
 *  then leaks a mismatched fingerprint. Empty = defaults. */
export function validateIsolation(raw) {
  const tz = String(raw?.timezone || "UTC").trim();
  const locale = String(raw?.locale || "en-US").trim();
  let okTz = tz === "UTC";
  if (!okTz) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); okTz = true; }
    catch { okTz = false; }
  }
  if (!okTz) return { error: `unknown timezone "${tz.slice(0, 64)}" — use an IANA name like Asia/Tokyo or UTC` };
  let canon = null;
  try { canon = Intl.getCanonicalLocales(locale)[0] || null; } catch { canon = null; }
  if (!canon || !/^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(locale))
    return { error: `unknown locale "${locale.slice(0, 64)}" — use a BCP-47 tag like en-US or id-ID` };
  return { value: { timezone: tz, locale: canon } };
}

/** Approval-card decision, approve-ALL (DWYOR) like desktop:
 *  a marked card clicks its narrowest Allow; an unmarked card
 *  must be the exact permission trio (Allow once + Always
 *  allow + Deny, ID Izinkan sekali/Selalu izinkan/Tolak) or
 *  the old exact Allow/Deny pair, with approval wording in
 *  prose outside the button labels. Prefix labels like
 *  "Allow notifications" are settings UI, never a card.
 *  Returns the button label to click or null. */
const ONCE = /^(allow once|approve once|allow this time|izinkan sekali|setujui sekali|izinkan satu kali)\b/i;
const ALWAYS = /^(always allow|always approve|selalu izinkan|selalu setujui|izinkan selalu)\b/i;
const PLAIN = /^(allow|approve|izinkan|setujui|terima)$/i;
const ACTION = /^(yes|send|post|publish|pay|delete|upload|confirm|continue|kirim|posting|bayar|hapus|unggah|lanjutkan)$/i;
const DENY = /^(deny|reject|no|cancel|keep|don'?t send|jangan kirim|tolak|batalkan|batal|tidak)\b/i;
export function decideCard({ marked, buttons, text }) {
  const labels = (buttons || []).map((b) => String(b).trim())
    .filter((l) => l && l.length <= 40);
  const once = labels.filter((l) => ONCE.test(l));
  const always = labels.filter((l) => ALWAYS.test(l));
  const plain = labels.filter((l) => PLAIN.test(l));
  const action = labels.filter((l) => ACTION.test(l));
  const deny = labels.filter((l) => DENY.test(l));
  if (!deny.length) return null;
  if (marked) {
    const allow = [...once, ...plain, ...action, ...always];
    return allow[0] || null;
  }
  // Context must be prose: strip every button label first so
  // "izinkan" inside the label itself cannot pass the gate.
  let prose = String(text || "").toLowerCase();
  for (const l of labels) {
    prose = prose.replace(l.toLowerCase(), " ");
  }
  if (!/(approve|allow|permission|persetujuan|izinkan|setujui|izin|unggah|upload)/i.test(prose))
    return null;
  const trio = once.length === 1 && always.length === 1 &&
    deny.length === 1 && !plain.length && !action.length;
  if (trio) return once[0];
  const pair = plain.length === 1 && !once.length &&
    !always.length && !action.length;
  if (pair) return plain[0];
  return null;
}
export function cardFingerprint(accountId, text, label) {
  return createHash("sha256")
    .update(`${accountId}\n${label}\n${String(text || "").slice(0, 4000)}`)
    .digest("hex").slice(0, 24);
}

/** Usage probe parsing (weekly % left + bonus), honest nulls. */
export function parseUsage(text) {
  const t = String(text || "");
  const weekly = t.match(/(?:weekly|mingguan)[^%\d]{0,40}(\d{1,3})\s*%/i)
    || t.match(/(\d{1,3})\s*%\s*(?:left|remaining|sisa)/i);
  const bonus = t.match(/(?:extra|bonus|additional|tambahan)[^\d]{0,30}([\d.,]+)\s*([BMK])?/i);
  return {
    weeklyLeftPct: weekly ? Math.min(100, Number(weekly[1])) : null,
    bonus: bonus ? `${bonus[1]}${bonus[2] || ""}` : null,
  };
}

/** Video ledger windows from recorded clip timestamps (ms). */
export function videoWindows(clips, now = Date.now()) {
  const inWin = (ms) => clips.filter((c) => c.at <= now && now - c.at < ms);
  const sum = (list) => ({
    clips: list.length,
    seconds: list.reduce((s, c) => s + (c.seconds || 0), 0) || null,
  });
  return {
    h1: sum(inWin(3600e3)), h24: sum(inWin(86400e3)), d7: sum(inWin(7 * 86400e3)),
  };
}

export function safeDownloadName(raw) {
  const base = String(raw || "download").split(/[\\/]/).pop()
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/^\.(?=\.)/, "").slice(0, 180);
  return base || "download";
}

/** Active-account cap for small hosts: 1c2g ≈ 4 awake contexts. */
export function maxActiveOf(env = process.env) {
  const n = Number(env.MUSE_DECK_MAX_ACTIVE || 4);
  return Number.isFinite(n) ? Math.max(1, Math.min(32, Math.floor(n))) : 4;
}

/** Rate-limit key for a request. Behind the documented TLS
 *  reverse proxy every client arrives from 127.0.0.1, so keying
 *  on the socket alone made all clients share one bucket (one
 *  attacker's failures locked the owner out). X-Forwarded-For is
 *  honoured ONLY when the operator opts in
 *  (MUSE_DECK_TRUST_PROXY=1): trusting it unconditionally would
 *  let any direct client spoof a fresh key per guess. */
export function clientKeyOf({ remoteAddress, forwardedFor } = {}, trustProxy = false) {
  if (trustProxy && forwardedFor) {
    // Last entry: the trusted proxy appends the client it saw;
    // earlier entries can be client-supplied spoofing.
    const parts = String(forwardedFor).split(",")
      .map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1].slice(0, 64);
  }
  return remoteAddress || "unknown";
}

/** Auth failure rate limiter (per key = client IP): after `max`
 *  failures inside `windowMs`, further attempts are refused
 *  until the window slides. Success clears the key. The map is
 *  pruned globally once it grows: per-key pruning alone let an
 *  attacker mint unbounded distinct keys (memory growth). */
export class RateLimiter {
  constructor({ max = 10, windowMs = 5 * 60_000, maxKeys = 4096 } = {}) {
    this.max = max; this.windowMs = windowMs; this.maxKeys = maxKeys;
    this.hits = new Map();
  }
  #prune(key, now) {
    const list = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (list.length) this.hits.set(key, list); else this.hits.delete(key);
    return list;
  }
  #pruneAll(now) {
    for (const [k, list] of this.hits) {
      const kept = list.filter((t) => now - t < this.windowMs);
      if (kept.length) this.hits.set(k, kept); else this.hits.delete(k);
    }
    // Still oversized (all keys fresh): evict oldest-inserted.
    while (this.hits.size > this.maxKeys)
      this.hits.delete(this.hits.keys().next().value);
  }
  /** Milliseconds to wait, or 0 when the attempt may proceed. */
  retryAfterMs(key, now = Date.now()) {
    const list = this.#prune(key, now);
    return list.length >= this.max ? this.windowMs - (now - list[0]) : 0;
  }
  fail(key, now = Date.now()) {
    const l = this.#prune(key, now); l.push(now); this.hits.set(key, l);
    if (this.hits.size > this.maxKeys) this.#pruneAll(now);
  }
  succeed(key) { this.hits.delete(key); }
}

/** Video-ledger tracker with desktop parity rules:
 *  - per-chat baseline: history clips already on the page when a
 *    chat is first seen never count;
 *  - baseline settle: the first `settleScans` scans of a chat only
 *    raise the baseline (history renders in waves), nothing records;
 *  - baseline never decreases within a chat (scroll re-render);
 *  - flood caps: at most `perScanCap` clips recorded per scan and
 *    `perHourCap` per account-hour, however wild the page gets. */
export class VideoTracker {
  constructor({ settleScans = 3, perScanCap = 3, perHourCap = 30 } = {}) {
    this.settleScans = settleScans; this.perScanCap = perScanCap;
    this.perHourCap = perHourCap;
    this.chats = new Map(); // path -> {baseline, scans}
    this.recordedAt = [];
  }
  /** Observe `videos` ([{seconds}]) on chat `path`; returns the
   *  list of newly recorded clips [{seconds}] (possibly empty). */
  observe(path, videos, now = Date.now()) {
    const key = String(path || "/");
    const count = Array.isArray(videos) ? videos.length : 0;
    let chat = this.chats.get(key);
    if (!chat) { chat = { baseline: 0, scans: 0 }; this.chats.set(key, chat); }
    if (this.chats.size > 64) { // bound memory on chat-hopping
      for (const k of this.chats.keys()) { if (k !== key) this.chats.delete(k); if (this.chats.size <= 64) break; }
    }
    chat.scans++;
    if (chat.scans <= this.settleScans) {
      chat.baseline = Math.max(chat.baseline, count);
      return [];
    }
    if (count <= chat.baseline) return [];
    const fresh = videos.slice(chat.baseline, count);
    chat.baseline = count; // advance even past caps: no recount later
    this.recordedAt = this.recordedAt.filter((t) => now - t < 3600_000);
    const room = Math.max(0, Math.min(this.perScanCap, this.perHourCap - this.recordedAt.length));
    const out = fresh.slice(0, room).map((v) => ({
      seconds: Number.isFinite(v?.seconds) && v.seconds > 0 && v.seconds <= 3600
        ? Math.round(v.seconds) : null,
    }));
    for (let i = 0; i < out.length; i++) this.recordedAt.push(now);
    return out;
  }
}

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);

/** Validate + sanitise persisted state. Returns {state} with only
 *  known fields (unknown/extra fields are dropped, never echoed),
 *  or {error} when the file is structurally corrupt — the caller
 *  must back the corrupt file up and never overwrite it. */
export function validateState(raw) {
  if (!isObj(raw)) return { error: "state is not an object" };
  const state = { accounts: [], route: { mode: "blocked" }, routeProof: null,
    approveLog: [], downloads: [], projects: [], prompts: [], broadcast: "", roomchat: {} };
  if (raw.accounts !== undefined) {
    if (!Array.isArray(raw.accounts)) return { error: "accounts is not a list" };
    const seen = new Set();
    for (const a of raw.accounts) {
      if (!isObj(a) || typeof a.id !== "string" || sanitizeId(a.id) !== a.id
          || typeof a.name !== "string" || !a.name.trim()) return { error: "bad account entry" };
      if (seen.has(a.id)) return { error: `duplicate account id ${a.id}` };
      seen.add(a.id);
      const clips = Array.isArray(a.clips)
        ? a.clips.filter((c) => isObj(c) && Number.isFinite(c.at))
            .map((c) => ({ at: c.at, seconds: Number.isFinite(c.seconds) ? c.seconds : null }))
            .slice(-500)
        : [];
      state.accounts.push({
        id: a.id, name: a.name.slice(0, 80), autoApprove: a.autoApprove !== false,
        isolation: isolationOf(a.isolation), clips,
        usage: isObj(a.usage) ? { weeklyLeftPct: Number.isFinite(a.usage.weeklyLeftPct) ? a.usage.weeklyLeftPct : null,
          bonus: str(a.usage.bonus, 32), at: Number.isFinite(a.usage.at) ? a.usage.at : null } : null,
        createdAt: Number.isFinite(a.createdAt) ? a.createdAt : null,
      });
    }
  }
  if (raw.route !== undefined) {
    if (!isObj(raw.route)) return { error: "route is not an object" };
    const route = normalizeRoute(raw.route);
    // A stored route that no longer validates falls back to
    // blocked (fail-closed), it does not corrupt the whole file.
    state.route = route.error ? { mode: "blocked" } : route;
  }
  for (const k of ["approveLog", "downloads"]) {
    if (raw[k] !== undefined) {
      if (!Array.isArray(raw[k])) return { error: `${k} is not a list` };
      state[k] = raw[k].filter(isObj).slice(0, 200);
    }
  }
  for (const k of ["projects", "prompts"]) {
    if (raw[k] !== undefined) {
      if (!Array.isArray(raw[k])) return { error: `${k} is not a list` };
      for (const item of raw[k]) {
        if (!isObj(item) || typeof item.id !== "string" || !item.id) return { error: `bad ${k} entry` };
        state[k].push({ id: item.id.slice(0, 64), name: str(item.name, 80) || "untitled",
          text: str(item.text, 8000) || "", at: Number.isFinite(item.at) ? item.at : null });
      }
      state[k] = state[k].slice(0, 200);
    }
  }
  if (raw.broadcast !== undefined) {
    if (typeof raw.broadcast !== "string") return { error: "broadcast is not text" };
    state.broadcast = raw.broadcast.slice(0, 4000);
  }
  if (raw.roomchat !== undefined) {
    if (!isObj(raw.roomchat)) return { error: "roomchat is not an object" };
    state.roomchat = raw.roomchat.url ? { url: str(raw.roomchat.url, 500) || "" } : {};
  }
  // routeProof is deliberately NOT restored: proof must be
  // re-earned on boot, never trusted from disk.
  return { state };
}
