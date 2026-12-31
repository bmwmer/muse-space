// H1+M-D isolation regressions: naive date strings and Intl
// wrappers, executed against BOTH shipped scripts (desktop
// isolation.rs timezone section, Android Isolation.kt full
// script) under a system zone (Asia/Jakarta, UTC+7) different
// from the presented zone (America/New_York), so a system-zone
// parse differs from the expected instant by 11-12 hours.
// Run: node tests/isolation-naive-date-intl.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(new URL(".", import.meta.url).pathname, "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let passed = 0;
const ok = (name) => { passed++; console.log(`ok ${passed} - ${name}`); };

// Shared vectors: [input, expected ISO instant or null for NaN].
// January in New York is EST (UTC-5), July is EDT (UTC-4).
const VECTORS = [
  // Naive formats: interpreted in the presented zone.
  ["2026-01-15T12:00", "2026-01-15T17:00:00.000Z"],
  ["2026-01-15 12:00:00.123456", "2026-01-15T17:00:00.123Z"],
  ["2026-1-5 1:02:03", "2026-01-05T06:02:03.000Z"],
  ["2026-1-5", "2026-01-05T05:00:00.000Z"],
  ["2026/01/15", "2026-01-15T05:00:00.000Z"],
  ["2026/01/15 12:00", "2026-01-15T17:00:00.000Z"],
  ["2026.01.15 12:00", "2026-01-15T17:00:00.000Z"],
  ["01/15/2026", "2026-01-15T05:00:00.000Z"],
  ["01/15/2026 12:00 PM", "2026-01-15T17:00:00.000Z"],
  ["1/5/2026 1:02 PM", "2026-01-05T18:02:00.000Z"],
  ["01.15.2026 12:00", "2026-01-15T17:00:00.000Z"],
  ["01-15-2026 12:00", "2026-01-15T17:00:00.000Z"],
  ["01/15/26 12:00", "2026-01-15T17:00:00.000Z"],
  ["01/15/99", "1999-01-15T05:00:00.000Z"],
  ["01/15/50", "1950-01-15T05:00:00.000Z"],
  ["Jan 15, 2026", "2026-01-15T05:00:00.000Z"],
  ["Jan 15, 2026 12:00:00", "2026-01-15T17:00:00.000Z"],
  ["15 Jan 2026 12:00", "2026-01-15T17:00:00.000Z"],
  ["15 January 2026 12:00 PM", "2026-01-15T17:00:00.000Z"],
  ["Thu Jan 15 2026 12:00:00", "2026-01-15T17:00:00.000Z"],
  ["Thu, 15 Jan 2026 12:00:00", "2026-01-15T17:00:00.000Z"],
  ["Thursday, January 15, 2026 12:00", "2026-01-15T17:00:00.000Z"],
  ["2026 Jan 15 12:00", "2026-01-15T17:00:00.000Z"],
  ["Jan-15-2026", "2026-01-15T05:00:00.000Z"],
  ["15-Jan-2026 12:00", "2026-01-15T17:00:00.000Z"],
  ["2026-Jan-15 12:00", "2026-01-15T17:00:00.000Z"],
  ["Thu Jan 15 2026 12:00:00 (Eastern Time)",
    "2026-01-15T17:00:00.000Z"],
  ["2026-01-15 12:00 AM", "2026-01-15T05:00:00.000Z"],
  ["2026-07-15T12:00", "2026-07-15T16:00:00.000Z"],
  ["Jul 15, 2026 12:00", "2026-07-15T16:00:00.000Z"],
  ["Sep 15, 2026", "2026-09-15T04:00:00.000Z"],
  // Day overflow normalises like native (Feb 30 -> Mar 2).
  ["2026-02-30T12:00", "2026-03-02T17:00:00.000Z"],
  // Explicit zone / strict ISO date-only: native semantics kept.
  ["2026-01-15", "2026-01-15T00:00:00.000Z"],
  ["2026-01-15T12:00:00Z", "2026-01-15T12:00:00.000Z"],
  ["2026-01-15T12:00:00+07:00", "2026-01-15T05:00:00.000Z"],
  ["2026-01-15 12:00:00 GMT", "2026-01-15T12:00:00.000Z"],
  ["Thu, 15 Jan 2026 12:00:00 GMT", "2026-01-15T12:00:00.000Z"],
  ["15 Jan 2026 12:00 GMT+0700", "2026-01-15T05:00:00.000Z"],
  ["2026-01-15 12:00 PST", "2026-01-15T20:00:00.000Z"],
  ["Thu Jan 15 2026 12:00:00 GMT+0700 (Waktu Indonesia Barat)",
    "2026-01-15T05:00:00.000Z"],
  // Matched-but-invalid naive strings stay NaN.
  ["2026-13-01T12:00", null],
  ["13/01/2026", null],
  ["2026-01-15 25:00", null],
  ["2026-01-15 13:00 PM", null],
  ["Jan 32, 2026", null],
  ["not a date", null],
];

