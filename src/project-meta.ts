// Project meta: free-form tags + manual status per saved side
// chat, decision notes per project. Pure logic only (no DOM, no
// Tauri) so it is unit-tested directly; main.ts renders it and
// the Rust/Kotlin twins (organize.rs / Organize.kt) own the same
// caps and cleaning rules on every persistence path.

export const MAX_TAGS_PER_CHAT = 12;
export const MAX_TAG_CHARS = 32;
export const MAX_DECISIONS_PER_PROJECT = 200;
export const MAX_DECISION_CHARS = 2000;

/** Manual per-chat status; "" = not set. Only the user sets it —
 *  the radar may suggest, never write. */
export type ChatStatus = "" | "running" | "done" | "stuck";

export const CHAT_STATUSES: Array<Exclude<ChatStatus, "">> = [
  "running",
  "done",
  "stuck",
];

export function normalizeChatStatus(value: unknown): ChatStatus {
  return value === "running" || value === "done" || value === "stuck"
    ? value
    : "";
}

/** Invisible format chars (zero-width, bidi overrides, BOM, soft
 *  hyphen): stripped so they cannot spoof a duplicate label. */
const FORMAT_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]/g;

/** Clean one tag exactly like organize.rs clean_tag: control /
 *  format-free, whitespace collapsed, leading "#" dropped,
 *  over-long rejected (null) instead of truncated into a merge.
 *  Unicode letters are welcome. */
export function cleanTagInput(raw: string): string | null {
  const collapsed = raw
    .replace(FORMAT_CHARS, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^#+/, "")
    .trim();
  if (!collapsed) return null;
  if ([...collapsed].length > MAX_TAG_CHARS) return null;
  return collapsed;
}

export function tagKey(tag: string): string {
  return tag.toLowerCase();
}

/** Stable automatic colour for a tag: same label, same hue, on
 *  every chat and after restart (hash of the case-folded tag). */
export function tagHue(tag: string): number {
  let hash = 0x811c9dc5;
  for (const ch of tagKey(tag)) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 360;
}

export interface TagCount {
  tag: string;
  key: string;
  count: number;
}

/** Every tag in use across projects, most-used first (ties
 *  alphabetical), first spelling kept for display. */
export function collectTags(
  projects: Array<{ chats: Array<{ tags?: string[] }> }>,
): TagCount[] {
  const byKey = new Map<string, TagCount>();
  for (const project of projects) {
    for (const chat of project.chats) {
      for (const raw of chat.tags ?? []) {
        const tag = cleanTagInput(raw);
        if (!tag) continue;
        const key = tagKey(tag);
        const entry = byKey.get(key);
        if (entry) entry.count += 1;
        else byKey.set(key, { tag, key, count: 1 });
      }
    }
  }
  return [...byKey.values()].sort(
    (a, b) => b.count - a.count || a.key.localeCompare(b.key),
  );
}

export interface ChatFilter {
  /** Free-text search, already trimmed by the caller. */
  query: string;
  /** Active tag filter (tagKey), or "" for all. */
  tagKey: string;
  /** Active status filter, or "" for all. */
  status: ChatStatus;
}

/** Does one saved chat pass search + tag + status filters?
 *  Search covers title, link, account name, tags, and the
 *  localized status word the caller passes in. */
export function chatMatchesFilter(
  chat: {
    title: string;
    url: string;
    tags?: string[];
    status?: string;
  },
  accountName: string,
  statusText: string,
  filter: ChatFilter,
  projectMatchesQuery: boolean,
): boolean {
  const status = normalizeChatStatus(chat.status);
  if (filter.status && status !== filter.status) return false;
  const tags = (chat.tags ?? [])
    .map((t) => cleanTagInput(t))
    .filter((t): t is string => t !== null);
  if (filter.tagKey && !tags.some((t) => tagKey(t) === filter.tagKey)) {
    return false;
  }
  const q = filter.query.trim().toLowerCase();
  if (!q || projectMatchesQuery) return true;
  return (
    chat.title.toLowerCase().includes(q) ||
    chat.url.toLowerCase().includes(q) ||
    accountName.toLowerCase().includes(q) ||
    tags.some((t) => t.toLowerCase().includes(q)) ||
    (status !== "" && statusText.toLowerCase().includes(q))
  );
}

/** Radar kind (account-level signal) -> suggested manual status.
 *  Only suggested while no manual status is set: once the user
 *  decided, the app does not nag them to change it, and a
 *  waiting-for-approval account suggests nothing (that is its
 *  own state, not "stuck"). Applying a suggestion is always a
 *  user tap; this function never writes anything. */
export function radarSuggestion(
  radarKind: string | null | undefined,
  current: ChatStatus,
): Exclude<ChatStatus, ""> | null {
  if (current !== "") return null;
  switch (radarKind) {
    case "working":
    case "stuck":
      // "stuck" is the quiet state: page unchanged for 30+ min,
      // usually a long task still running — never suggest the
      // manual stuck status from silence alone.
      return "running";
    case "done":
      return "done";
    default:
      return null;
  }
}

/** Compact one-line summary of a decision note for the card. */
export function decisionSummary(text: string, maxChars = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  if (chars.length <= maxChars) return flat;
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join("").trimEnd()}…`;
}

/** Status counts for a project header ("2 running · 1 stuck"). */
export function statusCounts(
  chats: Array<{ status?: string }>,
): Record<Exclude<ChatStatus, "">, number> {
  const counts = { running: 0, done: 0, stuck: 0 };
  for (const chat of chats) {
    const status = normalizeChatStatus(chat.status);
    if (status) counts[status] += 1;
  }
  return counts;
}
