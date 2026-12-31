// Video ledger: clips recorded in Deck, per account.
//
// There is no published Muse video quota and no remaining-quota
// source to read (the Usage screen shows weekly tokens only, and
// the video limit is separate), so this ledger never claims a
// remaining number. It counts clips Deck actually saw (plus the
// user's manual corrections), marks a block when the page says
// the video limit was reached, and warns at a threshold the user
// set themselves. Pure logic; the Rust twin is
// src-tauri/src/video_ledger.rs (validation/caps/summary there
// for the snapshot, display math mirrored here — keep the
// constants and the block-expiry rule in sync; the Android twin
// follows the same rules).

export interface VideoEvent {
  /** Unix seconds when the clip was recorded. */
  ts: number;
  /** Clip duration in seconds, when the page exposed it. */
  seconds?: number;
  source: "auto" | "manual";
}

export interface VideoBlock {
  /** Rolling window the block message named: 1, 24 or 168 hours. */
  windowHours: number;
  /** Unix seconds when Deck first saw the block message. */
  since: number;
  /** Phrase occurrences seen when it was marked (suppression). */
  count?: number;
}

/** Personal measured standard: clips/known seconds recorded
 *  inside a window when a block in that window was first
 *  seen. The maximum observed sighting is kept. This is
 *  Deck's own record, never an official limit or remaining
 *  quota. */
export interface ObservedCeiling {
  windowHours: number;
  clips: number;
  seconds?: number | null;
  /** Unix seconds of the sighting that set this maximum. */
  at: number;
}

export interface VideoLedger {
  events: VideoEvent[];
  block?: VideoBlock | null;
  /** User-set 7-day warning threshold; absent = no warning. */
  threshold7d?: number | null;
  observedCeilings?: ObservedCeiling[];
  /** Weekly TOKEN reset read off the Usage screen (unix
   *  secs). Separate from the video limit: it never clears
   *  a video block marker by itself. */
  weeklyResetAt?: number | null;
}

/** What the snapshot sends per account: summary + newest 10
 *  events for the modal, never the full 500-event ledger. */
export interface VideoSummary {
  count1: number;
  count24: number;
  count7: number;
  /** Sum of known durations per window; null = none known. */
  seconds1: number | null;
  seconds24: number | null;
  seconds7: number | null;
  blocked: boolean;
  /** Estimated reopen time (unix secs), labelled an estimate;
   *  null = unknown (no recorded clip anchors the window). */
  blockUntil: number | null;
  blockWindowHours: number | null;
  /** When the oldest clip in each rolling window ages out
   *  (unix secs); null = window empty. This is when the
   *  recorded count drops by one — not a quota promise. */
  nextFree1: number | null;
  nextFree24: number | null;
  nextFree7: number | null;
  /** Newest recorded clip (unix secs); null = none. Sort
   *  tiebreak: least recently recorded first (LRU). */
  lastRecordedAt: number | null;
  observedCeilings: ObservedCeiling[];
  weeklyResetAt: number | null;
  /** Latest the block marker can last: since + window.
   *  Shown when no clip anchors a tighter estimate. */
  blockLatestUntil: number | null;
  /** Clips recorded inside the block window when the block
   *  was first seen — the account's observed ceiling in
   *  Deck's record, never an official limit. */
  blockClipsAtBlock: number | null;
  /** Known seconds among those clips; null = none known. */
  blockSecondsAtBlock: number | null;
  thresholdHit: boolean;
  threshold7d: number | null;
  /** Newest first, at most 10. */
  recent: VideoEvent[];
}

export type LedgerSummary = Omit<
  VideoSummary,
  "blockWindowHours" | "threshold7d" | "recent"
>;

export const MAX_THRESHOLD_7D = 10000;
/** Duration cap, aligned with Android (VIDEO_MAX_SECONDS). */
export const MAX_CLIP_SECONDS = 3600;
const DAY = 86400;

