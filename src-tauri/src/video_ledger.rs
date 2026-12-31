//! Per-account video ledger: clips recorded in Deck.
//!
//! There is no published Muse video quota and no
//! remaining-quota source (Usage shows weekly tokens only; the
//! video limit is separate and its block message names a
//! rolling window: last hour / 24 hours / 7 days). So Deck
//! never invents a remaining number: it records clips its own
//! page probe saw appear (plus manual +/- corrections for clips
//! made elsewhere), marks a block when the page reports the
//! limit, and warns at a threshold the user set. Display math
//! is mirrored in `src/video-ledger.ts`; validation, caps,
//! suppression, rate limits and the snapshot summary live here
//! — keep the constants and the block-expiry rule in sync
//! (Android twin: same rules, same parser vectors).
//!
//! Block lifecycle: the probe baselines block phrases already
//! on the page (first scan, chat switch, reload) and only
//! reports a NEW occurrence (count increase, or a dialog/alert
//! appearing after baseline), carrying the occurrence count.
//! A manual reset (or an auto clip, or expiry) persists a
//! suppression (window + count) so the same history phrase
//! never re-marks; a count increase past it re-marks. The
//! reopen estimate anchors at the block sighting: oldest clip
//! in (since-window, since] + window; clips recorded after
//! `since` (manual corrections) never extend it, and with no
//! anchoring clip the estimate is unknown — the marker still
//! expires by since+window and an expired block hides the row.

use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{BTreeMap, HashMap};

/// Events kept per account; older than 30 days are pruned.
pub const MAX_EVENTS: usize = 500;
pub const RETAIN_SECS: u64 = 30 * 86400;
/// A clip longer than an hour is a broken duration read, not
/// data. Aligned with Android's VIDEO_MAX_SECONDS.
pub const MAX_CLIP_SECONDS: u32 = 3600;
pub const MAX_THRESHOLD_7D: u32 = 10000;
/// Clock-skew allowance on load/backup: a timestamp slightly in
/// the future clamps to now, anything further is rejected.
const FUTURE_SKEW_SECS: u64 = 300;
/// Auto-clip signals accepted per account per rolling hour.
/// Generous for real generation, a hard ceiling for a forged
/// or looping page signal.
pub const MAX_AUTO_CLIPS_PER_HOUR: usize = 20;
/// Block signals accepted per account per rolling hour.
pub const MAX_BLOCK_SIGNALS_PER_HOUR: usize = 6;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoEvent {
    pub ts: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seconds: Option<u32>,
    /// "auto" (probe saw the clip appear) | "manual" (+ correction).
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoBlock {
    /// Rolling window the block message named: 1, 24 or 168.
    pub window_hours: u32,
    /// When Deck first saw the block message (unix secs).
    pub since: u64,
    /// Phrase occurrences on the page when marked; a manual
    /// reset suppresses up to this count.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub count: u32,
    /// Chat pathname hash the phrase was seen in (empty =
    /// unknown/legacy, suppression then applies anywhere).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
}

fn is_zero(value: &u32) -> bool {
    *value == 0
}

/// Persisted "do not re-mark this phrase" state after a manual
/// reset / auto clip / expiry. Only a phrase count above
/// `count` for the same window marks again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockSuppression {
    pub window_hours: u32,
    pub count: u32,
    pub at: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
}

/// Personal measured standard: clips/known seconds recorded
/// inside a window when a block in that window was first
/// seen; the maximum observed sighting is kept. Deck's own
/// record, never an official limit or remaining quota.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservedCeiling {
    pub window_hours: u32,
    pub clips: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seconds: Option<u32>,
    /// When the sighting that set this maximum was seen.
    pub at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoLedger {
    pub events: Vec<VideoEvent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block: Option<VideoBlock>,
    /// User-set 7-day warning threshold; None = no warning.
    /// Never defaulted from community numbers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold_7d: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_suppression: Option<BlockSuppression>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub observed_ceilings: Vec<ObservedCeiling>,
    /// Weekly TOKEN reset read off the Usage screen. Separate
    /// from the video limit: passing it never clears a video
    /// block marker (rolling estimate is the fail-safe).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weekly_reset_at: Option<u64>,
}

/// What the snapshot sends per account: summary + newest 10
/// events for the modal, never the full ledger.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSummary {
    pub count1: usize,
    pub count24: usize,
    pub count7: usize,
    /// Sum of known durations per window; None = none known
    /// (never a fake 0s).
    pub seconds1: Option<u32>,
    pub seconds24: Option<u32>,
    pub seconds7: Option<u32>,
    pub blocked: bool,
    /// Estimated reopen (unix secs); None = unknown.
    pub block_until: Option<u64>,
    pub block_window_hours: Option<u32>,
    /// When the oldest recorded clip ages out of each rolling
    /// window (count drops by one; not a quota promise).
    pub next_free1: Option<u64>,
    pub next_free24: Option<u64>,
    pub next_free7: Option<u64>,
    /// Newest recorded clip; sort tiebreak (LRU first).
    pub last_recorded_at: Option<u64>,
    pub observed_ceilings: Vec<ObservedCeiling>,
    pub weekly_reset_at: Option<u64>,
    /// Latest the block marker can last (since + window).
    pub block_latest_until: Option<u64>,
    /// Clips recorded inside the block window when first
    /// seen: the observed ceiling in Deck's record.
    pub block_clips_at_block: Option<usize>,
    pub block_seconds_at_block: Option<u32>,
    pub threshold_hit: bool,
    pub threshold_7d: Option<u32>,
    /// Newest first, at most 10.
    pub recent: Vec<VideoEvent>,
}

