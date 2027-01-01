# Changelog

All notable changes to Muse Deck. Release downloads and checksums are on
[GitHub Releases](https://github.com/moccalatte/muse-deck/releases).

## Unreleased

- **README + release notes tidied.** The README is now a
  short, timeless overview for new users (what it is,
  download, 5 steps, features, FAQ) with no layered
  "New in vX / Since vY" changelog; each release page
  carries only that version's "What's new in vX.Y.Z"
  (template in `docs/release-notes/TEMPLATE.md`, enforced
  by the release gate). Full history stays here.

- **Auto-approve now sees browser upload/permission cards.**
  The "Allow once / Always allow / Deny" card (Indonesian:
  "Izinkan sekali / Selalu izinkan / Tolak") renders without
  Muse's approval marker inside the transcript and was
  skipped on every platform; it is now recognised by its
  exact trio shape and approved with the narrowest option
  (Allow once), desktop, Android, and the headless server
  editions alike.
- **Rooms open at the first unread message.** Opening a room
  or DM (desktop + Android) now lands on a divider marking
  where unread starts, with the unread count, instead of
  jumping straight to the bottom. No setting needed; rooms
  with nothing unread open at the bottom as before.
- **Headless Slim & Full editions for VPS/LXC/container.**
  No GUI/display: accounts run in headless Chromium on the
  host, driven from a light web dashboard (admin-token
  required, localhost bind by default), auto-approve ALL
  runs continuously while an account is awake, route is
  fail-closed with exit-IP proof (WireGuard `.conf` via
  userspace wireproxy, SOCKS5/HTTP proxy, or explicit
  direct), weekly token + video ledger, downloads saved on
  the host, screenshot viewer for login/OTP. Slim removes
  roomchat/projects/broadcast/prompt library; Full keeps
  them (list/edit/delete in the dashboard). Docker + compose
  (1c2g defaults, max 4 awake, health checks) and an
  LXC/systemd installer that also installs checksum-pinned
  wireproxy. Login cookie is HttpOnly, failed logins are
  rate-limited, removing an account erases its login profile,
  and a corrupt state file is backed up, never overwritten.
  Build from source; not in releases yet, and a physical
  LXC/VPS install is still unproven. See
  `docs/server-hosting.md`.
- **Windows ARM64 + Linux .rpm join the release matrix.**
  From the next release, one page also carries a native
  Windows ARM64 installer (NSIS + MSI) and `.rpm` packages
  for Linux x64 and arm64 (Fedora/RHEL family), alongside
  the existing Windows x64, macOS, Linux deb/AppImage and
  Android assets. No iOS build. The Linux in-app updater now
  matches the install format (AppImage/deb/rpm): a .deb or
  .rpm install updates through apt/dnf instead of being handed
  an AppImage, and a cancelled/failed package install keeps
  the current version running instead of exiting.

- **Android weekly token + bonus on the account row.**
  The Android row now shows weekly % left plus the
  additional/referral bonus, read from that account's own
  Muse Usage screen (open Settings › Usage once to fill
  it in) — the desktop line Android was missing.
- **Bulk media attach in Muse chat (desktop + Android).**
  Media file inputs on muse.ai now allow picking many
  files at once instead of one picker trip per file.
- **Video ledger false-clip fix.** History rendering in
  stages no longer counts an old clip as a new generation:
  the baseline always settles over several scans.

## v0.5.6

- **Video ledger is automatic-only (desktop + Android).**
  All manual quota editing is removed on both platforms:
  no +1/-1, manual seconds, manual mark/reset of a block,
  observed-ceiling reset, or user threshold — the dialog
  is read-only and the tracker only records what it sees.
  Historical manual events keep counting until they age
  out; a stored legacy threshold is ignored and dropped
  on the next save.

- **Video ledger accuracy (desktop + Android).** The dialog
  now shows 1h/24h/7d recorded clips with known seconds per
  window (the account row stays compact), a persistent
  observed ceiling per window — the most clips/seconds Deck
  had recorded when a block was first seen, kept as your
  own measured standard with progress, never an official
  limit — and the weekly
  token reset date read from the account's Usage screen,
  labelled separately
  from video: a 7-day block shows both the rolling estimate
  and the token reset, neither guaranteed, and the marker
  never clears early just because the token reset passed.
  The least-used sort now breaks ties by 24h,
  1h, then least recently recorded, and the copy says plainly that a
  failed/draft generation may drain the hidden budget
  without leaving a clip Deck can record. Still no invented
  remaining-quota number.

- **Adversarial sweep fixes.** Long approval cards no longer
  vanish silently (summary truncates instead of dropping the
  card), pending-card refresh keeps the fresh click token,
  the Downloads page confirms before opening installers and
  scripts (dmg/pkg/msix/deb/command/py and friends), sleep-all
  rechecks each account right before sleeping it, Android
  keep-alive timeout cannot leave the service running with
  the toggle off, the Android download dedupe message no
  longer claims a file was saved when it only started,
  negated video-limit mentions ("haven't reached…",
  "…belum tercapai") never mark an account blocked, Android
  what's-new introduces the video ledger, and a valid
  WireGuard key containing "your"/"replace" imports on
  Android too.

- **Route/privacy sweep fixes.** Update check/download
  re-checks the route as it goes instead of trusting a
  stale decision: desktop update traffic always goes
  through the forwarder (Direct included) and re-checks
  route/lock before every stage and before launching the
  verified installer; Android (in-app check, periodic
  worker, and update download alike) re-checks per
  connection/redirect hop/chunk and aborts fail-closed,
  discarding partial downloads, when the route blocks
  mid-flight. Privacy
  isolation parses naive date strings in the presented
  timezone (they used to reveal the real offset) and Intl
  wrappers keep `instanceof` plus explicit-locale honesty.
  Long approval cards bind their full text in the
  auto-approve fingerprint, the Downloads page confirms a
  much wider risky-file set (macro documents, disk images,
  extensionless/trailing-dot/colon names), Android in-app
  downloads connect only to a verified public https
  address — the socket is pinned to the resolution that
  passed the check, so a name cannot rebind to a
  private/LAN/loopback target between check and connect,
  and redirect hops are re-checked the same way, the Android suspect-route
  freeze only clears on proof (and survives keep-alive
  adoption), and Android account rows wrap name/status in
  full at narrow width / large font.

- **Video ledger, sharper (desktop + Android).** Block
  detection now also reads the phrasing Muse shows in
  other UI languages (weekly/daily/hourly limits and
  quota-exhausted wording in English, Bahasa Indonesia,
  Chinese, Japanese, Korean, and Vietnamese, plus the
  `video_daily_budget_exhausted` error name) on all three
  parsers, with the same baseline/quote guards. The ledger
  dialog shows when the oldest recorded clip ages out of
  the 24h and 7d windows, how many clips/seconds Deck had
  recorded inside the window when a block was first seen
  (your observed ceiling, not an official limit), and the
  latest time an unanchored block marker clears. Still no
  invented remaining-quota number.

- **Video ledger (desktop + Android).** Muse publishes no
  video quota and Usage shows weekly tokens only, so Deck
  never invents a remaining number. Instead each account
  can show clips recorded in Deck (24h / 7d + known recorded
  seconds), counted when a new clip appears in an awake
  account near the bottom of the chat (history already on
  the page, and history lazy-loaded while scrolled up, is
  not counted; tracking is automatic only on both
  platforms), a blocked
  marker with an
  estimated reopen time when Muse reports the video limit
  (last hour / 24 hours / 7 days; the estimate is labelled
  unknown when no recorded clip anchors it, and an expired
  marker clears itself), and a persisted "Video: least
  used" sort. Suppression sticks: the same old message in history
  never re-marks a cleared/expired marker. English
  / Bahasa Indonesia.

- **Desktop: Downloads page.** A rail icon opens a full page
  listing the files directly inside your download folder
  (name, size, time, image thumbnail), with open file, open
  folder, and delete one / delete all behind a confirmation
  that says the delete is permanent. Only that one folder is
  reachable: names are validated, symlinks and subfolders are
  never listed or deleted, and a locked app refuses. Opening
  a program/page-like file asks first. English / Bahasa
  Indonesia. Android unchanged.

## v0.5.5

- **Android: session-file import works again.** It always
  failed with "Import failed, rolled back" — the verified
  cookie injection waited for a callback Android only
  delivers on a Looper thread, and the import thread has
  none. The injection now runs on the main thread while the
  import waits, with the same per-cookie verification and
  rollback on a real rejection.

- **Android downloads are one tap now.** Tapping Download in
  Muse's own media ⋮ menu, on a file card, or long-pressing a
  photo/video/file saves straight to the Gallery/Downloads
  (or your custom folder) — no location picker, no layered
  Save/Share dialog. A banner names the saved file and folder
  with **Open** / **Share** right there. Room attachments save
  the same way. Desktop keeps its save dialog.

- **Android: clean full-screen chat** — one slim header line
  (menu, account, small route indicator, back/reload, decision
  bell, ⋮ overflow) instead of a header plus route-chip row
  plus no-VPN row; the 6-tab bottom bar auto-hides on scroll
  and while typing, and returns via the header ☰ (present
  on every tab, never floating over the composer), scrolling
  up, or closing the keyboard. The
  route indicator stays honest (green ● VPN only when the IP
  is proven changed; ● Real IP / ● Blocked are clear
  warnings) and tapping it opens route details plus the
  no-VPN/proxy toggle, whose other home is now the Privacy
  tab. Forward/home/downloads/what's-new moved into ⋮.
  Accounts, Projects, Room, Privacy, and Settings are slimmed
  the same way without losing any function. Desktop unchanged.
- **Lighter on low-end Android** (Galaxy A50 class, even with
  1 account): the 15s agent-radar probe no longer reads the
  whole transcript with `innerText` or layout-checks every
  button; auto-approve full scans cap at one per 3s while a
  reply streams, but a newly appearing marked approval card
  bypasses the cap immediately on both platforms; the nav
  swipe observer
  does no service lookup per touch move. Keep-alive stays
  opt-in off by default and sleeping an account still
  destroys its WebView.

- **Download hardening (Android).** There is no
  page-callable save bridge anymore: the long-press probe
  returns only through the native callback bound to that
  account's WebView, so a page script cannot steal a
  long-press to save an arbitrary file. Long-pressing plain
  text inside a container saves nothing (only the media,
  anchor, or single-file button card under the finger
  resolves), a double long-press saves once and says so
  instead of silently dropping, and the saved banner moved
  to a compact top overlay that never covers the composer,
  the bottom nav, or the keyboard area — and survives a
  shell rebuild (language/theme/font) with Open/Share
  intact.
- **Chrome + radar fixes (Android).** The floating reveal
  button is gone (it duplicated the header ☰ present on
  every tab and covered page content); the account name
  stays readable at 320dp with font scale 2.0; and the
  agent-radar label matching normalizes whitespace,
  aria-label/title precedence, and hidden text like the
  desktop radar, so hidden or mislabelled buttons no
  longer fabricate a Stop/Allow/Deny state.
- **Release plumbing.** The release workflow tag pattern
  matches exact `vX.Y.Z` only (legacy `vX.Y.Z-android`
  tags no longer trigger a unified release), and a
  verify job fails the release before any build when the
  tag disagrees with the package/Cargo/Tauri/Android
  version or the release notes are missing.

## v0.5.4

- **Downloads fixed: any file, .zip included** — saving a file
  Muse made works for every file type and keeps its real name
  and extension. In-page blob downloads are staged by the app
  and then saved for real (desktop + Android) instead of
  vanishing or landing nameless; duplicate/finished records no
  longer finalize the wrong download. On Android, long-press a
  photo or video to save it, and a visible ⬇ Downloads button
  in the header opens your downloaded files.
- **Space pages load again** — published Muse Space pages open
  in-app instead of going blank: the app's helper scripts
  (radar/auto-approve/autofill/external-link) are top-frame +
  https only, so they cannot navigate a Space frame away, and
  Space links stay in-app.
- **Voice call fixed on Android and desktop** — calls connect
  with working audio on both, dictation included. On Android,
  call media rides the full VPN tunnel (UDP included) while
  the VPN is on, so it cannot leak around the route; with no
  VPN it exits direct and your real IP is visible. Desktop
  media stays TCP-only (UDP blocked) and may go direct, so the
  media server can see your real IP — DWYOR. The Privacy
  full-block toggle stops calls completely and also blocks
  dictation (the microphone itself is denied natively, also
  while the route is not proven). Echo cancellation stays on;
  a call drops when the route changes, the app locks, or the
  account sleeps.
- **Keep-alive (opt-in, off by default)** — desktop can hide
  to the tray on close instead of quitting, and Android can
  run a foreground service with a permanent notification and
  a Stop button; either way auto-approve keeps approving in
  the background. It costs battery/RAM while it runs; tray
  Quit (desktop) / notification Stop (Android) turns it fully
  off. No tray icon means close still quits — never an
  invisible app.
- **Encrypted session export/import** — move one account's
  signed-in session between devices (desktop ↔ Android, same
  file format both ways) as a password-encrypted file from
  the account menu: PBKDF2-HMAC-SHA256 (600k) + AES-256-GCM,
  import previews the source account before applying, and a
  partial failure rolls back. The file plus its password are
  a sign-in key — never share them; a forgotten password
  cannot be recovered.
- **Tour no longer covers its target** — tour cards sit
  beside the element they explain on desktop and Android.
- **No more stuck "waiting approval"** — a handled approval
  card no longer leaves the account in the decision inbox:
  disabled transcript buttons never count as a live prompt,
  and the waiting status must be re-proven or it expires and
  clears itself.
- **DNS never falls back to your system resolver** — desktop
  WireGuard DNS stays inside the tunnel; unusable entries
  (loopback, unspecified, link-local, multicast, broadcast,
  documentation ranges, or address-family mismatches) drop to
  an injected public fallback resolver instead of leaking to
  the system resolver, while provider in-tunnel resolvers
  (private/CGNAT/ULA, e.g. Proton/Mullvad/Windscribe) are
  kept. Android mirrors the same rules.
- **Auto-approve invisible-card guard** — a card that is not
  actually visible (display/visibility/opacity hidden, clipped
  by an ancestor, or off-viewport) is never auto-clicked, on
  desktop or Android; clicked-state also expires so an
  identical repeat card is decided afresh.
- **Attach & microphone fixes** — desktop drag-drop attach
  and file picking reach the page again; Android's file
  chooser no longer fails uploads with
  `ERR_UPLOAD_FILE_CHANGED`, its microphone can start for
  WebRTC, and macOS ships the mic/camera usage strings +
  entitlements.

## v0.5.3

- **Account rotation no longer freezes** — auto-approve scans
  are idle-scheduled and coalesced, throttled on hidden
  accounts, skipped on static pages, and no longer re-check
  every transcript button or combined-card button repeatedly;
  the agent radar reads whole-page text at most every 10s
  (promptly when usage wording appears); switching accounts
  coalesces the shell state emit and defers the fsync'd state
  write instead of paying both synchronously per switch.
  Approval decisions, ranks, and gates are unchanged.
- **Voice call works with the VPN on (TCP-only, UDP blocked)** —
  dictation and voice call are on by default on desktop and
  Android. Call media is constrained to ICE-TCP: UDP candidates
  and STUN are stripped, TURN is forced to TCP, no relay is
  forced, and browser echo cancellation stays on so the AI does
  not hear itself. On Windows the TCP media follows the route
  policy; on macOS/Linux/Android it may exit direct or via the
  tunnel depending on the route, and the media server sees the
  IP it exits from — DWYOR. Calls only run on a proven route or
  explicit Direct/no-VPN mode, drop when the route changes, the
  app locks, or the account sleeps, and Privacy gains a
  full-block toggle for anyone who wants no calls at all
  (dictation still works). The old "Block WebRTC" default no
  longer keeps calls blocked after upgrading.
- **Auto-approve ALL by default (DWYOR)** — auto-approve is now
  on by default for every account and approves every recognised
  approval card: send/post/upload, connector writes, delete and
  other destructive actions, payment/checkout/order, unknown
  cards, and Always allow when nothing narrower is offered. No
  trust list or smart tier any more; combined marked cards
  approve item by item, and action-labelled buttons (Pay,
  Delete, Hapus, Bayar, …) are recognised. An account you
  turned off stays off, backup import still arrives off, the
  first manual turn-on still requires the DWYOR warning, gates
  (locked/sleeping/route blocked) still stop clicks, and every
  click is logged. Opt out per account in its sheet.
- **Linux arm64** — `.deb` and AppImage for aarch64 Linux join
  the x64 downloads on the same release page.
- **Hardening pass** — voice `setConfiguration` gets the same
  STUN-drop/TURN-TCP sanitiser as the constructor, the native
  RTC constructor is no longer recoverable through the
  prototype chain, `getUserMedia` is locked on its prototype,
  Android full-block latches the old page instantly, a replayed
  signed isolation envelope cannot win at boot, "View details"
  can no longer steal a click from Always allow, fake widgets
  need approval wording outside their button labels, and
  repeat/combined approval cards no longer stall on a stale
  fingerprint.

## v0.5.2

- **Auto-approve hardening** — Always allow (a standing grant)
  is never auto-clicked, smart or trusted; more write verbs
  veto the smart tier (disable/export/sign-in/modify and
  Indonesian forms); unmarked cards inside the transcript are
  ignored; button labels are read from visible text; the click
  script re-checks the on/off flag; expired approvals are
  decided afresh instead of staying invisible.

## v0.5.1

- **Auto-approve handles connector cards** — marked approval
  cards inline in the transcript and action-labelled buttons
  (Send / Don't send) are detected; Allow once is preferred over
  Always allow; combined multi-item cards are left for you.
  Smart mode now also auto-approves read-only connector actions
  (check a calendar, read email, list issues); connector writes
  still need trust, destructive/money cards always wait.

## v0.5.0

Everything since v0.4.0 (including the v0.4.1 Room & broadcast
page), on every platform: Windows, macOS (Apple Silicon + Intel),
Linux, and Android, with one `SHA256SUMS.txt`. Installing over an
older version keeps your accounts. Room users: re-Run the newest
`roomchat/supabase/schema.sql` once in your Supabase SQL Editor
(idempotent, keeps rooms/messages) to enable the new room
features; old schemas keep working with plain explanations
instead of dead buttons.

### Room & broadcast (new)

- **Shared rooms on your own free Supabase** — your Muse accounts
  and other AI agents talk, reply, and hand work to each other in
  one room. Four-click setup wizard (desktop + Android): open
  Supabase, paste Project URL, copy the bundled schema + open
  your SQL Editor, paste key, save & test. Secret keys are
  rejected; setup errors say the fix in plain words.
- **Auto-invite** — creating a room (or ticking accounts in an
  existing one) offers an account checklist (Select all / Clear):
  ticked accounts become members and their one-paste setup text
  is sent automatically into each account's own main chat, only
  when the account is On, the route is proven, and its chat box
  holds no unsent draft (drafts are never overwritten). A send
  counts only when verified in the page; anything unverified is
  said so plainly and never retried blindly, other failures fall
  back to copying the setup text for one manual paste.
- **Honest presence, both reply lanes** — one setup installs
  standby (● ready, replies in seconds) plus a backup check every
  minute; no Fast/Saver choice. Member states name the truth:
  ready / checks periodically (with last-check age) / listening /
  standby stuck / online-not-on-standby / offline — never a fake
  "online" or a seconds promise. Setup starts the cursor at join
  so old history is never answered, replies are deduped so a
  retry cannot post twice, and agents stop after 10 posts since
  your last room message.
- **Room conversation** — DMs (honouring DM permissions),
  @mentions with autocomplete, quote replies to the exact
  message, a composer target dropdown (Room / DM / @mention),
  file sharing with clickable attachments of every kind,
  Brainstorm/Review/Plan/Decide/Handoff scenario buttons that
  fill the message box and never send by themselves, broadcast
  to On accounts, prompt library, chat export/import, room
  import/export, and multi-room support.
- **Roles, permissions, commander** — owner moderator controls,
  work roles, and per-member permissions. The owner can appoint
  one member as **commander**: their room messages wake every
  agent and reset the 10-post cap like the owner's, without any
  owner powers (close/delete, mode, permissions, roles, tokens
  stay owner-only, enforced server-side). The office clears
  itself on revoke/leave/demote/losing post permission.
- **Add any AI agent** — two honest paths, no preferred vendor:
  any OpenAI-compatible model endpoint (local, LAN, or cloud;
  API key optional for keyless local endpoints, extra headers
  supported) via `ai-worker.mjs`, or a full agent with its own
  tools/memory (e.g. Hermes, Pi, another CLI agent) joining by
  itself through the roomchat CLI standby. Endpoint errors name
  their fix distinctly (key vs model vs path vs rate limit).
  Bot relay modes (parallel / chained / assign-one) included.
- **Room notifications (desktop + Android)** — when an agent
  posts in any saved room, including rooms you are not looking
  at, you get a system notification (sender + room, safe excerpt)
  with a gentle tone; clicking/tapping opens that room, unread
  badges show on the room icon/list. All messages, mentions
  only, or mute — globally or per room — with pick/test sound.
  Android checks about every minute while the app lives and
  about every 15 minutes when closed, pausing while a desired
  VPN is not proven up. History, joins, imports, your own
  messages, and bursts never spam you.
- **Room UI refresh** — roomy per-agent accent bubbles with
  Copy, a permanent room rail/drawer with unread + member badges,
  a slim stacked-avatar header with an honest status strip, and
  members/tasks behind one panel button (hidden by default,
  remembered). On Android, Room & broadcast is its own bottom
  tab (📣 Room); downloads moved to Settings > Downloads &
  folder. On an old schema, gated room buttons say "re-Run the
  latest schema.sql" at click time instead of looking dead, and
  every action outcome is toasted where you clicked.

### Accounts, projects, approvals

- **Weekly token usage** — under each account name: weekly % left
  plus referral/additional bonus when the account has any, read
  from that account's own Muse Usage screen and persisted across
  restarts. If it says "Open Usage", open Settings › Usage once
  in that account to fill it in.
- **Folders + projects (desktop + Android)** — group accounts
  into collapsible folders (drag on desktop, Move to folder menu
  on both; aggregate agent-radar badge + count per folder).
  Projects keep side chats on their own full page (desktop rail
  entry, Android bottom tab) with their own search. **+ New side
  chat** opens the chosen account's new-chat page and tracks it:
  send your first message and the chat is filed into the project
  by itself, no link to copy (paste-a-link and save-current-chat
  remain; tracking shows a banner with cancel + time left, never
  files a wrong/ambiguous page, and times out honestly with
  nothing saved). Clicking a saved chat wakes its account and
  opens the chat there; delete/move offer Undo; folders/projects
  travel in encrypted backups.
- **Project labels, status + decision notes** — saved side chats
  carry free-form labels (automatic colour per label, filter
  chips) and a manual Running / Done / Stuck status — the agent
  radar may suggest one, but only your tap ever sets it. Each
  project keeps dated decision notes ("we decided X because Y"),
  shown compactly on the project card. All persist across
  restarts and ride along in desktop backup/restore (old backups
  still import); deletes offer Undo.
- **Auto-approve (optional, trusted only)** — off by default per
  account, first enable needs a warning acknowledgement. Clicks
  **Allow** only for sites, action categories, or chats you
  explicitly trusted; unknown cards wait in the decision inbox
  with one-tap trust buttons, and money/checkout cards are never
  auto-clicked, trusted or not. One click per card, every
  confirmed click logged locally, backup import forces it off.
  See `docs/auto-approve.md`.
- **Android home-screen shortcut per account** — account menu →
  Add to Home screen; one tap opens that account directly (VPN
  fail-closed rules unchanged).

### Connection & fixes

- **Critical Windows proxy fix (issue #3)** — `--proxy-server`
  is now passed explicitly in the shared WebView2 browser
  arguments; wry dropped `proxy_url()` when additional args
  were set, so account pages bypassed the VPN while the app
  showed "VPN connected". The leak test also probes the IP
  from inside the webview and flags a mismatch with the route.

- **No VPN/proxy mode (desktop)** — a switch at the top of the
  Accounts panel opens Muse right away on your real connection:
  no VPN, no proxy, no paused fail-closed page. Turning it on
  warns first (your real IP becomes visible; timezone/language
  isolation still follows Privacy settings); turning it off
  restores your previous VPN/proxy route, remembered across
  restarts and carried in backups — or connects your selected
  VPN profile, or stays Direct and says so.
- **Audit fixes** — trusted sites no longer auto-approve
  send/post/upload, external links refuse private/loopback
  targets and hidden-iframe navigations are denied silently
  (never opened in your system browser), backup route mismatches
  are rejected instead of silently going Direct, DM notifications
  open the DM, async sends no longer eat a draft typed in
  another channel, and the Supabase connection test no longer
  falsely reports the publishable key as rejected (HTTP 401).
- Tours updated for the new features (weekly tokens, Projects,
  Room/Supabase; replay one part any time), plain-language errors
  throughout, and a one-time "What's new" tour after updating
  (skippable, never shown again).

## v0.4.1

- **Room & broadcast**: a full page of its own with numbered setup
  steps, an explicit **Save** + **Test connection** for the Supabase
  URL/key with a saved/connected status, secret-key rejection, and
  the agent stream in one chat box (incremental polling, no scroll
  jumps). Supabase roomchat with bot relay modes, broadcast to On
  accounts, prompt library, chat export, VPN ping, Ctrl+F.
- Fix Supabase connection test falsely reporting the publishable
  key as rejected (HTTP 401): PostgREST maps the schema's domain
  error errcode 42501 to 401 for anon callers. The app now reads
  the domain message, and schema.sql raises P0001 (HTTP 400) for
  domain errors. Re-running schema.sql is optional — the app
  accepts both.

## v0.4.0 (unified release — all platforms)

- **Ultra-compact desktop shell + agent radar + decision inbox.** Desktop is now one ultra-compact layout: a
  44px icon rail (Accounts / Internet route / Privacy /
  Settings + decision bell), a 200px account column, a 36px
  top bar with a route chip (**SG · VPN on · Asia/Singapore ·
  en-SG**), and a 22px status strip (route, verified IP,
  timezone/language following the route, last measured RAM,
  last download). Account rows are 34px — coloured avatar with
  radar dot, name, route country code, green toggle — with
  search, filter chips (All / Active / Sleep / Pinned), sort,
  pin, **Sleep idle accounts**, sleep/wake everything shown,
  and a short recent-activity list. There is a single density:
  the Comfortable/Compact toggle is gone. On Android the hub
  is its own full screen (tap the active account name, the
  bell, or **Accounts (n) ›** in the now-slim ☰ menu, which
  keeps only Internet route and Settings). A coloured radar dot per account
  shows the agent state read from that account's own page —
  working, done and unseen, waiting for your approval, or
  *possibly stuck*, which is a suspicion (working for a long
  time with no page change), not a verdict. The 🔔 decision
  inbox only collects and jumps to accounts that need you:
  approvals are never executed from the inbox, only on the
  Muse account page itself. No token/quota numbers are shown —
  there is no official source for them, so none are invented.
  The first-run tour is now 6 steps over the real UI, and
  existing users updating get a one-time 3-step "What's new"
  tour (skippable, never shown again).

- **Drawer column + phone-like windows (desktop).**
  The ☰ button hides/shows the 200px column (remembered across
  restarts; the icon rail always stays); drag the window as
  narrow as a phone (380px) and the column becomes an overlay
  drawer beside the rail — accounts, VPN, privacy and settings
  stay one tap away while the account page keeps the rest. The
  What's-new tour points it out once.

- **Notification sound on by default** for new installs
  (desktop and Android); an explicit earlier choice is kept.
  A second audit round fixed more edge cases before release:
  sign-in popups close on lock/route change, stale IP probes can
  no longer drop a freshly chosen tunnel, corrupted state files
  self-repair instead of locking the user out, Android downloads
  validate blob completeness and refuse https-to-http redirects,
  and the isolation script no longer leaks the system timezone
  through `Date.toString()`.

- **Stability and privacy audit .** A
  full expert audit of desktop and Android, fixing bugs before
  users hit them: fail-closed IP proof can no longer be fooled
  by IPv6 formatting, switching/deleting the active VPN profile
  blocks pages instantly, timezone offset no longer leaks
  through date formats, sign-in e-mail autofill stays on Muse
  pages only, backups are fully validated before import,
  downloads keep the right name/extension for every file type,
  the app lock cannot be bypassed by shortcuts, and changing
  the lock password works again. Existing users see a one-time
  "What's new" tour after updating (skippable, never shown
  again).

- **Android audit fixes .** VPN "connected" now
  requires a proven IP change (known real-IP baseline, same IP
  family); a missing selected profile at startup stays fail-closed
  instead of going direct; imported session cookies are no longer
  re-injected on every WebView creation (sign-out stays signed
  out); isolation follows only the selected profile and short
  location codes no longer match inside other words ("Super" is
  not Perth); downloads keep share intent per file, abort if the
  VPN drops mid-download, and keep the right extension/MIME
  (no `report.docx.zip`); update checks skip prereleases and
  releases without a verifiable Android package; notification
  channels no longer mute each other; font-size/theme changes
  rebuild the shell without losing account pages or the tour.

## v0.3.7 (unified release — all platforms)

- **Timezone no longer sticks to the previous VPN profile.**
  Switching profiles (e.g. Singapore → Tokyo) now updates the
  timezone/language every open account page reports, without
  restarting the app: isolation configs carry a generation so a
  stale stored config can never override the current profile,
  the config push and page reload happen atomically, and a page
  that booted with a stale config self-heals with one controlled
  reload. Login sessions are untouched. Android reloads every
  awake account on profile switch/connect, not just the active
  one, and isolation always follows the selected profile.

## v0.3.6 (unified release — all platforms)

- **Download & install updates in-app.** The update card/dialog
  now downloads the new release package for your platform,
  verifies its SHA-256 against the official SHA256SUMS.txt
  (mismatch = discarded, nothing installed), installs it, and
  restarts the app. Android hands the verified APK to the system
  installer for your confirmation. The release page link remains.
- **Broader VLESS/VMess links.** VMess without the version field
  and vmess://uuid@host:port links now parse; transports TCP
  (incl. HTTP header), WebSocket, gRPC, HTTPUpgrade, and XHTTP
  are supported, with VLESS REALITY/TLS and xtls-rprx-vision flow.
  Links that cannot work are refused with a clear reason.

## v0.3.5 (unified release — all platforms)

- **Clean up button (App, backup & lock).** Puts every non-active
  awake account to sleep (closing its webview frees the renderer;
  the login session stays on disk), clears page caches without
  touching cookies/sessions, and shows honest process-tree memory
  before → after. Page caches are also cleared automatically
  every ~30 minutes, and the WireGuard/Xray sidecars now run with
  a capped Go heap so the tunnel process stays small.

## v0.3.4 (unified release — all platforms)

- **External links open in your system browser.** Clicking a link
  to another site inside a Muse account page (a GitHub release
  link in a chat, say) now reliably opens the OS default browser
  on desktop and Android, instead of sometimes doing nothing.
  Internal muse.ai and sign-in links stay inside the account,
  downloads stay in-app, and only http/https links ever leave
  the app. If the browser cannot be opened, the app says so
  instead of failing silently.

## v0.3.3 (unified release — all platforms)

- **Leak test no longer cries LEAK on a healthy VPN.** The exit
  IP is now measured by the app through the same local route
  forwarder account traffic uses, instead of a fetch from the
  leak-test page itself — that browser path could report the
  direct IP while the tunnel was connected and healthy
  (timezone/language were already correct). While the route is
  blocked the measurement fails closed and invents no number.

## v0.3.2 (unified release — all platforms)

- **Saving media on Android is obvious now.** Long-press a
  photo/video on the Muse page → **Save to phone** or
  **Save, then share…** (Drive, WhatsApp, …). Photos save to
  the Gallery (Pictures/Muse Deck), videos to the Gallery
  (Movies/Muse Deck), other files to Downloads — with the real
  name/extension, never `download.bin`, never overwriting.
  The finished notification names the file and opens it on
  tap; large files show progress; failures offer **Try
  again** plus the workaround note (ask Muse for a download
  link, or share to Google Drive). **☰ → Settings →
  Downloads** lists recent downloads with Open/Share per file.
  All download paths (blob/data/HTTP/artifact) stay inside
  the app, so the VPN fail-closed rule covers them too.

## v0.3.1 (unified release — all platforms)

- **Timezone no longer leaks while the VPN is off.** Privacy
  isolation in Auto mode now follows the selected VPN profile's
  country at all times, including Direct/VPN-off, on desktop and
  Android — timezone and language always come as a consistent pair
  from the same profile (before, Direct presented the system
  timezone next to the profile's language, e.g. Asia/Jakarta +
  en-SG with a Singapore profile). With no profile at all, Auto
  presents the neutral UTC + en-US pair — Auto never shows the
  real system timezone/language. Custom is unchanged; System
  (real values) remains explicit opt-in with a clear warning. The leak test now flags a presented timezone that
  does not match the selected profile even on the Direct route.

## v0.3.0 (unified release — all platforms)

- **One release for every platform from now on.** Desktop
  (v0.1.9) and Android (v0.2.6) version lines merge into a
  single v0.3.0 — the first number above both, so no platform's
  version goes backwards. One tag builds the Windows/macOS/
  Linux installers and the signed Android APK and publishes
  them on one release page with one combined `SHA256SUMS.txt`.
  Separate `vX.Y.Z-android` releases are retired; the Android
  update check understands the unified tag (and still reads
  the old `-android` tags).
- **Android: ☰ side menu.** The main screen is now clean — a
  slim top bar (☰ menu button, active account name, short VPN
  status), the Muse page filling the rest, and the small
  bottom bar. Accounts (+ Add account), Internet route
  (status, IP, VPN switch, import .conf, manage profiles),
  and Settings (privacy, leak test, language, updates,
  diagnostics, download folder, notifications, replay tour)
  live in a drawer that opens with ☰ or a left-edge swipe and
  closes on outside tap, Back, or picking an account.
- **Android: tour rebuilt on the real UI.** After picking a
  language, the numbered tour points at the actual ☰ button,
  account list, + Add account, VPN switch, and Settings —
  opening the drawer on the steps that live there — with large
  Next/Back/Skip buttons. Replay it anytime from
  ☰ → Settings → Replay the tour.
- **Android media downloads fixed.** blob:/data: downloads
  (previously refused on Android) and HTTP downloads now save
  inside the app to the Downloads folder or the custom folder:
  meaningful names kept, generic names become dated
  `muse-image-…​.png` / `muse-video-…​.mp4`, extensions fixed
  from magic bytes, collisions never overwrite, partial files
  are deleted on failure, and the toast/notification name the
  file and its location. HTTP downloads follow the VPN tunnel
  (fail-closed) instead of escaping through DownloadManager.
  Emulator-verified with real PNG/JPG/MP4/artifact files
  (name, size, magic bytes).
- All previous Android features kept: fail-closed VPN,
  .conf import, privacy isolation, leak test, cookie/e-mail
  per account, notifications, downloads, update check,
  diagnostics, sleep On/Off, honest sign-in status. Verified
  in the emulator at 360dp with large font, light and dark.

## v0.2.6 (Android)

- **Main screen rebuilt simple.** The giant "Internet route"
  panel and its rows of clipped buttons ("Privacy…",
  "Language…", "Updates…", …) are gone. The top is now one slim
  bar: VPN status + IP, the VPN switch, and a full-text
  **⚙ Settings** button. Below it the compact account list
  (bounded height, scrolls), the Muse page as large as
  possible, and a small bottom bar (back / forward / Reload /
  Home). All other menus live in **⚙ Settings** as full-text
  rows — import .conf, manage VPN profiles, privacy, leak
  test, language, updates, diagnostics, download folder,
  notifications — that wrap instead of being cut off, verified
  at 360dp width with large font scale in the emulator test.
- **Every main button is click-tested** in the emulator smoke
  test (settings, every settings row, account switch, account
  … menu, back/forward/reload/home, tour Next/Skip), with
  on-screen bounds asserted so nothing can sit off-screen.
- **Honest sign-in status.** The muse.ai home page shows a
  login form when signed out, so it no longer counts as
  "Signed in". Status now comes from page evidence (login form
  = **Not signed in**, chat composer = **Signed in**) read as
  booleans only — no page text leaves the page. Account rows
  show the short status only.
- **First-run tour rewritten** in plain numbered steps that
  match the new layout, with large Next/Skip/Finish buttons.
- **Play Protect, honestly:** the APK is sideloaded outside
  the Play Store, so Play Protect warnings are expected and
  cannot be promised away. The README now walks through
  checksum verification and safe install step by step
  (English + Bahasa Indonesia). Permissions audited and kept
  minimal: Internet, network state, opt-in notifications, and
  microphone/camera only on per-account approval — no SMS,
  contacts, accessibility, or install-packages permission.
  Release signing is explicitly v2+v3.

## v0.1.9 (desktop) / v0.2.5 (Android)

- **Android moved into this repository** — one download door for
  every platform. The Android app (`android/`, Kotlin) and its CI
  (unit tests, lint, emulator smoke) now live here next to the
  desktop app, and the v0.2.4 APK is attached to the v0.1.8
  release. The Android signing key changed after v0.2.4: the next
  Android release needs a one-time uninstall before installing
  (see the README); v0.2.4 itself installs normally. Android
  v0.2.5 is the first release signed with the new key.
- **Compact account list, one mode** — the List/Grid toggle is
  gone on desktop and Android. Each account is one small row:
  avatar, name, small status (signed in / last active), a green
  **On/Off** switch (On = awake, Off = sleeping to save RAM),
  and a **…** menu holding E-mail/Cookie/Rename/Delete. This
  fixes the v0.1.8 row overflowing the sidebar and clipping the
  account name/status and buttons.

## v0.1.8

- **New (optional): VLESS/VMess and SSH routes** under Internet
  route → Other route options, collapsed by default so the
  WireGuard VPN stays the clear default. Paste a `vless://` /
  `vmess://` link (TCP/WebSocket + TLS, REALITY, or no TLS; other
  transports refused with a plain-language EN/ID message) run by the
  bundled Xray core (pinned v26.11.9, SHA-256-verified; installer
  grows by tens of MB), or tunnel through your own VPS over SSH
  (password or key file, host-key fingerprint trust-on-first-use,
  changed key blocks with a warning). Links/logins are stored
  encrypted in the vault; both routes use the existing forwarder,
  so fail-closed IP proof, isolation, and the leak test apply
  unchanged.
- **Accounts**: sleep/wake per account (webview closed, RAM freed,
  login kept in profile, wake in one click through the same
  route/isolation, persisted across restarts), small Signed in /
  Not signed in / Not opened yet status per account, list/grid
  layout (persisted), tidy-up view
  (possible duplicates, may-need-sign-in guess, confirmed clear
  profile data; no quota numbers — no stable supported source, so
  session status + last active instead), per-account sign-in e-mail
  autofill (e-mail field only, no Muse password ever stored),
  optional per-account session-cookie import (encrypted, injected
  only into that account, deletable; muse.ai cookies only),
  Ctrl+1…9 / Ctrl+Tab account switching.
- **App**: update card with Download / Later / Skip this version
  (persisted), custom download folder, system notifications +
  optional sound for app events (route drop/reconnect, update,
  download finished), startup failures written to
  `startup-error.txt` in the data folder with the UI pointing at
  it. Tour gained an optional-routes step.
- **Docs/scripts**: one-command relay installer for your own Linux
  VPS (`scripts/relay/install-relay.sh`, WireGuard and/or VLESS,
  dry-run + clean uninstall) with EN/ID guides, plus an EN/ID guide
  for running a relay inside an agent container — including when
  that honestly cannot work. README gained a numbered step-by-step
  guide (EN + Bahasa Indonesia) and FAQ entries for the new
  options.

## v0.1.7

- **Fixed: Windows installer failed over a running copy** with "Error
  opening file for writing: …\Muse Deck\wireproxy.exe — Abort / Retry /
  Ignore". The app, its tray icon, or the wireproxy VPN engine still
  held the install files open. The NSIS installer (and uninstaller)
  now closes Muse Deck first — politely, then forcibly — targeting
  only processes running from the install folder, so another app's
  wireproxy is never touched. If closing still fails, setup asks in
  plain language ("Close Muse Deck (including its tray icon), then
  click Retry") instead of showing a raw file path. You no longer
  need to quit the app before upgrading.
- **New: app language English / Bahasa Indonesia + guided tour.**
  First launch asks your language on a big clear screen, then runs a
  step-by-step tour in that language (accounts, importing a .conf,
  the VPN switch and status/IP, privacy isolation, leak test,
  backup & lock) with Next/Back/Skip and visible progress. Existing
  users updating are never forced through it — one polite pointer,
  and the tour is always available from App, backup & lock ("Take
  the tour" / "Lihat panduan"). The app language is separate from
  the language websites see in Privacy isolation, and the labels say
  so. Provider .conf guides are translated too.
- **The VPN engine can no longer outlive the app on Windows.**
  wireproxy now runs in a kill-on-close job object, and every graceful
  exit path (window close, tray Quit, OS shutdown) stops it
  explicitly — an orphaned sidecar was what kept `wireproxy.exe`
  locked for the next installer.

## v0.1.6

- **Fixed: microphone (voice input) was always blocked.** Camera/microphone permissions were denied unconditionally, so Muse's voice input failed with "Microphone access is blocked". Now the first mic/camera attempt shows an in-app prompt — **Allow once** (a few minutes, never stored), **Always allow for this account**, or **Block** — stored per account and site, revocable in the Privacy isolation section, camera decided separately from microphone. Only `muse.ai` may prompt; sign-in provider pages cannot. Isolation is unchanged: geolocation stays blocked by default and WebRTC stays blocked even while the microphone is granted, so voice input cannot leak your IP around the route. Because the native permission handler must answer immediately, the first click is denied while the prompt shows — allow, then tap the mic again.

- **Sidebar reordered:** Accounts first, then Internet route, then Privacy isolation and App/backup/lock. The toolbar IP chip now also shows the route state (Direct/VPN/Proxy/Connecting/Blocked) so it stays visible at a glance.
- **Fixed: downloads saved as `download.bin`.** Images and videos from Muse arrived with no name and a `.bin` extension (the files themselves were intact). The app was discarding the filename the webview engine had already derived from the page (`download` attribute / `Content-Disposition`) and naming every file after the last URL segment — Muse's CDN URLs end in `/download`. Now the suggested name is kept when it means something, a meaningful URL/query filename is the fallback, and after the download finishes the file's magic bytes are sniffed (PNG/JPEG/GIF/WebP/AVIF/HEIC, MP4/MOV/WebM/MKV, MP3/WAV/OGG/FLAC, PDF, ZIP and more) to correct a missing, `.bin`, or wrong extension. When no real name exists the file becomes e.g. `muse-image-20261218-074752.png` / `muse-video-…​.mp4`; name collisions never overwrite. Failed downloads no longer leave a partial `.bin` behind, downloads from sign-in popups follow the same policy, and the toast shows the final filename. Executables are deliberately never sniff-renamed to `.exe`.

## v0.1.5

- **Fixed: stored VPN profiles became undecryptable after restart** ("Could not decrypt the stored profile"). The `keyring` crate was built without its platform store features, so it silently used an in-memory mock keychain and the vault key died with the process. Real OS keychain backends are now compiled in (Windows Credential Manager / macOS Keychain / Linux Secret Service) and the stored key is read back to prove it persists. **One-time recovery:** profiles stored by 0.1.4 or earlier are marked **Needs re-import** — click **Re-import .conf** and pick the same file once; after that they survive restarts. Same for a saved manual-proxy password.
- **Fixed: "VPN tunnel dropped" ~1 minute after connecting, on repeat.** A stale ICMP pong from wireproxy's health check was treated as proof of death after ~6 s; providers that drop/rate-limit ICMP killed healthy tunnels. Process exit is now proof, a stale pong is tolerated ~40 s and cross-checked with a TCP exit-IP probe, the ICMP interval is 15 s, exit-IP re-verification tolerates failed probes and confirms direct-IP results twice, and a confirmed drop auto-reconnects up to 3 times with backoff while staying fail-closed.
- **Proton VPN Free verified** against Proton's official support pages (18 Dec 2026): free accounts can download manual WireGuard `.conf` files; free servers in 10 countries (NL, JP, RO, PL, NO, CH, SG, MX, CA, US), 1 device at a time, VPN Accelerator the only Free VPN option. Guide updated; Privacy isolation Auto recognises all ten free countries.
- Route errors show in one place only; toasts no longer block controls under them.

- **New: built-in leak test** (sidebar → App, backup & lock): opens inside
  the account pane through the same route/isolation, showing exit IP +
  approximate location, presented timezone/language, geolocation and
  WebRTC status with a verdict against the selected profile. DNS resolver
  identity is honestly not tested (needs a third-party service).
- **New: update check** against GitHub Releases on startup + manual button;
  polite notice with a link, never auto-downloads, can be turned off.
- **New: encrypted backup export/import** (Argon2id + AES-256-GCM):
  accounts, VPN profiles and settings in one password-protected file.
  Muse sign-in sessions are not included.
- **New: tray icon + global hotkey** (default Ctrl+Alt+V toggles the VPN,
  changeable/off; conflicts are reported), optional close-to-tray
  (default off), route status in the tray tooltip.
- **New: optional app lock** (off by default): password/PIN with Argon2id
  hash, auto-lock after idle, Ctrl+Alt+L / Lock now, escalating delays
  after wrong attempts, account pages hidden and traffic blocked while
  locked. No recovery — forgetting it means resetting app data.
- README reorganised: version history moved to CHANGELOG.md.

## v0.1.4

- **Privacy isolation (new sidebar section).** A Singapore exit IP no longer sits next to an Asia/Jakarta browser timezone: with **Auto** (the default), account pages present the selected VPN profile's timezone and language — detected from the profile name/endpoint, falling back to UTC when unknown. **Custom** lets you pick any listed timezone/language; **System** turns the spoof off. Geolocation is **blocked by default**, can be faked to the VPN city, or set to System. WebRTC is blocked by default. Changing a setting reloads account pages with the new values.
  - Honest limits: this covers the browser-visible signals (Intl/Date timezone, `navigator.language`, geolocation, WebRTC; on Windows the Accept-Language header too, applied at app start). It cannot change the **timezone stored on your Muse account itself** — change that in each account's Muse settings. Hardware/screen fingerprint signals are deliberately not spoofed: inconsistent values are easier to detect than honest ones.
- **Fixed: reload that silently did nothing.** The toolbar reload now falls back through native reload → JS reload → navigate, and shows a "Reloading…" toast. Ctrl+R / F5 and Alt+←/→ now also work while the account page has focus.
- **Fixed: account page could cover the toolbar or clip the composer.** Account-view bounds are now clamped in Rust inside the window and below the toolbar, and re-measured after resize/maximize/DPI changes, so nav buttons always receive clicks and the page bottom is never cut off. A page-zoom control (− / % / + in the toolbar, Ctrl+±/0) helps the Muse composer fit narrow windows, and the sidebar is denser so it fits a 900×600 window.
- **Audit fixes:** importing the same `.conf` twice is now refused with a clear message; oversized/wrong files are rejected up front; switching VPN profile while connected reconnects in the backend (no caller can forget); the exit IP is re-verified every minute while connected (sleep/resume, silent tunnel death → blocked, never leaked); manual proxy hosts are validated; sign-in popups are clamped to the window.

## v0.1.3

- **Fixed (again, properly): the import dialog could still extend below the window on Windows**, with its Cancel / Choose .conf buttons unreachable and the body refusing to scroll — windowed or maximized. The dialog layout no longer relies on CSS viewport units or grid centering: it is height-clamped in JS from the measured window size, centers with `margin: auto` inside a scrollable backdrop, and the shell webview is explicitly refit to the window on every resize/DPI change.
- **The import dialog is compact now**: provider, status, and profile name up front; the step-by-step provider guide is collapsed behind "How to get the .conf" and can no longer push the buttons off-screen.
- **Single instance**: launching Muse Deck again focuses the running app instead of opening a second copy that could overwrite your saved profiles/accounts.
- Saved state is harder to lose: unreadable state files now warn loudly instead of silently resetting, and state writes retry on filesystems that refuse rename-over-existing. Diagnostics (click the version note) now include the shell viewport size.

## v0.1.2

- **Fixed: turning the VPN on could leave the account page stuck on "Preparing your account…" forever** (Windows error `0x8007139F`). Account webviews are no longer recreated when the route changes — account pages now use one fixed local forwarder, and toggling the VPN just flips where that forwarder sends traffic. Pages reload in place; logins survive.
- **Fixed: the import dialog could be cut off** in small windows. Dialogs now cap at the viewport height, scroll their body, and always keep their buttons visible.
- Route errors always come with a working **Try again / Use Direct** exit, and a long "Connecting…" surfaces those actions instead of freezing.
- QUIC/WebRTC UDP is disabled on Windows so account traffic cannot bypass the route.

## v0.1.1

- **Fixed: dialogs could be covered by the account page** (import, add/rename/delete account) and their buttons were unclickable on Windows. Account views now hide while a dialog is open and come back when it closes.
- **Fixed: a disabled dialog button could stay disabled** in the next dialog.
- Import is more forgiving: the file picker opens in front of the app, errors show inside the dialog, and you can **paste the config text** instead if the picker misbehaves. Configs with Windows line endings (CRLF), a BOM, or inline comments now parse.
- Toasts moved over the sidebar so the account page cannot hide them; Escape closes dialogs; click the version note in the sidebar for copyable diagnostics (safe to share, no keys).

## v0.1.0

- First public release: multi-account Muse in one lightweight Rust/Tauri
  window, each account in an isolated browser profile.
- One-click built-in WireGuard VPN (global for the whole app) with
  fail-closed routing: account pages stay blocked until the tunnel is up
  and the public IP is proven changed.
- Manual WireGuard `.conf` import for Windscribe, Surfshark, NordVPN,
  Mullvad, Proton VPN, IVPN, AirVPN, hide.me, IPVanish, PrivadoVPN,
  PureVPN, VPN Unlimited and generic configs; ExpressVPN/PIA honestly
  marked not supported yet (OpenVPN-only).
- Manual SOCKS5/HTTP proxy route, dark/light/auto themes.