export function ledgerSummary(
  ledger: VideoLedger | null | undefined,
  nowSecs: number,
): LedgerSummary {
  const events = (ledger?.events ?? []).filter(
    (e) => Number.isFinite(e.ts) && e.ts <= nowSecs && e.ts > nowSecs - 30 * DAY,
  );
  const inWindow = (hours: number) =>
    events.filter((e) => e.ts > nowSecs - hours * 3600);
  const week = inWindow(168);
  const knownSeconds = (list: VideoEvent[]) => {
    const known = list
      .map((e) => e.seconds)
      .filter(
        (v): v is number =>
          typeof v === "number" && v >= 1 && v <= MAX_CLIP_SECONDS,
      );
    return known.length ? known.reduce((a, b) => a + b, 0) : null;
  };
  const block = ledger?.block ?? null;
  let blockUntil: number | null = null;
  let blocked = false;
  if (block && [1, 24, 168].includes(block.windowHours)) {
    const windowSecs = block.windowHours * 3600;
    // Anchor at the block sighting: only clips recorded at or
    // before `since`, inside (since-window, since], can age
    // out and reopen the window. A manual correction added
    // after the sighting must never extend the estimate, and
    // with no anchoring clip the estimate is unknown (never
    // invented from `since`); the marker then expires at
    // since+window at the latest.
    const anchored = events
      .filter((e) => e.ts > block.since - windowSecs && e.ts <= block.since)
      .sort((a, b) => a.ts - b.ts);
    blockUntil = anchored.length ? anchored[0].ts + windowSecs : null;
    blocked = blockUntil !== null
      ? blockUntil > nowSecs
      : block.since + windowSecs > nowSecs;
  }
  const threshold = ledger?.threshold7d ?? null;
  const nextFree = (hours: number) => {
    const oldest = inWindow(hours).sort((a, b) => a.ts - b.ts)[0];
    return oldest ? oldest.ts + hours * 3600 : null;
  };
  let blockLatestUntil: number | null = null;
  let blockClipsAtBlock: number | null = null;
  let blockSecondsAtBlock: number | null = null;
  if (blocked && block) {
    const windowSecs = block.windowHours * 3600;
    blockLatestUntil = block.since + windowSecs;
    const atBlock = events.filter(
      (e) => e.ts > block.since - windowSecs && e.ts <= block.since,
    );
    blockClipsAtBlock = atBlock.length;
    const secs = atBlock
      .map((e) => e.seconds)
      .filter(
        (s): s is number =>
          typeof s === "number" && s >= 1 && s <= MAX_CLIP_SECONDS,
      );
    blockSecondsAtBlock = secs.length
      ? secs.reduce((a, b) => a + b, 0)
      : null;
  }
  return {
    nextFree1: nextFree(1),
    nextFree24: nextFree(24),
    nextFree7: nextFree(168),
    lastRecordedAt: events.length
      ? Math.max(...events.map((e) => e.ts))
      : null,
    observedCeilings: sanitizeObservedCeilings(
      ledger?.observedCeilings,
      nowSecs,
    ),
    weeklyResetAt: sanitizeWeeklyResetAt(
      ledger?.weeklyResetAt,
      nowSecs,
    ),
    blockLatestUntil,
    blockClipsAtBlock,
    blockSecondsAtBlock,
    count1: inWindow(1).length,
    count24: inWindow(24).length,
    count7: week.length,
    seconds1: knownSeconds(inWindow(1)),
    seconds24: knownSeconds(inWindow(24)),
    seconds7: knownSeconds(week),
    // No visibility gate: zero recorded clips is a real,
    // always-rendered state (owner could not find the
    // tracker when the empty state hid it).
    blocked,
    blockUntil,
    thresholdHit: threshold !== null && week.length >= threshold,
  };
}

/** "Video: least used" order: unblocked first, then fewest
 *  recorded clips in 7d, 24h, 1h, then least recently
 *  recorded (LRU; never recorded first). Pinned-first stays
 *  the caller's rule, applied before this. */
export function compareVideoLeastUsed(
  a: VideoLedger | null | undefined,
  b: VideoLedger | null | undefined,
  nowSecs: number,
): number {
  const sa = ledgerSummary(a, nowSecs);
  const sb = ledgerSummary(b, nowSecs);
  return compareVideoSummaries(
    sa as VideoSummary,
    sb as VideoSummary,
  );
}

