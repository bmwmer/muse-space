import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { PROVIDERS, providerById, providerName } from "./providers";
import { applyStaticI18n, plainBackendText, plainErrorText, setUiLanguage, t, uiLanguage, type UiLanguage } from "./i18n";
import {
  chimeChoiceFromStorage, copyTextToClipboard, initRoomchat, playChime,
  setAppLocked as setRoomAppLocked,
} from "./roomchat";
import { shouldShowWhatsNew, WHATS_NEW_VERSION } from "./whatsnew";
import {
  accountRowHeightPx, compareVideoSummaries,
  type VideoSummary,
} from "./video-ledger";
import { placeTourCardRect, spotlightRect, tourRect, visibleIntersection } from "./tour-placement";
import { ANNOUNCEMENT_JOIN_URL, ANNOUNCEMENT_SECTIONS } from "./announcement";
import {
  chatMatchesFilter,
  cleanTagInput,
  collectTags,
  decisionSummary,
  MAX_DECISION_CHARS,
  MAX_TAG_CHARS,
  MAX_TAGS_PER_CHAT,
  normalizeChatStatus,
  radarSuggestion,
  statusCounts,
  tagHue,
  tagKey,
  type ChatStatus,
} from "./project-meta";

interface Account {
  id: string;
  name: string;
  profileId: string;
  lastUrl: string | null;
  email: string | null;
  emailAutofill: boolean;
  lastActiveAt: number | null;
  hasStoredCookie: boolean;
  sessionStatus: string;
  sleeping: boolean;
  /** Backend pin state, when the backend provides it. */
  pinned?: boolean;
  /** Agent radar state: "idle" | "working" | "done" | "stuck" |
   *  "waiting-approval" | "unknown" (heuristic, from page signals;
   *  "stuck" is derived and labelled as a guess in the UI). */
  agentStatus?: unknown;
  agent_status?: unknown;
  /** Waiting-approval stopped being re-proven: bulk sleep
   *  skips it like a live wait. */
  waitingExpired?: boolean;
  /** Unix seconds when the current agent status began. */
  statusSince?: number | null;
  /** Usage from the account's own Muse Usage screen; null
   *  until seen. Never estimated. */
  weeklyUsedPct?: number | null;
  additionalMillions?: number | null;
  /** Clips recorded in Deck (never remaining quota). */
  videoSummary?: VideoSummary;
  /** Auto-approve settings (on, approve ALL, by default). */
  autoApprove?: AutoApproveConfig;
  /** Folder grouping this account, or null/undefined ungrouped. */
  folderId?: string | null;
}

interface AutoApproveConfig {
  enabled: boolean;
  approveAll?: boolean;
  smart?: boolean;
  warned: boolean;
  trustedSites: string[];
  trustedCategories: string[];
  trustedChats: string[];
}

interface PendingAutoApproveCard {
  accountId: string;
  fingerprint: string;
  site: string;
  category: string | null;
  chat: string;
  summary: string;
  checkout: boolean;
  destructive?: boolean;
  firstSeen: number;
}

interface AutoApproveLogEntry {
  ts: number;
  accountId: string;
  site: string;
  category: string | null;
  chat: string;
  summary: string;
  matchedBy: string;
}

interface AltProfileMeta {
  id: string;
  name: string;
  kind: string; // "vless" | "vmess" | "ssh"
  host: string;
  port: number;
  summary: string;
  username: string | null;
  hostKeyFingerprint: string | null;
}

interface VpnProfileMeta {
  id: string;
  name: string;
  provider: string;
  endpointHost: string;
  endpointPort: number;
  needsReimport: boolean;
}

type RoutePref =
  | { kind: "direct" }
  | { kind: "vpn" }
  | { kind: "manual"; proxyType: string; host: string; port: number; username: string }
  | { kind: "xray"; profileId: string }
  | { kind: "ssh"; profileId: string };

interface IsolationSettings {
  timezoneMode: string;
  customTimezone: string;
  languageMode: string;
  customLanguage: string;
  geolocation: string;
  blockVoiceCall: boolean;
}

interface EffectiveIsolation {
  timezone: string | null;
  language: string | null;
  geolocation: string;
  latitude: number | null;
  longitude: number | null;
  blockVoiceCall: boolean;
  microphone: string;
  camera: string;
  source: string;
}

interface MediaPermission {
  accountId: string;
  host: string;
  kind: string;
  decision: string;
}

const TIMEZONES = [
  "UTC", "Asia/Singapore", "Australia/Sydney", "Australia/Melbourne",
  "Australia/Perth", "Australia/Brisbane", "Pacific/Auckland", "Asia/Tokyo",
  "Asia/Seoul", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Kuala_Lumpur",
  "Asia/Jakarta", "Asia/Bangkok", "Asia/Manila", "Asia/Ho_Chi_Minh",
  "Asia/Kolkata", "Asia/Dubai", "Europe/London", "Europe/Dublin",
  "Europe/Paris", "Europe/Berlin", "Europe/Amsterdam", "Europe/Zurich",
  "Europe/Bucharest", "Europe/Warsaw", "Europe/Oslo", "America/Mexico_City",
  "Europe/Stockholm", "Europe/Madrid", "Europe/Rome", "America/New_York",
  "America/Chicago", "America/Denver", "America/Los_Angeles",
  "America/Toronto", "America/Sao_Paulo", "Africa/Johannesburg",
];

const LANGUAGES = [
  "en-SG", "en-AU", "en-NZ", "en-GB", "en-US", "en-CA", "en-HK", "en-MY",
  "en-PH", "en-IN", "en-AE", "en-IE", "en-ZA", "id-ID", "ja-JP", "ko-KR",
  "zh-TW", "th-TH", "vi-VN", "fr-FR", "de-DE", "nl-NL", "de-CH", "sv-SE",
  "ro-RO", "pl-PL", "nb-NO", "es-MX", "es-ES", "it-IT", "pt-BR",
];

interface Snapshot {
  accounts: Account[];
  activeAccountId: string | null;
  profiles: VpnProfileMeta[];
  selectedProfileId: string | null;
  route: RoutePref;
  /** Turning no-VPN mode off restores a remembered previous route. */
  canRestorePreviousRoute?: boolean;
  /** Turning it off instead connects the selected VPN profile
   *  (no previous route remembered) — worded differently. */
  noVpnOffConnectsVpnProfile?: boolean;
  phase: "off" | "connecting" | "connected" | "failed";
  publicIp: string | null;
  directIp: string | null;
  message: string | null;
  encryptionAvailable: boolean;
  manualPasswordNeedsReentry: boolean;
  manualPasswordSaved: boolean;
  warnings: string[];
  theme: string;
  version: string;
  isolation: IsolationSettings;
  effectiveIsolation: EffectiveIsolation;
  zoom: number;
  checkUpdates: boolean;
  closeToTray: boolean;
  /** A tray icon actually exists; absent on old backends. When
   *  false, closing quits instead of hiding (never invisible). */
  trayAvailable?: boolean;
  hotkey: string;
  lockEnabled: boolean;
  autoLockMinutes: number;
  locked: boolean;
  mediaPermissions: MediaPermission[];
  uiLanguage: string | null;
  tourDone: boolean;
  whatsNewSeenVersion: string | null;
  needsOnboarding: boolean;
  altProfiles: AltProfileMeta[];
  skippedUpdateVersion: string | null;
  startupErrorFile: string | null;
  downloadDir: string | null;
  notificationsEnabled: boolean;
  notificationSound: boolean;
  sidebarOpen: boolean;
  /** Agent radar snapshot: map accountId -> status, or a list of
   *  { accountId/account_id/id, status }. Either naming accepted. */
  agentStatus?: unknown;
  agent_status?: unknown;
  /** Backend activity entries (oldest first, capped): machine
   *  kind labels only, never names/e-mails/paths. */
  activity?: unknown;
  activityLog?: unknown;
  activity_log?: unknown;
  folders?: AccountFolder[];
  projects?: Project[];
  /** In-flight new-side-chat capture (backend poll task), if any. */
  newChatTracking?: NewChatTracking | null;
  /** Auto-approve cards waiting in the decision inbox. */
  pendingAutoApprove?: PendingAutoApproveCard[];
  /** Auto-approve click log, oldest first. */
  autoApproveLog?: AutoApproveLogEntry[];
}

/** Auto-invite (desktop backend, src-tauri/src/autoinvite.rs):
 *  send the exact app-made room setup text into each listed
 *  account's own main chat. One result per target, in input
 *  order; `ok` only when the page verified the send. `code` is
 *  the machine label to localize ("sent", "has-draft",
 *  "account-sleeping", "route-blocked", "no-composer", "busy",
 *  "not-verified", …); `message` is English fallback prose and
 *  never contains invite material. Sleeping accounts are never
 *  woken, drafts never overwritten, and a "not-verified" result
 *  must not be auto-retried (it may already have sent). */
export interface AutoInviteTarget {
  accountId: string;
  /** Exact setupInstruction(...) text made for this account. */
  text: string;
}
export interface AutoInviteResult {
  accountId: string;
  ok: boolean;
  code: string;
  message: string;
}
export function autoInviteToAccounts(
  targets: AutoInviteTarget[],
): Promise<AutoInviteResult[]> {
  return invoke<AutoInviteResult[]>("auto_invite_to_accounts", { targets });
}
declare global {
  interface Window {
    museDeckAutoInvite: typeof autoInviteToAccounts;
  }
}
window.museDeckAutoInvite = autoInviteToAccounts;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let snapshot: Snapshot | null = null;
let staticI18nApplied = false;
let connectingSince: number | null = null;
let connectingTimer: number | undefined;
let manualType = "socks5";
let toastTimer: number | undefined;
/** Mirror of snapshot.locked for code that runs between renders
 *  (toast, modal, tour/announcement key handlers). Set first in
 *  render(), before any overlay handling. */
let appLocked = false;
/** No-VPN toggle: one action at a time, and a rapid double-click
 *  (or a label click that also fires the button) counts once.
 *  The switch itself is never flipped optimistically — its state
 *  is derived from the snapshot route in render(). */
let noVpnBusy = false;
/** Last toggle action actually taken, for same-direction
 *  double-fire dedupe only: an intentional opposite flip right
 *  after (e.g. escaping a connecting restored route) must never
 *  be swallowed by the debounce window. */
let lastNoVpnAction: { enabled: boolean; at: number } | null = null;

// ------------------------------------------------- profile hub state
// Ultra-compact account column (single density — there is no
// Comfortable mode): search/filter/sort, pins, agent radar,
// decision inbox, activity log. Pins persist via the backend
// command when it exists; localStorage is the fallback store. No
// token/quota numbers are ever shown — session + agent status only.

type PanelId = "accounts" | "projects" | "route" | "privacy" | "settings" | "room" | "downloads";
type AccountFilter = "all" | "on" | "sleeping" | "pinned";
type AccountSort = "name" | "recent" | "pinned" | "video";
type AgentStatusKind = "working" | "done" | "stuck" | "waiting-approval";

interface AgentStatusInfo {
  kind: AgentStatusKind;
  since: number | null;
  detail: string | null;
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode etc.): state stays in memory.
  }
}

const TZ_COUNTRY: Record<string, string> = {
  "Asia/Singapore": "SG", "Australia/Sydney": "AU",
  "Australia/Melbourne": "AU", "Australia/Perth": "AU",
  "Australia/Brisbane": "AU", "Pacific/Auckland": "NZ",
  "Asia/Tokyo": "JP", "Asia/Seoul": "KR", "Asia/Hong_Kong": "HK",
  "Asia/Taipei": "TW", "Asia/Kuala_Lumpur": "MY",
  "Asia/Jakarta": "ID", "Asia/Bangkok": "TH", "Asia/Manila": "PH",
  "Asia/Ho_Chi_Minh": "VN", "Asia/Kolkata": "IN", "Asia/Dubai": "AE",
  "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Paris": "FR",
  "Europe/Berlin": "DE", "Europe/Amsterdam": "NL",
  "Europe/Zurich": "CH", "Europe/Bucharest": "RO",
  "Europe/Warsaw": "PL", "Europe/Oslo": "NO",
  "America/Mexico_City": "MX", "Europe/Stockholm": "SE",
  "Europe/Madrid": "ES", "Europe/Rome": "IT",
  "America/New_York": "US", "America/Chicago": "US",
  "America/Denver": "US", "America/Los_Angeles": "US",
  "America/Toronto": "CA", "America/Sao_Paulo": "BR",
  "Africa/Johannesburg": "ZA",
};

/** Country code pages effectively present as: timezone first
 *  (the route location), then the language region. "" when the
 *  user picked System isolation (no spoofed location to name). */
function routeCountryCode(snap: Snapshot): string {
  const eff = snap.effectiveIsolation;
  if (eff.timezone && TZ_COUNTRY[eff.timezone]) return TZ_COUNTRY[eff.timezone];
  const region = eff.language?.split("-")[1];
  return region && /^[A-Za-z]{2}$/.test(region) ? region.toUpperCase() : "";
}

const AVATAR_COLORS = [
  "#0a84ff", "#248a3d", "#bf5af2", "#ff375f", "#c93400",
  "#0071a4", "#8e6e00", "#5e5ce6", "#ac8e68", "#30b0c7",
];
function avatarColor(account: Account): string {
  let hash = 0;
  for (const ch of account.id + account.name) {
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

let activePanel: PanelId = "accounts";
/** Room and Downloads are full pages. Projects is a sidebar
 *  like Accounts (wider, 340px) so the Muse stays visible. */
function isFullPagePanel(panel: PanelId): boolean {
  return panel === "room" || panel === "downloads";
}
/** Route country code shown on every account row (e.g. "SG"),
 *  derived from the effective isolation timezone/language. */
let currentCountryCode = "";
/** Last memory figure actually measured by Clean up, in MB.
 *  The backend snapshot carries no live RAM number, so the status
 *  strip shows this (labelled ±) or "—" — never an invented one. */
let lastRamMb: number | null = (() => {
  const raw = Number(storageGet("muse-deck.lastRamMb"));
  return Number.isFinite(raw) && raw > 0 ? raw : null;
})();
let accountQuery = "";
let accountFilter: AccountFilter = "all";
let accountSort: AccountSort = (() => {
  const saved = storageGet("muse-deck.accountSort");
  return saved === "recent" || saved === "pinned" || saved === "video"
    ? saved
    : "name";
})();
let bulkBusy = false;
let sheetAccountId: string | null = null;
let inboxOpen = false;
let sheetReturnFocus: HTMLElement | null = null;
let inboxReturnFocus: HTMLElement | null = null;
let lastHubSig = "";
let lastAzSig = "";
let flashAccountId: string | null = null;
const prevAgentKind = new Map<string, AgentStatusKind>();

// Pin overrides: explicit local choices. They are the store when
// the backend has no set_account_pinned yet, and an optimistic
// layer (dropped once the backend agrees) when it does.
const pinOverrides = new Map<string, boolean>(
  (() => {
    try {
      const raw = JSON.parse(storageGet("muse-deck.pinnedAccounts") ?? "{}");
      if (Array.isArray(raw)) {
        // Older shape: a plain list of pinned ids.
        return raw
          .filter((x) => typeof x === "string")
          .map((id) => [id, true] as [string, boolean]);
      }
      if (raw && typeof raw === "object") {
        return Object.entries(raw).filter(
          (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
        );
      }
      return [];
    } catch {
      return [];
    }
  })(),
);

function isPinned(account: Account): boolean {
  return pinOverrides.get(account.id) ?? account.pinned ?? false;
}

function savePinOverrides() {
  storageSet(
    "muse-deck.pinnedAccounts",
    JSON.stringify(Object.fromEntries(pinOverrides)),
  );
}

/** True when an invoke failure just means the backend command does
 *  not exist yet (older backend), so a local fallback is honest.
 *  Real store errors must surface instead of being masked. */
function isMissingCommand(error: unknown): boolean {
  const text = typeof error === "string" ? error : String(error ?? "");
  return /not found|unknown command|no such command/i.test(text);
}

function normalizeAgentStatus(raw: unknown): AgentStatusInfo | null {
  if (!raw) return null;
  let status = "";
  let since: number | null = null;
  let detail: string | null = null;
  if (typeof raw === "string") {
    status = raw;
  } else if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    status = String(obj.status ?? obj.state ?? obj.kind ?? "");
    const rawSince = obj.since ?? obj.updatedAt ?? obj.updated_at ?? obj.at;
    if (typeof rawSince === "number" && rawSince > 0) {
      // Accept seconds or milliseconds.
      since = rawSince < 1e12 ? rawSince * 1000 : rawSince;
    }
    if (typeof obj.detail === "string" && obj.detail) detail = obj.detail;
    if (typeof obj.label === "string" && obj.label) detail = obj.label;
  }
  const key = status.trim().toLowerCase().replaceAll("_", "-").replaceAll(" ", "-");
  const kind: AgentStatusKind | null =
    key === "working" || key === "running" || key === "busy"
      ? "working"
      : key === "done" || key === "finished" || key === "complete" || key === "completed"
        ? "done"
        : key === "stuck" || key === "possibly-stuck" || key === "idle-stuck"
          ? "stuck"
          : key === "waiting-approval" || key === "waiting-for-approval" ||
              key === "needs-approval" || key === "approval" || key === "waiting"
            ? "waiting-approval"
            : null;
  return kind ? { kind, since, detail } : null;
}

function agentStatusFor(snap: Snapshot, account: Account): AgentStatusInfo | null {
  const own = normalizeAgentStatus(account.agentStatus ?? account.agent_status);
  if (own) {
    if (own.since === null && account.statusSince) {
      own.since = account.statusSince * 1000;
    }
    return own;
  }
  const bag = snap.agentStatus ?? snap.agent_status;
  if (!bag) return null;
  if (Array.isArray(bag)) {
    for (const entry of bag) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const id = obj.accountId ?? obj.account_id ?? obj.id;
      if (id === account.id) return normalizeAgentStatus(entry);
    }
    return null;
  }
  if (typeof bag === "object") {
    return normalizeAgentStatus((bag as Record<string, unknown>)[account.id]);
  }
  return null;
}

function agentStatusLabel(kind: AgentStatusKind): string {
  return kind === "working"
    ? t("agentWorking")
    : kind === "done"
      ? t("agentDone")
      : kind === "stuck"
        ? t("agentStuck")
        : t("agentWaitingApproval");
}

/** Accounts that need the user: waiting for approval only. A
 *  quiet page is usually a long task, not a decision — putting
 *  it here false-alarmed (Dre 2026-12-24). The inbox only
 *  navigates — it never approves. */
function decisionAccounts(snap: Snapshot): Array<{ account: Account; info: AgentStatusInfo }> {
  const out: Array<{ account: Account; info: AgentStatusInfo }> = [];
  for (const account of snap.accounts) {
    const info = agentStatusFor(snap, account);
    if (info && info.kind === "waiting-approval") {
      out.push({ account, info });
    }
  }
  // Oldest wait first.
  out.sort((a, b) =>
    (a.info.since ?? 0) - (b.info.since ?? 0) ||
    a.account.name.localeCompare(b.account.name));
  return out;
}

// ------------------------------------------------- auto-approve
// Per-account, ON by default in approve-ALL mode (DWYOR): every
// recognised card clicks, including payment/checkout, delete,
// and Always allow. The backend decides and clicks; the shell
// shows the on/off state, the opt-out, pending leftovers, and
// the click log. No trust list is needed in ALL mode.

function autoApproveOf(account: Account): AutoApproveConfig {
  if (!account.autoApprove) {
    return {
      enabled: true,
      approveAll: true,
      warned: false,
      trustedSites: [],
      trustedCategories: [],
      trustedChats: [],
    };
  }
  // Old snapshots without the field are ALL mode, like the
  // backend's serde default.
  return {
    ...account.autoApprove,
    approveAll: account.autoApprove.approveAll ?? true,
  };
}

function categoryLabel(category: string | null | undefined): string {
  switch (category) {
    case "open-site": return t("catOpenSite");
    case "send-email": return t("catSendEmail");
    case "send-message": return t("catSendMessage");
    case "post": return t("catPost");
    case "download": return t("catDownload");
    case "upload": return t("catUpload");
    case "connector": return t("catConnector");
    case "connector-read": return t("catConnectorRead");
    case "device": return t("catDevice");
    default: return category ?? "";
  }
}

function pendingCards(snap: Snapshot): PendingAutoApproveCard[] {
  return snap.pendingAutoApprove ?? [];
}

/** Badge count: pending auto-approve cards plus decision
 *  accounts not already represented by a pending card. */
function decisionBadgeCount(snap: Snapshot): number {
  const pending = pendingCards(snap);
  const covered = new Set(pending.map((card) => card.accountId));
  const rest = decisionAccounts(snap).filter(
    (d) => !covered.has(d.account.id),
  ).length;
  return pending.length + rest;
}

async function setAutoApprove(account: Account, enabled: boolean) {
  const config = autoApproveOf(account);
  if (enabled && !config.warned) {
    // First enable: honest warning before anything can click.
    showModal({
      title: t("autoApproveWarningTitle", { name: account.name }),
      bodyHtml: t("autoApproveWarningBody")
        .split("\n\n")
        .map((para) => `<p>${escapeHtml(para)}</p>`)
        .join(""),
      okLabel: t("autoApproveWarningConfirm"),
      cancelLabel: t("cancel"),
      onOk: async () => {
        await invoke("set_auto_approve", {
          accountId: account.id,
          enabled: true,
          acknowledgeWarning: true,
        });
        toast(t("autoApproveEnabled", { name: account.name }));
      },
    });
    return;
  }
  await invoke("set_auto_approve", {
    accountId: account.id,
    enabled,
    acknowledgeWarning: false,
  });
  toast(
    enabled
      ? t("autoApproveEnabled", { name: account.name })
      : t("autoApproveDisabled", { name: account.name }),
  );
}

async function trustAutoApprove(
  accountId: string,
  kind: string,
  value: string,
  label: string,
) {
  await invoke("trust_auto_approve", { accountId, kind, value });
  toast(t("trustSaved", { value: label }));
}

// Activity log: small local ring buffer (names + event kinds only,
// never page content), merged with backend entries when provided.
interface ActivityEntry {
  at: number;
  key?: string;
  vars?: Record<string, string | number>;
  text?: string;
}
const activityLog: ActivityEntry[] = (() => {
  try {
    const raw = JSON.parse(storageGet("muse-deck.activityLog") ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((e) => e && typeof e.at === "number" && typeof e.key === "string")
      .slice(0, 40);
  } catch {
    return [];
  }
})();

function logActivity(key: string, vars?: Record<string, string | number>) {
  activityLog.unshift({ at: Date.now(), key, vars });
  if (activityLog.length > 40) activityLog.length = 40;
  storageSet(
    "muse-deck.activityLog",
    JSON.stringify(activityLog.filter((e) => e.key)),
  );
  renderActivityLog();
}

function backendActivity(snap: Snapshot): ActivityEntry[] {
  const raw = snap.activity ?? snap.activityLog ?? snap.activity_log;
  if (!Array.isArray(raw)) return [];
  const out: ActivityEntry[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const rawAt = obj.ts ?? obj.at ?? obj.time ?? obj.timestamp ?? obj.createdAt;
    const at =
      typeof rawAt === "number" && rawAt > 0
        ? rawAt < 1e12
          ? rawAt * 1000
          : rawAt
        : Date.now();
    // Current backend contract: whitelisted machine kind labels.
    if (typeof obj.kind === "string" && obj.kind) {
      const accountId = obj.accountId ?? obj.account_id;
      const account =
        typeof accountId === "string"
          ? snap.accounts.find((a) => a.id === accountId)
          : undefined;
      const name = account?.name ?? t("accountDetails");
      const detail = typeof obj.detail === "string" ? obj.detail : "";
      const key =
        obj.kind === "account-added"
          ? "activityAccountAdded"
          : obj.kind === "account-deleted"
            ? "activityAccountDeleted"
            : obj.kind === "account-sleep"
              ? "activitySlept"
              : obj.kind === "account-wake"
                ? "activityWoke"
                : obj.kind === "route-change"
                  ? "activityRouteChange"
                  : obj.kind === "profile-import"
                    ? "activityProfileImport"
                    : obj.kind === "update-found"
                      ? "activityUpdateFound"
                      : obj.kind === "download-done"
                        ? "activityDownloadDone"
                        : null;
      if (key) {
        out.push({ at, key, vars: { name, detail } });
        continue;
      }
    }
    const text = obj.text ?? obj.message ?? obj.label;
    if (typeof text === "string" && text) out.push({ at, text });
  }
  return out;
}

/** Backend warnings through the plain gate, deduped: two stored
 *  files failing the same way are one plain warning, and the
 *  status-strip count must match the list actually shown. The
 *  keychain warning stays filtered here (its own banner covers
 *  it), on the raw text, before gating. */
function plainWarnings(snap: Snapshot): string[] {
  return [...new Set(snap.warnings
    .filter((w) => !w.includes("keychain"))
    .map((w) => plainBackendText(w))
    .filter(Boolean))];
}

function toast(text: string) {
  // Behind the lock screen a toast can carry a download file
  // name or account name; the lock screen must show none of it.
  if (appLocked) return;
  const el = $("toast");
  // Never stack the same message the route panel already shows.
  // Compare gated-to-gated: the panel shows plainBackendText(
  // snap.message), and backend toast events / fail() arrive
  // through the same gate, so one backend error dedupes however
  // it reaches us. Comparing against the raw snapshot text let
  // the identical plain sentence stack on top of itself.
  if (snapshot?.message && text === plainBackendText(snapshot.message)) return;
  $("toast-text").textContent = text;
  $("toast-undo").classList.add("hidden");
  el.classList.remove("has-undo");
  el.classList.remove("hidden");
  window.clearTimeout(toastTimer);
  // Long messages stay long enough to read; a repeat of the same
  // toast restarts the clock instead of expiring immediately.
  const duration = Math.min(9000, 3400 + text.length * 35);
  toastTimer = window.setTimeout(() => el.classList.add("hidden"), duration);
}

/** Toast with an Undo button (delete/move). The button is the
 *  only clickable part; it stays inside the account column so
 *  the native account webview never covers it. */
function toastUndo(text: string, onUndo: () => Promise<void>) {
  if (appLocked) return;
  const el = $("toast");
  $("toast-text").textContent = text;
  const button = $<HTMLButtonElement>("toast-undo");
  button.textContent = t("undo");
  button.disabled = false;
  button.classList.remove("hidden");
  el.classList.add("has-undo");
  el.classList.remove("hidden");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.add("hidden"), 9000);
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = true;
    window.clearTimeout(toastTimer);
    try {
      await onUndo();
    } catch (error) {
      toast(t("undoFailed", { error: plainErrorText(error) }));
    }
  };
}

/**
 * While any overlay (modal, tour, language picker, lock screen) is
 * up, the shell behind it must not be reachable by keyboard: Tab
 * used to walk into the sidebar and Enter could toggle the VPN or
 * switch accounts behind the lock screen. `inert` blocks focus and
 * clicks on #app; overlays live outside #app and stay usable.
 */
function syncOverlayInert() {
  const overlayOpen =
    modalOpen ||
    announcementOpen ||
    sheetAccountId !== null ||
    inboxOpen ||
    tourIndex >= 0 ||
    !$("find-bar").classList.contains("hidden") ||
    !$("language-picker").classList.contains("hidden") ||
    !$("lock-screen").classList.contains("hidden");
  const app = $("app") as HTMLElement & { inert?: boolean };
  app.inert = overlayOpen;
  if (overlayOpen) app.setAttribute("inert", "");
  else app.removeAttribute("inert");
  // Overlays live OUTSIDE #app, so the inert above never covered
  // them: a modal open when the lock engaged stayed keyboard-
  // activatable behind the lock screen (Tab trap cycled inside
  // it, Enter confirmed a delete). While locked every shell
  // overlay is inert; the lock screen itself is the only live
  // surface. Room overlays are portaled to <body> by roomchat.ts
  // and may not exist yet, hence getElementById.
  for (const id of [
    "modal-backdrop", "announcement", "tour", "language-picker",
    "find-bar", "toast", "account-sheet", "decision-inbox",
    "room-modal-backdrop", "room-create-modal-backdrop",
    "room-media-popup", "room-new-msg",
  ]) {
    const el = document.getElementById(id) as
      (HTMLElement & { inert?: boolean }) | null;
    if (!el) continue;
    el.inert = appLocked;
    if (appLocked) el.setAttribute("inert", "");
    else el.removeAttribute("inert");
  }
}

function overlayBlockingShortcuts(): boolean {
  return (
    modalOpen ||
    announcementOpen ||
    sheetAccountId !== null ||
    inboxOpen ||
    tourIndex >= 0 ||
    !$("language-picker").classList.contains("hidden") ||
    !$("lock-screen").classList.contains("hidden")
  );
}

/** Every backend error reaches the user through here (or the
 *  modal / lock equivalents): plainErrorText maps the English
 *  backend sentence to a plain one in the UI language and drops
 *  raw technical detail ({e} OS/reqwest text) from the toast. */
function fail(error: unknown) {
  toast(plainErrorText(error));
}

/**
 * Double-click guard for actions where a second click creates a
 * duplicate (alt/SSH profile) or repeats work (update check,
 * clean-up). The button disables until the action settles. Not used
 * for route/VPN buttons: those must stay clickable to escape a
 * connecting route.
 */
function busyClick(id: string, handler: () => Promise<void>) {
  const button = $<HTMLButtonElement>(id);
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await handler();
    } finally {
      button.disabled = false;
    }
  });
}

// --------------------------------------------------------------- modal

interface ModalOptions {
  title: string;
  bodyHtml?: string;
  input?: { value: string; placeholder: string; password?: boolean };
  okLabel?: string;
  cancelLabel?: string | null;
  /** Optional third action button between Cancel and OK. */
  extraLabel?: string;
  onExtra?: () => void | Promise<void>;
  /** Runs when Cancel is chosen, before the modal closes. */
  onCancel?: () => void | Promise<void>;
  wide?: boolean;
  /** Return false to keep the modal open (e.g. file picker cancelled). */
  onOk?: (value: string) => void | boolean | Promise<void | boolean>;
  /** Runs when the lock force-closes the modal (neither OK nor
   *  Cancel ran). The media prompt re-queues itself here. */
  onForceClose?: () => void;
}

let modalOpen = false;

// Announcement board (v0.5.3, announcement.ts): forced on every
// launch, no persisted seen flag — closing hides it only for this
// session and the rail megaphone reopens it.
let announcementOpen = false;
let announcementRenderedLang: UiLanguage | null = null;
let pendingAnnouncementAfterTour = false;
let pendingWhatsNewTour = false;
let announcementToastAfterClose = false;

/**
 * Clamp the modal to the *measured* viewport in JS. CSS vh/dvh units
 * proved unreliable for this in the Windows webview (footer rendered
 * below the window), so the cap that matters is computed from
 * window.innerHeight and re-applied on every resize while open.
 */
function fitModal() {
  const modal = $("modal");
  // No minimum-height floor: on a short window a floor taller than
  // the viewport pushes the footer below the fold again. The body
  // scrolls; title + actions stay inside.
  modal.style.maxHeight = `${Math.max(120, window.innerHeight - 32)}px`;
  modal.style.maxWidth = `${Math.max(240, window.innerWidth - 32)}px`;
}

/**
 * The account page is a native child webview layered above this shell, so
 * anything drawn in the shell over the account pane (modal, toast) would
 * be covered and unclickable. While a modal is open the native account
 * webviews are hidden; closing the modal restores the active one.
 */
// ------------------------------------------------------------ drawer
// Wide windows: the 200px panel column is what the ☰ button
// collapses (preference persisted in the Rust store); the 44px
// icon rail always stays. Narrow windows (<=760px, phone-like,
// down to 380px): the column becomes an overlay drawer beside
// the rail, closed by default, opened with ☰ or a rail icon,
// closed by scrim/Escape/picking an account. The persisted wide
// preference is untouched by narrow toggling, so widening the
// window returns to the remembered layout.
const NARROW_QUERY = "(max-width: 760px)";
let sidebarOpenPref = true;
let drawerOpen = false;
let wasNarrow = window.matchMedia(NARROW_QUERY).matches;
let lastNativeHidden: boolean | null = null;

function isNarrowWindow(): boolean {
  return window.matchMedia(NARROW_QUERY).matches;
}

function sidebarVisible(): boolean {
  return isNarrowWindow() ? drawerOpen : sidebarOpenPref;
}

/**
 * The native account webview layers above the shell, so anything
 * drawn over the account pane (modal, tour, narrow drawer) needs it
 * hidden. One computed desired state, invoked only on change, so
 * closing a modal opened from the drawer cannot resurrect the page
 * over the still-open drawer.
 */
document.addEventListener("musedeck-findbar", () => syncNativeViewsHidden());
function syncNativeViewsHidden() {
  const hidden =
    modalOpen ||
    announcementOpen ||
    sheetAccountId !== null ||
    inboxOpen ||
    tourIndex >= 0 ||
    !$("language-picker").classList.contains("hidden") ||
    isFullPagePanel(activePanel) ||
    (isNarrowWindow() && drawerOpen);
  if (hidden === lastNativeHidden) return;
  lastNativeHidden = hidden;
  void invoke("set_modal_open", { open: hidden }).catch(() => {
    lastNativeHidden = null;
  });
}

async function setNativeViewsHiddenForModal(_open: boolean) {
  syncNativeViewsHidden();
}

function syncDrawer() {
  const app = $("app");
  const narrow = isNarrowWindow();
  app.classList.toggle("sidebar-collapsed", !narrow && !sidebarOpenPref);
  app.classList.toggle("drawer-open", narrow && drawerOpen && !isFullPagePanel(activePanel));
  app.classList.toggle("room-open", activePanel === "room");
  app.classList.toggle("downloads-open", activePanel === "downloads");
  app.classList.toggle("projects-open", activePanel === "projects");
  $("drawer-scrim").classList.toggle("hidden", !(narrow && drawerOpen && !isFullPagePanel(activePanel)));
  const toggle = $<HTMLButtonElement>("drawer-toggle");
  toggle.setAttribute("aria-expanded", String(sidebarVisible()));
  const sidebar = $("sidebar") as HTMLElement & { inert?: boolean };
  const visible = sidebarVisible() && !isFullPagePanel(activePanel);
  sidebar.inert = !visible;
  if (visible) sidebar.removeAttribute("inert");
  else sidebar.setAttribute("inert", "");
  sidebar.setAttribute("aria-hidden", String(!visible));
  syncNativeViewsHidden();
}

function closeDrawer(returnFocus = false) {
  if (!drawerOpen) return;
  drawerOpen = false;
  closeAccountSheet();
  syncDrawer();
  if (returnFocus) $("drawer-toggle").focus();
}

function persistSidebarPref() {
  // Persist the wide preference; revert honestly if the store write
  // fails so the UI never claims a remembered state it did not save.
  const wanted = sidebarOpenPref;
  void invoke<Snapshot>("set_sidebar_open", { open: wanted })
    .then((snap) => render(snap))
    .catch((error) => {
      sidebarOpenPref = !wanted;
      syncDrawer();
      fail(error);
    });
}

function toggleSidebar() {
  closeAccountSheet();
  // A full page replaces the column; ☰ from there goes back to
  // the accounts column instead of toggling a hidden sidebar.
  if (isFullPagePanel(activePanel)) { showPanel("accounts"); return; }
  if (isNarrowWindow()) {
    drawerOpen = !drawerOpen;
    syncDrawer();
    if (drawerOpen) $("sidebar").querySelector<HTMLElement>("button, select, input, summary")?.focus();
    else $("drawer-toggle").focus();
    return;
  }
  sidebarOpenPref = !sidebarOpenPref;
  syncDrawer();
  persistSidebarPref();
}

/** Switch panels (rail icons). Accounts/route/privacy/settings
 *  live in the 200px column; Projects is a wider 340px sidebar
 *  with the chat still visible; Room is the only full page. */
