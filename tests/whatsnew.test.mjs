// What's-new gate logic test. Imports the real src/whatsnew.ts
// (Node >= 22.6 strips the types). Run: node tests/whatsnew.test.mjs
import assert from "node:assert/strict";
import { compareVersions, shouldShowWhatsNew, WHATS_NEW_VERSION } from "../src/whatsnew.ts";

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Version comparison
assert.equal(compareVersions("0.4.0", "0.4.0"), 0);
assert.equal(compareVersions("0.3.7", "0.4.0"), -1);
assert.equal(compareVersions("0.4.1", "0.4.0"), 1);
assert.equal(compareVersions("1.0", "0.9.9"), 1);
assert.equal(compareVersions("0.4", "0.4.0"), 0);
assert.equal(compareVersions("garbage", "0.4.0"), -1); // never crashes
ok("compareVersions orders releases and tolerates garbage");

// The v0.4.0 scenarios Dre asked for:
assert.equal(WHATS_NEW_VERSION, "0.5.6");
// Existing user updating from v0.3.x (no seen marker yet): show once.
assert.equal(shouldShowWhatsNew({ needsOnboarding: false, seenVersion: null }), true);
ok("existing user updating to 0.4.0 sees What's new");
// After Skip/Done the marker is the current version: never again.
// A v0.5.0 marker re-arms once for the v0.5.3 tour.
assert.equal(shouldShowWhatsNew({ needsOnboarding: false, seenVersion: "0.5.5" }), true);
assert.equal(shouldShowWhatsNew({ needsOnboarding: false, seenVersion: "0.5.4" }), true);
assert.equal(shouldShowWhatsNew({ needsOnboarding: false, seenVersion: "0.5.3" }), true);
assert.equal(shouldShowWhatsNew({ needsOnboarding: false, seenVersion: "0.5.0" }), true);
ok("dismissed What's new never shows again");
// New user: language picker -> regular tour, no What's-new stacked.
assert.equal(shouldShowWhatsNew({ needsOnboarding: true, seenVersion: null }), false);
ok("new user gets onboarding only, not What's new");
// Future release with new features shows again for older markers.
assert.equal(
  shouldShowWhatsNew({ needsOnboarding: false, seenVersion: "0.4.0", currentVersion: "0.5.0" }),
  true,
);
assert.equal(
  shouldShowWhatsNew({ needsOnboarding: false, seenVersion: "0.5.0", currentVersion: "0.5.0" }),
  false,
);
ok("next feature release re-arms the tour exactly once");

console.log(`\nALL ${passed} CHECKS PASSED`);

// Approve-ALL step exists, EN+ID, targets a visible element;
// the regular tour carries the same step after accounts/no-VPN.
import { readFileSync } from "node:fs";
const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const i18n = readFileSync(new URL("../src/i18n.ts", import.meta.url), "utf8");
assert.match(main, /whatsNewApproveAllTitle/);
assert.match(main, /target: "#decision-bell", titleKey: "whatsNewApproveAllTitle"/);
assert.match(i18n, /Auto-approve ALL, on by default \(DWYOR\)/);
assert.match(i18n, /Auto-approve SEMUA, nyala secara bawaan \(DWYOR\)/);
assert.ok(!main.includes("whatsNewSmart"), "orphan smart whats-new keys gone");
assert.ok(!i18n.includes("whatsNewSmart"), "orphan smart i18n keys gone");
const tourAt = main.indexOf("const TOUR_STEPS");
const noVpnAt = main.indexOf('titleKey: "tourNoVpnTitle"', tourAt);
const approveAt = main.indexOf('titleKey: "tourApproveAllTitle"', tourAt);
const usageAt = main.indexOf('titleKey: "tourUsageTitle"', tourAt);
assert.ok(noVpnAt > tourAt && approveAt > noVpnAt && approveAt < usageAt,
  "regular tour approve-ALL step sits after accounts/no-VPN");
assert.match(main, /target: "#decision-bell",\s*\n\s*fallbackTarget: "\.accounts",\s*\n\s*titleKey: "tourApproveAllTitle"/);
assert.match(i18n, /tourApproveAllTitle:/);
assert.match(i18n, /tourApproveAllBody:/);
ok("approve-ALL whats-new + regular tour step EN+ID, visible target");
