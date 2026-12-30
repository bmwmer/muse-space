// Desktop session-file export/import guard (per-account cookie
// modal). The crypto/format itself is pinned in Rust tests
// (cookie.rs: RFC 7914 PBKDF2 vectors, Node-generated known-answer
// file, round-trip, tamper). This guard pins the wiring: native
// only cookie handling, password rules, EN/ID warning copy, tour
// steps in both tours, and the shared format constants.
// Run: node tests/session-file.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");
const lib = read("src-tauri/src/lib.rs");
const cookieRs = read("src-tauri/src/cookie.rs");
const androidSession = read(
  "android/app/src/main/java/com/musedeck/app/SessionTransfer.kt",
);

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

function entry(key) {
  const m = i18n.match(new RegExp(`\\n  ${key}: \\{([\\s\\S]*?)\\n  \\},|\\n  ${key}: \\{([^\\n]*)\\},`));
  assert.ok(m, `i18n key ${key} missing`);
  const body = m[1] ?? m[2];
  const en = body.match(/en: "((?:[^"\\]|\\.)*)"/)?.[1] ?? "";
  const id = body.match(/id: "((?:[^"\\]|\\.)*)"/)?.[1] ?? "";
  assert.ok(en && id, `i18n key ${key} needs en + id`);
  return { en, id };
}

// ---- Shared format constants (Android twin must match) ----------
for (const needle of [
  'SESSION_MAGIC: &str = "muse-deck-session"',
  'SESSION_KDF: &str = "pbkdf2-hmac-sha256"',
  "SESSION_ITERATIONS: u32 = 600_000",
  "SESSION_MIN_ITERATIONS: u32 = 600_000",
  "SESSION_MAX_ITERATIONS: u32 = 2_000_000",
  "SESSION_MAX_FILE_BYTES: usize = 256 * 1024",
  "SESSION_MIN_PASSWORD_CHARS: usize = 12",
  "SESSION_MAX_PASSWORD_CHARS: usize = 1024",
  "MAX_COOKIES: usize = 64",
  "MAX_COOKIE_NAME_CHARS: usize = 128",
  "MAX_COOKIE_VALUE_BYTES: usize = 8192",
  "MAX_COOKIE_PATH_CHARS: usize = 1024",
  "MAX_ACCOUNT_NAME_CHARS: usize = 200",
  '"account-session"',
]) {
  assert.ok(cookieRs.includes(needle), `cookie.rs missing ${needle}`);
}
ok("shared session format constants pinned (magic/kdf/iterations/caps)");

// Cross-limit guard: the canonical limits are the stricter side's,
// and the Android twin's named constants must equal them — drift
// here means one platform exports files the other refuses.
function androidConst(name) {
  const m = androidSession.match(new RegExp(`${name} = ([0-9_]+)(?: \\* ([0-9_]+))?`));
  assert.ok(m, `Android ${name} missing`);
  return Number(m[1].replaceAll("_", "")) * (m[2] ? Number(m[2].replaceAll("_", "")) : 1);
}
assert.equal(androidConst("MAX_SESSION_COOKIES"), 64, "Android cookie cap must be canonical 64");
assert.equal(androidConst("SESSION_PASSWORD_MIN_LENGTH"), 12);
assert.equal(androidConst("SESSION_PASSWORD_MAX_LENGTH"), 1024);
assert.equal(androidConst("MAX_SESSION_FILE_BYTES"), 256 * 1024);
assert.equal(androidConst("SESSION_EXPORT_ITERATIONS"), 600000);
ok("cross-limit guard: Android named constants equal canonical desktop limits");

// ---- Cookie modal buttons + password flows ----------------------
for (const id of ["cookie-export-session", "cookie-import-session"]) {
  assert.ok(main.includes(`id="${id}"`), `cookie modal missing #${id}`);
}
assert.match(main, /invoke<boolean>\("export_session_file", \{\s*accountId: account\.id,\s*password: passwordEl\.value,\s*lang: uiLanguage\(\),\s*\}\)/);
assert.match(main, /invoke<\{[\s\S]*?\} \| null>\("preview_session_import", \{\s*accountId: account\.id,\s*password: passwordEl\.value,\s*lang: uiLanguage\(\),\s*\}\)/);
assert.match(main, /invoke<boolean>\("apply_session_import", \{\s*accountId: account\.id,\s*token: preview\.token,\s*lang: uiLanguage\(\),\s*\}\)/);
assert.ok(main.includes('"cancel_session_import"'), "cancel drops the parked import");
assert.ok(!main.includes("import_session_file"), "one-phase import command is gone");
// Export: password + confirm, min 12, mismatch refused, cleared after.
assert.ok(main.includes('id="session-password-confirm"'), "export needs confirm field");
assert.match(main, /\[\.\.\.passwordEl\.value\]\.length < 12/);
assert.match(main, /\[\.\.\.passwordEl\.value\]\.length > 1024/);
assert.ok(main.includes("cookieSessionPasswordMismatch"));
assert.ok(main.includes('passwordEl.value = ""'), "password field cleared after use");
// Cancelled native dialog keeps the modal, claims no success.
assert.match(main, /if \(!written\) return false/);
assert.match(main, /if \(!preview\) return false/);
ok("cookie modal: export + two-phase import, password 12..1024 scalars, cancel is honest");

