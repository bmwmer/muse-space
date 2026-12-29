// Generic AI agent audit: no single gateway brand is the
// headline anywhere (UI, i18n, worker, SKILL), the add-agent UI
// offers both honest paths (OpenAI-compatible endpoint OR a full
// CLI agent) with generic presets and an optional API key, and
// the copied command never echoes back into the UI on copy
// failure (it carries the member token).
// Run: node tests/roomchat-generic-ai.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);

const html = read("index.html");
const i18n = read("src/i18n.ts");
const roomchat = read("src/roomchat.ts");
const worker = read("roomchat/agent/ai-worker.mjs");
const skill = read("roomchat/agent/SKILL.md");

// 1. Branding: the old gateway name and its default port are
// gone from every user/agent-facing surface; the headline term
// is the generic one.
for (const [label, text] of [["index.html", html], ["i18n", i18n],
    ["roomchat.ts", roomchat], ["ai-worker", worker],
    ["SKILL", skill]]) {
  assert.doesNotMatch(text, /9\s?router/i, `${label}: no gateway brand`);
  assert.doesNotMatch(text, /20128/, `${label}: no brand default port`);
}
assert.match(i18n, /OpenAI-compatible/);
ok("branding: generic term only, no gateway brand/port anywhere");

// 2. UI: two paths, generic presets, optional key.
for (const id of ["room-ai-path", "room-ai-key",
    "room-ai-endpoint-fields", "room-ai-agent-hint"]) {
  assert.match(html, new RegExp(`id="${id}"`), `index has #${id}`);
}
for (const preset of ["local", "lan", "cloud"]) {
  assert.match(html, new RegExp(`data-ai-preset="${preset}"`),
    `preset ${preset}`);
}
for (const key of ["roomAiPathLabel", "roomAiPathEndpoint",
    "roomAiPathAgent", "roomAiAgentHint", "roomAiPresetLocal",
    "roomAiPresetLan", "roomAiPresetCloud", "roomAiKeyNeeded",
    "roomAiKeyHint", "roomAiAgentCopied", "roomAiCopyFailed",
    "roomAiInvalid"]) {
  const line = i18n.split("\n").find((l) => l.includes(`${key}:`));
  assert.ok(line, `i18n key ${key} exists`);
  assert.match(line, /en:/, `${key} has en`);
  assert.match(line, /id:/, `${key} has id`);
}
// Full-agent path names examples as examples, endpoint path is
// the generic term; neither claims an unproven integration.
assert.match(i18n, /Hermes/);
assert.match(i18n, /Pi/);
ok("UI: endpoint vs full-agent path, presets, optional key, i18n pair");

// 3. Copied command: key placeholder only when the owner says a
// key is needed; endpoint validation mirrors the worker (no
// credentials/query/hash) BEFORE a member is created; copy
// failure never announces the token-bearing command; a double
// click cannot create/rotate twice.
const aiStart = roomchat.indexOf("async function addAiAgent");
const aiBlock = roomchat.slice(aiStart,
  roomchat.indexOf("room-advanced", aiStart));
assert.match(aiBlock, /room-ai-key/, "key toggle read");
assert.match(aiBlock, /AI_API_KEY/, "key placeholder still offered");
assert.match(aiBlock, /u\.search|u\.hash/,
  "query/hash endpoint rejected in UI like the worker");
assert.doesNotMatch(aiBlock, /announce\(ok \?[^:]*: cmd\)/,
  "copy failure must not echo the command");
assert.match(aiBlock, /disabled/, "in-flight double-click guard");
assert.match(aiBlock, /setupInstruction\(/,
  "full-agent path copies the CLI setup text");
ok("command: optional key, worker-mirrored validation, no token echo");

// 4. SKILL: both paths documented honestly, generic env surface.
assert.match(skill, /AI_EXTRA_HEADERS/);
assert.match(skill, /AI_TIMEOUT_MS/);
assert.match(skill, /Hermes/);
assert.match(skill, /\bPi\b/);
assert.match(skill, /wait/);
assert.match(skill, /not (verified|proven)|depends on/i,
  "endpoint exposure of a full agent is not claimed as proven");
assert.match(worker, /AI_EXTRA_HEADERS/);
ok("SKILL/worker: two paths, honest limits, generic env");

console.log(`\nALL ${passed} CHECKS PASSED`);
