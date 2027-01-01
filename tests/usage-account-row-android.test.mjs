// Regression: Android account row had no weekly-token /
// bonus line even though the announcement + tour promise
// one. Desktop parses the account's own Usage screen in
// radar.rs parseUsage; Android's RADAR_PROBE_SCRIPT only
// read the weekly reset date, Store had no fields, and the
// row rendered nothing. This executes the shipped Android
// probe as the page runs it and pins the twin semantics:
// screen-shape gate (chat quotes never persist), section
// slicing (the additional section's own "% used" is never
// stolen as weekly), ceil used / floor bonus, and absent
// ("n") only from a complete, untruncated candidate -- a
// partial scan reports unknown ("x") so native merges
// instead of clearing. Payload appends two fields after
// the weekly-reset field; the old 4/8/9/10 shapes stay
// accepted natively.
// Run: node tests/usage-account-row-android.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const main = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const storeKt = read(
  "android/app/src/main/java/com/musedeck/app/Store.kt");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

const m = main.match(
  /private const val RADAR_PROBE_SCRIPT = """([\s\S]*?)"""/);
assert.ok(m, "RADAR_PROBE_SCRIPT found");
const radar = m[1];

function runProbe({ bodyText = "", dialogText = "",
                    host = "muse.ai" } = {}) {
  const dialogEl = {
    textContent: dialogText,
    innerText: dialogText,
    disabled: false,
    getClientRects: () => [{}],
    getAttribute: () => null,
    closest: () => null,
  };
  const body = { textContent: bodyText };
  // Low-end budget: the periodic probe must never pay for
  // whole-body innerText layout. Reading it throws here;
  // the probe's own try/catch would turn that into
  // unknown usage and fail the present-value cases below.
  Object.defineProperty(body, "innerText", {
    get() { throw new Error("body.innerText read"); },
  });
  const document = {
    body,
    documentElement: { clientHeight: 800 },
    scrollingElement: {
      scrollHeight: 10000, scrollTop: 9200, clientHeight: 800,
    },
    querySelectorAll: (sel) =>
      sel.includes("dialog") && dialogText ? [dialogEl] : [],
    querySelector: () => null,
  };
  const location = { hostname: host, pathname: "/thread/abc" };
  const getComputedStyle = () => ({
    display: "block", visibility: "visible", opacity: "1",
  });
  return new Function(
    "document", "getComputedStyle", "location",
    `return (${radar.trim()});`,
  )(document, getComputedStyle, location);
}
const usage = (opts) => {
  const parts = runProbe(opts).split(",");
  assert.equal(parts.length, 12,
    `radar 4 + video 5 + reset + usage 2, got ${parts}`);
  return [parts[10], parts[11]];
};

// EN Usage dialog appended after chat (the real screen:
// "Free plan / Weekly limit resets on Oct 30 / 3% used /
// Additional tokens / Never expires / 0% used (1B tokens
// left)").
{
  const screen = [
    "Free plan", "Weekly limit resets on Oct 30", "3% used",
    "Additional tokens", "Never expires",
    "0% used (1B tokens left)",
  ].join("\n");
  assert.deepEqual(
    usage({ bodyText: `chat hello\n${screen}`,
            dialogText: screen }),
    ["3", "1000"]);
  ok("EN Usage dialog: weekly used + bonus millions");
}

// ID screen, no dialog (settings page), comma decimals:
// used percent ceils (3,2% used -> 4, so the row's
// remaining floors), bonus floors (999,6 juta -> 999).
{
  const screen = [
    "Batas mingguan", "Diatur ulang pada 30 Okt",
    "3,2% terpakai", "Token tambahan",
    "Tidak pernah kedaluwarsa",
    "0% terpakai (999,6 juta token tersisa)",
  ].join("\n");
  assert.deepEqual(usage({ bodyText: screen }), ["4", "999"]);
  ok("ID Usage screen: ceil used, floor bonus");
}

// Chat merely mentioning the numbers is not the Usage
// screen: no reset / never-expires shape, no signal.
{
  assert.deepEqual(
    usage({ bodyText:
      "my weekly limit is 50% used and I have " +
      "additional tokens 1B left lol" }),
    ["x", "x"]);
  ok("chat quote without screen shape stays unknown");
}

// Section slicing: the additional section's own "% used"
// must not be stolen as the weekly percent when the
// weekly number is missing (label present = partial,
// never absent).
{
  const screen = [
    "Weekly limit resets on Oct 30", "Additional tokens",
    "Never expires", "40% used (250M tokens left)",
  ].join("\n");
  assert.deepEqual(
    usage({ bodyText: screen, dialogText: screen }),
    ["x", "250"]);
  ok("additional % used never stolen as weekly");
}

// Absent halves: a complete candidate proving the other
// section is gone reports "n" so native clears the ghost.
{
  const weeklyOnly = "Weekly limit resets on Oct 30\n9% used";
  assert.deepEqual(
    usage({ bodyText: weeklyOnly, dialogText: weeklyOnly }),
    ["9", "n"]);
  const bonusOnly = [
    "Additional tokens", "Never expires",
    "250M tokens left",
  ].join("\n");
  // Referral/additional-only dialog is not Usage.
  assert.deepEqual(
    usage({ bodyText: bonusOnly, dialogText: bonusOnly }),
    ["x", "x"]);
  ok("complete scan proves absent half (n), other parses");
}

