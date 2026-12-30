// Lane C QA sweep 2026-12-23 (report+test only, HEAD d3c048a).
// Adversarial static audit: error plainness, EN/ID consistency,
// polling/render cost, sleeping-account RAM, startup.
// Each check encodes the DESIRED state. Checks that fail here are
// confirmed findings (evidence in the failure line), not opinions.
// Clean areas are pinned as passing guards so fixes cannot regress
// them silently. Run: node tests/qa-sweep-2026-12-23.test.mjs
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const checks = [];
const check = (id, ok, detail) => checks.push({ id, ok, detail });
const count = (s, re) => (s.match(re) || []).length;
const slice = (s, from, to) => {
  const a = s.indexOf(from);
  if (a < 0) return "";
  const b = to ? s.indexOf(to, a + from.length) : -1;
  return s.slice(a, b < 0 ? undefined : b);
};

const i18n = read("src/i18n.ts");
const main = read("src/main.ts");
const room = read("src/roomchat.ts");
const html = read("index.html");
const lib = read("src-tauri/src/lib.rs").split("\n#[cfg(test)]\nmod tests")[0];
const store = read("src-tauri/src/store.rs");
const radar = read("src-tauri/src/radar.rs");
const schema = read("roomchat/supabase/schema.sql");
const androidMain = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const androidLang = read(
  "android/app/src/main/java/com/musedeck/app/UiLanguage.kt");

