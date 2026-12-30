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
