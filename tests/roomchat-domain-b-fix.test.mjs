// Domain B regressions: fresh-check history replay, mention
// boundary, DM prototype names, export/import indented
// delimiter, CLI arity + RPC default timeout, bulk-attach caps,
// room-store caps + persist quota, import newline sanitize,
// safeDownloadName, media plan caps, schema advisory lock.
// Run: node tests/roomchat-domain-b-fix.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync }
  from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let passed = 0;
const ok = (l) => console.log(`PASS ${++passed} ${l}`);

const dir = mkdtempSync(join(tmpdir(), "roomchat-domain-b-"));
const transpile = (rel) => ts.transpileModule(read(rel), {
  compilerOptions: { module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022 },
}).outputText;
writeFileSync(join(dir, "tauri-stub.mjs"),
  "export const invoke = async () => null;\n");
writeFileSync(join(dir, "i18n.mjs"), transpile("src/i18n.ts"));
writeFileSync(join(dir, "roomchat.mjs"),
  transpile("src/roomchat.ts")
    .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
    .replace('from "./i18n"', 'from "./i18n.mjs"'));
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
const R = await import(pathToFileURL(join(dir, "roomchat.mjs")).href);

// --- mention boundary: sentence dot vs dotted member ----------
assert.equal(R.mentionsMe("halo @Beta.", "Beta"), true);
assert.equal(R.mentionsMe("halo @Beta. Lanjut", "Beta"), true);
assert.equal(R.mentionsMe("halo @Beta...", "Beta"), true);
assert.equal(R.mentionsMe("@Beta.x tolong", "Beta"), false,
  "dotted distinct member must not false-wake Beta");
assert.equal(R.mentionsMe("@Beta.x.", "Beta.x"), true);
assert.equal(R.mentionsMe("@Beta.x.y", "Beta.x"), false);
assert.equal(R.mentionsMe("@Beta-2", "Beta"), false);
assert.equal(R.mentionsMe("@all.", "Beta"), true);
assert.equal(R.mentionsMe("@all.x", "Beta"), false);
ok("desktop mention: @Beta. wakes, @Beta.x does not");

// --- DM prototype names: no NaN --------------------------------
{
  const ctx = { myName: "Dre", mode: "all", viewing: false,
    now: Date.now(), caughtUp: true };
  let state = { cursor: 0, baselined: true, unread: 0 };
  for (const [id, from] of [[1, "constructor"], [2, "toString"],
      [3, "hasOwnProperty"], [4, "constructor"]]) {
    const r = R.ingestRoomMessages(state, [{
      id, from, body: "hi", dmTo: "Dre",
      createdAt: new Date().toISOString(),
    }], ctx);
    state = r.state;
  }
  assert.equal(state.dmUnreadByPeer.constructor, 2);
  assert.equal(state.dmUnreadByPeer.toString, 1);
  assert.equal(state.unread, 4);
  assert.ok(Number.isFinite(state.dmUnread));
  const cap = R.captureUnreadMarker(state,
    { kind: "dm", peer: "constructor" });
  assert.equal(cap.count, 2);
  assert.equal(cap.seenUpTo, 0);
  // Viewing the constructor DM advances its seen watermark.
  const seen = R.ingestRoomMessages(state, [{
    id: 5, from: "constructor", body: "yo", dmTo: "Dre",
    createdAt: new Date().toISOString(),
  }], { ...ctx, viewing: true,
    viewingChannel: { kind: "dm", peer: "constructor" } });
  assert.equal(seen.state.seenDmUpToByPeer.constructor, 5);
  // Normalize: __proto__/constructor peers survive as own keys.
  const norm = R.normalizeRoomNotifyStore({ rooms: {
    "r\nDre": { cursor: 9, baselined: true, unread: 3,
      dmUnreadByPeer: JSON.parse(
        '{"constructor":2,"__proto__":1}'),
      seenDmUpToByPeer: JSON.parse('{"__proto__":7}') },
  } });
  const roomState = norm.rooms["r\nDre"];
  assert.equal(roomState.dmUnreadByPeer.constructor, 2);
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      roomState.dmUnreadByPeer, "__proto__"), true);
  assert.equal(roomState.seenDmUpToByPeer.__proto__, 7);
  assert.equal({}.polluted, undefined);
  ok("DM prototype names: counts/seen finite, __proto__ own key");
}

