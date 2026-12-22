//! Opt-in auto-approve for Muse approval prompts.
//!
//! Account pages have zero Tauri IPC, so the clicker is a plain page
//! script (`autoapprove.js`) installed on account webviews only, next
//! to the isolation and radar scripts. It is self-gating: Rust pushes
//! the current setting into `window.__museDeckAutoApprove.enabled`
//! after every page load and on every toggle, and the script clicks
//! nothing while that is false. The setting defaults to off.
//!
//! The script clicks an approve button only inside a card that also
//! holds a deny button and talks about approval; it never clicks deny,
//! and it skips microphone/camera/location/notification cards so a
//! page click can never grant media access behind the native permission
//! handler's back.
//!
//! Every scheduled click first navigates to `SIGNAL_PREFIX + "clicked"`,
//! which the Rust navigation handler intercepts, denies, and records as an
//! activity entry for that account. The token carries no account id: the
//! id comes from the webview closure, so one account's page cannot report
//! for another.

/// Path prefix the page script navigates to before a click;
/// intercepted in `on_navigation` and never actually loaded.
pub const SIGNAL_PREFIX: &str = "/__muse-deck-approve/";

const CLICKED: &str = "clicked";

/// Rolling-window cap per account: after this many automatic approvals
/// within [CAP_WINDOW_SECS], the script pauses until the oldest event
/// expires. A safety net against a looping agent, not a quota.
pub const HOURLY_CAP: usize = 20;
pub const CAP_WINDOW_SECS: u64 = 3600;

const SCRIPT: &str = include_str!("autoapprove.js");

/// Initialization script for account webviews. Always installed; it
/// does nothing until the live config says enabled.
pub fn init_script() -> &'static str {
    SCRIPT
}

/// Push the current setting into an already-loaded page. Called after
/// every page load and whenever the setting changes, so a reload can
/// never resurrect a stale value: the script keeps no copy of its own.
/// `paused_until_ms` is the end of the hourly-cap window (0 = not
/// paused); the script resumes by itself when it passes.
pub fn update_script(enabled: bool, paused_until_ms: u64) -> String {
    format!(
        "try{{var c=window.__museDeckAutoApprove=window.__museDeckAutoApprove||{{}};c.enabled={};c.pausedUntil={};}}catch(e){{}}",
        if enabled { "true" } else { "false" },
        paused_until_ms
    )
}

/// Per-account rolling window of automatic approvals (unix seconds).
/// Memory only: a restart forgets it, which is honest for a safety cap.
#[derive(Debug, Default)]
pub struct ApprovalWindow {
    events: std::collections::VecDeque<u64>,
}

impl ApprovalWindow {
    /// Record one approval at `now`, pruning events older than the
    /// window first. Returns the pause end (unix secs) when the cap is
    /// reached, so the caller can stop the page and tell the user.
    pub fn record(&mut self, now: u64) -> Option<u64> {
        self.prune(now);
        self.events.push_back(now);
        self.paused_until(now)
    }

    /// Pause end if the cap is currently reached (also prunes).
    pub fn paused_until(&mut self, now: u64) -> Option<u64> {
        self.prune(now);
        if self.events.len() >= HOURLY_CAP {
            self.events.front().map(|first| first + CAP_WINDOW_SECS)
        } else {
            None
        }
    }

    fn prune(&mut self, now: u64) {
        // Copy the front value: holding the reference across
        // pop_front would borrow the deque both ways.
        while let Some(&front) = self.events.front() {
            if now >= front + CAP_WINDOW_SECS {
                self.events.pop_front();
            } else {
                break;
            }
        }
    }
}

pub fn is_signal_path(path: &str) -> bool {
    path.starts_with(SIGNAL_PREFIX)
}

/// Exact token match: any other path under the prefix is not a click
/// report (and is still denied by the caller).
pub fn is_clicked_signal(path: &str) -> bool {
    path.strip_prefix(SIGNAL_PREFIX) == Some(CLICKED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signal_tokens_are_exact() {
        assert!(is_signal_path("/__muse-deck-approve/clicked"));
        assert!(is_clicked_signal("/__muse-deck-approve/clicked"));
        for path in [
            "/__muse-deck-approve/",
            "/__muse-deck-approve/clicked/other-account",
            "/__muse-deck-approve/deny",
            "/chat/123",
        ] {
            assert!(!is_clicked_signal(path), "{path}");
        }
        assert!(!is_signal_path("/chat/123"));
    }

    #[test]
    fn update_script_pushes_the_live_flag() {
        assert!(update_script(true, 0).contains("c.enabled=true"));
        assert!(update_script(false, 0).contains("c.enabled=false"));
        assert!(update_script(true, 1_700_000_000_000).contains("c.pausedUntil=1700000000000"));
        // No persistence of its own: the flag lives in memory only,
        // so a stale stored value can never re-enable clicking.
        assert!(!update_script(true, 0).contains("localStorage"));
    }

    #[test]
    fn hourly_cap_pauses_then_resumes_when_the_oldest_expires() {
        let mut window = ApprovalWindow::default();
        // 19 approvals in the first minute: still running.
        for i in 0..(HOURLY_CAP as u64 - 1) {
            assert_eq!(window.record(1_000 + i), None);
        }
        // The 20th reaches the cap: paused until the oldest + 1 hour.
        assert_eq!(
            window.record(1_019),
            Some(1_000 + CAP_WINDOW_SECS)
        );
        // Still paused mid-window.
        assert_eq!(
            window.paused_until(3_000),
            Some(1_000 + CAP_WINDOW_SECS)
        );
        // One second after the oldest expires, one slot is free again.
        assert_eq!(window.paused_until(1_000 + CAP_WINDOW_SECS), None);
    }

    #[test]
    fn cap_window_is_rolling_not_a_fixed_hour() {
        let mut window = ApprovalWindow::default();
        for i in 0..(HOURLY_CAP as u64 - 1) {
            window.record(100 + i);
        }
        // 20th at t=119 pauses until t=3700.
        assert_eq!(window.record(119), Some(3_700));
        // A burst right after the window ends cannot happen silently:
        // the old events are pruned before new ones count.
        assert_eq!(window.paused_until(3_700), None);
        assert_eq!(window.record(3_701), None);
    }

    #[test]
    fn script_is_gated_and_never_targets_deny() {
        let script = init_script();
        // Host gate and self-gate.
        assert!(script.contains("muse.ai"));
        assert!(script.contains("__museDeckAutoApproveRunner"));
        // Off by default.
        assert!(script.contains("cfg.enabled === true"));
        // The click target is only ever an allow/approve button...
        assert!(script.contains(r#"if (kind !== "all" && kind !== "once") continue;"#));
        // ...and deny exists only as a classifier.
        assert!(script.contains("DENY.test(label)"));
        assert!(!script.contains("realClick(deny"));
        // Media cards are skipped.
        assert!(script.contains("UNSAFE.test(cardText)"));
        // Click is delayed and re-checked.
        assert!(script.contains("if (!cfg.enabled || Date.now() < cfg.pausedUntil) return;"));
        assert!(script.contains("if (!target.isConnected || !visible(target)) return;"));
    }
}