const probeBody = `
const VECTORS = ${JSON.stringify(VECTORS)};
const out = { vectors: [], intl: {}, extra: {} };
for (const [input] of VECTORS) {
  const viaCtor = new Date(input).getTime();
  const viaParse = Date.parse(input);
  out.vectors.push([
    Number.isNaN(viaCtor) ? null : new Date(viaCtor).toISOString(),
    Number.isNaN(viaParse) ? null : new Date(viaParse).toISOString(),
  ]);
}
// Object wrapping a naive string (ToPrimitive path) and a
// flipping toString must not reach the system-zone parser.
out.extra.objectNaive = new Date({
  toString: () => "Jan 15, 2026 12:00",
}).toISOString();
let flips = 0;
out.extra.flippingParse = Date.parse({
  toString: () => (++flips === 1
    ? "2026-01-15T12:00:00Z" : "Jan 15, 2026 12:00"),
});
out.extra.epochNumber = new Date(0).toISOString();
out.extra.localFields = new Date(2026, 0, 15, 12).toISOString();
out.extra.dateCopy = new Date(new Date(0)).toISOString();
class MyDate extends Date {}
const myDate = new MyDate("Jan 15, 2026 12:00");
out.extra.subclassDate = [myDate instanceof MyDate,
  myDate instanceof Date, myDate.toISOString()];

const dtf = new Intl.DateTimeFormat();
out.intl.dtfDefault = dtf.resolvedOptions();
out.intl.dtfInstanceof = dtf instanceof Intl.DateTimeFormat;
out.intl.dtfNoNewInstanceof =
  Intl.DateTimeFormat() instanceof Intl.DateTimeFormat;
out.intl.dtfExplicitLocale =
  new Intl.DateTimeFormat("fr-FR").resolvedOptions();
out.intl.dtfExplicitBoth = new Intl.DateTimeFormat("de-DE",
  { timeZone: "Asia/Tokyo" }).resolvedOptions();
out.intl.dtfEmptyLocales =
  new Intl.DateTimeFormat([]).resolvedOptions();
out.intl.dtfLocaleObject = new Intl.DateTimeFormat(
  new Intl.Locale("fr-FR")).resolvedOptions().locale;
out.intl.dtfArrayLocale =
  new Intl.DateTimeFormat(["fr-FR"]).resolvedOptions().locale;
class MyDTF extends Intl.DateTimeFormat {}
const sub = new MyDTF();
out.intl.dtfSubclass = [
  sub instanceof MyDTF, sub instanceof Intl.DateTimeFormat,
  sub.resolvedOptions().locale, sub.resolvedOptions().timeZone,
];
out.intl.dtfFormat = new Intl.DateTimeFormat(undefined,
  { hour: "2-digit", hourCycle: "h23" })
  .format(new Date("2026-01-15T17:00:00Z"));

for (const name of ["NumberFormat", "Collator", "PluralRules",
    "RelativeTimeFormat", "ListFormat", "DisplayNames",
    "Segmenter"]) {
  const opts = name === "DisplayNames" ? { type: "region" } : undefined;
  const def = new Intl[name](undefined, opts);
  const exp = new Intl[name]("fr-FR", opts);
  out.intl[name] = {
    instanceof: def instanceof Intl[name],
    noNewInstanceof: Intl[name](undefined, opts) instanceof Intl[name],
    defaultLocale: def.resolvedOptions().locale,
    explicitLocale: exp.resolvedOptions().locale,
  };
}
console.log(JSON.stringify(out));
`;

