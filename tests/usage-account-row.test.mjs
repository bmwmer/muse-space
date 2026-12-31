// Regression: weekly + referral token line invisible in Accounts.
//
// Two breaks, both reproduced in the real app (Xvfb smoke):
// 1. Probe: scanUsage() and the status send() called
//    location.assign() in the same tick on the first scan — the
//    second navigation overwrote the usage signal, and lastUsage
//    then suppressed every resend. Usage stayed null forever when
//    the account opened/woke on the Usage screen.
// 2. Render: "Mingguan sisa 97% · Bonus 1B" in the ~81px account
//    main column ellipsized to "Mingguan sisa …" — both numbers
//    clipped away even when persisted correctly.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---- 1. Radar probe script, executed as the page runs it --------
const radar = read("src-tauri/src/radar.rs");
const scriptMatch = radar.match(
  /const INIT_SCRIPT: &str = r#"([\s\S]*?)"#;/,
);
assert.ok(scriptMatch, "radar init_script not found");
const probeScript = scriptMatch[1];

function runProbe({ bodyText, dialogText = "" }) {
  const assigns = [];
  let intervalFn = null;
  const dialogEl = {
    innerText: dialogText,
    getClientRects: () => [{}],
    getAttribute: () => null,
  };
  const sandbox = {
    console,
    location: {
      hostname: "127.0.0.1",
      assign: (url) => assigns.push(url),
    },
    document: {
      readyState: "complete",
      documentElement: {},
      body: { innerText: bodyText },
      querySelectorAll: (sel) =>
        sel.includes("dialog") && dialogText ? [dialogEl] : [],
    },
    MutationObserver: class {
      observe() {}
    },
    getComputedStyle: () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
    }),
    setInterval: (fn) => {
      intervalFn = fn;
      return 1;
    },
    Date,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(probeScript, sandbox);
  assert.ok(intervalFn, "probe never scheduled its scan");
  return { assigns, scan: () => intervalFn() };
}

const usageBlock = [
  "Usage", "Weekly limit", "3% used", "Resets Monday",
  "Additional tokens", "1B tokens left",
].join("\n");

// First scan on the Usage screen: exactly ONE navigation, and it
// must be the usage signal (a second same-tick assign overwrites
// the first in the webview, losing it permanently).
{
  const { assigns, scan } = runProbe({ bodyText: usageBlock });
  scan();
  assert.equal(assigns.length, 1);
  assert.match(
    assigns[0],
    /^\/__muse-deck-agent\/usage-w3-a1000-rx-__VIDEO_NONCE__$/,
    `first scan must send only the usage signal, got ${assigns}`,
  );
  // The deferred status report still goes out on the next scan —
  // deferring must not lose the idle/working radar.
  scan();
  assert.deepEqual(
    assigns.slice(1),
    ["/__muse-deck-agent/idle"],
    `second scan must send the deferred status, got ${assigns}`,
  );
  console.log("ok - usage signal not overwritten by status send");
}

// Usage dialog appended after a long chat transcript: the probe
// must still find it (body head slice alone misses the dialog).
{
  const chat = "chat message lorem ipsum dolor sit amet ".repeat(900);
  const { assigns, scan } = runProbe({
    bodyText: `${chat}\n${usageBlock}`,
    dialogText: usageBlock,
  });
  scan();
  assert.equal(assigns.length, 1);
  assert.match(
    assigns[0],
    /^\/__muse-deck-agent\/usage-w3-a1000-rx-__VIDEO_NONCE__$/,
    `usage after long chat must be found, got ${assigns}`,
  );
  console.log("ok - usage dialog after long chat found");
}

// Wording variants: percent-left, referral label, comma decimal.
{
  const variant = [
    "Usage", "Weekly usage", "97% remaining", "Resets in 4 days",
    "Referral bonus", "1,5B tokens remaining",
  ].join("\n");
  const { assigns, scan } = runProbe({ bodyText: variant });
  scan();
  assert.equal(assigns.length, 1);
  // "Resets in 4 days" also captures the weekly token
  // reset date (epoch secs) behind the nonce.
  assert.match(
    assigns[0],
    /^\/__muse-deck-agent\/usage-w3-a1500-r\d+-__VIDEO_NONCE__$/,
    `percent-left + referral variant must parse, got ${assigns}`,
  );
  console.log("ok - percent-left / referral / comma-decimal wording");
}

// No usage text: no invented numbers, status still reports.
{
  const { assigns, scan } = runProbe({ bodyText: "Chat\nhello" });
  scan();
  assert.deepEqual(assigns, ["/__muse-deck-agent/idle"]);
  console.log("ok - no usage text, no invented signal");
}

// ---- 2. Account-row label fits the 200px column -----------------
// Extract usageLine from main.ts and run it with the real i18n
// strings (id), so the width budget is checked on shipped text.
const main = read("src/main.ts");
const fnMatch = main.match(
  /function usageLine\([\s\S]*?\n\}/,
);
assert.ok(fnMatch, "usageLine not found in main.ts");
const i18n = read("src/i18n.ts");
const strings = {};
for (const m of i18n.matchAll(
  /(usage\w+): \{ en: "([^"]*)", id: "([^"]*)" \}/g,
)) {
  strings[m[1]] = m[3]; // id: the longer language, worst case
}
const t = (key, vars = {}) =>
  (strings[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
const usageLine = new Function(
  "t",
  `${fnMatch[0]
    .replace(/: Account/g, "")
    .replace(/: string\[\]/g, "")
    .replace(/: string/g, "")
    .replace(/: boolean/g, "")}
   return usageLine;`,
)(t);

const both = usageLine({ weeklyUsedPct: 3, additionalMillions: 1000 });
assert.ok(both.includes("97%"), `weekly left missing: ${both}`);
assert.ok(both.includes("1B"), `bonus missing: ${both}`);
// Worst case width: 100% left + a three-digit millions bonus.
const worst = usageLine({ weeklyUsedPct: 0, additionalMillions: 250 });
assert.ok(worst.includes("100%") && worst.includes("250M"), worst);
assert.ok(worst.length <= 15, `worst case too long: ${worst}`);
// ~81px main column at 10px font fits ~15 chars; the old
// "Mingguan sisa 97% · Bonus 1B" (28) clipped both numbers.
assert.ok(
  both.length <= 15,
  `row label too long for the account column (${both.length}): ${both}`,
);
const weeklyOnly = usageLine({ weeklyUsedPct: 3, additionalMillions: null });
assert.ok(weeklyOnly.includes("97%"), `weekly-only: ${weeklyOnly}`);
assert.ok(weeklyOnly.length <= 15, `weekly-only too long: ${weeklyOnly}`);
const bonusOnly = usageLine({ weeklyUsedPct: null, additionalMillions: 250 });
assert.ok(bonusOnly.includes("250M"), `bonus-only: ${bonusOnly}`);
assert.ok(bonusOnly.length <= 15, `bonus-only too long: ${bonusOnly}`);
assert.equal(
  usageLine({ weeklyUsedPct: null, additionalMillions: null }),
  "",
);
console.log(`ok - row label fits: "${both}" / "${weeklyOnly}" / "${bonusOnly}"`);

console.log("usage-account-row PASS");
