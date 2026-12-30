# Android VPN routes (fork bmwmer/muse-space)

Android supports three route kinds. Import in **Privacy → Import VPN
profile (.conf / VLESS / .ovpn)**, or paste a `vless://` link via **Paste
vless:// link**. File kind is detected from content:

| Kind | Input | Engine | Summary shown |
| --- | --- | --- | --- |
| WireGuard | `.conf` with `[Interface]` | official `com.wireguard.android:tunnel` | `host:port` |
| VLESS | `vless://uuid@host:port?...` link (file or pasted) | xray-core **v26.4.25** + hev-socks5-tunnel 2.21.0 | `VLESS host:port · TLS/REALITY` |
| OpenVPN | `.ovpn` with inline `<ca>`/`<cert>`/`<key>` and inline `<auth-user-pass>` | ics-openvpn 0.7.55 (skeleton AAR) | `OpenVPN host:port` |

**Manage profiles** (Privacy → Manage VPN profiles) lists each profile
with its kind and lets you: use it, rename, **replace content from file…**
(re-detect kind), or delete.

## Fail-closed model

The app-level state machine (unchanged from upstream) blocks account
pages until the public IP is proven to change.

- WireGuard: `IncludedApplications = this package` (injected by the app).
- VLESS: `RouteVpnService` is a `VpnService` using
  `addAllowedApplication(packageName)`, IPv4 + IPv6 routes into one TUN;
  hev-socks5-tunnel forwards TUN to xray's local SOCKS5. If the xray
  process exits unexpectedly, the service stops hev and reports the route
  down so the app fails closed.
- OpenVPN: ics-openvpn `VpnProfile` with `mPersistTun = true` and
  `mBlockUnusedAddressFamilies = true`; status comes from `VpnStatus`.
- Switching routes stops the previous tunnel first (Android allows one
  active VPN).

## Limitations

- **VLESS core is pinned to v26.4.25.** xray-core ≥ v26.7.11/v26.10.21
  rejects VLESS with `security=none` (plain) to public addresses. For
  plain VLESS links (e.g. public gateways) the older core is required;
  for TLS/REALITY servers the core can be upgraded. Supported transports:
  `tcp` (+`headerType=http`), `ws`, `grpc`, `httpupgrade`; flow
  `xtls-rprx-vision`; `security` none/tls/reality.
- VLESS/OVPN are **Android only**; the desktop build keeps its existing
  WireGuard/VLESS(xray)/SSH/proxy routes.
- OpenVPN configs must carry inline cert/key (or auth-user-pass inline),
  not keystore-based certificates.
- Native binaries: xray-core v26.4.25 (MPL-2.0) as `libxray.so` in
  `jniLibs/{arm64-v8a,x86_64}`; hev-socks5-tunnel 2.21.0 (GPLv2) built
  with NDK r28c as `libhev-socks5-tunnel.so`; ics-openvpn 0.7.55 skeleton
  AAR from `mysteriumnetwork/openvpn_dart` (`libs/icsopenvpn-0.7.55-myst.aar`,
  GPLv2, provenance in that repo's `android/localmaven/PROVENANCE.md`).
  This fork is distributed under MIT; the bundled OpenVPN/hev components
  remain under GPLv2 and the combined distribution must comply with
  their licenses.
