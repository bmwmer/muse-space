//! Per-account agent-status radar (idle / working / done / stuck /
//! waiting-approval / unknown).
//!
//! Account pages have zero Tauri IPC, so the status signal rides the
//! same channel as the account-switch and external-link signals: an
//! initialization script (installed next to the isolation script on
//! account webviews only, never on sign-in popups) classifies the
//! page and navigates to `/__muse-deck-agent/<token>`, which the
//! Rust navigation handler intercepts and denies — nothing loads.
//!
//! The signal carries only a whitelisted status token, never an
//! account id: Rust binds it to the account whose webview closure
//! received it, so a page cannot forge another account's status.
//! Signals are additionally accepted only from muse.ai hosts
//! (or the loopback smoke-test home) and only for an account that
//! still exists and is awake.
//!
//! Detection is heuristic — muse.ai exposes no status API — so
//! the shell labels it as an estimate. "Stuck" is derived in Rust:
//! working with no page change for over 30 minutes. The script
//! heartbeats once a minute while working, reporting whether the
//! DOM changed since the previous heartbeat.

use serde::Serialize;
use std::collections::HashMap;
use tauri::Url;

/// Path prefix the init script navigates to; intercepted in
/// `on_navigation` and never actually loaded.
pub const SIGNAL_PREFIX: &str = "/__muse-deck-agent/";

/// Working with no page change for longer than this is the
/// quiet state (serialised "stuck" for contract compatibility,
/// labelled "quiet — may be a long task" in the shell). Ten
/// minutes false-alarmed on ordinary long tasks (subagent/tool
/// runs are silent on the page); thirty is the honest floor.
pub const STUCK_AFTER_SECS: u64 = 1800;

/// A waiting-approval status must be re-proven by the page
/// (it re-sends the signal every 30s while the prompt is up).
/// Without a fresh signal for this long the prompt is gone or
/// the page/probe died — card handled, auto-approve toggled
/// off, route blocked — and the status expires to unknown
/// instead of ghosting in the decision inbox forever. The
/// Android tracker uses the same window (WAITING_STALE_MS).
pub const WAITING_STALE_SECS: u64 = 180;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentStatus {
    Idle,
    Working,
    Done,
    Stuck,
    WaitingApproval,
    Unknown,
}

/// One half of a Usage scan. `Unknown` is a partial scan (that
/// section was not parsed — still loading, wording changed, text
/// truncated): it merges over the known value. `Absent` is a
/// complete scan that proved the section is gone from the Usage
/// screen: it clears the known value, so a bonus that expired or
/// was removed does not ghost in the account row forever. The
/// two must never collapse into one `None`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageHalf<T> {
    Unknown,
    Present(T),
    Absent,
}

impl<T: Copy> UsageHalf<T> {
    pub(crate) fn merge(self, prev: Option<T>) -> Option<T> {
        match self {
            UsageHalf::Unknown => prev,
            UsageHalf::Present(value) => Some(value),
            UsageHalf::Absent => None,
        }
    }
}

/// One whitelisted token from the page script. `WorkingQuiet` is
/// the working heartbeat that saw no DOM change; it never moves
/// the last-change clock, which is what lets stuck be derived.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PageSignal {
    /// Usage screen values read off the page itself: weekly
    /// percent used and additional (referral/bonus) tokens left
    /// in millions. Either half may be unknown or proven absent;
    /// never invented.
    Usage {
        weekly_used_pct: UsageHalf<u8>,
        additional_millions: UsageHalf<u64>,
        /// Weekly TOKEN reset (unix secs) read off the same
        /// Usage screen, when its date parsed unambiguously.
        /// Persisted into the video ledger for display only;
        /// it never clears a video block marker.
        weekly_reset_at: Option<u64>,
        /// Per-webview nonce, required before the reset date
        /// is persisted (page JS must not forge it). Legacy
        /// tokens without a reset carry None.
        nonce: Option<String>,
    },
    Idle,
    Working,
    WorkingQuiet,
    WaitingApproval,
    Done,
    /// A new <video> clip appeared on the page after the
    /// first-scan baseline (history is seeded, never counted).
    /// Duration in seconds when the page exposed a finite one.
    /// `nonce` is the per-webview secret embedded in the init
    /// script closure: unlike status tokens, video signals
    /// persist a ledger, so the page itself must not be able
    /// to forge them by navigating to a guessed path.
    VideoClip {
        seconds: Option<u32>,
        nonce: String,
    },
    /// The page reported a NEW video-limit phrase occurrence
    /// for a rolling window (1, 24 or 168 hours); `count` is
    /// the phrase occurrences on the page, for suppression.
    /// No quota number rides along: none is published.
    VideoBlock {
        window_hours: u32,
        count: u32,
        /// Hash of the chat pathname: suppression is scoped
        /// to the chat the phrase was seen in, so a reset in
        /// one chat never suppresses a genuine block in
        /// another. Empty = legacy signal without a path.
        path: String,
        nonce: String,
    },
}

pub fn is_signal(url: &Url) -> bool {
    url.path().starts_with(SIGNAL_PREFIX)
}