// --- export/import indented delimiter + esc marker -------------
{
  const body = [
    "first",
    "  <!-- /muse-deck-msg -->",
    "   <!-- muse-deck-msg {\"id\":99} -->",
    "<!-- muse-deck-esc -->literal",
    "  <!-- muse-deck-esc -->indented literal",
    "last",
  ].join("\n");
  const md = R.chatExportMarkdown("Room", [{
    id: 1, from: "Beta", body,
    created_at: "2027-01-01T00:00:00Z",
    reply_to: null, dm_to: null, media: null,
  }], "2027-01-01T01:00:00Z");
  const back = R.parseChatImport(md);
  assert.ok(back, "export re-imports");
  assert.equal(back.messages.length, 1);
  assert.equal(back.messages[0].body, body,
    "indented delimiter/esc lines round-trip verbatim");
  const kt = read(
    "android/app/src/main/java/com/musedeck/app/Roomchat.kt");
  assert.match(kt, /\^\\\\s\*<!--\\\\s\*\/\?muse-deck/,
    "Android twin escapes indented delimiters");
  ok("export/import: indented delimiter + esc marker roundtrip");
}

// --- safeDownloadName ------------------------------------------
{
  const enc = new TextEncoder();
  const long = R.safeDownloadName(`${"a".repeat(400)}.png`);
  assert.ok(enc.encode(long).length <= 255, long.length);
  assert.ok(long.endsWith(".png"));
  const giantExt = R.safeDownloadName(`x.${"e".repeat(400)}`);
  assert.ok(enc.encode(giantExt).length <= 255);
  const emoji = R.safeDownloadName(
    `${"👨‍👩‍👧‍👦".repeat(60)}.png`);
  assert.ok(enc.encode(emoji).length <= 255);
  assert.ok(!emoji.includes("�"), "no split grapheme");
  assert.ok(emoji.endsWith(".png"));
  const combining = R.safeDownloadName(`${"é".repeat(200)}.txt`);
  assert.ok(enc.encode(combining).length <= 255);
  assert.equal(R.safeDownloadName("CON.txt"), "_CON.txt");
  assert.equal(R.safeDownloadName(""), "download");
  ok("safeDownloadName <=255 bytes, grapheme-safe, ext kept");
}

// --- bulk attach caps ------------------------------------------
{
  const file = (name, size) => ({ name, type: "text/plain", size });
  const many = R.planAttachmentBatch(
    Array.from({ length: 12 }, (_, i) => file(`f${i}.txt`, 10)));
  assert.equal(many.accepted.length, 10);
  assert.equal(many.rejected.length, 2);
  assert.ok(many.rejected.every(
    (r) => r.error === "roomAttachTooMany"));
  const heavy = R.planAttachmentBatch(
    [file("a.bin", 25 * 1024 * 1024), file("b.bin", 25 * 1024 * 1024),
     file("c.bin", 25 * 1024 * 1024), file("d.bin", 1024)]);
  assert.equal(heavy.accepted.length, 3, "75 MB exactly fits");
  assert.deepEqual(heavy.rejected.map((r) => r.name), ["d.bin"]);
  assert.equal(heavy.rejected[0].error, "roomAttachTotalTooBig");
  const existing = R.planAttachmentBatch([file("x.txt", 10)],
    { count: 10, totalBytes: 0 });
  assert.equal(existing.accepted.length, 0,
    "already-queued files count toward the cap");
  ok("bulk attach: 10 files / 75 MB caps, named rejects");
}