/** Same order from snapshot summaries (the shell's shape). */
export function compareVideoSummaries(
  a: VideoSummary | null | undefined,
  b: VideoSummary | null | undefined,
): number {
  const blockedA = a?.blocked ?? false;
  const blockedB = b?.blocked ?? false;
  if (blockedA !== blockedB) return blockedA ? 1 : -1;
  return (
    (a?.count7 ?? 0) - (b?.count7 ?? 0) ||
    (a?.count24 ?? 0) - (b?.count24 ?? 0) ||
    (a?.count1 ?? 0) - (b?.count1 ?? 0) ||
    (a?.lastRecordedAt ?? 0) - (b?.lastRecordedAt ?? 0)
  );
}

/** Threshold input: "" clears (null), a whole number 1..10000
 *  sets it, anything else is invalid (undefined). */
export function parseThresholdInput(
  raw: string,
): number | null | undefined {
  const text = raw.trim();
  if (!text) return null;
  if (!/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  return value >= 1 && value <= MAX_THRESHOLD_7D ? value : undefined;
}

/** Sanitize persisted observed ceilings (load/backup/snapshot
 *  display): known windows only, bounded counts/seconds,
 *  one entry per window keeping the maximum sighting. */
export function sanitizeObservedCeilings(
  raw: unknown,
  nowSecs: number,
): ObservedCeiling[] {
  if (!Array.isArray(raw)) return [];
  const byWindow = new Map<number, ObservedCeiling>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const windowHours = c.windowHours;
    const clips = c.clips;
    const at = c.at;
    const seconds = c.seconds ?? null;
    if (
      ![1, 24, 168].includes(windowHours as number) ||
      !Number.isInteger(clips) ||
      (clips as number) < 1 ||
      (clips as number) > 500 ||
      !Number.isInteger(at) ||
      (at as number) <= 0 ||
      (at as number) > nowSecs + 300 ||
      !(
        seconds === null ||
        (Number.isInteger(seconds) &&
          (seconds as number) >= 1 &&
          (seconds as number) <= 500 * MAX_CLIP_SECONDS)
      )
    ) {
      continue;
    }
    const entry: ObservedCeiling = {
      windowHours: windowHours as number,
      clips: clips as number,
      seconds: seconds as number | null,
      at: at as number,
    };
    const prev = byWindow.get(entry.windowHours);
    if (
      !prev ||
      entry.clips > prev.clips ||
      (entry.clips === prev.clips &&
        (entry.seconds ?? 0) > (prev.seconds ?? 0))
    ) {
      byWindow.set(entry.windowHours, entry);
    }
  }
  return [...byWindow.values()].sort(
    (a, b) => a.windowHours - b.windowHours,
  );
}

/** A stored weekly-token reset is only believable near now:
 *  at most 8 days ahead (weekly cycle + skew), at most 7
 *  days past (kept briefly so a 7d block can show both
 *  estimates; it never clears the marker). */
export function sanitizeWeeklyResetAt(
  raw: unknown,
  nowSecs: number,
): number | null {
  return typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw > nowSecs - 7 * DAY &&
    raw <= nowSecs + 8 * DAY + 300
    ? raw
    : null;
}

/** Optional manual-clip seconds: "" = unknown (null), a
 *  whole number 1..3600 sets it, anything else invalid. */
export function parseManualSecondsInput(
  raw: string,
): number | null | undefined {
  const text = raw.trim();
  if (!text) return null;
  if (!/^\d+$/.test(text)) return undefined;
  const value = Number(text);
  return value >= 1 && value <= MAX_CLIP_SECONDS
    ? value
    : undefined;
}

