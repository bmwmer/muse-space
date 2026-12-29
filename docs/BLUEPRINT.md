# Blueprint — Muse Deck

## Architecture

```
┌──────────────────────── Muse Deck (Rust / Tauri 2) ─────────────────────┐
│  Shell webview (local UI: sidebar + route card) — only IPC-capable view │
│  Account child webviews (muse.ai) — no Tauri IPC capability at all   │
│    isolation: profile_identifier (Windows/macOS) / data_directory (Linux)│
│    proxy: one fixed local SOCKS5 forwarder (accounts + auth popups;    │
│           shell too on Windows), set once at creation                   │
│  Forwarder (forwarder.rs): Blocked / Direct / SOCKS5 upstream /         │
│           HTTP CONNECT upstream; switching aborts live connections      │
│  Store: state.json (metadata) + vault.json (AES-256-GCM, key in OS      │
│         keychain via `keyring`; plaintext fallback is flagged loudly)   │
│  Route state machine (route.rs) + serialized, generation-checked apply  │
│  Tunnel manager ── spawn ──► wireproxy sidecar (userspace WireGuard)    │
│                                 ├─ SOCKS5 127.0.0.1:<random port>        │
│                                 └─ health 127.0.0.1:<port>/readyz        │
└──────────────────────────────────────────────────────────────────────────┘
Frontend: vanilla TypeScript + Vite, no framework. It never receives
private keys, config contents, or proxy passwords.
```

Key modules (`src-tauri/src/`):

- `wgconf.rs` — strict `.conf` parser (attribute whitelist, rejects
  `PostUp`/`Table`/etc., validates base64 32-byte keys, endpoints, CIDRs)
  and wireproxy config generator. Pure and unit-tested, with fixtures
  shaped like Windscribe/Surfshark/NordVPN/Mullvad/Proton configs.
- `route.rs` — pure route state machine. `Connected` is reachable only
  via `Verified` from `Connecting`; a stale `Verified` never unblocks.
- `store.rs` — atomic JSON writes, corrupt-file backup, vault encryption.
- `tunnel.rs` — sidecar lifecycle; runtime config written 0600 and deleted
  on stop; waits for `/readyz` (real pong through the tunnel).
- `ip.rs` — public-IP probing direct or through a proxy (ureq).
- `forwarder.rs` — local SOCKS5 server with a switchable upstream
  (Blocked/Direct/SOCKS5/HTTP). Domains are forwarded unresolved in
  upstream modes (no local DNS leak); UDP ASSOCIATE is refused.
- `lib.rs` — window/webview management, commands, route application,
  tunnel monitor, navigation/download/permission policy.
- `isolation.rs` — privacy isolation: effective timezone/language/
  geolocation/voice-call presentation per route + selected profile, and
  the initialization script that applies it in account pages.

## Why a local forwarder (the 0x8007139F lesson)

Tauri/wry sets a webview's proxy at creation time; there is no supported
dynamic proxy switch. The first design destroyed account webviews on
every toggle and recreated them with the new proxy. On Windows that
failed in the field: WebView2 rejects a webview whose environment
options differ from the browser process already serving the shared user
data folder (`ERROR_INVALID_STATE`, 0x8007139F), and `--proxy-server`
is a browser argument. The shell webview (no proxy) kept the shared
folder alive, so the first VPN account webview (with proxy) could not
be created — "VPN connected" but the account page never appeared.

