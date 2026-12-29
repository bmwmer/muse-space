// Room page breathing room (Dre screenshot 2026-12-24): the chat
// card was capped at 78vh with export + scenario rows eating the
// message area, so the room felt cramped top-to-bottom even with
// the side panel hidden. Also the connection pill said "Supabase
// connected" — gaptek-hostile jargon; it now says room server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "src/styles.css"), "utf8");
const i18n = readFileSync(join(root, "src/i18n.ts"), "utf8");
const src = readFileSync(join(root, "src/roomchat.ts"), "utf8");
const html = readFileSync(join(root, "index.html"), "utf8");

// Pill + connected toast: room server, never the vendor name.
for (const key of ["roomConnPillOk", "roomConnPillSaved",
  "roomConnPillOff", "roomConnected"]) {
  const line = i18n.split("\n").find((l) => l.includes(`${key}:`));
  assert.ok(line, `${key} exists`);
  assert.ok(!/supabase/i.test(line), `${key} must not say Supabase`);
  assert.ok(/room server|server room/i.test(line),
    `${key} says room server`);
}

// Chat card uses the viewport height, not a 78vh cap.
assert.ok(!/\.room-chat-card \{[^}]*78vh/.test(css),
  "chat card no longer capped at 78vh");
assert.ok(/\.room-chat-card \{[^}]*height: calc\(100dvh - \d+px\)/.test(css),
  "chat card height follows viewport");
assert.ok(/\.room-page\.room-side-hidden \.room-chat-card \{[^}]*height: 100%/.test(css),
  "hidden panel still full height");

// Export/import live in the chat head, not their own row above
// the messages.
assert.ok(src.includes('querySelector(".room-chat-head")'),
  "export bar mounted into chat head");
assert.ok(!src.includes('insertBefore(exportBar, $("room-messages"))'),
  "export bar no longer a separate row");
assert.ok(html.includes("room-chat-head-main"),
  "chat head has a title block beside the export buttons");

// Short labels: export still says room, scenario label is terse.
for (const key of ["roomExportJson", "roomExportMd", "roomImportChat"]) {
  const line = i18n.split("\n").find((l) => l.includes(`${key}:`));
  assert.ok(line && /room/i.test(line), `${key} says room`);
  assert.ok(line.length < 110, `${key} label is short`);
}
const scen = i18n.split("\n").find((l) => l.includes("roomScenarios:"));
assert.ok(scen && scen.length < 120, "scenario label is terse");

// Bubbles wider so long agent replies take fewer lines.
assert.ok(/\.room-msg \{[^}]*max-width: min\(8[0-9]%, [7-9]\d\dpx\)/.test(css),
  "message bubbles widened");

// Composer starts one line tall.
assert.ok(/id="room-input" rows="1"/.test(html),
  "composer textarea starts at one row");

console.log("roomchat-roomy-layout: all assertions passed");
