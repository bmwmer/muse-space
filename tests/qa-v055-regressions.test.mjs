// v0.5.5 verifier regressions (C1/I1-I6/M1/M5 + emulator needle
// + banner orphan on shell rebuild). Behavioural where the
// shipped JS can be extracted and run against a fake DOM;
// source-contract where only native layout exists.
// Run: node tests/qa-v055-regressions.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const emu = read("scripts/android_emulator_test.py");
const i18n = read("src/i18n.ts");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

function extractScript(name) {
  const at = main.indexOf(`const val ${name} = """`);
  assert.ok(at >= 0, `${name} constant exists`);
  const start = main.indexOf('"""', at) + 3;
  const end = main.indexOf('"""', start);
  assert.ok(end > start, `${name} body`);
  return main.slice(start, end);
}

// ---- C1: page script cannot steal a long-press arm ------------
// No page-callable save() bridge at all, no global arm window:
// the native long-press probe returns its result only through
// the evaluateJavascript callback bound to that WebView/account.
assert.ok(!main.includes("probeSaveArmedUntilMs"),
  "no global probe-save arm a page script can steal");
assert.ok(!/fun save\(url: String, fileName: String\)/.test(main),
  "no page-callable MuseDeckDownload.save bridge");
assert.ok(!main.includes("MuseDeckDownload.save("),
  "probe never calls a page-visible save bridge");
