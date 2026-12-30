# Verify note — Muse Deck

How this project is proven, per qa_fix_loop. Bug ledger:
`QA-BUGS.md` (read first in every charter).

## Harness

- Node contract suite: `for f in tests/*.test.mjs; do node
  "$f" || echo FAIL $f; done` (CI runs the same loop).
- Desktop: `npm run typecheck && npm run build`; Rust via
  CI (`cargo test` in `.github/workflows/ci.yml`).
- Android: CI `android.yml` (unit tests + lint +
  assembleRelease APK). No local Android SDK assumption.
- Emulator UI proof: `android-emulator.yml`
  (workflow_dispatch) drives
  `scripts/android_emulator_test.py` on a real emulator.
- Artifacts are verified as files (name, extension, md5),
  never from a green check alone. `schema.sql` copies must
  md5-match `roomchat/supabase/schema.sql`.

## Critical-surface checklist

Mark proven / unproven / n-a with reason each run.
Exhaustive or release: every applicable item proven or
explicitly waived by Dre, waiver recorded here.

- [ ] Main flow: open account, chat, switch account.
- [ ] First-run language pick + tour targets visible.
- [ ] Create/save/delete/leave: account, project, room.
- [ ] Download any file (incl .zip) with real name+ext;
      upload/attach photo and file. Android one-tap: media
      ⋮ Download, long-press, and room Unduh save straight
      away (no picker/dialog) and the banner's Open/Share
      work; banner does not cover the composer for good.
- [ ] Status honesty: route indicator green only when IP
      proven changed; Real IP / Blocked clear; fail-closed
      overlay with Try again / Turn VPN off.
- [ ] Auto-approve ALL default (DWYOR), toggle off stops
      clicks; decision bell/inbox.
- [ ] Keep-alive opt-in off by default; on = survives
      swipe-away; Stop works.
- [ ] Voice call through tunnel; Space pages load.
- [ ] Restart persistence: accounts, route mode, nav
      state, tour/what's-new once-only.
- [ ] Narrow screen (360dp, 320dp), font 1.3/2.0,
      landscape, keyboard open/close (menu tabs + Room:
      visible way back, restore after shell rebuild),
      gesture nav (no resize mid-gesture, pinch guard),
      composer never covered while nav hidden.
- [ ] TalkBack: nav never auto-hides under touch
      exploration; every header control labelled.
- [ ] Low-end (Galaxy A50 class, 1 account): scroll +
      streaming reply without heavy jank; sleeping
      account releases its WebView.
- [ ] Room: join, send, reply, panel hide/show, leave.

## Gates

- Physical-device gate: before a public release, at
  least one real Android phone (low-end class included
  for perf claims) and one real desktop per shipped
  platform pass the checklist above. Emulator/CI are
  preconditions, never substitutes.
- Canary: internal build → Dre/friend canary → public,
  with stop criteria (crash, basic-bug report) and the
  previous release as rollback. No fix-forward churn to
  all users.
- Current status (2026-12-30, clean-fullscreen + low-end
  perf, unreleased): physical-device and canary gates
  NOT yet satisfied — internal build only, no tag, no
  release until Dre's device pass or recorded waiver.
