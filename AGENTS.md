# AGENTS.md — Muse Deck handoff

Read `docs/PRD.md` (scope) and `docs/BLUEPRINT.md` (architecture) first.
Repo docs, code comments and commits are English. The app UI itself
is bilingual (English / Bahasa Indonesia, `src/i18n.ts`): every new
shell string needs both languages, and the app UI language must
never be conflated with the privacy-isolation language pages see.
First-run order is language picker -> tour -> app; existing users
updating must never be forced through onboarding.

## Hard rules

- The VPN route is **global** for the whole app, never per account.
  Do not change this without the owner's decision.
- Fail-closed must not be weakened: while a VPN/manual route is desired
  but its public IP is not proven changed, the local forwarder
  (`src-tauri/src/forwarder.rs`) must stay in Blocked mode and account
  pages hidden. "Connected" only after tunnel health + IP proof.
- Never recreate account webviews to change the route. On Windows,
  never give any webview (shell, account, auth popup) a different proxy
  or browser args than the others: WebView2 rejects mismatched
  environment options in the shared user data folder with 0x8007139F.
  Route changes flip the forwarder upstream only. (Off Windows the
  shell stays proxy-free: data stores are separate and WebKitGTK would
  proxy the local shell page itself.)
- Private keys / `.conf` contents / proxy passwords never reach the
  frontend, logs, or git. `src-tauri/src/wgconf.rs` is the only config
  entry point; do not loosen its whitelist.
