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

export interface VideoLedger {
  events: VideoEvent[];
  block?: VideoBlock | null;
  /** User-set 7-day warning threshold; absent = no warning. */
  threshold7d?: number | null;
}

/** What the snapshot sends per account: summary + newest 10
 *  events for the modal, never the full 500-event ledger. */
export interface VideoSummary {
  count24: number;
  count7: number;
  /** Sum of known durations inside 7 days; null = none known. */
  seconds7: number | null;
  blocked: boolean;
  /** Estimated reopen time (unix secs), labelled an estimate;
   *  null = unknown (no recorded clip anchors the window). */
  blockUntil: number | null;
  blockWindowHours: number | null;
  /** When the oldest clip in each rolling window ages out
   *  (unix secs); null = window empty. This is when the
   *  recorded count drops by one — not a quota promise. */
  nextFree24: number | null;
  nextFree7: number | null;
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
  const known = week
    .map((e) => e.seconds)
    .filter(
      (s): s is number =>
        typeof s === "number" && s >= 1 && s <= MAX_CLIP_SECONDS,
    );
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
    nextFree24: nextFree(24),
    nextFree7: nextFree(168),
    blockLatestUntil,
    blockClipsAtBlock,
    blockSecondsAtBlock,
    count24: inWindow(24).length,
    count7: week.length,
    seconds7: known.length ? known.reduce((a, b) => a + b, 0) : null,
    // No visibility gate: zero recorded clips is a real,
    // always-rendered state (owner could not find the
    // tracker when the empty state hid it).
    blocked,
    blockUntil,
    thresholdHit: threshold !== null && week.length >= threshold,
  };
}

/** "Video: least used" order: unblocked first, then fewest
 *  clips recorded in 7 days. Pinned-first stays the caller's
 *  rule, applied before this. */
export function compareVideoLeastUsed(
  a: VideoLedger | null | undefined,
  b: VideoLedger | null | undefined,
  nowSecs: number,
): number {
  const sa = ledgerSummary(a, nowSecs);
  const sb = ledgerSummary(b, nowSecs);
  if (sa.blocked !== sb.blocked) return sa.blocked ? 1 : -1;
  return sa.count7 - sb.count7;
}

/** Same order from snapshot summaries (the shell's shape). */
export function compareVideoSummaries(
  a: VideoSummary | null | undefined,
  b: VideoSummary | null | undefined,
): number {
  const blockedA = a?.blocked ?? false;
  const blockedB = b?.blocked ?? false;
  if (blockedA !== blockedB) return blockedA ? 1 : -1;
  return (a?.count7 ?? 0) - (b?.count7 ?? 0);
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