// ---- tolerant per-field deserialization (I3) ----
// A corrupt ledger field must not nuke the whole state file:
// each field (and each event) is parsed independently, bad
// pieces drop, good pieces survive. Sanitization still runs
// after load/backup import.

fn value_u64(value: &serde_json::Value) -> Option<u64> {
    value.as_u64().or_else(|| {
        value
            .as_f64()
            .filter(|f| f.fract() == 0.0 && *f >= 0.0)
            .map(|f| f as u64)
    })
}

fn value_u32(value: &serde_json::Value) -> Option<u32> {
    value_u64(value).and_then(|n| u32::try_from(n).ok())
}

fn event_from_value(value: &serde_json::Value) -> Option<VideoEvent> {
    let obj = value.as_object()?;
    Some(VideoEvent {
        ts: value_u64(obj.get("ts")?)?,
        seconds: obj.get("seconds").and_then(value_u32),
        source: obj.get("source")?.as_str()?.to_string(),
    })
}

fn block_from_value(value: &serde_json::Value) -> Option<VideoBlock> {
    let obj = value.as_object()?;
    Some(VideoBlock {
        window_hours: value_u32(obj.get("windowHours")?)?,
        since: value_u64(obj.get("since")?)?,
        count: obj.get("count").and_then(value_u32).unwrap_or(0),
        path: obj
            .get("path")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string(),
    })
}

fn ceiling_from_value(value: &serde_json::Value) -> Option<ObservedCeiling> {
    let obj = value.as_object()?;
    Some(ObservedCeiling {
        window_hours: value_u32(obj.get("windowHours")?)?,
        clips: usize::try_from(value_u64(obj.get("clips")?)?).ok()?,
        seconds: obj.get("seconds").and_then(value_u32),
        at: value_u64(obj.get("at")?)?,
    })
}

fn suppression_from_value(value: &serde_json::Value) -> Option<BlockSuppression> {
    let obj = value.as_object()?;
    Some(BlockSuppression {
        window_hours: value_u32(obj.get("windowHours")?)?,
        count: value_u32(obj.get("count")?)?,
        at: value_u64(obj.get("at")?)?,
        path: obj
            .get("path")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string(),
    })
}

impl<'de> Deserialize<'de> for VideoLedger {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        // Any JSON shape is accepted here; non-objects become an
        // empty ledger instead of failing the enclosing state.
        let value = serde_json::Value::deserialize(deserializer)?;
        let Some(obj) = value.as_object() else {
            return Ok(Self::default());
        };
        Ok(Self {
            events: obj
                .get("events")
                .and_then(|events| events.as_array())
                .map(|events| events.iter().filter_map(event_from_value).collect())
                .unwrap_or_default(),
            block: obj.get("block").and_then(block_from_value),
            threshold_7d: obj.get("threshold7d").and_then(value_u32),
            block_suppression: obj.get("blockSuppression").and_then(suppression_from_value),
            observed_ceilings: obj
                .get("observedCeilings")
                .and_then(|v| v.as_array())
                .map(|items| items.iter().filter_map(ceiling_from_value).collect())
                .unwrap_or_default(),
            weekly_reset_at: obj.get("weeklyResetAt").and_then(value_u64),
        })
    }
}

/// Tolerant `videoLedgers` map deserialize for the state
/// file: a corrupt container (wrong type) or entry drops
/// instead of failing the whole state load.
pub fn deserialize_ledgers<'de, D>(
    deserializer: D,
) -> Result<BTreeMap<String, VideoLedger>, D::Error>
where
    D: Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    let Some(obj) = value.as_object() else {
        return Ok(BTreeMap::new());
    };
    Ok(obj
        .iter()
        .filter_map(|(id, ledger)| {
            serde_json::from_value::<VideoLedger>(ledger.clone())
                .ok()
                .map(|ledger| (id.clone(), ledger))
        })
        .collect())
}

impl VideoLedger {
    pub fn is_empty(&self) -> bool {
        // A suppression alone still persists (reset must stick
        // across restarts) even though it shows no row line.
        self.events.is_empty()
            && self.block.is_none()
            && self.threshold_7d.is_none()
            && self.block_suppression.is_none()
            && self.observed_ceilings.is_empty()
            && self.weekly_reset_at.is_none()
    }

    /// Estimated reopen: oldest clip at or before `since`
    /// inside the window, plus the window. None when no
    /// recorded clip anchors it — unknown, never invented.
    pub fn block_estimate(&self) -> Option<u64> {
        let block = self.block.as_ref()?;
        if !matches!(block.window_hours, 1 | 24 | 168) {
            return None;
        }
        let window_secs = u64::from(block.window_hours) * 3600;
        self.events
            .iter()
            .filter(|event| {
                event.ts > block.since.saturating_sub(window_secs) && event.ts <= block.since
            })
            .map(|event| event.ts)
            .min()
            .map(|oldest| oldest + window_secs)
    }

