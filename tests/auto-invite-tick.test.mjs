import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const room = readFileSync(new URL("../src/roomchat.ts", import.meta.url), "utf8");
const i18n = readFileSync(new URL("../src/i18n.ts", import.meta.url), "utf8");
const android = readFileSync(new URL(
  "../android/app/src/main/java/com/musedeck/app/MainActivity.kt",
  import.meta.url), "utf8");
// Tick in an existing room must auto-send, not just seat+copy.
assert.doesNotMatch(room, /seatAccount\(entry, accountId, true\)/);
assert.match(room, /roomAutoInviteSend/);
assert.match(room, /if \(autoSend\) await autoSendSetup\(entry, accountId\)/);
assert.match(room, /runAutoInvite\(window, \[\{ accountId,/);
// Copy is fallback only; sent state is shown honestly.
assert.match(room, /roomAutoInviteSentOne/);
assert.match(room, /roomAutoInviteCopyFallback/);
assert.doesNotMatch(i18n, /Tick an account, copy its setup text/);
assert.match(i18n, /Auto-send/);
// Android: tick checklist in existing room panel auto-invites.
assert.match(android, /Siapa yang ikut room ini\?/);
assert.match(android, /Auto-kirim ke akun tercentang/);
assert.match(android, /joinSelectedIds/);
assert.doesNotMatch(android, /autoInviteAccounts\(\s*room, listOf\(account\)/);
assert.match(android, /injectInviteIntoAccount\(/);
console.log("auto-invite-tick ok");
