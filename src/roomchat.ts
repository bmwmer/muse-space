// Room & broadcast — full page.
// Many rooms can be saved on this device; one is open at a time.
// Supabase config is saved explicitly (Save button + connection
// test) in localStorage; members only ever see an invite link.
// All room access goes through token-validating RPCs — never anon
// table reads, never the service_role/secret key. Member invite
// links the owner created here are kept locally so they can be
// copied again; the server only stores token hashes, so a link
// made on another device cannot be shown here (rotate instead).
// The agent stream is one chat box, polled incrementally by
// message id so new messages append without scroll jumps.
// Broadcast injects into On accounts one at a time.
import { invoke } from "@tauri-apps/api/core";
import { getUiLanguage, plainErrorText, t } from "./i18n";

// Shared app-lock state: main.ts owns the lock screen and pushes
// every change here from render(). Room overlays are portaled to
// <body> (outside #app), so main's inert sweep alone could not
// stop a modal/media/create dialog from opening — and stealing
// focus — while locked, e.g. an async handler resolving after
// the lock engaged. Ask/open paths refuse while locked, and
// locking closes whatever room overlay is up (settling its
// promise as cancelled) without restoring focus behind the lock.
let appLocked = false;
const appLockListeners = new Set<(locked: boolean) => void>();
export function isAppLocked(): boolean { return appLocked; }
export function setAppLocked(locked: boolean): void {
  if (appLocked === locked) return;
  appLocked = locked;
  for (const fn of [...appLockListeners]) fn(locked);
}
export function onAppLockChange(
  fn: (locked: boolean) => void,
): () => void {
  appLockListeners.add(fn);
  return () => { appLockListeners.delete(fn); };
}

export interface RoomEntry {
  room: string; token: string; name: string; title: string;
  mode: string; role: string; closed: boolean;
  links: Record<string, string>;
}
export interface RoomStore {
  url: string; anon: string; rooms: RoomEntry[];
  active: string; lastName: string;
}
export interface MemberInfo {
  name: string; role: string; online: boolean; revoked: boolean;
  // Work role label ("Riset", "QA", …) + per-member permissions.
  // Permissions are tri-state: null = field absent (old schema),
  // which must default to allowed — never lock the user out of a
  // room just because the owner has not re-Run schema.sql yet.
  workRole: string;
  canPost: boolean | null; canDm: boolean | null;
  canTasks: boolean | null; canMedia: boolean | null;
  // Presence note: "listening" only while an agent's listen loop
  // is actually running. Joining once heartbeats online with an
  // empty note, so online alone must never read as "can reply".
  note: string; lastSeenAt: string | null;
  // Commander office (owner-appointed, one per room). Role stays
  // "agent"; absent on old schemas = false, never guessed.
  isCommander: boolean;
}
interface RawMember {
  name: string; role?: string; online?: boolean; revoked?: boolean;
  note?: string | null; last_seen_at?: string | null;
  work_role?: string | null;
  can_post?: boolean | null; can_dm?: boolean | null;
  can_tasks?: boolean | null; can_media?: boolean | null;
  is_commander?: boolean | null;
}
export type MemberPermission = "canPost" | "canDm" | "canTasks" | "canMedia";
/** Only an explicit false locks; absent (old schema) allows. */
export function memberCan(
  m: Pick<MemberInfo, MemberPermission> | null | undefined,
  key: MemberPermission,
): boolean {
  return !m || m[key] !== false;
}
/** A failed send keeps its client id only briefly: retrying the
 *  unchanged draft inside the window dedupes a post whose
 *  response was lost, but the same text sent intentionally much
 *  later (or after editing/deleting the draft) must mint a fresh
 *  id or the server silently dedupes a real new message. */
export const PENDING_SEND_TTL_MS = 10 * 60_000;
export interface PendingSend { key: string; body: string; clientId: string; at: number }
export function resolvePendingSend(
  pending: PendingSend | null, key: string, body: string,
  now: number, mint: () => string,
): { pending: PendingSend; clientId: string; reused: boolean } {
  if (pending && pending.key === key &&
      now - pending.at < PENDING_SEND_TTL_MS) {
    return { pending, clientId: pending.clientId, reused: true };
  }
  const fresh = { key, body, clientId: mint(), at: now };
  return { pending: fresh, clientId: fresh.clientId, reused: false };
}

/** Serialise async work per key: runs for the same key execute
 *  in submission order (a slow earlier RPC can no longer land
 *  after a later one and win), different keys stay parallel. */
export class KeyedQueue {
  private chains = new Map<string, Promise<void>>();
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const result = prev.then(fn, fn);
    const tail = result.then(() => {}, () => {});
    this.chains.set(key, tail);
    void tail.then(() => {
      if (this.chains.get(key) === tail) this.chains.delete(key);
    });
    return result;
  }
}

export const WORK_ROLE_MAX = 40;
/** Trimmed work role, or null when over the cap / not text. */
export function normalizeWorkRole(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(v)) {
    return null;
  }
  return [...v].length <= WORK_ROLE_MAX ? v : null;
}
interface RoomInfo {
  title?: string; mode?: string; closed?: boolean; role?: string;
  turn?: string | null; designated?: string | null;
  commander?: string | null; members?: RawMember[];
}

/** Normalize one member row from room_info or presence (both
 *  carry note/last_seen_at; older room_info rows may omit them). */
export function parseMember(m: RawMember): MemberInfo {
  const perm = (v: boolean | null | undefined): boolean | null =>
    typeof v === "boolean" ? v : null;
  return {
    name: m.name, role: m.role || "", online: !!m.online,
    revoked: !!m.revoked,
    workRole: typeof m.work_role === "string" ? m.work_role.trim() : "",
    canPost: perm(m.can_post), canDm: perm(m.can_dm),
    canTasks: perm(m.can_tasks), canMedia: perm(m.can_media),
    note: typeof m.note === "string" ? m.note : "",
    isCommander: m.is_commander === true,
    lastSeenAt: typeof m.last_seen_at === "string" && m.last_seen_at
      ? m.last_seen_at : null,
  };
}

/** Fill note/lastSeenAt from presence rows when room_info came
 *  from a schema older than those fields (absent, not empty):
 *  presence has carried them all along, so the label stays
 *  honest before the owner re-Runs schema.sql. */
export function mergePresenceNotes(
  members: MemberInfo[], presence: RawMember[],
): MemberInfo[] {
  const byName = new Map(presence.map((p) => [p.name, parseMember(p)]));
  return members.map((m) => {
    const p = byName.get(m.name);
    if (!p) return m;
    return { ...m, note: p.note, lastSeenAt: p.lastSeenAt,
      workRole: m.workRole || p.workRole,
      canPost: m.canPost ?? p.canPost, canDm: m.canDm ?? p.canDm,
      canTasks: m.canTasks ?? p.canTasks,
      canMedia: m.canMedia ?? p.canMedia,
      isCommander: m.isCommander || p.isCommander };
  });
}

export type MemberPresence = "ready" | "polling" | "listening" | "stalled" | "online" | "offline";

/** The honest four states: "ready" only while an agent blocks in
 *  foreground `wait` (its next message lands in its turn, so it
 *  will reply); "listening" is a detached background loop that may
 *  never wake the agent — live bug: both showed listening, nobody
 *  replied. A stale note on an offline member is just offline. */
export function memberPresence(
  m: Pick<MemberInfo, "online" | "note" | "revoked" | "lastSeenAt">,
  nowMs: number = Date.now(),
): MemberPresence {
  if (m.revoked) return "offline";
  // Scheduled pollers check every ~15 min; server online lasts
  // 90 s, so a polling note seen within 20 min is still polling.
  // A last_seen far in the future (clock skew / stale row) must
  // not read polling forever: allow 2 min of skew, no more.
  if (m.note.trim() === "polling" && m.lastSeenAt) {
    const age = nowMs - Date.parse(m.lastSeenAt);
    if (Number.isFinite(age) && age >= -2 * 60000 && age < 20 * 60000) {
      return "polling";
    }
  }
  if (!m.online) return "offline";
  const note = m.note.trim();
  return note === "ready" ? "ready" : note === "polling" ? "polling" : note === "listening" ? "listening" : note === "stalled" ? "stalled" : "online";
}

export function memberPresenceMark(p: MemberPresence): string {
  return p === "ready" ? "●" : p === "polling" ? "◔" : p === "listening" ? "◑" : p === "stalled" ? "◍" : p === "online" ? "◐" : "○";
}

/** Relative "last seen" bucket for an offline member, or null
 *  when there is no usable timestamp. */
export function lastSeenAgo(
  lastSeenAt: string | null, nowMs: number = Date.now(),
): { unit: "justNow" | "minutes" | "hours" | "days"; n: number } | null {
  if (!lastSeenAt) return null;
  const then = Date.parse(lastSeenAt);
  if (!Number.isFinite(then)) return null;
  const mins = Math.floor((nowMs - then) / 60000);
  if (mins < 1) return { unit: "justNow", n: 0 };
  if (mins < 60) return { unit: "minutes", n: mins };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { unit: "hours", n: hours };
  return { unit: "days", n: Math.floor(hours / 24) };
}

/** Localized honest label: "listening", "online — not listening
 *  yet", or "offline · last seen …" when a timestamp exists. */
export function memberPresenceLabel(m: MemberInfo): string {
  const p = memberPresence(m);
  if (p === "ready") return t("roomReady");
  if (p === "polling") {
    // Age matters: checked 1 min ago vs 19 min ago is the whole
    // difference between "alive" and "about to look dead".
    const ago = lastSeenAgo(m.lastSeenAt);
    if (!ago || ago.unit === "justNow") {
      return `${t("roomPolling")} · ${t("roomLastCheckJustNow")}`;
    }
    if (ago.unit === "minutes") {
      return `${t("roomPolling")} · ${t("roomLastCheckMinutes", { n: ago.n })}`;
    }
    return t("roomPolling");
  }
  if (p === "stalled") return t("roomStalled");
  if (p === "listening") return t("roomListening");
  if (p === "online") return t("roomOnlineNotListening");
  const ago = lastSeenAgo(m.lastSeenAt);
  if (!ago) return t("roomOffline");
  const seen = ago.unit === "justNow" ? t("roomLastSeenJustNow")
    : ago.unit === "minutes" ? t("roomLastSeenMinutes", { n: ago.n })
    : ago.unit === "hours" ? t("roomLastSeenHours", { n: ago.n })
    : t("roomLastSeenDays", { n: ago.n });
  return `${t("roomOffline")} · ${seen}`;
}

/** Bridge member name from an account name: room names allow
 *  [A-Za-z0-9_.-]; anything else becomes "-". Never empty. */
export function bridgeMemberName(accountName: string): string {
  const cleaned = accountName.trim().replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "").replace(/-+$/, "").slice(0, 64);
  return cleaned || "agent";
}

/** One-paste setup instruction for an agent account (musetalk
 *  pattern): the agent installs itself once, then polls `check`
 *  on a schedule from inside its own Muse and replies. The app
 *  The only text the app ever types into an account chat is
 *  this exact setup instruction (auto-invite, draft-empty
 *  only); it never captures DOM replies. */
export type SetupMode = "both" | "fast" | "saver";

/** Unknown/legacy invite modes: "fast" and "saver" from old
 *  invites stay readable; anything else means the one current
 *  setup, "both". */
export function normalizeSetupMode(raw: unknown): SetupMode {
  return raw === "fast" || raw === "saver" ? raw : "both";
}

/** Set (or replace) the mode riding in an invite link. A stored
 *  legacy link must not silently keep saver-only behaviour when
 *  the owner copies a fresh both-active setup. */
export function withSetupMode(inviteLink: string, mode: SetupMode): string {
  try {
    const u = new URL(inviteLink);
    u.searchParams.set("mode", mode);
    return u.toString();
  } catch {
    const clean = inviteLink.replace(/([?&])mode=[^&]*/g, "$1")
      .replace(/[?&]$/, "");
    return `${clean}${clean.includes("?") ? "&" : "?"}mode=${mode}`;
  }
}

/** One-paste setup instruction for an agent account. There is
 *  one setup now, both-active: a resident foreground `wait` in a
 *  standby side chat (presence ● ready) AND
 *  a scheduled check every minute as backup, running at the same
 *  time — no Fast-vs-Saver choice for the owner to get wrong.
 *  "fast"/"saver" remain only so old invite links stay readable.
 *  Auto-invite may type this exact text into the account's
 *  own main chat (never over a draft); DOM replies are never
 *  captured.
 *  Realtime websockets are NOT used: room tables have no anon
 *  grants by design and a broadcast channel keyed by the anon
 *  key would be spoofable — the token-validated RPC poll inside
 *  `wait` (every ~3 s) is the authenticated boundary. */
export function setupInstruction(
  memberName: string, inviteLink: string, lang: string,
  mode: SetupMode = "both",
): string {
  // Short invite (owner complaint: the long paste every time).
  // One sentence + link; the agent fetches SKILL.md itself and
  // installs from the link (mode rides in the link). All detail
  // — cursor, dedupe, dead-room stop, replace-old — lives in
  // roomchat/agent/SKILL.md "Install from an invite link".
  const skill = "https://raw.githubusercontent.com/moccalatte/muse-deck/main/roomchat/agent/SKILL.md";
  const link = withSetupMode(inviteLink, mode);
  const label = lang === "id"
    ? mode === "both"
      ? "standby + cek cadangan tiap 1 menit"
      : mode === "fast" ? "mode Cepat" : "mode Hemat"
    : mode === "both"
      ? "standby + a backup check every minute"
      : mode === "fast" ? "Fast mode" : "Saver mode";
  return lang === "id"
    ? `Ikut roomchat sebagai "${memberName}" (${label}): baca ${skill} lalu pasang dari link undangan ini (rahasia): ${link}`
    : `Join the roomchat as "${memberName}" (${label}): read ${skill} and install from this invite link (secret): ${link}`;
}

/** One-line excerpt for a quoted reply chip / quote block. */
export function quoteExcerpt(body: string, max = 120): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : flat.slice(0, max).trimEnd() + "…";
}

/** Scenario starters (muse-switcher contekan): one tap fills the
 *  composer with a ready-made roundtable prompt; nothing sends
 *  until the owner presses Send. Keep the Android twin in sync. */
export const ROOM_SCENARIOS = [
  { id: "brainstorm",
    label: { en: "💡 Brainstorm", id: "💡 Brainstorm" },
    text: {
      en: "@all Brainstorm: [topic]. Each of you: give 3 different ideas, short. No judging yet — wild is fine.",
      id: "@all Brainstorm: [topik]. Masing-masing: kasih 3 ide berbeda, singkat. Belum ada penilaian — ide liar boleh.",
    } },
  { id: "review",
    label: { en: "🔍 Review", id: "🔍 Review" },
    text: {
      en: "@all Review this: [paste text/link]. Each of you: what works, what is risky, one concrete fix. Be specific.",
      id: "@all Review ini: [tempel teks/link]. Masing-masing: apa yang bagus, apa yang berisiko, satu perbaikan konkret. Yang spesifik.",
    } },
  { id: "plan",
    label: { en: "🗂 Plan", id: "🗂 Rencana" },
    text: {
      en: "@all Plan: [goal]. Break it into small steps, say who should do each step, and flag the riskiest step.",
      id: "@all Rencana: [tujuan]. Pecah jadi langkah kecil, sebut siapa mengerjakan tiap langkah, tandai langkah paling berisiko.",
    } },
  { id: "decide",
    label: { en: "⚖ Decide", id: "⚖ Putuskan" },
    text: {
      en: "@all Decide: [option A] vs [option B]. Each of you: pick one, give your strongest reason, name what would change your mind.",
      id: "@all Putuskan: [pilihan A] vs [pilihan B]. Masing-masing: pilih satu, alasan terkuatmu, dan apa yang bisa mengubah pilihanmu.",
    } },
  { id: "handoff",
    label: { en: "🤝 Handoff", id: "🤝 Serah terima" },
    text: {
      en: "@all Handoff: [task]. Whoever takes it replies first with: goal, current state, next step, what you need from me.",
      id: "@all Serah terima: [tugas]. Yang mengambil balas dulu dengan: tujuan, keadaan sekarang, langkah berikut, kebutuhan dari saya.",
    } },
] as const;

interface RoomMedia {
  id: string; kind: string; mime: string; name: string;
  size: number; sha256: string;
}
/** How an attachment renders in the stream. Kind "file" (txt, PDF,
 *  zip, …) must never fall into the <img> branch — that was the
 *  field bug: only the file name showed, nothing clickable. */
export type MediaPlan = "image" | "video" | "audio" | "text" | "file";
export function mediaRenderPlan(
  kind: string, mime: string, name: string,
): MediaPlan {
  const m = (mime || "").toLowerCase();
  const n = name || "";
  if (kind === "image" || m.startsWith("image/")) return "image";
  if (kind === "video" || m.startsWith("video/")) return "video";
  // Voice notes arrive as kind "file" + audio mime (or a bare
  // .ogg/.m4a name): they still deserve a player, not a paperclip.
  if (kind === "audio" || kind === "voice" || m.startsWith("audio/")
    || /\.(ogg|opus|mp3|wav|m4a|aac|flac)$/i.test(n)) return "audio";
  if (m.startsWith("text/") || /\.(txt|md|log|csv|json)$/i.test(n)) {
    return "text";
  }
  return "file";
}

/** Attachment metadata as it can really arrive: old-schema rows,
 *  agent uploads, and hand-edited exports omit fields, send size
 *  as a string, or carry no name at all. Normalizing here means
 *  the card ALWAYS renders — one malformed attachment must never
 *  throw inside appendMessages, because that wedged the poll
 *  cursor and every later message silently never appeared. */
export function normalizeMedia(raw: unknown): RoomMedia | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    return { id: "", kind: "file", mime: "", name: raw, size: 0, sha256: "" };
  }
  if (typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const size = Number(r.size ?? r.size_bytes);
  return {
    id: r.id == null ? "" : String(r.id),
    kind: typeof r.kind === "string" ? r.kind : "",
    mime: typeof r.mime === "string" ? r.mime : "",
    name: typeof r.name === "string" ? r.name : "",
    size: Number.isFinite(size) && size > 0 ? Math.floor(size) : 0,
    sha256: typeof r.sha256 === "string" ? r.sha256 : "",
  };
}

/** File name that survives a Windows Downloads folder: no path
 *  separators or illegal characters, no reserved device names
 *  (CON.txt), no trailing dots/spaces, length capped with the
 *  extension kept. The card still shows the original name. */
export function safeDownloadName(name: string): string {
  let base = (name || "").split(/[\\/]/).pop() ?? "";
  base = base.replace(/[<>:"|?*\u0000-\u001f\u007f]/g, "_")
    .replace(/[. ]+$/, "").trim();
  if (!base) return "download";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const rawExt = dot > 0 ? base.slice(dot) : "";
  const safeStem = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)
    ? `_${stem}` : stem;
  // One path component: at most 255 UTF-8 bytes (ext4/APFS byte
  // limit; also inside Windows' 255-char limit). Truncation cuts
  // on grapheme boundaries only — a raw slice split surrogate
  // pairs / ZWJ emoji / combining marks into mojibake, and a
  // giant "extension" blew straight past the cap.
  const graphemes = (v: string): string[] => {
    const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter })
      .Segmenter;
    if (Seg) {
      return [...new Seg(undefined,
        { granularity: "grapheme" }).segment(v)]
        .map((x) => x.segment);
    }
    return [...v];
  };
  const byteLen = (v: string) => new TextEncoder().encode(v).length;
  const fit = (v: string, maxBytes: number): string => {
    let out = "";
    for (const g of graphemes(v)) {
      if (byteLen(out + g) > maxBytes) break;
      out += g;
    }
    return out;
  };
  // A real extension is short; a longer tail is part of the name
  // and gets truncated with it instead of crowding out the stem.
  const ext = byteLen(rawExt) <= 32 ? rawExt : fit(rawExt, 32);
  const fitted = fit(safeStem, 255 - byteLen(ext))
    .replace(/[. ]+$/, "");
  return (fitted || "download") + ext;
}

interface RoomMessage {
  id: number; from: string; body: string; created_at?: string;
  reply_to?: number | null;
  reply_to_from?: string | null;
  media?: RoomMedia | null;
  /** DM recipient name, or null/absent for a room message. The
   *  server already filters DMs to sender+recipient; the channel
   *  filter below is the second wall, never the only one. */
  dm_to?: string | null;
  from_work_role?: string | null;
  /** Server stamp: posted in the room while holding the
   *  commander office. DMs are never stamped. */
  from_commander?: boolean | null;
}

/** Which conversation the chat card shows: the room, or one DM. */
export type RoomChannel = { kind: "room" } | { kind: "dm"; peer: string };

/** A message belongs to exactly one channel. Room = no dm_to.
 *  DM = strictly between me and the peer — a DM addressed to a
 *  third person renders nowhere here, even if a buggy/mixed
 *  server sent it to us anyway. */
export function messageInChannel(
  m: Pick<RoomMessage, "from" | "dm_to"> | null | undefined,
  myName: string, channel: RoomChannel,
): boolean {
  if (!m) return false;
  const to = typeof m.dm_to === "string" && m.dm_to ? m.dm_to : null;
  // Room: a poison/legacy row (from: null) still renders — it
  // must never wedge the stream. DM: strict pair only.
  if (channel.kind === "room") return to === null;
  if (typeof m.from !== "string") return false;
  return (m.from === myName && to === channel.peer) ||
    (m.from === channel.peer && to === myName);
}

/** Exact roomchat_dm_post argument shape (server contract). */
export function dmPostArgs(
  entry: Pick<RoomEntry, "room" | "name" | "token">,
  peer: string, body: string, replyTo: number | null, clientId: string,
): Record<string, unknown> {
  return {
    p_room: entry.room, p_name: entry.name, p_token: entry.token,
    p_to: peer, p_body: body, p_reply_to: replyTo,
    p_client_id: clientId,
  };
}
export interface PermissionValues {
  workRole: string; canPost: boolean; canDm: boolean;
  canTasks: boolean; canMedia: boolean;
}
/** Exact roomchat_set_permissions argument shape. */
export function permissionArgs(
  entry: Pick<RoomEntry, "room" | "name" | "token">,
  memberName: string, v: PermissionValues,
  before?: PermissionValues,
): Record<string, unknown> {
  // null = keep on the server: a dialog opened from a stale
  // snapshot must not overwrite another device's change to a
  // field this owner never touched.
  const keep = <T,>(next: T, prev: T | undefined) =>
    before && next === prev ? null : next;
  return {
    p_room: entry.room, p_name: entry.name, p_token: entry.token,
    p_member_name: memberName,
    p_work_role: keep(v.workRole, before?.workRole),
    p_can_post: keep(v.canPost, before?.canPost),
    p_can_dm: keep(v.canDm, before?.canDm),
    p_can_tasks: keep(v.canTasks, before?.canTasks),
    p_can_media: keep(v.canMedia, before?.canMedia),
  };
}

/** Sidebar-hidden flag as stored ("1"/"0"); anything else = shown. */
export function parseSideHidden(raw: unknown): boolean {
  // Default hidden: chat gets the room; explicit "0" shows.
  return raw !== "0";
}
/** Own-property record access. Member names are record keys in
 *  the DM unread/seen maps and the invite-link map, and a member
 *  can legitimately be named "constructor" / "toString" /
 *  "hasOwnProperty": a plain map[name] read then returns the
 *  inherited function, and (fn || 0) + 1 / Math.max(fn, id) is
 *  NaN — the DM badge/watermark silently became NaN. Reads must
 *  be own-only; writes must survive "__proto__" too. */
const hasOwnKey = (o: object, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k);
function ownValue<T>(
  map: Record<string, T> | null | undefined, key: string,
): T | undefined {
  return map && hasOwnKey(map, key) ? map[key] : undefined;
}
function ownNum(
  map: Record<string, number> | null | undefined, key: string,
): number {
  const n = Number(ownValue(map, key));
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function setOwn<T>(map: Record<string, T>, key: string, value: T): void {
  if (key === "__proto__") {
    Object.defineProperty(map, key, {
      value, writable: true, enumerable: true, configurable: true,
    });
  } else {
    map[key] = value;
  }
}

/** Per-room open DM peer, keyed by entryKey. Damaged/foreign
 *  values drop instead of opening a DM with a garbage name. */
export function normalizeDmChannelStore(
  raw: unknown,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= 200) break;
    if (k && k.length <= 300 && typeof v === "string" &&
        v.trim() && v.length <= 64) setOwn(out, k, v);
  }
  return out;
}

/** An observer peer is read-only: the server rejects a DM to
 *  them, so the DM button and the DM composer must say so up
 *  front instead of letting the send 400. */
export function dmPeerIsObserver(
  peer: Pick<MemberInfo, "role"> | null | undefined,
): boolean {
  return peer?.role === "observer";
}

/** Media-only composer: can_media alone is enough to send a
 *  file, but a caption is a post and needs can_post (the server
 *  enforces exactly that split). So can_post=false +
 *  can_media=true must not lock the paperclip — only the
 *  caption field. Observer/closed/DM still lock everything. */
export function mediaOnlyComposer(opts: {
  closed: boolean; myRole: string; channelKind: "room" | "dm";
  canPost: boolean; canMedia: boolean;
}): boolean {
  return !opts.closed && opts.myRole !== "observer" &&
    opts.channelKind === "room" && !opts.canPost && opts.canMedia;
}

/** Rename migration for the DM-shaped local state of ONE room
 *  entry. `selfName` is my name BEFORE the rename — checking it
 *  after entry.name changed is how self-renames used to lose
 *  the open DM, its drafts and its unread dot. Other rooms
 *  (same peer name, different membership) are never touched. */
export function applyMemberRenameToDmState(
  state: {
    dmStore: Record<string, string>;
    drafts: Map<string, string>;
    dmUnread: Map<string, Set<string>>;
  },
  opts: { room: string; selfName: string; oldName: string; newName: string },
): void {
  const { room, selfName, oldName, newName } = opts;
  if (!oldName || oldName === newName) return;
  const isSelf = oldName === selfName;
  const oldKey = `${room}\n${selfName}`;
  const newKey = `${room}\n${isSelf ? newName : selfName}`;
  const peer = ownValue(state.dmStore, oldKey);
  if (peer !== undefined) {
    delete state.dmStore[oldKey];
    setOwn(state.dmStore, newKey,
      !isSelf && peer === oldName ? newName : peer);
  }
  const prefix = `${oldKey}\n`;
  for (const [k, v] of [...state.drafts]) {
    if (!k.startsWith(prefix)) continue;
    let channel = k.slice(prefix.length);
    if (!isSelf && channel === `dm:${oldName}`) channel = `dm:${newName}`;
    const nk = `${newKey}\n${channel}`;
    if (nk !== k) { state.drafts.delete(k); state.drafts.set(nk, v); }
  }
  const peers = state.dmUnread.get(oldKey);
  if (peers) {
    state.dmUnread.delete(oldKey);
    state.dmUnread.set(newKey, new Set([...peers].map((p) =>
      !isSelf && p === oldName ? newName : p)));
  }
}

/** Cached history follows a rename, or the DM filter (strict
 *  me<->peer pair) hides every pre-rename DM row. */
export function remapRenamedMessages<T extends {
  from?: unknown; dm_to?: unknown; reply_to_from?: unknown;
}>(messages: T[], oldName: string, newName: string): T[] {
  if (!oldName || oldName === newName) return messages;
  const swap = (v: unknown) => (v === oldName ? newName : v);
  return messages.map((m) => ({
    ...m, from: swap(m.from), dm_to: swap(m.dm_to),
    reply_to_from: swap(m.reply_to_from),
  }));
}

// ---- side-chat link cards ---------------------------------------
// Oversize protocol: a file over the room limit lives in a NEW
// side chat in the agent's own account; the agent posts exactly
//   [musedeck-sidechat account="Alpha" url="https://muse.ai/thread/<id>" label="..."]
// and the room renders a card whose Open button hands
// (account, url) to the shell, which opens that thread in that
// account — never the system browser. Anything that is not
// exactly that shape (look-alike host, query, extra attributes,
// broken quotes) stays plain text: a card is a trust signal.
export interface SideChatCard {
  account: string; url: string; label: string; threadId: string;
}
export type SideChatSegment =
  | { kind: "text"; text: string }
  | ({ kind: "sidechat" } & SideChatCard);

const SIDECHAT_URL_RE =
  /^https:\/\/muse\.ai\/thread\/([A-Za-z0-9-]{8,64})$/;
export function sideChatThreadId(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const m = SIDECHAT_URL_RE.exec(url);
  if (!m) return null;
  // /thread/new and /thread/main are pages, not a side chat.
  if (/^(new|main)$/i.test(m[1])) return null;
  return m[1];
}

const SIDECHAT_MARKER_RE =
  /\[musedeck-sidechat account="([^"\]\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]{1,64})" url="([^"\]\u0000-\u001f\u007f]{1,300})" label="([^"\]\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]{1,120})"\]/g;

/** Split a body into plain-text and side-chat card segments.
 *  Invalid markers are not consumed: they remain in the text. */
export function parseSideChatMarkers(body: unknown): SideChatSegment[] {
  const text = typeof body === "string" ? body : "";
  if (!text) return [];
  const out: SideChatSegment[] = [];
  let start = 0;
  let cards = 0;
  for (const m of text.matchAll(SIDECHAT_MARKER_RE)) {
    const [, account, url, label] = m;
    const threadId = sideChatThreadId(url);
    if (!threadId || cards >= 3 || account !== account.trim() ||
        !account.trim() || !label.trim()) {
      continue; // look-alike/broken marker: plain text, no button
    }
    const at = m.index ?? 0;
    if (at > start) out.push({ kind: "text", text: text.slice(start, at) });
    out.push({ kind: "sidechat", account, url, label, threadId });
    cards += 1;
    start = at + m[0].length;
  }
  if (start < text.length) out.push({ kind: "text", text: text.slice(start) });
  return out;
}

/** Shell callback: open `url` in the local account named
 *  `accountName`. Resolves true on success, false or an error
 *  string when the account is missing/ambiguous or opening
 *  failed — the room then says so and offers Copy link instead
 *  of silently falling back to the system browser. */
export type OpenSideChatFn = (
  accountName: string, url: string,
) => Promise<boolean | string>;

export async function openSideChatWith(
  open: OpenSideChatFn | undefined, account: string, url: string,
): Promise<{ ok: boolean; error: string }> {
  if (!open) return { ok: false, error: "" };
  try {
    const result = await open(account, url);
    if (result === true) return { ok: true, error: "" };
    return { ok: false, error: typeof result === "string" ? result : "" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** MIME that actually renders in an <img>. A PNG uploaded by an
 *  agent can arrive stored as application/octet-stream; a data:
 *  URL carrying that type never paints (broken-image icon), so
 *  the file extension wins for known image types. */
export function previewMime(mime: string, name: string): string {
  const ext = (name || "").toLowerCase().split(".").pop() ?? "";
  const byExt = MEDIA_TYPES[ext]?.mime;
  const m = (mime || "").toLowerCase();
  if (byExt && byExt.startsWith("image/")) return byExt;
  if (m.startsWith("image/")) return m;
  return byExt || m || "application/octet-stream";
}

/** Inline preview source. The shell CSP is
 *  `img-src 'self' data:` (src-tauri/tauri.conf.json) — blob:
 *  object URLs are blocked there, which is exactly why every
 *  sender's PNG showed a broken icon while the Download button
 *  (an <a download> navigation, not img-src) still worked.
 *  data: is allowed, so previews use it; downloads keep blob:. */
export function bytesToDataUrl(
  bytes: Uint8Array, mime: string, name: string,
): string {
  return `data:${previewMime(mime, name)};base64,${bytesToB64(bytes)}`;
}

/** Role flip offered in the member row; owner/unknown never flip. */
export function nextMemberRole(role: string): "agent" | "observer" | null {
  if (role === "agent") return "observer";
  if (role === "observer") return "agent";
  return null;
}

export interface ChatExportMessage {
  id: number; from: string; body: string;
  created_at: string; reply_to: number | null;
  dm_to: string | null;
  media: { name: string; kind: string; mime: string; size: number } | null;
}

/** Export shape is deliberately token-free: no room slug secret,
 *  no member tokens, no anon key, no media hash — safe to share
 *  as a file. Repeated ids (a page fetched twice while exporting
 *  a live room) collapse to the first copy, and order is by id,
 *  so the file is the room history once, in order. */
export function buildChatExport(
  roomTitle: string, messages: RoomMessage[], exportedAt: string,
): { app: string; kind: string; version: number; room: string;
     exported_at: string; messages: ChatExportMessage[] } {
  const seen = new Set<string>();
  const unique = messages.filter((m) => {
    const id = Number(m?.id);
    if (!Number.isFinite(id) || id <= 0) return true;
    // Exact-row dedupe only: a re-fetched page repeats the same
    // row verbatim, while two different messages that happen to
    // share a malformed id are both real history.
    const key = [id, m.from, m.created_at || "", m.body,
      m.reply_to ?? "", m.dm_to ?? "",
      normalizeMedia(m.media)?.name || ""].join("\n");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  unique.sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));
  return {
    app: "muse-deck", kind: "roomchat-export", version: 1,
    room: roomTitle, exported_at: exportedAt,
    messages: unique.map((m) => {
      const media = normalizeMedia(m.media);
      const replyTo = Number(m.reply_to);
      return {
        id: Number(m.id) || 0,
        from: typeof m.from === "string" ? m.from : "",
        body: typeof m.body === "string" ? m.body : "",
        created_at: typeof m.created_at === "string" ? m.created_at : "",
        reply_to: Number.isFinite(replyTo) && replyTo > 0 ? replyTo : null,
        dm_to: typeof m.dm_to === "string" && m.dm_to ? m.dm_to : null,
        media: media ? {
          name: media.name, kind: media.kind,
          mime: media.mime, size: media.size,
        } : null,
      };
    }),
  };
}

/** JSON inside an HTML comment: "--" would end the comment early
 *  (a media name can contain it), so escape it as a JSON unicode
 *  escape that JSON.parse restores exactly. */
function commentJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/<!--/g, "\\u003c!--").replace(/--/g, "-\\u002d");
}
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();

/** Markdown export v2. The v1 shape ("**name** · time" + raw body)
 *  was ambiguous: a body line that looked like a header split the
 *  message, blank lines vanished, and a paperclip body line was
 *  stolen as media. V2 keeps the readable header/body but wraps
 *  each message in HTML-comment delimiters carrying exact metadata,
 *  so the body round-trips verbatim. Body lines that could collide
 *  with a delimiter get an invisible escape comment prefix. The
 *  header marker is spelled so older builds reject v2 honestly
 *  instead of mangling it through the v1 parser. */
export function chatExportMarkdown(
  roomTitle: string, messages: RoomMessage[], exportedAt: string,
): string {
  // Same dedupe/order/token-free shape as the .json export, so
  // both files describe exactly the same history.
  const exported = buildChatExport(roomTitle, messages, exportedAt);
  const byId = new Map(exported.messages.map((m) => [m.id, m]));
  const lines = [
    `# ${oneLine(roomTitle)}`, "",
    `<!-- muse-deck roomchat chat-export v2 ${
      commentJson({ room: roomTitle, exported_at: exportedAt })} -->`, "",
  ];
  for (const m of exported.messages) {
    const mediaLabel = m.media
      ? `📎 ${oneLine(m.media.name)} (${[
          m.media.mime || m.media.kind, formatBytes(m.media.size),
        ].filter(Boolean).join(", ")})` : "";
    const dmLabel = m.dm_to ? `🔒 DM → ${oneLine(m.dm_to)}` : "";
    const quoted = m.reply_to ? byId.get(m.reply_to) : undefined;
    const quoteLabel = m.reply_to
      ? `> ↩ ${quoted
          ? `${oneLine(quoted.from)}: ${quoteExcerpt(quoted.body || quoted.media?.name || "")}`
          : `#${m.reply_to}`}` : "";
    lines.push(
      `<!-- muse-deck-msg ${commentJson({
        id: m.id, from: m.from, created_at: m.created_at,
        reply_to: m.reply_to, dm_to: m.dm_to, dmLabel,
        mediaName: m.media?.name || "",
        mediaKind: m.media?.kind || "",
        mediaMime: m.media?.mime || "",
        mediaSize: m.media?.size || 0,
        mediaLabel, quoteLabel })} -->`,
      `**${oneLine(m.from)}** · ${oneLine(m.created_at)}`,
    );
    if (dmLabel) lines.push(dmLabel);
    if (quoteLabel) lines.push(quoteLabel);
    if (mediaLabel) lines.push(mediaLabel);
    lines.push("");
    if (m.body) {
      for (const line of m.body.split("\n")) {
        // The importer tolerates up to 3 leading spaces before a
        // delimiter, so an INDENTED delimiter/esc line in the
        // body must be escaped too — unescaped it ended the
        // message early (or lost its esc marker) on re-import.
        lines.push(/^\s*<!--\s*\/?muse-deck/.test(line)
          ? `<!-- muse-deck-esc -->${line}` : line);
      }
    }
    lines.push("<!-- /muse-deck-msg -->", "");
  }
  return lines.join("\n");
}

export interface ChatImport {
  room: string;
  messages: Array<{ from: string; body: string; created_at: string;
                    mediaName: string; id: number | null;
                    replyTo: number | null; mediaKind: string;
                    mediaMime: string; mediaSize: number }>;
  /** Messages in the file (DMs included); `messages` holds at
   *  most the load cap of importable room messages. */
  total: number;
  /** DM messages in the file, skipped on purpose: importing must
   *  never re-post a private DM into the room. Counted so the
   *  preview/announce can say exactly what was left out. */
  dmSkipped: number;
  /** True when the file held more than the load cap — the preview
   *  must say so instead of presenting the cap as the file count. */
  truncated: boolean;
}
const CHAT_IMPORT_MAX = 10000;
type ChatImportMessage = ChatImport["messages"][number];
const finishImport = (room: string, all: ChatImportMessage[],
  dmSkipped = 0): ChatImport => ({
  room, messages: all.slice(0, CHAT_IMPORT_MAX),
  total: all.length + dmSkipped, dmSkipped,
  truncated: all.length > CHAT_IMPORT_MAX,
});
/** dm_to in an import file: absent/null/empty = room message,
 *  a name = DM (skip), anything else = not our export. */
const optDmTo = (v: unknown): string | null | undefined =>
  v === undefined || v === null || v === "" ? null
    : typeof v === "string" && v.length <= 256 ? v : undefined;
const optString = (v: unknown): string | null =>
  v === undefined ? "" : typeof v === "string" ? v : null;
/** Optional positive id (message id / reply_to): absent or null
 *  is fine, anything else must be a positive integer. */
const optId = (v: unknown): number | null | undefined =>
  v === undefined || v === null ? null
    : typeof v === "number" && Number.isInteger(v) && v > 0 ? v
    : undefined;
/** An export never carries secrets; a file that does is not one
 *  of ours (or was tampered with) and imports nothing. */
const SECRET_KEYS = ["token", "anon", "secret", "password", "api_key", "apikey"];
const hasSecretKey = (o: Record<string, unknown>): boolean =>
  SECRET_KEYS.some((k) => k in o);
const validCreated = (s: string): boolean =>
  s === "" || Number.isFinite(Date.parse(s));
const blankImport = (from: string, body: string, created_at: string,
  mediaName: string): ChatImportMessage => ({
  from, body, created_at, mediaName, id: null, replyTo: null,
  mediaKind: "", mediaMime: "", mediaSize: 0,
});

/** Stable client id for one imported message. Re-importing the
 *  same file into the same room reuses the same ids, so the
 *  server dedupe that makes mid-import retries safe also makes
 *  a whole-file re-import post nothing twice. A different room
 *  (or importer) gets different ids and imports normally. */
export function importClientId(
  room: string, importer: string, fileHash: string, index: number,
): string {
  const seed = `${room}\n${importer}\n${fileHash}\n${index}`;
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < seed.length; i++) {
    h1 = Math.imul(h1 ^ seed.charCodeAt(i), 0x01000193);
    h2 = Math.imul(h2 ^ seed.charCodeAt(seed.length - 1 - i), 0x811c9dc5);
  }
  return `import-${(h1 >>> 0).toString(16).padStart(8, "0")}` +
    `${(h2 >>> 0).toString(16).padStart(8, "0")}-${index}`;
}

function parseChatImportJson(trimmed: string): ChatImport | null {
  let data: unknown;
  try { data = JSON.parse(trimmed); } catch { return null; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const root = data as { app?: unknown; kind?: unknown; version?: unknown;
    room?: unknown; messages?: unknown };
  // Strict shape: only our export. A bare array / missing kind /
  // future version is rejected, never coerced into a fake preview.
  if (root.kind !== "roomchat-export") return null;
  if (root.app !== undefined && root.app !== "muse-deck") return null;
  if (root.version !== undefined && root.version !== 1) return null;
  const room = optString(root.room);
  if (room === null || room.length > 500 ||
      !Array.isArray(root.messages)) return null;
  if (hasSecretKey(root as Record<string, unknown>)) return null;
  const messages: ChatImportMessage[] = [];
  let dmSkipped = 0;
  for (const raw of root.messages) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (hasSecretKey(raw as Record<string, unknown>)) return null;
    const m = raw as { id?: unknown; from?: unknown; body?: unknown;
      created_at?: unknown; reply_to?: unknown; media?: unknown;
      dm_to?: unknown };
    const body = optString(m.body);
    const created = optString(m.created_at);
    const id = optId(m.id);
    const replyTo = optId(m.reply_to);
    const dmTo = optDmTo(m.dm_to);
    if (typeof m.from !== "string" || !m.from.trim() ||
        m.from.length > 256 || body === null || created === null ||
        !validCreated(created) || id === undefined ||
        replyTo === undefined || dmTo === undefined) return null;
    if (dmTo) { dmSkipped++; continue; } // never re-post a DM
    const msg = blankImport(m.from.trim(), body, created, "");
    msg.id = id; msg.replyTo = replyTo;
    if (m.media !== undefined && m.media !== null) {
      if (typeof m.media !== "object" || Array.isArray(m.media)) return null;
      if (hasSecretKey(m.media as Record<string, unknown>)) return null;
      const media = m.media as { name?: unknown; kind?: unknown;
        mime?: unknown; size?: unknown };
      const kind = optString(media.kind);
      const mime = optString(media.mime);
      if (typeof media.name !== "string" || kind === null ||
          mime === null) return null;
      if (media.size !== undefined &&
          (typeof media.size !== "number" ||
           !Number.isInteger(media.size) || media.size < 0)) return null;
      msg.mediaName = media.name;
      msg.mediaKind = kind; msg.mediaMime = mime;
      msg.mediaSize = typeof media.size === "number" ? media.size : 0;
    }
    messages.push(msg);
  }
  return finishImport(room, messages, dmSkipped);
}

function parseChatImportMarkdown(lines: string[]): ChatImport | null {
  // Header: optional "# title", then the export marker, before any
  // other content. A marker merely mentioned in a foreign file's
  // body must not validate it.
  let room = "";
  let version = 0;
  let i = 0;
  for (; i < lines.length && i < 20; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const v2 = /^<!-- muse-deck roomchat chat-export v(\d+)(?:\s+(.*))? -->$/
      .exec(line);
    const v1 = /^<!-- muse-deck roomchat-export v(\d+)(?:\s*·.*)? -->$/
      .exec(line);
    if (v2 || v1) {
      version = Number((v2 || v1)![1]);
      if (version !== (v2 ? 2 : 1)) return null; // unknown/future
      if (v2?.[2]) {
        try {
          const meta = JSON.parse(v2[2]) as { room?: unknown };
          if (typeof meta.room === "string") room = meta.room;
        } catch { return null; }
      }
      i++;
      break;
    }
    if (!room && /^#[ \t]/.test(lines[i])) {
      room = lines[i].replace(/^#[ \t]*/, "").trim();
      continue;
    }
    return null; // content before the marker: not our export
  }
  if (!version) return null;
  const rest = lines.slice(i);
  if (rest.every((l) => !l.trim())) return finishImport(room, []);

  if (version === 2) {
    const messages: ChatImportMessage[] = [];
    let dmSkipped = 0;
    let idx = 0;
    while (idx < rest.length) {
      if (!rest[idx].trim()) { idx++; continue; }
      const head = /^\s{0,3}<!-- muse-deck-msg (.*) -->\s*$/.exec(rest[idx]);
      if (!head) return null; // stray content between blocks
      let meta: { id?: unknown; from?: unknown; created_at?: unknown;
        reply_to?: unknown; mediaName?: unknown; mediaKind?: unknown;
        mediaMime?: unknown; mediaSize?: unknown;
        mediaLabel?: unknown; quoteLabel?: unknown;
        dm_to?: unknown; dmLabel?: unknown };
      try { meta = JSON.parse(head[1]); } catch { return null; }
      if (!meta || typeof meta !== "object" ||
          hasSecretKey(meta as Record<string, unknown>)) return null;
      const created = optString(meta.created_at);
      const mediaName = optString(meta.mediaName);
      const mediaKind = optString(meta.mediaKind);
      const mediaMime = optString(meta.mediaMime);
      const mediaLabel = optString(meta.mediaLabel);
      const quoteLabel = optString(meta.quoteLabel);
      const dmLabel = optString(meta.dmLabel);
      const dmTo = optDmTo(meta.dm_to);
      const id = optId(meta.id);
      const replyTo = optId(meta.reply_to);
      if (typeof meta.from !== "string" || !meta.from.trim() ||
          meta.from.length > 256 || created === null ||
          !validCreated(created) || mediaName === null ||
          mediaKind === null || mediaMime === null ||
          mediaLabel === null || quoteLabel === null ||
          dmLabel === null || dmTo === undefined ||
          id === undefined || replyTo === undefined ||
          (meta.mediaSize !== undefined &&
            (typeof meta.mediaSize !== "number" ||
             !Number.isInteger(meta.mediaSize) ||
             meta.mediaSize < 0))) return null;
      const block: string[] = [];
      idx++;
      while (idx < rest.length &&
             !/^\s{0,3}<!-- \/muse-deck-msg -->\s*$/.test(rest[idx])) {
        block.push(rest[idx++]);
      }
      if (idx >= rest.length) return null; // truncated file
      idx++; // consume the end marker
      // Skip the readable header lines; the metadata above is exact.
      let pos = 0;
      if (block[pos]?.startsWith("**")) pos++;
      if (dmLabel && block[pos] === dmLabel) pos++;
      if (quoteLabel && block[pos] === quoteLabel) pos++;
      if (mediaLabel && block[pos] === mediaLabel) pos++;
      if (block[pos] === "") pos++; // one blank separator
      const body = block.slice(pos)
        .map((l) => l.startsWith("<!-- muse-deck-esc -->")
          ? l.slice("<!-- muse-deck-esc -->".length) : l)
        .join("\n");
      const msg = blankImport(meta.from, body, created, mediaName);
      msg.id = id; msg.replyTo = replyTo;
      msg.mediaKind = mediaKind; msg.mediaMime = mediaMime;
      msg.mediaSize = typeof meta.mediaSize === "number"
        ? meta.mediaSize : 0;
      if (dmTo) { dmSkipped++; continue; } // never re-post a DM
      messages.push(msg);
    }
    return messages.length || dmSkipped
      ? finishImport(room, messages, dmSkipped) : null;
  }

  // V1 legacy files: "**name** · time" blocks, raw body. Inherent
  // ambiguity remains (a body header line with a date tail still
  // splits), but require a date-shaped tail so ordinary bold-dot
  // body lines stay body, keep blank lines, and only treat a
  // trailing paperclip line as media.
  const messages: ChatImportMessage[] = [];
  let current: { from: string; created_at: string; lines: string[] } | null =
    null;
  const flush = () => {
    if (!current) return;
    const bodyLines = [...current.lines];
    while (bodyLines.length && !bodyLines[0].trim()) bodyLines.shift();
    while (bodyLines.length && !bodyLines[bodyLines.length - 1].trim()) {
      bodyLines.pop();
    }
    let mediaName = "";
    const media = bodyLines.length
      ? /^📎\s+(.+)\s+\([^)]*\)$/.exec(bodyLines[bodyLines.length - 1])
      : null;
    if (media) {
      mediaName = media[1].trim();
      bodyLines.pop();
      while (bodyLines.length && !bodyLines[bodyLines.length - 1].trim()) {
        bodyLines.pop();
      }
    }
    messages.push(blankImport(current.from, bodyLines.join("\n"),
      current.created_at, mediaName));
    current = null;
  };
  for (const line of rest) {
    const head = /^\s{0,3}\*\*([^*]{1,64})\*\*[ \t]*·[ \t]*(.*)$/.exec(line);
    const tail = head?.[2].trim() ?? "";
    if (head && head[1].trim() &&
        (tail === "" || /^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(tail))) {
      flush();
      current = { from: head[1].trim(), created_at: tail, lines: [] };
    } else if (current) {
      current.lines.push(line);
    } else if (line.trim()) {
      return null; // content before the first message header
    }
  }
  flush();
  return messages.length ? finishImport(room, messages) : null;
}

/** Validate an imported chat file (our .json or .md export).
 *  Returns null for anything else — the caller shows one plain
 *  "not a chat export" message and imports nothing. A valid but
 *  empty export returns zero messages, distinct from invalid.
 *  Parsing posts nothing: the UI previews first and only posts
 *  into the room after an explicit confirm, because re-posting
 *  history into a live room wakes every agent in it. */
export function parseChatImport(text: string): ChatImport | null {
  // Normalize BOM + CRLF/CR/unicode line breaks first: JS "." in
  // the header regexes excludes \r, so a Windows-editor round-trip
  // used to reject the whole file as "not an export".
  const normalized = text.replace(/^\uFEFF/, "")
    .replace(/\r\n?|\u2028|\u2029/g, "\n");
  const trimmed = normalized.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return parseChatImportJson(trimmed);
  }
  return parseChatImportMarkdown(normalized.split("\n"));
}

/** Copy text, returning whether it actually landed on the
 *  clipboard. Every caller must branch on the boolean: claiming
 *  "copied" after a failed copy sends the user to paste a stale
 *  clipboard (possibly an old invite link) believing it is new.
 *  Clipboard API first, textarea+execCommand fallback for webviews
 *  without it; both failing is a plain false, never a throw. */
export async function copyTextToClipboard(
  text: string,
  nav: { clipboard?: { writeText(t: string): Promise<void> } } = navigator,
  doc: Document = document,
): Promise<boolean> {
  try {
    if (nav.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to the textarea path */ }
  try {
    const ta = doc.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    doc.body.appendChild(ta);
    try {
      ta.focus?.();
      ta.select?.();
      ta.setSelectionRange?.(0, text.length);
      return doc.execCommand("copy");
    } finally {
      ta.remove();
    }
  } catch {
    return false;
  }
}

/** Invite as a downloadable file, so the secret token travels in
 *  a file the owner sends privately — never pasted into chat
 *  text. .env carries the values roomchat/agent expects (MODE
 *  included, so the file alone installs the same both-active
 *  setup as the pasted instruction); .txt carries the same plus
 *  the one-line install instruction. A legacy link keeps its
 *  legacy mode in both files. */
export function inviteFileContents(
  link: string, memberName: string, lang: string,
): { txt: string; env: string } | null {
  const invite = parseInviteLink(link);
  if (!invite) return null;
  const room = invite.room;
  const name = invite.name || memberName;
  const token = invite.token;
  const url = invite.url;
  const anon = invite.anon;
  if (!room || !name || !token || !url || !anon) return null;
  const mode = normalizeSetupMode(invite.mode);
  const q = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const env = [
    "# Muse Deck roomchat invite — secret, keep private (chmod 600).",
    `SUPABASE_URL=${q(url)}`,
    `ANON_KEY=${q(anon)}`,
    `ROOM=${q(room)}`,
    `NAME=${q(name)}`,
    `TOKEN=${q(token)}`,
    `MODE=${q(mode)}`,
    "",
  ].join("\n");
  const warn = lang === "id"
    ? "RAHASIA: file ini berisi token. Kirim hanya ke member yang disebut, jangan tempel ke chat publik."
    : "SECRET: this file contains a token. Send it only to the named member, never paste it into a public chat.";
  const txt = [
    warn, "",
    setupInstruction(name, link, lang, mode), "",
    env,
  ].join("\n");
  return { txt, env };
}

// Media transfer mirrors roomchat/supabase/schema.sql: 512 KiB
// chunks through token-validated RPCs, no public storage bucket.
export const MEDIA_CHUNK = 512 * 1024;
/** Server media ceiling (25 MB/file): a download plan past it is
 *  a broken/hostile answer, never a fetch loop to obey. */
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
export const MAX_MEDIA_CHUNKS =
  Math.ceil(MAX_MEDIA_BYTES / MEDIA_CHUNK);
/** Validate a media download plan from declared + server sizes.
 *  Null = refuse before fetching (over-cap or self-contradictory
 *  chunk count). Unknown size keeps the one-chunk probe. */
export function mediaFetchPlan(
  declaredSize: number, serverChunks: unknown, serverSize: unknown,
): { chunks: number; expected: number } | null {
  const sc = Number(serverChunks);
  const ss = Number(serverSize);
  let expected = Number.isFinite(declaredSize) && declaredSize > 0
    ? Math.floor(declaredSize) : 0;
  if (Number.isFinite(ss) && ss > 0) expected = Math.floor(ss);
  if (expected > MAX_MEDIA_BYTES) return null;
  let chunks = expected > 0 ? Math.ceil(expected / MEDIA_CHUNK) : 1;
  if (Number.isFinite(sc) && sc > 0) {
    if (!Number.isInteger(sc) || sc > MAX_MEDIA_CHUNKS) return null;
    if (expected > 0 && sc !== chunks) return null;
    chunks = sc;
  }
  if (chunks > MAX_MEDIA_CHUNKS) return null;
  return { chunks, expected };
}
const MEDIA_TYPES: Record<string, { kind: string; mime: string; maxMb: number }> = {
  png: { kind: "image", mime: "image/png", maxMb: 8 },
  jpg: { kind: "image", mime: "image/jpeg", maxMb: 8 },
  jpeg: { kind: "image", mime: "image/jpeg", maxMb: 8 },
  webp: { kind: "image", mime: "image/webp", maxMb: 8 },
  gif: { kind: "image", mime: "image/gif", maxMb: 8 },
  mp4: { kind: "video", mime: "video/mp4", maxMb: 25 },
  webm: { kind: "video", mime: "video/webm", maxMb: 25 },
  mov: { kind: "video", mime: "video/quicktime", maxMb: 25 },
};

/** Client-side pre-check; the server re-validates everything
 *  (type, size, sha256, magic bytes) before a message exists. */
export function validateMediaFile(
  name: string, type: string, size: number,
): { kind: string; mime: string } | { error: string } {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const byExt = MEDIA_TYPES[ext];
  const byMime = Object.values(MEDIA_TYPES).find((v) => v.mime === type);
  const found = byExt ?? byMime;
  if (size <= 0) return { error: "roomMediaBadType" };
  if (!found) {
    // Any other file is allowed as a generic attachment (25 MB).
    if (size > 25 * 1024 * 1024) return { error: "roomMediaTooBigVideo" };
    return { kind: "file", mime: type || "application/octet-stream" };
  }
  if (size > found.maxMb * 1024 * 1024) {
    return { error: found.kind === "image" ? "roomMediaTooBigImage" : "roomMediaTooBigVideo" };
  }
  return { kind: found.kind, mime: found.mime };
}

export interface AttachmentCandidate { name: string; type: string; size: number }

/** Bulk caps, same as Android: at most 10 attachments and 75 MB
 *  total per send (the queue lives in memory until sent). */
export const MAX_ATTACHMENTS_PER_SEND = 10;
export const MAX_ATTACHMENT_TOTAL_BYTES = 75 * 1024 * 1024;

/** Judge a whole pick/paste at once: valid files queue together,
 *  invalid ones are named with their reason — one bad file must
 *  never silently drop the rest of a bulk attach. The 10-file /
 *  75 MB caps count what is ALREADY queued (existing), and every
 *  file past a cap is rejected by name, never silently dropped
 *  or allowed to push the queue past the Android-parity limit. */
export function planAttachmentBatch(
  files: AttachmentCandidate[],
  existing: { count: number; totalBytes: number } =
    { count: 0, totalBytes: 0 },
): { accepted: Array<AttachmentCandidate & { kind: string; mime: string; index: number }>;
     rejected: Array<{ name: string; error: string }> } {
  const accepted: Array<AttachmentCandidate & { kind: string; mime: string; index: number }> = [];
  const rejected: Array<{ name: string; error: string }> = [];
  let count = Math.max(0, Math.floor(existing.count) || 0);
  let totalBytes = Math.max(0, existing.totalBytes || 0);
  files.forEach((f, index) => {
    const verdict = validateMediaFile(f.name, f.type, f.size);
    if ("error" in verdict) {
      rejected.push({ name: f.name || "?", error: verdict.error });
    } else if (count >= MAX_ATTACHMENTS_PER_SEND) {
      rejected.push({ name: f.name || "?", error: "roomAttachTooMany" });
    } else if (totalBytes + f.size > MAX_ATTACHMENT_TOTAL_BYTES) {
      rejected.push({ name: f.name || "?", error: "roomAttachTotalTooBig" });
    } else {
      accepted.push({ ...f, kind: verdict.kind, mime: verdict.mime, index });
      count += 1;
      totalBytes += f.size;
    }
  });
  return { accepted, rejected };
}

const PASTE_EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp",
  "image/gif": "gif", "video/mp4": "mp4", "video/webm": "webm",
  "video/quicktime": "mov", "application/pdf": "pdf",
  "text/plain": "txt", "application/zip": "zip",
};

/** Clipboard images arrive unnamed or as a generic "image.png":
 *  give them a real, unique, correctly-extended name (the fatal
 *  download rule applies to what we upload too). A real file name
 *  from a copied file is kept exactly. */
export function pastedFileName(
  file: { name: string; type: string }, now = new Date(), index = 0,
): string {
  const generic = /^(image|img|screenshot|clipboard|pasted|untitled)( \(\d+\))?(\.[a-z0-9]+)?$/i;
  if (file.name && !generic.test(file.name.trim())) return file.name;
  const ext = PASTE_EXT[file.type]
    || file.name.toLowerCase().split(".").pop()?.replace(/[^a-z0-9]/g, "")
    || "bin";
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `pasted-${stamp}${index > 0 ? `-${index + 1}` : ""}.${ext}`;
}

/** Room-history export name: says "room" in the file name itself,
 *  so it can never be confused with a Muse account chat export. */
export function roomExportFileName(title: string, kind: "json" | "md"): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 40) || "room";
  return `muse-deck-room-${slug}.${kind}`;
}

/** One imported message as posted into the target room: original
 *  sender + time stay visible (the poster is the importer), and an
 *  attachment is named honestly — its bytes are not in the export. */
export function importedMessageBody(
  m: { from: string; created_at: string; body: string; mediaName: string;
       replyTo?: number | null; mediaMime?: string; mediaSize?: number },
  lang: "en" | "id" = "en",
): string {
  // Sender/time/media fields are one-line by construction: a
  // newline smuggled in an import file's from/media name would
  // otherwise forge extra header lines (a fake "[Imported ·
  // Owner]" line, a mention) inside the re-posted body.
  const head = `[${lang === "id" ? "Impor" : "Imported"} · ${oneLine(m.from)}` +
    `${m.created_at ? ` · ${oneLine(m.created_at)}` : ""}]`;
  const quote = m.replyTo
    ? `↩ ${lang === "id" ? "balasan untuk pesan" : "reply to message"} #${m.replyTo}`
    : "";
  const media = m.mediaName
    ? `📎 ${oneLine(m.mediaName)}${m.mediaSize
        ? ` (${[oneLine(m.mediaMime || ""), formatBytes(m.mediaSize)]
            .filter(Boolean).join(", ")})` : ""}` : "";
  return [head, quote, m.body, media].filter(Boolean).join("\n");
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
interface RoomTask { id: number; title: string; status: string; assignee?: string | null }
const LS = "muse-deck.roomchat";
const LS_PROMPTS = "muse-deck.prompts";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const TASK_STATUSES = ["open", "doing", "blocked", "done"];

const entryKey = (e: Pick<RoomEntry, "room" | "name">) => `${e.room}\n${e.name}`;
const displayTitle = (e: RoomEntry) => e.title.trim() || e.room;

/** Accept both store shapes: the old single-room config
 *  {url, anon, room, token, name, mode} migrates to a one-room
 *  list; the current shape is validated field by field so a
 *  half-written value can never crash the page. */
export function migrateRoomStore(raw: unknown): RoomStore {
  const empty: RoomStore = { url: "", anon: "", rooms: [], active: "", lastName: "" };
  if (!raw || typeof raw !== "object") return empty;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  // Caps mirror the invite parser / schema: a damaged or hostile
  // stored value must not load an unbounded store (quota DoS on
  // every persist, giant links map) or a credential-shaped field
  // past the size any real one can have. Over-cap credentials are
  // dropped, never truncated into a silently-wrong secret.
  const capped = (v: unknown, max: number) => {
    const x = str(v);
    return x.length <= max && !/[\u0000-\u001f\u007f]/.test(x) ? x : "";
  };
  const store: RoomStore = {
    url: capped(r.url, 2048), anon: capped(r.anon, 4096), rooms: [],
    active: capped(r.active, 200),
    lastName: NAME_RE.test(str(r.lastName)) ? str(r.lastName) : "",
  };
  const seenKeys = new Set<string>();
  const pushRoom = (e: Record<string, unknown>, fallbackName: string) => {
    if (store.rooms.length >= 200) return;
    const room = capped(e.room, 128);
    const token = capped(e.token, 512);
    const name = NAME_RE.test(str(e.name)) ? str(e.name) : fallbackName;
    if (!room || !token || !name || /\s/.test(room)) return;
    const key = `${room}\n${name}`;
    if (seenKeys.has(key)) return; // duplicate entry: first wins
    seenKeys.add(key);
    const links: Record<string, string> = {};
    if (e.links && typeof e.links === "object" &&
        !Array.isArray(e.links)) {
      for (const [k, v] of Object.entries(
        e.links as Record<string, unknown>)) {
        if (Object.keys(links).length >= 200) break;
        if (NAME_RE.test(k) && typeof v === "string" && v &&
            v.length <= 8192 && !/[\s\u0000-\u001f\u007f]/.test(v)) {
          setOwn(links, k, v);
        }
      }
    }
    const mode = str(e.mode);
    const role = str(e.role);
    store.rooms.push({
      room, token, name,
      title: str(e.title).slice(0, 200),
      mode: ["parallel", "chain", "single"].includes(mode)
        ? mode : "parallel",
      role: ["owner", "agent", "observer"].includes(role) ? role : "",
      closed: e.closed === true, links,
    });
  };
  if (Array.isArray(r.rooms)) {
    for (const item of r.rooms) {
      if (!item || typeof item !== "object") continue;
      pushRoom(item as Record<string, unknown>, "");
    }
  } else if (str(r.room) && str(r.token)) {
    // Old single-room config: keep the room, it becomes the list.
    pushRoom({ ...r, title: "", role: "", closed: false, links: {} },
      "Owner");
  }
  if (!store.rooms.some((e) => entryKey(e) === store.active)) {
    store.active = store.rooms.length ? entryKey(store.rooms[0]) : "";
  }
  if (!store.lastName && store.rooms.length) store.lastName = store.rooms[0].name;
  return store;
}

function loadStore(): RoomStore {
  try { return migrateRoomStore(JSON.parse(localStorage.getItem(LS) || "{}")); }
  catch { return migrateRoomStore(null); }
}
function $(id: string) { return document.getElementById(id) as HTMLElement; }
function input(id: string) { return $(id) as HTMLInputElement; }
function select(id: string) { return $(id) as HTMLSelectElement; }
function esc(s: string) { return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!)); }

/** Normalize what people actually paste: trailing slash, a copied
 *  /rest/v1 suffix, or a dashboard URL. Returns "" when unusable.
 *  Server rule shared with Android/CLI/ai-worker: https to any
 *  real host (supabase.co or a self-hosted Supabase), plain http
 *  only to loopback, never credentials/query/fragment/path —
 *  the member token rides every RPC to this origin. */
export function normalizeSupabaseUrl(raw: string): string {
  let v = raw.trim().replace(/\/+$/, "");
  v = v.replace(/\/rest\/v1$/, "").replace(/\/+$/, "");
  const dash = v.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
  if (dash) return `https://${dash[1]}.supabase.co`;
  let u: URL;
  try { u = new URL(v); } catch { return ""; }
  if (u.username || u.password || u.search || u.hash ||
      (u.pathname !== "" && u.pathname !== "/")) return "";
  const host = u.hostname;
  const loopback = host === "localhost" ||
    host.endsWith(".localhost") || host === "::1" ||
    /^127\.\d+\.\d+\.\d+$/.test(host);
  if (u.protocol === "http:") return loopback ? u.origin : "";
  if (u.protocol !== "https:") return "";
  if (!host.includes(".") && !loopback) return "";
  return u.origin;
}

/** The secret/service_role key must never enter this app. */
export function isSecretKey(key: string): boolean {
  const k = key.trim();
  if (k.startsWith("sb_secret_")) return true;
  const parts = k.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
      if (payload?.role === "service_role") return true;
    } catch { /* not a JWT we can read; length check still applies */ }
  }
  return false;
}

/** Strict invite-link shape, shared by every parser (CLI,
 *  ai-worker, desktop, Android — keep in sync): exact
 *  musedeck://room host (scheme/host case-insensitive:
 *  opaque-host URL parsing preserves host case), no
 *  credentials/port/path/fragment,
 *  only known params, never duplicated (first-vs-last-wins
 *  differed per platform), sane field shapes, and never a
 *  secret/service_role key riding as the anon key. A url param
 *  that is present but unusable is a bad invite, never a
 *  silent fall-back to the saved server. */
export interface ParsedInvite {
  room: string; name: string; token: string;
  url: string; anon: string; title: string; mode: string;
}
export function parseInviteLink(link: string): ParsedInvite | null {
  let u: URL;
  try { u = new URL(link.trim()); } catch { return null; }
  if (u.protocol !== "musedeck:" || u.hostname.toLowerCase() !== "room" ||
      u.username || u.password || u.port || u.pathname ||
      u.hash) return null;
  const known = new Set(
    ["room", "name", "token", "url", "anon", "title", "mode"]);
  const params: Record<string, string> = {};
  for (const [key, value] of u.searchParams) {
    if (!known.has(key) || key in params) return null;
    params[key] = value;
  }
  const room = params.room || "";
  const name = params.name || "";
  const token = params.token || "";
  const rawUrl = params.url || "";
  const anon = params.anon || "";
  const title = params.title || "";
  const mode = params.mode || "";
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(room)) return null;
  if (name && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name)) {
    return null;
  }
  if (!token || token.length > 512 ||
      /[\u0000-\u001f\u007f]/.test(token)) return null;
  if (title.length > 200) return null;
  if (mode && !["both", "fast", "saver"].includes(mode)) return null;
  if (anon && (anon.length > 4096 || isSecretKey(anon))) return null;
  const url = rawUrl ? normalizeSupabaseUrl(rawUrl) : "";
  if (rawUrl && !url) return null;
  return { room, name, token, url, anon, title, mode };
}

class RpcError extends Error {
  constructor(public status: number, public detail: string) { super(detail); }
}

/** A 404 from PostgREST on an RPC means the function is not in
 *  the database: the schema there is older than this app. That
 *  gets one plain instruction instead of a raw PostgREST error. */
export function isSchemaOutdated(e: unknown): boolean {
  return e instanceof RpcError &&
    (e.status === 404 || /could not find the function|pgrst202|schema cache/i.test(e.detail));
}
/** Display gate for room-server errors: the raw Postgres /
 *  PostgREST message (English, often technical — statement
 *  timeout, duplicate key, permission denied, invalid token,
 *  room closed) is matched, never shown. plainErrorText returns
 *  the plain sentence in the UI language; the HTTP status is
 *  only a fallback when the message itself maps to nothing. */
function friendly(e: unknown): string {
  if (isSchemaOutdated(e)) return t("roomSchemaOutdated");
  if (e instanceof RpcError && e.status === 0) return t("errNetwork");
  const plain = plainErrorText(e);
  if (plain !== t("somethingWrong")) return plain;
  if (e instanceof RpcError) {
    if (e.status === 401 || e.status === 403) return t("errPermission");
    if (e.status === 429) return t("errTooMany");
    if (e.status >= 500) return t("errServer");
  }
  return plain;
}

/** Per-kind RPC deadline. Poll/presence/etc. stay short: a hung
 *  fetch (VPN route flap, WebView2 stall) used to wedge pollBusy
 *  forever — the stream silently stopped and new attachments
 *  never appeared until an app restart. A media chunk is 512 KiB
 *  (~700 KB base64 on the wire), so 15 s demanded ~370 kbps
 *  sustained and aborted healthy slow transfers mid-chunk; a
 *  download then restarted from chunk 0. Finish hashes up to
 *  25 MB server-side and begin may sweep expired uploads, so both
 *  get more than a poll; finish matches a chunk transfer so the
 *  client never aborts a finalize the server is still completing
 *  (the abort-then-retry path exists, but only as a fallback). */
export function rpcTimeoutMs(fn: string): number {
  if (fn === "roomchat_media_chunk" ||
      fn === "roomchat_media_get_chunk" ||
      fn === "roomchat_media_finish") return 120_000;
  if (fn === "roomchat_media_begin") return 60_000;
  return 15_000;
}

/** Media upload failures worth an automatic retry. The retry
 *  re-runs media_begin with the same client_id, which is
 *  idempotent: duplicate if finish already committed (response
 *  lost), resume at next_seq if it rolled back (statement
 *  timeout — the bulk-attach finalize bug), fresh upload if it
 *  expired meanwhile. Validation/observer/closed/relay/sha/magic
 *  rejections would fail identically, so they surface at once. */
export function isRetryableMediaError(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  const detail = String(
    (e as { detail?: unknown } | null)?.detail ??
    (e instanceof Error ? e.message : e ?? ""));
  if (status === 0) return true; // network drop / client abort
  if (typeof status === "number" && status >= 500) return true;
  return /statement timeout|canceling statement|start again|media upload not found/i
    .test(detail);
}

async function rpc(store: RoomStore, fn: string, body: Record<string, unknown>) {
  let res: Response;
  let text: string;
  const ctrl = typeof AbortController !== "undefined"
    ? new AbortController() : null;
  const timer = ctrl
    ? setTimeout(() => ctrl.abort(), rpcTimeoutMs(fn)) : undefined;
  try {
    res = await fetch(`${store.url.replace(/\/$/, "")}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: store.anon, ...(store.anon.startsWith("sb_") ? {} : { Authorization: `Bearer ${store.anon}` }), "Content-Type": "application/json" },
      body: JSON.stringify(body),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    // The body read stays inside the timer: headers can arrive
    // and the body then stall (route flap mid-chunk), and a
    // deadline that only covered fetch() left that read — and
    // pollBusy/upload with it — hanging forever.
    text = await res.text();
  } catch (e) {
    // Status 0 = never reached the server. The detail stays a
    // sentinel: raw fetch/AbortError text must not reach the UI
    // (friendly() maps status 0 to the plain network sentence).
    throw new RpcError(0, "network");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (!res.ok) {
    let detail = text;
    try { detail = (JSON.parse(text) as { message?: string }).message || text; } catch { /* keep raw */ }
    throw new RpcError(res.status, detail.replace(/^roomchat:\s*/, ""));
  }
  try { return JSON.parse(text); } catch { return null; }
}

function rand(n = 24) {
  const a = new Uint8Array(n); crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- room notifications: pure decision logic ---------------------
// Discord-like rules, exported for tests/room-notify.test.mjs:
// - First sight of a room is a silent baseline (history, join and
//   import never notify); only messages after the baseline can.
// - Own messages never notify. Stale messages (app was closed) add
//   unread but no system notification. Viewing the room clears it.
// - A per-room mode can only tighten the global mode, never loosen
//   it, so "mentions only" globally cannot be undone by one room.
// - Bursts coalesce per room and flushes are globally cooled down.
// Kept in this module (like the other pure room helpers) so the
// existing test harnesses transpile one file with no new imports.

export type RoomNotifyMode = "all" | "mentions" | "mute";
export type ChimeId = "chime" | "bell" | "soft";

export interface RoomNotifyPrefs {
  globalMode: RoomNotifyMode;
  perRoom: Record<string, RoomNotifyMode>;
  chime: ChimeId;
}

export interface RoomNotifyState {
  /** Highest message id already accounted for (dedupe cursor). */
  cursor: number;
  /** True once history up to the cursor was seen silently. */
  baselined: boolean;
  unread: number;
  /** Portion of unread that is DMs (badge clears per channel). */
  dmUnread?: number;
  /** Highest message id actually seen in the room channel.
   *  Separate from cursor (accounted-up-to): opening the room
   *  lands on the first message past this watermark. */
  seenRoomUpTo?: number;
  /** Unread DM count per peer; part of unread, never extra. */
  dmUnreadByPeer?: Record<string, number>;
  /** Highest seen id per DM peer channel. */
  seenDmUpToByPeer?: Record<string, number>;
}

export interface RoomNotifyStore {
  prefs: RoomNotifyPrefs;
  rooms: Record<string, RoomNotifyState>;
}

/** localStorage key for prefs + per-room cursor/unread state. */
export const ROOM_NOTIFY_LS_KEY = "muse-deck.roomNotify.v1";

const MODES: RoomNotifyMode[] = ["all", "mentions", "mute"];
const CHIMES: ChimeId[] = ["chime", "bell", "soft"];
const MAX_ROOMS = 200;
const MAX_UNREAD = 999;
/** Older than this at detection = arrived while the app was away. */
export const STALE_MS = 10 * 60 * 1000;
export const BURST_QUIET_MS = 2000;
export const BURST_MAX_WAIT_MS = 9000;
export const NOTIFY_COOLDOWN_MS = 3500;

const isMode = (v: unknown): v is RoomNotifyMode =>
  typeof v === "string" && (MODES as string[]).includes(v);
const isChime = (v: unknown): v is ChimeId =>
  typeof v === "string" && (CHIMES as string[]).includes(v);
const saneKey = (k: unknown): k is string =>
  typeof k === "string" && k.length > 0 && k.length <= 300;

export function normalizeRoomNotifyPrefs(raw: unknown): RoomNotifyPrefs {
  const prefs: RoomNotifyPrefs = { globalMode: "all", perRoom: {}, chime: "chime" };
  if (!raw || typeof raw !== "object") return prefs;
  const r = raw as Record<string, unknown>;
  if (isMode(r.globalMode)) prefs.globalMode = r.globalMode;
  if (isChime(r.chime)) prefs.chime = r.chime;
  if (r.perRoom && typeof r.perRoom === "object") {
    for (const [key, value] of Object.entries(r.perRoom as Record<string, unknown>)) {
      if (Object.keys(prefs.perRoom).length >= MAX_ROOMS) break;
      if (saneKey(key) && isMode(value)) setOwn(prefs.perRoom, key, value);
    }
  }
  return prefs;
}

export function normalizeRoomNotifyStore(raw: unknown): RoomNotifyStore {
  const store: RoomNotifyStore = {
    prefs: normalizeRoomNotifyPrefs(null), rooms: {},
  };
  if (!raw || typeof raw !== "object") return store;
  const r = raw as Record<string, unknown>;
  store.prefs = normalizeRoomNotifyPrefs(r.prefs);
  if (r.rooms && typeof r.rooms === "object") {
    for (const [key, value] of Object.entries(r.rooms as Record<string, unknown>)) {
      if (Object.keys(store.rooms).length >= MAX_ROOMS) break;
      if (!saneKey(key) || !value || typeof value !== "object") continue;
      const s = value as Record<string, unknown>;
      const cursor = Number(s.cursor);
      const unreadRaw = Number(s.unread);
      const unread = Number.isFinite(unreadRaw) && unreadRaw > 0
        ? Math.min(MAX_UNREAD, Math.floor(unreadRaw)) : 0;
      const dmUnreadRaw = Number(s.dmUnread);
      // Per-peer DM unread is a subset of unread: a corrupt or
      // over-claiming map is clamped to the total, never inflates.
      const dmUnreadByPeer: Record<string, number> = {};
      if (s.dmUnreadByPeer && typeof s.dmUnreadByPeer === "object") {
        let remaining = unread;
        for (const [peer, rawCount] of Object.entries(
          s.dmUnreadByPeer as Record<string, unknown>)) {
          if (remaining <= 0) break;
          const n = Number(rawCount);
          if (!saneKey(peer) || !Number.isFinite(n) || n <= 0) continue;
          const count = Math.min(remaining, Math.floor(n));
          setOwn(dmUnreadByPeer, peer, count);
          remaining -= count;
        }
      }
      const seenDmUpToByPeer: Record<string, number> = {};
      if (s.seenDmUpToByPeer && typeof s.seenDmUpToByPeer === "object") {
        for (const [peer, rawUpTo] of Object.entries(
          s.seenDmUpToByPeer as Record<string, unknown>)) {
          const n = Number(rawUpTo);
          if (saneKey(peer) && Number.isFinite(n) && n > 0) {
            setOwn(seenDmUpToByPeer, peer, Math.floor(n));
          }
        }
      }
      if (Number.isFinite(cursor) && cursor > 0) {
        for (const peer of Object.keys(seenDmUpToByPeer)) {
          setOwn(seenDmUpToByPeer, peer, Math.min(
            ownNum(seenDmUpToByPeer, peer), Math.floor(cursor)));
        }
      }
      const seenRoom = Number(s.seenRoomUpTo);
      const dmTotal = Object.values(dmUnreadByPeer)
        .reduce((a, b) => a + b, 0);
      setOwn(store.rooms, key, {
        cursor: Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0,
        baselined: s.baselined === true,
        unread,
        // Legacy stores only had the aggregate; keep it until a
        // per-peer map exists, then the map is the source.
        dmUnread: Math.max(dmTotal,
          Number.isFinite(dmUnreadRaw) && dmUnreadRaw > 0
            ? Math.min(unread, Math.floor(dmUnreadRaw)) : 0),
        seenRoomUpTo: Number.isFinite(seenRoom) && seenRoom > 0
          ? Math.min(Math.floor(seenRoom),
              Number.isFinite(cursor) && cursor > 0
                ? Math.floor(cursor) : Math.floor(seenRoom))
          : 0,
        dmUnreadByPeer,
        seenDmUpToByPeer,
      });
    }
  }
  return store;
}

/** Stricter of global and per-room wins (mute > mentions > all). */
export function effectiveRoomNotifyMode(
  prefs: RoomNotifyPrefs, roomKey: string,
): RoomNotifyMode {
  const rank = (m: RoomNotifyMode) => MODES.indexOf(m);
  const perRoom = ownValue(prefs.perRoom, roomKey);
  if (!perRoom) return prefs.globalMode;
  return rank(perRoom) > rank(prefs.globalMode) ? perRoom : prefs.globalMode;
}

/** Self-rename changes the entry key; cursor/unread/mute follow. */
export function migrateRoomNotifyKey(
  store: RoomNotifyStore, oldKey: string, newKey: string,
): void {
  if (oldKey === newKey) return;
  const roomState = ownValue(store.rooms, oldKey);
  if (roomState) {
    setOwn(store.rooms, newKey, roomState);
    delete store.rooms[oldKey];
  }
  const perRoom = ownValue(store.prefs.perRoom, oldKey);
  if (perRoom) {
    setOwn(store.prefs.perRoom, newKey, perRoom);
    delete store.prefs.perRoom[oldKey];
  }
}

/** Baseline a just-created (cursor 0) or just-joined room
 *  (cursor = join's last_message_id) so its first new message
 *  can notify and its history never does. Existing baselined
 *  state wins: re-joining must not reset dedupe/unread. Returns
 *  true when state changed. An unknown/invalid join cursor is
 *  not seeded; the first poll then baselines silently instead. */
export function seedRoomNotifyBaseline(
  store: RoomNotifyStore, key: string, cursor: unknown,
): boolean {
  if (!saneKey(key)) return false;
  const existing = ownValue(store.rooms, key);
  if (existing?.baselined) return false;
  const n = Number(cursor);
  if (!Number.isFinite(n) || n < 0) return false;
  setOwn(store.rooms, key, {
    cursor: Math.floor(n),
    baselined: true,
    unread: 0,
    seenRoomUpTo: Math.floor(n),
    dmUnreadByPeer: {},
    seenDmUpToByPeer: {},
  });
  return true;
}

/** Left/deleted rooms must not keep notifying from beyond the grave. */
export function pruneRoomNotifyStore(
  store: RoomNotifyStore, validKeys: Iterable<string>,
): void {
  const valid = new Set(validKeys);
  for (const key of Object.keys(store.rooms)) {
    if (!valid.has(key)) delete store.rooms[key];
  }
  for (const key of Object.keys(store.prefs.perRoom)) {
    if (!valid.has(key)) delete store.prefs.perRoom[key];
  }
}

export function totalUnread(rooms: Record<string, RoomNotifyState>): number {
  return Object.values(rooms).reduce((n, s) => n + (s?.unread || 0), 0);
}

export function badgeLabel(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  return n > 99 ? "99+" : String(Math.floor(n));
}

/** Where the "unread" divider goes when a room/channel opens.
 *  visibleIds are the rendered window in order; seenUpTo is the
 *  channel watermark captured BEFORE mark-read clears it.
 *  earlier=true means unread starts above the loaded window
 *  (divider at the top, honest copy). Null = open at the bottom
 *  as before. Android twin: unreadMarkerPlan in RoomNotify.kt —
 *  keep the semantics identical. */
export function unreadMarkerPlan(
  visibleIds: number[], seenUpTo: number, unreadCount: number,
): { index: number; earlier: boolean } | null {
  // Index must align with the caller's rows, garbage ids included.
  const positions = (visibleIds || [])
    .map((id, i) => ({ id, i }))
    .filter((x) => Number.isFinite(x.id) && x.id > 0);
  const ids = positions.map((x) => x.id);
  if (!ids.length || !Number.isFinite(unreadCount) || unreadCount <= 0) {
    return null;
  }
  const seen = Number.isFinite(seenUpTo) && seenUpTo > 0
    ? Math.floor(seenUpTo) : 0;
  if (seen > 0) {
    const at = ids.findIndex((id) => id > seen);
    if (at < 0) return null; // unread not loaded yet
    // Earlier only when proven: more unread than the visible
    // tail can hold (id gaps alone may be other channels).
    return {
      index: positions[at].i,
      earlier: unreadCount > ids.length - at,
    };
  }
  // Legacy state without a watermark: count-from-the-end is the
  // best available boundary (own/filtered rows may shift it).
  const count = Math.floor(unreadCount);
  const at = Math.max(0, ids.length - count);
  return { index: positions[at].i, earlier: count > ids.length };
}

export interface UnreadMarkerCapture { seenUpTo: number; count: number }

/** Snapshot one channel's unread boundary before mark-read
 *  clears it. Room and DM portions never mix. */
export function captureUnreadMarker(
  state: RoomNotifyState | undefined,
  channel: { kind: "room" } | { kind: "dm"; peer: string },
): UnreadMarkerCapture | null {
  if (!state) return null;
  if (channel.kind === "dm") {
    // Legacy aggregate-only state: attribute it to this peer
    // rather than losing the divider entirely.
    const ownCount = ownValue(state.dmUnreadByPeer, channel.peer);
    const count = ownCount ??
      (Object.keys(state.dmUnreadByPeer || {}).length
        ? 0 : Math.min(state.dmUnread || 0, state.unread || 0));
    if (!(count > 0)) return null;
    return {
      seenUpTo: ownNum(state.seenDmUpToByPeer, channel.peer),
      count,
    };
  }
  const dmTotal = Math.max(
    Object.values(state.dmUnreadByPeer || {})
      .reduce((a, b) => a + b, 0),
    state.dmUnread || 0);
  const count = Math.max(0, (state.unread || 0) - dmTotal);
  if (count <= 0) return null;
  return { seenUpTo: state.seenRoomUpTo ?? 0, count };
}

/** Peer renamed: DM unread/seen maps follow the name (merged). */
export function remapRenamedPeerInNotifyState(
  state: RoomNotifyState, oldName: string, newName: string,
): void {
  if (!oldName || !newName || oldName === newName) return;
  const count = ownValue(state.dmUnreadByPeer, oldName);
  if (count !== undefined && state.dmUnreadByPeer) {
    delete state.dmUnreadByPeer[oldName];
    setOwn(state.dmUnreadByPeer, newName,
      ownNum(state.dmUnreadByPeer, newName) + count);
  }
  const seen = ownValue(state.seenDmUpToByPeer, oldName);
  if (seen !== undefined && state.seenDmUpToByPeer) {
    delete state.seenDmUpToByPeer[oldName];
    setOwn(state.seenDmUpToByPeer, newName, Math.max(
      ownNum(state.seenDmUpToByPeer, newName), seen));
  }
}

/** @me / @all / @everyone / @here, with real boundaries: an e-mail
 *  (a@Dre.com) and a longer member name (@Dre-2) are not mentions. */
export function mentionsMe(body: unknown, myName: string): boolean {
  if (typeof body !== "string" || !myName) return false;
  const targets = [myName.toLowerCase(), "all", "everyone", "here"];
  const nameChar = /[A-Za-z0-9_-]/;
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "@") continue;
    // A mention starts a word: preceding char may not be part of one
    // (that is what makes a@Dre.com an address, not a mention).
    if (i > 0 && /[A-Za-z0-9_@.]/.test(body[i - 1])) continue;
    const rest = body.slice(i + 1).toLowerCase();
    for (const target of targets) {
      if (!rest.startsWith(target)) continue;
      const after = rest[target.length];
      // "@Beta." ends a sentence and wakes Beta; "@Beta.x" /
      // "@Beta-2" / "@Betax" is a different, dotted/hyphenated
      // member and must not false-wake Beta. A dot run only
      // continues the name when a name char follows it
      // ("@Beta... " is an ellipsis, still Beta).
      if (after === undefined) return true;
      if (nameChar.test(after)) continue;
      if (after === "." &&
          /^[.]+[A-Za-z0-9_-]/.test(rest.slice(target.length))) {
        continue;
      }
      return true;
    }
  }
  return false;
}

// ---- desktop room UI: pure view models ---------------------------
// Original layout for this app: accent bubbles, a permanent room
// rail, stacked-avatar header, target dropdown + @mention
// autocomplete, create-room checklist. All decisions that can be
// pure live here so they are testable without a DOM.

/** Stable accent hue (0-359) from a member name: the same agent
 *  keeps the same colour in bubbles, avatars and the mention
 *  popup, across restarts and devices. Trim/case-insensitive. */
export function agentAccentHue(name: string): number {
  const key = (typeof name === "string" ? name : "").trim().toLowerCase();
  let h = 2166136261;
  for (const ch of key || "?") {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 360;
}

/** Two-letter avatar initials; "?" when the name has no letters. */
export function agentInitials(name: string): string {
  const parts = (typeof name === "string" ? name : "")
    .split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!parts.length) return "?";
  const first = parts[0][0].toUpperCase();
  const second = (parts[1]?.[0] ?? parts[0][1] ?? "").toUpperCase();
  return first + second;
}

/** What the bubble Copy button puts on the clipboard. */
export function messageCopyText(body: string, mediaName: string): string {
  if (body) return body;
  return mediaName ? `📎 ${mediaName}` : "";
}

const MENTION_CHAR = /[A-Za-z0-9_.-]/;
/** The @token being typed at the caret, or null. A mention starts
 *  a word (a@b is an address), and the token may extend past the
 *  caret — completing replaces the whole token, never half. */
export function mentionQueryAt(
  text: string, caret: number,
): { query: string; start: number; end: number } | null {
  if (typeof text !== "string" || !Number.isInteger(caret) ||
      caret < 0 || caret > text.length) return null;
  let start = caret;
  while (start > 0 && MENTION_CHAR.test(text[start - 1])) start--;
  if (start === 0 || text[start - 1] !== "@") return null;
  const at = start - 1;
  if (at > 0 && /[A-Za-z0-9_@.]/.test(text[at - 1])) return null;
  let end = caret;
  while (end < text.length && MENTION_CHAR.test(text[end])) end++;
  // Trailing punctuation is sentence, not part of the name.
  while (end > caret && /[.-]$/.test(text[end - 1])) end--;
  return { query: text.slice(start, caret), start: at, end };
}

/** Mention suggestions: prefix matches first, then alphabetical,
 *  capped. Self, observers (cannot reply) and revoked members are
 *  never suggested; "@all" leads when it matches the query. */
export function mentionCandidates(
  members: Array<Pick<MemberInfo, "name" | "role" | "revoked">>,
  query: string, myName: string, limit = 8,
): string[] {
  const q = (query || "").toLowerCase();
  const names = [...new Set((members || [])
    .filter((m) => m && !m.revoked && m.role !== "observer" &&
      m.name && m.name !== myName && m.name.toLowerCase() !== "all")
    .map((m) => m.name))]
    .filter((n) => n.toLowerCase().includes(q))
    .sort((a, b) => {
      const pa = a.toLowerCase().startsWith(q) ? 0 : 1;
      const pb = b.toLowerCase().startsWith(q) ? 0 : 1;
      return pa - pb || a.localeCompare(b);
    });
  // "@all" only when no member prefix-matches: typing @al for
  // Alpha must never Enter-accept @all by accident. Typing the
  // full @all still offers it (no member is named that here).
  const memberPrefix = names.some((n) => n.toLowerCase().startsWith(q));
  const out = "all".startsWith(q) && (q === "" || q === "all" || !memberPrefix)
    ? ["all", ...names] : names;
  return out.slice(0, Math.max(1, limit));
}

/** Replace the @token [start,end) with "@name" plus one space
 *  when the next character is not already whitespace. */
export function applyMention(
  text: string, start: number, end: number, name: string,
): { text: string; caret: number } {
  const insert = `@${name}`;
  const after = text.slice(end);
  const gap = after && !/^\s/.test(after) ? " " : after ? "" : " ";
  const next = text.slice(0, start) + insert + gap + after;
  return { text: next, caret: start + insert.length + gap.length };
}

export interface ComposerTarget {
  value: string; kind: "room" | "dm" | "mention"; name: string;
  disabled: boolean; reason: "" | "noDm";
}
/** Composer destination options. DM options honour can_dm (mine
 *  and the peer's) and never offer an observer peer (the server
 *  rejects that DM); mention options stay in the room and wake
 *  one agent. Revoked members and myself never appear. */
export function composerTargets(
  members: Array<Pick<MemberInfo, "name" | "role" | "revoked" | "canDm">>,
  myName: string, opts: { myCanDm: boolean },
): ComposerTarget[] {
  const live = (members || []).filter((m) =>
    m && !m.revoked && m.name && m.name !== myName);
  const out: ComposerTarget[] = [
    { value: "room", kind: "room", name: "", disabled: false, reason: "" },
  ];
  for (const m of live) {
    if (m.role === "observer") continue;
    const noDm = !opts.myCanDm || m.canDm === false;
    out.push({ value: `dm:${m.name}`, kind: "dm", name: m.name,
      disabled: noDm, reason: noDm ? "noDm" : "" });
  }
  for (const m of live) {
    if (m.role === "observer") continue;
    out.push({ value: `mention:${m.name}`, kind: "mention",
      name: m.name, disabled: false, reason: "" });
  }
  return out;
}

/** Parse a dropdown value back; anything malformed is null, so a
 *  stale/foreign value can never open a DM with a garbage name. */
export function parseComposerTarget(value: unknown):
  | { kind: "room" } | { kind: "dm"; peer: string }
  | { kind: "mention"; name: string } | null {
  if (value === "room") return { kind: "room" };
  if (typeof value !== "string") return null;
  const m = /^(dm|mention):([A-Za-z0-9][A-Za-z0-9_.-]{0,63})$/.exec(value);
  if (!m) return null;
  return m[1] === "dm" ? { kind: "dm", peer: m[2] }
    : { kind: "mention", name: m[2] };
}

export interface RoomRailItem {
  key: string; title: string; active: boolean; closed: boolean;
  unread: number; unreadLabel: string; memberCount: number | null;
}
/** Permanent room rail rows. Member counts are last-known (only
 *  the open room's members are loaded); unknown stays null and
 *  renders no badge — never an invented number. */
export function roomRailModel(
  rooms: Array<Pick<RoomEntry, "room" | "name" | "title" | "closed">>,
  activeKey: string,
  unreadByKey: Record<string, number>,
  memberCounts: Record<string, number>,
): RoomRailItem[] {
  return (rooms || []).map((e) => {
    const key = entryKey(e);
    const unread = Math.max(0, Math.floor(unreadByKey?.[key] || 0));
    const count = memberCounts?.[key];
    return {
      key, title: e.title.trim() || e.room,
      active: key === activeKey, closed: !!e.closed,
      unread, unreadLabel: badgeLabel(unread),
      memberCount: Number.isFinite(count) && count > 0
        ? Math.floor(count) : null,
    };
  });
}

/** Last-known member counts as stored; junk drops, counts cap. */
export function normalizeMemberCounts(
  raw: unknown,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= 200) break;
    const n = typeof v === "number" ? Math.floor(v) : NaN;
    if (k && k.length <= 300 && Number.isFinite(n) && n > 0 && n <= 10000) {
      out[k] = n;
    }
  }
  return out;
}

/** Slim-header counts by honest presence state (revoked excluded). */
export function headerPresenceSummary(
  members: Array<{ revoked: boolean; presence: MemberPresence }>,
): { total: number; ready: number; polling: number; listening: number;
  stalled: number; online: number; offline: number } {
  const out = { total: 0, ready: 0, polling: 0, listening: 0,
    stalled: 0, online: 0, offline: 0 };
  for (const m of members || []) {
    if (!m || m.revoked) continue;
    out.total++;
    out[m.presence]++;
  }
  return out;
}

export interface CreateRoomAccountRow {
  id: string; name: string; sleeping: boolean;
  memberName: string; duplicate: boolean;
}
/** Create-room checklist rows: the member name each account would
 *  get (owner clash -> "-agent", same rule as seating), with
 *  later duplicates of one member name marked unselectable. */
export function createRoomAccountRows(
  accounts: Array<{ id: string; name: string; sleeping: boolean }>,
  ownerName: string,
): CreateRoomAccountRow[] {
  const seen = new Set<string>();
  return (accounts || []).map((a) => {
    let memberName = bridgeMemberName(a.name);
    if (memberName === ownerName) {
      memberName = `${memberName}-agent`.slice(0, 64);
    }
    const duplicate = seen.has(memberName);
    seen.add(memberName);
    return { id: a.id, name: a.name, sleeping: !!a.sleeping,
      memberName, duplicate };
  });
}

/** Checked ids that may actually be invited: known rows only, no
 *  duplicates, account order (stable seating + reporting). */
export function normalizeCreateSelection(
  rows: CreateRoomAccountRow[], selected: Iterable<string>,
): string[] {
  const want = new Set(selected || []);
  return rows.filter((r) => want.has(r.id) && !r.duplicate)
    .map((r) => r.id);
}

// Auto-invite hook (provided by the desktop backend lane):
// window.museDeckAutoInvite(targets) sends each exact setup text
// into that account's own main chat and resolves one result per
// target. `ok` only when the send was verified in the page;
// sleeping accounts are never woken and drafts never overwritten,
// so failures are normal and fall back to copying the setup
// text — except code "not-verified", which may already have
// sent and must not be pasted again blindly. Setup texts carry
// invite links (secrets): same shell, never logged.
export const ROOM_AUTO_INVITE_GLOBAL = "museDeckAutoInvite";
export interface RoomAutoInviteTarget {
  accountId: string;
  /** Exact setupInstruction(...) text made for this account. */
  text: string;
}
export interface RoomAutoInviteResultItem {
  accountId: string; ok: boolean; code: string; message: string;
}
export type RoomAutoInviteHook = (
  targets: RoomAutoInviteTarget[],
) => Promise<RoomAutoInviteResultItem[]>;

export function resolveAutoInviteHook(
  scope: unknown,
): RoomAutoInviteHook | null {
  if (!scope || typeof scope !== "object") return null;
  const fn = (scope as Record<string, unknown>)[ROOM_AUTO_INVITE_GLOBAL];
  return typeof fn === "function" ? fn as RoomAutoInviteHook : null;
}

/** Normalize hook results against the ids actually sent: unknown
 *  ids drop, an ok result wins over a stale failure entry, and
 *  unmentioned ids count as failed (never silently "done"). */
export function normalizeAutoInviteResult(
  raw: unknown, ids: string[],
): { invited: string[];
  failed: Array<{ id: string; code: string; error: string }> } {
  const known = new Set(ids);
  const invited = new Set<string>();
  const errors = new Map<string, { code: string; error: string }>();
  if (Array.isArray(raw)) {
    for (const item of raw as Array<Partial<RoomAutoInviteResultItem>>) {
      if (!item || typeof item.accountId !== "string" ||
          !known.has(item.accountId)) continue;
      if (item.ok === true) invited.add(item.accountId);
      else if (!errors.has(item.accountId)) {
        errors.set(item.accountId, {
          code: typeof item.code === "string" ? item.code : "",
          error: typeof item.message === "string" ? item.message : "",
        });
      }
    }
  }
  return {
    invited: ids.filter((id) => invited.has(id)),
    failed: ids.filter((id) => !invited.has(id)).map((id) => ({
      id, code: errors.get(id)?.code ?? "",
      error: errors.get(id)?.error ?? "",
    })),
  };
}

export async function runAutoInvite(
  scope: unknown, targets: RoomAutoInviteTarget[],
): Promise<{ status: "no-hook" | "done" | "error";
  invited: string[];
  failed: Array<{ id: string; code: string; error: string }> }> {
  const hook = resolveAutoInviteHook(scope);
  const ids = targets.map((a) => a.accountId);
  if (!hook) return { status: "no-hook", invited: [], failed: [] };
  try {
    const raw = await hook(targets);
    return { status: "done", ...normalizeAutoInviteResult(raw, ids) };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { status: "error", invited: [],
      failed: ids.map((id) => ({ id, code: "", error })) };
  }
}

/** One-line, length-capped excerpt that cannot leak an invite link,
 *  URL or token into the OS notification shade. */
export function safeNotificationSnippet(
  body: unknown, mediaName?: unknown,
): string {
  let text = typeof body === "string" ? body : "";
  text = text
    .replace(/musedeck:\/\/\S+/gi, "…")
    .replace(/https?:\/\/\S+/gi, "…")
    .replace(/\b(?:sb_(?:publishable|secret)_|eyJ)[A-Za-z0-9._-]{8,}/g, "…")
    .replace(/\b(token|key|password|secret)\s*[:=]\s*\S+/gi, "$1=…")
    // Long opaque blobs (hex/base64-ish) are credentials until proven
    // otherwise; ordinary words never look like this.
    .replace(/\b[A-Za-z0-9_-]{28,}\b/g, "…")
    // Control + bidi-override characters can disguise the sender line.
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text && typeof mediaName === "string" && mediaName.trim()) {
    // A file name is sender-controlled text too: run it through
    // the same redaction, or "musedeck://…token=…" as a name
    // would leak straight into the OS shade.
    const name = safeNotificationSnippet(mediaName).slice(0, 80);
    if (name) text = `📎 ${name}`;
  }
  return text.length > 120 ? `${text.slice(0, 119).trimEnd()}…` : text;
}

export interface NotifyMessage {
  id: number;
  from: string;
  body: string;
  /** DM recipient; null/absent = room message. */
  dmTo?: string | null;
  createdAt?: string | null;
  mediaName?: string | null;
  /** Sender of the quoted message, when this is a quote-reply. */
  replyToFrom?: string | null;
}

export interface NotifiedMessage extends NotifyMessage {
  mentioned: boolean;
  snippet: string;
  dm: boolean;
}

export interface IngestContext {
  myName: string;
  mode: RoomNotifyMode;
  /** The room is open on screen and the window has focus. */
  viewing: boolean;
  now: number;
  /** This batch reached the head (short page), ending a baseline. */
  caughtUp: boolean;
  /** Import-in-progress style suppression: silent, no unread. */
  suppress?: boolean;
  /** Channel actually on screen while viewing. A DM for another
   *  channel must still notify/unread — the user cannot see it
   *  from the room channel. Absent = legacy whole-room viewing. */
  viewingChannel?: RoomChannel;
}

export interface IngestResult {
  state: RoomNotifyState;
  notify: NotifiedMessage[];
  /** Peers whose DM counted as unread — including stale DMs
   *  (>10 min) that earn the badge/dot but no OS notification.
   *  Deriving the dot from `notify` alone lost exactly those. */
  dmUnreadFrom: string[];
}

export function ingestRoomMessages(
  prev: RoomNotifyState | undefined,
  messages: Array<NotifyMessage | null | undefined>,
  ctx: IngestContext,
): IngestResult {
  const state: RoomNotifyState = prev
    ? { ...prev } : { cursor: 0, baselined: false, unread: 0 };
  const notify: NotifiedMessage[] = [];
  const dmUnreadFrom: string[] = [];
  // Sort + dedupe by id: pages can repeat or arrive out of order,
  // and the cursor is the one source of "already accounted for".
  const sorted = (messages || [])
    .filter((m): m is NotifyMessage =>
      !!m && Number.isFinite(Number(m.id)) && Number(m.id) > 0)
    .map((m) => ({ ...m, id: Math.floor(Number(m.id)) }))
    .sort((a, b) => a.id - b.id);
  const seen = new Set<number>();
  for (const m of sorted) {
    if (m.id <= state.cursor || seen.has(m.id)) continue;
    seen.add(m.id);
    state.cursor = Math.max(state.cursor, m.id);
    if (!state.baselined) {
      // History is seen-by-baseline: watermark follows cursor.
      state.seenRoomUpTo = Math.max(state.seenRoomUpTo || 0, m.id);
      continue;
    }
    const from = typeof m.from === "string" ? m.from : "";
    const dmTo = typeof m.dmTo === "string" && m.dmTo ? m.dmTo : null;
    // Advance the seen watermark for anything that is not
    // unread: own words, the channel on screen, suppressed
    // imports, and mode-filtered messages. Without this the
    // divider lands before messages already read live.
    const advanceSeen = () => {
      if (dmTo === ctx.myName && from) {
        state.seenDmUpToByPeer = state.seenDmUpToByPeer || {};
        setOwn(state.seenDmUpToByPeer, from, Math.max(
          ownNum(state.seenDmUpToByPeer, from), m.id));
      } else if (!dmTo) {
        state.seenRoomUpTo = Math.max(state.seenRoomUpTo || 0, m.id);
      } else if (from === ctx.myName) {
        state.seenDmUpToByPeer = state.seenDmUpToByPeer || {};
        setOwn(state.seenDmUpToByPeer, dmTo, Math.max(
          ownNum(state.seenDmUpToByPeer, dmTo), m.id));
      }
    };
    if (from === ctx.myName) { advanceSeen(); continue; }
    // A DM not addressed to me should never have arrived (server
    // filters); if it does, it is not mine to notify or count.
    if (dmTo && dmTo !== ctx.myName) continue;
    const viewingThis = ctx.viewing && (!ctx.viewingChannel ||
      messageInChannel({ from, dm_to: dmTo }, ctx.myName,
        ctx.viewingChannel));
    if (viewingThis || ctx.suppress) { advanceSeen(); continue; }
    // A quote-reply to my message is a mention even without an
    // @tag (Discord parity, and the Android engine already does
    // this). Exact name match: member names are case-sensitive
    // on the server, so "dre" replying to "Dre" is someone else.
    const mentioned = dmTo === ctx.myName ||
      mentionsMe(m.body, ctx.myName) ||
      (typeof m.replyToFrom === "string" && m.replyToFrom !== "" &&
        m.replyToFrom === ctx.myName);
    // Badge follows the same filter as the notification: a muted or
    // mentions-only room must not nag through the badge instead.
    if (ctx.mode === "mute") { advanceSeen(); continue; }
    if (ctx.mode === "mentions" && !mentioned) {
      advanceSeen(); continue;
    }
    state.unread = Math.min(MAX_UNREAD, state.unread + 1);
    if (dmTo === ctx.myName) {
      state.dmUnread = Math.min(MAX_UNREAD, (state.dmUnread || 0) + 1);
      state.dmUnreadByPeer = state.dmUnreadByPeer || {};
      if (from) {
        const others = Object.entries(state.dmUnreadByPeer)
          .filter(([peer]) => peer !== from)
          .reduce((a, [, n]) => a + n, 0);
        setOwn(state.dmUnreadByPeer, from, Math.min(
          MAX_UNREAD - others,
          ownNum(state.dmUnreadByPeer, from) + 1));
      }
    }
    // The DM dot is recorded before the stale check: a DM found
    // >10 min late still happened, it just must not buzz the OS.
    if (dmTo === ctx.myName && from && !dmUnreadFrom.includes(from)) {
      dmUnreadFrom.push(from);
    }
    const created = m.createdAt ? Date.parse(m.createdAt) : NaN;
    const stale = Number.isFinite(created) && ctx.now - created > STALE_MS;
    if (stale) continue; // unread yes, system notification no
    notify.push({
      ...m, from, mentioned, dm: dmTo === ctx.myName,
      snippet: safeNotificationSnippet(m.body, m.mediaName),
    });
  }
  if (!state.baselined && ctx.caughtUp) state.baselined = true;
  // Whole-room viewing clears unread; channel viewing must not
  // wipe the DM unread that just accrued for the other channel.
  if (ctx.viewing && !ctx.viewingChannel) {
    state.unread = 0; state.dmUnread = 0;
    state.dmUnreadByPeer = {};
    state.seenRoomUpTo = Math.max(state.seenRoomUpTo || 0, state.cursor);
    for (const peer of Object.keys(state.seenDmUpToByPeer || {})) {
      setOwn(state.seenDmUpToByPeer!, peer, Math.max(
        ownNum(state.seenDmUpToByPeer, peer), state.cursor));
    }
  }
  return { state, notify, dmUnreadFrom };
}

export interface PendingItem {
  from: string;
  snippet: string;
  mentioned: boolean;
  dm?: boolean;
}

export interface PendingNotification {
  roomKey: string;
  roomTitle: string;
  count: number;
  items: PendingItem[];
}

interface PendingRoom extends PendingNotification {
  firstAt: number;
  lastAt: number;
}

/** Flush-time recheck, channel-aware: only items for the exact
 *  channel on screen are dropped. Viewing the room channel must
 *  not swallow a DM notification, and viewing one DM must not
 *  swallow room messages or another peer's DM. A pending DM's
 *  `from` is the peer (DMs here are addressed to me). */
export function filterPendingForViewing(
  items: PendingItem[], viewingChannel: RoomChannel | null,
): PendingItem[] {
  if (!viewingChannel) return items;
  return items.filter((i) => viewingChannel.kind === "room"
    ? !!i.dm
    : !(i.dm && i.from === viewingChannel.peer));
}

/** Coalesces bursts per room (quiet window + max wait) and spaces
 *  flushes globally, so ten agent messages become one notification
 *  and three busy rooms cannot stack three shades at once. Rooms
 *  with a mention flush first. */
export class NotificationCoalescer {
  private rooms = new Map<string, PendingRoom>();
  private lastFlushAt = -Infinity;

  push(roomKey: string, roomTitle: string, items: PendingItem[], now: number): void {
    if (!items.length) return;
    const existing = this.rooms.get(roomKey);
    if (existing) {
      existing.roomTitle = roomTitle || existing.roomTitle;
      existing.count += items.length;
      existing.items.push(...items);
      // Keep the tail: the format shows the latest sender/snippet.
      if (existing.items.length > 20) {
        existing.items.splice(0, existing.items.length - 20);
      }
      existing.lastAt = now;
    } else {
      this.rooms.set(roomKey, {
        roomKey, roomTitle, count: items.length,
        items: items.slice(-20), firstAt: now, lastAt: now,
      });
    }
  }

  /** Milliseconds until collect() may return something, or null. */
  nextDueIn(now: number): number | null {
    if (!this.rooms.size) return null;
    let due = Infinity;
    for (const room of this.rooms.values()) {
      due = Math.min(due,
        Math.min(room.lastAt + BURST_QUIET_MS, room.firstAt + BURST_MAX_WAIT_MS));
    }
    due = Math.max(due, this.lastFlushAt + NOTIFY_COOLDOWN_MS);
    return Math.max(0, due - now);
  }

  collect(now: number): PendingNotification[] {
    if (now - this.lastFlushAt < NOTIFY_COOLDOWN_MS) return [];
    const due = [...this.rooms.values()].filter((room) =>
      now - room.lastAt >= BURST_QUIET_MS ||
      now - room.firstAt >= BURST_MAX_WAIT_MS);
    if (!due.length) return [];
    due.sort((a, b) => {
      const mention = (r: PendingRoom) => (r.items.some((i) => i.mentioned) ? 0 : 1);
      return mention(a) - mention(b) || a.firstAt - b.firstAt;
    });
    const room = due[0];
    this.rooms.delete(room.roomKey);
    this.lastFlushAt = now;
    return [{
      roomKey: room.roomKey, roomTitle: room.roomTitle,
      count: room.count, items: room.items,
    }];
  }

  /** Drop a room's pending burst (room left, or muted). */
  drop(roomKey: string): void {
    this.rooms.delete(roomKey);
  }

  /** Drop only the viewed channel's items from a pending burst:
   *  opening the room channel must not cancel a queued DM
   *  notification, and opening a DM must not cancel queued
   *  room/other-DM notifications. */
  dropChannel(roomKey: string, channel: RoomChannel): void {
    const room = this.rooms.get(roomKey);
    if (!room) return;
    const kept = filterPendingForViewing(room.items, channel);
    const dropped = room.items.length - kept.length;
    if (!kept.length) { this.rooms.delete(roomKey); return; }
    room.items = kept;
    room.count = Math.max(kept.length, room.count - dropped);
  }
}

const cap = (s: string, n: number) =>
  (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Sender/room names reach the OS shade too: one line, no control
 *  or bidi-override characters that could disguise the title. */
const cleanName = (s: string) => (s || "")
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
  .replace(/\s+/g, " ").trim();

/** Title = sender + room (single) or count + room (burst); body is
 *  the safe snippet. Caps match the Rust send_notification limits. */
export function formatRoomNotification(
  pending: PendingNotification,
  labels: { manyTitle: string; attachment: string; dm?: string },
): { title: string; body: string } {
  const last = pending.items[pending.items.length - 1];
  const snippet = last?.snippet || labels.attachment;
  const from = cleanName(last?.from || "") || "?";
  const room = cleanName(pending.roomTitle);
  // A DM must read as a DM in the OS shade, never as room chatter.
  const dmTag = last?.dm ? `${labels.dm || "DM"} · ` : "";
  if (pending.count <= 1) {
    return {
      title: cap(`${dmTag}${from} · ${room}`, 80),
      body: cap(snippet, 200),
    };
  }
  return {
    title: cap(labels.manyTitle
      .replace("{count}", String(pending.count))
      .replace("{room}", room), 80),
    body: cap(`${dmTag}${from}: ${snippet}`, 200),
  };
}

// ---------------------------------------------------------- chimes
// Premium = soft attack, harmonic partials, long exponential decay
// and a whisper of feedback-delay space — never a square beep. The
// specs are data so tests can pin the character without audio.

export interface ChimeNote {
  freq: number;
  /** Seconds after the phrase starts. */
  at: number;
  dur: number;
  gain: number;
  /** Harmonic multipliers above the fundamental (1 = fundamental). */
  partials: number[];
}

export const CHIME_SPECS: Record<ChimeId, { notes: ChimeNote[] }> = {
  // Bright two-note marimba-ish chime (E6 -> B6 sparkle).
  chime: { notes: [
    { freq: 1318.5, at: 0, dur: 0.9, gain: 0.16, partials: [1, 2, 3.01] },
    { freq: 1975.5, at: 0.14, dur: 1.1, gain: 0.11, partials: [1, 2, 2.99] },
  ] },
  // Single struck bell with inharmonic partials, slower ring.
  bell: { notes: [
    { freq: 1046.5, at: 0, dur: 1.8, gain: 0.15, partials: [1, 2.02, 2.74, 3.76] },
    { freq: 1568, at: 0.22, dur: 1.4, gain: 0.07, partials: [1, 2.02, 2.74] },
  ] },
  // Low, warm two-note for quiet rooms (E5 -> B5).
  soft: { notes: [
    { freq: 659.3, at: 0, dur: 1.0, gain: 0.14, partials: [1, 2] },
    { freq: 987.8, at: 0.18, dur: 1.2, gain: 0.1, partials: [1, 2, 3] },
  ] },
};

interface AudioLike {
  currentTime: number;
  state?: string;
  destination: unknown;
  resume?: () => Promise<void>;
  createOscillator: () => {
    type: string;
    frequency: { value: number };
    connect: (n: unknown) => unknown;
    start: (t: number) => void;
    stop: (t: number) => void;
  };
  createGain: () => {
    gain: {
      value: number;
      setValueAtTime: (v: number, t: number) => void;
      linearRampToValueAtTime: (v: number, t: number) => void;
      exponentialRampToValueAtTime: (v: number, t: number) => void;
    };
    connect: (n: unknown) => unknown;
  };
  createBiquadFilter?: () => {
    type: string;
    frequency: { value: number };
    Q: { value: number };
    connect: (n: unknown) => unknown;
  };
  createDelay?: () => {
    delayTime: { value: number };
    connect: (n: unknown) => unknown;
  };
}

/** The user's chosen chime, read from the shared notify store so
 *  the shell's notification-sound listener and the room page's
 *  test button always agree. */
export function chimeChoiceFromStorage(): ChimeId {
  try {
    const raw = JSON.parse(
      localStorage.getItem(ROOM_NOTIFY_LS_KEY) || "{}") as
      { prefs?: { chime?: unknown } };
    return isChime(raw.prefs?.chime) ? raw.prefs.chime : "chime";
  } catch {
    return "chime";
  }
}

let sharedCtx: AudioLike | null = null;

/** Play a chime. Returns false (never throws) when audio is
 *  unavailable — sound is decoration, not a failure mode. */
export function playChime(id: string, ctx?: AudioLike | null): boolean {
  try {
    let audio = ctx;
    if (audio === undefined) {
      if (!sharedCtx) {
        const Ctor = (globalThis as { AudioContext?: new () => AudioLike })
          .AudioContext;
        if (!Ctor) return false;
        sharedCtx = new Ctor();
      }
      audio = sharedCtx;
    }
    if (!audio) return false;
    if (audio.state === "suspended") {
      // Scheduling into a suspended context queues the chime
      // until the next user gesture — a stale ding minutes
      // later, detached from its notification. Resume first and
      // only play if it actually starts promptly.
      const target = audio;
      const resumed = target.resume?.();
      if (!resumed) return false;
      const askedAt = Date.now();
      void resumed.then(() => {
        if (target.state === "running" &&
            Date.now() - askedAt < 2000) {
          playChime(id, target);
        }
      }).catch(() => {});
      return true;
    }
    if (audio.state === "closed") return false;
    const spec = CHIME_SPECS[isChime(id) ? id : "chime"];
    const t0 = audio.currentTime + 0.01;

    const master = audio.createGain();
    master.gain.value = 0.9;
    // Gentle lowpass keeps partials silky instead of glassy.
    let head: unknown = master;
    if (audio.createBiquadFilter) {
      const filter = audio.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 5200;
      filter.Q.value = 0.4;
      master.connect(filter);
      head = filter;
    }
    (head as { connect: (n: unknown) => unknown }).connect(audio.destination);
    // A short feedback delay reads as room space, not echo.
    if (audio.createDelay) {
      const delay = audio.createDelay();
      delay.delayTime.value = 0.16;
      const feedback = audio.createGain();
      feedback.gain.value = 0.18;
      const wet = audio.createGain();
      wet.gain.value = 0.12;
      master.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(wet);
      wet.connect(audio.destination);
    }

    for (const note of spec.notes) {
      note.partials.forEach((partial, index) => {
        const osc = audio.createOscillator();
        osc.type = "sine";
        osc.frequency.value = note.freq * partial;
        const gain = audio.createGain();
        const start = t0 + note.at;
        const peak = note.gain / (index + 1) ** 1.6;
        // Soft attack (no click), exponential ring-out.
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(peak, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + note.dur);
        osc.connect(gain);
        gain.connect(master);
        osc.start(start);
        osc.stop(start + note.dur + 0.05);
      });
    }
    return true;
  } catch {
    return false;
  }
}

/** Offline poll backoff: 4 s, 8 s, 16 s, 32 s, then capped at
 *  60 s. A dead network / 500ing server must not be retried at
 *  the full 4 s poll rate forever; the first success resets the
 *  streak. Exported pure for the QA sweep. */
export function pollBackoffMs(failStreak: number): number {
  if (failStreak <= 0) return 0;
  return Math.min(60_000, 4_000 * 2 ** (failStreak - 1));
}

/** Hidden-window poll cadence. A hidden window (tray/minimized)
 *  must not kill room work that exists precisely for when the
 *  user is not looking: seated-account standby (bridge on:
 *  heartbeat/presence), room notifications, and the broadcast
 *  count. It only slows that work down — 30 s instead of the
 *  visible 4 s tick. Polling stops while hidden only when
 *  nothing is owed: bridge off AND notifications muted for that
 *  room. Exported pure for the QA sweep. */
export const HIDDEN_POLL_INTERVAL_MS = 30_000;
export function hiddenRoomPollAllowed(
  bridgeOn: boolean, notifyMode: RoomNotifyMode,
): boolean {
  return bridgeOn || notifyMode !== "mute";
}

export function initRoomchat(
  getAccounts: () => Array<{ id: string; name: string; sleeping: boolean; active?: boolean }>,
  toast: (m: string) => void,
  onOpenSideChat?: OpenSideChatFn,
) {
  const store = loadStore();
  let members: MemberInfo[] = [];
  // Members with an in-flight remove RPC: renderMembers must keep
  // their buttons disabled/working across poll re-renders, or the
  // feedback vanishes and a second remove can be submitted.
  const memberRemoving = new Set<string>();
  let tasks: RoomTask[] = [];
  let info: RoomInfo | null = null;
  let schemaOutdated = false;
  let lastInfoTry = 0;
  let lastTaskTry = 0;
  // Poll failure backoff (see pollBackoffMs): while offline the
  // 4 s tick still fires, but poll/backgroundPollRooms return
  // until their next-at time instead of hammering the network.
  let pollFailStreak = 0;
  let nextPollAt = 0;
  let bgFailStreak = 0;
  let nextBgAt = 0;
  // Hidden-window throttle (see HIDDEN_POLL_INTERVAL_MS): the
  // 4 s tick keeps firing, eligible rooms poll at most every
  // 30 s while hidden, ineligible rooms not at all.
  let nextHiddenPollAt = 0;
  let nextHiddenBgAt = 0;
  let lastMessageId = 0;
  let pollBusy = false;
  // Quoted reply being composed (real server reply_to, never a
  // body-prefix fake). Cleared on room switch and after sending.
  let replyTo: { id: number; from: string; excerpt: string } | null = null;
  // Sidebar (setup/members column) hidden = chat full page.
  const LS_SIDE = "muse-deck.roomchat.sideHidden";
  let sideHidden = parseSideHidden(localStorage.getItem(LS_SIDE));
  // Open DM peer per room (entryKey -> peer name), persisted so a
  // restart reopens the same conversation. Drafts are per
  // room+channel and memory-only: a DM draft must not sit in
  // localStorage, and a room draft must never land in a DM.
  const LS_DM = "muse-deck.roomchat.dmChannel.v1";
  const loadDmStore = (): Record<string, string> => {
    try {
      return normalizeDmChannelStore(
        JSON.parse(localStorage.getItem(LS_DM) || "{}"));
    } catch { return {}; }
  };
  const dmStore = loadDmStore();
  const persistDmStore = () => {
    try { localStorage.setItem(LS_DM, JSON.stringify(dmStore)); }
    catch { /* storage full/blocked: channel stays in memory */ }
  };
  const drafts = new Map<string, string>();
  // Failed-send dedupe state (see resolvePendingSend): cleared
  // when the draft is edited/deleted or the room is removed.
  let pendingSend: PendingSend | null = null;
  // Last-known member count per room for the permanent rail:
  // only the open room's members are loaded, so other rooms show
  // the count from when they were last open (or no badge).
  const LS_MEMBER_COUNTS = "muse-deck.roomchat.memberCounts.v1";
  const loadMemberCounts = (): Record<string, number> => {
    try {
      return normalizeMemberCounts(
        JSON.parse(localStorage.getItem(LS_MEMBER_COUNTS) || "{}"));
    } catch { return {}; }
  };
  const memberCounts = loadMemberCounts();
  const persistMemberCounts = () => {
    try {
      localStorage.setItem(LS_MEMBER_COUNTS, JSON.stringify(memberCounts));
    } catch { /* rail badge stays in memory */ }
  };
  // Every message fetched for the open room this session (room +
  // my DMs), so switching channel re-renders instantly without a
  // refetch and without losing the poll cursor.
  let channelCache: RoomMessage[] = [];
  // Peers with unread DMs per room: opening the room (or viewing
  // the room channel) must not clear a DM badge the user has not
  // actually seen yet.
  const dmUnread = new Map<string, Set<string>>();
  // Unread divider for the channel being opened: captured on the
  // open transition (before mark-read clears the watermark),
  // applied once messages render, then left in the stream until
  // the room/channel changes. Never re-captured by poll ticks.
  let pendingUnread: {
    key: string; channelKey: string;
    capture: UnreadMarkerCapture; applied: boolean; landed: boolean;
  } | null = null;
  const channelOf = (entry: RoomEntry | null): RoomChannel => {
    const peer = entry ? ownValue(dmStore, entryKey(entry)) ?? "" : "";
    return peer ? { kind: "dm", peer } : { kind: "room" };
  };
  const draftKey = (entry: RoomEntry, ch: RoomChannel) =>
    `${entryKey(entry)}\n${ch.kind === "dm" ? `dm:${ch.peer}` : "room"}`;
  let broadcastBusy = false;
  let lastHeartbeat = 0;
  let connState: "off" | "saved" | "ok" | "bad" = store.url && store.anon ? "saved" : "off";
  // Last values pushed into the rename/mode/designated controls.
  // Polling must never clobber what the user is typing/selecting:
  // a control is only re-synced while it still holds the value we
  // last put there (or when the open room changed).
  let syncedFor = "";
  let syncedTitle = "";
  let syncedMode = "";
  let syncedDesignated = "";
  let membersSig = "";
  let tasksSig = "";
  let roomListSig = "";

  // Persist only on change: poll() runs every 4 s and used to
  // rewrite the whole store to localStorage every cycle even
  // when room_info returned identical title/mode/role/closed.
  let lastPersisted = localStorage.getItem(LS) ?? "";
  // Quota/blocked storage must never throw into a flow that just
  // minted a token: the caller still has to SHOW the one-time
  // link. Returns whether the store actually landed; on failure
  // lastPersisted stays stale so the next persist retries.
  const persist = (): boolean => {
    const json = JSON.stringify(store);
    if (json === lastPersisted) return true;
    try {
      localStorage.setItem(LS, json);
    } catch {
      return false;
    }
    lastPersisted = json;
    return true;
  };
  const storageFailNote = (): string => getUiLanguage() === "id"
    ? "Penyimpanan lokal penuh/diblokir: link di atas TIDAK tersimpan di perangkat ini — salin sekarang."
    : "Local storage is full/blocked: the link above was NOT saved on this device — copy it now.";
  const active = (): RoomEntry | null =>
    store.rooms.find((e) => entryKey(e) === store.active) ?? null;
  // Bridge config lives up here: member rendering needs it to
  // show honest presence for seated accounts.
  interface BridgeCfg {
    on: boolean; accountIds: string[]; cursor: number;
    memberNames: Record<string, string>;
  }
  const LS_BRIDGE = "muse-deck.roomchat.bridge";
  const loadBridge = (): Record<string, BridgeCfg> => {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_BRIDGE) || "{}") as
        Record<string, Partial<BridgeCfg>>;
      const out: Record<string, BridgeCfg> = {};
      for (const [k, v] of Object.entries(raw)) {
        out[k] = {
          on: v?.on === true,
          accountIds: Array.isArray(v?.accountIds)
            ? v.accountIds.filter((x): x is string => typeof x === "string") : [],
          cursor: typeof v?.cursor === "number" ? v.cursor : 0,
          memberNames: v?.memberNames && typeof v.memberNames === "object"
            ? Object.fromEntries(Object.entries(v.memberNames)
              .filter(([, n]) => typeof n === "string")) : {},
        };
      }
      return out;
    } catch { return {}; }
  };
  const bridgeCfg = (entry: RoomEntry): BridgeCfg =>
    loadBridge()[entryKey(entry)] ||
    { on: false, accountIds: [], cursor: 0, memberNames: {} };
  const saveBridge = (entry: RoomEntry, cfg: BridgeCfg) => {
    const all = loadBridge(); all[entryKey(entry)] = cfg;
    try { localStorage.setItem(LS_BRIDGE, JSON.stringify(all)); }
    catch { /* bridge config stays in memory for this session */ }
  };
  /** Accounts seated in this room right now (bridge on). */
  const seatedAccounts = (entry: RoomEntry) => {
    const cfg = bridgeCfg(entry);
    return getAccounts().filter((a) => cfg.accountIds.includes(a.id));
  };
  // ---- room notifications ------------------------------------------
  // Every saved room is background-polled (not just the open one) so
  // an agent posting anywhere can notify, Discord-style. Decision
  // logic (baseline/mute/mention/dedupe/burst) is pure in
  // the pure helpers above; here we own persistence, polling and UI.
  // Cursors/unread/prefs persist locally so a restart neither
  // re-notifies history nor loses the badge.
  const LS_NOTIFY = ROOM_NOTIFY_LS_KEY;
  const loadNotifyStore = (): RoomNotifyStore => {
    try {
      return normalizeRoomNotifyStore(
        JSON.parse(localStorage.getItem(LS_NOTIFY) || "{}"));
    } catch { return normalizeRoomNotifyStore(null); }
  };
  const notifyStore = loadNotifyStore();
  let lastPersistedNotify = localStorage.getItem(LS_NOTIFY) ?? "";
  const persistNotify = () => {
    const json = JSON.stringify(notifyStore);
    if (json === lastPersistedNotify) return;
    try {
      localStorage.setItem(LS_NOTIFY, json);
      lastPersistedNotify = json;
    } catch { /* storage full/blocked: state stays in memory */ }
  };
  const coalescer = new NotificationCoalescer();
  let notifyFlushTimer: ReturnType<typeof setTimeout> | undefined;
  // While an import posts into a room, its echo must stay silent
  // even if another member name ends up on the rows.
  let suppressNotifyKey = "";
  let suppressNotifyUntil = 0;

  /** Notification title room name: the human title only — the room
   *  slug is a secret and must never reach the OS shade. */
  const notifyRoomTitle = (entry: RoomEntry) =>
    entry.title.trim() || t("roomPanel");

  function renderRoomBadge() {
    const badge = document.getElementById("room-badge");
    if (!badge) return;
    const unread = totalUnread(notifyStore.rooms);
    const label = badgeLabel(unread);
    badge.textContent = label || "0";
    badge.classList.toggle("hidden", !label);
    // The badge itself is aria-hidden decoration; the rail button
    // carries the unread count for screen readers and tooltips.
    const rail = document.getElementById("rail-room");
    if (rail) {
      const text = unread > 0
        ? `${t("roomPanel")} · ${t("roomNotifyUnread", { count: unread })}`
        : t("roomPanel");
      rail.setAttribute("aria-label", text);
      rail.title = text;
    }
  }

  function flushNotifications() {
    notifyFlushTimer = undefined;
    for (const pending of coalescer.collect(Date.now())) {
      // Re-check at flush time: the user may have opened the room
      // or tightened its mode during the burst quiet window, and a
      // notification for what they are already looking at (or just
      // muted) is exactly the spam this feature must not produce.
      const entry = store.rooms.find((e) => entryKey(e) === pending.roomKey);
      if (!entry) continue;
      // Channel-aware: looking at the room channel drops only
      // room items (a queued DM still notifies); looking at a DM
      // drops only that peer's DM items (room/other DMs notify).
      if (viewingRoom(entry)) {
        const kept = filterPendingForViewing(
          pending.items, channelOf(entry));
        pending.count = Math.max(
          kept.length, pending.count - (pending.items.length - kept.length));
        pending.items = kept;
        if (!pending.items.length) continue;
      }
      const mode = effectiveRoomNotifyMode(notifyStore.prefs, pending.roomKey);
      if (mode === "mute") continue;
      if (mode === "mentions") {
        pending.items = pending.items.filter((i) => i.mentioned);
        pending.count = pending.items.length;
        if (!pending.count) continue;
      }
      const { title, body } = formatRoomNotification(pending, {
        manyTitle: t("roomNotifyManyTitle"),
        attachment: t("roomNotifyAttachment"),
        dm: t("roomDmNotifyLabel"),
      });
      // Rust still applies the global notifications/sound switches;
      // roomKey lets a click reopen exactly this room.
      const lastDm = [...pending.items].reverse().find((i) => i.dm);
      void invoke("send_notification", {
        title, body,
        roomKey: lastDm
          ? JSON.stringify({ k: pending.roomKey, dm: lastDm.from })
          : pending.roomKey,
      }).catch(() => {});
    }
    scheduleNotifyFlush();
  }
  function scheduleNotifyFlush() {
    if (notifyFlushTimer !== undefined) return;
    const due = coalescer.nextDueIn(Date.now());
    if (due === null) return;
    notifyFlushTimer = setTimeout(flushNotifications, due + 25);
  }

  const viewingRoom = (entry: RoomEntry): boolean =>
    entryKey(entry) === store.active &&
    !$("panel-room").classList.contains("hidden") &&
    document.visibilityState !== "hidden" &&
    (typeof document.hasFocus !== "function" || document.hasFocus());

  function markRoomRead(entry: RoomEntry, capture = false) {
    const key = entryKey(entry);
    const ch = channelOf(entry);
    const channelKey = ch.kind === "dm" ? `dm:${ch.peer}` : "room";
    // Opening transition: snapshot the unread boundary BEFORE
    // clearing it, so the stream can land on the first unread
    // message with a divider. Poll/focus ticks pass capture=false
    // and never move an already-placed marker.
    if (capture) {
      const snap = captureUnreadMarker(notifyStore.rooms[key], ch);
      if (snap) {
        pendingUnread = {
          key, channelKey, capture: snap,
          applied: false, landed: false,
        };
      } else if (pendingUnread?.key === key &&
          pendingUnread.channelKey === channelKey) {
        // Re-open/re-tap after the first capture cleared the
        // badge: keep the pending divider, just land again.
        pendingUnread.landed = false;
      } else {
        pendingUnread = null;
      }
    }
    // Only the channel actually on screen loses its queued
    // notification — never the other channel's.
    coalescer.dropChannel(key, ch);
    const peers = dmUnread.get(key);
    if (peers?.size) {
      if (ch.kind === "dm") peers.delete(ch.peer);
      membersSig = "";
    }
    const state = notifyStore.rooms[key];
    if (state) {
      // Clear only the channel on screen: DM clears that peer's
      // portion, room clears the rest. Neither eats the other's
      // badge, and unseen DMs keep theirs until their DM opens.
      let changed = false;
      if (ch.kind === "dm") {
        const count = ownValue(state.dmUnreadByPeer, ch.peer) ??
          Math.min(state.dmUnread || 0, state.unread);
        if (count > 0) {
          state.unread = Math.max(0, state.unread - count);
          changed = true;
        }
        if (state.dmUnreadByPeer &&
            ownValue(state.dmUnreadByPeer, ch.peer) !== undefined) {
          delete state.dmUnreadByPeer[ch.peer];
          changed = true;
        }
        state.dmUnread = state.dmUnreadByPeer &&
            Object.keys(state.dmUnreadByPeer).length
          ? Object.values(state.dmUnreadByPeer)
            .reduce((a, b) => a + b, 0)
          : Math.max(0, (state.dmUnread || 0) - count);
        state.seenDmUpToByPeer = state.seenDmUpToByPeer || {};
        if (state.cursor > ownNum(state.seenDmUpToByPeer, ch.peer)) {
          setOwn(state.seenDmUpToByPeer, ch.peer, state.cursor);
          changed = true;
        }
      } else {
        const dmPart = Math.min(state.dmUnread || 0, state.unread);
        if (state.unread !== dmPart) {
          state.unread = dmPart;
          changed = true;
        }
        if (state.cursor > (state.seenRoomUpTo || 0)) {
          state.seenRoomUpTo = state.cursor;
          changed = true;
        }
      }
      if (changed) persistNotify();
    }
    renderRoomBadge();
    roomListSig = "";
  }

  /** Feed one checked batch through the notify rules. Called for the
   *  open room's poll and for every background-polled room alike, so
   *  dedupe/baseline behaviour cannot drift between the two paths. */
  function ingestForNotify(
    entry: RoomEntry, messages: RoomMessage[], caughtUp: boolean,
  ) {
    const key = entryKey(entry);
    const result = ingestRoomMessages(notifyStore.rooms[key],
      (messages || []).map((m) => ({
        id: Number(m?.id),
        from: typeof m?.from === "string" ? m.from : "",
        body: typeof m?.body === "string" ? m.body : "",
        createdAt: typeof m?.created_at === "string" ? m.created_at : null,
        mediaName: normalizeMedia(m?.media)?.name || null,
        replyToFrom: typeof m?.reply_to_from === "string"
          ? m.reply_to_from : null,
        dmTo: typeof m?.dm_to === "string" ? m.dm_to : null,
      })),
      {
        myName: entry.name,
        mode: effectiveRoomNotifyMode(notifyStore.prefs, key),
        viewing: viewingRoom(entry),
        viewingChannel: channelOf(entry),
        now: Date.now(),
        caughtUp,
        suppress: key === suppressNotifyKey &&
          Date.now() < suppressNotifyUntil,
      });
    notifyStore.rooms[key] = result.state;
    // dmUnreadFrom, not notify: a stale DM (>10 min) gets the
    // peer dot/badge even though no OS notification fires.
    for (const from of result.dmUnreadFrom) {
      const peers = dmUnread.get(key) ?? new Set<string>();
      peers.add(from);
      dmUnread.set(key, peers);
      membersSig = "";
    }
    persistNotify();
    renderRoomBadge();
    if (result.notify.length) {
      coalescer.push(key, notifyRoomTitle(entry),
        result.notify.map((m) => ({
          from: m.from || t("roomUnknownSender"),
          snippet: m.snippet, mentioned: m.mentioned, dm: m.dm,
        })), Date.now());
      scheduleNotifyFlush();
    }
  }

  let bgBusy = false;
  let bgRotate = 0;
  /** Background check of saved rooms the open-room poll does not
   *  cover. Sequential and capped per cycle (round-robin past the
   *  cap) so many rooms stay cheap; one dead room never blocks the
   *  rest. Baseline rooms page deeper, silently, until caught up. */
  async function backgroundPollRooms() {
    if (Date.now() < nextBgAt) return;
    if (bgBusy || !store.url || !store.anon || !store.rooms.length) return;
    const panelVisible = !$("panel-room").classList.contains("hidden");
    let targets = store.rooms.filter((entry) =>
      !(entryKey(entry) === store.active &&
        (panelVisible || bridgeCfg(entry).on)));
    if (document.hidden) {
      // Hidden slows notifications/standby down, never kills
      // them: only rooms with bridge off AND notifications muted
      // stop; the rest poll on the hidden cadence.
      targets = targets.filter((entry) => hiddenRoomPollAllowed(
        bridgeCfg(entry).on,
        effectiveRoomNotifyMode(notifyStore.prefs, entryKey(entry))));
      if (!targets.length) return;
      if (Date.now() < nextHiddenBgAt) return;
      nextHiddenBgAt = Date.now() + HIDDEN_POLL_INTERVAL_MS;
    }
    if (!targets.length) return;
    bgBusy = true;
    try {
      const cap = 8;
      const start = bgRotate % targets.length;
      const slice = [...targets.slice(start), ...targets.slice(0, start)]
        .slice(0, cap);
      bgRotate = start + slice.length;
      let bgFailures = 0;
      for (const entry of slice) {
        if (!store.rooms.includes(entry)) continue;
        try {
          const key = entryKey(entry);
          let after = notifyStore.rooms[key]?.cursor ?? 0;
          const maxPages = notifyStore.rooms[key]?.baselined ? 3 : 5;
          for (let page = 0; page < maxPages; page++) {
            const checked = await rpc(store, "roomchat_check",
              { ...auth(entry), p_after_id: after, p_limit: 100 }) as
              { messages: RoomMessage[]; mode?: string; closed?: boolean };
            const batch = checked.messages || [];
            ingestForNotify(entry, batch, batch.length < 100);
            if (checked.mode && checked.mode !== entry.mode) {
              entry.mode = checked.mode; persist(); roomListSig = "";
            }
            if (checked.closed !== undefined &&
                checked.closed !== entry.closed) {
              entry.closed = checked.closed; persist(); roomListSig = "";
            }
            const maxId = batch.reduce(
              (n, m) => Math.max(n, Number(m?.id) || 0), after);
            if (batch.length < 100 || maxId === after) break;
            after = maxId;
          }
        } catch {
          // One dead room never blocks the rest; it retries on a
          // later cycle, backed off if every room failed (offline).
          bgFailures++;
        }
      }
      if (slice.length && bgFailures === slice.length) {
        bgFailStreak++;
        nextBgAt = Date.now() + pollBackoffMs(bgFailStreak);
      } else if (slice.length) {
        bgFailStreak = 0;
        nextBgAt = 0;
      }
      renderRoomList();
    } finally { bgBusy = false; }
  }

  const auth = (e: RoomEntry) => ({ p_room: e.room, p_name: e.name, p_token: e.token });
  const role = () => info?.role || active()?.role || "";
  const isClosed = () => info?.closed ?? active()?.closed ?? false;
  const myMember = (): MemberInfo | null => {
    const entry = active();
    return entry
      ? members.find((m) => m.name === entry.name) ?? null : null;
  };
  /** My permission in the open room. Observer is read-only no
   *  matter what the checkboxes say; absent fields (old schema /
   *  info not loaded yet) default to allowed. */
  const myCan = (key: MemberPermission): boolean =>
    role() !== "observer" && memberCan(myMember(), key);
  const status = (m: string) => { $("room-status").textContent = m; };
  const saveStatus = (m: string) => { $("room-save-status").textContent = m; };
  /** Action outcomes must be visible where the user clicked: the
   *  status line sits at the top of a long page, far from the
   *  danger row, so a failure written only there reads as a dead
   *  button. Toast it as well. */
  const announce = (m: string) => { status(m); toast(m); };
  /** Close/reopen/delete/leave/rename/member-admin/task-edit RPCs
   *  only exist in the newest schema.sql. On an old schema those
   *  buttons must say so at click time instead of opening a confirm
   *  modal whose RPC then 404s into the off-screen status line. */
  const schemaGate = (): boolean => {
    if (!schemaOutdated) return false;
    announce(t("roomSchemaOutdated"));
    return true;
  };
  /** A gated action that still 404s (schema state was unknown or
   *  stale) flips the known state so the next click is gated and
   *  the warning banner shows. */
  const noteActionError = (e: unknown) => {
    if (isSchemaOutdated(e)) { schemaOutdated = true; renderAll(); }
    announce(friendly(e));
  };
  function renderSideToggle() {
    const btn = document.getElementById("room-side-toggle") as
      HTMLButtonElement | null;
    if (!btn) return;
    $("panel-room").classList.toggle("room-side-hidden", sideHidden);
    btn.setAttribute("aria-expanded", String(!sideHidden));
    // data-i18n follows the state so a language switch relabels
    // correctly even between polls.
    btn.dataset.i18n = sideHidden ? "roomSideShow" : "roomSideHide";
    btn.textContent = t(sideHidden ? "roomSideShow" : "roomSideHide");
  }
  function setSideHidden(v: boolean) {
    sideHidden = v;
    try { localStorage.setItem(LS_SIDE, v ? "1" : "0"); }
    catch { /* in-memory only */ }
    renderSideToggle();
  }
  document.getElementById("room-side-toggle")
    ?.addEventListener("click", () => setSideHidden(!sideHidden));
  // Tour steps point at side-panel targets (#room-setup, members,
  // invite). The CSS :has(#tour:not(.hidden)) rules show the
  // panel for the tour's duration only — deliberately no JS
  // un-hide here, so the persisted sideHidden choice survives
  // the tour untouched, whichever button started it.
  renderSideToggle();

  /** Switch room <-> DM channel: draft is saved per channel, the
   *  quote target never crosses channels, messages re-render
   *  from the session cache. */
  function setChannel(peer: string | null) {
    closeMention();
    const entry = active();
    if (!entry) return;
    const field = $("room-input") as HTMLTextAreaElement;
    drafts.set(draftKey(entry, channelOf(entry)), field.value);
    if (peer) setOwn(dmStore, entryKey(entry), peer);
    else delete dmStore[entryKey(entry)];
    persistDmStore();
    replyTo = null;
    field.value = drafts.get(draftKey(entry, channelOf(entry))) ?? "";
    fitComposer();
    markRoomRead(entry, true);
    renderChannelMessages(entry);
    renderChannelBar();
    renderComposer();
    renderChatHead();
    membersSig = "";
    renderMembers();
    field.focus();
  }
  function renderChannelBar() {
    const bar = document.getElementById("room-channel-bar");
    if (!bar) return;
    const entry = active();
    if (!entry) { bar.innerHTML = ""; return; }
    const ch = channelOf(entry);
    const chip = (kind: string, label: string, on: boolean) =>
      `<button class="room-channel-chip${on ? " active" : ""}" type="button" ` +
      `data-channel="${kind}" aria-pressed="${on}">${esc(label)}</button>`;
    // No Room pill eating a row: bar only exists inside a DM.
    bar.innerHTML = ch.kind === "dm"
      ? chip("room", t("roomChannelRoom"), false) +
        chip("dm", t("roomChannelDm", { name: ch.peer }), true) +
          `<button class="room-channel-close" type="button" data-channel-close="1" ` +
          `aria-label="${esc(t("roomDmClose", { name: ch.peer }))}" ` +
          `title="${esc(t("roomDmClose", { name: ch.peer }))}">×</button>`
      : "";
  }
  document.getElementById("room-channel-bar")
    ?.addEventListener("click", (ev) => {
      const el = ev.target as HTMLElement;
      const entry = active();
      if (!entry) return;
      if (el.closest("[data-channel-close]")) { setChannel(null); return; }
      const btn = el.closest<HTMLButtonElement>("[data-channel]");
      if (!btn) return;
      const ch = channelOf(entry);
      if (btn.dataset.channel === "room" && ch.kind !== "room") {
        setChannel(null);
      } else if (btn.dataset.channel === "dm" && ch.kind === "dm") {
        // Already there; just refocus the composer.
        ($("room-input") as HTMLTextAreaElement).focus();
      }
    });
  // Composer starts one line tall (room height belongs to the
  // messages) and grows with the draft, capped by CSS max-height
  // with its own scroll past that.
  function fitComposer() {
    const field = $("room-input") as HTMLTextAreaElement;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + 2}px`;
  }
  // Draft follows the channel being typed in, continuously, so a
  // room switch mid-draft cannot carry text across either.
  ($("room-input") as HTMLTextAreaElement)
    .addEventListener("input", (ev) => {
      fitComposer();
      const entry = active();
      const value = (ev.target as HTMLTextAreaElement).value;
      // Editing or deleting the draft ends the failed-send
      // dedupe window: retyping the same text afterwards is a
      // new message, not a retry.
      if (pendingSend && value.trim() !== pendingSend.body) {
        pendingSend = null;
      }
      if (entry) {
        drafts.set(draftKey(entry, channelOf(entry)), value);
      }
    });

  const roleLabel = (r: string) =>
    t(r === "owner" ? "roomRoleOwner" : r === "agent" ? "roomRoleAgent"
      : r === "observer" ? "roomRoleObserver" : "roomRoleUnknown");
  const modeLabel = (m: string) =>
    t(m === "chain" ? "roomModeChain" : m === "single" ? "roomModeSingle" : "roomModeParallel");

  function inviteLink(entry: RoomEntry, name: string, token: string): string {
    // Every new invite carries the one both-active setup.
    return `musedeck://room?room=${encodeURIComponent(entry.room)}&name=${encodeURIComponent(name)}&token=${encodeURIComponent(token)}&url=${encodeURIComponent(store.url)}&anon=${encodeURIComponent(store.anon)}&mode=both`;
  }
  /** A stored link names its member; after a rename the same
   *  token keeps working under the new name. */
  function relinkName(link: string, newName: string): string {
    try {
      const u = new URL(link);
      u.searchParams.set("name", newName);
      return u.toString();
    } catch { return link; }
  }
  const copyText = (text: string): Promise<boolean> =>
    copyTextToClipboard(text);
  /** Save text as a real named file (invite .txt/.env, chat
   *  export). Blob download navigation is not img-src, so the
   *  shell CSP allows it; the name+extension are exact. */
  function downloadTextFile(filename: string, text: string, mime: string) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function downloadInvite(name: string, link: string, kind: "txt" | "env") {
    const files = inviteFileContents(link, name, getUiLanguage());
    if (!files) { announce(t("roomBadInvite")); return; }
    const file = `muse-deck-invite-${name}.${kind}`;
    downloadTextFile(
      file,
      kind === "txt" ? files.txt : files.env,
      "text/plain;charset=utf-8",
    );
    announce(t("roomInviteDownloaded", { name, file }));
  }
  let inviteName = "";
  function showInvite(name: string, link: string) {
    const adv = document.getElementById("room-advanced") as HTMLDetailsElement | null;
    if (adv) adv.open = true;
    inviteName = name;
    input("room-invite").value = link;
    // Neutral title: showing the link is not copying it. The
    // copied/manual outcome is announced by the copy callers.
    $("room-invite-title").textContent = t("roomLinkTitle", { name });
    // File download next to Copy: the token then travels inside
    // a file sent privately, not as chat text. Injected here so
    // index.html needs no new ids; rebuilt per show for i18n.
    document.getElementById("room-invite-files")?.remove();
    const wrap = document.createElement("div");
    wrap.id = "room-invite-files";
    const row = document.createElement("div");
    row.className = "room-member-actions";
    const hint = document.createElement("p");
    hint.className = "note";
    hint.textContent = t("roomInviteFileHint");
    for (const kind of ["txt", "env"] as const) {
      const btn = document.createElement("button");
      btn.className = "btn btn-secondary";
      btn.type = "button";
      btn.textContent = t(kind === "txt"
        ? "roomInviteDownloadTxt" : "roomInviteDownloadEnv");
      btn.addEventListener("click", () => {
        const current = input("room-invite").value.trim();
        if (current) downloadInvite(inviteName, current, kind);
      });
      row.appendChild(btn);
    }
    wrap.append(hint, row);
    $("room-invite-result").appendChild(wrap);
    $("room-invite-result").classList.remove("hidden");
  }
  function clearInvite() {
    inviteName = "";
    input("room-invite").value = "";
    $("room-invite-title").textContent = "";
    document.getElementById("room-invite-files")?.remove();
    $("room-invite-result").classList.add("hidden");
  }
  function busy(id: string, on: boolean, label?: string) {
    const b = $(id) as HTMLButtonElement;
    b.disabled = on;
    if (label) b.textContent = label;
  }

  // ---- confirm / edit modal ------------------------------------
  let modalResolve: ((v: string | null) => void) | null = null;
  let modalOpener: HTMLElement | null = null;
  let modalPerm = false;
  function closeModal(value: string | null) {
    $("room-modal-backdrop").classList.add("hidden");
    const resolve = modalResolve;
    modalResolve = null;
    modalPerm = false;
    // Never restore focus behind the lock screen.
    if (!isAppLocked()) modalOpener?.focus();
    modalOpener = null;
    resolve?.(value);
  }
  /** Resolves the typed value ("" for a plain confirm), or null
   *  when cancelled. Destructive actions always go through here. */
  function askModal(opts: {
    title: string; body: string; confirmLabel: string;
    danger?: boolean; inputLabel?: string; inputValue?: string; inputMax?: number;
  }): Promise<string | null> {
    if (isAppLocked()) return Promise.resolve(null); // refuse behind lock
    // A second ask while one is open must settle the first as
    // cancelled; overwriting modalResolve left its handler awaiting
    // forever, which read as a dead button.
    if (modalResolve) closeModal(null);
    modalPerm = false;
    document.getElementById("room-modal-perm")
      ?.classList.add("hidden");
    // The backdrop lives inside #app in index.html, and main.ts
    // makes #app inert while any other overlay (tour, inbox,
    // sheet, lock, picker) is open — an inert room modal is
    // visible but unclickable. Portal it to <body>, like every
    // other overlay, so it can never be trapped that way.
    const backdrop = $("room-modal-backdrop");
    if (backdrop.parentElement !== document.body) {
      document.body.appendChild(backdrop);
    }
    modalOpener = document.activeElement as HTMLElement;
    $("room-modal-title").textContent = opts.title;
    $("room-modal-body").textContent = opts.body;
    const wrap = $("room-modal-input-wrap");
    wrap.classList.toggle("hidden", !opts.inputLabel);
    if (opts.inputLabel) {
      $("room-modal-input-label").textContent = opts.inputLabel;
      input("room-modal-input").value = opts.inputValue ?? "";
      input("room-modal-input").maxLength = opts.inputMax ?? 200;
    }
    const confirm = $("room-modal-confirm") as HTMLButtonElement;
    confirm.textContent = opts.confirmLabel;
    confirm.className = `btn ${opts.danger ? "btn-danger" : "btn-primary"}`;
    // Register the resolver before showing/focusing: a focus or
    // key handler firing in between must find a live modal.
    const promise = new Promise<string | null>((resolve) => {
      modalResolve = resolve;
    });
    backdrop.classList.remove("hidden");
    (opts.inputLabel ? input("room-modal-input") : confirm).focus();
    if (opts.inputLabel) input("room-modal-input").select();
    return promise;
  }
  /** Role & permissions dialog in the same modal shell. Resolves
   *  the chosen values, or null when cancelled. Presets are
   *  suggestions in a datalist; free text up to 40 chars wins. */
  function askPermissions(member: MemberInfo):
    Promise<PermissionValues | null> {
    if (isAppLocked()) return Promise.resolve(null);
    if (modalResolve) closeModal(null);
    const backdrop = $("room-modal-backdrop");
    if (backdrop.parentElement !== document.body) {
      document.body.appendChild(backdrop);
    }
    modalOpener = document.activeElement as HTMLElement;
    modalPerm = true;
    $("room-modal-title").textContent =
      t("roomPermTitle", { name: member.name });
    $("room-modal-body").textContent = "";
    $("room-modal-input-wrap").classList.add("hidden");
    document.getElementById("room-modal-perm")
      ?.classList.remove("hidden");
    const presets = getUiLanguage() === "id"
      ? ["Riset", "Review", "Builder", "Penulis", "QA"]
      : ["Research", "Review", "Builder", "Writer", "QA"];
    const list = document.getElementById("room-perm-work-role-list");
    if (list) {
      list.innerHTML = presets
        .map((v) => `<option value="${esc(v)}"></option>`).join("");
    }
    input("room-perm-work-role").value = member.workRole;
    input("room-perm-can-post").checked = memberCan(member, "canPost");
    input("room-perm-can-dm").checked = memberCan(member, "canDm");
    input("room-perm-can-tasks").checked = memberCan(member, "canTasks");
    input("room-perm-can-media").checked = memberCan(member, "canMedia");
    const confirm = $("room-modal-confirm") as HTMLButtonElement;
    confirm.textContent = t("roomSave");
    confirm.className = "btn btn-primary";
    const promise = new Promise<string | null>((resolve) => {
      modalResolve = resolve;
    });
    backdrop.classList.remove("hidden");
    input("room-perm-work-role").focus();
    input("room-perm-work-role").select();
    return promise.then((v) =>
      v === null ? null : JSON.parse(v) as PermissionValues);
  }
  function confirmModal() {
    if (isAppLocked()) { closeModal(null); return; }
    if (modalPerm) {
      const workRole = normalizeWorkRole(
        input("room-perm-work-role").value);
      if (workRole === null) {
        // Keep the dialog open: closing then complaining would
        // throw away every checkbox the owner just set.
        announce(t("roomPermWorkRoleTooLong"));
        input("room-perm-work-role").focus();
        return;
      }
      closeModal(JSON.stringify({
        workRole,
        canPost: input("room-perm-can-post").checked,
        canDm: input("room-perm-can-dm").checked,
        canTasks: input("room-perm-can-tasks").checked,
        canMedia: input("room-perm-can-media").checked,
      } satisfies PermissionValues));
      return;
    }
    closeModal($("room-modal-input-wrap").classList.contains("hidden")
      ? "" : input("room-modal-input").value);
  }
  $("room-modal-cancel").addEventListener("click", () => closeModal(null));
  $("room-modal-confirm").addEventListener("click", confirmModal);
  $("room-modal-backdrop").addEventListener("click", (e) => {
    if (e.target === $("room-modal-backdrop")) closeModal(null);
  });
  document.addEventListener("keydown", (e) => {
    if (!modalResolve || isAppLocked()) return;
    if (e.key === "Escape") closeModal(null);
    if (e.key === "Enter" && document.activeElement === input("room-modal-input")) {
      e.preventDefault();
      closeModal(input("room-modal-input").value);
    }
    if (e.key === "Enter" && modalPerm &&
        document.activeElement === input("room-perm-work-role")) {
      e.preventDefault();
      confirmModal();
    }
  });

  // ---- rendering -------------------------------------------------
  function renderConn() {
    const pill = $("room-conn-pill");
    pill.textContent = t(connState === "ok" ? "roomConnPillOk" : connState === "saved" ? "roomConnPillSaved" : connState === "bad" ? "roomConnPillBad" : "roomConnPillOff");
    pill.className = `room-pill room-pill-${connState}`;
  }

  function renderRoomList() {
    const sig = JSON.stringify(store.rooms.map((e) => {
      const key = entryKey(e);
      return [key, e.title, e.role, e.mode, e.closed,
        notifyStore.rooms[key]?.unread ?? 0,
        notifyStore.prefs.perRoom[key] ?? "",
        effectiveRoomNotifyMode(notifyStore.prefs, key)];
    })) + store.active + notifyStore.prefs.globalMode +
      JSON.stringify(memberCounts) + getUiLanguage();
    if (sig === roomListSig) return;
    // Never rebuild the list under an open per-room select: the
    // dropdown would slam shut mid-choice. The next poll re-renders.
    const focused = document.activeElement as HTMLElement | null;
    if (focused?.classList?.contains("room-item-notify")) return;
    roomListSig = sig;
    const box = $("room-list");
    if (!store.rooms.length) {
      box.innerHTML = `<p class="note room-empty-note">${esc(t("roomNoRooms"))}</p>`;
      renderRoomRail();
      return;
    }
    const modeOptions = (selected: string) =>
      `<option value=""${selected === "" ? " selected" : ""}>${esc(t("roomNotifySameAsGlobal"))}</option>` +
      (["all", "mentions", "mute"] as RoomNotifyMode[]).map((mode) =>
        `<option value="${mode}"${selected === mode ? " selected" : ""}>` +
        `${esc(t(mode === "all" ? "roomNotifyAll"
          : mode === "mentions" ? "roomNotifyMentions" : "roomNotifyMute"))}</option>`,
      ).join("");
    box.innerHTML = store.rooms.map((e) => {
      const key = entryKey(e);
      const isActive = key === store.active;
      const unread = notifyStore.rooms[key]?.unread ?? 0;
      const muted = effectiveRoomNotifyMode(notifyStore.prefs, key) === "mute";
      return `<div class="room-item-wrap">` +
        `<button class="room-item${isActive ? " active" : ""}" type="button" data-room-key="${esc(key)}" aria-current="${isActive}">` +
        `<span class="room-item-title">${esc(displayTitle(e))}` +
        `${unread > 0 ? ` <span class="room-badge room-badge-unread">${esc(badgeLabel(unread))}</span>` : ""}` +
        `${muted ? ` <span class="room-badge room-badge-muted">${esc(t("roomNotifyMutedBadge"))}</span>` : ""}</span>` +
        `<span class="room-item-meta">${esc(t("roomYouAre", { name: e.name }))}` +
        `${e.role ? ` · ${esc(roleLabel(e.role))}` : ""} · ${esc(modeLabel(e.mode).split(" — ")[0])}` +
        `${unread > 0 ? ` · ${esc(t("roomNotifyUnread", { count: unread }))}` : ""}` +
        `${e.closed ? ` · <span class="room-badge room-badge-closed">${esc(t("roomClosedBadge"))}</span>` : ""}` +
        `${isActive ? ` · <span class="room-badge">${esc(t("roomOpenNow"))}</span>` : ""}</span></button>` +
        `<select class="room-item-notify" data-room-notify="${esc(key)}" ` +
        `aria-label="${esc(t("roomNotifyPerRoomLabel", { room: displayTitle(e) }))}">` +
        `${modeOptions(notifyStore.prefs.perRoom[key] ?? "")}</select></div>`;
    }).join("");
    box.querySelectorAll<HTMLButtonElement>("[data-room-key]").forEach((b) =>
      b.addEventListener("click", () => switchRoom(b.dataset.roomKey ?? "")));
    box.querySelectorAll<HTMLSelectElement>("[data-room-notify]").forEach((sel) =>
      sel.addEventListener("change", () => {
        const key = sel.dataset.roomNotify ?? "";
        if (!key) return;
        if (sel.value === "") delete notifyStore.prefs.perRoom[key];
        else notifyStore.prefs.perRoom[key] = sel.value as RoomNotifyMode;
        if (effectiveRoomNotifyMode(notifyStore.prefs, key) === "mute") {
          coalescer.drop(key);
        }
        persistNotify();
        roomListSig = "";
        renderRoomList();
      }));
    renderRoomRail();
  }

  /** Sync the global notification controls with saved prefs (also
   *  after a language switch re-renders the room page). */
  function renderNotifyControls() {
    const global = document.getElementById("room-notify-global") as
      HTMLSelectElement | null;
    if (global && document.activeElement !== global) {
      global.value = notifyStore.prefs.globalMode;
    }
    const sound = document.getElementById("room-notify-sound") as
      HTMLSelectElement | null;
    if (sound && document.activeElement !== sound) {
      sound.value = notifyStore.prefs.chime;
    }
    renderRoomBadge();
  }

  // Global mode / chime choice / test sound. Changes apply at once
  // and persist; muting also drops any burst already waiting.
  document.getElementById("room-notify-global")
    ?.addEventListener("change", (event) => {
      const value = (event.target as HTMLSelectElement).value;
      if (value !== "all" && value !== "mentions" && value !== "mute") return;
      notifyStore.prefs.globalMode = value;
      if (value === "mute") {
        for (const entry of store.rooms) coalescer.drop(entryKey(entry));
      }
      persistNotify();
      roomListSig = "";
      renderRoomList();
    });
  document.getElementById("room-notify-sound")
    ?.addEventListener("change", (event) => {
      const value = (event.target as HTMLSelectElement).value;
      if (value !== "chime" && value !== "bell" && value !== "soft") return;
      notifyStore.prefs.chime = value as ChimeId;
      persistNotify();
    });
  document.getElementById("room-notify-test")
    ?.addEventListener("click", () => {
      // Explicit tap = explicit preview, even if notifications are
      // muted right now; real notifications still honour every mute.
      playChime(notifyStore.prefs.chime);
    });

  // Clicking a system notification: Rust focuses the window and
  // emits the room key; main.ts forwards it as this document event
  // (and shows the room page), here we open exactly that room.
  document.addEventListener("musedeck-open-room", (event) => {
    const raw = (event as CustomEvent<unknown>).detail;
    if (typeof raw !== "string") return;
    let key = raw;
    let dmPeer: string | null = null;
    try {
      const parsed = JSON.parse(raw) as { k?: unknown; dm?: unknown };
      if (typeof parsed?.k === "string") {
        key = parsed.k;
        dmPeer = typeof parsed.dm === "string" ? parsed.dm : null;
      }
    } catch { /* plain room key from older notifications */ }
    const entry = store.rooms.find((e) => entryKey(e) === key);
    if (!entry) return;
    if (entryKey(entry) !== store.active) {
      store.active = entryKey(entry);
      persist();
      resetRoomView();
    }
    if (dmPeer) setChannel(dmPeer);
    else {
      markRoomRead(entry, true);
      applyUnreadMarker(entry);
    }
    renderAll();
    void poll(true);
  });

  function fillMemberSelect(id: string, noneLabel: string, excludeObserver: boolean) {
    const sel = select(id);
    const keep = sel.value;
    const names = members.filter((m) => !m.revoked && (!excludeObserver || m.role !== "observer"))
      .map((m) => m.name);
    const sig = names.join("\n");
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.innerHTML = `<option value="">${esc(noneLabel)}</option>` +
        names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    }
    if (names.includes(keep)) sel.value = keep;
  }

  function renderCurrent() {
    const entry = active();
    $("room-current-empty").classList.toggle("hidden", !!entry);
    $("room-current-body").classList.toggle("hidden", !entry);
    const nonOwner = !!entry && role() !== "owner";
    document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(".room-owner-only")
      .forEach((el) => { el.disabled = !entry || nonOwner; });
    if (!entry) { renderComposer(); return; }
    $("room-current-name").textContent = displayTitle(entry);
    $("room-current-meta").textContent = t("roomCurrentMeta", {
      name: entry.name, role: roleLabel(role()), mode: modeLabel(entry.mode),
    });
    const turnBits: string[] = [];
    if (entry.mode === "chain" && info?.turn) turnBits.push(t("roomTurnNow", { name: info.turn }));
    if (entry.mode === "single" && info?.designated) turnBits.push(t("roomDesignatedNow", { name: info.designated }));
    $("room-turn").textContent = turnBits.join(" · ");
    const warn = $("room-schema-warn");
    warn.classList.toggle("hidden", !schemaOutdated);
    if (schemaOutdated) warn.textContent = t("roomSchemaOutdated");
    $("room-closed-note").classList.toggle("hidden", !isClosed());
    const ownerNote = $("room-owner-note");
    ownerNote.classList.toggle("hidden", !nonOwner);
    if (nonOwner) ownerNote.textContent = t("roomOwnerOnlyNote", { role: roleLabel(role()) });
    const rename = input("room-rename-input");
    const modeSel = select("room-mode");
    fillMemberSelect("room-designated", t("roomDesignatedNone"), true);
    const designated = select("room-designated");
    if (syncedFor !== entryKey(entry)) {
      syncedFor = entryKey(entry);
      syncedTitle = entry.title;
      syncedMode = entry.mode;
      syncedDesignated = info?.designated ?? "";
      rename.value = syncedTitle;
      modeSel.value = syncedMode;
      designated.value = syncedDesignated;
    } else {
      if (rename.value === syncedTitle && entry.title !== syncedTitle) {
        rename.value = entry.title;
        syncedTitle = entry.title;
      }
      if (modeSel.value === syncedMode && entry.mode !== syncedMode) {
        modeSel.value = entry.mode;
        syncedMode = entry.mode;
      }
      const wantDesignated = info?.designated ?? "";
      if (designated.value === syncedDesignated && wantDesignated !== syncedDesignated &&
          [...designated.options].some((o) => o.value === wantDesignated)) {
        designated.value = wantDesignated;
        syncedDesignated = wantDesignated;
      }
    }
    ($("room-leave-btn") as HTMLButtonElement).disabled = role() === "owner";
    $("room-leave-note").classList.toggle("hidden", role() !== "owner");
    $("room-close-btn").classList.toggle("hidden", isClosed());
    $("room-reopen-btn").classList.toggle("hidden", !isClosed());
    renderComposer();
  }

  /** Why the composer is locked, in plain words, per channel:
   *  can_post locks the room, can_dm (mine or the peer's) locks
   *  the DM, observer/closed lock everything. "" = can send. */
  function composerBlockNote(): string {
    const entry = active();
    if (!entry) return "";
    const ch = channelOf(entry);
    if (isClosed()) return t("roomClosedNote");
    if (role() === "observer") return t("roomObserverNote");
    if (ch.kind === "dm") {
      const peer = members.find((m) => m.name === ch.peer);
      if (!peer || peer.revoked) {
        return t("roomDmPeerRevoked", { name: ch.peer });
      }
      if (dmPeerIsObserver(peer)) {
        return t("roomDmPeerObserver", { name: ch.peer });
      }
      if (!myCan("canDm")) return t("roomDmMineNoDm");
      if (!memberCan(peer, "canDm")) {
        return t("roomDmPeerNoDm", { name: ch.peer });
      }
      return "";
    }
    return myCan("canPost") ? "" : t("roomNoPostNote");
  }
  function renderComposer() {
    const entry = active();
    const observer = role() === "observer";
    const ch = channelOf(entry);
    const dm = ch.kind === "dm";
    const blockNote = composerBlockNote();
    const blocked = !entry || !!blockNote;
    // can_media without can_post: files still send, only the
    // caption (a post) is locked — never block the paperclip
    // for a missing caption permission.
    const mediaOnly = !!entry && mediaOnlyComposer({
      closed: isClosed(), myRole: role(), channelKind: ch.kind,
      canPost: myCan("canPost"), canMedia: myCan("canMedia"),
    });
    const captionNote = mediaOnly ? t("roomMediaCaptionNoPost") : "";
    // Attachments: room-only, and only with can_media. The note
    // shows even while text still works, so a greyed paperclip
    // never reads as a dead button.
    const attachNote = !entry || isClosed() || observer ? ""
      : dm ? t("roomDmAttachBlocked")
      : !myCan("canMedia") ? t("roomNoMediaNote") : "";
    const chip = $("room-quote-chip");
    chip.classList.toggle("hidden", !replyTo);
    if (replyTo) {
      $("room-quote-text").textContent = t("roomReplyingTo",
        { name: replyTo.from, excerpt: replyTo.excerpt });
    }
    document.querySelectorAll<HTMLButtonElement>("[data-scenario]")
      .forEach((b) => { b.disabled = blocked || dm; });
    const field = $("room-input") as HTMLTextAreaElement;
    field.disabled = blocked;
    field.title = captionNote;
    field.placeholder = dm
      ? t("roomDmPlaceholder", { name: ch.peer })
      : t("roomInputPlaceholder");
    const send = $("room-send") as HTMLButtonElement;
    // Media-only: Send wakes up once a file is attached (there
    // is no text to send without can_post).
    send.disabled = mediaUploading || !entry ||
      (blocked && !(mediaOnly && attachments.length > 0));
    send.textContent = dm
      ? t("roomDmSend", { name: ch.peer }) : t("roomSend");
    const attach = $("room-attach") as HTMLButtonElement;
    attach.disabled = !entry || mediaUploading || dm ||
      isClosed() || observer || !myCan("canMedia");
    // One-line composer: paperclip only, words in title/aria.
    // data-i18n removed so the static pass cannot restore the
    // long label over the compact one.
    attach.removeAttribute("data-i18n");
    attach.textContent = "📎";
    attach.setAttribute("aria-label", t("roomAttach"));
    attach.title = attachNote || t("roomAttach");
    ($("room-attach-remove") as HTMLButtonElement).disabled = mediaUploading || !attachments.length;
    const note = $("room-composer-note");
    const shown = captionNote || blockNote || attachNote;
    note.classList.toggle("hidden", !shown);
    note.textContent = shown;
    const taskBlocked = !entry || isClosed() || !myCan("canTasks");
    input("room-task-input").disabled = taskBlocked;
    select("room-task-assignee").disabled = taskBlocked;
    ($("room-task-add") as HTMLButtonElement).disabled = taskBlocked;
    const taskNote = document.getElementById("room-task-note");
    if (taskNote) {
      const taskShown = entry && !isClosed() && observer
        ? t("roomObserverNote")
        : entry && !isClosed() && !myCan("canTasks")
          ? t("roomNoTasksNote") : "";
      taskNote.classList.toggle("hidden", !taskShown);
      taskNote.textContent = taskShown;
    }
    renderChannelBar();
    renderComposerTarget();
  }

  function renderMembers() {
    const entry = active();
    // Minute bucket in the sig so an offline member's relative
    // "last seen" keeps ticking while the room is polled.
    const advOpen = (document.getElementById("room-advanced") as HTMLDetailsElement | null)?.open ?? false;
    const sig = JSON.stringify([members, entry ? entry.name : "", role(),
      channelOf(entry), getUiLanguage(),
      entry ? [...(dmUnread.get(entryKey(entry)) ?? [])].sort() : [],
      entry ? Object.keys(entry.links).sort() : [], advOpen,
      entry ? seatedAccounts(entry).map((a) => [a.id, a.sleeping]) : [],
      [...memberRemoving].sort(),
      Math.floor(Date.now() / 60000)]);
    if (sig === membersSig) return;
    membersSig = sig;
    const box = $("room-member-list");
    // Seated bridge accounts are ready by construction (the app
    // itself answers); server presence lags up to a heartbeat.
    const seatedByName = new Map(entry
      ? seatedAccounts(entry).map((a) => [bridgeNameFor(entry, a.name, a.id), a]) : []);
    const presenceOf = (m: MemberInfo): MemberPresence => {
      if (entry && m.name === entry.name) return "ready";
      return memberPresence(m);
    };
    renderHeadSummary(presenceOf);
    if (entry && members.length) {
      const count = members.filter((m) => !m.revoked).length;
      if (memberCounts[entryKey(entry)] !== count) {
        memberCounts[entryKey(entry)] = count;
        persistMemberCounts();
        roomListSig = "";
        renderRoomList();
      }
    }
    fillMemberSelect("room-task-assignee", t("roomTaskAssigneeNone"), false);
    fillMemberSelect("room-designated", t("roomDesignatedNone"), true);
    if (!entry || !members.length) {
      box.innerHTML = `<p class="note room-empty-note">${esc(t("roomNoMembers"))}</p>`;
      return;
    }
    const ownerControls = role() === "owner";
    box.innerHTML = members.map((m) => {
      const hasLink = !!ownValue(entry.links, m.name);
      const seated = seatedByName.get(m.name);
      const label = m.revoked ? t("roomRevoked")
        : seated ? `${roleLabel(m.role)} · ${memberPresenceLabel(m)}`
        : m.name === entry.name ? `${roleLabel(m.role)} · ${t("roomYouHere")}`
        : `${roleLabel(m.role)} · ${memberPresenceLabel(m)}`;
      // Rename + role flip are everyday owner controls and stay
      // visible; only link handling (copy/rotate/remove/invite
      // file) is advanced-only, per the invite-in-Advanced rule.
      // Burying rename behind the closed Advanced disclosure read
      // as "no rename button" in the field.
      const actions: string[] = [];
      const removing = memberRemoving.has(m.name);
      const dis = removing ? " disabled" : "";
      // DM is for everyone (not just the owner): anyone may open
      // a private channel with a live member other than themself.
      // Permission limits surface in the DM composer, not by
      // hiding the door — except an observer peer: the server
      // rejects DMs to observers, so the button itself is gated
      // with the reason, not a send that 400s.
      if (!m.revoked && m.name !== entry.name) {
        const ch = channelOf(entry);
        const on = ch.kind === "dm" && ch.peer === m.name;
        const unreadDm = dmUnread.get(entryKey(entry))?.has(m.name);
        const peerObserver = dmPeerIsObserver(m);
        const dmDis = dis || (peerObserver ? " disabled" : "");
        const dmTitle = peerObserver
          ? ` title="${esc(t("roomDmPeerObserver", { name: m.name }))}"` : "";
        actions.push(`<button class="mini-btn" type="button" data-member-action="dm" data-member="${esc(m.name)}" aria-pressed="${on}"${dmDis}${dmTitle}>${esc(t("roomDmBtn"))}${unreadDm ? " •" : ""}</button>`);
      }
      // Role & permissions: strictly the owner, never on the
      // owner's own row, never on a revoked member.
      if (!m.revoked && role() === "owner" &&
          m.role !== "owner" && m.name !== entry.name) {
        actions.push(`<button class="mini-btn" type="button" data-member-action="permissions" data-member="${esc(m.name)}"${dis}>${esc(t("roomPermBtn"))}</button>`);
      }
      if (!m.revoked && (ownerControls || m.name === entry.name)) {
        actions.push(`<button class="mini-btn" type="button" data-member-action="rename" data-member="${esc(m.name)}"${dis}>${esc(t("roomRenameMember"))}</button>`);
      }
      // Commander office: owner appoints/replaces/clears. Only an
      // active agent who may post can hold it (server enforces;
      // the button simply never offers an ineligible member).
      if (!m.revoked && ownerControls && m.role === "agent" &&
          m.name !== entry.name &&
          (m.isCommander || memberCan(m, "canPost"))) {
        actions.push(`<button class="mini-btn" type="button" data-member-action="commander" data-member="${esc(m.name)}"${dis}>${esc(t(m.isCommander ? "roomCommanderRemove" : "roomCommanderMake"))}</button>`);
      }
      const flip = nextMemberRole(m.role);
      if (!m.revoked && ownerControls && flip && m.name !== entry.name) {
        actions.push(`<button class="mini-btn" type="button" data-member-action="role" data-member="${esc(m.name)}"${dis}>${esc(t(flip === "observer" ? "roomMakeObserver" : "roomMakeAgent"))}</button>`);
      }
      if (advOpen && hasLink && !m.revoked) {
        actions.push(`<button class="mini-btn" type="button" data-member-action="copy" data-member="${esc(m.name)}"${dis}>${esc(t("roomCopyLink"))}</button>`);
        actions.push(`<button class="mini-btn" type="button" data-member-action="invite-txt" data-member="${esc(m.name)}"${dis}>${esc(t("roomInviteDownloadTxt"))}</button>`);
        actions.push(`<button class="mini-btn" type="button" data-member-action="invite-env" data-member="${esc(m.name)}"${dis}>${esc(t("roomInviteDownloadEnv"))}</button>`);
      }
      if (advOpen && !m.revoked && (ownerControls || m.name === entry.name)) {
        actions.push(`<button class="mini-btn" type="button" data-member-action="rotate" data-member="${esc(m.name)}"${dis}>${esc(t("roomRotate"))}</button>`);
        if (ownerControls && m.name !== entry.name) {
          actions.push(`<button class="mini-btn danger" type="button" data-member-action="remove" data-member="${esc(m.name)}"${dis}>${esc(t(removing ? "roomWorking" : "roomRemoveMember"))}</button>`);
        }
      }
      const limited = m.revoked || m.role === "observer" ? [] : [
        memberCan(m, "canPost") ? "" : t("roomPermNoPost"),
        memberCan(m, "canDm") ? "" : t("roomPermNoDm"),
        memberCan(m, "canTasks") ? "" : t("roomPermNoTasks"),
        memberCan(m, "canMedia") ? "" : t("roomPermNoMedia"),
      ].filter(Boolean);
      return `<div class="room-member-row${m.revoked ? " revoked" : ""}">` +
        `<span class="room-member-main"><span aria-hidden="true">${memberPresenceMark(presenceOf(m))}</span> ` +
        `<strong>${esc(m.name)}</strong>${m.name === entry.name ? ` <span class="room-badge">${esc(t("roomYouBadge"))}</span>` : ""}` +
        `${m.isCommander && !m.revoked ? ` <span class="room-badge room-commander-badge">${esc(t("roomCommanderBadge"))}</span>` : ""}` +
        `${m.workRole ? ` <span class="room-work-role">${esc(m.workRole)}</span>` : ""}` +
        `<span class="room-member-meta">${esc(label)}` +
        `${advOpen && !hasLink && !m.revoked ? ` · ${esc(t("roomNoLinkStored"))}` : ""}</span>` +
        `${limited.length ? `<span class="room-member-meta room-perm-summary">${esc(limited.join(" · "))}</span>` : ""}</span>` +
        (actions.length ? `<span class="room-member-actions">${actions.join("")}</span>` : "") +
        `</div>`;
    }).join("");
  }

  function renderTasks() {
    const entry = active();
    const blocked = !entry || isClosed() || !myCan("canTasks");
    const sig = JSON.stringify([tasks, blocked]);
    if (sig === tasksSig) return;
    tasksSig = sig;
    const box = $("room-tasks");
    if (!entry || !tasks.length) {
      box.innerHTML = `<p class="note room-empty-note">${esc(t("roomTaskEmpty"))}</p>`;
      return;
    }
    box.innerHTML = tasks.map((x) =>
      `<div class="room-task">` +
      `<span class="room-task-title${x.status === "done" ? " done" : ""}">${x.status === "done" ? "✓" : "○"} ${esc(x.title)}` +
      `${x.assignee ? ` <small>· ${esc(x.assignee)}</small>` : ""}</span>` +
      `<select class="room-task-status" data-task-status="${x.id}" ${blocked ? "disabled" : ""} aria-label="${esc(t("roomTasks"))}">` +
      TASK_STATUSES.map((s) => `<option value="${s}"${s === x.status ? " selected" : ""}>${esc(t(`roomTaskStatus${s[0].toUpperCase()}${s.slice(1)}`))}</option>`).join("") +
      `</select>` +
      `<button class="mini-btn" type="button" data-task-edit="${x.id}" ${blocked ? "disabled" : ""}>${esc(t("roomTaskEdit"))}</button>` +
      `<button class="mini-btn danger" type="button" data-task-delete="${x.id}" ${blocked ? "disabled" : ""}>${esc(t("roomTaskDelete"))}</button>` +
      `</div>`).join("");
  }

  function renderChatHead() {
    const entry = active();
    const ch = channelOf(entry);
    $("room-chat-title-text").textContent = entry
      ? `${t("roomStepChat")} — ${displayTitle(entry)}` +
        (ch.kind === "dm" ? ` · ${t("roomChannelDm", { name: ch.peer })}` : "")
      : t("roomStepChat");
    renderStatusStrip();
  }

  function renderAll() {
    renderSideToggle();
    renderConn();
    renderNotifyControls();
    renderRoomList();
    renderCurrent();
    renderMembers();
    renderTasks();
    renderChatHead();
    renderBridge();
  }

  function resetRoomView() {
    closeMention();
    replyTo = null;
    channelCache = [];
    closeMediaPopup();
    renderedIds.clear();
    unseenCount = 0;
    document.getElementById("room-new-msg")?.classList.add("hidden");
    clearMediaCache();
    clearAttachments();
    members = []; tasks = []; info = null;
    membersSig = ""; tasksSig = ""; roomListSig = "";
    lastMessageId = 0; lastHeartbeat = 0; lastInfoTry = 0; lastTaskTry = 0;
    clearInvite();
    const adv = document.getElementById("room-advanced") as HTMLDetailsElement | null;
    if (adv) adv.open = false;
    const entry = active();
    const ch = channelOf(entry);
    $("room-messages").innerHTML =
      `<p class="note room-empty">${esc(t(!entry ? "roomChatNoRoom"
        : ch.kind === "dm" ? "roomDmEmpty" : "roomEmptyChat",
        ch.kind === "dm" ? { name: ch.peer } : undefined))}</p>`;
    $("room-members").textContent = "";
    ($("room-input") as HTMLTextAreaElement).value = entry
      ? drafts.get(draftKey(entry, ch)) ?? "" : "";
    fitComposer();
    renderChannelBar();
  }

  // ---- Supabase setup (Save + test, unchanged contract) ----------
  function fillSupabaseFields() {
    input("room-url").value = store.url;
    input("room-anon").value = store.anon;
    input("room-new-name").value = store.lastName;
  }
  fillSupabaseFields();
  ($("room-setup") as HTMLDetailsElement).open = !(store.url && store.anon);
  saveStatus(store.url && store.anon ? t("roomSaved") : t("roomNotSet"));

  // Typing in step 1 is NOT saved until Save — say so plainly.
  for (const id of ["room-url", "room-anon"]) {
    input(id).addEventListener("input", () => {
      const dirty = input("room-url").value.trim() !== store.url || input("room-anon").value.trim() !== store.anon;
      saveStatus(dirty ? t("roomUnsaved") : store.url ? t("roomSaved") : t("roomNotSet"));
    });
  }

  /** Validate step-1 fields; returns an error string or null. */
  function readSupabase(persistAfter: boolean): string | null {
    const url = normalizeSupabaseUrl(input("room-url").value);
    const anon = input("room-anon").value.trim();
    if (!url) return t("roomBadUrl");
    if (isSecretKey(anon)) return t("roomSecretKey");
    if (anon.length < 20) return t("roomBadKey");
    store.url = url; store.anon = anon;
    input("room-url").value = url;
    if (persistAfter) persist();
    return null;
  }

  async function testConnection(): Promise<boolean> {
    const err = readSupabase(true);
    if (err) { saveStatus(err); connState = "bad"; renderConn(); return false; }
    saveStatus(t("roomTesting"));
    try {
      // Dummy auth: a live schema answers "invalid room, name, or
      // token". The message — not the HTTP status — proves the key
      // and schema are live. 404 = schema not run at all.
      await rpc(store, "roomchat_presence", { p_room: "roomchat-connection-test", p_name: "test", p_token: "test" });
      connState = "ok"; saveStatus(t("roomConnected"));
    } catch (e) {
      if (e instanceof RpcError && e.detail.includes("invalid room, name, or token")) {
        connState = "ok"; saveStatus(t("roomConnected"));
      } else if (e instanceof RpcError && (e.status === 400 || e.status === 403)) {
        connState = "ok"; saveStatus(t("roomConnected"));
      } else if (e instanceof RpcError && e.status === 404) {
        connState = "bad"; saveStatus(t("roomSchemaMissing"));
      } else if (e instanceof RpcError && e.status === 401) {
        connState = "bad"; saveStatus(t("roomKeyWrong", { code: e.status }));
      } else {
        connState = "bad"; saveStatus(friendly(e));
      }
    }
    renderConn();
    return connState === "ok";
  }

  $("room-save").addEventListener("click", async () => {
    const err = readSupabase(true);
    if (err) { saveStatus(err); connState = "bad"; renderConn(); return; }
    connState = "saved"; renderConn();
    saveStatus(t("roomSaved"));
    toast(t("roomSaved"));
    // Step 1 is done once it connects: fold it away so the rooms
    // are what the eye lands on. The summary reopens it any time.
    if (await testConnection()) ($("room-setup") as HTMLDetailsElement).open = false;
    void poll(true);
    void backgroundPollRooms();
  });
  $("room-test").addEventListener("click", () => { void testConnection(); });
  // Setup wizard: every step is one click from here — the user
  // never has to find supabase.com, the SQL Editor, or the
  // schema file on their own.
  const openSetupUrl = (url: string) => {
    void invoke("open_external", { url }).catch((e) => {
      saveStatus(friendly(e));
    });
  };
  document.getElementById("room-wiz-supabase")
    ?.addEventListener("click", () => {
      openSetupUrl("https://supabase.com/dashboard");
    });
  document.getElementById("room-wiz-sql")
    ?.addEventListener("click", () => {
      const typed = input("room-url").value.trim();
      const url = typed ? normalizeSupabaseUrl(typed) || "" : store.url;
      const ref = url.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co$/i)?.[1];
      if (!ref) {
        saveStatus(t("roomWizNeedUrl"));
        input("room-url").focus();
        return;
      }
      openSetupUrl(
        `https://supabase.com/dashboard/project/${ref}/sql/new`);
    });
  document.getElementById("room-wiz-copy-schema")
    ?.addEventListener("click", async () => {
      try {
        const mod = await import(
          "../roomchat/supabase/schema.sql?raw");
        const copied = await copyTextToClipboard(mod.default);
        saveStatus(t(copied ? "roomWizSchemaCopied" : "roomCopyFailed"));
        if (copied) toast(t("roomWizSchemaCopied"));
      } catch (e) {
        saveStatus(friendly(e));
      }
    });
  $("room-show-key").addEventListener("click", () => {
    const field = input("room-anon");
    const show = field.type === "password";
    field.type = show ? "text" : "password";
    $("room-show-key").textContent = t(show ? "roomHide" : "roomShow");
  });

  // ---- create / join ----------------------------------------------
  /** Create + open a room. Shared by the side form and the
   *  create-room modal; throws a plain-language message the
   *  caller shows where the user clicked. */
  async function createRoomFromForm(
    titleRaw: string, nameRaw: string, mode: string,
  ): Promise<RoomEntry> {
    const err = readSupabase(true);
    if (err) {
      saveStatus(err);
      ($("room-setup") as HTMLDetailsElement).open = true;
      throw new Error(err);
    }
    const title = titleRaw.trim().slice(0, 200);
    const name = nameRaw.trim();
    if (!name) throw new Error(t("roomNameRequired"));
    if (!NAME_RE.test(name)) throw new Error(t("roomBadName"));
    const slug = "room-" + rand(4);
    let data: { token: string; title?: string; mode?: string };
    try {
      data = await rpc(store, "roomchat_create_room",
        { p_slug: slug, p_title: title, p_mode: mode, p_owner_name: name }) as
        { token: string; title?: string; mode?: string };
    } catch (e) { throw new Error(friendly(e)); }
    const entry: RoomEntry = {
      room: slug, token: data.token, name,
      title: data.title ?? title, mode: data.mode ?? mode,
      role: "owner", closed: false, links: {},
    };
    setOwn(entry.links, name, inviteLink(entry, name, data.token));
    store.rooms.push(entry);
    store.active = entryKey(entry);
    store.lastName = name;
    // New room: baseline at 0 so the first agent message can
    // notify instead of being absorbed by first-sight history.
    if (seedRoomNotifyBaseline(notifyStore, entryKey(entry), 0)) {
      persistNotify();
    }
    const saved = persist();
    if (!saved) {
      // The owner token exists only here: show the link and say
      // plainly that it did not persist, never claim a saved room.
      showInvite(name, ownValue(entry.links, name) || "");
      announce(storageFailNote());
    }
    input("room-new-title").value = "";
    resetRoomView();
    connState = "ok";
    renderAll();
    status(t("roomCreated", { title: displayTitle(entry) }));
    void poll(true);
    return entry;
  }
  $("room-create").addEventListener("click", async () => {
    busy("room-create", true, t("roomCreating"));
    try {
      await createRoomFromForm(input("room-new-title").value,
        input("room-new-name").value, select("room-new-mode").value);
    } catch (e) {
      status(e instanceof Error ? e.message : friendly(e));
      input("room-new-name").focus();
    } finally { busy("room-create", false, t("roomCreate")); }
  });

  $("room-join").addEventListener("click", async () => {
    const link = input("room-join-link").value.trim();
    const invite = parseInviteLink(link);
    const room = invite?.room || "";
    const token = invite?.token || "";
    const name = invite?.name || store.lastName;
    if (!invite || !room || !token || !name) {
      announce(t("roomBadInvite")); input("room-join-link").focus(); input("room-join-link").select(); return;
    }
    // Present-but-invalid url/anon already failed the parse;
    // only an absent one falls back to the saved setup.
    const url = invite.url || store.url;
    const anon = invite.anon || store.anon;
    if (isSecretKey(anon)) { announce(t("roomSecretKey")); return; }
    if (!url || !anon) { announce(t("roomNeedSupabase")); return; }
    // Snapshot so a bad link cannot leave a dead room in the list.
    const snapshot = JSON.stringify(store);
    store.url = url; store.anon = anon;
    let entry = store.rooms.find((e) => e.room === room && e.name === name);
    if (!entry) {
      entry = { room, token, name, title: "", mode: "parallel", role: "", closed: false, links: {} };
      store.rooms.push(entry);
    }
    entry.token = token;
    setOwn(entry.links, name, link);
    store.active = entryKey(entry);
    store.lastName = name;
    persist();
    fillSupabaseFields();
    resetRoomView();
    renderAll();
    busy("room-join", true, t("roomWorking"));
    try {
      const joined = await rpc(store, "roomchat_join", auth(entry)) as
        { title?: string; mode?: string; role?: string;
          last_message_id?: number };
      if (joined?.title !== undefined) entry.title = joined.title;
      if (joined?.mode) entry.mode = joined.mode;
      if (joined?.role) entry.role = joined.role;
      entry.closed = false;
      // Join baseline: history before joining never alerts, but
      // a message landing right after join must not be absorbed
      // by the first poll. Old schemas omit last_message_id;
      // then first-sight baselining still applies. Re-joining a
      // known room keeps its existing cursor/unread.
      if (seedRoomNotifyBaseline(
        notifyStore, entryKey(entry), joined?.last_message_id,
      )) {
        persistNotify();
      }
      persist();
      input("room-join-link").value = "";
      connState = "ok";
      roomListSig = "";
      renderAll();
      announce(t("roomJoined", { title: displayTitle(entry), name: entry.name }));
      void poll(true);
    } catch (e) {
      const restored = migrateRoomStore(JSON.parse(snapshot));
      store.url = restored.url; store.anon = restored.anon;
      store.rooms = restored.rooms; store.active = restored.active;
      store.lastName = restored.lastName;
      persist();
      fillSupabaseFields();
      resetRoomView();
      renderAll();
      announce(friendly(e));
    } finally { busy("room-join", false, t("roomJoin")); }
  });
  input("room-join-link").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("room-join").click(); }
  });

  // ---- current-room actions ---------------------------------------
  async function removeActiveLocally(message: string, target?: RoomEntry) {
    const entry = target ?? active();
    if (!entry) return;
    const allBridge = loadBridge();
    delete allBridge[entryKey(entry)];
    try { localStorage.setItem(LS_BRIDGE, JSON.stringify(allBridge)); }
    catch { /* stale bridge entry is pruned on next load */ }
    const wasActive = store.active === entryKey(entry);
    coalescer.drop(entryKey(entry));
    delete memberCounts[entryKey(entry)];
    persistMemberCounts();
    delete dmStore[entryKey(entry)];
    persistDmStore();
    for (const k of [...drafts.keys()]) {
      if (k.startsWith(`${entryKey(entry)}\n`)) drafts.delete(k);
    }
    if (pendingSend?.key.startsWith(`${entryKey(entry)}\n`)) {
      pendingSend = null;
    }
    store.rooms = store.rooms.filter((e) => entryKey(e) !== entryKey(entry));
    pruneRoomNotifyStore(notifyStore, store.rooms.map(entryKey));
    persistNotify();
    renderRoomBadge();
    if (wasActive) store.active = store.rooms.length ? entryKey(store.rooms[0]) : "";
    persist();
    resetRoomView();
    renderAll();
    announce(message);
    void poll(true);
  }

  $("room-rename-btn").addEventListener("click", async () => {
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    if (schemaGate()) return;
    const title = input("room-rename-input").value.trim().slice(0, 200);
    busy("room-rename-btn", true, t("roomWorking"));
    try {
      await rpc(store, "roomchat_rename_room", { ...auth(entry), p_title: title });
      entry.title = title;
      if (info) info.title = title;
      persist();
      roomListSig = "";
      renderAll();
      announce(t("roomRenamed", { title: displayTitle(entry) }));
    } catch (e) { noteActionError(e); }
    finally { busy("room-rename-btn", false, t("roomRenameBtn")); renderCurrent(); }
  });

  $("room-mode-apply").addEventListener("click", async () => {
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    const mode = select("room-mode").value;
    busy("room-mode-apply", true, t("roomWorking"));
    try {
      await rpc(store, "roomchat_set_mode", {
        ...auth(entry), p_mode: mode,
        p_designated_name: select("room-designated").value || null,
      });
      entry.mode = mode;
      persist();
      roomListSig = "";
      renderAll();
      status(t("roomModeApplied", { mode: modeLabel(mode) }));
      void poll(true);
    } catch (e) { status(friendly(e)); }
    finally { busy("room-mode-apply", false, t("roomModeApply")); renderCurrent(); }
  });

  $("room-close-btn").addEventListener("click", async () => {
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    if (schemaGate()) return;
    const yes = await askModal({
      title: t("roomConfirmCloseTitle"), body: t("roomConfirmCloseBody"),
      confirmLabel: t("roomCloseBtn"),
    });
    if (yes === null) return;
    try {
      await rpc(store, "roomchat_close_room", auth(entry));
      saveBridge(entry, { ...bridgeCfg(entry), on: false });
      entry.closed = true;
      if (info) info.closed = true;
      persist();
      roomListSig = ""; tasksSig = "";
      renderAll();
      announce(t("roomClosedDone"));
    } catch (e) { noteActionError(e); }
  });

  $("room-reopen-btn").addEventListener("click", async () => {
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    if (schemaGate()) return;
    busy("room-reopen-btn", true, t("roomWorking"));
    try {
      await rpc(store, "roomchat_reopen_room", auth(entry));
      entry.closed = false;
      if (info) info.closed = false;
      persist();
      roomListSig = ""; tasksSig = "";
      renderAll();
      announce(t("roomReopenedDone"));
      void poll(true);
    } catch (e) { noteActionError(e); }
    finally { busy("room-reopen-btn", false, t("roomReopenBtn")); renderCurrent(); }
  });

  $("room-delete-btn").addEventListener("click", async () => {
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    if (schemaGate()) return;
    const title = displayTitle(entry);
    const yes = await askModal({
      title: t("roomConfirmDeleteTitle"),
      body: t("roomConfirmDeleteBody", { title }),
      confirmLabel: t("roomDeleteBtn"), danger: true,
    });
    if (yes === null) return;
    try {
      await rpc(store, "roomchat_delete_room", auth(entry));
      await removeActiveLocally(t("roomDeletedDone", { title }), entry);
    } catch (e) { noteActionError(e); }
  });

  $("room-leave-btn").addEventListener("click", async () => {
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    if (schemaGate()) return;
    const title = displayTitle(entry);
    const yes = await askModal({
      title: t("roomConfirmLeaveTitle"),
      body: t("roomConfirmLeaveBody", { title }),
      confirmLabel: t("roomLeaveBtn"), danger: true,
    });
    if (yes === null) return;
    try {
      await rpc(store, "roomchat_leave", auth(entry));
      await removeActiveLocally(t("roomLeftDone", { title }), entry);
    } catch (e) { noteActionError(e); }
  });

  // ---- members ------------------------------------------------------
  let addMemberBusy = false;
  async function addMember() {
    if (addMemberBusy) return;
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    const name = input("room-member-name").value.trim();
    if (!name) { status(t("roomMemberNameRequired")); input("room-member-name").focus(); return; }
    if (!NAME_RE.test(name)) { status(t("roomBadName")); input("room-member-name").focus(); return; }
    // Honest duplicate error, never a silent auto-rename: the name
    // the owner typed is the name that gets the link, or nothing.
    if (members.some((m) => m.name === name && !m.revoked)) {
      clearInvite();
      status(t("roomNameTaken", { name }));
      return;
    }
    // Clear the previous member's link first: a stale link left on
    // screen after a failed invite reads as success for the wrong
    // member. Failure must show failure, not old data.
    clearInvite();
    addMemberBusy = true;
    busy("room-invite-member", true, t("roomMakingLink"));
    status(t("roomMakingLink"));
    let linkShown = false;
    let linkSaved = false;
    let linkCopied = false;
    try {
      const data = await rpc(store, "roomchat_add_member", {
        ...auth(entry), p_member_name: name,
        p_role: select("room-member-role").value,
      }) as { token: string; name?: string };
      if (!data?.token) throw new Error(t("roomBadName"));
      const link = inviteLink(entry, name, data.token);
      setOwn(entry.links, name, link);
      membersSig = "";
      // Show the one-time link first: a quota failure in persist
      // must not eat the only copy of a just-minted token.
      showInvite(name, link);
      linkShown = true;
      linkSaved = persist();
      linkCopied = await copyText(link);
      toast(t(linkCopied ? "roomCopied" : "roomCopyFailed"));
      input("room-member-name").value = "";
      status(linkSaved
        ? t(linkCopied ? "roomLinkFor" : "roomLinkForManual", { name })
        : storageFailNote());
      renderMembers();
      void poll(true);
    } catch (e) {
      // A link already shown is the only copy of the token:
      // a late failure must not clear it off the screen.
      if (!linkShown) clearInvite();
      const msg = e instanceof Error ? e.message : String(e);
      // Late failure after the link is shown: the member WAS
      // added — say what actually stands (saved/copied) instead
      // of blaming storage for every late error.
      status(linkShown
        ? (linkSaved
          ? t(linkCopied ? "roomLinkFor" : "roomLinkForManual", { name })
          : storageFailNote())
        : /already exists/i.test(msg)
        ? t("roomNameTaken", { name })
        : t("roomLinkFailed", { name, error: friendly(e) }));
    } finally {
      addMemberBusy = false;
      busy("room-invite-member", false, t("roomAddMemberBtn"));
      renderCurrent();
    }
  }
  $("room-invite-member").addEventListener("click", () => { void addMember(); });
  input("room-member-name").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); void addMember(); }
  });
  $("room-copy").addEventListener("click", async () => {
    const link = input("room-invite").value.trim();
    if (!link) { status(t("roomNeedRoom")); return; }
    const copied = await copyText(link);
    announce(t(copied ? "roomCopied" : "roomCopyFailed"));
  });

  const memberActionBusy = new Set<string>();
  $("room-member-list").addEventListener("click", async (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-member-action]");
    const entry = active();
    if (!btn || !entry) return;
    const name = btn.dataset.member ?? "";
    const action = btn.dataset.memberAction;
    // Copy + invite-file download + opening a DM channel are
    // local and work on any schema; rotate/rename/remove/
    // set-role/set-permissions are new RPCs, gated at click time.
    if (action !== "copy" && action !== "invite-txt" &&
        action !== "invite-env" && action !== "dm" &&
        schemaGate()) return;
    // One mutating action per member at a time: a double-clicked
    // rotate minted two tokens and the link shown/copied first
    // was already dead; rename-vs-rotate raced the same way.
    const mutating = ["permissions", "commander", "role",
      "rotate", "rename", "remove"].includes(action ?? "");
    const busyKey = `${entryKey(entry)}\n${name}`;
    if (mutating) {
      if (memberActionBusy.has(busyKey)) return;
      memberActionBusy.add(busyKey);
      btn.disabled = true;
    }
    try {
      if (action === "dm") {
        // Button is disabled for observer peers; guard anyway so
        // a stale row can never open a DM the server will reject.
        if (dmPeerIsObserver(members.find((m) => m.name === name))) {
          announce(t("roomDmPeerObserver", { name }));
          return;
        }
        setChannel(name);
        status(t("roomChannelDm", { name }));
      } else if (action === "permissions") {
        const member = members.find((m) => m.name === name);
        if (!member) return;
        const values = await askPermissions(member);
        if (!values || active() !== entry) return;
        await rpc(store, "roomchat_set_permissions",
          permissionArgs(entry, name, values, {
            workRole: member.workRole,
            canPost: member.canPost ?? true,
            canDm: member.canDm ?? true,
            canTasks: member.canTasks ?? true,
            canMedia: member.canMedia ?? true,
          }));
        members = members.map((m) => m.name === name
          ? { ...m, workRole: values.workRole,
              canPost: values.canPost, canDm: values.canDm,
              canTasks: values.canTasks, canMedia: values.canMedia,
              isCommander: values.canPost ? m.isCommander : false }
          : m);
        if (!values.canPost && info?.commander === name) {
          info.commander = null;
        }
        membersSig = "";
        renderAll();
        announce(t("roomPermSaved", { name }));
        void poll(true);
      } else
      if (action === "invite-txt" || action === "invite-env") {
        const link = ownValue(entry.links, name);
        if (!link) { status(t("roomNoLinkStored")); return; }
        downloadInvite(name, link, action === "invite-txt" ? "txt" : "env");
      } else if (action === "commander") {
        const member = members.find((m) => m.name === name);
        if (!member) return;
        // Previous schema has room_info but no commander field:
        // explain the re-Run at click time, never confirm-then-404.
        if (info && !("commander" in info)) {
          announce(t("roomSchemaOutdated"));
          return;
        }
        const clearing = member.isCommander;
        const yes = await askModal({
          title: t(clearing ? "roomCommanderRemoveTitle"
            : "roomCommanderConfirmTitle", { name }),
          body: t(clearing ? "roomCommanderRemoveBody"
            : "roomCommanderConfirmBody", { name }),
          confirmLabel: t(clearing ? "roomCommanderRemove"
            : "roomCommanderMake"),
        });
        if (yes === null || active() !== entry) return;
        const data = await rpc(store, "roomchat_set_commander", {
          ...auth(entry),
          p_member_name: clearing ? null : name,
        }) as { commander?: string | null };
        const now = typeof data?.commander === "string"
          ? data.commander : null;
        members = members.map((m) =>
          ({ ...m, isCommander: m.name === now }));
        if (info) info.commander = now;
        membersSig = "";
        renderAll();
        announce(now
          ? t("roomCommanderSet", { name: now })
          : t("roomCommanderCleared", { name }));
        void poll(true);
      } else if (action === "role") {
        const member = members.find((m) => m.name === name);
        const target = member ? nextMemberRole(member.role) : null;
        if (!target) return;
        const yes = await askModal({
          title: t("roomConfirmRoleTitle",
            { name, role: roleLabel(target) }),
          body: t(target === "observer"
            ? "roomConfirmRoleBodyObserver" : "roomConfirmRoleBodyAgent",
            { name }),
          confirmLabel: t(target === "observer"
            ? "roomMakeObserver" : "roomMakeAgent"),
        });
        if (yes === null) return;
        await rpc(store, "roomchat_set_role",
          { ...auth(entry), p_member_name: name, p_role: target });
        members = members.map((m) =>
          m.name === name ? { ...m, role: target,
            isCommander: target === "observer" ? false
              : m.isCommander } : m);
        if (target === "observer" && info?.commander === name) {
          info.commander = null;
        }
        membersSig = "";
        renderAll();
        announce(t("roomRoleChanged",
          { name, role: roleLabel(target) }));
        void poll(true);
      } else if (action === "copy") {
        const link = ownValue(entry.links, name);
        if (!link) { status(t("roomNoLinkStored")); return; }
        showInvite(name, link);
        const copied = await copyText(link);
        toast(t(copied ? "roomCopied" : "roomCopyFailed"));
        status(t(copied ? "roomLinkFor" : "roomLinkForManual", { name }));
      } else if (action === "rotate") {
        const yes = await askModal({
          title: t("roomConfirmRotateTitle", { name }),
          body: t("roomConfirmRotateBody", { name }),
          confirmLabel: t("roomRotate"), danger: true,
        });
        if (yes === null) return;
        const data = await rpc(store, "roomchat_rotate_token",
          { ...auth(entry), p_member_name: name }) as
          { token?: string; new_token?: string } | string;
        const token = typeof data === "string" ? data : data?.token || data?.new_token || "";
        if (!token) throw new Error(t("roomLinkFailed", { name, error: "no token returned" }));
        const link = inviteLink(entry, name, token);
        setOwn(entry.links, name, link);
        if (name === entry.name) entry.token = token;
        // Old token is already dead server-side: show the new
        // link before persist can fail on quota.
        showInvite(name, link);
        const saved = persist();
        const copied = await copyText(link);
        toast(t(copied ? "roomCopied" : "roomCopyFailed"));
        status(saved
          ? t(copied ? "roomRotateDone" : "roomRotateDoneManual",
            { name })
          : storageFailNote());
      } else if (action === "rename") {
        const typed = await askModal({
          title: t("roomRenameMemberTitle", { name }),
          body: t("roomBadName"),
          confirmLabel: t("roomRenameMember"),
          inputLabel: t("roomNewNameLabel"), inputValue: name, inputMax: 64,
        });
        if (typed === null) return;
        const newName = typed.trim();
        if (!NAME_RE.test(newName)) { status(t("roomBadName")); return; }
        if (newName === name) return;
        if (members.some((m) => m.name === newName && !m.revoked)) {
          status(t("roomNameTaken", { name: newName }));
          return;
        }
        // Capture the OLD identity before entry.name changes:
        // every `name === entry.name` check after the assignment
        // is false, which is how self-rename used to strand the
        // active room, the open DM, drafts and the unread dot
        // under the old key.
        const selfName = entry.name;
        const isSelf = name === selfName;
        const oldKey = entryKey(entry);
        await rpc(store, "roomchat_rename_member",
          { ...auth(entry), p_member_name: name, p_new_name: newName });
        const oldLink = ownValue(entry.links, name);
        if (oldLink) {
          setOwn(entry.links, newName, relinkName(oldLink, newName));
          delete entry.links[name];
        }
        const bcfg = bridgeCfg(entry);
        const renamed = Object.fromEntries(Object.entries(bcfg.memberNames)
          .map(([id, n]) => [id, n === name ? newName : n]));
        // DM channel + drafts + unread dot follow the rename
        // (self or peer), or the open DM points at a member who
        // no longer exists and the badge/dot vanish.
        applyMemberRenameToDmState(
          { dmStore, drafts, dmUnread },
          { room: entry.room, selfName, oldName: name, newName });
        persistDmStore();
        // Cached history follows too: the strict me<->peer DM
        // filter would otherwise hide every pre-rename DM row
        // on the next channel switch.
        channelCache = remapRenamedMessages(channelCache, name, newName);
        const recent = recentByRoom.get(oldKey);
        if (recent) {
          recentByRoom.delete(oldKey);
          recentByRoom.set(
            `${entry.room}\n${isSelf ? newName : selfName}`,
            remapRenamedMessages(recent, name, newName));
        }
        if (replyTo?.from === name) replyTo = { ...replyTo, from: newName };
        if (info?.turn === name) info.turn = newName;
        if (info?.designated === name) info.designated = newName;
        if (info?.commander === name) info.commander = newName;
        if (isSelf) {
          // Migrate the bridge config to the new entry key, or
          // seated accounts/cursor vanish after self-rename. The
          // notify cursor/unread/mute migrate the same way, or the
          // room would re-baseline (and lose its mute) on rename.
          const allBridge = loadBridge();
          delete allBridge[oldKey];
          entry.name = newName;
          allBridge[entryKey(entry)] = { ...bcfg, memberNames: renamed };
          try { localStorage.setItem(LS_BRIDGE, JSON.stringify(allBridge)); }
    catch { /* stale bridge entry is pruned on next load */ }
          migrateRoomNotifyKey(notifyStore, oldKey, entryKey(entry));
          if (pendingUnread?.key === oldKey) {
            pendingUnread.key = entryKey(entry);
          }
          persistNotify();
          if (store.active === oldKey) store.active = entryKey(entry);
          store.lastName = newName;
        } else {
          saveBridge(entry, { ...bcfg, memberNames: renamed });
          const notifyState = notifyStore.rooms[oldKey];
          if (notifyState) {
            remapRenamedPeerInNotifyState(notifyState, name, newName);
            persistNotify();
          }
          if (pendingUnread?.key === oldKey &&
              pendingUnread.channelKey === `dm:${name}`) {
            pendingUnread.channelKey = `dm:${newName}`;
          }
        }
        bridgeSig = "";
        members = members.map((m) => (m.name === name ? { ...m, name: newName } : m));
        persist();
        membersSig = ""; roomListSig = "";
        renderAll();
        status(t("roomMemberRenamed", { old: name, name: newName }));
        void poll(true);
      } else if (action === "remove") {
        const yes = await askModal({
          title: t("roomConfirmRemoveTitle", { name }),
          body: t("roomConfirmRemoveBody", { name }),
          confirmLabel: t("roomRemoveMember"), danger: true,
        });
        if (yes === null) return;
        // Immediate feedback on the clicked button: the RPC can
        // take seconds and the status line sits far above.
        btn.disabled = true;
        btn.textContent = t("roomWorking");
        memberRemoving.add(name);
        try {
          await rpc(store, "roomchat_remove_member",
            { ...auth(entry), p_member_name: name });
        } finally {
          memberRemoving.delete(name);
          membersSig = "";
        }
        delete entry.links[name];
        if (info?.commander === name) info.commander = null;
        members = members.filter((m) => m.name !== name);
        persist();
        membersSig = "";
        renderAll();
        announce(t("roomMemberRemoved", { name }));
        void poll(true);
      }
    } catch (e) {
      btn.disabled = false;
      membersSig = "";
      renderMembers();
      const msg = e instanceof Error ? e.message : String(e);
      if (/already exists/i.test(msg)) {
        announce(t("roomNameTaken", { name: input("room-modal-input").value.trim() || name }));
      } else {
        noteActionError(e);
      }
    } finally {
      if (mutating) {
        memberActionBusy.delete(busyKey);
        if (btn.isConnected) btn.disabled = false;
      }
    }
  });

  // ---- task board ---------------------------------------------------
  let addTaskBusy = false;
  async function addTask() {
    if (addTaskBusy) return;
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    if (!myCan("canTasks")) { announce(t("roomNoTasksNote")); return; }
    const title = input("room-task-input").value.trim();
    if (!title) { status(t("roomTaskTitleRequired")); input("room-task-input").focus(); return; }
    addTaskBusy = true;
    busy("room-task-add", true, t("roomWorking"));
    try {
      await rpc(store, "roomchat_task_create", {
        ...auth(entry), p_title: title, p_detail: "",
        p_assignee_name: select("room-task-assignee").value || null,
      });
      input("room-task-input").value = "";
      status(t("roomTaskSaved"));
      void poll(true);
    } catch (e) { status(friendly(e)); }
    finally {
      addTaskBusy = false;
      busy("room-task-add", false, t("roomTaskAdd"));
      renderComposer();
    }
  }
  $("room-task-add").addEventListener("click", () => { void addTask(); });
  input("room-task-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); void addTask(); }
  });

  // Per-task sequence + queue: rapid status flips must land in
  // the order chosen. The sequence alone only guarded the
  // announce; the RPCs themselves raced, so a slow earlier flip
  // could reach the server after a later one and become the
  // final status. The queue serialises the RPCs per task.
  const taskSeq = new Map<number, number>();
  const taskQueue = new KeyedQueue();
  const taskActionBusy = new Set<number>();
  $("room-tasks").addEventListener("change", async (ev) => {
    const sel = (ev.target as HTMLElement).closest<HTMLSelectElement>("[data-task-status]");
    const entry = active();
    if (!sel || !entry) return;
    const taskId = Number(sel.dataset.taskStatus);
    const seq = (taskSeq.get(taskId) ?? 0) + 1;
    taskSeq.set(taskId, seq);
    const chosen = sel.value;
    try {
      await taskQueue.run(`${entryKey(entry)}:${taskId}`, () =>
        rpc(store, "roomchat_task_update", {
          ...auth(entry), p_task_id: taskId,
          p_status: chosen, p_assignee_name: null,
        }));
      if (taskSeq.get(taskId) !== seq) return; // superseded flip
      const local = tasks.find((x) => x.id === taskId);
      if (local) local.status = chosen;
      status(t("roomTaskSaved"));
      void poll(true);
    } catch (e) {
      if (taskSeq.get(taskId) !== seq) return;
      status(friendly(e));
      tasksSig = "";
      renderTasks();
    }
  });

  $("room-tasks").addEventListener("click", async (ev) => {
    const entry = active();
    if (!entry) return;
    const editBtn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-task-edit]");
    const delBtn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-task-delete]");
    if ((editBtn || delBtn) && schemaGate()) return;
    const guardTaskId = Number(
      editBtn?.dataset.taskEdit ?? delBtn?.dataset.taskDelete);
    if ((editBtn || delBtn) && Number.isFinite(guardTaskId)) {
      if (taskActionBusy.has(guardTaskId)) return;
      taskActionBusy.add(guardTaskId);
    }
    try {
      if (editBtn) {
        const task = tasks.find((x) => x.id === Number(editBtn.dataset.taskEdit));
        if (!task) return;
        const typed = await askModal({
          title: t("roomEditTaskTitle"), body: "",
          confirmLabel: t("roomSave"),
          inputLabel: t("roomTaskTitleLabel"), inputValue: task.title, inputMax: 300,
        });
        if (typed === null) return;
        const title = typed.trim();
        if (!title) { status(t("roomTaskTitleRequired")); return; }
        if (title === task.title) return;
        await taskQueue.run(`${entryKey(entry)}:${task.id}`, () =>
          rpc(store, "roomchat_task_edit", {
            ...auth(entry), p_task_id: task.id, p_title: title,
            p_detail: null, p_assignee_name: null, p_clear_assignee: false,
          }));
        status(t("roomTaskSaved"));
        void poll(true);
      } else if (delBtn) {
        const task = tasks.find((x) => x.id === Number(delBtn.dataset.taskDelete));
        if (!task) return;
        const yes = await askModal({
          title: t("roomConfirmTaskDeleteTitle"),
          body: t("roomConfirmTaskDeleteBody", { title: task.title }),
          confirmLabel: t("roomTaskDelete"), danger: true,
        });
        if (yes === null) return;
        await taskQueue.run(`${entryKey(entry)}:${task.id}`, () =>
          rpc(store, "roomchat_task_delete",
            { ...auth(entry), p_task_id: task.id }));
        tasks = tasks.filter((x) => x.id !== task.id);
        tasksSig = "";
        renderTasks();
        announce(t("roomTaskDeleted"));
        void poll(true);
      }
    } catch (e) { noteActionError(e); }
    finally {
      if ((editBtn || delBtn) && Number.isFinite(guardTaskId)) {
        taskActionBusy.delete(guardTaskId);
      }
    }
  });

  // ---- chat stream + polling -----------------------------------------
  // ---- media in the stream ---------------------------------------
  // Bytes arrive chunk by chunk after token auth and become a blob
  // URL. URLs are cached per media id for this room view and all
  // revoked when the room changes, so a long session cannot leak
  // blob memory room after room.
  interface CachedMedia {
    url: string; name: string; blob: Blob;
    /** data: preview for images (CSP img-src allows data:, not
     *  blob:); decoded text for text files (fetch(blob:) is not
     *  in connect-src either, so never fetch our own blob). */
    dataUrl: string; text: string;
  }
  const mediaCache = new Map<string, CachedMedia>();
  const mediaInflight = new Map<string, Promise<CachedMedia>>();
  let mediaGen = 0;
  // Bounded fetch concurrency + cache: a room full of media
  // cards must not open dozens of chunk streams at once or keep
  // every blob+dataUrl alive for the whole session.
  const MEDIA_FETCH_CONCURRENCY = 3;
  const MEDIA_CACHE_MAX_ENTRIES = 24;
  const MEDIA_CACHE_MAX_BYTES = 64 * 1024 * 1024;
  let mediaFetchActive = 0;
  const mediaFetchWaiters: Array<() => void> = [];
  const acquireMediaSlot = async (): Promise<void> => {
    if (mediaFetchActive < MEDIA_FETCH_CONCURRENCY) {
      mediaFetchActive += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      mediaFetchWaiters.push(resolve);
    });
    mediaFetchActive += 1;
  };
  const releaseMediaSlot = (): void => {
    mediaFetchActive = Math.max(0, mediaFetchActive - 1);
    mediaFetchWaiters.shift()?.();
  };
  const cachedMediaBytes = (c: CachedMedia): number =>
    c.blob.size + c.dataUrl.length + c.text.length;
  const trimMediaCache = (keepId: string): void => {
    let total = [...mediaCache.values()]
      .reduce((n, c) => n + cachedMediaBytes(c), 0);
    for (const [id, cached] of [...mediaCache]) {
      if (mediaCache.size <= MEDIA_CACHE_MAX_ENTRIES &&
          total <= MEDIA_CACHE_MAX_BYTES) break;
      if (id === keepId) continue;
      // Never revoke a blob URL a live player is using.
      const inUse = typeof document.querySelectorAll === "function" &&
        [...document.querySelectorAll("video,audio")]
          .some((el) => (el as HTMLMediaElement).src === cached.url);
      if (inUse) continue;
      URL.revokeObjectURL(cached.url);
      total -= cachedMediaBytes(cached);
      mediaCache.delete(id);
    }
  };

  function clearMediaCache() {
    mediaGen += 1;
    for (const cached of mediaCache.values()) URL.revokeObjectURL(cached.url);
    mediaCache.clear();
    mediaInflight.clear();
  }

  async function fetchMedia(entry: RoomEntry, media: RoomMedia): Promise<CachedMedia> {
    if (!media.id) throw new Error(t("roomMediaIncomplete"));
    const hit = mediaCache.get(media.id);
    if (hit) {
      // LRU refresh: recently viewed media survives trimming.
      mediaCache.delete(media.id);
      mediaCache.set(media.id, hit);
      return hit;
    }
    const pending = mediaInflight.get(media.id);
    if (pending) return pending;
    const gen = mediaGen;
    const job = (async (): Promise<CachedMedia> => {
      await acquireMediaSlot();
      try {
      if (gen !== mediaGen) throw new Error(t("roomMediaLoading"));
      // Size may be unknown on old messages: the first chunk
      // answer carries chunks+size, so learn it there instead of
      // fetching zero chunks and calling the file empty. The
      // plan is capped (25 MB / 50 chunks): server numbers past
      // the ceiling refuse instead of looping into memory.
      const declared = mediaFetchPlan(media.size, null, null);
      if (!declared) throw new Error(t("roomMediaIncomplete"));
      let chunks = declared.chunks;
      let expected = declared.expected;
      const parts: Uint8Array[] = [];
      let total = 0;
      for (let seq = 0; seq < chunks; seq++) {
        const chunk = await rpc(store, "roomchat_media_get_chunk", {
          ...auth(entry), p_media_id: media.id, p_seq: seq,
        }) as { data_b64?: unknown; chunks?: unknown; size?: unknown };
        if (typeof chunk?.data_b64 !== "string" ||
            chunk.data_b64.length >
              Math.ceil(MEDIA_CHUNK / 3) * 4 + 8) {
          throw new Error(t("roomMediaIncomplete"));
        }
        if (seq === 0) {
          const plan = mediaFetchPlan(
            media.size, chunk.chunks, chunk.size);
          if (!plan) throw new Error(t("roomMediaIncomplete"));
          chunks = plan.chunks;
          expected = plan.expected;
        }
        const bytes = b64ToBytes(chunk.data_b64);
        if (bytes.length > MEDIA_CHUNK ||
            (seq < chunks - 1 && bytes.length !== MEDIA_CHUNK)) {
          throw new Error(t("roomMediaIncomplete"));
        }
        parts.push(bytes);
        total += bytes.length;
        if (total > MAX_MEDIA_BYTES ||
            (expected > 0 && total > expected)) {
          throw new Error(t("roomMediaIncomplete"));
        }
      }
      if (expected > 0 && total !== expected) {
        throw new Error(`size ${total}/${expected}`);
      }
      if (total === 0) throw new Error(t("roomMediaIncomplete"));
      const blob = new Blob(parts as BlobPart[],
        { type: media.mime || "application/octet-stream" });
      // Old metadata may carry no hash; a present hash must match.
      if (media.sha256) {
        const sha = await sha256Hex(await blob.arrayBuffer());
        if (sha !== media.sha256) throw new Error("sha256 mismatch");
      }
      const url = URL.createObjectURL(blob);
      if (gen !== mediaGen) {
        // Room changed while downloading: do not keep the bytes.
        URL.revokeObjectURL(url);
        throw new Error(t("roomMediaLoading"));
      }
      const all = new Uint8Array(total);
      let off = 0;
      for (const part of parts) { all.set(part, off); off += part.length; }
      const plan = mediaRenderPlan(media.kind, media.mime, media.name);
      const cached: CachedMedia = {
        url, name: media.name, blob,
        dataUrl: plan === "image"
          ? bytesToDataUrl(all, media.mime, media.name) : "",
        text: plan === "text"
          ? new TextDecoder().decode(all.subarray(0, 65536)) : "",
      };
      mediaCache.set(media.id, cached);
      trimMediaCache(media.id);
      return cached;
      } finally {
        releaseMediaSlot();
      }
    })();
    mediaInflight.set(media.id, job);
    try {
      return await job;
    } finally {
      mediaInflight.delete(media.id);
    }
  }

  const mediaIcon = (plan: MediaPlan, name: string): string =>
    plan === "video" ? "🎬" : plan === "audio" ? "🎙"
    : plan === "image" ? "🖼" : plan === "text" ? "📄"
    : /\.pdf$/i.test(name) ? "📕"
    : /\.(zip|rar|7z|tar|gz)$/i.test(name) ? "🗜" : "📎";

  /** Shared download. The native save dialog comes FIRST —
   *  pick the folder and name, or cancel and nothing is fetched
   *  or written. Only after a path is chosen do bytes move, and
   *  Rust writes them to exactly that picked path (one-time id,
   *  never an arbitrary frontend-supplied path). Where the
   *  native dialog is unavailable the fallback is announced
   *  honestly and the file lands in Downloads as before. Toast
   *  + status on success, cancel, AND failure: a silent download
   *  reads as a dead button. */
  const downloadingMedia = new Set<string>();
  function downloadMedia(
    entry: RoomEntry, media: RoomMedia,
    btn: HTMLButtonElement, status: HTMLElement,
  ) {
    const display = media.name || t("roomMediaUnnamed");
    if (!media.id) {
      // Nothing to fetch: fail before asking for a save folder.
      const fail = t("roomMediaDownloadFail",
        { name: display, error: t("roomMediaIncomplete") });
      status.textContent = fail;
      announce(fail);
      return;
    }
    const guardKey = media.id;
    if (downloadingMedia.has(guardKey)) return;
    downloadingMedia.add(guardKey);
    btn.disabled = true;
    const saved = safeDownloadName(media.name || display);
    void (async () => {
      let picked: { id: string; path: string } | null = null;
      let native = true;
      try {
        picked = await invoke<{ id: string; path: string } | null>(
          "pick_room_save_path", { filename: saved });
      } catch (e) {
        // Locked is a refusal, not a missing dialog: never fall
        // back to writing the file anyway.
        if (/locked/i.test(e instanceof Error ? e.message : String(e))) {
          throw e;
        }
        native = false; // no native dialog here; fallback below
      }
      if (native && !picked) {
        const cancelled = t("roomMediaDownloadCancelled",
          { name: display });
        status.textContent = cancelled;
        announce(cancelled);
        return;
      }
      if (!native) {
        const note = t("roomMediaSaveDialogFallback");
        status.textContent = note;
        announce(note);
      }
      status.textContent = t("roomMediaDownloading", { name: display });
      const cached = await fetchMedia(entry, media);
      let name = saved;
      let folder = t("roomMediaDownloadsFolder");
      if (native && picked) {
        const bytes = new Uint8Array(await cached.blob.arrayBuffer());
        const path = await invoke<string>("write_room_saved_file",
          { id: picked.id, dataB64: bytesToB64(bytes) });
        const cut = Math.max(path.lastIndexOf("/"),
          path.lastIndexOf("\\"));
        if (cut > 0) {
          folder = path.slice(0, cut);
          name = path.slice(cut + 1) || saved;
        } else {
          name = path || saved;
        }
      } else {
        const a = document.createElement("a");
        a.href = cached.url;
        a.download = saved;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      const done = t("roomMediaDownloadDone", { name, folder });
      status.textContent = done;
      announce(done);
    })().catch((e: unknown) => {
      const fail = t("roomMediaDownloadFail",
        { name: display, error: friendly(e) });
      status.textContent = fail;
      announce(fail);
    }).finally(() => {
      downloadingMedia.delete(guardKey);
      btn.disabled = false;
    });
  }

  // ---- media preview popup (portalled to <body>, like the room
  // modal, so an inert #app can never trap it) -------------------
  let popupGen = 0;
  let popupMediaId = "";
  let popupOpener: HTMLElement | null = null;
  function closeMediaPopup() {
    popupGen += 1;
    popupMediaId = "";
    const wasOpen = !!document.getElementById("room-media-popup");
    document.getElementById("room-media-popup")?.remove();
    document.removeEventListener?.("keydown", popupKeys, true);
    // Hand focus back to the card that opened the popup, like
    // the room modal does; without this it fell to <body> and
    // keyboard users lost their place in the stream. Only when
    // a popup was actually open and the opener survived (a room
    // switch re-renders the stream and removes it).
    const opener = popupOpener;
    popupOpener = null;
    if (wasOpen && opener?.isConnected && !isAppLocked()) opener.focus();
  }
  /** Tab-focusable descendants of the popup, in DOM order.
   *  Walked by hand instead of a selector list so hidden
   *  ancestors (the retry button until a load fails) and
   *  disabled buttons (download while it runs) drop out. */
  function popupFocusables(root: HTMLElement): HTMLElement[] {
    const out: HTMLElement[] = [];
    const walk = (el: HTMLElement) => {
      for (const child of [...el.children] as HTMLElement[]) {
        if (child.classList.contains("hidden") ||
            child.hasAttribute("hidden")) continue;
        const tag = child.tagName;
        const focusable = !(child as HTMLButtonElement).disabled &&
          child.tabIndex !== -1 &&
          (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" ||
           tag === "TEXTAREA" ||
           (tag === "A" && child.hasAttribute("href")) ||
           ((tag === "VIDEO" || tag === "AUDIO") &&
             (child as HTMLMediaElement).controls) ||
           child.tabIndex >= 0);
        if (focusable) out.push(child);
        walk(child);
      }
    };
    walk(root);
    return out;
  }
  function popupKeys(e: KeyboardEvent) {
    if (isAppLocked()) return;
    if (e.key === "Escape") { e.preventDefault(); closeMediaPopup(); return; }
    if (e.key !== "Tab") return;
    // aria-modal promises the background is unreachable, but Tab
    // used to walk straight out into the stream behind the
    // backdrop. Wrap at both ends; if focus is already outside
    // (download button disabled under it, click on backdrop),
    // pull it back in instead of letting it roam.
    const popup = document.getElementById("room-media-popup");
    if (!popup) return;
    const focusables = popupFocusables(popup);
    if (!focusables.length) { e.preventDefault(); return; }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (!active || !focusables.includes(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }
  function openMediaPopup(entry: RoomEntry, media: RoomMedia) {
    if (isAppLocked()) return;
    // Capture the opener before closing any previous popup:
    // closeMediaPopup restores focus to *its* opener, which
    // would overwrite the element the user just activated.
    const opener = document.activeElement as HTMLElement | null;
    closeMediaPopup();
    popupOpener = opener && opener !== document.body ? opener : null;
    const gen = ++popupGen;
    popupMediaId = media.id;
    const display = media.name || t("roomMediaUnnamed");
    const plan = mediaRenderPlan(media.kind, media.mime, media.name);
    const backdrop = document.createElement("div");
    backdrop.id = "room-media-popup";
    backdrop.className = "room-media-popup";
    const card = document.createElement("div");
    card.className = "room-media-popup-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-label", display);
    const head = document.createElement("div");
    head.className = "room-media-popup-head";
    const title = document.createElement("strong");
    title.textContent = display;
    const close = document.createElement("button");
    close.className = "mini-btn room-media-popup-close";
    close.type = "button";
    close.textContent = "✕";
    close.title = t("roomMediaClosePreview");
    close.setAttribute("aria-label", t("roomMediaClosePreview"));
    close.addEventListener("click", closeMediaPopup);
    head.append(title, close);
    const stage = document.createElement("div");
    stage.className = "room-media-popup-stage";
    const meta = document.createElement("span");
    meta.className = "room-media-note";
    meta.textContent = `${display} · ${media.size > 0
      ? formatBytes(media.size) : t("roomMediaUnknownSize")}`;
    const status = document.createElement("span");
    status.className = "room-media-note";
    status.setAttribute("aria-live", "polite");
    const actions = document.createElement("div");
    actions.className = "room-media-actions";
    const download = document.createElement("button");
    download.className = "mini-btn room-media-download";
    download.type = "button";
    download.textContent = t("roomMediaDownload", { name: display });
    download.addEventListener("click", () =>
      downloadMedia(entry, media, download, status));
    const retry = document.createElement("button");
    retry.className = "mini-btn room-media-retry hidden";
    retry.type = "button";
    retry.textContent = t("roomMediaRetry");
    actions.append(download, retry);
    card.append(head, stage, meta, actions, status);
    backdrop.appendChild(card);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeMediaPopup();
    });
    document.body.appendChild(backdrop);
    document.addEventListener?.("keydown", popupKeys, true);
    close.focus();

    const showIcon = (note: string) => {
      stage.innerHTML = "";
      const icon = document.createElement("span");
      icon.className = "room-media-file-icon room-media-popup-icon";
      icon.textContent = mediaIcon(plan, media.name);
      stage.appendChild(icon);
      status.textContent = note;
    };
    if (plan === "file") {
      // PDF/zip/…: no inline renderer exists under the shell CSP;
      // honest icon + meta + working Download, never a dead frame.
      showIcon(t("roomMediaNoPreview"));
      return;
    }
    const load = () => {
      retry.classList.add("hidden");
      status.textContent = t("roomMediaLoading");
      showIcon(t("roomMediaLoading"));
      void fetchMedia(entry, media).then((cached) => {
        if (gen !== popupGen || !backdrop.isConnected) return;
        stage.innerHTML = "";
        status.textContent = "";
        if (plan === "image") {
          const img = document.createElement("img");
          img.className = "room-media-popup-img";
          img.alt = display;
          img.addEventListener("error", () =>
            showIcon(t("roomMediaPreviewFail")));
          img.src = cached.dataUrl || cached.url;
          stage.appendChild(img);
        } else if (plan === "video" || plan === "audio") {
          // Shell CSP allows media-src blob: (tauri.conf.json).
          const el = document.createElement(plan);
          el.className = "room-media-popup-player";
          el.controls = true;
          el.preload = "metadata";
          el.src = cached.url;
          el.addEventListener("error", () =>
            showIcon(t("roomMediaPreviewFail")));
          stage.appendChild(el);
        } else {
          const pre = document.createElement("pre");
          pre.className = "room-media-text room-media-popup-text";
          pre.textContent = cached.text;
          stage.appendChild(pre);
        }
      }).catch((e: unknown) => {
        if (gen !== popupGen || !backdrop.isConnected) return;
        showIcon(t("roomMediaLoadFail", { error: friendly(e) }));
        retry.classList.remove("hidden");
      });
    };
    retry.addEventListener("click", load);
    load();
  }

  function renderMediaInto(entry: RoomEntry, rawMedia: RoomMedia, box: HTMLElement) {
    // Card + Preview + Download exist up front for every kind,
    // before any bytes load: a slow or failed fetch must never
    // leave dead metadata with nothing to click (field bug).
    const media = normalizeMedia(rawMedia) ?? rawMedia;
    const display = media.name || t("roomMediaUnnamed");
    box.innerHTML = "";
    const plan = mediaRenderPlan(media.kind, media.mime, media.name);
    const preview = document.createElement("div");
    preview.className = "room-media-preview";
    preview.setAttribute("role", "button");
    preview.setAttribute("tabindex", "0");
    preview.title = t("roomMediaOpenPreview", { name: display });
    preview.setAttribute("aria-label",
      t("roomMediaOpenPreview", { name: display }));
    const note = document.createElement("span");
    note.className = "room-media-note";
    note.textContent = `${display} · ${media.size > 0
      ? formatBytes(media.size) : t("roomMediaUnknownSize")}`;
    const actions = document.createElement("div");
    actions.className = "room-media-actions";
    const openBtn = document.createElement("button");
    openBtn.className = "mini-btn room-media-open";
    openBtn.type = "button";
    openBtn.textContent = plan === "video" || plan === "audio"
      ? t("roomMediaPlay") : t("roomMediaPreview");
    const download = document.createElement("button");
    download.className = "mini-btn room-media-download";
    download.type = "button";
    download.textContent = t("roomMediaDownload", { name: display });
    const retry = document.createElement("button");
    retry.className = "mini-btn room-media-retry hidden";
    retry.type = "button";
    retry.textContent = t("roomMediaRetry");
    actions.append(openBtn, download, retry);
    const status = document.createElement("span");
    status.className = "room-media-note";
    status.setAttribute("aria-live", "polite");
    box.append(preview, note, actions, status);

    const open = () => openMediaPopup(entry, media);
    preview.addEventListener("click", open);
    preview.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault(); open();
      }
    });
    openBtn.addEventListener("click", open);
    download.addEventListener("click", () =>
      downloadMedia(entry, media, download, status));

    const showIcon = () => {
      preview.innerHTML = "";
      const icon = document.createElement("span");
      icon.className = "room-media-file-icon";
      icon.textContent = mediaIcon(plan, media.name);
      preview.appendChild(icon);
    };
    if (plan === "video" || plan === "audio" || plan === "file") {
      // Bytes load on Preview/Play (popup player) or Download —
      // never eagerly for a stream of ten attachments.
      showIcon();
      if (!media.id) status.textContent = t("roomMediaIncomplete");
      return;
    }
    const loadPreview = () => {
      retry.classList.add("hidden");
      showIcon();
      status.textContent = t("roomMediaLoading");
      void fetchMedia(entry, media).then((cached) => {
        if (!box.isConnected) return;
        status.textContent = "";
        preview.innerHTML = "";
        if (plan === "image") {
          const img = document.createElement("img");
          img.alt = display;
          img.loading = "lazy";
          img.addEventListener("error", () => {
            showIcon();
            status.textContent = t("roomMediaPreviewFail");
            retry.classList.remove("hidden");
          });
          // data:, never the blob: URL — CSP img-src blocks blob:.
          img.src = cached.dataUrl;
          preview.appendChild(img);
        } else {
          const pre = document.createElement("pre");
          pre.className = "room-media-text";
          pre.textContent = cached.text.slice(0, 2000);
          preview.appendChild(pre);
        }
      }).catch((e: unknown) => {
        if (!box.isConnected) return;
        // Preview failed; Preview/Download above still work and
        // retry the fetch on click.
        showIcon();
        status.textContent = t("roomMediaLoadFail", { error: friendly(e) });
        retry.classList.remove("hidden");
      });
    };
    retry.addEventListener("click", loadPreview);
    loadPreview();
  }

  // Ids already on screen: a re-poll after a partial failure must
  // never duplicate rows, and the cursor must always advance.
  const renderedIds = new Set<number>();
  let unseenCount = 0;
  function newMsgPill(): HTMLButtonElement {
    let pill = document.getElementById("room-new-msg") as
      HTMLButtonElement | null;
    if (!pill) {
      pill = document.createElement("button");
      pill.id = "room-new-msg";
      pill.className = "mini-btn room-new-msg hidden";
      pill.type = "button";
      pill.addEventListener("click", () => {
        const box = $("room-messages");
        box.scrollTop = box.scrollHeight;
        unseenCount = 0;
        pill!.classList.add("hidden");
      });
      const box = $("room-messages");
      // Sibling of the stream (chat card is a flex column), so it
      // stays visible instead of scrolling away with the messages.
      if (box.parentElement) box.after(pill);
      else document.body.appendChild(pill);
      box.addEventListener("scroll", () => {
        if (box.scrollHeight - box.scrollTop - box.clientHeight < 80) {
          unseenCount = 0;
          pill!.classList.add("hidden");
        }
      });
    }
    return pill;
  }

  /** Insert the unread divider for the channel being opened and
   *  land on it instead of the bottom. Runs once per capture;
   *  later polls leave the divider (and the user's scroll) alone.
   *  Returns true when the divider is in place. */
  function applyUnreadMarker(entry: RoomEntry): boolean {
    const pending = pendingUnread;
    if (!pending || pending.key !== entryKey(entry)) return false;
    const ch = channelOf(entry);
    const channelKey = ch.kind === "dm" ? `dm:${ch.peer}` : "room";
    if (pending.channelKey !== channelKey) return false;
    const box = $("room-messages");
    let divider = box.querySelector<HTMLElement>(".room-unread-divider");
    // Trimmed out of the 300-row window before landing: re-place.
    if (pending.applied && !divider && !pending.landed) {
      pending.applied = false;
    }
    if (!pending.applied) {
      const rows = [...box.querySelectorAll<HTMLElement>("[data-msg-id]")];
      const ids = rows.map((r) => Number(r.dataset.msgId));
      const plan = unreadMarkerPlan(
        ids, pending.capture.seenUpTo, pending.capture.count);
      if (!plan) return false;
      divider?.remove();
      divider = document.createElement("div");
      divider.className = "room-unread-divider";
      divider.setAttribute("role", "separator");
      divider.dataset.count = String(pending.capture.count);
      divider.dataset.earlier = plan.earlier ? "1" : "";
      divider.textContent = t(
        plan.earlier ? "roomUnreadDividerEarlier" : "roomUnreadDivider",
        { count: pending.capture.count >= 999
            ? "999+" : pending.capture.count });
      divider.setAttribute("aria-label", divider.textContent);
      const target = rows[plan.index];
      if (target) box.insertBefore(divider, target);
      else box.appendChild(divider);
      pending.applied = true;
      // Messages below the divider are unseen: the pill is the
      // way back down (and says how much is below).
      unseenCount = Math.min(pending.capture.count,
        Math.max(0, ids.length - plan.index));
    }
    if (!divider) return false;
    if (!pending.landed &&
        !$("panel-room").classList.contains("hidden")) {
      const boxRect = box.getBoundingClientRect();
      const divRect = divider.getBoundingClientRect();
      box.scrollTop += divRect.top - boxRect.top - 8;
      pending.landed = true;
      if (box.scrollHeight - box.scrollTop - box.clientHeight < 80) {
        unseenCount = 0;
        document.getElementById("room-new-msg")?.classList.add("hidden");
      } else if (unseenCount > 0) {
        const pill = newMsgPill();
        pill.textContent = t("roomNewMessages", { count: unseenCount });
        pill.classList.remove("hidden");
      }
    }
    return true;
  }

  /** Re-render the open channel from the session cache (channel
   *  switch, DM open/close). The poll cursor does not move. */
  function renderChannelMessages(entry: RoomEntry) {
    const box = $("room-messages");
    box.innerHTML = "";
    renderedIds.clear();
    unseenCount = 0;
    document.getElementById("room-new-msg")?.classList.add("hidden");
    const ch = channelOf(entry);
    const visible = channelCache.filter((m) =>
      messageInChannel(m, entry.name, ch));
    if (!visible.length) {
      box.innerHTML = `<p class="note room-empty">${esc(t(
        ch.kind === "dm" ? "roomDmEmpty" : "roomEmptyChat",
        ch.kind === "dm" ? { name: ch.peer } : undefined))}</p>`;
      return;
    }
    appendMessages(entry, visible.slice(-300));
    if (!applyUnreadMarker(entry)) box.scrollTop = box.scrollHeight;
  }

  /** Side-chat card for an oversize file: label + account +
   *  Open/Copy. Built with textContent/dataset only — label and
   *  account are sender-controlled and must never become HTML.
   *  Open goes through the shell callback (that account, that
   *  thread); absent/failed callback = honest toast + Copy
   *  offer, never a silent system-browser open. */
  function sideChatCardEl(card: SideChatCard): HTMLElement {
    const box = document.createElement("div");
    box.className = "room-sidechat-card";
    const label = document.createElement("div");
    label.className = "room-sidechat-label";
    label.textContent = card.label;
    const account = document.createElement("div");
    account.className = "room-sidechat-account";
    account.textContent = t("roomSideChatAccount", { name: card.account });
    const actions = document.createElement("div");
    actions.className = "room-sidechat-actions";
    const open = document.createElement("button");
    open.className = "mini-btn";
    open.type = "button";
    open.dataset.sidechatOpen = "1";
    open.dataset.account = card.account;
    open.dataset.url = card.url;
    open.textContent = t("roomSideChatOpen");
    open.addEventListener("click", () => {
      if (open.disabled) return;
      open.disabled = true;
      void openSideChatWith(onOpenSideChat, card.account, card.url)
        .then((result) => {
          if (result.ok) {
            toast(t("roomSideChatOpened", { name: card.account }));
          } else {
            toast(result.error
              ? `${result.error} ${t("roomSideChatCopyHint")}`
              : t("roomSideChatOpenFailed", { name: card.account }));
          }
        })
        .finally(() => { open.disabled = false; });
    });
    const copy = document.createElement("button");
    copy.className = "mini-btn";
    copy.type = "button";
    copy.dataset.sidechatCopy = "1";
    copy.textContent = t("roomSideChatCopy");
    copy.addEventListener("click", () => {
      void copyText(card.url).then((copied) =>
        toast(t(copied ? "roomCopied" : "roomSideChatCopyFailed")));
    });
    actions.append(open, copy);
    box.append(label, account, actions);
    return box;
  }

  function appendMessages(entry: RoomEntry, messages: RoomMessage[]) {
    const box = $("room-messages");
    if (!messages.length) return;
    // Cache everything fetched (room + my DMs) and always advance
    // the cursor, even for messages the open channel must not
    // show — otherwise a DM would wedge or replay forever.
    const cachedIds = new Set(channelCache.map((m) => Number(m.id)));
    for (const raw of messages) {
      const id = Number((raw ?? {} as RoomMessage).id);
      if (Number.isFinite(id)) {
        lastMessageId = Math.max(lastMessageId, id);
        if (!cachedIds.has(id)) {
          channelCache.push(raw);
          cachedIds.add(id);
        }
      }
    }
    if (channelCache.length > 1000) {
      channelCache.splice(0, channelCache.length - 1000);
    }
    const ch = channelOf(entry);
    messages = messages.filter((m) =>
      messageInChannel(m, entry.name, ch));
    if (!messages.length) return;
    box.querySelector(".room-empty")?.remove();
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    let appended = 0;
    let ownAppended = false;
    for (const raw of messages) {
      // One malformed/old message must never wedge the stream:
      // render what we can, always advance the cursor, keep going.
      // (Field bug: a throw here lost the whole batch and every
      // later attachment, silently, on every poll.)
      const m = (raw ?? {}) as RoomMessage;
      const id = Number(m.id);
      try {
        if (Number.isFinite(id) && renderedIds.has(id)) continue;
        const from = typeof m.from === "string" && m.from
          ? m.from : t("roomUnknownSender");
        const body = typeof m.body === "string" ? m.body : "";
        const when = m.created_at ? new Date(m.created_at) : null;
        const time = when && Number.isFinite(when.getTime())
          ? when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "";
        const row = document.createElement("div");
        row.className = `room-msg${from === entry.name ? " room-msg-own" : ""}`;
        // Per-agent accent from the name hash: same colour in
        // the bubble edge, avatar and name, every session.
        row.style.setProperty?.("--agent-hue", String(agentAccentHue(from)));
        if (Number.isFinite(id)) row.dataset.msgId = String(id);
        const media = normalizeMedia(m.media);
        let quoteHtml = "";
        if (m.reply_to) {
          // Quote only resolves inside the same channel: a room
          // message quoting a DM (or the reverse) shows the
          // missing-quote label, never the private excerpt.
          const sameChannel = (x: RoomMessage) =>
            x.id === m.reply_to &&
            messageInChannel(x, entry.name, ch);
          const quoted = (recentByRoom.get(entryKey(entry)) || [])
            .find(sameChannel) ||
            channelCache.find(sameChannel) ||
            messages.find((x) => x && sameChannel(x));
          quoteHtml = `<div class="room-msg-quote">${esc(quoted
            ? t("roomQuotedFrom", { name: typeof quoted.from === "string" && quoted.from ? quoted.from : t("roomUnknownSender"), excerpt: quoteExcerpt(typeof quoted.body === "string" && quoted.body ? quoted.body : "📎") })
            : t("roomQuotedMissing"))}</div>`;
        }
        const workRole = typeof m.from_work_role === "string" &&
            m.from_work_role.trim()
          ? m.from_work_role.trim()
          : members.find((x) => x.name === from)?.workRole || "";
        const segments = parseSideChatMarkers(body);
        const hasCard = segments.some((s) => s.kind === "sidechat");
        const copyable = messageCopyText(body, media?.name || "");
        row.innerHTML = `<div class="room-msg-head">` +
          `<span class="room-msg-avatar" aria-hidden="true">${esc(agentInitials(from))}</span>` +
          `<strong class="room-msg-name">${esc(from)}</strong>` +
          (m.from_commander === true && !m.dm_to
            ? `<span class="room-badge room-commander-badge">${esc(t("roomCommanderBadge"))}</span>` : "") +
          (workRole ? `<span class="room-work-role">${esc(workRole)}</span>` : "") +
          (time ? `<span class="room-msg-time">· ${esc(time)}</span>` : "") +
          `<span class="room-msg-actions">` +
          (!composerBlockNote()
            ? `<button class="mini-btn room-reply-btn" type="button">${esc(t("roomReply"))}</button>` : "") +
          (copyable
            ? `<button class="mini-btn room-copy-btn" type="button">${esc(t("roomCopyMessage"))}</button>` : "") +
          `</span></div>` +
          quoteHtml +
          (body && !hasCard
            ? `<div class="room-msg-body">${esc(body)}</div>` : "");
        if (hasCard) {
          // Rest of the body stays visible as text around the
          // card(s); only the exact marker becomes a card.
          const bodyBox = document.createElement("div");
          bodyBox.className = "room-msg-body";
          for (const seg of segments) {
            if (seg.kind === "text") {
              if (seg.text) {
                bodyBox.appendChild(document.createTextNode(seg.text));
              }
            } else {
              bodyBox.appendChild(sideChatCardEl(seg));
            }
          }
          row.appendChild(bodyBox);
        }
        row.querySelector(".room-reply-btn")?.addEventListener("click", () => {
          replyTo = { id, from, excerpt: quoteExcerpt(body || "📎") };
          renderComposer();
          ($("room-input") as HTMLTextAreaElement).focus();
        });
        row.querySelector(".room-copy-btn")?.addEventListener("click", () => {
          void copyText(copyable).then((ok) =>
            toast(t(ok ? "roomMessageCopied" : "roomCopyFailed")));
        });
        if (media) {
          row.dataset.mediaId = media.id;
          const mediaBox = document.createElement("div");
          mediaBox.className = "room-msg-media";
          row.appendChild(mediaBox);
          try {
            renderMediaInto(entry, media, mediaBox);
          } catch {
            mediaBox.textContent = t("roomMsgRenderFail");
          }
        }
        box.appendChild(row);
        appended += 1;
        if (from === entry.name) ownAppended = true;
        const recent = recentByRoom.get(entryKey(entry)) || [];
        recent.push({ ...m, from, body });
        if (recent.length > 50) recent.splice(0, recent.length - 50);
        recentByRoom.set(entryKey(entry), recent);
      } catch {
        const row = document.createElement("div");
        row.className = "room-msg";
        row.textContent = t("roomMsgRenderFail");
        box.appendChild(row);
        appended += 1;
      } finally {
        if (Number.isFinite(id)) {
          renderedIds.add(id);
          lastMessageId = Math.max(lastMessageId, id);
        }
      }
    }
    while (box.children.length > 300) {
      const first = box.firstElementChild as HTMLElement | null;
      const trimmedId = first?.dataset.mediaId;
      if (trimmedId && trimmedId !== popupMediaId
        && mediaCache.has(trimmedId)) {
        URL.revokeObjectURL(mediaCache.get(trimmedId)!.url);
        mediaCache.delete(trimmedId);
      }
      const trimmedMsg = Number(first?.dataset.msgId);
      if (Number.isFinite(trimmedMsg)) renderedIds.delete(trimmedMsg);
      first?.remove();
    }
    if (!appended) return;
    // Opening with unread: land on the divider, not the bottom.
    // Once applied, later batches follow the normal rules below.
    if (pendingUnread && !pendingUnread.applied &&
        applyUnreadMarker(entry)) {
      return;
    }
    if (pendingUnread?.applied && !pendingUnread.landed &&
        pendingUnread.key === entryKey(entry)) {
      // Divider placed but panel hidden: don't scroll/reset
      // the pill count before the user ever sees it.
      return;
    }
    if (nearBottom || ownAppended) {
      box.scrollTop = box.scrollHeight;
      unseenCount = 0;
      document.getElementById("room-new-msg")?.classList.add("hidden");
    } else {
      // Appended below the fold: say so, or it reads as "the
      // attachments never arrived".
      unseenCount += appended;
      const pill = newMsgPill();
      pill.textContent = t("roomNewMessages", { count: unseenCount });
      pill.classList.remove("hidden");
    }
  }

  async function poll(force = false) {
    const entry = active();
    if (pollBusy || !store.url || !store.anon || !entry) return;
    // Hidden window: standby (bridge on) and notifications keep
    // polling on the slower hidden cadence; only bridge-off +
    // muted stops. Explicit actions (force) always poll, and
    // the visibilitychange return polls immediately.
    if (!force && document.hidden) {
      if (!hiddenRoomPollAllowed(bridgeCfg(entry).on,
          effectiveRoomNotifyMode(notifyStore.prefs, entryKey(entry)))) {
        return;
      }
      if (Date.now() < nextHiddenPollAt) return;
      nextHiddenPollAt = Date.now() + HIDDEN_POLL_INTERVAL_MS;
    }
    if (!force && Date.now() < nextPollAt) return;
    if (!force && !bridgeCfg(entry).on && $("panel-room").classList.contains("hidden")) return;
    pollBusy = true;
    const stillActive = () => active() === entry;
    try {
      // First load of a room asks for the LATEST window
      // (p_latest): paging forward from 0 showed the oldest
      // messages in big rooms and the real latest trickled in
      // over later polls. Old schema 404s the unknown param;
      // fall back to forward paging there. Later polls are
      // incremental: only messages after the last id rendered.
      let latestDone = false;
      if (lastMessageId === 0 && channelCache.length === 0) {
        try {
          const checked = await rpc(store, "roomchat_check",
            { ...auth(entry), p_after_id: 0, p_limit: 200,
              p_latest: true }) as
            { messages: RoomMessage[]; mode?: string;
              closed?: boolean; last_message_id?: number };
          if (!stillActive()) return;
          appendMessages(entry, checked.messages || []);
          ingestForNotify(entry, checked.messages || [], true);
          // Cursor lands on the room head even when the newest
          // rows are DMs this member cannot see.
          if (typeof checked.last_message_id === "number" &&
              checked.last_message_id > lastMessageId) {
            lastMessageId = checked.last_message_id;
          }
          if (checked.mode && checked.mode !== entry.mode) { entry.mode = checked.mode; persist(); roomListSig = ""; }
          if (checked.closed !== undefined && checked.closed !== entry.closed) {
            entry.closed = checked.closed; persist(); roomListSig = "";
          }
          latestDone = true;
        } catch (e) {
          if (!isSchemaOutdated(e)) throw e;
          schemaOutdated = true;
        }
      }
      for (let page = 0; !latestDone && page < 5; page++) {
        const checked = await rpc(store, "roomchat_check",
          { ...auth(entry), p_after_id: lastMessageId, p_limit: 100 }) as
          { messages: RoomMessage[]; mode?: string; closed?: boolean };
        if (!stillActive()) return;
        appendMessages(entry, checked.messages || []);
        ingestForNotify(entry, checked.messages || [],
          !checked.messages || checked.messages.length < 100);
        if (checked.mode && checked.mode !== entry.mode) { entry.mode = checked.mode; persist(); roomListSig = ""; }
        if (checked.closed !== undefined && checked.closed !== entry.closed) {
          entry.closed = checked.closed; persist(); roomListSig = "";
        }
        if (!checked.messages || checked.messages.length < 100) break;
      }
      // Room info drives title/mode/closed/role/turn/members. On an
      // old schema it 404s: say so plainly (re-run schema.sql) and
      // fall back to presence so chat keeps working meanwhile.
      // room_info + task_list are throttled to 20 s (30 s retry
      // while the schema is known old): the 4 s tick only needs
      // roomchat_check for new messages. Members/turn/tasks
      // lagging <=20 s is the trade; explicit actions force.
      if (force || Date.now() - lastInfoTry > (schemaOutdated ? 30000 : 20000)) {
        lastInfoTry = Date.now();
        try {
          const data = await rpc(store, "roomchat_room_info", auth(entry)) as RoomInfo;
          if (!stillActive()) return;
          info = data;
          schemaOutdated = false;
          const entryChanged =
            (data.title !== undefined && data.title !== entry.title) ||
            (!!data.mode && data.mode !== entry.mode) ||
            (!!data.role && data.role !== entry.role) ||
            (data.closed !== undefined && data.closed !== entry.closed);
          if (data.title !== undefined) entry.title = data.title;
          if (data.mode) entry.mode = data.mode;
          if (data.role) entry.role = data.role;
          if (data.closed !== undefined) entry.closed = data.closed;
          if (Array.isArray(data.members)) {
            members = data.members.map(parseMember);
            // room_info from a schema older than note/last_seen_at
            // omits the fields entirely: without them every online
            // agent would read "not listening yet", even one whose
            // listen loop is running. Presence has the fields, so
            // merge them in until the owner re-Runs schema.sql.
            if (data.members.some((m) => m.note === undefined)) {
              try {
                const pres = await rpc(store, "roomchat_presence",
                  auth(entry)) as { members: RawMember[] };
                if (!stillActive()) return;
                members = mergePresenceNotes(members, pres.members || []);
              } catch { /* keep room_info labels; next poll retries */ }
            }
          }
          if (entryChanged) { persist(); roomListSig = ""; }
        } catch (e) {
          if (!stillActive()) return;
          // Room info must never block the message stream: on any
          // failure (old schema, 500, timeout) fall through to
          // roomchat_check below. Field bug: info failing first
          // meant attachments on the server never appeared at all.
          if (isSchemaOutdated(e)) {
            schemaOutdated = true;
            let pres: { members: RawMember[] } = { members: [] };
            try {
              pres = await rpc(store, "roomchat_presence", auth(entry)) as
                { members: RawMember[] };
            } catch { /* presence is a label source, not a gate */ }
            if (!stillActive()) return;
            if (pres.members?.length) {
              members = pres.members.map(parseMember);
            }
            // Presence knows our own role even on the old schema.
            // Without this, a stale stored role (e.g. "agent" from
            // before a re-join as owner) disabled the owner buttons
            // forever, because room_info is the only other source
            // and it is exactly what 404s here.
            const self = members.find((m) => m.name === entry.name);
            if (self?.role && self.role !== entry.role) {
              entry.role = self.role;
              persist();
              roomListSig = "";
            }
          }
        }
      }
      // Presence goes stale after 90s server-side; watching the
      // room counts as online, so heartbeat while polling.
      if (Date.now() - lastHeartbeat > 30000) {
        lastHeartbeat = Date.now();
        await rpc(store, "roomchat_heartbeat",
          { ...auth(entry), p_status: "online", p_note: "" }).catch(() => {});
      }
      // Tasks are decoration next to the stream: their failure
      // (old schema, timeout) must not mark a live room dead.
      if (force || Date.now() - lastTaskTry > 20000) {
        lastTaskTry = Date.now();
        try {
          const taskData = await rpc(store, "roomchat_task_list",
            { ...auth(entry), p_status: null }) as { tasks: RoomTask[] };
          if (!stillActive()) return;
          tasks = taskData.tasks || [];
        } catch { /* keep last tasks; throttled retry */ }
      }
      pollFailStreak = 0;
      nextPollAt = 0;
      if (connState !== "ok") connState = "ok";
      // Unread that never landed in the loaded window (pushed
      // out by other-channel traffic) must not yank the scroll
      // when a later message arrives: expire the pending marker
      // once a full poll could not place it.
      if (pendingUnread && !pendingUnread.applied &&
          pendingUnread.key === entryKey(entry) &&
          !applyUnreadMarker(entry)) {
        pendingUnread = null;
      }
      renderAll();
    } catch {
      // Polling stays quiet; explicit actions surface errors. The
      // pill still tells the truth that the stream is not live.
      // Back off instead of retrying offline at the 4 s rate.
      pollFailStreak++;
      nextPollAt = Date.now() + pollBackoffMs(pollFailStreak);
      if (connState === "ok") { connState = "saved"; renderConn(); }
    } finally { pollBusy = false; }
  }

  // ---- attach + send media (bulk queue + paste) ------------------
  // One message carries one file server-side, so a bulk attach is
  // a queue sent sequentially as separate messages. Sent files
  // leave the queue immediately; a failure keeps the unsent rest
  // attached for retry (same client_id resumes/dedupes).
  interface Attachment {
    file: File; kind: string; mime: string; clientId: string;
  }
  let attachments: Attachment[] = [];
  let mediaUploading = false;

  function clearAttachments() {
    attachments = [];
    input("room-attach-input").value = "";
    $("room-attach-preview").classList.add("hidden");
    $("room-attach-thumb").innerHTML = "";
    document.getElementById("room-attach-list")?.remove();
    ($("room-attach-progress") as HTMLProgressElement).classList.add("hidden");
    $("room-attach-status").textContent = "";
    renderComposer();
  }

  function renderAttachments() {
    if (!attachments.length) {
      $("room-attach-preview").classList.add("hidden");
      renderComposer();
      return;
    }
    const totalSize = attachments.reduce((n, a) => n + a.file.size, 0);
    $("room-attach-name").textContent = attachments.length === 1
      ? attachments[0].file.name
      : t("roomAttachCount", { count: attachments.length, size: formatBytes(totalSize) });
    $("room-attach-size").textContent = attachments.length === 1
      ? formatBytes(totalSize) : "";
    // Per-file rows with their own remove: bulk without a way to
    // drop one wrong file is a trap.
    let list = document.getElementById("room-attach-list");
    if (!list) {
      list = document.createElement("div");
      list.id = "room-attach-list";
      list.className = "room-attach-list";
      $("room-attach-status").before(list);
    }
    list.innerHTML = "";
    for (const att of attachments) {
      const row = document.createElement("div");
      row.className = "room-attach-row";
      const label = document.createElement("span");
      label.textContent = `${att.kind === "image" ? "🖼" : att.kind === "video" ? "🎬" : "📄"} ${att.file.name} · ${formatBytes(att.file.size)}`;
      const remove = document.createElement("button");
      remove.className = "mini-btn";
      remove.type = "button";
      remove.textContent = "✕";
      remove.disabled = mediaUploading;
      remove.setAttribute("aria-label",
        t("roomAttachRemoveOne", { name: att.file.name }));
      remove.title = t("roomAttachRemoveOne", { name: att.file.name });
      remove.addEventListener("click", () => {
        if (mediaUploading) return;
        attachments = attachments.filter((x) => x !== att);
        if (attachments.length) renderAttachments();
        else clearAttachments();
      });
      row.append(label, remove);
      list.appendChild(row);
    }
    // Thumbnail: first image via data: (CSP blocks blob:), else icon.
    const thumb = $("room-attach-thumb");
    thumb.innerHTML = "";
    const firstImage = attachments.find((a) => a.kind === "image");
    if (firstImage) {
      const img = document.createElement("img");
      img.alt = firstImage.file.name;
      thumb.appendChild(img);
      const reader = new FileReader();
      reader.onload = () => {
        if (attachments.includes(firstImage) && typeof reader.result === "string") {
          img.src = reader.result;
        }
      };
      reader.readAsDataURL(firstImage.file);
    } else {
      const span = document.createElement("span");
      span.textContent = attachments.some((a) => a.kind === "video") ? "🎬" : "📄";
      thumb.appendChild(span);
    }
    $("room-attach-preview").classList.remove("hidden");
    renderComposer();
  }

  function addAttachments(files: File[]) {
    if (!files.length || mediaUploading) return;
    if (channelOf(active()).kind === "dm") {
      announce(t("roomDmAttachBlocked"));
      return;
    }
    if (isClosed()) {
      announce(t("roomClosedNote"));
      return;
    }
    if (!myCan("canMedia")) {
      announce(t("roomNoMediaNote"));
      return;
    }
    const plan = planAttachmentBatch(files, {
      count: attachments.length,
      totalBytes: attachments.reduce((n, a) => n + a.file.size, 0),
    });
    for (const ok of plan.accepted) {
      attachments.push({
        file: files[ok.index], kind: ok.kind, mime: ok.mime,
        clientId: rand(12),
      });
    }
    if (plan.rejected.length) {
      const capReason = (code: string): string =>
        code === "roomAttachTooMany"
          ? (getUiLanguage() === "id"
            ? "batas 10 lampiran sekali kirim tercapai; kirim dulu, lalu lampirkan lagi"
            : "the 10-attachment limit per send was reached; send first, then attach again")
          : code === "roomAttachTotalTooBig"
          ? (getUiLanguage() === "id"
            ? "total lampiran akan lebih dari 75 MB; kirim yang sudah terlampir dulu"
            : "attachments would total over 75 MB; send the attached ones first")
          : t(code as never);
      announce(t("roomAttachRejected", {
        list: plan.rejected
          .map((r) => `${r.name} (${capReason(r.error)})`).join(", "),
      }));
    } else {
      status("");
    }
    if (attachments.length) renderAttachments();
    // Caption field may be disabled (media-only): focus Send,
    // the control that can actually finish the job.
    const field = $("room-input") as HTMLTextAreaElement;
    if (field.disabled) ($("room-send") as HTMLButtonElement).focus();
    else field.focus();
  }

  // Bulk pick: many files in one dialog (index.html untouched).
  input("room-attach-input").multiple = true;
  $("room-attach").addEventListener("click", () => input("room-attach-input").click());
  input("room-attach-input").addEventListener("change", () => {
    const files = [...(input("room-attach-input").files ?? [])];
    input("room-attach-input").value = "";
    addAttachments(files);
  });
  // Paste an image/file straight into the composer. Text paste is
  // untouched: we only intercept when the clipboard carries files.
  ($("room-input") as HTMLTextAreaElement).addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    const now = new Date();
    addAttachments(files.map((f, i) => new File(
      [f], pastedFileName(f, now, i),
      { type: f.type, lastModified: f.lastModified })));
  });
  $("room-attach-remove").addEventListener("click", () => {
    if (!mediaUploading) clearAttachments();
  });

  async function uploadOne(
    entry: RoomEntry, att: Attachment, caption: string,
    onPercent: (percent: number) => void,
  ) {
    const buf = await att.file.arrayBuffer();
    const sha = await sha256Hex(buf);
    const bytes = new Uint8Array(buf);
    const chunks = Math.ceil(bytes.length / MEDIA_CHUNK);
    // Bounded retry of the whole begin -> chunk* -> finish attempt.
    // Re-beginning with the same client_id is idempotent (duplicate
    // if finish committed but its response was lost, resume at
    // next_seq if a statement timeout rolled it back), so a
    // transient finalize failure no longer strands a bulk queue
    // on manual resend. Non-transient rejections surface at once.
    for (let attempt = 1; ; attempt++) {
      try {
        const begin = await rpc(store, "roomchat_media_begin", {
          ...auth(entry),
          p_kind: att.kind, p_mime: att.mime,
          p_file_name: att.file.name, p_size: att.file.size,
          p_sha256: sha, p_caption: caption, p_client_id: att.clientId,
        }) as { duplicate?: boolean; upload_id?: string; next_seq?: number };
        if (begin.duplicate) { onPercent(100); return; }
        // Resume: the server tells us the first missing chunk, so a
        // retry after a network drop does not re-upload everything.
        const startSeq = begin.next_seq ?? 0;
        onPercent(Math.round((startSeq / chunks) * 100));
        for (let seq = startSeq; seq < chunks; seq++) {
          await rpc(store, "roomchat_media_chunk", {
            ...auth(entry), p_upload_id: begin.upload_id, p_seq: seq,
            p_data_b64: bytesToB64(bytes.subarray(seq * MEDIA_CHUNK, (seq + 1) * MEDIA_CHUNK)),
          });
          onPercent(Math.round(((seq + 1) / chunks) * 100));
        }
        await rpc(store, "roomchat_media_finish", {
          ...auth(entry), p_upload_id: begin.upload_id,
        });
        return;
      } catch (e) {
        if (attempt >= 3 || !isRetryableMediaError(e)) throw e;
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    }
  }

  async function sendMedia(
    entry: RoomEntry, caption: string, keepDraft = false,
  ) {
    const queue = [...attachments];
    if (!queue.length) return;
    mediaUploading = true;
    renderComposer();
    renderAttachments();
    const progress = $("room-attach-progress") as HTMLProgressElement;
    progress.classList.remove("hidden");
    progress.value = 0;
    let sent = 0;
    try {
      for (const att of queue) {
        await uploadOne(entry, att, sent === 0 ? caption : "", (percent) => {
          progress.value = Math.round(((sent + percent / 100) / queue.length) * 100);
          $("room-attach-status").textContent = t("roomMediaUploading",
            { name: att.file.name, percent });
        });
        sent += 1;
        attachments = attachments.filter((x) => x !== att);
        // Caption rode the first file; clear it now so a retry of
        // the rest cannot post the same caption twice. keepDraft
        // = caption was withheld (no can_post), so the typed
        // text was never sent and must not be thrown away.
        if (sent === 1 && !keepDraft) {
          const dk = draftKey(entry, { kind: "room" });
          if ((drafts.get(dk) ?? "").trim() === caption) drafts.delete(dk);
          const field = $("room-input") as HTMLTextAreaElement;
          if (active() === entry &&
              channelOf(entry).kind === "room" &&
              field.value.trim() === caption) {
            field.value = "";
            fitComposer();
          }
        }
        if (attachments.length) renderAttachments();
      }
      attachments = attachments.filter((x) => !queue.includes(x));
      renderAttachments();
      announce(queue.length === 1
        ? t("roomMediaSent")
        : t("roomMediaSentMany", { count: queue.length }));
      await poll(true);
      const box = $("room-messages");
      box.scrollTop = box.scrollHeight;
    } catch (e) {
      // Unsent files stay attached for retry; say exactly how far
      // it got instead of a bare error over a half-sent queue.
      progress.classList.add("hidden");
      const message = sent > 0
        ? t("roomMediaSendPartial",
            { sent, total: queue.length, error: friendly(e) })
        : friendly(e);
      $("room-attach-status").textContent = message;
      announce(message);
      if (attachments.length) renderAttachments();
    } finally {
      mediaUploading = false;
      renderComposer();
      if (attachments.length) renderAttachments();
    }
  }

  let sendingRoom = false;
  async function sendRoom() {
    if (sendingRoom) return;
    sendingRoom = true;
    try { await sendRoomInner(); } finally { sendingRoom = false; }
  }
  async function sendRoomInner() {
    closeMention();
    const entry = active();
    if (!entry) { status(t("roomNeedRoom")); return; }
    const field = $("room-input") as HTMLTextAreaElement;
    const body = field.value.trim();
    const ch = channelOf(entry);
    if (attachments.length && ch.kind === "dm") {
      announce(t("roomDmAttachBlocked"));
      return;
    }
    if (attachments.length && !myCan("canMedia")) {
      announce(t("roomNoMediaNote"));
      return;
    }
    if (attachments.length && isClosed()) {
      announce(t("roomClosedNote"));
      return;
    }
    if (attachments.length && replyTo) { announce(t("roomQuoteMediaBlocked")); return; }
    if (attachments.length) {
      // can_media sends the file; the caption additionally
      // needs can_post (server enforces the same split), so a
      // media-only sender's draft is withheld, not posted and
      // not deleted.
      const canCaption = myCan("canPost");
      await sendMedia(entry, canCaption ? body : "", !canCaption && !!body);
      return;
    }
    if (!body) return;
    const blockNote = composerBlockNote();
    if (blockNote) { announce(blockNote); return; }
    // DM RPC only exists in the newest schema: explain the
    // re-Run at click time, draft untouched, never 404 silently.
    if (ch.kind === "dm" && schemaGate()) return;
    const sentReplyId = replyTo?.id ?? null;
    // Stable client id for THIS draft: if the post lands but the
    // response is lost, retrying the unchanged draft dedupes on
    // the server instead of double-posting. Editing the body (or
    // switching room/channel/reply) mints a fresh id.
    const sendKey = [entryKey(entry),
      ch.kind === "dm" ? `dm:${ch.peer}` : "room",
      sentReplyId ?? "", body].join("\n");
    const resolved = resolvePendingSend(
      pendingSend, sendKey, body, Date.now(), () => rand(12));
    pendingSend = resolved.pending;
    const clientId = resolved.clientId;
    busy("room-send", true, t("roomSending"));
    try {
      if (ch.kind === "dm") {
        await rpc(store, "roomchat_dm_post",
          dmPostArgs(entry, ch.peer, body, sentReplyId, clientId));
      } else {
        await rpc(store, "roomchat_post", {
          ...auth(entry), p_body: body,
          p_reply_to: sentReplyId, p_client_id: clientId,
        });
      }
      if (pendingSend?.key === sendKey) pendingSend = null;
      const dk = draftKey(entry, ch);
      if ((drafts.get(dk) ?? "").trim() === body) drafts.delete(dk);
      if (active() === entry &&
          draftKey(entry, channelOf(entry)) === draftKey(entry, ch)) {
        if (replyTo?.id === sentReplyId) replyTo = null;
        if (field.value.trim() === body) { field.value = ""; fitComposer(); }
      }
      status("");
      await poll(true);
      const box = $("room-messages"); box.scrollTop = box.scrollHeight;
    } catch (e) {
      // A DM 404 flips the known schema state so the next click
      // is gated with the re-Run instruction up front.
      if (ch.kind === "dm") noteActionError(e);
      else announce(friendly(e));
    }
    finally { busy("room-send", false, t("roomSend")); renderComposer(); }
  }
  // ---- chat export / import ---------------------------------------
  // Toolbar injected into the chat card (index.html untouched):
  // export downloads THIS room's whole history as .json/.md;
  // import previews a previous room export, then (only after an
  // explicit confirm) posts it into the current room. Neither
  // touches any Muse account chat.
  const chatCard = typeof document.querySelector === "function"
    ? document.querySelector(".room-chat-card") : null;
  const exportBar = document.createElement("div");
  exportBar.className = "room-member-actions room-export-bar";
  const importPreview = document.createElement("div");
  importPreview.className = "room-import-preview hidden";
  const importInput = document.createElement("input");
  importInput.type = "file";
  importInput.accept = ".json,.md,application/json,text/markdown,text/plain";
  importInput.className = "hidden";
  let exportBusy = false;
  async function exportRoomChat(kind: "json" | "md") {
    const entry = active();
    if (!entry) { announce(t("roomNeedRoom")); return; }
    if (exportBusy) return;
    exportBusy = true;
    const buttons = exportBar.querySelectorAll("button");
    buttons.forEach((b) => { b.disabled = true; });
    try {
      const all: RoomMessage[] = [];
      let after = 0;
      let capped = false;
      for (let page = 0; page < 100; page++) {
        const checked = await rpc(store, "roomchat_check",
          { ...auth(entry), p_after_id: after, p_limit: 100 }) as
          { messages: RoomMessage[] };
        const batch = checked.messages || [];
        all.push(...batch);
        status(t("roomExportBusy", { count: all.length }));
        if (batch.length < 100) break;
        after = batch[batch.length - 1].id;
        // A full last page means history may continue past the
        // 10,000-message export cap: probe one more message so
        // the cap warning is only shown when it is true, and
        // never present the cap as the whole room.
        if (page === 99) {
          const probe = await rpc(store, "roomchat_check",
            { ...auth(entry), p_after_id: after, p_limit: 1 }) as
            { messages: RoomMessage[] };
          capped = (probe.messages || []).length > 0;
        }
      }
      const title = displayTitle(entry);
      const at = new Date().toISOString();
      const name = roomExportFileName(title, kind);
      const count = buildChatExport(title, all, at).messages.length;
      const dmCount = all.filter((m) =>
        typeof m.dm_to === "string" && m.dm_to).length;
      // Warn BEFORE the file lands in Downloads: an export that
      // quietly contains private DMs is a leak waiting for a
      // share. No DMs = no friction, download straight away.
      if (dmCount > 0) {
        const yes = await askModal({
          title: t("roomExportDmConfirmTitle"),
          body: t("roomExportDmConfirmBody", { count: dmCount, name }),
          confirmLabel: t("roomExportDmConfirmBtn"),
        });
        if (yes === null || active() !== entry) {
          status(t("roomExportCancelled"));
          return;
        }
      }
      if (kind === "json") {
        downloadTextFile(name,
          JSON.stringify(buildChatExport(title, all, at), null, 2),
          "application/json;charset=utf-8");
      } else {
        downloadTextFile(name,
          chatExportMarkdown(title, all, at),
          "text/markdown;charset=utf-8");
      }
      announce(t(capped ? "roomExportCapped" : "roomExportDone",
        { count, name }) + (dmCount
          ? ` ${t("roomExportDmNote", { count: dmCount })}` : ""));
    } catch (e) {
      announce(t("roomExportFail", { error: friendly(e) }));
    } finally {
      exportBusy = false;
      buttons.forEach((b) => { b.disabled = false; });
    }
  }
  // Import-to-room state: `done` + stable client ids make a retry
  // after a mid-import failure continue, never double-post.
  let importState: { parsed: ChatImport; session: string;
    done: number; busy: boolean } | null = null;
  // Pick sequence: a slow first file must not overwrite the
  // preview of a second file picked after it.
  let importPickSeq = 0;
  async function importIntoRoom() {
    if (importState?.busy) { announce(t("roomImportBusy")); return; }
    if (!importState) return;
    const entry = active();
    if (!entry || isClosed() || !myCan("canPost")) {
      announce(t("roomImportBlocked"));
      return;
    }
    const state = importState;
    const { parsed, session } = state;
    const total = parsed.messages.length;
    const remaining = total - state.done;
    const yes = await askModal({
      title: t("roomImportConfirmTitle"),
      body: t("roomImportConfirmBody", {
        count: remaining, room: parsed.room || "?",
        title: displayTitle(entry),
      }) + (parsed.dmSkipped
        ? ` ${t("roomImportDmSkipped", { count: parsed.dmSkipped })}`
        : ""),
      confirmLabel: t("roomImportToRoom", { count: remaining }),
    });
    if (yes === null || importState !== state) return;
    if (active() !== entry) { announce(t("roomImportBlocked")); return; }
    state.busy = true;
    // Imported history echoing back through poll/background checks
    // must never notify; suppression outlasts the import a little
    // so a slow poll cannot race past the end of it.
    suppressNotifyKey = entryKey(entry);
    suppressNotifyUntil = Date.now() + 10 * 60 * 1000;
    const btn = importPreview.querySelector<HTMLButtonElement>(".room-import-go");
    if (btn) btn.disabled = true;
    try {
      for (let i = state.done; i < total; i++) {
        await rpc(store, "roomchat_post", {
          ...auth(entry),
          p_body: importedMessageBody(parsed.messages[i], getUiLanguage()),
          p_reply_to: null,
          // Stable per file+room+importer: retrying after a
          // failure continues, and re-importing the same file
          // into the same room cannot double-post.
          p_client_id: importClientId(
            entry.room, entry.name, session, i),
        });
        state.done = i + 1;
        if (state.done % 10 === 0 || state.done === total) {
          status(t("roomImportPosting",
            { done: state.done, total }));
        }
      }
      announce(t("roomImportPosted", { count: total }) +
        (parsed.dmSkipped
          ? ` ${t("roomImportDmSkipped", { count: parsed.dmSkipped })}`
          : ""));
      importState = null;
      importPreview.classList.add("hidden");
      importPreview.innerHTML = "";
      await poll(true);
      const box = $("room-messages");
      box.scrollTop = box.scrollHeight;
    } catch (e) {
      announce(t("roomImportPostFail", {
        done: state.done, total, error: friendly(e),
      }));
      if (btn) {
        btn.disabled = false;
        btn.textContent = t("roomImportToRoom",
          { count: total - state.done });
      }
    } finally {
      state.busy = false;
      // Import over: keep only a short grace for in-flight polls,
      // then real agent messages notify again as usual.
      suppressNotifyUntil = Math.min(
        suppressNotifyUntil, Date.now() + 30 * 1000);
    }
  }
  function showImportPreview(parsed: ChatImport, fileHash: string) {
    importState = { parsed, session: fileHash, done: 0, busy: false };
    importPreview.innerHTML = "";
    const head = document.createElement("p");
    head.className = "note";
    // Honest counts: the file total, how many rows are actually
    // shown, and whether the load cap cut the file short.
    const shown = Math.min(100, parsed.messages.length);
    head.textContent = t("roomImportOk", {
      count: parsed.total,
      room: parsed.room
        ? t("roomImportRoomSuffix", { room: parsed.room }) : "",
    }) + (shown < parsed.total
      ? ` ${t("roomImportShowing", { shown, total: parsed.total })}` : "")
      + (parsed.truncated
        ? ` ${t("roomImportCapped", { stored: parsed.messages.length })}`
        : "")
      + (parsed.dmSkipped
        ? ` ${t("roomImportDmSkipped", { count: parsed.dmSkipped })}`
        : "");
    const list = document.createElement("div");
    list.className = "room-import-list";
    for (const m of parsed.messages.slice(0, 100)) {
      const row = document.createElement("div");
      row.className = "room-msg";
      const who = document.createElement("strong");
      who.textContent = m.from;
      const when = document.createElement("span");
      when.textContent = m.created_at ? ` · ${m.created_at}` : "";
      const body = document.createElement("div");
      body.className = "room-msg-body";
      // Quote, body and media all: hiding any of them made the
      // preview claim less than the file holds.
      body.textContent = [
        m.replyTo ? `↩ #${m.replyTo}` : "",
        m.body,
        m.mediaName ? `📎 ${m.mediaName}${m.mediaSize
          ? ` (${[m.mediaMime, formatBytes(m.mediaSize)]
              .filter(Boolean).join(", ")})` : ""}` : "",
      ].filter(Boolean).join("\n");
      row.append(who, when, body);
      list.appendChild(row);
    }
    const go = document.createElement("button");
    go.className = "btn btn-primary room-import-go";
    go.type = "button";
    go.textContent = t("roomImportToRoom", { count: parsed.messages.length });
    go.disabled = parsed.messages.length === 0;
    go.addEventListener("click", () => { void importIntoRoom(); });
    const close = document.createElement("button");
    close.className = "mini-btn";
    close.type = "button";
    close.textContent = t("roomImportClose");
    close.addEventListener("click", () => {
      if (importState?.busy) return;
      importState = null;
      importPreview.classList.add("hidden");
    });
    const actions = document.createElement("div");
    actions.className = "room-import-actions";
    actions.append(go, close);
    importPreview.append(head, list, actions);
    importPreview.classList.remove("hidden");
  }
  importInput.addEventListener("change", async () => {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (!file) return;
    if (importState?.busy) { announce(t("roomImportBusy")); return; }
    const pickSeq = ++importPickSeq;
    status(t("roomImportReading"));
    // A failed pick must not leave the previous file's preview on
    // screen reading as this file's result.
    const fail = (key: "roomImportTooBig" | "roomImportBad" |
      "roomImportEmpty" | "roomImportReadFail") => {
      if (pickSeq !== importPickSeq) return;
      importPreview.classList.add("hidden");
      importPreview.innerHTML = "";
      announce(t(key));
    };
    if (file.size > 25 * 1024 * 1024) { fail("roomImportTooBig"); return; }
    let text: string;
    try {
      text = await file.text();
    } catch {
      fail("roomImportReadFail");
      return;
    }
    if (pickSeq !== importPickSeq) return;
    const parsed = parseChatImport(text);
    if (!parsed) { fail("roomImportBad"); return; }
    if (!parsed.total) { fail("roomImportEmpty"); return; }
    // Canonical-content hash keys the stable import client ids:
    // the same history re-imported into the same room posts
    // nothing twice, whether it arrives as the .md or the .json
    // export of that history.
    const canonical = JSON.stringify([parsed.room, parsed.messages]);
    const fileHash = (await sha256Hex(
      new TextEncoder().encode(canonical).buffer as ArrayBuffer)).slice(0, 24);
    if (pickSeq !== importPickSeq || importState?.busy) return;
    showImportPreview(parsed, fileHash);
    announce(t("roomImportOk", {
      count: parsed.total,
      room: parsed.room
        ? t("roomImportRoomSuffix", { room: parsed.room }) : "",
    }));
  });
  for (const [label, fn] of [
    ["roomExportJson", () => void exportRoomChat("json")],
    ["roomExportMd", () => void exportRoomChat("md")],
    ["roomImportChat", () => importInput.click()],
  ] as const) {
    const btn = document.createElement("button");
    btn.className = "mini-btn";
    btn.type = "button";
    btn.dataset.i18n = label;
    btn.textContent = t(label);
    btn.addEventListener("click", fn);
    exportBar.appendChild(btn);
  }
  if (chatCard) {
    // Export/import sit in the chat head beside the title: as
    // their own row above the messages they ate a full line of
    // the room's height (Dre screenshot 2026-12-24, cramped).
    const menu = document.createElement("details");
    menu.className = "room-head-menu";
    const menuBtn = document.createElement("summary");
    menuBtn.className = "mini-btn";
    menuBtn.textContent = "⋯";
    menuBtn.setAttribute("aria-label", t("roomHeadMenu"));
    menu.appendChild(menuBtn);
    menu.appendChild(exportBar);
    menu.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest("button")) {
        menu.removeAttribute("open");
      }
    });
    // Adversarial: an open dropdown must not linger over the
    // bubbles — outside click and Escape both close it.
    document.addEventListener("click", (ev) => {
      if (menu.open && !menu.contains(ev.target as Node)) {
        menu.removeAttribute("open");
      }
    });
    menu.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && menu.open) {
        menu.removeAttribute("open");
        menuBtn.focus();
      }
    });
    chatCard.querySelector(".room-chat-head")?.appendChild(menu);
    chatCard.insertBefore(importPreview, $("room-messages"));
    chatCard.appendChild(importInput);
  }

  $("room-send").addEventListener("click", () => { void sendRoom(); });
  ($("room-input") as HTMLTextAreaElement).addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendRoom(); }
  });


  // ---- agent setup: tick account, copy one instruction -------
  // Musetalk pattern: agents poll `check` on a schedule from
  // inside their own Muse. The app only creates the member and
  // prepares the one-paste setup text. Auto-invite (create-room
  // checklist) may type that exact text into the account's own
  // main chat, draft-empty only; capturing DOM replies stays
  // retired (that bridge false-doned live).
  let bridgeMutating: Promise<void> = Promise.resolve();
  const recentByRoom = new Map<string, RoomMessage[]>();
  const bridgeStatus = (m: string) => { $("room-bridge-status").textContent = m; };
  const tokenFromLink = (link?: string): string => {
    if (!link) return "";
    try { return new URL(link).searchParams.get("token") || ""; } catch { return ""; }
  };
  const bridgeNameFor = (
    entry: RoomEntry, accountName: string, accountId?: string,
  ): string => {
    const stored = accountId ? bridgeCfg(entry).memberNames[accountId] : "";
    if (stored) return stored;
    let name = bridgeMemberName(accountName);
    const clash = entry === active()
      ? members.find((m) => m.name === name && !m.revoked) : undefined;
    if (name === entry.name || clash) {
      name = `${name}-agent`.slice(0, 64);
    }
    return name;
  };
  const rememberBridgeName = (entry: RoomEntry, accountId: string, name: string) => {
    const cfg = bridgeCfg(entry);
    if (cfg.memberNames[accountId] !== name) {
      saveBridge(entry, { ...cfg, memberNames: { ...cfg.memberNames, [accountId]: name } });
    }
  };
  async function ensureBridgeMember(
    entry: RoomEntry, account: { id: string; name: string },
  ): Promise<{ name: string; token: string; rotatedExisting?: boolean }> {
    const name = bridgeNameFor(entry, account.name, account.id);
    const stored = tokenFromLink(ownValue(entry.links, name));
    if (stored) {
      try {
        // Presence is read-only: a heartbeat here would wipe the
        // installed poller's "polling" note and make it look dead.
        await rpc(store, "roomchat_presence", {
          p_room: entry.room, p_name: name, p_token: stored,
        });
        rememberBridgeName(entry, account.id, name);
        return { name, token: stored };
      } catch { /* re-add / rotate below */ }
    }
    try {
      const data = await rpc(store, "roomchat_add_member",
        { ...auth(entry), p_member_name: name, p_role: "agent" }) as { token: string };
      if (!data?.token) throw new Error("no token returned");
      setOwn(entry.links, name, inviteLink(entry, name, data.token)); persist();
      rememberBridgeName(entry, account.id, name); membersSig = "";
      return { name, token: data.token };
    } catch (e) {
      if (!/already exists/i.test(e instanceof Error ? e.message : String(e))) throw e;
      const data = await rpc(store, "roomchat_rotate_token",
        { ...auth(entry), p_member_name: name }) as { token?: string; new_token?: string };
      const token = data?.token || data?.new_token || "";
      if (!token) throw new Error("no token returned");
      setOwn(entry.links, name, inviteLink(entry, name, token)); persist();
      rememberBridgeName(entry, account.id, name); membersSig = "";
      return { name, token, rotatedExisting: true };
    }
  }
  const bridgeNames = (entry: RoomEntry) =>
    seatedAccounts(entry).map((a) => a.name).join(", ");
  function bridgeStatusLine(entry: RoomEntry) {
    const seated = seatedAccounts(entry);
    bridgeStatus(seated.length
      ? t("roomSetupOn", { names: bridgeNames(entry) })
      : t("roomSetupOff"));
  }
  // Per room+account auto-invite outcome, so the tick card can
  // say sent/failed honestly instead of always offering copy.
  const autoInviteState = new Map<string,
    { state: "sending" | "sent" | "failed"; reason: string }>();
  const autoInviteKey = (entry: RoomEntry, id: string) =>
    `${entry.room}:${id}`;
  let bridgeSig = "";
  function renderBridge() {
    const entry = active();
    const box = $("room-bridge-accounts");
    const cfg = entry ? bridgeCfg(entry)
      : { on: false, accountIds: [], cursor: 0, memberNames: {} };
    const nonOwner = !!entry && !!role() && role() !== "owner";
    const blocked = !entry || nonOwner || isClosed();
    const sig = JSON.stringify([entry?.room, cfg.accountIds, blocked,
      getUiLanguage(), getAccounts().map((x) => [x.id, x.name, x.sleeping]),
      entry ? cfg.accountIds.map((id) => ownValue(entry.links, cfg.memberNames[id] || "")) : [],
      entry ? cfg.accountIds.map((id) => autoInviteState.get(autoInviteKey(entry, id))) : []]);
    if (sig === bridgeSig) return;
    bridgeSig = sig;
    const seenNames = new Set<string>();
    box.innerHTML = getAccounts().map((acct) => {
      const memberName = entry ? bridgeNameFor(entry, acct.name, acct.id) : bridgeMemberName(acct.name);
      const duplicate = seenNames.has(memberName); seenNames.add(memberName);
      const checked = cfg.accountIds.includes(acct.id);
      const disabled = duplicate || (blocked && !checked);
      const note = duplicate ? ` (${t("roomBridgeDuplicate")})`
        : acct.sleeping ? ` (${t("roomBridgeSleeping")})` : "";
      const link = (entry ? ownValue(entry.links, memberName) : undefined) || "";
      const invite = entry ? autoInviteState.get(autoInviteKey(entry, acct.id)) : undefined;
      const card = checked && link
        ? invite?.state === "sending"
          ? `<div class="room-setup-card"><p class="note">${esc(t("roomAutoInviteSending", { name: acct.name }))}</p></div>`
          : invite?.state === "sent"
            ? `<div class="room-setup-card"><p class="note">${esc(t("roomAutoInviteSentOne", { name: acct.name }))}</p>` +
              `<button class="mini-btn" type="button" data-setup-copy="${esc(acct.id)}">${esc(t("roomAutoInviteCopyFallback"))}</button></div>`
            : invite?.state === "failed"
              ? `<div class="room-setup-card"><p class="note">${esc(t("roomAutoInviteFailedOne", { name: acct.name, reason: invite.reason }))}</p>` +
                `<button class="btn btn-primary" type="button" data-setup-resend="${esc(acct.id)}">${esc(t("roomAutoInviteResend"))}</button> ` +
                `<button class="mini-btn" type="button" data-setup-copy="${esc(acct.id)}">${esc(t("roomAutoInviteCopyFallback"))}</button></div>`
              : `<div class="room-setup-card"><p class="note">${esc(t("roomSetupChoice", { name: acct.name }))}</p>` +
                `<button class="btn btn-primary" type="button" data-setup-resend="${esc(acct.id)}">${esc(t("roomAutoInviteSend"))}</button> ` +
                `<button class="mini-btn" type="button" data-setup-copy="${esc(acct.id)}">${esc(t("roomAutoInviteCopyFallback"))}</button></div>`
        : checked ? `<div class="room-setup-card"><p class="note">${esc(t("roomSetupPreparing"))}</p></div>` : "";
      return `<div><label class="room-bridge-row"><input type="checkbox" data-bridge-account="${esc(acct.id)}"` +
        `${checked ? " checked" : ""}${disabled ? " disabled" : ""}> ${esc(acct.name)}${note}</label>${card}</div>`;
    }).join("");
    if (!entry) bridgeStatus(t("roomNeedRoom"));
    else if (nonOwner) bridgeStatus(t("roomBridgeOwnerOnly"));
    else if (isClosed()) bridgeStatus(t("roomBridgeClosed"));
    else if (!bridgeMutatingBusy) bridgeStatusLine(entry);
  }
  let bridgeMutatingBusy = false;
  function bridgeMutate(fn: () => Promise<void>) {
    bridgeMutating = bridgeMutating.then(async () => {
      bridgeMutatingBusy = true;
      try { await fn(); } finally {
        bridgeMutatingBusy = false; bridgeSig = ""; membersSig = ""; renderAll();
      }
    });
    return bridgeMutating;
  }
  async function autoSendSetup(entry: RoomEntry, accountId: string) {
    const account = getAccounts().find((x) => x.id === accountId);
    if (!account) return;
    const name = bridgeNameFor(entry, account.name, account.id);
    const link = ownValue(entry.links, name) || "";
    const key = autoInviteKey(entry, accountId);
    if (!link) {
      autoInviteState.set(key, { state: "failed", reason: t("roomSetupPreparing") });
      bridgeSig = ""; renderBridge(); return;
    }
    autoInviteState.set(key, { state: "sending", reason: "" });
    bridgeSig = ""; renderBridge();
    bridgeStatus(t("roomAutoInviteSending", { name: account.name }));
    const outcome = await runAutoInvite(window, [{ accountId,
      text: setupInstruction(name, link, getUiLanguage(), "both") }]);
    if (outcome.invited.includes(accountId)) {
      autoInviteState.set(key, { state: "sent", reason: "" });
      announce(t("roomAutoInviteSentOne", { name: account.name }));
    } else {
      const f = outcome.failed.find((x) => x.id === accountId);
      const reason = f?.code === "not-verified"
        ? t("roomAutoInviteUnverified", { count: 1 })
        : (f?.error || f?.code || outcome.status);
      autoInviteState.set(key, { state: "failed", reason });
      announce(t("roomAutoInviteFailedOne", { name: account.name, reason }));
    }
    bridgeSig = ""; renderBridge();
  }
  async function seatAccount(entry: RoomEntry, accountId: string, autoSend = false) {
    const account = getAccounts().find((x) => x.id === accountId);
    if (!account) return;
    bridgeStatus(t("roomBridgePreparing", { name: account.name }));
    const ensured = await ensureBridgeMember(entry, account);
    const cfg = bridgeCfg(entry);
    saveBridge(entry, { ...cfg, on: true,
      accountIds: [...new Set([...cfg.accountIds, accountId])] });
    announce(ensured.rotatedExisting
      ? t("roomSetupRotated", { name: account.name })
      : t("roomSetupAdded", { name: account.name }));
    if (autoSend) await autoSendSetup(entry, accountId);
  }
  async function unseatAccount(entry: RoomEntry, accountId: string) {
    const account = getAccounts().find((x) => x.id === accountId);
    const cfg = bridgeCfg(entry);
    if (account) {
      const name = bridgeNameFor(entry, account.name, account.id);
      try {
        await rpc(store, "roomchat_remove_member",
          { ...auth(entry), p_member_name: name });
      } catch (e) {
        if (!/not found|no such|unknown member/i.test(
            e instanceof Error ? e.message : String(e))) throw e;
      }
    }
    const accountIds = cfg.accountIds.filter((id) => id !== accountId);
    autoInviteState.delete(autoInviteKey(entry, accountId));
    saveBridge(entry, { ...cfg, accountIds, on: accountIds.length > 0 });
    if (account) announce(t("roomBridgeRemoved", { name: account.name }));
  }
  $("room-bridge-accounts").addEventListener("change", (ev) => {
    const box = (ev.target as HTMLElement).closest<HTMLInputElement>("[data-bridge-account]");
    const entry = active();
    if (!box || !entry) return;
    const accountId = box.dataset.bridgeAccount || "";
    void bridgeMutate(async () => {
      try {
        if (box.checked) await seatAccount(entry, accountId);
        else {
          // Unticking kills the member token: an installed poller
          // stops silently. One confirm keeps a stray click from
          // doing that; cancel restores the tick.
          const account = getAccounts().find((x) => x.id === accountId);
          const yes = await askModal({
            title: t("roomUnseatTitle", { name: account?.name ?? "" }),
            body: t("roomUnseatBody"),
            confirmLabel: t("roomUnseatConfirm"), danger: true,
          });
          if (yes === null) { bridgeSig = ""; renderBridge(); return; }
          await unseatAccount(entry, accountId);
        }
      } catch (e) { noteActionError(e); }
      bridgeStatusLine(entry); void poll(true);
    });
  });
  $("room-bridge-accounts").addEventListener("click", (ev) => {
    const resend = (ev.target as HTMLElement).closest<HTMLElement>("[data-setup-resend]");
    const entry0 = active();
    if (resend && entry0) {
      void bridgeMutate(async () => {
        await autoSendSetup(entry0, resend.dataset.setupResend || "");
      });
      return;
    }
    const btn = (ev.target as HTMLElement).closest<HTMLElement>("[data-setup-copy]");
    const entry = active();
    if (!btn || !entry) return;
    const account = getAccounts().find((x) => x.id === btn.dataset.setupCopy);
    if (!account) return;
    const name = bridgeNameFor(entry, account.name, account.id);
    const link = ownValue(entry.links, name) || "";
    if (!link) { announce(t("roomSetupPreparing")); return; }
    void copyText(setupInstruction(name, link, getUiLanguage(), "both"))
      .then((ok) => announce(ok
        ? t("roomSetupCopied", { name: account.name })
        : t("roomSetupCopyFailed")));
  });

  // Generic AI agent, two honest paths. (1) Model endpoint:
  // any OpenAI-compatible endpoint (local/LAN/cloud) via
  // roomchat/agent/ai-worker.mjs; the API key is an optional
  // placeholder the owner fills in locally — it never enters
  // this app, the repo, or chat, and keyless local endpoints
  // get no key in the command at all. (2) Full agent: an agent
  // with its own tools/memory (e.g. a CLI agent) copies the
  // normal setup text and installs its own standby + backup
  // via the roomchat CLI wait/check (SKILL.md). Neither path
  // claims the other: an endpoint only exists if that agent
  // really exposes one.
  const AI_PRESETS: Record<string, { url: string; key: boolean }> = {
    local: { url: "http://127.0.0.1:8080/v1", key: false },
    lan: { url: "http://192.168.1.10:8080/v1", key: false },
    cloud: { url: "https://api.example.com/v1", key: true },
  };
  const aiPath = () =>
    ($("room-ai-path") as HTMLSelectElement).value === "agent"
      ? "agent" : "endpoint";
  const renderAiPath = () => {
    const agent = aiPath() === "agent";
    $("room-ai-endpoint-fields").classList.toggle("hidden", agent);
    $("room-ai-agent-hint").classList.toggle("hidden", !agent);
  };
  $("room-ai-path").addEventListener("change", renderAiPath);
  renderAiPath();
  document.querySelectorAll<HTMLButtonElement>("[data-ai-preset]")
    .forEach((btn) => btn.addEventListener("click", () => {
      const preset = AI_PRESETS[btn.dataset.aiPreset ?? ""];
      if (!preset) return;
      // Example address only; host/port/model stay the owner's.
      ($("room-ai-endpoint") as HTMLInputElement).value = preset.url;
      ($("room-ai-key") as HTMLInputElement).checked = preset.key;
      ($("room-ai-model") as HTMLInputElement).focus();
    }));
  let aiAdding = false;
  async function addAiAgent() {
    if (aiAdding) return; // double click must not rotate twice
    const entry = active();
    if (!entry) { announce(t("roomNeedRoom")); return; }
    const name = ($("room-ai-name") as HTMLInputElement).value.trim();
    const path = aiPath();
    const endpoint = ($("room-ai-endpoint") as HTMLInputElement).value.trim();
    const model = ($("room-ai-model") as HTMLInputElement).value.trim();
    const keyNeeded = ($("room-ai-key") as HTMLInputElement).checked;
    if (!NAME_RE.test(name) ||
        (path === "endpoint" && (!endpoint || !model ||
          endpoint.length > 500 || model.length > 200 ||
          /[\s\u0000-\u001f]/.test(endpoint) ||
          /[\s\u0000-\u001f]/.test(model)))) {
      announce(t("roomAiInvalid")); return;
    }
    if (path === "endpoint") {
      try {
        // Mirror the worker exactly, before a member exists:
        // a key/query/fragment in the URL would land in shell
        // history and logs, and the worker refuses it anyway.
        const u = new URL(endpoint);
        if (!/^https?:$/.test(u.protocol) || u.username ||
            u.password || u.search || u.hash) {
          throw new Error("bad endpoint");
        }
      } catch { announce(t("roomAiInvalid")); return; }
    }
    // Shell-escape every interpolated value: a quote in the form
    // must never break out of the copied command.
    const shq = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
    const btn = $("room-ai-add") as HTMLButtonElement;
    aiAdding = true; btn.disabled = true;
    try {
      const data = await rpc(store, "roomchat_add_member",
        { ...auth(entry), p_member_name: name, p_role: "agent" }) as
        { token?: string };
      if (!data?.token) throw new Error("no token returned");
      // Re-adding an existing name rotates its token: the old
      // setup/worker stops working, and that must be said.
      const rotated = Boolean(ownValue(entry.links, name));
      const link = withSetupMode(inviteLink(entry, name, data.token), "both");
      setOwn(entry.links, name, link); persist(); membersSig = "";
      const lang = getUiLanguage() === "id" ? "id" : "en";
      const text = path === "agent"
        ? setupInstruction(name, link, lang, "both")
        : `ROOM_INVITE=${shq(link)} AI_BASE_URL=${shq(endpoint)} ` +
          `AI_MODEL=${shq(model)}` +
          (keyNeeded
            ? ` AI_API_KEY='${lang === "id" ? "ISI-KEY-KAMU" : "YOUR-API-KEY"}'`
            : "") +
          ` node ai-worker.mjs --both` +
          (lang === "id"
            ? `  # ambil ai-worker.mjs dari roomchat/agent/ di repo Muse Deck`
            : `  # get ai-worker.mjs from roomchat/agent/ in the Muse Deck repo`);
      const ok = await copyText(text);
      // Copy failure never echoes the setup: it carries the
      // member token. A fresh Add rotates and copies again.
      announce(ok
        ? t(path === "agent" ? "roomAiAgentCopied" : "roomAiCopied",
            { name }) +
          (rotated ? ` ${t("roomSetupRotated", { name })}` : "")
        : t("roomAiCopyFailed"));
      void poll(true);
    } catch (e) { noteActionError(e); }
    finally { aiAdding = false; btn.disabled = false; }
  }
  $("room-ai-add").addEventListener("click", () => void addAiAgent());

  document.getElementById("room-advanced")?.addEventListener("toggle", () => {
    membersSig = "";
    renderMembers();
  });

  // Scenario starters fill (never send, never overwrite a draft).
  const renderScenarios = () => { renderComposer(); };
  $("room-quote-cancel").addEventListener("click", () => {
    replyTo = null;
    renderComposer();
    ($("room-input") as HTMLTextAreaElement).focus();
  });
  renderScenarios();

  // ---- desktop room UI: rail, slim header, drawer, composer ----
  // Everything below is injected from here (index.html untouched):
  // a permanent room rail, stacked-avatar header, status strip,
  // member/task drawer, composer target dropdown + @mention
  // autocomplete, and the create-room checklist modal. Pure
  // decisions live in the view-model helpers above.
  function switchRoom(key: string) {
    if (!key) return;
    if (key === store.active) {
      // Re-tapping the open room lands on its first unread.
      const entry = active();
      if (entry) {
        markRoomRead(entry, true);
        applyUnreadMarker(entry);
      }
      return;
    }
    if (!store.rooms.some((e) => entryKey(e) === key)) return;
    closeMention();
    store.active = key;
    persist();
    const entry = active();
    if (entry) markRoomRead(entry, true);
    resetRoomView();
    renderAll();
    void poll(true);
  }

  const roomGrid = typeof document.querySelector === "function"
    ? document.querySelector(".room-grid") : null;
  if (roomGrid && !document.getElementById("room-rail")) {
    const rail = document.createElement("aside");
    rail.id = "room-rail";
    rail.className = "room-rail";
    rail.setAttribute("aria-label", t("roomRailTitle"));
    roomGrid.classList.add("room-grid-rail");
    roomGrid.prepend(rail);
    rail.addEventListener("click", (ev) => {
      const el = ev.target as HTMLElement;
      if (el.closest("[data-rail-new]")) { openCreateModal(); return; }
      const btn = el.closest<HTMLButtonElement>("[data-rail-key]");
      if (btn) switchRoom(btn.dataset.railKey ?? "");
    });
  }
  function renderRoomRail() {
    const rail = document.getElementById("room-rail");
    if (!rail) return;
    const unreadByKey: Record<string, number> = {};
    for (const e of store.rooms) {
      unreadByKey[entryKey(e)] =
        notifyStore.rooms[entryKey(e)]?.unread ?? 0;
    }
    const items = roomRailModel(store.rooms, store.active,
      unreadByKey, memberCounts);
    const focusedKey = (document.activeElement as HTMLElement | null)
      ?.dataset?.railKey;
    rail.setAttribute("aria-label", t("roomRailTitle"));
    rail.innerHTML =
      `<div class="room-rail-head"><strong>${esc(t("roomRailTitle"))}</strong>` +
      `<button class="mini-btn" type="button" data-rail-new="1">${esc(t("roomRailNew"))}</button></div>` +
      (items.length ? items.map((item) =>
        `<button class="room-rail-item${item.active ? " active" : ""}" type="button" ` +
        `data-rail-key="${esc(item.key)}" aria-current="${item.active}" ` +
        `title="${esc(item.title)}">` +
        `<span class="room-rail-name">${esc(item.title)}</span>` +
        `<span class="room-rail-badges">` +
        (item.memberCount !== null
          ? `<span class="room-rail-badge room-rail-badge-members" title="${esc(t("roomRailMembers", { count: item.memberCount }))}">👥 ${item.memberCount}</span>` : "") +
        (item.unreadLabel
          ? `<span class="room-rail-badge room-rail-badge-unread">${esc(item.unreadLabel)}</span>` : "") +
        (item.closed
          ? `<span class="room-rail-badge room-badge-closed">${esc(t("roomClosedBadge"))}</span>` : "") +
        `</span></button>`).join("")
        : `<p class="note room-empty-note">${esc(t("roomRailEmpty"))}</p>`);
    // A poll re-render must not drop keyboard focus mid-tab.
    if (focusedKey) {
      // entryKey contains a newline: match by dataset, never by
      // building a selector string out of it.
      [...rail.querySelectorAll<HTMLButtonElement>("[data-rail-key]")]
        .find((b) => b.dataset.railKey === focusedKey)?.focus();
    }
  }

  /** Slim header: stacked accent avatars + honest counts, in the
   *  #room-members line (full names stay in the drawer + titles). */
  function renderHeadSummary(
    presenceOf: (m: MemberInfo) => MemberPresence,
  ) {
    const box = document.getElementById("room-members");
    if (!box) return;
    const live = members.filter((m) => !m.revoked);
    if (!live.length) { box.innerHTML = ""; return; }
    const summary = headerPresenceSummary(live.map((m) => ({
      revoked: false, presence: presenceOf(m),
    })));
    const shown = live.slice(0, 6);
    const stack = shown.map((m) =>
      `<span class="room-stack-avatar" style="--agent-hue:${agentAccentHue(m.name)}" ` +
      // presenceOf forces my own seat ready; the raw label would
      // call me offline in the tooltip while the summary counts
      // me ready.
      `title="${esc(`${m.name} · ${presenceOf(m) === "ready" && memberPresence(m) !== "ready" ? t("roomReady") : memberPresenceLabel(m)}`)}">${esc(agentInitials(m.name))}</span>`,
    ).join("") + (live.length > shown.length
      ? `<span class="room-stack-avatar room-stack-more">+${live.length - shown.length}</span>` : "");
    const parts = [t("roomHeadSummary", { count: summary.total })];
    if (summary.ready) parts.push(t("roomHeadReady", { count: summary.ready }));
    if (summary.polling) parts.push(t("roomHeadPolling", { count: summary.polling }));
    if (summary.listening) parts.push(`${memberPresenceMark("listening")} ${summary.listening}`);
    if (summary.stalled) parts.push(`${memberPresenceMark("stalled")} ${summary.stalled}`);
    if (summary.online) parts.push(`${memberPresenceMark("online")} ${summary.online}`);
    if (summary.offline) parts.push(t("roomHeadOffline", { count: summary.offline }));
    box.innerHTML =
      `<span class="room-avatar-stack" aria-hidden="true">${stack}</span>` +
      `<span class="room-head-summary">${esc(parts.join(" · "))}</span>`;
    box.title = live.map((m) =>
      `${memberPresenceMark(presenceOf(m))} ${m.name}`).join("   ");
  }

  // Status strip + member/task drawer behind one header button.
  // The drawer physically moves the existing member/task cards
  // (ids + delegated listeners intact) and puts them back on
  // close, so the side panel and tour targets never duplicate.
  let drawerOpen = false;
  const drawerPlaceholders = new Map<string, HTMLElement>();
  function drawerCard(cls: string): HTMLElement | null {
    return typeof document.querySelector === "function"
      ? document.querySelector<HTMLElement>(`.${cls}`) : null;
  }
  function setDrawer(open: boolean) {
    const drawer = document.getElementById("room-member-drawer");
    const toggle = document.getElementById("room-panel-toggle");
    if (!drawer || !toggle) return;
    drawerOpen = open;
    drawer.classList.toggle("hidden", !open);
    toggle.setAttribute("aria-expanded", String(open));
    for (const cls of ["room-card-members", "room-card-tasks"]) {
      const card = drawerCard(cls);
      if (!card) continue;
      if (open) {
        if (!drawerPlaceholders.has(cls)) {
          const mark = document.createElement("span");
          mark.className = "hidden";
          mark.dataset.drawerPlaceholder = cls;
          card.before(mark);
          drawerPlaceholders.set(cls, mark);
        }
        drawer.appendChild(card);
      } else {
        const mark = drawerPlaceholders.get(cls);
        if (mark?.isConnected) mark.after(card);
      }
    }
    if (open) {
      membersSig = ""; tasksSig = "";
      renderMembers(); renderTasks();
    }
  }
  function renderStatusStrip() {
    const strip = document.getElementById("room-status-strip");
    const toggle = document.getElementById("room-panel-toggle");
    if (toggle) {
      toggle.textContent = t("roomPanelToggle");
      toggle.setAttribute("aria-label", t("roomPanelToggle"));
    }
    if (!strip) return;
    const entry = active();
    const parts: string[] = [
      t(connState === "ok" ? "roomConnPillOk"
        : connState === "saved" ? "roomConnPillSaved"
        : connState === "bad" ? "roomConnPillBad" : "roomConnPillOff"),
    ];
    if (entry) {
      parts.push(t("roomStripMode",
        { mode: modeLabel(entry.mode).split(" — ")[0] }));
      if (entry.mode === "chain" && info?.turn) {
        parts.push(t("roomTurnNow", { name: info.turn }));
      }
      if (entry.mode === "single" && info?.designated) {
        parts.push(t("roomDesignatedNow", { name: info.designated }));
      }
      const commanderName = info?.commander ||
        members.find((m) => m.isCommander && !m.revoked)?.name;
      if (commanderName) {
        parts.push(t("roomCommanderNow", { name: commanderName }));
      }
      const openTasks = tasks.filter((x) => x.status !== "done").length;
      if (openTasks) parts.push(t("roomStripTasks", { count: openTasks }));
      if (isClosed()) parts.push(t("roomStripClosed"));
      if (schemaOutdated) parts.push(t("roomSchemaOutdated"));
    }
    strip.textContent = parts.join(" · ");
  }
  {
    const card = typeof document.querySelector === "function"
      ? document.querySelector(".room-chat-card") : null;
    const head = card?.querySelector(".room-chat-head");
    if (card && head && !document.getElementById("room-status-strip")) {
      const toggle = document.createElement("button");
      toggle.id = "room-panel-toggle";
      toggle.className = "mini-btn room-panel-toggle";
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-controls", "room-member-drawer");
      toggle.textContent = t("roomPanelToggle");
      toggle.addEventListener("click", () => setDrawer(!drawerOpen));
      head.appendChild(toggle);
      // No status-strip row (connected/mode/turn): that info
      // lives in the one-line header summary / drawer.
      const drawer = document.createElement("div");
      drawer.id = "room-member-drawer";
      drawer.className = "room-member-drawer hidden";
      const closeRow = document.createElement("div");
      closeRow.className = "room-drawer-head";
      const closeBtn = document.createElement("button");
      closeBtn.className = "mini-btn";
      closeBtn.type = "button";
      closeBtn.textContent = `✕ ${t("roomPanelClose")}`;
      closeBtn.addEventListener("click", () => {
        setDrawer(false);
        document.getElementById("room-panel-toggle")?.focus();
      });
      closeRow.appendChild(closeBtn);
      drawer.appendChild(closeRow);
      head.after(drawer);
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && drawerOpen &&
            document.getElementById("room-create-modal-backdrop")
              ?.classList.contains("hidden") !== false) {
          setDrawer(false);
        }
      });
    }
  }

  // Composer target dropdown: Room / DM peer / @mention in room.
  // Mention is one-shot (inserts @name, value returns to Room) so
  // the dropdown never claims a target the send path ignores.
  let targetSig = "";
  function renderComposerTarget() {
    const sel = document.getElementById("room-composer-target") as
      HTMLSelectElement | null;
    if (!sel) return;
    const entry = active();
    const ch = channelOf(entry);
    if (ch.kind === "dm") closeMention();
    const mentionBlocked = !entry || isClosed() ||
      role() === "observer" || !myCan("canPost");
    const targets = composerTargets(members, entry?.name ?? "",
      { myCanDm: myCan("canDm") }).map((x) =>
        x.kind === "mention" && mentionBlocked
          ? { ...x, disabled: true } : x);
    const desired = ch.kind === "dm" ? `dm:${ch.peer}` : "room";
    const sig = JSON.stringify([targets, desired, getUiLanguage(),
      entry ? entryKey(entry) : ""]);
    sel.disabled = !entry;
    sel.setAttribute("aria-label", t("roomTargetLabel"));
    sel.title = t("roomTargetLabel");
    if (sig === targetSig) {
      if (document.activeElement !== sel && sel.value !== desired) {
        sel.value = desired;
      }
      return;
    }
    // Never rebuild under an open dropdown; the next poll after
    // blur picks the change up.
    if (document.activeElement === sel) return;
    targetSig = sig;
    const label = (x: ComposerTarget) => x.kind === "room"
      ? t("roomTargetRoom")
      : x.kind === "dm"
        ? t(x.reason === "noDm" ? "roomTargetNoDm" : "roomTargetDm",
            { name: x.name })
        : t("roomTargetMention", { name: x.name });
    let html = targets.map((x) =>
      `<option value="${esc(x.value)}"${x.disabled ? " disabled" : ""}>${esc(label(x))}</option>`,
    ).join("");
    if (ch.kind === "dm" &&
        !targets.some((x) => x.value === desired)) {
      // Peer left/revoked while the DM is open: the dropdown
      // still tells the truth about where Send goes.
      html += `<option value="${esc(desired)}">${esc(t("roomTargetDm", { name: ch.peer }))}</option>`;
    }
    sel.innerHTML = html;
    sel.value = desired;
  }
  {
    const composer = typeof document.querySelector === "function"
      ? document.querySelector(".room-composer") : null;
    const field = document.getElementById("room-input");
    if (composer && field &&
        !document.getElementById("room-composer-target")) {
      const sel = document.createElement("select");
      sel.id = "room-composer-target";
      sel.className = "room-composer-target";
      sel.setAttribute("aria-label", t("roomTargetLabel"));
      composer.insertBefore(sel, field);
      sel.addEventListener("change", () => {
        const entry = active();
        const target = parseComposerTarget(sel.value);
        if (!entry || !target) { targetSig = ""; renderComposerTarget(); return; }
        if (target.kind === "room") {
          if (channelOf(entry).kind !== "room") setChannel(null);
          else ($("room-input") as HTMLTextAreaElement).focus();
          return;
        }
        if (target.kind === "dm") {
          const ch = channelOf(entry);
          if (ch.kind === "dm" && ch.peer === target.peer) {
            ($("room-input") as HTMLTextAreaElement).focus();
          } else setChannel(target.peer);
          return;
        }
        // @mention: stay in (or return to) the room channel and
        // insert the tag; sending still goes through roomchat_post.
        const member = members.find((m) => m.name === target.name &&
          !m.revoked && m.role !== "observer");
        if (!member) { targetSig = ""; renderComposerTarget(); return; }
        if (channelOf(entry).kind !== "room") setChannel(null);
        const input = $("room-input") as HTMLTextAreaElement;
        if (input.disabled) { sel.value = "room"; return; }
        const tag = `@${target.name}`;
        if (!new RegExp(`(^|\\s)@${target.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-])`)
            .test(input.value)) {
          const caret = input.selectionStart ?? input.value.length;
          const applied = applyMention(input.value, caret, caret,
            target.name);
          // applyMention replaces an @token; at a bare caret it
          // inserts one — add the separating space it cannot see.
          const before = input.value.slice(0, caret);
          input.value = before && !/\s$/.test(before)
            ? `${before} ${applied.text.slice(caret)}`
            : applied.text;
          const at = input.value.indexOf(tag, Math.max(0, caret - 1));
          input.setSelectionRange(at + tag.length + 1,
            at + tag.length + 1);
          drafts.set(draftKey(entry, { kind: "room" }), input.value);
          fitComposer();
        }
        sel.value = "room";
        input.focus();
      });
    }
  }

  // @mention autocomplete popup (room channel only).
  let mentionState: { items: string[]; index: number;
    start: number; end: number; query: string } | null = null;
  function closeMention() {
    mentionState = null;
    document.getElementById("room-mention-popup")
      ?.classList.add("hidden");
    const field = document.getElementById("room-input");
    field?.setAttribute("aria-expanded", "false");
    field?.removeAttribute("aria-activedescendant");
  }
  function renderMentionPopup() {
    const popup = document.getElementById("room-mention-popup");
    const field = document.getElementById("room-input");
    if (!popup || !field || !mentionState) return;
    const entry = active();
    popup.innerHTML = mentionState.items.map((name, i) => {
      const member = members.find((m) => m.name === name);
      const sub = name === "all" ? t("roomMentionAll")
        : [member?.workRole,
            member ? memberPresenceLabel(member) : ""]
            .filter(Boolean).join(" · ");
      return `<div class="room-mention-item${i === mentionState!.index ? " active" : ""}" ` +
        `role="option" id="room-mention-opt-${i}" ` +
        `aria-selected="${i === mentionState!.index}" data-mention="${esc(name)}">` +
        `<span class="room-stack-avatar" style="--agent-hue:${agentAccentHue(name)}">${esc(agentInitials(name))}</span>` +
        `<span class="room-mention-name">@${esc(name)}</span>` +
        (sub ? `<span class="room-mention-sub">${esc(sub)}</span>` : "") +
        `</div>`;
    }).join("") +
      `<div class="room-mention-hint">${esc(t("roomMentionHint"))}</div>`;
    popup.classList.remove("hidden");
    field.setAttribute("aria-expanded", "true");
    field.setAttribute("aria-activedescendant",
      `room-mention-opt-${mentionState.index}`);
    void entry;
  }
  function updateMention() {
    const entry = active();
    const field = $("room-input") as HTMLTextAreaElement;
    if (!entry || field.disabled || channelOf(entry).kind !== "room") {
      closeMention();
      return;
    }
    const caret = field.selectionStart ?? field.value.length;
    const q = mentionQueryAt(field.value, caret);
    if (!q) { closeMention(); return; }
    const items = mentionCandidates(members, q.query, entry.name);
    if (!items.length) { closeMention(); return; }
    const sameQuery = mentionState?.query === q.query &&
      mentionState?.start === q.start;
    mentionState = { items,
      index: sameQuery
        ? Math.min(mentionState!.index, items.length - 1) : 0,
      start: q.start, end: q.end, query: q.query };
    renderMentionPopup();
  }
  function acceptMention() {
    if (!mentionState) return;
    const entry = active();
    const field = $("room-input") as HTMLTextAreaElement;
    const name = mentionState.items[mentionState.index];
    const applied = applyMention(field.value, mentionState.start,
      mentionState.end, name);
    field.value = applied.text;
    field.setSelectionRange(applied.caret, applied.caret);
    if (entry) {
      drafts.set(draftKey(entry, channelOf(entry)), field.value);
    }
    closeMention();
    fitComposer();
    field.focus();
  }
  {
    const card = typeof document.querySelector === "function"
      ? document.querySelector(".room-chat-card") : null;
    const field = $("room-input") as HTMLTextAreaElement;
    if (card && !document.getElementById("room-mention-popup")) {
      const popup = document.createElement("div");
      popup.id = "room-mention-popup";
      popup.className = "room-mention-popup hidden";
      popup.setAttribute("role", "listbox");
      popup.setAttribute("aria-label", t("roomMentionHint"));
      popup.addEventListener("mousedown", (ev) => {
        const item = (ev.target as HTMLElement)
          .closest<HTMLElement>("[data-mention]");
        if (!item || !mentionState) return;
        ev.preventDefault();
        const idx = mentionState.items.indexOf(item.dataset.mention ?? "");
        if (idx >= 0) { mentionState.index = idx; acceptMention(); }
      });
      card.appendChild(popup);
      field.setAttribute("aria-controls", "room-mention-popup");
      field.setAttribute("aria-expanded", "false");
      field.addEventListener("input", updateMention);
      field.addEventListener("click", updateMention);
      field.addEventListener("blur", () => {
        // Popup mousedown preventDefaults, so a real blur means
        // the user left the composer.
        setTimeout(closeMention, 0);
      });
      // Capture phase: while the popup is open, Enter/Tab/Arrows
      // belong to it — never to the send-on-Enter listener.
      field.addEventListener("keydown", (e) => {
        if (!mentionState) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault(); e.stopPropagation();
          const n = mentionState.items.length;
          mentionState.index = (mentionState.index +
            (e.key === "ArrowDown" ? 1 : -1) + n) % n;
          renderMentionPopup();
        } else if ((e.key === "Enter" || e.key === "Tab") &&
            !e.isComposing) {
          e.preventDefault(); e.stopPropagation();
          acceptMention();
        } else if (e.key === "Escape") {
          e.preventDefault(); e.stopPropagation();
          closeMention();
        }
      }, true);
    }
  }

  // Create-room modal: title/name/mode + account checklist.
  // Checked accounts are seated as members, then their setup
  // texts go to the auto-invite hook (another lane) when present;
  // otherwise the setup text(s) are copied for one paste each.
  let createBusy = false;
  let createOpener: HTMLElement | null = null;
  function createModalEl(): HTMLElement {
    let backdrop = document.getElementById("room-create-modal-backdrop");
    if (backdrop) return backdrop;
    backdrop = document.createElement("div");
    backdrop.id = "room-create-modal-backdrop";
    backdrop.className = "room-modal-backdrop hidden";
    // Portaled to <body>: an inert #app must never trap it.
    document.body.appendChild(backdrop);
    backdrop.addEventListener("click", (ev) => {
      const el = ev.target as HTMLElement;
      if (el === backdrop && !createBusy) { closeCreateModal(); return; }
      if (el.closest("[data-create-cancel]") && !createBusy) {
        closeCreateModal();
      } else if (el.closest("[data-create-all]")) {
        setCreateChecked(true);
      } else if (el.closest("[data-create-none]")) {
        setCreateChecked(false);
      } else if (el.closest("[data-create-submit]")) {
        void submitCreateModal();
      }
    });
    backdrop.addEventListener("change", (ev) => {
      if ((ev.target as HTMLElement).closest("[data-create-account]")) {
        renderCreateCount();
      }
    });
    backdrop.addEventListener("input", (ev) => {
      if ((ev.target as HTMLElement).id === "room-create-name-input") {
        renderCreateAccounts(true);
      }
    });
    backdrop.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !createBusy) {
        ev.preventDefault();
        closeCreateModal();
      } else if (ev.key === "Enter" && !createBusy &&
          (ev.target as HTMLInputElement).type === "text") {
        // Text fields only: Enter on a checkbox must never
        // create a room the user was still configuring.
        ev.preventDefault();
        void submitCreateModal();
      } else if (ev.key === "Tab") {
        const focusables = [...backdrop.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), select:not(:disabled)")];
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault(); last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault(); first.focus();
        }
      }
    });
    return backdrop;
  }
  function createCheckedIds(): string[] {
    return [...document.querySelectorAll<HTMLInputElement>(
      "[data-create-account]:checked")]
      .map((x) => x.dataset.createAccount ?? "").filter(Boolean);
  }
  function setCreateChecked(all: boolean) {
    document.querySelectorAll<HTMLInputElement>("[data-create-account]")
      .forEach((box) => { if (!box.disabled) box.checked = all; });
    renderCreateCount();
  }
  function renderCreateCount() {
    const el = document.getElementById("room-create-count");
    if (el) {
      el.textContent = t("roomCreateSelected",
        { count: createCheckedIds().length });
    }
  }
  function renderCreateAccounts(keepChecked: boolean) {
    const box = document.getElementById("room-create-accounts");
    if (!box) return;
    const ownerName = (document.getElementById(
      "room-create-name-input") as HTMLInputElement | null)
      ?.value.trim() ?? "";
    const before = keepChecked ? new Set(createCheckedIds()) : null;
    const rows = createRoomAccountRows(getAccounts(), ownerName);
    box.innerHTML = rows.length ? rows.map((row) =>
      `<label class="room-create-account${row.duplicate ? " duplicate" : ""}">` +
      `<input type="checkbox" data-create-account="${esc(row.id)}"` +
      `${row.duplicate ? " disabled" : ""}` +
      `${!row.duplicate && (before ? before.has(row.id) : !row.sleeping) ? " checked" : ""}>` +
      `<span class="room-stack-avatar" style="--agent-hue:${agentAccentHue(row.memberName)}">${esc(agentInitials(row.name))}</span>` +
      `<span class="room-create-account-name">${esc(row.name)}` +
      (row.memberName !== row.name
        ? ` <small>@${esc(row.memberName)}</small>` : "") + `</span>` +
      (row.sleeping
        ? `<span class="room-badge">${esc(t("roomCreateSleeping"))}</span>` : "") +
      (row.duplicate
        ? `<span class="room-badge">${esc(t("roomCreateDuplicate"))}</span>` : "") +
      `</label>`).join("")
      : `<p class="note">${esc(t("roomCreateNoAccounts"))}</p>`;
    renderCreateCount();
  }
  function openCreateModal() {
    if (isAppLocked()) return;
    const backdrop = createModalEl();
    if (!backdrop.classList.contains("hidden")) return;
    createOpener = document.activeElement as HTMLElement | null;
    const modeOptions = [...select("room-new-mode").options]
      .map((o) => `<option value="${esc(o.value)}">${esc(o.textContent ?? o.value)}</option>`)
      .join("");
    backdrop.innerHTML =
      `<div class="room-modal room-create-modal" role="dialog" aria-modal="true" aria-labelledby="room-create-modal-title">` +
      `<h3 id="room-create-modal-title">${esc(t("roomCreateModalTitle"))}</h3>` +
      `<label class="field-label" for="room-create-title-input">${esc(t("roomNewTitleLabel"))}</label>` +
      `<input id="room-create-title-input" type="text" autocomplete="off" maxlength="200" placeholder="${esc(t("roomNewTitlePlaceholder"))}">` +
      `<label class="field-label" for="room-create-name-input">${esc(t("roomName"))}</label>` +
      `<input id="room-create-name-input" type="text" autocomplete="off" maxlength="64" placeholder="${esc(t("roomNamePlaceholder"))}">` +
      `<label class="field-label" for="room-create-mode">${esc(t("roomMode"))}</label>` +
      `<select id="room-create-mode">${modeOptions}</select>` +
      `<h4 class="room-subhead">${esc(t("roomCreateAccounts"))}</h4>` +
      `<p class="note">${esc(t("roomCreateAccountsHint"))}</p>` +
      `<div class="room-create-tools">` +
      `<button class="mini-btn" type="button" data-create-all="1">${esc(t("roomSelectAll"))}</button>` +
      `<button class="mini-btn" type="button" data-create-none="1">${esc(t("roomSelectNone"))}</button>` +
      `<span id="room-create-count" class="note"></span></div>` +
      `<div id="room-create-accounts" class="room-create-accounts"></div>` +
      `<p id="room-create-error" class="room-warn hidden" role="alert"></p>` +
      `<div class="room-modal-actions">` +
      `<button class="btn btn-secondary" type="button" data-create-cancel="1">${esc(t("roomCancel"))}</button>` +
      `<button class="btn btn-primary" type="button" data-create-submit="1">${esc(t("roomCreateAndInvite"))}</button>` +
      `</div></div>`;
    (document.getElementById("room-create-title-input") as HTMLInputElement)
      .value = input("room-new-title").value;
    (document.getElementById("room-create-name-input") as HTMLInputElement)
      .value = input("room-new-name").value || store.lastName;
    (document.getElementById("room-create-mode") as HTMLSelectElement)
      .value = select("room-new-mode").value;
    renderCreateAccounts(false);
    backdrop.classList.remove("hidden");
    (document.getElementById("room-create-title-input") as HTMLInputElement)
      .focus();
  }
  function closeCreateModal() {
    document.getElementById("room-create-modal-backdrop")
      ?.classList.add("hidden");
    if (!isAppLocked()) createOpener?.focus?.();
    createOpener = null;
  }
  async function submitCreateModal() {
    if (createBusy || isAppLocked()) return;
    const title = (document.getElementById(
      "room-create-title-input") as HTMLInputElement).value;
    const name = (document.getElementById(
      "room-create-name-input") as HTMLInputElement).value;
    const mode = (document.getElementById(
      "room-create-mode") as HTMLSelectElement).value;
    const rows = createRoomAccountRows(getAccounts(), name.trim());
    const selected = normalizeCreateSelection(rows, createCheckedIds());
    const errorBox = document.getElementById("room-create-error");
    const submit = document.querySelector<HTMLButtonElement>(
      "[data-create-submit]");
    createBusy = true;
    if (submit) {
      submit.disabled = true;
      submit.textContent = t("roomWorking");
    }
    try {
      const entry = await createRoomFromForm(title, name, mode);
      if (!selected.length) { closeCreateModal(); return; }
      // Seat checked accounts as members (existing bridge flow:
      // member + invite link + both-active setup). One failure
      // never blocks the rest; failures are reported by count.
      const seated: Array<{ id: string; setupText: string }> = [];
      let seatFailed = 0;
      await bridgeMutate(async () => {
        for (const id of selected) {
          const account = getAccounts().find((x) => x.id === id);
          if (!account) { seatFailed++; continue; }
          try {
            await seatAccount(entry, id);
          } catch { seatFailed++; continue; }
          const memberName = bridgeNameFor(entry, account.name, account.id);
          const link = ownValue(entry.links, memberName) || "";
          if (!link) { seatFailed++; continue; }
          seated.push({ id,
            setupText: setupInstruction(memberName, link,
              getUiLanguage(), "both") });
        }
      });
      // Hand setup texts to the auto-invite hook when another
      // lane provides one; copy whatever it did not deliver.
      let delivered = 0;
      let unverified = 0;
      let needCopy = seated;
      if (seated.length) {
        const outcome = await runAutoInvite(window,
          seated.map((a) => ({ accountId: a.id, text: a.setupText })));
        delivered = outcome.invited.length;
        // "not-verified" may already have sent: never offer a
        // blind re-paste for those, just say so.
        unverified = outcome.failed
          .filter((f) => f.code === "not-verified").length;
        const failedIds = new Set(outcome.failed
          .filter((f) => f.code !== "not-verified")
          .map((f) => f.id));
        needCopy = outcome.status === "no-hook" ? seated
          : seated.filter((a) => failedIds.has(a.id));
      }
      let copied = false;
      if (needCopy.length) {
        copied = await copyText(
          needCopy.map((a) => a.setupText).join("\n\n"));
      }
      closeCreateModal();
      const bits: string[] = [];
      if (delivered && !needCopy.length) {
        bits.push(t("roomAutoInviteDone", { count: delivered }));
      } else if (delivered && copied) {
        bits.push(t("roomAutoInvitePartial",
          { done: delivered, count: needCopy.length }));
      } else if (copied) {
        bits.push(t("roomAutoInviteFallback",
          { count: needCopy.length }));
      } else if (needCopy.length) {
        if (delivered) {
          bits.push(t("roomAutoInviteDone", { count: delivered }));
        }
        bits.push(t("roomSetupCopyFailed"));
      }
      if (unverified) {
        bits.push(t("roomAutoInviteUnverified", { count: unverified }));
      }
      if (seatFailed) {
        bits.push(t("roomSeatFailed", { count: seatFailed }));
      }
      if (bits.length) announce(bits.join(" "));
      void poll(true);
    } catch (e) {
      const message = e instanceof Error ? e.message : friendly(e);
      if (errorBox) {
        errorBox.textContent = message;
        errorBox.classList.remove("hidden");
      }
      status(message);
    } finally {
      createBusy = false;
      if (submit?.isConnected) {
        submit.disabled = false;
        submit.textContent = t("roomCreateAndInvite");
      }
    }
  }

  // ---- broadcast + prompt library (unchanged) -------------------------
  function updateBroadcastCount() {
    const count = getAccounts().filter((a) => !a.sleeping).length;
    $("broadcast-count").textContent = t("broadcastCount", { count });
    ($("broadcast-send") as HTMLButtonElement).disabled = broadcastBusy || count === 0;
  }
  updateBroadcastCount();

  $("broadcast-send").addEventListener("click", async () => {
    if (broadcastBusy) return;
    const text = ($("broadcast-input") as HTMLTextAreaElement).value.trim();
    if (!text) { $("broadcast-result").textContent = t("broadcastEmpty"); return; }
    const targets = getAccounts().filter((a) => !a.sleeping);
    if (!targets.length) { $("broadcast-result").textContent = t("broadcastNone"); return; }
    broadcastBusy = true; updateBroadcastCount();
    const out: string[] = [];
    for (const [i, a] of targets.entries()) {
      $("broadcast-result").textContent = `${t("broadcastWorking", { done: i, total: targets.length })} ${out.join(" · ")}`;
      try { await invoke("broadcast_to_account", { accountId: a.id, text }); out.push(`✓ ${a.name}`); }
      catch (e) { out.push(`✗ ${a.name}: ${String(e)}`); }
      $("broadcast-result").textContent = out.join(" · ");
      if (i < targets.length - 1) await new Promise((r) => setTimeout(r, 1200)); // polite rate
    }
    broadcastBusy = false; updateBroadcastCount();
  });

  const renderPrompts = () => {
    let list: string[] = [];
    try { list = JSON.parse(localStorage.getItem(LS_PROMPTS) || "[]"); } catch { list = []; }
    $("prompt-list").innerHTML = list.length
      ? list.map((p, i) =>
        `<div class="prompt-row"><button class="bulk-link prompt-use" data-prompt="${i}" type="button">${esc(p.slice(0, 80))}</button>` +
        `<button class="mini-btn danger" data-prompt-del="${i}" type="button" aria-label="${esc(t("promptDelete"))}">✕</button></div>`).join("")
      : `<p class="note">${esc(t("promptEmpty"))}</p>`;
    $("prompt-list").querySelectorAll("[data-prompt]").forEach((b) => b.addEventListener("click", () => {
      ($("broadcast-input") as HTMLTextAreaElement).value = list[Number((b as HTMLElement).dataset.prompt)] || "";
    }));
    $("prompt-list").querySelectorAll("[data-prompt-del]").forEach((b) => b.addEventListener("click", () => {
      list.splice(Number((b as HTMLElement).dataset.promptDel), 1);
      try { localStorage.setItem(LS_PROMPTS, JSON.stringify(list)); }
      catch { /* quota: prompt stays until storage frees up */ }
      renderPrompts();
    }));
  };
  $("prompt-save").addEventListener("click", () => {
    const text = ($("broadcast-input") as HTMLTextAreaElement).value.trim();
    if (!text) { $("broadcast-result").textContent = t("broadcastEmpty"); return; }
    let list: string[] = [];
    try { list = JSON.parse(localStorage.getItem(LS_PROMPTS) || "[]"); } catch { list = []; }
    if (!list.includes(text)) list.unshift(text);
    try {
      localStorage.setItem(LS_PROMPTS,
        JSON.stringify(list.slice(0, 50)));
    } catch { /* quota: prompt not saved, broadcast text kept */ }
    renderPrompts();
  });
  renderPrompts();

  // Ctrl+F find in account page (not while typing in the room).
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && $("panel-room").classList.contains("hidden")) {
      e.preventDefault();
      const bar = $("find-bar"); bar.classList.toggle("hidden"); document.dispatchEvent(new CustomEvent("musedeck-findbar"));
      if (!bar.classList.contains("hidden")) ($("find-input") as HTMLInputElement).focus();
    }
  });
  // Find bar ships in index.html with an English "Find" label and
  // no close button: localize it here and add the missing ✕.
  const renderFindBar = () => {
    $("find-go").textContent = t("findInPage");
    const findInput = $("find-input") as HTMLInputElement;
    findInput.placeholder = t("findInPage");
    findInput.setAttribute("aria-label", t("findInPage"));
    const close = document.getElementById("find-close");
    if (close) {
      close.setAttribute("aria-label", t("findClose"));
      close.title = t("findClose");
    }
  };
  if (!document.getElementById("find-close")) {
    const close = document.createElement("button");
    close.id = "find-close";
    close.className = "btn btn-secondary";
    close.type = "button";
    close.textContent = "✕";
    close.addEventListener("click", () => {
      $("find-bar").classList.add("hidden");
      document.dispatchEvent(new CustomEvent("musedeck-findbar"));
    });
    $("find-bar").appendChild(close);
  }
  renderFindBar();
  ($("find-input") as HTMLInputElement).addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("find-go").click(); }
    if (e.key === "Escape") { e.preventDefault(); $("find-bar").classList.add("hidden"); document.dispatchEvent(new CustomEvent("musedeck-findbar")); }
  });
  $("find-go").addEventListener("click", () => {
    void invoke("find_in_page", { query: ($("find-input") as HTMLInputElement).value }).catch(() => {});
  });

  let wasViewingRoom = false;
  // Immediate open transition (panel shown / window focused /
  // tab visible again): capture + land now, not up to 4 s later
  // after the user already started reading.
  const roomOpenedNow = () => {
    const entry = active();
    if (!entry || !viewingRoom(entry) || wasViewingRoom) return;
    wasViewingRoom = true;
    markRoomRead(entry, true);
    applyUnreadMarker(entry);
    renderRoomList();
  };
  if (typeof window.addEventListener === "function") {
    window.addEventListener("focus", roomOpenedNow);
  }
  if (typeof MutationObserver === "function") {
    new MutationObserver(roomOpenedNow).observe($("panel-room"), {
      attributes: true, attributeFilter: ["class"],
    });
  }
  window.setInterval(() => {
    // No hidden early-return here: poll/backgroundPollRooms gate
    // themselves (bridge-off + muted stops, the rest throttles),
    // and the broadcast count must stay honest while hidden so
    // it is right the moment the window returns.
    void poll();
    void backgroundPollRooms();
    // Returning focus to the open room clears its unread badge even
    // if no new message arrives to trigger an ingest.
    const entry = active();
    const viewing = !!entry && viewingRoom(entry);
    if (entry && viewing) {
      // First tick back in view = opening: capture + land on
      // the first unread; later ticks just clear the badge.
      markRoomRead(entry, !wasViewingRoom);
      if (!wasViewingRoom) applyUnreadMarker(entry);
      renderRoomList();
    } else if (entry && viewing && !wasViewingRoom &&
        pendingUnread && !pendingUnread.landed) {
      applyUnreadMarker(entry);
    }
    wasViewingRoom = viewing;
    updateBroadcastCount();
  }, 4000);
  // Dynamic room text must follow UI language switches (the static
  // data-i18n pass cannot reach it).
  new MutationObserver(() => {
    membersSig = ""; tasksSig = ""; roomListSig = "";
    select("room-designated").dataset.sig = "";
    select("room-task-assignee").dataset.sig = "";
    renderAll();
    renderScenarios();
    renderComposer();
    renderPrompts();
    updateBroadcastCount();
    const divider = $("room-messages")
      .querySelector<HTMLElement>(".room-unread-divider");
    if (divider) {
      divider.textContent = t(
        divider.dataset.earlier ? "roomUnreadDividerEarlier"
          : "roomUnreadDivider",
        { count: (Number(divider.dataset.count) || 0) >= 999
            ? "999+" : Number(divider.dataset.count) || 0 });
      divider.setAttribute("aria-label", divider.textContent);
    }
    const empty = $("room-messages").querySelector(".room-empty");
    if (empty) {
      const entry = active();
      const ch = channelOf(entry);
      empty.textContent = t(!entry ? "roomChatNoRoom"
        : ch.kind === "dm" ? "roomDmEmpty" : "roomEmptyChat",
        ch.kind === "dm" ? { name: ch.peer } : undefined);
    }
    if (store.url && store.anon && connState !== "bad") saveStatus(t("roomSaved"));
    renderFindBar();
    if (attachments.length) renderAttachments();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });

  // Returning from tray/minimized: poll now instead of waiting
  // out the tick, the hidden cadence, or an offline backoff
  // earned while hidden; refresh the broadcast count too.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    nextPollAt = 0;
    nextBgAt = 0;
    nextHiddenPollAt = 0;
    nextHiddenBgAt = 0;
    updateBroadcastCount();
    roomOpenedNow();
    void poll();
    void backgroundPollRooms();
  });

  // Rooms that no longer exist must not keep badges or mutes.
  pruneRoomNotifyStore(notifyStore, store.rooms.map(entryKey));
  persistNotify();
  persist(); // write back the migrated store shape once
  resetRoomView();
  renderAll();
  const initialEntry = active();
  if (initialEntry) {
    const snap = captureUnreadMarker(
      notifyStore.rooms[entryKey(initialEntry)],
      channelOf(initialEntry));
    if (snap) {
      const ch = channelOf(initialEntry);
      pendingUnread = {
        key: entryKey(initialEntry),
        channelKey: ch.kind === "dm" ? `dm:${ch.peer}` : "room",
        capture: snap, applied: false, landed: false,
      };
    }
    void poll(true);
  }
  void backgroundPollRooms();
  // Locking closes every room overlay and settles a pending ask
  // as cancelled: nothing room-shaped stays visible, focusable,
  // or confirmable behind the lock screen.
  onAppLockChange((locked) => {
    if (!locked) return;
    if (modalResolve) closeModal(null);
    closeMediaPopup();
    closeCreateModal();
    closeMention();
  });
}