function setPanel(panel: PanelId) {
  activePanel = panel;
  if (isFullPagePanel(panel)) drawerOpen = false;
  for (const id of ["accounts", "projects", "route", "privacy", "settings", "room", "downloads"] as PanelId[]) {
    $(`panel-${id}`).classList.toggle("hidden", id !== panel);
  }
  syncDrawer();
  document.querySelectorAll<HTMLButtonElement>(".rail-btn[data-panel]").forEach((button) => {
    const active = button.dataset.panel === panel;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  // The virtual list measures its viewport; re-window after the
  // panel (and its height) becomes visible again.
  if (panel === "accounts") renderAccountWindow();
  if (panel === "projects" && snapshot) renderProjectsPage(snapshot);
  // Fresh every entry: a download may have finished, or the
  // folder may have changed in Settings, since the last look.
  if (panel === "downloads") void loadDownloads();
}

/** Make the column visible without toggling it shut: rail icons,
 *  top-bar search/settings and status-strip items land here. */
function ensureColumnVisible() {
  if (isNarrowWindow()) {
    if (!drawerOpen) {
      drawerOpen = true;
      syncDrawer();
    }
    return;
  }
  if (!sidebarOpenPref) {
    sidebarOpenPref = true;
    syncDrawer();
    persistSidebarPref();
  }
}

function showPanel(panel: PanelId) {
  setPanel(panel);
  if (!isFullPagePanel(panel)) ensureColumnVisible();
}

function wireRail() {
  document.querySelectorAll<HTMLButtonElement>(".rail-btn[data-panel]").forEach((button) => {
    button.addEventListener("click", () => {
      const panel = button.dataset.panel as PanelId;
      // Clicking the active panel's icon collapses the column
      // (wide) / closes the drawer (narrow), like the ☰ button.
      if (isFullPagePanel(panel) && panel === activePanel) {
        showPanel("accounts");
        return;
      }
      if (panel === activePanel && sidebarVisible()) {
        toggleSidebar();
        return;
      }
      showPanel(panel);
    });
  });
  $("topbar-search").addEventListener("click", () => {
    showPanel("accounts");
    const search = $<HTMLInputElement>("account-search");
    search.focus();
    search.select();
  });
  $("topbar-settings").addEventListener("click", () => showPanel("settings"));
  $("room-back").addEventListener("click", () => showPanel("accounts"));
  $("status-route").addEventListener("click", () => showPanel("route"));
  $("status-ram").addEventListener("click", () => showPanel("settings"));
  $("status-download").addEventListener("click", () => showPanel("downloads"));
  $("status-warnings").addEventListener("click", () => showPanel("settings"));
}

function wireDrawer() {
  $("drawer-toggle").addEventListener("click", toggleSidebar);
  $("drawer-scrim").addEventListener("click", () => closeDrawer(true));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || overlayBlockingShortcuts()) return;
    if (isFullPagePanel(activePanel)) { showPanel("accounts"); return; }
    if (isNarrowWindow() && drawerOpen) closeDrawer(true);
  });
  window.addEventListener("resize", () => {
    const narrow = isNarrowWindow();
    if (narrow !== wasNarrow) {
      // Crossing the breakpoint always lands closed in narrow and
      // back on the remembered preference in wide; a drawer left
      // "open" across the crossing covered the page unexpectedly.
      wasNarrow = narrow;
      drawerOpen = false;
      closeAccountSheet();
    }
    syncDrawer();
  });
  syncDrawer();
}

// ------------------------------------------------- downloads page
// Full-page manager for the files directly inside the download
// folder. The backend (download_files.rs) owns every guard: the
// shell sends only a plain file name plus the folder string the
// backend handed out, and delete sends exactly the names that
// were on screen when the user confirmed. File names are always
// rendered as text, never HTML.

interface DownloadFileEntry {
  name: string;
  sizeBytes: number;
  modifiedMs: number;
  isImage: boolean;
}
interface DownloadListing {
  folder: string;
  customFolderUnavailable: boolean;
  files: DownloadFileEntry[];
  totalFiles: number;
  totalBytes: number;
  truncated: boolean;
}
interface DownloadDeleteOutcome {
  deleted: number;
  failed: string[];
  listing: DownloadListing;
}

let downloadsListing: DownloadListing | null = null;
let downloadsError: string | null = null;
let downloadsStatus = "";
let downloadsBusy = false;
let downloadsLoadSeq = 0;
/** Thumbnail data URLs by folder+name+size+mtime; null means
 *  "asked, none available" so scrolling never re-asks. */
const downloadThumbCache = new Map<string, string | null>();
let downloadThumbObserver: IntersectionObserver | null = null;
let downloadThumbsInFlight = 0;
const downloadThumbQueue: Array<() => void> = [];

function clearDownloadsForLock() {
  if (!downloadsListing && !downloadsError && !downloadsStatus) return;
  downloadsListing = null;
  downloadsError = null;
  downloadsStatus = "";
  downloadsLoadSeq++;
  downloadThumbCache.clear();
  renderDownloads();
}

function formatDownloadBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = new Intl.NumberFormat(uiLanguage() === "id" ? "id-ID" : "en-US", {
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
  return `${text} ${units[unit]}`;
}

function formatDownloadTime(modifiedMs: number): string {
  if (!Number.isFinite(modifiedMs) || modifiedMs <= 0) return t("dlUnknownTime");
  return new Intl.DateTimeFormat(uiLanguage() === "id" ? "id-ID" : "en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(modifiedMs));
}

/** Kinds that can run code or open a page when opened: one
 *  explicit confirmation first, never a bare click. Grouped:
 *  executables/installers, scripts, launchers/shortcuts,
 *  macro-carrying documents, disk images, page-like files,
 *  and certificate imports. Plain data (pdf, docx, zip,
 *  images, media) opens directly. */
const RISKY_DOWNLOAD_EXTS = new Set([
  // Executables, installers, packages, loadable code.
  "exe", "msi", "msp", "mst", "cab", "com", "scr", "pif", "cpl",
  "msc", "dll", "sys", "drv", "ocx", "ax", "vxd", "dylib", "so",
  "app", "appx", "appxbundle", "msix", "msixbundle", "appinstaller",
  "application", "appref-ms", "gadget", "xbap", "xaml", "air",
  "jnlp", "jar", "war", "ear", "class", "dex", "wasm", "swf",
  "pkg", "mpkg", "xip", "deb", "rpm", "apk", "aab", "xapk", "ipa",
  "appimage", "flatpak", "flatpakref", "snap", "run", "bin",
  "elf", "out", "ko", "efi",
  // Browser / editor extension packages install code.
  "vsix", "crx", "xpi",
  // Scripts and script hosts.
  "bat", "cmd", "ps1", "ps2", "psm1", "psd1", "psc1", "psc2",
  "vbs", "vbe", "vb", "js", "jse", "mjs", "cjs", "wsf", "wsh",
  "sct", "wsc", "hta", "htc", "sh", "bash", "zsh", "fish", "ksh",
  "csh", "tcsh", "dash", "ash", "nu", "elv", "xonsh", "command",
  "terminal", "py", "pyw", "rb", "pl", "pm", "php", "php3",
  "php4", "php5", "phar", "lua", "tcl", "awk", "groovy", "scala",
  "r", "jl", "ipynb", "applescript", "scpt", "workflow", "action",
  // Launchers, shortcuts, and shell-integration files.
  "lnk", "url", "webloc", "desktop", "scf", "shb", "shs", "xnk",
  "library-ms", "search-ms", "settingcontent-ms", "reg", "inf",
  "ins", "isp", "theme", "themepack", "deskthemepack", "diagcab",
  "diagcfg", "diagpack", "chm", "hlp", "ade", "adp", "bas",
  "cda", "dscconfig", "fxp", "htr", "idc", "mde", "nsh", "pst",
  "tmp",
  // Macro-carrying documents (macro-enabled OOXML, legacy
  // binary Office, LibreOffice, Access, RTF/HWP carriers).
  "doc", "dot", "docm", "dotm", "docb", "xls", "xlt", "xlsm",
  "xltm", "xlsb", "xlam", "xla", "xll", "wll", "ppt", "pot",
  "pps", "ppa", "pptm", "potm", "ppam", "ppsm", "sldm", "vsd",
  "vsdm", "vssm", "vstm", "mdb", "accdb", "accde", "accdt",
  "odt", "ods", "odp", "odg", "odb", "rtf", "hwp",
  // Disk / VM images (mounting one is an install step).
  "iso", "img", "dmg", "sparseimage", "cdr", "toast", "nrg",
  "mdf", "ccd", "cue", "daa", "uif", "vhd", "vhdx", "vmdk",
  "vdi", "qcow", "qcow2", "hdd", "ova", "ovf", "wim", "esd",
  "swm", "vfd",
  // Page-like: opens in a browser/mail client and can script
  // or phish from a local file.
  "html", "htm", "xhtml", "xht", "shtml", "mht", "mhtml", "svg",
  "xml", "xsl", "xslt", "htt", "asp", "aspx", "jsp", "eml", "msg",
  // Certificate / key imports.
  "cer", "crt", "der", "p7b", "pfx", "p12",
]);
function isRiskyDownload(name: string): boolean {
  // A colon is an NTFS alternate-stream separator
  // ("notes.txt:payload"), never a plain downloaded name.
  if (name.includes(":")) return true;
  // Windows strips trailing dots/spaces, so "setup.exe." and
  // "setup.exe " still open as the executable.
  const trimmed = name.replace(/[. ]+$/, "");
  const dot = trimmed.lastIndexOf(".");
  // No extension (or only a leading dot, ".hidden"): on
  // Linux/macOS this is exactly how binaries and shebang
  // scripts arrive, and the OS decides by content, not name.
  if (dot <= 0) return true;
  return RISKY_DOWNLOAD_EXTS.has(trimmed.slice(dot + 1).toLowerCase());
}

function downloadThumbKey(folder: string, entry: DownloadFileEntry): string {
  return `${folder}\n${entry.name}\n${entry.sizeBytes}\n${entry.modifiedMs}`;
}

function queueDownloadThumb(job: () => Promise<void>) {
  const run = () => {
    downloadThumbsInFlight++;
    void job().finally(() => {
      downloadThumbsInFlight--;
      downloadThumbQueue.shift()?.();
    });
  };
  if (downloadThumbsInFlight < 3) run();
  else downloadThumbQueue.push(run);
}

function fillDownloadThumb(
  thumb: HTMLElement,
  folder: string,
  entry: DownloadFileEntry,
) {
  const key = downloadThumbKey(folder, entry);
  const cached = downloadThumbCache.get(key);
  if (cached !== undefined) {
    if (cached) showDownloadThumb(thumb, cached);
    return;
  }
  if (!downloadThumbObserver) {
    downloadThumbObserver = new IntersectionObserver(
      (records) => {
        for (const record of records) {
          if (!record.isIntersecting) continue;
          const el = record.target as HTMLElement;
          downloadThumbObserver?.unobserve(el);
          const job = (el as HTMLElement & { __thumbJob?: () => Promise<void> })
            .__thumbJob;
          if (job) queueDownloadThumb(job);
        }
      },
      { root: $("panel-downloads"), rootMargin: "200px" },
    );
  }
  (thumb as HTMLElement & { __thumbJob?: () => Promise<void> }).__thumbJob =
    async () => {
      if (!thumb.isConnected || downloadThumbCache.has(key)) return;
      let url: string | null = null;
      try {
        url = await invoke<string | null>("download_file_thumbnail", {
          folder,
          name: entry.name,
        });
      } catch {
        url = null; // gone or unreadable: the icon stays, no toast spam
      }
      downloadThumbCache.set(key, url);
      // Bound the cache: 500 scrolled-past thumbnails must not
      // pin hundreds of MB of data URLs in the shell.
      while (downloadThumbCache.size > 120) {
        const oldest = downloadThumbCache.keys().next().value;
        if (oldest === undefined) break;
        downloadThumbCache.delete(oldest);
      }
      if (url && thumb.isConnected) showDownloadThumb(thumb, url);
    };
  downloadThumbObserver.observe(thumb);
}

function showDownloadThumb(thumb: HTMLElement, url: string) {
  const img = document.createElement("img");
  img.alt = "";
  img.setAttribute("aria-hidden", "true");
  // A file that changed mid-read can pass the header check yet
  // fail to decode; fall back to the plain icon, never a
  // broken-image glyph.
  img.onerror = () => {
    thumb.innerHTML =
      '<svg viewBox="0 0 24 24"><path d="M7 3.5h7L19 8.5v12H7z"/><path d="M14 3.5v5h5"/></svg>';
  };
  img.src = url;
  thumb.replaceChildren(img);
}

function renderDownloads() {
  const list = $("downloads-list");
  if (snapshot?.locked) {
    // Nothing file-shaped renders behind the lock screen, even
    // if an action that started before locking finishes now.
    downloadThumbObserver?.disconnect();
    list.replaceChildren();
    $("downloads-folder").textContent = "";
    $("downloads-summary").textContent = "";
    $("downloads-status").textContent = "";
    $("downloads-fallback").classList.add("hidden");
    return;
  }
  const listing = downloadsListing;
  $<HTMLButtonElement>("downloads-refresh").disabled = downloadsBusy;
  $<HTMLButtonElement>("downloads-open-folder").disabled =
    downloadsBusy || !listing;
  $<HTMLButtonElement>("downloads-delete-all").disabled =
    downloadsBusy || !listing || listing.files.length === 0;
  $("downloads-folder").textContent = listing
    ? t("dlFolderLine", { folder: listing.folder })
    : "";
  $("downloads-fallback").classList.toggle(
    "hidden",
    !(listing?.customFolderUnavailable),
  );
  $("downloads-summary").textContent = listing
    ? listing.truncated
      ? t("dlSummaryTruncated", {
          shown: listing.files.length,
          count: listing.totalFiles,
          size: formatDownloadBytes(listing.totalBytes),
        })
      : t("dlSummary", {
          count: listing.totalFiles,
          size: formatDownloadBytes(listing.totalBytes),
        })
    : "";
  $("downloads-status").textContent = downloadsStatus;
  // Rows are rebuilt below; drop observations of the old ones so
  // detached thumbs are not pinned by the observer.
  downloadThumbObserver?.disconnect();
  list.replaceChildren();

  if (!listing) {
    const box = document.createElement("div");
    if (downloadsError) {
      box.className = "downloads-error";
      const note = document.createElement("p");
      note.className = "note";
      note.textContent = downloadsError;
      const retry = document.createElement("button");
      retry.className = "btn btn-primary";
      retry.type = "button";
      retry.textContent = t("dlRetry");
      retry.disabled = downloadsBusy;
      retry.addEventListener("click", () => void loadDownloads());
      box.append(note, retry);
    } else {
      box.className = "downloads-empty";
      const note = document.createElement("p");
      note.className = "note";
      note.textContent = t("dlLoading");
      box.append(note);
    }
    list.append(box);
    return;
  }

  if (listing.files.length === 0) {
    const box = document.createElement("div");
    box.className = "downloads-empty";
    const title = document.createElement("p");
    title.className = "downloads-empty-title";
    title.textContent = t("dlEmptyTitle");
    const body = document.createElement("p");
    body.className = "note";
    body.textContent = t("dlEmptyBody");
    box.append(title, body);
    list.append(box);
    return;
  }

  listing.files.forEach((entry, index) => {
    const row = document.createElement("div");
    row.className = "download-row";
    const thumb = document.createElement("div");
    thumb.className = "download-thumb";
    thumb.setAttribute("aria-hidden", "true");
    thumb.innerHTML =
      '<svg viewBox="0 0 24 24"><path d="M7 3.5h7L19 8.5v12H7z"/><path d="M14 3.5v5h5"/></svg>';
    if (entry.isImage) fillDownloadThumb(thumb, listing.folder, entry);

    const main = document.createElement("div");
    main.className = "download-main";
    const name = document.createElement("p");
    name.className = "download-name";
    name.textContent = entry.name;
    name.title = entry.name;
    const meta = document.createElement("p");
    meta.className = "download-meta";
    meta.textContent = `${formatDownloadBytes(entry.sizeBytes)} · ${formatDownloadTime(entry.modifiedMs)}`;
    main.append(name, meta);

    const actions = document.createElement("div");
    actions.className = "download-actions";
    const open = document.createElement("button");
    open.className = "btn btn-secondary";
    open.type = "button";
    open.textContent = t("dlOpen");
    open.disabled = downloadsBusy;
    open.setAttribute("aria-label", `${t("dlOpen")} ${entry.name}`);
    open.addEventListener("click", () => openDownload(entry));
    const del = document.createElement("button");
    del.className = "btn btn-danger download-delete";
    del.type = "button";
    del.textContent = t("dlDelete");
    del.disabled = downloadsBusy;
    del.setAttribute("aria-label", `${t("dlDelete")} ${entry.name}`);
    del.addEventListener("click", () => confirmDeleteDownload(entry, index));
    actions.append(open, del);
    row.append(thumb, main, actions);
    list.append(row);
  });
}

async function loadDownloads() {
  if (downloadsBusy) return;
  const seq = ++downloadsLoadSeq;
  downloadsBusy = true;
  if (!downloadsListing) downloadsError = null;
  renderDownloads();
  try {
    const listing = await invoke<DownloadListing>("list_download_files");
    if (seq !== downloadsLoadSeq) return;
    downloadsListing = listing;
    downloadsError = null;
  } catch (error) {
    if (seq !== downloadsLoadSeq) return;
    if (downloadsListing) fail(error);
    else downloadsError = plainErrorText(error);
  } finally {
    // Always clear busy: locking mid-load invalidates the seq,
    // and a stuck busy flag would disable the page for good.
    downloadsBusy = false;
    renderDownloads();
  }
}

function openDownload(entry: DownloadFileEntry) {
  const listing = downloadsListing;
  if (!listing || downloadsBusy) return;
  const doOpen = async () => {
    downloadsBusy = true;
    renderDownloads();
    try {
      await invoke("open_download_file", {
        folder: listing.folder,
        name: entry.name,
      });
    } catch (error) {
      fail(error);
    } finally {
      downloadsBusy = false;
      renderDownloads();
    }
  };
  if (isRiskyDownload(entry.name)) {
    showModal({
      title: t("dlRiskyTitle", { name: entry.name }),
      bodyHtml: `<p>${escapeHtml(t("dlRiskyBody"))}</p>`,
      okLabel: t("dlRiskyConfirm"),
      onOk: () => void doOpen(),
    });
    return;
  }
  void doOpen();
}

function failedNamesText(failed: string[]): string {
  const shown = failed.slice(0, 5).join(", ");
  return failed.length > 5 ? `${shown} … (+${failed.length - 5})` : shown;
}

async function runDeleteDownloads(
  names: string[],
  focusIndex: number,
  successText: (outcome: DownloadDeleteOutcome) => string,
) {
  const listing = downloadsListing;
  if (!listing || downloadsBusy) return;
  downloadsBusy = true;
  renderDownloads();
  try {
    const outcome = await invoke<DownloadDeleteOutcome>(
      "delete_download_files",
      { folder: listing.folder, names },
    );
    if (snapshot?.locked) {
      clearDownloadsForLock();
      return;
    }
    downloadsListing = outcome.listing;
    downloadsError = null;
    if (outcome.failed.length === 0) {
      downloadsStatus = successText(outcome);
    } else if (outcome.deleted > 0) {
      downloadsStatus = t("dlDeletePartial", {
        deleted: outcome.deleted,
        failed: outcome.failed.length,
        names: failedNamesText(outcome.failed),
      });
    } else {
      downloadsStatus = t("dlDeleteFailedAll", {
        failed: outcome.failed.length,
        names: failedNamesText(outcome.failed),
      });
    }
    toast(downloadsStatus);
  } catch (error) {
    fail(error);
  } finally {
    downloadsBusy = false;
    renderDownloads();
    // The button that opened the confirm may be gone with its
    // row; land focus on the next row (or Refresh when empty)
    // instead of dropping it to the page body.
    if (activePanel === "downloads" && !snapshot?.locked) {
      const buttons = document.querySelectorAll<HTMLButtonElement>(
        "#downloads-list .download-delete",
      );
      const target =
        buttons[Math.min(focusIndex, buttons.length - 1)] ??
        $<HTMLButtonElement>("downloads-refresh");
      target.focus();
    }
  }
}

function confirmDeleteDownload(entry: DownloadFileEntry, index: number) {
  if (downloadsBusy) return;
  showModal({
    title: t("dlDeleteTitle", { name: entry.name }),
    bodyHtml: `<p>${escapeHtml(t("dlDeleteBody"))}</p>`,
    okLabel: t("dlDeleteConfirm"),
    onOk: () =>
      void runDeleteDownloads([entry.name], index, () =>
        t("dlDeletedOne", { name: entry.name }),
      ),
  });
}

function confirmDeleteAllDownloads() {
  const listing = downloadsListing;
  if (!listing || downloadsBusy || listing.files.length === 0) return;
  const names = listing.files.map((f) => f.name);
  const shownBytes = listing.files.reduce((sum, f) => sum + f.sizeBytes, 0);
  showModal({
    title: t("dlDeleteAllTitle", { count: names.length }),
    bodyHtml: `<p>${escapeHtml(
      listing.truncated
        ? t("dlDeleteAllTruncatedBody", {
            shown: names.length,
            size: formatDownloadBytes(shownBytes),
          })
        : t("dlDeleteAllBody", { size: formatDownloadBytes(shownBytes) }),
    )}</p>`,
    okLabel: t("dlDeleteConfirm"),
    onOk: () =>
      void runDeleteDownloads(names, 0, (outcome) =>
        t("dlDeletedMany", { count: outcome.deleted }),
      ),
  });
}

function wireDownloads() {
  $("downloads-back").addEventListener("click", () => showPanel("accounts"));
  $("downloads-refresh").addEventListener("click", () => {
    downloadsStatus = "";
    void loadDownloads();
  });
  $("downloads-open-folder").addEventListener("click", async () => {
    const listing = downloadsListing;
    if (!listing || downloadsBusy) return;
    downloadsBusy = true;
    renderDownloads();
    try {
      await invoke("open_download_folder", { folder: listing.folder });
    } catch (error) {
      fail(error);
    } finally {
      downloadsBusy = false;
      renderDownloads();
    }
  });
  $("downloads-delete-all").addEventListener("click", confirmDeleteAllDownloads);
  $("download-manage").addEventListener("click", () => showPanel("downloads"));
  renderDownloads();
}

// A modal can open another modal from its OK handler (change-lock
// asks current password, then the new one). The generation token
// stops the outer handler's close() from closing the inner modal —
// that bug made "change app lock password" impossible.
let modalGeneration = 0;
let modalBusy = false;
let modalForceClose: (() => void) | null = null;

/** Lock engaged with a modal open: close it without running OK
 *  or Cancel. Bumping the generation invalidates an in-flight
 *  onOk handler, so its completion cannot resurrect UI (or a
 *  follow-up modal) behind the lock screen; the backend locked
 *  gates refuse the destructive command itself. */
function forceCloseModal() {
  modalForceClose?.();
}
let pendingMediaRequests: MediaPermissionRequest[] = [];

function showModal(options: ModalOptions) {
  // No dialog may open behind the lock screen (an async handler
  // finishing after lock used to stack one there). The lock
  // reset flow uses native confirm, never this modal.
  if (appLocked) return;
  closeAccountSheet();
  const generation = ++modalGeneration;
  modalBusy = false;
  const backdrop = $("modal-backdrop");
  const modal = $("modal");
  const input = $<HTMLInputElement>("modal-input");
  const previouslyFocused = document.activeElement as HTMLElement | null;
  $("modal-title").textContent = options.title;
  $("modal-body").innerHTML = options.bodyHtml ?? "";
  modal.classList.toggle("wide", Boolean(options.wide));
  if (options.input) {
    input.classList.remove("hidden");
    input.value = options.input.value;
    input.placeholder = options.input.placeholder;
    input.type = options.input.password ? "password" : "text";
  } else {
    input.classList.add("hidden");
    input.value = "";
  }
  const ok = $<HTMLButtonElement>("modal-ok");
  const cancel = $<HTMLButtonElement>("modal-cancel");
  const extra = $<HTMLButtonElement>("modal-extra");
  extra.disabled = false;
  extra.classList.toggle("hidden", !options.extraLabel);
  extra.textContent = options.extraLabel ?? "";
  // Always reset button state: a previous modal (e.g. import with an
  // unsupported provider) must never leave OK disabled for the next one.
  ok.disabled = false;
  ok.style.opacity = "1";
  cancel.disabled = false;
  ok.textContent = options.okLabel ?? "OK";
  if (options.cancelLabel === null) {
    cancel.classList.add("hidden");
  } else {
    cancel.classList.remove("hidden");
    cancel.textContent = options.cancelLabel ?? t("cancel");
  }
  // Explicit <summary> toggling inside dialogs: native details
  // toggling proved unreliable in the Linux webview smoke test
  // (sidebar details toggled, modal summaries did not), so do not
  // depend on the native behaviour for the guide/paste expanders.
  // Delegated, because some dialog content (the provider guide) is
  // rendered after showModal returns.
  $("modal-body").onclick = (event) => {
    const summary = (event.target as HTMLElement).closest("summary");
    if (!summary) return;
    event.preventDefault();
    const details = summary.parentElement as HTMLDetailsElement | null;
    if (details) details.open = !details.open;
  };
  modalOpen = true;
  backdrop.classList.remove("hidden");
  fitModal();
  window.addEventListener("resize", fitModal);
  $("modal-body").scrollTop = 0;
  backdrop.scrollTop = 0;
  void setNativeViewsHiddenForModal(true);
  syncOverlayInert();
  // Focus inside the dialog: the field to fill if there is one,
  // otherwise Cancel (safe default — Enter must not delete), or OK
  // when there is no Cancel. Focus used to stay on the opener
  // behind the modal, so Enter/Space could re-trigger it.
  const bodyField = $("modal-body").querySelector<HTMLElement>(
    "input, select, textarea",
  );
  if (options.input) {
    input.focus();
    input.select();
  } else if (bodyField) {
    bodyField.focus();
  } else if (options.cancelLabel !== null) {
    cancel.focus();
  } else {
    ok.focus();
  }

  const close = () => {
    if (!modalOpen || generation !== modalGeneration) return;
    modalOpen = false;
    if (modalForceClose === forceClose) modalForceClose = null;
    backdrop.classList.add("hidden");
    window.removeEventListener("resize", fitModal);
    ok.onclick = null;
    cancel.onclick = null;
    extra.onclick = null;
    backdrop.onclick = null;
    document.onkeydown = null;
    syncOverlayInert();
    if (pendingMediaRequests.length === 0) void setNativeViewsHiddenForModal(false);
    if (previouslyFocused?.isConnected) previouslyFocused.focus();
    // A mic/camera prompt that arrived while this modal was open
    // was queued, not dropped.
    flushPendingMedia();
  };
  const forceClose = () => {
    if (!modalOpen || generation !== modalGeneration) return;
    modalGeneration++;
    modalOpen = false;
    modalBusy = false;
    if (modalForceClose === forceClose) modalForceClose = null;
    backdrop.classList.add("hidden");
    window.removeEventListener("resize", fitModal);
    ok.onclick = null;
    cancel.onclick = null;
    extra.onclick = null;
    backdrop.onclick = null;
    document.onkeydown = null;
    input.onkeydown = null;
    syncOverlayInert();
    options.onForceClose?.();
  };
  modalForceClose = forceClose;
  cancel.onclick = async () => {
    if (modalBusy || appLocked) return;
    modalBusy = true;
    try {
      await options.onCancel?.();
    } catch {
      // Closing must never be blocked by the cancel action.
    }
    modalBusy = false;
    close();
  };
  extra.onclick = async () => {
    if (extra.disabled || modalBusy || appLocked) return;
    modalBusy = true;
    extra.disabled = true;
    try {
      await options.onExtra?.();
      modalBusy = false;
      close();
    } catch {
      modalBusy = false;
      if (generation === modalGeneration) extra.disabled = false;
    }
  };
  const dismiss = () => {
    // Backdrop/Escape are Cancel by another name: run onCancel
    // (the media prompt records Block there) instead of silently
    // dropping the decision and re-prompting on the next attempt.
    if (modalBusy) return;
    cancel.click();
  };
  backdrop.onclick = (event) => {
    // While OK is running (import/delete/backup) a stray backdrop
    // click or Escape must not close the dialog mid-action: the
    // action would finish invisibly behind the account page.
    if (event.target === backdrop) dismiss();
  };
  document.onkeydown = (event) => {
    if (appLocked) return;
    if (event.key === "Escape") dismiss();
    // Enter in a dialog field submits, like the modal's own input
    // always did — password fields in bodyHtml (session export/
    // import) must not be dead keys. Textareas keep Enter for
    // new lines; buttons/selects keep their native behaviour.
    if (event.key === "Enter") {
      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement &&
        modal.contains(target) &&
        !["checkbox", "radio", "button", "submit", "file"].includes(target.type)
      ) {
        event.preventDefault();
        ok.click();
        return;
      }
    }
    if (event.key === "Tab") {
      // Keep Tab inside the dialog (aria-modal promise).
      const focusables = Array.from(
        modal.querySelectorAll<HTMLElement>(
          "button, input, select, textarea, summary, a[href], [tabindex]",
        ),
      ).filter(
        (el) =>
          !el.classList.contains("hidden") &&
          !(el as HTMLButtonElement).disabled &&
          el.offsetParent !== null,
      );
      if (focusables.length === 0) return;
      if (!modal.contains(document.activeElement)) {
        event.preventDefault();
        focusables[0].focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  ok.onclick = async () => {
    if (ok.disabled || modalBusy || appLocked) return;
    const value = input.value;
    const wasDisabled = ok.disabled;
    modalBusy = true;
    ok.disabled = true;
    cancel.disabled = true;
    extra.disabled = true;
    try {
      const keepOpen = (await options.onOk?.(value)) === false;
      modalBusy = false;
      if (generation !== modalGeneration) return; // a newer modal owns the UI
      if (keepOpen) {
        ok.disabled = wasDisabled;
        cancel.disabled = false;
        extra.disabled = false;
        return;
      }
      close();
    } catch (error) {
      modalBusy = false;
      if (generation !== modalGeneration) return;
      // Show the error inside the modal (visible, copyable) instead of
      // only a toast that the native account view could cover.
      const text = plainErrorText(error);
      let errorEl = document.getElementById("modal-error");
      if (!errorEl) {
        errorEl = document.createElement("p");
        errorEl.id = "modal-error";
        errorEl.className = "modal-error";
        $("modal-body").appendChild(errorEl);
      }
      errorEl.textContent = text;
      errorEl.scrollIntoView({ block: "nearest" });
      ok.disabled = wasDisabled;
      cancel.disabled = false;
      extra.disabled = false;
      // No toast here: the in-modal error is the single source.
    }
  };
  input.onkeydown = (event) => {
    if (event.key === "Enter") ok.click();
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// --------------------------------------------------------------- render

function applyTheme(theme: string) {
  const dark =
    theme === "dark" ||
    (theme === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelectorAll<HTMLButtonElement>(".theme-seg").forEach((button) => {
    const active = button.dataset.theme === theme;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

// List rebuild signatures: render() runs on every state-changed
// event, and rebuilding the account/profile lists each time dropped
// keyboard focus and swallowed clicks that landed mid-rebuild.
// Rebuild only when what the list shows actually changed.
let lastProfileSig = "";
let lastAltSig = "";
let lastMediaSig = "";

function snapshotLanguage(snap: Snapshot): UiLanguage {
  return snap.uiLanguage === "id" || snap.uiLanguage === "en"
    ? snap.uiLanguage
    : navigator.language?.toLowerCase().startsWith("id")
      ? "id"
      : "en";
}

/** Last finished download from the backend activity log
 *  (kind "download-done", detail = file extension). The snapshot
 *  has no dedicated field, so this is the honest source; null
 *  when nothing has finished yet. */
function lastDownload(snap: Snapshot): { ext: string; at: number } | null {
  const raw = snap.activity ?? snap.activityLog ?? snap.activity_log;
  if (!Array.isArray(raw)) return null;
  let best: { ext: string; at: number } | null = null;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    if (obj.kind !== "download-done") continue;
    const rawAt = obj.ts ?? obj.at ?? obj.time ?? obj.timestamp ?? obj.createdAt;
    const at =
      typeof rawAt === "number" && rawAt > 0
        ? rawAt < 1e12 ? rawAt * 1000 : rawAt
        : 0;
    const ext = typeof obj.detail === "string" && obj.detail ? obj.detail : "";
    if (!best || at >= best.at) best = { ext, at };
  }
  return best;
}

/** 22px status strip: route state, IP proof, timezone/language
 *  following the route, last measured RAM, last download. Every
 *  value comes from the snapshot/activity log — nothing invented. */
function renderStatusStrip(snap: Snapshot) {
  const route = $("status-route");
  const routeText =
    snap.phase === "connected"
      ? snap.route.kind === "manual"
        ? t("statusProxyOn")
        : snap.route.kind === "xray"
          ? t("statusXrayOn")
          : snap.route.kind === "ssh"
            ? t("statusSshOn")
            : t("statusVpnOn")
      : snap.phase === "connecting"
        ? t("statusConnecting")
        : snap.phase === "failed"
          ? t("statusBlocked")
          : t("statusDirect");
  route.textContent = `${snap.phase === "connected" ? "● " : ""}${routeText}`;
  route.className = `status-item${
    snap.phase === "connected"
      ? " route-on"
      : snap.phase === "connecting"
        ? " route-busy"
        : snap.phase === "failed"
          ? " route-fail"
          : ""
  }`;
  $("status-ip").textContent =
    snap.phase === "connected" && snap.publicIp
      ? t("statusIpVerified", { ip: snap.publicIp })
      : snap.phase === "off" && snap.publicIp
        ? t("statusIpPublic", { ip: snap.publicIp })
        : snap.phase === "connecting" || snap.phase === "failed"
          ? t("statusIpUnverified")
          : t("statusIpUnknown");
  const eff = snap.effectiveIsolation;
  $("status-iso").textContent = t("statusFollowsRoute", {
    tz: eff.timezone ?? t("systemTimezone"),
    lang: eff.language ?? t("systemLanguage"),
  });
  const ram = $("status-ram");
  ram.textContent =
    lastRamMb !== null
      ? t("statusRamMeasured", { mb: lastRamMb })
      : t("statusRamUnknown");
  ram.title = t("statusRamTitle");
  const download = lastDownload(snap);
  $("status-download").textContent = download
    ? t("statusLastDownload", {
        ext: download.ext || "?",
        time: download.at
          ? new Date(download.at).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            })
          : "—",
      })
    : t("statusNoDownload");
  const warnings = plainWarnings(snap);
  $("status-warnings-wrap").classList.toggle("hidden", warnings.length === 0);
  $("status-warnings").textContent = t("statusWarnings", { n: warnings.length });
}

function render(snap: Snapshot, force = false) {
  snapshot = snap;
  appLocked = snap.locked;
  // Share with roomchat overlays (portaled to <body>): locking
  // closes them and refuses new asks instead of focus-stealing
  // behind the lock screen.
  setRoomAppLocked(snap.locked);
  // App UI language: the stored choice wins; until the user picks,
  // follow the system language (Indonesian system -> Bahasa
  // Indonesia, anything else -> English). Separate from the
  // privacy-isolation language pages see.
  const lang = snapshotLanguage(snap);
  const langChanged = lang !== uiLanguage();
  if (langChanged) setUiLanguage(lang);
  // Dynamic download rows carry their own labels; a language
  // flip re-renders them from the listing already in hand.
  if (langChanged && downloadsListing) {
    downloadsStatus = ""; // already-shown sentence is old-language
    renderDownloads();
  }
  else if (!staticI18nApplied) {
    // Static shell text must match the i18n table even when the
    // stored language equals the navigator default (setUiLanguage
    // is skipped then, and stale static labels survived).
    staticI18nApplied = true;
    applyStaticI18n();
  }
  // Board copy follows the app language even if it changes while
  // the board is open; re-render only on an actual language flip
  // so snapshot renders never reset the board's scroll position.
  if (announcementOpen && announcementRenderedLang !== lang) {
    renderAnnouncementContent();
  }
  const langSelect = $<HTMLSelectElement>("set-ui-language");
  if (force || document.activeElement !== langSelect) langSelect.value = lang;
  applyTheme(snap.theme);
  $("version-note").textContent = `Muse Deck v${snap.version} · Rust + Tauri`;
  $("version-note").title = t("diagnosticsTitle");

  const dot = $("route-dot");
  const status = $("route-status");
  const ipLine = $("route-ip");
  const message = $("route-message");
  const vpnSwitch = $<HTMLButtonElement>("vpn-switch");
  const banner = $("banner");
  const placeholderTitle = $("placeholder-title");
  const placeholderText = $("placeholder-text");
  const routeActions = $("route-actions");

  const vpnDesired = snap.route.kind === "vpn";
  vpnSwitch.setAttribute("aria-checked", String(vpnDesired && snap.phase !== "failed"));

  // No VPN/proxy mode (Accounts panel): derived from the snapshot
  // route alone, so a route changed in the Internet route panel,
  // by hotkey, or by backup import flips this switch too. Direct
  // on a fresh install therefore shows as on, honestly.
  const noVpnOn = snap.route.kind === "direct";
  const noVpnSwitch = $<HTMLButtonElement>("no-vpn-switch");
  noVpnSwitch.setAttribute("aria-checked", String(noVpnOn));
  noVpnSwitch.disabled = snap.locked || noVpnBusy;
  $("no-vpn-sub").textContent = !noVpnOn
    ? t("noVpnSub")
    : snap.canRestorePreviousRoute
      ? t("noVpnSubOn")
      : snap.noVpnOffConnectsVpnProfile
        ? t("noVpnSubOnVpnFallback")
        : t("noVpnSubOnNoRestore");

  banner.classList.add("hidden");
  banner.classList.remove("fail");
  routeActions.classList.add("hidden");

  // Never leave "Connecting…" without an exit: if it runs long, surface
  // Try again / Use Direct even before the backend gives up.
  if (snap.phase === "connecting") {
    if (connectingSince === null) {
      connectingSince = Date.now();
      window.clearTimeout(connectingTimer);
      connectingTimer = window.setTimeout(() => {
        if (snapshot) render(snapshot);
      }, 46000);
    }
  } else {
    connectingSince = null;
    window.clearTimeout(connectingTimer);
  }
  const connectingTooLong =
    snap.phase === "connecting" &&
    connectingSince !== null &&
    Date.now() - connectingSince > 45000;
  message.classList.remove("fail");
  // Backend message through the plain gate (English + raw detail
  // never reach the panel); the raw text only drives the
  // "Reconnecting" status check below.
  message.textContent = snap.message ? plainBackendText(snap.message) : "";

  if (snap.phase === "off") {
    dot.className = "dot dot-off";
    status.textContent = t("direct");
    ipLine.innerHTML = snap.publicIp
      ? `${t("publicIp")} <strong>${escapeHtml(snap.publicIp)}</strong>`
      : t("ipUnavailable");
    placeholderTitle.textContent = t("preparing");
    placeholderText.textContent = t("oneMoment");
  } else if (snap.phase === "connecting") {
    dot.className = "dot dot-busy";
    const reconnecting = snap.message?.startsWith("Reconnecting") ?? false;
    status.textContent = snap.locked
      ? t("locked")
      : reconnecting
        ? t("reconnecting")
      : snap.route.kind === "manual"
        ? t("connectingProxy")
        : snap.route.kind === "xray"
          ? t("connectingXray")
          : snap.route.kind === "ssh"
            ? t("connectingSsh")
            : t("connectingVpn");
    ipLine.textContent = t("blockedUntilVerified");
    placeholderTitle.textContent = t("connecting");
    placeholderText.textContent = t("connectingPlaceholder");
    if (connectingTooLong) {
      routeActions.classList.remove("hidden");
      message.textContent = t("connectingTooLong");
    }
  } else if (snap.phase === "connected") {
    dot.className = "dot dot-on";
    status.textContent =
      snap.route.kind === "manual"
        ? t("proxyConnected")
        : snap.route.kind === "xray"
          ? t("xrayConnected")
          : snap.route.kind === "ssh"
            ? t("sshConnected")
            : t("vpnConnected");
    ipLine.innerHTML =
      snap.directIp && snap.publicIp
        ? `<span class="from">${escapeHtml(snap.directIp)}</span> → <strong>${escapeHtml(snap.publicIp)}</strong>`
        : snap.publicIp
          ? `${t("publicIp")} <strong>${escapeHtml(snap.publicIp)}</strong>`
          : "";
    placeholderTitle.textContent = t("preparing");
    placeholderText.textContent = t("oneMoment");
  } else {
    dot.className = "dot dot-fail";
    status.textContent = t("blockedRouteFailed");
    ipLine.textContent = t("blockedNothingLeaked");
    message.classList.add("fail");
    if (!snap.message) {
      message.textContent = t("routeFailed");
    }
    // One source for the error: the route panel message above. The
    // top banner used to repeat the same text (field screenshot
    // v0.1.4 showed it three times with the toast).
    banner.classList.add("hidden");
    routeActions.classList.remove("hidden");
    placeholderTitle.textContent = t("trafficBlocked");
    placeholderText.textContent = t("trafficBlockedText");
  }

  // A profile whose stored config cannot be decrypted can never
  // connect by retrying: swap Try again for Re-import.
  const selectedProfile = snap.profiles.find((p) => p.id === snap.selectedProfileId);
  const needsReimport = Boolean(selectedProfile?.needsReimport);
  $("route-reimport").classList.toggle("hidden", !needsReimport);
  $("route-retry").classList.toggle("hidden", needsReimport && snap.route.kind === "vpn");
  if (needsReimport && snap.phase !== "connected") {
    routeActions.classList.remove("hidden");
  }
  $("manual-password-note").classList.toggle("hidden", !snap.manualPasswordNeedsReentry);
  $("manual-pass-delete").classList.toggle("hidden", !snap.manualPasswordSaved);

  // Any visible route error gets a working exit, whatever the phase.
  if (snap.message && snap.phase !== "connecting") {
    routeActions.classList.remove("hidden");
  }

  // Route chip in the top bar: country · route state · timezone ·
  // language, e.g. "SG · VPN on · Asia/Singapore · en-SG". Green
  // only once the tunnel + IP proof passed (phase connected);
  // click re-checks the public IP.
  currentCountryCode = routeCountryCode(snap);
  const ipChip = $("ip-chip");
  const routeLabel =
    snap.phase === "connected"
      ? snap.route.kind === "manual"
        ? "Proxy"
        : snap.route.kind === "xray"
          ? "VLESS/VMess"
          : snap.route.kind === "ssh"
            ? "SSH"
            : t("vpnOnShort")
      : snap.phase === "connecting"
        ? t("connecting").replace("…", "")
        : snap.phase === "failed"
          ? t("blocked")
          : t("vpnOffShort");
  const effForChip = snap.effectiveIsolation;
  ipChip.textContent = [
    currentCountryCode || "—",
    routeLabel,
    effForChip.timezone ?? t("systemTimezone"),
    effForChip.language ?? t("systemLanguage"),
  ].join(" · ");
  ipChip.className = `ip-chip ip-chip-${snap.phase}`;
  renderStatusStrip(snap);
  $("crypto-warning").classList.toggle("hidden", snap.encryptionAvailable);
  $("warnings").innerHTML = plainWarnings(snap)
    .map((w) => `<p class="note note-warn">${escapeHtml(w)}</p>`)
    .join("");

  // Profiles (rebuild only when the shown data changed)
  const profileSig = JSON.stringify([
    uiLanguage(),
    snap.selectedProfileId,
    snap.profiles,
  ]);
  const select = $<HTMLSelectElement>("profile-select");
  if (profileSig !== lastProfileSig) {
  lastProfileSig = profileSig;
  const selectWasFocused = document.activeElement === select;
  select.innerHTML = "";
  if (snap.profiles.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = t("noProfileYet");
    select.appendChild(option);
  }
  for (const profile of snap.profiles) {
    const option = document.createElement("option");
    option.value = profile.id;
    option.textContent = `${profile.name} · ${providerName(providerById(profile.provider), uiLanguage())}${profile.needsReimport ? t("needsReimportSuffix") : ""}`;
    option.selected = profile.id === snap.selectedProfileId;
    select.appendChild(option);
  }

  const profileList = $("profile-list");
  profileList.innerHTML = "";
  for (const profile of snap.profiles) {
    const li = document.createElement("li");
    li.innerHTML = `
      <span class="p-name" title="${escapeHtml(profile.name)}">${escapeHtml(profile.name)}</span>
      <span class="p-meta" title="${escapeHtml(profile.endpointHost)}:${profile.endpointPort}">${escapeHtml(profile.endpointHost)}:${profile.endpointPort}</span>
      ${profile.needsReimport ? `<span class="badge badge-no">${t("needsReimport")}</span><button class="mini-btn" data-action="reimport">${t("reimportConf")}</button>` : ""}
      <button class="mini-btn" data-action="ping">Ping</button>
      <button class="mini-btn" data-action="rename">${t("rename")}</button>
      <button class="mini-btn danger" data-action="delete">${t("delete")}</button>`;
    li.querySelector('[data-action="reimport"]')?.addEventListener("click", () => {
      showImportFlow(profile);
    });
    li.querySelector('[data-action="ping"]')?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.textContent = "…";
      try {
        const ms = await invoke<number>("ping_profile", { profileId: profile.id });
        btn.textContent = `${ms} ms`;
      } catch { btn.textContent = "✗"; }
    });
    li.querySelector('[data-action="rename"]')?.addEventListener("click", () => {
      showModal({
        title: t("renameProfile"),
        input: { value: profile.name, placeholder: t("profileName") },
        okLabel: t("save"),
        onOk: async (value) => {
          if (!value.trim()) throw t("nameRequired");
          await invoke("rename_profile", {
            profileId: profile.id,
            name: value.trim(),
          });
        },
      });
    });
    li.querySelector('[data-action="delete"]')?.addEventListener("click", () => {
      showModal({
        title: t("deleteProfileTitle"),
        bodyHtml: `<p>${t("deleteProfileBody", { name: escapeHtml(profile.name) })}</p>`,
        okLabel: t("delete"),
        onOk: async () => {
          await invoke("delete_profile", { profileId: profile.id });
        },
      });
    });
    profileList.appendChild(li);
  }
  select.title =
    snap.profiles.find((profile) => profile.id === snap.selectedProfileId)
      ?.name ?? "";
  if (selectWasFocused) select.focus();
  }

  // Accounts: ultra-compact column (search/filter/sort, bulk
  // sleep/wake, virtual list, radar, activity log).
  renderAccountHub(snap);
  renderProjectsPage(snap);

  const active = snap.accounts.find((a) => a.id === snap.activeAccountId);
  // "Preparing…" forever is a lie when there is nothing to prepare:
  // no account yet, or the active account is asleep (restart with a
  // sleeping active account used to sit on this placeholder).
  if (snap.phase === "off" || snap.phase === "connected") {
    if (!active) {
      placeholderTitle.textContent = t("noAccountTitle");
      placeholderText.textContent = t("noAccountText");
    } else if (active.sleeping) {
      placeholderTitle.textContent = t("accountSleepingTitle");
      placeholderText.textContent = t("accountSleepingText");
    }
  }
  const urlPill = $("url-pill");
  const urlText = active?.lastUrl ?? "muse.ai";
  urlPill.textContent = urlText.replace(/^https:\/\//, "");
  urlPill.title = urlText;

  // Privacy isolation controls (do not fight the user while editing).
  const iso = snap.isolation;
  const eff = snap.effectiveIsolation;
  const setSelect = (id: string, value: string) => {
    const el = $<HTMLSelectElement>(id);
    // force = revert after a failed save, even though the control
    // still has focus (the focus guard otherwise kept the unsaved
    // value on screen as if it had stuck).
    if (force || document.activeElement !== el) el.value = value;
  };
  setSelect("iso-tz-mode", iso.timezoneMode);
  setSelect("iso-tz-custom", iso.customTimezone);
  setSelect("iso-lang-mode", iso.languageMode);
  setSelect("iso-lang-custom", iso.customLanguage);
  setSelect("iso-geo", iso.geolocation);
  const voiceBlock = $<HTMLInputElement>("iso-voice-block");
  if (force || document.activeElement !== voiceBlock) voiceBlock.checked = iso.blockVoiceCall;
  $("iso-tz-custom").classList.toggle("hidden", iso.timezoneMode !== "custom");
  $("iso-lang-custom").classList.toggle("hidden", iso.languageMode !== "custom");
  const effTz = eff.timezone ?? t("systemTimezone");
  const effLang = eff.language ?? t("systemLanguage");
  $("privacy-summary").textContent = `· ${effTz}`;
  $("iso-effective").textContent = t("pagesSee", {
    tz: effTz,
    lang: effLang,
    geo: eff.geolocation,
    webrtc: eff.blockVoiceCall ? t("voiceCallBlockedSuffix") : t("voiceTcpSuffix"),
    source: eff.source,
  });
  renderMediaPermissions(snap);
  $("zoom-reset").textContent = `${Math.round(snap.zoom * 100)}%`;

  // App settings + lock screen.
  const setChecked = (id: string, value: boolean) => {
    const el = $<HTMLInputElement>(id);
    if (force || document.activeElement !== el) el.checked = value;
  };
  setChecked("set-check-updates", snap.checkUpdates);
  setChecked("set-close-tray", snap.closeToTray);
  // Honest tray state: with no tray icon the toggle cannot
  // hide the window (closing quits), so say that instead of
  // promising keep-alive. Unknown (old backend) shows the
  // normal keep-alive note.
  const trayUnavailable = snap.trayAvailable === false;
  $("close-tray-note").classList.toggle("hidden", trayUnavailable);
  $("close-tray-unavailable").classList.toggle("hidden", !trayUnavailable);
  setSelect("set-hotkey", snap.hotkey);
  setSelect("set-auto-lock", String(snap.autoLockMinutes));
  document
    .querySelectorAll<HTMLOptionElement>("#set-auto-lock option")
    .forEach((option) => {
      const n = Number(option.value);
      if (n > 1) option.textContent = t("minutes", { n });
    });
  $("lock-now").classList.toggle("hidden", !snap.lockEnabled);
  $<HTMLButtonElement>("lock-set").textContent = snap.lockEnabled
    ? t("changeAppLock")
    : t("setAppLock");
  $("lock-note").textContent = snap.lockEnabled ? t("lockNoteOn") : t("lockNoteOff");
  const lockScreen = $("lock-screen");
  const wasLocked = !lockScreen.classList.contains("hidden");
  // The account menu is fixed-position above the sidebar; left open
  // it stayed focusable behind the lock screen (Enter could open a
  // rename/delete modal while locked).
  if (snap.locked) {
    forceCloseModal();
    closeAccountSheet();
    closeInbox();
    // A toast/find bar left up can carry a file name or search
    // text; neither sits behind the lock screen.
    $("toast").classList.add("hidden");
    $("find-bar").classList.add("hidden");
    // File names are the user's business: the lock screen must
    // not leave a readable download list behind it.
    clearDownloadsForLock();
  }
  lockScreen.classList.toggle("hidden", !snap.locked);
  syncOverlayInert();
  if (snap.locked && !wasLocked) {
    $<HTMLInputElement>("lock-password").value = "";
    $("lock-error").classList.add("hidden");
    $<HTMLInputElement>("lock-password").focus();
  }
  if (!snap.locked && wasLocked && (modalOpen || tourIndex >= 0)) {
    // Unlocking must not resurrect the account webview over a modal
    // or tour that was open when the lock engaged.
    void setNativeViewsHiddenForModal(true);
  }
  if (!snap.locked && wasLocked) flushPendingMedia();

  renderAltProfiles(snap);
  $("download-dir-note").textContent = snap.downloadDir ?? t("downloadFolderDefault");
  // Tour forces the sidebar open locally; a snapshot must not
  // slam it shut mid-tour (spotlight would point at nothing).
  if (tourIndex < 0) sidebarOpenPref = snap.sidebarOpen;
  syncDrawer();
  setChecked("set-notifications", snap.notificationsEnabled);
  setChecked("set-notification-sound", snap.notificationSound);
  const startupNote = $("startup-error-note");
  if (snap.startupErrorFile) {
    startupNote.textContent = t("startupErrorNote", { file: snap.startupErrorFile });
    startupNote.classList.remove("hidden");
  } else {
    startupNote.classList.add("hidden");
  }

  // Prefill manual proxy form from saved route (never the password).
  if (snap.route.kind === "manual") {
    manualType = snap.route.proxyType === "http" ? "http" : "socks5";
    updateManualSegments();
    const host = $<HTMLInputElement>("manual-host");
    const port = $<HTMLInputElement>("manual-port");
    const user = $<HTMLInputElement>("manual-user");
    if (document.activeElement !== host) host.value = snap.route.host;
    if (document.activeElement !== port) port.value = String(snap.route.port);
    if (document.activeElement !== user) user.value = snap.route.username;
  }
}

// --------------------------------------------------------------- actions

function updateManualSegments() {
  for (const [id, type] of [
    ["manual-type-socks5", "socks5"],
    ["manual-type-http", "http"],
  ] as const) {
    $(id).classList.toggle("active", manualType === type);
    $(id).setAttribute("aria-pressed", String(manualType === type));
  }
}

async function setRoute(pref: RoutePref) {
  try {
    await invoke("set_route", { pref });
  } catch (error) {
    fail(error);
  }
}

/** Flip no-VPN mode through the backend, which owns the previous
 *  route memory. Turning it on via this switch is confirmed by
 *  the caller first (the VPN switch, Use Direct, and the hotkey
 *  remain separate explicit paths to Direct); turning it off
 *  restores that route, connects the selected VPN profile when
 *  none is remembered, or honestly reports that there is
 *  nothing to restore and stays Direct. */
async function setNoVpnMode(enabled: boolean) {
  if (noVpnBusy) return;
  noVpnBusy = true;
  if (snapshot) render(snapshot);
  try {
    const result = await invoke<{ snapshot: Snapshot; nothingToRestore: boolean }>(
      "set_no_vpn_mode",
      { enabled },
    );
    render(result.snapshot);
    if (result.nothingToRestore) toast(t("noVpnNothingToRestore"));
  } catch (error) {
    fail(error);
  } finally {
    noVpnBusy = false;
    if (snapshot) render(snapshot);
  }
}

function providerGuideHtml(providerId: string): string {
  const provider = providerById(providerId);
  const badge =
    provider.status === "wireguard"
      ? `<span class="badge badge-ok">${t("wireguardSupported")}</span>`
      : provider.status === "openvpn-only"
        ? `<span class="badge badge-no">${t("openvpnOnly")}</span>`
        : `<span class="badge badge-no">${t("notVerified")}</span>`;
  const stepList =
    uiLanguage() === "id" && provider.stepsId ? provider.stepsId : provider.steps;
  const steps =
    stepList.length > 0
      ? `<ol>${stepList.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol>`
      : "";
  const noteText =
    uiLanguage() === "id" && provider.noteId ? provider.noteId : provider.note;
  const note = noteText ? `<p class="provider-note">${escapeHtml(noteText)}</p>` : "";
  const link = provider.guideUrl
    ? `<p><a href="#" id="provider-guide-link">${t("openOfficialGuide", { name: escapeHtml(providerName(provider, uiLanguage())) })}</a></p>`
    : "";
  // The step-by-step guide lives in a closed <details>: it is long, and
  // it must never decide the modal's height or push the footer buttons
  // off-screen. Only the status badge shows up front.
  return `<p>${badge}</p>
    <details id="import-guide-details">
      <summary>${t("howToConf")}</summary>
      ${steps}${note}${link}
      <p class="provider-note">${t("confPrivateKeyNote")}</p>
    </details>`;
}

function showImportFlow(target?: VpnProfileMeta) {
  const options = PROVIDERS.map(
    (p) =>
      `<option value="${p.id}"${target && p.id === target.provider ? " selected" : ""}>${escapeHtml(providerName(p, uiLanguage()))}${p.status === "wireguard" ? "" : t("notSupportedYetSuffix")}</option>`,
  ).join("");
  showModal({
    title: target ? t("reimportTitle", { name: target.name }) : t("importProfileTitle"),
    wide: true,
    bodyHtml: `
      ${target ? `<p class="provider-note">${t("reimportNote")}</p>` : ""}
      <label class="field-label" for="import-provider">${t("provider")}</label>
      <select id="import-provider">${options}</select>
      <div id="import-guide"></div>
      <label class="field-label" for="import-name">${t("profileName")}</label>
      <input id="import-name" type="text" placeholder="${t("profileNamePlaceholder")}" autocomplete="off" value="${target ? escapeHtml(target.name) : ""}">
      <details id="import-paste-box">
        <summary>${t("pasteInstead")}</summary>
        <label class="field-label" for="import-paste">${t("pasteWhole")}</label>
        <textarea id="import-paste" rows="6" spellcheck="false" autocomplete="off" placeholder="[Interface]&#10;PrivateKey = …"></textarea>
        <p class="provider-note">${t("pasteNote")}</p>
      </details>
    `,
    okLabel: t("chooseConf"),
    onOk: async () => {
      const providerId = $<HTMLSelectElement>("import-provider").value;
      const provider = providerById(providerId);
      if (provider.status !== "wireguard") {
        toast(t("cannotImportYet", { name: providerName(provider, uiLanguage()) }));
        return false;
      }
      const name =
        $<HTMLInputElement>("import-name").value.trim() ||
        t("profileSuffix", { name: providerName(provider, uiLanguage()) });
      const pasted = $<HTMLTextAreaElement>("import-paste").value.trim();
      if (pasted) {
        await invoke("import_profile_text", {
          provider: providerId,
          name,
          text: pasted,
          profileId: target?.id ?? null,
        });
        toast(target ? t("reimportedToast") : t("importedToast"));
        return;
      }
      const path = await invoke<string | null>("pick_conf_file");
      if (!path) {
        toast(t("noFileChosen"));
        return false;
      }
      await invoke("import_profile", {
        provider: providerId,
        name,
        path,
        profileId: target?.id ?? null,
      });
      toast(target ? t("reimportedToast") : t("importedToast"));
    },
  });
  const select = $<HTMLSelectElement>("import-provider");
  const guide = $("import-guide");
  const update = () => {
    guide.innerHTML = providerGuideHtml(select.value);
    const link = document.getElementById("provider-guide-link");
    link?.addEventListener("click", async (event) => {
      event.preventDefault();
      const url = providerById(select.value).guideUrl;
      if (url) {
        try {
          await invoke("open_external", { url });
        } catch (error) {
          fail(error);
        }
      }
    });
    const okButton = $<HTMLButtonElement>("modal-ok");
    okButton.disabled = providerById(select.value).status !== "wireguard";
    okButton.style.opacity = okButton.disabled ? "0.45" : "1";
  };
  select.addEventListener("change", update);
  update();
  const paste = $<HTMLTextAreaElement>("import-paste");
  paste.addEventListener("input", () => {
    $<HTMLButtonElement>("modal-ok").textContent = paste.value.trim()
      ? t("importPasted")
      : t("chooseConf");
  });
}

function showDiagnostics() {
  const snap = snapshot;
  const lines = [
    `Muse Deck v${snap?.version ?? "?"}`,
    `Route: ${snap?.route.kind ?? "?"} · phase: ${snap?.phase ?? "?"}`,
    `Accounts: ${snap?.accounts.length ?? 0} · VPN profiles: ${snap?.profiles.length ?? 0} · alt profiles: ${snap?.altProfiles.length ?? 0}`,
    `Startup error file: ${snap?.startupErrorFile ?? "none"}`,
    `Encryption available: ${snap?.encryptionAvailable ? "yes" : "no"}`,
    `Profiles needing re-import: ${snap?.profiles.filter((p) => p.needsReimport).length ?? 0}`,
    `Manual password needs re-entry: ${snap?.manualPasswordNeedsReentry ? "yes" : "no"}`,
    `Shell viewport: ${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio}x`,
    `Isolation: tz=${snap?.effectiveIsolation.timezone ?? "system"} lang=${snap?.effectiveIsolation.language ?? "system"} geo=${snap?.effectiveIsolation.geolocation ?? "?"} voiceCallBlocked=${snap?.effectiveIsolation.blockVoiceCall ?? "?"} (${snap?.effectiveIsolation.source ?? "?"})`,
    `Zoom: ${snap ? Math.round(snap.zoom * 100) : "?"}%`,
    `Public IP shown: ${snap?.publicIp ?? "unknown"}`,
    // Diagnostics claim "safe to share": gated text only, never
    // a raw backend message/warning with a host or path in it.
    `Last message: ${snap?.message ? plainBackendText(snap.message) : "none"}`,
    ...(snap ? plainWarnings(snap).map((w) => `Warning: ${w}`) : []),
  ];
  showModal({
    title: t("diagnostics"),
    wide: true,
    bodyHtml: `<p>${t("diagnosticsSafe")}</p>
      <pre id="diagnostics-text" class="diagnostics">${escapeHtml(lines.join("\n"))}</pre>`,
    okLabel: t("copyDiagnostics"),
    onOk: async () => {
      const copied = await copyTextToClipboard(lines.join("\n"));
      toast(t(copied ? "diagnosticsCopied" : "diagnosticsCopyFailed"));
      // Keep the modal open on failure so the text stays visible
      // for a manual copy instead of vanishing with a false toast.
      return copied ? undefined : false;
    },
  });
}

// ------------------------------------------------- alternative routes
// Optional extras under "Other route options"; WireGuard stays the
// default route and its switch/profile UI is untouched.

function renderAltProfiles(snap: Snapshot) {
  const sig = JSON.stringify([uiLanguage(), snap.route, snap.altProfiles]);
  if (sig === lastAltSig) return;
  lastAltSig = sig;
  const renderList = (listId: string, profiles: AltProfileMeta[]) => {
    const list = $(listId);
    list.innerHTML = "";
    for (const profile of profiles) {
      const inUse =
        (snap.route.kind === "xray" || snap.route.kind === "ssh") &&
        snap.route.profileId === profile.id;
      const li = document.createElement("li");
      li.className = "alt-item";
      const hostKey =
        profile.kind === "ssh"
          ? `<span class="alt-meta">${profile.hostKeyFingerprint ? `${t("hostKeyFingerprint")}: ${escapeHtml(profile.hostKeyFingerprint)}` : t("hostKeyNotYet")}</span>`
          : "";
      li.innerHTML = `
        <span class="p-main">
          <span class="p-name" title="${escapeHtml(profile.name)}">${escapeHtml(profile.name)}</span>
          <span class="alt-meta">${escapeHtml(profile.summary)} · ${escapeHtml(profile.host)}:${profile.port}</span>
          ${hostKey}
        </span>
        ${inUse ? `<span class="badge badge-ok">${t("routeInUse")}</span>` : `<button class="mini-btn" data-action="use">${t("useRoute")}</button>`}
        ${profile.kind === "ssh" && profile.hostKeyFingerprint ? `<button class="mini-btn" data-action="reset-key">${t("resetHostKey")}</button>` : ""}
        <button class="mini-btn danger" data-action="delete">${t("delete")}</button>`;
      li.querySelector('[data-action="use"]')?.addEventListener("click", async () => {
        await setRoute(
          profile.kind === "ssh"
            ? { kind: "ssh", profileId: profile.id }
            : { kind: "xray", profileId: profile.id },
        );
      });
      li.querySelector('[data-action="reset-key"]')?.addEventListener("click", () => {
        showModal({
          title: t("resetHostKeyTitle"),
          bodyHtml: `<p>${t("resetHostKeyBody")}</p>`,
          okLabel: t("resetHostKey"),
          onOk: async () => {
            await invoke("reset_ssh_host_key", { profileId: profile.id });
          },
        });
      });
      li.querySelector('[data-action="delete"]')?.addEventListener("click", () => {
        showModal({
          title: t("deleteAltTitle"),
          bodyHtml: `<p>${t("deleteAltBody", { name: escapeHtml(profile.name) })}</p>`,
          okLabel: t("delete"),
          onOk: async () => {
            await invoke("delete_alt_profile", { profileId: profile.id });
          },
        });
      });
      list.appendChild(li);
    }
  };
  renderList("alt-list", snap.altProfiles.filter((p) => p.kind !== "ssh"));
  renderList("ssh-list", snap.altProfiles.filter((p) => p.kind === "ssh"));
}

let sshAuthMethod = "password";
let sshKeyPath: string | null = null;

function updateSshAuthSegments() {
  for (const [id, method] of [
    ["ssh-auth-password", "password"],
    ["ssh-auth-key", "key"],
  ] as const) {
    $(id).classList.toggle("active", sshAuthMethod === method);
    $(id).setAttribute("aria-pressed", String(sshAuthMethod === method));
  }
  $("ssh-password-box").classList.toggle("hidden", sshAuthMethod !== "password");
  $("ssh-key-box").classList.toggle("hidden", sshAuthMethod !== "key");
}

// ------------------------------------------------- account e-mail,
// layout, tidy-up

function showEmailModal(account: Account) {
  showModal({
    title: t("emailTitle", { name: account.name }),
    bodyHtml: `
      <p>${t("emailBody")}</p>
      <label class="field-label" for="email-input">${t("accountEmail")}</label>
      <input id="email-input" type="text" autocomplete="off" spellcheck="false"
        placeholder="${t("emailPlaceholder")}" value="${escapeHtml(account.email ?? "")}">
      <label class="check-row" for="email-autofill">
        <input id="email-autofill" type="checkbox" ${account.emailAutofill ? "checked" : ""}>
        <span>${t("emailAutofillToggle")}</span>
      </label>`,
    okLabel: t("save"),
    extraLabel: account.email ? t("removeEmail") : undefined,
    onExtra: async () => {
      await invoke("set_account_email", {
        accountId: account.id,
        email: null,
        autofill: true,
      });
      toast(t("emailRemoved"));
    },
    onOk: async () => {
      const email = $<HTMLInputElement>("email-input").value.trim();
      const autofill = $<HTMLInputElement>("email-autofill").checked;
      await invoke("set_account_email", {
        accountId: account.id,
        email: email || null,
        autofill,
      });
      toast(email ? t("emailSaved") : t("emailRemoved"));
    },
  });
}

/**
 * Honest tidy-up: duplicates are detected from shared e-mail/name;
 * "may need sign-in" is only a guess from the last URL seen. The
 * dialog never deletes by itself — each action is confirmed.
 */
// ------------------------------------------------- profile hub
// Ultra-compact account column. Rows are virtualized: only the
// visible window (+ a small buffer) exists in the DOM, so 50+
// accounts scroll like five. Sleeping accounts render as rows
// only — their webviews are the backend's business and stay
// uncreated until woken (existing behaviour, untouched here).

function rootFontPx(): number {
  return Number.parseFloat(
    getComputedStyle(document.documentElement).fontSize,
  ) || 16;
}

/** Per-row virtual height: account rows grow with their
 *  wrapped Video line (blocked text, large system font in
 *  the fixed 200px sidebar); folder/empty rows keep the
 *  compact height. One prefix-sum window covers the list,
 *  so many accounts still scroll like five. */
function orgRowHeightPx(row: OrgRow, root = rootFontPx()): number {
  if (row.kind === "account") {
    return accountRowHeightPx(videoRowLine(row.account).text, root);
  }
  const compact = Math.max(42, Math.round(2.625 * root));
  if (row.kind !== "empty") return compact;
  // Empty-folder text wraps in the same narrow sidebar; at a
  // large system font it needs several lines, not the compact
  // folder height (overflow:hidden would clip it).
  const fontPx = 0.6875 * root;
  const charsPerLine = Math.max(6, Math.floor(140 / (0.52 * fontPx)));
  const lines = Math.max(1, Math.ceil([...row.text].length / charsPerLine));
  return Math.max(compact, Math.ceil(lines * fontPx * 1.45) + 12);
}

function orgRowOffsets(rows: OrgRow[]): number[] {
  const root = rootFontPx();
  const offsets = [0];
  for (const row of rows) {
    offsets.push(offsets[offsets.length - 1] + orgRowHeightPx(row, root));
  }
  return offsets;
}

function filteredAccounts(snap: Snapshot): Account[] {
  const query = accountQuery.trim().toLowerCase();
  const list = snap.accounts.filter((account) => {
    if (accountFilter === "on" && account.sleeping) return false;
    if (accountFilter === "sleeping" && !account.sleeping) return false;
    if (accountFilter === "pinned" && !isPinned(account)) return false;
    if (
      query &&
      !account.name.toLowerCase().includes(query) &&
      !(account.email ?? "").toLowerCase().includes(query) &&
      !(folderNameOf(snap, account) ?? "").toLowerCase().includes(query)
    ) {
      return false;
    }
    return true;
  });
  const byName = (a: Account, b: Account) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  list.sort((a, b) => {
    // Pinned accounts always sit on top, whatever the sort.
    const pin = Number(isPinned(b)) - Number(isPinned(a));
    if (pin) return pin;
    if (accountSort === "recent") {
      return (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0) || byName(a, b);
    }
    if (accountSort === "video") {
      // Unblocked first, then fewest clips recorded in 7d;
      // pinned still sits on top (handled above).
      return compareVideoSummaries(a.videoSummary, b.videoSummary) ||
        byName(a, b);
    }
    return byName(a, b);
  });
  return list;
}

function sessionLabel(account: Account): string {
  return account.sleeping
    ? t("sleepingNow")
    : account.sessionStatus === "active"
      ? t("sessionActive")
      : account.sessionStatus === "may-need-sign-in"
        ? t("mayNeedSignIn")
        : t("neverOpened");
}

async function switchToAccount(account: Account) {
  closeDrawer();
  const wasActive = snapshot?.activeAccountId === account.id && !account.sleeping;
  try {
    await invoke("switch_account", { accountId: account.id });
    if (!wasActive) logActivity("activitySwitched", { name: account.name });
  } catch (error) {
    fail(error);
  }
}

async function toggleAccountSleeping(account: Account) {
  try {
    await invoke("set_account_sleeping", {
      accountId: account.id,
      sleeping: !account.sleeping,
    });
    logActivity(account.sleeping ? "activityWoke" : "activitySlept", {
      name: account.name,
    });
    if (!account.sleeping) toast(t("accountSlept"));
  } catch (error) {
    fail(error);
  }
}

async function setPinned(account: Account, next: boolean) {
  const previous = pinOverrides.get(account.id);
  pinOverrides.set(account.id, next);
  savePinOverrides();
  logActivity(next ? "activityPinned" : "activityUnpinned", {
    name: account.name,
  });
  if (snapshot) renderAccountHub(snapshot);
  try {
    const result = await invoke<Snapshot | undefined>("set_account_pinned", {
      accountId: account.id,
      pinned: next,
    });
    if (result && typeof result === "object" && "accounts" in result) {
      render(result);
    }
  } catch (error) {
    if (isMissingCommand(error)) return; // local override is the store
    if (previous === undefined) pinOverrides.delete(account.id);
    else pinOverrides.set(account.id, previous);
    savePinOverrides();
    if (snapshot) renderAccountHub(snapshot);
    fail(error);
  }
}

/** Accounts that are awake but doing nothing: not the active
 *  account and no agent working / waiting / possibly stuck.
 *  "Sleep idle" targets exactly these. */
function idleTargets(snap: Snapshot): Account[] {
  return snap.accounts.filter((account) => {
    if (account.sleeping || account.id === snap.activeAccountId) return false;
    const kind = agentStatusFor(snap, account)?.kind;
    return !account.waitingExpired && kind !== "working" &&
      kind !== "waiting-approval" && kind !== "stuck";
  });
}

async function runBulkSleeping(
  targets: Account[],
  sleeping: boolean,
  kind: "shown" | "idle" | "all",
  // Busy accounts the user explicitly approved stopping
  // (sleep-all confirm). Only these may be slept while busy;
  // anything that turned busy after the confirm is skipped.
  approvedBusyIds: ReadonlySet<string> = new Set(),
) {
  if (bulkBusy || targets.length === 0) return;
  bulkBusy = true;
  if (snapshot) renderAccountHub(snapshot);
  let done = 0;
  let failed = 0;
  let skippedBusy = 0;
  for (const account of targets) {
    // Recheck right before sleeping each account: work that
    // started during the sequential loop must not be slept
    // silently (the confirm only saw the click-time state).
    if (sleeping && snapshot) {
      const fresh = snapshot.accounts.find(
        (item) => item.id === account.id,
      );
      const kindNow = fresh
        ? agentStatusFor(snapshot, fresh)?.kind
        : undefined;
      if (
        fresh && !fresh.sleeping &&
        !approvedBusyIds.has(account.id) &&
        (fresh.waitingExpired === true ||
          kindNow === "working" ||
          kindNow === "waiting-approval" ||
          kindNow === "stuck")
      ) {
        skippedBusy += 1;
        continue;
      }
    }
    try {
      await invoke("set_account_sleeping", {
        accountId: account.id,
        sleeping,
      });
      done += 1;
    } catch {
      failed += 1;
    }
  }
  bulkBusy = false;
  if (done > 0) {
    if (kind === "idle") {
      logActivity("activitySleepIdle", { n: done });
      toast(t("sleepIdleDone", { n: done }));
    } else if (kind === "all") {
      logActivity("activitySleepAll", { n: done });
      toast(t("bulkSleepDone", { n: done }));
    } else {
      logActivity(sleeping ? "activityBulkSlept" : "activityBulkWoke", {
        n: done,
      });
      toast(t(sleeping ? "bulkSleepDone" : "bulkWakeDone", { n: done }));
    }
  }
  if (skippedBusy > 0) {
    toast(t("bulkSleepSkippedBusy", { n: skippedBusy }));
  }
  if (failed > 0) toast(t("bulkFailed", { n: failed }));
  if (snapshot) renderAccountHub(snapshot);
}

async function bulkSetSleeping(sleeping: boolean) {
  if (bulkBusy || !snapshot) return;
  let targets = filteredAccounts(snapshot).filter(
    (account) => account.sleeping !== sleeping,
  );
  if (sleeping) {
    // Never bulk-sleep an agent that is working or waiting on
    // approval (room standby): that kills its turn silently.
    const busy = targets.filter((account) => {
      const kind = agentStatusFor(snapshot!, account)?.kind;
      return account.waitingExpired === true ||
        kind === "working" || kind === "waiting-approval" ||
        kind === "stuck";
    });
    if (busy.length > 0) {
      targets = targets.filter((a) => !busy.includes(a));
      toast(t("bulkSleepSkippedBusy", { n: busy.length }));
    }
  }
  if (targets.length === 0) return;
  // Waking many accounts at once loads many pages into RAM; make
  // that a deliberate choice.
  if (!sleeping && targets.length > 5) {
    showModal({
      title: t("bulkWakeConfirmTitle", { n: targets.length }),
      bodyHtml: `<p>${t("bulkWakeConfirmBody")}</p>`,
      okLabel: t("bulkWake"),
      onOk: () => runBulkSleeping(targets, sleeping, "shown"),
    });
    return;
  }
  await runBulkSleeping(targets, sleeping, "shown");
}

async function sleepIdleAccounts() {
  if (bulkBusy || !snapshot) return;
  await runBulkSleeping(idleTargets(snapshot), true, "idle");
}

/** Sleep EVERY awake account in one click, ignoring the
 *  search/filter — including the active account. Busy agents
 *  (working / waiting / possibly stuck) are the one case that
 *  confirms first: sleeping them stops their turn, and that
 *  must be a deliberate choice, never a silent side effect. */
async function sleepAllAccounts() {
  if (bulkBusy || !snapshot) return;
  const targets = snapshot.accounts.filter((a) => !a.sleeping);
  if (targets.length === 0) return;
  const busy = targets.filter((account) => {
    const kind = agentStatusFor(snapshot!, account)?.kind;
    return account.waitingExpired === true ||
      kind === "working" || kind === "waiting-approval" ||
      kind === "stuck";
  });
  if (busy.length > 0) {
    showModal({
      title: t("sleepAllConfirmTitle", { n: targets.length }),
      bodyHtml: `<p>${t("sleepAllConfirmBody", { busy: busy.length })}</p>`,
      okLabel: t("sleepAll"),
      onOk: () => {
        // Recheck at confirm time: if more accounts turned
        // busy while the modal was open than the user just
        // approved, ask again with the fresh numbers instead
        // of sleeping work they never agreed to stop.
        if (!snapshot) return;
        const fresh = snapshot.accounts.filter((a) => !a.sleeping);
        const approvedBusyIds = new Set(busy.map((a) => a.id));
        const freshBusy = fresh.filter((account) => {
          const kind = agentStatusFor(snapshot!, account)?.kind;
          return account.waitingExpired === true ||
            kind === "working" || kind === "waiting-approval" ||
            kind === "stuck";
        });
        // Identity, not count: a different account turning
        // busy while another finished is still unapproved work.
        if (freshBusy.some((a) => !approvedBusyIds.has(a.id))) {
          void sleepAllAccounts();
          return;
        }
        void runBulkSleeping(fresh, true, "all", approvedBusyIds);
      },
    });
    return;
  }
  await runBulkSleeping(targets, true, "all");
}

function renderAccountHub(snap: Snapshot) {
  // Drop pin overrides the backend now agrees with.
  let overridesChanged = false;
  for (const account of snap.accounts) {
    if (
      typeof account.pinned === "boolean" &&
      pinOverrides.get(account.id) === account.pinned
    ) {
      pinOverrides.delete(account.id);
      overridesChanged = true;
    }
  }
  if (overridesChanged) savePinOverrides();

  // Agent radar transitions -> activity log (not the first sighting,
  // so opening the app does not flood the log).
  for (const account of snap.accounts) {
    const info = agentStatusFor(snap, account);
    if (!info) continue;
    const previous = prevAgentKind.get(account.id);
    if (previous && previous !== info.kind) {
      logActivity("activityAgent", {
        name: account.name,
        status: agentStatusLabel(info.kind),
      });
    }
    prevAgentKind.set(account.id, info.kind);
  }

  const onCount = snap.accounts.filter((a) => !a.sleeping).length;
  const sleepingCount = snap.accounts.length - onCount;
  $("account-count").textContent = String(snap.accounts.length);
  $("account-summary").textContent = t("accountSummary", {
    active: onCount,
    sleeping: sleepingCount,
  });
  $<HTMLButtonElement>("sleep-idle").disabled =
    bulkBusy || idleTargets(snap).length === 0;

  document
    .querySelectorAll<HTMLButtonElement>(".filter-seg")
    .forEach((button) => {
      const active = button.dataset.filter === accountFilter;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  const sortSelect = $<HTMLSelectElement>("account-sort");
  if (document.activeElement !== sortSelect) sortSelect.value = accountSort;

  const list = filteredAccounts(snap);
  const shown = $("hub-shown");
  const isFiltered = list.length !== snap.accounts.length;
  shown.textContent = isFiltered
    ? t("shownCount", { shown: list.length, total: snap.accounts.length })
    : "";
  shown.classList.toggle("hidden", !isFiltered);
  $("account-summary").classList.toggle("hidden", isFiltered);
  const orgRowsNow = buildOrgRows(snap);
  const hasOrgContent = orgRowsNow.some(
    (row) => row.kind === "account" || row.kind === "folder",
  );
  $("account-empty").classList.toggle("hidden", hasOrgContent);
  const sleepTargets = list.filter((a) => !a.sleeping).length;
  const wakeTargets = list.filter((a) => a.sleeping).length;
  $<HTMLButtonElement>("bulk-sleep").disabled = bulkBusy || sleepTargets === 0;
  const sleepAllBtn = $<HTMLButtonElement>("sleep-all");
  sleepAllBtn.disabled = bulkBusy || onCount === 0;
  sleepAllBtn.textContent = t("sleepAllCount", { n: onCount });
  $<HTMLButtonElement>("bulk-wake").disabled = bulkBusy || wakeTargets === 0;

  const sig = JSON.stringify([
    uiLanguage(),
    snap.activeAccountId,
    currentCountryCode,
    accountQuery,
    accountFilter,
    accountSort,
    bulkBusy,
    organizeBusy,
    foldersOf(snap),
    snap.accounts.map((a) => {
      const info = agentStatusFor(snap, a);
      return [
        a.id, a.name, a.sleeping, a.sessionStatus, a.lastActiveAt,
        a.email, a.folderId ?? "", isPinned(a), info?.kind ?? "", info?.since ?? 0,
        a.weeklyUsedPct ?? null, a.additionalMillions ?? null,
        a.videoSummary ?? null,
      ];
    }),
  ]);
  // Never rebuild the rows mid-drag: replacing the drop target
  // node kills the drag (radar snapshots arrive while
  // dragging). The deferred render runs on release.
  if (sig !== lastHubSig && !dragPayload) {
    lastHubSig = sig;
    renderAccountWindow();
  }

  // Decision inbox bell (pending auto-approve cards included).
  const decisionCount = decisionBadgeCount(snap);
  const badge = $("bell-badge");
  badge.textContent = String(decisionCount);
  badge.classList.toggle("hidden", decisionCount === 0);
  const bellLabel =
    decisionCount > 0
      ? t("decisionBellCount", { n: decisionCount })
      : t("decisionInbox");
  $("decision-bell").setAttribute("aria-label", bellLabel);
  $("decision-bell").title = bellLabel;
  if (inboxOpen) renderInbox();
  if (sheetAccountId !== null) renderAccountSheet();
  renderActivityLog();
}

/** Render only the visible slice of the organize rows
 *  (+ buffer). Row heights vary (wrapped Video line), so
 *  the window comes from prefix-sum offsets. */
function renderAccountWindow() {
  const snap = snapshot;
  if (!snap) return;
  const rows = buildOrgRows(snap);
  const viewport = $("account-viewport");
  const spacer = $("account-spacer");
  const ul = $("account-list");
  const offsets = orgRowOffsets(rows);
  const totalHeight = offsets[rows.length];
  spacer.style.height = `${totalHeight}px`;
  viewport.classList.toggle("hidden", rows.length === 0);
  if (rows.length === 0) {
    ul.innerHTML = "";
    delete ul.dataset.windowKey;
    renderAzRail([]);
    return;
  }
  const maxScroll = Math.max(0, totalHeight - viewport.clientHeight);
  if (viewport.scrollTop > maxScroll) viewport.scrollTop = maxScroll;
  const bufferPx = 360;
  const viewTop = viewport.scrollTop - bufferPx;
  const viewBottom =
    viewport.scrollTop + viewport.clientHeight + bufferPx;
  let start = 0;
  while (start < rows.length && offsets[start + 1] <= viewTop) {
    start += 1;
  }
  let end = start;
  while (end < rows.length && offsets[end] < viewBottom) {
    end += 1;
  }
  const windowKey = `${start}:${end}:${rootFontPx()}:${lastHubSig}:${flashAccountId ?? ""}`;
  if (ul.dataset.windowKey === windowKey) {
    maybeRenderAzRail(snap);
    return;
  }
  ul.dataset.windowKey = windowKey;
  ul.style.transform = `translateY(${offsets[start]}px)`;
  ul.innerHTML = "";
  for (let index = start; index < end; index += 1) {
    ul.appendChild(buildOrgRow(rows[index], index));
  }
  maybeRenderAzRail(snap);
}

/** A–Z rail only for the plain ungrouped list: with folders the
 *  letters would point at the wrong rows. (Projects live on
 *  their own page now, never in this column.) */
function maybeRenderAzRail(snap: Snapshot) {
  if (foldersOf(snap).length > 0 || accountQuery) {
    renderAzRail([]);
    return;
  }
  renderAzRail(filteredAccounts(snap));
}

function usageLine(account: Account, full = false): string {
  const parts: string[] = [];
  const weekly = account.weeklyUsedPct;
  const bonus = account.additionalMillions;
  if (typeof weekly === "number") {
    const left = 100 - weekly;
    // The account-main column is ~81px in the 200px panel: the
    // full "Mingguan sisa 97% · Bonus 1B" ellipsized to
    // "Mingguan sisa …", clipping both numbers away. The row
    // shows the compact form; the full wording stays in the
    // title/aria-label (full = true).
    if (full) parts.push(t("usageWeeklyLeft", { pct: left }));
    else if (typeof bonus === "number") parts.push(`${left}%`);
    else parts.push(t("usageWeeklyShort", { pct: left }));
  }
  if (typeof bonus === "number") {
    // Short row form floors big balances to whole B ("+31B"):
    // "100% · +31.5B" ellipsizes in the ~71px main column when
    // the A–Z rail is up, clipping the number it exists to
    // show. The full title keeps the tenth, also floored —
    // the row must never claim more bonus than is left
    // (1999M is "+1B" / "1.9B", never "2B" / "2.0B").
    const amount = bonus >= 1000
      ? full && bonus % 1000
        ? `${(Math.floor(bonus / 100) / 10).toFixed(1)}B`
        : `${Math.floor(bonus / 1000)}B`
      : `${bonus}M`;
    // "+250M" next to the weekly percent: "Bonus 250M" still
    // clipped in the row; the full label is in the title.
    if (!full && typeof weekly === "number") parts.push(`+${amount}`);
    else parts.push(t("usageBonus", { amount }));
  }
  return parts.join(" · ");
}


/** Estimated reopen label: time only today, date+time when
 *  the estimate lands on another day. */
function formatBlockUntil(ts: number): string {
  const date = new Date(ts * 1000);
  const today = new Date();
  const sameDay = date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  return date.toLocaleString(undefined, sameDay
    ? { hour: "2-digit", minute: "2-digit" }
    : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function videoCountsText(sum: VideoSummary): string {
  const counts = t("videoCounts", {
    n1: sum.count1, n24: sum.count24, n7: sum.count7,
  });
  // Known seconds per window only; never a fake "(0s)".
  const secs = ([
    ["videoWindow1h", sum.seconds1],
    ["videoWindow24h", sum.seconds24],
    ["videoWindow7d", sum.seconds7],
  ] as const)
    .filter(([, v]) => v !== null)
    .map(([key, v]) =>
      t("videoSecondsWindow", { window: t(key), secs: v as number }));
  return secs.length ? `${counts} · ${secs.join(" · ")}` : counts;
}

function videoWindowLabel(hours: number): string {
  return t(hours === 1
    ? "videoWindow1h"
    : hours === 24 ? "videoWindow24h" : "videoWindow7d");
}

function videoDateTime(secs: number): string {
  return new Date(secs * 1000).toLocaleString(undefined, {
    day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit",
  });
}

/** Reset dates read date-only land at local midnight; show
 *  the date alone instead of implying an exact midnight. */
function videoResetDateTime(secs: number): string {
  const date = new Date(secs * 1000);
  return date.getHours() === 0 && date.getMinutes() === 0
    ? date.toLocaleDateString(undefined, {
        day: "numeric", month: "short", year: "numeric",
      })
    : videoDateTime(secs);
}

function videoBlockedText(sum: VideoSummary): string {
  if (sum.blockUntil !== null) {
    return t("videoBlockedUntil", { time: formatBlockUntil(sum.blockUntil) });
  }
  return sum.blockLatestUntil !== null
    ? t("videoBlockedLatest", { time: formatBlockUntil(sum.blockLatestUntil) })
    : t("videoBlockedUnknown");
}

/** Video-ledger line for the account row. ALWAYS rendered,
 *  including zero recorded clips: hiding the empty state
 *  made the whole feature undiscoverable (owner screenshot
 *  2026-12-31). It gets its own full-width line under
 *  name/usage — sharing the ~81px usage column ellipsized
 *  the counts, worse with the A-Z rail up (many accounts).
 *  Never a remaining-quota claim. */
function videoRowLine(account: Account): { text: string; full: string; warn: boolean; blocked: boolean } {
  const sum: VideoSummary = account.videoSummary ?? {
    count1: 0, count24: 0, count7: 0,
    seconds1: null, seconds24: null, seconds7: null,
    blocked: false, blockUntil: null, blockWindowHours: null,
    nextFree1: null, nextFree24: null, nextFree7: null,
    lastRecordedAt: null, observedCeilings: [],
    weeklyResetAt: null, blockLatestUntil: null,
    blockClipsAtBlock: null, blockSecondsAtBlock: null,
    recent: [],
  };
  const counts = videoCountsText(sum);
  const rowCounts = t("videoRowCounts", { n24: sum.count24, n7: sum.count7 });
  if (sum.blocked) {
    return {
      text: `${rowCounts} · ⛔ ${sum.blockUntil === null
        ? t("videoBlockedUnknownRow")
        : t("videoBlockedRow", { time: formatBlockUntil(sum.blockUntil) })}`,
      full: `${videoBlockedText(sum)} · ${counts} · ${t("videoRecordedNote")}`,
      warn: true,
      blocked: true,
    };
  }
  return {
    text: rowCounts,
    full: `${counts} · ${t("videoRecordedNote")}`,
    warn: false,
    blocked: false,
  };
}

function videoLedgerBodyHtml(account: Account): string {
  const sum = account.videoSummary;
  const counts = sum
    ? videoCountsText(sum)
    : t("videoCounts", { n1: 0, n24: 0, n7: 0 });
  const blocked = sum?.blocked
    ? `<p class="note video-blocked-note">${escapeHtml(videoBlockedText(sum))}</p>` +
      (sum.blockClipsAtBlock !== null
        ? `<p class="note">${escapeHtml(t("videoBlockObserved", {
            n: sum.blockClipsAtBlock,
            secs: sum.blockSecondsAtBlock === null
              ? ""
              : t("videoBlockObservedSecs", { secs: sum.blockSecondsAtBlock }),
          }))}</p>`
        : "")
    : "";
  const nextFree = sum &&
      (sum.nextFree1 !== null || sum.nextFree24 !== null ||
        sum.nextFree7 !== null)
    ? `<p class="note">${escapeHtml(t("videoNextFree", {
        t1: sum.nextFree1 === null
          ? t("videoNextFreeNone")
          : formatBlockUntil(sum.nextFree1),
        t24: sum.nextFree24 === null
          ? t("videoNextFreeNone")
          : formatBlockUntil(sum.nextFree24),
        t7: sum.nextFree7 === null
          ? t("videoNextFreeNone")
          : formatBlockUntil(sum.nextFree7),
      }))}</p>`
    : "";
  const ceilings = sum?.observedCeilings ?? [];
  const ceilingHtml = ceilings.map((ceiling) => {
    const nowCount = ceiling.windowHours === 1
      ? sum!.count1
      : ceiling.windowHours === 24 ? sum!.count24 : sum!.count7;
    const nowSecs = ceiling.windowHours === 1
      ? sum!.seconds1
      : ceiling.windowHours === 24
        ? sum!.seconds24 : sum!.seconds7;
    return `<p class="note">${escapeHtml(t("videoCeiling", {
      window: videoWindowLabel(ceiling.windowHours),
      clips: ceiling.clips,
      secs: ceiling.seconds == null
        ? ""
        : nowSecs === null
          ? t("videoCeilingSecsUnknown", {
              secs: ceiling.seconds,
            })
          : t("videoCeilingSecs", {
              secs: ceiling.seconds, nowSecs,
            }),
      date: videoDateTime(ceiling.at),
      now: nowCount,
    }))}</p>`;
  }).join("");
  const weeklyReset = sum?.weeklyResetAt != null
    ? `<p class="note">${escapeHtml(t("videoWeeklyReset", {
        date: videoResetDateTime(sum.weeklyResetAt),
      }))}</p>` +
      (sum.blocked && sum.blockWindowHours === 168
        ? `<p class="note">${escapeHtml(t(
            "videoBlockBothEstimates", {
              rolling: sum.blockUntil !== null
                ? formatBlockUntil(sum.blockUntil)
                : t("videoBlockedUnknownRow"),
              reset: videoResetDateTime(sum.weeklyResetAt),
            }))}</p>`
        : "")
    : "";
  const recent = sum?.recent ?? [];
  const recentHtml = recent.length
    ? `<div class="video-recent">${recent.map((event) => {
        const when = new Date(event.ts * 1000).toLocaleString(undefined, {
          day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
        });
        const dur = typeof event.seconds === "number" ? ` · ${event.seconds}s` : "";
        const src = event.source === "manual" ? t("videoSourceManual") : t("videoSourceAuto");
        return `<p class="sheet-log-line">${escapeHtml(`${when}${dur} · ${src}`)}</p>`;
      }).join("")}</div>`
    : `<p class="note">${escapeHtml(t("videoEmpty"))}</p>`;
  return `
    <p>${escapeHtml(counts)}</p>
    ${nextFree}
    ${blocked}
    ${weeklyReset}
    ${ceilingHtml}
    <p class="note">${escapeHtml(t("videoRecordedNote"))}</p>
    <h4>${escapeHtml(t("videoRecent"))}</h4>
    ${recentHtml}`;
}

function showVideoLedger(account: Account) {
  showModal({
    title: t("videoLedgerTitle", { name: account.name }),
    bodyHtml: videoLedgerBodyHtml(account),
    okLabel: t("videoClose"),
    cancelLabel: null,
    onOk: () => {},
  });
}

function buildAccountRow(account: Account, index: number, inFolder = false): HTMLLIElement {
  const snap = snapshot as Snapshot;
  const li = document.createElement("li");
  const pinned = isPinned(account);
  const info = agentStatusFor(snap, account);
  li.className = [
    "account-row",
    account.id === snap.activeAccountId ? "active" : "",
    account.sleeping ? "sleeping" : "",
    account.id === flashAccountId ? "flash" : "",
    inFolder ? "org-indent" : "",
  ]
    .filter(Boolean)
    .join(" ");
  li.dataset.accountId = account.id;
  li.dataset.index = String(index);
  li.tabIndex = 0;
  // One 58px row: coloured avatar (radar dot on its corner),
  // name + usage, route country code, pin, green toggle,
  // … menu, and the always-visible full-width Video line
  // underneath. Session
  // status lives in the title/aria-label and the account sheet;
  // sleeping uses the short label so it stays readable.
  const statusText = info
    ? agentStatusLabel(info.kind)
    : account.sleeping
      ? t("chipSleeping")
      : sessionLabel(account);
  const usageFull = usageLine(account, true);
  // Never seen yet: the row itself must say how to reveal the
  // numbers. A bare "—" with the hint hiding in a tooltip read
  // as "broken" — the short form fits the column, the full
  // instruction stays in title/aria-label.
  const usageHint = uiLanguage() === "id" ? "Buka Usage" : "Open Usage";
  const video = videoRowLine(account);
  li.setAttribute(
    "aria-label",
    `${account.name} — ${statusText} — ${usageFull || t("usageUnknown")} — ${video.full}`,
  );
  li.title = `${account.name} — ${statusText} — ${usageFull || t("usageUnknown")} — ${video.full}`;
  const initial = escapeHtml(account.name.trim().charAt(0).toUpperCase() || "A");
  const on = !account.sleeping;
  li.innerHTML = `
    <span class="avatar-wrap">
      <span class="avatar" style="background:${avatarColor(account)}">${initial}</span>
      <span class="radar-dot${info ? ` radar-${info.kind}` : " radar-none"}"
        ${info ? `title="${escapeHtml(statusText)}"` : ""} aria-hidden="true"></span>
    </span>
    <span class="account-main">
      <span class="account-name">${escapeHtml(account.name)}</span>
      <span class="account-usage" title="${escapeHtml(usageFull || t("usageUnknown"))}">${escapeHtml(usageLine(account) || usageHint)}</span>
    </span>
    <span class="country-code" aria-hidden="true">${escapeHtml(currentCountryCode || "—")}</span>
    <button class="pin-btn${pinned ? " pinned" : ""}" data-action="pin" type="button"
      aria-pressed="${pinned}"
      aria-label="${escapeHtml(pinned ? t("unpinAccount") : t("pinAccount"))}"
      title="${escapeHtml(pinned ? t("unpinAccount") : t("pinAccount"))}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/></svg>
    </button>
    <button class="account-switch${on ? " on" : ""}" data-action="sleep" type="button"
      role="switch" aria-checked="${on}"
      aria-label="${escapeHtml(on ? t("accountOnHint") : t("accountOffHint"))}"
      title="${escapeHtml(on ? t("accountOnHint") : t("accountOffHint"))}">
      <span class="switch-track"><span class="switch-thumb"></span></span>
    </button>
    <button class="account-menu-btn" data-action="menu" type="button"
      aria-haspopup="dialog" aria-label="${escapeHtml(t("accountMenu"))}"
      title="${escapeHtml(t("accountMenu"))}">…</button>
    <button type="button" class="video-line${video.warn ? " video-warn" : ""}" data-action="video" title="${escapeHtml(video.full)}" aria-label="${escapeHtml(video.full)}">${escapeHtml(video.text)}</button>`;
  li.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("button")) return;
    void switchToAccount(account);
  });
  li.addEventListener("keydown", (event) => {
    if (event.target !== li) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void switchToAccount(account);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusOrgRow(index + (event.key === "ArrowDown" ? 1 : -1));
    }
  });
  li.querySelector('[data-action="sleep"]')?.addEventListener("click", () => {
    void toggleAccountSleeping(account);
  });
  li.querySelector('[data-action="pin"]')?.addEventListener("click", () => {
    void setPinned(account, !pinned);
  });
  li.querySelector('[data-action="menu"]')?.addEventListener("click", (event) => {
    showAccountSheet(account, event.currentTarget as HTMLElement);
  });
  li.querySelector('[data-action="video"]')?.addEventListener("click", () => {
    showVideoLedger(account);
  });
  // Drag onto a folder header (or the No folder header) to move;
  // Move to folder in the account sheet is the accessible path.
  wireDragSource(li, { type: "account", id: account.id });
  return li;
}

/** Keyboard walk through the virtual rows: scroll the target
 *  into the rendered window first, then focus its row. */
function focusOrgRow(index: number) {
  const snap = snapshot;
  if (!snap) return;
  const rows = buildOrgRows(snap);
  if (index < 0 || index >= rows.length) return;
  const viewport = $("account-viewport");
  const offsets = orgRowOffsets(rows);
  const top = offsets[index];
  const rowHeight = offsets[index + 1] - top;
  if (top < viewport.scrollTop) viewport.scrollTop = top;
  else if (top + rowHeight > viewport.scrollTop + viewport.clientHeight) {
    viewport.scrollTop = top + rowHeight - viewport.clientHeight;
  }
  renderAccountWindow();
  $("account-list")
    .querySelector<HTMLElement>(`li[data-index="${index}"]`)
    ?.focus();
}

/** A–Z fast-scroll rail, shown only when the list is long enough
 *  for it to help. Letters jump to their first account in the
 *  current filter/sort order. */
function renderAzRail(list: Account[]) {
  const rail = $("az-rail");
  const show = list.length > 18;
  rail.classList.toggle("hidden", !show);
  $("account-viewport").classList.toggle("has-az", show);
  if (!show) {
    lastAzSig = "";
    return;
  }
  const firstIndex = new Map<string, number>();
  list.forEach((account, index) => {
    const letter = account.name.trim().charAt(0).toUpperCase();
    const key = letter >= "A" && letter <= "Z" ? letter : "#";
    if (!firstIndex.has(key)) firstIndex.set(key, index);
  });
  const sig = [...firstIndex.entries()].map(([k, v]) => `${k}${v}:${list[v]?.id ?? ""}`).join(",");
  if (sig === lastAzSig) return;
  lastAzSig = sig;
  rail.innerHTML = "";
  // Rail reads A-Z top to bottom even when pinned accounts put
  // their letters first in the list order.
  const letters = [...firstIndex.entries()].sort(([a], [b]) =>
    a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b),
  );
  for (const [letter, index] of letters) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "az-btn";
    button.textContent = letter;
    button.setAttribute("aria-label", `${t("azRailLabel")}: ${letter}`);
    button.addEventListener("click", () => {
      const viewport = $("account-viewport");
      viewport.scrollTop = snapshot
        ? orgRowOffsets(buildOrgRows(snapshot))[index] ?? 0
        : 0;
      renderAccountWindow();
      flashRow(list[index]?.id ?? null);
    });
    rail.appendChild(button);
  }
}

function flashRow(accountId: string | null) {
  flashAccountId = accountId;
  const ul = $("account-list");
  delete ul.dataset.windowKey;
  renderAccountWindow();
  window.setTimeout(() => {
    if (flashAccountId !== accountId) return;
    flashAccountId = null;
    ul.querySelector("li.flash")?.classList.remove("flash");
  }, 1600);
}

/** Jump to an account from the decision inbox: reveal it in the
 *  list (clearing search/filter and expanding its folder if they
 *  hide it), flash its row, and open it. Navigation only — no
 *  approval is executed. */
function jumpToAccount(accountId: string) {
  const snap = snapshot;
  if (!snap) return;
  showPanel("accounts");
  const account = snap.accounts.find((a) => a.id === accountId);
  const folder = account?.folderId
    ? foldersOf(snap).find((f) => f.id === account.folderId)
    : undefined;
  if (folder?.collapsed) {
    void invoke("set_folder_collapsed", {
      folderId: folder.id, collapsed: false,
    }).catch(() => undefined);
  }
  const findIndex = () =>
    buildOrgRows(snap).findIndex(
      (row) => row.kind === "account" && row.account.id === accountId,
    );
  let index = findIndex();
  if (index < 0) {
    accountQuery = "";
    $<HTMLInputElement>("account-search").value = "";
    accountFilter = "all";
    index = findIndex();
  }
  renderAccountHub(snap);
  if (index >= 0) {
    const viewport = $("account-viewport");
    viewport.scrollTop = Math.max(
      0,
      (orgRowOffsets(buildOrgRows(snap))[index] ?? 0) - 116,
    );
    flashRow(accountId);
  }
  if (account) void switchToAccount(account);
}

let lastActivitySig = "";
function renderActivityLog() {
  const backend = snapshot ? backendActivity(snapshot) : [];
  // The backend records sleep/wake itself; drop the local copy of
  // the same event so the panel never shows it twice.
  const local = activityLog.filter(
    (entry) =>
      !(
        (entry.key === "activitySlept" || entry.key === "activityWoke") &&
        backend.some(
          (b) =>
            b.key === entry.key &&
            b.vars?.name === entry.vars?.name &&
            Math.abs(b.at - entry.at) < 15000,
        )
      ),
  );
  const entries = [...local, ...backend]
    .sort((a, b) => b.at - a.at)
    .slice(0, 40);
  const sig = JSON.stringify([
    uiLanguage(),
    entries.map((e) => [e.at, e.key ?? "", e.text ?? "", e.vars ?? null]),
  ]);
  if (sig === lastActivitySig) return;
  lastActivitySig = sig;
  $("activity-count").textContent = entries.length ? `(${entries.length})` : "";
  $("activity-empty").classList.toggle("hidden", entries.length > 0);
  $("activity-list").innerHTML = entries
    .map((entry) => {
      const time = new Date(entry.at).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
      });
      const text = entry.key
        ? t(entry.key, entry.vars)
        : (entry.text ?? "");
      return `<li><span class="activity-time">${escapeHtml(time)}</span><span>${escapeHtml(text)}</span></li>`;
    })
    .join("");
}

// ------------------------------------------------- organize
// Folders group accounts (Discord-style); projects hold saved
// side chats {title, muse.ai link, linked account}. The backend
// (organize.rs) owns validation + persistence; the shell keeps
// the previous organize state only to offer Undo after a
// delete/move (restore_organize re-validates it like a backup).

interface AccountFolder {
  id: string;
  name: string;
  collapsed: boolean;
}

interface SavedChat {
  id: string;
  title: string;
  url: string;
  /** Empty = the linked account is gone; fix or delete, never open. */
  accountId: string;
  /** Free-form labels (cleaned backend-side); old data = none. */
  tags?: string[];
  /** Manual status "", "running", "done", "stuck"; old = "". */
  status?: string;
}

interface DecisionNote {
  id: string;
  text: string;
  /** Unix seconds, set by the backend. */
  createdAt: number;
  updatedAt: number;
}

interface Project {
  id: string;
  name: string;
  collapsed: boolean;
  chats: SavedChat[];
  decisions?: DecisionNote[];
}

/** Rows of the Accounts column: folders + accounts only.
 *  Projects have their own full page (renderProjectsPage). */
type OrgRow =
  | { kind: "folder"; folder: AccountFolder; count: number; agg: AgentStatusKind | null }
  | { kind: "ungrouped" }
  | { kind: "account"; account: Account; inFolder: boolean }
  | { kind: "empty"; text: string; dropFolderId?: string | null };

let organizeBusy = false;
let dragPayload: { type: "account" | "folder" | "project" | "chat"; id: string; projectId?: string } | null = null;

function foldersOf(snap: Snapshot): AccountFolder[] {
  return snap.folders ?? [];
}

function projectsOf(snap: Snapshot): Project[] {
  return snap.projects ?? [];
}

function folderNameOf(snap: Snapshot, account: Account): string | null {
  if (!account.folderId) return null;
  return foldersOf(snap).find((f) => f.id === account.folderId)?.name ?? null;
}

/** Folder badge: the most urgent radar state inside wins
 *  (waiting > working > quiet > done; quiet is not urgent). */
function folderAggregate(snap: Snapshot, folderId: string): AgentStatusKind | null {
  const rank: Record<AgentStatusKind, number> = {
    "waiting-approval": 0, working: 1, stuck: 2, done: 3,
  };
  let best: AgentStatusKind | null = null;
  for (const account of snap.accounts) {
    if (account.folderId !== folderId) continue;
    const kind = agentStatusFor(snap, account)?.kind;
    if (kind && (best === null || rank[kind] < rank[best])) best = kind;
  }
  return best;
}

function buildOrgRows(snap: Snapshot): OrgRow[] {
  const q = accountQuery.trim().toLowerCase();
  const searching = q.length > 0;
  const shown = filteredAccounts(snap);
  const shownIds = new Set(shown.map((a) => a.id));
  const rows: OrgRow[] = [];
  const folders = foldersOf(snap);

  for (const folder of folders) {
    const members = snap.accounts.filter((a) => a.folderId === folder.id);
    const visible = shown.filter((a) => a.folderId === folder.id);
    const folderMatches = searching && folder.name.toLowerCase().includes(q);
    if (searching && !folderMatches && visible.length === 0) continue;
    if (!searching && accountFilter !== "all" && visible.length === 0) continue;
    rows.push({
      kind: "folder",
      folder,
      count: members.length,
      agg: folderAggregate(snap, folder.id),
    });
    if (folder.collapsed && !searching) continue;
    for (const account of visible) rows.push({ kind: "account", account, inFolder: true });
    if (visible.length === 0 && accountFilter === "all") {
      rows.push({ kind: "empty", text: t("folderEmpty"), dropFolderId: folder.id });
    }
  }

  const ungrouped = shown.filter(
    (a) => !a.folderId || !folders.some((f) => f.id === a.folderId),
  );
  if (folders.length > 0 && (ungrouped.length > 0 || (!searching && accountFilter === "all"))) {
    rows.push({ kind: "ungrouped" });
  }
  for (const account of ungrouped) {
    if (shownIds.has(account.id)) rows.push({ kind: "account", account, inFolder: false });
  }

  return rows;
}

interface OrganizeCapture {
  folders: AccountFolder[];
  projects: Project[];
  accountFolders: Array<[string, string | null]>;
}

function captureOrganize(snap: Snapshot): OrganizeCapture {
  return {
    folders: foldersOf(snap).map((f) => ({ ...f })),
    projects: projectsOf(snap).map((p) => ({
      ...p,
      // Deep copies: Undo must restore tags/status/notes as
      // they were, not share arrays the delete then mutates.
      chats: p.chats.map((c) => ({ ...c, tags: [...(c.tags ?? [])] })),
      decisions: (p.decisions ?? []).map((d) => ({ ...d })),
    })),
    accountFolders: snap.accounts.map((a) => [a.id, a.folderId ?? null]),
  };
}

/** Run one organize command; on success offer Undo (restore the
 *  captured state) in the toast. Errors surface honestly. */
async function organizeAction(
  before: OrganizeCapture | null,
  undoText: string | null,
  run: () => Promise<unknown>,
): Promise<boolean> {
  if (organizeBusy) return false;
  organizeBusy = true;
  if (snapshot) {
    renderAccountHub(snapshot);
    renderProjectsPage(snapshot);
  }
  try {
    await run();
    if (before && undoText) {
      toastUndo(undoText, async () => {
        await invoke("restore_organize", {
          folders: before.folders,
          projects: before.projects,
          accountFolders: before.accountFolders,
        });
        toast(t("undone"));
      });
    }
    return true;
  } catch (error) {
    fail(error);
    return false;
  } finally {
    organizeBusy = false;
    if (snapshot) {
      renderAccountHub(snapshot);
      renderProjectsPage(snapshot);
    }
  }
}

interface MenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

/** Accessible action menu as a modal list (keyboard + focus trap
 *  come from showModal). Cancel is the safe default focus. */
function actionMenu(title: string, items: MenuItem[]) {
  showModal({
    title,
    bodyHtml: `<div class="org-menu">${items
      .map(
        (item, i) =>
          `<button type="button" class="btn ${item.danger ? "btn-danger" : "btn-secondary"}" data-org-menu="${i}" ${item.disabled ? "disabled" : ""}>${escapeHtml(item.label)}</button>`,
      )
      .join("")}</div>`,
    okLabel: t("cancel"),
    cancelLabel: null,
  });
  document.querySelectorAll<HTMLButtonElement>("[data-org-menu]").forEach((button) => {
    button.addEventListener("click", () => {
      const item = items[Number(button.dataset.orgMenu)];
      $("modal-ok").click();
      item?.run();
    });
  });
}

function nameModal(
  title: string,
  placeholder: string,
  initial: string,
  onSave: (name: string) => Promise<void>,
) {
  showModal({
    title,
    input: { value: initial, placeholder },
    okLabel: t("save"),
    onOk: async (value) => {
      if (!value.trim()) throw t("nameRequired");
      await onSave(value.trim());
    },
  });
}

function clearAccountSearch() {
  if (!accountQuery) return;
  accountQuery = "";
  $<HTMLInputElement>("account-search").value = "";
}

function createFolderModal() {
  nameModal(t("newFolder"), t("folderName"), "", async (name) => {
    await invoke("create_folder", { name });
    clearAccountSearch();
    toast(t("folderCreated", { name }));
  });
}

function createProjectModal() {
  nameModal(t("newProject"), t("projectName"), "", async (name) => {
    await invoke("create_project", { name });
    // Land on the Projects page with the new project visible:
    // a search filter hiding it would read as "create failed".
    projectQuery = "";
    projectTagFilter = "";
    projectStatusFilter = "";
    const search = document.getElementById("projects-search") as HTMLInputElement | null;
    if (search) search.value = "";
    showPanel("projects");
    toast(t("projectCreated", { name }));
  });
}

function folderMenu(folder: AccountFolder, index: number, total: number) {
  const snap = snapshot;
  if (!snap) return;
  const count = snap.accounts.filter((a) => a.folderId === folder.id).length;
  actionMenu(folder.name, [
    {
      label: t("renameFolder"),
      run: () =>
        nameModal(t("renameFolder"), t("folderName"), folder.name, async (name) => {
          await invoke("rename_folder", { folderId: folder.id, name });
          toast(t("folderRenamed", { name }));
        }),
    },
    {
      label: t("moveEarlier"),
      disabled: index <= 0,
      run: () => void organizeAction(null, null, () =>
        invoke("move_folder", { folderId: folder.id, toIndex: index - 1 })),
    },
    {
      label: t("moveLater"),
      disabled: index >= total - 1,
      run: () => void organizeAction(null, null, () =>
        invoke("move_folder", { folderId: folder.id, toIndex: index + 1 })),
    },
    {
      label: t("deleteFolder"),
      danger: true,
      run: () => {
        const before = snapshot ? captureOrganize(snapshot) : null;
        showModal({
          title: t("deleteFolderTitle", { name: folder.name }),
          bodyHtml: `<p>${escapeHtml(t("deleteFolderBody", { n: count }))}</p>`,
          okLabel: t("delete"),
          onOk: async () => {
            const ok = await organizeAction(
              before,
              t("folderDeleted", { name: folder.name }),
              () => invoke("delete_folder", { folderId: folder.id }),
            );
            if (!ok) throw t("somethingWrong");
          },
        });
      },
    },
  ]);
}

function projectMenu(project: Project, index: number, total: number) {
  actionMenu(project.name, [
    { label: t("newSideChat"), run: () => newSideChatModal(project) },
    { label: t("saveCurrentChat"), run: () => saveCurrentChatModal(project) },
    { label: t("addSideChat"), run: () => sideChatModal(project, null) },
    { label: t("decisionAddTitle", { name: project.name }), run: () => decisionModal(project, null) },
    {
      label: t("renameProject"),
      run: () =>
        nameModal(t("renameProject"), t("projectName"), project.name, async (name) => {
          await invoke("rename_project", { projectId: project.id, name });
          toast(t("projectRenamed", { name }));
        }),
    },
    {
      label: t("moveEarlier"),
      disabled: index <= 0,
      run: () => void organizeAction(null, null, () =>
        invoke("move_project", { projectId: project.id, toIndex: index - 1 })),
    },
    {
      label: t("moveLater"),
      disabled: index >= total - 1,
      run: () => void organizeAction(null, null, () =>
        invoke("move_project", { projectId: project.id, toIndex: index + 1 })),
    },
    {
      label: t("deleteProject"),
      danger: true,
      run: () => {
        const before = snapshot ? captureOrganize(snapshot) : null;
        showModal({
          title: t("deleteProjectTitle", { name: project.name }),
          bodyHtml: `<p>${escapeHtml(t("deleteProjectBody", { n: project.chats.length }))}</p>`,
          okLabel: t("delete"),
          onOk: async () => {
            const ok = await organizeAction(
              before,
              t("projectDeleted", { name: project.name }),
              () => invoke("delete_project", { projectId: project.id }),
            );
            if (!ok) throw t("somethingWrong");
          },
        });
      },
    },
  ]);
}

function saveCurrentChatModal(project: Project) {
  const snap = snapshot;
  const active = snap?.accounts.find((a) => a.id === snap.activeAccountId);
  if (!snap || !active || active.sleeping || !active.lastUrl) {
    toast(t("saveCurrentNoAccount"));
    return;
  }
  showModal({
    title: t("saveCurrentChatTitle", { name: project.name }),
    bodyHtml: `<p>${escapeHtml(t("saveCurrentChatBody", { account: active.name }))}</p>`,
    input: { value: "", placeholder: t("sideChatTitlePlaceholder") },
    okLabel: t("save"),
    onOk: async (value) => {
      if (!value.trim()) throw t("sideChatTitleRequired");
      await invoke("save_current_chat", {
        projectId: project.id,
        title: value.trim(),
      });
      toast(t("sideChatSaved", { title: value.trim() }));
    },
  });
}

/** Add (chat=null) or edit one saved side chat. The link rule is
 *  checked here for a fast honest error and again in the backend. */
function sideChatModal(project: Project, chat: SavedChat | null) {
  const snap = snapshot;
  if (!snap) return;
  const options = snap.accounts
    .map(
      (a) =>
        `<option value="${escapeHtml(a.id)}" ${chat?.accountId === a.id ? "selected" : ""}>${escapeHtml(a.name)}</option>`,
    )
    .join("");
  showModal({
    title: chat ? t("editSideChat") : t("addSideChat"),
    bodyHtml: `
      <label class="field-label" for="org-chat-title">${escapeHtml(t("sideChatTitle"))}</label>
      <input id="org-chat-title" type="text" value="${escapeHtml(chat?.title ?? "")}" placeholder="${escapeHtml(t("sideChatTitlePlaceholder"))}" autocomplete="off">
      <label class="field-label" for="org-chat-url">${escapeHtml(t("sideChatLink"))}</label>
      <input id="org-chat-url" type="text" value="${escapeHtml(chat?.url ?? "")}" placeholder="${escapeHtml(t("sideChatLinkPlaceholder"))}" autocomplete="off" spellcheck="false">
      <label class="field-label" for="org-chat-account">${escapeHtml(t("sideChatAccount"))}</label>
      <select id="org-chat-account">${options}</select>`,
    okLabel: t("save"),
    onOk: async () => {
      const title = $<HTMLInputElement>("org-chat-title").value.trim();
      const url = $<HTMLInputElement>("org-chat-url").value.trim();
      const accountId = $<HTMLSelectElement>("org-chat-account").value;
      if (!title) throw t("sideChatTitleRequired");
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw t("sideChatLinkInvalid");
      }
      if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "muse.ai") {
        throw t("sideChatLinkInvalid");
      }
      if (!accountId) throw t("sideChatAccountRequired");
      if (chat) {
        await invoke("update_saved_chat", {
          projectId: project.id, chatId: chat.id, title, url, accountId,
        });
        toast(t("sideChatUpdated", { title }));
      } else {
        await invoke("add_saved_chat", {
          projectId: project.id, title, url, accountId,
        });
        toast(t("sideChatSaved", { title }));
      }
    },
  });
}

