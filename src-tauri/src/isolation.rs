//! Privacy isolation for account pages: timezone, language, geolocation
//! and voice-call (WebRTC) signals presented to muse.ai.
//!
//! The route (VPN/manual/direct) decides the IP. This module decides
//! what the *browser* claims about where the user is, so a Singapore
//! exit IP is not contradicted by an Asia/Jakarta browser timezone.
//!
//! Honest limits (also in the README): this is an initialization
//! script, so it covers the JS-visible signals (Intl, Date,
//! navigator.language, geolocation, RTCPeerConnection). Voice calls
//! run ICE-TCP only on desktop (see voice_tcp.js): UDP candidates,
//! STUN, and UDP TURN are stripped so media cannot bypass the route
//! over UDP, while dictation and calls keep working. The full-block
//! opt-out also denies the microphone natively (lib.rs), dictation
//! included, in every frame. It cannot
//! change the timezone stored server-side on the Muse account itself,
//! the Accept-Language header on macOS/Linux (Windows gets
//! --accept-lang at startup), or hardware/screen fingerprint signals,
//! which we deliberately do not spoof: inconsistent values are easier
//! to detect than honest ones and can break sign-in.

use crate::route::RoutePref;
use crate::store::VpnProfileMeta;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IsolationSettings {
    /// "auto" | "custom" | "system"
    pub timezone_mode: String,
    pub custom_timezone: String,
    /// "auto" | "custom" | "system"
    pub language_mode: String,
    pub custom_language: String,
    /// "block" | "fake" | "system"
    pub geolocation: String,
    /// Explicit full-block opt-out for voice calls. Default false:
    /// calls run TCP-only. The legacy `blockWebrtc` field (default
    /// true in older versions, when WebRTC was blocked outright)
    /// is recognised only to be ignored on load — a stored legacy
    /// true must not keep the call blocked after the upgrade, so
    /// it never maps onto this field.
    pub block_voice_call: bool,
    #[serde(rename = "blockWebrtc", default, skip_serializing)]
    pub legacy_block_webrtc: Option<bool>,
}

impl Default for IsolationSettings {
    fn default() -> Self {
        IsolationSettings {
            timezone_mode: "auto".to_string(),
            custom_timezone: "Asia/Singapore".to_string(),
            language_mode: "auto".to_string(),
            custom_language: "en-SG".to_string(),
            geolocation: "block".to_string(),
            block_voice_call: false,
            legacy_block_webrtc: None,
        }
    }
}

impl IsolationSettings {
    pub fn sanitized(mut self) -> Self {
        if !["auto", "custom", "system"].contains(&self.timezone_mode.as_str()) {
            self.timezone_mode = "auto".to_string();
        }
        if !["auto", "custom", "system"].contains(&self.language_mode.as_str()) {
            self.language_mode = "auto".to_string();
        }
        if !["block", "fake", "system"].contains(&self.geolocation.as_str()) {
            self.geolocation = "block".to_string();
        }
        if timezone_info(&self.custom_timezone).is_none() {
            self.custom_timezone = "Asia/Singapore".to_string();
        }
        if !valid_language(&self.custom_language) {
            self.custom_language = "en-SG".to_string();
        }
        // Migration: the legacy WebRTC block is dropped, never
        // carried into block_voice_call (see the field docs).
        self.legacy_block_webrtc = None;
        self
    }
}

pub fn valid_language(value: &str) -> bool {
    let mut parts = value.split('-');
    let lang = parts.next().unwrap_or("");
    let region = parts.next();
    parts.next().is_none()
        && (2..=3).contains(&lang.len())
        && lang.chars().all(|c| c.is_ascii_lowercase())
        && region
            .map(|r| r.len() == 2 && r.chars().all(|c| c.is_ascii_uppercase()))
            .unwrap_or(true)
}

/// One known place: IANA timezone, default locale, city coordinates
/// (used only for the opt-in fake geolocation), and the tokens that
/// identify it in a profile name or endpoint host.
pub struct Place {
    pub timezone: &'static str,
    pub language: &'static str,
    pub latitude: f64,
    pub longitude: f64,
    pub tokens: &'static [&'static str],
}

pub const PLACES: &[Place] = &[
    Place {
        timezone: "Asia/Singapore",
        language: "en-SG",
        latitude: 1.3521,
        longitude: 103.8198,
        tokens: &["singapore", "sg", "sin"],
    },
    Place {
        timezone: "Australia/Sydney",
        language: "en-AU",
        latitude: -33.8688,
        longitude: 151.2093,
        tokens: &["sydney", "syd", "australia", "au"],
    },
    Place {
        timezone: "Australia/Melbourne",
        language: "en-AU",
        latitude: -37.8136,
        longitude: 144.9631,
        tokens: &["melbourne", "mel"],
    },
    Place {
        timezone: "Australia/Perth",
        language: "en-AU",
        latitude: -31.9505,
        longitude: 115.8605,
        tokens: &["perth", "per"],
    },
    Place {
        timezone: "Australia/Brisbane",
        language: "en-AU",
        latitude: -27.4698,
        longitude: 153.0251,
        tokens: &["brisbane", "bne"],
    },
    Place {
        timezone: "Pacific/Auckland",
        language: "en-NZ",
        latitude: -36.8485,
        longitude: 174.7633,
        tokens: &["auckland", "new zealand", "nz"],
    },
    Place {
        timezone: "Asia/Tokyo",
        language: "ja-JP",
        latitude: 35.6762,
        longitude: 139.6503,
        tokens: &["tokyo", "japan", "jp", "nrt", "hnd"],
    },
    Place {
        timezone: "Asia/Seoul",
        language: "ko-KR",
        latitude: 37.5665,
        longitude: 126.9780,
        tokens: &["seoul", "korea", "kr", "icn"],
    },
    Place {
        timezone: "Asia/Hong_Kong",
        language: "en-HK",
        latitude: 22.3193,
        longitude: 114.1694,
        tokens: &["hong kong", "hk", "hkg"],
    },
    Place {
        timezone: "Asia/Taipei",
        language: "zh-TW",
        latitude: 25.0330,
        longitude: 121.5654,
        tokens: &["taipei", "taiwan", "tw", "tpe"],
    },
    Place {
        timezone: "Asia/Kuala_Lumpur",
        language: "en-MY",
        latitude: 3.1390,
        longitude: 101.6869,
        tokens: &["kuala lumpur", "malaysia", "my", "kul"],
    },
    Place {
        timezone: "Asia/Jakarta",
        language: "id-ID",
        latitude: -6.2088,
        longitude: 106.8456,
        tokens: &["jakarta", "indonesia", "id", "cgk"],
    },
    Place {
        timezone: "Asia/Bangkok",
        language: "th-TH",
        latitude: 13.7563,
        longitude: 100.5018,
        tokens: &["bangkok", "thailand", "th", "bkk"],
    },
    Place {
        timezone: "Asia/Manila",
        language: "en-PH",
        latitude: 14.5995,
        longitude: 120.9842,
        tokens: &["manila", "philippines", "ph", "mnl"],
    },
    Place {
        timezone: "Asia/Ho_Chi_Minh",
        language: "vi-VN",
        latitude: 10.8231,
        longitude: 106.6297,
        tokens: &["ho chi minh", "saigon", "vietnam", "vn", "sgn"],
    },
    Place {
        timezone: "Asia/Kolkata",
        language: "en-IN",
        latitude: 19.0760,
        longitude: 72.8777,
        tokens: &["mumbai", "india", "in", "bom", "delhi", "del"],
    },
    Place {
        timezone: "Asia/Dubai",
        language: "en-AE",
        latitude: 25.2048,
        longitude: 55.2708,
        tokens: &["dubai", "uae", "ae", "dxb"],
    },
    Place {
        timezone: "Europe/London",
        language: "en-GB",
        latitude: 51.5074,
        longitude: -0.1278,
        tokens: &["london", "united kingdom", "uk", "gb", "lhr"],
    },
    Place {
        timezone: "Europe/Dublin",
        language: "en-IE",
        latitude: 53.3498,
        longitude: -6.2603,
        tokens: &["dublin", "ireland", "ie", "dub"],
    },
    Place {
        timezone: "Europe/Paris",
        language: "fr-FR",
        latitude: 48.8566,
        longitude: 2.3522,
        tokens: &["paris", "france", "fr", "cdg"],
    },
    Place {
        timezone: "Europe/Berlin",
        language: "de-DE",
        latitude: 52.5200,
        longitude: 13.4050,
        tokens: &["berlin", "frankfurt", "germany", "de", "fra", "ber"],
    },
    Place {
        timezone: "Europe/Amsterdam",
        language: "nl-NL",
        latitude: 52.3676,
        longitude: 4.9041,
        tokens: &["amsterdam", "netherlands", "nl", "ams"],
    },
    // Proton VPN Free countries (verified against Proton's support
    // pages 2026-12-18): NL, JP, RO, PL, NO, CH, SG, MX, CA, US.
    Place {
        timezone: "Europe/Bucharest",
        language: "ro-RO",
        latitude: 44.4268,
        longitude: 26.1025,
        tokens: &["bucharest", "romania", "ro", "otp"],
    },
    Place {
        timezone: "Europe/Warsaw",
        language: "pl-PL",
        latitude: 52.2297,
        longitude: 21.0122,
        tokens: &["warsaw", "poland", "pl", "waw"],
    },
    Place {
        timezone: "Europe/Oslo",
        language: "nb-NO",
        latitude: 59.9139,
        longitude: 10.7522,
        tokens: &["oslo", "norway", "no", "osl"],
    },
    Place {
        timezone: "America/Mexico_City",
        language: "es-MX",
        latitude: 19.4326,
        longitude: -99.1332,
        tokens: &["mexico city", "mexico", "mx", "mex"],
    },
    Place {
        timezone: "Europe/Zurich",
        language: "de-CH",
        latitude: 47.3769,
        longitude: 8.5417,
        tokens: &["zurich", "switzerland", "ch", "zrh"],
    },
    Place {
        timezone: "Europe/Stockholm",
        language: "sv-SE",
        latitude: 59.3293,
        longitude: 18.0686,
        tokens: &["stockholm", "sweden", "se", "arn"],
    },
    Place {
        timezone: "Europe/Madrid",
        language: "es-ES",
        latitude: 40.4168,
        longitude: -3.7038,
        tokens: &["madrid", "spain", "es", "mad"],
    },
    Place {
        timezone: "Europe/Rome",
        language: "it-IT",
        latitude: 41.9028,
        longitude: 12.4964,
        tokens: &["rome", "milan", "italy", "it", "mxp"],
    },
    Place {
        timezone: "America/New_York",
        language: "en-US",
        latitude: 40.7128,
        longitude: -74.0060,
        tokens: &[
            "new york",
            "nyc",
            "jfk",
            "ewr",
            "ashburn",
            "iad",
            "united states",
            "usa",
            "us",
        ],
    },
    Place {
        timezone: "America/Chicago",
        language: "en-US",
        latitude: 41.8781,
        longitude: -87.6298,
        tokens: &["chicago", "ord", "dallas", "dal", "dfw"],
    },
    Place {
        timezone: "America/Denver",
        language: "en-US",
        latitude: 39.7392,
        longitude: -104.9903,
        tokens: &["denver", "den", "phoenix", "phx"],
    },
    Place {
        timezone: "America/Los_Angeles",
        language: "en-US",
        latitude: 34.0522,
        longitude: -118.2437,
        tokens: &[
            "los angeles",
            "lax",
            "san jose",
            "sjc",
            "seattle",
            "sea",
            "san francisco",
            "sfo",
        ],
    },
    Place {
        timezone: "America/Toronto",
        language: "en-CA",
        latitude: 43.6532,
        longitude: -79.3832,
        tokens: &["toronto", "canada", "ca", "yyz", "vancouver", "yvr"],
    },
    Place {
        timezone: "America/Sao_Paulo",
        language: "pt-BR",
        latitude: -23.5505,
        longitude: -46.6333,
        tokens: &["sao paulo", "brazil", "br", "gru"],
    },
    Place {
        timezone: "Africa/Johannesburg",
        language: "en-ZA",
        latitude: -26.2041,
        longitude: 28.0473,
        tokens: &["johannesburg", "south africa", "za", "jnb"],
    },
    Place {
        timezone: "UTC",
        language: "en-US",
        latitude: 0.0,
        longitude: 0.0,
        tokens: &["utc"],
    },
];