// Weekly TOKEN reset date parser (EN/ID) for the Usage
// screen text the probe already reads. This date belongs to
// the weekly token limit, NOT the video limit: callers must
// label it separately and must never clear a video block
// marker because it passed (rolling estimate stays the
// fail-safe expiry). Ambiguous or past dates are rejected,
// never guessed. The desktop probe (radar.rs) and Android
// probe carry the same algorithm in plain JS;
// WEEKLY_RESET_VECTORS is the shared vector set.
const RESET_MONTHS: Record<string, number> = {
  jan: 0, january: 0, januari: 0,
  feb: 1, february: 1, februari: 1,
  mar: 2, march: 2, maret: 2,
  apr: 3, april: 3,
  may: 4, mei: 4,
  jun: 5, june: 5, juni: 5,
  jul: 6, july: 6, juli: 6,
  aug: 7, august: 7, agu: 7, ags: 7, agustus: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, okt: 9, oktober: 9,
  nov: 10, november: 10,
  dec: 11, december: 11, des: 11, desember: 11,
};
const RESET_MONTH_RE = Object.keys(RESET_MONTHS)
  .sort((a, b) => b.length - a.length)
  .join("|");

function resetCandidate(
  year: number | null,
  month: number,
  day: number,
  hour: number | null,
  minute: number,
  now: Date,
): number | null {
  if (day < 1 || day > 31 || month < 0 || month > 11) return null;
  if (hour !== null && (hour > 23 || minute > 59)) return null;
  const build = (y: number) =>
    new Date(y, month, day, hour ?? 0, hour === null ? 0 : minute);
  const valid = (d: Date) =>
    d.getMonth() === month && d.getDate() === day;
  const today = new Date(
    now.getFullYear(), now.getMonth(), now.getDate(),
  );
  const latest = now.getTime() + 8 * DAY * 1000 + 300_000;
  if (year !== null) {
    const d = build(year);
    if (!valid(d)) return null;
    // Explicit past dates are stale/forged: reject. A
    // date-only today is still today; a timed moment must
    // not already have passed (5 min skew).
    const floor = hour === null
      ? today.getTime()
      : now.getTime() - 300_000;
    return d.getTime() >= floor && d.getTime() <= latest
      ? d.getTime()
      : null;
  }
  // No year: this year, or next across the year boundary
  // ("resets Jan 2" seen Dec 30). Anything landing outside
  // today..+8d is not a weekly reset we can trust.
  for (const y of [now.getFullYear(), now.getFullYear() + 1]) {
    const d = build(y);
    if (!valid(d)) continue;
    const floor = hour === null
      ? today.getTime()
      : now.getTime() - 300_000;
    if (d.getTime() >= floor && d.getTime() <= latest) {
      return d.getTime();
    }
  }
  return null;
}

