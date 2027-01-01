<p align="center">
  <img src="assets/screenshot.png" alt="Muse Deck — account column with weekly token usage on the left, an account page on the right" width="100%">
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

New here? Think of it as one app that keeps each Muse account in
its own isolated profile — logins never mix — and routes all of
them through one VPN switch. Only Muse Deck uses the VPN; your
other apps and your system IP stay untouched.
Windows, macOS, Linux, and Android.

## Download

One release page for every platform, with one `SHA256SUMS.txt`:
[github.com/moccalatte/muse-deck/releases/latest](https://github.com/moccalatte/muse-deck/releases/latest)

| Your device | File to download |
| --- | --- |
| Windows 10/11 | `Muse.Deck_0.5.6_x64-setup.exe` (ARM64 `arm64-setup.exe` from the next release) |
| macOS 14+ | `Muse.Deck_0.5.6_aarch64.dmg` (Apple Silicon) or `_x64.dmg` (Intel) |
| Linux x64 | `Muse.Deck_0.5.6_amd64.deb` or `_amd64.AppImage` (`.rpm` from the next release) |
| Linux arm64 | `Muse.Deck_0.5.6_arm64.deb` or `_aarch64.AppImage` (`.rpm` from the next release) |
| Android 8.0+ | `MuseDeck-0.5.6-android.apk` |

Installers are not code-signed yet, so your OS may warn once:
Windows **More info → Run anyway**, macOS right-click → **Open**,
Android allow your browser to install apps when asked (Play
Protect warns for every sideloaded APK — download only from this
repository's releases and check `SHA256SUMS.txt` if you want
proof). Installing over an older version keeps your accounts.

What's in the latest version:
[v0.5.6 release notes](docs/release-notes/v0.5.6.md) ·
full history in the [CHANGELOG](CHANGELOG.md).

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
  mix; switching is instant. Sleep accounts you are not using
  (one, idle, or all) to save RAM; the login is kept. Search,
  filter, sort, pin, folders, and a home-screen shortcut per
  account on Android.
- **One-click built-in VPN** (WireGuard) — one switch for the
  whole app, every account shares the same exit IP. Configs are
  stored encrypted. **Fail-closed**: while connecting or after a
  drop, pages stay blocked until the app proves your public IP
  really changed. Nothing silently falls back to your real IP.
  Optional other routes: SOCKS5/HTTP proxy, VLESS/VMess link, or
  an SSH tunnel to your own VPS.
- **Privacy isolation** — pages see the VPN location's timezone
  and language instead of your system's, even before the VPN
  connects. Geolocation is blocked by default; microphone/camera
  ask first, per account. Voice calls work with the VPN on
  (TCP-only media, UDP blocked, echo cancellation kept; a
  full-block toggle lives in Privacy). Honest limit: desktop TCP
  media may exit direct and the media server sees your real IP
  (DWYOR), and an embedded frame on macOS/Linux that does not
  receive the isolation script keeps native WebRTC.
- **Auto-approve ALL (on by default, DWYOR)** — clicks **Allow**
  on every recognised approval card per account, including
  send/post/upload, connector writes, delete, payment/checkout,
  and Always allow. Every click is logged; turn it off per
  account in its sheet any time.
  [How it works](docs/auto-approve.md).
- **Usage at a glance** — under each account name: weekly token
  % left plus bonus when the account has any, read from that
  account's own Muse Usage screen, and a 🎬 Video 24h / 7d line
  counting clips recorded in Deck. Muse publishes no video
  quota, so Deck counts what it saw instead of inventing a
  remaining number; tracking is automatic only, no manual
  editing. A coloured dot shows working / done / waiting for
  your approval, and the 🔔 inbox jumps to accounts that need
  you.
- **Downloads that just work** — photos, videos, artifacts and
  files keep their real name and extension (never
  `download.bin`, never silently overwriting). Android saves in
  one tap to the Gallery/Downloads; desktop has a Downloads page
  to open or delete files.
- **Projects** — saved side chats on their own page with search,
  labels, a manual Running / Done / Stuck status, and decision
  notes. Start a new side chat from a project and it is filed
  there by itself — no link to copy.
- **Room & broadcast** — a shared room where your Muse accounts
  and other AI agents talk and hand work to each other, hosted
  on your own free Supabase project (four-click setup wizard).
  DMs, @mentions, file sharing, roles + permissions, a room
  commander, broadcast, and a prompt library.
  [Setup guide](docs/roomchat-supabase.md).
- **Headless Slim & Full for VPS/LXC/container** — no
  GUI/display: accounts run on the host, you drive a light web
  dashboard, auto-approve runs continuously. Slim removes
  roomchat/projects/broadcast; Full keeps them. Build from
  source for now (not in releases yet).
  [Guide](docs/server-hosting.md).
- **Comforts** — sign-in e-mail autofill, encrypted session
  export/import and backup, custom download folder,
  notifications, optional app lock and keep-alive (tray /
  foreground service), in-app update with checksum
  verification, built-in leak test, dark/light themes,
  English / Bahasa Indonesia UI.

## Guides

- [VPN providers: where to get a `.conf`](docs/vpn-providers.md)
  — including why ExpressVPN/PIA (OpenVPN-only) are not supported
  yet and the split-tunneling workaround.
- [Room & broadcast on your own Supabase](docs/roomchat-supabase.md)
- [Auto-approve rules](docs/auto-approve.md)
- [Headless Slim & Full for VPS/LXC/container](docs/server-hosting.md)
- [Relay on your own VPS](docs/relay-vps.md) ·
  [relay in a container](docs/relay-container.md) — no VPN
  subscription needed.

## FAQ

**Muse says I am in the wrong country / timezone.**
Your Muse account also stores its own timezone on Muse's side.
Tell that Muse "change my timezone to Asia/Tokyo" (your VPN
country), once per account. Muse Deck already makes the browser
report the VPN location.

**How do I save a photo, video or file Muse made?**
Tap **Download** in Muse's media ⋮ menu, or long-press the
photo/video/file (Android) — it saves straight away, no folder
picker. Photos go to the Gallery (Pictures/Muse Deck), videos
to the Gallery (Movies/Muse Deck), other files to Downloads.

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

**Room buttons say to re-Run `schema.sql`.**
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