    /// Blocked only while the estimate is in the future; with
    /// no estimate, until since+window at the latest.
    pub fn block_active(&self, now: u64) -> bool {
        let Some(block) = &self.block else {
            return false;
        };
        if !matches!(block.window_hours, 1 | 24 | 168) {
            return false;
        }
        match self.block_estimate() {
            Some(until) => until > now,
            None => block.since + u64::from(block.window_hours) * 3600 > now,
        }
    }

    /// Drop an expired block into suppression so the same
    /// history phrase cannot re-mark it. True when changed.
    pub fn prune_expired_block(&mut self, now: u64) -> bool {
        if self.block.is_some() && !self.block_active(now) {
            if let Some(block) = self.block.take() {
                self.suppress(block.window_hours, block.count, &block.path, now);
            }
            return true;
        }
        false
    }

    fn suppress(&mut self, window_hours: u32, count: u32, path: &str, now: u64) {
        self.block_suppression = Some(BlockSuppression {
            window_hours,
            count,
            at: now,
            path: path.to_string(),
        });
    }

    /// Repair a ledger from disk or a backup: strict caps, old
    /// events pruned, future timestamps clamped/rejected,
    /// unknown sources and windows dropped, expired block
    /// converted to suppression.
    pub fn sanitized(mut self, now: u64) -> Self {
        self.events.retain(|event| {
            matches!(event.source.as_str(), "auto" | "manual")
                && event.ts <= now + FUTURE_SKEW_SECS
                && event.ts + RETAIN_SECS > now
        });
        for event in &mut self.events {
            event.ts = event.ts.min(now);
            event.seconds = event
                .seconds
                .filter(|seconds| (1..=MAX_CLIP_SECONDS).contains(seconds));
        }
        self.events.sort_by_key(|event| event.ts);
        if self.events.len() > MAX_EVENTS {
            let excess = self.events.len() - MAX_EVENTS;
            self.events.drain(..excess);
        }
        self.block = self.block.filter(|block| {
            matches!(block.window_hours, 1 | 24 | 168)
                && block.since <= now + FUTURE_SKEW_SECS
                && block.since + RETAIN_SECS > now
        });
        if let Some(block) = &mut self.block {
            block.since = block.since.min(now);
            block.count = block.count.min(10_000);
            if block.path.len() > 8 || !block.path.chars().all(|c| c.is_ascii_hexdigit()) {
                block.path.clear();
            }
        }
        self.threshold_7d = self
            .threshold_7d
            .filter(|threshold| (1..=MAX_THRESHOLD_7D).contains(threshold));
        self.block_suppression = self.block_suppression.filter(|suppression| {
            matches!(suppression.window_hours, 1 | 24 | 168)
                && suppression.at <= now + FUTURE_SKEW_SECS
                && suppression.at + RETAIN_SECS > now
        });
        if let Some(suppression) = &mut self.block_suppression {
            suppression.at = suppression.at.min(now);
            suppression.count = suppression.count.min(10_000);
            if suppression.path.len() > 8
                || !suppression.path.chars().all(|c| c.is_ascii_hexdigit())
            {
                suppression.path.clear();
            }
        }
        // Observed ceilings: known windows, bounded values,
        // one per window keeping the maximum sighting.
        let mut ceilings: Vec<ObservedCeiling> = Vec::new();
        for ceiling in self.observed_ceilings.drain(..) {
            if !matches!(ceiling.window_hours, 1 | 24 | 168)
                || ceiling.clips == 0
                || ceiling.clips > MAX_EVENTS
                || ceiling.at == 0
                || ceiling.at > now + FUTURE_SKEW_SECS
                || ceiling
                    .seconds
                    .is_some_and(|secs| secs == 0 || secs > MAX_EVENTS as u32 * MAX_CLIP_SECONDS)
            {
                continue;
            }
            match ceilings
                .iter_mut()
                .find(|c| c.window_hours == ceiling.window_hours)
            {
                Some(prev)
                    if ceiling.clips > prev.clips
                        || (ceiling.clips == prev.clips
                            && ceiling.seconds.unwrap_or(0) > prev.seconds.unwrap_or(0)) =>
                {
                    *prev = ceiling;
                }
                Some(_) => {}
                None => ceilings.push(ceiling),
            }
        }
        ceilings.sort_by_key(|c| c.window_hours);
        self.observed_ceilings = ceilings;
        // Weekly token reset: believable only near now
        // (<=8d ahead, <=7d past; see TS twin).
        self.weekly_reset_at = self
            .weekly_reset_at
            .filter(|at| *at + 7 * 86400 > now && *at <= now + 8 * 86400 + FUTURE_SKEW_SECS);
        self.prune_expired_block(now);
        self
    }

    /// Record a weekly-token reset read off Usage. Out-of-
    /// range values are refused, never stored. True when
    /// changed.
    pub fn set_weekly_reset_at(&mut self, at: u64, now: u64) -> bool {
        if at + 7 * 86400 <= now || at > now + 8 * 86400 + FUTURE_SKEW_SECS {
            return false;
        }
        if self.weekly_reset_at == Some(at) {
            return false;
        }
        self.weekly_reset_at = Some(at);
        true
    }

