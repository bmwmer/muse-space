//! Route state machine (pure, unit-tested).
//!
//! The route is global for the whole app, never per account. The core
//! safety rule: while a VPN/manual route is desired but not yet verified
//! (tunnel up + public IP proven changed), account traffic stays blocked.
//! `Connected` is only reachable through `Verified`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum RoutePref {
    #[default]
    Direct,
    Vpn,
    Manual {
        proxy_type: String, // "socks5" | "http"
        host: String,
        port: u16,
        username: String,
    },
    /// Optional VLESS/VMess route via the bundled Xray core.
    /// `profile_id` points at an alt profile in the store; the link
    /// itself stays in the encrypted vault.
    Xray {
        profile_id: String,
    },
    /// Optional SSH tunnel route to the user's own VPS.
    Ssh {
        profile_id: String,
    },
}

impl RoutePref {
    pub fn is_direct(&self) -> bool {
        matches!(self, RoutePref::Direct)
    }

    /// Short stable kind label for status/diagnostics ("direct",
    /// "vpn", "manual", "xray", "ssh"). Never contains secrets.
    pub fn kind_label(&self) -> &'static str {
        match self {
            RoutePref::Direct => "direct",
            RoutePref::Vpn => "vpn",
            RoutePref::Manual { .. } => "manual",
            RoutePref::Xray { .. } => "xray",
            RoutePref::Ssh { .. } => "ssh",
        }
    }

    pub fn alt_profile_id(&self) -> Option<&str> {
        match self {
            RoutePref::Xray { profile_id } | RoutePref::Ssh { profile_id } => {
                Some(profile_id.as_str())
            }
            _ => None,
        }
    }
}

/// Whether a manual-proxy preference is structurally usable. The
/// same rules `set_route` enforces, shared so a *remembered*
/// previous route (state file, backup) can never smuggle in a
/// proxy type/host the live form would reject — an unknown type
/// must fail closed, never silently become SOCKS5.
pub fn manual_route_valid(proxy_type: &str, host: &str, port: u16) -> bool {
    let host = host.trim();
    matches!(proxy_type, "socks5" | "http")
        && port != 0
        && !host.is_empty()
        && host.len() <= 253
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '[' | ']'))
}

/// The remembered previous non-direct route, if it still points at
/// something real. `alt_kind` resolves an alternative-route profile
/// id to its kind ("vless" | "vmess" | "ssh"). A dangling or
/// kind-mismatched reference (profile deleted, hand-edited state,
/// backup from another machine) is dropped, never restored: the
/// toggle-off path must not resurrect a route that cannot exist.
pub fn sanitized_previous_route<'a>(
    previous: Option<&RoutePref>,
    has_vpn_profile: bool,
    alt_kind: impl Fn(&str) -> Option<&'a str>,
) -> Option<RoutePref> {
    match previous? {
        RoutePref::Direct => None,
        RoutePref::Vpn => has_vpn_profile.then_some(RoutePref::Vpn),
        RoutePref::Manual {
            proxy_type,
            host,
            port,
            username,
        } => manual_route_valid(proxy_type, host, *port).then(|| RoutePref::Manual {
            proxy_type: proxy_type.clone(),
            host: host.trim().to_string(),
            port: *port,
            username: username.clone(),
        }),
        RoutePref::Xray { profile_id } => {
            alt_kind(profile_id)
                .filter(|kind| *kind != "ssh")
                .map(|_| RoutePref::Xray {
                    profile_id: profile_id.clone(),
                })
        }
        RoutePref::Ssh { profile_id } => {
            alt_kind(profile_id)
                .filter(|kind| *kind == "ssh")
                .map(|_| RoutePref::Ssh {
                    profile_id: profile_id.clone(),
                })
        }
    }
}

/// What turning "no VPN/proxy mode" off should restore: the
/// remembered previous route when it is still real, otherwise the
/// VPN when a profile exists, otherwise nothing (the caller stays
/// Direct and says so honestly instead of inventing a route).
pub fn restorable_previous_route<'a>(
    previous: Option<&RoutePref>,
    has_vpn_profile: bool,
    alt_kind: impl Fn(&str) -> Option<&'a str>,
) -> Option<RoutePref> {
    sanitized_previous_route(previous, has_vpn_profile, alt_kind)
        .or_else(|| has_vpn_profile.then_some(RoutePref::Vpn))
}

