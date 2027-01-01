// Release matrix: Windows ARM64 + Linux rpm (x64/arm64) join
// from the next release (owner order 2027-01-01); no iOS.
// Run: node tests/release-matrix.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

for (const wf of [".github/workflows/ci.yml", ".github/workflows/release.yml"]) {
  const y = read(wf);
  assert.ok(y.includes("windows-11-arm"), `${wf}: windows arm runner`);
  assert.ok(
    y.includes("target: aarch64-pc-windows-msvc"),
    `${wf}: windows arm64 target`,
  );
  assert.equal(
    y.split("bundles: appimage,deb,rpm").length - 1,
    2,
    `${wf}: rpm on both linux arches`,
  );
  assert.ok(y.includes("bundle/rpm/*.rpm"), `${wf}: rpm uploaded`);
  assert.ok(
    y.includes("Verify every bundle produced a file"),
    `${wf}: missing bundle fails hard, never silent`,
  );
  assert.ok(!/ios/i.test(y), `${wf}: no iOS`);
}
ok("ci+release matrix carries windows-arm64 and linux rpm x2");

const rel = read(".github/workflows/release.yml");
assert.ok(
  rel.includes("ls *_arm64-setup.exe *_x86_64.rpm *_aarch64.rpm"),
  "release hard-asserts the new assets before checksums",
);
ok("release page cannot silently drop the new assets");

const xray = read("scripts/fetch-xray.mjs");
assert.ok(xray.includes("Xray-windows-arm64-v8a.zip"), "xray arm64 asset");
assert.ok(xray.includes('"win32-arm64"'), "xray host map");
const wire = read("scripts/fetch-wireproxy.mjs");
assert.ok(
  wire.includes("buildWindowsArm64") && wire.includes("0xaa64"),
  "wireproxy windows arm64 built from pinned source, PE checked",
);
ok("sidecars exist for windows arm64");

const upd = read("src-tauri/src/update.rs");
assert.ok(
  upd.includes('("windows", "aarch64", _) => &["arm64-setup.exe"]'),
  "updater picks arm64 installer on windows arm64, never x64",
);
assert.ok(upd.includes('"x86_64.rpm"') && upd.includes('"aarch64.rpm"'));
assert.ok(
  upd.includes("LinuxFormat::Deb") && upd.includes("LinuxFormat::Rpm")
    && upd.includes("detect_linux_format"),
  "linux updater is install-format aware (deb/rpm/AppImage)",
);
ok("updater asset pick is arch-correct");

const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
assert.deepEqual(conf.bundle.linux.rpm.depends, ["webkit2gtk4.1", "gtk3"]);
ok("rpm depends declared");
const tmpl = read("docs/release-notes/TEMPLATE.md");
assert.ok(tmpl.includes("## What's new in vX.Y.Z"));
assert.ok(!tmpl.includes("## What's new since"));
assert.ok(rel.includes("What's new in {tag}"));
assert.ok(rel.includes("layered whats-new"));
const readme = read("README.md");
assert.ok(!/New in \*\*v\d|Since v\d/.test(readme),
  "README timeless, no layered whats-new");
ok("release notes template + gate: latest version only");

console.log(`release-matrix: ${passed} passed`);