Fix: account and auth-popup webviews are created exactly once with
the same fixed proxy — a local SOCKS5 forwarder on 127.0.0.1 — and on
Windows the shell webview uses that same proxy plus identical
additional browser args
(including `--disable-quic` and
`--webrtc-ip-handling-policy=disable_non_proxied_udp`, so UDP cannot
bypass the route). Route changes only flip the forwarder's upstream.
Webviews are never recreated for a route change, so the mismatched-
options state cannot occur. Chromium implicitly bypasses the proxy for
`*.localhost`, so Tauri IPC (`http://ipc.localhost`) is unaffected.
Off Windows the shell stays proxy-free: account data stores are
separate (no shared-environment conflict) and WebKitGTK would
otherwise route the local shell page itself through the forwarder.
The Windows additional-browser-args proxy drop cannot recur there:
those args are only set on Windows, and `proxy_url()` alone is
applied by WKWebView (`proxyConfigurations` on the account's data
store, macOS 14+ + `macos-proxy`) and by WebKitGTK
(`NetworkProxySettings` Custom on the account's data manager,
domains forwarded unresolved, no direct fallback when the
forwarder refuses). Every webview creation validates the
forwarder URL and fails closed instead of silently creating a
direct webview. Two engine paths bypass those proxies and are
handled in the isolation init script: WebTransport (direct QUIC)
is blocked and `dns-prefetch` hints (system-resolver lookups) are
stripped. WebKitGTK also proxies loopback, so the forwarder dials
exactly the leak-test server's loopback port locally in
non-Blocked modes; Blocked refuses it like everything else.

## Route change sequence (fail-closed)

1. Persist the desired route (startup must restore and block on it).
2. Phase → Connecting; forwarder → Blocked (all connections refused,
   live ones aborted); account pages hidden.
3. VPN: probe direct IP baseline → start wireproxy → wait `/readyz` →
   probe public IP through the tunnel SOCKS5 → IP must differ from
   direct. Manual proxy: probe through the proxy, same proof.
   Direct: stop tunnel, probe direct IP.
4. Success → phase Connected/Off, forwarder upstream flips to the
   verified route, active account page shows, open pages reload.
   Failure → phase Failed, forwarder stays Blocked, pages stay hidden,
   plain-language reason, Retry / Use Direct actions.
5. Monitor thread checks tunnel health every 2s; 3 consecutive failures
   → forwarder Blocked, pages hidden, phase Failed, banner. Nothing
   silently falls back to the real IP.

Rapid toggles are serialized on a lock and generation-checked: a
superseded attempt stops its tunnel and never unblocks traffic. The
forwarder also aborts connections whose dial raced a mode switch.

## Privacy isolation

Account pages must not contradict the exit IP: a Singapore VPN with
an Asia/Jakarta browser timezone tells the site where the user really
is. `isolation.rs` computes the effective presentation from settings
(Auto/Custom/System per signal), the route, and the selected profile
(place detected from profile name/endpoint tokens on word
boundaries; unknown → UTC). Auto follows the selected profile at
all times, including Direct/VPN-off, so timezone and language are
always a consistent pair; with no profile at all Auto presents the
neutral UTC + en-US pair — Auto never presents real system
values; System mode is explicit opt-in only. It is
applied by an initialization script on account/auth webviews that
wraps `Intl.DateTimeFormat` (including `resolvedOptions().timeZone`),
`Date` local getters/`getTimezoneOffset`/`toString`/`toLocale*`,
`navigator.language(s)`, `navigator.geolocation` (block default,
fake = VPN city coordinates, system = real), `permissions.query`
(geolocation per setting, microphone/camera per the stored
per-account decision, notifications denied), `getUserMedia`
(rejected only when the stored decision is Block; otherwise the
native permission handler decides), and
`RTCPeerConnection` constrained to ICE-TCP for voice calls
(`voice_tcp.js`, byte-identical in Android `Isolation.kt`): UDP
candidates are stripped locally and remotely (events, SDP,
`addIceCandidate`, `getStats`), STUN servers are dropped (their
UDP binding requests would reveal the real IP), TURN urls are
forced to `transport=tcp`, and no relay/`iceTransportPolicy` is
forced — direct ICE-TCP active->passive carries the call.
`getUserMedia`/audio `applyConstraints` merge
`echoCancellation`/`noiseSuppression` as `ideal:true` (the browser
AEC has the playout reference; `exact:false` is downgraded, other
constraints preserved). Voice is on by default; Privacy carries
an explicit full-block opt-out (`block_voice_call`; the legacy
`blockWebrtc=true` default is ignored on load so upgrades do not
keep calls blocked). Calls are blocked while the route is not
proven or the app is locked (Android: only CONNECTED with IP
change proven, or explicit Direct/no-VPN mode) and live peer
connections close on route change/lock/sleep. Windows additionally
disables non-proxied UDP via browser args, so TCP media follows
the route policy there; on macOS/Linux/Android the TCP media may
exit direct or via the tunnel depending on the route, and the
media server sees the exit IP — the UI copy says so (DWYOR).
The wrapper prototype does not chain to the native
`RTCPeerConnection` prototype (native methods are copied as
delegating wrappers, `setConfiguration` gets the constructor
sanitiser, `getUserMedia` is locked on
`MediaDevices.prototype`), so page script cannot recover the
native constructor from an instance. Residual: an embedded
frame on macOS/Linux that never receives the initialization
script keeps native WebRTC — TCP-only and the full-block are
not hard guarantees inside such frames, and the copy says so.
Android latches the old page blocked (`__museDeckBlockVoiceCalls`)
the moment voice permission is revoked, instead of only
closing live calls and waiting for the reload.
The script also handles
Ctrl+R/F5/Alt+arrows inside the account page, where the shell never
sees keystrokes.