/// Serializes route requests against route applies.
///
/// A bare atomic generation is not enough: "check generation, then
/// flip the forwarder" lets a newer request (e.g. turning no-VPN
/// mode off) bump the generation and block traffic *between* the
/// check and the flip, after which the stale Direct apply flips
/// the forwarder to the real IP anyway. Likewise "bump, then
/// persist" lets two racing requests persist out of order, so a
/// restart restores the older desire. The gate makes both pairs
/// atomic under one lock:
///
/// - `request_decided` bumps the generation and runs the caller's
///   persist + fail-closed block before any other request or
///   apply section can interleave, so the persisted route is
///   always the newest request's.
/// - `run_if_current` rechecks the generation and runs the
///   caller's flip (forwarder/phase/message) under the same
///   lock, so a superseded apply's flip never runs at all.
///
/// Sections must stay short and must never call back into
/// `request`/`run_if_current` (the lock is not reentrant).
#[derive(Debug, Default)]
pub struct RouteGate {
    lock: std::sync::Mutex<()>,
    generation: std::sync::atomic::AtomicU64,
}

impl RouteGate {
    pub fn new() -> Self {
        Self::default()
    }

    /// The newest request's generation.
    pub fn current(&self) -> u64 {
        self.generation.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn is_current(&self, generation: u64) -> bool {
        self.current() == generation
    }

    /// Run `flip` only if `generation` is still the newest
    /// request, atomically against `request`: either the flip
    /// completes before the newer request registers (and that
    /// request then blocks/replaces it), or the newer request
    /// registered first and the stale flip never runs.
    pub fn run_if_current<T>(&self, generation: u64, flip: impl FnOnce() -> T) -> Option<T> {
        let _guard = self.lock.lock().unwrap();
        if !self.is_current(generation) {
            return None;
        }
        Some(flip())
    }

    /// Decide the next route and register it as one gated
    /// section. Toggle-style callers must not read the current
    /// route, drop the lock, and then request the opposite: two
    /// rapid toggles both read "VPN" and both request Direct, so
    /// the second press (meant to turn the VPN back on) leaves
    /// the real IP exposed. `decide` runs under the gate and
    /// sees the newest persisted route; returning `None` makes
    /// no request at all (idempotent no-op, nothing to restore).
    /// `register` then runs with the decided value, still under
    /// the gate (persist + fail-closed block).
    pub fn request_decided<T>(
        &self,
        decide: impl FnOnce() -> Option<T>,
        register: impl FnOnce(&T),
    ) -> Option<(u64, T)> {
        let _guard = self.lock.lock().unwrap();
        let decided = decide()?;
        let generation = self
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1;
        register(&decided);
        Some((generation, decided))
    }

    /// Like `request_decided`, but only while `expected` is
    /// still the newest generation. Auto-reconnect uses this:
    /// checking the generation, sleeping/checking the preference,
    /// and only then requesting let a user toggle landing in
    /// between be overridden by the stale reconnect.
    pub fn request_decided_if_current<T>(
        &self,
        expected: u64,
        decide: impl FnOnce() -> Option<T>,
        register: impl FnOnce(&T),
    ) -> Option<(u64, T)> {
        let _guard = self.lock.lock().unwrap();
        if !self.is_current(expected) {
            return None;
        }
        let decided = decide()?;
        let generation = self
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1;
        register(&decided);
        Some((generation, decided))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// Direct route, account webviews may load.
    Off,
    /// Switching routes; account traffic is blocked.
    Connecting,
    /// VPN/manual route verified; account webviews may load through it.
    Connected,
    /// Route failed; account traffic stays blocked (fail-closed).
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// User asked for a non-direct route (or startup restoring one).
    BeginConnect,
    /// Tunnel/proxy up and public IP proven different from the direct IP.
    Verified,
    /// Connect or probe failed, or the tunnel died mid-session.
    Failed,
    /// User asked to go back to direct.
    BeginDirect,
    /// Direct route is in place.
    DirectReady,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteMachine {
    pub phase: Phase,
}

impl Default for RouteMachine {
    fn default() -> Self {
        RouteMachine { phase: Phase::Off }
    }
}

impl RouteMachine {
    /// Account webviews may exist and load only in Off/Connected.
    pub fn traffic_allowed(&self) -> bool {
        matches!(self.phase, Phase::Off | Phase::Connected)
    }

    pub fn apply(&mut self, event: Event) -> Phase {
        self.phase = match (self.phase, event) {
            (_, Event::BeginConnect) => Phase::Connecting,
            (Phase::Connecting, Event::Verified) => Phase::Connected,
            // A verified event outside Connecting is a stale async result;
            // never let it unblock traffic.
            (phase, Event::Verified) => phase,
            (_, Event::Failed) => Phase::Failed,
            (_, Event::BeginDirect) => Phase::Connecting,
            (Phase::Connecting, Event::DirectReady) => Phase::Off,
            (phase, Event::DirectReady) => phase,
        };
        self.phase
    }
}

/// What the tunnel monitor should do after an observation.
///
/// Field bug v0.1.4: VPN connected, ~1 minute later "tunnel dropped",
/// repeat. The old monitor declared death after 3 failed `/readyz`
/// checks (~6 s). But `/readyz` only proves an ICMP pong from
/// 1.1.1.1 arrived within CheckAliveInterval+2 s — a provider that
/// rate-limits or drops ICMP makes a perfectly healthy TCP tunnel
/// look dead. Process exit is proof of death; a stale pong is only a
/// suspicion that must be cross-checked with a real TCP probe
/// through the tunnel before dropping the route.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HealthAction {
    Keep,
    /// Pong has been stale long enough: probe the exit IP through
    /// the tunnel. Probe OK (changed IP) = tunnel fine, ICMP is
    /// just blocked. Probe failed/direct = really drop.
    CrossCheck,
    Drop,
}

/// Consecutive stale-pong ticks (monitor ticks every 2 s) tolerated
/// before cross-checking: ~40 s. Traffic to a truly dead tunnel
/// fails at the SOCKS layer meanwhile, so nothing leaks by waiting.
pub const PONG_STALE_TICKS: u32 = 20;

#[derive(Debug, Default)]
pub struct HealthTracker {
    stale_ticks: u32,
}

impl HealthTracker {
    pub fn observe_process_exited(&mut self) -> HealthAction {
        self.stale_ticks = 0;
        HealthAction::Drop
    }

    pub fn observe_pong(&mut self, ready: bool) -> HealthAction {
        if ready {
            self.stale_ticks = 0;
            return HealthAction::Keep;
        }
        self.stale_ticks += 1;
        if self.stale_ticks >= PONG_STALE_TICKS {
            // Reset so a successful cross-check gets a full new
            // tolerance window instead of re-probing every tick.
            self.stale_ticks = 0;
            HealthAction::CrossCheck
        } else {
            HealthAction::Keep
        }
    }

    pub fn reset(&mut self) {
        self.stale_ticks = 0;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeOutcome {
    /// Exit IP differs from direct: route is carrying traffic.
    Changed,
    /// Exit IP equals direct IP: possible leak, confirm once more.
    Direct,
    /// Probe could not complete (timeout, echo service down, ...).
    Failed,
    /// The answer cannot be compared with the baseline
    /// (cross-family, unknown baseline, unparseable): it proves
    /// neither health nor a leak. The monitor re-baselines in
    /// the route's family like the connect-time verify does,
    /// and never drops a healthy tunnel on this alone.
    Inconclusive,
}

/// Classify a monitor exit-IP probe against the direct
/// baseline. Only a same-family equal address is a leak
/// suspicion and only a same-family different address is
/// health; everything else is inconclusive (see
/// `ip_proves_route_change` for why cross-family proves
/// nothing in either direction).
pub fn classify_monitor_probe(direct_ip: Option<&str>, route_ip: &str) -> ProbeOutcome {
    let Some(direct) = direct_ip else {
        return ProbeOutcome::Inconclusive;
    };
    match (
        direct.trim().parse::<std::net::IpAddr>(),
        route_ip.trim().parse::<std::net::IpAddr>(),
    ) {
        (Ok(direct), Ok(route)) => {
            let direct = normalize_ip(direct);
            let route = normalize_ip(route);
            if direct.is_ipv4() != route.is_ipv4() {
                ProbeOutcome::Inconclusive
            } else if direct == route {
                ProbeOutcome::Direct
            } else {
                ProbeOutcome::Changed
            }
        }
        _ => ProbeOutcome::Inconclusive,
    }
}

/// Periodic exit-IP reverify decisions. A single failed probe is
/// never a drop (echo services rate-limit and time out); a direct-IP
/// result must be confirmed by a second probe before dropping.
#[derive(Debug, Default)]
pub struct ReverifyTracker {
    failed_probes: u32,
    direct_seen: bool,
}

impl ReverifyTracker {
    pub fn observe(&mut self, outcome: ProbeOutcome) -> HealthAction {
        match outcome {
            ProbeOutcome::Changed => {
                self.failed_probes = 0;
                self.direct_seen = false;
                HealthAction::Keep
            }
            ProbeOutcome::Direct => {
                if self.direct_seen {
                    self.direct_seen = false;
                    HealthAction::Drop
                } else {
                    self.direct_seen = true;
                    HealthAction::CrossCheck
                }
            }
            ProbeOutcome::Inconclusive => {
                // Neither confirms nor clears a suspicion, and
                // is not a probe failure: keep the tunnel and
                // let the next cycle (with a re-baselined
                // direct IP) decide.
                HealthAction::Keep
            }
            ProbeOutcome::Failed => {
                self.failed_probes += 1;
                if self.failed_probes >= 3 {
                    self.failed_probes = 0;
                    // Three minutes of failed probes: cross-check
                    // tunnel health before deciding. The caller
                    // drops only if the tunnel also looks dead.
                    HealthAction::CrossCheck
                } else {
                    HealthAction::Keep
                }
            }
        }
    }

    pub fn reset(&mut self) {
        self.failed_probes = 0;
        self.direct_seen = false;
    }
}

/// Whether two probed IP strings are the same address. String
/// comparison is not enough: echo services may return different
/// textual forms of one address (expanded vs compressed IPv6, or an
/// IPv4-mapped IPv6 form), and treating those as "changed" would
/// declare a leaking route verified. Unparseable values fall back
/// to string equality.
pub fn same_ip(a: &str, b: &str) -> bool {
    use std::net::IpAddr;
    match (a.trim().parse::<IpAddr>(), b.trim().parse::<IpAddr>()) {
        (Ok(left), Ok(right)) => normalize_ip(left) == normalize_ip(right),
        _ => a.trim() == b.trim(),
    }
}

fn normalize_ip(ip: std::net::IpAddr) -> std::net::IpAddr {
    use std::net::IpAddr;
    match ip {
        // ::ffff:1.2.3.4 is the IPv4 address 1.2.3.4.
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => ip,
        },
        IpAddr::V4(_) => ip,
    }
}

/// Decide whether a probed IP proves the route changed. An
/// unknown direct baseline proves nothing: a manual proxy (no
/// tunnel health signal at all) or a same-NAT exit would be
/// declared "verified" while account traffic exits on the real
/// IP. Callers must obtain a baseline first and fail closed
/// when they cannot (see `ensure_direct_baseline`).
///
/// The two answers must also be the same address family. On a
/// dual-stack connection the direct probe can answer IPv4 while
/// the route probe answers the *same connection's* IPv6 (echo
/// endpoint fallback, proxy bypassing one family): different
/// strings, same real exit — treating that as "changed" verified
/// a leaking route. Cross-family is inconclusive, never proof;
/// the caller re-baselines in the route's family and compares
/// again (see `verify_upstream_route`).
pub fn ip_proves_route_change(direct_ip: Option<&str>, route_ip: &str) -> bool {
    let Some(direct) = direct_ip else {
        return false;
    };
    match (
        direct.trim().parse::<std::net::IpAddr>(),
        route_ip.trim().parse::<std::net::IpAddr>(),
    ) {
        (Ok(direct), Ok(route)) => {
            let direct = normalize_ip(direct);
            let route = normalize_ip(route);
            // Same family and a different address.
            direct.is_ipv4() == route.is_ipv4() && direct != route
        }
        _ => false,
    }
}

/// Whether two probed IPs are in the same address family (after
/// IPv4-mapped normalization). Unparseable values are same-family
/// with nothing.
pub fn same_ip_family(a: &str, b: &str) -> bool {
    match (
        a.trim().parse::<std::net::IpAddr>(),
        b.trim().parse::<std::net::IpAddr>(),
    ) {
        (Ok(left), Ok(right)) => normalize_ip(left).is_ipv4() == normalize_ip(right).is_ipv4(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn happy_path_vpn_on_and_off() {
        let mut m = RouteMachine::default();
        assert!(m.traffic_allowed());
        assert_eq!(m.apply(Event::BeginConnect), Phase::Connecting);
        assert!(!m.traffic_allowed());
        assert_eq!(m.apply(Event::Verified), Phase::Connected);
        assert!(m.traffic_allowed());
        assert_eq!(m.apply(Event::BeginDirect), Phase::Connecting);
        assert!(!m.traffic_allowed());
        assert_eq!(m.apply(Event::DirectReady), Phase::Off);
        assert!(m.traffic_allowed());
    }

    #[test]
    fn failure_is_fail_closed() {
        let mut m = RouteMachine::default();
        m.apply(Event::BeginConnect);
        assert_eq!(m.apply(Event::Failed), Phase::Failed);
        assert!(!m.traffic_allowed());
        // Retry from Failed goes through Connecting again.
        assert_eq!(m.apply(Event::BeginConnect), Phase::Connecting);
        assert_eq!(m.apply(Event::Verified), Phase::Connected);
        // Tunnel dies mid-session: blocked again.
        assert_eq!(m.apply(Event::Failed), Phase::Failed);
        assert!(!m.traffic_allowed());
    }

    #[test]
    fn stale_verified_never_unblocks() {
        let mut m = RouteMachine::default();
        m.apply(Event::BeginConnect);
        m.apply(Event::Failed);
        // Late success from the cancelled attempt must not unblock.
        assert_eq!(m.apply(Event::Verified), Phase::Failed);
        assert!(!m.traffic_allowed());
    }

    #[test]
    fn stale_pong_alone_never_drops_quickly() {
        // v0.1.4 dropped after 3 stale checks (~6 s). ICMP loss must
        // be tolerated far longer, then cross-checked, never dropped
        // on pong evidence alone.
        let mut t = HealthTracker::default();
        for _ in 0..(PONG_STALE_TICKS - 1) {
            assert_eq!(t.observe_pong(false), HealthAction::Keep);
        }
        assert_eq!(t.observe_pong(false), HealthAction::CrossCheck);
        // After a cross-check the tolerance window restarts.
        assert_eq!(t.observe_pong(false), HealthAction::Keep);
        // A fresh pong resets everything.
        assert_eq!(t.observe_pong(true), HealthAction::Keep);
        for _ in 0..(PONG_STALE_TICKS - 1) {
            assert_eq!(t.observe_pong(false), HealthAction::Keep);
        }
    }

    #[test]
    fn process_exit_drops_immediately() {
        let mut t = HealthTracker::default();
        assert_eq!(t.observe_process_exited(), HealthAction::Drop);
    }

    #[test]
    fn failed_probes_are_tolerated_then_cross_checked() {
        let mut t = ReverifyTracker::default();
        assert_eq!(t.observe(ProbeOutcome::Failed), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Failed), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Failed), HealthAction::CrossCheck);
        // A good probe clears the failure count.
        assert_eq!(t.observe(ProbeOutcome::Failed), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Changed), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Failed), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Failed), HealthAction::Keep);
    }

