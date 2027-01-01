// Folder/project/saved-chat contract test. Static checks over
// the desktop shell + Rust + Android sources: commands exist and
// are registered, the muse.ai-only link rule is present on
// every entry path, undo/drag/menu/search wiring exists, and
// every organize string is bilingual.
// Run: node tests/organize.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const main = read("src/main.ts");
const i18n = read("src/i18n.ts");
const html = read("index.html");
const lib = read("src-tauri/src/lib.rs");
const organize = read("src-tauri/src/organize.rs");
const backup = read("src-tauri/src/backup.rs");
const kotlin = read(
  "android/app/src/main/java/com/musedeck/app/Organize.kt",
);
const androidMain = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// Every organize command exists in Rust and is registered.
for (const cmd of [
  "create_folder", "rename_folder", "delete_folder",
  "set_folder_collapsed", "move_folder", "move_account_to_folder",
  "create_project", "rename_project", "delete_project",
  "set_project_collapsed", "move_project", "add_saved_chat",
  "save_current_chat", "update_saved_chat", "delete_saved_chat",
  "move_saved_chat", "open_saved_chat", "restore_organize",
  "start_new_side_chat", "cancel_new_side_chat",
]) {
  assert.ok(lib.includes(`async fn ${cmd}`), `missing command ${cmd}`);
  assert.ok(
    lib.includes(`            ${cmd},`),
    `command ${cmd} not registered`,
  );
  assert.ok(
    main.includes(`"${cmd}"`),
    `shell never calls ${cmd}`,
  );
}
ok("organize commands exist, registered, and called");

