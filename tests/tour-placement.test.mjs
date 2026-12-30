// Tour overlay must not cover the target it points at.
// Regression: the old placement (right/left/below/above, else
// bottom-centre) covered the target whenever no whole side fit —
// large targets and narrow windows — and the card/spotlight
// animated across the target between steps. Placement is pure
// geometry in src/tour-placement.ts; this test proves zero
// overlap whenever a non-covering placement exists, for the real
// tour target shapes at real window sizes and against a
// brute-force grid on seeded random geometry.
// Run: node tests/tour-placement.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  placeTourCardRect,
  spotlightRect,
  tourRect,
  visibleIntersection,
} from "../src/tour-placement.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

let passed = 0;
const ok = (label) => console.log(`PASS ${++passed} ${label}`);

function bruteBestOverlap(vw, vh, cw, ch, t) {
  let best = Infinity;
  for (let x = 16; x <= vw - cw - 16; x += 4) {
    for (let y = 16; y <= vh - ch - 16; y += 4) {
      const ow = Math.min(x + cw, t.right) - Math.max(x, t.left);
      const oh = Math.min(y + ch, t.bottom) - Math.max(y, t.top);
      best = Math.min(best, ow > 0 && oh > 0 ? ow * oh : 0);
    }
  }
  return best;
}

function check(vw, vh, cardH, target, label) {
  // Compact card in narrow/short windows (styles.css media query):
  // width min(300, vw-32), height capped 220 with internal scroll.
  const compact = vw <= 760 || vh <= 600;
  const cardW = compact ? Math.min(300, vw - 32) : Math.min(360, vw - 32);
  if (compact) cardH = Math.min(cardH, 220);
  const visible = visibleIntersection(target, vw, vh);
  assert.ok(visible, `${label}: target should be visible`);
  const p = placeTourCardRect({
    viewportWidth: vw, viewportHeight: vh,
    cardWidth: cardW, cardHeight: cardH, target: visible,
  });
  assert.ok(p.x >= 16 && p.x + cardW <= vw - 16, `${label}: card off-screen x=${p.x}`);
  assert.ok(p.y >= 16 && p.y + cardH <= vh - 16, `${label}: card off-screen y=${p.y}`);
  const brute = bruteBestOverlap(vw, vh, cardW, cardH, visible);
  if (brute === 0) {
    assert.equal(p.overlap, 0, `${label}: card covers target by ${p.overlap}px² at ${p.x},${p.y}`);
  } else {
    assert.ok(p.overlap <= brute, `${label}: overlap ${p.overlap} worse than brute ${brute}`);
  }
  return p;
}

// Real tour target shapes (shell grid: 44px rail + 200px column,
// Projects 340px, Room side column ~360px) at window sizes from
// the 1280x800 default down to the 380x520 minimum.
const shapes = [
  ["rail", (vw, vh) => tourRect(0, 0, 44, vh)],
  ["accounts column", (vw, vh) => tourRect(44, 36, 200, vh - 58)],
  ["no-vpn row", () => tourRect(52, 70, 184, 44)],
  ["decision bell", (vw, vh) => tourRect(6, vh - 90, 32, 32)],
  ["usage line", () => tourRect(52, 300, 184, 28)],
  ["projects column head", () => tourRect(44, 36, 340, 120)],
  ["room setup details (tall)", (vw, vh) => tourRect(56, 90, 360, vh - 160)],
  ["room create card", () => tourRect(56, 420, 360, 180)],
  ["room attach bar (wide, bottom)", (vw, vh) => tourRect(428, vh - 110, vw - 460, 64)],
  ["privacy/app details", (vw, vh) => tourRect(52, 120, 184, vh - 220)],
  ["tray toggle", (vw, vh) => tourRect(52, vh - 180, 184, 40)],
  ["centred large card", (vw, vh) => tourRect(vw / 2 - 220, vh / 2 - 200, 440, 400)],
];
for (const [vw, vh] of [[1280, 800], [1024, 720], [900, 650], [760, 600], [560, 640], [420, 700], [380, 520]]) {
  for (const cardH of [220, 340, 460]) {
    if (cardH > vh - 32) continue;
    for (const [name, make] of shapes) {
      const target = make(vw, vh);
      if (target.right > vw || target.bottom > vh || target.width <= 0) continue;
      check(vw, vh, cardH, target, `${name} @${vw}x${vh} cardH=${cardH}`);
    }
  }
}
ok("every tour target shape x window size: card on-screen, zero overlap whenever possible");

// Seeded random geometry vs brute-force grid: never miss a
// zero-overlap placement, never worse than the grid optimum.
{
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let i = 0; i < 600; i++) {
    const vw = 380 + Math.floor(rnd() * 1100);
    const vh = 520 + Math.floor(rnd() * 600);
    const cardH = Math.min(vh - 32, 180 + Math.floor(rnd() * 420));
    const tw = 30 + rnd() * (vw - 30);
    const th = 24 + rnd() * (vh - 24);
    const target = tourRect(rnd() * (vw - tw), rnd() * (vh - th), tw, th);
    check(vw, vh, cardH, target, `random#${i} @${vw}x${vh}`);
  }
}
ok("600 seeded random geometries: placement matches brute-force optimum");

