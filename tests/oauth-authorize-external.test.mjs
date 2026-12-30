// Connector/MCP OAuth authorize regression (issue #5). Login to a
// connector threw the provider authorize page to the system
// browser (Firefox), losing the account session and VPN route:
// the Android popup first navigation to an external host was
// assumed target=_blank, the extlink init script signalled
// window.open/clicks on the authorize URL, a gestured main-frame
// navigation opened externally, and desktop denied/threw it out
// the same way. An authorize URL whose redirect_uri returns to
// muse.ai must stay in-app (popup or main frame) on both
// platforms; plain external links still leave.
// Run: node tests/oauth-authorize-external.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const kotlin = read("android/app/src/main/java/com/musedeck/app/ExternalLinks.kt");
const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const rust = read("src-tauri/src/extlink.rs");
const lib = read("src-tauri/src/lib.rs");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// The JS authorize check is one twin in both init scripts: the
// helper block must be byte-identical so Android and desktop
// cannot drift apart on what stays in-app.
function helperBlock(source) {
  const start = source.indexOf("  function isInAppHost(host) {");
  assert.notEqual(start, -1, "isInAppHost helper present");
  const endMarker = "    } catch (e) { return null; }\n  }\n";
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, "isExternal helper present");
  return source.slice(start, end + endMarker.length);
}
const kotlinHelpers = helperBlock(kotlin);
const rustHelpers = helperBlock(rust);
assert.equal(kotlinHelpers, rustHelpers);
ok("init-script OAuth helpers identical in Kotlin and Rust twins");

// Run the shipped JS check itself, not a reimplementation.
const isOAuthAuthorize = new Function(
  "IN_APP",
  "location",
  `${kotlinHelpers}\nreturn isOAuthAuthorize;`,
)(["muse.ai"], { hostname: "muse.ai", href: "https://muse.ai/" });
const oauth = (raw) => isOAuthAuthorize(new URL(raw));

for (const raw of [
  "https://provider.example/oauth/authorize?client_id=abc&response_type=code&redirect_uri=https%3A%2F%2Fmuse.ai%2Fapi%2Fcallback",
  "https://auth.provider.example/authorize?code_challenge=xyz&redirect_uri=https%3A%2F%2Fwww.muse.ai%2Fcb",
  "https://provider.example/oauth/authorize?redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
  "https://provider.example/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
  "https://fc.provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
]) {
  assert.equal(oauth(raw), true, raw);
}
ok("provider authorize URLs returning to muse.ai stay in-app (JS twin)");

for (const raw of [
  "https://github.com/moccalatte/muse-deck/releases",
  "https://provider.example/login?next=/home",
  "https://provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fevil.example%2Fcb",
  "https://provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai.evil.example%2Fcb",
  "https://provider.example/oauth/authorize?client_id=abc&redirect_uri=http%3A%2F%2Fmuse.ai%2Fcb",
  "https://provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb&redirect_uri=https%3A%2F%2Fevil.example%2Fcb",
  "https://provider.example/start?client_id=&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
  "http://provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
  "https://user@provider.example/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
  "https://192.168.1.1/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
  "https://localhost/oauth/authorize?client_id=abc&redirect_uri=https%3A%2F%2Fmuse.ai%2Fcb",
]) {
  assert.equal(oauth(raw), false, raw);
}
ok("non-OAuth / foreign-redirect URLs are not authorize URLs (JS twin)");

// Native twins refuse to hand authorize URLs to the system
// browser, so even a forged signal cannot throw one out.
assert.match(kotlin, /fun isOAuthAuthorizeUrl\(raw: String\?\): Boolean/);
assert.match(kotlin, /if \(isOAuthAuthorizeUrl\(raw\)\) return null/);
assert.match(rust, /pub fn is_oauth_authorize_url\(url: &Url\) -> bool/);
assert.match(rust, /if is_oauth_authorize_url\(url\) \{\s*return None;/);
assert.match(
  rust,
  /_ if is_oauth_authorize_url\(url\) => NavigationOutcome::AllowInApp/,
);
ok("native twins: authorize never external, desktop navigation allows it");

// Android wiring: popup first navigation and gestured main-frame
// navigation both keep authorize in-app, and a popup already in
// an OAuth flow keeps provider/IdP hops inside.
assert.match(
  main,
  /!isInAppHost\(url\.host\) &&\s*!ExternalLinks\.isOAuthAuthorizeUrl\(url\.toString\(\)\)/,
);
assert.match(
  main,
  /if \(ExternalLinks\.isOAuthAuthorizeUrl\(url\.toString\(\)\)\) \{\s*return false\s*\}\s*if \(isPopup && popupOAuthFlow\) return false/,
);
assert.match(main, /popupOAuthFlow = true/);
ok("Android popup first-nav + main-frame gesture keep OAuth in-app");

// Desktop wiring: the OAuth popup callback loads instead of the
// sign-in close-and-reload interception, and provider hops stay
// in the popup.
assert.match(lib, /let oauth_popup = extlink::is_oauth_authorize_url\(&url\)/);
assert.match(lib, /if oauth_popup \{\s*\/\/ Connector\/MCP callback/);
assert.match(lib, /if oauth_popup && url\.scheme\(\) == "https" \{\s*return true;/);
ok("desktop OAuth popup callback loads, provider hops stay in popup");

// Plain external links still leave through the signal on both.
assert.match(kotlinHelpers, /if \(isOAuthAuthorize\(u\)\) return null;/);
assert.match(kotlin, /__muse-deck-external\//);
assert.match(rust, /__muse-deck-external\//);
ok("external-link signal path unchanged for non-OAuth links");

console.log(`\nALL ${passed} CHECKS PASSED`);
