# Muse Deck headless — Slim & Full for VPS / LXC / container

Yes: **headless, no GUI, no display.** Accounts run in headless
Chromium on the host; you drive everything from a light web
dashboard in your own browser. While an account is awake,
auto-approve ALL (DWYOR) keeps clicking every recognised
approval card — that is the point of hosting it: it approves
continuously, 24/7, without your PC/phone being on.

## Slim vs Full

| | Slim | Full |
|---|---|---|
| Multi-account, sleep/wake, cap on awake accounts | ✅ | ✅ |
| Auto-approve ALL, continuously | ✅ | ✅ |
| VPN/proxy route, fail-closed, exit-IP proof | ✅ | ✅ |
| Weekly token + bonus, video ledger (24h/7d) | ✅ | ✅ |
| Downloads saved on the host | ✅ | ✅ |
| Screenshot viewer + click/type (login, OTP) | ✅ | ✅ |
| Projects, prompt library, broadcast, roomchat | ❌ removed | ✅ kept |

Slim is the lightweight one: those Full areas are removed from
the API (404) and the Slim image does not even contain the
roomchat sources.

## Sizing (honest)

Each awake account is one Chromium context, roughly
150–300 MB RAM. On **1 vCPU / 2 GB**: about **3–5 awake
accounts** (default cap `MUSE_DECK_MAX_ACTIVE=4`); the rest
sleep and wake in rotation. Sleeping accounts cost ~0 RAM;
their logins stay in the profile dir on disk.

## Docker

```sh
export MUSE_DECK_ADMIN_TOKEN="$(openssl rand -hex 24)"
docker compose -f deploy/docker-compose.yml up -d muse-deck-slim
# Full instead:
docker compose -f deploy/docker-compose.yml --profile full up -d muse-deck-full
```

Dashboard: `http://127.0.0.1:8787` (Slim) / `:8788` (Full).
The compose file binds localhost only — put a TLS reverse
proxy (Caddy/nginx) in front before exposing it. The admin
token controls logged-in accounts; the server refuses to
start without one.

## LXC / plain VPS (Debian/Ubuntu, systemd)

```sh
EDITION=slim MUSE_DECK_ADMIN_TOKEN="$(openssl rand -hex 24)" \
  sh deploy/install-lxc.sh
```

Installs Node + Chromium, a `musedeck` system user, and a
systemd unit capped at 2 GB / 1 CPU. `MUSE_DECK_AUTO_WAKE=1`
re-wakes accounts after a reboot — only behind a re-proven
route.

## Route (fail-closed)

Default: **blocked** — no account loads anything. Choose in
the dashboard:

- **WireGuard `.conf`** — embedded userspace WireGuard
  (wireproxy → local SOCKS5), no TUN/root needed. OpenVPN
  `.ovpn` files are refused with a clear message; generate a
  WireGuard key pair at your provider.
- **Proxy** — `socks5://` or `http://` URL.
- **Direct** — explicit no-VPN mode; the host's real IP is
  visible to Muse. Only choose this on purpose.

Before any account wakes, the exit IP is proven through the
route and must differ from the direct IP. If proof is lost
later, every account is put to sleep rather than leaking on
the direct IP. Timezone/locale presented to Muse default to
UTC + en-US, never the host's. WebRTC is disabled in-page so
UDP cannot bypass the proxy.

## Login

Wake an account, open **View / login**, and click/type in the
screenshot (email + OTP works). The session persists in
`/data/profiles/<account>` — back that volume up like a
password; anyone with it is logged in as you.

## Limits, honestly

- No official remaining video quota exists to read; the
  ledger records clips seen in Deck (24h/7d), like desktop.
- Voice calls do not work headless (no mic/speaker, WebRTC
  blocked on purpose).
- One route for the whole host (global, like desktop), not
  per-account proxies.
- Not released yet: build the image from this repo.

---

## Bahasa Indonesia (ringkas)

Headless = tanpa GUI/display. Akun jalan di Chromium headless
di VPS/LXC/container, kamu kendalikan dari dashboard web
ringan di browser. Auto-approve ALL jalan terus selama akun
bangun. Slim membuang roomchat/projek/broadcast/prompt
library; Full mempertahankannya. Spek 1c2g realistis 3–5 akun
bangun (cap bawaan 4), sisanya tidur bergantian. Rute
fail-closed: akun tidak memuat apa pun sebelum IP keluar
terbukti lewat VPN/proxy; bukti hilang = semua akun
ditidurkan, tidak bocor ke IP asli. Dashboard wajib token
admin; ikat localhost + reverse proxy TLS untuk akses jauh.
