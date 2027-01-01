<!-- Copy to docs/release-notes/vX.Y.Z.md for a release.
     Keep it to THIS version only: no "What's new since vA"
     layering, no "Everything from vB and earlier" recap —
     older versions live in CHANGELOG.md. The release gate
     in .github/workflows/release.yml enforces the heading
     and rejects the layered wording. -->

# Muse Deck vX.Y.Z

One release for every platform: Windows (x64 + ARM64), macOS
(Apple Silicon + Intel), Linux (x64 + arm64, deb/AppImage/rpm),
the Android APK, and the headless Slim & Full server editions,
with one `SHA256SUMS.txt`. Installing over an older version
keeps your accounts.

## What's new in vX.Y.Z

- **Headline change.** One or two plain sentences a new user
  understands: what it does, where it lives, any honest limit.
- **Next change.** Same shape. Fixes that users feel get a
  line; internal refactors do not.

## Upgrading

- Install over your old version — accounts and settings kept.
- **Room users:** say whether `roomchat/supabase/schema.sql`
  changed; if it did, re-Run it once in the Supabase SQL
  Editor (safe, idempotent, keeps rooms and messages).

## Download

| Your device | File |
| --- | --- |
| Windows 10/11 | `Muse.Deck_X.Y.Z_x64-setup.exe` or `_arm64-setup.exe` |
| macOS 14+ | `Muse.Deck_X.Y.Z_aarch64.dmg` (Apple Silicon) or `_x64.dmg` (Intel) |
| Linux x64 | `Muse.Deck_X.Y.Z_amd64.deb`, `_amd64.AppImage`, or `_x86_64.rpm` |
| Linux arm64 | `Muse.Deck_X.Y.Z_arm64.deb`, `_aarch64.AppImage`, or `_aarch64.rpm` |
| Android 8.0+ | `MuseDeck-X.Y.Z-android.apk` |
| VPS/LXC/container | Headless Slim & Full — see `docs/server-hosting.md` |

Installers are not code-signed yet: Windows **More info →
Run anyway**, macOS right-click → **Open**, Android allow
installs from your browser (Play Protect warns for every
sideloaded APK). Verify downloads with `SHA256SUMS.txt` if
you want proof.

Full history: [CHANGELOG](../../CHANGELOG.md).