// The link rule: https + muse.ai host only, on desktop Rust,
// shell pre-check, Android, backup validation, and open time.
assert.match(organize, /eq_ignore_ascii_case\("muse\.ai"\)/);
assert.match(main, /parsed\.hostname\.toLowerCase\(\) !== "muse\.ai"/);
assert.match(kotlin, /uri\.host\.equals\("muse\.ai"/);
assert.match(backup, /validate_strict\(&state\.folders, &state\.projects\)/);
assert.match(lib, /validate_muse_url\(&chat\.url\)/);
ok("muse.ai-only link rule on every entry path");

// Folder delete ungroups accounts (never deletes them); account
// delete clears chat references; undo restores captured state.
assert.match(lib, /account\.folder_id = None/);
assert.match(lib, /forget_account_references/);
assert.match(main, /toastUndo/);
assert.match(main, /captureOrganize/);
assert.match(androidMain, /showUndoBar/);
assert.match(androidMain, /captureOrganize/);
ok("delete semantics + undo on both platforms");

// Drag (desktop) + accessible menu paths (both platforms),
// aggregate radar, collapse persistence, search coverage.
assert.match(main, /wireDragSource/);
assert.match(main, /wireDropTarget/);
assert.match(main, /moveAccountMenu/);
assert.match(main, /folderAggregate/);
assert.match(main, /waiting-approval.*stuck.*working.*done/s);
assert.match(kotlin, /folderAggregateStatus/);
assert.match(androidMain, /moveAccountToFolderDialog/);
// Search matching lives in the pure project-meta module now
// (title/link/account/tags/status), wired from the shell.
const projectMeta = read("src/project-meta.ts");
assert.match(projectMeta, /chat\.title\.toLowerCase\(\)\.includes\(q\)/);
assert.match(main, /chatMatchesFilter\(/);
assert.match(kotlin, /chat\.title\.lowercase\(\)\.contains\(q\)/);
ok("drag + menu move, aggregate badge, search coverage");

// Open saved chat wakes the linked account and navigates its
// own webview; Android waits out a blocked route (fail-closed).
assert.match(lib, /switch_account\(app\.clone\(\), account_id\.clone\(\)\)/);
assert.match(lib, /webview\s*\n?\s*\.navigate\(parsed\)/);
assert.match(androidMain, /pendingChatUrl/);
assert.match(androidMain, /switchAccount\(account\.id\)/);
ok("open-in-linked-account, fail-closed");

// Shell controls + bilingual strings. Folders stay in the
// Accounts column; projects are their own wider sidebar, so
// the column's "+ Project" shortcut is removed at startup and
// no project rows render in the account list.
for (const id of ["add-folder", "toast-undo"]) {
  assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
}
assert.match(main, /getElementById\("add-project"\)\?\.remove\(\)/);
assert.ok(!main.includes('kind: "projects-head"'), "project rows back in account list");
for (const id of ["rail-projects", "panel-projects", "tracking-banner", "projects-search"]) {
  assert.ok(main.includes(id), `missing projects page piece ${id}`);
}
assert.match(main, /isFullPagePanel/);
assert.match(main, /newSideChatModal/);
assert.match(main, /handleNewChatEvent/);
// Capture rule lives in organize.rs (shape-based, baseline,
// settle + sign-in re-settle in the poll), never a pasted-link
// bypass: real captures obey the same muse.ai-only rule.
assert.match(organize, /pub fn capture_candidate/);
assert.match(organize, /NON_CHAT_FIRST_SEGMENTS/);
assert.match(lib, /poll_new_side_chat/);
assert.match(lib, /NEW_CHAT_SETTLE/);
assert.match(lib, /"new-side-chat"/);
assert.match(main, /return panel === "room" \|\| panel === "downloads";/, "projects must not hide the chat");
assert.match(main, /\$\("sidebar"\)\.appendChild\(page\)/, "projects panel lives in sidebar");
ok("projects sidebar + new-side-chat tracking wiring");

// Android parity: Projects is its own bottom-nav tab/full
// screen (folders stay in Accounts, no project rows there),
// and new side chats are tracked the same way (capture rule
// in Organize.kt, settle + sign-in re-settle + banner/cancel/
// timeout in MainActivity, paste link as the backup path).
assert.match(androidMain, /DeckTab\.PROJECTS/);
assert.match(androidMain, /buildProjectsPage/);
assert.match(androidMain, /buildAccountRows\(/);
assert.match(androidMain, /buildProjectRows\(/);
assert.ok(
  !androidMain.includes("ProjectsHeadRow"),
  "project section back in Android account list",
);
assert.match(kotlin, /fun captureCandidate/);
assert.match(kotlin, /NON_CHAT_FIRST_SEGMENTS/);
assert.match(kotlin, /NEW_CHAT_TRACKING_MS = 10L \* 60L \* 1000L/);
assert.match(androidMain, /newSideChatDialog/);
assert.match(androidMain, /pollNewSideChat/);
assert.match(androidMain, /cancelNewSideChatTracking/);
assert.match(androidMain, /buildTrackingBanner/);
assert.match(androidMain, /sideChatDialog\(project, null\)/);
ok("android projects tab + new-side-chat tracking wiring");

// Regression (field bug): "+ New side chat" navigated home
// (https://muse.ai/), which redirects to the main chat. Both
// platforms must open /thread/new in the chosen account —
// desktop keeping the loopback smoke equivalent — with a
// baseline of thread/new + home + last_url, and the capture
// rule must accept /thread/<id> while rejecting /thread/new
// and the baselined main chat by shape/baseline.
assert.match(lib, /const NEW_SIDE_CHAT_URL: &str = "https:\/\/muse\.ai\/thread\/new"/);
assert.match(lib, /fn new_side_chat_url_for/);
assert.match(lib, /url\.set_path\("\/thread\/new"\)/);
const startDesktop = lib.slice(
  lib.indexOf("async fn start_new_side_chat"),
  lib.indexOf("async fn cancel_new_side_chat"),
);
assert.match(startDesktop, /new_side_chat_url\(\),\s*\n?\s*home_url\(\),\s*\n?\s*HOME_URL\.to_string\(\)/);
assert.match(startDesktop, /baseline\.push\(last_url\)/);
assert.match(startDesktop, /webview\.navigate\(new_chat_page\)/);
assert.ok(
  !startDesktop.includes("navigate(home"),
  "desktop new side chat navigates home/main chat again",
);
assert.match(kotlin, /const val NEW_SIDE_CHAT_URL = "https:\/\/muse\.ai\/thread\/new"/);
const startAndroid = androidMain.slice(
  androidMain.indexOf("private fun startNewSideChatTracking"),
  androidMain.indexOf("private fun saveCurrentChatDialog"),
);
assert.match(startAndroid, /NEW_SIDE_CHAT_URL, HOME_URL/);
assert.match(startAndroid, /val lastUrl = webViews\[account\.id\]\?\.url/);
assert.match(startAndroid, /lastUrl\?\.let \{ baseline\.add\(it\) \}/);
assert.ok(
  (startAndroid.match(/loadUrl\(NEW_SIDE_CHAT_URL\)/g) || []).length >= 2,
  "android must load thread/new at start and after a blocked route",
);
assert.ok(
  !startAndroid.includes("loadUrl(HOME_URL)"),
  "android new side chat loads home/main chat again",
);
// Capture shape twins: thread/new (+main) rejected even
// though it has two segments; thread/<id> accepted (unit
// tests in organize.rs + OrganizeTest.kt prove the values).
for (const src of [organize, kotlin]) {
  assert.match(src, /"new" \| "new-chat" \| "main"|"new", "new-chat", "main"/);
  assert.match(src, /"chat" \| "c" \| "thread"|"chat", "c", "thread"/);
}
// Settle/sign-in stay, and desktop settle also waits out a
// fail-closed route (like Android's pending load), so a
// main-chat redirect right after unblocking joins the
// baseline instead of capturing; the deadline still runs.
assert.match(lib, /looks_like_sign_in_url\(&url\)/);
assert.ok(
  (lib.match(/settle_until = std::time::Instant::now\(\) \+ NEW_CHAT_SETTLE/g) || []).length >= 2,
  "desktop settle must re-arm after sign-in and while route-blocked",
);
assert.match(startAndroid, /newChatLoadPending/);
// Auto-track files the typed title, or the dated default.
assert.match(main, /typed \|\| t\("newSideChatDefaultTitle"/);
assert.match(lib, /title: tracking\.title\.clone\(\)/);
assert.match(androidMain, /val title = typed \?: s\(/);
assert.match(startAndroid, /tracking\.title, found/);
ok("new side chat opens thread/new, never home/main chat");
for (const key of [
  "addFolder", "addProject", "deleteFolderBody",
  "deleteProjectBody", "moveToFolder", "saveCurrentChat",
  "sideChatMissingBody", "undo", "folderEmpty",
  "projectEmpty", "projectsEmpty", "projectsPageTitle",
  "projectsSubtitle", "newSideChat", "newSideChatBody",
  "trackingBanner", "trackingCancel", "trackingCaptured",
  "trackingTimeout", "trackingCancelled", "pasteLink",
]) {
  const line = i18n.split("\n").find((l) => l.includes(`${key}:`));
  assert.ok(line, `missing i18n ${key}`);
  assert.ok(
    line.includes("en:") && line.includes("id:"),
    `i18n ${key} not bilingual`,
  );
}
ok("controls present, organize strings bilingual");

console.log(`\nALL ${passed} CHECKS PASSED`);
