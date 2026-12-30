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
