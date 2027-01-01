// Room notifications (Discord-like): pure logic in src/roomchat.ts
// (filter/mute/mention/dedupe/burst/snippet/chime) + wiring proof that
// a non-active room is background-polled and notifies exactly once,
// while history at startup stays silent.
// Run: node tests/room-notify.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let passed = 0; const ok = (l) => console.log(`PASS ${++passed} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Pure helpers live in src/roomchat.ts (exported, like the other
// room helpers); transpile the real source with Tauri stubbed.
const pureDir = mkdtempSync(join(tmpdir(), "room-notify-pure-"));
const transpilePure = (rel) => ts.transpileModule(read(rel),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
writeFileSync(join(pureDir, "tauri-stub.mjs"), "export const invoke = async () => null;\n");
writeFileSync(join(pureDir, "i18n.mjs"), transpilePure("src/i18n.ts"));
writeFileSync(join(pureDir, "roomchat.mjs"), transpilePure("src/roomchat.ts")
  .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
  .replace('from "./i18n"', 'from "./i18n.mjs"'));
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
const N = await import(pathToFileURL(join(pureDir, "roomchat.mjs")).href);
const NOW = Date.parse("2026-12-23T12:00:00Z");
const fresh = (id, from, body, extra = {}) => ({
  id, from, body, createdAt: new Date(NOW - 5000).toISOString(), ...extra,
});
const based = (cursor = 0, unread = 0) => ({ cursor, baselined: true, unread });
const ctx = (extra = {}) => ({
  myName: "Dre", mode: "all", viewing: false, now: NOW, caughtUp: true, ...extra,
});

// --- prefs: normalize + effective mode (stricter wins) -------------
{
  const prefs = N.normalizeRoomNotifyPrefs({
    globalMode: "mentions", chime: "bell",
    perRoom: { "r1\nDre": "mute", "r2\nDre": "all", "r3\nDre": "bogus", "": "mute" },
  });
  assert.equal(prefs.globalMode, "mentions");
  assert.equal(prefs.chime, "bell");
  assert.deepEqual(prefs.perRoom, { "r1\nDre": "mute", "r2\nDre": "all" });
  // A room setting can only make things quieter than the global one:
  // global mentions-only is never loosened back to all by a room.
  assert.equal(N.effectiveRoomNotifyMode(prefs, "r1\nDre"), "mute");
  assert.equal(N.effectiveRoomNotifyMode(prefs, "r2\nDre"), "mentions");
  assert.equal(N.effectiveRoomNotifyMode(prefs, "nope"), "mentions");
  const dflt = N.normalizeRoomNotifyPrefs(null);
  assert.equal(dflt.globalMode, "all");
  assert.equal(dflt.chime, "chime");
  assert.equal(N.normalizeRoomNotifyPrefs({ globalMode: "mute" }).globalMode, "mute");
  assert.equal(N.normalizeRoomNotifyPrefs({ chime: "airhorn" }).chime, "chime");
  ok("prefs normalize; per-room only tightens the global mode");
}

// --- mention detection ----------------------------------------------
{
  assert.equal(N.mentionsMe("@Dre lihat ini", "Dre"), true);
  assert.equal(N.mentionsMe("halo @dre.", "Dre"), true, "case-insensitive, sentence dot");
  assert.equal(N.mentionsMe("@Dre-2 bukan saya", "Dre"), false, "longer name is someone else");
  assert.equal(N.mentionsMe("email a@Dre.com", "Dre"), false, "email-like is not a mention");
  assert.equal(N.mentionsMe("@all gas", "Dre"), true);
  assert.equal(N.mentionsMe("@everyone gas", "Dre"), true);
  assert.equal(N.mentionsMe("@Alpha gas", "Dre"), false);
  assert.equal(N.mentionsMe("Dre tanpa at", "Dre"), false);
  assert.equal(N.mentionsMe("@Dre", ""), false);
  assert.equal(N.mentionsMe(null, "Dre"), false);
  ok("mention: @me/@all only, boundaries + email guard");
}

// --- safe snippet -----------------------------------------------------
{
  const s = N.safeNotificationSnippet(
    "cek musedeck://room?room=secret&token=abc123 dan https://x.example/very/long/path\nbaris  kedua");
  assert.ok(!s.includes("secret") && !s.includes("abc123"), `invite link redacted: ${s}`);
  assert.ok(!s.includes("x.example"), `url redacted: ${s}`);
  assert.ok(!s.includes("\n"));
  const tok = N.safeNotificationSnippet("key sb_publishable_0123456789abcdef0123456789abcdef ya");
  assert.ok(!tok.includes("0123456789abcdef"), `token-ish redacted: ${tok}`);
  const long = N.safeNotificationSnippet("a".repeat(500));
  assert.ok(long.length <= 121 && long.endsWith("…"));
  assert.equal(N.safeNotificationSnippet("", "foto.png"), "📎 foto.png");
  assert.equal(N.safeNotificationSnippet("  ", ""), "");
  const bidi = N.safeNotificationSnippet("halo\u202Eevil\u0007");
  assert.ok(!bidi.includes("\u202E") && !bidi.includes("\u0007"));
  // A sender-controlled file name gets the same redaction.
  const evilName = N.safeNotificationSnippet("",
    "musedeck://room?room=secret&token=abc123.png");
  assert.ok(!evilName.includes("secret") &&
    !evilName.includes("abc123"), `media name redacted: ${evilName}`);
  ok("snippet: links/tokens redacted, one line, capped, media named");
}

// --- ingest: baseline/history/own/stale/viewing ----------------------
{
  // First sight of a room: history is silent, cursor still advances.
  let r = N.ingestRoomMessages(undefined,
    [fresh(1, "Alpha", "lama"), fresh(2, "Beta", "lama juga")], ctx());
  assert.equal(r.notify.length, 0);
  assert.equal(r.state.cursor, 2);
  assert.equal(r.state.baselined, true, "caught-up page completes baseline");
  assert.equal(r.state.unread, 0);
  // Not caught up yet (full page): still baselining next round.
  r = N.ingestRoomMessages(undefined, [fresh(1, "Alpha", "x")], ctx({ caughtUp: false }));
  assert.equal(r.state.baselined, false);
  r = N.ingestRoomMessages(r.state, [fresh(2, "Alpha", "y")], ctx({ caughtUp: true }));
  assert.equal(r.notify.length, 0, "history page 2 still silent");
  assert.equal(r.state.baselined, true);

  // Own messages never notify and never count unread.
  r = N.ingestRoomMessages(based(2), [fresh(3, "Dre", "pesanku")], ctx());
  assert.equal(r.notify.length, 0); assert.equal(r.state.unread, 0);
  assert.equal(r.state.cursor, 3);

  // Stale (app was closed): no system notification, unread still counts.
  const stale = { id: 4, from: "Alpha", body: "kemarin",
    createdAt: new Date(NOW - 60 * 60000).toISOString() };
  r = N.ingestRoomMessages(based(3), [stale], ctx());
  assert.equal(r.notify.length, 0); assert.equal(r.state.unread, 1);

  // Viewing the room: no notify, unread cleared.
  r = N.ingestRoomMessages(based(4, 7), [fresh(5, "Alpha", "hai")], ctx({ viewing: true }));
  assert.equal(r.notify.length, 0); assert.equal(r.state.unread, 0);

  // Import suppression window: silent, no unread.
  r = N.ingestRoomMessages(based(5), [fresh(6, "Alpha", "impor")], ctx({ suppress: true }));
  assert.equal(r.notify.length, 0); assert.equal(r.state.unread, 0);
  ok("ingest: baseline/own/stale/viewing/import all silent as specified");
}

// --- ingest: modes, dedupe, order, malformed -------------------------
{
  let r = N.ingestRoomMessages(based(0), [fresh(1, "Alpha", "halo")], ctx({ mode: "mute" }));
  assert.equal(r.notify.length, 0); assert.equal(r.state.unread, 0, "muted room adds no badge");

  r = N.ingestRoomMessages(based(0), [fresh(1, "Alpha", "halo semua")], ctx({ mode: "mentions" }));
  assert.equal(r.notify.length, 0); assert.equal(r.state.unread, 0);
  r = N.ingestRoomMessages(based(0), [fresh(1, "Alpha", "@Dre halo")], ctx({ mode: "mentions" }));
  assert.equal(r.notify.length, 1); assert.equal(r.state.unread, 1);
  assert.equal(r.notify[0].mentioned, true);
  // Quote-reply to me counts as a mention (no @tag needed);
  // replying to a case-different member does not.
  r = N.ingestRoomMessages(based(0),
    [fresh(1, "Alpha", "siap", { replyToFrom: "Dre" })],
    ctx({ mode: "mentions" }));
  assert.equal(r.notify.length, 1, "quote-reply to me mentions me");
  r = N.ingestRoomMessages(based(0),
    [fresh(1, "Alpha", "siap", { replyToFrom: "dre" })],
    ctx({ mode: "mentions" }));
  assert.equal(r.notify.length, 0, "reply to dre is not reply to Dre");

  // Dedupe: replayed ids and in-batch repeats notify once; cursor max.
  r = N.ingestRoomMessages(based(5),
    [fresh(7, "Alpha", "tujuh"), fresh(6, "Alpha", "enam"),
     fresh(7, "Alpha", "tujuh lagi"), fresh(5, "Alpha", "replay")], ctx());
  assert.deepEqual(r.notify.map((m) => m.id), [6, 7], "sorted, deduped, replay dropped");
  assert.equal(r.state.cursor, 7);
  r = N.ingestRoomMessages(r.state, [fresh(7, "Alpha", "replay")], ctx());
  assert.equal(r.notify.length, 0, "second poll of same id is silent");

  // Malformed rows never wedge or notify.
  r = N.ingestRoomMessages(based(7),
    [null, {}, { id: "x", from: "Alpha", body: "?" },
     { id: 8, from: 42, body: null, createdAt: "garbage" }], ctx());
  assert.equal(r.state.cursor, 8);
  assert.equal(r.notify.length, 1, "id+fresh-enough row still surfaces once");
  assert.equal(r.notify[0].from, "");
  ok("ingest: mute/mentions filter, dedupe by id, malformed tolerated");
}

// --- burst coalescing + cooldown + format -----------------------------
{
  const c = new N.NotificationCoalescer();
  const item = (from, snippet, mentioned = false) => ({ from, snippet, mentioned });
  c.push("r1", "Tim", [item("Alpha", "satu")], 1000);
  c.push("r1", "Tim", [item("Beta", "dua"), item("Alpha", "tiga")], 1500);
  assert.equal(c.collect(2000).length, 0, "quiet window not over");
  const due = c.collect(1500 + N.BURST_QUIET_MS);
  assert.equal(due.length, 1, "burst of 3 becomes one notification");
  assert.equal(due[0].count, 3);
  const fmt = N.formatRoomNotification(due[0], {
    manyTitle: "{count} new messages · {room}", attachment: "Attachment",
  });
  assert.equal(fmt.title, "3 new messages · Tim");
  assert.equal(fmt.body, "Alpha: tiga", "body shows the latest sender + snippet");

  // Cooldown: a second room right after waits, mention jumps queue.
  c.push("r2", "Lain", [item("Beta", "biasa")], 4000);
  c.push("r3", "Penting", [item("Alpha", "@Dre", true)], 4100);
  assert.equal(c.collect(4100 + N.BURST_QUIET_MS).length, 0, "global cooldown holds");
  const after = c.collect(1500 + N.BURST_QUIET_MS + N.NOTIFY_COOLDOWN_MS);
  assert.equal(after.length, 1);
  assert.equal(after[0].roomKey, "r3", "mention room flushes before plain room");

  // Max wait: a room that keeps receiving still flushes.
  const c2 = new N.NotificationCoalescer();
  for (let i = 0; i < 10; i++) c2.push("r", "R", [item("A", `m${i}`)], i * 1500);
  assert.equal(c2.collect(N.BURST_MAX_WAIT_MS).length, 1, "max-wait flush despite activity");

  // Single message format: sender + room title, snippet body, caps.
  const single = N.formatRoomNotification(
    { roomKey: "r", roomTitle: "Tim Launching", count: 1,
      items: [item("Alpha", "sudah beres")] },
    { manyTitle: "{count} · {room}", attachment: "Attachment" });
  assert.equal(single.title, "Alpha · Tim Launching");
  assert.equal(single.body, "sudah beres");
  const huge = N.formatRoomNotification(
    { roomKey: "r", roomTitle: "R".repeat(200), count: 1,
      items: [item("A".repeat(200), "b".repeat(400))] },
    { manyTitle: "{count} · {room}", attachment: "Attachment" });
  assert.ok(huge.title.length <= 80 && huge.body.length <= 200);
  const evil = N.formatRoomNotification(
    { roomKey: "r", roomTitle: "Tim\nPalsu\u202E", count: 1,
      items: [item("Alpha\r\nAdmin", "hai")] },
    { manyTitle: "{count} · {room}", attachment: "Attachment" });
  assert.ok(!/[\r\n\u202E]/.test(evil.title), `title one clean line: ${evil.title}`);
  ok("burst coalesced, cooldown + mention priority, format capped");
}

// --- store normalize/prune/migrate, badge -----------------------------
{
  const store = N.normalizeRoomNotifyStore({
    prefs: { globalMode: "all", chime: "soft", perRoom: { "a\nDre": "mute" } },
    rooms: { "a\nDre": { cursor: 9, baselined: true, unread: 3 },
             "b\nDre": { cursor: -1, baselined: "yes", unread: 1e9 },
             "c\nDre": "garbage" },
  });
  assert.equal(store.rooms["a\nDre"].unread, 3);
  assert.equal(store.rooms["b\nDre"].cursor, 0);
  assert.equal(store.rooms["b\nDre"].baselined, false);
  assert.ok(store.rooms["b\nDre"].unread <= 999);
  assert.equal(store.rooms["c\nDre"], undefined);
  assert.equal(N.totalUnread(store.rooms), 3 + store.rooms["b\nDre"].unread);
  assert.equal(N.badgeLabel(0), "");
  assert.equal(N.badgeLabel(5), "5");
  assert.equal(N.badgeLabel(150), "99+");
  N.migrateRoomNotifyKey(store, "a\nDre", "a\nBoss");
  assert.equal(store.rooms["a\nBoss"].cursor, 9, "self-rename keeps cursor");
  assert.equal(store.prefs.perRoom["a\nBoss"], "mute", "self-rename keeps mute");
  N.pruneRoomNotifyStore(store, ["a\nBoss"]);
  assert.deepEqual(Object.keys(store.rooms), ["a\nBoss"]);
  assert.deepEqual(Object.keys(store.prefs.perRoom), ["a\nBoss"]);
  // Create/join seeding: first new message can notify, history
  // cannot, and re-join never resets a baselined cursor/unread.
  const seeded = N.normalizeRoomNotifyStore(null);
  assert.equal(N.seedRoomNotifyBaseline(seeded, "new\nDre", 0), true);
  assert.deepEqual(seeded.rooms["new\nDre"],
    { cursor: 0, baselined: true, unread: 0, seenRoomUpTo: 0,
      dmUnreadByPeer: {}, seenDmUpToByPeer: {} });
  assert.equal(N.seedRoomNotifyBaseline(seeded, "join\nDre", 41), true);
  assert.equal(seeded.rooms["join\nDre"].cursor, 41);
  seeded.rooms["join\nDre"].unread = 2;
  assert.equal(N.seedRoomNotifyBaseline(seeded, "join\nDre", 99), false,
    "re-join keeps existing state");
  assert.equal(seeded.rooms["join\nDre"].cursor, 41);
  assert.equal(seeded.rooms["join\nDre"].unread, 2);
  assert.equal(N.seedRoomNotifyBaseline(seeded, "old\nDre", undefined),
    false, "old schema without last_message_id is not seeded");
  assert.equal(seeded.rooms["old\nDre"], undefined);
  ok("store survives garbage, rename migrates, prune drops left rooms");
}

// --- chime specs + player (fake AudioContext) -------------------------
{
  for (const id of ["chime", "bell", "soft"]) {
    const spec = N.CHIME_SPECS[id];
    assert.ok(spec.notes.length >= 2, `${id} is a phrase, not a beep`);
    for (const note of spec.notes) {
      assert.ok(note.freq >= 400 && note.freq <= 2200);
      assert.ok(note.partials.length >= 2, "harmonic partials, not a bare tone");
      assert.ok(note.gain <= 0.2, "gentle level");
      assert.ok(note.dur >= 0.4, "ringing decay, not a click");
    }
  }
  const made = { osc: [], gains: [] };
  const fakeCtx = {
    currentTime: 0, state: "running", destination: {},
    createOscillator() {
      const o = { type: "", frequency: { value: 0 }, started: null, stopped: null,
        connect(n) { return n; }, start(t) { this.started = t; },
        stop(t) { this.stopped = t; } };
      made.osc.push(o); return o;
    },
    createGain() {
      const g = { gain: { value: 0, setValueAtTime() {},
        linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect(n) { return n; } };
      made.gains.push(g); return g;
    },
    createBiquadFilter() {
      return { type: "", frequency: { value: 0 }, Q: { value: 0 },
        connect(n) { return n; } };
    },
    createDelay() {
      return { delayTime: { value: 0 }, connect(n) { return n; } };
    },
  };
  assert.equal(N.playChime("chime", fakeCtx), true);
  assert.ok(made.osc.length >= 4, "fundamentals + partials scheduled");
  assert.ok(made.osc.every((o) => o.type === "sine"), "sine only, no square beep");
  assert.equal(N.playChime("bogus", fakeCtx), true, "unknown id falls back, never throws");
  assert.equal(N.playChime("chime", null), false, "no audio -> false, no throw");
  // Suspended context: nothing is scheduled into it (that would
  // ding stale at the next user gesture); resume-then-play only.
  const oscBefore = made.osc.length;
  const suspended = { ...fakeCtx, state: "suspended",
    resume: async () => { suspended.state = "running"; } };
  assert.equal(N.playChime("chime", suspended), true);
  assert.equal(made.osc.length, oscBefore,
    "no oscillators scheduled while suspended");
  await sleep(10);
  assert.ok(made.osc.length > oscBefore,
    "plays once the context is actually running");
  ok("premium chime: harmonic sine phrases, safe player");
}

// --- wiring (static): UI + Rust click path + whatsnew -----------------
{
  const html = read("index.html");
  const main = read("src/main.ts");
  const roomchat = read("src/roomchat.ts");
  const i18n = read("src/i18n.ts");
  const lib = read("src-tauri/src/lib.rs");
  assert.match(html, /id="room-badge"/, "rail unread badge exists");
  assert.match(html, /id="room-notify-global"/, "global room-notify mode select");
  assert.match(html, /id="room-notify-sound"/, "chime choice select");
  assert.match(html, /id="room-notify-test"/, "test-sound button");
  assert.match(roomchat, /backgroundPollRooms/, "background poll of all saved rooms");
  assert.match(roomchat, /send_notification[\s\S]{0,200}roomKey/, "notification carries room key");
  assert.match(roomchat, /musedeck-open-room/, "click event opens the room");
  assert.match(main, /room-notification-open/, "shell forwards notification clicks");
  assert.match(roomchat, /data-room-notify/, "per-room mode select in room list");
  assert.match(main, /playChime\(/, "shell plays the chosen chime");
  assert.doesNotMatch(main, /\[880, 1320\]/, "old two-tone beep is gone");
  assert.match(lib, /on_action/, "Rust registers notification click handler");
  assert.match(lib, /room-notification-open/, "Rust emits open-room event");
  assert.match(main, /whatsNewNotifyTitle/, "whats-new step for notifications");
  for (const key of ["roomNotifyTitle", "roomNotifyAll", "roomNotifyMentions",
    "roomNotifyMute", "roomNotifyTestSound", "roomNotifyManyTitle",
    "whatsNewNotifyTitle", "whatsNewNotifyBody"]) {
    assert.match(i18n, new RegExp(`${key}: \\{`), `i18n key ${key}`);
  }
  ok("wiring: badge, controls, background poll, click-to-open, i18n");
}

// --- integration: non-active room notifies once, history silent ------
{
  const dir = mkdtempSync(join(tmpdir(), "room-notify-"));
  const transpile = (rel) => ts.transpileModule(read(rel),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(join(dir, "tauri-stub.mjs"),
    "export const invoke = async (cmd, args) => { (globalThis.__invokeCalls ??= []).push([cmd, args]); return null; };\n" +
    "export const listen = async (event, fn) => { (globalThis.__listeners ??= {})[event] = fn; return () => {}; };\n");
  writeFileSync(join(dir, "i18n.mjs"), transpile("src/i18n.ts"));
  writeFileSync(join(dir, "roomchat.mjs"), transpile("src/roomchat.ts")
    .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
    .replace('from "./i18n"', 'from "./i18n.mjs"'));

  const html = read("index.html");
  class El {
    constructor(tag, id = "", cls = "") {
      this.tagName = tag.toUpperCase(); this.id = id;
      this._cls = new Set(cls.split(/\s+/).filter(Boolean));
      this.dataset = {}; this.style = {}; this.children = [];
      this.parentElement = null; this._listeners = {};
      this.value = ""; this.textContent = ""; this._innerHTML = "";
      this.disabled = false; this.isConnected = true;
      this.options = []; this.files = []; this.open = false;
      this.scrollHeight = 0; this.scrollTop = 0; this.clientHeight = 0;
      this.type = tag === "input" ? "text" : ""; this.maxLength = 0;
      const self = this;
      this.classList = {
        add: (...c) => c.forEach((x) => self._cls.add(x)),
        remove: (...c) => c.forEach((x) => self._cls.delete(x)),
        contains: (c) => self._cls.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !self._cls.has(c) : !!force;
          if (on) self._cls.add(c); else self._cls.delete(c);
          return on;
        },
      };
    }
    get className() { return [...this._cls].join(" "); }
    set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) { this._innerHTML = String(v); this.children = []; }
    get firstElementChild() { return this.children[0] ?? null; }
    addEventListener(type, fn) { (this._listeners[type] ??= []).push(fn); }
    dispatch(type, ev = {}) {
      const e = { target: this, preventDefault() {}, key: "", shiftKey: false, ...ev };
      for (const fn of this._listeners[type] ?? []) fn(e);
    }
    click() { if (!this.disabled) this.dispatch("click"); }
    focus() { document.activeElement = this; }
    select() {}
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; }
    append(...cs) { cs.forEach((c) => this.appendChild(c)); }
    after(c) { c.parentElement = this.parentElement; }
    remove() {}
    setAttribute() {} removeAttribute() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
  }
  const byId = new Map();
  for (const m of html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const cls = /class="([^"]*)"/.exec(m[0])?.[1] ?? "";
    byId.set(m[2], new El(m[1], m[2], cls));
  }
  const body = new El("body");
  globalThis.document = {
    activeElement: null, documentElement: new El("html"), body,
    visibilityState: "visible", hasFocus: () => true,
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => new El(tag),
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {}, execCommand() {},
  };
  const intervals = [];
  globalThis.window = {
    setInterval: (fn, ms) => { intervals.push([fn, ms]); return intervals.length; },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };
  Object.defineProperty(globalThis, "navigator", {
    value: { language: "en", clipboard: { writeText: async () => {} } },
    configurable: true,
  });
  globalThis.MutationObserver = class { observe() {} };
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
  };
  store.set("muse-deck.roomchat", JSON.stringify({
    url: "https://example.supabase.co", anon: "sb_publishable_testkey123456",
    rooms: [
      { room: "room-a", token: "tok-a", name: "Dre", title: "Alpha Room",
        mode: "parallel", role: "owner", closed: false, links: {} },
      { room: "room-b", token: "tok-b", name: "Dre", title: "Beta Room",
        mode: "parallel", role: "owner", closed: false, links: {} },
    ],
    active: "room-a\nDre", lastName: "Dre",
  }));
  const nowIso = () => new Date().toISOString();
  const messages = {
    "room-a": [],
    "room-b": [{ id: 1, from: "Beta", body: "history lama", created_at: nowIso() }],
  };
  globalThis.fetch = async (url, opts) => {
    const fn = String(url).split("/rpc/")[1];
    const bodyIn = JSON.parse(opts?.body ?? "{}");
    let out = {};
    if (fn === "roomchat_room_info") {
      out = { title: bodyIn.p_room === "room-a" ? "Alpha Room" : "Beta Room",
        mode: "parallel", closed: false, role: "owner",
        members: [{ name: "Dre", role: "owner", online: true, revoked: false }] };
    } else if (fn === "roomchat_check") {
      const all = messages[bodyIn.p_room] ?? [];
      out = { messages: all.filter((m) => m.id > (bodyIn.p_after_id ?? 0))
          .slice(0, bodyIn.p_limit ?? 100),
        mode: "parallel", closed: false };
    } else if (fn === "roomchat_task_list") out = { tasks: [] };
    return { ok: true, status: 200, text: async () => JSON.stringify(out) };
  };
  globalThis.__invokeCalls = [];
  const mod = await import(pathToFileURL(join(dir, "roomchat.mjs")).href);
  mod.initRoomchat(() => [], () => {});
  await sleep(150);
  const notifies = () => globalThis.__invokeCalls.filter(([c]) => c === "send_notification");
  assert.equal(notifies().length, 0, "startup history in room B stays silent");

  // New message in the NON-active room; drive the 4s interval manually.
  messages["room-b"].push({ id: 2, from: "Beta", body: "kerjaan selesai",
    created_at: nowIso() });
  for (const [fn] of intervals) fn();
  await sleep(150);
  // Burst quiet window, then exactly one notification.
  await sleep(N.BURST_QUIET_MS + 400);
  assert.equal(notifies().length, 1, `one notification, got ${JSON.stringify(notifies())}`);
  const [, args] = notifies()[0];
  assert.match(args.title, /Beta · Beta Room/);
  assert.match(args.body, /kerjaan selesai/);
  assert.equal(args.roomKey, "room-b\nDre");
  const badge = byId.get("room-badge");
  assert.equal(badge.textContent, "1", "rail badge shows unread");
  assert.equal(badge.classList.contains("hidden"), false);

  // Re-poll same state: dedupe, no second notification.
  for (const [fn] of intervals) fn();
  await sleep(N.BURST_QUIET_MS + 300);
  assert.equal(notifies().length, 1, "replay does not re-notify");

  // Own message in room B: silent.
  messages["room-b"].push({ id: 3, from: "Dre", body: "dari saya", created_at: nowIso() });
  for (const [fn] of intervals) fn();
  await sleep(300);
  assert.equal(notifies().length, 1, "own message silent");
  ok("integration: background room notifies once, history/own/replay silent, badge=1");
}

console.log(`\nALL ${passed} CHECKS PASSED`);