// ------------------------------------------------- project meta
// Tags + manual status per saved chat, decision notes per
// project. Pure rules live in project-meta.ts; the backend
// re-validates everything (organize.rs) and owns persistence,
// timestamps, and caps. Undo rides captureOrganize/restore.

function chatStatusLabel(status: ChatStatus): string {
  return status === "running"
    ? t("chatStatusRunning")
    : status === "done"
      ? t("chatStatusDone")
      : status === "stuck"
        ? t("chatStatusStuck")
        : t("chatStatusNone");
}

function decisionDate(ts: number): string {
  if (!ts) return "";
  return new Intl.DateTimeFormat(
    uiLanguage() === "id" ? "id-ID" : "en-GB",
    { day: "numeric", month: "short", year: "numeric" },
  ).format(new Date(ts * 1000));
}

function statusMenu(project: Project, chat: SavedChat) {
  const snap = snapshot;
  const current = normalizeChatStatus(chat.status);
  const account = snap?.accounts.find((a) => a.id === chat.accountId);
  const suggestion =
    snap && account
      ? radarSuggestion(agentStatusFor(snap, account)?.kind, current)
      : null;
  const item = (status: ChatStatus): MenuItem => ({
    label:
      `${chatStatusLabel(status)}${current === status ? ` ✓ ${t("currentMark")}` : ""}` +
      (suggestion === status
        ? ` — ${t("radarSuggest", { status: chatStatusLabel(status) })}`
        : ""),
    disabled: current === status,
    run: () => {
      const before = snapshot ? captureOrganize(snapshot) : null;
      void organizeAction(
        before,
        status
          ? t("chatStatusSet", {
              title: chat.title,
              status: chatStatusLabel(status),
            })
          : t("chatStatusCleared", { title: chat.title }),
        () =>
          invoke("set_chat_status", {
            projectId: project.id,
            chatId: chat.id,
            status,
          }),
      );
    },
  });
  actionMenu(t("chatStatusTitle", { title: chat.title }), [
    item("running"),
    item("done"),
    item("stuck"),
    item(""),
  ]);
}

