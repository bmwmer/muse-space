// Regression wiring for the 2026-12-31 Android sweep findings
// H2 / H3 / M-C / M11 plus the fresh-verifier follow-up on
// d6755c5: the periodic UpdateWorker shared none of the in-app
// check's per-hop/chunk route discipline, and the private-host
// download check resolved-then-reconnected (DNS TOCTOU: the
// second resolution inside openConnection could rebind to the
// LAN). The pure decisions are unit-tested in
// MainActivityGuardsTest.kt / PinnedHttpTest.kt; this checks
// the call sites actually consult them on every connection /
// chunk, which no JVM unit test can reach without a device.
import assert from "node:assert";
import { readFileSync } from "node:fs";

const read = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const updateCheck = read(
  "android/app/src/main/java/com/musedeck/app/UpdateCheck.kt",
);
const updateWorker = read(
  "android/app/src/main/java/com/musedeck/app/UpdateWorker.kt",
);
const pinned = read(
  "android/app/src/main/java/com/musedeck/app/PinnedHttp.kt",
);

function slice(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found: ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, `end marker not found: ${endMarker}`);
  return src.slice(start, end);
}

// ---- H2: ONE update-check fetch, route rechecked per hop/chunk ----
// The in-app check and the periodic worker must share the same
// fetch; the worker previously used a bare auto-redirect
// openConnection with a single pre-flight gate.
{
  const check = slice(
    main,
    "private fun checkForUpdates(",
    "private fun updateFoundDialog(",
  );
  assert.match(check, /fetchLatestAndroidRelease\(/);
  assert.match(
    check,
    /updateRouteAbort\(\s*routeTrafficBlocked\(\),\s*bypassConfirmed\s*\)/,
  );
  assert.doesNotMatch(main, /fetchUpdateReleasesRouteChecked/);

  const fetch = slice(
    updateCheck,
    "fun fetchLatestAndroidRelease(",
    "fun expectedChecksum(",
  );
  // Manual redirects through the pinned opener (https-only
  // hops), route gate before resolving/connecting on every
  // hop and before every body chunk, fail-closed abort kind.
  assert.match(fetch, /openPinnedPublicHttp\(/);
  assert.match(fetch, /ROUTE_BLOCKED/);
  assert.ok(
    (fetch.match(/routeBlocked\(\)/g) || []).length >= 3,
    "update fetch must recheck route per hop and per chunk",
  );
  assert.doesNotMatch(fetch, /openConnection\(\)/);

  // Worker: passes its VPN gate into the shared fetch, and a
  // mid-flight route abort records nothing and notifies
  // nothing (check stays due for the next schedule).
  assert.match(updateWorker, /fetchLatestAndroidRelease\(/);
  assert.match(updateWorker, /workerVpnBlocked\(/);
  assert.match(updateWorker, /ROUTE_BLOCKED/);
  const afterFetch = updateWorker.slice(
    updateWorker.indexOf("fetchLatestAndroidRelease("),
  );
  assert.ok(
    afterFetch.indexOf("workerVpnBlocked(") <
      afterFetch.indexOf("lastUpdateCheckMs ="),
    "worker must recheck the route before recording the check",
  );
  console.log("ok - H2 update check (in-app + worker) per hop/chunk");
}

// ---- H2: update download rechecks per connection/chunk ----
{
  const dl = slice(
    main,
    "private fun downloadInstallUpdate(",
    "private fun diagnosticsReport(",
  );
  assert.match(dl, /openPinnedPublicHttp\(/);
  assert.doesNotMatch(dl, /openConnection\(\)/);
  // open() (each hop), sums chunk loop, APK chunk loop, and a
  // final check before the installer is handed the file.
  assert.ok(
    (dl.match(/routeTrafficBlocked\(\)/g) || []).length >= 4,
    "update download must recheck route per hop and per chunk",
  );
  // A route abort discards the partial APK like a cancel does.
  assert.match(dl, /route-blocked/);
  assert.match(dl, /\.delete\(\)/);
  console.log("ok - H2 update download route recheck per hop/chunk");
}

// ---- H3: in-app download refuses private/LAN/loopback, pinned ----
// Resolve-verify-connect must be one step: the socket goes to
// an address from the verified set, never a fresh resolution.
{
  const dl = slice(
    main,
    "private fun downloadHttpToFolder(",
    "private fun roomNotifyGlobalModeLabel(",
  );
  assert.match(dl, /isBlockedDownloadUrl\(nextUrl\)/);
  assert.match(dl, /openPinnedPublicHttp\(/);
  assert.doesNotMatch(dl, /openConnection\(\)/);
  assert.doesNotMatch(dl, /getAllByName\(/);

  // The pinned opener itself: literal check, resolve, refuse
  // any non-global answer, then connect ONLY to those verified
  // addresses (InetSocketAddress from the verified list), with
  // TLS peer host = original hostname (SNI + HTTPS endpoint
  // identification), never the pinned IP.
  assert.match(pinned, /isBlockedDownloadUrl\(/);
  assert.match(pinned, /getAllByName\(/);
  assert.match(pinned, /downloadAddressesBlocked\(/);
  assert.match(pinned, /InetSocketAddress\(address, port\)/);
  assert.match(pinned, /endpointIdentificationAlgorithm = "HTTPS"/);
  assert.doesNotMatch(pinned, /openConnection\(\)/);
  console.log("ok - H3 download pinned to verified public addresses");
}

// ---- M-C: suspect freeze + adoption copies it ----
{
  const monitor = slice(
    main,
    "private fun startMonitor(",
    "private fun stopMonitor(",
  );
  // Only a proven-healthy probe clears the freeze; a failed
  // (null-IP) confirming probe must not.
  assert.match(monitor, /monitorProbeClearsSuspect\(/);
  assert.doesNotMatch(
    monitor,
    /if \(up && !IpProbe\.sameIp\(ip, lastDirectIp\)\) \{\s*monitorSuspect = false/,
  );
  const adopt = slice(
    main,
    "private fun adoptRetainedSession(",
    "private fun retireAfterAdoption(",
  );
  assert.match(adopt, /monitorSuspect = owner\.monitorSuspect/);
  console.log("ok - M-C suspect freeze survives probe failure + adoption");
}

// ---- M11: account row name/status never truncate ----
{
  const bind = slice(
    main,
    "private fun bindHolder(",
    "private fun togglePin(",
  );
  for (const field of ["name", "status", "video"]) {
    assert.match(
      bind,
      new RegExp(`holder\\.${field}\\.maxLines = Int\\.MAX_VALUE`),
      `${field} must wrap fully`,
    );
    assert.match(
      bind,
      new RegExp(`holder\\.${field}\\.ellipsize =\\s*null`),
      `${field} must not ellipsize`,
    );
  }
  // At 320dp / font 2.0 the decorative controls yield so the
  // name/status column gets the width; switch + menu (touch
  // targets) stay.
  assert.match(bind, /accountRowYieldControls\(/);
  for (const field of ["avatar", "country", "onOff"]) {
    assert.match(
      bind,
      new RegExp(`holder\\.${field}\\.visibility =`),
      `${field} must yield on narrow rows`,
    );
  }
  console.log("ok - M11 account row full wrap + yielding controls");
}

console.log("android-qa-h2h3mc-m11 PASS");
