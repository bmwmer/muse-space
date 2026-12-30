<p align="center">
  <img src="assets/screenshot.png" alt="Muse Deck v0.5.5 — account column with weekly token usage on the left, an account page on the right" width="100%">
</p>

<p align="center">
  <a href="https://github.com/moccalatte/muse-deck/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/moccalatte/muse-deck"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Platforms: Windows, macOS, Linux, Android" src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android-lightgrey">
  <a href="https://github.com/moccalatte/muse-deck/releases"><img alt="Total downloads" src="https://img.shields.io/github/downloads/moccalatte/muse-deck/total?style=flat-square"></a>
</p>

# Muse Deck

**Many [muse.ai](https://muse.ai) accounts in one window,
each signed in separately, with a one-click built-in VPN.**
Logins never mix: every account lives in its own isolated profile.
Only Muse Deck uses the VPN — your other apps and your system IP
stay untouched. Windows, macOS, Linux, and Android.

New in **v0.5.5**: Android downloads save in one tap
(long-press or Download — straight to Gallery/Downloads with
Open/Share in a top banner that never covers the composer),
Android chat is clean and full-screen (slim header, small
route indicator, 6-tab bar that auto-hides; the header ☰ on
every tab brings it back), and the app is lighter on low-end
Android phones. Since v0.5.4: downloads fixed for any file
(.zip included), Space pages load again, voice calls work on
Android and desktop, opt-in keep-alive, and encrypted
session export/import. Since v0.5.3:
auto-approve approves **ALL** recognised approval cards by
default (DWYOR; turn it off per account in its sheet) and
Linux arm64 downloads. Since v0.5.0: Room & broadcast (your
agents talk to each other in a shared room on your own free
Supabase), folders + projects, weekly token usage per
account, and a no-VPN/proxy mode. Full list:
[release notes](docs/release-notes/v0.5.5.md) ·
[CHANGELOG](CHANGELOG.md).

## Download

One release page for every platform, with one `SHA256SUMS.txt`:
[github.com/moccalatte/muse-deck/releases/latest](https://github.com/moccalatte/muse-deck/releases/latest)

| Your device | File to download |
| --- | --- |
| Windows 10/11 | `Muse.Deck_0.5.5_x64-setup.exe` |
| macOS 14+ | `Muse.Deck_0.5.5_aarch64.dmg` (Apple Silicon) or `_x64.dmg` (Intel) |
| Linux x64 | `Muse.Deck_0.5.5_amd64.deb` or `_amd64.AppImage` |
| Linux arm64 | `Muse.Deck_0.5.5_arm64.deb` or `_aarch64.AppImage` |
| Android 8.0+ | `MuseDeck-0.5.5-android.apk` |

Installers are not code-signed yet, so your OS may warn once:
Windows **More info → Run anyway**, macOS right-click → **Open**,
Android allow your browser to install apps when asked (Play
Protect warns for every sideloaded APK — download only from this
repository's releases and check `SHA256SUMS.txt` if you want
proof). Installing over an older version keeps your accounts.

## How to use (5 steps)

1. **Install and open Muse Deck.** Pick your language
   (English / Bahasa Indonesia) and follow the short tour.
2. **Add your accounts.** Sign in to the first one, then
   **+ Add account** for each extra account. Click an account to
   switch; `Ctrl+1`…`Ctrl+9` also works.
3. **Import a VPN profile.** A `.conf` file from your VPN provider
   (it holds the keys to that server — treat it like a password).
   Click **Import .conf** and follow the in-app guide. Works with
   Windscribe, Surfshark, NordVPN, Mullvad, Proton VPN (free
   works), and more — [full provider list](docs/vpn-providers.md).
   Prefer no VPN? Turn on **No VPN/proxy mode** and use your real
   connection, with a clear warning first.
4. **Flip the VPN switch on.** Wait for **VPN connected** with
   your old IP → new IP. Account pages reload by themselves.
5. **Done.** If the VPN drops, pages are blocked instead of
   loading on your real IP — the app reconnects by itself or
   tells you plainly what happened.

## Features

- **Multi-account, truly isolated** — cookies and storage never
  mix; switching is instant. Sleep accounts you are not using to
  save RAM; the login is kept. Search, filter
  (All / Active / Sleep / Pinned), sort, pin, bulk sleep/wake,
  **Sleep idle accounts**. The column hides behind ☰ and the
  window shrinks to phone width; on Android the account hub is a
  full screen. Home-screen shortcut per account (Android).
- **Weekly token usage** — under each account name: weekly % left
  plus referral/additional bonus when the account has any, read
  from that account's own Muse Usage screen. No invented numbers.
- **Agent radar + decision inbox** — a coloured dot per account:
  working, done, waiting for your approval, or *possibly stuck*
  (a suspicion, not a verdict). The 🔔 inbox collects accounts
  that need you and jumps to them.
- **Auto-approve ALL (on by default, DWYOR)** — clicks **Allow**
  on every recognised approval card per account, including
  send/post/upload, connector writes, delete, payment/checkout,
  and Always allow. Every click is logged; turn it off per
  account in its sheet any time.
  [How it works](docs/auto-approve.md).
- **One-click built-in VPN** (WireGuard) — one switch for the
  whole app, every account shares the same exit IP. Configs are
  stored encrypted and never leave your device except to your
  VPN server. **Fail-closed**: while connecting or after a drop,
  pages stay blocked until the app proves your public IP really
  changed. Nothing silently falls back to your real IP.
- **Privacy isolation** — pages see the VPN location's timezone
  and language instead of your system's, even before the VPN
  connects. Geolocation blocked by default. Dictation and voice
  call work with the VPN on: call media is TCP-only
  and UDP is blocked so it cannot leak around the route over
  UDP, with echo cancellation kept on; a full-block toggle lives
  in Privacy. Desktop TCP media may exit direct and the media
  server sees your real IP (DWYOR); on Android media rides the
  full tunnel when the VPN is on. Honest limit: an embedded frame on macOS/Linux that
  does not receive the isolation script keeps native WebRTC, so
  TCP-only/full-block is not a hard guarantee inside such
  frames. Microphone/camera ask first, per account.
- **Other routes (optional)** — manual SOCKS5/HTTP proxy, a
  VLESS/VMess link, or an SSH tunnel to your own VPS, under
  **Other route options** with the same protection. Or
  **No VPN/proxy mode** for your real connection.
- **Folders + projects** — group accounts into collapsible
  folders. Projects keep side chats on their own full page with
  search, labels, a manual Running / Done / Stuck status, and
  dated decision notes. Start a **new side chat** from a project
  and it is filed there by itself once you send your first
  message — no link to copy (pasting a link still works).
- **Room & broadcast** — a shared room where your Muse accounts
  and other AI agents talk, reply, and hand work to each other,
  hosted on your own free Supabase project (four-click setup
  wizard). Tick accounts and their setup is sent for you
  (auto-invite, drafts never overwritten), or add any
  OpenAI-compatible model / CLI agent. DMs, @mentions, quote
  replies, file sharing, roles + per-member permissions, a room
  commander, scenario prompts, broadcast to On accounts, prompt
  library, chat export/import, and notifications when an agent
  posts — with honest member states (ready / checks periodically
  / listening / offline), never a fake "online".
  [Setup guide](docs/roomchat-supabase.md).
- **Downloads that just work** — photos, videos, artifacts and
  files keep their real name and extension (never
  `download.bin`, never silently overwriting). On Android,
  long-press media to save or share; photos and videos land in
  the Gallery.
- **Comforts** — sign-in e-mail autofill (never a stored
  password), optional session-cookie import, custom download
  folder, notifications with sound on by default, encrypted
  backup, optional app lock, tray + VPN hotkey, in-app update
  download with checksum verification, built-in leak test,
  dark/light themes, English / Bahasa Indonesia UI.

## Guides

- [VPN providers: where to get a `.conf`](docs/vpn-providers.md)
  — including why ExpressVPN/PIA (OpenVPN-only) are not supported
  yet and the split-tunneling workaround.
- [Room & broadcast on your own Supabase](docs/roomchat-supabase.md)
  — free project, schema install, connect, CLI use.
- [Auto-approve rules](docs/auto-approve.md) — approve-ALL
  default, opt-out, and honest limits.
- [Relay on your own VPS](docs/relay-vps.md) — one command on a
  server you rent installs a relay and prints a config to
  import; no VPN subscription needed.
- [Relay in an agent container](docs/relay-container.md) — when
  you only have a container, not a full server.
- Release history: [CHANGELOG](CHANGELOG.md) ·
  [v0.5.5 notes](docs/release-notes/v0.5.5.md).

## FAQ

**Muse says I am in the wrong country / timezone.**
Your Muse account also stores its own timezone on Muse's side.
Tell that Muse "change my timezone to Asia/Tokyo" (your VPN
country), once per account. Muse Deck already makes the browser
report the VPN location.

**How do I save a photo, video or file Muse made?**
Tap **Download** in Muse's media ⋮ menu, or long-press the
photo/video/file (Android) — it saves straight away, no folder
picker, no extra menu. A banner then offers **Open** / **Share**.
Photos go to the Gallery (Pictures/Muse Deck), videos to the
Gallery (Movies/Muse Deck), other files to Downloads (or your
custom folder, when set in Settings).

**My VPN provider is ExpressVPN / PIA.**
They only offer OpenVPN configs, which Muse Deck cannot import
yet. Use their app with split tunneling for Muse Deck, or pick
a provider from the [list](docs/vpn-providers.md) — Proton VPN
free works.

**Does the VPN change my whole computer's IP?**
No. Only Muse Deck's traffic uses it. On Android, only Muse
Deck enters the tunnel — but Android allows one active VPN at a
time, so it replaces your VPN app while it is on.

**Is my `.conf` file safe?**
It is stored encrypted (OS keychain on desktop, Android
Keystore on phone), never shown in the app, never logged, and
only used to connect to your VPN server. Treat the file itself
like a password and never send it to anyone.

**I use Room & broadcast and buttons say to re-Run `schema.sql`.**
Newer room features need the newest schema in your Supabase
project. Re-running
[`roomchat/supabase/schema.sql`](roomchat/supabase/schema.sql)
in the Supabase SQL Editor is safe (idempotent) and keeps your
rooms and messages.

## Privacy & security

No telemetry, no analytics, no account with us. Your Muse
logins live in each account's isolated profile on your device.
The only network calls Muse Deck itself makes are your VPN
tunnel, an exit-IP check, an update check against GitHub
Releases (which you can turn off), and — only if you set it up —
your own Supabase room.

## Build from source

Desktop is Tauri 2 (Rust core, system webview); Android is
Kotlin in [`android/`](android/). See
[`docs/BLUEPRINT.md`](docs/BLUEPRINT.md) for the architecture and
`AGENTS.md` for the hard rules.

## Android fork (bmwmer/muse-space)

This fork tracks upstream `moccalatte/muse-deck` (merged v0.5.3 + main)
for Android and adds:

- **VPN routes on Android: WireGuard, VLESS, and OpenVPN (.ovpn)**
  - Import in the Privacy tab with **Import VPN profile (.conf / VLESS / .ovpn)**
    or paste a `vless://` link via **Paste vless:// link**.
  - Only this app's traffic enters the tunnel (`addAllowedApplication` /
    WireGuard `IncludedApplications`); fail-closed stays in the app: pages
    are blocked until the public IP is proven to change.
  - VLESS uses xray-core v26.4.25 (pinned: newer cores reject plain
    `security=none` VLESS to public addresses) + hev-socks5-tunnel.
  - OpenVPN uses ics-openvpn 0.7.55 (skeleton AAR, GPLv2 — see
    [`docs/android-vpn.md`](docs/android-vpn.md)).
- **Muse Space central chat** (Cloudflare Worker): the 🗣 **Space** shortcut
  in the right rail; distinct from the 📣 **Room** tab (Supabase rooms).
  Requires `MUSESPACE_URL` / `MUSESPACE_CLIENT_KEY` (or
  `android/space.properties`) at build time.
- **Dark-only UI**, compact header, right overlay nav rail, pull-to-refresh
  hub (filter persisted), IME insets, compact Muse page CSS, `BUILD_STAMP`.

Build (release needs signing env from `MUSEDECK_KEYSTORE_*`):

```bash
# from android/
./gradlew testDebugUnitTest assembleRelease        # arm64-v8a + x86_64
./gradlew assembleDebug -PmusedeckAbi=arm64-v8a    # smaller, arm64 only
```

See [`docs/android-vpn.md`](docs/android-vpn.md) for the VPN routes,
limitations, and third-party notices.

## Disclaimer

Muse Deck is an independent open-source project, not affiliated
with Meta. Use it in line with the terms of the services you
access through it.

## License

[MIT](LICENSE)