/// Per-webview video-signal nonce shape (uuid text). The
/// value itself is checked against the account's live nonce
/// in lib.rs; this only rejects malformed tokens early.
fn valid_video_nonce(nonce: &str) -> bool {
    nonce.len() == 36 && nonce.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// Parse the signal navigation. Exact token match only: extra path
/// segments or unknown tokens are refused (the navigation is still
/// denied by the caller).
pub fn parse_signal(url: &Url) -> Option<PageSignal> {
    let token = url.path().strip_prefix(SIGNAL_PREFIX)?;
    if let Some(rest) = token.strip_prefix("usage-") {
        // usage-w<0..100|x|n>-a<millions|x|n>
        //   [-r<unix secs|x>-<nonce>], exact shape only.
        // x = unknown (partial scan, merge), n = proven absent
        // from a complete scan (clear that half). The reset
        // date rides only with the per-webview nonce; a bare
        // reset value without it is refused whole.
        let (w, rest) = rest.split_once("-a")?;
        let (a, reset_part) = match rest.split_once("-r") {
            Some((a, reset)) => (a, Some(reset)),
            None => (rest, None),
        };
        let weekly = match w.strip_prefix('w')? {
            "x" => UsageHalf::Unknown,
            "n" => UsageHalf::Absent,
            v => UsageHalf::Present(v.parse::<u8>().ok().filter(|n| *n <= 100)?),
        };
        let additional = match a {
            "x" => UsageHalf::Unknown,
            "n" => UsageHalf::Absent,
            v => UsageHalf::Present(v.parse::<u64>().ok().filter(|n| *n <= 1_000_000)?),
        };
        let (weekly_reset_at, nonce) = match reset_part {
            None => (None, None),
            Some(reset) => {
                let (value, nonce) = reset.split_once('-')?;
                if !valid_video_nonce(nonce) {
                    return None;
                }
                let at = match value {
                    "x" => None,
                    v => Some(
                        v.parse::<u64>()
                            .ok()
                            .filter(|at| (1_000_000_000..=4_102_444_800).contains(at))?,
                    ),
                };
                (at, Some(nonce.to_string()))
            }
        };
        // No anchor: a scan that parsed neither half, or claims
        // both sections gone, never proved it was the Usage
        // screen at all — the page script only sends `n` beside
        // a parsed other half.
        if weekly_reset_at.is_none()
            && matches!(
                (weekly, additional),
                (UsageHalf::Unknown, UsageHalf::Unknown) | (UsageHalf::Absent, UsageHalf::Absent)
            )
        {
            return None;
        }
        return Some(PageSignal::Usage {
            weekly_used_pct: weekly,
            additional_millions: additional,
            weekly_reset_at,
            nonce,
        });
    }
    if let Some(rest) = token.strip_prefix("video-clip-") {
        // video-clip-<seconds|n>-<nonce>: n = duration not
        // readable. Over the 3600s cap is a broken read,
        // refused whole (the probe sends n instead).
        // Split from the left: the uuid nonce contains dashes.
        let (value, nonce) = rest.split_once('-')?;
        if !valid_video_nonce(nonce) {
            return None;
        }
        let seconds = match value {
            "n" => None,
            v => Some(
                v.parse::<u32>()
                    .ok()
                    .filter(|seconds| (1..=3600).contains(seconds))?,
            ),
        };
        return Some(PageSignal::VideoClip {
            seconds,
            nonce: nonce.to_string(),
        });
    }
    if let Some(rest) = token.strip_prefix("video-block-") {
        // video-block-<1|24|168>-<count>-<pathhash>-<nonce>
        // (legacy without pathhash still parses, path empty).
        let (window, rest) = rest.split_once('-')?;
        let (count, rest) = rest.split_once('-')?;
        let (path, nonce) = match rest.split_once('-') {
            Some((path, nonce))
                if !path.is_empty()
                    && path.len() <= 8
                    && path.chars().all(|c| c.is_ascii_hexdigit())
                    && valid_video_nonce(nonce) =>
            {
                (path.to_string(), nonce)
            }
            _ => (String::new(), rest),
        };
        if !valid_video_nonce(nonce) {
            return None;
        }
        let window_hours = match window {
            "1" => 1,
            "24" => 24,
            "168" => 168,
            _ => return None,
        };
        let count = count
            .parse::<u32>()
            .ok()
            .filter(|c| (1..=10000).contains(c))?;
        return Some(PageSignal::VideoBlock {
            window_hours,
            count,
            path,
            nonce: nonce.to_string(),
        });
    }
    match token {
        "idle" => Some(PageSignal::Idle),
        "working" => Some(PageSignal::Working),
        "working-quiet" => Some(PageSignal::WorkingQuiet),
        "waiting-approval" => Some(PageSignal::WaitingApproval),
        "done" => Some(PageSignal::Done),
        _ => None,
    }
}

/// Only a muse.ai page (or the loopback smoke-test home) may
/// report status. An identity-provider page inside the account
/// webview must not be able to fake even its own account's status.
pub fn signal_host_allowed(url: &Url, test_home_active: bool) -> bool {
    match url.host_str() {
        Some(host) if url.scheme() == "https" => host == "muse.ai" || host.ends_with(".muse.ai"),
        Some("127.0.0.1" | "localhost") => test_home_active && url.scheme() == "http",
        _ => false,
    }
}

#[derive(Debug, Clone)]
struct Entry {
    /// Base status from the page; never Stuck (derived) or Unknown
    /// (absence of an entry).
    status: AgentStatus,
    status_since: u64,
    /// Last time the page reported change (any signal except a
    /// quiet heartbeat). The stuck clock runs from here.
    last_change_at: u64,
    /// The derived stuck state was already pushed to the shell, so
    /// the monitor loop does not re-emit every tick.
    stuck_reported: bool,
    /// The derived waiting expiry was already pushed, same idea.
    waiting_expired_reported: bool,
}

impl Entry {
    fn view(&self, now: u64) -> (AgentStatus, Option<u64>) {
        if self.status == AgentStatus::WaitingApproval
            && now.saturating_sub(self.last_change_at) > WAITING_STALE_SECS
        {
            (AgentStatus::Unknown, None)
        } else if self.status == AgentStatus::Working
            && now.saturating_sub(self.last_change_at) > STUCK_AFTER_SECS
        {
            (
                AgentStatus::Stuck,
                Some(self.last_change_at + STUCK_AFTER_SECS),
            )
        } else {
            (self.status, Some(self.status_since))
        }
    }
}

/// Live radar state, memory only: after a restart every account is
/// unknown until its page reports again, which is the honest state.
#[derive(Debug, Default)]
pub struct Tracker {
    entries: HashMap<String, Entry>,
    usage: HashMap<String, (Option<u8>, Option<u64>)>,
}

impl Tracker {
    /// Apply one page signal for an account Rust already validated.
    /// Returns true when the shell-visible status changed and a
    /// fresh snapshot should be emitted.
    pub fn usage(&self, account_id: &str) -> (Option<u8>, Option<u64>) {
        self.usage.get(account_id).copied().unwrap_or((None, None))
    }

    pub fn apply(&mut self, account_id: &str, signal: PageSignal, now: u64) -> bool {
        if let PageSignal::Usage {
            weekly_used_pct,
            additional_millions,
            ..
        } = signal
        {
            // Partial scans merge, proven-absent halves clear:
            // `Unknown` (section not parsed this tick) must not
            // wipe the half already known, but `Absent` (a
            // complete scan proved the section is gone) must,
            // or an expired bonus ghosts forever.
            let prev = self.usage(account_id);
            let next = (
                weekly_used_pct.merge(prev.0),
                additional_millions.merge(prev.1),
            );
            let changed = prev != next;
            self.usage.insert(account_id.to_string(), next);
            return changed;
        }
        let before = self.view(account_id, now);
        let entry = self.entries.entry(account_id.to_string()).or_insert(Entry {
            status: AgentStatus::Unknown,
            status_since: now,
            last_change_at: now,
            stuck_reported: false,
            waiting_expired_reported: false,
        });
        let is_quiet = signal == PageSignal::WorkingQuiet;
        let next = match signal {
            PageSignal::Usage { .. }
            | PageSignal::VideoClip { .. }
            | PageSignal::VideoBlock { .. } => {
                unreachable!("handled by the caller, never radar state")
            }
            PageSignal::Idle => AgentStatus::Idle,
            PageSignal::Working | PageSignal::WorkingQuiet => AgentStatus::Working,
            PageSignal::WaitingApproval => AgentStatus::WaitingApproval,
            PageSignal::Done => AgentStatus::Done,
        };
        if entry.status != next {
            entry.status = next;
            entry.status_since = now;
            entry.last_change_at = now;
            entry.stuck_reported = false;
            entry.waiting_expired_reported = false;
        } else if !is_quiet {
            // Same status, but the page is visibly changing
            // (streaming heartbeat): the stuck clock restarts and
            // the working-since time is preserved.
            entry.last_change_at = now;
            entry.stuck_reported = false;
            entry.waiting_expired_reported = false;
        }
        self.view(account_id, now) != before
    }

    /// Shell-visible status for one account at `now`.
    pub fn view(&self, account_id: &str, now: u64) -> (AgentStatus, Option<u64>) {
        match self.entries.get(account_id) {
            Some(entry) => entry.view(now),
            None => (AgentStatus::Unknown, None),
        }
    }

    /// The user opened the account: a "done" badge has been seen,
    /// so it settles back to idle. Other statuses are untouched.
    pub fn mark_viewed(&mut self, account_id: &str, now: u64) {
        if let Some(entry) = self.entries.get_mut(account_id) {
            if entry.status == AgentStatus::Done {
                entry.status = AgentStatus::Idle;
                entry.status_since = now;
                entry.last_change_at = now;
            }
        }
    }

    /// Forget an account (slept, deleted, reset, backup import):
    /// a stale working entry must not resurrect as stuck on wake.
    pub fn forget(&mut self, account_id: &str) {
        self.entries.remove(account_id);
        self.usage.remove(account_id);
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.usage.clear();
    }

    /// True once per account when it newly crosses into derived
    /// stuck, so the monitor loop can push a snapshot at that
    /// moment instead of waiting for an unrelated event.
    pub fn take_newly_stuck(&mut self, now: u64) -> bool {
        let mut any = false;
        for entry in self.entries.values_mut() {
            if entry.view(now).0 == AgentStatus::Stuck && !entry.stuck_reported {
                entry.stuck_reported = true;
                any = true;
            }
        }
        any
    }

    /// True once per account when its waiting-approval status
    /// crosses into derived expiry, so the monitor loop pushes
    /// a snapshot and the inbox/badge clear without waiting for
    /// an unrelated event.
    /// True when the account's waiting status exists but has
    /// expired unproven. Bulk sleep / clean-up must still treat
    /// it as busy: expiry means "not re-proven", not "handled",
    /// and sleeping it would kill a possibly-live card.
    pub fn is_expired_waiting(&self, account_id: &str, now: u64) -> bool {
        self.entries.get(account_id).is_some_and(|entry| {
            entry.status == AgentStatus::WaitingApproval
                && entry.view(now).0 == AgentStatus::Unknown
        })
    }

    pub fn take_expired_waiting(&mut self, now: u64) -> bool {
        let mut any = false;
        for entry in self.entries.values_mut() {
            if entry.status == AgentStatus::WaitingApproval
                && entry.view(now).0 == AgentStatus::Unknown
                && !entry.waiting_expired_reported
            {
                entry.waiting_expired_reported = true;
                any = true;
            }
        }
        any
    }
}

/// Init script for account webviews. Classifies the page every two
/// seconds:
/// - waiting-approval: an enabled approve/allow + deny/reject
///   button pair (English or Indonesian; a handled card's
///   disabled buttons are history), or an explicit approval
///   phrase in a dialog/alert region. A lone word in chat
///   history is not enough — the pair/phrase requirement keeps
///   false positives down. Re-sent every 30s while up; Rust
///   expires it after WAITING_STALE_SECS without a re-proof.
/// - working: a visible Stop button, aria-busy, a progress bar, a
///   typing/streaming indicator, or a status region announcing
///   thinking/working. Required on two consecutive scans so a
///   page-load spinner never reads as agent work.
/// - done: busy was reported and then vanished on two consecutive
///   scans (one-scan flicker between tool calls is ignored).
/// - idle: none of the above and nothing was running.
///
/// While working, a heartbeat fires once a minute: `working` when
/// the DOM mutated since the previous heartbeat, `working-quiet`
/// when it did not. Only muse.ai pages (or the loopback smoke
/// home) run the script at all; Rust re-checks the host anyway.
pub fn init_script(video_nonce: &str) -> String {
    INIT_SCRIPT.replace("__VIDEO_NONCE__", video_nonce)
}

const INIT_SCRIPT: &str = r#"(function () {
  // Top frame + https only: on Windows init scripts run in
  // every subframe, and a Muse Space (same-origin host frame +
  // blob: document) must never be navigated by our signals or
  // scanned as the account page.
  if (window.top !== window.self) return;
  if (location.protocol !== 'https:' &&
      location.hostname !== '127.0.0.1' &&
      location.hostname !== 'localhost') return;
  var host = location.hostname.toLowerCase();
  var onMuse = host === 'muse.ai' || host.endsWith('.muse.ai');
  var onLoopback = host === '127.0.0.1' || host === 'localhost';
  if (!onMuse && !onLoopback) return;
  if (window.__museDeckAgentRadar) return;
  window.__museDeckAgentRadar = true;

// __MULTI_ATTACH_BEGIN__
// Bulk media attach: Muse's composer file input is
// single-mode, so attaching media meant one picker trip
// per file. On muse.ai only, arm multiple on media file
// inputs (accept empty, image/*, video/* or */*) right
// before the picker opens; single-purpose inputs (a
// specific document type) stay single. The page receives
// every picked file through its normal change event.
(function () {
  try {
    if (window.top !== window.self) return;
    var host = (location.hostname || '').toLowerCase();
    if (host !== 'muse.ai' &&
        host.slice(-8) !== '.muse.ai') return;
    var proto = window.HTMLInputElement &&
      window.HTMLInputElement.prototype;
    if (!proto || proto.__museDeckMultiAttach) return;
    function arm(el) {
      try {
        if (!el || el.type !== 'file') return;
        var accept = String(el.accept || '').toLowerCase();
        if (!accept || accept.indexOf('image/*') >= 0 ||
            accept.indexOf('video/*') >= 0 ||
            accept.indexOf('audio/*') >= 0 ||
            accept.indexOf('*/*') >= 0 ||
            /(^|,)\s*\.(png|jpe?g|gif|webp|heic|mp4|mov|webm|mp3|wav)(\s|,|$)/.test(accept)) {
          el.multiple = true;
        }
      } catch (e) {}
    }
    var origClick = proto.click;
    proto.click = function () {
      arm(this);
      return origClick.apply(this, arguments);
    };
    if (typeof proto.showPicker === 'function') {
      var origShowPicker = proto.showPicker;
      proto.showPicker = function () {
        arm(this);
        return origShowPicker.apply(this, arguments);
      };
    }
    document.addEventListener('click', function (event) {
      arm(event.target);
    }, true);
    Object.defineProperty(proto, '__museDeckMultiAttach', {
      value: true
    });
  } catch (e) {}
})();
// __MULTI_ATTACH_END__

  var APPROVE = /^(approve|allow|accept|setujui|izinkan|terima)\b/;
  var DENY = /^(deny|reject|decline|tolak|batalkan)\b/;
  var STOP = /^(stop|stop generating|berhenti|hentikan)\b/;
  var APPROVAL_PHRASE = /(waiting for (your )?approval|needs? your approval|approval required|menunggu persetujuan|perlu persetujuan|membutuhkan persetujuan)/;
  var BUSY_PHRASE = /^(thinking|working|generating|berpikir|bekerja)\b/;

  var lastSent = null;
  var wasBusy = false;
  var pendingWorking = 0;
  var pendingNone = 0;
  var lastMutation = Date.now();
  var lastScanAt = 0;
  var lastHeartbeat = 0;
  var lastWaitingSentAt = 0;
  var mutationAtHeartbeat = 0;

  var usageTimer = null;
  try {
    new MutationObserver(function (records) {
      lastMutation = Date.now();
      // Video ledger: remember added <video> elements (a clip
      // can appear and leave between scans) and flag added
      // text mentioning video for a block-phrase check. Cheap
      // marker first; the text scan itself is gated below.
      for (var vr = 0; vr < records.length && vr < 20; vr++) {
        var vnodes = records[vr].addedNodes || [];
        for (var vn = 0; vn < vnodes.length && vn < 10; vn++) {
          var vnode = vnodes[vn];
          try {
            if (vnode.nodeName === 'VIDEO') queueVideo(vnode);
            else if (vnode.querySelectorAll) {
              var found = vnode.querySelectorAll('video');
              for (var vf = 0; vf < found.length && vf < 10; vf++) {
                queueVideo(found[vf]);
              }
            }
          } catch (e) {}
          var vtext = vnode.textContent || '';
          if (vtext.length > 20000) vtext = vtext.slice(0, 20000);
          if (/(video|额度|上限|한도)/i.test(vtext) && /(limit|batas|quota|kuota|额度|上限|한도|giới hạn|hạn mức|exhausted)/i.test(vtext)) {
            blockCheckPending = true;
          }
        }
      }
      // The Usage screen is inserted into the page (settings
      // overlay) and its numbers often fill in a beat later.
      // A 2s interval alone misses an open-glance-close visit,
      // so a mutation whose added text talks about usage
      // schedules a prompt usage-only scan. The marker check
      // keeps streaming chat mutations (the common case) from
      // paying for a body-text scan.
      if (usageTimer !== null || typeof setTimeout !== 'function') return;
      for (var r = 0; r < records.length && r < 20; r++) {
        var nodes = records[r].addedNodes || [];
        for (var n = 0; n < nodes.length && n < 10; n++) {
          var added = nodes[n].textContent || '';
          if (added.length > 20000) added = added.slice(0, 20000);
          if (/(weekly|mingguan|additional tokens|token tambahan|never expires)/i
              .test(added)) {
            usageTimer = setTimeout(function () {
              usageTimer = null;
              try { scanUsage(true); } catch (e) {}
            }, 300);
            return;
          }
        }
      }
    }).observe(document.documentElement, {
      subtree: true, childList: true, characterData: true
    });
  } catch (e) {}

  function visible(el) {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    // A handled approval card stays in the transcript with its
    // buttons disabled; that pair is history, not a live prompt.
    if (el.disabled) return false;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') {
      return false;
    }
    var style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' &&
      Number(style.opacity) !== 0;
  }

  function label(el) {
    var raw = (el.getAttribute && (el.getAttribute('aria-label') ||
      el.getAttribute('title'))) || el.innerText || el.textContent || '';
    return raw.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function classify() {
    var approve = false, deny = false, stop = false;
    var buttons = document.querySelectorAll('button, [role="button"]');
    // Newest 400, not first 400: Stop and the live approval
    // pair sit at the END of a long transcript. Scanning the
    // head missed both, so a working agent read as done
    // (sticky) and a waiting card never showed.
    var startAt = Math.max(0, buttons.length - 400);
    for (var i = startAt; i < buttons.length; i++) {
      // Label first (cheap-ish text), layout/style only for a
      // button whose label could matter; stop as soon as the
      // approval pair is proven -- the rest of the transcript
      // cannot change that verdict.
      var text = label(buttons[i]);
      if (!text || text.length > 40) continue;
      var isApprove = APPROVE.test(text);
      var isDeny = DENY.test(text);
      var isStop = STOP.test(text);
      if (!isApprove && !isDeny && !isStop) continue;
      if (!visible(buttons[i])) continue;
      if (isApprove) approve = true;
      if (isDeny) deny = true;
      if (isStop) stop = true;
      if (approve && deny) return 'waiting-approval';
    }
    if (approve && deny) return 'waiting-approval';
    var dialogs = document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [role="alert"]');
    // Newest dialogs first for the same reason: the live
    // approval dialog is appended after the transcript.
    for (var d = dialogs.length - 1, seen = 0;
         d >= 0 && seen < 20; d--, seen++) {
      if (!visible(dialogs[d])) continue;
      var body = (dialogs[d].innerText || '').slice(0, 2000).toLowerCase();
      if (APPROVAL_PHRASE.test(body)) return 'waiting-approval';
    }
    if (stop) return 'working';
    var busy = document.querySelectorAll(
      '[aria-busy="true"], [role="progressbar"], [data-streaming="true"], ' +
      '[class*="typing-indicator"], [class*="streaming-indicator"]');
    for (var b = 0; b < busy.length && b < 50; b++) {
      if (visible(busy[b])) return 'working';
    }
    var statuses = document.querySelectorAll('[role="status"]');
    for (var s = 0; s < statuses.length && s < 20; s++) {
      if (visible(statuses[s]) && BUSY_PHRASE.test(label(statuses[s]))) {
        return 'working';
      }
    }
    return null;
  }

  function send(token) {
    if (token === lastSent) return;
    lastSent = token;
    if (token === 'working') {
      lastHeartbeat = Date.now();
      mutationAtHeartbeat = lastMutation;
    }
    location.assign('/__muse-deck-agent/' + token);
  }

  var lastUsage = null;
  var lastUsageSentAt = 0;
  // Halves seen so far in this page session: a number, 'none'
  // (a complete scan proved that section is gone), or null
  // (never seen). A scan that parses only one section (the
  // other still loading) sends the merged pair, so a partial
  // read never erases the other half — but a proven-absent
  // section clears it instead of ghosting forever.
  var seenWeekly = null;
  var seenAdditional = null;
  var seenWeeklyReset = null;
  // Per-webview nonce (video signals + reset date).
  var VIDEO_NONCE = '__VIDEO_NONCE__';
  // When each half was first proven absent in the current
  // unbroken run of complete scans. Absence is only sent
  // after it holds for 2s: a section that is merely still
  // loading fills in within that window and cancels the proof
  // instead of flickering the row to cleared and back.
  var absentSince = [null, null];

  function parseAmount(raw, unit) {
    // "1,5B" (comma decimal) vs "1,000,000" / "1.000.000"
    // (thousands groups). Indonesian units: miliar = B,
    // juta = M, ribu = K. No unit = a raw token count.
    var clean = /^\d{1,3}([.,]\d{3})+$/.test(raw)
      ? raw.replace(/[.,]/g, '')
      : raw.replace(',', '.');
    var u = (unit || '').toLowerCase();
    var mult = (u === 'b' || u === 'miliar') ? 1000
      : (u === 'm' || u === 'juta') ? 1
      : (u === 'k' || u === 'ribu') ? 0.001 : 0.000001;
    // Floor, never round: the row must not claim more bonus
    // than the screen showed (999.6M is not 1B).
    var value = Math.floor(parseFloat(clean) * mult);
    return value >= 0 && value <= 1000000 ? value : null;
  }

  // Weekly TOKEN reset date (EN/ID) from Usage screen text.
  // Twin of parseWeeklyResetText in src/video-ledger.ts;
  // shared WEEKLY_RESET_VECTORS. Ambiguous/past/far dates
  // are rejected, never guessed. This date is the token
  // reset, not a video reopen promise.
  function parseWeeklyReset(text, nowMs) {
    var MONTHS = {
      jan:0, january:0, januari:0, feb:1, february:1,
      februari:1, mar:2, march:2, maret:2, apr:3, april:3,
      may:4, mei:4, jun:5, june:5, juni:5, jul:6, july:6,
      juli:6, aug:7, august:7, agu:7, ags:7, agustus:7,
      sep:8, sept:8, september:8, oct:9, october:9, okt:9,
      oktober:9, nov:10, november:10, dec:11, december:11,
      des:11, desember:11
    };
    var MONTH_RE = Object.keys(MONTHS).sort(function (a, b) {
      return b.length - a.length;
    }).join('|');
    var DAY_MS = 86400000;
    function candidate(year, month, day, hour, minute, now) {
      if (day < 1 || day > 31 || month < 0 || month > 11) {
        return null;
      }
      if (hour !== null && (hour > 23 || minute > 59)) {
        return null;
      }
      function build(y) {
        return new Date(y, month, day, hour || 0,
          hour === null ? 0 : minute);
      }
      function valid(d) {
        return d.getMonth() === month && d.getDate() === day;
      }
      var today = new Date(now.getFullYear(), now.getMonth(),
        now.getDate());
      var latest = now.getTime() + 8 * DAY_MS + 300000;
      var floor = hour === null ? today.getTime()
        : now.getTime() - 300000;
      if (year !== null) {
        var d = build(year);
        return valid(d) && d.getTime() >= floor &&
          d.getTime() <= latest ? d.getTime() : null;
      }
      var years = [now.getFullYear(), now.getFullYear() + 1];
      for (var i = 0; i < years.length; i++) {
        var cand = build(years[i]);
        if (valid(cand) && cand.getTime() >= floor &&
            cand.getTime() <= latest) {
          return cand.getTime();
        }
      }
      return null;
    }
    var lower = ' ' + String(text || '').toLowerCase()
      .replace(/\s+/g, ' ') + ' ';
    var anchorRe = /weekly[^.]{0,40}?\bresets?\b|mingguan[^.]{0,40}?\b(?:diatur ulang|reset)\b|\bresets?\b[^.]{0,40}?\bweekly\b|\b(?:diatur ulang|reset)\b[^.]{0,40}?\bmingguan\b/g;
    var anchor = anchorRe.exec(lower);
    if (!anchor) return null;
    var after = lower.slice(anchor.index + anchor[0].length);
    var tail = /^\s*(?:on|pada|tanggal|at|:|-|in|dalam|tomorrow|besok|today|hari ini|\d)/
      .test(after)
      ? after
      : lower.slice(anchor.index)
          .replace(/^.*?\b(?:resets?|diatur ulang)\b/, '');
    var now = new Date(nowMs);
    var body = tail
      .replace(/^\s*(?:on|pada(?:\s+tanggal)?|tanggal|at|:|-)\s+/, '')
      .replace(/^\s+/, '');
    var m;
    if ((m = /^(?:in|dalam)\s+(\d{1,3})\s+(days?|hari|hours?|jam|minutes?|menit)\b/.exec(body))) {
      var n = Number(m[1]);
      var unit = /^(day|hari)/.test(m[2]) ? DAY_MS
        : /^(hour|jam)/.test(m[2]) ? 3600000 : 60000;
      var at = nowMs + n * unit;
      return n > 0 && at <= nowMs + 8 * DAY_MS ? at : null;
    }
    if (/^(tomorrow|besok)\b/.test(body)) {
      return new Date(now.getFullYear(), now.getMonth(),
        now.getDate() + 1).getTime();
    }
    if (/^(today|hari ini)\b/.test(body)) {
      return new Date(now.getFullYear(), now.getMonth(),
        now.getDate()).getTime();
    }
    function timeOf(rest) {
      var tm = /^\s*,?\s*(?:at|pukul|jam)?\s*(\d{1,2})[:.](\d{2})\s*(am|pm)?\b/
        .exec(rest);
      if (!tm) return [null, 0];
      var hour = Number(tm[1]);
      if (tm[3]) {
        if (hour < 1 || hour > 12) return null;
        if (tm[3] === 'pm' && hour !== 12) hour += 12;
        if (tm[3] === 'am' && hour === 12) hour = 0;
      }
      return [hour, Number(tm[2])];
    }
    if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2})(?::\d{2})?(z|[+-]\d{2}:?\d{2})?)?\b/.exec(body))) {
      if (m[6]) {
        var parsed = Date.parse(m[0].replace(' ', 'T'));
        return isFinite(parsed) &&
          parsed >= nowMs - 300000 &&
          parsed <= nowMs + 8 * DAY_MS + 300000
          ? parsed : null;
      }
      var timed = m[4] !== undefined;
      return candidate(Number(m[1]), Number(m[2]) - 1,
        Number(m[3]), timed ? Number(m[4]) : null,
        timed ? Number(m[5]) : 0, now);
    }
    var monthFirst = new RegExp('^(' + MONTH_RE +
      ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b');
    if ((m = monthFirst.exec(body))) {
      var t1 = timeOf(body.slice(m[0].length));
      if (!t1) return null;
      return candidate(m[3] ? Number(m[3]) : null,
        MONTHS[m[1]], Number(m[2]), t1[0], t1[1], now);
    }
    var dayFirst = new RegExp('^(\\d{1,2})(?:st|nd|rd|th)?\\s+(' +
      MONTH_RE + ')\\.?(?:,?\\s+(\\d{4}))?\\b');
    if ((m = dayFirst.exec(body))) {
      var t2 = timeOf(body.slice(m[0].length));
      if (!t2) return null;
      return candidate(m[3] ? Number(m[3]) : null,
        MONTHS[m[2]], Number(m[1]), t2[0], t2[1], now);
    }
    if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(body))) {
      var a = Number(m[1]), b = Number(m[2]);
      if (a <= 12 && b <= 12 && a !== b) return null;
      var day = a > 12 ? a : b;
      var month = a > 12 ? b : a;
      var t3 = timeOf(body.slice(m[0].length));
      if (!t3) return null;
      return candidate(Number(m[3]), month - 1, day,
        t3[0], t3[1], now);
    }
    return null;
  }

  // Parse one candidate text (a dialog, or the body). Returns
  // [weeklyUsedPct, additionalMillions, weeklyAbsent,
  // additionalAbsent]. A half is absent only when this
  // candidate is the complete, untruncated text (`bounded`),
  // the other half parsed (proving this really is the Usage
  // screen), and this half's section is nowhere in the text.
  // A label with an unparsed amount is partial, never absent.
  // The real screen reads e.g. "Free plan / Weekly limit resets
  // on Oct 30 / 3% used / Additional tokens / Never expires /
  // 0% used (1B tokens left)"; Indonesian builds use mingguan /
  // terpakai / token tambahan / sisa. Section slicing matters:
  // the additional section has its own "% used", which a loose
  // weekly regex happily steals when the weekly number is
  // absent or further away than the search window.
  function parseUsage(text, bounded) {
    if (!text) return [null, null, false, false, null];
    // Context gate: a chat merely mentioning "weekly limit …
    // 50% used … additional tokens" must not persist as usage.
    // The real screen always pairs its sections with a reset
    // or never-expires line; require that shape.
    var screenShape =
      /(weekly limit resets|never expires|batas mingguan|tidak pernah kedaluwarsa)/i
        .test(text) ||
      (/(weekly|mingguan)/i.test(text) &&
        /(additional tokens|token tambahan|referral bonus|bonus referral)/i
          .test(text) &&
        /(resets|diatur ulang|expires|kedaluwarsa)/i.test(text));
    if (!screenShape) return [null, null, false, false, null];
    var weekly = null, additional = null;
    var addLabel = text.search(
      /(additional tokens|token tambahan|referral(?: bonus)?|bonus (?:tokens|token|referral))/i);
    var weekAt = text.search(/(weekly|mingguan)/i);
    if (weekAt >= 0) {
      var wEnd = addLabel > weekAt ? addLabel : text.length;
      // Percent may sit just before the label ("3% used ·
      // weekly limit"), so keep a short look-behind.
      var slice = text.slice(Math.max(0, weekAt - 80),
        Math.min(wEnd, weekAt + 240));
      var used = slice.match(
        /(\d{1,3}(?:[.,]\d+)?)\s*%\s*(used|terpakai|digunakan)/i) ||
        slice.match(
          /(?:used|terpakai|menggunakan)[\s\S]{0,30}?(\d{1,3}(?:[.,]\d+)?)\s*%/i);
      var left = slice.match(
        /(\d{1,3}(?:[.,]\d+)?)\s*%\s*(left|remaining|tersisa|sisa)/i) ||
        slice.match(
          /(?:sisa|tersisa)[\s\S]{0,20}?(\d{1,3}(?:[.,]\d+)?)\s*%/i);
      var pct = used ? parseFloat(used[1].replace(',', '.'))
        : left ? 100 - parseFloat(left[1].replace(',', '.')) : null;
      if (pct !== null && pct >= 0 && pct <= 100) {
        // Ceil the used percent (= floor the remaining the row
        // shows): 97.6% left must display 97, never 98.
        weekly = Math.ceil(pct);
      }
    }
    if (addLabel >= 0) {
      var aSlice = text.slice(addLabel, addLabel + 240);
      // Amount inside the section, skipping its "% used": the
      // amount must carry a unit, the word token(s), or a
      // left/remaining marker, so a stray date digit or the
      // percent itself never reads as a balance.
      var am = aSlice.match(
        /([\d][\d.,]*)\s*(miliar|juta|ribu|[BMK])\s*(?:tokens?|token)?\s*(?:left|remaining|tersisa)?/i) ||
        aSlice.match(
          /([\d][\d.,]*)\s*(?:tokens?|token)\s*(left|remaining|tersisa)/i) ||
        aSlice.match(
          /(?:sisa|tersisa|left|remaining)[\s\S]{0,20}?([\d][\d.,]*)\s*(miliar|juta|ribu|[BMK])?\s*(?:tokens?|token)/i);
      if (am && !/^\d{1,3}%/.test(aSlice.slice(am.index))) {
        additional = parseAmount(am[1],
          /^(miliar|juta|ribu|[BMK])$/i.test(am[2] || '') ? am[2] : '');
      }
    }
    if (additional === null) {
      // Amount before its label: "6B additional tokens left",
      // "sisa 1B token".
      var bm = text.match(
        /([\d][\d.,]*)\s*(miliar|juta|ribu|[BMK])\s*(?:additional|referral|bonus|tambahan)?\s*(?:tokens?|token)\s*(left|remaining|tersisa)/i) ||
        text.match(
          /(?:sisa|tersisa)\s*([\d][\d.,]*)\s*(miliar|juta|ribu|[BMK])?\s*(?:tokens?|token)/i);
      if (bm) additional = parseAmount(bm[1], bm[2] || '');
    }
    return [weekly, additional,
      !!(bounded && weekly === null && weekAt < 0 &&
        additional !== null),
      !!(bounded && additional === null && addLabel < 0 &&
        weekly !== null &&
        !/(additional|tambahan|referral|bonus)/i.test(text)),
      parseWeeklyReset(text, Date.now())];
  }

  function usageDialogCandidates() {
    // The Usage screen is a dialog appended after the chat in
    // the DOM: scanning only the body head misses it behind a
    // long transcript. Every dialog is a candidate (an invite
    // dialog mentioning referral must not shadow the real
    // Usage dialog).
    // Each candidate carries whether it is the complete text:
    // a truncated candidate can find a section but can never
    // prove one is gone (it may sit in the cut-out middle).
    var out = [];
    var dialogs = document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"]');
    for (var d = 0; d < dialogs.length && d < 20; d++) {
      var dt = dialogs[d].innerText || '';
      if (dt) out.push([dt.slice(0, 20000), dt.length <= 20000]);
    }
    return out;
  }

  function usageBodyCandidate() {
    // Whole-body innerText is the most expensive read on a
    // long transcript, so it is only paid when the dialogs
    // did not already yield both halves (see scanUsage).
    var text = (document.body && document.body.innerText) || '';
    if (!text) return null;
    return text.length > 40000
      ? [text.slice(0, 20000) + '\n' + text.slice(-20000), false]
      : [text, true];
  }

  var lastUsageScanAt = 0;
  function scanUsage(force) {
    // Interval scans gate to 10s: usage numbers move slowly,
    // and the body-text read below is the priciest thing the
    // radar does. The mutation observer forces a prompt scan
    // when usage wording is inserted, so an open-glance-close
    // visit is still caught.
    var gateNow = Date.now();
    if (!force && gateNow - lastUsageScanAt < 10000) return false;
    lastUsageScanAt = gateNow;
    // Honest source: the account's own Usage screen text only.
    // Absent text = no signal; the shell shows how to reveal
    // it instead of inventing numbers. Returns true when it
    // navigated: the caller must not send another signal in
    // the same tick, because a second location.assign
    // overwrites the first in the webview and lastUsage would
    // then suppress every resend — the usage signal was lost
    // forever when an account opened or woke directly on the
    // Usage screen.
    var best = [null, null];
    var bestReset = null;
    var absent = [false, false];
    var candidates = usageDialogCandidates();
    var bodyTried = false;
    for (var c = 0; c < candidates.length; c++) {
      var parsed = parseUsage(candidates[c][0], candidates[c][1]);
      if (bestReset === null && parsed[4]) bestReset = parsed[4];
      if (parsed[0] !== null && parsed[1] !== null) {
        best = [parsed[0], parsed[1]];
        absent = [false, false];
        break;
      }
      if (best[0] === null && parsed[0] !== null) best[0] = parsed[0];
      if (best[1] === null && parsed[1] !== null) best[1] = parsed[1];
      // A section found in any candidate beats an absence
      // proof from another; the present check below enforces
      // that, so proofs may simply accumulate here.
      if (parsed[2]) absent[0] = true;
      if (parsed[3]) absent[1] = true;
      // Dialogs exhausted without both halves: pay for the
      // body read once, as the last candidate.
      if (c === candidates.length - 1 && !bodyTried &&
          (best[0] === null || best[1] === null)) {
        bodyTried = true;
        var bodyCandidate = usageBodyCandidate();
        if (bodyCandidate) candidates.push(bodyCandidate);
      }
    }
    if (candidates.length === 0) {
      var onlyBody = usageBodyCandidate();
      if (onlyBody) {
        var bodyParsed = parseUsage(onlyBody[0], onlyBody[1]);
        best = [bodyParsed[0], bodyParsed[1]];
        absent = [bodyParsed[2], bodyParsed[3]];
        bestReset = bodyParsed[4];
      }
    }
    if (best[0] === null && best[1] === null && !bestReset) {
      // Usage screen closed (or never opened): forget the last
      // token so reopening Usage resends even the same values.
      // One lost signal must not mute the account for the
      // whole page session. An unconfirmed absence proof dies
      // with the screen: it must be re-proven on reopen.
      lastUsage = null;
      absentSince = [null, null];
      return false;
    }
    var now = Date.now();
    for (var i = 0; i < 2; i++) {
      if (best[i] !== null) {
        absent[i] = false;
        absentSince[i] = null;
      } else if (absent[i]) {
        if (absentSince[i] === null) absentSince[i] = now;
        // Not yet sustained: still a partial scan, merge.
        if (now - absentSince[i] < 2000) absent[i] = false;
      } else {
        // Screen up but this half neither parsed nor proven
        // absent (label present, amount loading, truncated):
        // any earlier proof run is broken.
        absentSince[i] = null;
      }
    }
    if (best[0] !== null) seenWeekly = best[0];
    else if (absent[0]) seenWeekly = 'none';
    if (best[1] !== null) seenAdditional = best[1];
    else if (absent[1]) seenAdditional = 'none';
    if (bestReset) seenWeeklyReset = bestReset;
    var token = 'usage-w' +
      (seenWeekly === null ? 'x' : seenWeekly === 'none' ? 'n' : seenWeekly) +
      '-a' +
      (seenAdditional === null ? 'x'
        : seenAdditional === 'none' ? 'n' : seenAdditional) +
      '-r' + (seenWeeklyReset
        ? Math.floor(seenWeeklyReset / 1000) : 'x') +
      '-' + VIDEO_NONCE;
    // Same values still on screen: resend at most every 30s,
    // in case the first signal was dropped on the floor (the
    // Rust side dedupes and only emits on a real change).
    if (token === lastUsage && now - lastUsageSentAt < 30000) return false;
    lastUsage = token;
    lastUsageSentAt = now;
    location.assign('/__muse-deck-agent/' + token);
    return true;
  }

  // ---- video ledger probe ----
  // Clips: first scan seeds a baseline of seen srcs WITHOUT
  // recording (history is not new usage); a chat switch
  // reseeds. Keyed by src only — a duration metadata update
  // on the same src never recounts. A clip lazy-loaded while
  // the user is scrolled up is history too: seeded only. A
  // blob: remount (new blob src, same duration+dimensions,
  // original element gone) dedupes instead of recounting.
  // Block phrases: baseline counts per window (body tail and
  // dialogs separately) seed silently on first scan, chat
  // switch and reload; only a count increase after baseline,
  // or a dialog/alert appearing after baseline, reports —
  // with the total count, so native suppression after a
  // manual reset can tell history from a new occurrence.
  // Signals carry the per-webview nonce from this closure;
  // the page cannot read it, so it cannot forge a clip/block
  // by navigating to a guessed signal path.
  var videoBaseline = false;
  var videoSettleScans = 0;
  var videoHref = location.pathname || location.href;
  var seenVideoSrcs = [];
  var videoFingerprints = [];
  var pendingVideos = [];
  var readyClips = [];
  var drainTimer = null;
  var blockCheckPending = false;
  var lastBlockScanAt = 0;
  var blockBaseline = { body: {}, dialog: {} };
  var blockSent = { body: {}, dialog: {} };

  function queueVideo(el) {
    if (pendingVideos.length >= 30) return;
    for (var i = 0; i < pendingVideos.length; i++) {
      if (pendingVideos[i].el === el) return;
    }
    var wasScrolled = false;
    try { wasScrolled = scrolledUp(el); } catch (e) {}
    pendingVideos.push({
      el: el, since: Date.now(), scrolled: wasScrolled
    });
  }

  function videoInfo(el) {
    var src = el.currentSrc || el.src || '';
    if (!src) return null;
    var dur = el.duration;
    var known = typeof dur === 'number' && isFinite(dur) &&
      dur > 0 && dur <= 3600;
    return {
      src: src,
      fpDur: known ? String(Math.round(dur * 10) / 10) : null,
      part: known ? String(Math.max(1, Math.round(dur))) : 'n',
      settled: dur === Infinity ||
        (typeof dur === 'number' && isFinite(dur) && dur > 3600),
      width: el.videoWidth || 0,
      height: el.videoHeight || 0
    };
  }

  function rememberSrc(src) {
    if (seenVideoSrcs.indexOf(src) < 0) {
      seenVideoSrcs.push(src);
      if (seenVideoSrcs.length > 500) seenVideoSrcs.shift();
    }
  }

  function fingerprintOf(info) {
    // Real dimensions only: a 0x0 fingerprint matches every
    // clip of that duration and dedupes genuine generations.
    if (!info.fpDur || !info.width || !info.height) return null;
    return info.fpDur + 'x' + info.width + 'x' + info.height;
  }

  function rememberFingerprint(info) {
    var fp = fingerprintOf(info);
    if (!fp) return;
    for (var i = 0; i < videoFingerprints.length; i++) {
      if (videoFingerprints[i].fp === fp &&
          videoFingerprints[i].src === info.src) {
        videoFingerprints[i].at = Date.now();
        return;
      }
    }
    videoFingerprints.push({ fp: fp, src: info.src, at: Date.now() });
    if (videoFingerprints.length > 200) videoFingerprints.shift();
  }

  // Scrolled up in the chat scroller = reading history; a
  // clip appearing there is lazy-loaded history, not a fresh
  // generation. No scrollable ancestor (dialog/preview) or
  // near the bottom counts as live.
  function scrolledUp(el) {
    var node = el.parentElement;
    for (var hop = 0; node && hop < 14; hop++) {
      if (node.scrollHeight > node.clientHeight + 240) {
        var overflow = '';
        try {
          overflow = getComputedStyle(node).overflowY || '';
        } catch (e) {}
        if (!overflow || overflow === 'auto' ||
            overflow === 'scroll' || overflow === 'overlay') {
          return node.scrollTop + node.clientHeight <
            node.scrollHeight - 400;
        }
      }
      node = node.parentElement;
    }
    var root = document.scrollingElement || document.documentElement;
    if (root && root.scrollHeight > root.clientHeight + 240) {
      return root.scrollTop + root.clientHeight <
        root.scrollHeight - 400;
    }
    return false;
  }

  // Block phrase counts, EN + ID + zh/ja/ko/vi: limit phrasing with its
  // rolling window nearest to it (twin of parseVideoBlockText
  // in src/video-ledger.ts; shared vectors). Body text also
  // needs a reached/exceeded word near the phrase, so quoting
  // it in chat never blocks; dialogs/alerts are authoritative.
  var LIMIT_RE =
    /video (?:generation )?limit\b|video (?:generation )?quota\b|quota video\b|kuota video\b|limit (?:on|for) videos?\b|limit video\b|batas (?:pembuatan )?video\b|video[^.]{0,20}?batas\b|video_daily_budget_exhausted|视频额度|影片額度|视频生成上限|影片生成上限|视频上限|影片上限|本周额度|本週額度|動画生成上限|動画上限|동영상 생성 한도|비디오 생성 한도|giới hạn (?:tạo )?video|hạn mức (?:tạo )?video/g;
  var WINDOW_RE =
    /\b(?:last|past) (?:7 days|1 week|week)\b|\bweekly\b|\b7 hari terakhir\b|\bdalam 7 hari\b|\bseminggu terakhir\b|\bdalam seminggu\b|\b1 minggu terakhir\b|\bdalam 1 minggu\b|\b7 hari\b|\bmingguan\b|本周|本週|每周|每週|週間|주간|hàng tuần|\b(?:last|past) (?:24 hours|1 day|day)\b|\bdaily\b|\b24 jam terakhir\b|\bdalam 24 jam\b|\b1 hari terakhir\b|\bsehari terakhir\b|\bdalam (?:1 hari|sehari)\b|\b24 jam\b|\bharian\b|每天|每日|24時間|_daily_|\b(?:last|past) (?:1 hour|hour)\b|\bhourly\b|\b1 jam terakhir\b|\bdalam 1 jam\b|\bsejam terakhir\b|\bdalam sejam\b|\b1 jam\b|每小时/g;
  var REACHED_RE =
    /(reached|exceeded|exhausted|hit (the|your)|tercapai|mencapai|kena batas|melebihi|melampaui|habis|已用完|已達|达到|達到|上限|達しました|한도|đã đạt)/;

  function windowHoursOf(text) {
    if (/7 days|week|weekly|7 hari|seminggu|1 minggu|mingguan|本周|本週|每周|每週|週間|주간|tuần/.test(text)) return 168;
    if (/24 hours|day|daily|24 jam|1 hari|sehari|harian|每天|每日|24時間/.test(text)) return 24;
    return 1;
  }

  function countBlockPhrasesIn(text, needReached, counts) {
    var lower = ' ' + String(text || '').toLowerCase()
      .replace(/\s+/g, ' ') + ' ';
    var windows = [];
    var m;
    WINDOW_RE.lastIndex = 0;
    while ((m = WINDOW_RE.exec(lower)) !== null) {
      windows.push({
        start: m.index, end: m.index + m[0].length,
        hours: windowHoursOf(m[0])
      });
    }
    if (!windows.length) return;
    LIMIT_RE.lastIndex = 0;
    while ((m = LIMIT_RE.exec(lower)) !== null) {
      var limit = { start: m.index, end: m.index + m[0].length };
      var best = null;
      for (var i = 0; i < windows.length; i++) {
        var gap = Math.max(0,
          Math.max(limit.start, windows[i].start) -
          Math.min(limit.end, windows[i].end));
        if (gap <= 80 && (!best || gap < best.gap)) {
          best = { hours: windows[i].hours, gap: gap, end: Math.max(limit.end, windows[i].end) };
        }
      }
      if (!best) continue;
      if (/(?:\b(?:not|never|tidak|belum|bukan)\b|n['’]t\b)[^.]{0,40}$/.test(
          lower.slice(Math.max(0, limit.start - 48),
            limit.start))) {
        continue;
      }
      if (/^\s*(?:belum|tidak|not yet)\b/.test(
          lower.slice(best.end, best.end + 40))) {
        continue;
      }
      if (needReached && !REACHED_RE.test(lower.slice(
          Math.max(0, limit.start - 80), limit.end + 160))) {
        continue;
      }
      counts[best.hours] = (counts[best.hours] || 0) + 1;
    }
  }

  function countBlockPhrases() {
    var counts = { body: {}, dialog: {} };
    var dialogs = document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], [role="alert"]');
    var dialogTexts = [];
    for (var d = 0; d < dialogs.length && d < 20; d++) {
      // Hidden dialogs never mark.
      if (dialogs[d].getClientRects &&
          !dialogs[d].getClientRects().length) continue;
      var dtext = (dialogs[d].innerText || '').slice(0, 4000);
      if (!dtext) continue;
      dialogTexts.push(dtext);
      countBlockPhrasesIn(dtext, false, counts.dialog);
    }
    var body = (document.body && document.body.innerText) || '';
    // Dialog text also sits inside body innerText: subtract
    // it so one occurrence counts once, not twice.
    for (var dt = 0; dt < dialogTexts.length; dt++) {
      var dat = body.indexOf(dialogTexts[dt].trim());
      if (dat >= 0 && dialogTexts[dt].trim().length >= 8) {
        body = body.slice(0, dat) + ' ' +
          body.slice(dat + dialogTexts[dt].trim().length);
      }
    }
    // A composer draft quoting the phrase is the user typing,
    // not Muse blocking: subtract one copy of each draft.
    try {
      var drafts = document.querySelectorAll(
        'textarea, [contenteditable="true"]');
      for (var c = 0; c < drafts.length && c < 5; c++) {
        var draft = drafts[c].value || drafts[c].innerText || '';
        draft = String(draft).trim();
        if (draft.length >= 8) {
          var at = body.indexOf(draft);
          if (at >= 0) {
            body = body.slice(0, at) + ' ' +
              body.slice(at + draft.length);
          }
        }
      }
    } catch (e) {}
    // Newest messages only: deep history never counts, and
    // scroll-up lazy loads land above this tail.
    countBlockPhrasesIn(body.slice(-6000), true, counts.body);
    return counts;
  }

  function seedVideoBaseline() {
    pendingVideos = [];
    // readyClips survive a chat switch: a clip already proven
    // new in the previous chat still records.
    var videos = document.querySelectorAll('video');
    var startAt = Math.max(0, videos.length - 100);
    for (var i = startAt; i < videos.length; i++) {
      var info = videoInfo(videos[i]);
      if (!info) continue;
      rememberSrc(info.src);
      rememberFingerprint(info);
    }
    blockBaseline = countBlockPhrases();
    blockSent = { body: {}, dialog: {} };
    lastBlockScanAt = Date.now();
    // History renders in stages: the first scan may hold
    // only part of it and later scans surface older clips
    // near the bottom, which counted as a false generation
    // (2027-01-01). Always re-seed 2 more scans, empty or
    // not, so async history + late metadata seed silently.
    if (videoSettleScans < 2) {
      videoSettleScans += 1;
      return;
    }
    videoSettleScans = 0;
    videoBaseline = true;
  }

  function scheduleDrain() {
    if (!readyClips.length || drainTimer !== null ||
        typeof setTimeout !== 'function') return;
    drainTimer = setTimeout(function () {
      drainTimer = null;
      try { scanVideo(); } catch (e) {}
    }, 400);
  }

  function drainReadyClip() {
    if (!readyClips.length) return false;
    var part = readyClips.shift();
    var secs = part === 'n' ? 'n'
      : (Number(part) >= 1 && Number(part) <= 3600 ? part : 'n');
    location.assign('/__muse-deck-agent/video-clip-' + secs +
      '-' + VIDEO_NONCE);
    scheduleDrain();
    return true;
  }

  function scanVideo() {
    // Chat switch: the other chat's clips and block phrases
    // are history again — reseed both baselines.
    var videoPath = location.pathname || location.href;
    if (videoPath !== videoHref) {
      videoHref = videoPath;
      videoBaseline = false;
      videoSettleScans = 0;
    }
    if (!videoBaseline) {
      seedVideoBaseline();
      return drainReadyClip();
    }
    // Block check on mutation flag, plus a slow periodic
    // recount in case a mutation batch was capped away.
    var nowMs = Date.now();
    if (blockCheckPending || nowMs - lastBlockScanAt >= 15000) {
      blockCheckPending = false;
      lastBlockScanAt = nowMs;
      var counts = countBlockPhrases();
      var windows = [1, 24, 168];
      var reportHours = 0;
      var reportCount = 0;
      for (var w = 0; w < windows.length; w++) {
        var hours = windows[w];
        var body = counts.body[hours] || 0;
        var dialog = counts.dialog[hours] || 0;
        // High-water mark: a phrase that vanishes
        // (virtualization/tail window) and returns is the
        // same history, never a new occurrence.
        var bodyNew = body > Math.max(
          blockBaseline.body[hours] || 0, blockSent.body[hours] || 0);
        var dialogNew = dialog > Math.max(
          blockBaseline.dialog[hours] || 0,
          blockSent.dialog[hours] || 0);
        if (bodyNew || dialogNew) {
          blockSent.body[hours] = body;
          blockSent.dialog[hours] = dialog;
          // Longest increased window wins, reported once;
          // the others are marked sent so the badge never
          // flip-flops between windows on later scans.
          if (hours > reportHours) {
            reportHours = hours;
            reportCount = body + dialog;
          }
        }
      }
      if (reportHours) {
        var pathHash = 2166136261;
        var pathText = location.pathname || '';
        for (var ph = 0; ph < pathText.length; ph++) {
          pathHash ^= pathText.charCodeAt(ph);
          pathHash = Math.imul(pathHash, 16777619);
        }
        location.assign('/__muse-deck-agent/video-block-' +
          reportHours + '-' + reportCount + '-' +
          (pathHash >>> 0).toString(16) + '-' + VIDEO_NONCE);
        scheduleDrain();
        return true;
      }
    }
    // Collect clips: observer-queued elements plus whatever
    // is on the page now (poll catches src set after insert).
    var videos = document.querySelectorAll('video');
    var currentSrcs = [];
    var pollStart = Math.max(0, videos.length - 100);
    for (var i = pollStart; i < videos.length; i++) {
      var current = videoInfo(videos[i]);
      if (current) {
        currentSrcs.push(current.src);
        rememberFingerprint(current);
      }
      // Only unseen (or not-yet-loaded) elements queue: the
      // 30-deep pending cap filled with already-seen history
      // otherwise, and a new clip at the end never entered.
      if (!current || seenVideoSrcs.indexOf(current.src) < 0) {
        queueVideo(videos[i]);
      }
    }
    var stillPending = [];
    var freshClips = [];
    for (var q = 0; q < pendingVideos.length; q++) {
      var item = pendingVideos[q];
      if (item.el.isConnected === false) continue;
      var info = videoInfo(item.el);
      if (!info) {
        if (Date.now() - item.since < 30000) stillPending.push(item);
        continue;
      }
      if (seenVideoSrcs.indexOf(info.src) >= 0) continue;
      if (info.part === 'n' && !info.settled &&
          Date.now() - item.since < 30000) {
        // Metadata may still load; wait for a real duration,
        // then record without seconds rather than invent one.
        stillPending.push(item);
        continue;
      }
      if (item.scrolled) {
        // First seen while reading up: lazy history, seed
        // only — judged at first sight, not scan time, so
        // scrolling during the metadata wait changes nothing.
        rememberSrc(info.src);
        rememberFingerprint(info);
        continue;
      }
      // Remount: new src (blob remount or signed-URL
      // rotation), same duration+dimensions as a clip seen
      // in the last 10 minutes whose element is no longer
      // on the page.
      var fp = fingerprintOf(info);
      var remount = false;
      if (fp) {
        for (var f = 0; f < videoFingerprints.length; f++) {
          var seenFp = videoFingerprints[f];
          if (seenFp.fp === fp && seenFp.src !== info.src &&
              Date.now() - seenFp.at < 600000 &&
              currentSrcs.indexOf(seenFp.src) < 0) {
            remount = true;
            break;
          }
        }
      }
      rememberSrc(info.src);
      rememberFingerprint(info);
      if (remount) continue;
      freshClips.push(info.part);
    }
    pendingVideos = stillPending;
    // Flood guard (Android twin): >5 fresh at once is a
    // history render, record zero (all seeded above); a
    // small burst caps at 2 per scan, remainder seeded.
    if (freshClips.length <= 5) {
      for (var fc = 0; fc < freshClips.length && fc < 2; fc++) {
        if (readyClips.length < 20) readyClips.push(freshClips[fc]);
      }
    }
    return drainReadyClip();
  }
  function scan() {
    if (document.readyState !== 'complete') return;
    // Throttle, never skip outright: a hidden awake account
    // still owes the shell its working/done/approval status,
    // so it scans at most every 15s instead of paying the
    // full classify() walk every 2s tick. The visible account
    // keeps the 2s cadence (the interval itself).
    var scanNow = Date.now();
    var minScanGap = document.hidden ? 15000 : 0;
    if (scanNow - lastScanAt < minScanGap) return;
    lastScanAt = scanNow;
    // One signal navigation per tick (see scanUsage): a usage
    // send defers the status report to the next scan. Video
    // ledger signals are rare and go first.
    try { if (scanVideo()) return; } catch (e) {}
    try { if (scanUsage()) return; } catch (e) {}
    var raw = null;
    try { raw = classify(); } catch (e) { return; }
    if (raw === 'waiting-approval') {
      pendingWorking = 0; pendingNone = 0; wasBusy = true;
      // Heartbeat: Rust expires a waiting status that stops
      // being re-proven, so re-send while the prompt is up
      // (send() alone dedupes repeats away).
      if (scanNow - lastWaitingSentAt >= 30000) {
        lastWaitingSentAt = scanNow;
        lastSent = 'waiting-approval';
        location.assign('/__muse-deck-agent/waiting-approval');
      } else {
        send('waiting-approval');
      }
      return;
    }
    if (raw === 'working') {
      pendingNone = 0;
      pendingWorking += 1;
      if (pendingWorking >= 2) {
        wasBusy = true;
        send('working');
        var now = Date.now();
        if (now - lastHeartbeat >= 60000) {
          lastHeartbeat = now;
          var changed = lastMutation > mutationAtHeartbeat;
          mutationAtHeartbeat = lastMutation;
          location.assign('/__muse-deck-agent/' +
            (changed ? 'working' : 'working-quiet'));
        }
      }
      return;
    }
    pendingWorking = 0;
    if (wasBusy) {
      pendingNone += 1;
      if (pendingNone >= 2) {
        wasBusy = false;
        pendingNone = 0;
        send('done');
      }
      return;
    }
    // Nothing running. Stay on 'done' until the next busy period
    // so the badge survives; Rust clears it when the account is
    // opened. The first scan reports idle so a fresh page is not
    // stuck on unknown.
    if (lastSent === null) send('idle');
    else if (lastSent !== 'done' && lastSent !== 'idle') send('idle');
  }

  // Native poke: while the window is hidden/minimized the
  // page timers may be suspended (WebKit) regardless of the
  // auto-approve flag, so the monitor loop drives this scan
  // from its own clock to keep the waiting heartbeat honest.
  window.__museDeckRadarPoke = function () { scan(); };
  setInterval(scan, 2000);
})();"#;

