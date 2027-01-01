#!/bin/sh
# Ambil binary besar dependensi VPN Android yang TIDAK disimpan di git:
# - xray-core v26.4.25 (Android arm64-v8a + amd64) -> jniLibs/<abi>/libxray.so
# - ics-openvpn 0.7.55 skeleton AAR (mysteriumnetwork/openvpn_dart) -> app/libs/
# hev-socks5-tunnel (.so) kecil dan ikut di git.
# Jalankan dari root repo: sh scripts/fetch-android-vpn-deps.sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
APP="$ROOT/android/app"
LIBDIR="$APP/libs"
JNI="$APP/src/main/jniLibs"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$LIBDIR" "$JNI/arm64-v8a" "$JNI/x86_64"

sha256_of() { # file
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    else
        shasum -a 256 "$1" | cut -d' ' -f1
    fi
}

check_sha() { # file expected
    got="$(sha256_of "$1")"
    if [ "$got" != "$2" ]; then
        echo "SHA-256 tidak cocok untuk $1: $got (harus $2)" >&2
        exit 1
    fi
}

fetch() { # url out expected_sha256
    if [ -f "$2" ]; then
        got="$(sha256_of "$2")"
        if [ "$got" = "$3" ]; then
            echo "OK (sudah ada): $2"
            return 0
        fi
    fi
    echo "Mengunduh $1"
    curl -fsSL --retry 3 --max-time 300 -o "$2.tmp" "$1"
    check_sha "$2.tmp" "$3"
    mv "$2.tmp" "$2"
}

# --- Xray-core v26.4.25 (rilis terakhir yang masih menerima VLESS polos security=none) ---
XRAY_BASE="https://github.com/XTLS/Xray-core/releases/download/v26.4.25"
fetch "$XRAY_BASE/Xray-android-arm64-v8a.zip" "$TMP/arm64.zip" \
    "42728d59eef3dc28c76918dbda86c6a8401104e70934dd59e5e7edb667b85e73"
fetch "$XRAY_BASE/Xray-android-amd64.zip" "$TMP/amd64.zip" \
    "966334d8aae354a02f9192b7c8a0ec2ae175df44953217738e8592afed9d09af"
mkdir -p "$TMP/a64" "$TMP/a64x"
unzip -q -o "$TMP/arm64.zip" -d "$TMP/a64"
unzip -q -o "$TMP/amd64.zip" -d "$TMP/a64x"
cp "$TMP/a64/xray" "$JNI/arm64-v8a/libxray.so"
cp "$TMP/a64x/xray" "$JNI/x86_64/libxray.so"
chmod 755 "$JNI/arm64-v8a/libxray.so" "$JNI/x86_64/libxray.so"

# --- ics-openvpn 0.7.55 skeleton AAR (GPLv2, provenance di repo openvpn_dart) ---
AAR_URL="https://raw.githubusercontent.com/mysteriumnetwork/openvpn_dart/master/android/localmaven/network/mysterium/openvpn/icsopenvpn/0.7.55-myst/icsopenvpn-0.7.55-myst.aar"
fetch "$AAR_URL" "$LIBDIR/icsopenvpn-0.7.55-myst.aar" \
    "3d19e450abb5b58d9b7456e7fc1eb0f5e4eed9c7d4105f15e2ec17f654f8f37d"

echo "Selesai: libxray.so + icsopenvpn AAR siap. (libhev-socks5-tunnel.so sudah ada di jniLibs via git.)"
