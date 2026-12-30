# QA bug ledger — Muse Deck

Permanent ledger (qa_fix_loop, hardened 2026-12-30). Every
confirmed bug at Standard/Exhaustive tier and every escaped
bug gets an entry: date, surface, severity, reproduction,
root cause, fix reference, regression, status. Closed
entries are never deleted. Charters read this file first;
Exhaustive/release runs re-run the regression scenarios for
touched and critical surfaces. Verify note:
`docs/verify.md` (critical-surface checklist + gates).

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
