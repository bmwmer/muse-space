# QA bug ledger — Muse Deck

Permanent ledger (qa_fix_loop, hardened 2026-12-30). Every
confirmed bug at Standard/Exhaustive tier and every escaped
bug gets an entry: date, surface, severity, reproduction,
root cause, fix reference, regression, status. Closed
entries are never deleted. Charters read this file first;
Exhaustive/release runs re-run the regression scenarios for
touched and critical surfaces. Verify note:
`docs/verify.md` (critical-surface checklist + gates).

## 2027-01-01 — Auto-approve ignored ID browser-upload card (user report)

- Surface: auto-approve, all platforms. Severity: high
  (main-flow approval stalls). Report: card "Izinkan
  sekali / Selalu izinkan / Tolak" for a browser upload
  never auto-approved. Root cause: that card renders
  unmarked (no hatch-inline-approval-card testid) inside
  the role=log transcript; the finder skipped unmarked
  transcript buttons outright, prose context lacked
  izin/unggah/upload, and the headless server finder only
  knew exact Allow/Izinkan labels beside no marked roots.
- Fix: exact permission-trio shape (one allow-once + one
  always + one deny, no plain/action buttons) recognised
  in transcript with upload/izin prose or a site, clicking
  allow-once; textContent-only pre-filter keeps the perf
  budget; server finder/decide same trio ID/EN.
- Regression: auto-approve-finder check 25 (trio ID/EN +
  fake guards), server-headless trio checks, perf suite.
  Status: fixed, unreleased; live card on device unproven.

## 2027-01-01 — Room opened at the bottom, not first unread (user report)

- Surface: room/DM open, desktop + Android. Severity:
  medium (main-flow reading position). Report: opening a
  room never landed on the unread section and no setting
  existed. Root cause: unread was only a badge count; no
  seen watermark on desktop, no divider/landing anywhere.
- Fix: per-channel seen watermark + per-peer DM unread
  (desktop parity with Android), capture on every open
  transition (switch, channel, notification, tab/focus
  return, re-tap) before mark-read clears it, divider with
  count (999+ at cap, earlier-window copy), landing scroll
  + pill back down, pending expires when unplaceable or
  window slides past. Verifier fresh-context found 3 major
  (live-read watermark, capture clobber, Android tab
  return) + mediums — all fixed pre-commit.
- Regression: tests/room-unread-marker.test.mjs (plan/
  capture/ingest vectors) + RoomNotifyTest twin vectors.
  Status: fixed, unreleased; physical device unproven.

## 2027-01-01 — Android token info missing, bulk attach, video false clip (escaped, basic)

- Surface: Android account row + composer attach +
  desktop/Android video ledger. Severity: high (status
  honesty + main-flow attach). Owner screenshot: Android
  row had no weekly-token/reward line although tour +
  announcement promised it (desktop-only probe/store/row
  was never ported — why-missed: copy parity was checked,
  feature parity per platform was not; charter now: every
  promised row line proven on both platforms); attaching
  media in Muse chat was one picker trip per file
  (composer input single-mode; room bulk attach existed,
  chat attach was never swept); video counted 1 clip
  (5s) for an account with no generation that week.
- Video root cause: baseline settle only re-seeded when
  the first scan was EMPTY. History rendering in stages
  (partial first scan, older clip surfacing near the
  bottom on the next scan) read as a fresh generation.
  Fix: baseline always settles — Android two seed scans,
  desktop three — on first scan and chat switch, empty
  or not. Regression: Kotlin `riwayat render bertahap
  tidak terhitung baru`, desktop partial-history case in
  tests/video-ledger.test.mjs.
- Attach fix: shared multi-attach snippet (identical
  twins, tests/multi-attach.test.mjs) arms `multiple`
  on media file inputs on muse.ai only before the
  picker opens; Android FileChooser native belt allows
  many for a media accept list. Specific document
  inputs stay single.
- Status: fixed in tree, unreleased; physical A50 +
  real Usage screen wording unproven.

## 2026-12-31 — Video ledger accuracy round (unreleased)

- Surface: desktop + Android video dialog/row/sort, Usage
  probe, persisted ledger + backup. Tier: Standard→
  Exhaustive for this surface. Research concepts only
  (gateway clip timestamps, multilingual limit text,
  seconds-based weekly budget reports, no official
  remaining source); all code original.
- Added: 1h burst count + known seconds 1h/24h/7d in the
  dialog (row stays compact 24h/7d, always visible);
  persistent observed ceiling per window (max clips/
  seconds at first block sighting + when, progress vs
  current recorded, manual reset, strict sanitize on
  load/backup import); weekly TOKEN reset date parsed
  EN/ID from the probed Usage screen (shared
  WEEKLY_RESET_VECTORS on TS + desktop probe + Android
  probe; ambiguous numeric, past, impossible and >8d
  dates rejected; year rollover handled; desktop token
  nonce-gated, Android shape-gated tail scan), shown
  separately from video, 168h block shows BOTH rolling
  and token-reset estimates with neither guaranteed and
  marker expiry unchanged (rolling/manual only —
  fail-safe); sort blocked-last then count7/count24/
  count1/least-recently-recorded, persisted, both
  platforms; manual +1 optional seconds 1..3600 with
  EN/ID validation.
- Adversarial audit: no draft/failed detection parser
  added (no proven DOM vectors) — copy now states a
  failed/draft generation may drain the hidden budget
  unrecorded and manual correction is the remedy.
  Self-verifier findings fixed: ceiling progress showed
  a fake "now 0s" when current seconds unknown; both-
  estimates line substituted latest-until for an unknown
  rolling estimate; date-only reset displayed as exact
  midnight. Fresh-context verifier subagent unavailable
  at this depth — adversarial pass was in-context plus
  shared-vector/contract tests; named as a limit.
- Regression: tests/video-ledger-accuracy.test.mjs (7
  checks, 24 shared reset vectors x3 parsers), Rust
  video_ledger accuracy test, Kotlin VideoLedgerTest
  accuracy + sort-chain tests, updated usage-token /
  Android payload-shape pins.
- Also fixed two pre-existing stale contract pins at
  2bf4a2b (verified red on clean HEAD): download slice
  window too short for the fail-closed gate, auto-approve
  pin still expecting `vpnState.blocked` after the gate
  strengthened to `routeTrafficBlocked()`; plus a stale
  Kotlin UpdateCheckTest still feeding example.com asset
  URLs after the trusted-release-URL gate (red at 2bf4a2b,
  Android CI unit tests), and a Rust test struct literal
  missing the two new ledger fields (clippy --all-targets).
- Known limits: live Usage reset wording/date format and
  live block wording unproven on a real account; physical
  desktop/A50 proof owed; cross-device ledgers diverge.
- Status: in tree, unreleased (no tag/release per owner).

## 2026-12-31 — Video detection adversarial round 2 (FP/FN sweep)

- Surface: desktop radar probe + native ledger, Android
  probe + VideoSeenTracker, shared parser. Severity: high
  (count/block wrong in ordinary long chats).
- Confirmed at fe8d0ed (fresh verifier, VM-reproduced):
  desktop poll starved at >30 videos (pending cap filled
  with seen history, oldest-first scan) and missed clips
  past the first 100; async history after an empty skeleton
  baseline counted/marked; Android near-bottom true for a
  non-scrollable document / viewport history clip; scroll
  judged at scan time not first sight (both directions);
  block phrase vanish+return re-marked (baseline lowered);
  composer draft, hidden template text, negated mention,
  cross-sentence match and dialog-in-body double count
  marked blocks; native 10s same-duration dedupe ate
  genuine batch clips; desktop flood recorded 20; parser
  divergence desktop body vs dialog/TS/Android (hit your,
  melebihi, batas pembuatan, limit video, last 1 day/week,
  bare 24 jam), multi-window flip-flop / aggregate count;
  suppression global vs per-chat counts; signed-URL
  rotation recounted, 0x0 fingerprint deduped genuine
  clips; Android no-anchor estimate invented since+window,
  expiry without suppression, shorter window shortened a
  longer block; 32-bit clip/path hash.
