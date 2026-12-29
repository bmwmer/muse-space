// Desktop tour completeness + attachment-limit wording.
// Contract (parked qa_fix_loop items 1/2/4/5): the one regular
// tour — replayable from Settings and from the Room/Projects
// headers as topic slices of the SAME steps, never a duplicate
// tour — walks usage/referral, Projects and Room/Supabase
// (setup, create/join, members, invite/setup, attach limits)
// pointing at real elements, and the attach hint + oversize
// errors say 25 MB (images 8 MB) and "bigger files via a
// Drive/link" in plain EN + ID.
// Run: node tests/desktop-tour-attach.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const html = read("index.html");
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// ---- i18n entries, parsed loosely (en/id on one logical entry) --
function entry(key) {
  const m = i18n.match(new RegExp(`\\n  ${key}: \\{([\\s\\S]*?)\\n  \\},|\\n  ${key}: \\{([^\\n]*)\\},`));
  assert.ok(m, `i18n key ${key} missing`);
  const body = m[1] ?? m[2];
  const en = body.match(/en: "((?:[^"\\]|\\.)*)"/)?.[1] ?? "";
  const id = body.match(/id: "((?:[^"\\]|\\.)*)"/)?.[1] ?? "";
  assert.ok(en && id, `i18n key ${key} needs en + id`);
  return { en, id };
}

// ---- 1. Attachment limit note: UI hint + oversize errors --------
for (const key of ["roomAttachHint", "roomMediaTooBigImage", "roomMediaTooBigVideo"]) {
  const { en, id } = entry(key);
  for (const [lang, text] of [["en", en], ["id", id]]) {
    assert.match(text, /25 MB|8 MB/, `${key}.${lang} must state its limit`);
    assert.match(text, /Drive/, `${key}.${lang} must offer Drive for bigger files`);
    assert.match(text, /link/i, `${key}.${lang} must offer sending a link`);
  }
}
assert.match(entry("roomAttachHint").en, /25 MB[\s\S]*8 MB/);
assert.match(entry("roomAttachHint").id, /25 MB[\s\S]*8 MB/);
assert.match(entry("roomMediaTooBigImage").en, /8 MB/);
assert.match(entry("roomMediaTooBigVideo").en, /25 MB/);
// The static fallback text in index.html (pre-i18n paint) agrees.
assert.match(html, /room-attach-hint[^>]*>[^<]*25 MB[^<]*8 MB[^<]*Drive[^<]*link/i);
ok("attach hint + oversize errors: 25 MB (images 8 MB), bigger via Drive/link, EN+ID");

// ---- Tour steps: parse the real TOUR_STEPS table ----------------
const tourBlock = main.match(/const TOUR_STEPS: TourStep\[\] = \[([\s\S]*?)\n\];/)?.[1];
assert.ok(tourBlock, "TOUR_STEPS not found");
const steps = [...tourBlock.matchAll(/\{([\s\S]*?)\}/g)].map((m) => {
  const s = m[1];
  const grab = (field) => s.match(new RegExp(`${field}:\\s*"([^"]+)"`))?.[1] ?? null;
  return {
    target: s.includes("target: null") ? null : grab("target"),
    fallbackTarget: grab("fallbackTarget"),
    titleKey: grab("titleKey"),
    bodyKey: grab("bodyKey"),
    panel: grab("panel"),
    openDetails: grab("openDetails"),
  };
}).filter((s) => s.titleKey);
assert.ok(steps.length >= 18, `complete tour expected, got ${steps.length} steps`);

// Every step's copy exists in both languages.
for (const s of steps) {
  entry(s.titleKey);
  entry(s.bodyKey);
}
ok(`all ${steps.length} tour steps have EN+ID title/body`);