// ---- Warning copy EN/ID: sign-in key, never share, no recovery --
for (const key of [
  "cookieExportSession", "cookieImportSession", "cookieSessionWarning",
  "cookieExportSessionTitle", "cookieImportSessionTitle",
  "cookieExportSessionBody", "cookieImportSessionBody",
  "cookieSessionPassword", "cookieSessionPasswordConfirm",
  "cookieSessionPasswordShort", "cookieSessionPasswordMismatch",
  "cookieSessionExported", "cookieSessionImported",
  "cookieSessionConfirmTitle", "cookieSessionConfirmBody",
  "cookieSessionConfirmApply", "cookieSessionPasswordLong",
  "tourSessionTitle", "tourSessionBody",
]) entry(key);
{
  const { en, id } = entry("cookieSessionWarning");
  assert.match(en, /sign-in key/i); assert.match(en, /never share/i);
  assert.match(en, /no recovery/i);
  assert.match(id, /kunci masuk/i); assert.match(id, /jangan pernah membagikan/i);
  assert.match(id, /tidak ada pemulihan/i);
  const body = entry("tourSessionBody");
  assert.match(body.en, /menu.*Cookie/i); assert.match(body.en, /password-encrypted/i);
  assert.match(body.en, /never share/i); assert.match(body.en, /cannot be recovered/i);
  assert.match(body.id, /menu akun.*Cookie/i); assert.match(body.id, /terenkripsi password/i);
  assert.match(body.id, /jangan pernah dibagikan/i); assert.match(body.id, /tidak bisa dipulihkan/i);
}
ok("warning + tour copy EN/ID: sign-in key, never share, forgotten = no recovery");
{
  const confirm = entry("cookieSessionConfirmBody");
  for (const text of [confirm.en, confirm.id]) {
    assert.ok(text.includes("{source}") && text.includes("{count}") && text.includes("{target}"),
      "confirm body names source, count and target");
  }
  assert.match(confirm.en, /replaces/i);
  assert.match(confirm.id, /mengganti/i);
  // Source/target names are escaped before they reach bodyHtml.
  assert.ok(main.includes("source: escapeHtml(preview.accountName)"));
  assert.ok(main.includes("target: escapeHtml(account.name)"));
  // What's-new intro mentions the session file.
  const intro = entry("whatsNewBody");
  assert.match(intro.en, /session file/i);
  assert.match(intro.id, /file sesi/i);
}
ok("import confirmation copy EN/ID + escaped names; what's-new intro mentions session file");

// ---- Tour steps: regular + what's-new, small account targets --
for (const table of ["TOUR_STEPS", "WHATS_NEW_STEPS"]) {
  const block = main.match(new RegExp(`const ${table}: TourStep\\[\\] = \\[([\\s\\S]*?)\\n\\];`))?.[1];
  assert.ok(block, `${table} not found`);
  assert.match(
    block,
    /\{ target: "#account-list \.account-menu-btn", fallbackTarget: "#add-account", titleKey: "tourSessionTitle", bodyKey: "tourSessionBody", panel: "accounts" \}/,
    `${table} needs the session step on the account menu button`,
  );
}
ok("session tour step in regular + what's-new tours, target account menu button");