function addTagModal(project: Project, chat: SavedChat) {
  showModal({
    title: t("chatTagTitle", { title: chat.title }),
    bodyHtml: `<p>${escapeHtml(
      t("chatTagBody", { max: MAX_TAG_CHARS, per: MAX_TAGS_PER_CHAT }),
    )}</p>`,
    input: { value: "", placeholder: t("chatTagPlaceholder") },
    okLabel: t("save"),
    onOk: async (value) => {
      const tag = cleanTagInput(value);
      if (!tag) throw t("chatTagRequired", { max: MAX_TAG_CHARS });
      if ((chat.tags ?? []).some((x) => tagKey(x) === tagKey(tag))) {
        throw t("chatTagDuplicate");
      }
      await invoke("add_chat_tag", {
        projectId: project.id,
        chatId: chat.id,
        tag,
      });
      toast(t("chatTagAdded", { tag, title: chat.title }));
    },
  });
}

function removeTagMenu(project: Project, chat: SavedChat) {
  actionMenu(
    t("chatTagRemove"),
    (chat.tags ?? []).map((tag) => ({
      label: `#${tag}`,
      run: () => {
        const before = snapshot ? captureOrganize(snapshot) : null;
        void organizeAction(
          before,
          t("chatTagRemoved", { tag, title: chat.title }),
          () =>
            invoke("remove_chat_tag", {
              projectId: project.id,
              chatId: chat.id,
              tag,
            }),
        );
      },
    })),
  );
}

function decisionModal(project: Project, note: DecisionNote | null) {
  showModal({
    title: note
      ? t("decisionEditTitle")
      : t("decisionAddTitle", { name: project.name }),
    bodyHtml: `
      <p>${escapeHtml(t("decisionBody", { max: MAX_DECISION_CHARS }))}</p>
      <textarea id="decision-text" rows="4"
        placeholder="${escapeHtml(t("decisionPlaceholder"))}"></textarea>`,
    okLabel: t("save"),
    onOk: async () => {
      const text = $<HTMLTextAreaElement>("decision-text").value.trim();
      if (!text || [...text].length > MAX_DECISION_CHARS) {
        throw t("decisionRequired", { max: MAX_DECISION_CHARS });
      }
      if (note) {
        await invoke("update_decision_note", {
          projectId: project.id,
          noteId: note.id,
          text,
        });
        toast(t("decisionUpdated"));
      } else {
        await invoke("add_decision_note", {
          projectId: project.id,
          text,
        });
        toast(t("decisionSaved"));
      }
    },
  });
  // Set via value, not innerHTML: note text is user data and
  // must never be parsed as markup.
  $<HTMLTextAreaElement>("decision-text").value = note?.text ?? "";
}

function decisionMenu(project: Project, note: DecisionNote) {
  actionMenu(decisionSummary(note.text, 60), [
    { label: t("decisionEdit"), run: () => decisionModal(project, note) },
    {
      label: t("decisionDelete"),
      danger: true,
      run: () => {
        const before = snapshot ? captureOrganize(snapshot) : null;
        showModal({
          title: t("decisionDeleteTitle"),
          bodyHtml: `<p>${escapeHtml(decisionSummary(note.text, 200))}</p>`,
          okLabel: t("delete"),
          onOk: async () => {
            const ok = await organizeAction(
              before,
              t("decisionDeleted"),
              () =>
                invoke("delete_decision_note", {
                  projectId: project.id,
                  noteId: note.id,
                }),
            );
            if (!ok) throw t("somethingWrong");
          },
        });
      },
    },
  ]);
}

function chatMenu(project: Project, chat: SavedChat, index: number) {
  const snap = snapshot;
  if (!snap) return;
  const items: MenuItem[] = [
    { label: t("editSideChat"), run: () => sideChatModal(project, chat) },
    { label: t("chatStatusMenu"), run: () => statusMenu(project, chat) },
    { label: t("chatTagAdd"), run: () => addTagModal(project, chat) },
    ...((chat.tags ?? []).length > 0
      ? [{ label: t("chatTagRemove"), run: () => removeTagMenu(project, chat) }]
      : []),
    {
      label: t("moveEarlier"),
      disabled: index <= 0,
      run: () => void organizeAction(null, null, () =>
        invoke("move_saved_chat", {
          fromProjectId: project.id, chatId: chat.id,
          toProjectId: project.id, toIndex: index - 1,
        })),
    },
    {
      label: t("moveLater"),
      disabled: index >= project.chats.length - 1,
      run: () => void organizeAction(null, null, () =>
        invoke("move_saved_chat", {
          fromProjectId: project.id, chatId: chat.id,
          toProjectId: project.id, toIndex: index + 1,
        })),
    },
  ];
  if (projectsOf(snap).length > 1) {
    items.push({
      label: t("moveSideChatToProject"),
      run: () => {
        const before = snapshot ? captureOrganize(snapshot) : null;
        actionMenu(
          t("moveSideChatTitle", { title: chat.title }),
          projectsOf(snap)
            .filter((p) => p.id !== project.id)
            .map((target) => ({
              label: target.name,
              run: () => void organizeAction(
                before,
                t("sideChatMoved", { title: chat.title, project: target.name }),
                () => invoke("move_saved_chat", {
                  fromProjectId: project.id, chatId: chat.id,
                  toProjectId: target.id, toIndex: target.chats.length,
                }),
              ),
            })),
        );
      },
    });
  }
  items.push({
    label: t("deleteSideChat"),
    danger: true,
    run: () => {
      const before = snapshot ? captureOrganize(snapshot) : null;
      showModal({
        title: t("deleteSideChatTitle", { title: chat.title }),
        bodyHtml: `<p>${escapeHtml(t("deleteSideChatBody"))}</p>`,
        okLabel: t("delete"),
        onOk: async () => {
          const ok = await organizeAction(
            before,
            t("sideChatDeleted", { title: chat.title }),
            () => invoke("delete_saved_chat", {
              projectId: project.id, chatId: chat.id,
            }),
          );
          if (!ok) throw t("somethingWrong");
        },
      });
    },
  });
  actionMenu(chat.title, items);
}

async function openSavedChat(project: Project, chat: SavedChat) {
  const snap = snapshot;
  if (!snap) return;
  const account = snap.accounts.find((a) => a.id === chat.accountId);
  if (!account) {
    // Honest dead end with the two real choices: fix or delete.
    showModal({
      title: t("sideChatMissingTitle"),
      bodyHtml: `<p>${escapeHtml(t("sideChatMissingBody", { title: chat.title }))}</p>`,
      okLabel: t("editSideChat"),
      extraLabel: t("deleteSideChat"),
      onOk: () => sideChatModal(project, chat),
      onExtra: () => {
        const before = snapshot ? captureOrganize(snapshot) : null;
        void organizeAction(
          before,
          t("sideChatDeleted", { title: chat.title }),
          () => invoke("delete_saved_chat", {
            projectId: project.id, chatId: chat.id,
          }),
        );
      },
    });
    return;
  }
  closeDrawer();
  const ok = await organizeAction(null, null, () =>
    invoke("open_saved_chat", { projectId: project.id, chatId: chat.id }));
  // The chat loads beside the Projects sidebar (wide), so
  // stay put; only the narrow drawer closes to reveal it.
  if (ok && isNarrowWindow()) closeDrawer();
}

/**
 * Open a room side-chat marker link ([musedeck-sidechat
 * account="Alpha" url="https://muse.ai/thread/<id>" ...]) in
 * the account it names. The marker carries a name, not an id, so
 * resolve it against this device's accounts by exact name
 * (case-insensitive): no match or several matches returns the
 * honest reason as a string, which the room toasts with its
 * Copy-link hint — never guess an account, never fall back to
 * the system browser. Exactly one match leaves the room page for
 * the account view (room-back pattern) and lets Rust re-validate
 * the link, wake/switch that account, and navigate its webview;
 * a Rust refusal likewise returns its plain reason.
 */
async function openRoomSideChat(
  accountName: string, url: string,
): Promise<boolean | string> {
  const wanted = accountName.trim().toLowerCase();
  const matches = wanted
    ? (snapshot?.accounts ?? []).filter(
        (a) => a.name.trim().toLowerCase() === wanted)
    : [];
  const shown = accountName.trim()
    || (uiLanguage() === "id" ? "tanpa nama" : "unnamed");
  if (matches.length === 0) {
    return uiLanguage() === "id"
      ? `Akun "${shown}" tidak ada di perangkat ini, jadi side chat itu tidak bisa dibuka di sini.`
      : `The account "${shown}" is not on this device, so that side chat cannot be opened here.`;
  }
  if (matches.length > 1) {
    return uiLanguage() === "id"
      ? `Ada ${matches.length} akun bernama "${shown}" di perangkat ini, jadi side chat itu tidak dibuka agar tidak salah akun. Ganti nama salah satunya dulu.`
      : `There are ${matches.length} accounts named "${shown}" on this device, so that side chat was not opened to avoid the wrong account. Rename one of them first.`;
  }
  // Invoke first, leave the room only on success: on failure the
  // user stays on the card, where the room's Copy-link hint
  // still points at a visible button.
  try {
    render(await invoke<Snapshot>("open_account_thread", {
      accountId: matches[0].id, url,
    }));
  } catch (error) {
    return plainErrorText(error);
  }
  showPanel("accounts");
  closeDrawer();
  return true;
}

function moveAccountMenu(account: Account) {
  const snap = snapshot;
  if (!snap) return;
  const before = captureOrganize(snap);
  const items: MenuItem[] = [
    {
      label: `${t("noFolder")}${!account.folderId ? ` ✓ ${t("currentMark")}` : ""}`,
      disabled: !account.folderId,
      run: () => void organizeAction(
        before,
        t("accountMovedNoFolder", { name: account.name }),
        () => invoke("move_account_to_folder", {
          accountId: account.id, folderId: null,
        }),
      ),
    },
    ...foldersOf(snap).map((folder) => ({
      label: `${folder.name}${account.folderId === folder.id ? ` ✓ ${t("currentMark")}` : ""}`,
      disabled: account.folderId === folder.id,
      run: () => void organizeAction(
        before,
        t("accountMovedToFolder", { name: account.name, folder: folder.name }),
        () => invoke("move_account_to_folder", {
          accountId: account.id, folderId: folder.id,
        }),
      ),
    })),
  ];
  actionMenu(t("moveAccountToFolderTitle", { name: account.name }), items);
}

async function dropAccountOnFolder(accountId: string, folderId: string | null) {
  const snap = snapshot;
  if (!snap) return;
  const account = snap.accounts.find((a) => a.id === accountId);
  if (!account || (account.folderId ?? null) === folderId) return;
  const before = captureOrganize(snap);
  const folder = folderId ? foldersOf(snap).find((f) => f.id === folderId) : null;
  await organizeAction(
    before,
    folder
      ? t("accountMovedToFolder", { name: account.name, folder: folder.name })
      : t("accountMovedNoFolder", { name: account.name }),
    () => invoke("move_account_to_folder", { accountId, folderId }),
  );
}

/** Pointer drag source/target wiring shared by org rows.
 *  HTML5 drag-and-drop proved unreliable in the Linux webview
 *  (drag ghost shows, drop never fires), so dragging is plain
 *  pointer tracking: press, move past a threshold, release over
 *  a highlighted target. Mouse/pen only — touch keeps native
 *  list scrolling, and the menu paths remain the accessible
 *  equivalent of every drag. */
interface DropTarget {
  accepts: (payload: NonNullable<typeof dragPayload>) => boolean;
  onDrop: (payload: NonNullable<typeof dragPayload>) => void;
}
const dropTargets = new Map<HTMLElement, DropTarget>();
let suppressNextClick = false;

function wireDragSource(li: HTMLElement, payload: NonNullable<typeof dragPayload>) {
  li.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;
    let hovered: HTMLElement | null = null;
    const onMove = (move: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < 7) return;
        dragging = true;
        dragPayload = payload;
        li.classList.add("dragging");
      }
      const under = document
        .elementFromPoint(move.clientX, move.clientY)
        ?.closest<HTMLElement>("[data-org-drop]");
      const target = under && under !== li ? dropTargets.get(under) : undefined;
      const next = target && dragPayload && target.accepts(dragPayload)
        ? under
        : null;
      if (hovered && hovered !== next) hovered.classList.remove("drop-target");
      hovered = next ?? null;
      hovered?.classList.add("drop-target");
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      li.classList.remove("dragging");
      if (!dragging) return;
      suppressNextClick = true;
      window.setTimeout(() => { suppressNextClick = false; }, 250);
      const targetEl = hovered;
      hovered?.classList.remove("drop-target");
      const dropped = dragPayload;
      dragPayload = null;
      if (targetEl && dropped) {
        dropTargets.get(targetEl)?.onDrop(dropped);
      }
      if (snapshot) {
      renderAccountHub(snapshot);
      renderProjectsPage(snapshot);
    }
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  });
  // A drag release must not also click the row underneath.
  li.addEventListener("click", (event) => {
    if (suppressNextClick) {
      event.stopPropagation();
      event.preventDefault();
    }
  }, true);
}

function wireDropTarget(
  li: HTMLElement,
  accepts: DropTarget["accepts"],
  onDrop: DropTarget["onDrop"],
) {
  li.dataset.orgDrop = "1";
  // Rows are rebuilt on render; prune dead targets so the map
  // cannot grow without bound.
  if (dropTargets.size > 400) {
    for (const el of [...dropTargets.keys()]) {
      if (!el.isConnected) dropTargets.delete(el);
    }
  }
  dropTargets.set(li, { accepts, onDrop });
}

function orgRowKeys(li: HTMLLIElement, index: number, activate: () => void) {
  li.tabIndex = 0;
  li.addEventListener("keydown", (event) => {
    if (event.target !== li) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusOrgRow(index + (event.key === "ArrowDown" ? 1 : -1));
    }
  });
}

function buildFolderRow(
  row: Extract<OrgRow, { kind: "folder" }>,
  index: number,
): HTMLLIElement {
  const snap = snapshot as Snapshot;
  const { folder, count, agg } = row;
  const folderIndex = foldersOf(snap).findIndex((f) => f.id === folder.id);
  const li = document.createElement("li");
  li.className = "org-head";
  li.dataset.index = String(index);
  const statusText = agg ? agentStatusLabel(agg) : t("folderAccounts", { n: count });
  li.setAttribute("aria-label", t("folderStatus", {
    name: folder.name, count: t("folderAccounts", { n: count }), status: statusText,
  }));
  li.innerHTML = `
    <button class="org-chevron" type="button" aria-expanded="${!folder.collapsed}"
      aria-label="${escapeHtml(folder.collapsed ? t("expandFolder", { name: folder.name }) : t("collapseFolder", { name: folder.name }))}"
      title="${escapeHtml(folder.collapsed ? t("expandFolder", { name: folder.name }) : t("collapseFolder", { name: folder.name }))}">${folder.collapsed ? "›" : "⌄"}</button>
    <span class="org-icon" aria-hidden="true">📁</span>
    <span class="org-name">${escapeHtml(folder.name)}</span>
    ${agg ? `<span class="radar-dot org-radar radar-${agg}" title="${escapeHtml(agentStatusLabel(agg))}" aria-hidden="true"></span>` : ""}
    <span class="org-count" aria-hidden="true">${count}</span>
    <button class="account-menu-btn" type="button" aria-haspopup="dialog"
      aria-label="${escapeHtml(t("folderMenu"))}" title="${escapeHtml(t("folderMenu"))}" ${organizeBusy ? "disabled" : ""}>…</button>`;
  const toggle = () => void organizeAction(null, null, () =>
    invoke("set_folder_collapsed", { folderId: folder.id, collapsed: !folder.collapsed }));
  li.querySelector(".org-chevron")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggle();
  });
  li.querySelector(".account-menu-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    folderMenu(folder, folderIndex, foldersOf(snap).length);
  });
  li.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("button")) return;
    toggle();
  });
  orgRowKeys(li, index, toggle);
  wireDragSource(li, { type: "folder", id: folder.id });
  wireDropTarget(
    li,
    (p) => p.type === "account" || (p.type === "folder" && p.id !== folder.id),
    (p) => {
      if (p.type === "account") void dropAccountOnFolder(p.id, folder.id);
      else void organizeAction(null, null, () =>
        invoke("move_folder", { folderId: p.id, toIndex: folderIndex }));
    },
  );
  return li;
}

function buildOrgRow(row: OrgRow, index: number): HTMLLIElement {
  const li = document.createElement("li");
  li.dataset.index = String(index);
  li.style.height = `${orgRowHeightPx(row)}px`;
  switch (row.kind) {
    case "folder": {
      const folderLi = buildFolderRow(row, index);
      folderLi.style.height = li.style.height;
      return folderLi;
    }
    case "account": {
      const accountLi = buildAccountRow(row.account, index, row.inFolder);
      accountLi.style.height = li.style.height;
      return accountLi;
    }
    case "ungrouped": {
      li.className = "org-head";
      li.innerHTML = `<span class="org-icon" aria-hidden="true">👥</span>
        <span class="org-name">${escapeHtml(t("noFolder"))}</span>`;
      li.setAttribute("aria-label", t("noFolder"));
      wireDropTarget(li, (p) => p.type === "account",
        (p) => void dropAccountOnFolder(p.id, null));
      return li;
    }
    case "empty": {
      li.className = "org-empty";
      li.textContent = row.text;
      if (row.dropFolderId !== undefined) {
        wireDropTarget(li, (p) => p.type === "account",
          (p) => void dropAccountOnFolder(p.id, row.dropFolderId ?? null));
      }
      return li;
    }
  }
}


// ------------------------------------------------- projects page
// Projects have their own rail icon and a wider sidebar
// (340px, chat stays visible); account folders stay in
// Accounts. Narrow windows get it as a drawer.
// The page skeleton is built here once; renderProjectsPage
// rebuilds only the card list when what it shows changed, so
// the search box never loses focus mid-typing.

interface NewChatTracking {
  projectId: string;
  accountId: string;
  title: string;
  projectName: string;
  accountName: string;
  /** Unix seconds when tracking times out. */
  expiresAt: number;
}

interface NewChatEvent {
  status: "captured" | "already-saved" | "timeout" | "error";
  projectId: string;
  chatId: string | null;
  title: string;
  projectName: string;
  accountName: string;
  /** Machine code for status=error; wording lives in i18n. */
  message: string | null;
}

let projectQuery = "";
/** Active tag filter (tagKey) / status filter; "" = all. */
let projectTagFilter = "";
let projectStatusFilter: ChatStatus = "";
/** Projects whose decision notes are fully expanded. */
const expandedDecisions = new Set<string>();
let lastProjectsSig = "";

function initProjectsUi() {
  if (document.getElementById("panel-projects")) return;
  // Rail icon right under Accounts: projects are the other
  // everyday place, before route/privacy/settings.
  const railButton = document.createElement("button");
  railButton.id = "rail-projects";
  railButton.className = "rail-btn";
  railButton.type = "button";
  railButton.dataset.panel = "projects";
  railButton.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="7" height="16" rx="1.6"/><rect x="13.5" y="4" width="7" height="10" rx="1.6"/><path d="M13.5 17.5h7"/></svg>';
  $("rail-accounts").after(railButton);
  // Projects no longer live in the Accounts column: its
  // "+ Project" shortcut goes away with them (folders stay).
  document.getElementById("add-project")?.remove();

  const main = $("main");
  const viewHost = $("view-host");
  // Tracking banner sits above the account page (the native
  // webview shrinks to the remaining view-host rect), so the
  // wait state + Cancel stay visible while the user writes the
  // first message. It also shows above the Projects page.
  const banner = document.createElement("div");
  banner.id = "tracking-banner";
  banner.className = "tracking-banner hidden";
  banner.setAttribute("role", "status");
  banner.innerHTML = `
    <span class="tracking-dot" aria-hidden="true"></span>
    <span id="tracking-text" class="tracking-text"></span>
    <button id="tracking-cancel" class="btn btn-secondary" type="button"></button>`;
  main.insertBefore(banner, viewHost);
  $("tracking-cancel").addEventListener("click", () => void cancelTracking());

  const page = document.createElement("section");
  page.id = "panel-projects";
  page.className = "projects-page hidden";
  page.innerHTML = `
    <header class="projects-head">
      <button id="projects-back" class="btn btn-secondary" type="button"></button>
      <div class="projects-head-main">
        <h2 id="projects-title"></h2>
        <p id="projects-subtitle" class="note projects-subtitle"></p>
      </div>
      <button id="projects-new" class="btn btn-primary" type="button"></button>
      <button id="projects-tour" class="btn btn-secondary" type="button"></button>
    </header>
    <div class="projects-toolbar">
      <input id="projects-search" class="projects-search" type="search"
        autocomplete="off" spellcheck="false">
      <div id="projects-filters" class="proj-filters"></div>
    </div>
    <div id="projects-list" class="projects-list"></div>`;
  $("sidebar").appendChild(page);
  $("projects-back").addEventListener("click", () => showPanel("accounts"));
  $("projects-new").addEventListener("click", createProjectModal);
  $("projects-tour").addEventListener("click", () => startTourTopic("projects"));
  $<HTMLInputElement>("projects-search").addEventListener("input", (event) => {
    projectQuery = (event.target as HTMLInputElement).value;
    if (snapshot) renderProjectsPage(snapshot);
  });
  // The countdown ticks without a backend snapshot each second.
  window.setInterval(() => {
    const el = document.getElementById("tracking-time");
    if (el && snapshot?.newChatTracking) {
      el.textContent = trackingRemainingText(snapshot.newChatTracking);
    }
  }, 1000);
}

