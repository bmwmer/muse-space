#!/bin/sh
# LXC / plain VPS install (Debian/Ubuntu). Usage:
#   EDITION=slim|full MUSE_DECK_ADMIN_TOKEN=... sh deploy/install-lxc.sh
set -eu
EDITION="${EDITION:-slim}"
[ -n "${MUSE_DECK_ADMIN_TOKEN:-}" ] || { echo "set MUSE_DECK_ADMIN_TOKEN first"; exit 1; }
apt-get update
apt-get install -y --no-install-recommends nodejs npm chromium fonts-noto-core ca-certificates curl
id musedeck >/dev/null 2>&1 || useradd --system --home /var/lib/muse-deck musedeck
mkdir -p /opt/muse-deck /var/lib/muse-deck
cp -r server /opt/muse-deck/
[ "$EDITION" = "full" ] && cp -r roomchat /opt/muse-deck/server/roomchat-full || true
cd /opt/muse-deck/server && npm install --omit=dev --no-audit --no-fund
cat > /etc/muse-deck-server.env <<ENV
MUSE_DECK_EDITION=$EDITION
MUSE_DECK_ADMIN_TOKEN=$MUSE_DECK_ADMIN_TOKEN
MUSE_DECK_DATA=/var/lib/muse-deck
MUSE_DECK_MAX_ACTIVE=4
MUSE_DECK_AUTO_WAKE=1
HOST=127.0.0.1
PORT=8787
CHROMIUM_PATH=/usr/bin/chromium
ENV
chmod 600 /etc/muse-deck-server.env
chown -R musedeck:musedeck /opt/muse-deck /var/lib/muse-deck
cp deploy/muse-deck-server.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now muse-deck-server
echo "Muse Deck $EDITION headless on http://127.0.0.1:8787 — reverse-proxy with TLS for remote access."