// Truncated candidate (long transcript, Usage text only
// in the tail): present values still read, but absence is
// NOT proven -- the missing section may sit in the cut
// part, so it stays unknown (merge, never clear).
{
  const chat = "chat message lorem ipsum ".repeat(400);
  assert.deepEqual(
    usage({ bodyText:
      `${chat}\nWeekly limit resets on Oct 30\n9% used` }),
    ["x", "x"]);
  assert.deepEqual(
    usage({ bodyText:
      `${chat}\nWeekly limit resets on Oct 30\n9% used\n` +
      "Additional tokens\nNever expires\n" +
      "250M tokens left" }),
    ["9", "250"]);
  ok("truncated scan never proves absent");
}

// Label present, amount still loading: partial, not absent.
{
  const screen = [
    "Weekly limit resets on Oct 30", "9% used",
    "Additional tokens", "Never expires", "Loading",
  ].join("\n");
  assert.deepEqual(
    usage({ bodyText: screen, dialogText: screen }),
    ["9", "x"]);
  ok("unparsed amount is unknown, not absent");
}

// Wording variants: percent-left, referral label, comma
// decimal billions, amount before its label, raw
// thousands-grouped token count.
{
  const variant = [
    "Weekly usage", "97% remaining", "Resets in 4 days",
    "Referral bonus", "1,5B tokens remaining",
  ].join("\n");
  assert.deepEqual(usage({ bodyText: variant }),
    ["3", "1500"]);
  const before = [
    "Weekly limit resets on Oct 30", "3% used",
    "6B additional tokens left",
  ].join("\n");
  assert.deepEqual(usage({ bodyText: before }), ["3", "6000"]);
  const raw = [
    "Weekly limit resets on Oct 30", "3% used",
    "Additional tokens", "Never expires",
    "1.000.000 tokens left",
  ].join("\n");
  assert.deepEqual(usage({ bodyText: raw }), ["3", "1"]);
  ok("percent-left / referral / amount-first / raw count");
}

// Dialog candidate stands alone: Usage dialog text is
// not in the body tail (long chat after it in DOM order),
// the bounded dialog innerText still parses. ID absent
// additional clears the same way.
{
  const screen = [
    "Weekly limit resets on Oct 30", "3% used",
    "Additional tokens", "Never expires",
    "1B tokens left",
  ].join("\n");
  const chat = "chat message lorem ipsum ".repeat(400);
  assert.deepEqual(
    usage({ bodyText: `${screen}\n${chat}`,
            dialogText: screen }),
    ["3", "1000"]);
  const idWeeklyOnly = [
    "Batas mingguan", "Diatur ulang pada 30 Okt",
    "9% terpakai",
  ].join("\n");
  // Tail-only weekly: both halves required, no absent
  // proof from textContent tail (chat-quote guard).
  assert.deepEqual(usage({ bodyText: idWeeklyOnly }),
    ["x", "x"]);
  assert.deepEqual(
    usage({ bodyText: idWeeklyOnly,
            dialogText: idWeeklyOnly }),
    ["9", "n"]);
  ok("dialog candidate alone; ID absent clears");
}

// No Usage screen: unknown halves, old fields unmoved;
// non-muse pages keep the legacy 4-field payload.
{
  assert.deepEqual(usage({ bodyText: "Chat\nhello" }),
    ["x", "x"]);
  const parts = runProbe({ bodyText: "hi",
    host: "accounts.google.com" }).split(",");
  assert.equal(parts.length, 4, "legacy radar payload");
  ok("no screen = unknown; legacy payload shape kept");
}

// ---- native wiring + persistence + row ----------------
assert.ok(main.includes("parts.size != 12"),
  "12-field payload accepted");
assert.ok(main.includes("parts.size != 10"),
  "old 10-field payload still accepted");
assert.ok(main.includes("handleUsageScan(account, host, parts)"),
  "probe callback routes usage fields natively");
assert.ok(storeKt.includes("weeklyUsedPct"),
  "Account.weeklyUsedPct persisted");
assert.ok(storeKt.includes("additionalMillions"),
  "Account.additionalMillions persisted");
assert.ok(storeKt.includes('"weeklyUsedPct"') &&
  storeKt.includes('"additionalMillions"'),
  "Store writes both usage keys");
assert.ok(storeKt.includes("storedUsageInt"),
  "strict stored-type parse for usage fields");
// Row: usage line under the name, wraps in full, never
// ellipsized at narrow width / large font (M11 rule).
assert.ok(main.includes("holder.usage"),
  "account row has a usage line");
const bindAt = main.indexOf("holder.usage.text");
assert.ok(bindAt >= 0, "usage line bound per account");
const bindSlice = main.slice(bindAt, bindAt + 600);
assert.ok(bindSlice.includes("isSingleLine = false") &&
  bindSlice.includes("maxLines = Int.MAX_VALUE") &&
  bindSlice.includes("ellipsize = null"),
  "usage line wraps untruncated");
ok("native merge, strict Store fields, wrapping row line");

console.log("usage-account-row-android PASS");