// ---- Native handling: cookies never reach frontend/logs ---------
assert.ok(lib.includes("export_session_file,"), "export command registered");
assert.ok(lib.includes("preview_session_import,"), "preview command registered");
assert.ok(lib.includes("apply_session_import,"), "apply command registered");
assert.ok(lib.includes("cancel_session_import,"), "cancel command registered");
assert.ok(!lib.includes("import_session_file"), "one-phase import command is gone");
// Live cookies read natively, merged live-first, written restricted.
assert.match(lib, /\.cookies\(\)/);
assert.ok(lib.includes("merge_for_export(&stored, &live, now, lang)"));
assert.ok(lib.includes("options.mode(0o600)"), "unix 0600 on session file");
// Import: capped read in preview; apply clears jar cookies not in
// the file, injects, and commits the vault only after the inject.
assert.ok(lib.includes("read_text_capped(&path, cookie::SESSION_MAX_FILE_BYTES)"));
{
  const apply = lib.slice(lib.indexOf("async fn apply_session_import"));
  const clearAt = apply.indexOf("delete_cookie_from_webview(&webview, name, domain, path, *host_only)");
  const injectAt = apply.indexOf("apply_cookies_to_webview(&app, &account_id, &cookies)");
  const commitAt = apply.indexOf("store.vault_put(&cookie::vault_key(&account_id), &text)");
  assert.ok(clearAt > 0 && injectAt > clearAt, "jar cleared before inject");
  assert.ok(commitAt > injectAt, "vault committed only after successful inject");
  assert.ok(apply.includes("rollback_session_import"), "partial failure rolls back");
  assert.ok(apply.includes("old_stored_raw"), "rollback restores old stored copy");
  assert.ok(apply.includes("muse_jar_identities"), "clear uses the live jar list");
}
// Parked import: one-time token, capped, expiring, dropped on
// lock and on account delete.
assert.ok(lib.includes("PARKED_IMPORT_CAP"), "parked imports capped");
assert.ok(lib.includes("PARKED_IMPORT_TTL"), "parked imports expire");
assert.match(lib, /parked_session_imports\.lock\(\)\.unwrap\(\)\.remove\(&token\)/, "token consumed on apply");
assert.match(lib, /fn lock_app[\s\S]*?parked_session_imports\.lock\(\)\.unwrap\(\)\.clear\(\)/, "lock drops parked imports");
assert.match(lib, /parked_session_imports[\s\S]*?retain\(\|_, entry\| entry\.account_id != account_id\)/, "delete drops parked imports");
// Every session command gates on locked + awake + exists under the
// store lock, re-checked after dialogs/decrypt, and never logs.
for (const fn of ["export_session_file", "preview_session_import", "apply_session_import"]) {
  const body = lib.slice(lib.indexOf(`async fn ${fn}`), lib.indexOf("\n}\n", lib.indexOf(`async fn ${fn}`)));
  assert.ok(body.includes("check_unlocked_awake"), `${fn} locked/awake/exists gate`);
  assert.ok(!/println!|eprintln!|dbg!/.test(body), `${fn} must not log`);
  assert.ok(!body.includes("toast("), `${fn} must not toast paths/values`);
}
assert.match(lib, /fn check_unlocked_awake[\s\S]*?let store = state\.store\.lock\(\)\.unwrap\(\);[\s\S]*?state\.locked\.lock\(\)\.unwrap\(\)/, "gate judged under store lock");
// Dialog titles localized via the lang param.
assert.ok(lib.includes("Simpan file sesi Muse Deck terenkripsi"), "export dialog title ID");
assert.ok(lib.includes("Pilih file sesi Muse Deck"), "import dialog title ID");
assert.ok(lib.includes("fn session_lang"), "lang param resolved natively");
// Host-only: live dot spelling, apply/delete domain argument,
// unknown secure/httpOnly default on.
assert.ok(lib.includes("host_only_or_default()"), "apply respects host-only");
assert.ok(lib.includes("cookie_domain_arg"), "domain argument distinguishes host-only");
assert.match(lib, /live\.secure\(\)\.unwrap_or\(true\)/, "unknown Secure defaults on");
assert.match(lib, /live\.http_only\(\)\.unwrap_or\(true\)/, "unknown HttpOnly defaults on");
// Apply respects recorded attrs; legacy defaults stay.
assert.ok(lib.includes("stored.secure_or_default()"));
assert.ok(lib.includes("stored.http_only_or_default()"));
assert.match(lib, /Some\(None\) => builder,/);
assert.ok(lib.includes("builder.expires(when)"));
assert.ok(lib.includes("expires(None::<tauri::webview::cookie::time::OffsetDateTime>)"));
ok("native-only cookies: live-first merge, 0600 write, parked preview, clear+inject+commit, rollback, host-only");

console.log(`\nALL ${passed} CHECKS PASSED`);