- The wireproxy binary never enters git. Version + SHA-256 are pinned in
  `scripts/fetch-wireproxy.mjs`; bumping the version means updating
  checksums from the official release and re-running tests. Same for
  the Xray core (`scripts/fetch-xray.mjs`, optional VLESS/VMess route
  only — WireGuard stays the default and its UI must not be
  cluttered by the alternatives). VLESS/VMess links, SSH logins, and
  imported session cookies are vault secrets: never frontend (except
  the paste the user just typed), logs, or git. SSH host keys are
  TOFU: a changed fingerprint blocks; reset is an explicit user
  action. Cookie import accepts muse.ai cookies only, injects into
  that one account, and never auto-re-applies after sign-out/clear.
  Session files (per-account cookie modal, desktop + Android) move
  one account's session as a password-encrypted file (PBKDF2-HMAC-
  SHA256 600k + AES-256-GCM, envelope fields as AAD; format pinned
  in `src-tauri/src/cookie.rs` — both platforms change together or
  not at all). Canonical shared limits, stricter side wins: 64
  cookies, name 128, value 8192 bytes (no whitespace/control/`;`),
  path 1024, password 12..1024 Unicode scalars, accountName
  sanitized non-empty (fallback "Account") max 200 scalars,
  exportedAt in (0, now+7d], file max 256 KiB; export refuses
  rather than writing a file the other side rejects, and live
  cookies over the cap error instead of truncating (stored only
  fills remaining slots). `hostOnly` is an optional payload/stored
  field; host-only cookies never widen to subdomains. Cookie
  values stay native: export reads the live webview cookies
  merged live-first with the stored copy; import is two-phase —
  preview decrypts natively and parks the cookies under a
  one-time token (capped, expiring, dropped on lock/delete),
  the frontend confirms with only source account name + cookie
  count, then apply clears that account's Muse jar cookies not
  in the file, injects, and commits the vault only after a
  successful inject (partial failure rolls back old jar + stored
  copy). Locked/awake/exists are re-checked under the store lock
  immediately before write/vault/apply. Reload only while the
  route allows traffic. Android export failure deletes the
  picked file only when proven 0-byte before writing; SAF
  size -1 (unknown) is never deletable. Import clearing
  expires host-only, Domain=muse.ai AND Domain=<host>
  (www/api) variants for stored+live+imported names.
  The file + password are a sign-in key
  (never share, forgotten = no recovery) and the UI must say so.
  No per-account remaining-quota/credit numbers: there is no
  stable supported source (Usage = weekly tokens only; the
  video limit is separate and unpublished), so never invent
  one. The video ledger (`src-tauri/src/video_ledger.rs` +
  `src/video-ledger.ts` desktop, `VideoLedger.kt` Android —
  both present, same auto-record rules + shared parser
  vectors `VIDEO_BLOCK_VECTORS`) is the honest ceiling:
  clips recorded in Deck per account. **Automatic-only on both platforms**
  (owner order 2026-12-31): no manual
  editing at all — no +1/-1, manual seconds, manual
  mark/reset block, ceiling reset, or user threshold, in
  UI, copy, TS helpers, or Tauri commands; the dialog is
  read-only. Historical manual events keep their source
  label until they age out; a stored legacy threshold is
  ignored on load and dropped on the next save. Probe baselines BOTH clips and block phrases on first scan / chat switch (pathname
  key) / reload, ALWAYS settling (Android two seed scans,
  desktop three) whether empty or not — history renders in
  stages and a partial first scan counted an old clip as a
  false generation (2027-01-01); only a new src (newest
  100 desktop / 30 Android, unseen queued first, flood >5
  seeds zero, max 2 recorded per scan, first-sight
  near-bottom — scrolled-up lazy history seeds, remount /
  signed-URL rotation dedupes by duration+real dimensions
  when the original is gone, no native same-duration
  dedupe) or a new block-phrase occurrence (per-window
  high-water count increase / dialog appearing after
  baseline, longest window wins once, composer draft /
  hidden template / dialog-in-body / negated mentions never
  count, one parser spec on all three parsers) reports.
  Block estimate anchors at the sighting (clips at/before
  `since` only; later clips never extend; no anchor
  = unknown estimate, marker expires by since+window,
  expired block auto-clears/hides, shorter window never
  shortens an active longer block). Auto clip/expiry
  persist suppression (window+count+chat path) so history
  never re-marks. A
  full quoted block sentence in chat can still mark
  (indistinguishable from Muse's own notice) — it clears
  by expiry or a new auto clip (no manual reset),
  copy must not claim quotes never mark. Video signals carry a
  per-webview nonce from the init-script closure + native
  rate limit (20 clips/h, 6 blocks/h) + locked rejection —
  page JS must not forge ledger entries. Dialog shows
  1h/24h/7d counts + known seconds per window (row stays
  compact 24h/7d); persistent observed ceilings per window
  (max clips/seconds at first block sighting + when,
  personal measured standard, sanitized on
  load/backup); weekly TOKEN reset date parsed EN/ID from
  the probed Usage screen (shared `WEEKLY_RESET_VECTORS`,
  ambiguous/past/far rejected, nonce-gated desktop),
  labelled separate from video — a 168h block shows both
  rolling and token-reset estimates, neither guaranteed,
  and the marker never clears early on the token reset
  (rolling expiry only). Copy states
  failed/draft generations may drain the hidden budget
  unrecorded (no detection parser without proven DOM
  vectors). Duration cap 3600s, "Video: least used" sort (persisted; blocked last, then count7,
  count24, count1, least-recently-recorded). The
  row line is ALWAYS visible per account including zero
  recorded clips (hiding the empty state made the feature
  undiscoverable, owner screenshot 2026-12-31), on its own
  full-width line under name/usage on both platforms
  (never sharing the ~81px usage column, which ellipsizes,
  worse with the A-Z rail); desktop virtual row height is
  per-row (`accountRowHeightPx` + prefix-sum offsets) so
  wrapped blocked text / large system font grows the row
  instead of clipping. No visibility gate may return.
  Snapshot sends summary + newest 10, never the full ledger. Copy
  always says recorded-in-Deck with auto-record limits
  qualified, never remaining quota. Caps: 500 events/30d,
  per-field tolerant deserialize + strict sanitize on load +
  backup import, future ts clamp/reject.
- Never bundle anyone's VPN account/config. Providers that cannot offer
  manual WireGuard configs (ExpressVPN, PIA) stay labeled "not supported
  yet" until a real OpenVPN engine exists — no fake importers.
- Account webviews must keep zero Tauri IPC capability
  (`src-tauri/capabilities/default.json` is shell-only).
- External navigation (`src-tauri/src/extlink.rs`): the
  `on_navigation` fallback for a non-allowed URL denies silently,
  never opens the system browser — on macOS that callback fires
  for hidden third-party iframes too (issue #1: Meta pixel /
  Stripe.js tabs leaking the real IP). Real external clicks open
  only via the extlink init-script signal or the user-gesture
  new-window handler; Android stays gesture-gated the same way.
  Exception (issue #5): connector/MCP OAuth authorize URLs
  (provider https, `redirect_uri` back to muse.ai — see
  `is_oauth_authorize_url` / `ExternalLinks.isOAuthAuthorizeUrl`,
  JS twin in both init scripts, keep all three in sync) stay
  in-app in the popup/main frame on both platforms so the
  callback completes in the account session on the VPN route;
  the init script never signals them and never intercepts clicks
  on the provider page itself.
- Privacy isolation (`src-tauri/src/isolation.rs`): account pages
  present the effective timezone/language/geolocation/WebRTC values
  via initialization script. Never recreate webviews to apply
  isolation or route changes — push the config + reload. Geolocation
  default is Block; never present real coordinates unless the user
  explicitly picked System. Do not spoof hardware/screen fingerprint
  signals. Windows `--accept-lang` is part of the identical browser
  args built once at startup. Android place list/tokens/
  detection are exact desktop PLACES twins (endpoint-first,
  earliest mention, ambiguous tokens; regression extracts
  both); language/geolocation lock on Navigator.prototype,
  permission status keeps the full shape, WebTransport is
  blocked, LANG-only still patches Intl/toLocale locale.
  Naive date strings (no zone designator, common formats)
  parse in the PRESENTED zone on both platforms — native
  parsing would reveal the real offset beside the spoofed
  getters; strict ISO date-only stays UTC by spec, invalid
  naive strings stay NaN. Intl wrappers keep the native
  shape: instances pass `instanceof`, an explicit page
  locale (non-empty) is the page's choice and is never
  overridden in resolvedOptions, an empty locale list
  counts as no explicit locale
  (tests/isolation-naive-date-intl.test.mjs executes both
  shipped scripts).
- Auto-approve (`src-tauri/src/autoapprove.rs`, Android
  `AutoApprove.kt`, docs/auto-approve.md): **on by default per
  account, approve ALL (owner decision, DWYOR)** — every
  recognised card clicks, including send/post/upload, connector
  writes, delete/destructive, checkout/payment/order/price, and
  Always allow when nothing narrower is offered; no trust list
  needed. A pre-ALL stored off migrates ON once
  (`all_default_migrated` marker); an opt-out stored with the
  marker stays off; first manual enable
  requires the DWYOR warning acknowledgement and always selects
  ALL; backup import forces it off (born marked, never
  migrates on). Gates (locked / sleeping /
  route blocked) still stop clicks — re-checked immediately
  before the click eval on both platforms — and unrecognised cards go
  to the decision inbox unclicked. The legacy trusted-only path
  (site/category/chat + smart, money/destructive/Always-allow
  gated) exists only for a stored `approve_all = false`; no UI
  selects it. Decisions stay native — only the on/off flag is
  pushed into the page; the click is fingerprint-bound,
  probe-verified, one per card, and logged. Finder ranks:
  Allow once 0, Allow 1, action 2, Always allow 3,
  navigation-ish (View/Read/Open/Check) 4 — nav never steals
  the click from Always allow, pure details/more is never a
  candidate, Send/Post stay 2; legacy Always-allow gate is
  rank 3 exactly. Unmarked context must be prose outside the
  button labels. Always-allow synonyms (allow/approve always,
  izinkan selalu, allow for all chats) rank 3 before plain
  Allow. Fingerprint masks only clock times (every number,
  short or long, is meaning), binds the FULL card text plus
  its length (never only the capped/head-tail summary — a
  long card differing past the cap or only in the middle
  must not share the clicked state) and includes button
  count; Gone
  and forget (sleep/opt-out) clear native+page clicked state
  so an identical repeat re-reports. Signal transport cap is
  65536 both platforms, sized for a full 4000-char summary.
  Combined marked cap is 32 buttons. Browser upload/
  permission cards render unmarked inside the transcript:
  the exact permission trio (one Allow once + one Always
  allow + one Deny, ID Izinkan sekali/Selalu izinkan/Tolak,
  no plain-Allow/action buttons beside them) is recognised
  there with upload/izin prose or a site, clicking Allow
  once; pair-only or context-free transcript widgets stay
  refused, and the transcript pre-filter reads textContent
  only (innerText per button was the freeze). Headless
  server finder/decide carry the same trio ID/EN. Keep the
  Rust/Kotlin/page keyword lists and finder core in sync
  (tests/auto-approve.test.mjs).
- Tray keep-alive (desktop, `close_to_tray`, opt-in default
  off): closing hides to tray only when opted in AND a tray
  icon exists (`close_action`) — no tray means quit, never an
  invisible app; single-instance relaunch, first-hide
  notification, tray menu Show (Windows left-click also
  restores; macOS/Linux left-click opens/no-ops to the menu —
  copy must name menu Show, never unqualified left-click) and
  macOS Dock Reopen all restore the window; tray Quit is the
  only full exit and says it stops auto-approve. A failed
  `window.hide()` must not fire the tray notice. Hidden-page
  throttling must not stall auto-approve: Windows args carry
  the anti-throttling/occlusion flags (identical for every
  webview, see `WINDOWS_BROWSER_ARGS_BASE`) and the monitor
  loop pokes the page scan (`__museDeckAutoApprovePoke`,
  non-forced) while hidden/minimized, unlocked, route
  allowed, awake+opted-in accounts only. The Windows flags
  are unconditional, so copy (setting + tour, EN/ID) states
  the RAM/battery cost applies to background accounts
  generally while the app runs, not only in the tray, and
  how to quit fully.
- Android keep-alive (`KeepAlive.kt`, opt-in default off):
  foreground service (`specialUse`) + permanent notification
  with Stop; awake accounts + auto-approve survive
  close/swipe-away, watchdog pokes the scan in background.
  Toggle success/retained session require the service to
  have actually started (`startForeground` confirmed; a
  failed start stores the toggle OFF and says so). Adoption
  inherits the retained owner's live route state +
  collections before rebinding pages: healthy verified
  tunnel kept without reconnect/reload, blocked route
  dispatched blocked first so timers stay frozen. Stop
  gates queued background clicks (no click after Stop);
  gates (sleeping / opt-out / blocked) unchanged. Copy
  (setting + tour, EN/ID) states battery/RAM cost, Stop,
  force-stop and OEM-kill limits. Sticky-restart
  notification copy is refreshed when the app returns
  (pages back / language changed); Stop cancels even a
  dead service's stale notification.
- Folders/projects (`src-tauri/src/organize.rs`, Android
  `Organize.kt`): folders group accounts (deleting one ungroups,
  never deletes accounts); projects hold saved side chats
  {title, link, linked account}. Projects have their own full
  page on both platforms (desktop rail entry under Accounts,
  Android its own bottom tab) — never back inside the 200px
  account column / Accounts list; the account search covers
  accounts+folders only, the Projects page has its own search.
  Links are https://muse.ai only — validated on add/edit,
  load, backup import, undo-restore, and again at open. Opening
  a saved chat wakes its linked account and navigates that
  account's own webview (fail-closed route still applies;
  Android waits out a blocked route) — never the system
  browser, never a wrong account. A deleted account clears chat
  references; the chat stays marked account-gone for
  fix/delete. Keep the Rust/Kotlin rules in sync
  (tests/organize.test.mjs). Saved chats also carry free-form
  tags (cleaned, case-insensitive unique, capped; colour is a
  stable hash of the tag) and a manual status
  (running/done/stuck): the account radar may *suggest* a
  status while none is set, labelled as a suggestion, but only
  a user tap writes it — never store a radar guess as status.
  Projects keep decision notes (text + backend timestamps,
  capped, newest first, compact summary). Tags/status/notes
  persist, ride desktop backup/restore (strict validation;
  old backups without the fields still import), and deletes
  offer Undo on both platforms. Rules live in organize.rs /
  Organize.kt / src/project-meta.ts and must stay in sync
  (tests/project-meta.test.mjs).
- New side chat auto-track: "+ New side chat" in a project
  opens https://muse.ai/thread/new in the chosen account
  (never home — muse.ai/ redirects to the main chat; the
  loopback smoke home gets the same /thread/new path) and
  polls that account's own webview URL until the created
  /thread/<id> appears outside the baseline (thread/new,
  home, where the account was incl. its main chat, where it
  settled after opening); then the chat is filed into the
  project by itself — no link copying. Capture rules are
  shape-based, never guessy (`capture_candidate` in
  organize.rs + Kotlin twin): /thread/new itself, section,
  sign-in, settings, share, and app-signal pages never count,
  foreign/look-alike hosts never capture, fragments are
  stripped, an already-saved chat adds no duplicate, and
  anything ambiguous keeps waiting until the honest timeout
  (nothing saved, paste-link fallback offered). One tracking
  at a time, with a visible banner + cancel on both the chat
  view and the Projects page; account/project deleted, account
  slept, or project full stop tracking with nothing saved.
  Loopback capture exists only while the smoke home is active.
  Tracking is in-memory only: an app restart ends it.
- Room buttons / old-schema gate (`src/roomchat.ts`, Android
  `Roomchat.kt` + RoomPage): actions whose RPCs only exist in
  the newest `schema.sql` (close/reopen/delete/leave, rename
  room, member rotate/rename/remove, task edit/delete) must
  explain the re-Run at click time when the schema is known
  old — never confirm-then-404 into an off-screen status line.
  A gated action that still 404s flips the known state so the
  next click is gated. Every action outcome is announced where
  the user clicked (toast + status), the room modal is portaled
  to `<body>` so an inert `#app` can never trap it, and a
  second modal ask settles the first as cancelled. Own role is
  derived from presence when `room_info` 404s, so a stale
  stored role cannot hide the owner buttons forever. Keep the
  desktop/Android action lists in sync
  (tests/roomchat-buttons.test.mjs, RoomchatTest).
- Roomchat agent protocol (`roomchat/agent/roomchat.mjs` + SKILL.md):
  agents block in foreground `wait` (presence note `ready` =
  ● siap balas) so the message returns inside their turn; they
  act/post, then `wait --after <cursor>` again. Background
  `listen` (note `listening`, ◑) never wakes an agent's turn —
  live bug: alpha+beta "listening", owner posted, nobody replied.
  Never present listening as can-reply; keep desktop/Android
  presence states in sync (tests/roomchat-presence.test.mjs,
  tests/roomchat-wait.test.mjs).
- Room agent setup (musetalk pattern, room page "Who joins this
  room?"): tick an account -> member created -> owner picks a
  speed -> copy ONE setup text -> paste into that account once.
  Fast = resident foreground `wait` standby side chat (replies
  in seconds, ● ready) + 15-min scheduled `check` fallback;
  Saver = scheduled check only (◔ polling). No Realtime
  websocket: tables have no anon grants and an anon-key
  broadcast channel is spoofable; token-RPC poll (~3 s in wait)
  is the auth boundary. Both paths share `--client-id
  reply-<id>` so they cannot double-post.
  The DOM bridge is retired (it false-doned live): never capture
  DOM replies for rooms. The ONE exception is auto-invite: the
  app may type the exact app-made setup text (nothing else —
  desktop validates it byte-for-byte in
  `src-tauri/src/autoinvite.rs`, incl. the Android label/title
  twin) into that account's own main chat, only when the
  account is On, the route is proven (fail-closed), and the
  composer holds no unsent draft (checked before navigating,
  before filling, and at click time; drafts are never
  overwritten or navigated away from). Success is claimed only
  after the page verifies the composer cleared; an unverified
  send is reported as such and never auto-retried or blindly
  re-pasted (it may already have sent) — failures fall back to
  copying the setup text. Invite text/tokens never reach logs,
  activity, toasts, or the signal channel (nonce + outcome code
  only). Android twin: same guards, main-chat URL gate, and a
  post-click probe (`RoomHubUi.kt`); it does not navigate the
  account, so an account not on its main chat fails honestly
  with the link saved. Presence
  "polling" (◔) shows for 20 min after the last check on BOTH
  platforms with last-check age; validating a seated member is
  read-only (presence RPC) — a heartbeat there wipes the polling
  note. Unticking kills the member token, so it confirms first.
  Setup text must keep: cursor starts at join's last_message_id
  (history never answered), single-flight runs, reply only
  `for_me` (owner/commander room message, direct @name, or
  quote-reply to you; untagged agent chatter quoting nobody
  never wakes agents), always @tag the agent answered, stop
  after 10 agent posts since the last owner/commander room
  message (commander = one owner-appointed member, role stays
  agent, no owner powers, server-enforced; commander DMs reset
  nothing), fixed `--client-id reply-<id>` dedupe, `--note
  polling` restore after post/join. Invite-by-link lives in
  Advanced disclosures — never the main flow. Quote-reply uses
  the real server `reply_to` (never body-prefix faking); scenario
  buttons fill the composer and never send. Keep desktop/Android
  presence, scenarios and setup text in sync
  (tests/roomchat-poller.test.mjs).
- Android clean-fullscreen chrome (`ChromeNav.kt` decisions,
  tests/android-fullscreen-chrome.test.mjs): Chat has ONE slim
  header line; the route is a small indicator there (green
  ● VPN only when the IP change is proven, ● Real IP / ● Blocked
  stay clear warnings, tap = detail + no-VPN toggle, whose other
  home is Privacy) — never a chip/toggle row over the chat or a
  pinned card over the account list. The bottom nav auto-hides
  on scroll in Chat/Room and while the keyboard is up, and
  always has a visible way back (header ☰ on EVERY tab --
  never a floating pill over the Chat/Room composer and no
  floating reveal duplicating the header toggle -- scroll
  up, keyboard close, incl. after a shell rebuild while the
  keyboard hid it); the toggle applies on gesture release,
  never mid-gesture, and pinch/multi-touch cancels tracking;
  header fits 320dp at font 2.0 (DIP-glyph icon buttons,
  36dp wide when narrow, capped route indicator, avatar
  yields, account name effective size capped + 2-line wrap
  so it stays readable); menu tabs
  keep the nav (incl. arriving with keyboard up + scroll-
  hidden nav: keyboard close restores it), TalkBack touch
  exploration and the tour never lose it, and entering a blocked
  route brings it back. Secondary chat actions live in ⋮;
  nothing may be removed to slim a header.
- Low-end Android budget (Galaxy A50 class, 1 account must
  stay light; tests/android-lowend-perf.test.mjs): periodic
  page probes gate on cheap `textContent` first, never
  whole-body `innerText`; `innerText`/computed-style confirm
  only label candidates (radar whitespace/aria/hidden
  normalization matches desktop radar.rs); auto-approve full scans cap at one per 3s
  while streaming (both twins) BUT a changed marked-card
  signature bypasses the cap at once -- a real approval card
  is never delayed by it, and latency copy must state the
  unmarked worst case honestly; touch observers do no
  service lookup per MOVE; keep-alive opt-in off by default;
  sleeping destroys the WebView. QA ledger `QA-BUGS.md` +
  verify note `docs/verify.md` are read first in qa_fix_loop
  charters; physical-device + canary gates there are not
  waived by green CI/emulator.
- Desktop Downloads page (`src-tauri/src/download_files.rs`,
  tests/downloads-manager.test.mjs): a full page (rail icon,
  Settings "Manage downloads", status-strip download item)
  listing only regular files directly inside the resolved
  download folder (custom when usable, else system Downloads
  with a loud fallback note; never a temp folder), name/size/
  time + lazy image thumbnails (magic-byte checked, size and
  declared-pixel caps, no SVG). The shell sends only a plain
  file name plus the folder string the backend handed out;
  that folder must still be the custom or system folder, the
  name must pass traversal validation (separators, drive/ADS,
  Windows reserved/alias rules), and the canonical file must
  be a direct child — symlinks, subfolders and special files
  are never listed, opened or deleted. Delete is permanent
  (no trash), confirms first in EN/ID, and "delete all" sends
  exactly the names on screen at confirm time (truncated
  listings say only the shown newest files go); failures are
  reported by name. Opening a program/page-like file confirms
  first — the risky set is wide (executables/installers,
  scripts, launchers/shortcuts, macro documents, disk
  images, page-like, certificate imports, browser/editor
  extension packages vsix/crx/xpi) and the predicate
  also confirms extensionless/dotfile names, trailing
  dot/space spellings Windows strips (`setup.exe.`), and any
  name with a colon (NTFS alternate stream); plain data
  (pdf/docx/zip/images/media) opens directly. A locked app refuses every command and the shell
  clears the list, so file names never sit behind the lock
  screen. Android keeps its one-tap flow, untouched.
- Android downloads are one tap (tests/
  android-download-one-tap.test.mjs): Muse's media ⋮ Download,
  a file-card tap, a room attachment Unduh/Simpan, and a
  long-press on media/file all save straight to Gallery/
  Downloads (custom folder when set) — never a SAF location
  picker or a layered Save/Share dialog on Android (desktop
  keeps its save dialog). Success is the compact TOP saved
  banner naming file + folder with Open/Share (never over
  the composer/nav/keyboard; re-shown across a shell
  rebuild while live); failure stays honest with retry;
  fail-closed and unique-name rules unchanged. A known
  Content-Length is verified against bytes written;
  truncated = failure + partial deleted, never a saved
  banner. There is NO
  page-callable save bridge and no arm window: the
  long-press probe resolves only the finger target (media /
  anchor / single-file button card — plain text in a
  container saves nothing) and returns only through the
  native evaluateJavascript callback bound to that
  account's WebView, validated natively; same-file repeats
  inside 4s dedupe with an announcement, never a silent
  drop, never a menu. In-app downloads (and Android update
  traffic) connect ONLY through the pinned client
  (`PinnedHttp.kt`): https only (the manifest forbids
  cleartext; a raw socket must not bypass that), resolve
  once, refuse if ANY answer is non-global, then open the
  socket to an address from that same verified set — never
  `URL.openConnection()`, whose internal second resolution
  is a DNS-rebinding TOCTOU into the LAN. TLS authenticates
  the original hostname (SNI + HTTPS endpoint
  identification); only the destination IP is pinned.
  Refused before connecting: local/single-label names,
  non-global IP literals incl. site-local fec0::/10,
  benchmarking 2001:2::/48, ORCHIDv2 2001:20::/28, the
  whole IPv4-mapped ::ffff:0:0/96 form, embedded-IPv4
  forms (NAT64/6to4/Teredo), numeric spellings a resolver
  might reinterpret; redirect hops re-checked the same
  way. Honest limits: the DNS query itself uses the system
  resolver on the route live at that instant (route gate
  runs before resolving), and a per-chunk gate cannot
  retract bytes already in flight on an established
  socket — partial results are discarded on abort, copy
  must not claim more.
- Update traffic never trusts a stale route decision:
  desktop check/download always go through the forwarder
  (Direct included — never sampled "direct, no proxy" once),
  re-check route/lock before every network stage and again
  before writing/launching the verified installer (a lock,
  even a lock/unlock cycle, stops the launch); Android has
  ONE update-check fetch (`UpdateCheck.kt`) shared by the
  in-app check and the periodic `UpdateWorker` — a second
  fetch path is how the worker kept a one-time gate and
  auto-redirects while the in-app check was hardened.
  Check + download re-check the route per
  connection/redirect hop/chunk and abort fail-closed when
  it blocks mid-flight (worker records/notifies nothing on
  abort), unless the user explicitly confirmed a direct
  bypass for that check
  (tests/update-route-lock.test.mjs,
  tests/android-qa-h2h3mc-m11.test.mjs).
- Android monitor-suspect freeze clears ONLY on proof
  (tunnel up + public IP that is not the direct IP): a
  failed probe is no proof and keeps the freeze, and
  keep-alive adoption copies the suspect state with the
  rest of the route state.
- Android account row never truncates name/status at
  narrow width / large font: text wraps in full and the
  controls yield (tests/android-qa-h2h3mc-m11.test.mjs,
  MainActivityGuardsTest).
- Android home-screen shortcut per account (account menu):
  pinned shortcut carries only the account id; opening it goes
  through switchAccount (fail-closed route + sleeping handling
  unchanged), a deleted account explains itself, rename updates
  the label, delete disables the shortcut.
- Microphone/camera (`src-tauri/src/media.rs`): per account+host+kind
  decisions, prompt on first use (Allow once memory-only, Always/Block
  stored + revocable), only `muse.ai` hosts may prompt. Granting the
  mic must never weaken geolocation Block. Voice call is ICE-TCP
  only (`src-tauri/src/voice_tcp.js`, byte-identical twin in Android
  `Isolation.kt`, tests/voice-call.test.mjs): UDP candidates/STUN
  stripped on desktop, TURN forced to TCP (constructor AND
  `setConfiguration`; `turns:` transport=udp stripped), no relay
  policy forced, browser AEC merged as ideal and never
  page-disableable. Android is the one exception: UDP rides the
  full tunnel, so candidate filtering there is direction-aware:
  local srflx/prflx/relay plus the local TCP host tcptype active
  candidate pass on every path (trickle included), every remote
  candidate passes (the media server's passive ICE-TCP VIP is
  type host — filtering host by type alone removed both ends of
  the only pair and was the recurring "voice connected, audio
  failed" field bug), while local UDP host / TCP passive host
  candidates and local host stats never pass. The wrapper prototype
  must not chain to the
  native RTC prototype (native constructor recoverable via
  `Object.getPrototypeOf`), and `getUserMedia` stays locked on
  `MediaDevices.prototype`, not just the instance. Default on; the
  Privacy full-block toggle (`block_voice_call`, legacy
  `blockWebrtc` ignored on load) is the explicit opt-out. Calls run
  only on a proven route or explicit Direct (Android: CONNECTED+IP
  proven or no-VPN mode) and close on route change/lock/sleep;
  Android revocation latches the old page blocked
  (`__museDeckBlockVoiceCalls`), not just close-and-reload.
  Desktop isolation configs are HMAC-signed live applies (key only
  in the init closure); boot always uses the embedded config and
  never reads a stored localStorage envelope (signed-envelope
  replay), native reassert after load is authoritative. Copy
  stays honest: Windows TCP media follows the route policy,
  macOS/Linux/Android TCP media may exit direct/tunnel by route
  and the media server sees that IP (DWYOR); embedded frames on
  macOS/Linux that miss the init script keep native WebRTC.
- Account-view bounds are clamped in Rust (`clamp_bounds`) inside the
  window and below the toolbar. Never apply a frontend-reported rect
  unclamped: that is how the account view covered the toolbar (dead
  reload) and clipped the composer.
- Dialogs: never size/center a modal with grid `place-items: center`
  or a lone `dvh` cap — that clipped the import dialog footer
  off-screen on Windows twice (v0.1.0 covered, v0.1.2 below the
  window). Keep the scrollable flex backdrop + `margin: auto`, the
  `vh`→`dvh` fallback, the JS `innerHeight` clamp in `fitModal()`,
  the explicit `fit_shell` refit on resize, and long guide content
  collapsed in `<details>`. Smoke tests must click dialogs and prove
  footer buttons are inside the viewport.

- Dependency features are load-bearing. `keyring` without
  `apple-native`/`windows-native`/`sync-secret-service` silently
  uses an in-memory mock store and the vault key dies on restart
  (v0.1.4 field bug). Audit feature flags of every dependency whose
  behaviour changes by feature (keyring, tauri, ureq tls/socks,
  dialog/opener/single-instance) and verify the claimed backend is
  in `Cargo.lock` for each OS. A feature that is off must be a
  deliberate, documented choice — never a silent mock/fallback.
- Tunnel health: wireproxy `/readyz` is an ICMP-pong signal, not
  proof of death. Only process exit drops immediately; stale pong
  is tolerated and cross-checked with a TCP exit-IP probe. Never
  reintroduce drop-on-stale-pong (v0.1.4 "dropped after ~1 minute"
  loop). Auto-reconnect stays fail-closed with a capped budget.
- Windows installer: `src-tauri/windows/installer-hooks.nsh` must
  keep closing a running Muse Deck + wireproxy (install-folder
  processes only) in PREINSTALL and PREUNINSTALL, with the
  plain-language Retry prompt as the only failure dialog. Removing
  it brings back the raw "Error opening file for writing …
  Abort/Retry/Ignore" upgrade failure (v0.1.6 field bug). The
  wireproxy sidecar stays in a Windows kill-on-close job object
  (`tunnel.rs`) and is stopped explicitly on RunEvent exit.
- **Release gate — restart persistence:** no release without a
  smoke that imports a profile, fully restarts the app, uses the
  profile again, and restarts once more. Same for settings
  (isolation, zoom, route, accounts) surviving restart.

- **Code quality gate:** `cargo fmt --check` clean and
  `cargo clippy --all-targets -- -D warnings` clean (CI enforces
  both). Fix lint findings; `#[allow(...)]` only with a written
  reason next to it. Production `unwrap()` is limited to mutex
  poisoning (a bug, not a runtime condition) and parsing
  compile-time-validated constants; everything else returns a
  user-readable error. Dead code gets deleted, not kept "for
  later". Comments explain why, not what.
- **lib.rs size:** it orchestrates Tauri state/commands and is
  large by design of the current architecture; feature logic
  belongs in its own module (store, route, tunnel, forwarder,
  isolation, leak, backup, lock, update). Splitting lib.rs
  further is known debt — do it only with a full smoke after,
  never as a drive-by during a bugfix release.

## Verify before calling anything done

```bash
npm run typecheck && npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npm run fetch:engines
npm run tauri build   # installers for your OS; CI covers all three
```

Real Google sign-in and a real provider tunnel can only be proven by the
owner with their own accounts/configs. Report exactly what is proven vs
not; never claim an installer exists before the CI/release artifact does.
