#!/bin/sh
# LXC / plain VPS install (Debian/Ubuntu). Usage (any cwd):
#   EDITION=slim|full MUSE_DECK_ADMIN_TOKEN=<long-random> sh deploy/install-lxc.sh
# Dry-run (CI gate, prints the plan, changes nothing):
#   MUSE_DECK_LXC_DRY_RUN=1 EDITION=full sh deploy/install-lxc.sh
set -eu
EDITION="${EDITION:-slim}"
case "$EDITION" in
  slim|full) ;;
  *) echo "EDITION must be slim or full (got: $EDITION)" >&2; exit 1 ;;
esac
# Resolve the repo root from this script's location, never the
# caller's cwd: `sh /path/to/deploy/install-lxc.sh` from anywhere
# must find server/ and deploy/ beside it.
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(dirname -- "$SCRIPT_DIR")"
[ -f "$REPO_ROOT/server/server.mjs" ] || {
  echo "cannot find server/server.mjs next to this script (looked in $REPO_ROOT)" >&2; exit 1; }
[ -f "$SCRIPT_DIR/muse-deck-server.service" ] || {
  echo "cannot find deploy/muse-deck-server.service" >&2; exit 1; }
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64) WP_ARCH=amd64; WP_SHA="e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c" ;;
  aarch64|arm64) WP_ARCH=arm64; WP_SHA="370e00bd2167960d1ecd1c3c1439715bbaa94a0a110a2040468670c9af6021b6" ;;
  *) echo "unsupported architecture: $ARCH (wireproxy pin exists for amd64/arm64)" >&2; exit 1 ;;
esac
if [ "${MUSE_DECK_LXC_DRY_RUN:-}" = "1" ]; then
  echo "dry-run: edition=$EDITION repo=$REPO_ROOT arch=$WP_ARCH"
  echo "dry-run: would apt-install nodejs npm chromium fonts-noto-core ca-certificates curl"
  echo "dry-run: would install wireproxy v1.1.3 ($WP_ARCH, sha256 $WP_SHA) to /usr/local/bin/wireproxy"
  echo "dry-run: would stage $REPO_ROOT/server beside /opt/muse-deck/server (npm ci from lockfile), swap atomically, restart + health-check, roll back on failure"
  [ "$EDITION" = "full" ] && echo "dry-run: would copy $REPO_ROOT/roomchat -> staged server/roomchat-full"
  echo "dry-run: would write /etc/muse-deck-server.env (0600) + systemd unit, enable + restart"
  exit 0
fi
[ -n "${MUSE_DECK_ADMIN_TOKEN:-}" ] || {
  echo "set MUSE_DECK_ADMIN_TOKEN (min 16 chars) — the dashboard controls logged-in accounts" >&2; exit 1; }
[ "${#MUSE_DECK_ADMIN_TOKEN}" -ge 16 ] || {
  echo "MUSE_DECK_ADMIN_TOKEN too short (min 16 chars)" >&2; exit 1; }
[ "$(id -u)" = "0" ] || { echo "run as root (apt + systemd)" >&2; exit 1; }
apt-get update
apt-get install -y --no-install-recommends nodejs npm chromium fonts-noto-core ca-certificates curl
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || {
  echo "Node >= 18 required, found $(node --version) — install a newer Node and re-run" >&2; exit 1; }
# wireproxy (userspace WireGuard): without it the WireGuard route
# can never start on LXC. Pinned + checksum-verified, same pin as
# scripts/fetch-wireproxy.mjs and deploy/Dockerfile.
WP_TMP="$(mktemp -d)"
trap 'rm -rf "$WP_TMP"' EXIT INT TERM
curl -fsSL -o "$WP_TMP/wireproxy.tar.gz" \
  "https://github.com/windtf/wireproxy/releases/download/v1.1.3/wireproxy_linux_${WP_ARCH}.tar.gz"
echo "${WP_SHA}  $WP_TMP/wireproxy.tar.gz" | sha256sum -c -
tar -xzf "$WP_TMP/wireproxy.tar.gz" -C "$WP_TMP" wireproxy
# Atomic wireproxy replace: a running tunnel never sees a
# half-written binary.
install -m 755 "$WP_TMP/wireproxy" /usr/local/bin/.wireproxy.new
mv /usr/local/bin/.wireproxy.new /usr/local/bin/wireproxy
id musedeck >/dev/null 2>&1 || useradd --system --home /var/lib/muse-deck musedeck
mkdir -p /opt/muse-deck /var/lib/muse-deck
# Stage the new server beside the live one and install deps
# there: deleting the live tree first (the old flow) left a
# broken/no server when cp or npm ci failed mid-upgrade, and
# `enable --now` never restarted a running service, so upgrades
# silently kept serving the old code.
STAGE="/opt/muse-deck/.server.new.$$"
OLD="/opt/muse-deck/.server.old.$$"
rm -rf "$STAGE" "$OLD"
cp -r "$REPO_ROOT/server" "$STAGE"
rm -rf "$STAGE/node_modules"
[ "$EDITION" = "full" ] && cp -r "$REPO_ROOT/roomchat" "$STAGE/roomchat-full" || true
if ! (cd "$STAGE" && npm ci --omit=dev --no-audit --no-fund); then
  rm -rf "$STAGE"
  echo "npm ci failed in staging — live server untouched" >&2
  exit 1
fi
chown -R musedeck:musedeck "$STAGE"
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
chmod 700 /var/lib/muse-deck
chown -R musedeck:musedeck /var/lib/muse-deck
cp "$SCRIPT_DIR/muse-deck-server.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable muse-deck-server >/dev/null
# Swap staged -> live (same filesystem, rename is atomic), then
# RESTART so an upgrade actually runs the new code, and prove
# health before dropping the old tree. Any failure rolls the
# old tree back and restarts it.
if [ -d /opt/muse-deck/server ]; then mv /opt/muse-deck/server "$OLD"; fi
if ! mv "$STAGE" /opt/muse-deck/server; then
  echo "swap failed — rolling back" >&2
  if [ -d "$OLD" ]; then mv "$OLD" /opt/muse-deck/server; fi
  systemctl restart muse-deck-server || true
  exit 1
fi
healthy=0
if systemctl restart muse-deck-server; then
  i=0
  while [ "$i" -lt 15 ]; do
    if curl -fsS --max-time 2 http://127.0.0.1:8787/healthz >/dev/null 2>&1; then
      healthy=1; break
    fi
    i=$((i + 1)); sleep 1
  done
fi
if [ "$healthy" != "1" ]; then
  echo "new server did not become healthy — rolling back" >&2
  systemctl stop muse-deck-server || true
  rm -rf /opt/muse-deck/server
  if [ -d "$OLD" ]; then
    mv "$OLD" /opt/muse-deck/server
    systemctl restart muse-deck-server || true
  fi
  exit 1
fi
rm -rf "$OLD"
echo "Muse Deck $EDITION headless on http://127.0.0.1:8787 — reverse-proxy with TLS for remote access."