Settings/profile/route changes push the new config into loaded pages
and reload — webviews are never recreated for isolation either.
The live config lives only in the init-script closure behind a
locked getter; configs pushed by live eval are HMAC-SHA256-signed
with a per-process key that exists only in that closure, so a
page-planted config cannot weaken `blockVoiceCall`/geolocation.
Boot always uses the embedded config — a stored `localStorage`
envelope is never read, so replaying a captured signed pre-block
envelope cannot win the boot window — and the native reassert
after every load pushes the current config live, authoritatively. On Windows the effective language
also becomes `--accept-lang` in the identical browser args built at
startup, so the Accept-Language header matches; changing language
needs a restart to update the header. macOS/Linux have no such
header control. Limits: the Muse account's server-side timezone is
the user's to change in Muse settings; hardware/screen fingerprint
signals are deliberately not spoofed.

## Bounds, reload, and the clipped-composer lesson

The frontend reports the account-pane rect; Rust clamps it inside
the window and below the toolbar (`clamp_bounds`; x may be 0 when
the sidebar is collapsed or the window is narrow-drawer width)
before applying, and asks the shell to re-measure on every window
resize/DPI/maximize (`refit-bounds` event). An unclamped rect from a
viewport that disagrees with the visible window makes the native
account view cover the toolbar (nav clicks land on the page —
"reload does nothing", field report v0.1.3) or extend past the
window edge (composer clipped). Toolbar reload falls back native →
JS → navigate and toasts, so it can never silently no-op. Page zoom
(0.5–1.5, persisted) is applied with `set_zoom` on account webviews.

The exit IP is re-probed through the forwarder every ~60s while
connected; a probe returning the direct IP blocks traffic
(fail-closed), covering sleep/resume and silent tunnel death.

`MUSE_DECK_HOME_URL` may point account pages at a loopback http URL
for local smoke tests only; any other value is ignored.

## Webview policy

- Navigation allowlist: `muse.ai` (+ subdomains) and identity-provider
  hosts (Google, Facebook, Apple, Microsoft, Meta, Instagram). Everything
  else opens in the system browser.
- `window.open` popups to allowed hosts become a real window sharing the
  account's profile and proxy; navigating to muse.ai closes it and
  reloads the account.
