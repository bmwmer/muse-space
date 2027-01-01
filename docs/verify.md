# Verify note — Muse Deck

How this project is proven, per qa_fix_loop. Bug ledger:
`QA-BUGS.md` (read first in every charter).

## Harness

- Node contract suite: `for f in tests/*.test.mjs; do node
  "$f" || echo FAIL $f; done` (CI runs the same loop).
- Desktop: `npm run typecheck && npm run build`; Rust via
  CI (`cargo test` in `.github/workflows/ci.yml`).
- Headless server (Slim/Full): `tests/server-headless.test.mjs`
  + `tests/server-domain-c.test.mjs` (spawned real server:
  auth cookie/rate-limit, corrupt-state backup, delete erases
  profile, downloads symlink/quota shape, Full CRUD vs Slim
  404, launch/sleep race, wireproxy stop-wait, video tracker).
  CI `server` job builds both Docker images, boots Slim
  (healthz + auth gate + Slim 404 smoke), checks Slim carries
  no roomchat sources, and dry-runs the LXC installer from a
  foreign cwd. Physical LXC/VPS install, live-account wake /
  login / auto-approve on a real host, and Docker on arm64
  remain UNPROVEN until run on real hardware — CI build/boot
  is a precondition, not proof.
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
      work; banner is a compact top overlay that never
      covers the composer/nav/keyboard, and Open/Share
      survive a shell rebuild while it is live.
- [ ] Status honesty: route indicator green only when IP
      proven changed; Real IP / Blocked clear; fail-closed
      overlay with Try again / Turn VPN off.
- [ ] Auto-approve ALL default (DWYOR), toggle off stops
      clicks; decision bell/inbox.
- [ ] Keep-alive opt-in off by default; on = survives
      swipe-away; Stop works.
- [ ] Voice call through tunnel; Space pages load.
- [ ] Headless server on a real host: LXC install from a
  foreign cwd, WireGuard route proves, wake + login via
  screenshot viewer, auto-approve clicks, sleep-all during
  launch, delete erases profile, Full CRUD, Slim 404s.
- [ ] Leak: extlink signal forge without click refused;
      leak test verdict measured (IP canonical/family, tz,
      language, geo, UDP) never false-safe/false-LEAK;
      update traffic follows route; monitor one flaky probe
      does not drop/reload (confirm second probe).
- [ ] Restart persistence: accounts, route mode, nav
      state, tour/what's-new once-only.
- [ ] Narrow screen (360dp, 320dp), font 1.3/2.0 (header
      account name readable), landscape, keyboard
      open/close (menu tabs + Room: header menu way back,
      restore after shell rebuild; no floating reveal
      duplicating it), gesture nav (no resize
      mid-gesture, pinch guard), composer never covered
      while nav hidden or banner shown.
- [ ] TalkBack: nav never auto-hides under touch
      exploration; every header control labelled.
- [ ] Low-end (Galaxy A50 class, 1 account): scroll +
      streaming reply without heavy jank; sleeping
      account releases its WebView.
- [ ] Room: join, send, reply, panel hide/show, leave.
- [ ] Video ledger (desktop + Android): history clips AND
      an old block message on first open / chat switch /
      reload neither count nor mark; a new clip near the
      bottom records once with duration, scrolled-up history
      does not; a NEW block message marks blocked ~until
      estimate (or unknown), expired marker clears/hides and
      suppression sticks against the same history message;
      dialog is read-only/automatic-only on BOTH platforms
      (no +1/-1, manual seconds, mark/reset block, ceiling
      reset, or threshold anywhere); least-used sort persists
      (blocked last,
      7d/24h/1h/LRU); dialog 1h/24h/7d counts + known
      seconds, persistent observed ceiling + progress,
      weekly
      token reset from Usage labelled separate (168h block
      shows both estimates, marker never clears early on
      token reset), failed/draft copy honest;
      counts survive restart; copy never claims remaining
      quota and qualifies auto-record limits; the Video
      line is ALWAYS visible per account including zero,
      full-width under name/usage, unclipped at narrow
      sidebar + large font + many accounts (A-Z rail) and
      with blocked text. Live-account proof owed
      (2026-12-31 entry).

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
- Current status (2026-12-30, v0.5.5): **WAIVER recorded —
  Dre ordered the v0.5.5 release** (one-tap downloads +
  clean-fullscreen chrome + low-end perf) without waiting
  for the physical-device/canary gates. The gates are
  waived for this release only, not satisfied: the
  following remain UNPROVEN on physical hardware and must
  not be claimed as proven — real Android phone (incl.
  low-end/Galaxy A50 class) pass of the checklist above:
  one-tap long-press/Download/room save + top banner
  Open/Share with keyboard up, plain-text long-press
  saving nothing, 320dp/font-2.0 header name, nav
  auto-hide/return without a floating reveal, TalkBack,
  radar/auto-approve behaviour on a live account, and
  real desktop (Windows/macOS/Linux) install/upgrade.
  CI/emulator + node contract suite are the proof that
  exists; first user reports are the canary, previous
  release (v0.5.4) is the rollback. Next release: gates
  apply again unless Dre waives again on the record.
- Current status (2026-12-31, v0.5.6): local commit only,
  NOT pushed/tagged/released. The v0.5.5 waiver does not
  carry over: physical-device + canary gates apply again
  and are UNPROVEN for v0.5.6 — real Android phone
  (low-end/Galaxy A50 class) video line/dialog
  (automatic-only, always visible incl. zero), update
  download across a mid-download route switch/lock,
  private-target download refusal, suspect freeze,
  account-row wrap at 320dp/font 2.0, TalkBack; real
  desktop (Windows/macOS/Linux) install/upgrade,
  Downloads page, isolation naive-date/Intl behaviour in
  a live account page, long-card auto-approve. Node
  suite + typecheck/build + cargo fmt/clippy/test are
  the proof that exists; do not claim physical proof.
