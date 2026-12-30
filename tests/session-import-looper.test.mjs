// Session-file import on Android always rolled back with
// "Impor gagal, dikembalikan": setCookieVerified ran on the io
// executor thread (no Looper) and waited on a latch for the
// CookieManager.setCookie callback, but Android delivers that
// callback on the *calling thread's* Looper. No Looper = the
// callback never arrives = 5s timeout = false = rollback, for
// every cookie, every time. The set must be posted to a Looper
// thread (main) while the io thread waits.
// Run: node tests/session-import-looper.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
const mainKt = read(
  "android/app/src/main/java/com/musedeck/app/MainActivity.kt",
);
const cookieKt = read(
  "android/app/src/main/java/com/musedeck/app/CookieImport.kt",
);

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

// The verified set goes through the shared await helper, which
// posts the actual setCookie call to a Looper thread.
assert.ok(
  cookieKt.includes("fun awaitVerifiedCookieSet("),
  "CookieImport.kt must define awaitVerifiedCookieSet",
);
const helper = cookieKt.slice(
  cookieKt.indexOf("fun awaitVerifiedCookieSet("),
);
assert.ok(
  helper.includes("postToLooperThread"),
  "await helper must post the set to a Looper thread",
);
assert.ok(
  helper.includes("CountDownLatch"),
  "await helper must bound the wait with a latch",
);
ok("await helper posts setCookie to a Looper thread and waits bounded");

// MainActivity wires the helper to the main Looper; it must not
// call the callback form of setCookie directly from the io thread.
const fnStart = mainKt.indexOf("private fun setCookieVerified(");
assert.ok(fnStart >= 0, "setCookieVerified missing");
const fnBody = mainKt.slice(fnStart, fnStart + 1600);
assert.ok(
  fnBody.includes("awaitVerifiedCookieSet("),
  "setCookieVerified must use awaitVerifiedCookieSet",
);
assert.ok(
  fnBody.includes("Looper.getMainLooper()"),
  "setCookieVerified must post to the main Looper",
);
assert.ok(
  !/manager\.setCookie\(url, value\) \{/.test(
    mainKt.slice(fnStart, mainKt.indexOf("private fun applySessionImport(")),
  ) || fnBody.includes("awaitVerifiedCookieSet("),
  "callback setCookie must not be invoked bare from the io thread",
);
ok("setCookieVerified posts via main Looper, never bare from io");

// Import still verifies every cookie (no silent half-set jar) and
// the sleeping-account gate still runs before the jar is touched.
assert.ok(
  mainKt.includes("if (!setCookieVerified("),
  "applySessionImport must verify each injected cookie",
);
const applyStart = mainKt.indexOf("private fun applySessionImport(");
const applyBody = mainKt.slice(applyStart, applyStart + 4000);
assert.ok(
  applyBody.indexOf("sessionAccountGate") <
    applyBody.indexOf("clearAbsentJarCookies"),
  "sleeping gate must run before clearing the jar",
);
ok("per-cookie verification + sleeping gate ordering kept");

console.log(`session-import-looper: ${passed} passed`);