/// Eval script the monitor loop uses to poke the radar scan
/// from native code (see `__museDeckRadarPoke` above).
pub fn poke_script() -> &'static str {
    "if (window.__museDeckRadarPoke) window.__museDeckRadarPoke();"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn usage_signal_is_strictly_shaped() {
        use UsageHalf::{Absent, Present, Unknown};
        assert_eq!(
            parse_signal(&url("https://muse.ai/__muse-deck-agent/usage-w3-a1000")),
            Some(PageSignal::Usage {
                weekly_used_pct: Present(3),
                additional_millions: Present(1000),
                weekly_reset_at: None,
                nonce: None,
            })
        );
        assert_eq!(
            parse_signal(&url("https://muse.ai/__muse-deck-agent/usage-wx-a250")),
            Some(PageSignal::Usage {
                weekly_used_pct: Unknown,
                additional_millions: Present(250),
                weekly_reset_at: None,
                nonce: None,
            })
        );
        // n = a complete scan proved that section is gone.
        assert_eq!(
            parse_signal(&url("https://muse.ai/__muse-deck-agent/usage-w9-an")),
            Some(PageSignal::Usage {
                weekly_used_pct: Present(9),
                additional_millions: Absent,
                weekly_reset_at: None,
                nonce: None,
            })
        );
        assert_eq!(
            parse_signal(&url("https://muse.ai/__muse-deck-agent/usage-wn-a250")),
            Some(PageSignal::Usage {
                weekly_used_pct: Absent,
                additional_millions: Present(250),
                weekly_reset_at: None,
                nonce: None,
            })
        );
        for raw in [
            "https://muse.ai/__muse-deck-agent/usage-w101-a1",
            "https://muse.ai/__muse-deck-agent/usage-wx-ax",
            // Both sections claimed gone: no parsed anchor, so
            // the scan never proved it was the Usage screen.
            "https://muse.ai/__muse-deck-agent/usage-wn-an",
            "https://muse.ai/__muse-deck-agent/usage-3-1000",
            "https://muse.ai/__muse-deck-agent/usage-w3-a99999999",
        ] {
            assert_eq!(parse_signal(&url(raw)), None, "{raw}");
        }
        let mut tracker = Tracker::default();
        assert!(tracker.apply(
            "a",
            PageSignal::Usage {
                weekly_used_pct: Present(3),
                additional_millions: Present(1000),
                weekly_reset_at: None,
                nonce: None,
            },
            10
        ));
        assert_eq!(tracker.usage("a"), (Some(3), Some(1000)));
        assert_eq!(tracker.usage("b"), (None, None));
        // A later partial scan (one section still loading)
        // merges instead of erasing the half already known.
        assert!(tracker.apply(
            "a",
            PageSignal::Usage {
                weekly_used_pct: Present(9),
                additional_millions: Unknown,
                weekly_reset_at: None,
                nonce: None,
            },
            20
        ));
        assert_eq!(tracker.usage("a"), (Some(9), Some(1000)));
        assert!(!tracker.apply(
            "a",
            PageSignal::Usage {
                weekly_used_pct: Unknown,
                additional_millions: Present(1000),
                weekly_reset_at: None,
                nonce: None,
            },
            30
        ));
        assert_eq!(tracker.usage("a"), (Some(9), Some(1000)));
        // A complete scan proving the bonus section is gone
        // clears only that half: no ghost bonus forever.
        assert!(tracker.apply(
            "a",
            PageSignal::Usage {
                weekly_used_pct: Present(9),
                additional_millions: Absent,
                weekly_reset_at: None,
                nonce: None,
            },
            40
        ));
        assert_eq!(tracker.usage("a"), (Some(9), None));
        // Repeating the proof is not a change; a partial scan
        // afterwards must not resurrect the cleared half.
        assert!(!tracker.apply(
            "a",
            PageSignal::Usage {
                weekly_used_pct: Present(9),
                additional_millions: Absent,
                weekly_reset_at: None,
                nonce: None,
            },
            50
        ));
        assert!(!tracker.apply(
            "a",
            PageSignal::Usage {
                weekly_used_pct: Unknown,
                additional_millions: Unknown,
                weekly_reset_at: None,
                nonce: None,
            },
            60
        ));
        assert_eq!(tracker.usage("a"), (Some(9), None));
        // The weekly half clears the same way, and a bonus that
        // comes back is picked up again.
        assert!(tracker.apply(
            "a",
            PageSignal::Usage {
                weekly_used_pct: Absent,
                additional_millions: Present(250),
                weekly_reset_at: None,
                nonce: None,
            },
            70
        ));
        assert_eq!(tracker.usage("a"), (None, Some(250)));
    }

    #[test]
    fn signal_tokens_are_whitelisted() {
        assert_eq!(
            parse_signal(&url("https://muse.ai/__muse-deck-agent/working")),
            Some(PageSignal::Working)
        );
        assert_eq!(
            parse_signal(&url("https://muse.ai/__muse-deck-agent/working-quiet")),
            Some(PageSignal::WorkingQuiet)
        );
        assert_eq!(
            parse_signal(&url("https://muse.ai/__muse-deck-agent/waiting-approval")),
            Some(PageSignal::WaitingApproval)
        );
        // No account id, no extra segments, no invented tokens: a
        // page can only ever report its own account's status.
        for raw in [
            "https://muse.ai/__muse-deck-agent/working/other-account",
            "https://muse.ai/__muse-deck-agent/stuck",
            "https://muse.ai/__muse-deck-agent/",
            "https://muse.ai/chat/123",
        ] {
            assert_eq!(parse_signal(&url(raw)), None, "{raw}");
        }
    }

    #[test]
    fn only_muse_hosts_may_report() {
        assert!(signal_host_allowed(
            &url("https://muse.ai/__muse-deck-agent/idle"),
            false
        ));
        assert!(signal_host_allowed(
            &url("https://www.muse.ai/__muse-deck-agent/idle"),
            false
        ));
        for raw in [
            "https://accounts.google.com/__muse-deck-agent/working",
            "https://muse.ai.evil.example/__muse-deck-agent/working",
            "http://muse.ai/__muse-deck-agent/working",
            "http://127.0.0.1:8080/__muse-deck-agent/working",
        ] {
            assert!(!signal_host_allowed(&url(raw), false), "{raw}");
        }
        // Loopback only under the smoke-test home.
        assert!(signal_host_allowed(
            &url("http://127.0.0.1:8080/__muse-deck-agent/working"),
            true
        ));
    }

    #[test]
    fn status_transitions_and_since() {
        let mut tracker = Tracker::default();
        assert_eq!(tracker.view("a1", 100), (AgentStatus::Unknown, None));
        assert!(tracker.apply("a1", PageSignal::Idle, 100));
        assert_eq!(tracker.view("a1", 100), (AgentStatus::Idle, Some(100)));
        // Same status again: no shell-visible change, since kept.
        assert!(!tracker.apply("a1", PageSignal::Idle, 140));
        assert_eq!(tracker.view("a1", 140), (AgentStatus::Idle, Some(100)));

        assert!(tracker.apply("a1", PageSignal::Working, 200));
        assert_eq!(tracker.view("a1", 200), (AgentStatus::Working, Some(200)));
        // Streaming heartbeat: still working since 200, no emit.
        assert!(!tracker.apply("a1", PageSignal::Working, 260));
        assert_eq!(tracker.view("a1", 260), (AgentStatus::Working, Some(200)));

        assert!(tracker.apply("a1", PageSignal::WaitingApproval, 300));
        assert_eq!(
            tracker.view("a1", 300),
            (AgentStatus::WaitingApproval, Some(300))
        );
        assert!(tracker.apply("a1", PageSignal::Done, 400));
        assert_eq!(tracker.view("a1", 400), (AgentStatus::Done, Some(400)));
        // Opening the account clears the done badge to idle.
        tracker.mark_viewed("a1", 450);
        assert_eq!(tracker.view("a1", 450), (AgentStatus::Idle, Some(450)));
        // Accounts are independent.
        assert_eq!(tracker.view("a2", 450), (AgentStatus::Unknown, None));
    }

    #[test]
    fn waiting_approval_expires_without_reproof() {
        let mut tracker = Tracker::default();
        assert!(tracker.apply("a", PageSignal::WaitingApproval, 100));
        assert_eq!(
            tracker.view("a", 100 + WAITING_STALE_SECS).0,
            AgentStatus::WaitingApproval
        );
        // Card handled while the page stopped reporting: the
        // status expires instead of ghosting in the inbox.
        let stale = 100 + WAITING_STALE_SECS + 1;
        assert_eq!(tracker.view("a", stale).0, AgentStatus::Unknown);
        assert!(tracker.take_expired_waiting(stale));
        assert!(!tracker.take_expired_waiting(stale + 1));
        // A heartbeat re-proof revives it, and expiry re-arms.
        tracker.apply("a", PageSignal::WaitingApproval, stale + 10);
        assert_eq!(
            tracker.view("a", stale + 10).0,
            AgentStatus::WaitingApproval
        );
        let stale2 = stale + 10 + WAITING_STALE_SECS + 1;
        assert_eq!(tracker.view("a", stale2).0, AgentStatus::Unknown);
        assert!(tracker.take_expired_waiting(stale2));
    }

    #[test]
    fn quiet_after_thirty_quiet_minutes() {
        let mut tracker = Tracker::default();
        tracker.apply("a1", PageSignal::Working, 1_000);
        // Quiet heartbeats do not move the last-change clock.
        tracker.apply("a1", PageSignal::WorkingQuiet, 2_000);
        tracker.apply("a1", PageSignal::WorkingQuiet, 2_790);
        assert_eq!(
            tracker.view("a1", 2_800).0,
            AgentStatus::Working,
            "exactly 30 minutes is not quiet yet"
        );
        assert_eq!(tracker.view("a1", 2_801), (AgentStatus::Stuck, Some(2_800)));
        // The monitor pushes once at the crossing, not every tick.
        assert!(tracker.take_newly_stuck(2_801));
        assert!(!tracker.take_newly_stuck(2_900));
        // Page changes again: back to working, since preserved.
        assert!(tracker.apply("a1", PageSignal::Working, 3_000));
        assert_eq!(
            tracker.view("a1", 3_000),
            (AgentStatus::Working, Some(1_000))
        );
        // A long streaming run with regular change never goes stuck.
        for t in (3_600..=30_000).step_by(1_800) {
            tracker.apply("a1", PageSignal::Working, t);
            assert_eq!(tracker.view("a1", t + 1_799).0, AgentStatus::Working);
        }
    }

    #[test]
    fn forget_returns_to_unknown() {
        let mut tracker = Tracker::default();
        tracker.apply("a1", PageSignal::Working, 100);
        tracker.forget("a1");
        assert_eq!(tracker.view("a1", 100_000), (AgentStatus::Unknown, None));
    }

    #[test]
    fn status_serializes_to_contract_strings() {
        for (status, want) in [
            (AgentStatus::Idle, "idle"),
            (AgentStatus::Working, "working"),
            (AgentStatus::Done, "done"),
            (AgentStatus::Stuck, "stuck"),
            (AgentStatus::WaitingApproval, "waiting-approval"),
            (AgentStatus::Unknown, "unknown"),
        ] {
            assert_eq!(serde_json::to_value(status).unwrap(), want);
        }
    }

    #[test]
    fn video_signals_require_nonce_shape_and_caps() {
        let nonce = "123e4567-e89b-12d3-a456-426614174000";
        assert_eq!(
            parse_signal(&url(&format!(
                "https://muse.ai/__muse-deck-agent/video-clip-12-{nonce}"
            ))),
            Some(PageSignal::VideoClip {
                seconds: Some(12),
                nonce: nonce.to_string()
            })
        );
        assert_eq!(
            parse_signal(&url(&format!(
                "https://muse.ai/__muse-deck-agent/video-clip-n-{nonce}"
            ))),
            Some(PageSignal::VideoClip {
                seconds: None,
                nonce: nonce.to_string()
            })
        );
        assert_eq!(
            parse_signal(&url(&format!(
                "https://muse.ai/__muse-deck-agent/video-block-24-3-{nonce}"
            ))),
            Some(PageSignal::VideoBlock {
                window_hours: 24,
                count: 3,
                path: String::new(),
                nonce: nonce.to_string()
            })
        );
        assert_eq!(
            parse_signal(&url(&format!(
                "https://muse.ai/__muse-deck-agent/video-block-24-3-ab12-{nonce}"
            ))),
            Some(PageSignal::VideoBlock {
                window_hours: 24,
                count: 3,
                path: "ab12".to_string(),
                nonce: nonce.to_string()
            })
        );
        for raw in [
            // No nonce: a guessed path from page JS never parses.
            "https://muse.ai/__muse-deck-agent/video-clip-12".to_string(),
            "https://muse.ai/__muse-deck-agent/video-block-24".to_string(),
            format!("https://muse.ai/__muse-deck-agent/video-clip-3601-{nonce}"),
            format!("https://muse.ai/__muse-deck-agent/video-clip-0-{nonce}"),
            format!("https://muse.ai/__muse-deck-agent/video-block-48-1-{nonce}"),
            format!("https://muse.ai/__muse-deck-agent/video-block-24-0-{nonce}"),
            "https://muse.ai/__muse-deck-agent/video-clip-12-short".to_string(),
        ] {
            assert_eq!(parse_signal(&url(&raw)), None, "{raw}");
        }
        let script = init_script(nonce);
        assert!(script.contains(nonce), "nonce rides the closure");
        assert!(!script.contains("__VIDEO_NONCE__"));
    }

    #[test]
    fn script_carries_detection_and_signal() {
        let script = init_script("123e4567-e89b-12d3-a456-426614174000");
        assert!(script.contains("/__muse-deck-agent/"));
        assert!(script.contains("waiting-approval"));
        assert!(script.contains("working-quiet"));
        // Host gate inside the script too: auth pages stay silent.
        assert!(script.contains("muse.ai"));
        // Proven-absent halves ride the same token as 'n'.
        assert!(script.contains("'none'"));
        // Hidden pages throttle to 15s, never skip forever:
        // a background awake account must still report
        // working/done/waiting-approval. Visible stays 2s.
        assert!(script.contains("document.hidden ? 15000 : 0"));
        assert!(script.contains("scanNow - lastScanAt < minScanGap"));
        assert!(!script.contains("if (document.hidden) return;"));
        assert!(script.contains("setInterval(scan, 2000)"));
    }
}
