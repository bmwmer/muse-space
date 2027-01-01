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
    if (!/\[Interface\]/i.test(conf) || !/PrivateKey\s*=/i.test(conf) || !/\[Peer\]/i.test(conf))
      return { mode: "blocked", error: "WireGuard .conf incomplete (need [Interface] PrivateKey + [Peer])" };
    if (/^\s*(client|remote|proto)\s/m.test(conf) && !/\[Interface\]/i.test(conf))
      return { mode: "blocked", error: "that is an OpenVPN config; generate a WireGuard key pair instead" };
    return { mode: "wireguard", conf };
  }
  return { mode: "blocked" };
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
  const tz = String(raw?.timezone || "UTC");
  const locale = String(raw?.locale || "en-US");
  const okTz = /^[A-Za-z_]+(\/[A-Za-z_+-]+){1,2}$/.test(tz) || tz === "UTC";
  const okLoc = /^[a-z]{2,3}(-[A-Z]{2})?$/.test(locale);
  return { timezone: okTz ? tz : "UTC", locale: okLoc ? locale : "en-US" };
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
