// Sweep 2026-12-30 regressions: DM intent never posts public,
// token never over plain http, OpenVPN named plainly.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const root = join(new URL(".", import.meta.url).pathname, "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const cli = read("roomchat/agent/roomchat.mjs");
assert.match(cli, /post --to <member> is DM intent/);
assert.match(cli, /const dmTo = \(flags\.to \|\| flags\.dm/);
assert.match(cli, /send-file cannot DM yet; refusing to post/);
assert.match(cli, /plain http would send your member token/);
assert.match(read("src-tauri/src/wgconf.rs"), /That is an OpenVPN config/);
assert.match(read("android/app/src/main/java/com/musedeck/app/WgConf.kt"),
  /Itu config OpenVPN/);
console.log("PASS qa-sweep-2026-12-30");