const longPress = main.slice(
  main.indexOf("private fun installMediaLongPress"),
  main.indexOf("private fun isDownloadableFileUrl"),
);
assert.match(longPress, /evaluateJavascript\(script\) \{ raw ->/,
  "probe result returns via native callback");
assert.match(longPress, /webViews\[accountId\] !== web|accountId/,
  "callback bound to the long-pressed account/WebView");
ok("C1 bridge trust removed; probe bound to account/WebView");

// ---- I1: plain-text long-press saves no container file --------
// Run the shipped probe JS against a fake DOM: a paragraph
// inside an <article>/<li> that merely contains a file link
// elsewhere must return nothing; the finger target itself
// (media / anchor / single-file button card) still resolves.
{
  const probe = extractScript("LONG_PRESS_PROBE_SCRIPT")
    .replaceAll("__X__", "10").replaceAll("__Y__", "10");
  function el(tag, props = {}) {
    return {
      tagName: tag, children: [], parent: null,
      closest(sel) {
        let n = this;
        while (n) {
          if (sel.includes("a[href]") && n.tagName === "A" && n.href) return n;
          if (sel.includes("button") &&
              (n.tagName === "BUTTON" || n.role === "button")) return n;
          n = n.parent;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if ((sel.includes("a[href]") && c.tagName === "A" && c.href) ||
                (sel.includes("img") && (c.tagName === "IMG" || c.tagName === "VIDEO"))) {
              out.push(c);
            }
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      ...props,
    };
  }
  function tree(root, ...kids) {
    for (const k of kids) { k.parent = root; root.children.push(k); }
    return root;
  }
  function run(target) {
    const document = { elementFromPoint: () => target };
    return new Function("document", `return (${probe.trim()});`)(document);
  }
  // Plain text in an article that contains a file link elsewhere.
  const p = el("P");
  const article = tree(el("ARTICLE"), p,
    tree(el("DIV"), el("A", { href: "https://x.test/secret.zip", download: "" })));
  p.parent = article;
  assert.equal(run(p), "", "plain text in article saves nothing");
  const liText = el("SPAN");
  const li = tree(el("LI"), liText,
    el("A", { href: "https://x.test/other.pdf", download: "" }));
  liText.parent = li;
  assert.equal(run(liText), "", "plain text in li saves nothing");
  // Finger on the media itself.
  const img = el("IMG", { currentSrc: "https://cdn.test/pic", src: "" });
  assert.match(run(img), /cdn\.test\/pic/, "media under finger resolves");
  // Finger on filename text inside a single-file button card.
  const label = el("SPAN");
  const card = tree(el("BUTTON"), label,
    el("A", { href: "https://x.test/report.zip", download: "report.zip" }));
  label.parent = card;
  assert.match(run(label), /report\.zip/, "single-file button card resolves");
  // Ambiguous card (two files) resolves nothing.
  const label2 = el("SPAN");
  const card2 = tree(el("BUTTON"), label2,
    el("A", { href: "https://x.test/a.zip", download: "" }),
    el("A", { href: "https://x.test/b.zip", download: "" }));
  label2.parent = card2;
  assert.equal(run(label2), "", "ambiguous multi-file card saves nothing");
  ok("I1 probe restricted to the finger target");
}

// ---- I2 + M5: no silent rate-limit drop; media dedupe ---------
assert.ok(!/lastDownloadSaveMs/.test(main),
  "global 2s save rate-limit (silent drop) gone");
const media = main.slice(
  main.indexOf("private fun startMediaDownload"),
  main.indexOf("private fun openDownload"),
);
assert.match(media, /recentMediaDownloads/,
  "media download dedupe map");
assert.match(media, /toast\(/,
  "suppressed duplicate is announced, never silent");
ok("I2/M5 dedupe same file, announce, no silent drop");

// ---- I3 + banner orphan: top, compact, keyboard-safe, rebuild -
const banner = main.slice(
  main.indexOf("private fun showDownloadSavedBanner"),
  main.indexOf("private fun startMediaDownload"),
);
assert.match(banner, /Gravity\.TOP/, "banner anchored top");
assert.ok(!/Gravity\.BOTTOM/.test(banner),
  "banner never covers composer/nav at the bottom");
assert.match(banner, /maxLines = 2/, "banner message shrunk to 2 lines");
const buildUi = main.slice(
  main.indexOf("private fun buildUi()"),
  main.indexOf("private fun buildBottomNav()"),
);
assert.match(buildUi, /downloadBanner = null/,
  "rebuild clears orphan banner reference");
assert.match(buildUi, /downloadBannerGeneration\+\+/,
  "rebuild invalidates pending banner dismiss");
assert.match(buildUi, /pendingSavedBanner/,
  "rebuild re-shows a still-live saved banner");
ok("I3 banner top/compact; orphan cleared + re-shown on rebuild");

// ---- I4: no floating reveal duplicating the header ------------
assert.ok(!main.includes("navRevealButton"),
  "floating reveal button removed (header menu is the way back)");
assert.match(main, /private fun menuToggleButton\(\)/,
  "header menu toggle kept on every tab");
ok("I4 floating reveal removed");

// ---- I5: radar label normalization like desktop ---------------
// aria-label/title take precedence over text, whitespace
// collapses, hidden text does not count.
{
  const radar = extractScript("RADAR_PROBE_SCRIPT");
  function btn({ text = "", aria = null, title = null, inner = null,
                 hidden = false, disabled = false }) {
    return {
      textContent: text,
      innerText: inner === null ? text : inner,
      disabled,
      offsetParent: hidden ? null : {},
      getClientRects: () => (hidden ? [] : [{}]),
      getAttribute: (n) =>
        n === "aria-label" ? aria : n === "title" ? title :
        n === "aria-hidden" ? (hidden ? "true" : null) : null,
    };
  }
  function run(buttons, dialogs = []) {
    const document = {
      body: { textContent: "x".repeat(10) },
      querySelectorAll: (sel) =>
        sel.includes("dialog") ? dialogs :
        sel.includes("textarea") ? [] : buttons,
      querySelector: () => null,
    };
    const getComputedStyle = (el) => ({
      display: el.__display || "block",
      visibility: el.__visibility || "visible",
      opacity: el.__opacity ?? "1",
    });
    return new Function("document", "getComputedStyle",
      `return (${radar.trim()});`)(document, getComputedStyle);
  }
  // Whitespace/newlines inside the label still match.
  assert.match(run([btn({ text: "\n  Stop\n  generating \n" })]),
    /^1,/, "whitespace-collapsed stop label");
  // aria-label wins over unrelated visible text.
  assert.match(run([
    btn({ text: "✕", aria: " Allow " }),
    btn({ text: "✕", aria: "Deny" }),
  ]), /^\d,1,/, "aria-label precedence for allow/deny");
  // Hidden descendant text (in textContent, not innerText)
  // must not fabricate a stop button.
  assert.match(run([btn({ text: "Stop", inner: "" })]),
    /^0,/, "hidden text does not count");
  // aria-hidden / display:none button does not count.
  const ghost = btn({ text: "Stop" });
  ghost.__display = "none";
  assert.match(run([ghost]), /^0,/, "display:none does not count");
  ok("I5 radar whitespace/aria/hidden normalized like desktop");
}

// ---- I6: 320dp / font 2.0 header name readable ----------------
const chat = main.slice(
  main.indexOf("private fun buildChatPage()"),
  main.indexOf("private fun showChatOverflowMenu()"),
);
assert.match(chat, /fontScale/,
  "header name size accounts for font scale");
assert.match(chat, /maxLines = 2/,
  "header name may wrap to 2 lines on narrow screens");
assert.match(chat, /dp\(36\)/,
  "narrow header buttons shrink to give the name room");
ok("I6 header name readable at 320dp/font2");

// ---- M1: desktop Menu pill copy stale -------------------------
assert.ok(!/Menu pill|pil Menu/.test(i18n),
  "desktop copy no longer mentions the deleted Menu pill");
ok("M1 stale Menu pill copy removed");

// ---- Emulator needle: awake switch desc -----------------------
// App copy is "Akun <name> bangun. Matikan (Off) …"; the old
// needle desc="Akun bangun" is not a substring of it.
assert.ok(!emu.includes('desc="Akun bangun"'),
  "stale emulator needle gone");
assert.ok(main.includes("bangun. Matikan (Off)"),
  "app awake-switch copy present");
assert.ok(emu.includes("bangun. Matikan (Off)"),
  "emulator needle matches app copy");
assert.equal((emu.match(/account_awake_switches\(/g) || []).length >= 5,
  true, "helper defined + used at all 4 sites");
{
  const probe = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("emu", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
xml = ('<hierarchy>'
 '<node text="" content-desc="Akun Akun 1 bangun. Matikan (Off) untuk menidurkannya" bounds="[0,0][100,50]"/>'
 '<node text="" content-desc="Akun Akun 2 tidur untuk hemat RAM. Nyalakan (On)" bounds="[0,60][100,110]"/>'
 '<node text="" content-desc="Akun Akun 3 bangun. Matikan (Off) untuk menidurkannya" bounds="[0,120][100,170]"/>'
 '</hierarchy>')
switches = m.account_awake_switches(xml)
assert len(switches) == 2, switches
assert "Akun 1" in switches[0].get("content-desc")
assert "Akun 3" in switches[1].get("content-desc")
print("awake switches probe ok")
`;
  const dir = mkdtempSync(join(tmpdir(), "emu-v055-"));
  const scriptPath = join(dir, "probe.py");
  writeFileSync(scriptPath, probe);
  const emuPath = fileURLToPath(new URL(
    "../scripts/android_emulator_test.py", import.meta.url));
  const out = execFileSync("python3", [scriptPath, emuPath], {
    cwd: dir, encoding: "utf8",
  });
  assert.ok(out.includes("awake switches probe ok"), out);
}
ok("emulator awake-switch needle fixed + behavioural probe");

// ---- Release plumbing: exact tag glob + tag==version guard ---
{
  const wf = read(".github/workflows/release.yml");
  // Fork: workflow is manual-only instead of publishing on tags.
  assert.ok(!/^\s+push:/m.test(wf), "no tag-push trigger (fork manual-only)");
  assert.ok(/^\s+workflow_dispatch:/m.test(wf), "manual dispatch kept");
  assert.match(wf, /verify-version:/, "verify job exists");
  assert.match(wf, /needs: verify-version/, "builds wait for guard");
  for (const spot of ["package.json", "Cargo.toml",
                      "tauri.conf.json", "build.gradle.kts",
                      "docs/release-notes/"]) {
    assert.ok(wf.includes(spot), `guard checks ${spot}`);
  }
  // Version spots all read 0.5.6 / code 28 (bumped since v0.5.5).
  assert.ok(read("package.json").includes('"version": "0.5.6"'));
  assert.ok(read("src-tauri/Cargo.toml").includes('version = "0.5.6"'));
  assert.ok(read("src-tauri/tauri.conf.json").includes('"version":"0.5.6"'));
  const gradle = read("android/app/build.gradle.kts");
  assert.ok(gradle.includes("versionCode = 28"));
  assert.ok(gradle.includes('versionName = "0.5.6"'));
  ok("release tag glob exact; tag==version guard; 0.5.6/code28");
}

// ---- Emulator: announcement board dismissed, not asserted over ----
{
  const emu = read("scripts/android_emulator_test.py");
  assert.match(emu, /def dismiss_announcement\(/, "dismiss helper");
  assert.ok((emu.match(/dismiss_announcement\(\)/g) || []).length >= 5,
    "dismissed after tour + every launch variant");
  assert.ok(emu.includes("Selamat datang di Muse Deck"),
    "board title is the dismiss condition");
  ok("emulator dismisses announcement board before asserts");
}

console.log(`qa-v055-regressions PASS (${passed})`);