function trackingRemainingText(tracking: NewChatTracking): string {
  const left = Math.max(0, tracking.expiresAt - Math.floor(Date.now() / 1000));
  const minutes = Math.floor(left / 60);
  const seconds = String(left % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function renderTrackingBanner(snap: Snapshot) {
  const banner = document.getElementById("tracking-banner");
  if (!banner) return;
  const tracking = snap.newChatTracking ?? null;
  banner.classList.toggle("hidden", !tracking);
  if (!tracking) return;
  // Keep the countdown span stable across renders; only the
  // surrounding sentence is rebuilt (language/names can change).
  $("tracking-text").innerHTML = escapeHtml(
    t("trackingBanner", {
      account: tracking.accountName,
      project: tracking.projectName,
      time: "\u0001",
    }),
  ).replace("\u0001", `<span id="tracking-time">${trackingRemainingText(tracking)}</span>`);
  $("tracking-cancel").textContent = t("trackingCancel");
}

async function cancelTracking() {
  try {
    render(await invoke<Snapshot>("cancel_new_side_chat"));
    toast(t("trackingCancelled"));
  } catch (error) {
    fail(error);
  }
}

/** Pick account (+ optional title), open its new-chat page, and
 *  let the backend file the created chat when its URL appears.
 *  Paste-link stays available on every card as the fallback. */
function newSideChatModal(project: Project) {
  const snap = snapshot;
  if (!snap) return;
  if (snap.newChatTracking) {
    toast(t("newSideChatBusy"));
    return;
  }
  if (snap.accounts.length === 0) {
    showModal({
      title: t("newSideChatTitle", { name: project.name }),
      bodyHtml: `<p>${escapeHtml(t("newSideChatNoAccounts"))}</p>`,
      okLabel: t("accounts"),
      onOk: () => showPanel("accounts"),
    });
    return;
  }
  const defaultAccount =
    snap.accounts.find((a) => a.id === snap.activeAccountId) ??
    snap.accounts.find((a) => !a.sleeping) ??
    snap.accounts[0];
  const options = snap.accounts
    .map(
      (a) =>
        `<option value="${escapeHtml(a.id)}" ${a.id === defaultAccount.id ? "selected" : ""}>${escapeHtml(a.name)}${a.sleeping ? ` (${escapeHtml(t("chipSleeping"))})` : ""}</option>`,
    )
    .join("");
  showModal({
    title: t("newSideChatTitle", { name: project.name }),
    bodyHtml: `
      <p>${escapeHtml(t("newSideChatBody"))}</p>
      <label class="field-label" for="new-chat-account">${escapeHtml(t("newSideChatAccount"))}</label>
      <select id="new-chat-account">${options}</select>
      <label class="field-label" for="new-chat-title">${escapeHtml(t("newSideChatTitleLabel"))}</label>
      <input id="new-chat-title" type="text" value="" placeholder="${escapeHtml(t("sideChatTitlePlaceholder"))}" autocomplete="off">`,
    okLabel: t("newSideChatStart"),
    onOk: async () => {
      const accountId = $<HTMLSelectElement>("new-chat-account").value;
      if (!accountId) throw t("sideChatAccountRequired");
      const account = snap.accounts.find((a) => a.id === accountId);
      const typed = $<HTMLInputElement>("new-chat-title").value.trim();
      const date = new Intl.DateTimeFormat(
        uiLanguage() === "id" ? "id-ID" : "en-GB",
        { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
      ).format(new Date());
      const title = typed || t("newSideChatDefaultTitle", { date });
      render(
        await invoke<Snapshot>("start_new_side_chat", {
          projectId: project.id,
          accountId,
          title,
        }),
      );
      // The account page is where the first message gets
      // written; the banner there carries the wait + Cancel.
      showPanel("accounts");
      toast(
        t("trackingStarted", {
          account: account?.name ?? "",
          project: project.name,
        }),
      );
    },
  });
}

/** Backend capture outcome -> honest toast in the UI language.
 *  A captured chat offers Undo (deletes just the shortcut). */
function handleNewChatEvent(event: NewChatEvent) {
  if (event.status === "captured" && event.chatId) {
    const chatId = event.chatId;
    toastUndo(
      t("trackingCaptured", { title: event.title, project: event.projectName }),
      async () => {
        await invoke("delete_saved_chat", {
          projectId: event.projectId,
          chatId,
        });
        toast(t("undone"));
      },
    );
  } else if (event.status === "already-saved") {
    toast(t("trackingAlreadySaved", { project: event.projectName }));
  } else if (event.status === "timeout") {
    toast(t("trackingTimeout"));
  } else {
    const key =
      event.message === "account-gone"
        ? "trackingErrorAccountGone"
        : event.message === "project-gone"
          ? "trackingErrorProjectGone"
          : event.message === "account-sleeping"
            ? "trackingErrorSleeping"
            : event.message === "project-full"
              ? "trackingErrorFull"
              : "trackingErrorGeneric";
    toast(t(key));
  }
}

function buildProjectChatRow(project: Project, chat: SavedChat): HTMLDivElement {
  const snap = snapshot as Snapshot;
  const account = snap.accounts.find((a) => a.id === chat.accountId);
  const chatIndex = project.chats.findIndex((c) => c.id === chat.id);
  const row = document.createElement("div");
  row.className = `proj-chat${account ? "" : " missing-account"}`;
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  const accountLabel = account ? account.name : t("sideChatMissingAccount");
  row.setAttribute(
    "aria-label",
    t("openSideChat", { title: chat.title, account: accountLabel }),
  );
  row.title = `${chat.title} — ${accountLabel}\n${chat.url}`;
  const status = normalizeChatStatus(chat.status);
  const tags = (chat.tags ?? [])
    .map((tag) => cleanTagInput(tag))
    .filter((tag): tag is string => tag !== null);
  // Radar is an account-level signal: it may suggest a status
  // for this chat, labelled as a suggestion, only while the
  // user has not set one. Tapping applies it as their choice.
  const suggestion = account
    ? radarSuggestion(agentStatusFor(snap, account)?.kind, status)
    : null;
  const meta =
    status || tags.length > 0 || suggestion
      ? `<span class="proj-chat-meta">${
          status
            ? `<button class="proj-status proj-status-${status}" type="button"
                title="${escapeHtml(t("chatStatusMenu"))}">${escapeHtml(chatStatusLabel(status))}</button>`
            : ""
        }${tags
          .map(
            (tag) =>
              `<button class="proj-tag${projectTagFilter === tagKey(tag) ? " active" : ""}" type="button"
                style="--tag-hue:${tagHue(tag)}"
                title="${escapeHtml(t("chatTagFilter", { tag }))}">#${escapeHtml(tag)}</button>`,
          )
          .join("")}${
          suggestion
            ? `<button class="proj-suggest" type="button">${escapeHtml(
                t("radarSuggest", { status: chatStatusLabel(suggestion) }),
              )} <strong>${escapeHtml(
                t("radarSuggestApply", { status: chatStatusLabel(suggestion) }),
              )}</strong></button>`
            : ""
        }</span>`
      : "";
  row.innerHTML = `
    <span class="org-icon" aria-hidden="true">💬</span>
    <span class="proj-chat-main">
      <span class="proj-chat-title">${escapeHtml(chat.title)}</span>
      ${meta}
    </span>
    <span class="proj-chat-account">${escapeHtml(accountLabel)}</span>
    <button class="proj-menu-btn" type="button" aria-haspopup="dialog"
      aria-label="${escapeHtml(t("sideChatMenu"))}" title="${escapeHtml(t("sideChatMenu"))}"
      ${organizeBusy ? "disabled" : ""}>…</button>`;
  row.querySelector(".proj-status")?.addEventListener("click", (event) => {
    event.stopPropagation();
    statusMenu(project, chat);
  });
  row.querySelectorAll<HTMLButtonElement>(".proj-tag").forEach((chip, i) => {
    chip.addEventListener("click", (event) => {
      event.stopPropagation();
      const key = tagKey(tags[i]);
      projectTagFilter = projectTagFilter === key ? "" : key;
      if (snapshot) renderProjectsPage(snapshot);
    });
  });
  row.querySelector(".proj-suggest")?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!suggestion) return;
    const before = snapshot ? captureOrganize(snapshot) : null;
    void organizeAction(
      before,
      t("chatStatusSet", {
        title: chat.title,
        status: chatStatusLabel(suggestion),
      }),
      () =>
        invoke("set_chat_status", {
          projectId: project.id,
          chatId: chat.id,
          status: suggestion,
        }),
    );
  });
  row.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("button")) return;
    void openSavedChat(project, chat);
  });
  row.addEventListener("keydown", (event) => {
    if (event.target !== row) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void openSavedChat(project, chat);
    }
  });
  row.querySelector(".proj-menu-btn")?.addEventListener("click", (event) => {
    event.stopPropagation();
    chatMenu(project, chat, chatIndex);
  });
  wireDragSource(row, { type: "chat", id: chat.id, projectId: project.id });
  wireDropTarget(
    row,
    (p) => p.type === "chat" && p.id !== chat.id,
    (p) => {
      if (!p.projectId) return;
      const before = snapshot ? captureOrganize(snapshot) : null;
      void organizeAction(
        before,
        p.projectId === project.id
          ? null
          : t("sideChatMoved", {
              title:
                projectsOf(snap)
                  .find((x) => x.id === p.projectId)
                  ?.chats.find((c) => c.id === p.id)?.title ?? "",
              project: project.name,
            }),
        () =>
          invoke("move_saved_chat", {
            fromProjectId: p.projectId,
            chatId: p.id,
            toProjectId: project.id,
            toIndex: chatIndex,
          }),
      );
    },
  );
  return row;
}

/** Decision notes on the project card: header + add button
 *  always visible (empty state explains itself), newest first,
 *  three shown until expanded. A note is a compact summary;
 *  tapping it (or its menu) edits the full text. */
function buildDecisionsSection(project: Project, box: HTMLElement) {
  const notes = [...(project.decisions ?? [])].reverse();
  const expanded = expandedDecisions.has(project.id);
  const q = projectQuery.trim().toLowerCase();
  const matching = q
    ? notes.filter((d) => d.text.toLowerCase().includes(q))
    : [];
  // Searching: show the notes that actually match, even when
  // they are older than the newest three.
  const shown = matching.length > 0
    ? matching
    : expanded ? notes : notes.slice(0, 3);
  box.innerHTML = `
    <div class="proj-decisions-head">
      <span class="proj-decisions-title">📌 ${escapeHtml(t("decisionsTitle"))}${
        notes.length ? ` (${notes.length})` : ""
      }</span>
      <button class="btn btn-secondary proj-decision-add" type="button"
        ${organizeBusy ? "disabled" : ""}>${escapeHtml(t("decisionAdd"))}</button>
    </div>
    ${
      notes.length === 0
        ? `<p class="note proj-empty">${escapeHtml(t("decisionsEmpty"))}</p>`
        : shown
            .map((note) => {
              const date = decisionDate(note.createdAt);
              const edited =
                note.updatedAt > note.createdAt
                  ? ` · ${t("decisionEdited", { date: decisionDate(note.updatedAt) })}`
                  : "";
              return `<div class="proj-decision" data-note="${escapeHtml(note.id)}">
                <span class="proj-decision-main">
                  <span class="proj-decision-text">${escapeHtml(decisionSummary(note.text))}</span>
                  ${date ? `<span class="proj-decision-date">${escapeHtml(date + edited)}</span>` : ""}
                </span>
                <button class="proj-menu-btn" type="button" aria-haspopup="dialog"
                  aria-label="${escapeHtml(t("decisionMenu"))}" title="${escapeHtml(t("decisionMenu"))}"
                  ${organizeBusy ? "disabled" : ""}>…</button>
              </div>`;
            })
            .join("")
    }
    ${
      notes.length > 3 && matching.length === 0
        ? `<button class="proj-decisions-toggle" type="button">${escapeHtml(
            expanded
              ? t("decisionsShowLess")
              : t("decisionsShowAll", { n: notes.length }),
          )}</button>`
        : ""
    }`;
  box
    .querySelector(".proj-decision-add")
    ?.addEventListener("click", () => decisionModal(project, null));
  box.querySelectorAll<HTMLElement>(".proj-decision").forEach((row, i) => {
    const note = shown[i];
    row.addEventListener("click", (event) => {
      if ((event.target as HTMLElement).closest("button")) return;
      decisionModal(project, note);
    });
    row
      .querySelector(".proj-menu-btn")
      ?.addEventListener("click", (event) => {
        event.stopPropagation();
        decisionMenu(project, note);
      });
  });
  box
    .querySelector(".proj-decisions-toggle")
    ?.addEventListener("click", () => {
      if (expanded) expandedDecisions.delete(project.id);
      else expandedDecisions.add(project.id);
      if (snapshot) renderProjectsPage(snapshot);
    });
}

function buildProjectCard(
  project: Project,
  index: number,
  total: number,
  visibleChats: SavedChat[],
  filtering = false,
): HTMLElement {
  const snap = snapshot as Snapshot;
  const card = document.createElement("section");
  card.className = "proj-card";
  card.setAttribute(
    "aria-label",
    `${project.name} — ${t("projectChats", { n: project.chats.length })}`,
  );
  const tracking = snap.newChatTracking ?? null;
  const noAccounts = snap.accounts.length === 0;
  const newDisabled = organizeBusy || noAccounts || tracking !== null;
  const hint = noAccounts
    ? t("newSideChatNoAccounts")
    : tracking
      ? t("newSideChatBusy")
      : "";
  card.innerHTML = `
    <div class="proj-head">
      <button class="org-chevron proj-chevron" type="button" aria-expanded="${!project.collapsed}"
        aria-label="${escapeHtml(project.collapsed ? t("expandProject", { name: project.name }) : t("collapseProject", { name: project.name }))}
        title="${escapeHtml(project.collapsed ? t("expandProject", { name: project.name }) : t("collapseProject", { name: project.name }))}">${project.collapsed ? "›" : "⌄"}</button>
      <span class="org-icon" aria-hidden="true">🗂</span>
      <h3 class="proj-name">${escapeHtml(project.name)}</h3>
      <span class="org-count" aria-hidden="true">${project.chats.length}</span>
      ${(() => {
        const counts = statusCounts(project.chats);
        const parts = (["running", "done", "stuck"] as const)
          .filter((k) => counts[k] > 0)
          .map((k) => `${counts[k]} ${chatStatusLabel(k)}`);
        return parts.length
          ? `<span class="proj-status-counts">${escapeHtml(parts.join(" · "))}</span>`
          : "";
      })()}
      <button class="proj-menu-btn" type="button" aria-haspopup="dialog"
        aria-label="${escapeHtml(t("projectMenu"))}" title="${escapeHtml(t("projectMenu"))}"
        ${organizeBusy ? "disabled" : ""}>…</button>
    </div>
    <div class="proj-actions">
      <button class="btn btn-primary proj-new-chat" type="button" ${newDisabled ? "disabled" : ""}>${escapeHtml(t("newSideChat"))}</button>
      <button class="btn btn-secondary proj-paste" type="button" ${organizeBusy || noAccounts ? "disabled" : ""}>${escapeHtml(t("pasteLink"))}</button>
      ${hint ? `<span class="proj-hint">${escapeHtml(hint)}</span>` : ""}
    </div>
    <div class="proj-decisions"></div>
    <div class="proj-chats"></div>`;
  const toggle = () =>
    void organizeAction(null, null, () =>
      invoke("set_project_collapsed", {
        projectId: project.id,
        collapsed: !project.collapsed,
      }),
    );
  const head = card.querySelector<HTMLElement>(".proj-head") as HTMLElement;
  head.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("button")) return;
    toggle();
  });
  card.querySelector(".proj-chevron")?.addEventListener("click", toggle);
  card.querySelector(".proj-head .proj-menu-btn")?.addEventListener("click", () => {
    projectMenu(project, index, total);
  });
  card.querySelector(".proj-new-chat")?.addEventListener("click", () => {
    newSideChatModal(project);
  });
  card.querySelector(".proj-paste")?.addEventListener("click", () => {
    sideChatModal(project, null);
  });
  const decisionsBox = card.querySelector<HTMLElement>(
    ".proj-decisions",
  ) as HTMLElement;
  const chatsBox = card.querySelector<HTMLElement>(".proj-chats") as HTMLElement;
  if (project.collapsed && !filtering) {
    decisionsBox.classList.add("hidden");
    chatsBox.classList.add("hidden");
  } else {
    buildDecisionsSection(project, decisionsBox);
    if (visibleChats.length === 0) {
      const empty = document.createElement("p");
      empty.className = "note proj-empty";
      empty.textContent =
        project.chats.length === 0 ? t("projectEmpty") : t("projectNoChatMatch");
      chatsBox.appendChild(empty);
    } else {
      for (const chat of visibleChats) {
        chatsBox.appendChild(buildProjectChatRow(project, chat));
      }
    }
  }
  wireDragSource(head, { type: "project", id: project.id });
  wireDropTarget(
    card,
    (p) => p.type === "chat" || (p.type === "project" && p.id !== project.id),
    (p) => {
      if (p.type === "chat" && p.projectId) {
        const before = snapshot ? captureOrganize(snapshot) : null;
        void organizeAction(
          before,
          t("sideChatMoved", {
            title:
              projectsOf(snap)
                .find((x) => x.id === p.projectId)
                ?.chats.find((c) => c.id === p.id)?.title ?? "",
            project: project.name,
          }),
          () =>
            invoke("move_saved_chat", {
              fromProjectId: p.projectId,
              chatId: p.id,
              toProjectId: project.id,
              toIndex: project.chats.length,
            }),
        );
      } else {
        void organizeAction(null, null, () =>
          invoke("move_project", { projectId: p.id, toIndex: index }),
        );
      }
    },
  );
  return card;
}

/** Status + label filter chips under the Projects search.
 *  Status chips always show (the three states are the point);
 *  label chips show the most-used labels, tapping toggles. */
function renderProjectFilters(snap: Snapshot) {
  const box = document.getElementById("projects-filters");
  if (!box) return;
  const tags = collectTags(projectsOf(snap)).slice(0, 24);
  const statusChip = (status: ChatStatus, label: string) =>
    `<button class="proj-filter-chip${projectStatusFilter === status ? " active" : ""}"
      type="button" data-status="${status}">${escapeHtml(label)}</button>`;
  box.innerHTML =
    statusChip("", t("chatStatusFilterAll")) +
    statusChip("running", chatStatusLabel("running")) +
    statusChip("done", chatStatusLabel("done")) +
    statusChip("stuck", chatStatusLabel("stuck")) +
    tags
      .map(
        ({ tag, key, count }) =>
          `<button class="proj-tag${projectTagFilter === key ? " active" : ""}" type="button"
            style="--tag-hue:${tagHue(tag)}" data-tag="${escapeHtml(key)}"
            title="${escapeHtml(t("chatTagFilter", { tag }))}">#${escapeHtml(tag)} ${count}</button>`,
      )
      .join("");
  box.querySelectorAll<HTMLButtonElement>("[data-status]").forEach((chip) => {
    chip.addEventListener("click", () => {
      projectStatusFilter = normalizeChatStatus(chip.dataset.status);
      if (snapshot) renderProjectsPage(snapshot);
    });
  });
  box.querySelectorAll<HTMLButtonElement>("[data-tag]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const key = chip.dataset.tag ?? "";
      projectTagFilter = projectTagFilter === key ? "" : key;
      if (snapshot) renderProjectsPage(snapshot);
    });
  });
}

function renderProjectsPage(snap: Snapshot) {
  renderTrackingBanner(snap);
  const page = document.getElementById("panel-projects");
  if (!page) return;
  page.setAttribute("aria-label", t("projectsPageTitle"));
  const railButton = document.getElementById("rail-projects");
  railButton?.setAttribute("aria-label", t("projectsPageTitle"));
  railButton?.setAttribute("title", t("projectsPageTitle"));
  $("projects-back").textContent = t("projectsBack");
  $("projects-title").textContent = t("projectsPageTitle");
  $("projects-subtitle").textContent = t("projectsSubtitle");
  $("projects-new").textContent = t("addProject");
  $("projects-tour").textContent = t("takeTourProjects");
  const search = $<HTMLInputElement>("projects-search");
  search.placeholder = t("projectsSearch");
  search.setAttribute("aria-label", t("projectsSearch"));

  // A tag filter whose label was deleted everywhere must not
  // strand the list empty with no chip left to untap.
  if (
    projectTagFilter &&
    !collectTags(projectsOf(snap)).some((t) => t.key === projectTagFilter)
  ) {
    projectTagFilter = "";
  }
  const sig = JSON.stringify([
    uiLanguage(),
    projectQuery,
    projectTagFilter,
    projectStatusFilter,
    [...expandedDecisions].sort(),
    organizeBusy,
    snap.newChatTracking?.projectId ?? null,
    projectsOf(snap),
    // Radar kinds ride the signature: a fresh suggestion chip
    // appears/disappears without waiting for another change.
    snap.accounts.map((a) => [
      a.id,
      a.name,
      a.sleeping,
      agentStatusFor(snap, a)?.kind ?? null,
    ]),
  ]);
  // Never rebuild mid-drag: replacing the drop target node
  // kills the drag (same rule as the account list).
  if (sig === lastProjectsSig || dragPayload) return;
  lastProjectsSig = sig;

  const list = $("projects-list");
  list.innerHTML = "";
  const projects = projectsOf(snap);
  renderProjectFilters(snap);
  const q = projectQuery.trim().toLowerCase();
  const filtering =
    q.length > 0 || projectTagFilter !== "" || projectStatusFilter !== "";
  if (projects.length === 0) {
    const empty = document.createElement("div");
    empty.className = "proj-empty-page";
    empty.innerHTML = `
      <p class="proj-empty-title">${escapeHtml(t("projectsEmpty"))}</p>
      <button class="btn btn-primary" type="button">${escapeHtml(t("newProject"))}</button>`;
    empty.querySelector("button")?.addEventListener("click", createProjectModal);
    list.appendChild(empty);
    return;
  }
  const accountName = (id: string) =>
    snap.accounts.find((a) => a.id === id)?.name ?? "";
  let shown = 0;
  projects.forEach((project, index) => {
    const nameMatches = q.length > 0 && project.name.toLowerCase().includes(q);
    const decisionMatches =
      q.length > 0 &&
      (project.decisions ?? []).some((d) =>
        d.text.toLowerCase().includes(q),
      );
    const chats = project.chats.filter((chat) =>
      chatMatchesFilter(
        chat,
        accountName(chat.accountId),
        chatStatusLabel(normalizeChatStatus(chat.status)),
        {
          query: projectQuery,
          tagKey: projectTagFilter,
          status: projectStatusFilter,
        },
        nameMatches,
      ),
    );
    // A decision-text match keeps the project visible for a
    // plain search, but must not bypass an active tag/status
    // chat filter.
    const decisionKeepsVisible = decisionMatches &&
      projectTagFilter === "" && projectStatusFilter === "";
    if (filtering && chats.length === 0 && !decisionKeepsVisible) return;
    shown += 1;
    list.appendChild(
      buildProjectCard(project, index, projects.length, chats, filtering),
    );
  });
  if (shown === 0) {
    const empty = document.createElement("div");
    empty.className = "proj-empty-page";
    empty.innerHTML = `
      <p class="proj-empty-title">${escapeHtml(t("projectsNoMatch", { query: projectQuery.trim() }))}</p>
      <button class="btn btn-secondary" type="button">${escapeHtml(t("projectsClearSearch"))}</button>`;
    empty.querySelector("button")?.addEventListener("click", () => {
      projectQuery = "";
      projectTagFilter = "";
      projectStatusFilter = "";
      search.value = "";
      search.focus();
      if (snapshot) renderProjectsPage(snapshot);
    });
    list.appendChild(empty);
  }
}

// ------------------------------------------------- decision inbox
// Lists accounts waiting for approval. Tapping
// one opens that account; approvals are NEVER executed here.

let lastInboxSig = "";
function renderInbox() {
  const snap = snapshot;
  if (!snap) return;
  const pending = pendingCards(snap);
  const covered = new Set(pending.map((card) => card.accountId));
  const decisions = decisionAccounts(snap).filter(
    (d) => !covered.has(d.account.id),
  );
  const sig = JSON.stringify([
    uiLanguage(),
    pending.map((c) => [
      c.accountId, c.fingerprint, c.site, c.category, c.chat,
      c.summary, c.checkout,
    ]),
    decisions.map((d) => [d.account.id, d.account.name, d.info.kind, d.info.since]),
    snap.accounts.map((a) => [a.id, a.name]),
  ]);
  if (sig === lastInboxSig) return;
  lastInboxSig = sig;
  $("inbox-empty").classList.toggle(
    "hidden",
    pending.length + decisions.length > 0,
  );
  const list = $("inbox-list");
  list.innerHTML = "";
  // Auto-approve cards that were not clicked: auto-approve off
  // for that account, a gate closed, unrecognised, or a legacy
  // pending card. In approve-ALL mode recognised cards click
  // themselves and never land here.
  for (const card of pending) {
    const account = snap.accounts.find((a) => a.id === card.accountId);
    if (!account) continue;
    const item = document.createElement("div");
    item.className = "inbox-card";
    const meta = [
      card.site,
      card.category ? categoryLabel(card.category) : "",
      card.chat,
    ]
      .filter(Boolean)
      .join(" · ");
    item.innerHTML = `
      <div class="inbox-card-head">
        <span class="avatar" style="background:${avatarColor(account)}">${escapeHtml(account.name.trim().charAt(0).toUpperCase() || "A")}</span>
        <span class="account-main">
          <span class="account-name">${escapeHtml(t("pendingCardTitle", { name: account.name }))}</span>
          <span class="account-sub">${escapeHtml(meta)}</span>
        </span>
      </div>
      <p class="inbox-card-summary">${escapeHtml(card.summary)}</p>
      <p class="note inbox-card-note">${escapeHtml((card.checkout || card.destructive) ? t("pendingCardCheckout") : t("pendingCardUnknown"))}</p>
      <div class="inbox-card-actions"></div>`;
    const actions = item.querySelector(".inbox-card-actions") as HTMLElement;
    const addAction = (label: string, handler: () => void, primary = false) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = primary ? "btn btn-primary" : "btn btn-secondary";
      button.textContent = label;
      button.addEventListener("click", handler);
      actions.appendChild(button);
    };
    if (!card.checkout && !card.destructive) {
      if (card.site) {
        addAction(t("trustThisSite"), () =>
          void trustAutoApprove(card.accountId, "site", card.site, card.site),
        );
      }
      if (card.category) {
        addAction(t("trustThisCategory"), () =>
          void trustAutoApprove(
            card.accountId,
            "category",
            card.category as string,
            categoryLabel(card.category),
          ),
        );
      }
      if (card.chat) {
        addAction(t("trustThisChat"), () =>
          void trustAutoApprove(card.accountId, "chat", card.chat, card.chat),
        );
      }
    }
    addAction(
      t("openAccount"),
      () => {
        closeInbox();
        jumpToAccount(account.id);
      },
      true,
    );
    list.appendChild(item);
  }
  for (const { account, info } of decisions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "inbox-item";
    const initial = escapeHtml(account.name.trim().charAt(0).toUpperCase() || "A");
    button.innerHTML = `
      <span class="radar-dot radar-${info.kind}" aria-hidden="true"></span>
      <span class="avatar" style="background:${avatarColor(account)}">${initial}</span>
      <span class="account-main">
        <span class="account-name">${escapeHtml(account.name)}</span>
        <span class="account-sub">${escapeHtml(agentStatusLabel(info.kind))}</span>
      </span>
      <span class="inbox-chevron" aria-hidden="true">›</span>`;
    button.addEventListener("click", () => {
      closeInbox();
      jumpToAccount(account.id);
    });
    list.appendChild(button);
  }
}

function openInbox() {
  inboxOpen = true;
  inboxReturnFocus = document.activeElement as HTMLElement | null;
  lastInboxSig = "";
  renderInbox();
  $("decision-inbox").classList.remove("hidden");
  syncNativeViewsHidden();
  syncOverlayInert();
  $("inbox-close").focus();
}

function closeInbox() {
  if (!inboxOpen) return;
  inboxOpen = false;
  $("decision-inbox").classList.add("hidden");
  syncNativeViewsHidden();
  syncOverlayInert();
  if (inboxReturnFocus?.isConnected) inboxReturnFocus.focus();
  inboxReturnFocus = null;
}

// ------------------------------------------------- account sheet
// Full-screen detail/menu for one account (not a partial drawer):
// every action stays reachable at narrow widths and large text.

let lastSheetSig = "";
function showAccountSheet(account: Account, anchor: HTMLElement) {
  sheetAccountId = account.id;
  sheetReturnFocus = anchor;
  lastSheetSig = "";
  renderAccountSheet();
  $("account-sheet").classList.remove("hidden");
  syncNativeViewsHidden();
  syncOverlayInert();
  $("sheet-close").focus();
}

function closeAccountSheet() {
  if (sheetAccountId === null) return;
  sheetAccountId = null;
  $("account-sheet").classList.add("hidden");
  syncNativeViewsHidden();
  syncOverlayInert();
  if (sheetReturnFocus?.isConnected) sheetReturnFocus.focus();
  sheetReturnFocus = null;
}

function approveLogHtml(entries: AutoApproveLogEntry[]): string {
  if (!entries.length) {
    return `<p class="note sheet-approve-note">${escapeHtml(t("autoApproveLogEmpty"))}</p>`;
  }
  // Newest first, latest 20 in the sheet; the stored log is capped.
  return [...entries]
    .reverse()
    .slice(0, 20)
    .map((entry) => {
      const time = new Date(entry.ts * 1000).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      const matched =
        entry.matchedBy === "all"
          ? t("matchedAll")
          : entry.matchedBy === "smart"
            ? t("matchedSmart")
            : entry.matchedBy === "site"
              ? t("matchedSite", { value: entry.site })
              : entry.matchedBy === "category"
                ? t("matchedCategory", { value: categoryLabel(entry.category) })
                : t("matchedChat");
      const line = t("autoApproveLogLine", {
        time,
        matched,
        summary: entry.summary,
      });
      return `<p class="sheet-log-line">${escapeHtml(line)}</p>`;
    })
    .join("");
}

function renderAccountSheet() {
  const snap = snapshot;
  if (!snap || sheetAccountId === null) return;
  const account = snap.accounts.find((a) => a.id === sheetAccountId);
  if (!account) {
    closeAccountSheet();
    return;
  }
  const info = agentStatusFor(snap, account);
  const pinned = isPinned(account);
  const approve = autoApproveOf(account);
  const approveLog = (snap.autoApproveLog ?? []).filter(
    (entry) => entry.accountId === account.id,
  );
  const sig = JSON.stringify([
    uiLanguage(), account.id, account.name, account.sleeping,
    account.folderId ?? "", foldersOf(snap).map((f) => [f.id, f.name]),
    account.sessionStatus, account.lastActiveAt, account.email,
    pinned, info?.kind ?? "",
    approve.enabled, approve.warned, approve.approveAll,
    approveLog.length,
    approveLog.length ? approveLog[approveLog.length - 1].ts : 0,
    account.videoSummary ?? null,
  ]);
  if (sig === lastSheetSig) return;
  lastSheetSig = sig;
  $("sheet-title").textContent = account.name;
  const initial = escapeHtml(account.name.trim().charAt(0).toUpperCase() || "A");
  const lastActive = account.lastActiveAt
    ? new Date(account.lastActiveAt * 1000).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : t("neverActive");
  const detailRow = (label: string, value: string) =>
    `<div class="sheet-row"><span class="sheet-row-label">${escapeHtml(label)}</span><span class="sheet-row-value">${escapeHtml(value)}</span></div>`;
  const actionRow = (action: string, label: string, cls = "") =>
    `<button type="button" class="sheet-action ${cls}" data-sheet="${action}">${escapeHtml(label)}</button>`;
  $("sheet-body").innerHTML = `
    <div class="sheet-hero">
      <span class="avatar avatar-large" style="background:${avatarColor(account)}">${initial}</span>
      <div class="sheet-hero-main">
        <strong>${escapeHtml(account.name)}</strong>
        <span class="account-sub">${escapeHtml(info ? agentStatusLabel(info.kind) : sessionLabel(account))}</span>
      </div>
      ${info ? `<span class="radar-dot radar-${info.kind}" title="${escapeHtml(agentStatusLabel(info.kind))}" aria-hidden="true"></span>` : ""}
    </div>
    <div class="sheet-group">
      ${detailRow(t("statusLabel"), sessionLabel(account))}
      ${info ? detailRow(t("agentStatusLabel"), agentStatusLabel(info.kind)) : ""}
      ${detailRow(t("lastActiveLabel"), lastActive)}
      ${detailRow(t("accountEmail"), account.email ?? "—")}
      ${detailRow(t("pinnedLabel"), pinned ? t("filterPinned") : "—")}
      ${detailRow(t("folderLabel"), folderNameOf(snap, account) ?? t("noFolder"))}
      ${detailRow(t("videoLedgerButton"), videoRowLine(account).text)}
    </div>
    <div class="sheet-group">
      ${actionRow("open", t("openAccount"), "sheet-action-primary")}
      ${actionRow("pin", pinned ? t("unpinAccount") : t("pinAccount"))}
      ${actionRow("sleep", account.sleeping ? t("wakeAccount") : t("sleepAccount"))}
      ${actionRow("move-folder", t("moveToFolder"))}
      ${actionRow("video", t("videoLedgerButton"))}
    </div>
    <div class="sheet-group">
      ${detailRow(t("autoApprove"), !approve.enabled ? t("autoApproveOff") : approve.approveAll === false ? t("autoApproveOnLegacy") : t("autoApproveOn"))}
      <p class="note sheet-approve-note">${escapeHtml(t(approve.enabled && approve.approveAll === false ? "autoApproveNoteLegacy" : "autoApproveNote"))}</p>
      ${actionRow("auto-approve", approve.enabled ? t("autoApproveTurnOff") : t("autoApproveTurnOn"), "sheet-action-primary")}
    </div>
    <div class="sheet-group">
      ${detailRow(t("autoApproveLog"), String(approveLog.length))}
      ${approveLogHtml(approveLog)}
      ${approveLog.length ? actionRow("auto-approve-log-clear", t("autoApproveLogClear")) : ""}
    </div>
    <div class="sheet-group">
      ${actionRow("email", t("accountEmail"))}
      ${actionRow("cookie", t("cookieButton"))}
      ${actionRow("rename", t("rename"))}
      ${actionRow("clear", t("clearProfileData"))}
      ${actionRow("delete", t("delete"), "sheet-action-danger")}
    </div>`;
  const fresh = () =>
    snapshot?.accounts.find((a) => a.id === sheetAccountId) ?? account;
  const on = (action: string, handler: () => void) => {
    $("sheet-body")
      .querySelector(`[data-sheet="${action}"]`)
      ?.addEventListener("click", handler);
  };
  on("open", () => {
    const target = fresh();
    closeAccountSheet();
    void switchToAccount(target);
  });
  on("pin", () => void setPinned(fresh(), !isPinned(fresh())));
  on("move-folder", () => {
    const target = fresh();
    closeAccountSheet();
    moveAccountMenu(target);
  });
  on("sleep", () => void toggleAccountSleeping(fresh()));
  on("video", () => showVideoLedger(fresh()));
  on("auto-approve", () => {
    const target = fresh();
    void setAutoApprove(target, !autoApproveOf(target).enabled);
  });
  on("auto-approve-log-clear", () => {
    closeAccountSheet();
    showModal({
      title: t("autoApproveLogClearTitle"),
      bodyHtml: `<p>${escapeHtml(t("autoApproveLogClearBody"))}</p>`,
      okLabel: t("autoApproveLogClear"),
      onOk: async () => {
        await invoke("clear_auto_approve_log", { accountId: account.id });
        toast(t("autoApproveLogCleared"));
      },
    });
  });
  on("email", () => {
    const target = fresh();
    closeAccountSheet();
    showEmailModal(target);
  });
  on("cookie", () => {
    const target = fresh();
    closeAccountSheet();
    showCookieModal(target);
  });
  on("rename", () => {
    const target = fresh();
    closeAccountSheet();
    showModal({
      title: t("renameAccount"),
      input: { value: target.name, placeholder: t("accountName") },
      okLabel: t("save"),
      onOk: async (value) => {
        if (!value.trim()) throw t("nameRequired");
        await invoke("rename_account", {
          accountId: target.id,
          name: value.trim(),
        });
      },
    });
  });
  on("clear", () => {
    const target = fresh();
    closeAccountSheet();
    showModal({
      title: t("clearDataTitle"),
      bodyHtml: `<p>${t("clearDataBody", { name: escapeHtml(target.name) })}</p>`,
      okLabel: t("clearProfileData"),
      onOk: async () => {
        await invoke("clear_account_data", { accountId: target.id });
        toast(t("clearDataDone"));
      },
    });
  });
  on("delete", () => {
    const target = fresh();
    closeAccountSheet();
    showModal({
      title: t("deleteAccountTitle"),
      bodyHtml: `<p>${t("deleteAccountBody", { name: escapeHtml(target.name) })}</p>`,
      okLabel: t("delete"),
      onOk: async () => {
        await invoke("delete_account", { accountId: target.id });
      },
    });
  });
}

function wireAccountHub() {
  $<HTMLInputElement>("account-search").addEventListener("input", (event) => {
    accountQuery = (event.target as HTMLInputElement).value;
    $("account-viewport").scrollTop = 0;
    if (snapshot) renderAccountHub(snapshot);
  });
  document
    .querySelectorAll<HTMLButtonElement>(".filter-seg")
    .forEach((button) => {
      button.addEventListener("click", () => {
        accountFilter = button.dataset.filter as AccountFilter;
        $("account-viewport").scrollTop = 0;
        if (snapshot) renderAccountHub(snapshot);
      });
    });
  $<HTMLSelectElement>("account-sort").addEventListener("change", (event) => {
    accountSort = (event.target as HTMLSelectElement).value as AccountSort;
    storageSet("muse-deck.accountSort", accountSort);
    $("account-viewport").scrollTop = 0;
    if (snapshot) renderAccountHub(snapshot);
  });
  $("add-folder").addEventListener("click", createFolderModal);
  $("bulk-sleep").addEventListener("click", () => void bulkSetSleeping(true));
  $("bulk-wake").addEventListener("click", () => void bulkSetSleeping(false));
  $("sleep-idle").addEventListener("click", () => void sleepIdleAccounts());
  $("sleep-all").addEventListener("click", () => void sleepAllAccounts());

  // Virtual window follows the viewport scroll (rAF-throttled).
  let scrollQueued = false;
  $("account-viewport").addEventListener(
    "scroll",
    () => {
      if (scrollQueued) return;
      scrollQueued = true;
      requestAnimationFrame(() => {
        scrollQueued = false;
        renderAccountWindow();
      });
    },
    { passive: true },
  );
  new ResizeObserver(() => renderAccountWindow()).observe(
    $("account-viewport"),
  );
  window.addEventListener("resize", () => renderAccountWindow());

  $("decision-bell").addEventListener("click", openInbox);
  $("inbox-close").addEventListener("click", closeInbox);
  $("sheet-close").addEventListener("click", closeAccountSheet);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || modalOpen || appLocked) return;
    if (sheetAccountId !== null) closeAccountSheet();
    else if (inboxOpen) closeInbox();
  });
}