    #[test]
    fn direct_ip_must_be_confirmed_before_drop() {
        let mut t = ReverifyTracker::default();
        assert_eq!(t.observe(ProbeOutcome::Direct), HealthAction::CrossCheck);
        assert_eq!(t.observe(ProbeOutcome::Direct), HealthAction::Drop);
        // Changed in between clears the suspicion.
        let mut t = ReverifyTracker::default();
        assert_eq!(t.observe(ProbeOutcome::Direct), HealthAction::CrossCheck);
        assert_eq!(t.observe(ProbeOutcome::Changed), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Direct), HealthAction::CrossCheck);
    }

    #[test]
    fn monitor_probe_cross_family_is_inconclusive_never_leak() {
        // The monitor used to treat any not-proven-changed answer
        // as Direct, so a healthy dual-stack tunnel whose exit
        // answered in the other family was dropped as a leak.
        assert_eq!(
            classify_monitor_probe(Some("1.2.3.4"), "2001:db8::1"),
            ProbeOutcome::Inconclusive
        );
        assert_eq!(
            classify_monitor_probe(Some("2001:db8::1"), "5.6.7.8"),
            ProbeOutcome::Inconclusive
        );
        assert_eq!(
            classify_monitor_probe(None, "5.6.7.8"),
            ProbeOutcome::Inconclusive
        );
        assert_eq!(
            classify_monitor_probe(Some("1.2.3.4"), "not-an-ip"),
            ProbeOutcome::Inconclusive
        );
        // Same-family verdicts are unchanged.
        assert_eq!(
            classify_monitor_probe(Some("1.2.3.4"), "1.2.3.4"),
            ProbeOutcome::Direct
        );
        assert_eq!(
            classify_monitor_probe(Some("1.2.3.4"), "::ffff:1.2.3.4"),
            ProbeOutcome::Direct
        );
        assert_eq!(
            classify_monitor_probe(Some("1.2.3.4"), "5.6.7.8"),
            ProbeOutcome::Changed
        );
        assert_eq!(
            classify_monitor_probe(Some("2001:db8::1"), "2001:db8::2"),
            ProbeOutcome::Changed
        );
        // Inconclusive never drops and does not clear a pending
        // direct suspicion either.
        let mut t = ReverifyTracker::default();
        assert_eq!(t.observe(ProbeOutcome::Inconclusive), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Inconclusive), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Direct), HealthAction::CrossCheck);
        assert_eq!(t.observe(ProbeOutcome::Inconclusive), HealthAction::Keep);
        assert_eq!(t.observe(ProbeOutcome::Direct), HealthAction::Drop);
    }

    #[test]
    fn ip_change_proof() {
        assert!(ip_proves_route_change(Some("1.2.3.4"), "5.6.7.8"));
        assert!(!ip_proves_route_change(Some("1.2.3.4"), "1.2.3.4"));
        assert!(
            !ip_proves_route_change(None, "5.6.7.8"),
            "unknown baseline proves nothing"
        );
        // Same address, different textual form: NOT a change. A
        // string comparison here would verify a leaking route.
        assert!(!ip_proves_route_change(
            Some("2001:db8::1"),
            "2001:0db8:0000:0000:0000:0000:0000:0001"
        ));
        assert!(!ip_proves_route_change(Some("1.2.3.4"), "::ffff:1.2.3.4"));
        assert!(!ip_proves_route_change(Some("::ffff:0102:0304"), "1.2.3.4"));
        assert!(same_ip("2001:DB8::1", "2001:db8:0:0:0:0:0:1"));
        assert!(!same_ip("1.2.3.4", "1.2.3.5"));
        // Cross-family answers prove nothing: a dual-stack direct
        // connection answers v4 to one probe and its own v6 to
        // the other, and that must not verify a leaking route.
        assert!(!ip_proves_route_change(Some("1.2.3.4"), "2001:db8::1"));
        assert!(!ip_proves_route_change(Some("2001:db8::1"), "5.6.7.8"));
        assert!(ip_proves_route_change(Some("2001:db8::1"), "2001:db8::2"));
        // IPv4-mapped route answer is family v4 after normalize.
        assert!(ip_proves_route_change(Some("1.2.3.4"), "::ffff:5.6.7.8"));
        // Garbage never proves anything.
        assert!(!ip_proves_route_change(Some("1.2.3.4"), "not-an-ip"));
        assert!(!ip_proves_route_change(Some("junk"), "5.6.7.8"));
        assert!(same_ip_family("1.2.3.4", "::ffff:5.6.7.8"));
        assert!(!same_ip_family("1.2.3.4", "2001:db8::1"));
    }

    fn manual(proxy_type: &str, host: &str, port: u16) -> RoutePref {
        RoutePref::Manual {
            proxy_type: proxy_type.to_string(),
            host: host.to_string(),
            port,
            username: "user".to_string(),
        }
    }

    #[test]
    fn previous_route_restore_matrix() {
        let no_alt = |_: &str| None;
        // Nothing remembered, no VPN profile: nothing to restore.
        assert_eq!(restorable_previous_route(None, false, no_alt), None);
        // Nothing remembered but a VPN profile exists: restore VPN.
        assert_eq!(
            restorable_previous_route(None, true, no_alt),
            Some(RoutePref::Vpn)
        );
        // A remembered Direct is not a previous route.
        assert_eq!(
            restorable_previous_route(Some(&RoutePref::Direct), false, no_alt),
            None
        );
        // Remembered VPN without any profile left is dangling.
        assert_eq!(
            restorable_previous_route(Some(&RoutePref::Vpn), false, no_alt),
            None
        );
        assert_eq!(
            restorable_previous_route(Some(&RoutePref::Vpn), true, no_alt),
            Some(RoutePref::Vpn)
        );
        // Manual previous restores exactly (host trimmed), no VPN
        // profile needed.
        assert_eq!(
            restorable_previous_route(
                Some(&manual("socks5", " proxy.example ", 1080)),
                false,
                no_alt
            ),
            Some(manual("socks5", "proxy.example", 1080))
        );
        // Crafted manual previous (unknown type / scheme host /
        // zero port) is dropped, then the VPN fallback applies.
        for bad in [
            manual("https", "proxy.example", 8080),
            manual("socks5", "https://proxy.example", 1080),
            manual("socks5", "proxy.example", 0),
            manual("socks5", "", 1080),
        ] {
            assert_eq!(sanitized_previous_route(Some(&bad), true, no_alt), None);
            assert_eq!(
                restorable_previous_route(Some(&bad), true, no_alt),
                Some(RoutePref::Vpn)
            );
            assert_eq!(restorable_previous_route(Some(&bad), false, no_alt), None);
        }
    }

    #[test]
    fn previous_alt_route_must_still_exist_with_matching_kind() {
        let kinds = |id: &str| match id {
            "x1" => Some("vless"),
            "s1" => Some("ssh"),
            _ => None,
        };
        let xray = RoutePref::Xray {
            profile_id: "x1".to_string(),
        };
        let ssh = RoutePref::Ssh {
            profile_id: "s1".to_string(),
        };
        assert_eq!(
            restorable_previous_route(Some(&xray), false, kinds),
            Some(xray)
        );
        assert_eq!(
            restorable_previous_route(Some(&ssh), false, kinds),
            Some(ssh)
        );
        // Deleted profile: dangling, falls back to VPN if present.
        let gone = RoutePref::Xray {
            profile_id: "gone".to_string(),
        };
        assert_eq!(restorable_previous_route(Some(&gone), false, kinds), None);
        assert_eq!(
            restorable_previous_route(Some(&gone), true, kinds),
            Some(RoutePref::Vpn)
        );
        // Kind mismatch (SSH route at a VLESS profile and back).
        let wrong = RoutePref::Ssh {
            profile_id: "x1".to_string(),
        };
        assert_eq!(restorable_previous_route(Some(&wrong), false, kinds), None);
        let wrong = RoutePref::Xray {
            profile_id: "s1".to_string(),
        };
        assert_eq!(restorable_previous_route(Some(&wrong), false, kinds), None);
    }

    // Regression (verifier C1): a stale Direct apply must never
    // flip the forwarder after a newer request (toggle off) has
    // registered, and racing requests must persist in generation
    // order so a restart cannot restore the older desire.
    #[test]
    fn gate_stale_flip_never_runs_after_newer_request() {
        let gate = RouteGate::new();
        let direct = gate.request_decided(|| Some(()), |_| {}).unwrap().0;
        let _vpn = gate.request_decided(|| Some(()), |_| {}).unwrap().0;
        let flipped = std::sync::atomic::AtomicBool::new(false);
        let ran = gate.run_if_current(direct, || {
            flipped.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        assert!(ran.is_none(), "stale apply section must not run");
        assert!(
            !flipped.load(std::sync::atomic::Ordering::SeqCst),
            "stale Direct must not flip the forwarder after toggle off"
        );
    }

    #[test]
    fn gate_flip_and_request_are_mutually_exclusive() {
        use std::sync::{Arc, Barrier, Mutex};
        let gate = Arc::new(RouteGate::new());
        let direct = gate.request_decided(|| Some(()), |_| {}).unwrap().0;
        let order = Arc::new(Mutex::new(Vec::new()));
        let flip_started = Arc::new(Barrier::new(2));
        let release_flip = Arc::new(Barrier::new(2));

        // The Direct flip starts first and holds the gate; the
        // toggle-off request must wait, then register after it —
        // never slip its bump+block between check and flip.
        let flipper = {
            let gate = gate.clone();
            let order = order.clone();
            let flip_started = flip_started.clone();
            let release_flip = release_flip.clone();
            std::thread::spawn(move || {
                gate.run_if_current(direct, || {
                    order.lock().unwrap().push("flip");
                    flip_started.wait();
                    release_flip.wait();
                })
            })
        };
        flip_started.wait();
        let requester = {
            let gate = gate.clone();
            let order = order.clone();
            std::thread::spawn(move || {
                gate.request_decided(|| Some(()), |_| order.lock().unwrap().push("request"))
                    .unwrap()
                    .0
            })
        };
        // Give the requester every chance to interleave; it must
        // still be blocked behind the flip.
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert_eq!(*order.lock().unwrap(), ["flip"]);
        release_flip.wait();
        assert!(flipper.join().unwrap().is_some());
        let vpn = requester.join().unwrap();
        assert_eq!(*order.lock().unwrap(), ["flip", "request"]);
        assert!(gate.is_current(vpn));
        assert!(!gate.is_current(direct));
    }

    #[test]
    fn gate_concurrent_requests_persist_in_generation_order() {
        use std::sync::{Arc, Mutex};
        let gate = Arc::new(RouteGate::new());
        let persisted = Arc::new(Mutex::new(Vec::new()));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let gate = gate.clone();
                let persisted = persisted.clone();
                std::thread::spawn(move || {
                    // The register closure runs after the bump
                    // under the gate, so it observes its own
                    // generation; persists must land in that
                    // order, newest last.
                    gate.request_decided(
                        || Some(()),
                        |_| persisted.lock().unwrap().push(gate.current()),
                    )
                    .unwrap()
                    .0
                })
            })
            .collect();
        let mut generations: Vec<u64> = threads.into_iter().map(|t| t.join().unwrap()).collect();
        generations.sort_unstable();
        assert_eq!(generations, (1..=8).collect::<Vec<_>>());
        assert_eq!(
            *persisted.lock().unwrap(),
            (1..=8).collect::<Vec<_>>(),
            "persist order must match generation order (restart restores newest)"
        );
    }
    #[test]
    fn gate_decided_toggles_alternate_under_race() {
        // Two rapid VPN toggles: each decision must see the route
        // the previous request persisted, so they alternate
        // instead of both requesting Direct.
        use std::sync::{Arc, Mutex};
        let gate = Arc::new(RouteGate::new());
        let route_is_vpn = Arc::new(Mutex::new(true));
        let threads: Vec<_> = (0..2)
            .map(|_| {
                let gate = gate.clone();
                let route_is_vpn = route_is_vpn.clone();
                std::thread::spawn(move || {
                    gate.request_decided(
                        || Some(!*route_is_vpn.lock().unwrap()),
                        |next| *route_is_vpn.lock().unwrap() = *next,
                    )
                    .map(|(_, next)| next)
                })
            })
            .collect();
        let mut decided: Vec<bool> = threads
            .into_iter()
            .map(|t| t.join().unwrap().unwrap())
            .collect();
        decided.sort_unstable();
        assert_eq!(decided, [false, true], "toggles must alternate");
        assert!(
            *route_is_vpn.lock().unwrap(),
            "back to VPN after two presses"
        );
    }

    #[test]
    fn gate_decided_none_and_stale_if_current_make_no_request() {
        let gate = RouteGate::new();
        let first = gate.request_decided(|| Some(()), |_| {}).unwrap().0;
        // Idempotent no-op: no bump, no register.
        let registered = std::sync::atomic::AtomicBool::new(false);
        let none = gate.request_decided(
            || None::<()>,
            |_| registered.store(true, std::sync::atomic::Ordering::SeqCst),
        );
        assert!(none.is_none());
        assert!(!registered.load(std::sync::atomic::Ordering::SeqCst));
        assert_eq!(gate.current(), first);
        // A newer request supersedes a pending reconnect: the
        // stale if-current request must not bump or register.
        let _newer = gate.request_decided(|| Some(()), |_| {}).unwrap().0;
        let stale = gate.request_decided_if_current(
            first,
            || Some(()),
            |_| registered.store(true, std::sync::atomic::Ordering::SeqCst),
        );
        assert!(stale.is_none());
        assert!(!registered.load(std::sync::atomic::Ordering::SeqCst));
        // The current generation may still request.
        let current = gate.current();
        assert!(gate
            .request_decided_if_current(current, || Some(()), |_| {})
            .is_some());
    }
}