pub fn timezone_info(timezone: &str) -> Option<&'static Place> {
    PLACES.iter().find(|p| p.timezone == timezone)
}

/// Tokens that are also ordinary English words. In a profile *name*
/// they only count in their uppercase code form ("NO-FREE", "IN -
/// Mumbai"); lowercase/titlecase occurrences are prose ("My VPN -
/// Amsterdam" is Amsterdam, not Kuala Lumpur). In an endpoint host
/// they are structured codes and count as-is.
const AMBIGUOUS_TOKENS: &[&str] = &["in", "it", "my", "no", "per", "sea", "mad", "ber", "del"];

/// Detect the place a VPN profile points at, from its endpoint host
/// first (structured provider hostname, e.g. "sin-17.example") and
/// then its name ("SG - Laksa"). Tokens match on word boundaries so
/// "single" does not hit Singapore. When several places match, the
/// earliest mention wins — profile names put the exit first
/// ("Amsterdam via Singapore"), and the old PLACES-order scan let
/// Singapore beat every later-listed country regardless of the name.
pub fn detect_place(profile: &VpnProfileMeta) -> Option<&'static Place> {
    detect_in(&profile.endpoint_host, true).or_else(|| detect_in(&profile.name, false))
}

fn detect_in(text: &str, structured: bool) -> Option<&'static Place> {
    // (word, byte position, was-uppercase) in original case.
    let mut words: Vec<(String, usize, bool)> = Vec::new();
    let mut start: Option<usize> = None;
    for (i, c) in text.char_indices().chain([(text.len(), ' ')]) {
        if c.is_alphanumeric() {
            start.get_or_insert(i);
        } else if let Some(begin) = start.take() {
            let word = &text[begin..i];
            let uppercase =
                word.chars().any(|c| c.is_alphabetic()) && word.chars().all(|c| !c.is_lowercase());
            words.push((word.to_lowercase(), begin, uppercase));
        }
    }
    let lowered = text.to_lowercase();
    // Best match: earliest position, then longest token.
    let mut best: Option<(usize, usize, &'static Place)> = None;
    let mut consider = |pos: usize, token_len: usize, place: &'static Place| {
        let better = match best {
            None => true,
            Some((best_pos, best_len, _)) => {
                pos < best_pos || (pos == best_pos && token_len > best_len)
            }
        };
        if better {
            best = Some((pos, token_len, place));
        }
    };
    for place in PLACES {
        for token in place.tokens {
            if token.contains(' ') {
                if let Some(pos) = lowered.find(token) {
                    consider(pos, token.len(), place);
                }
            } else {
                for (word, pos, uppercase) in &words {
                    if word == token
                        && (structured || *uppercase || !AMBIGUOUS_TOKENS.contains(token))
                    {
                        consider(*pos, token.len(), place);
                    }
                }
            }
        }
    }
    best.map(|(_, _, place)| place)
}

/// What account pages will actually present right now.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveIsolation {
    /// None = system timezone (no spoof).
    pub timezone: Option<String>,
    pub language: Option<String>,
    /// "block" | "fake" | "system"
    pub geolocation: String,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    /// Final page-visible voice block: the user's full-block
    /// opt-out, or true while the route is not proven / locked
    /// (overlaid by lib.rs, which owns route state).
    pub block_voice_call: bool,
    /// "granted" | "denied" | "prompt" for this account on muse.ai.
    /// Filled per account by the caller; `effective()` defaults both
    /// to "prompt" because it does not know the account.
    pub microphone: String,
    pub camera: String,
    /// Human-readable source, e.g. "Auto · SG - Laksa".
    pub source: String,
}

pub fn effective(
    settings: &IsolationSettings,
    route: &RoutePref,
    selected_profile: Option<&VpnProfileMeta>,
) -> EffectiveIsolation {
    let settings = settings.clone().sanitized();
    // Auto follows the *selected* VPN profile's country at all times,
    // including while the VPN is off / route is Direct. Presenting the
    // system timezone on Direct while the language (and the profile the
    // user is about to connect) says Singapore is exactly the
    // inconsistent fingerprint the owner caught in the leak test
    // (Asia/Jakarta + en-SG): timezone and language must always come
    // as a pair from the same profile. Auto NEVER presents the real
    // system timezone/language (owner's hard rule: no leak before
    // connecting, even with no profile at all) — with no profile, or
    // a profile/route whose country is unknown, Auto presents the
    // neutral built-in pair UTC + en-US until the user picks a
    // profile. System values appear only when the user explicitly
    // chooses System mode.
    // A manual/Xray/SSH route exits wherever that endpoint is;
    // presenting the selected WireGuard profile's country next
    // to a different exit is a mismatched fingerprint. Auto on
    // those routes presents the neutral pair (Custom can match
    // the endpoint deliberately). Direct/VPN keep the profile
    // pair so toggling never flips the fingerprint.
    let manual_route = matches!(
        route,
        RoutePref::Manual { .. } | RoutePref::Xray { .. } | RoutePref::Ssh { .. }
    );
    let (auto_place, auto_source): (Option<&Place>, String) = if manual_route {
        (
            timezone_info("UTC"),
            "Auto · manual route location unknown, neutral UTC (set Custom to match)".to_string(),
        )
    } else {
        match selected_profile {
            Some(profile) => match detect_place(profile) {
                Some(place) => (Some(place), format!("Auto · {}", profile.name)),
                None => (
                    timezone_info("UTC"),
                    "Auto · profile location unknown, neutral UTC".to_string(),
                ),
            },
            None => (
                timezone_info("UTC"),
                "Auto · no VPN profile yet, neutral UTC".to_string(),
            ),
        }
    };

    let timezone = match settings.timezone_mode.as_str() {
        "system" => None,
        "custom" => Some(settings.custom_timezone.clone()),
        _ => auto_place.map(|p| p.timezone.to_string()),
    };
    let language = match settings.language_mode.as_str() {
        "system" => None,
        "custom" => Some(settings.custom_language.clone()),
        _ => auto_place.map(|p| p.language.to_string()),
    };
    let source = if settings.timezone_mode == "custom" || settings.language_mode == "custom" {
        "Custom".to_string()
    } else if settings.timezone_mode == "system" && settings.language_mode == "system" {
        "System values".to_string()
    } else {
        auto_source
    };

    // Fake coordinates follow the effective timezone's known city; if
    // we do not know coordinates for it, block instead of guessing.
    let (geolocation, latitude, longitude) = match settings.geolocation.as_str() {
        "system" => ("system".to_string(), None, None),
        "fake" => match timezone.as_deref().and_then(timezone_info) {
            Some(place) if place.timezone != "UTC" => (
                "fake".to_string(),
                Some(place.latitude),
                Some(place.longitude),
            ),
            _ => ("block".to_string(), None, None),
        },
        _ => ("block".to_string(), None, None),
    };

    EffectiveIsolation {
        timezone,
        language,
        geolocation,
        latitude,
        longitude,
        block_voice_call: settings.block_voice_call,
        microphone: "prompt".to_string(),
        camera: "prompt".to_string(),
        source,
    }
}