function showCookieModal(account: Account) {
  showModal({
    title: t("cookieTitle", { name: account.name }),
    wide: true,
    bodyHtml: `
      <p class="modal-error">${t("cookieWarning")}</p>
      <p>${account.hasStoredCookie ? t("cookieStored") : t("cookieNone")}</p>
      <label class="field-label" for="cookie-paste">${t("cookiePasteLabel")}</label>
      <textarea id="cookie-paste" rows="4" spellcheck="false" autocomplete="off"
        placeholder="session=…; …"></textarea>
      ${account.hasStoredCookie ? `<div class="row-gap">
        <button id="cookie-apply-stored" class="btn btn-secondary" type="button">${t("cookieApplyStored")}</button>
        <button id="cookie-remove" class="btn btn-danger" type="button">${t("cookieRemove")}</button>
      </div>` : ""}
      <p class="modal-error">${t("cookieSessionWarning")}</p>
      <div class="row-gap">
        <button id="cookie-export-session" class="btn btn-secondary" type="button">${t("cookieExportSession")}</button>
        <button id="cookie-import-session" class="btn btn-secondary" type="button">${t("cookieImportSession")}</button>
      </div>`,
    okLabel: t("cookieImportApply"),
    onOk: async () => {
      const paste = $<HTMLTextAreaElement>("cookie-paste").value;
      if (!paste.trim()) throw t("cookiePasteRequired");
      await invoke("import_cookie", { accountId: account.id, paste });
      toast(t("cookieApplied"));
    },
  });
  document.getElementById("cookie-export-session")?.addEventListener("click", () => {
    showModal({
      title: t("cookieExportSessionTitle", { name: account.name }),
      wide: true,
      bodyHtml: `
        <p class="modal-error">${t("cookieSessionWarning")}</p>
        <p>${t("cookieExportSessionBody")}</p>
        <label class="field-label" for="session-password">${t("cookieSessionPassword")}</label>
        <input id="session-password" type="password" autocomplete="new-password" />
        <label class="field-label" for="session-password-confirm">${t("cookieSessionPasswordConfirm")}</label>
        <input id="session-password-confirm" type="password" autocomplete="new-password" />`,
      okLabel: t("chooseFileExport"),
      onOk: async () => {
        const passwordEl = $<HTMLInputElement>("session-password");
        const confirmEl = $<HTMLInputElement>("session-password-confirm");
        try {
          if ([...passwordEl.value].length < 12) throw t("cookieSessionPasswordShort");
          if ([...passwordEl.value].length > 1024) throw t("cookieSessionPasswordLong");
          if (passwordEl.value !== confirmEl.value) {
            throw t("cookieSessionPasswordMismatch");
          }
          // Only the password crosses to Rust; cookie values are
          // read, encrypted and written natively, never here.
          const written = await invoke<boolean>("export_session_file", {
            accountId: account.id,
            password: passwordEl.value,
            lang: uiLanguage(),
          });
          if (!written) return false; // save dialog cancelled: nothing written
          toast(t("cookieSessionExported"));
        } finally {
          passwordEl.value = "";
          confirmEl.value = "";
        }
      },
    });
  });
  document.getElementById("cookie-import-session")?.addEventListener("click", () => {
    showModal({
      title: t("cookieImportSessionTitle", { name: account.name }),
      wide: true,
      bodyHtml: `
        <p class="modal-error">${t("cookieSessionWarning")}</p>
        <p>${t("cookieImportSessionBody")}</p>
        <label class="field-label" for="session-password">${t("cookieSessionPassword")}</label>
        <input id="session-password" type="password" autocomplete="current-password" />`,
      okLabel: t("chooseFileImport"),
      onOk: async () => {
        const passwordEl = $<HTMLInputElement>("session-password");
        try {
          if ([...passwordEl.value].length < 12) throw t("cookieSessionPasswordShort");
          if ([...passwordEl.value].length > 1024) throw t("cookieSessionPasswordLong");
          // Phase one only picks + decrypts natively and parks the
          // cookies there; all that crosses back is the source
          // account name + cookie count for the confirmation.
          const preview = await invoke<{
            token: string;
            accountName: string;
            cookieCount: number;
          } | null>("preview_session_import", {
            accountId: account.id,
            password: passwordEl.value,
            lang: uiLanguage(),
          });
          if (!preview) return false; // file picker cancelled: nothing changed
          showModal({
            title: t("cookieSessionConfirmTitle"),
            wide: true,
            bodyHtml: `
              <p class="modal-error">${t("cookieSessionWarning")}</p>
              <p>${t("cookieSessionConfirmBody", {
                source: escapeHtml(preview.accountName),
                count: preview.cookieCount,
                target: escapeHtml(account.name),
              })}</p>`,
            okLabel: t("cookieSessionConfirmApply"),
            onOk: async () => {
              try {
                await invoke<boolean>("apply_session_import", {
                  accountId: account.id,
                  token: preview.token,
                  lang: uiLanguage(),
                });
              } catch (error) {
                // The token is one-time and already consumed:
                // say the import starts over instead of leaving a
                // dead Import button to discover it.
                throw t("cookieSessionApplyRetry", {
                  error: plainErrorText(error),
                });
              }
              toast(t("cookieSessionImported"));
            },
            onCancel: async () => {
              // Drop the parked cookies natively; nothing applied.
              await invoke("cancel_session_import", {
                token: preview.token,
              }).catch(() => {});
            },
          });
        } finally {
          passwordEl.value = "";
        }
      },
    });
  });
  document.getElementById("cookie-apply-stored")?.addEventListener("click", async () => {
    try {
      await invoke("apply_stored_cookie", { accountId: account.id });
      toast(t("cookieApplied"));
      $("modal-cancel").click();
    } catch (error) {
      fail(error);
    }
  });
  document.getElementById("cookie-remove")?.addEventListener("click", async () => {
    try {
      await invoke("remove_stored_cookie", { accountId: account.id });
      toast(t("cookieRemoved"));
      $("modal-cancel").click();
    } catch (error) {
      fail(error);
    }
  });
}

function showTidyModal() {
  const snap = snapshot;
  if (!snap) return;
  const emailCounts = new Map<string, number>();
  const nameCounts = new Map<string, number>();
  for (const account of snap.accounts) {
    if (account.email) {
      const key = account.email.toLowerCase();
      emailCounts.set(key, (emailCounts.get(key) ?? 0) + 1);
    }
    const name = account.name.trim().toLowerCase();
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  const rows = snap.accounts.map((account) => {
    const duplicate =
      (account.email && (emailCounts.get(account.email.toLowerCase()) ?? 0) > 1) ||
      (nameCounts.get(account.name.trim().toLowerCase()) ?? 0) > 1;
    const stale =
      !account.lastUrl || /\/(login|signin|sign-in|auth)(\/|\?|#|$)/i.test(account.lastUrl);
    return { account, duplicate, stale };
  });
  const flagged = rows.filter((row) => row.duplicate || row.stale);
  const body =
    flagged.length === 0
      ? `<p>${t("tidyAllGood")}</p>`
      : flagged
          .map(
            ({ account, duplicate, stale }) => `
        <div class="tidy-item" data-account="${escapeHtml(account.id)}">
          <strong>${escapeHtml(account.name)}</strong>
          ${account.email ? `<span class="alt-meta">${escapeHtml(account.email)}</span>` : ""}
          ${duplicate ? `<span class="badge badge-no">${t("duplicateBadge")}</span>` : ""}
          ${stale ? `<span class="badge badge-no">${account.lastUrl ? t("mayNeedSignIn") : t("neverOpened")}</span>` : ""}
          <div class="row-gap">
            <button class="btn btn-secondary" data-tidy="clear">${t("clearProfileData")}</button>
            <button class="btn btn-danger" data-tidy="delete">${t("delete")}</button>
          </div>
        </div>`,
          )
          .join("");
  showModal({
    title: t("tidyTitle"),
    wide: true,
    bodyHtml: `<p>${t("tidyNote")}</p>${body}`,
    okLabel: t("tourDone"),
    cancelLabel: null,
  });
  document.querySelectorAll<HTMLElement>(".tidy-item").forEach((item) => {
    const account = snap.accounts.find((a) => a.id === item.dataset.account);
    if (!account) return;
    item.querySelector('[data-tidy="clear"]')?.addEventListener("click", () => {
      showModal({
        title: t("clearDataTitle"),
        bodyHtml: `<p>${t("clearDataBody", { name: escapeHtml(account.name) })}</p>`,
        okLabel: t("clearProfileData"),
        onOk: async () => {
          await invoke("clear_account_data", { accountId: account.id });
          toast(t("clearDataDone"));
        },
      });
    });
    item.querySelector('[data-tidy="delete"]')?.addEventListener("click", () => {
      showModal({
        title: t("deleteAccountTitle"),
        bodyHtml: `<p>${t("deleteAccountBody", { name: escapeHtml(account.name) })}</p>`,
        okLabel: t("delete"),
        onOk: async () => {
          await invoke("delete_account", { accountId: account.id });
        },
      });
    });
  });
}

function wireEvents() {
  document
    .querySelector<HTMLLabelElement>('label[for="no-vpn-switch"]')
    ?.addEventListener("click", () => $("no-vpn-switch").click());
  $<HTMLButtonElement>("no-vpn-switch").addEventListener("click", () => {
    if (!snapshot || snapshot.locked || noVpnBusy || modalOpen) return;
    const turningOn = snapshot.route.kind !== "direct";
    // One physical double-click (or label + button both firing)
    // in the same direction is one toggle. An intentional
    // opposite flip a moment later — including escaping a
    // connecting restored route — is never debounced away.
    if (
      lastNoVpnAction &&
      lastNoVpnAction.enabled === turningOn &&
      Date.now() - lastNoVpnAction.at < 400
    ) {
      return;
    }
    if (!turningOn) {
      // Turning off restores the previous route (or connects
      // the selected VPN profile); no warning needed for
      // returning to the safer state.
      lastNoVpnAction = { enabled: false, at: Date.now() };
      void setNoVpnMode(false);
      return;
    }
    // Turning on exposes the real IP: honest warning first, and
    // Cancel (the modal's safe default focus) changes nothing —
    // the switch was never flipped optimistically.
    showModal({
      title: t("noVpnConfirmTitle"),
      bodyHtml: `<p>${t("noVpnConfirmBody")}</p>`,
      okLabel: t("noVpnConfirmOk"),
      onOk: async () => {
        lastNoVpnAction = { enabled: true, at: Date.now() };
        await setNoVpnMode(true);
      },
    });
  });
  document
    .querySelector<HTMLLabelElement>('label[for="vpn-switch"]')
    ?.addEventListener("click", () => $("vpn-switch").click());
  $<HTMLButtonElement>("vpn-switch").addEventListener("click", async () => {
    if (!snapshot) return;
    if (snapshot.route.kind === "vpn" && snapshot.phase !== "failed") {
      await setRoute({ kind: "direct" });
    } else {
      if (snapshot.profiles.length === 0) {
        showImportFlow();
        return;
      }
      const selected = snapshot.profiles.find((p) => p.id === snapshot?.selectedProfileId);
      if (selected?.needsReimport) {
        showImportFlow(selected);
        return;
      }
      await setRoute({ kind: "vpn" });
    }
  });

  $<HTMLSelectElement>("profile-select").addEventListener("change", async (event) => {
    const profileId = (event.target as HTMLSelectElement).value;
    if (!profileId) return;
    try {
      // Backend reconnects through the new profile when the route
      // is VPN; a second set_route here raced that reconnect and
      // restarted the tunnel twice.
      await invoke("select_profile", { profileId });
    } catch (error) {
      fail(error);
    }
  });

  $("version-note").addEventListener("click", showDiagnostics);
  $("import-profile").addEventListener("click", () => showImportFlow());
  $("profile-help").addEventListener("click", () => showImportFlow());
  $("route-retry").addEventListener("click", async () => {
    try {
      await invoke("retry_route");
    } catch (error) {
      fail(error);
    }
  });
  $("route-direct").addEventListener("click", () => setRoute({ kind: "direct" }));
  $("route-reimport").addEventListener("click", () => {
    const selected = snapshot?.profiles.find((p) => p.id === snapshot?.selectedProfileId);
    if (selected) showImportFlow(selected);
  });

  $("manual-type-socks5").addEventListener("click", () => {
    manualType = "socks5";
    updateManualSegments();
  });
  $("manual-type-http").addEventListener("click", () => {
    manualType = "http";
    updateManualSegments();
  });
  $("manual-apply").addEventListener("click", async () => {
    const host = $<HTMLInputElement>("manual-host").value.trim();
    const port = Number($<HTMLInputElement>("manual-port").value);
    const username = $<HTMLInputElement>("manual-user").value.trim();
    const password = $<HTMLInputElement>("manual-pass").value;
    // Mirror the backend host rules here, before the password is
    // saved: an invalid host used to overwrite the saved password
    // and only then fail validation in set_route.
    if (
      !host ||
      host.length > 253 ||
      !/^[A-Za-z0-9._:\[\]-]+$/.test(host) ||
      new TextEncoder().encode(username).length > 255 ||
      (manualType === "socks5" && new TextEncoder().encode(password).length > 255) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      toast(t("validProxy"));
      return;
    }
    try {
      if (password) {
        // The backend verifies this proxy with the typed
        // password before overwriting the saved one (bound to
        // this exact proxy setting), so a failed apply cannot
        // destroy the previously saved password.
        render(
          await invoke<Snapshot>("apply_manual_proxy", {
            password,
            proxyType: manualType,
            host,
            port,
            username,
          }),
        );
        $<HTMLInputElement>("manual-pass").value = "";
      } else {
        await setRoute({ kind: "manual", proxyType: manualType, host, port, username });
      }
    } catch (error) {
      fail(error);
    }
  });

  $("manual-pass-delete").addEventListener("click", async () => {
    if (!window.confirm(t("manualPasswordDeleteConfirm"))) return;
    try {
      // Empty password = delete the saved one (backend contract).
      render(await invoke<Snapshot>("set_manual_password", { password: "" }));
      $<HTMLInputElement>("manual-pass").value = "";
      toast(t("manualPasswordDeleted"));
    } catch (error) {
      fail(error);
    }
  });

  // Optional alternative routes.
  busyClick("alt-add", async () => {
    const link = $<HTMLTextAreaElement>("alt-link").value.trim();
    const name = $<HTMLInputElement>("alt-name").value.trim();
    if (!link) {
      toast(t("fillRequired"));
      return;
    }
    try {
      await invoke("import_alt_link", { name, link });
      $<HTMLTextAreaElement>("alt-link").value = "";
      $<HTMLInputElement>("alt-name").value = "";
      toast(t("linkAdded"));
    } catch (error) {
      fail(error);
    }
  });
  $("ssh-auth-password").addEventListener("click", () => {
    sshAuthMethod = "password";
    updateSshAuthSegments();
  });
  $("ssh-auth-key").addEventListener("click", () => {
    sshAuthMethod = "key";
    updateSshAuthSegments();
  });
  $("ssh-key-pick").addEventListener("click", async () => {
    try {
      const path = await invoke<string | null>("pick_ssh_key_file");
      if (path) {
        sshKeyPath = path;
        $("ssh-key-state").textContent = t("sshKeyChosen");
      }
    } catch (error) {
      fail(error);
    }
  });
  busyClick("ssh-add", async () => {
    const name = $<HTMLInputElement>("ssh-name").value.trim();
    const host = $<HTMLInputElement>("ssh-host").value.trim();
    const portText = $<HTMLInputElement>("ssh-port").value.trim();
    const port = portText === "" ? 22 : Number(portText);
    const username = $<HTMLInputElement>("ssh-user").value.trim();
    if (!host || !username || !Number.isInteger(port) || port < 1 || port > 65535) {
      toast(t("fillRequired"));
      return;
    }
    try {
      await invoke("save_ssh_profile", {
        input: {
          name,
          host,
          port,
          username,
        password:
          sshAuthMethod === "password"
            ? $<HTMLInputElement>("ssh-pass").value
            : null,
        keyPath: sshAuthMethod === "key" ? sshKeyPath : null,
          keyPassphrase:
            sshAuthMethod === "key"
              ? $<HTMLInputElement>("ssh-key-pass").value || null
              : null,
        },
      });
      $<HTMLInputElement>("ssh-pass").value = "";
      $<HTMLInputElement>("ssh-key-pass").value = "";
      // Clear the whole form like the link form does: leaving it
      // filled made a second click create a duplicate profile.
      $<HTMLInputElement>("ssh-name").value = "";
      $<HTMLInputElement>("ssh-host").value = "";
      $<HTMLInputElement>("ssh-port").value = "";
      $<HTMLInputElement>("ssh-user").value = "";
      sshKeyPath = null;
      $("ssh-key-state").textContent = "";
      toast(t("sshAdded"));
    } catch (error) {
      fail(error);
    }
  });
  updateSshAuthSegments();

  $("tidy-accounts").addEventListener("click", showTidyModal);

  $("add-account").addEventListener("click", () => {
    // Smallest unused "Account N": length+1 reissued numbers after a
    // deletion, creating the duplicates Tidy up then flags.
    const taken = new Set(
      (snapshot?.accounts ?? []).map((a) => a.name.trim().toLowerCase()),
    );
    let count = 1;
    while (
      taken.has(t("accountN", { n: count }).toLowerCase()) ||
      taken.has(`account ${count}`)
    ) {
      count += 1;
    }
    showModal({
      title: t("addAccountTitle"),
      bodyHtml: `<p>${t("addAccountBody")}</p>`,
      input: { value: t("accountN", { n: count }), placeholder: t("accountName") },
      okLabel: t("add"),
      onOk: async (value) => {
        if (!value.trim()) throw t("nameRequired");
        await invoke("add_account", { name: value.trim() });
      },
    });
  });

  document.querySelectorAll<HTMLButtonElement>(".theme-seg").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await invoke("set_theme", { theme: button.dataset.theme ?? "auto" });
      } catch (error) {
        fail(error);
      }
    });
  });

  for (const [id, action] of [
    ["nav-back", "back"],
    ["nav-forward", "forward"],
    ["nav-reload", "reload"],
    ["nav-home", "home"],
  ] as const) {
    $(id).addEventListener("click", async () => {
      try {
        await invoke("nav_action", { action });
      } catch (error) {
        fail(error);
      }
    });
  }

  busyClick("ip-chip", async () => {
    // While connecting/failed the probe cannot run (fail-closed);
    // saying "checking…" and doing nothing was a dead button.
    if (snapshot && snapshot.phase !== "off" && snapshot.phase !== "connected") {
      toast(t("blockedUntilVerified"));
      return;
    }
    try {
      await invoke("check_ip");
      toast(t("checkingIp"));
    } catch (error) {
      fail(error);
    }
  });

  // Privacy isolation controls.
  const tzCustom = $<HTMLSelectElement>("iso-tz-custom");
  for (const tz of TIMEZONES) {
    const option = document.createElement("option");
    option.value = tz;
    option.textContent = tz.replaceAll("_", " ");
    tzCustom.appendChild(option);
  }
  const langCustom = $<HTMLSelectElement>("iso-lang-custom");
  for (const lang of LANGUAGES) {
    const option = document.createElement("option");
    option.value = lang;
    option.textContent = lang;
    langCustom.appendChild(option);
  }
  // Settings applies are serialized and read the DOM when they run,
  // so rapid changes cannot persist an older value over a newer one.
  let settingsQueue: Promise<void> = Promise.resolve();
  const serializeSettings = (fn: () => Promise<void>) => {
    settingsQueue = settingsQueue.then(fn, fn);
    return settingsQueue;
  };
  const applyIsolation = () => serializeSettings(async () => {
    if (!snapshot) return;
    const settings: IsolationSettings = {
      timezoneMode: $<HTMLSelectElement>("iso-tz-mode").value,
      customTimezone: tzCustom.value,
      languageMode: $<HTMLSelectElement>("iso-lang-mode").value,
      customLanguage: langCustom.value,
      geolocation: $<HTMLSelectElement>("iso-geo").value,
      blockVoiceCall: $<HTMLInputElement>("iso-voice-block").checked,
    };
    // Show/hide custom pickers immediately, before the round-trip.
    tzCustom.classList.toggle("hidden", settings.timezoneMode !== "custom");
    langCustom.classList.toggle("hidden", settings.languageMode !== "custom");
    try {
      await invoke("set_isolation", { settings });
      toast(t("isolationUpdated"));
    } catch (error) {
      fail(error);
      // Revert the controls to the saved truth; without this the
      // custom picker stayed hidden under a "Custom" select.
      if (snapshot) render(snapshot, true);
    }
  });
  for (const id of ["iso-tz-mode", "iso-tz-custom", "iso-lang-mode", "iso-lang-custom", "iso-geo", "iso-voice-block"]) {
    $(id).addEventListener("change", applyIsolation);
  }

  // Page zoom: helps the Muse composer fit in narrow windows.
  // Track the in-flight target: rapid clicks used to read the stale
  // snapshot zoom, so a double-click zoomed only one step.
  let zoomTarget: number | null = null;
  const applyZoom = async (zoom: number) => {
    const target = Math.min(1.5, Math.max(0.5, Math.round(zoom * 10) / 10));
    zoomTarget = target;
    $("zoom-reset").textContent = `${Math.round(target * 100)}%`;
    try {
      await invoke("set_zoom", { zoom: target });
    } catch (error) {
      zoomTarget = null;
      if (snapshot) render(snapshot, true);
      fail(error);
    }
  };
  const zoomBy = (delta: number) =>
    applyZoom((zoomTarget ?? snapshot?.zoom ?? 1) + delta);
  $("zoom-in").addEventListener("click", () => void zoomBy(0.1));
  $("zoom-out").addEventListener("click", () => void zoomBy(-0.1));
  $("zoom-reset").addEventListener("click", () => void applyZoom(1));

  // Keyboard navigation in the shell. Keys typed into the account
  // page are handled by the account init script (Ctrl+R / F5 /
  // Alt+arrows); the shell never receives those.
  document.addEventListener("keydown", async (event) => {
    const mod = event.ctrlKey || event.metaKey;
    const target = event.target as HTMLElement;
    const typing = ["INPUT", "TEXTAREA"].includes(target.tagName);
    // No shell shortcuts behind modal/tour/picker/lock: Ctrl+1 used
    // to switch accounts while the app was locked.
    if (overlayBlockingShortcuts()) return;
    // Account switching from the shell (inside the account page the
    // init script signals the same switch; see isolation.rs).
    if (mod && /^[1-9]$/.test(event.key) && snapshot) {
      const account = snapshot.accounts[Number(event.key) - 1];
      if (account) {
        event.preventDefault();
        try { await invoke("switch_account", { accountId: account.id }); } catch (error) { fail(error); }
      }
      return;
    }
    if (event.ctrlKey && event.key === "Tab" && snapshot && snapshot.accounts.length > 1) {
      event.preventDefault();
      const accounts = snapshot.accounts;
      const current = Math.max(0, accounts.findIndex((a) => a.id === snapshot?.activeAccountId));
      const index = event.shiftKey
        ? (current + accounts.length - 1) % accounts.length
        : (current + 1) % accounts.length;
      try { await invoke("switch_account", { accountId: accounts[index].id }); } catch (error) { fail(error); }
      return;
    }
    if ((mod && (event.key === "r" || event.key === "R")) || event.key === "F5") {
      event.preventDefault();
      try { await invoke("nav_action", { action: "reload" }); } catch (error) { fail(error); }
    } else if (event.altKey && !typing && event.key === "ArrowLeft") {
      event.preventDefault();
      try { await invoke("nav_action", { action: "back" }); } catch (error) { fail(error); }
    } else if (event.altKey && !typing && event.key === "ArrowRight") {
      event.preventDefault();
      try { await invoke("nav_action", { action: "forward" }); } catch (error) { fail(error); }
    } else if (mod && (event.key === "+" || event.key === "=")) {
      event.preventDefault();
      void zoomBy(0.1);
    } else if (mod && event.key === "-") {
      event.preventDefault();
      void zoomBy(-0.1);
    } else if (mod && event.key === "0") {
      event.preventDefault();
      void applyZoom(1);
    }
  });

  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", () => {
      if (snapshot) applyTheme(snapshot.theme);
    });


  // App settings, backup, lock, leak test, updates.
  const applyAppSettings = () => serializeSettings(async () => {
    try {
      await invoke("set_app_settings", {
        checkUpdates: $<HTMLInputElement>("set-check-updates").checked,
        closeToTray: $<HTMLInputElement>("set-close-tray").checked,
        hotkey: $<HTMLSelectElement>("set-hotkey").value,
        autoLockMinutes: Number($<HTMLSelectElement>("set-auto-lock").value),
      });
    } catch (error) {
      fail(error);
      if (snapshot) render(snapshot, true);
    }
  });
  for (const id of ["set-check-updates", "set-close-tray", "set-hotkey", "set-auto-lock"]) {
    $(id).addEventListener("change", applyAppSettings);
  }

  busyClick("download-dir-pick", async () => {
    try {
      const path = await invoke<string | null>("pick_download_dir");
      if (path) await invoke("set_download_dir", { path });
    } catch (error) {
      fail(error);
    }
  });
  busyClick("download-dir-default", async () => {
    try {
      await invoke("set_download_dir", { path: null });
    } catch (error) {
      fail(error);
    }
  });
  const applyNotificationSettings = () => serializeSettings(async () => {
    try {
      await invoke("set_notification_settings", {
        enabled: $<HTMLInputElement>("set-notifications").checked,
        sound: $<HTMLInputElement>("set-notification-sound").checked,
      });
    } catch (error) {
      fail(error);
      if (snapshot) render(snapshot, true);
    }
  });
  $("set-notifications").addEventListener("change", applyNotificationSettings);
  $("set-notification-sound").addEventListener("change", applyNotificationSettings);

  busyClick("clean-up", async () => {
    try {
      const report = await invoke<{
        beforeMb: number | null;
        afterMb: number | null;
        sleptAccounts: number;
      }>("clean_up");
      const note = $("cleanup-note");
      note.textContent =
        report.beforeMb !== null && report.afterMb !== null
          ? t("cleanUpDone", {
              slept: String(report.sleptAccounts),
              before: String(report.beforeMb),
              after: String(report.afterMb),
            })
          : t("cleanUpDoneNoMeasure", {
              slept: String(report.sleptAccounts),
            });
      note.classList.remove("hidden");
      // The status strip's RAM figure is this measurement (the
      // snapshot has no live RAM field); persist it so it survives
      // restarts, labelled ± because it ages.
      if (report.afterMb !== null && report.afterMb > 0) {
        lastRamMb = report.afterMb;
        storageSet("muse-deck.lastRamMb", String(report.afterMb));
        if (snapshot) renderStatusStrip(snapshot);
      }
    } catch (error) {
      fail(error);
    }
  });

  busyClick("leak-test", async () => {
    try {
      await invoke("open_leak_test");
    } catch (error) {
      fail(error);
    }
  });

  const showUpdate = (info: { latestVersion: string; releaseUrl: string } | null, manual: boolean) => {
    const note = $("update-note");
    const card = $("update-card");
    if (info) {
      note.classList.add("hidden");
      $("update-card-body").textContent = t("updateCardBody", {
        version: info.latestVersion,
      });
      card.classList.remove("hidden");
      $<HTMLButtonElement>("update-install").disabled = false;
      if (!manual) {
        void invoke("send_notification", {
          title: t("updateCardTitle"),
          body: t("updateCardBody", { version: info.latestVersion }),
        }).catch(() => {});
      }
      $<HTMLButtonElement>("update-install").onclick = async () => {
        const button = $<HTMLButtonElement>("update-install");
        button.disabled = true;
        toast(t("updateInstalling"));
        try {
          await invoke("install_update");
        } catch (error) {
          button.disabled = false;
          fail(error);
        }
      };
      $<HTMLButtonElement>("update-download").onclick = async () => {
        try {
          await invoke("open_external", { url: info.releaseUrl });
        } catch (error) {
          fail(error);
        }
      };
      $<HTMLButtonElement>("update-later").onclick = () => {
        card.classList.add("hidden");
      };
      $<HTMLButtonElement>("update-skip").onclick = async () => {
        try {
          await invoke("skip_update_version", { version: info.latestVersion });
          card.classList.add("hidden");
          toast(t("updateSkipped", { version: info.latestVersion }));
        } catch (error) {
          fail(error);
        }
      };
    } else if (manual) {
      card.classList.add("hidden");
      note.textContent = t("latestVersion");
      note.classList.remove("hidden");
    }
  };
  busyClick("check-update", async () => {
    try {
      const info = await invoke<{ latestVersion: string; releaseUrl: string } | null>(
        "check_update",
        { manual: true },
      );
      showUpdate(info, true);
    } catch (error) {
      fail(error);
    }
  });
  // Startup update check (silent unless a newer release exists).
  void invoke<{ latestVersion: string; releaseUrl: string } | null>("check_update", {
    manual: false,
  })
    .then((info) => showUpdate(info, false))
    .catch(() => {});

  const passwordModal = (
    title: string,
    bodyHtml: string,
    okLabel: string,
    onPassword: (password: string) => Promise<void | boolean>,
  ) => {
    showModal({
      title,
      bodyHtml,
      input: { value: "", placeholder: t("password"), password: true },
      okLabel,
      onOk: async (value) => onPassword(value),
    });
  };

  $("backup-export").addEventListener("click", () => {
    passwordModal(
      t("exportBackupTitle"),
      `<p>${t("exportBackupBody")}</p>`,
      t("chooseFileExport"),
      async (password) => {
        if (password.length < 8) throw t("backupPasswordShort");
        await invoke("export_backup", { password });
      },
    );
  });
  $("backup-import").addEventListener("click", () => {
    passwordModal(
      t("importBackupTitle"),
      `<p>${t("importBackupBody")}</p>`,
      t("chooseFileImport"),
      async (password) => {
        if (!password) throw t("passwordRequired");
        await invoke("import_backup", { password });
      },
    );
  });

  $("lock-set").addEventListener("click", () => {
    const enabled = snapshot?.lockEnabled ?? false;
    const askNew = (currentPassword: string | null) => {
      passwordModal(
        enabled ? t("changeLockTitle") : t("setAppLock"),
        `<p>${t("setLockBody")}</p>`,
        t("saveLockPassword"),
        async (password) => {
          if (!password) throw t("passwordRequired");
          if (password.length < 10 || /^\d+$/.test(password)) {
            const sure = window.confirm(t("weakSecretConfirm"));
            if (!sure) return false;
          }
          await invoke("set_lock_password", {
            newPassword: password,
            currentPassword,
          });
          toast(t("lockSaved"));
        },
      );
    };
    if (!enabled) {
      askNew(null);
      return;
    }
    passwordModal(
      t("appLockTitle"),
      `<p>${t("appLockBody")}</p>`,
      t("continueLabel"),
      async (current) => {
        const turnOff = window.confirm(t("turnOffLockConfirm"));
        if (turnOff) {
          await invoke("set_lock_password", {
            newPassword: null,
            currentPassword: current,
          });
          toast(t("lockTurnedOff"));
        } else {
          askNew(current);
        }
      },
    );
  });
  $("lock-now").addEventListener("click", async () => {
    try {
      await invoke("lock_now");
    } catch (error) {
      fail(error);
    }
  });

  let unlocking = false;
  const tryUnlock = async () => {
    if (unlocking) return;
    unlocking = true;
    $<HTMLButtonElement>("lock-unlock").disabled = true;
    const password = $<HTMLInputElement>("lock-password").value;
    try {
      await invoke("unlock_app", { password });
      $<HTMLInputElement>("lock-password").value = "";
      $("lock-error").classList.add("hidden");
    } catch (error) {
      const el = $("lock-error");
      el.textContent = plainErrorText(error);
      el.classList.remove("hidden");
      $<HTMLInputElement>("lock-password").select();
    } finally {
      unlocking = false;
      $<HTMLButtonElement>("lock-unlock").disabled = false;
    }
  };
  $("lock-unlock").addEventListener("click", tryUnlock);
  $<HTMLInputElement>("lock-password").addEventListener("keydown", (event) => {
    if (event.key === "Enter") void tryUnlock();
  });
  $("lock-reset").addEventListener("click", () => {
    const sure = window.confirm(t("resetConfirm1"));
    if (!sure) return;
    const really = window.confirm(t("resetConfirm2"));
    if (!really) return;
    void invoke("reset_app_data").catch((error) => {
      const el = $("lock-error");
      el.textContent = plainErrorText(error);
      el.classList.remove("hidden");
    });
  });

  // Idle activity for auto-lock (throttled).
  let lastActivitySent = 0;
  const noteActivity = () => {
    const now = Date.now();
    if (now - lastActivitySent < 20000) return;
    lastActivitySent = now;
    void invoke("note_activity").catch(() => {});
  };
  document.addEventListener("mousemove", noteActivity);
  document.addEventListener("keydown", noteActivity);
  document.addEventListener("click", noteActivity);

  // Keep the native account webview glued to the placeholder pane.
  const host = $("view-host");
  let boundsQueued = false;
  const sendBounds = () => {
    if (boundsQueued) return;
    boundsQueued = true;
    requestAnimationFrame(async () => {
      boundsQueued = false;
      const rect = host.getBoundingClientRect();
      try {
        await invoke("set_view_bounds", {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        });
      } catch {
        // Bounds are best-effort; the next resize retries.
      }
    });
  };
  new ResizeObserver(sendBounds).observe(host);
  window.addEventListener("resize", sendBounds);
  window.addEventListener("focus", sendBounds);
  document.addEventListener("visibilitychange", sendBounds);
  // Rust asks for a re-measure after window resize/DPI/maximize,
  // transitions ResizeObserver can miss.
  void listen("refit-bounds", sendBounds);
  sendBounds();
}

function renderMediaPermissions(snap: Snapshot) {
  const sig = JSON.stringify([
    uiLanguage(),
    snap.mediaPermissions,
    snap.accounts.map((a) => [a.id, a.name]),
  ]);
  if (sig === lastMediaSig) return;
  lastMediaSig = sig;
  const box = $("media-permissions");
  if (snap.mediaPermissions.length === 0) {
    box.innerHTML = `<p class="note">${t("noMediaDecisions")}</p>`;
    return;
  }
  box.innerHTML = snap.mediaPermissions
    .map((perm) => {
      const account = snap.accounts.find((a) => a.id === perm.accountId);
      const label = `${perm.kind === "microphone" ? t("microphone") : t("camera")} · ${escapeHtml(perm.host)} · ${escapeHtml(account?.name ?? t("accounts"))} — ${perm.decision === "allow" ? t("alwaysAllowed") : t("blocked")}`;
      return `<div class="row-gap" style="align-items:center;justify-content:space-between">
        <span class="note" style="margin:0">${label}</span>
        <button class="btn btn-secondary" data-revoke="${escapeHtml(perm.accountId)}|${escapeHtml(perm.host)}|${escapeHtml(perm.kind)}">${t("revoke")}</button>
      </div>`;
    })
    .join("");
  box.querySelectorAll<HTMLButtonElement>("[data-revoke]").forEach((button) => {
    button.onclick = async () => {
      const [accountId, host, kind] = (button.dataset.revoke ?? "").split("|");
      button.disabled = true;
      const previous = snapshot?.mediaPermissions.find(
        (perm) => perm.accountId === accountId && perm.host === host && perm.kind === kind,
      );
      try {
        render(await invoke<Snapshot>("revoke_media_permission", { accountId, host, kind }));
        if (previous) {
          toastUndo(t("permissionRevoked"), async () => {
            render(await invoke<Snapshot>("set_media_permission", {
              accountId, host, kind,
              decision: previous.decision === "allow" ? "always" : "block",
            }));
            toast(t("undone"));
          });
        } else {
          toast(t("permissionRevoked"));
        }
      } catch {
        button.disabled = false;
        toast(t("revokeFailed"));
      }
    };
  });
}

interface MediaPermissionRequest {
  accountId: string;
  accountName: string;
  host: string;
  kind: string;
}

/**
 * The native permission handler is synchronous, so the first mic/camera
 * attempt is denied while this prompt asks. After allowing, the user
 * taps the mic again and the stored/once grant answers.
 */
function flushPendingMedia() {
  if (pendingMediaRequests.length === 0 || overlayBlockingShortcuts()) return;
  const request = pendingMediaRequests.shift();
  if (request) promptMediaPermission(request);
}

