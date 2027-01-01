// Domain A regressions (2027-01-01): lock overlay/keyboard escape,
// backend locked gates on mutation commands, Android corrupt-JSON
// preservation, desktop sleep-all approved-busy, Android update
// cancel/redownload race. Contract checks where only the native
// surface can run the code; pure decisions are unit-tested in
// android DomainAFixesTest.kt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(new URL(".", import.meta.url).pathname, "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const main = read("src/main.ts");
const lib = read("src-tauri/src/lib.rs");
const store = read("android/app/src/main/java/com/musedeck/app/Store.kt");
const android = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
let passed = 0;
const ok = (name) => { passed++; console.log(`ok ${passed} - ${name}`); };
const slice = (src, start, end) => {
  const a = src.indexOf(start);
  assert.ok(a >= 0, `missing ${start}`);
  const b = src.indexOf(end, a);
  assert.ok(b > a, `missing ${end} after ${start}`);
  return src.slice(a, b);
};

// 1a. Locking force-closes the modal (no OK/Cancel runs behind the
// lock screen) and showModal refuses to open while locked, so an
// async onOk finishing after lock cannot stack a fresh dialog.
assert.match(main, /forceCloseModal/);
const render = slice(main, "function render(", "// --------------------------------------------------------------- actions");
assert.match(render, /if \(snap\.locked\) \{[^}]*forceCloseModal\(\)/s,
  "render must force-close the modal while locked");
const showModal = slice(main, "function showModal(", "function escapeHtml(");
assert.match(showModal, /if \(appLocked\) return;/,
  "showModal must refuse while locked");
assert.match(showModal, /document\.onkeydown = \(event\) => \{\s*if \(appLocked\)/s,
  "modal Tab/Escape/Enter handler must be inert while locked");
ok("modal closed + refused + keyboard-guarded behind lock");

// 1b. Non-modal overlays outside #app (announcement, tour,
// language picker, find bar, toast, sheets) are inert while
// locked; their global key handlers check the lock too.
const syncInert = slice(main, "function syncOverlayInert()", "function overlayBlockingShortcuts()");
for (const id of ["modal-backdrop", "announcement", "tour",
  "language-picker", "find-bar", "toast", "account-sheet",
  "decision-inbox"]) {
  assert.ok(syncInert.includes(`"${id}"`),
    `syncOverlayInert must inert #${id} while locked`);
}
assert.match(slice(main, "function tourKeys(", "function tourResize()"),
  /if \(appLocked\) return;/);
assert.match(slice(main, "function announcementKeys(", "function showAnnouncementBoard()"),
  /if \(appLocked\) return;/);
ok("all shell overlays inert while locked, key handlers guarded");

// 1c. Toast (download filename / undo) suppressed while locked.
assert.match(slice(main, "function toast(", "function toastUndo("),
  /if \(appLocked\) return;/);
assert.match(slice(main, "function toastUndo(", "function syncOverlayInert()"),
  /if \(appLocked\) return;/);
ok("toast + undo suppressed while locked");

// 1d. Backend: every mutation / destructive / file / network
// command carries a locked gate. Allowlist is only what must run
// while locked (unlock/reset/cancel/layout/read snapshot).
{
  const allow = new Set([
    "get_snapshot", "unlock_app", "lock_now", "note_activity",
    "reset_app_data", "set_modal_open", "set_view_bounds",
    "cancel_new_side_chat", "cancel_session_import",
    "report_startup_error",
  ]);
  const lines = lib.split("\n");
  const ungated = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim().startsWith("#[tauri::command")) continue;
    let j = i + 1;
    while (!/\bfn\s+\w+/.test(lines[j])) j++;
    const name = lines[j].match(/\bfn\s+(\w+)/)[1];
    let depth = 0, begun = false, k = j;
    for (; k < lines.length; k++) {
      depth += (lines[k].match(/\{/g) || []).length -
        (lines[k].match(/\}/g) || []).length;
      if (lines[k].includes("{")) begun = true;
      if (begun && depth <= 0) break;
    }
    const body = lines.slice(j, k + 1).join("\n");
    const gated = /ensure_unlocked|check_unlocked|locked\.lock\(\)/.test(body);
    // check_update: only the manual path is gated (auto startup
    // check stays silent; its notification is lock-gated).
    if (!gated && !allow.has(name)) ungated.push(name);
    i = k;
  }
  assert.deepEqual(ungated, [],
    `commands without a locked gate: ${ungated.join(", ")}`);
}
ok("every non-allowlisted backend command is locked-gated");

// 1e. System notifications + backend toasts (download filename,
// room message body) never leave while locked.
assert.match(slice(lib, "fn notify_room(", "fn user_agent()"),
  /locked\.lock\(\)\.unwrap\(\)/);
assert.match(slice(lib, "fn toast(", "fn open_external_system("),
  /locked\.lock\(\)\.unwrap\(\)/);
ok("backend toast/notification suppressed while locked");

// 2. Android corrupt JSON: raw preserved once under a backup key
// before any overwrite, for accounts/profiles/folders/projects,
// and the user is warned.
for (const key of ["KEY_ACCOUNTS", "KEY_PROFILES", "KEY_FOLDERS",
  "KEY_PROJECTS"]) {
    assert.ok(store.includes(`preserveCorrupt(${key}`) ||
      store.includes(`guardCorruptBeforeOverwrite(${key})`),
      `${key} must preserve corrupt raw`);
}
assert.match(store, /_corrupt_backup/);
assert.match(store, /corruptDataKeys/);
assert.match(android, /corruptDataKeys/);
ok("android corrupt JSON preserved once + warned");

// 3. Sleep-all: busy accounts the user approved in the confirm
// are slept; accounts that turn busy later are skipped.
const runBulk = slice(main, "async function runBulkSleeping(", "async function bulkSetSleeping(");
assert.match(runBulk, /approvedBusyIds/);
assert.match(runBulk, /!approvedBusyIds\.has\(account\.id\)/);
assert.match(runBulk, /waitingExpired/);
const sleepAll = slice(main, "async function sleepAllAccounts()", "function renderAccountHub(");
assert.match(sleepAll, /runBulkSleeping\(fresh, true, "all", approvedBusyIds\)/);
ok("sleep-all sleeps approved busy, skips newly busy");

// 4. Android update: in-progress guard, unique staging file,
// partial cleanup on every error path (not only cancel/route).
const upd = slice(android, "private fun downloadInstallUpdate(",
  "private fun diagnosticsReport()");
assert.match(upd, /updateDownloadInProgress\.compareAndSet\(false, true\)/);
assert.match(upd, /updateStagingFileName\(/);
assert.match(upd, /finally \{\s*updateDownloadInProgress\.set\(false\)/s);
const catchBlock = upd.slice(upd.indexOf("} catch (e: Exception) {"));
assert.match(catchBlock, /stagingFile\?\.delete\(\)/,
  "every error path deletes its own staging file");
assert.doesNotMatch(catchBlock, /safeDownloadFileName\(latest\.apkName\)\s*\)\.delete\(\)/,
  "error cleanup must not delete by shared final name");
ok("android update guard + unique staging + cleanup all errors");

// 5. Android delete-active picks an awake account first (desktop
// parity), never waking a sleeping one by selection alone.
const del = slice(android, "private fun deleteAccount(",
  "private fun manageProfilesDialog()");
assert.match(del, /nextActiveAccountId\(accounts\)/);
ok("android delete-active prefers awake account");

console.log(`\n${passed} passed`);
