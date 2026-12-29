import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
const dir = mkdtempSync(join(tmpdir(), "pre-v05-"));
const tr = (rel) => ts.transpileModule(
  readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
writeFileSync(join(dir, "tauri-stub.mjs"), "export const invoke = async () => null;\n");
writeFileSync(join(dir, "i18n.mjs"), tr("src/i18n.ts"));
writeFileSync(join(dir, "roomchat.mjs"), tr("src/roomchat.ts")
  .replace('from "@tauri-apps/api/core"', 'from "./tauri-stub.mjs"')
  .replace('from "./i18n"', 'from "./i18n.mjs"'));
const {
  memberPresence, memberPresenceLabel, normalizeWorkRole,
  parseSideChatMarkers, permissionArgs,
} = await import(pathToFileURL(join(dir, "roomchat.mjs")).href);

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// Stalled standby is its own honest state, never "online".
assert.equal(memberPresence(
  { online: true, note: "stalled", revoked: false, lastSeenAt: null }),
  "stalled");
assert.match(memberPresenceLabel(
  { online: true, note: "stalled", revoked: false, lastSeenAt: null }),
  /standby|macet|stuck/i);

// Work role: code points + no bidi/control disguise.
assert.equal(normalizeWorkRole("QA\u202e"), null);
assert.equal(normalizeWorkRole("😀".repeat(40))?.length, 80);
assert.equal(normalizeWorkRole("😀".repeat(41)), null);

// Side-chat cards: parity grammar, max 3, spaces in account ok.
const card = (n) =>
  `[musedeck-sidechat account="Akun ${n}" url="https://muse.ai/thread/abcdefgh-${n}" label="f${n}.zip (52 MB)"]`;
const segs = parseSideChatMarkers([1, 2, 3, 4].map(card).join("\n"));
assert.equal(segs.filter((s) => s.kind === "sidechat").length, 3);
assert.equal(parseSideChatMarkers(card(1))[0].account, "Akun 1");
assert.equal(parseSideChatMarkers(
  card(1).replace("f1.zip", "f\u202e1.zip"))
  .filter((s) => s.kind === "sidechat").length, 0);

// Permission dialog: untouched fields send null (keep server value).
const args = permissionArgs(
  { room: "r", name: "Owner", token: "t" }, "Beta",
  { workRole: "QA", canPost: false, canDm: true, canTasks: true, canMedia: true },
  { workRole: "QA", canPost: true, canDm: true, canTasks: true, canMedia: true });
assert.equal(args.p_work_role, null);
assert.equal(args.p_can_post, false);
assert.equal(args.p_can_dm, null);

// Wizard: one-click Supabase/SQL/schema on both platforms, and the
// bundled Android schema is byte-identical to the source of truth.
const html = read("index.html");
for (const id of ["room-wiz-supabase", "room-wiz-copy-schema", "room-wiz-sql"]) {
  assert.ok(html.includes(`id="${id}"`), id);
}
assert.equal(
  read("android/app/src/main/assets/roomchat-schema.sql"),
  read("roomchat/supabase/schema.sql"));
const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
assert.match(main, /roomchat-schema\.sql/);
assert.match(main, /Simpan & tes koneksi/);

// No seconds promise in setup copy; legend names every state.
const i18n = read("src/i18n.ts");
assert.doesNotMatch(i18n, /replies in seconds|balas hitungan detik/);
assert.match(i18n, /standby macet/);
assert.doesNotMatch(main, /standby balas hitungan/);

// Logic guards from the audit.
assert.match(read("src-tauri/src/isolation.rs"),
  /Object\.create\(OrigDTF\.prototype, \{\{ constructor/);
assert.match(read("src-tauri/src/extlink.rs"), /to_ipv4_mapped/);
const schema = read("roomchat/supabase/schema.sql");
const chunkFn = schema.slice(
  schema.indexOf("function public.roomchat_media_chunk"));
assert.match(chunkFn.slice(0, 900),
  /require_perm\(a\.member_id, 'can_media'\)/);
console.log("pre-v05-polish PASS");