// Lane D behaviour harness: transpile the real src/i18n.ts +
// src/roomchat.ts (Tauri stubbed, like tests/room-notify.test.mjs)
// so F1/F2/F4 assert what the user actually sees / how long the
// poller actually waits, not just that a regex matches.
const pureDir = mkdtempSync(join(tmpdir(), "qa-sweep-pure-"));
const transpilePure = (rel) => ts.transpileModule(read(rel),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
writeFileSync(join(pureDir, "tauri-stub.mjs"), "export const invoke = async () => null;\n");
writeFileSync(join(pureDir, "i18n.mjs"), transpilePure("src/i18n.ts"));
writeFileSync(join(pureDir, "roomchat.mjs"), transpilePure("src/roomchat.ts")
  .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
  .replace('from "./i18n"', 'from "./i18n.mjs"'));
globalThis.document = { documentElement: {}, querySelectorAll: () => [] };
const i18nMod = await import(pathToFileURL(join(pureDir, "i18n.mjs")).href);
const roomMod = await import(pathToFileURL(join(pureDir, "roomchat.mjs")).href);

// ---------- passing guards: areas verified clean ----------
{
  const keys = [...i18n.matchAll(/^ {2}(\w+): \{/gm)].map((m) => m[1]);
  const used = new Set();
  for (const src of [main, room, html]) {
    for (const m of src.matchAll(/\bt\("(\w+)"/g)) used.add(m[1]);
    for (const m of src.matchAll(
      /data-i18n(?:-html|-title|-aria|-placeholder)?="(\w+)"/g)) {
      used.add(m[1]);
    }
  }
  const missing = [...used].filter((k) => !keys.includes(k));
  check("guard-i18n-keys-exist", missing.length === 0,
    `${keys.length} keys, ${used.size} statically used, missing: ${missing}`);
  // Placeholder parity en vs id per entry.
  let bad = 0;
  for (const m of i18n.matchAll(
    /^ {2}\w+: \{ en: "((?:[^"\\]|\\.)*)", id: "((?:[^"\\]|\\.)*)" \}/gm)) {
    const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort().join();
    if (ph(m[1]) !== ph(m[2])) bad++;
  }
  check("guard-i18n-placeholder-parity", bad === 0,
    `${bad} entries with en/id placeholder mismatch`);
}
{
  // Every invoke() target exists in the Rust handler list.
  const inv = new Set([...(main + room).matchAll(
    /invoke(?:<[^>]+>)?\("(\w+)"/g)].map((m) => m[1]));
  const handler = slice(lib, "generate_handler!", "])");
  const cmds = new Set([...handler.matchAll(/^\s+(\w+),/gm)].map((m) => m[1]));
  const orphan = [...inv].filter((c) => !cmds.has(c));
  check("guard-menu-invoke-wiring", orphan.length === 0,
    `${inv.size} invoked, ${cmds.size} handlers, orphan invokes: ${orphan}`);
  const ids = [...html.matchAll(/ id="([\w-]+)"/g)].map((m) => m[1]);
  const dupes = ids.filter((v, i) => ids.indexOf(v) !== i);
  check("guard-html-ids-unique", dupes.length === 0,
    `${ids.length} ids, dupes: ${dupes}`);
}

// ---------- F1: desktop backend errors are English-only ----------
// fail() in main.ts toasts the raw string error from Rust, so every
// Err("...") literal is user-visible shell text. AGENTS.md: every
// shell string needs both languages. Only altroute/cookie/sshroute
// take ui_lang today.
{
  // Lane D fix (src/ only): fail()/modal/undo/lock all route
  // through plainErrorText(), which maps the English backend
  // sentence to a plain one in the UI language and drops the
  // raw {e} detail. The backend literals may stay English; what
  // the user sees may not. Asserted by behaviour, both languages.
  const lit = count(lib, /Err\("[A-Z]/g);
  const rawDisplay = count(main,
    /toast\(typeof error|textContent = typeof error|const text = typeof error === \"string\" \? error : t\(/g);
  const samples = [
    "That account no longer exists.",
    "Could not read that file: Permission denied (os error 13)",
    "Could not connect to the SSH server example.com:22. Check the host, port, and the VPS firewall. (Connection refused (os error 111))",
    "Export cancelled.",
    "Muse Deck is locked.",
    "That file is too large to save.",
  ];
  const seen = {};
  for (const lang of ["en", "id"]) {
    i18nMod.setUiLanguage(lang);
    seen[lang] = samples.map((x) => i18nMod.plainErrorText(x));
  }
  const leak = /os error|Permission denied|Connection refused|example\.com/;
  check("F1-backend-errors-localized",
    rawDisplay === 0 && /toast\(plainErrorText\(error\)\)/.test(main) &&
    seen.id.every((x, i) => x !== samples[i] && !leak.test(x)) &&
    seen.en.every((x) => !leak.test(x)) &&
    /tidak tersedia/.test(seen.id[0]) && /no longer available/.test(seen.en[0]),
    `fail() must map backend English to plain UI-language text ` +
    `(lib.rs still has ${lit} English Err literals; raw display ` +
    `sites in main.ts: ${rawDisplay}; ID sample: "${seen.id[0]}" / ` +
    `"${seen.id[1]}")`);
  check("F1b-backend-raw-os-errors",
    seen.en.concat(seen.id).every((x) => !leak.test(x)),
    `raw {e}/{error} detail (OS/reqwest text) must be dropped ` +
    `from the toast in both languages; EN: "${seen.en[1]}", ` +
    `ID: "${seen.id[1]}"`);
  const tray = [...lib.matchAll(
    /MenuItem::with_id\(app, "([\w-]+)", "([^"]+)"/g)]
    .map((m) => m[2]);
  check("F1c-tray-menu-localized",
    !tray.includes("Toggle VPN") && !tray.includes("Lock now"),
    `tray menu labels hardcoded English regardless of ui_language: ` +
    tray.join(" / "));
}

// ---------- F2: roomchat server errors raw + English-only ----------
// friendly() returns e.message verbatim; rpc() surfaces the raw
// PostgREST/Postgres message. All 97 schema raise texts are English,
// and unmapped Postgres errors (statement timeout, duplicate key,
// permission denied) reach the user untranslated and technical.
{
  const friendly = slice(room, "function friendly", "\n}");
  const samples = [
    "canceling statement due to statement timeout",
    'duplicate key value violates unique constraint "roomchat_members_pkey"',
    "permission denied for table roomchat_rooms",
    "invalid room, name, or token",
    "room is closed",
    "observers cannot post",
    "only the room owner can add members",
  ];
  const seen = {};
  for (const lang of ["en", "id"]) {
    i18nMod.setUiLanguage(lang);
    seen[lang] = samples.map((x) => i18nMod.plainErrorText(x));
  }
  const leak = /statement|constraint|permission denied for|invalid room|observers cannot|only the room owner/;
  check("F2-roomchat-friendly-plain",
    !/return e instanceof Error \? e\.message/.test(friendly) &&
    /plainErrorText\(e\)/.test(friendly) &&
    seen.en.concat(seen.id).every((x) => !leak.test(x)) &&
    seen.id.every((x, i) => x !== samples[i]) &&
    /kehabisan waktu/.test(seen.id[0]) && /sudah ada/.test(seen.id[1]) &&
    /tidak punya izin/.test(seen.id[2]) && /tidak berlaku/.test(seen.id[3]) &&
    /ditutup/.test(seen.id[4]),
    `friendly() must map raw server errors (timeout/duplicate/` +
    `permission/invalid token/closed) to plain EN/ID; schema.sql ` +
    `has ${count(schema, /raise exception/g)} English-only raise ` +
    `texts; ID samples: ${seen.id.slice(0, 5).join(" | ")}`);
}

// ---------- F3: Android generic exception text leaks ----------
// localizeErrorMessage: ID returns msg as-is, EN falls back to msg
// as-is. Callers pass generic e.message (download/VPN/import), so
// English technical IOException text lands in dialogs/notifications
// for ID users, and unmapped Indonesian text for EN users.
{
  check("F3-android-error-passthrough",
    !/if \(language == UiLanguage\.INDONESIAN\) return msg/.test(androidLang),
    `localizeErrorMessage returns unknown messages verbatim in both ` +
    `languages; MainActivity feeds it generic e.message ` +
    `(${count(androidMain, /localizeErrorMessage\(e\.message/g)} call sites)`);
}

// ---------- F4: desktop room polling cost ----------
// 4s interval forever: active room = check + room_info + task_list
// (3 RPC/4s = 45/min) plus up to 8 background rooms, no failure
// backoff, persist() (localStorage write) every poll even when
// nothing changed. Hidden window must slow polling down, never
// kill it outright: standby (bridge on), notifications and the
// broadcast count exist for when the user is not looking, so
// hidden stops a room only when bridge is off AND its
// notifications are muted; everything else drops to a 30s
// cadence. A bare `if (document.hidden) return;` in poll, the
// background poll or the interval fails this check on purpose.
{
  const poll = slice(room, "async function poll(", "async function backgroundPollRooms")
    || slice(room, "async function poll(", "// ---- attach");
  const bg = slice(room, "async function backgroundPollRooms()", "const auth =");
  const interval = room.match(/updateBroadcastCount\(\);\s*\}, (\d+)\);/);
  const tick = slice(room, "window.setInterval", "Dynamic room text");
  const hiddenMatrix = [
    roomMod.hiddenRoomPollAllowed(false, "mute"),
    roomMod.hiddenRoomPollAllowed(false, "all"),
    roomMod.hiddenRoomPollAllowed(false, "mentions"),
    roomMod.hiddenRoomPollAllowed(true, "mute"),
  ];
  check("F4-poll-hidden-guard",
    JSON.stringify(hiddenMatrix) ===
      JSON.stringify([false, true, true, true]) &&
    roomMod.HIDDEN_POLL_INTERVAL_MS === 30000 &&
    /hiddenRoomPollAllowed\(bridgeCfg\(entry\)\.on/.test(poll) &&
    /hiddenRoomPollAllowed\(\s*bridgeCfg\(entry\)\.on/.test(bg) &&
    /nextHiddenPollAt = Date\.now\(\) \+ HIDDEN_POLL_INTERVAL_MS/.test(poll) &&
    /nextHiddenBgAt = Date\.now\(\) \+ HIDDEN_POLL_INTERVAL_MS/.test(bg) &&
    !/if \(document\.hidden\) return;/.test(bg) &&
    !/if \(!force && document\.hidden\) return;/.test(poll) &&
    !/document\.hidden/.test(tick) &&
    /updateBroadcastCount\(\);/.test(tick),
    `hidden window must stop a room only when bridge off + ` +
    `notifications muted, else throttle visible ` +
    `${interval?.[1]}ms to ${roomMod.HIDDEN_POLL_INTERVAL_MS}ms ` +
    `(standby/notifications/broadcast survive tray/minimized); ` +
    `allowed matrix bridge-off+mute/all/mentions, bridge-on+mute: ` +
    hiddenMatrix.join("/"));
  const backoff = [0, 1, 2, 3, 4, 5, 9].map((n) => roomMod.pollBackoffMs(n));
  check("F4b-poll-failure-backoff",
    JSON.stringify(backoff) ===
      JSON.stringify([0, 4000, 8000, 16000, 32000, 60000, 60000]) &&
    /pollFailStreak\+\+/.test(poll) && /nextPollAt/.test(poll) &&
    /bgFailStreak\+\+/.test(bg) && /nextBgAt/.test(bg),
    `offline/500 must back off 4s->8s->16s->32s->60s cap for ` +
    `both the open room and background rooms; got ${backoff}`);
  const infoGate = /if \(!schemaOutdated \|\| force \|\| Date\.now\(\) - lastInfoTry > 30000\)/;
  check("F4c-poll-room-info-throttle",
    !infoGate.test(poll) &&
    /Date\.now\(\) - lastInfoTry > \(schemaOutdated \? 30000 : 20000\)/.test(poll) &&
    /Date\.now\(\) - lastTaskTry > 20000/.test(poll),
    `room_info + task_list must be throttled to 20s when healthy ` +
    `(30s retry while schema known old), not fetched every 4s poll`);
  check("F4d-persist-only-on-change",
    /json === lastPersisted/.test(room) &&
    /json === lastPersistedNotify/.test(room) &&
    /if \(entryChanged\) \{ persist\(\); roomListSig = ""; \}/.test(poll),
    `persist()/persistNotify() must skip the localStorage write ` +
    `when the serialized store is unchanged, and room_info must ` +
    `not persist/re-render the room list on identical fields`);
}

// ---------- F5: radar scan in every awake account page ----------
// setInterval(scan, 2000) per account webview, classify() walks up
// to 400 buttons with getClientRects+getComputedStyle each.
// Hidden (non-active) awake accounts must NOT pay that every 2s,
// but must also NOT be skipped forever: their working/done/
// waiting-approval status is the whole point of the radar.
// Desired: throttle — hidden scan at most every 15s, visible
// keeps the 2s cadence. A bare `if (document.hidden) return;`
// (the first fix attempt) fails this check on purpose.
{
  const script = slice(radar, "pub fn init_script", "#[cfg(test)]");
  check("F5-radar-hidden-throttle",
    /document\.hidden \? 15000 : 0/.test(script) &&
    /scanNow - lastScanAt < minScanGap/.test(script) &&
    /lastScanAt = scanNow/.test(script) &&
    !/if \(document\.hidden\) return;/.test(script) &&
    /setInterval\(scan, 2000\)/.test(script),
    `radar must throttle hidden scans to 15s (visible 2s), ` +
    `never skip hidden accounts permanently — background ` +
    `awake accounts still owe working/done/approval status; ` +
    `permanent-skip present: ` +
    `${/if \(document\.hidden\) return;/.test(script)}`);
}

// ---------- F6: startup loads every awake account at once ----------
// ensure_account_webviews creates a webview for ALL non-sleeping
// accounts at startup; once the route verifies they all load
// muse.ai simultaneously. Android creates WebViews lazily on
// first visit. Sleeping accounts correctly get no webview.
{
  const ensure = slice(lib, "fn ensure_account_webviews", "fn close_auth_popups");
  // Awake accounts load by design (radar/broadcast need live pages);
  // Sleep is the RAM control. The fixable part: active account first
  // so the visible page never queues behind background accounts.
  check("F6-startup-active-first",
    /active_account_id/.test(ensure) && /sort_by_key/.test(ensure) &&
    /account\.sleeping/.test(ensure),
    `startup must create the active account webview first and skip ` +
    `sleeping accounts entirely`);
  const hide = slice(lib, "fn hide_account_webviews", "fn show_active_account_webview");
  // One call site, but inside the per-account loop (before hide()).
  // Desired: a single save after the loop finishes.
  check("F6b-hide-save-state-once",
    Math.max(hide.indexOf("save_state()"), hide.indexOf("save_state_best_effort()")) >
      hide.lastIndexOf("webview.hide()"),
    `hide_account_webviews calls save_state() (full pretty-JSON ` +
    `atomic write) inside the per-account loop: N awake accounts = ` +
    `N full state.json writes per modal/lock/route hide, even when ` +
    `last_url is unchanged`);
}

// ---------- F7: snapshot decrypts vault entries for a boolean ----
// vault_entry_status decode_entry()s (full AES-GCM decrypt of cookie
// JSON / WireGuard conf) and discards plaintext, per account +
// profile, on every snapshot()/emit_state.
{
  const status = slice(store, "pub fn vault_entry_status", "pub fn profile_needs_reimport");
  check("F7-snapshot-no-decrypt-for-status",
    !/decode_entry/.test(status),
    `vault_entry_status fully decrypts each entry to answer Ok/ ` +
    `Undecryptable; snapshot() calls it per account+profile on ` +
    `every emit_state, materializing secrets in RAM needlessly`);
}

// ---------- F8: small EN/ID leftovers ----------
{
  const providers = read("src/providers.ts");
  check("F8-provider-generic-name-localized",
    !/name: "Any other WireGuard \.conf"/.test(providers) ||
    /nameId/.test(providers),
    `provider dropdown shows "Any other WireGuard .conf" in English ` +
    `to ID users (steps/note are translated, name is not)`);
  check("F8b-android-webview-pause",
    /\bweb\w*\.onPause\(\)/.test(androidMain),
    `Android detached/background account WebViews are never ` +
    `onPause()d (only removed from container); their JS timers ` +
    `keep running for every visited awake account`);
}

// ---------- report ----------
let failed = 0;
for (const c of checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"} ${c.id} — ${c.detail}`);
  if (!c.ok) failed++;
}
console.log(`\nqa-sweep-2026-12-23: ${checks.length - failed}/${checks.length} pass, ${failed} confirmed findings`);
if (failed) process.exit(1);