function check(label, out) {
  VECTORS.forEach(([input, expected], i) => {
    assert.deepEqual(out.vectors[i], [expected, expected],
      `${label} vector ${JSON.stringify(input)}`);
  });
  ok(`${label}: ${VECTORS.length} naive/explicit/invalid vectors ` +
    "via new Date(string) and Date.parse");
  assert.equal(out.extra.objectNaive, "2026-01-15T17:00:00.000Z",
    `${label} object-wrapped naive string`);
  assert.equal(out.extra.flippingParse,
    Date.parse("2026-01-15T12:00:00Z"),
    `${label} flipping toString coerced once`);
  assert.equal(out.extra.epochNumber, "1970-01-01T00:00:00.000Z");
  assert.equal(out.extra.localFields, "2026-01-15T17:00:00.000Z");
  assert.equal(out.extra.dateCopy, "1970-01-01T00:00:00.000Z");
  assert.deepEqual(out.extra.subclassDate,
    [true, true, "2026-01-15T17:00:00.000Z"],
    `${label} Date subclass naive string`);
  ok(`${label}: object/flipping/number/local-fields Date paths`);

  const i = out.intl;
  assert.equal(i.dtfDefault.timeZone, "America/New_York", label);
  assert.equal(i.dtfDefault.locale, "en-SG", label);
  assert.equal(i.dtfInstanceof, true, `${label} DTF instanceof`);
  assert.equal(i.dtfNoNewInstanceof, true, `${label} DTF no-new`);
  assert.equal(i.dtfExplicitLocale.locale, "fr-FR",
    `${label} explicit DTF locale preserved`);
  assert.equal(i.dtfExplicitLocale.timeZone, "America/New_York",
    `${label} explicit locale still gets presented zone`);
  assert.equal(i.dtfExplicitBoth.locale, "de-DE", label);
  assert.equal(i.dtfExplicitBoth.timeZone, "Asia/Tokyo", label);
  assert.equal(i.dtfEmptyLocales.locale, "en-SG",
    `${label} empty locale list is not explicit`);
  assert.equal(i.dtfArrayLocale, "fr-FR", label);
  assert.equal(i.dtfLocaleObject, "fr-FR", label);
  assert.deepEqual(i.dtfSubclass,
    [true, true, "en-SG", "America/New_York"],
    `${label} DTF subclass instanceof + resolvedOptions`);
  assert.ok(i.dtfFormat.includes("12"), `${label} DTF format works`);
  for (const name of ["NumberFormat", "Collator", "PluralRules",
      "RelativeTimeFormat", "ListFormat", "DisplayNames",
      "Segmenter"]) {
    assert.equal(i[name].instanceof, true, `${label} ${name}`);
    assert.equal(i[name].noNewInstanceof, true, `${label} ${name}`);
    assert.equal(i[name].defaultLocale, "en-SG", `${label} ${name}`);
    // Explicit locale reported as native resolves it
    // (Collator canonicalises fr-FR to fr), never the spoof.
    assert.ok(i[name].explicitLocale.startsWith("fr"),
      `${label} Intl.${name} explicit locale ` +
      JSON.stringify(i[name].explicitLocale));
  }
  ok(`${label}: Intl instanceof + explicit-locale resolvedOptions`);
}

function runProbe(script) {
  const out = execFileSync("node", ["-e", script], {
    env: { ...process.env, TZ: "Asia/Jakarta" },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop());
}

// Desktop: extract the timezone/locale section of the init
// script from isolation.rs (format! braces are doubled there).
const rs = read("src-tauri/src/isolation.rs");
const secStart = rs.indexOf("  // --- Timezone / locale");
const secEnd = rs.indexOf("  // --- Language.");
assert.ok(secStart > 0 && secEnd > secStart, "desktop section found");
const desktopSection = rs.slice(secStart, secEnd)
  .replaceAll("{{", "{").replaceAll("}}", "}");
check("desktop", runProbe(`
globalThis.window = globalThis;
var conf = () => ({ timezone: "America/New_York", language: "en-SG" });
${desktopSection}
${probeBody}
`));

// Android: run the full shipped isolation script.
const kt = read("android/app/src/main/java/com/musedeck/app/Isolation.kt");
const scriptMatch = kt.match(/return """\n([\s\S]*?)\n"""\.trimIndent\(\)/);
assert.ok(scriptMatch, "android isolation script template found");
const androidScript = scriptMatch[1]
  .replace("$zone", "'America/New_York'")
  .replace("$lang", "'en-SG'")
  .replace("$voiceAllowed", "false");
check("android", runProbe(`
globalThis.window = globalThis;
globalThis.Navigator = function () {};
Object.defineProperties(Navigator.prototype, {
  language: { get: () => "id-ID", configurable: true },
  languages: { get: () => ["id-ID"], configurable: true },
  geolocation: { configurable: true, get: () => ({
    getCurrentPosition() {}, watchPosition() {}, clearWatch() {} }) },
});
Object.defineProperty(globalThis, "navigator", {
  value: Object.create(Navigator.prototype),
  configurable: true, writable: true,
});
navigator.permissions = { query: async () => ({ state: "granted" }) };
${androidScript}
${probeBody}
`));

console.log(`isolation-naive-date-intl PASS (${passed})`);