    /// Manual reset of the observed-ceiling standard.
    pub fn clear_observed_ceilings(&mut self) -> bool {
        let had = !self.observed_ceilings.is_empty();
        self.observed_ceilings.clear();
        had
    }

    /// Fold a first block sighting into the persistent
    /// observed ceiling for its window (maximum kept).
    fn observe_ceiling(&mut self, window_hours: u32, now: u64) {
        let window_secs = u64::from(window_hours) * 3600;
        let at_block: Vec<&VideoEvent> = self
            .events
            .iter()
            .filter(|e| e.ts + window_secs > now && e.ts <= now)
            .collect();
        if at_block.is_empty() {
            return;
        }
        let secs: Vec<u32> = at_block
            .iter()
            .filter_map(|e| e.seconds)
            .filter(|v| (1..=MAX_CLIP_SECONDS).contains(v))
            .collect();
        let entry = ObservedCeiling {
            window_hours,
            clips: at_block.len(),
            seconds: if secs.is_empty() {
                None
            } else {
                Some(secs.iter().sum())
            },
            at: now,
        };
        match self
            .observed_ceilings
            .iter_mut()
            .find(|c| c.window_hours == window_hours)
        {
            Some(prev)
                if entry.clips > prev.clips
                    || (entry.clips == prev.clips
                        && entry.seconds.unwrap_or(0) > prev.seconds.unwrap_or(0)) =>
            {
                *prev = entry;
            }
            Some(_) => {}
            None => {
                self.observed_ceilings.push(entry);
                self.observed_ceilings.sort_by_key(|c| c.window_hours);
            }
        }
    }

    fn prune(&mut self, now: u64) {
        self.events.retain(|event| event.ts + RETAIN_SECS > now);
        if self.events.len() > MAX_EVENTS {
            let excess = self.events.len() - MAX_EVENTS;
            self.events.drain(..excess);
        }
    }

    /// A new clip the probe saw appear. Clears any block (the
    /// account demonstrably can make video again) into
    /// suppression, so the old phrase still on the page does
    /// not re-mark. No same-duration dedupe here: the probe
    /// already keys by src, and two genuine same-duration
    /// clips drain 400ms apart — a 10s window silently ate
    /// the second. The signal rate limit caps forgery.
    /// Returns true when the ledger changed.
    pub fn record_auto(&mut self, now: u64, seconds: Option<u32>) -> bool {
        let seconds = seconds.filter(|s| (1..=MAX_CLIP_SECONDS).contains(s));
        if let Some(block) = self.block.take() {
            self.suppress(block.window_hours, block.count, &block.path, now);
        }
        self.events.push(VideoEvent {
            ts: now,
            seconds,
            source: "auto".to_string(),
        });
        self.prune(now);
        true
    }

    /// Manual + correction (clip made outside Deck). Does not
    /// clear or extend a block: a correction is not proof
    /// video works, and the estimate anchors at `since`.
    pub fn record_manual(&mut self, now: u64, seconds: Option<u32>) {
        self.events.push(VideoEvent {
            ts: now,
            seconds: seconds.filter(|v| (1..=MAX_CLIP_SECONDS).contains(v)),
            source: "manual".to_string(),
        });
        self.prune(now);
    }

    /// Manual − correction: removes the newest event, whatever
    /// its source. False on an empty ledger (nothing to remove).
    pub fn remove_newest(&mut self) -> bool {
        self.events.pop().is_some()
    }

    /// The page reported a NEW block-phrase occurrence (the
    /// probe baselines history and reports count increases).
    /// Suppressed counts never re-mark; repeats of the same
    /// window keep the original `since` and raise the stored
    /// count. Returns true when the ledger changed.
    pub fn set_block(&mut self, window_hours: u32, count: u32, path: &str, now: u64) -> bool {
        if !matches!(window_hours, 1 | 24 | 168) {
            return false;
        }
        // An expired marker is not a repeat sighting: prune
        // it (into suppression) so a genuine new block gets
        // a fresh `since` and ceiling observation.
        self.prune_expired_block(now);
        if let Some(suppression) = &self.block_suppression {
            if suppression.window_hours == window_hours
                && count <= suppression.count
                && (suppression.path.is_empty() || suppression.path == path)
            {
                return false;
            }
        }
        // A shorter window never shortens an active longer
        // block (a 1h quote must not erase a 7d marker).
        if let Some(block) = &self.block {
            if block.window_hours > window_hours && self.block_active(now) {
                return false;
            }
        }
        // A genuine new occurrence consumes the suppression.
        self.block_suppression = None;
        match &mut self.block {
            Some(block) if block.window_hours == window_hours => {
                if count > block.count {
                    block.count = count;
                    true
                } else {
                    false
                }
            }
            _ => {
                self.block = Some(VideoBlock {
                    window_hours,
                    since: now,
                    count,
                    path: path.to_string(),
                });
                self.observe_ceiling(window_hours, now);
                true
            }
        }
    }

    /// Manual reset: clear the marker and persist suppression
    /// (window + count) so the same history phrase does not
    /// re-mark after reload/chat switch. A later count
    /// increase still marks. True when changed.
    pub fn reset_block(&mut self, now: u64) -> bool {
        match self.block.take() {
            Some(block) => {
                self.suppress(block.window_hours, block.count, &block.path, now);
                true
            }
            None => false,
        }
    }