- Fix: newest-100 poll + unseen-only queue; empty-baseline
  settle re-seed (desktop 2, Android 1); Android
  scrollable-container decides near-bottom, viewport only
  when nothing scrolls; first-sight scroll decision both
  platforms (scrolled-up fresh seeds); per-window
  high-water block counts, longest window reported once;
  composer/hidden/dialog subtraction, negation guard,
  word-boundary limit phrases, one parser spec + shared
  vectors (38) on TS/desktop/Android; desktop flood guard
  + max 2/scan like Android; native duration dedupe
  removed; suppression scoped by chat path (desktop signal
  carries path hash, legacy parses); remount dedupe any
  src with real dimensions + 0.1s duration, fingerprint
  refreshed while present; Android estimate unknown
  without anchor, expiry into suppression, longest block
  kept; Android 64-bit clip/path hash, count cap 999.
  Copy now qualifies uploaded/previewed videos may count.
- Known limits: full quoted block sentence in chat still
  marks (indistinguishable); genuine clip/block during
  empty-baseline settle seeds; batch >2/scan remainder
  seeds, flood >5 records zero; identical
  duration+dimensions clip after original unmount dedupes
  as remount; live Muse block wording unproven; sleeping /
  background accounts record nothing; cross-device ledgers
  diverge. Physical A50/desktop proof still owed.
- Regression: tests/video-ledger.test.mjs (17 checks),
  tests/video-ledger-android.test.mjs (21), Kotlin
  VideoLedgerTest (window switch, same-scan block wins,
  signed remount), Rust video_ledger/radar unit tests.
- Status: fixed in tree, unreleased; live-account proof owed.

## 2026-12-31 — Video ledger (desktop + Android present): honest counts, verifier round

- Surface: desktop account row/modal/sort, radar probe,
  persisted state + backup; Android twin present in tree
  with the same rules. Severity: feature; main risk is a
  dishonest number, so copy is pinned by test
  ("recorded in Deck, not remaining quota" EN/ID, auto-record
  limits qualified: awake + near bottom only).
- Design: no published video quota exists to read (Usage =
  weekly tokens; block message names a rolling window), so
  the ledger counts clips the probe saw appear after a
  baseline, manual +/- corrections, a block marker from the
  EN/ID limit phrase (nearest window to the limit wording;
  shared `VIDEO_BLOCK_VECTORS` for TS parser + probe +
  Android twin), user-set 7d threshold (default none, warns
  at >=), least-used sort (unblocked, then 7d asc, pinned
  still top, persisted).
- Verifier findings fixed (desktop): C1 block estimate
  anchors at the sighting (clips at/before `since` only,
  manual corrections never extend; no anchor = unknown
  estimate, marker expires by since+window and auto-clears
  into suppression, expired-only row hides). C2 probe
  baselines block-phrase counts on first scan / chat switch
  / reload — history and quotes never mark; only a count
  increase or a dialog/alert appearing after baseline
  reports, carrying the count; manual reset persists
  suppression (window+count) so the same history phrase
  never re-marks, a new occurrence does. C3 clips keyed by
  src only (duration updates never recount), scrolled-up
  lazy history seeds only, blob remount dedupes by
  duration+dimensions when the original element is gone.
  C4 video signals carry a per-webview nonce from the
  init-script closure (page JS cannot forge by navigating
  to a guessed path; status/usage tokens stay nonce-free),
  native rate limit 20 clips/h + 6 blocks/h per account,
  locked app rejects, 10s same-duration dedupe. I1 nearest
  window + past day/week, seminggu/sehari/1 hari variants.
  I2 threshold >=, duration cap 3600s, no-anchor estimate
  unknown, sort persists, ID row labels 24j/7hari. I3
  per-field tolerant ledger deserialize (one corrupt field
  or event never nukes state). I4 short row line + sort
  select fits its label. I5 what's-new 0.5.6. I6 sleep-all
  busy recheck by account id set, not count. I7 snapshot
  sends summary + newest 10, never the full ledger. I8
  ready-clip queue drains on a 400ms timer and survives a
  chat switch. Minor: no fake (0s), date in reopen
  estimate, Enter saves threshold, modal focus/input kept
  across re-renders.
- Known limits (unproven on a live account): a genuinely
  new clip appearing while scrolled up seeds instead of
  recording (manual +1 corrects); two real blob clips with
  identical duration+dimensions where the first unmounted
  within 10 min dedupe as a remount; a reused src dedupes
  away; block wording Muse actually ships may differ from
  the parser variants; sleeping accounts record nothing.
- Regression: tests/video-ledger.test.mjs (13 checks: pure
  logic, shared vectors through TS + probe VM, baseline
  phrase silence, count-increase/dialog report, scroll
  guard, blob remount, drain/chat-switch queue, wiring) +
  Rust unit tests in video_ledger.rs / radar.rs (expiry,
  suppression, corrupt fields, rate limit, nonce shape).
- Status: in tree, unreleased; live-account proof owed.

## 2026-12-30 — Downloads page lock race + thumbnail resource bounds (pre-handover, adversarial round)

- Surface: desktop Downloads page (new). Severity: medium
  (page could wedge; memory growth while scrolling).
- Repro: lock the app while the download list is loading,
  then unlock — every Downloads action stayed disabled
  (busy flag never cleared because the lock invalidated the
  load sequence and the finally-block only cleared busy for
  the current sequence). Separately, each re-render left the
  thumbnail IntersectionObserver holding detached rows, and
  the thumbnail data-URL cache grew without bound while
  scrolling a large folder.
- Root cause: sequence-guard and busy-flag cleanup were
  coupled; observer/cache lifetimes were not tied to the
  render that created the rows.
- Fix: busy always clears in the load finally-block; a
  delete finishing after lock re-clears instead of
  repopulating names behind the lock screen and
  renderDownloads renders nothing file-shaped while locked;
  the observer disconnects on every re-render; the thumbnail
  cache is capped at 120 entries (oldest evicted).
- Regression: tests/downloads-manager.test.mjs pins the
  busy/observer/cache guards; download_files.rs unit tests
  cover traversal/symlink/delete/thumbnail rules.
- Status: fixed in tree before first handover; physical
  desktop proof still owed (see docs/verify.md gate).

## 2026-12-30 — Android session import always rolled back (escaped, basic)

- Surface: Android session-file import. Severity: high
  (main flow, every import).
- Repro: import a valid session file into an awake account;
  after the confirm, always "Impor gagal, dikembalikan /
  Cookie file sesi tidak bisa disuntikkan ke akun ini, jar
  dikembalikan" — desktop-exported and Android-exported
  files alike, host-only cookies included.
- Root cause: `setCookieVerified` ran on the io executor
  thread (no Looper) and latch-waited for the
  `CookieManager.setCookie` callback, but Android delivers
  that callback on the calling thread's Looper (only a null
  callback is safe without one). The callback never arrived,
  the 5s wait timed out as "rejected", and the import rolled
  back every time.
- Why missed: contract tests pinned that verified setCookie
  existed, not which thread it ran on; no emulator/device run
  exercised a real session import end to end.
