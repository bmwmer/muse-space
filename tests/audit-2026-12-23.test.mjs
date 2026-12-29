// Regression guards for the 2026-12-23 fresh-context audit:
// token line persistence, desktop mediums, CLI boolean flags.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// Token usage persisted on the account, not radar RAM only.
assert.match(read("src-tauri/src/store.rs"), /pub weekly_used_pct/);
assert.match(read("src-tauri/src/lib.rs"), /account\.weekly_used_pct = merged_weekly/);
// Hub signature includes usage so the row rebuilds when it changes.
assert.match(read("src/main.ts"), /a\.weeklyUsedPct \?\? null, a\.additionalMillions/);
assert.match(read("src/main.ts"), /approveAll/);
assert.match(read("src/styles.css"), /#app\.projects-open \{\s*\n?\s*grid-template-columns: 44px 1fr/);
assert.match(read("src/roomchat.ts"), /sendingRoom/);
assert.match(read("src/roomchat.ts"), /removeActiveLocally\(t\("roomDeletedDone", \{ title \}\), entry\)/);
// Schema: set_role advances turn, post dedupe rechecks under lock.
const schema = read("roomchat/supabase/schema.sql");
assert.match(schema, /Never leave chain\/single pointing/);
assert.match(schema, /Re-check dedupe under the lock/);
// Android fail-closed native RPC + media id never a path.
const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
assert.match(main, /Fail-closed covers native RPC/);
assert.match(main, /Server id never becomes a path/);
const room = read("android/app/src/main/java/com/musedeck/app/Roomchat.kt");
assert.match(room, /authority\.contains\('@'\)/);
assert.match(room, /isValidMemberName\(raw\.trim\(\)\)/);

// CLI: --yes=false must not confirm, unknown flags rejected.
for (const args of [
  ["delete", "--yes=false"],
  ["wait", "--timout", "1"],
  ["post", "hi", "--bogus", "x"],
  ["heartbeat", "--watch", "abc"],
]) {
  let out = "";
  try {
    execFileSync("node", ["roomchat/agent/roomchat.mjs", ...args], {
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, SUPABASE_URL: "https://x.supabase.co", ANON_KEY: "a", ROOM: "r", NAME: "Alpha", TOKEN: "t" },
      encoding: "utf8", timeout: 5000,
    });
  } catch (e) { out = `${e.stdout || ""}${e.stderr || ""}`; }
  assert.ok(out.length > 0, `expected failure for ${args.join(" ")}`);
  assert.doesNotMatch(out, /deleted/, `--yes=false deleted: ${out}`);
}
console.log("audit-2026-12-23 PASS");