    /// Set/clear the user threshold. Err on out-of-range so the
    /// shell can say so instead of silently storing nonsense.
    pub fn set_threshold(&mut self, threshold: Option<u32>) -> Result<(), String> {
        if let Some(value) = threshold {
            if !(1..=MAX_THRESHOLD_7D).contains(&value) {
                return Err(format!(
                    "The warning threshold must be between 1 and {MAX_THRESHOLD_7D}."
                ));
            }
        }
        self.threshold_7d = threshold;
        Ok(())
    }

    /// Snapshot summary: counts, block state, threshold, and
    /// the newest 10 events. Mirrors `ledgerSummary` in TS.
    pub fn summary(&self, now: u64) -> VideoSummary {
        let mut events: Vec<&VideoEvent> = self
            .events
            .iter()
            .filter(|event| event.ts <= now && event.ts + RETAIN_SECS > now)
            .collect();
        events.sort_by_key(|event| event.ts);
        let in_window = |hours: u64| {
            events
                .iter()
                .filter(|event| event.ts + hours * 3600 > now)
                .count()
        };
        let week: Vec<&&VideoEvent> = events
            .iter()
            .filter(|event| event.ts + 168 * 3600 > now)
            .collect();
        let known_seconds = |hours: u64| {
            let known: Vec<u32> = events
                .iter()
                .filter(|event| event.ts + hours * 3600 > now)
                .filter_map(|event| event.seconds)
                .filter(|seconds| (1..=MAX_CLIP_SECONDS).contains(seconds))
                .collect();
            if known.is_empty() {
                None
            } else {
                Some(known.iter().sum())
            }
        };
        let blocked = self.block_active(now);
        let next_free = |hours: u64| {
            events
                .iter()
                .filter(|event| event.ts + hours * 3600 > now)
                .map(|event| event.ts + hours * 3600)
                .min()
        };
        let (block_latest_until, block_clips_at_block, block_seconds_at_block) = if blocked {
            match &self.block {
                Some(block) => {
                    let window_secs = u64::from(block.window_hours) * 3600;
                    let at_block: Vec<&&VideoEvent> = events
                        .iter()
                        .filter(|event| {
                            event.ts + window_secs > block.since && event.ts <= block.since
                        })
                        .collect();
                    let secs: Vec<u32> = at_block
                        .iter()
                        .filter_map(|event| event.seconds)
                        .filter(|seconds| (1..=MAX_CLIP_SECONDS).contains(seconds))
                        .collect();
                    (
                        Some(block.since + window_secs),
                        Some(at_block.len()),
                        if secs.is_empty() {
                            None
                        } else {
                            Some(secs.iter().sum())
                        },
                    )
                }
                None => (None, None, None),
            }
        } else {
            (None, None, None)
        };
        VideoSummary {
            next_free1: next_free(1),
            next_free24: next_free(24),
            next_free7: next_free(168),
            last_recorded_at: events.iter().map(|event| event.ts).max(),
            observed_ceilings: self.clone().sanitized(now).observed_ceilings,
            weekly_reset_at: self
                .weekly_reset_at
                .filter(|at| *at + 7 * 86400 > now && *at <= now + 8 * 86400 + FUTURE_SKEW_SECS),
            block_latest_until,
            block_clips_at_block,
            block_seconds_at_block,
            count1: in_window(1),
            count24: in_window(24),
            count7: week.len(),
            seconds1: known_seconds(1),
            seconds24: known_seconds(24),
            seconds7: known_seconds(168),
            blocked,
            block_until: self.block_estimate(),
            block_window_hours: if blocked {
                self.block.as_ref().map(|block| block.window_hours)
            } else {
                None
            },
            threshold_hit: self
                .threshold_7d
                .is_some_and(|threshold| week.len() >= threshold as usize),
            threshold_7d: self.threshold_7d,
            recent: events
                .iter()
                .rev()
                .take(10)
                .map(|event| (*event).clone())
                .collect(),
        }
    }
}

/// Native rate limit for page video signals, per account.
/// The nonce (lib.rs) proves the signal came from our init
/// script closure; this caps damage if the page ever learns
/// to forge one anyway.
#[derive(Debug, Default)]
pub struct VideoSignalLimiter {
    clips: HashMap<String, Vec<u64>>,
    blocks: HashMap<String, Vec<u64>>,
}

impl VideoSignalLimiter {
    fn allow(map: &mut HashMap<String, Vec<u64>>, account: &str, now: u64, cap: usize) -> bool {
        let stamps = map.entry(account.to_string()).or_default();
        stamps.retain(|ts| *ts + 3600 > now);
        if stamps.len() >= cap {
            return false;
        }
        stamps.push(now);
        true
    }

    pub fn allow_clip(&mut self, account: &str, now: u64) -> bool {
        Self::allow(&mut self.clips, account, now, MAX_AUTO_CLIPS_PER_HOUR)
    }

    pub fn allow_block(&mut self, account: &str, now: u64) -> bool {
        Self::allow(&mut self.blocks, account, now, MAX_BLOCK_SIGNALS_PER_HOUR)
    }

