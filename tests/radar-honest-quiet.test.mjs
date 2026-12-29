// Radar honesty (Dre 2026-12-24): "Possibly stuck (guess)" in
// Needs your decision kept false-alarming on Alpha+Sunraku. A
// page quiet for 10 minutes is usually a long task (subagent /
// tool run), not a stuck agent, and it needs no decision. The
// state is now: 30 quiet minutes, labelled quiet/long-task, and
// never in the decision inbox or bell — only a real approval
// wait is a decision.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const i18n = read("src/i18n.ts");
const main = read("src/main.ts");
const radar = read("src-tauri/src/radar.rs");
const hub = read("android/app/src/main/java/com/musedeck/app/AccountHub.kt");
const kt = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const notif = read(
  "android/app/src/main/java/com/musedeck/app/EventNotifications.kt");

// Label: quiet / long task, never stuck/macet.
const line = i18n.split("\n").find((l) => l.includes("agentStuck:"));
assert.ok(line && !/stuck|macet/i.test(line.replace("agentStuck:", "")),
  "desktop label not stuck");
assert.ok(/quiet|senyap/i.test(line) && /long task|tugas panjang/i.test(line),
  "desktop label says quiet, may be a long task");
assert.ok(!/Diduga macet|May be stuck/.test(kt), "android label not stuck");
assert.ok(!/diduga macet|may be stuck/i.test(notif),
  "android notification not stuck");

// Threshold: 30 quiet minutes on both platforms.
assert.ok(/STUCK_AFTER_SECS: u64 = 1800/.test(radar), "desktop 30 min");
assert.ok(/STUCK_AFTER_MS = 30L \* 60L \* 1000L/.test(hub), "android 30 min");

// Decision inbox / bell: approval waits only.
const dec = main.slice(main.indexOf("function decisionAccounts"),
  main.indexOf("// ------------------------------------------------- auto-approve"));
assert.ok(dec.includes('"waiting-approval"'), "inbox keeps approvals");
assert.ok(!dec.includes('"stuck"'), "inbox excludes quiet state");
assert.ok(/fun AgentStatus\.needsDecision\(\): Boolean =\s*\n?\s*this == AgentStatus\.WAITING_APPROVAL\s*\n/.test(hub),
  "android needsDecision is approval only");

// Folder badge: a working account outranks a quiet one.
assert.ok(/"waiting-approval": 0, working: 1, stuck: 2, done: 3/.test(main),
  "folder rank working above quiet");

console.log("radar-honest-quiet: all assertions passed");