export function parseWeeklyResetText(
  text: string,
  nowMs: number,
): number | null {
  const lower = ` ${String(text ?? "").toLowerCase().replace(/\s+/g, " ")} `;
  // Anchor: a reset phrase tied to the weekly limit. A bare
  // date elsewhere on the screen (join date, bonus expiry)
  // must never be captured.
  const anchorRe =
    /weekly[^.]{0,40}?\bresets?\b|mingguan[^.]{0,40}?\b(?:diatur ulang|reset)\b|\bresets?\b[^.]{0,40}?\bweekly\b|\b(?:diatur ulang|reset)\b[^.]{0,40}?\bmingguan\b/g;
  let anchor: RegExpExecArray | null;
  let tail: string | null = null;
  while ((anchor = anchorRe.exec(lower)) !== null) {
    // The date follows the reset wording; when the weekly
    // word trails ("resets Oct 30, weekly limit"), the date
    // sits inside the anchor span itself.
    const after = lower.slice(anchor.index + anchor[0].length);
    const inside = lower.slice(anchor.index);
    tail = /^\s*(?:on|pada|tanggal|at|:|-|in|dalam|tomorrow|besok|today|hari ini|\d)/.test(after)
      ? after
      : inside.replace(/^.*?\b(?:resets?|diatur ulang)\b/, "");
    break;
  }
  if (tail === null) return null;
  const now = new Date(nowMs);
  // Only the words immediately after the reset phrase may
  // carry the date; skip a short connector, nothing more.
  const body = tail
    .replace(/^\s*(?:on|pada(?:\s+tanggal)?|tanggal|at|:|-)\s+/, "")
    .trimStart();
  if (body.length > 80) {
    // Still parse: patterns below are anchored at the start,
    // so trailing screen text cannot smuggle a later date.
  }
  let m: RegExpExecArray | null;
  // Relative: "in 3 days", "dalam 5 jam", "tomorrow".
  if ((m = /^(?:in|dalam)\s+(\d{1,3})\s+(days?|hari|hours?|jam|minutes?|menit)\b/.exec(body))) {
    const n = Number(m[1]);
    const unitMs = /^(day|hari)/.test(m[2])
      ? DAY * 1000
      : /^(hour|jam)/.test(m[2])
        ? 3600_000
        : 60_000;
    const at = nowMs + n * unitMs;
    return n > 0 && at <= nowMs + 8 * DAY * 1000 ? at : null;
  }
  if (/^(tomorrow|besok)\b/.test(body)) {
    const d = new Date(
      now.getFullYear(), now.getMonth(), now.getDate() + 1,
    );
    return d.getTime();
  }
  if (/^(today|hari ini)\b/.test(body)) {
    return new Date(
      now.getFullYear(), now.getMonth(), now.getDate(),
    ).getTime();
  }
  const timeOf = (rest: string): [number | null, number] | null => {
    const tm = /^\s*,?\s*(?:at|pukul|jam)?\s*(\d{1,2})[:.](\d{2})\s*(am|pm)?\b/.exec(rest);
    if (!tm) return [null, 0];
    let hour = Number(tm[1]);
    const minute = Number(tm[2]);
    if (tm[3]) {
      if (hour < 1 || hour > 12) return null;
      if (tm[3] === "pm" && hour !== 12) hour += 12;
      if (tm[3] === "am" && hour === 12) hour = 0;
    }
    return [hour, minute];
  };
  // ISO date, optionally timed (Z/offset honoured).
  if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2})(?::\d{2})?(z|[+-]\d{2}:?\d{2})?)?\b/.exec(body))) {
    if (m[6]) {
      const at = Date.parse(m[0].replace(" ", "T"));
      return Number.isFinite(at) &&
        at >= nowMs - 300_000 &&
        at <= nowMs + 8 * DAY * 1000 + 300_000
        ? at
        : null;
    }
    const timed = m[4] !== undefined;
    return resetCandidate(
      Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      timed ? Number(m[4]) : null,
      timed ? Number(m[5]) : 0, now,
    );
  }
  // "Oct 30", "October 30, 2026", "30 Okt", "30 Oktober 2026".
  const monthFirst = new RegExp(
    `^(${RESET_MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
  );
  if ((m = monthFirst.exec(body))) {
    const t = timeOf(body.slice(m[0].length));
    if (!t) return null;
    return resetCandidate(
      m[3] ? Number(m[3]) : null,
      RESET_MONTHS[m[1]], Number(m[2]), t[0], t[1], now,
    );
  }
  const dayFirst = new RegExp(
    `^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${RESET_MONTH_RE})\\.?(?:,?\\s+(\\d{4}))?\\b`,
  );
  if ((m = dayFirst.exec(body))) {
    const t = timeOf(body.slice(m[0].length));
    if (!t) return null;
    return resetCandidate(
      m[3] ? Number(m[3]) : null,
      RESET_MONTHS[m[2]], Number(m[1]), t[0], t[1], now,
    );
  }
  // Numeric with a 4-digit year. Ambiguous day/month order
  // (both <= 12 and different) is rejected, never guessed.
  if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(body))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a <= 12 && b <= 12 && a !== b) return null;
    const [day, month] = a > 12 ? [a, b] : [b, a];
    const t = timeOf(body.slice(m[0].length));
    if (!t) return null;
    return resetCandidate(
      Number(m[3]), month - 1, day, t[0], t[1], now,
    );
  }
  return null;
}

/** Shared weekly-reset vectors:
 *  [text, nowLocal [y,m,d,h,min], expectedLocal|null].
 *  Months are 1-based here for readability. TS parser,
 *  desktop probe and Android probe must all agree. */
export const WEEKLY_RESET_VECTORS: Array<
  [string, [number, number, number, number, number],
   [number, number, number, number, number] | null]
> = [
  ["Weekly limit resets on Oct 30", [2026, 10, 29, 12, 0], [2026, 10, 30, 0, 0]],
  ["Weekly limit resets on October 30, 2026", [2026, 10, 29, 12, 0], [2026, 10, 30, 0, 0]],
  ["Weekly limit resets on 30 Oct 2026 at 9:00 AM", [2026, 10, 29, 12, 0], [2026, 10, 30, 9, 0]],
  ["Batas mingguan diatur ulang pada 30 Okt", [2026, 10, 29, 12, 0], [2026, 10, 30, 0, 0]],
  ["Batas mingguan diatur ulang pada 30 Oktober 2026 pukul 09.00", [2026, 10, 29, 12, 0], [2026, 10, 30, 9, 0]],
  ["Weekly limit resets on Jan 2", [2026, 12, 30, 12, 0], [2027, 1, 2, 0, 0]],
  ["Batas mingguan diatur ulang pada 2 Jan 2027", [2026, 12, 30, 12, 0], [2027, 1, 2, 0, 0]],
  ["Weekly limit resets on 2026-10-30", [2026, 10, 29, 12, 0], [2026, 10, 30, 0, 0]],
  ["Weekly limit resets on 30/10/2026", [2026, 10, 29, 12, 0], [2026, 10, 30, 0, 0]],
  ["Weekly limit resets on 10/30/2026", [2026, 10, 29, 12, 0], [2026, 10, 30, 0, 0]],
  ["Weekly limit resets in 3 days", [2026, 10, 29, 12, 0], [2026, 11, 1, 12, 0]],
  ["Batas mingguan diatur ulang dalam 2 hari", [2026, 10, 29, 12, 0], [2026, 10, 31, 12, 0]],
  ["Weekly limit resets tomorrow", [2026, 10, 29, 12, 0], [2026, 10, 30, 0, 0]],
  ["Weekly limit resets on Oct 30", [2026, 10, 30, 23, 0], [2026, 10, 30, 0, 0]],
  // Rejected: past, ambiguous, impossible, unanchored, far.
  ["Weekly limit resets on Oct 30, 2026", [2026, 11, 2, 12, 0], null],
  ["Weekly limit resets on Oct 30", [2026, 11, 2, 12, 0], null],
  ["Weekly limit resets on 03/04/2026", [2026, 3, 30, 12, 0], null],
  ["Weekly limit resets on Feb 30, 2027", [2027, 2, 25, 12, 0], null],
  ["Weekly limit resets on Nov 20", [2026, 10, 29, 12, 0], null],
  ["Additional tokens never expires. Joined Oct 30", [2026, 10, 29, 12, 0], null],
  ["Weekly limit resets on Monday", [2026, 10, 29, 12, 0], null],
  ["Weekly limit resets on Oct 30 at 9:00 AM", [2026, 10, 30, 12, 0], null],
  ["Weekly limit resets in 30 days", [2026, 10, 29, 12, 0], null],
  ["", [2026, 10, 29, 12, 0], null],
];

// Block-message parser (EN + ID + zh/ja/ko/vi phrasing
// Muse shows in those UI languages). The limit phrasing AND its
// rolling window must appear close together; when several
// windows are mentioned, the one NEAREST the limit phrasing
// wins. The page probe in radar.rs carries the same patterns
// in plain JS and the Android twin must match too —
// VIDEO_BLOCK_VECTORS below is the shared vector set all three
// are tested against (tests/video-ledger.test.mjs runs the TS
// parser and the probe over every vector).
const LIMIT_RE =
  /video (?:generation )?limit\b|video (?:generation )?quota\b|quota video\b|kuota video\b|limit (?:on|for) videos?\b|limit video\b|batas (?:pembuatan )?video\b|video[^.]{0,20}?batas\b|video_daily_budget_exhausted|视频额度|影片額度|视频生成上限|影片生成上限|视频上限|影片上限|本周额度|本週額度|動画生成上限|動画上限|동영상 생성 한도|비디오 생성 한도|giới hạn (?:tạo )?video|hạn mức (?:tạo )?video/g;
const WINDOW_RE =
  /\b(?:last|past) (?:7 days|1 week|week)\b|\bweekly\b|\b7 hari terakhir\b|\bdalam 7 hari\b|\bseminggu terakhir\b|\bdalam seminggu\b|\b1 minggu terakhir\b|\bdalam 1 minggu\b|\b7 hari\b|\bmingguan\b|本周|本週|每周|每週|週間|주간|hàng tuần|\b(?:last|past) (?:24 hours|1 day|day)\b|\bdaily\b|\b24 jam terakhir\b|\bdalam 24 jam\b|\b1 hari terakhir\b|\bsehari terakhir\b|\bdalam (?:1 hari|sehari)\b|\b24 jam\b|\bharian\b|每天|每日|24時間|_daily_|\b(?:last|past) (?:1 hour|hour)\b|\bhourly\b|\b1 jam terakhir\b|\bdalam 1 jam\b|\bsejam terakhir\b|\bdalam sejam\b|\b1 jam\b|每小时/g;
/** Max gap (chars) between limit phrasing and its window. */
const MAX_GAP = 80;

function windowHoursOf(match: string): number {
  if (
    /7 days|week|weekly|7 hari|seminggu|1 minggu|mingguan|本周|本週|每周|每週|週間|주간|tuần/.test(match)
  ) {
    return 168;
  }
  if (/24 hours|day|daily|24 jam|1 hari|sehari|harian|每天|每日|24時間/.test(match)) return 24;
  return 1;
}

interface Span {
  start: number;
  end: number;
  hours?: number;
}

function spans(re: RegExp, text: string, withHours: boolean): Span[] {
  const out: Span[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      ...(withHours ? { hours: windowHoursOf(m[0]) } : {}),
    });
    if (m[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

function gap(a: Span, b: Span): number {
  return Math.max(0, Math.max(a.start, b.start) - Math.min(a.end, b.end));
}

export function parseVideoBlockText(text: string): number | null {
  const lower = ` ${String(text ?? "").toLowerCase().replace(/\s+/g, " ")} `;
  const limits = spans(LIMIT_RE, lower, false);
  if (!limits.length) return null;
  const windows = spans(WINDOW_RE, lower, true);
  let best: { hours: number; gap: number } | null = null;
  for (const limit of limits) {
    for (const win of windows) {
      const g = gap(limit, win);
      // Negated mention ("have not reached the video
      // limit...") never marks.
      if (/(?:\b(?:not|never|tidak|belum|bukan)\b|n['’]t\b)[^.]{0,40}$/.test(
        lower.slice(Math.max(0, limit.start - 48), limit.start),
      )) {
        continue;
      }
      // Post-posed negation: "Batas video 24 jam terakhir
      // belum tercapai."
      if (/^\s*(?:belum|tidak|not yet)\b/.test(
        lower.slice(Math.max(limit.end, win.end),
          Math.max(limit.end, win.end) + 40),
      )) {
        continue;
      }
      if (g <= MAX_GAP && (!best || g < best.gap)) {
        best = { hours: win.hours as number, gap: g };
      }
    }
  }
  return best?.hours ?? null;
}

/** Shared parser vectors: [text, windowHours | null]. Desktop
 *  TS, desktop probe, and the Android twin must all agree. */
export const VIDEO_BLOCK_VECTORS: Array<[string, number | null]> = [
  ["You've reached the video limit for the last 24 hours.", 24],
  ["Video limit reached for the last hour", 1],
  ["video limit for the past 7 days — try again later", 168],
  ["You've hit the video limit in the past day.", 24],
  ["video limit reached in the past week", 168],
  ["limit on videos for the last day reached", 24],
  ["Kamu mencapai batas video untuk 24 jam terakhir.", 24],
  ["Batas video 7 hari terakhir tercapai", 168],
  ["batas video dalam 1 jam terakhir", 1],
  ["batas video seminggu terakhir tercapai", 168],
  ["mencapai batas video dalam seminggu", 168],
  ["batas video sehari terakhir tercapai", 24],
  ["mencapai batas video 1 hari terakhir", 24],
  ["batas video dalam sehari tercapai", 24],
  ["batas video 1 minggu terakhir tercapai", 168],
  ["You have reached your weekly video generation limit", 168],
  ["Daily video limit reached — try again tomorrow", 24],
  ["hourly video quota exhausted", 1],
  ["kuota video mingguan habis", 168],
  ["batas video harian tercapai", 24],
  ["video_daily_budget_exhausted", 24],
  ["You haven't reached the video limit for the last 24 hours yet.", null],
  ["You didn't hit the video limit in the last 24 hours.", null],
  ["Batas video 24 jam terakhir belum tercapai.", null],
  ["每週影片生成上限已達，請 7 天後重試", 168],
  ["本周额度已用完", 168],
  ["週間動画生成上限に達しました", 168],
  ["주간 동영상 생성 한도에 도달했습니다", 168],
  ["giới hạn tạo video hàng tuần đã đạt", 168],
  // Nearest window to the limit phrasing wins, not list order.
  [
    "video limit for the last 24 hours (not the last 7 days plan)",
    24,
  ],
  [
    "last 7 days were fine, but now: video limit for the last hour",
    1,
  ],
  // Wording variants the Android probe already accepted:
  // both platforms must agree (shared vectors).
  ["You've hit your video limit in the last 1 hour", 1],
  ["video limit reached in the last 1 day", 24],
  ["video limit reached in the last 1 week", 168],
  ["limit video 24 jam tercapai", 24],
  ["batas pembuatan video dalam 7 hari terakhir tercapai", 168],
  ["batas video 24 jam tercapai", 24],
  ["kena batas video dalam seminggu ini", 168],
  ["melebihi batas video dalam 1 jam terakhir", 1],
  ["batas video dalam 1 minggu tercapai", 168],
  // Cross-sentence / inflated numbers never trigger.
  ["video bagus. batas pendaftaran 24 jam terakhir tercapai", null],
  ["batas video 124 jam terakhir tercapai", null],
  ["video limit for the last 17 days reached", null],
  // Mentions without the limit phrasing never trigger.
  ["I made a video in the last 24 hours", null],
  ["video tentang 7 hari terakhir", null],
  ["the limit for text is fine, video works", null],
  ["batas teks tercapai, video aman 24 jam", null],
  ["video limit is generous these days", null],
  ["you have not reached the video limit for the last 24 hours", null],
  ["belum mencapai batas video 24 jam terakhir", null],
  ["video limitations in the last 24 hours reached", null],
  ["", null],
];

/** Desktop account-row height for the virtual list. The
 *  sidebar is a fixed 200px while fonts are rem-based, so
 *  large system text wraps the full-width Video line to
 *  more lines; a fixed row height would clip the counts
 *  (or the name/usage above them). Estimate conservatively
 *  for the worst width (A-Z rail up with many accounts, or
 *  folder indent — never both): ~140px of text width.
 *  Zero counts at the default 16px root = the compact
 *  58px row; blocked/large-font rows grow instead of
 *  ellipsizing. */
export function accountRowHeightPx(
  videoText: string,
  rootPx: number,
): number {
  const root = Number.isFinite(rootPx) && rootPx > 0 ? rootPx : 16;
  const top = Math.ceil(1.75 * root); // name + usage lines
  const fontPx = 0.6875 * root;
  const charsPerLine = Math.max(
    6,
    Math.floor(140 / (0.52 * fontPx)),
  );
  // Emoji render wider than a digit; count them double-ish.
  const effectiveChars = [...videoText].reduce(
    (n, ch) => n + (ch.codePointAt(0)! > 0x2000 ? 2 : 1),
    0,
  );
  const lines = Math.max(1, Math.ceil(effectiveChars / charsPerLine));
  const video = Math.ceil(lines * fontPx * 1.3) + 8;
  return Math.max(58, top + video);
}
