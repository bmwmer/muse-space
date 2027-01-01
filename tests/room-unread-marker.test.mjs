// Opening a room lands on the first unread message with a
// divider marker (desktop + Android twins share the plan).
// Run: node tests/room-unread-marker.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);

const pureDir = mkdtempSync(join(tmpdir(), "room-unread-"));
const transpilePure = (rel) => ts.transpileModule(read(rel),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
writeFileSync(join(pureDir, "tauri-stub.mjs"), "export const invoke = async () => null;\n");
writeFileSync(join(pureDir, "i18n.mjs"), transpilePure("src/i18n.ts"));
writeFileSync(join(pureDir, "roomchat.mjs"), transpilePure("src/roomchat.ts")
  .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
  .replace('from "./i18n"', 'from "./i18n.mjs"'));
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
const N = await import(pathToFileURL(join(pureDir, "roomchat.mjs")).href);
const NOW = Date.parse("2027-01-01T12:00:00Z");
const fresh = (id, from, body, extra = {}) => ({
  id, from, body, createdAt: new Date(NOW - 5000).toISOString(), ...extra,
});
const ctx = (extra = {}) => ({
  myName: "Dre", mode: "all", viewing: false, now: NOW, caughtUp: true, ...extra,
});

// --- plan: where the divider goes in the visible window -----------
{
  const plan = N.unreadMarkerPlan;
  assert.equal(typeof plan, "function");
  // No unread / nothing visible: no marker, open at the bottom.
  assert.equal(plan([1, 2, 3], 1, 0), null);
  assert.equal(plan([], 0, 5), null);
  // Seen up to 2, unread from 3: divider before id 3 (index 2).
  assert.deepEqual(plan([1, 2, 3, 4], 2, 2), { index: 2, earlier: false });
  // Everything visible is unread (seen watermark before window):
  // divider at the top, flagged earlier (more may sit above).
  assert.deepEqual(plan([10, 11, 12], 5, 8), { index: 0, earlier: true });
  // Seen watermark inside window but unread count smaller than
  // the tail (own/filtered messages in between): boundary is
  // still the watermark, not count-from-the-end.
  assert.deepEqual(plan([1, 2, 3, 4, 5], 2, 1), { index: 2, earlier: false });
  // Unread newer than everything loaded: nothing to mark yet.
  assert.equal(plan([1, 2], 5, 1), null);
  // Legacy state (no watermark): fall back to count-from-the-end.
  assert.deepEqual(plan([1, 2, 3, 4], 0, 2), { index: 2, earlier: false });
  assert.deepEqual(plan([1, 2], 0, 9), { index: 0, earlier: true });
  // Garbage ids never wedge the plan.
  assert.deepEqual(plan([1, NaN, 3], 1, 1), { index: 2, earlier: false });
  ok("unreadMarkerPlan: watermark, earlier-window, legacy, garbage");
}

// --- capture: per-channel seen watermark + unread portion ---------
{
  const state = {
    cursor: 20, baselined: true, unread: 5, dmUnread: 2,
    seenRoomUpTo: 12,
    dmUnreadByPeer: { Beta: 2 },
    seenDmUpToByPeer: { Beta: 15 },
  };
  assert.deepEqual(N.captureUnreadMarker(state, { kind: "room" }),
    { seenUpTo: 12, count: 3 });
  assert.deepEqual(N.captureUnreadMarker(state, { kind: "dm", peer: "Beta" }),
    { seenUpTo: 15, count: 2 });
  assert.equal(N.captureUnreadMarker(state, { kind: "dm", peer: "Gamma" }), null);
  assert.equal(N.captureUnreadMarker(undefined, { kind: "room" }), null);
  assert.equal(N.captureUnreadMarker(
    { cursor: 1, baselined: true, unread: 0 }, { kind: "room" }), null);
  ok("captureUnreadMarker: room/DM portions stay separate");
}

// --- ingest + normalize keep the watermarks honest -----------------
{
  const store = N.normalizeRoomNotifyStore({ rooms: { "r\nDre": {
    cursor: 20, baselined: true, unread: 5, dmUnread: 99,
    seenRoomUpTo: 12.9,
    dmUnreadByPeer: { Beta: 2, "": 3, Gamma: -1 },
    seenDmUpToByPeer: { Beta: 15, Gamma: "x" },
  } } });
  const s = store.rooms["r\nDre"];
  assert.equal(s.seenRoomUpTo, 12);
  assert.deepEqual(s.dmUnreadByPeer, { Beta: 2 });
  assert.deepEqual(s.seenDmUpToByPeer, { Beta: 15 });
  assert.equal(s.dmUnread, 5, "legacy aggregate remainder kept, clamped to unread");

  // A DM counted while viewing the room channel lands in the
  // per-peer map; the room portion is untouched.
  const r = N.ingestRoomMessages(
    { cursor: 20, baselined: true, unread: 0 },
    [fresh(21, "Beta", "hi", { dmTo: "Dre" }), fresh(22, "Beta", "room")],
    ctx({ viewing: true, viewingChannel: { kind: "room" } }));
  assert.equal(r.state.unread, 1);
  assert.equal(r.state.dmUnread, 1);
  assert.deepEqual(r.state.dmUnreadByPeer, { Beta: 1 });
  ok("normalize + ingest: per-peer DM unread, watermarks sanitized");
}

// --- watermark advances for live-read / own / filtered ------------
{
  // Read A-E live in the room channel, leave, F-G unread: the
  // divider boundary must be E, not wherever the room opened.
  let state = { cursor: 10, baselined: true, unread: 0, seenRoomUpTo: 10 };
  let r = N.ingestRoomMessages(state,
    [fresh(11, "Beta", "a"), fresh(12, "Beta", "b")],
    ctx({ viewing: true, viewingChannel: { kind: "room" } }));
  assert.equal(r.state.seenRoomUpTo, 12);
  assert.equal(r.state.unread, 0);
  r = N.ingestRoomMessages(r.state,
    [fresh(13, "Dre", "mine"), fresh(14, "Beta", "c")],
    ctx({ viewing: false }));
  assert.equal(r.state.seenRoomUpTo, 13, "own message advances");
  assert.equal(r.state.unread, 1);
  assert.deepEqual(
    N.captureUnreadMarker(r.state, { kind: "room" }),
    { seenUpTo: 13, count: 1 });
  // Mode-filtered messages are not unread and move the boundary.
  r = N.ingestRoomMessages(r.state,
    [fresh(15, "Beta", "no mention")],
    ctx({ mode: "mentions" }));
  assert.equal(r.state.seenRoomUpTo, 15);
  assert.equal(r.state.unread, 1);
  ok("watermark advances live/own/filtered, divider stays honest");
}

// --- wiring: divider rendered, scrolled to, bilingual -------------
{
  const src = read("src/roomchat.ts");
  const css = read("src/styles.css");
  const i18n = read("src/i18n.ts");
  assert.match(src, /room-unread-divider/);
  assert.match(css, /\.room-unread-divider\s*\{/);
  assert.match(i18n, /roomUnreadDivider:/);
  assert.match(i18n, /roomUnreadDividerEarlier:/);
  // Capture happens on the open transitions, before markRoomRead
  // clears the badge/watermark.
  assert.match(src, /captureUnreadMarker\(/);
  const kt = read("android/app/src/main/java/com/musedeck/app/RoomNotify.kt");
  const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
  assert.match(kt, /fun unreadMarkerPlan\(/);
  assert.match(main, /unreadDivider/);
  ok("wiring: divider + i18n + Android twin present");
}
console.log(`room-unread-marker: ${passed} passed`);
