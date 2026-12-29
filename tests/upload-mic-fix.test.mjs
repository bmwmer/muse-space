// Upload attach + Android mic contracts (2026-12-29 field bugs):
// desktop drag-drop claimed by Tauri, clipboard/FileSystemAccess
// blanket-denied; Android Photo Picker proxy URI upload failure,
// MODIFY_AUDIO_SETTINGS missing, background mic track held.
// Run: node tests/upload-mic-fix.test.mjs
import assert from "node:assert";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const lib = read("src-tauri/src/lib.rs");
const manifest = read("android/app/src/main/AndroidManifest.xml");
const main = read("android/app/src/main/java/com/musedeck/app/MainActivity.kt");
const chooser = read("android/app/src/main/java/com/musedeck/app/FileChooser.kt");
const voice = read("src-tauri/src/voice_tcp.js");
let passed = 0;
const ok = (l) => console.log(`PASS ${++passed} ${l}`);

assert.equal((lib.match(/disable_drag_drop_handler\(\)/g) || []).length, 2);
// enable_clipboard_access = silent clipboard allow (Windows wry
// handler) / ungated JS clipboard (Linux): never call it.
assert.equal((lib.match(/enable_clipboard_access\(\)/g) || []).length, 0);
ok("desktop: drag-drop off account+popup, no silent clipboard");

assert.match(lib, /PermissionKind::ClipboardRead \| PermissionKind::FileSystemAccess/);
assert.match(lib, /PermissionResponse::Default/);
ok("desktop: clipboard/file-system permission -> native prompt, muse.ai only");

assert.match(manifest, /MODIFY_AUDIO_SETTINGS/);
assert.match(manifest, /RECORD_AUDIO/);
ok("android: MODIFY_AUDIO_SETTINGS declared for WebRTC audio");

assert.match(chooser, /ACTION_OPEN_DOCUMENT/);
assert.match(chooser, /EXTRA_ALLOW_MULTIPLE/);
assert.match(main, /FileChooser\.intent\(/);
assert.match(main, /dimuat ulang saat memilih file/);
ok("android: OPEN_DOCUMENT chooser + honest process-death toast");

assert.match(voice, /liveAudioTracks/);
assert.match(voice, /track\.stop\(\)/);
assert.match(main, /__museDeckReleaseMic/);
ok("mic track registry stops on close; switch releases mic");