- Downloads go to the OS Downloads folder. Naming is layered
  (`src-tauri/src/download.rs`): the engine-suggested filename (from
  the page's `download` attribute / `Content-Disposition`) when it is
  meaningful, else a meaningful URL/query filename, else a
  placeholder that is renamed after completion by magic-byte
  sniffing to `muse-<kind>-<timestamp>.<real extension>`. Never name
  files after the last URL segment alone — Muse CDN URLs end in
  `/download`, which produced `download.bin` for every image/video
  (v0.1.5 field bug). Names are sanitized (no path escape, no
  Windows reserved names) and de-duplicated without overwriting;
  failed downloads delete their partial file; executables are never
  sniff-renamed to `.exe`.
- Microphone/camera permissions (`src-tauri/src/media.rs`): decided
  per account+host+kind. The native handler is synchronous, so an
  unknown request is denied once while the shell prompts (Allow once
  = memory-only grant, Always/Block stored and revocable in Privacy
  settings); the user retries the mic click after allowing. Only
  `muse.ai` hosts may prompt. Geolocation native-allow only when
  isolation geolocation is System. Everything else denied.
- Capabilities: `capabilities/default.json` grants IPC to the `shell`
  webview only. Account webviews match no capability and cannot call
  Tauri commands.

## Dialogs (the clipped-modal lesson)

Shell dialogs live in the shell webview; account webviews are native
views layered above it, so they hide while a dialog is open. Two field
bugs shaped the current layout:

- v0.1.0: the account webview covered the dialog — buttons unclickable.
- v0.1.2: the import dialog still extended below the Windows window
  with its footer unreachable. The cap was `max-height: calc(100dvh -
  32px)` inside a grid-centered backdrop. If the webview's viewport
  does not match the visible window (shell child webview not refit on
  resize, or no `dvh` support dropping the declaration), the modal is
  sized against a taller viewport than the user can see, and grid
  centering pushes the overflow past both edges.

Current rules: the shell webview is explicitly refit to the window
client size on every resize/DPI change (`fit_shell` in `lib.rs`, not
just `auto_resize`); the backdrop is a scrollable flex box and the
modal centers with `margin: auto`; the height cap has a `vh` fallback
before `dvh` and is additionally clamped in JS from
`window.innerHeight` on open and resize; long content (provider
guides) starts collapsed in `<details>` so it never decides the
dialog height. Smoke tests must click the real dialog and prove the
footer buttons are inside the viewport, not just that the UI renders.

## Vault persistence (the mock-keychain lesson)

v0.1.4 shipped `keyring = "3"` with no platform store features. The
keyring crate then silently uses an in-memory **mock** store: the
vault key was generated fresh on every launch, so profiles imported
in one session were undecryptable in the next ("Could not decrypt
the stored profile", route Blocked). Smoke tests never restarted
the app after importing, so nothing caught it.

Rules now:

- `keyring` must keep `apple-native` + `windows-native` +
  `sync-secret-service` features. Verify in `Cargo.lock` that the
  platform backends are present (e.g. `windows-sys` via
  `keyring`'s dependency list, `security-framework`,
  `secret-service`/`zbus`).
- A newly created vault key is read back from the store and compared
  before use; a store that drops writes is treated as unavailable
  (loud plaintext fallback) instead of orphaning sealed entries.
- Vault entries are prefixed per entry (`enc1:` / `plain1:`);
  unprefixed entries are legacy and follow the file-level flag.
  Writing one entry never changes how another decodes.
- Undecryptable/missing profile configs surface as **Needs
  re-import** with a working recovery action; never a Try again
  loop that cannot succeed. Importing the same config as a
  needs-re-import profile heals it in place.
- **Release gate:** no release without an import → full app restart
  → use-again smoke (twice), plus the unit tests in `store.rs`
  that simulate restarts against a persistent fake keychain.

## Tunnel health (the ICMP lesson)

wireproxy `/readyz` reports whether an ICMP pong from the
CheckAlive target (1.1.1.1) arrived within
CheckAliveInterval+2 s. It is *not* proof the tunnel lives or dies:
providers may drop/rate-limit ICMP while TCP flows fine. v0.1.4
declared "tunnel dropped" after 3 stale checks (~6 s) and looped
~1 minute after every connect in the field.

Monitor rules (`route.rs` HealthTracker/ReverifyTracker, unit
tested): wireproxy process exit = drop immediately; stale pong =
tolerate ~40 s, then cross-check with a quick TCP exit-IP probe
through the tunnel (probe OK with changed IP = stay connected);
CheckAliveInterval is 15 s with a single target (readiness fails if
*any* target is stale, so more targets = more false alarms).
Periodic exit-IP reverify tolerates failed probes (3 → cross-check
tunnel health) and requires two consecutive direct-IP results
before dropping. A confirmed drop blocks traffic first, then
auto-reconnects up to 3 times with backoff (2 s/4 s/8 s), staying
fail-closed throughout; a manual route action or 5 stable minutes
resets the budget. PersistentKeepalive (default 25) and MTU from
the provider config are always forwarded to wireproxy.

## Security notes

- Private keys exist only in: the user's `.conf`, the encrypted vault,
  the wireproxy runtime config (0600, deleted on stop), and Rust memory.
  Never in the frontend, logs, or git.
- SOCKS5 (forwarder, wireproxy) and health endpoints bind `127.0.0.1`
  on random ports. The forwarder accepts no-auth SOCKS5 from localhost
  only; other local processes could use it while a route is active,
  which is the same trust boundary as any local proxy.
- wireproxy is pinned (v1.1.3) and SHA-256-verified in
  `scripts/fetch-wireproxy.mjs`; the binary is gitignored and bundled as
  a Tauri sidecar (`externalBin`).
- Names are sanitized against path traversal and control characters.

## Projects page, side-chat tracking, room schema gate

- Projects are a full page on both platforms (desktop: rail
  entry, the account column hides like the Room page; Android:
  its own bottom tab). Folders stay with the account list; the
  account search no longer covers projects/chats — the Projects
  page carries its own search, create button, and Undo bar.
- New-side-chat tracking opens https://muse.ai/thread/new
  in the chosen account (never home, which redirects to the
  main chat; the loopback smoke home gets the same path) and
  is a bounded poll of that account's own webview URL
  (desktop: backend task in `src-tauri/src/lib.rs`; Android:
  `NewChatTracking` in MainActivity). The capture decision is
  pure and shared by shape (`capture_candidate` in
  `organize.rs`, Kotlin twin in `Organize.kt`): baseline URLs
  (thread/new, home, the account's last page incl. its main
  chat, the settle landing), /thread/new itself, section/
  sign-in/settings/share/app-signal pages, and non-muse.ai
  hosts never capture; only the created /thread/<id> (or
  another new chat-shaped URL) files the chat (fragment
  stripped, duplicates suppressed). Timeout, cancel, deleted
  account/project, slept account, or a full project all end
  tracking with nothing saved and a plain-language reason.
  State is in-memory only — a restart ends tracking, and the
  paste-link path remains the durable fallback.
- Room actions split by schema generation: create/join/
  add-member/set-mode/post/check/task-create/task-update work
  on the old schema; close/reopen/delete/leave, rename room,
  member rotate/rename/remove, and task edit/delete need the
  newest `schema.sql`. Both platforms retain the old-schema
  verdict (`schemaOutdated` / `oldSchema`) and gate those
  buttons at click time with the re-Run explanation; a surprise
  404 flips the verdict. Presence supplies the user's own role
  when `room_info` is the RPC that 404s.

## Build & release

- CI (`.github/workflows/ci.yml`): typecheck + frontend build, `cargo
  test`, and installer builds on Windows/macOS/Linux.
- Release (`.github/workflows/release.yml`): pushing a `v*` tag builds
  installers on all three OSes and publishes a GitHub Release with the
  assets plus `SHA256SUMS.txt`.
- macOS minimum 14.0 (required for webview proxy support); the
  `macos-proxy` Tauri feature is enabled for macOS targets only.

## Known limits

- Manual proxy authentication is handled by the forwarder (SOCKS5
  user/pass and HTTP Basic), not the webview, so it works uniformly.
- Google sign-in inside webviews is not guaranteed by Google; email
  sign-in is the fallback.
- Installers are unsigned in v0.1.