/// Monotonic config generation. The init script embedded in a
/// webview is frozen at creation time; updates arrive later as
/// signed live applies, and the native reassert after every load
/// is authoritative. A config stored in localStorage is NEVER
/// read at boot: page script can read and re-plant any signed
/// envelope it once saw, so accepting a stored envelope with a
/// generation newer than the embedded one let a replayed
/// pre-block config (voice unblocked, geolocation system) win
/// the boot window until reassert healed it. Embedded wins at
/// boot, always; generation only orders live applies.
fn next_generation() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static GEN: AtomicU64 = AtomicU64::new(0);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    // Seed from wall clock so generations stay comparable across
    // app restarts (stored config vs new embedded config), then
    // stay strictly increasing within the process.
    let mut current = GEN.load(Ordering::SeqCst);
    loop {
        let next = if current < now_ms {
            now_ms
        } else {
            current + 1
        };
        match GEN.compare_exchange(current, next, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => return next,
            Err(actual) => current = actual,
        }
    }
}

fn config_json(eff: &EffectiveIsolation) -> String {
    serde_json::json!({
        "gen": next_generation(),
        "timezone": eff.timezone,
        "language": eff.language,
        "geolocation": eff.geolocation,
        "latitude": eff.latitude,
        "longitude": eff.longitude,
        "blockVoiceCall": eff.block_voice_call,
        "microphone": eff.microphone,
        "camera": eff.camera,
    })
    .to_string()
}

/// Per-process key signing isolation configs pushed through
/// localStorage / live eval. The key is embedded only inside the
/// init script's closure, which page script cannot read, so a
/// page-planted config (huge generation, blockVoiceCall/
/// geolocation weakened) fails verification. Stored envelopes
/// are ignored at boot entirely (embedded wins), so replaying
/// a captured signed envelope through localStorage does
/// nothing; replaying one through the live-apply channel is
/// rejected once a newer generation has applied, and the
/// native reassert after load is authoritative either way.
/// Rotating per process also kills replay from a previous run.
/// Native updates stay possible because Rust signs them.
fn config_key() -> &'static [u8; 32] {
    use std::sync::OnceLock;
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    KEY.get_or_init(|| {
        let mut key = [0u8; 32];
        rand::fill(&mut key);
        key
    })
}

fn config_key_hex() -> String {
    config_key().iter().map(|b| format!("{b:02x}")).collect()
}