- Fix: `awaitVerifiedCookieSet` (CookieImport.kt) posts the
  set to the main Looper while the io thread waits bounded;
  import also `setAcceptCookie(true)` on the account profile
  jar first (an awake-but-never-opened account's jar was
  never touched by createWebView). Sleeping gate, per-cookie
  verification, clear-variants, and rollback unchanged.
- Regression: tests/session-import-looper.test.mjs (red
  before, green after) + CookieImportTest await-helper cases
  (poster-only delivery, rejection, timeout, throw paths).
- Status: fixed in tree; physical-device import still
  unproven until Dre retries on his phone.

## 2026-12-30 — Android chrome too cramped (escaped, basic)

- Surface: Android Chat header/nav. Severity: high (main
  flow, every session).
- Repro: 1 account on a phone — header + full-width route
  chip row + no-VPN row + 6-tab bottom bar took ~230dp of
  vertical space from the chat; users reported the UI/UX
  too narrow and asked for hideable/movable buttons.
- Root cause: secondary controls (route detail, no-VPN
  toggle, forward/home/downloads/what's-new) each owned
  permanent header space instead of a menu/dialog.
- Why missed: earlier rounds measured "controls visible"
  as the pass bar, not "chat height left on a small
  phone"; no charter owned vertical-space budget.
- Fix: one slim 48dp header line, small route indicator
  (tap = detail + no-VPN toggle; other home = Privacy),
  ⋮ overflow for secondary actions, bottom nav auto-hides
  on scroll (Chat/Room) and while typing, Menu pill / ☰ /
  scroll-up / keyboard-close bring it back. Menu tabs keep
  the nav; TalkBack and tour never lose it; blocked route
  forces it back.
- Regression: `tests/android-fullscreen-chrome.test.mjs`,
  `ChromeNavTest.kt`, emulator nav auto-hide step in
  `scripts/android_emulator_test.py`.
- Status: fixed in tree, CI/emulator proof pending at
  entry time; physical-device proof still owed (see
  docs/verify.md gate).

## 2026-12-30 — Heavy on Galaxy A50 with 1 account (escaped, basic)

- Surface: Android runtime CPU/RAM, low-end. Severity:
  high (main flow jank).
- Repro: 1 awake account, long/streaming chat — app felt
  heavy on a Galaxy A50.
- Root causes found by audit (no device profiler
  available; measured by code path, not claimed fps):
  1. Radar probe every 15s read `document.body.innerText`
     (whole-transcript layout + allocation) plus
     `innerText` and a visibility/layout check for every
     one of up to 300 buttons, matching or not.
  2. Auto-approve full button walk ran on every 1.5s
     interval tick while a reply streamed (DOM always
     dirty), in the visible account.
  3. Nav swipe observer called `getSystemService` on
     every touch MOVE event.
- Why missed: perf charters counted scans/accounts, not
  per-scan layout cost on a long transcript or streaming
  state; desktop radar already had the lazy-innerText
  fix, the Android twin did not (twin drift).
- Fix: probe uses `textContent` only, label match before
  any layout check; auto-approve full scans cap at one
  per 3s while streaming (both twins, force/hidden/static
  gates unchanged); accessibility manager cached, checked
  once per gesture. Keep-alive already opt-in off;
  sleeping already destroys the WebView — both now
  regression-locked.
- Regression: `tests/android-lowend-perf.test.mjs`
  (seen red before the fix), timing case in
  `tests/auto-approve-perf.test.mjs`.
- Status: fixed in tree; real A50 before/after numbers
  still owed by physical-device gate — do not claim
  measured fps/RAM until then.

## 2026-12-30 — Verifier findings on clean-fullscreen chrome (escaped, basic)

- Surface: Android chrome + auto-approve scan cap.
  Severity: high (composer blocked, controls off-screen,
  approval latency).
- Repro / root causes (commit 350b4f4):
  1. Floating "Menu" pill overlaid the bottom centre,
     covering the Chat composer and Room composer/send.
  2. Chat header overflowed 320dp at large font scale:
     SP-sized icon glyphs doubled, avatar + uncapped route
     indicator pushed ⋮ off the edge.
  3. Nav toggled mid-gesture, resizing the page under the
     finger; pinch/multi-touch could toggle it too.
  4. Streaming scan cap (3s, both twins) delayed a newly
     appearing approval card; the "<1.5s latency" claim was
     dishonest (worst case ~3s + idle timeout) and desktop
     was slowed for a low-end-phone reason.
  5. Keyboard hid the nav on menu tabs/Room with no visible
     way back (pill hidden while typing, ☰ only on Chat),
     and a shell rebuild cleared the keyboard-hidden flag
     so closing the keyboard no longer restored the nav.
- Why missed: contract tests asserted the pill existed and
  the cap existed, not composer clearance, 320dp/font-2.0
  fit, gesture-end timing, card-appears latency, or
  keyboard restore across rebuild.
- Fix: pill deleted; ☰ in every tab header plus a small
  top-corner ☰ shown only while the nav is hidden (never
  over the composer, visible while typing / header scrolled
  off); header fixed 40dp DIP-glyph buttons, route indicator
  capped 72dp wrapping, avatar yields under 400dp; nav
  toggle recorded during the gesture and applied on release,
  pinch/multi-touch cancels tracking; marked-card signature
  bypasses the streaming cap immediately on both twins,
  unmarked worst case stated honestly; rebuild preserves
  the keyboard-hidden flag.
- Regression: `tests/android-fullscreen-chrome.test.mjs`
  (no pill, ☰ every tab, 320dp budget, gesture-end, rebuild
  restore), `ChromeNavTest.kt` pending-action cases,
  `tests/auto-approve-perf.test.mjs` marked-card bypass
  scenario, emulator nav step taps header menu, asserts no
  pill. All seen red before the fix where applicable.
- Status: fixed in tree, local commit only; CI/emulator and
  physical-device proof still owed (docs/verify.md gate).

## 2026-12-30 — Emulator smoke stale after fullscreen chrome (CI, basic)

- Surface: Android emulator CI (`scripts/android_emulator_test.py`),
  tour step 1. Severity: high for CI signal (blocks every
  emulator run at the first tour assert; app itself was right).
- Repro: CI on f5aaffd — tour showed route indicator, bottom
  nav and bell, then `langkah 1 tour: harus di Chat` failed.
- Root cause: script, not app. 350b4f4 replaced the route chip
  (`● zone · lang · VPN mati — IP asli`) with the slim indicator
  (`● IP asli` + detail in content-desc) and updated the visible
  waits, but `chat_open()` still matched the deleted chip
  pattern. Same sweep missed forward/home (moved to the ⋮
  overflow, script still waited for header buttons) and the
  VPN-off wait (chip text `VPN mati` no longer renders on Chat;
  the blocked overlay message itself contains `IP asli`, so the
  honest proof is the exact indicator text `● IP asli`).
- Why missed: contract tests asserted the app labels existed,
  never that the emulator script's helpers matched them; the
  script only runs in emulator CI, so the drift surfaced there.
- Fix: `chat_open()` matches the six exact indicator labels
  (ID/EN) or the indicator content-desc, never the old chip
  detail text (that lives in the route dialog); forward/home
  driven through the ⋮ overflow dialog; VPN-off taps the
  overlay button and waits for exact `● IP asli`.
- Regression: `tests/android-fullscreen-chrome.test.mjs`
  behavioural probe imports the script's `chat_open` against
  synthetic dumps (all indicator states true; accounts page,
  tour-card mention, old chip text, off-screen indicator
  false) plus label-sync asserts app↔script. Seen red before
  the fix, green after. Emulator CI re-run still owed — local
  proof is the probe + py_compile, not an emulator pass.
- Status: fixed in tree, local commit only; CI/emulator proof
  pending, physical-device gate unchanged (docs/verify.md).

## 2026-12-30 — roomchat poison test ack race (CI flake, not app)

- Surface: `tests/roomchat-verifier-fix.test.mjs` §6 (and the
  §6b daemon twin). Severity: medium (false CI red).
- Repro: CI `poison kept pending, never acked` actual `[1,2]`
  expected `[1]`; passes locally (12/12, ~51s).
- Root cause: test race, not a queue bug. The mock server
  records the good reply inside the post handler; the worker
  acks (`ackExact`, tombstoned) and `saveState()` only after
  the RPC response returns. The test polled the room, saw the
  reply, and read the state file in the same instant — under
  CI load that lands before the ack persists. Merge cannot
  resurrect the acked id (tombstone), and §3b already waited
  for pending to clear the same way; §6/§6b did not.
- Fix: both sections `until()` the persisted pending equals
  `[poison.id]` before asserting backoff/call counts. A truly
  lost ack still fails, by timeout with a named label.
- Regression: the test itself; re-run green locally after the
  fix. No app code changed.
- Status: fixed in tree, local commit only.

## 2026-12-30 — Android download UX ribet (owner-reported)

- Surface: Android media/file download. Severity: high (basic
  flow friction, owner-reported: "klik titik tiga di media
  Muse lalu download langsung").
- Repro: long-press media -> layered dialog (paragraph +
  Simpan / Simpan lalu bagikan) before anything saved; room
  attachment Unduh -> SAF location picker every time; success
  was a dead toast sending the user to Settings > Downloads
  to find/open/share the file.
- Root cause: desktop save-dialog parity was ported to
  Android as a per-download picker, and the long-press menu
  duplicated choices the saved state could offer after.
- Why missed: contract tests pinned the SAF picker and the
  dialog as correct parity; no charter counted taps from
  intent to saved file on the phone surface.
- Fix: one tap everywhere on Android — media ⋮ Download
  (already direct), long-press saves immediately, room
  attachment saves via saveDownloadStream; success banner
  names file + folder with Open/Share, auto-dismisses.
  Custom folder, unique names, fail-closed, honest failure
  + retry unchanged. Desktop save dialog untouched.
- Regression: tests/android-download-one-tap.test.mjs (red
  before, green after) + lane-c section 2 rewritten to the
  direct-save contract. Physical-device proof still owed:
  banner over composer/nav, TalkBack, 320dp/font 2.0.
- Status: fixed in tree; CI + physical gate pending.

## 2026-12-30 — v0.5.5 verifier findings (C1/I1-I6/M1/M5)

- Surface: Android long-press download, saved banner, chrome,
  radar; desktop announcement copy; release plumbing.
  Severity: critical (C1) + high/medium.
- Findings / root causes:
  1. C1: the long-press probe armed a GLOBAL 3s window and
     any page script could call the page-visible
     `MuseDeckDownload.save(url, name)` inside it to save an
     arbitrary file — the arm was bound to no account,
     WebView, URL, or position.
  2. I1: plain-text long-press inside an article/li/button
     container saved an unrelated file link found by
     descendant search in that container.
  3. I2: the 2s save rate-limit consumed the arm first, then
     silently dropped the save.
  4. I3: the saved banner sat at the bottom for 8s, covering
     the composer and bottom nav (keyboard pushed it over
     the composer too); a shell rebuild orphaned its view
     reference and stranded Open/Share.
  5. I4: the floating top-corner reveal duplicated the
     header menu toggle present on every tab and covered
     page content.
  6. I5: Android radar concatenated textContent + aria-label
     with no whitespace collapse and counted hidden text,
     unlike the desktop radar label()/visible().
  7. I6: at 320dp / font scale 2.0 the flexible account
     name shrank to 2-3 huge glyphs (unreadable).
  8. M1: desktop announcement copy still told users to use
     the deleted bottom "Menu pill".
  9. M5: repeated media long-press saved duplicates (unique
     names, no dedupe).
  10. Emulator needle: `desc="Akun bangun"` (x4) is not a
      substring of the app copy "Akun <name> bangun. Matikan
      (Off) ...", so the awake-switch steps could never pass.
- Why missed: contract tests pinned the arm/bridge/banner/
  reveal as correct; no charter attacked the bridge from the
  page side, long-pressed plain text in a file container,
  measured banner clearance with keyboard up, or checked
  emulator needles against the exact app copy.
- Fix: bridge trust removed entirely — probe result returns
  only via the native evaluateJavascript callback bound to
  that account's WebView (replaced/destroyed WebView drops
  it), validated natively; probe resolves only the finger
  target (media / anchor / single-file button card);
  rate-limit deleted, same-file dedupe (4s) announces the
  suppressed repeat; banner compact at top below the header,
  2-line cap, re-shown across shell rebuild while live;
  floating reveal deleted (header toggle + scroll-up +
  keyboard-close remain); radar cheap-textContent gate then
  innerText/computed-style confirm with desktop label
  normalization; narrow header 36dp buttons, tighter route
  cap, name effective size capped + 2-line wrap; desktop
  copy matches Android; emulator `account_awake_switches()`
  helper with the exact app needle. Release plumbing: exact
  `vX.Y.Z` tag glob + tag==version verify job.
- Regression: `tests/qa-v055-regressions.test.mjs` (seen red
  on C1 first, green after; behavioural fake-DOM probes for
  the shipped long-press + radar JS and the emulator helper)
  plus updated one-tap/fullscreen/low-end contracts.
- Status: fixed in tree for v0.5.5, local commit only at
  entry time. Physical-device proof NOT done — see the
  recorded waiver in docs/verify.md (Dre ordered the
  release; unproven items named there, not claimed).

## 2026-12-30 sweep (post-v0.5.5, no release)
- Escaped: Surfshark OpenVPN .ovpn import failed with cryptic
  PrivateKey error. Why missed: charter tested wrong-file shape
  generically, not provider OpenVPN/placeholder shapes. Fix:
  parsers name OpenVPN + placeholder key plainly (EN/ID),
  regression wgconf-import-error + WgConfTest + Rust unit.
- CLI post --to silently posted DM intent to public room;
  send-file --dm ignored. Fix: --to is DM, send-file refuses.
- CLI token over plain http non-loopback. Fix: https required.
- Invalid/duplicate profileId shared zero browser profile.
  Fix: sanitize mints fresh ids.
- macOS updater deleted old app before copy proven. Fix:
  stage .new, swap, rollback copy kept until swap succeeds.
- Room task list capped at oldest 200; lock_room false-success
  on deleted room. Fix: newest 200, lock raises.
- Backup caps rejected own >100-account backup. Fix: caps raised.
- Regression: tests/qa-sweep-2026-12-30.test.mjs.
- Video quota tracking: remaining-quota still NOT built —
  no proven source. Superseded 2026-12-31 by the honest
  video ledger (recorded-in-Deck counts, see top entry).

## 2026-12-30 sweep AA — auto-approve ON (DWYOR) but cards never clicked (escaped, basic)

- Surface: auto-approve page finder/scheduler, desktop +
  Android twins; desktop radar classify. Severity: high
  (headline feature silently dead in common states).
- Repro / root causes (all page-side; native default/
  migration/opt-out/gates audited clean):
  1. `visible()` required viewport intersection and
     ancestor overflow-clip intersection: a card below the
     fold, scrolled past, or in a background account was
     "invisible" and never reported. Ancestor
     pointer-events:none / visibility:hidden also vetoed a
     button that re-enables itself (valid CSS override).
  2. Finder card cap (10) evicted the newest marked card:
     marked roots queued newest-first, so pushCard's
     shift() dropped the freshest cards behind stale ones
     on any >600-button page with >10 marked cards.
  3. `scheduleScan()` always deferred to
     requestIdleCallback: in a hidden/background page idle
     callbacks may never fire, so the native watchdog poke
     queued one scan that never ran and later pokes
     coalesced into it (Android keep-alive dead).
  4. Radar classify scanned the FIRST 400 buttons: Stop /
     Allow+Deny at the end of a long transcript missed, so
     working read as done (sticky) and waiting never showed.
- Why missed: finder fakes returned rects with no
  left/top/right/bottom and no window size, so the viewport
  gate was never exercised; cap tests used one marked card;
  scheduler tests ran visible or called scan() directly;
  radar had no long-transcript classify test.
- Fix: no viewport/clip gate (marker + pair + prose context
  are the fake-card guards; display/opacity hiding still
  gates, own computed style decides visibility/pointer);
  scan window built in document order (newest-20 marked
  roots join wherever they sit) so the cap evicts oldest;
  hidden-page scheduleScan runs synchronously, superseding
  any queued idle scan; radar scans newest 400 buttons and
  newest 20 dialogs. Android radar probe cap (first 300,
  in MainActivity.kt RADAR_PROBE_SCRIPT) NOT fixed here —
  outside this sweep's file scope, needs its own change.
- Regression: `tests/auto-approve-sweep-aa.test.mjs`
  (seen red before, green after; behavioural fake-DOM for
  finder, scheduler, radar classify) + perf-test contract
  updated for hidden-sync scheduling.
- Status: fixed in tree, local commit only; physical-device
  proof (background WebView rects/idle behaviour, real
  below-fold card) still owed (docs/verify.md gate).
## 2026-12-30 sweep worker B (roomchat/CLI, no release)
- share-sidechat --to ignored -> marker leaked to public room;
  --to/--dm naming different members silently picked one.
  Fix: shared dmTargetFlags (blank/conflict refuse, same ok).
- ai-worker member token + AI key/extra headers over plain
  http non-loopback (daemon twin too). Fix: https-or-loopback
  for secrets; no-key LAN endpoint stays allowed.
- Android room poll died permanently when returning to the tab
  busy/loading (repost gated), and retained old owner's poll
  kept firing next to the new page. Fix: schedulePoll/
  stopPolling, finally-reschedule, destroy/adoption stop.
- Room >1000 messages: initial load paged from oldest, wrong
  window. Fix: schema roomchat_check p_latest + head, desktop/
  Android initial load uses it, old-schema fallback paging.
- Anon key unbounded room creation. Fix: schema bound
  10 rooms/hour + 1000 total per project, advisory-locked.
- Invite URL loose on all four parsers (host/duplicates/
  fragment/unknown params/secret anon/invalid-url fallback).
  Fix: one strict shape CLI/ai-worker/desktop/Android.
- Regression: tests/roomchat-sweep-2026-12-30.test.mjs (each
  seen red first; live-PG latest window + rate bound) +
  RoomchatTest loose-invite cases. TS typecheck green after
  npm ci --offline. Physical device + Kotlin compile (no
  Android SDK here) unproven.
- Desktop sweep C (audit critical/high): macOS updater swap
  failure stranded the old app as `.old` (rollback never
  restored); profile repair accepted nil/braced/urn/simple UUID
  spellings as distinct profiles and was not persisted, so a
  minted id changed every launch; a valid WG key containing
  "your" was rejected as placeholder and ListenPort was dropped;
  IP proof accepted cross-IPv4/IPv6 answers (dual-stack direct
  false-positive); manual-proxy password was sent to any later
  host and could not be deleted in the UI; camera tracks
  survived account switch (mic-only release); SSH password
  answered every keyboard-interactive prompt/round; save_state
  failure left the failed change in memory to persist later;
  plaintext vault entries never migrated when a keychain
  appeared; backup import could land vault without state;
  extlink opened CGNAT 100.64/10 targets externally.
  Fixes: rollback script + restore, canonical non-nil profile
  ids persisted at startup, valid-key-first placeholder check,
  ListenPort forwarded, same-family IP proof with family
  re-baseline, host-bound proxy password + delete button,
  desktop camera-track release, single password-prompt SSH
  answer, save_state rollback (best-effort variant for session
  state), vault plaintext migration on load, paired
  state+vault replace with rollback, CGNAT refused.
  Regression: Rust unit tests per module +
  tests/qa-sweep-desk-2026-12-30.test.mjs (red before, green
  after). Unproven: real macOS update, real dual-stack/VPN
  family probes, physical camera light, real SSH server
  keyboard-interactive variants.
## 2026-12-30 Android audit sweep (post-v0.5.5, no release)
- Session export: SAF statSize -1 (unknown, cloud/pipes) was
  treated as new/empty, so a failed write deleted the user's
  pre-existing file. Fix: delete only proven 0-byte files;
  unknown size named honestly in the failure copy.
- Room blob: decryptable-but-corrupt rooms JSON read as
  empty/partial and persistAll overwrote the only copy;
  undecryptable blob likewise destroyed by joining a new
  room. Fix: corrupt detection (savedRoomsJsonIsCorrupt),
  original blob backed up to rooms_json_enc_corrupt_backup
  (never replaced) before any overwrite; notify engine
  treats corrupt as unreadable, not empty.
- Keep-alive stale notification: sticky-restart "pages
  ended" copy (or old UI language) stayed forever after the
  app returned because start() short-circuits on running.
  Fix: refreshNotification on launch/resume/language change;
  stop() cancels even when the service is already dead.
- Session import clearing missed Domain=www.muse.ai /
  Domain=api.muse.ai jar identities (host-only + Domain=
  muse.ai only) and names the snapshot missed. Fix: expire
  all three variants per host/path, imported names included.
- Nav menu-tab: arriving on a menu tab with keyboard up and
  a scroll-hidden nav left it hidden after keyboard close.
  Fix: keyboard decision restores on menu tabs regardless of
  who hid it (ChromeNavTest).
- Download truncated false success: known Content-Length was
  never compared with bytes written. Fix: mismatch throws
  "truncated", partial deleted, honest bilingual reason.
- Isolation twin drift: Android place list/detection lagged
  desktop PLACES (missing Brisbane/Auckland/Bangkok/Oslo/
  Mexico/etc, list-order instead of endpoint-first +
  earliest mention, no ambiguous-token rule); script left
  language/geolocation deletable on the instance, plain
  permission-status shape, duplicate languages entry,
  LANG-only locale leak, no WebTransport block. Fix: exact
  place/token parity (extracted both twins in regression),
  desktop detection algorithm, prototype locks,
  resolvedOptions + toLocale locale parity.
- Duplicate Android config: importing the exact same .conf
  minted a duplicate profile (desktop refuses by config
  hash). Fix: FNV-1a configHash twin, stored in profile
  metadata with backfill, healthy duplicate refused naming
  the existing profile, broken profile healed in place.
- Tour drops context: finish/skip always landed on Chat.
  Fix: capture return tab + nav visibility at entry points
  only (rebuild re-show must not recapture), restore both.
- Radar probe scanned the first 300 buttons: live
  Stop/Allow/Deny at the end of a long chat never seen,
  status stuck DONE. Fix: newest 300 buttons / 20 dialogs.
- Why missed: contract tests pinned shapes, not unknown-size
  SAF, corrupt-but-decryptable blobs, sticky-restart copy,
  jar identity variants, menu-tab+keyboard arrival,
  Content-Length verification, twin extraction, duplicate
  import, tour origin, or >300-button transcripts.
- Regression: tests/qa-android-sweep-2026-12-30.test.mjs
  (red first, behavioural isolation + radar probes) +
  ChromeNavTest/IsolationTest/WgConfTest cases.
- Camera twin (follow-up): desktop sweep C added
  __museDeckReleaseCamera, Android stayed mic-only, so camera
  tracks survived account switch (light on in background
  account). Fix: exact camera lane mirrored into Isolation.kt
  before the voice lane captures getUserMedia (modern + legacy
  forms, generation kills pending requests); switchAccount
  releases camera alongside mic on account WebView + popup.
  Why missed: sweep C scoped the camera fix desktop-only and
  no twin-parity check covered the release hooks.
  Regression: qa-android-sweep section 11 (red first,
  behavioural: live/pending/legacy video stopped, audio
  untouched by camera release, AEC still merged).
- Status: fixed in tree, local commit only; physical-device
  proof still owed (docs/verify.md gate).

## 2026-12-30 verifier sweep-aa2 (I5/I2, no release)
- I5 auto-approve visibleNow ignored aria-hidden/inert
  ancestors: a card in a collapsed panel or inert background
  was clicked though unreachable. Fix both twins: any
  aria-hidden=true or inert (attr or property) on button or
  ancestor vetoes, walk to body (no 16-level cap); overflow
  clip alone still does not veto (below-fold/scrollable
  cards click, sweep-aa kept) — only a collapsed
  non-scrollable clip smaller than the button vetoes.
  Why missed: sweep-aa removed clip/viewport vetoes wholesale
  and no probe covered semantic hiding.
- I2 pending getUserMedia({audio,video}) at account switch
  leaked the other kind: rejecting lane stopped only its own
  tracks and the stream never reached the other lane. Fix:
  rejecting lane stops ALL tracks (getTracks, falling back to
  audio+video lists) in camera lane (isolation.rs +
  Isolation.kt) and voice lane (voice_tcp.js twin), modern +
  legacy forms. Live release still stops only its own kind.
  Why missed: pending probes used single-kind streams.
- Regression: tests/qa-verifier-sweep-aa2.test.mjs (red
  first: aria-hidden ancestor clicked, pending audio leaked;
  behavioural both twins).
- Status: fixed in tree, local commit only; no push/release.
## 2026-12-30 sweep verifier minor (roomchat, no release)
- Android room UI poll ran in the background forever:
  schedulePoll never checked activityResumed, so a backgrounded
  app refreshed the room every 6s indefinitely. Fix: poll
  eligibility + tick gate on activityResumed, onPause cancels
  the pending tick, onResume re-arms (resumePolling);
  notifications stay RoomNotifyEngine's job.
- Invite parsers diverged: uppercase scheme/host (opaque-host
  URL parsing preserves host case, Android extraction was
  case-sensitive, CLI/ai-worker invite-file extraction too)
  and desktop rejecting self-hosted https non-supabase.co
  server urls the other three accept. Fix: exact host "room"
  case-insensitively on all four parsers + file extraction;
  desktop normalizeSupabaseUrl accepts https to any real host
  (http loopback only, no credentials/query/fragment/path).
- CLI duplicate target flags (--to a --to b) were silent
  last-wins: a DM/task/reply could land on the wrong target.
  Fix: --to/--dm/--assignee/--designated/--account/--reply-to
  refused when duplicated (even identical); other flags keep
  last-wins. Help + SKILL.md say so.
- Anon room bound copy promised "delete unused rooms" for a
  project-wide hourly bound deleting cannot reliably fix.
  Fix: honest copy (wait for the hour window; total frees
  only when room owners delete their rooms), schema + Android
  asset in sync.
- Regression: tests/roomchat-sweep-2026-12-30.test.mjs
  sections 11-14 (red first; live PG copy check) +
  RoomchatTest uppercase/self-hosted cases. Kotlin compile +
  physical device unproven (no Android SDK here).
## 2026-12-30 desktop sweep verifier follow-up (no release)
- C1 vault migration: migrating a plain1: entry cleared the
  legacy file-level encrypted flag, so unprefixed legacy
  ciphertext entries decoded as their own base64. Fix:
  migration prefixes legacy ciphertext with enc1: in the same
  pass before clearing the flag.
- I1 route monitor: cross-family exit-IP answers were treated
  as Direct/leak and dropped healthy dual-stack tunnels (the
  connect-time verify already re-baselined). Fix:
  classify_monitor_probe + ProbeOutcome::Inconclusive;
  monitor re-baselines in the route family at all three probe
  sites (pong cross-check, periodic, confirm); inconclusive
  never drops and does not clear a pending suspicion.
- I3 save_state rollback wiped live best-effort session state
  (desired route, activity, last_url) whose write had failed.
  Fix: LiveBestEffort capture on failed best-effort write,
  field-wise re-apply after strict rollback only where the
  strict caller did not touch the field; any successful write
  clears it.
- I4 delete account removed the stored cookie before the
  state save; a rollback revived the account without its
  session. Fix: paired like delete_profile — save first
  (failure = no side effects), then vault_remove, error
  reported after deletion side effects.
- Minors: proxy-password binding error now bilingual;
  apply_manual_proxy verifies the typed password through the
  forwarder before overwriting the saved one (failed proof =
  old password + old route untouched; route/lock change
  during probe aborts); delete-saved-password confirms
  (EN/ID); backup import accepts a legacy bare password
  starting with '{' (envelope shape = JSON object with
  proxyType/host/password; damaged envelope still rejects);
  extlink refuses IPv6 documentation 2001:db8::/32, multicast
  ff00::/8, and NAT64 (64:ff9b::/96, 64:ff9b:1::/48)
  embedding a non-global IPv4.
- Why missed: sweep C tests pinned each fix in isolation —
  mixed legacy vault files, monitor-vs-verify family
  asymmetry, strict/best-effort save interleaving, and
  account-delete pairing were not covered.
- Regression: Rust unit tests (store/route/extlink/backup,
  red first) + tests/qa-sweep-desk2-2026-12-30.test.mjs.
- Unproven: real dual-stack tunnel monitor cycles, real
  manual-proxy apply against a live proxy, physical device.

## 2026-12-31 video tracker invisible at zero (escaped, basic)
- Surface: desktop account list (owner screenshot), Android twin.
- Repro: every account has zero recorded clips / no block /
  no threshold -> no Video line anywhere; owner asked where
  the tracker is. When it did show, it shared the ~81px
  usage column and ellipsized (~65px with the A-Z rail).
- Root cause: empty state hid the feature (`hasAny` /
  `videoLedgerVisible` gates) to save clutter; discoverability
  was never in the pass definition.
- Why missed: charters tested counts/block/threshold states
  and copy honesty, never the all-zero first-run list as a
  first-time user, nor narrow sidebar + large font + many
  accounts (A-Z rail) geometry.
- Fix: Video line always renders (zero included), own
  full-width line under name/usage both platforms, wraps
  instead of ellipsizing; desktop virtual row height is
  per-row (`accountRowHeightPx` + prefix-sum offsets) so
  blocked text / large font grows the row, never clips;
  tour/whats-new target the Video line itself; visibility
  gates deleted (`hasAny`/`has_any`/`videoLedgerVisible`).
- Regression: tests/video-ledger.test.mjs sections 18-19
  (red first) + VideoLedgerTest zero-state case.
- Status: fixed in tree; physical desktop/A50 proof owed.

## 2026-12-31 leak/reconnect adversarial (fresh verifier)
- Critical: external-link signal forgeable without a click
  (page script navigated to the signal path -> system
  browser on real IP), desktop + Android. Fix: per-webview
  nonce in init-script closure, native validates; Android
  no-gesture external navigation denied in place (was loaded
  in-app), tel/sms/mailto gesture-only, openExternal private
  target validation + IPv6 private parity (mapped/NAT64/doc/
  multicast/benchmarking/link-local /10).
- Important: Android string IP compare (IPv6 spelling =
  false IP-changed proof); leak verdicts false-safe (probe
  failure / tz-lang uncompared / GPS static / UDP ignored)
  and false-LEAK (string compare, family mismatch, proxy
  pool rotation); update traffic direct on desktop + manual
  Android check while blocked; roomchat macOS/Linux direct
  undisclosed; Auto isolation presented WireGuard profile
  country on manual/Xray/SSH exits; Intl constructors +
  Number/String locale defaults leaked system locale; local
  Date construction/parse/setters leaked system zone.
  Fixes: canonical IP everywhere, measured signal verdicts,
  update via forwarder (fail-closed) / bypass confirm,
  roomchat disclosure + Android RPC gate widened, Auto
  neutral on manual routes, Intl/locale + Date field
  interpretation in presented zone.
- Reconnect report (VPN/proxy drops, stuck redirecting):
  Android monitor failed route on ONE probe (20s) and
  reload-all on reconnect restarted login flows; desktop
  stale-pong cross-check dropped on one failed/direct
  probe. Fix: freeze-then-confirm second probe both
  platforms, canonical compare, Android 45s monitor,
  active-page-only reload.
- Residual/unproven: Accept-Language header (macOS/Linux
  system, Windows frozen at startup), Temporal, shell
  roomchat macOS/Linux direct (disclosed), voice SDP LAN
  address in tcptype-active candidate (disclosed real-IP
  lane; rewriting risks proven voice), physical devices,
  reporter network/provider.
- Regression: Rust extlink/isolation/leak tests, Android
  VpnState/LeakProbe/ExternalLinks unit tests, node
  video/voice suites. Status: fixed in tree, CI + physical
  proof owed; NOT released.

## 2026-12-31 video-quota research + adversarial sweep (unreleased)
- Research verdict: no competitor has an accurate remaining
  video quota. MuseMux/MuseHub track weekly token % only
  (Usage dialog, history/sparkline, scheduled checks), no
  video tracking. muse-switcher detects video-limit text
  (multilingual) and marks adaptive cooldowns (1h/6h/24h,
  weekly 7d) + manual mark; it counts no clips. Deck's
  ledger (clips+seconds 24h/7d) stays the honest ceiling.
- Adopted concepts (original code): multilingual block
  phrasing on all 3 parsers + error-name, mutation
  prefilter widened (quota wording without "limit" never
  triggered a recount), next-free slot times, observed
  ceiling at block sighting, latest-until for unanchored
  markers, manual mark-block 1h/24h/7d both platforms.
- HIGH extlink: native new-window opened external targets
  with no gesture proof (script window.open / synthetic
  form). Fix: desktop denies external new-window (trusted
  click/auxclick/window.open signal is the only lane,
  wrappers locked), Android onCreateWindow requires
  isUserGesture + routeTrafficBlocked.
- HIGH Android suspect: monitor-suspect freeze could be
  resumed by renderState/configureWebView; auto-approve,
  voice, popup gates ignored suspect. Fix: all use
  routeTrafficBlocked()/!monitorSuspect.
- MEDIUM Android update: download had no route gate and
  asset URLs were untrusted. Fix: route gate at download,
  only this repo's https release-download URLs parse.
- Unproven: physical devices, real Muse block wording in
  zh/ja/ko/vi, auth popup gesture on every provider.
- 2026-12-31 sweep round 2 (2 fresh verifiers): M1 long
  approval card >4000/>1200 chars silently dropped (no click,
  no inbox) -> truncate summary head+tail, fingerprint keeps
  full length. M2 desktop pending refresh kept stale
  generation/rank/destructive. M3 Downloads page opened
  dmg/pkg/msix/deb/command/py etc without confirm. M6 Android
  dedupe toast claimed "just saved" after a failed start.
  M9 sleep-all loop slept work starting mid-loop (per-account
  busy recheck + skipped toast). M10 keep-alive timeout stop
  raced settle. Video negation: contractions ("haven't
  reached") and post-posed Indonesian ("...belum tercapai")
  marked blocked -> guard + vectors all 3 twins. Android
  what's-new gate stayed 0.5.5 (video ledger never introduced)
  -> 0.5.6 + step; desktop intro updated. Android wgconf
  placeholder check rejected valid keys containing your/replace.
  Regression: tests/qa-sweep-2026-12-31.test.mjs.
  Still open (verifier, not fixed this round): M4 download
  listing control-char/non-UTF8 names, M5 long-press zoom
  probe + silent oversize drop, M7 Android session export
  domain-cookie triplication/64 cap, M8 Android import
  rollback unverified wording, M11 Android account row
  320dp+font2.0 collapse, L1 thumbnail pixel cap, L2 banner
  name truncation; route verifier MEDIUMs (ICMP-gated connect,
  Worker isolation, reconnect reload-all, IPv6 baseline).

## 2026-12-31 manual-video removal + sweep round 3 (v0.5.6, local only)

- Manual video editing removed on BOTH platforms (owner
  order): no +1/-1, manual seconds, mark/reset block,
  ceiling reset, or user threshold in UI/copy/helpers/
  commands (desktop) or dialog/store (Android); dialog
  read-only, historical manual events keep their label
  until they age out, legacy threshold ignored + dropped
  on next save. Why it existed: manual correction was the
  original hedge for missed auto-record; owner judged the
  honest automatic-only ledger cleaner than editable
  numbers. Docs/copy that said "desktop automatic-only"
  (implying Android still manual) reconciled to both
  platforms in AGENTS/CHANGELOG/README/verify/announcement/
  what's-new EN+ID.
- H1 isolation naive dates: `new Date('Jan 15, 2026 12:00')`
  and common naive formats parsed in the REAL zone beside
  spoofed getters, revealing the real offset. Fix: naive
  formats parse in the presented zone both platforms;
  strict ISO date-only stays UTC, invalid stays NaN.
  Why missed: isolation tests covered getters/Intl shape,
  never the Date constructor's string-parse lane.
- M-D Intl wrappers: instances failed `instanceof`, and
  resolvedOptions could override an explicit page locale
  (empty list counted as explicit). Fix: re-prototype
  instances, explicit non-empty locale is the page's
  choice, empty list = no explicit locale. Why missed:
  wrapper tests checked output values, not identity/shape
  or the explicit-locale contract.
- H2 update route (both platforms): desktop sampled
  "direct, no proxy" once, pinning a long update download
  to the real IP across a mid-download VPN switch/lock;
  Android update check/download did not re-check the
  route per connection/hop/chunk. Fix: desktop always via
  forwarder + route/lock re-check before every stage and
  before write/launch (lock/unlock cycle still stops the
  launch); Android per-hop/chunk re-check, abort
  fail-closed unless direct bypass explicitly confirmed.
  Why missed: update tests proved checksum/URL trust, not
  route state changing DURING the transfer.
- H3 Android in-app download private targets: downloads
  could connect to private/LAN/loopback hosts, incl.
  redirect hops, embedded-IPv4 spellings (mapped/NAT64/
  6to4/Teredo), numeric resolver spellings, and DNS
  rebinding. Fix: refuse before connecting, re-check
  hops, any non-global resolved address blocks. Why
  missed: download hardening focused on the save bridge
  and file naming, not the connect target.
- M-A auto-approve fingerprint: long cards hashed only
  the capped/head-tail summary, so cards differing past
  the cap or only in the middle shared one fingerprint
  and the second stalled behind clicked state. Fix:
  fingerprint binds full text + length, summary stays
  capped. Why missed: earlier long-card fix (M1 round 2)
  kept full LENGTH only; same-length tail/middle changes
  were never vectored.
- M-B Downloads risky-open set: confirm list missed macro
  documents, disk images, many script/installer kinds,
  and the predicate passed extensionless, trailing
  dot/space (`setup.exe.`), and colon (NTFS stream) names.
  Fix: wide grouped set + predicate rules; plain data
  still opens directly. Why missed: list grew by named
  examples (dmg/pkg/msix/deb/command/py) instead of by
  open-behaviour class + Windows name-normalisation.
- M-C Android suspect freeze: a failed monitor probe
  (no IP) could clear the freeze, and keep-alive adoption
  did not copy suspect state. Fix: clears only on proof
  (tunnel up + public non-direct IP); adoption copies it.
  Why missed: freeze tests covered entering suspect, not
  the exit proof or the adoption handoff.
- M11 Android account row: name/status truncated at
  320dp + font 2.0. Fix: full wrap, controls yield.
  Why missed: header got the narrow/large-font treatment
  (v0.5.5 I6), the account row never did. (Was listed
  still-open in round 2; closed here.)
- Regression: tests/isolation-naive-date-intl.test.mjs
  (executes both shipped scripts),
  tests/update-route-lock.test.mjs,
  tests/android-qa-h2h3mc-m11.test.mjs,
  MainActivityGuardsTest, finder/downloads/video-ledger
  additions. Status: fixed in tree, v0.5.6 bumped
  (Android code 28), LOCAL COMMIT ONLY — not pushed,
  tagged, or released. Physical-device + canary gates
  NOT waived for v0.5.6 and NOT proven: real Android
  phone (low-end/A50 class) video row/dialog, update
  mid-download route switch, download refusal, row wrap
  at font 2.0, TalkBack; real desktop install/upgrade,
  Downloads page, isolation in a live account page.

## 2026-12-31 verifier follow-up on d6755c5 (v0.5.6, local only)

- HIGH Android periodic update check: `UpdateWorker` gated
  once, then `fetchLatestAndroidRelease` auto-followed
  redirects and read the body with no route recheck — a
  tunnel dropping mid-check finished over the real IP,
  exactly what round-3 H2 claimed fixed. Root cause: H2
  hardened the in-app check by writing a SECOND fetch
  (`fetchUpdateReleasesRouteChecked`) and left the worker
  on the old one; the wiring test only sliced
  MainActivity. Fix: one shared fetch in `UpdateCheck.kt`
  (manual https-only hops, route gate per hop/chunk,
  `ROUTE_BLOCKED` abort kind), worker passes its VPN gate
  in and rechecks before recording/notifying; duplicate
  in-app fetch deleted. Why missed: charter said "update
  check" and tested the surface the fix touched, not every
  caller of the old path. Encoding: wiring test now
  asserts both callers share the fetch and no
  `openConnection` remains on download/update paths.
- HIGH Android private-download DNS TOCTOU: H3 resolved,
  verified public, then `URL.openConnection()` resolved
  AGAIN internally — a TTL-0 name could answer public for
  the check and LAN for the connect. Fix: pinned client
  (`PinnedHttp.kt`) — resolve once, refuse any non-global
  answer, socket to an address from that verified set,
  TLS SNI/hostname verification against the original name,
  https only (manifest cleartext ban must not be bypassed
  by a raw socket; initial http downloads now refuse with
  a clear message instead of a platform cleartext error).
  Used by in-app downloads, update check, update download.
  Honest limits recorded in AGENTS.md: system-resolver DNS
  query on the then-live route, per-chunk gate cannot
  retract in-flight bytes (partials discarded). Why
  missed: H3 test proved the check ran, not that the
  connect used the checked addresses. Encoding:
  PinnedHttpTest (request/response/framing/refusals) +
  wiring test (pin + no openConnection); live socket
  connect is CI/device proof — the dev VM blocks loopback
  TCP, so no socket-level unit test is committed.
- MEDIUM non-global ranges incomplete: `isNonGlobalIpBytes`
  missed site-local fec0::/10, benchmarking 2001:2::/48,
  ORCHIDv2 2001:20::/28, and let the mapped
  ::ffff:0:0/96 form through when it embedded a public
  IPv4 (canonicalisation folded it before the check).
  Fix: all four ranges refused whole in
  `isNonGlobalIpBytes`, IPv6 literals judged unfolded
  (`ipv6LiteralBytes`), ExternalLinks delegates to the
  same verdict, desktop extlink.rs parity. Why missed:
  range list grew by examples, not from the IANA special
  registry. Encoding: boundary vectors in
  MainActivityGuardsTest / ExternalLinksTest / extlink.rs.
- LOW Downloads risky-open set missed browser/editor
  extension packages (vsix/crx/xpi install code). Fix:
  added to the set; downloads-manager vectors.
- Regression: tests/android-qa-h2h3mc-m11.test.mjs
  (rewritten wiring), PinnedHttpTest,
  MainActivityGuardsTest, ExternalLinksTest, extlink.rs,
  tests/downloads-manager.test.mjs. Status: fixed in
  tree, LOCAL COMMIT ONLY — not pushed, tagged, or
  released. Physical-device + canary gates NOT waived:
  real-phone update check/download over a dropping
  tunnel, pinned download from a real CDN, worker
  notification after a route abort.

## 2027-01-01 adversarial exhaustive all-device (post-v0.5.6, no release)

- Discovery 3 charters (core/route/download, roomchat, server/release/UI),
  baseline 94 node files green yet confirmed: desktop modal keyboard-
  activatable behind lock + 65 mutation commands ungated; Android corrupt
  accounts/profiles overwritten without backup; sleep-all confirmed-busy
  never slept; Android update cancel/redownload race; CLI fresh check
  replayed history on transient room_info failure; sentence-final mentions
  missed + dotted false-wake; DM prototype-name NaN; export/import
  delimiter roundtrip loss; CLI extra positional destructive args; CLI RPC
  no timeout; desktop bulk attach unbounded; room store quota persist throw
  after server success; import attribution newline spoof; LXC installer
  always failed + no wireproxy; dashboard stored XSS via account name;
  server sleep/launch race broke fail-closed; corrupt server state brick/
  overwrite; delete copy lied about profile; Linux updater format-blind
  (rpm user got AppImage/dpkg); server video false clips; route/monitor/
  wireproxy races; downloads unbounded/symlink; release gate missed
  whats-new/announcement/server version spots.
- Why missed: contract/string tests green while behaviour broken; twins
  (server/Android/CLI) not re-swept when desktop fixed; lock treated as
  visual overlay; new surfaces (Slim/Full, rpm, WinARM64) shipped matrix
  before behaviour gates.
- Fix: all above fixed root-cause with regression tests
  tests/qa-domain-a-lock-corrupt-update.test.mjs,
  tests/roomchat-domain-b-fix.test.mjs, tests/server-domain-c.test.mjs,
  DomainAFixesTest.kt; CI server job (LXC dry-run, docker build, boot
  smoke); verify-version extended. Status: fixed in tree, NOT released.
  Physical A50/desktop/macOS/WinARM/Fedora/Docker/LXC/live-login gates
  NOT proven.
