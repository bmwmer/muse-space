// Wrong/invalid VPN config import must say so plainly.
// The wgconf.rs parser errors are specific, but plainErrorText()
// used to flatten most of them to "Something went wrong" (and a
// duplicate/invalid DNS key even matched the network pattern:
// "Could not connect. Check your connection…"), so a user who
// imported the wrong file — OpenVPN, another provider's export —
// never learned the config itself was the problem. Asserted by
// behaviour in both UI languages against the real src/i18n.ts.
// Run: node tests/wgconf-import-error.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(new URL(".", import.meta.url).pathname, "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const dir = mkdtempSync(join(tmpdir(), "wgconf-error-"));
writeFileSync(
  join(dir, "i18n.mjs"),
  ts.transpileModule(read("src/i18n.ts"), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText,
);
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
const i18n = await import(pathToFileURL(join(dir, "i18n.mjs")).href);

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Every sentence shape wgconf.rs / import_profile_inner can return
// for a wrong or damaged config.
const samples = [
  "The config file is empty.",
  "The config file is too large (max 64 KB).",
  "Section [Socks5] is not recognized. A WireGuard config only has [Interface] and [Peer].",
  // The wrong-file case: an OpenVPN .ovpn starts with bare words.
  'Line 1 is not a "Key = value" line inside [Interface]/[Peer].',
  '"postup" is rejected for safety (script/routing commands must not be embedded in a config).',
  'Key "dns" appears twice in one section.',
  "The config must have exactly one [Interface] section.",
  "The config must have exactly one [Peer] section (one location per profile).",
  'Key "fwmark" in [Interface] is not recognized and is rejected.',
  "[Interface] has no PrivateKey.",
  "PrivateKey is not valid (must be 44-character base64, 32 bytes). Make sure the .conf file is complete and unmodified.",
  "[Interface] has no Address.",
  "Address is empty.",
  'Address "10.0.0.2/33" is not a valid IP/CIDR address.',
  'AllowedIPs "10.0.0.0/x" has a non-numeric prefix.',
  'DNS "999.1.1.1" is not valid.',
  "MTU must be a number between 576 and 9000.",
  "[Peer] has no PublicKey.",
  "PublicKey is not valid (must be 44-character base64, 32 bytes).",
  "PresharedKey is not valid (must be 44-character base64, 32 bytes).",
  "[Peer] has no Endpoint (the VPN server address).",
  "Endpoint must look like host:port (example: au-syd.example.com:443).",
  'Endpoint host "-bad-.com" is not valid.',
  "Endpoint port is not a number.",
  "Endpoint port is outside 1-65535.",
  "IPv6 endpoint must look like [address]:port.",
  "The IPv6 address in Endpoint is not valid.",
  "[Peer] has no AllowedIPs.",
  "PersistentKeepalive must be a number between 0 and 65535.",
  "That is an OpenVPN config (.ovpn), not WireGuard. Muse Deck only supports WireGuard: generate/download a WireGuard .conf from your provider (Surfshark: Manual setup > WireGuard > generate a key pair first), then import that file.",
  "PrivateKey is a placeholder, not a real key. Generate a key pair in your provider's WireGuard setup first (Surfshark: Manual setup > WireGuard), then download and import the .conf again.",
  "That file is too large to be a WireGuard .conf (limit 256 KB). Pick the config file your provider gave you.",
];

// English UI keeps the parser's specific reason (it never embeds
// key values); none may degrade to generic/network wording.
i18n.setUiLanguage("en");
for (const sample of samples) {
  assert.equal(i18n.plainErrorText(sample), sample, sample);
}
ok("EN: specific config reason kept for every parser shape");

// Indonesian UI gets one plain, actionable sentence naming the
// real problem and the fix — never generic, never "check your
// connection", never raw English.
i18n.setUiLanguage("id");
for (const sample of samples) {
  const shown = i18n.plainErrorText(sample);
  assert.match(shown, /bukan file WireGuard \.conf yang valid/, sample);
  assert.match(shown, /OpenVPN/, sample);
  assert.doesNotMatch(shown, /Ada yang tidak beres|Tidak bisa menyambung/, sample);
}
ok("ID: wrong/invalid config named plainly with the fix");

// Duplicate import keeps the existing profile's name, both languages.
const duplicate =
  "This exact config is already imported as “Sydney”. Select it in the profile list instead of importing it again.";
i18n.setUiLanguage("en");
assert.match(i18n.plainErrorText(duplicate), /already imported as “Sydney”/);
i18n.setUiLanguage("id");
assert.match(i18n.plainErrorText(duplicate), /sudah terimpor sebagai “Sydney”/);
ok("duplicate config names the existing profile in both languages");

// Adversarial: a hostile/oversized embedded value must not ride
// the English passthrough, and lookalike non-config errors keep
// their existing mapping.
i18n.setUiLanguage("en");
const hostile = `Section [${"x".repeat(300)}] is not recognized.`;
assert.match(i18n.plainErrorText(hostile), /not a valid WireGuard \.conf/);
assert.match(
  i18n.plainErrorText("Could not connect. The DNS server did not answer."),
  /Could not connect/,
);
assert.match(
  i18n.plainErrorText("invalid room, name, or token"),
  /no longer valid/,
);
ok("hostile values and lookalike errors are not claimed by the config path");

console.log(`\nALL ${passed} CHECKS PASSED`);