/// HMAC-SHA256 hex over the config JSON text; the JS twin is
/// sha256_hmac.js (verified against node:crypto in tests).
fn sign_config(config: &str) -> String {
    use sha2::Digest;
    let mut key = [0u8; 64];
    key[..32].copy_from_slice(config_key());
    let inner: Vec<u8> = key.iter().map(|b| b ^ 0x36).collect();
    let outer: Vec<u8> = key.iter().map(|b| b ^ 0x5c).collect();
    let mut inner_hash = sha2::Sha256::new();
    inner_hash.update(&inner);
    inner_hash.update(config.as_bytes());
    let mut outer_hash = sha2::Sha256::new();
    outer_hash.update(&outer);
    outer_hash.update(inner_hash.finalize());
    outer_hash
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Signed envelope pushed by live eval (never read back from
/// localStorage at boot): `{"cfg":"<config json>","sig":"<hmac hex>"}`. The config
/// travels as a string so verification covers the exact bytes
/// Rust signed, with no JS number/key-order re-serialisation.
fn signed_config_json(eff: &EffectiveIsolation) -> String {
    let config = config_json(eff);
    serde_json::json!({ "cfg": config, "sig": sign_config(&config) }).to_string()
}

/// Script evaluated on an already-loaded page to update the isolation
/// config in place. Account webviews are never recreated for this
/// (see AGENTS.md, the 0x8007139F lesson). The envelope is NOT
/// written to localStorage: boot ignores stored envelopes
/// (embedded wins, replay-proof) and the native reassert after
/// every load re-pushes the current config live, so a settings
/// change survives the reload that applies it without leaving a
/// capturable signed envelope in page-readable storage. The live
/// apply channel verifies the signature in the init closure;
/// page script calling it with a forged envelope changes nothing.
pub fn update_script(eff: &EffectiveIsolation) -> String {
    let envelope = signed_config_json(eff);
    let literal = serde_json::to_string(&envelope).unwrap_or_else(|_| "\"{}\"".to_string());
    format!(
        "try{{if(window.__museDeckApplyIsolation)\
         window.__museDeckApplyIsolation({literal});}}catch(e){{}}"
    )
}

/// Update + reload in ONE eval: the live apply lands before the
/// reload, the page boots on its embedded config, and the native
/// reassert after load pushes the current config live again.
/// Session cookies are untouched.
pub fn update_and_reload_script(eff: &EffectiveIsolation) -> String {
    format!(
        "{}try{{location.reload();}}catch(e){{}}",
        update_script(eff)
    )
}

/// Authoritative native push after every page load. Boot always
/// uses the embedded config (stored envelopes are ignored, so a
/// replayed pre-block envelope cannot win the boot window);
/// this reassert then applies the current config live. Every
/// hook reads the live config, so no reload is needed here —
/// and a reload would only boot the embedded config again.
pub fn reassert_script(eff: &EffectiveIsolation) -> String {
    let envelope = signed_config_json(eff);
    let literal = serde_json::to_string(&envelope).unwrap_or_else(|_| "\"{}\"".to_string());
    format!(
        "try{{if(window.__museDeckApplyIsolation)\
         window.__museDeckApplyIsolation({literal});}}catch(e){{}}"
    )
}

/// Initialization script installed on every account/auth webview. Runs
/// before page scripts; hooks read the live config object so an
/// update + reload applies new values without recreating the webview.
pub fn init_script(eff: &EffectiveIsolation) -> String {
    format!(
        r#"(function(){{
  var embedded = {config};
  var configKey = '{key}';
{sha_js}
{voice_js}
  // The live config lives only in this closure. Page script gets a
  // frozen copy through a locked getter and cannot replace it;
  // native updates arrive as signed envelopes (see sign_config in
  // isolation.rs) and are verified here before they apply. Boot
  // ALWAYS uses the embedded config: a stored localStorage
  // envelope is never read, because page script can capture and
  // replay a signed pre-block envelope with a generation newer
  // than the embedded one. Native reasserts the current config
  // live after every load, which is the authoritative channel.
  function verifiedConfig(envelopeText) {{
    try {{
      var envelope = JSON.parse(envelopeText);
      if (!envelope || typeof envelope.cfg !== 'string' ||
          typeof envelope.sig !== 'string') return null;
      if (museDeckHmacSha256Hex(configKey, envelope.cfg) !== envelope.sig) {{
        return null;
      }}
      var parsed = JSON.parse(envelope.cfg);
      return parsed && typeof parsed.gen === 'number' ? parsed : null;
    }} catch (e) {{ return null; }}
  }}
  var cfg = Object.freeze(embedded);
  function conf() {{ return cfg; }}
  try {{
    Object.defineProperty(window, '__museDeckIsolation', {{
      configurable: false,
      enumerable: false,
      get: function () {{ return Object.freeze(Object.assign({{}}, cfg)); }}
    }});
    Object.defineProperty(window, '__museDeckApplyIsolation', {{
      configurable: false,
      enumerable: false,
      writable: false,
      value: function (envelopeText) {{
        var next = verifiedConfig(envelopeText);
        if (!next || next.gen < cfg.gen) return false;
        var wasBlocked = !!cfg.blockVoiceCall;
        cfg = Object.freeze(next);
        if (!wasBlocked && cfg.blockVoiceCall &&
            window.__museDeckCloseVoiceCalls) {{
          window.__museDeckCloseVoiceCalls();
        }}
        return true;
      }}
    }});
  }} catch (e) {{}}

  // --- Keyboard navigation that must work inside the account page.
  // WebView2 accelerator keys are not guaranteed for child webviews,
  // and the shell never sees keys typed into the account page, so
  // reload/back/forward are handled here as well as in the toolbar.
  try {{
    if (window.top === window.self)
    window.addEventListener('keydown', function (event) {{
      // Synthetic keydowns from page script must not reload,
      // navigate, or switch accounts.
      if (!event.isTrusted) return;
      var mod = event.ctrlKey || event.metaKey;
      if ((mod && (event.key === 'r' || event.key === 'R')) || event.key === 'F5') {{
        event.preventDefault();
        location.reload();
      }} else if (event.altKey && event.key === 'ArrowLeft') {{
        event.preventDefault();
        history.back();
      }} else if (event.altKey && event.key === 'ArrowRight') {{
        event.preventDefault();
        history.forward();
      }} else if (mod && /^[1-9]$/.test(event.key)) {{
        // Account switching: the shell never sees keys typed into
        // the account page and the page has no IPC, so signal via a
        // special path the Rust navigation handler intercepts,
        // denies, and turns into a switch. Nothing is ever loaded.
        event.preventDefault();
        location.assign('/__muse-deck-switch/' + event.key);
      }} else if (event.ctrlKey && event.key === 'Tab') {{
        event.preventDefault();
        location.assign('/__muse-deck-switch/' + (event.shiftKey ? 'prev' : 'next'));
      }}
    }}, true);
  }} catch (e) {{}}

  // --- Timezone / locale (Intl + Date).
  try {{
    var OrigDTF = Intl.DateTimeFormat;
    var explicit = new WeakMap();
    var explicitLocale = new WeakMap();
    // An empty locale list chooses nothing (native falls back to
    // the system locale), so it counts as no explicit locale.
    function hasLocale(locales) {{
      return locales !== undefined && locales !== null &&
        !(Array.isArray(locales) && locales.length === 0);
    }}
    function DTF(locales, options) {{
      var c = conf();
      var opts = options ? Object.assign({{}}, options) : {{}};
      var hadTz = !!opts.timeZone;
      if (c.timezone && !hadTz) opts.timeZone = c.timezone;
      var hadLocale = hasLocale(locales);
      var loc = locales;
      if (c.language && !hadLocale) loc = c.language;
      var instance = new OrigDTF(loc, opts);
      explicit.set(instance, hadTz);
      explicitLocale.set(instance, hadLocale);
      // Returning a native instance as-is left
      // `instance instanceof Intl.DateTimeFormat` false.
      // Re-prototype onto the wrapper (or the subclass being
      // constructed); internal slots survive, and the wrapper
      // prototype chains to the native one for the methods.
      var proto = new.target && new.target.prototype;
      try {{
        Object.setPrototypeOf(instance,
          proto && typeof proto === 'object' ? proto : DTF.prototype);
      }} catch (e) {{}}
      return instance;
    }}
    DTF.prototype = Object.create(OrigDTF.prototype, {{ constructor: {{ value: DTF }} }});
    DTF.supportedLocalesOf = OrigDTF.supportedLocalesOf.bind(OrigDTF);
    var origResolved = OrigDTF.prototype.resolvedOptions;
    OrigDTF.prototype.resolvedOptions = function () {{
      var result = origResolved.call(this);
      var c = conf();
      if (c.timezone && !explicit.get(this)) result.timeZone = c.timezone;
      // An explicitly requested locale is the page's choice,
      // not a leak: report it as resolved, extensions included.
      if (c.language && !explicitLocale.get(this)) result.locale = c.language;
      return result;
    }};
    Intl.DateTimeFormat = DTF;

    // Every other Intl constructor + locale-default methods:
    // NumberFormat/Collator/etc resolvedOptions().locale and
    // Number.toLocaleString() leaked the system locale next to
    // the spoofed navigator.language.
    ['NumberFormat', 'Collator', 'PluralRules',
     'RelativeTimeFormat', 'ListFormat', 'DisplayNames',
     'Segmenter'].forEach(function (name) {{
      var Orig = Intl[name];
      if (!Orig) return;
      var explicitLoc = new WeakMap();
      function Wrapped(locales, options) {{
        var c = conf();
        var hadLocale = hasLocale(locales);
        var loc = !hadLocale && c.language ? c.language : locales;
        var instance = new Orig(loc, options);
        explicitLoc.set(instance, hadLocale);
        var proto = new.target && new.target.prototype;
        try {{
          Object.setPrototypeOf(instance,
            proto && typeof proto === 'object' ? proto : Wrapped.prototype);
        }} catch (e) {{}}
        return instance;
      }}
      Wrapped.prototype = Object.create(Orig.prototype, {{
        constructor: {{ value: Wrapped }}
      }});
      if (Orig.supportedLocalesOf) {{
        Wrapped.supportedLocalesOf =
          Orig.supportedLocalesOf.bind(Orig);
      }}
      var origRes = Orig.prototype.resolvedOptions;
      if (origRes) {{
        Orig.prototype.resolvedOptions = function () {{
          var result = origRes.call(this);
          var c = conf();
          if (c.language && !explicitLoc.get(this) &&
              result && 'locale' in result) {{
            result.locale = c.language;
          }}
          return result;
        }};
      }}
      Intl[name] = Wrapped;
    }});
    var origNumLocale = Number.prototype.toLocaleString;
    Number.prototype.toLocaleString = function (locales, options) {{
      var c = conf();
      var loc = (locales === undefined || locales === null) &&
        c.language ? c.language : locales;
      return origNumLocale.call(this, loc, options);
    }};
    if (typeof BigInt !== 'undefined' &&
        BigInt.prototype.toLocaleString) {{
      var origBigLocale = BigInt.prototype.toLocaleString;
      BigInt.prototype.toLocaleString = function (locales, options) {{
        var c = conf();
        var loc = (locales === undefined || locales === null) &&
          c.language ? c.language : locales;
        return origBigLocale.call(this, loc, options);
      }};
    }}
    var origLocaleCompare = String.prototype.localeCompare;
    String.prototype.localeCompare = function (that, locales, options) {{
      var c = conf();
      var loc = (locales === undefined || locales === null) &&
        c.language ? c.language : locales;
      return origLocaleCompare.call(this, that, loc, options);
    }};

    var partsFmt = {{}};
    function zonedParts(date, tz) {{
      var fmt = partsFmt[tz];
      if (!fmt) {{
        fmt = new OrigDTF('en-US', {{
          timeZone: tz, hourCycle: 'h23', weekday: 'short',
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit'
        }});
        partsFmt[tz] = fmt;
      }}
      var out = {{}};
      var parts = fmt.formatToParts(date);
      for (var i = 0; i < parts.length; i++) out[parts[i].type] = parts[i].value;
      return out;
    }}
    function offsetMinutes(date, tz) {{
      var p = zonedParts(date, tz);
      var asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
      return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
    }}
    var D = Date.prototype;
    var origGetTimezoneOffset = D.getTimezoneOffset;
    D.getTimezoneOffset = function () {{
      var c = conf();
      if (!c.timezone || isNaN(this.getTime())) return origGetTimezoneOffset.call(this);
      return -offsetMinutes(this, c.timezone);
    }};
    var getters = {{
      getFullYear: function (p) {{ return +p.year; }},
      getMonth: function (p) {{ return +p.month - 1; }},
      getDate: function (p) {{ return +p.day; }},
      getDay: function (p) {{ return ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(p.weekday); }},
      getHours: function (p) {{ return +p.hour % 24; }},
      getMinutes: function (p) {{ return +p.minute; }},
      getSeconds: function (p) {{ return +p.second; }}
    }};
    Object.keys(getters).forEach(function (name) {{
      var orig = D[name];
      D[name] = function () {{
        var c = conf();
        if (!c.timezone || isNaN(this.getTime())) return orig.call(this);
        return getters[name](zonedParts(this, c.timezone));
      }};
    }});
    ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].forEach(function (name) {{
      var orig = D[name];
      D[name] = function (locales, options) {{
        var c = conf();
        var opts = options ? Object.assign({{}}, options) : {{}};
        if (c.timezone && !opts.timeZone) opts.timeZone = c.timezone;
        var loc = (locales === undefined || locales === null) && c.language ? c.language : locales;
        return orig.call(this, loc, opts);
      }};
    }});
    // toDateString/toTimeString/getYear read the system timezone
    // internally; leaving them native leaks the real offset next to
    // the spoofed getters above.

    // Local construction/parsing/setters read the system zone:
    // new Date(2026,0,1).getTime() and Date.parse(naive)
    // revealed the real offset next to spoofed getters.
    // Interpret local fields in the presented zone instead.
    function zonedToUtc(year, month, day, hour, minute, second, ms, tz) {{
      var guess = Date.UTC(year, month, day, hour, minute, second, ms);
      var off = offsetMinutes(new OrigDate(guess), tz);
      var utc = guess - off * 60000;
      var off2 = offsetMinutes(new OrigDate(utc), tz);
      if (off2 !== off) utc = guess - off2 * 60000;
      return utc;
    }}
    var OrigDate = Date;
    // Naive date strings (no zone designator) are parsed by
    // the native parser in the SYSTEM zone, so
    // new Date('Jan 15, 2026 12:00') and Date.parse of the
    // common naive formats revealed the real offset next to
    // the spoofed getters. Interpret the common naive
    // formats in the presented zone instead. Strings with an
    // explicit zone (Z, +07:00, GMT, PST, ...) and strict ISO
    // date-only forms (UTC by spec) return null here and keep
    // native parsing; a matched-but-invalid naive string
    // returns NaN, like native.
    var MONTH_NAMES = {{
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10,
      dec: 11, january: 0, february: 1, march: 2, april: 3,
      june: 5, july: 6, august: 7, september: 8, october: 9,
      november: 10, december: 11
    }};
    var NAIVE_TIME = '(?:(?:[T ]|\\s*,\\s*)(\\d{{1,2}}):(\\d{{1,2}})' +
      '(?::(\\d{{1,2}})(?:\\.(\\d+))?)?\\s*([AaPp][Mm])?)?';
    function expandYear(text) {{
      var year = +text;
      if (text.length === 2) year += year <= 49 ? 2000 : 1900;
      return year;
    }}
    function naiveFields(year, month, day, m, at, tz) {{
      var hour = +(m[at] || 0);
      var minute = +(m[at + 1] || 0);
      var second = +(m[at + 2] || 0);
      var frac = m[at + 3] || '';
      var ms = frac ? +((frac + '000').slice(0, 3)) : 0;
      var ampm = m[at + 4] ? m[at + 4].toLowerCase() : null;
      if (month < 0 || month > 11 || day < 1 || day > 31 ||
          minute > 59 || second > 59) return NaN;
      if (ampm) {{
        if (hour > 12) return NaN;
        if (ampm === 'pm' && hour < 12) hour += 12;
        if (ampm === 'am' && hour === 12) hour = 0;
      }} else if (hour > 24 ||
          (hour === 24 && (minute || second || ms))) {{
        return NaN;
      }}
      return zonedToUtc(year, month, day, hour, minute, second, ms, tz);
    }}
    function naiveParse(text, tz) {{
      var s = text.trim();
      // Trailing parenthetical zone name without an offset,
      // e.g. 'Thu Jan 15 2026 12:00:00 (Eastern Time)': the
      // native parser treats it as local time.
      var paren = /\(([^()]*)\)\s*$/.exec(s);
      if (paren && !/(GMT|UTC|[+-]\d)/i.test(paren[1])) {{
        s = s.slice(0, paren.index).trim();
      }}
      // Optional weekday prefix; native ignores a mismatch.
      s = s.replace(/^(?:Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b[,.]?\s+/i, '');
      var m;
      // Year first: 2026-01-15[T ]12:00, 2026/01/15, 2026.1.5
      m = new RegExp('^(\\d{{4}})([-/.])(\\d{{1,2}})\\2(\\d{{1,2}})' +
        NAIVE_TIME + '$').exec(s);
      if (m) {{
        // Strict ISO date-only is UTC by spec, not local.
        if (m[5] === undefined && m[2] === '-' &&
            m[3].length === 2 && m[4].length === 2) return null;
        return naiveFields(+m[1], +m[3] - 1, +m[4], m, 5, tz);
      }}
      // Month first: 01/15/2026, 1-5-26 1:02 PM
      m = new RegExp('^(\\d{{1,2}})([/.-])(\\d{{1,2}})\\2(\\d{{2}}|\\d{{4}})' +
        NAIVE_TIME + '$').exec(s);
      if (m) {{
        return naiveFields(expandYear(m[4]), +m[1] - 1, +m[3], m, 5, tz);
      }}
      // Month names: Jan 15, 2026 / 15 Jan 2026 / 2026 Jan 15
      m = new RegExp('^([A-Za-z]+)\\.?[\\s-]+(\\d{{1,2}})' +
        '(?:st|nd|rd|th)?,?[\\s-]+(\\d{{2}}|\\d{{4}})' +
        NAIVE_TIME + '$', 'i').exec(s);
      if (m && MONTH_NAMES[m[1].toLowerCase()] !== undefined) {{
        return naiveFields(expandYear(m[3]),
          MONTH_NAMES[m[1].toLowerCase()], +m[2], m, 4, tz);
      }}
      m = new RegExp('^(\\d{{1,2}})(?:st|nd|rd|th)?[\\s-]+' +
        '([A-Za-z]+)\\.?[\\s,-]+(\\d{{2}}|\\d{{4}})' +
        NAIVE_TIME + '$', 'i').exec(s);
      if (m && MONTH_NAMES[m[2].toLowerCase()] !== undefined) {{
        return naiveFields(expandYear(m[3]),
          MONTH_NAMES[m[2].toLowerCase()], +m[1], m, 4, tz);
      }}
      m = new RegExp('^(\\d{{4}})[\\s-]+([A-Za-z]+)\\.?[\\s-]+' +
        '(\\d{{1,2}})(?:st|nd|rd|th)?' + NAIVE_TIME + '$', 'i').exec(s);
      if (m && MONTH_NAMES[m[2].toLowerCase()] !== undefined) {{
        return naiveFields(+m[1],
          MONTH_NAMES[m[2].toLowerCase()], +m[3], m, 4, tz);
      }}
      return null;
    }}
    function primitiveValue(value) {{
      var toPrim = value[Symbol.toPrimitive];
      if (typeof toPrim === 'function') {{
        return toPrim.call(value, 'number');
      }}
      if (toPrim !== undefined) {{
        throw new TypeError('Cannot convert object to primitive value');
      }}
      var valueOf = value.valueOf;
      if (typeof valueOf === 'function') {{
        var v = valueOf.call(value);
        if (v === null ||
            (typeof v !== 'object' && typeof v !== 'function')) return v;
      }}
      var toString = value.toString;
      if (typeof toString === 'function') {{
        var str = toString.call(value);
        if (str === null ||
            (typeof str !== 'object' && typeof str !== 'function')) return str;
      }}
      throw new TypeError('Cannot convert object to primitive value');
    }}
    function DeckDate() {{
      var c = conf();
      if (!new.target) return new DeckDate().toString();
      var target = new.target;
      function finish(date) {{
        var proto = target && target.prototype;
        if (proto && typeof proto === 'object' &&
            proto !== OrigDate.prototype) {{
          try {{ Object.setPrototypeOf(date, proto); }} catch (e) {{}}
        }}
        return date;
      }}
      if (c.timezone && arguments.length >= 2) {{
        var a = arguments;
        var year = +a[0];
        if (year >= 0 && year <= 99) year += 1900;
        return finish(new OrigDate(zonedToUtc(
          year, +a[1], a.length > 2 ? +a[2] : 1,
          a.length > 3 ? +a[3] : 0, a.length > 4 ? +a[4] : 0,
          a.length > 5 ? +a[5] : 0, a.length > 6 ? +a[6] : 0,
          c.timezone)));
      }}
      if (c.timezone && arguments.length === 1) {{
        var value = arguments[0];
        if (typeof value === 'string') {{
          var parsed = naiveParse(value, c.timezone);
          if (parsed !== null) return finish(new OrigDate(parsed));
        }} else if (value &&
            (typeof value === 'object' ||
             typeof value === 'function') &&
            !(value instanceof OrigDate)) {{
          // The native constructor ToPrimitives the value and
          // parses a string result as a date string, so an
          // object wrapping a naive string must not fall
          // through to the system-zone native parse. The
          // primitive is read once and used for both paths.
          var prim = primitiveValue(value);
          if (typeof prim === 'string') {{
            var p2 = naiveParse(prim, c.timezone);
            return finish(new OrigDate(
              p2 !== null ? p2 : origParse.call(OrigDate, prim)));
          }}
          return Reflect.construct(OrigDate, [prim], target);
        }}
      }}
      return Reflect.construct(OrigDate, arguments, target);
    }}
    DeckDate.prototype = OrigDate.prototype;
    DeckDate.now = OrigDate.now;
    DeckDate.UTC = OrigDate.UTC;
    var origParse = OrigDate.parse;
    DeckDate.parse = function (text) {{
      var c = conf();
      if (c.timezone) {{
        if (typeof text === 'symbol') {{
          throw new TypeError(
            'Cannot convert a Symbol value to a string');
        }}
        // Coerce once: re-coercing the original in the native
        // fallback would let a flipping toString smuggle a
        // naive string past the check into the system zone.
        var coerced = String(text);
        var parsed = naiveParse(coerced, c.timezone);
        if (parsed !== null) return parsed;
        return origParse.call(OrigDate, coerced);
      }}
      return origParse.call(OrigDate, text);
    }};
    window.Date = DeckDate;
    var setters = {{
      setFullYear: 'year', setMonth: 'month', setDate: 'day',
      setHours: 'hour', setMinutes: 'minute',
      setSeconds: 'second', setMilliseconds: 'ms'
    }};
    Object.keys(setters).forEach(function (name) {{
      var orig = D[name];
      D[name] = function () {{
        var c = conf();
        if (!c.timezone || isNaN(this.getTime())) {{
          return orig.apply(this, arguments);
        }}
        var p = zonedParts(this, c.timezone);
        var f = {{
          year: +p.year, month: +p.month - 1, day: +p.day,
          hour: +p.hour % 24, minute: +p.minute,
          second: +p.second, ms: this.getMilliseconds()
        }};
        var order = ['year', 'month', 'day', 'hour', 'minute',
          'second', 'ms'];
        var start = order.indexOf(setters[name]);
        for (var i = 0; i < arguments.length && start + i < 7; i++) {{
          f[order[start + i]] = +arguments[i];
        }}
        if (name === 'setFullYear' && f.year >= 0 && f.year <= 99) {{
          f.year += 1900;
        }}
        var utc = zonedToUtc(f.year, f.month, f.day, f.hour,
          f.minute, f.second, f.ms, c.timezone);
        this.setTime(utc);
        return utc;
      }};
    }});
    var origToDateString = D.toDateString;
    D.toDateString = function () {{
      var c = conf();
      if (!c.timezone || isNaN(this.getTime())) return origToDateString.call(this);
      var p = zonedParts(this, c.timezone);
      var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      return p.weekday + ' ' + months[+p.month - 1] + ' ' + p.day + ' ' + p.year;
    }};
    var origToTimeString = D.toTimeString;
    D.toTimeString = function () {{
      var c = conf();
      if (!c.timezone || isNaN(this.getTime())) return origToTimeString.call(this);
      var p = zonedParts(this, c.timezone);
      var off = offsetMinutes(this, c.timezone);
      var sign = off >= 0 ? '+' : '-';
      var abs = Math.abs(off);
      var gmt = 'GMT' + sign + String(Math.floor(abs / 60)).padStart(2, '0') + String(abs % 60).padStart(2, '0');
      return String(+p.hour % 24).padStart(2, '0') + ':' + p.minute + ':' + p.second +
        ' ' + gmt + ' (' + c.timezone.replace(/_/g, ' ') + ')';
    }};
    var origGetYear = D.getYear;
    if (origGetYear) {{
      D.getYear = function () {{
        var c = conf();
        if (!c.timezone || isNaN(this.getTime())) return origGetYear.call(this);
        return +zonedParts(this, c.timezone).year - 1900;
      }};
    }}
    var origToString = D.toString;
    D.toString = function () {{
      var c = conf();
      if (!c.timezone || isNaN(this.getTime())) return origToString.call(this);
      var p = zonedParts(this, c.timezone);
      var off = offsetMinutes(this, c.timezone);
      var sign = off >= 0 ? '+' : '-';
      var abs = Math.abs(off);
      var gmt = 'GMT' + sign + String(Math.floor(abs / 60)).padStart(2, '0') + String(abs % 60).padStart(2, '0');
      var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      return p.weekday + ' ' + months[+p.month - 1] + ' ' + p.day + ' ' + p.year + ' ' +
        String(+p.hour % 24).padStart(2, '0') + ':' + p.minute + ':' + p.second + ' ' + gmt +
        ' (' + c.timezone.replace(/_/g, ' ') + ')';
    }};
  }} catch (e) {{}}

  // --- Language.
  try {{
    var origLanguage = Object.getOwnPropertyDescriptor(Navigator.prototype, 'language');
    Object.defineProperty(Navigator.prototype, 'language', {{
      configurable: false,
      get: function () {{
        var c = conf();
        return c.language || (origLanguage && origLanguage.get ? origLanguage.get.call(this) : 'en-US');
      }}
    }});
    Object.defineProperty(Navigator.prototype, 'languages', {{
      configurable: false,
      get: function () {{
        var c = conf();
        if (!c.language) return [navigator.language];
        var base = c.language.split('-')[0];
        return base === c.language ? [c.language] : [c.language, base];
      }}
    }});
  }} catch (e) {{}}

  // --- Geolocation: never the real position unless the user picked
  // System. Block is the default; Fake reports the VPN city's
  // coordinates. Native permission requests are also denied in Rust.
  try {{
    function geoError() {{
      return {{ code: 1, message: 'User denied Geolocation',
        PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }};
    }}
    function fakePosition(c) {{
      return {{
        coords: {{
          latitude: c.latitude, longitude: c.longitude, accuracy: 1000,
          altitude: null, altitudeAccuracy: null, heading: null, speed: null
        }},
        timestamp: Date.now()
      }};
    }}
    var origGeo = navigator.geolocation;
    var geo = {{
      getCurrentPosition: function (success, error) {{
        var c = conf();
        if (c.geolocation === 'system' && origGeo) return origGeo.getCurrentPosition(success, error);
        if (c.geolocation === 'fake' && typeof c.latitude === 'number') {{
          setTimeout(function () {{ success(fakePosition(c)); }}, 0);
          return;
        }}
        if (error) setTimeout(function () {{ error(geoError()); }}, 0);
      }},
      watchPosition: function (success, error) {{
        var c = conf();
        if (c.geolocation === 'system' && origGeo) return origGeo.watchPosition(success, error);
        if (c.geolocation === 'fake' && typeof c.latitude === 'number') {{
          setTimeout(function () {{ success(fakePosition(c)); }}, 0);
          return 0;
        }}
        if (error) setTimeout(function () {{ error(geoError()); }}, 0);
        return 0;
      }},
      clearWatch: function (id) {{ if (origGeo) origGeo.clearWatch(id); }}
    }};
    Object.defineProperty(Navigator.prototype, 'geolocation', {{
      configurable: false, get: function () {{ return geo; }}
    }});
  }} catch (e) {{}}

  // --- Permissions + media devices. Microphone/camera follow the
  // per-account decision the user made in the app prompt ("granted" /
  // "denied" / "prompt" in the config); the native permission handler
  // is the enforcement point and denies unknown requests while the
  // shell asks. The getUserMedia gate itself lives in the voice
  // lane below (stored Block rejects; AEC constraints merge).
  try {{
    function permissionStatus(state) {{
      return Promise.resolve({{
        state: state, onchange: null,
        addEventListener: function () {{}}, removeEventListener: function () {{}},
        dispatchEvent: function () {{ return false; }}
      }});
    }}
    if (navigator.permissions && navigator.permissions.query) {{
      var origQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = function (descriptor) {{
        var name = descriptor && descriptor.name;
        var c = conf();
        if (name === 'geolocation' && c.geolocation !== 'system') {{
          return permissionStatus(c.geolocation === 'fake' ? 'granted' : 'denied');
        }}
        if (name === 'microphone' || name === 'camera') {{
          return permissionStatus(c[name] || 'prompt');
        }}
        if (name === 'notifications') return permissionStatus('denied');
        return origQuery(descriptor);
      }};
    }}
  }} catch (e) {{}}

  // --- Camera release (desktop): the voice lane tracks only
  // audio tracks, so a camera stream survived leaving the
  // account (light on, capturing in a background account).
  // Wrap getUserMedia *before* the voice lane installs its own
  // wrapper (it captures this one as its original), track video
  // tracks, and stop them all on __museDeckReleaseCamera. The
  // generation bump also kills a camera request still pending
  // at switch time when it resolves afterwards. Mirrored in
  // Android Isolation.kt (same lane, before its voice lane).
  try {{
    var liveVideoTracks = new Set();
    var cameraGeneration = 0;
    function stopVideoTracks(tracks) {{
      tracks.forEach(function (track) {{
        liveVideoTracks.delete(track);
        try {{ track.stop(); }} catch (e) {{}}
      }});
    }}
    // A pending request rejected here never reaches the
    // voice lane, so stopping only video would leak a live
    // microphone from an audio+video stream. The rejecting
    // lane stops every track of the stream.
    function stopAllTracks(stream) {{
      var tracks = [];
      try {{ tracks = stream.getTracks(); }} catch (e) {{}}
      if (!tracks || !tracks.length) {{
        tracks = [];
        try {{ tracks = tracks.concat(stream.getAudioTracks()); }} catch (e) {{}}
        try {{ tracks = tracks.concat(stream.getVideoTracks()); }} catch (e) {{}}
      }}
      stopVideoTracks(tracks);
    }}
    function trackVideoStream(stream, generation) {{
      var tracks = [];
      try {{ tracks = stream.getVideoTracks(); }} catch (e) {{}}
      if (generation !== cameraGeneration) {{
        stopAllTracks(stream);
        var denied;
        try {{
          denied = new DOMException('Permission denied', 'NotAllowedError');
        }} catch (e) {{
          denied = new Error('Permission denied');
          denied.name = 'NotAllowedError';
        }}
        throw denied;
      }}
      tracks.forEach(function (track) {{
        liveVideoTracks.add(track);
        if (track.addEventListener) {{
          track.addEventListener('ended', function () {{
            liveVideoTracks.delete(track);
          }});
        }}
      }});
      return stream;
    }}
    try {{
      Object.defineProperty(window, '__museDeckReleaseCamera', {{
        value: function () {{
          cameraGeneration++;
          stopVideoTracks(Array.from(liveVideoTracks));
        }},
        writable: false, configurable: false
      }});
    }} catch (e) {{}}
    var camMediaDevices = navigator.mediaDevices;
    var camProto = window.MediaDevices && window.MediaDevices.prototype;
    var origCamGUM = (camProto && camProto.getUserMedia) ||
      (camMediaDevices && camMediaDevices.getUserMedia);
    if (typeof origCamGUM === 'function') {{
      var camWrapper = function (constraints) {{
        var generation = cameraGeneration;
        return origCamGUM.call(
          this && this.getUserMedia ? this : camMediaDevices,
          constraints).then(function (stream) {{
          return trackVideoStream(stream, generation);
        }});
      }};
      if (camProto) {{
        try {{ camProto.getUserMedia = camWrapper; }} catch (e) {{}}
      }}
      if (camMediaDevices) {{
        try {{ camMediaDevices.getUserMedia = camWrapper; }} catch (e) {{}}
      }}
    }}
    // Legacy callback form carries video the same way.
    var camNavigatorProto = window.Navigator && window.Navigator.prototype;
    ['getUserMedia', 'webkitGetUserMedia'].forEach(function (name) {{
      var legacy = (camNavigatorProto && camNavigatorProto[name]) ||
        navigator[name];
      if (typeof legacy !== 'function') return;
      var legacyCamWrapper = function (constraints, success, error) {{
        var generation = cameraGeneration;
        return legacy.call(navigator, constraints, function (stream) {{
          try {{
            trackVideoStream(stream, generation);
          }} catch (e) {{
            if (typeof error === 'function') error(e);
            return;
          }}
          if (typeof success === 'function') success(stream);
        }}, error);
      }};
      if (camNavigatorProto && camNavigatorProto[name]) {{
        try {{ camNavigatorProto[name] = legacyCamWrapper; }} catch (e) {{}}
      }}
      if (navigator[name]) {{
        try {{ navigator[name] = legacyCamWrapper; }} catch (e) {{}}
      }}
    }});
  }} catch (e) {{}}

  // --- Voice call: ICE-TCP only (voice_tcp.js). UDP candidates,
  // STUN, and UDP TURN are stripped so media cannot leak around
  // the route over UDP; direct ICE-TCP active->passive carries
  // the call, TURN-TCP stays available when the page offers it,
  // and no relay policy is forced. blockVoiceCall (the user's
  // full-block opt-out, or a route that is not proven / locked)
  // makes the constructor throw. Windows also disables
  // non-proxied UDP at the browser-args level; this covers
  // macOS/Linux and is defense in depth everywhere. The GUM gate
  // keeps the stored mic/camera Block decision: granted or
  // not-yet-decided requests let the native handler decide
  // (unknown requests are denied there while the app prompts, so
  // the first click may fail and succeed after the user allows).
  try {{
    installVoiceTcp(
      function () {{ return !!conf().blockVoiceCall; }},
      function (constraints) {{
        var c = conf();
        var wantsAudio = !!(constraints && constraints.audio);
        var wantsVideo = !!(constraints && constraints.video);
        return (wantsAudio && c.microphone === 'denied') ||
          (wantsVideo && c.camera === 'denied');
      }}
    );
  }} catch (e) {{}}

  // --- Proxy-bypass transports: WebTransport opens a direct
  // QUIC/UDP connection that WKWebView does not send through the
  // data store's proxyConfigurations (and WebKitGTK's proxy is
  // TCP-only), so the destination would see the real IP even with
  // the VPN connected. muse.ai does not need it; block it
  // unconditionally, unlike WebRTC there is no user opt-in that
  // could make it routed. DNS-prefetch hints likewise resolve
  // through the system resolver around the proxy on macOS, so
  // strip those link hints as they appear (preconnect is kept:
  // it connects through the proxy like any other request).
  try {{
    function BlockedWebTransport() {{
      throw new DOMException('WebTransport is blocked by Muse Deck privacy isolation', 'NotAllowedError');
    }}
    if (window.WebTransport) window.WebTransport = BlockedWebTransport;
  }} catch (e) {{}}
  try {{
    var stripDnsPrefetch = function (root) {{
      if (!root || !root.querySelectorAll) return;
      var links = root.querySelectorAll('link[rel~="dns-prefetch"]');
      for (var i = 0; i < links.length; i++) links[i].remove();
    }};
    stripDnsPrefetch(document);
    new MutationObserver(function (mutations) {{
      for (var i = 0; i < mutations.length; i++) {{
        var added = mutations[i].addedNodes;
        for (var j = 0; j < added.length; j++) {{
          var node = added[j];
          if (node.tagName === 'LINK' && node.relList &&
              node.relList.contains('dns-prefetch')) node.remove();
          else stripDnsPrefetch(node);
        }}
      }}
    }}).observe(document.documentElement, {{ childList: true, subtree: true }});
  }} catch (e) {{}}
}})();"#,
        config = config_json(eff),
        key = config_key_hex(),
        sha_js = include_str!("sha256_hmac.js"),
        voice_js = include_str!("voice_tcp.js"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(name: &str, host: &str) -> VpnProfileMeta {
        VpnProfileMeta {
            id: "p1".into(),
            name: name.into(),
            provider: "windscribe".into(),
            endpoint_host: host.into(),
            endpoint_port: 443,
            config_hash: None,
        }
    }

    #[test]
    fn detects_singapore_from_name_and_endpoint() {
        assert_eq!(
            detect_place(&profile("SG - Laksa", "sin-17.example.invalid"))
                .unwrap()
                .timezone,
            "Asia/Singapore"
        );
        assert_eq!(
            detect_place(&profile("My profile", "sg.example.invalid"))
                .unwrap()
                .timezone,
            "Asia/Singapore"
        );
        // Word boundaries: "single" must not match "sin"/"sg".
        assert!(detect_place(&profile("Single malt", "example.invalid")).is_none());
    }

    #[test]
    fn detect_place_prefers_earliest_mention_and_ignores_prose_codes() {
        // Earliest mention is the exit; PLACES order must not let
        // Singapore win over a name that leads with Amsterdam.
        assert_eq!(
            detect_place(&profile("Amsterdam via Singapore", "185.159.157.131"))
                .unwrap()
                .timezone,
            "Europe/Amsterdam"
        );
        // Ambiguous English words in prose are not country codes.
        assert_eq!(
            detect_place(&profile("My VPN - Amsterdam", "185.159.157.131"))
                .unwrap()
                .timezone,
            "Europe/Amsterdam"
        );
        assert_eq!(
            detect_place(&profile("Log in - NL", "185.159.157.131"))
                .unwrap()
                .timezone,
            "Europe/Amsterdam"
        );
        // Uppercase codes still count.
        assert_eq!(
            detect_place(&profile("NO-FREE#3", "185.159.157.131"))
                .unwrap()
                .timezone,
            "Europe/Oslo"
        );
        // Structured endpoint host beats a misleading name.
        assert_eq!(
            detect_place(&profile("Singapore", "nl-ams.example.invalid"))
                .unwrap()
                .timezone,
            "Europe/Amsterdam"
        );
    }

    #[test]
    fn detects_proton_free_countries() {
        // Proton Free server names look like "NL-FREE#123" /
        // "JP-FREE#45"; endpoints may be bare IPs, so the profile
        // name the user keeps matters. All ten free countries
        // (verified 2026-12-18) must resolve.
        for (name, tz) in [
            ("NL-FREE#123", "Europe/Amsterdam"),
            ("JP-FREE#45", "Asia/Tokyo"),
            ("RO-FREE#7", "Europe/Bucharest"),
            ("PL-FREE#9", "Europe/Warsaw"),
            ("NO-FREE#3", "Europe/Oslo"),
            ("CH-FREE#5", "Europe/Zurich"),
            ("SG-FREE#11", "Asia/Singapore"),
            ("MX-FREE#2", "America/Mexico_City"),
            ("CA-FREE#8", "America/Toronto"),
            ("US-FREE#21", "America/New_York"),
        ] {
            assert_eq!(
                detect_place(&profile(name, "185.159.157.131"))
                    .unwrap()
                    .timezone,
                tz,
                "{name}"
            );
        }
    }

    #[test]
    fn auto_follows_vpn_profile_and_falls_back_to_utc() {
        let settings = IsolationSettings::default();
        let sg = profile("SG - Laksa", "sin-17.example.invalid");
        let eff = effective(&settings, &RoutePref::Vpn, Some(&sg));
        assert_eq!(eff.timezone.as_deref(), Some("Asia/Singapore"));
        assert_eq!(eff.language.as_deref(), Some("en-SG"));
        assert_eq!(eff.geolocation, "block");

        let unknown = profile("Mystery", "example.invalid");
        let eff = effective(&settings, &RoutePref::Vpn, Some(&unknown));
        assert_eq!(eff.timezone.as_deref(), Some("UTC"));

        // Direct (VPN off) + Auto still follows the selected profile:
        // timezone and language stay a consistent pair instead of
        // leaking the system timezone next to a profile language
        // (owner's v0.3.0 leak-test screenshot: Asia/Jakarta + en-SG).
        let eff = effective(&settings, &RoutePref::Direct, Some(&sg));
        assert_eq!(eff.timezone.as_deref(), Some("Asia/Singapore"));
        assert_eq!(eff.language.as_deref(), Some("en-SG"));

        // Switching the selected profile switches the pair, VPN off too.
        let tokyo = profile("JP - Tokyo", "nrt.example.invalid");
        let eff = effective(&settings, &RoutePref::Direct, Some(&tokyo));
        assert_eq!(eff.timezone.as_deref(), Some("Asia/Tokyo"));
        assert_eq!(eff.language.as_deref(), Some("ja-JP"));

        // No profile at all: Auto still never presents the real
        // system pair — neutral UTC + en-US until a profile is picked.
        let eff = effective(&settings, &RoutePref::Direct, None);
        assert_eq!(eff.timezone.as_deref(), Some("UTC"));
        assert_eq!(eff.language.as_deref(), Some("en-US"));
        assert!(eff.source.contains("no VPN profile"));
        assert_eq!(eff.geolocation, "block");
        assert!(!eff.block_voice_call);

        // A selected profile with an unknown location never leaks the
        // system pair, even on Direct.
        let eff = effective(&settings, &RoutePref::Direct, Some(&unknown));
        assert_eq!(eff.timezone.as_deref(), Some("UTC"));
        assert_eq!(eff.language.as_deref(), Some("en-US"));

        // Manual route exits elsewhere: Auto must not present
        // the WireGuard profile's country next to that exit.
        let manual = RoutePref::Manual {
            proxy_type: "socks5".into(),
            host: "proxy.example.invalid".into(),
            port: 1080,
            username: String::new(),
        };
        let eff = effective(&settings, &manual, Some(&sg));
        assert_eq!(eff.timezone.as_deref(), Some("UTC"));
        assert_eq!(eff.language.as_deref(), Some("en-US"));
        assert!(eff.source.contains("manual route"));
    }

    #[test]
    fn custom_and_system_modes_and_fake_geo() {
        let mut settings = IsolationSettings {
            timezone_mode: "custom".into(),
            custom_timezone: "Australia/Sydney".into(),
            language_mode: "custom".into(),
            custom_language: "en-AU".into(),
            geolocation: "fake".into(),
            ..IsolationSettings::default()
        };
        let eff = effective(&settings, &RoutePref::Direct, None);
        assert_eq!(eff.timezone.as_deref(), Some("Australia/Sydney"));
        assert_eq!(eff.geolocation, "fake");
        assert!(eff.latitude.unwrap() < -33.0);

        settings.timezone_mode = "system".into();
        settings.language_mode = "system".into();
        let eff = effective(&settings, &RoutePref::Vpn, None);
        assert_eq!(eff.timezone, None);
        // Fake geo with a system timezone has no known city: block.
        assert_eq!(eff.geolocation, "block");
    }

    #[test]
    fn sanitizes_bad_settings() {
        let settings = IsolationSettings {
            timezone_mode: "bogus".into(),
            custom_timezone: "Mars/Olympus".into(),
            custom_language: "not a language!".into(),
            geolocation: "leak".into(),
            ..IsolationSettings::default()
        };
        let clean = settings.sanitized();
        assert_eq!(clean.timezone_mode, "auto");
        assert_eq!(clean.custom_timezone, "Asia/Singapore");
        assert_eq!(clean.custom_language, "en-SG");
        assert_eq!(clean.geolocation, "block");
    }

    #[test]
    fn script_carries_config_and_hooks() {
        let settings = IsolationSettings::default();
        let sg = profile("SG - Laksa", "sin-17.example.invalid");
        let eff = effective(&settings, &RoutePref::Vpn, Some(&sg));
        let script = init_script(&eff);
        assert!(script.contains("Asia/Singapore"));
        assert!(script.contains("en-SG"));
        assert!(script.contains("getTimezoneOffset"));
        assert!(script.contains("toDateString"));
        assert!(script.contains("toTimeString"));
        assert!(script.contains("RTCPeerConnection"));
        // Proxy-bypass transports stay blocked/stripped on
        // macOS/Linux, where no browser arg can disable them.
        assert!(script.contains("BlockedWebTransport"));
        assert!(script.contains("dns-prefetch"));
        assert!(script.contains("geolocation"));
        assert!(script.contains("location.reload()"));
        // No system timezone name is embedded when spoofing.
        assert!(!script.contains("Asia/Jakarta"));
        let update = update_script(&eff);
        assert!(update.contains("__museDeckApplyIsolation"));
        assert!(!update.contains("localStorage"));
        assert!(update.contains("Asia/Singapore"));
        // Voice lane: TCP-only wrapper + AEC + signed-config
        // verification are embedded, conf is closure-locked.
        // Camera lane: video tracks are tracked and releasable
        // on account switch (the voice lane only stops audio).
        assert!(script.contains("__museDeckReleaseCamera"));
        assert!(script.contains("getVideoTracks"));
        assert!(script.contains("installVoiceTcp"));
        assert!(script.contains("echoCancellation"));
        assert!(script.contains("museDeckHmacSha256Hex"));
        assert!(script.contains("__museDeckApplyIsolation"));
        assert!(script.contains("\"blockVoiceCall\":false"));
        assert!(!script.contains("blockWebrtc"));
    }

    #[test]
    fn legacy_block_webrtc_never_blocks_voice_call() {
        // Stored by an older version where WebRTC was blocked by
        // default: upgrading must not keep the call blocked.
        let settings: IsolationSettings = serde_json::from_str(r#"{"blockWebrtc":true}"#).unwrap();
        assert!(!settings.block_voice_call);
        let clean = settings.sanitized();
        assert!(!clean.block_voice_call);
        assert_eq!(clean.legacy_block_webrtc, None);
        // Reserialising drops the legacy field entirely.
        let saved = serde_json::to_string(&clean).unwrap();
        assert!(!saved.contains("blockWebrtc"), "{saved}");
        assert!(saved.contains("\"blockVoiceCall\":false"), "{saved}");
        // The explicit opt-out round-trips.
        let settings: IsolationSettings =
            serde_json::from_str(r#"{"blockVoiceCall":true}"#).unwrap();
        assert!(settings.sanitized().block_voice_call);
        // Default is voice on (TCP-only).
        assert!(!IsolationSettings::default().block_voice_call);
    }

    #[test]
    fn signed_config_verifies_and_tampering_fails() {
        let settings = IsolationSettings {
            block_voice_call: true,
            ..IsolationSettings::default()
        };
        let eff = effective(&settings, &RoutePref::Vpn, None);
        let envelope: serde_json::Value = serde_json::from_str(&signed_config_json(&eff)).unwrap();
        let cfg = envelope["cfg"].as_str().unwrap();
        let sig = envelope["sig"].as_str().unwrap();
        assert!(cfg.contains("\"blockVoiceCall\":true"));
        assert_eq!(sign_config(cfg), sig);
        // A generation-plant weakening the block cannot re-sign.
        let planted = cfg.replace("\"blockVoiceCall\":true", "\"blockVoiceCall\":false");
        assert_ne!(sign_config(&planted), sig);
        let planted_geo = cfg.replace("\"geolocation\":\"block\"", "\"geolocation\":\"system\"");
        assert_ne!(sign_config(&planted_geo), sig);
    }

    #[test]
    fn embedded_config_wins_at_boot_stored_envelope_ignored() {
        // v0.3.6 field bug: Tokyo profile active but the page kept
        // reporting Asia/Singapore from a stored config that
        // unconditionally overrode the embedded one.
        let settings = IsolationSettings::default();
        let sg = profile("SG - Laksa", "sin-17.example.invalid");
        let tokyo = profile("tokyo", "hnd-287.example.invalid");
        let sg_eff = effective(&settings, &RoutePref::Vpn, Some(&sg));
        let tokyo_eff = effective(&settings, &RoutePref::Vpn, Some(&tokyo));
        let gen_of = |script: &str| -> u64 {
            // Update scripts carry the config inside a signed
            // envelope string, so its quotes arrive escaped.
            let unescaped = script.replace('\\', "");
            let start = unescaped.find("\"gen\":").unwrap() + 6;
            unescaped[start..]
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse()
                .unwrap()
        };
        let stored_sg = update_script(&sg_eff);
        let embedded_tokyo = init_script(&tokyo_eff);
        assert!(gen_of(&embedded_tokyo) > gen_of(&stored_sg));
        // Boot never reads a stored envelope (embedded wins
        // always), so a captured signed pre-block envelope
        // replayed through localStorage cannot win the boot
        // window; updates are live applies only and are not
        // written to page-readable storage.
        assert!(!embedded_tokyo.contains("localStorage.getItem('__museDeckIsolation')"));
        assert!(!embedded_tokyo.contains("stored.gen"));
        assert!(!stored_sg.contains("localStorage.setItem"));
        assert!(stored_sg.contains("__museDeckApplyIsolation"));
        // An update pushed after creation has a newer generation
        // and applies live over the embedded one.
        assert!(gen_of(&update_script(&tokyo_eff)) > gen_of(&embedded_tokyo));
        // Reload rides in the same eval as the live apply.
        let atomic = update_and_reload_script(&tokyo_eff);
        assert!(atomic.find("Asia/Tokyo").unwrap() < atomic.find("location.reload()").unwrap());
        // Reassert is the authoritative live push after load:
        // signed apply, no stored envelope, no reload (a reload
        // would only boot the embedded config again).
        let reassert = reassert_script(&tokyo_eff);
        assert!(reassert.contains("__museDeckApplyIsolation"));
        assert!(reassert.contains("Asia/Tokyo"));
        assert!(!reassert.contains("localStorage"));
        assert!(!reassert.contains("location.reload()"));
    }
}