function promptMediaPermission(request: MediaPermissionRequest) {
  if (overlayBlockingShortcuts()) {
    // Queue it: dropping the prompt left the page waiting with no
    // explanation, and showing it now would put the modal (z 50)
    // under the tour/picker/lock overlays. Flushed when they close.
    // A queue, not one slot: mic + camera (or two accounts) asking
    // during one modal used to overwrite each other, and the 30 s
    // backend throttle then swallowed the retry too.
    const duplicate = pendingMediaRequests.some(
      (queued) =>
        queued.accountId === request.accountId &&
        queued.host === request.host &&
        queued.kind === request.kind,
    );
    if (!duplicate) pendingMediaRequests.push(request);
    return;
  }
  const device = request.kind === "microphone" ? t("micShort") : t("cameraShort");
  const deviceName = request.kind === "microphone" ? t("microphone") : t("camera");
  const decide = async (decision: string) => {
    render(
      await invoke<Snapshot>("set_media_permission", {
        accountId: request.accountId,
        host: request.host,
        kind: request.kind,
        decision,
      }),
    );
    toast(
      decision === "block"
        ? t("mediaBlockedToast", { device: deviceName })
        : t("mediaAllowedToast", { device }),
    );
  };
  showModal({
    title: request.kind === "microphone" ? t("allowMicTitle") : t("allowCameraTitle"),
    bodyHtml: `<p>${t("mediaRequestBody", { host: escapeHtml(request.host), account: escapeHtml(request.accountName), device })}</p>
      <p class="note">${t("mediaRequestNote")}</p>`,
    okLabel: t("alwaysAllow"),
    extraLabel: t("allowOnce"),
    cancelLabel: t("block"),
    onOk: () => decide("always"),
    onExtra: () => decide("once"),
    // Cancel means Block here, not "ask later".
    onCancel: () => decide("block"),
    // Lock force-close is neither: re-queue so the prompt
    // returns after unlock instead of silently deciding.
    onForceClose: () => {
      const duplicate = pendingMediaRequests.some(
        (queued) =>
          queued.accountId === request.accountId &&
          queued.host === request.host &&
          queued.kind === request.kind,
      );
      if (!duplicate) pendingMediaRequests.unshift(request);
    },
  });
}


// ------------------------------------------------- language + tour

interface TourStep {
  target: string | null;
  /** Shown instead when target is absent/invisible (e.g. the
   *  usage line before any account exists). */
  fallbackTarget?: string;
  titleKey: string;
  bodyKey: string;
  openDetails?: string;
  /** Panel the column must show for this step's target. */
  panel?: PanelId;
  /** Topic slice this step belongs to for menu replay. Topic
   *  tours are ranges of this one table, never a second tour. */
  topic?: "usage" | "projects" | "room";
}

const TOUR_STEPS: TourStep[] = [
  { target: null, titleKey: "tourWelcomeTitle", bodyKey: "tourWelcomeBody" },
  { target: "#rail", titleKey: "drawerStepTitle", bodyKey: "drawerStepBody", panel: "accounts" },
  { target: "#panel-accounts .panel-head", fallbackTarget: "#add-account", titleKey: "tourAccountsTitle", bodyKey: "tourAccountsBody", panel: "accounts" },
  { target: "#account-list .account-menu-btn", fallbackTarget: "#add-account", titleKey: "tourSessionTitle", bodyKey: "tourSessionBody", panel: "accounts" },
  { target: "#no-vpn-row", titleKey: "tourNoVpnTitle", bodyKey: "tourNoVpnBody", panel: "accounts" },
  {
    target: "#decision-bell",
    fallbackTarget: ".accounts",
    titleKey: "tourApproveAllTitle",
    bodyKey: "tourApproveAllBody",
    panel: "accounts",
  },
  {
    target: ".account-usage",
    fallbackTarget: "#add-account",
    titleKey: "tourUsageTitle",
    bodyKey: "tourUsageBody",
    panel: "accounts",
    topic: "usage",
  },
  { target: "#rail-projects", titleKey: "tourProjectsTitle", bodyKey: "tourProjectsBody", panel: "projects", topic: "projects" },
  { target: "#projects-new", titleKey: "tourProjectNewTitle", bodyKey: "tourProjectNewBody", panel: "projects", topic: "projects" },
  { target: "#projects-search", titleKey: "tourProjectFindTitle", bodyKey: "tourProjectFindBody", panel: "projects", topic: "projects" },
  { target: "#rail-room", titleKey: "tourRoomTitle", bodyKey: "tourRoomBody", panel: "room", topic: "room" },
  {
    target: "#room-setup",
    titleKey: "tourRoomSupabaseTitle",
    bodyKey: "tourRoomSupabaseBody",
    openDetails: "room-setup",
    panel: "room",
    topic: "room",
  },
  { target: "#room-create", titleKey: "tourRoomCreateTitle", bodyKey: "tourRoomCreateBody", panel: "room", topic: "room" },
  {
    target: "#room-bridge-accounts",
    fallbackTarget: "#room-members-heading",
    titleKey: "tourRoomMembersTitle",
    bodyKey: "tourRoomMembersBody",
    panel: "room",
    topic: "room",
  },
  {
    target: "#room-invite-member",
    titleKey: "tourRoomInviteTitle",
    bodyKey: "tourRoomInviteBody",
    openDetails: "room-advanced",
    panel: "room",
    topic: "room",
  },
  { target: "#room-attach", titleKey: "tourRoomAttachTitle", bodyKey: "tourRoomAttachBody", panel: "room", topic: "room" },
  { target: "#import-profile", titleKey: "tourImportTitle", bodyKey: "tourImportBody", panel: "route" },
  { target: "#vpn-switch", titleKey: "tourVpnTitle", bodyKey: "tourVpnBody", panel: "route" },
  {
    target: "#alt-box",
    titleKey: "tourAltTitle",
    bodyKey: "tourAltBody",
    openDetails: "alt-box",
    panel: "route",
  },
  {
    target: "#privacy-box",
    titleKey: "tourPrivacyTitle",
    bodyKey: "tourPrivacyBody",
    openDetails: "privacy-box",
    panel: "privacy",
  },
  {
    target: "#iso-voice-block",
    fallbackTarget: "#privacy-box",
    titleKey: "tourVoiceTitle",
    bodyKey: "tourVoiceBody",
    openDetails: "privacy-box",
    panel: "privacy",
  },
  {
    target: "#app-box",
    titleKey: "tourAppTitle",
    bodyKey: "tourAppBody",
    openDetails: "app-box",
    panel: "settings",
  },
  {
    // Keep-alive: point at the real toggle so the opt-in (and
    // its RAM/battery cost + tray Quit) is findable, not buried.
    target: "#set-close-tray",
    fallbackTarget: "#app-box",
    titleKey: "tourTrayTitle",
    bodyKey: "tourTrayBody",
    openDetails: "app-box",
    panel: "settings",
  },
  { target: null, titleKey: "tourFinishTitle", bodyKey: "tourFinishBody" },
];

// Existing users updating see this once (see whatsnew.ts); new
// users get the regular tour instead. It points at the compact
// account column, the session-file step, radar/inbox, weekly
// tokens, Projects and Room
// (setup included) on top of the stability/privacy audit —
// updating users must meet Room/Project/token here, not only
// first-run users in the regular tour. Topic steps reuse the
// regular tour's copy and targets.
const WHATS_NEW_STEPS: TourStep[] = [
  { target: null, titleKey: "whatsNewTitle", bodyKey: "whatsNewBody" },
  { target: "#rail", titleKey: "drawerStepTitle", bodyKey: "drawerStepBody", panel: "accounts" },
  { target: "#panel-accounts .panel-head", fallbackTarget: "#add-account", titleKey: "whatsNewHubTitle", bodyKey: "whatsNewHubBody", panel: "accounts" },
  { target: "#account-list .account-menu-btn", fallbackTarget: "#add-account", titleKey: "tourSessionTitle", bodyKey: "tourSessionBody", panel: "accounts" },
  { target: "#no-vpn-row", titleKey: "whatsNewNoVpnTitle", bodyKey: "whatsNewNoVpnBody", panel: "accounts" },
  { target: "#decision-bell", titleKey: "whatsNewInboxTitle", bodyKey: "whatsNewInboxBody", panel: "accounts" },
  { target: "#decision-bell", titleKey: "whatsNewApproveAllTitle", bodyKey: "whatsNewApproveAllBody", panel: "accounts" },
  {
    target: "#privacy-box",
    titleKey: "whatsNewPrivacyTitle",
    bodyKey: "whatsNewPrivacyBody",
    openDetails: "privacy-box",
    panel: "privacy",
  },
  {
    target: "#iso-voice-block",
    fallbackTarget: "#privacy-box",
    titleKey: "whatsNewVoiceTitle",
    bodyKey: "whatsNewVoiceBody",
    openDetails: "privacy-box",
    panel: "privacy",
  },
  {
    target: "#app-box",
    titleKey: "whatsNewStabilityTitle",
    bodyKey: "whatsNewStabilityBody",
    openDetails: "app-box",
    panel: "settings",
  },
  {
    target: ".account-usage",
    fallbackTarget: "#add-account",
    titleKey: "tourUsageTitle",
    bodyKey: "tourUsageBody",
    panel: "accounts",
    topic: "usage",
  },
  { target: ".video-line", fallbackTarget: "#add-account", titleKey: "whatsNewVideoTitle", bodyKey: "whatsNewVideoBody", panel: "accounts" },
  { target: "#rail-projects", titleKey: "tourProjectsTitle", bodyKey: "tourProjectsBody", panel: "projects", topic: "projects" },
  { target: "#projects-new", titleKey: "tourProjectNewTitle", bodyKey: "tourProjectNewBody", panel: "projects", topic: "projects" },
  { target: "#rail-room", titleKey: "tourRoomTitle", bodyKey: "tourRoomBody", panel: "room", topic: "room" },
  {
    target: "#room-setup",
    titleKey: "tourRoomSupabaseTitle",
    bodyKey: "tourRoomSupabaseBody",
    openDetails: "room-setup",
    panel: "room",
    topic: "room",
  },
  { target: "#rail-room", titleKey: "whatsNewRoomTitle", bodyKey: "whatsNewRoomBody", panel: "accounts" },
  { target: "#rail-room", titleKey: "whatsNewNotifyTitle", bodyKey: "whatsNewNotifyBody", panel: "accounts" },
  {
    target: "#set-close-tray",
    fallbackTarget: "#app-box",
    titleKey: "tourTrayTitle",
    bodyKey: "tourTrayBody",
    openDetails: "app-box",
    panel: "settings",
  },
  { target: null, titleKey: "whatsNewFinishTitle", bodyKey: "whatsNewFinishBody" },
];

let tourMode: "regular" | "whatsnew" = "regular";
function activeTourSteps(): TourStep[] {
  return tourMode === "whatsnew" ? WHATS_NEW_STEPS : TOUR_STEPS;
}

let tourIndex = -1;
// Active slice of the step table: the full tour, or one topic
// (usage/projects/room) replayed from a menu. Progress, Back and
// Done all respect the slice, so a topic tour never drags the
// user through the rest of the table.
let tourStartIndex = 0;
let tourEndIndex = 0;
// Details sections the tour opened, with their pre-tour state, so
// finishing the tour does not leave the sidebar fully expanded.
let tourOpenedDetails: Array<[string, boolean]> = [];
let tourPrevSidebar: { pref: boolean; drawer: boolean } | null = null;
let tourPrevPanel: PanelId | null = null;
let tourReturnFocus: HTMLElement | null = null;

/** The elements a step can honestly point at, with the selector
 *  that found each: its target when it is really on screen, else
 *  its fallback. A 0x0/hidden target — no account rows yet, an
 *  empty member list — must never get a spotlight in the corner. */
function tourTargetCandidates(
  step: TourStep,
): Array<{ el: HTMLElement; selector: string }> {
  const candidates: Array<{ el: HTMLElement; selector: string }> = [];
  for (const selector of [step.target, step.fallbackTarget]) {
    if (!selector) continue;
    const el = document.querySelector<HTMLElement>(selector);
    if (!el || candidates.some((candidate) => candidate.el === el)) continue;
    const rect = el.getBoundingClientRect();
    if (el.getClientRects().length > 0 && rect.width > 0 && rect.height > 0) {
      candidates.push({ el, selector });
    }
  }
  return candidates;
}

/** Rects of ancestors that clip this element (scroll/hidden
 *  containers): the visible part of the target ends at their
 *  folds, so the spotlight and the card scoring must too. An
 *  axis that does not clip contributes an unbounded side. */
function tourAncestorClips(el: HTMLElement) {
  const clips = [];
  for (let node = el.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    const clipX = ["hidden", "auto", "scroll", "clip"].includes(style.overflowX);
    const clipY = ["hidden", "auto", "scroll", "clip"].includes(style.overflowY);
    if (!clipX && !clipY) continue;
    const box = node.getBoundingClientRect();
    clips.push(
      tourRect(
        clipX ? box.left : -1e9,
        clipY ? box.top : -1e9,
        clipX ? box.width : 2e9,
        clipY ? box.height : 2e9,
      ),
    );
  }
  return clips;
}

/** Scroll only the containers between the target and the window,
 *  and only as far as needed: a target below a panel's fold comes
 *  to the panel's bottom edge, one above it to the top, and a
 *  target taller than its container aligns its top (its start is
 *  the part being explained). scrollIntoView({block:"center"})
 *  centred the target in the window instead, which put large
 *  targets under wherever the card then landed and scrolled
 *  containers that did not need it. */
function scrollTourTargetIntoView(el: HTMLElement) {
  const pad = 8;
  for (let node = el.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    const rect = el.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    if (
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight
    ) {
      if (rect.height >= box.height || rect.top < box.top + pad) {
        node.scrollTop += rect.top - box.top - pad;
      } else if (rect.bottom > box.bottom - pad) {
        node.scrollTop += rect.bottom - box.bottom + pad;
      }
    }
    const afterY = el.getBoundingClientRect();
    if (
      (style.overflowX === "auto" || style.overflowX === "scroll") &&
      node.scrollWidth > node.clientWidth
    ) {
      if (afterY.width >= box.width || afterY.left < box.left + pad) {
        node.scrollLeft += afterY.left - box.left - pad;
      } else if (afterY.right > box.right - pad) {
        node.scrollLeft += afterY.right - box.right + pad;
      }
    }
  }
}

let tourAnchorSig = "";
let tourAnchorRunning = false;

interface TourChosenTarget {
  selector: string;
  visible: ReturnType<typeof visibleIntersection>;
  spot: ReturnType<typeof spotlightRect>;
}

/** The target this step actually points at right now: the first
 *  candidate with a visible (viewport + ancestor-clipped) part.
 *  With `scroll`, each candidate is first scrolled into its
 *  container's view. The anchor loop re-derives this exact choice
 *  — signing a different candidate than the one chosen would
 *  reposition forever or never. */
function chooseTourTarget(step: TourStep, scroll: boolean): TourChosenTarget | null {
  for (const { el, selector } of tourTargetCandidates(step)) {
    if (scroll) scrollTourTargetIntoView(el);
    const rect = el.getBoundingClientRect();
    const clips = tourAncestorClips(el);
    const raw = tourRect(rect.left, rect.top, rect.width, rect.height);
    const visible = visibleIntersection(
      raw,
      window.innerWidth,
      window.innerHeight,
      clips,
    );
    if (!visible) continue;
    const spot = spotlightRect(raw, window.innerWidth, window.innerHeight, 6, clips);
    return { selector, visible, spot };
  }
  return null;
}

function tourAnchorSignature(step: TourStep, scroll: boolean): string {
  const card = $("tour-card");
  const chosen = chooseTourTarget(step, scroll);
  const base = `${window.innerWidth},${window.innerHeight},${card.offsetWidth},${card.offsetHeight}`;
  if (!chosen?.visible) return `none,${base}`;
  const v = chosen.visible;
  return [
    chosen.selector,
    Math.round(v.left), Math.round(v.top),
    Math.round(v.width), Math.round(v.height),
    base,
  ].join(",");
}

/** Point the spotlight at the step's target and place the card
 *  where it covers none of it (tour-placement.ts scores every
 *  candidate by covered area; the scored rect is the padded
 *  spotlight, so the card does not sit on the outline either).
 *  Re-queried on every call: a snapshot render may have rebuilt
 *  the row/card being pointed at. With `scroll`, the target is
 *  first scrolled into its container's view; without, this only
 *  re-anchors. */
function positionTour(step: TourStep, scroll: boolean) {
  const spotlight = $("tour-spotlight");
  const card = $("tour-card");
  const cardW = card.offsetWidth || Math.min(360, window.innerWidth - 32);
  const cardH = card.offsetHeight;
  const chosen = chooseTourTarget(step, scroll);
  if (chosen?.visible) {
    const spot = chosen.spot;
    if (spot) {
      spotlight.style.display = "block";
      spotlight.style.left = `${spot.left}px`;
      spotlight.style.top = `${spot.top}px`;
      spotlight.style.width = `${spot.width}px`;
      spotlight.style.height = `${spot.height}px`;
    } else {
      spotlight.style.display = "none";
    }
    const placement = placeTourCardRect({
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      cardWidth: cardW,
      cardHeight: cardH,
      target: spot ?? chosen.visible,
    });
    card.style.left = `${placement.x}px`;
    card.style.top = `${placement.y}px`;
    tourAnchorSig = tourAnchorSignature(step, false);
    return;
  }
  // No visible target: centred card, no spotlight in a corner.
  spotlight.style.display = "none";
  const placement = placeTourCardRect({
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    cardWidth: cardW,
    cardHeight: cardH,
    target: null,
  });
  card.style.left = `${placement.x}px`;
  card.style.top = `${placement.y}px`;
  tourAnchorSig = tourAnchorSignature(step, false);
}

/** Keep the spotlight/card glued to the target while the tour is
 *  open: snapshot renders, panel switches and font/layout shifts
 *  move targets after the step renders, and a stale spotlight
 *  dims the wrong element while the card covers the real one.
 *  One rAF check per frame, repositioning only on real movement
 *  of the chosen target. */
function tourAnchorLoop() {
  if (tourIndex < 0) {
    tourAnchorRunning = false;
    return;
  }
  const step = activeTourSteps()[tourIndex];
  if (step && tourAnchorSignature(step, false) !== tourAnchorSig) {
    positionTour(step, false);
  }
  requestAnimationFrame(tourAnchorLoop);
}

function renderTourStep() {
  const steps = activeTourSteps();
  const step = steps[tourIndex];
  if (!step) return;
  const sliceTotal = Math.max(1, tourEndIndex - tourStartIndex);
  const sliceN = tourIndex - tourStartIndex + 1;
  $("tour-title").textContent = t(step.titleKey);
  $("tour-body").textContent = t(step.bodyKey);
  $("tour-progress").textContent = t("tourStepOf", {
    n: sliceN,
    total: sliceTotal,
  });
  $("tour-bar-fill").style.width = `${(sliceN / sliceTotal) * 100}%`;
  $("tour-skip").textContent = t(tourMode === "whatsnew" ? "whatsNewSkip" : "tourSkip");
  $("tour-back").textContent = t("tourBack");
  $("tour-back").classList.toggle("hidden", tourIndex <= tourStartIndex);
  $("tour-next").textContent =
    tourIndex >= tourEndIndex - 1 ? t("tourDone") : t("tourNext");

  if (step.panel) setPanel(step.panel);
  if (step.openDetails) {
    const details = document.getElementById(step.openDetails) as HTMLDetailsElement | null;
    if (details) {
      if (!tourOpenedDetails.some(([id]) => id === step.openDetails)) {
        tourOpenedDetails.push([step.openDetails, details.open]);
      }
      details.open = true;
    }
  }
  // Position synchronously after scrolling (measuring forces the
  // layout, so the rect is current), then once more after two
  // frames for anything the panel switch/details opening settles
  // asynchronously. The anchor loop covers later movement; a
  // fast Next/Back must not let this step's frame reposition the
  // card for a step that is no longer showing.
  positionTour(step, true);
  const scheduledIndex = tourIndex;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (tourIndex === scheduledIndex) positionTour(step, true);
    });
  });
}

async function endTour() {
  const mode = tourMode;
  // Only a full-range regular tour settles first-run onboarding /
  // what's-new. Replaying one topic from a menu must not mark
  // either as seen for a user who never took the whole tour.
  const fullRange =
    mode === "whatsnew" ||
    (tourStartIndex === 0 && tourEndIndex >= TOUR_STEPS.length);
  tourIndex = -1;
  $("tour").classList.add("hidden");
  document.removeEventListener("keydown", tourKeys);
  window.removeEventListener("resize", tourResize);
  for (const [id, wasOpen] of tourOpenedDetails) {
    const details = document.getElementById(id) as HTMLDetailsElement | null;
    if (details) details.open = wasOpen;
  }
  tourOpenedDetails = [];
  if (tourPrevSidebar) {
    sidebarOpenPref = tourPrevSidebar.pref;
    drawerOpen = tourPrevSidebar.drawer;
    tourPrevSidebar = null;
  }
  if (tourPrevPanel) {
    setPanel(tourPrevPanel);
    tourPrevPanel = null;
  }
  syncDrawer();
  syncOverlayInert();
  // Hand focus back to the menu/button that launched the tour.
  const returnFocus = tourReturnFocus;
  tourReturnFocus = null;
  if (returnFocus?.isConnected && returnFocus.getClientRects().length > 0) {
    returnFocus.focus();
  }
  await setNativeViewsHiddenForModal(false);
  flushPendingMedia();
  if (!fullRange) {
    tourMode = "regular";
    return;
  }
  try {
    if (mode === "whatsnew") {
      // Skip and Done both land here: mark seen so it never shows
      // again for this version. localStorage is a belt-and-braces
      // copy in case the store write ever fails.
      try {
        localStorage.setItem("muse-deck.whatsNewSeen", WHATS_NEW_VERSION);
      } catch { /* storage unavailable; the Rust store is primary */ }
      render(
        await invoke<Snapshot>("mark_whats_new_seen", { version: WHATS_NEW_VERSION }),
      );
    } else {
      render(await invoke<Snapshot>("complete_onboarding", { tourDone: true }));
      // The regular tour already covered the new features, so a
      // new user must not get the What's-new tour on next launch.
      try {
        localStorage.setItem("muse-deck.whatsNewSeen", WHATS_NEW_VERSION);
      } catch { /* see above */ }
      render(
        await invoke<Snapshot>("mark_whats_new_seen", { version: WHATS_NEW_VERSION }),
      );
    }
  } catch {
    // Tour state is best-effort; never trap the user in the tour.
  }
  tourMode = "regular";
  // First launch: language picker -> tour -> announcement board,
  // so the board is read in the chosen language and never stacks
  // over the tour. Later launches show it straight away (main()).
  if (pendingAnnouncementAfterTour) {
    pendingAnnouncementAfterTour = false;
    scheduleAnnouncementBoard();
  }
}

function tourKeys(event: KeyboardEvent) {
  if (appLocked) return;
  if (tourIndex < 0) return;
  if (event.key === "Escape") void endTour();
  if (event.key === "ArrowRight") $("tour-next").click();
  if (event.key === "ArrowLeft") $("tour-back").click();
  if (event.key === "Tab") {
    // Keep Tab inside the card: the app behind is inert, so an
    // untrapped Tab walks into browser chrome and gets lost.
    const buttons = ["tour-skip", "tour-back", "tour-next"]
      .map((id) => $(id))
      .filter((el) => !el.classList.contains("hidden"));
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey
      ? buttons[(current <= 0 ? buttons.length : current) - 1]
      : buttons[(current + 1) % buttons.length];
    event.preventDefault();
    next.focus();
  }
}

function tourResize() {
  // Re-anchor spotlight/card after a window resize mid-tour; the
  // target may have fallen out of its container's view.
  const step = activeTourSteps()[tourIndex];
  if (tourIndex >= 0 && step) positionTour(step, true);
}

function startTour(
  mode: "regular" | "whatsnew" = "regular",
  range?: { start: number; end: number },
) {
  if (modalOpen || announcementOpen || tourIndex >= 0) return;
  if (!$("language-picker").classList.contains("hidden")) return;
  if (!$("lock-screen").classList.contains("hidden")) return;
  // Tour targets live in the sidebar or a full page: open the
  // column first (drawer in narrow windows, un-collapse in wide
  // without persisting, so the remembered preference survives).
  tourPrevSidebar = { pref: sidebarOpenPref, drawer: drawerOpen };
  tourPrevPanel = activePanel;
  tourReturnFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (isNarrowWindow()) drawerOpen = true;
  else sidebarOpenPref = true;
  syncDrawer();
  tourMode = mode;
  const steps = activeTourSteps();
  tourStartIndex = Math.max(0, Math.min(range?.start ?? 0, steps.length - 1));
  tourEndIndex = Math.max(
    tourStartIndex + 1,
    Math.min(range?.end ?? steps.length, steps.length),
  );
  tourIndex = tourStartIndex;
  tourOpenedDetails = [];
  $("tour").classList.remove("hidden");
  void setNativeViewsHiddenForModal(true);
  syncOverlayInert();
  document.addEventListener("keydown", tourKeys);
  window.addEventListener("resize", tourResize);
  renderTourStep();
  if (!tourAnchorRunning) {
    tourAnchorRunning = true;
    requestAnimationFrame(tourAnchorLoop);
  }
  $("tour-next").focus();
}

/** Replay one topic (Room/Supabase, Project, weekly tokens) from
 *  a menu: a slice of the same TOUR_STEPS table, so copy/targets
 *  can never drift from the full tour. */
function startTourTopic(topic: NonNullable<TourStep["topic"]>) {
  const indices = TOUR_STEPS
    .map((step, i) => (step.topic === topic ? i : -1))
    .filter((i) => i >= 0);
  if (!indices.length) return;
  startTour("regular", {
    start: Math.min(...indices),
    end: Math.max(...indices) + 1,
  });
}

// ------------------------------------------------- announcement board
// v0.5.3 board (announcement.ts): forced on every launch. There is
// no persisted "seen" marker anywhere — hideAnnouncementBoard only
// hides it until the next launch, and the rail megaphone reopens it.

function renderAnnouncementContent() {
  const body = $("announcement-body");
  body.innerHTML = "";
  for (const section of ANNOUNCEMENT_SECTIONS) {
    const wrap = document.createElement("section");
    wrap.className = "announcement-section";
    const heading = document.createElement("h3");
    heading.textContent = t(section.titleKey);
    wrap.append(heading);
    for (const entry of section.items) {
      const card = document.createElement("div");
      card.className = "announcement-item";
      const title = document.createElement("h4");
      title.textContent = t(entry.titleKey);
      const text = document.createElement("p");
      text.textContent = t(entry.bodyKey);
      card.append(title, text);
      wrap.append(card);
    }
    body.append(wrap);
  }
  announcementRenderedLang = uiLanguage();
}

/** Same measured-viewport clamp as fitModal(): CSS vh/dvh alone
 *  clipped dialog footers in the Windows webview. */
function fitAnnouncement() {
  const card = $("announcement-card");
  card.style.maxHeight = `${Math.max(160, window.innerHeight - 32)}px`;
  card.style.maxWidth = `${Math.max(260, window.innerWidth - 32)}px`;
}

function announcementKeys(event: KeyboardEvent) {
  if (appLocked) return;
  if (!announcementOpen) return;
  if (event.key === "Escape") {
    event.preventDefault();
    hideAnnouncementBoard();
  }
  if (event.key === "Tab") {
    // Keep Tab inside the board: the app behind is inert, so an
    // untrapped Tab walks into browser chrome and gets lost.
    const focusables = [
      $("announcement-body"),
      $("announcement-join"),
      $("announcement-close"),
      $("announcement-close-x"),
    ];
    const current = focusables.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey
      ? focusables[(current <= 0 ? focusables.length : current) - 1]
      : focusables[(current + 1) % focusables.length];
    event.preventDefault();
    next.focus();
  }
}

/** Show the board unless another overlay owns the screen right
 *  now (lock, language picker, modal, tour). Returns whether it
 *  showed, so the launch scheduler can wait instead of stacking. */
function showAnnouncementBoard(): boolean {
  if (announcementOpen) return true;
  if (
    modalOpen ||
    sheetAccountId !== null ||
    inboxOpen ||
    tourIndex >= 0 ||
    !$("language-picker").classList.contains("hidden") ||
    !$("lock-screen").classList.contains("hidden") ||
    !$("room-modal-backdrop").classList.contains("hidden") ||
    !$("find-bar").classList.contains("hidden")
  ) {
    return false;
  }
  if (announcementRenderedLang !== uiLanguage()) {
    renderAnnouncementContent();
  }
  announcementOpen = true;
  $("announcement").classList.remove("hidden");
  $("announcement-body").scrollTop = 0;
  fitAnnouncement();
  window.addEventListener("resize", fitAnnouncement);
  document.addEventListener("keydown", announcementKeys);
  syncOverlayInert();
  syncNativeViewsHidden();
  $("announcement-close").focus();
  return true;
}

/** Force the board on this launch: poll until the lock screen /
 *  modal / tour clears instead of ever stacking over them. */
function scheduleAnnouncementBoard() {
  const tryShow = () => {
    if (!showAnnouncementBoard()) window.setTimeout(tryShow, 700);
  };
  window.setTimeout(tryShow, 500);
}

function hideAnnouncementBoard() {
  if (!announcementOpen) return;
  announcementOpen = false;
  $("announcement").classList.add("hidden");
  window.removeEventListener("resize", fitAnnouncement);
  document.removeEventListener("keydown", announcementKeys);
  syncOverlayInert();
  syncNativeViewsHidden();
  // Hand focus to the small reopen button, so keyboard users land
  // exactly where the board can be brought back.
  $("announcement-open").focus();
  // A mic/camera prompt queued behind the board gets its turn.
  flushPendingMedia();
  if (pendingWhatsNewTour) {
    // The once-only What's-new tour waits behind the board, never
    // stacked under it.
    pendingWhatsNewTour = false;
    window.setTimeout(tryShowWhatsNewTour, 400);
  } else if (announcementToastAfterClose) {
    announcementToastAfterClose = false;
    window.setTimeout(() => toast(t("tourOfferToast")), 400);
  }
}

/** Once-only What's-new tour, waiting out lock/modal/board. */
function tryShowWhatsNewTour() {
  if (tourIndex >= 0) return;
  if (
    announcementOpen ||
    modalOpen ||
    !$("lock-screen").classList.contains("hidden")
  ) {
    window.setTimeout(tryShowWhatsNewTour, 1000);
    return;
  }
  startTour("whatsnew");
}

function wireAnnouncement() {
  $("announcement-open").addEventListener("click", () => {
    if (!showAnnouncementBoard()) scheduleAnnouncementBoard();
  });
  $("announcement-close").addEventListener("click", hideAnnouncementBoard);
  $("announcement-close-x").addEventListener("click", hideAnnouncementBoard);
  $("announcement").addEventListener("click", (event) => {
    if (event.target === $("announcement")) hideAnnouncementBoard();
  });
  $("announcement-join").addEventListener("click", async () => {
    const button = $<HTMLButtonElement>("announcement-join");
    if (button.disabled) return;
    button.disabled = true;
    try {
      // System browser, never an account webview (open_external
      // only accepts https). The board stays open behind it.
      await invoke("open_external", { url: ANNOUNCEMENT_JOIN_URL });
    } catch (error) {
      fail(error);
    } finally {
      button.disabled = false;
    }
  });
}

function wireOnboarding() {
  $("tour-next").addEventListener("click", () => {
    if (tourIndex >= tourEndIndex - 1) {
      void endTour();
    } else {
      tourIndex += 1;
      renderTourStep();
    }
  });
  $("tour-back").addEventListener("click", () => {
    if (tourIndex > tourStartIndex) {
      tourIndex -= 1;
      renderTourStep();
    }
  });
  $("tour-skip").addEventListener("click", () => void endTour());
  $("take-tour").addEventListener("click", () => startTour("regular"));
  $("take-tour-room").addEventListener("click", () => startTourTopic("room"));
  $("take-tour-projects").addEventListener("click", () => startTourTopic("projects"));
  $("take-tour-usage").addEventListener("click", () => startTourTopic("usage"));
  $("room-tour").addEventListener("click", () => startTourTopic("room"));

  const choose = async (language: UiLanguage) => {
    setUiLanguage(language);
    if (snapshot) render(snapshot);
    try {
      render(await invoke<Snapshot>("set_ui_language", { language }));
    } catch (error) {
      // Stay on the picker: starting the tour with an unsaved
      // language meant it silently reverted on next launch.
      fail(error);
      if (snapshot) {
        setUiLanguage(snapshotLanguage(snapshot));
        render(snapshot, true);
      }
      return;
    }
    $("language-picker").classList.add("hidden");
    syncOverlayInert();
    startTour();
  };
  $("pick-en").addEventListener("click", () => void choose("en"));
  $("pick-id").addEventListener("click", () => void choose("id"));

  $<HTMLSelectElement>("set-ui-language").addEventListener("change", async (event) => {
    const language = (event.target as HTMLSelectElement).value as UiLanguage;
    setUiLanguage(language);
    if (snapshot) render(snapshot);
    try {
      render(await invoke<Snapshot>("set_ui_language", { language }));
      // Choosing a language manually also settles onboarding for
      // existing users: no repeated tour offers after this.
      if (snapshot && !snapshot.needsOnboarding && !snapshot.tourDone) {
        render(await invoke<Snapshot>("complete_onboarding", { tourDone: true }));
      }
    } catch (error) {
      fail(error);
      if (snapshot) {
        setUiLanguage(snapshotLanguage(snapshot));
        render(snapshot, true);
      }
    }
  });
}

async function main() {
  // Panel/webview failures in the shell are persisted to
  // startup-error.txt in the data folder (see diag.rs).
  window.addEventListener("error", (event) => {
    void invoke("report_startup_error", {
      stage: "shell panel",
      error: String(event.message ?? "unknown error").slice(0, 500),
    }).catch(() => {});
  });
  initProjectsUi();
  wireEvents();
  wireAccountHub();
  wireDrawer();
  wireRail();
  wireDownloads();
  initRoomchat(
    () => (snapshot?.accounts ?? []).map((a) => ({ ...a, active: a.id === snapshot?.activeAccountId })),
    toast,
    openRoomSideChat,
  );
  setPanel("accounts");
  wireOnboarding();
  wireAnnouncement();
  await listen<Snapshot>("state-changed", (event) => render(event.payload));
  // Backend toast events are English, sometimes with a path or
  // raw detail attached: same plain gate as snap.message, so
  // they localize and dedupe against the route panel.
  await listen<string>("toast", (event) =>
    toast(plainBackendText(event.payload)));
  await listen<NewChatEvent>("new-side-chat", (event) =>
    handleNewChatEvent(event.payload),
  );
  await listen<MediaPermissionRequest>("media-permission-request", (event) =>
    promptMediaPermission(event.payload),
  );
  await listen("notification-sound", () => {
    // Premium chime (harmonic partials, soft attack, ringing decay),
    // generated locally; no audio asset and nothing about chat
    // content. Rust only emits this when notifications + sound are
    // both on, and the room page's mute choices gate room messages
    // before they ever reach Rust.
    playChime(chimeChoiceFromStorage());
  });
  // Clicking a room notification: Rust focused the window and
  // emitted the room key; show the room page and let roomchat open
  // exactly that room.
  await listen<string>("room-notification-open", (event) => {
    showPanel("room");
    document.dispatchEvent(
      new CustomEvent("musedeck-open-room", { detail: event.payload }));
  });
  const initial = await invoke<Snapshot>("get_snapshot");
  render(initial);
  if (initial.needsOnboarding) {
    // First run ever: language first (big, clear), then the tour in
    // that language, then the announcement board (endTour). The
    // board is forced on this launch too, just never stacked.
    pendingAnnouncementAfterTour = true;
    $("language-picker").classList.remove("hidden");
    syncNativeViewsHidden();
    syncOverlayInert();
    (uiLanguage() === "id" ? $("pick-id") : $("pick-en")).focus();
  } else {
    // Announcement board: forced on EVERY launch of v0.5.3, with
    // no seen marker — closing it only hides it until next launch
    // and the rail megaphone reopens it. The once-only What's-new
    // tour (existing users updating) waits behind the board; the
    // polite tour pointer for pre-language users fires after the
    // board closes instead of expiring unseen behind it.
    pendingWhatsNewTour = shouldShowWhatsNew({
      needsOnboarding: initial.needsOnboarding,
      seenVersion:
        initial.whatsNewSeenVersion ??
        (() => {
          try {
            return localStorage.getItem("muse-deck.whatsNewSeen");
          } catch {
            return null;
          }
        })(),
    });
    announcementToastAfterClose =
      !pendingWhatsNewTour && !initial.uiLanguage && !initial.tourDone;
    scheduleAnnouncementBoard();
  }
}

main().catch(fail);
