import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const ts = readFileSync(new URL("../src/roomchat.ts", import.meta.url), "utf8");
// Dropdown must size to content, not inherit max-width:100% of the
// narrow ⋯ summary (Dre screenshot 2026-12-25: panel ~40px, text spilled).
const rule = css.match(/\.room-head-menu \.room-export-bar \{([^}]*)\}/)?.[1] ?? "";
assert.match(rule, /width:\s*max-content/, "menu width max-content");
assert.match(rule, /max-width:\s*min\(/, "menu capped to viewport");
assert.match(rule, /min-width:/, "menu min width");
const btn = css.match(/\.room-head-menu \.room-export-bar \.mini-btn \{([^}]*)\}/)?.[1] ?? "";
assert.match(btn, /text-align:\s*left/, "menu items left aligned");
assert.match(btn, /white-space:\s*normal/, "long labels wrap inside panel");
// Adversarial: outside click + Escape close the menu.
assert.match(ts, /room-head-menu[\s\S]{0,2000}Escape/, "Escape closes menu");
assert.match(ts, /document\.addEventListener\("click"[\s\S]{0,400}menu\.removeAttribute\("open"\)/, "outside click closes");
console.log("room-head-menu ok");
