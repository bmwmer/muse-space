// Desktop sweep C (2026-12-30): audit critical/high regressions.
// Rust behaviour is covered by cargo unit tests in each module;
// this contract test pins the cross-file wiring cargo cannot see
// (UI delete button, camera release call, script twins untouched).
// Run: node tests/qa-sweep-desk-2026-12-30.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let passed = 0;
const ok = (l) => console.log(`PASS ${++passed} ${l}`);

const update = read("src-tauri/src/update.rs");
const lib = read("src-tauri/src/lib.rs");
const store = read("src-tauri/src/store.rs");
const wgconf = read("src-tauri/src/wgconf.rs");
const route = read("src-tauri/src/route.rs");
const extlink = read("src-tauri/src/extlink.rs");
const ssh = read("src-tauri/src/sshroute.rs");
const isolation = read("src-tauri/src/isolation.rs");
const main = read("src/main.ts");
const index = read("index.html");
const i18n = read("src/i18n.ts");

// macOS updater: a failed swap must restore the .old copy, never
// open a missing app.
assert.match(update, /macos_update_script/);
assert.match(update, /mv \\"\$DEST\/\$NAME\.old\\" \\"\$DEST\/\$NAME\\"/);
ok("macos updater rollback restores old app");

// Profile repair: nil/variant UUIDs canonicalized, repair persisted.
assert.match(lib, /is_nil\(\)/);
assert.match(lib, /sanitize_loaded_state\(&mut store\.state\)[\s\S]{0,400}save_state/);
ok("profile repair canonical + persisted at startup");

// Valid WG key containing 'your' is not a placeholder; ListenPort
// is parsed and forwarded to wireproxy.
assert.match(wgconf, /listen_port/);
assert.match(wgconf, /ListenPort = /);
assert.ok(
  wgconf.indexOf("is_valid_key(private_key)") <
    wgconf.indexOf("placeholder, not a real key") ||
    /!is_valid_key\(private_key\)[\s\S]{0,300}placeholder/.test(wgconf),
  "valid-key check gates placeholder verdict",
);
ok("wg key placeholder + ListenPort forwarded");

// IP proof: cross-family answers prove nothing.
assert.match(route, /same.*family|family.*same/i);
ok("ip proof requires same address family");

// Proxy password: host-bound envelope + a delete path in the UI.
assert.match(store, /manual_password_for|ManualPasswordBinding/);
assert.match(index, /id="manual-pass-delete"/);
assert.match(main, /manual-pass-delete/);
assert.match(main, /manualPasswordSaved/);
assert.match(i18n, /manualPasswordDelete/);
ok("proxy password host-bound + deletable in UI");

// Camera: desktop isolation tracks video tracks and switch
// releases them alongside the mic (voice twin untouched).
assert.match(isolation, /__museDeckReleaseCamera/);
assert.match(isolation, /getVideoTracks/);
assert.match(lib, /__museDeckReleaseCamera/);
ok("camera released on account switch");

// SSH: password only answers a single echo-off password prompt,
// once — never every prompt/round.
assert.match(ssh, /keyboard_interactive_answers|password_prompt_answers/);
assert.doesNotMatch(ssh, /vec!\[password\.clone\(\); prompts\.len\(\)\]/);
ok("ssh password not sprayed at all prompts");

// save_state rollback + vault plaintext migration + paired
// backup import.
assert.match(store, /last_persisted_state/);
assert.match(store, /migrate_plaintext/);
assert.match(store, /replace_state_and_vault/);
assert.match(lib, /replace_state_and_vault/);
ok("save rollback, vault migration, paired backup import");

// Extlink: CGNAT (100.64.0.0/10, incl. Tailscale) never leaves.
assert.match(extlink, /100.*64|is_cgnat|shared.*address/i);
ok("extlink refuses CGNAT targets");

// Behavioural: run the shipped camera lane against fakes —
// a live video track stops on release, and a request pending
// at release time is denied + stopped when it resolves.
{
  const { default: vm } = await import("node:vm");
  const start = isolation.indexOf("  // --- Camera release");
  const end = isolation.indexOf("  // --- Voice call");
  assert.ok(start >= 0 && end > start, "camera lane present");
  const block = isolation
    .slice(start, end)
    .replaceAll("{{", "{")
    .replaceAll("}}", "}");
  const makeTrack = () => ({
    kind: "video",
    stopped: false,
    stop() { this.stopped = true; },
    addEventListener() {},
  });
  let resolvePending;
  const liveTrack = makeTrack();
  const pendingTrack = makeTrack();
  let call = 0;
  const mediaDevices = {
    getUserMedia() {
      call++;
      if (call === 1) {
        return Promise.resolve({ getVideoTracks: () => [liveTrack] });
      }
      return new Promise((resolve) => {
        resolvePending = () =>
          resolve({ getVideoTracks: () => [pendingTrack] });
      });
    },
  };
  const sandbox = {
    console,
    Set,
    Array,
    Promise,
    Error,
    navigator: { mediaDevices },
    window: {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  const stream = await sandbox.navigator.mediaDevices.getUserMedia({ video: true });
  assert.ok(stream);
  const pending = sandbox.navigator.mediaDevices.getUserMedia({ video: true });
  sandbox.__museDeckReleaseCamera();
  assert.equal(liveTrack.stopped, true, "live camera track stopped on release");
  resolvePending();
  await assert.rejects(pending, /Permission denied/);
  assert.equal(pendingTrack.stopped, true, "pending camera track stopped");
  ok("camera lane behaviour: live + pending tracks released");
}

console.log(`\n${passed} passed`);