    pub fn forget(&mut self, account: &str) {
        self.clips.remove(account);
        self.blocks.remove(account);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000;

    fn event(ts: u64, seconds: Option<u32>, source: &str) -> VideoEvent {
        VideoEvent {
            ts,
            seconds,
            source: source.to_string(),
        }
    }

    #[test]
    fn old_state_without_ledger_deserializes_empty() {
        let ledger: VideoLedger = serde_json::from_str("{}").unwrap();
        assert!(ledger.is_empty());
        let ledger: VideoLedger =
            serde_json::from_str(r#"{"events":[{"ts":10,"source":"auto"}]}"#).unwrap();
        assert_eq!(ledger.events[0].seconds, None);
    }

    #[test]
    fn corrupt_fields_do_not_nuke_the_ledger() {
        // I3: each field/event parses independently.
        let ledger: VideoLedger = serde_json::from_str(
            r#"{"events":[{"ts":10,"source":"auto","seconds":"bad"},
                          {"ts":"bad","source":"auto"},
                          {"ts":20,"source":"manual"}],
                "block":{"windowHours":"bad"},
                "threshold7d":7}"#,
        )
        .unwrap();
        assert_eq!(ledger.events.len(), 2, "good events survive");
        assert_eq!(ledger.events[0].seconds, None, "bad seconds drop alone");
        assert!(ledger.block.is_none());
        assert_eq!(ledger.threshold_7d, Some(7));
        // Whole-ledger garbage and wrong-typed fields: empty, no error.
        let ledger: VideoLedger = serde_json::from_str(r#""garbage""#).unwrap();
        assert!(ledger.is_empty());
        let ledger: VideoLedger =
            serde_json::from_str(r#"{"events":"nope","threshold7d":"x"}"#).unwrap();
        assert!(ledger.is_empty());
    }

    #[test]
    fn corrupt_ledger_container_does_not_nuke_state() {
        #[derive(Deserialize)]
        struct Wrapper {
            #[serde(default, deserialize_with = "deserialize_ledgers")]
            #[serde(rename = "videoLedgers")]
            video_ledgers: BTreeMap<String, VideoLedger>,
        }
        let wrapper: Wrapper = serde_json::from_str(r#"{"videoLedgers":"garbage"}"#).unwrap();
        assert!(wrapper.video_ledgers.is_empty());
        let wrapper: Wrapper =
            serde_json::from_str(r#"{"videoLedgers":{"a":{"threshold7d":3},"b":42}}"#).unwrap();
        assert_eq!(wrapper.video_ledgers["a"].threshold_7d, Some(3));
        assert!(wrapper.video_ledgers["b"].is_empty());
    }

    #[test]
    fn sanitize_caps_prunes_and_rejects() {
        let mut ledger = VideoLedger {
            events: vec![
                event(NOW - RETAIN_SECS - 1, Some(5), "auto"), // too old
                event(NOW + FUTURE_SKEW_SECS + 60, Some(5), "auto"), // future
                event(NOW + 60, Some(999_999), "auto"),        // skew clamp, huge duration
                event(NOW - 10, Some(0), "bogus"),             // unknown source
                event(NOW - 20, Some(12), "manual"),
                event(NOW - 30, Some(3601), "auto"), // over the 3600 cap
            ],
            block: Some(VideoBlock {
                window_hours: 48,
                since: NOW,
                count: 1,
                path: String::new(),
            }),
            threshold_7d: Some(0),
            block_suppression: None,
            ..Default::default()
        };
        for i in 0..(MAX_EVENTS + 50) {
            ledger
                .events
                .push(event(NOW - 1000 - i as u64, None, "auto"));
        }
        let clean = ledger.sanitized(NOW);
        assert_eq!(clean.events.len(), MAX_EVENTS);
        assert!(clean.events.iter().all(|e| e.ts <= NOW));
        assert!(clean.events.iter().all(|e| e
            .seconds
            .is_none_or(|s| (1..=MAX_CLIP_SECONDS).contains(&s))));
        assert!(clean.block.is_none(), "window 48 is not a real window");
        assert!(clean.threshold_7d.is_none(), "threshold 0 dropped");
        assert!(clean.events.windows(2).all(|w| w[0].ts <= w[1].ts));
        assert_eq!(clean.events.last().unwrap().ts, NOW);
    }

    #[test]
    fn block_expiry_anchors_at_since_and_manual_never_extends() {
        // C1: estimate from oldest clip in (since-window, since].
        let mut ledger = VideoLedger {
            events: vec![event(NOW - 20 * 3600, Some(5), "auto")],
            block: Some(VideoBlock {
                window_hours: 24,
                since: NOW - 3600,
                count: 1,
                path: String::new(),
            }),
            ..Default::default()
        };
        assert_eq!(ledger.block_estimate(), Some(NOW - 20 * 3600 + 24 * 3600));
        assert!(ledger.block_active(NOW));
        // Manual correction after the sighting: no extension.
        ledger.record_manual(NOW, None);
        assert_eq!(ledger.block_estimate(), Some(NOW - 20 * 3600 + 24 * 3600));
        // Past the estimate: expired, prunes into suppression,
        // summary hides the row when nothing else remains.
        let later = NOW + 5 * 3600;
        assert!(!ledger.block_active(later));
        assert!(ledger.prune_expired_block(later));
        assert!(ledger.block.is_none());
        assert!(ledger.block_suppression.is_some());
        // No anchoring clip: estimate unknown, expires since+window.
        let ledger = VideoLedger {
            events: vec![],
            block: Some(VideoBlock {
                window_hours: 24,
                since: NOW - 25 * 3600,
                count: 1,
                path: String::new(),
            }),
            ..Default::default()
        };
        assert_eq!(ledger.block_estimate(), None);
        assert!(!ledger.block_active(NOW));
        assert!(
            !ledger.summary(NOW).blocked,
            "expired-only block is inactive"
        );
        let ledger = VideoLedger {
            block: Some(VideoBlock {
                window_hours: 24,
                since: NOW - 3600,
                count: 1,
                path: String::new(),
            }),
            ..Default::default()
        };
        assert!(ledger.summary(NOW).blocked);
        assert_eq!(
            ledger.summary(NOW).block_until,
            None,
            "unknown, not invented"
        );
    }

    #[test]
    fn reset_suppression_persists_until_count_increases() {
        // C2 native half: same count never re-marks, a new
        // occurrence (count increase) does.
        let mut ledger = VideoLedger::default();
        assert!(ledger.set_block(24, 2, "", NOW));
        assert!(ledger.reset_block(NOW + 10));
        assert!(ledger.block.is_none());
        assert!(!ledger.is_empty(), "suppression persists");
        assert!(
            !ledger.set_block(24, 2, "", NOW + 20),
            "same history phrase"
        );
        assert!(!ledger.set_block(24, 1, "", NOW + 20), "fewer occurrences");
        assert!(
            ledger.set_block(24, 3, "", NOW + 30),
            "new occurrence re-marks"
        );
        assert_eq!(ledger.block.as_ref().unwrap().since, NOW + 30);
        assert!(ledger.block_suppression.is_none(), "consumed");
        // Repeat sighting raises count, keeps since.
        assert!(ledger.set_block(24, 4, "", NOW + 600));
        assert_eq!(ledger.block.as_ref().unwrap().since, NOW + 30);
        assert!(!ledger.set_block(24, 4, "", NOW + 700));
    }

    #[test]
    fn auto_clip_clears_block_into_suppression_no_duration_dedupe() {
        let mut ledger = VideoLedger::default();
        assert!(ledger.set_block(24, 1, "", NOW));
        assert!(ledger.record_auto(NOW + 700, Some(10)));
        assert!(ledger.block.is_none(), "new clip clears the block");
        assert!(
            !ledger.set_block(24, 1, "", NOW + 800),
            "old phrase on page does not re-mark"
        );
        assert_eq!(ledger.events.len(), 1);
        // Same duration seconds later is a real second clip
        // (probe keys by src; drain is 400ms apart).
        assert!(ledger.record_auto(NOW + 705, Some(10)));
        assert_eq!(ledger.events.len(), 2);
        assert!(ledger.record_auto(NOW + 706, Some(8)));
        assert!(ledger.record_auto(NOW + 800, Some(8)));
        assert_eq!(ledger.events.len(), 4);
        // Over-cap duration records without seconds.
        assert!(ledger.record_auto(NOW + 900, Some(3601)));
        assert_eq!(ledger.events.last().unwrap().seconds, None);
    }

    #[test]
    fn manual_corrections_threshold_and_summary() {
        let mut ledger = VideoLedger::default();
        assert!(!ledger.remove_newest(), "minus on empty is a no-op");
        ledger.record_manual(NOW, None);
        ledger.record_auto(NOW + 10, Some(5));
        assert!(ledger.remove_newest());
        assert_eq!(ledger.events.len(), 1);
        assert!(ledger.set_threshold(Some(1)).is_ok());
        assert!(ledger.set_threshold(Some(0)).is_err());
        assert!(ledger.set_threshold(Some(MAX_THRESHOLD_7D + 1)).is_err());
        assert_eq!(ledger.threshold_7d, Some(1), "failed set keeps old");
        let summary = ledger.summary(NOW + 20);
        assert_eq!(summary.count7, 1);
        assert_eq!(summary.seconds7, None, "no known duration, no fake 0");
        assert!(summary.threshold_hit, "hits at >=");
        assert_eq!(summary.recent.len(), 1);
        // Next-free: oldest clip ages out of each window.
        assert_eq!(summary.next_free24, Some(NOW + 24 * 3600));
        assert_eq!(summary.next_free7, Some(NOW + 168 * 3600));
        assert_eq!(summary.block_clips_at_block, None);
        // Observed ceiling at block sighting.
        let mut blocked = VideoLedger::default();
        blocked.record_auto(NOW - 20 * 3600, Some(5));
        blocked.record_auto(NOW - 2 * 3600, Some(7));
        assert!(blocked.set_block(24, 1, "", NOW - 3600));
        let summary = blocked.summary(NOW);
        assert_eq!(summary.block_clips_at_block, Some(2));
        assert_eq!(summary.block_seconds_at_block, Some(12));
        assert_eq!(summary.block_latest_until, Some(NOW - 3600 + 24 * 3600));
    }

    #[test]
    fn block_windows_whitelisted_and_rate_limited() {
        let mut ledger = VideoLedger::default();
        for bad in [0, 2, 48, 999] {
            assert!(!ledger.set_block(bad, 1, "", NOW));
        }
        assert!(ledger.set_block(168, 1, "", NOW));
        assert!(
            !ledger.set_block(1, 1, "", NOW + 5),
            "shorter window never shortens an active longer block"
        );
        assert_eq!(ledger.block.as_ref().unwrap().window_hours, 168);
        // Suppression is scoped to the chat path.
        let mut scoped = VideoLedger::default();
        assert!(scoped.set_block(24, 3, "aaaa", NOW));
        assert!(scoped.reset_block(NOW + 10));
        assert!(!scoped.set_block(24, 3, "aaaa", NOW + 20));
        assert!(
            scoped.set_block(24, 1, "bbbb", NOW + 30),
            "genuine block in another chat still marks"
        );
        let mut limiter = VideoSignalLimiter::default();
        for i in 0..MAX_AUTO_CLIPS_PER_HOUR {
            assert!(limiter.allow_clip("a", NOW + i as u64));
        }
        assert!(!limiter.allow_clip("a", NOW + 100), "21st clip in an hour");
        assert!(limiter.allow_clip("b", NOW + 100), "per account");
        assert!(limiter.allow_clip("a", NOW + 3601), "window slides");
        for i in 0..MAX_BLOCK_SIGNALS_PER_HOUR {
            assert!(limiter.allow_block("a", NOW + i as u64));
        }
        assert!(!limiter.allow_block("a", NOW + 100));
        limiter.forget("a");
        assert!(limiter.allow_block("a", NOW + 100));
    }
    #[test]
    fn accuracy_round_ceilings_reset_manual_seconds() {
        // Persistent observed ceiling: maximum sighting kept,
        // repeat sighting does not move it, manual reset clears.
        let mut ledger = VideoLedger::default();
        ledger.record_auto(NOW - 2 * 3600, Some(10));
        ledger.record_auto(NOW - 3600, Some(5));
        assert!(ledger.set_block(24, 1, "", NOW));
        assert_eq!(ledger.observed_ceilings.len(), 1);
        assert_eq!(ledger.observed_ceilings[0].clips, 2);
        assert_eq!(ledger.observed_ceilings[0].seconds, Some(15));
        assert_eq!(ledger.observed_ceilings[0].at, NOW);
        // Repeat sighting may bump the phrase count, but the
        // ceiling observation stays at the first sighting.
        assert!(ledger.set_block(24, 2, "", NOW + 60));
        assert_eq!(ledger.observed_ceilings[0].at, NOW, "repeat keeps first");
        // Ceiling survives block expiry + sanitize round-trip.
        let clean = ledger.clone().sanitized(NOW + 25 * 3600);
        assert_eq!(clean.observed_ceilings.len(), 1);
        assert!(clean.block.is_none());
        let mut clean = clean;
        assert!(clean.clear_observed_ceilings());
        assert!(!clean.clear_observed_ceilings());
        // Crafted ceilings/reset dropped by sanitize.
        let crafted: VideoLedger = serde_json::from_str(
            r#"{"events":[],"observedCeilings":[
                {"windowHours":24,"clips":9999,"at":1800000000},
                {"windowHours":48,"clips":3,"at":1800000000},
                {"windowHours":168,"clips":4,"seconds":40,"at":1800000000}],
               "weeklyResetAt":1999999999}"#,
        )
        .unwrap();
        let clean = crafted.sanitized(NOW);
        assert_eq!(clean.observed_ceilings.len(), 1);
        assert_eq!(clean.observed_ceilings[0].window_hours, 168);
        assert_eq!(clean.weekly_reset_at, None, "far reset dropped");
        // Weekly reset range + fail-safe: passing it never
        // clears a 168h marker before the rolling estimate.
        let mut ledger = VideoLedger {
            events: vec![event(NOW - 6 * 86400, Some(10), "auto")],
            block: Some(VideoBlock {
                window_hours: 168,
                since: NOW - 3600,
                count: 1,
                path: String::new(),
            }),
            ..Default::default()
        };
        assert!(ledger.set_weekly_reset_at(NOW - 3600, NOW));
        assert!(!ledger.set_weekly_reset_at(NOW + 9 * 86400, NOW));
        assert!(ledger.block_active(NOW), "token reset is not video reopen");
        let summary = ledger.summary(NOW);
        assert!(summary.blocked);
        assert_eq!(summary.weekly_reset_at, Some(NOW - 3600));
        // Manual seconds + burst/24h summary fields.
        let mut ledger = VideoLedger::default();
        ledger.record_manual(NOW - 1800, Some(12));
        ledger.record_manual(NOW - 2 * 3600, Some(9999));
        ledger.record_auto(NOW - 23 * 3600, Some(7));
        let summary = ledger.summary(NOW);
        assert_eq!(summary.count1, 1);
        assert_eq!(summary.seconds1, Some(12));
        assert_eq!(summary.count24, 3);
        assert_eq!(summary.seconds24, Some(19), "over-cap manual secs dropped");
        assert_eq!(summary.last_recorded_at, Some(NOW - 1800));
    }
}