// Spotlight = visible part of the target + pad, clamped on-screen;
// fully off-screen targets get no spotlight (centred card instead).
{
  assert.equal(visibleIntersection(tourRect(52, 900, 184, 40), 1280, 800), null);
  assert.equal(spotlightRect(tourRect(52, 900, 184, 40), 1280, 800), null);
  const tall = spotlightRect(tourRect(44, -200, 200, 1400), 1280, 800);
  assert.deepEqual([tall.left, tall.top, tall.right, tall.bottom], [38, 4, 250, 796]);
  const small = spotlightRect(tourRect(52, 70, 184, 44), 1280, 800);
  assert.deepEqual([small.left, small.top, small.width, small.height], [46, 64, 196, 56]);
  const centred = placeTourCardRect({
    viewportWidth: 1280, viewportHeight: 800, cardWidth: 360, cardHeight: 300, target: null,
  });
  assert.deepEqual([centred.x, centred.y, centred.overlap], [460, 250, 0]);
}
ok("spotlight clamps to visible target; off-screen target centres the card");

// Narrow minimum window (380x520): the accounts/session steps now
// point at small elements (panel head, account menu button,
// add-account fallback) and the compact 300x220 card must place
// with zero overlap against the padded spotlight of each.
{
  const vw = 380, vh = 520, cardW = 300, cardH = 220;
  const targets = [
    ["panel head", tourRect(52, 44, 184, 36)],
    ["account menu button", tourRect(204, 196, 28, 28)],
    ["add-account fallback", tourRect(52, 424, 184, 38)],
    ["rail", tourRect(0, 0, 44, vh)],
    ["no-vpn row", tourRect(52, 88, 184, 52)],
    ["decision bell", tourRect(6, vh - 90, 32, 32)],
  ];
  for (const [name, target] of targets) {
    const spot = spotlightRect(target, vw, vh);
    assert.ok(spot, `${name}: spotlight exists`);
    const p = placeTourCardRect({
      viewportWidth: vw, viewportHeight: vh,
      cardWidth: cardW, cardHeight: cardH, target: spot,
    });
    assert.equal(p.overlap, 0, `${name} @380x520: card covers spotlight by ${p.overlap}px²`);
    assert.ok(p.x >= 16 && p.x + cardW <= vw - 16 && p.y >= 16 && p.y + cardH <= vh - 16,
      `${name}: card on-screen`);
  }
}
ok("380x520: compact card zero-overlaps padded spotlight of accounts/session targets");

// Ancestor clipping: a target cut by its scroll container only
// spotlights/scores its visible part; fully clipped = no target.
{
  const target = tourRect(52, 300, 184, 200);
  const container = tourRect(44, 36, 200, 364); // fold at y=400
  const visible = visibleIntersection(target, 1280, 800, [container]);
  assert.deepEqual([visible.left, visible.top, visible.bottom], [52, 300, 400]);
  const spot = spotlightRect(target, 1280, 800, 6, [container]);
  assert.equal(spot.bottom, 406);
  assert.equal(visibleIntersection(tourRect(52, 500, 184, 40), 1280, 800, [container]), null);
  // One-axis clip (overflow-y only): horizontal stays unbounded.
  const yOnly = tourRect(-1e9, 36, 2e9, 364);
  const v2 = visibleIntersection(tourRect(52, 300, 184, 200), 1280, 800, [yOnly]);
  assert.deepEqual([v2.left, v2.right, v2.bottom], [52, 236, 400]);
}
ok("ancestor clips bound the visible target and spotlight");

// Wiring: container scroll (not centre-in-window), no animated
// slide across the target, anchor loop re-glues after layout moves.
{
  const main = read("src/main.ts");
  const css = read("src/styles.css");
  assert.ok(main.includes("scrollTourTargetIntoView"), "container scroll helper");
  assert.ok(!main.includes('scrollIntoView({ block: "center"'), "no centre scroll under the card");
  assert.ok(main.includes("visibleIntersection("), "spotlight only on visible target");
  assert.ok(main.includes("tourAncestorClips"), "ancestor clipping collected");
  assert.ok(main.includes("target: spot ?? chosen.visible"), "card scored against padded spotlight");
  assert.ok(main.includes("tourAnchorSignature"), "anchor signature from chosen target");
  assert.ok(main.includes("chosen.selector"), "anchor signature names the chosen selector");
  assert.ok(css.includes("width: min(300px, calc(100vw - 32px))"), "compact card width at narrow");
  assert.ok(css.includes("max-height: min(220px"), "compact card height cap at narrow");
  assert.ok(main.includes("tourAnchorLoop"), "anchor loop keeps spotlight glued");
  assert.ok(main.includes("positionTour(step, true)"), "step render scrolls + positions");
  const spotlightCss = css.match(/#tour-spotlight \{([\s\S]*?)\}/)?.[1] ?? "";
  const cardCss = css.match(/#tour-card \{([\s\S]*?)\}/)?.[1] ?? "";
  assert.ok(!/transition\s*:/.test(spotlightCss), "spotlight must not animate across target");
  assert.ok(!/transition\s*:/.test(cardCss), "card must not animate across target");
}
ok("wiring: container scroll, instant placement, anchor loop, no slide-over");

console.log(`\nALL ${passed} CHECKS PASSED`);