// Every pointed-at element is real: id/class exists in index.html
// or in markup main.ts builds (Projects page, account rows).
const domSource = html + main;
function targetExists(selector) {
  if (!selector) return true;
  // ".room-card-members" / "#room-create" / ".account-usage"
  const id = selector.match(/#([\w-]+)/)?.[1];
  if (id) return domSource.includes(`id="${id}"`) || domSource.includes(`id = "${id}"`) || domSource.includes(`"${id}"`);
  const cls = selector.match(/\.([\w-]+)/)?.[1];
  if (cls) return domSource.includes(cls);
  return false;
}
for (const s of steps) {
  assert.ok(targetExists(s.target), `tour target ${s.target} (${s.titleKey}) is not a real element`);
  assert.ok(targetExists(s.fallbackTarget), `tour fallback ${s.fallbackTarget} (${s.titleKey}) is not a real element`);
  if (s.openDetails) assert.ok(targetExists(`#${s.openDetails}`), `openDetails ${s.openDetails} missing`);
}
ok("every tour step points at a real element (incl. fallbacks/details)");

// ---- 5. Usage / weekly + referral step --------------------------
const usage = steps.find((s) => s.titleKey === "tourUsageTitle");
assert.ok(usage, "usage tour step missing");
assert.equal(usage.panel, "accounts");
assert.match(usage.target ?? "", /account-usage/);
assert.ok(usage.fallbackTarget, "usage step needs a fallback when no account row exists");
{
  const { en, id } = entry("tourUsageBody");
  assert.match(en, /weekly/i); assert.match(en, /referral|bonus/i);
  assert.match(en, /Settings › Usage/); assert.match(en, /once/i);
  assert.match(id, /mingguan/i); assert.match(id, /referral|bonus/i);
  assert.match(id, /Usage/); assert.match(id, /sekali/i);
}
ok("usage step: weekly left + referral/bonus, open Usage once, real row target + fallback");

// ---- 4. Project steps -------------------------------------------
const projectSteps = steps.filter((s) => s.panel === "projects" || s.target === "#rail-projects");
assert.ok(projectSteps.length >= 3, `project tour needs >=3 steps, got ${projectSteps.length}`);
assert.ok(projectSteps.some((s) => s.target === "#rail-projects"), "project step must point at the rail icon");
assert.ok(projectSteps.some((s) => s.target === "#projects-new"), "project step must point at + Project");
assert.ok(projectSteps.some((s) => ["#projects-search", "#projects-list"].includes(s.target)),
  "project step must point at search/list");
{
  const bodies = projectSteps.map((s) => entry(s.bodyKey).en).join(" ");
  assert.match(bodies, /side chat/i);
  assert.match(bodies, /account/i);
}
ok("project tour: rail -> + Project -> search/list, side chats per account");

// ---- 2. Room / Supabase steps -----------------------------------
const roomSteps = steps.filter((s) => s.panel === "room" || s.target === "#rail-room");
assert.ok(roomSteps.length >= 6, `room tour needs >=6 steps, got ${roomSteps.length}`);
const roomTargets = roomSteps.map((s) => s.target);
for (const needed of ["#rail-room", "#room-create", "#room-attach"]) {
  assert.ok(roomTargets.includes(needed), `room tour must point at ${needed}`);
}
assert.ok(roomSteps.some((s) => s.openDetails === "room-setup"), "Supabase step must open Setup (once)");
assert.ok(roomSteps.some((s) => s.openDetails === "room-advanced"), "invite step must open external-members details");
{
  const bodies = roomSteps.map((s) => entry(s.bodyKey).en).join(" ");
  const bodiesId = roomSteps.map((s) => entry(s.bodyKey).id).join(" ");
  for (const [label, text, re] of [
    ["Supabase", bodies, /Supabase/],
    ["schema.sql", bodies, /schema\.sql/],
    ["publishable key", bodies, /publishable|anon/i],
    ["never service_role", bodies, /service_role/],
    ["Save/Test", bodies, /Save[\s\S]*Test|Test connection/],
    ["create modes", bodies, /Parallel[\s\S]*Chain|Chain[\s\S]*Single/],
    ["join invite", bodies, /invite link/i],
    ["member setup paste once", bodies, /setup[\s\S]*once|paste[\s\S]*once/i],
    ["invite secret/private", bodies, /secret|privately/i],
    ["attach limits", bodies, /25 MB[\s\S]*8 MB/],
    ["attach Drive/link", bodies, /Drive[\s\S]*link/i],
    ["ID Supabase", bodiesId, /Supabase/],
    ["ID schema", bodiesId, /schema\.sql/],
  ]) assert.match(text, re, `room tour body missing: ${label}`);
}
ok("room tour: rail -> Supabase setup -> create/join -> members -> invite/setup -> attach");

// Order sanity: usage + projects + room come before the finish
// step, and the original essentials are not duplicated.
const titles = steps.map((s) => s.titleKey);
assert.equal(new Set(titles).size, titles.length, "duplicate tour step titles");
assert.equal(titles.at(-1), "tourFinishTitle");
assert.ok(titles.indexOf("tourUsageTitle") < titles.indexOf("tourFinishTitle"));
assert.ok(titles.indexOf("tourRoomTitle") > titles.indexOf("tourUsageTitle"));
for (const kept of ["tourWelcomeTitle", "tourAccountsTitle", "tourImportTitle", "tourVpnTitle", "tourPrivacyTitle", "tourAppTitle"]) {
  assert.ok(titles.includes(kept), `original step ${kept} must stay (complete, not replace)`);
}
// What's-new introduces the new topics to existing users.
const whatsBlock = main.match(/const WHATS_NEW_STEPS: TourStep\[\] = \[([\s\S]*?)\n\];/)?.[1] ?? "";
for (const k of ["tourRoom", "tourProject", "tourUsage"]) {
  assert.ok(whatsBlock.includes(k), `what's-new must introduce ${k}`);
}
ok("one complete tour, originals kept, no duplicates, what's-new introduces topics");

// ---- Replay from the menu (+ in-context headers) ----------------
for (const id of ["take-tour", "take-tour-room", "take-tour-projects", "take-tour-usage", "room-tour"]) {
  assert.ok(html.includes(`id="${id}"`), `missing replay button #${id}`);
}
assert.ok(main.includes('id="projects-tour"'), "Projects header needs its tour button");
for (const key of ["takeTour", "takeTourRoom", "takeTourProjects", "takeTourUsage"]) entry(key);
assert.match(main, /startTourTopic\("room"\)/);
assert.match(main, /startTourTopic\("projects"\)/);
assert.match(main, /startTourTopic\("usage"\)/);
// A topic slice must not mark first-run onboarding/what's-new done.
assert.match(main, /tourIsFullRange|fullRange/, "partial topic tour must not complete onboarding");
ok("replayable from Settings menu + Room/Projects headers, topic slices of the same tour");

// ---- Tour engine UI/UX sweep ------------------------------------
// Invisible/missing target (no accounts, empty member list, hidden
// card) must fall back or centre the card — never spotlight 0x0.
assert.match(main, /fallbackTarget/);
assert.match(main, /getClientRects\(\)\.length|rect\.width > 0/);
// Card placement tries more than right-or-bottom (room targets are
// wide/full-page), and a stale positioning timer from a previous
// step must not reposition the current one.
assert.match(main, /placement|placeTourCard/);
assert.match(main, /const stepAtStart = tourIndex|scheduledIndex/);
// Focus returns to the button that launched the tour.
assert.match(main, /tourReturnFocus/);
// Progress/back/done respect the topic slice, not the whole table.
assert.match(main, /tourStartIndex/);
assert.match(main, /tourEndIndex/);
// Dialog semantics: body is the description.
assert.match(html, /id="tour"[^>]*aria-describedby="tour-body"/);
ok("tour engine: visible-target fallback, placement, stale-timer guard, focus return, slice progress");

console.log(`\nALL ${passed} CHECKS PASSED`);