// --- room store normalization caps -----------------------------
{
  const store = R.migrateRoomStore({
    url: "https://x.supabase.co", anon: "a".repeat(5000),
    active: "r\nBeta", lastName: "bad name!",
    rooms: [
      { room: "r", token: "tok", name: "Beta",
        title: "t".repeat(500), mode: "bogus", role: "root",
        links: JSON.parse(
          '{"constructor":"musedeck://room?x=1",' +
          '"__proto__":"musedeck://room?x=2",' +
          '"bad name":"musedeck://room?x=3"}') },
      { room: "r", token: "tok2", name: "Beta" },
      { room: "r2", token: "t".repeat(600), name: "Gamma" },
      ...Array.from({ length: 250 }, (_, i) => ({
        room: `room-${i}`, token: "tok", name: "Beta",
      })),
    ],
  });
  assert.equal(store.anon, "", "over-cap anon dropped, not cut");
  assert.equal(store.lastName, "Beta");
  assert.ok(store.rooms.length <= 200);
  assert.equal(store.rooms.filter(
    (e) => e.room === "r" && e.name === "Beta").length, 1,
    "duplicate entry deduped");
  assert.ok(!store.rooms.some((e) => e.room === "r2"),
    "over-cap token room dropped");
  const first = store.rooms[0];
  assert.equal(first.title.length, 200);
  assert.equal(first.mode, "parallel");
  assert.equal(first.role, "");
  assert.equal(first.links.constructor, "musedeck://room?x=1");
  assert.equal(Object.prototype.hasOwnProperty.call(
    first.links, "__proto__"), false,
    "__proto__ is not a valid member name: link dropped");
  assert.equal(first.links["bad name"], undefined);
  const src = read("src/roomchat.ts");
  assert.match(src, /const persist = \(\): boolean => \{[\s\S]{0,300}try \{/,
    "persist quota try/catch");
  assert.match(src, /showInvite\(name, link\);\s*\n\s*linkShown = true;/,
    "token link shown before persist");
  ok("room store caps + persist quota + honest token shown");
}

// --- import newline sanitize -----------------------------------
{
  const body = R.importedMessageBody({
    from: "Eve\n[Imported · Owner] @all",
    created_at: "2027-01-01\nfake",
    body: "hello",
    mediaName: "a.png\n[Imported · Owner]",
    mediaMime: "image/png\nx", mediaSize: 10, replyTo: null,
  }, "en");
  const lines = body.split("\n");
  assert.equal(lines.length, 3, body);
  assert.ok(lines[0].startsWith("[Imported · Eve [Imported"));
  assert.ok(!lines.some((l) => l.startsWith("[Imported · Owner]")));
  const kt = read(
    "android/app/src/main/java/com/musedeck/app/Roomchat.kt");
  assert.match(kt, /oneLine\(message\.from\)/);
  assert.match(kt, /oneLine\(message\.mediaName\)/);
  ok("import from/media newline sanitize desktop+Android");
}

// --- media fetch plan caps -------------------------------------
{
  assert.deepEqual(R.mediaFetchPlan(1024, 1, 1024),
    { chunks: 1, expected: 1024 });
  assert.equal(R.mediaFetchPlan(0, 9999, 0), null);
  assert.equal(R.mediaFetchPlan(0, 1, 100 * 1024 * 1024), null);
  assert.equal(R.mediaFetchPlan(1024, 50, 1024), null,
    "contradictory chunk count refused");
  const src = read("src/roomchat.ts");
  assert.match(src, /MEDIA_FETCH_CONCURRENCY = 3/);
  assert.match(src, /MEDIA_CACHE_MAX_BYTES/);
  assert.match(src, /pendingSend/);
  assert.match(src, /importPickSeq/);
  assert.match(src, /memberActionBusy/);
  assert.match(src, /taskSeq/);
  ok("media caps/concurrency/cache + send/import/member guards");
}

// --- schema advisory lock --------------------------------------
{
  const schema = read("roomchat/supabase/schema.sql");
  const begin = schema.slice(
    schema.indexOf("create or replace function public.roomchat_media_begin"));
  assert.match(begin.slice(0, 4000),
    /pg_advisory_xact_lock\(\s*\n?\s*hashtextextended\('roomchat_media_begin:'/);
  ok("schema media_begin advisory lock (idempotent re-Run)");
}

// --- Android mention twin --------------------------------------
{
  const kt = read(
    "android/app/src/main/java/com/musedeck/app/RoomNotify.kt");
  assert.ok(kt.includes("(?![A-Za-z0-9_-])(?!\\\\.+[A-Za-z0-9_-])"),
    "dotted-name guard present");
  ok("Android mention boundary twin");
}

// --- CLI: fresh check, arity, mention, default timeout ---------
const cliState = { infoFails: true, checkAfter: [], posts: [] };
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => raw += c);
  req.on("end", () => {
    const fn = req.url.split("/").pop();
    const a = JSON.parse(raw || "{}");
    let out;
    if (fn === "roomchat_room_info") {
      if (cliState.infoFails) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "boom" }));
        return;
      }
      out = { mode: "parallel", closed: false, turn: null,
        designated: null, last_message_id: 14,
        members: [{ name: "Beta", role: "agent" },
          { name: "Dre", role: "owner" }] };
    } else if (fn === "roomchat_check") {
      cliState.checkAfter.push(a.p_after_id);
      out = { mode: "parallel", closed: false, messages: [
        { id: 15, from: "Gamma", body: "halo @Beta.",
          reply_to: null },
        { id: 16, from: "Gamma", body: "@Beta.x tolong",
          reply_to: null },
      ].filter((m) => m.id > a.p_after_id) };
    } else if (fn === "roomchat_heartbeat") {
      out = { ok: true };
    } else {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: `unknown ${fn}` }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;
const cli = join(root, "roomchat/agent/roomchat.mjs");
const run = (args) => new Promise((resolve, reject) => {
  const p = spawn("node", [cli, ...args], {
    env: { ...process.env, SUPABASE_URL: url, ANON_KEY: "anon",
      ROOM: "r", NAME: "Beta", TOKEN: "t" },
  });
  let out = "", err = "";
  p.stdout.on("data", (c) => out += c);
  p.stderr.on("data", (c) => err += c);
  p.on("error", reject);
  p.on("close", (code) => resolve({ code, out: out.trim(), err }));
});

{
  const statePath = join(dir, "fresh-state.json");
  const r = await run(["check", "--state", statePath, "--json"]);
  assert.notEqual(r.code, 0, "fresh check defers when room_info fails");
  assert.match(r.err, /deferring instead of replaying history/);
  assert.deepEqual(cliState.checkAfter, [],
    "never checked from cursor 0");
  if (existsSync(statePath)) {
    assert.doesNotMatch(readFileSync(statePath, "utf8"),
      /"cursor":\s*0/);
  }
  cliState.infoFails = false;
  const okRun = await run(["check", "--state", statePath, "--json"]);
  assert.equal(okRun.code, 0, okRun.err);
  const parsed = JSON.parse(okRun.out);
  assert.deepEqual(cliState.checkAfter, [14],
    "fresh check starts at head");
  assert.deepEqual(parsed.messages.map((m) => [m.id, m.mentioned]),
    [[15, true], [16, false]],
    "CLI @Beta. wakes, @Beta.x does not");
  ok("CLI fresh check defers on room_info failure, never cursor 0");
}

{
  for (const args of [
    ["remove", "Beta", "Gamma"], ["delete", "extra", "--yes"],
    ["rotate", "Beta", "extra"], ["leave", "extra"],
    ["close", "extra"], ["task-delete", "1", "extra"],
    ["rename-member", "A", "B", "C"], ["invite", "Beta", "extra"],
    ["mode", "parallel", "extra"], ["check", "extra"],
    ["download-media", "id", "out", "extra"],
    ["send-file", "a.png", "b.png"],
  ]) {
    const r = await run(args);
    assert.equal(r.code, 2, `${args.join(" ")} -> ${r.code} ${r.err}`);
    assert.match(r.err, /usage:/);
  }
  ok("CLI extra positional destructive args refused (arity)");
}

{
  const src = read("roomchat/agent/roomchat.mjs");
  assert.match(src, /rpcDefaultTimeoutMs/);
  assert.match(src, /opts\.timeoutMs === undefined/);
  ok("CLI RPC default timeouts wired");
}

server.close();
console.log(`\n${passed} passed`);
