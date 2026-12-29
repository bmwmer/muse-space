// Project meta: tags + manual status per saved side chat,
// decision notes per project. Pure logic from the real
// src/project-meta.ts (Node strips the types), plus wiring
// proof across desktop shell/Rust/backup and Android.
// Run: node tests/project-meta.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  chatMatchesFilter,
  cleanTagInput,
  collectTags,
  decisionSummary,
  MAX_DECISION_CHARS,
  MAX_TAG_CHARS,
  normalizeChatStatus,
  radarSuggestion,
  statusCounts,
  tagHue,
  tagKey,
} from "../src/project-meta.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// --- tag cleaning: unicode welcome, invisibles stripped, caps ---
assert.equal(cleanTagInput("  #Penting  "), "Penting");
assert.equal(cleanTagInput("riset   pasar"), "riset pasar");
assert.equal(cleanTagInput("日本語\u200bメモ"), "日本語メモ");
assert.equal(cleanTagInput("a\u202eb"), "ab");
assert.equal(cleanTagInput("   "), null);
assert.equal(cleanTagInput("#"), null);
assert.equal(cleanTagInput("\u200b\ufeff"), null);
assert.equal(cleanTagInput("x".repeat(MAX_TAG_CHARS)).length, MAX_TAG_CHARS);
assert.equal(cleanTagInput("x".repeat(MAX_TAG_CHARS + 1)), null);
assert.equal(tagKey("PENTING"), tagKey("penting"));
ok("tag cleaning: unicode, invisibles, duplicate identity, cap");

// --- automatic colour is stable per label, any casing ---
assert.equal(tagHue("Penting"), tagHue("penting"));
assert.ok(tagHue("riset") >= 0 && tagHue("riset") < 360);
assert.notEqual(tagHue("penting"), tagHue("riset"));
ok("tag colour stable per label");

// --- collect + filter ---
const projects = [
  {
    chats: [
      { tags: ["penting", "riset"], status: "running" },
      { tags: ["Penting"], status: "stuck" },
      { tags: [], status: "" },
    ],
  },
];
assert.deepEqual(
  collectTags(projects).map((t) => [t.key, t.count]),
  [["penting", 2], ["riset", 1]],
);
const chat = {
  title: "Plan",
  url: "https://muse.ai/chat/1",
  tags: ["penting"],
  status: "running",
};
const f = (over) => ({ query: "", tagKey: "", status: "", ...over });
assert.ok(chatMatchesFilter(chat, "Alpha", "Jalan", f({}), false));
assert.ok(chatMatchesFilter(chat, "Alpha", "Jalan", f({ query: "penting" }), false));
assert.ok(chatMatchesFilter(chat, "Alpha", "Jalan", f({ query: "jalan" }), false));
assert.ok(chatMatchesFilter(chat, "Alpha", "Jalan", f({ tagKey: "penting" }), false));
assert.ok(!chatMatchesFilter(chat, "Alpha", "Jalan", f({ tagKey: "riset" }), false));
assert.ok(!chatMatchesFilter(chat, "Alpha", "Jalan", f({ status: "done" }), false));
assert.ok(!chatMatchesFilter(chat, "Alpha", "Jalan", f({ query: "zzz" }), false));
assert.ok(chatMatchesFilter(chat, "Alpha", "Jalan", f({ query: "zzz" }), true));
assert.deepEqual(statusCounts(projects[0].chats), {
  running: 1,
  done: 0,
  stuck: 1,
});
ok("collect tags + search/tag/status filtering");

// --- status: only the three manual values survive ---
assert.equal(normalizeChatStatus("running"), "running");
assert.equal(normalizeChatStatus("paused-ish"), "");
assert.equal(normalizeChatStatus(undefined), "");
assert.equal(normalizeChatStatus(42), "");
ok("unknown status normalizes to unset");

// --- radar suggests, never decides ---
assert.equal(radarSuggestion("working", ""), "running");
assert.equal(radarSuggestion("done", ""), "done");
assert.equal(radarSuggestion("stuck", ""), "running");
assert.equal(radarSuggestion("waiting-approval", ""), null);
assert.equal(radarSuggestion(null, ""), null);
assert.equal(radarSuggestion("working", "done"), null);
ok("radar suggestion only while status unset");

// --- decision summary ---
assert.equal(decisionSummary("satu\n  dua"), "satu dua");
assert.ok(decisionSummary("x".repeat(500)).length <= 140);
assert.ok(MAX_DECISION_CHARS >= 1000);
ok("decision summary compact");

// --- wiring: desktop commands registered + called, backup
// strict, Android parity, bilingual strings ---
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");
const lib = read("src-tauri/src/lib.rs");
const organize = read("src-tauri/src/organize.rs");
const backup = read("src-tauri/src/backup.rs");
const kotlin = read("android/app/src/main/java/com/musedeck/app/Organize.kt");
const store = read("android/app/src/main/java/com/musedeck/app/Store.kt");
const androidMain = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
for (const cmd of [
  "add_chat_tag", "remove_chat_tag", "set_chat_status",
  "add_decision_note", "update_decision_note", "delete_decision_note",
]) {
  assert.ok(lib.includes(`async fn ${cmd}`), `missing ${cmd}`);
  assert.ok(lib.includes(`            ${cmd},`), `${cmd} not registered`);
  assert.ok(main.includes(`"${cmd}"`), `shell never calls ${cmd}`);
}
// Old data loads: serde defaults on every new field.
for (const field of ["tags", "status", "decisions"]) {
  assert.match(
    organize,
    new RegExp(`#\\[serde\\(default\\)\\]\\s*pub ${field}`),
    `${field} lacks serde default`,
  );
}
assert.match(backup, /validate_strict\(&state\.folders, &state\.projects\)/);
assert.match(organize, /valid_chat_status/);
assert.match(main, /radarSuggestion\(/);
assert.match(main, /captureOrganize/);
// Android: same caps/rules, persisted JSON, UI dialogs + undo.
for (const needle of [
  "MAX_TAGS_PER_CHAT = 12", "MAX_TAG_CHARS = 32",
  "MAX_DECISIONS_PER_PROJECT = 200", "MAX_DECISION_CHARS = 2000",
  "fun cleanTag", "fun cleanDecision", "fun radarSuggestion",
  "DecisionsHeaderRow", "DecisionRow",
]) {
  assert.ok(kotlin.includes(needle), `Organize.kt missing ${needle}`);
}
for (const needle of ['"tags"', '"status"', '"decisions"', '"createdAt"']) {
  assert.ok(store.includes(needle), `Store.kt missing ${needle}`);
}
for (const needle of [
  "chatStatusDialog", "addTagDialog", "removeTagDialog",
  "decisionDialog", "decisionMenuDialog", "renderProjectFilters",
  "projectsTagFilter", "showUndoBar",
]) {
  assert.ok(androidMain.includes(needle), `MainActivity missing ${needle}`);
}
for (const key of [
  "chatStatusRunning", "chatStatusDone", "chatStatusStuck",
  "radarSuggest", "chatTagAdd", "chatTagRemove", "decisionsTitle",
  "decisionAdd", "decisionsEmpty", "decisionDeleted",
]) {
  const line = i18n.split("\n").find((l) => l.includes(`${key}:`));
  assert.ok(line, `missing i18n ${key}`);
  assert.ok(line.includes("en:") && line.includes("id:"), `${key} not bilingual`);
}
ok("desktop + backup + Android wiring, bilingual strings");

console.log(`\nALL ${passed} CHECKS PASSED`);
